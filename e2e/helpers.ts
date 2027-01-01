import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { createRequire } from 'node:module'

export const SEED_ACCOUNTS = {
  admin: { email: 'admin@moyuan.net', password: 'admin123' },
  user: { email: 'test@moyuan.net', password: 'user123' },
  merchant: { email: 'merchant@moyuan.net', password: 'merchant123' },
} as const

export const API_BASE = process.env.E2E_API_URL || 'http://localhost:3000'
export const E2E_PRODUCT_COVER = '/assets/e2e-cover.png'

type SeedAccount = { email: string; password: string }

type AuthenticatedSession = {
  user: Record<string, unknown>
  accessToken: string
}

type MfaLoginChallenge = {
  status: 'mfa_enrollment_required' | 'mfa_required'
  challengeId: string
}

const serverRequire = createRequire(new URL('../server/package.json', import.meta.url))
const { TOTP } = serverRequire('otpauth') as {
  TOTP: new (options: Record<string, unknown>) => { generate: (options: { timestamp: number }) => string }
}

const TEST_TOTP_FACTOR = /^[A-Z2-7]{32}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function authUrl(base: string, path: string) {
  return base ? `${base}/api/auth${path}` : `/api/auth${path}`
}

function seededAdminTotpFactor() {
  const factor = process.env.E2E_ADMIN_MFA_TOTP_SECRET
  if (!factor || !TEST_TOTP_FACTOR.test(factor)) {
    throw new Error('Default E2E administrator MFA factor is not configured')
  }
  return factor
}

function currentTotp(factor: string) {
  return new TOTP({
    issuer: 'MoNexus',
    label: 'administrator',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: factor,
  }).generate({ timestamp: Date.now() })
}

function authenticatedSession(body: unknown): AuthenticatedSession {
  if (!isRecord(body) || !isRecord(body.user) || typeof body.accessToken !== 'string' || body.accessToken.length === 0) {
    throw new Error('Authentication response did not create a usable session')
  }
  return { user: body.user, accessToken: body.accessToken }
}

function mfaChallenge(body: unknown): MfaLoginChallenge {
  if (
    !isRecord(body)
    || (body.status !== 'mfa_enrollment_required' && body.status !== 'mfa_required')
    || typeof body.challengeId !== 'string'
    || body.challengeId.length === 0
  ) {
    throw new Error('Administrator MFA challenge response is invalid')
  }
  return { status: body.status, challengeId: body.challengeId }
}

async function verifySeededAdminMfa(request: APIRequestContext, account: SeedAccount, apiBase: string): Promise<AuthenticatedSession> {
  const login = await request.post(authUrl(apiBase, '/login'), { data: account })
  await expect(login.status(), 'administrator password login response status').toBe(202)
  const challenge = mfaChallenge(await login.json())
  if (challenge.status !== 'mfa_required') {
    throw new Error('Default E2E seed administrator is not MFA-enrolled')
  }
  const verification = await request.post(authUrl(apiBase, '/mfa/verify'), {
    data: { challengeId: challenge.challengeId, method: 'totp', code: currentTotp(seededAdminTotpFactor()) },
  })
  await expect(verification.status(), 'administrator MFA verification response status').toBe(200)
  const issued = authenticatedSession(await verification.json())
  const profile = await request.get(authUrl(apiBase, '/me'), {
    headers: { Authorization: `Bearer ${issued.accessToken}` },
  })
  await expect(profile.status(), 'administrator MFA profile response status').toBe(200)
  const user = await profile.json()
  if (!isRecord(user)) throw new Error('Administrator MFA profile response is invalid')
  return { accessToken: issued.accessToken, user }
}

/**
 * Creates a normal server-issued E2E session. The CI-only seed pre-enrolls
 * the administrator, so it follows the public MFA verify state machine while
 * non-admin accounts retain the existing 200 path.
 */
export async function loginAsApi(request: APIRequestContext, account: SeedAccount): Promise<AuthenticatedSession> {
  if (account.email === SEED_ACCOUNTS.admin.email) {
    return verifySeededAdminMfa(request, account, API_BASE)
  }

  const login = await request.post(authUrl(API_BASE, '/login'), { data: account })
  await expect(login.status(), 'login response status').toBe(200)
  return authenticatedSession(await login.json())
}

/**
 * Publish a merchant-owned fixture through the real readiness gate.
 *
 * Product creation is intentionally draft-only.  E2E fixtures that exercise
 * public detail/checkout must therefore provide the canonical cover and use
 * the publish endpoint instead of relying on the old implicit-active behavior.
 */
export async function publishMerchantProduct(
  request: APIRequestContext,
  token: string,
  productId: number,
) {
  const cover = await request.put(`${API_BASE}/api/merchant/products/${productId}`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { imageUrl: E2E_PRODUCT_COVER, images: [E2E_PRODUCT_COVER] },
  })
  expect(cover.ok(), await cover.text()).toBeTruthy()

  const published = await request.post(`${API_BASE}/api/merchant/products/${productId}/publish`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(published.ok(), await published.text()).toBeTruthy()

  // SPEC-CATALOG-VIS-001 §4.2（P1.5）：发布后商品对**登录用户**可见，
  // 但对游客还需管理员批准当前公开内容版本。E2E 若断言"游客可见"，
  // 必须走这一步；只发布不批准会让游客侧拿到 403/空列表。
  await approveGuestEligibility(request, productId)
}

/**
 * 管理员批准商品的游客公开资格（P1.5）。
 *
 * 两个 expected 值从当前状态读出后再提交，模拟真实管理员的"打开审批 →
 * 提交"两步；并发场景下服务端会以 409 拒绝不匹配的提交。
 */
export async function approveGuestEligibility(
  request: APIRequestContext,
  productId: number,
) {
  const admin = await loginAsApi(request, SEED_ACCOUNTS.admin)
  const current = await request.get(
    `${API_BASE}/api/admin/products/${productId}/guest-eligibility`,
    { headers: { Authorization: `Bearer ${admin.accessToken}` } },
  )
  expect(current.ok(), await current.text()).toBeTruthy()
  const state = await current.json() as {
    publicContentRevision: number
    version: number
  }

  const approved = await request.post(
    `${API_BASE}/api/admin/products/${productId}/guest-eligibility`,
    {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
      data: {
        action: 'approve',
        expectedPublicContentRevision: state.publicContentRevision,
        expectedEligibilityVersion: state.version,
      },
    },
  )
  expect(approved.ok(), await approved.text()).toBeTruthy()
}

/** Clear any existing browser session before visiting `/login` so switching
 * accounts on the same page does not trigger the authenticated auto-redirect
 * from `/login` back to `/`. */
async function clearBrowserSessionForLogin(page: Page) {
  const currentUrl = page.url()
  if (currentUrl.startsWith('http://') || currentUrl.startsWith('https://')) {
    await page.evaluate(() => {
      window.localStorage.removeItem('monexus-auth')
      window.localStorage.removeItem('monexus-auth-pending-session')
      window.localStorage.removeItem('monexus-auth-pending-refresh-v1')
    }).catch(() => {})
    await page.context().clearCookies()
  }
}

async function loginAdminPage(page: Page, account: SeedAccount) {
  // page.request shares the BrowserContext cookie jar. Clear any prior user
  // session, open the same origin first, then use its relative Vite-proxied
  // API path rather than API_BASE.
  await clearBrowserSessionForLogin(page)
  await page.goto('/login')
  const session = await verifySeededAdminMfa(page.request, account, '')
  await page.evaluate((authenticated: AuthenticatedSession) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: authenticated.user,
        accessToken: authenticated.accessToken,
        isLoggedIn: true,
      },
      version: 0,
    }))
  }, session)
  await page.goto('/')
  await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
}

/** 用 seed 账号通过登录页登录，登录成功后停在商城首页（/）。 */
export async function loginAs(page: Page, account: SeedAccount) {
  if (account.email === SEED_ACCOUNTS.admin.email) {
    await loginAdminPage(page, account)
    return
  }

  await clearBrowserSessionForLogin(page)
  await page.goto('/login')
  await page.addStyleTag({
    content: '*, *::before, *::after { animation: none !important; transition: none !important; }',
  })
  const emailInput = page.getByLabel('邮箱地址')
  try {
    await emailInput.waitFor({ state: 'visible', timeout: 5000 })
  } catch {
    // Handle a fresh page opened inside an already-authenticated BrowserContext
    // where localStorage carried an existing session and `/login` redirected away.
    await clearBrowserSessionForLogin(page)
    await page.goto('/login')
    await page.addStyleTag({
      content: '*, *::before, *::after { animation: none !important; transition: none !important; }',
    })
    await emailInput.waitFor({ state: 'visible', timeout: 10000 })
  }
  await emailInput.fill(account.email)
  await page.getByLabel('密码', { exact: true }).fill(account.password)
  const loginResponse = page.waitForResponse((response) =>
    response.url().includes('/api/auth/login') && response.request().method() === 'POST'
  )
  await page.getByRole('button', { name: '登录' }).click()
  const loginResult = await loginResponse
  const loginBody = loginResult.ok() ? '' : `: ${(await loginResult.text()).slice(0, 500)}`
  await expect(loginResult.status(), `login response status${loginBody}`).toBe(200)
  await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
}

/** Seed accounts are unverified; dismiss their mobile reminder through the UI
 * before testing the resting navbar. Dismissal persists for this browser session. */
export async function dismissMobileEmailReminder(page: Page) {
  const reminder = page.getByTestId('action-island-notice')
  await expect(reminder).toContainText('邮箱尚未验证')
  await reminder.getByRole('button', { name: '收起通知', exact: true }).click()
  await expect(reminder).toBeHidden()
  await expect(page.getByRole('button', { name: '打开导航菜单' })).toBeVisible()
}

/** Select an admin panel through the navigation rendered for the current viewport. */
export async function selectAdminTab(page: Page, tabId: string) {
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    const trigger = page.getByTestId('admin-mobile-nav-trigger')
    await expect(trigger).toBeVisible({ timeout: 10_000 })
    await trigger.click()

    const item = page.getByTestId(`admin-mobile-nav-item-${tabId}`)
    await expect(item).toBeVisible()
    await item.click()
    await expect(page.getByTestId('admin-mobile-nav-drawer')).toBeHidden()
    return
  }

  const item = page.getByTestId(`admin-nav-item-${tabId}`)
  await expect(item).toBeVisible({ timeout: 10_000 })
  await item.click()
}

const E2E_PURCHASE_NOTES = 'E2E购买须知：兑换前请确认适用条件。'
const E2E_AFTER_SALES = 'E2E售后说明：订单问题请提交售后工单。'

/** Fill currently visible template-attribute controls that are still empty. */
export async function fillVisibleTemplateAttributeControls(page: Page, sample = 'E2E模板参数') {
  const controls = page.getByTestId('template-attribute-fields').locator('[data-testid$="-control"]')
  const count = await controls.count()
  for (let i = 0; i < count; i++) {
    const control = controls.nth(i)
    if ((await control.inputValue()).trim() === '') {
      await control.fill(sample)
    }
  }
}

/**
 * 展示信息步：补齐 v2 首次发布必填的购买须知 / 售后说明，以及当前模板的商品参数。
 */
export async function fillWizardPublicationDetails(page: Page) {
  await fillVisibleTemplateAttributeControls(page)
  await page.getByTestId('product-details-purchaseNotes').fill(E2E_PURCHASE_NOTES)
  await page.getByTestId('product-details-afterSalesInstructions').fill(E2E_AFTER_SALES)
}

/** 定价步：补齐当前模板主规格必填参数（发布门禁会校验 offer attributes）。 */
export async function fillWizardOfferAttributes(page: Page) {
  await fillVisibleTemplateAttributeControls(page, 'E2E套餐包含内容')
}

/**
 * 走分步创建页发布一个「固定内容直发 · 外部链接」商品。
 * P2 起商品创建不再走弹窗，统一使用 /merchant/products/new 向导。
 */
export async function createInstantFixedProductViaWizard(
  page: Page,
  options: { name: string; url: string; price?: string; type?: string }
) {
  await page.goto('/merchant/products/new')
  await expect(page.getByTestId('product-create-wizard')).toBeVisible({ timeout: 10_000 })

  await page.getByTestId('template-fixed_content').click()
  await page.getByTestId('wizard-next').click()

  await page.getByTestId('wizard-name').fill(options.name)
  await page.getByTestId('product-image-url-input').fill(E2E_PRODUCT_COVER)
  await page.getByTestId('product-image-url-hotlink').click()
  const category = page.getByTestId('product-category-select')
  if (!(await category.inputValue())) {
    await category.selectOption({ index: 1 })
  }
  await fillWizardPublicationDetails(page)
  await page.getByTestId('wizard-next').click()

  await page.getByTestId('wizard-price').fill(options.price ?? '1')
  await fillWizardOfferAttributes(page)
  await page.getByTestId('wizard-next').click()

  await page.getByRole('radio', { name: '外部链接' }).check()
  await page.getByTestId('fixed-content-input').fill(options.url)
  await expect(page.getByTestId('stock-mode-select')).toHaveValue('unlimited')
  await page.getByTestId('wizard-next').click()

  await page.getByTestId('wizard-save-draft').click()
  await expect(page.getByTestId('wizard-step-availability')).toBeVisible({ timeout: 10_000 })
  await page.getByTestId('wizard-next').click()
  await expect(page.getByTestId('publication-ready')).toBeVisible({ timeout: 10_000 })
  await page.getByTestId('publication-publish').click()
  await expect(page).toHaveURL(/\/merchant(?:\/|$)/, { timeout: 10_000 })
}
