export const PENDING_AUTH_REFRESH_KEY = 'monexus-auth-pending-refresh-v1'
export const AUTH_REFRESH_UNCERTAIN_EVENT = 'monexus:auth-refresh-uncertain'
export const AUTH_REFRESH_UNCERTAIN_MESSAGE =
  '上次登录续签未能确认。为保护其他设备的登录状态，请在此设备重新登录。'

const IDB_DATABASE_NAME = 'monexus-auth-refresh-claims-v1'
const IDB_DATABASE_VERSION = 1
const IDB_STORE_NAME = 'claims'

export interface AuthRefreshIdentity {
  userId: number
  sessionId: string
}

export interface PendingAuthRefresh {
  version: 1
  attemptId: string
  userId: number
  sessionId: string
  startedAt: number
  phase: 'pending' | 'uncertain'
}

interface IndexedDbPendingAuthRefreshRecord extends PendingAuthRefresh {
  sessionKey: string
}

export type PendingAuthRefreshStorageState =
  | { status: 'empty' }
  | { status: 'valid'; marker: PendingAuthRefresh }
  | { status: 'corrupted' }
  | { status: 'unavailable' }

export type ClaimPendingAuthRefreshResult =
  | { ok: true; attempt: PendingAuthRefresh; viaIndexedDb: boolean }
  | {
      ok: false
      reason: 'already_pending' | 'uncertain' | 'corrupted' | 'storage_unavailable' | 'no_cross_tab_facility'
      existing?: PendingAuthRefresh
    }

export class AuthRefreshUncertainError extends Error {
  readonly code = 'AUTH_REFRESH_UNCERTAIN'
  readonly identity: AuthRefreshIdentity | null

  constructor(
    identity: AuthRefreshIdentity | null = null,
    message: string = AUTH_REFRESH_UNCERTAIN_MESSAGE,
  ) {
    super(message)
    this.name = 'AuthRefreshUncertainError'
    this.identity = identity
  }
}

export function isAuthRefreshUncertainError(error: unknown): error is AuthRefreshUncertainError {
  return error instanceof AuthRefreshUncertainError
    || (
      typeof error === 'object'
      && error !== null
      && (error as { code?: unknown }).code === 'AUTH_REFRESH_UNCERTAIN'
    )
}

export function notifyAuthRefreshUncertain(identity: AuthRefreshIdentity | null): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AUTH_REFRESH_UNCERTAIN_EVENT, {
    detail: { identity },
  }))
}

function getSessionKey(identity: AuthRefreshIdentity): string {
  return `${identity.userId}:${identity.sessionId}`
}

function matchesIdentity(
  marker: Pick<PendingAuthRefresh, 'userId' | 'sessionId'>,
  identity: AuthRefreshIdentity,
): boolean {
  return marker.userId === identity.userId && marker.sessionId === identity.sessionId
}

function generateAttemptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6]! & 0x0f) | 0x40
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `attempt-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function parsePendingAuthRefresh(rawValue: string | null): PendingAuthRefresh | null {
  if (!rawValue) return null

  try {
    const parsed = JSON.parse(rawValue) as Partial<PendingAuthRefresh> | null
    if (
      !parsed
      || typeof parsed !== 'object'
      || parsed.version !== 1
      || typeof parsed.attemptId !== 'string'
      || parsed.attemptId.length === 0
      || !Number.isSafeInteger(parsed.userId)
      || typeof parsed.sessionId !== 'string'
      || parsed.sessionId.length === 0
      || typeof parsed.startedAt !== 'number'
      || !Number.isFinite(parsed.startedAt)
      || (parsed.phase !== 'pending' && parsed.phase !== 'uncertain')
    ) {
      return null
    }

    return {
      version: 1,
      attemptId: parsed.attemptId,
      userId: parsed.userId as number,
      sessionId: parsed.sessionId,
      startedAt: parsed.startedAt,
      phase: parsed.phase,
    }
  } catch {
    return null
  }
}

export function readPendingAuthRefreshStorageState(): PendingAuthRefreshStorageState {
  if (typeof window === 'undefined') return { status: 'unavailable' }

  try {
    const rawValue = window.localStorage.getItem(PENDING_AUTH_REFRESH_KEY)
    if (rawValue === null || rawValue === '') return { status: 'empty' }

    const marker = parsePendingAuthRefresh(rawValue)
    if (!marker) return { status: 'corrupted' }
    return { status: 'valid', marker }
  } catch {
    return { status: 'unavailable' }
  }
}

export function readPendingAuthRefresh(): PendingAuthRefresh | null {
  const state = readPendingAuthRefreshStorageState()
  return state.status === 'valid' ? state.marker : null
}

function writeAndVerifyLocalPendingMarker(marker: PendingAuthRefresh): boolean {
  if (typeof window === 'undefined') return false

  try {
    window.localStorage.setItem(PENDING_AUTH_REFRESH_KEY, JSON.stringify(marker))
    const readBack = readPendingAuthRefresh()
    return Boolean(
      readBack
      && readBack.attemptId === marker.attemptId
      && readBack.userId === marker.userId
      && readBack.sessionId === marker.sessionId
      && readBack.phase === marker.phase,
    )
  } catch {
    return false
  }
}

function createPendingMarker(identity: AuthRefreshIdentity): PendingAuthRefresh {
  return {
    version: 1,
    attemptId: generateAttemptId(),
    userId: identity.userId,
    sessionId: identity.sessionId,
    startedAt: Date.now(),
    phase: 'pending',
  }
}

/**
 * Synchronously writes and reads back a pending refresh marker in localStorage.
 * Returns null if a marker for this session already exists, storage is corrupted,
 * or persistence read-back fails.
 */
export function beginPendingAuthRefresh(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId?: string | null,
): PendingAuthRefresh | null {
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'unavailable' || state.status === 'corrupted') {
    return null
  }

  if (state.status === 'valid' && matchesIdentity(state.marker, identity)) {
    if (!lastCompletedAttemptId || state.marker.attemptId !== lastCompletedAttemptId) {
      return null
    }
  }

  const marker = createPendingMarker(identity)
  if (!writeAndVerifyLocalPendingMarker(marker)) {
    return null
  }
  return marker
}

export function isPendingAuthRefreshFor(identity: AuthRefreshIdentity | null): boolean {
  if (!identity) return false
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'corrupted') return true
  return state.status === 'valid' && matchesIdentity(state.marker, identity)
}

export function hasUncertainAuthRefreshFor(identity: AuthRefreshIdentity | null): boolean {
  if (!identity) return false
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'corrupted') return true
  return state.status === 'valid'
    && matchesIdentity(state.marker, identity)
    && state.marker.phase === 'uncertain'
}

function supportsIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function'
}

function openClaimsDatabase(): Promise<IDBDatabase | null> {
  if (!supportsIndexedDb()) return Promise.resolve(null)

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_DATABASE_NAME, IDB_DATABASE_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'sessionKey' })
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function runIndexedDbTransaction<T>(
  operation: (store: IDBObjectStore, setResult: (value: T) => void) => void,
  fallback: T,
): Promise<T> {
  const db = await openClaimsDatabase()
  if (!db) return fallback

  return new Promise<T>((resolve) => {
    let result: T = fallback
    let settled = false
    const finish = (value: T) => {
      if (settled) return
      settled = true
      try {
        db.close()
      } catch {
        // Ignore close errors.
      }
      resolve(value)
    }

    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite')
      const store = tx.objectStore(IDB_STORE_NAME)
      tx.oncomplete = () => finish(result)
      tx.onerror = () => finish(fallback)
      tx.onabort = () => finish(fallback)
      operation(store, (value) => {
        result = value
      })
    } catch {
      finish(fallback)
    }
  })
}

async function claimInIndexedDb(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId?: string | null,
): Promise<{ claimed: true; marker: PendingAuthRefresh } | { claimed: false; existing?: PendingAuthRefresh } | null> {
  if (!supportsIndexedDb()) return null

  const sessionKey = getSessionKey(identity)
  const candidate = createPendingMarker(identity)

  return runIndexedDbTransaction<
    { claimed: true; marker: PendingAuthRefresh } | { claimed: false; existing?: PendingAuthRefresh } | null
  >((store, setResult) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existingRaw = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (existingRaw) {
        const existing = parsePendingAuthRefresh(JSON.stringify(existingRaw))
        if (!existing) {
          setResult({ claimed: false })
          return
        }
        if (
          matchesIdentity(existing, identity)
          && (!lastCompletedAttemptId || existing.attemptId !== lastCompletedAttemptId)
        ) {
          if (existing.phase !== 'uncertain') {
            store.put({ sessionKey, ...existing, phase: 'uncertain' })
          }
          setResult({ claimed: false, existing: { ...existing, phase: 'uncertain' } })
          return
        }
      }

      const record: IndexedDbPendingAuthRefreshRecord = { sessionKey, ...candidate }
      store.put(record)
      setResult({ claimed: true, marker: candidate })
    }
  }, null)
}

async function markIndexedDbClaimUncertain(attempt: PendingAuthRefresh): Promise<void> {
  if (!supportsIndexedDb()) return
  const sessionKey = getSessionKey(attempt)
  await runIndexedDbTransaction<void>((store) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (
        existing
        && existing.attemptId === attempt.attemptId
        && existing.userId === attempt.userId
        && existing.sessionId === attempt.sessionId
      ) {
        store.put({ ...existing, phase: 'uncertain' })
      }
    }
  }, undefined)
}

async function clearIndexedDbClaimIfOwned(attempt: PendingAuthRefresh): Promise<void> {
  if (!supportsIndexedDb()) return
  const sessionKey = getSessionKey(attempt)
  await runIndexedDbTransaction<void>((store) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (
        existing
        && existing.attemptId === attempt.attemptId
        && existing.userId === attempt.userId
        && existing.sessionId === attempt.sessionId
      ) {
        store.delete(sessionKey)
      }
    }
  }, undefined)
}

async function clearIndexedDbClaimsForReplacedIdentity(replacementIdentity: AuthRefreshIdentity): Promise<void> {
  if (!supportsIndexedDb()) return
  const replacementKey = getSessionKey(replacementIdentity)
  await runIndexedDbTransaction<void>((store) => {
    if (typeof store.getAll === 'function') {
      const req = store.getAll()
      req.onsuccess = () => {
        const records = Array.isArray(req.result) ? req.result as Partial<IndexedDbPendingAuthRefreshRecord>[] : []
        for (const record of records) {
          if (typeof record.sessionKey === 'string' && record.sessionKey !== replacementKey) {
            store.delete(record.sessionKey)
          }
        }
      }
    }
  }, undefined)
}

async function clearIndexedDbClaimForSession(identity: AuthRefreshIdentity): Promise<void> {
  if (!supportsIndexedDb()) return
  const sessionKey = getSessionKey(identity)
  await runIndexedDbTransaction<void>((store) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (
        existing
        && existing.userId === identity.userId
        && existing.sessionId === identity.sessionId
      ) {
        store.delete(sessionKey)
      }
    }
  }, undefined)
}

async function reconcileIndexedDbCompletedClaim(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId: string,
): Promise<void> {
  if (!supportsIndexedDb()) return
  const sessionKey = getSessionKey(identity)
  await runIndexedDbTransaction<void>((store) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (
        existing
        && existing.attemptId === lastCompletedAttemptId
        && existing.userId === identity.userId
        && existing.sessionId === identity.sessionId
      ) {
        store.delete(sessionKey)
      }
    }
  }, undefined)
}

/**
 * Reconciles the narrow crash window where `monexus-auth` already persisted a
 * rotated token + `lastCompletedRefreshAttemptId` before the pending refresh
 * marker was removed. Never clears a marker whose `attemptId` does not match.
 */
export async function reconcileCompletedPendingAuthRefresh(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId: string | null | undefined,
): Promise<boolean> {
  if (!lastCompletedAttemptId) return false

  let reconciled = false
  const state = readPendingAuthRefreshStorageState()
  if (
    state.status === 'valid'
    && matchesIdentity(state.marker, identity)
    && state.marker.attemptId === lastCompletedAttemptId
  ) {
    clearPendingAuthRefreshIfOwned(state.marker)
    reconciled = true
  }

  await reconcileIndexedDbCompletedClaim(identity, lastCompletedAttemptId)
  return reconciled
}

/**
 * Atomically claims a single-use refresh rotation attempt before any HTTP call.
 * - With Web Locks (`crossTabLockActive = true`): runs inside the exclusive lock
 *   and writes + verifies `localStorage`.
 * - Without Web Locks: falls back to an atomic IndexedDB `readwrite` transaction
 *   (completed before any network request) and mirrors into `localStorage`.
 * - When neither facility is available, or storage is corrupted/unwritable,
 *   refuses auto-rotation so the browser never blindly replays a rotated cookie.
 */
export async function claimPendingAuthRefresh(
  identity: AuthRefreshIdentity,
  options: {
    crossTabLockActive: boolean
    lastCompletedAttemptId?: string | null
  },
): Promise<ClaimPendingAuthRefreshResult> {
  const localState = readPendingAuthRefreshStorageState()
  if (localState.status === 'corrupted') {
    return { ok: false, reason: 'corrupted' }
  }
  if (localState.status === 'unavailable') {
    return { ok: false, reason: 'storage_unavailable' }
  }

  if (localState.status === 'valid' && matchesIdentity(localState.marker, identity)) {
    if (options.lastCompletedAttemptId && localState.marker.attemptId === options.lastCompletedAttemptId) {
      await reconcileCompletedPendingAuthRefresh(identity, options.lastCompletedAttemptId)
    } else {
      const uncertain = markAuthRefreshUncertain(localState.marker) ?? {
        ...localState.marker,
        phase: 'uncertain' as const,
      }
      return {
        ok: false,
        reason: localState.marker.phase === 'uncertain' ? 'uncertain' : 'already_pending',
        existing: uncertain,
      }
    }
  }

  if (options.crossTabLockActive) {
    const marker = beginPendingAuthRefresh(identity, options.lastCompletedAttemptId)
    if (!marker) {
      return { ok: false, reason: 'storage_unavailable' }
    }
    return { ok: true, attempt: marker, viaIndexedDb: false }
  }

  // No Web Locks available: require IndexedDB atomic readwrite claim.
  if (!supportsIndexedDb()) {
    return { ok: false, reason: 'no_cross_tab_facility' }
  }

  const idbOutcome = await claimInIndexedDb(identity, options.lastCompletedAttemptId)
  if (!idbOutcome) {
    return { ok: false, reason: 'no_cross_tab_facility' }
  }
  if (!idbOutcome.claimed) {
    if (idbOutcome.existing) {
      // Mirror uncertain state to localStorage for synchronous visibility.
      writeAndVerifyLocalPendingMarker(idbOutcome.existing)
    }
    return {
      ok: false,
      reason: idbOutcome.existing?.phase === 'uncertain' ? 'uncertain' : 'already_pending',
      existing: idbOutcome.existing,
    }
  }

  if (!writeAndVerifyLocalPendingMarker(idbOutcome.marker)) {
    await clearIndexedDbClaimIfOwned(idbOutcome.marker)
    return { ok: false, reason: 'storage_unavailable' }
  }

  return { ok: true, attempt: idbOutcome.marker, viaIndexedDb: true }
}

/**
 * Promotes an owned pending attempt to `uncertain` (compare-and-swap on
 * `attemptId`, `userId`, and `sessionId`). Never auto-clears on a timer.
 */
export function markAuthRefreshUncertain(attempt: PendingAuthRefresh): PendingAuthRefresh | null {
  let updated: PendingAuthRefresh | null = null
  const state = readPendingAuthRefreshStorageState()
  if (
    state.status === 'valid'
    && state.marker.attemptId === attempt.attemptId
    && matchesIdentity(state.marker, attempt)
  ) {
    const next: PendingAuthRefresh = {
      ...state.marker,
      phase: 'uncertain',
    }
    if (writeAndVerifyLocalPendingMarker(next)) {
      updated = next
    }
  }

  void markIndexedDbClaimUncertain(attempt)
  return updated
}

/**
 * Removes the pending refresh marker ONLY when the stored marker matches the
 * exact `attemptId`, `userId`, and `sessionId`. Never performs unconditional removal.
 */
export function clearPendingAuthRefreshIfOwned(attempt: PendingAuthRefresh): boolean {
  let cleared = false
  const state = readPendingAuthRefreshStorageState()
  if (
    state.status === 'valid'
    && state.marker.attemptId === attempt.attemptId
    && matchesIdentity(state.marker, attempt)
  ) {
    try {
      window.localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
      cleared = true
    } catch {
      cleared = false
    }
  }

  void clearIndexedDbClaimIfOwned(attempt)
  return cleared
}

/**
 * Clears any pending/uncertain refresh marker belonging to a session that has
 * been replaced by a newly committed login/register/MFA session. Never clears a
 * marker belonging to `replacementIdentity` itself.
 */
export function clearPendingAuthRefreshForReplacedIdentity(
  replacementIdentity: AuthRefreshIdentity,
): boolean {
  let cleared = false
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'corrupted') {
    try {
      window.localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
      cleared = true
    } catch {
      cleared = false
    }
  } else if (state.status === 'valid' && !matchesIdentity(state.marker, replacementIdentity)) {
    cleared = clearPendingAuthRefreshIfOwned(state.marker)
  }

  void clearIndexedDbClaimsForReplacedIdentity(replacementIdentity)
  return cleared
}

/**
 * Clears the pending/uncertain refresh marker belonging to a session that was
 * explicitly terminated on the server (logout or password change). Never clears
 * a marker belonging to a different session.
 */
export function clearPendingAuthRefreshForSession(
  terminatedIdentity: AuthRefreshIdentity,
): boolean {
  let cleared = false
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'valid' && matchesIdentity(state.marker, terminatedIdentity)) {
    cleared = clearPendingAuthRefreshIfOwned(state.marker)
  }

  void clearIndexedDbClaimForSession(terminatedIdentity)
  return cleared
}

export function isOwnedPendingAuthRefresh(attempt: PendingAuthRefresh): boolean {
  const current = readPendingAuthRefresh()
  return Boolean(
    current
    && current.attemptId === attempt.attemptId
    && matchesIdentity(current, attempt),
  )
}
