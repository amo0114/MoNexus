import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthSessionChangedError, getAuthSessionContext } from '../auth/sessionContext'
import {
  beginPendingAuthSessionCommit,
  clearPendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  AuthRefreshUncertainError,
  beginPendingAuthRefresh,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefresh,
} from '../auth/pendingAuthRefresh'
import { useAuthStore } from '../stores/authStore'
import api from './client'
import {
  confirmMfaEnrollment,
  finalizePendingAuthSession,
  loginWithPassword,
  logoutCurrentSession,
  type MfaEnrollmentConfirmResponse,
} from './auth'
import { AUTH_REFRESH_TIMEOUT_MS, refreshAccessToken } from './authRefresh'

function createAccessToken(userId: number, sessionId: string, expirationOffsetSeconds = 60): string {
  const payload = {
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + expirationOffsetSeconds,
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
  id: 301,
  email: 'refresh-a@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

const userB = {
  id: 302,
  email: 'refresh-b@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

function establishSession(user: typeof userA | typeof userB, accessToken: string): number {
  const authEpoch = useAuthStore.getState().beginIdentityTransition()
  const committed = commitSession(user, accessToken, authEpoch)
  if (!committed) throw new Error('Expected test session to be established')
  return authEpoch
}

function commitSession(
  user: typeof userA | typeof userB,
  accessToken: string,
  authEpoch: number,
): boolean {
  return useAuthStore.getState().login(
    user,
    accessToken,
    authEpoch,
    beginPendingAuthSessionCommit(accessToken),
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

beforeEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, _opts: unknown, cb: () => Promise<unknown>) => cb(),
    },
  })
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    lastCompletedRefreshAttemptId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (originalLocks) {
    Object.defineProperty(navigator, 'locks', originalLocks)
  } else {
    Reflect.deleteProperty(navigator, 'locks')
  }
})

describe('refreshAccessToken session ownership', () => {
  it.each([
    ['tab A enters the auth lock first', userA, userB],
    ['tab B enters the auth lock first', userB, userA],
  ] as const)('keeps cookie owner and completed /me identity aligned when %s', async (_name, firstUser, secondUser) => {
    const tokenByUserId = new Map([
      [firstUser.id, createAccessToken(firstUser.id, `session-${firstUser.id}`)],
      [secondUser.id, createAccessToken(secondUser.id, `session-${secondUser.id}`)],
    ])
    const profileGates = new Map([
      [firstUser.id, deferred<void>()],
      [secondUser.id, deferred<void>()],
    ])
    const tabStores = new Map<number, number>()
    const profileRequestOrder: number[] = []
    let sharedCookieOwner: number | null = null
    let persistedOwner: number | null = null
    const apiPost = vi.spyOn(api, 'post').mockImplementation(async (url, body) => {
      if (url !== '/auth/login') throw new Error(`Unexpected auth endpoint ${String(url)}`)
      const loginEmail = (body as { email: string }).email
      const owner = [firstUser, secondUser].find((candidate) => candidate.email === loginEmail)
      if (!owner) throw new Error(`Unexpected test account ${loginEmail}`)
      sharedCookieOwner = owner.id
      return { data: { user: owner, accessToken: tokenByUserId.get(owner.id) } } as never
    })

    const beginTabLogin = (owner: typeof firstUser) => loginWithPassword(
      { email: owner.email, password: 'correct' },
      useAuthStore.getState().authEpoch,
      async (accessToken, commitProof) => {
        expect(accessToken).toBe(tokenByUserId.get(owner.id))
        expect(sharedCookieOwner).toBe(owner.id)
        profileRequestOrder.push(owner.id)
        await profileGates.get(owner.id)!.promise
        tabStores.set(owner.id, commitProof.userId)
        persistedOwner = commitProof.userId
        clearPendingAuthSessionCommit(commitProof)
      },
    )

    const firstLogin = beginTabLogin(firstUser)
    await vi.waitFor(() => expect(profileRequestOrder).toEqual([firstUser.id]))
    const secondLogin = beginTabLogin(secondUser)
    await Promise.resolve()
    expect(apiPost).toHaveBeenCalledTimes(1)

    profileGates.get(firstUser.id)!.resolve()
    await vi.waitFor(() => expect(profileRequestOrder).toEqual([firstUser.id, secondUser.id]))
    expect(sharedCookieOwner).toBe(secondUser.id)
    profileGates.get(secondUser.id)!.resolve()
    await Promise.all([firstLogin, secondLogin])

    expect(tabStores.get(firstUser.id)).toBe(firstUser.id)
    expect(tabStores.get(secondUser.id)).toBe(secondUser.id)
    expect(persistedOwner).toBe(sharedCookieOwner)
    expect(apiPost).toHaveBeenCalledTimes(2)
  })

  it('does not commit an MFA enrollment session after another tab replaces its pending owner', async () => {
    const tokenA = createAccessToken(userA.id, 'mfa-session-a')
    const tokenB = createAccessToken(userB.id, 'mfa-session-b')
    const enrollmentResponse: MfaEnrollmentConfirmResponse = {
      user: userA,
      accessToken: tokenA,
      recoveryCodes: ['recovery-code-a'],
    }
    let sharedCookieOwner: number | null = null
    let pendingMfaCommitProof: ReturnType<typeof beginPendingAuthSessionCommit> | null = null
    const mfaCommit = vi.fn(async () => {})
    const apiPost = vi.spyOn(api, 'post').mockImplementation(async (url) => {
      if (url === '/auth/mfa/enrollment/confirm') {
        sharedCookieOwner = userA.id
        return { data: enrollmentResponse } as never
      }
      if (url === '/auth/login') {
        sharedCookieOwner = userB.id
        return { data: { user: userB, accessToken: tokenB } } as never
      }
      throw new Error(`Unexpected auth endpoint ${String(url)}`)
    })

    await confirmMfaEnrollment(
      { challengeId: 'challenge-id', code: '123456' },
      useAuthStore.getState().authEpoch,
      (_result, commitProof) => {
        pendingMfaCommitProof = commitProof
      },
    )
    expect(sharedCookieOwner).toBe(userA.id)
    expect(pendingMfaCommitProof).not.toBeNull()

    await loginWithPassword(
      { email: userB.email, password: 'correct' },
      useAuthStore.getState().authEpoch,
      async (accessToken, commitProof) => {
        expect(accessToken).toBe(tokenB)
        clearPendingAuthSessionCommit(commitProof)
      },
    )
    expect(sharedCookieOwner).toBe(userB.id)

    await expect(finalizePendingAuthSession(
      tokenA,
      useAuthStore.getState().authEpoch,
      pendingMfaCommitProof!,
      mfaCommit,
    )).rejects.toBeInstanceOf(AuthSessionChangedError)

    expect(mfaCommit).not.toHaveBeenCalled()
    expect(sharedCookieOwner).toBe(userB.id)
    expect(apiPost.mock.calls.map(([url]) => url)).toEqual([
      '/auth/mfa/enrollment/confirm',
      '/auth/login',
    ])
  })

  it('shares one refresh between concurrent requests in the same user/session/epoch', async () => {
    const originalToken = createAccessToken(userA.id, 'session-a')
    const rotatedToken = createAccessToken(userA.id, 'session-a', 120)
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(axios, 'post').mockResolvedValue({
      data: { accessToken: rotatedToken },
    } as never)

    const refreshedTokens = await Promise.all([
      refreshAccessToken(originalToken, context),
      refreshAccessToken(originalToken, context),
    ])

    expect(post).toHaveBeenCalledTimes(1)
    expect(refreshedTokens).toEqual([rotatedToken, rotatedToken])
    expect(useAuthStore.getState().accessToken).toBe(rotatedToken)
  })

  it('ignores a delayed refresh success after a different account becomes active', async () => {
    const originalTokenA = createAccessToken(userA.id, 'session-a')
    const delayedRefresh = deferred<{ data: { accessToken: string } }>()
    establishSession(userA, originalTokenA)
    const contextA = getAuthSessionContext(useAuthStore.getState())!
    vi.spyOn(axios, 'post').mockReturnValue(delayedRefresh.promise as never)

    const pendingRefresh = refreshAccessToken(originalTokenA, contextA)
    await vi.waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1))

    const tokenB = createAccessToken(userB.id, 'session-b')
    establishSession(userB, tokenB)
    delayedRefresh.resolve({ data: { accessToken: createAccessToken(userA.id, 'session-a', 120) } })

    await expect(pendingRefresh).rejects.toBeInstanceOf(AuthSessionChangedError)
    expect(useAuthStore.getState()).toMatchObject({ user: userB, accessToken: tokenB, isLoggedIn: true })
  })

  it('does not let a delayed terminal refresh error log out a newer account', async () => {
    const originalTokenA = createAccessToken(userA.id, 'session-a')
    const delayedRefresh = deferred<{ data: { accessToken: string } }>()
    establishSession(userA, originalTokenA)
    const contextA = getAuthSessionContext(useAuthStore.getState())!
    vi.spyOn(axios, 'post').mockReturnValue(delayedRefresh.promise as never)

    const pendingRefresh = refreshAccessToken(originalTokenA, contextA)
    await vi.waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1))

    const tokenB = createAccessToken(userB.id, 'session-b')
    establishSession(userB, tokenB)
    const terminalError = Object.assign(new Error('expired refresh token'), {
      isAxiosError: true,
      response: { status: 401 },
    })
    delayedRefresh.reject(terminalError)

    await expect(pendingRefresh).rejects.toBe(terminalError)
    expect(useAuthStore.getState()).toMatchObject({ user: userB, accessToken: tokenB, isLoggedIn: true })
  })

  it('does not adopt a same-user token from a different server session or overwrite its storage', async () => {
    const originalToken = createAccessToken(userA.id, 'session-a')
    const otherSessionToken = createAccessToken(userA.id, 'session-a-other')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(axios, 'post')
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: { user: userA, accessToken: otherSessionToken },
      version: 0,
    }))

    await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthSessionChangedError)

    expect(post).not.toHaveBeenCalled()
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, isLoggedIn: false })
    expect(JSON.parse(localStorage.getItem('monexus-auth')!).state.accessToken).toBe(otherSessionToken)
  })

  it('aborts a pending refresh at timeout, releases the cookie lock, and preserves the session', async () => {
    vi.useFakeTimers()
    const originalToken = createAccessToken(userA.id, 'session-timeout')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    let refreshWasAborted = false
    vi.spyOn(axios, 'post').mockImplementation((_url, _body, config) => (
      new Promise((_resolve, reject) => {
        config?.signal?.addEventListener('abort', () => {
          refreshWasAborted = true
          reject(new Error('refresh transport aborted'))
        }, { once: true })
      }) as never
    ))
    const pendingRefresh = refreshAccessToken(originalToken, context)
    const apiPost = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } } as never)
    const queuedLogout = logoutCurrentSession()

    for (let microtask = 0; microtask < 8; microtask += 1) await Promise.resolve()
    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(apiPost).not.toHaveBeenCalled()

    const abortedRefreshExpectation = expect(pendingRefresh).rejects.toThrow('refresh transport aborted')
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_TIMEOUT_MS)
    await abortedRefreshExpectation
    await queuedLogout

    expect(refreshWasAborted).toBe(true)
    expect(apiPost.mock.calls.map(([url]) => url)).toEqual(['/auth/logout'])
    expect(useAuthStore.getState()).toMatchObject({ user: userA, accessToken: originalToken, isLoggedIn: true })
  })

  it('blocks a second refresh attempt after a refresh timeout leaves an uncertain marker', async () => {
    vi.useFakeTimers()
    const originalToken = createAccessToken(userA.id, 'session-timeout-uncertain')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(axios, 'post').mockImplementation((_url, _body, config) => (
      new Promise((_resolve, reject) => {
        config?.signal?.addEventListener('abort', () => {
          reject(new Error('refresh transport aborted'))
        }, { once: true })
      }) as never
    ))

    const firstAttempt = refreshAccessToken(originalToken, context)
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
    expect(readPendingAuthRefresh()).toMatchObject({
      userId: userA.id,
      sessionId: 'session-timeout-uncertain',
      phase: 'pending',
    })

    const firstRejection = expect(firstAttempt).rejects.toThrow('refresh transport aborted')
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_TIMEOUT_MS)
    await firstRejection

    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')
    expect(useAuthStore.getState().isLoggedIn).toBe(true)

    // Subsequent refresh attempt must NOT issue a second HTTP POST.
    await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
  })

  it('allows a queued login to complete after a pending refresh is aborted', async () => {
    vi.useFakeTimers()
    const originalToken = createAccessToken(userA.id, 'session-login-after-timeout')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    vi.spyOn(axios, 'post').mockImplementation((_url, _body, config) => (
      new Promise((_resolve, reject) => {
        config?.signal?.addEventListener('abort', () => reject(new Error('refresh transport aborted')), { once: true })
      }) as never
    ))
    const nextAccessToken = createAccessToken(userB.id, 'session-b-after-timeout')
    const apiPost = vi.spyOn(api, 'post').mockResolvedValue({
      data: { user: userB, accessToken: nextAccessToken },
    } as never)

    const pendingRefresh = refreshAccessToken(originalToken, context)
    const queuedLogin = loginWithPassword(
      { email: userB.email, password: 'correct' },
      context.authEpoch,
      async (accessToken, commitProof) => {
        const nextAuthEpoch = useAuthStore.getState().beginIdentityTransition()
        const loginCommitted = useAuthStore.getState().login(
          userB,
          accessToken,
          nextAuthEpoch,
          commitProof,
        )
        if (!loginCommitted) throw new Error('Expected the queued login to commit')
      },
    )

    await vi.waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1))
    expect(apiPost).not.toHaveBeenCalled()

    const abortedRefreshExpectation = expect(pendingRefresh).rejects.toThrow('refresh transport aborted')
    await vi.advanceTimersByTimeAsync(AUTH_REFRESH_TIMEOUT_MS)
    await abortedRefreshExpectation
    await queuedLogin

    expect(apiPost).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState()).toMatchObject({
      user: userB,
      accessToken: nextAccessToken,
      sessionId: 'session-b-after-timeout',
      isLoggedIn: true,
    })
    expect(readPendingAuthRefresh()).toBeNull()
  })

  it('writes pending marker before HTTP and removes it only after committing token + attemptId', async () => {
    const originalToken = createAccessToken(userA.id, 'session-order-check')
    const rotatedToken = createAccessToken(userA.id, 'session-order-check', 180)
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!

    let markerDuringHttp: ReturnType<typeof readPendingAuthRefresh> = null
    vi.spyOn(axios, 'post').mockImplementation(async () => {
      markerDuringHttp = readPendingAuthRefresh()
      return { data: { accessToken: rotatedToken } } as never
    })

    const next = await refreshAccessToken(originalToken, context)
    expect(next).toBe(rotatedToken)
    expect(markerDuringHttp).toMatchObject({
      userId: userA.id,
      sessionId: 'session-order-check',
      phase: 'pending',
    })
    expect(readPendingAuthRefresh()).toBeNull()
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBe(markerDuringHttp!.attemptId)
  })

  it('clears pending marker on 429 RATE_LIMITED while keeping the session intact', async () => {
    const originalToken = createAccessToken(userA.id, 'session-429')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const rateLimited = Object.assign(new Error('rate limited'), {
      isAxiosError: true,
      response: { status: 429, data: { error: { code: 'RATE_LIMITED' } } },
    })
    vi.spyOn(axios, 'post').mockRejectedValueOnce(rateLimited)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBe(rateLimited)
    expect(readPendingAuthRefresh()).toBeNull()
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
  })

  it('clears pending marker and terminates local session on 401 or 409 SESSION_CHANGED', async () => {
    const originalToken = createAccessToken(userA.id, 'session-409')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const sessionChanged = Object.assign(new Error('session changed'), {
      isAxiosError: true,
      response: { status: 409, data: { error: { code: 'SESSION_CHANGED' } } },
    })
    vi.spyOn(axios, 'post').mockRejectedValueOnce(sessionChanged)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBe(sessionChanged)
    expect(readPendingAuthRefresh()).toBeNull()
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
  })

  it('marks refresh uncertain on 503 or network drop and blocks blind retry', async () => {
    const originalToken = createAccessToken(userA.id, 'session-503')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const outage = Object.assign(new Error('503'), {
      isAxiosError: true,
      response: { status: 503 },
    })
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(outage)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBe(outage)
    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')
    expect(useAuthStore.getState().isLoggedIn).toBe(true)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('treats malformed 200 response or failed monexus-auth persistence as uncertain', async () => {
    const originalToken = createAccessToken(userA.id, 'session-malformed')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { accessToken: 'not-a-jwt' } } as never)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')

    // Persistence failure scenario on a fresh session:
    localStorage.clear()
    const token2 = createAccessToken(userA.id, 'session-persist-fail')
    const rotated2 = createAccessToken(userA.id, 'session-persist-fail', 180)
    establishSession(userA, token2)
    const context2 = getAuthSessionContext(useAuthStore.getState())!

    const realSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, val: string) {
      if (key === 'monexus-auth') throw new Error('QuotaExceeded')
      return realSetItem.call(this, key, val)
    })
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { accessToken: rotated2 } } as never)

    await expect(refreshAccessToken(token2, context2)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')
  })

  it('blocks refresh on leftover pending marker after reload, but reconciles when attemptId matches lastCompletedRefreshAttemptId', async () => {
    const token1 = createAccessToken(userA.id, 'session-reload-leftover')
    establishSession(userA, token1)
    const context1 = getAuthSessionContext(useAuthStore.getState())!
    const leftover = beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-reload-leftover' })!
    const post = vi.spyOn(axios, 'post')

    await expect(refreshAccessToken(token1, context1)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).not.toHaveBeenCalled()
    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')

    // Now simulate crash between committing `monexus-auth` (with matching attemptId)
    // and clearing the pending marker: reconciliation clears it safely.
    const committedToken = createAccessToken(userA.id, 'session-reload-leftover', -1)
    const nextToken = createAccessToken(userA.id, 'session-reload-leftover', 200)
    useAuthStore.getState().setAccessTokenForSession(committedToken, context1, leftover.attemptId)
    post.mockResolvedValueOnce({ data: { accessToken: nextToken } } as never)

    const result = await refreshAccessToken(committedToken, context1)
    expect(result).toBe(nextToken)
    expect(post).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBeNull()
  })

  it('refuses automatic rotation when neither Web Locks nor IndexedDB is available', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
    vi.stubGlobal('indexedDB', undefined)

    const originalToken = createAccessToken(userA.id, 'session-no-facilities')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(axios, 'post')

    try {
      await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(post).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses auto-rotation when monexus-auth is corrupted, empty string, or unreadable', async () => {
    const token = createAccessToken(userA.id, 'session-corrupt-auth')
    establishSession(userA, token)
    const context = getAuthSessionContext(useAuthStore.getState())!
    const post = vi.spyOn(axios, 'post')

    localStorage.setItem('monexus-auth', '{not-valid-json')
    await expect(refreshAccessToken(token, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).not.toHaveBeenCalled()

    localStorage.setItem('monexus-auth', '')
    await expect(refreshAccessToken(token, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).not.toHaveBeenCalled()

    // Selective getItem failure on monexus-auth also fails closed.
    const realGetItem = Storage.prototype.getItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (key === 'monexus-auth') throw new Error('StorageReadDenied')
      return realGetItem.call(this, key)
    })
    await expect(refreshAccessToken(token, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).not.toHaveBeenCalled()
  })

  it('rejects same-identity 200 refresh tokens that are missing exp, have invalid exp, or are already expired and blocks follow-up POSTs', async () => {
    const encodeRawJwt = (payload: Record<string, unknown>) => {
      const bytes = new TextEncoder().encode(JSON.stringify(payload))
      const bin = Array.from(bytes, (v) => String.fromCharCode(v)).join('')
      return `header.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}.sig`
    }

    const cases: Array<[string, Record<string, unknown>]> = [
      ['missing exp', { userId: userA.id, sid: 's-no-exp' }],
      ['non-numeric exp', { userId: userA.id, sid: 's-bad-exp', exp: 'never' }],
      ['already expired', { userId: userA.id, sid: 's-expired-exp', exp: Math.floor(Date.now() / 1000) - 30 }],
      ['mismatched session', { userId: userA.id, sid: 's-wrong', exp: Math.floor(Date.now() / 1000) + 120 }],
    ]

    for (const [label, payload] of cases) {
      localStorage.clear()
      const sid = label === 'mismatched session' ? 's-expected' : String(payload.sid)
      const originalToken = createAccessToken(userA.id, sid)
      establishSession(userA, originalToken)
      const context = getAuthSessionContext(useAuthStore.getState())!
      const badToken = encodeRawJwt(payload)
      const post = vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { accessToken: badToken } } as never)

      await expect(refreshAccessToken(originalToken, context), label).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(readPendingAuthRefresh()?.phase, label).toBe('uncertain')
      expect(useAuthStore.getState().accessToken, label).toBe(originalToken)

      // Subsequent attempt must NOT issue a second POST.
      await expect(refreshAccessToken(originalToken, context), `${label}: retry blocked`).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(post, label).toHaveBeenCalledTimes(1)
      post.mockRestore()
    }
  })

  it('adopts a sibling tab completed refresh token without Web Locks when lastCompletedRefreshAttemptId proves completion before storage event arrives', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
    const oldToken = createAccessToken(userA.id, 'session-nolock-adopt', 60)
    const freshToken = createAccessToken(userA.id, 'session-nolock-adopt', 300)
    establishSession(userA, oldToken)
    const context = getAuthSessionContext(useAuthStore.getState())!

    // Tab A already finished refreshing and persisted freshToken + attemptId before Tab B received storage event.
    localStorage.setItem('monexus-auth', JSON.stringify({
      state: {
        user: userA,
        isLoggedIn: true,
        accessToken: freshToken,
        sessionId: 'session-nolock-adopt',
        lastCompletedRefreshAttemptId: 'attempt-tab-a-done',
      },
      version: 0,
    }))

    const post = vi.spyOn(axios, 'post')
    const adopted = await refreshAccessToken(oldToken, context)
    expect(adopted).toBe(freshToken)
    expect(post).not.toHaveBeenCalled()
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
    expect(useAuthStore.getState().accessToken).toBe(freshToken)
    expect(useAuthStore.getState().lastCompletedRefreshAttemptId).toBe('attempt-tab-a-done')
  })
})
