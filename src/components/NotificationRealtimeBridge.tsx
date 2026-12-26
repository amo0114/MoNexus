/**
 * SPEC-NOTIFY-RT-001 — NotificationRealtimeBridge (T-FE-002 / REQ-F-009,013~015).
 *
 * The only place that owns the fetch / backoff / fallback / calibration timers
 * (spec 7.1). Mounted inside Layout for logged-in users. It:
 *  - starts the stream on login and aborts on logout / user change;
 *  - publishes typed invalidation topics on ready / fallback / calibration /
 *    degraded (all.visible, no Toast) and per-event matrix topics (coalesced);
 *  - shows a Toast only for live + visible + first exact ID (instant/unknown
 *    silent);
 *  - pauses proactive auth.expiring refresh and background polling while hidden;
 *  - coordinates a single-flight foreground resume across visibilitychange and
 *    pageshow (refreshing an expired token once before publishing all.visible); and
 *  - refreshes on auth.expiring (single-flight) then aborts + reconnects without
 *    overlapping store-effect reconnects.
 */
import { useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { showOrderNotificationIsland } from '../realtime/notificationIsland'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import { refreshAccessToken } from '../api/authRefresh'
import { syncSameSessionAccessTokenFromStorage } from '../auth/sessionStorageSync'
import { NotificationStream, STREAM_FALLBACK_MS, type NotificationStreamState } from '../realtime/notificationStream.js'
import {
  resolveInvalidation,
  type RealtimeNotificationData,
} from '../realtime/notificationInvalidation.js'
import { getExactIdLru, getInvalidationScheduler, resetRealtimeRuntime } from '../realtime/runtime.js'
import { isAuthRefreshUncertainError } from '../auth/pendingAuthRefresh'
import {
  getAuthSessionContext,
  hasUnexpiredAccessToken,
  matchesAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

export function NotificationRealtimeBridge(): null {
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const user = useAuthStore((s) => s.user)
  const accessToken = useAuthStore((s) => s.accessToken)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const sessionContext = useMemo(
    () => getAuthSessionContext({ userId: user?.id ?? null, accessToken, authEpoch }),
    [user?.id, accessToken, authEpoch],
  )
  const sessionOwnerKey = sessionContext
    ? `${sessionContext.userId}:${sessionContext.sessionId}:${sessionContext.authEpoch}`
    : null
  const showToast = useAppStore((s) => s.showToast)
  const setStreamState = useAppStore((s) => s.setNotificationStreamState)
  const realtimeEnabled = useAppStore((s) => s.registry?.capabilities?.notificationRealtime)
  const realtimeEnabledRef = useRef(realtimeEnabled)
  realtimeEnabledRef.current = realtimeEnabled
  const streamRef = useRef<NotificationStream | null>(null)
  const lastSessionOwnerKeyRef = useRef<string | null>(null)
  const lastTokenRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const resumeInFlightRef = useRef<{ ownerKey: string; promise: Promise<void> } | null>(null)

  if (!streamRef.current) {
    streamRef.current = new NotificationStream({
      onStateChange: (state) => setStreamState(state),
      onReady: () => publishAllVisible(),
      onNotification: (n) => handleRealtimeNotification(n, showToast, (notification, level) => showOrderNotificationIsland(notification, level, (path) => navigateRef.current(path))),
      onReadInvalidation: () => {
        // PR-5：同用户其他连接已读提示——只刷未读数，绝不弹 Toast。
        getInvalidationScheduler().publishNow('notifications')
      },
      onCsSync: (scope) => {
        // add-paid-customer-service-v1: zero-body control frame triggers authenticated CS REST sync / re-auth.
        const scheduler = getInvalidationScheduler()
        scheduler.publishNow(`cs.${scope}`)
        if (scope === 'merchant') {
          // Multi-CS P1 (R2-P1-02): authority/claim/policy changes must purge stale support notification caches.
          scheduler.publishNow('notifications.cs_access')
        }
      },
      onAuthExpiring: (context, token) => {
        void handleAuthExpiring(streamRef, lastTokenRef, context, token)
      },
      onDegraded: (reason) => {
        if (reason === 'refresh_released' || !isDocumentVisible()) return
        publishAllVisible()
      },
      onFallbackTick: () => publishAllVisible(),
      onCalibrationTick: () => publishAllVisible(),
      onTerminalLogout: () => {
        // refreshAccessToken already logged the user out.
      },
    })
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      resumeInFlightRef.current = null
      streamRef.current?.stop()
      resetRealtimeRuntime()
      lastSessionOwnerKeyRef.current = null
      lastTokenRef.current = null
    }
  }, [])

  useEffect(() => {
    // Wait for the public runtime capability before connecting. Disabled
    // installations stay polling-only (effect below) without probing a 404.
    if (!user || !accessToken || !sessionOwnerKey || realtimeEnabled !== true) {
      resetRealtimeRuntime()
      streamRef.current?.stop()
      lastSessionOwnerKeyRef.current = null
      lastTokenRef.current = null
      return
    }
    if (lastSessionOwnerKeyRef.current !== sessionOwnerKey) {
      resetRealtimeRuntime()
      streamRef.current?.stop()
      lastSessionOwnerKeyRef.current = sessionOwnerKey
      lastTokenRef.current = accessToken
      streamRef.current?.setVisible(isDocumentVisible())
      streamRef.current?.start(user.id, accessToken, sessionContext)
      return
    }
    if (lastTokenRef.current !== accessToken) {
      lastTokenRef.current = accessToken
      streamRef.current?.onAccessTokenChanged(accessToken)
    }
  }, [user?.id, accessToken, sessionContext, sessionOwnerKey, realtimeEnabled])

  // Realtime off or on: keep capabilities fresh every 30s while visible.
  const loggedIn = Boolean(user)
  useEffect(() => {
    if (!loggedIn) return
    const timer = window.setInterval(() => {
      if (isDocumentVisible()) void useAppStore.getState().loadRegistry()
    }, 30_000)
    return () => {
      window.clearInterval(timer)
    }
  }, [loggedIn])

  // Realtime off: poll visible badges at the degraded fallback cadence while visible.
  useEffect(() => {
    if (!loggedIn || realtimeEnabled === true) return
    const timer = window.setInterval(() => {
      if (isDocumentVisible()) publishAllVisible()
    }, STREAM_FALLBACK_MS)
    return () => window.clearInterval(timer)
  }, [loggedIn, realtimeEnabled])

  // Unified single-flight foreground resume across visibilitychange and pageshow
  // (spec 7.2 / D-RT-15): refresh an expired token once before publishing all.visible,
  // and pause background auth reconnects while hidden.
  useEffect(() => {
    const runForegroundResume = () => {
      if (!isDocumentVisible()) return
      const authState = useAuthStore.getState()
      if (!authState.isLoggedIn) return

      const requestContext = getAuthSessionContext(authState)
      if (!requestContext) {
        void useAppStore.getState().loadRegistry()
        publishAllVisible()
        return
      }

      const ownerKey = `${requestContext.userId}:${requestContext.sessionId}:${requestContext.authEpoch}`
      if (resumeInFlightRef.current?.ownerKey === ownerKey) {
        return
      }

      const resumePromise = (async () => {
        syncSameSessionAccessTokenFromStorage()

        const latestAuth = useAuthStore.getState()
        const latestContext = getAuthSessionContext(latestAuth)
        if (!mountedRef.current || !matchesAuthSessionContext(requestContext, latestContext)) {
          return
        }

        let activeToken = latestAuth.accessToken
        if (!activeToken) return

        if (!hasUnexpiredAccessToken(activeToken)) {
          try {
            activeToken = await refreshAccessToken(activeToken, requestContext)
          } catch (error) {
            // Keep stream visibility accurate after transient failures (e.g. 429)
            // so a subsequent REST refresh can reconnect the stream without
            // fanning out expired-token calls right now.
            if (
              mountedRef.current
              && isDocumentVisible()
              && realtimeEnabledRef.current === true
              && matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
            ) {
              if (isAuthRefreshUncertainError(error)) {
                streamRef.current?.markRefreshUncertain({
                  visible: true,
                  identity: error.identity ?? {
                    userId: requestContext.userId,
                    sessionId: requestContext.sessionId,
                  },
                  attemptId: error.attemptId,
                })
              } else {
                streamRef.current?.setVisible(true, undefined, { allowReconnect: false })
              }
            }
            return
          }
          if (
            !mountedRef.current
            || !isDocumentVisible()
            || !matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
          ) {
            return
          }
          lastTokenRef.current = activeToken
        }

        if (realtimeEnabledRef.current === true) {
          streamRef.current?.setVisible(true, activeToken)
        }
        void useAppStore.getState().loadRegistry()
        publishAllVisible()
      })().finally(() => {
        if (resumeInFlightRef.current?.promise === resumePromise) {
          resumeInFlightRef.current = null
        }
      })

      resumeInFlightRef.current = { ownerKey, promise: resumePromise }
    }

    const onVisibilityChange = () => {
      if (!isDocumentVisible()) {
        streamRef.current?.setVisible(false)
        return
      }
      runForegroundResume()
    }

    const onPageShow = () => {
      if (isDocumentVisible()) {
        runForegroundResume()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  return null
}

function publishAllVisible(): void {
  getInvalidationScheduler().publishNow('all.visible')
}

export function handleRealtimeNotification(n: RealtimeNotificationData, showToast: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void, showIsland?: (n: RealtimeNotificationData, level: 'success' | 'info' | 'warning') => boolean): void {
  const lru = getExactIdLru()
  const scheduler = getInvalidationScheduler()
  const isFirst = !lru.has(n.id)
  lru.record(n.id)
  if (!isFirst) return

  const { topics, toast } = resolveInvalidation(n)
  for (const topic of topics) scheduler.invalidate(topic)

  // Toast only for live + visible + first exact ID (REQ-F-013 / CHK-FE-011).
  if (isFirst && toast.level && typeof document !== 'undefined' && document.visibilityState === 'visible') {
    // The body names the product; the title alone ("订单处理中") does not say which order.
    if (!showIsland?.(n, toast.level)) showToast(n.body ? `${n.title}：${n.body}` : n.title, toast.level)
  }
}

export async function handleAuthExpiring(
  streamRef: { current: NotificationStream | null },
  lastTokenRef: { current: string | null },
  expectedContext: AuthSessionContext | null,
  streamToken: string | null,
): Promise<void> {
  // Never proactively rotate the refresh cookie while the tab is hidden;
  // foreground resume handles expiry once the user returns.
  if (!isDocumentVisible()) return

  const authState = useAuthStore.getState()
  const currentContext = getAuthSessionContext(authState)
  const requestContext = expectedContext ?? currentContext
  const staleToken = streamToken ?? authState.accessToken
  if (!staleToken || !requestContext || !matchesAuthSessionContext(requestContext, currentContext)) return

  try {
    const token = await refreshAccessToken(staleToken, requestContext)
    if (!matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) return
    // Record the rotated token before notifying the stream so React's effect
    // does not trigger a duplicate reconnect for the same token.
    lastTokenRef.current = token
    // Success: abort the old stream and reconnect without overlap (CHK-FE-004).
    streamRef.current?.onAccessTokenChanged(token)
  } catch {
    // Transient or uncertain failure: keep the old stream until EOF / expiry;
    // terminal failure already logged out via refreshAccessToken.
  }
}

// Re-export the state type for consumers that want to branch on it.
export type { NotificationStreamState }
