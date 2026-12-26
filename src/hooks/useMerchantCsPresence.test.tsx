import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAuthStore } from '../stores/authStore'
import type {
  MerchantMemberSelf,
  MerchantPresenceHeartbeatResponse,
  MerchantShopPresenceView,
} from '../types/support'
import { parseRetryAfterMs, useMerchantCsPresence } from './useMerchantCsPresence'
import { sendAuthedKeepalivePost } from '../api/client'

const apiMocks = vi.hoisted(() => ({
  heartbeatMerchantPresence: vi.fn(),
  getMerchantPresence: vi.fn(),
  releaseMerchantPresenceKeepalive: vi.fn(),
}))

vi.mock('../api/merchantSupport', () => apiMocks)

function deferred<T>() {
  let resolve!: (val: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makePresenceView(overrides: Partial<MerchantShopPresenceView> = {}): MerchantShopPresenceView {
  return {
    presenceMode: 'redis',
    asOf: '2026-12-26T12:00:00.000Z',
    leaseTtlMs: 120_000,
    heartbeatIntervalMs: 45_000,
    shopStatus: 'human_online',
    summary: {
      totalMembers: 2,
      onlineActiveCount: 1,
      onlinePausedCount: 0,
      disconnectedActiveCount: 0,
      connectedCount: 1,
    },
    self: {
      userId: 10,
      dutyStatus: 'active',
      dutyTenureKey: 'm:1:owner',
      isConnected: true,
      activeLeaseCount: 1,
      presenceState: 'online',
    },
    members: [
      {
        userId: 10,
        nickname: '店主A',
        email: 'owner@test.local',
        role: 'owner',
        dutyStatus: 'active',
        dutyStatusUpdatedAt: '2026-12-26T12:00:00.000Z',
        isConnected: true,
        activeLeaseCount: 1,
        presenceState: 'online',
      },
    ],
    ...overrides,
  }
}

function makeHeartbeatRes(
  leaseId: string,
  viewOverrides: Partial<MerchantShopPresenceView> = {},
): MerchantPresenceHeartbeatResponse {
  const shopPresence = makePresenceView(viewOverrides)
  return {
    ok: true,
    presenceMode: shopPresence.presenceMode,
    leaseId,
    dutyTenureKey: shopPresence.self.dutyTenureKey,
    activeLeaseCount: shopPresence.self.activeLeaseCount,
    leaseExpiresAt: '2026-12-26T12:02:00.000Z',
    leaseTtlMs: shopPresence.leaseTtlMs,
    heartbeatIntervalMs: shopPresence.heartbeatIntervalMs,
    shopPresence,
  }
}

function makeSelf(overrides: Partial<MerchantMemberSelf> = {}): MerchantMemberSelf {
  return {
    merchantId: 1,
    merchantName: '测试店铺',
    memberRole: 'owner',
    canWrite: true,
    dutyStatus: 'active',
    dutyStatusVersion: 1,
    dutyTenureKey: 'm:1:owner',
    ...overrides,
  }
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useMerchantCsPresence (Multi-CS P2)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T12:00:00.000Z'))
    vi.resetAllMocks()
    getInvalidationScheduler().clearAll()
    sessionStorage.clear()
    setVisibility('visible')
    useAuthStore.setState({
      isLoggedIn: true,
      authEpoch: 1,
      accessToken: 'tok-user-10',
      sessionId: 'sid-10',
      user: { id: 10, email: 'owner@test.local', role: 'merchant' } as never,
    })
    apiMocks.releaseMerchantPresenceKeepalive.mockReturnValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
  })

  it('parseRetryAfterMs parses delta-seconds and HTTP-date without clamping large values', () => {
    expect(parseRetryAfterMs('600')).toBe(600_000)
    expect(parseRetryAfterMs('0')).toBe(0)
    expect(parseRetryAfterMs('invalid')).toBeNull()
    const now = Date.parse('2026-12-26T12:00:00.000Z')
    expect(parseRetryAfterMs('Sat, 26 Dec 2026 12:10:00 GMT', now)).toBe(600_000)
  })

  it('R3-P1-03: strictly honors Retry-After: 600 (> 2 * leaseTtlMs) across timer, visibilitychange, all.visible, and cs.merchant', async () => {
    apiMocks.heartbeatMerchantPresence
      .mockRejectedValueOnce({
        response: { status: 429, headers: { 'retry-after': '600' } },
      })
      .mockImplementationOnce(async (input: { leaseId: string }) => makeHeartbeatRes(input.leaseId))

    const { result } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()

    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)
    expect(result.current.rateLimited).toBe(true)

    // Advance 300s (well past 2 * leaseTtlMs = 240s) and fire every trigger — ZERO premature calls!
    await act(async () => {
      vi.advanceTimersByTime(300_000)
    })
    act(() => {
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      getInvalidationScheduler().publishNow('all.visible')
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await flushMicrotasks()

    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)
    expect(apiMocks.getMerchantPresence).toHaveBeenCalledTimes(0)

    // Advance the remaining 300s -> backoff expires at 600s and recovers to 200.
    await act(async () => {
      vi.advanceTimersByTime(300_000)
    })
    await flushMicrotasks()

    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    expect(result.current.rateLimited).toBe(false)
    expect(result.current.shopPresence?.shopStatus).toBe('human_online')

    // Normal 45s cadence resumes after 200 recovery.
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId),
    )
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
  })

  it('R3-P1-03: falls back to exponential backoff capped at 2 * leaseTtlMs when 429 omits Retry-After', async () => {
    apiMocks.heartbeatMerchantPresence
      .mockRejectedValueOnce({ response: { status: 429, headers: {} } })
      .mockRejectedValueOnce({ response: { status: 429, headers: {} } })
      .mockImplementationOnce(async (input: { leaseId: string }) => makeHeartbeatRes(input.leaseId))

    renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

    // First retry wait = 45_000 * 2^1 = 90_000ms
    await act(async () => {
      vi.advanceTimersByTime(89_000)
    })
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)

    // Second retry wait = 45_000 * 2^2 = 180_000ms (< 240_000ms cap)
    await act(async () => {
      vi.advanceTimersByTime(179_000)
    })
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
  })

  it('R3-P1-04: drops stale responses AND stale errors across same-session shop switch and rehire tenure change', async () => {
    const shopADeferred = deferred<MerchantPresenceHeartbeatResponse>()
    const shopBDeferred = deferred<MerchantPresenceHeartbeatResponse>()
    const rehireOldDeferred = deferred<MerchantPresenceHeartbeatResponse>()
    const rehireNewDeferred = deferred<MerchantPresenceHeartbeatResponse>()
    const onAccessDenied = vi.fn()

    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(shopADeferred.promise)
      .mockReturnValueOnce(shopBDeferred.promise)
      .mockReturnValueOnce(rehireOldDeferred.promise)
      .mockReturnValueOnce(rehireNewDeferred.promise)

    const { result, rerender } = renderHook(
      ({ self }: { self: MerchantMemberSelf }) =>
        useMerchantCsPresence({ self, onAccessDenied }),
      {
        initialProps: {
          self: makeSelf({ merchantId: 1, dutyTenureKey: 'm:1:staff:19', memberRole: 'staff' }),
        },
      },
    )

    // Switch to Shop B while Shop A heartbeat is still in flight
    rerender({
      self: makeSelf({ merchantId: 2, dutyTenureKey: 'm:2:staff:30', memberRole: 'staff' }),
    })

    // Shop B settles first with human_away
    const shopBLeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId
    shopBDeferred.resolve(
      makeHeartbeatRes(shopBLeaseId, {
        shopStatus: 'human_away',
        self: {
          userId: 10,
          dutyStatus: 'paused',
          dutyTenureKey: 'm:2:staff:30',
          isConnected: true,
          activeLeaseCount: 1,
          presenceState: 'paused',
        },
      }),
    )
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_away')

    // Late Shop A response arrives -> MUST be silently dropped
    const shopALeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[0][0].leaseId
    shopADeferred.resolve(makeHeartbeatRes(shopALeaseId, { shopStatus: 'human_online' }))
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_away')
    expect(result.current.shopPresence?.self.dutyTenureKey).toBe('m:2:staff:30')

    // Rehire tenure change (staff:30 -> staff:31 -> staff:32): late 403 error from old tenure must NOT revoke new tenure
    rerender({
      self: makeSelf({ merchantId: 2, dutyTenureKey: 'm:2:staff:31', memberRole: 'staff' }),
    })
    rerender({
      self: makeSelf({ merchantId: 2, dutyTenureKey: 'm:2:staff:32', memberRole: 'staff' }),
    })

    const rehireNewLeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[3][0].leaseId
    rehireNewDeferred.resolve(
      makeHeartbeatRes(rehireNewLeaseId, {
        shopStatus: 'human_online',
        self: {
          userId: 10,
          dutyStatus: 'active',
          dutyTenureKey: 'm:2:staff:32',
          isConnected: true,
          activeLeaseCount: 1,
          presenceState: 'online',
        },
      }),
    )
    await flushMicrotasks()
    expect(result.current.shopPresence?.self.dutyTenureKey).toBe('m:2:staff:32')

    rehireOldDeferred.reject({ response: { status: 403, data: { error: { code: 'FORBIDDEN' } } } })
    await flushMicrotasks()
    expect(onAccessDenied).not.toHaveBeenCalled()
    expect(result.current.shopPresence?.self.dutyTenureKey).toBe('m:2:staff:32')
  })

  it('R3-P1-04: concurrent older GET /presence resolving after newer heartbeat never rolls back newer state', async () => {
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
    )
    const { result } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_online')

    // Advance >= 2s so cs.merchant triggers GET /presence
    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    const slowGet = deferred<MerchantShopPresenceView>()
    const newerHb = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.getMerchantPresence.mockReturnValueOnce(slowGet.promise)
    apiMocks.heartbeatMerchantPresence.mockReturnValueOnce(newerHb.promise)

    act(() => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(apiMocks.getMerchantPresence).toHaveBeenCalledTimes(1)

    // Newer heartbeat starts & resolves first with human_away
    act(() => {
      result.current.triggerHeartbeat()
    })
    const newerLeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId
    newerHb.resolve(makeHeartbeatRes(newerLeaseId, { shopStatus: 'human_away' }))
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_away')

    // Older GET resolves late with human_online -> dropped!
    slowGet.resolve(makePresenceView({ shopStatus: 'human_online' }))
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_away')
  })

  it('isolates per-page leaseId without sessionStorage, rotates on BFCache pageshow, and passes exact leaseId on pagehide', async () => {
    apiMocks.heartbeatMerchantPresence.mockImplementation(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId),
    )

    const h1 = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    const h2 = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()

    expect(sessionStorage.length).toBe(0)
    expect(h1.result.current.leaseId).not.toBe(h2.result.current.leaseId)

    // Mount & all.visible produce ZERO GET /presence calls
    await act(async () => {
      vi.advanceTimersByTime(2_000)
      getInvalidationScheduler().publishNow('all.visible')
    })
    await flushMicrotasks()
    expect(apiMocks.getMerchantPresence).toHaveBeenCalledTimes(0)

    const leaseBeforeBfcache = h1.result.current.leaseId
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(apiMocks.releaseMerchantPresenceKeepalive).toHaveBeenCalledWith(
      { leaseId: leaseBeforeBfcache, expectedTenureKey: 'm:1:owner' },
      expect.stringContaining('auth-legacy:1:10:sid-10'),
      'tok-user-10',
    )

    // BFCache restore rotates leaseId and sends fresh heartbeat
    const bfEvent = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(bfEvent, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(bfEvent)
    })
    await flushMicrotasks()
    expect(h1.result.current.leaseId).not.toBe(leaseBeforeBfcache)
  })

  it('sendAuthedKeepalivePost sends with captured token only when auth session matches, never borrowing a new account token', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    try {
      const ok = sendAuthedKeepalivePost(
        '/merchant-support/presence/release',
        { leaseId: 'lease_keepalive_0000001', expectedTenureKey: 'm:1:owner' },
        'auth-legacy:1:10:sid-10',
        'tok-user-10',
      )
      expect(ok).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/merchant-support/presence/release',
        expect.objectContaining({
          method: 'POST',
          keepalive: true,
          credentials: 'include',
          headers: expect.objectContaining({
            Authorization: 'Bearer tok-user-10',
          }),
        }),
      )

      // Account switches -> stale keepalive call MUST NOT send or borrow the new account's token
      useAuthStore.setState({
        isLoggedIn: true,
        authEpoch: 2,
        accessToken: 'tok-user-20',
        sessionId: 'sid-20',
        user: { id: 20, email: 'other@test.local', role: 'merchant' } as never,
      })
      const blocked = sendAuthedKeepalivePost(
        '/merchant-support/presence/release',
        { leaseId: 'lease_keepalive_0000001', expectedTenureKey: 'm:1:owner' },
        'auth-legacy:1:10:sid-10',
        'tok-user-10',
      )
      expect(blocked).toBe(false)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('caps hidden-tab heartbeat cadence at min(60000, floor(leaseTtlMs / 2)) for both short and large TTLs (P2-01)', async () => {
    apiMocks.heartbeatMerchantPresence
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, {
          leaseTtlMs: 30_000,
          heartbeatIntervalMs: 15_000,
        }),
      )
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, {
          leaseTtlMs: 240_000,
          heartbeatIntervalMs: 90_000,
        }),
      )
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, {
          leaseTtlMs: 240_000,
          heartbeatIntervalMs: 90_000,
        }),
      )

    setVisibility('hidden')
    renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

    // Short TTL=30s, interval=15s -> hidden cadence = min(60s, floor(30s/2)) = 15s
    await act(async () => {
      vi.advanceTimersByTime(15_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)

    // Large TTL=240s, interval=90s -> hidden cadence MUST be 60s (NOT 90s!)
    await act(async () => {
      vi.advanceTimersByTime(59_000)
    })
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
  })

  it('P1-03: drops same-scope stale 403/401/409 errors older than a newer committed heartbeat', async () => {
    const onAccessDenied = vi.fn()
    const onTenureConflict = vi.fn()
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
    )
    const { result } = renderHook(() =>
      useMerchantCsPresence({ self: makeSelf(), onAccessDenied, onTenureConflict }),
    )
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_online')

    for (const staleErr of [
      { response: { status: 403, data: { error: { code: 'FORBIDDEN' } } } },
      { response: { status: 401, data: { error: { code: 'UNAUTHORIZED' } } } },
      { response: { status: 409, data: { error: { code: 'STATE_CONFLICT' } } } },
    ]) {
      await act(async () => {
        vi.advanceTimersByTime(3_000)
      })
      const slowGet = deferred<MerchantShopPresenceView>()
      const newerHb = deferred<MerchantPresenceHeartbeatResponse>()
      apiMocks.getMerchantPresence.mockReturnValueOnce(slowGet.promise)
      apiMocks.heartbeatMerchantPresence.mockReturnValueOnce(newerHb.promise)

      act(() => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      act(() => {
        result.current.triggerHeartbeat()
      })
      const callIdx = apiMocks.heartbeatMerchantPresence.mock.calls.length - 1
      const latestLeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[callIdx][0].leaseId
      newerHb.resolve(makeHeartbeatRes(latestLeaseId, { shopStatus: 'human_away' }))
      await flushMicrotasks()

      slowGet.reject(staleErr)
      await flushMicrotasks()
    }

    expect(onAccessDenied).not.toHaveBeenCalled()
    expect(onTenureConflict).not.toHaveBeenCalled()

    // Heartbeat timer MUST remain active (not stopped by stale 401/403)!
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
    )
    const callsBefore = apiMocks.heartbeatMerchantPresence.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(callsBefore + 1)
  })

  it('P1-04: older 200 resolving after newer 429 Retry-After: 600 NEVER cancels backoff or timer', async () => {
    const olderHb = deferred<MerchantPresenceHeartbeatResponse>()
    const newer429Hb = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(olderHb.promise)
      .mockReturnValueOnce(newer429Hb.promise)

    const { result } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    const olderLeaseId = apiMocks.heartbeatMerchantPresence.mock.calls[0][0].leaseId

    // Fire a concurrent manual heartbeat that gets 429 Retry-After: 600 FIRST
    act(() => {
      result.current.triggerHeartbeat()
    })
    newer429Hb.reject({ response: { status: 429, headers: { 'retry-after': '600' } } })
    await flushMicrotasks()
    expect(result.current.rateLimited).toBe(true)

    // Now the older heartbeat resolves 200 -> MUST be dropped without cancelling the 600s backoff!
    olderHb.resolve(makeHeartbeatRes(olderLeaseId, { shopStatus: 'human_online' }))
    await flushMicrotasks()
    expect(result.current.rateLimited).toBe(true)
    expect(result.current.shopPresence).toBeNull()

    // Visibility return & 60s advance inside backoff window -> ZERO premature requests!
    await act(async () => {
      vi.advanceTimersByTime(60_000)
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)

    // After full 600s expires -> recovery heartbeat fires!
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
    )
    await act(async () => {
      vi.advanceTimersByTime(540_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
    expect(result.current.rateLimited).toBe(false)
  })

  it('P2-02 & P2-04: null shopPresence keeps timer alive and mismatched GET dutyTenureKey is dropped + triggers /self refresh', async () => {
    const onTenureConflict = vi.fn()
    apiMocks.heartbeatMerchantPresence
      .mockImplementationOnce(async (input: { leaseId: string }) => ({
        ok: true,
        presenceMode: 'redis' as const,
        leaseId: input.leaseId,
        dutyTenureKey: 'm:1:owner',
        activeLeaseCount: 1,
        leaseExpiresAt: '2026-12-26T12:02:00.000Z',
        leaseTtlMs: 120_000,
        heartbeatIntervalMs: 45_000,
        shopPresence: null,
      }))
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
      )

    const { result } = renderHook(() =>
      useMerchantCsPresence({ self: makeSelf(), onTenureConflict }),
    )
    await flushMicrotasks()
    expect(result.current.networkError).toBe(true)
    expect(onTenureConflict).toHaveBeenCalledTimes(1)

    // Next scheduled timer MUST still fire after 45s (never permanently stalled)!
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    expect(result.current.shopPresence?.shopStatus).toBe('human_online')
    expect(result.current.networkError).toBe(false)

    // P2-04: server switched shop/tenure before /self updated -> GET /presence returns mismatched dutyTenureKey
    apiMocks.getMerchantPresence.mockResolvedValueOnce(
      makePresenceView({
        shopStatus: 'human_offline',
        self: {
          userId: 10,
          dutyStatus: 'offline',
          dutyTenureKey: 'm:99:staff:77',
          isConnected: false,
          activeLeaseCount: 0,
          presenceState: 'offline',
        },
      }),
    )
    await act(async () => {
      vi.advanceTimersByTime(3_000)
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await flushMicrotasks()
    // Mismatched payload MUST be dropped and /self refresh requested
    expect(result.current.shopPresence?.shopStatus).toBe('human_online')
    expect(result.current.shopPresence?.self.dutyTenureKey).toBe('m:1:owner')
    expect(onTenureConflict).toHaveBeenCalledTimes(2)
  })

  it('R2-P1-03: pre-429 in-flight newer 200 NEVER clears 600s backoff and shorter concurrent 429 NEVER shrinks window', async () => {
    const reqA = deferred<MerchantPresenceHeartbeatResponse>()
    const reqB = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise)

    const { result } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    // Issue concurrent B BEFORE A receives 429
    act(() => {
      result.current.triggerHeartbeat()
    })
    const leaseB = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId

    // A (older seq=1) receives 429 Retry-After: 600 FIRST
    reqA.reject({ response: { status: 429, headers: { 'retry-after': '600' } } })
    await flushMicrotasks()
    expect(result.current.rateLimited).toBe(true)

    // B (newer seq=2, already in-flight BEFORE 429) resolves 200 -> MUST NOT clear 429 or arm 45s timer!
    reqB.resolve(makeHeartbeatRes(leaseB, { shopStatus: 'human_online' }))
    await flushMicrotasks()
    expect(result.current.rateLimited).toBe(true)

    // Advancing 45s MUST NOT send a 3rd heartbeat!
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)

    // Advancing to 599s still sends ZERO heartbeats
    await act(async () => {
      vi.advanceTimersByTime(554_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)

    // At 600s, fresh request #3 fires, succeeds, and clears rateLimited!
    apiMocks.heartbeatMerchantPresence.mockImplementationOnce(async (input: { leaseId: string }) =>
      makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
    )
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
    expect(result.current.rateLimited).toBe(false)

    // Concurrent 429s: 600s followed by 30s MUST keep the full 600s window!
    const c1 = deferred<MerchantPresenceHeartbeatResponse>()
    const c2 = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(c1.promise)
      .mockReturnValueOnce(c2.promise)
    act(() => {
      result.current.triggerHeartbeat()
      result.current.triggerHeartbeat()
    })
    c1.reject({ response: { status: 429, headers: { 'retry-after': '600' } } })
    await flushMicrotasks()
    c2.reject({ response: { status: 429, headers: { 'retry-after': '30' } } })
    await flushMicrotasks()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(5)
  })

  it('R2-P1-04: BFCache lease rotation invalidates pre-rotation 200 and 401 while preserving active 429 backoff', async () => {
    // (a) Old pre-BFCache 200 returning before new rotated heartbeat resolves MUST NOT commit stale state
    const oldHb200 = deferred<MerchantPresenceHeartbeatResponse>()
    const newHb200 = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(oldHb200.promise)
      .mockReturnValueOnce(newHb200.promise)

    const { result, unmount } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    const oldLease = apiMocks.heartbeatMerchantPresence.mock.calls[0][0].leaseId

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
      const evt = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(evt, 'persisted', { value: true })
      window.dispatchEvent(evt)
    })
    const newLease = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId
    expect(newLease).not.toBe(oldLease)

    oldHb200.resolve(makeHeartbeatRes(oldLease, { shopStatus: 'human_online' }))
    await flushMicrotasks()
    // Pre-BFCache snapshot MUST be ignored!
    expect(result.current.shopPresence).toBeNull()

    newHb200.resolve(makeHeartbeatRes(newLease, { shopStatus: 'human_away' }))
    await flushMicrotasks()
    expect(result.current.shopPresence?.shopStatus).toBe('human_away')
    unmount()

    // (b) Old pre-BFCache 401 returning before new rotated heartbeat resolves MUST NOT permanently stop renewals
    apiMocks.heartbeatMerchantPresence.mockReset()
    const oldHb401 = deferred<MerchantPresenceHeartbeatResponse>()
    const newHbOk = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(oldHb401.promise)
      .mockReturnValueOnce(newHbOk.promise)
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
      )

    const { result: res2, unmount: unmount2 } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
      const evt = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(evt, 'persisted', { value: true })
      window.dispatchEvent(evt)
    })
    const lease2 = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId

    oldHb401.reject({ response: { status: 401, data: { error: { code: 'UNAUTHORIZED' } } } })
    await flushMicrotasks()
    newHbOk.resolve(makeHeartbeatRes(lease2, { shopStatus: 'human_online' }))
    await flushMicrotasks()
    expect(res2.current.shopPresence?.shopStatus).toBe('human_online')

    // Advancing 45s MUST fire heartbeat #3 (not permanently stopped by pre-BFCache 401)!
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
    unmount2()

    // (c) BFCache restore during an active 600s 429 backoff preserves the remaining backoff deadline!
    apiMocks.heartbeatMerchantPresence.mockReset()
    apiMocks.heartbeatMerchantPresence
      .mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '600' } } })
      .mockImplementationOnce(async (input: { leaseId: string }) =>
        makeHeartbeatRes(input.leaseId, { shopStatus: 'human_online' }),
      )
    const { result: res3 } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    expect(res3.current.rateLimited).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(10_000)
      window.dispatchEvent(new Event('pagehide'))
      const evt = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(evt, 'persisted', { value: true })
      window.dispatchEvent(evt)
    })
    await flushMicrotasks()
    // No immediate BFCache heartbeat during active 429 backoff!
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(589_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    expect(res3.current.rateLimited).toBe(false)
  })

  it('R3-P1-01: slow superseded heartbeat NEVER swallows subsequent renewal or short-429 recovery timer', async () => {
    const shortRes = (leaseId: string, shopStatus: 'human_online' | 'human_away' = 'human_online') => ({
      ...makeHeartbeatRes(leaseId, { shopStatus }),
      heartbeatIntervalMs: 5_000,
      leaseTtlMs: 15_000,
    })

    // Case 1 & 2: steady running (5s interval / 15s TTL) -> slow timer A -> fast manual B returns 200 ->
    // next timer at +5s MUST fire even while slow A is still in-flight (both when A later returns 200 and network error).
    for (const slowAOutcome of ['200', 'network_error'] as const) {
      apiMocks.heartbeatMerchantPresence.mockReset()
      const slowA = deferred<MerchantPresenceHeartbeatResponse>()
      const fastB = deferred<MerchantPresenceHeartbeatResponse>()
      apiMocks.heartbeatMerchantPresence
        .mockImplementationOnce(async (input: { leaseId: string }) => shortRes(input.leaseId))
        .mockReturnValueOnce(slowA.promise)
        .mockReturnValueOnce(fastB.promise)
        .mockImplementation(async (input: { leaseId: string }) => shortRes(input.leaseId))

      const { result, unmount } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
      await flushMicrotasks()
      expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

      // t=5s: scheduled timer fires slow A
      await act(async () => {
        vi.advanceTimersByTime(5_000)
      })
      expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
      const leaseA = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId

      // t=5.1s: manual trigger fires fast B and succeeds immediately
      await act(async () => {
        vi.advanceTimersByTime(100)
        result.current.triggerHeartbeat()
      })
      expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(3)
      const leaseB = apiMocks.heartbeatMerchantPresence.mock.calls[2][0].leaseId
      fastB.resolve(shortRes(leaseB, 'human_away'))
      await flushMicrotasks()
      expect(result.current.shopPresence?.shopStatus).toBe('human_away')

      // t=10.1s: scheduled timer fires while slow A is STILL in-flight -> MUST NOT be swallowed!
      await act(async () => {
        vi.advanceTimersByTime(5_000)
      })
      await flushMicrotasks()
      expect(apiMocks.heartbeatMerchantPresence.mock.calls.length).toBeGreaterThan(3)

      // t=11.1s: slow A finally returns 200 or network error -> MUST NOT stop subsequent renewals
      await act(async () => {
        vi.advanceTimersByTime(1_000)
      })
      if (slowAOutcome === '200') {
        slowA.resolve(shortRes(leaseA, 'human_online'))
      } else {
        slowA.reject(new Error('late timeout'))
      }
      await flushMicrotasks()

      const callsAt11s = apiMocks.heartbeatMerchantPresence.mock.calls.length
      await act(async () => {
        vi.advanceTimersByTime(15_000)
      })
      await flushMicrotasks()
      expect(apiMocks.heartbeatMerchantPresence.mock.calls.length).toBeGreaterThan(callsAt11s)
      unmount()
    }

    // Case 3: slow timer A -> manual B returns short 429 Retry-After: 5 -> at +5s recovery heartbeat MUST fire and clear rateLimited!
    apiMocks.heartbeatMerchantPresence.mockReset()
    const slowA429 = deferred<MerchantPresenceHeartbeatResponse>()
    const fastB429 = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockImplementationOnce(async (input: { leaseId: string }) => shortRes(input.leaseId))
      .mockReturnValueOnce(slowA429.promise)
      .mockReturnValueOnce(fastB429.promise)
      .mockImplementation(async (input: { leaseId: string }) => shortRes(input.leaseId))

    const { result: res429, unmount: unmount429 } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    const leaseA429 = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId
    await act(async () => {
      vi.advanceTimersByTime(100)
      res429.current.triggerHeartbeat()
    })
    fastB429.reject({ response: { status: 429, headers: { 'retry-after': '5' } } })
    await flushMicrotasks()
    expect(res429.current.rateLimited).toBe(true)

    // Backoff expires at +5s while slowA429 is STILL pending -> recovery heartbeat MUST fire & clear rateLimited!
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence.mock.calls.length).toBeGreaterThan(3)
    expect(res429.current.rateLimited).toBe(false)

    // Late slowA429 settles -> renewals keep running
    slowA429.resolve(shortRes(leaseA429))
    await flushMicrotasks()
    const afterRecoveryCalls = apiMocks.heartbeatMerchantPresence.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence.mock.calls.length).toBeGreaterThan(afterRecoveryCalls)
    unmount429()

    // Case 4: active in-flight manual heartbeat skips scheduled timer, then GET /presence supersedes it -> timer MUST still recover!
    apiMocks.heartbeatMerchantPresence.mockReset()
    apiMocks.getMerchantPresence.mockReset()
    const slowManual = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockImplementationOnce(async (input: { leaseId: string }) => shortRes(input.leaseId))
      .mockReturnValueOnce(slowManual.promise)
      .mockImplementation(async (input: { leaseId: string }) => shortRes(input.leaseId))
    apiMocks.getMerchantPresence.mockResolvedValueOnce(
      makePresenceView({ shopStatus: 'human_online', heartbeatIntervalMs: 5_000, leaseTtlMs: 15_000 }),
    )

    const { result: resGet, unmount: unmountGet } = renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    // t=4s: manual heartbeat starts (eligible, seq=2)
    await act(async () => {
      vi.advanceTimersByTime(4_000)
      resGet.current.triggerHeartbeat()
    })
    const slowManualLease = apiMocks.heartbeatMerchantPresence.mock.calls[1][0].leaseId
    // t=5s: scheduled timer fires and skips because seq=2 is eligible -> records pendingTimerReschedule
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    // t=6s: manual GET /presence resolves (seq=3), superseding seq=2 -> immediately re-arms timer!
    await act(async () => {
      vi.advanceTimersByTime(1_000)
      resGet.current.refreshPresence()
    })
    await flushMicrotasks()
    slowManual.resolve(shortRes(slowManualLease))
    await flushMicrotasks()
    // Advancing 5s MUST fire heartbeat #3!
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence.mock.calls.length).toBeGreaterThanOrEqual(3)
    unmountGet()

    // Case 5: slow mount heartbeat superseded by manual GET /presence BEFORE first timer ever armed -> timer MUST still arm!
    apiMocks.heartbeatMerchantPresence.mockReset()
    apiMocks.getMerchantPresence.mockReset()
    const slowMount = deferred<MerchantPresenceHeartbeatResponse>()
    apiMocks.heartbeatMerchantPresence
      .mockReturnValueOnce(slowMount.promise)
      .mockImplementation(async (input: { leaseId: string }) => shortRes(input.leaseId))
    apiMocks.getMerchantPresence.mockResolvedValueOnce(
      makePresenceView({ shopStatus: 'human_online', heartbeatIntervalMs: 5_000, leaseTtlMs: 15_000 }),
    )
    const { result: resMountGet, unmount: unmountMountGet } = renderHook(() =>
      useMerchantCsPresence({ self: makeSelf() }),
    )
    const slowMountLease = apiMocks.heartbeatMerchantPresence.mock.calls[0][0].leaseId
    act(() => {
      resMountGet.current.refreshPresence()
    })
    await flushMicrotasks()
    slowMount.resolve(shortRes(slowMountLease))
    await flushMicrotasks()
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
    unmountMountGet()
  })
})
