import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE,
  AuthCorrelationIdUnavailableError,
} from '../auth/correlationId'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { AuthSessionChangedError } from '../auth/sessionContext'
import { subscribeToAuthSessionChanges } from '../auth/sessionStorageSync'
import { useAuthStore } from '../stores/authStore'

const mocks = vi.hoisted(() => ({
  inspectRegistration: vi.fn(),
  getRegistrationStatus: vi.fn(),
  completeRegistration: vi.fn(),
  getMeWithAccessToken: vi.fn(),
  logoutCurrentSession: vi.fn(),
}))

vi.mock('../api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/auth')>()
  return {
    ...actual,
    inspectRegistration: (...args: unknown[]) => mocks.inspectRegistration(...args),
    getRegistrationStatus: (...args: unknown[]) => mocks.getRegistrationStatus(...args),
    completeRegistration: (...args: unknown[]) => mocks.completeRegistration(...args),
    getMeWithAccessToken: (...args: unknown[]) => mocks.getMeWithAccessToken(...args),
    logoutCurrentSession: (...args: unknown[]) => mocks.logoutCurrentSession(...args),
  }
})

import RegisterCompletePage from './RegisterCompletePage'

function createJwt(userId: number, sid: string) {
  const payload = btoa(
    JSON.stringify({ userId, sid, role: 'user', exp: Math.floor(Date.now() / 1000) + 3600 }),
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `h.${payload}.s`
}

describe('RegisterCompletePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    window.history.replaceState({}, '', '/register/complete#token=valid-proof-token')
    mocks.inspectRegistration.mockResolvedValue({
      maskedEmail: 'ne***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus.mockResolvedValue({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
  })

  afterEach(() => {
    cleanup()
    window.history.replaceState({}, '', '/')
  })

  it('extracts #token=, scrubs URL immediately, works under StrictMode, enforces confirm password, and completes signup', async () => {
    const issuedToken = createJwt(51, 'sid-new-user')
    mocks.completeRegistration.mockImplementationOnce(async (_payload, _epoch, onAuthenticated) => {
      await onAuthenticated(issuedToken, beginPendingAuthSessionCommit(issuedToken))
      return { accessToken: issuedToken }
    })
    mocks.getMeWithAccessToken.mockResolvedValueOnce({
      id: 51,
      email: 'newuser@test.local',
      nickname: '墨客',
      role: 'user',
      status: '正常',
      points: 0,
      merchant: null,
      emailVerified: true,
    })

    const { container } = render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register/complete']}>
          <Routes>
            <Route path="/register/complete" element={<RegisterCompletePage />} />
            <Route path="/" element={<p data-testid="home-landed">storefront</p>} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    expect(mocks.inspectRegistration).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('')
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(screen.getByText(/ne\*\*\*@test\.local/)).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    // Mismatched confirm password blocks submission with inline error and never calls API.
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    expect(screen.getByRole('meter', { name: '密码强度' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Different#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByText('两次输入的密码不一致')).toBeInTheDocument()
    expect(screen.getByLabelText('确认密码')).toHaveAttribute('aria-invalid', 'true')
    expect(mocks.completeRegistration).not.toHaveBeenCalled()

    // Matching confirm password submits without sending confirmPassword in payload.
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText(/昵称/), { target: { value: '墨客' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByTestId('home-landed')).toBeInTheDocument()
    expect(mocks.completeRegistration).toHaveBeenCalledWith(
      { token: 'valid-proof-token', password: 'Strong#Pass-2026!', nickname: '墨客' },
      expect.any(Number),
      expect.any(Function),
      expect.objectContaining({ assertBeforeSubmit: expect.any(Function) }),
    )
    expect(mocks.completeRegistration.mock.calls[0]?.[0]).not.toHaveProperty('confirmPassword')
  })

  it('supports explicitly clearing a pre-filled invite code with null', async () => {
    mocks.inspectRegistration.mockResolvedValueOnce({
      maskedEmail: 'in***@test.local',
      hasInviteCode: true,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.completeRegistration.mockResolvedValueOnce({ accessToken: createJwt(52, 'sid-52') })

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-prefilled-invite')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除邀请码' }))
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    await waitFor(() => expect(mocks.completeRegistration).toHaveBeenCalledTimes(1))
    expect(mocks.completeRegistration.mock.calls[0]?.[0]).toMatchObject({
      token: 'valid-proof-token',
      inviteCode: null,
    })
  })

  it('handles LEGAL_AGREEMENT_STALE by refreshing requirement, unchecking consent, and preserving token for retry', async () => {
    mocks.getRegistrationStatus
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '1.0', title: '服务协议', contentHash: 'h1' }],
        },
      })
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '1.1', title: '服务协议', contentHash: 'h2' }],
        },
      })

    mocks.completeRegistration
      .mockRejectedValueOnce({
        response: { status: 409, data: { error: { code: 'LEGAL_AGREEMENT_STALE', message: '协议版本已更新' } } },
      })
      .mockResolvedValueOnce({ accessToken: createJwt(53, 'sid-53') })

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-agreement')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })

    // Submitting without checking consent fails inline before API call.
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByText('请先阅读并同意相关协议')).toBeInTheDocument()
    expect(mocks.completeRegistration).not.toHaveBeenCalled()

    const checkbox = screen.getByLabelText('我已阅读并同意相关协议') as HTMLInputElement
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByText('协议版本已更新，请重新阅读并勾选同意')).toBeInTheDocument()
    expect(checkbox.checked).toBe(false)

    // Re-check and submit with updated version 1.1 using the preserved token.
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    await waitFor(() => expect(mocks.completeRegistration).toHaveBeenCalledTimes(2))
    expect(mocks.completeRegistration.mock.calls[1]?.[0]).toMatchObject({
      token: 'valid-proof-token',
      agreements: { terms: '1.1' },
    })
  })

  it('requires explicit confirmation when another user is logged in and resets confirmation if identity changes', async () => {
    const tokenA = createJwt(101, 'sid-a')
    const epochA = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 101, email: 'user-a@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      tokenA,
      epochA,
      beginPendingAuthSessionCommit(tokenA),
    )

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-existing-session-warning')).toBeInTheDocument()
    expect(screen.getByText(/us\*\*\*@test\.local/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByText(/请先确认切换当前浏览器的登录身份/)).toBeInTheDocument()
    expect(mocks.completeRegistration).not.toHaveBeenCalled()

    const switchCheckbox = screen.getByTestId('register-confirm-switch') as HTMLInputElement
    fireEvent.click(switchCheckbox)
    expect(switchCheckbox.checked).toBe(true)

    // Another tab switches browser identity to user B -> confirmation MUST reset.
    const tokenB = createJwt(102, 'sid-b')
    act(() => {
      const epochB = useAuthStore.getState().beginIdentityTransition()
      useAuthStore.getState().login(
        { id: 102, email: 'user-b@test.local', role: 'user', status: '正常', points: 0, merchant: null },
        tokenB,
        epochB,
        beginPendingAuthSessionCommit(tokenB),
      )
    })
    await waitFor(() => expect(switchCheckbox.checked).toBe(false))
  })

  it('shows created_relogin recovery screen if /me fails after account creation (201)', async () => {
    const issuedToken = createJwt(55, 'sid-55')
    mocks.completeRegistration.mockImplementationOnce(async (_payload, _epoch, onAuthenticated) => {
      await onAuthenticated(issuedToken, beginPendingAuthSessionCommit(issuedToken))
      return { accessToken: issuedToken }
    })
    mocks.getMeWithAccessToken.mockRejectedValueOnce(new Error('network blip'))

    function LoginProbe() {
      const loc = useLocation()
      return <pre data-testid="login-state">{JSON.stringify(loc.state)}</pre>
    }

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <Routes>
          <Route path="/register/complete" element={<RegisterCompletePage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByTestId('register-created-relogin')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '前往登录' }))
    expect(JSON.parse(screen.getByTestId('login-state').textContent!)).toEqual({ reauth: true })
  })

  it('shows invalid terminal state when no #token= fragment is present', async () => {
    window.history.replaceState({}, '', '/register/complete?token=query-ignored')
    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-complete-invalid')).toBeInTheDocument()
    expect(mocks.inspectRegistration).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
  })

  it('preserves token and offers in-place retry when preflight hits a transient 503 error (P2-01)', async () => {
    mocks.inspectRegistration.mockResolvedValue({
      maskedEmail: 're***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus
      .mockRejectedValueOnce({ response: { status: 503, data: { error: { message: '服务暂不可用' } } } })
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: null,
      })

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-complete-service-error')).toBeInTheDocument()
    expect(screen.queryByTestId('register-complete-invalid')).toBeNull()

    fireEvent.click(screen.getByTestId('register-complete-retry'))
    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    expect(screen.getByText(/re\*\*\*@test\.local/)).toBeInTheDocument()
  })

  it('keeps cross-tab switch confirmation active when another tab logs in or switches identity via StorageEvent (P1-01)', async () => {
    const unsubscribe = subscribeToAuthSessionChanges()
    try {
      // 1. Start logged in as User A and confirm switch.
      const tokenA = createJwt(201, 'sid-tab-a')
      const epochA = useAuthStore.getState().beginIdentityTransition()
      useAuthStore.getState().login(
        { id: 201, email: 'tab-a@test.local', role: 'user', status: '正常', points: 0, merchant: null },
        tokenA,
        epochA,
        beginPendingAuthSessionCommit(tokenA),
      )

      render(
        <MemoryRouter initialEntries={['/register/complete']}>
          <RegisterCompletePage />
        </MemoryRouter>,
      )

      expect(await screen.findByTestId('register-existing-session-warning')).toBeInTheDocument()
      const checkbox = screen.getByTestId('register-confirm-switch') as HTMLInputElement
      fireEvent.click(checkbox)
      expect(checkbox.checked).toBe(true)

      // 2. Another tab logs in as User B, writes monexus-auth, and fires StorageEvent.
      // sessionStorageSync invalidates this tab's local Zustand store to null,
      // yet RegisterCompletePage MUST retain the warning banner for User B and clear confirmation.
      const tokenB = createJwt(202, 'sid-tab-b')
      const nextPersisted = JSON.stringify({
        state: {
          user: { id: 202, email: 'tab-b@test.local', role: 'user', status: '正常', points: 0, merchant: null },
          accessToken: tokenB,
          isLoggedIn: true,
        },
        version: 0,
      })
      const prevPersisted = localStorage.getItem('monexus-auth')
      localStorage.setItem('monexus-auth', nextPersisted)
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: 'monexus-auth',
          oldValue: prevPersisted,
          newValue: nextPersisted,
        }))
      })

      // Local Zustand store was invalidated to null by sessionStorageSync...
      expect(useAuthStore.getState().isLoggedIn).toBe(false)
      // ...yet the warning banner stays visible for external User B and checkbox is reset!
      expect(await screen.findByTestId('register-existing-session-warning')).toHaveTextContent('ta***@test.local')
      expect((screen.getByTestId('register-confirm-switch') as HTMLInputElement).checked).toBe(false)

      // 3. Even if another tab logs in right before assertBeforeSubmit inside the lock, submit aborts.
      fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
      fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
      fireEvent.click(screen.getByTestId('register-confirm-switch'))

      mocks.completeRegistration.mockImplementationOnce(async (_payload, _epoch, _onAuth, options?: { assertBeforeSubmit?: () => void }) => {
        const tokenC = createJwt(203, 'sid-tab-c')
        localStorage.setItem('monexus-auth', JSON.stringify({
          state: {
            user: { id: 203, email: 'tab-c@test.local', role: 'user', status: '正常', points: 0, merchant: null },
            accessToken: tokenC,
            isLoggedIn: true,
          },
          version: 0,
        }))
        options?.assertBeforeSubmit?.()
        return { accessToken: 'should-never-reach' }
      })

      fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
      expect(await screen.findByText('当前浏览器登录身份已变化，请重新确认后再提交')).toBeInTheDocument()
      expect((screen.getByTestId('register-confirm-switch') as HTMLInputElement).checked).toBe(false)
      expect(AuthSessionChangedError).toBeDefined()
    } finally {
      unsubscribe()
    }
  })

  it('blocks submission when browser auth storage is corrupted/uncertain (P1-01)', async () => {
    localStorage.setItem('monexus-auth', '{not-valid-json')
    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('register-uncertain-session-warning')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成注册' })).toBeDisabled()
  })

  it('clears all in-memory credential refs across StrictMode retry and terminal states (P1-R2-01)', async () => {
    const tokenCanary = 'secret-proof-canary-r2-01'

    function collectFiberHookValues(container: HTMLElement): unknown[] {
      const rootEl = container.firstElementChild as unknown as Record<string, unknown> | null
      if (!rootEl) return []
      const fiberKey = Object.keys(rootEl).find((key) => key.startsWith('__reactFiber$'))
      if (!fiberKey) return []
      type FiberNode = {
        type?: unknown
        return?: FiberNode | null
        memoizedState?: { memoizedState?: unknown; next?: unknown } | null
      }
      let cursor = rootEl[fiberKey] as FiberNode | null
      while (cursor && cursor.type !== RegisterCompletePage) {
        cursor = cursor.return ?? null
      }
      expect(cursor?.type).toBe(RegisterCompletePage)

      const values: unknown[] = []
      let hook = cursor?.memoizedState ?? null
      while (hook) {
        values.push(hook.memoizedState)
        hook = (hook.next as typeof hook) ?? null
      }
      return values
    }

    function containsStringDeep(value: unknown, needle: string, seen = new Set<unknown>(), depth = 0): boolean {
      if (depth > 4 || value == null) return false
      if (typeof value === 'string') return value.includes(needle)
      if (typeof value !== 'object') return false
      if (value instanceof Node || value === window) return false
      if (seen.has(value)) return false
      seen.add(value)
      for (const entry of Object.values(value as Record<string, unknown>)) {
        if (containsStringDeep(entry, needle, seen, depth + 1)) return true
      }
      return false
    }

    // Scenario A: StrictMode singleflight -> transient 503 -> in-place retry -> 201 + /me fail -> created_relogin.
    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.getRegistrationStatus
      .mockRejectedValueOnce({ response: { status: 503, data: { error: { message: '服务暂不可用' } } } })
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: null,
      })

    const issuedToken = createJwt(58, 'sid-58')
    mocks.completeRegistration.mockImplementationOnce(async (_payload, _epoch, onAuthenticated) => {
      await onAuthenticated(issuedToken, beginPendingAuthSessionCommit(issuedToken))
      return { accessToken: issuedToken }
    })
    mocks.getMeWithAccessToken.mockRejectedValueOnce(new Error('profile fetch failed'))

    const renderedA = render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register/complete']}>
          <RegisterCompletePage />
        </MemoryRouter>
      </StrictMode>,
    )

    expect(await screen.findByTestId('register-complete-service-error')).toBeInTheDocument()
    expect(mocks.inspectRegistration).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('')

    fireEvent.click(screen.getByTestId('register-complete-retry'))
    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    expect(mocks.inspectRegistration).toHaveBeenCalledTimes(2)

    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByTestId('register-created-relogin')).toBeInTheDocument()
    const hooksA = collectFiberHookValues(renderedA.container)
    expect(hooksA.some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    // Also confirm no settled preflight `{ attempt, promise }` ref remains alive.
    expect(
      hooksA.some(
        (v) =>
          Boolean(v)
          && typeof v === 'object'
          && 'current' in (v as Record<string, unknown>)
          && (v as { current: unknown }).current != null
          && typeof (v as { current: unknown }).current === 'object'
          && 'promise' in ((v as { current: Record<string, unknown> }).current),
      ),
    ).toBe(false)
    renderedA.unmount()

    // Scenario B: Preflight succeeds -> submit returns invalid/expired 400 -> invalid terminal state clears refs.
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.inspectRegistration.mockResolvedValueOnce({
      maskedEmail: 'ex***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
    mocks.completeRegistration.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '注册链接无效或已过期' } } },
    })

    const renderedB = render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByTestId('register-complete-invalid')).toBeInTheDocument()
    expect(collectFiberHookValues(renderedB.container).some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    renderedB.unmount()

    // Scenario C: Preflight succeeds -> submit returns REGISTRATION_DISABLED -> disabled terminal state clears refs.
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.inspectRegistration.mockResolvedValueOnce({
      maskedEmail: 'ds***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
    mocks.completeRegistration.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'REGISTRATION_DISABLED', message: '当前暂不开放注册' } } },
    })

    const renderedC = render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByTestId('register-complete-disabled')).toBeInTheDocument()
    expect(collectFiberHookValues(renderedC.container).some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    renderedC.unmount()

    // Scenario D: Preflight itself returns permanent 400 under StrictMode -> invalid clears refs immediately.
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.inspectRegistration.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '注册链接无效或已过期' } } },
    })
    mocks.getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })

    const renderedD = render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register/complete']}>
          <RegisterCompletePage />
        </MemoryRouter>
      </StrictMode>,
    )
    expect(await screen.findByTestId('register-complete-invalid')).toBeInTheDocument()
    expect(mocks.inspectRegistration).toHaveBeenCalledTimes(1)
    expect(collectFiberHookValues(renderedD.container).some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    renderedD.unmount()
  })

  it('clears password, confirmPassword, nickname, inviteCode, consent, switch confirmation, and token refs on direct REGISTRATION_DISABLED (P1-R3-01)', async () => {
    const tokenCanary = 'token-direct-disabled-r3-01'
    const passwordCanary = 'Sensitive#Pass-Direct-2026!'
    const nicknameCanary = 'NickDirect301'
    const inviteCanary = 'ABCD1234'

    function collectFiberHookValues(container: HTMLElement): unknown[] {
      const rootEl = container.firstElementChild as unknown as Record<string, unknown> | null
      if (!rootEl) return []
      const fiberKey = Object.keys(rootEl).find((key) => key.startsWith('__reactFiber$'))
      if (!fiberKey) return []
      type FiberNode = {
        type?: unknown
        return?: FiberNode | null
        memoizedState?: { memoizedState?: unknown; next?: unknown } | null
      }
      let cursor = rootEl[fiberKey] as FiberNode | null
      while (cursor && cursor.type !== RegisterCompletePage) {
        cursor = cursor.return ?? null
      }
      expect(cursor?.type).toBe(RegisterCompletePage)

      const values: unknown[] = []
      let hook = cursor?.memoizedState ?? null
      while (hook) {
        values.push(hook.memoizedState)
        hook = (hook.next as typeof hook) ?? null
      }
      return values
    }

    function containsStringDeep(value: unknown, needle: string, seen = new Set<unknown>(), depth = 0): boolean {
      if (depth > 4 || value == null) return false
      if (typeof value === 'string') return value.includes(needle)
      if (typeof value !== 'object') return false
      if (value instanceof Node || value === window) return false
      if (seen.has(value)) return false
      seen.add(value)
      for (const entry of Object.values(value as Record<string, unknown>)) {
        if (containsStringDeep(entry, needle, seen, depth + 1)) return true
      }
      return false
    }

    const tokenA = createJwt(301, 'sid-r3-direct')
    const epochA = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 301, email: 'existing-direct@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      tokenA,
      epochA,
      beginPendingAuthSessionCommit(tokenA),
    )

    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: {
        enforcement: 'enforce',
        required: [{ document: 'terms', version: '1.0', title: '服务协议', contentHash: 'h1' }],
      },
    })
    mocks.completeRegistration.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'REGISTRATION_DISABLED', message: '当前暂不开放注册' } } },
    })

    const { container } = render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register/complete']}>
          <RegisterCompletePage />
        </MemoryRouter>
      </StrictMode>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('register-confirm-switch'))
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText(/昵称/), { target: { value: nicknameCanary } })
    fireEvent.click(screen.getByRole('button', { name: /我有邀请码/ }))
    fireEvent.change(screen.getByLabelText(/邀请码/), { target: { value: inviteCanary } })
    fireEvent.click(screen.getByLabelText('我已阅读并同意相关协议'))

    // Sanity check before submit: sensitive inputs and switch confirmation are live in hook state.
    const hooksBefore = collectFiberHookValues(container)
    expect(hooksBefore.some((v) => containsStringDeep(v, passwordCanary))).toBe(true)
    expect(hooksBefore.some((v) => containsStringDeep(v, inviteCanary))).toBe(true)
    expect(hooksBefore.some((v) => typeof v === 'string' && v.includes('local:301:'))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByTestId('register-complete-disabled')).toBeInTheDocument()

    const hooks = collectFiberHookValues(container)
    expect(hooks.some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    expect(hooks.some((v) => containsStringDeep(v, passwordCanary))).toBe(false)
    expect(hooks.some((v) => containsStringDeep(v, nicknameCanary))).toBe(false)
    expect(hooks.some((v) => containsStringDeep(v, inviteCanary))).toBe(false)
    expect(hooks.some((v) => typeof v === 'string' && v.includes('local:301:'))).toBe(false)
    // Also proves boolean form states (agreementsChecked, inviteExpanded, submitting) are reset to false.
    expect(hooks.filter((v) => v === true)).toEqual([])
  })

  it('clears all sensitive inputs when 409 LEGAL_AGREEMENT_STALE refreshes into registrationEnabled=false, while preserving retry inputs when still enabled (P1-R3-01)', async () => {
    const tokenCanary = 'token-stale-disabled-r3-01'
    const passwordCanary = 'Sensitive#Pass-Stale-2026!'
    const nicknameCanary = 'NickStale302'
    const inviteCanary = 'WXYZ5678'

    function collectFiberHookValues(container: HTMLElement): unknown[] {
      const rootEl = container.firstElementChild as unknown as Record<string, unknown> | null
      if (!rootEl) return []
      const fiberKey = Object.keys(rootEl).find((key) => key.startsWith('__reactFiber$'))
      if (!fiberKey) return []
      type FiberNode = {
        type?: unknown
        return?: FiberNode | null
        memoizedState?: { memoizedState?: unknown; next?: unknown } | null
      }
      let cursor = rootEl[fiberKey] as FiberNode | null
      while (cursor && cursor.type !== RegisterCompletePage) {
        cursor = cursor.return ?? null
      }
      expect(cursor?.type).toBe(RegisterCompletePage)

      const values: unknown[] = []
      let hook = cursor?.memoizedState ?? null
      while (hook) {
        values.push(hook.memoizedState)
        hook = (hook.next as typeof hook) ?? null
      }
      return values
    }

    function containsStringDeep(value: unknown, needle: string, seen = new Set<unknown>(), depth = 0): boolean {
      if (depth > 4 || value == null) return false
      if (typeof value === 'string') return value.includes(needle)
      if (typeof value !== 'object') return false
      if (value instanceof Node || value === window) return false
      if (seen.has(value)) return false
      seen.add(value)
      for (const entry of Object.values(value as Record<string, unknown>)) {
        if (containsStringDeep(entry, needle, seen, depth + 1)) return true
      }
      return false
    }

    // Part A: 409 LEGAL_AGREEMENT_STALE -> refresh discovers registrationEnabled=false -> disabled clears everything.
    const tokenA = createJwt(302, 'sid-r3-stale')
    const epochA = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 302, email: 'existing-stale@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      tokenA,
      epochA,
      beginPendingAuthSessionCommit(tokenA),
    )

    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.getRegistrationStatus
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '1.0', title: '服务协议', contentHash: 'h1' }],
        },
      })
      .mockResolvedValueOnce({
        registrationEnabled: false,
        registrationAvailable: false,
        inviteRequired: false,
        challenge: null,
        legalRequirement: null,
      })
    mocks.completeRegistration.mockRejectedValueOnce({
      response: { status: 409, data: { error: { code: 'LEGAL_AGREEMENT_STALE', message: '协议版本已更新' } } },
    })

    const renderedA = render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register/complete']}>
          <RegisterCompletePage />
        </MemoryRouter>
      </StrictMode>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('register-confirm-switch'))
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText(/昵称/), { target: { value: nicknameCanary } })
    fireEvent.click(screen.getByRole('button', { name: /我有邀请码/ }))
    fireEvent.change(screen.getByLabelText(/邀请码/), { target: { value: inviteCanary } })
    fireEvent.click(screen.getByLabelText('我已阅读并同意相关协议'))

    const hooksABefore = collectFiberHookValues(renderedA.container)
    expect(hooksABefore.some((v) => containsStringDeep(v, passwordCanary))).toBe(true)
    expect(hooksABefore.some((v) => containsStringDeep(v, inviteCanary))).toBe(true)
    expect(hooksABefore.some((v) => typeof v === 'string' && v.includes('local:302:'))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByTestId('register-complete-disabled')).toBeInTheDocument()

    const hooksA = collectFiberHookValues(renderedA.container)
    expect(hooksA.some((v) => containsStringDeep(v, tokenCanary))).toBe(false)
    expect(hooksA.some((v) => containsStringDeep(v, passwordCanary))).toBe(false)
    expect(hooksA.some((v) => containsStringDeep(v, nicknameCanary))).toBe(false)
    expect(hooksA.some((v) => containsStringDeep(v, inviteCanary))).toBe(false)
    expect(hooksA.some((v) => typeof v === 'string' && v.includes('local:302:'))).toBe(false)
    expect(hooksA.filter((v) => v === true)).toEqual([])
    renderedA.unmount()

    // Part B: 409 LEGAL_AGREEMENT_STALE -> refresh stays enabled -> unchecks consent but preserves inputs for retry.
    vi.clearAllMocks()
    localStorage.clear()
    useAuthStore.setState(useAuthStore.getInitialState())
    window.history.replaceState({}, '', `/register/complete#token=${tokenCanary}`)
    mocks.inspectRegistration.mockResolvedValueOnce({
      maskedEmail: 'ok***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '1.0', title: '服务协议', contentHash: 'h1' }],
        },
      })
      .mockResolvedValueOnce({
        registrationEnabled: true,
        registrationAvailable: true,
        inviteRequired: false,
        challenge: null,
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '1.1', title: '服务协议', contentHash: 'h2' }],
        },
      })
    mocks.completeRegistration.mockRejectedValueOnce({
      response: { status: 409, data: { error: { code: 'LEGAL_AGREEMENT_STALE', message: '协议版本已更新' } } },
    })

    const renderedB = render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: passwordCanary } })
    fireEvent.change(screen.getByLabelText(/昵称/), { target: { value: nicknameCanary } })
    fireEvent.click(screen.getByRole('button', { name: /我有邀请码/ }))
    fireEvent.change(screen.getByLabelText(/邀请码/), { target: { value: inviteCanary } })
    const consentBox = screen.getByLabelText('我已阅读并同意相关协议') as HTMLInputElement
    fireEvent.click(consentBox)

    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))
    expect(await screen.findByText('协议版本已更新，请重新阅读并勾选同意')).toBeInTheDocument()
    expect(consentBox.checked).toBe(false)
    expect(screen.getByLabelText('设置密码')).toHaveValue(passwordCanary)
    expect(screen.getByLabelText('确认密码')).toHaveValue(passwordCanary)
    expect(screen.getByLabelText(/昵称/)).toHaveValue(nicknameCanary)
    expect(screen.getByLabelText(/邀请码/)).toHaveValue(inviteCanary)
    renderedB.unmount()
  })

  it('surfaces a clear browser-capability error instead of network-uncertain or created_relogin when Web Crypto is unavailable (P1-CI-02)', async () => {
    window.history.replaceState({}, '', '/register/complete#token=no-crypto-tok')
    mocks.inspectRegistration.mockResolvedValueOnce({
      maskedEmail: 'nc***@test.local',
      hasInviteCode: false,
      expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
    })
    mocks.getRegistrationStatus.mockResolvedValueOnce({
      registrationEnabled: true,
      registrationAvailable: true,
      inviteRequired: false,
      challenge: null,
      legalRequirement: null,
    })
    mocks.completeRegistration.mockRejectedValueOnce(new AuthCorrelationIdUnavailableError())

    render(
      <MemoryRouter initialEntries={['/register/complete']}>
        <RegisterCompletePage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: '完成账号注册' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Strong#Pass2026' } })
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'Strong#Pass2026' } })
    fireEvent.click(screen.getByRole('button', { name: '完成注册' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE)
    expect(screen.queryByText(/网络异常，注册可能已完成/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('register-complete-created-relogin')).not.toBeInTheDocument()
  })
})
