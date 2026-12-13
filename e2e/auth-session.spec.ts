import { expect, test, type Page } from '@playwright/test'
import { loginAs, SEED_ACCOUNTS } from './helpers'

const staleTokenSignature = 'intentionally-invalid-test-signature'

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

      await makeAccessTokenStaleOnNextLoad(deviceA)

      let deviceARefreshCalls = 0
      let serverProcessedDeviceARefresh = false
      await deviceA.route('**/api/auth/refresh', async (route) => {
        deviceARefreshCalls += 1
        // Forward the real refresh request to the backend so the server rotates
        // R0 -> R1 and commits, then abort the browser response so Device A
        // never receives Set-Cookie or the new accessToken.
        const serverResponse = await route.fetch()
        if (serverResponse.status() === 200) {
          serverProcessedDeviceARefresh = true
        }
        await route.abort('failed')
      })

      await deviceA.reload()
      await expect.poll(() => serverProcessedDeviceARefresh).toBe(true)
      expect(deviceARefreshCalls).toBe(1)

      // Reloading Device A and waking the page must NOT resend the old cookie R0
      // (which would trigger D4 refresh_replay and wipe Device B).
      await deviceA.reload()
      await deviceA.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'))
        window.dispatchEvent(new Event('pageshow'))
      })
      await expect(deviceA.getByTestId('auth-refresh-uncertain-banner')).toBeVisible()
      expect(deviceARefreshCalls).toBe(1)

      // Device B's session must still be completely unaffected and able to refresh!
      await makeAccessTokenStaleOnNextLoad(deviceB)
      await deviceB.reload()
      await expectSessionRecovered(deviceB)

      // Device A recovers cleanly by explicitly re-logging in.
      await deviceA.unroute('**/api/auth/refresh')
      await loginAs(deviceA, SEED_ACCOUNTS.user)
      await expect(deviceA.getByTestId('auth-refresh-uncertain-banner')).toBeHidden()
    } finally {
      await Promise.all([deviceAContext.close(), deviceBContext.close()])
    }
  })
})
