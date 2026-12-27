import * as DialogPrimitive from '@radix-ui/react-dialog'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronsUpDown, X } from 'lucide-react'
import { assignRef, DialogFeedbackContent, DialogOverlay, DialogPortal } from '../ui/Dialog'
import CountBadge from '../ui/CountBadge'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import { allocatePanelNavOwnerId, type PanelNavScope, useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import {
  useSheetEntranceInterrupt,
  useSheetSwipeDismiss,
} from '../../hooks/useSheetSwipeDismiss'

export interface PanelNavItem<T extends string = string> {
  id: T
  label: string
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
  /** Optional capability/feature gate flag; hidden by default unless isItemAvailable returns true. */
  gated?: boolean
}

export interface PanelNavGroup<T extends string = string> {
  id: string
  title: string
  items: PanelNavItem<T>[]
}

export type PanelDesktopBreakpoint = 'lg' | 'xl'
export type PanelNavPresentation = 'sidebar' | 'drawer'

export interface PanelNavProps<T extends string = string> {
  groups: readonly PanelNavGroup<T>[]
  activeItem: T | null
  onSelect: (id: T) => void
  /** Decides visibility of each item; defaults to hiding items with gated=true. */
  isItemAvailable?: (id: T) => boolean
  /** Optional pending-work counts shown beside an entry and mirrored to mobile/island dots. */
  badges?: Partial<Record<T, number>>
  /**
   * Optional root breadcrumb prefix shown on the mobile/tablet trigger (e.g. "商家中心").
   * When omitted, shows "<当前分组> / <当前项>" (e.g. "业务概览 / 数据仪表盘").
   */
  breadcrumbRoot?: string
  /** Fallback label shown when activeItem is null or not found in groups. */
  fallbackLabel?: string
  /** Prefix for all data-testid and ARIA id attributes (e.g. "admin" or "merchant"). */
  testIdPrefix: string
  /** Viewport breakpoint where the inline trigger hides and the desktop vertical rail appears. */
  desktopBreakpoint?: PanelDesktopBreakpoint
  /** Presentation mode: default 'sidebar' renders a desktop rail; 'drawer' keeps a compact drawer trigger across all viewports. */
  navPresentation?: PanelNavPresentation
  /** Whether desktop sidebar groups can be collapsed/expanded. Default true. */
  collapsibleGroups?: boolean
  /** Static Tailwind width classes for the desktop sidebar rail. Default "w-56". */
  sidebarWidthClassName?: string
  /** Surface treatment for the desktop sidebar rail. */
  sidebarSurface?: 'plain' | 'card'
  /** Accessible labels & drawer copy. */
  navAriaLabel: string
  drawerTitle: string
  drawerDescription: string
  drawerNavAriaLabel: string
  mobileTriggerAriaLabel: string
  /** Optional Dynamic Island bridge scope ("admin" | "merchant"). */
  islandScope?: PanelNavScope
  /** Accessible label for the Dynamic Island quick-switcher button. */
  islandTriggerLabel?: string
  /** Optional predicate identifying items that navigate to another route (remounting a new PanelNav). */
  willNavigateAway?: (id: T) => boolean
}

const MOBILE_WRAPPER_CLASS: Record<PanelDesktopBreakpoint, string> = {
  lg: 'lg:hidden md:sticky md:top-[var(--navbar-current-h)] md:z-20 md:-mx-6 md:px-6 md:py-2 md:bg-[var(--color-background)] md:border-b md:border-[var(--color-border)]',
  xl: 'xl:hidden md:sticky md:top-[var(--navbar-current-h)] md:z-20 md:-mx-4 md:px-4 md:py-2 md:bg-[var(--color-background)] md:border-b md:border-[var(--color-border)]',
}

const DESKTOP_NAV_CLASS: Record<PanelDesktopBreakpoint, string> = {
  lg: 'hidden lg:block flex-shrink-0 lg:sticky lg:top-[calc(var(--navbar-current-h)+1rem)] lg:self-start lg:max-h-[calc(100dvh-var(--navbar-current-h)-2rem)] lg:overflow-y-auto hide-scrollbar',
  xl: 'hidden xl:block flex-shrink-0 xl:sticky xl:top-[calc(var(--navbar-current-h)+1rem)] xl:self-start xl:max-h-[calc(100dvh-var(--navbar-current-h)-2rem)] xl:overflow-y-auto hide-scrollbar',
}

interface PanelNavDrawerSurfaceProps {
  open: boolean
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
  groups: readonly PanelNavGroup<string>[]
  activeItem: string | null
  onSelect: (id: string) => void
  badges?: Partial<Record<string, number>>
  testIdPrefix: string
  drawerTitle: string
  drawerDescription: string
  drawerNavAriaLabel: string
  navPresentation?: PanelNavPresentation
}

const PanelNavDrawerSurface = forwardRef<HTMLDivElement, PanelNavDrawerSurfaceProps>(
  (
    {
      open,
      onClose,
      onCloseAutoFocus,
      groups,
      activeItem,
      onSelect,
      badges,
      testIdPrefix,
      drawerTitle,
      drawerDescription,
      drawerNavAriaLabel,
      navPresentation = 'sidebar',
      ...rest
    },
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
        aria-label={drawerTitle}
        data-testid={`${testIdPrefix}-mobile-nav-drawer`}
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
        className={
          navPresentation === 'drawer'
            ? 'max-md:sheet-enter md:data-[state=open]:[animation:slideInRight_0.25s_cubic-bezier(0.16,1,0.3,1)_forwards] fixed max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[92dvh] max-md:rounded-t-2xl max-md:border-t md:inset-y-0 md:left-0 md:w-80 md:max-w-[88vw] md:max-h-[100dvh] md:border-r md:rounded-none z-50 flex flex-col bg-[var(--color-background)] border-[var(--color-border)] shadow-2xl focus-visible:outline-none overflow-hidden pb-[calc(1rem+var(--safe-bottom))]'
            : 'max-md:sheet-enter md:data-[state=open]:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards] fixed inset-x-0 bottom-0 max-h-[92dvh] z-50 flex flex-col bg-[var(--color-background)] border-t border-[var(--color-border)] rounded-t-2xl shadow-2xl focus-visible:outline-none overflow-hidden pb-[calc(1rem+var(--safe-bottom))]'
        }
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
              {drawerTitle}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="text-xs text-[var(--color-chat-muted)] mt-0.5">
              {drawerDescription}
            </DialogPrimitive.Description>
          </div>
          <DialogPrimitive.Close asChild>
            <button
              type="button"
              aria-label="关闭导航"
              data-testid={`${testIdPrefix}-mobile-nav-close`}
              onClick={() => {
                if (exitModeRef.current === 'sheet') entranceInterrupt.sampleBeforeDismiss()
              }}
              className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[var(--color-chat-muted)] hover:text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-border)_50%,transparent)] transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </DialogPrimitive.Close>
        </div>

        {/* Drawer Navigation List */}
        <nav aria-label={drawerNavAriaLabel} className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-5">
          {groups.map((group) => (
            <div key={group.id} className="space-y-2">
              <div className="text-xs font-bold text-[var(--color-chat-muted)] uppercase tracking-wider px-1">
                {group.title}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {group.items.map((item) => {
                  const isActive = activeItem === item.id
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`${testIdPrefix}-mobile-nav-item-${item.id}`}
                      onClick={() => {
                        onSelect(item.id)
                        onClose()
                      }}
                      className={`flex items-center gap-2 px-3 py-2.5 min-h-[44px] rounded-xl text-xs font-medium transition-colors cursor-pointer text-left ${
                        isActive
                          ? 'bg-[var(--color-chat-mine-bg)] text-[var(--color-chat-mine-text)] font-bold shadow-sm'
                          : 'bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                      {badges?.[item.id] ? (
                        <CountBadge
                          count={badges[item.id]!}
                          className="ml-auto shrink-0"
                          testId={`${testIdPrefix}-nav-badge-${item.id}`}
                        />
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
PanelNavDrawerSurface.displayName = 'PanelNavDrawerSurface'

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

function revealInDesktopNavScroller(el: HTMLElement, scroller: HTMLElement | null) {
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

export default function PanelNav<T extends string = string>({
  groups: rawGroups,
  activeItem,
  onSelect,
  isItemAvailable,
  badges,
  breadcrumbRoot,
  fallbackLabel = '选择面板',
  testIdPrefix,
  desktopBreakpoint = 'lg',
  navPresentation = 'sidebar',
  collapsibleGroups = true,
  sidebarWidthClassName = 'w-56',
  sidebarSurface = 'plain',
  navAriaLabel,
  drawerTitle,
  drawerDescription,
  drawerNavAriaLabel,
  mobileTriggerAriaLabel,
  islandScope,
  islandTriggerLabel,
  willNavigateAway,
}: PanelNavProps<T>) {
  const groups = useMemo(
    () =>
      rawGroups
        .map((g) => ({
          ...g,
          items: g.items.filter((item) => (isItemAvailable ? isItemAvailable(item.id) : !item.gated)),
        }))
        .filter((g) => g.items.length > 0),
    [rawGroups, isItemAvailable],
  )

  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const ownerIdRef = useRef<number | null>(null)
  if (islandScope && ownerIdRef.current === null) {
    ownerIdRef.current = allocatePanelNavOwnerId()
  }
  const ownerId = ownerIdRef.current

  const [localMobileOpen, setLocalMobileOpen] = useState(false)
  const storeMobileOpen = useAppStore((s) => Boolean(islandScope && ownerId !== null && s.panelNavOwnerId === ownerId && s.panelNavDrawerOpen))
  const mobileOpen = islandScope ? storeMobileOpen : localMobileOpen
  const registerPanelNav = useAppStore((s) => s.registerPanelNav)
  const unregisterPanelNav = useAppStore((s) => s.unregisterPanelNav)
  const setPanelNavDrawerOpen = useAppStore((s) => s.setPanelNavDrawerOpen)
  const setPanelNavHasPending = useAppStore((s) => s.setPanelNavHasPending)
  const requestPanelNavFocusRestore = useAppStore((s) => s.requestPanelNavFocusRestore)
  const clearPanelNavFocusRestore = useAppStore((s) => s.clearPanelNavFocusRestore)
  const modalDepth = useAppStore((s) => s.modalDepth)
  const authSessionKey = useAuthStore(getAuthSessionScopeKey)
  const authEpoch = useAuthStore((s) => s.authEpoch)

  const inlineTriggerRef = useRef<HTMLButtonElement>(null)
  const desktopNavRef = useRef<HTMLElement>(null)
  const mountedRef = useRef(false)
  const activeItemRef = useRef(activeItem)
  activeItemRef.current = activeItem
  const itemSwitchedDuringOpenRef = useRef(false)
  const pendingCrossRouteRef = useRef(false)
  const pendingFocusRestoreRef = useRef<'island' | 'inline' | 'desktop' | null>(null)
  const inertObserverRef = useRef<MutationObserver | null>(null)
  const [focusRestoreTick, setFocusRestoreTick] = useState(0)

  const hasPending = groups.some((group) =>
    group.items.some((item) => (badges?.[item.id] ?? 0) > 0),
  )

  const resolvedIslandLabel = islandTriggerLabel ?? drawerTitle

  useLayoutEffect(() => {
    mountedRef.current = true
    if (!islandScope || ownerId === null) {
      return () => {
        mountedRef.current = false
        inertObserverRef.current?.disconnect()
        inertObserverRef.current = null
      }
    }
    registerPanelNav(islandScope, ownerId, resolvedIslandLabel)
    if (useAppStore.getState().consumePanelNavPendingFocus(islandScope, ownerId)) {
      pendingFocusRestoreRef.current = 'inline'
      setFocusRestoreTick((tick) => tick + 1)
    }
    return () => {
      mountedRef.current = false
      inertObserverRef.current?.disconnect()
      inertObserverRef.current = null
      unregisterPanelNav(ownerId)
    }
  }, [islandScope, ownerId, resolvedIslandLabel, authSessionKey, authEpoch, registerPanelNav, unregisterPanelNav])

  useEffect(() => {
    if (!islandScope || ownerId === null) return
    setPanelNavHasPending(hasPending, ownerId)
  }, [islandScope, ownerId, hasPending, authSessionKey, authEpoch, setPanelNavHasPending])

  useEffect(() => {
    if (mobileOpen) {
      itemSwitchedDuringOpenRef.current = false
      pendingCrossRouteRef.current = false
      pendingFocusRestoreRef.current = null
      inertObserverRef.current?.disconnect()
      inertObserverRef.current = null
    }
  }, [mobileOpen])

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (!islandScope || ownerId === null) {
      setLocalMobileOpen(nextOpen)
      return
    }
    if (nextOpen) {
      setPanelNavDrawerOpen(true, 'inline', ownerId)
    } else {
      setPanelNavDrawerOpen(false, undefined, ownerId)
    }
  }, [islandScope, ownerId, setPanelNavDrawerOpen])

  const closeMobileNav = useCallback(() => {
    if (!islandScope || ownerId === null) {
      setLocalMobileOpen(false)
      return
    }
    setPanelNavDrawerOpen(false, undefined, ownerId)
  }, [islandScope, ownerId, setPanelNavDrawerOpen])

  const handleDrawerSelect = useCallback((id: string) => {
    const typedId = id as T
    const switched = typedId !== activeItem
    const crossesRoute = switched && (willNavigateAway ? willNavigateAway(typedId) : true)
    if (switched) {
      itemSwitchedDuringOpenRef.current = true
      pendingCrossRouteRef.current = crossesRoute
      if (islandScope && ownerId !== null && crossesRoute) {
        requestPanelNavFocusRestore(islandScope, ownerId)
      }
    }
    onSelect(typedId)
    if (switched && typeof window !== 'undefined' && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [activeItem, islandScope, ownerId, willNavigateAway, onSelect, requestPanelNavFocusRestore])

  const handleCloseAutoFocus = useCallback((event: Event) => {
    const stillOwnsActiveNav = mountedRef.current
      && (!islandScope || (ownerId !== null && useAppStore.getState().panelNavOwnerId === ownerId))
    if (!stillOwnsActiveNav) {
      // Old drawer is unmounting during a route transition (including lazy Suspense or
      // async auth confirmation): preserve the cross-route focus intent for the new shell.
      return
    }
    if (islandScope && ownerId !== null && !pendingCrossRouteRef.current) {
      clearPanelNavFocusRestore(ownerId)
    }
    if (islandScope && useAppStore.getState().panelNavDrawerSource === 'island') {
      event.preventDefault()
      pendingFocusRestoreRef.current = itemSwitchedDuringOpenRef.current ? 'inline' : 'island'
      setFocusRestoreTick((tick) => tick + 1)
      return
    }
    // Opened from the inline bar, then resized past desktop breakpoint where the inline bar is display:none.
    if (!isElementVisibleInDom(inlineTriggerRef.current)) {
      event.preventDefault()
      pendingFocusRestoreRef.current = 'desktop'
      setFocusRestoreTick((tick) => tick + 1)
    }
  }, [islandScope, ownerId, clearPanelNavFocusRestore])

  useEffect(() => {
    const targetKind = pendingFocusRestoreRef.current
    if (!targetKind || mobileOpen || modalDepth > 0) return

    let cancelled = false
    const frame = window.requestAnimationFrame(() => {
      if (cancelled || pendingFocusRestoreRef.current !== targetKind) return
      const { panelNavDrawerOpen, modalDepth: liveModalDepth } = useAppStore.getState()
      if ((islandScope && panelNavDrawerOpen) || liveModalDepth > 0) return

      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement) {
        pendingFocusRestoreRef.current = null
        return
      }

      const islandSelector = `[data-testid="${testIdPrefix}-island-nav-trigger"]`
      const desktopSelector = activeItemRef.current
        ? `[data-testid="${testIdPrefix}-nav-item-${activeItemRef.current}"]`
        : null
      const islandTrigger = islandScope ? document.querySelector<HTMLButtonElement>(islandSelector) : null
      const inlineTrigger = inlineTriggerRef.current
      const desktopActiveItem = desktopSelector ? document.querySelector<HTMLButtonElement>(desktopSelector) : null
      const navbarShell = document.querySelector<HTMLElement>('[data-testid="navbar-shell"]')

      const tryFocus = (candidate: HTMLElement | null, requireInViewport = false) => {
        if (!isElementVisibleInDom(candidate)) return false
        if (requireInViewport && !isElementInViewport(candidate)) return false
        if (candidate === desktopActiveItem) {
          revealInDesktopNavScroller(candidate, desktopNavRef.current)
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
              const liveState = useAppStore.getState()
              if (liveState.panelNavDrawerOpen || liveState.modalDepth > 0) return
              const current = document.activeElement
              const focusStillOwned = !current
                || current === document.body
                || current === document.documentElement
                || current === navbarShell
              if (!focusStillOwned) return
              const liveIsland = document.querySelector<HTMLButtonElement>(islandSelector)
              const liveDesktop = activeItemRef.current
                ? document.querySelector<HTMLButtonElement>(`[data-testid="${testIdPrefix}-nav-item-${activeItemRef.current}"]`)
                : null
              if (!tryFocus(liveIsland, true)) {
                if (!tryFocus(inlineTriggerRef.current, true)) {
                  if (liveDesktop && isElementVisibleInDom(liveDesktop)) {
                    revealInDesktopNavScroller(liveDesktop, desktopNavRef.current)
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
  }, [modalDepth, mobileOpen, focusRestoreTick, islandScope, testIdPrefix])

  const { currentGroup, currentItem } = useMemo(() => {
    if (!activeItem) return { currentGroup: undefined, currentItem: undefined }
    for (const source of [groups, rawGroups]) {
      for (const group of source) {
        const hit = group.items.find((item) => item.id === activeItem)
        if (hit) return { currentGroup: group, currentItem: hit }
      }
    }
    return { currentGroup: undefined, currentItem: undefined }
  }, [activeItem, groups, rawGroups])

  const CurrentIcon = currentItem?.icon
  const breadcrumbPrefix = breadcrumbRoot ?? currentGroup?.title
  const breadcrumbCurrent = currentItem?.label ?? fallbackLabel

  // Ensure the active item's group is expanded whenever activeItem changes.
  useEffect(() => {
    if (!collapsibleGroups || !currentGroup) return
    setCollapsedGroups((prev) => {
      if (!prev.has(currentGroup.id)) return prev
      const next = new Set(prev)
      next.delete(currentGroup.id)
      return next
    })
  }, [activeItem, collapsibleGroups, currentGroup])

  const toggleGroup = (groupId: string) => {
    if (!collapsibleGroups || groupId === currentGroup?.id) return
    setCollapsedGroups((prev) => {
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
      {/* Mobile In-Flow Card Trigger (<md) / Tablet Sticky Bar (md..<desktop>) / Compact All-Viewport Trigger (drawer mode) */}
      <DialogPrimitive.Root open={mobileOpen} onOpenChange={handleOpenChange}>
        <div
          className={
            navPresentation === 'drawer'
              ? 'shrink-0 w-full'
              : MOBILE_WRAPPER_CLASS[desktopBreakpoint]
          }
        >
          <DialogPrimitive.Trigger asChild>
            <button
              ref={inlineTriggerRef}
              type="button"
              aria-label={hasPending ? `${mobileTriggerAriaLabel}（有待处理事项）` : mobileTriggerAriaLabel}
              data-testid={`${testIdPrefix}-mobile-nav-trigger`}
              className={`w-full flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 ${
                navPresentation === 'drawer' ? 'py-1.5 min-h-[44px] lg:min-h-[38px]' : 'py-2 min-h-[44px]'
              } rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] text-xs font-medium shadow-xs hover:border-[var(--color-primary-tint-strong)] active:scale-[0.99] transition cursor-pointer text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-chat-action)]`}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1 basis-[150px]">
                {CurrentIcon && <CurrentIcon className="w-4 h-4 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />}
                <span className="min-w-0 flex flex-wrap items-baseline gap-x-1 gap-y-0.5 leading-snug">
                  {breadcrumbPrefix && (
                    <span className="text-xs text-[var(--color-chat-muted)] max-w-full truncate">{breadcrumbPrefix}</span>
                  )}
                  {breadcrumbPrefix && breadcrumbCurrent && (
                    <span className="text-xs text-[var(--color-chat-muted)] shrink-0" aria-hidden="true">/</span>
                  )}
                  {breadcrumbCurrent && (
                    <span className="text-[13px] font-medium text-[var(--color-text)] break-words">{breadcrumbCurrent}</span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 text-xs text-[var(--color-chat-action)] font-semibold shrink-0 ml-auto">
                {hasPending && (
                  <>
                    <span
                      aria-hidden="true"
                      data-testid={`${testIdPrefix}-mobile-nav-pending-dot`}
                      className="h-2 w-2 rounded-full bg-[var(--color-danger-badge-bg)] shrink-0"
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
          <DialogOverlay data-testid={`${testIdPrefix}-mobile-nav-backdrop`} />
          <PanelNavDrawerSurface
            open={mobileOpen}
            onClose={closeMobileNav}
            onCloseAutoFocus={handleCloseAutoFocus}
            groups={groups}
            activeItem={activeItem}
            onSelect={handleDrawerSelect}
            badges={badges}
            testIdPrefix={testIdPrefix}
            drawerTitle={drawerTitle}
            drawerDescription={drawerDescription}
            drawerNavAriaLabel={drawerNavAriaLabel}
            navPresentation={navPresentation}
          />
        </DialogPortal>
      </DialogPrimitive.Root>

      {/* Desktop Vertical Sidebar Navigation (omitted in full-screen drawer presentation) */}
      {navPresentation !== 'drawer' && (
      <nav
        ref={desktopNavRef}
        aria-label={navAriaLabel}
        className={`${DESKTOP_NAV_CLASS[desktopBreakpoint]} ${sidebarWidthClassName} ${
          sidebarSurface === 'card' ? 'card p-3 space-y-4' : 'space-y-3'
        }`}
      >
        {groups.map((group) => {
          const isExpanded = !collapsibleGroups || !collapsedGroups.has(group.id) || group.id === currentGroup?.id
          return (
            <div key={group.id} className="space-y-1">
              {collapsibleGroups ? (
                <button
                  type="button"
                  id={`${testIdPrefix}-nav-heading-${group.id}`}
                  aria-expanded={isExpanded}
                  aria-controls={`${testIdPrefix}-nav-group-${group.id}`}
                  data-testid={`${testIdPrefix}-nav-group-trigger-${group.id}`}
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
              ) : (
                <div
                  id={`${testIdPrefix}-nav-heading-${group.id}`}
                  className="px-3 pt-1 pb-1 text-[11px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider"
                >
                  {group.title}
                </div>
              )}

              <div
                id={`${testIdPrefix}-nav-group-${group.id}`}
                role="region"
                aria-labelledby={`${testIdPrefix}-nav-heading-${group.id}`}
                hidden={!isExpanded}
                className={isExpanded ? 'space-y-0.5' : 'hidden'}
              >
                {group.items.map((item) => {
                  const isActive = activeItem === item.id
                  const Icon = item.icon
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`${testIdPrefix}-nav-item-${item.id}`}
                      onClick={() => onSelect(item.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer text-sm ${
                        isActive
                          ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-sm font-semibold'
                          : 'text-[var(--color-text-muted)] hover:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                      {badges?.[item.id] ? (
                        <CountBadge
                          count={badges[item.id]!}
                          className="ml-auto shrink-0"
                          testId={`${testIdPrefix}-nav-badge-${item.id}`}
                        />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </nav>
      )}
    </>
  )
}
