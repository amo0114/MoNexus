import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import MerchantReviewsPage from './MerchantReviewsPage'
import type { MerchantReviewItem, MerchantReviewSummary } from '../../api/reviews'

const { apiGet, apiPost, apiPut } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  default: { get: apiGet, post: apiPost, put: apiPut, delete: vi.fn(), patch: vi.fn() },
}))

const SUMMARY: MerchantReviewSummary = {
  ratingCount: 15,
  ratingAvg: 4.6,
  positiveRate: 0.87,
  pendingReplyCount: 3,
  lowRatingCount30d: 1,
}

const REVIEW_UNREPLIED: MerchantReviewItem = {
  id: 801,
  productId: 10,
  productName: '高速订阅套餐',
  rating: 4,
  comment: '整体不错，希望售后响应更快',
  displayName: '匿名用户',
  createdAt: '2026-11-29T08:00:00.000Z',
  editedAt: null,
  contentVersion: 1,
  isAnonymous: true,
  tagCodes: ['stable_use'],
  offerLabel: null,
  daysAfterDelivery: null,
  refunded: false,
  helpfulCount: 2,
  helpfulByMe: false,
  followUp: null,
  merchantReply: null,
  canReply: true,
}

const REVIEW_HIDDEN_REPLY: MerchantReviewItem = {
  ...REVIEW_UNREPLIED,
  id: 802,
  productName: '老商品',
  canReply: false,
  merchantReply: {
    text: null,
    status: 'removed',
    createdAt: '2026-11-28T08:00:00.000Z',
    editedAt: null,
    editableUntil: '2026-12-05T08:00:00.000Z',
    contentVersion: 1,
    version: 2,
    moderationReasonCode: 'abusive_or_harassment',
    canEdit: false,
  },
}

describe('MerchantReviewsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, islandQueue: [], modalDepth: 0 })
    useAuthStore.setState({
      user: {
        id: 50,
        email: 'merchant@test.local',
        role: 'merchant',
        status: 'active',
        points: 0,
        merchant: { id: 9, name: '极光小铺', status: 'active' },
      },
      accessToken: 'tok-m',
      sessionId: 'sess-m',
      isLoggedIn: true,
      authEpoch: 1,
    })
  })

  it('renders KPIs, allows creating & editing reply, and shows hidden reply notice without re-reply button', async () => {
    let review801: MerchantReviewItem = REVIEW_UNREPLIED
    apiGet.mockImplementation((url: string) => {
      if (url === '/merchant/reviews/summary') return Promise.resolve({ data: SUMMARY })
      if (url === '/merchant/reviews') {
        return Promise.resolve({
          data: { items: [review801, REVIEW_HIDDEN_REPLY], total: 2, page: 1, pageSize: 20 },
        })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    const createdReply = {
      text: '感谢反馈，我们已优化响应时间！',
      status: 'visible' as const,
      createdAt: '2026-11-30T10:00:00.000Z',
      editedAt: null,
      editableUntil: '2026-12-07T10:00:00.000Z',
      contentVersion: 1,
      version: 1,
      moderationReasonCode: null,
      canEdit: true,
    }
    const updatedReply = {
      ...createdReply,
      text: '感谢反馈，现已提供 7×12 客服支持！',
      editedAt: '2026-11-30T11:00:00.000Z',
      contentVersion: 2,
      version: 2,
      canEdit: false,
    }
    apiPost.mockImplementationOnce(() => {
      review801 = { ...review801, canReply: false, merchantReply: createdReply }
      return Promise.resolve({ data: createdReply })
    })
    apiPut.mockImplementationOnce(() => {
      review801 = { ...review801, canReply: false, merchantReply: updatedReply }
      return Promise.resolve({ data: updatedReply })
    })

    render(
      <MemoryRouter initialEntries={['/merchant/reviews']}>
        <Routes>
          <Route path="/merchant/reviews" element={<MerchantReviewsPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('kpi-rating-count')).toHaveTextContent('15')
    expect(screen.getByTestId('kpi-positive-rate')).toHaveTextContent('87%')
    expect(screen.getByTestId('kpi-pending-reply')).toHaveTextContent('3')

    // Hidden reply notice (no reply button)
    expect(screen.getByTestId('merchant-reply-removed-802')).toHaveTextContent('辱骂或人身攻击')
    expect(screen.queryByTestId('merchant-open-reply-802')).not.toBeInTheDocument()

    // Create reply
    fireEvent.click(screen.getByTestId('merchant-open-reply-801'))
    fireEvent.change(screen.getByTestId('merchant-reply-input-801'), {
      target: { value: '感谢反馈，我们已优化响应时间！' },
    })
    fireEvent.click(screen.getByTestId('merchant-reply-submit-801'))
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith('/merchant/reviews/801/reply', {
        text: '感谢反馈，我们已优化响应时间！',
      })
    })
    expect(await screen.findByTestId('merchant-reply-box-801')).toHaveTextContent('感谢反馈，我们已优化响应时间！')

    // Edit reply once
    fireEvent.click(screen.getByTestId('merchant-edit-reply-801'))
    fireEvent.change(screen.getByTestId('merchant-reply-input-801'), {
      target: { value: '感谢反馈，现已提供 7×12 客服支持！' },
    })
    fireEvent.click(screen.getByTestId('merchant-reply-submit-801'))
    await waitFor(() => {
      expect(apiPut).toHaveBeenCalledWith('/merchant/reviews/801/reply', {
        text: '感谢反馈，现已提供 7×12 客服支持！',
      })
    })
    expect(await screen.findByTestId('merchant-reply-box-801')).toHaveTextContent('已编辑')
  })

  it('handles ?focus=<reviewId> deeplink 404 safely without showing cached text', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/merchant/reviews/summary') return Promise.resolve({ data: SUMMARY })
      if (url === '/merchant/reviews') {
        return Promise.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND' } } } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/merchant/reviews?focus=999']}>
        <Routes>
          <Route path="/merchant/reviews" element={<MerchantReviewsPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('merchant-review-focus-banner')).toHaveTextContent('#999')
    expect(await screen.findByText('该评价当前不可查看')).toBeInTheDocument()
    expect(apiGet).toHaveBeenCalledWith('/merchant/reviews', {
      params: { page: 1, pageSize: 20, reviewId: 999 },
    })
  })

  it('reloads filtered unreplied list after replying, steps back empty last page, and enforces code-point limit', async () => {
    const PAGE2_REVIEW: MerchantReviewItem = { ...REVIEW_UNREPLIED, id: 821, productName: '第二页待回复商品' }
    let replied821 = false
    let replied801 = false
    apiGet.mockImplementation((url: string, config?: { params?: { page?: number; replyStatus?: string } }) => {
      if (url === '/merchant/reviews/summary') {
        const pending = (replied801 ? 0 : 1) + (replied821 ? 0 : 1)
        return Promise.resolve({ data: { ...SUMMARY, pendingReplyCount: pending } })
      }
      if (url === '/merchant/reviews') {
        const reqPage = config?.params?.page ?? 1
        const status = config?.params?.replyStatus
        if (status === 'unreplied') {
          if (replied801 && replied821) {
            return Promise.resolve({ data: { items: [], total: 0, page: reqPage, pageSize: 20 } })
          }
          if (!replied821) {
            return Promise.resolve({
              data: {
                items: reqPage === 2 ? [PAGE2_REVIEW] : [REVIEW_UNREPLIED],
                total: 21,
                page: reqPage,
                pageSize: 20,
              },
            })
          }
          // After 821 is replied, page 2 is empty and total is 1 -> should step back to page 1
          return Promise.resolve({
            data: {
              items: reqPage === 1 ? [REVIEW_UNREPLIED] : [],
              total: 1,
              page: reqPage,
              pageSize: 20,
            },
          })
        }
        return Promise.resolve({ data: { items: [REVIEW_UNREPLIED], total: 1, page: 1, pageSize: 20 } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    apiPost.mockImplementation((url: string) => {
      if (url === '/merchant/reviews/821/reply') replied821 = true
      if (url === '/merchant/reviews/801/reply') replied801 = true
      return Promise.resolve({
        data: {
          text: '已收到',
          status: 'visible',
          createdAt: '2026-11-30T10:00:00.000Z',
          editedAt: null,
          editableUntil: '2026-12-07T10:00:00.000Z',
          contentVersion: 1,
          version: 1,
          moderationReasonCode: null,
          canEdit: true,
        },
      })
    })

    render(
      <MemoryRouter initialEntries={['/merchant/reviews']}>
        <Routes>
          <Route path="/merchant/reviews" element={<MerchantReviewsPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('merchant-review-card-801')
    fireEvent.change(screen.getByTestId('merchant-reviews-reply-filter'), { target: { value: 'unreplied' } })
    await screen.findByTestId('merchant-reviews-pagination')

    // Go to page 2 and reply to 821 (with emoji code-point check first)
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await screen.findByTestId('merchant-review-card-821')
    fireEvent.click(screen.getByTestId('merchant-open-reply-821'))
    const replyInput = screen.getByTestId('merchant-reply-input-821') as HTMLTextAreaElement
    expect(replyInput).not.toHaveAttribute('maxlength')
    const emoji300 = '✨'.repeat(300)
    fireEvent.change(replyInput, { target: { value: emoji300 } })
    expect(replyInput.value).toBe(emoji300)
    expect(screen.getByText('300/500')).toBeInTheDocument()
    fireEvent.change(replyInput, { target: { value: '🚀'.repeat(505) } })
    expect([...replyInput.value].length).toBe(500)
    expect(screen.getByText('500/500')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('merchant-reply-submit-821'))
    // Page 2 became empty -> steps back to page 1 showing 801, 821 removed
    expect(await screen.findByTestId('merchant-review-card-801')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-review-card-821')).not.toBeInTheDocument()

    // Reply to the final unreplied review 801 -> transitions to empty state
    fireEvent.click(screen.getByTestId('merchant-open-reply-801'))
    fireEvent.change(screen.getByTestId('merchant-reply-input-801'), { target: { value: '感谢支持' } })
    fireEvent.click(screen.getByTestId('merchant-reply-submit-801'))
    expect(await screen.findByText('暂无匹配的评价')).toBeInTheDocument()
  })

  it('reloads the live filter instead of stale filter when merchant changes replyStatus during submit', async () => {
    const requestedReplyStatuses: Array<string | undefined> = []
    apiGet.mockImplementation((url: string, config?: { params?: { replyStatus?: string } }) => {
      if (url === '/merchant/reviews/summary') return Promise.resolve({ data: SUMMARY })
      if (url === '/merchant/reviews') {
        const st = config?.params?.replyStatus
        requestedReplyStatuses.push(st)
        if (st === 'removed') {
          return Promise.resolve({ data: { items: [REVIEW_HIDDEN_REPLY], total: 1, page: 1, pageSize: 20 } })
        }
        return Promise.resolve({ data: { items: [REVIEW_UNREPLIED], total: 1, page: 1, pageSize: 20 } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    let finishReply!: () => void
    apiPost.mockImplementationOnce(
      () => new Promise((resolve) => {
        finishReply = () => resolve({
          data: {
            text: '感谢反馈',
            status: 'visible',
            createdAt: '2026-11-30T10:00:00.000Z',
            editedAt: null,
            editableUntil: '2026-12-07T10:00:00.000Z',
            contentVersion: 1,
            version: 1,
            moderationReasonCode: null,
            canEdit: true,
          },
        })
      }),
    )

    render(
      <MemoryRouter initialEntries={['/merchant/reviews']}>
        <Routes>
          <Route path="/merchant/reviews" element={<MerchantReviewsPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('merchant-review-card-801')
    fireEvent.click(screen.getByTestId('merchant-open-reply-801'))
    fireEvent.change(screen.getByTestId('merchant-reply-input-801'), { target: { value: '感谢反馈' } })
    fireEvent.click(screen.getByTestId('merchant-reply-submit-801'))

    // Switch filter to 'removed' while reply POST is still in-flight
    fireEvent.change(screen.getByTestId('merchant-reviews-reply-filter'), { target: { value: 'removed' } })
    expect(await screen.findByTestId('merchant-review-card-802')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-review-card-801')).not.toBeInTheDocument()

    // Now finish reply POST -> reload must query 'removed', NOT stale ''
    finishReply()
    await waitFor(() => {
      expect(requestedReplyStatuses.filter((s) => s === 'removed').length).toBeGreaterThanOrEqual(2)
    })
    expect(screen.getByTestId('merchant-review-card-802')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-review-card-801')).not.toBeInTheDocument()
    expect(requestedReplyStatuses[requestedReplyStatuses.length - 1]).toBe('removed')
  })
})
