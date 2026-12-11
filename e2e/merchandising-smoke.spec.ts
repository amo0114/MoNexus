import { expect, test, type Locator, type Request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { API_BASE, E2E_PRODUCT_COVER, SEED_ACCOUNTS, approveGuestEligibility, loginAs, loginAsApi } from './helpers'

/**
 * SPEC-MERCH-001 / PAR-CMI-001 — Merchandising smoke (T-MERCH-QA-003, AMD-CMI-012 §3.5).
 *
 * Single deterministic happy path (≤400 lines, no sleep/waitForTimeout, serial):
 *   admin 创建推广套餐 → merchant 为自己的 active 商品申请 → admin approve（积分扣款）
 *   → campaign 达 active → Store 单次加载断言 sponsored shelf 的条目级「推广」文字
 *   disclosure 与 organic 不重复计数 → merchant 推广面板可见 active timeline。
 *
 * Status seam (never a raw DB UPDATE / never a forced status):
 *   `requestedStartAt: null`（尽快开始）→ approve 时 billing.resolveChargeSchedule
 *   直接落 `active`（startsAt=now），无需 cron。DB seed（server/src/prisma/seed.ts）
 *   仅提供 fixture 输入（账户/商家自营 active 商品/积分）。
 *
 * 不重复组件测试（已由以下覆盖，本 spec 只证真实 API+DB 端到端接线）：
 *   - badge 顺序 / editorial / partner mark        → src/pages/StorePage.cmi.test.tsx (case C)
 *   - SponsoredShelf 渲染 / a11y / 空态             → src/components/merchandising/SponsoredShelf.test.tsx
 *   - 商家面板各状态文案 / timeline                 → MerchantCampaignPanel.test.tsx
 * 本 spec 的 Store 断言 = 真实数据下 sponsored 条目带强制 disclosure、organic 不重复。
 */

const PACKAGE_CODE = `SMOKE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const PACKAGE_LABEL = 'E2E冒烟推广套餐'
const PACKAGE_PLACEMENT = 'store_home_sponsored'
const PACKAGE_DURATION_DAYS = 1
const PACKAGE_PRICE_POINTS = 100
/** seed（server/src/prisma/seed.ts）保证商家恰好一个 active 自营商品。 */
const MERCHANT_PRODUCT_NAME = '商家自营高速节点包'

let productId = 0
let packageId = 0
let campaignId = 0

// ── unknown JSON 类型守卫（镜像 catalog spec 风格，零 any / ts-ignore）─────────
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function expectPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} 期望正整数，实际: ${String(value)}`)
  }
  return value
}

function expectString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} 期望非空字符串，实际: ${String(value)}`)
  }
  return value
}

/** POST /admin/promotion-packages 201 → { package: { id } }。 */
function parseAdminPackage(body: unknown): number {
  const pkg = isRecord(body) && isRecord(body.package) ? body.package : null
  if (!pkg) throw new Error('创建推广套餐响应缺少 package 字段')
  return expectPositiveInteger(pkg.id, '套餐 id')
}

/** 商家 create / admin approve 的 { campaign } 包裹响应。 */
function parseCampaignMutation(body: unknown): { id: number; status: string } {
  const campaign = isRecord(body) && isRecord(body.campaign) ? body.campaign : null
  if (!campaign) throw new Error('推广活动响应缺少 campaign 字段')
  return {
    id: expectPositiveInteger(campaign.id, '活动 id'),
    status: expectString(campaign.status, '活动 status'),
  }
}

/** admin approve 响应：chargedPoints 证明本次 approve 真实扣款。 */
function parseApproveResponse(body: unknown): { id: number; status: string; chargedPoints: number } {
  const campaign = isRecord(body) && isRecord(body.campaign) ? body.campaign : null
  if (!campaign) throw new Error('approve 响应缺少 campaign 字段')
  const charged = campaign.chargedPoints
  if (typeof charged !== 'number' || !Number.isInteger(charged) || charged < 0) {
    throw new Error(`approve 响应 chargedPoints 非法: ${String(charged)}`)
  }
  return {
    id: expectPositiveInteger(campaign.id, '活动 id'),
    status: expectString(campaign.status, '活动 status'),
    chargedPoints: charged,
  }
}

/** merchant 商品列表 → 恰好一个 seed 商家自营商品，返回其 id。 */
function findMerchantProduct(body: unknown): number {
  if (!isRecord(body) || !Array.isArray(body.items)) throw new Error('商家商品列表响应缺少 items')
  const matches = (body.items as unknown[]).filter((raw) => isRecord(raw) && raw.name === MERCHANT_PRODUCT_NAME)
  if (matches.length !== 1) {
    throw new Error(`期望恰好一个 seed 商家商品「${MERCHANT_PRODUCT_NAME}」，实际: ${matches.length}`)
  }
  return expectPositiveInteger(matches[0].id, '商家商品 id')
}

/** public sponsored 响应 → 命中商品条目（含强制 disclosure label），未命中返回 null。 */
function findSponsoredItem(body: unknown, expectedProductId: number): string | null {
  if (!isRecord(body) || !Array.isArray(body.items)) throw new Error('sponsored 响应缺少 items')
  for (const raw of body.items) {
    if (!isRecord(raw) || raw.productId !== expectedProductId) continue
    const disclosure = isRecord(raw.disclosure) ? raw.disclosure : null
    if (!disclosure) throw new Error(`sponsored 条目 ${expectedProductId} 缺少 disclosure`)
    return expectString(disclosure.label, 'disclosure label')
  }
  return null
}

async function expectCardReadyForEvidence(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect.poll(
    () => card.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const image = element.querySelector('img')
      let current: Element | null = element
      while (current) {
        if (Number(getComputedStyle(current).opacity) < 0.99) return false
        current = current.parentElement
      }
      return rect.width > 100
        && rect.height > 100
        && (element.textContent?.trim().length ?? 0) > 0
        && image instanceof HTMLImageElement
        && image.complete
        && image.naturalWidth > 0
    }),
    { message: '商品卡在截图前必须有文字、已加载图片且不透明', timeout: 15_000 },
  ).toBe(true)
}

test.describe.serial('T-MERCH-QA-003 merchandising smoke', () => {
  test('admin creates a package, merchant requests its own active product, admin approves → active + charged', async ({ request }) => {
    const adminSession = await loginAsApi(request, SEED_ACCOUNTS.admin)
    const merchantSession = await loginAsApi(request, SEED_ACCOUNTS.merchant)
    const adminHeaders = { Authorization: `Bearer ${adminSession.accessToken}` }
    const merchantHeaders = { Authorization: `Bearer ${merchantSession.accessToken}` }

    // 1. admin 创建推广套餐（store_home_sponsored，价格/时长由服务端快照锁定）。
    const createPackage = await request.post(`${API_BASE}/api/admin/promotion-packages`, {
      headers: adminHeaders,
      data: {
        code: PACKAGE_CODE,
        label: PACKAGE_LABEL,
        placement: PACKAGE_PLACEMENT,
        durationDays: PACKAGE_DURATION_DAYS,
        pricePoints: PACKAGE_PRICE_POINTS,
        description: 'CMI e2e smoke package',
      },
    })
    expect(createPackage.status(), '创建推广套餐响应状态').toBe(201)
    packageId = parseAdminPackage(await createPackage.json())
    expect(packageId).toBeGreaterThan(0)

    // 2. merchant 读取自己的 active 商品（seed 恰好一个）。
    const listProducts = await request.get(`${API_BASE}/api/merchant/products?status=active&pageSize=100`, {
      headers: merchantHeaders,
    })
    expect(listProducts.status(), '商家商品列表响应状态').toBe(200)
    productId = findMerchantProduct(await listProducts.json())
    expect(productId).toBeGreaterThan(0)

    // 游客 sponsored 投影只包含 visibility=public 的商品。
    const editor = await request.get(`${API_BASE}/api/merchant/products/${productId}/editor`, {
      headers: merchantHeaders,
    })
    expect(editor.ok(), await editor.text()).toBeTruthy()
    const editorBody: unknown = await editor.json()
    if (!isRecord(editorBody) || !isRecord(editorBody.product) || typeof editorBody.product.contentVersion !== 'number') {
      throw new Error('editor 响应缺少 product.contentVersion')
    }
    const visibilityPatch = await request.patch(`${API_BASE}/api/merchant/products/${productId}/content`, {
      headers: merchantHeaders,
      data: {
        expectedContentVersion: editorBody.product.contentVersion,
        visibility: 'public',
        images: [{ kind: 'static', path: E2E_PRODUCT_COVER }],
      },
    })
    expect(visibilityPatch.ok(), await visibilityPatch.text()).toBeTruthy()

    // 2.5 SPEC-CATALOG-VIS-001 §4.2（P1.5）：改为 public 会递增公开内容版本并
    // 把准入重置为 pending。游客 sponsored 投影要求"已批准且版本匹配"，
    // 因此这里必须走一次管理员批准，否则第 5 步拿到空列表。
    await approveGuestEligibility(request, productId)

    // 3. merchant 为自己的 active 商品申请推广（requestedStartAt=null → 尽快开始）。
    const createCampaign = await request.post(`${API_BASE}/api/merchant/promotion-campaigns`, {
      headers: { ...merchantHeaders, 'Idempotency-Key': randomUUID() },
      data: { productId, packageId, requestedStartAt: null },
    })
    expect(createCampaign.status(), '创建推广活动响应状态').toBe(201)
    const created = parseCampaignMutation(await createCampaign.json())
    expect(created.status).toBe('pending_review')
    campaignId = created.id

    // 4. admin approve → 立即 active（requestedStartAt=null 由 billing 解析）且积分真实扣款。
    const approve = await request.post(`${API_BASE}/api/admin/promotion-campaigns/${campaignId}/approve`, {
      headers: adminHeaders,
      data: {},
    })
    expect(approve.status(), 'approve 响应状态').toBe(200)
    const approved = parseApproveResponse(await approve.json())
    expect(approved.id).toBe(campaignId)
    expect(approved.status).toBe('active')
    expect(approved.chargedPoints).toBe(PACKAGE_PRICE_POINTS)

    // 5. public sponsored endpoint 返回该商品 + 强制文字 disclosure（真实数据链路预检）。
    const sponsored = await request.get(
      `${API_BASE}/api/products/sponsored?placement=${PACKAGE_PLACEMENT}&limit=6`
    )
    expect(sponsored.status(), 'sponsored 响应状态').toBe(200)
    const disclosureLabel = findSponsoredItem(await sponsored.json(), productId)
    expect(disclosureLabel).toBe('推广')
  })

  test('store home blends the sponsored card into the unified feed with a per-item 推广 disclosure and no organic double-count', async ({ page }) => {
    expect(productId).toBeGreaterThan(0)
    expect(campaignId).toBeGreaterThan(0)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, SEED_ACCOUNTS.user)
    // StorePage commits page 1 as soon as organic arrives and never upgrades a
    // visible card afterwards, so a slow candidates response renders the
    // sponsored product as a plain organic card. Hold the organic list until
    // candidates settle (aborted requests settle too) to pin that order.
    // Only requests issued after this point count: the post-login page may
    // still have its own candidates request in flight when goto aborts it.
    let releaseOrganic = () => {}
    const candidatesSettled = new Promise<void>((resolve) => { releaseOrganic = resolve })
    const candidateRequests = new Set<Request>()
    page.on('request', (req) => { if (req.url().includes('/api/storefront/candidates')) candidateRequests.add(req) })
    page.on('requestfinished', (req) => { if (candidateRequests.has(req)) releaseOrganic() })
    page.on('requestfailed', (req) => {
      // Ignore StrictMode / pre-hydration aborted candidates requests so /api/products
      // still waits for the active candidates fetch to settle before composing page 1.
      if (candidateRequests.has(req) && req.failure()?.errorText !== 'net::ERR_ABORTED') releaseOrganic()
    })
    await page.route(/\/api\/products(\?|$)/, async (route) => {
      await candidatesSettled
      await route.continue()
    })
    await page.goto('/')

    // 真实数据渲染：被推广商品以普通商品卡混入统一商品流（SPEC-CMI-UX-001 §4）。
    const sponsoredCard = page.getByTestId(`store-product-card-${productId}`)
    await expect(sponsoredCard).toBeVisible({ timeout: 15_000 })
    await expect(sponsoredCard).toContainText(MERCHANT_PRODUCT_NAME)

    // 强制条目级文字 disclosure：与卡片同可见层级，非 tooltip / 纯色。
    const disclosure = sponsoredCard.getByTestId(`store-disclosure-${productId}`)
    await expect(disclosure).toBeVisible({ timeout: 10_000 })
    await expect(disclosure).toHaveText('推广')

    // 同一商品在统一商品流恰好一张卡片（不重复计数）。
    await expect(sponsoredCard).toHaveCount(1)
    // 不再渲染独立 SponsoredShelf。
    await expect(page.getByTestId('merch-sponsored-shelf')).toHaveCount(0)

    // UX-review screenshots (SPEC-CMI-UX-001 reviewer handoff): desktop with
    // the sponsored card blended in, and a no-candidates category view.
    await expectCardReadyForEvidence(sponsoredCard)
    await page.screenshot({ path: 'outputs/cmi-ux-store-with-sponsored.png', fullPage: true, animations: 'disabled' })
    await page.getByRole('button', { name: '充值卡密' }).click()
    await expect(page.getByTestId(`store-product-card-${productId}`)).toHaveCount(0, { timeout: 10_000 })
    await expectCardReadyForEvidence(page.locator('[data-testid^="store-product-card-"]').first())
    await page.screenshot({ path: 'outputs/cmi-ux-store-no-candidates.png', fullPage: true, animations: 'disabled' })

    // Mobile viewport (compact 2-col grid) with candidates.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    const sponsoredMobile = page.getByTestId(`store-product-card-${productId}`)
    await expectCardReadyForEvidence(sponsoredMobile)
    await page.screenshot({ path: 'outputs/cmi-ux-store-with-sponsored-mobile.png', animations: 'disabled' })
  })

  test('merchant campaign panel shows the active campaign with the charged timeline state', async ({ page }) => {
    expect(campaignId).toBeGreaterThan(0)

    await loginAs(page, SEED_ACCOUNTS.merchant)
    await page.goto('/merchant/promotions')

    // 面板真实加载：active 活动卡片（data-status=active，来自真实 API/DB 状态）。
    const card = page.locator('.merch-campaign-card[data-status="active"]')
    await expect(card).toHaveCount(1, { timeout: 15_000 })
    await expect(card.locator('.merch-status-badge[data-status="active"]')).toHaveText('展示中')

    // timeline 状态机断言（CampaignTimeline data-state 机器契约）：
    // 提交申请(done) → 审核通过已扣 100 积分(done) → 推广展示中(done) → 预计结束(pending)。
    // C2b 修复后 merchant DTO 携带真实 chargedPoints（=套餐价快照），
    // 此处断言精确金额，防止"已扣 0 积分"缺陷回归。
    const doneMilestones = card.locator('.merch-timeline-item[data-state="done"]')
    await expect(doneMilestones.filter({ hasText: '提交申请' })).toHaveCount(1)
    await expect(
      doneMilestones.filter({ hasText: `审核通过，已扣 ${PACKAGE_PRICE_POINTS} 积分` })
    ).toHaveCount(1)
    await expect(doneMilestones.filter({ hasText: '推广展示中' })).toHaveCount(1)
    await expect(
      card.locator('.merch-timeline-item[data-state="pending"]').filter({ hasText: '预计结束' })
    ).toHaveCount(1)
  })
})

// Financial journey: request/cancel, insufficient retry, then one real charge.
test('merchant promotion completions preserve confirmation and actual charge results', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000)
  const mobile = (page.viewportSize()?.width ?? 1280) < 768
  const admin = await loginAsApi(request, SEED_ACCOUNTS.admin)
  const merchant = await loginAsApi(request, SEED_ACCOUNTS.merchant)
  const adminHeaders = { Authorization: `Bearer ${admin.accessToken}` }
  const merchantHeaders = { Authorization: `Bearer ${merchant.accessToken}` }
  const profileResponse = await request.get(`${API_BASE}/api/auth/me`, { headers: merchantHeaders })
  expect(profileResponse.ok()).toBe(true)
  const profile = await profileResponse.json()
  const balanceBefore = profile.points as number
  expect(Number.isInteger(balanceBefore) && balanceBefore >= 0).toBe(true)
  const price = balanceBefore + 100
  const productsResponse = await request.get(`${API_BASE}/api/merchant/products?status=active&pageSize=100`, { headers: merchantHeaders })
  const ownProductId = findMerchantProduct(await productsResponse.json())
  const label = `E2E推广结果-${Date.now()}`
  const code = `feedback-${randomUUID()}`
  const pkgResponse = await request.post(`${API_BASE}/api/admin/promotion-packages`, {
    headers: adminHeaders,
    data: { code, label, placement: 'category_sponsored', durationDays: 1, pricePoints: price },
  })
  expect(pkgResponse.status()).toBe(201)
  const pkgId = parseAdminPackage(await pkgResponse.json())
  await loginAs(page, SEED_ACCOUNTS.merchant)
  await page.goto('/merchant/promotions')
  await page.getByLabel('选择商品').selectOption(String(ownProductId))
  await page.locator('.merch-promo-package').filter({ hasText: label }).getByRole('radio').check()

  async function submitRequest() {
    const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname === '/api/merchant/promotion-campaigns' && r.request().method() === 'POST')
    await page.getByRole('button', { name: '提交申请', exact: true }).click()
    const response = await responsePromise
    expect(response.ok()).toBe(true)
    const created = parseCampaignMutation(await response.json())
    expect(created.status).toBe('pending_review')
    if (mobile) {
      const notice = page.getByTestId('action-island-notice')
      await expect(notice.locator('strong')).toHaveText('推广申请已提交，待审核')
      await expect(notice).toContainText(`推广 #${created.id}`)
      await notice.getByRole('button', { name: '查看推广列表' }).click()
      await expect(page).toHaveURL(/view=records/)
      await expect(page.getByTestId('merchant-promotion-records')).toBeFocused()
    } else await expect(page.locator('.merch-promo-success')).toContainText('等待平台审核')
    return created.id
  }

  const firstId = await submitRequest()
  const firstCard = page.locator('.merch-campaign-card[data-status="pending_review"]').filter({ hasText: code })
  await firstCard.getByRole('button', { name: '取消申请' }).click()
  await expect(firstCard).toContainText('确认取消申请？取消不会扣积分。')
  const cancelResponse = page.waitForResponse(r => new URL(r.url()).pathname === `/api/merchant/promotion-campaigns/${firstId}/cancel`)
  await firstCard.getByRole('button', { name: '确认取消' }).click()
  const cancelled = await (await cancelResponse).json()
  expect(cancelled.campaign).toMatchObject({ status: 'cancelled', chargedPoints: 0, refundedPoints: 0 })
  if (mobile) {
    const notice = page.getByTestId('action-island-notice')
    await expect(notice.locator('strong')).toHaveText('推广申请已取消')
    await expect(notice).toContainText('取消时未扣积分')
    await notice.getByRole('button', { name: '查看推广列表' }).click()
  }

  const nextId = await submitRequest()
  const approve = await request.post(`${API_BASE}/api/admin/promotion-campaigns/${nextId}/approve`, { headers: adminHeaders, data: {} })
  expect(approve.ok()).toBe(true)
  expect((await approve.json()).campaign).toMatchObject({ status: 'payment_failed', chargedPoints: 0 })
  await page.reload()
  const card = page.locator('.merch-campaign-card[data-status="payment_failed"]').filter({ hasText: code })
  async function retry() {
    await card.getByRole('button', { name: '重试支付' }).click()
    await expect(card).toContainText(`将按已批准的 ${price} 积分扣款`)
    const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname === `/api/merchant/promotion-campaigns/${nextId}/retry-payment`)
    await card.getByRole('button', { name: '确认重试' }).click()
    const response = await responsePromise
    expect(response.ok()).toBe(true)
    return (await response.json()).campaign
  }
  expect(await retry()).toMatchObject({ status: 'payment_failed', chargedPoints: 0 })
  await expect(page.locator('.merch-action-error')).toContainText('推广尚未扣费')
  await expect(page.getByTestId('action-island-notice').filter({ hasText: '推广已生效' })).toHaveCount(0)
  const topUp = await request.post(`${API_BASE}/api/admin/users/${profile.id}/adjust`, { headers: { ...adminHeaders, 'Idempotency-Key': randomUUID() }, data: { type: 'add', amount: 100, reason: 'E2E promotion retry fixture' } })
  expect(topUp.ok()).toBe(true)
  expect(await retry()).toMatchObject({ status: 'active', chargedPoints: price })
  if (mobile) {
    const notice = page.getByTestId('action-island-notice')
    await expect(notice.locator('strong')).toHaveText('推广已生效')
    await expect(notice).toContainText(`已扣 ${price} 积分`)
    await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.timeline instanceof DocumentTimeline && a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    await page.screenshot({ path: testInfo.outputPath('promotion-charged.png'), animations: 'disabled' })
    await notice.getByRole('button', { name: '查看推广列表' }).click()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const finalProfile = await request.get(`${API_BASE}/api/auth/me`, { headers: merchantHeaders })
  expect((await finalProfile.json()).points).toBe(0)
  const cleanup = await request.post(`${API_BASE}/api/admin/promotion-campaigns/${nextId}/cancel`, { headers: { ...adminHeaders, 'Idempotency-Key': randomUUID() }, data: { points: 0, reason: 'E2E promotion cleanup' } })
  expect(cleanup.ok()).toBe(true)
  if (balanceBefore > 0) {
    const restore = await request.post(`${API_BASE}/api/admin/users/${profile.id}/adjust`, { headers: { ...adminHeaders, 'Idempotency-Key': randomUUID() }, data: { type: 'add', amount: balanceBefore, reason: 'E2E fixture balance restore' } })
    expect(restore.ok()).toBe(true)
  }
  expect(pkgId).toBeGreaterThan(0)
})
