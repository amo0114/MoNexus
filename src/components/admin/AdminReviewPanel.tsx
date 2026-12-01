import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Flag,
  Loader2,
  MessageSquarePlus,
  MessageSquareWarning,
  RefreshCw,
  RotateCcw,
  Search,
  Store,
  ThumbsUp,
} from 'lucide-react'
import {
  getAdminReviewReports,
  getAdminReviews,
  moderateAdminReview,
  resolveAdminReviewReports,
  type AdminReviewItem,
  type AdminReviewModerationActionItem,
  type AdminReviewReportItem,
} from '../../api/reviews'
import {
  clampReviewCodePoints,
  countReviewCodePoints,
  DISMISS_REPORT_REASONS,
  getReviewErrorMessage,
  HIDE_MODERATION_REASONS,
  MAX_REVIEW_NOTE_LENGTH,
  moderationReasonLabel,
  RESTORE_MODERATION_REASONS,
  REVIEW_MODERATION_REASON_LABELS,
  REVIEW_REPORT_REASON_LABELS,
  REVIEW_TAG_MAP,
  REVIEW_TARGET_LABELS,
  type ReviewContentStatus,
  type ReviewModerationActionKind,
  type ReviewModerationReason,
  type ReviewReplyStatus,
  type ReviewReportStatus,
  type ReviewTarget,
} from '../../domain/reviews'
import { useAppStore } from '../../stores/appStore'
import { useTabActions } from '../../auth/adminAccess'
import { showCompletionToast } from '../../lib/completionFeedback'
import { formatDate, formatDateTime } from '../../utils/datetime'
import StarRating from '../ui/StarRating'
import EmptyState from '../ui/EmptyState'
import ErrorState from '../ui/ErrorState'
import AdminPagination from './AdminPagination'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'

interface ModerationModalState {
  review: AdminReviewItem
  target: ReviewTarget
  action: ReviewModerationActionKind
  expectedVersion: number
  reportIds?: number[]
}

interface ReportsSnapshot {
  key: string
  items: AdminReviewReportItem[]
  total: number
  moderationActions: AdminReviewModerationActionItem[]
}

const MAX_BATCH_REPORTS = 50

function reportsQueryKey(
  reviewId: number,
  page: number,
  status: ReviewReportStatus | '',
  target: ReviewTarget | '',
): string {
  return `${reviewId}:${page}:${status}:${target}`
}

function StatusBadge({ status }: { status: ReviewContentStatus }) {
  return status === 'visible' ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-primary)]">
      <Eye className="w-3 h-3" aria-hidden="true" />
      展示中
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-danger-text)]">
      <EyeOff className="w-3 h-3" aria-hidden="true" />
      已隐藏
    </span>
  )
}

export default function AdminReviewPanel() {
  const showToast = useAppStore((s) => s.showToast)
  const can = useTabActions('reviews')
  const canModerate = can('moderate')

  const [items, setItems] = useState<AdminReviewItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Filters
  const [searchDraft, setSearchDraft] = useState('')
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState<ReviewContentStatus | ''>('')
  const [ratingFilter, setRatingFilter] = useState<number | ''>('')
  const [replyStatusFilter, setReplyStatusFilter] = useState<ReviewReplyStatus | ''>('')
  const [reportedOnly, setReportedOnly] = useState(false)
  const [productIdDraft, setProductIdDraft] = useState('')
  const [merchantIdDraft, setMerchantIdDraft] = useState('')

  // Moderation modal state
  const [moderationModal, setModerationModal] = useState<ModerationModalState | null>(null)
  const [modReason, setModReason] = useState<ReviewModerationReason>('policy_violation')
  const [modNote, setModNote] = useState('')
  const [submittingMod, setSubmittingMod] = useState(false)

  // Reports modal state (strictly scoped by reviewId + page + filters)
  const [reportsReview, setReportsReview] = useState<AdminReviewItem | null>(null)
  const [reportsSnapshot, setReportsSnapshot] = useState<ReportsSnapshot | null>(null)
  const [reportsError, setReportsError] = useState<{ key: string; message: string } | null>(null)
  const [reportsPage, setReportsPage] = useState(1)
  const [reportsLoading, setReportsLoading] = useState(false)
  const [reportStatusFilter, setReportStatusFilter] = useState<ReviewReportStatus | ''>('pending')
  const [reportTargetFilter, setReportTargetFilter] = useState<ReviewTarget | ''>('')
  const [selectedReports, setSelectedReports] = useState<{ key: string; ids: number[] }>({ key: '', ids: [] })
  const [dismissReason, setDismissReason] = useState<ReviewModerationReason>('false_or_irrelevant')
  const [selectedActionChoice, setSelectedActionChoice] = useState<{ selectionKey: string; actionId: number } | null>(null)
  const [resolvingReports, setResolvingReports] = useState(false)

  const listReqRef = useRef(0)
  const reportsReqRef = useRef(0)
  const activeReportsQueryRef = useRef<{
    reviewId: number
    page: number
    status: ReviewReportStatus | ''
    target: ReviewTarget | ''
  } | null>(null)
  activeReportsQueryRef.current = reportsReview
    ? {
        reviewId: reportsReview.id,
        page: reportsPage,
        status: reportStatusFilter,
        target: reportTargetFilter,
      }
    : null

  useEffect(() => {
    if (q === searchDraft.trim()) return
    const timer = setTimeout(() => {
      setQ(searchDraft.trim())
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [searchDraft, q])

  const parsedProductId = /^[1-9]\d{0,9}$/.test(productIdDraft.trim()) ? Number(productIdDraft.trim()) : undefined
  const parsedMerchantId = /^[1-9]\d{0,9}$/.test(merchantIdDraft.trim()) ? Number(merchantIdDraft.trim()) : undefined

  const loadReviews = useCallback(async () => {
    const reqId = ++listReqRef.current
    setLoading(true)
    setError(null)
    try {
      const data = await getAdminReviews({
        page,
        pageSize: 20,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(ratingFilter !== '' ? { rating: ratingFilter } : {}),
        ...(replyStatusFilter ? { replyStatus: replyStatusFilter } : {}),
        ...(reportedOnly ? { reportedOnly: true } : {}),
        ...(parsedProductId != null ? { productId: parsedProductId } : {}),
        ...(parsedMerchantId != null ? { merchantId: parsedMerchantId } : {}),
        ...(q ? { q } : {}),
      })
      if (reqId !== listReqRef.current) return
      setItems(data.items)
      setTotal(data.total)
      // Keep open reports modal synced with latest review versions if present
      setReportsReview((prev) => (prev ? data.items.find((item) => item.id === prev.id) ?? prev : null))
    } catch (err) {
      if (reqId !== listReqRef.current) return
      setError(getReviewErrorMessage(err, '加载评价治理列表失败'))
    } finally {
      if (reqId === listReqRef.current) setLoading(false)
    }
  }, [page, statusFilter, ratingFilter, replyStatusFilter, reportedOnly, parsedProductId, parsedMerchantId, q])

  const loadReviewsRef = useRef(loadReviews)
  loadReviewsRef.current = loadReviews

  useEffect(() => {
    void loadReviews()
  }, [loadReviews])

  const loadReports = useCallback(async (reviewId: number, p: number, st: ReviewReportStatus | '', tgt: ReviewTarget | '') => {
    const reqId = ++reportsReqRef.current
    const key = reportsQueryKey(reviewId, p, st, tgt)
    const matchesLiveQuery = () => {
      const live = activeReportsQueryRef.current
      return Boolean(live && reportsQueryKey(live.reviewId, live.page, live.status, live.target) === key)
    }
    setReportsLoading(true)
    setReportsError(null)
    setSelectedReports({ key, ids: [] })
    try {
      const data = await getAdminReviewReports(reviewId, {
        page: p,
        pageSize: 20,
        ...(st ? { status: st } : {}),
        ...(tgt ? { target: tgt } : {}),
      })
      if (reqId !== reportsReqRef.current || !matchesLiveQuery()) return
      if (data.items.length === 0 && p > 1) {
        const lastPage = Math.max(1, Math.ceil(data.total / 20))
        if (lastPage < p) {
          setReportsPage(lastPage)
          return
        }
      }
      setReportsSnapshot({
        key,
        items: data.items,
        total: data.total,
        moderationActions: data.moderationActions ?? [],
      })
      setReportsError(null)
      setSelectedReports({ key, ids: [] })
    } catch (err) {
      if (reqId !== reportsReqRef.current || !matchesLiveQuery()) return
      const message = getReviewErrorMessage(err, '加载举报列表失败')
      setReportsSnapshot(null)
      setSelectedReports({ key: '', ids: [] })
      setReportsError({ key, message })
      showToast(message, 'error')
    } finally {
      if (reqId === reportsReqRef.current) setReportsLoading(false)
    }
  }, [showToast])

  const reloadOpenReports = useCallback(async (reviewId: number) => {
    const live = activeReportsQueryRef.current
    if (!live || live.reviewId !== reviewId) return
    await loadReports(live.reviewId, live.page, live.status, live.target)
  }, [loadReports])

  const reportsReviewId = reportsReview?.id ?? null

  useEffect(() => {
    if (reportsReviewId == null) return
    void loadReports(reportsReviewId, reportsPage, reportStatusFilter, reportTargetFilter)
  }, [reportsReviewId, reportsPage, reportStatusFilter, reportTargetFilter, loadReports])

  function openReportsModal(review: AdminReviewItem) {
    reportsReqRef.current += 1
    setReportsSnapshot(null)
    setReportsError(null)
    setSelectedReports({ key: '', ids: [] })
    setSelectedActionChoice(null)
    setReportsReview(review)
    setReportsPage(1)
    setReportStatusFilter('pending')
    setReportTargetFilter('')
  }

  function closeReportsModal() {
    reportsReqRef.current += 1
    setReportsReview(null)
    setReportsSnapshot(null)
    setReportsError(null)
    setSelectedReports({ key: '', ids: [] })
    setSelectedActionChoice(null)
  }

  function openModeration(state: ModerationModalState) {
    setModerationModal(state)
    setModReason(state.action === 'hide' ? 'secret_or_privacy' : 'mistake_or_appeal')
    setModNote('')
  }

  async function handleConfirmModeration() {
    if (!moderationModal) return
    const trimmedNote = modNote.trim()
    if (countReviewCodePoints(trimmedNote) > MAX_REVIEW_NOTE_LENGTH) {
      showToast(`内部备注不能超过 ${MAX_REVIEW_NOTE_LENGTH} 字`, 'error')
      return
    }
    const targetReviewId = moderationModal.review.id
    setSubmittingMod(true)
    try {
      await moderateAdminReview(targetReviewId, {
        target: moderationModal.target,
        action: moderationModal.action,
        reasonCode: modReason,
        expectedVersion: moderationModal.expectedVersion,
        ...(trimmedNote ? { note: trimmedNote } : {}),
        ...(moderationModal.reportIds && moderationModal.reportIds.length > 0
          ? { reportIds: moderationModal.reportIds }
          : {}),
      })
      showCompletionToast(
        moderationModal.action === 'hide'
          ? `已隐藏${REVIEW_TARGET_LABELS[moderationModal.target]}`
          : `已恢复${REVIEW_TARGET_LABELS[moderationModal.target]}`,
      )
      setModerationModal(null)
      await loadReviewsRef.current()
      await reloadOpenReports(targetReviewId)
    } catch (err) {
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      showToast(getReviewErrorMessage(err, '治理操作失败'), 'error')
      if (code === 'STATE_CONFLICT') {
        setModerationModal(null)
        await loadReviewsRef.current()
        await reloadOpenReports(targetReviewId)
      }
    } finally {
      setSubmittingMod(false)
    }
  }

  const currentReportsKey = reportsReview
    ? reportsQueryKey(reportsReview.id, reportsPage, reportStatusFilter, reportTargetFilter)
    : null
  const activeReportsError = currentReportsKey && reportsError?.key === currentReportsKey
    ? reportsError.message
    : null
  const hasLoadedCurrentReports = Boolean(
    currentReportsKey
    && reportsSnapshot?.key === currentReportsKey
    && !reportsLoading
    && !activeReportsError,
  )
  const activeReports = hasLoadedCurrentReports && reportsSnapshot ? reportsSnapshot.items : []
  const activeReportsTotal = hasLoadedCurrentReports && reportsSnapshot ? reportsSnapshot.total : 0
  const activeModerationActions = hasLoadedCurrentReports && reportsSnapshot
    ? reportsSnapshot.moderationActions
    : []

  const selectedReportIds = currentReportsKey && hasLoadedCurrentReports && selectedReports.key === currentReportsKey
    ? selectedReports.ids.filter((id) => activeReports.some((r) => r.id === id && r.status === 'pending'))
    : []

  // Batch report selection: enforce same (target, targetContentVersion) per contract §5.
  const firstSelectedReport = activeReports.find((r) => selectedReportIds.includes(r.id)) ?? null

  const matchingHideActions = firstSelectedReport
    ? activeModerationActions.filter(
        (action) =>
          action.action === 'hide'
          && action.target === firstSelectedReport.target
          && action.targetContentVersion === firstSelectedReport.targetContentVersion,
      )
    : []

  const actionSelectionKey = firstSelectedReport && currentReportsKey
    ? `${currentReportsKey}:${firstSelectedReport.target}:${firstSelectedReport.targetContentVersion}`
    : ''
  const selectedModerationAction = matchingHideActions.find(
    (action) =>
      selectedActionChoice?.selectionKey === actionSelectionKey
      && action.id === selectedActionChoice.actionId,
  ) ?? matchingHideActions[0] ?? null

  function isReportSelectable(report: AdminReviewReportItem): boolean {
    if (!hasLoadedCurrentReports || report.status !== 'pending') return false
    if (!firstSelectedReport) return true
    if (selectedReportIds.includes(report.id)) return true
    return (
      selectedReportIds.length < MAX_BATCH_REPORTS
      && report.target === firstSelectedReport.target
      && report.targetContentVersion === firstSelectedReport.targetContentVersion
    )
  }

  function toggleReportSelection(report: AdminReviewReportItem) {
    if (!currentReportsKey || !hasLoadedCurrentReports) return
    if (selectedReportIds.includes(report.id)) {
      setSelectedReports({
        key: currentReportsKey,
        ids: selectedReportIds.filter((id) => id !== report.id),
      })
      return
    }
    if (!isReportSelectable(report)) return
    setSelectedReports({
      key: currentReportsKey,
      ids: [...selectedReportIds, report.id],
    })
  }

  async function handleDismissSelectedReports() {
    if (!reportsReview || !hasLoadedCurrentReports || !firstSelectedReport || selectedReportIds.length === 0) return
    const targetReviewId = reportsReview.id
    setResolvingReports(true)
    try {
      await resolveAdminReviewReports(targetReviewId, {
        ids: selectedReportIds,
        target: firstSelectedReport.target,
        targetContentVersion: firstSelectedReport.targetContentVersion,
        decision: 'dismissed',
        reasonCode: dismissReason,
      })
      showCompletionToast(`已驳回 ${selectedReportIds.length} 条举报`)
      await loadReviewsRef.current()
      await reloadOpenReports(targetReviewId)
    } catch (err) {
      showToast(getReviewErrorMessage(err, '批量驳回举报失败'), 'error')
      await reloadOpenReports(targetReviewId)
    } finally {
      setResolvingReports(false)
    }
  }

  async function handleActionSelectedReports() {
    if (
      !reportsReview
      || !hasLoadedCurrentReports
      || !firstSelectedReport
      || selectedReportIds.length === 0
      || !selectedModerationAction
    ) {
      return
    }
    const targetReviewId = reportsReview.id
    setResolvingReports(true)
    try {
      await resolveAdminReviewReports(targetReviewId, {
        ids: selectedReportIds,
        target: firstSelectedReport.target,
        targetContentVersion: firstSelectedReport.targetContentVersion,
        decision: 'actioned',
        reasonCode: selectedModerationAction.reasonCode,
        moderationActionId: selectedModerationAction.id,
      })
      showCompletionToast(`已关联处置 #${selectedModerationAction.id} 并结案 ${selectedReportIds.length} 条举报`)
      await loadReviewsRef.current()
      await reloadOpenReports(targetReviewId)
    } catch (err) {
      showToast(getReviewErrorMessage(err, '关联处置结案失败'), 'error')
      await reloadOpenReports(targetReviewId)
    } finally {
      setResolvingReports(false)
    }
  }

  function canHideAndResolveSelected(): { allowed: boolean; expectedVersion: number | null; reason?: string } {
    if (!reportsReview || !firstSelectedReport || selectedReportIds.length === 0) {
      return { allowed: false, expectedVersion: null }
    }
    if (firstSelectedReport.contentChanged) {
      return { allowed: false, expectedVersion: null, reason: '被举报版本已变更，不能直接随当前版本隐藏结案' }
    }
    if (firstSelectedReport.target === 'review') {
      if (reportsReview.status !== 'visible') return { allowed: false, expectedVersion: null, reason: '主评价已处于隐藏状态' }
      return { allowed: true, expectedVersion: reportsReview.version }
    }
    if (firstSelectedReport.target === 'follow_up') {
      if (!reportsReview.followUp || reportsReview.followUp.status !== 'visible') {
        return { allowed: false, expectedVersion: null, reason: '追评已隐藏或不存在' }
      }
      return { allowed: true, expectedVersion: reportsReview.followUp.version }
    }
    if (!reportsReview.merchantReply || reportsReview.merchantReply.status !== 'visible') {
      return { allowed: false, expectedVersion: null, reason: '商家回复已隐藏或不存在' }
    }
    return { allowed: true, expectedVersion: reportsReview.merchantReply.version }
  }

  const hideAndResolveCheck = canHideAndResolveSelected()

  return (
    <div className="space-y-5" data-testid="admin-review-panel">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
            <MessageSquareWarning className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />
            评价治理
          </h2>
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            审核商品评价、买家追评与商家回复；三类内容可独立隐藏与恢复，所有处置同步写入审计日志。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadReviews()}
          className="btn-secondary btn-sm inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          刷新
        </button>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
        <div className="relative sm:col-span-2">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none" />
          <input
            type="search"
            value={searchDraft}
            maxLength={100}
            aria-label="搜索商品名或首评正文"
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="搜索商品名或首评正文..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)]"
            data-testid="admin-reviews-search"
          />
        </div>

        <select
          aria-label="主评价状态"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter((e.target.value || '') as ReviewContentStatus | '')
            setPage(1)
          }}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
          data-testid="admin-reviews-status-filter"
        >
          <option value="">全部主评状态</option>
          <option value="visible">展示中</option>
          <option value="removed">已隐藏</option>
        </select>

        <select
          aria-label="回复状态"
          value={replyStatusFilter}
          onChange={(e) => {
            setReplyStatusFilter((e.target.value || '') as ReviewReplyStatus | '')
            setPage(1)
          }}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
          data-testid="admin-reviews-reply-filter"
        >
          <option value="">全部回复状态</option>
          <option value="unreplied">未回复</option>
          <option value="replied">已回复</option>
          <option value="removed">回复已隐藏</option>
        </select>

        <select
          aria-label="按星级筛选"
          value={ratingFilter}
          onChange={(e) => {
            setRatingFilter(e.target.value ? Number(e.target.value) : '')
            setPage(1)
          }}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
        >
          <option value="">全部星级</option>
          <option value="5">5 星</option>
          <option value="4">4 星</option>
          <option value="3">3 星</option>
          <option value="2">2 星</option>
          <option value="1">1 星</option>
        </select>

        <input
          type="text"
          inputMode="numeric"
          value={productIdDraft}
          onChange={(e) => {
            setProductIdDraft(e.target.value)
            setPage(1)
          }}
          placeholder="商品 ID"
          aria-label="按商品 ID 筛选"
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
        />

        <input
          type="text"
          inputMode="numeric"
          value={merchantIdDraft}
          onChange={(e) => {
            setMerchantIdDraft(e.target.value)
            setPage(1)
          }}
          placeholder="商家 ID"
          aria-label="按商家 ID 筛选"
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
        />

        <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={reportedOnly}
            onChange={(e) => {
              setReportedOnly(e.target.checked)
              setPage(1)
            }}
            className="accent-[var(--color-primary)] cursor-pointer"
            data-testid="admin-reviews-reported-only"
          />
          仅看有待处理举报
        </label>
      </div>

      {/* Content */}
      {loading ? (
        <div className="flex items-center justify-center py-12 gap-2 text-sm text-[var(--color-text-muted)]" role="status">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          正在加载评价列表…
        </div>
      ) : error ? (
        <ErrorState title="加载失败" description={error} onRetry={() => void loadReviews()} />
      ) : items.length === 0 ? (
        <EmptyState icon={MessageSquareWarning} title="暂无匹配的评价记录" description="尝试调整筛选条件后再试。" />
      ) : (
        <>
          <div className="space-y-3.5">
            {items.map((review) => (
              <article
                key={review.id}
                data-testid={`admin-review-card-${review.id}`}
                className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-3"
              >
                {/* Meta Header */}
                <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-[var(--color-border)]">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-[var(--color-text-muted)]">#{review.id}</span>
                      <StatusBadge status={review.status} />
                      <StarRating value={review.rating} />
                      {review.pendingReportCount > 0 && (
                        <span
                          data-testid={`admin-review-pending-reports-${review.id}`}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-danger-text)] tabular-nums"
                        >
                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          待处理举报 {review.pendingReportCount}
                        </span>
                      )}
                      {review.isAnonymous && (
                        <span className="rounded px-1.5 py-0.5 text-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]">
                          买家匿名
                        </span>
                      )}
                      {review.refunded && (
                        <span className="rounded px-1.5 py-0.5 text-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]">
                          订单已退款
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--color-text-muted)]">
                      <span className="font-semibold text-[var(--color-text)]">{review.productName}</span>
                      <span className="font-mono">商品 #{review.productId}</span>
                      <span>·</span>
                      <span className="font-mono">订单 #{review.orderId}</span>
                      <span>·</span>
                      <span>{review.merchantId != null ? `商家 #${review.merchantId}` : '平台自营'}</span>
                      <span>·</span>
                      <span className="font-mono">{review.user.email} (#{review.user.id})</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openReportsModal(review)}
                      className="btn-secondary btn-sm inline-flex items-center gap-1 text-xs"
                      data-testid={`admin-open-reports-${review.id}`}
                    >
                      <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                      举报记录{review.pendingReportCount > 0 ? ` (${review.pendingReportCount})` : ''}
                    </button>
                    {canModerate && (
                      <button
                        type="button"
                        onClick={() =>
                          openModeration({
                            review,
                            target: 'review',
                            action: review.status === 'visible' ? 'hide' : 'restore',
                            expectedVersion: review.version,
                          })
                        }
                        className={
                          review.status === 'visible'
                            ? 'inline-flex items-center gap-1 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-danger-text)] cursor-pointer'
                            : 'btn-primary btn-sm inline-flex items-center gap-1 text-xs'
                        }
                        data-testid={`admin-moderate-review-${review.id}`}
                      >
                        {review.status === 'visible' ? (
                          <>
                            <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                            隐藏主评
                          </>
                        ) : (
                          <>
                            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                            恢复主评
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Main Review Content */}
                <div className="space-y-2">
                  {review.tagCodes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {review.tagCodes.map((code) => (
                        <span
                          key={code}
                          className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]"
                        >
                          {REVIEW_TAG_MAP[code]?.label ?? code}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                    {review.comment ?? <span className="italic text-xs text-[var(--color-text-muted)]">无文字正文</span>}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
                    <span>发布于 {formatDateTime(review.createdAt)}{review.editedAt ? ` · 修改于 ${formatDateTime(review.editedAt)}` : ''}</span>
                    <span className="inline-flex items-center gap-0.5 tabular-nums">
                      <ThumbsUp className="w-3 h-3" aria-hidden="true" /> {review.helpfulCount}
                    </span>
                    <span className="font-mono">v{review.version} / 内容 v{review.contentVersion}</span>
                    {review.status === 'removed' && (
                      <span className="text-[var(--color-danger-text)]">
                        当前隐藏原因：{moderationReasonLabel(review.moderationReasonCode)}
                        {review.moderatedAt ? ` (${formatDate(review.moderatedAt)})` : ''}
                      </span>
                    )}
                  </div>
                </div>

                {/* Independent Follow-Up Governance Card */}
                {review.followUp && (
                  <div
                    className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 space-y-1.5"
                    data-testid={`admin-review-followup-${review.id}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)]">
                          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                          买家追评
                        </span>
                        <StatusBadge status={review.followUp.status} />
                        <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                          v{review.followUp.version} / 内容 v{review.followUp.contentVersion}
                        </span>
                      </div>
                      {canModerate && (
                        <button
                          type="button"
                          onClick={() =>
                            openModeration({
                              review,
                              target: 'follow_up',
                              action: review.followUp!.status === 'visible' ? 'hide' : 'restore',
                              expectedVersion: review.followUp!.version,
                            })
                          }
                          className="text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer"
                          data-testid={`admin-moderate-followup-${review.id}`}
                        >
                          {review.followUp.status === 'visible' ? '隐藏追评' : '恢复追评'}
                        </button>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {review.followUp.text}
                    </p>
                    {review.followUp.status === 'removed' && (
                      <p className="text-[11px] text-[var(--color-danger-text)]">
                        隐藏原因：{moderationReasonLabel(review.followUp.moderationReasonCode)}
                      </p>
                    )}
                  </div>
                )}

                {/* Independent Merchant Reply Governance Card */}
                {review.merchantReply && (
                  <div
                    className="rounded-xl border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_4%,var(--color-surface))] p-3 space-y-1.5"
                    data-testid={`admin-review-reply-${review.id}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
                          <Store className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                          商家回复
                        </span>
                        <StatusBadge status={review.merchantReply.status} />
                        <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                          v{review.merchantReply.version} / 内容 v{review.merchantReply.contentVersion}
                        </span>
                      </div>
                      {canModerate && (
                        <button
                          type="button"
                          onClick={() =>
                            openModeration({
                              review,
                              target: 'merchant_reply',
                              action: review.merchantReply!.status === 'visible' ? 'hide' : 'restore',
                              expectedVersion: review.merchantReply!.version,
                            })
                          }
                          className="text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer"
                          data-testid={`admin-moderate-reply-${review.id}`}
                        >
                          {review.merchantReply.status === 'visible' ? '隐藏回复' : '恢复回复'}
                        </button>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {review.merchantReply.text}
                    </p>
                    {review.merchantReply.status === 'removed' && (
                      <p className="text-[11px] text-[var(--color-danger-text)]">
                        隐藏原因：{moderationReasonLabel(review.merchantReply.moderationReasonCode)}
                      </p>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>

          <AdminPagination
            page={page}
            total={total}
            pageSize={20}
            onPageChange={setPage}
            hideOnSinglePage
            testId="admin-reviews-pagination"
          />
        </>
      )}

      {/* Moderation Confirmation Modal */}
      {moderationModal && (
        <Dialog open={Boolean(moderationModal)} onOpenChange={(o) => { if (!o && !submittingMod) setModerationModal(null) }}>
          <DialogContent className="!z-[130] max-w-md" data-testid="admin-moderation-dialog">
            <DialogTitle>
              {moderationModal.action === 'hide' ? '隐藏' : '恢复'}
              {REVIEW_TARGET_LABELS[moderationModal.target]}（评价 #{moderationModal.review.id}）
            </DialogTitle>
            <DialogDescription>
              {moderationModal.action === 'hide'
                ? moderationModal.target === 'review'
                  ? '隐藏主评价会立即从公开页、商家工作台与商品评分聚合中撤回；后续可按需恢复。'
                  : '仅独立隐藏该子内容，不影响买家主评价星级与其他部分。'
                : '恢复后将重新对外展示（若恢复主评，已被独立隐藏的追评或商家回复仍保持隐藏状态）。'}
            </DialogDescription>

            <div className="mt-4 space-y-3">
              {moderationModal.reportIds && moderationModal.reportIds.length > 0 && (
                <div className="rounded-lg border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3 py-2 text-xs text-[var(--color-primary)]">
                  将同事务结案选中的 {moderationModal.reportIds.length} 条举报（标记为已处理）
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[var(--color-text)] mb-1.5">
                  治理原因
                </label>
                <select
                  value={modReason}
                  onChange={(e) => setModReason(e.target.value as ReviewModerationReason)}
                  className="input w-full text-xs"
                  data-testid="admin-moderation-reason"
                >
                  {(moderationModal.action === 'hide' ? HIDE_MODERATION_REASONS : RESTORE_MODERATION_REASONS).map((code) => (
                    <option key={code} value={code}>
                      {REVIEW_MODERATION_REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--color-text)] mb-1.5">
                  内部备注（可选，200 字内，勿粘贴敏感凭据）
                </label>
                <textarea
                  value={modNote}
                  onChange={(e) => setModNote(clampReviewCodePoints(e.target.value, MAX_REVIEW_NOTE_LENGTH))}
                  className="input min-h-[72px] w-full text-xs resize-y"
                  placeholder="补充处理说明..."
                  data-testid="admin-moderation-note"
                />
                <div className="mt-1 text-right text-[11px] tabular-nums text-[var(--color-text-muted)]">
                  {countReviewCodePoints(modNote)}/{MAX_REVIEW_NOTE_LENGTH}
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={submittingMod}
                onClick={() => setModerationModal(null)}
                className="btn-secondary btn-sm text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingMod}
                onClick={() => void handleConfirmModeration()}
                className="btn-primary btn-sm text-xs"
                data-testid="admin-moderation-confirm"
              >
                {submittingMod ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '确认提交'}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Reports Inspection & Resolution Dialog */}
      {reportsReview && (
        <Dialog open={Boolean(reportsReview)} onOpenChange={(o) => { if (!o) closeReportsModal() }}>
          <DialogContent className="!z-[120] max-w-2xl max-h-[86dvh] flex flex-col overflow-hidden" data-testid="admin-reports-dialog">
            <DialogTitle className="flex items-center gap-2">
              <Flag className="w-4 h-4 text-[var(--color-danger)]" aria-hidden="true" />
              评价 #{reportsReview.id} 的举报记录
            </DialogTitle>
            <DialogDescription>
              待处理举报优先排序，其中「泄露卡密或隐私」置顶。批量处置限定为同一目标、同一内容版本（最多 50 条）。
            </DialogDescription>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                aria-label="举报状态筛选"
                value={reportStatusFilter}
                onChange={(e) => {
                  setReportStatusFilter((e.target.value || '') as ReviewReportStatus | '')
                  setReportsPage(1)
                }}
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
              >
                <option value="">全部状态</option>
                <option value="pending">待处理</option>
                <option value="actioned">已处置</option>
                <option value="dismissed">已驳回</option>
              </select>

              <select
                aria-label="举报目标筛选"
                value={reportTargetFilter}
                onChange={(e) => {
                  setReportTargetFilter((e.target.value || '') as ReviewTarget | '')
                  setReportsPage(1)
                }}
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs"
              >
                <option value="">全部目标</option>
                <option value="review">主评价</option>
                <option value="follow_up">买家追评</option>
                <option value="merchant_reply">商家回复</option>
              </select>
            </div>

            <div className="mt-3 flex-1 overflow-y-auto space-y-2.5 pr-1">
              {reportsLoading ? (
                <div className="flex items-center justify-center py-8 gap-2 text-xs text-[var(--color-text-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  加载中…
                </div>
              ) : activeReportsError ? (
                <ErrorState
                  title="加载举报记录失败"
                  description={activeReportsError}
                  onRetry={() => void loadReports(reportsReview.id, reportsPage, reportStatusFilter, reportTargetFilter)}
                  testId="admin-reports-error"
                />
              ) : !hasLoadedCurrentReports ? (
                <div className="flex items-center justify-center py-8 gap-2 text-xs text-[var(--color-text-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  加载中…
                </div>
              ) : activeReports.length === 0 ? (
                <EmptyState compact icon={CheckCircle2} title="暂无举报记录" description="当前筛选条件下没有举报条目。" />
              ) : (
                activeReports.map((report) => {
                  const checked = selectedReportIds.includes(report.id)
                  const selectable = isReportSelectable(report)
                  const isUrgent = report.reasonCode === 'secret_or_privacy'
                  return (
                    <div
                      key={report.id}
                      data-testid={`admin-report-row-${report.id}`}
                      className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                        isUrgent && report.status === 'pending'
                          ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
                          : 'border-[var(--color-border)] bg-[var(--color-background)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          {canModerate && report.status === 'pending' && (
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!selectable}
                              onChange={() => toggleReportSelection(report)}
                              aria-label={`选择举报 #${report.id}`}
                              data-testid={`admin-report-select-${report.id}`}
                              className="accent-[var(--color-primary)] cursor-pointer disabled:opacity-40"
                            />
                          )}
                          <span className="font-mono text-[var(--color-text-muted)]">#{report.id}</span>
                          <span className="font-semibold text-[var(--color-text)]">
                            {REVIEW_TARGET_LABELS[report.target]}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            isUrgent
                              ? 'bg-[var(--color-danger)] text-white'
                              : 'bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)]'
                          }`}>
                            {REVIEW_REPORT_REASON_LABELS[report.reasonCode]}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
                            举报版本 v{report.targetContentVersion}
                          </span>
                          {report.contentChanged && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)] text-[var(--color-warning)]"
                              data-testid={`admin-report-changed-${report.id}`}
                            >
                              被举报后内容已变更（当前 v{report.currentContentVersion}）
                            </span>
                          )}
                        </div>

                        <span className="shrink-0 font-medium text-[var(--color-text-muted)]">
                          {report.status === 'pending' ? '待处理' : report.status === 'actioned' ? '已处置' : '已驳回'}
                        </span>
                      </div>

                      {report.note && (
                        <p className="text-[var(--color-text)] whitespace-pre-wrap [overflow-wrap:anywhere]">
                          说明：{report.note}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-muted)]">
                        <span>举报于 {formatDateTime(report.createdAt)}</span>
                        {report.resolvedAt && (
                          <span>
                            · 结案于 {formatDateTime(report.resolvedAt)}（{moderationReasonLabel(report.resolutionReasonCode)}
                            {report.moderationActionId != null ? ` · 处置 #${report.moderationActionId}` : ''}）
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {canModerate && hasLoadedCurrentReports && selectedReportIds.length > 0 && firstSelectedReport && (
              <div
                className="mt-3 pt-3 border-t border-[var(--color-border)] space-y-2.5"
                data-testid="admin-reports-batch-bar"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="font-semibold text-[var(--color-text)]">
                      已选 {selectedReportIds.length} 条（{REVIEW_TARGET_LABELS[firstSelectedReport.target]} v{firstSelectedReport.targetContentVersion}）
                    </span>
                    <select
                      aria-label="驳回原因"
                      value={dismissReason}
                      onChange={(e) => setDismissReason(e.target.value as ReviewModerationReason)}
                      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs"
                    >
                      {DISMISS_REPORT_REASONS.map((code) => (
                        <option key={code} value={code}>
                          驳回原因：{REVIEW_MODERATION_REASON_LABELS[code]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={resolvingReports}
                      onClick={() => void handleDismissSelectedReports()}
                      className="btn-secondary btn-sm text-xs"
                      data-testid="admin-reports-dismiss-btn"
                    >
                      {resolvingReports ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '驳回所选举报'}
                    </button>
                    {hideAndResolveCheck.allowed && hideAndResolveCheck.expectedVersion != null && (
                      <button
                        type="button"
                        onClick={() =>
                          openModeration({
                            review: reportsReview,
                            target: firstSelectedReport.target,
                            action: 'hide',
                            expectedVersion: hideAndResolveCheck.expectedVersion!,
                            reportIds: selectedReportIds,
                          })
                        }
                        className="btn-primary btn-sm text-xs"
                        data-testid="admin-reports-hide-and-action-btn"
                      >
                        隐藏对应内容并结案
                      </button>
                    )}
                  </div>
                </div>

                {selectedModerationAction && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3 py-2 text-xs"
                    data-testid="admin-reports-link-action-bar"
                  >
                    <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                      <span className="font-semibold text-[var(--color-primary)] shrink-0">
                        关联同版本隐藏处置：
                      </span>
                      <select
                        aria-label="选择可关联的既有隐藏处置"
                        value={String(selectedModerationAction.id)}
                        onChange={(e) =>
                          setSelectedActionChoice({
                            selectionKey: actionSelectionKey,
                            actionId: Number(e.target.value),
                          })
                        }
                        className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs text-[var(--color-text)] max-w-full"
                        data-testid="admin-reports-action-select"
                      >
                        {matchingHideActions.map((action) => (
                          <option key={action.id} value={String(action.id)}>
                            处置 #{action.id} · {moderationReasonLabel(action.reasonCode)} · {formatDateTime(action.createdAt)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={resolvingReports}
                      onClick={() => void handleActionSelectedReports()}
                      className="btn-primary btn-sm text-xs shrink-0"
                      data-testid="admin-reports-link-action-btn"
                    >
                      {resolvingReports ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '关联已有处置并结案'}
                    </button>
                  </div>
                )}

                {!hideAndResolveCheck.allowed && hideAndResolveCheck.reason && (
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    提示：{hideAndResolveCheck.reason}
                    {selectedModerationAction
                      ? '；可直接使用上方「关联已有处置并结案」将有效举报标记为已处置。'
                      : '（该内容版本暂无可关联的隐藏处置记录，可按需驳回所选举报）。'}
                  </p>
                )}
              </div>
            )}

            {hasLoadedCurrentReports && (
              <AdminPagination
                page={reportsPage}
                total={activeReportsTotal}
                pageSize={20}
                onPageChange={setReportsPage}
                hideOnSinglePage
                testId="admin-reports-pagination"
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
