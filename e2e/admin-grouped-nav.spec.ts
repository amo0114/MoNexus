import { expect, test, type Page } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'
import { currentAdminCapabilities } from './admin-capabilities-fixtures'

const adminAccessToken = createMockAccessToken({ id: 1, role: 'admin' })

async function setupAdminMocks(
  page: Page,
  options?: {
    supportPending?: number
    notificationUnread?: number
    capabilitiesMode?: 'legacy404' | 'empty' | 'pending'
  },
) {
  // Intercept auth and admin endpoints to ensure deterministic execution
  await page.route('**/api/admin/capabilities', (route) => {
    if (options?.capabilitiesMode === 'pending') {
      return new Promise(() => {})
    }
    if (options?.capabilitiesMode === 'empty') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        json: {
          contractVersion: 'governance-v1',
          permissions: [],
          features: {
            refundReview: false,
            merchantLifecycle: false,
            accountBans: false,
            userDetails: false,
            inventoryTraceability: false,
            exports: false,
            walletIntegrity: false,
          },
          limits: { pageSize: 20, exportRows: 1000, exportBytes: 1048576, exportRetentionSeconds: 3600 },
          optionalFulfillment: { installed: false, mounted: false },
        },
      })
    }
    if (options?.capabilitiesMode === 'legacy404') {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        json: { error: { code: 'NOT_FOUND', message: 'not found' } },
      })
    }
    return route.fulfill({ json: currentAdminCapabilities() })
  })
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
    route.fulfill({ status: 200, contentType: 'application/json', json: { count: options?.notificationUnread ?? 0 } }),
  )
  await page.route('**/api/support/unread-summary', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    }),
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
  await page.route('**/api/admin/reports/offers**', (route) =>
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

  test('legacy capability keeps safe read navigation but does not expose backup or abuse actions', async ({ page }) => {
    await setupAdminMocks(page, { capabilitiesMode: 'legacy404' })
    await page.goto('/admin')
    await page.getByTestId('admin-mobile-nav-trigger').click()
    await expect(page.getByTestId('admin-mobile-nav-item-merchants')).toBeVisible()
    await expect(page.getByTestId('admin-mobile-nav-item-backup')).toHaveCount(0)
    await expect(page.getByTestId('admin-mobile-nav-item-abuse')).toHaveCount(0)
  })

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

  test('375px notification preemption keeps focus on visible navbar-shell and returns to island trigger after notice exits, and xl resize falls back to desktop nav', async ({
    page,
  }) => {
    await setupAdminMocks(page)
    await page.goto('/admin')

    const islandTrigger = page.getByTestId('admin-island-nav-trigger')
    const navbar = page.getByTestId('app-navbar')
    const drawer = page.getByTestId('admin-mobile-nav-drawer')
    await expect(page.getByTestId('admin-mobile-nav-trigger')).toBeVisible()

    await page.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.style.minHeight = '1600px'
      window.scrollTo(0, 220)
    })
    await expect(navbar).toHaveAttribute('data-chrome', 'compact')
    await expect(islandTrigger).toBeVisible()

    // Open drawer from island, trigger a brief island notice while open, then close drawer
    await islandTrigger.click()
    await expect(drawer).toBeVisible()
    await page.evaluate(async () => {
      const { useAppStore } = await import('/src/stores/appStore.ts')
      useAppStore.getState().triggerIslandActivity({
        kind: 'copy',
        title: '已复制编号',
        durationMs: 1200,
      })
    })
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()

    // Focus must NOT move to the off-screen inline trigger; it parks on visible navbar-shell while notice holds inert
    await expect.poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    ).toBe('navbar-shell')
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(180)

    // After the notice clears, focus automatically returns to admin-island-nav-trigger
    await expect.poll(
      () => page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      { timeout: 5_000 },
    ).toBe('admin-island-nav-trigger')

    // Notification arriving AFTER focus is already on admin-island-nav-trigger:
    // parks focus on navbar-shell while inert, lets keyboard users Tab into the notice button without stealing focus back,
    // and restores focus to admin-island-nav-trigger once the notice exits.
    await page.evaluate(async () => {
      const { useAppStore } = await import('/src/stores/appStore.ts')
      useAppStore.getState().triggerIslandActivity({
        kind: 'copy',
        title: '再次复制编号',
        durationMs: 900,
      })
    })
    await expect.poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    ).toBe('navbar-shell')
    await page.keyboard.press('Tab')
    await expect.poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    ).not.toBe('navbar-shell')
    const focusedDuringNotice = await page.evaluate(() => document.activeElement?.closest('[data-testid="navbar-shell"]') !== null)
    expect(focusedDuringNotice).toBe(true)
    // Clicking the focused dismiss button (or letting notice expire) hands focus back to admin-island-nav-trigger
    await page.keyboard.press('Enter')
    await expect.poll(
      () => page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      { timeout: 5_000 },
    ).toBe('admin-island-nav-trigger')

    // Switch to bottom sidebar item ('backup'), scroll again, open drawer, then cross xl into a short 1280x500 viewport:
    // desktop sidebar must scroll to reveal 'backup' before focusing it, and desktop clicks must keep page scrollY.
    await islandTrigger.click()
    await page.getByTestId('admin-mobile-nav-item-backup').click()
    await expect(drawer).toBeHidden()
    await page.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.style.minHeight = '1600px'
      window.scrollTo(0, 220)
    })
    await expect(islandTrigger).toBeVisible()
    await islandTrigger.click()
    await expect(drawer).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 500 })
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect.poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    ).toBe('admin-nav-item-backup')
    const desktopVisibleInNav = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="管理后台导航"]')
      const btn = document.querySelector('[data-testid="admin-nav-item-backup"]')
      if (!nav || !btn) return false
      const nr = nav.getBoundingClientRect()
      const br = btn.getBoundingClientRect()
      return br.top >= nr.top - 1 && br.bottom <= nr.bottom + 1
    })
    expect(desktopVisibleInNav).toBe(true)

    // Desktop sidebar tab switch keeps current page scroll position
    await page.evaluate(() => window.scrollTo(0, 220))
    await page.getByTestId('admin-nav-item-merchants').click()
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(200)
  })
})

test.describe('Admin Grouped Navigation Ultra-Narrow & Responsive Bounds', () => {
  test('320px viewport: mid-animation, 99+ badge, and 200% text zoom stay inside viewport with readable panel name', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true })
    const page = await context.newPage()
    try {
      await setupAdminMocks(page, { supportPending: 1, notificationUnread: 120 })
      await page.goto('/admin')

      const trigger = page.getByTestId('admin-mobile-nav-trigger')
      await expect(trigger).toBeVisible()
      await expect(page.getByTestId('notification-bell-total-count')).toHaveText('99+')

      // Switch to a panel with a long name ('数据备份与恢复') and verify no horizontal overflow
      await trigger.click()
      await page.getByTestId('admin-mobile-nav-item-backup').click()
      await expect(page.getByTestId('admin-mobile-nav-drawer')).toBeHidden()
      await expect(trigger).toContainText('数据备份与恢复')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)

      // Scroll down into compact island mode and sample mid-transition frames + settled state
      await page.evaluate(() => {
        const main = document.querySelector('main')
        if (main) main.style.minHeight = '1400px'
        window.scrollTo(0, 200)
      })

      const navbar = page.getByTestId('app-navbar')
      const islandTrigger = page.getByTestId('admin-island-nav-trigger')
      await expect(navbar).toHaveAttribute('data-chrome', 'compact')
      await expect(islandTrigger).toBeVisible()

      const assertIslandFits = async (viewportWidth: number) => {
        // Capture all 6 rects synchronously in a single animation frame so mid-transition
        // height/width interpolation never skews cross-IPC comparisons.
        const snapshot = await page.evaluate(() => {
          const toRect = (el: Element | null) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height }
          }
          return {
            shell: toRect(document.querySelector('[data-testid="navbar-shell"]')),
            brand: toRect(document.querySelector('button[aria-label="MoNexus 首页"]')),
            back: toRect(document.querySelector('button[aria-label="返回商城"]')),
            island: toRect(document.querySelector('[data-testid="admin-island-nav-trigger"]')),
            bell: toRect(document.querySelector('[data-testid="announcement-center-mobile-trigger"]')),
            menu: toRect(document.querySelector('button[aria-label="打开导航菜单"]')),
          }
        })
        const shellBox = snapshot.shell!
        const brandBox = snapshot.brand!
        const backBox = snapshot.back!
        const islandBox = snapshot.island!
        const bellBox = snapshot.bell!
        const menuBox = snapshot.menu!

        expect(shellBox.x).toBeGreaterThanOrEqual(0)
        expect(shellBox.x + shellBox.width).toBeLessThanOrEqual(viewportWidth + 0.5)
        for (const btnBox of [brandBox, backBox, islandBox, bellBox, menuBox]) {
          expect(btnBox.x).toBeGreaterThanOrEqual(shellBox.x - 0.5)
          expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(shellBox.x + shellBox.width + 0.5)
          expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(viewportWidth + 0.5)
          expect(btnBox.y).toBeGreaterThanOrEqual(shellBox.y - 0.5)
          expect(btnBox.y + btnBox.height).toBeLessThanOrEqual(shellBox.y + shellBox.height + 0.5)
        }
        expect(backBox.x + backBox.width).toBeLessThanOrEqual(islandBox.x + 1)
        expect(islandBox.x + islandBox.width).toBeLessThanOrEqual(bellBox.x + 1)
        expect(bellBox.x + bellBox.width).toBeLessThanOrEqual(menuBox.x + 1)
      }

      // Check immediately during shrink animation and again after transition settles
      await assertIslandFits(320)
      await page.waitForTimeout(120)
      await assertIslandFits(320)
      await page.waitForTimeout(450)
      await assertIslandFits(320)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)

      // 200% root text zoom at 320px: compact island buttons stay within 320px AND inline panel name keeps width > 0
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px'
      })
      await assertIslandFits(320)
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(navbar).toHaveAttribute('data-chrome', 'expanded')
      const labelWidthAt200 = await trigger.getByText('数据备份与恢复').evaluate((el) => el.getBoundingClientRect().width)
      expect(labelWidthAt200).toBeGreaterThan(40)
    } finally {
      await context.close()
    }
  })

  test('767px mobile upper-edge: compact island hides expanded badges/text and keeps all 4 buttons inside capsule', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 767, height: 800 }, hasTouch: true })
    const page = await context.newPage()
    try {
      await setupAdminMocks(page, { supportPending: 1 })
      await page.goto('/admin')

      await expect(page.getByTestId('admin-mobile-nav-trigger')).toBeVisible()
      await page.evaluate(() => {
        const main = document.querySelector('main')
        if (main) main.style.minHeight = '1600px'
        window.scrollTo(0, 220)
      })

      const navbar = page.getByTestId('app-navbar')
      const shell = page.getByTestId('navbar-shell')
      const islandTrigger = page.getByTestId('admin-island-nav-trigger')
      await expect(navbar).toHaveAttribute('data-chrome', 'compact')
      await expect(islandTrigger).toBeVisible()
      await page.waitForTimeout(450)

      const shellBox = (await shell.boundingBox())!
      const menuBox = (await page.getByRole('button', { name: '打开导航菜单' }).boundingBox())!
      expect(shellBox.width).toBeGreaterThanOrEqual(308)
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(shellBox.x + shellBox.width + 0.5)

      // Non-console admin route (/admin/products/new) at 767px keeps baseline '管理后台' & '返回商城' labels
      await page.goto('/admin/products/new')
      await page.evaluate(() => {
        const main = document.querySelector('main')
        if (main) main.style.minHeight = '1600px'
        window.scrollTo(0, 220)
      })
      await expect(navbar).toHaveAttribute('data-chrome', 'compact')
      await expect(page.getByTestId('admin-island-nav-trigger')).toHaveCount(0)
      const subrouteLabels = await page.evaluate(() => {
        const nav = document.querySelector('[data-testid="app-navbar"]')
        const badge = Array.from(nav?.querySelectorAll('span') ?? []).find((el) => el.textContent?.trim() === '管理后台')
        const backLabel = nav?.querySelector('button[aria-label="返回商城"] span')
        return {
          badgeDisplay: badge ? getComputedStyle(badge).display : null,
          backDisplay: backLabel ? getComputedStyle(backLabel).display : null,
        }
      })
      expect(subrouteLabels.badgeDisplay).not.toBeNull()
      expect(subrouteLabels.badgeDisplay).not.toBe('none')
      expect(subrouteLabels.backDisplay).not.toBeNull()
      expect(subrouteLabels.backDisplay).not.toBe('none')
    } finally {
      await context.close()
    }
  })

  test('320x440 pending or empty admin access: compact island does not mount an unopenable nav trigger', async ({
    browser,
  }) => {
    for (const capabilitiesMode of ['pending', 'empty'] as const) {
      const context = await browser.newContext({ viewport: { width: 320, height: 440 }, hasTouch: true })
      const page = await context.newPage()
      try {
        await setupAdminMocks(page, { capabilitiesMode })
        await page.goto('/admin')
        await expect(
          page.getByTestId(capabilitiesMode === 'pending' ? 'admin-access-loading' : 'admin-access-none'),
        ).toBeVisible()

        await page.evaluate(() => {
          const main = document.querySelector('main')
          if (main) main.style.minHeight = '900px'
          window.scrollTo(0, 100)
        })
        await expect(page.getByTestId('app-navbar')).toHaveAttribute('data-chrome', 'compact')
        await expect(page.getByTestId('admin-island-nav-trigger')).toHaveCount(0)
      } finally {
        await context.close()
      }
    }
  })
})
