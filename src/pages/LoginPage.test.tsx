import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beginPendingAuthRefresh } from '../auth/pendingAuthRefresh'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { PASSWORD_RULE_HINT } from '../lib/passwordPolicy'
import { useAuthStore } from '../stores/authStore'

const {
  getRegistrationStatus,
  getLoginVerification,
  loginWithPassword,
  startRegistration,
  getMeWithAccessToken,
  startMfaEnrollment,
  confirmMfaEnrollment,
  finalizePendingAuthSession,
} = vi.hoisted(() => ({
  getRegistrationStatus: vi.fn(),
  getLoginVerification: vi.fn(),
  loginWithPassword: vi.fn(),
  startRegistration: vi.fn(),
  getMeWithAccessToken: vi.fn(),
  startMfaEnrollment: vi.fn(),
  confirmMfaEnrollment: vi.fn(),
  finalizePendingAuthSession: vi.fn(),
}))

vi.mock('../api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/auth')>()
  return {
    ...actual,
    getRegistrationStatus,
    getLoginVerification,
    loginWithPassword,
    startRegistration,
    getMeWithAccessToken,
    startMfaEnrollment,
    confirmMfaEnrollment,
    finalizePendingAuthSession,
  }
})

import LoginPage from './LoginPage'

function createJwt(userId: number, sid: string, expOffsetSec = 3600) {
  const payload = btoa(
    JSON.stringify({ userId, sid, role: 'user', exp: Math.floor(Date.now() / 1000) + expOffsetSec }),
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `h.${payload}.s`
}

function LocationProbe() {
  const loc = useLocation()
  return (
    <pre data-testid="location-probe">
      {JSON.stringify({ pathname: loc.pathname, search: loc.search, state: loc.state })}
    </pre>
  )
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    getRegistrationStatus.mockResolvedValue({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
  })

  it('renders visible labels, neutral login password field, and forgot-password link beside password label', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))

    expect(screen.getByRole('main')).toBeInTheDocument()
    const emailInput = screen.getByLabelText('邮箱地址')
    const passwordInput = screen.getByLabelText('密码')
    expect(emailInput).toHaveAttribute('autocomplete', 'username')
    expect(passwordInput).toHaveAttribute('placeholder', '密码')
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password')
    expect(passwordInput).toBeRequired()
    expect(passwordInput).not.toHaveAttribute('minlength')
    expect(passwordInput).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByText(/至少 6 位/)).toBeNull()
    expect(screen.queryByText(PASSWORD_RULE_HINT)).toBeNull()
    expect(screen.getByRole('link', { name: '忘记密码？' })).toHaveAttribute('href', '/forgot-password')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('supports segmented login/register tabs with keyboard navigation and two-phase registration start', async () => {
    startRegistration.mockResolvedValueOnce({
      message: '如果该邮箱可用，我们已发送注册确认邮件，请查收并按邮件指引完成注册。',
    })

    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: '/orders' } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))

    const loginTab = screen.getByRole('tab', { name: '登录' })
    const registerTab = screen.getByRole('tab', { name: '注册' })
    expect(loginTab).toHaveAttribute('aria-selected', 'true')
    expect(registerTab).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(loginTab, { key: 'ArrowRight' })
    expect(await screen.findByRole('heading', { name: '创建账号' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '注册' })).toHaveAttribute('aria-selected', 'true')
    // Phase 1 has no password field — password is set on /register/complete after email proof.
    expect(screen.queryByLabelText('密码')).toBeNull()

    // Expand optional invite code input and submit Phase 1.
    fireEvent.click(screen.getByRole('button', { name: /我有邀请码/ }))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'phase1@test.local' } })
    fireEvent.change(screen.getByLabelText(/邀请码/), { target: { value: 'abcd2345' } })
    fireEvent.click(screen.getByRole('button', { name: '发送注册确认邮件' }))

    expect(await screen.findByTestId('register-start-submitted')).toBeInTheDocument()
    expect(startRegistration).toHaveBeenCalledWith({
      email: 'phase1@test.local',
      inviteCode: 'ABCD2345',
    })
    // Cross-tab returnTo notice appears when a protected return target existed.
    expect(screen.getByText(/新标签页或其他设备打开确认链接/)).toBeInTheDocument()
  })

  it('shows inline field validation errors with aria-invalid and focuses the first invalid input', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))

    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)
    const emailInput = screen.getByLabelText('邮箱地址')
    const passwordInput = screen.getByLabelText('密码')

    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(emailInput).toHaveAttribute('aria-describedby', 'auth-email-error')
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true')
    expect(passwordInput).toHaveAttribute('aria-describedby', 'auth-password-error')
    expect(document.activeElement).toBe(emailInput)
  })

  it('auto-redirects already-authenticated visitors away from /login unless reauth or blocking pending refresh is active (#8)', async () => {
    const token = createJwt(77, 'sid-logged-in')
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 77, email: 'authed@test.local', role: 'user', status: '正常', points: 10, merchant: null },
      token,
      epoch,
      beginPendingAuthSessionCommit(token),
    )

    // 1. Default visit redirects to safe returnTo.
    const { unmount } = render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { returnTo: '/orders?tab=active', returnToUserId: 77 } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/orders" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('location-probe')).toHaveTextContent('/orders')
    expect(screen.getByTestId('location-probe')).toHaveTextContent('?tab=active')
    unmount()

    // 2. Explicit reauth: true stays on /login.
    const r2 = render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { reauth: true } }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalled())
    expect(screen.getByRole('heading', { name: '登录' })).toBeInTheDocument()
    expect(screen.queryByTestId('location-probe')).toBeNull()
    r2.unmount()

    // 3. Blocking pending refresh guard stays on /login.
    beginPendingAuthRefresh({ userId: 77, sessionId: 'sid-logged-in' })
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalled())
    expect(screen.getByRole('heading', { name: '登录' })).toBeInTheDocument()
    expect(screen.queryByTestId('location-probe')).toBeNull()
  })

  it('does not open registration form for ?invite= when registration is closed, and hides reward banner (#9)', async () => {
    getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: false,
      registrationAvailable: false,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })

    render(
      <MemoryRouter initialEntries={['/login?invite=ABCD2345']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('当前暂停接受新用户注册')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '登录' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '注册' })).toBeNull()
    expect(screen.queryByLabelText(/邀请码/)).toBeNull()
    expect(screen.queryByText(/注册积分奖励/)).toBeNull()
  })

  it('switches to /register with pre-filled invite code when registration is open (#9, #10)', async () => {
    render(
      <MemoryRouter initialEntries={['/login?invite=abcd2345']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: '创建账号' })).toBeInTheDocument()
    expect(screen.getByLabelText(/邀请码/)).toHaveValue('ABCD2345')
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
    const accessToken = createJwt(7, 'sid-1')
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
    const accessToken = createJwt(8, 'sid-2')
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
    const tokenB = createJwt(9, 'sid-b')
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

    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    const tokenA = createJwt(7, 'sid-a')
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

  it('stays on /login and renders an inline error alert when authStore persistence fails during login', async () => {
    const accessToken = createJwt(11, 'sid-quota')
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

      expect(await screen.findByRole('alert')).toHaveTextContent('登录状态保存失败')
      expect(screen.queryByTestId('home-landed')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('displays an inline error alert inside RecoveryCodeConfirmation when MFA finalization fails and allows retry (P2-02)', async () => {
    const enrolledToken = createJwt(19, 'sid-mfa-rec')
    loginWithPassword.mockResolvedValueOnce({
      status: 'mfa_enrollment_required',
      challengeId: 'chal-rec-1',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })
    startMfaEnrollment.mockResolvedValueOnce({
      provisioningUri: 'otpauth://totp/MoNexus:admin@test.local?secret=JBSWY3DPEHPK3PXP&issuer=MoNexus',
      manualKey: 'JBSWY3DPEHPK3PXP',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })
    confirmMfaEnrollment.mockImplementationOnce(async (_payload, _epoch, onConfirmed) => {
      onConfirmed(
        { user: { id: 19, email: 'admin@test.local', role: 'admin', status: '正常', points: 0, merchant: null }, accessToken: enrolledToken, recoveryCodes: ['REC-AAAA-1111'] },
        beginPendingAuthSessionCommit(enrolledToken),
      )
    })
    finalizePendingAuthSession
      .mockImplementationOnce(async (token, _epoch, proof, cb) => {
        await cb(token, proof)
      })
      .mockImplementationOnce(async (token, _epoch, proof, cb) => {
        await cb(token, proof)
      })
    getMeWithAccessToken
      .mockRejectedValueOnce({ response: { data: { error: { message: '同步个人资料失败' } } } })
      .mockResolvedValueOnce({ id: 19, email: 'admin@test.local', role: 'admin', status: '正常', points: 0, merchant: null })

    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(getRegistrationStatus).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'admin@test.local' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'admin-pass' } })
    fireEvent.submit(screen.getByLabelText('密码').closest('form')!)

    expect(await screen.findByTestId('mfa-enrollment')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('mfa-factor-code'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('mfa-enrollment-confirm'))

    expect(await screen.findByTestId('mfa-recovery-confirmation')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('mfa-recovery-acknowledgement'))
    fireEvent.click(screen.getByTestId('mfa-recovery-continue'))

    // Failure surfaces inline inside RecoveryCodeConfirmation instead of disappearing silently.
    expect(await screen.findByRole('alert')).toHaveTextContent('同步个人资料失败')

    // Retrying succeeds and navigates home.
    fireEvent.click(screen.getByTestId('mfa-recovery-continue'))
    expect(await screen.findByTestId('home-landed')).toBeInTheDocument()
  })
})
