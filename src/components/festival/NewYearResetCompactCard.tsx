import { ArrowRight, Gift } from 'lucide-react'
import { useFestivalContext } from './FestivalContext'

interface NewYearResetCompactCardProps {
  variant: 'strip' | 'tile'
}

/**
 * Persistent secondary entry for the 2027 New Year web traffic reset benefit
 * inside `/orders` (`strip`) and `/profile` (`tile`). Renders ONLY for granted
 * eligible users; non-recipients and guests see nothing (zero layout shift).
 */
export default function NewYearResetCompactCard({ variant }: NewYearResetCompactCardProps) {
  const { newYearReset } = useFestivalContext()
  if (!newYearReset.showEntry || !newYearReset.status) return null

  const { status, openDrawer } = newYearReset
  const isConsumed = status.state === 'consumed'
  const isExpired = status.state === 'expired'
  const isInProgress = status.state === 'in_progress'

  const ctaLabel = isConsumed || isExpired ? '查看详情' : isInProgress ? '查看进度' : '查看权益'
  const summaryLabel = isConsumed
    ? '已使用'
    : isExpired
      ? '活动已截止'
      : isInProgress
        ? '重置执行中'
        : `剩余 ${status.grant?.available ?? 1} 次`

  if (variant === 'tile') {
    return (
      <button
        type="button"
        onClick={openDrawer}
        data-testid="profile-newyear-reset-entry"
        className="w-full text-left rounded-2xl border p-4 transition-colors cursor-pointer flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
        style={{
          borderColor: 'color-mix(in srgb, #A9262E 22%, var(--color-border))',
          backgroundColor: 'color-mix(in srgb, #A9262E 4.5%, var(--color-surface))',
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span
            className="w-9 h-9 rounded-xl shrink-0 flex items-center justify-center border"
            style={{
              backgroundColor: 'color-mix(in srgb, #A9262E 10%, var(--color-surface))',
              borderColor: 'color-mix(in srgb, #A9262E 18%, transparent)',
              color: '#A9262E',
            }}
            aria-hidden="true"
          >
            <Gift className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold" style={{ color: '#A9262E' }}>
                2027 新年礼遇
              </span>
              <span className="text-[11px] text-[var(--color-text-muted)]">· 仅限站内 Web</span>
            </div>
            <p className="mt-0.5 text-sm font-semibold text-[var(--color-text)] truncate">
              战斗老母鸡免费流量重置（{summaryLabel}）
            </p>
            <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)] truncate">
              有效至 2027-02-20（含当天），中途过期续费仍保留
            </p>
          </div>
        </div>
        <span
          className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap"
          style={{ color: '#A9262E' }}
        >
          {ctaLabel}
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </span>
      </button>
    )
  }

  return (
    <div
      data-testid="orders-newyear-reset-entry"
      className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border px-4 py-3"
      style={{
        borderColor: 'color-mix(in srgb, #A9262E 22%, var(--color-border))',
        backgroundColor: 'color-mix(in srgb, #A9262E 4.5%, var(--color-surface))',
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <span
          className="w-9 h-9 rounded-xl shrink-0 flex items-center justify-center border"
          style={{
            backgroundColor: 'color-mix(in srgb, #A9262E 10%, var(--color-surface))',
            borderColor: 'color-mix(in srgb, #A9262E 18%, transparent)',
            color: '#A9262E',
          }}
          aria-hidden="true"
        >
          <Gift className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[13.5px] font-semibold text-[var(--color-text)] leading-snug">
            新年礼遇 · 战斗老母鸡免费流量重置（{summaryLabel}）
          </p>
          <p className="mt-0.5 text-[11.5px] text-[var(--color-text-muted)] leading-snug">
            有效至 2027-02-20（含当天）· 仅限站内 Web · 中途过期续费仍保留
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={openDrawer}
        className="shrink-0 inline-flex items-center justify-center gap-1 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] px-3.5 py-2 text-xs font-semibold text-[var(--color-on-primary)] transition-colors cursor-pointer whitespace-nowrap"
      >
        <span>{ctaLabel}</span>
        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}
