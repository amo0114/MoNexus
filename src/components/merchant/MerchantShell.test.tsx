import { lazy, Suspense } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantShell, { MERCHANT_NAV_GROUPS, MERCHANT_TAB_STATE, MerchantNav } from './MerchantShell'
import MerchantSupportPage from '../../pages/MerchantSupportPage'
import SupportNewPage from '../../pages/SupportNewPage'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import type { AuthUser } from '../../types/merchant'

const supportApi = vi.hoisted(() => ({
  getMemberSelf: vi.fn(),
  listMemberTickets: vi.fn(),
  getMemberTicket: vi.fn(),
  listAssignableMembers: vi.fn(),
  getStaffOverview: vi.fn(),
  createStaffInvite: vi.fn(),
  revokeStaffInvite: vi.fn(),
  removeStaff: vi.fn(),
  leaveShop: vi.fn(),
  memberReply: vi.fn(),
  memberAssign: vi.fn(),
  memberResolve: vi.fn(),
  memberClose: vi.fn(),
  memberEscalate: vi.fn(),
  fetchMemberAttachment: vi.fn(),
  getMerchantUnreadSummary: vi.fn().mockResolvedValue({ preSalesUnread: 0, afterSalesUnread: 0, totalUnread: 0 }),
  getMerchantCsSummary: vi.fn().mockResolvedValue(null),
  claimMemberTicket: vi.fn(),
  releaseMemberTicket: vi.fn(),
  markMemberTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
}))
vi.mock('../../api/merchantSupport', () => supportApi)

const activeOwner: AuthUser = {
  id: 21,
  email: 'owner@test.local',
  nickname: '星河店主',
  role: 'merchant',
  points: 500,
  status: 'active',
  emailVerified: '2026-01-01T00:00:00.000Z',
  merchantStatus: 'active',
  merchantCapabilities: [
    'application.read',
    'history.read',
    'operations.read',
    'catalog.write',
    'inventory.write',
    'marketing.write',
    'orders.existing.write',
  ],
  merchant: {
    id: 7,
    name: '星河小店',
    status: 'active',
    commissionRate: '0.1',
  },
}

const suspendedOwner: AuthUser = {
  ...activeOwner,
  merchantStatus: 'suspended',
  merchantCapabilities: ['application.read', 'history.read', 'orders.existing.write'],
  merchant: { ...activeOwner.merchant!, status: 'suspended' },
}

const staffUser: AuthUser = {
  id: 22,
  email: 'staff@test.local',
  nickname: '店铺客服',
  role: 'user',
  points: 100,
  status: 'active',
  emailVerified: '2026-01-01T00:00:00.000Z',
  merchant: null,
  merchantCapabilities: [],
  merchantStaff: { merchantId: 7, merchantName: '星河小店' },
}

function LocationProbe() {
  const location = useLocation()
  const tabState = (location.state as Record<string, unknown> | null)?.[MERCHANT_TAB_STATE]
  return (
    <div data-testid="location-probe">
      {location.pathname}
      {location.search}
      {tabState ? `#${String(tabState)}` : ''}
    </div>
  )
}

describe('MerchantShell & unified merchant navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState(useAuthStore.getInitialState())
    supportApi.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  })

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
      modalDepth: 0,
    })
  })

  it('renders Admin-style breadcrumb trigger (商家中心 / 当前页), 3 groups including workbench, and removes mobile sticky overlap', async () => {
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })

    render(
      <MemoryRouter initialEntries={['/merchant/workbench']}>
        <MerchantShell active="workbench">
          <h1>商家待办</h1>
        </MerchantShell>
      </MemoryRouter>,
    )

    expect(MERCHANT_NAV_GROUPS).toHaveLength(3)
    const trigger = screen.getByTestId('merchant-mobile-nav-trigger')
    expect(trigger).toHaveTextContent('商家中心')
    expect(trigger).toHaveTextContent('商家待办')
    expect(trigger).toHaveTextContent('切换面板')

    // Mobile trigger stays in-flow on <md; tablet uses md:sticky with --navbar-current-h (no static --navbar-h)
    const wrapper = trigger.parentElement!
    expect(wrapper.className).not.toMatch(/(?:^|\s)sticky(?:\s|$)/)
    expect(wrapper.className).not.toContain('--navbar-h)')
    expect(wrapper.className).toContain('md:sticky')
    expect(wrapper.className).toContain('md:top-[var(--navbar-current-h)]')

    // Desktop sidebar highlights workbench distinctly from dashboard
    expect(screen.getByTestId('merchant-nav-item-workbench')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('merchant-nav-item-dashboard')).not.toHaveAttribute('aria-current')

    // Registers merchant scope in Dynamic Island bridge
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavScope).toBe('merchant')
    expect(useAppStore.getState().panelNavLabel).toBe('切换商家面板')

    // Mobile drawer shows all 12 items for active owner
    fireEvent.click(trigger)
    expect(await screen.findByTestId('merchant-mobile-nav-drawer')).toBeInTheDocument()
    for (const id of [
      'dashboard', 'workbench', 'products', 'orders', 'operations', 'promotions',
      'conversations', 'reviews', 'support', 'settlements', 'profile', 'categoryApplications',
    ]) {
      expect(screen.getByTestId(`merchant-mobile-nav-item-${id}`)).toBeInTheDocument()
    }
  })

  it('preserves permission filtering for suspended and pending merchants', () => {
    useAuthStore.setState({ user: suspendedOwner, isLoggedIn: true })
    const { rerender } = render(<MerchantNav activeKey="orders" onSelect={vi.fn()} />)

    for (const allowed of ['orders', 'conversations', 'reviews', 'support', 'settlements', 'profile']) {
      expect(screen.getByTestId(`merchant-nav-item-${allowed}`)).toBeInTheDocument()
    }
    for (const hidden of ['dashboard', 'workbench', 'products', 'operations', 'promotions', 'categoryApplications']) {
      expect(screen.queryByTestId(`merchant-nav-item-${hidden}`)).not.toBeInTheDocument()
    }

    // Pending merchant without active staff tenure loses both reviews and 商家接待台 (P1-06) while keeping historical orders.
    useAuthStore.setState({
      user: {
        ...suspendedOwner,
        merchantStatus: 'pending',
        merchant: { ...suspendedOwner.merchant!, status: 'pending' },
      },
      isLoggedIn: true,
    })
    rerender(<MerchantNav activeKey="orders" onSelect={vi.fn()} />)
    expect(screen.queryByTestId('merchant-nav-item-reviews')).not.toBeInTheDocument()
    expect(screen.getByTestId('merchant-nav-item-orders')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-nav-item-conversations')).not.toBeInTheDocument()
  })

  it('routes path tabs directly and uses onSelectLocalTab or /merchant router state for local panels', async () => {
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })
    const onLocal = vi.fn()
    const { unmount } = render(
      <MemoryRouter initialEntries={['/merchant']}>
        <Routes>
          <Route
            path="*"
            element={(
              <>
                <MerchantShell active="dashboard" onSelectLocalTab={onLocal}>
                  <div>content</div>
                </MerchantShell>
                <LocationProbe />
              </>
            )}
          />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('merchant-nav-item-products'))
    expect(onLocal).toHaveBeenCalledWith('products')
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/merchant')

    fireEvent.click(screen.getByTestId('merchant-nav-item-conversations'))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/merchant-support')
    unmount()

    // Routed page without onSelectLocalTab navigates to /merchant with MERCHANT_TAB_STATE
    render(
      <MemoryRouter initialEntries={['/merchant/dashboard']}>
        <Routes>
          <Route
            path="*"
            element={(
              <>
                <MerchantShell active="operations">
                  <div>dashboard</div>
                </MerchantShell>
                <LocationProbe />
              </>
            )}
          />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    fireEvent.click(await screen.findByTestId('merchant-mobile-nav-item-settlements'))
    await waitFor(() => {
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/merchant#settlements')
    })
  })

  it('wraps /merchant-support in MerchantShell for shop owners but keeps plain staff on the standalone workbench', async () => {
    // 1. Shop owner gets MerchantShell with active="conversations"
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })
    supportApi.getMemberSelf.mockResolvedValue({
      merchantId: 7,
      merchantName: '星河小店',
      memberRole: 'owner',
      canWrite: true,
    })

    const ownerView = render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-support-page')).toBeInTheDocument()
    const trigger = screen.getByTestId('merchant-mobile-nav-trigger')
    expect(trigger).toHaveTextContent('商家中心')
    expect(trigger).toHaveTextContent('商家接待台')
    // Full-screen workbench uses MerchantShell navPresentation="drawer" (no fixed desktop sidebar).
    expect(screen.queryByTestId('merchant-nav-item-conversations')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    expect(await screen.findByTestId('merchant-mobile-nav-item-conversations')).toHaveAttribute('aria-current', 'page')
    ownerView.unmount()

    // 2. Plain staff stays on clean standalone workbench with zero owner-only nav entries
    useAuthStore.setState({ user: staffUser, isLoggedIn: true })
    supportApi.getMemberSelf.mockResolvedValue({
      merchantId: 7,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-support-page')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '商家中心' })).not.toBeInTheDocument()
    expect(useAppStore.getState().panelNavAvailable).toBe(false)
  })

  it('conditionally wraps /support/new?as=merchant in MerchantShell only for merchants contacting platform', () => {
    // 1. Merchant at /support/new?as=merchant -> wrapped in MerchantShell with active="support"
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })
    const merchantView = render(
      <MemoryRouter initialEntries={['/support/new?as=merchant']}>
        <SupportNewPage />
      </MemoryRouter>,
    )
    const trigger = screen.getByTestId('merchant-mobile-nav-trigger')
    expect(trigger).toHaveTextContent('商家中心')
    expect(trigger).toHaveTextContent('联系平台')
    expect(screen.getByTestId('merchant-nav-item-support')).toHaveAttribute('aria-current', 'page')
    merchantView.unmount()

    // 2. Merchant contacting another shop (?to=merchant) or visiting bare /support/new -> standalone
    for (const url of ['/support/new', '/support/new?to=merchant&orderId=9', '/support/new?as=merchant&to=merchant&orderId=9']) {
      const view = render(
        <MemoryRouter initialEntries={[url]}>
          <SupportNewPage />
        </MemoryRouter>,
      )
      expect(screen.getByTestId('support-new-page')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
      view.unmount()
    }

    // 3. Regular user forging ?as=merchant -> standalone
    useAuthStore.setState({ user: staffUser, isLoggedIn: true })
    render(
      <MemoryRouter initialEntries={['/support/new?as=merchant']}>
        <SupportNewPage />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('support-new-page')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
  })

  it('P1-01: unmounts MerchantShell and closes open nav drawer immediately on 403 revocation in /merchant-support', async () => {
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })
    supportApi.getMemberSelf.mockResolvedValue({
      merchantId: 7,
      merchantName: '星河小店',
      memberRole: 'owner',
      canWrite: true,
    })
    let rejectList!: (err: unknown) => void
    supportApi.listMemberTickets.mockReturnValueOnce(new Promise((_, reject) => { rejectList = reject }))

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('merchant-support-page')).toBeInTheDocument()
    // Open the merchant mobile navigation drawer while the list request is in flight
    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    expect(await screen.findByTestId('merchant-mobile-nav-drawer')).toBeInTheDocument()
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(true)

    // In-flight request returns 403 revocation while the drawer is open
    await act(async () => {
      rejectList({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '店铺权限已撤销' } } } })
    })

    const fatal = await screen.findByTestId('merchant-support-fatal')
    expect(fatal).toBeInTheDocument()
    expect(fatal.closest('[aria-hidden="true"], [inert]')).toBeNull()
    expect(screen.queryByTestId('merchant-mobile-nav-drawer')).not.toBeInTheDocument()
    expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    expect(screen.queryByTestId('merchant-nav-item-products')).not.toBeInTheDocument()
    expect(useAppStore.getState().panelNavAvailable).toBe(false)
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(false)
  })

  it('P1-01: never mounts owner MerchantShell during loading or 403 when historical merchant applicant also serves as active staff', async () => {
    const dualApplicantStaff: AuthUser = {
      ...staffUser,
      merchantStatus: 'rejected',
      merchantCapabilities: ['application.read', 'history.read'],
      merchant: { id: 99, name: '历史申请店铺', status: 'rejected', commissionRate: '0.1' },
      merchantStaff: { merchantId: 7, merchantName: '星河小店' },
    }
    useAuthStore.setState({ user: dualApplicantStaff, isLoggedIn: true })

    let rejectSelf!: (err: unknown) => void
    supportApi.getMemberSelf.mockReturnValueOnce(new Promise((_, reject) => { rejectSelf = reject }))

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // While loading self: no owner MerchantShell mounted
    expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '商家中心' })).not.toBeInTheDocument()
    expect(useAppStore.getState().panelNavAvailable).toBe(false)

    // On 403 revocation: error card + leave-shop escape hatch remain unobstructed without MerchantShell
    await act(async () => {
      rejectSelf({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '已被移出店铺客服团队' } } } })
    })
    const fatal = await screen.findByTestId('merchant-support-fatal')
    expect(fatal).toBeInTheDocument()
    expect(fatal.closest('[aria-hidden="true"], [inert]')).toBeNull()
    expect(screen.getByRole('button', { name: '退出店铺' })).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    expect(useAppStore.getState().panelNavAvailable).toBe(false)
  })

  it('P2-01: restores keyboard focus to destination MerchantShell trigger after cross-route unmount/remount switch without stealing user-moved focus', async () => {
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })

    // Distinct route page components mirror App.tsx so React truly unmounts the old MerchantShell
    // and mounts a fresh MerchantShell on route transition.
    function OverviewRoutePage() {
      return (
        <MerchantShell active="dashboard">
          <div data-testid="page-overview">概览页</div>
        </MerchantShell>
      )
    }
    function WorkbenchRoutePage() {
      return (
        <MerchantShell active="workbench">
          <div data-testid="page-workbench">商家待办页</div>
          <button type="button" data-testid="workbench-user-btn">手动聚焦目标</button>
        </MerchantShell>
      )
    }

    const view = render(
      <MemoryRouter initialEntries={['/merchant']}>
        <Routes>
          <Route path="/merchant" element={<OverviewRoutePage />} />
          <Route path="/merchant/workbench" element={<WorkbenchRoutePage />} />
        </Routes>
      </MemoryRouter>,
    )

    // Open mobile drawer on /merchant and switch cross-route to /merchant/workbench (unmounts old Shell, mounts new Shell)
    const initialTrigger = screen.getByTestId('merchant-mobile-nav-trigger')
    fireEvent.click(initialTrigger)
    const workbenchItem = await screen.findByTestId('merchant-mobile-nav-item-workbench')
    fireEvent.click(workbenchItem)

    expect(await screen.findByTestId('page-workbench')).toBeInTheDocument()
    const newTrigger = screen.getByTestId('merchant-mobile-nav-trigger')
    expect(newTrigger).not.toBe(initialTrigger)
    expect(newTrigger).toHaveTextContent('商家待办')

    await waitFor(() => {
      expect(document.activeElement).toBe(newTrigger)
    })

    // Second cross-route jump where user manually focuses a destination control before rAF:
    // focus restoration must NOT overwrite user-moved focus.
    view.unmount()
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    try {
      render(
        <MemoryRouter initialEntries={['/merchant']}>
          <Routes>
            <Route path="/merchant" element={<OverviewRoutePage />} />
            <Route path="/merchant/workbench" element={<WorkbenchRoutePage />} />
          </Routes>
        </MemoryRouter>,
      )

      fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
      fireEvent.click(await screen.findByTestId('merchant-mobile-nav-item-workbench'))
      const userTarget = await screen.findByTestId('workbench-user-btn')
      userTarget.focus()
      expect(document.activeElement).toBe(userTarget)

      act(() => {
        for (const cb of rafQueue.splice(0)) cb(16)
      })
      expect(document.activeElement).toBe(userTarget)
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('P2-01 (async): preserves cross-route focus intent across delayed getMemberSelf() confirmation and React.lazy Suspense loading', async () => {
    useAuthStore.setState({ user: activeOwner, isLoggedIn: true })

    function OverviewRoutePage() {
      return (
        <MerchantShell active="dashboard">
          <div data-testid="page-overview">概览页</div>
        </MerchantShell>
      )
    }

    // 1. Delayed getMemberSelf() on /merchant-support: old drawer unmounts while self is pending,
    //    then MerchantShell mounts once owner membership resolves -> focus restores to new trigger.
    let resolveSelf!: (value: { merchantId: number; merchantName: string; memberRole: 'owner'; canWrite: boolean }) => void
    supportApi.getMemberSelf.mockReturnValueOnce(new Promise((resolve) => { resolveSelf = resolve }))

    const supportView = render(
      <MemoryRouter initialEntries={['/merchant']}>
        <Routes>
          <Route path="/merchant" element={<OverviewRoutePage />} />
          <Route path="/merchant-support" element={<MerchantSupportPage />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    fireEvent.click(await screen.findByTestId('merchant-mobile-nav-item-conversations'))

    // Old drawer closed and unmounted while /merchant-support waits on getMemberSelf(); pending focus MUST survive.
    await waitFor(() => {
      expect(screen.queryByTestId('merchant-mobile-nav-drawer')).not.toBeInTheDocument()
      expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    })
    expect(useAppStore.getState().panelNavPendingFocus?.scope).toBe('merchant')

    await act(async () => {
      resolveSelf({ merchantId: 7, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    })

    const supportTrigger = await screen.findByTestId('merchant-mobile-nav-trigger')
    expect(supportTrigger).toHaveTextContent('商家接待台')
    await waitFor(() => {
      expect(document.activeElement).toBe(supportTrigger)
    })
    supportView.unmount()

    // 2. React.lazy + Suspense delayed chunk load on /merchant/workbench
    let resolveLazy!: (mod: { default: React.ComponentType }) => void
    const LazyWorkbench = lazy(() => new Promise<{ default: React.ComponentType }>((resolve) => { resolveLazy = resolve }))

    const lazyView = render(
      <MemoryRouter initialEntries={['/merchant']} useTransitions={false}>
        <Suspense fallback={<div data-testid="lazy-fallback">加载中…</div>}>
          <Routes>
            <Route path="/merchant" element={<OverviewRoutePage />} />
            <Route path="/merchant/workbench" element={<LazyWorkbench />} />
          </Routes>
        </Suspense>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    fireEvent.click(await screen.findByTestId('merchant-mobile-nav-item-workbench'))

    expect(await screen.findByTestId('lazy-fallback')).toBeInTheDocument()
    expect(useAppStore.getState().panelNavPendingFocus?.scope).toBe('merchant')

    await act(async () => {
      resolveLazy({
        default: function LoadedWorkbench() {
          return (
            <MerchantShell active="workbench">
              <div data-testid="lazy-workbench-ready">商家待办就绪</div>
            </MerchantShell>
          )
        },
      })
    })

    expect(await screen.findByTestId('lazy-workbench-ready')).toBeInTheDocument()
    const lazyTrigger = screen.getByTestId('merchant-mobile-nav-trigger')
    expect(lazyTrigger).toHaveTextContent('商家待办')
    await waitFor(() => {
      expect(document.activeElement).toBe(lazyTrigger)
    })
    lazyView.unmount()

    // 3. User focuses a control while async load is still in progress: arriving Shell must NOT steal focus.
    let resolveDelayedSelf!: (value: { merchantId: number; merchantName: string; memberRole: 'owner'; canWrite: boolean }) => void
    supportApi.getMemberSelf.mockReturnValueOnce(new Promise((resolve) => { resolveDelayedSelf = resolve }))

    render(
      <MemoryRouter initialEntries={['/merchant']}>
        <button type="button" data-testid="persistent-header-btn">用户主动焦点</button>
        <Routes>
          <Route path="/merchant" element={<OverviewRoutePage />} />
          <Route path="/merchant-support" element={<MerchantSupportPage />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('merchant-mobile-nav-trigger'))
    fireEvent.click(await screen.findByTestId('merchant-mobile-nav-item-conversations'))
    await waitFor(() => {
      expect(screen.queryByTestId('merchant-mobile-nav-trigger')).not.toBeInTheDocument()
    })

    const headerBtn = screen.getByTestId('persistent-header-btn')
    headerBtn.focus()
    expect(document.activeElement).toBe(headerBtn)

    await act(async () => {
      resolveDelayedSelf({ merchantId: 7, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    })
    await screen.findByTestId('merchant-mobile-nav-trigger')
    await new Promise((r) => window.requestAnimationFrame(() => r(undefined)))
    expect(document.activeElement).toBe(headerBtn)
  })
})
