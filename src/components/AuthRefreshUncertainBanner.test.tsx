import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import AuthRefreshUncertainBanner from './AuthRefreshUncertainBanner'
import {
  beginPendingAuthRefresh,
  clearPendingAuthRefreshIfOwned,
  markAuthRefreshUncertain,
  notifyAuthRefreshRecovered,
  notifyAuthRefreshReleased,
  notifyAuthRefreshUncertain,
  PENDING_AUTH_REFRESH_KEY,
} from '../auth/pendingAuthRefresh'
import { subscribeToAuthSessionChanges } from '../auth/sessionStorageSync'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext } from '../auth/sessionContext'

function createToken(userId: number, sessionId: string, jti = 't1'): string {
  const payload = { userId, sid: sessionId, exp: Math.floor(Date.now() / 1000) + 300, jti }
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  const bin = Array.from(bytes, (v) => String.fromCharCode(v)).join('')
  return `header.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}.sig`
}

function LoginStateInspector() {
  const loc = useLocation()
  return <pre data-testid="login-nav-state">{JSON.stringify(loc.state)}</pre>
}

beforeEach(() => {
  localStorage.clear()
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    lastCompletedRefreshAttemptId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
})

describe('AuthRefreshUncertainBanner', () => {
  it('auto-dismisses when a sibling tab completes the blocked refresh attempt and clears pending protection', () => {
    const token0 = createToken(501, 'sess-banner', 't0')
    const token1 = createToken(501, 'sess-banner', 't1')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 501, email: 'banner@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token0,
      epoch,
      beginPendingAuthSessionCommit(token0),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!
    const attempt = beginPendingAuthRefresh({ userId: 501, sessionId: 'sess-banner' })!

    render(
      <MemoryRouter initialEntries={['/orders/ORD-999']}>
        <AuthRefreshUncertainBanner />
      </MemoryRouter>,
    )

    act(() => {
      notifyAuthRefreshUncertain({ userId: 501, sessionId: 'sess-banner' }, attempt.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // While pending marker still exists, recovery event must NOT prematurely hide the banner.
    act(() => {
      notifyAuthRefreshRecovered({ userId: 501, sessionId: 'sess-banner' }, attempt.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Once sibling tab clears the owned pending marker and commits token1 + attemptId, banner dismisses.
    act(() => {
      clearPendingAuthRefreshIfOwned(attempt)
      useAuthStore.getState().syncAccessTokenFromStorage(token1, ctx, attempt.attemptId)
      notifyAuthRefreshRecovered({ userId: 501, sessionId: 'sess-banner' }, attempt.attemptId)
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()
  })

  it('binds protected returnTo to the initiating userId when navigating to /login', () => {
    const token = createToken(808, 'sess-relogin', 't0')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 808, email: 'owner-a@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token,
      epoch,
      beginPendingAuthSessionCommit(token),
    )

    render(
      <MemoryRouter initialEntries={['/support/TK-SECRET-1']}>
        <Routes>
          <Route path="/support/:ticketNo" element={<AuthRefreshUncertainBanner />} />
          <Route path="/login" element={<LoginStateInspector />} />
        </Routes>
      </MemoryRouter>,
    )

    act(() => {
      notifyAuthRefreshUncertain({ userId: 808, sessionId: 'sess-relogin' })
    })
    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))

    expect(JSON.parse(screen.getByTestId('login-nav-state').textContent!)).toEqual({
      returnTo: '/support/TK-SECRET-1',
      returnToUserId: 808,
      reauth: true,
    })
  })

  it('always passes reauth: true when navigating to /login from non-protected pages', () => {
    const token = createToken(809, 'sess-relogin-home', 't0')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 809, email: 'home-a@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token,
      epoch,
      beginPendingAuthSessionCommit(token),
    )

    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<AuthRefreshUncertainBanner />} />
          <Route path="/login" element={<LoginStateInspector />} />
        </Routes>
      </MemoryRouter>,
    )

    act(() => {
      notifyAuthRefreshUncertain({ userId: 809, sessionId: 'sess-relogin-home' })
    })
    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))

    expect(JSON.parse(screen.getByTestId('login-nav-state').textContent!)).toEqual({
      reauth: true,
    })
  })

  it('does not auto-dismiss a null-attemptId uncertain banner using a historical lastCompletedRefreshAttemptId, and never downgrades an exact attemptId to null', () => {
    const token0 = createToken(909, 'sess-hist', 't0')
    const token1 = createToken(909, 'sess-hist', 't1')
    const token2 = createToken(909, 'sess-hist', 't2')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 909, email: 'hist@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token0,
      epoch,
      beginPendingAuthSessionCommit(token0),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    // Session already completed an earlier refresh (`attempt-historical-1`).
    useAuthStore.getState().setAccessTokenForSession(token1, ctx, 'attempt-historical-1')
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBe('attempt-historical-1')

    render(
      <MemoryRouter initialEntries={['/orders']}>
        <AuthRefreshUncertainBanner />
      </MemoryRouter>,
    )

    // A later storage/IndexedDB error raises a null-attemptId uncertain notice (with no pending marker in localStorage).
    act(() => {
      notifyAuthRefreshUncertain({ userId: 909, sessionId: 'sess-hist' }, null)
    })
    // Historical completion ID MUST NOT dismiss the newly raised banner!
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Replaying a recovery event with the old historical attemptId also MUST NOT dismiss it.
    act(() => {
      notifyAuthRefreshRecovered({ userId: 909, sessionId: 'sess-hist' }, 'attempt-historical-1')
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Only a strictly newer completed refresh attempt dismisses the null-attemptId banner.
    act(() => {
      useAuthStore.getState().syncAccessTokenFromStorage(token2, ctx, 'attempt-newer-2')
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()

    // Now verify a null-attemptId event cannot downgrade an existing exact attemptId notice.
    act(() => {
      notifyAuthRefreshUncertain({ userId: 909, sessionId: 'sess-hist' }, 'attempt-exact-3')
      notifyAuthRefreshUncertain({ userId: 909, sessionId: 'sess-hist' }, null)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // A different completion attemptId must NOT dismiss the exact-attempt notice.
    act(() => {
      notifyAuthRefreshRecovered({ userId: 909, sessionId: 'sess-hist' }, 'attempt-unrelated-99')
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Completing the exact matching attemptId dismisses it cleanly.
    act(() => {
      notifyAuthRefreshRecovered({ userId: 909, sessionId: 'sess-hist' }, 'attempt-exact-3')
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()
  })

  it('dismisses a competing-attempt banner when attempt X exits cleanly on 429 or when a subsequent attempt Y succeeds (R3-04)', () => {
    const token0 = createToken(910, 'sess-429-y', 't0')
    const tokenY = createToken(910, 'sess-429-y', 'tY')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 910, email: 'r304@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token0,
      epoch,
      beginPendingAuthSessionCommit(token0),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    render(
      <MemoryRouter initialEntries={['/orders']}>
        <AuthRefreshUncertainBanner />
      </MemoryRouter>,
    )

    // Case A: Tab B is bound to Tab A's attempt X; Tab A receives 429, clears X, and later attempt Y succeeds.
    const attemptX = beginPendingAuthRefresh({ userId: 910, sessionId: 'sess-429-y' })!
    act(() => {
      notifyAuthRefreshUncertain({ userId: 910, sessionId: 'sess-429-y' }, attemptX.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // While X is still pending, an unrelated release or recovery cannot dismiss the banner.
    act(() => {
      notifyAuthRefreshReleased({ userId: 910, sessionId: 'sess-429-y' }, attemptX.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Tab A clears X on 429 (without BroadcastChannel reaching Tab B), then later attempt Y succeeds and syncs to Tab B.
    act(() => {
      clearPendingAuthRefreshIfOwned(attemptX)
      useAuthStore.getState().syncAccessTokenFromStorage(tokenY, ctx, 'attempt-y-succeeded')
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()

    // Case B: Explicit attempt-matched release signal after clearing X dismisses the banner directly,
    // while mismatched release signals are ignored.
    const attemptX2 = beginPendingAuthRefresh({ userId: 910, sessionId: 'sess-429-y' })!
    act(() => {
      notifyAuthRefreshUncertain({ userId: 910, sessionId: 'sess-429-y' }, attemptX2.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    act(() => {
      clearPendingAuthRefreshIfOwned(attemptX2)
      notifyAuthRefreshReleased({ userId: 910, sessionId: 'sess-429-y' }, 'wrong-attempt-id')
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    act(() => {
      notifyAuthRefreshReleased({ userId: 910, sessionId: 'sess-429-y' }, attemptX2.attemptId)
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()
  })

  it('handles release arriving before late losing claim and step-by-step Y completion before Y pending-marker removal (R4-01)', () => {
    const identity = { userId: 911, sessionId: 'sess-r401' }
    const token0 = createToken(911, 'sess-r401', 't0')
    const tokenY = createToken(911, 'sess-r401', 'tY')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 911, email: 'r401@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token0,
      epoch,
      beginPendingAuthSessionCommit(token0),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    render(
      <MemoryRouter initialEntries={['/orders']}>
        <AuthRefreshUncertainBanner />
      </MemoryRouter>,
    )

    // Ordering 1: Release for attempt X arrives BEFORE late losing claim emits uncertain for X while storage is empty.
    act(() => {
      notifyAuthRefreshReleased(identity, 'attempt-early-released-x')
    })
    act(() => {
      notifyAuthRefreshUncertain(identity, 'attempt-early-released-x')
    })
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()

    // Ordering 2: Banner bound to X; Y occupies pending key when X releases; Y commits token + attemptId BEFORE Y deletes pending marker.
    const attemptX = beginPendingAuthRefresh(identity)!
    act(() => {
      notifyAuthRefreshUncertain(identity, attemptX.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Replace pending key with Y (simulating A clearing X on 429 and starting Y before B sees X release).
    let attemptY!: NonNullable<ReturnType<typeof beginPendingAuthRefresh>>
    act(() => {
      clearPendingAuthRefreshIfOwned(attemptX)
      attemptY = beginPendingAuthRefresh(identity)!
      notifyAuthRefreshReleased(identity, attemptX.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Step 2a: B syncs Y's completed attemptId while Y's pending marker is STILL present.
    act(() => {
      useAuthStore.getState().syncAccessTokenFromStorage(tokenY, ctx, attemptY.attemptId)
    })
    expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

    // Step 2b: Y's pending marker is later removed from localStorage (separate event/act, no store change).
    act(() => {
      localStorage.removeItem('monexus-auth-pending-refresh-v1')
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'monexus-auth-pending-refresh-v1',
        oldValue: JSON.stringify(attemptY),
        newValue: null,
      }))
    })
    // Banner MUST dismiss immediately without needing any unrelated re-render!
    expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()
  })

  it('recovers without BroadcastChannel when consecutive 429s overlap in storage events, while keeping banner if second attempt turns uncertain (R5-04)', () => {
    const originalBroadcastChannel = globalThis.BroadcastChannel
    Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined })
    const unsubscribe = subscribeToAuthSessionChanges()

    try {
      const identity = { userId: 912, sessionId: 'sess-r504' }
      const token0 = createToken(912, 'sess-r504', 't0')
      const epoch = useAuthStore.getState().beginIdentityTransition()
      useAuthStore.getState().login(
        { id: 912, email: 'r504@test.local', role: 'user', status: '正常', points: 0, merchant: null },
        token0,
        epoch,
        beginPendingAuthSessionCommit(token0),
      )

      render(
        <MemoryRouter initialEntries={['/orders']}>
          <AuthRefreshUncertainBanner />
        </MemoryRouter>,
      )

      // 1) Tab B is bound to X. Tab A clears X on 429 and immediately writes Y BEFORE Tab B processes X's storage event.
      const attemptX = beginPendingAuthRefresh(identity)!
      act(() => {
        notifyAuthRefreshUncertain(identity, attemptX.attemptId)
      })
      expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

      const attemptY = {
        ...attemptX,
        attemptId: 'attempt-r504-y',
        startedAt: Date.now() + 1,
      }
      localStorage.setItem(PENDING_AUTH_REFRESH_KEY, JSON.stringify(attemptY))
      // Deliver X's deletion storage event while Y already occupies the key.
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: PENDING_AUTH_REFRESH_KEY,
          oldValue: JSON.stringify(attemptX),
          newValue: null,
        }))
      })
      // While Y is still pending, banner MUST remain visible.
      expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()

      // Now Y ALSO hits 429 and clears storage (no token rotation / no BroadcastChannel).
      localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: PENDING_AUTH_REFRESH_KEY,
          oldValue: JSON.stringify(attemptY),
          newValue: null,
        }))
      })
      expect(screen.queryByTestId('auth-refresh-uncertain-banner')).not.toBeInTheDocument()

      // 2) Negative control: if Y transitions to `uncertain` instead of clearing, banner MUST stay visible.
      const attemptX2 = beginPendingAuthRefresh(identity)!
      act(() => {
        notifyAuthRefreshUncertain(identity, attemptX2.attemptId)
      })
      const attemptY2 = {
        ...attemptX2,
        attemptId: 'attempt-r504-y2',
        startedAt: Date.now() + 2,
      }
      localStorage.setItem(PENDING_AUTH_REFRESH_KEY, JSON.stringify(attemptY2))
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: PENDING_AUTH_REFRESH_KEY,
          oldValue: JSON.stringify(attemptX2),
          newValue: null,
        }))
      })
      act(() => {
        markAuthRefreshUncertain(attemptY2, { skipIndexedDb: true })
        window.dispatchEvent(new StorageEvent('storage', {
          key: PENDING_AUTH_REFRESH_KEY,
          oldValue: JSON.stringify(attemptY2),
          newValue: localStorage.getItem(PENDING_AUTH_REFRESH_KEY),
        }))
      })
      expect(screen.getByTestId('auth-refresh-uncertain-banner')).toBeInTheDocument()
    } finally {
      unsubscribe()
      Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: originalBroadcastChannel })
    }
  })
})
