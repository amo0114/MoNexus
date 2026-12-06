import { expect, test, type Page } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'

const adminAccessToken = createMockAccessToken({ id: 1, role: 'admin' })

async function setupAdminMocks(page: Page, options?: { supportPending?: number }) {
  // Intercept auth and admin endpoints to ensure deterministic execution
  // Mocked pre-governance backend: capabilities absent, legacy tabs stay available.
  await page.route('**/api/admin/capabilities', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', json: { error: { code: 'NOT_FOUND', message: 'not found' } } }),
  )
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { id: 1, email: 'admin@moyuan.net', role: 'admin', nickname: '系统管理员' },
    }),
  )
  await page.route('**/api/auth/refresh', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { accessToken: adminAccessToken },
    }),
  )
  await page.route('**/api/config/registry', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: {
        productTypes: [],
        deliveryModes: [],
        orderStatuses: [],
        settlementStatuses: [],
        pagination: { defaultPageSize: 20, maxPageSize: 100 },
        inventory: { lowStockThreshold: 5 },
        memberTiers: [],
        memberTierThresholds: { silver: 100, gold: 500, platinum: 1000 },
        memberTierBonusBps: { bronze: 0, silver: 0, gold: 0, platinum: 0 },
      },
    }),
  )
  await page.route('**/api/announcements', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: [] }),
  )
  await page.route('**/api/notifications/unread-count', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', json: { count: 0 } }),
  )
  await page.route('**/api/admin/support-tickets/summary', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { unassigned: options?.supportPending ?? 0, overdue: 0 },
    }),
  )
  await page.route('**/api/admin/stats', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { users: 10, orders: 20, totalPoints: 100 },
    }),
  )
  await page.route('**/api/admin/reports/offers', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { items: [] },
    }),
  )
  await page.route('**/api/admin/merchants**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { items: [], total: 0, page: 1, pageSize: 20 },
    }),
  )
  await page.route('**/api/admin/backups**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { items: [] },
    }),
  )

  // Seed admin auth state in browser storage using the app's zustand persist key
  await page.addInitScript((accessToken) => {
    localStorage.setItem(
      'monexus-auth',
      JSON.stringify({
        state: {
          user: { id: 1, email: 'admin@moyuan.net', role: 'admin', nickname: '系统管理员' },
          isLoggedIn: true,
          accessToken,
        },
        version: 0,
      }),
    )
  }, adminAccessToken)
}

test.describe('Admin Grouped Navigation Mobile Verification @375px', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('375px mobile viewport: verifies breakpoint, mobile trigger, drawer visibility, scroll lock, and touch targets', async ({
    page,
  }) => {
    await setupAdminMocks(page)
    await page.goto('/admin')

    // 1. Breakpoint verification: desktop nav is hidden, mobile trigger is visible
    const desktopNav = page.locator('nav[aria-label="管理后台导航"]')
    await expect(desktopNav).toBeHidden()

    const trigger = page.getByTestId('admin-mobile-nav-trigger')
    await expect(trigger).toBeVisible()
    await expect(trigger).toContainText('业务概览')
    await expect(trigger).toContainText('数据仪表盘')

    // 2. Open drawer and verify drawer visibility
    await trigger.click()
    const drawer = page.getByTestId('admin-mobile-nav-drawer')
    await expect(drawer).toBeVisible()

    // 3. Body scroll lock verification: Radix Dialog applies data-scroll-locked attribute
    const body = page.locator('body')
    await expect(body).toHaveAttribute('data-scroll-locked', '1')

    // 4. Verify all 5 groups exist in mobile drawer
    await expect(drawer.getByText('业务概览')).toBeVisible()
    await expect(drawer.getByText('商家与结算')).toBeVisible()
    await expect(drawer.getByText('商品与交付')).toBeVisible()
    await expect(drawer.getByText('用户与风控')).toBeVisible()
    await expect(drawer.getByText('系统与运维')).toBeVisible()

    // 5. Verify touch targets meet minimum 44px
    const merchantBtn = page.getByTestId('admin-mobile-nav-item-merchants')
    await expect(merchantBtn).toBeVisible()
    const box = await merchantBtn.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)

    // 6. Select an item in the drawer: drawer closes, scroll lock released, trigger updates
    await merchantBtn.click()
    await expect(drawer).toBeHidden()
    await expect.poll(() => body.getAttribute('data-scroll-locked')).toBeNull()
    await expect(trigger).toContainText('商家与结算')
    await expect(trigger).toContainText('商家管理')
  })

  test('375px mobile scroll: in-flow trigger scrolls away cleanly, island entry opens drawer without scroll jump on cancel, and resets scroll on panel switch', async ({
    page,
  }) => {
    await setupAdminMocks(page, { supportPending: 2 })
    await page.goto('/admin')

    const trigger = page.getByTestId('admin-mobile-nav-trigger')
    const islandTrigger = page.getByTestId('admin-island-nav-trigger')
    const navbar = page.getByTestId('app-navbar')
    const shell = page.getByTestId('navbar-shell')
    const body = page.locator('body')

    await expect(trigger).toBeVisible()
    await expect(islandTrigger).toBeHidden()
    await expect(page.getByTestId('admin-mobile-nav-pending-dot')).toBeVisible()

    // Ensure trigger wrapper is NOT sticky on <md
    const wrapperPosition = await trigger.evaluate((el) => getComputedStyle(el.parentElement!).position)
    expect(wrapperPosition).toBe('static')

    // Ensure enough vertical scroll height to test deep scrolling (>200px)
    await page.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.style.minHeight = '1600px'
    })

    // Scroll down past compact threshold (>120px)
    await page.evaluate(() => window.scrollTo(0, 220))
    await expect(navbar).toHaveAttribute('data-chrome', 'compact')
    await expect(islandTrigger).toBeVisible()
    await expect(page.getByTestId('admin-island-nav-pending-dot')).toBeVisible()

    // In-flow trigger has scrolled out above the viewport (no sticky bar below transparent top gap)
    const scrolledTriggerBox = await trigger.boundingBox()
    expect(scrolledTriggerBox!.y + scrolledTriggerBox!.height).toBeLessThanOrEqual(0)

    // Island trigger meets >=40px touch target and stays inside navbar-shell
    const islandBox = await islandTrigger.boundingBox()
    const shellBox = await shell.boundingBox()
    expect(islandBox!.width).toBeGreaterThanOrEqual(40)
    expect(islandBox!.height).toBeGreaterThanOrEqual(40)
    expect(islandBox!.x).toBeGreaterThanOrEqual(shellBox!.x)
    expect(islandBox!.x + islandBox!.width).toBeLessThanOrEqual(shellBox!.x + shellBox!.width + 1)

    // Open drawer from island trigger -> modal fades navbar and locks scroll
    await islandTrigger.click()
    const drawer = page.getByTestId('admin-mobile-nav-drawer')
    await expect(drawer).toBeVisible()
    await expect(body).toHaveAttribute('data-scroll-locked', '1')

    // Cancel via Escape -> drawer closes, scroll position does NOT jump back to 0, focus returns to island trigger
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect.poll(() => body.getAttribute('data-scroll-locked')).toBeNull()
    const scrollAfterEscape = await page.evaluate(() => window.scrollY)
    expect(scrollAfterEscape).toBeGreaterThanOrEqual(180)
    await expect.poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    ).toBe('admin-island-nav-trigger')

    // Open again and click the ALREADY active tab -> keeps scroll position
    await islandTrigger.click()
    await expect(drawer).toBeVisible()
    await page.getByTestId('admin-mobile-nav-item-dashboard').click()
    await expect(drawer).toBeHidden()
    await expect.poll(() => body.getAttribute('data-scroll-locked')).toBeNull()
    const scrollAfterSameTab = await page.evaluate(() => window.scrollY)
    expect(scrollAfterSameTab).toBeGreaterThanOrEqual(180)

    // Open again and switch to a DIFFERENT tab -> resets scroll to top, releases scroll lock, inline trigger visible
    await islandTrigger.click()
    await expect(drawer).toBeVisible()
    await page.getByTestId('admin-mobile-nav-item-merchants').click()
    await expect(drawer).toBeHidden()
    await expect.poll(() => body.getAttribute('data-scroll-locked')).toBeNull()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await expect(navbar).toHaveAttribute('data-chrome', 'expanded')
    await expect(islandTrigger).toBeHidden()
    await expect(trigger).toContainText('商家管理')
  })
})

test.describe('Admin Grouped Navigation Ultra-Narrow Verification @320px', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true })

  test('320px mobile viewport: compact island fits M·X + 4 action buttons without clipping or horizontal overflow', async ({
    page,
  }) => {
    await setupAdminMocks(page, { supportPending: 1 })
    await page.goto('/admin')

    const trigger = page.getByTestId('admin-mobile-nav-trigger')
    await expect(trigger).toBeVisible()

    // Check zero horizontal overflow at top
    const overflowTop = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowTop).toBeLessThanOrEqual(0)

    // Switch to a panel with a long name ('数据备份与恢复') and verify no horizontal overflow
    await trigger.click()
    await page.getByTestId('admin-mobile-nav-item-backup').click()
    await expect(page.getByTestId('admin-mobile-nav-drawer')).toBeHidden()
    await expect(trigger).toContainText('数据备份与恢复')
    const overflowLongName = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowLongName).toBeLessThanOrEqual(0)

    // Scroll down into compact island mode
    await page.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.style.minHeight = '1400px'
      window.scrollTo(0, 200)
    })

    const navbar = page.getByTestId('app-navbar')
    const shell = page.getByTestId('navbar-shell')
    const islandTrigger = page.getByTestId('admin-island-nav-trigger')
    await expect(navbar).toHaveAttribute('data-chrome', 'compact')
    await expect(islandTrigger).toBeVisible()

    // Verify zero horizontal overflow in compact state
    const overflowScrolled = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowScrolled).toBeLessThanOrEqual(0)

    // Verify brand + all 4 right-side action buttons fit inside navbar-shell with no clipping or overlap
    const shellBox = (await shell.boundingBox())!
    const brandBox = (await page.getByRole('button', { name: 'MoNexus 首页' }).boundingBox())!
    const backBox = (await page.getByRole('button', { name: '返回商城' }).boundingBox())!
    const islandBox = (await islandTrigger.boundingBox())!
    const bellBox = (await page.getByTestId('announcement-center-mobile-trigger').boundingBox())!
    const menuBox = (await page.getByRole('button', { name: '打开导航菜单' }).boundingBox())!

    expect(shellBox.x).toBeGreaterThanOrEqual(0)
    expect(shellBox.x + shellBox.width).toBeLessThanOrEqual(320.5)

    for (const btnBox of [brandBox, backBox, islandBox, bellBox, menuBox]) {
      expect(btnBox.x).toBeGreaterThanOrEqual(shellBox.x - 0.5)
      expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(shellBox.x + shellBox.width + 0.5)
    }

    // No horizontal overlap between adjacent items in the island pill
    expect(brandBox.x + brandBox.width).toBeLessThanOrEqual(backBox.x + 1)
    expect(backBox.x + backBox.width).toBeLessThanOrEqual(islandBox.x + 1)
    expect(islandBox.x + islandBox.width).toBeLessThanOrEqual(bellBox.x + 1)
    expect(bellBox.x + bellBox.width).toBeLessThanOrEqual(menuBox.x + 1)
  })
})
