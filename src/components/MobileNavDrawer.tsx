import * as DialogPrimitive from '@radix-ui/react-dialog'
import { forwardRef, useLayoutEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Menu, X, Coins, User, ShieldCheck, Store, Clock, XCircle,
  AlertTriangle, Plus, Home, Trophy, Package, Wallet, CalendarCheck, Headset, MessagesSquare,
} from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { hasStreakDetails } from '../api/checkin'
import { useCheckin } from '../hooks/useCheckin'
import ThemeToggle from './ThemeToggle'
import { DialogOverlay, useDialogPortalPresence } from './ui/Dialog'
import UserAvatar from './ui/UserAvatar'
import { hasMerchantCapability } from '../auth/merchantAccess'

const ROW =
  'w-full flex items-center gap-3 px-3 min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer text-left'

const TONES = {
  primary:
    'text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]',
  muted:
    'text-[var(--color-text-muted)] bg-[color-mix(in_srgb,var(--color-text-muted)_10%,transparent)] border border-[var(--color-border)]',
  danger:
    'text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]',
} as const

type NavDrawerContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  onPresenceMount: () => () => void
}

const NavDrawerContent = forwardRef<HTMLDivElement, NavDrawerContentProps>(
  ({ onPresenceMount, ...props }, ref) => {
    useLayoutEffect(() => onPresenceMount(), [onPresenceMount])
    return <DialogPrimitive.Content ref={ref} {...props} />
  },
)
NavDrawerContent.displayName = 'NavDrawerContent'

/**
 * Mobile (<md) navigation drawer. Desktop keeps the inline pills in the
 * navbar; this drawer exposes the same role×status portal entries plus
 * points balance on small screens. Radix Dialog supplies focus trap,
 * ESC close and body scroll lock.
 */
export default function MobileNavDrawer() {
  const [open, setOpen] = useState(false)
  const [instantClose, setInstantClose] = useState(false)
  const { overlayZIndex, contentZIndex, register } = useDialogPortalPresence(50)
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const orderAttentionCount = useAppStore((s) => s.orderAttentionCount)
  const setCheckinModalOpen = useAppStore((s) => s.setCheckinModalOpen)
  const showCheckinEntry = Boolean(user && user.role !== 'admin')
  const checkinState = useCheckin({ enabled: open && showCheckinEntry })
  const checkinClaimableCount = hasStreakDetails(checkinState.status) ? checkinState.status.claimable.length : 0
  const checkinDone = Boolean(checkinState.status?.hasCheckedIn)
  const checkinNeedsAction = Boolean(checkinState.status && !checkinDone) || checkinClaimableCount > 0

  const go = (path: string) => {
    setOpen(false)
    navigate(path)
  }

  const displayName = user?.nickname || user?.email || '未登录'

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setInstantClose(false)
        setOpen(next)
      }}
    >
      <DialogPrimitive.Trigger asChild>
        <button
          type="button"
          className="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-full text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
          aria-label="打开导航菜单"
        >
          <Menu className="w-5 h-5" />
        </button>
      </DialogPrimitive.Trigger>

      <DialogPrimitive.Portal>
        <DialogOverlay
          instantClose={instantClose}
          onPresenceMount={register}
          style={overlayZIndex > 45 ? { zIndex: overlayZIndex } : undefined}
        />
        <NavDrawerContent
          onPresenceMount={register}
          data-instant-close={instantClose ? 'true' : undefined}
          style={contentZIndex > 50 ? { zIndex: contentZIndex } : undefined}
          className="drawer-enter fixed right-0 top-0 h-[100dvh] w-72 max-w-[85vw] z-50 flex flex-col bg-[var(--color-surface)] border-l border-[var(--color-border)] shadow-xl focus-visible:outline-none overflow-y-auto overscroll-contain pt-[var(--safe-top)] pr-[var(--safe-right)] pb-[calc(1.5rem+var(--safe-bottom))]"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-4 border-b border-[var(--color-border)] shrink-0">
            <DialogPrimitive.Title className="font-heading text-base font-bold text-[var(--color-text)] tracking-[0.15em]">
              菜单
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              className="inline-flex items-center justify-center w-10 h-10 rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
              aria-label="关闭菜单"
            >
              <X className="w-5 h-5" />
            </DialogPrimitive.Close>
          </div>

          {/* User identity → profile / login */}
          <div className="px-3 mt-4 shrink-0">
            <button
              onClick={() => go(user ? '/profile' : '/login')}
              className="w-full flex items-center gap-3 p-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] hover:border-[color-mix(in_srgb,var(--color-primary)_35%,transparent)] transition-colors cursor-pointer text-left"
            >
              <UserAvatar userId={user?.id} url={user?.avatarUrl} name={displayName} size={40} className="shadow-md" />
              <div className="min-w-0">
                <div className="font-bold text-sm text-[var(--color-text)] truncate">{displayName}</div>
                <div className="text-xs text-[var(--color-text-muted)]">{user ? '查看个人中心' : '登录后查看积分与订单'}</div>
              </div>
            </button>

            {user && (
            <button
              onClick={() => go('/profile')}
              className={`${ROW} mt-2 text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
            >
              <span className="bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] p-1.5 rounded-full">
                <Coins className="w-4 h-4 text-[var(--color-cta)]" />
              </span>
              积分余额
              <span className="ml-auto font-bold font-mono text-[var(--color-text)]">
                {user.points ?? '--'}
              </span>
            </button>
            )}
            {showCheckinEntry && (
            <button
              type="button"
              data-testid="drawer-checkin"
              onClick={() => {
                setInstantClose(true)
                setOpen(false)
                setCheckinModalOpen(true)
              }}
              className={`${ROW} mt-1 text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
            >
              <span className="bg-[var(--color-primary-tint)] p-1.5 rounded-full">
                <CalendarCheck className="w-4 h-4 text-[var(--color-primary)]" />
              </span>
              每日签到
              <span
                className={`ml-auto rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  checkinNeedsAction
                    ? 'bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
                    : 'bg-[var(--color-background)] text-[var(--color-text-muted)]'
                }`}
              >
                {checkinClaimableCount > 0 ? '有奖励' : checkinDone ? '今日已签' : '去签到'}
              </span>
            </button>
            )}
          </div>

          {/* Primary nav */}
          <nav className="px-3 mt-3 flex flex-col gap-1 shrink-0">
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/')}
            >
              <Home className="w-4 h-4 text-[var(--color-text-muted)]" />
              商城首页
            </button>
            {user && (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/recharge')}
              data-testid="drawer-recharge"
            >
              <Wallet className="w-4 h-4 text-[var(--color-text-muted)]" />
              积分充值
            </button>
            )}
            {user && (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/leaderboard')}
            >
              <Trophy className="w-4 h-4 text-[var(--color-text-muted)]" />
              积分排行榜
            </button>
            )}
            {user && (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] relative`}
              onClick={() => go('/orders')}
              data-testid="drawer-orders"
            >
              <Package className="w-4 h-4 text-[var(--color-text-muted)]" />
              我的订单
              {orderAttentionCount > 0 && (
                <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-[var(--color-danger)] text-[10px] leading-5 font-bold text-white text-center">
                  {orderAttentionCount > 99 ? '99+' : orderAttentionCount}
                </span>
              )}
            </button>
            )}
            {user && (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/support')}
              data-testid="drawer-support"
            >
              <Headset className="w-4 h-4 text-[var(--color-text-muted)]" />
              我的工单
            </button>
            )}
            {user?.merchantStaff && (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/merchant-support')}
              data-testid="drawer-merchant-support"
            >
              <MessagesSquare className="w-4 h-4 text-[var(--color-text-muted)]" />
              店铺客服 · {user.merchantStaff.merchantName}
            </button>
            )}
            {user ? (
            <button
              className={`${ROW} text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] active:bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]`}
              onClick={() => go('/profile')}
            >
              <User className="w-4 h-4 text-[var(--color-text-muted)]" />
              个人中心
            </button>
            ) : (
            <button
              className={`${ROW} ${TONES.primary}`}
              onClick={() => go('/login')}
              data-testid="drawer-login"
            >
              <User className="w-4 h-4" />
              登录
            </button>
            )}
          </nav>

          {/* Theme switcher — moved out of the cramped mobile navbar */}
          <div className="px-3 mt-3 shrink-0">
            <div className="flex items-center justify-between px-3 min-h-[44px] rounded-lg border border-[var(--color-border)] bg-[var(--color-background)]">
              <span className="text-sm font-medium text-[var(--color-text)]">主题</span>
              <ThemeToggle />
            </div>
          </div>

          {/* Portal entries — mirrors the desktop navbar pills (role × merchant.status) */}
          {(user?.role === 'user' ||
            hasMerchantCapability(user, 'history.read') ||
            user?.role === 'admin') && (
            <>
              <div className="px-6 mt-5 mb-1 text-xs font-semibold text-[var(--color-text-muted)] shrink-0">
                工作台
              </div>
              <div className="px-3 flex flex-col gap-1.5 shrink-0">
                {user?.role === 'user' && !user.merchant && (
                  <button className={`${ROW} ${TONES.primary}`} onClick={() => go('/merchant/apply')}>
                    <Plus className="w-4 h-4" />
                    申请成为商家
                  </button>
                )}
                {user?.role === 'user' && user.merchant?.status === 'pending' && (
                  <div className={`${ROW} cursor-default ${TONES.muted}`}>
                    <Clock className="w-4 h-4" />
                    商家申请审核中
                  </div>
                )}
                {user?.role === 'user' && user.merchant?.status === 'rejected' && (
                  <button className={`${ROW} ${TONES.muted} hover:bg-[color-mix(in_srgb,var(--color-text-muted)_15%,transparent)]`} onClick={() => go('/merchant/apply')}>
                    <XCircle className="w-4 h-4" />
                    申请被拒，重新申请
                  </button>
                )}
                {user?.role === 'user' && user.merchant?.status === 'suspended' && !hasMerchantCapability(user, 'history.read') && (
                  <div className={`${ROW} cursor-default ${TONES.danger}`}>
                    <AlertTriangle className="w-4 h-4" />
                    账号已停用
                  </div>
                )}
                {hasMerchantCapability(user, 'history.read') && (
                  <button className={`${ROW} ${TONES.primary}`} onClick={() => go('/merchant')}>
                    <Store className="w-4 h-4" />
                    商家后台
                  </button>
                )}
                {user?.role === 'admin' && (
                  <button className={`${ROW} ${TONES.primary}`} onClick={() => go('/admin')}>
                    <ShieldCheck className="w-4 h-4" />
                    管理后台
                  </button>
                )}
              </div>
            </>
          )}
        </NavDrawerContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
