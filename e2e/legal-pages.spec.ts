import { expect, test, type APIRequestContext } from '@playwright/test'
import { API_BASE, E2E_PRODUCT_COVER, SEED_ACCOUNTS, loginAs } from './helpers'
import { extractRegisterCompletePathAndToken, waitForCapturedEmail } from './support/authRegistration'

/**
 * SPEC-LEGAL-001：法律页面与协议同意的端到端验收（独立 e2e 栈，
 * LEGAL_PAGES_ENABLED=true + ENFORCEMENT=enforce）：
 * 1. 五份文档未登录直接访问 + 刷新后内容仍在
 * 2. 登录后 footer 分组链接可见且可跳转
 * 3. 注册勾选门控（未勾选禁用提交，勾选后可注册）
 * 4. 下单勾选门控 + 退款披露（未勾选提交时拦截，勾选后成交）
 * 5. enforce 模式下 API 层的 LEGAL_AGREEMENT_REQUIRED 契约
 */

const LEGAL_PAGES = [
  { path: '/terms', title: '服务协议' },
  { path: '/privacy', title: '隐私政策' },
  { path: '/refund', title: '退款政策' },
  { path: '/points-rules', title: '积分规则' },
  { path: '/about', title: '关于我们' },
] as const

test.describe('legal pages: direct access & refresh', () => {
  for (const { path, title } of LEGAL_PAGES) {
    test(`${path} renders ${title} for anonymous visitors and survives refresh`, async ({ page }) => {
      await page.goto(path)
      await expect(page.getByTestId('legal-document-title')).toHaveText(title, { timeout: 10_000 })
      await expect(page.getByTestId('legal-document-meta')).toContainText('版本')

      await page.reload()
      await expect(page.getByTestId('legal-document-title')).toHaveText(title, { timeout: 10_000 })
    })
  }

  test('unknown legal slugs render 404 instead of a blank legal document', async ({ page }) => {
    // 未知路径渲染统一的 404 状态页，不渲染空白法务文档，也不静默跳回登录页。
    await page.goto('/legal/nonsense')
    await expect(page).toHaveURL(/\/legal\/nonsense$/, { timeout: 10_000 })
    await expect(page.getByTestId('not-found-page')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('heading', { level: 1, name: '页面不存在' })).toBeVisible()
    await expect(page.getByTestId('legal-document-title')).toHaveCount(0)
  })
})

test.describe('legal pages: footer links (gate-aware)', () => {
  test('footer shows grouped legal links after login and navigates to the document', async ({ page }) => {
    await loginAs(page, SEED_ACCOUNTS.user)

    const links = page.getByTestId('footer-legal-links')
    await expect(links).toBeVisible({ timeout: 10_000 })
    for (const { title } of LEGAL_PAGES) {
      await expect(links.getByRole('link', { name: title })).toBeVisible()
    }

    await links.getByRole('link', { name: '服务协议' }).click()
    await expect(page).toHaveURL(/\/terms$/, { timeout: 10_000 })
    await expect(page.getByTestId('legal-document-title')).toHaveText('服务协议')
  })
})

test.describe('registration consent gate', () => {
  test('unchecked consent blocks registration completion inline; checking consent allows completion', async ({ page, request }) => {
    const email = `legal-e2e-${Date.now()}@test.local`
    const startedAt = Date.now() - 1_000

    await page.goto('/login')
    await page.addStyleTag({
      content: '*, *::before, *::after { animation: none !important; transition: none !important; }',
    })
    await page.getByRole('tab', { name: '注册' }).click()
    await page.getByLabel('邮箱地址').fill(email)

    const startResponse = page.waitForResponse((response) =>
      response.url().includes('/api/auth/register/start') && response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: '发送注册确认邮件' }).click()
    expect((await startResponse).status()).toBe(202)
    await expect(page.getByTestId('register-start-submitted')).toBeVisible()

    const mail = await waitForCapturedEmail(request, email, { sinceMs: startedAt })
    const { relativePath } = extractRegisterCompletePathAndToken(mail)

    await page.goto(relativePath)
    await page.addStyleTag({
      content: '*, *::before, *::after { animation: none !important; transition: none !important; }',
    })
    await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible({ timeout: 10_000 })

    const agreement = page.getByTestId('register-agreement')
    await expect(agreement).toBeVisible()
    // 勾选文案含两份必读文档的链接（新标签页打开，不中断注册）。
    await expect(agreement.getByRole('link', { name: '《服务协议》' })).toBeVisible()
    await expect(agreement.getByRole('link', { name: '《隐私政策》' })).toBeVisible()

    await page.getByLabel('设置密码', { exact: true }).fill('Reg1ster#Flow-2026')
    await page.getByLabel('确认密码', { exact: true }).fill('Reg1ster#Flow-2026')

    const completeCalls: number[] = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/auth/register/complete' && req.method() === 'POST') {
        completeCalls.push(1)
      }
    })

    const submit = page.getByRole('button', { name: '完成注册' })
    await submit.click()
    await expect(page.getByText('请先阅读并同意相关协议')).toBeVisible()
    await expect(agreement.getByRole('checkbox')).toBeFocused()
    expect(completeCalls).toHaveLength(0)

    await agreement.getByRole('checkbox').check()
    const completeResponse = page.waitForResponse((response) =>
      response.url().includes('/api/auth/register/complete') && response.request().method() === 'POST'
    )
    await submit.click()
    const result = await completeResponse
    const body = result.ok() ? '' : `: ${(await result.text()).slice(0, 500)}`
    await expect(result.status(), `register/complete response status${body}`).toBe(201)
    await expect(page).toHaveURL(/\/$/, { timeout: 15_000 })
  })
})

test.describe('checkout consent gate', () => {
  async function merchantToken(request: APIRequestContext) {
    const login = await request.post(`${API_BASE}/api/auth/login`, {
      data: SEED_ACCOUNTS.merchant,
    })
    expect(login.ok()).toBeTruthy()
    return (await login.json()).accessToken as string
  }

  async function publishProduct(request: APIRequestContext, token: string, productId: number) {
    const published = await request.post(`${API_BASE}/api/merchant/products/${productId}/publish`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(published.ok(), await published.text()).toBeTruthy()
  }

  async function userToken(request: APIRequestContext) {
    const login = await request.post(`${API_BASE}/api/auth/login`, {
      data: SEED_ACCOUNTS.user,
    })
    expect(login.ok()).toBeTruthy()
    return (await login.json()).accessToken as string
  }

  test('unchecked checkout submission is blocked; consent then allows purchase with refund disclosure', async ({ page, request }) => {
    const token = await merchantToken(request)
    const created = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: `E2E法律勾选-${Date.now()}`,
        type: '邀请码',
        price: 1,
        deliveryMode: 'instant_fixed',
        fixedContent: 'https://example.com/legal-e2e',
        fixedContentType: 'url',
        stockMode: 'unlimited',
        imageUrl: E2E_PRODUCT_COVER,
        images: [E2E_PRODUCT_COVER],
      },
    })
    expect(created.ok(), await created.text()).toBeTruthy()
    const product = (await created.json()) as { id: number }
    await publishProduct(request, token, product.id)

    await loginAs(page, SEED_ACCOUNTS.user)
    await page.goto(`/product/${product.id}`)
    await page.getByRole('button', { name: '立即兑换' }).click()

    const modal = page.getByTestId('purchase-modal')
    // 退款披露条与勾选区随预览下发渲染。
    await expect(modal.getByTestId('refund-disclosure')).toBeVisible({ timeout: 10_000 })
    await expect(modal.getByTestId('refund-disclosure')).toContainText('非质量问题不支持退款')
    const agreement = modal.getByTestId('purchase-agreement')
    await expect(agreement).toBeVisible()
    await expect(agreement.getByRole('link', { name: '《服务协议》' })).toBeVisible()
    await expect(agreement.getByRole('link', { name: '《退款政策》' })).toBeVisible()

    const orderRequests: Array<Record<string, unknown>> = []
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/orders' && req.method() === 'POST') {
        orderRequests.push(req.postDataJSON())
      }
    })
    const payButton = modal.getByRole('button', { name: '确认支付' })
    const warning = modal.getByTestId('agreement-warning')
    await expect(warning).toBeHidden()
    await expect(agreement.getByRole('checkbox')).not.toBeChecked()
    await payButton.click()
    await expect(warning).toBeVisible()
    await expect(agreement.getByRole('checkbox')).toBeFocused()
    expect(orderRequests).toHaveLength(0)
    await expect(modal).toBeVisible()

    await agreement.getByRole('checkbox').check()
    await expect(warning).toBeHidden()
    await expect(payButton).toBeEnabled()

    const orderResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/orders' && response.request().method() === 'POST'
    )
    await payButton.click()
    expect((await orderResponse).status()).toBe(201)
    expect(orderRequests).toHaveLength(1)
    expect(orderRequests[0].agreementVersions).toEqual({
      terms: expect.any(String),
      refund: expect.any(String),
    })
    await expect(page.getByTestId('success-delivery-link')).toBeVisible({ timeout: 10_000 })
  })

  test('enforce mode rejects agreement-less orders and registrations at the API boundary', async ({ request }) => {
    // 两阶段注册完成阶段：缺协议确认 → 400 LEGAL_AGREEMENT_REQUIRED
    const apiEmail = `legal-api-${Date.now()}@test.local`
    const startedAt = Date.now() - 1_000
    const start = await request.post(`${API_BASE}/api/auth/register/start`, {
      data: { email: apiEmail },
    })
    expect(start.status()).toBe(202)
    const mail = await waitForCapturedEmail(request, apiEmail, { sinceMs: startedAt })
    const { token: regToken } = extractRegisterCompletePathAndToken(mail)

    const register = await request.post(`${API_BASE}/api/auth/register/complete`, {
      data: { token: regToken, password: 'Reg1ster#Flow-2026' },
    })
    expect(register.status()).toBe(400)
    expect((await register.json()).error.code).toBe('LEGAL_AGREEMENT_REQUIRED')

    // 下单：缺协议确认 → 400 REQUIRED；携带当前版本 → 201
    const token = await merchantToken(request)
    const created = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: `E2E法律契约-${Date.now()}`,
        type: '邀请码',
        price: 1,
        deliveryMode: 'instant_fixed',
        fixedContent: 'https://example.com/legal-api',
        fixedContentType: 'url',
        stockMode: 'unlimited',
        imageUrl: E2E_PRODUCT_COVER,
        images: [E2E_PRODUCT_COVER],
      },
    })
    expect(created.ok(), await created.text()).toBeTruthy()
    const product = (await created.json()) as { id: number }
    await publishProduct(request, token, product.id)

    const buyer = await userToken(request)
    const rejected = await request.post(`${API_BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${buyer}` },
      data: { productId: product.id },
    })
    expect(rejected.status()).toBe(400)
    expect((await rejected.json()).error.code).toBe('LEGAL_AGREEMENT_REQUIRED')

    // 当前版本从公开清单取（不硬编码版本号）。
    const documents = await request.get(`${API_BASE}/api/legal/documents`)
    expect(documents.ok()).toBeTruthy()
    const versions = Object.fromEntries(
      ((await documents.json()).documents as Array<{ slug: string; version: string }>).map(d => [d.slug, d.version]),
    )
    const accepted = await request.post(`${API_BASE}/api/orders`, {
      headers: { Authorization: `Bearer ${buyer}` },
      data: { productId: product.id, agreementVersions: { terms: versions.terms, refund: versions.refund } },
    })
    expect(accepted.status(), await accepted.text()).toBe(201)
  })
})
