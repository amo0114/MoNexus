import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AuthCorrelationIdUnavailableError,
  generateAuthCorrelationId,
  isAuthCorrelationIdUnavailableError,
  tryGenerateAuthCorrelationId,
} from './correlationId'
import {
  beginPendingAuthRefresh,
  claimPendingAuthRefresh,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefresh,
} from './pendingAuthRefresh'
import {
  beginPendingAuthSessionCommit,
  PENDING_AUTH_SESSION_STORAGE_KEY,
  readPendingAuthSessionCommit,
} from './pendingAuthSession'
import { broadcastAuthSessionChange } from './sessionStorageSync'

function makeTestAccessToken(userId: number, sessionId: string): string {
  const encode = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`
}

describe('auth correlation ID generation and Web Crypto fail-closed degradation', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('produces distinct IDs across two independent module instances under a fixed clock when crypto.randomUUID is available', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'))
    const mathRandomSpy = vi.spyOn(Math, 'random')

    vi.resetModules()
    const tabA = await import('./correlationId')
    vi.resetModules()
    const tabB = await import('./correlationId')

    for (const prefix of ['event', 'tx', 'attempt']) {
      const idA = tabA.generateAuthCorrelationId(prefix)
      const idB = tabB.generateAuthCorrelationId(prefix)
      expect(idA).not.toBe(idB)
      expect(idA.startsWith(`${prefix}-`)).toBe(true)
      expect(idB.startsWith(`${prefix}-`)).toBe(true)
    }
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })

  it('produces distinct RFC 4122 v4 UUIDs across two independent module instances under a fixed clock when only crypto.getRandomValues is available', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'))
    const mathRandomSpy = vi.spyOn(Math, 'random')
    const nativeGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
    vi.stubGlobal('crypto', { getRandomValues: nativeGetRandomValues })

    vi.resetModules()
    const tabA = await import('./correlationId')
    vi.resetModules()
    const tabB = await import('./correlationId')

    for (const prefix of ['event', 'tx', 'attempt']) {
      const idA = tabA.generateAuthCorrelationId(prefix)
      const idB = tabB.generateAuthCorrelationId(prefix)
      expect(idA).toMatch(new RegExp(`^${prefix}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`))
      expect(idB).toMatch(new RegExp(`^${prefix}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`))
      expect(idA).not.toBe(idB)
    }
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })

  it('fails closed across independent module instances under a fixed clock when Web Crypto is absent instead of generating colliding local-counter IDs', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'))
    const mathRandomSpy = vi.spyOn(Math, 'random')
    vi.stubGlobal('crypto', undefined)

    vi.resetModules()
    const tabA = await import('./correlationId')
    vi.resetModules()
    const tabB = await import('./correlationId')

    expect(tabA.tryGenerateAuthCorrelationId('attempt')).toBeNull()
    expect(tabB.tryGenerateAuthCorrelationId('attempt')).toBeNull()
    expect(() => tabA.generateAuthCorrelationId('tx')).toThrow(tabA.AuthCorrelationIdUnavailableError)
    expect(() => tabB.generateAuthCorrelationId('tx')).toThrow(tabB.AuthCorrelationIdUnavailableError)
    expect(tryGenerateAuthCorrelationId('event')).toBeNull()
    try {
      generateAuthCorrelationId('tx')
      expect.unreachable('expected AuthCorrelationIdUnavailableError')
    } catch (err) {
      expect(err).toBeInstanceOf(AuthCorrelationIdUnavailableError)
      expect(isAuthCorrelationIdUnavailableError(err)).toBe(true)
    }
    expect(mathRandomSpy).not.toHaveBeenCalled()
  })

  it('preserves another tab pending refresh marker and refuses claiming when Web Crypto is absent (P1-CI-01)', async () => {
    const identity = { userId: 42, sessionId: 'sess-alpha' }
    const tabAMarker = beginPendingAuthRefresh(identity)
    expect(tabAMarker).not.toBeNull()
    const rawBefore = localStorage.getItem(PENDING_AUTH_REFRESH_KEY)

    vi.stubGlobal('crypto', undefined)

    // Even if lastCompletedAttemptId matches or Web Locks are active/inactive,
    // degraded Web Crypto must fail closed without clearing or overwriting Tab A's marker.
    const lockedClaim = await claimPendingAuthRefresh(identity, {
      crossTabLockActive: true,
      lastCompletedAttemptId: tabAMarker!.attemptId,
    })
    expect(lockedClaim).toEqual({
      ok: false,
      reason: 'crypto_unavailable',
      existing: tabAMarker,
    })

    const unlockedClaim = await claimPendingAuthRefresh(identity, {
      crossTabLockActive: false,
      lastCompletedAttemptId: tabAMarker!.attemptId,
    })
    expect(unlockedClaim).toEqual({
      ok: false,
      reason: 'crypto_unavailable',
      existing: tabAMarker,
    })

    expect(beginPendingAuthRefresh(identity, tabAMarker!.attemptId)).toBeNull()
    expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBe(rawBefore)
    expect(readPendingAuthRefresh()).toEqual(tabAMarker)
  })

  it('preserves another tab pending session commit marker when Web Crypto is absent (P1-CI-01)', () => {
    const tokenA = makeTestAccessToken(101, 'sess-tab-a')
    const tokenB = makeTestAccessToken(202, 'sess-tab-b')
    const tabAMarker = beginPendingAuthSessionCommit(tokenA)
    const rawBefore = localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)

    vi.stubGlobal('crypto', undefined)

    expect(() => beginPendingAuthSessionCommit(tokenB)).toThrow(AuthCorrelationIdUnavailableError)
    expect(localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)).toBe(rawBefore)
    expect(readPendingAuthSessionCommit()).toEqual(tabAMarker)
  })

  it('skips auxiliary session-change broadcast without throwing or emitting a colliding eventId when Web Crypto is absent (P1-CI-01)', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    const postMessageSpy = vi.fn()
    vi.stubGlobal('BroadcastChannel', class MockBroadcastChannel {
      postMessage = postMessageSpy
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null
    })
    vi.stubGlobal('crypto', undefined)

    expect(() => broadcastAuthSessionChange({ userId: 7, sessionId: 'sess-7' })).not.toThrow()
    expect(() => broadcastAuthSessionChange(null)).not.toThrow()
    expect(postMessageSpy).not.toHaveBeenCalled()
    expect(setItemSpy).not.toHaveBeenCalled()
  })
})
