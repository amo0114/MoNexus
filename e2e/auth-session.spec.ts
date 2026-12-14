import crypto from 'node:crypto'
import { expect, request as playwrightRequest, test, type BrowserContext, type Page } from '@playwright/test'
import { loginAs, SEED_ACCOUNTS } from './helpers'

const staleTokenSignature = 'intentionally-invalid-test-signature'

async function makeAccessTokenStaleOnce(page: Page) {
  await page.evaluate((signature) => {
    const raw = window.localStorage.getItem('monexus-auth')
    if (!raw) throw new Error('Expected persisted auth state before staling accessToken')
    const persisted = JSON.parse(raw)
    const originalToken = persisted.state.accessToken
    const [header, encodedPayload] = originalToken.split('.')
    const payload = JSON.parse(atob(encodedPayload.replace(/-/g, '+').replace(/_/g, '/')))
    const stalePayload = btoa(JSON.stringify({ ...payload, exp: 1 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    persisted.state.accessToken = `${header}.${stalePayload}.${signature}`
    window.localStorage.setItem('monexus-auth', JSON.stringify(persisted))
  }, staleTokenSignature)
}

async function hashRefreshCookie(context: BrowserContext): Promise<string | null> {
  const cookies = await context.cookies()
  const rt = cookies.find((c) => c.name === 'refreshToken' || c.name === '__Host-refreshToken')
  if (!rt?.value) return null
  return crypto.createHash('sha256').update(`${rt.name}=${rt.value}`).digest('hex')
}

async function makeAccessTokenStaleOnNextLoad(page: Page) {
  await page.addInitScript((signature) => {
    const raw = window.localStorage.getItem('monexus-auth')
    if (!raw) return
    const persisted = JSON.parse(raw)
    const originalToken = persisted.state.accessToken
    const [header, encodedPayload] = originalToken.split('.')
    const payload = JSON.parse(atob(encodedPayload.replace(/-/g, '+').replace(/_/g, '/')))
    // Retain identity for the client guard while forcing a real server 401.
    const stalePayload = btoa(JSON.stringify({ ...payload, exp: 1 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    persisted.state.accessToken = `${header}.${stalePayload}.${signature}`
    window.localStorage.setItem('monexus-auth', JSON.stringify(persisted))
  }, staleTokenSignature)
}

async function expectSessionRecovered(page: Page) {
  await expect
    .poll(() => page.evaluate((expectedStaleSignature) => {
      const raw = window.localStorage.getItem('monexus-auth')
      if (!raw) return false
      const persisted = JSON.parse(raw)
      return persisted.state?.isLoggedIn === true
        && typeof persisted.state?.accessToken === 'string'
        && !persisted.state.accessToken.endsWith(`.${expectedStaleSignature}`)
    }, staleTokenSignature))
    .toBe(true)
  await expect(page).not.toHaveURL(/\/login$/)
}

test.describe('auth session recovery', () => {
  test('parallel 401s in one page consume the refresh cookie once', async ({ page }) => {
    await loginAs(page, SEED_ACCOUNTS.user)
    await makeAccessTokenStaleOnNextLoad(page)

    let refreshRequests = 0
    await page.route('**/api/auth/refresh', async (route) => {
      refreshRequests += 1
      // Let all protected page-load requests reach their 401 handlers before
      // the refresh returns. This reproduces a normal slow-network expiry.
      await new Promise(resolve => setTimeout(resolve, 150))
      await route.continue()
    })

    await page.reload()
    await expectSessionRecovered(page)
    expect(refreshRequests).toBe(1)
  })

  test('two tabs share one refresh rotation', async ({ browser }) => {
    const baseURL = test.info().project.use.baseURL
    if (typeof baseURL !== 'string') throw new Error('Playwright baseURL is required for cross-tab auth recovery')
    const context = await browser.newContext({ baseURL })
    const firstTab = await context.newPage()
    const secondTab = await context.newPage()

    try {
      await loginAs(firstTab, SEED_ACCOUNTS.user)
      await secondTab.goto('/')
      await expect(secondTab.getByPlaceholder('搜账号、卡密、教程...')).toBeVisible()

      await Promise.all([
        makeAccessTokenStaleOnNextLoad(firstTab),
        makeAccessTokenStaleOnNextLoad(secondTab),
      ])

      let refreshRequests = 0
      await context.route('**/api/auth/refresh', async (route) => {
        refreshRequests += 1
        await new Promise(resolve => setTimeout(resolve, 150))
        await route.continue()
      })

      await Promise.all([firstTab.reload(), secondTab.reload()])
      await Promise.all([expectSessionRecovered(firstTab), expectSessionRecovered(secondTab)])
      expect(refreshRequests).toBe(1)
    } finally {
      await context.close()
    }
  })

  test('a transient refresh failure keeps the local session for retry', async ({ page }) => {
    await loginAs(page, SEED_ACCOUNTS.user)
    await makeAccessTokenStaleOnNextLoad(page)

    let refreshRequests = 0
    await page.route('**/api/auth/refresh', async (route) => {
      refreshRequests += 1
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'TEMPORARY_UNAVAILABLE', message: 'temporary outage' } }),
      })
    })

    await page.reload()
    await expect.poll(() => refreshRequests).toBeGreaterThan(0)
    await expect
      .poll(() => page.evaluate(() => {
        const raw = window.localStorage.getItem('monexus-auth')
        return raw ? JSON.parse(raw).state?.isLoggedIn : false
      }))
      .toBe(true)
    await expect(page).not.toHaveURL(/\/login$/)
  })

  test('dropped refresh response on device A blocks blind cookie replay and preserves device B session', async ({ browser }) => {
    const baseURL = test.info().project.use.baseURL
    if (typeof baseURL !== 'string') throw new Error('Playwright baseURL is required for multi-device auth recovery')

    const deviceAContext = await browser.newContext({ baseURL })
    const deviceBContext = await browser.newContext({ baseURL })
    const deviceA = await deviceAContext.newPage()
    const deviceB = await deviceBContext.newPage()

    try {
      await loginAs(deviceA, SEED_ACCOUNTS.user)
      await loginAs(deviceB, SEED_ACCOUNTS.user)

      const cookieHashBeforeFault = await hashRefreshCookie(deviceAContext)
      expect(cookieHashBeforeFault).not.toBeNull()

      await makeAccessTokenStaleOnce(deviceA)

      let deviceARefreshCalls = 0
      let serverProcessedDeviceARefresh = false
      await deviceA.route('**/api/auth/refresh', async (route) => {
        deviceARefreshCalls += 1
        // Forward the refresh request via an ISOLATED APIRequestContext so the
        // real backend rotates R0 -> R1 and commits, while Device A's own
        // BrowserContext cookie jar NEVER receives Set-Cookie (preserving R0).
        const cookies = await deviceAContext.cookies()
        const rtCookie = cookies.find((c) => c.name === 'refreshToken' || c.name === '__Host-refreshToken')
        const isolatedApi = await playwrightRequest.newContext({ baseURL })
        try {
          const serverResponse = await isolatedApi.post('/api/auth/refresh', {
            headers: {
              'content-type': 'application/json',
              ...(rtCookie ? { cookie: `${rtCookie.name}=${rtCookie.value}` } : {}),
            },
            data: route.request().postData() ?? '{}',
          })
          if (serverResponse.status() === 200) {
            serverProcessedDeviceARefresh = true
          }
        } finally {
          await isolatedApi.dispose()
        }
        await route.abort('failed')
      })

      await deviceA.reload()
      await expect.poll(() => serverProcessedDeviceARefresh).toBe(true)
      expect(deviceARefreshCalls).toBe(1)

      // Prove the true fault precondition: backend committed R0 -> R1 while
      // Device A's browser still holds the exact pre-fault cookie R0.
      const cookieHashAfterFault = await hashRefreshCookie(deviceAContext)
      expect(cookieHashAfterFault).toBe(cookieHashBeforeFault)

      // Reloading Device A and waking the page must NOT resend old cookie R0
      // (which would trigger D4 refresh_replay and wipe Device B).
      await deviceA.reload()
      await deviceA.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'))
        window.dispatchEvent(new Event('pageshow'))
      })
      const banner = deviceA.getByTestId('auth-refresh-uncertain-banner')
      await expect(banner).toBeVisible()
      expect(deviceARefreshCalls).toBe(1)

      // Keep monitoring Device A's refresh count all the way through Device B's real refresh.
      await makeAccessTokenStaleOnce(deviceB)
      await deviceB.reload()
      await expectSessionRecovered(deviceB)
      expect(deviceARefreshCalls).toBe(1)

      // Device A recovers cleanly by clicking the actual re-login button in the banner.
      await deviceA.unroute('**/api/auth/refresh')
      await banner.getByRole('button', { name: '重新登录' }).click()
      await expect(deviceA).toHaveURL(/\/login$/)
      await deviceA.getByPlaceholder('邮箱地址').fill(SEED_ACCOUNTS.user.email)
      await deviceA.getByPlaceholder('密码').fill(SEED_ACCOUNTS.user.password)
      const reloginResp = deviceA.waitForResponse((response) =>
        response.url().includes('/api/auth/login') && response.request().method() === 'POST',
      )
      await deviceA.getByRole('button', { name: '登录' }).click()
      expect((await reloginResp).status()).toBe(200)
      await expect(deviceA).toHaveURL(/\/$/, { timeout: 10_000 })
      await expect(banner).toBeHidden()

      // Confirm old uncertain guard is cleared and Device A's new session refreshes normally.
      const pendingAfterRelogin = await deviceA.evaluate(() =>
        window.localStorage.getItem('monexus-auth-pending-refresh-v1'),
      )
      expect(pendingAfterRelogin).toBeNull()
      const cookieHashAfterRelogin = await hashRefreshCookie(deviceAContext)
      expect(cookieHashAfterRelogin).not.toBeNull()
      expect(cookieHashAfterRelogin).not.toBe(cookieHashBeforeFault)

      await makeAccessTokenStaleOnce(deviceA)
      await deviceA.reload()
      await expectSessionRecovered(deviceA)
    } finally {
      await Promise.all([deviceAContext.close(), deviceBContext.close()])
    }
  })
})
