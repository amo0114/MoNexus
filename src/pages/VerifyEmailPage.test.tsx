import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import VerifyEmailPage from './VerifyEmailPage'
import { useAuthStore } from '../stores/authStore'

const mocks = vi.hoisted(() => ({
  verifyEmail: vi.fn(),
  getMe: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  verifyEmail: (...args: unknown[]) => mocks.verifyEmail(...args),
  getMe: (...args: unknown[]) => mocks.getMe(...args),
}))

function createToken(userId: number, sid: string) {
  const payload = btoa(JSON.stringify({ userId, sid, exp: Math.floor(Date.now() / 1000) + 300 }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `h.${payload}.s`
}

function loginUser() {
  useAuthStore.setState({
    user: {
      id: 1,
      email: 'u@test.local',
      nickname: 'User',
      role: 'user',
      status: 'active',
      points: 0,
      merchant: null,
      emailVerified: false,
    },
    accessToken: createToken(1, 'sid-verify'),
    sessionId: 'sid-verify',
    isLoggedIn: true,
    authEpoch: 1,
  })
}

describe('VerifyEmailPage transient vs invalid token handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loginUser()
    window.history.replaceState({}, '', '/verify-email#token=one-time-tok')
  })

  afterEach(() => {
    cleanup()
    window.history.replaceState({}, '', '/')
  })

  it('shows service_error on 503 instead of invalid-link and recovers via getMe without re-sending the one-time token', async () => {
    mocks.verifyEmail.mockRejectedValueOnce({ response: { status: 503 } })
    mocks.getMe.mockResolvedValueOnce({
      id: 1,
      email: 'u@test.local',
      nickname: 'User',
      role: 'user',
      status: 'active',
      points: 0,
      merchant: null,
      emailVerified: true,
    })

    render(
      <MemoryRouter initialEntries={['/verify-email']}>
        <VerifyEmailPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('verify-email-service-error')).toBeInTheDocument()
    expect(screen.queryByText(/链接无效或已过期/)).toBeNull()
    expect(window.location.hash).toBe('')

    fireEvent.click(screen.getByTestId('verify-email-recheck'))
    expect(await screen.findByText('邮箱已验证')).toBeInTheDocument()
    expect(mocks.verifyEmail).toHaveBeenCalledTimes(1)
    expect(mocks.getMe).toHaveBeenCalledTimes(1)
  })

  it('keeps showing invalid-link error on genuine 400 rejection', async () => {
    mocks.verifyEmail.mockRejectedValueOnce({ response: { status: 400, data: { error: { code: 'INVALID_TOKEN' } } } })

    render(
      <MemoryRouter initialEntries={['/verify-email']}>
        <VerifyEmailPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByText(/链接无效或已过期/)).toBeInTheDocument())
    expect(screen.queryByTestId('verify-email-service-error')).toBeNull()
  })

  it('drops the raw Axios error/config after 503 even under StrictMode so the one-time token is not retained', async () => {
    const rawError = Object.assign(new Error('Service Unavailable'), {
      response: { status: 503 },
      config: { data: JSON.stringify({ token: 'one-time-tok' }) },
    })
    mocks.verifyEmail.mockRejectedValueOnce(rawError)

    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/verify-email']}>
          <VerifyEmailPage />
        </MemoryRouter>
      </StrictMode>,
    )

    expect(await screen.findByTestId('verify-email-service-error')).toBeInTheDocument()
    expect(mocks.verifyEmail).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain('one-time-tok')
  })

  it('retires legacy ?token= query links: scrubs the URL without verifying and renders inside <main>', async () => {
    window.history.replaceState({}, '', '/verify-email?token=legacy-query-tok')

    render(
      <MemoryRouter initialEntries={['/verify-email']}>
        <VerifyEmailPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText(/链接无效或已过期/)).toBeInTheDocument()
    expect(mocks.verifyEmail).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
    expect(screen.getByRole('main')).toBeInTheDocument()
  })

  it('discards the fragment token for anonymous visitors and navigates to /login with returnTo=/profile?tab=settings', async () => {
    useAuthStore.setState({
      user: null,
      accessToken: null,
      sessionId: null,
      isLoggedIn: false,
      authEpoch: 2,
    })
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/verify-email#token=anon-secret-tok')

    function LoginStateProbe() {
      const loc = useLocation()
      return <pre data-testid="login-state">{JSON.stringify(loc.state)}</pre>
    }

    render(
      <MemoryRouter initialEntries={['/verify-email']}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/login" element={<LoginStateProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('请先登录')).toBeInTheDocument()
    expect(mocks.verifyEmail).not.toHaveBeenCalled()
    expect(window.location.hash).toBe('')
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('anon-secret-tok')
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('anon-secret-tok')

    fireEvent.click(screen.getByRole('button', { name: '前往登录' }))
    expect(JSON.parse(screen.getByTestId('login-state').textContent!)).toEqual({
      returnTo: '/profile?tab=settings',
    })
  })
})
