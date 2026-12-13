import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_REFRESH_UNCERTAIN_MESSAGE,
  AuthRefreshUncertainError,
  beginPendingAuthRefresh,
  claimPendingAuthRefresh,
  clearPendingAuthRefreshForReplacedIdentity,
  clearPendingAuthRefreshForSession,
  clearPendingAuthRefreshIfOwned,
  hasUncertainAuthRefreshFor,
  isOwnedPendingAuthRefresh,
  isPendingAuthRefreshFor,
  markAuthRefreshUncertain,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefresh,
  readPendingAuthRefreshStorageState,
  reconcileCompletedPendingAuthRefresh,
} from './pendingAuthRefresh'

type StoredIdbRecord = Record<string, unknown>

function installMockIndexedDb() {
  const stores = new Map<string, Map<string, StoredIdbRecord>>()
  let txCount = 0

  const mockIndexedDb = {
    open: vi.fn((_name: string, _version?: number) => {
      const req: Record<string, unknown> = {}
      const db = {
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore: (name: string) => {
          if (!stores.has(name)) stores.set(name, new Map())
          return {}
        },
        transaction: (storeName: string, _mode: string) => {
          txCount += 1
          const map = stores.get(storeName) ?? new Map<string, StoredIdbRecord>()
          stores.set(storeName, map)
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              get: (key: string) => {
                const getReq: Record<string, unknown> = { result: undefined, onsuccess: null }
                queueMicrotask(() => {
                  const found = map.get(key)
                  getReq.result = found ? { ...found } : undefined
                  if (typeof getReq.onsuccess === 'function') (getReq.onsuccess as () => void)()
                })
                return getReq
              },
              getAll: () => {
                const allReq: Record<string, unknown> = { result: undefined, onsuccess: null }
                queueMicrotask(() => {
                  allReq.result = [...map.values()].map((entry) => ({ ...entry }))
                  if (typeof allReq.onsuccess === 'function') (allReq.onsuccess as () => void)()
                })
                return allReq
              },
              put: (value: StoredIdbRecord) => {
                map.set(String(value.sessionKey), { ...value })
                return {}
              },
              delete: (key: string) => {
                map.delete(key)
                return {}
              },
            }),
          }
          setTimeout(() => {
            if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)()
          }, 0)
          return tx
        },
        close: vi.fn(),
      }
      queueMicrotask(() => {
        req.result = db
        if (typeof req.onupgradeneeded === 'function') (req.onupgradeneeded as () => void)()
        if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)()
      })
      return req
    }),
  }

  vi.stubGlobal('indexedDB', mockIndexedDb)
  return {
    stores,
    getTxCount: () => txCount,
    mockIndexedDb,
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('pendingAuthRefresh non-secret guard', () => {
  it('writes only non-secret fields, enforces CAS ownership, and transitions to uncertain', () => {
    const identityA = { userId: 101, sessionId: 'session-a' }
    const attempt = beginPendingAuthRefresh(identityA)
    expect(attempt).not.toBeNull()
    expect(attempt).toMatchObject({
      version: 1,
      userId: 101,
      sessionId: 'session-a',
      phase: 'pending',
    })
    expect(typeof attempt!.attemptId).toBe('string')
    expect(Object.keys(attempt!).sort()).toEqual([
      'attemptId',
      'phase',
      'sessionId',
      'startedAt',
      'userId',
      'version',
    ])
    expect(isPendingAuthRefreshFor(identityA)).toBe(true)
    expect(hasUncertainAuthRefreshFor(identityA)).toBe(false)
    expect(isOwnedPendingAuthRefresh(attempt!)).toBe(true)

    // Duplicate claim for same session is rejected.
    expect(beginPendingAuthRefresh(identityA)).toBeNull()

    // Non-owner attemptId cannot modify or remove the marker.
    const wrongOwner = { ...attempt!, attemptId: 'wrong-attempt' }
    expect(markAuthRefreshUncertain(wrongOwner)).toBeNull()
    expect(clearPendingAuthRefreshIfOwned(wrongOwner)).toBe(false)
    expect(readPendingAuthRefresh()?.phase).toBe('pending')

    // Owner can transition to uncertain and clear by CAS.
    const uncertain = markAuthRefreshUncertain(attempt!)
    expect(uncertain?.phase).toBe('uncertain')
    expect(hasUncertainAuthRefreshFor(identityA)).toBe(true)
    expect(clearPendingAuthRefreshIfOwned(attempt!)).toBe(true)
    expect(readPendingAuthRefresh()).toBeNull()
  })

  it('fails closed on corrupted storage until replaced by a new login identity', async () => {
    const identityA = { userId: 101, sessionId: 'session-a' }
    localStorage.setItem(PENDING_AUTH_REFRESH_KEY, '{corrupted-json')

    expect(readPendingAuthRefreshStorageState()).toEqual({ status: 'corrupted' })
    expect(readPendingAuthRefresh()).toBeNull()
    expect(isPendingAuthRefreshFor(identityA)).toBe(true)
    expect(hasUncertainAuthRefreshFor(identityA)).toBe(true)

    const claim = await claimPendingAuthRefresh(identityA, { crossTabLockActive: true })
    expect(claim).toEqual({ ok: false, reason: 'corrupted' })

    // A newly committed login clears the corrupted marker safely.
    expect(clearPendingAuthRefreshForReplacedIdentity({ userId: 101, sessionId: 'session-new' })).toBe(true)
    expect(readPendingAuthRefreshStorageState()).toEqual({ status: 'empty' })
  })

  it('only clears replaced or explicitly terminated identities without touching active newer markers', () => {
    const identityA = { userId: 101, sessionId: 'session-a' }
    const identityB = { userId: 202, sessionId: 'session-b' }
    const attemptA = beginPendingAuthRefresh(identityA)!
    markAuthRefreshUncertain(attemptA)

    // Terminating session B must not clear session A's marker.
    expect(clearPendingAuthRefreshForSession(identityB)).toBe(false)
    expect(readPendingAuthRefresh()?.attemptId).toBe(attemptA.attemptId)

    // Replacing with the same identity does NOT clear its own marker.
    expect(clearPendingAuthRefreshForReplacedIdentity(identityA)).toBe(false)
    expect(readPendingAuthRefresh()?.attemptId).toBe(attemptA.attemptId)

    // Replacing with session B clears session A's old marker.
    expect(clearPendingAuthRefreshForReplacedIdentity(identityB)).toBe(true)
    expect(readPendingAuthRefresh()).toBeNull()
  })

  it('refuses auto-rotation when neither Web Locks nor IndexedDB is available', async () => {
    const identity = { userId: 301, sessionId: 'session-nolock-noidb' }
    vi.stubGlobal('indexedDB', undefined)

    const claim = await claimPendingAuthRefresh(identity, { crossTabLockActive: false })
    expect(claim).toEqual({ ok: false, reason: 'no_cross_tab_facility' })
    expect(new AuthRefreshUncertainError(identity).message).toBe(AUTH_REFRESH_UNCERTAIN_MESSAGE)
  })

  it('uses IndexedDB atomic claim and CAS cleanup when Web Locks are unavailable', async () => {
    const { stores, getTxCount } = installMockIndexedDb()
    const identity = { userId: 401, sessionId: 'session-idb' }

    const firstClaim = await claimPendingAuthRefresh(identity, { crossTabLockActive: false })
    expect(firstClaim.ok).toBe(true)
    if (!firstClaim.ok) throw new Error('expected IDB claim')
    expect(firstClaim.viaIndexedDb).toBe(true)
    expect(getTxCount()).toBe(1)
    expect(stores.get('claims')?.get('401:session-idb')).toMatchObject({
      attemptId: firstClaim.attempt.attemptId,
      phase: 'pending',
    })

    // A second tab (even if localStorage read was stale/cleared) cannot reclaim
    // the same session in IndexedDB; the existing claim transitions to uncertain.
    localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
    const secondClaim = await claimPendingAuthRefresh(identity, { crossTabLockActive: false })
    expect(secondClaim.ok).toBe(false)
    if (secondClaim.ok) throw new Error('expected blocked claim')
    expect(secondClaim.reason).toBe('uncertain')
    expect(hasUncertainAuthRefreshFor(identity)).toBe(true)

    // Reconciling with the matching completed attemptId clears both localStorage & IDB.
    const reconciled = await reconcileCompletedPendingAuthRefresh(identity, firstClaim.attempt.attemptId)
    expect(reconciled).toBe(true)
    expect(readPendingAuthRefresh()).toBeNull()
    expect(stores.get('claims')?.get('401:session-idb')).toBeUndefined()
  })

  it('refuses rotation when localStorage write/read-back fails', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    const claim = await claimPendingAuthRefresh(
      { userId: 501, sessionId: 'session-quota' },
      { crossTabLockActive: true },
    )
    expect(claim).toEqual({ ok: false, reason: 'storage_unavailable' })
  })
})
