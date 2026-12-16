/**
 * AdminPage host wiring for the standalone AdminMerchandisingPage (CMI step 1).
 *
 * Scope: host responsibilities ONLY — the merchandising page is stubbed to a
 * stable marker so this test never couples to its internal tabs or any Catalog
 * workflow. The api client is stubbed so the default dashboard load settles
 * deterministically, and the test proves the merchandising nav click adds no
 * new host API request (the page self-hosts its data).
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminPage from './AdminPage'
import { signInAdminWithPermissions } from '../test/adminAccess'

// ---------------------------------------------------------------------------
// Stable marker for the isolated merchandising page (host never touches its
// internals). No outer-variable reference, so the hoisted factory is safe.
// ---------------------------------------------------------------------------
vi.mock('../components/merchandising/AdminMerchandisingPage', () => ({
  default: function MockAdminMerchandisingPage() {
    return <div data-testid="merchandising-page-marker">AdminMerchandisingPage</div>
  },
}))

// ---------------------------------------------------------------------------
// Stable marker for the isolated catalog governance panel (host never touches
// its internals). No outer-variable reference, so the hoisted factory is safe.
// ---------------------------------------------------------------------------
vi.mock('../components/catalog/AdminCategoryManager', () => ({
  default: function MockAdminCategoryManager() {
    return <div data-testid="catalog-governance-page-marker">AdminCategoryManager</div>
  },
}))

vi.mock('../components/admin/recharge/AdminRechargePage', () => ({
  default: function MockAdminRechargePage() {
    return <div data-testid="recharge-page-marker">AdminRechargePage</div>
  },
}))

// ---------------------------------------------------------------------------
// api/client default.get stub — resolves the dashboard (/admin/stats) and its
// embedded offer report deterministically; unknown URLs resolve to empty data
// so nothing throws. Calls are tracked to prove the nav click adds no request.
// ---------------------------------------------------------------------------
const { apiGet } = vi.hoisted(() => ({
  apiGet: vi.fn((url: string) => {
    if (url === '/admin/stats') {
      return Promise.resolve({ data: { users: 100, orders: 50, totalPoints: 300 } })
    }
    if (url === '/admin/reports/offers') {
      return Promise.resolve({ data: { items: [] } })
    }
    return Promise.resolve({ data: {} })
  }),
}))

vi.mock('../api/client', () => ({
  default: { get: apiGet },
}))

const MERCHANDISING_NAV_LABEL = '营销与陈列'
const CATALOG_GOVERNANCE_NAV_LABEL = '目录治理'
const RECHARGE_NAV_LABEL = '充值支付'

describe('AdminPage — merchandising host wiring (T-CMI-001)', () => {
  // Test isolation: both host-wiring tests snapshot the apiGet URL sequence, so
  // clear the mock's call history before each test to avoid cross-pollution.
  beforeEach(() => {
    signInAdminWithPermissions()
    apiGet.mockClear()
  })
  it('renders the merchandising nav and mounts the isolated page without extra host API requests', async () => {
    render(<AdminPage />)

    // Default dashboard load settles: stats render and the embedded offer
    // report fires its own self-fetch. Wait for both before capturing calls so
    // the before/after API comparison below is deterministic.
    expect(await screen.findByText('注册用户总数')).toBeInTheDocument()
    await waitFor(() => {
      expect(apiGet.mock.calls.some(([url]) => url === '/admin/reports/offers')).toBe(true)
    })

    // The merchandising nav item is visible.
    const nav = screen.getByRole('button', { name: MERCHANDISING_NAV_LABEL })
    expect(nav).toBeInTheDocument()

    // Before clicking: no merchandising marker mounted yet, and the host made
    // exactly its dashboard-scoped requests.
    expect(screen.queryByTestId('merchandising-page-marker')).not.toBeInTheDocument()
    const urlsBeforeClick = apiGet.mock.calls.map(([url]) => url)
    expect(urlsBeforeClick).toContain('/admin/stats')

    fireEvent.click(nav)

    // The mocked AdminMerchandisingPage is mounted exactly once and the
    // dashboard main content is gone.
    const markers = await screen.findAllByTestId('merchandising-page-marker')
    expect(markers).toHaveLength(1)
    expect(screen.queryByText('注册用户总数')).not.toBeInTheDocument()

    // The click added no host API request: loadTabData('merchandising') has no
    // branch, so the merchandising page self-hosts its data.
    const urlsAfterClick = apiGet.mock.calls.map(([url]) => url)
    expect(urlsAfterClick).toEqual(urlsBeforeClick)
  })

  it('renders the catalog governance nav and mounts the isolated panel without extra host API requests', async () => {
    render(<AdminPage />)

    // Default dashboard load settles: stats render and the embedded offer
    // report fires its own self-fetch. Wait for both before capturing calls so
    // the before/after API comparison below is deterministic.
    expect(await screen.findByText('注册用户总数')).toBeInTheDocument()
    await waitFor(() => {
      expect(apiGet.mock.calls.some(([url]) => url === '/admin/reports/offers')).toBe(true)
    })

    // The catalog governance nav item is visible.
    const nav = screen.getByRole('button', { name: CATALOG_GOVERNANCE_NAV_LABEL })
    expect(nav).toBeInTheDocument()

    // Before clicking: the catalog governance panel is not mounted yet, and the
    // host made exactly its dashboard-scoped requests.
    expect(screen.queryByTestId('catalog-governance-page-marker')).not.toBeInTheDocument()
    const urlsBeforeClick = apiGet.mock.calls.map(([url]) => url)
    expect(urlsBeforeClick).toContain('/admin/stats')

    fireEvent.click(nav)

    // The mocked AdminCategoryManager is mounted exactly once and the dashboard
    // main content is gone.
    const markers = await screen.findAllByTestId('catalog-governance-page-marker')
    expect(markers).toHaveLength(1)
    expect(screen.queryByText('注册用户总数')).not.toBeInTheDocument()

    // The click added no host API request: loadTabData('catalogGovernance') has
    // no branch, so the catalog governance panel self-hosts its data.
    const urlsAfterClick = apiGet.mock.calls.map(([url]) => url)
    expect(urlsAfterClick).toEqual(urlsBeforeClick)
  })

  it('renders the recharge nav and mounts the isolated page without extra host API requests', async () => {
    render(<AdminPage />)

    expect(await screen.findByText('注册用户总数')).toBeInTheDocument()
    await waitFor(() => {
      expect(apiGet.mock.calls.some(([url]) => url === '/admin/reports/offers')).toBe(true)
    })

    const nav = screen.getByRole('button', { name: RECHARGE_NAV_LABEL })
    expect(nav).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-page-marker')).not.toBeInTheDocument()
    const urlsBeforeClick = apiGet.mock.calls.map(([url]) => url)

    fireEvent.click(nav)

    const markers = await screen.findAllByTestId('recharge-page-marker')
    expect(markers).toHaveLength(1)
    expect(screen.queryByText('注册用户总数')).not.toBeInTheDocument()
    const urlsAfterClick = apiGet.mock.calls.map(([url]) => url)
    expect(urlsAfterClick).toEqual(urlsBeforeClick)
  })

  it('scrolls back to top only when switching to a different panel through the mobile drawer, keeping desktop sidebar scroll intact', async () => {
    render(<AdminPage />)

    expect(await screen.findByText('注册用户总数')).toBeInTheDocument()

    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true })

    try {
      // Desktop sidebar switch must not reset scroll position
      fireEvent.click(screen.getByRole('button', { name: RECHARGE_NAV_LABEL }))
      expect(screen.getByTestId('recharge-page-marker')).toBeInTheDocument()
      expect(scrollToSpy).not.toHaveBeenCalled()

      // Re-selecting the active panel inside the mobile drawer preserves scroll position
      fireEvent.click(screen.getByTestId('admin-mobile-nav-trigger'))
      fireEvent.click(await screen.findByTestId('admin-mobile-nav-item-recharge'))
      expect(scrollToSpy).not.toHaveBeenCalled()

      // Selecting a different panel inside the mobile drawer resets scroll to top
      fireEvent.click(screen.getByTestId('admin-mobile-nav-trigger'))
      fireEvent.click(await screen.findByTestId('admin-mobile-nav-item-merchandising'))
      expect(screen.getByTestId('merchandising-page-marker')).toBeInTheDocument()
      expect(scrollToSpy).toHaveBeenCalledTimes(1)
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
    } finally {
      scrollToSpy.mockRestore()
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    }
  })
})
