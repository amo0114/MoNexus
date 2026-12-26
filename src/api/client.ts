import axios from 'axios'
import { useAuthStore } from '../stores/authStore'
import {
  invalidateLocalSessionSafely,
  readPersistedAuthSnapshot,
  refreshAccessToken,
} from './authRefresh'
import { showEmailVerificationGuide } from '../lib/emailVerificationGuide'
import {
  AuthRefreshUncertainError,
  clearPendingAuthRefreshForSession,
  hasUncertainAuthRefreshFor,
  notifyAuthRefreshUncertain,
} from '../auth/pendingAuthRefresh'
import {
  accessTokenMatchesSession,
  AuthSessionChangedError,
  getAuthSessionContext,
  getAuthSessionScopeKey,
  hasUnexpiredAccessToken,
  matchesAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'

declare module 'axios' {
  interface AxiosRequestConfig {
    /**
     * Pre-authentication and credential checks must never spend a refresh
     * cookie or replay themselves after their own business-level 401.
     */
    skipAuthRefresh?: boolean
    _retry?: boolean
    _authContext?: AuthSessionContext | null
  }
}

function authorizationHeader(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null

  const record = headers as { Authorization?: unknown; authorization?: unknown; get?: (name: string) => unknown }
  const direct = record.Authorization ?? record.authorization
  if (typeof direct === 'string') return direct

  const fromAxiosHeaders = record.get?.('Authorization')
  return typeof fromAxiosHeaders === 'string' ? fromAxiosHeaders : null
}

const api = axios.create({
  baseURL: '/api',
  timeout: 15000,
  withCredentials: true,
})

// 请求拦截 - 注入 Access Token
api.interceptors.request.use((config) => {
  const authState = useAuthStore.getState()
  const token = authState.accessToken
  if (token && !authorizationHeader(config.headers)) {
    config.headers.Authorization = `Bearer ${token}`
  }
  const authorization = authorizationHeader(config.headers)
  if (authorization === `Bearer ${token}`) {
    config._authContext = getAuthSessionContext(authState)
  }
  return config
})

// 响应拦截 - Token 过期自动续签
api.interceptors.response.use(
  (response) => {
    const requestContext = response.config._authContext
    if (
      requestContext
      && !matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
    ) {
      return Promise.reject(new AuthSessionChangedError())
    }
    return response
  },
  async (error) => {
    const originalRequest = error.config
    // Credential / MFA factor failures are business errors, not expired
    // sessions. They must not rotate a cookie or replay an attempted factor.
    const errorCode = error.response?.data?.error?.code
    if (
      originalRequest?._authContext
      && !matchesAuthSessionContext(
        originalRequest._authContext,
        getAuthSessionContext(useAuthStore.getState()),
      )
    ) {
      return Promise.reject(new AuthSessionChangedError())
    }
    if (errorCode === 'EMAIL_VERIFICATION_REQUIRED') {
      showEmailVerificationGuide()
    }
    if (
      !originalRequest
      || originalRequest.skipAuthRefresh
      || errorCode === 'VERIFICATION_REQUIRED'
      || errorCode === 'VERIFICATION_FAILED'
      || errorCode === 'MFA_VERIFICATION_FAILED'
    ) {
      return Promise.reject(error)
    }

    // Only a request that actually carried an access token is a session 401
    // candidate. Public login/MFA calls opt out above and can never enter the
    // refresh/replay path.
    const authorization = authorizationHeader(originalRequest.headers)
    const hasBearerAccessToken = typeof authorization === 'string' && authorization.startsWith('Bearer ')
    if (error.response?.status === 401 && hasBearerAccessToken && errorCode === 'SESSION_REVOKED') {
      const requestContext = originalRequest._authContext
      if (
        requestContext
        && matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
      ) {
        clearPendingAuthRefreshForSession({
          userId: requestContext.userId,
          sessionId: requestContext.sessionId,
        })
        invalidateLocalSessionSafely(requestContext)
      }
      return Promise.reject(error)
    }

    if (error.response?.status === 401 && hasBearerAccessToken && !originalRequest._retry) {
      originalRequest._retry = true

      try {
        // Compare against the token this request actually carried. A delayed
        // 401 may arrive after another request has already refreshed the
        // store; passing the current token in that case would rotate again.
        const staleToken = typeof authorization === 'string' && authorization.startsWith('Bearer ')
          ? authorization.slice('Bearer '.length)
          : useAuthStore.getState().accessToken
        const requestContext = originalRequest._authContext
        const currentAuthState = useAuthStore.getState()
        const currentContext = getAuthSessionContext(currentAuthState)
        if (!requestContext || !matchesAuthSessionContext(requestContext, currentContext)) {
          return Promise.reject(new AuthSessionChangedError())
        }

        const persisted = readPersistedAuthSnapshot()
        const hasNewerUnexpired = Boolean(
          persisted.available
          && persisted.identity !== null
          && persisted.identity.userId === requestContext.userId
          && persisted.identity.sessionId === requestContext.sessionId
          && persisted.accessToken
          && persisted.accessToken !== staleToken
          && accessTokenMatchesSession(persisted.accessToken, requestContext)
          && hasUnexpiredAccessToken(persisted.accessToken),
        )
        if (!hasNewerUnexpired && hasUncertainAuthRefreshFor(requestContext)) {
          const identity = { userId: requestContext.userId, sessionId: requestContext.sessionId }
          notifyAuthRefreshUncertain(identity)
          return Promise.reject(new AuthRefreshUncertainError(identity))
        }

        const accessToken = await refreshAccessToken(staleToken, requestContext)
        if (!matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) {
          return Promise.reject(new AuthSessionChangedError())
        }
        originalRequest.headers.Authorization = `Bearer ${accessToken}`
        return api(originalRequest)
      } catch (refreshError) {
        // Do not turn a transient or uncertain refresh failure (429, timeout,
        // 5xx, AUTH_REFRESH_UNCERTAIN) into a client-side logout or fake 401.
        return Promise.reject(refreshError)
      }
    }
    return Promise.reject(error)
  }
)

/**
 * Sends a fire-and-forget authenticated JSON POST with `keepalive: true` (e.g. on `pagehide`).
 * Strictly verifies that the live auth store still matches `expectedSessionKey` and uses the
 * captured token rather than borrowing a newly logged-in account's token.
 */
export function sendAuthedKeepalivePost(
  path: string,
  body: Record<string, unknown>,
  expectedSessionKey: string | null,
  capturedToken: string | null,
): boolean {
  if (!expectedSessionKey || !capturedToken) return false
  if (getAuthSessionScopeKey(useAuthStore.getState()) !== expectedSessionKey) return false
  if (typeof fetch !== 'function') return false
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  try {
    void fetch(`/api${normalizedPath}`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${capturedToken}`,
      },
      body: JSON.stringify(body),
    }).catch(() => undefined)
    return true
  } catch {
    return false
  }
}

export default api
