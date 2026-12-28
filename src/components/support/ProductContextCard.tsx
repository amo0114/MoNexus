import { Link } from 'react-router-dom'
import {
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  ChevronUp,
  Loader2,
  Package,
  Send,
} from 'lucide-react'
import type { PreSalesProductBrief } from '../../types/support'
import {
  CHAT_ACTION_LINK_CLASS,
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
} from './chatStyles'

export function ProductContextThumb({
  product,
  sizeClass = 'w-9 h-9',
  accent = false,
  onImageLoad,
}: {
  product: PreSalesProductBrief
  sizeClass?: string
  accent?: boolean
  onImageLoad?: () => void
}) {
  if (product.imageUrl) {
    return (
      <img
        src={product.imageUrl}
        alt={product.name}
        onLoad={onImageLoad}
        className={`${sizeClass} rounded-lg object-cover border border-[var(--color-border)] bg-[var(--color-image-placeholder)] shrink-0`}
      />
    )
  }
  return (
    <div
      className={`${sizeClass} rounded-lg border border-[var(--color-border)] bg-[var(--color-image-placeholder)] flex items-center justify-center ${
        accent ? CHAT_ACTION_LINK_CLASS : CHAT_MUTED_TEXT_CLASS
      } shrink-0`}
      aria-hidden="true"
    >
      <Package className="w-4 h-4" />
    </div>
  )
}

export interface ProductContextCardProps {
  product: PreSalesProductBrief
  mode: 'current' | 'planned' | 'switch'
  variant: 'inline' | 'rail'
  /** Compact mobile density (shows 32px thumb at 320px so thumbnail + title + price + action fit without crowding). */
  mobileCompact?: boolean
  workspaceCompact?: boolean
  extraClassName?: string
  switching?: boolean
  onSwitch?: () => void
  onCollapse?: () => void
  onNavigateLink?: () => void
  testId?: string
}

/**
 * Unified slim product context card shared across:
 * - Mobile / Tablet / 2-col inline pinned context bar (`presales-inline-product-bar` / `presales-switch-product-card`)
 * - Desktop right rail & collapsible drawer (`PreSalesContextRail.tsx`)
 *
 * Displays strictly thumbnail + title + tabular points price + single primary action (`查看商品` or `发送此商品`).
 */
export default function ProductContextCard({
  product,
  mode,
  variant,
  mobileCompact = false,
  workspaceCompact = false,
  extraClassName = '',
  switching = false,
  onSwitch,
  onCollapse,
  onNavigateLink,
  testId,
}: ProductContextCardProps) {
  const isSwitch = mode === 'switch'
  const contextLabel =
    mode === 'switch'
      ? '同店另一款商品'
      : mode === 'planned'
        ? '拟咨询商品'
        : '当前咨询商品'

  if (variant === 'rail') {
    return (
      <section
        className={`card !p-3.5 flex flex-col gap-2.5 ${
          isSwitch ? 'border-[var(--color-primary-border-subtle)]' : ''
        } ${extraClassName}`}
        data-testid={testId}
      >
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-text)]">
          {isSwitch ? (
            <ArrowLeftRight className={`w-3.5 h-3.5 shrink-0 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />
          ) : (
            <Package className={`w-3.5 h-3.5 shrink-0 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />
          )}
          <span>{isSwitch ? '正在浏览同店另一款商品' : contextLabel}</span>
        </div>
        <div className="flex items-center gap-2.5 min-w-0">
          <ProductContextThumb product={product} sizeClass="w-12 h-12" accent={isSwitch} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="text-sm font-semibold leading-5 text-[var(--color-text)] line-clamp-2" title={product.name}>
              {product.name}
            </div>
            <div className="text-[15px] font-bold leading-tight text-[var(--color-points)] tabular-nums">
              {product.price.toLocaleString('zh-CN')}
              <span className={`text-xs font-medium ${CHAT_MUTED_TEXT_CLASS} ml-1`}>积分</span>
            </div>
          </div>
        </div>
        {isSwitch ? (
          <button
            type="button"
            className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} w-full py-1.5 px-3 text-xs min-h-[34px]`}
            disabled={switching}
            onClick={onSwitch}
            data-testid="presales-switch-product-confirm"
          >
            {switching ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {switching ? '发送中…' : '发送此商品'}
          </button>
        ) : (
          <Link
            to={`/product/${product.id}`}
            onClick={onNavigateLink}
            className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} w-full py-1.5 px-3 text-xs min-h-[34px]`}
          >
            <span>查看商品详情</span>
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        )}
      </section>
    )
  }

  return (
    <div
      className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2 min-w-0 ${
        mobileCompact
          ? 'px-2.5 py-1.5 min-h-[46px]'
          : workspaceCompact
            ? 'px-4 py-1.5 min-h-[46px]'
            : 'px-5 py-2 min-h-[52px]'
      } ${extraClassName}`}
      data-testid={testId}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <ProductContextThumb
          product={product}
          sizeClass={mobileCompact ? 'w-8 h-8 min-[375px]:w-9 min-[375px]:h-9' : 'w-10 h-10'}
          accent={isSwitch}
        />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold leading-tight text-[var(--color-text)] truncate" title={product.name}>
            {product.name}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] leading-tight mt-0.5 min-w-0">
            <span className="text-[var(--color-points)] font-bold tabular-nums shrink-0">
              {product.price.toLocaleString('zh-CN')} 积分
            </span>
            <span className={`${CHAT_MUTED_TEXT_CLASS} truncate`}>
              · {contextLabel}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {isSwitch ? (
          <button
            type="button"
            className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} text-xs shrink-0 whitespace-nowrap ${
              mobileCompact ? 'py-1 px-2 min-h-[32px]' : 'py-1.5 px-3 min-h-[36px]'
            }`}
            disabled={switching}
            onClick={onSwitch}
            data-testid="presales-switch-product-confirm"
          >
            {switching ? '发送中…' : '发送此商品'}
          </button>
        ) : (
          <Link
            to={`/product/${product.id}`}
            onClick={onNavigateLink}
            className={`inline-flex items-center gap-0.5 text-xs font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline px-1 shrink-0 whitespace-nowrap ${
              mobileCompact ? 'min-h-[32px]' : 'min-h-[36px]'
            }`}
          >
            <span>查看商品</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        )}
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="收起商品卡片"
            aria-expanded="true"
            title="收起"
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--color-chat-muted)] hover:bg-[var(--color-background)] hover:text-[var(--color-text)] cursor-pointer shrink-0 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
            data-testid="presales-product-bar-collapse"
          >
            <ChevronUp className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Lightweight centered timeline event for historical `kind: 'product_card'` switches in chat streams.
 * Prevents rendering a second bulky white product card alongside the pinned context bar / right rail,
 * while preserving chronological product-switch history, timestamps, fallback body, and buyer product links.
 */
export function ProductSwitchTimelineEvent({
  product,
  fallbackBody,
  formattedTime,
  showProductLink = true,
  testId,
}: {
  product: PreSalesProductBrief | null | undefined
  fallbackBody: string
  formattedTime: string
  showProductLink?: boolean
  testId?: string
}) {
  const displayName = product?.name || fallbackBody || '已切换咨询商品'
  return (
    <li
      className="my-0.5 self-center max-w-[94%] rounded-xl border border-[color-mix(in_srgb,var(--color-border)_85%,transparent)] bg-[color-mix(in_srgb,var(--color-surface)_90%,var(--color-background))] px-3 py-1.5 text-xs shadow-sm"
      title={formattedTime}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 min-w-0">
        <ArrowLeftRight className={`w-3.5 h-3.5 shrink-0 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />
        <span className={`${CHAT_MUTED_TEXT_CLASS} shrink-0`}>已切换商品</span>
        <span className="font-semibold text-[var(--color-text)] truncate max-w-[180px] sm:max-w-[260px]" title={displayName}>
          {displayName}
        </span>
        {product && (
          <span className="text-[var(--color-points)] font-bold tabular-nums shrink-0">
            {product.price.toLocaleString('zh-CN')} 积分
          </span>
        )}
        {showProductLink && product && (
          <Link
            to={`/product/${product.id}`}
            className={`inline-flex items-center gap-0.5 ${CHAT_ACTION_LINK_CLASS} font-semibold hover:underline shrink-0 whitespace-nowrap`}
          >
            查看商品
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </Link>
        )}
        <span className="sr-only"> · {formattedTime}</span>
      </div>
    </li>
  )
}
