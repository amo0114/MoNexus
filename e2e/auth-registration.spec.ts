import { createRequire } from 'node:module'
import { expect, test, type Page } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs } from './helpers'
import {
  clearCapturedEmails,
  extractRegisterCompletePathAndToken,
  extractResetPasswordPathAndToken,
  formatRouteLabel,
  registerUserTwoPhaseViaUi,
  waitForCapturedEmail,
} from './support/authRegistration'

const require = createRequire(import.meta.url)
const AXE_SOURCE_PATH = require.resolve('axe-core')

const NO_MOTION = '*, *::before, *::after { animation: none !important; transition: none !important; }'

// Keep all failure artifacts disabled on suites handling real credentials & email tokens.
test.use({
  trace: 'off',
  screenshot: 'off',
  video: 'off',
})

async function runAxeAudit(page: Page) {
  await page.addScriptTag({ path: AXE_SOURCE_PATH })
  const results = await page.evaluate(async () => {
    const axeGlobal = (window as unknown as {
      axe: {
        run: (
          context: Document,
          options: { runOnly: { type: string; values: string[] } },
        ) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: string[] }> }> }>
      }
    }).axe
    return axeGlobal.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      },
    })
  })
  return results.violations
}

test.describe('two-phase email-proof registration, anti-enumeration & recovery journeys', () => {
  test.beforeEach(async ({ request }) => {
    await clearCapturedEmails(request)
  })

  test('completes real-mail 2-phase registration, verifies email immediately, and blocks duplicate email enumeration (#1, #3, #4, #6, #10, #13, #14)', async ({ page, request }) => {
    const email = `e2e-2phase-${Date.now()}@test.local`
    const password = 'TwoPhase#Pass-2026!'
    const startedAt = Date.now() - 1_000

    await page.goto('/login')
    await page.addStyleTag({ content: NO_MOTION })
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('link', { name: '返回首页' })).toBeVisible()

    // Switch via segmented tab -> URL updates to /register.
    await page.getByRole('tab', { name: '注册' }).click()
    await expect(page).toHaveURL(/\/register$/)
    await expect(page.getByRole('heading', { name: '创建账号' })).toBeVisible()

    // Inline error on invalid email before hitting API.
    await page.getByLabel('邮箱地址').fill('bad-email')
    await page.getByRole('button', { name: '发送注册确认邮件' }).click()
    await expect(page.getByLabel('邮箱地址')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByText('请输入有效的邮箱地址')).toBeVisible()

    // Submit valid email -> 202 neutral confirmation.
    await page.getByLabel('邮箱地址').fill(email)
    const startResp = page.waitForResponse(
      (r) => r.url().includes('/api/auth/register/start') && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: '发送注册确认邮件' }).click()
    expect((await startResp).status()).toBe(202)
    await expect(page.getByTestId('register-start-submitted')).toBeVisible()

    // Capture real email from loopback SMTP and open #token= link.
    const confirmMail = await waitForCapturedEmail(request, email, { sinceMs: startedAt })
    const { relativePath } = extractRegisterCompletePathAndToken(confirmMail)
    await page.goto(relativePath)
    await page.addStyleTag({ content: NO_MOTION })
    await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()
    // Token fragment MUST be scrubbed immediately.
    await expect(page).toHaveURL(/\/register\/complete$/)
    expect(await page.evaluate(() => window.location.hash)).toBe('')

    // Confirm-password mismatch triggers inline error & strength meter works.
    await page.getByLabel('设置密码', { exact: true }).fill(password)
    await expect(page.getByRole('meter', { name: '密码强度' })).toBeVisible()
    await page.getByLabel('确认密码', { exact: true }).fill('Mismatch#Pass-2026!')
    await page.getByRole('button', { name: '完成注册' }).click()
    await expect(page.getByText('两次输入的密码不一致')).toBeVisible()
    await expect(page.getByLabel('确认密码', { exact: true })).toHaveAttribute('aria-invalid', 'true')

    // Fix confirm password and complete signup.
    await page.getByLabel('确认密码', { exact: true }).fill(password)
    const completeResp = page.waitForResponse(
      (r) => r.url().includes('/api/auth/register/complete') && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: '完成注册' }).click()
    expect((await completeResp).status()).toBe(201)
    await expect(page).toHaveURL(/\/$/, { timeout: 15_000 })

    // Verify the new user's emailVerified timestamp is populated immediately.
    const token = await page.evaluate(() => JSON.parse(localStorage.getItem('monexus-auth') ?? '{}').state?.accessToken as string)
    const me = await request.get(`${API_BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(me.status()).toBe(200)
    const meBody = (await me.json()) as { email: string; emailVerified: string | null }
    expect(meBody.email).toBe(email)
    expect(meBody.emailVerified).toBeTruthy()

    // Anti-enumeration: re-registering an existing email returns identical 202 and sends a safety notice without token.
    const dupStartedAt = Date.now() - 1_000
    const dupRes = await request.post(`${API_BASE}/api/auth/register/start`, {
      data: { email: SEED_ACCOUNTS.user.email },
    })
    expect(dupRes.status()).toBe(202)
    const safetyMail = await waitForCapturedEmail(request, SEED_ACCOUNTS.user.email, {
      sinceMs: dupStartedAt,
      subjectIncludes: '账号安全提醒',
    })
    expect(safetyMail.text).not.toContain('#token=')

    // Legacy single-step POST /api/auth/register returns 410 REGISTRATION_FLOW_UPGRADED when open.
    const legacy = await request.post(`${API_BASE}/api/auth/register`, {
      data: { email: `legacy-${Date.now()}@test.local`, password },
    })
    expect(legacy.status()).toBe(410)
    expect((await legacy.json()).error.code).toBe('REGISTRATION_FLOW_UPGRADED')
  })

  test('completes password reset via #token= fragment link with immediate URL scrub and weak-password retry (#2, #3, #4, #7)', async ({ page, request }) => {
    const email = `e2e-reset-${Date.now()}@test.local`
    const initialPassword = 'Initial#Pass-2026!'
    const nextPassword = 'Rotated#Pass-2026!'

    await registerUserTwoPhaseViaUi(page, request, { email, password: initialPassword })
    // Sign out so we can test the unauthenticated password reset flow.
    await page.evaluate(() => localStorage.clear())
    await clearCapturedEmails(request)

    const resetStartedAt = Date.now() - 1_000
    await page.goto('/forgot-password')
    await page.addStyleTag({ content: NO_MOTION })
    await expect(page.getByRole('main')).toHaveCount(1)
    const emailInput = page.getByLabel('邮箱地址')
    await expect(emailInput).toHaveAttribute('autocomplete', 'email')
    await emailInput.fill(email)
    await page.getByRole('button', { name: '发送重置链接' }).click()
    await expect(page.getByTestId('forgot-password-submitted')).toBeVisible()

    const resetMail = await waitForCapturedEmail(request, email, { sinceMs: resetStartedAt })
    expect(resetMail.text).toContain('/reset-password#token=')
    expect(resetMail.text).not.toMatch(/\/reset-password\/[A-Za-z0-9_-]{8,}/)
    const { relativePath } = extractResetPasswordPathAndToken(resetMail)

    await page.goto(relativePath)
    await page.addStyleTag({ content: NO_MOTION })
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page).toHaveURL(/\/reset-password$/)
    expect(await page.evaluate(() => window.location.hash)).toBe('')

    // Weak password rejected inline without burning the token.
    await page.getByLabel('新密码', { exact: true }).fill('12345678')
    await page.getByLabel('确认新密码', { exact: true }).fill('12345678')
    await page.getByRole('button', { name: '重置密码' }).click()
    await expect(page.getByText('该密码过于常见，请更换')).toBeVisible()
    await expect(page.getByLabel('新密码', { exact: true })).toHaveAttribute('aria-invalid', 'true')

    // Strong password succeeds using the retained in-memory token.
    await page.getByLabel('新密码', { exact: true }).fill(nextPassword)
    await page.getByLabel('确认新密码', { exact: true }).fill(nextPassword)
    await page.getByRole('button', { name: '重置密码' }).click()
    await expect(page.getByTestId('reset-password-success')).toBeVisible()

    await page.getByRole('button', { name: '立即前往登录' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('邮箱地址').fill(email)
    await page.getByLabel('密码', { exact: true }).fill(nextPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
  })

  test('redirects logged-in visitors on /login (#8), blocks ?invite= when registration closed (#9), and guides anonymous /verify-email (#11)', async ({ page }) => {
    // 1. #9: Registration closed + ?invite= stays on /login without flashing register form.
    await page.route('**/api/auth/registration-status', (route) => route.fulfill({
      json: {
        registrationEnabled: false,
        registrationAvailable: false,
        inviteRequired: false,
        challenge: null,
        legalRequirement: null,
      },
    }))
    await page.goto('/login?invite=ABCD2345')
    await expect(page.getByText('当前暂停接受新用户注册')).toBeVisible()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('tab', { name: '注册' })).toHaveCount(0)
    await expect(page.getByText(/注册积分奖励/)).toHaveCount(0)
    await page.unroute('**/api/auth/registration-status')

    // 2. #10: /i/:code routes to /register and scrubs invite param after pre-filling.
    await page.goto('/i/abcd2345')
    await expect(page).toHaveURL(/\/register$/)
    await expect(page.getByLabel(/邀请码/)).toHaveValue('ABCD2345')

    // 3. #11: Anonymous /verify-email#token= discards token and carries returnTo=/profile?tab=settings.
    await page.goto('/verify-email#token=anon-discard-token')
    await expect(page.getByRole('heading', { name: '请先登录' })).toBeVisible()
    await expect(page).toHaveURL(/\/verify-email$/)
    expect(await page.evaluate(() => window.location.hash)).toBe('')
    await page.getByRole('button', { name: '前往登录' }).click()
    await expect(page).toHaveURL(/\/login$/)

    // Complete login -> lands directly on /profile?tab=settings.
    await page.getByLabel('邮箱地址').fill(SEED_ACCOUNTS.user.email)
    await page.getByLabel('密码', { exact: true }).fill(SEED_ACCOUNTS.user.password)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/profile\?tab=settings$/, { timeout: 10_000 })

    // 4. #8: Already-logged-in visitor opening /login or /login?returnTo=//evil.example redirects safely to /.
    await page.goto('/login')
    await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
    await page.goto('/login?returnTo=//evil.example/phish')
    await expect(page).toHaveURL(/\/$/, { timeout: 10_000 })
  })
})

test.describe('4-theme, multi-viewport, touch sizing & axe-core audit (#5, #7, #12, #15, #16, #17)', () => {
  const THEMES = ['light', 'dark', 'soft', 'ink'] as const
  const STATIC_AUTH_ROUTES = [
    { label: '/login', url: '/login' },
    { label: '/register', url: '/register' },
    { label: '/forgot-password', url: '/forgot-password' },
    { label: '/reset-password', url: '/reset-password#token=audit-sample-token' },
    { label: '/verify-email', url: '/verify-email' },
    { label: '/restore-setup', url: '/restore-setup' },
  ] as const

  async function assertActiveDomTheme(page: Page, theme: (typeof THEMES)[number]) {
    const state = await page.evaluate(() => ({
      hasDarkClass: document.documentElement.classList.contains('dark'),
      dataTheme: document.documentElement.getAttribute('data-theme'),
    }))
    if (theme === 'dark') {
      expect(state.hasDarkClass, 'dark theme html.dark class').toBe(true)
      expect(state.dataTheme, 'dark theme data-theme').toBeNull()
    } else if (theme === 'light') {
      expect(state.hasDarkClass, 'light theme html.dark class').toBe(false)
      expect(state.dataTheme, 'light theme data-theme').toBeNull()
    } else {
      expect(state.hasDarkClass, `${theme} theme html.dark class`).toBe(false)
      expect(state.dataTheme, `${theme} theme data-theme`).toBe(theme)
    }
  }

  test('never leaks #token= or ?query credentials into Playwright assertion failure messages (P1-R2-02)', () => {
    const syntheticCanary = 'SYNTHETIC_TOKEN_CANARY_987654321'
    const rawRoute = `/register/complete?invite=ABCD2345#token=${syntheticCanary}`
    const safeLabel = formatRouteLabel(rawRoute)
    expect(safeLabel).toBe('/register/complete')
    expect(safeLabel).not.toContain(syntheticCanary)
    expect(safeLabel).not.toContain('ABCD2345')

    let caughtMessage = ''
    try {
      expect(['mock-violation'], `axe violations on ${safeLabel} (theme=dark)`).toEqual([])
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err)
    }
    expect(caughtMessage).toContain('/register/complete')
    expect(caughtMessage).not.toContain(syntheticCanary)
    expect(caughtMessage).not.toContain('ABCD2345')
  })

  test('passes axe-core WCAG 2.1 AA + best-practice across all auth routes (including /register/complete) and all 4 themes with isolated contexts, per-theme DOM checks, crisp dark primary CTA, and preserved password padding (#12, #16, P1-R2-02, P2-05, P3-01, P3-R2-01)', async ({ browser, request }) => {
    await clearCapturedEmails(request)
    const auditEmail = `e2e-4theme-complete-${Date.now()}@test.local`
    const startedAt = Date.now() - 1_000
    const start = await request.post(`${API_BASE}/api/auth/register/start`, { data: { email: auditEmail } })
    expect(start.status()).toBe(202)
    const mail = await waitForCapturedEmail(request, auditEmail, { sinceMs: startedAt })
    const { relativePath: registerCompletePath } = extractRegisterCompletePathAndToken(mail)

    const allRoutes = [
      ...STATIC_AUTH_ROUTES,
      { label: formatRouteLabel(registerCompletePath), url: registerCompletePath },
    ] as const

    for (const theme of THEMES) {
      // Fresh context per theme avoids stacking addInitScript handlers across iterations (P3-R2-01).
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      try {
        await page.addInitScript((selectedTheme) => {
          localStorage.setItem('theme', selectedTheme)
        }, theme)

        for (const route of allRoutes) {
          await page.goto(route.url)
          await page.addStyleTag({ content: NO_MOTION })
          await assertActiveDomTheme(page, theme)
          await expect(page.getByRole('main')).toHaveCount(1)
          await expect(page.locator('h1')).toHaveCount(1)

          if (route.label === '/register/complete') {
            await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()
          }

          const violations = await runAxeAudit(page)
          expect(
            violations,
            `axe violations on ${route.label} (theme=${theme}): ${JSON.stringify(violations)}`,
          ).toEqual([])
        }

        if (theme === 'dark') {
          await page.goto('/login')
          await page.addStyleTag({ content: NO_MOTION })
          await assertActiveDomTheme(page, 'dark')
          const ctaStyle = await page.getByRole('button', { name: '登录' }).evaluate((el) => {
            const cs = getComputedStyle(el)
            return { bg: cs.backgroundColor, color: cs.color }
          })
          expect(ctaStyle.bg).toBe('rgb(79, 70, 229)')
          expect(ctaStyle.color).toBe('rgb(255, 255, 255)')

          // P3-01: PasswordInput keeps its 48px (pr-12) right padding for the toggle button.
          const pwPaddingRight = await page.getByLabel('密码', { exact: true }).evaluate((el) =>
            parseFloat(getComputedStyle(el).paddingRight),
          )
          expect(pwPaddingRight, 'PasswordInput right padding reserved for eye toggle').toBeGreaterThanOrEqual(48)

          // Verify dark CTA styling on /register/complete as well.
          await page.goto(registerCompletePath)
          await page.addStyleTag({ content: NO_MOTION })
          await assertActiveDomTheme(page, 'dark')
          await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()
          const completeCtaStyle = await page.getByRole('button', { name: '完成注册' }).evaluate((el) => {
            const cs = getComputedStyle(el)
            return { bg: cs.backgroundColor, color: cs.color }
          })
          expect(completeCtaStyle.bg).toBe('rgb(79, 70, 229)')
          expect(completeCtaStyle.color).toBe('rgb(255, 255, 255)')
        }
      } finally {
        await ctx.close()
      }
    }
  })

  test('enforces zero horizontal overflow, compact mobile brand header (<72px), above-fold CTA, and >=16px/44px touch inputs across portrait, tablet, and phone landscape (#5, #15, P1-R2-02, P2-05)', async ({ browser, request }) => {
    await clearCapturedEmails(request)
    const vpEmail = `e2e-vp-complete-${Date.now()}@test.local`
    const startedAt = Date.now() - 1_000
    const start = await request.post(`${API_BASE}/api/auth/register/start`, { data: { email: vpEmail } })
    expect(start.status()).toBe(202)
    const mail = await waitForCapturedEmail(request, vpEmail, { sinceMs: startedAt })
    const { relativePath: registerCompletePath } = extractRegisterCompletePathAndToken(mail)

    const viewports = [
      { width: 320, height: 568, isMobile: true, hasTouch: true },
      { width: 375, height: 667, isMobile: true, hasTouch: true },
      { width: 390, height: 844, isMobile: true, hasTouch: true },
      { width: 844, height: 390, isMobile: true, hasTouch: true }, // Phone landscape (#5, P2-05)
      { width: 768, height: 1024, isMobile: true, hasTouch: true },
      { width: 1280, height: 900, isMobile: false, hasTouch: false },
    ] as const

    const routes = [
      { label: '/login', url: '/login' },
      { label: '/register', url: '/register' },
      { label: formatRouteLabel(registerCompletePath), url: registerCompletePath },
      { label: '/forgot-password', url: '/forgot-password' },
      { label: '/reset-password', url: '/reset-password#token=vp-sample' },
    ] as const

    for (const vp of viewports) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
      })
      const page = await ctx.newPage()
      try {
        for (const route of routes) {
          await page.goto(route.url)
          await page.addStyleTag({ content: NO_MOTION })
          await expect(page.getByRole('main')).toHaveCount(1)
          if (route.label === '/register/complete') {
            await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()
          }

          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          )
          expect(overflow, `horizontal overflow on ${route.label} @ ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1)
        }

        if (vp.width === 390 && vp.height === 844) {
          // Phase 1 login & register CTAs above fold + compact brand header <72px.
          await page.goto('/login')
          await page.addStyleTag({ content: NO_MOTION })
          const brandHeader = page.getByTestId('auth-brand-header')
          const brandBox = await brandHeader.boundingBox()
          expect(brandBox!.height, 'mobile brand header height').toBeLessThan(72)

          const loginCtaBox = await page.getByRole('button', { name: '登录' }).boundingBox()
          expect(loginCtaBox!.y + loginCtaBox!.height, 'mobile login primary CTA above fold').toBeLessThanOrEqual(844)

          await page.goto('/register')
          await page.addStyleTag({ content: NO_MOTION })
          const regCtaBox = await page.getByRole('button', { name: '发送注册确认邮件' }).boundingBox()
          expect(regCtaBox!.y + regCtaBox!.height, 'mobile phase-1 register CTA above fold').toBeLessThanOrEqual(844)

          await page.goto(registerCompletePath)
          await page.addStyleTag({ content: NO_MOTION })
          await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()
          const completeCtaBox = await page.getByRole('button', { name: '完成注册' }).boundingBox()
          expect(completeCtaBox!.y + completeCtaBox!.height, 'mobile phase-2 register CTA above fold').toBeLessThanOrEqual(844)
        }

        if ((vp.width === 768 || vp.width === 844) && vp.hasTouch) {
          await page.goto('/login')
          await page.addStyleTag({ content: NO_MOTION })
          const inputMetrics = await page.getByLabel('邮箱地址').evaluate((el) => {
            const cs = getComputedStyle(el)
            const rect = el.getBoundingClientRect()
            return { fontSize: parseFloat(cs.fontSize), height: rect.height }
          })
          expect(inputMetrics.fontSize, `${vp.width}px touch input font-size`).toBeGreaterThanOrEqual(16)
          expect(inputMetrics.height, `${vp.width}px touch input height`).toBeGreaterThanOrEqual(44)
        }
      } finally {
        await ctx.close()
      }
    }
  })

  test('verifies explicit dark theme on mobile /register/complete with axe-core zero violations (P2-05)', async ({ page, request }) => {
    await clearCapturedEmails(request)
    const email = `e2e-complete-dark-mobile-${Date.now()}@test.local`
    const startedAt = Date.now() - 1_000
    const start = await request.post(`${API_BASE}/api/auth/register/start`, { data: { email } })
    expect(start.status()).toBe(202)
    const mail = await waitForCapturedEmail(request, email, { sinceMs: startedAt })
    const { relativePath } = extractRegisterCompletePathAndToken(mail)

    await page.addInitScript(() => {
      localStorage.setItem('theme', 'dark')
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(relativePath)
    await page.addStyleTag({ content: NO_MOTION })
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible()

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)

    const ctaStyle = await page.getByRole('button', { name: '完成注册' }).evaluate((el) => {
      const cs = getComputedStyle(el)
      return { bg: cs.backgroundColor, color: cs.color }
    })
    expect(ctaStyle.bg).toBe('rgb(79, 70, 229)')
    expect(ctaStyle.color).toBe('rgb(255, 255, 255)')

    const violations = await runAxeAudit(page)
    expect(violations, `axe violations on dark mobile /register/complete: ${JSON.stringify(violations)}`).toEqual([])
  })
})
