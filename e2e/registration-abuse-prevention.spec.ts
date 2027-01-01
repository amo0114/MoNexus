import { expect, test, type Page } from '@playwright/test'
import { selectAdminTab } from './helpers'
import { createMockAccessToken } from './auth-fixtures'
import { currentAdminCapabilities } from './admin-capabilities-fixtures'

const profile = {
  id: 991,
  email: 'registration-ui@test.local',
  nickname: null,
  role: 'user',
  status: '正常',
  points: 0,
  emailVerified: null,
  merchant: null,
}

const adminProfile = {
  ...profile,
  id: 1,
  email: 'admin-abuse-ui@test.local',
  role: 'admin',
  emailVerified: '2026-08-01T00:00:00.000Z',
}

const userAccessToken = createMockAccessToken(profile)
const adminAccessToken = createMockAccessToken(adminProfile)

const registry = {
  productTypes: [],
  deliveryModes: [],
  orderStatuses: [],
  settlementStatuses: [],
  pagination: { defaultPageSize: 10, maxPageSize: 100 },
  inventory: { lowStockThreshold: 5 },
  memberTiers: [],
  memberTierThresholds: { silver: 1_000, gold: 5_000, platinum: 10_000 },
  memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
}

function apiRoute(path: string) {
  const expectedPathname = `/api${path}`
  return (url: URL) => url.pathname === expectedPathname
}

async function mockRegistry(page: Page) {
  await page.route(apiRoute('/config/registry'), route => route.fulfill({ json: registry }))
}

async function mockTurnstile(page: Page, proof: string) {
  await page.addInitScript((preparedProof) => {
    let options: { action: string; callback: (token: string) => void } | null = null
    ;(window as unknown as { turnstileAction?: string }).turnstileAction = undefined
    ;(window as unknown as { turnstileExecuteCalls?: number }).turnstileExecuteCalls = 0
    ;(window as unknown as { turnstile: unknown }).turnstile = {
      render: (_container: HTMLElement, nextOptions: { action: string; callback: (token: string) => void }) => {
        options = nextOptions
        ;(window as unknown as { turnstileAction?: string }).turnstileAction = nextOptions.action
        return 'fake-turnstile-widget'
      },
      execute: () => {
        const state = window as unknown as { turnstileExecuteCalls: number }
        state.turnstileExecuteCalls += 1
        options?.callback(preparedProof)
      },
      reset: () => undefined,
      remove: () => undefined,
    }
  }, proof)
}

test('prepares a one-time in-memory Turnstile proof before registration submission', async ({ page }) => {
  const proof = 'turnstile-proof-must-not-persist'
  let registerPayload: Record<string, unknown> | null = null

  await mockTurnstile(page, proof)
  await mockRegistry(page)
  await page.route(apiRoute('/auth/registration-status'), route => route.fulfill({
    json: {
      registrationEnabled: true,
      registrationAvailable: true,
      challenge: { provider: 'turnstile', siteKey: 'public-test-site-key' },
    },
  }))
  await page.route(apiRoute('/auth/register/start'), async route => {
    registerPayload = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    await route.fulfill({
      status: 202,
      json: { message: '如果该邮箱可用，我们已发送注册确认邮件，请查收并按邮件指引完成注册。' },
    })
  })
  await page.route(apiRoute('/auth/me'), route => route.fulfill({ json: profile }))
  await page.route(apiRoute('/faka-bridge/newyear-2027/traffic-reset'), route => route.fulfill({
    json: {
      enabled: false,
      eligible: false,
      campaignCode: 'newyear_2027_web_reset_v1',
      state: 'disabled',
      grant: null,
      account: null,
      subscription: null,
      latestOperation: null,
    },
  }))

  await page.goto('/login')
  await page.getByRole('tab', { name: '注册' }).click()
  await expect.poll(() => page.evaluate(() => (
    window as unknown as { turnstileExecuteCalls?: number }
  ).turnstileExecuteCalls ?? 0)).toBeGreaterThan(0)
  expect(await page.evaluate(() => (
    window as unknown as { turnstileAction?: string }
  ).turnstileAction)).toBe('register')
  expect(registerPayload).toBeNull()

  // A completed interaction-only proof stays invisible and does not leave an
  // empty bordered shell in the form.
  const turnstileContainer = page.getByTestId('turnstile-widget-container')
  await expect(turnstileContainer).toHaveCSS('opacity', '0')
  await expect(turnstileContainer).toHaveCSS('height', '1px')
  await expect(page.getByTestId('turnstile-status')).toHaveCount(0)
  await page.getByLabel('邮箱地址').fill(profile.email)
  await expect(page.getByRole('button', { name: '发送注册确认邮件' })).toBeEnabled()
  const executeCallsBeforeSubmit = await page.evaluate(() => (
    window as unknown as { turnstileExecuteCalls?: number }
  ).turnstileExecuteCalls)
  await page.getByRole('button', { name: '发送注册确认邮件' }).click()

  await expect(page.getByTestId('register-start-submitted')).toBeVisible()
  expect(await page.evaluate(() => (
    window as unknown as { turnstileExecuteCalls?: number }
  ).turnstileExecuteCalls)).toBe(executeCallsBeforeSubmit)
  expect(registerPayload).toMatchObject({
    email: profile.email,
    humanVerification: { provider: 'turnstile', payload: proof },
  })
  const stored = await page.evaluate(() => localStorage.getItem('monexus-auth') ?? '')
  expect(stored).not.toContain(proof)
})

test('asks for a login proof only after the server requires one, even with registration closed', async ({ page }) => {
  const proof = 'login-proof-must-not-persist'
  const loginPayloads: Array<Record<string, unknown>> = []

  await mockTurnstile(page, proof)
  await mockRegistry(page)
  await page.route(apiRoute('/auth/registration-status'), route => route.fulfill({
    json: {
      registrationEnabled: false,
      registrationAvailable: false,
      challenge: null,
    },
  }))
  let descriptorRequests = 0
  await page.route(apiRoute('/auth/login-verification'), route => {
    descriptorRequests += 1
    return route.fulfill({ json: { challenge: { provider: 'turnstile', siteKey: 'public-test-site-key' } } })
  })
  await page.route(apiRoute('/auth/login'), async route => {
    const payload = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    loginPayloads.push(payload)
    if (!payload.humanVerification) {
      await route.fulfill({ status: 400, json: { error: { code: 'HUMAN_VERIFICATION_REQUIRED', message: '请完成安全验证' } } })
      return
    }
    await route.fulfill({ json: { user: profile, accessToken: userAccessToken } })
  })
  await page.route(apiRoute('/auth/me'), route => route.fulfill({ json: profile }))
  await page.route(apiRoute('/faka-bridge/newyear-2027/traffic-reset'), route => route.fulfill({
    json: {
      enabled: false,
      eligible: false,
      campaignCode: 'newyear_2027_web_reset_v1',
      state: 'disabled',
      grant: null,
      account: null,
      subscription: null,
      latestOperation: null,
    },
  }))

  await page.goto('/login')
  await page.getByLabel('邮箱地址').fill(profile.email)
  await page.getByLabel('密码', { exact: true }).fill('correct-password')
  expect(descriptorRequests).toBe(0)
  // No widget is mounted before the server asks for one.
  expect(await page.evaluate(() => (window as unknown as { turnstileAction?: string }).turnstileAction)).toBeUndefined()
  await page.getByRole('button', { name: '登录', exact: true }).click()

  await expect(page.getByRole('alert')).toContainText('请完成安全验证后继续登录')
  await expect.poll(() => page.evaluate(() => (window as unknown as { turnstileAction?: string }).turnstileAction)).toBe('login')
  await page.getByRole('button', { name: '登录', exact: true }).click()

  await expect(page).toHaveURL(/\/$/)
  expect(descriptorRequests).toBe(1)
  expect(loginPayloads).toEqual([
    { email: profile.email, password: 'correct-password' },
    { email: profile.email, password: 'correct-password', humanVerification: { provider: 'turnstile', payload: proof } },
  ])
  const stored = await page.evaluate(() => localStorage.getItem('monexus-auth') ?? '')
  expect(stored).not.toContain(proof)
})

test('binds password-reset proofs to the forgot_password action without persisting them', async ({ page }) => {
  const proof = 'forgot-password-proof-must-not-persist'
  let forgotPasswordPayload: Record<string, unknown> | null = null

  await mockTurnstile(page, proof)
  await mockRegistry(page)
  await page.route(apiRoute('/auth/forgot-password-verification'), route => route.fulfill({
    json: {
      challenge: { provider: 'turnstile', siteKey: 'public-test-site-key' },
    },
  }))
  await page.route(apiRoute('/auth/forgot-password'), async route => {
    forgotPasswordPayload = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    await route.fulfill({ json: { message: '如果该邮箱已注册，重置链接已发送' } })
  })

  await page.goto('/forgot-password')
  await expect.poll(() => page.evaluate(() => (
    window as unknown as { turnstileAction?: string }
  ).turnstileAction)).toBe('forgot_password')
  await page.getByLabel('邮箱地址').fill('reset-ui@test.local')
  await expect(page.getByRole('button', { name: '发送重置链接' })).toBeEnabled()
  await page.getByRole('button', { name: '发送重置链接' }).click()

  await expect(page.getByRole('heading', { name: '请查收邮件' })).toBeVisible()
  expect(forgotPasswordPayload).toEqual({
    email: 'reset-ui@test.local',
    humanVerification: { provider: 'turnstile', payload: proof },
  })
  const stored = await page.evaluate(() => localStorage.getItem('monexus-auth') ?? '')
  expect(stored).not.toContain(proof)
})

test('keeps registration disabled distinct from a temporary unavailable state', async ({ page }) => {
  let status = {
    registrationEnabled: false,
    registrationAvailable: false,
    challenge: null,
  }

  await mockRegistry(page)
  await page.route(apiRoute('/auth/registration-status'), route => route.fulfill({ json: status }))

  await page.goto('/login')
  await expect(page.getByText('当前暂停接受新用户注册')).toBeVisible()
  await expect(page.getByRole('tab', { name: '注册' })).toHaveCount(0)

  status = {
    registrationEnabled: true,
    registrationAvailable: false,
    challenge: null,
  }
  await page.reload()
  await expect(page.getByText('注册服务暂不可用，请稍后重试')).toBeVisible()
  await expect(page.getByText('当前暂停接受新用户注册')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: '注册' })).toHaveCount(0)
})

test('strips a fragment token and claims it once through the authenticated POST', async ({ page }) => {
  const verificationToken = 'fragment-token-must-not-persist'
  let verifyRequests = 0

  await page.addInitScript(({ authenticatedProfile, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: authenticatedProfile,
        accessToken,
        isLoggedIn: true,
      },
      version: 0,
    }))
  }, { authenticatedProfile: profile, accessToken: userAccessToken })
  await mockRegistry(page)
  await page.route(apiRoute('/auth/verify-email'), async route => {
    verifyRequests += 1
    expect(route.request().method()).toBe('POST')
    expect(JSON.parse(route.request().postData() ?? '{}')).toEqual({ token: verificationToken })
    await route.fulfill({ json: { ok: true } })
  })
  await page.route(apiRoute('/auth/me'), route => route.fulfill({
    json: { ...profile, emailVerified: '2026-08-01T00:00:00.000Z' },
  }))
  await page.route(apiRoute('/faka-bridge/newyear-2027/traffic-reset'), route => route.fulfill({
    json: {
      enabled: false,
      eligible: false,
      campaignCode: 'newyear_2027_web_reset_v1',
      state: 'disabled',
      grant: null,
      account: null,
      subscription: null,
      latestOperation: null,
    },
  }))

  await page.goto(`/verify-email#token=${verificationToken}`)
  await expect(page.getByText('邮箱已验证')).toBeVisible()
  await expect(page).not.toHaveURL(new RegExp(verificationToken))
  expect(verifyRequests).toBe(1)

  const stored = await page.evaluate(() => localStorage.getItem('monexus-auth') ?? '')
  expect(stored).not.toContain(verificationToken)
})

test('does not claim a fragment token without an authenticated session', async ({ page }) => {
  let verifyRequests = 0

  await mockRegistry(page)
  await page.route(apiRoute('/auth/verify-email'), route => {
    verifyRequests += 1
    return route.fulfill({ json: { ok: true } })
  })

  await page.goto('/verify-email#token=anonymous-token-must-not-be-claimed')
  await expect(page.getByRole('heading', { name: '请先登录' })).toBeVisible()
  await expect(page).not.toHaveURL(/anonymous-token-must-not-be-claimed/)
  expect(verifyRequests).toBe(0)
})

test('admin abuse panel renders masked records and requires a ticketed confirmation before voiding a reward', async ({ page }) => {
  let voidRequest: Record<string, unknown> | null = null

  await page.setViewportSize({ width: 375, height: 800 })

  await page.addInitScript(({ authenticatedProfile, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: authenticatedProfile,
        accessToken,
        isLoggedIn: true,
      },
      version: 0,
    }))
  }, { authenticatedProfile: adminProfile, accessToken: adminAccessToken })
  await mockRegistry(page)
  await page.route(apiRoute('/auth/me'), route => route.fulfill({ json: adminProfile }))
  // Sensitive operations need an explicit, current capability; a legacy 404
  // intentionally cannot expose this panel or its write actions.
  await page.route(apiRoute('/admin/capabilities'), route => route.fulfill({
    json: currentAdminCapabilities(['users.read', 'settings.manage']),
  }))
  // Keep the browser fixture independent of a real refresh cookie. The
  // production API itself has separate MFA coverage; this test asserts the
  // panel's masked rendering and confirmation contract.
  await page.route(apiRoute('/auth/refresh'), route => route.fulfill({
    json: { accessToken: adminAccessToken },
  }))
  // Layout polls notification & support unread after login; keep unsigned fixture token local.
  await page.route(apiRoute('/notifications/unread-count'), route => route.fulfill({ json: { count: 0 } }))
  await page.route(apiRoute('/support/unread-summary'), route => route.fulfill({
    json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
  }))
  await page.route(apiRoute('/announcements'), route => route.fulfill({ json: [] }))
  await page.route(apiRoute('/admin/stats'), route => route.fulfill({ json: { users: 0, orders: 0, totalPoints: 0 } }))
  await page.route(apiRoute('/admin/abuse/overview'), route => route.fulfill({
    json: {
      window: '24h',
      since: '2026-08-01T00:00:00.000Z',
      registrations: { attempts: 3, accepted: 2, rejected: 1 },
      challengeFailures: 1,
      verificationEmail: { sent: 1, throttled: 0 },
      unverifiedUsers: 1,
      referrals: { pendingVerification: 1, qualified: 0, quotaExhausted: 0, voided: 0 },
      rewards: { pendingVerification: 1, held: 1, granted: 0, voided: 0 },
    },
  }))
  await page.route(apiRoute('/admin/abuse/referrals'), route => route.fulfill({
    json: {
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{
        id: 8,
        status: 'pending_verification',
        qualifiedAt: null,
        voidedAt: null,
        qualificationDay: null,
        createdAt: '2026-08-01T00:00:00.000Z',
        inviter: { id: 4, email: 'i***@example.test', referralSuspended: false },
        invitee: { id: 7, email: 'n***@example.test', emailVerified: null },
        reward: {
          id: 9,
          amount: 15,
          state: 'pending_verification',
          availableAt: null,
          grantedAt: null,
          voidedAt: null,
          voidReason: null,
        },
      }],
    },
  }))
  await page.route(apiRoute('/admin/abuse/rewards'), route => route.fulfill({
    json: {
      total: 1,
      page: 1,
      pageSize: 20,
      items: [{
        id: 9,
        kind: 'referral',
        amount: 15,
        state: 'held',
        availableAt: '2026-08-08T00:00:00.000Z',
        grantedAt: null,
        voidedAt: null,
        voidReason: null,
        createdAt: '2026-08-01T00:00:00.000Z',
        recipient: { id: 4, email: 'i***@example.test' },
        inviteRelation: {
          id: 8,
          status: 'pending_verification',
          inviter: { id: 4, email: 'i***@example.test', referralSuspended: false },
          invitee: { id: 7, email: 'n***@example.test' },
        },
      }],
    },
  }))
  await page.route(apiRoute('/admin/abuse/rewards/9/void'), async route => {
    voidRequest = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    await route.fulfill({ json: { id: 9, kind: 'referral', amount: 15, state: 'voided', caseRef: 'RAP-123' } })
  })

  await page.goto('/admin')
  await selectAdminTab(page, 'abuse')

  await expect(page.getByRole('heading', { name: '注册与激励风控' })).toBeVisible()
  const rewardSection = page.locator('section[aria-label="奖励记录"]')
  const rewardRow = rewardSection.locator('tbody tr', { hasText: 'i***@example.test' })
  await expect(rewardRow).toBeVisible()
  await expect(rewardRow.getByText('待发放（冷静期）')).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.getByRole('button', { name: '作废奖励' }).click()
  const dialog = page.getByTestId('admin-abuse-confirm-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: '确认执行' })).toBeDisabled()
  await dialog.getByLabel('工单编号').fill('rap-123')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认执行' }).click()

  await expect.poll(() => voidRequest).toEqual({ caseRef: 'RAP-123' })
  await expect(page.getByText('已作废未发放奖励')).toBeVisible()
})
