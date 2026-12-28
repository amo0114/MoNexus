import {
  accessTokenMatchesSession,
  getAuthSessionContext,
  hasUnexpiredAccessToken,
  readPersistedAuthIdentity,
} from './sessionContext'
import { tryGenerateAuthCorrelationId } from './correlationId'
import { useAuthStore } from '../stores/authStore'
import {
  PENDING_AUTH_SESSION_STORAGE_KEY,
  readPendingAuthSessionCommit,
} from './pendingAuthSession'
import {
  notifyAuthRefreshRecovered,
  notifyAuthRefreshReleased,
  parsePendingAuthRefreshMarker,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefreshStorageState,
} from './pendingAuthRefresh'
import {
  isAuthCookieMutationInProgress,
  supportsCrossTabAuthLock,
  subscribeToAuthCookieMutationCompletion,
} from '../api/authCookieLock'

const AUTH_STORAGE_KEY = 'monexus-auth'
const AUTH_SESSION_EVENT_KEY = 'monexus-auth-session-event'
const AUTH_SESSION_CHANNEL_NAME = 'monexus-auth-session-sync-v1'
const MAX_SEEN_AUTH_EVENTS = 100

type AuthSessionEvent = {
  version: 1
  eventId: string
  identity: { userId: number; sessionId: string } | null
}

type AuthRefreshReleasedBroadcast = {
  version: 1
  kind: 'refresh-released'
  identity: { userId: number; sessionId: string }
  attemptId: string
}

const seenAuthEventIds = new Set<string>()
let authSessionChannel: BroadcastChannel | null = null
let lastInvalidatedIdentityKey: string | null = null
let lastInvalidatedAuthEpoch: number | null = null

function getIdentityKey(identity: AuthSessionEvent['identity']): string {
  return identity ? `${identity.userId}:${identity.sessionId}` : 'signed-out'
}

function getCurrentPersistedIdentity(): AuthSessionEvent['identity'] {
  const pendingIdentity = readPendingAuthSessionCommit()
  if (pendingIdentity) return pendingIdentity

  try {
    return readPersistedAuthIdentity(localStorage.getItem(AUTH_STORAGE_KEY))
  } catch {
    return null
  }
}

function readPersistedSameSessionRefreshUpdate(
  localContext: { userId: number; sessionId: string; authEpoch: number },
): { accessToken: string; lastCompletedRefreshAttemptId: string | null } | null {
  try {
    const rawValue = localStorage.getItem(AUTH_STORAGE_KEY)
    if (!rawValue) return null
    const persistedIdentity = readPersistedAuthIdentity(rawValue)
    if (
      !persistedIdentity
      || persistedIdentity.userId !== localContext.userId
      || persistedIdentity.sessionId !== localContext.sessionId
    ) {
      return null
    }
    const parsed = JSON.parse(rawValue) as {
      state?: {
        accessToken?: unknown
        lastCompletedRefreshAttemptId?: unknown
      }
    }
    const accessToken = typeof parsed.state?.accessToken === 'string'
      ? parsed.state.accessToken
      : null
    if (
      !accessToken
      || !accessTokenMatchesSession(accessToken, localContext)
      || !hasUnexpiredAccessToken(accessToken)
    ) {
      return null
    }
    const attemptId = typeof parsed.state?.lastCompletedRefreshAttemptId === 'string'
      && parsed.state.lastCompletedRefreshAttemptId.length > 0
      ? parsed.state.lastCompletedRefreshAttemptId
      : null
    return { accessToken, lastCompletedRefreshAttemptId: attemptId }
  } catch {
    return null
  }
}

export function syncSameSessionAccessTokenFromStorage(): boolean {
  const authState = useAuthStore.getState()
  const localContext = getAuthSessionContext(authState)
  if (!localContext) return false

  const pendingCommit = readPendingAuthSessionCommit()
  if (
    pendingCommit
    && (pendingCommit.userId !== localContext.userId || pendingCommit.sessionId !== localContext.sessionId)
  ) {
    return false
  }

  const persistedUpdate = readPersistedSameSessionRefreshUpdate(localContext)
  if (!persistedUpdate) return false

  const attemptChanged = persistedUpdate.lastCompletedRefreshAttemptId !== null
    && persistedUpdate.lastCompletedRefreshAttemptId !== authState.lastCompletedRefreshAttemptId
  const tokenChanged = persistedUpdate.accessToken !== authState.accessToken
  if (!tokenChanged && !attemptChanged) return false
  if (!attemptChanged && !supportsCrossTabAuthLock()) return false

  const synced = authState.syncAccessTokenFromStorage(
    persistedUpdate.accessToken,
    localContext,
    persistedUpdate.lastCompletedRefreshAttemptId,
  )
  if (synced && persistedUpdate.lastCompletedRefreshAttemptId) {
    notifyAuthRefreshRecovered(
      { userId: localContext.userId, sessionId: localContext.sessionId },
      persistedUpdate.lastCompletedRefreshAttemptId,
    )
  }
  return synced
}

function invalidateIfIdentityChanged(): void {
  const authState = useAuthStore.getState()
  const localContext = getAuthSessionContext(authState)
  const persistedIdentity = getCurrentPersistedIdentity()
  const hasLocalAuthState = authState.isLoggedIn || authState.user !== null || authState.accessToken !== null
  const sameSession = localContext !== null
    ? persistedIdentity?.userId === localContext.userId
      && persistedIdentity.sessionId === localContext.sessionId
    : persistedIdentity === null && !hasLocalAuthState

  if (sameSession) {
    lastInvalidatedIdentityKey = null
    lastInvalidatedAuthEpoch = null
    if (localContext) {
      syncSameSessionAccessTokenFromStorage()
    }
    return
  }

  const identityKey = getIdentityKey(persistedIdentity)
  const hasAlreadyInvalidatedThisIdentity = !authState.user
    && !authState.accessToken
    && lastInvalidatedIdentityKey === identityKey
    && lastInvalidatedAuthEpoch === authState.authEpoch
  if (hasAlreadyInvalidatedThisIdentity) return

  authState.invalidateLocalSessionFromAnotherTab()
  lastInvalidatedIdentityKey = identityKey
  lastInvalidatedAuthEpoch = useAuthStore.getState().authEpoch
}

function handleBroadcastSessionEvent(event: AuthSessionEvent): void {
  if (seenAuthEventIds.has(event.eventId)) return
  seenAuthEventIds.add(event.eventId)
  if (seenAuthEventIds.size > MAX_SEEN_AUTH_EVENTS) {
    const oldestEventId = seenAuthEventIds.values().next().value
    if (oldestEventId) seenAuthEventIds.delete(oldestEventId)
  }
  // Event delivery can lag a newer login/logout. Only the storage snapshot is
  // authoritative; the message merely tells this tab to inspect it again.
  invalidateIfIdentityChanged()
}

function ensureAuthSessionChannel(): BroadcastChannel | null {
  if (authSessionChannel) return authSessionChannel
  if (typeof BroadcastChannel === 'undefined') return null

  try {
    authSessionChannel = new BroadcastChannel(AUTH_SESSION_CHANNEL_NAME)
    authSessionChannel.onmessage = (message: MessageEvent<unknown>) => {
      const event = message.data as Partial<AuthSessionEvent> | null
      if (
        event?.version !== 1
        || typeof event.eventId !== 'string'
        || !('identity' in event)
      ) return
      handleBroadcastSessionEvent(event as AuthSessionEvent)
    }
  } catch {
    authSessionChannel = null
  }

  return authSessionChannel
}

function parseSessionEvent(rawValue: string | null): AuthSessionEvent | null {
  if (!rawValue) return null

  try {
    const event = JSON.parse(rawValue) as Partial<AuthSessionEvent>
    if (event.version !== 1 || typeof event.eventId !== 'string') return null

    if (event.identity === null) return { version: 1, eventId: event.eventId, identity: null }
    if (
      typeof event.identity === 'object'
      && Number.isSafeInteger(event.identity?.userId)
      && typeof event.identity?.sessionId === 'string'
      && event.identity.sessionId.length > 0
    ) {
      return {
        version: 1,
        eventId: event.eventId,
        identity: {
          userId: event.identity.userId as number,
          sessionId: event.identity.sessionId,
        },
      }
    }
  } catch {
    return null
  }

  return null
}

/** Broadcast only the non-secret identity tuple, never an access/refresh token. */
export function broadcastAuthSessionChange(identity: AuthSessionEvent['identity']): void {
  if (typeof window === 'undefined') return

  const eventId = tryGenerateAuthCorrelationId('event')
  if (!eventId) {
    // Without Web Crypto we cannot guarantee a cross-tab-unique eventId for
    // BroadcastChannel/storage dedup; skip the auxiliary wakeup rather than
    // emitting a colliding ID. Authoritative `monexus-auth` storage events and
    // visibility/focus checks still reconcile sibling tabs.
    return
  }

  const event: AuthSessionEvent = {
    version: 1,
    eventId,
    identity,
  }

  ensureAuthSessionChannel()?.postMessage(event)

  try {
    window.localStorage.setItem(AUTH_SESSION_EVENT_KEY, JSON.stringify(event))
    window.localStorage.removeItem(AUTH_SESSION_EVENT_KEY)
  } catch {
    // Cross-tab invalidation is best-effort when browser storage is disabled.
  }
}

/** Broadcast a non-secret attemptId released without cookie rotation (e.g. HTTP 429). */
export function broadcastAuthRefreshReleased(
  identity: { userId: number; sessionId: string },
  attemptId: string,
): void {
  if (typeof window === 'undefined' || !attemptId) return
  const payload: AuthRefreshReleasedBroadcast = {
    version: 1,
    kind: 'refresh-released',
    identity,
    attemptId,
  }
  ensureAuthSessionChannel()?.postMessage(payload)
}

export function subscribeToAuthSessionChanges(): () => void {
  if (typeof window === 'undefined') return () => {}

  let authRecheckPending = false
  const recheckCurrentIdentity = () => {
    if (isAuthCookieMutationInProgress()) {
      authRecheckPending = true
      return
    }
    authRecheckPending = false
    invalidateIfIdentityChanged()
  }

  const handleAuthSessionBroadcast = (event: AuthSessionEvent) => {
    if (isAuthCookieMutationInProgress()) {
      authRecheckPending = true
      return
    }
    handleBroadcastSessionEvent(event)
  }

  const channel = ensureAuthSessionChannel()
  if (channel) {
    channel.onmessage = (message: MessageEvent<unknown>) => {
      const data = message.data as
        | Partial<AuthSessionEvent & AuthRefreshReleasedBroadcast>
        | null
      if (
        data?.version === 1
        && data.kind === 'refresh-released'
        && typeof data.attemptId === 'string'
        && data.attemptId.length > 0
        && data.identity
        && Number.isSafeInteger(data.identity.userId)
        && typeof data.identity.sessionId === 'string'
        && data.identity.sessionId.length > 0
      ) {
        notifyAuthRefreshReleased(
          { userId: data.identity.userId, sessionId: data.identity.sessionId },
          data.attemptId,
        )
        return
      }
      if (
        data?.version !== 1
        || typeof data.eventId !== 'string'
        || !('identity' in data)
      ) return
      handleAuthSessionBroadcast(data as AuthSessionEvent)
    }
  }

  const unsubscribeFromCookieMutations = subscribeToAuthCookieMutationCompletion(() => {
    if (authRecheckPending) recheckCurrentIdentity()
  })
  recheckCurrentIdentity()
  const handleStorage = (event: StorageEvent) => {
    if (event.key === AUTH_STORAGE_KEY) {
      recheckCurrentIdentity()
      return
    }

    if (event.key === PENDING_AUTH_SESSION_STORAGE_KEY) {
      recheckCurrentIdentity()
      return
    }

    if (event.key === PENDING_AUTH_REFRESH_KEY) {
      // Refresh marker tracks rotation state only and must never alter login
      // identity; first sync any verified newer same-session token if present,
      // then record release facts when a competing `pending` claim exited
      // cleanly (IDB is always cleared before localStorage removal, so even if
      // a subsequent attempt Y already occupies the key we preserve X's release
      // fact while banner/SSE stay blocked until Y clears — R5-01 / R5-04).
      if (!isAuthCookieMutationInProgress()) {
        syncSameSessionAccessTokenFromStorage()
      }
      if (event.oldValue) {
        const previousMarker = parsePendingAuthRefreshMarker(event.oldValue)
        const nextMarker = event.newValue ? parsePendingAuthRefreshMarker(event.newValue) : null
        const previousWasRemovedOrReplaced =
          event.newValue === null
          || (nextMarker !== null && nextMarker.attemptId !== previousMarker?.attemptId)
        if (previousMarker?.phase === 'pending' && previousWasRemovedOrReplaced) {
          const currentState = readPendingAuthRefreshStorageState()
          const currentDoesNotHoldPrevious =
            currentState.status === 'empty'
            || (
              currentState.status === 'valid'
              && (
                currentState.marker.attemptId !== previousMarker.attemptId
                || currentState.marker.userId !== previousMarker.userId
                || currentState.marker.sessionId !== previousMarker.sessionId
              )
            )
          const alreadyCompletedInStore =
            useAuthStore.getState().lastCompletedRefreshAttemptId === previousMarker.attemptId
          if (currentDoesNotHoldPrevious && !alreadyCompletedInStore) {
            notifyAuthRefreshReleased(
              { userId: previousMarker.userId, sessionId: previousMarker.sessionId },
              previousMarker.attemptId,
            )
          }
        }
      }
      return
    }

    if (event.key === AUTH_SESSION_EVENT_KEY) {
      const sessionEvent = parseSessionEvent(event.newValue)
      if (sessionEvent) handleAuthSessionBroadcast(sessionEvent)
    }
  }

  window.addEventListener('storage', handleStorage)
  return () => {
    window.removeEventListener('storage', handleStorage)
    unsubscribeFromCookieMutations()
    authSessionChannel?.close()
    authSessionChannel = null
  }
}
