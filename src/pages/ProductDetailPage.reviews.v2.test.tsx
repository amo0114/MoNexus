import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import type { ProductReviewSummary } from '../domain/reviews'
import type { ReviewItem } from '../api/reviews'

const { apiGet, apiPut, apiDelete, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiPost: vi.fn(),
}))

vi.mock('../api/client', () => ({
  default: { get: apiGet, put: apiPut, delete: apiDelete, post: apiPost, patch: vi.fn() },
}))

import ProductDetailPage from './ProductDetailPage'

const SUMMARY: ProductReviewSummary = {
  ratingCount: 12,
  ratingAvg: 4.7,
  positiveRate: 0.92,
  starCounts: { '1': 0, '2': 1, '3': 0, '4': 2, '5': 9 },
  withCommentCount: 10,
  withFollowUpCount: 3,
  withReplyCount: 4,
}

const SAMPLE_REVIEW: ReviewItem = {
  id: 301,
  rating: 5,
  comment: '自动秒发，节点很稳',
  displayName: '星海旅人',
  createdAt: '2026-11-20T08:00:00.000Z',
  editedAt: null,
  contentVersion: 1,
  isAnonymous: false,
  tagCodes: ['fast_delivery', 'stable_use'],
  offerLabel: '季度套餐',
  daysAfterDelivery: 2,
  refunded: true,
  helpfulCount: 4,
  helpfulByMe: false,
  followUp: {
    text: '复测一周依旧很稳定',
    createdAt: '2026-11-27T08:00:00.000Z',
    contentVersion: 1,
    daysAfterDelivery: 9,
  },
  merchantReply: {
    text: '感谢认可，有任何问题随时联系我们！',
    createdAt: '2026-11-21T08:00:00.000Z',
    editedAt: null,
    contentVersion: 1,
  },
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/product/42']}>
      <Routes>
        <Route path="/product/:id" element={<ProductDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('ProductDetailPage Review System v2', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, islandQueue: [], modalDepth: 0 })
    useAuthStore.setState({
      user: {
        id: 22,
        email: 'viewer@test.local',
        role: 'user',
        status: 'active',
        points: 1000,
        merchant: null,
      },
      accessToken: 'tok-viewer',
      sessionId: 'sess-viewer',
      isLoggedIn: true,
      authEpoch: 1,
    })

    apiGet.mockImplementation((url: string, options?: { params?: Record<string, unknown> }) => {
      if (url === '/products/42/reviews') {
        const helpfulByMe = useAuthStore.getState().authEpoch === 2
        return Promise.resolve({
          data: {
            items: [{ ...SAMPLE_REVIEW, helpfulByMe }],
            total: 1,
            page: Number(options?.params?.page ?? 1),
            pageSize: 10,
            summary: SUMMARY,
          },
        })
      }
      if (url === '/products/42/recommendations') {
        return Promise.resolve({ data: { productId: 42, items: [] } })
      }
      if (url === '/products/42') {
        return Promise.resolve({
          data: {
            id: 42,
            name: '专业订阅服务',
            description: '稳定高速',
            type: '网络节点',
            icon: 'box',
            imageUrl: '',
            price: 100,
            stock: 10,
            sales: 88,
            ratingAvg: 4.7,
            ratingCount: 12,
            merchant: {
              id: 7,
              name: '极光小铺',
              reputation: { ratingCount: 25, ratingAvg: 4.8, positiveRate: 0.96 },
            },
            offers: [
              { id: 101, name: '月度套餐', price: 100, stock: 5, stockMode: 'limited', deliveryMode: 'instant_inventory', status: 'active' },
              { id: 102, name: '季度套餐', price: 260, stock: 5, stockMode: 'limited', deliveryMode: 'instant_inventory', status: 'active' },
            ],
          },
        })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
  })

  it('renders summary histogram, rich review card, filters/sorts, helpful toggle, and refreshes on authEpoch change', async () => {
    apiPut.mockResolvedValueOnce({ data: { helpfulByMe: true, helpfulCount: 5 } })
    apiDelete.mockResolvedValueOnce({ data: { helpfulByMe: false, helpfulCount: 4 } })

    renderDetail()

    const summaryCard = await screen.findByTestId('review-summary-card')
    expect(within(summaryCard).getByTestId('review-summary-avg')).toHaveTextContent('4.7')
    expect(within(summaryCard).getByTestId('review-summary-positive-rate')).toHaveTextContent('92%')

    // Rich card details
    const card = await screen.findByTestId('product-review-card-301')
    expect(card).toHaveTextContent('交付及时')
    expect(card).toHaveTextContent('使用稳定')
    expect(within(card).getByTestId('review-offer-label-301')).toHaveTextContent('季度套餐')
    expect(within(card).getByTestId('review-refunded-badge-301')).toHaveTextContent('该订单已退款')
    expect(within(card).getByTestId('review-followup-301')).toHaveTextContent('复测一周依旧很稳定')
    expect(within(card).getByTestId('review-merchant-reply-301')).toHaveTextContent('感谢认可')

    // Helpful vote toggle PUT -> DELETE
    const helpfulBtn = within(card).getByTestId('review-helpful-301')
    expect(helpfulBtn).toHaveTextContent('有用 (4)')
    fireEvent.click(helpfulBtn)
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith('/reviews/301/helpful', {}))
    await waitFor(() => expect(helpfulBtn).toHaveTextContent('有用 (5)'))

    fireEvent.click(helpfulBtn)
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/reviews/301/helpful'))
    await waitFor(() => expect(helpfulBtn).toHaveTextContent('有用 (4)'))

    // Filter by 5 star + hasFollowUp + offerId + sort=helpful
    fireEvent.click(screen.getByTestId('review-star-bar-5'))
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/products/42/reviews', {
        params: { page: 1, rating: 5 },
      })
    })
    fireEvent.click(screen.getByTestId('review-filter-hasFollowUp'))
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/products/42/reviews', {
        params: { page: 1, rating: 5, hasFollowUp: 'true' },
      })
    })
    fireEvent.click(screen.getByTestId('review-filter-offer-102'))
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/products/42/reviews', {
        params: { page: 1, rating: 5, hasFollowUp: 'true', offerId: 102 },
      })
    })
    fireEvent.change(screen.getByTestId('review-sort-select'), { target: { value: 'helpful' } })
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/products/42/reviews', {
        params: { page: 1, rating: 5, hasFollowUp: 'true', offerId: 102, sort: 'helpful' },
      })
    })

    // Switching auth identity triggers re-fetch for helpfulByMe
    const callsBeforeSwitch = apiGet.mock.calls.filter((c) => c[0] === '/products/42/reviews').length
    act(() => {
      useAuthStore.setState({ authEpoch: 2 })
    })
    await waitFor(() => {
      const callsAfterSwitch = apiGet.mock.calls.filter((c) => c[0] === '/products/42/reviews').length
      expect(callsAfterSwitch).toBeGreaterThan(callsBeforeSwitch)
    })
    await waitFor(() => {
      expect(screen.getByTestId('review-helpful-301')).toHaveAttribute('aria-pressed', 'true')
    })
  })
})
