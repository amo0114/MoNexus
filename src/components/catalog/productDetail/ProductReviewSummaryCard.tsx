import { RotateCcw, ShieldCheck, SlidersHorizontal, Star } from 'lucide-react'
import type {
  ProductReviewSort,
  ProductReviewSummary,
  ReviewSentiment,
} from '../../../domain/reviews'
import { formatPositiveRate } from '../../../domain/reviews'
import StarRating from '../../ui/StarRating'

export interface ProductReviewFilterState {
  rating?: number
  sentiment?: ReviewSentiment
  hasComment?: boolean
  hasFollowUp?: boolean
  hasReply?: boolean
  offerId?: number
  sort: ProductReviewSort
}

export const DEFAULT_REVIEW_FILTERS: ProductReviewFilterState = {
  sort: 'newest',
}

export function hasActiveReviewFilters(filters: ProductReviewFilterState): boolean {
  return (
    filters.rating != null
    || filters.sentiment != null
    || filters.hasComment === true
    || filters.hasFollowUp === true
    || filters.hasReply === true
    || filters.offerId != null
  )
}

interface OfferOption {
  id: number
  name: string
}

interface Props {
  summary: ProductReviewSummary
  filters: ProductReviewFilterState
  offers?: readonly OfferOption[]
  onChange: (next: ProductReviewFilterState) => void
}

const SENTIMENT_CHIPS: ReadonlyArray<{ value: ReviewSentiment; label: string }> = [
  { value: 'positive', label: '好评 (4-5星)' },
  { value: 'neutral', label: '中评 (3星)' },
  { value: 'negative', label: '差评 (1-2星)' },
]

const SORT_OPTIONS: ReadonlyArray<{ value: ProductReviewSort; label: string }> = [
  { value: 'newest', label: '最新发布' },
  { value: 'helpful', label: '最有帮助' },
  { value: 'rating_desc', label: '评分最高' },
  { value: 'rating_asc', label: '评分最低' },
]

export default function ProductReviewSummaryCard({ summary, filters, offers = [], onChange }: Props) {
  const activeFiltered = hasActiveReviewFilters(filters)
  const totalCount = summary.ratingCount

  if (totalCount === 0 && !activeFiltered) return null

  const toggleStar = (star: number) => {
    if (filters.rating === star) {
      onChange({ ...filters, rating: undefined })
    } else {
      onChange({ ...filters, rating: star, sentiment: undefined })
    }
  }

  const toggleSentiment = (sentiment: ReviewSentiment) => {
    if (filters.sentiment === sentiment) {
      onChange({ ...filters, sentiment: undefined })
    } else {
      onChange({ ...filters, sentiment, rating: undefined })
    }
  }

  const chipClass = (active: boolean) =>
    `inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
      active
        ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint-strong)] text-[var(--color-primary)] font-semibold'
        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-text)]'
    }`

  return (
    <div
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5 space-y-4 shadow-sm"
      data-testid="review-summary-card"
    >
      {/* Score Overview + Star Distribution */}
      <div className="grid grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)] gap-4 sm:gap-6 items-center">
        <div className="flex md:flex-col items-center md:items-start justify-between gap-2 md:border-r md:border-[var(--color-border)] md:pr-5">
          <div>
            <div className="flex items-baseline gap-1.5">
              <span
                className="font-heading text-3xl sm:text-4xl font-extrabold tabular-nums text-[var(--color-text)]"
                data-testid="review-summary-avg"
              >
                {totalCount > 0 ? summary.ratingAvg.toFixed(1) : '—'}
              </span>
              <span className="text-xs text-[var(--color-text-muted)]">/ 5.0</span>
            </div>
            <div className="mt-1">
              <StarRating value={summary.ratingAvg} />
            </div>
          </div>

          <div className="text-right md:text-left space-y-1">
            <div className="flex items-center md:justify-start justify-end gap-2 text-xs">
              <span className="text-[var(--color-text-muted)] tabular-nums">
                共 {totalCount.toLocaleString('zh-CN')} 条评价
              </span>
              {summary.positiveRate != null && (
                <span
                  className="inline-flex items-center rounded-full bg-[var(--color-primary-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-primary)] tabular-nums"
                  data-testid="review-summary-positive-rate"
                >
                  好评率 {formatPositiveRate(summary.positiveRate)}
                </span>
              )}
            </div>
            <p className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-muted)]">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--color-primary)] shrink-0" aria-hidden="true" />
              仅真实已购用户可评价
            </p>
          </div>
        </div>

        {/* 5..1 Star Distribution Bars */}
        <div className="space-y-1.5" role="group" aria-label="按星级筛选">
          {([5, 4, 3, 2, 1] as const).map((star) => {
            const count = summary.starCounts[String(star) as '1' | '2' | '3' | '4' | '5'] ?? 0
            const pct = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0
            const selected = filters.rating === star
            return (
              <button
                key={star}
                type="button"
                aria-pressed={selected}
                data-testid={`review-star-bar-${star}`}
                onClick={() => toggleStar(star)}
                className={`group w-full flex items-center gap-2.5 rounded-lg px-2 py-1 text-xs transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                    : 'hover:bg-[var(--color-background)] text-[var(--color-text-muted)]'
                }`}
              >
                <span className="inline-flex items-center gap-0.5 w-10 shrink-0 tabular-nums">
                  <span>{star}</span>
                  <Star className="w-3 h-3 star-filled" aria-hidden="true" />
                </span>
                <span className="flex-1 h-2 rounded-full bg-[var(--color-background)] border border-[var(--color-border)] overflow-hidden">
                  <span
                    className={`block h-full rounded-full transition-all duration-300 ${
                      selected ? 'bg-[var(--color-primary)]' : 'bg-amber-400 group-hover:bg-amber-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </span>
                <span className="w-16 text-right tabular-nums shrink-0 text-[11px]">
                  {count} ({pct}%)
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Filters & Sorting Toolbar */}
      <div className="border-t border-[var(--color-border)] pt-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="评价筛选">
            <button
              type="button"
              aria-pressed={!activeFiltered}
              data-testid="review-filter-all"
              onClick={() => onChange({ sort: filters.sort })}
              className={chipClass(!activeFiltered)}
            >
              全部 ({totalCount})
            </button>

            {SENTIMENT_CHIPS.map((chip) => (
              <button
                key={chip.value}
                type="button"
                aria-pressed={filters.sentiment === chip.value}
                data-testid={`review-filter-sentiment-${chip.value}`}
                onClick={() => toggleSentiment(chip.value)}
                className={chipClass(filters.sentiment === chip.value)}
              >
                {chip.label}
              </button>
            ))}

            <button
              type="button"
              aria-pressed={filters.hasComment === true}
              data-testid="review-filter-hasComment"
              onClick={() => onChange({ ...filters, hasComment: filters.hasComment ? undefined : true })}
              className={chipClass(filters.hasComment === true)}
            >
              有文字 ({summary.withCommentCount})
            </button>

            <button
              type="button"
              aria-pressed={filters.hasFollowUp === true}
              data-testid="review-filter-hasFollowUp"
              onClick={() => onChange({ ...filters, hasFollowUp: filters.hasFollowUp ? undefined : true })}
              className={chipClass(filters.hasFollowUp === true)}
            >
              有追评 ({summary.withFollowUpCount})
            </button>

            <button
              type="button"
              aria-pressed={filters.hasReply === true}
              data-testid="review-filter-hasReply"
              onClick={() => onChange({ ...filters, hasReply: filters.hasReply ? undefined : true })}
              className={chipClass(filters.hasReply === true)}
            >
              商家已回 ({summary.withReplyCount})
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="sr-only">评价排序</span>
              <select
                value={filters.sort}
                onChange={(e) => onChange({ ...filters, sort: e.target.value as ProductReviewSort })}
                data-testid="review-sort-select"
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)] cursor-pointer"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {activeFiltered && (
              <button
                type="button"
                onClick={() => onChange({ sort: filters.sort })}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline cursor-pointer"
                data-testid="review-filter-reset"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                重置
              </button>
            )}
          </div>
        </div>

        {/* Multi-SKU Offer Filter */}
        {offers.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="按规格筛选">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)] mr-1">规格：</span>
            <button
              type="button"
              aria-pressed={filters.offerId == null}
              data-testid="review-filter-offer-all"
              onClick={() => onChange({ ...filters, offerId: undefined })}
              className={chipClass(filters.offerId == null)}
            >
              全部规格
            </button>
            {offers.map((offer) => (
              <button
                key={offer.id}
                type="button"
                aria-pressed={filters.offerId === offer.id}
                data-testid={`review-filter-offer-${offer.id}`}
                onClick={() => onChange({ ...filters, offerId: filters.offerId === offer.id ? undefined : offer.id })}
                className={chipClass(filters.offerId === offer.id)}
              >
                {offer.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
