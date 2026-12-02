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
  Menu,
  X,
} from 'lucide-react'
import { assignRef, DialogOverlay, useDialogPortalPresence } from '../ui/Dialog'
import CountBadge from '../ui/CountBadge'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import {
  captureSheetEntranceInterruptOffset,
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
  groups: AdminNavGroup[]
  activeTab: AdminTab
  onTabChange: (tab: AdminTab) => void
  badges?: Partial<Record<AdminTab, number>>
  contentZIndex: number
  onPresenceMount: () => () => void
}

const AdminNavDrawerSurface = forwardRef<HTMLDivElement, AdminNavDrawerSurfaceProps>(
  (
    { open, onClose, groups, activeTab, onTabChange, badges, contentZIndex, onPresenceMount, ...rest },
    forwardedRef,
  ) => {
    useLayoutEffect(() => onPresenceMount(), [onPresenceMount])

    const isMobile = useIsMobileViewport()
    const contentRef = useRef<HTMLDivElement | null>(null)
    const slideUpStartedAtRef = useRef<number | null>(
      isMobile && typeof performance !== 'undefined' ? performance.now() : null,
    )
    const prevOpenRef = useRef(open)
    const prevIsMobileRef = useRef(isMobile)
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
      const wasMobile = prevIsMobileRef.current
      prevOpenRef.current = open
      prevIsMobileRef.current = isMobile

      if (open) {
        if ((!wasOpen && isMobile) || (!wasMobile && isMobile)) {
          slideUpStartedAtRef.current = typeof performance !== 'undefined' ? performance.now() : null
        } else if (!isMobile) {
          slideUpStartedAtRef.current = null
        }
        contentRef.current?.style.removeProperty('--sheet-drag-y')
        setExitMode(isMobile ? 'sheet' : 'drawer')
      } else if (wasOpen && exitModeRef.current === 'sheet') {
        captureSheetEntranceInterruptOffset(contentRef.current, slideUpStartedAtRef.current)
        slideUpStartedAtRef.current = null
      }
    }, [isMobile, open])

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
      contentZIndex > 50 || mobileKeyboardStyle || swipe.surfaceStyle
        ? {
            ...(contentZIndex > 50 ? { zIndex: contentZIndex } : undefined),
            ...mobileKeyboardStyle,
            ...swipe.surfaceStyle,
          }
        : undefined

    return (
      <DialogPrimitive.Content
        ref={setRefs}
        aria-modal="true"
        aria-label="管理后台导航"
        data-testid="admin-mobile-nav-drawer"
        data-sheet-surface="true"
        data-exit-mode={exitMode}
        style={drawerStyle}
        onAnimationStart={(e) => {
          if (e.target === e.currentTarget && e.animationName === 'slideUp' && typeof performance !== 'undefined') {
            slideUpStartedAtRef.current = performance.now()
          }
        }}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && e.animationName === 'slideUp') {
            slideUpStartedAtRef.current = null
          }
        }}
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
      </DialogPrimitive.Content>
    )
  },
)
AdminNavDrawerSurface.displayName = 'AdminNavDrawerSurface'

export default function AdminNav({ activeTab, onTabChange, isTabAvailable, badges }: AdminNavProps) {
  const groups = ADMIN_NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((item) => (isTabAvailable ? isTabAvailable(item.id) : !item.gated)) }))
    .filter((g) => g.items.length > 0)
  // Multi-expand disclosure state for desktop: all groups expanded by default
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(ADMIN_NAV_GROUPS.map((g) => g.id)),
  )
  const [mobileOpen, setMobileOpen] = useState(false)
  const { overlayZIndex, contentZIndex, register } = useDialogPortalPresence(50)
  const closeMobileNav = useCallback(() => setMobileOpen(false), [])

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
      {/* Mobile Sticky Trigger Bar and Radix Drawer Sheet (<md) */}
      <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <div className="xl:hidden sticky top-[calc(var(--navbar-h)+var(--safe-top))] z-20 -mx-4 px-4 py-2 bg-[color-mix(in_srgb,var(--color-background)_95%,transparent)] backdrop-blur-md border-b border-[var(--color-border)] mb-4">
          <DialogPrimitive.Trigger asChild>
            <button
              type="button"
              aria-label="管理后台导航菜单"
              data-testid="admin-mobile-nav-trigger"
              className="w-full flex items-center justify-between px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] text-sm font-medium shadow-xs active:scale-[0.99] transition cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                {CurrentIcon && <CurrentIcon className="w-4 h-4 text-[var(--color-primary)] shrink-0" aria-hidden="true" />}
                <span className="text-xs text-[var(--color-text-muted)] truncate">{currentGroup?.title}</span>
                <span className="text-xs text-[var(--color-text-muted)]">/</span>
                <span className="text-sm font-semibold text-[var(--color-text)] truncate">{currentItem?.label}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[var(--color-primary)] font-semibold shrink-0 pl-2">
                <span>切换</span>
                <Menu className="w-4 h-4" aria-hidden="true" />
              </div>
            </button>
          </DialogPrimitive.Trigger>
        </div>

        <DialogPrimitive.Portal>
          <DialogOverlay
            data-testid="admin-mobile-nav-backdrop"
            onPresenceMount={register}
            style={overlayZIndex > 45 ? { zIndex: overlayZIndex } : undefined}
          />
          <AdminNavDrawerSurface
            open={mobileOpen}
            onClose={closeMobileNav}
            groups={groups}
            activeTab={activeTab}
            onTabChange={onTabChange}
            badges={badges}
            contentZIndex={contentZIndex}
            onPresenceMount={register}
          />
        </DialogPrimitive.Portal>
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
