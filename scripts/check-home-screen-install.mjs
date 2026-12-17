// After npm run build and playwright install chromium webkit:
// node scripts/check-home-screen-install.mjs
// This checks a local web build with synthetic data, NOT a real OS installation.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright'
import { preview } from 'vite'

const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 54573, strictPort: true, open: false },
})
const url = 'http://127.0.0.1:54573'
const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'

async function check(browser) {
  const size = { width: 390, height: 844 }
  const page = await browser.newPage({
    viewport: size, screen: size, isMobile: true, deviceScaleFactor: 3, hasTouch: true, userAgent,
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: false }))
  await page.route('**/*', route => {
    const { pathname, origin } = new URL(route.request().url())
    if (origin !== url) return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    if (pathname === '/api/config/registry') return route.fulfill({ json: {
      productTypes: [], productCategories: [], capabilities: {},
    } })
    if (pathname === '/api/announcements') return route.fulfill({ json: [] })
    if (pathname === '/api/products') {
      const items = ['recharge_card', 'api_quota', 'cloud_service', 'design_assets'].map((key, n) => ({
        id: n + 1, name: ['充值卡密', '接口额度', '云服务', '设计素材'][n], type: '账号', price: 30 + n * 10,
        status: 'active', visibility: 'public', stock: 20, imageUrl: '/assets/presets/v4/preset_' + key + '.webp',
      }))
      return route.fulfill({ json: { items, nextCursor: null, hasMore: false } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto(url)
  const hint = page.getByTestId('home-screen-hint')
  await hint.waitFor()
  const result = await page.evaluate(async () => {
    const meta = name => document.querySelector('meta[name="' + name + '"]')?.content
    const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json()
    const launches = Array.from(document.querySelectorAll('link[rel="apple-touch-startup-image"]'))
    const matched = launches.filter(link => matchMedia(link.media).matches)
    const image = new Image()
    image.src = matched[0]?.href ?? ''
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 512
    const ctx = canvas.getContext('2d')
    const mask = new Image()
    mask.src = manifest.icons.find(icon => icon.purpose === 'maskable').src
    await mask.decode()
    ctx.drawImage(mask, 0, 0)
    const px = ctx.getImageData(0, 0, 512, 512).data
    let radius = 0
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] === px[0] && px[i + 1] === px[1] && px[i + 2] === px[2]) continue
      radius = Math.max(radius, Math.hypot((i / 4) % 512 - 255.5, Math.floor(i / 2048) - 255.5))
    }
    return {
      meta: ['apple-mobile-web-app-capable', 'apple-mobile-web-app-status-bar-style', 'apple-mobile-web-app-title'].map(meta),
      identity: [manifest.name, manifest.display, manifest.theme_color, meta('theme-color')],
      startup: [matched.length, image.naturalWidth, image.naturalHeight],
      maskRadius: radius,
    }
  })
  assert.deepEqual(result.meta, ['yes', 'default', 'MoNexus'])
  assert.deepEqual(result.identity, ['MoNexus', 'standalone', '#EEF0EE', '#EEF0EE'])
  assert.deepEqual(result.startup, [1, 1170, 2532])
  assert.ok(result.maskRadius > 0 && result.maskRadius <= 512 * 0.4)
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-bottom', '34px'))
  const [box, dock] = await Promise.all([hint.boundingBox(), page.getByTestId('bottom-tab-bar').boundingBox()])
  assert.ok(box.x >= 0 && box.x + box.width <= size.width && box.y + box.height <= dock.y)
  assert.ok(dock.y + dock.height <= size.height - 34)
  if (process.argv.includes('--capture')) {
    await mkdir('outputs/pwa', { recursive: true })
    await page.locator('#app-boot').waitFor({ state: 'detached' })
    await page.screenshot({ path: 'outputs/pwa/' + browser.browserType().name() + '.png' })
  }
  await hint.getByRole('button', { name: '关闭安装提示' }).tap()
  await page.reload()
  await page.getByTestId('bottom-tab-bar').waitFor()
  assert.equal(await hint.count(), 0)
  assert.deepEqual(errors, [])
  console.log(browser.browserType().name(), browser.version(), 'PASS', result)
}

try {
  for (const engine of [chromium, webkit]) {
    const executablePath = process.env[engine.name().toUpperCase() + '_EXECUTABLE_PATH']
    const browser = await engine.launch({ executablePath, headless: true })
    try { await check(browser) } finally { await browser.close() }
  }
} finally {
  await server.close()
}
