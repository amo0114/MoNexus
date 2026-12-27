import { MessageCircle } from 'lucide-react'
import { usePreSalesEntry, type SharedPreSalesEntryController } from '../../hooks/usePreSalesEntry'
import type { PreSalesProductBrief } from '../../types/support'
import ShopCsPresenceBadge from '../support/ShopCsPresenceBadge'
import { Skeleton } from '../ui/Skeleton'

export interface PreSalesEntryTriggerProps {
  merchantId?: number
  product?: PreSalesProductBrief | null
  variant?: 'button' | 'card'
  className?: string
  /** Optional pre-probed controller to avoid duplicate `/api/pre-sales/entry` requests on PDP. */
  controller?: SharedPreSalesEntryController
}

/**
 * Probes `GET /api/pre-sales/entry` (or consumes a shared controller) and renders
 * the「售前咨询」entry ONLY when rollout mode, shop switch, and service period allow.
 * Navigates directly to full-page `/pre-sales/:conversationNo` or `/pre-sales/new`
 * on all viewports (no desktop drawer).
 */
export default function PreSalesEntryTrigger({
  merchantId,
  product = null,
  variant = 'button',
  className = '',
  controller,
}: PreSalesEntryTriggerProps) {
  const internalController = usePreSalesEntry({
    merchantId,
    product,
    enabled: !controller,
  })
  const active = controller ?? internalController

  if (active.loading) {
    if (variant === 'card') {
      return (
        <div
          role="status"
          aria-label="正在加载客服入口"
          aria-busy="true"
          data-testid="presales-entry-skeleton"
          className={`w-full h-[44px] rounded-xl ${className}`}
        >
          <Skeleton className="w-full h-full rounded-xl" />
        </div>
      )
    }
    return (
      <div
        role="status"
        aria-label="正在加载客服入口"
        aria-busy="true"
        data-testid="presales-entry-skeleton"
        className={`inline-block h-[40px] w-[132px] rounded-lg ${className}`}
      >
        <Skeleton className="w-full h-full rounded-lg" />
      </div>
    )
  }

  if (!active.available || !active.entry) return null

  const label = active.resolvedConvNo ? '继续售前咨询' : '售前咨询'

  if (variant === 'card') {
    return (
      <button
        type="button"
        onClick={active.openPreSales}
        data-testid="presales-entry-button"
        className={`w-full flex items-center justify-between gap-3 rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3.5 py-2.5 text-left text-sm font-semibold text-[var(--color-primary)] hover:opacity-95 transition-opacity cursor-pointer ${className}`}
      >
        <span className="inline-flex items-center gap-2">
          <MessageCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
        <span className="inline-flex items-center gap-2 shrink-0">
          <ShopCsPresenceBadge
            shopCsStatus={active.shopCsStatus}
            aiEnabled={active.aiEnabled}
            variant="compact"
          />
          <span className="text-xs font-normal text-[var(--color-text-muted)]">
            {active.aiEnabled ? 'AI + 人工客服' : '店铺人工客服'}
          </span>
        </span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={active.openPreSales}
      data-testid="presales-entry-button"
      className={`btn-secondary btn-sm inline-flex items-center justify-center gap-1.5 min-h-[40px] min-w-[132px] px-3 whitespace-nowrap ${className}`}
    >
      <MessageCircle className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
      <span>{label}</span>
      <ShopCsPresenceBadge
        shopCsStatus={active.shopCsStatus}
        aiEnabled={active.aiEnabled}
        variant="compact"
      />
    </button>
  )
}
