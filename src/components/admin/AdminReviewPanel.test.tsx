import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../stores/appStore'
import { useCapabilitiesStore } from '../../stores/adminCapabilities'
import { signInGovernedAdmin } from '../../test/adminAccess'
import { fx } from '../../test/governanceFixtures'
import AdminReviewPanel from './AdminReviewPanel'
import type { AdminReviewItem, AdminReviewReportItem } from '../../api/reviews'

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  default: { get: apiGet, post: apiPost, put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
}))

const ADMIN_REVIEW: AdminReviewItem = {
  id: 601,
  orderId: 4001,
  productId: 12,
  productName: '测试云卡密',
  merchantId: 8,
  user: { id: 33, email: 'buyer33@test.local' },
  rating: 2,
  comment: '包含疑似泄露内容',
  status: 'visible',
  createdAt: '2026-11-29T08:00:00.000Z',
  editedAt: null,
  isAnonymous: true,
  tagCodes: ['unstable_experience'],
  contentVersion: 1,
  version: 3,
  moderationReasonCode: null,
  moderatedAt: null,
  refunded: false,
  helpfulCount: 1,
  followUp: {
    text: '补充吐槽',
    status: 'visible',
    createdAt: '2026-11-30T08:00:00.000Z',
    contentVersion: 1,
    version: 1,
    moderationReasonCode: null,
  },
  merchantReply: {
    text: '不当回复内容',
    status: 'visible',
    createdAt: '2026-11-29T10:00:00.000Z',
    editedAt: null,
    editableUntil: '2026-12-06T10:00:00.000Z',
    contentVersion: 1,
    version: 2,
    moderationReasonCode: null,
    canEdit: false,
  },
  pendingReportCount: 2,
}

const REPORT_1: AdminReviewReportItem = {
  id: 901,
  reviewId: 601,
  target: 'review',
  targetContentVersion: 1,
  currentContentVersion: 1,
  contentChanged: false,
  reasonCode: 'secret_or_privacy',
  note: '疑似包含隐私',
  status: 'pending',
  createdAt: '2026-11-30T09:00:00.000Z',
  resolvedByUserId: null,
  resolvedAt: null,
  resolutionReasonCode: null,
  moderationActionId: null,
}

const REPORT_2_CHANGED: AdminReviewReportItem = {
  id: 902,
  reviewId: 601,
  target: 'merchant_reply',
  targetContentVersion: 1,
  currentContentVersion: 2,
  contentChanged: true,
  reasonCode: 'abuse',
  note: null,
  status: 'pending',
  createdAt: '2026-11-30T09:05:00.000Z',
  resolvedByUserId: null,
  resolvedAt: null,
  resolutionReasonCode: null,
  moderationActionId: null,
}

describe('AdminReviewPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, islandQueue: [], modalDepth: 0 })
    useCapabilitiesStore.setState({ identity: null, state: { status: 'idle' } })
    apiGet.mockImplementation((url: string) => {
      if (url === '/admin/reviews') {
        return Promise.resolve({ data: { items: [ADMIN_REVIEW], total: 1, page: 1, pageSize: 20 } })
      }
      if (url === '/admin/reviews/601/reports') {
        return Promise.resolve({ data: { items: [REPORT_1, REPORT_2_CHANGED], total: 2, page: 1, pageSize: 20 } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
  })

  it('hides moderation write actions when admin only has catalog.read', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read'] })
    render(<AdminReviewPanel />)

    expect(await screen.findByTestId('admin-review-card-601')).toBeInTheDocument()
    expect(screen.getByTestId('admin-open-reports-601')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-moderate-review-601')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-moderate-followup-601')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-moderate-reply-601')).not.toBeInTheDocument()
  })

  it('supports independent moderation and atomic hide+resolve reports when catalog.write is granted', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read', 'catalog.write'] })
    apiPost.mockResolvedValue({
      data: { actionId: 10, target: 'merchant_reply', status: 'removed', contentVersion: 1, version: 3, resolvedIds: [] },
    })

    render(<AdminReviewPanel />)
    await screen.findByTestId('admin-review-card-601')

    // Independently moderate merchant_reply with expectedVersion=2
    fireEvent.click(screen.getByTestId('admin-moderate-reply-601'))
    expect(await screen.findByTestId('admin-moderation-dialog')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('admin-moderation-reason'), { target: { value: 'abusive_or_harassment' } })
    fireEvent.click(screen.getByTestId('admin-moderation-confirm'))

    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith('/admin/reviews/601/moderation', {
        target: 'merchant_reply',
        action: 'hide',
        reasonCode: 'abusive_or_harassment',
        expectedVersion: 2,
      })
    })

    // Open reports modal -> select REPORT_1 -> REPORT_2 (different target) is disabled -> hide & resolve atomically
    fireEvent.click(screen.getByTestId('admin-open-reports-601'))
    expect(await screen.findByTestId('admin-report-row-901')).toBeInTheDocument()
    expect(screen.getByTestId('admin-report-changed-902')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('admin-report-select-901'))
    expect(screen.getByTestId('admin-report-select-902')).toBeDisabled()

    fireEvent.click(screen.getByTestId('admin-reports-hide-and-action-btn'))
    expect(await screen.findByTestId('admin-moderation-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('admin-moderation-confirm'))

    await waitFor(() => {
      expect(apiPost).toHaveBeenLastCalledWith('/admin/reviews/601/moderation', {
        target: 'review',
        action: 'hide',
        reasonCode: 'secret_or_privacy',
        expectedVersion: 3,
        reportIds: [901],
      })
    })
  })
})
