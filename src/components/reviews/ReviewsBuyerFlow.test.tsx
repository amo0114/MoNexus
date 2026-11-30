import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import ReviewDialog from '../ReviewDialog'
import FollowUpDialog from './FollowUpDialog'
import ReportReviewDialog from './ReportReviewDialog'
import OrdersPage from '../../pages/OrdersPage'
import ShopPage from '../../pages/ShopPage'
import StoreSortMenu from '../store/StoreSortMenu'
import type { UserOrderDetail, UserOrderListItem } from '../../types/order'

const { apiGet, apiPost, apiPut } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  default: {
    get: apiGet,
    post: apiPost,
    put: apiPut,
    delete: vi.fn(),
    patch: vi.fn(),
  },
}))

vi.mock('../../hooks/useNotificationInvalidation', () => ({
  useNotificationInvalidation: () => {},
}))

function makeJwt(userId: number, sid: string, exp = 4102444800): string {
  const payload = btoa(JSON.stringify({ userId, sid, exp })).replace(/=+$/, '')
  return `header.${payload}.sig`
}

function signInBuyer() {
  useAuthStore.setState({
    user: {
      id: 11,
      email: 'buyer@test.local',
      role: 'user',
      status: 'active',
      points: 500,
      merchant: null,
    },
    accessToken: makeJwt(11, 'sess-buyer-1'),
    sessionId: 'sess-buyer-1',
    isLoggedIn: true,
    authEpoch: 1,
  })
}

describe('Buyer Review v2 Dialogs & OrdersPage Entry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, islandQueue: [], modalDepth: 0 })
    signInBuyer()
  })

  it('creates a review with tags (max 3) and anonymous toggle, and maps sensitive-content errors', async () => {
    const onSaved = vi.fn()
    apiPost.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'REVIEW_SENSITIVE_CONTENT', message: '敏感信息' } } },
    })
    apiPost.mockResolvedValueOnce({
      data: {
        id: 501,
        orderId: 90,
        userId: 11,
        productId: 7,
        rating: 4,
        comment: '体验很稳定',
        status: 'visible',
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:00:00.000Z',
        editableUntil: '2026-12-07T10:00:00.000Z',
        editedAt: null,
        followUpUntil: '2027-02-28T10:00:00.000Z',
        isAnonymous: true,
        tagCodes: ['fast_delivery', 'stable_use', 'good_value'],
        contentVersion: 1,
        canEdit: true,
        canFollowUp: true,
        refunded: false,
        followUp: null,
        merchantReply: null,
        moderationReasonCode: null,
      },
    })

    render(<ReviewDialog open orderId={90} mode="create" onClose={() => {}} onSaved={onSaved} />)

    fireEvent.click(screen.getByTestId('star-input-4'))
    fireEvent.click(screen.getByTestId('review-tag-fast_delivery'))
    fireEvent.click(screen.getByTestId('review-tag-stable_use'))
    fireEvent.click(screen.getByTestId('review-tag-good_value'))
    // 4th tag rejected by max 3 limit
    fireEvent.click(screen.getByTestId('review-tag-as_described'))
    expect(screen.getByTestId('review-tag-as_described')).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByTestId('review-anonymous-toggle'))
    fireEvent.change(screen.getByTestId('review-comment-input'), { target: { value: '体验很稳定' } })

    fireEvent.click(screen.getByTestId('review-submit'))
    await waitFor(() => {
      expect(useAppStore.getState().toasts.some((t) => t.message.includes('敏感信息'))).toBe(true)
    })

    fireEvent.click(screen.getByTestId('review-submit'))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(apiPost).toHaveBeenLastCalledWith('/orders/90/review', {
      rating: 4,
      comment: '体验很稳定',
      tagCodes: ['fast_delivery', 'stable_use', 'good_value'],
      isAnonymous: true,
    })
  })

  it('locks anonymity on edit when already anonymous and omits isAnonymous in PUT payload', async () => {
    const onSaved = vi.fn()
    apiPut.mockResolvedValueOnce({
      data: {
        id: 501,
        rating: 5,
        comment: '改完更满意',
        status: 'visible',
        editableUntil: '2026-12-07T10:00:00.000Z',
        editedAt: '2026-11-30T11:00:00.000Z',
        createdAt: '2026-11-30T10:00:00.000Z',
        isAnonymous: true,
        tagCodes: [],
      },
    })

    render(
      <ReviewDialog
        open
        orderId={90}
        mode="edit"
        initial={{ rating: 4, comment: '旧内容', isAnonymous: true, tagCodes: ['fast_delivery'] }}
        onClose={() => {}}
        onSaved={onSaved}
      />,
    )

    expect(screen.getByTestId('review-anonymous-locked')).toBeInTheDocument()
    expect(screen.queryByTestId('review-anonymous-toggle')).not.toBeInTheDocument()
    // Explicitly clear tag
    fireEvent.click(screen.getByTestId('review-tag-fast_delivery'))
    fireEvent.click(screen.getByTestId('star-input-5'))
    fireEvent.change(screen.getByTestId('review-comment-input'), { target: { value: '改完更满意' } })
    fireEvent.click(screen.getByTestId('review-submit'))

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(apiPut).toHaveBeenCalledWith('/orders/90/review', {
      rating: 5,
      comment: '改完更满意',
      tagCodes: [],
    })
  })

  it('submits follow-up review and reports duplicate vs new report status', async () => {
    const onSaved = vi.fn()
    apiPost.mockResolvedValueOnce({
      data: {
        id: 501,
        rating: 5,
        comment: '初评',
        status: 'visible',
        editableUntil: '2026-12-07T10:00:00.000Z',
        editedAt: null,
        createdAt: '2026-11-30T10:00:00.000Z',
        canFollowUp: false,
        followUp: {
          text: '用了两周依然稳定',
          status: 'visible',
          createdAt: '2026-12-14T10:00:00.000Z',
          contentVersion: 1,
          version: 1,
          moderationReasonCode: null,
        },
      },
    })

    const { unmount } = render(<FollowUpDialog open orderId={90} onClose={() => {}} onSaved={onSaved} />)
    fireEvent.change(screen.getByTestId('followup-text-input'), { target: { value: '用了两周依然稳定' } })
    fireEvent.click(screen.getByTestId('followup-submit'))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(apiPost).toHaveBeenCalledWith('/orders/90/review/follow-up', { text: '用了两周依然稳定' })
    unmount()

    const onClose = vi.fn()
    apiPost.mockResolvedValueOnce({ status: 200, data: { id: 88, status: 'pending' } })
    render(
      <ReportReviewDialog open reviewId={501} target="merchant_reply" contentVersion={2} onClose={onClose} />,
    )
    fireEvent.click(screen.getByTestId('report-reason-abuse'))
    fireEvent.change(screen.getByTestId('report-note-input'), { target: { value: '不当言论' } })
    fireEvent.click(screen.getByTestId('report-submit'))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(apiPost).toHaveBeenLastCalledWith('/reviews/501/reports', {
      target: 'merchant_reply',
      contentVersion: 2,
      reasonCode: 'abuse',
      note: '不当言论',
    })
    expect(useAppStore.getState().toasts.some((t) => t.message.includes('已举报过'))).toBe(true)
  })

  it('supports pendingReview tab, quick review CTA, and ?focusReview=<reviewId> deeplink on OrdersPage', async () => {
    const orderItem: UserOrderListItem = {
      id: 701,
      orderNo: 'ORD-701',
      price: 120,
      status: 'delivered',
      deliveryMode: 'instant_inventory',
      createdAt: '2026-11-28T00:00:00.000Z',
      merchant: { id: 5, name: '星尘商店' },
      product: {
        id: 21,
        name: '云节点月卡',
        type: '网络节点',
        icon: 'box',
        imageUrl: null,
        deliveryMode: 'instant_inventory',
      },
      delivery: { status: 'delivered' },
      canReview: true,
      reviewStatus: 'none',
      reviewSummary: null,
    }
    const orderDetail: UserOrderDetail = {
      ...orderItem,
      delivery: { status: 'delivered', content: 'NODE-KEY-001', contentType: 'text' },
      timeline: [],
      canReview: true,
      reviewStatus: 'none',
      review: null,
    }

    apiGet.mockImplementation((url: string) => {
      if (url === '/orders/attention-count') return Promise.resolve({ data: { count: 0 } })
      if (url === '/orders/page') {
        return Promise.resolve({
          data: {
            items: [orderItem],
            total: 1,
            page: 1,
            pageSize: 10,
            counts: { all: 1, active: 0, delivered: 1, done: 0, pendingReview: 1 },
          },
        })
      }
      if (url === '/reviews/501/own-order') return Promise.resolve({ data: { orderId: 701 } })
      if (url === '/orders/701') return Promise.resolve({ data: orderDetail })
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/orders?tab=pendingReview&focusReview=501&focus=999']}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // pendingReview tab is selected and summary shows count
    const pendingTab = await screen.findByTestId('orders-tab-pendingReview')
    expect(pendingTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('orders-attention-summary')).toHaveTextContent('待评价 1 单')

    // focusReview takes precedence over focus=999 -> calls /reviews/501/own-order then /orders/701
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/reviews/501/own-order'))
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/orders/701'))
    expect(await screen.findByTestId('quick-review-order-701')).toBeInTheDocument()
  })

  it('supports rating_desc option in StoreSortMenu and renders shop.reputation in ShopPage', async () => {
    const onSortChange = vi.fn()
    const { unmount } = render(<StoreSortMenu value="default" onChange={onSortChange} />)
    fireEvent.click(screen.getByTestId('store-sort-select'))
    fireEvent.click(screen.getByRole('option', { name: '好评优先' }))
    expect(onSortChange).toHaveBeenCalledWith('rating_desc')
    unmount()

    apiGet.mockResolvedValueOnce({
      data: {
        shop: {
          id: 9,
          name: '极光小铺',
          description: '严选数字商品',
          reputation: { ratingCount: 42, ratingAvg: 4.9, positiveRate: 0.95 },
        },
        items: [],
        nextCursor: null,
        hasMore: false,
      },
    })

    render(
      <MemoryRouter initialEntries={['/shops/9']}>
        <Routes>
          <Route path="/shops/:merchantId" element={<ShopPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const rep = await screen.findByTestId('shop-reputation')
    expect(rep).toHaveTextContent('4.9')
    expect(rep).toHaveTextContent('好评率 95%')
    expect(rep).toHaveTextContent('42 条评价')
  })
})
