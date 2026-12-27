import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ChevronRight, Headset, MessagesSquare } from 'lucide-react'
import { hasMerchantSupportEntry } from '../../auth/merchantAccess'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { AuthUser } from '../../types/merchant'
import type { MerchantUnreadSummary } from '../../types/support'
import { formatBadgeCount } from '../../utils/orderAttention'
import CountBadge from '../ui/CountBadge'
import { CHAT_PRIMARY_ACTION_BUTTON_CLASS, CHAT_SECONDARY_ACTION_BUTTON_CLASS } from './chatStyles'

export const BUYER_SUPPORT_ENTRY_LABEL = '我的咨询'
export const MERCHANT_SUPPORT_ENTRY_LABEL = '商家接待台'

export interface MerchantSupportBadgeInfo {
  /** Primary badge number shown on entry pills/rows (prioritizes waiting-human over unread). */
  count: number
  waitingHuman: number
  unread: number
  isUrgentWaiting: boolean
  /** Accessible suffix describing waiting-human / unread counts (empty when both are 0). */
  ariaSuffix: string
}

export function getMerchantSupportBadgeInfo(summary: MerchantUnreadSummary | null): MerchantSupportBadgeInfo {
  const waitingHuman = Math.max(0, summary?.totalWaitingHuman ?? 0)
  const unread = Math.max(0, summary?.totalUnread ?? 0)
  const count = waitingHuman > 0 ? waitingHuman : unread
  const isUrgentWaiting = waitingHuman > 0
  let ariaSuffix = ''
  if (waitingHuman > 0 && unread > 0) {
    ariaSuffix = `，有 ${formatBadgeCount(waitingHuman)} 个待人工，${formatBadgeCount(unread)} 条未读`
  } else if (waitingHuman > 0) {
    ariaSuffix = `，有 ${formatBadgeCount(waitingHuman)} 个待人工`
  } else if (unread > 0) {
    ariaSuffix = `，有 ${formatBadgeCount(unread)} 条未读`
  }
  return { count, waitingHuman, unread, isUrgentWaiting, ariaSuffix }
}

export function getMerchantSupportEntryLabel(
  user: AuthUser | null | undefined,
  opts?: { includeShopName?: boolean },
): string {
  if (opts?.includeShopName && user?.merchantStaff?.merchantName) {
    return `${MERCHANT_SUPPORT_ENTRY_LABEL} · ${user.merchantStaff.merchantName}`
  }
  return MERCHANT_SUPPORT_ENTRY_LABEL
}

const DRAWER_ROW_CLASS =
  'w-full flex items-center gap-3 px-3 min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer text-left text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]'

const HOVER_CARD_ROW_CLASS =
  'avatar-card-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]'

export function BuyerSupportEntryLink({
  variant,
  onNavigate,
}: {
  variant: 'navbar-pill' | 'drawer-row' | 'hover-card-row'
  onNavigate?: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const supportUnreadCount = useAppStore((s) => s.supportUnreadSummary.totalUnread)
  const isActive =
    location.pathname.startsWith('/support') || location.pathname.startsWith('/pre-sales')
  const ariaLabel = supportUnreadCount > 0
    ? `${BUYER_SUPPORT_ENTRY_LABEL}，有 ${formatBadgeCount(supportUnreadCount)} 条未读`
    : BUYER_SUPPORT_ENTRY_LABEL

  if (variant === 'navbar-pill') {
    return (
      <button
        type="button"
        onClick={() => {
          onNavigate?.()
          navigate('/support')
        }}
        title={BUYER_SUPPORT_ENTRY_LABEL}
        aria-label={ariaLabel}
        aria-current={isActive ? 'page' : undefined}
        data-testid="nav-support"
        className={`hidden md:flex relative items-center gap-1.5 px-3 py-2 rounded-full cursor-pointer transition-colors border whitespace-nowrap focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] ${
          isActive
            ? 'bg-[var(--color-primary-tint)] text-[var(--color-chat-action)] border-[var(--color-primary-tint-strong)]'
            : 'bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)] hover:border-[var(--color-primary-tint-strong)]'
        }`}
      >
        <Headset className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="hidden lg:inline font-bold text-xs">{BUYER_SUPPORT_ENTRY_LABEL}</span>
        {supportUnreadCount > 0 && (
          <CountBadge
            count={supportUnreadCount}
            className="absolute -right-1 -top-1 ring-[var(--color-background)]"
            testId="nav-support-badge"
          />
        )}
      </button>
    )
  }

  if (variant === 'drawer-row') {
    return (
      <button
        type="button"
        className={`${DRAWER_ROW_CLASS} relative`}
        aria-label={ariaLabel}
        onClick={() => {
          onNavigate?.()
          navigate('/support')
        }}
        data-testid="drawer-support"
      >
        <Headset className="w-4 h-4 shrink-0 text-[var(--color-chat-muted)]" aria-hidden="true" />
        <span className="truncate">{BUYER_SUPPORT_ENTRY_LABEL}</span>
        {supportUnreadCount > 0 && (
          <span
            data-testid="drawer-support-badge"
            className="ml-auto shrink-0 min-w-5 h-5 px-1.5 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[10px] leading-4 font-bold text-center inline-flex items-center justify-center"
          >
            {formatBadgeCount(supportUnreadCount)}
          </span>
        )}
      </button>
    )
  }

  return (
    <Link
      to="/support"
      onClick={() => onNavigate?.()}
      aria-label={ariaLabel}
      data-testid="hover-card-row-support"
      className={HOVER_CARD_ROW_CLASS}
    >
      <Headset className="w-4 h-4 shrink-0 opacity-70" aria-hidden="true" />
      <span className="truncate">{BUYER_SUPPORT_ENTRY_LABEL}</span>
      {supportUnreadCount > 0 && (
        <CountBadge
          count={supportUnreadCount}
          className="ml-auto shrink-0"
          testId="hover-card-row-support-badge"
        />
      )}
      <ChevronRight className={`w-3.5 h-3.5 shrink-0 opacity-55 ${supportUnreadCount > 0 ? '' : 'ml-auto'}`} aria-hidden="true" />
    </Link>
  )
}

export function MerchantSupportEntryLink({
  variant,
  user: explicitUser,
  onNavigate,
  tone = 'secondary',
  label,
  allowServerConfirmedStaff = false,
  className,
}: {
  variant: 'navbar-pill' | 'drawer-row' | 'hover-card-row' | 'card-action'
  user?: AuthUser | null
  onNavigate?: () => void
  tone?: 'primary' | 'secondary'
  /** Optional explicit visible label override for action buttons (e.g. "前往商家接待台"). */
  label?: string
  /** Set ONLY when a live server eligibility response confirmed active staff status ahead of local user refresh (still blocks admin & banned). */
  allowServerConfirmedStaff?: boolean
  className?: string
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const storeUser = useAuthStore((s) => s.user)
  const user = explicitUser !== undefined ? explicitUser : storeUser
  const merchantSummary = useAppStore((s) => s.merchantSupportSummary)

  const canRender = hasMerchantSupportEntry(user) || Boolean(
    allowServerConfirmedStaff
    && user
    && user.role !== 'admin'
    && user.accountStatus !== 'banned',
  )
  if (!canRender) return null

  const badge = getMerchantSupportBadgeInfo(merchantSummary)
  const isActive = location.pathname === '/merchant-support' || location.pathname.startsWith('/merchant-support/')
  const rowLabel = label ?? getMerchantSupportEntryLabel(user, { includeShopName: variant === 'drawer-row' || variant === 'hover-card-row' })
  const displayLabel = label ?? MERCHANT_SUPPORT_ENTRY_LABEL
  const ariaLabel = `${displayLabel}${badge.ariaSuffix}`

  if (variant === 'navbar-pill') {
    return (
      <button
        type="button"
        onClick={() => {
          onNavigate?.()
          navigate('/merchant-support')
        }}
        title={MERCHANT_SUPPORT_ENTRY_LABEL}
        aria-label={ariaLabel}
        aria-current={isActive ? 'page' : undefined}
        data-testid="nav-merchant-support"
        className={`hidden md:flex relative items-center gap-1.5 px-3 py-2 rounded-full cursor-pointer transition-colors border whitespace-nowrap focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] ${
          isActive
            ? 'bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)] border-[var(--color-chat-mine-bg)]'
            : 'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)] border-[color-mix(in_srgb,var(--color-primary)_22%,var(--color-border))] hover:bg-[color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))]'
        }`}
      >
        <MessagesSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="hidden lg:inline font-bold text-xs">{MERCHANT_SUPPORT_ENTRY_LABEL}</span>
        {badge.count > 0 && (
          <CountBadge
            count={badge.count}
            className="absolute -right-1 -top-1 ring-[var(--color-background)]"
            testId="nav-merchant-support-badge"
          />
        )}
      </button>
    )
  }

  if (variant === 'drawer-row') {
    return (
      <button
        type="button"
        className={`${DRAWER_ROW_CLASS} relative text-[var(--color-chat-action)] bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] border border-[color-mix(in_srgb,var(--color-primary)_22%,var(--color-border))] hover:bg-[color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))]`}
        aria-label={ariaLabel}
        onClick={() => {
          onNavigate?.()
          navigate('/merchant-support')
        }}
        data-testid="drawer-merchant-support"
      >
        <MessagesSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{rowLabel}</span>
        {badge.count > 0 && (
          <span
            data-testid="drawer-merchant-support-badge"
            className="ml-auto shrink-0 min-w-5 h-5 px-1.5 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[10px] leading-4 font-bold text-center inline-flex items-center justify-center"
          >
            {formatBadgeCount(badge.count)}
          </span>
        )}
      </button>
    )
  }

  if (variant === 'hover-card-row') {
    return (
      <Link
        to="/merchant-support"
        onClick={() => onNavigate?.()}
        aria-label={ariaLabel}
        data-testid="hover-card-row-merchant-support"
        className={HOVER_CARD_ROW_CLASS}
      >
        <MessagesSquare className="w-4 h-4 shrink-0 opacity-70" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{rowLabel}</span>
        {badge.count > 0 && (
          <CountBadge
            count={badge.count}
            className="ml-auto shrink-0"
            testId="hover-card-row-merchant-support-badge"
          />
        )}
        <ChevronRight className={`w-3.5 h-3.5 shrink-0 opacity-55 ${badge.count > 0 ? '' : 'ml-auto'}`} aria-hidden="true" />
      </Link>
    )
  }

  const baseToneClass = tone === 'primary'
    ? `${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-xl text-xs px-4 py-2 inline-flex min-h-[44px] items-center gap-1.5`
    : `${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-xl text-xs px-4 py-2 inline-flex min-h-[44px] items-center gap-1.5`
  return (
    <Link
      to="/merchant-support"
      onClick={() => onNavigate?.()}
      aria-label={ariaLabel}
      data-testid="card-merchant-support"
      className={className ? `${baseToneClass} ${className}` : baseToneClass}
    >
      <MessagesSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{displayLabel}</span>
      {badge.count > 0 && (
        <CountBadge
          count={badge.count}
          className="shrink-0"
          testId="card-merchant-support-badge"
        />
      )}
    </Link>
  )
}
