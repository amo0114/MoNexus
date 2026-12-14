import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import api from './client'
import { useAuthStore } from '../stores/authStore'
import { beginPendingAuthSessionCommit } from '../auth/pendingAuthSession'
import {
  AUTH_REFRESH_UNCERTAIN_EVENT,
  AuthRefreshUncertainError,
  beginPendingAuthRefresh,
  markAuthRefreshUncertain,
} from '../auth/pendingAuthRefresh'

function createAccessToken(userId: number, sessionId: string, expirationOffsetSeconds = 60): string {
  const payload = {
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + expirationOffsetSeconds,
  }
  const encodedPayload = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${encodedPayload}.c2lnbmF0dXJl`
}

const userA = {
  id: 801,
  email: 'client-a@example.test',
  role: 'user' as const,
  status: '正常',
  points: 0,
  merchant: null,
}

function establishSession(token: string) {
  const authEpoch = useAuthStore.getState().beginIdentityTransition()
  const ok = useAuthStore.getState().login(userA, token, authEpoch, beginPendingAuthSessionCommit(token))
  if (!ok) throw new Error('Expected session login')
}

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const originalAdapter = api.defaults.adapter

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    lastCompletedRefreshAttemptId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, _opts: unknown, cb: () => Promise<unknown>) => cb(),
    },
  })
})

afterEach(() => {
  api.defaults.adapter = originalAdapter
  if (originalLocks) {
    Object.defineProperty(navigator, 'locks', originalLocks)
  } else {
    Reflect.deleteProperty(navigator, 'locks')
  }
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('api client 401 interceptor guards', () => {
  it.each(['VERIFICATION_REQUIRED', 'VERIFICATION_FAILED', 'MFA_VERIFICATION_FAILED'] as const)(
    'does not refresh or replay business 401 error %s',
    async (code) => {
      const token = createAccessToken(userA.id, 'session-biz')
      establishSession(token)
      const refreshPost = vi.spyOn(axios, 'post')
      api.defaults.adapter = vi.fn(async (config) => {
        throw Object.assign(new Error('business 401'), {
          isAxiosError: true,
          config,
          response: { status: 401, data: { error: { code, message: 'denied' } } },
        })
      })

      await expect(api.post('/orders', {})).rejects.toMatchObject({
        response: { status: 401, data: { error: { code } } },
      })
      expect(refreshPost).not.toHaveBeenCalled()
      expect(useAuthStore.getState().isLoggedIn).toBe(true)
    },
  )

  it('terminates local session cleanly on explicit SESSION_REVOKED without sending refresh', async () => {
    const token = createAccessToken(userA.id, 'session-revoked')
    establishSession(token)
    const refreshPost = vi.spyOn(axios, 'post')
    api.defaults.adapter = vi.fn(async (config) => {
      throw Object.assign(new Error('session revoked'), {
        isAxiosError: true,
        config,
        response: { status: 401, data: { error: { code: 'SESSION_REVOKED', message: 'revoked' } } },
      })
    })

    await expect(api.get('/auth/me')).rejects.toMatchObject({
      response: { status: 401, data: { error: { code: 'SESSION_REVOKED' } } },
    })
    expect(refreshPost).not.toHaveBeenCalled()
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
  })

  it('rejects with AuthRefreshUncertainError without calling /api/auth/refresh or auto-logging out', async () => {
    const token = createAccessToken(userA.id, 'session-uncertain', -10)
    establishSession(token)
    const pending = beginPendingAuthRefresh({ userId: userA.id, sessionId: 'session-uncertain' })!
    markAuthRefreshUncertain(pending)

    const refreshPost = vi.spyOn(axios, 'post')
    const events: Event[] = []
    const onEvent = (event: Event) => events.push(event)
    window.addEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onEvent)

    api.defaults.adapter = vi.fn(async (config) => {
      throw Object.assign(new Error('expired'), {
        isAxiosError: true,
        config,
        response: { status: 401, data: { error: { code: 'UNAUTHORIZED' } } },
      })
    })

    try {
      await expect(api.get('/auth/me')).rejects.toBeInstanceOf(AuthRefreshUncertainError)
      expect(refreshPost).not.toHaveBeenCalled()
      expect(useAuthStore.getState().isLoggedIn).toBe(true)
      expect(events).toHaveLength(1)
    } finally {
      window.removeEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onEvent)
    }
  })

  it('reuses a newer already-rotated token on a delayed 401 without rotating again', async () => {
    const staleToken = createAccessToken(userA.id, 'session-delayed', -5)
    const freshToken = createAccessToken(userA.id, 'session-delayed', 300)
    establishSession(staleToken)
    const refreshPost = vi.spyOn(axios, 'post')

    let callCount = 0
    api.defaults.adapter = vi.fn(async (config) => {
      callCount += 1
      if (callCount === 1) {
        // Simulate another request finishing rotation while this request was in flight.
        const context = {
          userId: userA.id,
          sessionId: 'session-delayed',
          authEpoch: useAuthStore.getState().authEpoch,
        }
        useAuthStore.getState().setAccessTokenForSession(freshToken, context, 'attempt-already-done')
        throw Object.assign(new Error('delayed 401'), {
          isAxiosError: true,
          config,
          response: { status: 401, data: { error: { code: 'UNAUTHORIZED' } } },
        })
      }
      expect(config.headers?.Authorization).toBe(`Bearer ${freshToken}`)
      return {
        data: { ok: true },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    })

    const res = await api.get('/orders/attention-count')
    expect(res.data).toEqual({ ok: true })
    expect(callCount).toBe(2)
    expect(refreshPost).not.toHaveBeenCalled()
  })
})
