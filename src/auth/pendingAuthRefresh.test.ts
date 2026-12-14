import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_REFRESH_UNCERTAIN_MESSAGE,
  AuthRefreshUncertainError,
  beginPendingAuthRefresh,
  claimPendingAuthRefresh,
  clearPendingAuthRefreshForReplacedIdentity,
  clearPendingAuthRefreshForSession,
  clearPendingAuthRefreshIfOwned,
  clearPendingAuthRefreshIfOwnedAsync,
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

  it('fails closed on corrupted or empty-string storage until replaced by a verified persisted login', async () => {
    const identityA = { userId: 101, sessionId: 'session-a' }
    localStorage.setItem(PENDING_AUTH_REFRESH_KEY, '')
    expect(readPendingAuthRefreshStorageState()).toEqual({ status: 'corrupted' })
    expect(await claimPendingAuthRefresh(identityA, { crossTabLockActive: true })).toEqual({
      ok: false,
      reason: 'corrupted',
    })

    localStorage.setItem(PENDING_AUTH_REFRESH_KEY, '{corrupted-json')
    expect(readPendingAuthRefreshStorageState()).toEqual({ status: 'corrupted' })
    expect(readPendingAuthRefresh()).toBeNull()
    expect(isPendingAuthRefreshFor(identityA)).toBe(true)
    expect(hasUncertainAuthRefreshFor(identityA)).toBe(true)

    const claim = await claimPendingAuthRefresh(identityA, { crossTabLockActive: true })
    expect(claim).toEqual({ ok: false, reason: 'corrupted' })

    // Generic replacement call without a verified persisted replacement must NOT clear corrupted storage.
    expect(clearPendingAuthRefreshForReplacedIdentity({ userId: 101, sessionId: 'session-new' })).toBe(false)
    expect(readPendingAuthRefreshStorageState()).toEqual({ status: 'corrupted' })

    // Only after `monexus-auth` actually persists the new identity with verifiedPersistedReplacement=true
    // may corrupted storage be cleared.
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user: { id: 101 }, sessionId: 'session-new', isLoggedIn: true },
      version: 0,
    }))
    expect(clearPendingAuthRefreshForReplacedIdentity(
      { userId: 101, sessionId: 'session-new' },
      { verifiedPersistedReplacement: true },
    )).toBe(true)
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

    // Replacing without a pre-captured attemptId triple MUST fail closed and retain the valid marker.
    expect(clearPendingAuthRefreshForReplacedIdentity(identityB)).toBe(false)
    expect(readPendingAuthRefresh()?.attemptId).toBe(attemptA.attemptId)

    // Replacing with session B using the exact captured triple clears session A's old marker.
    const capturedA = {
      userId: attemptA.userId,
      sessionId: attemptA.sessionId,
      attemptId: attemptA.attemptId,
    }
    expect(clearPendingAuthRefreshForReplacedIdentity(identityB, { capturedAttempt: capturedA })).toBe(true)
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
    // the same session in IndexedDB, and MUST NOT resurrect a removed localStorage
    // marker from its losing transaction snapshot (R3-01: prevents resurrecting
    // claims that the owner already cleared on HTTP 429).
    localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
    const secondClaim = await claimPendingAuthRefresh(identity, { crossTabLockActive: false })
    expect(secondClaim.ok).toBe(false)
    if (secondClaim.ok) throw new Error('expected blocked claim')
    expect(secondClaim.reason).toBe('already_pending')
    expect(secondClaim.existing?.attemptId).toBe(firstClaim.attempt.attemptId)
    expect(readPendingAuthRefresh()).toBeNull()

    // Reconciling with the matching completed attemptId clears both localStorage & IDB.
    localStorage.setItem(PENDING_AUTH_REFRESH_KEY, JSON.stringify(firstClaim.attempt))
    const reconciled = await reconcileCompletedPendingAuthRefresh(identity, firstClaim.attempt.attemptId)
    expect(reconciled).toBe(true)
    expect(readPendingAuthRefresh()).toBeNull()
    expect(stores.get('claims')?.get('401:session-idb')).toBeUndefined()
  })

  it('prevents delayed identity-replacement IndexedDB cleanup from deleting a newer session claim after rapid switching', async () => {
    const { stores } = installMockIndexedDb()
    const { capturePendingAuthRefreshForReplacement } = await import('./pendingAuthRefresh')
    const identityA = { userId: 601, sessionId: 'session-a' }
    const identityB = { userId: 602, sessionId: 'session-b' }
    const identityC = { userId: 603, sessionId: 'session-c' }

    const claimA = await claimPendingAuthRefresh(identityA, { crossTabLockActive: false })
    expect(claimA.ok).toBe(true)
    if (!claimA.ok) throw new Error('expected claimA')

    // Login B captures A's exact attempt before switching to B.
    const capturedForB = capturePendingAuthRefreshForReplacement(identityB)
    expect(capturedForB?.attemptId).toBe(claimA.attempt.attemptId)

    // Before B's replacement cleanup runs, rapid switch to C occurs and C claims its own refresh!
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user: { id: identityC.userId }, sessionId: identityC.sessionId, isLoggedIn: true },
      version: 0,
    }))
    localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
    const claimC = await claimPendingAuthRefresh(identityC, { crossTabLockActive: false })
    expect(claimC.ok).toBe(true)
    if (!claimC.ok) throw new Error('expected claimC')

    // Now B's stale cleanup executes: must NOT delete C's claim in EITHER localStorage OR IndexedDB.
    clearPendingAuthRefreshForReplacedIdentity(identityB, {
      capturedAttempt: capturedForB,
      verifiedPersistedReplacement: true,
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(readPendingAuthRefresh()).toMatchObject({
      attemptId: claimC.attempt.attemptId,
      userId: 603,
      sessionId: 'session-c',
    })
    expect(stores.get('claims')?.get('603:session-c')).toMatchObject({
      attemptId: claimC.attempt.attemptId,
      userId: 603,
      sessionId: 'session-c',
    })
  })

  it('retains a newer session claim in both localStorage and IndexedDB during A->B->C empty-capture and same-ms distinct-attempt races', async () => {
    const { stores } = installMockIndexedDb()
    const { capturePendingAuthRefreshForReplacement } = await import('./pendingAuthRefresh')
    const identityA = { userId: 701, sessionId: 'session-a-empty' }
    const identityB = { userId: 702, sessionId: 'session-b-empty' }
    const identityC = { userId: 703, sessionId: 'session-c-empty' }

    const fixedNow = 1_770_000_000_123
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)

    // B begins login when NO pending refresh marker exists -> capturedOldRefresh === null.
    const capturedForB = capturePendingAuthRefreshForReplacement(identityB)
    expect(capturedForB).toBeNull()

    // Before B's replacement cleanup executes, C logs in and claims its refresh in the same millisecond.
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user: { id: identityC.userId }, sessionId: identityC.sessionId, isLoggedIn: true },
      version: 0,
    }))
    const claimC = await claimPendingAuthRefresh(identityC, { crossTabLockActive: false })
    expect(claimC.ok).toBe(true)
    if (!claimC.ok) throw new Error('expected claimC')

    // Even if a same-ms distinct claim for A also exists in IndexedDB, B had no captured triple.
    stores.get('claims')?.set('701:session-a-empty', {
      sessionKey: '701:session-a-empty',
      version: 1,
      attemptId: 'distinct-same-ms-attempt',
      userId: identityA.userId,
      sessionId: identityA.sessionId,
      startedAt: fixedNow,
      phase: 'pending',
    })

    // B executes delayed replacement cleanup with capturedAttempt: null -> MUST NOT delete C or A.
    expect(
      clearPendingAuthRefreshForReplacedIdentity(identityB, {
        capturedAttempt: capturedForB,
        verifiedPersistedReplacement: true,
      }),
    ).toBe(false)
    await new Promise((r) => setTimeout(r, 20))

    expect(readPendingAuthRefresh()).toMatchObject({
      attemptId: claimC.attempt.attemptId,
      userId: identityC.userId,
      sessionId: identityC.sessionId,
    })
    expect(stores.get('claims')?.get('703:session-c-empty')).toMatchObject({
      attemptId: claimC.attempt.attemptId,
      userId: identityC.userId,
      sessionId: identityC.sessionId,
    })
    expect(stores.get('claims')?.get('701:session-a-empty')).toMatchObject({
      attemptId: 'distinct-same-ms-attempt',
      userId: identityA.userId,
      sessionId: identityA.sessionId,
    })
  })

  it('times out hung IndexedDB open/blocked requests and closes late handles without blocking Web Locks reconciliation', async () => {
    const { setIndexedDbOperationTimeoutForTests } = await import('./pendingAuthRefresh')
    setIndexedDbOperationTimeoutForTests(25)
    const lateClose = vi.fn()
    let openRequest!: {
      result: { close: () => void; objectStoreNames: { contains: () => boolean } }
      onsuccess?: () => void
      onerror?: () => void
      onblocked?: () => void
      onupgradeneeded?: () => void
    }
    vi.stubGlobal('indexedDB', {
      open: vi.fn(() => {
        openRequest = {
          result: {
            close: lateClose,
            objectStoreNames: { contains: () => true },
          },
        }
        queueMicrotask(() => openRequest.onblocked?.())
        return openRequest
      }),
    })

    try {
      const identity = { userId: 701, sessionId: 'session-idb-timeout' }
      const claim = await claimPendingAuthRefresh(identity, { crossTabLockActive: false })
      expect(claim).toEqual({ ok: false, reason: 'no_cross_tab_facility' })

      // Late onsuccess after onblocked/timeout must immediately close the leaked handle.
      openRequest.onsuccess?.()
      expect(lateClose).toHaveBeenCalledTimes(1)

      // With Web Locks active, reconcileCompletedPendingAuthRefresh skips IndexedDB completely.
      const openMock = (globalThis.indexedDB as { open: ReturnType<typeof vi.fn> }).open
      openMock.mockClear()
      const localAttempt = beginPendingAuthRefresh(identity)!
      const reconciled = await reconcileCompletedPendingAuthRefresh(identity, localAttempt.attemptId, {
        crossTabLockActive: true,
      })
      expect(reconciled).toBe(true)
      expect(openMock).not.toHaveBeenCalled()
    } finally {
      setIndexedDbOperationTimeoutForTests(null)
      vi.unstubAllGlobals()
    }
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

  it('never reports confirmedClear when localStorage is unreadable or corrupted during cleanup (R5-03)', async () => {
    const identity = { userId: 502, sessionId: 'session-r503' }
    const attempt = beginPendingAuthRefresh(identity)!
    expect(attempt).not.toBeNull()

    // 1) localStorage.getItem throws -> unavailable -> confirmedClear MUST be false (Web Locks path).
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    const unavailableResult = await clearPendingAuthRefreshIfOwnedAsync(attempt, {
      skipIndexedDb: true,
      recordNonRotatedOnIdbFailure: true,
    })
    expect(unavailableResult).toEqual({
      localCleared: false,
      idbStatus: 'skipped',
      confirmedClear: false,
    })
    getSpy.mockRestore()
    expect(readPendingAuthRefresh()).toMatchObject({ attemptId: attempt.attemptId })

    // 2) Corrupted localStorage marker -> confirmedClear MUST be false even when IDB cleanup succeeds.
    const { stores } = installMockIndexedDb()
    stores.set('claims', new Map([[`${identity.userId}:${identity.sessionId}`, { sessionKey: `${identity.userId}:${identity.sessionId}`, ...attempt }]]))
    localStorage.setItem(PENDING_AUTH_REFRESH_KEY, '')
    const corruptedResult = await clearPendingAuthRefreshIfOwnedAsync(attempt, {
      skipIndexedDb: false,
      recordNonRotatedOnIdbFailure: true,
    })
    expect(corruptedResult).toEqual({
      localCleared: false,
      idbStatus: 'cleared',
      confirmedClear: false,
    })
    expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBe('')
  })
})
