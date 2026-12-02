import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

const { apiGet, apiPost, apiPut, invalidationHandlers } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  invalidationHandlers: new Map<string, () => void>(),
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
  useNotificationInvalidation: (topic: string, handler: () => void) => {
    invalidationHandlers.set(topic, handler)
  },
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
    invalidationHandlers.clear()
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

  it.each([
    ['create', apiPost],
    ['edit', apiPut],
  ] as const)('submits %s only once and blocks Escape in the same React batch', async (mode, request) => {
    const onClose = vi.fn()
    const onSaved = vi.fn()
    request.mockResolvedValueOnce({ data: { id: 501, rating: 5 } })
    render(<ReviewDialog open orderId={90} mode={mode} onClose={onClose} onSaved={onSaved} />)
    const submit = screen.getByTestId('review-submit')

    act(() => {
      fireEvent.click(submit)
      expect(submit).toBeEnabled()
      fireEvent.click(submit)
      fireEvent.keyDown(submit, { key: 'Escape' })
    })

    expect(request).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(submit).toBeDisabled()
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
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

  it('preserves quick review and follow-up drafts across background buyer.orders refresh', async () => {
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
    let detailFetches = 0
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
      if (url === '/orders/701') {
        detailFetches += 1
        return Promise.resolve({ data: { ...orderDetail, timeline: [{ actorRole: 'system', toStatus: 'delivered', action: 'deliver' }] } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/orders']}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // Open quick review modal from order card
    fireEvent.click(await screen.findByTestId('quick-review-order-701'))
    const commentInput = await screen.findByTestId('review-comment-input') as HTMLTextAreaElement
    fireEvent.change(commentInput, { target: { value: '未提交的草稿内容' } })
    expect(commentInput.value).toBe('未提交的草稿内容')
    expect(detailFetches).toBe(1)

    // Trigger subscribed buyer.orders background refresh
    const refreshBuyer = invalidationHandlers.get('buyer.orders')
    expect(refreshBuyer).toBeDefined()
    refreshBuyer!()

    await waitFor(() => expect(detailFetches).toBe(2))
    const stillMountedInput = screen.getByTestId('review-comment-input') as HTMLTextAreaElement
    expect(stillMountedInput.value).toBe('未提交的草稿内容')

    // Close review modal & order modal, then test quick follow-up preservation across background refresh
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('review-dialog')).not.toBeInTheDocument())
    fireEvent.keyDown(document, { key: 'Escape' })

    const followUpOrderItem: UserOrderListItem = {
      ...orderItem,
      id: 702,
      orderNo: 'ORD-702',
      canReview: false,
      reviewStatus: 'visible',
      reviewSummary: { rating: 5, hasFollowUp: false, hasMerchantReply: false, canEdit: false, canFollowUp: true },
    }
    const followUpOrderDetail: UserOrderDetail = {
      ...followUpOrderItem,
      delivery: { status: 'delivered', content: 'NODE-KEY-002', contentType: 'text' },
      timeline: [],
      review: {
        id: 502,
        rating: 5,
        comment: '初评不错',
        status: 'visible',
        createdAt: '2026-11-28T01:00:00.000Z',
        editableUntil: '2026-12-05T01:00:00.000Z',
        editedAt: null,
        canEdit: false,
        canFollowUp: true,
        followUp: null,
        merchantReply: null,
      },
    }
    let followUpFetches = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/orders/attention-count') return Promise.resolve({ data: { count: 0 } })
      if (url === '/orders/page') {
        return Promise.resolve({
          data: {
            items: [followUpOrderItem],
            total: 1,
            page: 1,
            pageSize: 10,
            counts: { all: 1, active: 0, delivered: 1, done: 0, pendingReview: 0 },
          },
        })
      }
      if (url === '/orders/702') {
        followUpFetches += 1
        return Promise.resolve({ data: { ...followUpOrderDetail } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    const secondView = render(
      <MemoryRouter initialEntries={['/orders']}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await secondView.findByTestId('quick-followup-order-702'))
    const followInput = await secondView.findByTestId('followup-text-input') as HTMLTextAreaElement
    fireEvent.change(followInput, { target: { value: '追评未提交草稿' } })
    expect(followUpFetches).toBe(1)

    invalidationHandlers.get('buyer.orders')!()
    await waitFor(() => expect(followUpFetches).toBe(2))
    expect((secondView.getByTestId('followup-text-input') as HTMLTextAreaElement).value).toBe('追评未提交草稿')
    secondView.unmount()
  })

  it('never turns an open create-review draft into a PUT edit when another tab publishes first', async () => {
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
    const baseDetail: UserOrderDetail = {
      ...orderItem,
      delivery: { status: 'delivered', content: 'NODE-KEY-001', contentType: 'text' },
      timeline: [],
      canReview: true,
      reviewStatus: 'none',
      review: null,
    }
    const publishedFromOtherTab = {
      id: 900,
      rating: 3,
      comment: '另一标签页已提交的评价',
      status: 'visible' as const,
      createdAt: '2026-11-30T08:00:00.000Z',
      editableUntil: '2026-12-07T08:00:00.000Z',
      editedAt: null,
      isAnonymous: false,
      tagCodes: ['as_described' as const],
      canEdit: true,
      canFollowUp: true,
      followUp: null,
      merchantReply: null,
    }
    let detailCall = 0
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
      if (url === '/orders/701') {
        detailCall += 1
        return Promise.resolve({
          data: detailCall === 1
            ? baseDetail
            : { ...baseDetail, canReview: false, reviewStatus: 'visible', review: publishedFromOtherTab },
        })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    apiPut.mockResolvedValueOnce({ data: { ...publishedFromOtherTab, comment: '显式修改后的评价', editedAt: '2026-11-30T09:00:00.000Z', canEdit: false } })

    render(
      <MemoryRouter initialEntries={['/orders']}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // Tab A opens quick create review and types a draft
    fireEvent.click(await screen.findByTestId('quick-review-order-701'))
    const draftInput = await screen.findByTestId('review-comment-input') as HTMLTextAreaElement
    fireEvent.change(draftInput, { target: { value: 'A 标签页草稿' } })

    // Tab B publishes review -> background buyer.orders refresh delivers published review
    invalidationHandlers.get('buyer.orders')!()
    expect(await screen.findByTestId('review-conflict-banner')).toBeInTheDocument()
    expect((screen.getByTestId('review-comment-input') as HTMLTextAreaElement).value).toBe('A 标签页草稿')
    expect(screen.getByTestId('review-submit')).toBeDisabled()
    fireEvent.click(screen.getByTestId('review-submit'))
    expect(apiPut).not.toHaveBeenCalled()
    expect(apiPost).not.toHaveBeenCalled()

    // User closes create dialog, sees Tab B's review, and can explicitly enter edit flow
    fireEvent.click(within(screen.getByTestId('review-dialog')).getByText('取消'))
    await waitFor(() => expect(screen.queryByTestId('review-dialog')).not.toBeInTheDocument())
    expect(screen.getByText('另一标签页已提交的评价')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('review-edit-button'))
    const editInput = await screen.findByTestId('review-comment-input') as HTMLTextAreaElement
    expect(editInput.value).toBe('另一标签页已提交的评价')
    fireEvent.change(editInput, { target: { value: '显式修改后的评价' } })
    fireEvent.click(screen.getByTestId('review-submit'))
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith('/orders/701/review', expect.objectContaining({ comment: '显式修改后的评价' })))
  })

  it('shows accurate duplicate report feedback for pending, dismissed, and actioned statuses', async () => {
    const cases: Array<{ status: 'pending' | 'dismissed' | 'actioned'; expected: string }> = [
      { status: 'pending', expected: '平台正在处理' },
      { status: 'dismissed', expected: '此前已办结' },
      { status: 'actioned', expected: '平台已完成处置' },
    ]
    for (const c of cases) {
      useAppStore.setState({ toasts: [], islandNotice: null, islandQueue: [], modalDepth: 0 })
      const onClose = vi.fn()
      apiPost.mockResolvedValueOnce({ status: 200, data: { id: 88, status: c.status } })
      const { unmount } = render(
        <ReportReviewDialog open reviewId={501} target="review" contentVersion={1} onClose={onClose} />,
      )
      fireEvent.click(screen.getByTestId('report-submit'))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      const messages = useAppStore.getState().toasts.map((t) => t.message)
      expect(messages.some((m) => m.includes(c.expected))).toBe(true)
      if (c.status !== 'pending') {
        expect(messages.some((m) => m.includes('平台正在处理'))).toBe(false)
      }
      unmount()
    }
  })

  it('counts and clamps review, follow-up, and report inputs by Unicode code points (emoji-safe)', () => {
    const emoji300 = '😀'.repeat(300) // 600 UTF-16 code units, 300 code points
    const emoji510 = '😀'.repeat(510)
    const r1 = render(<ReviewDialog open orderId={90} mode="create" onClose={() => {}} onSaved={() => {}} />)
    const commentInput = screen.getByTestId('review-comment-input') as HTMLTextAreaElement
    expect(commentInput).not.toHaveAttribute('maxlength')
    fireEvent.change(commentInput, { target: { value: emoji300 } })
    expect(commentInput.value).toBe(emoji300)
    expect(screen.getByText('300/500')).toBeInTheDocument()
    fireEvent.change(commentInput, { target: { value: emoji510 } })
    expect([...commentInput.value].length).toBe(500)
    expect(screen.getByText('500/500')).toBeInTheDocument()
    r1.unmount()

    const r2 = render(<FollowUpDialog open orderId={90} onClose={() => {}} onSaved={() => {}} />)
    const followInput = screen.getByTestId('followup-text-input') as HTMLTextAreaElement
    expect(followInput).not.toHaveAttribute('maxlength')
    fireEvent.change(followInput, { target: { value: emoji300 } })
    expect(followInput.value).toBe(emoji300)
    expect(screen.getByText('300/500')).toBeInTheDocument()
    fireEvent.change(followInput, { target: { value: emoji510 } })
    expect([...followInput.value].length).toBe(500)
    expect(screen.getByText('500/500')).toBeInTheDocument()
    r2.unmount()

    const r3 = render(<ReportReviewDialog open reviewId={501} target="review" contentVersion={1} onClose={() => {}} />)
    const noteInput = screen.getByTestId('report-note-input') as HTMLTextAreaElement
    expect(noteInput).not.toHaveAttribute('maxlength')
    const emoji150 = '🔥'.repeat(150) // 300 UTF-16 code units, 150 code points
    fireEvent.change(noteInput, { target: { value: emoji150 } })
    expect(noteInput.value).toBe(emoji150)
    expect(screen.getByText('150/200')).toBeInTheDocument()
    fireEvent.change(noteInput, { target: { value: '🔥'.repeat(210) } })
    expect([...noteInput.value].length).toBe(200)
    expect(screen.getByText('200/200')).toBeInTheDocument()
    r3.unmount()
  })
})
