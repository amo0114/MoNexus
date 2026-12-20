import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BarChart3, Package, Settings } from 'lucide-react'
import PanelNav, { type PanelNavGroup } from './PanelNav'
import PanelShell from './PanelShell'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'

type DemoKey = 'overview' | 'products' | 'analytics' | 'settings'

const DEMO_GROUPS: PanelNavGroup<DemoKey>[] = [
  {
    id: 'core',
    title: '核心业务',
    items: [
      { id: 'overview', label: '概览', icon: BarChart3 },
      { id: 'products', label: '商品管理', icon: Package },
      { id: 'analytics', label: '高级分析', icon: BarChart3, gated: true },
    ],
  },
  {
    id: 'system',
    title: '设置',
    items: [{ id: 'settings', label: '基础配置', icon: Settings }],
  },
]

describe('PanelNav & PanelShell', () => {
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState())
    useAppStore.setState({
      panelNavScope: null,
      panelNavOwnerId: null,
      panelNavAvailable: false,
      panelNavDrawerOpen: false,
      panelNavDrawerSource: 'inline',
      panelNavHasPending: false,
      panelNavLabel: '',
      panelNavPendingFocus: null,
      adminNavAvailable: false,
      adminNavDrawerOpen: false,
      adminNavDrawerSource: 'inline',
      adminNavHasPending: false,
      modalDepth: 0,
    })
  })

  it('supports breadcrumbRoot vs grouped breadcrumb, gated filtering, and static headings', async () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <PanelNav<DemoKey>
        groups={DEMO_GROUPS}
        activeItem="products"
        onSelect={onSelect}
        breadcrumbRoot="工作区"
        testIdPrefix="demo"
        desktopBreakpoint="lg"
        collapsibleGroups={false}
        sidebarSurface="card"
        navAriaLabel="演示导航"
        drawerTitle="演示导航"
        drawerDescription="选择演示面板"
        drawerNavAriaLabel="移动端演示导航"
        mobileTriggerAriaLabel="演示导航菜单"
      />,
    )

    const trigger = screen.getByTestId('demo-mobile-nav-trigger')
    expect(trigger).toHaveTextContent('工作区')
    expect(trigger).toHaveTextContent('商品管理')
    expect(trigger).not.toHaveTextContent('核心业务')

    // Mobile wrapper is in-flow on <md and sticky only at md+ with --navbar-current-h
    const wrapper = trigger.parentElement!
    expect(wrapper.className).not.toMatch(/(?:^|\s)sticky(?:\s|$)/)
    expect(wrapper.className).toContain('lg:hidden')
    expect(wrapper.className).toContain('md:sticky')
    expect(wrapper.className).toContain('md:top-[var(--navbar-current-h)]')

    // Gated item hidden by default; non-collapsible groups have no toggle button
    expect(screen.queryByTestId('demo-nav-item-analytics')).not.toBeInTheDocument()
    expect(screen.queryByTestId('demo-nav-group-trigger-core')).not.toBeInTheDocument()
    expect(screen.getByTestId('demo-nav-item-products')).toHaveAttribute('aria-current', 'page')

    // Open mobile drawer, select another panel, drawer closes and focus restores
    fireEvent.click(trigger)
    const settingsMobile = await screen.findByTestId('demo-mobile-nav-item-settings')
    fireEvent.click(settingsMobile)
    expect(onSelect).toHaveBeenCalledWith('settings')
    await waitFor(() => {
      expect(screen.queryByTestId('demo-mobile-nav-drawer')).not.toBeInTheDocument()
    })
    expect(document.activeElement).toBe(trigger)

    // Without breadcrumbRoot, falls back to group title / item label; custom filter hides entire empty group
    rerender(
      <PanelNav<DemoKey>
        groups={DEMO_GROUPS}
        activeItem="overview"
        onSelect={onSelect}
        isItemAvailable={(id) => id !== 'settings'}
        testIdPrefix="demo"
        desktopBreakpoint="lg"
        navAriaLabel="演示导航"
        drawerTitle="演示导航"
        drawerDescription="选择演示面板"
        drawerNavAriaLabel="移动端演示导航"
        mobileTriggerAriaLabel="演示导航菜单"
      />,
    )
    expect(screen.getByTestId('demo-mobile-nav-trigger')).toHaveTextContent('核心业务')
    expect(screen.getByTestId('demo-mobile-nav-trigger')).toHaveTextContent('概览')
    expect(screen.queryByTestId('demo-nav-item-settings')).not.toBeInTheDocument()
    expect(document.getElementById('demo-nav-group-system')).not.toBeInTheDocument()
  })

  it('guards Dynamic Island bridge ownership across overlapping mount/unmount transitions', () => {
    const first = render(
      <PanelNav<DemoKey>
        groups={DEMO_GROUPS}
        activeItem="overview"
        onSelect={vi.fn()}
        testIdPrefix="merchant"
        islandScope="merchant"
        islandTriggerLabel="切换商家面板"
        navAriaLabel="商家导航"
        drawerTitle="商家导航"
        drawerDescription="选择面板"
        drawerNavAriaLabel="移动端商家导航"
        mobileTriggerAriaLabel="商家导航菜单"
      />,
    )
    const firstOwner = useAppStore.getState().panelNavOwnerId
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavScope).toBe('merchant')
    expect(useAppStore.getState().adminNavAvailable).toBe(false)

    // Mount second instance before first unmounts (overlapping transition)
    const second = render(
      <PanelNav<DemoKey>
        groups={DEMO_GROUPS}
        activeItem="products"
        onSelect={vi.fn()}
        testIdPrefix="merchant"
        islandScope="merchant"
        islandTriggerLabel="切换商家面板"
        navAriaLabel="商家导航"
        drawerTitle="商家导航"
        drawerDescription="选择面板"
        drawerNavAriaLabel="移动端商家导航"
        mobileTriggerAriaLabel="商家导航菜单"
      />,
    )
    const secondOwner = useAppStore.getState().panelNavOwnerId
    expect(secondOwner).not.toBe(firstOwner)

    // Unmounting stale first instance must NOT wipe out second owner's registration
    first.unmount()
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavOwnerId).toBe(secondOwner)
    expect(useAppStore.getState().panelNavScope).toBe('merchant')

    // Opening drawer via island controls the active (second) owner
    act(() => {
      useAppStore.getState().setPanelNavDrawerOpen(true, 'island')
    })
    expect(screen.getByTestId('merchant-mobile-nav-drawer')).toBeInTheDocument()

    // Unmounting active owner cleanly resets store state
    second.unmount()
    expect(useAppStore.getState().panelNavAvailable).toBe(false)
    expect(useAppStore.getState().panelNavOwnerId).toBeNull()
    expect(useAppStore.getState().panelNavScope).toBeNull()
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(false)
  })

  it('composes nav, optional banner, and min-w-0 content column in PanelShell', () => {
    const { container } = render(
      <PanelShell
        desktopBreakpoint="lg"
        className="fade-in"
        nav={<div data-testid="shell-nav">nav</div>}
        banner={<div data-testid="shell-banner">banner</div>}
      >
        <div data-testid="shell-body">body</div>
      </PanelShell>,
    )

    const root = container.firstElementChild as HTMLElement
    expect(root.className).toContain('fade-in')
    expect(root.className).toContain('lg:flex-row')
    expect(screen.getByTestId('shell-nav')).toBeInTheDocument()
    expect(screen.getByTestId('shell-banner')).toBeInTheDocument()
    const body = screen.getByTestId('shell-body')
    expect(body.parentElement?.className).toContain('min-w-0')
  })

  it('P3-02: re-registers a continuously mounted PanelNav after an in-place auth identity switch so the trigger stays functional', async () => {
    useAuthStore.setState({
      user: { id: 1, email: 'a@test.local', role: 'merchant' } as never,
      accessToken: 'tok-a',
      isLoggedIn: true,
    })

    render(
      <PanelNav<DemoKey>
        groups={DEMO_GROUPS}
        activeItem="overview"
        onSelect={vi.fn()}
        badges={{ products: 2 }}
        testIdPrefix="merchant"
        islandScope="merchant"
        islandTriggerLabel="切换商家面板"
        navAriaLabel="商家导航"
        drawerTitle="商家导航"
        drawerDescription="选择面板"
        drawerNavAriaLabel="移动端商家导航"
        mobileTriggerAriaLabel="商家导航菜单"
      />,
    )

    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavHasPending).toBe(true)

    // Open drawer for user A, then swap identity in-place while PanelNav stays mounted
    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    expect(await screen.findByTestId('merchant-mobile-nav-drawer')).toBeInTheDocument()

    act(() => {
      useAuthStore.setState({
        user: { id: 2, email: 'b@test.local', role: 'merchant' } as never,
        accessToken: 'tok-b',
        isLoggedIn: true,
        authEpoch: useAuthStore.getState().authEpoch + 1,
      })
    })

    // Previous user's open drawer was closed by auth reset, and PanelNav cleanly re-registered for user B
    await waitFor(() => {
      expect(screen.queryByTestId('merchant-mobile-nav-drawer')).not.toBeInTheDocument()
    })
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavOwnerId).not.toBeNull()
    expect(useAppStore.getState().panelNavHasPending).toBe(true)

    // Clicking the inline trigger still opens the drawer for user B
    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    expect(await screen.findByTestId('merchant-mobile-nav-drawer')).toBeInTheDocument()
  })
})
