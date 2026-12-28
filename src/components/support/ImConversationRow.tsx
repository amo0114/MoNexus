import { Link } from 'react-router-dom'
import ConversationAvatar from './ConversationAvatar'
import { formatImRelativeTime, formatUnreadBadge, type ImStatusPrefix } from './imListFormatters'
import { formatTime } from './supportLabels'

const PREFIX_TONE_CLASS: Record<ImStatusPrefix['tone'], string> = {
  warning: 'text-[var(--color-warning-text)]',
  success: 'text-[var(--color-success-text)]',
  muted: 'text-[var(--color-text-muted)]',
}

export interface ImConversationRowProps {
  to: string
  testId: string
  avatarKind: 'merchant' | 'platform'
  avatarName?: string | null
  merchantAvatarUrl?: string | null
  title: string
  subtitle?: string | null
  activityAt: string
  statusPrefix?: ImStatusPrefix | null
  preview: string
  unreadCount?: number | null
  /** Strictly true only for eligible merchant channels when latest own message was read by shop. */
  showReadCue?: boolean
  /** Highlight row as the currently selected thread inside the desktop workspace left rail. */
  active?: boolean
  /** Replace current history entry instead of pushing (desktop rail thread-to-thread switch, P1-03). */
  replace?: boolean
  /** Session-bound return navigation state passed into the destination conversation route. */
  linkState?: unknown
}

/**
 * Compact 2-line IM conversation row for `/support` (Phase 1 PR 3 & reusable in Phase 2 PR 5):
 * - Left: deterministic shop-initial brand avatar (with `merchantAvatarUrl` slot) or platform icon
 * - Line 1: title (+ optional subtle context) + right-aligned Asia/Shanghai relative timestamp
 * - Line 2: at most 1 priority status prefix + single-line public preview + mutually exclusive unread pill OR subtle `已读`
 */
export default function ImConversationRow({
  to,
  testId,
  avatarKind,
  avatarName,
  merchantAvatarUrl,
  title,
  subtitle,
  activityAt,
  statusPrefix = null,
  preview,
  unreadCount,
  showReadCue = false,
  active = false,
  replace = false,
  linkState,
}: ImConversationRowProps) {
  const unreadBadge = formatUnreadBadge(unreadCount)
  const relativeTime = formatImRelativeTime(activityAt)
  const fullTime = formatTime(activityAt)
  const renderReadCue = !unreadBadge && showReadCue

  return (
    <Link
      to={to}
      replace={replace}
      state={linkState}
      onClick={(e) => {
        // P2-02: Re-clicking the already-active conversation in the desktop workspace rail
        // keeps the current URL query (e.g. `?productId=...`), router state, and unsent draft intact.
        if (active && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
          e.preventDefault()
        }
      }}
      data-testid={testId}
      aria-current={active ? 'page' : undefined}
      data-active={active ? 'true' : undefined}
      className={`flex items-center gap-3 px-3.5 py-3 sm:px-4 border-l-2 transition-colors focus-visible:outline-none focus-visible:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] ${
        active
          ? 'border-l-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]'
          : 'border-l-transparent hover:bg-[color-mix(in_srgb,var(--color-primary)_4%,transparent)]'
      }`}
    >
      <ConversationAvatar
        kind={avatarKind}
        name={avatarName ?? title}
        merchantAvatarUrl={merchantAvatarUrl}
      />
      <div className="min-w-0 flex-1 flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2 min-w-0">
          <div className="min-w-0 flex-1 flex items-baseline gap-1.5">
            <span
              className={`font-semibold text-[15px] leading-5 text-[var(--color-text)] truncate ${
                subtitle ? 'shrink-0 max-w-[60%]' : 'min-w-0'
              }`}
            >
              {title}
            </span>
            {subtitle && (
              <span className="text-xs leading-4 text-[var(--color-text-muted)] truncate min-w-0 flex-1">
                · {subtitle}
              </span>
            )}
          </div>
          {relativeTime && (
            <time
              dateTime={activityAt}
              title={fullTime}
              data-testid="im-row-time"
              className="shrink-0 text-xs leading-4 text-[var(--color-text-muted)] tabular-nums"
            >
              {relativeTime}
            </time>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 min-w-0">
          <p className="min-w-0 flex-1 text-[13px] leading-5 text-[var(--color-text-muted)] truncate">
            {statusPrefix && (
              <span
                data-testid="im-row-status-prefix"
                className={`font-medium mr-1 ${PREFIX_TONE_CLASS[statusPrefix.tone]}`}
              >
                [{statusPrefix.label}]
              </span>
            )}
            <span data-testid="im-row-preview">{preview}</span>
          </p>
          {unreadBadge ? (
            <span
              data-testid="im-row-unread"
              aria-label={`${unreadBadge} 条未读消息`}
              className="shrink-0 rounded-full bg-[var(--color-danger)] min-w-[18px] h-[18px] px-1.5 text-[11px] leading-none font-bold text-white inline-flex items-center justify-center tabular-nums"
            >
              {unreadBadge}
            </span>
          ) : renderReadCue ? (
            <span
              data-testid="im-row-read-cue"
              className="shrink-0 text-[11px] leading-4 text-[var(--color-text-muted)]"
            >
              已读
            </span>
          ) : null}
        </div>
      </div>
    </Link>
  )
}
