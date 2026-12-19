import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

    // Pending merchant loses reviews while keeping historical tabs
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
    expect(screen.getByTestId('merchant-nav-item-conversations')).toBeInTheDocument()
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
    expect(trigger).toHaveTextContent('订单会话')
    expect(screen.getByTestId('merchant-nav-item-conversations')).toHaveAttribute('aria-current', 'page')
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
})
