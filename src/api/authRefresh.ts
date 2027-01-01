import axios from 'axios'
import { useAuthStore } from '../stores/authStore'
import {
  isAutoRefreshBlockedForReload,
  registerActiveLocalRefreshAttempt,
  supportsCrossTabAuthLock,
  unregisterActiveLocalRefreshAttempt,
  withAuthCookieMutationLock,
} from './authCookieLock'
import {
  broadcastAuthRefreshReleased,
  broadcastAuthSessionChange,
} from '../auth/sessionStorageSync'
import { readPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import {
  AuthRefreshUncertainError,
  claimPendingAuthRefresh,
  clearPendingAuthRefreshIfOwnedAsync,
  isOwnedPendingAuthRefresh,
  markAuthRefreshUncertain,
  notifyAuthRefreshRecovered,
  notifyAuthRefreshReleased,
  notifyAuthRefreshUncertain,
  reconcileCompletedPendingAuthRefresh,
  type PendingAuthRefresh,
} from '../auth/pendingAuthRefresh'
import {
  accessTokenMatchesSession,
  AuthSessionChangedError,
  getAuthSessionContext,
  hasUnexpiredAccessToken,
  isStructurallyValidJwt,
  matchesAuthSessionContext,
  readAccessTokenIdentity,
  readPersistedAuthIdentity,
  type AuthSessionContext,
} from '../auth/sessionContext'

type PersistedAuthState = {
  state?: {
    user?: { id?: unknown } | null
    accessToken?: unknown
    lastCompletedRefreshAttemptId?: unknown
  }
}

export type PersistedAuthSnapshot = {
  status: 'empty' | 'valid' | 'corrupted' | 'unavailable'
  available: boolean
  identity: { userId: number; sessionId: string } | null
  accessToken: string | null
  lastCompletedRefreshAttemptId: string | null
}

const refreshPromises = new Map<string, Promise<string>>()
export const AUTH_REFRESH_TIMEOUT_MS = 15_000

export function readPersistedAuthSnapshot(): PersistedAuthSnapshot {
  if (typeof window === 'undefined') {
    return { status: 'unavailable', available: false, identity: null, accessToken: null, lastCompletedRefreshAttemptId: null }
  }

  try {
    const rawValue = window.localStorage.getItem('monexus-auth')
    if (rawValue === null) {
      return { status: 'empty', available: true, identity: null, accessToken: null, lastCompletedRefreshAttemptId: null }
    }
    if (rawValue === '') {
      return { status: 'corrupted', available: false, identity: null, accessToken: null, lastCompletedRefreshAttemptId: null }
    }

    const persisted = JSON.parse(rawValue) as PersistedAuthState
    if (!persisted || typeof persisted !== 'object' || Array.isArray(persisted)) {
      return { status: 'corrupted', available: false, identity: null, accessToken: null, lastCompletedRefreshAttemptId: null }
    }
    const attemptId = persisted.state?.lastCompletedRefreshAttemptId
    return {
      status: 'valid',
      available: true,
      identity: readPersistedAuthIdentity(rawValue),
      accessToken: typeof persisted.state?.accessToken === 'string'
        ? persisted.state.accessToken
        : null,
      lastCompletedRefreshAttemptId: typeof attemptId === 'string' && attemptId.length > 0
        ? attemptId
        : null,
    }
  } catch {
    return { status: 'corrupted', available: false, identity: null, accessToken: null, lastCompletedRefreshAttemptId: null }
  }
}

function getCurrentAuthSessionContext(): AuthSessionContext | null {
  return getAuthSessionContext(useAuthStore.getState())
}

function isCurrentAuthSession(context: AuthSessionContext): boolean {
  return matchesAuthSessionContext(getCurrentAuthSessionContext(), context)
}

function persistedIdentityMatches(
  snapshot: PersistedAuthSnapshot,
  context: AuthSessionContext,
): boolean {
  return snapshot.identity?.userId === context.userId
    && snapshot.identity.sessionId === context.sessionId
}

function hasConflictingPendingSessionCommit(context: AuthSessionContext): boolean {
  const pendingCommit = readPendingAuthSessionCommit()
  return Boolean(
    pendingCommit
    && (pendingCommit.userId !== context.userId || pendingCommit.sessionId !== context.sessionId),
  )
}

export function invalidateLocalSessionSafely(context: AuthSessionContext): void {
  if (!isCurrentAuthSession(context)) return

  if (hasConflictingPendingSessionCommit(context)) {
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    return
  }

  const persistedAuth = readPersistedAuthSnapshot()
  if (persistedAuth.available && !persistedIdentityMatches(persistedAuth, context)) {
    // A different tab now owns the shared storage/cookie identity. Clear only
    // this tab so an older response cannot erase that tab's persisted login.
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    return
  }

  useAuthStore.getState().logout(context)
  broadcastAuthSessionChange(null)
}

function assertPersistedIdentityMatches(context: AuthSessionContext): PersistedAuthSnapshot {
  if (hasConflictingPendingSessionCommit(context)) {
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    throw new AuthSessionChangedError()
  }

  const snapshot = readPersistedAuthSnapshot()
  if (!snapshot.available) {
    // Shared auth storage is corrupted or unreadable: fail closed and refuse
    // auto-rotation rather than risking a replay on an unverified session.
    const identity = { userId: context.userId, sessionId: context.sessionId }
    notifyAuthRefreshUncertain(identity)
    throw new AuthRefreshUncertainError(identity)
  }
  if (!persistedIdentityMatches(snapshot, context)) {
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    throw new AuthSessionChangedError()
  }

  return snapshot
}

function isTerminalRefreshError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false
  return error.response?.status === 400 || error.response?.status === 401
}

function isRateLimitRefreshError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false
  return error.response?.status === 429
}

function isServerSessionChangedError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false
  return error.response?.status === 409 && error.response?.data?.error?.code === 'SESSION_CHANGED'
}

type AuthoritativeRefreshPrecheck =
  | { status: 'proceed'; persistedAuth: PersistedAuthSnapshot }
  | {
      status: 'adopt_token'
      token: string
      lastCompletedRefreshAttemptId: string | null
      alreadyInStore: boolean
    }
  | { status: 'session_changed'; invalidateLocalTab: boolean }
  | { status: 'storage_unreadable' }
  | { status: 'reload_blocked' }

function inspectAuthoritativeStateBeforePost(
  staleToken: string,
  context: AuthSessionContext,
  crossTabLockActive: boolean,
): AuthoritativeRefreshPrecheck {
  if (!isCurrentAuthSession(context)) {
    return { status: 'session_changed', invalidateLocalTab: false }
  }
  if (hasConflictingPendingSessionCommit(context)) {
    return { status: 'session_changed', invalidateLocalTab: true }
  }

  const persistedAuth = readPersistedAuthSnapshot()
  if (!persistedAuth.available) {
    return { status: 'storage_unreadable' }
  }
  if (!persistedIdentityMatches(persistedAuth, context)) {
    return { status: 'session_changed', invalidateLocalTab: true }
  }

  const newerSameSessionToken = persistedAuth.accessToken
  if (
    newerSameSessionToken
    && newerSameSessionToken !== staleToken
    && accessTokenMatchesSession(newerSameSessionToken, context)
    && hasUnexpiredAccessToken(newerSameSessionToken)
  ) {
    if (useAuthStore.getState().accessToken === newerSameSessionToken) {
      return {
        status: 'adopt_token',
        token: newerSameSessionToken,
        lastCompletedRefreshAttemptId: persistedAuth.lastCompletedRefreshAttemptId,
        alreadyInStore: true,
      }
    }

    const hasVerifiableCompletionProof =
      persistedAuth.lastCompletedRefreshAttemptId !== null
      && persistedAuth.lastCompletedRefreshAttemptId !== useAuthStore.getState().lastCompletedRefreshAttemptId

    if (!crossTabLockActive && !hasVerifiableCompletionProof) {
      // Without a browser-wide lock or verifiable completion proof, do not
      // adopt an unverified token or race its single-use refresh cookie.
      return { status: 'session_changed', invalidateLocalTab: true }
    }

    return {
      status: 'adopt_token',
      token: newerSameSessionToken,
      lastCompletedRefreshAttemptId: persistedAuth.lastCompletedRefreshAttemptId,
      alreadyInStore: false,
    }
  }

  if (isAutoRefreshBlockedForReload()) {
    return { status: 'reload_blocked' }
  }

  return { status: 'proceed', persistedAuth }
}

function finalizeNonProceedPrecheck(
  check: Exclude<AuthoritativeRefreshPrecheck, { status: 'proceed' }>,
  context: AuthSessionContext,
  identity: { userId: number; sessionId: string },
): string {
  if (check.status === 'adopt_token') {
    if (check.alreadyInStore) {
      return check.token
    }
    if (
      !useAuthStore.getState().syncAccessTokenFromStorage(
        check.token,
        context,
        check.lastCompletedRefreshAttemptId,
      )
    ) {
      throw new AuthSessionChangedError()
    }
    if (check.lastCompletedRefreshAttemptId) {
      notifyAuthRefreshRecovered(identity, check.lastCompletedRefreshAttemptId)
    }
    return check.token
  }
  if (check.status === 'session_changed') {
    if (check.invalidateLocalTab) {
      useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    }
    throw new AuthSessionChangedError()
  }
  if (check.status === 'storage_unreadable') {
    notifyAuthRefreshUncertain(identity)
    throw new AuthRefreshUncertainError(identity)
  }
  throw new Error('Page reload in progress')
}

function verifyTokenPersisted(
  context: AuthSessionContext,
  accessToken: string,
  attemptId: string,
): boolean {
  const persistedAfterCommit = readPersistedAuthSnapshot()
  return persistedAfterCommit.available
    && persistedIdentityMatches(persistedAfterCommit, context)
    && persistedAfterCommit.accessToken === accessToken
    && persistedAfterCommit.lastCompletedRefreshAttemptId === attemptId
}

async function refreshWithinCookieLock(
  staleToken: string,
  context: AuthSessionContext,
): Promise<string> {
  return withAuthCookieMutationLock(async () => {
    if (!isCurrentAuthSession(context)) throw new AuthSessionChangedError()

    let persistedAuth = assertPersistedIdentityMatches(context)
    const identity = { userId: context.userId, sessionId: context.sessionId }

    const crossTabLockActive = supportsCrossTabAuthLock()

    // Close the narrow window where a previous refresh committed its token +
    // attemptId to `monexus-auth` right before removing the pending marker.
    if (persistedAuth.lastCompletedRefreshAttemptId) {
      await reconcileCompletedPendingAuthRefresh(identity, persistedAuth.lastCompletedRefreshAttemptId, {
        crossTabLockActive,
      })
    }

    // Re-read authoritative shared state AFTER any async IndexedDB reconciliation.
    const preClaimCheck = inspectAuthoritativeStateBeforePost(staleToken, context, crossTabLockActive)
    if (preClaimCheck.status !== 'proceed') {
      return finalizeNonProceedPrecheck(preClaimCheck, context, identity)
    }
    persistedAuth = preClaimCheck.persistedAuth

    let postClaimCheck: AuthoritativeRefreshPrecheck = preClaimCheck
    const claim = await claimPendingAuthRefresh(identity, {
      crossTabLockActive,
      lastCompletedAttemptId: persistedAuth.lastCompletedRefreshAttemptId,
      beforeCommitMirror: () => {
        postClaimCheck = inspectAuthoritativeStateBeforePost(staleToken, context, crossTabLockActive)
        return postClaimCheck.status === 'proceed'
      },
    })
    if (!claim.ok) {
      if (claim.reason === 'aborted_before_commit' && postClaimCheck.status !== 'proceed') {
        return finalizeNonProceedPrecheck(postClaimCheck, context, identity)
      }
      // If async IndexedDB coordination returned an existing claim while a
      // sibling tab already replaced identity or completed this same-session
      // refresh, reconcile/adopt the fresh authoritative state instead of
      // falsely surfacing an uncertain prompt for a stale snapshot.
      if (!crossTabLockActive) {
        const afterFailedClaim = inspectAuthoritativeStateBeforePost(staleToken, context, crossTabLockActive)
        if (afterFailedClaim.status === 'session_changed') {
          return finalizeNonProceedPrecheck(afterFailedClaim, context, identity)
        }
        // Preserve fail-closed protection whenever pending storage itself is
        // corrupted or unavailable; only adopt a sibling token when pending
        // storage integrity was not violated.
        if (
          claim.reason !== 'corrupted'
          && claim.reason !== 'storage_unavailable'
          && claim.reason !== 'crypto_unavailable'
          && afterFailedClaim.status === 'adopt_token'
        ) {
          if (afterFailedClaim.lastCompletedRefreshAttemptId) {
            await reconcileCompletedPendingAuthRefresh(identity, afterFailedClaim.lastCompletedRefreshAttemptId, {
              crossTabLockActive,
            })
            const rechecked = inspectAuthoritativeStateBeforePost(staleToken, context, crossTabLockActive)
            if (rechecked.status !== 'proceed') {
              return finalizeNonProceedPrecheck(rechecked, context, identity)
            }
          }
          return finalizeNonProceedPrecheck(afterFailedClaim, context, identity)
        }
      }
      const existingAttemptId = claim.existing?.attemptId ?? null
      notifyAuthRefreshUncertain(identity, existingAttemptId)
      throw new AuthRefreshUncertainError(identity, undefined, existingAttemptId)
    }

    const attempt: PendingAuthRefresh = claim.attempt
    const skipIndexedDb = !claim.viaIndexedDb
    if (claim.replacedConfirmedNonRotated) {
      // The previous non-rotated attempt (e.g. 429 whose IDB cleanup transiently
      // failed) is now confirmed evicted from IndexedDB and overwritten in
      // localStorage by `attempt`; publish its release fact while `attempt`
      // keeps blocking guards active until `attempt` itself finishes.
      notifyAuthRefreshReleased(identity, claim.replacedConfirmedNonRotated.attemptId)
      broadcastAuthRefreshReleased(identity, claim.replacedConfirmedNonRotated.attemptId)
    }

    const refreshController = new AbortController()
    const refreshTimeout = setTimeout(
      () => refreshController.abort(),
      AUTH_REFRESH_TIMEOUT_MS,
    )
    let data: { accessToken?: unknown } | undefined
    registerActiveLocalRefreshAttempt(attempt)
    try {
      const response = await axios.post<{ accessToken: string }>(
        '/api/auth/refresh',
        { expectedSessionId: context.sessionId },
        {
          withCredentials: true,
          timeout: AUTH_REFRESH_TIMEOUT_MS,
          signal: refreshController.signal,
        },
      )
      data = response.data
    } catch (error) {
      if (isRateLimitRefreshError(error)) {
        // Rate-limited before server rotation: await exact cleanup of both
        // localStorage and IndexedDB; broadcast release ONLY when cleanup is
        // confirmed complete (if IDB transiently failed, exact attemptId recovery
        // is recorded for when IDB returns without falsely claiming released).
        const cleanup = await clearPendingAuthRefreshIfOwnedAsync(attempt, {
          skipIndexedDb,
          recordNonRotatedOnIdbFailure: true,
        })
        if (cleanup.confirmedClear) {
          notifyAuthRefreshReleased(identity, attempt.attemptId)
          broadcastAuthRefreshReleased(identity, attempt.attemptId)
        }
      } else if (isTerminalRefreshError(error) || isServerSessionChangedError(error)) {
        // Definite server rejection: await exact cleanup of our own pending marker.
        await clearPendingAuthRefreshIfOwnedAsync(attempt, {
          skipIndexedDb,
          recordNonRotatedOnIdbFailure: true,
        })
      } else {
        // Timeout, abort, network drop, or 5xx: server may have committed the
        // rotation. Persist uncertain protection so we never replay the old cookie.
        markAuthRefreshUncertain(attempt, { skipIndexedDb })
      }
      throw error
    } finally {
      clearTimeout(refreshTimeout)
      unregisterActiveLocalRefreshAttempt(attempt)
    }

    // Re-check session ownership after network I/O before mutating local or shared state.
    if (!isCurrentAuthSession(context) || hasConflictingPendingSessionCommit(context)) {
      await clearPendingAuthRefreshIfOwnedAsync(attempt, { skipIndexedDb })
      throw new AuthSessionChangedError()
    }

    const persistedAfterResponse = readPersistedAuthSnapshot()
    if (!persistedAfterResponse.available) {
      markAuthRefreshUncertain(attempt, { skipIndexedDb })
      notifyAuthRefreshUncertain(identity, attempt.attemptId)
      throw new AuthRefreshUncertainError(identity, undefined, attempt.attemptId)
    }
    if (!persistedIdentityMatches(persistedAfterResponse, context)) {
      await clearPendingAuthRefreshIfOwnedAsync(attempt, { skipIndexedDb })
      useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
      throw new AuthSessionChangedError()
    }

    const nextAccessToken = typeof data?.accessToken === 'string' ? data.accessToken : null
    const parsedIdentity = readAccessTokenIdentity(nextAccessToken)
    if (
      !nextAccessToken
      || !isStructurallyValidJwt(nextAccessToken)
      || !parsedIdentity
      || parsedIdentity.userId !== context.userId
      || parsedIdentity.sessionId !== context.sessionId
      || parsedIdentity.expiresAt === null
      || !Number.isFinite(parsedIdentity.expiresAt)
      || !hasUnexpiredAccessToken(nextAccessToken)
    ) {
      // HTTP 200 with missing, structurally malformed, mismatched, missing-exp,
      // or already-expired token: server may have rotated the cookie. Never clear the pending guard.
      markAuthRefreshUncertain(attempt, { skipIndexedDb })
      notifyAuthRefreshUncertain(identity, attempt.attemptId)
      throw new AuthRefreshUncertainError(identity, undefined, attempt.attemptId)
    }

    if (!isOwnedPendingAuthRefresh(attempt)) {
      throw new AuthSessionChangedError()
    }

    const committed = useAuthStore.getState().setAccessTokenForSession(
      nextAccessToken,
      context,
      attempt.attemptId,
    )
    if (!committed || !verifyTokenPersisted(context, nextAccessToken, attempt.attemptId)) {
      markAuthRefreshUncertain(attempt, { skipIndexedDb })
      notifyAuthRefreshUncertain(identity, attempt.attemptId)
      throw new AuthRefreshUncertainError(identity, undefined, attempt.attemptId)
    }

    await clearPendingAuthRefreshIfOwnedAsync(attempt, { skipIndexedDb })
    notifyAuthRefreshRecovered(identity, attempt.attemptId)
    broadcastAuthSessionChange({ userId: context.userId, sessionId: context.sessionId })
    return nextAccessToken
  }, { kind: 'refresh' })
}

/** Refresh once per captured user/session/epoch, never for a newer identity. */
export async function refreshAccessToken(
  staleToken = useAuthStore.getState().accessToken,
  context = getCurrentAuthSessionContext(),
): Promise<string> {
  if (!staleToken || !context || !isCurrentAuthSession(context)) {
    throw new AuthSessionChangedError()
  }

  const inFlightKey = `${context.userId}:${context.sessionId}:${context.authEpoch}`
  let refreshPromise = refreshPromises.get(inFlightKey)
  if (!refreshPromise) {
    refreshPromise = refreshWithinCookieLock(staleToken, context)
    refreshPromises.set(inFlightKey, refreshPromise)
  }

  try {
    return await refreshPromise
  } catch (error) {
    if (
      isCurrentAuthSession(context)
      && (isTerminalRefreshError(error) || isServerSessionChangedError(error))
    ) {
      invalidateLocalSessionSafely(context)
    }
    throw error
  } finally {
    if (refreshPromises.get(inFlightKey) === refreshPromise) {
      refreshPromises.delete(inFlightKey)
    }
  }
}
