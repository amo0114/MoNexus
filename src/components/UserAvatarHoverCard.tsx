import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ChevronDown,
  ChevronRight,
  Coins,
  Headset,
  Loader2,
  LogOut,
  MessagesSquare,
  RefreshCw,
  User,
} from 'lucide-react'
import UserAvatar from './ui/UserAvatar'
import RegistryPill from './ui/RegistryPill'
import PointCoin from './ui/PointCoin'
import NexuDotIcon from './ui/NexuDotIcon'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { useCheckin } from '../hooks/useCheckin'
import { useIsMobileViewport } from '../hooks/useMediaQuery'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { hasStreakDetails } from '../api/checkin'
import { getOrders } from '../api/orders'
import { getMemberTier, getPointsHistory, type TierResponse } from '../api/points'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { logoutCurrentSession } from '../api/auth'
import { getApiErrorMessage } from '../api/error'
import { disablePush, isPushSupported } from '../lib/webPush'
import {
  AuthSessionChangedError,
  getAuthSessionContext,
  getAuthSessionScopeKey,
  matchesAuthSessionContext,
} from '../auth/sessionContext'
import { computeTierProgress } from '../lib/tierProgress'
import { formatCapBpsPercent } from '../lib/pointBuckets'
import { formatPointLogAmount, pointLogVisual } from '../utils/pointLogDisplay'
import { formatDateTime } from '../utils/datetime'
import type { PointsHistoryItem } from './PointsHistorySheet'
import type { AuthUser } from '../types/merchant'
import type { UserOrderListItem } from '../types/order'
import { TIER_SEALS } from '../lib/tierSeal'
import '../styles/tierCraft.css'
import './UserAvatarHoverCard.css'

const OPEN_DELAY_MS = 100
const CLOSE_DELAY_MS = 180

type PreviewKey = 'orders' | 'points' | null
type OpenSource = 'hover' | 'focus' | 'touch' | null

interface ScopedResource<T> {
  sessionKey: string
  data: T | null
  loading: boolean
  failed: boolean
  loaded: boolean
  dirty: boolean
}

interface RequestTracker {
  seq: number
  inFlight: boolean
  sessionKey: string
  invalidatedDuringFlight: boolean
}

function createInitialResource<T>(sessionKey: string): ScopedResource<T> {
  return {
    sessionKey,
    data: null,
    loading: false,
    failed: false,
    loaded: false,
    dirty: false,
  }
}

function getRoleLabel(user: AuthUser): string {
  if (user.role === 'admin') return '平台管理员'
  if (hasMerchantCapability(user, 'history.read')) {
    return user.merchant?.name ? `商家 · ${user.merchant.name}` : '认证商家'
  }
  return '正式会员'
}

/**
 * Refined Eastern-Craft Avatar Hover Card (素笺 / 影青冷银 / 泥金鎏金 / 黛玉黑金):
 * stationary navbar trigger (zero click-miss or pill overlap), embedded top VIP pass
 * inside a theme-native shell, in-card expandable previews (zero flyout hijacking),
 * full touch/keyboard/ThemeMenu coordination, and session-scoped freshness.
 */
export default function UserAvatarHoverCard({ user }: { user: AuthUser }) {
  const navigate = useNavigate()
  const logout = useAuthStore((s) => s.logout)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const authSessionScopeKey = useAuthStore(getAuthSessionScopeKey)
  const effectiveSessionKey = authSessionScopeKey ?? `fallback:${authEpoch}:${user.id}`

  const activeNavbarPopover = useAppStore((s) => s.activeNavbarPopover)
  const setActiveNavbarPopover = useAppStore((s) => s.setActiveNavbarPopover)
  const orderAttentionCount = useAppStore((s) => s.orderAttentionCount)
  const setPointsHistoryOpen = useAppStore((s) => s.setPointsHistoryOpen)
  const setCheckinModalOpen = useAppStore((s) => s.setCheckinModalOpen)
  const isMobileViewport = useIsMobileViewport()
  const checkinState = useCheckin({ enabled: false })

  const open = !isMobileViewport && activeNavbarPopover === 'avatar'
  const [pendingHoverOpen, setPendingHoverOpen] = useState(false)
  const [activePreview, setActivePreview] = useState<PreviewKey>(null)
  const [loggingOut, setLoggingOut] = useState(false)

  const [tierState, setTierState] = useState<ScopedResource<TierResponse>>(
    () => createInitialResource(effectiveSessionKey),
  )
  const [ordersState, setOrdersState] = useState<ScopedResource<UserOrderListItem[]>>(
    () => createInitialResource(effectiveSessionKey),
  )
  const [pointsState, setPointsState] = useState<ScopedResource<PointsHistoryItem[]>>(
    () => createInitialResource(effectiveSessionKey),
  )

  const panelId = useId()
  const ordersPreviewId = useId()
  const pointsPreviewId = useId()

  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const openSourceRef = useRef<OpenSource>(null)
  const lastPointerTypeRef = useRef<string>('')
  const wasOpenBeforePointerDownRef = useRef(false)
  const suppressNextFocusOpenRef = useRef(false)

  const sessionKeyRef = useRef(effectiveSessionKey)
  sessionKeyRef.current = effectiveSessionKey

  const openRef = useRef(open)
  openRef.current = open
  const activePreviewRef = useRef(activePreview)
  activePreviewRef.current = activePreview

  const tierReqRef = useRef<RequestTracker>({ seq: 0, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false })
  const ordersReqRef = useRef<RequestTracker>({ seq: 0, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false })
  const pointsReqRef = useRef<RequestTracker>({ seq: 0, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false })

  const prevSessionForInvalidationRef = useRef(effectiveSessionKey)
  const prevPointsRef = useRef(user.points)
  const prevOrderAttentionRef = useRef(orderAttentionCount)
  const wasOpenRef = useRef(open)

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    setPendingHoverOpen(false)
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const clearTimers = useCallback(() => {
    clearOpenTimer()
    clearCloseTimer()
  }, [clearCloseTimer, clearOpenTimer])

  const openCard = useCallback((source: Exclude<OpenSource, null>) => {
    clearTimers()
    openSourceRef.current = source
    setActiveNavbarPopover('avatar')
  }, [clearTimers, setActiveNavbarPopover])

  const closeCard = useCallback((options?: { restoreFocus?: boolean }) => {
    const focusWasInsidePanel = Boolean(panelRef.current?.contains(document.activeElement))
    clearTimers()
    openSourceRef.current = null
    setActivePreview(null)
    if (useAppStore.getState().activeNavbarPopover === 'avatar') {
      setActiveNavbarPopover(null)
    }
    if (options?.restoreFocus && focusWasInsidePanel && triggerRef.current && document.activeElement !== triggerRef.current) {
      suppressNextFocusOpenRef.current = true
      triggerRef.current.focus()
      suppressNextFocusOpenRef.current = false
    }
  }, [clearTimers, setActiveNavbarPopover])

  const fetchTier = useCallback((force = false) => {
    const key = sessionKeyRef.current
    const tracker = tierReqRef.current
    if (!force && tracker.inFlight && tracker.sessionKey === key) return

    const seq = ++tracker.seq
    tracker.inFlight = true
    tracker.sessionKey = key
    tracker.invalidatedDuringFlight = false

    setTierState((prev) => ({
      ...(prev.sessionKey === key ? prev : createInitialResource<TierResponse>(key)),
      sessionKey: key,
      loading: true,
      failed: false,
      dirty: false,
    }))

    getMemberTier()
      .then((data) => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current
        const valid = data && typeof data.tier === 'string' ? data : null
        setTierState({
          sessionKey: key,
          data: valid,
          loading: false,
          failed: false,
          loaded: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        })
        if (shouldRefetchNow) {
          fetchTier(true)
        }
      })
      .catch(() => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current
        setTierState((prev) => ({
          ...(prev.sessionKey === key ? prev : createInitialResource<TierResponse>(key)),
          sessionKey: key,
          loading: false,
          failed: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        }))
        if (shouldRefetchNow) {
          fetchTier(true)
        }
      })
      .finally(() => {
        if (tracker.seq === seq && tracker.sessionKey === key) {
          tracker.inFlight = false
        }
      })
  }, [])

  const fetchOrders = useCallback((force = false) => {
    const key = sessionKeyRef.current
    const tracker = ordersReqRef.current
    if (!force && tracker.inFlight && tracker.sessionKey === key) return

    const seq = ++tracker.seq
    tracker.inFlight = true
    tracker.sessionKey = key
    tracker.invalidatedDuringFlight = false

    setOrdersState((prev) => ({
      ...(prev.sessionKey === key ? prev : createInitialResource<UserOrderListItem[]>(key)),
      sessionKey: key,
      loading: true,
      failed: false,
      dirty: false,
    }))

    getOrders({ page: 1, pageSize: 3 })
      .then((items) => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current && activePreviewRef.current === 'orders'
        setOrdersState({
          sessionKey: key,
          data: Array.isArray(items) ? items.slice(0, 3) : [],
          loading: false,
          failed: false,
          loaded: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        })
        if (shouldRefetchNow) {
          fetchOrders(true)
        }
      })
      .catch(() => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current && activePreviewRef.current === 'orders'
        setOrdersState((prev) => ({
          ...(prev.sessionKey === key ? prev : createInitialResource<UserOrderListItem[]>(key)),
          sessionKey: key,
          loading: false,
          failed: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        }))
        if (shouldRefetchNow) {
          fetchOrders(true)
        }
      })
      .finally(() => {
        if (tracker.seq === seq && tracker.sessionKey === key) {
          tracker.inFlight = false
        }
      })
  }, [])

  const fetchPoints = useCallback((force = false) => {
    const key = sessionKeyRef.current
    const tracker = pointsReqRef.current
    if (!force && tracker.inFlight && tracker.sessionKey === key) return

    const seq = ++tracker.seq
    tracker.inFlight = true
    tracker.sessionKey = key
    tracker.invalidatedDuringFlight = false

    setPointsState((prev) => ({
      ...(prev.sessionKey === key ? prev : createInitialResource<PointsHistoryItem[]>(key)),
      sessionKey: key,
      loading: true,
      failed: false,
      dirty: false,
    }))

    getPointsHistory()
      .then((data) => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current && activePreviewRef.current === 'points'
        setPointsState({
          sessionKey: key,
          data: Array.isArray(data) ? data.slice(0, 4) : [],
          loading: false,
          failed: false,
          loaded: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        })
        if (shouldRefetchNow) {
          fetchPoints(true)
        }
      })
      .catch(() => {
        if (tracker.seq !== seq || sessionKeyRef.current !== key) return
        const needsFollowUp = tracker.invalidatedDuringFlight
        tracker.invalidatedDuringFlight = false
        tracker.inFlight = false
        const shouldRefetchNow = needsFollowUp && openRef.current && activePreviewRef.current === 'points'
        setPointsState((prev) => ({
          ...(prev.sessionKey === key ? prev : createInitialResource<PointsHistoryItem[]>(key)),
          sessionKey: key,
          loading: false,
          failed: true,
          dirty: needsFollowUp && !shouldRefetchNow,
        }))
        if (shouldRefetchNow) {
          fetchPoints(true)
        }
      })
      .finally(() => {
        if (tracker.seq === seq && tracker.sessionKey === key) {
          tracker.inFlight = false
        }
      })
  }, [])

  const markOrdersDirty = useCallback(() => {
    const key = sessionKeyRef.current
    const tracker = ordersReqRef.current
    if (tracker.inFlight && tracker.sessionKey === key) {
      tracker.invalidatedDuringFlight = true
      return
    }
    if (openRef.current && activePreviewRef.current === 'orders') {
      fetchOrders(false)
      return
    }
    setOrdersState((prev) => (prev.sessionKey === key && (prev.loaded || prev.failed) ? { ...prev, dirty: true } : prev))
  }, [fetchOrders])

  const markPointsDirty = useCallback(() => {
    const key = sessionKeyRef.current
    const tracker = pointsReqRef.current
    if (tracker.inFlight && tracker.sessionKey === key) {
      tracker.invalidatedDuringFlight = true
      return
    }
    if (openRef.current && activePreviewRef.current === 'points') {
      fetchPoints(false)
      return
    }
    setPointsState((prev) => (prev.sessionKey === key && (prev.loaded || prev.failed) ? { ...prev, dirty: true } : prev))
  }, [fetchPoints])

  const markTierDirty = useCallback(() => {
    const key = sessionKeyRef.current
    const tracker = tierReqRef.current
    if (tracker.inFlight && tracker.sessionKey === key) {
      tracker.invalidatedDuringFlight = true
      return
    }
    if (openRef.current) {
      fetchTier(false)
      return
    }
    setTierState((prev) => (prev.sessionKey === key && (prev.loaded || prev.failed) ? { ...prev, dirty: true } : prev))
  }, [fetchTier])

  // Reset all scoped state and request trackers on identity/session change (including same-user session swap).
  useEffect(() => {
    tierReqRef.current = { seq: tierReqRef.current.seq + 1, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false }
    ordersReqRef.current = { seq: ordersReqRef.current.seq + 1, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false }
    pointsReqRef.current = { seq: pointsReqRef.current.seq + 1, inFlight: false, sessionKey: effectiveSessionKey, invalidatedDuringFlight: false }

    setActivePreview(null)
    setTierState(createInitialResource(effectiveSessionKey))
    setOrdersState(createInitialResource(effectiveSessionKey))
    setPointsState(createInitialResource(effectiveSessionKey))

    prevSessionForInvalidationRef.current = effectiveSessionKey
    prevPointsRef.current = user.points
    prevOrderAttentionRef.current = orderAttentionCount

    fetchTier(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally scoped to session identity changes
  }, [effectiveSessionKey, fetchTier])

  // Clear popover ownership on unmount or viewport drop below md.
  useEffect(() => () => {
    clearTimers()
    if (useAppStore.getState().activeNavbarPopover === 'avatar') {
      useAppStore.getState().setActiveNavbarPopover(null)
    }
  }, [clearTimers])

  useEffect(() => {
    if (!isMobileViewport) return
    closeCard()
  }, [closeCard, isMobileViewport])

  // When card transitions closed, clear timers/preview and mark loaded previews dirty so reopening stays fresh.
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open

    if (!open) {
      clearTimers()
      openSourceRef.current = null
      setActivePreview(null)
      if (wasOpen) {
        const key = sessionKeyRef.current
        if (ordersReqRef.current.inFlight && ordersReqRef.current.sessionKey === key) {
          ordersReqRef.current.invalidatedDuringFlight = true
        }
        if (pointsReqRef.current.inFlight && pointsReqRef.current.sessionKey === key) {
          pointsReqRef.current.invalidatedDuringFlight = true
        }
        setOrdersState((prev) => (prev.sessionKey === key && (prev.loaded || prev.failed) ? { ...prev, dirty: true } : prev))
        setPointsState((prev) => (prev.sessionKey === key && (prev.loaded || prev.failed) ? { ...prev, dirty: true } : prev))
      }
      return
    }

    // Reopening while tier was marked dirty refreshes tier silently.
    if (tierState.sessionKey === effectiveSessionKey && tierState.dirty) {
      fetchTier(false)
    }
  }, [clearTimers, effectiveSessionKey, fetchTier, open, tierState.dirty, tierState.sessionKey])

  // Global Escape + outside pointerdown while open OR waiting on hover-open delay.
  useEffect(() => {
    if (!open && !pendingHoverOpen) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeCard({ restoreFocus: open })
      }
    }
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) {
        closeCard()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [closeCard, open, pendingHoverOpen])

  // Invalidate points & tier when user.points changes within the same session.
  useEffect(() => {
    if (prevSessionForInvalidationRef.current !== effectiveSessionKey) return
    if (prevPointsRef.current === user.points) return
    prevPointsRef.current = user.points
    markPointsDirty()
    markTierDirty()
  }, [effectiveSessionKey, markPointsDirty, markTierDirty, user.points])

  // Invalidate orders preview when orderAttentionCount changes within the same session.
  useEffect(() => {
    if (prevSessionForInvalidationRef.current !== effectiveSessionKey) return
    if (prevOrderAttentionRef.current === orderAttentionCount) return
    prevOrderAttentionRef.current = orderAttentionCount
    markOrdersDirty()
  }, [effectiveSessionKey, markOrdersDirty, orderAttentionCount])

  // Realtime & foreground visibility invalidations (coalesced, deferred when collapsed).
  useNotificationInvalidation('buyer.orders', markOrdersDirty)
  useNotificationInvalidation('all.visible', () => {
    markOrdersDirty()
    markPointsDirty()
    markTierDirty()
  })

  // Lazy-load or refresh in-card previews only when expanded.
  useEffect(() => {
    if (!open || activePreview !== 'orders') return
    const scoped = ordersState.sessionKey === effectiveSessionKey ? ordersState : null
    if (!scoped || (!scoped.loaded && !scoped.loading && !scoped.failed) || scoped.dirty) {
      fetchOrders(false)
    }
  }, [activePreview, effectiveSessionKey, fetchOrders, open, ordersState])

  useEffect(() => {
    if (!open || activePreview !== 'points') return
    const scoped = pointsState.sessionKey === effectiveSessionKey ? pointsState : null
    if (!scoped || (!scoped.loaded && !scoped.loading && !scoped.failed) || scoped.dirty) {
      fetchPoints(false)
    }
  }, [activePreview, effectiveSessionKey, fetchPoints, open, pointsState])

  function scheduleHoverOpen() {
    if (lastPointerTypeRef.current === 'touch') return
    // Respect an explicitly opened ThemeMenu: passive hover over the avatar must not steal focus or close it.
    if (useAppStore.getState().activeNavbarPopover === 'theme') return
    clearCloseTimer()
    if (open) return
    clearOpenTimer()
    setPendingHoverOpen(true)
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null
      setPendingHoverOpen(false)
      if (useAppStore.getState().activeNavbarPopover === 'theme') return
      openCard('hover')
    }, OPEN_DELAY_MS)
  }

  function scheduleHoverClose() {
    clearOpenTimer()
    if (!open) return
    if (openSourceRef.current === 'touch') return
    if (panelRef.current?.contains(document.activeElement)) return
    clearCloseTimer()
    closeTimerRef.current = setTimeout(() => {
      if (panelRef.current?.contains(document.activeElement)) return
      closeCard()
    }, CLOSE_DELAY_MS)
  }

  function handleTriggerPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    lastPointerTypeRef.current = e.pointerType || ''
    wasOpenBeforePointerDownRef.current = open
    if (e.pointerType === 'touch') {
      clearTimers()
    }
  }

  function handleTriggerTouchStart() {
    if (lastPointerTypeRef.current !== 'touch') {
      lastPointerTypeRef.current = 'touch'
      wasOpenBeforePointerDownRef.current = open
      clearTimers()
    }
  }

  function handleTriggerTouchCancel() {
    if (lastPointerTypeRef.current === 'touch') {
      lastPointerTypeRef.current = ''
      wasOpenBeforePointerDownRef.current = false
    }
  }

  function handleTriggerClick(e: React.MouseEvent<HTMLButtonElement>) {
    const pointerType = lastPointerTypeRef.current
    lastPointerTypeRef.current = ''
    if (pointerType === 'touch' && !wasOpenBeforePointerDownRef.current) {
      e.preventDefault()
      openCard('touch')
      return
    }
    go('/profile')
  }

  function togglePreview(next: Exclude<PreviewKey, null>) {
    setActivePreview((current) => (current === next ? null : next))
  }

  function go(path: string, after?: () => void) {
    closeCard()
    navigate(path)
    after?.()
  }

  function handleCheckinStatClick() {
    if (checkinState.busy) return
    if (checkinState.loadFailed) {
      void checkinState.refresh()
      return
    }
    const status = checkinState.status
    const claimableCount = hasStreakDetails(status) ? status.claimable.length : 0
    if (claimableCount > 0) {
      closeCard()
      setCheckinModalOpen(true)
      return
    }
    if (status && !status.hasCheckedIn) {
      void checkinState.checkin()
      return
    }
    closeCard()
    setCheckinModalOpen(true)
  }

  async function handleLogout() {
    if (loggingOut) return
    const logoutAuthContext = getAuthSessionContext(useAuthStore.getState())
    if (!logoutAuthContext) return
    setLoggingOut(true)
    try {
      if (isPushSupported()) await disablePush().catch(() => {})
      if (!matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        return
      }
      await logoutCurrentSession(logoutAuthContext)
      if (matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        closeCard()
        logout(logoutAuthContext)
        navigate('/login')
      }
    } catch (err: unknown) {
      if (err instanceof AuthSessionChangedError) return
      if (matchesAuthSessionContext(logoutAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        useAppStore.getState().showToast(getApiErrorMessage(err, '退出登录失败，请重试'), 'error')
      }
    } finally {
      setLoggingOut(false)
    }
  }

  const scopedTier = tierState.sessionKey === effectiveSessionKey
    ? tierState
    : createInitialResource<TierResponse>(effectiveSessionKey)
  const scopedOrders = ordersState.sessionKey === effectiveSessionKey
    ? ordersState
    : createInitialResource<UserOrderListItem[]>(effectiveSessionKey)
  const scopedPoints = pointsState.sessionKey === effectiveSessionKey
    ? pointsState
    : createInitialResource<PointsHistoryItem[]>(effectiveSessionKey)

  const tierData = scopedTier.data
  const tier: TierResponse['tier'] = tierData?.tier ?? 'bronze'
  const seal = TIER_SEALS[tier]
  const bonusPct = tierData ? Math.round(tierData.bonusBps / 100) : 0
  const tierProgress = computeTierProgress(tierData)

  const displayName = user.nickname?.trim() || user.email.split('@')[0] || '用户'
  const roleLabel = getRoleLabel(user)
  const showCheckin = user.role !== 'admin'
  const checkinStatus = checkinState.status
  const checkinClaimableCount = hasStreakDetails(checkinStatus) ? checkinStatus.claimable.length : 0
  const checkinStreak = hasStreakDetails(checkinStatus) ? checkinStatus.streak : 0
  const hasCheckedIn = Boolean(checkinStatus?.hasCheckedIn)
  const checkinBusy = Boolean(checkinState.busy)
  const activeOrders = orderAttentionCount > 0 ? orderAttentionCount : 0

  const checkinTileDisplay = (() => {
    if (checkinBusy) {
      return { value: '签到中', label: '请稍候', color: 'var(--ac-muted)' }
    }
    if (checkinState.loadFailed) {
      return { value: '重试', label: '状态同步失败', color: 'var(--ac-danger-text)' }
    }
    if (!checkinStatus) {
      return { value: '同步中', label: '每日签到', color: 'var(--ac-muted)' }
    }
    if (checkinClaimableCount > 0) {
      return { value: '领奖', label: `${checkinClaimableCount}项待领`, color: 'var(--ac-action)' }
    }
    if (hasCheckedIn) {
      return {
        value: checkinStreak > 0 ? `${checkinStreak}天` : '已签',
        label: checkinStreak > 0 ? '连续签到' : '今日已签',
        color: 'var(--ac-points)',
      }
    }
    return { value: '待签', label: '每日签到', color: 'var(--ac-action)' }
  })()

  return (
    <div
      ref={rootRef}
      className="hidden md:flex items-center ml-1 relative"
      onPointerEnter={(e) => {
        if (e.pointerType && e.pointerType !== 'touch') {
          lastPointerTypeRef.current = e.pointerType
        }
      }}
      onMouseEnter={scheduleHoverOpen}
      onMouseLeave={scheduleHoverClose}
      onFocus={() => {
        if (suppressNextFocusOpenRef.current) {
          suppressNextFocusOpenRef.current = false
          return
        }
        clearCloseTimer()
        if (!open) {
          openCard('focus')
        }
      }}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
          closeCard()
        }
      }}
    >
      {/* Stationary navbar trigger: never flies away or collides with adjacent pills */}
      <button
        ref={triggerRef}
        type="button"
        onPointerDown={handleTriggerPointerDown}
        onPointerCancel={handleTriggerTouchCancel}
        onTouchStart={handleTriggerTouchStart}
        onTouchCancel={handleTriggerTouchCancel}
        onClick={handleTriggerClick}
        aria-label="个人中心"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-testid="navbar-avatar-trigger"
        data-tier={tier}
        data-open={open ? 'true' : 'false'}
        className="avatar-trigger-btn relative z-40 flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
      >
        <span className="avatar-prestige-frame" data-tier={tier}>
          <span aria-hidden="true" className="avatar-prestige-ring" />
          <UserAvatar
            userId={user.id}
            url={user.avatarUrl}
            name={user.nickname || user.email}
            size={42}
            className="relative z-[1] border-2 border-[var(--color-surface)] shadow-sm"
          />
          {tier !== 'bronze' && (
            <span aria-hidden="true" className="avatar-seal-pip" data-tier={tier}>
              {seal}
            </span>
          )}
        </span>
      </button>

      {/* Hover Card popover + invisible top hover bridge (pt-2.5) */}
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="账户信息概览"
          data-testid="avatar-hover-card"
          data-tier={tier}
          className="absolute right-0 top-full z-50 pt-2.5 w-[312px] max-w-[calc(100vw-1.5rem)]"
        >
          {/* Theme-native shell ("上卡下栏"): physical VIP pass on top, clean site-theme actions below */}
          <div className="menu-pop avatar-card-shell overflow-hidden" data-tier={tier}>
            <div className="avatar-card-scroll max-h-[calc(100dvh-5.5rem)] overflow-y-auto overscroll-contain">
              {/* Top Embedded VIP Pass (素笺 / 影青冷银 / 泥金鎏金 / 黛玉黑金) */}
              <div className="avatar-pass-wrap">
                <div className="avatar-vip-pass" data-tier={tier} data-testid="avatar-vip-pass">
                  {(tier === 'gold' || tier === 'platinum') && (
                    <span
                      aria-hidden="true"
                      className="avatar-card-watermark"
                      style={{ color: 'var(--ac-pass-accent)' }}
                    />
                  )}

                  <div className="relative z-[1] flex items-center gap-3">
                    <span className="avatar-prestige-frame avatar-card-portrait shrink-0" data-tier={tier}>
                      <span aria-hidden="true" className="avatar-prestige-ring" />
                      <UserAvatar
                        userId={user.id}
                        url={user.avatarUrl}
                        name={user.nickname || user.email}
                        size={48}
                        className="relative z-[1] avatar-pass-avatar shadow-sm"
                      />
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="font-heading text-[14.5px] font-bold truncate"
                          style={{ color: 'var(--ac-pass-text)' }}
                          title={displayName}
                        >
                          {displayName}
                        </span>

                        <span
                          className="inline-flex shrink-0 items-center"
                          title={tierData?.label}
                          aria-label={tierData?.label}
                        >
                          <span className="avatar-seal-mark" data-tier={tier}>
                            {seal}
                          </span>
                        </span>

                        {tierData && (
                          <span
                            data-testid="hover-card-tier-pill"
                            className="inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold leading-none border"
                            style={{
                              background: 'var(--ac-pass-pill-bg)',
                              borderColor: 'var(--ac-pass-pill-border)',
                              color: 'var(--ac-pass-pill-text)',
                            }}
                          >
                            {tierData.label}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex items-center gap-1.5 text-[11px] min-w-0">
                        <span className="truncate" style={{ color: 'var(--ac-pass-muted)' }} title={roleLabel}>
                          {roleLabel}
                        </span>
                        {bonusPct > 0 && (
                          <span
                            className="shrink-0 font-semibold tabular-nums"
                            style={{ color: 'var(--ac-pass-accent)' }}
                          >
                            · 签到 +{bonusPct}%
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Tier Progress inside VIP Pass (shared span formula with ExperienceProgressBar) */}
                  {tierData ? (
                    <div className="relative z-[1] mt-2.5" data-testid="hover-card-tier-progress">
                      <div className="flex items-center justify-between gap-2 text-[10.5px] tabular-nums mb-1.5">
                        <span className="font-semibold" style={{ color: 'var(--ac-pass-text)' }}>
                          累计 {tierData.lifetimeEarnedPoints.toLocaleString('zh-CN')} 积分
                        </span>
                        <span
                          className={tierProgress.isMaxTier ? 'font-semibold' : undefined}
                          style={{ color: tierProgress.isMaxTier ? 'var(--ac-pass-accent)' : 'var(--ac-pass-muted)' }}
                        >
                          {tierProgress.isMaxTier
                            ? '已达最高阶'
                            : `距${tierData.nextTierLabel ?? tierData.nextTier}还差 ${tierData.pointsToNextTier.toLocaleString('zh-CN')}`}
                        </span>
                      </div>
                      <div
                        role="progressbar"
                        aria-label="会员等级成长进度"
                        aria-valuenow={tierProgress.progressPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuetext={`${tierProgress.spokenProgress} 成长进度`}
                        className="h-[5px] w-full overflow-hidden rounded-full"
                        style={{ background: 'var(--ac-pass-track)' }}
                      >
                        <div
                          className="avatar-tier-fill h-full rounded-full transition-[width] duration-500"
                          data-tier={tier}
                          style={{ width: `${tierProgress.progressPct}%`, minWidth: tierProgress.progressPct > 0 ? '2px' : undefined }}
                        />
                      </div>
                      {scopedTier.failed && (
                        <div
                          className="mt-1.5 flex items-center justify-between gap-2 text-[11px]"
                          style={{ color: 'var(--ac-pass-muted)' }}
                          data-testid="hover-card-tier-refresh-error"
                          aria-live="polite"
                        >
                          <span>等级刷新失败</span>
                          <button
                            type="button"
                            onClick={() => fetchTier(true)}
                            data-testid="hover-card-tier-retry"
                            className="inline-flex items-center gap-1 font-semibold hover:underline cursor-pointer"
                            style={{ color: 'var(--ac-pass-accent)' }}
                          >
                            <RefreshCw className="w-3 h-3" />
                            重试
                          </button>
                        </div>
                      )}
                    </div>
                  ) : scopedTier.failed ? (
                    <div
                      className="relative z-[1] mt-2.5 flex items-center justify-between gap-2 text-[11px]"
                      style={{ color: 'var(--ac-pass-muted)' }}
                      data-testid="hover-card-tier-error"
                      aria-live="polite"
                    >
                      <span>等级信息加载失败</span>
                      <button
                        type="button"
                        onClick={() => fetchTier(true)}
                        data-testid="hover-card-tier-retry"
                        className="inline-flex items-center gap-1 font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--ac-pass-accent)' }}
                      >
                        <RefreshCw className="w-3 h-3" />
                        重试
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Dual-asset summary strip when split balances are present */}
              {user.generalPoints != null && user.checkinPoints != null && (
                <div className="px-2.5 pt-2">
                  <button
                    type="button"
                    data-active={activePreview === 'points'}
                    aria-expanded={activePreview === 'points'}
                    aria-controls={activePreview === 'points' ? pointsPreviewId : undefined}
                    onClick={() => togglePreview('points')}
                    data-testid="hover-card-stat-points"
                    className="w-full grid grid-cols-2 gap-1.5 text-left cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] rounded-xl"
                  >
                    <div className="avatar-card-stat rounded-xl px-2.5 py-2 flex flex-col">
                      <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: 'var(--ac-muted)' }}>
                        <PointCoin className="w-3 h-3 shrink-0" />
                        <span>通用积分</span>
                      </span>
                      <span className="mt-0.5 font-heading text-[15px] font-bold tabular-nums" style={{ color: 'var(--ac-points)' }}>
                        {user.generalPoints.toLocaleString('zh-CN')}
                      </span>
                    </div>
                    <div className="avatar-card-stat rounded-xl px-2.5 py-2 flex flex-col">
                      <span className="inline-flex items-center justify-between text-[10px]" style={{ color: 'var(--ac-action)' }}>
                        <span className="inline-flex items-center gap-1">
                          <NexuDotIcon size={14} />
                          <span>纽粒</span>
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`w-3 h-3 transition-transform duration-150 ${activePreview === 'points' ? 'rotate-180' : ''}`}
                        />
                      </span>
                      <span className="mt-0.5 font-heading text-[15px] font-bold tabular-nums" style={{ color: 'var(--ac-text)' }}>
                        {user.checkinPoints.toLocaleString('zh-CN')}
                      </span>
                      <span className="text-[10px] leading-tight truncate" style={{ color: 'var(--ac-muted)' }}>
                        下单最高抵 {formatCapBpsPercent(user.checkinDeductMaxBps ?? 2000)}
                      </span>
                    </div>
                  </button>
                </div>
              )}

              {/* Live stats overview (click toggles in-card preview; zero flyout hijacking) */}
              <div
                className={`grid ${
                  user.generalPoints != null && user.checkinPoints != null
                    ? (showCheckin ? 'grid-cols-2' : 'grid-cols-1')
                    : (showCheckin ? 'grid-cols-3' : 'grid-cols-2')
                } gap-1 px-2.5 py-2`}
              >
                {(user.generalPoints == null || user.checkinPoints == null) && (
                <button
                  type="button"
                  data-active={activePreview === 'points'}
                  aria-expanded={activePreview === 'points'}
                  aria-controls={activePreview === 'points' ? pointsPreviewId : undefined}
                  onClick={() => togglePreview('points')}
                  data-testid="hover-card-stat-points"
                  className="avatar-card-stat flex flex-col items-center rounded-xl py-1.5 px-1 cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <span className="font-heading text-[15px] font-bold tabular-nums" style={{ color: 'var(--ac-points)' }}>
                    {user.points != null ? user.points.toLocaleString('zh-CN') : '--'}
                  </span>
                  <span className="mt-0.5 inline-flex items-center gap-0.5 text-[11px]" style={{ color: 'var(--ac-muted)' }}>
                    <span>积分</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`w-3 h-3 transition-transform duration-150 ${activePreview === 'points' ? 'rotate-180' : ''}`}
                    />
                  </span>
                </button>
                )}

                <button
                  type="button"
                  data-active={activePreview === 'orders'}
                  aria-expanded={activePreview === 'orders'}
                  aria-controls={activePreview === 'orders' ? ordersPreviewId : undefined}
                  onClick={() => togglePreview('orders')}
                  data-testid="hover-card-stat-orders"
                  className="avatar-card-stat flex flex-col items-center rounded-xl py-1.5 px-1 cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <span
                    className="font-heading text-[15px] font-bold tabular-nums"
                    style={{ color: activeOrders > 0 ? 'var(--ac-action)' : 'var(--ac-text)' }}
                  >
                    {activeOrders}
                  </span>
                  <span className="mt-0.5 inline-flex items-center gap-0.5 text-[11px]" style={{ color: 'var(--ac-muted)' }}>
                    <span>进行中订单</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`w-3 h-3 transition-transform duration-150 ${activePreview === 'orders' ? 'rotate-180' : ''}`}
                    />
                  </span>
                </button>

                {showCheckin && (
                  <button
                    type="button"
                    disabled={checkinBusy}
                    onClick={handleCheckinStatClick}
                    data-testid="hover-card-stat-checkin"
                    className="avatar-card-stat flex flex-col items-center rounded-xl py-1.5 px-1 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                  >
                    <span
                      className="font-heading text-[15px] font-bold tabular-nums"
                      style={{ color: checkinTileDisplay.color }}
                    >
                      {checkinTileDisplay.value}
                    </span>
                    <span className="mt-0.5 text-[11px]" style={{ color: 'var(--ac-muted)' }}>
                      {checkinTileDisplay.label}
                    </span>
                  </button>
                )}
              </div>

              {/* Flat Tonal In-Card Preview Shelf (mounted only when expanded, locally scrollable) */}
              {activePreview === 'orders' && (
                <div
                  id={ordersPreviewId}
                  data-testid="hover-card-preview-orders"
                  className="avatar-card-preview px-3 py-2.5 border-t"
                  style={{ borderColor: 'var(--ac-divider)' }}
                >
                  <div className="flex items-center justify-between px-0.5 pb-2">
                    <span className="text-xs font-bold" style={{ color: 'var(--ac-text)' }}>最近订单</span>
                    <button
                      type="button"
                      onClick={() => go('/orders')}
                      className="text-[11px] font-medium hover:underline cursor-pointer"
                      style={{ color: 'var(--ac-action)' }}
                    >
                      查看全部
                    </button>
                  </div>
                  <div aria-live="polite">
                    {scopedOrders.failed && scopedOrders.loaded && (
                      <div
                        className="mb-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]"
                        style={{
                          borderColor: 'var(--ac-divider)',
                          color: 'var(--ac-muted)',
                        }}
                        data-testid="hover-card-orders-refresh-error"
                      >
                        <span>订单刷新失败</span>
                        <button
                          type="button"
                          onClick={() => fetchOrders(true)}
                          data-testid="hover-card-orders-retry"
                          className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer"
                          style={{ color: 'var(--ac-action)' }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          重试
                        </button>
                      </div>
                    )}
                    {scopedOrders.loading && !scopedOrders.loaded ? (
                      <div className="py-4 flex items-center justify-center gap-1.5 text-xs" style={{ color: 'var(--ac-muted)' }}>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>加载中…</span>
                      </div>
                    ) : scopedOrders.failed && !scopedOrders.loaded ? (
                      <div className="py-3 flex flex-col items-center gap-2 text-center">
                        <p className="text-xs" style={{ color: 'var(--ac-muted)' }}>订单预览加载失败</p>
                        <button
                          type="button"
                          onClick={() => fetchOrders(true)}
                          data-testid="hover-card-orders-retry"
                          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                          style={{
                            borderColor: 'var(--ac-divider)',
                            color: 'var(--ac-action)',
                          }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          重试
                        </button>
                      </div>
                    ) : !scopedOrders.data || scopedOrders.data.length === 0 ? (
                      <p className="py-3 text-center text-xs" style={{ color: 'var(--ac-muted)' }}>暂无订单记录</p>
                    ) : (
                      <div className="avatar-card-preview-list max-h-[208px] overflow-y-auto overscroll-contain space-y-1.5 pr-0.5">
                        {scopedOrders.data.map((order) => (
                          <button
                            key={order.id}
                            type="button"
                            onClick={() => go(`/orders?focus=${order.id}`)}
                            data-testid={`hover-card-order-item-${order.id}`}
                            className="avatar-card-preview-item w-full rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold truncate" style={{ color: 'var(--ac-text)' }}>
                                {order.product?.name ?? `订单 #${order.id}`}
                              </span>
                              <RegistryPill value={order.status} category="orderStatuses" />
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums" style={{ color: 'var(--ac-muted)' }}>
                              <span className="font-semibold" style={{ color: 'var(--ac-points)' }}>
                                {order.price.toLocaleString('zh-CN')} 积分
                              </span>
                              <span>{formatDateTime(order.createdAt)}</span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activePreview === 'points' && (
                <div
                  id={pointsPreviewId}
                  data-testid="hover-card-preview-points"
                  className="avatar-card-preview px-3 py-2.5 border-t"
                  style={{ borderColor: 'var(--ac-divider)' }}
                >
                  <div className="flex items-center justify-between px-0.5 pb-2">
                    <span className="text-xs font-bold" style={{ color: 'var(--ac-text)' }}>近期积分变动</span>
                    <button
                      type="button"
                      onClick={() => go('/profile', () => setPointsHistoryOpen(true))}
                      className="text-[11px] font-medium hover:underline cursor-pointer"
                      style={{ color: 'var(--ac-action)' }}
                    >
                      完整流水
                    </button>
                  </div>
                  <div aria-live="polite">
                    {scopedPoints.failed && scopedPoints.loaded && (
                      <div
                        className="mb-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]"
                        style={{
                          borderColor: 'var(--ac-divider)',
                          color: 'var(--ac-muted)',
                        }}
                        data-testid="hover-card-points-refresh-error"
                      >
                        <span>流水刷新失败</span>
                        <button
                          type="button"
                          onClick={() => fetchPoints(true)}
                          data-testid="hover-card-points-retry"
                          className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer"
                          style={{ color: 'var(--ac-action)' }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          重试
                        </button>
                      </div>
                    )}
                    {scopedPoints.loading && !scopedPoints.loaded ? (
                      <div className="py-4 flex items-center justify-center gap-1.5 text-xs" style={{ color: 'var(--ac-muted)' }}>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>加载中…</span>
                      </div>
                    ) : scopedPoints.failed && !scopedPoints.loaded ? (
                      <div className="py-3 flex flex-col items-center gap-2 text-center">
                        <p className="text-xs" style={{ color: 'var(--ac-muted)' }}>积分流水加载失败</p>
                        <button
                          type="button"
                          onClick={() => fetchPoints(true)}
                          data-testid="hover-card-points-retry"
                          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                          style={{
                            borderColor: 'var(--ac-divider)',
                            color: 'var(--ac-action)',
                          }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          重试
                        </button>
                      </div>
                    ) : !scopedPoints.data || scopedPoints.data.length === 0 ? (
                      <p className="py-3 text-center text-xs" style={{ color: 'var(--ac-muted)' }}>暂无积分变动记录</p>
                    ) : (
                      <div className="avatar-card-preview-list max-h-[208px] overflow-y-auto overscroll-contain space-y-1.5 pr-0.5">
                        {scopedPoints.data.map((item) => {
                          const visual = pointLogVisual(item.type)
                          return (
                            <div
                              key={item.id}
                              className="avatar-card-preview-item flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium truncate" style={{ color: 'var(--ac-text)' }} title={item.reason}>
                                  {item.reason || visual.typeLabel}
                                </div>
                                <div className="text-[10px] tabular-nums mt-0.5" style={{ color: 'var(--ac-muted)' }}>
                                  {formatDateTime(item.createdAt)}
                                </div>
                              </div>
                              <span className={`text-xs font-bold tabular-nums shrink-0 ${visual.amountClass}`}>
                                {formatPointLogAmount(item.type, item.amount)}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Account-exclusive entries ONLY — Profile uses <Link> so navbar avatar remains the sole button named "个人中心" */}
              <div className="p-1.5 space-y-0.5 border-t" style={{ borderColor: 'var(--ac-divider)' }}>
                <Link
                  to="/profile"
                  onClick={() => closeCard()}
                  data-testid="hover-card-row-profile"
                  className="avatar-card-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <User className="w-4 h-4 shrink-0 opacity-70" />
                  <span>个人中心</span>
                  <ChevronRight className="w-3.5 h-3.5 ml-auto opacity-55" />
                </Link>

                <Link
                  to="/support"
                  onClick={() => closeCard()}
                  data-testid="hover-card-row-support"
                  className="avatar-card-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <Headset className="w-4 h-4 shrink-0 opacity-70" />
                  <span>我的工单</span>
                  <ChevronRight className="w-3.5 h-3.5 ml-auto opacity-55" />
                </Link>

                {user.merchantStaff && (
                  <Link
                    to="/merchant-support"
                    onClick={() => closeCard()}
                    data-testid="hover-card-row-merchant-support"
                    className="avatar-card-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                  >
                    <MessagesSquare className="w-4 h-4 shrink-0 opacity-70" />
                    <span>店铺客服 · {user.merchantStaff.merchantName}</span>
                    <ChevronRight className="w-3.5 h-3.5 ml-auto opacity-55" />
                  </Link>
                )}

                <button
                  type="button"
                  onClick={() => go('/profile', () => setPointsHistoryOpen(true))}
                  data-testid="hover-card-row-points"
                  className="avatar-card-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <Coins className="w-4 h-4 shrink-0 opacity-70" />
                  <span>积分明细</span>
                  <ChevronRight className="w-3.5 h-3.5 ml-auto opacity-55" />
                </button>
              </div>

              {/* Footer logout action */}
              <div
                className="p-1.5 border-t"
                style={{ borderColor: 'var(--ac-divider)' }}
              >
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  data-testid="hover-card-logout"
                  className="avatar-card-logout flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                  <span>{loggingOut ? '退出中…' : '退出登录'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
