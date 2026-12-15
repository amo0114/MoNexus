import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Coins,
  Wallet,
  CalendarCheck,
  LogOut,
  Store,
  ShoppingBag,
  Sparkles,
  Settings,
  Camera,
  CheckCircle2,
  AlertCircle,
  ChevronRight,
  History,
} from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import api from '../api/client'
import { getApiErrorMessage } from '../api/error'
import { getOrders, getOrderDetail } from '../api/orders'
import { logoutCurrentSession } from '../api/auth'
import { UserOrderListItem, UserOrderDetail } from '../types/order'
import OrderDetailModal from '../components/OrderDetailModal'
import PointsHistorySheet, { type PointsHistoryItem } from '../components/PointsHistorySheet'
import { getMemberTier, getPointsHistory, type TierResponse } from '../api/points'
import { getConfigRegistry } from '../api/registry'
import { MemberTierBadge } from '../components/MemberTierBadge'
import SessionManager from '../components/auth/SessionManager'
import ProfileIdentityCard from '../components/profile/ProfileIdentityCard'
import MemberTierCard from '../components/profile/MemberTierCard'
import InviteCard from '../components/profile/InviteCard'
import ProfileOrdersPanel from '../components/profile/ProfileOrdersPanel'
import ChatBindCard from '../components/ChatBindCard'
import CheckinCard from '../components/checkin/CheckinCard'
import PushToggle from '../components/PushToggle'
import { disablePush, isPushSupported } from '../lib/webPush'
import { useCheckin } from '../hooks/useCheckin'
import { useBrowsingHistoryEntry } from '../hooks/useBrowsingHistory'
import { AuthSessionChangedError, getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from '../auth/sessionContext'
import UserAvatar from '../components/ui/UserAvatar'
import { ExperienceProgressBar } from '../components/profile/ExperienceProgressBar'
import { FluidSegmentedControl, type FluidSegmentOption } from '../components/ui/FluidSegmentedControl'
import PointCoin from '../components/ui/PointCoin'
import NexuDotIcon from '../components/ui/NexuDotIcon'
import { TIER_SEALS } from '../lib/tierSeal'
import { formatCapBpsPercent, formatCheckinLastValidDate } from '../lib/pointBuckets'
import '../styles/tierCraft.css'

type PointsHistoryState = { sessionKey: string } & (
  | { status: 'loading' }
  | { status: 'ready'; items: PointsHistoryItem[] }
  | { status: 'error'; error: string }
)

export default function ProfilePage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const historyEnabled = useAppStore(s => s.registry?.capabilities?.browsingHistory === true)
  const browsingHistoryVisible = useBrowsingHistoryEntry(currentSessionKey, historyEnabled && user?.role !== 'admin')
  const showToast = useAppStore((s) => s.showToast)
  const orderAttentionCount = useAppStore((s) => s.orderAttentionCount)

  const historyOpen = useAppStore((s) => s.pointsHistoryOpen)
  const setHistoryOpen = useAppStore((s) => s.setPointsHistoryOpen)
  const [historyState, setHistoryState] = useState<PointsHistoryState | null>(null)
  const historyRequestRef = useRef(0)
  const activeHistory = historyState?.sessionKey === currentSessionKey ? historyState : null
  const [ordersState, setOrdersState] = useState<{
    sessionKey: string
    items: UserOrderListItem[]
  } | null>(null)
  const checkinState = useCheckin()
  const hasCheckedIn = checkinState.status ? checkinState.status.hasCheckedIn : null
  const checkingIn = checkinState.busy === 'checkin'

  // 会员等级与配置统一加载
  const [tierState, setTierState] = useState<{ sessionKey: string; data: TierResponse } | null>(null)
  const [registry, setRegistry] = useState<any>(null)
  const [tierLoading, setTierLoading] = useState(true)
  const [tierErrorState, setTierErrorState] = useState<{ sessionKey: string; message: string } | null>(null)
  const [ordersErrorState, setOrdersErrorState] = useState<{ sessionKey: string; message: string } | null>(null)
  const tierData =
    currentSessionKey !== null && tierState?.sessionKey === currentSessionKey ? tierState.data : null
  const tierError =
    currentSessionKey !== null && tierErrorState?.sessionKey === currentSessionKey ? tierErrorState.message : null
  const ordersError =
    currentSessionKey !== null && ordersErrorState?.sessionKey === currentSessionKey ? ordersErrorState.message : null
  const effectiveTier = tierData?.tier ?? 'bronze'

  const [selectedOrderState, setSelectedOrderState] = useState<{
    sessionKey: string
    order: UserOrderDetail
  } | null>(null)
  const [loadingOrderState, setLoadingOrderState] = useState<{
    sessionKey: string
    orderId: number
  } | null>(null)
  const [listsLoading, setListsLoading] = useState(true)
  const [loggingOut, setLoggingOut] = useState(false)
  const orderDetailRequestRef = useRef(0)
  const ordersRequestRef = useRef(0)
  const tierRequestRef = useRef(0)

  const orders =
    currentSessionKey !== null && ordersState?.sessionKey === currentSessionKey
      ? ordersState.items
      : []
  const activeSelectedOrder =
    currentSessionKey !== null && selectedOrderState?.sessionKey === currentSessionKey
      ? selectedOrderState
      : null
  const loadingOrderId =
    currentSessionKey !== null && loadingOrderState?.sessionKey === currentSessionKey
      ? loadingOrderState.orderId
      : null

  // 订单 Tab 快速筛选状态
  const [orderFilter, setOrderFilter] = useState<'all' | 'completed' | 'pending'>('all')

  // 导航分段器 Tab: 'orders' | 'assets' | 'settings'
  const initialTab = (searchParams.get('tab') as 'orders' | 'assets' | 'settings') || 'orders'
  const [activeTab, setActiveTab] = useState<'orders' | 'assets' | 'settings'>(initialTab)

  // 联动 URL 参数
  const handleTabChange = (newTab: 'orders' | 'assets' | 'settings') => {
    setActiveTab(newTab)
    setSearchParams({ tab: newTab }, { replace: true })
  }

  const loadProfileOrders = useCallback(async (requestSessionKey: string) => {
    const reqId = ++ordersRequestRef.current
    const owns = () =>
      reqId === ordersRequestRef.current
      && getAuthSessionScopeKey(useAuthStore.getState()) === requestSessionKey
    setListsLoading(true)
    setOrdersErrorState((prev) => (prev?.sessionKey === requestSessionKey ? null : prev))
    try {
      const items = await getOrders()
      if (!owns()) return
      setOrdersState({ sessionKey: requestSessionKey, items })
      setOrdersErrorState(null)
    } catch (err) {
      if (!owns()) return
      setOrdersErrorState({
        sessionKey: requestSessionKey,
        message: getApiErrorMessage(err, '加载订单失败，请重试'),
      })
    } finally {
      if (owns()) setListsLoading(false)
    }
  }, [])

  const loadProfileTier = useCallback(async (requestSessionKey: string) => {
    const reqId = ++tierRequestRef.current
    const owns = () =>
      reqId === tierRequestRef.current
      && getAuthSessionScopeKey(useAuthStore.getState()) === requestSessionKey
    setTierLoading(true)
    setTierErrorState((prev) => (prev?.sessionKey === requestSessionKey ? null : prev))
    try {
      const [tierRes, regRes] = await Promise.allSettled([getMemberTier(), getConfigRegistry()])
      if (!owns()) return
      if (regRes.status === 'fulfilled') setRegistry(regRes.value)
      if (tierRes.status === 'fulfilled') {
        setTierState({ sessionKey: requestSessionKey, data: tierRes.value })
        setTierErrorState(null)
      } else {
        setTierErrorState({
          sessionKey: requestSessionKey,
          message: getApiErrorMessage(tierRes.reason, '暂时无法获取会员等级信息'),
        })
      }
    } finally {
      if (owns()) setTierLoading(false)
    }
  }, [])

  useEffect(() => {
    orderDetailRequestRef.current += 1
    ordersRequestRef.current += 1
    tierRequestRef.current += 1
    setSelectedOrderState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    setLoadingOrderState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    setOrdersState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    setOrdersErrorState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    setTierState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    setTierErrorState((prev) => (prev?.sessionKey === currentSessionKey ? prev : null))
    if (!currentSessionKey) {
      setListsLoading(false)
      setTierLoading(false)
      return
    }
    void loadProfileOrders(currentSessionKey)
    void loadProfileTier(currentSessionKey)
    return () => {
      ordersRequestRef.current += 1
      tierRequestRef.current += 1
    }
  }, [currentSessionKey, loadProfileOrders, loadProfileTier])

  const loadHistory = useCallback(async () => {
    if (!currentSessionKey
      || getAuthSessionScopeKey(useAuthStore.getState()) !== currentSessionKey
      || !useAppStore.getState().pointsHistoryOpen) return
    const requestId = ++historyRequestRef.current
    const ownsRequest = () => requestId === historyRequestRef.current
      && getAuthSessionScopeKey(useAuthStore.getState()) === currentSessionKey
      && useAppStore.getState().pointsHistoryOpen
    setHistoryState({ sessionKey: currentSessionKey, status: 'loading' })
    try {
      const items = await getPointsHistory()
      if (ownsRequest()) setHistoryState({ sessionKey: currentSessionKey, status: 'ready', items })
    } catch (error) {
      if (ownsRequest()) {
        setHistoryState({
          sessionKey: currentSessionKey,
          status: 'error',
          error: getApiErrorMessage(error, '无法加载积分流水，请重试'),
        })
      }
    }
  }, [currentSessionKey])

  useLayoutEffect(() => {
    if (!historyOpen || !currentSessionKey) return
    void loadHistory()
    return () => { historyRequestRef.current += 1 }
  }, [historyOpen, currentSessionKey, loadHistory])

  function closeHistory() {
    historyRequestRef.current += 1
    setHistoryState(null)
    setHistoryOpen(false)
  }

  // 机器人与推送消息里的「去领取」链接指向 /profile#checkin；卡片异步加载，手动滚动到位。
  const checkinLoaded = checkinState.status !== null
  useEffect(() => {
    if (checkinLoaded && window.location.hash === '#checkin') {
      document.getElementById('checkin')?.scrollIntoView({ block: 'start' })
    }
  }, [checkinLoaded])

  async function handleLogout() {
    if (loggingOut) return
    const logoutAuthContext = getAuthSessionContext(useAuthStore.getState())
    if (!logoutAuthContext) return
    setLoggingOut(true)
    try {
      // 退出前解绑本设备的推送订阅，避免继续收到上一个账号的提醒（尽力而为）。
      if (isPushSupported()) await disablePush().catch(() => {})
      if (!matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        return
      }
      await logoutCurrentSession(logoutAuthContext)
      if (matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        logout(logoutAuthContext)
        navigate('/login')
      }
    } catch (err: unknown) {
      if (err instanceof AuthSessionChangedError) return
      if (matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        showToast(getApiErrorMessage(err, '退出登录失败，请重试'), 'error')
      }
    } finally {
      setLoggingOut(false)
    }
  }

  async function openOrderDetail(orderId: number) {
    const requestSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (!requestSessionKey) return
    const reqId = ++orderDetailRequestRef.current
    setLoadingOrderState({ sessionKey: requestSessionKey, orderId })
    try {
      const detail = await getOrderDetail(orderId)
      if (
        reqId === orderDetailRequestRef.current
        && getAuthSessionScopeKey(useAuthStore.getState()) === requestSessionKey
      ) {
        setSelectedOrderState({ sessionKey: requestSessionKey, order: detail })
      }
    } catch (err: unknown) {
      if (
        reqId === orderDetailRequestRef.current
        && getAuthSessionScopeKey(useAuthStore.getState()) === requestSessionKey
      ) {
        showToast(getApiErrorMessage(err, '获取订单详情失败'), 'error')
      }
    } finally {
      if (reqId === orderDetailRequestRef.current) {
        setLoadingOrderState((prev) => (prev?.sessionKey === requestSessionKey ? null : prev))
      }
    }
  }

  const tabOptions: FluidSegmentOption<'orders' | 'assets' | 'settings'>[] = [
    {
      key: 'orders',
      label: '我的订单',
      icon: ShoppingBag,
      badgeCount: orderAttentionCount > 0 ? orderAttentionCount : undefined,
      testId: 'tab-profile-orders',
    },
    {
      key: 'assets',
      label: '资产权益',
      icon: Sparkles,
      testId: 'tab-profile-assets',
    },
    {
      key: 'settings',
      label: '账号设置',
      icon: Settings,
      testId: 'tab-profile-settings',
    },
  ]

  return (
    <div className="fade-in space-y-6 pb-12 sm:space-y-7">
      {/* ─────────────────────────────────────────────────────────────
          1. 顶层：一体化主身份与资产浮岛（与导航头像卡共用东方四阶器物美学）
          ───────────────────────────────────────────────────────────── */}
      <div
        className="tier-craft-surface profile-hero-craft relative overflow-hidden transition duration-300"
        data-testid="profile-hero-card"
        data-tier={effectiveTier}
      >
        {/* 宋式书画装裱内细线 */}
        {effectiveTier !== 'bronze' && <span aria-hidden="true" className="tier-craft-mount-line" />}

        {/* 高阶暗纹圆弧（泥金笺 / 青玉） */}
        {(effectiveTier === 'gold' || effectiveTier === 'platinum') && (
          <span aria-hidden="true" className="profile-hero-watermark" />
        )}

        {/* 右上角传统方印（仅非青铜展示，无多余标语） */}
        {effectiveTier !== 'bronze' && (
          <span
            aria-hidden="true"
            className="avatar-seal-mark absolute top-3.5 right-4 z-10 pointer-events-none"
            data-tier={effectiveTier}
          >
            {TIER_SEALS[effectiveTier]}
          </span>
        )}

        <div className="relative z-10 p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* 左侧：头像 + 昵称 + 邮箱 + 身份徽章 + 等级进度 */}
          <div className="lg:col-span-6 flex flex-col justify-center min-w-0">
            {/* 头像与身份基础行 */}
            <div className="flex items-start sm:items-center gap-4 sm:gap-5 min-w-0">
              <div
                className="relative group cursor-pointer shrink-0 flex items-center justify-center rounded-full profile-hero-avatar-ring transition duration-300"
                data-tier={effectiveTier}
                onClick={() => handleTabChange('settings')}
                title="前往设置修改头像"
              >
                <UserAvatar
                  userId={user?.id}
                  url={user?.avatarUrl}
                  name={user?.nickname || user?.email}
                  size={68}
                  className="transition duration-300"
                />
                <div className="absolute inset-0 rounded-full bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-white text-xs font-semibold backdrop-blur-xs">
                  <Camera className="w-5 h-5" />
                </div>
              </div>

              <div className="min-w-0 flex-1">
                {/* 昵称 + 会员徽章 + 特殊身份 */}
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <h2
                    className="text-xl sm:text-2xl font-bold font-heading tracking-tight truncate"
                    style={{ color: 'var(--tc-text)' }}
                  >
                    {user?.nickname || user?.email?.split('@')[0] || '用户'}
                  </h2>
                  {tierData && (
                    <MemberTierBadge
                      tier={tierData.tier}
                      label={tierData.label}
                      tone={tierData.tone}
                    />
                  )}
                  {user?.role === 'merchant' && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 whitespace-nowrap">
                      商家认证
                    </span>
                  )}
                  {user?.role === 'admin' && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 whitespace-nowrap">
                      管理员
                    </span>
                  )}
                </div>

                {/* 邮箱与认证徽章独立成行，告别拥挤局促 */}
                <div
                  className="flex items-center gap-2 mt-1.5 text-xs flex-wrap min-w-0"
                  style={{ color: 'var(--tc-muted)' }}
                >
                  <span className="truncate max-w-[180px] sm:max-w-none font-mono text-[11px] sm:text-xs opacity-90">
                    {user?.email || '未绑定邮箱'}
                  </span>
                  <span style={{ color: 'var(--tc-divider)' }} className="select-none">·</span>
                  {user?.emailVerified ? (
                    <span className="inline-flex items-center text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold gap-1 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full whitespace-nowrap shadow-2xs">
                      <CheckCircle2 className="w-3 h-3" /> 已验证
                    </span>
                  ) : (
                    <span className="inline-flex items-center text-amber-700 dark:text-amber-400 text-[11px] font-semibold gap-1 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full whitespace-nowrap shadow-2xs">
                      <AlertCircle className="w-3 h-3" /> 待验证
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 成长经验进度条：独立呼吸区域，舒展排版 */}
            <div className="mt-3.5 sm:mt-4 pt-1 sm:pt-0 max-w-sm w-full">
              <ExperienceProgressBar tierData={tierData} variant="compact" />
            </div>
          </div>

          {/* 右侧：通用积分 + 纽粒 双独立资产 + 核心操作栏（打卡 / 充值 / 流水） */}
          <div
            className="lg:col-span-6 flex flex-col gap-4 lg:border-l lg:pl-6 pt-4 lg:pt-0 border-t lg:border-t-0"
            style={{ borderColor: 'var(--tc-divider)' }}
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="profile-bucket-breakdown">
              <div
                className="rounded-xl border px-3.5 py-2.5 flex flex-col justify-between"
                style={{ backgroundColor: 'var(--tc-inset-bg)', borderColor: 'var(--tc-inset-border)' }}
              >
                <span
                  className="text-xs font-medium flex items-center gap-1.5"
                  style={{ color: 'var(--tc-muted)' }}
                >
                  <PointCoin className="w-3.5 h-3.5 shrink-0" /> 我的可用积分
                </span>
                <div
                  className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight mt-1 flex items-center gap-2 tabular-nums"
                  style={{ color: 'var(--tc-text)' }}
                >
                  <span>
                    {(user?.generalPoints ?? user?.points) != null
                      ? (user?.generalPoints ?? user?.points)!.toLocaleString('zh-CN')
                      : '--'}
                  </span>
                </div>
                <span className="mt-1 text-[11px]" style={{ color: 'var(--tc-muted)' }}>
                  通用积分 · 全额可用、长期有效
                </span>
              </div>

              <div
                className="rounded-xl border px-3.5 py-2.5 flex flex-col justify-between"
                style={{ backgroundColor: 'var(--tc-inset-bg)', borderColor: 'var(--tc-inset-border)' }}
                data-testid="profile-nexudot-card"
              >
                <span
                  className="text-xs font-medium flex items-center gap-1.5 text-[var(--color-primary)]"
                >
                  <NexuDotIcon size={18} /> 纽粒
                  <span className="text-[10px] font-mono opacity-75">NexuDot</span>
                </span>
                <div
                  className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight mt-1 flex items-center gap-2 tabular-nums"
                  style={{ color: 'var(--tc-text)' }}
                >
                  <span>{user?.checkinPoints != null ? user.checkinPoints.toLocaleString('zh-CN') : '0'}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                  <span style={{ color: 'var(--tc-muted)' }}>
                    签到获得，下单最高抵 {formatCapBpsPercent(user?.checkinDeductMaxBps ?? 2000)}
                  </span>
                  {(user?.expiringSoonCheckinPoints ?? 0) > 0 && (
                    <span className="text-[var(--color-warning)] font-medium">
                      近期到期 {user!.expiringSoonCheckinPoints!.toLocaleString('zh-CN')}
                      {formatCheckinLastValidDate(user!.nextCheckinExpiresAt)
                        ? `（${formatCheckinLastValidDate(user!.nextCheckinExpiresAt)} 止）`
                        : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <button
                onClick={() => void checkinState.checkin()}
                disabled={hasCheckedIn !== false || checkingIn}
                className={`max-md:min-h-10 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl font-semibold text-xs sm:text-sm shadow-xs transition cursor-pointer ${
                  hasCheckedIn === null
                    ? 'bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] opacity-60'
                    : hasCheckedIn
                    ? 'bg-[var(--tc-inset-bg)] text-[var(--tc-muted)] border border-[var(--tc-inset-border)] cursor-not-allowed'
                    : 'bg-[var(--color-primary)] text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] active:scale-95'
                }`}
              >
                <CalendarCheck className="w-4 h-4" />
                {hasCheckedIn === null ? '打卡中…' : hasCheckedIn ? '今日已打卡' : '签到打卡'}
              </button>

              <button
                type="button"
                onClick={() => navigate('/recharge')}
                data-testid="profile-recharge-entry"
                className="max-md:min-h-10 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 bg-[var(--color-primary-tint)] text-[var(--color-primary)] hover:bg-[var(--color-primary-tint-strong)] font-semibold px-4 py-2.5 rounded-xl text-xs sm:text-sm active:scale-95 cursor-pointer transition focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
              >
                <Wallet className="w-4 h-4" /> 充值
              </button>

              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="max-md:min-h-10 w-full sm:w-auto inline-flex items-center justify-center gap-1.5 bg-[var(--tc-inset-bg)] hover:bg-[var(--tc-hover-bg)] text-[var(--tc-text)] border border-[var(--tc-inset-border)] px-3.5 py-2.5 rounded-xl font-medium text-xs sm:text-sm transition cursor-pointer"
              >
                流水明细
              </button>
            </div>
          </div>
        </div>

      </div>

      {browsingHistoryVisible && (
        <Link to="/profile/browsing-history" data-testid="profile-browsing-history-entry"
          className="flex min-h-14 w-full max-w-md items-center gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 hover:border-[var(--color-primary)]">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--color-primary-tint)] text-[var(--color-primary)]">
            <History size={18} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 text-sm font-semibold">最近浏览</span>
          <ChevronRight className="text-[var(--color-text-muted)]" size={16} aria-hidden="true" />
        </Link>
      )}

      <CheckinCard state={checkinState} />

      {/* ─────────────────────────────────────────────────────────────
          2. 中层：流体分段器导航（FluidSegmentedControl 绝佳用武之地）
          ───────────────────────────────────────────────────────────── */}
      <div className="flex justify-center sm:justify-start">
        <FluidSegmentedControl
          options={tabOptions}
          value={activeTab}
          onChange={handleTabChange}
          size="md"
          variant="glass"
          fullWidth
          className="w-full sm:w-auto sm:min-w-[420px]"
          ariaLabel="个人中心模块导航"
        />
      </div>

      {/* ─────────────────────────────────────────────────────────────
          3. 底层：Tab 对应的内容面板
          ───────────────────────────────────────────────────────────── */}

      {/* TAB 1: 我的订单 (Orders) */}
      {activeTab === 'orders' && (
        <ProfileOrdersPanel
          orders={orders}
          listsLoading={listsLoading}
          error={ordersError}
          onRetry={currentSessionKey ? () => void loadProfileOrders(currentSessionKey) : undefined}
          orderFilter={orderFilter}
          onOrderFilterChange={setOrderFilter}
          loadingOrderId={loadingOrderId}
          onOpenOrderDetail={openOrderDetail}
        />
      )}

      {/* TAB 2: 资产权益 (Assets & Benefits) */}
      {activeTab === 'assets' && (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* 会员等级卡片 */}
          <MemberTierCard
            tierData={tierData}
            registry={registry}
            loading={tierLoading}
            error={tierError}
            onRetry={currentSessionKey ? () => void loadProfileTier(currentSessionKey) : undefined}
          />

          {/* 邀请返佣卡片 */}
          <InviteCard />

          {/* 现金充值与资金明细卡片 */}
          <div
            className="card h-full flex flex-col justify-between gap-4"
            data-testid="profile-recharge-history"
          >
            <div>
              <div className="flex items-start sm:items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 shrink-0 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-xl flex items-center justify-center">
                    <Wallet className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-heading font-bold text-sm sm:text-base text-[var(--color-text)]">
                      现金充值与资金明细
                    </h4>
                    <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                      查看到账时间、支付方式与退款状态
                    </p>
                  </div>
                </div>
                <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/20 shrink-0">
                  极速到账
                </span>
              </div>

              <div className="space-y-3 text-xs text-[var(--color-text-muted)]">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums">
                  <div className="p-3 rounded-xl bg-[var(--color-background)] border border-[color-mix(in_srgb,var(--color-border)_60%,transparent)] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-text)]">
                        <PointCoin className="w-4 h-4 shrink-0" />
                        通用积分
                      </span>
                      <span className="font-heading font-extrabold text-lg text-[var(--color-text)]">
                        {(user?.generalPoints ?? user?.points ?? 0).toLocaleString('zh-CN')}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      全额可用 · 长期有效（充值、注册与邀请奖励）
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[var(--color-primary-tint)] border border-[color-mix(in_srgb,var(--color-primary)_25%,transparent)] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-primary)]">
                        <NexuDotIcon size={20} />
                        纽粒 <span className="text-[10px] font-mono opacity-75">NexuDot</span>
                      </span>
                      <span className="font-heading font-extrabold text-lg text-[var(--color-text)]">
                        {(user?.checkinPoints ?? 0).toLocaleString('zh-CN')}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      纽粒 · 签到获得，下单最高抵 {formatCapBpsPercent(user?.checkinDeductMaxBps ?? 2000)}
                      {(user?.expiringSoonCheckinPoints ?? 0) > 0 && (
                        <span className="ml-1.5 text-[var(--color-warning)] font-medium">
                          · 近期到期 {user!.expiringSoonCheckinPoints!.toLocaleString('zh-CN')}
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="px-1 text-[11px] flex items-center justify-between text-[var(--color-text-muted)]">
                  <span>1 纽粒 = 1 积分；当前可用资产合计 {(user?.points ?? 0).toLocaleString('zh-CN')}。</span>
                  <Link to="/points-rules" className="text-[var(--color-primary)] hover:underline shrink-0 ml-2">
                    积分规则
                  </Link>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-[color-mix(in_srgb,var(--color-border)_60%,transparent)] flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="btn-secondary text-xs px-3.5 py-2 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <PointCoin className="w-3.5 h-3.5" />
                积分流水
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate('/recharge?history=1')}
                  className="btn-secondary text-xs px-3.5 py-2 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  充值记录
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/recharge')}
                  className="btn-primary text-xs px-3.5 py-2 inline-flex items-center gap-1.5 cursor-pointer bg-gradient-to-r from-amber-500 to-amber-600 text-white hover:from-amber-600 hover:to-amber-700 shadow-2xs"
                >
                  <Wallet className="w-3.5 h-3.5" />
                  立即充值
                </button>
              </div>
            </div>
          </div>

          {/* 商家合作与服务中心卡片 */}
          <div className="card h-full flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-start sm:items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 shrink-0 bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] rounded-xl flex items-center justify-center">
                    <Store className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-heading font-bold text-sm sm:text-base text-[var(--color-text)]">
                      {user?.role === 'merchant' || user?.merchant?.status === 'active'
                        ? '商家经营管理中心'
                        : '成为入驻商家'}
                    </h4>
                    <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                      {user?.role === 'merchant' || user?.merchant?.status === 'active'
                        ? '管理在售数字化资源、卡密库存与核销结算'
                        : user?.merchant?.status === 'pending'
                        ? '入驻申请正在审核中，审核人员将尽快处理'
                        : user?.merchant?.status === 'rejected'
                        ? '审核材料不符合要求，可重新修改并提交'
                        : '上架卡密与数字资源，享受自动化履约与现金分润'}
                    </p>
                  </div>
                </div>

                <span
                  className={`text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0 ${
                    user?.role === 'merchant' || user?.merchant?.status === 'active'
                      ? 'text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]'
                      : user?.merchant?.status === 'pending'
                      ? 'text-amber-600 bg-amber-500/10 border-amber-500/20'
                      : 'text-[var(--color-text-muted)] bg-[var(--color-background)] border-[color-mix(in_srgb,var(--color-border)_60%,transparent)]'
                  }`}
                >
                  {user?.role === 'merchant' || user?.merchant?.status === 'active'
                    ? '已认证商家'
                    : user?.merchant?.status === 'pending'
                    ? '审核中'
                    : user?.merchant?.status === 'rejected'
                    ? '未通过'
                    : '开放申请中'}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-[var(--color-background)] border border-[color-mix(in_srgb,var(--color-border)_50%,transparent)] text-xs text-[var(--color-text-muted)] flex items-center justify-between">
                <span>平台合作支持</span>
                <span className="font-medium text-[var(--color-text)]">
                  {user?.role === 'merchant' || user?.merchant?.status === 'active'
                    ? '自动卡密发放 · 实时经营对账'
                    : '0 门槛开店 · 极速审核入驻'}
                </span>
              </div>
            </div>

            <div className="pt-3 border-t border-[color-mix(in_srgb,var(--color-border)_60%,transparent)] flex items-center justify-end gap-2">
              {user?.role === 'merchant' || user?.merchant?.status === 'active' ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/merchant/dashboard')}
                    className="btn-secondary text-xs px-3.5 py-2 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    经营看板
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/merchant/dashboard')}
                    className="btn-primary text-xs px-4 py-2 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    进入商家后台 <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('/merchant/apply')}
                  className="btn-primary text-xs px-4 py-2 inline-flex items-center gap-1.5 cursor-pointer w-full sm:w-auto"
                >
                  {user?.merchant?.status ? '查看申请进度' : '立即申请入驻'} <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: 账号设置 (Account Settings & Security) */}
      {activeTab === 'settings' && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
            {/* 个人资料与安全凭证（头像、昵称、邮箱、密码） */}
            <ProfileIdentityCard />

            <div className="space-y-5 min-w-0">
              {/* 第三方消息通知绑定（QQ 机器人） */}
              <ChatBindCard />

              {/* 浏览器推送（SPEC-ENGAGE-001） */}
              <PushToggle />

              {/* 登录设备管理 */}
              <SessionManager />
            </div>
          </div>

          {/* 退出账号按钮 */}
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={loggingOut}
              data-testid="profile-logout"
              className="cursor-pointer text-[color-mix(in_srgb,var(--color-danger)_80%,transparent)] hover:text-[var(--color-danger)] font-semibold flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] transition text-sm shadow-2xs disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" /> {loggingOut ? '退出中…' : '退出当前登录账号'}
            </button>
          </div>
        </div>
      )}

      {/* 积分流水明细 Sheet */}
      {historyOpen && currentSessionKey && (
        <PointsHistorySheet
          key={currentSessionKey}
          open
          onOpenChange={open => { if (!open) closeHistory() }}
          items={activeHistory?.status === 'ready' ? activeHistory.items : []}
          loading={!activeHistory || activeHistory.status === 'loading'}
          error={activeHistory?.status === 'error' ? activeHistory.error : undefined}
          onRetry={loadHistory}
        />
      )}

      {/* 订单发货内容详情弹窗 */}
      {activeSelectedOrder && (
        <OrderDetailModal
          key={`${activeSelectedOrder.sessionKey}:${activeSelectedOrder.order.id}`}
          ownerSessionKey={activeSelectedOrder.sessionKey}
          order={activeSelectedOrder.order}
          onClose={() => {
            orderDetailRequestRef.current += 1
            setSelectedOrderState(null)
            setLoadingOrderState(null)
          }}
          onUpdated={() => {
            const refreshSessionKey = activeSelectedOrder.sessionKey
            getOrders()
              .then((items) => {
                if (getAuthSessionScopeKey(useAuthStore.getState()) === refreshSessionKey) {
                  setOrdersState({ sessionKey: refreshSessionKey, items })
                }
              })
              .catch(() => {})
          }}
        />
      )}
    </div>
  )
}
