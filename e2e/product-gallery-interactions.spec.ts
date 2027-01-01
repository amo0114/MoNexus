import { expect, test, type Page, type Route } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { createMockAccessToken } from './auth-fixtures'

const profile = {
  id: 4242,
  email: 'gallery-ui@test.local',
  nickname: '画廊测试用户',
  role: 'user',
  status: '正常',
  points: 9_999,
  emailVerified: '2026-08-01T00:00:00.000Z',
  merchant: null,
}

const images = [
  'https://gallery.test/one.svg',
  'https://gallery.test/two.svg',
  'https://gallery.test/three.svg',
]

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

const product = {
  id: 4242,
  name: '完整展示的多图商品',
  description: '用于验证商品图集的完整显示与左右切换。',
  type: '网络节点',
  icon: 'image',
  imageUrl: images[0],
  images,
  price: 100,
  stock: 10,
  stockMode: 'unlimited',
  sales: 0,
  ratingAvg: 0,
  ratingCount: 0,
  merchant: { id: 1, name: '图集商家' },
  offers: [],
}

function apiPath(path: string) {
  return `/api${path}`
}

async function openGallery(
  page: Page,
  withVideo = false,
  options?: {
    productOverrides?: Record<string, unknown>
    profileOverrides?: Record<string, unknown>
  },
) {
  const effectiveProfile = { ...profile, ...options?.profileOverrides }
  await page.addInitScript(({ authenticatedProfile, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: authenticatedProfile,
        accessToken,
        isLoggedIn: true,
      },
      version: 0,
    }))
  }, { authenticatedProfile: effectiveProfile, accessToken: createMockAccessToken(effectiveProfile) })

  await page.route(url => url.pathname.startsWith('/api/'), async (route: Route) => {
    const path = new URL(route.request().url()).pathname
    if (path === apiPath('/auth/me')) {
      await route.fulfill({ json: effectiveProfile })
    } else if (path === apiPath('/config/registry')) {
      await route.fulfill({ json: registry })
    } else if (path === apiPath('/product-templates')) {
      await route.fulfill({ json: { registryVersion: 1, templates: [] } })
    } else if (path === apiPath('/legal/documents')) {
      await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '页面不存在' } } })
    } else if (path === apiPath('/traffic/events')) {
      // Production-build QA can enable telemetry; this page never sends it off-fixture.
      await route.fulfill({ status: 204 })
    } else if (path === apiPath('/announcements')) {
      await route.fulfill({ json: [] })
    } else if (path === apiPath('/notifications/unread-count')) {
      // Layout polls after login; do not send the fixture token to the real API.
      await route.fulfill({ json: { count: 0 } })
    } else if (path === apiPath('/notifications')) {
      await route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
    } else if (path === apiPath('/notifications/stream')) {
      // Keep the unsigned UI-only token away from the real auth middleware;
      // 404 is the production flag-off contract and selects polling fallback.
      await route.fulfill({
        status: 404,
        json: { error: { code: 'NOT_FOUND', message: '页面不存在' } },
      })
    } else if (path === apiPath('/orders')) {
      // Layout's buyer-attention projection is unrelated to this isolated
      // gallery fixture but still mounts on the authenticated product page.
      await route.fulfill({ json: [] })
    } else if (path === apiPath('/orders/attention-count')) {
      await route.fulfill({ json: { count: 0 } })
    } else if (path === apiPath('/support/unread-summary')) {
      // Layout badge sync queries buyer support unread summary on authenticated pages.
      await route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
    } else if (path === apiPath('/pre-sales/entry')) {
      // Product detail probes shop pre-sales availability when a merchant is attached.
      await route.fulfill({ json: { available: false, reason: 'service_unavailable' } })
    } else if (path === apiPath('/points/tier')) {
      // The navbar avatar hover card shows the member tier on every page.
      await route.fulfill({ json: { tier: 'bronze', label: '普通会员', tone: 'neutral', lifetimeEarnedPoints: 0, bonusBps: 0, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: 'silver', nextTierLabel: '银卡', pointsToNextTier: 1000 } })
    } else if (path === apiPath('/points/checkin/status')) {
      await route.fulfill({ json: { hasCheckedIn: false, streak: 0, totalDays: 0, points: 10 } })
    } else if (path === apiPath('/faka-bridge/newyear-2027/traffic-reset')) {
      // Layout queries the 2027 New Year web-reset benefit on allowed authenticated routes;
      // keep the unsigned UI-only fixture token off the real backend.
      await route.fulfill({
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
      })
    } else if (path === apiPath('/products/4242/video-playback')) {
      await route.fulfill({ json: { videoAssetId: 'gallery-video', playbackUrl: '/gallery-fixture.mp4', posterUrl: images[0], expiresAt: new Date(Date.now() + 180_000).toISOString() } })
    } else if (path === apiPath('/products/4242')) {
      const base = withVideo
        ? { ...product, promoVideo: { assetId: 'gallery-video', durationMs: 1000, width: 320, height: 240, hasAudio: true } }
        : product
      await route.fulfill({ json: { ...base, ...options?.productOverrides } })
    } else if (path === apiPath('/products/4242/reviews')) {
      await route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10 } })
    } else if (path === apiPath('/products/4242/recommendations')) {
      // A real API rejects this unsigned fixture token. That 401 can clear
      // the session and reload the product, resetting the image mid-gesture.
      await route.fulfill({ json: { productId: product.id, items: [] } })
    } else {
      await route.abort('blockedbyclient')
      throw new Error(`Unmocked gallery API request: ${route.request().method()} ${path}`)
    }
  })

  await page.route('https://gallery.test/**', async (route: Route) => {
    const label = new URL(route.request().url()).pathname.split('/').pop()?.replace('.svg', '') ?? 'image'
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="600"><rect width="1600" height="600" fill="#34507A"/><text x="800" y="310" text-anchor="middle" fill="white" font-size="96">${label}</text></svg>`,
    })
  })

  if (withVideo) await page.route('**/gallery-fixture.mp4', route => route.fulfill({
    path: fileURLToPath(new URL('./fixtures/product-video.mp4', import.meta.url)), contentType: 'video/mp4',
  }))
  await page.goto('/product/4242')
  await expect(withVideo ? page.getByLabel('商品展示视频') : page.getByTestId('product-gallery-main')).toBeVisible({ timeout: 10_000 })
}

for (const width of [320, 390, 768, 1280]) {
  test('gallery uses independent accessible fullscreen targets at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await openGallery(page)
    const stage = page.getByTestId('product-gallery-stage')
    const zoom = page.getByRole('button', { name: '全屏查看图片', exact: true })
    await expect(stage.locator('button, [role="button"]')).toHaveCount(0)
    await expect(zoom).toBeVisible()
    const bounds = await zoom.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    await zoom.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toBeVisible()
  })
}

test('product gallery keeps the full image in a stable frame and supports buttons, keys, and desktop drag', async ({ page }) => {
  await openGallery(page)

  const mainImage = page.getByTestId('product-gallery-main')
  const stage = page.getByTestId('product-gallery-stage')
  // Phase 1 redesigned 4:3 gallery with fit contain
  await expect(mainImage).toHaveCSS('object-fit', 'contain')
  await expect(mainImage).toHaveAttribute('src', images[0])
  await expect(page.getByTestId('product-gallery-next')).toBeVisible()
  await expect(page.getByTestId('product-gallery-prev')).toBeVisible()

  await page.getByTestId('product-gallery-next').click()
  await expect(mainImage).toHaveAttribute('src', images[1])

  await stage.focus()
  await page.keyboard.press('ArrowRight')
  await expect(mainImage).toHaveAttribute('src', images[2])

  const box = (await stage.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2)
  await page.mouse.up()
  await expect(mainImage).toHaveAttribute('src', images[0])
})

test('product gallery opens a full-image lightbox (contain) and closes with Esc', async ({ page }) => {
  await openGallery(page)

  await page.getByTestId('product-gallery-stage').click({ position: { x: 40, y: 40 } })
  const lightbox = page.getByTestId('product-image-lightbox')
  await expect(lightbox).toBeVisible()
  const fullImage = page.getByTestId('product-image-lightbox-image')
  await expect(fullImage).toBeVisible()
  await expect(fullImage).toHaveCSS('object-fit', 'contain')
  await expect(fullImage).toHaveAttribute('src', images[0])

  await page.getByTestId('product-image-lightbox-next').click()
  await expect(fullImage).toHaveAttribute('src', images[1])

  await page.keyboard.press('Escape')
  await expect(lightbox).toHaveCount(0)
  // Hero stays in sync with lightbox index
  await expect(page.getByTestId('product-gallery-main')).toHaveAttribute('src', images[1])
})

test.describe('mobile product gallery', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

  test('a horizontal touch swipe advances the image without cropping it', async ({ page }) => {
    await openGallery(page)

    const mainImage = page.getByTestId('product-gallery-main')
    const stage = page.getByTestId('product-gallery-stage')
    await expect(mainImage).toHaveCSS('object-fit', 'contain')

    await stage.scrollIntoViewIfNeeded()
    const box = (await stage.boundingBox())!
    // Exercise Chromium's real touch/pointer pipeline, including hit testing
    // and touch-action, rather than dispatching untrusted DOM pointer events.
    const touch = await page.context().newCDPSession(page)
    try {
      const y = box.y + box.height / 2
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x: box.x + box.width * 0.75, y }],
      })
      for (const fraction of [0.65, 0.5, 0.35, 0.25]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: box.x + box.width * fraction, y }],
        })
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally {
      await touch.detach()
    }

    await expect(mainImage).toHaveAttribute('src', images[1])
  })
})

// Requires a real browser: no user gesture, real MP4 decode, and native-control
// hit area must stay separate from the mobile page's share/back/favorite tools.
test('video starts without a click and leaves native controls accessible across layouts', async ({ page }, testInfo) => {
  let ticketRequests = 0
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/products/4242/video-playback') ticketRequests++
  })
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await openGallery(page, true)
    const video = page.getByLabel('商品展示视频')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
    expect(await video.evaluate((element: HTMLVideoElement) => element.muted)).toBe(true)
    await expect(video).toHaveCSS('object-fit', 'contain')
    const videoBox = (await video.boundingBox())!
    const frameBox = (await page.getByTestId('product-video-player').boundingBox())!
    expect(Math.abs(videoBox.height - frameBox.height)).toBeLessThan(2)
    if (width < 768) {
      const tools = page.locator('.pm-gallery-tools')
      const toolsBox = (await tools.boundingBox())!
      expect(toolsBox.y + toolsBox.height).toBeLessThanOrEqual(videoBox.y + 1)
    }
    await page.screenshot({ path: testInfo.outputPath(`video-${width}.png`), fullPage: false })
    const handle = await video.elementHandle()
    await page.getByRole('button', { name: '查看下一项商品媒体' }).click()
    await expect(video).toHaveCount(0)
    expect(await handle!.evaluate(element => element.getAttribute('src'))).toBeNull()
    await expect(page.getByTestId('product-gallery-main')).toBeVisible()
    const beforeResize = ticketRequests
    await page.setViewportSize({ width: width === 1280 ? 820 : width === 820 ? 390 : 1280, height: 900 })
    // Let the real matchMedia + React layout branch change commit.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByTestId('product-gallery-main')).toBeVisible()
    await expect(page.getByTestId('product-gallery')).toHaveAttribute('data-media-kind', 'image')
    await expect(video).toHaveCount(0)
    expect(ticketRequests).toBe(beforeResize)
  }
})

test.describe('mobile mixed PDP media hierarchy and narrow-screen resilience', () => {
  test('390x844 mixed gallery keeps zero vertical jump, deduplicates favorite, and exposes price/stock/desc above buy bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openGallery(page, true, {
      productOverrides: {
        name: '极速云专线节点高可用订阅版',
        description: '稳定低延迟多地区节点接入，支持全平台客户端自动配置与即时交付。',
        ratingAvg: 4.9,
        ratingCount: 38,
        sales: 256,
        offers: [
          { id: 501, name: '月付标准版', price: 120, originalPrice: 150, status: 'active', stockMode: 'limited', stock: 18 },
          { id: 502, name: '季付尊享版', price: 320, originalPrice: 450, status: 'active', stockMode: 'limited', stock: 9 },
        ],
      },
    })

    const video = page.getByLabel('商品展示视频')
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0)
    await expect(page.getByTestId('product-video-blur-bg')).toHaveCount(0)
    await expect(page.getByTestId('product-video-player')).toHaveCSS('border-radius', '0px')

    // Top tools stay strictly above video and have no duplicate favorite heart
    const tools = page.locator('.pm-gallery-tools')
    const toolsBox = (await tools.boundingBox())!
    const videoBox = (await video.boundingBox())!
    expect(toolsBox.y + toolsBox.height).toBeLessThanOrEqual(videoBox.y + 1)
    expect(toolsBox.height).toBeLessThanOrEqual(49)
    await expect(tools.getByRole('button', { name: /收藏/ })).toHaveCount(0)
    await expect(page.getByTestId('mobile-buy-bar').getByRole('button', { name: /收藏/ })).toHaveCount(1)

    // First-screen hierarchy: price, stock, rating, and description start fit above fixed buy bar
    const buyBarBox = (await page.getByTestId('mobile-buy-bar').boundingBox())!
    const heading = page.locator('.pm-overview h1')
    const h1Before = (await heading.boundingBox())!
    const priceBox = (await page.getByTestId('mobile-price').boundingBox())!
    const stockBox = (await page.getByTestId('product-stock').boundingBox())!
    const ratingBox = (await page.getByTestId('rating-summary').boundingBox())!
    const descBox = (await page.locator('.pm-description').boundingBox())!

    expect(priceBox.y).toBeGreaterThan(h1Before.y)
    expect(stockBox.y).toBeGreaterThan(priceBox.y)
    expect(ratingBox.y).toBeGreaterThan(stockBox.y)
    expect(descBox.y).toBeGreaterThan(ratingBox.y)
    expect(priceBox.y + priceBox.height).toBeLessThanOrEqual(buyBarBox.y)
    expect(stockBox.y + stockBox.height).toBeLessThanOrEqual(buyBarBox.y)
    expect(ratingBox.y + ratingBox.height).toBeLessThanOrEqual(buyBarBox.y)
    expect(descBox.y + 18).toBeLessThanOrEqual(buyBarBox.y)

    // Single merged control row: switch video -> image -> video with zero h1 y-coordinate shift
    await expect(page.getByTestId('product-gallery-media-counter')).toHaveText('1 / 4')
    await page.getByRole('button', { name: '查看下一项商品媒体' }).click()
    await expect(page.getByTestId('product-gallery-main')).toBeVisible()
    await expect(page.getByTestId('product-gallery-media-counter')).toHaveText('2 / 4')
    await expect(page.getByTestId('product-gallery-prev')).toHaveCount(0)
    await expect(page.getByTestId('product-gallery-next')).toHaveCount(0)

    const h1OnImage = (await heading.boundingBox())!
    expect(Math.abs(h1OnImage.y - h1Before.y)).toBeLessThanOrEqual(0.5)

    // Tap image opens lightbox, Esc closes
    await page.getByTestId('product-gallery-stage').click({ position: { x: 60, y: 60 } })
    await expect(page.getByTestId('product-image-lightbox')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('product-image-lightbox')).toHaveCount(0)
    await expect(page.locator('.modal-overlay')).toHaveCount(0)

    // Switch back to video via video thumbnail and verify zero vertical shift
    await page.getByTestId('product-gallery-thumb-video').click()
    await expect(page.getByLabel('商品展示视频')).toBeVisible()
    const h1BackVideo = (await heading.boundingBox())!
    expect(Math.abs(h1BackVideo.y - h1Before.y)).toBeLessThanOrEqual(0.5)

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('320px narrow viewport handles long titles, long spaceless category, high price shortfall, change-offer hit area, and sold-out state without overflow', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 667 })
    await openGallery(page, true, {
      profileOverrides: { points: 800 },
      productOverrides: {
        type: '企业级高速多线智能云端网络加速服务分类',
        name: '超长商品名称用于验证320px窄屏自动换行且绝不出现横向滚动溢出问题测试',
        description: '窄屏可读性与首屏余量验证描述文本。',
        ratingAvg: 4.7,
        ratingCount: 12345,
        sales: 1234567,
        offers: [
          { id: 601, name: '企业年度尊享超长规格旗舰套餐版本', price: 12880, originalPrice: 15880, status: 'active', stockMode: 'limited', stock: 3 },
          { id: 602, name: '已售罄测试规格', price: 999, status: 'sold_out', stockMode: 'limited', stock: 0 },
        ],
      },
    })

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    // Long spaceless category shrinks first so rating & 7-digit sales stay unclipped on one row
    const ratingBtn = page.getByTestId('rating-summary')
    const badgeBox = (await page.locator('.pm-badges span').boundingBox())!
    const ratingBox = (await ratingBtn.boundingBox())!
    const salesSpanBox = (await ratingBtn.getByText('已售 1,234,567').boundingBox())!
    const ratingClipped = await ratingBtn.evaluate(el => el.scrollWidth - el.clientWidth)
    expect(badgeBox.width).toBeLessThanOrEqual(74)
    expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(320)
    expect(ratingBox.x + ratingBox.width).toBeLessThanOrEqual(320)
    expect(salesSpanBox.x + salesSpanBox.width).toBeLessThanOrEqual(320)
    expect(ratingClipped).toBeLessThanOrEqual(0)
    expect(Math.abs((badgeBox.y + badgeBox.height / 2) - (ratingBox.y + ratingBox.height / 2))).toBeLessThanOrEqual(14)

    const buyBar = page.getByTestId('mobile-buy-bar')
    const buyBarBox = (await buyBar.boundingBox())!
    expect(buyBarBox.width).toBeLessThanOrEqual(320)

    const changeBtn = buyBar.getByRole('button', { name: '更换套餐' })
    const changeBox = (await changeBtn.boundingBox())!
    expect(changeBox.height).toBeGreaterThanOrEqual(28)
    expect(changeBox.width).toBeGreaterThanOrEqual(40)

    const ctaBox = (await page.getByTestId('mobile-buy-bar-cta').boundingBox())!
    expect(ctaBox.x + ctaBox.width).toBeLessThanOrEqual(320)
    await expect(buyBar.getByTestId('product-points-shortfall')).toBeVisible()

    // Open SKU sheet, close via Escape, and confirm focus returns to change-offer button
    await changeBtn.click()
    await expect(page.getByTestId('mobile-sku-sheet-list')).toBeVisible()
    await expect(page.getByTestId('mobile-sku-sheet-option-602')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('mobile-sku-sheet-list')).toHaveCount(0)
    await expect(changeBtn).toBeFocused()
  })

  test('waiting for first video frame keeps crisp cover, preserves desktop blur backdrop, and reveals interactive video controls once decoded', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    let releaseVideo!: () => void
    const videoGate = new Promise<void>(resolve => { releaseVideo = resolve })
    await openGallery(page, false)
    await page.unrouteAll()

    // Re-open with video held behind a gate so we observe the pre-first-frame state
    await page.route('**/gallery-fixture.mp4', async route => {
      await videoGate
      await route.fulfill({
        path: fileURLToPath(new URL('./fixtures/product-video.mp4', import.meta.url)),
        contentType: 'video/mp4',
      })
    })
    await page.route(url => url.pathname.startsWith('/api/'), async (route: Route) => {
      const path = new URL(route.request().url()).pathname
      if (path === apiPath('/auth/me')) await route.fulfill({ json: profile })
      else if (path === apiPath('/config/registry')) await route.fulfill({ json: registry })
      else if (path === apiPath('/product-templates')) await route.fulfill({ json: { registryVersion: 1, templates: [] } })
      else if (path === apiPath('/legal/documents')) await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '页面不存在' } } })
      else if (path === apiPath('/announcements')) await route.fulfill({ json: [] })
      else if (path === apiPath('/notifications/unread-count')) await route.fulfill({ json: { count: 0 } })
      else if (path === apiPath('/notifications')) await route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
      else if (path === apiPath('/notifications/stream')) await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '页面不存在' } } })
      else if (path === apiPath('/orders')) await route.fulfill({ json: [] })
      else if (path === apiPath('/orders/attention-count')) await route.fulfill({ json: { count: 0 } })
      else if (path === apiPath('/support/unread-summary')) await route.fulfill({ json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 } })
      else if (path === apiPath('/pre-sales/entry')) await route.fulfill({ json: { available: false, reason: 'service_unavailable' } })
      else if (path === apiPath('/points/tier')) await route.fulfill({ json: { tier: 'bronze', label: '普通会员', tone: 'neutral', lifetimeEarnedPoints: 0, bonusBps: 0, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: 'silver', nextTierLabel: '银卡', pointsToNextTier: 1000 } })
      else if (path === apiPath('/points/checkin/status')) await route.fulfill({ json: { hasCheckedIn: false, streak: 0, totalDays: 0, points: 10 } })
      else if (path === apiPath('/faka-bridge/newyear-2027/traffic-reset')) await route.fulfill({ json: { enabled: false, eligible: false, campaignCode: 'newyear_2027_web_reset_v1', state: 'disabled', grant: null, account: null, subscription: null, latestOperation: null } })
      else if (path === apiPath('/products/4242/video-playback')) await route.fulfill({ json: { videoAssetId: 'gallery-video', playbackUrl: '/gallery-fixture.mp4', posterUrl: '', expiresAt: new Date(Date.now() + 180_000).toISOString() } })
      else if (path === apiPath('/products/4242')) await route.fulfill({ json: { ...product, promoVideo: { assetId: 'gallery-video', durationMs: 1000, width: 320, height: 240, hasAudio: true } } })
      else if (path === apiPath('/products/4242/reviews')) await route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10 } })
      else if (path === apiPath('/products/4242/recommendations')) await route.fulfill({ json: { productId: product.id, items: [] } })
      else await route.abort('blockedbyclient')
    })
    await page.route('https://gallery.test/**', async (route: Route) => {
      const label = new URL(route.request().url()).pathname.split('/').pop()?.replace('.svg', '') ?? 'image'
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="600"><rect width="1600" height="600" fill="#34507A"/><text x="800" y="310" text-anchor="middle" fill="white" font-size="96">${label}</text></svg>`,
      })
    })

    await page.goto('/product/4242')
    const video = page.getByLabel('商品展示视频')
    await expect(video).toBeVisible({ timeout: 10_000 })
    await expect(video).toHaveAttribute('poster', images[0])
    await expect(page.getByTestId('product-video-cover')).toBeVisible()
    await expect(page.getByTestId('product-video-cover')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByTestId('product-video-blur-bg')).toBeVisible()
    const waitingVideoBox = (await video.boundingBox())!
    const waitingFrameBox = (await page.getByTestId('product-video-player').boundingBox())!
    expect(Math.abs(waitingVideoBox.height - waitingFrameBox.height)).toBeLessThan(2)
    // While waiting for first frame, Tab must not land on the hidden video element
    await expect(video).toHaveAttribute('tabindex', '-1')
    await page.getByTestId('product-gallery-thumb-video').focus()
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? '')
      expect(focusedTag).not.toBe('VIDEO')
    }

    // Release video bytes -> first frame decodes, cover clears, video becomes fully opaque & interactive
    releaseVideo()
    await expect(page.getByTestId('product-video-cover')).toHaveCount(0, { timeout: 10_000 })
    await expect(video).toHaveCSS('opacity', '1')
    await expect(video).toHaveCSS('pointer-events', 'auto')
    await expect(video).toHaveAttribute('controls', '')
    await expect(video).not.toHaveAttribute('tabindex', '-1')
  })

  test('crossing 767/768px and 1023/1024px breakpoints preserves media selection with zero desktop/tablet regression', async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 900 })
    await openGallery(page, true)
    await expect(page.getByTestId('product-gallery')).toHaveAttribute('data-mobile-mixed', 'true')
    await expect(page.getByTestId('product-gallery-mobile-controls')).toBeVisible()
    await expect(page.getByTestId('product-video-blur-bg')).toHaveCount(0)

    // Cross into tablet (768px)
    await page.setViewportSize({ width: 768, height: 900 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByTestId('product-gallery')).not.toHaveAttribute('data-mobile-mixed', 'true')
    await expect(page.getByTestId('product-gallery-mobile-controls')).toHaveCount(0)
    await expect(page.getByTestId('product-gallery-thumb-video')).toHaveText('▶ 视频')
    await expect(page.getByTestId('product-video-blur-bg')).toBeVisible()

    // Upper edge of tablet (1023px)
    await page.setViewportSize({ width: 1023, height: 900 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByTestId('product-gallery')).not.toHaveAttribute('data-mobile-mixed', 'true')
    await expect(page.getByTestId('product-gallery-thumb-video')).toHaveText('▶ 视频')
    await expect(page.getByTestId('product-video-blur-bg')).toBeVisible()
    await expect(page.getByTestId('product-gallery')).toHaveAttribute('data-media-kind', 'video')

    // Cross into desktop (1024px)
    await page.setViewportSize({ width: 1024, height: 900 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByTestId('product-gallery')).not.toHaveAttribute('data-mobile-mixed', 'true')
    await expect(page.getByTestId('product-gallery-thumb-video')).toHaveText('▶ 视频')
    await expect(page.getByTestId('product-video-blur-bg')).toBeVisible()
    await expect(page.getByTestId('product-gallery')).toHaveAttribute('data-media-kind', 'video')

    // Return to mobile (767px)
    await page.setViewportSize({ width: 767, height: 900 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByTestId('product-gallery')).toHaveAttribute('data-mobile-mixed', 'true')
    await expect(page.getByTestId('product-gallery-mobile-controls')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
