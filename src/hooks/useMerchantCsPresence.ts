import { useCallback, useEffect, useRef, useState } from 'react'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import {
  getMerchantPresence,
  heartbeatMerchantPresence,
  releaseMerchantPresenceKeepalive,
} from '../api/merchantSupport'
import {
  getAuthSessionContext,
  getAuthSessionScopeKey,
  matchesAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'
import { isShopRevocationError, getApiErrorStatus } from '../components/merchant/merchantCsAccess'
import { useAuthStore } from '../stores/authStore'
import type { MerchantMemberSelf, MerchantShopPresenceView } from '../types/support'
import { useNotificationInvalidation } from './useNotificationInvalidation'

const DEFAULT_HEARTBEAT_INTERVAL_MS = 45_000
const DEFAULT_LEASE_TTL_MS = 120_000
const HIDDEN_HEARTBEAT_FLOOR_MS = 60_000
const MERCHANT_SYNC_COALESCE_GAP_MS = 2_000
const VISIBLE_HEARTBEAT_COALESCE_MS = 1_000

const LEASE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

export function generatePresenceLeaseId(): string {
  const bytes = new Uint8Array(24)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += LEASE_ALPHABET[bytes[i] % LEASE_ALPHABET.length]
  }
  return out
}

/**
 * Parses an HTTP `Retry-After` header value (delta-seconds or HTTP-date) into milliseconds.
 * Returns `null` when missing or unparseable. Never clamps large positive values downward.
 */
export function parseRetryAfterMs(headerValue: unknown, nowMs = Date.now()): number | null {
  const rawValue = Array.isArray(headerValue) ? headerValue[0] : headerValue
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue >= 0 ? Math.ceil(rawValue * 1000) : null
  }
  if (typeof rawValue !== 'string') return null
  const trimmed = rawValue.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isFinite(dateMs)) return null
  return Math.max(0, dateMs - nowMs)
}

function readRetryAfterHeader(err: unknown): unknown {
  const headers = (err as {
    response?: {
      headers?: Record<string, unknown> & { get?: (name: string) => unknown }
    }
  })?.response?.headers
  if (!headers || typeof headers !== 'object') return undefined
  if (typeof headers.get === 'function') {
    const viaGet = headers.get('retry-after') ?? headers.get('Retry-After')
    if (viaGet !== undefined && viaGet !== null) return viaGet
  }
  return headers['retry-after'] ?? headers['Retry-After']
}

interface CapturedRequestContext {
  reqSeq: number
  scopeEpoch: number
  leaseEpoch: number
  leaseId: string
  scopeKey: string
  sessionKey: string
  expectedTenureKey: string
  expectedUserId: number | null
  authContext: AuthSessionContext | null
}

export interface UseMerchantCsPresenceOptions {
  self: MerchantMemberSelf | null
  enabled?: boolean
  onAccessDenied?: (message: string) => void
  onTenureConflict?: () => void
}

export interface UseMerchantCsPresenceResult {
  shopPresence: MerchantShopPresenceView | null
  leaseId: string
  rateLimited: boolean
  networkError: boolean
  triggerHeartbeat: () => void
  refreshPresence: () => void
}

export function useMerchantCsPresence({
  self,
  enabled = true,
  onAccessDenied,
  onTenureConflict,
}: UseMerchantCsPresenceOptions): UseMerchantCsPresenceResult {
  const sessionOwnerKey = useAuthStore(getAuthSessionScopeKey)
  const authEpoch = useAuthStore((s) => s.authEpoch)

  const merchantId = self?.merchantId ?? null
  const dutyTenureKey = self?.dutyTenureKey ?? null
  const dutyStatus = self?.dutyStatus ?? null

  const scopeKey =
    enabled && sessionOwnerKey && merchantId !== null && dutyTenureKey
      ? `${sessionOwnerKey}|${authEpoch}|${merchantId}|${dutyTenureKey}`
      : null

  const [presenceState, setPresenceState] = useState<{
    scopeKey: string
    data: MerchantShopPresenceView
  } | null>(null)
  const [rateLimitedScope, setRateLimitedScope] = useState<string | null>(null)
  const [networkErrorScope, setNetworkErrorScope] = useState<string | null>(null)
  const [leaseIdState, setLeaseIdState] = useState<string>(() => generatePresenceLeaseId())

  const mountedRef = useRef(true)
  const scopeEpochRef = useRef(0)
  const leaseEpochRef = useRef(0)
  const liveScopeKeyRef = useRef<string | null>(scopeKey)
  liveScopeKeyRef.current = scopeKey
  const liveTenureKeyRef = useRef<string | null>(dutyTenureKey)
  liveTenureKeyRef.current = dutyTenureKey
  const leaseIdRef = useRef<string>(leaseIdState)
  const hasHeartbeatedLeaseIdRef = useRef<string | null>(null)
  const releasedLeaseIdRef = useRef<string | null>(null)

  const requestSeqRef = useRef(0)
  const lastCommittedSeqRef = useRef(0)
  const inFlightHeartbeatSeqsRef = useRef<Set<number>>(new Set())
  const inFlightSnapshotSeqsRef = useRef<Set<number>>(new Set())
  const lastHeartbeatFinishedAtRef = useRef(0)

  const heartbeatIntervalMsRef = useRef(DEFAULT_HEARTBEAT_INTERVAL_MS)
  const leaseTtlMsRef = useRef(DEFAULT_LEASE_TTL_MS)
  const backoffUntilMsRef = useRef(0)
  const backoffMinReqSeqRef = useRef(0)
  const consecutive429Ref = useRef(0)
  const stoppedForScopeRef = useRef(false)
  const timerRef = useRef<number | null>(null)

  const onAccessDeniedRef = useRef(onAccessDenied)
  onAccessDeniedRef.current = onAccessDenied
  const onTenureConflictRef = useRef(onTenureConflict)
  onTenureConflictRef.current = onTenureConflict

  const clearScheduledTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const isCapturedContextStillValid = useCallback((captured: CapturedRequestContext): boolean => {
    if (!mountedRef.current) return false
    if (scopeEpochRef.current !== captured.scopeEpoch) return false
    if (leaseEpochRef.current !== captured.leaseEpoch) return false
    if (liveScopeKeyRef.current !== captured.scopeKey) return false
    if (leaseIdRef.current !== captured.leaseId) return false
    const liveAuthState = useAuthStore.getState()
    if (getAuthSessionScopeKey(liveAuthState) !== captured.sessionKey) return false
    if (
      captured.authContext !== null
      && !matchesAuthSessionContext(captured.authContext, getAuthSessionContext(liveAuthState))
    ) {
      return false
    }
    return true
  }, [])

  const sendHeartbeatRef = useRef<
    (reason: 'mount' | 'timer' | 'visibility' | 'all_visible' | 'duty_change' | 'bfcache' | 'manual') => Promise<void>
  >(async () => undefined)

  // R3-P1-01: superseded in-flight requests (`seq <= lastCommittedSeqRef`) can never commit
  // a result and MUST NOT block fresh timer/visibility heartbeats or `cs_merchant` refreshes.
  const hasActiveEligibleHeartbeat = useCallback((): boolean => {
    for (const seq of inFlightHeartbeatSeqsRef.current) {
      if (seq > lastCommittedSeqRef.current) return true
    }
    return false
  }, [])

  const hasActiveEligibleRequest = useCallback((): boolean => {
    if (hasActiveEligibleHeartbeat()) return true
    for (const seq of inFlightSnapshotSeqsRef.current) {
      if (seq > lastCommittedSeqRef.current) return true
    }
    return false
  }, [hasActiveEligibleHeartbeat])

  const scheduleNextTimer = useCallback((delayOverrideMs?: number) => {
    clearScheduledTimer()
    if (!mountedRef.current || !liveScopeKeyRef.current || stoppedForScopeRef.current) return
    const now = Date.now()
    let delayMs: number
    if (delayOverrideMs !== undefined) {
      delayMs = Math.max(0, delayOverrideMs)
    } else if (backoffUntilMsRef.current > now) {
      delayMs = backoffUntilMsRef.current - now
    } else {
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
      delayMs = hidden
        ? Math.min(HIDDEN_HEARTBEAT_FLOOR_MS, Math.floor(leaseTtlMsRef.current / 2))
        : heartbeatIntervalMsRef.current
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (!mountedRef.current || !liveScopeKeyRef.current || stoppedForScopeRef.current) return
      if (Date.now() < backoffUntilMsRef.current) {
        scheduleNextTimer()
        return
      }
      void sendHeartbeatRef.current('timer')
    }, delayMs)
  }, [clearScheduledTimer])

  const ensureTimerAfterRequestSettled = useCallback((captured: CapturedRequestContext) => {
    if (
      timerRef.current === null
      && mountedRef.current
      && scopeEpochRef.current === captured.scopeEpoch
      && leaseEpochRef.current === captured.leaseEpoch
      && liveScopeKeyRef.current === captured.scopeKey
      && !stoppedForScopeRef.current
      && !hasActiveEligibleHeartbeat()
    ) {
      scheduleNextTimer()
    }
  }, [hasActiveEligibleHeartbeat, scheduleNextTimer])

  const handleRequestFailure = useCallback((
    err: unknown,
    captured: CapturedRequestContext,
    rescheduleOnTransient: boolean,
  ) => {
    if (!isCapturedContextStillValid(captured)) return
    // P1-03: uniformly drop ALL out-of-order failures (401/403/409/429/network) older than a committed response/error.
    if (captured.reqSeq < lastCommittedSeqRef.current) return
    lastCommittedSeqRef.current = captured.reqSeq

    const status = getApiErrorStatus(err)
    const code = getApiErrorCode(err)

    if (status === 401) {
      stoppedForScopeRef.current = true
      clearScheduledTimer()
      return
    }
    if (isShopRevocationError(err)) {
      stoppedForScopeRef.current = true
      clearScheduledTimer()
      onAccessDeniedRef.current?.(getApiErrorMessage(err, '无法进入店铺工作台'))
      return
    }
    if (status === 409 || code === 'STATE_CONFLICT') {
      onTenureConflictRef.current?.()
      if (rescheduleOnTransient) scheduleNextTimer()
      return
    }
    if (status === 429) {
      const parsedRetryAfterMs = parseRetryAfterMs(readRetryAfterHeader(err))
      let delayMs: number
      if (parsedRetryAfterMs !== null && parsedRetryAfterMs > 0) {
        // Strictly honor Retry-After without downward clamping.
        delayMs = Math.max(heartbeatIntervalMsRef.current, parsedRetryAfterMs)
      } else {
        consecutive429Ref.current += 1
        delayMs = Math.min(
          leaseTtlMsRef.current * 2,
          heartbeatIntervalMsRef.current * Math.pow(2, consecutive429Ref.current),
        )
      }
      // R2-P1-03: never shorten an existing active backoff window, and latch the newest
      // already-issued reqSeq so pre-existing in-flight 200s cannot clear the 429 window.
      const now = Date.now()
      const nextBackoffUntil = Math.max(backoffUntilMsRef.current, now + delayMs)
      backoffUntilMsRef.current = nextBackoffUntil
      backoffMinReqSeqRef.current = Math.max(backoffMinReqSeqRef.current, requestSeqRef.current)
      setRateLimitedScope(captured.scopeKey)
      scheduleNextTimer(Math.max(0, nextBackoffUntil - now))
      return
    }
    setNetworkErrorScope(captured.scopeKey)
    if (rescheduleOnTransient) {
      scheduleNextTimer()
    }
  }, [clearScheduledTimer, isCapturedContextStillValid, scheduleNextTimer])

  const sendHeartbeat = useCallback(async (
    reason: 'mount' | 'timer' | 'visibility' | 'all_visible' | 'duty_change' | 'bfcache' | 'manual',
  ) => {
    if (!mountedRef.current) return
    const currentScopeKey = liveScopeKeyRef.current
    const currentTenureKey = liveTenureKeyRef.current
    if (!currentScopeKey || !currentTenureKey || stoppedForScopeRef.current) return

    const now = Date.now()
    if (now < backoffUntilMsRef.current) {
      return
    }
    if (
      hasActiveEligibleHeartbeat()
      && (reason === 'timer' || reason === 'visibility' || reason === 'all_visible')
    ) {
      return
    }
    if (
      reason === 'all_visible'
      && now - lastHeartbeatFinishedAtRef.current < VISIBLE_HEARTBEAT_COALESCE_MS
    ) {
      return
    }

    const authState = useAuthStore.getState()
    const currentSessionKey = getAuthSessionScopeKey(authState)
    if (!currentSessionKey) return

    const activeLeaseId = leaseIdRef.current
    const captured: CapturedRequestContext = {
      reqSeq: ++requestSeqRef.current,
      scopeEpoch: scopeEpochRef.current,
      leaseEpoch: leaseEpochRef.current,
      leaseId: activeLeaseId,
      scopeKey: currentScopeKey,
      sessionKey: currentSessionKey,
      expectedTenureKey: currentTenureKey,
      expectedUserId: authState.user?.id ?? null,
      authContext: getAuthSessionContext(authState),
    }
    const visibility: 'visible' | 'hidden' =
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
        ? 'hidden'
        : 'visible'

    if (typeof heartbeatMerchantPresence !== 'function') return

    inFlightHeartbeatSeqsRef.current.add(captured.reqSeq)
    hasHeartbeatedLeaseIdRef.current = activeLeaseId

    try {
      const res = await heartbeatMerchantPresence({
        leaseId: activeLeaseId,
        visibility,
        expectedTenureKey: currentTenureKey,
      })
      if (!isCapturedContextStillValid(captured)) return
      // P1-04: older 200 MUST NOT cancel a newer 429 backoff, timer, or presence state.
      if (captured.reqSeq < lastCommittedSeqRef.current) return
      if (!res) {
        lastCommittedSeqRef.current = captured.reqSeq
        setNetworkErrorScope(captured.scopeKey)
        scheduleNextTimer()
        return
      }
      // P2-04: verify returned tenure/lease/self identity matches the active scope before committing.
      const tenureMismatch =
        res.dutyTenureKey !== captured.expectedTenureKey
        || res.leaseId !== activeLeaseId
        || (res.shopPresence != null && (
          res.shopPresence.self.dutyTenureKey !== captured.expectedTenureKey
          || (captured.expectedUserId !== null && res.shopPresence.self.userId !== captured.expectedUserId)
        ))
      if (tenureMismatch) {
        lastCommittedSeqRef.current = captured.reqSeq
        onTenureConflictRef.current?.()
        scheduleNextTimer()
        return
      }

      lastCommittedSeqRef.current = captured.reqSeq
      lastHeartbeatFinishedAtRef.current = Date.now()
      heartbeatIntervalMsRef.current = res.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS
      leaseTtlMsRef.current = res.leaseTtlMs || DEFAULT_LEASE_TTL_MS
      // R2-P1-03: only a fresh request issued AFTER an active 429 backoff expires may clear it.
      if (
        captured.reqSeq > backoffMinReqSeqRef.current
        && Date.now() >= backoffUntilMsRef.current
      ) {
        backoffUntilMsRef.current = 0
        backoffMinReqSeqRef.current = 0
        consecutive429Ref.current = 0
        setRateLimitedScope(null)
      }

      if (res.presenceMode === 'disabled') {
        if (res.shopPresence) {
          setPresenceState({ scopeKey: captured.scopeKey, data: res.shopPresence })
        }
        setNetworkErrorScope(null)
        stoppedForScopeRef.current = true
        clearScheduledTimer()
        return
      }

      // P2-02: null shopPresence on an otherwise valid heartbeat is recoverable — never stop the timer!
      if (!res.shopPresence) {
        setNetworkErrorScope(captured.scopeKey)
        onTenureConflictRef.current?.()
        scheduleNextTimer()
        return
      }

      setNetworkErrorScope(null)
      setPresenceState({ scopeKey: captured.scopeKey, data: res.shopPresence })
      scheduleNextTimer()
    } catch (err) {
      handleRequestFailure(err, captured, true)
    } finally {
      inFlightHeartbeatSeqsRef.current.delete(captured.reqSeq)
      ensureTimerAfterRequestSettled(captured)
    }
  }, [clearScheduledTimer, ensureTimerAfterRequestSettled, handleRequestFailure, hasActiveEligibleHeartbeat, isCapturedContextStillValid, scheduleNextTimer])

  sendHeartbeatRef.current = sendHeartbeat

  const fetchPresenceSnapshot = useCallback(async (reason: 'cs_merchant' | 'manual') => {
    if (!mountedRef.current) return
    const currentScopeKey = liveScopeKeyRef.current
    const currentTenureKey = liveTenureKeyRef.current
    if (!currentScopeKey || !currentTenureKey || stoppedForScopeRef.current) return

    const now = Date.now()
    if (now < backoffUntilMsRef.current) {
      return
    }
    if (reason === 'cs_merchant') {
      if (hasActiveEligibleRequest()) return
      if (now - lastHeartbeatFinishedAtRef.current < MERCHANT_SYNC_COALESCE_GAP_MS) return
    }

    const authState = useAuthStore.getState()
    const currentSessionKey = getAuthSessionScopeKey(authState)
    if (!currentSessionKey) return

    const captured: CapturedRequestContext = {
      reqSeq: ++requestSeqRef.current,
      scopeEpoch: scopeEpochRef.current,
      leaseEpoch: leaseEpochRef.current,
      leaseId: leaseIdRef.current,
      scopeKey: currentScopeKey,
      sessionKey: currentSessionKey,
      expectedTenureKey: currentTenureKey,
      expectedUserId: authState.user?.id ?? null,
      authContext: getAuthSessionContext(authState),
    }

    if (typeof getMerchantPresence !== 'function') return

    inFlightSnapshotSeqsRef.current.add(captured.reqSeq)
    try {
      const res = await getMerchantPresence()
      if (!isCapturedContextStillValid(captured)) return
      // P1-04: older GET 200 MUST NOT cancel a newer 429 backoff or roll back state.
      if (captured.reqSeq < lastCommittedSeqRef.current) return
      if (!res || !res.presenceMode || !res.self) return
      // P2-04: drop responses belonging to a different shop/tenure/user and refresh /self.
      if (
        res.self.dutyTenureKey !== captured.expectedTenureKey
        || (captured.expectedUserId !== null && res.self.userId !== captured.expectedUserId)
      ) {
        lastCommittedSeqRef.current = captured.reqSeq
        onTenureConflictRef.current?.()
        return
      }

      lastCommittedSeqRef.current = captured.reqSeq
      heartbeatIntervalMsRef.current = res.heartbeatIntervalMs || heartbeatIntervalMsRef.current
      leaseTtlMsRef.current = res.leaseTtlMs || leaseTtlMsRef.current
      if (
        captured.reqSeq > backoffMinReqSeqRef.current
        && Date.now() >= backoffUntilMsRef.current
      ) {
        backoffUntilMsRef.current = 0
        backoffMinReqSeqRef.current = 0
        consecutive429Ref.current = 0
        setRateLimitedScope(null)
      }
      setNetworkErrorScope(null)
      setPresenceState({ scopeKey: captured.scopeKey, data: res })
      if (res.presenceMode === 'disabled') {
        stoppedForScopeRef.current = true
        clearScheduledTimer()
      }
    } catch (err) {
      handleRequestFailure(err, captured, false)
    } finally {
      inFlightSnapshotSeqsRef.current.delete(captured.reqSeq)
      ensureTimerAfterRequestSettled(captured)
    }
  }, [clearScheduledTimer, ensureTimerAfterRequestSettled, handleRequestFailure, hasActiveEligibleRequest, isCapturedContextStillValid])

  useNotificationInvalidation('cs.merchant', () => {
    void fetchPresenceSnapshot('cs_merchant')
  })

  useNotificationInvalidation('all.visible', () => {
    void sendHeartbeat('all_visible')
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearScheduledTimer()
    }
  }, [clearScheduledTimer])

  // Primary scope lifecycle: rotate per-page leaseId, clear old presence/backoff on any
  // session/merchant/tenure change, bind visibility/BFCache/pagehide handlers.
  useEffect(() => {
    scopeEpochRef.current += 1
    leaseEpochRef.current += 1
    clearScheduledTimer()
    lastCommittedSeqRef.current = 0
    backoffUntilMsRef.current = 0
    backoffMinReqSeqRef.current = 0
    consecutive429Ref.current = 0
    inFlightHeartbeatSeqsRef.current.clear()
    inFlightSnapshotSeqsRef.current.clear()
    lastHeartbeatFinishedAtRef.current = 0
    stoppedForScopeRef.current = false
    setPresenceState(null)
    setRateLimitedScope(null)
    setNetworkErrorScope(null)

    const nextLeaseId = generatePresenceLeaseId()
    leaseIdRef.current = nextLeaseId
    hasHeartbeatedLeaseIdRef.current = null
    releasedLeaseIdRef.current = null
    setLeaseIdState(nextLeaseId)

    if (!scopeKey || !dutyTenureKey || !sessionOwnerKey) {
      return () => {
        scopeEpochRef.current += 1
        clearScheduledTimer()
      }
    }

    const boundTenureKey = dutyTenureKey
    const boundSessionKey = sessionOwnerKey

    const releaseCurrentLeaseKeepalive = () => {
      if (stoppedForScopeRef.current) return
      if (typeof releaseMerchantPresenceKeepalive !== 'function') return
      const currentLeaseId = leaseIdRef.current
      if (hasHeartbeatedLeaseIdRef.current !== currentLeaseId) return
      if (releasedLeaseIdRef.current === currentLeaseId) return
      const liveAuth = useAuthStore.getState()
      const sent = releaseMerchantPresenceKeepalive(
        { leaseId: currentLeaseId, expectedTenureKey: boundTenureKey },
        boundSessionKey,
        liveAuth.accessToken,
      )
      if (sent) {
        releasedLeaseIdRef.current = currentLeaseId
      }
    }

    const onVisibilityChange = () => {
      if (!mountedRef.current || liveScopeKeyRef.current !== scopeKey || stoppedForScopeRef.current) return
      if (Date.now() < backoffUntilMsRef.current) return
      if (document.visibilityState === 'visible') {
        void sendHeartbeatRef.current('visibility')
      } else {
        scheduleNextTimer()
      }
    }

    const onPageHide = () => {
      releaseCurrentLeaseKeepalive()
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      if (!mountedRef.current || liveScopeKeyRef.current !== scopeKey || stoppedForScopeRef.current) return
      // R2-P1-04: invalidate pre-BFCache in-flight requests (success, 401/403/409, and finally)
      // while preserving any active 429 backoff deadline across the rotation.
      leaseEpochRef.current += 1
      clearScheduledTimer()
      inFlightHeartbeatSeqsRef.current.clear()
      inFlightSnapshotSeqsRef.current.clear()
      const rotated = generatePresenceLeaseId()
      leaseIdRef.current = rotated
      hasHeartbeatedLeaseIdRef.current = null
      releasedLeaseIdRef.current = null
      setLeaseIdState(rotated)
      if (Date.now() >= backoffUntilMsRef.current) {
        void sendHeartbeatRef.current('bfcache')
      } else {
        scheduleNextTimer()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)

    void sendHeartbeatRef.current('mount')

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      releaseCurrentLeaseKeepalive()
      scopeEpochRef.current += 1
      clearScheduledTimer()
    }
  }, [scopeKey, dutyTenureKey, sessionOwnerKey, clearScheduledTimer, scheduleNextTimer])

  // Duty status changes inside the same tenure immediately re-heartbeat so shopPresence refreshes
  // without waiting for the next 45s tick.
  const prevDutyRef = useRef<{ scopeKey: string | null; dutyStatus: string | null }>({
    scopeKey,
    dutyStatus,
  })
  useEffect(() => {
    const prev = prevDutyRef.current
    prevDutyRef.current = { scopeKey, dutyStatus }
    if (
      scopeKey
      && prev.scopeKey === scopeKey
      && prev.dutyStatus !== null
      && dutyStatus !== null
      && prev.dutyStatus !== dutyStatus
    ) {
      void sendHeartbeatRef.current('duty_change')
    }
  }, [scopeKey, dutyStatus])

  const triggerHeartbeat = useCallback(() => {
    void sendHeartbeatRef.current('manual')
  }, [])

  const refreshPresence = useCallback(() => {
    void fetchPresenceSnapshot('manual')
  }, [fetchPresenceSnapshot])

  const shopPresence =
    presenceState && scopeKey && presenceState.scopeKey === scopeKey
      ? presenceState.data
      : null

  return {
    shopPresence,
    leaseId: leaseIdState,
    rateLimited: Boolean(scopeKey && rateLimitedScope === scopeKey),
    networkError: Boolean(scopeKey && networkErrorScope === scopeKey),
    triggerHeartbeat,
    refreshPresence,
  }
}
