import { useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext } from '../auth/sessionContext'
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import EmailVerificationBanner from './EmailVerificationBanner'
import AuthRefreshUncertainBanner from './AuthRefreshUncertainBanner'
import VerifiedActionGate from './VerifiedActionGate'
import AnnouncementBanner from './AnnouncementBanner'
import type { AnnouncementCenterProps } from './AnnouncementCenter'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/Dialog'
import KineticBrand from './ui/KineticBrand'
import BottomTabBar from './BottomTabBar'
import MobileSearchIsland from './MobileSearchIsland'
import OrderSuccessIsland from './OrderSuccessIsland'
import FavoriteIsland from './FavoriteIsland'
import QuietIslandNotice from './QuietIslandNotice'
import ActionIslandNotice from './ActionIslandNotice'
import FeedbackIslandHost from './FeedbackIslandHost'
import { FestivalContext } from './festival/FestivalContext'
import FestivalSideArt from './festival/FestivalSideArt'
import { FestivalBrandSeal, FestivalHairlineDivider } from './festival/FestivalBrandSeal'
import NewYearResetDrawer from './festival/NewYearResetDrawer'
import { useFestival2027 } from '../hooks/useFestival2027'
import { useNewYear2027Reset } from '../hooks/useNewYear2027Reset'
import { useIsDesktopViewport, useIsMobileViewport } from '../hooks/useMediaQuery'
import { useMobileVisualViewportRaw } from '../hooks/useMobileVisualViewport'
import { useAnnouncements } from '../hooks/useAnnouncements'
import { NotificationRealtimeBridge } from './NotificationRealtimeBridge'
import { useAppStore } from '../stores/appStore'
import { useCheckin } from '../hooks/useCheckin'
import HomeScreenHint from './layout/HomeScreenHint'
import LayoutFooter from './layout/LayoutFooter'
import NavbarActions from './layout/NavbarActions'
import { useAnnouncementCenter } from './layout/useAnnouncementCenter'
import { useLayoutIslands } from './layout/useLayoutIslands'
import { useNavBadgeSync } from './layout/useNavBadgeSync'
import { useNavbarScroll } from './layout/useNavbarScroll'
import {
  getMobileBottomTabBarMode,
  isActivePanelNavRoute,
  isAdminRoute,
  isConversationRoute,
  isMerchantSupportRoute,
  isPreSalesRoute,
  isProductDetailRoute,
  isSupportWorkspaceRoute,
} from '../utils/routeMatch'
import OfflineBanner from './ui/OfflineBanner'

const CheckinModal = lazy(() => import('./checkin/CheckinModal'))

function AnnouncementLoadingDialog({
  open, onOpenChange, failed = false,
}: Pick<AnnouncementCenterProps, 'open' | 'onOpenChange'> & { failed?: boolean }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm space-y-3 p-5" data-testid="announcement-center-loading">
        <DialogTitle>通知中心</DialogTitle>
        <DialogDescription>{failed ? '暂时无法打开通知。可关闭此窗口，网络恢复后刷新再试。' : '正在加载通知…'}</DialogDescription>
        <button type="button" className="btn-secondary w-full" onClick={() => onOpenChange(false)}>关闭</button>
      </DialogContent>
    </Dialog>
  )
}

const AnnouncementCenter = lazy(() => import('./AnnouncementCenter').catch(() => ({
  default: (props: AnnouncementCenterProps) => <AnnouncementLoadingDialog {...props} failed />,
})))

export default function Layout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const isAdminPage = isAdminRoute(location.pathname)
  const panelNavScope = useAppStore((s) => s.panelNavScope)
  const panelNavAvailable = useAppStore((s) => s.panelNavAvailable)
  const activePanelIslandScope = panelNavAvailable && isActivePanelNavRoute(panelNavScope, location.pathname, location.search)
    ? panelNavScope
    : null
  const isProductDetailPage = isProductDetailRoute(location.pathname)
  const isPreSalesPage = isPreSalesRoute(location.pathname)
  const isConversationPage = isConversationRoute(location.pathname)
  const isMerchantSupportPage = isMerchantSupportRoute(location.pathname)
  const bottomTabBarMode = getMobileBottomTabBarMode(location.pathname, location.search)
  const navRef = useRef<HTMLElement>(null)
  const navbarShellRef = useRef<HTMLDivElement>(null)
  const layoutShellRef = useRef<HTMLDivElement>(null)
  const systemBannersRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const prevBannerAlignStateRef = useRef<{
    keyboardOpen: boolean
    bannerHeight: number
    vvHeight: number | null
  }>({ keyboardOpen: false, bannerHeight: 0, vvHeight: null })
  const searchTriggerRef = useRef<HTMLButtonElement>(null)
  const panelIslandFocusStolenRef = useRef(false)
  const user = useAuthStore((s) => s.user)
  const storedSessionId = useAuthStore((s) => s.sessionId)
  const accessToken = useAuthStore((s) => s.accessToken)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const authContext = getAuthSessionContext({ userId: user?.id ?? null, accessToken, authEpoch })
  const sessionId = authContext?.sessionId ?? storedSessionId
  const feedbackSessionKey = JSON.stringify([authEpoch, user?.id, sessionId])
  const notificationUnreadCount = useAppStore((s) => s.notificationUnreadCount)
  const checkinModalOpen = useAppStore((s) => s.checkinModalOpen)
  const setCheckinModalOpen = useAppStore((s) => s.setCheckinModalOpen)
  const showCheckinEntry = Boolean(user && user.role !== 'admin')
  const checkinState = useCheckin({ enabled: showCheckinEntry })
  const announcements = useAnnouncements()
  useNavBadgeSync(announcements)
  const announcementCenter = useAnnouncementCenter({ announcements, userId: user?.id, sessionId, authEpoch })
  const [announcementMounted, setAnnouncementMounted] = useState(false)
  useEffect(() => {
    if (announcementCenter.open) setAnnouncementMounted(true)
  }, [announcementCenter.open])
  const totalBellUnread = announcements.unreadCount + notificationUnreadCount
  const isMobileViewport = useIsMobileViewport()
  const isDesktopViewport = useIsDesktopViewport()
  const isDesktopSupportWorkspace = isDesktopViewport && isSupportWorkspaceRoute(location.pathname)
  const isDesktopMerchantWorkbench = isDesktopViewport && isMerchantSupportPage
  const isMobileMerchantThreadOpen = !isDesktopViewport && isMerchantSupportPage && bottomTabBarMode === 'hidden'
  const isDesktopFullScreenWorkspace = isDesktopSupportWorkspace || isDesktopMerchantWorkbench
  const isMobilePreSalesImmersive = isMobileViewport && isPreSalesPage
  const festival = useFestival2027(mainRef)
  const allowNewYearBenefitRoute = !isAdminPage && !isPreSalesPage && !isConversationPage && !isDesktopFullScreenWorkspace && !isMobileMerchantThreadOpen && !isMerchantSupportPage
  const newYearIdentityKey = user?.id ? `${authEpoch}:${user.id}:${sessionId ?? ''}` : null
  const newYearReset = useNewYear2027Reset({
    enabled: allowNewYearBenefitRoute,
    identityKey: newYearIdentityKey,
  })
  const showFestivalDecor = allowNewYearBenefitRoute
  const activeFestivalPhase = showFestivalDecor ? festival.phase : 'off'
  const mobilePreSalesViewport = useMobileVisualViewportRaw(isMobilePreSalesImmersive)
  // Lock mobile immersive pre-sales shell to visualViewport whenever not pinch-zoomed and
  // either soft keyboard is open OR viewport is not a short landscape screen (<500px).
  const isMobilePreSalesViewportLocked =
    isMobilePreSalesImmersive
    && !mobilePreSalesViewport.pinchZoomed
    && (mobilePreSalesViewport.keyboardOpen || !mobilePreSalesViewport.isShortViewport)
  const { isScrolled, navCompact } = useNavbarScroll(isMobileViewport)

  // At the top of the mobile Store the inline search provides the entry.
  // The compact navbar makes search accessible again as the page scrolls.
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchPresent, setSearchPresent] = useState(false)
  useEffect(() => {
    setSearchOpen(false)
    const pendingFocus = useAppStore.getState().panelNavPendingFocus
    if (pendingFocus && !isActivePanelNavRoute(pendingFocus.scope, location.pathname, location.search)) {
      useAppStore.getState().clearPanelNavFocusRestore()
    }
  }, [location.pathname, location.search, isMobileViewport])
  const searchEligible = isMobileViewport && location.pathname === '/'
  const islandSearch = searchOpen && searchEligible
  const searchBusy = searchEligible && (islandSearch || searchPresent)

  // 模态打开时 navbar 整体淡出：玻璃 chrome 在 overlay 的 backdrop-blur 下
  // 会变成半透隐约的脏条（用户反馈「背后的 navbar 被模糊了」）。淡出后
  // 视觉只剩统一压暗的内容 + 弹窗；当前岛内通知暂停。
  const modalOpen = useAppStore((s) => s.modalDepth > 0)
  useEffect(() => {
    if (modalOpen) setSearchOpen(false)
  }, [modalOpen])
  const islands = useLayoutIslands({
    isMobileViewport,
    searchBusy,
    modalOpen,
    pathname: location.pathname,
    islandHostingDisabled: isMobilePreSalesImmersive,
  })
  const {
    orderNotice, favoriteNotice, actionNotice, quietNotice,
    actionIslandVisible, favoriteIslandVisible, orderIslandVisible, quietIslandVisible,
  } = islands
  const [navbarFeedbackVisible, setNavbarFeedbackVisible] = useState(false)
  const navbarFeedbackSuppressed = !isMobileViewport || searchBusy || modalOpen
    || (!islands.navbarFeedback && Boolean(islands.islandNotice || quietNotice))
  const navbarFeedbackPresent = !navbarFeedbackSuppressed && (Boolean(islands.navbarFeedback) || navbarFeedbackVisible)
  const quietNoticeActive = isMobileViewport && !islands.obscured && Boolean(quietNotice)
  const noticeChrome = !modalOpen && (quietNoticeActive || quietIslandVisible || orderIslandVisible || favoriteIslandVisible || actionIslandVisible)
  const hideNavbarContent = islandSearch || noticeChrome || navbarFeedbackPresent
  type ChromeMode = 'expanded' | 'compact' | 'notice' | 'search'
  const chromeMode: ChromeMode = searchBusy
    ? 'search'
    : noticeChrome
      ? 'notice'
      : navCompact
        ? 'compact'
        : 'expanded'
  // Keep the resting shell mounted at its own size; the search surface morphs
  // above it, so neither the catalog nor the text participates in the resize.
  const shellChromeMode = searchBusy ? navCompact ? 'compact' : 'expanded' : chromeMode
  const chromeCompact = chromeMode !== 'expanded'
  const compactIsland = chromeMode === 'compact' || chromeMode === 'notice'
  const isBrandCondensed = isScrolled || compactIsland
  const showNavbarFestivalSeal = activeFestivalPhase !== 'off' && festival.desktopMode === 'seal' && !isMobileViewport && !isBrandCondensed

  // The navbar is the source of truth for all mobile chrome. A toast that
  // falls back to its own banner reads this variable, so it remains attached
  // to the expanded bar, compact island, and taller search state alike.
  const syncNavbarHeight = useCallback(() => {
    const nav = navRef.current
    if (!nav) return
    const height = `${Math.ceil(nav.getBoundingClientRect().height)}px`
    const style = document.documentElement.style
    if (style.getPropertyValue('--navbar-current-h') !== height) {
      style.setProperty('--navbar-current-h', height)
    }
  }, [])

  useLayoutEffect(() => {
    const style = document.documentElement.style
    if (isMobilePreSalesImmersive) {
      style.setProperty('--navbar-current-h', '0px')
      return () => {
        style.removeProperty('--navbar-current-h')
      }
    }
    const nav = navRef.current
    if (!nav) return

    syncNavbarHeight()
    const observer = new ResizeObserver(syncNavbarHeight)
    // Search mode changes the visual border box. Observe that actual edge
    // while the compact island keeps the outer lane stable during scrolling.
    try {
      observer.observe(nav, { box: 'border-box' })
    } catch {
      observer.observe(nav)
    }

    return () => {
      observer.disconnect()
      style.removeProperty('--navbar-current-h')
    }
  }, [syncNavbarHeight, isMobilePreSalesImmersive])

  // Safari releases that lack border-box ResizeObserver support still reach
  // this synchronous measurement after every chrome mode change.
  useLayoutEffect(() => {
    if (isMobilePreSalesImmersive) {
      document.documentElement.style.setProperty('--navbar-current-h', '0px')
      return
    }
    syncNavbarHeight()
  }, [chromeMode, syncNavbarHeight, isMobilePreSalesImmersive])

  // Apply recoverable root-scroll lock strictly on locked mobile immersive /pre-sales/* routes.
  // Never locks desktop, other routes, pinch-zoomed states, or short-screen degradation.
  useLayoutEffect(() => {
    if (!isMobilePreSalesViewportLocked || typeof document === 'undefined') return
    document.documentElement.classList.add('presales-immersive-lock')
    document.body.classList.add('presales-immersive-lock')
    return () => {
      document.documentElement.classList.remove('presales-immersive-lock')
      document.body.classList.remove('presales-immersive-lock')
    }
  }, [isMobilePreSalesViewportLocked])

  const isMobilePreSalesKeyboardOpen =
    isMobilePreSalesViewportLocked && mobilePreSalesViewport.keyboardOpen

  // R5-01: when soft keyboard opens on mobile immersive /pre-sales/* while system banners
  // (e.g. AnnouncementBanner / EmailVerificationBanner / OfflineBanner) occupy top space, keep
  // banners mounted and reachable by scrolling up while giving <main> the full visualViewport height
  // and aligning the locked shell to <main> so sticky chat chrome and composer NEVER collide.
  useLayoutEffect(() => {
    const shell = layoutShellRef.current
    const main = mainRef.current
    if (!isMobilePreSalesKeyboardOpen) {
      if (shell && shell.scrollTop !== 0) {
        shell.scrollTop = 0
      }
      prevBannerAlignStateRef.current = {
        keyboardOpen: false,
        bannerHeight: 0,
        vvHeight: mobilePreSalesViewport.height,
      }
      return
    }
    if (!shell || !main) return

    const alignShellToChat = (forceIfBannerGrew: boolean) => {
      const prev = prevBannerAlignStateRef.current
      const bannerHeight = main.offsetTop
      const vvHeight = mobilePreSalesViewport.height
      const keyboardJustOpened = !prev.keyboardOpen
      const bannerGrew = forceIfBannerGrew && bannerHeight > prev.bannerHeight
      const viewportShrankAtTop =
        prev.vvHeight !== null
        && vvHeight !== null
        && vvHeight < prev.vvHeight
        && shell.scrollTop === 0
        && bannerHeight > 0
      if (bannerHeight > 0 && (keyboardJustOpened || bannerGrew || viewportShrankAtTop) && shell.scrollTop < bannerHeight) {
        shell.scrollTop = bannerHeight
      }
      prevBannerAlignStateRef.current = {
        keyboardOpen: true,
        bannerHeight,
        vvHeight,
      }
    }

    alignShellToChat(true)
    if (typeof ResizeObserver === 'undefined') return
    const bannersWrap = systemBannersRef.current
    if (!bannersWrap) return
    const ro = new ResizeObserver(() => alignShellToChat(true))
    ro.observe(bannersWrap)
    return () => ro.disconnect()
  }, [isMobilePreSalesKeyboardOpen, mobilePreSalesViewport.height, announcements.items])

  const shellStyle: React.CSSProperties = {
    backgroundColor: 'var(--color-background)',
    ...(isMobilePreSalesViewportLocked && mobilePreSalesViewport.supported && mobilePreSalesViewport.height !== null
      ? {
          top: `${mobilePreSalesViewport.offsetTop}px`,
          height: `${mobilePreSalesViewport.height}px`,
        }
      : {}),
  }

  return (
    <div
      ref={layoutShellRef}
      data-presales-viewport-locked={isMobilePreSalesViewportLocked ? 'true' : undefined}
      data-presales-keyboard-open={isMobilePreSalesImmersive && mobilePreSalesViewport.keyboardOpen ? 'true' : undefined}
      className={`md:bg-grid-pattern w-full flex flex-col overflow-x-clip ${
        isMobilePreSalesViewportLocked
          ? mobilePreSalesViewport.supported && mobilePreSalesViewport.height !== null
            ? isMobilePreSalesKeyboardOpen
              ? 'fixed inset-x-0 overflow-y-auto overscroll-contain'
              : 'fixed inset-x-0 overflow-hidden'
            : isMobilePreSalesKeyboardOpen
              ? 'fixed inset-0 h-[100dvh] overflow-y-auto overscroll-contain'
              : 'fixed inset-0 h-[100dvh] overflow-hidden'
          : isDesktopFullScreenWorkspace
            ? 'relative h-[100dvh] overflow-clip'
            : isPreSalesPage
              ? 'relative h-[100dvh] min-h-min'
              : 'relative min-h-[100dvh]'
      } ${isProductDetailPage ? 'product-layout' : ''}`}
      style={shellStyle}
    >
      <NotificationRealtimeBridge />
      {/* Decorative background — soft indigo glow */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none -z-10">
        <div className="absolute top-0 left-0 w-full h-[500px] bg-gradient-to-br from-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] to-transparent" />
        <div className="absolute top-[-10%] right-[-5%] w-[400px] h-[400px] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] blur-[100px]" />
        <div className="absolute bottom-[-10%] left-[-10%] w-[500px] h-[500px] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] blur-[120px]" />
      </div>

      {/* Navigation — 灵动岛：下滑时内层收缩为居中悬浮药丸（compact）；
          商城页可进一步 morph 为搜索卡片（islandSearch）。
          药丸/卡片均为实心 surface + 阴影（用户反馈去磨砂）；
          全部样式经 max-md 与 isMobileViewport 双重隔离，桌面零变化。
          移动端 `/pre-sales/*` 启用全屏沉浸式聊天，省略站点顶栏并关闭灵动岛承载。 */}
      {!isMobilePreSalesImmersive && (
      <nav
        ref={navRef}
        data-testid="app-navbar"
        data-chrome={chromeMode}
        data-feedback-open={navbarFeedbackPresent}
        className={`nav-safe-x mobile-navbar-chrome sticky top-0 z-40 w-full transition-[background-color,border-color,box-shadow,opacity] duration-200 ${
          chromeMode === 'expanded'
            ? 'glass border-b border-[var(--color-border)] py-3 sm:py-4 bg-[color-mix(in_srgb,var(--color-background)_80%,transparent)] backdrop-blur-xl'
            : 'max-md:border-transparent max-md:bg-transparent max-md:py-2 max-md:pointer-events-none md:glass md:border-b md:border-[var(--color-border)] md:py-4'
        } ${
          isScrolled
            ? 'md:shadow-[0_4px_20px_-2px_rgba(0,0,0,0.04)] md:dark:shadow-[0_4px_24px_-2px_rgba(0,0,0,0.35)]'
            : ''
        } ${modalOpen ? 'opacity-0 pointer-events-none' : ''}`}
        style={{
          transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
          /* P1:消费 safe-top(viewport-fit=cover 后页面延伸至刘海区)。
             固定外层高度,避免灵动岛切换改变页面的滚动锚点。 */
          paddingTop: chromeCompact ? 'calc(var(--safe-top) + 0.5rem)' : 'calc(var(--safe-top) + 0.75rem)',
        }}
      >
        {/* 顶部 Chrome 容器：
            - 顶部常驻态（expanded）：标准全宽贴顶导航栏，纯净贴边，无漂浮药丸圆角，完美符合直觉；
            - 下滑感知态（compact）：收缩为居中灵动岛品牌药丸；
            - 搜索模式（search）：展开为商城搜索面板；
            - 灵动岛通知：直接在岛内丝滑承载 Apple Live Activity。 */}
        <div
          ref={navbarShellRef}
          data-testid="navbar-shell"
          data-chrome={shellChromeMode}
          data-search-open={islandSearch}
          data-search-present={searchBusy}
          data-order-open={orderIslandVisible}
          data-order-phase={islands.orderIslandPhase}
          data-favorite-open={favoriteIslandVisible}
          data-action-open={Boolean(actionNotice) && !islands.obscured}
          data-feedback-open={navbarFeedbackPresent}
          data-admin-island={isMobileViewport && navCompact && activePanelIslandScope === 'admin' ? 'true' : undefined}
          data-panel-island={isMobileViewport && navCompact && activePanelIslandScope ? activePanelIslandScope : undefined}
          tabIndex={-1}
          className={`navbar-shell chrome-bound ${isMobileViewport ? 't-resize' : ''} pointer-events-auto ${
            isAdminPage || isDesktopMerchantWorkbench
              ? 'max-w-[1600px] px-4 xl:px-6'
              : isDesktopSupportWorkspace
                ? 'max-w-[1440px] px-4 xl:px-6'
                : 'max-w-7xl'
          } mx-auto flex justify-between items-center relative w-full
          transition-[max-width,border-radius,box-shadow,background-color,border-color] duration-200 ${
            shellChromeMode === 'compact'
                ? `${activePanelIslandScope ? 'max-md:max-w-[19.5rem] max-md:px-[10px]' : 'max-md:max-w-[18.5rem] max-md:px-3.5'} max-md:min-h-[42px] max-md:rounded-full max-md:py-0 max-md:bg-[color-mix(in_srgb,var(--color-surface)_95%,transparent)] max-md:backdrop-blur-2xl max-md:border max-md:border-[var(--color-border)] max-md:shadow-lg`
                : 'px-4 sm:px-6'
          }`}
          style={{
            transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
            '--order-island-height': `${islands.orderIslandHeight}px`,
          } as React.CSSProperties}
        >
        {/* 灵动岛通知激活时默认内容淡出（保留布局占位 → 几何零重排） */}
        <div
          ref={(element) => {
            if (!element) return
            const shouldInert = hideNavbarContent || searchBusy
            const wasInert = element.hasAttribute('inert')
            if (shouldInert) {
              if (!wasInert) {
                const active = document.activeElement
                const hadPanelIslandFocus = active instanceof HTMLElement
                  && (active.hasAttribute('data-panel-island-trigger')
                    || active.getAttribute('data-testid') === 'admin-island-nav-trigger')
                element.setAttribute('inert', '')
                if (hadPanelIslandFocus) {
                  panelIslandFocusStolenRef.current = true
                  if (!modalOpen) {
                    navbarShellRef.current?.focus({ preventScroll: true })
                  }
                }
              }
            } else if (wasInert) {
              element.removeAttribute('inert')
              if (panelIslandFocusStolenRef.current) {
                panelIslandFocusStolenRef.current = false
                const liveState = useAppStore.getState()
                if (liveState.modalDepth === 0 && !liveState.panelNavDrawerOpen && !liveState.adminNavDrawerOpen) {
                  const active = document.activeElement
                  if (!active || active === document.body || active === document.documentElement || active === navbarShellRef.current) {
                    const trigger = element.querySelector<HTMLButtonElement>('[data-panel-island-trigger="true"], [data-testid="admin-island-nav-trigger"]')
                    if (trigger?.isConnected && !trigger.disabled && !trigger.closest('[hidden], [inert], [aria-hidden="true"]')) {
                      trigger.focus({ preventScroll: true })
                    }
                  }
                }
              }
            }
          }}
          aria-hidden={hideNavbarContent || searchBusy ? true : undefined}
          className={`navbar-default-content flex items-center justify-between w-full ${
            hideNavbarContent ? 'opacity-0 scale-95 pointer-events-none' : 'opacity-100 scale-100'
          }`}
        >

          {/* Brand mark + Orbitron wordmark with Anthropic-style kinetic convergence (MONEXUS → M · X). */}
          <div className="flex items-center gap-2 min-w-0">
            <KineticBrand
              isCondensed={isBrandCondensed}
              isAdminPage={isAdminPage}
              onClick={() => navigate('/')}
            />
            {activeFestivalPhase !== 'off' && showNavbarFestivalSeal && (
              <FestivalBrandSeal phase={activeFestivalPhase} />
            )}
          </div>

          <NavbarActions
            isAdminPage={isAdminPage}
            isMobileViewport={isMobileViewport}
            navCompact={navCompact}
            totalBellUnread={totalBellUnread}
            onOpenAnnouncements={() => announcementCenter.setOpen(true)}
            showCheckinEntry={showCheckinEntry}
            checkinState={checkinState}
            searchTriggerRef={searchTriggerRef}
            searchOpen={islandSearch}
            onOpenSearch={() => setSearchOpen(true)}
          />
        </div>

        {searchEligible && (
          <MobileSearchIsland open={islandSearch} anchorRef={navbarShellRef} backdropRootRef={navRef} triggerRef={searchTriggerRef}
            feedback={islands.searchFeedback} feedbackSuppressed={modalOpen} feedbackSessionKey={feedbackSessionKey}
            onClose={() => setSearchOpen(false)} onPresenceChange={setSearchPresent} />
        )}
        <Fragment key={feedbackSessionKey}>
          <QuietIslandNotice
            notice={quietNotice}
            suppressed={!isMobileViewport || islands.obscured || Boolean(orderNotice || favoriteNotice || actionNotice)}
            onDismiss={islands.dismissQuiet}
            onInteractingChange={islands.setQuietInteracting}
            onVisibleChange={islands.setQuietIslandOpen}
          />
          <FavoriteIsland
            notice={favoriteNotice}
            suppressed={islands.obscured || Boolean(orderNotice || quietNotice || actionNotice)}
            onOpenChange={islands.setFavoriteIslandOpen}
          />
          <ActionIslandNotice
            notice={actionNotice}
            suppressed={!isMobileViewport || islands.obscured || Boolean(orderNotice || favoriteNotice || quietNotice)}
            onVisibleChange={islands.setActionIslandOpen}
          />
          {isMobileViewport && (
            <OrderSuccessIsland
              notice={orderNotice}
              obscured={islands.obscured}
              onOpenChange={islands.setOrderIslandOpen}
              onHeightChange={islands.setOrderIslandHeight}
              onPhaseChange={islands.setOrderIslandPhase}
            />
          )}
          <FeedbackIslandHost
            notice={islands.navbarFeedback}
            placement="navbar"
            suppressed={navbarFeedbackSuppressed}
            onVisibleChange={setNavbarFeedbackVisible}
          />
        </Fragment>
        </div>
        {activeFestivalPhase !== 'off' && showNavbarFestivalSeal && (
          <FestivalHairlineDivider phase={activeFestivalPhase} />
        )}
      </nav>
      )}

      {activeFestivalPhase !== 'off' && (festival.desktopMode === 'full' || festival.desktopMode === 'compact') && (
        <FestivalSideArt
          phase={activeFestivalPhase}
          mode={festival.desktopMode}
          sideMarginPx={festival.sideMarginPx}
          modalOpen={modalOpen}
          onHideDecor={festival.toggleDecorHidden}
        />
      )}

      {allowNewYearBenefitRoute && newYearReset.showEntry && (
        <NewYearResetDrawer
          open={newYearReset.drawerOpen}
          onOpenChange={newYearReset.setDrawerOpen}
          status={newYearReset.status}
          loading={newYearReset.loading}
          submitting={newYearReset.submitting}
          polling={newYearReset.polling}
          errorMessage={newYearReset.errorMessage}
          onRefresh={() => { void newYearReset.refresh() }}
          onExecuteReset={newYearReset.executeReset}
        />
      )}

      <div ref={systemBannersRef} className={isMobilePreSalesViewportLocked ? 'shrink-0' : 'contents'}>
        {/* Auth refresh uncertain recovery prompt */}
        <AuthRefreshUncertainBanner />

        {/* Email verification nudge — silent when verified or dismissed */}
        {!isAdminPage && <EmailVerificationBanner />}
        <VerifiedActionGate />

        {/* Platform announcement — fetched from /api/announcements */}
        <AnnouncementBanner
          items={announcements.items}
          shouldShowNotice={announcements.shouldShowNotice}
          recordNoticeImpression={announcements.recordNoticeImpression}
          dismissNotice={announcements.dismissNotice}
          onOpen={announcementCenter.openAnnouncement}
        />

        <OfflineBanner />
      </div>

      <HomeScreenHint visible={
        location.pathname === '/' && !location.search && !location.hash && !isScrolled
        && !modalOpen && !searchBusy && !announcementCenter.open && !checkinModalOpen
      } />
      {bottomTabBarMode === 'floating' && <BottomTabBar />}
      {(announcementMounted || announcementCenter.open) && (
        <Suspense fallback={<AnnouncementLoadingDialog open={announcementCenter.open} onOpenChange={announcementCenter.onOpenChange} />}>
          <AnnouncementCenter
            open={announcementCenter.open}
            onOpenChange={announcementCenter.onOpenChange}
            items={announcements.items}
            unreadCount={announcements.unreadCount}
            onMarkRead={announcements.markRead}
            onAcknowledge={announcements.acknowledge}
            forceAnnouncementTab={announcementCenter.forceAnnouncementTab}
          />
        </Suspense>
      )}

      {showCheckinEntry && checkinModalOpen && (
        <Suspense
          fallback={
            <div
              role="status"
              aria-label="正在加载签到窗口"
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-[2px]"
            >
              <div className="card px-5 py-3 text-sm text-[var(--color-text-muted)]">正在加载…</div>
            </div>
          }
        >
          <CheckinModal
            open={checkinModalOpen}
            onOpenChange={setCheckinModalOpen}
            state={checkinState}
          />
        </Suspense>
      )}

      {/* Content. 注意不要给 main 加 z-index：z-0 会创建 stacking context，
          把页面内 fixed 弹窗（z-50）整体压到 footer（z-10）之下，导致长页面
          滚动到底部时 footer 截获弹窗底部按钮的点击。
          padding-bottom 在 <md 预留 BottomTabBar 高度（--tabbar-h + safe-area
          + 呼吸空间），≥md 由 md:pb-8 覆盖回原值。
          P2-2：商品详情页 Tab Bar 不渲染（购买条接管），豁免该预留——
          购买条空间由 ProductDetailPage 根部自行预留，避免双重预留。
          充值页底栏在表单下方，随文档滚动，不叠在可点击金额上。
          宽度规范：页面默认占满 main（与 header/footer 同宽对齐）；阅读与表单页
          自行收窄到 max-w-3xl，认证卡片 max-w-md。页面不再各自设 max-w-6xl 等。 */}
      <main ref={mainRef} className={`flex-grow ${
        isMobilePreSalesImmersive
          ? isMobilePreSalesViewportLocked
            ? isMobilePreSalesKeyboardOpen
              ? 'max-w-none px-0 shrink-0 h-full min-h-full overflow-hidden flex flex-col'
              : 'max-w-none px-0 flex-1 min-h-0 overflow-hidden flex flex-col'
            : 'max-w-none px-0 flex-1 min-h-min flex flex-col'
          : isDesktopMerchantWorkbench
            ? 'max-w-[1600px] px-4 xl:px-6 flex-1 min-h-0 overflow-clip flex flex-col'
            : isDesktopSupportWorkspace
              ? 'max-w-[1440px] px-4 xl:px-6 flex-1 min-h-0 overflow-clip flex flex-col'
              : isMobileMerchantThreadOpen
                ? 'max-w-7xl px-2 sm:px-4 flex-1 min-h-0 flex flex-col'
                : isPreSalesPage
                  ? 'max-w-[1088px] px-4 sm:px-6 flex-1 min-h-min flex flex-col'
                  : isAdminPage
                    ? 'max-w-[1600px] px-4 xl:px-6'
                    : isProductDetailPage
                      ? 'max-w-7xl px-0 md:px-6'
                      : 'max-w-7xl px-4 sm:px-6'
      } mx-auto w-full ${
        isMobilePreSalesImmersive
          ? 'pt-0 pb-0'
          : isDesktopFullScreenWorkspace
            ? 'py-2 xl:py-3'
            : isMobileMerchantThreadOpen
              ? 'pt-2 pb-2'
              : isPreSalesPage
                ? 'pt-0 pb-4 lg:pb-6'
                : isProductDetailPage
                  ? 'pt-0 md:pt-4'
                  : isConversationPage
                    ? 'pt-3 md:pt-8'
                    : 'pt-6 sm:pt-8'
      } ${
        isPreSalesPage || isDesktopFullScreenWorkspace
          ? ''
          : bottomTabBarMode === 'floating'
            ? 'pb-[calc(var(--tabbar-h)+var(--safe-bottom)+3rem)] md:pb-8'
            : isConversationPage || isMobileMerchantThreadOpen
              ? 'max-md:pb-[calc(1rem+var(--safe-bottom))] md:pb-8'
              : 'max-md:pb-6 md:pb-8'
      } relative`}>
        <FestivalContext.Provider
          value={{
            phase: activeFestivalPhase,
            rawPhase: showFestivalDecor ? festival.rawPhase : 'off',
            featureActive: showFestivalDecor && festival.featureActive,
            decorHidden: festival.decorHidden,
            toggleDecorHidden: festival.toggleDecorHidden,
            desktopMode: showFestivalDecor ? festival.desktopMode : 'hidden',
            newYearReset: {
              status: newYearReset.status,
              showEntry: newYearReset.showEntry,
              bannerCollapsed: newYearReset.bannerCollapsed,
              openDrawer: newYearReset.openDrawer,
              collapseBanner: newYearReset.collapseBanner,
            },
          }}
        >
          {children}
        </FestivalContext.Provider>
      </main>

      {bottomTabBarMode === 'inline' && <BottomTabBar inline />}
      {!isPreSalesPage && !isDesktopFullScreenWorkspace && !isMobileMerchantThreadOpen && <LayoutFooter />}
    </div>
  )
}
