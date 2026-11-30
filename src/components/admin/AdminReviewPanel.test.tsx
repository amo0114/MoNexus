import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../stores/appStore'
import { useCapabilitiesStore } from '../../stores/adminCapabilities'
import { signInGovernedAdmin } from '../../test/adminAccess'
import { fx } from '../../test/governanceFixtures'
import AdminReviewPanel from './AdminReviewPanel'
import type { AdminReviewItem, AdminReviewModerationActionItem, AdminReviewReportItem } from '../../api/reviews'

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
        return Promise.resolve({
          data: { items: [REPORT_1, REPORT_2_CHANGED], total: 2, page: 1, pageSize: 20, moderationActions: [] },
        })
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

  it('never leaks previous review reports when opening another review fails, and allows retry', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read', 'catalog.write'] })
    const REVIEW_602: AdminReviewItem = { ...ADMIN_REVIEW, id: 602, productName: '另一款商品', pendingReportCount: 1 }
    const REPORT_602: AdminReviewReportItem = {
      ...REPORT_1,
      id: 955,
      reviewId: 602,
      note: '属于 602 的举报',
    }
    let fail602 = true
    apiGet.mockImplementation((url: string) => {
      if (url === '/admin/reviews') {
        return Promise.resolve({ data: { items: [ADMIN_REVIEW, REVIEW_602], total: 2, page: 1, pageSize: 20 } })
      }
      if (url === '/admin/reviews/601/reports') {
        return Promise.resolve({ data: { items: [REPORT_1], total: 1, page: 1, pageSize: 20, moderationActions: [] } })
      }
      if (url === '/admin/reviews/602/reports') {
        if (fail602) {
          return Promise.reject({ response: { status: 500, data: { error: { message: '服务暂不可用' } } } })
        }
        return Promise.resolve({ data: { items: [REPORT_602], total: 1, page: 1, pageSize: 20, moderationActions: [] } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })

    render(<AdminReviewPanel />)
    await screen.findByTestId('admin-review-card-601')
    await screen.findByTestId('admin-review-card-602')

    // Open review 601 reports first
    fireEvent.click(screen.getByTestId('admin-open-reports-601'))
    expect(await screen.findByTestId('admin-report-row-901')).toBeInTheDocument()

    // Close dialog via Escape and open review 602 whose request fails
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('admin-reports-dialog')).not.toBeInTheDocument())

    fireEvent.click(screen.getByTestId('admin-open-reports-602'))
    expect(await screen.findByTestId('admin-reports-error')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-report-row-901')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-reports-batch-bar')).not.toBeInTheDocument()

    // Retry succeeds and shows only 602's report
    fail602 = false
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(await screen.findByTestId('admin-report-row-955')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-report-row-901')).not.toBeInTheDocument()
  })

  it('links remaining pending reports on already-hidden content to existing hide action across pages and reopen', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read', 'catalog.write'] })
    const HIDDEN_REVIEW: AdminReviewItem = {
      ...ADMIN_REVIEW,
      status: 'removed',
      version: 4,
      moderationReasonCode: 'secret_or_privacy',
      moderatedAt: '2026-11-30T10:00:00.000Z',
      pendingReportCount: 21,
    }
    const HIDE_ACTION: AdminReviewModerationActionItem = {
      id: 77,
      target: 'review',
      targetContentVersion: 1,
      action: 'hide',
      reasonCode: 'secret_or_privacy',
      actorUserId: 1,
      createdAt: '2026-11-30T10:00:00.000Z',
    }
    const PAGE2_REPORT: AdminReviewReportItem = { ...REPORT_1, id: 921, note: '第二页剩余举报' }
    let page2Resolved = false
    apiGet.mockImplementation((url: string, config?: { params?: { page?: number } }) => {
      if (url === '/admin/reviews') {
        return Promise.resolve({ data: { items: [HIDDEN_REVIEW], total: 1, page: 1, pageSize: 20 } })
      }
      if (url === '/admin/reviews/601/reports') {
        const reqPage = config?.params?.page ?? 1
        if (reqPage === 2) {
          return Promise.resolve({
            data: {
              items: page2Resolved ? [] : [PAGE2_REPORT],
              total: page2Resolved ? 20 : 21,
              page: 2,
              pageSize: 20,
              moderationActions: [HIDE_ACTION],
            },
          })
        }
        return Promise.resolve({
          data: {
            items: [REPORT_1],
            total: page2Resolved ? 20 : 21,
            page: 1,
            pageSize: 20,
            moderationActions: [HIDE_ACTION],
          },
        })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    apiPost.mockImplementation(() => {
      page2Resolved = true
      return Promise.resolve({ data: { resolvedIds: [921] } })
    })

    render(<AdminReviewPanel />)
    await screen.findByTestId('admin-review-card-601')

    // Reopened workbench: review is already hidden, open reports and jump to page 2
    fireEvent.click(screen.getByTestId('admin-open-reports-601'))
    expect(await screen.findByTestId('admin-report-row-901')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByTestId('admin-report-row-921')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('admin-report-select-921'))
    expect(screen.queryByTestId('admin-reports-hide-and-action-btn')).not.toBeInTheDocument()
    expect(screen.getByTestId('admin-reports-action-select')).toHaveValue('77')

    fireEvent.click(screen.getByTestId('admin-reports-link-action-btn'))
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith('/admin/reviews/601/reports/resolve', {
        ids: [921],
        target: 'review',
        targetContentVersion: 1,
        decision: 'actioned',
        reasonCode: 'secret_or_privacy',
        moderationActionId: 77,
      })
    })
    // Page 2 became empty -> automatically steps back to page 1
    expect(await screen.findByTestId('admin-report-row-901')).toBeInTheDocument()
  })

  it('enforces Unicode code-point limits on moderation note input', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read', 'catalog.write'] })
    render(<AdminReviewPanel />)
    await screen.findByTestId('admin-review-card-601')

    fireEvent.click(screen.getByTestId('admin-moderate-review-601'))
    const noteInput = await screen.findByTestId('admin-moderation-note') as HTMLTextAreaElement
    expect(noteInput).not.toHaveAttribute('maxlength')

    const emoji150 = '🚀'.repeat(150)
    fireEvent.change(noteInput, { target: { value: emoji150 } })
    expect(noteInput.value).toBe(emoji150)
    expect(screen.getByText('150/200')).toBeInTheDocument()

    fireEvent.change(noteInput, { target: { value: '🚀'.repeat(210) } })
    expect([...noteInput.value].length).toBe(200)
    expect(screen.getByText('200/200')).toBeInTheDocument()
  })

  it('reloads the live filter instead of stalling in loading when filter switches during report resolution', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['catalog.read', 'catalog.write'] })
    const DISMISSED_REPORT: AdminReviewReportItem = {
      ...REPORT_1,
      id: 988,
      status: 'dismissed',
      note: '此前已驳回举报',
      resolvedByUserId: 1,
      resolvedAt: '2026-11-30T10:00:00.000Z',
      resolutionReasonCode: 'false_or_irrelevant',
    }
    const requestedStatuses: Array<string | undefined> = []
    apiGet.mockImplementation((url: string, config?: { params?: { status?: string } }) => {
      if (url === '/admin/reviews') {
        return Promise.resolve({ data: { items: [ADMIN_REVIEW], total: 1, page: 1, pageSize: 20 } })
      }
      if (url === '/admin/reviews/601/reports') {
        const st = config?.params?.status
        requestedStatuses.push(st)
        if (st === 'dismissed') {
          return Promise.resolve({ data: { items: [DISMISSED_REPORT], total: 1, page: 1, pageSize: 20, moderationActions: [] } })
        }
        return Promise.resolve({ data: { items: [REPORT_1], total: 1, page: 1, pageSize: 20, moderationActions: [] } })
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`))
    })
    let finishResolve!: () => void
    apiPost.mockImplementationOnce(
      () => new Promise((resolve) => {
        finishResolve = () => resolve({ data: { resolvedIds: [901] } })
      }),
    )

    render(<AdminReviewPanel />)
    await screen.findByTestId('admin-review-card-601')
    fireEvent.click(screen.getByTestId('admin-open-reports-601'))
    await screen.findByTestId('admin-report-row-901')

    // Start dismissing pending report 901
    fireEvent.click(screen.getByTestId('admin-report-select-901'))
    fireEvent.click(screen.getByTestId('admin-reports-dismiss-btn'))

    // Immediately switch status filter to 'dismissed' while dismiss POST is in-flight
    fireEvent.change(screen.getByLabelText('举报状态筛选'), { target: { value: 'dismissed' } })
    expect(await screen.findByTestId('admin-report-row-988')).toBeInTheDocument()

    // Now finish the in-flight dismiss mutation
    finishResolve()
    await waitFor(() => {
      expect(requestedStatuses.filter((s) => s === 'dismissed').length).toBeGreaterThanOrEqual(2)
    })
    // Queue stays on 'dismissed' without stalling in loading or re-fetching stale 'pending'
    expect(screen.getByTestId('admin-report-row-988')).toBeInTheDocument()
    expect(screen.queryByText('加载中…')).not.toBeInTheDocument()
    expect(requestedStatuses[requestedStatuses.length - 1]).toBe('dismissed')
  })
})
