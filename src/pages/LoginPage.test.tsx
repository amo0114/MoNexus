import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { PASSWORD_MIN_LENGTH, PASSWORD_RULE_HINT } from '../lib/passwordPolicy'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { useAuthStore } from '../stores/authStore'

const { getRegistrationStatus, loginWithPassword, getMeWithAccessToken } = vi.hoisted(() => ({
  getRegistrationStatus: vi.fn(),
  loginWithPassword: vi.fn(),
  getMeWithAccessToken: vi.fn(),
}))

vi.mock('../api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/auth')>()
  return {
    ...actual,
    getRegistrationStatus,
    loginWithPassword,
    getMeWithAccessToken,
  }
})

import LoginPage from './LoginPage'

describe('LoginPage password input', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    getRegistrationStatus.mockResolvedValue({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
  })

  it('uses a neutral password label without exposing length policy on login', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))

    const input = screen.getByLabelText('密码')
    expect(input).toHaveAttribute('placeholder', '密码')
    expect(input).toHaveAttribute('autocomplete', 'current-password')
    expect(input).toBeRequired()
    expect(input).not.toHaveAttribute('minlength')
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByText(/至少 6 位/)).toBeNull()
    expect(screen.queryByText(PASSWORD_RULE_HINT)).toBeNull()
  })

  it('enforces minimum length and associates the rule hint on registration', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '没有账号？立即注册' }))

    const input = screen.getByLabelText('密码')
    expect(input).toHaveAttribute('placeholder', '密码')
    expect(input).toHaveAttribute('autocomplete', 'new-password')
    expect(input).toHaveAttribute('minlength', String(PASSWORD_MIN_LENGTH))
    expect(input).toHaveAttribute('aria-describedby', 'register-password-hint')
    expect(screen.getByText(PASSWORD_RULE_HINT)).toHaveAttribute('id', 'register-password-hint')
  })

  it('sends a banned login to the appeal page with the token in router state only', async () => {
    loginWithPassword.mockRejectedValue({
      response: { data: { error: { code: 'ACCOUNT_BANNED', message: '账号已被封禁', details: { appealToken: 'tok', appealTokenExpiresAt: '2026-12-01T00:30:00.000Z' } } } },
    })
    function AppealProbe() {
      const state = useLocation().state as { token: string }
      return <p>appeal:{state.token}</p>
    }
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/ban-appeal" element={<AppealProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'banned@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)
    expect(await screen.findByText('appeal:tok')).toBeInTheDocument()
    expect(window.localStorage.getItem('tok')).toBeNull()
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('tok')
  })

  it('navigates back to a valid protected route from location.state.returnTo after login', async () => {
    const tokenPayload = btoa(JSON.stringify({ userId: 7, sid: 'sid-1', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const accessToken = `h.${tokenPayload}.s`
    loginWithPassword.mockImplementation(async (_creds, _epoch, onAuthenticated) => {
      await onAuthenticated(accessToken, beginPendingAuthSessionCommit(accessToken))
      return { accessToken }
    })
    getMeWithAccessToken.mockResolvedValue({
      id: 7,
      email: 'buyer@test.local',
      role: 'user',
      status: 'active',
      points: 100,
      merchant: null,
    })

    function OrdersProbe() {
      const loc = useLocation()
      return <p data-testid="landed">{`${loc.pathname}${loc.search}`}</p>
    }

    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: '/orders?tab=active' } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/orders" element={<OrdersProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'buyer@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

    expect(await screen.findByTestId('landed')).toHaveTextContent('/orders?tab=active')
  })

  it('falls back to / when location.state.returnTo is untrusted or off-site', async () => {
    const tokenPayload = btoa(JSON.stringify({ userId: 8, sid: 'sid-2', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const accessToken = `h.${tokenPayload}.s`
    loginWithPassword.mockImplementation(async (_creds, _epoch, onAuthenticated) => {
      await onAuthenticated(accessToken, beginPendingAuthSessionCommit(accessToken))
      return { accessToken }
    })
    getMeWithAccessToken.mockResolvedValue({
      id: 8,
      email: 'buyer2@test.local',
      role: 'user',
      status: 'active',
      points: 100,
      merchant: null,
    })

    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: 'https://evil.example/orders' } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'buyer2@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

    expect(await screen.findByTestId('home-landed')).toHaveTextContent('storefront')
  })

  it('drops protected returnTo when a different account logs in than returnToUserId, and honors it for the same user', async () => {
    const tokenPayloadB = btoa(JSON.stringify({ userId: 9, sid: 'sid-b', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const tokenB = `h.${tokenPayloadB}.s`
    loginWithPassword.mockImplementationOnce(async (_creds, _epoch, onAuthenticated) => {
      await onAuthenticated(tokenB, beginPendingAuthSessionCommit(tokenB))
      return { accessToken: tokenB }
    })
    getMeWithAccessToken.mockResolvedValueOnce({
      id: 9,
      email: 'account-b@test.local',
      role: 'user',
      status: 'active',
      points: 0,
      merchant: null,
    })

    const { unmount } = render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: '/support/TK-OWNER-A', returnToUserId: 7 } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
          <Route path="/support/:ticketNo" element={<p data-testid="ticket-landed">ticket-a</p>} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'account-b@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

    expect(await screen.findByTestId('home-landed')).toHaveTextContent('storefront')
    unmount()

    // Same user (id=7) returns to the protected order page.
    localStorage.clear()
    const tokenPayloadA = btoa(JSON.stringify({ userId: 7, sid: 'sid-a', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const tokenA = `h.${tokenPayloadA}.s`
    loginWithPassword.mockImplementationOnce(async (_creds, _epoch, onAuthenticated) => {
      await onAuthenticated(tokenA, beginPendingAuthSessionCommit(tokenA))
      return { accessToken: tokenA }
    })
    getMeWithAccessToken.mockResolvedValueOnce({
      id: 7,
      email: 'account-a@test.local',
      role: 'user',
      status: 'active',
      points: 0,
      merchant: null,
    })

    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: '/support/TK-OWNER-A', returnToUserId: 7 } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
          <Route path="/support/:ticketNo" element={<p data-testid="ticket-landed">ticket-a</p>} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(2))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'account-a@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

    expect(await screen.findByTestId('ticket-landed')).toHaveTextContent('ticket-a')
  })

  it('stays on /login and shows an error toast when authStore persistence fails during login', async () => {
    const tokenPayload = btoa(JSON.stringify({ userId: 11, sid: 'sid-quota', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const accessToken = `h.${tokenPayload}.s`
    loginWithPassword.mockImplementationOnce(async (_creds, _epoch, onAuthenticated) => {
      await onAuthenticated(accessToken, beginPendingAuthSessionCommit(accessToken))
      return { accessToken }
    })
    getMeWithAccessToken.mockResolvedValueOnce({
      id: 11,
      email: 'quota@test.local',
      role: 'user',
      status: 'active',
      points: 0,
      merchant: null,
    })

    const realSetItem = Storage.prototype.setItem
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, val: string) {
      if (key === 'monexus-auth') throw new Error('QuotaExceededError')
      return realSetItem.call(this, key, val)
    })

    try {
      render(
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
          </Routes>
        </MemoryRouter>,
      )

      await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
      fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'quota@test.local' } })
      fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'pass123' } })
      fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

      await waitFor(() => expect(getMeWithAccessToken).toHaveBeenCalledTimes(1))
      expect(screen.queryByTestId('home-landed')).not.toBeInTheDocument()
      const { useAppStore } = await import('../stores/appStore')
      expect(useAppStore.getState().toasts.some((t) => t.type === 'error' && t.message.includes('登录状态保存失败'))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})
