import { test, expect, type Page } from '@playwright/test'
import axe from 'axe-core'
import { createMockAccessToken } from './auth-fixtures'

const user = { id: 9910, email: 'island-quality@example.test', role: 'user', nickname: '质量检查', status: 'active', points: 100, merchant: null, emailVerified: '2026-01-01' as string | null }
const notifications = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, relatedOrderId: i + 101, eventType: 'order.delivered_buyer', category: 'order',
  title: `订单 ${i + 101} 已交付`, body: '交付结果可在订单记录中查看', level: 'info', status: 'unread',
  readAt: null, createdAt: '2026-10-06T00:00:00Z', deeplink: `/orders?focus=${i + 101}`,
}))

const product = {
  id: 42, name: '灵动岛验收商品', price: 20, description: '验收商品说明', richDescription: null,
  images: ['/assets/e2e-cover.png'], stock: 20, sales: 1, ratingAvg: 5, ratingCount: 1, status: 'active',
  type: 'default', stockMode: 'unlimited', deliveryMode: 'instant_fixed',
  offers: [{ id: 7, name: '默认套餐', price: 20, stock: 20, stockMode: 'unlimited', deliveryMode: 'instant_fixed', status: 'active', isDefault: true }],
}
const ownReviewError = '不能为自己的评价或本店评价投票'

async function prepare(page: Page, pathname = '/', account = user) {
  const writes: string[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(({ user, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({ state: { user, accessToken, isLoggedIn: true }, version: 0 }))
  }, { user: account, accessToken: createMockAccessToken(account) })
  await page.route('**/api/**', route => {
    const p = new URL(route.request().url()).pathname
    if (!p.startsWith('/api/')) return route.fallback()
    if (route.request().method() !== 'GET') writes.push(p)
    if (p === '/api/auth/me') return route.fulfill({ json: account })
    if (p === '/api/notifications') return route.fulfill({ json: { notifications, nextCursor: null, hasMore: false } })
    if (p.endsWith('/unread-count')) return route.fulfill({ json: { count: 12 } })
    if (p.endsWith('/attention-count')) return route.fulfill({ json: { count: 0 } })
    if (p === '/api/config/registry') return route.fulfill({ json: { productTypes: [], productCategories: [], capabilities: {} } })
    if (p === '/api/announcements' || p === '/api/points/history') return route.fulfill({ json: [] })
    if (p === '/api/orders') return route.fulfill({ json: [] })
    if (p === '/api/points/checkin/status') return route.fulfill({ json: { hasCheckedIn: true } })
    if (p === '/api/points/tier') return route.fulfill({ json: { tier: 'bronze', label: '青铜', tone: 'neutral', lifetimeEarnedPoints: 0, bonusBps: 0, thresholds: { silver: 100, gold: 500, platinum: 1000 }, nextTier: 'silver', pointsToNextTier: 100 } })
    if (p === '/api/products') return route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } })
    if (p === '/api/products/42') return route.fulfill({ json: product })
    if (p === '/api/products/42/reviews') return route.fulfill({ json: {
      items: [{ id: 101, rating: 5, comment: '我提交的商品评价', displayName: account.nickname, editedAt: null, createdAt: '2026-10-06', helpfulCount: 0 }],
      total: 1, page: 1, pageSize: 20,
    } })
    if (p === '/api/reviews/101/helpful' && route.request().method() === 'PUT') {
      return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: ownReviewError } } })
    }
    if (p === '/api/checkout/preview') return route.fulfill({ json: {
      productId: 42, productName: product.name, offerId: 7, offerName: '默认套餐', price: 20,
      deliveryMode: 'instant_fixed', chargeType: 'debit', balanceBefore: 100, balanceAfter: 80,
      sufficient: true, purchasable: true, purchaseForm: [], purchaseFormVersion: 'form-v1',
      checkoutVersion: 'checkout-v1', requiresVerification: false, autoProvision: false,
      productContentVersion: 1, assuranceGrantId: null,
    } })
    if (p === '/api/orders/101/review' && route.request().method() === 'POST') {
      return route.fulfill({ status: 400, json: { error: { code: 'VALIDATION_ERROR', message: '评价提交失败，请稍后重试' } } })
    }
    return route.fulfill({ status: 404, json: { error: { message: 'isolated UI fixture' } } })
  })
  await page.goto(pathname)
  if (pathname === '/') await expect(page.getByRole('main').getByRole('textbox', { name: '搜索商品' })).toBeVisible()
  else await expect(page.getByRole('heading', { level: 1, name: product.name })).toBeVisible()
  return { writes, errors }
}

// Imports are served only by the isolated Vite test server; no production hook is added.
async function notify(page: Page, title: string, subtitle = '', durationMs?: number) {
  await page.evaluate(async ({ title, subtitle, durationMs, modulePath }) => {
    const { useAppStore } = await import(modulePath)
    useAppStore.getState().triggerIslandActivity({
      kind: 'notification', priority: 'completion', groupKey: 'quality', title, subtitle, durationMs,
      actionLabel: '查看操作记录', onAction: () => useAppStore.getState().setPointsHistoryOpen(true),
    })
  }, { title, subtitle, durationMs, modulePath: '/src/stores/appStore.ts' })
}

for (const width of [320, 390]) {
  test.describe(`quality ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true })

    for (const dark of [false, true]) {
      test(`200% text, long names, 44px targets and accessible controls (${dark ? 'dark' : 'light'})`, async ({ page }, testInfo) => {
        const { errors } = await prepare(page)
        await page.evaluate(dark => {
          document.documentElement.style.fontSize = '32px'
          document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
          document.documentElement.classList.toggle('dark', dark)
        }, dark)
        // Keep the layout fixture visible through the axe scan and screenshot.
        await notify(page, '资源调整完成，实际剩余 128 个', `长规格名称${'VeryLongProductNameWithoutSpaces'.repeat(8)}`, testInfo.timeout || 60_000)
        const panel = page.getByTestId('action-island-notice')
        await expect(panel).toBeVisible()
        await expect(panel).toHaveCSS('opacity', '1')
        const box = (await panel.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        expect(box.y + box.height).toBeLessThanOrEqual(844)
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        for (const name of ['收起通知', '查看操作记录']) {
          const button = panel.getByRole('button', { name })
          const target = (await button.boundingBox())!
          expect(target.height).toBeGreaterThanOrEqual(44)
          expect(target.width).toBeGreaterThanOrEqual(44)
        }
        await page.addScriptTag({ content: axe.source })
        const violations = await page.evaluate(async () => {
          const result = await (window as any).axe.run('[data-testid="action-island-notice"]', {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
          })
          return result.violations.map((v: { id: string; impact: string }) => ({ id: v.id, impact: v.impact }))
        })
        expect(violations).toEqual([])
        await page.screenshot({ path: testInfo.outputPath(`large-text-${width}-${dark ? 'dark' : 'light'}.png`) })
        const action = panel.getByRole('button', { name: '查看操作记录' })
        await action.focus()
        await expect(action).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        expect(errors).toEqual([])
      })
    }

    test('a minute behind search/modal preserves queued results; omitted notifications stay unread in the center', async ({ page }) => {
      test.setTimeout(60_000)
      const { writes, errors } = await prepare(page)
      const trigger = page.getByRole('button', { name: '搜索', exact: true })
      await expect(trigger).toBeHidden()
      await page.evaluate(() => {
        const spacer = document.createElement('div')
        spacer.style.height = '1000px'
        document.body.append(spacer)
        window.scrollTo(0, 100)
      })
      await expect(trigger).toBeVisible()
      await page.clock.install()
      // Keep the scroll offset that makes the compact navbar trigger available.
      await trigger.evaluate((button: HTMLButtonElement) => button.focus({ preventScroll: true }))
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('mobile-search-island')).toHaveAttribute('data-open', 'true')
      await page.evaluate(() => window.scrollTo(0, 0))
      await notify(page, '先完成的操作')
      await page.evaluate(async modulePath => {
        const { useAppStore } = await import(modulePath)
        useAppStore.getState().triggerIslandActivity({ kind: 'notification', priority: 'completion', title: '排队的操作', actionLabel: '查看记录', onAction: () => {} })
      }, '/src/stores/appStore.ts')
      await page.clock.runFor(60_000)
      await expect(page.getByTestId('action-island-notice')).toBeHidden()
      await page.getByRole('button', { name: '取消搜索' }).click()
      const panel = page.getByTestId('action-island-notice')
      await expect(panel).toContainText('先完成的操作')
      await panel.getByRole('button', { name: '收起通知' }).click()
      await expect(panel).toContainText('排队的操作')
      // A real Dialog drives modalDepth; the current and queued events both wait.
      await page.getByTestId('tab-bar-points').click()
      const sheet = page.getByTestId('points-history-sheet')
      await expect(sheet).toBeVisible()
      await page.evaluate(async modulePath => {
        const { useAppStore } = await import(modulePath)
        useAppStore.getState().triggerIslandActivity({ kind: 'notification', priority: 'completion', title: '弹窗期间完成' })
      }, '/src/stores/appStore.ts')
      await page.clock.runFor(60_000)
      await expect(panel).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(panel).toContainText('排队的操作')
      await panel.getByRole('button', { name: '收起通知' }).click()
      await expect(panel).toContainText('弹窗期间完成')
      await panel.getByRole('button', { name: '收起通知' }).click()

      await page.evaluate(async ({ notifications, modulePath }) => {
        const { showOrderNotificationIsland } = await import(modulePath)
        for (const n of notifications) showOrderNotificationIsland(n, 'info', () => {})
      }, { notifications, modulePath: '/src/realtime/notificationIsland.ts' })
      // Focus/hover deliberately pause the active notice. Move both away to test expiry.
      await page.getByTestId('tab-bar-profile').focus()
      await page.mouse.move(2, 800)
      await page.clock.runFor(40_000)
      await expect(panel).toHaveCount(0)
      expect(writes).toEqual([])
      await page.goto('/notifications')
      await expect(page.getByTestId('notifications-list').locator('li')).toHaveCount(12)
      for (const id of [1, 2, 12]) await expect(page.getByTestId(`notification-item-${id}`)).toContainText('未读')
      expect(writes).toEqual([])
      expect(errors).toEqual([])
    })
  })
}

async function emitFeedback(page: Page, message: string, type: 'success' | 'info' | 'warning' | 'error') {
  await page.evaluate(async ({ message, type, modulePath }) => {
    const { useAppStore } = await import(modulePath)
    useAppStore.getState().showToast(message, type)
  }, { message, type, modulePath: '/src/stores/appStore.ts' })
}

test.describe('unified mobile feedback', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('scrolled review feedback expands the navbar shell without painting a second surface', async ({ page }) => {
    await prepare(page, '/product/42')
    await page.getByTestId('rating-summary').click()
    const shell = page.getByTestId('navbar-shell')
    const helpful = page.getByTestId('review-helpful-101')
    await helpful.scrollIntoViewIfNeeded()
    await expect(shell).toHaveAttribute('data-chrome', 'compact')
    await expect(shell).toHaveCSS('height', '42px')
    const resting = (await shell.boundingBox())!
    const pageTop = await page.evaluate(() => window.scrollY)

    await helpful.click()
    const feedback = shell.getByTestId('feedback-island-notice')
    await expect(feedback).toBeVisible()
    await expect(feedback).toContainText(ownReviewError)
    await expect(feedback).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(feedback).toHaveCSS('box-shadow', 'none')
    await expect(shell.locator('.navbar-default-content')).toBeHidden()
    const expanded = (await shell.boundingBox())!
    const panel = (await feedback.boundingBox())!
    expect(expanded.height).toBeGreaterThan(resting.height)
    expect(expanded.height).toBeCloseTo(panel.height, 0)
    expect(expanded.width).toBeCloseTo(panel.width, 0)

    await feedback.getByRole('button', { name: '关闭提示' }).click()
    await expect(feedback).toHaveCount(0)
    await expect(shell).toHaveCSS('height', '42px')
    await expect(shell.locator('.navbar-default-content')).toBeVisible()
    expect(await page.evaluate(() => window.scrollY)).toBe(pageTop)
  })

  test('own-review rejection interrupts the email reminder and restores its action', async ({ page }) => {
    const { writes, errors } = await prepare(page, '/product/42', { ...user, emailVerified: null })
    const reminder = page.getByTestId('action-island-notice')
    const shell = page.getByTestId('navbar-shell')
    await expect(reminder).toBeVisible()
    await expect(reminder).toContainText('邮箱尚未验证')
    await page.getByTestId('rating-summary').click()
    await page.getByTestId('review-helpful-101').click()
    const expanded = shell.getByTestId('feedback-island-notice')
    await expect(expanded).toHaveAttribute('data-placement', 'navbar')
    await expect(expanded).toContainText(ownReviewError)
    await expect(shell.getByRole('alert').filter({ hasText: ownReviewError })).toHaveCount(1)
    await expect(reminder).toBeHidden()
    await expect(page.locator('[data-toast-card]')).toHaveCount(0)
    await expect(page.getByTestId('review-helpful-101')).toHaveAttribute('aria-pressed', 'false')
    await expanded.getByRole('button', { name: '关闭提示' }).click()
    await expect(reminder.getByRole('button', { name: '发送验证邮件' })).toBeEnabled()
    await expect(shell.getByRole('status').filter({ hasText: '邮箱尚未验证' })).toHaveCount(0)
    expect(await page.evaluate(() => sessionStorage.getItem('email-banner-dismissed:9910'))).toBeNull()
    expect(writes).toContain('/api/reviews/101/helpful')
    expect(errors).toEqual([])
  })

  test('search owns urgent feedback, preserves input focus, and holds ordinary feedback through exit', async ({ page }) => {
    await prepare(page)
    await page.evaluate(() => {
      const spacer = document.createElement('div')
      spacer.style.height = '1000px'
      document.body.append(spacer)
      window.scrollTo(0, 100)
    })
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    const search = page.getByTestId('mobile-search-island')
    const input = search.getByRole('textbox', { name: '搜索商品' })
    await expect(input).toBeFocused()
    await emitFeedback(page, '这是需要完整阅读的普通通知内容', 'info')
    await emitFeedback(page, '当前搜索暂时无法保存，请稍后重试', 'error')
    const expanded = search.getByTestId('feedback-island-notice')
    await expect(expanded).toHaveAttribute('data-placement', 'search')
    await expect(search.getByRole('alert').filter({ hasText: '当前搜索暂时无法保存' })).toHaveCount(1)
    await expect(input).toBeFocused()
    const closeFeedback = expanded.getByRole('button', { name: '关闭提示' })
    await closeFeedback.focus()
    await page.keyboard.press('Escape')
    await expect(input).toBeFocused()
    await expect(search).toBeVisible()

    await search.getByRole('button', { name: '取消搜索' }).click()
    await emitFeedback(page, '搜索退场时收到的警告', 'warning')
    await expect(search.getByTestId('feedback-island-notice')).toHaveCount(0)
    await expect(search).toHaveCount(0)
    const navbarFeedback = page.getByTestId('navbar-shell').getByTestId('feedback-island-notice')
    await expect(navbarFeedback).toContainText('搜索退场时收到的警告')
    await navbarFeedback.getByRole('button', { name: '关闭提示' }).click()
    await expect(navbarFeedback).toContainText('这是需要完整阅读的普通通知内容')
    await expect(page.locator('[data-toast-card]')).toHaveCount(0)
  })

  test('review dialog and nested side sheet host feedback above their content', async ({ page }) => {
    await prepare(page)
    await page.evaluate(async (modulePath) => {
      const { mountFeedbackDialogs } = await import(modulePath)
      mountFeedbackDialogs()
    }, '/e2e/fixtures/wave4-feedback-dialogs.tsx')
    const review = page.getByTestId('review-dialog')
    await expect(review).toHaveCSS('z-index', '120')
    const submit = review.getByTestId('review-submit')
    await submit.click()
    const reviewToast = review.locator('[data-toast-card]')
    await expect(reviewToast).toContainText('评价提交失败，请稍后重试')
    expect(await reviewToast.evaluate(node => node.closest('[aria-hidden="true"]'))).toBeNull()
    await expect(page.locator('[data-toast-region="root"] [data-toast-card]')).toHaveCount(0)
    await reviewToast.getByRole('button', { name: '关闭提示' }).click()
    await expect(reviewToast).toHaveCount(0)
    await expect(review).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(review).toHaveCount(0)

    await page.getByRole('button', { name: '打开高层弹窗' }).click()
    const parent = page.getByTestId('high-layer-dialog')
    await expect(parent).toHaveCSS('z-index', '130')
    await parent.getByRole('button', { name: '打开嵌套抽屉' }).click()
    const sheet = page.getByTestId('nested-feedback-sheet')
    await expect(sheet).toHaveCSS('z-index', '140')
    await sheet.getByRole('button', { name: '触发抽屉错误' }).click()
    const sheetToast = sheet.locator('[data-toast-card]')
    await expect(sheetToast).toContainText('抽屉操作失败')
    expect(await sheetToast.evaluate(node => node.closest('[aria-hidden="true"]'))).toBeNull()
    await expect(parent.locator('[data-toast-card]')).toHaveCount(0)
    const close = sheetToast.getByRole('button', { name: '关闭提示' })
    await close.focus()
    await page.keyboard.press('Enter')
    await expect(sheetToast).toHaveCount(0)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: '触发抽屉错误' })).toBeFocused()

    await page.addStyleTag({ content: '.modal-overlay[data-state="closed"] { animation-duration: 1s !important }' })
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await emitFeedback(page, '抽屉退场后的反馈', 'error')
    await expect(page.locator('[data-toast-card]')).toHaveCount(0)
    await expect(parent.getByRole('alert')).toContainText('抽屉退场后的反馈')
    await expect(page.locator('[data-toast-card]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    const navbar = page.getByTestId('navbar-shell')
    await expect(navbar.getByTestId('feedback-island-notice')).toContainText('抽屉退场后的反馈')
    await expect(navbar.getByRole('alert')).toBeEmpty()
    await expect(page.locator('[data-toast-card]')).toHaveCount(0)
  })

  test('lightbox feedback stays above the header and remains clickable', async ({ page }) => {
    await prepare(page, '/product/42')
    await page.getByTestId('product-gallery-stage').click()
    const lightbox = page.getByTestId('product-image-lightbox')
    await expect(lightbox).toBeVisible()
    await emitFeedback(page, '暂时无法加载完整商品图片，请稍后重试', 'error')

    const region = lightbox.locator('[data-toast-region="dialog"]')
    const closeLightbox = lightbox.getByRole('button', { name: '关闭全图预览' })
    const regionLayer = Number(await region.evaluate((node) => getComputedStyle(node).zIndex))
    const closeLayer = Number(await closeLightbox.evaluate((node) => getComputedStyle(node).zIndex))
    expect(regionLayer).toBeGreaterThan(closeLayer)
    const card = region.locator('[data-toast-card]')
    await expect(card).toContainText('暂时无法加载完整商品图片，请稍后重试')
    await card.getByRole('button', { name: '关闭提示' }).click()
    await expect(card).toHaveCount(0)
    await expect(lightbox).toBeVisible()
    await closeLightbox.click()
    await expect(lightbox).toHaveCount(0)
  })

  test('feedback stays inside the centered order help dialog and FAQ gets focus', async ({ page }) => {
    await prepare(page, '/product/42')
    await page.getByTestId('mobile-buy-bar').getByRole('button', { name: '客服与售后指引' }).click()
    const dialog = page.getByTestId('merchant-support-modal')
    const card = dialog.locator('[data-toast-card]')
    const box = (await dialog.boundingBox())!
    expect(Math.abs(box.y + box.height / 2 - 422)).toBeLessThan(2)
    await expect(dialog).not.toContainText(/@|实名认证|即时发放/)
    await emitFeedback(page, '订单暂时无法加载，请稍后重试', 'error')
    await expect(card).toContainText('订单暂时无法加载，请稍后重试')
    await expect(page.locator('[data-toast-region="root"] [data-toast-card]')).toHaveCount(0)
    await card.getByRole('button', { name: '关闭提示' }).click()
    await expect(dialog.getByRole('button', { name: '查看常见问题' })).toBeVisible()
    await dialog.getByRole('button', { name: '查看常见问题' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('tab', { name: '常见问题' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('heading', { name: '常见问题' })).toBeFocused()
  })

  test('standalone login page renders inline login errors and positions root Toast below safe-area', async ({ page }) => {
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (!path.startsWith('/api/')) return route.fallback()
      if (path === '/api/auth/login') return route.fulfill({ status: 401, json: { error: { message: '邮箱或密码错误' } } })
      if (path === '/api/auth/login-verification') return route.fulfill({ json: { challenge: null } })
      if (path === '/api/auth/registration-status') {
        return route.fulfill({ json: { registrationEnabled: true, registrationAvailable: true, inviteRequired: false, challenge: null, legalRequirement: null } })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto('/login')
    await page.addStyleTag({ content: ':root { --safe-top: 24px !important }' })
    await page.getByRole('textbox', { name: '邮箱地址' }).fill('feedback@example.test')
    await page.getByLabel('密码', { exact: true }).fill('mock-test-only')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByRole('main').getByRole('alert')).toContainText('邮箱或密码错误')

    // Standalone routes (without Navbar/island host) still position root Toasts below --safe-top.
    await emitFeedback(page, '系统提示：请检查网络', 'error')
    const root = page.locator('[data-toast-region="root"]')
    await expect(root.getByRole('alert')).toContainText('系统提示：请检查网络')
    await expect(root).toHaveCSS('top', '32px')
    const box = (await root.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(2)
    await expect(page.getByTestId('navbar-shell')).toHaveCount(0)
  })
})

// Non-overlay scrollbars can change WebKit's breakpoint while a modal scroll lock is held.
for (const width of [768, 1024]) {
  test(`order help preserves focus after scrollbar unlock at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { errors } = await prepare(page, '/product/42')
    const layout = page.locator('[data-pdp-layout]')
    const trigger = page.locator('[data-pdp-support]').first()
    await expect(trigger).toBeVisible()
    const original = await layout.getAttribute('data-pdp-layout')
    const dialog = page.getByTestId('merchant-support-modal')
    await trigger.click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(layout).toHaveAttribute('data-pdp-layout', original!)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await dialog.getByRole('button', { name: '查看常见问题' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(layout).toHaveAttribute('data-pdp-layout', original!)
    const heading = layout.getByRole('heading', { name: /^常见问题/ })
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport()
    expect(errors).toEqual([])
  })
}

test('767px uses the island, 768px keeps desktop Toast, favorite and checkout', async ({ page }) => {
  await page.setViewportSize({ width: 767, height: 844 })
  await prepare(page, '/product/42')
  const shell = page.getByTestId('navbar-shell')
  await emitFeedback(page, '移动端边界反馈', 'warning')
  const expanded = shell.getByTestId('feedback-island-notice')
  await expect(expanded).toContainText('移动端边界反馈')
  await expect(page.locator('[data-toast-card]')).toHaveCount(0)
  await expanded.getByRole('button', { name: '关闭提示' }).click()
  await expect(expanded).toHaveCount(0)

  await page.setViewportSize({ width: 768, height: 844 })
  await expect(page.getByTestId('inflow-buy-cta')).toBeVisible()
  await emitFeedback(page, '桌面端边界反馈', 'error')
  const root = page.locator('[data-toast-region="root"]')
  await expect(root.getByRole('alert')).toContainText('桌面端边界反馈')
  await expect(root).toHaveCSS('bottom', '24px')
  await expect(root).toHaveCSS('right', '24px')
  await root.getByRole('button', { name: '关闭提示' }).click()
  await page.getByRole('button', { name: '收藏', exact: true }).click()
  await expect(shell.getByTestId('favorite-island')).toBeVisible()
  await expect(page.getByTestId('app-navbar')).toHaveAttribute('data-chrome', 'expanded')
  await page.getByTestId('inflow-buy-cta').click()
  const checkout = page.getByTestId('purchase-modal')
  await expect(checkout.getByTestId('preview-price')).toContainText('20')
  await expect(checkout).toHaveCSS('left', '384px')
  await page.keyboard.press('Escape')
  await expect(checkout).toHaveCount(0)
})

test('mobile pre-sales PDP upgrades Slot-1, keeps middle after-sales focus restore, and preserves EmailVerificationBanner on immersive /pre-sales/new', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const unverified = { ...user, emailVerified: null }
  const merchantProduct = {
    ...product,
    merchant: { id: 88, name: '墨缘精选商家', status: 'active' },
  }
  await page.addInitScript(({ account, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({ state: { user: account, accessToken, isLoggedIn: true }, version: 0 }))
  }, { account: unverified, accessToken: createMockAccessToken(unverified) })

  await page.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname
    if (!p.startsWith('/api/')) return route.fallback()
    if (p === '/api/auth/me') return route.fulfill({ json: unverified })
    if (p === '/api/notifications') return route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
    if (p.endsWith('/unread-count') || p.endsWith('/attention-count')) return route.fulfill({ json: { count: 0 } })
    if (p === '/api/config/registry') return route.fulfill({ json: { productTypes: [], productCategories: [], capabilities: {} } })
    if (p === '/api/announcements' || p === '/api/points/history' || p === '/api/orders') return route.fulfill({ json: [] })
    if (p === '/api/points/checkin/status') return route.fulfill({ json: { hasCheckedIn: true } })
    if (p === '/api/products/42') return route.fulfill({ json: merchantProduct })
    if (p === '/api/products/42/reviews') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } })
    if (p === '/api/pre-sales/entry') {
      return route.fulfill({
        json: {
          available: true,
          merchantId: 88,
          merchantName: '墨缘精选商家',
          serviceHoursText: '每日 09:00-23:00',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          requiresLogin: false,
          requiresEmailVerification: true,
          canStart: false,
          existingConversationNo: null,
        },
      })
    }
    return route.fulfill({ status: 404, json: { error: { message: 'isolated UI fixture' } } })
  })

  await page.goto('/product/42')
  const buyBar = page.getByTestId('mobile-buy-bar')
  const csBtn = buyBar.getByTestId('presales-entry-button')
  await expect(csBtn).toBeVisible()
  await expect(csBtn).toHaveAccessibleName('客服，售前咨询')
  await expect(csBtn).not.toHaveAttribute('data-pdp-support', '')

  // Middle after-sales support guidance stays reachable and restores focus on close.
  const midSupport = page.locator('[data-pdp-support]').first()
  await expect(midSupport).toBeVisible()
  await midSupport.click()
  const modal = page.getByTestId('merchant-support-modal')
  await expect(modal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(midSupport).toBeFocused()

  // Clicking bottom-bar 客服 opens immersive /pre-sales/new without site Navbar, while keeping EmailVerificationBanner visible!
  await csBtn.click()
  await expect(page).toHaveURL(/\/pre-sales\/new\?/)
  await expect(page.getByTestId('presales-mobile-appbar')).toBeVisible()
  await expect(page.getByTestId('app-navbar')).toHaveCount(0)
  await expect(page.getByTestId('bottom-tab-bar')).toHaveCount(0)
  await expect(page.getByText('邮箱尚未验证')).toBeVisible()
  await expect(page.getByRole('button', { name: '发送验证邮件' })).toBeVisible()
  await expect(page.getByTestId('presales-email-gate')).toBeVisible()
})

test('mobile PDP cold open with delayed pre-sales entry never flashes 售后指引 before settling to 客服 AI', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })

  const merchantProduct = {
    id: 42,
    name: '冷打开客服入口稳定测试商品',
    description: '验证冷打开商品详情页底部入口不先闪售后指引再跳客服 AI',
    type: '数字商品',
    price: 300,
    stock: 10,
    stockMode: 'limited',
    sales: 5,
    imageUrl: '',
    merchant: { id: 88, name: '墨缘精选商家', verified: true },
    offers: [{ id: 4201, name: '标准版', price: 300, stock: 10, stockMode: 'limited', status: 'active' }],
    availability: { status: 'available' },
  }

  let releaseEntry!: () => void
  const entryGate = new Promise<void>((resolve) => {
    releaseEntry = resolve
  })

  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname
    if (!p.startsWith('/api/')) return route.fallback()
    if (p === '/api/config/registry') return route.fulfill({ json: { productTypes: [], productCategories: [], capabilities: {} } })
    if (p === '/api/announcements' || p === '/api/orders') return route.fulfill({ json: [] })
    if (p === '/api/products/42') return route.fulfill({ json: merchantProduct })
    if (p === '/api/products/42/reviews') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } })
    if (p === '/api/product-templates') return route.fulfill({ json: { templates: [] } })
    if (p === '/api/products/42/recommendations') return route.fulfill({ json: { items: [], tracking: null } })
    if (p === '/api/pre-sales/entry') {
      await entryGate
      return route.fulfill({
        json: {
          available: true,
          merchantId: 88,
          merchantName: '墨缘精选商家',
          serviceHoursText: '每日 09:00-23:00',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          requiresLogin: true,
          requiresEmailVerification: false,
          canStart: false,
          existingConversationNo: null,
        },
      })
    }
    return route.fulfill({ status: 404, json: { error: { message: 'isolated UI fixture' } } })
  })

  await page.addInitScript(() => {
    const win = window as unknown as { __slotSawAfterSales?: boolean }
    win.__slotSawAfterSales = false
    const observer = new MutationObserver(() => {
      const bar = document.querySelector('[data-testid="mobile-buy-bar"]')
      if (!bar) return
      const supportSlot = bar.querySelector('[data-pdp-support]')
      if (supportSlot || bar.textContent?.includes('售后')) {
        win.__slotSawAfterSales = true
      }
    })
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
  })

  await page.goto('/product/42')
  const buyBar = page.getByTestId('mobile-buy-bar')
  await expect(buyBar).toBeVisible()
  await expect(buyBar.getByTestId('presales-entry-skeleton')).toBeVisible()
  await expect(buyBar.locator('[data-pdp-support]')).toHaveCount(0)

  releaseEntry()

  const csBtn = buyBar.getByTestId('presales-entry-button')
  await expect(csBtn).toBeVisible()
  await expect(csBtn).toContainText('客服')
  await expect(csBtn).toContainText('AI')
  await expect(buyBar.getByTestId('presales-entry-skeleton')).toHaveCount(0)

  const sawAfterSales = await page.evaluate(
    () => (window as unknown as { __slotSawAfterSales?: boolean }).__slotSawAfterSales,
  )
  expect(sawAfterSales, 'mobile buy bar Slot-1 MUST NEVER render 售后指引 while probing').toBe(false)
})

test('P2-01: desktop and tablet PDP entry skeleton matches settled 客服 AI slot width with zero adjacent CTA shift', async ({ page }) => {
  const merchantProduct = {
    id: 42,
    name: '桌面平板入口零位移测试商品',
    description: '验证桌面与平板骨架切为客服 AI 按钮时相邻按钮不偏移',
    type: '数字商品',
    price: 300,
    stock: 10,
    stockMode: 'limited',
    sales: 5,
    imageUrl: '',
    merchant: { id: 88, name: '墨缘精选商家', verified: true },
    offers: [{ id: 4201, name: '标准版', price: 300, stock: 10, stockMode: 'limited', status: 'active' }],
    availability: { status: 'available' },
  }

  for (const vp of [
    { name: 'desktop', width: 1280, height: 800, ctaTestId: 'desktop-buy-cta' },
    { name: 'tablet', width: 820, height: 900, ctaTestId: 'inflow-buy-cta' },
  ] as const) {
    let releaseEntry!: () => void
    const entryGate = new Promise<void>((resolve) => {
      releaseEntry = resolve
    })

    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.route('**/api/**', async (route) => {
      const p = new URL(route.request().url()).pathname
      if (!p.startsWith('/api/')) return route.fallback()
      if (p === '/api/config/registry') return route.fulfill({ json: { productTypes: [], productCategories: [], capabilities: {} } })
      if (p === '/api/announcements' || p === '/api/orders') return route.fulfill({ json: [] })
      if (p === '/api/products/42') return route.fulfill({ json: merchantProduct })
      if (p === '/api/products/42/reviews') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } })
      if (p === '/api/product-templates') return route.fulfill({ json: { templates: [] } })
      if (p === '/api/products/42/recommendations') return route.fulfill({ json: { items: [], tracking: null } })
      if (p === '/api/pre-sales/entry') {
        await entryGate
        return route.fulfill({
          json: {
            available: true,
            merchantId: 88,
            merchantName: '墨缘精选商家',
            serviceHoursText: '每日 09:00-23:00',
            aiEnabled: true,
            aiDisclosureVersion: '1.2',
            requiresLogin: true,
            requiresEmailVerification: false,
            canStart: false,
            existingConversationNo: null,
          },
        })
      }
      return route.fulfill({ status: 404, json: { error: { message: 'isolated UI fixture' } } })
    })

    await page.goto('/product/42')
    const skeleton = page.getByTestId('presales-entry-skeleton').first()
    const cta = page.getByTestId(vp.ctaTestId)
    await expect(skeleton).toBeVisible()
    await expect(cta).toBeVisible()
    const beforeCta = await cta.boundingBox()
    const beforeSkel = await skeleton.boundingBox()
    expect(beforeCta, `${vp.name}: CTA box before`).not.toBeNull()
    expect(beforeSkel, `${vp.name}: skeleton box before`).not.toBeNull()

    releaseEntry()

    const csBtn = page.getByTestId('presales-entry-button').first()
    await expect(csBtn).toBeVisible()
    await expect(csBtn).toContainText('客服')
    await expect(csBtn).toContainText('AI')
    const afterCta = await cta.boundingBox()
    const afterBtn = await csBtn.boundingBox()
    expect(afterCta, `${vp.name}: CTA box after`).not.toBeNull()
    expect(afterBtn, `${vp.name}: button box after`).not.toBeNull()

    expect(Math.abs(beforeSkel!.width - afterBtn!.width), `${vp.name}: skeleton vs button width`).toBeLessThanOrEqual(1)
    expect(Math.abs(beforeCta!.x - afterCta!.x), `${vp.name}: adjacent CTA x shift`).toBeLessThanOrEqual(1)
  }

  // R2-06: ShopPage existing-conversation button ("继续售前咨询") matches skeleton width with <= 1px shift.
  let releaseShopEntry!: () => void
  const shopEntryGate = new Promise<void>((resolve) => {
    releaseShopEntry = resolve
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname
    if (!p.startsWith('/api/')) return route.fallback()
    if (p === '/api/config/registry') return route.fulfill({ json: { productTypes: [], productCategories: [], capabilities: {} } })
    if (p === '/api/announcements') return route.fulfill({ json: [] })
    if (p === '/api/shops/88/products') {
      return route.fulfill({
        json: {
          shop: { id: 88, name: '墨缘精选商家', description: '店铺页入口宽度稳定校验' },
          items: [],
          nextCursor: null,
          hasMore: false,
        },
      })
    }
    if (p === '/api/pre-sales/entry') {
      await shopEntryGate
      return route.fulfill({
        json: {
          available: true,
          merchantId: 88,
          merchantName: '墨缘精选商家',
          serviceHoursText: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          requiresLogin: false,
          requiresEmailVerification: false,
          canStart: true,
          existingConversationNo: 'MNPS-EXIST-SHOP-1',
        },
      })
    }
    return route.fulfill({ status: 404, json: { error: { message: 'isolated UI fixture' } } })
  })
  await page.goto('/shops/88')
  const shopSkel = page.getByTestId('presales-entry-skeleton')
  await expect(shopSkel).toBeVisible()
  const shopSkelBox = await shopSkel.boundingBox()
  expect(shopSkelBox, 'shop: skeleton box').not.toBeNull()
  releaseShopEntry()
  const shopBtn = page.getByTestId('presales-entry-button')
  await expect(shopBtn).toBeVisible()
  await expect(shopBtn).toHaveText('继续售前咨询')
  const shopBtnBox = await shopBtn.boundingBox()
  expect(shopBtnBox, 'shop: button box').not.toBeNull()
  expect(Math.abs(shopSkelBox!.width - shopBtnBox!.width), 'R2-06: shop skeleton vs 继续售前咨询 width').toBeLessThanOrEqual(1)
})
