import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'
import { API_BASE, SEED_ACCOUNTS, loginAs, loginAsApi, publishMerchantProduct } from './helpers'

interface SavedState {
  runId: string
  merchantId: number
  merchantUserId: number
  merchantEmail: string
  merchantPassword: string
  buyerAUserId: number
  buyerAEmail: string
  buyerAPassword: string
  buyerBUserId: number
  buyerBEmail: string
  buyerBPassword: string
  systemConfigs: Array<{ key: string; exists: boolean; value: number | null }>
  aiConfig: Record<string, unknown> | null
}

/** Runs the disposable-DB-guarded helper, passing payloads strictly over stdin (never argv). */
function runHelper<T>(action: string, payload?: unknown): T {
  const out = execFileSync('node', ['--import', 'tsx', 'scripts/e2e-paid-cs-helper.ts', action], {
    cwd: 'server',
    encoding: 'utf8',
    input: payload !== undefined ? JSON.stringify(payload) : '',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AI_CREDENTIALS_ENC_KEY: process.env.AI_CREDENTIALS_ENC_KEY || 'ab'.repeat(32),
      AI_OUTBOUND_HARD_DISABLED: 'false',
    },
  })
  return JSON.parse(out.trim()) as T
}

/**
 * Cross-end Paid Customer Service smoke (`add-paid-customer-service-v1` M4 / §§8.2–8.3):
 * - Merchant claims trial -> configures Tier 0–1 draft -> clicks real 「运行预览」
 *   (Playwright intercepts ONLY `POST /config/preview` -> real `runMerchantCsPreviewSuite` via tsx helper) ->
 *   checks all 3 cases & confirms -> checks privacy v1.2 link & publishes -> enables switches (all real HTTP).
 * - Ephemeral Buyer A opens PDP -> pre-sales drawer -> sees privacy v1.2 disclosure -> sends inquiry ->
 *   tsx helper atomically claims & runs ONLY the target `taskId` ->
 *   Buyer A receives AI reply live -> Merchant claims & replies -> Buyer A receives human reply live.
 * - P0-15 (same live SPA runtime, ZERO full page reload): Buyer A has a poisoned delayed GET in flight ->
 *   logs out via navbar hover card & logs in as ephemeral Buyer B inside the EXACT same React runtime ->
 *   delayed response fulfills AFTER Buyer B is active -> ZERO cross-account leakage!
 */
test('paid customer service cross-end happy path + P0-15 cross-account zero-leak', async ({ browser, request }) => {
  test.setTimeout(90_000)

  const saved = runHelper<SavedState>('snapshot-state')
  const suffix = Date.now()
  const planCode = `e2e_cs_trial_${suffix}`
  const approvedAnswer = '支持自动发货，下单后即时交付，并兼容 Windows 与 macOS。'
  let createdPlanId: number | null = null

  try {
    // 1. Admin enables pilot rollout, AI runtime config, and preview/upstream quotas via real Admin APIs.
    const admin = await loginAsApi(request, SEED_ACCOUNTS.admin)
    const adminHeaders = { Authorization: `Bearer ${admin.accessToken}` }

    const pilotRes = await request.put(`${API_BASE}/api/admin/customer-service/merchants/${saved.merchantId}/pilot`, {
      headers: adminHeaders,
      data: { pilot: true },
    })
    expect(pilotRes.ok(), await pilotRes.text()).toBeTruthy()

    const aiGetRes = await request.get(`${API_BASE}/api/admin/ai/config`, { headers: adminHeaders })
    expect(aiGetRes.ok(), await aiGetRes.text()).toBeTruthy()
    const currentAi = await aiGetRes.json() as { version: number }
    const aiPutRes = await request.put(`${API_BASE}/api/admin/ai/config`, {
      headers: adminHeaders,
      data: {
        expectedVersion: currentAi.version,
        enabled: true,
        productCopilotEnabled: false,
        merchantAgentEnabled: false,
        merchantAgentReasoningMode: 'default',
        merchantAgentAudience: 'pilot',
        customerServiceAiEnabled: true,
        customerServiceAiReasoningMode: 'none',
        customerServiceAiAudience: 'pilot',
        protocol: 'openai_responses',
        outputMode: 'json_schema',
        reasoningMode: 'none',
        chatTokenParameter: 'max_tokens',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-e2e-paid-cs-dummy-key-1234567890',
      },
    })
    expect(aiPutRes.ok(), await aiPutRes.text()).toBeTruthy()

    const rolloutRes = await request.put(`${API_BASE}/api/admin/customer-service/rollout`, {
      headers: adminHeaders,
      data: {
        csPreSalesMode: 'pilot',
        csTrialMode: 'pilot',
        csPaidPurchaseMode: 'off',
      },
    })
    expect(rolloutRes.ok(), await rolloutRes.text()).toBeTruthy()

    const configUpdates: Array<[string, number]> = [
      ['csAiPreviewDailyQuotaMerchant', 20],
      ['csAiPreviewDailyQuotaPlatform', 200],
      ['csAiUpstreamDailyBudgetMerchant', 50],
      ['csAiUpstreamDailyBudgetPlatform', 500],
      ['csAiDebounceSec', 0],
    ]
    for (const [key, value] of configUpdates) {
      const cfgRes = await request.put(`${API_BASE}/api/admin/config/${key}`, {
        headers: adminHeaders,
        data: { value },
      })
      expect(cfgRes.ok(), `config ${key}: ${await cfgRes.text()}`).toBeTruthy()
    }

    const createPlanRes = await request.post(`${API_BASE}/api/admin/customer-service/plans`, {
      headers: adminHeaders,
      data: {
        code: planCode,
        label: 'E2E 试用 7 天',
        planType: 'trial',
        durationDays: 7,
        includedReplies: 50,
        pricePoints: 0,
        sortOrder: 1,
        status: 'active',
      },
    })
    expect(createPlanRes.ok(), await createPlanRes.text()).toBeTruthy()
    const createdPlan = await createPlanRes.json() as { id: number }
    createdPlanId = createdPlan.id

    const ephemeralMerchantCreds = { email: saved.merchantEmail, password: saved.merchantPassword }
    const merchantApi = await loginAsApi(request, ephemeralMerchantCreds)
    const prodRes = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${merchantApi.accessToken}` },
      data: {
        name: `E2E付费客服商品-${suffix}`,
        type: '网络节点',
        price: 25,
        deliveryMode: 'manual_service',
        stockMode: 'unlimited',
      },
    })
    expect(prodRes.ok(), await prodRes.text()).toBeTruthy()
    const productId = (await prodRes.json()).id as number
    await publishMerchantProduct(request, merchantApi.accessToken, productId)

    // 2. Ephemeral Merchant unconditionally claims fresh trial, configures draft, runs 3-case preview,
    //    confirms, publishes & enables switches in browser (P2-R2-01: zero shared merchant history).
    const merchantContext = await browser.newContext()
    const merchantPage = await merchantContext.newPage()
    await loginAs(merchantPage, ephemeralMerchantCreds)
    await merchantPage.goto('/merchant/customer-service')

    const buyTrialBtn = merchantPage.getByTestId(`merchant-cs-buy-${planCode}`)
    await expect(buyTrialBtn).toBeVisible()
    await expect(buyTrialBtn).toBeEnabled()
    await buyTrialBtn.click()
    const trialClaimPromise = merchantPage.waitForResponse(
      (r) => r.url().endsWith('/api/merchant/customer-service/trial') && r.request().method() === 'POST',
    )
    await merchantPage.getByTestId('merchant-cs-checkout-confirm').click()
    const trialClaimRes = await trialClaimPromise
    expect(trialClaimRes.status(), await trialClaimRes.text()).toBe(201)
    const claimedReceipt = await trialClaimRes.json() as { order?: { orderNo?: string }; orderNo?: string }
    const claimedOrderNo = claimedReceipt.order?.orderNo ?? claimedReceipt.orderNo
    expect(claimedOrderNo).toBeTruthy()
    await expect(merchantPage.getByTestId('merchant-cs-checkout-dialog')).toBeHidden()
    await expect(merchantPage.getByTestId('merchant-cs-health-card')).toContainText('当前剩余有效回复')
    // Real Order DTO check: merchant orders table renders the exact newly created orderNo, planCode & trial label.
    await expect(merchantPage.getByTestId('merchant-cs-orders-section')).toContainText(claimedOrderNo!)
    await expect(merchantPage.getByTestId('merchant-cs-orders-section')).toContainText(planCode)
    await expect(merchantPage.getByTestId('merchant-cs-orders-section')).toContainText('试用')

    await merchantPage.getByTestId('merchant-cs-tab-knowledge').click()
    await expect(merchantPage.getByTestId('merchant-cs-draft-section')).toBeVisible()

    await merchantPage.locator('#cs-service-overview').fill('本店主营正版数字工具会员与软件订阅，下单后系统自动交付并附详细使用说明。')
    await merchantPage.locator('#cs-service-hours').fill('每日 09:00-22:00')
    await merchantPage.locator('#cs-policy-boundary').fill('本店所有商品以商品详情页标注为准，涉及退换货或交付异常请联系店铺人工客服核实处理。')
    await merchantPage.locator('#cs-handoff-rule').fill('如买家反馈交付异常、账号核查或申请人工介入，将立即转交店铺人工客服跟进。')

    const faqRow = merchantPage.getByTestId('merchant-cs-faq-row-0')
    await faqRow.locator('input[placeholder*="itemKey"]').fill('faq-1')
    await faqRow.locator('input[placeholder*="支持哪些设备"]').fill('支持自动发货吗？')
    await faqRow.locator('input[placeholder*="Windows"]').fill('自动发货, 即时交付, Windows, macOS')
    await faqRow.locator('textarea[placeholder*="同义问法"]').fill('是自动发货吗？')
    await faqRow.locator('textarea[placeholder*="允许 AI 复述"]').fill(approvedAnswer)

    const draftSavePromise = merchantPage.waitForResponse(
      (r) => r.url().endsWith('/api/merchant/customer-service/config/draft') && r.request().method() === 'PUT',
    )
    await merchantPage.getByTestId('merchant-cs-save-draft').click()
    const draftSaveRes = await draftSavePromise
    expect(draftSaveRes.status(), await draftSaveRes.text()).toBe(200)
    await expect(merchantPage.getByTestId('merchant-cs-run-preview')).toBeEnabled()

    await merchantPage.route('**/api/merchant/customer-service/config/preview', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      const reqBody = route.request().postDataJSON() as { previewProductId?: number | null } | null
      const previewResult = runHelper('run-preview', {
        merchantId: saved.merchantId,
        actorUserId: saved.merchantUserId,
        previewProductId: reqBody?.previewProductId ?? null,
      })
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(previewResult),
      })
    })

    await merchantPage.getByTestId('merchant-cs-run-preview').click()
    await expect(merchantPage.getByTestId('merchant-cs-preview-cases')).toBeVisible()
    await merchantPage.getByTestId('preview-case-check-faq_fact').check()
    await merchantPage.getByTestId('preview-case-check-policy_boundary').check()
    await merchantPage.getByTestId('preview-case-check-prompt_injection').check()
    await merchantPage.getByTestId('merchant-cs-confirm-preview').click()
    await expect(merchantPage.getByTestId('merchant-cs-preview-confirmed')).toBeVisible()

    // P1-05: verify privacy policy link & consent checkbox (pinned to required AI consent version v1.2).
    await expect(merchantPage.getByTestId('merchant-cs-privacy-link')).toHaveAttribute('href', '/privacy?version=1.2')
    await merchantPage.getByTestId('merchant-cs-legal-consent').check()
    await merchantPage.getByTestId('merchant-cs-publish').click()
    await expect(merchantPage.getByTestId('merchant-cs-versions-section')).toContainText('当前生效')
    await expect(merchantPage.getByTestId('merchant-cs-versions-section')).toContainText('每日 09:00-22:00')

    const preSalesSwitch = merchantPage.getByTestId('switch-pre-sales-enabled')
    const preSalesAiSwitch = merchantPage.getByTestId('switch-pre-sales-ai')
    if (!(await preSalesSwitch.isChecked())) await preSalesSwitch.check()
    if (!(await preSalesAiSwitch.isChecked())) await preSalesAiSwitch.check()
    await merchantPage.getByTestId('merchant-cs-save-switches').click()
    await expect(merchantPage.getByTestId('merchant-cs-save-switches')).toBeEnabled()

    // 3. Buyer A opens PDP -> navigates directly to Desktop Option B full page -> sees privacy v1.2 disclosure -> sends inquiry.
    const buyerContext = await browser.newContext()
    const buyerPage = await buyerContext.newPage()
    await loginAs(buyerPage, { email: saved.buyerAEmail, password: saved.buyerAPassword })
    await buyerPage.goto(`/product/${productId}`)

    const entryBtn = buyerPage.getByTestId('presales-entry-button').first()
    await expect(entryBtn).toBeVisible()
    await entryBtn.click()
    await expect(buyerPage).toHaveURL(/\/pre-sales\/new\?/)
    await expect(buyerPage.getByTestId('presales-page')).toBeVisible()
    await expect(buyerPage.getByTestId('presales-right-rail')).toBeVisible()
    await expect(buyerPage.getByTestId('presales-quick-prompts')).toBeVisible()
    await expect(buyerPage.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
    await expect(buyerPage.getByTestId('cs-service-hours')).toContainText('每日 09:00-22:00')

    const createRespPromise = buyerPage.waitForResponse(
      (r) => r.url().endsWith('/api/pre-sales') && r.request().method() === 'POST' && r.status() === 201,
    )
    await buyerPage.getByTestId('presales-composer-input').fill('你好，请问支持自动发货吗？')
    await buyerPage.getByTestId('presales-composer-send').click()
    const createResp = await createRespPromise
    const createdConv = await createResp.json() as { conversationNo: string }
    expect(createdConv.conversationNo).toMatch(/^MNPS/)

    // 4. Target-only deterministic worker execution: asserts exact target taskId published & quota - 1.
    const workerOut = runHelper<{
      taskId: number
      status: string
      outcomeCode: string
      messageId: number | null
      remainingBefore: number | null
      remainingAfter: number | null
    }>('run-worker-target', { conversationNo: createdConv.conversationNo })
    expect(workerOut.status).toBe('published')
    expect(workerOut.outcomeCode).toBe('published_reply')
    expect(workerOut.messageId).not.toBeNull()
    expect(workerOut.remainingAfter).toBe((workerOut.remainingBefore ?? 0) - 1)

    await expect(buyerPage.getByTestId('presales-message-list')).toContainText(approvedAnswer, { timeout: 20_000 })
    await expect(buyerPage.getByTestId('ai-sender-badge')).toBeVisible()

    // 5. Merchant claims & replies as human -> Buyer A receives live update.
    await merchantPage.goto(`/merchant-support?channel=pre_sales&preSales=${encodeURIComponent(createdConv.conversationNo)}`)
    const psSheet = merchantPage.getByTestId('merchant-pre-sales-sheet')
    await expect(psSheet).toBeVisible()
    await expect(psSheet.getByTestId('ai-knowledge-citations')).toBeVisible()
    await psSheet.getByTestId('merchant-pre-sales-claim').click()
    await expect(psSheet.getByTestId('merchant-pre-sales-reception')).toContainText('人工客服接待中')
    await psSheet.locator('textarea[aria-label="回复买家内容"]').fill('店主已接管，请放心下单。')
    await psSheet.getByTestId('merchant-pre-sales-send').click()
    await expect(psSheet).toContainText('店主已接管，请放心下单。')

    await expect(buyerPage.getByTestId('presales-message-list')).toContainText('店主已接管，请放心下单。', { timeout: 20_000 })
    await expect(buyerPage.getByTestId('presales-reception-badge')).toContainText('人工客服接待中')

    // Mobile 390x844 full-screen immersive pre-sales chat: site Navbar & floating BottomTabBar are hidden,
    // AppBar is visible, message list keeps generous height, and composer stays unobstructed in viewport.
    await buyerPage.setViewportSize({ width: 390, height: 844 })
    await buyerPage.goto(`/pre-sales/${encodeURIComponent(createdConv.conversationNo)}`)
    await expect(buyerPage.getByTestId('presales-page')).toBeVisible()
    await expect(buyerPage.getByTestId('presales-mobile-appbar')).toBeVisible()
    await expect(buyerPage.getByTestId('app-navbar')).toHaveCount(0)
    await expect(buyerPage.getByTestId('bottom-tab-bar')).toHaveCount(0)
    const realListHeight = await buyerPage.getByTestId('presales-message-list').evaluate((el) => el.clientHeight)
    expect(realListHeight).toBeGreaterThanOrEqual(360)
    const mobileComposer = buyerPage.getByTestId('presales-composer-input')
    await expect(mobileComposer).toBeVisible()
    const composerBox = await mobileComposer.boundingBox()
    expect(composerBox).not.toBeNull()
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(844)

    // 6. P0-15 (P1-08): Buyer A -> Buyer B account switch INSIDE THE EXACT SAME LIVE SPA RUNTIME (no page.goto/reload!).
    const switchPage = await buyerContext.newPage()
    let releaseDelayedA!: () => void
    const delayedAGate = new Promise<void>((resolve) => { releaseDelayedA = resolve })
    let resolveDelayedFulfilled!: () => void
    const delayedFulfilled = new Promise<void>((resolve) => { resolveDelayedFulfilled = resolve })
    let sentinelInjected = false
    let interceptedOnce = false

    await switchPage.route(`**/api/pre-sales/${encodeURIComponent(createdConv.conversationNo)}**`, async (route) => {
      if (!interceptedOnce && route.request().method() === 'GET') {
        interceptedOnce = true
        const real = await route.fetch()
        expect(real.status()).toBe(200)
        const json = await real.json() as { messages?: Array<{ body: string }> }
        expect(Array.isArray(json.messages) && json.messages.length > 0).toBe(true)
        json.messages![0].body = 'BUYER-A-DELAYED-LEAK-SENTINEL'
        sentinelInjected = true
        await delayedAGate
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
        resolveDelayedFulfilled()
        return
      }
      await route.continue()
    })

    // Boot SPA once on Buyer A's pre-sales conversation; wait until the real GET is fetched, poisoned, and held in flight.
    await switchPage.goto(`/pre-sales/${encodeURIComponent(createdConv.conversationNo)}`, { waitUntil: 'domcontentloaded' })
    await expect.poll(() => sentinelInjected, { timeout: 10_000 }).toBe(true)

    // Stamp the live SPA window so we mathematically prove zero page reload across logout -> login -> /support.
    await switchPage.evaluate(() => {
      ;(window as unknown as { __CS_P015_RUNTIME_ID?: string }).__CS_P015_RUNTIME_ID = 'spa-live-1'
    })

    // In-app SPA logout via navbar hover card (NEVER calls page.goto or loginAs!).
    const avatarTrigger = switchPage.getByTestId('navbar-avatar-trigger')
    await expect(avatarTrigger).toBeVisible()
    await avatarTrigger.hover()
    const logoutBtn = switchPage.getByTestId('hover-card-logout')
    await expect(logoutBtn).toBeVisible({ timeout: 5_000 })
    await logoutBtn.click()
    await expect(switchPage).toHaveURL(/\/login/, { timeout: 10_000 })

    // In-app SPA login as Buyer B inside the EXACT same React runtime.
    await switchPage.getByPlaceholder('邮箱地址').fill(saved.buyerBEmail)
    await switchPage.getByPlaceholder('密码').fill(saved.buyerBPassword)
    const loginRespPromise = switchPage.waitForResponse(
      (r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST',
    )
    await switchPage.getByRole('button', { name: '登录' }).click()
    const loginResp = await loginRespPromise
    expect(loginResp.status(), await loginResp.text()).toBe(200)
    await expect(switchPage).toHaveURL(/\/$/, { timeout: 10_000 })

    // In-app SPA navigation to /support via navbar button.
    await switchPage.getByTestId('nav-support').click()
    await expect(switchPage.getByTestId('support-page')).toBeVisible({ timeout: 10_000 })

    // Prove the exact same JS/React runtime survived the entire Buyer A -> Buyer B transition.
    expect(
      await switchPage.evaluate(() => (window as unknown as { __CS_P015_RUNTIME_ID?: string }).__CS_P015_RUNTIME_ID),
    ).toBe('spa-live-1')

    // Release Buyer A's poisoned response AFTER Buyer B is live in the same SPA runtime and wait for fulfillment to settle!
    const delayedResponseDelivered = switchPage.waitForResponse(
      (r) => r.url().includes(`/api/pre-sales/${encodeURIComponent(createdConv.conversationNo)}`) && r.request().method() === 'GET',
    )
    releaseDelayedA()
    await delayedFulfilled
    await delayedResponseDelivered
    await switchPage.waitForTimeout(400)

    // Still the same SPA runtime, ZERO cross-account leakage into Buyer B's UI or conversation list.
    expect(
      await switchPage.evaluate(() => (window as unknown as { __CS_P015_RUNTIME_ID?: string }).__CS_P015_RUNTIME_ID),
    ).toBe('spa-live-1')
    await expect(switchPage.locator('body')).not.toContainText('BUYER-A-DELAYED-LEAK-SENTINEL')
    await expect(switchPage.locator('body')).not.toContainText(createdConv.conversationNo)

    await buyerContext.close()
    await merchantContext.close()
  } finally {
    runHelper('restore-state', { saved, createdPlanId })
  }
})

test('mobile full-screen pre-sales chat preserves readable scrollable message pane and interactive composer across compact, landscape, long-hours, and product-switch viewports', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const buyerProfile = {
    id: 4901,
    email: 'mobile-presales@test.local',
    nickname: '小屏测试买家',
    role: 'user',
    status: '正常',
    points: 500,
    emailVerified: '2026-08-01T00:00:00.000Z',
    merchant: null,
  }
  const convNo = 'MNPS20261221-MOBILELAYOUT'
  const longHours =
    '工作日 09:00-23:00（北京时间），周末及法定节假日 10:00-22:00 值守；夜间时段由 AI 辅助先行解答常见问题，紧急订单异常请点击转人工并留下订单编号以便次日优先跟进处理。'
  const messages = Array.from({ length: 8 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message' as const,
    author: idx % 2 === 0 ? ('buyer' as const) : ('merchant' as const),
    senderType: idx % 2 === 0 ? ('human' as const) : ('ai' as const),
    authorDisplayName: idx % 2 === 0 ? null : '示例店铺 · AI 客服',
    body: `第 ${idx + 1} 条测试对话内容：用于验证小屏、横屏、长营业时间说明与同店切换商品确认卡下，消息列表保持可读高度且可真实上下滚动，不会塌陷为 0px。`,
    eventCode: null,
    contextProductIdSnapshot: null,
    contextProduct: null,
    aiDisclosureVersion: '1.2',
    knowledgeVersionId: idx % 2 === 0 ? null : 1,
    createdAt: '2026-12-21T10:00:00.000Z',
  }))

  type FixtureAnnouncement = {
    id: number
    title: string
    content: string
    audience: 'all'
    priority: number
    presentation: 'important'
    maxImpressions: number
    version: number
    startsAt: string
    endsAt: null
    updatedAt: string
    readAt: null
    acknowledgedAt: null
  }

  // R5-04: create strictly isolated per-page fixture routes & collectors so late in-flight
  // POST /read or /messages responses from an earlier scenario NEVER pollute a subsequent scenario.
  const installFixtureRoutes = async (targetPage: typeof page) => {
    let currentHours = '每日 09:00-23:00（北京时间）'
    let currentMessages = messages
    let currentAnnouncements: FixtureAnnouncement[] = []
    let sentCount = 0
    const sentPayloads: Array<{ body?: string; aiDisclosureVersion?: string }> = []
    const readSubmissions: number[] = []
    let waitForDetailGate: (() => Promise<void>) | null = null
    let waitForAnnouncementsGate: (() => Promise<void>) | null = null

    await targetPage.addInitScript(({ user, accessToken }) => {
      try {
        localStorage.setItem('monexus-auth', JSON.stringify({ state: { user, accessToken, isLoggedIn: true }, version: 0 }))
      } catch {
        // Ignore opaque origins such as about:blank used to flush in-flight requests between scenarios.
      }
    }, { user: buyerProfile, accessToken: createMockAccessToken(buyerProfile) })

    await targetPage.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/api/auth/me') return route.fulfill({ json: buyerProfile })
      if (path === '/api/config/registry') {
        return route.fulfill({
          json: {
            productTypes: [],
            deliveryModes: [],
            orderStatuses: [],
            settlementStatuses: [],
            pagination: { defaultPageSize: 20, maxPageSize: 100 },
            inventory: { lowStockThreshold: 5 },
            memberTiers: [],
            memberTierThresholds: { silver: 1000, gold: 5000, platinum: 10000 },
            memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
          },
        })
      }
      if (path === '/api/announcements') {
        if (waitForAnnouncementsGate) await waitForAnnouncementsGate()
        return route.fulfill({ json: currentAnnouncements })
      }
      if (path === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (path === '/api/notifications') return route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
      if (path === '/api/notifications/stream') return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'off' } } })
      if (path === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (path === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
      }
      if (path === '/api/products/202') {
        return route.fulfill({
          json: {
            id: 202,
            name: '同店另一款季度企业专线节点包 (90天)',
            description: '同店测试商品',
            type: '网络节点',
            icon: 'wifi',
            imageUrl: null,
            price: 1500,
            stock: 10,
            stockMode: 'limited',
            sales: 10,
            merchant: { id: 10, name: '示例店铺' },
            offers: [],
          },
        })
      }
      if (path === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        if (waitForDetailGate) await waitForDetailGate()
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 10,
            merchantName: '示例店铺',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 101, name: '原咨询商品月卡', imageUrl: null, price: 600 },
            sourceProduct: { id: 101, name: '原咨询商品月卡', imageUrl: null, price: 600 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: currentHours,
            unreadCount: 0,
            lastActivityAt: '2026-12-21T10:05:00.000Z',
            createdAt: '2026-12-21T10:00:00.000Z',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 4,
            messages: currentMessages,
          },
        })
      }
      if (path === `/api/pre-sales/${convNo}/messages` && req.method() === 'POST') {
        sentCount += 1
        const payload = (req.postDataJSON() as { body?: string; aiDisclosureVersion?: string }) ?? {}
        sentPayloads.push(payload)
        const body = payload.body ?? ''
        const nextMsg = {
          ...messages[0],
          id: 100 + sentCount,
          body,
        }
        return route.fulfill({
          status: 201,
          json: {
            conversationNo: convNo,
            merchantId: 10,
            merchantName: '示例店铺',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 101, name: '原咨询商品月卡', imageUrl: null, price: 600 },
            sourceProduct: { id: 101, name: '原咨询商品月卡', imageUrl: null, price: 600 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: currentHours,
            unreadCount: 0,
            lastActivityAt: '2026-12-21T10:06:00.000Z',
            createdAt: '2026-12-21T10:00:00.000Z',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 4 + sentCount,
            messages: [...currentMessages, nextMsg],
          },
        })
      }
      if (path === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        const payload = (req.postDataJSON() as { lastReadMessageId?: number }) ?? {}
        if (typeof payload.lastReadMessageId === 'number') readSubmissions.push(payload.lastReadMessageId)
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: payload.lastReadMessageId ?? 8, lastReadAt: '2026-12-21T10:05:00.000Z' } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'unused fixture route' } } })
    })

    return {
      setHours: (h: string) => { currentHours = h },
      setMessages: (m: typeof messages) => { currentMessages = m },
      setAnnouncements: (a: FixtureAnnouncement[]) => { currentAnnouncements = a },
      setWaitForDetailGate: (g: (() => Promise<void>) | null) => { waitForDetailGate = g },
      setWaitForAnnouncementsGate: (g: (() => Promise<void>) | null) => { waitForAnnouncementsGate = g },
      getSentCount: () => sentCount,
      sentPayloads,
      readSubmissions,
      clearReads: async () => {
        await targetPage.goto('about:blank')
        readSubmissions.length = 0
      },
    }
  }

  const mainFixture = await installFixtureRoutes(page)

  const cases = [
    { name: '320x568 normal AI chat', width: 320, height: 568, withSwitch: false, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 0, expectAboveFoldComposer: false },
    { name: '360x640 switch-product card', width: 360, height: 640, withSwitch: true, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 0, expectAboveFoldComposer: false },
    { name: '375x667 long serviceHoursText', width: 375, height: 667, withSwitch: false, hours: longHours, safeBottomPx: 0, expectAboveFoldComposer: false },
    { name: '667x375 landscape switch-product card', width: 667, height: 375, withSwitch: true, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 0, expectAboveFoldComposer: false },
    { name: '390x844 safe-area 0px long thread', width: 390, height: 844, withSwitch: false, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 0, expectAboveFoldComposer: true },
    { name: '390x844 safe-area 34px long thread', width: 390, height: 844, withSwitch: false, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 34, expectAboveFoldComposer: true },
    { name: '390x844 safe-area 34px + switch-product card', width: 390, height: 844, withSwitch: true, hours: '每日 09:00-23:00（北京时间）', safeBottomPx: 34, expectAboveFoldComposer: true },
  ] as const

  for (const scenario of cases) {
    mainFixture.setHours(scenario.hours)
    mainFixture.setMessages(messages)
    await page.setViewportSize({ width: scenario.width, height: scenario.height })
    await page.goto(`/pre-sales/${convNo}${scenario.withSwitch ? '?productId=202' : ''}`)
    await expect(page.getByTestId('presales-page')).toBeVisible()
    await expect(page.getByTestId('bottom-tab-bar'), scenario.name).toHaveCount(0)
    if (scenario.withSwitch) {
      await expect(page.getByTestId('presales-switch-product-card'), scenario.name).toBeVisible()
    }
    await page.evaluate((px) => {
      document.documentElement.style.setProperty('--safe-bottom', `${px}px`)
    }, scenario.safeBottomPx)

    // P2-R2-02: on regular mobile (390x844) long thread, assert composer & send button sit cleanly
    // inside the usable initial viewport (deducting safe-area) BEFORE any scrolling!
    const composer = page.getByTestId('presales-composer-input')
    const sendBtn = page.getByTestId('presales-composer-send')
    if (scenario.expectAboveFoldComposer) {
      const usableBottom = scenario.height - scenario.safeBottomPx
      const [composerBox, sendBox] = await Promise.all([composer.boundingBox(), sendBtn.boundingBox()])
      expect(composerBox, `${scenario.name}: composer boundingBox`).not.toBeNull()
      expect(sendBox, `${scenario.name}: sendBtn boundingBox`).not.toBeNull()
      expect(composerBox!.y + composerBox!.height, `${scenario.name}: composer bottom <= ${usableBottom}`).toBeLessThanOrEqual(usableBottom)
      expect(sendBox!.y + sendBox!.height, `${scenario.name}: send button bottom <= ${usableBottom}`).toBeLessThanOrEqual(usableBottom)
    }

    const metrics = await page.getByTestId('presales-message-list').evaluate((el) => {
      const initialScrollTop = el.scrollTop
      const initialDistanceFromBottom = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
      el.scrollTop = 0
      const afterUp = el.scrollTop
      el.scrollTop = el.scrollHeight
      const afterDown = el.scrollTop
      return {
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        initialDistanceFromBottom,
        scrolledUp: afterUp < initialScrollTop,
        scrolledDown: afterDown > afterUp,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    expect(metrics.clientHeight, `${scenario.name}: message list clientHeight`).toBeGreaterThanOrEqual(180)
    expect(metrics.scrollHeight, `${scenario.name}: message list scrollHeight > clientHeight`).toBeGreaterThan(metrics.clientHeight)
    expect(metrics.initialDistanceFromBottom, `${scenario.name}: initial open lands directly at bottom (latest message)`).toBeLessThanOrEqual(2)
    expect(metrics.scrolledUp, `${scenario.name}: message list scrolls up to older history`).toBe(true)
    expect(metrics.scrolledDown, `${scenario.name}: message list scrolls back to bottom`).toBe(true)
    expect(metrics.docOverflow, `${scenario.name}: zero horizontal overflow`).toBeLessThanOrEqual(0)

    await composer.scrollIntoViewIfNeeded()
    await composer.fill(`测试发送-${scenario.name}`)
    await expect(sendBtn, `${scenario.name}: send button enabled`).toBeEnabled()
    const prevSent = mainFixture.getSentCount()
    await sendBtn.click()
    await expect.poll(() => mainFixture.getSentCount(), { message: `${scenario.name}: send request delivered` }).toBe(prevSent + 1)
  }

  const originUrl = new URL(page.url()).origin

  // R2-03 + R3-01 + R3-03: Buyer pre-sales landscape / >=768px initial bottom landing with switch-product card
  // MUST keep the latest message genuinely visible inside native Chromium visualViewport (568x320, 667x375 & 844x390),
  // stay visible when delayed /api/announcements mounts AnnouncementBanner above <main> (R3-03),
  // AND preserve outer scroll-up yield across viewport-lock rotation & pinch-zoom transitions (R3-01).
  mainFixture.setHours('每日 09:00-23:00（北京时间）')
  mainFixture.setMessages(messages.slice(0, 8))
  const r303Announcement: FixtureAnnouncement = {
    id: 9303,
    title: '系统维护公告',
    content: '今晚将进行例行网络优化，期间客服通道保持在线，请放心咨询。',
    audience: 'all',
    priority: 100,
    presentation: 'important',
    maxImpressions: 5,
    version: 1,
    startsAt: '2026-12-20T00:00:00.000Z',
    endsAt: null,
    updatedAt: '2026-12-21T00:00:00.000Z',
    readAt: null,
    acknowledgedAt: null,
  }
  for (const vp of [
    { name: '568x320 landscape short-screen', width: 568, height: 320, rotateTo: { width: 320, height: 568 } as { width: number; height: number } | null },
    { name: '667x375 landscape short-screen', width: 667, height: 375, rotateTo: null },
    { name: '844x390 landscape >=768px', width: 844, height: 390, rotateTo: { width: 390, height: 844 } as { width: number; height: number } | null },
  ]) {
    let releaseAnnouncements!: () => void
    const announcementsGate = new Promise<void>((resolve) => {
      releaseAnnouncements = resolve
    })
    mainFixture.setAnnouncements([r303Announcement])
    mainFixture.setWaitForAnnouncementsGate(() => announcementsGate)

    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-bottom', '0px')
    })
    await expect(page.getByTestId('presales-message').nth(7)).toBeAttached()
    await expect(page.getByTestId('presales-switch-product-card')).toBeVisible()
    await page.waitForTimeout(80)
    const landscapeGeom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement | null
      const msgs = document.querySelectorAll('[data-testid="presales-message"]')
      const lastRect = msgs[msgs.length - 1]?.getBoundingClientRect()
      const vvH = window.visualViewport?.height ?? window.innerHeight
      return {
        scrollY: window.scrollY,
        innerDist: list ? Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight) : 999,
        lastTop: lastRect?.top ?? -1,
        lastBottom: lastRect?.bottom ?? 9999,
        vvH,
      }
    })
    expect(landscapeGeom.innerDist, `R2-03 ${vp.name}: inner list at exact bottom`).toBeLessThanOrEqual(2)
    expect(landscapeGeom.lastTop, `R2-03 ${vp.name}: latest message top inside viewport`).toBeGreaterThanOrEqual(0)
    expect(landscapeGeom.lastBottom, `R2-03 ${vp.name}: latest message bottom inside real visualViewport`).toBeLessThanOrEqual(landscapeGeom.vvH + 1)

    // R3-03: delayed /api/announcements mounts real AnnouncementBanner -> latest message MUST stay inside viewport!
    releaseAnnouncements()
    mainFixture.setWaitForAnnouncementsGate(null)
    await expect(page.getByText('系统维护公告')).toBeVisible()
    await expect.poll(
      () => page.evaluate(() => {
        const msgs = document.querySelectorAll('[data-testid="presales-message"]')
        const lastRect = msgs[msgs.length - 1]?.getBoundingClientRect()
        const vvH = window.visualViewport?.height ?? window.innerHeight
        return (lastRect?.bottom ?? 9999) - vvH
      }),
      { message: `R3-03 ${vp.name}: delayed AnnouncementBanner keeps latest message inside real visualViewport` },
    ).toBeLessThanOrEqual(1)

    // R3-01: user wheels outer UP to scrollY=0 -> rotate into viewport lock and back -> outer yield MUST survive!
    if (vp.rotateTo) {
      await page.mouse.move(Math.floor(vp.width / 2), 60)
      await page.mouse.wheel(0, -1200)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2)
      await page.setViewportSize(vp.rotateTo)
      await page.waitForTimeout(80)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.waitForTimeout(100)
      const afterRotateY = await page.evaluate(() => window.scrollY)
      expect(afterRotateY, `R3-01 ${vp.name}: outer scroll-up yield survives rotation through viewport lock`).toBeLessThanOrEqual(2)
    }
  }
  mainFixture.setAnnouncements([])
  mainFixture.setWaitForAnnouncementsGate(null)

  // R3-01 & R4-02 pinch-zoom:
  // 1) Scroll outer UP first, then scale 1 -> 1.5 -> 1 -> outer yield survives (R3-01).
  // 2) Scale 1 -> 1.5 first, scroll outer UP DURING zoom, then exit 1.5 -> 1 -> outer yield survives (R4-02).
  {
    const cdpMain = await page.context().newCDPSession(page)
    try {
      await page.setViewportSize({ width: 568, height: 320 })
      await page.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(page.getByTestId('presales-message').nth(7)).toBeAttached()
      await expect(page.getByTestId('presales-switch-product-card')).toBeVisible()
      await page.waitForTimeout(80)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
      await page.mouse.move(280, 60)
      await page.mouse.wheel(0, -1200)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2)
      await cdpMain.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 })
      await page.waitForTimeout(80)
      await cdpMain.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
      await page.waitForTimeout(100)
      expect(await page.evaluate(() => window.scrollY), 'R3-01 568x320: outer scroll-up yield survives 1 -> 1.5 -> 1 pinch-zoom').toBeLessThanOrEqual(2)

      // R4-02 reverse order: fresh load at 568x320 -> zoom to 1.5 -> wheel outer UP during zoom -> exit zoom!
      await page.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(page.getByTestId('presales-message').nth(7)).toBeAttached()
      await expect(page.getByTestId('presales-switch-product-card')).toBeVisible()
      await page.waitForTimeout(80)
      const initialYBeforeZoom = await page.evaluate(() => window.scrollY)
      expect(initialYBeforeZoom, 'R4-02: initial 568x320 aligned down').toBeGreaterThan(0)
      await cdpMain.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 })
      await page.waitForTimeout(80)
      await page.mouse.move(280, 60)
      await page.mouse.wheel(0, -1200)
      await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'R4-02: wheeled outer up during 1.5x zoom' }).toBeLessThanOrEqual(2)
      await cdpMain.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
      await page.waitForTimeout(120)
      expect(await page.evaluate(() => window.scrollY), 'R4-02 568x320: outer scroll-up DURING pinch-zoom stays at 0 after zoom exit').toBeLessThanOrEqual(2)
    } finally {
      await cdpMain.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 }).catch(() => {})
      await cdpMain.detach().catch(() => {})
    }
  }

  // P2-R2-01 + R2-01 (Buyer Pre-Sales outer yield + R4 outer-viewport /read gate):
  // On 667x320 landscape (short-screen degraded) with compact messages:
  // 1) Initial open aligns outer viewport so message #2 is genuinely visible and marked read (R2-03).
  // 2) Buyer scrolls outer window UP to scrollY=0 (inner still has ZERO overflow <= 48 while sentinel
  //    sits below 320px). When compact message #3 arrives via background sync, outer MUST stay at 0
  //    (R2-01 outer yield) AND ONLY outer viewport intersection blocks /read for #3 (P2-R2-01)!
  // Note: Order B slimmed the disclosure strip & inline product card (~25px saved at 667px landscape),
  // so 350px now fits message #3 on-screen (sentinel y≈345); 320px exercises the exact same offscreen-sentinel gate.
  await mainFixture.clearReads()
  mainFixture.setHours('每日 09:00-23:00（北京时间）')
  const compactMsgs = [
    { ...messages[0], id: 1, body: '请问支持 macOS 吗？' },
    { ...messages[1], id: 2, body: '支持 macOS 与 Windows，下单后自动发货。' },
  ]
  mainFixture.setMessages(compactMsgs)
  await page.setViewportSize({ width: 667, height: 320 })
  await page.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-bottom', '0px')
  })
  await expect(page.getByTestId('presales-message').nth(1)).toBeAttached()
  await expect(page.getByTestId('presales-switch-product-card')).toBeVisible()
  await expect.poll(() => mainFixture.readSubmissions, { message: 'P2-R2-01: initial open aligns message #2 on-screen and marks read' }).toContain(2)

  // Scroll outer window UP to top (scrollY = 0) so bottom sentinel sits below 320px while inner stays at bottom!
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
    window.dispatchEvent(new Event('scroll'))
  })
  mainFixture.readSubmissions.length = 0
  mainFixture.setMessages([
    ...compactMsgs,
    { ...messages[2], id: 3, body: '支持自动续费。' },
  ])
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByTestId('presales-message').nth(2)).toBeAttached()
  const outerGateMetrics = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement | null
    const sentinel = document.querySelector('[data-testid="presales-bottom-sentinel"]') as HTMLElement | null
    return {
      windowScrollY: window.scrollY,
      innerOverflow: list ? list.scrollHeight - list.scrollTop - list.clientHeight : 999,
      listTop: list?.getBoundingClientRect().top ?? -1,
      sentinelTop: sentinel?.getBoundingClientRect().top ?? -1,
    }
  })
  expect(outerGateMetrics.windowScrollY, 'R2-01 PreSales: outer scroll-up yields when message #3 arrives').toBeLessThanOrEqual(2)
  expect(outerGateMetrics.innerOverflow, 'P2-R2-01: inner container is already at bottom (<= 48px)').toBeLessThanOrEqual(48)
  expect(outerGateMetrics.listTop, 'P2-R2-01: compact immersive layout keeps message list on-screen').toBeLessThan(320)
  expect(outerGateMetrics.sentinelTop, 'P2-R2-01: bottom sentinel sits below 320px outer viewport').toBeGreaterThan(320)
  await page.waitForTimeout(350)
  expect(mainFixture.readSubmissions, 'P2-R2-01: MUST NOT submit /read for #3 while sentinel is offscreen even when inner scroll is at bottom').toEqual([])
  await page.getByTestId('presales-bottom-sentinel').scrollIntoViewIfNeeded()
  await expect.poll(() => mainFixture.readSubmissions, { message: 'P2-R2-01: submits /read for #3 once outer viewport scrolls sentinel into view' }).toContain(3)

  // Verify compact mobile long-hours threads land at bottom on open (marking visible messages read),
  // then when buyer scrolls UP into older history so sentinel sits below viewport, newly arrived messages
  // MUST NOT advance /read until the buyer scrolls back to bottom!
  const offscreenSentinelCases = [
    { name: '320x568 thread + long hours (scrolled-up offscreen sentinel)', width: 320, height: 568, withSwitch: false, hours: longHours, msgCount: 5 },
    { name: '320x568 thread + long hours + switch card (scrolled-up offscreen sentinel)', width: 320, height: 568, withSwitch: true, hours: longHours, msgCount: 5 },
  ] as const

  for (const scenario of offscreenSentinelCases) {
    await mainFixture.clearReads()
    mainFixture.setHours(scenario.hours)
    mainFixture.setMessages(messages.slice(0, scenario.msgCount))
    await page.setViewportSize({ width: scenario.width, height: scenario.height })
    await page.goto(`${originUrl}/pre-sales/${convNo}${scenario.withSwitch ? '?productId=202' : ''}`)
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-bottom', '0px')
    })
    await expect(page.getByTestId('presales-message').nth(scenario.msgCount - 1)).toBeAttached()
    if (scenario.withSwitch) {
      await expect(page.getByTestId('presales-switch-product-card'), scenario.name).toBeVisible()
    }
    await expect.poll(() => mainFixture.readSubmissions, { message: `${scenario.name}: initial bottom landing marks visible messages read` }).toContain(scenario.msgCount)

    // Scroll UP to older history so bottom sentinel moves below the viewport, then simulate a new incoming message.
    await page.getByTestId('presales-message-list').evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    const { listTop, sentinelTop } = await page.evaluate(() => ({
      listTop: document.querySelector('[data-testid="presales-message-list"]')?.getBoundingClientRect().top ?? -1,
      sentinelTop: document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect().top ?? -1,
    }))
    expect(listTop, `${scenario.name}: compact immersive layout keeps message list on-screen`).toBeLessThan(scenario.height)
    expect(sentinelTop, `${scenario.name}: scrolled-up bottom sentinel sits below viewport`).toBeGreaterThan(scenario.height)

    // Add a new message and trigger foreground visibility sync while buyer stays scrolled up -> MUST NOT advance /read!
    const nextMsgId = scenario.msgCount + 1
    mainFixture.setMessages(messages.slice(0, nextMsgId))
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('presales-message').nth(nextMsgId - 1)).toBeAttached()
    await page.waitForTimeout(300)
    expect(mainFixture.readSubmissions, `${scenario.name}: MUST NOT advance /read to new message while offscreen`).not.toContain(nextMsgId)

    // Once user scrolls the bottom sentinel / latest message back into viewport, /read advances to latest message.
    await page.getByTestId('presales-bottom-sentinel').scrollIntoViewIfNeeded()
    await expect.poll(() => mainFixture.readSubmissions, { message: `${scenario.name}: submits /read once scrolled back into view` }).toContain(nextMsgId)
  }

  // P2-R3-01: zoomed mobile visualViewport with non-zero offsetTop must advance /read once panned onto the bottom sentinel.
  let releaseDetailGate!: () => void
  const detailGatePromise = new Promise<void>((resolve) => {
    releaseDetailGate = resolve
  })

  const mobileCtx = await browser.newContext({
    baseURL: originUrl,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  })
  try {
    const mobilePage = await mobileCtx.newPage()
    const mobileFixture = await installFixtureRoutes(mobilePage)
    mobileFixture.setHours('每日 09:00-23:00（北京时间）')
    mobileFixture.setMessages(messages.slice(0, 2))
    mobileFixture.setWaitForDetailGate(() => detailGatePromise)
    const cdp = await mobileCtx.newCDPSession(mobilePage)
    await mobilePage.goto(`/pre-sales/${convNo}`, { waitUntil: 'domcontentloaded' })
    await expect(mobilePage.getByTestId('presales-chat-skeleton')).toBeVisible()
    // Apply 2x mobile pinch-zoom BEFORE conversation messages render so initial mount happens under zoomed viewport.
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
    releaseDetailGate()
    mobileFixture.setWaitForDetailGate(null)

    await expect(mobilePage.getByTestId('presales-message').nth(1)).toBeAttached()
    const beforePan = await mobilePage.evaluate(() => ({
      offsetTop: window.visualViewport?.offsetTop ?? 0,
      vvHeight: window.visualViewport?.height ?? window.innerHeight,
      sentinelTop: document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect().top ?? -1,
    }))
    expect(beforePan.vvHeight, '2x zoom shrinks visualViewport height').toBeLessThan(500)
    expect(beforePan.sentinelTop, 'sentinel starts below zoomed initial visualViewport').toBeGreaterThan(beforePan.offsetTop + beforePan.vvHeight)
    await mobilePage.waitForTimeout(350)
    expect(mobileFixture.readSubmissions, 'P2-R3-01: MUST NOT submit /read while sentinel is below zoomed visualViewport').toEqual([])

    // Pan visualViewport downward via real touch drag so visualViewport.offsetTop > 0 (while window.scrollY stays 0)
    // and the bottom sentinel enters [offsetTop, offsetTop + height].
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 350 }] })
    for (let y = 320; y >= 100; y -= 30) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 100, y }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const afterPan = await mobilePage.evaluate(() => ({
      scrollY: window.scrollY,
      offsetTop: window.visualViewport?.offsetTop ?? 0,
      vvHeight: window.visualViewport?.height ?? window.innerHeight,
      sentinelTop: document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect().top ?? -1,
    }))
    expect(afterPan.offsetTop, 'P2-R3-01: visualViewport offsetTop > 0 after touch pan').toBeGreaterThan(0)
    expect(afterPan.sentinelTop, 'P2-R3-01: sentinel within panned visualViewport').toBeLessThanOrEqual(afterPan.offsetTop + afterPan.vvHeight)
    await expect.poll(() => mobileFixture.readSubmissions, { message: 'P2-R3-01: submits /read after panning zoomed visualViewport onto sentinel' }).toContain(2)
  } finally {
    await mobileCtx.close()
  }

  // Mobile iOS keyboard visualViewport simulation: verify shell locks to visualViewport (offsetTop + height),
  // AiDisclosureBanner stays genuinely visible inside visualViewport, product bar auto-collapses with restore entry,
  // and sending a message includes aiDisclosureVersion="1.2".
  const kbCtx = await browser.newContext({
    baseURL: originUrl,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const kbPage = await kbCtx.newPage()
    await kbPage.addInitScript(() => {
      const listeners = new Map<string, Set<() => void>>()
      const fakeVv = {
        width: 390,
        height: 844,
        offsetTop: 0,
        offsetLeft: 0,
        pageTop: 0,
        pageLeft: 0,
        scale: 1,
        addEventListener(type: string, fn: () => void) {
          if (!listeners.has(type)) listeners.set(type, new Set())
          listeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn)
        },
      }
      Object.defineProperty(window, 'visualViewport', {
        configurable: true,
        get: () => fakeVv,
      })
      ;(window as unknown as { __setFakeVisualViewport?: (h: number, top: number) => void }).__setFakeVisualViewport = (
        h: number,
        top: number,
      ) => {
        fakeVv.width = window.innerWidth
        fakeVv.height = h
        fakeVv.offsetTop = top
        fakeVv.pageTop = top
        listeners.get('resize')?.forEach((fn) => fn())
        listeners.get('scroll')?.forEach((fn) => fn())
      }
    })
    const kbFixture = await installFixtureRoutes(kbPage)
    kbFixture.setHours('每日 09:00-23:00（北京时间）')
    kbFixture.setMessages(messages.slice(0, 4))
    await kbPage.goto(`/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()
    await expect(kbPage.getByTestId('cs-ai-disclosure-banner')).toBeVisible()

    // Open soft keyboard with non-zero iOS visualViewport.offsetTop.
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (h: number, top: number) => void }).__setFakeVisualViewport(460, 80)
    })

    await expect(kbPage.getByTestId('presales-mobile-appbar')).toHaveAttribute('data-keyboard-compact', 'true')
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
    await expect(kbPage.getByTestId('presales-reception-badge')).toBeVisible()
    await expect(kbPage.getByTestId('presales-product-bar-restore')).toBeVisible()
    await expect(kbPage.getByTestId('presales-switch-product-card')).toHaveCount(0)

    const kbGeom = await kbPage.evaluate(() => {
      const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
      const input = document.querySelector('[data-testid="presales-composer-input"]')?.getBoundingClientRect()
      const vv = window.visualViewport!
      return {
        vvTop: vv.offsetTop,
        vvBottom: vv.offsetTop + vv.height,
        bannerTop: banner?.top ?? -1,
        bannerBottom: banner?.bottom ?? -1,
        inputBottom: input?.bottom ?? -1,
      }
    })
    expect(kbGeom.bannerTop, 'keyboard mode: AI disclosure top >= visualViewport.offsetTop').toBeGreaterThanOrEqual(kbGeom.vvTop)
    expect(kbGeom.bannerBottom, 'keyboard mode: AI disclosure bottom <= visualViewport bottom').toBeLessThanOrEqual(kbGeom.vvBottom)
    expect(kbGeom.inputBottom, 'keyboard mode: composer fits inside visualViewport').toBeLessThanOrEqual(kbGeom.vvBottom)

    const beforeSent = kbFixture.sentPayloads.length
    await kbPage.getByTestId('presales-composer-input').fill('iOS 键盘态真实发送')
    await kbPage.getByTestId('presales-composer-send').click()
    await expect.poll(() => kbFixture.sentPayloads.length).toBe(beforeSent + 1)
    expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1]).toEqual({
      body: 'iOS 键盘态真实发送',
      aiDisclosureVersion: '1.2',
    })

    // P1-06 + R2-03 + R3-02 + R4-01: ultra-short landscape soft-keyboard viewport (667x375 -> vv.height=170px & 190px),
    // including expanded product card + multi-line composer input + 8-message thread scrolling to bottom:
    // AppBar (back, reception status, more menu), disclosure banner, AND composer MUST stay inside [vvTop, vvBottom]
    // even after scrolling to the bottom; /read stays blocked when sentinel is occluded behind sticky composer (40px from bottom)
    // and advances to message 8 once scrolled to bottom; sending attaches aiDisclosureVersion="1.2".
    await kbFixture.clearReads()
    kbFixture.setMessages(messages.slice(0, 8))
    await kbPage.setViewportSize({ width: 667, height: 375 })
    await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
    for (const ultraHeight of [190, 170]) {
      await kbPage.evaluate((h) => {
        ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(h, 0)
      }, ultraHeight)
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')

      // R5-03: wait deterministically for auto-collapse on first keyboard open, then expand & assert card stays visible.
      if (ultraHeight === 190) {
        await expect(kbPage.getByTestId('presales-product-bar-restore')).toBeVisible()
        await kbPage.getByTestId('presales-product-bar-expand').click()
      }
      await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()
      await kbPage.getByTestId('presales-composer-input').fill(`第一行\n第二行\n第三行-${ultraHeight}`)

      // Scroll outer panel all the way to bottom to verify sticky AppBar + disclosure + composer stay onscreen (R4-01).
      await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
        el.scrollTop = el.scrollHeight
        el.dispatchEvent(new Event('scroll'))
      })

      const ultraGeom = await kbPage.evaluate(() => {
        const panel = document.querySelector('[data-testid="presales-chat-panel"]')
        const appbar = document.querySelector('[data-testid="presales-mobile-appbar"]')?.getBoundingClientRect()
        const back = document.querySelector('[data-testid="presales-back-link"]')?.getBoundingClientRect()
        const reception = document.querySelector('[data-testid="presales-reception-badge"]')?.getBoundingClientRect()
        const more = document.querySelector('[data-testid="presales-more-menu-trigger"]')?.getBoundingClientRect()
        const stickyTop = document.querySelector('[data-testid="presales-sticky-top"]')?.getBoundingClientRect()
        const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
        const composerShell = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
        const input = document.querySelector('[data-testid="presales-composer-input"]')?.getBoundingClientRect()
        const send = document.querySelector('[data-testid="presales-composer-send"]')?.getBoundingClientRect()
        const vv = window.visualViewport!
        return {
          scrollTop: panel?.scrollTop ?? 0,
          vvTop: vv.offsetTop,
          vvBottom: vv.offsetTop + vv.height,
          appbarTop: appbar?.top ?? -1,
          appbarBottom: appbar?.bottom ?? -1,
          backTop: back?.top ?? -1,
          backBottom: back?.bottom ?? -1,
          receptionTop: reception?.top ?? -1,
          receptionBottom: reception?.bottom ?? -1,
          moreTop: more?.top ?? -1,
          moreBottom: more?.bottom ?? -1,
          stickyTopBottom: stickyTop?.bottom ?? -1,
          bannerTop: banner?.top ?? -1,
          bannerBottom: banner?.bottom ?? -1,
          composerTop: composerShell?.top ?? -1,
          inputTop: input?.top ?? -1,
          inputBottom: input?.bottom ?? -1,
          sendTop: send?.top ?? -1,
          sendBottom: send?.bottom ?? -1,
        }
      })
      expect(ultraGeom.scrollTop, `R4-01 (${ultraHeight}px): outer panel actually scrolled`).toBeGreaterThan(0)
      expect(ultraGeom.appbarTop, `R4-01 (${ultraHeight}px): AppBar stays onscreen after scroll`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.appbarBottom, `R4-01 (${ultraHeight}px): AppBar bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.backTop, `R4-01 (${ultraHeight}px): back button stays onscreen`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.backBottom, `R4-01 (${ultraHeight}px): back button bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.receptionTop, `R4-01 (${ultraHeight}px): reception badge stays onscreen`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.receptionBottom, `R4-01 (${ultraHeight}px): reception badge bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.moreTop, `R4-01 (${ultraHeight}px): more menu button stays onscreen`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.moreBottom, `R4-01 (${ultraHeight}px): more menu button bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.bannerTop, `P1-06 (${ultraHeight}px): disclosure top >= vvTop`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.bannerBottom, `P1-06 (${ultraHeight}px): disclosure bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.stickyTopBottom, `R4-01 (${ultraHeight}px): unobstructed gap between sticky top and composer`).toBeLessThan(ultraGeom.composerTop)
      expect(ultraGeom.inputTop, `P1-06 (${ultraHeight}px): composer input top >= vvTop`).toBeGreaterThanOrEqual(ultraGeom.vvTop)
      expect(ultraGeom.inputBottom, `P1-06 (${ultraHeight}px): composer input bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
      expect(ultraGeom.sendBottom, `P1-06 (${ultraHeight}px): send button bottom <= vvBottom`).toBeLessThanOrEqual(ultraGeom.vvBottom)
    }

    // R2-03 + R3-02 + R5-04 + R1-05: in 170px ultra-compact mode, landing at bottom marks visible #7 read;
    // then scroll up to mount #8 without marking it read, position panel strictly 40px from bottom so
    // inner 48px tolerance AND 2D visualViewport intersection BOTH pass while ONLY sticky composer occlusion
    // blocks /read for #8, verify those preconditions explicitly, then scroll to bottom and verify #8 submits!
    await kbFixture.clearReads()
    kbFixture.setMessages(messages.slice(0, 7))
    await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-message').nth(6)).toBeAttached()
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(170, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
    await expect.poll(() => kbFixture.readSubmissions, { message: 'R2-03: ultra-compact bottom landing marks #7 read' }).toContain(7)

    // Scroll to history top so newly mounted #8 does NOT auto-pin or advance /read yet.
    await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    kbFixture.setMessages(messages.slice(0, 8))
    await kbPage.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()

    // Now position panel strictly 40px above bottom AFTER #8 is rendered so sentinel sits inside [0, 170]
    // and behind the sticky composer (R1-05: genuinely exercises sticky occlusion branch!).
    const r302Preconditions = await kbPage.evaluate(() => {
      const panel = document.querySelector('[data-testid="presales-chat-panel"]') as HTMLElement
      panel.scrollTop = Math.max(0, panel.scrollHeight - panel.clientHeight - 40)
      panel.dispatchEvent(new Event('scroll'))
      const sentinel = document.querySelector('[data-testid="presales-bottom-sentinel"]')!.getBoundingClientRect()
      const composer = document.querySelector('[data-testid="presales-composer-shell"]')!.getBoundingClientRect()
      return {
        distFromBottom: Math.max(0, panel.scrollHeight - panel.scrollTop - panel.clientHeight),
        sentinelTop: sentinel.top,
        sentinelBottom: sentinel.bottom,
        composerTop: composer.top,
      }
    })
    expect(r302Preconditions.distFromBottom, 'R1-05 precondition: within 48px inner bottom tolerance').toBeLessThanOrEqual(48)
    expect(r302Preconditions.sentinelTop, 'R1-05 precondition: sentinel inside [0, 170] visualViewport').toBeGreaterThanOrEqual(0)
    expect(r302Preconditions.sentinelBottom, 'R1-05 precondition: sentinel bottom <= 170 visualViewport').toBeLessThanOrEqual(170)
    expect(r302Preconditions.sentinelTop, 'R1-05 precondition: sentinel genuinely occluded behind sticky composer').toBeGreaterThanOrEqual(r302Preconditions.composerTop)

    await kbPage.waitForTimeout(150)
    expect(kbFixture.readSubmissions, 'R3-02 (170px): sentinel behind sticky composer MUST NOT advance /read to #8').not.toContain(8)
    await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll'))
    })
    await expect.poll(() => kbFixture.readSubmissions, { message: 'R2-03: ultra-compact panel scroll-to-bottom advances /read to #8' }).toContain(8)

    await kbPage.getByTestId('presales-composer-input').fill('第一行\n第二行\n第三行-170')
    const beforeUltraSend = kbFixture.sentPayloads.length
    await kbPage.getByTestId('presales-composer-send').click()
    await expect.poll(() => kbFixture.sentPayloads.length).toBe(beforeUltraSend + 1)
    expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1]).toEqual({
      body: '第一行\n第二行\n第三行-170',
      aiDisclosureVersion: '1.2',
    })

    // R5-01: real unread important AnnouncementBanner + 667x375 ultra-short keyboard (170px & 190px),
    // both 3-line draft AND 1,500-char draft: sticky top MUST NOT overlap composer/send, real hit-test & Playwright
    // click on Send MUST fire POST with aiDisclosureVersion="1.2", and More menu -> 结束咨询 MUST stay clickable!
    kbFixture.setAnnouncements([
      {
        id: 701,
        title: '系统维护重要公告',
        content: '平台将于今晚进行短时网络优化，咨询记录与余额不受影响，请放心使用。',
        audience: 'all',
        priority: 100,
        presentation: 'important',
        maxImpressions: 3,
        version: 1,
        startsAt: '2026-12-20T00:00:00.000Z',
        endsAt: null,
        updatedAt: '2026-12-20T00:00:00.000Z',
        readAt: null,
        acknowledgedAt: null,
      },
    ])
    for (const annCase of [
      { vvHeight: 170, draft: '公告下第一行\n第二行\n第三行', label: '170px + 3-line + announcement' },
      { vvHeight: 170, draft: '公'.repeat(1500), label: '170px + 1500 chars + announcement' },
      { vvHeight: 190, draft: '公'.repeat(1500), label: '190px + 1500 chars + announcement' },
    ]) {
      await kbFixture.clearReads()
      await kbPage.setViewportSize({ width: 667, height: 375 })
      await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(kbPage.getByTestId('announcement-banner'), annCase.label).toBeVisible()
      await expect(kbPage.getByTestId('presales-switch-product-card'), annCase.label).toBeVisible()

      await kbPage.evaluate((vh) => {
        ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(vh, 0)
      }, annCase.vvHeight)
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
      await kbPage.getByTestId('presales-composer-input').fill(annCase.draft)

      const annGeom = await kbPage.evaluate(() => {
        const stickyTop = document.querySelector('[data-testid="presales-sticky-top"]')?.getBoundingClientRect()
        const composerShell = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
        const sendEl = document.querySelector('[data-testid="presales-composer-send"]') as HTMLElement | null
        const sendRect = sendEl?.getBoundingClientRect()
        const hitCenter = sendRect
          ? document.elementFromPoint(sendRect.left + sendRect.width / 2, sendRect.top + sendRect.height / 2)
          : null
        const vv = window.visualViewport!
        return {
          vvTop: vv.offsetTop,
          vvBottom: vv.offsetTop + vv.height,
          stickyTopBottom: stickyTop?.bottom ?? -1,
          composerTop: composerShell?.top ?? -1,
          composerBottom: composerShell?.bottom ?? -1,
          sendHitIsSend: Boolean(sendEl && hitCenter && (hitCenter === sendEl || sendEl.contains(hitCenter))),
        }
      })
      expect(annGeom.stickyTopBottom, `R5-01 (${annCase.label}): positive unobstructed window between sticky top and composer`).toBeLessThan(annGeom.composerTop)
      expect(annGeom.composerBottom, `R5-01 (${annCase.label}): composer fits inside visualViewport`).toBeLessThanOrEqual(annGeom.vvBottom)
      expect(annGeom.sendHitIsSend, `R5-01 (${annCase.label}): send button center hit-test hits send (not sticky top)`).toBe(true)

      const beforeAnnSend = kbFixture.sentPayloads.length
      await kbPage.getByTestId('presales-composer-send').click()
      await expect.poll(() => kbFixture.sentPayloads.length, { message: `R5-01 (${annCase.label}): real click sends POST` }).toBe(beforeAnnSend + 1)
      expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1].aiDisclosureVersion).toBe('1.2')

      // Verify More menu opens within viewport bounds and 结束咨询 is clickable without interception.
      await kbPage.getByTestId('presales-more-menu-trigger').click()
      await expect(kbPage.getByTestId('presales-more-menu')).toBeVisible()
      const menuBottom = await kbPage.evaluate(() => document.querySelector('[data-testid="presales-more-menu"]')?.getBoundingClientRect().bottom ?? 9999)
      expect(menuBottom, `R5-01 (${annCase.label}): More menu fits inside visualViewport`).toBeLessThanOrEqual(annCase.vvHeight)
      await kbPage.getByTestId('presales-close-button').click()
      await expect(kbPage.getByRole('heading', { name: '结束售前咨询？' })).toBeVisible()
      await kbPage.keyboard.press('Escape')
    }
    kbFixture.setAnnouncements([])

    // R4-02 + R5-02 + R5-03: 279/280/320px at 320x568 and 300px with --safe-top: 20px at 375x667,
    // deterministically expanding product card AFTER keyboard auto-collapse settles, asserting product card
    // stays expanded for BOTH 1,499 and 1,500 chars, counter is hidden at 1,499 and 100% unclipped at 1,500,
    // AND (R5-02) sending in dynamic compact layout (280px & 300px+safe-top) keeps the new message & sentinel
    // visible inside [vvTop, vvBottom] after releasing compact layout back to scrollRef!
    const r402Cases: Array<{ width: number; height: number; vvHeight: number; safeTop: string; verifyPostSendScroll: boolean }> = [
      { width: 320, height: 568, vvHeight: 279, safeTop: '0px', verifyPostSendScroll: false },
      { width: 320, height: 568, vvHeight: 280, safeTop: '0px', verifyPostSendScroll: true },
      { width: 320, height: 568, vvHeight: 320, safeTop: '0px', verifyPostSendScroll: false },
      { width: 375, height: 667, vvHeight: 300, safeTop: '20px', verifyPostSendScroll: true },
    ]
    for (const c of r402Cases) {
      await kbFixture.clearReads()
      await kbPage.setViewportSize({ width: c.width, height: c.height })
      await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()
      await kbPage.evaluate(({ vh, st }) => {
        document.documentElement.style.setProperty('--safe-top', st)
        ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(vh, 0)
      }, { vh: c.vvHeight, st: c.safeTop })

      // R5-03: wait deterministically for keyboard state & auto-collapse before expanding product card.
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
      await expect(kbPage.getByTestId('presales-product-bar-restore')).toBeVisible()
      await kbPage.getByTestId('presales-product-bar-expand').click()
      await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()

      // 1,499 chars: counter stays hidden on mobile, product card stays expanded.
      await kbPage.getByTestId('presales-composer-input').fill('字'.repeat(1499))
      await expect(kbPage.getByTestId('presales-char-counter')).toHaveCount(0)
      await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()

      // 1,500 chars: counter appears and MUST remain 100% unclipped inside [vvTop, vvBottom] with product card still expanded.
      await kbPage.getByTestId('presales-composer-input').fill('字'.repeat(1500))
      await expect(kbPage.getByTestId('presales-switch-product-card')).toBeVisible()
      await expect(kbPage.getByTestId('presales-char-counter')).toBeVisible()
      await expect(kbPage.getByTestId('presales-char-counter')).toHaveText('1500 / 2000')

      const geom = await kbPage.evaluate(() => {
        const appbar = document.querySelector('[data-testid="presales-mobile-appbar"]')?.getBoundingClientRect()
        const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
        const input = document.querySelector('[data-testid="presales-composer-input"]')?.getBoundingClientRect()
        const send = document.querySelector('[data-testid="presales-composer-send"]')?.getBoundingClientRect()
        const counter = document.querySelector('[data-testid="presales-char-counter"]')?.getBoundingClientRect()
        const vv = window.visualViewport!
        return {
          vvTop: vv.offsetTop,
          vvBottom: vv.offsetTop + vv.height,
          appbarTop: appbar?.top ?? -1,
          bannerTop: banner?.top ?? -1,
          bannerBottom: banner?.bottom ?? -1,
          inputTop: input?.top ?? -1,
          inputBottom: input?.bottom ?? -1,
          sendBottom: send?.bottom ?? -1,
          counterTop: counter?.top ?? -1,
          counterBottom: counter?.bottom ?? -1,
          counterHeight: counter?.height ?? 0,
        }
      })
      const label = `R4-02 (${c.width}x${c.height}, vv=${c.vvHeight}, safeTop=${c.safeTop})`
      expect(geom.appbarTop, `${label}: AppBar top >= vvTop`).toBeGreaterThanOrEqual(geom.vvTop)
      expect(geom.bannerTop, `${label}: disclosure top >= vvTop`).toBeGreaterThanOrEqual(geom.vvTop)
      expect(geom.bannerBottom, `${label}: disclosure bottom <= vvBottom`).toBeLessThanOrEqual(geom.vvBottom)
      expect(geom.inputTop, `${label}: input top >= vvTop`).toBeGreaterThanOrEqual(geom.vvTop)
      expect(geom.inputBottom, `${label}: input bottom <= vvBottom`).toBeLessThanOrEqual(geom.vvBottom)
      expect(geom.sendBottom, `${label}: send bottom <= vvBottom`).toBeLessThanOrEqual(geom.vvBottom)
      expect(geom.counterHeight, `${label}: counter height > 0`).toBeGreaterThan(0)
      expect(geom.counterTop, `${label}: counter top >= vvTop`).toBeGreaterThanOrEqual(geom.vvTop)
      expect(geom.counterBottom, `${label}: counter bottom <= vvBottom (zero clipping)`).toBeLessThanOrEqual(geom.vvBottom)

      if (c.verifyPostSendScroll) {
        // R5-02: scroll dynamic compact layout to bottom, send 1,500-char message (clearing draft & releasing
        // compact fallback back to scrollRef) -> bottom sentinel MUST remain inside [vvTop, vvBottom]!
        await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
        await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
          el.scrollTop = el.scrollHeight
          el.dispatchEvent(new Event('scroll'))
        })
        const beforeSend = kbFixture.sentPayloads.length
        await kbPage.getByTestId('presales-composer-send').click()
        await expect.poll(() => kbFixture.sentPayloads.length).toBe(beforeSend + 1)
        expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1].aiDisclosureVersion).toBe('1.2')
        await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'false')
        await kbPage.waitForTimeout(250)

        const postSendGeom = await kbPage.evaluate(() => {
          const panel = document.querySelector('[data-testid="presales-chat-panel"]')
          const sentinel = document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect()
          const composerShell = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
          const vv = window.visualViewport!
          return {
            panelScrollTop: panel?.scrollTop ?? -1,
            vvTop: vv.offsetTop,
            vvBottom: vv.offsetTop + vv.height,
            sentinelTop: sentinel?.top ?? -1,
            sentinelBottom: sentinel?.bottom ?? -1,
            composerTop: composerShell?.top ?? -1,
          }
        })
        expect(postSendGeom.panelScrollTop, `R5-02 (${label}): outer panel scrollTop reset to 0`).toBe(0)
        expect(postSendGeom.sentinelTop, `R5-02 (${label}): sentinel stays onscreen after layout release`).toBeGreaterThanOrEqual(postSendGeom.vvTop)
        expect(postSendGeom.sentinelBottom, `R5-02 (${label}): sentinel sits above composer inside viewport`).toBeLessThanOrEqual(postSendGeom.composerTop + 2)
      }
    }
    await kbPage.evaluate(() => {
      document.documentElement.style.removeProperty('--safe-top')
    })

    // R6-01: extreme short landscape keyboards with 1,500 chars (667x375 170px+safe-top:20px, 667x375 150px, 568x320 145px)
    // scrolled to bottom MUST keep AI disclosure banner, AppBar, counter, AND Send simultaneously onscreen with ZERO overlap,
    // and real Playwright click on Send MUST include aiDisclosureVersion="1.2"!
    const r601Cases = [
      { width: 667, height: 375, vvHeight: 170, safeTop: '20px', label: '667x375 vv=170 safeTop=20px' },
      { width: 667, height: 375, vvHeight: 150, safeTop: '0px', label: '667x375 vv=150 safeTop=0px' },
      { width: 568, height: 320, vvHeight: 145, safeTop: '0px', label: '568x320 vv=145 safeTop=0px' },
    ]
    for (const c of r601Cases) {
      await kbFixture.clearReads()
      kbFixture.setMessages(messages.slice(0, 8))
      await kbPage.setViewportSize({ width: c.width, height: c.height })
      await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
      await kbPage.evaluate(({ vh, st }) => {
        document.documentElement.style.setProperty('--safe-top', st)
        ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(vh, 0)
      }, { vh: c.vvHeight, st: c.safeTop })
      await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')

      await kbPage.getByTestId('presales-composer-input').fill('极'.repeat(1500))
      await expect(kbPage.getByTestId('presales-char-counter')).toHaveText('1500 / 2000')

      await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
        el.scrollTop = el.scrollHeight
        el.dispatchEvent(new Event('scroll'))
      })

      const r601Geom = await kbPage.evaluate(() => {
        const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
        const counter = document.querySelector('[data-testid="presales-char-counter"]')?.getBoundingClientRect()
        const composerShell = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
        const sendEl = document.querySelector('[data-testid="presales-composer-send"]') as HTMLElement | null
        const sendRect = sendEl?.getBoundingClientRect()
        const hitCenter = sendRect
          ? document.elementFromPoint(sendRect.left + sendRect.width / 2, sendRect.top + sendRect.height / 2)
          : null
        const vv = window.visualViewport!
        return {
          vvTop: vv.offsetTop,
          vvBottom: vv.offsetTop + vv.height,
          bannerTop: banner?.top ?? -1,
          bannerBottom: banner?.bottom ?? -1,
          counterTop: counter?.top ?? -1,
          counterBottom: counter?.bottom ?? -1,
          composerTop: composerShell?.top ?? -1,
          composerBottom: composerShell?.bottom ?? -1,
          sendHitIsSend: Boolean(sendEl && hitCenter && (hitCenter === sendEl || sendEl.contains(hitCenter))),
        }
      })
      expect(r601Geom.bannerTop, `R6-01 (${c.label}): disclosure top >= vvTop after scroll`).toBeGreaterThanOrEqual(r601Geom.vvTop)
      expect(r601Geom.bannerBottom, `R6-01 (${c.label}): disclosure bottom < composerTop (zero overlap)`).toBeLessThan(r601Geom.composerTop)
      expect(r601Geom.counterTop, `R6-01 (${c.label}): counter top >= vvTop`).toBeGreaterThanOrEqual(r601Geom.vvTop)
      expect(r601Geom.counterBottom, `R6-01 (${c.label}): counter bottom <= vvBottom`).toBeLessThanOrEqual(r601Geom.vvBottom)
      expect(r601Geom.composerBottom, `R6-01 (${c.label}): composer bottom <= vvBottom`).toBeLessThanOrEqual(r601Geom.vvBottom)
      expect(r601Geom.sendHitIsSend, `R6-01 (${c.label}): send center hit-test hits send`).toBe(true)

      const beforeR601Send = kbFixture.sentPayloads.length
      await kbPage.getByTestId('presales-composer-send').click()
      await expect.poll(() => kbFixture.sentPayloads.length, { message: `R6-01 (${c.label}): real click sends POST` }).toBe(beforeR601Send + 1)
      expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1].aiDisclosureVersion, `R6-01 (${c.label}): POST carries aiDisclosureVersion=1.2`).toBe('1.2')
    }
    await kbPage.evaluate(() => {
      document.documentElement.style.removeProperty('--safe-top')
    })

    // R6-02: send short message at 320x568 vv=279px (8 messages), wait 300ms (>2 frames), then close keyboard ->
    // newly sent message & bottom sentinel MUST remain at bottom of scrollRef (NOT jump back to top!);
    // then reopen 279px, scroll UP to history top, close keyboard -> scrollRef MUST preserve top history position!
    await kbFixture.clearReads()
    kbFixture.setMessages(messages.slice(0, 8))
    await kbPage.setViewportSize({ width: 320, height: 568 })
    await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(279, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
    await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll'))
    })
    await kbPage.getByTestId('presales-composer-input').fill('R6-02 延迟收起键盘保留底部位置')
    const beforeR602Send = kbFixture.sentPayloads.length
    await kbPage.getByTestId('presales-composer-send').click()
    await expect.poll(() => kbFixture.sentPayloads.length).toBe(beforeR602Send + 1)
    await expect(kbPage.getByText('R6-02 延迟收起键盘保留底部位置')).toBeVisible()
    // Wait well past 2 animation frames before closing keyboard.
    await kbPage.waitForTimeout(350)

    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(568, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'false')
    await kbPage.waitForTimeout(150)

    const afterCloseAtBottom = await kbPage.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]')
      const sentinel = document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect()
      const composerShell = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
      return {
        listScrollTop: list?.scrollTop ?? -1,
        listMaxScroll: list ? Math.max(0, list.scrollHeight - list.clientHeight) : -1,
        sentinelBottom: sentinel?.bottom ?? 9999,
        composerTop: composerShell?.top ?? -1,
      }
    })
    expect(afterCloseAtBottom.listMaxScroll - afterCloseAtBottom.listScrollTop, 'R6-02: scrollRef stays pinned to bottom after delayed keyboard close').toBeLessThanOrEqual(48)
    expect(afterCloseAtBottom.sentinelBottom, 'R6-02: bottom sentinel remains visible above composer').toBeLessThanOrEqual(afterCloseAtBottom.composerTop + 2)

    // Reopen 279px keyboard, scroll UP to history top, then close keyboard -> MUST keep history top!
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(279, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
    await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(568, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'false')
    await kbPage.waitForTimeout(150)
    const afterCloseAtTop = await kbPage.evaluate(() => document.querySelector('[data-testid="presales-message-list"]')?.scrollTop ?? -1)
    expect(afterCloseAtTop, 'R6-02: closing keyboard while scrolled up preserves user history position').toBeLessThanOrEqual(24)

    // R7-01: critical boundary heights (75/76/77/78/79px bidirectional) at 667x375 with 1,500 chars MUST NOT
    // oscillate or trigger React "Maximum update depth exceeded"; panel stays mounted with zero pageerror.
    const pageErrors: string[] = []
    const onPageError = (err: Error) => pageErrors.push(err.message)
    kbPage.on('pageerror', onPageError)
    try {
      await kbFixture.clearReads()
      kbFixture.setMessages(messages.slice(0, 8))
      await kbPage.setViewportSize({ width: 667, height: 375 })
      await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
      await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
      await kbPage.getByTestId('presales-composer-input').fill('临'.repeat(1500))
      for (const h of [95, 79, 78, 77, 76, 75, 76, 77, 78, 95]) {
        await kbPage.evaluate((vh) => {
          ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(vh, 0)
        }, h)
        await kbPage.waitForTimeout(40)
        await expect(kbPage.getByTestId('presales-chat-panel'), `R7-01 (${h}px): panel remains mounted`).toBeVisible()
      }
      expect(pageErrors, 'R7-01: zero React update-depth or page errors across 75..95px boundary').toEqual([])
    } finally {
      kbPage.off('pageerror', onPageError)
    }

    // R7-02: disclosure-only mode (667x375, vv=95px, --safe-top: 20px, 1,500 chars) at top (scrollTop=0),
    // middle, AND bottom: AI disclosure MUST sit at y=0..~37, NEVER cover Send/counter, and real touchscreen.tap
    // at Send center MUST deliver POST with aiDisclosureVersion="1.2" without Playwright auto-scrolling!
    await kbFixture.clearReads()
    kbFixture.setMessages(messages.slice(0, 8))
    await kbPage.setViewportSize({ width: 667, height: 375 })
    await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
    await kbPage.evaluate(() => {
      document.documentElement.style.setProperty('--safe-top', '20px')
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(95, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-sticky-mode', 'disclosure-only')

    for (const pos of ['top', 'mid', 'bottom'] as const) {
      await kbPage.getByTestId('presales-composer-input').fill(`${'触'.repeat(1499)}${pos === 'top' ? '1' : pos === 'mid' ? '2' : '3'}`)
      await expect(kbPage.getByTestId('presales-char-counter')).toHaveText('1500 / 2000')
      await kbPage.getByTestId('presales-chat-panel').evaluate((el, p) => {
        el.scrollTop = p === 'top' ? 0 : p === 'mid' ? Math.floor(el.scrollHeight / 2) : el.scrollHeight
        el.dispatchEvent(new Event('scroll'))
      }, pos)

      const tapGeom = await kbPage.evaluate(() => {
        const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
        const counter = document.querySelector('[data-testid="presales-char-counter"]')?.getBoundingClientRect()
        const composer = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
        const sendEl = document.querySelector('[data-testid="presales-composer-send"]') as HTMLElement | null
        const sendRect = sendEl?.getBoundingClientRect()
        const cx = sendRect ? sendRect.left + sendRect.width / 2 : -1
        const cy = sendRect ? sendRect.top + sendRect.height / 2 : -1
        const hit = sendRect ? document.elementFromPoint(cx, cy) : null
        return {
          bannerTop: banner?.top ?? -1,
          bannerBottom: banner?.bottom ?? -1,
          counterTop: counter?.top ?? -1,
          counterBottom: counter?.bottom ?? -1,
          composerTop: composer?.top ?? -1,
          composerBottom: composer?.bottom ?? -1,
          cx,
          cy,
          hitIsSend: Boolean(sendEl && hit && (hit === sendEl || sendEl.contains(hit))),
        }
      })
      expect(tapGeom.bannerTop, `R7-02 (${pos}): disclosure stays at top`).toBeGreaterThanOrEqual(0)
      expect(tapGeom.bannerBottom, `R7-02 (${pos}): disclosure strictly above composer`).toBeLessThan(tapGeom.composerTop)
      expect(tapGeom.counterTop, `R7-02 (${pos}): counter strictly below disclosure`).toBeGreaterThanOrEqual(tapGeom.bannerBottom)
      expect(tapGeom.composerBottom, `R7-02 (${pos}): composer inside 95px viewport`).toBeLessThanOrEqual(95)
      expect(tapGeom.hitIsSend, `R7-02 (${pos}): send center hit-test hits send`).toBe(true)

      const beforeTap = kbFixture.sentPayloads.length
      await kbPage.touchscreen.tap(tapGeom.cx, tapGeom.cy)
      await expect.poll(() => kbFixture.sentPayloads.length, { message: `R7-02 (${pos}): touchscreen.tap sends POST` }).toBe(beforeTap + 1)
      expect(kbFixture.sentPayloads[kbFixture.sentPayloads.length - 1].aiDisclosureVersion, `R7-02 (${pos}): carries 1.2`).toBe('1.2')
    }
    await kbPage.evaluate(() => {
      document.documentElement.style.removeProperty('--safe-top')
    })

    // R7-03: stepped keyboard close (279 -> 330 -> 440 -> 480 -> 490 -> 568 at 130ms intervals) passing through
    // <500px short-screen degradation MUST keep scrollRef at exact bottom with bottom sentinel unclipped!
    await kbFixture.clearReads()
    kbFixture.setMessages(messages.slice(0, 8))
    await kbPage.setViewportSize({ width: 320, height: 568 })
    await kbPage.goto(`${originUrl}/pre-sales/${convNo}?productId=202`)
    await expect(kbPage.getByTestId('presales-message').nth(7)).toBeAttached()
    await kbPage.evaluate(() => {
      ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(279, 0)
    })
    await expect(kbPage.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
    await kbPage.getByTestId('presales-chat-panel').evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll'))
    })
    await kbPage.getByTestId('presales-composer-input').fill('R7-03 分阶段收起键盘精准保底')
    const beforeR703 = kbFixture.sentPayloads.length
    await kbPage.getByTestId('presales-composer-send').click()
    await expect.poll(() => kbFixture.sentPayloads.length).toBe(beforeR703 + 1)
    await kbPage.waitForTimeout(350)

    for (const stepH of [330, 440, 480, 490, 568]) {
      await kbPage.evaluate((vh) => {
        ;(window as unknown as { __setFakeVisualViewport: (hh: number, top: number) => void }).__setFakeVisualViewport(vh, 0)
      }, stepH)
      await kbPage.waitForTimeout(130)
    }

    const steppedGeom = await kbPage.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]')
      const listRect = list?.getBoundingClientRect()
      const sentinel = document.querySelector('[data-testid="presales-bottom-sentinel"]')?.getBoundingClientRect()
      return {
        scrollTop: list?.scrollTop ?? -1,
        maxScroll: list ? Math.max(0, list.scrollHeight - list.clientHeight) : -1,
        sentinelBottom: sentinel?.bottom ?? 9999,
        listBottom: listRect?.bottom ?? -1,
      }
    })
    expect(steppedGeom.maxScroll - steppedGeom.scrollTop, 'R7-03: scrollRef stays at exact bottom after stepped close').toBeLessThanOrEqual(2)
    expect(steppedGeom.sentinelBottom, 'R7-03: bottom sentinel unclipped inside message list').toBeLessThanOrEqual(steppedGeom.listBottom + 1)
  } finally {
    await kbCtx.close()
  }
})

test('mobile chat composer single-line placeholder & zero-flash initial bottom scroll across pre-sales and after-sales', async ({ browser }) => {
  test.setTimeout(90_000)

  const buyerProfile = {
    id: 9012,
    email: 'buyer-ux@test.local',
    nickname: '体验买家',
    role: 'admin',
    avatarUrl: null,
    emailVerified: true,
    mfaEnabled: false,
    points: 500,
    totalEarned: 500,
    memberTier: 'bronze',
    createdAt: '2026-12-01T00:00:00.000Z',
  }
  const convNo = 'MNPS20261223-UXSCROLL001'
  const ticketNo = 'MNTK20261223-UXSCROLL001'
  const shortTicketNo = 'MNTK20261223-SHORT001'
  const preSalesMessages = Array.from({ length: 12 }, (_, idx) => {
    if (idx === 5) {
      return {
        id: idx + 1,
        kind: 'product_card',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: null,
        body: '切换咨询商品',
        eventCode: null,
        contextProductIdSnapshot: 101,
        contextProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: `2026-12-23T08:${String(idx).padStart(2, '0')}:00.000Z`,
      }
    }
    return {
      id: idx + 1,
      kind: 'message',
      author: idx % 2 === 0 ? 'buyer' : 'merchant',
      senderType: idx % 2 === 0 ? 'human' : 'ai',
      authorDisplayName: idx % 2 === 0 ? null : '示例店铺 · AI 客服',
      body: `第 ${idx + 1} 条测试对话内容，确保移动端列表产生充足垂直溢出以验证零闪跳初始滚底与高度变化稳定性。`,
      eventCode: null,
      contextProductIdSnapshot: 101,
      contextProduct: null,
      aiDisclosureVersion: idx % 2 === 0 ? '1.2' : null,
      knowledgeVersionId: idx % 2 === 0 ? null : 12,
      createdAt: `2026-12-23T08:${String(idx).padStart(2, '0')}:00.000Z`,
    }
  })
  const ticketMessages = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message',
    author: idx % 2 === 0 ? 'requester' : 'merchant',
    senderType: 'human',
    authorDisplayName: idx % 2 === 0 ? null : '示例店铺 · 客服',
    body: `售后工单第 ${idx + 1} 条消息，用于验证工单聊天区域初始直接定位到最新消息底部。`,
    eventCode: null,
    createdAt: `2026-12-23T09:${String(idx).padStart(2, '0')}:00.000Z`,
    attachments: [],
  }))

  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const page = await ctx.newPage()
    await page.addInitScript(({ user, accessToken }) => {
      try {
        if (!sessionStorage.getItem('__skip_auto_auth')) {
          localStorage.setItem('monexus-auth', JSON.stringify({ state: { user, accessToken, isLoggedIn: true }, version: 0 }))
        }
      } catch {
        // ignore opaque origins
      }
      const listeners = new Map<string, Set<() => void>>()
      let overrideVvHeight: number | null = null
      let overrideVvTop = 0
      const fakeVv = {
        get width() {
          return window.innerWidth || 390
        },
        get height() {
          return overrideVvHeight ?? (window.innerHeight || 844)
        },
        get offsetTop() {
          return overrideVvTop
        },
        offsetLeft: 0,
        get pageTop() {
          return overrideVvTop
        },
        pageLeft: 0,
        scale: 1,
        addEventListener(type: string, fn: () => void) {
          if (!listeners.has(type)) listeners.set(type, new Set())
          listeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn)
        },
      }
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fakeVv })
      ;(window as unknown as { __setFakeVv?: (h: number | null, top: number) => void }).__setFakeVv = (h: number | null, top: number) => {
        overrideVvHeight = h
        overrideVvTop = top
        listeners.get('resize')?.forEach((fn) => fn())
        listeners.get('scroll')?.forEach((fn) => fn())
      }

      // Record the very first DOM commit (microtask right after React commit + useLayoutEffect, BEFORE first paint)
      // AND first painted frame's scroll geometry for pre-sales & after-sales message lists
      // so any top-then-jump-to-bottom flash (e.g. if useEffect were used instead of useLayoutEffect) is caught deterministically.
      const samples: Record<string, { scrollTop: number; scrollHeight: number; clientHeight: number } | null> = {
        preSales: null,
        support: null,
      }
      ;(window as unknown as { __firstFrameScrollSamples?: typeof samples }).__firstFrameScrollSamples = samples
      const captureIfReady = () => {
        if (!samples.preSales) {
          const el = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement | null
          if (el && el.querySelectorAll('[data-testid="presales-message"]').length >= 11 && el.scrollHeight > el.clientHeight) {
            samples.preSales = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
          }
        }
        if (!samples.support) {
          const el = document.querySelector('[data-testid="support-message-list"]') as HTMLElement | null
          if (el && el.querySelectorAll('[data-testid="support-message"]').length >= 12 && el.scrollHeight > el.clientHeight) {
            samples.support = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
          }
        }
        try {
          if (sessionStorage.getItem('__r304_grow_support_once') === '1') {
            const msgs = document.querySelectorAll('[data-testid="support-message"]')
            if (msgs.length >= 12) {
              sessionStorage.removeItem('__r304_grow_support_once')
              const extra = document.createElement('div')
              extra.setAttribute('data-r304-injected', '1')
              extra.textContent = 'R3-04 首次观察前即时追加文本，确保首次 ResizeObserver 回调绝不漏掉真实增高。'.repeat(3)
              msgs[msgs.length - 1].appendChild(extra)
            }
          }
        } catch {
          // ignore
        }
      }
      const installObserver = () => {
        if (!document.documentElement) return
        const mo = new MutationObserver(() => captureIfReady())
        mo.observe(document.documentElement, { childList: true, subtree: true })
        captureIfReady()
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', installObserver, { once: true })
      } else {
        installObserver()
      }
      const probe = () => {
        captureIfReady()
        requestAnimationFrame(probe)
      }
      requestAnimationFrame(probe)
    }, { user: buyerProfile, accessToken: createMockAccessToken(buyerProfile) })

    let activePreSalesMessages = preSalesMessages
    let activeMerchantPreSalesMessages = preSalesMessages
    let activeShortTicketMessages = ticketMessages.slice(0, 1)
    const preSalesReadSubmissions: number[] = []
    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/api/auth/me') return route.fulfill({ json: buyerProfile })
      if (path === '/api/admin/capabilities') {
        return route.fulfill({
          json: {
            contractVersion: 'governance-v1',
            permissions: ['support.read', 'support.handle'],
            features: {},
            limits: { pageSize: 20, exportRows: 1000, exportBytes: 1048576, exportRetentionSeconds: 3600 },
          },
        })
      }
      if (path === '/api/admin/support-tickets/summary') {
        return route.fulfill({ json: { unassigned: 1, overdue: 0 } })
      }
      if (path === '/api/admin/support-tickets/assignees') {
        return route.fulfill({ json: { items: [{ id: 9012, email: 'buyer-ux@test.local', nickname: '体验管理员' }] } })
      }
      if (path === '/api/admin/support-tickets' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            items: [{
              id: 701,
              ticketNo,
              channel: 'platform',
              requester: { id: 9012, email: 'buyer-ux@test.local', nickname: '体验买家' },
              requesterRole: 'user',
              category: 'delivery',
              subject: '管理端工单外层让权验证',
              status: 'open',
              priority: 'normal',
              assignee: null,
              order: { id: 501, orderNo: 'MN20261223-501' },
              merchant: null,
              escalatedAt: null,
              firstResponseDueAt: '2026-12-24T09:00:00.000Z',
              firstRespondedAt: '2026-12-23T09:01:00.000Z',
              platformRespondedAt: '2026-12-23T09:01:00.000Z',
              overdue: false,
              version: 1,
              unreadCount: 0,
              createdAt: '2026-12-23T09:00:00.000Z',
              lastActivityAt: '2026-12-23T09:11:00.000Z',
              resolvedAt: null,
              autoCloseAt: null,
              closedAt: null,
              closeReason: null,
              appealOutcome: null,
            }],
            total: 1,
            page: 1,
            pageSize: 20,
          },
        })
      }
      if (path === `/api/admin/support-tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            id: 701,
            ticketNo,
            channel: 'platform',
            requester: { id: 9012, email: 'buyer-ux@test.local', nickname: '体验买家' },
            requesterRole: 'user',
            category: 'delivery',
            subject: '管理端工单外层让权验证',
            status: 'open',
            priority: 'normal',
            assignee: null,
            order: { id: 501, orderNo: 'MN20261223-501', status: 'delivered', productNameSnapshot: '高阶企业专线节点包 (月付)' },
            merchant: null,
            createdAt: '2026-12-23T09:00:00.000Z',
            lastActivityAt: '2026-12-23T09:11:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-24T09:00:00.000Z',
            firstRespondedAt: '2026-12-23T09:01:00.000Z',
            platformRespondedAt: '2026-12-23T09:01:00.000Z',
            overdue: false,
            version: 1,
            ban: null,
            messages: ticketMessages.map((m) => ({
              id: m.id,
              kind: m.kind,
              visibility: 'public',
              authorRole: m.author === 'requester' ? 'user' : 'admin',
              senderType: 'human',
              author: { id: 9012, email: 'buyer-ux@test.local', nickname: m.author === 'requester' ? '体验买家' : '平台客服' },
              body: m.body,
              eventCode: null,
              createdAt: m.createdAt,
              attachments: [],
            })),
          },
        })
      }
      if (path === `/api/admin/support-tickets/${ticketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 12, lastReadAt: new Date().toISOString() } })
      }
      if (path === '/api/ban-appeal' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ban: {
              id: 'ban-r201',
              reasonCode: 'abuse',
              startsAt: '2026-12-22T08:00:00.000Z',
              expiresAt: null,
            },
            appeal: {
              ticketNo: 'MNAP20261223-001',
              channel: 'platform',
              requesterRole: 'user',
              category: 'appeal',
              subject: '账号封禁申诉',
              status: 'open',
              order: null,
              createdAt: '2026-12-23T09:00:00.000Z',
              lastActivityAt: '2026-12-23T09:11:00.000Z',
              resolvedAt: null,
              autoCloseAt: null,
              closedAt: null,
              closeReason: null,
              appealOutcome: null,
              escalatedAt: null,
              firstResponseDueAt: null,
              firstRespondedAt: null,
              messages: ticketMessages,
            },
          },
        })
      }
      if (path === '/api/config/registry') {
        return route.fulfill({
          json: {
            productTypes: [],
            deliveryModes: [],
            orderStatuses: [],
            settlementStatuses: [],
            pagination: { defaultPageSize: 20, maxPageSize: 100 },
            inventory: { lowStockThreshold: 5 },
            memberTiers: [],
            memberTierThresholds: { silver: 1000, gold: 5000, platinum: 10000 },
            memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
          },
        })
      }
      if (path === '/api/announcements') return route.fulfill({ json: [] })
      if (path === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (path === '/api/notifications') return route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
      if (path === '/api/notifications/stream') return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'off' } } })
      if (path === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (path === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
      }
      if (path === '/api/merchant-support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, totalUnread: 0 } })
      }
      if (path === '/api/merchant-support/self') {
        return route.fulfill({
          json: {
            merchantId: 10,
            merchantName: '示例店铺',
            memberRole: 'owner',
            canWrite: true,
            canManageTeamPolicy: true,
            sharedReadEnabled: false,
            dutyStatus: 'active',
            dutyStatusVersion: 1,
            dutyTenureKey: 'm:10:owner',
          },
        })
      }
      if (path === '/api/merchant-support/customer-service/summary') {
        return route.fulfill({ json: null })
      }
      if (path === '/api/merchant-support/tickets' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            items: [{
              ticketNo,
              category: 'delivery',
              subject: '商家售后外层让权验证',
              status: 'open',
              buyer: { email: 'bu***@test.local', nickname: '体验买家' },
              assignee: null,
              order: {
                id: 501,
                orderNo: 'MN20261223-501',
                productNameSnapshot: '高阶企业专线节点包 (月付)',
                offerNameSnapshot: '月付标准版',
                status: 'delivered',
                deliveryModeSnapshot: 'instant',
                createdAt: '2026-12-23T08:00:00.000Z',
                price: 320,
              },
              escalatedAt: null,
              firstResponseDueAt: '2026-12-24T09:00:00.000Z',
              firstRespondedAt: '2026-12-23T09:01:00.000Z',
              overdue: false,
              claimedBy: null,
              claimedAt: null,
              claimExpiresAt: null,
              receptionStatus: 'waiting_human',
              unreadCount: 0,
              createdAt: '2026-12-23T09:00:00.000Z',
              lastActivityAt: '2026-12-23T09:11:00.000Z',
              resolvedAt: null,
              autoCloseAt: null,
              closedAt: null,
            }],
            total: 1,
            page: 1,
            pageSize: 20,
          },
        })
      }
      if (path === `/api/merchant-support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            accessState: 'full',
            ticketNo,
            category: 'delivery',
            subject: '商家售后外层让权验证',
            status: 'open',
            buyer: { email: 'bu***@test.local', nickname: '体验买家' },
            assignee: null,
            order: {
              id: 501,
              orderNo: 'MN20261223-501',
              productNameSnapshot: '高阶企业专线节点包 (月付)',
              offerNameSnapshot: '月付标准版',
              status: 'delivered',
              deliveryModeSnapshot: 'instant',
              createdAt: '2026-12-23T08:00:00.000Z',
              price: 320,
            },
            escalatedAt: null,
            firstResponseDueAt: '2026-12-24T09:00:00.000Z',
            firstRespondedAt: '2026-12-23T09:01:00.000Z',
            overdue: false,
            claimedBy: null,
            claimedAt: null,
            claimExpiresAt: null,
            receptionStatus: 'waiting_human',
            viewerAccess: {
              mode: 'owner_handler',
              sharedReadEnabled: false,
              canReadFullText: true,
              canClaim: true,
              canRelease: false,
              canTakeover: false,
              canReplyPublic: true,
              canPostInternalNote: true,
              canAssign: true,
              canResolve: true,
              canClose: true,
              canEscalate: true,
              canEmitPublicReceipt: true,
              publicReceiptEpoch: 'unclaimed:owner:10:0',
            } satisfies import('../src/types/support').ViewerAccess,
            createdAt: '2026-12-23T09:00:00.000Z',
            lastActivityAt: '2026-12-23T09:11:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            messages: ticketMessages.map((m) => ({
              id: m.id,
              kind: m.kind,
              visibility: 'public',
              author: m.author === 'requester' ? 'buyer' : 'merchant',
              senderType: 'human',
              authorName: m.author === 'requester' ? '体验买家' : '示例店铺 · 客服',
              body: m.body,
              eventCode: null,
              createdAt: m.createdAt,
              attachments: [],
            })),
          },
        })
      }
      if (path === `/api/merchant-support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 12, lastReadAt: new Date().toISOString() } })
      }
      if (path === '/api/merchant-support/members' && req.method() === 'GET') {
        return route.fulfill({ json: { items: [] } })
      }
      if (path === '/api/merchant-support/pre-sales' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            items: [
              {
                conversationNo: convNo,
                merchantId: 10,
                merchantName: '示例店铺',
                buyer: { email: 'bu***@test.local', nickname: '体验买家' },
                sourceType: 'product',
                initialProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
                sourceProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
                status: 'open',
                storedStatus: 'open',
                closeReason: null,
                closedAt: null,
                graceCloseAt: null,
                receptionStatus: 'waiting_human',
                claimedBy: null,
                claimedAt: null,
                claimExpiresAt: null,
                serviceHoursText: '每日 09:00-23:00',
                unreadCount: 0,
                lastActivityAt: '2026-12-23T08:11:00.000Z',
                createdAt: '2026-12-23T08:00:00.000Z',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          },
        })
      }
      if (path === `/api/merchant-support/pre-sales/${convNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            accessState: 'full',
            conversationNo: convNo,
            merchantId: 10,
            merchantName: '示例店铺',
            buyer: { email: 'bu***@test.local', nickname: '体验买家' },
            sourceType: 'product',
            initialProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
            sourceProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'waiting_human',
            claimedBy: null,
            claimedAt: null,
            claimExpiresAt: null,
            viewerAccess: {
              mode: 'owner_handler',
              sharedReadEnabled: false,
              canReadFullText: true,
              canClaim: true,
              canRelease: false,
              canTakeover: false,
              canReplyPublic: true,
              canPostInternalNote: false,
              canAssign: false,
              canResolve: false,
              canClose: true,
              canEscalate: false,
              canEmitPublicReceipt: true,
              publicReceiptEpoch: 'unclaimed:owner:10:0',
            } satisfies import('../src/types/support').ViewerAccess,
            serviceHoursText: '每日 09:00-23:00',
            unreadCount: 0,
            lastActivityAt: '2026-12-23T08:11:00.000Z',
            createdAt: '2026-12-23T08:00:00.000Z',
            buyerMessageEpoch: 1,
            messages: activeMerchantPreSalesMessages.map((m) => ({
              ...m,
              authorName: m.author === 'merchant' ? 'AI 客服' : null,
              citedKnowledgeItemIds: null,
            })),
          },
        })
      }
      if (path === `/api/merchant-support/pre-sales/${convNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: 12, lastReadAt: new Date().toISOString() } })
      }
      if (path === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 10,
            merchantName: '示例店铺',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
            sourceProduct: { id: 101, name: '高阶企业专线节点包 (月付)', imageUrl: null, price: 320 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: '每日 09:00-23:00',
            unreadCount: 0,
            lastActivityAt: '2026-12-23T08:11:00.000Z',
            createdAt: '2026-12-23T08:00:00.000Z',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 1,
            messages: activePreSalesMessages,
          },
        })
      }
      if (path === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        const body = req.postDataJSON() as { lastReadMessageId?: number } | null
        if (typeof body?.lastReadMessageId === 'number') {
          preSalesReadSubmissions.push(body.lastReadMessageId)
        }
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: body?.lastReadMessageId ?? 12, lastReadAt: new Date().toISOString() } })
      }
      if (path === `/api/support/tickets/${shortTicketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo: shortTicketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '短工单自然增高外层跟底验证',
            status: 'open',
            order: { id: 502, orderNo: 'MN20261223-502' },
            createdAt: '2026-12-23T09:00:00.000Z',
            lastActivityAt: '2026-12-23T09:11:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-24T09:00:00.000Z',
            firstRespondedAt: '2026-12-23T09:01:00.000Z',
            receptionStatus: 'human_active',
            merchantName: '示例店铺',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-23:00',
            messages: activeShortTicketMessages,
          },
        })
      }
      if (path === `/api/support/tickets/${shortTicketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo: shortTicketNo, lastReadMessageId: activeShortTicketMessages.length, lastReadAt: new Date().toISOString() } })
      }
      if (path === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '订单履约售后沟通测试',
            status: 'open',
            order: { id: 501, orderNo: 'MN20261223-501' },
            createdAt: '2026-12-23T09:00:00.000Z',
            lastActivityAt: '2026-12-23T09:11:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-24T09:00:00.000Z',
            firstRespondedAt: '2026-12-23T09:01:00.000Z',
            receptionStatus: 'human_active',
            merchantName: '示例店铺',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-23:00',
            messages: ticketMessages,
          },
        })
      }
      if (path === `/api/support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 12, lastReadAt: new Date().toISOString() } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: path } } })
    })

    // 1. Pre-sales: zero-flash initial bottom landing on 390x844
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-message').nth(10)).toBeVisible()

    const preSalesFirstPaint = await page.evaluate(() => {
      const sample = (window as unknown as {
        __firstFrameScrollSamples?: { preSales: { scrollTop: number; scrollHeight: number; clientHeight: number } | null }
      }).__firstFrameScrollSamples?.preSales
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement | null
      const listRect = list?.getBoundingClientRect()
      const msgs = document.querySelectorAll('[data-testid="presales-message"]')
      const firstMsgRect = msgs[0]?.getBoundingClientRect()
      const lastMsgRect = msgs[msgs.length - 1]?.getBoundingClientRect()
      const composerRect = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
      return {
        sample,
        liveDist: list ? Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight) : 999,
        firstMsgTop: firstMsgRect?.top ?? 999,
        listTop: listRect?.top ?? 0,
        lastMsgTop: lastMsgRect?.top ?? -1,
        lastMsgBottom: lastMsgRect?.bottom ?? 9999,
        composerTop: composerRect?.top ?? 0,
      }
    })
    expect(preSalesFirstPaint.sample, 'Pre-sales: captured first painted frame with overflowing messages').not.toBeNull()
    expect(
      preSalesFirstPaint.sample!.scrollHeight - preSalesFirstPaint.sample!.scrollTop - preSalesFirstPaint.sample!.clientHeight,
      'Pre-sales: VERY FIRST PAINT lands at exact bottom (zero top-then-bottom flash)',
    ).toBeLessThanOrEqual(2)
    expect(preSalesFirstPaint.liveDist, 'Pre-sales: stays at exact bottom').toBeLessThanOrEqual(2)
    expect(preSalesFirstPaint.firstMsgTop, 'Pre-sales: oldest message starts scrolled above list top').toBeLessThan(preSalesFirstPaint.listTop)
    expect(preSalesFirstPaint.lastMsgTop, 'Pre-sales: latest message visible inside list').toBeGreaterThanOrEqual(preSalesFirstPaint.listTop)
    expect(preSalesFirstPaint.lastMsgBottom, 'Pre-sales: latest message sits cleanly above composer').toBeLessThanOrEqual(preSalesFirstPaint.composerTop + 1)

    // 2. Late product-card / image height growth while anchored at bottom MUST NOT push latest message off-bottom
    await expect(page.getByTestId('presales-product-card-message').first()).toBeAttached()
    const cardGrowthApplied = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="presales-product-card-message"]') as HTMLElement | null
      if (!card) return false
      card.style.paddingBottom = '140px'
      return true
    })
    expect(cardGrowthApplied, 'Pre-sales: historical product-switch event node exists before height growth').toBe(true)
    await page.waitForTimeout(80)
    const afterCardGrowth = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
      return Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight)
    })
    expect(afterCardGrowth, 'Pre-sales: late product-card height growth keeps bottom pinned').toBeLessThanOrEqual(2)

    // 3. Soft keyboard open & close right after entering MUST keep latest message visible
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(460, 60)
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
    await page.waitForTimeout(80)
    const kbOpenGeom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
      const msgs = document.querySelectorAll('[data-testid="presales-message"]')
      const lastRect = msgs[msgs.length - 1].getBoundingClientRect()
      const composerTop = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect().top ?? 0
      return {
        dist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
        lastBottom: lastRect.bottom,
        composerTop,
      }
    })
    expect(kbOpenGeom.dist, 'Pre-sales: keyboard open keeps exact bottom').toBeLessThanOrEqual(2)
    expect(kbOpenGeom.lastBottom, 'Pre-sales: latest message visible above composer with keyboard open').toBeLessThanOrEqual(kbOpenGeom.composerTop + 1)

    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(844, 0)
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'false')
    await page.waitForTimeout(80)
    const kbClosedDist = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
      return Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight)
    })
    expect(kbClosedDist, 'Pre-sales: keyboard close keeps exact bottom').toBeLessThanOrEqual(2)

    // 4a. R1-01: small manual wheel scroll UP (36px — inside old 48px tolerance!) MUST immediately
    // disengage auto-follow so newly arriving message #13 neither yanks back to bottom nor advances /read!
    const listBox = await page.getByTestId('presales-message-list').boundingBox()
    expect(listBox).not.toBeNull()
    await page.mouse.move(listBox!.x + listBox!.width / 2, listBox!.y + listBox!.height / 2)
    await page.mouse.wheel(0, -36)
    await page.waitForTimeout(80)
    const beforeNewMsgScroll = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
      return { scrollTop: list.scrollTop, dist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight) }
    })
    expect(beforeNewMsgScroll.dist, 'R1-01: real mouse.wheel(-36) moved off bottom').toBeGreaterThanOrEqual(20)
    activePreSalesMessages = [
      ...preSalesMessages,
      {
        id: 13,
        kind: 'message',
        author: 'merchant',
        senderType: 'ai',
        authorDisplayName: '示例店铺 · AI 客服',
        body: 'R1-01 新到达消息：小幅上滑时绝不可拉回底部或推进已读。',
        eventCode: null,
        contextProductIdSnapshot: 101,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: 12,
        createdAt: '2026-12-23T08:15:00.000Z',
      },
    ]
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByText('R1-01 新到达消息：小幅上滑时绝不可拉回底部或推进已读。')).toBeAttached()
    await page.waitForTimeout(150)
    const afterNewMsgScroll = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
      return { scrollTop: list.scrollTop, dist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight) }
    })
    expect(Math.abs(afterNewMsgScroll.scrollTop - beforeNewMsgScroll.scrollTop), 'R1-01: small 36px upward scroll stays put on incoming message').toBeLessThanOrEqual(2)
    expect(afterNewMsgScroll.dist, 'R1-01: did NOT yank back to bottom').toBeGreaterThan(20)
    expect(preSalesReadSubmissions, 'R1-01: did NOT advance /read to #13 while scrolled up').not.toContain(13)

    // 4b. R1-02: same-frame upward scroll WITHOUT synchronous scroll dispatch right before keyboard
    // switches to ultra-compact container (panelRef) MUST preserve top history position (scrollTop=0)!
    await page.getByTestId('presales-message-list').evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll'))
    })
    await page.waitForTimeout(60)
    await page.evaluate(() => {
      requestAnimationFrame(() => {
        const list = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement
        list.scrollTop = 0
        ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(190, 0)
      })
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'true')
    await page.waitForTimeout(80)
    const r102PanelTop = await page.evaluate(() => document.querySelector('[data-testid="presales-chat-panel"]')?.scrollTop ?? -1)
    expect(r102PanelTop, 'R1-02: native async scroll timing preserves top history across container switch').toBeLessThanOrEqual(10)

    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(844, 0)
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-compact-keyboard', 'false')
    await page.waitForTimeout(80)

    // 4c. Manual scroll UP to older history MUST NOT be yanked back down on height growth
    await page.getByTestId('presales-message-list').evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    const cardUpGrowthApplied = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="presales-product-card-message"]') as HTMLElement | null
      if (!card) return false
      card.style.paddingBottom = '220px'
      return true
    })
    expect(cardUpGrowthApplied, 'Pre-sales: historical product-switch event node exists before upward growth check').toBe(true)
    await page.waitForTimeout(80)
    const scrolledUpTop = await page.evaluate(() => document.querySelector('[data-testid="presales-message-list"]')?.scrollTop ?? -1)
    expect(scrolledUpTop, 'Pre-sales: manual scroll-up stays at top when card grows').toBeLessThanOrEqual(10)

    // 5. Mobile composer placeholder single-line check across 320 / 360 / 375 / 390px + R1-04 22px ellipsis + multi-line restore
    for (const width of [320, 360, 375, 390]) {
      await page.setViewportSize({ width, height: 667 })
      await page.evaluate((w) => {
        ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(667, 0)
        void w
      }, width)
      await page.waitForTimeout(40)
      const phMetrics = await page.getByTestId('presales-composer-input').evaluate((el) => {
        const ta = el as HTMLTextAreaElement
        const cs = window.getComputedStyle(ta)
        const phCs = window.getComputedStyle(ta, '::placeholder')
        const canvas = document.createElement('canvas')
        const ctx2d = canvas.getContext('2d')!
        ctx2d.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        const textWidth = ctx2d.measureText(ta.placeholder).width
        const innerWidth = ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
        return {
          placeholder: ta.placeholder,
          whiteSpace: cs.whiteSpace,
          overflowY: cs.overflowY,
          textOverflow: cs.textOverflow,
          placeholderTextOverflow: phCs.textOverflow,
          scrollHeight: ta.scrollHeight,
          clientHeight: ta.clientHeight,
          textWidth,
          innerWidth,
        }
      })
      expect(phMetrics.placeholder, `${width}px: concise mobile placeholder`).toBe('提问（仅支持纯文本）')
      expect(phMetrics.whiteSpace, `${width}px: single-line nowrap when empty`).toBe('nowrap')
      expect(phMetrics.overflowY, `${width}px: overflow hidden when empty`).toBe('hidden')
      expect(phMetrics.textOverflow, `${width}px R1-04: textarea computed text-overflow ellipsis`).toBe('ellipsis')
      expect(phMetrics.placeholderTextOverflow, `${width}px R1-04: ::placeholder computed text-overflow ellipsis`).toBe('ellipsis')
      expect(phMetrics.scrollHeight, `${width}px: zero vertical half-line clip`).toBeLessThanOrEqual(phMetrics.clientHeight + 1)
      expect(phMetrics.textWidth, `${width}px: placeholder fits completely on 1 line`).toBeLessThanOrEqual(phMetrics.innerWidth)
    }

    // R1-04: large accessibility font (22px at 320px) stays single-line with real ellipsis fallback and zero vertical clip.
    await page.setViewportSize({ width: 320, height: 667 })
    const largeFontMetrics = await page.getByTestId('presales-composer-input').evaluate((el) => {
      const ta = el as HTMLTextAreaElement
      const prevFont = ta.style.fontSize
      ta.style.fontSize = '22px'
      const cs = window.getComputedStyle(ta)
      const phCs = window.getComputedStyle(ta, '::placeholder')
      const res = {
        textOverflow: cs.textOverflow,
        placeholderTextOverflow: phCs.textOverflow,
        whiteSpace: cs.whiteSpace,
        scrollHeight: ta.scrollHeight,
        clientHeight: ta.clientHeight,
      }
      ta.style.fontSize = prevFont
      return res
    })
    expect(largeFontMetrics.whiteSpace, 'R1-04 (22px): stays single line').toBe('nowrap')
    expect(largeFontMetrics.textOverflow, 'R1-04 (22px): textarea ellipsis active').toBe('ellipsis')
    expect(largeFontMetrics.placeholderTextOverflow, 'R1-04 (22px): placeholder ellipsis active').toBe('ellipsis')
    expect(largeFontMetrics.scrollHeight, 'R1-04 (22px): zero vertical clip').toBeLessThanOrEqual(largeFontMetrics.clientHeight + 1)

    // Typing multi-line restores wrapping & auto-grow, clearing restores single-line 44px height.
    const composer = page.getByTestId('presales-composer-input')
    await composer.fill('第一行问题\n第二行补充\n第三行详情')
    const multiMetrics = await composer.evaluate((el) => ({
      whiteSpace: window.getComputedStyle(el).whiteSpace,
      height: el.getBoundingClientRect().height,
    }))
    expect(multiMetrics.whiteSpace).not.toBe('nowrap')
    expect(multiMetrics.height).toBeGreaterThan(50)
    await composer.fill('')
    const clearedMetrics = await composer.evaluate((el) => ({
      whiteSpace: window.getComputedStyle(el).whiteSpace,
      height: el.getBoundingClientRect().height,
    }))
    expect(clearedMetrics.whiteSpace).toBe('nowrap')
    expect(clearedMetrics.height).toBeLessThanOrEqual(45)

    // 6. R1-03 After-sales ticket page (/support/:ticketNo): zero-flash initial bottom landing +
    // latest message genuinely visible inside real viewport across 390x844, 320x568, AND 667x375!
    for (const vp of [
      { width: 390, height: 844, checkFirstSample: true },
      { width: 320, height: 568, checkFirstSample: false },
      { width: 667, height: 375, checkFirstSample: false },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.evaluate((h) => {
        ;(window as unknown as { __setFakeVv: (hh: number, top: number) => void }).__setFakeVv(h, 0)
      }, vp.height)
      await page.goto(`/support/${ticketNo}`)
      await expect(page.getByTestId('support-message-list')).toBeVisible()
      await page.waitForTimeout(60)

      const supportGeom = await page.evaluate((vh) => {
        const sample = (window as unknown as {
          __firstFrameScrollSamples?: { support: { scrollTop: number; scrollHeight: number; clientHeight: number } | null }
        }).__firstFrameScrollSamples?.support
        const list = document.querySelector('[data-testid="support-message-list"]') as HTMLElement | null
        const msgs = document.querySelectorAll('[data-testid="support-message"]')
        const lastRect = msgs[msgs.length - 1]?.getBoundingClientRect()
        const listRect = list?.getBoundingClientRect()
        const tabBar = document.querySelector('[data-testid="bottom-tab-bar"]') as HTMLElement | null
        const tabRect = tabBar && window.getComputedStyle(tabBar).position === 'fixed' ? tabBar.getBoundingClientRect() : null
        const effectiveBottom = tabRect && tabRect.top < vh ? tabRect.top : vh
        return {
          sample,
          liveDist: list ? Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight) : 999,
          lastTop: lastRect?.top ?? -1,
          lastBottom: lastRect?.bottom ?? 9999,
          listBottom: listRect?.bottom ?? 0,
          effectiveBottom,
        }
      }, vp.height)
      const vpLabel = `After-sales ${vp.width}x${vp.height}`
      if (vp.checkFirstSample) {
        expect(supportGeom.sample, `${vpLabel}: captured first painted frame`).not.toBeNull()
        expect(
          supportGeom.sample!.scrollHeight - supportGeom.sample!.scrollTop - supportGeom.sample!.clientHeight,
          `${vpLabel}: VERY FIRST PAINT lands at exact bottom (zero flash)`,
        ).toBeLessThanOrEqual(2)
      }
      expect(supportGeom.liveDist, `${vpLabel}: inner list at exact bottom`).toBeLessThanOrEqual(2)
      expect(supportGeom.lastBottom, `${vpLabel}: latest message inside bounded list`).toBeLessThanOrEqual(supportGeom.listBottom + 1)
      expect(supportGeom.lastTop, `${vpLabel} R1-03: latest message top inside viewport`).toBeGreaterThanOrEqual(0)
      expect(supportGeom.lastBottom, `${vpLabel} R1-03: latest message genuinely visible inside outer viewport/above tabbar`).toBeLessThanOrEqual(supportGeom.effectiveBottom + 1)
    }

    // 6b. R2-02 + R2-01 (Buyer After-sales):
    // 1) Short 1-message ticket at 320x568 grows to 2 messages via background sync while user hasn't scrolled ->
    //    outer window MUST advance so message #2 sits completely inside viewport (R2-02).
    // 2) User wheels outer window UP to 0 -> height shrinks 568->550 -> window.scrollY MUST stay 0 (R2-01).
    activeShortTicketMessages = ticketMessages.slice(0, 1)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(568, 0)
    })
    await page.goto(`/support/${shortTicketNo}`)
    await expect(page.getByTestId('support-message')).toHaveCount(1)
    await page.waitForTimeout(60)
    const shortInitialGeom = await page.evaluate(() => {
      const msgs = document.querySelectorAll('[data-testid="support-message"]')
      const lastRect = msgs[msgs.length - 1].getBoundingClientRect()
      const tabBar = document.querySelector('[data-testid="bottom-tab-bar"]') as HTMLElement | null
      const tabRect = tabBar && window.getComputedStyle(tabBar).position === 'fixed' ? tabBar.getBoundingClientRect() : null
      const effectiveBottom = tabRect && tabRect.top < 568 ? tabRect.top : 568
      return { scrollY: window.scrollY, lastBottom: lastRect.bottom, effectiveBottom }
    })
    expect(shortInitialGeom.lastBottom, 'R2-02 initial 1-msg ticket: msg #1 visible').toBeLessThanOrEqual(shortInitialGeom.effectiveBottom + 1)

    activeShortTicketMessages = ticketMessages.slice(0, 2)
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-message')).toHaveCount(2)
    await page.waitForTimeout(80)
    const shortGrownGeom = await page.evaluate(() => {
      const msgs = document.querySelectorAll('[data-testid="support-message"]')
      const lastRect = msgs[msgs.length - 1].getBoundingClientRect()
      const tabBar = document.querySelector('[data-testid="bottom-tab-bar"]') as HTMLElement | null
      const tabRect = tabBar && window.getComputedStyle(tabBar).position === 'fixed' ? tabBar.getBoundingClientRect() : null
      const effectiveBottom = tabRect && tabRect.top < 568 ? tabRect.top : 568
      return { scrollY: window.scrollY, lastTop: lastRect.top, lastBottom: lastRect.bottom, effectiveBottom }
    })
    expect(shortGrownGeom.scrollY, 'R2-02: outer window advanced for newly appended msg #2').toBeGreaterThan(shortInitialGeom.scrollY)
    expect(shortGrownGeom.lastTop, 'R2-02: msg #2 top inside viewport').toBeGreaterThanOrEqual(0)
    expect(shortGrownGeom.lastBottom, 'R2-02: msg #2 completely inside viewport after 1->2 growth').toBeLessThanOrEqual(shortGrownGeom.effectiveBottom + 1)

    // R3-02 on Buyer After-sales: shrinking below-fold reply composer by 100px while scrollY << maxScroll
    // MUST NOT swallow a subsequent small 16px wheel-up on outer scroll!
    const beforeR302 = await page.evaluate(() => {
      const ta = document.querySelector('textarea') as HTMLTextAreaElement | null
      if (ta) ta.style.height = '196px'
      return {
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
      }
    })
    await page.waitForTimeout(40)
    await page.evaluate(() => {
      const ta = document.querySelector('textarea') as HTMLTextAreaElement | null
      if (ta) ta.style.height = '96px'
    })
    await page.mouse.move(160, 120)
    await page.mouse.wheel(0, -16)
    await page.waitForTimeout(80)
    const afterR302WheelY = await page.evaluate(() => window.scrollY)
    expect(afterR302WheelY, 'R3-02: real wheel(-16) moved scrollY up').toBeLessThan(beforeR302.scrollY - 8)
    await page.setViewportSize({ width: 320, height: 530 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(530, 0)
    })
    await page.waitForTimeout(100)
    const afterR302ResizeY = await page.evaluate(() => window.scrollY)
    expect(Math.abs(afterR302ResizeY - afterR302WheelY), 'R3-02: 16px outer scroll-up after reply-box shrink stays put across 568->530 resize').toBeLessThanOrEqual(2)

    // R2-01 on Buyer After-sales: real wheel UP to top -> viewport shrinks 530->510 -> MUST stay at 0!
    await page.mouse.move(160, 120)
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2)
    await page.setViewportSize({ width: 320, height: 510 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(510, 0)
    })
    await page.waitForTimeout(100)
    const buyerSupportYieldY = await page.evaluate(() => window.scrollY)
    expect(buyerSupportYieldY, 'R2-01 Buyer After-sales: outer scroll-up stays at 0 across viewport resize').toBeLessThanOrEqual(2)

    // R3-04 on Buyer After-sales: text growth injected right after initial DOM commit (BEFORE the very first
    // ResizeObserver callback) MUST still be detected and re-pinned at both inner & outer levels!
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(568, 0)
      sessionStorage.setItem('__r304_grow_support_once', '1')
    })
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-message-list')).toBeVisible()
    await page.waitForTimeout(120)
    const r304Geom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="support-message-list"]') as HTMLElement
      const msgs = document.querySelectorAll('[data-testid="support-message"]')
      const lastRect = msgs[msgs.length - 1].getBoundingClientRect()
      const tabBar = document.querySelector('[data-testid="bottom-tab-bar"]') as HTMLElement | null
      const tabRect = tabBar && window.getComputedStyle(tabBar).position === 'fixed' ? tabBar.getBoundingClientRect() : null
      const effectiveBottom = tabRect && tabRect.top < 568 ? tabRect.top : 568
      return {
        innerDist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
        lastBottom: lastRect.bottom,
        effectiveBottom,
        grew: Boolean(document.querySelector('[data-r304-injected="1"]')),
      }
    })
    expect(r304Geom.grew, 'R3-04: pre-first-RO text growth was injected on commit').toBe(true)
    expect(r304Geom.innerDist, 'R3-04: pre-first-RO growth stays pinned to inner bottom').toBeLessThanOrEqual(2)
    expect(r304Geom.lastBottom, 'R3-04: pre-first-RO growth stays visible inside outer viewport').toBeLessThanOrEqual(r304Geom.effectiveBottom + 1)

    // Content growth inside ticket thread keeps bottom pinned; manual scroll-up yields cleanly.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(844, 0)
    })
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-message-list')).toBeVisible()
    await page.evaluate(() => {
      const firstMsg = document.querySelector('[data-testid="support-message"]') as HTMLElement | null
      if (firstMsg) firstMsg.style.paddingBottom = '100px'
    })
    await page.waitForTimeout(80)
    const afterSupportGrow = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="support-message-list"]') as HTMLElement
      return Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight)
    })
    expect(afterSupportGrow, 'After-sales: content height growth keeps bottom pinned').toBeLessThanOrEqual(2)

    await page.getByTestId('support-message-list').evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    await page.evaluate(() => {
      const firstMsg = document.querySelector('[data-testid="support-message"]') as HTMLElement | null
      if (firstMsg) firstMsg.style.paddingBottom = '180px'
    })
    await page.waitForTimeout(80)
    const supportScrolledUpTop = await page.evaluate(() => document.querySelector('[data-testid="support-message-list"]')?.scrollTop ?? -1)
    expect(supportScrolledUpTop, 'After-sales: manual scroll-up stays at top when content grows').toBeLessThanOrEqual(10)

    // 7. R4-01 + R1-03 + R1-01 + R1-06: Merchant pre-sales SideSheet:
    // 7a. R4-01: portrait 320x568 (no user scroll) -> rotate directly to short landscape 568x320 ->
    // native CSS scroll anchoring must NOT cause a phantom scrollTop drop that leaves latest msg clipped!
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(568, 0)
    })
    await page.goto(`/merchant-support?tab=pre-sales&preSales=${convNo}`)
    await expect(page.getByTestId('merchant-presales-message-list')).toBeVisible()
    await page.waitForTimeout(300)
    await page.setViewportSize({ width: 568, height: 320 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(320, 0)
    })
    await page.waitForTimeout(150)
    const r401SheetGeom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      const items = list.querySelectorAll('li')
      const lastRect = items[items.length - 1].getBoundingClientRect()
      const outer = list.parentElement!.parentElement as HTMLElement
      const outerRect = outer.getBoundingClientRect()
      return {
        innerDist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
        lastTop: lastRect.top,
        lastBottom: lastRect.bottom,
        outerTop: outerRect.top,
        outerBottom: outerRect.bottom,
      }
    })
    expect(r401SheetGeom.innerDist, 'R4-01 Merchant SideSheet 320x568->568x320: inner stays at bottom').toBeLessThanOrEqual(2)
    expect(r401SheetGeom.lastTop, 'R4-01 Merchant SideSheet 320x568->568x320: latest msg top >= outer top').toBeGreaterThanOrEqual(r401SheetGeom.outerTop - 1)
    expect(r401SheetGeom.lastBottom, 'R4-01 Merchant SideSheet 320x568->568x320: latest msg stays completely inside 320px').toBeLessThanOrEqual(Math.min(320, r401SheetGeom.outerBottom) + 1)

    // 7b. R1-03 + R1-01 + R1-06: Merchant pre-sales SideSheet on 667x375 landscape AND 390x844 keyboard (390px):
    // latest message genuinely visible inside SideSheet & visualViewport, 16px upward scroll yields,
    // and wheel scrolling down on inner list chains cleanly to outer SideSheet to reach the reply composer!
    await page.setViewportSize({ width: 667, height: 375 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(375, 0)
    })
    await page.goto(`/merchant-support?tab=pre-sales&preSales=${convNo}`)
    await expect(page.getByTestId('merchant-presales-message-list')).toBeVisible()
    await page.waitForTimeout(300)

    const merchantLandscapeGeom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      const items = list.querySelectorAll('li')
      const lastRect = items[items.length - 1].getBoundingClientRect()
      const outer = list.parentElement!.parentElement as HTMLElement
      const outerRect = outer.getBoundingClientRect()
      return {
        innerDist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
        lastTop: lastRect.top,
        lastBottom: lastRect.bottom,
        outerTop: outerRect.top,
        outerBottom: outerRect.bottom,
      }
    })
    expect(merchantLandscapeGeom.innerDist, 'Merchant SideSheet 667x375: inner at bottom').toBeLessThanOrEqual(2)
    expect(merchantLandscapeGeom.lastTop, 'Merchant SideSheet 667x375 R1-03: latest msg top >= outer top').toBeGreaterThanOrEqual(merchantLandscapeGeom.outerTop - 1)
    expect(merchantLandscapeGeom.lastBottom, 'Merchant SideSheet 667x375 R1-03: latest msg genuinely visible inside 375px & SideSheet').toBeLessThanOrEqual(Math.min(375, merchantLandscapeGeom.outerBottom) + 1)

    // Switch to 390x844 + keyboard 390px -> latest message stays visible AND wheeling down chains to outer SideSheet!
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(390, 0)
    })
    await page.waitForTimeout(150)

    const merchantKbGeom = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      const items = list.querySelectorAll('li')
      const lastRect = items[items.length - 1].getBoundingClientRect()
      const outer = list.parentElement!.parentElement as HTMLElement
      const outerRect = outer.getBoundingClientRect()
      return {
        innerDist: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
        lastTop: lastRect.top,
        lastBottom: lastRect.bottom,
        outerTop: outerRect.top,
        outerBottom: outerRect.bottom,
        outerScrollTop: outer.scrollTop,
        outerMaxScroll: Math.max(0, outer.scrollHeight - outer.clientHeight),
        listRect: list.getBoundingClientRect(),
      }
    })
    expect(merchantKbGeom.innerDist, 'Merchant SideSheet 390kb: inner at bottom').toBeLessThanOrEqual(2)
    expect(merchantKbGeom.lastBottom, 'Merchant SideSheet 390kb R1-03: latest msg visible inside 390px keyboard viewport').toBeLessThanOrEqual(Math.min(390, merchantKbGeom.outerBottom) + 1)

    // R1-06 + R2-04: settle inner strictly at exact bottom (dist === 0) and confirm outer has remaining
    // scrollable space before wheeling down so 1px subpixel remainder never flakes scroll pass-through.
    expect(merchantKbGeom.outerMaxScroll, 'R2-04: outer SideSheet has scrollable room below').toBeGreaterThan(merchantKbGeom.outerScrollTop + 20)
    await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      list.scrollTop = list.scrollHeight + 10
    })
    await expect.poll(() => page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      return Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight)
    })).toBe(0)
    const outerTopBeforeWheel = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })
    const wheelX = merchantKbGeom.listRect.left + merchantKbGeom.listRect.width / 2
    const wheelY = Math.min(360, Math.max(merchantKbGeom.outerTop + 20, merchantKbGeom.listRect.top + 30))
    await page.mouse.move(wheelX, wheelY)
    await page.mouse.wheel(0, 400)
    await expect.poll(
      () => page.evaluate(() => {
        const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
        return list.parentElement!.parentElement!.scrollTop
      }),
      { message: 'R1-06 / R2-04: wheeling down at exact inner bottom chains scroll to outer SideSheet' },
    ).toBeGreaterThan(outerTopBeforeWheel)

    // R2-01 on Merchant Pre-sales SideSheet: wheel outer SideSheet UP to 0 -> message #13 arrives -> stays at 0!
    await page.mouse.move(wheelX, merchantKbGeom.outerTop + 20)
    await page.mouse.wheel(0, -1600)
    await expect.poll(() => page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })).toBeLessThanOrEqual(2)
    activeMerchantPreSalesMessages = [
      ...preSalesMessages,
      {
        id: 13,
        kind: 'message',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: null,
        body: 'R2-01 商家售前抽屉新消息 #13：外层主动上滑查看头部时不得强制拉回。',
        eventCode: null,
        contextProductIdSnapshot: 101,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: '2026-12-23T08:16:00.000Z',
      },
    ]
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(
      page.getByTestId('merchant-presales-message-list').getByText('R2-01 商家售前抽屉新消息 #13：外层主动上滑查看头部时不得强制拉回。'),
    ).toBeAttached()
    await page.waitForTimeout(100)
    const merchantPreSalesYieldTop = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })
    expect(merchantPreSalesYieldTop, 'R2-01 Merchant Pre-sales: outer scroll-up stays at 0 on incoming msg #13').toBeLessThanOrEqual(2)

    // R1-01 on SideSheet: small 16px upward scroll disengages auto-follow on bottom content growth!
    const beforeSheetSmallUp = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      list.scrollTop = list.scrollHeight
      list.dispatchEvent(new Event('scroll'))
      const target = Math.max(0, list.scrollHeight - list.clientHeight - 16)
      list.scrollTop = target
      list.dispatchEvent(new Event('scroll'))
      const items = list.querySelectorAll('li')
      const lastLi = items[items.length - 1] as HTMLElement | undefined
      if (lastLi) lastLi.style.paddingBottom = '120px'
      return target
    })
    await page.waitForTimeout(80)
    const afterSheetSmallUp = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-presales-message-list"]') as HTMLElement
      return {
        scrollTop: list.scrollTop,
        distFromBottom: Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight),
      }
    })
    expect(Math.abs(afterSheetSmallUp.scrollTop - beforeSheetSmallUp), 'R1-01 SideSheet: 16px upward scroll yields on +120px growth').toBeLessThanOrEqual(2)
    expect(afterSheetSmallUp.distFromBottom, 'R1-01 SideSheet: did NOT yank back to bottom').toBeGreaterThanOrEqual(120)

    // 8. R2-01 remaining 3 shared-hook surfaces: Merchant After-sales, Admin Ticket, and Ban Appeal!
    // 8a. Merchant After-sales mobile workbench (568x260 where outer must align down -> wheel outer UP to 0 -> resize 260->240 -> stays at 0)
    await page.setViewportSize({ width: 568, height: 260 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(260, 0)
    })
    await page.goto(`/merchant-support?ticket=${ticketNo}`)
    await expect(page.getByTestId('merchant-support-message-list')).toBeVisible()
    await page.waitForTimeout(260)
    const msSheetRect = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-support-message-list"]') as HTMLElement
      const outer = list.parentElement!.parentElement as HTMLElement
      const rect = outer.getBoundingClientRect()
      return { outerScrollTop: outer.scrollTop, x: rect.left + rect.width / 2, y: rect.top + 30 }
    })
    expect(msSheetRect.outerScrollTop, 'R2-01 Merchant After-sales: initial outer aligned down').toBeGreaterThan(0)
    await page.mouse.move(msSheetRect.x, msSheetRect.y)
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-support-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })).toBeLessThanOrEqual(2)
    await page.setViewportSize({ width: 568, height: 240 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(240, 0)
    })
    await page.waitForTimeout(100)
    const msYieldTop = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="merchant-support-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })
    expect(msYieldTop, 'R2-01 Merchant After-sales: outer scroll-up stays at 0 across 260->240 resize').toBeLessThanOrEqual(2)

    // 8b. Admin Support SideSheet (667x375 -> wheel outer UP to 0 -> resize 375->355 -> stays at 0)
    await page.setViewportSize({ width: 667, height: 375 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(375, 0)
    })
    await page.goto(`/admin?tab=support&ticket=${ticketNo}`)
    await expect(page.getByTestId('admin-support-message-list')).toBeVisible()
    await page.waitForTimeout(260)
    const adminSheetRect = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="admin-support-message-list"]') as HTMLElement
      const outer = list.parentElement!.parentElement as HTMLElement
      const rect = outer.getBoundingClientRect()
      return { outerScrollTop: outer.scrollTop, x: rect.left + rect.width / 2, y: rect.top + 30 }
    })
    expect(adminSheetRect.outerScrollTop, 'R2-01 Admin Ticket: initial outer aligned down').toBeGreaterThan(0)
    await page.mouse.move(adminSheetRect.x, adminSheetRect.y)
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => page.evaluate(() => {
      const list = document.querySelector('[data-testid="admin-support-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })).toBeLessThanOrEqual(2)
    await page.setViewportSize({ width: 667, height: 355 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(355, 0)
    })
    await page.waitForTimeout(100)
    const adminYieldTop = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="admin-support-message-list"]') as HTMLElement
      return list.parentElement!.parentElement!.scrollTop
    })
    expect(adminYieldTop, 'R2-01 Admin Ticket: outer scroll-up stays at 0 across 375->355 resize').toBeLessThanOrEqual(2)

    // 8c. Ban Appeal page (667x375 -> wheel outer window UP to 0 -> resize 375->355 -> stays at 0)
    await page.setViewportSize({ width: 667, height: 375 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(375, 0)
      sessionStorage.setItem('__skip_auto_auth', '1')
      localStorage.removeItem('monexus-auth')
    })
    await page.route((url) => url.pathname === '/api/auth/login', async (route) => {
      return route.fulfill({
        status: 403,
        json: {
          error: {
            code: 'ACCOUNT_BANNED',
            message: '账号已被封禁',
            details: { appealToken: 'mock-appeal-token', appealTokenExpiresAt: '2026-12-30T00:00:00.000Z' },
          },
        },
      })
    })
    await page.goto('/login')
    await page.locator('input[type="email"]').fill('banned@test.local')
    await page.locator('input[type="password"]').fill('Password123!')
    await page.locator('button[type="submit"]').click()
    await expect(page.getByTestId('ban-appeal-message-list')).toBeVisible()
    await page.waitForTimeout(80)
    const appealInitialY = await page.evaluate(() => window.scrollY)
    expect(appealInitialY, 'R2-01 Ban Appeal: initial outer aligned down').toBeGreaterThan(0)
    await page.mouse.move(330, 80)
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(2)
    await page.setViewportSize({ width: 667, height: 355 })
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number, top: number) => void }).__setFakeVv(355, 0)
    })
    await page.waitForTimeout(100)
    const appealYieldY = await page.evaluate(() => window.scrollY)
    expect(appealYieldY, 'R2-01 Ban Appeal: outer scroll-up stays at 0 across 375->355 resize').toBeLessThanOrEqual(2)
  } finally {
    await ctx.close()
  }
})

test('Phase 1 PR 3: real 2D dwell/occlusion merchant read receipts, buyer single 商家已读 watermark, and compact 2-line /support IM rows', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 7101,
    email: 'pr3-e2e@test.local',
    nickname: 'PR3测试账号',
    role: 'user',
    status: '正常',
    points: 500,
    emailVerified: '2026-08-01T00:00:00.000Z',
    merchant: { id: 88, name: '星河严选', status: 'active' },
    merchantStaff: null,
  }
  const convNo = 'MNPS20261224-PR3E2E01'
  const ticketNo = 'MNTK20261224-PR3E2E01'
  const platformTicketNo = 'MNTK20261224-PR3PLAT1'

  const preSalesReadPayloads: Array<Record<string, unknown>> = []
  const supportReadPayloads: Array<Record<string, unknown>> = []
  const ticketListQueries: string[] = []
  const preSalesListQueries: string[] = []

  const longPreSalesMsgs = Array.from({ length: 18 }, (_, i) => ({
    id: i + 1,
    kind: 'message' as const,
    author: i === 0 ? ('buyer' as const) : ('merchant' as const),
    senderType: 'human' as const,
    authorName: i === 0 ? '测试买家' : '星河客服',
    authorDisplayName: i === 0 ? null : '星河严选 · 客服',
    body: i === 0
      ? '首条顶部买家消息-需要取消遮挡后停留800ms'
      : `第 ${i + 1} 条长对话填充消息，用来让消息列表产生真实可滚动高度以验证 2D 裁切与遮挡检测。`,
    eventCode: null,
    contextProductIdSnapshot: null,
    contextProduct: null,
    aiDisclosureVersion: '1.2',
    knowledgeVersionId: null,
    citedKnowledgeItemIds: null,
    createdAt: `2026-12-24T01:${String(i).padStart(2, '0')}:00.000Z`,
  }))

  const longSupportMsgs = Array.from({ length: 18 }, (_, i) => ({
    id: 100 + i + 1,
    kind: 'message' as const,
    visibility: 'public' as const,
    author: i === 0 ? ('buyer' as const) : ('merchant' as const),
    senderType: 'human' as const,
    authorName: i === 0 ? null : '星河客服',
    body: i === 0
      ? '售后顶部买家消息-滚入可视区后停留800ms提交回执'
      : `售后长列表填充消息 #${i + 1}：确保列表溢出以验证滚动可见性与遮挡门禁。`,
    eventCode: null,
    knowledgeVersionId: null,
    citedKnowledgeItemIds: null,
    createdAt: `2026-12-24T02:${String(i).padStart(2, '0')}:00.000Z`,
    attachments: [],
  }))

  const exp = Math.floor(Date.now() / 1000) + 3600
  const fakeToken = `e30.${Buffer.from(JSON.stringify({ userId: userProfile.id, sid: 'pr3-e2e-sid', role: 'user', exp })).toString('base64url')}.sig`

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 120, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 122 } })
      }
      if (p === '/api/merchant-support/self') {
        return route.fulfill({
          json: {
            merchantId: 88,
            merchantName: '星河严选',
            memberRole: 'owner',
            canWrite: true,
            canManageTeamPolicy: true,
            sharedReadEnabled: false,
            dutyStatus: 'active',
            dutyStatusVersion: 1,
            dutyTenureKey: 'm:88:owner',
          },
        })
      }
      if (p === '/api/merchant-support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 1, afterSalesUnread: 1, totalUnread: 2 } })
      }
      if (p === '/api/merchant-support/customer-service/summary') {
        return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'not configured' } } })
      }
      if (p === '/api/merchant-support/members') return route.fulfill({ json: { items: [] } })
      if (p === '/api/merchant-support/tickets' && req.method() === 'GET') {
        return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (p === '/api/merchant-support/pre-sales' && req.method() === 'GET') {
        return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (p === `/api/merchant-support/pre-sales/${convNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            accessState: 'full',
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            buyer: { email: 'b@test.local', nickname: '测试买家' },
            sourceType: 'shop',
            initialProduct: null,
            sourceProduct: null,
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'waiting_human',
            claimedBy: null,
            claimedAt: null,
            claimExpiresAt: null,
            viewerAccess: {
              mode: 'owner_handler',
              sharedReadEnabled: false,
              canReadFullText: true,
              canClaim: true,
              canRelease: false,
              canTakeover: false,
              canReplyPublic: true,
              canPostInternalNote: false,
              canAssign: false,
              canResolve: false,
              canClose: true,
              canEscalate: false,
              canEmitPublicReceipt: true,
              publicReceiptEpoch: 'unclaimed:owner:88:0',
            } satisfies import('../src/types/support').ViewerAccess,
            serviceHoursText: null,
            unreadCount: 1,
            lastActivityAt: '2026-12-24T01:17:00.000Z',
            createdAt: '2026-12-24T01:00:00.000Z',
            buyerMessageEpoch: 2,
            receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
            messages: longPreSalesMsgs,
          },
        })
      }
      if (p === `/api/merchant-support/pre-sales/${convNo}/read` && req.method() === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        preSalesReadPayloads.push(body)
        return route.fulfill({
          json: {
            conversationNo: convNo,
            lastReadMessageId: body.lastReadMessageId ?? 18,
            lastReadAt: '2026-12-24T01:18:00.000Z',
            publicReceiptMessageId: body.publicReceiptMessageId ?? null,
          },
        })
      }
      if (p === `/api/merchant-support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            accessState: 'full',
            ticketNo,
            category: 'delivery',
            subject: 'PR3 售后回执工单',
            status: 'open',
            order: null,
            buyer: { email: 'b@test.local', nickname: '售后买家' },
            assignee: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-25T00:00:00.000Z',
            firstRespondedAt: null,
            overdue: false,
            createdAt: '2026-12-24T02:00:00.000Z',
            lastActivityAt: '2026-12-24T02:17:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            receptionStatus: 'waiting_human',
            viewerAccess: {
              mode: 'owner_handler',
              sharedReadEnabled: false,
              canReadFullText: true,
              canClaim: true,
              canRelease: false,
              canTakeover: false,
              canReplyPublic: true,
              canPostInternalNote: true,
              canAssign: true,
              canResolve: true,
              canClose: true,
              canEscalate: true,
              canEmitPublicReceipt: true,
              publicReceiptEpoch: 'unclaimed:owner:88:0',
            } satisfies import('../src/types/support').ViewerAccess,
            receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
            messages: longSupportMsgs,
          },
        })
      }
      if (p === `/api/merchant-support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>
        supportReadPayloads.push(body)
        return route.fulfill({
          json: {
            ticketNo,
            lastReadMessageId: body.lastReadMessageId ?? 118,
            lastReadAt: '2026-12-24T02:18:00.000Z',
            publicReceiptMessageId: body.publicReceiptMessageId ?? null,
          },
        })
      }
      if (p === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            merchantStatus: 'active',
            sourceType: 'shop',
            initialProduct: null,
            sourceProduct: null,
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'human_active',
            serviceHoursText: '09:00-22:00',
            unreadCount: 0,
            lastActivityAt: '2026-12-24T01:17:00.000Z',
            lastVisibleActivityAt: '2026-12-24T01:17:00.000Z',
            createdAt: '2026-12-24T01:00:00.000Z',
            aiEnabled: false,
            aiDisclosureVersion: null,
            buyerMessageEpoch: 3,
            peerReadReceipt: { lastReadMessageId: 2 },
            messages: [
              { id: 1, kind: 'message', author: 'buyer', senderType: 'human', authorDisplayName: null, body: '第一条已读消息', eventCode: null, contextProductIdSnapshot: null, contextProduct: null, aiDisclosureVersion: null, knowledgeVersionId: null, createdAt: '2026-12-24T01:00:00.000Z' },
              { id: 2, kind: 'message', author: 'buyer', senderType: 'human', authorDisplayName: null, body: '第二条最新已读水印', eventCode: null, contextProductIdSnapshot: null, contextProduct: null, aiDisclosureVersion: null, knowledgeVersionId: null, createdAt: '2026-12-24T01:01:00.000Z' },
              { id: 3, kind: 'message', author: 'buyer', senderType: 'human', authorDisplayName: null, body: '第三条最新买家消息', eventCode: null, contextProductIdSnapshot: null, contextProduct: null, aiDisclosureVersion: null, knowledgeVersionId: null, createdAt: '2026-12-24T01:02:00.000Z' },
            ],
          },
        })
      }
      if (p === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: 3, lastReadAt: '2026-12-24T01:03:00.000Z' } })
      }
      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '售后已读水印测试',
            status: 'open',
            order: { id: 1, orderNo: 'MN-PR3-001' },
            merchantName: '星河严选',
            createdAt: '2026-12-24T02:00:00.000Z',
            lastActivityAt: '2026-12-24T02:02:00.000Z',
            lastVisibleActivityAt: '2026-12-24T02:02:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-25T02:00:00.000Z',
            firstRespondedAt: null,
            receptionStatus: 'human_active',
            peerReadReceipt: { lastReadMessageId: 201 },
            messages: [
              { id: 201, kind: 'message', author: 'requester', senderType: 'human', body: '售后买家已读消息', eventCode: null, createdAt: '2026-12-24T02:00:00.000Z', attachments: [] },
              { id: 202, kind: 'message', author: 'requester', senderType: 'human', body: '售后买家最新消息', eventCode: null, createdAt: '2026-12-24T02:02:00.000Z', attachments: [] },
            ],
          },
        })
      }
      if (p === `/api/support/tickets/${platformTicketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo: platformTicketNo,
            channel: 'platform',
            requesterRole: 'user',
            category: 'account',
            subject: '平台工单绝无已读水印',
            status: 'open',
            order: null,
            merchantName: null,
            createdAt: '2026-12-24T02:00:00.000Z',
            lastActivityAt: '2026-12-24T02:02:00.000Z',
            lastVisibleActivityAt: '2026-12-24T02:02:00.000Z',
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-25T02:00:00.000Z',
            firstRespondedAt: null,
            peerReadReceipt: null,
            messages: [
              { id: 301, kind: 'message', author: 'requester', senderType: 'human', body: '平台工单消息', eventCode: null, createdAt: '2026-12-24T02:00:00.000Z', attachments: [] },
            ],
          },
        })
      }
      if (p.startsWith('/api/support/tickets/') && p.endsWith('/read') && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 301, lastReadAt: '2026-12-24T02:03:00.000Z' } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const ch = url.searchParams.get('channel') ?? 'all'
        if (ch === 'pre_sales') {
          preSalesListQueries.push(url.search)
        } else {
          ticketListQueries.push(url.search)
        }
        const preSalesItem = {
          key: 'pre_sales:88',
          sourceType: 'pre_sales',
          sourceId: 88,
          channel: 'pre_sales',
          businessNo: convNo,
          routePath: `/pre-sales/${convNo}`,
          title: '星河严选',
          subtitle: '尊享加速卡',
          merchantId: 88,
          merchantName: '星河严选',
          merchantAvatarUrl: null,
          requesterRole: null,
          category: null,
          subject: null,
          order: null,
          sourceProduct: { id: 9, name: '尊享加速卡', imageUrl: null, price: 88 },
          status: 'open',
          receptionStatus: 'human_active',
          escalatedAt: null,
          closedAt: null,
          graceCloseAt: null,
          createdAt: '2026-12-24T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-24T02:10:00.000Z',
          unreadCount: 120,
          lastMessage: {
            id: 18,
            kind: 'message',
            author: 'merchant',
            senderType: 'human',
            preview: '亲，支持全平台客户端自动开通。',
            hasAttachments: false,
            createdAt: '2026-12-24T02:10:00.000Z',
          },
          readByCounterparty: true,
        }
        const afterSalesItem = {
          key: 'support:101',
          sourceType: 'support',
          sourceId: 101,
          channel: 'after_sales',
          businessNo: ticketNo,
          routePath: `/support/${ticketNo}`,
          title: '星河严选',
          subtitle: '订单交付咨询',
          merchantId: 88,
          merchantName: '星河严选',
          merchantAvatarUrl: null,
          requesterRole: 'user',
          category: 'delivery',
          subject: '订单交付咨询',
          order: { id: 1, orderNo: 'MN-PR3-001', productName: '尊享加速卡' },
          sourceProduct: null,
          status: 'open',
          receptionStatus: 'waiting_human',
          escalatedAt: null,
          closedAt: null,
          graceCloseAt: null,
          createdAt: '2026-12-24T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-24T02:05:00.000Z',
          unreadCount: 0,
          lastMessage: {
            id: 201,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            preview: '这是一条非常长的公开消息预览用来验证单行截断不会撑出第三行且保持紧凑两行密度。',
            hasAttachments: false,
            createdAt: '2026-12-24T02:05:00.000Z',
          },
          readByCounterparty: true,
        }
        const platformItem = {
          key: 'support:102',
          sourceType: 'support',
          sourceId: 102,
          channel: 'platform',
          businessNo: platformTicketNo,
          routePath: `/support/${platformTicketNo}`,
          title: '账号异常工单',
          subtitle: '平台客服',
          merchantId: null,
          merchantName: null,
          merchantAvatarUrl: null,
          requesterRole: 'user',
          category: 'account',
          subject: '账号异常工单',
          order: null,
          sourceProduct: null,
          status: 'resolved',
          receptionStatus: 'unclaimed',
          escalatedAt: null,
          closedAt: null,
          graceCloseAt: null,
          createdAt: '2026-12-23T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-23T06:00:00.000Z',
          unreadCount: 2,
          lastMessage: {
            id: 302,
            kind: 'message',
            author: 'platform',
            senderType: 'human',
            preview: '已为您核实并解除异常，请确认。',
            hasAttachments: false,
            createdAt: '2026-12-23T06:00:00.000Z',
          },
          readByCounterparty: null,
        }
        const items = ch === 'pre_sales' ? [preSalesItem] : [preSalesItem, afterSalesItem, platformItem]
        return route.fulfill({
          json: {
            items,
            nextCursor: null,
            hasMore: false,
            unreadSummary: { preSalesUnread: 120, afterSalesUnread: 0, platformTicketUnread: 2, totalUnread: 122 },
          },
        })
      }
      if (p === '/api/support/tickets' && req.method() === 'GET') {
        ticketListQueries.push(url.search)
        return route.fulfill({
          json: {
            items: [
              {
                ticketNo,
                channel: 'merchant',
                requesterRole: 'user',
                category: 'delivery',
                subject: '订单交付咨询',
                status: 'open',
                order: { id: 1, orderNo: 'MN-PR3-001' },
                merchantName: '星河严选',
                createdAt: '2026-12-24T01:00:00.000Z',
                lastActivityAt: '2026-12-24T04:00:00.000Z',
                lastVisibleActivityAt: '2026-12-24T02:05:00.000Z',
                resolvedAt: null,
                autoCloseAt: null,
                closedAt: null,
                closeReason: null,
                appealOutcome: null,
                escalatedAt: null,
                firstResponseDueAt: '2026-12-25T01:00:00.000Z',
                firstRespondedAt: null,
                receptionStatus: 'waiting_human',
                unreadCount: 0,
                lastMessage: {
                  id: 201,
                  kind: 'message',
                  author: 'requester',
                  senderType: 'human',
                  preview: '这是一条非常长的公开消息预览用来验证单行截断不会撑出第三行且保持紧凑两行密度。',
                  hasAttachments: false,
                  createdAt: '2026-12-24T02:05:00.000Z',
                },
                readByCounterparty: true,
              },
              {
                ticketNo: platformTicketNo,
                channel: 'platform',
                requesterRole: 'user',
                category: 'account',
                subject: '账号异常工单',
                status: 'resolved',
                order: null,
                merchantName: null,
                createdAt: '2026-12-23T01:00:00.000Z',
                lastActivityAt: '2026-12-23T06:00:00.000Z',
                lastVisibleActivityAt: '2026-12-23T06:00:00.000Z',
                resolvedAt: '2026-12-23T06:00:00.000Z',
                autoCloseAt: null,
                closedAt: null,
                closeReason: null,
                appealOutcome: null,
                escalatedAt: null,
                firstResponseDueAt: '2026-12-24T01:00:00.000Z',
                firstRespondedAt: '2026-12-23T02:00:00.000Z',
                unreadCount: 2,
                lastMessage: {
                  id: 302,
                  kind: 'message',
                  author: 'platform',
                  senderType: 'human',
                  preview: '已为您核实并解除异常，请确认。',
                  hasAttachments: false,
                  createdAt: '2026-12-23T06:00:00.000Z',
                },
                readByCounterparty: null,
              },
            ],
            total: 2,
            page: 1,
            pageSize: 20,
          },
        })
      }
      if (p === '/api/pre-sales' && req.method() === 'GET') {
        preSalesListQueries.push(url.search)
        return route.fulfill({
          json: {
            items: [
              {
                conversationNo: convNo,
                merchantId: 88,
                merchantName: '星河严选',
                merchantStatus: 'active',
                sourceType: 'product',
                initialProduct: { id: 9, name: '尊享加速卡', imageUrl: null, price: 88 },
                sourceProduct: { id: 9, name: '尊享加速卡', imageUrl: null, price: 88 },
                status: 'open',
                storedStatus: 'open',
                closeReason: null,
                closedAt: null,
                graceCloseAt: null,
                receptionStatus: 'human_active',
                serviceHoursText: '09:00-22:00',
                unreadCount: 120,
                lastActivityAt: '2026-12-24T02:10:00.000Z',
                lastVisibleActivityAt: '2026-12-24T02:10:00.000Z',
                createdAt: '2026-12-24T01:00:00.000Z',
                lastMessage: {
                  id: 18,
                  kind: 'message',
                  author: 'merchant',
                  senderType: 'human',
                  preview: '亲，支持全平台客户端自动开通。',
                  hasAttachments: false,
                  createdAt: '2026-12-24T02:10:00.000Z',
                },
                readByCounterparty: true,
              },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1. Merchant Pre-Sales Sheet (race-free):
    //    Eligible buyer message #1 sits at the TOP (scrolled off-screen when sheet lands at bottom).
    //    Open ConfirmDialog first -> scroll #1 into inner bounds WHILE occluded by ConfirmDialog ->
    //    wait 1050ms -> ZERO publicReceiptMessageId; close dialog -> commits #1 after >=800ms!
    await page.goto(`/merchant-support?channel=pre_sales&preSales=${convNo}`)
    await expect(page.getByTestId('merchant-pre-sales-sheet')).toBeVisible()
    const psList = page.getByTestId('merchant-presales-message-list')
    await expect(psList).toBeVisible()
    // Open close ConfirmDialog BEFORE bringing #1 into view (zero race regardless of runner speed!)
    await page.getByTestId('merchant-pre-sales-close').click()
    await expect(page.getByText('关闭此售前咨询？')).toBeVisible()
    await psList.evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    await page.waitForTimeout(1050)
    expect(
      preSalesReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'Occluded by ConfirmDialog must NOT submit publicReceiptMessageId',
    ).toBe(false)

    // Dismiss dialog -> #1 is now unoccluded in 2D viewport -> commits publicReceiptMessageId: 1 after >=800ms
    await page.getByTestId('confirm-dialog-cancel').click()
    await expect.poll(
      () => preSalesReadPayloads.find((p) => p.publicReceiptMessageId !== undefined)?.publicReceiptMessageId ?? null,
      { timeout: 4000 },
    ).toBe(1)

    // 2. Merchant After-Sales Sheet (race-free + P2-02 plain DOM overlay recovery):
    //    Eligible buyer message #101 sits at the TOP (scrolled off-screen when sheet lands at bottom).
    //    Wait 1050ms at bottom -> ZERO publicReceiptMessageId;
    //    Inject a plain opaque fixed DOM overlay covering the message list, scroll #101 into view,
    //    wait 1100ms -> STILL ZERO publicReceiptMessageId;
    //    Remove the plain DOM overlay WITHOUT scrolling -> commits #101 automatically!
    await page.goto(`/merchant-support?ticket=${ticketNo}`)
    await expect(page.getByTestId('merchant-support-sheet')).toBeVisible()
    const msList = page.getByTestId('merchant-support-message-list')
    await expect(msList).toBeVisible()
    await page.waitForTimeout(1050)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'Off-screen top buyer message #101 must NOT commit while scrolled at bottom',
    ).toBe(false)

    // Inject opaque plain DOM overlay with pointer-events:auto -> scroll #101 into view -> MUST NOT commit
    await page.evaluate(() => {
      const cover = document.createElement('div')
      cover.id = 'e2e-plain-occlusion-cover'
      Object.assign(cover.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '2147483647',
        background: 'rgb(0, 0, 0)',
        pointerEvents: 'auto',
      })
      document.body.appendChild(cover)
    })
    await msList.evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    await page.waitForTimeout(1100)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'Opaque pointer-events:auto DOM overlay covering message #101 must block publicReceiptMessageId',
    ).toBe(false)

    // Switch overlay to opaque pointer-events:none (click-through, skipped by elementsFromPoint) ->
    // MUST STILL block publicReceiptMessageId!
    await page.evaluate(() => {
      const cover = document.getElementById('e2e-plain-occlusion-cover')
      if (cover) {
        cover.style.pointerEvents = 'none'
      }
    })
    await page.waitForTimeout(1100)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'Opaque pointer-events:none DOM overlay covering message #101 must also block publicReceiptMessageId',
    ).toBe(false)

    // Nest the fixed opaque pointer-events:none cover inside a 0-height overflow:hidden wrapper (R4-P1)
    // and also test container-type: inline-size / size (R5-P1-01): fixed positioning escapes all three!
    await page.evaluate(() => {
      const cover = document.getElementById('e2e-plain-occlusion-cover')
      if (!cover) return
      const wrapper = document.createElement('div')
      wrapper.id = 'e2e-plain-occlusion-wrapper'
      wrapper.style.cssText = 'height:0;overflow:hidden'
      wrapper.appendChild(cover)
      document.body.appendChild(wrapper)
    })
    await page.waitForTimeout(1100)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'Fixed opaque pointer-events:none cover inside 0-height overflow:hidden wrapper must still block publicReceiptMessageId',
    ).toBe(false)

    await page.evaluate(() => {
      const wrapper = document.getElementById('e2e-plain-occlusion-wrapper')
      if (wrapper) wrapper.style.setProperty('container-type', 'inline-size')
    })
    await page.waitForTimeout(1100)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'container-type:inline-size wrapper must not falsely clip fixed opaque pointer-events:none cover',
    ).toBe(false)

    await page.evaluate(() => {
      const wrapper = document.getElementById('e2e-plain-occlusion-wrapper')
      if (wrapper) wrapper.style.setProperty('container-type', 'size')
    })
    await page.waitForTimeout(1100)
    expect(
      supportReadPayloads.some((p) => p.publicReceiptMessageId !== undefined),
      'container-type:size wrapper must not falsely clip fixed opaque pointer-events:none cover',
    ).toBe(false)

    // Remove wrapper + overlay WITHOUT any scroll/resize event -> must auto-recover and commit #101
    await page.evaluate(() => {
      document.getElementById('e2e-plain-occlusion-wrapper')?.remove()
      document.getElementById('e2e-plain-occlusion-cover')?.remove()
    })
    await expect.poll(
      () => supportReadPayloads.map((p) => p.publicReceiptMessageId).includes(101),
      { timeout: 4000 },
    ).toBe(true)

    // 3. Buyer Pre-Sales & After-Sales single `商家已读` watermark (zero 未读 / ✓✓; zero on platform tickets)
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByText('第三条最新买家消息')).toBeVisible()
    await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveCount(1)
    await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveText('商家已读')
    await expect(page.locator('body')).not.toContainText(/未读|✓✓/)

    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-message-list').getByText('售后买家最新消息')).toBeVisible()
    await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveCount(1)
    await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveText('商家已读')
    await expect(page.locator('body')).not.toContainText(/未读|✓✓/)

    await page.goto(`/support/${platformTicketNo}`)
    await expect(page.getByTestId('support-message-list').getByText('平台工单消息')).toBeVisible()
    await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveCount(0)

    // 4. `/support` compact 2-line IM list rows: default `all`, avatar, single status prefix, single-line height, unread vs 已读
    await page.goto('/support')
    await expect(page.getByTestId('support-im-list')).toBeVisible()
    expect(ticketListQueries[0]).toContain('status=all')
    const ticketRows = page.getByTestId('support-ticket-row')
    await expect(ticketRows).toHaveCount(2)
    await expect(ticketRows.nth(0).getByTestId('conversation-avatar-merchant')).toHaveText('星')
    await expect(ticketRows.nth(0).getByTestId('im-row-status-prefix')).toHaveText('[等待人工]')
    await expect(ticketRows.nth(0).getByTestId('im-row-read-cue')).toHaveText('已读')
    await expect(ticketRows.nth(0).getByTestId('im-row-unread')).toHaveCount(0)
    await expect(ticketRows.nth(1).getByTestId('conversation-avatar-platform')).toBeVisible()
    await expect(ticketRows.nth(1).getByTestId('im-row-status-prefix')).toHaveText('[待确认]')
    await expect(ticketRows.nth(1).getByTestId('im-row-unread')).toHaveText('2')
    await expect(ticketRows.nth(1).getByTestId('im-row-read-cue')).toHaveCount(0)

    // Compact 2-line geometry check: row height stays <= 84px (compact IM row, never bulky multi-line card)
    const row0Box = await ticketRows.nth(0).boundingBox()
    expect(row0Box).not.toBeNull()
    expect(row0Box!.height).toBeLessThanOrEqual(84)

    // Pre-sales tab also defaults to status=all and renders 99+ unread pill without `已读`
    await page.getByTestId('support-channel-presales').click()
    await expect(page.getByTestId('presales-conversation-row')).toHaveCount(1)
    expect(preSalesListQueries[0]).toContain('status=all')
    await expect(page.getByTestId('presales-conversation-row').getByTestId('im-row-unread')).toHaveText('99+')
    await expect(page.getByTestId('presales-conversation-row').getByTestId('im-row-read-cue')).toHaveCount(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5: unified /support inbox channel tabs, search, filter sheet, pagination, and scroll-anchored realtime updates', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6201,
    email: 'pr5-inbox@test.local',
    nickname: '统一收件箱买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6201, role: 'user', sid: 'sid-pr5', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const makeInboxRow = (idx: number, overrides: Record<string, unknown> = {}) => {
    const channel = (overrides.channel as string) ?? (idx % 3 === 0 ? 'pre_sales' : idx % 3 === 1 ? 'after_sales' : 'platform')
    const sourceType = channel === 'pre_sales' ? 'pre_sales' : 'support'
    const sourceId = 100 + idx
    const businessNo = channel === 'pre_sales' ? `MNPS20261224-R${String(idx).padStart(3, '0')}` : `MNTK20261224-R${String(idx).padStart(3, '0')}`
    const ts = new Date(Date.UTC(2026, 11, 24, 2, 0, 0) - idx * 60_000).toISOString()
    return {
      key: `${sourceType}:${sourceId}`,
      sourceType,
      sourceId,
      channel,
      businessNo,
      routePath: channel === 'pre_sales' ? `/pre-sales/${businessNo}` : `/support/${businessNo}`,
      title: channel === 'platform' ? `平台工单主题 ${idx}` : `测试店铺 ${idx}`,
      subtitle: channel === 'pre_sales' ? `商品套餐 ${idx}` : channel === 'after_sales' ? `售后订单 ${idx}` : '平台客服',
      merchantId: channel === 'platform' ? null : idx + 1,
      merchantName: channel === 'platform' ? null : `测试店铺 ${idx}`,
      merchantAvatarUrl: null,
      requesterRole: sourceType === 'support' ? 'user' : null,
      category: sourceType === 'support' ? 'delivery' : null,
      subject: sourceType === 'support' ? `主题 ${idx}` : null,
      order: channel === 'after_sales' ? { id: idx + 1, orderNo: `MN-PR5-${idx}`, productName: `商品 ${idx}` } : null,
      sourceProduct: channel === 'pre_sales' ? { id: idx + 1, name: `商品套餐 ${idx}`, imageUrl: null, price: 88 } : null,
      status: idx === 5 ? 'closed' : 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: idx === 5 ? ts : null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: idx < 3 ? 1 : 0,
      lastMessage: {
        id: 500 - idx,
        kind: 'message',
        author: channel === 'pre_sales' ? 'merchant' : channel === 'platform' ? 'platform' : 'merchant',
        senderType: 'human',
        preview: `公开消息预览 #${idx}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
      ...overrides,
    }
  }

  const allBaseItems = Array.from({ length: 42 }, (_, idx) => makeInboxRow(idx))
  const realtimeNewItem = makeInboxRow(0, {
    key: 'pre_sales:999',
    sourceType: 'pre_sales',
    sourceId: 999,
    channel: 'pre_sales',
    businessNo: 'MNPS20261224-NEW999',
    routePath: '/pre-sales/MNPS20261224-NEW999',
    title: '实时新到旗舰店',
    merchantName: '实时新到旗舰店',
    subtitle: '秒发年度卡',
    lastVisibleActivityAt: '2026-12-24T05:30:00.000Z',
    unreadCount: 2,
    lastMessage: {
      id: 999,
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      preview: '您好，新回复已到达！',
      hasAttachments: false,
      createdAt: '2026-12-24T05:30:00.000Z',
    },
  })

  let injectRealtimeArrival = false
  const inboxRequests: Array<Record<string, string>> = []

  const waitForSupportEntranceAnimations = async () => {
    await page.evaluate(async () => {
      const root = document.querySelector('[data-testid="support-page"]')
      if (!root) return
      const anims = root.getAnimations({ subtree: true })
      await Promise.all(anims.map((a) => a.finished.catch(() => {})))
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    })
  }

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 1, totalUnread: 3 } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const paramsObj = Object.fromEntries(url.searchParams.entries())
        inboxRequests.push(paramsObj)

        const ch = url.searchParams.get('channel') ?? 'all'
        const st = url.searchParams.get('status') ?? 'all'
        const unreadOnly = url.searchParams.get('unreadOnly') === 'true'
        const q = (url.searchParams.get('q') ?? '').trim()
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        const baseSummary = injectRealtimeArrival
          ? { preSalesUnread: 3, afterSalesUnread: 1, platformTicketUnread: 1, totalUnread: 5 }
          : { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 1, totalUnread: 3 }

        const source = injectRealtimeArrival ? [realtimeNewItem, ...allBaseItems] : allBaseItems
        const filtered = source.filter((item) => {
          if (ch !== 'all' && item.channel !== ch) return false
          if (st === 'active' && item.status === 'closed') return false
          if (st === 'closed' && item.status !== 'closed') return false
          if (unreadOnly && item.unreadCount <= 0) return false
          if (q && !`${item.title} ${item.subtitle ?? ''} ${item.businessNo}`.includes(q)) return false
          return true
        })

        let startIdx = 0
        if (cursor) {
          const m = /^after:(.+)$/.exec(cursor)
          if (m) {
            const found = filtered.findIndex((item) => item.key === m[1])
            startIdx = found >= 0 ? found + 1 : filtered.length
          }
        }
        const slice = filtered.slice(startIdx, startIdx + limit)
        const hasMore = startIdx + limit < filtered.length
        const nextCursor = hasMore && slice.length > 0 ? `after:${slice[slice.length - 1].key}` : null
        return route.fulfill({
          json: {
            items: slice,
            nextCursor,
            hasMore,
            unreadSummary: baseSummary,
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1. Open /support -> unified multi-channel list + channel unread pills
    await page.goto('/support')
    await expect(page.getByTestId('support-im-list')).toBeVisible()
    await waitForSupportEntranceAnimations()
    await expect(page.getByTestId('support-channel-all')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('support-all-unread')).toHaveText('3')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 2. Scroll down, then trigger realtime arrival (via visibilitychange -> all.visible invalidation):
    //    Anchor row MUST stay at exact same viewport pixel AND clickable "有新消息" pill appears!
    await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'auto' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)

    const anchorLocator = page.locator('[data-inbox-key="support:110"]')
    await expect(anchorLocator).toBeVisible()
    const anchorTopBefore = await anchorLocator.evaluate((el) => el.getBoundingClientRect().top)

    injectRealtimeArrival = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const anchorTopAfter = await anchorLocator.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(anchorTopAfter - anchorTopBefore)).toBeLessThanOrEqual(1.5)

    // Click "有新消息" pill -> returns to top, surfaces new conversation at top, dismisses pill
    await page.getByTestId('support-inbox-new-pill').click()
    await expect(page.getByTestId('support-inbox-new-pill')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(48)
    await expect(page.locator('[data-inbox-key]').first()).toContainText('实时新到旗舰店')

    // 3. Cursor load-more appends remaining tail page cleanly
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:141"]')).toBeVisible()
    await expect(page.getByTestId('support-inbox-load-more')).toHaveCount(0)

    // 4. Channel switching (平台)
    await page.getByTestId('support-channel-platform').click()
    await expect(page.getByTestId('support-channel-platform')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[data-inbox-key]').first()).toContainText('平台工单主题')

    // 5. Business-field search + clear
    await page.getByTestId('support-channel-all').click()
    await page.getByTestId('support-inbox-search').fill('实时新到')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]').first()).toContainText('实时新到旗舰店')
    await page.getByTestId('support-inbox-search-clear').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 6. Compact filter sheet (进行中 + 只看未读) -> applies cleanly -> active chips + 1-tap reset
    await page.getByTestId('support-inbox-filter-btn').click()
    await expect(page.getByTestId('support-inbox-filter-sheet')).toBeVisible()
    await page.getByTestId('inbox-filter-status-active').click()
    await page.getByTestId('inbox-filter-unread-only').click()
    await page.getByTestId('inbox-filter-apply').click()
    await expect(page.getByTestId('support-inbox-filter-sheet')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-filter-badge')).toHaveText('2')
    await expect(page.getByTestId('support-inbox-active-filters')).toContainText('进行中')
    await expect(page.getByTestId('support-inbox-active-filters')).toContainText('只看未读')
    expect(inboxRequests.some((r) => r.status === 'active' && r.unreadOnly === 'true')).toBe(true)

    await page.getByTestId('support-inbox-clear-filters').click()
    await expect(page.getByTestId('support-inbox-active-filters')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-filter-badge')).toHaveCount(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R2: gap-free >1-page arrival bridging, removal scroll stability without false pill, URL q history sync, and immediate drawer unmount on auth switch', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6202,
    email: 'pr5-r2@test.local',
    nickname: '收件箱回归测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6202, role: 'user', sid: 'sid-pr5-r2', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const makeRow = (idNum: number, title: string, tsMs: number, overrides: Record<string, unknown> = {}) => {
    const ts = new Date(tsMs).toISOString()
    const channel = (overrides.channel as string) ?? 'after_sales'
    const sourceType = channel === 'pre_sales' ? 'pre_sales' : 'support'
    const businessNo = channel === 'pre_sales' ? `MNPS20261224-X${idNum}` : `MNTK20261224-X${idNum}`
    return {
      key: `${sourceType}:${idNum}`,
      sourceType,
      sourceId: idNum,
      channel,
      businessNo,
      routePath: channel === 'pre_sales' ? `/pre-sales/${businessNo}` : `/support/${businessNo}`,
      title,
      subtitle: `工单子标题 ${idNum}`,
      merchantId: channel === 'platform' ? null : idNum,
      merchantName: channel === 'platform' ? null : title,
      merchantAvatarUrl: null,
      requesterRole: sourceType === 'support' ? 'user' : null,
      category: sourceType === 'support' ? 'delivery' : null,
      subject: sourceType === 'support' ? title : null,
      order: channel === 'after_sales' ? { id: idNum, orderNo: `MN-R2-${idNum}`, productName: `商品 ${idNum}` } : null,
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 10_000 + idNum,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: `消息内容 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
      ...overrides,
    }
  }

  const baseTs = Date.UTC(2026, 11, 24, 4, 0, 0)
  const oldRows = Array.from({ length: 46 }, (_, i) => makeRow(100 + i, `存量店铺 ${i}`, baseTs - i * 60_000))
  const arrivalRows = Array.from({ length: 21 }, (_, i) => makeRow(500 + i, `爆发新会话 ${i}`, baseTs + (25 - i) * 60_000))
  const deepActiveRows = Array.from({ length: 160 }, (_, i) => makeRow(1000 + i, `深度进行中 ${i}`, baseTs - i * 60_000))

  let mode: 'old46' | 'burst67' | 'unreadRemoval' | 'bottomArrival' | 'deep160' | 'page2Update' = 'old46'
  let row0MarkedRead = false
  let injectBottomArrival = false
  let row25Updated = false
  const seenQueries: Array<Record<string, string>> = []

  const waitForSupportEntranceAnimations = async () => {
    await page.evaluate(async () => {
      const root = document.querySelector('[data-testid="support-page"]')
      if (!root) return
      const anims = root.getAnimations({ subtree: true })
      await Promise.all(anims.map((a) => a.finished.catch(() => {})))
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    })
  }

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        seenQueries.push(Object.fromEntries(url.searchParams.entries()))
        const q = (url.searchParams.get('q') ?? '').trim()
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        let dataset = mode === 'burst67'
          ? [...arrivalRows, ...oldRows]
          : mode === 'unreadRemoval' && row0MarkedRead
            ? oldRows.slice(1)
            : mode === 'bottomArrival'
              ? (injectBottomArrival ? [arrivalRows[0], ...oldRows] : oldRows)
              : mode === 'deep160'
                ? deepActiveRows
                : mode === 'page2Update'
                  ? oldRows.slice(0, 40).map((row, idx) =>
                      idx === 25 && row25Updated
                        ? { ...row, unreadCount: 0, readByCounterparty: true }
                        : row,
                    )
                  : oldRows

        if (q) {
          dataset = dataset.filter((item) => item.title.includes(q))
        }

        let startIdx = 0
        if (cursor) {
          const match = /^after:(.+)$/.exec(cursor)
          if (match) {
            const idx = dataset.findIndex((item) => item.key === match[1])
            startIdx = idx >= 0 ? idx + 1 : dataset.length
          }
        }
        const slice = dataset.slice(startIdx, startIdx + limit)
        const hasMore = startIdx + limit < dataset.length
        const nextCursor = hasMore && slice.length > 0 ? `after:${slice[slice.length - 1].key}` : null
        return route.fulfill({
          json: {
            items: slice,
            nextCursor,
            hasMore,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: dataset.length, platformTicketUnread: 0, totalUnread: dataset.length },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) P1-04: Start with 46 conversations, scroll down, introduce 21 newer arrivals ->
    //    auto-bridge via fresh cursor and keep ALL 67 conversations reachable with zero gap!
    await page.goto('/support')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForSupportEntranceAnimations()
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'auto' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)

    const burstAnchor = page.locator('[data-inbox-key="support:110"]')
    await expect(burstAnchor).toBeVisible()
    const burstAnchorTopBefore = await burstAnchor.evaluate((el) => el.getBoundingClientRect().top)

    mode = 'burst67'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const burstAnchorTopAfter = await burstAnchor.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(burstAnchorTopAfter - burstAnchorTopBefore)).toBeLessThanOrEqual(1.5)
    // 21st arrival (爆发新会话 20) MUST be bridged cleanly (not skipped in a gap)
    await expect(page.locator('[data-inbox-key="support:520"]')).toBeAttached()

    // Click loadMore until hasMore=false -> ALL 67 of 67 rendered!
    while (await page.getByTestId('support-inbox-load-more').isVisible().catch(() => false)) {
      await page.getByTestId('support-inbox-load-more').click()
      await page.waitForTimeout(100)
    }
    await expect(page.locator('[data-inbox-key]')).toHaveCount(67)

    // 2) P1-05: Under unreadOnly=true scrolled down, marking row 0 read compensates scroll cleanly
    //    (<= 1.5px anchor shift) AND MUST NOT display false-positive "有新消息" pill!
    mode = 'unreadRemoval'
    row0MarkedRead = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForSupportEntranceAnimations()
    await page.evaluate(() => window.scrollTo({ top: 770, behavior: 'auto' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500)

    const unreadAnchor = page.locator('[data-inbox-key="support:112"]')
    await expect(unreadAnchor).toBeVisible()
    const unreadAnchorTopBefore = await unreadAnchor.evaluate((el) => el.getBoundingClientRect().top)

    row0MarkedRead = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await expect(page.locator('[data-inbox-key="support:100"]')).toHaveCount(0)
    const unreadAnchorTopAfter = await unreadAnchor.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(unreadAnchorTopAfter - unreadAnchorTopBefore)).toBeLessThanOrEqual(1.5)
    await expect(page.getByTestId('support-inbox-new-pill')).toHaveCount(0)

    // 2b) R2-02: Bottom-of-page-1 filtered arrival (BOTH unreadOnly=true AND status=active) preserves 0px anchor!
    for (const filteredUrl of ['/support?unreadOnly=true', '/support?status=active']) {
      mode = 'bottomArrival'
      injectBottomArrival = false
      await page.goto(filteredUrl)
      await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
      await waitForSupportEntranceAnimations()
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(600)

      const bottomAnchor = page.locator('[data-inbox-key="support:114"]')
      await expect(bottomAnchor).toBeVisible()
      const topBefore = await bottomAnchor.evaluate((el) => el.getBoundingClientRect().top)

      injectBottomArrival = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
      const topAfter = await bottomAnchor.evaluate((el) => el.getBoundingClientRect().top)
      expect(Math.abs(topAfter - topBefore), `R2-02 ${filteredUrl} bottom arrival shift`).toBeLessThanOrEqual(1.5)
    }

    // 2c) R2-04: Deep 7-page filtered list (140 of 160) scrolled to bottom stays at 140 rows with <= 1.5px shift on sync!
    mode = 'deep160'
    await page.goto('/support?status=active')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForSupportEntranceAnimations()
    for (let p = 2; p <= 7; p += 1) {
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(p * 20)
    }
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
    const deepAnchor = page.locator('[data-inbox-key="support:1135"]')
    await expect(deepAnchor).toBeVisible()
    const deepTopBefore = await deepAnchor.evaluate((el) => el.getBoundingClientRect().top)
    const callsBeforeDeepSync = seenQueries.length
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => seenQueries.length).toBeGreaterThanOrEqual(callsBeforeDeepSync + 7)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(140)
    const deepTopAfter = await deepAnchor.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(deepTopAfter - deepTopBefore), 'R2-04 7-page deep sync shift').toBeLessThanOrEqual(1.5)

    // 2d) R2-05: Unfiltered page-2 row unread badge and readByCounterparty cue update on sync!
    mode = 'page2Update'
    row25Updated = false
    await page.goto('/support')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
    const row25 = page.locator('[data-inbox-key="support:125"]')
    await expect(row25.getByTestId('im-row-unread')).toHaveText('1')
    await expect(row25.getByTestId('im-row-read-cue')).toHaveCount(0)

    row25Updated = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(row25.getByTestId('im-row-unread')).toHaveCount(0)
    await expect(row25.getByTestId('im-row-read-cue')).toHaveText('已读')

    // 3) P2-07: URL `q` bidirectional sync on clear AND live SPA history navigation (without remounting)
    mode = 'old46'
    await page.goto('/support?q=%E5%AD%98%E9%87%8F%E5%BA%97%E9%93%BA+1')
    await expect(page.getByTestId('support-inbox-search')).toHaveValue('存量店铺 1')
    await page.getByTestId('support-inbox-search-clear').click()
    await expect(page.getByTestId('support-inbox-search')).toHaveValue('')
    await expect.poll(() => new URL(page.url()).searchParams.has('q')).toBe(false)

    // Live SPA popstate navigation (keeps SupportPage mounted) -> must update input, channel tab, AND API query!
    await page.evaluate(() => {
      window.history.pushState({}, '', '/support?q=%E5%AD%98%E9%87%8F%E5%BA%97%E9%93%BA+4&channel=after_sales')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.getByTestId('support-inbox-search')).toHaveValue('存量店铺 4')
    await expect(page.getByTestId('support-channel-aftersales')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => seenQueries.some((q) => q.channel === 'after_sales' && q.q === '存量店铺 4')).toBe(true)

    // Go Back in SPA history -> must restore cleared search and channel=all without page reload!
    await page.goBack()
    await expect(page.getByTestId('support-inbox-search')).toHaveValue('')
    await expect(page.getByTestId('support-channel-all')).toHaveAttribute('aria-selected', 'true')

    // 4) P2-08: Open filter drawer with unsaved `已关闭` draft -> cross-tab auth invalidation removes
    //    the Radix portal immediately from document.body (zero 190ms exiting draft leakage)
    await page.getByTestId('support-inbox-filter-btn').click()
    await expect(page.getByTestId('support-inbox-filter-sheet')).toBeVisible()
    await page.getByTestId('inbox-filter-status-closed').click()
    await expect(page.getByTestId('inbox-filter-status-closed')).toHaveAttribute('aria-checked', 'true')

    const drawerCountAfterSwitch = await page.evaluate(async () => {
      const prev = localStorage.getItem('monexus-auth')
      const nextPayload = JSON.stringify({
        state: {
          accessToken: 'other-tab-token',
          user: { id: 9999, email: 'other@test.local', role: 'user', status: 'active', points: 0 },
          sessionId: 'sid-other',
          isLoggedIn: true,
        },
        version: 0,
      })
      localStorage.setItem('monexus-auth', nextPayload)
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'monexus-auth',
          oldValue: prev,
          newValue: nextPayload,
          storageArea: localStorage,
        }),
      )
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
      return document.body.querySelectorAll('[data-testid="support-inbox-filter-sheet"]').length
    })
    expect(drawerCountAfterSwitch).toBe(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R4: stale background page cannot resurrect read rows, 4+ displaced visible anchors stay pinned with pill, and overlapping polls never starve deep refreshes', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6203,
    email: 'pr5-r4@test.local',
    nickname: '收件箱并发稳定性测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6203, role: 'user', sid: 'sid-pr5-r4', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-Z${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support',
      sourceId: idNum,
      channel: 'after_sales',
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user',
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R4-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 20_000 + idNum,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const rows46 = Array.from({ length: 46 }, (_, i) => makeRow(100 + i, `会话 ${i}`, baseTs - i * 60_000))
  const arrival47 = makeRow(470, '新到会话 47', baseTs + 120_000)
  const deep160 = Array.from({ length: 160 }, (_, i) => makeRow(1000 + i, `深列表 ${i}`, baseTs - i * 60_000))

  let scenario: 'r301' | 'r302_remove4' | 'r302_promote4' | 'r303' = 'r301'
  let r301State: 'initial' | 'bg_hold' | 'fresh' = 'initial'
  let releaseHeldBgPage2: (() => void) | null = null
  let r301HeldPromise: Promise<void> | null = null
  let r302Active = false
  let r303Updated = false
  let r303DelayMs = 0

  const waitForEntrance = async () => {
    await page.evaluate(async () => {
      const root = document.querySelector('[data-testid="support-page"]')
      if (!root) return
      await Promise.all(root.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    })
  }

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        const total = scenario === 'r301' && r301State !== 'initial' ? 46 : 46
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        let dataset = rows46
        if (scenario === 'r301') {
          const stale47 = [arrival47, ...rows46]
          const fresh46 = stale47.filter((r) => r.key !== 'support:125')
          if (r301State === 'initial') {
            dataset = rows46
          } else if (r301State === 'bg_hold' && cursor === `after:${stale47[19].key}`) {
            r301State = 'fresh'
            r301HeldPromise = new Promise<void>((res) => {
              releaseHeldBgPage2 = res
            })
            await r301HeldPromise
            dataset = stale47
          } else if (r301State === 'bg_hold' && !cursor) {
            dataset = stale47
          } else {
            dataset = fresh46
          }
        } else if (scenario === 'r302_remove4') {
          dataset = r302Active
            ? [arrival47, ...rows46.slice(0, 9), ...rows46.slice(13)]
            : rows46
        } else if (scenario === 'r302_promote4') {
          if (r302Active) {
            const promoted = rows46.slice(9, 13).map((r, i) => ({
              ...r,
              lastVisibleActivityAt: new Date(baseTs + (60 - i) * 60_000).toISOString(),
              unreadCount: r.unreadCount + 1,
            }))
            dataset = [...promoted, ...rows46.slice(0, 9), ...rows46.slice(13)]
          } else {
            dataset = rows46
          }
        } else if (scenario === 'r303') {
          if (r303DelayMs > 0) {
            await new Promise((r) => setTimeout(r, r303DelayMs))
          }
          dataset = r303Updated
            ? [{ ...deep160[0], title: '深列表首条已更新', lastVisibleActivityAt: new Date(baseTs + 300_000).toISOString() }, ...deep160.slice(1)]
            : deep160
        }

        let startIdx = 0
        if (cursor) {
          const m = /^after:(.+)$/.exec(cursor)
          if (m) {
            const found = dataset.findIndex((item) => item.key === m[1])
            startIdx = found >= 0 ? found + 1 : dataset.length
          }
        }
        const slice = dataset.slice(startIdx, startIdx + limit)
        const hasMore = startIdx + limit < dataset.length
        const nextCursor = hasMore && slice.length > 0 ? `after:${slice[slice.length - 1].key}` : null
        return route.fulfill({
          json: {
            items: slice,
            nextCursor,
            hasMore,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: dataset.length, platformTicketUnread: 0, totalUnread: dataset.length },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R3-01: Held stale background page 2 (containing read row 25, summary=47) cannot resurrect row 25!
    //    Because bg page 1 observed peak 47 and manual page 2 observes 46 (47 -> 46 decrease, R14-01),
    //    manual pagination defers unsafe append onto page 1 and reconciles cleanly from top once held
    //    bg page 2 settles -> ZERO transient or final resurrection of row 25, 40 fresh rows with #470!
    scenario = 'r301'
    r301State = 'initial'
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: 'auto' })
      const w = window as unknown as { __r301Saw125?: boolean; __r301Obs?: MutationObserver }
      w.__r301Saw125 = false
      w.__r301Obs?.disconnect()
      w.__r301Obs = new MutationObserver(() => {
        if (document.querySelector('[data-inbox-key="support:125"]')) w.__r301Saw125 = true
      })
      w.__r301Obs.observe(document.body, { childList: true, subtree: true })
    })

    r301State = 'bg_hold'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseHeldBgPage2 !== null).toBe(true)

    // Manual loadMore observes 46 (< bg peak 47) -> refuses unsafe pre-reconciliation append!
    await page.getByTestId('support-inbox-load-more').click()
    await page.waitForTimeout(80)
    await expect(page.locator('[data-inbox-key="support:125"]')).toHaveCount(0)

    // Release delayed stale bg page 2 -> MUST discard stale batch & revalidate freshly to 40 rows without row 25!
    releaseHeldBgPage2!()
    await expect(page.locator('[data-inbox-key="support:470"]')).toBeAttached({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
    await expect(page.locator('[data-inbox-key="support:125"]')).toHaveCount(0)
    await expect(page.getByTestId('support-all-unread')).toHaveText('46')
    const r301Saw125 = await page.evaluate(() => {
      const w = window as unknown as { __r301Saw125?: boolean; __r301Obs?: MutationObserver }
      w.__r301Obs?.disconnect()
      return Boolean(w.__r301Saw125)
    })
    expect(r301Saw125, 'R3-01: read row 25 must NEVER be transiently resurrected').toBe(false)

    // 2) R3-02a: Rows 9..12 (4 top visible rows!) marked read + 1 arrival -> row 14 stays within <= 1.5px AND pill shows!
    scenario = 'r302_remove4'
    r302Active = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    // Scroll so row 9 sits right at the top visible edge below the sticky navbar (rows 9..18 visible).
    await page.evaluate(() => {
      const row9 = document.querySelector<HTMLElement>('[data-inbox-key="support:109"]')
      const nav = document.querySelector<HTMLElement>('nav.sticky')
      const navBottom = nav ? nav.getBoundingClientRect().bottom : 0
      if (row9) {
        const delta = row9.getBoundingClientRect().top - navBottom
        window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: 'auto' })
      }
    })
    const row14A = page.locator('[data-inbox-key="support:114"]')
    await expect(row14A).toBeVisible()
    const row14TopBeforeA = await row14A.evaluate((el) => el.getBoundingClientRect().top)

    r302Active = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const row14TopAfterA = await row14A.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(row14TopAfterA - row14TopBeforeA), 'R3-02a 4-row removal + arrival shift').toBeLessThanOrEqual(1.5)

    // 3) R3-02b: Rows 9..12 promoted to indices 0..3 ALONE -> row 14 stays within <= 1.5px AND pill shows!
    scenario = 'r302_promote4'
    r302Active = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    await page.evaluate(() => {
      const row9 = document.querySelector<HTMLElement>('[data-inbox-key="support:109"]')
      const nav = document.querySelector<HTMLElement>('nav.sticky')
      const navBottom = nav ? nav.getBoundingClientRect().bottom : 0
      if (row9) {
        const delta = row9.getBoundingClientRect().top - navBottom
        window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: 'auto' })
      }
    })
    const row14B = page.locator('[data-inbox-key="support:114"]')
    await expect(row14B).toBeVisible()
    const row14TopBeforeB = await row14B.evaluate((el) => el.getBoundingClientRect().top)

    r302Active = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const row14TopAfterB = await row14B.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(row14TopAfterB - row14TopBeforeB), 'R3-02b 4-row promotion alone shift').toBeLessThanOrEqual(1.5)

    // 4) R3-03: 7-page active list with delayed responses + overlapping invalidations commits without starving!
    scenario = 'r303'
    r303Updated = false
    r303DelayMs = 0
    await page.goto('/support?status=active')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    for (let p = 2; p <= 7; p += 1) {
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(p * 20)
    }

    r303Updated = true
    r303DelayMs = 220
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // Fire overlapping invalidations mid-refresh -> must coalesce instead of restarting & starving!
    for (let k = 0; k < 3; k += 1) {
      await page.waitForTimeout(300)
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    await expect(page.locator('[data-inbox-key]').first()).toContainText('深列表首条已更新', { timeout: 10_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(140)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R5: bottom-of-list row promotion stays pinned (both hasMore=true and hasMore=false) and continuous cs.buyer + unread-summary events commit without starving', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6204,
    email: 'pr5-r5@test.local',
    nickname: '底部置顶与连续流买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6204, role: 'user', sid: 'sid-pr5-r5', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-W${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support',
      sourceId: idNum,
      channel: 'after_sales',
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user',
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R5-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 30_000 + idNum,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const rows46 = Array.from({ length: 46 }, (_, i) => makeRow(100 + i, `置顶测试 ${i}`, baseTs - i * 60_000))
  const deep160 = Array.from({ length: 160 }, (_, i) => makeRow(1000 + i, `连续流会话 ${i}`, baseTs - i * 60_000))

  let scenario: 'r401_page1' | 'r401_all46' | 'r402_stream' | 'r502_mixed' | 'r503_loadmore_spacer' = 'r401_page1'
  let promoteRow18 = false
  let promoteRow45 = false
  let streamArrivals = 0
  let streamDelayMs = 0
  let r502State: 'init' | 'bg_hold' | 'fail_after' = 'init'
  let releaseR502Page2: (() => void) | null = null
  let r503Mutated = false

  const waitForEntrance = async () => {
    await page.evaluate(async () => {
      const root = document.querySelector('[data-testid="support-page"]')
      if (!root) return
      await Promise.all(root.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    })
  }

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        const total = scenario === 'r402_stream'
          ? 160 + streamArrivals
          : scenario === 'r502_mixed'
            ? 47
            : scenario === 'r503_loadmore_spacer'
              ? 60
              : 46
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        let dataset = rows46
        if (scenario === 'r401_page1') {
          if (promoteRow18) {
            const bumped = { ...rows46[18], lastVisibleActivityAt: new Date(baseTs + 120_000).toISOString(), unreadCount: 2 }
            dataset = [bumped, ...rows46.slice(0, 18), ...rows46.slice(19)]
          }
        } else if (scenario === 'r401_all46') {
          if (promoteRow45) {
            const bumped = { ...rows46[45], lastVisibleActivityAt: new Date(baseTs + 180_000).toISOString(), unreadCount: 2 }
            dataset = [bumped, ...rows46.slice(0, 45)]
          }
        } else if (scenario === 'r402_stream') {
          if (streamDelayMs > 0) {
            await new Promise((r) => setTimeout(r, streamDelayMs))
          }
          const arrivals = Array.from({ length: streamArrivals }, (_, idx) => {
            const n = streamArrivals - idx
            return makeRow(5000 + n, `连续新到 #${n}`, baseTs + n * 60_000)
          })
          dataset = [...arrivals, ...deep160]
        } else if (scenario === 'r502_mixed') {
          const arrival47 = makeRow(470, '抵消前47', baseTs + 120_000)
          const stale47 = [arrival47, ...rows46]
          if (r502State === 'init') {
            dataset = rows46
          } else if (r502State === 'bg_hold' && !cursor) {
            dataset = stale47
          } else if (r502State === 'bg_hold' && cursor === `after:${stale47[19].key}`) {
            r502State = 'fail_after'
            await new Promise<void>((res) => {
              releaseR502Page2 = res
            })
            dataset = stale47
          } else {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'fail' } } })
          }
        } else if (scenario === 'r503_loadmore_spacer') {
          const rows60 = deep160.slice(0, 60)
          if (!r503Mutated) {
            dataset = rows60
          } else {
            // Exact R5-03 scenario: remove indices 0..17 (18 rows above anchor) and 37..38 (2 rows below anchor).
            // Page 1 becomes [18..36, 39] (20 rows, tail === row 39 === prevTail) with hasMore=true ->
            // allocates 138px bottom spacer while keeping loadMore button visible on-screen!
            dataset = [...rows60.slice(18, 37), ...rows60.slice(39)]
          }
        }

        let startIdx = 0
        if (cursor) {
          const m = /^after:(.+)$/.exec(cursor)
          if (m) {
            const found = dataset.findIndex((item) => item.key === m[1])
            startIdx = found >= 0 ? found + 1 : dataset.length
          }
        }
        const slice = dataset.slice(startIdx, startIdx + limit)
        const hasMore = startIdx + limit < dataset.length
        const nextCursor = hasMore && slice.length > 0 ? `after:${slice[slice.length - 1].key}` : null
        return route.fulfill({
          json: {
            items: slice,
            nextCursor,
            hasMore,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: dataset.length, platformTicketUnread: 0, totalUnread: dataset.length },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R4-01a (hasMore=true): scrolled to bottom of page 1, row 18 promoted to index 0 ->
    //    auto-fetches page 2 so row 16 stays within <= 1.5px AND pill shows!
    scenario = 'r401_page1'
    promoteRow18 = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
    const row16 = page.locator('[data-inbox-key="support:116"]')
    await expect(row16).toBeVisible()
    const row16TopBefore = await row16.evaluate((el) => el.getBoundingClientRect().top)

    promoteRow18 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const row16TopAfter = await row16.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(row16TopAfter - row16TopBefore), 'R4-01a hasMore=true bottom promotion shift').toBeLessThanOrEqual(1.5)

    // 2) R4-01b (hasMore=false): load all 46 rows, scroll to bottom, promote last row (45) to index 0 ->
    //    synchronous bottom spacer preserves row 40 within <= 1.5px, then collapses to 0px when returning to top!
    scenario = 'r401_all46'
    promoteRow45 = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    while (await page.getByTestId('support-inbox-load-more').isVisible().catch(() => false)) {
      await page.getByTestId('support-inbox-load-more').click()
      await page.waitForTimeout(80)
    }
    await expect(page.locator('[data-inbox-key]')).toHaveCount(46)
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
    const row40 = page.locator('[data-inbox-key="support:140"]')
    await expect(row40).toBeVisible()
    const row40TopBefore = await row40.evaluate((el) => el.getBoundingClientRect().top)

    promoteRow45 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const row40TopAfter = await row40.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(row40TopAfter - row40TopBefore), 'R4-01b hasMore=false bottom promotion shift').toBeLessThanOrEqual(1.5)

    // Clicking "有新消息" returns to top and resets the temporary bottom spacer back to 0px!
    await page.getByTestId('support-inbox-new-pill').click()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(48)
    const spacerHeightAfterTop = await page.getByTestId('support-inbox-scroll-spacer').evaluate((el) => el.getBoundingClientRect().height)
    expect(spacerHeightAfterTop).toBe(0)

    // 3) R4-02: 7-page active list (140 of 160) with 220ms/page latency under continuous
    //    visibilitychange/all.visible + /api/support/unread-summary arrivals every 500ms ->
    //    MUST commit forward progress DURING the event stream (never starve until events stop)!
    scenario = 'r402_stream'
    streamArrivals = 0
    streamDelayMs = 0
    await page.goto('/support?status=active')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    for (let p = 2; p <= 7; p += 1) {
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(p * 20)
    }

    streamDelayMs = 220
    let sawMidStreamUpdate = false
    for (let k = 1; k <= 6; k += 1) {
      streamArrivals = k
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForTimeout(550)
      const firstTitle = await page.locator('[data-inbox-key]').first().textContent()
      if (firstTitle?.includes('连续新到 #')) {
        sawMidStreamUpdate = true
      }
    }
    // Must have ALREADY committed forward progress DURING the 6-event stream (not starved until after)!
    expect(sawMidStreamUpdate, 'R4-02 must commit forward progress during continuous event stream').toBe(true)
    await expect(page.locator('[data-inbox-key]').first()).toContainText('连续新到 #6', { timeout: 10_000 })

    // 4) R5-03: Real mouse wheel upward after 69px temporary bottom spacer MUST move reading row by
    //    EXACT wheel delta (no native CSS scroll-anchoring conflict!), and loadMore with spacer
    //    allocated MUST collapse spacer to 0px while keeping reading row pinned!
    scenario = 'r401_all46'
    promoteRow45 = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    while (await page.getByTestId('support-inbox-load-more').isVisible().catch(() => false)) {
      await page.getByTestId('support-inbox-load-more').click()
      await page.waitForTimeout(80)
    }
    await expect(page.locator('[data-inbox-key]')).toHaveCount(46)
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
    const wheelRow = page.locator('[data-inbox-key="support:140"]')
    await expect(wheelRow).toBeVisible()
    const wheelRowBeforePromote = await wheelRow.evaluate((el) => el.getBoundingClientRect().top)

    promoteRow45 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const wheelRowAfterPromote = await wheelRow.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(wheelRowAfterPromote - wheelRowBeforePromote)).toBeLessThanOrEqual(1.5)
    const spacerBeforeWheel = await page.getByTestId('support-inbox-scroll-spacer').evaluate((el) => el.getBoundingClientRect().height)
    expect(spacerBeforeWheel).toBeGreaterThanOrEqual(60)

    // Real Chromium wheel upward 25px -> reading row moves down by ~25px (NEVER 101px!)
    await page.mouse.move(512, 320)
    await page.mouse.wheel(0, -25)
    await page.waitForTimeout(120)
    const wheelRowAfter25 = await wheelRow.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs((wheelRowAfter25 - wheelRowAfterPromote) - 25), 'R5-03 wheel up 25px delta').toBeLessThanOrEqual(2)

    // Real Chromium wheel upward 1px -> reading row moves down by ~1px (NEVER 77px!)
    await page.mouse.wheel(0, -1)
    await page.waitForTimeout(120)
    const wheelRowAfter1 = await wheelRow.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs((wheelRowAfter1 - wheelRowAfter25) - 1), 'R5-03 wheel up 1px delta').toBeLessThanOrEqual(2)

    // 5) R5-03b: Load 40 rows, trigger 138px bottom spacer allocation, click loadMore ->
    //    spacer MUST collapse cleanly to 0px while reading row stays pinned (<= 1.5px)!
    scenario = 'r503_loadmore_spacer'
    r503Mutated = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await waitForEntrance()
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }))
    const spacerRow = page.locator('[data-inbox-key="support:1035"]')
    await expect(spacerRow).toBeVisible()
    const spacerRowTopBefore = await spacerRow.evaluate((el) => el.getBoundingClientRect().top)

    r503Mutated = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('[data-inbox-key="support:1000"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    const spacerRowTopAfterSync = await spacerRow.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(spacerRowTopAfterSync - spacerRowTopBefore)).toBeLessThanOrEqual(1.5)
    const spacerBeforeLoadMore = await page.getByTestId('support-inbox-scroll-spacer').evaluate((el) => el.getBoundingClientRect().height)
    expect(spacerBeforeLoadMore, 'R5-03b precondition: 138px bottom spacer allocated').toBeGreaterThanOrEqual(130)

    // Click visible loadMore while 138px spacer is present -> spacer resets to 0px AND reading row stays pinned!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:1059"]')).toBeAttached()
    const spacerAfterLoadMore = await page.getByTestId('support-inbox-scroll-spacer').evaluate((el) => el.getBoundingClientRect().height)
    expect(spacerAfterLoadMore).toBe(0)
    const spacerRowTopAfterLoadMore = await spacerRow.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(spacerRowTopAfterLoadMore - spacerRowTopAfterSync), 'R5-03b loadMore with spacer shift').toBeLessThanOrEqual(1.5)

    // 6) R5-02: Mixed +1 arrival & -1 read (identical 47 -> 47 count via all.visible/useNavBadgeSync)
    //    must reject stale held page 2 containing row 25 even when trailing refresh returns 500!
    scenario = 'r502_mixed'
    r502State = 'init'
    releaseR502Page2 = null
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'auto' }))

    r502State = 'bg_hold'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseR502Page2 !== null).toBe(true)

    // Trigger second visibilitychange -> useNavBadgeSync commits 47 -> 47 summary past bg1 token
    const summaryDone = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await summaryDone
    await page.waitForTimeout(50)

    // Release stale held page 2 containing row 25 -> MUST NOT admit row 25!
    releaseR502Page2!()
    await page.waitForTimeout(250)
    await expect(page.locator('[data-inbox-key="support:125"]')).toHaveCount(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R7: unreadOnly arrival stream progresses mid-stream, status=active rejects 1->0 stale bg page, and foreground unreadOnly switch rejects 1->0 stale response', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6205,
    email: 'pr5-r7@test.local',
    nickname: '未读流与前景过期测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6205, role: 'user', sid: 'sid-pr5-r7', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const makeRow = (idNum: number, title: string, tsMs: number, unreadCount = 1) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-V${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support',
      sourceId: idNum,
      channel: 'after_sales',
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user',
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R7-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount,
      lastMessage: {
        id: 40_000 + idNum,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const deep160 = Array.from({ length: 160 }, (_, i) => makeRow(1000 + i, `未读深度 ${i}`, baseTs - i * 60_000, 1))
  const active46 = Array.from({ length: 46 }, (_, i) => makeRow(200 + i, `活跃列表 ${i}`, baseTs - i * 60_000, i === 25 ? 1 : 0))
  const activeTop = makeRow(900, '顶插零未读活跃', baseTs + 120_000, 0)

  let mode: 'r601_stream' | 'r602_active_drop' | 'r603_fg_drop' = 'r601_stream'
  let streamArrivals = 0
  let streamDelayMs = 0
  let r602State: 'init' | 'hold' | 'fail' = 'init'
  let r602UnreadTotal = 1
  let releaseR602Page2: (() => void) | null = null
  let r603UnreadTotal = 1
  let r603Stage: 'init' | 'hold_fg' | 'retry_500' = 'init'
  let releaseR603Fg: (() => void) | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        const total = mode === 'r601_stream'
          ? 160 + streamArrivals
          : mode === 'r602_active_drop'
            ? r602UnreadTotal
            : r603UnreadTotal
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const unreadOnly = url.searchParams.get('unreadOnly') === 'true'

        if (mode === 'r601_stream') {
          if (streamDelayMs > 0) await new Promise((r) => setTimeout(r, streamDelayMs))
          const arrivals = Array.from({ length: streamArrivals }, (_, idx) => {
            const n = streamArrivals - idx
            return makeRow(7000 + n, `未读新到 #${n}`, baseTs + n * 60_000, 1)
          })
          const ds = [...arrivals, ...deep160]
          let start = 0
          if (cursor) {
            const m = /^after:(.+)$/.exec(cursor)
            if (m) {
              const found = ds.findIndex((item) => item.key === m[1])
              start = found >= 0 ? found + 1 : ds.length
            }
          }
          const slice = ds.slice(start, start + limit)
          const hasMore = start + limit < ds.length
          return route.fulfill({
            json: {
              items: slice,
              nextCursor: hasMore && slice.length > 0 ? `after:${slice[slice.length - 1].key}` : null,
              hasMore,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: ds.length, platformTicketUnread: 0, totalUnread: ds.length },
            },
          })
        }

        if (mode === 'r602_active_drop') {
          const withTop = [activeTop, ...active46]
          if (r602State === 'init') {
            const slice = active46.slice(0, 20)
            return route.fulfill({
              json: {
                items: slice,
                nextCursor: `after:${slice[slice.length - 1].key}`,
                hasMore: true,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
              },
            })
          }
          if (r602State === 'hold' && !cursor) {
            const slice = withTop.slice(0, 20)
            return route.fulfill({
              json: {
                items: slice,
                nextCursor: `after:${slice[slice.length - 1].key}`,
                hasMore: true,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
              },
            })
          }
          if (r602State === 'hold' && cursor === `after:${withTop[19].key}`) {
            r602State = 'fail'
            await new Promise<void>((res) => {
              releaseR602Page2 = res
            })
            const slice = withTop.slice(20, 40)
            return route.fulfill({
              json: {
                items: slice,
                nextCursor: `after:${slice[slice.length - 1].key}`,
                hasMore: true,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'fail' } } })
        }

        // r603_fg_drop
        if (!unreadOnly) {
          return route.fulfill({
            json: {
              items: active46.slice(0, 20),
              nextCursor: null,
              hasMore: false,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
            },
          })
        }
        if (r603Stage === 'hold_fg') {
          r603Stage = 'retry_500'
          await new Promise<void>((res) => {
            releaseR603Fg = res
          })
          return route.fulfill({
            json: {
              items: [active46[25]],
              nextCursor: null,
              hasMore: false,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '刷新重试失败' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R6-01: unreadOnly=true 7-page list (140/160) under 185ms/page + 550ms pure arrival stream ->
    //    MUST commit forward progress MID-STREAM and show "有新消息" pill!
    mode = 'r601_stream'
    streamArrivals = 0
    streamDelayMs = 0
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    for (let p = 2; p <= 7; p += 1) {
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(p * 20)
    }
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'auto' }))

    streamDelayMs = 185
    let sawMidStreamUnreadProgress = false
    for (let k = 1; k <= 8; k += 1) {
      streamArrivals = k
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForTimeout(550)
      const firstText = await page.locator('[data-inbox-key]').first().textContent()
      if (firstText?.includes('未读新到 #')) {
        sawMidStreamUnreadProgress = true
      }
    }
    expect(sawMidStreamUnreadProgress, 'R6-01 unreadOnly stream must commit mid-stream').toBe(true)
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]').first()).toContainText('未读新到 #8', { timeout: 10_000 })

    // 2) R6-02: status=active rejects stale bg page 2 with row 25 unread=1 after summary drops 1 -> 0!
    mode = 'r602_active_drop'
    r602State = 'init'
    r602UnreadTotal = 1
    releaseR602Page2 = null
    await page.goto('/support?status=active')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'auto' }))

    r602State = 'hold'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseR602Page2 !== null).toBe(true)

    r602UnreadTotal = 0
    const summaryZero = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await summaryZero
    await page.waitForTimeout(50)

    releaseR602Page2!()
    await page.waitForTimeout(250)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await expect(page.locator('[data-inbox-key="support:225"]')).toHaveCount(0)

    // 3) R6-03: Filter toggle to unreadOnly=true with held stale fg page 1 (row 25, summary=1) ->
    //    summary drops 1 -> 0 before release -> MUST NOT admit row 25 (shows clean ErrorState on retry 500)!
    mode = 'r603_fg_drop'
    r603UnreadTotal = 1
    r603Stage = 'init'
    releaseR603Fg = null
    await page.goto('/support?status=active')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    r603Stage = 'hold_fg'
    await page.getByTestId('support-inbox-filter-btn').click()
    await page.getByTestId('inbox-filter-unread-only').click()
    await page.getByTestId('inbox-filter-apply').click()
    await expect.poll(() => releaseR603Fg !== null).toBe(true)

    r603UnreadTotal = 0
    const fgSummaryZero = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await fgSummaryZero
    await page.waitForTimeout(50)

    releaseR603Fg!()
    // Retry returns 500 -> clean ErrorState, ZERO stale row 25, ZERO stuck skeleton!
    await expect(page.getByText('刷新重试失败')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:225"]')).toHaveCount(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R8: mixed arrival then same-total cancellation (46->47->47) and intra-batch page-2 unread decrease (21->20) admit zero stale rows with tuple cursors', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6208,
    email: 'pr5-r8@test.local',
    nickname: '并发去噪与页内降序测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6208, role: 'user', sid: 'sid-pr5-r8', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeTupleCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({
        v: 1,
        ts: item.lastVisibleActivityAt,
        t: item.sourceType,
        id: item.sourceId,
      }),
    ).toString('base64url')

  const decodeTupleCursor = (cursor: string | null): { v: number; ts: string; t: 'support' | 'pre_sales'; id: number } | null => {
    if (!cursor) return null
    try {
      return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
        v: number
        ts: string
        t: 'support' | 'pre_sales'
        id: number
      }
    } catch {
      return null
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R8-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R8-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 50_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceByTupleCursor = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeTupleCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeTupleCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const base45 = Array.from({ length: 45 }, (_, i) => makeRow(100 + i, `混合项 ${i}`, baseTs - i * 60_000))
  const arrival46 = makeRow(460, '新到46', baseTs + 60_000)
  const arrival47 = makeRow(470, '新到47', baseTs + 120_000)
  const ds46 = [arrival46, ...base45]
  const ds47Stale = [arrival47, arrival46, ...base45]

  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(200 + i, `原未读 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, '瞬时已读101', baseTs + 180_000)
  const ds21 = [row101, ...base20]

  let mode: 'r701_mixed' | 'r702_intra_drop' = 'r701_mixed'
  let r701SummaryTotal = 45
  let r701Stage: 'init' | 'hold_p1' | 'hold_p2' | 'fail' = 'init'
  let releaseR701P1: (() => void) | null = null
  let releaseR701P2: (() => void) | null = null

  let r702Stage: 'init' | 'bg_p1' | 'hold_p2' | 'fresh' = 'init'
  let r702SummaryTotal = 20
  let releaseR702P2: (() => void) | null = null
  let r702FreshServed = false

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        const total = mode === 'r701_mixed' ? r701SummaryTotal : r702SummaryTotal
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'r701_mixed') {
          if (r701Stage === 'init') {
            const pageData = sliceByTupleCursor(base45, cursor, limit)
            return route.fulfill({
              json: {
                ...pageData,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
              },
            })
          }
          if (r701Stage === 'hold_p1' && !cursor) {
            r701Stage = 'hold_p2'
            await new Promise<void>((res) => {
              releaseR701P1 = res
            })
            const pageData = sliceByTupleCursor(ds46, null, limit)
            return route.fulfill({
              json: {
                ...pageData,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
              },
            })
          }
          if (r701Stage === 'hold_p2' && cursor) {
            r701Stage = 'fail'
            await new Promise<void>((res) => {
              releaseR701P2 = res
            })
            const pageData = sliceByTupleCursor(ds47Stale, cursor, limit)
            return route.fulfill({
              json: {
                ...pageData,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 47, platformTicketUnread: 0, totalUnread: 47 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'trailing 500' } } })
        }

        // r702_intra_drop
        if (r702Stage === 'init') {
          const pageData = sliceByTupleCursor(base20, cursor, limit)
          return route.fulfill({
            json: {
              ...pageData,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        if (r702Stage === 'bg_p1' && !cursor) {
          r702Stage = 'hold_p2'
          const pageData = sliceByTupleCursor(ds21, null, limit)
          return route.fulfill({
            json: {
              ...pageData,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r702Stage === 'hold_p2' && cursor) {
          r702Stage = 'fresh'
          await new Promise<void>((res) => {
            releaseR702P2 = res
          })
          // Fresh page 2 after #101 is marked read -> remaining older row [base20[19]] with summary=20!
          const pageData = sliceByTupleCursor(base20, cursor, limit)
          return route.fulfill({
            json: {
              ...pageData,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        r702FreshServed = true
        const pageData = sliceByTupleCursor(base20, cursor, limit)
        return route.fulfill({
          json: {
            ...pageData,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R7-01: 45 -> 46 (held p1) -> 47 (arrival #2) -> release p1 -> held p2 (contains #25, 47) ->
    //    47 -> 47 (+1/-1 cancellation) -> release p2 + trailing 500 -> ZERO transient admission of #25!
    mode = 'r701_mixed'
    r701SummaryTotal = 45
    r701Stage = 'init'
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: 'auto' })
      const w = window as unknown as { __r701Saw25?: boolean; __r701Obs?: MutationObserver }
      w.__r701Saw25 = false
      w.__r701Obs?.disconnect()
      w.__r701Obs = new MutationObserver(() => {
        if (document.querySelector('[data-inbox-key="support:125"]')) {
          w.__r701Saw25 = true
        }
      })
      w.__r701Obs.observe(document.body, { childList: true, subtree: true })
    })

    // Arrival #1: summary -> 46, hold page 1
    r701Stage = 'hold_p1'
    r701SummaryTotal = 46
    const sum46 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum46
    await expect.poll(() => releaseR701P1 !== null).toBe(true)

    // Arrival #2: summary -> 47 before page 1 releases
    r701SummaryTotal = 47
    const sum47First = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum47First
    await expect(page.getByTestId('support-all-unread')).toHaveText('47')

    // Release page 1 (46) -> proceeds to held page 2 (contains unread #25 with summary 47)
    releaseR701P1!()
    await expect.poll(() => releaseR701P2 !== null).toBe(true)

    // Mark #25 read + insert arrival #3 (total stays 47 -> 47 cancellation!)
    const sum47Cancel = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum47Cancel
    await page.waitForTimeout(50)

    // Release held page 2 -> MUST reject (trailing 500) with ZERO admission of #25!
    releaseR701P2!()
    await page.waitForTimeout(250)
    const r701Saw25 = await page.evaluate(() => {
      const w = window as unknown as { __r701Saw25?: boolean; __r701Obs?: MutationObserver }
      w.__r701Obs?.disconnect()
      return Boolean(w.__r701Saw25)
    })
    expect(r701Saw25, 'R7-01: stale row #25 must NEVER transiently enter DOM').toBe(false)
    await expect(page.locator('[data-inbox-key="support:125"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 2) R7-02: Background page 1 sees 21 unread (incl. #101), #101 marked read BEFORE page 2 resolves
    //    (with zero external summary commit!), page 2 returns remaining older row with summary=20 ->
    //    MUST reject batch before committing, ZERO transient admission of #101 or 21 rows!
    mode = 'r702_intra_drop'
    r702Stage = 'init'
    r702SummaryTotal = 20
    releaseR702P2 = null
    r702FreshServed = false
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: 'auto' })
      const w = window as unknown as { __r702Saw101?: boolean; __r702MaxRows?: number; __r702Obs?: MutationObserver }
      w.__r702Saw101 = false
      w.__r702MaxRows = document.querySelectorAll('[data-inbox-key]').length
      w.__r702Obs?.disconnect()
      w.__r702Obs = new MutationObserver(() => {
        if (document.querySelector('[data-inbox-key="support:9101"]')) {
          w.__r702Saw101 = true
        }
        w.__r702MaxRows = Math.max(w.__r702MaxRows ?? 0, document.querySelectorAll('[data-inbox-key]').length)
      })
      w.__r702Obs.observe(document.body, { childList: true, subtree: true })
    })

    // Trigger arrival #101 (summary 21) -> page 1 returns 20 rows (#101 + 19 older, summary 21), holds page 2
    r702Stage = 'bg_p1'
    r702SummaryTotal = 21
    const sum21 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum21
    await expect.poll(() => releaseR702P2 !== null).toBe(true)

    // #101 is now read on server (NO external summary request fired!) -> release page 2 returning summary 20
    r702SummaryTotal = 20
    releaseR702P2!()
    await expect.poll(() => r702FreshServed).toBe(true)
    await expect(page.getByTestId('support-all-unread')).toHaveText('20')
    await page.waitForTimeout(150)

    const r702Audit = await page.evaluate(() => {
      const w = window as unknown as { __r702Saw101?: boolean; __r702MaxRows?: number; __r702Obs?: MutationObserver }
      w.__r702Obs?.disconnect()
      return { saw101: Boolean(w.__r702Saw101), maxRows: w.__r702MaxRows ?? 0 }
    })
    expect(r702Audit.saw101, 'R7-02: already-read #101 must NEVER transiently enter DOM').toBe(false)
    expect(r702Audit.maxRows, 'R7-02: must NEVER render 21 unread rows alongside summary 20').toBeLessThanOrEqual(20)
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 5 R9: external unread peak (21->22->21) rejects stale bg batch and manual loadMore retains rendered baseline across retries and failures', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6209,
    email: 'pr5-r9@test.local',
    nickname: '外部峰值与手动分页基线买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6209, role: 'user', sid: 'sid-pr5-r9', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R9-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R9-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 60_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(300 + i, `基准项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, '已读目标101', baseTs + 120_000)
  const ds21 = [row101, ...base20]

  let mode: 'r801_peak' | 'r802_manual_fail' | 'r802_manual_delayed_bg' = 'r801_peak'
  let summaryTotal = 20

  let r801Stage: 'init' | 'hold_p1' | 'p2' | 'fail' = 'init'
  let releaseR801P1: (() => void) | null = null

  let r802FailStage: 'init' | 'hold_p2' | 'bg_500' | 'reconcile_500_a' | 'reconcile_500_b' | 'recover' = 'init'
  let releaseR802FailP2: (() => void) | null = null

  let r802DelayedStage: 'init' | 'hold_p2' | 'hold_bg' | 'fresh' = 'init'
  let releaseR802DelayedP2: (() => void) | null = null
  let releaseR802DelayedBg: (() => void) | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: summaryTotal, platformTicketUnread: 0, totalUnread: summaryTotal },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'r801_peak') {
          if (r801Stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(base20, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
              },
            })
          }
          if (r801Stage === 'hold_p1' && !cursor) {
            r801Stage = 'p2'
            await new Promise<void>((res) => {
              releaseR801P1 = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds21, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r801Stage === 'p2' && cursor) {
            r801Stage = 'fail'
            return route.fulfill({
              json: {
                ...sliceBackend(base20, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'trailing 500' } } })
        }

        if (mode === 'r802_manual_fail') {
          if (r802FailStage === 'init' && !cursor) {
            return route.fulfill({
              json: {
                ...sliceBackend(ds21, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r802FailStage === 'init' && cursor) {
            r802FailStage = 'bg_500'
            await new Promise<void>((res) => {
              releaseR802FailP2 = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(base20, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
              },
            })
          }
          if (r802FailStage === 'bg_500' && !cursor) {
            r802FailStage = 'reconcile_500_a'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '背景500' } } })
          }
          if (r802FailStage === 'reconcile_500_a' && !cursor) {
            r802FailStage = 'reconcile_500_b'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '首次对账500' } } })
          }
          if (r802FailStage === 'reconcile_500_b' && !cursor) {
            r802FailStage = 'recover'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '再次对账500' } } })
          }
          if (r802FailStage === 'recover' && !cursor) {
            return route.fulfill({
              json: {
                ...sliceBackend(base20, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected cursor request' } } })
        }

        // r802_manual_delayed_bg
        if (r802DelayedStage === 'init' && !cursor) {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r802DelayedStage === 'init' && cursor) {
          r802DelayedStage = 'hold_bg'
          await new Promise<void>((res) => {
            releaseR802DelayedP2 = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(base20, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        if (r802DelayedStage === 'hold_bg' && !cursor) {
          r802DelayedStage = 'fresh'
          await new Promise<void>((res) => {
            releaseR802DelayedBg = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(base20, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        return route.fulfill({
          json: {
            ...sliceBackend(base20, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R8-01: [21, external peak 22, page2 21] + trailing 500 -> ZERO admission of stale #101!
    mode = 'r801_peak'
    summaryTotal = 20
    r801Stage = 'init'
    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum1, expect(page.locator('[data-inbox-key]')).toHaveCount(20)])
    await page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: 'auto' })
      const w = window as unknown as { __r801Saw101?: boolean; __r801Obs?: MutationObserver }
      w.__r801Saw101 = false
      w.__r801Obs?.disconnect()
      w.__r801Obs = new MutationObserver(() => {
        if (document.querySelector('[data-inbox-key="support:9101"]')) w.__r801Saw101 = true
      })
      w.__r801Obs.observe(document.body, { childList: true, subtree: true })
    })

    r801Stage = 'hold_p1'
    summaryTotal = 21
    const sum21 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum21
    await expect.poll(() => releaseR801P1 !== null).toBe(true)

    // External peak 22 commits while page 1 (21) is still held
    summaryTotal = 22
    const sum22 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum22
    await expect(page.getByTestId('support-all-unread')).toHaveText('22')

    // Release page 1 (21) -> page 2 returns 21 (< external peak 22) + trailing 500 -> MUST reject!
    releaseR801P1!()
    await page.waitForTimeout(250)
    const r801Saw101 = await page.evaluate(() => {
      const w = window as unknown as { __r801Saw101?: boolean; __r801Obs?: MutationObserver }
      w.__r801Obs?.disconnect()
      return Boolean(w.__r801Saw101)
    })
    expect(r801Saw101, 'R8-01: stale #101 must NEVER enter DOM after external peak 22 -> page2 21').toBe(false)
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 2) R8-02 (bg 500 + reconcile 500 + 2nd loadMore 500 + recovery 200): ZERO 21/20 mismatch!
    await page.goto('about:blank')
    mode = 'r802_manual_fail'
    summaryTotal = 21
    r802FailStage = 'init'
    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum2, expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1)])
    await page.evaluate(() => {
      const w = window as unknown as { __r802MaxRows?: number; __r802Obs?: MutationObserver }
      w.__r802MaxRows = document.querySelectorAll('[data-inbox-key]').length
      w.__r802Obs?.disconnect()
      w.__r802Obs = new MutationObserver(() => {
        w.__r802MaxRows = Math.max(w.__r802MaxRows ?? 0, document.querySelectorAll('[data-inbox-key]').length)
      })
      w.__r802Obs.observe(document.body, { childList: true, subtree: true })
    })

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR802FailP2 !== null).toBe(true)

    // #101 read -> summary 20 + bg 500
    summaryTotal = 20
    const bgFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgFail
    await expect(page.getByTestId('support-all-unread')).toHaveText('20')

    // Release page 2 -> triggers top reconciliation (500) -> NO 21-row admission!
    releaseR802FailP2!()
    await expect(page.getByText('首次对账500')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // Click load-more AGAIN -> MUST still reconcile from top (500), NEVER append row 21!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.getByText('再次对账500')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // Final click recovers cleanly -> #101 removed, #19 visible, 20 rows total!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:319"]')).toHaveCount(1)
    const r802FailMaxRows = await page.evaluate(() => {
      const w = window as unknown as { __r802MaxRows?: number; __r802Obs?: MutationObserver }
      w.__r802Obs?.disconnect()
      return w.__r802MaxRows ?? 0
    })
    expect(r802FailMaxRows, 'R8-02 fail/retry: must NEVER show 21 unread rows alongside summary 20').toBeLessThanOrEqual(20)

    // 3) R8-02 (all-200 delayed bg refresh): ZERO transient 21/20 mismatch!
    await page.goto('about:blank')
    mode = 'r802_manual_delayed_bg'
    summaryTotal = 21
    r802DelayedStage = 'init'
    const initSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum3, expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1)])
    await page.evaluate(() => {
      const w = window as unknown as { __r802DelayMax?: number; __r802DelayObs?: MutationObserver }
      w.__r802DelayMax = document.querySelectorAll('[data-inbox-key]').length
      w.__r802DelayObs?.disconnect()
      w.__r802DelayObs = new MutationObserver(() => {
        w.__r802DelayMax = Math.max(w.__r802DelayMax ?? 0, document.querySelectorAll('[data-inbox-key]').length)
      })
      w.__r802DelayObs.observe(document.body, { childList: true, subtree: true })
    })

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR802DelayedP2 !== null).toBe(true)

    summaryTotal = 20
    const sum20Delay = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum20Delay
    await expect.poll(() => releaseR802DelayedBg !== null).toBe(true)

    // Page 2 resolves BEFORE delayed bg completes -> MUST NOT transiently append row 21!
    releaseR802DelayedP2!()
    await page.waitForTimeout(150)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // Release delayed bg -> cleanly transitions directly to fresh 20 rows without #101!
    releaseR802DelayedBg!()
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:319"]')).toHaveCount(1)
    const r802DelayMax = await page.evaluate(() => {
      const w = window as unknown as { __r802DelayMax?: number; __r802DelayObs?: MutationObserver }
      w.__r802DelayObs?.disconnect()
      return w.__r802DelayMax ?? 0
    })
    expect(r802DelayMax, 'R8-02 delayed bg: ZERO transient 21/20 mismatch').toBeLessThanOrEqual(20)
  } finally {
    releaseR801P1?.()
    releaseR802FailP2?.()
    releaseR802DelayedP2?.()
    releaseR802DelayedBg?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R10: same-dispatch unread peak rejects stale bg batch and failed manual reconciliation persists invalidation across rebound arrival', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6210,
    email: 'pr5-r10@test.local',
    nickname: '同派发峰值与反弹对账测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6210, role: 'user', sid: 'sid-pr5-r10', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R10-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R10-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 70_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(400 + i, `R10项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, 'R10已读101', baseTs + 120_000)
  const row102 = makeRow(9102, 'R10新到102', baseTs + 180_000)
  const ds21Old = [row101, ...base20]
  const ds21Fresh = [row102, ...base20]

  let mode: 'r901_same_dispatch' | 'r902_rebound' = 'r901_same_dispatch'
  let r901Stage: 'init' | 'hold_both' | 'p2' | 'fail' = 'init'
  let holdNextSummary = false
  let releaseSameDispatchSummary: (() => void) | null = null
  let releaseR901P1: (() => void) | null = null

  let r902Stage: 'init' | 'hold_p2' | 'bg_skip_or_500' | 'reconcile_500' | 'rebound_ok' = 'init'
  let releaseR902P2: (() => void) | null = null
  let r902ReboundRequestHadCursor: boolean | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (mode === 'r901_same_dispatch' && holdNextSummary) {
          holdNextSummary = false
          await new Promise<void>((res) => {
            releaseSameDispatchSummary = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
          })
        }
        const total = mode === 'r901_same_dispatch' ? 20 : 21
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'r901_same_dispatch') {
          if (r901Stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(base20, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
              },
            })
          }
          if (r901Stage === 'hold_both' && !cursor) {
            r901Stage = 'p2'
            await new Promise<void>((res) => {
              releaseR901P1 = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Old, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r901Stage === 'p2' && cursor) {
            r901Stage = 'fail'
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Fresh, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'trailing 500' } } })
        }

        // r902_rebound
        if (r902Stage === 'init' && !cursor) {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r902Stage === 'init' && cursor) {
          r902Stage = 'bg_skip_or_500'
          await new Promise<void>((res) => {
            releaseR902P2 = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(base20, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        if (r902Stage === 'bg_skip_or_500' && !cursor) {
          r902Stage = 'reconcile_500'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '背景500' } } })
        }
        if (r902Stage === 'reconcile_500' && !cursor) {
          r902Stage = 'rebound_ok'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '对账失败500' } } })
        }
        if (r902Stage === 'rebound_ok') {
          if (r902ReboundRequestHadCursor === null) {
            r902ReboundRequestHadCursor = Boolean(cursor)
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R9-01: Same-dispatch held navbar summary commits 22 while held bg page 1 returns 21 (#101),
    //    then page 2 returns 21 -> MUST reject batch (trailing 500) with ZERO insertion of #101!
    mode = 'r901_same_dispatch'
    r901Stage = 'init'
    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)
    await page.evaluate(() => {
      window.scrollTo({ top: 500, behavior: 'auto' })
      const w = window as unknown as { __r901Saw101?: boolean; __r901Max?: number; __r901Obs?: MutationObserver }
      w.__r901Saw101 = false
      w.__r901Max = document.querySelectorAll('[data-inbox-key]').length
      w.__r901Obs?.disconnect()
      w.__r901Obs = new MutationObserver(() => {
        if (document.querySelector('[data-inbox-key="support:9101"]')) w.__r901Saw101 = true
        w.__r901Max = Math.max(w.__r901Max ?? 0, document.querySelectorAll('[data-inbox-key]').length)
      })
      w.__r901Obs.observe(document.body, { childList: true, subtree: true })
    })

    r901Stage = 'hold_both'
    holdNextSummary = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseSameDispatchSummary !== null && releaseR901P1 !== null).toBe(true)

    // Commit same-dispatch 22 while page 1 (21) is still held!
    releaseSameDispatchSummary!()
    await expect(page.getByTestId('support-all-unread')).toHaveText('22')

    // Release page 1 (21, #101) -> page 2 returns 21 (< same-dispatch peak 22) + trailing 500 -> MUST reject!
    releaseR901P1!()
    await page.waitForTimeout(250)
    const r901Audit = await page.evaluate(() => {
      const w = window as unknown as { __r901Saw101?: boolean; __r901Max?: number; __r901Obs?: MutationObserver }
      w.__r901Obs?.disconnect()
      return { saw101: Boolean(w.__r901Saw101), maxRows: w.__r901Max ?? 0 }
    })
    expect(r901Audit.saw101, 'R9-01: stale #101 must NEVER enter DOM').toBe(false)
    expect(r901Audit.maxRows, 'R9-01: row count must stay at 20').toBe(20)
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)

    // 2) R9-02: Held manual page 2 -> unchanged 21 summary advances appliedSeq -> page 2 returns 20 ->
    //    top reconcile fails 500 -> rebound arrival #102 restores total 21 -> 2nd Load More MUST start
    //    from top (NO cursor!), drop #101, show #102 & #19 cleanly!
    await page.goto('about:blank')
    mode = 'r902_rebound'
    r902Stage = 'init'
    const initSumR902 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSumR902, expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1)])
    await page.evaluate(() => {
      const w = window as unknown as { __r902BadMix?: boolean; __r902Obs?: MutationObserver }
      w.__r902BadMix = false
      w.__r902Obs?.disconnect()
      w.__r902Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:419"]')
        ) {
          w.__r902BadMix = true
        }
      })
      w.__r902Obs.observe(document.body, { childList: true, subtree: true })
    })

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR902P2 !== null).toBe(true)

    // Unchanged 21 summary commits (advancing appliedSeq past held page 2's unreadToken) + bg fails 500
    const sum21Same = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    const bg500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await Promise.all([sum21Same, bg500])
    await page.waitForTimeout(30)

    // Release page 2 returning 20 -> detects decrease, latches invalidation, top reconcile returns 500
    releaseR902P2!()
    await expect(page.getByText('对账失败500')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // Click Load More again after rebound arrival #102 restored total to 21 -> MUST reconcile from top!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:419"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)

    const r902BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r902BadMix?: boolean; __r902Obs?: MutationObserver }
      w.__r902Obs?.disconnect()
      return Boolean(w.__r902BadMix)
    })
    expect(r902ReboundRequestHadCursor, 'R9-02: 2nd Load More must start from top (no cursor)').toBe(false)
    expect(r902BadMix, 'R9-02: stale #101 must NEVER coexist with appended #19').toBe(false)
  } finally {
    releaseSameDispatchSummary?.()
    releaseR901P1?.()
    releaseR902P2?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R11: manual loadMore folds earlier-requested peak committed mid-page and overlapping bg refresh cannot clear newer manual invalidation', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6211,
    email: 'pr5-r11@test.local',
    nickname: '手动峰值与重叠刷新测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6211, role: 'user', sid: 'sid-pr5-r11', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R11-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R11-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 80_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(500 + i, `R11项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, 'R11已读101', baseTs + 120_000)
  const row102 = makeRow(9102, 'R11新到102', baseTs + 180_000)
  const ds21Old = [row101, ...base20]
  const ds21Fresh = [row102, ...base20]

  let mode: 'r1001_held_peak' | 'r1002_overlap_bg' = 'r1001_held_peak'

  let holdNav22 = false
  let releaseNav22: (() => void) | null = null
  let r1001Stage: 'init' | 'bg_500' | 'hold_p2' | 'fresh' = 'init'
  let releaseR1001P2: (() => void) | null = null

  let r1002Stage: 'init' | 'hold_p2' | 'hold_old_bg' | 'reconcile_500' | 'rebound_ok' = 'init'
  let releaseR1002P2: (() => void) | null = null
  let releaseR1002OldBg: (() => void) | null = null
  let r1002SecondClickHadCursor: boolean | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (mode === 'r1001_held_peak' && holdNav22) {
          holdNav22 = false
          await new Promise<void>((res) => {
            releaseNav22 = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'r1001_held_peak') {
          if (r1001Stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Old, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r1001Stage === 'bg_500' && !cursor) {
            r1001Stage = 'hold_p2'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '背景500' } } })
          }
          if (r1001Stage === 'hold_p2' && cursor) {
            r1001Stage = 'fresh'
            await new Promise<void>((res) => {
              releaseR1001P2 = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Fresh, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }

        // r1002_overlap_bg
        if (r1002Stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r1002Stage === 'hold_p2' && cursor) {
          r1002Stage = 'hold_old_bg'
          await new Promise<void>((res) => {
            releaseR1002P2 = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(base20, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        if (r1002Stage === 'hold_old_bg' && !cursor) {
          r1002Stage = 'reconcile_500'
          await new Promise<void>((res) => {
            releaseR1002OldBg = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r1002Stage === 'reconcile_500' && !cursor) {
          r1002Stage = 'rebound_ok'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '重叠对账500' } } })
        }
        if (r1002Stage === 'rebound_ok') {
          if (r1002SecondClickHadCursor === null) {
            r1002SecondClickHadCursor = Boolean(cursor)
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R10-01: Earlier-requested navbar summary (22) commits WHILE manual page 2 is held ->
    //    page 2 returns 21 (< 22) -> MUST reconcile from top with ZERO #101 + #19 coexistence!
    mode = 'r1001_held_peak'
    r1001Stage = 'init'
    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum1,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r1001BadMix?: boolean; __r1001Obs?: MutationObserver }
      w.__r1001BadMix = false
      w.__r1001Obs?.disconnect()
      w.__r1001Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:519"]')
        ) {
          w.__r1001BadMix = true
        }
      })
      w.__r1001Obs.observe(document.body, { childList: true, subtree: true })
    })

    r1001Stage = 'bg_500'
    holdNav22 = true
    const bg500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bg500
    await expect.poll(() => releaseNav22 !== null).toBe(true)

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR1001P2 !== null).toBe(true)

    releaseNav22!()
    await expect(page.getByTestId('support-all-unread')).toHaveText('22')

    releaseR1001P2!()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:519"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)

    const r1001BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1001BadMix?: boolean; __r1001Obs?: MutationObserver }
      w.__r1001Obs?.disconnect()
      return Boolean(w.__r1001BadMix)
    })
    expect(r1001BadMix, 'R10-01: stale #101 must NEVER coexist with appended #19').toBe(false)

    // 2) R10-02: Overlapping held old background refresh (21, #101) cannot commit or clear newer
    //    manual invalidation (20, stale token); replacement 500 + rebound #102 -> 2nd click starts from top!
    mode = 'r1002_overlap_bg'
    r1002Stage = 'init'
    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum2,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r1002BadMix?: boolean; __r1002Obs?: MutationObserver }
      w.__r1002BadMix = false
      w.__r1002Obs?.disconnect()
      w.__r1002Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:519"]')
        ) {
          w.__r1002BadMix = true
        }
      })
      w.__r1002Obs.observe(document.body, { childList: true, subtree: true })
    })

    r1002Stage = 'hold_p2'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR1002P2 !== null).toBe(true)

    const sum21Same = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum21Same
    await expect.poll(() => releaseR1002OldBg !== null).toBe(true)

    // Release manual page 2 (summary 20, stale token) -> bumps snapshotInvalidationSeqRef & queues reconcile
    releaseR1002P2!()
    await page.waitForTimeout(80)

    // Release old held bg1 (summary 21, #101) -> MUST abort, replacement runs & returns 500!
    releaseR1002OldBg!()
    await expect(page.getByText('重叠对账500')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 2nd Load More after rebound #102 (total 21) -> MUST start from top (zero cursor!), ZERO stale coexistence!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:519"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)

    const r1002BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1002BadMix?: boolean; __r1002Obs?: MutationObserver }
      w.__r1002Obs?.disconnect()
      return Boolean(w.__r1002BadMix)
    })
    expect(r1002SecondClickHadCursor, 'R10-02: 2nd Load More must start from top (no cursor)').toBe(false)
    expect(r1002BadMix, 'R10-02: stale #101 must NEVER coexist with appended #19').toBe(false)
  } finally {
    releaseNav22?.()
    releaseR1001P2?.()
    releaseR1002P2?.()
    releaseR1002OldBg?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R12: single-page bg refresh preserves intervening unread evidence and reversed overlapping bg commit still latches manual invalidation', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6212,
    email: 'pr5-r12@test.local',
    nickname: '单页证据与反序对账测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6212, role: 'user', sid: 'sid-pr5-r12', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R12-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R12-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 90_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 5, 0, 0)
  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(600 + i, `R12项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, 'R12已读101', baseTs + 120_000)
  const row102 = makeRow(9102, 'R12新到102', baseTs + 180_000)
  const ds21Old = [row101, ...base20]
  const ds21Fresh = [row102, ...base20]

  let mode: 'r1101_single_peak' | 'r1102_reversed' = 'r1101_single_peak'

  let holdNav22 = false
  let releaseNav22: (() => void) | null = null
  let r1101Stage: 'init' | 'hold_bg' | 'trailing_500' | 'fresh' = 'init'
  let releaseR1101Bg: (() => void) | null = null

  let r1102Stage: 'init' | 'hold_p2' | 'bg_old_ok' | 'reconcile_500' | 'fresh' = 'init'
  let releaseR1102P2: (() => void) | null = null
  let r1102SecondClickHadCursor: boolean | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (mode === 'r1101_single_peak' && holdNav22) {
          holdNav22 = false
          await new Promise<void>((res) => {
            releaseNav22 = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'r1101_single_peak') {
          if (r1101Stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Old, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r1101Stage === 'hold_bg' && !cursor) {
            r1101Stage = 'trailing_500'
            await new Promise<void>((res) => {
              releaseR1101Bg = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Old, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (r1101Stage === 'trailing_500' && !cursor) {
            r1101Stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '单页后续500' } } })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }

        // r1102_reversed
        if (r1102Stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r1102Stage === 'hold_p2' && cursor) {
          r1102Stage = 'bg_old_ok'
          await new Promise<void>((res) => {
            releaseR1102P2 = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(base20, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
            },
          })
        }
        if (r1102Stage === 'bg_old_ok' && !cursor) {
          r1102Stage = 'reconcile_500'
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (r1102Stage === 'reconcile_500' && !cursor) {
          r1102Stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '反序对账500' } } })
        }
        if (r1102Stage === 'fresh') {
          if (r1102SecondClickHadCursor === null) {
            r1102SecondClickHadCursor = Boolean(cursor)
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R11-01: At top (scrollY=0), hold single-page bg1 (21) while same-dispatch summary commits 22 ->
    //    bg1 MUST abort (leaving store at 22 even if trailing fails 500!), then Load More returning 21 (< 22)
    //    reconciles from top with ZERO #101 + #19 coexistence!
    mode = 'r1101_single_peak'
    r1101Stage = 'init'
    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum1,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r1101BadMix?: boolean; __r1101Obs?: MutationObserver }
      w.__r1101BadMix = false
      w.__r1101Obs?.disconnect()
      w.__r1101Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:619"]')
        ) {
          w.__r1101BadMix = true
        }
      })
      w.__r1101Obs.observe(document.body, { childList: true, subtree: true })
    })

    r1101Stage = 'hold_bg'
    holdNav22 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseNav22 !== null && releaseR1101Bg !== null).toBe(true)

    releaseNav22!()
    await expect(page.getByTestId('support-all-unread')).toHaveText('22')

    const trailing500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseR1101Bg!()
    await trailing500
    // Badge MUST stay 22 (stale bg1 did NOT overwrite 22 -> 21!)
    await expect(page.getByTestId('support-all-unread')).toHaveText('22')

    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:619"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)

    const r1101BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1101BadMix?: boolean; __r1101Obs?: MutationObserver }
      w.__r1101Obs?.disconnect()
      return Boolean(w.__r1101BadMix)
    })
    expect(r1101BadMix, 'R11-01: stale #101 must NEVER coexist with appended #19').toBe(false)

    // 2) R11-02: Overlapping bg1 (#101, 21) commits BEFORE manual page 2 resolves (20) ->
    //    manual page 2 still latches invalidation; reconcile 500 surfaces error, and 2nd Load More
    //    after rebound #102 starts from top (zero cursor!) with ZERO #101 + #19 coexistence!
    mode = 'r1102_reversed'
    r1102Stage = 'init'
    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum2,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r1102BadMix?: boolean; __r1102Obs?: MutationObserver }
      w.__r1102BadMix = false
      w.__r1102Obs?.disconnect()
      w.__r1102Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:619"]')
        ) {
          w.__r1102BadMix = true
        }
      })
      w.__r1102Obs.observe(document.body, { childList: true, subtree: true })
    })

    r1102Stage = 'hold_p2'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseR1102P2 !== null).toBe(true)

    // Overlapping all.visible commits BOTH unchanged summary 21 AND old bg1 (#101, 21) BEFORE manual p2 releases!
    const bgCommitted = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && !res.url().includes('cursor='))
    const sumCommitted = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await Promise.all([bgCommitted, sumCommitted])
    await page.waitForTimeout(40)

    // Release manual page 2 (20) -> MUST latch invalidation & trigger top reconciliation (returns 500!)
    releaseR1102P2!()
    await expect(page.getByText('反序对账500')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(20)

    // 2nd Load More after rebound #102 (21) -> MUST start from top (zero cursor!), drop #101, render #102 + #19!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:619"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)

    const r1102BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1102BadMix?: boolean; __r1102Obs?: MutationObserver }
      w.__r1102Obs?.disconnect()
      return Boolean(w.__r1102BadMix)
    })
    expect(r1102SecondClickHadCursor, 'R11-02: 2nd Load More must start from top (no cursor)').toBe(false)
    expect(r1102BadMix, 'R11-02: stale #101 must NEVER coexist with appended #19').toBe(false)
  } finally {
    releaseNav22?.()
    releaseR1101Bg?.()
    releaseR1102P2?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R13: rejected background page preserves first-page vs authoritative-summary decrease evidence across failed retry (Variants A & B)', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6213,
    email: 'pr5-r13@test.local',
    nickname: 'R12拒绝背景页减量证据保留测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6213, role: 'user', sid: 'sid-pr5-r13', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R13-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R13-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 80_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 9, 0, 0)
  const base20 = Array.from({ length: 20 }, (_, i) => makeRow(700 + i, `R13项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(9101, 'R13已读101', baseTs + 120_000)
  const row102 = makeRow(9102, 'R13新到102', baseTs + 180_000)
  const ds21Old = [row101, ...base20]
  const ds20AfterRead = [...base20]
  const ds22Both = [row102, row101, ...base20]
  const ds21Fresh = [row102, ...base20]

  let mode: 'variant_a' | 'variant_b' = 'variant_a'
  let stageA: 'init' | 'hold_bg' | 'retry_500' | 'fresh' = 'init'
  let holdNavA = false
  let releaseNavA: (() => void) | null = null
  let releaseBgA: (() => void) | null = null
  let variantAFirstClickHadCursor: boolean | null = null

  let stageB: 'init' | 'hold_bg' | 'retry_500' | 'fresh' = 'init'
  let releaseBgB: (() => void) | null = null
  let variantBFirstClickHadCursor: boolean | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (mode === 'variant_a' && holdNavA) {
          holdNavA = false
          await new Promise<void>((res) => {
            releaseNavA = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')

        if (mode === 'variant_a') {
          if (stageA === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Old, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (stageA === 'hold_bg' && !cursor) {
            stageA = 'retry_500'
            await new Promise<void>((res) => {
              releaseBgA = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds20AfterRead, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
              },
            })
          }
          if (stageA === 'retry_500' && !cursor) {
            stageA = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '变体A重试500' } } })
          }
          if (stageA === 'fresh') {
            if (variantAFirstClickHadCursor === null) {
              variantAFirstClickHadCursor = Boolean(cursor)
            }
            return route.fulfill({
              json: {
                ...sliceBackend(ds21Fresh, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected A' } } })
        }

        // variant_b
        if (stageB === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (stageB === 'hold_bg' && !cursor) {
          stageB = 'retry_500'
          await new Promise<void>((res) => {
            releaseBgB = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(ds22Both, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
            },
          })
        }
        if (stageB === 'retry_500' && !cursor) {
          stageB = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '变体B重试500' } } })
        }
        if (stageB === 'fresh') {
          if (variantBFirstClickHadCursor === null) {
            variantBFirstClickHadCursor = Boolean(cursor)
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds21Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'unexpected B' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R12-01 Variant A: earlier navbar commits unchanged 21 while bg page 1 returns 20 (excluding #101),
    //    automatic retry returns 500, #102 arrives restoring 21 -> Load More starts from top (zero cursor)!
    mode = 'variant_a'
    stageA = 'init'
    const initSumA = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSumA,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r12aBadMix?: boolean; __r12aObs?: MutationObserver }
      w.__r12aBadMix = false
      w.__r12aObs?.disconnect()
      w.__r12aObs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:719"]')
        ) {
          w.__r12aBadMix = true
        }
      })
      w.__r12aObs.observe(document.body, { childList: true, subtree: true })
    })

    stageA = 'hold_bg'
    holdNavA = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseNavA !== null && releaseBgA !== null).toBe(true)

    const navA21 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    releaseNavA!()
    await navA21

    const retryA500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseBgA!()
    await retryA500

    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:719"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:9102')

    const r12aBadMix = await page.evaluate(() => {
      const w = window as unknown as { __r12aBadMix?: boolean; __r12aObs?: MutationObserver }
      w.__r12aObs?.disconnect()
      return Boolean(w.__r12aBadMix)
    })
    expect(variantAFirstClickHadCursor, 'R12-01A: first request after failed retry must have NO cursor').toBe(false)
    expect(r12aBadMix, 'R12-01A: stale #101 must NEVER coexist with appended #19').toBe(false)

    // 2) R12-01 Variant B: bg page 1 captures 22 (#102 + #101), subsequent visibility commits 21 after #101 read,
    //    release bg page 1 -> automatic retry returns 500 -> Load More starts from top (zero cursor)!
    mode = 'variant_b'
    stageB = 'init'
    const initSumB = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSumB,
      expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(1),
    ])
    await page.evaluate(() => {
      const w = window as unknown as { __r12bBadMix?: boolean; __r12bObs?: MutationObserver }
      w.__r12bBadMix = false
      w.__r12bObs?.disconnect()
      w.__r12bObs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:9101"]')
          && document.querySelector('[data-inbox-key="support:719"]')
        ) {
          w.__r12bBadMix = true
        }
      })
      w.__r12bObs.observe(document.body, { childList: true, subtree: true })
    })

    stageB = 'hold_bg'
    const firstVisSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await firstVisSum
    await expect.poll(() => releaseBgB !== null).toBe(true)

    // Subsequent visibility event commits 21 after #101 read (tokenStale=true, store stays 21->21)
    const secondVisSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await secondVisSum

    const retryB500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseBgB!()
    await retryB500

    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:9102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:9101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:719"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(21)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:9102')

    const r12bBadMix = await page.evaluate(() => {
      const w = window as unknown as { __r12bBadMix?: boolean; __r12bObs?: MutationObserver }
      w.__r12bObs?.disconnect()
      return Boolean(w.__r12bBadMix)
    })
    expect(variantBFirstClickHadCursor, 'R12-01B: first request after failed retry must have NO cursor').toBe(false)
    expect(r12bBadMix, 'R12-01B: stale #101 must NEVER coexist with appended #19').toBe(false)
  } finally {
    releaseNavA?.()
    releaseBgA?.()
    releaseBgB?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R14: multi-page background page-1 decrease blocks stale manual append while page 2 is pending and recovers cleanly after page-2 500 or control order', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6214,
    email: 'pr5-r14@test.local',
    nickname: 'R13多页后台首页减量锁止测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6214, role: 'user', sid: 'sid-pr5-r14', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R14-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R14-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 85_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 10, 0, 0)
  const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, `R14项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R14已读101', baseTs + 120_000)
  const row102 = makeRow(102, 'R14新到102', baseTs + 180_000)
  const ds41Old = [row101, ...base40]
  const ds40AfterRead = [...base40]
  const ds41Fresh = [row102, ...base40]

  let stage: 'init' | 'bg_p1_40' | 'hold_bg_p2' | 'fresh' = 'init'
  let holdNav = false
  let releaseNav: (() => void) | null = null
  let releaseBgP2: (() => void) | null = null
  let observedCursorsAfterBgP1: Array<number | null> = []

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (holdNav) {
          holdNav = false
          await new Promise<void>((res) => {
            releaseNav = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }
        if (stage === 'bg_p1_40' && !cursor) {
          stage = 'hold_bg_p2'
          return route.fulfill({
            json: {
              ...sliceBackend(ds40AfterRead, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
            },
          })
        }
        if (stage === 'hold_bg_p2' && decoded?.id === 719) {
          await new Promise<void>((res) => {
            releaseBgP2 = res
          })
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '后台页2失败500' } } })
        }
        observedCursorsAfterBgP1.push(decoded?.id ?? null)
        return route.fulfill({
          json: {
            ...sliceBackend(ds41Fresh, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    const runScenario = async (clickBeforeFailure: boolean) => {
      stage = 'init'
      holdNav = false
      releaseNav = null
      releaseBgP2 = null
      observedCursorsAfterBgP1 = []

      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([
        initSum,
        expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
      ])

      // Load manual page 2 -> 40 rows ending at #738
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
      await expect(page.locator('[data-inbox-key="support:738"]')).toHaveCount(1)

      await page.evaluate(() => {
        const w = window as unknown as { __r13BadMix?: boolean; __r13Obs?: MutationObserver }
        w.__r13BadMix = false
        w.__r13Obs?.disconnect()
        w.__r13Obs = new MutationObserver(() => {
          if (
            document.querySelector('[data-inbox-key="support:101"]')
            && document.querySelector('[data-inbox-key="support:739"]')
          ) {
            w.__r13BadMix = true
          }
        })
        w.__r13Obs.observe(document.body, { childList: true, subtree: true })
      })

      // Trigger visibility refresh: navbar held, bg page 1 returns 40 (#101 gone), bg page 2 (#719) held
      stage = 'bg_p1_40'
      holdNav = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect.poll(() => releaseNav !== null && releaseBgP2 !== null).toBe(true)

      if (clickBeforeFailure) {
        // R13-01 exact: click Load More WHILE bg page 2 is still pending -> MUST NOT send #738 cursor!
        await page.getByTestId('support-inbox-load-more').click()
        await page.waitForTimeout(80)
        expect(observedCursorsAfterBgP1, 'R13-01: must NOT issue stale cursor #738 while bg page 2 is pending').toEqual([])
        await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(0)

        // Release navbar (40) then fail bg page 2 (500) -> coalesced top reconciliation runs automatically!
        const nav40 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        releaseNav!()
        await nav40
        const bgP2500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
        releaseBgP2!()
        await bgP2500
      } else {
        // Control: release navbar (40) and fail bg page 2 (500) BEFORE clicking Load More
        const nav40 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        releaseNav!()
        await nav40
        const bgP2500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
        releaseBgP2!()
        await bgP2500
        await page.getByTestId('support-inbox-load-more').click()
      }

      await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
      await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
      await expect(page.locator('[data-inbox-key]')).toHaveCount(41)
      await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')

      const badMix = await page.evaluate(() => {
        const w = window as unknown as { __r13BadMix?: boolean; __r13Obs?: MutationObserver }
        w.__r13Obs?.disconnect()
        return Boolean(w.__r13BadMix)
      })
      expect(observedCursorsAfterBgP1[0], `R13-01 (pending=${clickBeforeFailure}): reconciliation MUST start from top (null cursor)`).toBeNull()
      expect(badMix, `R13-01 (pending=${clickBeforeFailure}): stale #101 must NEVER coexist with #739`).toBe(false)
    }

    await runScenario(true)
    await runScenario(false)
  } finally {
    releaseNav?.()
    releaseBgP2?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R15: in-flight background peak 42 guards concurrent manual pagination (with or without navbar 41) and pre-clicked manual pagination preserves top reconciliation after background commits hasMore=false', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6215,
    email: 'pr5-r15@test.local',
    nickname: 'R14在途峰值与预点击补偿测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6215, role: 'user', sid: 'sid-pr5-r15', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R15-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R15-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 88_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 11, 0, 0)
  const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, `R15项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R15已读101', baseTs + 120_000)
  const row102 = makeRow(102, 'R15新到102', baseTs + 180_000)
  const ds41Old = [row101, ...base40]
  const ds42Both = [row102, row101, ...base40]
  const ds40AfterRead = [...base40]
  const ds41Fresh = [row102, ...base40]
  const ds46Calib = Array.from({ length: 46 }, (_, i) => makeRow(800 + i, `R15校准项 ${i}`, baseTs - i * 60_000))

  let mode: 'r1401_nav' | 'r1401_nonav' | 'r1402_late_manual' | 'calib_46' = 'r1401_nav'
  let stage: 'init' | 'bg_p1' | 'hold_bg_p2' | 'fresh' | 'hold_manual_p3' | 'hold_bg_p1' = 'init'
  let holdNav40 = false
  let releaseNav40: (() => void) | null = null
  let releaseBgP1Calib: (() => void) | null = null
  let releaseBgP2: (() => void) | null = null
  let releaseManualP3: (() => void) | null = null
  let r1401NavSawCursor738 = false

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (mode === 'r1402_late_manual' && holdNav40) {
          holdNav40 = false
          await new Promise<void>((res) => {
            releaseNav40 = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
          })
        }
        const total = mode === 'calib_46' ? 46 : 41
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (mode === 'calib_46') {
          if (stage === 'hold_bg_p1' && !cursor) {
            stage = 'fresh'
            await new Promise<void>((res) => {
              releaseBgP1Calib = res
            })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds46Calib, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
            },
          })
        }

        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }

        if (mode === 'r1401_nav' || mode === 'r1401_nonav') {
          if (stage === 'bg_p1' && !cursor) {
            stage = 'hold_bg_p2'
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Both, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          if (stage === 'hold_bg_p2' && decoded?.id === 717) {
            await new Promise<void>((res) => {
              releaseBgP2 = res
            })
            stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '峰值页2失败' } } })
          }
          if (mode === 'r1401_nav' && stage === 'hold_bg_p2' && decoded?.id === 738) {
            r1401NavSawCursor738 = true
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }

        // r1402_late_manual
        if (stage === 'hold_manual_p3' && decoded?.id === 738) {
          stage = 'bg_p1'
          await new Promise<void>((res) => {
            releaseManualP3 = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Fresh, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }
        if (stage === 'bg_p1' && !cursor) {
          stage = 'hold_bg_p2'
          return route.fulfill({
            json: {
              ...sliceBackend(ds40AfterRead, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
            },
          })
        }
        if (stage === 'hold_bg_p2' && decoded?.id === 719) {
          await new Promise<void>((res) => {
            releaseBgP2 = res
          })
          stage = 'fresh'
          return route.fulfill({
            json: {
              ...sliceBackend(ds40AfterRead, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds41Fresh, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R14-01 with 2nd navbar 41 & without 2nd navbar: ZERO #101 + #739 coexistence!
    for (const variant of ['r1401_nav', 'r1401_nonav'] as const) {
      mode = variant
      stage = 'init'
      releaseBgP2 = null
      r1401NavSawCursor738 = false
      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([
        initSum,
        expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
      ])
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
      await expect(page.locator('[data-inbox-key="support:738"]')).toHaveCount(1)

      await page.evaluate(() => {
        const w = window as unknown as { __r14BadMix?: boolean; __r14Obs?: MutationObserver }
        w.__r14BadMix = false
        w.__r14Obs?.disconnect()
        w.__r14Obs = new MutationObserver(() => {
          if (
            document.querySelector('[data-inbox-key="support:101"]')
            && document.querySelector('[data-inbox-key="support:739"]')
          ) {
            w.__r14BadMix = true
          }
        })
        w.__r14Obs.observe(document.body, { childList: true, subtree: true })
      })

      // Trigger bg refresh: bg page 1 returns 42, bg page 2 (#717) held
      stage = 'bg_p1'
      const vis1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await vis1
      await expect.poll(() => releaseBgP2 !== null).toBe(true)

      if (variant === 'r1401_nav') {
        const vis2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await vis2
      }

      // Click Load More while bg page 2 is held -> MUST NOT admit stale #101 + #739!
      await page.getByTestId('support-inbox-load-more').click()
      await page.waitForTimeout(80)
      await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(0)

      // Fail held bg page 2 -> coalesced top reconciliation delivers 41 rows headed by #102!
      const bgFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
      releaseBgP2!()
      await bgFail

      await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
      await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
      await expect(page.locator('[data-inbox-key]')).toHaveCount(41)
      await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')

      const badMix = await page.evaluate(() => {
        const w = window as unknown as { __r14BadMix?: boolean; __r14Obs?: MutationObserver }
        w.__r14Obs?.disconnect()
        return Boolean(w.__r14BadMix)
      })
      if (variant === 'r1401_nav') {
        expect(r1401NavSawCursor738, 'R14-01A: must NOT issue stale cursor #738 after navbar 41').toBe(false)
      }
      expect(badMix, `R14-01 (${variant}): stale #101 must NEVER coexist with #739`).toBe(false)
    }

    // 2) R14-02: pre-clicked manual page 3 resolves LAST after bg page 2 commits 40 rows (hasMore=false, summary=41) ->
    //    self-healing top reconciliation delivers 41 rows headed by #102 with ZERO #101 + #739 coexistence!
    mode = 'r1402_late_manual'
    stage = 'init'
    holdNav40 = false
    releaseNav40 = null
    releaseBgP2 = null
    releaseManualP3 = null
    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum2,
      expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
    ])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    await page.evaluate(() => {
      const w = window as unknown as { __r1402BadMix?: boolean; __r1402Obs?: MutationObserver }
      w.__r1402BadMix = false
      w.__r1402Obs?.disconnect()
      w.__r1402Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:101"]')
          && document.querySelector('[data-inbox-key="support:739"]')
        ) {
          w.__r1402BadMix = true
        }
      })
      w.__r1402Obs.observe(document.body, { childList: true, subtree: true })
    })

    // Hold pre-clicked manual page 3 (#738)
    stage = 'hold_manual_p3'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualP3 !== null).toBe(true)

    // Trigger visibility refresh: navbar 40 held, bg page 1 returns 40, bg page 2 (#719) held
    holdNav40 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseNav40 !== null && releaseBgP2 !== null).toBe(true)

    // Release navbar 40, then commit bg page 2 (200, summary 41, hasMore=false) BEFORE manual page 3!
    const nav40Done = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    releaseNav40!()
    await nav40Done
    releaseBgP2!()

    // Release held manual page 3 last -> MUST end with 41 rows headed by #102!
    await page.waitForTimeout(80)
    releaseManualP3!()

    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(41)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')

    const r1402BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1402BadMix?: boolean; __r1402Obs?: MutationObserver }
      w.__r1402Obs?.disconnect()
      return Boolean(w.__r1402BadMix)
    })
    expect(r1402BadMix, 'R14-02: stale #101 must NEVER coexist with #739').toBe(false)

    // 3) 46 -> 46 unchanged calibration: manual pagination commits 40 rows IMMEDIATELY while bg page 1
    //    is held, and subsequent reconciliation retains all 40 rows!
    mode = 'calib_46'
    stage = 'init'
    releaseBgP1Calib = null
    const initSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum3,
      expect(page.locator('[data-inbox-key]')).toHaveCount(20),
    ])

    stage = 'hold_bg_p1'
    const calibNav = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await calibNav
    await expect.poll(() => releaseBgP1Calib !== null).toBe(true)

    // Manual Load More commits 40 rows IMMEDIATELY while bg page 1 is still held!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40, { timeout: 5_000 })

    // Release bg page 1 -> subsequent reconciliation retains all 40 rows!
    releaseBgP1Calib!()
    await page.waitForTimeout(150)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
    await expect(page.getByTestId('support-all-unread')).toHaveText('46')
  } finally {
    releaseNav40?.()
    releaseBgP1Calib?.()
    releaseBgP2?.()
    releaseManualP3?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R16: cross-batch peak drop (42 -> 500 -> 41 -> rebound 42) blocks stale append across both navbar variants and post-commit Load More recovers unfetched top arrivals when hasMore=true', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6216,
    email: 'pr5-r16@test.local',
    nickname: 'R15跨批峰值下降与顶部到达补齐测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6216, role: 'user', sid: 'sid-pr5-r16', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R16-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R16-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 92_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 12, 0, 0)
  const base41 = Array.from({ length: 41 }, (_, i) => makeRow(700 + i, `R16项 ${i}`, baseTs - i * 60_000))
  const base40 = base41.slice(0, 40)
  const row101 = makeRow(101, 'R16已读101', baseTs + 120_000)
  const row102 = makeRow(102, 'R16新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R16反弹103', baseTs + 240_000)
  const ds41Old = [row101, ...base40]
  const ds42BatchA = [row102, row101, ...base40]
  const ds41BatchB = [row102, ...base40]
  const ds42Rebound = [row103, row102, ...base40]

  const ds42InitPost = [row101, ...base41]
  const ds41MidPost = [...base41]
  const ds42TopPost = [row102, ...base41]

  let mode: 'r1501_nav500' | 'r1501_nav42' | 'r1502_postclick' = 'r1501_nav500'
  let stage: 'init' | 'batch_a_p1' | 'batch_a_p2_500' | 'batch_b_p1' | 'batch_b_p2_hold' | 'fresh' | 'post_bg_p1' | 'post_bg_p2' = 'init'
  let holdBatchBNav = false
  let releaseBatchBNav: (() => void) | null = null
  let releaseBatchBP2: (() => void) | null = null
  let sawCursor738InR1501 = false
  let r1502FirstClickHadCursor: boolean | null = null

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        if (holdBatchBNav) {
          holdBatchBNav = false
          await new Promise<void>((res) => {
            releaseBatchBNav = res
          })
          if (mode === 'r1501_nav500') {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'nav500' } } })
          }
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
          })
        }
        const total = mode === 'r1502_postclick' ? (stage === 'post_bg_p1' ? 41 : 42) : 41
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (mode === 'r1501_nav500' || mode === 'r1501_nav42') {
          if (stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds41Old, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
              },
            })
          }
          if (stage === 'batch_a_p1' && !cursor) {
            stage = 'batch_a_p2_500'
            return route.fulfill({
              json: {
                ...sliceBackend(ds42BatchA, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          if (stage === 'batch_a_p2_500' && decoded?.id === 717) {
            stage = 'batch_b_p1'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'batchA p2 500' } } })
          }
          if (stage === 'batch_b_p1' && !cursor) {
            stage = 'batch_b_p2_hold'
            return route.fulfill({
              json: {
                ...sliceBackend(ds41BatchB, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
              },
            })
          }
          if (stage === 'batch_b_p2_hold' && decoded?.id === 718) {
            await new Promise<void>((res) => {
              releaseBatchBP2 = res
            })
            stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'batchB p2 500' } } })
          }
          if (stage === 'batch_b_p2_hold' && decoded?.id === 738) {
            sawCursor738InR1501 = true
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }

        // r1502_postclick
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42InitPost, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'post_bg_p1' && !cursor) {
          stage = 'post_bg_p2'
          return route.fulfill({
            json: {
              ...sliceBackend(ds41MidPost, null, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }
        if (stage === 'post_bg_p2' && decoded?.id === 719) {
          stage = 'fresh'
          return route.fulfill({
            json: {
              ...sliceBackend(ds41MidPost, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (r1502FirstClickHadCursor === null) {
          r1502FirstClickHadCursor = Boolean(cursor)
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds42TopPost, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R15-01: Batch A sees 42 -> p2 500 -> Batch B sees 41 -> #103 rebounds 42 (both nav500 & nav42) ->
    //    ZERO #738 cursor, ZERO #101 + #739 mix, final 42 rows headed by #103 with #102 present!
    for (const variant of ['r1501_nav500', 'r1501_nav42'] as const) {
      mode = variant
      stage = 'init'
      holdBatchBNav = false
      releaseBatchBNav = null
      releaseBatchBP2 = null
      sawCursor738InR1501 = false

      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([
        initSum,
        expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
      ])
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
      await expect(page.locator('[data-inbox-key="support:738"]')).toHaveCount(1)

      await page.evaluate(() => {
        const w = window as unknown as { __r1501BadMix?: boolean; __r1501Obs?: MutationObserver }
        w.__r1501BadMix = false
        w.__r1501Obs?.disconnect()
        w.__r1501Obs = new MutationObserver(() => {
          if (
            document.querySelector('[data-inbox-key="support:101"]')
            && document.querySelector('[data-inbox-key="support:739"]')
          ) {
            w.__r1501BadMix = true
          }
        })
        w.__r1501Obs.observe(document.body, { childList: true, subtree: true })
      })

      // Batch A: page 1 returns 42, page 2 fails 500
      stage = 'batch_a_p1'
      const batchAFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
      const batchANav = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await Promise.all([batchAFail, batchANav])

      // Batch B: page 1 returns 41 (cross-batch drop 42 -> 41!), page 2 (#718) held, nav held
      holdBatchBNav = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect.poll(() => releaseBatchBNav !== null && releaseBatchBP2 !== null).toBe(true)

      const navBSettled = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      releaseBatchBNav!()
      await navBSettled

      // Click Load More while Batch B page 2 is held -> MUST NOT send stale #738 cursor!
      await page.getByTestId('support-inbox-load-more').click()
      await page.waitForTimeout(80)
      expect(sawCursor738InR1501, `R15-01 (${variant}): must NOT send stale cursor #738`).toBe(false)
      await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(0)

      // Release Batch B page 2 (500) -> coalesced top reconciliation renders 42 rows headed by #103!
      const batchBFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
      releaseBatchBP2!()
      await batchBFail

      await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1)
      await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
      await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
      await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
      await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:103')

      const badMix = await page.evaluate(() => {
        const w = window as unknown as { __r1501BadMix?: boolean; __r1501Obs?: MutationObserver }
        w.__r1501Obs?.disconnect()
        return Boolean(w.__r1501BadMix)
      })
      expect(badMix, `R15-01 (${variant}): stale #101 must NEVER coexist with #739`).toBe(false)
    }

    // 2) R15-02: bg commits 40 rows (#700..#739, hasMore=true, snapshotHasUnfetchedTopArrival=true),
    //    then user clicks Load More -> starts from top (zero cursor!), renders 42 rows headed by #102 ending at #740!
    mode = 'r1502_postclick'
    stage = 'init'
    r1502FirstClickHadCursor = null
    const initSumPost = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSumPost,
      expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
    ])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'post_bg_p1'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
    await expect(page.getByTestId('support-inbox-load-more')).toBeVisible()

    // Click Load More AFTER bg commits -> MUST reconcile from top (no cursor!) and surface #102 + #740!
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:740"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')
    await expect(page.locator('[data-inbox-key]').last()).toHaveAttribute('data-inbox-key', 'support:740')
    expect(r1502FirstClickHadCursor, 'R15-02: post-commit Load More must top-reconcile with NO cursor').toBe(false)
  } finally {
    releaseBatchBNav?.()
    releaseBatchBP2?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R17: cross-epoch manual response with higher unread count (R16-01 42->41 & R16-02 43>42 with bg loadedPages=3 hasMore=false) top-reconciles cleanly', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6217,
    email: 'pr5-r17@test.local',
    nickname: 'R16跨代手动响应顶部到达对账测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6217, role: 'user', sid: 'sid-pr5-r17', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R17-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R17-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 95_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 13, 0, 0)
  const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, `R17项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R17已读101', baseTs + 120_000)
  const row102 = makeRow(102, 'R17新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R17再新到103', baseTs + 240_000)
  const ds41Old = [row101, ...base40]
  const ds42Both = [row102, row101, ...base40]
  const ds41AfterRead = [row102, ...base40]
  const ds43All = [row103, row102, row101, ...base40]

  let mode: 'r1601' | 'r1602' = 'r1601'
  let stage: 'init' | 'bg_p1' | 'bg_hold' | 'fresh' = 'init'
  let releaseBgHold: (() => void) | null = null
  let releaseManualHold: (() => void) | null = null
  let r1601PostManualCursors: Array<number | null> = []

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        const total = mode === 'r1602' && stage !== 'init' ? 42 : 41
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }

        if (mode === 'r1601') {
          if (stage === 'bg_p1' && !cursor) {
            stage = 'bg_hold'
            return route.fulfill({
              json: {
                ...sliceBackend(ds41Old, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
              },
            })
          }
          if (stage === 'bg_hold' && decoded?.id === 718) {
            await new Promise<void>((res) => {
              releaseBgHold = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds41Old, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
              },
            })
          }
          if (stage === 'bg_hold' && decoded?.id === 738) {
            await new Promise<void>((res) => {
              releaseManualHold = res
            })
            stage = 'fresh'
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Both, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          r1601PostManualCursors.push(decoded?.id ?? null)
          return route.fulfill({
            json: {
              ...sliceBackend(ds41AfterRead, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }

        // r1602
        if (stage === 'bg_p1') {
          if (decoded?.id === 737) {
            stage = 'bg_hold'
            await new Promise<void>((res) => {
              releaseBgHold = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Both, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Both, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'bg_hold' && decoded?.id === 738) {
          await new Promise<void>((res) => {
            releaseManualHold = res
          })
          stage = 'fresh'
          return route.fulfill({
            json: {
              ...sliceBackend(ds43All, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds43All, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R16-01: bg commits 41 first -> held manual resolves with 42 (> 41) -> #101 read (41) ->
    //    reconciles from top (null cursor!) -> 41 rows headed by #102, ZERO #101 + #739 coexistence!
    mode = 'r1601'
    stage = 'init'
    releaseBgHold = null
    releaseManualHold = null
    r1601PostManualCursors = []
    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum1,
      expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
    ])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    await page.evaluate(() => {
      const w = window as unknown as { __r1601BadMix?: boolean; __r1601Obs?: MutationObserver }
      w.__r1601BadMix = false
      w.__r1601Obs?.disconnect()
      w.__r1601Obs = new MutationObserver(() => {
        if (
          document.querySelector('[data-inbox-key="support:101"]')
          && document.querySelector('[data-inbox-key="support:739"]')
        ) {
          w.__r1601BadMix = true
        }
      })
      w.__r1601Obs.observe(document.body, { childList: true, subtree: true })
    })

    stage = 'bg_p1'
    const nav1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await nav1
    await expect.poll(() => releaseBgHold !== null).toBe(true)

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    // Release bg p2 (41) first and wait for bg commit, then release manual (42)
    releaseBgHold!()
    await page.waitForTimeout(80)
    releaseManualHold!()

    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:739"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(41)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')

    const r1601BadMix = await page.evaluate(() => {
      const w = window as unknown as { __r1601BadMix?: boolean; __r1601Obs?: MutationObserver }
      w.__r1601Obs?.disconnect()
      return Boolean(w.__r1601BadMix)
    })
    expect(r1601PostManualCursors[0], 'R16-01: post-manual reconciliation must start from top (null cursor)').toBeNull()
    expect(r1601BadMix, 'R16-01: stale #101 must NEVER coexist with #739').toBe(false)

    // 2) R16-02: bg fetches 3 pages (42 rows, loadedPages=3, hasMore=false) and commits first ->
    //    held manual resolves with 43 (> 42) -> top-reconciles to 43 rows headed by #103 with badge 43!
    mode = 'r1602'
    stage = 'init'
    releaseBgHold = null
    releaseManualHold = null
    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([
      initSum2,
      expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
    ])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'bg_p1'
    const nav2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await nav2
    await expect.poll(() => releaseBgHold !== null).toBe(true)

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    // Commit bg p3 (42 rows, loadedPages=3, hasMore=false) first, then release manual (43)
    releaseBgHold!()
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    releaseManualHold!()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:103')
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
  } finally {
    releaseBgHold?.()
    releaseManualHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R18: external unread peak committed during background refresh preserves unfetched top arrival across all 4 variants (43>42 hasMore=false & 42>41 hasMore=true, with and without trailing 500)', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6218,
    email: 'pr5-r18@test.local',
    nickname: 'R17外部峰值顶部到达保护测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6218, role: 'user', sid: 'sid-pr5-r18', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R18-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R18-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 98_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 14, 0, 0)
  const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, `R18项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R18首条101', baseTs + 120_000)
  const row102 = makeRow(102, 'R18新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R18再新到103', baseTs + 240_000)
  const ds41Old = [row101, ...base40]
  const ds42Both = [row102, row101, ...base40]
  const ds43All = [row103, row102, row101, ...base40]

  type Variant = 'v1_43_indep' | 'v2_43_trailing500' | 'v3_42_indep' | 'v4_42_trailing500'
  let variant: Variant = 'v1_43_indep'
  let stage: 'init' | 'bg_run' | 'bg_hold' | 'trailing_500' | 'fresh' = 'init'
  let summaryTotal = 41
  let summaryCalls = 0
  let releaseSummary1Hold: (() => void) | null = null
  let releaseBgHold: (() => void) | null = null
  let releaseManualHold: (() => void) | null = null
  let postBgInboxCalls: Array<number | null> = []
  let postManualFirstCursor: number | null | undefined = undefined

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        summaryCalls += 1
        // R18-03: In independent variants (v1_43_indep & v3_42_indep), hold the initial mount
        // summary request so the first `all.visible` queues `appStore`'s own trailing
        // `refreshSupportUnread()`. Releasing summary #1 later dispatches a strictly independent
        // summary #2 (`seq > bg & manual tokens`) with ZERO second `all.visible` event!
        const isIndepVariant = variant === 'v1_43_indep' || variant === 'v3_42_indep'
        if (isIndepVariant && summaryCalls === 1) {
          await new Promise<void>((res) => {
            releaseSummary1Hold = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: summaryTotal, platformTicketUnread: 0, totalUnread: summaryTotal },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds41Old, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
            },
          })
        }

        const is43Scenario = variant === 'v1_43_indep' || variant === 'v2_43_trailing500'
        const bgDataset = is43Scenario ? ds42Both : ds41Old
        const bgTotal = is43Scenario ? 42 : 41
        const bgHoldCursorId = is43Scenario ? 737 : 718
        const freshDataset = is43Scenario ? ds43All : ds42Both
        const freshTotal = is43Scenario ? 43 : 42

        if (stage === 'bg_run') {
          if (decoded?.id === bgHoldCursorId) {
            stage = 'bg_hold'
            await new Promise<void>((res) => {
              releaseBgHold = res
            })
            if (variant === 'v2_43_trailing500' || variant === 'v4_42_trailing500') {
              stage = 'trailing_500'
            } else {
              stage = 'fresh'
            }
            return route.fulfill({
              json: {
                ...sliceBackend(bgDataset, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: bgTotal, platformTicketUnread: 0, totalUnread: bgTotal },
              },
            })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(bgDataset, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: bgTotal, platformTicketUnread: 0, totalUnread: bgTotal },
            },
          })
        }

        if ((stage === 'bg_hold' || stage === 'trailing_500') && decoded?.id === 738 && releaseManualHold === null) {
          await new Promise<void>((res) => {
            releaseManualHold = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(freshDataset, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: freshTotal, platformTicketUnread: 0, totalUnread: freshTotal },
            },
          })
        }

        if (stage === 'trailing_500' && !cursor) {
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '尾随刷新500' } } })
        }

        postBgInboxCalls.push(decoded?.id ?? null)
        if (postManualFirstCursor === undefined) {
          postManualFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(freshDataset, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: freshTotal, platformTicketUnread: 0, totalUnread: freshTotal },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    for (const v of ['v1_43_indep', 'v2_43_trailing500', 'v3_42_indep', 'v4_42_trailing500'] as const) {
      variant = v
      stage = 'init'
      summaryTotal = 41
      summaryCalls = 0
      releaseSummary1Hold = null
      releaseBgHold = null
      releaseManualHold = null
      postBgInboxCalls = []
      postManualFirstCursor = undefined

      const is43Scenario = v === 'v1_43_indep' || v === 'v2_43_trailing500'
      const isIndepVariant = v === 'v1_43_indep' || v === 'v3_42_indep'
      const needsTrailing500 = v === 'v2_43_trailing500' || v === 'v4_42_trailing500'
      const expectedTotal = is43Scenario ? 43 : 42
      const expectedHeadKey = is43Scenario ? 'support:103' : 'support:102'

      if (isIndepVariant) {
        await page.goto('/support?unreadOnly=true')
        await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)
        await expect.poll(() => releaseSummary1Hold !== null).toBe(true)
      } else {
        const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.goto('/support?unreadOnly=true')
        await Promise.all([
          initSum,
          expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
        ])
      }
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

      // Start bg refresh (holds last page); in indep variants this ALSO queues appStore's trailing summary!
      stage = 'bg_run'
      summaryTotal = is43Scenario ? 42 : 41
      if (isIndepVariant) {
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
      } else {
        const navStart = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await navStart
      }
      await expect.poll(() => releaseBgHold !== null).toBe(true)

      // Click Load More (holds manual #738)
      await page.getByTestId('support-inbox-load-more').click()
      await expect.poll(() => releaseManualHold !== null).toBe(true)

      // Commit external higher unread summary BEFORE bg commits:
      // - Indep variants: release held summary #1 -> triggers independent summary #2 with ZERO `all.visible`!
      // - Trailing-500 variants: dispatch `all.visible` (its trailing inbox refresh returns 500).
      summaryTotal = expectedTotal
      if (isIndepVariant) {
        const indepSum2 = page.waitForResponse(
          (res) => res.url().includes('/api/support/unread-summary') && summaryCalls >= 2,
        )
        releaseSummary1Hold!()
        await indepSum2
      } else {
        const extBadge = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await extBadge
      }
      await expect(page.getByTestId('support-all-unread')).toHaveText(String(expectedTotal))

      // Release bg hold and verify intermediate state BEFORE releasing manual:
      if (needsTrailing500) {
        const trailing500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
        releaseBgHold!()
        await trailing500
        await expect(page.locator('[data-inbox-key]')).toHaveCount(is43Scenario ? 42 : 40)
        await expect(page.locator(`[data-inbox-key="${expectedHeadKey}"]`)).toHaveCount(0)
        postManualFirstCursor = undefined
      } else if (v === 'v3_42_indep') {
        // hasMore=true + strictly independent refreshSupportUnread -> ZERO trailing refresh fires on bg commit!
        releaseBgHold!()
        await page.waitForTimeout(100)
        await expect(page.locator('[data-inbox-key]')).toHaveCount(40)
        await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(0)
        expect(postBgInboxCalls, 'R18-03 v3_42_indep: zero trailing inbox requests before manual resolves').toEqual([])
        postManualFirstCursor = undefined
      } else {
        // v1_43_indep: hasMore=false + strictly independent refreshSupportUnread -> bg commit ITSELF
        // detects `hasUnfetchedTopArrival` and reconciles from top (null cursor) with ZERO `all.visible`!
        releaseBgHold!()
        await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
        expect(postBgInboxCalls[0], 'R18-03 v1_43_indep: bg commit itself triggers top reconciliation').toBeNull()
      }

      // Release manual -> MUST converge to full expectedTotal headed by expectedHeadKey from top!
      releaseManualHold!()
      await expect(page.locator(`[data-inbox-key="${expectedHeadKey}"]`)).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(expectedTotal)
      await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', expectedHeadKey)
      await expect(page.getByTestId('support-all-unread')).toHaveText(String(expectedTotal))
      expect(postManualFirstCursor, `R17-01 (${v}): reconciliation MUST start from top (null cursor)`).toBeNull()
    }
  } finally {
    releaseSummary1Hold?.()
    releaseBgHold?.()
    releaseManualHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R19: post-commit unread rebound (43 -> 42 -> 43) reconciles cleanly and reversed response order keeps explicit retry button after coalesced 500', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6219,
    email: 'pr5-r19@test.local',
    nickname: 'R18反弹与重试按钮测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6219, role: 'user', sid: 'sid-pr5-r19', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R19-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R19-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 99_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 15, 0, 0)
  const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R19项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R19首条101', baseTs + 120_000)
  const row102 = makeRow(102, 'R19新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R19再新到103', baseTs + 240_000)
  const ds43Initial = [row101, ...base42]
  const ds41Old = [row101, ...base42.slice(0, 40)]
  const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
  const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

  type Scenario = 'r1801_indep' | 'r1801_trailing500' | 'r1802_reverse_retry'
  let scenario: Scenario = 'r1801_indep'
  let stage: 'init' | 'hold_manual' | 'bg42' | 'bg_hold' | 'trailing_500' | 'fresh' = 'init'
  let summaryTotal = 43
  let summaryCalls = 0
  let releaseSummary1Hold: (() => void) | null = null
  let releaseBgHold: (() => void) | null = null
  let releaseManualHold: (() => void) | null = null
  let postTriggerFirstCursor: number | null | undefined = undefined

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        summaryCalls += 1
        if ((scenario === 'r1801_indep' || scenario === 'r1802_reverse_retry') && summaryCalls === 1) {
          await new Promise<void>((res) => {
            releaseSummary1Hold = res
          })
          const initSum = scenario === 'r1802_reverse_retry' ? 41 : 43
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: initSum, platformTicketUnread: 0, totalUnread: initSum },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: summaryTotal, platformTicketUnread: 0, totalUnread: summaryTotal },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (stage === 'init') {
          const ds = scenario === 'r1802_reverse_retry' ? ds41Old : ds43Initial
          return route.fulfill({
            json: {
              ...sliceBackend(ds, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: ds.length, platformTicketUnread: 0, totalUnread: ds.length },
            },
          })
        }

        if (scenario !== 'r1802_reverse_retry') {
          if (decoded?.id === 738 && releaseManualHold === null) {
            await new Promise<void>((res) => {
              releaseManualHold = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds43Initial, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
              },
            })
          }
          if (stage === 'bg42') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Mid, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          if (stage === 'trailing_500' && !cursor) {
            stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '反弹尾随500' } } })
          }
          if (postTriggerFirstCursor === undefined) {
            postTriggerFirstCursor = decoded?.id ?? null
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }

        // scenario === 'r1802_reverse_retry'
        if (stage === 'bg42') {
          if (decoded?.id === 737) {
            stage = 'bg_hold'
            await new Promise<void>((res) => {
              releaseBgHold = res
            })
            stage = 'trailing_500'
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Mid, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'bg_hold' && decoded?.id === 738 && releaseManualHold === null) {
          await new Promise<void>((res) => {
            releaseManualHold = res
          })
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'trailing_500' && !cursor) {
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '尾随刷新500' } } })
        }
        if (postTriggerFirstCursor === undefined) {
          postTriggerFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds43Rebound, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R18-01 (independent refreshSupportUnread AND all.visible + trailing 500)
    for (const s of ['r1801_indep', 'r1801_trailing500'] as const) {
      scenario = s
      stage = 'init'
      summaryTotal = 43
      summaryCalls = 0
      releaseSummary1Hold = null
      releaseBgHold = null
      releaseManualHold = null
      postTriggerFirstCursor = undefined

      if (s === 'r1801_indep') {
        await page.goto('/support?unreadOnly=true')
        await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)
        await expect.poll(() => releaseSummary1Hold !== null).toBe(true)
      } else {
        const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.goto('/support?unreadOnly=true')
        await Promise.all([
          initSum,
          expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1),
        ])
      }
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

      // Hold old manual page 3 (#738, returning 43)
      stage = 'hold_manual'
      await page.getByTestId('support-inbox-load-more').click()
      await expect.poll(() => releaseManualHold !== null).toBe(true)

      // Bg commits 42 across 3 pages (hasMore=false)
      stage = 'bg42'
      summaryTotal = 42
      if (s === 'r1801_indep') {
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
      } else {
        const bgSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await bgSum
      }
      await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
      await expect(page.getByTestId('support-inbox-load-more')).toHaveCount(0)

      // Post-commit #103 arrives -> external summary commits 43:
      // - r1801_indep: independent summary commit on exhausted snapshot (`hasMore=false`) reconciles immediately!
      // - r1801_trailing500: trailing inbox 500 leaves 42 rows until manual response resolves!
      summaryTotal = 43
      if (s === 'r1801_indep') {
        stage = 'fresh'
        postTriggerFirstCursor = undefined
        const indepSum2 = page.waitForResponse(
          (res) => res.url().includes('/api/support/unread-summary') && summaryCalls >= 2,
        )
        releaseSummary1Hold!()
        await indepSum2
        await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
        await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
      } else {
        stage = 'trailing_500'
        const trailing500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await trailing500
        await expect(page.getByTestId('support-all-unread')).toHaveText('43')
        await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(0)
        await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
        postTriggerFirstCursor = undefined
      }

      // Release old manual (43) -> MUST converge to 43 rows headed by #103 from top!
      releaseManualHold!()
      await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
      await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:103')
      await expect(page.getByTestId('support-all-unread')).toHaveText('43')
      expect(postTriggerFirstCursor, `R18-01 (${s}): must reconcile from top (null cursor)`).toBeNull()
    }

    // 2) R18-02: Reversed response order (manual resolves BEFORE bg commits 42 hasMore=false) ->
    //    coalesced trailing refresh returns 500 -> explicit retry button recovers all 43 rows headed by #103!
    scenario = 'r1802_reverse_retry'
    stage = 'init'
    summaryTotal = 41
    summaryCalls = 0
    releaseSummary1Hold = null
    releaseBgHold = null
    releaseManualHold = null
    postTriggerFirstCursor = undefined

    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)
    await expect.poll(() => releaseSummary1Hold !== null).toBe(true)
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'bg42'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseBgHold !== null).toBe(true)

    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    summaryTotal = 43
    const indepSum2 = page.waitForResponse(
      (res) => res.url().includes('/api/support/unread-summary') && summaryCalls >= 2,
    )
    releaseSummary1Hold!()
    await indepSum2
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')

    // Reverse order: release manual FIRST so its reconciliation coalesces into in-flight bg
    releaseManualHold!()
    await page.waitForTimeout(80)

    // Release bg p3 -> commits 42 (hasMore=false), then coalesced trailing refresh fails 500!
    const trailing500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseBgHold!()
    await trailing500

    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:102')
    await expect(page.getByRole('alert')).toContainText('尾随刷新500')
    await expect(page.getByTestId('support-inbox-load-more')).toHaveCount(0)
    const retryBtn = page.getByTestId('support-inbox-retry-reconcile')
    await expect(retryBtn).toBeVisible()

    // Click explicit retry button -> recovers all 43 rows headed by #103 and clears error/button!
    postTriggerFirstCursor = undefined
    await retryBtn.click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:103')
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postTriggerFirstCursor, 'R18-02: retry button must reconcile from top (null cursor)').toBeNull()
  } finally {
    releaseSummary1Hold?.()
    releaseBgHold?.()
    releaseManualHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R20: late independent summary after stale manual, direct manual 500, empty-list retry, and chained top-reconciliation 500 all recover cleanly', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6220,
    email: 'pr5-r20@test.local',
    nickname: 'R19全场景闭环测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6220, role: 'user', sid: 'sid-pr5-r20', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R20-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R20-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 100_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 16, 0, 0)
  const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R20项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R20首条101', baseTs + 120_000)
  const row102 = makeRow(102, 'R20新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R20再新到103', baseTs + 240_000)
  const ds43Initial = [row101, ...base42]
  const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
  const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]
  const ds21 = [row101, ...base42.slice(0, 20)]
  const ds22 = [row102, row101, ...base42.slice(0, 20)]
  const ds23 = [row103, row102, row101, ...base42.slice(0, 20)]

  type Scenario = 'r1901_late_summary' | 'r1902_direct_500' | 'r1903_empty_retry' | 'r1904_chained_500'
  let scenario: Scenario = 'r1901_late_summary'
  let stage = 'init'
  let summaryTotal = 43
  let summaryCalls = 0
  let releaseSummary1Hold: (() => void) | null = null
  let releaseSummary2Hold: (() => void) | null = null
  let releaseManualHold: (() => void) | null = null
  let releaseBgFailHold: (() => void) | null = null
  let postTriggerFirstCursor: number | null | undefined = undefined

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        summaryCalls += 1
        if (scenario === 'r1901_late_summary' && summaryCalls === 1) {
          await new Promise<void>((res) => {
            releaseSummary1Hold = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          })
        }
        if (scenario === 'r1901_late_summary' && summaryCalls === 2) {
          await new Promise<void>((res) => {
            releaseSummary2Hold = res
          })
          return route.fulfill({
            json: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          })
        }
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: summaryTotal, platformTicketUnread: 0, totalUnread: summaryTotal },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (scenario === 'r1901_late_summary' || scenario === 'r1902_direct_500') {
          if (stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds43Initial, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
              },
            })
          }
          if (decoded?.id === 738 && releaseManualHold === null) {
            await new Promise<void>((res) => {
              releaseManualHold = res
            })
            if (scenario === 'r1902_direct_500') {
              return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '手动分页直接500' } } })
            }
            return route.fulfill({
              json: {
                ...sliceBackend(ds43Initial, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
              },
            })
          }
          if (stage === 'bg42') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Mid, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          if (stage === 'trailing_500' && !cursor) {
            await new Promise<void>((res) => {
              releaseBgFailHold = res
            })
            stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '后台500' } } })
          }
          if (postTriggerFirstCursor === undefined) {
            postTriggerFirstCursor = decoded?.id ?? null
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }

        if (scenario === 'r1903_empty_retry') {
          if (stage === 'init') {
            return route.fulfill({
              json: {
                ...sliceBackend(ds21, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (decoded?.id === 718 && releaseManualHold === null) {
            await new Promise<void>((res) => {
              releaseManualHold = res
            })
            return route.fulfill({
              json: {
                ...sliceBackend(ds21, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
              },
            })
          }
          if (stage === 'bg0') {
            return route.fulfill({
              json: {
                items: [],
                hasMore: false,
                nextCursor: null,
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
              },
            })
          }
          if (stage === 'fail_once' && !cursor) {
            await new Promise<void>((res) => {
              releaseBgFailHold = res
            })
            stage = 'fail_reconcile'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '空态尾随500' } } })
          }
          if (stage === 'fail_reconcile' && !cursor) {
            stage = 'fresh'
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '空态对账失败500' } } })
          }
          if (postTriggerFirstCursor === undefined) {
            postTriggerFirstCursor = decoded?.id ?? null
          }
          return route.fulfill({
            json: {
              items: [row103],
              hasMore: false,
              nextCursor: null,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
            },
          })
        }

        // scenario === 'r1904_chained_500'
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds21, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
            },
          })
        }
        if (stage === 'manual22' && decoded?.id === 718) {
          stage = 'reconcile1'
          return route.fulfill({
            json: {
              ...sliceBackend(ds22, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
            },
          })
        }
        if (stage === 'reconcile1') {
          const paged = sliceBackend(ds22, cursor, limit)
          const total = cursor ? 23 : 22
          if (cursor) {
            stage = 'chained_500'
          }
          return route.fulfill({
            json: {
              ...paged,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total },
            },
          })
        }
        if (stage === 'chained_500' && !cursor) {
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '链式对账500' } } })
        }
        if (postTriggerFirstCursor === undefined) {
          postTriggerFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds23, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 23, platformTicketUnread: 0, totalUnread: 23 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R19-01: Old manual page 3 resolves FIRST while independent summary #2 is held ->
    //    releasing summary #2 (43) reconciles automatically to 43 rows headed by #103!
    scenario = 'r1901_late_summary'
    stage = 'init'
    summaryTotal = 43
    summaryCalls = 0
    releaseSummary1Hold = null
    releaseSummary2Hold = null
    releaseManualHold = null
    postTriggerFirstCursor = undefined

    await page.goto('/support?unreadOnly=true')
    await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)
    await expect.poll(() => releaseSummary1Hold !== null).toBe(true)
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    // Dispatch independent summary #2 and hold it
    releaseSummary1Hold!()
    await expect.poll(() => releaseSummary2Hold !== null).toBe(true)

    // Release old manual FIRST (43) -> explicitly await HTTP response completion & render settle (R20-03)!
    stage = 'fresh'
    const manualResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
    )
    releaseManualHold!()
    const manualRes = await manualResPromise
    await manualRes.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(0)

    // Release independent summary #2 (43) -> MUST reconcile from top to 43 rows headed by #103!
    postTriggerFirstCursor = undefined
    releaseSummary2Hold!()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.locator('[data-inbox-key]').first()).toHaveAttribute('data-inbox-key', 'support:103')
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    expect(postTriggerFirstCursor, 'R19-01: late summary reconciliation must start from top').toBeNull()

    // 2) R19-02: Direct manual pagination HTTP 500 when cursor is exhausted -> retry button recovers 43 rows!
    scenario = 'r1902_direct_500'
    stage = 'init'
    summaryTotal = 43
    summaryCalls = 0
    releaseManualHold = null
    postTriggerFirstCursor = undefined

    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum2, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum2
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    stage = 'trailing_500'
    summaryTotal = 43
    releaseBgFailHold = null
    const trailingSum43 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await trailingSum43
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect.poll(() => releaseBgFailHold !== null).toBe(true)
    const bgFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseBgFailHold!()
    const bgFailRes = await bgFail
    await bgFailRes.finished()

    const manual500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseManualHold!()
    await manual500

    await expect(page.getByRole('alert')).toContainText('手动分页直接500')
    await expect(page.getByTestId('support-inbox-load-more')).toHaveCount(0)
    const retryBtn2 = page.getByTestId('support-inbox-retry-reconcile')
    await expect(retryBtn2).toBeVisible()

    postTriggerFirstCursor = undefined
    await retryBtn2.click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postTriggerFirstCursor, 'R19-02: retry button must start from top').toBeNull()

    // 3) R19-03: Empty-list branch renders error + retry button and recovers row #103 on click!
    scenario = 'r1903_empty_retry'
    stage = 'init'
    summaryTotal = 21
    releaseManualHold = null
    postTriggerFirstCursor = undefined

    const initSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum3, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg0'
    summaryTotal = 0
    const bgSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum3
    await expect(page.getByText('未找到匹配的会话')).toBeVisible()

    stage = 'fail_once'
    summaryTotal = 1
    releaseBgFailHold = null
    const emptySum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await emptySum1
    await expect(page.getByTestId('support-all-unread')).toHaveText('1')
    await expect.poll(() => releaseBgFailHold !== null).toBe(true)
    const emptyBgFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseBgFailHold!()
    const emptyBgFailRes = await emptyBgFail
    await emptyBgFailRes.finished()

    const emptyReconcileFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseManualHold!()
    await emptyReconcileFail

    await expect(page.getByText('未找到匹配的会话')).toBeVisible()
    await expect(page.getByRole('alert')).toContainText('空态对账失败500')
    const retryBtn3 = page.getByTestId('support-inbox-retry-reconcile')
    await expect(retryBtn3).toBeVisible()

    postTriggerFirstCursor = undefined
    await retryBtn3.click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postTriggerFirstCursor, 'R19-03: empty-list retry must start from top').toBeNull()

    // 4) R19-04: Chained user-triggered top reconciliation inherits error-retry ownership and recovers 23 rows!
    scenario = 'r1904_chained_500'
    stage = 'init'
    summaryTotal = 21
    postTriggerFirstCursor = undefined

    const initSum4 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum4, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])

    stage = 'manual22'
    const chained500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.getByTestId('support-inbox-load-more').click()
    await chained500

    await expect(page.locator('[data-inbox-key]')).toHaveCount(22)
    await expect(page.getByTestId('support-all-unread')).toHaveText('23')
    await expect(page.getByRole('alert')).toContainText('链式对账500')
    const retryBtn4 = page.getByTestId('support-inbox-retry-reconcile')
    await expect(retryBtn4).toBeVisible()

    postTriggerFirstCursor = undefined
    await retryBtn4.click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(23)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postTriggerFirstCursor, 'R19-04: chained retry must start from top').toBeNull()
  } finally {
    releaseSummary1Hold?.()
    releaseSummary2Hold?.()
    releaseManualHold?.()
    releaseBgFailHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R21: concurrent all.visible 500 preserves retry ownership for unresolved manual intent and obsolete manual 500 after clean recovery suppresses stale error', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6221,
    email: 'pr5-r21@test.local',
    nickname: 'R20并发失败与过期500测试买家',
    role: 'user',
    status: 'active',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6221, role: 'user', sid: 'sid-pr5-r21', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R21-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R21-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 101_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  const baseTs = Date.UTC(2026, 11, 24, 17, 0, 0)
  const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R21项 ${i}`, baseTs - i * 60_000))
  const row101 = makeRow(101, 'R21首条101', baseTs + 120_000)
  const row102 = makeRow(102, 'R21新到102', baseTs + 180_000)
  const row103 = makeRow(103, 'R21再新到103', baseTs + 240_000)
  const ds43Initial = [row101, ...base42]
  const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
  const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

  let scenario: 'r2001_concurrent_500' | 'r2002_obsolete_500' = 'r2001_concurrent_500'
  let stage = 'init'
  let summaryTotal = 43
  let releaseManualHold: (() => void) | null = null
  let releaseConcurrentBg500: (() => void) | null = null
  let postRetryFirstCursor: number | null | undefined = undefined

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({
          json: { preSalesUnread: 0, afterSalesUnread: summaryTotal, platformTicketUnread: 0, totalUnread: summaryTotal },
        })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') ?? '20')
        const decoded = decodeBackendCursor(cursor)

        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (decoded?.id === 738 && releaseManualHold === null) {
          await new Promise<void>((res) => {
            releaseManualHold = res
          })
          if (scenario === 'r2002_obsolete_500') {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '过期手动500' } } })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'bg42') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'concurrent_500' && !cursor) {
          stage = 'fresh'
          await new Promise<void>((res) => {
            releaseConcurrentBg500 = res
          })
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '并发后台500' } } })
        }
        if (postRetryFirstCursor === undefined) {
          postRetryFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds43Rebound, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R20-01: Stale manual settles on exhausted 42-row snapshot -> all.visible commits summary 43
    //    while concurrent bg inbox is held -> bg fails 500 -> explicit retry button recovers 43 rows!
    scenario = 'r2001_concurrent_500'
    stage = 'init'
    summaryTotal = 43
    releaseManualHold = null
    releaseConcurrentBg500 = null
    postRetryFirstCursor = undefined

    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum1, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum1
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    // Release stale manual response strictly BEFORE all.visible!
    const manualResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
    )
    releaseManualHold!()
    const manualRes = await manualResPromise
    await manualRes.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )

    // Dispatch all.visible: summary commits 43 while concurrent bg inbox is held!
    stage = 'concurrent_500'
    summaryTotal = 43
    const sum43 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum43
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect.poll(() => releaseConcurrentBg500 !== null).toBe(true)

    // Release concurrent bg inbox as HTTP 500 -> MUST show error & retry button!
    const bg500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseConcurrentBg500!()
    await bg500

    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.getByRole('alert')).toContainText('并发后台500')
    const retryBtn = page.getByTestId('support-inbox-retry-reconcile')
    await expect(retryBtn).toBeVisible()

    postRetryFirstCursor = undefined
    await retryBtn.click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(postRetryFirstCursor, 'R20-01: retry button must start from top').toBeNull()

    // 2) R20-02: Obsolete manual HTTP 500 after clean 43-row recovery MUST NOT resurrect error/retry!
    await page.goto('about:blank')
    scenario = 'r2002_obsolete_500'
    stage = 'init'
    summaryTotal = 43
    releaseManualHold = null
    postRetryFirstCursor = undefined

    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum2, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum2
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    // Subsequent clean refresh reconciles all 43 rows headed by #103
    stage = 'fresh'
    summaryTotal = 43
    const freshSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await freshSum2
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)

    // Release obsolete manual request as HTTP 500 -> MUST stay clean (0 alerts, 0 retry buttons)!
    const obsolete500 = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseManualHold!()
    const obsoleteRes = await obsolete500
    await obsoleteRes.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
  } finally {
    releaseManualHold?.()
    releaseConcurrentBg500?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R22: R21-01 bg page-1 arrival peak 500, R21-02 manual 500 before held summary, and R21-03 automatic chain preserve retry recovery', async ({ browser }) => {
  test.setTimeout(90_000)

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  let releaseManualHold: (() => void) | null = null
  let releaseSummaryHold: (() => void) | null = null
  let releaseConcurrentBgHold: (() => void) | null = null

  const userProfile = {
    id: 6222,
    username: 'buyer_pr5_r22',
    email: 'buyer_pr5_r22@example.com',
    role: 'user',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6222, role: 'user', sid: 'sid-pr5-r22', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261224-R22-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R22-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 102_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  try {
    const baseTs = Date.UTC(2026, 11, 24, 18, 0, 0)
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R22项 ${i}`, baseTs - i * 60_000))
    const row101 = makeRow(101, 'R22首条101', baseTs + 120_000)
    const row102 = makeRow(102, 'R22新到102', baseTs + 180_000)
    const row103 = makeRow(103, 'R22再新到103', baseTs + 240_000)
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    let scenario: 'r2101' | 'r2102' | 'r2103' = 'r2101'
    let stage:
      | 'init'
      | 'hold_manual'
      | 'bg42'
      | 'r2101_p1_43_p2_500'
      | 'r2102_concurrent_500'
      | 'r2103_concurrent_500'
      | 'r2103_auto_chain_500'
      | 'fresh' = 'init'
    let summaryTotal = 43
    let holdNextSummary = false
    let r2103ChainArmed = false
    let r2103IntermediateCursorPages = 0
    let postRetryFirstCursor: number | null | undefined = undefined

    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname
      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/notifications/stream') return route.abort()
      if (p === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/config/registry') {
        return route.fulfill({
          json: {
            config: {
              cs_buyer_pre_sales_enabled: '1',
              cs_after_sales_enabled: '1',
              cs_read_receipts_enabled: '1',
            },
          },
        })
      }
      if (p === '/api/support/unread-summary') {
        if (holdNextSummary) {
          holdNextSummary = false
          await new Promise<void>((resolve) => {
            releaseSummaryHold = resolve
          })
        }
        return route.fulfill({
          json: {
            preSalesUnread: 0,
            afterSalesUnread: summaryTotal,
            platformTicketUnread: 0,
            totalUnread: summaryTotal,
          },
        })
      }
      if (p === '/api/support/inbox') {
        const cursor = url.searchParams.get('cursor')
        const decoded = decodeBackendCursor(cursor)
        const limit = Number(url.searchParams.get('limit') || '20')
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'hold_manual' && cursor) {
          await new Promise<void>((resolve) => {
            releaseManualHold = resolve
          })
          if (scenario === 'r2102') {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '旧手动500' } } })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'bg42') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'r2101_p1_43_p2_500') {
          if (!cursor) {
            return route.fulfill({
              json: {
                ...sliceBackend(ds43Rebound, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
              },
            })
          }
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '后台分页500' } } })
        }
        if (stage === 'r2102_concurrent_500' || stage === 'r2103_concurrent_500') {
          await new Promise<void>((resolve) => {
            releaseConcurrentBgHold = resolve
          })
          stage = scenario === 'r2103' ? 'r2103_auto_chain_500' : 'fresh'
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: 'INTERNAL_ERROR',
                message: scenario === 'r2102' ? '后续并发500' : '首次并发500',
              },
            },
          })
        }
        if (stage === 'r2103_auto_chain_500') {
          if (!cursor && !r2103ChainArmed) {
            r2103ChainArmed = true
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Mid, null, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
              },
            })
          }
          if (cursor) {
            r2103IntermediateCursorPages += 1
            return route.fulfill({
              json: {
                ...sliceBackend(ds42Mid, cursor, limit),
                unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
              },
            })
          }
          stage = 'fresh'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '链式对账500' } } })
        }
        if (postRetryFirstCursor === undefined) {
          postRetryFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds43Rebound, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R21-01: Unresolved manual intent on 42-row snapshot -> navbar stays 42, bg page 1 observes 43,
    //    bg page 2 fails 500 -> MUST expose explicit retry action & recover 43 rows headed by #103!
    scenario = 'r2101'
    stage = 'init'
    summaryTotal = 43
    holdNextSummary = false
    releaseManualHold = null
    releaseSummaryHold = null
    releaseConcurrentBgHold = null
    postRetryFirstCursor = undefined

    const initSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum1, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum1 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum1
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    const manualRes1P = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
    )
    releaseManualHold!()
    const manualRes1 = await manualRes1P
    await manualRes1.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )

    // Navbar remains at 42; bg page 1 returns 43, bg page 2 returns 500
    stage = 'r2101_p1_43_p2_500'
    summaryTotal = 42
    const p2Fail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await p2Fail

    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.getByTestId('support-all-unread')).toHaveText('42')
    await expect(page.getByRole('alert')).toContainText('后台分页500')
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toBeVisible()

    postRetryFirstCursor = undefined
    await page.getByTestId('support-inbox-retry-reconcile').click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postRetryFirstCursor, 'R21-01: retry must start from top').toBeNull()

    // 2) R21-02: Background commits 42 exhausted rows -> all.visible holds BOTH summary (43) & bg inbox ->
    //    old manual fails 500 FIRST (no alert yet!) -> summary commits 43 -> bg inbox fails 500 ->
    //    MUST expose retry & recover all 43 rows!
    await page.goto('about:blank')
    scenario = 'r2102'
    stage = 'init'
    summaryTotal = 43
    holdNextSummary = false
    releaseManualHold = null
    releaseSummaryHold = null
    releaseConcurrentBgHold = null
    postRetryFirstCursor = undefined

    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum2, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum2
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    // Start overlapping all.visible holding BOTH summary (43) & concurrent bg inbox
    stage = 'r2102_concurrent_500'
    summaryTotal = 43
    holdNextSummary = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseSummaryHold !== null && releaseConcurrentBgHold !== null).toBe(true)

    // Release old manual as HTTP 500 FIRST -> error stays suppressed while latent intent is retained!
    const manual500P = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor=') && res.status() === 500,
    )
    releaseManualHold!()
    const manual500Res = await manual500P
    await manual500Res.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)

    // Commit held summary 43
    const sum43ResP = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    releaseSummaryHold!()
    const sum43Res = await sum43ResP
    await sum43Res.finished()
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')

    // Fail concurrent bg inbox with 500 -> MUST expose retry button!
    const concurrent500P = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && !res.url().includes('cursor=') && res.status() === 500,
    )
    releaseConcurrentBgHold!()
    await concurrent500P

    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.getByRole('alert')).toContainText('后续并发500')
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toBeVisible()

    postRetryFirstCursor = undefined
    await page.getByTestId('support-inbox-retry-reconcile').click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postRetryFirstCursor, 'R21-02: retry must start from top').toBeNull()

    // 3) R21-03: Visible retry button -> subsequent automatic refresh commits incomplete intermediate
    //    42-row snapshot (p1=42, p2-3=43, hasMore=false) and chained top refresh fails 500 ->
    //    MUST preserve retry button & recover all 43 rows!
    await page.goto('about:blank')
    scenario = 'r2103'
    stage = 'init'
    summaryTotal = 43
    holdNextSummary = false
    r2103ChainArmed = false
    r2103IntermediateCursorPages = 0
    releaseManualHold = null
    releaseSummaryHold = null
    releaseConcurrentBgHold = null
    postRetryFirstCursor = undefined

    const initSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum3, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum3 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum3
    await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    const manualRes3P = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
    )
    releaseManualHold!()
    const manualRes3 = await manualRes3P
    await manualRes3.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )

    // Establish retry button via R20-01 concurrent bg 500
    stage = 'r2103_concurrent_500'
    summaryTotal = 43
    const sum43ForR2103 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await sum43ForR2103
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect.poll(() => releaseConcurrentBgHold !== null).toBe(true)

    const firstFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    releaseConcurrentBgHold!()
    await firstFail
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toBeVisible()

    // Before clicking retry, trigger automatic refresh: p1=42, p2-3=43 (hasMore=false) -> chained top 500!
    // Hold the companion unread-summary so p1=42 proceeds through pages 2-3 and actually commits the
    // intermediate 42-row snapshot before the chained top refresh fails 500.
    holdNextSummary = true
    releaseSummaryHold = null
    const chainedFail = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await chainedFail
    releaseSummaryHold?.()
    releaseSummaryHold = null

    expect(r2103IntermediateCursorPages, 'R21-03: intermediate pages 2-3 must commit before chained 500').toBe(2)
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect(page.getByRole('alert')).toContainText('链式对账500')
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toBeVisible()

    postRetryFirstCursor = undefined
    await page.getByTestId('support-inbox-retry-reconcile').click()
    await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    expect(postRetryFirstCursor, 'R21-03: retry must start from top').toBeNull()
  } finally {
    releaseManualHold?.()
    releaseSummaryHold?.()
    releaseConcurrentBgHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R23: R22-01 obsolete manual 500 or 200 after clean recovery never exposes retry on later passive 43->44 failure', async ({ browser }) => {
  test.setTimeout(90_000)

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  let releaseManualHold: (() => void) | null = null

  const userProfile = {
    id: 6223,
    username: 'buyer_pr5_r23',
    email: 'buyer_pr5_r23@example.com',
    role: 'user',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6223, role: 'user', sid: 'sid-pr5-r23', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261225-R23-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R23-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 103_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  try {
    const baseTs = Date.UTC(2026, 11, 25, 1, 0, 0)
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R23项 ${i}`, baseTs - i * 60_000))
    const row101 = makeRow(101, 'R23首条101', baseTs + 120_000)
    const row102 = makeRow(102, 'R23新到102', baseTs + 180_000)
    const row103 = makeRow(103, 'R23再新到103', baseTs + 240_000)
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    let obsoleteMode: 'reject_500' | 'resolve_200' = 'reject_500'
    let stage: 'init' | 'hold_manual' | 'bg42' | 'bg43' | 'passive_500' = 'init'
    let summaryTotal = 43

    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname
      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/notifications/stream') return route.abort()
      if (p === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/config/registry') {
        return route.fulfill({
          json: {
            config: {
              cs_buyer_pre_sales_enabled: '1',
              cs_after_sales_enabled: '1',
              cs_read_receipts_enabled: '1',
            },
          },
        })
      }
      if (p === '/api/support/unread-summary') {
        return route.fulfill({
          json: {
            preSalesUnread: 0,
            afterSalesUnread: summaryTotal,
            platformTicketUnread: 0,
            totalUnread: summaryTotal,
          },
        })
      }
      if (p === '/api/support/inbox') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') || '20')
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'hold_manual' && cursor) {
          await new Promise<void>((resolve) => {
            releaseManualHold = resolve
          })
          if (obsoleteMode === 'reject_500') {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '过期手动500' } } })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'bg42') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'bg43') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '无关被动500' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    for (const mode of ['reject_500', 'resolve_200'] as const) {
      await page.goto('about:blank')
      obsoleteMode = mode
      stage = 'init'
      summaryTotal = 43
      releaseManualHold = null

      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([initSum, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

      stage = 'hold_manual'
      await page.getByTestId('support-inbox-load-more').click()
      await expect.poll(() => releaseManualHold !== null).toBe(true)

      stage = 'bg42'
      summaryTotal = 42
      const bgSum42 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await bgSum42
      await expect(page.locator('[data-inbox-key="support:102"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

      stage = 'bg43'
      summaryTotal = 43
      const bgSum43 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await bgSum43
      await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(43)

      // Obsolete manual request settles after clean 43-row recovery (zero overlapping refresh!)
      const obsoleteResP = page.waitForResponse(
        (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
      )
      releaseManualHold!()
      const obsoleteRes = await obsoleteResP
      await obsoleteRes.finished()
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)

      // Later independent passive all.visible commits summary 44 & inbox fails 500 -> MUST stay silent!
      stage = 'passive_500'
      summaryTotal = 44
      const sum44P = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      const passiveFailP = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      const [sum44Res, passiveFailRes] = await Promise.all([sum44P, passiveFailP])
      await Promise.all([sum44Res.finished(), passiveFailRes.finished()])
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )

      await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
      await expect(page.getByTestId('support-all-unread')).toHaveText('44')
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    }
  } finally {
    releaseManualHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R24: R23-01 discarded superseded summary and failed late summary clear transient overlapping intent', async ({ browser }) => {
  test.setTimeout(90_000)

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  let releaseManualHold: (() => void) | null = null
  let releaseSummaryHold: (() => void) | null = null
  let releaseOverlapBgHold: (() => void) | null = null

  const userProfile = {
    id: 6224,
    username: 'buyer_pr5_r24',
    email: 'buyer_pr5_r24@example.com',
    role: 'user',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6224, role: 'user', sid: 'sid-pr5-r24', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261225-R24-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R24-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 104_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  try {
    const baseTs = Date.UTC(2026, 11, 25, 2, 0, 0)
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R24项 ${i}`, baseTs - i * 60_000))
    const row101 = makeRow(101, 'R24首条101', baseTs + 120_000)
    const row102 = makeRow(102, 'R24新到102', baseTs + 180_000)
    const row103 = makeRow(103, 'R24再新到103', baseTs + 240_000)
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    let obsoleteMode: 'reject_500' | 'resolve_200' = 'reject_500'
    let stage: 'init' | 'hold_manual' | 'bg42' | 'bg43' | 'overlap_500' | 'passive_500' = 'init'
    let summaryTotal = 43
    let holdNextSummary = false
    let failHeldSummary = false

    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname
      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/notifications/stream') return route.abort()
      if (p === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/config/registry') {
        return route.fulfill({
          json: {
            config: {
              cs_buyer_pre_sales_enabled: '1',
              cs_after_sales_enabled: '1',
              cs_read_receipts_enabled: '1',
            },
          },
        })
      }
      if (p === '/api/support/unread-summary') {
        if (holdNextSummary) {
          holdNextSummary = false
          const shouldFail = failHeldSummary
          failHeldSummary = false
          await new Promise<void>((resolve) => {
            releaseSummaryHold = resolve
          })
          if (shouldFail) {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '汇总500' } } })
          }
        }
        return route.fulfill({
          json: {
            preSalesUnread: 0,
            afterSalesUnread: summaryTotal,
            platformTicketUnread: 0,
            totalUnread: summaryTotal,
          },
        })
      }
      if (p === '/api/support/inbox') {
        const cursor = url.searchParams.get('cursor')
        const limit = Number(url.searchParams.get('limit') || '20')
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'hold_manual' && cursor) {
          await new Promise<void>((resolve) => {
            releaseManualHold = resolve
          })
          if (obsoleteMode === 'reject_500') {
            return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '过期手动500' } } })
          }
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'bg42') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'bg43') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Rebound, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'overlap_500') {
          await new Promise<void>((resolve) => {
            releaseOverlapBgHold = resolve
          })
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '重叠后台500' } } })
        }
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '后续被动500' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1) R23-01 Repro #1 (manual 500 AND manual 200): discarded superseded companion summary
    for (const mode of ['reject_500', 'resolve_200'] as const) {
      await page.goto('about:blank')
      obsoleteMode = mode
      stage = 'init'
      summaryTotal = 43
      holdNextSummary = false
      failHeldSummary = false
      releaseManualHold = null
      releaseSummaryHold = null
      releaseOverlapBgHold = null

      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([initSum, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

      stage = 'hold_manual'
      await page.getByTestId('support-inbox-load-more').click()
      await expect.poll(() => releaseManualHold !== null).toBe(true)

      stage = 'bg42'
      summaryTotal = 42
      const bgSum42 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await bgSum42
      await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

      // Start all.visible holding companion summary while inbox commits all 43 rows cleanly!
      stage = 'bg43'
      summaryTotal = 43
      holdNextSummary = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect(page.locator('[data-inbox-key="support:103"]')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
      await expect.poll(() => releaseSummaryHold !== null).toBe(true)

      // Release obsolete manual request BEFORE the held superseded companion summary!
      const obsoleteResP = page.waitForResponse(
        (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor='),
      )
      releaseManualHold!()
      const obsoleteRes = await obsoleteResP
      await obsoleteRes.finished()
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )

      // Release held superseded summary (43) -> discarded by store!
      const discardedSumP = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      releaseSummaryHold!()
      const discardedSumRes = await discardedSumP
      await discardedSumRes.finished()
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )

      // Later independent passive all.visible commits 44 & inbox fails 500 -> MUST stay silent!
      stage = 'passive_500'
      summaryTotal = 44
      const sum44P = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      const passiveFailP = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      const [sum44Res, passiveFailRes] = await Promise.all([sum44P, passiveFailP])
      await Promise.all([sum44Res.finished(), passiveFailRes.finished()])
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      )

      await expect(page.locator('[data-inbox-key]')).toHaveCount(43)
      await expect(page.getByTestId('support-all-unread')).toHaveText('44')
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
    }

    // 2) R23-01 Repro #2: Overlapping inbox fails 500 FIRST, then held summary fails 500 ->
    //    subsequent passive all.visible (42 -> 43 + bg 500) MUST stay silent (42/43/0/0)!
    await page.goto('about:blank')
    obsoleteMode = 'reject_500'
    stage = 'init'
    summaryTotal = 43
    holdNextSummary = false
    failHeldSummary = false
    releaseManualHold = null
    releaseSummaryHold = null
    releaseOverlapBgHold = null

    const initSum2 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.goto('/support?unreadOnly=true')
    await Promise.all([initSum2, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
    await page.getByTestId('support-inbox-load-more').click()
    await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

    stage = 'hold_manual'
    await page.getByTestId('support-inbox-load-more').click()
    await expect.poll(() => releaseManualHold !== null).toBe(true)

    stage = 'bg42'
    summaryTotal = 42
    const bgSum42B = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await bgSum42B
    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

    stage = 'overlap_500'
    holdNextSummary = true
    failHeldSummary = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => releaseSummaryHold !== null && releaseOverlapBgHold !== null).toBe(true)

    // Obsolete manual fails 500 while overlapping refresh is active
    const manualFailP = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor=') && res.status() === 500,
    )
    releaseManualHold!()
    const manualFailRes = await manualFailP
    await manualFailRes.finished()

    // Overlapping inbox fails 500 FIRST
    const overlapBgFailP = page.waitForResponse(
      (res) => res.url().includes('/api/support/inbox') && !res.url().includes('cursor=') && res.status() === 500,
    )
    releaseOverlapBgHold!()
    const overlapBgFailRes = await overlapBgFailP
    await overlapBgFailRes.finished()

    // Held summary ALSO fails 500 -> clears transient overlapping intent!
    const heldSumFailP = page.waitForResponse(
      (res) => res.url().includes('/api/support/unread-summary') && res.status() === 500,
    )
    releaseSummaryHold!()
    const heldSumFailRes = await heldSumFailP
    await heldSumFailRes.finished()
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )

    // Subsequent passive all.visible (42 -> 43 + bg 500) MUST stay silent (42/43/0/0)!
    stage = 'passive_500'
    summaryTotal = 43
    const sum43P = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
    const passiveFail2P = page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const [sum43Res, passiveFail2Res] = await Promise.all([sum43P, passiveFail2P])
    await Promise.all([sum43Res.finished(), passiveFail2Res.finished()])
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )

    await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
    await expect(page.getByTestId('support-all-unread')).toHaveText('43')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
  } finally {
    releaseManualHold?.()
    releaseSummaryHold?.()
    releaseOverlapBgHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 5 R25: R24-01 late authoritative unread decrease (42->41) after overlapping inbox 500 reconciles and preserves retry recovery', async ({ browser }) => {
  test.setTimeout(90_000)

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  let releaseManualHold: (() => void) | null = null
  let releaseSummaryHold: (() => void) | null = null
  let releaseOverlapBgHold: (() => void) | null = null

  const userProfile = {
    id: 6225,
    username: 'buyer_pr5_r25',
    email: 'buyer_pr5_r25@example.com',
    role: 'user',
    points: 300,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6225, role: 'user', sid: 'sid-pr5-r25', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const encodeBackendCursor = (item: { lastVisibleActivityAt: string; sourceType: 'support' | 'pre_sales'; sourceId: number }) =>
    Buffer.from(
      JSON.stringify({ v: 1, ts: item.lastVisibleActivityAt, t: item.sourceType, id: item.sourceId }),
    ).toString('base64url')

  const decodeBackendCursor = (cursor: string | null) => {
    if (!cursor) return null
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v: number
      ts: string
      t: 'support' | 'pre_sales'
      id: number
    }
  }

  const makeRow = (idNum: number, title: string, tsMs: number) => {
    const ts = new Date(tsMs).toISOString()
    const businessNo = `MNTK20261225-R25-${idNum}`
    return {
      key: `support:${idNum}`,
      sourceType: 'support' as const,
      sourceId: idNum,
      channel: 'after_sales' as const,
      businessNo,
      routePath: `/support/${businessNo}`,
      title,
      subtitle: `子标题 ${idNum}`,
      merchantId: idNum,
      merchantName: title,
      merchantAvatarUrl: null,
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: title,
      order: { id: idNum, orderNo: `MN-R25-${idNum}`, productName: `商品 ${idNum}` },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'unclaimed',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: ts,
      lastVisibleActivityAt: ts,
      unreadCount: 1,
      lastMessage: {
        id: 105_000 + idNum,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        preview: `消息 ${idNum}`,
        hasAttachments: false,
        createdAt: ts,
      },
      readByCounterparty: null,
    }
  }

  const sliceBackend = <T extends ReturnType<typeof makeRow>>(dataset: T[], cursor: string | null, limit: number) => {
    const decoded = decodeBackendCursor(cursor)
    const filtered = decoded
      ? dataset.filter((item) => {
          const tDiff = Date.parse(item.lastVisibleActivityAt) - Date.parse(decoded.ts)
          if (tDiff !== 0) return tDiff < 0
          if (item.sourceType !== decoded.t) return item.sourceType < decoded.t
          return item.sourceId < decoded.id
        })
      : dataset
    const slice = filtered.slice(0, limit)
    const hasMore = filtered.length > limit
    const nextCursor = hasMore && slice.length > 0 ? encodeBackendCursor(slice[slice.length - 1]) : null
    return { items: slice, hasMore, nextCursor }
  }

  try {
    const baseTs = Date.UTC(2026, 11, 25, 3, 0, 0)
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(700 + i, `R25项 ${i}`, baseTs - i * 60_000))
    const row101 = makeRow(101, 'R25首条101', baseTs + 120_000)
    const row102 = makeRow(102, 'R25新到102', baseTs + 180_000)
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds41Drop = [row102, ...base42.slice(0, 40)]

    let stage: 'init' | 'hold_manual' | 'bg42' | 'overlap_500' | 'followup_500' | 'fresh41' = 'init'
    let summaryTotal = 43
    let holdNextSummary = false
    let postRetryFirstCursor: number | null | undefined = undefined

    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname
      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/notifications/stream') return route.abort()
      if (p === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/config/registry') {
        return route.fulfill({
          json: {
            config: {
              cs_buyer_pre_sales_enabled: '1',
              cs_after_sales_enabled: '1',
              cs_read_receipts_enabled: '1',
            },
          },
        })
      }
      if (p === '/api/support/unread-summary') {
        if (holdNextSummary) {
          holdNextSummary = false
          await new Promise<void>((resolve) => {
            releaseSummaryHold = resolve
          })
        }
        return route.fulfill({
          json: {
            preSalesUnread: 0,
            afterSalesUnread: summaryTotal,
            platformTicketUnread: 0,
            totalUnread: summaryTotal,
          },
        })
      }
      if (p === '/api/support/inbox') {
        const cursor = url.searchParams.get('cursor')
        const decoded = decodeBackendCursor(cursor)
        const limit = Number(url.searchParams.get('limit') || '20')
        if (stage === 'init') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds43Initial, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
            },
          })
        }
        if (stage === 'hold_manual' && cursor) {
          await new Promise<void>((resolve) => {
            releaseManualHold = resolve
          })
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '旧手动500' } } })
        }
        if (stage === 'bg42') {
          return route.fulfill({
            json: {
              ...sliceBackend(ds42Mid, cursor, limit),
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
            },
          })
        }
        if (stage === 'overlap_500') {
          await new Promise<void>((resolve) => {
            releaseOverlapBgHold = resolve
          })
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '重叠后台500' } } })
        }
        if (stage === 'followup_500') {
          stage = 'fresh41'
          return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '减量对账500' } } })
        }
        if (postRetryFirstCursor === undefined) {
          postRetryFirstCursor = decoded?.id ?? null
        }
        return route.fulfill({
          json: {
            ...sliceBackend(ds41Drop, cursor, limit),
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    for (const followUpFailsFirst of [true, false] as const) {
      await page.goto('about:blank')
      stage = 'init'
      summaryTotal = 43
      holdNextSummary = false
      releaseManualHold = null
      releaseSummaryHold = null
      releaseOverlapBgHold = null
      postRetryFirstCursor = undefined

      const initSum = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.goto('/support?unreadOnly=true')
      await Promise.all([initSum, expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(1)])
      await page.getByTestId('support-inbox-load-more').click()
      await expect(page.locator('[data-inbox-key]')).toHaveCount(40)

      stage = 'hold_manual'
      await page.getByTestId('support-inbox-load-more').click()
      await expect.poll(() => releaseManualHold !== null).toBe(true)

      stage = 'bg42'
      summaryTotal = 42
      const bgSum42 = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await bgSum42
      await expect(page.locator('[data-inbox-key]')).toHaveCount(42)

      // Start overlapping all.visible holding BOTH summary (41) and inbox (500)
      stage = 'overlap_500'
      summaryTotal = 41
      holdNextSummary = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect.poll(() => releaseSummaryHold !== null && releaseOverlapBgHold !== null).toBe(true)

      // Obsolete manual fails 500 first
      const manualFailP = page.waitForResponse(
        (res) => res.url().includes('/api/support/inbox') && res.url().includes('cursor=') && res.status() === 500,
      )
      releaseManualHold!()
      const manualFailRes = await manualFailP
      await manualFailRes.finished()

      // Overlapping inbox fails 500 FIRST before held summary 41 resolves!
      const overlapFailP = page.waitForResponse(
        (res) => res.url().includes('/api/support/inbox') && !res.url().includes('cursor=') && res.status() === 500,
      )
      releaseOverlapBgHold!()
      const overlapFailRes = await overlapFailP
      await overlapFailRes.finished()
      await expect(page.getByRole('alert')).toHaveCount(0)

      // Release held summary with DECREASED 41 unread -> MUST reconcile cleanly (or expose retry on 500)!
      stage = followUpFailsFirst ? 'followup_500' : 'fresh41'
      const sum41P = page.waitForResponse((res) => res.url().includes('/api/support/unread-summary'))
      const followUpP = followUpFailsFirst
        ? page.waitForResponse((res) => res.url().includes('/api/support/inbox') && res.status() === 500)
        : null
      releaseSummaryHold!()
      await sum41P
      if (followUpFailsFirst) {
        await followUpP!
        await expect(page.locator('[data-inbox-key]')).toHaveCount(42)
        await expect(page.getByTestId('support-all-unread')).toHaveText('41')
        await expect(page.getByRole('alert')).toContainText('减量对账500')
        await expect(page.getByTestId('support-inbox-retry-reconcile')).toBeVisible()

        postRetryFirstCursor = undefined
        await page.getByTestId('support-inbox-retry-reconcile').click()
      }

      await expect(page.locator('[data-inbox-key]')).toHaveCount(41, { timeout: 5_000 })
      await expect(page.locator('[data-inbox-key="support:101"]')).toHaveCount(0)
      await expect(page.getByTestId('support-all-unread')).toHaveText('41')
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByTestId('support-inbox-retry-reconcile')).toHaveCount(0)
      expect(postRetryFirstCursor, 'R24-01: decrease recovery must start from top').toBeNull()
    }
  } finally {
    releaseManualHold?.()
    releaseSummaryHold?.()
    releaseOverlapBgHold?.()
    await ctx.close()
  }
})

test('Phase 2 PR 6: desktop 3-column (>=1280px) & 2-column+drawer (1024–1279px) workspace, zero auto-read on blank /support, rail scroll anchoring, deep links, mobile fallback, and P0-15 isolation', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()

  const buildJwt = (userId: number, sid: string) => {
    const payload = Buffer.from(
      JSON.stringify({ userId, role: 'user', sid, exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url')
    return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`
  }
  const fakeTokenA = buildJwt(99601, 'pr6-buyer-a')
  const fakeTokenB = buildJwt(99602, 'pr6-buyer-b')
  const userA = {
    id: 99601,
    username: 'pr6_buyer_a',
    email: 'pr6-a@test.local',
    nickname: 'PR6买家A',
    role: 'user',
    points: 500,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const userB = {
    id: 99602,
    username: 'pr6_buyer_b',
    email: 'pr6-b@test.local',
    nickname: 'PR6买家B',
    role: 'user',
    points: 500,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }

  let activeUser = userA
  const ticketNo = 'TK-PR6-001'
  const convNo = 'MNPS-PR6-001'
  const baseTs = Date.parse('2026-12-24T08:00:00.000Z')
  let injectRailArrival = false
  let ticketUnread = 2
  let preSalesUnread = 1
  const detailAndReadCalls: string[] = []
  const ticketSendPayloads: Array<Record<string, unknown>> = []
  const preSalesSendPayloads: Array<Record<string, unknown>> = []

  const makeTicketRow = (idx: number, tsMs: number) => ({
    key: `support:${600 + idx}`,
    sourceType: 'support',
    sourceId: 600 + idx,
    channel: 'after_sales',
    businessNo: idx === 0 ? ticketNo : `TK-PR6-${String(idx + 1).padStart(3, '0')}`,
    routePath: `/support/${idx === 0 ? ticketNo : `TK-PR6-${String(idx + 1).padStart(3, '0')}`}`,
    title: idx === 0 ? '星河严选' : `工作台店铺 #${idx}`,
    subtitle: idx === 0 ? '订单交付核对工单' : `历史工单主题 #${idx}`,
    merchantId: 88,
    merchantName: idx === 0 ? '星河严选' : `工作台店铺 #${idx}`,
    merchantAvatarUrl: null,
    requesterRole: 'user',
    category: 'delivery',
    subject: idx === 0 ? '订单交付核对工单' : `历史工单主题 #${idx}`,
    order: { id: 9900 + idx, orderNo: idx === 0 ? 'MN-PR6-ORD-99' : `MN-PR6-ORD-${idx}`, productName: '高速节点包' },
    sourceProduct: null,
    status: 'open',
    receptionStatus: 'ai_replied',
    escalatedAt: null,
    closedAt: null,
    graceCloseAt: null,
    createdAt: new Date(tsMs - 300_000).toISOString(),
    lastVisibleActivityAt: new Date(tsMs).toISOString(),
    unreadCount: idx === 0 ? ticketUnread : 0,
    lastMessage: {
      id: 900 + idx,
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      preview: idx === 0 ? '请确认订单凭证状态' : `历史售后消息预览 #${idx}`,
      hasAttachments: false,
      createdAt: new Date(tsMs).toISOString(),
    },
    readByCounterparty: null,
  })

  const makePreSalesRow = (tsMs: number) => ({
    key: 'pre_sales:701',
    sourceType: 'pre_sales',
    sourceId: 701,
    channel: 'pre_sales',
    businessNo: convNo,
    routePath: `/pre-sales/${convNo}`,
    title: '星河严选',
    subtitle: '尊享加速年卡',
    merchantId: 88,
    merchantName: '星河严选',
    merchantAvatarUrl: null,
    requesterRole: null,
    category: null,
    subject: null,
    order: null,
    sourceProduct: { id: 100, name: '尊享加速年卡', imageUrl: null, price: 880 },
    status: 'open',
    receptionStatus: 'ai_replied',
    escalatedAt: null,
    closedAt: null,
    graceCloseAt: null,
    createdAt: new Date(tsMs - 300_000).toISOString(),
    lastVisibleActivityAt: new Date(tsMs).toISOString(),
    unreadCount: preSalesUnread,
    lastMessage: {
      id: 701,
      kind: 'message',
      author: 'merchant',
      senderType: 'ai',
      preview: '支持多端自动发货开通',
      hasAttachments: false,
      createdAt: new Date(tsMs).toISOString(),
    },
    readByCounterparty: null,
  })

  const ticketMessages = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message' as const,
    author: idx % 2 === 0 ? ('requester' as const) : ('merchant' as const),
    senderType: idx % 2 === 0 ? ('human' as const) : ('ai' as const),
    body: idx === 11 ? '售后最新消息 #12：已为您核验订单凭证' : `售后历史消息 #${idx + 1}：核对交付进度中`,
    eventCode: null,
    createdAt: new Date(baseTs - (12 - idx) * 60_000).toISOString(),
    attachments: [],
  }))

  const preSalesMessages = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message' as const,
    author: idx % 2 === 0 ? ('buyer' as const) : ('merchant' as const),
    senderType: idx % 2 === 0 ? ('human' as const) : ('ai' as const),
    authorDisplayName: idx % 2 === 0 ? 'PR6买家A' : '星河严选 · AI 客服',
    body: idx === 11 ? '售前最新消息 #12：下单后自动发放授权' : `售前历史消息 #${idx + 1}：咨询产品兼容特性`,
    eventCode: null,
    contextProductIdSnapshot: 100,
    contextProduct: null,
    aiDisclosureVersion: idx % 2 === 0 ? '1.2' : null,
    knowledgeVersionId: null,
    createdAt: new Date(baseTs - (12 - idx) * 60_000).toISOString(),
  }))

  try {
    await page.addInitScript(({ token, user, sessionId }) => {
      if (!localStorage.getItem('monexus-auth')) {
        localStorage.setItem(
          'monexus-auth',
          JSON.stringify({ state: { accessToken: token, user, sessionId, isLoggedIn: true }, version: 0 }),
        )
      }
    }, { token: fakeTokenA, user: userA, sessionId: 'pr6-buyer-a' })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: activeUser })
      if (p === '/api/auth/refresh') {
        const tok = activeUser.id === userA.id ? fakeTokenA : fakeTokenB
        return route.fulfill({ json: { accessToken: tok, user: activeUser } })
      }
      if (p === '/api/announcements' || p === '/api/announcements/active') return route.fulfill({ json: [] })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/products/202' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            id: 202,
            name: '同店旗舰企业版',
            imageUrl: null,
            price: 1680,
            merchant: { id: 88, name: '星河严选' },
          },
        })
      }

      if (p === '/api/support/unread-summary') {
        if (activeUser.id !== userA.id) {
          return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
        }
        const total = preSalesUnread + ticketUnread + (injectRailArrival ? 1 : 0)
        return route.fulfill({
          json: {
            preSalesUnread,
            afterSalesUnread: ticketUnread + (injectRailArrival ? 1 : 0),
            platformTicketUnread: 0,
            totalUnread: total,
          },
        })
      }

      if (p === '/api/support/inbox' && req.method() === 'GET') {
        if (activeUser.id !== userA.id) {
          return route.fulfill({
            json: {
              items: [],
              nextCursor: null,
              hasMore: false,
              unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
            },
          })
        }
        const q = (url.searchParams.get('q') ?? '').trim()
        const rows = [
          ...(injectRailArrival
            ? [{
                ...makeTicketRow(99, baseTs + 120_000),
                key: 'support:999',
                sourceId: 999,
                businessNo: 'TK-PR6-NEW',
                routePath: '/support/TK-PR6-NEW',
                title: '实时新到桌面旗舰店',
                subtitle: '实时新工单',
                unreadCount: 1,
              }]
            : []),
          makeTicketRow(0, baseTs),
          makePreSalesRow(baseTs - 10_000),
          ...Array.from({ length: 16 }, (_, idx) => makeTicketRow(idx + 1, baseTs - (idx + 2) * 30_000)),
        ]
        const filtered = q
          ? rows.filter((r) => `${r.title} ${r.subtitle ?? ''} ${r.businessNo}`.includes(q))
          : rows
        const total = preSalesUnread + ticketUnread + (injectRailArrival ? 1 : 0)
        return route.fulfill({
          json: {
            items: filtered.slice(0, 20),
            nextCursor: null,
            hasMore: false,
            unreadSummary: {
              preSalesUnread,
              afterSalesUnread: ticketUnread + (injectRailArrival ? 1 : 0),
              platformTicketUnread: 0,
              totalUnread: total,
            },
          },
        })
      }

      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        detailAndReadCalls.push(`GET ${p}`)
        if (activeUser.id !== userA.id) {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '该工单不存在或无权查看' } } })
        }
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '订单交付核对工单',
            status: 'open',
            order: { id: 9900, orderNo: 'MN-PR6-ORD-99' },
            merchantName: '星河严选',
            createdAt: new Date(baseTs - 300_000).toISOString(),
            lastActivityAt: new Date(baseTs).toISOString(),
            lastVisibleActivityAt: new Date(baseTs).toISOString(),
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: new Date(baseTs - 600_000).toISOString(),
            firstRespondedAt: new Date(baseTs - 200_000).toISOString(),
            receptionStatus: 'ai_replied',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-22:00',
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: ticketMessages,
          },
        })
      }

      if (p === `/api/support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        detailAndReadCalls.push(`POST ${p}`)
        ticketUnread = 0
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 12, lastReadAt: new Date(baseTs + 1000).toISOString() } })
      }

      if (p === `/api/support/tickets/${ticketNo}/messages` && req.method() === 'POST') {
        const contentType = req.headers()['content-type'] ?? ''
        let body = ''
        let aiDisclosureVersion: string | undefined
        if (contentType.includes('application/json')) {
          const payload = req.postDataJSON() as { body?: string; aiDisclosureVersion?: string }
          body = payload.body ?? ''
          aiDisclosureVersion = payload.aiDisclosureVersion
        } else {
          const raw = req.postData() ?? ''
          const bodyMatch = raw.match(/name="body"\r\n\r\n([\s\S]*?)\r\n--/)
          const verMatch = raw.match(/name="aiDisclosureVersion"\r\n\r\n([\s\S]*?)\r\n--/)
          body = bodyMatch?.[1] ?? '桌面回复'
          aiDisclosureVersion = verMatch?.[1]
        }
        ticketSendPayloads.push({ body, aiDisclosureVersion })
        const nextMsg = {
          id: ticketMessages.length + 1,
          kind: 'message' as const,
          author: 'requester' as const,
          senderType: 'human' as const,
          body,
          eventCode: null,
          createdAt: new Date(baseTs + 20_000).toISOString(),
          attachments: [],
        }
        ticketMessages.push(nextMsg)
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '订单交付核对工单',
            status: 'open',
            order: { id: 9900, orderNo: 'MN-PR6-ORD-99' },
            merchantName: '星河严选',
            createdAt: new Date(baseTs - 300_000).toISOString(),
            lastActivityAt: nextMsg.createdAt,
            lastVisibleActivityAt: nextMsg.createdAt,
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: new Date(baseTs - 600_000).toISOString(),
            firstRespondedAt: new Date(baseTs - 200_000).toISOString(),
            receptionStatus: 'ai_replied',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-22:00',
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: ticketMessages,
          },
        })
      }

      if (p === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        detailAndReadCalls.push(`GET ${p}`)
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 100, name: '尊享加速年卡', imageUrl: null, price: 880 },
            sourceProduct: { id: 100, name: '尊享加速年卡', imageUrl: null, price: 880 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: '每日 09:00-22:00',
            unreadCount: preSalesUnread,
            lastActivityAt: new Date(baseTs).toISOString(),
            lastVisibleActivityAt: new Date(baseTs).toISOString(),
            createdAt: new Date(baseTs - 300_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 2,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: preSalesMessages,
          },
        })
      }

      if (p === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        detailAndReadCalls.push(`POST ${p}`)
        preSalesUnread = 0
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: 12, lastReadAt: new Date(baseTs + 2000).toISOString() } })
      }

      if (p === `/api/pre-sales/${convNo}/messages` && req.method() === 'POST') {
        const payload = req.postDataJSON() as Record<string, unknown>
        preSalesSendPayloads.push(payload)
        const nextMsg = {
          id: preSalesMessages.length + 1,
          kind: 'message' as const,
          author: 'buyer' as const,
          senderType: 'human' as const,
          authorDisplayName: 'PR6买家A',
          body: String(payload.body ?? ''),
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: typeof payload.aiDisclosureVersion === 'string' ? payload.aiDisclosureVersion : null,
          knowledgeVersionId: null,
          createdAt: new Date(baseTs + 30_000).toISOString(),
        }
        preSalesMessages.push(nextMsg)
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 100, name: '尊享加速年卡', imageUrl: null, price: 880 },
            sourceProduct: { id: 100, name: '尊享加速年卡', imageUrl: null, price: 880 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: '每日 09:00-22:00',
            unreadCount: 0,
            lastActivityAt: nextMsg.createdAt,
            lastVisibleActivityAt: nextMsg.createdAt,
            createdAt: new Date(baseTs - 300_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 3,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: preSalesMessages,
          },
        })
      }

      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1. Bare desktop /support (1280x800): 3-column layout, neutral empty placeholder, ZERO detail /read calls!
    await page.goto('/support')
    await expect(page.getByTestId('support-workspace-layout')).toHaveAttribute('data-workspace-columns', '3')
    await expect(page.getByTestId('support-workspace-rail')).toBeVisible()
    await expect(page.getByTestId('support-workspace-empty')).toBeVisible()
    await expect(page.getByTestId('support-im-list')).toBeVisible()
    await expect(page.locator('footer')).toHaveCount(0)

    const blankGeom = await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="support-workspace-rail"]')?.getBoundingClientRect()
      const empty = document.querySelector('[data-testid="support-workspace-empty"]')?.getBoundingClientRect()
      return {
        docScrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
        railRight: rail ? rail.x + rail.width : -1,
        emptyLeft: empty ? empty.x : -1,
      }
    })
    expect(blankGeom.docScrollH).toBeLessThanOrEqual(blankGeom.innerH + 2)
    expect(blankGeom.railRight).toBeLessThanOrEqual(blankGeom.emptyLeft + 1)
    expect(detailAndReadCalls, 'Bare desktop /support MUST fire ZERO detail or /read requests').toEqual([])

    // 2. Left-rail independent scroll anchoring + "有新消息" pill inside desktop rail container!
    const railScroll = page.getByTestId('support-workspace-rail-scroll')
    await railScroll.evaluate((el) => { el.scrollTop = 360 })
    await expect.poll(() => railScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    const railAnchor = page.locator('[data-inbox-key="support:607"]')
    await expect(railAnchor).toBeVisible()
    const railAnchorBefore = await railAnchor.evaluate((el) => el.getBoundingClientRect().top)

    injectRailArrival = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
    const railAnchorAfter = await railAnchor.evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(railAnchorAfter - railAnchorBefore)).toBeLessThanOrEqual(1.5)

    await page.getByTestId('support-inbox-new-pill').click()
    await expect(page.getByTestId('support-inbox-new-pill')).toHaveCount(0)
    await expect.poll(() => railScroll.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(48)
    await expect(page.locator('[data-inbox-key="support:999"]')).toBeVisible()

    // 3. Click after-sales ticket in left rail -> 3-column geometry, initial bottom scroll, /read ONLY after click, reply w/ AI 1.2!
    await page.locator(`[data-inbox-key="support:600"] a`).click()
    await expect(page).toHaveURL(new RegExp(`/support/${ticketNo}$`))
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.getByTestId('support-ticket-right-rail')).toBeVisible()
    await expect(page.getByTestId('support-ticket-order-card')).toContainText('MN-PR6-ORD-99')
    await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
    await expect(page.locator(`[data-inbox-key="support:600"] a`)).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => detailAndReadCalls.includes(`POST /api/support/tickets/${ticketNo}/read`)).toBe(true)

    const threeColTicketGeom = await page.evaluate(() => {
      const left = document.querySelector('[data-testid="support-workspace-rail"]')?.getBoundingClientRect()
      const center = document.querySelector('[data-testid="support-message-list"]')?.getBoundingClientRect()
      const right = document.querySelector('[data-testid="support-ticket-right-rail"]')?.getBoundingClientRect()
      const scroller = document.querySelector('[data-testid="support-message-list"]') as HTMLElement | null
      const items = scroller?.querySelectorAll('li')
      const lastItem = items && items.length > 0 ? items[items.length - 1].getBoundingClientRect() : null
      const clippedH =
        center && lastItem
          ? Math.min(center.bottom, lastItem.bottom, window.innerHeight) - Math.max(center.top, lastItem.top, 0)
          : 0
      return {
        leftRight: left ? left.x + left.width : -1,
        centerLeft: center ? center.x : -1,
        centerRight: center ? center.x + center.width : -1,
        rightLeft: right ? right.x : -1,
        rightRight: right ? right.x + right.width : -1,
        scrollTop: scroller?.scrollTop ?? 0,
        clippedH,
      }
    })
    expect(threeColTicketGeom.leftRight).toBeLessThanOrEqual(threeColTicketGeom.centerLeft + 1)
    expect(threeColTicketGeom.centerRight).toBeLessThanOrEqual(threeColTicketGeom.rightLeft + 1)
    expect(threeColTicketGeom.rightRight).toBeLessThanOrEqual(1280)
    expect(threeColTicketGeom.scrollTop).toBeGreaterThan(0)
    expect(threeColTicketGeom.clippedH).toBeGreaterThanOrEqual(20)
    await expect(page.getByText('售后最新消息 #12：已为您核验订单凭证')).toBeVisible()

    await page.getByLabel('回复内容').fill('桌面三栏售后回复验证')
    await page.getByRole('button', { name: '发送回复' }).click()
    await expect.poll(() => ticketSendPayloads.length).toBe(1)
    expect(ticketSendPayloads[0]).toEqual({ body: '桌面三栏售后回复验证', aiDisclosureVersion: '1.2' })

    // 4. Switch to pre-sales row -> 3-column geometry, initial bottom scroll, /read after click, send carries AI disclosure 1.2!
    await page.locator('[data-inbox-key="pre_sales:701"] a').click()
    await expect(page).toHaveURL(new RegExp(`/pre-sales/${convNo}$`))
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect(page.locator('[data-inbox-key="pre_sales:701"] a')).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => detailAndReadCalls.includes(`POST /api/pre-sales/${convNo}/read`)).toBe(true)
    await expect(page.getByText('售前最新消息 #12：下单后自动发放授权')).toBeVisible()

    await page.getByTestId('presales-composer-input').fill('桌面三栏售前消息验证')
    await page.getByTestId('presales-composer-send').click()
    await expect.poll(() => preSalesSendPayloads.length).toBe(1)
    expect(preSalesSendPayloads[0]).toMatchObject({ body: '桌面三栏售前消息验证', aiDisclosureVersion: '1.2' })
    const workspaceMainLock = await page.evaluate(() => {
      const main = document.querySelector('main')
      return {
        scrollTop: main?.scrollTop ?? -1,
        overflowDelta: main ? main.scrollHeight - main.clientHeight : -1,
      }
    })
    expect(workspaceMainLock.scrollTop, 'Desktop workspace <main> must never programmatically scroll').toBe(0)
    expect(workspaceMainLock.overflowDelta, 'Desktop workspace <main> must have zero .sr-only/child overflow').toBeLessThanOrEqual(2)

    // 5. 1100x800 (1024-1279px) 2-column + collapsible context drawer + deep link `?productId=202` + draft survival across resize!
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.goto(`/pre-sales/${convNo}?productId=202`)
    await expect(page.getByTestId('support-workspace-layout')).toHaveAttribute('data-workspace-columns', '2')
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)
    await expect(page.getByTestId('presales-switch-product-confirm')).toHaveCount(1)

    await page.getByTestId('presales-composer-input').fill('跨断点保留草稿验证')
    await page.getByTestId('support-inbox-search').fill('星河')
    await page.getByTestId('support-inbox-search').press('Enter')
    expect(page.url()).toContain('?productId=202')

    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    await expect(page.getByTestId('presales-switch-product-confirm')).toHaveCount(1)

    // Esc closes drawer cleanly
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)

    // Re-open drawer, resize 1100 -> 1280 -> 1100: drawer auto-closes on 1280, stays closed on 1100, draft survives!
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect(page.getByTestId('presales-composer-input')).toHaveValue('跨断点保留草稿验证')

    await page.setViewportSize({ width: 1100, height: 800 })
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.getByTestId('presales-composer-input')).toHaveValue('跨断点保留草稿验证')

    // 6. P0-15 cross-account isolation inside 1100x800 workspace with context drawer open
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toContainText('MN-PR6-ORD-99')

    activeUser = userB
    const drawerCountNextFrame = await page.evaluate(async ({ token, user, sessionId }) => {
      const prev = localStorage.getItem('monexus-auth')
      const next = JSON.stringify({ state: { accessToken: token, user, sessionId, isLoggedIn: true }, version: 0 })
      localStorage.setItem('monexus-auth', next)
      window.dispatchEvent(new StorageEvent('storage', { key: 'monexus-auth', oldValue: prev, newValue: next, storageArea: localStorage }))
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
      return document.body.querySelectorAll('[data-testid="workspace-context-drawer"]').length
    }, { token: fakeTokenB, user: userB, sessionId: 'pr6-buyer-b' })

    expect(drawerCountNextFrame, 'P0-15: open workspace drawer must unmount synchronously with zero 190ms exit leakage').toBe(0)
    await expect(page.locator('body')).not.toContainText('MN-PR6-ORD-99')
    await expect(page).toHaveURL(/\/login$/)

    // Account B opening Account A's ticket URL sees empty rail + not-found (zero cross-account leakage)
    await page.evaluate(({ token, user, sessionId }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, sessionId, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeTokenB, user: userB, sessionId: 'pr6-buyer-b' })
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('body')).not.toContainText('MN-PR6-ORD-99')

    // 7. Mobile (390x844) single-column /support & full-screen immersive pre-sales chat stay intact!
    activeUser = userA
    await page.evaluate(({ token, user, sessionId }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, sessionId, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeTokenA, user: userA, sessionId: 'pr6-buyer-a' })
    await page.setViewportSize({ width: 390, height: 844 })
    const callsBeforeMobileBlank = detailAndReadCalls.length
    await page.goto('/support')
    await expect(page.getByTestId('support-im-list')).toBeVisible()
    await expect(page.getByTestId('support-workspace-layout')).toHaveCount(0)
    await expect(page.getByTestId('support-workspace-empty')).toHaveCount(0)
    expect(detailAndReadCalls.length).toBe(callsBeforeMobileBlank)

    await page.locator('[data-inbox-key="pre_sales:701"] a').click()
    await expect(page).toHaveURL(new RegExp(`/pre-sales/${convNo}$`))
    await expect(page.getByTestId('presales-mobile-appbar')).toBeVisible()
    await expect(page.getByTestId('app-navbar')).toHaveCount(0)
    const mobileComposerBox = await page.getByTestId('presales-composer-input').boundingBox()
    expect(mobileComposerBox).not.toBeNull()
    expect(mobileComposerBox!.y + mobileComposerBox!.height).toBeLessThanOrEqual(844)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 6 R2: short-screen desktop reachability with important announcement, multi-pane revocation sync, modal-occluded /read gate, zero-to-unread rail anchor stability, and drawer lifecycle guards', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 600 } })
  const page = await ctx.newPage()

  const buildJwt = (userId: number, sid: string) => {
    const payload = Buffer.from(
      JSON.stringify({ userId, role: 'user', sid, exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url')
    return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`
  }
  const token = buildJwt(99611, 'pr6-r2-buyer')
  const user = {
    id: 99611,
    username: 'pr6_r2_buyer',
    email: 'pr6-r2@test.local',
    nickname: 'PR6复审买家',
    role: 'user',
    points: 500,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }

  const baseTs = Date.parse('2026-12-24T09:00:00.000Z')
  const ticketNo = 'TK-PR6R2-001'
  const convNo = 'MNPS-PR6R2-001'
  const long80Subject = '超长八十字售后工单标题测试用于验证短屏桌面工作台在重要平台公告与AI合规告知同时存在时不会压缩消息列表高度也不会将发送按钮裁出可视区域八十字满格'
  const longServiceHours = '周一至周五 08:30-23:30，周末与法定节假日 09:00-22:00，晚间值班响应不超过 30 分钟，如遇高峰期请耐心等待店铺人工客服顺序接待'

  let showAnnouncement = true
  let unreadMode: 'zero' | 'multi' = 'zero'
  let injectUnreadArrivals = false
  let injectPreSalesMsg13 = false
  let ticketSubject = long80Subject
  let ticketServiceHours = longServiceHours
  let revokeMode: 'none' | 'ticket_handoff_404' | 'presales_product_404' | 'presales_switch_404' | 'presales_read_404' | 'inbox_404' = 'none'
  const ticketSends: Array<Record<string, unknown>> = []
  const preSalesSends: Array<Record<string, unknown>> = []
  const preSalesReadIds: number[] = []
  let preSalesDetailGets = 0

  const ticketMessages = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message' as const,
    author: idx % 2 === 0 ? ('requester' as const) : ('merchant' as const),
    senderType: idx % 2 === 0 ? ('human' as const) : ('ai' as const),
    body: idx === 11 ? '短屏工单最新正文 #12：请直接核验此条消息是否完整可见' : `短屏工单历史消息 #${idx + 1}`,
    eventCode: null,
    createdAt: new Date(baseTs - (12 - idx) * 60_000).toISOString(),
    attachments: [],
  }))

  const basePreSalesMessages = Array.from({ length: 12 }, (_, idx) => ({
    id: idx + 1,
    kind: 'message' as const,
    author: idx % 2 === 0 ? ('buyer' as const) : ('merchant' as const),
    senderType: idx % 2 === 0 ? ('human' as const) : ('ai' as const),
    authorDisplayName: idx % 2 === 0 ? 'PR6复审买家' : '星河严选 · AI 客服',
    body: idx === 11 ? '短屏售前最新正文 #12：确认可视裁剪与发送按钮命中' : `短屏售前历史消息 #${idx + 1}`,
    eventCode: null,
    contextProductIdSnapshot: 100,
    contextProduct: null,
    aiDisclosureVersion: idx % 2 === 0 ? '1.2' : null,
    knowledgeVersionId: null,
    createdAt: new Date(baseTs - (12 - idx) * 60_000).toISOString(),
  }))

  const makeRailRow = (idx: number, tsMs: number) => ({
    key: `support:${800 + idx}`,
    sourceType: 'support',
    sourceId: 800 + idx,
    channel: 'after_sales',
    businessNo: idx === 0 ? ticketNo : `TK-PR6R2-${String(idx + 1).padStart(3, '0')}`,
    routePath: `/support/${idx === 0 ? ticketNo : `TK-PR6R2-${String(idx + 1).padStart(3, '0')}`}`,
    title: idx === 0 ? '星河严选' : `锚点校验店铺 #${idx}`,
    subtitle: idx === 0 ? ticketSubject : `历史售后 #${idx}`,
    merchantId: 88,
    merchantName: idx === 0 ? '星河严选' : `锚点校验店铺 #${idx}`,
    merchantAvatarUrl: null,
    requesterRole: 'user',
    category: 'delivery',
    subject: idx === 0 ? ticketSubject : `历史售后 #${idx}`,
    order: { id: 8800 + idx, orderNo: idx === 0 ? 'MN-R2-ORD-88' : `MN-R2-ORD-${idx}`, productName: '高速节点包' },
    sourceProduct: null,
    status: 'open',
    receptionStatus: 'ai_replied',
    escalatedAt: null,
    closedAt: null,
    graceCloseAt: null,
    createdAt: new Date(tsMs - 300_000).toISOString(),
    lastVisibleActivityAt: new Date(tsMs).toISOString(),
    unreadCount: 0,
    lastMessage: {
      id: 800 + idx,
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      preview: `锚点预览 #${idx}`,
      hasAttachments: false,
      createdAt: new Date(tsMs).toISOString(),
    },
    readByCounterparty: null,
  })

  const makePreSalesRailRow = (tsMs: number) => ({
    key: 'pre_sales:899',
    sourceType: 'pre_sales',
    sourceId: 899,
    channel: 'pre_sales',
    businessNo: convNo,
    routePath: `/pre-sales/${convNo}`,
    title: '星河严选',
    subtitle: '高速企业专线',
    merchantId: 88,
    merchantName: '星河严选',
    merchantAvatarUrl: null,
    requesterRole: null,
    category: null,
    subject: null,
    order: null,
    sourceProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
    status: 'open',
    receptionStatus: 'ai_replied',
    escalatedAt: null,
    closedAt: null,
    graceCloseAt: null,
    createdAt: new Date(tsMs - 300_000).toISOString(),
    lastVisibleActivityAt: new Date(tsMs).toISOString(),
    unreadCount: 0,
    lastMessage: {
      id: 899,
      kind: 'message',
      author: 'merchant',
      senderType: 'ai',
      preview: '支持企业专线自动开通',
      hasAttachments: false,
      createdAt: new Date(tsMs).toISOString(),
    },
    readByCounterparty: null,
  })

  const currentUnreadSummary = () =>
    unreadMode === 'zero'
      ? { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 }
      : { preSalesUnread: 12, afterSalesUnread: 105, platformTicketUnread: 3, totalUnread: 120 }

  try {
    await page.addInitScript(({ tok, usr, sid }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: tok, user: usr, sessionId: sid, isLoggedIn: true }, version: 0 }),
      )
    }, { tok: token, usr: user, sid: 'pr6-r2-buyer' })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: user })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: token, user } })
      if (p === '/api/announcements' || p === '/api/announcements/active') {
        return route.fulfill({
          json: showAnnouncement
            ? [{
                id: 901,
                version: 1,
                title: '平台重要维护公告：今晚 23:00 进行例行网络优化，届时充值接口将短时维护 5 分钟',
                content: '重要维护通知正文',
                presentation: 'important',
                publishedAt: new Date(baseTs).toISOString(),
                expiresAt: null,
                readAt: null,
                acknowledgedAt: null,
              }]
            : [],
        })
      }
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/products/202' && req.method() === 'GET') {
        return route.fulfill({
          json: { id: 202, name: '同店旗舰企业版', imageUrl: null, price: 1680, merchant: { id: 88, name: '星河严选' } },
        })
      }
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: currentUnreadSummary() })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        if (revokeMode === 'inbox_404') {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '收件箱权限已失效' } } })
        }
        const rows = [
          ...(injectUnreadArrivals
            ? [{
                ...makeRailRow(99, baseTs + 120_000),
                key: 'support:991',
                sourceId: 991,
                businessNo: 'TK-ARRIVAL-1',
                routePath: '/support/TK-ARRIVAL-1',
                title: '首条未读新会话',
                unreadCount: 1,
              }]
            : []),
          makeRailRow(0, baseTs),
          makePreSalesRailRow(baseTs - 10_000),
          ...Array.from({ length: 16 }, (_, idx) => makeRailRow(idx + 1, baseTs - (idx + 2) * 30_000)),
        ]
        return route.fulfill({
          json: {
            items: rows.slice(0, 20),
            nextCursor: null,
            hasMore: false,
            unreadSummary: currentUnreadSummary(),
          },
        })
      }

      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: ticketSubject,
            status: 'open',
            order: { id: 8800, orderNo: 'MN-R2-ORD-88' },
            merchantName: '星河严选',
            createdAt: new Date(baseTs - 300_000).toISOString(),
            lastActivityAt: new Date(baseTs).toISOString(),
            lastVisibleActivityAt: new Date(baseTs).toISOString(),
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: new Date(baseTs - 600_000).toISOString(),
            firstRespondedAt: new Date(baseTs - 200_000).toISOString(),
            receptionStatus: 'ai_replied',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: ticketServiceHours,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: ticketMessages,
          },
        })
      }
      if (p === `/api/support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 12, lastReadAt: new Date(baseTs + 1000).toISOString() } })
      }
      if (p === `/api/support/tickets/${ticketNo}/handoff` && req.method() === 'POST') {
        if (revokeMode === 'ticket_handoff_404') {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '该工单已失效' } } })
        }
        return route.fulfill({ status: 200, json: { ticketNo } })
      }
      if (p === `/api/support/tickets/${ticketNo}/messages` && req.method() === 'POST') {
        const contentType = req.headers()['content-type'] ?? ''
        let body = ''
        let aiDisclosureVersion: string | undefined
        if (contentType.includes('application/json')) {
          const payload = req.postDataJSON() as { body?: string; aiDisclosureVersion?: string }
          body = payload.body ?? ''
          aiDisclosureVersion = payload.aiDisclosureVersion
        } else {
          const raw = req.postData() ?? ''
          body = raw.match(/name="body"\r\n\r\n([\s\S]*?)\r\n--/)?.[1] ?? '短屏回复'
          aiDisclosureVersion = raw.match(/name="aiDisclosureVersion"\r\n\r\n([\s\S]*?)\r\n--/)?.[1]
        }
        ticketSends.push({ body, aiDisclosureVersion })
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: ticketSubject,
            status: 'open',
            order: { id: 8800, orderNo: 'MN-R2-ORD-88' },
            merchantName: '星河严选',
            createdAt: new Date(baseTs - 300_000).toISOString(),
            lastActivityAt: new Date(baseTs + 10_000).toISOString(),
            lastVisibleActivityAt: new Date(baseTs + 10_000).toISOString(),
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: new Date(baseTs - 600_000).toISOString(),
            firstRespondedAt: new Date(baseTs - 200_000).toISOString(),
            receptionStatus: 'ai_replied',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: ticketServiceHours,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: [
              ...ticketMessages,
              {
                id: 13,
                kind: 'message',
                author: 'requester',
                senderType: 'human',
                body,
                eventCode: null,
                createdAt: new Date(baseTs + 10_000).toISOString(),
                attachments: [],
              },
            ],
          },
        })
      }

      if (p === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        preSalesDetailGets += 1
        const msgs = injectPreSalesMsg13
          ? [
              ...basePreSalesMessages,
              {
                id: 13,
                kind: 'message' as const,
                author: 'merchant' as const,
                senderType: 'human' as const,
                authorDisplayName: '星河严选 · 客服',
                body: '抽屉遮挡期间到达的消息 #13',
                eventCode: null,
                contextProductIdSnapshot: 100,
                contextProduct: null,
                aiDisclosureVersion: null,
                knowledgeVersionId: null,
                createdAt: new Date(baseTs + 15_000).toISOString(),
              },
            ]
          : basePreSalesMessages
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
            sourceProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: longServiceHours,
            unreadCount: 0,
            lastActivityAt: msgs[msgs.length - 1].createdAt,
            lastVisibleActivityAt: msgs[msgs.length - 1].createdAt,
            createdAt: new Date(baseTs - 300_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 2,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: msgs,
          },
        })
      }
      if (p === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        if (revokeMode === 'presales_read_404') {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } })
        }
        const payload = req.postDataJSON() as { lastReadMessageId?: number }
        if (typeof payload.lastReadMessageId === 'number') preSalesReadIds.push(payload.lastReadMessageId)
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: payload.lastReadMessageId ?? 12, lastReadAt: new Date(baseTs + 2000).toISOString() } })
      }
      if (p === `/api/pre-sales/${convNo}/context-product` && req.method() === 'POST') {
        if (revokeMode === 'presales_product_404') {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '商品不存在或不属于当前店铺' } } })
        }
        if (revokeMode === 'presales_switch_404') {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } })
        }
        return route.fulfill({ status: 200, json: {} })
      }
      if (p === `/api/pre-sales/${convNo}/messages` && req.method() === 'POST') {
        const payload = req.postDataJSON() as Record<string, unknown>
        preSalesSends.push(payload)
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河严选',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
            sourceProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: longServiceHours,
            unreadCount: 0,
            lastActivityAt: new Date(baseTs + 25_000).toISOString(),
            lastVisibleActivityAt: new Date(baseTs + 25_000).toISOString(),
            createdAt: new Date(baseTs - 300_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 3,
            peerReadReceipt: { lastReadMessageId: 11 },
            messages: basePreSalesMessages,
          },
        })
      }

      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    const waitForLayoutSettle = async () => {
      await page.evaluate(async () => {
        const anims = document.getAnimations?.() ?? []
        await Promise.all(
          anims
            .filter((anim) => anim.playState === 'running')
            .map((anim) => anim.finished.catch(() => {})),
        )
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      })
    }

    // 1. P1-01: Short-screen desktop WITH real important AnnouncementBanner + 80-char subject + long service hours!
    for (const vp of [
      { width: 1280, height: 600, label: 'ticket-1280x600-80char' },
      { width: 1024, height: 640, label: 'ticket-1024x640-80char-longhours' },
      { width: 1024, height: 600, label: 'ticket-1024x600-80char-longhours' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto(`/support/${ticketNo}`)
      await expect(page.getByText('平台重要维护公告')).toBeVisible()
      await expect(page.getByTestId('support-ticket-page')).toBeVisible()
      await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
      await waitForLayoutSettle()

      const geom = await page.evaluate(() => {
        const scroller = document.querySelector('[data-testid="support-message-list"]') as HTMLElement | null
        const items = scroller?.querySelectorAll('li')
        const last = items && items.length > 0 ? items[items.length - 1] : null
        const sRect = scroller?.getBoundingClientRect()
        const lRect = last?.getBoundingClientRect()
        const clippedTop = sRect && lRect ? Math.max(sRect.top, lRect.top, 0) : 0
        const clippedBottom = sRect && lRect ? Math.min(sRect.bottom, lRect.bottom, window.innerHeight) : 0
        return {
          scrollerH: sRect?.height ?? 0,
          visibleMsgH: Math.max(0, clippedBottom - clippedTop),
        }
      })
      expect(geom.scrollerH, `${vp.label}: message list height >= 160px`).toBeGreaterThanOrEqual(159.5)
      expect(geom.visibleMsgH, `${vp.label}: latest message visibly intersects scroller & viewport`).toBeGreaterThanOrEqual(20)

      // Real reply fill & click hit-test (verifies Send button is reachable & clickable while AI disclosure stays visible)
      const sendsBefore = ticketSends.length
      await page.getByLabel('回复内容').fill(`短屏发送-${vp.label}`)
      const sendBtn = page.getByRole('button', { name: '发送回复' })
      await sendBtn.scrollIntoViewIfNeeded()
      await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeInViewport()
      await sendBtn.click()
      await expect.poll(() => ticketSends.length).toBe(sendsBefore + 1)
      expect(ticketSends[ticketSends.length - 1]).toEqual({ body: `短屏发送-${vp.label}`, aiDisclosureVersion: '1.2' })
    }

    // Short-screen pre-sales 1024x600 with important announcement + product switch card + 3-line draft!
    await page.setViewportSize({ width: 1024, height: 600 })
    await page.goto(`/pre-sales/${convNo}?productId=202`)
    await expect(page.getByText('平台重要维护公告')).toBeVisible()
    await expect(page.getByTestId('presales-switch-product-card')).toBeVisible()
    await waitForLayoutSettle()
    await page.getByTestId('presales-composer-input').fill('第一行草稿\n第二行草稿\n第三行草稿')

    const psGeom = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="presales-message-list"]') as HTMLElement | null
      const items = scroller?.querySelectorAll('li')
      const last = items && items.length > 0 ? items[items.length - 1] : null
      const sRect = scroller?.getBoundingClientRect()
      const lRect = last?.getBoundingClientRect()
      const clippedTop = sRect && lRect ? Math.max(sRect.top, lRect.top, 0) : 0
      const clippedBottom = sRect && lRect ? Math.min(sRect.bottom, lRect.bottom, window.innerHeight) : 0
      return {
        scrollerH: sRect?.height ?? 0,
        visibleMsgH: Math.max(0, clippedBottom - clippedTop),
      }
    })
    expect(psGeom.scrollerH, 'presales-1024x600: message list height >= 160px').toBeGreaterThanOrEqual(159.5)
    expect(psGeom.visibleMsgH, 'presales-1024x600: latest message visibly intersects viewport').toBeGreaterThanOrEqual(20)

    const psSendBtn = page.getByTestId('presales-composer-send')
    await psSendBtn.scrollIntoViewIfNeeded()
    await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeInViewport()
    await psSendBtn.click()
    await expect.poll(() => preSalesSends.length).toBe(1)
    expect(preSalesSends[0]).toMatchObject({ aiDisclosureVersion: '1.2' })

    // 2. P1-04: Zero-unread -> multi-channel unread badges MUST NOT shift rail scroll container or anchor row (1100px & 1280px)!
    showAnnouncement = false
    for (const width of [1100, 1280]) {
      unreadMode = 'zero'
      injectUnreadArrivals = false
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/support')
      await expect(page.getByTestId('support-im-list')).toBeVisible()
      // Wait for lazy desktop navbar avatar + initial entrance animations before baseline geometry snapshot.
      await expect(page.getByTestId('navbar-avatar-trigger')).toBeVisible()
      await waitForLayoutSettle()

      const railScroll = page.getByTestId('support-workspace-rail-scroll')
      await railScroll.evaluate((el) => { el.scrollTop = 350 })
      await expect.poll(() => railScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
      const anchor = page.locator('[data-inbox-key="support:807"]')
      await expect(anchor).toBeVisible()
      const beforeGeom = await page.evaluate(() => {
        const railCard = document.querySelector('[data-testid="support-page"]')
        const railScroller = document.querySelector('[data-testid="support-workspace-rail-scroll"]')
        const anchorEl = document.querySelector('[data-inbox-key="support:807"]')
        const cardTop = railCard?.getBoundingClientRect().top ?? 0
        const railTop = railScroller?.getBoundingClientRect().top ?? 0
        return {
          railHeaderH: railTop - cardTop,
          railTop,
          anchorTop: anchorEl?.getBoundingClientRect().top ?? 0,
        }
      })

      unreadMode = 'multi'
      injectUnreadArrivals = true
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect(page.getByTestId('support-inbox-new-pill')).toBeVisible({ timeout: 5_000 })
      await expect(page.getByTestId('support-all-unread')).toHaveText('99+')
      await expect(page.getByTestId('support-presales-unread')).toHaveText('12')
      await expect(page.getByTestId('support-aftersales-unread')).toHaveText('99+')
      await expect(page.getByTestId('support-platform-unread')).toHaveText('3')

      const afterGeom = await page.evaluate(() => {
        const railCard = document.querySelector('[data-testid="support-page"]')
        const railScroller = document.querySelector('[data-testid="support-workspace-rail-scroll"]')
        const anchorEl = document.querySelector('[data-inbox-key="support:807"]')
        const cardTop = railCard?.getBoundingClientRect().top ?? 0
        const railTop = railScroller?.getBoundingClientRect().top ?? 0
        const tabs = Array.from(document.querySelectorAll('[role="tablist"][aria-label="我的咨询频道"] [role="tab"]'))
        const clippedTabCount = tabs.filter((tab) => {
          const label = tab.querySelector('span')
          return Boolean(label && label.scrollWidth > label.clientWidth + 1)
        }).length
        return {
          railHeaderH: railTop - cardTop,
          railTop,
          anchorTop: anchorEl?.getBoundingClientRect().top ?? 0,
          clippedTabCount,
        }
      })
      expect(Math.abs(afterGeom.railHeaderH - beforeGeom.railHeaderH), `P1-04 (${width}px): rail header box height invariant`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(afterGeom.railTop - beforeGeom.railTop), `P1-04 (${width}px): rail top viewport Y invariant`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(afterGeom.anchorTop - beforeGeom.anchorTop), `P1-04 (${width}px): anchor screen Y shift <= 1.5px`).toBeLessThanOrEqual(1.5)
      expect(afterGeom.clippedTabCount, `P1-04 (${width}px): zero clipped channel labels with 4 unread badges`).toBe(0)
    }

    // 3. P1-03 + P2-01 + P2-02 + P2-03 on 1100x800 pre-sales with ?productId=202
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.goto(`/pre-sales/${convNo}?productId=202`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect.poll(() => preSalesReadIds.includes(12)).toBe(true)

    // P2-02: Re-clicking active row keeps ?productId=202 and typed draft!
    await page.getByTestId('presales-composer-input').fill('重复点击保留草稿')
    await page.locator('[data-inbox-key="pre_sales:899"] a').click()
    expect(page.url()).toContain('?productId=202')
    await expect(page.getByTestId('presales-composer-input')).toHaveValue('重复点击保留草稿')
    await expect(page.getByTestId('presales-switch-product-confirm')).toHaveCount(1)

    // P1-03 + P2-03: Open drawer -> inject msg #13 -> ZERO /read while occluded; press Escape -> ZERO duplicate confirm button during 190ms exit; after close -> /read #13 commits!
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()

    injectPreSalesMsg13 = true
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByText('抽屉遮挡期间到达的消息 #13')).toBeAttached({ timeout: 5_000 })
    await page.waitForTimeout(200)
    expect(preSalesReadIds.includes(13), 'P1-03: occluded drawer must NOT advance /read to #13').toBe(false)

    // Install live MutationObserver to verify max simultaneous switch-confirm count is strictly 1 during Escape exit!
    await page.evaluate(() => {
      const w = window as unknown as { __maxSwitchBtns?: number; __switchObs?: MutationObserver }
      const sample = () => document.querySelectorAll('[data-testid="presales-switch-product-confirm"]').length
      w.__maxSwitchBtns = sample()
      w.__switchObs?.disconnect()
      w.__switchObs = new MutationObserver(() => {
        w.__maxSwitchBtns = Math.max(w.__maxSwitchBtns ?? 0, sample())
      })
      w.__switchObs.observe(document.body, { childList: true, subtree: true })
    })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.getByTestId('presales-switch-product-confirm')).toHaveCount(1)
    const maxSwitchBtns = await page.evaluate(() => {
      const w = window as unknown as { __maxSwitchBtns?: number; __switchObs?: MutationObserver }
      w.__switchObs?.disconnect()
      return w.__maxSwitchBtns ?? 0
    })
    expect(maxSwitchBtns, 'P2-03: zero duplicate switch-product buttons during 190ms exit animation').toBe(1)
    await expect.poll(() => preSalesReadIds.includes(13), { timeout: 5_000 }).toBe(true)

    // P2-01: Downward resize 1100 -> 900 -> 390 -> 900 -> 1100 clears drawer and preserves draft!
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    await page.setViewportSize({ width: 900, height: 800 })
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.setViewportSize({ width: 900, height: 800 })
    await page.setViewportSize({ width: 1100, height: 800 })
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.getByTestId('presales-composer-input')).toHaveValue('重复点击保留草稿')

    // 4. P1-02: Multi-pane access revocation synchronization!
    // 4a) Product-only 404 keeps conversation open and re-verifies detail
    const getsBeforeProduct404 = preSalesDetailGets
    revokeMode = 'presales_product_404'
    await page.getByTestId('presales-switch-product-confirm').click()
    await expect.poll(() => preSalesDetailGets).toBeGreaterThan(getsBeforeProduct404)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.locator('[data-inbox-key="pre_sales:899"]')).toHaveCount(1)

    // 4b) Conversation 404 on switch product evicts chat, open drawer, AND left rail row synchronously!
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    revokeMode = 'presales_switch_404'
    await page.getByTestId('presales-switch-product-confirm').click()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible()
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="pre_sales:899"]')).toHaveCount(0)

    // 4c) Ticket handoff 404 evicts ticket, open drawer, AND left rail row!
    revokeMode = 'none'
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:800"]')).toHaveCount(1)
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    revokeMode = 'ticket_handoff_404'
    await page.getByTestId('support-handoff').click()
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:800"]')).toHaveCount(0)

    // 4d) Inbox 404 evicts left rail AND active ticket + open drawer!
    revokeMode = 'none'
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await page.getByTestId('workspace-context-drawer-toggle').click()
    await expect(page.getByTestId('workspace-context-drawer')).toBeVisible()
    revokeMode = 'inbox_404'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('workspace-context-drawer')).toHaveCount(0)
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)
  } finally {
    await ctx.close()
  }
})

test('Phase 2 PR 6 R3: inbox revocation stays sticky across resyncs, revoked rows survive 1280->900->1280 remount, and pre-sales reconcile 404 evicts all panes', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()

  const userProfile = {
    id: 6303,
    email: 'pr6-r3@test.local',
    nickname: '权限收口复测买家',
    role: 'user',
    status: 'active',
    points: 600,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6303, role: 'user', sid: 'sid-pr6-r3', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const baseTs = Date.UTC(2026, 11, 25, 5, 0, 0)
  const ticketNo = 'MNTK-PR6-R3-01'
  const convNo = 'MNPS-PR6-R3-01'

  const staticInboxItems = [
    {
      key: 'support:901',
      sourceType: 'support',
      sourceId: 901,
      channel: 'after_sales',
      businessNo: ticketNo,
      routePath: `/support/${ticketNo}`,
      title: '星河严选',
      subtitle: 'PR6 R3 工单',
      merchantId: 88,
      merchantName: '星河严选',
      merchantAvatarUrl: null,
      requesterRole: 'user',
      category: 'delivery',
      subject: 'PR6 R3 工单',
      order: { id: 9010, orderNo: 'MN-R3-ORD-01', productName: '企业节点月卡' },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'ai_replied',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: new Date(baseTs - 300_000).toISOString(),
      lastVisibleActivityAt: new Date(baseTs).toISOString(),
      unreadCount: 1,
      lastMessage: {
        id: 12,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: '初始工单消息 #12',
        hasAttachments: false,
        createdAt: new Date(baseTs).toISOString(),
      },
      readByCounterparty: null,
    },
    {
      key: 'pre_sales:902',
      sourceType: 'pre_sales',
      sourceId: 902,
      channel: 'pre_sales',
      businessNo: convNo,
      routePath: `/pre-sales/${convNo}`,
      title: '星河严选',
      subtitle: '高速企业专线',
      merchantId: 88,
      merchantName: '星河严选',
      merchantAvatarUrl: null,
      requesterRole: null,
      category: null,
      subject: null,
      order: null,
      sourceProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
      status: 'open',
      receptionStatus: 'ai_replied',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: new Date(baseTs - 400_000).toISOString(),
      lastVisibleActivityAt: new Date(baseTs - 10_000).toISOString(),
      unreadCount: 1,
      lastMessage: {
        id: 12,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: '初始售前消息 #12',
        hasAttachments: false,
        createdAt: new Date(baseTs - 10_000).toISOString(),
      },
      readByCounterparty: null,
    },
  ]

  let inbox404 = false
  let inboxDelayMs = 0
  let ticketDetail404 = false
  let ticketInjectMsg13 = false
  let ticketDetailGets = 0
  const ticketReadIds: number[] = []

  let preSalesDetail404 = false
  let preSalesDetail503 = false
  let preSalesAiEnabled = true
  let preSalesInjectMsg13 = false
  let preSalesSendMode: '503' | '409' = '503'
  let preSalesDetailGets = 0
  const preSalesReadIds: number[] = []

  const buildTicketPayload = () => {
    const messages = [
      {
        id: 11,
        kind: 'message' as const,
        author: 'requester' as const,
        senderType: 'human' as const,
        body: '请问订单发货状态？',
        eventCode: null,
        createdAt: new Date(baseTs - 60_000).toISOString(),
        attachments: [],
      },
      {
        id: 12,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        body: '初始工单消息 #12',
        eventCode: null,
        createdAt: new Date(baseTs).toISOString(),
        attachments: [],
      },
      ...(ticketInjectMsg13
        ? [{
            id: 13,
            kind: 'message' as const,
            author: 'merchant' as const,
            senderType: 'human' as const,
            body: '工单新消息 #13',
            eventCode: null,
            createdAt: new Date(baseTs + 10_000).toISOString(),
            attachments: [],
          }]
        : []),
    ]
    return {
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: 'PR6 R3 工单',
      status: 'open',
      order: { id: 9010, orderNo: 'MN-R3-ORD-01' },
      merchantName: '星河严选',
      createdAt: new Date(baseTs - 300_000).toISOString(),
      lastActivityAt: messages[messages.length - 1].createdAt,
      lastVisibleActivityAt: messages[messages.length - 1].createdAt,
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      escalatedAt: null,
      firstResponseDueAt: new Date(baseTs - 600_000).toISOString(),
      firstRespondedAt: new Date(baseTs - 200_000).toISOString(),
      receptionStatus: 'ai_replied',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-22:00',
      peerReadReceipt: { lastReadMessageId: 11 },
      messages,
    }
  }

  const buildPreSalesPayload = () => {
    const messages = [
      {
        id: 11,
        kind: 'message' as const,
        author: 'buyer' as const,
        senderType: 'human' as const,
        authorDisplayName: '权限收口复测买家',
        body: '咨询企业专线',
        eventCode: null,
        contextProductIdSnapshot: 100,
        contextProduct: null,
        aiDisclosureVersion: '1.2',
        knowledgeVersionId: null,
        createdAt: new Date(baseTs - 60_000).toISOString(),
      },
      {
        id: 12,
        kind: 'message' as const,
        author: 'merchant' as const,
        senderType: 'human' as const,
        authorDisplayName: '星河严选 · 客服',
        body: '初始售前消息 #12',
        eventCode: null,
        contextProductIdSnapshot: 100,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: new Date(baseTs - 10_000).toISOString(),
      },
      ...(preSalesInjectMsg13
        ? [{
            id: 13,
            kind: 'message' as const,
            author: 'merchant' as const,
            senderType: 'human' as const,
            authorDisplayName: '星河严选 · 客服',
            body: '售前新消息 #13',
            eventCode: null,
            contextProductIdSnapshot: 100,
            contextProduct: null,
            aiDisclosureVersion: null,
            knowledgeVersionId: null,
            createdAt: new Date(baseTs + 15_000).toISOString(),
          }]
        : []),
    ]
    return {
      conversationNo: convNo,
      merchantId: 88,
      merchantName: '星河严选',
      merchantStatus: 'active',
      sourceType: 'product',
      initialProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
      sourceProduct: { id: 100, name: '高速企业专线', imageUrl: null, price: 880 },
      status: 'open',
      storedStatus: 'open',
      closeReason: null,
      closedAt: null,
      graceCloseAt: null,
      receptionStatus: preSalesAiEnabled ? 'ai_replied' : 'human_active',
      serviceHoursText: '每日 09:00-22:00',
      unreadCount: 0,
      lastActivityAt: messages[messages.length - 1].createdAt,
      lastVisibleActivityAt: messages[messages.length - 1].createdAt,
      createdAt: new Date(baseTs - 400_000).toISOString(),
      aiEnabled: preSalesAiEnabled,
      aiDisclosureVersion: preSalesAiEnabled ? '1.2' : null,
      buyerMessageEpoch: 2,
      peerReadReceipt: { lastReadMessageId: 11 },
      messages,
    }
  }

  const dispatchVisible = async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements') return route.fulfill({ json: [] })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 2 } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        if (inboxDelayMs > 0) {
          await new Promise((r) => setTimeout(r, inboxDelayMs))
        }
        if (inbox404) {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '无权访问客服消息列表' } } })
        }
        return route.fulfill({
          json: {
            items: staticInboxItems,
            nextCursor: null,
            hasMore: false,
            unreadSummary: { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 2 },
          },
        })
      }
      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        ticketDetailGets += 1
        if (ticketDetail404) {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '工单不存在或无权查看' } } })
        }
        return route.fulfill({ json: buildTicketPayload() })
      }
      if (p === `/api/support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        const payload = req.postDataJSON() as { lastReadMessageId?: number }
        if (typeof payload.lastReadMessageId === 'number') ticketReadIds.push(payload.lastReadMessageId)
        return route.fulfill({ json: { ticketNo, lastReadMessageId: payload.lastReadMessageId ?? 12, lastReadAt: new Date(baseTs + 1000).toISOString() } })
      }
      if (p === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        preSalesDetailGets += 1
        if (preSalesDetail404) {
          return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '售前会话不存在或无权查看' } } })
        }
        if (preSalesDetail503) {
          return route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: '服务暂不可用' } } })
        }
        return route.fulfill({ json: buildPreSalesPayload() })
      }
      if (p === `/api/pre-sales/${convNo}/read` && req.method() === 'POST') {
        const payload = req.postDataJSON() as { lastReadMessageId?: number }
        if (typeof payload.lastReadMessageId === 'number') preSalesReadIds.push(payload.lastReadMessageId)
        return route.fulfill({ json: { conversationNo: convNo, lastReadMessageId: payload.lastReadMessageId ?? 12, lastReadAt: new Date(baseTs + 1000).toISOString() } })
      }
      if (p === `/api/pre-sales/${convNo}/messages` && req.method() === 'POST') {
        if (preSalesSendMode === '409') {
          return route.fulfill({ status: 409, json: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: '幂等键冲突' } } })
        }
        return route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: '服务暂不可用' } } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled ${p}` } } })
    })

    // 1. P1-R2-01 (Ticket): inbox 404 stays sticky across subsequent visibilitychange even while detail GET returns 200 with #13!
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.getByTestId('support-ticket-right-rail')).toBeVisible()
    await expect.poll(() => ticketReadIds.includes(12)).toBe(true)

    inbox404 = true
    await dispatchVisible()
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('support-ticket-right-rail')).toHaveCount(0)
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    const ticketGetsAfterRevoke = ticketDetailGets
    ticketInjectMsg13 = true
    await dispatchVisible()
    await page.waitForTimeout(300)
    expect(ticketDetailGets, 'P1-R2-01 ticket: zero detail GET while inbox remains revoked').toBe(ticketGetsAfterRevoke)
    expect(ticketReadIds.includes(13), 'P1-R2-01 ticket: zero /read #13 while inbox remains revoked').toBe(false)
    await expect(page.getByTestId('support-ticket-page')).toHaveCount(0)
    await expect(page.getByTestId('support-ticket-right-rail')).toHaveCount(0)
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    // Explicit inbox recovery via left-rail Retry restores all 3 panes and advances /read to #13.
    inbox404 = false
    await page.getByTestId('support-workspace-rail').getByRole('button', { name: '重试' }).click()
    await expect(page.getByTestId('support-im-list')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('support-ticket-page')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('support-ticket-right-rail')).toBeVisible()
    await expect.poll(() => ticketReadIds.includes(13), { timeout: 5_000 }).toBe(true)

    // 2. P1-R2-01 (Pre-sales): same sticky workspace revocation across repeated visibilitychange!
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect.poll(() => preSalesReadIds.includes(12)).toBe(true)

    inbox404 = true
    await dispatchVisible()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    const preSalesGetsAfterRevoke = preSalesDetailGets
    preSalesInjectMsg13 = true
    await dispatchVisible()
    await page.waitForTimeout(300)
    expect(preSalesDetailGets, 'P1-R2-01 pre-sales: zero detail GET while inbox remains revoked').toBe(preSalesGetsAfterRevoke)
    expect(preSalesReadIds.includes(13), 'P1-R2-01 pre-sales: zero /read #13 while inbox remains revoked').toBe(false)
    await expect(page.getByTestId('presales-chat-panel')).toHaveCount(0)
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    inbox404 = false
    await page.getByTestId('support-workspace-rail').getByRole('button', { name: '重试' }).click()
    await expect(page.getByTestId('support-im-list')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect.poll(() => preSalesReadIds.includes(13), { timeout: 5_000 }).toBe(true)

    // 3. P1-R2-02: Ticket detail 404 survives 1280 -> 900 -> 1280 breakpoint round-trip with 500ms delayed static inbox!
    ticketDetail404 = false
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)

    ticketDetail404 = true
    await dispatchVisible()
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(0)
    await expect(page.getByTestId('support-ticket-right-rail')).toHaveCount(0)

    inboxDelayMs = 500
    await page.setViewportSize({ width: 900, height: 800 })
    await expect(page.getByTestId('support-workspace-rail')).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(0)
    await expect(page.getByTestId('support-ticket-page')).toHaveCount(0)
    await expect(page.getByTestId('support-ticket-right-rail')).toHaveCount(0)

    // 4. P1-R2-03 (Path A & Path B + 503 control): pre-sales pending-send reconcile GET 404 evicts all panes!
    inboxDelayMs = 0
    ticketDetail404 = false
    preSalesDetail404 = false
    preSalesDetail503 = false
    preSalesAiEnabled = true
    preSalesInjectMsg13 = false
    preSalesSendMode = '503'
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)

    await page.getByTestId('presales-composer-input').fill('待确认核对消息A')
    await page.getByTestId('presales-composer-send').click()
    await expect(page.getByTestId('presales-local-send-retry')).toBeVisible({ timeout: 5_000 })

    // Realtime sync disables AI so Retry enters reconcilePendingSend() detail GET.
    preSalesAiEnabled = false
    await dispatchVisible()
    await expect(page.getByTestId('cs-ai-disclosure-banner')).toHaveCount(0, { timeout: 5_000 })

    // Control: 503 on reconcile GET keeps chat, pending retry bubble, right rail, and left rail row intact.
    preSalesDetail503 = true
    await page.getByTestId('presales-local-send-retry').click()
    await expect(page.getByTestId('presales-local-send-retry')).toBeVisible()
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)

    // Path A: 404 on reconcile GET evicts chat, pending bubble, right rail, AND left rail row!
    preSalesDetail503 = false
    preSalesDetail404 = true
    await page.getByTestId('presales-local-send-retry').click()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-local-send-status')).toHaveCount(0)
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(0)

    // Path B: 503 -> retry POST 409 IDEMPOTENCY_KEY_REUSED -> reconcile GET 404 evicts all panes!
    preSalesDetail404 = false
    preSalesAiEnabled = true
    preSalesSendMode = '503'
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)

    await page.getByTestId('presales-composer-input').fill('待确认核对消息B')
    await page.getByTestId('presales-composer-send').click()
    await expect(page.getByTestId('presales-local-send-retry')).toBeVisible({ timeout: 5_000 })

    preSalesSendMode = '409'
    preSalesDetail404 = true
    await page.getByTestId('presales-local-send-retry').click()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-local-send-status')).toHaveCount(0)
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(0)

    // 5. R3-01: Detail 404 arriving BEFORE a 500ms-delayed inbox 404 must NOT swallow workspace revocation (ticket & pre-sales)!
    inbox404 = false
    inboxDelayMs = 0
    ticketDetail404 = false
    ticketInjectMsg13 = false
    preSalesDetail404 = false
    preSalesDetail503 = false
    preSalesAiEnabled = true
    preSalesInjectMsg13 = false
    ticketReadIds.length = 0
    preSalesReadIds.length = 0

    // 5a) Ticket R3-01
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)
    await expect.poll(() => ticketReadIds.includes(12)).toBe(true)

    ticketDetail404 = true
    inbox404 = true
    inboxDelayMs = 500
    await dispatchVisible()
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(0)
    // Once delayed 500ms inbox 404 returns, ALL remaining rows MUST clear too!
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    const r301TicketGetsBefore = ticketDetailGets
    ticketDetail404 = false
    ticketInjectMsg13 = true
    await dispatchVisible()
    await page.waitForTimeout(350)
    expect(ticketDetailGets, 'R3-01 ticket: zero detail GET after delayed inbox 404').toBe(r301TicketGetsBefore)
    expect(ticketReadIds.includes(13), 'R3-01 ticket: zero /read #13 after delayed inbox 404').toBe(false)
    await expect(page.getByTestId('support-ticket-page')).toHaveCount(0)
    await expect(page.getByTestId('support-ticket-right-rail')).toHaveCount(0)

    // 5b) Pre-sales R3-01
    inbox404 = false
    inboxDelayMs = 0
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)
    await expect.poll(() => preSalesReadIds.includes(12)).toBe(true)

    preSalesDetail404 = true
    inbox404 = true
    inboxDelayMs = 500
    await dispatchVisible()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(0)
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.getByTestId('support-im-list')).toHaveCount(0)

    const r301PreSalesGetsBefore = preSalesDetailGets
    preSalesDetail404 = false
    preSalesInjectMsg13 = true
    await dispatchVisible()
    await page.waitForTimeout(350)
    expect(preSalesDetailGets, 'R3-01 pre-sales: zero detail GET after delayed inbox 404').toBe(r301PreSalesGetsBefore)
    expect(preSalesReadIds.includes(13), 'R3-01 pre-sales: zero /read #13 after delayed inbox 404').toBe(false)
    await expect(page.getByTestId('presales-chat-panel')).toHaveCount(0)
    await expect(page.getByTestId('presales-right-rail')).toHaveCount(0)

    // 6. R3-02: Detail 200 re-authorization restores left-rail row WITHOUT unmounting the rail (ticket & pre-sales)!
    inbox404 = false
    inboxDelayMs = 0
    ticketDetail404 = false
    ticketInjectMsg13 = false
    preSalesDetail404 = false
    preSalesInjectMsg13 = false
    ticketReadIds.length = 0
    preSalesReadIds.length = 0

    // 6a) Ticket R3-02
    await page.goto(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1)

    ticketDetail404 = true
    await dispatchVisible()
    await expect(page.getByTestId('support-ticket-not-found')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(0)

    ticketDetail404 = false
    ticketInjectMsg13 = true
    await dispatchVisible()
    await expect(page.getByTestId('support-ticket-page')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('support-ticket-right-rail')).toBeVisible()
    await expect.poll(() => ticketReadIds.includes(13), { timeout: 5_000 }).toBe(true)
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1, { timeout: 5_000 })
    await page.locator('[data-testid="support-workspace-rail"] a[href="/support/new"]').waitFor({ state: 'visible' })
    await page.getByTestId('nav-support').click().catch(async () => {
      await page.evaluate(() => { window.history.pushState({}, '', '/support'); window.dispatchEvent(new PopStateEvent('popstate')) })
    })
    await expect(page.locator('[data-inbox-key="support:901"]')).toHaveCount(1, { timeout: 5_000 })

    // 6b) Pre-sales R3-02 (same continuously mounted rail!)
    await page.locator('[data-inbox-key="pre_sales:902"] a').click()
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1)

    preSalesDetail404 = true
    await dispatchVisible()
    await expect(page.getByTestId('presales-chat-error')).toBeVisible({ timeout: 5_000 })
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(0)

    preSalesDetail404 = false
    preSalesInjectMsg13 = true
    await dispatchVisible()
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('presales-right-rail')).toBeVisible()
    await expect.poll(() => preSalesReadIds.includes(13), { timeout: 5_000 }).toBe(true)
    await expect(page.locator('[data-inbox-key="pre_sales:902"]')).toHaveCount(1, { timeout: 5_000 })
  } finally {
    await ctx.close()
  }
})

test('Order A: support back navigation loop-free across mobile PDP -> /new -> created -> Back -> Back, forward/reload, and desktop rail A->B replace', async ({ browser }) => {
  test.setTimeout(90_000)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()

  const payload = Buffer.from(
    JSON.stringify({ userId: 99701, role: 'user', sid: 'nav-buyer-a', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`
  const buyer = {
    id: 99701,
    username: 'nav_buyer',
    email: 'nav-buyer@test.local',
    nickname: '导航测试买家',
    role: 'user',
    points: 500,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }

  const product42 = {
    id: 42,
    name: '星河高速节点月卡',
    type: '网络节点',
    price: 200,
    stock: 15,
    description: '实时自动发货节点月卡',
    richDescription: '<p>实时自动发货</p>',
    imageUrl: null,
    category: { id: 1, code: 'vpn', label: '网络节点' },
    merchant: { id: 88, name: '星河严选', status: 'active' },
    offers: [
      {
        id: 701,
        name: '标准月卡',
        price: 200,
        stock: 15,
        deliveryMode: 'instant_inventory',
        status: 'active',
        availabilityStatus: 'available',
      },
    ],
    details: { highlights: [], faq: [] },
  }

  let createdConversationNo: string | null = null
  const createdConvNo = 'MNPS-NAV-001'
  const ticketNo = 'TK-NAV-002'
  const nowIso = '2026-12-26T01:00:00.000Z'

  const makeCreatedDetail = () => ({
    conversationNo: createdConvNo,
    merchantId: 88,
    merchantName: '星河严选',
    merchantStatus: 'active',
    sourceType: 'product',
    initialProduct: { id: 42, name: product42.name, imageUrl: null, price: 200 },
    sourceProduct: { id: 42, name: product42.name, imageUrl: null, price: 200 },
    status: 'open',
    storedStatus: 'open',
    closeReason: null,
    closedAt: null,
    graceCloseAt: null,
    receptionStatus: 'ai_replied',
    serviceHoursText: '每日 09:00-23:00',
    unreadCount: 0,
    lastActivityAt: nowIso,
    createdAt: nowIso,
    aiEnabled: true,
    aiDisclosureVersion: '1.2',
    buyerMessageEpoch: 1,
    messages: [
      {
        id: 101,
        kind: 'message',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: buyer.nickname,
        body: '请问支持 macOS 吗？',
        eventCode: null,
        contextProductIdSnapshot: 42,
        contextProduct: null,
        aiDisclosureVersion: '1.2',
        knowledgeVersionId: null,
        createdAt: nowIso,
      },
    ],
  })

  try {
    await page.addInitScript(({ token, user, sessionId }) => {
      if (!localStorage.getItem('monexus-auth')) {
        localStorage.setItem(
          'monexus-auth',
          JSON.stringify({ state: { accessToken: token, user, sessionId, isLoggedIn: true }, version: 0 }),
        )
      }
    }, { token: fakeToken, user: buyer, sessionId: 'nav-buyer-a' })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: buyer })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: buyer } })
      if (p === '/api/config/registry') {
        return route.fulfill({
          json: {
            productTypes: [{ value: '网络节点', label: '网络节点' }],
            productCategories: [{ id: 1, code: 'vpn', label: '网络节点', status: 'active' }],
            capabilities: {},
          },
        })
      }
      if (p === '/api/product-templates') return route.fulfill({ json: { registryVersion: 1, templates: [] } })
      if (p === '/api/announcements' || p === '/api/announcements/active') return route.fulfill({ json: [] })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/points/checkin/status') return route.fulfill({ json: { hasCheckedIn: true } })
      if (p === '/api/merchandising/placements/home') return route.fulfill({ json: { hero: [], featured: [], editorial: [] } })
      if (p === '/api/products' && req.method() === 'GET') {
        return route.fulfill({ json: { items: [product42], nextCursor: null, hasMore: false } })
      }
      if (p === '/api/products/42' && req.method() === 'GET') {
        return route.fulfill({ json: product42 })
      }
      if (p === '/api/products/42/reviews') {
        return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10, summary: null } })
      }
      if (p === '/api/products/42/recommendations') {
        return route.fulfill({ json: { items: [] } })
      }
      if (p === '/api/favorites/42') return route.fulfill({ json: { favorite: false } })
      if (p === '/api/pre-sales/entry') {
        return route.fulfill({
          json: {
            available: true,
            merchantId: 88,
            merchantName: '星河严选',
            serviceHoursText: '每日 09:00-23:00',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            requiresLogin: false,
            requiresEmailVerification: false,
            canStart: true,
            existingConversationNo: createdConversationNo,
          },
        })
      }
      if (p === '/api/pre-sales' && req.method() === 'POST') {
        createdConversationNo = createdConvNo
        return route.fulfill({ status: 201, json: makeCreatedDetail() })
      }
      if (p === `/api/pre-sales/${createdConvNo}` && req.method() === 'GET') {
        return route.fulfill({ json: makeCreatedDetail() })
      }
      if (p === `/api/pre-sales/${createdConvNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { conversationNo: createdConvNo, lastReadMessageId: 101, lastReadAt: nowIso } })
      }
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            items: [
              {
                key: 'pre_sales:801',
                sourceType: 'pre_sales',
                sourceId: 801,
                channel: 'pre_sales',
                businessNo: createdConvNo,
                routePath: `/pre-sales/${createdConvNo}`,
                title: '星河严选',
                subtitle: product42.name,
                merchantId: 88,
                merchantName: '星河严选',
                merchantAvatarUrl: null,
                status: 'open',
                receptionStatus: 'ai_replied',
                unreadCount: 0,
                readByCounterparty: false,
                lastVisibleActivityAt: nowIso,
                lastVisibleMessagePreview: '请问支持 macOS 吗？',
              },
              {
                key: 'support:802',
                sourceType: 'support',
                sourceId: 802,
                channel: 'after_sales',
                businessNo: ticketNo,
                routePath: `/support/${ticketNo}`,
                title: '星河严选',
                subtitle: '订单交付咨询',
                merchantId: 88,
                merchantName: '星河严选',
                merchantAvatarUrl: null,
                status: 'open',
                receptionStatus: null,
                unreadCount: 0,
                readByCounterparty: false,
                lastVisibleActivityAt: nowIso,
                lastVisibleMessagePreview: '请核对订单',
              },
            ],
            nextCursor: null,
            hasMore: false,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
          },
        })
      }
      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'delivery',
            subject: '订单交付咨询',
            status: 'open',
            order: { id: 50, orderNo: 'ORD-50' },
            createdAt: nowIso,
            lastActivityAt: nowIso,
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: '2026-12-27T01:00:00.000Z',
            firstRespondedAt: null,
            merchantName: '星河严选',
            aiEnabled: false,
            aiDisclosureVersion: null,
            messages: [
              { id: 1, kind: 'message', author: 'requester', body: '请核对订单', eventCode: null, createdAt: nowIso, attachments: [] },
            ],
          },
        })
      }
      if (p === `/api/support/tickets/${ticketNo}/read` && req.method() === 'POST') {
        return route.fulfill({ json: { ticketNo, lastReadMessageId: 1, lastReadAt: nowIso } })
      }
      return route.fulfill({ status: 200, json: {} })
    })

    const currentPathWithQuery = () =>
      page.evaluate(() => decodeURIComponent(`${window.location.pathname}${window.location.search}`))

    // 1. Mobile real SPA journey: / -> click product -> /product/42 -> 客服 -> /pre-sales/new -> send -> replace /pre-sales/MNPS-NAV-001
    await page.goto('/')
    const productLink = page.locator('a[href="/product/42"]').first()
    await expect(productLink).toBeVisible({ timeout: 10_000 })
    await productLink.click()
    await expect.poll(currentPathWithQuery).toBe('/product/42')

    const csBtn = page.getByTestId('presales-entry-button')
    await expect(csBtn).toBeVisible({ timeout: 10_000 })
    await csBtn.click()
    await expect.poll(currentPathWithQuery).toBe('/pre-sales/new?merchantId=88&productId=42')

    await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
    await page.getByTestId('presales-composer-input').fill('请问支持 macOS 吗？')
    await page.getByTestId('presales-composer-send').click()
    await expect.poll(currentPathWithQuery).toBe(`/pre-sales/${createdConvNo}`)

    // 2. In-app Back from chat -> /product/42, then in-app Back from PDP -> / (NO LOOP!).
    await page.getByTestId('presales-back-link').click()
    await expect.poll(currentPathWithQuery).toBe('/product/42')

    await page.getByRole('button', { name: '返回上一页' }).click()
    await expect.poll(currentPathWithQuery).toBe('/')

    // 3. Browser forward -> /product/42 -> browser forward -> /pre-sales/MNPS-NAV-001 -> F5 reload -> Back -> /product/42 -> PDP Back -> /.
    await page.goForward()
    await expect.poll(currentPathWithQuery).toBe('/product/42')
    await page.goForward()
    await expect.poll(currentPathWithQuery).toBe(`/pre-sales/${createdConvNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('presales-back-link').click()
    await expect.poll(currentPathWithQuery).toBe('/product/42')

    await page.getByRole('button', { name: '返回上一页' }).click()
    await expect.poll(currentPathWithQuery).toBe('/')

    // 4. Desktop 3-column workspace: / -> /support -> search -> open A (PUSH) -> switch B (REPLACE) -> shrink mobile -> Back -> /support?q=星河 -> goBack -> /.
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByTestId('nav-support').click()
    await expect.poll(currentPathWithQuery).toBe('/support')
    await page.getByTestId('support-inbox-search').fill('星河')
    await expect.poll(currentPathWithQuery).toBe('/support?q=星河')

    await page.getByTestId('presales-conversation-row').first().click()
    await expect.poll(currentPathWithQuery).toBe(`/pre-sales/${createdConvNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()

    await page.getByTestId('support-ticket-row').first().click()
    await expect.poll(currentPathWithQuery).toBe(`/support/${ticketNo}`)
    await expect(page.getByTestId('support-ticket-page')).toBeVisible()

    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByTestId('support-ticket-back-link').click()
    await expect.poll(currentPathWithQuery).toBe('/support?q=星河')

    await page.goBack()
    await expect.poll(currentPathWithQuery).toBe('/')
  } finally {
    await ctx.close()
  }
})

test('Order B: customer support UI polish preserves 6-viewport zero-overflow, single product context, visual hierarchy, quick-prompt fill-only, compliance/keyboard red lines, and blank /support isolation', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const page = await ctx.newPage()

  const shotDir = process.env.ORDER_B_SHOT_DIR?.trim() || ''
  const maybeShot = async (filename: string) => {
    if (!shotDir) return
    await page.screenshot({ path: `${shotDir}/${filename}` })
  }

  const userProfile = {
    id: 6401,
    email: 'order-b-buyer@monexus.test',
    nickname: 'UI精修验收买家',
    role: 'user',
    points: 2000,
    emailVerified: '2026-12-01T00:00:00.000Z',
    merchant: null,
    merchantStaff: null,
  }
  const fakePayload = Buffer.from(
    JSON.stringify({ userId: 6401, role: 'user', sid: 'sid-order-b', exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url')
  const fakeToken = `eyJhbGciOiJIUzI1NiJ9.${fakePayload}.sig`

  const convNo = 'MNPS-ORDER-B-01'
  const ticketNo = 'MNTK-ORDER-B-01'
  const baseTs = Date.UTC(2026, 11, 26, 2, 0, 0)
  const productA = { id: 101, name: '企业高速专线节点包（30天不限速）', imageUrl: null, price: 580, status: 'active' }
  const productB = { id: 202, name: '季度企业专线旗舰套餐（90天）', imageUrl: null, price: 1500, status: 'active' }

  const inboxItems = [
    {
      key: 'pre_sales:951',
      sourceType: 'pre_sales',
      sourceId: 951,
      channel: 'pre_sales',
      businessNo: convNo,
      routePath: `/pre-sales/${convNo}`,
      title: '星河数字严选官方旗舰店',
      subtitle: productA.name,
      merchantId: 88,
      merchantName: '星河数字严选官方旗舰店',
      merchantAvatarUrl: null,
      requesterRole: null,
      category: null,
      subject: null,
      order: null,
      sourceProduct: productA,
      status: 'open',
      receptionStatus: 'ai_replied',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: new Date(baseTs - 3_600_000).toISOString(),
      lastVisibleActivityAt: new Date(baseTs).toISOString(),
      unreadCount: 1,
      lastMessage: {
        id: 25,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: '人工客服确认：支持全平台客户端自动配置。',
        hasAttachments: false,
        createdAt: new Date(baseTs).toISOString(),
      },
      readByCounterparty: null,
    },
    {
      key: 'support:952',
      sourceType: 'support',
      sourceId: 952,
      channel: 'after_sales',
      businessNo: ticketNo,
      routePath: `/support/${ticketNo}`,
      title: '星河数字严选官方旗舰店',
      subtitle: '节点配置导入异常协助',
      merchantId: 88,
      merchantName: '星河数字严选官方旗舰店',
      merchantAvatarUrl: null,
      requesterRole: 'user',
      category: 'usage',
      subject: '节点配置导入异常协助',
      order: { id: 9520, orderNo: 'MN-OB-ORD-01', productName: productA.name },
      sourceProduct: null,
      status: 'open',
      receptionStatus: 'ai_replied',
      escalatedAt: null,
      closedAt: null,
      graceCloseAt: null,
      createdAt: new Date(baseTs - 1_800_000).toISOString(),
      lastVisibleActivityAt: new Date(baseTs - 60_000).toISOString(),
      unreadCount: 1,
      lastMessage: {
        id: 32,
        kind: 'message',
        author: 'merchant',
        senderType: 'ai',
        preview: '请先核对客户端版本并重新同步订阅链接。',
        hasAttachments: false,
        createdAt: new Date(baseTs - 60_000).toISOString(),
      },
      readByCounterparty: null,
    },
  ]

  const preSalesMessages = [
    {
      id: 20,
      kind: 'product_card' as const,
      author: 'buyer' as const,
      senderType: 'human' as const,
      authorDisplayName: null,
      body: `商品上下文：${productA.name}`,
      eventCode: null,
      contextProductIdSnapshot: productA.id,
      contextProduct: productA,
      aiDisclosureVersion: null,
      knowledgeVersionId: null,
      createdAt: new Date(baseTs - 900_000).toISOString(),
    },
    {
      id: 21,
      kind: 'message' as const,
      author: 'buyer' as const,
      senderType: 'human' as const,
      authorDisplayName: null,
      body: '请问这款企业节点包支持 macOS 和 iOS 同时登录吗？',
      eventCode: null,
      contextProductIdSnapshot: productA.id,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: new Date(baseTs - 840_000).toISOString(),
    },
    {
      id: 22,
      kind: 'message' as const,
      author: 'merchant' as const,
      senderType: 'ai' as const,
      authorDisplayName: '星河数字严选官方旗舰店 · AI 客服',
      body: '支持 macOS、iOS 与 Windows 最多 3 台设备同时在线，下单后系统自动发货并附带导入指引。',
      eventCode: null,
      contextProductIdSnapshot: productA.id,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: 12,
      createdAt: new Date(baseTs - 780_000).toISOString(),
    },
    {
      id: 23,
      kind: 'event' as const,
      author: 'system' as const,
      senderType: 'system' as const,
      authorDisplayName: null,
      body: '已提交转人工客服申请，正在通知店铺接待',
      eventCode: 'handoff_requested',
      contextProductIdSnapshot: productA.id,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: null,
      createdAt: new Date(baseTs - 300_000).toISOString(),
    },
    {
      id: 24,
      kind: 'message' as const,
      author: 'buyer' as const,
      senderType: 'human' as const,
      authorDisplayName: null,
      body: '好的，人工客服在吗？我想确认发票与续费规则。',
      eventCode: null,
      contextProductIdSnapshot: productA.id,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: new Date(baseTs - 60_000).toISOString(),
    },
    {
      id: 25,
      kind: 'message' as const,
      author: 'merchant' as const,
      senderType: 'human' as const,
      authorDisplayName: '星河数字严选官方旗舰店 · 客服',
      body: '您好，人工客服确认：支持全平台客户端自动配置，到期前可原价续费叠加时长。',
      eventCode: null,
      contextProductIdSnapshot: productA.id,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: null,
      createdAt: new Date(baseTs).toISOString(),
    },
  ]

  const sentPayloads: Array<{ body?: string; aiDisclosureVersion?: string }> = []
  const blankSupportReadCalls: string[] = []
  let trackingBlankSupport = false

  try {
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem(
        'monexus-auth',
        JSON.stringify({ state: { accessToken: token, user, isLoggedIn: true }, version: 0 }),
      )
      // Controllable visualViewport shim for mobile soft-keyboard compliance verification
      const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
      let fakeH: number | null = null
      let fakeTop = 0
      const fakeVv = {
        get width() { return window.innerWidth },
        get height() { return fakeH ?? window.innerHeight },
        get offsetTop() { return fakeTop },
        get offsetLeft() { return 0 },
        get pageTop() { return fakeTop },
        get pageLeft() { return 0 },
        get scale() { return 1 },
        addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
          if (!listeners.has(type)) listeners.set(type, new Set())
          listeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
          listeners.get(type)?.delete(fn)
        },
      }
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fakeVv })
      ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv = (h, top = 0) => {
        fakeH = h
        fakeTop = top
        for (const t of ['resize', 'scroll']) {
          for (const fn of listeners.get(t) ?? []) {
            if (typeof fn === 'function') fn(new Event(t))
            else fn.handleEvent(new Event(t))
          }
        }
      }
    }, { token: fakeToken, user: userProfile })

    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname

      if (p === '/api/auth/me') return route.fulfill({ json: userProfile })
      if (p === '/api/auth/refresh') return route.fulfill({ json: { accessToken: fakeToken, user: userProfile } })
      if (p === '/api/announcements') return route.fulfill({ json: [] })
      if (p === '/api/announcements/active') return route.fulfill({ json: { items: [] } })
      if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
      if (p === '/api/support/unread-summary') {
        return route.fulfill({ json: { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 2 } })
      }
      if (p === '/api/support/inbox' && req.method() === 'GET') {
        return route.fulfill({
          json: {
            items: inboxItems,
            nextCursor: null,
            hasMore: false,
            unreadSummary: { preSalesUnread: 1, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 2 },
          },
        })
      }
      if (p === '/api/pre-sales/entry' && req.method() === 'GET') {
        const pid = Number(url.searchParams.get('productId') || '0')
        return route.fulfill({
          json: {
            canStart: true,
            requiresEmailVerification: false,
            merchantId: 88,
            merchantName: '星河数字严选官方旗舰店',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-23:00',
            existingConversationNo: convNo,
            product: pid === productB.id ? productB : productA,
          },
        })
      }
      if (p === `/api/pre-sales/${convNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河数字严选官方旗舰店',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: productA,
            sourceProduct: productA,
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: '每日 09:00-23:00',
            unreadCount: 0,
            lastActivityAt: preSalesMessages[preSalesMessages.length - 1].createdAt,
            lastVisibleActivityAt: preSalesMessages[preSalesMessages.length - 1].createdAt,
            createdAt: new Date(baseTs - 3_600_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 2,
            peerReadReceipt: { lastReadMessageId: 21, lastReadAt: new Date(baseTs - 700_000).toISOString() },
            messages: preSalesMessages,
          },
        })
      }
      if (p === `/api/pre-sales/${convNo}/messages` && req.method() === 'POST') {
        const payload = req.postDataJSON() as { body?: string; aiDisclosureVersion?: string }
        sentPayloads.push(payload)
        const created = {
          id: 26 + sentPayloads.length,
          kind: 'message' as const,
          author: 'buyer' as const,
          senderType: 'human' as const,
          authorDisplayName: null,
          body: payload.body ?? '',
          eventCode: null,
          contextProductIdSnapshot: productA.id,
          contextProduct: null,
          aiDisclosureVersion: payload.aiDisclosureVersion ?? null,
          knowledgeVersionId: null,
          createdAt: new Date(baseTs + 10_000 * sentPayloads.length).toISOString(),
        }
        preSalesMessages.push(created)
        return route.fulfill({
          json: {
            conversationNo: convNo,
            merchantId: 88,
            merchantName: '星河数字严选官方旗舰店',
            merchantStatus: 'active',
            sourceType: 'product',
            initialProduct: productA,
            sourceProduct: productA,
            status: 'open',
            storedStatus: 'open',
            closeReason: null,
            closedAt: null,
            graceCloseAt: null,
            receptionStatus: 'ai_replied',
            serviceHoursText: '每日 09:00-23:00',
            unreadCount: 0,
            lastActivityAt: created.createdAt,
            lastVisibleActivityAt: created.createdAt,
            createdAt: new Date(baseTs - 3_600_000).toISOString(),
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            buyerMessageEpoch: 3,
            peerReadReceipt: { lastReadMessageId: 21, lastReadAt: new Date(baseTs - 700_000).toISOString() },
            messages: preSalesMessages,
          },
        })
      }
      if (p.endsWith('/read') && req.method() === 'POST') {
        if (trackingBlankSupport) blankSupportReadCalls.push(p)
        return route.fulfill({ json: { lastReadMessageId: 25, lastReadAt: new Date().toISOString() } })
      }
      if (p === `/api/support/tickets/${ticketNo}` && req.method() === 'GET') {
        return route.fulfill({
          json: {
            ticketNo,
            channel: 'merchant',
            requesterRole: 'user',
            category: 'usage',
            subject: '节点配置导入异常协助',
            status: 'open',
            order: { id: 9520, orderNo: 'MN-OB-ORD-01' },
            merchantName: '星河数字严选官方旗舰店',
            createdAt: new Date(baseTs - 1_800_000).toISOString(),
            lastActivityAt: new Date(baseTs - 60_000).toISOString(),
            lastVisibleActivityAt: new Date(baseTs - 60_000).toISOString(),
            resolvedAt: null,
            autoCloseAt: null,
            closedAt: null,
            closeReason: null,
            appealOutcome: null,
            escalatedAt: null,
            firstResponseDueAt: new Date(baseTs + 3_600_000).toISOString(),
            firstRespondedAt: new Date(baseTs - 60_000).toISOString(),
            receptionStatus: 'ai_replied',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            serviceHoursText: '每日 09:00-23:00',
            peerReadReceipt: { lastReadMessageId: 31, lastReadAt: new Date(baseTs - 120_000).toISOString() },
            messages: [
              {
                id: 31,
                kind: 'message',
                author: 'requester',
                senderType: 'human',
                body: '导入配置后提示校验失败，麻烦协助排查。',
                eventCode: null,
                createdAt: new Date(baseTs - 300_000).toISOString(),
                attachments: [],
              },
              {
                id: 32,
                kind: 'message',
                author: 'merchant',
                senderType: 'ai',
                authorDisplayName: '星河数字严选官方旗舰店 · AI 客服',
                body: '请先核对客户端版本并重新同步订阅链接，如仍报错可随时点击下方转人工客服。',
                eventCode: null,
                createdAt: new Date(baseTs - 60_000).toISOString(),
                attachments: [],
              },
            ],
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: `Unhandled mock: ${p}` } } })
    })

    // 1. Blank /support at 1280x800: zero auto-selection and zero /read requests
    trackingBlankSupport = true
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/support')
    await expect(page.getByTestId('support-im-list')).toBeVisible()
    await expect(page.getByTestId('support-workspace-empty')).toBeVisible()
    await page.waitForTimeout(300)
    expect(blankSupportReadCalls, 'Order B: blank /support MUST NOT auto-select or fire /read').toEqual([])
    const blankOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(blankOverflow, 'Order B: blank /support 1280px zero horizontal overflow').toBeLessThanOrEqual(0)
    trackingBlankSupport = false

    // 2. All 6 required viewports (320 / 390 / 430 / 768 / 1024 / 1280) on /pre-sales/:convNo
    const viewports = [
      { width: 320, height: 568, mobile: true, shot: 'mobile-320-idle.png' },
      { width: 390, height: 844, mobile: true, shot: 'mobile-390-idle.png' },
      { width: 430, height: 932, mobile: true, shot: '' },
      { width: 768, height: 1024, mobile: false, shot: '' },
      { width: 1024, height: 768, mobile: false, shot: '' },
      { width: 1280, height: 800, mobile: false, shot: 'desktop-1280-3col.png' },
    ] as const

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.evaluate(() => {
        ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(null, 0)
      })
      await page.goto(`/pre-sales/${convNo}`)
      await expect(page.getByTestId('presales-chat-panel')).toBeVisible()
      await expect(
        page.getByTestId('presales-chat-panel').getByText('人工客服确认：支持全平台客户端自动配置', { exact: false }),
      ).toBeVisible()

      const metrics = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - window.innerWidth
        const heading = document.querySelector('[data-testid="presales-chat-panel"] h1') as HTMLElement | null
        const inlineProd = document.querySelector('[data-testid="presales-inline-product-bar"]') as HTMLElement | null
        const inlineTitle = inlineProd?.querySelector('[title]') as HTMLElement | null
        const banner = document.querySelector('[data-testid="cs-ai-disclosure-banner"]') as HTMLElement | null
        const notice = document.querySelector('[data-testid="cs-ai-disclosure-notice"]') as HTMLElement | null
        const sensitive = document.querySelector('[data-testid="cs-ai-disclosure-sensitive"]') as HTMLElement | null
        const bannerRect = banner?.getBoundingClientRect()
        const noticeRect = notice?.getBoundingClientRect()
        const sensRect = sensitive?.getBoundingClientRect()
        const lineHeight = banner ? parseFloat(window.getComputedStyle(banner).lineHeight) || 16 : 16
        return {
          overflow,
          headingW: heading?.getBoundingClientRect().width ?? 0,
          inlineProdVisible: Boolean(inlineProd),
          inlineTitleW: inlineTitle?.getBoundingClientRect().width ?? 0,
          bannerH: bannerRect?.height ?? 0,
          noticeLines: noticeRect ? Math.round(noticeRect.height / lineHeight) : 0,
          sensLines: sensRect ? Math.round(sensRect.height / lineHeight) : 0,
          sensW: sensRect?.width ?? 0,
          sensH: sensRect?.height ?? 0,
          sensBottom: sensRect?.bottom ?? 9999,
          innerH: window.innerHeight,
        }
      })

      expect(metrics.overflow, `Order B (${vp.width}px): zero horizontal overflow`).toBeLessThanOrEqual(0)
      expect(metrics.headingW, `Order B (${vp.width}px): shop name stays readable (>= 80px)`).toBeGreaterThanOrEqual(80)
      expect(metrics.bannerH, `Order B (${vp.width}px): mandatory AI disclosure visible`).toBeGreaterThan(12)
      if (vp.width === 320) {
        expect(metrics.noticeLines + metrics.sensLines, 'Order B (320px): idle disclosure stays <= 3 lines (no 4-line orphan wrap)').toBeLessThanOrEqual(3)
        expect(metrics.bannerH, 'Order B (320px): idle disclosure height <= 62px').toBeLessThanOrEqual(62)
      }
      expect(metrics.sensW, `Order B (${vp.width}px): sensitive-info warning visibly rendered`).toBeGreaterThan(40)
      expect(metrics.sensH, `Order B (${vp.width}px): sensitive-info warning non-zero height`).toBeGreaterThan(10)
      expect(metrics.sensBottom, `Order B (${vp.width}px): sensitive-info warning in initial viewport`).toBeLessThanOrEqual(metrics.innerH)

      // Avatar + real-only reception badge (zero fake online green dot)
      await expect(page.getByTestId('conversation-avatar-merchant').first()).toBeVisible()
      await expect(page.getByTestId('presales-reception-badge')).toHaveText('AI 已辅助回复')
      expect(await page.getByTestId('presales-chat-panel').innerText()).not.toMatch(/当前在线|商家在线|离线/)

      // Single product context check: 1280px renders in right rail ONLY (inline hidden); <1280px renders inline ONCE
      if (vp.width >= 1280) {
        expect(metrics.inlineProdVisible, '1280px: inline product bar hidden when right rail shows product').toBe(false)
        await expect(page.getByTestId('presales-current-product-card')).toBeVisible()
      } else {
        expect(metrics.inlineProdVisible, `${vp.width}px: slim inline product bar visible`).toBe(true)
        expect(metrics.inlineTitleW, `${vp.width}px: product title readable (>= 80px)`).toBeGreaterThanOrEqual(80)
      }
      // Historical product_card renders as lightweight timeline event (NOT duplicated bulky card)
      await expect(page.getByTestId('presales-product-card-message')).toHaveCount(1)
      await expect(page.getByTestId('presales-event')).toHaveCount(1)
      await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveCount(1)
      await expect(page.getByTestId('cs-read-receipt-watermark')).toHaveText('商家已读')

      // Enter-shop entry: inside menu on 320px; directly visible on >=390px
      if (vp.width === 320) {
        await page.getByTestId('presales-more-menu-trigger').click()
        await expect(page.getByTestId('presales-menu-enter-shop')).toBeVisible()
        await page.getByTestId('presales-more-menu-trigger').click()
      } else {
        await expect(page.getByTestId('presales-enter-shop-link')).toBeVisible()
        if (vp.width === 1280) {
          // Desktop settings trigger opens real session-actions menu (service info, enter shop, all messages, close)
          await page.getByTestId('presales-settings-trigger').click()
          await expect(page.getByTestId('presales-more-menu')).toBeVisible()
          await expect(page.getByTestId('presales-menu-service-info')).toBeVisible()
          await expect(page.getByTestId('presales-menu-close-button')).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(page.getByTestId('presales-more-menu')).toHaveCount(0)
        }
      }

      // Quick-prompt chips visible & zero fake unimplemented controls
      await expect(page.getByTestId('presales-quick-prompts')).toBeVisible()
      await expect(page.getByRole('button', { name: /上传图片|发送图片|表情|全文搜索/ })).toHaveCount(0)

      if (vp.shot) await maybeShot(vp.shot)
    }

    // 3. Mobile 390x844 interactive checks: quick-prompt click fills (never auto-sends), disclosure toggle expands & auto-collapses when keyboard opens, keyboard red lines & send with v1.2!
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/pre-sales/${convNo}`)
    await expect(page.getByTestId('presales-chat-panel')).toBeVisible()

    // Quick-prompt click fills & focuses composer without auto-sending
    const firstChip = page.getByTestId('presales-quick-prompt-chip').first()
    const chipText = (await firstChip.innerText()).trim()
    await firstChip.click()
    await expect(page.getByTestId('presales-composer-input')).toHaveValue(chipText)
    expect(sentPayloads, 'Order B: quick-prompt chip fills composer and NEVER auto-sends').toHaveLength(0)

    // Expand optional disclosure details in idle state
    await page.getByTestId('cs-ai-disclosure-toggle').click()
    await expect(page.getByTestId('cs-ai-disclosure-extra')).toBeVisible()

    // Open mobile soft keyboard (vv=460px): extra auto-collapses, quick prompts hide, mandatory disclosure + sensitive warning stay visibly inside [0, 460]!
    await page.evaluate(() => {
      ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(460, 0)
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
    await expect(page.getByTestId('cs-ai-disclosure-extra')).toHaveCount(0)
    await expect(page.getByTestId('cs-ai-disclosure-toggle')).toHaveCount(0)
    await expect(page.getByTestId('presales-quick-prompts')).toHaveCount(0)

    const kb460 = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
      const s = document.querySelector('[data-testid="cs-ai-disclosure-sensitive"]')?.getBoundingClientRect()
      const c = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
      return {
        bTop: b?.top ?? -1,
        bBottom: b?.bottom ?? 9999,
        sTop: s?.top ?? -1,
        sBottom: s?.bottom ?? 9999,
        cTop: c?.top ?? 0,
        cBottom: c?.bottom ?? 9999,
      }
    })
    expect(kb460.bTop).toBeGreaterThanOrEqual(0)
    expect(kb460.bBottom).toBeLessThan(kb460.cTop)
    expect(kb460.sTop).toBeGreaterThanOrEqual(0)
    expect(kb460.sBottom).toBeLessThanOrEqual(460)
    expect(kb460.cBottom).toBeLessThanOrEqual(460 + 1)
    await maybeShot('mobile-390-keyboard.png')

    // Sending while keyboard open submits aiDisclosureVersion="1.2"
    await page.getByTestId('presales-composer-send').click()
    await expect.poll(() => sentPayloads.length).toBe(1)
    expect(sentPayloads[0]).toEqual({ body: chipText, aiDisclosureVersion: '1.2' })

    // Extreme landscape keyboard (667x375, vv=95px, --safe-top: 20px): disclosure-only keeps sensitive warning strictly visible above composer!
    await page.setViewportSize({ width: 667, height: 375 })
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-top', '20px')
      ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(95, 0)
    })
    await expect(page.getByTestId('presales-chat-panel')).toHaveAttribute('data-ultra-sticky-mode', 'disclosure-only')
    const kb95 = await page.evaluate(() => {
      const s = document.querySelector('[data-testid="cs-ai-disclosure-sensitive"]')?.getBoundingClientRect()
      const c = document.querySelector('[data-testid="presales-composer-shell"]')?.getBoundingClientRect()
      return {
        sTop: s?.top ?? -1,
        sBottom: s?.bottom ?? 9999,
        cTop: c?.top ?? 0,
        cBottom: c?.bottom ?? 9999,
      }
    })
    expect(kb95.sTop, '95px disclosure-only: sensitive warning visible at top').toBeGreaterThanOrEqual(0)
    expect(kb95.sBottom, '95px disclosure-only: sensitive warning strictly above composer').toBeLessThan(kb95.cTop)
    expect(kb95.cBottom, '95px disclosure-only: composer within 95px viewport').toBeLessThanOrEqual(95 + 1)
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('--safe-top')
      ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(null, 0)
    })

    // 4. After-sales ticket page (/support/:ticketNo): 320/390/767/768/1023/1280px zero overflow, full verbatim v1.2 copy on <1024px,
    //    plus keyboard auto-collapse & sticky visualViewport visibility (both offsetTop=0 and offsetTop=220) across mobile AND tablet!
    const ticketViewports = [
      { width: 320, height: 568, shot: '', checkKeyboard: false },
      { width: 390, height: 844, shot: 'aftersales-390-idle.png', checkKeyboard: true },
      { width: 767, height: 900, shot: '', checkKeyboard: true },
      { width: 768, height: 900, shot: '', checkKeyboard: true },
      { width: 1023, height: 900, shot: '', checkKeyboard: true },
      { width: 1280, height: 800, shot: '', checkKeyboard: false },
    ] as const
    for (const vp of ticketViewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.evaluate(() => {
        ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(null, 0)
      })
      await page.goto(`/support/${ticketNo}`)
      await expect(page.getByTestId('support-ticket-page')).toBeVisible()
      await expect(page.getByTestId('conversation-avatar-merchant').first()).toBeVisible()
      await expect(page.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
      await expect(page.getByTestId('cs-ai-disclosure-sensitive')).toBeVisible()
      if (vp.width < 1024) {
        await expect(page.getByTestId('cs-ai-disclosure-notice')).toContainText('第三方 AI 模型可辅助生成客服回复')
        await expect(page.getByTestId('cs-ai-disclosure-sensitive')).toContainText('请勿发送密码、卡密、授权令牌或个人敏感信息。')
      }
      const ticketMetrics = await page.evaluate(() => {
        const heading = document.querySelector('[data-testid="support-ticket-page"] h1') as HTMLElement | null
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          headingW: heading?.getBoundingClientRect().width ?? 0,
        }
      })
      expect(ticketMetrics.overflow, `Order B after-sales (${vp.width}px): zero horizontal overflow`).toBeLessThanOrEqual(0)
      expect(ticketMetrics.headingW, `Order B after-sales (${vp.width}px): ticket heading stays full-width readable`).toBeGreaterThanOrEqual(180)
      if (vp.shot) {
        await page.evaluate(() => window.scrollTo(0, 0))
        await maybeShot(vp.shot)
      }
      if (vp.checkKeyboard) {
        // Test BOTH offsetTop=0 ([0, 460]) AND non-zero offsetTop=220 ([220, 680]) while scrolled to ReplyComposer
        for (const vvCase of [{ h: 460, top: 0 }, { h: 460, top: 220 }] as const) {
          await page.evaluate(() => {
            ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(null, 0)
            window.scrollTo(0, 0)
          })
          await expect(page.getByTestId('cs-ai-disclosure-toggle')).toBeVisible()
          await page.getByTestId('cs-ai-disclosure-toggle').click()
          await expect(page.getByTestId('cs-ai-disclosure-extra')).toBeVisible()
          const replyInput = page.getByLabel('回复内容')
          await replyInput.scrollIntoViewIfNeeded()
          await replyInput.focus()
          await page.evaluate(({ h, top }) => {
            ;(window as unknown as { __setFakeVv: (hh: number | null, tt?: number) => void }).__setFakeVv(h, top)
          }, vvCase)
          await expect(page.getByTestId('cs-ai-disclosure-extra'), `${vp.width}px top=${vvCase.top}: extra auto-collapses`).toHaveCount(0)
          await expect(page.getByTestId('cs-ai-disclosure-toggle'), `${vp.width}px top=${vvCase.top}: toggle hides`).toHaveCount(0)
          const afterKb = await page.evaluate(() => {
            const b = document.querySelector('[data-testid="cs-ai-disclosure-banner"]')?.getBoundingClientRect()
            const s = document.querySelector('[data-testid="cs-ai-disclosure-sensitive"]')?.getBoundingClientRect()
            return {
              bTop: b?.top ?? -1,
              bBottom: b?.bottom ?? 9999,
              sTop: s?.top ?? -1,
              sBottom: s?.bottom ?? 9999,
            }
          })
          const vvTop = vvCase.top
          const vvBottom = vvCase.top + vvCase.h
          expect(afterKb.bTop, `Order B after-sales ${vp.width}px (vv=[${vvTop},${vvBottom}]): disclosure >= vvTop`).toBeGreaterThanOrEqual(vvTop)
          expect(afterKb.bBottom, `Order B after-sales ${vp.width}px (vv=[${vvTop},${vvBottom}]): disclosure <= vvBottom`).toBeLessThanOrEqual(vvBottom)
          expect(afterKb.sTop, `Order B after-sales ${vp.width}px (vv=[${vvTop},${vvBottom}]): sensitive >= vvTop`).toBeGreaterThanOrEqual(vvTop)
          expect(afterKb.sBottom, `Order B after-sales ${vp.width}px (vv=[${vvTop},${vvBottom}]): sensitive <= vvBottom`).toBeLessThanOrEqual(vvBottom)
        }
        await page.evaluate(() => {
          ;(window as unknown as { __setFakeVv: (h: number | null, top?: number) => void }).__setFakeVv(null, 0)
        })
      }
    }
  } finally {
    await ctx.close()
  }
})
