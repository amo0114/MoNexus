import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AdminNav, { ADMIN_NAV_GROUPS, AdminTab } from './AdminNav'
import { useAppStore } from '../../stores/appStore'

describe('Phase 2B: AdminNav Component & Grouped Navigation', () => {
  afterEach(() => {
    useAppStore.setState({
      adminNavAvailable: false,
      adminNavDrawerOpen: false,
      adminNavDrawerSource: 'inline',
      adminNavHasPending: false,
      modalDepth: 0,
    })
  })
  it('renders all 5 groups and all 18 items rendered in their respective group regions in the DOM', () => {
    const onTabChange = vi.fn()
    render(<AdminNav activeTab="dashboard" onTabChange={onTabChange} />)

    expect(ADMIN_NAV_GROUPS).toHaveLength(5)

    // Verify all 5 group triggers exist and are named correctly
    const groupMap: Record<string, { title: string; items: AdminTab[] }> = {
      overview: {
        title: '业务概览',
        items: ['dashboard', 'orders', 'recharge', 'logs'],
      },
      merchant_settlement: {
        title: '商家与结算',
        items: ['merchants', 'settlements'],
      },
      product_delivery: {
        title: '商品与交付',
        items: ['products', 'faka', 'merchandising', 'catalogGovernance', 'reviews'],
      },
      user_risk: {
        title: '用户与风控',
        items: ['users', 'abuse', 'audit'],
      },
      system_ops: {
        title: '系统与运维',
        items: ['files', 'storage', 'announcements', 'config', 'backup'],
      },
    }

    let totalRenderedItems = 0
    for (const [groupId, { title, items }] of Object.entries(groupMap)) {
      const trigger = screen.getByTestId(`admin-nav-group-trigger-${groupId}`)
      expect(trigger).toHaveTextContent(title)

      const region = document.getElementById(`admin-nav-group-${groupId}`)
      expect(region).toBeInTheDocument()

      for (const itemId of items) {
        const itemBtn = screen.getByTestId(`admin-nav-item-${itemId}`)
        expect(itemBtn).toBeInTheDocument()
        expect(region?.contains(itemBtn)).toBe(true)
        totalRenderedItems++
      }
    }

    expect(totalRenderedItems).toBe(19)
  })

  it('supports multi-expand disclosure on desktop with aria-expanded and aria-controls', () => {
    const onTabChange = vi.fn()
    render(<AdminNav activeTab="dashboard" onTabChange={onTabChange} />)

    // Non-active group: merchant_settlement
    const merchantsTrigger = screen.getByTestId('admin-nav-group-trigger-merchant_settlement')
    expect(merchantsTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(merchantsTrigger).toHaveAttribute('aria-controls', 'admin-nav-group-merchant_settlement')

    const merchantsRegion = document.getElementById('admin-nav-group-merchant_settlement')
    expect(merchantsRegion).not.toHaveAttribute('hidden')

    // Click to collapse
    fireEvent.click(merchantsTrigger)
    expect(merchantsTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(merchantsRegion).toHaveAttribute('hidden')

    // Other non-active groups remain independent (e.g. system_ops still expanded)
    const systemTrigger = screen.getByTestId('admin-nav-group-trigger-system_ops')
    expect(systemTrigger).toHaveAttribute('aria-expanded', 'true')

    // Click again to re-expand
    fireEvent.click(merchantsTrigger)
    expect(merchantsTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(merchantsRegion).not.toHaveAttribute('hidden')
  })

  it('prevents the active group from being collapsed to keep the current location visible', () => {
    const onTabChange = vi.fn()
    render(<AdminNav activeTab="dashboard" onTabChange={onTabChange} />)

    // Active group for 'dashboard' is 'overview'
    const overviewTrigger = screen.getByTestId('admin-nav-group-trigger-overview')
    expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true')
    const overviewRegion = document.getElementById('admin-nav-group-overview')
    expect(overviewRegion).not.toHaveAttribute('hidden')

    // Attempting to collapse the active group must be a no-op
    fireEvent.click(overviewTrigger)
    expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(overviewRegion).not.toHaveAttribute('hidden')
  })

  it('marks the active tab with aria-current="page" and calls onTabChange when clicked', () => {
    const onTabChange = vi.fn()
    render(<AdminNav activeTab="merchants" onTabChange={onTabChange} />)

    const merchantsItem = screen.getByTestId('admin-nav-item-merchants')
    expect(merchantsItem).toHaveAttribute('aria-current', 'page')

    const settlementsItem = screen.getByTestId('admin-nav-item-settlements')
    expect(settlementsItem).not.toHaveAttribute('aria-current')

    fireEvent.click(settlementsItem)
    expect(onTabChange).toHaveBeenCalledWith('settlements')
  })

  it('automatically expands a collapsed group when its tab becomes active', () => {
    const onTabChange = vi.fn()
    const { rerender } = render(<AdminNav activeTab="dashboard" onTabChange={onTabChange} />)

    // Collapse product_delivery group
    const productTrigger = screen.getByTestId('admin-nav-group-trigger-product_delivery')
    fireEvent.click(productTrigger)
    expect(productTrigger).toHaveAttribute('aria-expanded', 'false')

    // Switch activeTab to 'products'
    rerender(<AdminNav activeTab="products" onTabChange={onTabChange} />)

    // Group should automatically re-expand
    expect(productTrigger).toHaveAttribute('aria-expanded', 'true')
  })

  it('provides accessible Radix mobile drawer with focus trap, explicit close button, and focus return to trigger', async () => {
    const onTabChange = vi.fn()
    render(<AdminNav activeTab="dashboard" onTabChange={onTabChange} />)

    const trigger = screen.getByTestId('admin-mobile-nav-trigger')
    expect(trigger).toBeInTheDocument()
    expect(trigger).toHaveTextContent('业务概览')
    expect(trigger).toHaveTextContent('数据仪表盘')
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    // Initial state: drawer not open
    expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()

    // 1. Open drawer and check focus enters drawer
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    const drawer = await screen.findByTestId('admin-mobile-nav-drawer')
    expect(drawer).toBeInTheDocument()
    expect(drawer).toHaveAttribute('role', 'dialog')
    expect(drawer).toHaveAttribute('aria-modal', 'true')

    // Focus has moved inside the drawer
    await waitFor(() => {
      expect(drawer.contains(document.activeElement)).toBe(true)
    })

    // 2. Click explicit close button and verify focus returns to trigger
    const closeBtn = screen.getByTestId('admin-mobile-nav-close')
    expect(closeBtn).toBeInTheDocument()
    fireEvent.click(closeBtn)

    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(trigger)

    // 3. Open drawer again and test Escape key closes and returns focus
    fireEvent.click(trigger)
    await screen.findByTestId('admin-mobile-nav-drawer')
    fireEvent.keyDown(document.activeElement || window, { key: 'Escape' })

    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
    })
    expect(document.activeElement).toBe(trigger)

    // 4. Open drawer again and test item selection closes and returns focus
    fireEvent.click(trigger)
    const mobileMerchantBtn = await screen.findByTestId('admin-mobile-nav-item-merchants')
    fireEvent.click(mobileMerchantBtn)

    expect(onTabChange).toHaveBeenCalledWith('merchants')
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
    })
    expect(document.activeElement).toBe(trigger)
  })

  it('uses in-flow mobile card trigger (md-only sticky), ChevronsUpDown icon, and syncs visible pending badges to appStore', () => {
    const onTabChange = vi.fn()
    const { rerender, unmount } = render(
      <AdminNav activeTab="dashboard" onTabChange={onTabChange} badges={{ support: 3 }} />,
    )

    const trigger = screen.getByTestId('admin-mobile-nav-trigger')
    const wrapper = trigger.parentElement!
    expect(wrapper.className).not.toMatch(/(?:^|\s)sticky(?:\s|$)/)
    expect(wrapper.className).not.toContain('backdrop-blur')
    expect(wrapper.className).toContain('md:sticky')
    expect(wrapper.className).toContain('md:top-[var(--navbar-current-h)]')

    // Uses ChevronsUpDown instead of Menu, and shows pending dot + sr-only notice
    expect(trigger.querySelector('.lucide-chevrons-up-down')).toBeInTheDocument()
    expect(trigger.querySelector('.lucide-menu')).not.toBeInTheDocument()
    expect(trigger).toHaveTextContent('切换面板')
    expect(screen.getByTestId('admin-mobile-nav-pending-dot')).toBeInTheDocument()
    expect(trigger).toHaveTextContent('有待处理事项')
    expect(useAppStore.getState().adminNavHasPending).toBe(true)

    // Hidden tab badge does not flag pending
    rerender(
      <AdminNav
        activeTab="dashboard"
        onTabChange={onTabChange}
        isTabAvailable={(tab) => tab !== 'support'}
        badges={{ support: 3 }}
      />,
    )
    expect(screen.queryByTestId('admin-mobile-nav-pending-dot')).not.toBeInTheDocument()
    expect(useAppStore.getState().adminNavHasPending).toBe(false)

    // Re-enable pending and open via store, then verify unmount clears all flags
    rerender(<AdminNav activeTab="dashboard" onTabChange={onTabChange} badges={{ support: 2 }} />)
    expect(useAppStore.getState().adminNavAvailable).toBe(true)
    act(() => {
      useAppStore.getState().setAdminNavDrawerOpen(true, 'island')
    })
    expect(useAppStore.getState().adminNavDrawerOpen).toBe(true)
    expect(useAppStore.getState().adminNavHasPending).toBe(true)

    unmount()
    expect(useAppStore.getState().adminNavAvailable).toBe(false)
    expect(useAppStore.getState().adminNavDrawerOpen).toBe(false)
    expect(useAppStore.getState().adminNavDrawerSource).toBe('inline')
    expect(useAppStore.getState().adminNavHasPending).toBe(false)
  })

  it('restores focus to island trigger with preventScroll on cancel/same-tab, parks on navbar-shell during inert notice, and falls back to inline or desktop trigger', async () => {
    const onTabChange = vi.fn()
    const Harness = ({ showIsland = true, islandInert = false }: { showIsland?: boolean; islandInert?: boolean }) => (
      <div>
        <div data-testid="navbar-shell" tabIndex={-1}>
          <div ref={(el) => {
            if (!el) return
            if (islandInert) el.setAttribute('inert', '')
            else el.removeAttribute('inert')
          }}>
            {showIsland && (
              <button
                type="button"
                data-testid="admin-island-nav-trigger"
                onClick={() => useAppStore.getState().setAdminNavDrawerOpen(true, 'island')}
              >
                切换后台面板
              </button>
            )}
          </div>
        </div>
        <AdminNav activeTab="dashboard" onTabChange={onTabChange} />
      </div>
    )

    const { rerender } = render(<Harness />)
    const navbarShell = screen.getByTestId('navbar-shell')
    const islandTrigger = screen.getByTestId('admin-island-nav-trigger')
    const inlineTrigger = screen.getByTestId('admin-mobile-nav-trigger')
    const desktopDashboard = screen.getByTestId('admin-nav-item-dashboard')
    const islandFocusSpy = vi.spyOn(islandTrigger, 'focus')
    const inlineFocusSpy = vi.spyOn(inlineTrigger, 'focus')

    // 1. Open from island -> Escape cancel -> focus returns to island trigger with preventScroll
    fireEvent.click(islandTrigger)
    await screen.findByTestId('admin-mobile-nav-drawer')
    fireEvent.keyDown(document.activeElement || window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(islandTrigger)
    })
    expect(islandFocusSpy).toHaveBeenCalledWith({ preventScroll: true })
    expect(inlineFocusSpy).not.toHaveBeenCalled()

    // 2. Open from island -> click currently active tab -> focus returns to island trigger
    islandFocusSpy.mockClear()
    fireEvent.click(islandTrigger)
    const activeDashboardItem = await screen.findByTestId('admin-mobile-nav-item-dashboard')
    fireEvent.click(activeDashboardItem)
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(islandTrigger)
    })
    expect(islandFocusSpy).toHaveBeenCalledWith({ preventScroll: true })

    // 3. Open from island while scrolled (inline trigger off-screen) -> island becomes inert (notification) ->
    //    parks focus on visible navbar-shell (never off-screen inlineTrigger), then returns to islandTrigger when inert clears
    const offscreenRectSpy = vi.spyOn(inlineTrigger, 'getBoundingClientRect').mockReturnValue({
      x: 16, y: -111, top: -111, bottom: -67, left: 16, right: 359, width: 343, height: 44, toJSON: () => ({}),
    } as DOMRect)
    inlineFocusSpy.mockClear()
    islandFocusSpy.mockClear()
    fireEvent.click(islandTrigger)
    await screen.findByTestId('admin-mobile-nav-drawer')
    rerender(<Harness showIsland islandInert />)
    fireEvent.click(screen.getByTestId('admin-mobile-nav-close'))
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(navbarShell)
    })
    expect(inlineFocusSpy).not.toHaveBeenCalled()

    // Once notification clears inert, focus automatically returns to islandTrigger
    rerender(<Harness showIsland islandInert={false} />)
    await waitFor(() => {
      expect(document.activeElement).toBe(islandTrigger)
    })
    offscreenRectSpy.mockRestore()

    // 4. Open from island -> switch to a different panel -> focus returns to inline trigger with preventScroll
    inlineFocusSpy.mockClear()
    fireEvent.click(screen.getByTestId('admin-island-nav-trigger'))
    const merchantItem = await screen.findByTestId('admin-mobile-nav-item-merchants')
    fireEvent.click(merchantItem)
    expect(onTabChange).toHaveBeenCalledWith('merchants')
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(inlineTrigger)
    })
    expect(inlineFocusSpy).toHaveBeenCalledWith({ preventScroll: true })

    // 5. Open from island -> island unmounts (scrolled back to top) before close -> falls back to inline trigger
    inlineFocusSpy.mockClear()
    fireEvent.click(screen.getByTestId('admin-island-nav-trigger'))
    await screen.findByTestId('admin-mobile-nav-drawer')
    rerender(<Harness showIsland={false} />)
    fireEvent.click(screen.getByTestId('admin-mobile-nav-close'))
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(inlineTrigger)
    })
    expect(inlineFocusSpy).toHaveBeenCalledWith({ preventScroll: true })

    // 6. Open drawer -> viewport crosses xl (>=1280px, inline wrapper display:none & island unmounted) ->
    //    focus falls back to desktop active sidebar button instead of BODY
    rerender(<Harness showIsland />)
    fireEvent.click(screen.getByTestId('admin-island-nav-trigger'))
    await screen.findByTestId('admin-mobile-nav-drawer')
    rerender(<Harness showIsland={false} />)
    inlineTrigger.parentElement!.style.display = 'none'
    fireEvent.click(screen.getByTestId('admin-mobile-nav-close'))
    await waitFor(() => {
      expect(screen.queryByTestId('admin-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(document.activeElement).toBe(desktopDashboard)
    })
    inlineTrigger.parentElement!.style.display = ''
  })
})
