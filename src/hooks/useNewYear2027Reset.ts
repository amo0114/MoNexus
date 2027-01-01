import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  confirmNewYear2027Reset,
  createNewYear2027ResetIntent,
  getNewYear2027ResetIntentStatus,
  getNewYear2027ResetOperation,
  getNewYear2027ResetStatus,
  type NewYear2027ResetStatusResponse,
} from '../api/festivalReset'
import { useAuthStore } from '../stores/authStore'

const TERMINAL_OP_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])
const MAX_POLL_ERRORS = 8
const FATAL_HTTP_STATUSES = new Set([401, 403, 404])

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function dismissKey(userId: number): string {
  return `monexus:newyear2027:banner-collapsed:${userId}`
}

function readHttpStatus(err: unknown): number | null {
  const status = (err as { response?: { status?: unknown } })?.response?.status
  return typeof status === 'number' ? status : null
}

function readApiErrorCode(err: unknown): string | null {
  const code = (err as { response?: { data?: { error?: { code?: unknown } } } })?.response?.data?.error?.code
  return typeof code === 'string' ? code : null
}

function readApiErrorMessage(err: unknown): string | null {
  const msg = (err as { response?: { data?: { error?: { message?: unknown } } } })?.response?.data?.error?.message
  return typeof msg === 'string' && msg.trim() ? msg : null
}

export interface UseNewYear2027ResetOptions {
  enabled?: boolean
  identityKey?: string | null
}

interface ScopedStatus {
  identityKey: string
  data: NewYear2027ResetStatusResponse
}

interface PendingConfirmAttempt {
  identityKey: string
  intentId: string
  confirmationToken: string
  confirmRequestId: string
  expiresAtMs: number
}

export function useNewYear2027Reset(options: UseNewYear2027ResetOptions = {}) {
  const enabled = options.enabled ?? true
  const user = useAuthStore((s) => s.user)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const sessionId = useAuthStore((s) => s.sessionId)
  const location = useLocation()
  const navigate = useNavigate()

  // Strict identity boundary: switches synchronously across A -> B account switch / logout.
  const identityKey = options.identityKey !== undefined
    ? options.identityKey
    : user?.id
      ? `${authEpoch}:${user.id}:${sessionId ?? ''}`
      : null

  const [scopedStatus, setScopedStatus] = useState<ScopedStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [drawerOpenState, setDrawerOpenState] = useState<{ identityKey: string | null; open: boolean }>({
    identityKey: null,
    open: false,
  })
  const [bannerCollapsed, setBannerCollapsed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [pollingOp, setPollingOp] = useState<{ identityKey: string; opId: string } | null>(null)

  const autoOpenedFromQueryRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const activeIdentityRef = useRef<string | null>(identityKey)
  activeIdentityRef.current = identityKey
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const pendingAttemptRef = useRef<PendingConfirmAttempt | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const isSameLiveSession = useCallback(
    (startIdentity: string, startUserId: number | null, startAuthEpoch: number) => {
      if (!mountedRef.current || !enabledRef.current || activeIdentityRef.current !== startIdentity) {
        return false
      }
      const live = useAuthStore.getState()
      return Boolean(
        live.isLoggedIn
        && live.user?.id === startUserId
        && live.authEpoch === startAuthEpoch,
      )
    },
    [],
  )

  // Synchronously isolate rendered state to the active identity & allowed route.
  const status = enabled && identityKey && scopedStatus?.identityKey === identityKey
    ? scopedStatus.data
    : null
  const drawerOpen = Boolean(enabled && identityKey && drawerOpenState.identityKey === identityKey && drawerOpenState.open)
  const pollingOpId = enabled && identityKey && pollingOp?.identityKey === identityKey
    ? pollingOp.opId
    : null

  const setDrawerOpen = useCallback((open: boolean) => {
    const id = activeIdentityRef.current
    if (!id || !enabledRef.current) {
      setDrawerOpenState({ identityKey: null, open: false })
      return
    }
    setDrawerOpenState({ identityKey: id, open })
  }, [])

  // Reset all session-scoped interactive state whenever identity or route eligibility changes.
  useEffect(() => {
    setScopedStatus((prev) => (identityKey && prev?.identityKey === identityKey ? prev : null))
    setDrawerOpenState({ identityKey, open: false })
    setPollingOp(null)
    setErrorMessage(null)
    setSubmitting(false)
    pendingAttemptRef.current = null
    autoOpenedFromQueryRef.current = null

    if (!identityKey || !user?.id) {
      setBannerCollapsed(false)
      return
    }
    try {
      setBannerCollapsed(window.sessionStorage.getItem(dismissKey(user.id)) === '1')
    } catch {
      setBannerCollapsed(false)
    }
  }, [identityKey, user?.id])

  useEffect(() => {
    if (!enabled) {
      setDrawerOpenState({ identityKey: activeIdentityRef.current, open: false })
      setPollingOp(null)
      setErrorMessage(null)
    }
  }, [enabled])

  const refresh = useCallback(async () => {
    const expectedIdentity = activeIdentityRef.current
    if (!expectedIdentity || !enabledRef.current) return null
    setLoading(true)
    try {
      const data = await getNewYear2027ResetStatus()
      if (activeIdentityRef.current !== expectedIdentity || !enabledRef.current) return null
      setScopedStatus({ identityKey: expectedIdentity, data })
      if (data.latestOperation && !TERMINAL_OP_STATUSES.has(data.latestOperation.status)) {
        setPollingOp({ identityKey: expectedIdentity, opId: data.latestOperation.operationId })
      }
      return data
    } catch {
      return null
    } finally {
      if (activeIdentityRef.current === expectedIdentity) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!identityKey || !enabled) return
    void refresh()
  }, [identityKey, enabled, refresh])

  // Email deep link (`/?newyearReset=1`) opens the informational drawer ONLY on storefront `/` — never auto-resets.
  useEffect(() => {
    if (!enabled || !identityKey || !status?.eligible || location.pathname !== '/') return
    if (autoOpenedFromQueryRef.current === identityKey) return
    const params = new URLSearchParams(location.search)
    if (params.get('newyearReset') === '1') {
      autoOpenedFromQueryRef.current = identityKey
      setDrawerOpenState({ identityKey, open: true })
      params.delete('newyearReset')
      const nextSearch = params.toString()
      navigate(
        { pathname: location.pathname, search: nextSearch ? `?${nextSearch}` : '', hash: location.hash },
        { replace: true },
      )
    }
  }, [enabled, identityKey, status?.eligible, location.pathname, location.search, location.hash, navigate])

  // Poll in-progress operations with backoff, fatal-status stop, cap, and hidden-tab pause.
  useEffect(() => {
    if (!pollingOpId || !identityKey || !enabled) return
    let cancelled = false
    let consecutiveErrors = 0
    let timer: number | undefined

    const schedule = (delayMs: number) => {
      if (cancelled) return
      timer = window.setTimeout(() => { void poll() }, delayMs)
    }

    const poll = async () => {
      if (cancelled || activeIdentityRef.current !== identityKey || !enabledRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      try {
        const op = await getNewYear2027ResetOperation(pollingOpId)
        if (cancelled || activeIdentityRef.current !== identityKey) return
        consecutiveErrors = 0
        if (TERMINAL_OP_STATUSES.has(op.status)) {
          setPollingOp(null)
          await refresh()
          return
        }
        schedule(2500)
      } catch (err: unknown) {
        if (cancelled || activeIdentityRef.current !== identityKey) return
        const httpStatus = readHttpStatus(err)
        if (httpStatus !== null && FATAL_HTTP_STATUSES.has(httpStatus)) {
          setPollingOp(null)
          return
        }
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_POLL_ERRORS) {
          setPollingOp(null)
          setErrorMessage('暂时无法同步重置结果，请稍后点击右上角「刷新」确认状态')
          return
        }
        const backoffMs = Math.min(12_000, 2500 * Math.pow(1.6, consecutiveErrors - 1))
        schedule(backoffMs)
      }
    }

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !cancelled) {
        if (timer !== undefined) window.clearTimeout(timer)
        void poll()
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    schedule(1800)

    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [pollingOpId, identityKey, enabled, refresh])

  const openDrawer = useCallback(() => {
    if (!activeIdentityRef.current || !enabledRef.current) return
    setErrorMessage(null)
    setDrawerOpenState({ identityKey: activeIdentityRef.current, open: true })
    void refresh()
  }, [refresh])

  const collapseBanner = useCallback(() => {
    setBannerCollapsed(true)
    if (user?.id) {
      try {
        window.sessionStorage.setItem(dismissKey(user.id), '1')
      } catch {
        // Ignore storage restrictions.
      }
    }
  }, [user?.id])

  const executeReset = useCallback(async () => {
    const startIdentity = activeIdentityRef.current
    const startAuth = useAuthStore.getState()
    const startUserId = startAuth.user?.id ?? null
    const startAuthEpoch = startAuth.authEpoch
    if (submitting || !startIdentity || !startUserId || !isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
    setSubmitting(true)
    setErrorMessage(null)
    try {
      let attempt = pendingAttemptRef.current
      if (
        attempt
        && attempt.identityKey === startIdentity
        && attempt.expiresAtMs > Date.now()
      ) {
        // Recover an accepted confirmation whose HTTP response may have been lost.
        try {
          const observed = await getNewYear2027ResetIntentStatus(attempt.intentId)
          if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
          if (observed.operation) {
            pendingAttemptRef.current = null
            if (!TERMINAL_OP_STATUSES.has(observed.operation.status)) {
              setPollingOp({ identityKey: startIdentity, opId: observed.operation.operationId })
            }
            await refresh()
            return
          }
        } catch {
          // Proceed with safe idempotent replay using the preserved confirmRequestId,
          // but only if this hook is still mounted and the original session is still active.
        }
        if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
      } else {
        const intent = await createNewYear2027ResetIntent(generateUuidV4())
        if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
        attempt = {
          identityKey: startIdentity,
          intentId: intent.intentId,
          confirmationToken: intent.confirmationToken,
          confirmRequestId: generateUuidV4(),
          expiresAtMs: Date.parse(intent.expiresAt) || (Date.now() + 90_000),
        }
        pendingAttemptRef.current = attempt
      }

      if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
      const confirmed = await confirmNewYear2027Reset({
        intentId: attempt.intentId,
        confirmationToken: attempt.confirmationToken,
        requestId: attempt.confirmRequestId,
      })
      if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
      pendingAttemptRef.current = null
      setPollingOp({ identityKey: startIdentity, opId: confirmed.operationId })
      await refresh()
    } catch (err: unknown) {
      if (!isSameLiveSession(startIdentity, startUserId, startAuthEpoch)) return
      const errCode = readApiErrorCode(err)
      if (
        errCode === 'TRAFFIC_RESET_INTENT_EXPIRED'
        || errCode === 'TRAFFIC_RESET_CONFIRMATION_INVALID'
        || errCode === 'TRAFFIC_RESET_BENEFIT_EXPIRED'
        || errCode === 'TRAFFIC_RESET_INELIGIBLE'
      ) {
        pendingAttemptRef.current = null
      }
      setErrorMessage(readApiErrorMessage(err) || '发起流量重置失败，请稍后刷新重试')
      await refresh()
    } finally {
      if (mountedRef.current && activeIdentityRef.current === startIdentity) {
        setSubmitting(false)
      }
    }
  }, [submitting, refresh, isSameLiveSession])

  const showEntry = Boolean(
    enabled
    && identityKey
    && status?.enabled
    && status?.eligible
    && status.state !== 'revoked',
  )

  return {
    status,
    loading,
    showEntry,
    drawerOpen,
    setDrawerOpen,
    openDrawer,
    bannerCollapsed,
    collapseBanner,
    submitting,
    polling: Boolean(pollingOpId) || status?.state === 'in_progress',
    errorMessage,
    refresh,
    executeReset,
  }
}
