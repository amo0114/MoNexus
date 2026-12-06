import * as DialogPrimitive from '@radix-ui/react-dialog'
import { forwardRef, useState, useEffect, useCallback, useLayoutEffect, useRef } from 'react'
import {
  LayoutDashboard,
  ShoppingCart,
  Wallet,
  Activity,
  Store,
  DollarSign,
  Package,
  Cable,
  ShoppingBag,
  Tags,
  UsersRound,
  ShieldAlert,
  ClipboardList,
  FolderLock,
  HardDrive,
  Megaphone,
  MessageSquareWarning,
  Settings,
  DatabaseBackup,
  FileSpreadsheet,
  ScanSearch,
  Headset,
  ChevronDown,
  ChevronsUpDown,
  X,
} from 'lucide-react'
import { assignRef, DialogFeedbackContent, DialogOverlay, DialogPortal } from '../ui/Dialog'
import CountBadge from '../ui/CountBadge'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import { useAppStore } from '../../stores/appStore'
import {
  useSheetEntranceInterrupt,
  useSheetSwipeDismiss,
} from '../../hooks/useSheetSwipeDismiss'

export type AdminTab =
  | 'dashboard'
  | 'users'
  | 'products'
  | 'orders'
  | 'logs'
  | 'audit'
  | 'files'
  | 'merchants'
  | 'settlements'
  | 'announcements'
  | 'config'
  | 'backup'
  | 'faka'
  | 'abuse'
  | 'storage'
  | 'merchandising'
  | 'catalogGovernance'
  | 'reviews'
  | 'recharge'
  | 'walletIntegrity'
  | 'exports'
  | 'support'

export interface AdminNavItem {
  id: AdminTab
  label: string
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
  /** governance-v1 entry: shown only when the host confirms the capability. */
  gated?: boolean
}

export interface AdminNavGroup {
  id: string
  title: string
  items: AdminNavItem[]
}

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    id: 'overview',
    title: '业务概览',
    items: [
      { id: 'dashboard', label: '数据仪表盘', icon: LayoutDashboard },
      { id: 'orders', label: '订单记录', icon: ShoppingCart },
      { id: 'support', label: '客服工单', icon: Headset },
      { id: 'recharge', label: '充值支付', icon: Wallet },
      { id: 'logs', label: '积分流水', icon: Activity },
      { id: 'walletIntegrity', label: '资金巡检', icon: ScanSearch, gated: true },
    ],
  },
  {
    id: 'merchant_settlement',
    title: '商家与结算',
    items: [
      { id: 'merchants', label: '商家管理', icon: Store },
      { id: 'settlements', label: '结算管理', icon: DollarSign },
    ],
  },
  {
    id: 'product_delivery',
    title: '商品与交付',
    items: [
      { id: 'products', label: '商品与库存', icon: Package },
      { id: 'faka', label: '自动开通任务', icon: Cable },
      { id: 'merchandising', label: '营销与陈列', icon: ShoppingBag },
      { id: 'catalogGovernance', label: '目录治理', icon: Tags },
      { id: 'reviews', label: '评价治理', icon: MessageSquareWarning },
    ],
  },
  {
    id: 'user_risk',
    title: '用户与风控',
    items: [
      { id: 'users', label: '用户管理', icon: UsersRound },
      { id: 'abuse', label: '注册与激励风控', icon: ShieldAlert },
      { id: 'audit', label: '操作审计', icon: ClipboardList },
    ],
  },
  {
    id: 'system_ops',
    title: '系统与运维',
    items: [
      { id: 'files', label: '文件治理', icon: FolderLock },
      { id: 'storage', label: '对象存储', icon: HardDrive },
      { id: 'announcements', label: '公告管理', icon: Megaphone },
      { id: 'config', label: '系统配置', icon: Settings },
      { id: 'backup', label: '数据备份与恢复', icon: DatabaseBackup },
      { id: 'exports', label: '导出任务', icon: FileSpreadsheet, gated: true },
    ],
  },
]

export function findGroupForTab(tab: AdminTab): AdminNavGroup | undefined {
  return ADMIN_NAV_GROUPS.find((g) => g.items.some((item) => item.id === tab))
}

export function findItemForTab(tab: AdminTab): AdminNavItem | undefined {
  for (const group of ADMIN_NAV_GROUPS) {
    const item = group.items.find((i) => i.id === tab)
    if (item) return item
  }
  return undefined
}

interface AdminNavProps {
  activeTab: AdminTab
  onTabChange: (tab: AdminTab) => void
  /** Decides every entry; without it only non-gated (legacy) entries show. */
  isTabAvailable?: (tab: AdminTab) => boolean
  /** Pending-work counts shown beside an entry. */
  badges?: Partial<Record<AdminTab, number>>
}

interface AdminNavDrawerSurfaceProps {
  open: boolean
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
  groups: AdminNavGroup[]
  activeTab: AdminTab
  onTabChange: (tab: AdminTab) => void
  badges?: Partial<Record<AdminTab, number>>
}

const AdminNavDrawerSurface = forwardRef<HTMLDivElement, AdminNavDrawerSurfaceProps>(
  (
    { open, onClose, onCloseAutoFocus, groups, activeTab, onTabChange, badges, ...rest },
    forwardedRef,
  ) => {

    const isMobile = useIsMobileViewport()
    const contentRef = useRef<HTMLDivElement | null>(null)
    const entranceInterrupt = useSheetEntranceInterrupt(contentRef)
    if (!open && isMobile) {
      entranceInterrupt.sampleBeforeDismiss()
    }
    const prevOpenRef = useRef(open)
    const visualViewport = useMobileVisualViewport(true)
    const swipe = useSheetSwipeDismiss({
      onDismiss: onClose,
      surfaceRef: contentRef,
      open,
      disabled: !isMobile,
    })

    const [exitMode, setExitMode] = useState<'sheet' | 'drawer'>(() => (isMobile ? 'sheet' : 'drawer'))
    const exitModeRef = useRef(exitMode)
    exitModeRef.current = exitMode

    useLayoutEffect(() => {
      const wasOpen = prevOpenRef.current
      prevOpenRef.current = open

      if (open) {
        entranceInterrupt.resetInterruptOffset()
        if (isMobile) entranceInterrupt.startTracking()
        setExitMode(isMobile ? 'sheet' : 'drawer')
      } else if (wasOpen && exitModeRef.current === 'sheet') {
        entranceInterrupt.commitInterruptOffset()
      }
    }, [isMobile, open, entranceInterrupt])

    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node
        assignRef(forwardedRef, node)
      },
      [forwardedRef],
    )

    const mobileKeyboardStyle: React.CSSProperties | undefined =
      isMobile && visualViewport.keyboardOpen && visualViewport.maxHeightPx != null
        ? {
            maxHeight: `${visualViewport.maxHeightPx}px`,
            bottom: `${visualViewport.bottomOffsetPx}px`,
          }
        : undefined
    const drawerStyle: React.CSSProperties | undefined =
      mobileKeyboardStyle || swipe.surfaceStyle
        ? {
            ...mobileKeyboardStyle,
            ...swipe.surfaceStyle,
          }
        : undefined

    return (
      <DialogFeedbackContent
        ref={setRefs}
        aria-modal="true"
        aria-label="管理后台导航"
        data-testid="admin-mobile-nav-drawer"
        data-sheet-surface="true"
        data-exit-mode={exitMode}
        style={drawerStyle}
        onEscapeKeyDown={() => {
          if (exitModeRef.current === 'sheet') entranceInterrupt.sampleBeforeDismiss()
        }}
        onPointerDownOutside={() => {
          if (exitModeRef.current === 'sheet') entranceInterrupt.sampleBeforeDismiss()
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onAnimationStart={entranceInterrupt.handleAnimationStart}
        onAnimationEnd={entranceInterrupt.handleAnimationEnd}
        className="max-md:sheet-enter md:data-[state=open]:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards] fixed inset-x-0 bottom-0 max-h-[92dvh] z-50 flex flex-col bg-[var(--color-background)] border-t border-[var(--color-border)] rounded-t-2xl shadow-2xl focus-visible:outline-none overflow-hidden pb-[calc(1rem+var(--safe-bottom))]"
        {...rest}
      >
        <div
          aria-hidden="true"
          data-testid="sheet-grab-handle"
          {...swipe.handleProps}
          className="md:hidden flex items-center justify-center pt-2.5 pb-1 touch-none select-none shrink-0 cursor-grab active:cursor-grabbing"
        >
          <span className="h-1 w-10 rounded-full bg-[var(--color-border)]" />
        </div>
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-5 max-md:pt-2 md:pt-4 pb-4 border-b border-[var(--color-border)] shrink-0">
          <div>
            <DialogPrimitive.Title className="font-heading text-base font-bold text-[var(--color-text)]">
              管理后台导航
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="text-xs text-[var(--color-text-muted)] mt-0.5">
              选择要前往的管理面板
            </DialogPrimitive.Description>
          </div>
          <DialogPrimitive.Close asChild>
            <button
              type="button"
              aria-label="关闭导航"
              data-testid="admin-mobile-nav-close"
              onClick={() => {
                if (exitModeRef.current === 'sheet') entranceInterrupt.sampleBeforeDismiss()
              }}
              className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-border)_50%,transparent)] transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </DialogPrimitive.Close>
        </div>

        {/* Drawer Navigation List */}
        <nav aria-label="移动端管理导航" className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-5">
          {groups.map((group) => (
            <div key={group.id} className="space-y-2">
              <div className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider px-1">
                {group.title}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {group.items.map((item) => {
                  const isActive = activeTab === item.id
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`admin-mobile-nav-item-${item.id}`}
                      onClick={() => {
                        onTabChange(item.id)
                        onClose()
                      }}
                      className={`flex items-center gap-2 px-3 py-2.5 min-h-[44px] rounded-xl text-xs font-medium transition-colors cursor-pointer text-left ${
                        isActive
                          ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] font-bold shadow-sm'
                          : 'bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                      {badges?.[item.id] ? (
                        <CountBadge count={badges[item.id]!} className="ml-auto shrink-0" testId={`admin-nav-badge-${item.id}`} />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>
      </DialogFeedbackContent>
    )
  },
)
AdminNavDrawerSurface.displayName = 'AdminNavDrawerSurface'

function isElementVisibleInDom(el: HTMLElement | null): el is HTMLElement {
  if (!el?.isConnected) return false
  if ('disabled' in el && (el as HTMLButtonElement).disabled) return false
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  let node: HTMLElement | null = el
  while (node && node !== document.body) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    node = node.parentElement
  }
  return true
}

function isElementInViewport(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect()
  // In jsdom (no layout engine), unmocked rects are 0x0; enforce viewport bounds
  // whenever real layout dimensions exist.
  if (rect.width === 0 && rect.height === 0) return true
  return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
}

function revealInDesktopNavScroller(el: HTMLElement) {
  const scroller = el.closest<HTMLElement>('nav[aria-label="管理后台导航"]')
  if (!scroller) return
  const elRect = el.getBoundingClientRect()
  const scrollerRect = scroller.getBoundingClientRect()
  if (elRect.height === 0 || scrollerRect.height === 0) return
  if (elRect.top < scrollerRect.top) {
    scroller.scrollTop -= scrollerRect.top - elRect.top + 8
  } else if (elRect.bottom > scrollerRect.bottom) {
    scroller.scrollTop += elRect.bottom - scrollerRect.bottom + 8
  }
}

export default function AdminNav({ activeTab, onTabChange, isTabAvailable, badges }: AdminNavProps) {
  const groups = ADMIN_NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((item) => (isTabAvailable ? isTabAvailable(item.id) : !item.gated)) }))
    .filter((g) => g.items.length > 0)
  // Multi-expand disclosure state for desktop: all groups expanded by default
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(ADMIN_NAV_GROUPS.map((g) => g.id)),
  )
  const mobileOpen = useAppStore((s) => s.adminNavDrawerOpen)
  const setAdminNavAvailable = useAppStore((s) => s.setAdminNavAvailable)
  const setAdminNavDrawerOpen = useAppStore((s) => s.setAdminNavDrawerOpen)
  const setAdminNavHasPending = useAppStore((s) => s.setAdminNavHasPending)
  const modalDepth = useAppStore((s) => s.modalDepth)

  const inlineTriggerRef = useRef<HTMLButtonElement>(null)
  const activeTabRef = useRef(activeTab)
  activeTabRef.current = activeTab
  const tabSwitchedDuringOpenRef = useRef(false)
  const pendingFocusRestoreRef = useRef<'island' | 'inline' | 'desktop' | null>(null)
  const inertObserverRef = useRef<MutationObserver | null>(null)
  const [focusRestoreTick, setFocusRestoreTick] = useState(0)

  const hasPending = groups.some((group) =>
    group.items.some((item) => (badges?.[item.id] ?? 0) > 0),
  )

  useLayoutEffect(() => {
    setAdminNavAvailable(true)
    return () => {
      inertObserverRef.current?.disconnect()
      inertObserverRef.current = null
      setAdminNavAvailable(false)
    }
  }, [setAdminNavAvailable])

  useEffect(() => {
    setAdminNavHasPending(hasPending)
  }, [hasPending, setAdminNavHasPending])

  useEffect(() => {
    if (mobileOpen) {
      tabSwitchedDuringOpenRef.current = false
      pendingFocusRestoreRef.current = null
      inertObserverRef.current?.disconnect()
      inertObserverRef.current = null
    }
  }, [mobileOpen])

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setAdminNavDrawerOpen(true, 'inline')
    } else {
      setAdminNavDrawerOpen(false)
    }
  }, [setAdminNavDrawerOpen])

  const closeMobileNav = useCallback(() => {
    setAdminNavDrawerOpen(false)
  }, [setAdminNavDrawerOpen])

  const handleDrawerTabSelect = useCallback((tab: AdminTab) => {
    const switched = tab !== activeTab
    if (switched) {
      tabSwitchedDuringOpenRef.current = true
    }
    onTabChange(tab)
    if (switched && typeof window !== 'undefined' && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [activeTab, onTabChange])

  const handleCloseAutoFocus = useCallback((event: Event) => {
    const source = useAppStore.getState().adminNavDrawerSource
    if (source === 'island') {
      event.preventDefault()
      pendingFocusRestoreRef.current = tabSwitchedDuringOpenRef.current ? 'inline' : 'island'
      setFocusRestoreTick((tick) => tick + 1)
      return
    }
    // Opened from the inline bar, then resized to >=xl where the inline bar is display:none.
    if (!isElementVisibleInDom(inlineTriggerRef.current)) {
      event.preventDefault()
      pendingFocusRestoreRef.current = 'desktop'
      setFocusRestoreTick((tick) => tick + 1)
    }
  }, [])

  useEffect(() => {
    const targetKind = pendingFocusRestoreRef.current
    if (!targetKind || mobileOpen || modalDepth > 0) return

    let cancelled = false
    const frame = window.requestAnimationFrame(() => {
      if (cancelled || pendingFocusRestoreRef.current !== targetKind) return
      const { adminNavDrawerOpen, modalDepth: liveModalDepth } = useAppStore.getState()
      if (adminNavDrawerOpen || liveModalDepth > 0) return

      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement) {
        pendingFocusRestoreRef.current = null
        return
      }

      const islandTrigger = document.querySelector<HTMLButtonElement>('[data-testid="admin-island-nav-trigger"]')
      const inlineTrigger = inlineTriggerRef.current
      const desktopActiveItem = document.querySelector<HTMLButtonElement>(`[data-testid="admin-nav-item-${activeTabRef.current}"]`)
      const navbarShell = document.querySelector<HTMLElement>('[data-testid="navbar-shell"]')

      const tryFocus = (candidate: HTMLElement | null, requireInViewport = false) => {
        if (!isElementVisibleInDom(candidate)) return false
        if (requireInViewport && !isElementInViewport(candidate)) return false
        if (candidate === desktopActiveItem) {
          revealInDesktopNavScroller(candidate)
        }
        candidate.focus({ preventScroll: true })
        return document.activeElement === candidate
      }

      if (targetKind === 'island') {
        if (tryFocus(islandTrigger, true)) {
          pendingFocusRestoreRef.current = null
          return
        }

        const inertAncestor = islandTrigger?.isConnected
          ? islandTrigger.closest<HTMLElement>('[inert], [aria-hidden="true"]')
          : null
        if (inertAncestor && !islandTrigger?.disabled) {
          const parkedOnShell = tryFocus(navbarShell, true)
          if (parkedOnShell || (inlineTrigger && !isElementInViewport(inlineTrigger))) {
            inertObserverRef.current?.disconnect()
            const observer = new MutationObserver(() => {
              const stillBlocked = inertAncestor.hasAttribute('inert')
                || inertAncestor.getAttribute('aria-hidden') === 'true'
              if (stillBlocked) return
              observer.disconnect()
              if (inertObserverRef.current === observer) inertObserverRef.current = null
              if (useAppStore.getState().adminNavDrawerOpen || useAppStore.getState().modalDepth > 0) return
              const current = document.activeElement
              const focusStillOwned = !current
                || current === document.body
                || current === document.documentElement
                || current === navbarShell
              if (!focusStillOwned) return
              const liveIsland = document.querySelector<HTMLButtonElement>('[data-testid="admin-island-nav-trigger"]')
              const liveDesktop = document.querySelector<HTMLButtonElement>(`[data-testid="admin-nav-item-${activeTabRef.current}"]`)
              if (!tryFocus(liveIsland, true)) {
                if (!tryFocus(inlineTriggerRef.current, true)) {
                  if (liveDesktop && isElementVisibleInDom(liveDesktop)) {
                    revealInDesktopNavScroller(liveDesktop)
                    liveDesktop.focus({ preventScroll: true })
                  }
                }
              }
            })
            observer.observe(inertAncestor, {
              attributes: true,
              attributeFilter: ['inert', 'aria-hidden'],
            })
            inertObserverRef.current = observer
            pendingFocusRestoreRef.current = null
            return
          }
        }

        if (
          tryFocus(inlineTrigger, true)
          || tryFocus(desktopActiveItem)
          || tryFocus(navbarShell, true)
        ) {
          pendingFocusRestoreRef.current = null
          return
        }
        pendingFocusRestoreRef.current = null
        return
      }

      const candidates: Array<[HTMLElement | null, boolean]> = targetKind === 'desktop'
        ? [[desktopActiveItem, false], [inlineTrigger, true], [navbarShell, true]]
        : [[inlineTrigger, true], [desktopActiveItem, false], [islandTrigger, true], [navbarShell, true]]

      for (const [candidate, requireInViewport] of candidates) {
        if (tryFocus(candidate, requireInViewport)) {
          pendingFocusRestoreRef.current = null
          return
        }
      }
      pendingFocusRestoreRef.current = null
    })

    return () => {
      cancelled = true
      window.cancelAnimationFrame(frame)
    }
  }, [modalDepth, mobileOpen, focusRestoreTick])

  const currentGroup = findGroupForTab(activeTab)
  const currentItem = findItemForTab(activeTab)
  const CurrentIcon = currentItem?.icon

  // Ensure the active tab's group is expanded whenever activeTab changes
  useEffect(() => {
    if (currentGroup) {
      setExpandedGroups((prev) => {
        if (prev.has(currentGroup.id)) return prev
        const next = new Set(prev)
        next.add(currentGroup.id)
        return next
      })
    }
  }, [activeTab, currentGroup])

  const toggleGroup = (groupId: string) => {
    // The active tab's group must never be collapsed to keep current position visible
    if (groupId === currentGroup?.id) {
      return
    }
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) {
        next.delete(groupId)
      } else {
        next.add(groupId)
      }
      return next
    })
  }

  return (
    <>
      {/* Mobile In-Flow Card Trigger (<md) / Tablet Sticky Bar (md..xl) and Radix Drawer Sheet */}
      <DialogPrimitive.Root open={mobileOpen} onOpenChange={handleOpenChange}>
        <div className="xl:hidden md:sticky md:top-[var(--navbar-current-h)] md:z-20 md:-mx-4 md:px-4 md:py-2 md:bg-[var(--color-background)] md:border-b md:border-[var(--color-border)]">
          <DialogPrimitive.Trigger asChild>
            <button
              ref={inlineTriggerRef}
              type="button"
              aria-label={hasPending ? '管理后台导航菜单（有待处理事项）' : '管理后台导航菜单'}
              data-testid="admin-mobile-nav-trigger"
              className="w-full flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2 min-h-[44px] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] text-xs font-medium shadow-xs hover:border-[var(--color-primary-tint-strong)] active:scale-[0.99] transition cursor-pointer text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary-hover)]"
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1 basis-[150px]">
                {CurrentIcon && <CurrentIcon className="w-4 h-4 text-[var(--color-primary-hover)] shrink-0" aria-hidden="true" />}
                <span className="min-w-0 flex flex-wrap items-baseline gap-x-1 gap-y-0.5 leading-snug">
                  <span className="text-xs text-[var(--color-text-muted)] max-w-full truncate">{currentGroup?.title}</span>
                  <span className="text-xs text-[var(--color-text-muted)] opacity-60 shrink-0" aria-hidden="true">/</span>
                  <span className="text-[13px] font-medium text-[var(--color-text)] break-words">{currentItem?.label}</span>
                </span>
              </div>
              <div className="flex items-center gap-1 text-xs text-[var(--color-primary-hover)] font-semibold shrink-0 ml-auto">
                {hasPending && (
                  <>
                    <span
                      aria-hidden="true"
                      data-testid="admin-mobile-nav-pending-dot"
                      className="h-2 w-2 rounded-full bg-[var(--color-danger)] shrink-0"
                    />
                    <span className="sr-only">有待处理事项</span>
                  </>
                )}
                <span className="hidden min-[360px]:inline">切换面板</span>
                <span className="min-[360px]:hidden">切换</span>
                <ChevronsUpDown className="w-4 h-4 shrink-0" aria-hidden="true" />
              </div>
            </button>
          </DialogPrimitive.Trigger>
        </div>

        <DialogPortal>
          <DialogOverlay
            data-testid="admin-mobile-nav-backdrop"
          />
          <AdminNavDrawerSurface
            open={mobileOpen}
            onClose={closeMobileNav}
            onCloseAutoFocus={handleCloseAutoFocus}
            groups={groups}
            activeTab={activeTab}
            onTabChange={handleDrawerTabSelect}
            badges={badges}
          />
        </DialogPortal>
      </DialogPrimitive.Root>

      {/* Desktop Vertical Disclosure Navigation (≥xl: 1280px) */}
      <nav
        aria-label="管理后台导航"
        className="hidden xl:block w-56 flex-shrink-0 space-y-3 xl:sticky xl:top-[calc(var(--navbar-current-h)+1rem)] xl:self-start xl:max-h-[calc(100dvh-var(--navbar-current-h)-2rem)] xl:overflow-y-auto hide-scrollbar"
      >
        {groups.map((group) => {
          const isExpanded = expandedGroups.has(group.id)
          return (
            <div key={group.id} className="space-y-1">
              <button
                type="button"
                id={`admin-nav-heading-${group.id}`}
                aria-expanded={isExpanded}
                aria-controls={`admin-nav-group-${group.id}`}
                data-testid={`admin-nav-group-trigger-${group.id}`}
                onClick={() => toggleGroup(group.id)}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text)] rounded-lg hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] transition-colors cursor-pointer"
              >
                <span>{group.title}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-200 ${
                    isExpanded ? '' : '-rotate-90'
                  }`}
                  aria-hidden="true"
                />
              </button>

              <div
                id={`admin-nav-group-${group.id}`}
                role="region"
                aria-labelledby={`admin-nav-heading-${group.id}`}
                hidden={!isExpanded}
                className={isExpanded ? 'space-y-0.5' : 'hidden'}
              >
                {group.items.map((item) => {
                  const isActive = activeTab === item.id
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`admin-nav-item-${item.id}`}
                      onClick={() => onTabChange(item.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer text-sm ${
                        isActive
                          ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-sm font-semibold'
                          : 'text-[var(--color-text-muted)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                      {badges?.[item.id] ? <CountBadge count={badges[item.id]!} className="ml-auto shrink-0" testId={`admin-nav-badge-${item.id}`} /> : null}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </nav>
    </>
  )
}
