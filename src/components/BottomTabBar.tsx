import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { BarChart3, Coins, Home, Package, ShieldCheck, Store, Trophy, User } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { FluidSegmentedControl, type FluidSegmentOption } from './ui/FluidSegmentedControl'
import { canReadMerchantOperations, hasMerchantCapability, isMerchantReadOnly } from '../auth/merchantAccess'
import {
  getMobileBottomTabBarMode,
  isAdminRoute,
  isLeaderboardRoute,
  isLoginRoute,
  isMerchantCenterRoute,
  isMerchantDashboardRoute,
  isOrdersRoute,
  isProfileRoute,
} from '../utils/routeMatch'

interface TabItem {
  key: string
  label: string
  icon: typeof Home
  active: boolean
  onSelect: () => void
  testId?: string
  ariaLabel?: string
  badgeCount?: number
  badgeTestId?: string
}

/**
 * Mobile (<md) primary navigation — 角色化（V3 用户反馈）：
 * 基于通用流体分段器（FluidSegmentedControl）的悬浮胶囊底栏（Floating Pill Dock）
 */
export default function BottomTabBar({ inline = false }: { inline?: boolean }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const user = useAuthStore((s) => s.user)
  const setPointsHistoryOpen = useAppStore((s) => s.setPointsHistoryOpen)
  const orderAttentionCount = useAppStore((s) => s.orderAttentionCount)

  // Auto-hide on scroll
  const [hidden, setHidden] = useState(false)
  const scrollDistance = useRef(0)
  const setTabbarHidden = useAppStore((s) => s.setTabbarHidden)
  useEffect(() => {
    if (inline) return
    let lastY = window.scrollY
    let ticking = false
    const onScroll = () => {
      if (ticking) return
      ticking = true
      window.requestAnimationFrame(() => {
        const y = window.scrollY
        const delta = y - lastY
        lastY = y
        if (y < 56) {
          scrollDistance.current = 0
          setHidden(false)
        } else {
          if (delta * scrollDistance.current < 0) scrollDistance.current = 0
          scrollDistance.current += delta
          if (scrollDistance.current > 48) {
            setHidden(true)
          } else if (scrollDistance.current < -24) {
            setHidden(false)
          }
        }
        ticking = false
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [inline])

  useEffect(() => {
    setTabbarHidden(hidden)
  }, [hidden, setTabbarHidden])
  useEffect(() => () => setTabbarHidden(false), [setTabbarHidden])

  // Product detail buy bar and full-screen conversation / composer routes own the bottom edge.
  if (getMobileBottomTabBarMode(pathname, search) === 'hidden') return null

  const isMerchant = hasMerchantCapability(user, 'history.read')
  const isAdmin = user?.role === 'admin'
  const inMerchantDashboard = isMerchantDashboardRoute(pathname)

  const attention = Math.max(0, orderAttentionCount)
  const attentionLabel = attention > 0 ? `，有 ${attention > 99 ? '99+' : attention} 个进行中的订单` : ''
  const showProfileBadge = isAdmin || isMerchant

  const tabs: TabItem[] = [
    {
      key: 'home',
      label: '首页',
      icon: Home,
      active: pathname === '/',
      onSelect: () => navigate('/'),
    },
  ]

  if (isMerchant) {
    tabs.push(
      {
        key: 'merchant',
        label: '商家',
        icon: Store,
        active: isMerchantCenterRoute(pathname),
        onSelect: () => navigate(isMerchantReadOnly(user) ? '/merchant/orders' : '/merchant'),
      },
    )
    if (canReadMerchantOperations(user)) tabs.push(
      {
        key: 'merchant-dashboard',
        label: '数据',
        icon: BarChart3,
        active: inMerchantDashboard,
        onSelect: () => navigate('/merchant/dashboard'),
      },
    )
  } else if (isAdmin) {
    tabs.push(
      {
        key: 'admin',
        label: '管理',
        icon: ShieldCheck,
        active: isAdminRoute(pathname),
        onSelect: () => navigate('/admin'),
      },
      {
        key: 'leaderboard',
        label: '排行',
        icon: Trophy,
        active: isLeaderboardRoute(pathname),
        onSelect: () => navigate('/leaderboard'),
        testId: 'tab-bar-leaderboard',
        ariaLabel: '积分排行榜',
      },
    )
  } else if (user) {
    tabs.push({
      key: 'orders',
      label: '订单',
      icon: Package,
      active: isOrdersRoute(pathname),
      onSelect: () => navigate('/orders'),
      testId: 'tab-bar-orders',
      ariaLabel: `订单${attentionLabel}`,
      badgeCount: attention,
      badgeTestId: 'tab-orders-badge',
    })
    tabs.push({
      key: 'points',
      label: '积分',
      icon: Coins,
      active: false,
      onSelect: () => {
        if (pathname !== '/profile') navigate('/profile')
        setPointsHistoryOpen(true)
      },
      testId: 'tab-bar-points',
      ariaLabel: '积分明细',
    })
  }

  tabs.push(user ? {
    key: 'profile',
    label: '我的',
    icon: User,
    active: isProfileRoute(pathname),
    onSelect: () => navigate('/profile'),
    testId: 'tab-bar-profile',
    ariaLabel: showProfileBadge ? `我的${attentionLabel}` : '我的',
    badgeCount: showProfileBadge ? attention : 0,
    badgeTestId: 'tab-profile-order-badge',
  } : {
    key: 'login',
    label: '登录',
    icon: User,
    active: isLoginRoute(pathname),
    onSelect: () => navigate('/login'),
    testId: 'tab-bar-login',
    ariaLabel: '登录',
  })

  // A selected segment ignores repeat taps. Off-tab pages must leave every destination actionable.
  const activeTabKey = tabs.find((t) => t.active)?.key ?? ''

  const options: FluidSegmentOption<string>[] = tabs.map((t) => ({
    key: t.key,
    label: t.label,
    icon: t.icon,
    badgeCount: t.badgeCount,
    badgeTestId: t.badgeTestId,
    testId: t.testId,
    ariaLabel: t.ariaLabel,
  }))

  return (
    <div
      data-testid="bottom-tab-bar"
      data-hidden={hidden || undefined}
      onFocusCapture={() => {
        if (!hidden) return
        scrollDistance.current = 0
        setHidden(false)
      }}
      className={inline
        ? 'md:hidden flex justify-center pb-[calc(1rem+var(--safe-bottom))]'
        : 'md:hidden fixed z-30 inset-x-0 bottom-0 flex justify-center pointer-events-none transition-transform duration-300 will-change-transform'}
      style={inline ? undefined : {
        bottom: 'calc(16px + var(--safe-bottom))',
        transform: hidden ? 'translateY(calc(100% + 2.5rem + var(--safe-bottom)))' : 'translateY(0)',
        transitionTimingFunction: 'var(--ease-standard)',
      }}
    >
      <FluidSegmentedControl
        options={options}
        value={activeTabKey}
        onChange={(key) => {
          const target = tabs.find((t) => t.key === key)
          if (target) target.onSelect()
        }}
        size="dock"
        variant="glass"
        iconLayout="vertical"
        className="pointer-events-auto shadow-xl"
        ariaLabel="主导航"
      />
    </div>
  )
}
