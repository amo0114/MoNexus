import { expect, test, type Page } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
})

const TEST_USER = {
  id: 9_901,
  email: 'mobile-chrome@example.test',
  nickname: '移动端测试',
  role: 'user' as const,
  status: 'active',
  points: 1_280,
  emailVerified: '2026-01-01T00:00:00.000Z',
  merchant: null,
}

const TEST_ADMIN = {
  ...TEST_USER,
  id: 9_902,
  email: 'mobile-admin-chrome@example.test',
  nickname: '移动端管理员',
  role: 'admin' as const,
}

async function mockStoreSearchApis(page: Page) {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url())
    if (!pathname.startsWith('/api/')) return route.fallback()
    if (pathname === '/api/config/registry') return route.fulfill({ json: {
      productTypes: ['网络节点', '共享账号', '充值卡密', '邀请码'].map((value) => ({ value, label: value })),
      capabilities: {},
    } })
    if (pathname === '/api/announcements') return route.fulfill({ json: [] })
    if (pathname === '/api/products') return route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } })
    if (pathname === '/api/products/1') {
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
}

test('search morph preserves the navbar lane and completes both directions', async ({ page }) => {
  await mockStoreSearchApis(page)
  await page.goto('/')
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.style.height = '1500px'
    document.body.append(spacer)
  })
  const shell = page.getByTestId('navbar-shell')
  const navbar = page.getByTestId('app-navbar')
  const panel = page.getByTestId('mobile-search-island')
  const trigger = page.getByRole('button', { name: '搜索', exact: true })
  const inlineSearch = page.getByRole('main').getByRole('textbox', { name: '搜索商品' })
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(shell).toHaveAttribute('data-chrome', 'expanded')
    await expect(inlineSearch).toBeVisible()
    await expect(trigger).toBeHidden()
    await expect(navbar).toHaveCSS('backdrop-filter', 'none')
    await expect(navbar).toHaveCSS('background-color', /^rgb\(/)
    await page.evaluate(() => window.scrollTo(0, 150))
    await expect(shell).toHaveAttribute('data-chrome', 'compact')
    await expect(trigger).toBeVisible()
    await page.waitForTimeout(400)
    const height = (await navbar.boundingBox())!.height
    await trigger.click()
    await expect(panel).toHaveAttribute('data-open', 'true')
    const input = panel.getByRole('textbox', { name: '搜索商品' })
    await expect(input).toBeFocused()
    await expect(panel.locator('.mobile-search-surface')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)')
    expect((await navbar.boundingBox())!.height).toBe(height)
    const box = (await panel.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(await input.evaluate((element) => getComputedStyle(element).transform)).toBe('none')
    await panel.getByRole('button', { name: '取消搜索' }).click()
    await expect(panel).toHaveAttribute('data-closing', 'true')
    await expect(panel.locator('.mobile-search-content')).toHaveAttribute('inert', '')
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    expect((await navbar.boundingBox())!.height).toBe(height)
    // Backdrop dismissal takes the same exit path from the compact navbar.
    await trigger.click()
    await page.mouse.click(4, 220)
    await expect(panel).toHaveCount(0)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await trigger.click()
  await expect(panel.locator('.mobile-search-surface')).toHaveCSS('transition-duration', '0s')
  // Changing the query resets the Store scroll and removes the navbar trigger.
  await panel.getByRole('textbox', { name: '搜索商品' }).fill('三国')
  await expect(shell).toHaveAttribute('data-chrome', 'expanded')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeHidden()
  await expect(inlineSearch).toBeFocused()
  await expect(inlineSearch).toHaveValue('三国')
})

test('browser Back removes the open search island and backdrop on the destination route', async ({ page }) => {
  await mockStoreSearchApis(page)
  await page.goto('/product/1')
  const brand = page.getByRole('button', { name: 'MoNexus 首页' })
  await brand.click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('main').getByRole('textbox', { name: '搜索商品' })).toBeVisible()
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.style.height = '1000px'
    document.body.append(spacer)
    window.scrollTo(0, 100)
  })
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  const panel = page.getByTestId('mobile-search-island')
  const backdrop = page.locator('.mobile-search-backdrop')
  await expect(panel).toHaveAttribute('data-open', 'true')
  await expect(backdrop).toHaveCount(1)

  // Keep the closing timer frozen so animated dismissal cannot satisfy these assertions.
  await page.clock.install()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.goBack()
  await expect(page).toHaveURL(/\/product\/1$/)
  await expect(panel).toHaveCount(0)
  await expect(backdrop).toHaveCount(0)
  await page.clock.runFor(400)
  await expect(brand).not.toBeFocused()
})

async function mockBuyerChrome(page: Page, buyer = TEST_USER) {
  // This is a chrome test, not an authentication/API test. Keep it isolated
  // from the shared local API rate limiter while exercising the real Profile
  // actions that call showToast.
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url())
    // The Vite source tree also contains /src/api/*.ts modules. Let those
    // through; only browser requests to the backend API are mocked here.
    if (!pathname.startsWith('/api/')) return route.fallback()
    const method = route.request().method()

    if (pathname === '/api/auth/me') return route.fulfill({ json: buyer })
    if (pathname === '/api/products') return route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } })
    if (pathname === '/api/announcements') return route.fulfill({ json: [] })
    if (pathname === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } })
    if (pathname === '/api/notifications') {
      return route.fulfill({ json: { notifications: [], nextCursor: null, hasMore: false } })
    }
    if (pathname === '/api/orders/page') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10, counts: { all: 0, active: 0, delivered: 0, done: 0 } } })
    if (pathname === '/api/orders') return route.fulfill({ json: [] })
    if (pathname === '/api/orders/attention-count') return route.fulfill({ json: { count: 0 } })
    if (pathname === '/api/points/checkin/status') return route.fulfill({ json: { hasCheckedIn: false } })
    if (pathname === '/api/points/checkin' && method === 'POST') {
      return route.fulfill({ json: { balanceAfter: 1330, baseReward: 40, bonusReward: 10, totalReward: 50 } })
    }
    if (pathname === '/api/points/tier') {
      return route.fulfill({
        json: {
          tier: 'bronze', label: '青铜', tone: 'neutral', lifetimeEarnedPoints: 0, bonusBps: 0,
          thresholds: { silver: 100, gold: 500, platinum: 1_000 }, nextTier: 'silver', pointsToNextTier: 100,
        },
      })
    }
    if (pathname === '/api/config/registry') {
      return route.fulfill({
        json: {
          productTypes: [], deliveryModes: [], orderStatuses: [], settlementStatuses: [],
          pagination: { defaultPageSize: 20, maxPageSize: 100 }, inventory: { lowStockThreshold: 5 },
          memberTiers: [], memberTierThresholds: { silver: 100, gold: 500, platinum: 1_000 },
          memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
        },
      })
    }
    if (pathname === '/api/invites/me') {
      return route.fulfill({ json: { eligible: false, reason: 'not_verified', quota: null, codes: [] } })
    }
    if (pathname === '/api/auth/sessions') return route.fulfill({ json: { items: [] } })
    // SPEC-CHAT-BOT-001: ProfilePage mounts ChatBindCard, which reads its
    // binding status on mount. Stub it so this fixture stays self-contained
    // instead of falling through to the catch-all 404 below.
    if (pathname === '/api/points/chat-bind/status') {
      return route.fulfill({ json: { bound: false, platform: null, platformId: null, boundAt: null } })
    }

    return route.fulfill({ status: 404, json: { error: { message: 'not mocked' } } })
  })

  await page.addInitScript(({ user, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user, accessToken, isLoggedIn: true },
      version: 0,
    }))
  }, { user: buyer, accessToken: createMockAccessToken(buyer) })
}

test('mobile dock reaches buyer orders, preserves the deep link on Back, and returns Home', async ({ page }) => {
  await mockBuyerChrome(page)
  await page.goto('/')
  const ordersTab = page.getByTestId('tab-bar-orders')
  await ordersTab.tap()
  await expect(page).toHaveURL(/\/orders$/)
  await expect(page.getByTestId('orders-page')).toBeVisible()
  await page.goto('/orders?tab=active')
  await expect(ordersTab).toHaveAttribute('aria-selected', 'true')
  await ordersTab.tap()
  await expect(page).toHaveURL(/\/orders\?tab=active$/)
  await expect(page.getByTestId('orders-page')).toBeVisible()
  await page.getByTestId('tab-bar-profile').tap()
  await expect(page).toHaveURL(/\/profile$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/orders\?tab=active$/)
  await expect(page.getByTestId('orders-page')).toBeVisible()
  await page.getByTestId('bottom-tab-bar').getByRole('tab', { name: '首页' }).tap()
  await expect(page).toHaveURL(/\/$/)
})

for (const [height, top, bottom] of [[780, 0, 0], [844, 44, 34]]) {
  test('recharge preset receives the tap above the mobile dock at ' + height + 'px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const buyer = { ...TEST_USER, generalPoints: 700, checkinPoints: 580, checkinDeductMaxBps: 2000 }
    await mockBuyerChrome(page, buyer)
    await page.route(/\/api\/recharge\/config\?currency=CNY$/, route => route.fulfill({ json: {
      currency: 'CNY', mode: 'sandbox', pricePolicyId: '1', pricePolicyCode: 'test',
      minAmountMinor: '100', maxAmountMinor: '99900', amountStepMinor: '100',
      dailyLimitMinor: '99900', monthlyLimitMinor: '999900',
      dailyRemainingMinor: '99900', monthlyRemainingMinor: '999900',
      suggestedAmounts: [1000, 3000, 5000, 10000].map((amount, i) => ({ amountMinor: String(amount), sortOrder: i + 1 })),
      providers: [{ provider: 'simulator', paymentMethods: [{
        paymentMethod: 'card', actionTypes: ['none'], supportsBuyerApprovalCapture: false,
        minimumAmountMinor: '100', maximumAmountMinor: '99900',
      }] }],
    } }))
    const checkout = '/recharge?returnTo=%2Fproduct%2F1%3FofferId%3D12'
    await page.goto(checkout)
    await page.evaluate(([top, bottom]) => {
      document.documentElement.style.setProperty('--safe-top', top + 'px')
      document.documentElement.style.setProperty('--safe-bottom', bottom + 'px')
    }, [top, bottom])

    const preset = page.getByTestId('recharge-suggested-10000')
    await expect(preset).toBeEnabled()
    await expect(preset).toBeInViewport({ ratio: 0.99 })
    // Locator.tap() auto-scrolls and can mask an overlapping fixed element.
    const box = (await preset.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByTestId('recharge-amount-custom')).toHaveValue('100.00')
    await expect(page).toHaveURL(checkout)

    const dock = page.getByTestId('bottom-tab-bar')
    await dock.getByRole('tab', { name: '首页' }).tap()
    await expect(page).toHaveURL(/\/$/)
    await expect(dock).toHaveCSS('position', 'fixed')
  })
}

test('mobile chrome morphs into an island and keeps banners attached', async ({ page }) => {
  await mockBuyerChrome(page)
  await page.goto('/profile')

  const navbar = page.getByTestId('app-navbar')
  const shell = page.getByTestId('navbar-shell')
  await expect(navbar).toBeVisible()

  // The compact transition must stay off the mobile backdrop-filter path and
  // narrow only the shell. A broad `transition: all` plus a blur over a
  // scrolling surface was the source of the production frame drops.
  const mobileChrome = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>('[data-testid="app-navbar"]')
    const navbarShell = document.querySelector<HTMLElement>('[data-testid="navbar-shell"]')
    if (!nav || !navbarShell) return null
    return {
      navBackdrop: getComputedStyle(nav).backdropFilter,
      shellBackdrop: getComputedStyle(navbarShell).backdropFilter,
      shellTransition: getComputedStyle(navbarShell).transitionProperty,
    }
  })
  expect(mobileChrome).not.toBeNull()
  expect(mobileChrome!.navBackdrop).toBe('none')
  expect(mobileChrome!.shellBackdrop).toBe('none')
  expect(mobileChrome!.shellTransition).toContain('max-width')
  expect(mobileChrome!.shellTransition).not.toBe('all')

  await page.addStyleTag({
    content: '*, *::before, *::after { animation: none !important; transition: none !important; }',
  })

  // Ensure the page can scroll even when the local fixture has few products.
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.style.height = '1000px'
    spacer.dataset.testSpacer = 'mobile-chrome'
    document.body.append(spacer)
    window.scrollTo(0, 100)
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(44)
  await page.waitForTimeout(400)

  const compactShell = await shell.boundingBox()
  expect(compactShell).not.toBeNull()
  // A 390px viewport should not leave a near-full-width rounded header.
  expect(compactShell!.width).toBeLessThan(350)
  // 18.5rem is also the complete 320px viewport content width. Keep every
  // existing 40px mobile target inside it rather than trading jank for an
  // overflowed island on the narrowest supported phones.
  expect(await shell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)

  // A real check-in action is absorbed by the island, not rendered as a
  // second top banner. The request is mocked solely to keep the E2E fixture
  // independent from the shared local check-in state.
  await page.getByRole('button', { name: '签到打卡' }).click()
  await expect(shell.getByTestId('action-island-notice')).toContainText('签到成功 +50 纽粒')
  await expect(shell.getByTestId('action-island-notice')).toContainText('基础 +40 · 等级加成 +10')
  await expect(shell.getByRole('button', { name: '查看积分流水' })).toBeVisible()
  await expect(page.locator('[data-toast-card]')).toHaveCount(0)
  await shell.getByRole('button', { name: '收起通知' }).click()
  await expect(shell.getByTestId('action-island-notice')).toHaveCount(0)

  // Nickname validation exercises the actual mobile feedback path.
  await page.getByRole('tab', { name: '账号设置' }).click()
  await page.getByTestId('nickname-edit').scrollIntoViewIfNeeded()
  await page.getByTestId('nickname-edit').click()
  await page.getByTestId('nickname-input').fill('')
  const measureLane = () => page.evaluate(() => ({
    navbarHeight: document.querySelector('[data-testid="app-navbar"]')!.getBoundingClientRect().height,
    mainOrigin: document.querySelector('main')!.getBoundingClientRect().top + window.scrollY,
  }))
  const before = await measureLane()
  await page.clock.install()
  await page.getByTestId('nickname-save').click()

  await expect(shell.getByRole('alert').filter({ hasText: '昵称需为 1-20 个字符' })).toHaveCount(1)
  const feedback = shell.getByTestId('feedback-island-notice')
  await expect(feedback).toContainText('昵称需为 1-20 个字符')
  await expect(page.locator('[data-toast-card]')).toHaveCount(0)
  expect(await measureLane()).toEqual(before)

  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
  await feedback.getByRole('button', { name: '关闭提示' }).evaluate((button: HTMLButtonElement) => button.click())
  const defaultContent = shell.locator('.navbar-default-content')
  await expect(shell.locator('.feedback-island-layer')).toHaveAttribute('data-open', 'false')
  await page.clock.runFor(219)
  await expect(shell).toHaveAttribute('data-feedback-open', 'true')
  await expect(defaultContent).toHaveAttribute('inert', '')
  await page.clock.runFor(1)
  await expect(feedback).toHaveCount(0)
  await expect(shell).toHaveAttribute('data-feedback-open', 'false')
  await expect(defaultContent).not.toHaveAttribute('inert', '')
})

test('mobile admin has a direct leaderboard tab', async ({ page }) => {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url())
    if (!pathname.startsWith('/api/')) return route.fallback()

    if (pathname === '/api/auth/me') return route.fulfill({ json: TEST_ADMIN })
    if (pathname === '/api/announcements') return route.fulfill({ json: [] })
    if (pathname === '/api/config/registry') {
      return route.fulfill({
        json: {
          productTypes: [], deliveryModes: [], orderStatuses: [], settlementStatuses: [],
          pagination: { defaultPageSize: 20, maxPageSize: 100 }, inventory: { lowStockThreshold: 5 },
          memberTiers: [], memberTierThresholds: { silver: 100, gold: 500, platinum: 1_000 },
          memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
        },
      })
    }
    if (pathname === '/api/leaderboard') {
      return route.fulfill({
        json: {
          scope: 'total', periodKey: 'ALL', periodLabel: '全部', dataThrough: null,
          updatedAt: null, top: [], me: null,
        },
      })
    }
    return route.fulfill({ status: 404, json: { error: { message: 'not mocked' } } })
  })

  await page.addInitScript(({ user, accessToken }) => {
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user, accessToken, isLoggedIn: true },
      version: 0,
    }))
  }, { user: TEST_ADMIN, accessToken: createMockAccessToken(TEST_ADMIN) })
  await page.goto('/leaderboard')

  const tab = page.getByTestId('tab-bar-leaderboard')
  await expect(tab).toBeVisible()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('bottom-tab-bar').getByRole('tab')).toHaveCount(4)
})

test('mobile leaderboard keeps my rank above the dock through animated entrance and scrolling', async ({ page }) => {
  // Leave animations enabled: a transformed ancestor makes a fixed child scroll with the list.
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await mockBuyerChrome(page)
  await page.route((url) => url.pathname === '/api/leaderboard', (route) => route.fulfill({ json: {
    scope: 'total', periodKey: 'ALL', periodLabel: '全部', dataThrough: null, updatedAt: null,
    top: Array.from({ length: 24 }, (_, i) => ({
      rank: i + 1, displayName: `选手${i + 1}`, points: 1000 - i, isMe: false,
      avatarUrl: '/assets/avatars/three-kingdoms/v2.3/wei-cao-cao.webp',
    })),
    me: { rank: 57, points: 80 },
  } }))
  await page.goto('/leaderboard')
  const rank = page.getByTestId('leaderboard-me')
  const dock = page.getByTestId('bottom-tab-bar')
  const bottomGap = () => rank.evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom)
  const expectRankVisible = async () => {
    await expect(rank).not.toHaveAttribute('data-hidden', 'true')
    await expect(rank).not.toHaveAttribute('aria-hidden', 'true')
    await expect(rank).toHaveCSS('opacity', '1')
    await expect(rank).toBeInViewport({ ratio: 0.99 })
  }
  await expectRankVisible()
  const initialGap = await bottomGap()
  const dockGap = await dock.evaluate((el) => window.innerHeight - el.getBoundingClientRect().top)
  expect(initialGap).toBeGreaterThanOrEqual(dockGap - 1)

  await page.evaluate(() => window.scrollTo(0, 260))
  await expect(dock).toHaveAttribute('data-hidden', 'true')
  await expect.poll(bottomGap).toBeLessThan(20)
  await expectRankVisible()
  await page.evaluate(() => window.scrollTo(0, 520))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
  await expect.poll(bottomGap).toBeLessThan(20)
  await expectRankVisible()

  // Keep a non-zero scroll offset: returning to the page top would miss a misplaced anchor.
  await page.evaluate(() => window.scrollTo(0, 320))
  await expect(dock).not.toHaveAttribute('data-hidden', 'true')
  await expect.poll(bottomGap).toBeCloseTo(initialGap, 0)
  await expectRankVisible()
})

for (const failure of ['missing-page', 'expired-cursor', 'changed-order', 'repeated-expiry', 'expired-offline', 'removed', 'empty', 'cached-removed', 'cached-offline'] as const) {
  test('mobile restores the deep storefront anchor after ' + failure, async ({ page }) => {
    const selected = 7_145
    const cached = failure === 'cached-removed' || failure === 'cached-offline'
    const ids = Array.from({ length: 240 }, (_, i) => 7_001 + i)
    let returning = false
    let blocked = true
    let expired = false
    const calls: Array<{ page: number; scope: string | null; stock: string | null; sort: string | null; returning: boolean }> = []
    const product = (id: number) => ({
      id, name: '续逛样本 ' + id, type: '账号', price: 20, stock: 10, stockMode: 'limited',
      status: 'active', visibility: 'public', offers: [{ id: id * 10, name: '月卡', price: 20, stock: 10, stockMode: 'limited', status: 'active' }],
    })
    await mockBuyerChrome(page)
    await page.route((url) => /^\/api\/products\/\d+$/.test(url.pathname), (route) =>
      route.fulfill({ json: product(selected) }))
    let summaryChecks = 0
    await page.route((url) => url.pathname === '/api/products/summaries', async (route) => {
      expect(new URL(route.request().url()).searchParams.get('ids')).toBe(String(selected))
      summaryChecks++
      if (failure === 'cached-offline') return route.abort('internetdisconnected')
      return route.fulfill({ json: { items: [] } })
    })
    await page.route((url) => url.pathname === '/api/products', async (route) => {
      const params = new URL(route.request().url()).searchParams
      const n = Number(params.get('cursor')?.split('-').at(-1) || '1')
      calls.push({ page: n, scope: params.get('sellerScope'), stock: params.get('inStock'), sort: params.get('sort'), returning })
      if (returning && failure === 'empty') return route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } })
      if (returning && failure === 'expired-offline' && n === 1 && expired && blocked) return route.abort('internetdisconnected')
      if (returning && n === 3) {
        if (failure === 'repeated-expiry' && blocked) {
          return route.fulfill({ status: 409, json: { error: { code: 'PRODUCT_CURSOR_EXPIRED' } } })
        }
        if (failure === 'missing-page' && blocked) return route.abort('internetdisconnected')
        if ((failure === 'expired-cursor' || failure === 'expired-offline') && !expired) {
          expired = true
          return route.fulfill({ status: 409, json: { error: { code: 'PRODUCT_CURSOR_EXPIRED' } } })
        }
      }
      const remaining = ids.filter((id) => id !== selected)
      const items = returning && failure === 'changed-order'
        ? [...remaining.slice(0, 64), selected, ...remaining.slice(64)]
        : returning && failure === 'removed' ? remaining : ids
      return route.fulfill({ json: {
        items: items.slice((n - 1) * 60, n * 60).map(product), nextCursor: n < 4 ? 'cursor-' + (n + 1) : null, hasMore: n < 4,
      } })
    })
    await page.goto('/')
    await page.getByTestId('store-filter-instock').tap()
    const expectedScope = cached ? null : 'merchant'
    if (failure === 'expired-offline') {
      await page.getByTestId('store-sort-select').tap()
      await page.getByRole('option', { name: '积分从低到高' }).tap()
      await expect.poll(() => calls.at(-1)?.sort).toBe('price_asc')
    }
    if (!cached) {
      await page.getByTestId('store-filter-more').tap()
      await page.getByTestId('store-filter-seller-merchant').tap()
      await page.getByRole('button', { name: '完成', exact: true }).tap()
      // Radix restores focus after the exit animation. Scrolling sooner can snap WebKit back to the toolbar.
      await expect(page.getByTestId('store-filter-more')).toBeFocused()
      await expect.poll(() => calls.at(-1)?.scope).toBe('merchant')
    }
    await expect.poll(() => calls.at(-1)?.stock).toBe('true')
    const card = (id: number) => page.getByTestId('store-product-card-' + id)
    const grid = await card(7_001).evaluate((el) => {
      const items = el.parentElement!.parentElement!
      return {
        top: items.parentElement!.getBoundingClientRect().top + scrollY,
        row: items.children[2].getBoundingClientRect().top - items.children[0].getBoundingClientRect().top,
      }
    })
    const goToCard = async (id: number) => {
      await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), grid.top + Math.floor((id - 7_001) / 2) * grid.row - 220)
    }
    for (const next of [2, 3]) {
      // Wait for content as well as the request before moving the scroll sentinel.
      await page.waitForFunction((height) => document.documentElement.scrollHeight >= height, (next - 1) * 30 * grid.row)
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
      await expect.poll(() => calls.some((r) => r.scope === expectedScope && r.stock === 'true' && r.page === next)).toBe(true)
      await page.waitForFunction((height) => document.documentElement.scrollHeight >= height, next * 30 * grid.row)
    }
    await goToCard(selected)
    await expect(card(selected)).toBeInViewport({ ratio: 0.5 })
    await page.getByTestId('store-product-link-' + selected).tap()
    await expect(page).toHaveURL(new RegExp('/product/' + selected))
    await expect(page.getByTestId('mobile-buy-bar')).toBeVisible()
    returning = true
    await page.goBack({ waitUntil: 'commit' })
    if (cached) await expect.poll(() => summaryChecks).toBe(1)
    if (failure === 'cached-offline') {
      await expect(card(selected)).toBeInViewport({ ratio: 0.5 })
      return
    }
    if (failure === 'removed' || failure === 'empty' || failure === 'cached-removed') {
      await expect(page.getByText('暂时找不到刚才的商品，已保留筛选条件。', { exact: true }).first()).toBeVisible()
      await expect(card(selected)).toHaveCount(0)
      await expect(page.getByTestId('store-filter-instock')).toHaveAttribute('aria-pressed', 'true')
      expect(calls.filter(r => r.returning).length).toBeLessThanOrEqual(4)
      return
    }
    if (failure === 'expired-offline') {
      const retry = page.getByTestId('store-load-error').getByRole('button')
      await expect(retry).toBeVisible()
      blocked = false
      await retry.tap()
    }
    if (failure === 'missing-page' || failure === 'repeated-expiry') {
      const retry = page.getByTestId('store-resume-retry')
      await expect(retry).toBeInViewport()
      if (failure === 'repeated-expiry') {
        expect(calls.filter(r => r.returning && r.page === 1)).toHaveLength(2)
      }
      blocked = false
      await retry.tap()
    }
    await expect(card(selected)).toBeInViewport({ ratio: 0.5 })
    await expect(page.getByTestId('store-filter-instock')).toHaveAttribute('aria-pressed', 'true')
    const restoreCalls = calls.filter((r) => r.returning)
    expect(restoreCalls.length).toBeGreaterThan(1)
    expect(restoreCalls.every((r) => r.scope === expectedScope && r.stock === 'true')).toBe(true)
    if (failure === 'expired-offline') {
      expect(restoreCalls.every(r => r.sort === 'price_asc')).toBe(true)
      await expect(page.getByTestId('store-sort-select')).toHaveAccessibleName('商品排序：积分从低到高')
    }
    if (failure === 'expired-cursor') {
      expect(expired).toBe(true)
      expect(restoreCalls.filter((r) => r.page === 1)).toHaveLength(2)
    }
  })
}

test.describe('official mobile storefront cover', () => {
  test.use({ deviceScaleFactor: 3 })
  for (const broken of [false, true]) {
    test(broken ? 'retries the original when the preset thumbnail fails' : 'only requests the selected preset thumbnail', async ({ page }) => {
      await mockBuyerChrome(page)
      await page.addInitScript(() => localStorage.setItem('theme', 'light'))
      const original = '/assets/presets/v4/preset_recharge_card.webp'
      const thumbnail = '/assets/preset-thumbnails/640/v4/preset_recharge_card.webp'
      const requests: string[] = []
      await page.route(url => [original, thumbnail].includes(url.pathname), route => {
        const path = new URL(route.request().url()).pathname
        requests.push(path)
        return broken && path === thumbnail ? route.abort() : route.continue()
      })
      await page.route(url => url.pathname === '/api/products', route => route.fulfill({ json: {
        items: [{ id: 708, name: '预设封面', type: '账号', price: 20, stock: 10, imageUrl: original }],
        nextCursor: null, hasMore: false,
      } }))
      await page.goto('/')
      const cover = page.getByTestId('store-product-image-708')
      await expect.poll(() => cover.evaluate((img: HTMLImageElement) =>
        img.complete && img.naturalWidth > 0 && new URL(img.currentSrc).pathname,
      )).toBe(broken ? original : thumbnail)
      expect(requests).toEqual(broken ? [thumbnail, original] : [thumbnail])
    })
  }
})
