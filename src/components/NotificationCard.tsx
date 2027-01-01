import { Check, CheckCircle2, Gift, Headphones, Package } from 'lucide-react'
import SafeImage from './ui/SafeImage'
import {
  formatRelativeNotificationTime,
  getNotificationVisualKind,
  isActionRequired,
  type NotificationGroup,
} from '../utils/notificationGroups'

function orderTail(payload: Record<string, unknown> | null | undefined): string | null {
  const orderNo = payload?.orderNo
  return typeof orderNo === 'string' && orderNo ? orderNo.slice(-6) : null
}

/**
 * V2 Linear / Vercel / Notion inspired notification row:
 * - `stream` (default): borderless hairline row with a single clean leading unread dot,
 *   semantic entity icon/thumbnail, bold-to-muted unread/read contrast, and optional
 *   sibling quick-mark-read action revealed on hover/focus (never nested buttons).
 * - `pinned-benefit`: single restrained warm-tinted card reserved for active festive
 *   benefits inside the notification stream, with a clear inline action cue.
 */
export default function NotificationCard({
  group,
  onOpen,
  onQuickMarkRead,
  variant = 'stream',
  disabled,
  testId,
}: {
  group: NotificationGroup
  onOpen: (group: NotificationGroup) => void
  onQuickMarkRead?: (group: NotificationGroup) => void
  variant?: 'stream' | 'pinned-benefit'
  disabled?: boolean
  testId?: string
}) {
  const { latest, earlier, unreadIds } = group
  const unread = unreadIds.length > 0
  const actionRequired = isActionRequired(group)
  const visualKind = getNotificationVisualKind(latest)
  const tail = orderTail(latest.payload)
  const productName = typeof latest.payload?.productName === 'string' ? latest.payload.productName : '商品'
  const relativeTime = formatRelativeNotificationTime(latest.createdAt)
  const totalInBundle = earlier.length + 1

  if (variant === 'pinned-benefit') {
    return (
      <div
        className="group relative rounded-xl border transition-colors"
        style={{
          borderColor: 'color-mix(in srgb, #A9262E 22%, var(--color-border))',
          backgroundColor: 'color-mix(in srgb, #A9262E 5%, var(--color-surface))',
        }}
      >
        <button
          type="button"
          onClick={() => onOpen(group)}
          disabled={disabled}
          className="w-full text-left p-3.5 flex items-start gap-3 rounded-xl cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
          data-testid={testId}
          data-notification-category={latest.category}
          data-notification-event={latest.eventType}
          data-related-order-id={latest.relatedOrderId ?? undefined}
        >
          <span
            className="w-9 h-9 rounded-[10px] shrink-0 flex items-center justify-center mt-0.5 border"
            style={{
              backgroundColor: 'color-mix(in srgb, #A9262E 11%, var(--color-surface))',
              borderColor: 'color-mix(in srgb, #A9262E 20%, transparent)',
              color: '#A9262E',
            }}
            aria-hidden="true"
          >
            <Gift className="w-[18px] h-[18px]" />
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="sr-only">{unread ? '未读' : '已读'}</span>
                {unread && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: '#A9262E' }}
                    aria-hidden="true"
                  />
                )}
                <h3 className="text-[13.5px] font-semibold text-[var(--color-text)] leading-snug break-words">
                  {latest.title}
                </h3>
                <span
                  className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px] leading-none"
                  style={{
                    backgroundColor: 'color-mix(in srgb, #A9262E 12%, transparent)',
                    color: '#A9262E',
                  }}
                >
                  新年礼遇
                </span>
              </div>
              <span className="shrink-0 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {relativeTime}
              </span>
            </div>

            <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)] break-words line-clamp-2">
              {latest.body}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
              <span
                className="inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-semibold text-white"
                style={{ backgroundColor: '#A9262E' }}
              >
                查看权益 →
              </span>
              <span className="text-[11px] text-[var(--color-text-muted)]">
                {unread ? '已自动到账 · 点击直达' : '已读 · 点击随时查看'}
              </span>
            </div>
          </div>
        </button>

        {unread && onQuickMarkRead && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onQuickMarkRead(group)
            }}
            disabled={disabled}
            aria-label="标为已读"
            data-testid={testId ? `${testId}-quick-read` : undefined}
            className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer disabled:opacity-50"
          >
            <Check className="w-3 h-3" aria-hidden="true" />
            标为已读
          </button>
        )}
      </div>
    )
  }

  const rowSurface = actionRequired
    ? 'bg-[var(--color-warning-bg)] hover:bg-[color-mix(in_srgb,var(--color-warning-bg)_88%,var(--color-text)_4%)]'
    : unread
      ? 'bg-[color-mix(in_srgb,var(--color-primary)_3.5%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_6.5%,transparent)]'
      : 'bg-transparent hover:bg-[color-mix(in_srgb,var(--color-text)_3%,transparent)]'

  const dotColor = visualKind === 'benefit'
    ? '#A9262E'
    : visualKind === 'support'
      ? 'var(--color-info, var(--color-primary))'
      : 'var(--color-primary)'

  return (
    <div className={`group relative transition-colors ${rowSurface}`}>
      {unread && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2 top-[22px] w-1.5 h-1.5 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
      )}

      <button
        type="button"
        onClick={() => onOpen(group)}
        disabled={disabled}
        className="w-full text-left pl-5 pr-4 sm:pr-5 py-3 flex items-start gap-3 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_2px_var(--color-primary)]"
        data-testid={testId}
        data-notification-category={latest.category}
        data-notification-event={latest.eventType}
        data-related-order-id={latest.relatedOrderId ?? undefined}
      >
        {latest.relatedOrderId != null ? (
          <SafeImage
            src={latest.productImageUrl ?? undefined}
            alt={productName}
            loading="lazy"
            className="w-9 h-9 rounded-[10px] object-cover shrink-0 mt-0.5 border border-[var(--color-border)] bg-[var(--color-surface)]"
          />
        ) : visualKind === 'benefit' ? (
          <span
            className="w-9 h-9 rounded-[10px] shrink-0 mt-0.5 flex items-center justify-center border"
            style={{
              backgroundColor: 'color-mix(in srgb, #A9262E 10%, var(--color-surface))',
              borderColor: 'color-mix(in srgb, #A9262E 18%, transparent)',
              color: '#A9262E',
            }}
            aria-hidden="true"
          >
            <Gift className="w-4 h-4" />
          </span>
        ) : visualKind === 'support' ? (
          <span
            className="w-9 h-9 rounded-[10px] shrink-0 mt-0.5 flex items-center justify-center bg-[color-mix(in_srgb,var(--color-info,var(--color-primary))_10%,transparent)] text-[var(--color-info,var(--color-primary))]"
            aria-hidden="true"
          >
            <Headphones className="w-4 h-4" />
          </span>
        ) : visualKind === 'order' ? (
          <span
            className="w-9 h-9 rounded-[10px] shrink-0 mt-0.5 flex items-center justify-center bg-[var(--color-primary-tint)] text-[var(--color-primary)]"
            aria-hidden="true"
          >
            <Package className="w-4 h-4" />
          </span>
        ) : (
          <span
            className="w-9 h-9 rounded-[10px] shrink-0 mt-0.5 flex items-center justify-center border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text-muted)]"
            aria-hidden="true"
          >
            <CheckCircle2 className="w-4 h-4" />
          </span>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="sr-only">{unread ? '未读' : '已读'}</span>
              <h3
                className={`text-[13.5px] leading-snug break-words ${
                  unread ? 'font-semibold text-[var(--color-text)]' : 'font-normal text-[var(--color-text-muted)]'
                }`}
              >
                {latest.title}
              </h3>
              {actionRequired && (
                <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                  需要你处理
                </span>
              )}
            </div>
            <span
              className={`shrink-0 text-[11px] tabular-nums text-[var(--color-text-muted)] ${
                unread && onQuickMarkRead ? 'sm:group-hover:opacity-0 sm:group-focus-within:opacity-0 transition-opacity' : ''
              }`}
            >
              {relativeTime}
            </span>
          </div>

          {latest.body && (
            <p
              className={`mt-0.5 text-xs leading-5 break-words line-clamp-2 ${
                unread ? 'text-[var(--color-text-muted)]' : 'text-[color-mix(in_srgb,var(--color-text-muted)_82%,transparent)]'
              }`}
            >
              {latest.body}
            </p>
          )}

          {earlier.length > 0 && (
            <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)] truncate" data-testid="notification-earlier">
              此前：{earlier.slice(0, 3).map((item) => item.title).join(' · ')}
              {earlier.length > 3 ? ` 等 ${earlier.length} 条` : ''}
            </p>
          )}

          {(unreadIds.length > 1 || totalInBundle > 1 || tail) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-muted)]">
              {unreadIds.length > 1 ? (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    visualKind === 'support'
                      ? 'bg-[color-mix(in_srgb,var(--color-info,var(--color-primary))_10%,transparent)] text-[var(--color-info,var(--color-primary))]'
                      : 'bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
                  }`}
                >
                  {unreadIds.length} 条未读已合并
                </span>
              ) : totalInBundle > 1 ? (
                <span className="inline-flex items-center rounded-full bg-[var(--color-background)] border border-[var(--color-border)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--color-text-muted)]">
                  含 {totalInBundle} 条记录
                </span>
              ) : null}
              {tail && <span>订单尾号 {tail}</span>}
            </div>
          )}
        </div>
      </button>

      {unread && onQuickMarkRead && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onQuickMarkRead(group)
          }}
          disabled={disabled}
          aria-label="标为已读"
          data-testid={testId ? `${testId}-quick-read` : undefined}
          className="hidden sm:inline-flex items-center gap-1 absolute right-4 top-2.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] shadow-xs opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer disabled:opacity-50"
        >
          <Check className="w-3 h-3" aria-hidden="true" />
          标为已读
        </button>
      )}
    </div>
  )
}
