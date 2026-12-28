import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import api from './client'
import {
  changePassword,
  completeRegistration,
  confirmMfaEnrollment,
  finalizePendingAuthSession,
  forgotPassword,
  getForgotPasswordVerification,
  inspectRegistration,
  loginWithPassword,
  logoutCurrentSession,
  resetPassword,
  startRegistration,
  verifyMfaLogin,
} from './auth'
import { getApiErrorMessage, isReportableRequestError } from './error'
import {
  AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE,
  AuthCorrelationIdUnavailableError,
} from '../auth/correlationId'
import { AuthSessionChangedError, getAuthSessionContext } from '../auth/sessionContext'
import {
  beginPendingAuthSessionCommit,
  PENDING_AUTH_SESSION_STORAGE_KEY,
  readPendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  beginPendingAuthRefresh,
  markAuthRefreshUncertain,
  readPendingAuthRefresh,
} from '../auth/pendingAuthRefresh'
import { useAuthStore } from '../stores/authStore'

function createAccessToken(userId: number, sessionId: string): string {
  const payloadBytes = new TextEncoder().encode(JSON.stringify({
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + 60,
  }))
  const payloadBinary = Array.from(payloadBytes, (value) => String.fromCharCode(value)).join('')
  const encodedPayload = btoa(payloadBinary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${encodedPayload}.signature`
}

const userA = {
  id: 601,
  email: 'login-a@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

const userB = {
  id: 602,
  email: 'login-b@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

function establishSession(user: typeof userA | typeof userB, sessionId: string): number {
  const authEpoch = useAuthStore.getState().beginIdentityTransition()
  const accessToken = createAccessToken(user.id, sessionId)
  const committed = useAuthStore.getState().login(
    user,
    accessToken,
    authEpoch,
    beginPendingAuthSessionCommit(accessToken),
  )
  if (!committed) throw new Error('Expected test session to be established')
  return authEpoch
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('login cookie mutation ownership', () => {
  it('keeps the current session after a rejected password login', async () => {
    const tokenA = createAccessToken(userA.id, 'session-a')
    establishSession(userA, 'session-a')
    const failedLogin = new Error('invalid credentials')
    vi.spyOn(api, 'post').mockRejectedValue(failedLogin)

    await expect(loginWithPassword(
      { email: userB.email, password: 'wrong' },
      useAuthStore.getState().authEpoch,
      async () => {},
    )).rejects.toBe(failedLogin)

    expect(useAuthStore.getState()).toMatchObject({
      user: userA,
      accessToken: tokenA,
      isLoggedIn: true,
    })
  })

  it('does not start a queued login after another tab changes the auth epoch', async () => {
    const requestAuthEpoch = establishSession(userA, 'session-a')
    const post = vi.spyOn(api, 'post')
    const pendingLogin = loginWithPassword(
      { email: userB.email, password: 'correct' },
      requestAuthEpoch,
      async () => {},
    )

    establishSession(userB, 'session-b')

    await expect(pendingLogin).rejects.toBeInstanceOf(AuthSessionChangedError)
    expect(post).not.toHaveBeenCalled()
    expect(useAuthStore.getState().user).toMatchObject(userB)
  })
})

describe('changePassword & logoutCurrentSession cross-tab safety', () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

  afterEach(() => {
    if (originalLocks) {
      Object.defineProperty(navigator, 'locks', originalLocks)
    } else {
      Reflect.deleteProperty(navigator, 'locks')
    }
  })

  it('requests server cookie clearing when Web Locks exist and clears local auth inside the lock', async () => {
    const requestLock = vi.fn((_name: string, _options: unknown, cb: () => Promise<unknown>) => cb())
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: requestLock },
    })

    establishSession(userA, 'session-pwd-locks')
    const ctx = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { message: '密码已修改，请重新登录' } } as never)

    const result = await changePassword({ currentPassword: 'old', newPassword: 'Fresh#Password-2026' }, ctx)
    expect(result.sessionCleared).toBe(true)
    expect(requestLock).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(
      '/auth/password-change',
      {
        currentPassword: 'old',
        newPassword: 'Fresh#Password-2026',
        expectedSessionId: 'session-pwd-locks',
        clearCookie: true,
      },
      { skipAuthRefresh: true },
    )
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
  })

  it('omits server cookie clearing when Web Locks are unavailable', async () => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: undefined,
    })

    establishSession(userA, 'session-pwd-nolocks')
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { message: 'ok' } } as never)

    const result = await changePassword({ currentPassword: 'old', newPassword: 'Fresh#Password-2026' })
    expect(result.sessionCleared).toBe(true)
    expect(post).toHaveBeenCalledWith(
      '/auth/password-change',
      expect.objectContaining({
        expectedSessionId: 'session-pwd-nolocks',
        clearCookie: false,
      }),
      { skipAuthRefresh: true },
    )
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
  })

  it('aborts changePassword before calling the API if another tab persisted a newer session', async () => {
    establishSession(userA, 'session-old')
    const ctx = getAuthSessionContext(useAuthStore.getState())!
    const tokenB = createAccessToken(userB.id, 'session-other-tab')
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user: userB, accessToken: tokenB },
      version: 0,
    }))
    const post = vi.spyOn(api, 'post')

    await expect(changePassword({ currentPassword: 'old', newPassword: 'Fresh#Password-2026' }, ctx))
      .rejects.toBeInstanceOf(AuthSessionChangedError)
    expect(post).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('monexus-auth')!).state.accessToken).toBe(tokenB)
  })

  it('aborts logoutCurrentSession when passed a stale context after an account switch', async () => {
    establishSession(userA, 'session-a')
    const ctxA = getAuthSessionContext(useAuthStore.getState())!
    establishSession(userB, 'session-b')
    const post = vi.spyOn(api, 'post')

    await expect(logoutCurrentSession(ctxA)).rejects.toBeInstanceOf(AuthSessionChangedError)
    expect(post).not.toHaveBeenCalled()
    expect(useAuthStore.getState().user).toMatchObject(userB)
  })

  it('preserves old uncertain refresh guard during failed login, 202 MFA challenge, and unfinalized MFA enrollment, clearing only on final commit', async () => {
    establishSession(userA, 'session-old-uncertain')
    const uncertain = markAuthRefreshUncertain(
      beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-old-uncertain' })!,
    )!
    expect(readPendingAuthRefresh()?.attemptId).toBe(uncertain.attemptId)

    // 1. Failed login does not clear the guard.
    vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('wrong password'))
    await expect(loginWithPassword(
      { email: userA.email, password: 'bad' },
      useAuthStore.getState().authEpoch,
      async () => {},
    )).rejects.toThrow('wrong password')
    expect(readPendingAuthRefresh()?.attemptId).toBe(uncertain.attemptId)

    // 2. 202 MFA challenge does not clear the guard.
    vi.spyOn(api, 'post').mockResolvedValueOnce({
      data: { status: 'mfa_required', challengeId: 'ch-1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    } as never)
    await loginWithPassword(
      { email: userA.email, password: 'ok' },
      useAuthStore.getState().authEpoch,
      async () => {},
    )
    expect(readPendingAuthRefresh()?.attemptId).toBe(uncertain.attemptId)

    // 3. confirmMfaEnrollment waiting for recovery-code confirmation does not clear the guard yet.
    const newToken = createAccessToken(userA.id, 'session-new-mfa')
    vi.spyOn(api, 'post').mockResolvedValueOnce({
      data: { user: userA, accessToken: newToken, recoveryCodes: ['rc-1'] },
    } as never)
    let commitProof: ReturnType<typeof beginPendingAuthSessionCommit> | null = null
    await confirmMfaEnrollment(
      { challengeId: 'ch-1', code: '123456' },
      useAuthStore.getState().authEpoch,
      (_result, proof) => { commitProof = proof },
    )
    expect(readPendingAuthRefresh()?.attemptId).toBe(uncertain.attemptId)

    // 4. Finalizing the MFA session via authStore.login clears the replaced session's uncertain guard.
    const finalizeEpoch = useAuthStore.getState().beginUnpersistedIdentityTransition()
    await finalizePendingAuthSession(
      newToken,
      finalizeEpoch,
      commitProof!,
      async (accessToken, proof) => {
        expect(useAuthStore.getState().login(userA, accessToken, finalizeEpoch, proof)).toBe(true)
      },
    )
    expect(readPendingAuthRefresh()).toBeNull()
  })

  it('preserves old refresh guard and pending session commit if login, registration, or MFA finalization fails to persist monexus-auth', async () => {
    const scenarios = ['login', 'register', 'mfa'] as const
    for (const scenario of scenarios) {
      localStorage.clear()
      establishSession(userA, `session-old-${scenario}`)
      const oldGuard = markAuthRefreshUncertain(
        beginPendingAuthRefresh({ userId: userA.id, sessionId: `session-old-${scenario}` })!,
      )!
      const nextToken = createAccessToken(userB.id, `session-new-${scenario}`)
      const realSetItem = Storage.prototype.setItem
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, val: string) {
        if (key === 'monexus-auth') throw new Error('QuotaExceededError')
        return realSetItem.call(this, key, val)
      })

      try {
        if (scenario === 'login') {
          const epoch = useAuthStore.getState().beginUnpersistedIdentityTransition()
          vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { user: userB, accessToken: nextToken } } as never)
          await loginWithPassword(
            { email: userB.email, password: 'ok' },
            epoch,
            async (token, proof) => {
              expect(useAuthStore.getState().login(userB, token, epoch, proof)).toBe(false)
            },
          )
        } else if (scenario === 'register') {
          const epoch = useAuthStore.getState().beginUnpersistedIdentityTransition()
          vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { user: userB, accessToken: nextToken } } as never)
          await completeRegistration(
            { token: 'pending-reg-token', password: 'ok' },
            epoch,
            async (token, proof) => {
              expect(useAuthStore.getState().login(userB, token, epoch, proof)).toBe(false)
            },
          )
        } else {
          const epoch = useAuthStore.getState().beginUnpersistedIdentityTransition()
          const proof = beginPendingAuthSessionCommit(nextToken)
          await finalizePendingAuthSession(
            nextToken,
            epoch,
            proof,
            async (token, commitProof) => {
              expect(useAuthStore.getState().login(userB, token, epoch, commitProof)).toBe(false)
            },
          )
        }

        expect(readPendingAuthRefresh()?.attemptId, scenario).toBe(oldGuard.attemptId)
        expect(readPendingAuthSessionCommit()?.sessionId, scenario).toBe(`session-new-${scenario}`)
      } finally {
        spy.mockRestore()
      }
    }
  })

  it('clears the current session refresh guard on successful logout and changePassword', async () => {
    establishSession(userA, 'session-logout-clear')
    const ctx = getAuthSessionContext(useAuthStore.getState())!
    markAuthRefreshUncertain(beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-logout-clear' })!)
    vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { ok: true } } as never)

    await logoutCurrentSession(ctx)
    expect(readPendingAuthRefresh()).toBeNull()

    establishSession(userA, 'session-pwd-clear')
    const pwdCtx = getAuthSessionContext(useAuthStore.getState())!
    markAuthRefreshUncertain(beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-pwd-clear' })!)
    vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { message: 'ok' } } as never)

    await changePassword({ currentPassword: 'old', newPassword: 'Fresh#Password-2026' }, pwdCtx)
    expect(readPendingAuthRefresh()).toBeNull()
  })
})

describe('two-phase registration and password recovery API helpers', () => {
  it('calls public auth endpoints with skipAuthRefresh so business errors never trigger token refresh', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { message: 'ok' } } as never)
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { challenge: null } } as never)

    await startRegistration({ email: 'new@test.local', inviteCode: 'ABCD2345' })
    expect(post).toHaveBeenLastCalledWith(
      '/auth/register/start',
      { email: 'new@test.local', inviteCode: 'ABCD2345' },
      { skipAuthRefresh: true },
    )

    await inspectRegistration('raw-reg-tok')
    expect(post).toHaveBeenLastCalledWith(
      '/auth/register/inspect',
      { token: 'raw-reg-tok' },
      { skipAuthRefresh: true },
    )

    await getForgotPasswordVerification()
    expect(get).toHaveBeenLastCalledWith('/auth/forgot-password-verification', { skipAuthRefresh: true })

    await forgotPassword({ email: 'new@test.local' })
    expect(post).toHaveBeenLastCalledWith('/auth/forgot-password', { email: 'new@test.local' }, { skipAuthRefresh: true })

    await resetPassword('raw-reset-tok', 'Fresh#Pass-2026')
    expect(post).toHaveBeenLastCalledWith(
      '/auth/reset-password',
      { token: 'raw-reset-tok', password: 'Fresh#Pass-2026' },
      { skipAuthRefresh: true },
    )
  })

  it('aborts completeRegistration inside the cookie mutation lock when assertBeforeSubmit rejects', async () => {
    const epoch = establishSession(userA, 'session-a')
    const post = vi.spyOn(api, 'post')
    await expect(
      completeRegistration(
        { token: 'tok', password: 'Fresh#Pass-2026' },
        epoch,
        async () => {},
        {
          assertBeforeSubmit: () => {
            throw new AuthSessionChangedError()
          },
        },
      ),
    ).rejects.toBeInstanceOf(AuthSessionChangedError)
    expect(post).not.toHaveBeenCalled()
  })

  it('fails closed before sending any POST across all four cookie-mutating auth entrypoints when Web Crypto is unavailable (P1-CI-02)', async () => {
    const existingToken = createAccessToken(userA.id, 'existing-sibling-session')
    const existingMarker = beginPendingAuthSessionCommit(existingToken)
    const rawBefore = localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)
    const epoch = useAuthStore.getState().authEpoch
    const post = vi.spyOn(api, 'post')
    const onAuthenticated = vi.fn()
    const onPendingSession = vi.fn()

    vi.stubGlobal('crypto', undefined)
    try {
      await expect(
        loginWithPassword({ email: userA.email, password: 'Password#2026' }, epoch, onAuthenticated),
      ).rejects.toBeInstanceOf(AuthCorrelationIdUnavailableError)

      await expect(
        completeRegistration({ token: 'reg-tok', password: 'Password#2026' }, epoch, onAuthenticated),
      ).rejects.toBeInstanceOf(AuthCorrelationIdUnavailableError)

      await expect(
        confirmMfaEnrollment({ challengeId: 'chg-enroll', code: '123456' }, epoch, onPendingSession),
      ).rejects.toBeInstanceOf(AuthCorrelationIdUnavailableError)

      await expect(
        verifyMfaLogin({ challengeId: 'chg-login', method: 'totp', code: '123456' }, epoch, onAuthenticated),
      ).rejects.toBeInstanceOf(AuthCorrelationIdUnavailableError)
    } finally {
      vi.unstubAllGlobals()
    }

    expect(post).not.toHaveBeenCalled()
    expect(onAuthenticated).not.toHaveBeenCalled()
    expect(onPendingSession).not.toHaveBeenCalled()
    expect(localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)).toBe(rawBefore)
    expect(readPendingAuthSessionCommit()).toEqual(existingMarker)

    const capabilityError = new AuthCorrelationIdUnavailableError()
    expect(getApiErrorMessage(capabilityError, 'fallback')).toBe(AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE)
    expect(isReportableRequestError(capabilityError)).toBe(false)
  })

  it('keeps normal login 202 MFA challenge free of pending markers and writes commit markers only after POST succeeds (P1-CI-02)', async () => {
    const epoch = useAuthStore.getState().authEpoch
    const onAuthenticated = vi.fn()

    // 1. 202 MFA challenge: pre-generated transitionId is discarded without touching shared storage.
    vi.spyOn(api, 'post').mockImplementationOnce(async () => {
      expect(localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)).toBeNull()
      return { data: { status: 'mfa_required', challengeId: 'chg-mfa-202' } } as never
    })
    const mfaRes = await loginWithPassword({ email: userA.email, password: 'Password#2026' }, epoch, onAuthenticated)
    expect(mfaRes).toEqual({ status: 'mfa_required', challengeId: 'chg-mfa-202' })
    expect(onAuthenticated).not.toHaveBeenCalled()
    expect(localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)).toBeNull()

    // 2. 200 authenticated login: shared marker is absent during POST and populated after response.
    const issuedToken = createAccessToken(userA.id, 'session-pre-gen')
    vi.spyOn(api, 'post').mockImplementationOnce(async () => {
      expect(localStorage.getItem(PENDING_AUTH_SESSION_STORAGE_KEY)).toBeNull()
      return { data: { user: userA, accessToken: issuedToken } } as never
    })
    let capturedProof: ReturnType<typeof beginPendingAuthSessionCommit> | null = null
    await loginWithPassword({ email: userA.email, password: 'Password#2026' }, epoch, async (token, proof) => {
      expect(token).toBe(issuedToken)
      capturedProof = proof
      expect(readPendingAuthSessionCommit()).toEqual(proof)
    })
    expect(capturedProof).not.toBeNull()
    expect(capturedProof!.transitionId).toMatch(/^tx-/)
  })
})
