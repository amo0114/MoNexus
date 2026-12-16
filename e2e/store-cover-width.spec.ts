import { expect, test } from '@playwright/test'

const PRODUCT = {
  id: 6631, name: '手机封面样本', description: '用于核对卡片和详情封面策略',
  type: '网络节点', price: 100, stock: 3, sales: 0, stockMode: 'unlimited',
  ratingAvg: 0, ratingCount: 0, status: 'active', visibility: 'public',
  availability: { status: 'available' }, offers: [], merchant: null,
}
const fixture = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="384"><rect width="100%" height="100%" fill="#5b6faa"/></svg>'

for (const { width, broken, variant, detail } of [
  { width: 390, broken: false, variant: 'preview', detail: true },
  { width: 390, broken: true, variant: 'original', detail: false },
  { width: 767, broken: false, variant: 'preview', detail: false },
  { width: 768, broken: false, variant: 'layout', detail: false },
  { width: 820, broken: false, variant: 'original', detail: false },
  { width: 1280, broken: false, variant: 'original', detail: false },
]) {
  test('cover at ' + width + 'px ' + (broken ? 'with unavailable preview' : 'with both sources'), async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin
    const original = origin + '/__cover-fixture/original.svg'
    const preview = origin + '/__cover-fixture/preview.svg'
    const requests: string[] = []
    await page.setViewportSize({ width, height: 844 })
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/__cover-fixture/')) {
        const source = url.pathname.includes('/preview.') ? 'preview' : 'original'
        requests.push(source)
        return route.fulfill(source === 'preview' && broken ? { status: 404 } : { contentType: 'image/svg+xml', body: fixture })
      }
      if (url.pathname === '/api/products') return route.fulfill({ json: {
        items: [{ ...PRODUCT, imageUrl: original, images: [original], mobileCoverPreviewUrl: preview }],
        total: 1, page: 1, pageSize: 60, hasMore: false, nextCursor: null,
      } })
      if (url.pathname === '/api/products/' + PRODUCT.id)
        return route.fulfill({ json: { ...PRODUCT, imageUrl: original, images: [original] } })
      if (url.pathname === '/api/announcements') return route.fulfill({ json: [] })
      if (url.pathname === '/api/config/registry') return route.fulfill({ json: {
        productTypes: [], productCategories: [], capabilities: {}, orderStatuses: [], memberTiers: [],
      } })
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'fixture' } } })
      return route.continue()
    })
    await page.goto('/')
    const image = page.getByTestId('store-product-image-' + PRODUCT.id)
    await expect(image).toBeVisible()
    // A non-overlay scrollbar and viewport quantization can change effective
    // CSS width in a headless engine. At the edge assert against the visible
    // navigation layout. 767/820/1280 separately assert both fixed behaviors.
    const bottomNavigation = page.getByRole('tablist', { name: '主导航' })
    const expectedSource = variant !== 'layout' ? variant : await bottomNavigation.isVisible() ? 'preview' : 'original'
    await expect.poll(async () => image.evaluate((el: HTMLImageElement) => el.naturalWidth > 0 && el.currentSrc))
      .toBe(expectedSource === 'preview' ? preview : original)
    expect(requests).toEqual(broken ? ['preview', 'original'] : [expectedSource])

    if (detail) {
      await page.goto('/product/' + PRODUCT.id)
      await expect(page.getByRole('heading', { name: PRODUCT.name })).toBeVisible()
      const detailImage = page.locator('img[src="' + original + '"]').first()
      await expect.poll(async () => detailImage.evaluate((el: HTMLImageElement) => el.naturalWidth > 0 && el.currentSrc)).toBe(original)
    }
  })
}
