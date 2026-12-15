import { expect, test, type BrowserContext } from '@playwright/test'
import { API_BASE, loginAs, loginAsApi, SEED_ACCOUNTS } from './helpers'

const endpoint = '/api/me/browsing-history'
const useRealQueue = process.env.E2E_HISTORY_REAL_QUEUE === 'true'

// The ordinary release suite has the feature flag off and no durable dedicated
// Redis. Keep the browser journey covered there with a narrow history fixture;
// local opt-in uses production API, Redis consumer and PostgreSQL end to end.
type FixtureState = { viewed: Set<number>; generation: number }

async function wireHistoryFixture(context: BrowserContext, state: FixtureState, product: { id: number; name: string }) {
  await context.route('**/api/config/registry', async route => {
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, capabilities: { ...body.capabilities, browsingHistory: true } } })
  })
  return context.route('**' + endpoint + '**', async route => {
    const request = route.request()
    const issue = () => ({
      context: `e2e-test-context-gen-${state.generation}`,
      generation: String(state.generation),
    })
    if (new URL(request.url()).pathname.endsWith('/context')) {
      await route.fulfill({ json: { ...issue(), writesEnabled: true } })
    } else if (request.method() === 'POST') {
      const payload = request.postDataJSON()
      if (payload.context !== issue().context) {
        await route.fulfill({ status: 409, json: { error: { code: 'HISTORY_CONTEXT_CHANGED', message: '浏览记录已更新，请刷新后重试' } } })
        return
      }
      state.viewed.add(payload.productId)
      await route.fulfill({ status: 202 })
    } else if (request.method() === 'DELETE') {
      const { productId, context: suppliedContext } = request.postDataJSON()
      if (suppliedContext !== issue().context) {
        await route.fulfill({ status: 409, json: { error: { code: 'HISTORY_CONTEXT_CHANGED', message: '浏览记录已更新，请刷新后重试' } } })
        return
      }
      if (productId === undefined) state.viewed.clear()
      else state.viewed.delete(productId)
      state.generation += 1
      await route.fulfill({ json: issue() })
    } else {
      const items = state.viewed.has(product.id) ? [{
        product: { ...product, price: 100, hasPriceRange: false, imageUrl: null, availability: { status: 'available' } },
        lastViewedAt: new Date().toISOString(),
      }] : []
      await route.fulfill({ json: { ...issue(), items, nextCursor: null } })
    }
  })
}

test('手机实际浏览商品，另一设备从我的找回同账号记录', async ({ page, browser, request, baseURL, browserName }) => {
  test.setTimeout(80_000)
  const handset = await browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, isMobile: browserName !== 'firefox', hasTouch: true, deviceScaleFactor: 2,
  })
  const mobile = await handset.newPage()
  try {
    let account: { email: string; password: string } = SEED_ACCOUNTS.user
    let authHeaders: Record<string, string>
    if (useRealQueue) {
      // Prefer a fresh isolated account in real-queue runs so shared seed activity cannot interfere.
      const email = `e2e-history+${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.local`
      const password = 'TestPass123!'
      const registered = await request.post(API_BASE + '/api/auth/register', { data: { email, password } })
      if (registered.status() === 201) {
        const regBody = await registered.json() as { accessToken: string }
        account = { email, password }
        authHeaders = { Authorization: 'Bearer ' + regBody.accessToken }
      } else {
        const login = await loginAsApi(request, SEED_ACCOUNTS.user)
        authHeaders = { Authorization: 'Bearer ' + login.accessToken }
      }
    } else {
      const login = await loginAsApi(request, SEED_ACCOUNTS.user)
      authHeaders = { Authorization: 'Bearer ' + login.accessToken }
    }
    const catalog = await request.get(API_BASE + '/api/products?pageSize=8', { headers: authHeaders })
    expect(catalog.ok()).toBeTruthy()
    const product = (await catalog.json()).items[0] as { id: number; name: string }
    expect(product?.id).toBeGreaterThan(0)
    if (useRealQueue) {
      // Unconditionally clear once with the current context so generation advances,
      // invalidating hidden/paginated rows or stale in-flight events before recording.
      const before = await request.get(API_BASE + endpoint, { headers: authHeaders })
      expect(before.ok()).toBeTruthy()
      const beforeBody = await before.json() as { context: string; generation: string }
      const cleared = await request.delete(API_BASE + endpoint, {
        headers: authHeaders,
        data: { context: beforeBody.context },
      })
      expect(cleared.ok()).toBeTruthy()
      const clearedBody = await cleared.json() as { generation: string }
      expect(BigInt(clearedBody.generation)).toBeGreaterThan(BigInt(beforeBody.generation))
      const verifiedEmpty = await request.get(API_BASE + endpoint, { headers: authHeaders })
      expect(verifiedEmpty.ok()).toBeTruthy()
      const emptyBody = await verifiedEmpty.json() as { items: unknown[]; nextCursor: string | null }
      expect(emptyBody.items).toEqual([])
      expect(emptyBody.nextCursor).toBeNull()
    } else {
      const state: FixtureState = { viewed: new Set<number>(), generation: 0 }
      await Promise.all([wireHistoryFixture(handset, state, product), wireHistoryFixture(page.context(), state, product)])
    }
    await loginAs(mobile, account)
    // Warm a known generation through the mobile entry; do not assume a cold
    // deep-link always has a context before the detail commits.
    await mobile.goto('/profile')
    await expect(mobile.getByTestId('profile-browsing-history-entry')).toBeVisible()
    const dispatched = mobile.waitForResponse(response => {
      const req = response.request()
      return new URL(response.url()).pathname === endpoint && req.method() === 'POST' &&
        req.postDataJSON()?.productId === product.id
    })
    // Client navigation keeps the current login session context, like tapping
    // a catalog card; a full reload would intentionally discard that memory.
    await mobile.evaluate(() => {
      const match = Array.from(document.querySelectorAll('a')).find(link => link.getAttribute('href') === '/')
      if (!(match instanceof HTMLAnchorElement)) throw new Error('商城导航缺失')
      match.click()
    })
    const productLink = mobile.locator('a[href="/product/' + product.id + '"]').first()
    await expect(productLink).toBeVisible()
    await productLink.click()
    expect((await dispatched).status()).toBe(202)
    if (useRealQueue) {
      // Wait for the asynchronous Redis Streams consumer to commit to PostgreSQL before loading desktop.
      await expect.poll(async () => {
        const res = await request.get(API_BASE + endpoint, { headers: authHeaders })
        if (!res.ok()) return false
        const body = await res.json() as { items: Array<{ product: { id: number } }> }
        return body.items.some(item => item.product.id === product.id)
      }, { timeout: 15_000, intervals: [250, 500, 1000] }).toBe(true)
    }
    await loginAs(page, account)
    await page.goto('/profile')
    await page.getByTestId('profile-browsing-history-entry').click()
    await expect(page.getByRole('heading', { name: '最近浏览', exact: true })).toBeVisible()
    await expect(page.getByTestId('browsing-history').locator('a[href="/product/' + product.id + '"]')).toContainText(product.name)
    await page.getByRole('button', { name: '清空记录' }).click()
    await page.getByRole('button', { name: '确认清空' }).click()
    await expect(page.getByText('还没有浏览记录')).toBeVisible()
    // Re-read from the other device to verify server-side deletion rather than only desktop optimistic state.
    await mobile.goto('/profile/browsing-history')
    await expect(mobile.getByText('还没有浏览记录')).toBeVisible()
    await expect(mobile.getByTestId('browsing-history').locator('a[href="/product/' + product.id + '"]')).toHaveCount(0)
  } finally { await handset.close() }
})
