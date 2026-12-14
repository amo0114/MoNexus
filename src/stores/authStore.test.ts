import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionContext } from '../auth/sessionContext'
import {
  beginPendingAuthSessionCommit,
  readPendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  beginPendingAuthRefresh,
  markAuthRefreshUncertain,
  readPendingAuthRefresh,
} from '../auth/pendingAuthRefresh'
import { useAppStore } from './appStore'
import { useAuthStore } from './authStore'

function createAccessToken(
  userId: number,
  sessionId: string,
  expirationOffsetSeconds = 60,
  jti?: string,
): string {
  const payload = {
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + expirationOffsetSeconds,
    ...(jti ? { jti } : {}),
  }
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload))
  const payloadBinary = Array.from(payloadBytes, (value) => String.fromCharCode(value)).join('')
  const encodedPayload = btoa(payloadBinary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${encodedPayload}.signature`
}

const userA = {
  id: 101,
  email: 'auth-a@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

const userB = {
  id: 202,
  email: 'auth-b@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

function commitTestSession(user: typeof userA | typeof userB, accessToken: string, authEpoch: number): boolean {
  return useAuthStore.getState().login(
    user,
    accessToken,
    authEpoch,
    beginPendingAuthSessionCommit(accessToken),
  )
}

beforeEach(() => {
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
  localStorage.clear()
  useAppStore.setState({
    orderAttentionCount: 0,
    notificationUnreadCount: 0,
    notificationUnreadStatus: 'unknown',
    toasts: [],
    islandNotice: null,
  })
})

describe('authStore identity generations', () => {
  it('does not let an older refresh write a token after another account signs in', () => {
    const epochA = useAuthStore.getState().beginIdentityTransition()
    const tokenA = createAccessToken(userA.id, 'session-a')
    expect(commitTestSession(userA, tokenA, epochA)).toBe(true)
    const contextA = getAuthSessionContext(useAuthStore.getState())
    expect(contextA).not.toBeNull()

    const epochB = useAuthStore.getState().beginIdentityTransition()
    const tokenB = createAccessToken(userB.id, 'session-b')
    expect(commitTestSession(userB, tokenB, epochB)).toBe(true)

    const accepted = useAuthStore.getState().setAccessTokenForSession(
      createAccessToken(userA.id, 'session-a', 120),
      contextA!,
    )

    expect(accepted).toBe(false)
    expect(useAuthStore.getState()).toMatchObject({ user: userB, accessToken: tokenB, isLoggedIn: true })
  })

  it('clears notification counts and pending toasts as soon as identity changes', () => {
    const epochA = useAuthStore.getState().beginIdentityTransition()
    expect(commitTestSession(userA, createAccessToken(userA.id, 'session-a'), epochA)).toBe(true)
    useAppStore.setState({
      orderAttentionCount: 4,
      notificationUnreadCount: 7,
      notificationUnreadStatus: 'known',
      toasts: [{ id: 1, message: 'account A', type: 'info' }],
      islandNotice: { id: 2, message: 'account A', type: 'success' },
    })

    useAuthStore.getState().beginIdentityTransition()

    expect(useAppStore.getState()).toMatchObject({
      orderAttentionCount: 0,
      notificationUnreadCount: 0,
      notificationUnreadStatus: 'unknown',
      toasts: [],
      islandNotice: null,
    })
  })

  it('keeps another tab persisted login after a rejected stale update', () => {
    const epochA = useAuthStore.getState().beginIdentityTransition()
    const tokenA = createAccessToken(userA.id, 'session-a')
    expect(commitTestSession(userA, tokenA, epochA)).toBe(true)
    const contextA = getAuthSessionContext(useAuthStore.getState())!

    const tokenB = createAccessToken(userB.id, 'session-b')
    const persistedUserB = JSON.stringify({
      state: { user: userB, accessToken: tokenB, sessionId: 'session-b', isLoggedIn: true },
      version: 0,
    })
    localStorage.setItem('monexus-auth', persistedUserB)

    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    expect(localStorage.getItem('monexus-auth')).toBe(persistedUserB)

    expect(useAuthStore.getState().setUser(userA, contextA)).toBe(false)
    expect(useAuthStore.getState().updatePoints(999, contextA)).toBe(false)
    expect(useAuthStore.getState().setAccessTokenForSession(tokenA, contextA)).toBe(false)

    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, isLoggedIn: false })
    expect(localStorage.getItem('monexus-auth')).toBe(persistedUserB)
  })

  it('prevents stale-tab setUser and updatePoints from downgrading a newer persisted refresh token and resets attemptId on identity switch', () => {
    const epochA = useAuthStore.getState().beginIdentityTransition()
    const tokenA0 = createAccessToken(userA.id, 'session-a', 60, 'tok-0')
    const tokenA1 = createAccessToken(userA.id, 'session-a', 60, 'tok-1') // same exp, distinct token values
    expect(tokenA0).not.toBe(tokenA1)
    expect(commitTestSession(userA, tokenA0, epochA)).toBe(true)
    const contextA = getAuthSessionContext(useAuthStore.getState())!

    // Another tab rotated the same session and persisted tokenA1 + attemptId.
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: userA,
        isLoggedIn: true,
        accessToken: tokenA1,
        sessionId: 'session-a',
        lastCompletedRefreshAttemptId: 'attempt-from-tab-b',
      },
      version: 0,
    }))

    // Stale tab updates profile and points while still holding tokenA0 in memory.
    expect(useAuthStore.getState().setUser({ ...userA, nickname: 'Updated' } as never, contextA)).toBe(true)
    expect(useAuthStore.getState().updatePoints(250, contextA)).toBe(true)

    const persistedAfterProfileUpdates = JSON.parse(localStorage.getItem('monexus-auth')!)
    expect(persistedAfterProfileUpdates.state.accessToken).toBe(tokenA1)
    expect(persistedAfterProfileUpdates.state.lastCompletedRefreshAttemptId).toBe('attempt-from-tab-b')
    expect(persistedAfterProfileUpdates.state.user.points).toBe(250)

    // Explicit refresh commit updates both token and attemptId; identity switch resets attemptId.
    expect(useAuthStore.getState().setAccessTokenForSession(tokenA1, contextA, 'attempt-local-2')).toBe(true)
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBe('attempt-local-2')

    const epochB = useAuthStore.getState().beginIdentityTransition()
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBeNull()
    expect(commitTestSession(userB, createAccessToken(userB.id, 'session-b'), epochB)).toBe(true)
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBeNull()
  })

  it('prevents stale-tab setUser and updatePoints from resurrecting a logged-out persisted session before storage event arrives', () => {
    const epochA = useAuthStore.getState().beginIdentityTransition()
    const tokenA = createAccessToken(userA.id, 'session-logout-race', 60, 'race-1')
    expect(commitTestSession(userA, tokenA, epochA)).toBe(true)
    const contextA = getAuthSessionContext(useAuthStore.getState())!

    // Tab A logs out and writes a signed-out snapshot; Tab B has not processed storage event yet.
    const signedOutSnapshot = JSON.stringify({
      state: {
        user: null,
        isLoggedIn: false,
        accessToken: null,
        sessionId: null,
        lastCompletedRefreshAttemptId: null,
      },
      version: 0,
    })
    localStorage.setItem('monexus-auth', signedOutSnapshot)

    useAuthStore.getState().setUser({ ...userA, nickname: 'LateMe' } as never, contextA)
    useAuthStore.getState().updatePoints(999, contextA)
    expect(localStorage.getItem('monexus-auth')).toBe(signedOutSnapshot)

    // Also verify cleared key (`null`) is never resurrected by profile/points writes.
    localStorage.removeItem('monexus-auth')
    useAuthStore.getState().setUser({ ...userA, nickname: 'LateMe2' } as never, contextA)
    useAuthStore.getState().updatePoints(888, contextA)
    expect(localStorage.getItem('monexus-auth')).toBeNull()
  })

  it('returns false, rolls back memory, and preserves pending session/refresh guards if login persistence fails', () => {
    const epochOld = useAuthStore.getState().beginIdentityTransition()
    const oldToken = createAccessToken(userA.id, 'session-old-guard', 60, 'old-1')
    expect(commitTestSession(userA, oldToken, epochOld)).toBe(true)
    const oldGuard = markAuthRefreshUncertain(
      beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-old-guard' })!,
    )!

    const nextEpoch = useAuthStore.getState().beginUnpersistedIdentityTransition()
    const newToken = createAccessToken(userB.id, 'session-new-fail', 60, 'new-1')
    const commitProof = beginPendingAuthSessionCommit(newToken)

    const realSetItem = Storage.prototype.setItem
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, val: string) {
      if (key === 'monexus-auth') throw new Error('QuotaExceededError')
      return realSetItem.call(this, key, val)
    })

    try {
      const ok = useAuthStore.getState().login(userB, newToken, nextEpoch, commitProof)
      expect(ok).toBe(false)
      expect(useAuthStore.getState().isLoggedIn).toBe(false)
      expect(useAuthStore.getState().user).toBeNull()
      // Coordination guards must stay intact when login persistence failed.
      expect(readPendingAuthSessionCommit()?.sessionId).toBe('session-new-fail')
      expect(readPendingAuthRefresh()?.attemptId).toBe(oldGuard.attemptId)
    } finally {
      setItemSpy.mockRestore()
    }
  })
})
