import { MessageSquare } from 'lucide-react'
import SafeImage from './ui/SafeImage'
import { formatDateTime } from '../utils/datetime'
import { isActionRequired, type NotificationGroup } from '../utils/notificationGroups'

function formatTime(value: string) {
  return formatDateTime(value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function orderTail(payload: Record<string, unknown> | null | undefined): string | null {
  const orderNo = payload?.orderNo
  return typeof orderNo === 'string' && orderNo ? orderNo.slice(-6) : null
}

/** One order's notifications as a single card: product thumbnail, latest update, older updates in brief. */
export default function NotificationCard({
  group,
  onOpen,
  disabled,
  testId,
}: {
  group: NotificationGroup
  onOpen: (group: NotificationGroup) => void
  disabled?: boolean
  testId?: string
}) {
  const { latest, earlier, unreadIds } = group
  const unread = unreadIds.length > 0
  const actionRequired = isActionRequired(group)
  const tail = orderTail(latest.payload)
  const productName = typeof latest.payload?.productName === 'string' ? latest.payload.productName : '商品'

  const tone = actionRequired
    ? 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]'
    : unread
      ? 'border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_3.5%,transparent)]'
      : 'border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-surface)_50%,transparent)]'

  return (
    <button
      type="button"
      onClick={() => onOpen(group)}
      disabled={disabled}
      className={`w-full text-left rounded-xl border p-3.5 sm:p-4 transition-colors ${tone}`}
      data-testid={testId}
      data-notification-category={latest.category}
      data-notification-event={latest.eventType}
      data-related-order-id={latest.relatedOrderId ?? undefined}
    >
      <div className="flex items-start gap-3">
        {latest.relatedOrderId != null ? (
          <SafeImage
            src={latest.productImageUrl ?? undefined}
            alt={productName}
            loading="lazy"
            className="w-12 h-12 rounded-lg object-cover shrink-0 border border-[var(--color-border)] bg-[var(--color-surface)]"
          />
        ) : (
          <div className="w-12 h-12 rounded-lg shrink-0 flex items-center justify-center bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] text-[var(--color-primary)]">
            <MessageSquare className="w-5 h-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <h3 className="font-semibold text-sm text-[var(--color-text)] break-words">{latest.title}</h3>
              {actionRequired && (
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded-full text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                  需要你处理
                </span>
              )}
            </div>
            <span className={`shrink-0 text-[11px] font-medium ${unread ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]'}`}>
              {unread ? (unreadIds.length > 1 ? `${unreadIds.length} 条未读` : '未读') : '已读'}
            </span>
          </div>
          <p className="mt-1 text-sm leading-6 text-[var(--color-text-muted)] break-words line-clamp-3">{latest.body}</p>
          {earlier.length > 0 && (
            <p className="mt-1 text-xs text-[var(--color-text-muted)] truncate" data-testid="notification-earlier">
              此前：{earlier.slice(0, 3).map((item) => item.title).join(' · ')}
              {earlier.length > 3 ? ` 等 ${earlier.length} 条` : ''}
            </p>
          )}
          <div className="mt-1.5 text-[11px] text-[var(--color-text-muted)]">
            {tail ? `订单尾号 ${tail} · ` : ''}{formatTime(latest.createdAt)}
          </div>
        </div>
      </div>
    </button>
  )
}
