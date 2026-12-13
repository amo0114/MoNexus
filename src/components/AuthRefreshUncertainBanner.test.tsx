import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import AuthRefreshUncertainBanner from './AuthRefreshUncertainBanner'
import {
  beginPendingAuthRefresh,
  clearPendingAuthRefreshIfOwned,
  notifyAuthRefreshRecovered,
  notifyAuthRefreshUncertain,
} from '../auth/pendingAuthRefresh'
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
    })
  })
})
