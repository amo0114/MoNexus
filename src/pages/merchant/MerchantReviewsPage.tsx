import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  EyeOff,
  Flag,
  Loader2,
  MessageSquarePlus,
  MessageSquareReply,
  MessageSquareText,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Store,
  ThumbsUp,
} from 'lucide-react'
import {
  createMerchantReviewReply,
  getMerchantReviews,
  getMerchantReviewSummary,
  updateMerchantReviewReply,
  type MerchantReviewItem,
  type MerchantReviewSummary,
} from '../../api/reviews'
import {
  clampReviewCodePoints,
  countReviewCodePoints,
  formatDaysAfterDelivery,
  formatPositiveRate,
  getReviewErrorMessage,
  MAX_REVIEW_TEXT_LENGTH,
  moderationReasonLabel,
  REVIEW_TAG_MAP,
  type ReviewReplyStatus,
  type ReviewTarget,
} from '../../domain/reviews'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { showCompletionToast } from '../../lib/completionFeedback'
import { formatDate } from '../../utils/datetime'
import StarRating from '../../components/ui/StarRating'
import { Skeleton } from '../../components/ui/Skeleton'
import EmptyState from '../../components/ui/EmptyState'
import ErrorState from '../../components/ui/ErrorState'
import AdminPagination from '../../components/admin/AdminPagination'
import ReportReviewDialog from '../../components/reviews/ReportReviewDialog'

function parseFocusReviewId(raw: string | null): number | null {
  if (!raw) return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

function KpiCard({
  label,
  value,
  hint,
  tone = 'default',
  testId,
}: {
  label: string
  value: string | number
  hint?: string
  tone?: 'default' | 'primary' | 'warning' | 'danger'
  testId?: string
}) {
  const valueClass =
    tone === 'primary'
      ? 'text-[var(--color-primary)]'
      : tone === 'warning'
        ? 'text-[var(--color-warning)]'
        : tone === 'danger'
          ? 'text-[var(--color-danger-text)]'
          : 'text-[var(--color-text)]'
  return (
    <div
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5"
      data-testid={testId}
    >
      <div className="text-xs text-[var(--color-text-muted)]">{label}</div>
      <div className={`mt-1 font-heading text-xl font-bold tabular-nums ${valueClass}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">{hint}</div>}
    </div>
  )
}

export default function MerchantReviewsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const showToast = useAppStore((s) => s.showToast)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const focusReviewId = parseFocusReviewId(searchParams.get('focus'))

  const [summary, setSummary] = useState<MerchantReviewSummary | null>(null)
  const [items, setItems] = useState<MerchantReviewItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [focusUnavailable, setFocusUnavailable] = useState(false)

  // Filters (cleared automatically while in focus mode)
  const [searchDraft, setSearchDraft] = useState('')
  const [q, setQ] = useState('')
  const [ratingFilter, setRatingFilter] = useState<number | ''>('')
  const [replyStatus, setReplyStatus] = useState<ReviewReplyStatus | ''>('')
  const [hasFollowUpOnly, setHasFollowUpOnly] = useState(false)

  // Inline reply editor state
  const [activeReplyId, setActiveReplyId] = useState<number | null>(null)
  const [activeReplyMode, setActiveReplyMode] = useState<'create' | 'edit'>('create')
  const [replyText, setReplyText] = useState('')
  const [submittingReply, setSubmittingReply] = useState(false)

  // Report modal state
  const [reportTarget, setReportTarget] = useState<{
    reviewId: number
    target: ReviewTarget
    contentVersion: number
  } | null>(null)

  const requestCounterRef = useRef(0)

  useEffect(() => {
    if (q === searchDraft.trim()) return
    const timer = setTimeout(() => {
      setQ(searchDraft.trim())
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [searchDraft, q])

  const loadSummary = useCallback(async () => {
    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (!sessionKey) return
    try {
      const data = await getMerchantReviewSummary()
      if (getAuthSessionScopeKey(useAuthStore.getState()) === sessionKey) {
        setSummary(data)
      }
    } catch {
      // Summary error is non-fatal; list error surfaces explicitly
    }
  }, [])

  const currentQueryKey = focusReviewId != null
    ? `focus:${focusReviewId}`
    : `list:${page}:${ratingFilter}:${replyStatus}:${hasFollowUpOnly}:${q}`
  const currentQueryKeyRef = useRef(currentQueryKey)
  currentQueryKeyRef.current = currentQueryKey

  const loadReviews = useCallback(async () => {
    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (!sessionKey) {
      setItems([])
      setTotal(0)
      setLoading(false)
      return
    }
    const reqId = ++requestCounterRef.current
    const expectedQueryKey = currentQueryKey
    setLoading(true)
    setError(null)
    setFocusUnavailable(false)
    try {
      const data = focusReviewId != null
        ? await getMerchantReviews({ reviewId: focusReviewId, page: 1, pageSize: 20 })
        : await getMerchantReviews({
            page,
            pageSize: 20,
            ...(ratingFilter !== '' ? { rating: ratingFilter } : {}),
            ...(replyStatus ? { replyStatus } : {}),
            ...(hasFollowUpOnly ? { hasFollowUp: true } : {}),
            ...(q ? { q } : {}),
          })
      if (
        reqId !== requestCounterRef.current
        || currentQueryKeyRef.current !== expectedQueryKey
        || getAuthSessionScopeKey(useAuthStore.getState()) !== sessionKey
      ) {
        return
      }
      if (focusReviewId == null && data.items.length === 0 && page > 1) {
        const lastPage = Math.max(1, Math.ceil(data.total / 20))
        if (lastPage < page) {
          setTotal(data.total)
          setPage(lastPage)
          return
        }
      }
      setItems(data.items)
      setTotal(data.total)
    } catch (err: unknown) {
      if (
        reqId !== requestCounterRef.current
        || currentQueryKeyRef.current !== expectedQueryKey
        || getAuthSessionScopeKey(useAuthStore.getState()) !== sessionKey
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      if (focusReviewId != null && status === 404) {
        // Contract §6: do not show cached text when a focused review is hidden or inaccessible.
        setItems([])
        setTotal(0)
        setFocusUnavailable(true)
      } else {
        setError(getReviewErrorMessage(err, '加载商家评价失败'))
      }
    } finally {
      if (reqId === requestCounterRef.current) {
        setLoading(false)
      }
    }
  }, [focusReviewId, page, ratingFilter, replyStatus, hasFollowUpOnly, q, currentQueryKey])

  const loadReviewsRef = useRef(loadReviews)
  loadReviewsRef.current = loadReviews

  useEffect(() => {
    setItems([])
    setSummary(null)
    setActiveReplyId(null)
    setReportTarget(null)
    if (currentSessionKey) {
      void loadSummary()
    }
  }, [currentSessionKey, loadSummary])

  useEffect(() => {
    void loadReviews()
  }, [loadReviews, currentSessionKey])

  function exitFocusMode() {
    const next = new URLSearchParams(searchParams)
    next.delete('focus')
    setSearchParams(next, { replace: true })
    setPage(1)
  }

  function openReplyEditor(review: MerchantReviewItem, mode: 'create' | 'edit') {
    setActiveReplyId(review.id)
    setActiveReplyMode(mode)
    setReplyText(mode === 'edit' ? (review.merchantReply?.text ?? '') : '')
  }

  async function submitReply(review: MerchantReviewItem) {
    const trimmed = replyText.trim()
    if (!trimmed) {
      showToast('请输入回复内容', 'error')
      return
    }
    if (countReviewCodePoints(trimmed) > MAX_REVIEW_TEXT_LENGTH) {
      showToast(`回复内容不能超过 ${MAX_REVIEW_TEXT_LENGTH} 字`, 'error')
      return
    }
    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (!sessionKey) return
    setSubmittingReply(true)
    try {
      if (activeReplyMode === 'create') {
        await createMerchantReviewReply(review.id, trimmed)
      } else {
        await updateMerchantReviewReply(review.id, trimmed)
      }
      if (getAuthSessionScopeKey(useAuthStore.getState()) !== sessionKey) return
      setActiveReplyId(null)
      setReplyText('')
      showCompletionToast(activeReplyMode === 'create' ? '回复已发布' : '回复已更新')
      await Promise.all([loadSummary(), loadReviewsRef.current()])
    } catch (err) {
      if (getAuthSessionScopeKey(useAuthStore.getState()) === sessionKey) {
        showToast(getReviewErrorMessage(err, '回复提交失败'), 'error')
      }
    } finally {
      setSubmittingReply(false)
    }
  }

  return (
    <div className="card p-4 sm:p-6 space-y-5 fade-in" data-testid="merchant-reviews-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
            <MessageSquareText className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />
            评价管理
          </h1>
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            查看本店商品收到的真实买家评价并公开回复；每条回复可在发布后 7 天内编辑一次。
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadSummary()
            void loadReviews()
          }}
          className="btn-secondary btn-sm inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          刷新
        </button>
      </div>

      {/* 5 KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3" data-testid="merchant-reviews-kpis">
        <KpiCard
          label="可见评价总数"
          value={summary ? summary.ratingCount.toLocaleString('zh-CN') : '—'}
          testId="kpi-rating-count"
        />
        <KpiCard
          label="店铺综合评分"
          value={summary && summary.ratingCount > 0 ? summary.ratingAvg.toFixed(1) : '—'}
          hint={summary && summary.ratingCount > 0 ? '满分 5.0' : '暂无评分'}
          tone="primary"
          testId="kpi-rating-avg"
        />
        <KpiCard
          label="好评率（4-5星）"
          value={formatPositiveRate(summary?.positiveRate)}
          tone="primary"
          testId="kpi-positive-rate"
        />
        <KpiCard
          label="待首次回复"
          value={summary ? summary.pendingReplyCount : '—'}
          hint="及时回复有助提升转化"
          tone={summary && summary.pendingReplyCount > 0 ? 'warning' : 'default'}
          testId="kpi-pending-reply"
        />
        <KpiCard
          label="近 30 天差评"
          value={summary ? summary.lowRatingCount30d : '—'}
          hint="1-2 星新增评价"
          tone={summary && summary.lowRatingCount30d > 0 ? 'danger' : 'default'}
          testId="kpi-low-rating-30d"
        />
      </div>

      {/* Focused Mode Banner (from notification deeplink ?focus=<reviewId>) */}
      {focusReviewId != null ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-4 py-2.5 text-xs"
          data-testid="merchant-review-focus-banner"
        >
          <span className="font-semibold text-[var(--color-primary)]">
            正在定位查看通知关联的评价 #{focusReviewId}
          </span>
          <button
            type="button"
            onClick={exitFocusMode}
            className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)] hover:underline cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            返回全部评价
          </button>
        </div>
      ) : (
        /* Filters Toolbar */
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none" />
            <input
              type="search"
              value={searchDraft}
              maxLength={100}
              aria-label="搜索商品名或评价内容"
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="搜索商品名或首评正文..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-primary)]"
              data-testid="merchant-reviews-search"
            />
          </div>

          <select
            aria-label="按星级筛选"
            value={ratingFilter}
            onChange={(e) => {
              setRatingFilter(e.target.value ? Number(e.target.value) : '')
              setPage(1)
            }}
            className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
            data-testid="merchant-reviews-rating-filter"
          >
            <option value="">全部星级</option>
            <option value="5">5 星</option>
            <option value="4">4 星</option>
            <option value="3">3 星</option>
            <option value="2">2 星</option>
            <option value="1">1 星</option>
          </select>

          <select
            aria-label="按回复状态筛选"
            value={replyStatus}
            onChange={(e) => {
              setReplyStatus((e.target.value || '') as ReviewReplyStatus | '')
              setPage(1)
            }}
            className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
            data-testid="merchant-reviews-reply-filter"
          >
            <option value="">全部回复状态</option>
            <option value="unreplied">待回复</option>
            <option value="replied">已回复</option>
            <option value="removed">回复已隐藏</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text)] cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={hasFollowUpOnly}
              onChange={(e) => {
                setHasFollowUpOnly(e.target.checked)
                setPage(1)
              }}
              className="accent-[var(--color-primary)] cursor-pointer"
              data-testid="merchant-reviews-followup-filter"
            />
            仅看有追评
          </label>
        </div>
      )}

      {/* Body */}
      {loading ? (
        <div className="space-y-3.5" role="status" aria-label="正在加载评价" data-testid="merchant-reviews-loading">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-4 w-20" />
              </div>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      ) : focusUnavailable ? (
        <EmptyState
          icon={AlertCircle}
          spotIcon="empty-review"
          title="该评价当前不可查看"
          description="该评价可能已被平台隐藏、不存在或不属于当前店铺。"
          action={
            <button type="button" onClick={exitFocusMode} className="btn-secondary btn-sm">
              查看全部评价
            </button>
          }
        />
      ) : error ? (
        <ErrorState title="评价加载失败" description={error} onRetry={() => void loadReviews()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={MessageSquareText}
          spotIcon="empty-review"
          title="暂无匹配的评价"
          description="当买家对你的商品提交评价后，会显示在这里。"
        />
      ) : (
        <>
          <div className="space-y-3.5">
            {items.map((review) => {
              const deliveryLabel = formatDaysAfterDelivery(review.daysAfterDelivery)
              const followUpDaysLabel = formatDaysAfterDelivery(review.followUp?.daysAfterDelivery)
              const isEditingThis = activeReplyId === review.id

              return (
                <article
                  key={review.id}
                  data-testid={`merchant-review-card-${review.id}`}
                  className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                    focusReviewId === review.id
                      ? 'border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_4%,var(--color-background))]'
                      : 'border-[var(--color-border)] bg-[var(--color-background)]'
                  }`}
                >
                  {/* Top Bar: Product + Rating */}
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-2 border-b border-[var(--color-border)]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[var(--color-text)] truncate max-w-[320px]">
                          {review.productName}
                        </span>
                        {review.offerLabel && (
                          <span className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]">
                            {review.offerLabel}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2 flex-wrap text-xs text-[var(--color-text-muted)]">
                        <span className="font-medium text-[var(--color-text)] inline-flex items-center gap-1">
                          {review.isAnonymous && <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />}
                          {review.displayName}
                        </span>
                        <span>· {formatDate(review.createdAt)}{review.editedAt ? '（已修改）' : ''}</span>
                        {deliveryLabel && <span>· {deliveryLabel}</span>}
                        {review.refunded && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                            该订单已退款
                          </span>
                        )}
                        {review.helpfulCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 tabular-nums">
                            · <ThumbsUp className="w-3 h-3" aria-hidden="true" /> {review.helpfulCount}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <StarRating value={review.rating} />
                      <button
                        type="button"
                        onClick={() =>
                          setReportTarget({
                            reviewId: review.id,
                            target: 'review',
                            contentVersion: review.contentVersion,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-surface)] cursor-pointer"
                        data-testid={`merchant-report-review-${review.id}`}
                      >
                        <Flag className="w-3 h-3" aria-hidden="true" />
                        举报
                      </button>
                    </div>
                  </div>

                  {/* Tags */}
                  {review.tagCodes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {review.tagCodes.map((code) => {
                        const meta = REVIEW_TAG_MAP[code]
                        const negative = meta?.polarity === 'negative'
                        return (
                          <span
                            key={code}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                              negative
                                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                                : 'border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
                            }`}
                          >
                            {meta?.label ?? code}
                          </span>
                        )
                      })}
                    </div>
                  )}

                  {/* Buyer Comment */}
                  {review.comment ? (
                    <p className="text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                      {review.comment}
                    </p>
                  ) : (
                    <p className="text-xs italic text-[var(--color-text-muted)]">买家未填写文字评价</p>
                  )}

                  {/* Follow-up */}
                  {review.followUp && (
                    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)]">
                          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                          买家追评{followUpDaysLabel ? ` · ${followUpDaysLabel}` : ''}
                        </span>
                        <div className="flex items-center gap-2">
                          <span>{formatDate(review.followUp.createdAt)}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setReportTarget({
                                reviewId: review.id,
                                target: 'follow_up',
                                contentVersion: review.followUp!.contentVersion,
                              })
                            }
                            className="hover:text-[var(--color-danger)] cursor-pointer"
                          >
                            举报追评
                          </button>
                        </div>
                      </div>
                      <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                        {review.followUp.text}
                      </p>
                    </div>
                  )}

                  {/* Merchant Reply Display / Editor */}
                  <div className="pt-1">
                    {review.merchantReply?.status === 'removed' ? (
                      <div
                        className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--color-danger-text)]"
                        data-testid={`merchant-reply-removed-${review.id}`}
                      >
                        回复已被平台隐藏（原因：{moderationReasonLabel(review.merchantReply.moderationReasonCode)}），不可重新发布。
                      </div>
                    ) : review.merchantReply && !isEditingThis ? (
                      <div
                        className="rounded-xl border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))] p-3 space-y-1.5"
                        data-testid={`merchant-reply-box-${review.id}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                          <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
                            <Store className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                            我的公开回复
                          </span>
                          <div className="flex items-center gap-2">
                            <span>
                              {formatDate(review.merchantReply.createdAt)}
                              {review.merchantReply.editedAt ? '（已编辑）' : ''}
                            </span>
                            {review.merchantReply.canEdit && (
                              <button
                                type="button"
                                onClick={() => openReplyEditor(review, 'edit')}
                                className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)] hover:underline cursor-pointer"
                                data-testid={`merchant-edit-reply-${review.id}`}
                              >
                                <Pencil className="w-3 h-3" aria-hidden="true" />
                                编辑（截止 {formatDate(review.merchantReply.editableUntil)}）
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                          {review.merchantReply.text}
                        </p>
                      </div>
                    ) : isEditingThis ? (
                      <div className="rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-surface)] p-3.5 space-y-2.5">
                        <div className="text-xs font-semibold text-[var(--color-text)]">
                          {activeReplyMode === 'create' ? '发布公开回复' : '编辑回复（仅可修改一次）'}
                        </div>
                        <textarea
                          className="input min-h-[88px] resize-y w-full text-xs sm:text-sm"
                          placeholder="输入真诚、专业的公开回复（1-500 字）..."
                          value={replyText}
                          onChange={(e) => setReplyText(clampReviewCodePoints(e.target.value, MAX_REVIEW_TEXT_LENGTH))}
                          data-testid={`merchant-reply-input-${review.id}`}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                          <span className="inline-flex items-center gap-1">
                            <ShieldAlert className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0" aria-hidden="true" />
                            公开回复对所有用户可见，请勿填写订单隐私、卡密或凭据
                          </span>
                          <span className="tabular-nums">{countReviewCodePoints(replyText)}/{MAX_REVIEW_TEXT_LENGTH}</span>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={submittingReply}
                            onClick={() => {
                              setActiveReplyId(null)
                              setReplyText('')
                            }}
                            className="btn-secondary btn-sm text-xs"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={submittingReply || !replyText.trim()}
                            onClick={() => void submitReply(review)}
                            className="btn-primary btn-sm text-xs"
                            data-testid={`merchant-reply-submit-${review.id}`}
                          >
                            {submittingReply ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '提交回复'}
                          </button>
                        </div>
                      </div>
                    ) : review.canReply ? (
                      <button
                        type="button"
                        onClick={() => openReplyEditor(review, 'create')}
                        className="btn-secondary btn-sm inline-flex items-center gap-1.5 text-xs"
                        data-testid={`merchant-open-reply-${review.id}`}
                      >
                        <MessageSquareReply className="w-3.5 h-3.5" aria-hidden="true" />
                        回复买家
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--color-text-muted)]">
                        当前状态不可回复（仅正常营业商家可发布公开回复）
                      </span>
                    )}
                  </div>
                </article>
              )
            })}
          </div>

          {focusReviewId == null && (
            <AdminPagination
              page={page}
              total={total}
              pageSize={20}
              onPageChange={setPage}
              hideOnSinglePage
              testId="merchant-reviews-pagination"
            />
          )}
        </>
      )}

      {reportTarget && (
        <ReportReviewDialog
          open={Boolean(reportTarget)}
          reviewId={reportTarget.reviewId}
          target={reportTarget.target}
          contentVersion={reportTarget.contentVersion}
          onClose={() => setReportTarget(null)}
        />
      )}
    </div>
  )
}
