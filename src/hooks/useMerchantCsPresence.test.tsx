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
      .mockResolvedValueOnce(makeHeartbeatRes('lease_recovered'))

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
    apiMocks.heartbeatMerchantPresence.mockResolvedValueOnce(makeHeartbeatRes('lease_next'))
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
      .mockResolvedValueOnce(makeHeartbeatRes('lease_ok'))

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
    shopBDeferred.resolve(
      makeHeartbeatRes('lease_b', {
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
    shopADeferred.resolve(makeHeartbeatRes('lease_a', { shopStatus: 'human_online' }))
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

    rehireNewDeferred.resolve(
      makeHeartbeatRes('lease_new', {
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
    apiMocks.heartbeatMerchantPresence.mockResolvedValueOnce(
      makeHeartbeatRes('lease_1', { shopStatus: 'human_online' }),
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
    newerHb.resolve(makeHeartbeatRes('lease_1', { shopStatus: 'human_away' }))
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

  it('caps hidden-tab heartbeat cadence at floor(leaseTtlMs / 2) when server leaseTtlMs < 120s', async () => {
    apiMocks.heartbeatMerchantPresence
      .mockResolvedValueOnce(
        makeHeartbeatRes('lease_short_ttl', {
          leaseTtlMs: 30_000,
          heartbeatIntervalMs: 15_000,
        }),
      )
      .mockResolvedValueOnce(
        makeHeartbeatRes('lease_short_ttl', {
          leaseTtlMs: 30_000,
          heartbeatIntervalMs: 15_000,
        }),
      )

    setVisibility('hidden')
    renderHook(() => useMerchantCsPresence({ self: makeSelf() }))
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(1)

    // With TTL=30s and interval=15s, hidden cadence MUST be 15s (floor(30s / 2)), NOT 60s!
    await act(async () => {
      vi.advanceTimersByTime(15_000)
    })
    await flushMicrotasks()
    expect(apiMocks.heartbeatMerchantPresence).toHaveBeenCalledTimes(2)
  })
})
