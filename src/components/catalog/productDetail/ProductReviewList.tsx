import { EyeOff, Flag, Loader2, MessageSquarePlus, Star, Store, ThumbsUp } from 'lucide-react'
import type { ReviewItem } from '../../../api/reviews'
import {
  formatDaysAfterDelivery,
  REVIEW_TAG_MAP,
  type ReviewTarget,
} from '../../../domain/reviews'
import StarRating from '../../ui/StarRating'
import EmptyState from '../../ui/EmptyState'
import { formatDate } from '../../../utils/datetime'

export interface ReviewReportRequest {
  reviewId: number
  target: ReviewTarget
  contentVersion: number
}

interface ProductReviewListProps {
  reviews: ReviewItem[]
  reviewTotal: number
  onLoadMore: () => void
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  hasActiveFilters?: boolean
  onResetFilters?: () => void
  onToggleHelpful?: (review: ReviewItem) => void
  votingIds?: ReadonlySet<number>
  onReport?: (request: ReviewReportRequest) => void
}

/**
 * Review list body. Review data loading, pagination state and page increments
 * stay in the parent page; this component renders one page of items, community
 * interactions (helpful votes & reporting), follow-up and merchant replies.
 */
export default function ProductReviewList({
  reviews,
  reviewTotal,
  onLoadMore,
  loading = false,
  error = false,
  onRetry,
  hasActiveFilters = false,
  onResetFilters,
  onToggleHelpful,
  votingIds,
  onReport,
}: ProductReviewListProps) {
  if (reviews.length === 0 && loading) return <p role="status">正在加载评价…</p>
  if (reviews.length === 0 && !error) {
    if (hasActiveFilters) {
      return (
        <EmptyState
          compact
          icon={Star}
          spotIcon="empty-review"
          title="没有符合条件的评价"
          description="试试调整或清空筛选条件"
          action={
            onResetFilters ? (
              <button type="button" onClick={onResetFilters} className="btn-secondary btn-sm">
                查看全部评价
              </button>
            ) : undefined
          }
        />
      )
    }
    return <EmptyState compact icon={Star} spotIcon="empty-review" title="暂无评价" description="兑换后即可发表第一条评价" />
  }

  return (
    <div className="space-y-3">
      {reviews.map((r) => {
        const deliveryLabel = formatDaysAfterDelivery(r.daysAfterDelivery)
        const followUpDaysLabel = formatDaysAfterDelivery(r.followUp?.daysAfterDelivery)
        const helpfulCount = r.helpfulCount ?? 0
        const helpfulByMe = r.helpfulByMe === true
        const voting = votingIds?.has(r.id) === true
        const contentVersion = r.contentVersion ?? 1

        return (
          <article
            key={r.id}
            data-testid={`product-review-card-${r.id}`}
            className="bg-[var(--color-surface)] rounded-2xl p-4 sm:p-5 border border-[var(--color-border)] shadow-sm space-y-3"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  aria-hidden="true"
                  className="w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-xs font-bold border border-[var(--color-border)] bg-[var(--color-primary-tint)] text-[var(--color-primary)]"
                >
                  {r.isAnonymous ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    Array.from(r.displayName.trim())[0] ?? '买'
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs sm:text-sm font-bold text-[var(--color-text)] truncate">
                      {r.displayName}
                    </span>
                    {r.isAnonymous && (
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-muted)]">
                        匿名
                      </span>
                    )}
                    {r.refunded && (
                      <span
                        data-testid={`review-refunded-badge-${r.id}`}
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-muted)]"
                      >
                        该订单已退款
                      </span>
                    )}
                  </div>
                  {(r.offerLabel || deliveryLabel) && (
                    <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--color-text-muted)]">
                      {r.offerLabel && (
                        <span className="truncate max-w-[180px]" data-testid={`review-offer-label-${r.id}`}>
                          已购规格：{r.offerLabel}
                        </span>
                      )}
                      {r.offerLabel && deliveryLabel && <span aria-hidden="true">·</span>}
                      {deliveryLabel && <span>{deliveryLabel}</span>}
                    </div>
                  )}
                </div>
              </div>
              <div className="shrink-0">
                <StarRating value={r.rating} />
              </div>
            </div>

            {/* Experience Tags */}
            {r.tagCodes && r.tagCodes.length > 0 && (
              <div className="flex flex-wrap gap-1.5" data-testid={`review-tags-${r.id}`}>
                {r.tagCodes.map((code) => {
                  const meta = REVIEW_TAG_MAP[code]
                  const negative = meta?.polarity === 'negative'
                  return (
                    <span
                      key={code}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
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

            {/* Main Comment (strictly plain text) */}
            {r.comment && (
              <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                {r.comment}
              </p>
            )}

            {/* Follow-up Review */}
            {r.followUp && (
              <div
                data-testid={`review-followup-${r.id}`}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)]">
                    <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                    买家追评
                    {followUpDaysLabel ? ` · ${followUpDaysLabel}` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <span>{formatDate(r.followUp.createdAt)}</span>
                    {onReport && (
                      <button
                        type="button"
                        onClick={() =>
                          onReport({
                            reviewId: r.id,
                            target: 'follow_up',
                            contentVersion: r.followUp!.contentVersion,
                          })
                        }
                        className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer"
                        data-testid={`report-followup-${r.id}`}
                      >
                        举报追评
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                  {r.followUp.text}
                </p>
              </div>
            )}

            {/* Merchant Reply */}
            {r.merchantReply && (
              <div
                data-testid={`review-merchant-reply-${r.id}`}
                className="rounded-xl border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_5%,var(--color-background))] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
                    <Store className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                    商家回复
                  </span>
                  <div className="flex items-center gap-2">
                    <span>
                      {formatDate(r.merchantReply.createdAt)}
                      {r.merchantReply.editedAt ? '（已编辑）' : ''}
                    </span>
                    {onReport && (
                      <button
                        type="button"
                        onClick={() =>
                          onReport({
                            reviewId: r.id,
                            target: 'merchant_reply',
                            contentVersion: r.merchantReply!.contentVersion,
                          })
                        }
                        className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer"
                        data-testid={`report-reply-${r.id}`}
                      >
                        举报回复
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-xs sm:text-sm text-[var(--color-text)] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">
                  {r.merchantReply.text}
                </p>
              </div>
            )}

            {/* Footer: Date + Helpful + Report */}
            <div className="flex items-center justify-between gap-3 pt-1 text-[11px] text-[var(--color-text-muted)]">
              <span>
                {formatDate(r.createdAt)}
                {r.editedAt ? '（已修改）' : ''}
              </span>

              <div className="flex items-center gap-2">
                {onToggleHelpful && (
                  <button
                    type="button"
                    aria-pressed={helpfulByMe}
                    disabled={voting}
                    onClick={() => onToggleHelpful(r)}
                    data-testid={`review-helpful-${r.id}`}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                      helpfulByMe
                        ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                        : 'border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {voting ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <ThumbsUp className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span className="tabular-nums">有用{helpfulCount > 0 ? ` (${helpfulCount})` : ''}</span>
                  </button>
                )}

                {onReport && (
                  <button
                    type="button"
                    onClick={() => onReport({ reviewId: r.id, target: 'review', contentVersion })}
                    data-testid={`report-review-${r.id}`}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] transition-colors cursor-pointer"
                  >
                    <Flag className="w-3 h-3" aria-hidden="true" />
                    <span>举报</span>
                  </button>
                )}
              </div>
            </div>
          </article>
        )
      })}

      {error && (
        <div role="alert" className="text-sm text-[var(--color-text-muted)]">
          评价加载失败
          <button type="button" className="btn-secondary ml-3 px-4 py-2" onClick={onRetry}>
            重试
          </button>
        </div>
      )}
      {!error && reviews.length < reviewTotal && (
        <button
          type="button"
          onClick={onLoadMore}
          disabled={loading}
          className="btn-secondary w-full py-2.5 text-xs sm:text-sm rounded-xl"
        >
          {loading ? '加载中…' : '加载更多'}
        </button>
      )}
    </div>
  )
}
