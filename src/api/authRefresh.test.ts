import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthSessionChangedError, getAuthSessionContext } from '../auth/sessionContext'
import {
  beginPendingAuthSessionCommit,
  clearPendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  AUTH_REFRESH_RELEASED_EVENT,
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
  return `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${encodedPayload}.c2lnbmF0dXJl`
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
    const encodeRawJwt = (
      payload: Record<string, unknown>,
      headerSegment = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      signatureSegment = 'c2lnbmF0dXJl',
    ) => {
      const bytes = new TextEncoder().encode(JSON.stringify(payload))
      const bin = Array.from(bytes, (v) => String.fromCharCode(v)).join('')
      return `${headerSegment}.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}.${signatureSegment}`
    }

    const futureExp = Math.floor(Date.now() / 1000) + 120
    const cases: Array<[string, string, string]> = [
      ['missing exp', 's-no-exp', encodeRawJwt({ userId: userA.id, sid: 's-no-exp' })],
      ['non-numeric exp', 's-bad-exp', encodeRawJwt({ userId: userA.id, sid: 's-bad-exp', exp: 'never' })],
      ['already expired', 's-expired-exp', encodeRawJwt({ userId: userA.id, sid: 's-expired-exp', exp: Math.floor(Date.now() / 1000) - 30 })],
      ['mismatched session', 's-expected', encodeRawJwt({ userId: userA.id, sid: 's-wrong', exp: futureExp })],
      ['empty header segment', 's-empty-hdr', encodeRawJwt({ userId: userA.id, sid: 's-empty-hdr', exp: futureExp }, '', 'c2lnbmF0dXJl')],
      ['empty signature segment', 's-empty-sig', encodeRawJwt({ userId: userA.id, sid: 's-empty-sig', exp: futureExp }, 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', '')],
      ['non-JSON header segment', 's-nonjson-hdr', encodeRawJwt({ userId: userA.id, sid: 's-nonjson-hdr', exp: futureExp }, 'header', 'signature')],
      ['array JSON header', 's-array-hdr', encodeRawJwt({ userId: userA.id, sid: 's-array-hdr', exp: futureExp }, 'W10', 'c2lnbmF0dXJl')],
      ['alg none header', 's-alg-none', encodeRawJwt({ userId: userA.id, sid: 's-alg-none', exp: futureExp }, 'eyJhbGciOiJub25lIn0', 'c2lnbmF0dXJl')],
      ['invalid base64url signature', 's-bad-sig', encodeRawJwt({ userId: userA.id, sid: 's-bad-sig', exp: futureExp }, 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'bad!sig')],
    ]

    for (const [label, sid, badToken] of cases) {
      localStorage.clear()
      const originalToken = createAccessToken(userA.id, sid)
      establishSession(userA, originalToken)
      const context = getAuthSessionContext(useAuthStore.getState())!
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

  it('requires HTTP 409 for SESSION_CHANGED so a 503 with SESSION_CHANGED keeps login, marks uncertain, and blocks retry', async () => {
    const originalToken = createAccessToken(userA.id, 'session-503-code')
    establishSession(userA, originalToken)
    const context = getAuthSessionContext(useAuthStore.getState())!

    const bogus503 = Object.assign(new Error('Service Unavailable'), {
      isAxiosError: true,
      response: { status: 503, data: { error: { code: 'SESSION_CHANGED' } } },
    })
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(bogus503)

    await expect(refreshAccessToken(originalToken, context)).rejects.toBe(bogus503)
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
    expect(useAuthStore.getState().accessToken).toBe(originalToken)
    expect(readPendingAuthRefresh()?.phase).toBe('uncertain')

    await expect(refreshAccessToken(originalToken, context)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('re-verifies authoritative state and pending-key integrity at actual IndexedDB open and post-put commit boundaries without Web Locks (F2 / R3-01 / R3-02 / R3-03)', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })

    const installControlledIndexedDb = () => {
      const claims = new Map<string, unknown>()
      let openCount = 0
      let putCount = 0
      let pauseOpen = false
      let pauseCommitAfterPut = false
      let pauseCommitAfterGet = false

      let openEnteredResolve: (() => void) | null = null
      let openEnteredPromise = new Promise<void>((r) => { openEnteredResolve = r })
      let openReleaseResolve: (() => void) | null = null
      let openReleasePromise = new Promise<void>((r) => { openReleaseResolve = r })

      let putEnteredResolve: (() => void) | null = null
      let putEnteredPromise = new Promise<void>((r) => { putEnteredResolve = r })
      let commitReleaseResolve: (() => void) | null = null
      let commitReleasePromise = new Promise<void>((r) => { commitReleaseResolve = r })

      let getEnteredResolve: (() => void) | null = null
      let getEnteredPromise = new Promise<void>((r) => { getEnteredResolve = r })
      let getCommitReleaseResolve: (() => void) | null = null
      let getCommitReleasePromise = new Promise<void>((r) => { getCommitReleaseResolve = r })

      const resetGates = () => {
        pauseOpen = false
        pauseCommitAfterPut = false
        pauseCommitAfterGet = false
        openEnteredPromise = new Promise<void>((r) => { openEnteredResolve = r })
        openReleasePromise = new Promise<void>((r) => { openReleaseResolve = r })
        putEnteredPromise = new Promise<void>((r) => { putEnteredResolve = r })
        commitReleasePromise = new Promise<void>((r) => { commitReleaseResolve = r })
        getEnteredPromise = new Promise<void>((r) => { getEnteredResolve = r })
        getCommitReleasePromise = new Promise<void>((r) => { getCommitReleaseResolve = r })
      }

      const mockDb = {
        objectStoreNames: { contains: (name: string) => name === 'claims' },
        createObjectStore: () => ({}),
        close: () => {},
        transaction: () => {
          let didPutInThisTx = false
          const tx = {
            oncomplete: null as null | (() => void),
            onerror: null as null | (() => void),
            onabort: null as null | (() => void),
            objectStore: () => ({
              get: (key: string) => {
                const req: { result?: unknown; onsuccess: null | (() => void); onerror: null | (() => void) } = {
                  onsuccess: null,
                  onerror: null,
                }
                queueMicrotask(() => {
                  req.result = claims.get(key)
                  req.onsuccess?.()
                  if (didPutInThisTx && pauseCommitAfterPut) {
                    pauseCommitAfterPut = false
                    void commitReleasePromise.then(() => tx.oncomplete?.())
                  } else if (!didPutInThisTx && pauseCommitAfterGet) {
                    pauseCommitAfterGet = false
                    getEnteredResolve?.()
                    void getCommitReleasePromise.then(() => tx.oncomplete?.())
                  } else {
                    queueMicrotask(() => tx.oncomplete?.())
                  }
                })
                return req
              },
              put: (val: { sessionKey: string }) => {
                didPutInThisTx = true
                putCount += 1
                claims.set(val.sessionKey, val)
                putEnteredResolve?.()
              },
              delete: (key: string) => {
                claims.delete(key)
              },
            }),
          }
          return tx
        },
      }

      vi.stubGlobal('indexedDB', {
        open: () => {
          openCount += 1
          const req: {
            result: typeof mockDb
            onsuccess: null | (() => void)
            onerror: null | (() => void)
            onupgradeneeded: null | (() => void)
            onblocked: null | (() => void)
          } = {
            result: mockDb,
            onsuccess: null,
            onerror: null,
            onupgradeneeded: null,
            onblocked: null,
          }
          if (pauseOpen) {
            pauseOpen = false
            openEnteredResolve?.()
            void openReleasePromise.then(() => req.onsuccess?.())
          } else {
            queueMicrotask(() => req.onsuccess?.())
          }
          return req
        },
      })

      return {
        claims,
        getOpenCount: () => openCount,
        getPutCount: () => putCount,
        armPauseOnOpen: () => {
          resetGates()
          pauseOpen = true
        },
        waitForOpenEntered: () => openEnteredPromise,
        releaseOpen: () => openReleaseResolve?.(),
        armPauseAfterPut: () => {
          resetGates()
          pauseCommitAfterPut = true
        },
        waitForPutEntered: () => putEnteredPromise,
        releaseCommitAfterPut: () => commitReleaseResolve?.(),
        armPauseAfterLosingGet: () => {
          resetGates()
          pauseCommitAfterGet = true
        },
        waitForLosingGetEntered: () => getEnteredPromise,
        releaseLosingGetCommit: () => getCommitReleaseResolve?.(),
      }
    }

    // 1) Sibling completes same-session refresh while paused at BOTH open() AND post-put pre-oncomplete.
    for (const stage of ['open', 'post-put'] as const) {
      localStorage.clear()
      const idb = installControlledIndexedDb()
      const sid = `session-idb-sibling-${stage}`
      const oldToken = createAccessToken(userA.id, sid, -10)
      const siblingToken = createAccessToken(userA.id, sid, 300)
      establishSession(userA, oldToken)
      const ctx = getAuthSessionContext(useAuthStore.getState())!

      if (stage === 'open') idb.armPauseOnOpen()
      else idb.armPauseAfterPut()

      const post = vi.spyOn(axios, 'post')
      const pending = refreshAccessToken(oldToken, ctx)

      if (stage === 'open') {
        await idb.waitForOpenEntered()
        expect(idb.getOpenCount()).toBe(1)
      } else {
        await idb.waitForPutEntered()
        expect(idb.getPutCount()).toBe(1)
      }

      // Mutate monexus-auth AFTER confirming execution actually entered the IndexedDB window.
      localStorage.setItem('monexus-auth', JSON.stringify({
        state: {
          user: userA,
          isLoggedIn: true,
          accessToken: siblingToken,
          sessionId: sid,
          lastCompletedRefreshAttemptId: `attempt-sibling-${stage}`,
        },
        version: 0,
      }))

      if (stage === 'open') idb.releaseOpen()
      else idb.releaseCommitAfterPut()

      await expect(pending, stage).resolves.toBe(siblingToken)
      expect(post, stage).not.toHaveBeenCalled()
      expect(readPendingAuthRefresh(), stage).toBeNull()
      expect(idb.claims.get(`${userA.id}:${sid}`), stage).toBeUndefined()
      expect(useAuthStore.getState().accessToken, stage).toBe(siblingToken)
      post.mockRestore()
    }

    // 2) Sibling replaces identity with User B + claims User B's refresh at BOTH open() AND post-put boundaries.
    for (const stage of ['open', 'post-put'] as const) {
      localStorage.clear()
      const idb = installControlledIndexedDb()
      const sidA = `session-idb-switch-a-${stage}`
      const sidB = `session-idb-switch-b-${stage}`
      const tokenA = createAccessToken(userA.id, sidA, -10)
      const tokenB = createAccessToken(userB.id, sidB, 300)
      establishSession(userA, tokenA)
      const ctxA = getAuthSessionContext(useAuthStore.getState())!

      if (stage === 'open') idb.armPauseOnOpen()
      else idb.armPauseAfterPut()

      const post = vi.spyOn(axios, 'post')
      const pending = refreshAccessToken(tokenA, ctxA)

      if (stage === 'open') {
        await idb.waitForOpenEntered()
        expect(idb.getOpenCount()).toBe(1)
      } else {
        await idb.waitForPutEntered()
        expect(idb.getPutCount()).toBe(1)
      }

      localStorage.setItem('monexus-auth', JSON.stringify({
        state: {
          user: userB,
          isLoggedIn: true,
          accessToken: tokenB,
          sessionId: sidB,
          lastCompletedRefreshAttemptId: null,
        },
        version: 0,
      }))
      const markerB = beginPendingAuthRefresh({ userId: userB.id, sessionId: sidB })!

      if (stage === 'open') idb.releaseOpen()
      else idb.releaseCommitAfterPut()

      await expect(pending, stage).rejects.toBeInstanceOf(AuthSessionChangedError)
      expect(post, stage).not.toHaveBeenCalled()
      expect(readPendingAuthRefresh()?.attemptId, stage).toBe(markerB.attemptId)
      expect(readPendingAuthRefresh()?.userId, stage).toBe(userB.id)
      expect(idb.claims.get(`${userA.id}:${sidA}`), stage).toBeUndefined()
      post.mockRestore()
    }

    // 3) R3-02: pending key becomes corrupted (`""`) during IDB open() OR after put() pre-commit -> MUST fail closed (0 POSTs, corrupted key preserved, IDB claim released).
    for (const stage of ['open', 'post-put'] as const) {
      localStorage.clear()
      const idb = installControlledIndexedDb()
      const sid = `session-idb-corrupt-${stage}`
      const token = createAccessToken(userA.id, sid, -10)
      establishSession(userA, token)
      const ctx = getAuthSessionContext(useAuthStore.getState())!

      if (stage === 'open') idb.armPauseOnOpen()
      else idb.armPauseAfterPut()

      const post = vi.spyOn(axios, 'post')
      const pending = refreshAccessToken(token, ctx)

      if (stage === 'open') {
        await idb.waitForOpenEntered()
        expect(idb.getOpenCount()).toBe(1)
      } else {
        await idb.waitForPutEntered()
        expect(idb.getPutCount()).toBe(1)
      }

      localStorage.setItem(PENDING_AUTH_REFRESH_KEY, '')

      if (stage === 'open') idb.releaseOpen()
      else idb.releaseCommitAfterPut()

      await expect(pending, stage).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(post, stage).not.toHaveBeenCalled()
      expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY), stage).toBe('')
      expect(idb.claims.get(`${userA.id}:${sid}`), stage).toBeUndefined()
      post.mockRestore()
    }

    // 4) R3-01: Late losing IndexedDB claim after owner cleared on HTTP 429 MUST NOT resurrect the cleared localStorage marker.
    localStorage.clear()
    const idb429 = installControlledIndexedDb()
    const sid429 = 'session-idb-429-resurrect'
    const token429 = createAccessToken(userA.id, sid429, -10)
    const rotated429 = createAccessToken(userA.id, sid429, 300)
    establishSession(userA, token429)
    const ctx429 = getAuthSessionContext(useAuthStore.getState())!

    // Tab A won claim X in IndexedDB; Tab B enters IDB while localStorage was empty, reads existing X, and pauses before oncomplete.
    const tabAClaim = {
      sessionKey: `${userA.id}:${sid429}`,
      version: 1 as const,
      attemptId: 'attempt-tab-a-429',
      userId: userA.id,
      sessionId: sid429,
      startedAt: Date.now(),
      phase: 'pending' as const,
    }
    idb429.claims.set(tabAClaim.sessionKey, tabAClaim)
    idb429.armPauseAfterLosingGet()

    const post429 = vi.spyOn(axios, 'post')
    const tabBAttempt = refreshAccessToken(token429, ctx429)
    await idb429.waitForLosingGetEntered()

    // Before Tab B processes its losing transaction completion, Tab A gets HTTP 429 and clears both localStorage & IDB.
    localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
    idb429.claims.delete(tabAClaim.sessionKey)

    idb429.releaseLosingGetCommit()
    await expect(tabBAttempt).rejects.toBeInstanceOf(AuthRefreshUncertainError)
    // Tab B MUST NOT resurrect Tab A's dead pending marker in localStorage!
    expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBeNull()
    expect(idb429.claims.get(tabAClaim.sessionKey)).toBeUndefined()

    // Next independent refresh succeeds cleanly with 1 POST.
    post429.mockResolvedValueOnce({ data: { accessToken: rotated429 } } as never)
    await expect(refreshAccessToken(token429, ctx429)).resolves.toBe(rotated429)
    expect(post429).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBeNull()
    expect(idb429.claims.get(tabAClaim.sessionKey)).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('suppresses release & keeps localStorage intact when 429 IDB cleanup fails, retains recovery across aborted replacement tx, and recovers on healthy commit (R4-02 / R5-01 / R5-02)', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })

    const claims = new Map<string, unknown>()
    let failNextOpen = false
    let abortNextPut = false
    const mockDb = {
      objectStoreNames: { contains: (name: string) => name === 'claims' },
      createObjectStore: () => ({}),
      close: () => {},
      transaction: () => {
        const snapshot = new Map(claims)
        let aborted = false
        const tx = {
          oncomplete: null as null | (() => void),
          onerror: null as null | (() => void),
          onabort: null as null | (() => void),
          abort: () => {
            aborted = true
            claims.clear()
            for (const [k, v] of snapshot.entries()) claims.set(k, v)
          },
          objectStore: () => ({
            get: (key: string) => {
              const req: { result?: unknown; onsuccess: null | (() => void); onerror: null | (() => void) } = {
                onsuccess: null,
                onerror: null,
              }
              queueMicrotask(() => {
                req.result = claims.get(key)
                req.onsuccess?.()
                queueMicrotask(() => {
                  if (aborted) {
                    tx.onabort?.()
                  } else {
                    tx.oncomplete?.()
                  }
                })
              })
              return req
            },
            put: (val: { sessionKey: string }) => {
              if (abortNextPut) {
                abortNextPut = false
                aborted = true
                // Simulate IDB transaction rollback after put() and before oncomplete().
                claims.clear()
                for (const [k, v] of snapshot.entries()) claims.set(k, v)
                return
              }
              claims.set(val.sessionKey, val)
            },
            delete: (key: string) => {
              claims.delete(key)
            },
          }),
        }
        return tx
      },
    }
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req: {
          result: typeof mockDb
          onsuccess: null | (() => void)
          onerror: null | (() => void)
          onupgradeneeded: null | (() => void)
          onblocked: null | (() => void)
        } = {
          result: mockDb,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        }
        if (failNextOpen) {
          failNextOpen = false
          queueMicrotask(() => req.onerror?.())
        } else {
          queueMicrotask(() => req.onsuccess?.())
        }
        return req
      },
    })

    const releasedEvents: unknown[] = []
    const onReleased = (e: Event) => { releasedEvents.push((e as CustomEvent).detail) }
    window.addEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleased)

    try {
      const sid = 'session-r402-idb-fail'
      const oldToken = createAccessToken(userA.id, sid, -10)
      const freshToken = createAccessToken(userA.id, sid, 300)
      establishSession(userA, oldToken)
      const ctx = getAuthSessionContext(useAuthStore.getState())!

      const rateLimited = Object.assign(new Error('429'), {
        isAxiosError: true,
        response: { status: 429 },
      })
      const post = vi.spyOn(axios, 'post').mockImplementationOnce(async () => {
        // Inject a transient IndexedDB open failure right before 429 cleanup runs.
        failNextOpen = true
        throw rateLimited
      })

      await expect(refreshAccessToken(oldToken, ctx)).rejects.toBe(rateLimited)
      // R5-01: Neither explicit release NOR localStorage removal may occur while IDB still holds X.
      expect(releasedEvents).toHaveLength(0)
      expect(claims.size).toBe(1)
      const persistedAfterFail = localStorage.getItem(PENDING_AUTH_REFRESH_KEY)
      expect(persistedAfterFail).not.toBeNull()
      const deadAttemptId = (JSON.parse(persistedAfterFail!) as { attemptId: string }).attemptId

      // R5-02: Replacement transaction aborts after put() and before oncomplete() ->
      // IDB rolls back to X, recovery eligibility MUST NOT be consumed, 0 extra POSTs.
      abortNextPut = true
      await expect(refreshAccessToken(oldToken, ctx)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(post).toHaveBeenCalledTimes(1)
      expect(releasedEvents).toHaveLength(0)
      expect(claims.size).toBe(1)
      expect((claims.get(`${userA.id}:${sid}`) as { attemptId: string }).attemptId).toBe(deadAttemptId)

      // Third attempt with healthy IDB atomically replaces dead X, publishes X's release
      // only after commit, and completes cleanly.
      post.mockResolvedValueOnce({ data: { accessToken: freshToken } } as never)
      await expect(refreshAccessToken(oldToken, ctx)).resolves.toBe(freshToken)
      expect(post).toHaveBeenCalledTimes(2)
      expect(releasedEvents).toEqual([{ identity: { userId: userA.id, sessionId: sid }, attemptId: deadAttemptId }])
      expect(claims.size).toBe(0)
      expect(localStorage.getItem(PENDING_AUTH_REFRESH_KEY)).toBeNull()

      // Control: an unknown 500 failure is NEVER recorded as non-rotated and stays blocked.
      const sid500 = 'session-r402-500-stays-blocked'
      const tok500 = createAccessToken(userA.id, sid500, -10)
      establishSession(userA, tok500)
      const ctx500 = getAuthSessionContext(useAuthStore.getState())!
      const serverErr = Object.assign(new Error('500'), { isAxiosError: true, response: { status: 500 } })
      post.mockRejectedValueOnce(serverErr)
      await expect(refreshAccessToken(tok500, ctx500)).rejects.toBe(serverErr)
      localStorage.removeItem(PENDING_AUTH_REFRESH_KEY)
      await expect(refreshAccessToken(tok500, ctx500)).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(post).toHaveBeenCalledTimes(3)
    } finally {
      window.removeEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleased)
      vi.unstubAllGlobals()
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
