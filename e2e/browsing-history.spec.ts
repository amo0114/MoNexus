import { expect, test, type BrowserContext } from '@playwright/test'
import { API_BASE, loginAs, loginAsApi, SEED_ACCOUNTS } from './helpers'

const endpoint = '/api/me/browsing-history'
const useRealQueue = process.env.E2E_HISTORY_REAL_QUEUE === 'true'

// The ordinary release suite has the feature flag off and no durable dedicated
// Redis. Keep the browser journey covered there with a narrow history fixture;
// local opt-in uses production API, Redis consumer and PostgreSQL end to end.
async function wireHistoryFixture(context: BrowserContext, viewed: Set<number>, product: { id: number; name: string }) {
  await context.route('**/api/config/registry', async route => {
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, capabilities: { ...body.capabilities, browsingHistory: true } } })
  })
  return context.route('**' + endpoint + '**', async route => {
    const request = route.request()
    const issue = { context: 'e2e-test-context-not-a-production-token', generation: '0' }
    if (new URL(request.url()).pathname.endsWith('/context')) {
      await route.fulfill({ json: { ...issue, writesEnabled: true } })
    } else if (request.method() === 'POST') {
      viewed.add(request.postDataJSON().productId)
      await route.fulfill({ status: 202 })
    } else if (request.method() === 'DELETE') {
      const { productId } = request.postDataJSON()
      if (productId === undefined) viewed.clear()
      else viewed.delete(productId)
      await route.fulfill({ json: { ...issue, generation: '1' } })
    } else {
      const items = viewed.has(product.id) ? [{
        product: { ...product, price: 100, hasPriceRange: false, imageUrl: null, availability: { status: 'available' } },
        lastViewedAt: new Date().toISOString(),
      }] : []
      await route.fulfill({ json: { ...issue, items, nextCursor: null } })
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
    const login = await loginAsApi(request, SEED_ACCOUNTS.user)
    const catalog = await request.get(API_BASE + '/api/products?pageSize=8', { headers: { Authorization: 'Bearer ' + login.accessToken } })
    expect(catalog.ok()).toBeTruthy()
    const product = (await catalog.json()).items[0] as { id: number; name: string }
    expect(product?.id).toBeGreaterThan(0)
    if (!useRealQueue) {
      const viewed = new Set<number>()
      await Promise.all([wireHistoryFixture(handset, viewed, product), wireHistoryFixture(page.context(), viewed, product)])
    }
    await loginAs(mobile, SEED_ACCOUNTS.user)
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
    await loginAs(page, SEED_ACCOUNTS.user)
    await page.goto('/profile')
    await page.getByTestId('profile-browsing-history-entry').click()
    await expect(page.getByRole('heading', { name: '最近浏览', exact: true })).toBeVisible()
    await expect(page.getByTestId('browsing-history').locator('a[href="/product/' + product.id + '"]')).toContainText(product.name)
    await page.getByRole('button', { name: '清空记录' }).click()
    await page.getByRole('button', { name: '确认清空' }).click()
    await expect(page.getByText('还没有浏览记录')).toBeVisible()
  } finally { await handset.close() }
})
