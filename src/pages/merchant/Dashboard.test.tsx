import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './Dashboard'

const mocks = vi.hoisted(() => ({
  fetchSummary: vi.fn(),
  fetchTimeseries: vi.fn(),
  fetchTopOffers: vi.fn(),
  showToast: vi.fn(),
}))

vi.mock('../../api/merchant/dashboard', () => ({
  fetchSummary: (...args: unknown[]) => mocks.fetchSummary(...args),
  fetchTimeseries: (...args: unknown[]) => mocks.fetchTimeseries(...args),
  fetchTopOffers: (...args: unknown[]) => mocks.fetchTopOffers(...args),
}))

vi.mock('../../stores/appStore', () => ({
  useAppStore: Object.assign(() => undefined, {
    getState: () => ({ showToast: mocks.showToast }),
  }),
}))

vi.mock('../../components/TrafficPanel', () => ({ default: () => <div data-testid="traffic-panel-stub" /> }))
vi.mock('../../components/merchant/workbench/WorkbenchSummary', () => ({ default: () => <div data-testid="workbench-summary-stub" /> }))

describe('Merchant Dashboard error consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetchSummary.mockResolvedValue({
      monthOrderCount: 2,
      monthPointsRevenue: 200,
      onSaleProductCount: 5,
      pendingSettlementPoints: 100,
    })
    mocks.fetchTopOffers.mockResolvedValue({ items: [] })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows error states instead of empty/zero TopProducts and StatusBreakdown when fetchTimeseries fails, and recovers on retry', async () => {
    mocks.fetchTimeseries
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce({
        range: '30d',
        points: [{ date: '2026-12-01', orderCount: 2, pointsRevenue: 200 }],
        top10: [{ productId: 1, name: '爆款商品', soldCount: 2, pointsRevenue: 200 }],
        statusBreakdown: { paid: 1, fulfilled: 1, refunded: 0 },
      })

    render(<Dashboard />)

    expect(await screen.findByTestId('merchant-dashboard-timeseries-error')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-dashboard-top-products-error')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-dashboard-status-breakdown-error')).toBeInTheDocument()
    expect(screen.queryByText(/产生销量后将展示 TOP10 榜单/)).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: '重试' })[0])
    expect(await screen.findByText('爆款商品')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-dashboard-timeseries-error')).toBeNull()
    expect(screen.queryByTestId('merchant-dashboard-top-products-error')).toBeNull()
    expect(screen.queryByTestId('merchant-dashboard-status-breakdown-error')).toBeNull()
  })
})
