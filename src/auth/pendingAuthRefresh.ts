import { tryGenerateAuthCorrelationId } from './correlationId'

export const PENDING_AUTH_REFRESH_KEY = 'monexus-auth-pending-refresh-v1'
export const AUTH_REFRESH_UNCERTAIN_EVENT = 'monexus:auth-refresh-uncertain'
export const AUTH_REFRESH_RECOVERED_EVENT = 'monexus:auth-refresh-recovered'
export const AUTH_REFRESH_RELEASED_EVENT = 'monexus:auth-refresh-released'
export const AUTH_REFRESH_STORAGE_CHANGED_EVENT = 'monexus:auth-refresh-storage-changed'
export const AUTH_REFRESH_UNCERTAIN_MESSAGE =
  '上次登录续签未能确认。为保护其他设备的登录状态，请在此设备重新登录。'

export const INDEXEDDB_OPERATION_TIMEOUT_MS = 3_000

const IDB_DATABASE_NAME = 'monexus-auth-refresh-claims-v1'
const IDB_DATABASE_VERSION = 1
const IDB_STORE_NAME = 'claims'

export interface AuthRefreshIdentity {
  userId: number
  sessionId: string
}

export interface CapturedPendingAuthRefreshTarget {
  userId: number
  sessionId: string
  attemptId: string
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
  | {
      ok: true
      attempt: PendingAuthRefresh
      viaIndexedDb: boolean
      replacedConfirmedNonRotated?: PendingAuthRefresh | null
    }
  | {
      ok: false
      reason:
        | 'already_pending'
        | 'uncertain'
        | 'corrupted'
        | 'storage_unavailable'
        | 'crypto_unavailable'
        | 'no_cross_tab_facility'
        | 'aborted_before_commit'
      existing?: PendingAuthRefresh
    }

export class AuthRefreshUncertainError extends Error {
  readonly code = 'AUTH_REFRESH_UNCERTAIN'
  readonly identity: AuthRefreshIdentity | null
  readonly attemptId: string | null

  constructor(
    identity: AuthRefreshIdentity | null = null,
    message: string = AUTH_REFRESH_UNCERTAIN_MESSAGE,
    attemptId: string | null = null,
  ) {
    super(message)
    this.name = 'AuthRefreshUncertainError'
    this.identity = identity
    this.attemptId = attemptId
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

export function notifyAuthRefreshUncertain(
  identity: AuthRefreshIdentity | null,
  attemptId: string | null = null,
): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AUTH_REFRESH_UNCERTAIN_EVENT, {
    detail: { identity, attemptId },
  }))
}

export function notifyAuthRefreshRecovered(
  identity: AuthRefreshIdentity,
  attemptId: string,
): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AUTH_REFRESH_RECOVERED_EVENT, {
    detail: { identity, attemptId },
  }))
}

export type IndexedDbClearStatus = 'cleared' | 'not_owned' | 'failed'

export interface ClearPendingAuthRefreshResult {
  localCleared: boolean
  idbStatus: IndexedDbClearStatus | 'skipped'
  /**
   * True only when localStorage no longer holds this attempt AND IndexedDB
   * (if used) explicitly confirmed deletion or non-ownership.
   */
  confirmedClear: boolean
}

const MAX_TRACKED_ATTEMPTS = 32
const observedReleasedAttempts = new Set<string>()
const confirmedNonRotatedIdbAttempts = new Set<string>()

function attemptTupleKey(identity: AuthRefreshIdentity, attemptId: string): string {
  return `${identity.userId}:${identity.sessionId}:${attemptId}`
}

function addBoundedKey(set: Set<string>, key: string): void {
  if (set.has(key)) return
  set.add(key)
  if (set.size > MAX_TRACKED_ATTEMPTS) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

export function isObservedReleasedAttempt(
  identity: AuthRefreshIdentity | null,
  attemptId: string | null | undefined,
): boolean {
  if (!identity || !attemptId) return false
  return observedReleasedAttempts.has(attemptTupleKey(identity, attemptId))
}

function recordConfirmedNonRotatedIdbAttempt(attempt: Pick<PendingAuthRefresh, 'userId' | 'sessionId' | 'attemptId'>): void {
  addBoundedKey(confirmedNonRotatedIdbAttempts, attemptTupleKey(attempt, attempt.attemptId))
}

function isConfirmedNonRotatedIdbAttempt(attempt: Pick<PendingAuthRefresh, 'userId' | 'sessionId' | 'attemptId'>): boolean {
  return confirmedNonRotatedIdbAttempts.has(attemptTupleKey(attempt, attempt.attemptId))
}

function consumeConfirmedNonRotatedIdbAttempt(attempt: Pick<PendingAuthRefresh, 'userId' | 'sessionId' | 'attemptId'>): void {
  confirmedNonRotatedIdbAttempts.delete(attemptTupleKey(attempt, attempt.attemptId))
}

function dispatchPendingStorageChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(AUTH_REFRESH_STORAGE_CHANGED_EVENT))
}

/**
 * Emitted when a pending refresh claim exited cleanly WITHOUT rotating the
 * refresh cookie (e.g. HTTP 429 rate limit), allowing sibling tabs bound to
 * that exact attemptId to release any transient waiting prompt.
 */
export function notifyAuthRefreshReleased(
  identity: AuthRefreshIdentity,
  attemptId: string,
): void {
  if (attemptId) {
    addBoundedKey(observedReleasedAttempts, attemptTupleKey(identity, attemptId))
  }
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AUTH_REFRESH_RELEASED_EVENT, {
    detail: { identity, attemptId },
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

function generateAttemptId(): string | null {
  return tryGenerateAuthCorrelationId('attempt')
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
    // Only strict key absence (`null`) is empty; an empty string `''` indicates
    // corrupted or truncated persistence and must fail closed.
    if (rawValue === null) return { status: 'empty' }
    if (rawValue === '') return { status: 'corrupted' }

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

function createPendingMarker(
  identity: AuthRefreshIdentity,
  attemptId?: string,
): PendingAuthRefresh | null {
  const resolvedAttemptId = attemptId ?? generateAttemptId()
  if (!resolvedAttemptId) return null
  return {
    version: 1,
    attemptId: resolvedAttemptId,
    userId: identity.userId,
    sessionId: identity.sessionId,
    startedAt: Date.now(),
    phase: 'pending',
  }
}

/**
 * Synchronously writes and reads back a pending refresh marker in localStorage.
 * Returns null if a marker for this session already exists, storage is corrupted,
 * Web Crypto is unavailable, or persistence read-back fails.
 */
export function beginPendingAuthRefresh(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId?: string | null,
  attemptId?: string,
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

  const marker = createPendingMarker(identity, attemptId)
  if (!marker) {
    return null
  }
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

function readCurrentPersistedAuthIdentitySafe(): AuthRefreshIdentity | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem('monexus-auth')
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      state?: {
        user?: { id?: unknown } | null
        sessionId?: unknown
      }
    } | null
    const userId = parsed?.state?.user?.id
    const sessionId = parsed?.state?.sessionId
    if (typeof userId === 'number' && Number.isSafeInteger(userId) && typeof sessionId === 'string' && sessionId.length > 0) {
      return { userId, sessionId }
    }
    return null
  } catch {
    return null
  }
}

let indexedDbTimeoutOverrideMs: number | null = null

export function setIndexedDbOperationTimeoutForTests(timeoutMs: number | null): void {
  indexedDbTimeoutOverrideMs = timeoutMs
}

function getIndexedDbTimeoutMs(): number {
  return indexedDbTimeoutOverrideMs ?? INDEXEDDB_OPERATION_TIMEOUT_MS
}

function openClaimsDatabase(timeoutMs: number = getIndexedDbTimeoutMs()): Promise<IDBDatabase | null> {
  if (!supportsIndexedDb()) return Promise.resolve(null)

  return new Promise((resolve) => {
    let settled = false
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        if (db) {
          try {
            db.close()
          } catch {
            // Ignore late-open close errors.
          }
        }
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(db)
    }

    const timer = setTimeout(() => finish(null), Math.max(1, timeoutMs))

    try {
      const request = indexedDB.open(IDB_DATABASE_NAME, IDB_DATABASE_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'sessionKey' })
        }
      }
      request.onsuccess = () => finish(request.result)
      request.onerror = () => finish(null)
      request.onblocked = () => finish(null)
    } catch {
      finish(null)
    }
  })
}

async function runIndexedDbTransaction<T>(
  operation: (store: IDBObjectStore, setResult: (value: T) => void) => void,
  fallback: T,
  timeoutMs: number = getIndexedDbTimeoutMs(),
): Promise<T> {
  const db = await openClaimsDatabase(timeoutMs)
  if (!db) return fallback

  return new Promise<T>((resolve) => {
    let result: T = fallback
    let settled = false
    let tx: IDBTransaction | null = null
    const finish = (value: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        db.close()
      } catch {
        // Ignore close errors.
      }
      resolve(value)
    }

    const timer = setTimeout(() => {
      if (tx) {
        try {
          tx.abort()
        } catch {
          // Ignore abort errors on already-finished transactions.
        }
      }
      finish(fallback)
    }, Math.max(1, timeoutMs))

    try {
      tx = db.transaction(IDB_STORE_NAME, 'readwrite')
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

type PendingStorageClaimIntegrity =
  | { ok: true }
  | {
      ok: false
      reason: 'corrupted' | 'storage_unavailable' | 'already_pending' | 'uncertain'
      existing?: PendingAuthRefresh
    }

function checkPendingStorageIntegrityForClaim(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId?: string | null,
  options?: {
    allowConfirmedNonRotated?: boolean
    allowedReplacedAttempt?: PendingAuthRefresh | null
  },
): PendingStorageClaimIntegrity {
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'corrupted') {
    return { ok: false, reason: 'corrupted' }
  }
  if (state.status === 'unavailable') {
    return { ok: false, reason: 'storage_unavailable' }
  }
  if (state.status === 'valid' && matchesIdentity(state.marker, identity)) {
    const matchesCompleted = Boolean(
      lastCompletedAttemptId && state.marker.attemptId === lastCompletedAttemptId,
    )
    const matchesConfirmedNonRotated = Boolean(
      options?.allowConfirmedNonRotated && isConfirmedNonRotatedIdbAttempt(state.marker),
    )
    const matchesReplaced = Boolean(
      options?.allowedReplacedAttempt
      && state.marker.attemptId === options.allowedReplacedAttempt.attemptId
      && matchesIdentity(state.marker, options.allowedReplacedAttempt),
    )
    if (!matchesCompleted && !matchesConfirmedNonRotated && !matchesReplaced) {
      return {
        ok: false,
        reason: state.marker.phase === 'uncertain' ? 'uncertain' : 'already_pending',
        existing: state.marker,
      }
    }
  }
  return { ok: true }
}

async function claimInIndexedDb(
  identity: AuthRefreshIdentity,
  attemptId: string,
  lastCompletedAttemptId?: string | null,
  beforeCommit?: () => boolean,
): Promise<
  | { claimed: true; marker: PendingAuthRefresh; replacedConfirmedNonRotated: PendingAuthRefresh | null }
  | {
      claimed: false
      existing?: PendingAuthRefresh
      abortedBeforeCommit?: boolean
      integrityFailure?: Exclude<PendingStorageClaimIntegrity, { ok: true }>
    }
  | null
> {
  if (!supportsIndexedDb()) return null

  const sessionKey = getSessionKey(identity)
  const candidate = createPendingMarker(identity, attemptId)
  if (!candidate) return null

  return runIndexedDbTransaction<
    | { claimed: true; marker: PendingAuthRefresh; replacedConfirmedNonRotated: PendingAuthRefresh | null }
    | {
        claimed: false
        existing?: PendingAuthRefresh
        abortedBeforeCommit?: boolean
        integrityFailure?: Exclude<PendingStorageClaimIntegrity, { ok: true }>
      }
    | null
  >((store, setResult) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existingRaw = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      let replacedConfirmedNonRotated: PendingAuthRefresh | null = null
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
          if (isConfirmedNonRotatedIdbAttempt(existing)) {
            // Exact attemptId previously confirmed as definite non-rotation
            // rejection (e.g. HTTP 429) whose IDB delete transiently failed.
            // Safe to replace atomically inside this readwrite transaction.
            replacedConfirmedNonRotated = existing
          } else {
            // Without Web Locks, another tab may legitimately still be running this
            // attempt. Keep its existing phase intact while refusing a second claim.
            setResult({ claimed: false, existing })
            return
          }
        }
      }

      const integrity = checkPendingStorageIntegrityForClaim(identity, lastCompletedAttemptId, {
        allowConfirmedNonRotated: true,
      })
      if (!integrity.ok) {
        setResult({ claimed: false, integrityFailure: integrity })
        return
      }

      if (beforeCommit && !beforeCommit()) {
        setResult({ claimed: false, abortedBeforeCommit: true })
        return
      }

      const record: IndexedDbPendingAuthRefreshRecord = { sessionKey, ...candidate }
      store.put(record)
      // Do NOT consume `replacedConfirmedNonRotated` here: `runIndexedDbTransaction`
      // only resolves this result inside `tx.oncomplete`. If the transaction aborts,
      // errors, or times out before committing, recovery eligibility MUST stay intact.
      setResult({ claimed: true, marker: candidate, replacedConfirmedNonRotated })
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

async function clearIndexedDbClaimIfOwned(
  attempt: PendingAuthRefresh,
): Promise<IndexedDbClearStatus> {
  if (!supportsIndexedDb()) return 'failed'
  const sessionKey = getSessionKey(attempt)
  return runIndexedDbTransaction<IndexedDbClearStatus>((store, setResult) => {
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
        setResult('cleared')
        return
      }
      setResult('not_owned')
    }
  }, 'failed')
}

/**
 * Captures the currently stored pending/uncertain refresh attempt belonging to
 * a different session right before identity replacement persists, so cleanup
 * performs strict attempt-level CAS and can never delete a newer session's claim.
 */
export function capturePendingAuthRefreshForReplacement(
  replacementIdentity: AuthRefreshIdentity,
): CapturedPendingAuthRefreshTarget | null {
  const state = readPendingAuthRefreshStorageState()
  if (state.status !== 'valid' || matchesIdentity(state.marker, replacementIdentity)) {
    return null
  }
  return {
    userId: state.marker.userId,
    sessionId: state.marker.sessionId,
    attemptId: state.marker.attemptId,
  }
}

async function clearIndexedDbClaimForCapturedReplacement(
  replacementIdentity: AuthRefreshIdentity,
  options: {
    capturedAttempt: CapturedPendingAuthRefreshTarget | null
    verifiedPersistedReplacement?: boolean
  },
): Promise<void> {
  if (!supportsIndexedDb()) return

  // Strict attempt-level CAS only: never fall back to timestamp-based deletion
  // when no pre-replacement attempt triple was captured.
  const target = options.capturedAttempt
  if (!target || matchesIdentity(target, replacementIdentity)) return

  const targetKey = getSessionKey(target)
  await runIndexedDbTransaction<void>((store) => {
    // Re-check that replacementIdentity is still the active persisted identity
    // before mutating IndexedDB so a delayed cleanup after rapid A -> B -> C
    // switching can never remove a newer session's claim.
    const currentPersisted = readCurrentPersistedAuthIdentitySafe()
    if (options.verifiedPersistedReplacement) {
      if (!currentPersisted || !matchesIdentity(currentPersisted, replacementIdentity)) {
        return
      }
    } else if (currentPersisted && !matchesIdentity(currentPersisted, replacementIdentity)) {
      return
    }
    const getReq = store.get(targetKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (
        existing
        && existing.attemptId === target.attemptId
        && existing.userId === target.userId
        && existing.sessionId === target.sessionId
      ) {
        store.delete(targetKey)
      }
    }
  }, undefined)
}

async function clearIndexedDbClaimForTerminatedSession(
  identity: AuthRefreshIdentity,
  capturedAttempt: CapturedPendingAuthRefreshTarget | null,
  terminatedAt: number,
): Promise<void> {
  if (!supportsIndexedDb()) return
  const sessionKey = getSessionKey(identity)
  await runIndexedDbTransaction<void>((store) => {
    const getReq = store.get(sessionKey)
    getReq.onsuccess = () => {
      const existing = getReq.result as Partial<IndexedDbPendingAuthRefreshRecord> | undefined
      if (!existing) return
      if (capturedAttempt) {
        if (
          existing.attemptId === capturedAttempt.attemptId
          && existing.userId === capturedAttempt.userId
          && existing.sessionId === capturedAttempt.sessionId
        ) {
          store.delete(sessionKey)
        }
        return
      }
      if (
        existing.userId === identity.userId
        && existing.sessionId === identity.sessionId
        && typeof existing.startedAt === 'number'
        && existing.startedAt <= terminatedAt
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
 * When Web Locks are active, skips blocking on IndexedDB inside the exclusive lock.
 */
export async function reconcileCompletedPendingAuthRefresh(
  identity: AuthRefreshIdentity,
  lastCompletedAttemptId: string | null | undefined,
  options?: { crossTabLockActive?: boolean },
): Promise<boolean> {
  if (!lastCompletedAttemptId) return false

  if (!options?.crossTabLockActive) {
    await reconcileIndexedDbCompletedClaim(identity, lastCompletedAttemptId)
  }

  let reconciled = false
  const state = readPendingAuthRefreshStorageState()
  if (
    state.status === 'valid'
    && matchesIdentity(state.marker, identity)
    && state.marker.attemptId === lastCompletedAttemptId
  ) {
    clearPendingAuthRefreshIfOwned(state.marker, { skipIndexedDb: true })
    reconciled = true
  }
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
    /**
     * Synchronous guard executed after async IndexedDB coordination and
     * immediately before committing to the single-key localStorage mirror.
     * Returning `false` aborts without touching localStorage and releases any
     * un-sent IndexedDB claim via exact attempt CAS.
     */
    beforeCommitMirror?: () => boolean
  },
): Promise<ClaimPendingAuthRefreshResult> {
  const localState = readPendingAuthRefreshStorageState()
  if (localState.status === 'corrupted') {
    return { ok: false, reason: 'corrupted' }
  }
  if (localState.status === 'unavailable') {
    return { ok: false, reason: 'storage_unavailable' }
  }

  const nextAttemptId = generateAttemptId()
  if (!nextAttemptId) {
    return {
      ok: false,
      reason: 'crypto_unavailable',
      ...(localState.status === 'valid' && matchesIdentity(localState.marker, identity)
        ? { existing: localState.marker }
        : {}),
    }
  }

  if (localState.status === 'valid' && matchesIdentity(localState.marker, identity)) {
    if (options.lastCompletedAttemptId && localState.marker.attemptId === options.lastCompletedAttemptId) {
      await reconcileCompletedPendingAuthRefresh(identity, options.lastCompletedAttemptId, {
        crossTabLockActive: options.crossTabLockActive,
      })
      if (options.beforeCommitMirror && !options.beforeCommitMirror()) {
        return { ok: false, reason: 'aborted_before_commit' }
      }
    } else if (!options.crossTabLockActive && isConfirmedNonRotatedIdbAttempt(localState.marker)) {
      // Exact non-rotated attempt (e.g. HTTP 429) retained in localStorage while
      // its IndexedDB delete transiently failed: allow IndexedDB atomic replacement
      // below once IndexedDB recovers without exposing premature release events.
    } else {
      // With Web Locks active, no other tab can be inside the lock right now,
      // so any surviving `pending` marker is orphaned and must become `uncertain`.
      // Without Web Locks, another tab may legitimately still be in flight, so
      // refuse without overwriting its `pending` phase.
      const existing = options.crossTabLockActive
        ? (markAuthRefreshUncertain(localState.marker, { skipIndexedDb: true }) ?? {
            ...localState.marker,
            phase: 'uncertain' as const,
          })
        : localState.marker
      return {
        ok: false,
        reason: existing.phase === 'uncertain' ? 'uncertain' : 'already_pending',
        existing,
      }
    }
  }

  if (options.crossTabLockActive) {
    if (options.beforeCommitMirror && !options.beforeCommitMirror()) {
      return { ok: false, reason: 'aborted_before_commit' }
    }
    const marker = beginPendingAuthRefresh(identity, options.lastCompletedAttemptId, nextAttemptId)
    if (!marker) {
      return { ok: false, reason: 'storage_unavailable' }
    }
    return { ok: true, attempt: marker, viaIndexedDb: false }
  }

  // No Web Locks available: require IndexedDB atomic readwrite claim.
  if (!supportsIndexedDb()) {
    return { ok: false, reason: 'no_cross_tab_facility' }
  }

  const idbOutcome = await claimInIndexedDb(
    identity,
    nextAttemptId,
    options.lastCompletedAttemptId,
    options.beforeCommitMirror,
  )
  if (!idbOutcome) {
    return { ok: false, reason: 'no_cross_tab_facility' }
  }
  if (!idbOutcome.claimed) {
    if (idbOutcome.integrityFailure) {
      return {
        ok: false,
        reason: idbOutcome.integrityFailure.reason,
        existing: idbOutcome.integrityFailure.existing,
      }
    }
    if (idbOutcome.abortedBeforeCommit) {
      return { ok: false, reason: 'aborted_before_commit' }
    }
    // Never mirror a losing transaction's stale `idbOutcome.existing` snapshot
    // back into localStorage: if the winning tab already received HTTP 429 or
    // completed and cleared localStorage before this transaction callback ran,
    // re-writing the stale snapshot would resurrect a dead marker permanently.
    // IndexedDB remains the authoritative cross-tab barrier whenever Web Locks
    // are unavailable.
    return {
      ok: false,
      reason: idbOutcome.existing?.phase === 'uncertain' ? 'uncertain' : 'already_pending',
      existing: idbOutcome.existing,
    }
  }

  // The IndexedDB transaction committed (`tx.oncomplete` resolved with `claimed: true`).
  // Only now is it safe to consume any replaced non-rotated attempt's recovery token.
  const replacedConfirmedNonRotated = idbOutcome.replacedConfirmedNonRotated
  if (replacedConfirmedNonRotated) {
    consumeConfirmedNonRotatedIdbAttempt(replacedConfirmedNonRotated)
  }

  const releaseUnusedIndexedDbClaim = async (): Promise<IndexedDbClearStatus> => {
    const status = await clearIndexedDbClaimIfOwned(idbOutcome.marker)
    if (status === 'failed') {
      // This claim was never sent over HTTP; allow exact recovery once IDB returns.
      recordConfirmedNonRotatedIdbAttempt(idbOutcome.marker)
    }
    return status
  }

  // Re-verify pending-key storage integrity synchronously right before writing
  // the localStorage mirror so a `corrupted` / `unavailable` state introduced
  // during async IndexedDB open or commit is NEVER overwritten.
  const postIdbIntegrity = checkPendingStorageIntegrityForClaim(
    identity,
    options.lastCompletedAttemptId,
    { allowedReplacedAttempt: replacedConfirmedNonRotated },
  )
  if (!postIdbIntegrity.ok) {
    const releaseStatus = await releaseUnusedIndexedDbClaim()
    if (
      replacedConfirmedNonRotated
      && releaseStatus !== 'failed'
      && postIdbIntegrity.reason === 'storage_unavailable'
    ) {
      // Storage was transiently unreadable while X remained in localStorage;
      // preserve exact recovery eligibility once localStorage becomes readable.
      recordConfirmedNonRotatedIdbAttempt(replacedConfirmedNonRotated)
    }
    return {
      ok: false,
      reason: postIdbIntegrity.reason,
      existing: postIdbIntegrity.existing,
    }
  }

  if (options.beforeCommitMirror && !options.beforeCommitMirror()) {
    // Authoritative state changed between IndexedDB put and commit completion:
    // release our un-sent IndexedDB claim without touching localStorage unless
    // we also evicted an already-confirmed non-rotated attempt from IndexedDB.
    const releaseStatus = await releaseUnusedIndexedDbClaim()
    if (replacedConfirmedNonRotated && releaseStatus !== 'failed') {
      if (!clearPendingAuthRefreshIfOwned(replacedConfirmedNonRotated, { skipIndexedDb: true })) {
        recordConfirmedNonRotatedIdbAttempt(replacedConfirmedNonRotated)
      }
    }
    return { ok: false, reason: 'aborted_before_commit' }
  }

  if (!writeAndVerifyLocalPendingMarker(idbOutcome.marker)) {
    const releaseStatus = await releaseUnusedIndexedDbClaim()
    if (replacedConfirmedNonRotated && releaseStatus !== 'failed') {
      if (!clearPendingAuthRefreshIfOwned(replacedConfirmedNonRotated, { skipIndexedDb: true })) {
        recordConfirmedNonRotatedIdbAttempt(replacedConfirmedNonRotated)
      }
    }
    return { ok: false, reason: 'storage_unavailable' }
  }

  return {
    ok: true,
    attempt: idbOutcome.marker,
    viaIndexedDb: true,
    replacedConfirmedNonRotated,
  }
}

/**
 * Promotes an owned pending attempt to `uncertain` (compare-and-swap on
 * `attemptId`, `userId`, and `sessionId`). Never auto-clears on a timer.
 */
export function markAuthRefreshUncertain(
  attempt: PendingAuthRefresh,
  options?: { skipIndexedDb?: boolean },
): PendingAuthRefresh | null {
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

  if (!options?.skipIndexedDb) {
    void markIndexedDbClaimUncertain(attempt)
  }
  return updated
}

/**
 * Removes the pending refresh marker ONLY when the stored marker matches the
 * exact `attemptId`, `userId`, and `sessionId`. Never performs unconditional removal.
 */
export function clearPendingAuthRefreshIfOwned(
  attempt: PendingAuthRefresh,
  options?: { skipIndexedDb?: boolean },
): boolean {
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
      dispatchPendingStorageChanged()
    } catch {
      cleared = false
    }
  }

  if (!options?.skipIndexedDb) {
    void clearIndexedDbClaimIfOwned(attempt)
  }
  return cleared
}

/**
 * Awaits exact attempt-level cleanup of both `localStorage` and IndexedDB
 * (when IndexedDB was used) and reports explicit confirmation status.
 * When `recordNonRotatedOnIdbFailure` is true (ONLY for definite non-rotation
 * server rejections such as HTTP 429/400/401/409) and IndexedDB cleanup fails
 * transiently, records the exact attemptId triple so the next refresh after
 * IndexedDB recovers can atomically replace that exact dead claim without ever
 * touching unknown/uncertain claims.
 */
export async function clearPendingAuthRefreshIfOwnedAsync(
  attempt: PendingAuthRefresh,
  options?: { skipIndexedDb?: boolean; recordNonRotatedOnIdbFailure?: boolean },
): Promise<ClearPendingAuthRefreshResult> {
  // Always clear IndexedDB BEFORE removing the localStorage mirror so sibling
  // tabs observing a `storage` deletion event never race ahead of IndexedDB or
  // misinterpret a failed IDB cleanup as a confirmed release (R5-01).
  let idbStatus: IndexedDbClearStatus | 'skipped' = 'skipped'
  if (!options?.skipIndexedDb) {
    idbStatus = await clearIndexedDbClaimIfOwned(attempt)
    if (idbStatus === 'failed' && options?.recordNonRotatedOnIdbFailure) {
      recordConfirmedNonRotatedIdbAttempt(attempt)
      return {
        localCleared: false,
        idbStatus,
        confirmedClear: false,
      }
    }
  }

  const localStateBefore = readPendingAuthRefreshStorageState()
  if (localStateBefore.status === 'unavailable' || localStateBefore.status === 'corrupted') {
    // Fail closed: unreadable or corrupted localStorage must NEVER report confirmedClear (R5-03).
    return {
      localCleared: false,
      idbStatus,
      confirmedClear: false,
    }
  }

  let localCleared = false
  let localNoLongerOwned = true
  if (
    localStateBefore.status === 'valid'
    && localStateBefore.marker.attemptId === attempt.attemptId
    && matchesIdentity(localStateBefore.marker, attempt)
  ) {
    localCleared = clearPendingAuthRefreshIfOwned(attempt, { skipIndexedDb: true })
    if (!localCleared) {
      localNoLongerOwned = false
    } else {
      const localStateAfter = readPendingAuthRefreshStorageState()
      localNoLongerOwned =
        localStateAfter.status === 'empty'
        || (
          localStateAfter.status === 'valid'
          && (
            localStateAfter.marker.attemptId !== attempt.attemptId
            || !matchesIdentity(localStateAfter.marker, attempt)
          )
        )
    }
  }

  const idbConfirmed =
    options?.skipIndexedDb === true || idbStatus === 'cleared' || idbStatus === 'not_owned'
  return {
    localCleared,
    idbStatus,
    confirmedClear: localNoLongerOwned && idbConfirmed,
  }
}

export function parsePendingAuthRefreshMarker(rawValue: string | null): PendingAuthRefresh | null {
  return parsePendingAuthRefresh(rawValue)
}

/**
 * Clears ONLY the captured pending/uncertain refresh attempt belonging to a
 * replaced session after a newly committed login/register/MFA session persists.
 * Corrupted localStorage markers are cleared ONLY when the caller proves a
 * verified replacement identity has been persisted to `monexus-auth`.
 */
export function clearPendingAuthRefreshForReplacedIdentity(
  replacementIdentity: AuthRefreshIdentity,
  options?: {
    capturedAttempt?: CapturedPendingAuthRefreshTarget | null
    verifiedPersistedReplacement?: boolean
  },
): boolean {
  let cleared = false
  const state = readPendingAuthRefreshStorageState()
  const capturedAttempt = options?.capturedAttempt ?? null
  const currentPersisted = readCurrentPersistedAuthIdentitySafe()
  const replacementStillPersisted = options?.verifiedPersistedReplacement
    ? Boolean(currentPersisted && matchesIdentity(currentPersisted, replacementIdentity))
    : (!currentPersisted || matchesIdentity(currentPersisted, replacementIdentity))

  if (state.status === 'corrupted') {
    if (options?.verifiedPersistedReplacement && replacementStillPersisted) {
      try {
        window.localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
        cleared = true
      } catch {
        cleared = false
      }
    }
  } else if (
    state.status === 'valid'
    && capturedAttempt !== null
    && replacementStillPersisted
    && !matchesIdentity(capturedAttempt, replacementIdentity)
    && !matchesIdentity(state.marker, replacementIdentity)
    && capturedAttempt.attemptId === state.marker.attemptId
    && capturedAttempt.userId === state.marker.userId
    && capturedAttempt.sessionId === state.marker.sessionId
  ) {
    cleared = clearPendingAuthRefreshIfOwned(state.marker, { skipIndexedDb: true })
  }

  if (capturedAttempt !== null && !matchesIdentity(capturedAttempt, replacementIdentity)) {
    void clearIndexedDbClaimForCapturedReplacement(replacementIdentity, {
      capturedAttempt,
      verifiedPersistedReplacement: options?.verifiedPersistedReplacement,
    })
  }
  return cleared
}

/**
 * Clears the pending/uncertain refresh marker belonging to a session that was
 * explicitly terminated on the server (logout or password change). Uses exact
 * attempt-level CAS when a local marker exists and never clears another session.
 */
export function clearPendingAuthRefreshForSession(
  terminatedIdentity: AuthRefreshIdentity,
): boolean {
  let cleared = false
  const terminatedAt = Date.now()
  let capturedAttempt: CapturedPendingAuthRefreshTarget | null = null
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'valid' && matchesIdentity(state.marker, terminatedIdentity)) {
    capturedAttempt = {
      userId: state.marker.userId,
      sessionId: state.marker.sessionId,
      attemptId: state.marker.attemptId,
    }
    cleared = clearPendingAuthRefreshIfOwned(state.marker, { skipIndexedDb: true })
  }

  void clearIndexedDbClaimForTerminatedSession(terminatedIdentity, capturedAttempt, terminatedAt)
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

/**
 * Shared guard indicating whether the current session has an unresolved,
 * corrupted, or unreadable pending refresh marker that must block automatic
 * redirects away from `/login` or dismissal of the re-login warning banner.
 */
export function hasBlockingPendingRefresh(identity: AuthRefreshIdentity): boolean {
  const state = readPendingAuthRefreshStorageState()
  if (state.status === 'unavailable' || state.status === 'corrupted') return true
  return isPendingAuthRefreshFor(identity)
}
