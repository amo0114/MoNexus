import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext } from '../auth/sessionContext'
import {
  AUTH_REFRESH_RECOVERED_EVENT,
  AUTH_REFRESH_RELEASED_EVENT,
  AUTH_REFRESH_STORAGE_CHANGED_EVENT,
  AUTH_REFRESH_UNCERTAIN_EVENT,
  AUTH_REFRESH_UNCERTAIN_MESSAGE,
  isObservedReleasedAttempt,
  isPendingAuthRefreshFor,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefreshStorageState,
  type AuthRefreshIdentity,
} from '../auth/pendingAuthRefresh'
import { buildProtectedReturnTo } from '../utils/returnTo'

function hasBlockingPendingRefresh(identity: AuthRefreshIdentity): boolean {
  return (
    isPendingAuthRefreshFor(identity)
    || readPendingAuthRefreshStorageState().status === 'unavailable'
  )
}

interface UncertainNoticeState {
  sessionKey: string
  attemptId: string | null
  baselineCompletedAttemptId: string | null
}

/**
 * Identity-scoped prompt shown once when a previous refresh rotation could not
 * be confirmed. Keeps the current tab from blindly replaying a possibly rotated
 * refresh cookie while giving the user a direct path into normal re-login
 * (which safely replaces only this device's old family via login_replaced).
 * Automatically dismisses if a verified completed refresh for the same session
 * and attemptId later arrives from a sibling tab.
 */
export default function AuthRefreshUncertainBanner() {
  const navigate = useNavigate()
  const location = useLocation()
  const user = useAuthStore((s) => s.user)
  const accessToken = useAuthStore((s) => s.accessToken)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const lastCompletedRefreshAttemptId = useAuthStore((s) => s.lastCompletedRefreshAttemptId)
  const sessionContext = getAuthSessionContext({ userId: user?.id ?? null, accessToken, authEpoch })
  const currentSessionKey = sessionContext
    ? `${sessionContext.userId}:${sessionContext.sessionId}:${sessionContext.authEpoch}`
    : null

  const [uncertainNotice, setUncertainNotice] = useState<UncertainNoticeState | null>(null)
  const [pendingStorageTick, setPendingStorageTick] = useState(0)

  useEffect(() => {
    if (!currentSessionKey || !sessionContext) {
      setUncertainNotice(null)
      return
    }
    if (!uncertainNotice) return
    if (uncertainNotice.sessionKey !== currentSessionKey) {
      setUncertainNotice(null)
      return
    }
    const activeIdentity = { userId: sessionContext.userId, sessionId: sessionContext.sessionId }
    if (hasBlockingPendingRefresh(activeIdentity)) {
      return
    }
    // Auto-dismiss ONLY when no pending/uncertain/corrupted/unavailable guard
    // remains for this session AND either:
    //  1) `lastCompletedRefreshAttemptId` genuinely advanced to a strictly newer
    //     completed rotation after this notice was raised, OR
    //  2) the exact competing `attemptId` bound to this notice was confirmed
    //     released without rotation (e.g. HTTP 429).
    const completedNewerAttempt = Boolean(
      lastCompletedRefreshAttemptId
      && lastCompletedRefreshAttemptId !== uncertainNotice.baselineCompletedAttemptId,
    )
    const attemptWasReleased = Boolean(
      uncertainNotice.attemptId
      && isObservedReleasedAttempt(activeIdentity, uncertainNotice.attemptId),
    )
    if (completedNewerAttempt || attemptWasReleased) {
      setUncertainNotice(null)
    }
  }, [currentSessionKey, lastCompletedRefreshAttemptId, pendingStorageTick, sessionContext, uncertainNotice])

  useEffect(() => {
    const bumpPendingStorage = () => {
      setPendingStorageTick((tick) => tick + 1)
    }

    const onUncertain = (event: Event) => {
      const detail = (event as CustomEvent<{
        identity?: AuthRefreshIdentity | null
        attemptId?: string | null
      }>).detail
      const authState = useAuthStore.getState()
      const active = getAuthSessionContext(authState)
      if (!active) return
      if (
        detail?.identity
        && (detail.identity.userId !== active.userId || detail.identity.sessionId !== active.sessionId)
      ) {
        return
      }
      const sessionKey = `${active.userId}:${active.sessionId}:${active.authEpoch}`
      const incomingAttemptId = typeof detail?.attemptId === 'string' && detail.attemptId.length > 0
        ? detail.attemptId
        : null
      const activeIdentity = { userId: active.userId, sessionId: active.sessionId }
      // If a release signal for this exact competing attemptId already arrived
      // BEFORE this late losing claim reported uncertain and no blocking guard
      // remains, ignore the stale uncertain notice.
      if (
        incomingAttemptId
        && isObservedReleasedAttempt(activeIdentity, incomingAttemptId)
        && !hasBlockingPendingRefresh(activeIdentity)
      ) {
        return
      }
      const baselineCompletedAttemptId = authState.lastCompletedRefreshAttemptId ?? null
      setUncertainNotice((prev) => {
        if (prev?.sessionKey === sessionKey) {
          // Never allow a less-precise null attemptId event to downgrade an
          // existing exact attemptId notice for the same session.
          if (!incomingAttemptId && prev.attemptId) {
            return prev
          }
          if (
            prev.attemptId === incomingAttemptId
            && prev.baselineCompletedAttemptId === baselineCompletedAttemptId
          ) {
            return prev
          }
        }
        return { sessionKey, attemptId: incomingAttemptId, baselineCompletedAttemptId }
      })
    }

    const onRecovered = (event: Event) => {
      const detail = (event as CustomEvent<{
        identity?: AuthRefreshIdentity | null
        attemptId?: string | null
      }>).detail
      const active = getAuthSessionContext(useAuthStore.getState())
      if (!active || !detail?.identity) return
      if (detail.identity.userId !== active.userId || detail.identity.sessionId !== active.sessionId) {
        return
      }
      const sessionKey = `${active.userId}:${active.sessionId}:${active.authEpoch}`
      setUncertainNotice((prev) => {
        if (!prev || prev.sessionKey !== sessionKey) return prev
        if (prev.attemptId) {
          if (!detail.attemptId || prev.attemptId !== detail.attemptId) return prev
        } else if (
          detail.attemptId
          && prev.baselineCompletedAttemptId
          && detail.attemptId === prev.baselineCompletedAttemptId
        ) {
          return prev
        }
        if (hasBlockingPendingRefresh({ userId: active.userId, sessionId: active.sessionId })) return prev
        return null
      })
      bumpPendingStorage()
    }

    const onReleased = (event: Event) => {
      const detail = (event as CustomEvent<{
        identity?: AuthRefreshIdentity | null
        attemptId?: string | null
      }>).detail
      const active = getAuthSessionContext(useAuthStore.getState())
      if (!active || !detail?.identity || !detail.attemptId) return
      if (detail.identity.userId !== active.userId || detail.identity.sessionId !== active.sessionId) {
        return
      }
      const sessionKey = `${active.userId}:${active.sessionId}:${active.authEpoch}`
      setUncertainNotice((prev) => {
        if (!prev || prev.sessionKey !== sessionKey) return prev
        if (!prev.attemptId || prev.attemptId !== detail.attemptId) return prev
        if (hasBlockingPendingRefresh({ userId: active.userId, sessionId: active.sessionId })) return prev
        return null
      })
      bumpPendingStorage()
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === PENDING_AUTH_REFRESH_KEY || event.key === null) {
        bumpPendingStorage()
      }
    }

    window.addEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onUncertain)
    window.addEventListener(AUTH_REFRESH_RECOVERED_EVENT, onRecovered)
    window.addEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleased)
    window.addEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, bumpPendingStorage)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onUncertain)
      window.removeEventListener(AUTH_REFRESH_RECOVERED_EVENT, onRecovered)
      window.removeEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleased)
      window.removeEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, bumpPendingStorage)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  if (!currentSessionKey || uncertainNotice?.sessionKey !== currentSessionKey) return null

  const handleRelogin = () => {
    const returnTo = buildProtectedReturnTo(location)
    navigate('/login', {
      state: returnTo && sessionContext
        ? { returnTo, returnToUserId: sessionContext.userId }
        : undefined,
    })
  }

  return (
    <div
      className="chrome-bound mx-auto w-full max-w-7xl px-4 pt-2.5 sm:px-6"
      data-testid="auth-refresh-uncertain-banner"
    >
      <div
        role="alert"
        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-[var(--color-surface)] shadow-xs px-3.5 py-2.5 text-[var(--color-text)] fade-in"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
          <p className="min-w-0 text-xs sm:text-sm leading-normal text-[var(--color-text)]">
            {AUTH_REFRESH_UNCERTAIN_MESSAGE}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRelogin}
            className="min-h-[44px] px-3.5 whitespace-nowrap rounded-lg bg-[var(--color-primary)] text-[var(--color-on-primary)] text-xs font-semibold transition-colors hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer inline-flex items-center justify-center"
          >
            重新登录
          </button>
        </div>
      </div>
    </div>
  )
}
