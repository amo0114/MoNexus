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
    apiGet.mockImplementation((url: string) => {
      if (url === '/merchant/reviews/summary') return Promise.resolve({ data: SUMMARY })
      if (url === '/merchant/reviews') {
        return Promise.resolve({
          data: { items: [REVIEW_UNREPLIED, REVIEW_HIDDEN_REPLY], total: 2, page: 1, pageSize: 20 },
        })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    apiPost.mockResolvedValueOnce({
      data: {
        text: '感谢反馈，我们已优化响应时间！',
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
    apiPut.mockResolvedValueOnce({
      data: {
        text: '感谢反馈，现已提供 7×12 客服支持！',
        status: 'visible',
        createdAt: '2026-11-30T10:00:00.000Z',
        editedAt: '2026-11-30T11:00:00.000Z',
        editableUntil: '2026-12-07T10:00:00.000Z',
        contentVersion: 2,
        version: 2,
        moderationReasonCode: null,
        canEdit: false,
      },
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
})
