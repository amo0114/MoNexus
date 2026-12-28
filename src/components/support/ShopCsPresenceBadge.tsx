import type { BuyerShopCsStatus, ShopCsStatusValue } from '../../types/support'

export interface ShopCsPresenceBadgeProps {
  shopCsStatus?: BuyerShopCsStatus | null
  aiEnabled?: boolean
  variant?: 'pill' | 'compact'
  className?: string
  testId?: string
}

const DOT_TONES: Record<Exclude<ShopCsStatusValue, 'unknown'>, string> = {
  human_online: 'bg-[var(--color-success)]',
  human_away: 'bg-[var(--color-warning)]',
  human_offline: 'bg-[var(--color-text-muted)]',
}

const PILL_TONES: Record<Exclude<ShopCsStatusValue, 'unknown'>, string> = {
  human_online:
    'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]',
  human_away:
    'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]',
  human_offline:
    'bg-[var(--color-surface)] text-[var(--color-text-muted)] border-[var(--color-border)]',
}

const COMPACT_TEXT_TONES: Record<Exclude<ShopCsStatusValue, 'unknown'>, string> = {
  human_online: 'text-[var(--color-success-text)]',
  human_away: 'text-[var(--color-warning-text)]',
  human_offline: 'text-[var(--color-text-muted)]',
}

function resolveLabels(status: Exclude<ShopCsStatusValue, 'unknown'>, aiEnabled: boolean) {
  if (status === 'human_online') {
    return {
      pill: '人工客服在线',
      compact: '在线',
      aria: '人工客服在线',
    }
  }
  if (status === 'human_away') {
    return {
      pill: aiEnabled ? '人工暂离 · AI 协助中' : '人工客服暂离',
      compact: '暂离',
      aria: aiEnabled ? '人工客服暂离，AI 协助中' : '人工客服暂离',
    }
  }
  return {
    pill: aiEnabled ? '人工离线 · AI 协助中' : '人工暂未在线',
    compact: '离线',
    aria: aiEnabled ? '人工客服离线，AI 协助中' : '人工暂未在线',
  }
}

/**
 * Shared buyer-facing shop human-CS presence indicator (Multi-CS P2).
 *
 * Strictly renders ONLY when `presenceMode === 'redis'` and `status !== 'unknown'`,
 * never disguises AI as live human availability, and never emits extra network requests.
 */
export default function ShopCsPresenceBadge({
  shopCsStatus,
  aiEnabled = false,
  variant = 'pill',
  className = '',
  testId = 'shop-cs-presence-badge',
}: ShopCsPresenceBadgeProps) {
  if (!shopCsStatus || shopCsStatus.presenceMode !== 'redis' || shopCsStatus.status === 'unknown') {
    return null
  }

  const status = shopCsStatus.status
  const labels = resolveLabels(status, aiEnabled)

  if (variant === 'compact') {
    return (
      <span
        data-testid={testId}
        data-presence-status={status}
        aria-label={labels.aria}
        title={labels.pill}
        className={`inline-flex items-center gap-1 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] font-semibold leading-none whitespace-nowrap ${COMPACT_TEXT_TONES[status]} ${className}`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_TONES[status]}`}
          aria-hidden="true"
        />
        <span>{labels.compact}</span>
      </span>
    )
  }

  return (
    <span
      data-testid={testId}
      data-presence-status={status}
      aria-label={labels.aria}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-tight whitespace-nowrap ${PILL_TONES[status]} ${className}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_TONES[status]}`}
        aria-hidden="true"
      />
      <span>{labels.pill}</span>
    </span>
  )
}
