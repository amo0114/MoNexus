import api from './client'
import { useAuthStore } from '../stores/authStore'
import { AuthUser, UserRole } from '../types/merchant'
import { refreshAccessToken } from './authRefresh'
import type { LegalRequirement } from './legal'
import { supportsCrossTabAuthLock, withAuthCookieMutationLock } from './authCookieLock'
import { broadcastAuthSessionChange } from '../auth/sessionStorageSync'
import { generateAuthCorrelationId } from '../auth/correlationId'
import {
  beginPendingAuthSessionCommit,
  isPendingAuthSessionCommitCurrent,
  readPendingAuthSessionCommit,
  type PendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  clearPendingAuthRefreshForSession,
} from '../auth/pendingAuthRefresh'
import {
  AuthSessionChangedError,
  getAuthSessionContext,
  matchesAuthSessionContext,
  readAccessTokenIdentity,
  readPersistedAuthIdentity,
  type AuthSessionContext,
} from '../auth/sessionContext'

export { refreshAccessToken }

export type AuthenticatedAuthResponse = {
  user: Pick<AuthUser, 'id' | 'email' | 'nickname' | 'avatarUrl' | 'role' | 'status' | 'points' | 'emailVerified'>
  accessToken: string
}

/** The only browser-safe portion of the public registration protection state. */
export type RegistrationChallenge =
  | { provider: 'altcha'; challengeUrl: string }
  | { provider: 'turnstile'; siteKey: string }

export type HumanVerificationProof = {
  provider: 'altcha' | 'turnstile'
  payload: string
}

export type AltchaChallenge = {
  algorithm: 'SHA-256'
  challenge: string
  maxnumber: number
  salt: string
  signature: string
}

export type RegistrationStatus = {
  registrationEnabled: boolean
  registrationAvailable: boolean
  challenge: RegistrationChallenge | null
  inviteRequired: boolean
  /** SPEC-LEGAL-001：注册必须确认的协议版本（法律页面关闭 = null，隐藏勾选区）。 */
  legalRequirement: LegalRequirement | null
}

export type RegisterStartResponse = {
  status: 'verification_required'
  message: string
}

export type RegisterInspectResponse = {
  maskedEmail: string
  hasInviteCode: boolean
  expiresAt: string
}

export type MfaLoginChallenge = {
  status: 'mfa_enrollment_required' | 'mfa_required'
  challengeId: string
  expiresAt: string
}

export type LoginResponse = AuthenticatedAuthResponse | MfaLoginChallenge
export type AuthenticatedSessionHandler = (
  accessToken: string,
  commitProof: PendingAuthSessionCommit,
) => Promise<void>

export type MfaEnrollmentStartResponse = {
  provisioningUri: string
  manualKey: string
  expiresAt: string
}

export type MfaEnrollmentConfirmResponse = AuthenticatedAuthResponse & {
  recoveryCodes: string[]
}

export type MfaVerifyResponse = AuthenticatedAuthResponse & {
  recoveryCodeRemaining?: number
}

export type ActiveSessionSummary = {
  sessionId: string
  deviceLabel: string
  ipHint: string
  sessionStartedAt: string
  lastUsedAt: string
  current: boolean
}

function preAuthRequestConfig() {
  return { skipAuthRefresh: true }
}

function assertAuthEpochCurrent(expectedAuthEpoch?: number): void {
  if (
    expectedAuthEpoch !== undefined
    && useAuthStore.getState().authEpoch !== expectedAuthEpoch
  ) {
    throw new AuthSessionChangedError()
  }
}

export function isMfaLoginChallenge(response: LoginResponse): response is MfaLoginChallenge {
  return 'status' in response
}

export async function loginWithPassword(
  payload: {
    email: string
    password: string
    humanVerification?: { provider: 'altcha' | 'turnstile'; payload: string }
  },
  expectedAuthEpoch: number,
  onAuthenticated: AuthenticatedSessionHandler,
): Promise<LoginResponse> {
  return withAuthCookieMutationLock(async () => {
    assertAuthEpochCurrent(expectedAuthEpoch)
    // Pre-generate before POST so missing Web Crypto fails closed before any
    // server-side login/cookie mutation occurs, without writing shared markers early.
    const transitionId = generateAuthCorrelationId('tx')
    const { data } = await api.post<LoginResponse>('/auth/login', payload, preAuthRequestConfig())
    assertAuthEpochCurrent(expectedAuthEpoch)
    if (!isMfaLoginChallenge(data)) {
      const identity = readAccessTokenIdentity(data.accessToken)
      if (!identity) throw new AuthSessionChangedError()
      const commitProof = beginPendingAuthSessionCommit(data.accessToken, transitionId)
      broadcastAuthSessionChange({ userId: identity.userId, sessionId: identity.sessionId })
      await onAuthenticated(data.accessToken, commitProof)
    }
    return data
  })
}

export async function getLoginVerification(): Promise<RegistrationChallenge | null> {
  const { data } = await api.get<{ challenge: RegistrationChallenge | null }>('/auth/login-verification', preAuthRequestConfig())
  return data.challenge
}

export async function getForgotPasswordVerification(): Promise<RegistrationChallenge | null> {
  const { data } = await api.get<{ challenge: RegistrationChallenge | null }>(
    '/auth/forgot-password-verification',
    preAuthRequestConfig(),
  )
  return data.challenge
}

export async function getRegistrationStatus(): Promise<RegistrationStatus> {
  const { data } = await api.get<RegistrationStatus>('/auth/registration-status', preAuthRequestConfig())
  return data
}

export async function getHumanChallenge(action: 'register' | 'forgot_password' | 'login'): Promise<AltchaChallenge> {
  const { data } = await api.get<AltchaChallenge>('/auth/human-challenge', {
    params: { action },
    ...preAuthRequestConfig(),
  })
  return data
}

export async function startRegistration(payload: {
  email: string
  inviteCode?: string
  humanVerification?: HumanVerificationProof
  turnstileToken?: string
}): Promise<RegisterStartResponse> {
  const { data } = await api.post<RegisterStartResponse>('/auth/register/start', payload, preAuthRequestConfig())
  return data
}

export async function inspectRegistration(token: string): Promise<RegisterInspectResponse> {
  const { data } = await api.post<RegisterInspectResponse>('/auth/register/inspect', { token }, preAuthRequestConfig())
  return data
}

export async function completeRegistration(
  payload: {
    token: string
    password: string
    nickname?: string
    inviteCode?: string | null
    /** SPEC-LEGAL-001: 协议确认 { document: version }，来自 registration-status。 */
    agreements?: Record<string, string>
  },
  expectedAuthEpoch: number,
  onAuthenticated: AuthenticatedSessionHandler,
  options?: { assertBeforeSubmit?: () => void },
): Promise<AuthenticatedAuthResponse> {
  return withAuthCookieMutationLock(async () => {
    assertAuthEpochCurrent(expectedAuthEpoch)
    options?.assertBeforeSubmit?.()
    const transitionId = generateAuthCorrelationId('tx')
    const { data } = await api.post<AuthenticatedAuthResponse>(
      '/auth/register/complete',
      payload,
      preAuthRequestConfig(),
    )
    const identity = readAccessTokenIdentity(data.accessToken)
    if (!identity) throw new AuthSessionChangedError()
    const commitProof = beginPendingAuthSessionCommit(data.accessToken, transitionId)
    broadcastAuthSessionChange({ userId: identity.userId, sessionId: identity.sessionId })
    await onAuthenticated(data.accessToken, commitProof)
    return data
  })
}

export async function startMfaEnrollment(
  challengeId: string,
  expectedAuthEpoch?: number,
): Promise<MfaEnrollmentStartResponse> {
  assertAuthEpochCurrent(expectedAuthEpoch)
  const { data } = await api.post<MfaEnrollmentStartResponse>(
    '/auth/mfa/enrollment/start',
    { challengeId },
    preAuthRequestConfig(),
  )
  assertAuthEpochCurrent(expectedAuthEpoch)
  return data
}

export async function confirmMfaEnrollment(payload: {
  challengeId: string
  code: string
}, expectedAuthEpoch: number, onPendingSession: (
  result: MfaEnrollmentConfirmResponse,
  commitProof: PendingAuthSessionCommit,
) => void): Promise<MfaEnrollmentConfirmResponse> {
  return withAuthCookieMutationLock(async () => {
    assertAuthEpochCurrent(expectedAuthEpoch)
    const transitionId = generateAuthCorrelationId('tx')
    const { data } = await api.post<MfaEnrollmentConfirmResponse>(
      '/auth/mfa/enrollment/confirm',
      payload,
      preAuthRequestConfig(),
    )
    const identity = readAccessTokenIdentity(data.accessToken)
    if (!identity) throw new AuthSessionChangedError()
    const commitProof = beginPendingAuthSessionCommit(data.accessToken, transitionId)
    broadcastAuthSessionChange({ userId: identity.userId, sessionId: identity.sessionId })
    onPendingSession(data, commitProof)
    return data
  })
}

export async function verifyMfaLogin(payload: {
  challengeId: string
  method: 'totp' | 'recovery'
  code: string
}, expectedAuthEpoch: number, onAuthenticated: (
  result: MfaVerifyResponse,
  commitProof: PendingAuthSessionCommit,
) => Promise<void>): Promise<MfaVerifyResponse> {
  return withAuthCookieMutationLock(async () => {
    assertAuthEpochCurrent(expectedAuthEpoch)
    const transitionId = generateAuthCorrelationId('tx')
    const { data } = await api.post<MfaVerifyResponse>('/auth/mfa/verify', payload, preAuthRequestConfig())
    const identity = readAccessTokenIdentity(data.accessToken)
    if (!identity) throw new AuthSessionChangedError()
    const commitProof = beginPendingAuthSessionCommit(data.accessToken, transitionId)
    broadcastAuthSessionChange({ userId: identity.userId, sessionId: identity.sessionId })
    await onAuthenticated(data, commitProof)
    return data
  })
}

export async function finalizePendingAuthSession(
  accessToken: string,
  expectedAuthEpoch: number,
  commitProof: PendingAuthSessionCommit,
  onAuthenticated: AuthenticatedSessionHandler,
): Promise<void> {
  await withAuthCookieMutationLock(async () => {
    assertAuthEpochCurrent(expectedAuthEpoch)
    if (!isPendingAuthSessionCommitCurrent(commitProof, accessToken)) {
      throw new AuthSessionChangedError()
    }
    await onAuthenticated(accessToken, commitProof)
  })
}

function assertTabOwnsSession(authContext: AuthSessionContext): void {
  const currentContext = getAuthSessionContext(useAuthStore.getState())
  if (!matchesAuthSessionContext(authContext, currentContext)) {
    throw new AuthSessionChangedError()
  }

  const pendingAuthSession = readPendingAuthSessionCommit()
  if (
    pendingAuthSession
    && (
      pendingAuthSession.userId !== authContext.userId
      || pendingAuthSession.sessionId !== authContext.sessionId
    )
  ) {
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    throw new AuthSessionChangedError()
  }

  let persistedIdentity: ReturnType<typeof readPersistedAuthIdentity> = null
  try {
    persistedIdentity = readPersistedAuthIdentity(window.localStorage.getItem('monexus-auth'))
  } catch {
    // The server-side expected session check remains authoritative.
  }
  if (
    persistedIdentity
    && (
      persistedIdentity.userId !== authContext.userId
      || persistedIdentity.sessionId !== authContext.sessionId
    )
  ) {
    useAuthStore.getState().invalidateLocalSessionFromAnotherTab()
    throw new AuthSessionChangedError()
  }
}

export async function logoutCurrentSession(expectedContext?: AuthSessionContext): Promise<void> {
  const authContext = expectedContext ?? getAuthSessionContext(useAuthStore.getState())
  if (!authContext) return

  await withAuthCookieMutationLock(async () => {
    assertTabOwnsSession(authContext)
    await api.post('/auth/logout', { expectedSessionId: authContext.sessionId }, preAuthRequestConfig())
    clearPendingAuthRefreshForSession({ userId: authContext.userId, sessionId: authContext.sessionId })
    broadcastAuthSessionChange(null)
  })
}

export async function getMeWithAccessToken(accessToken: string): Promise<AuthUser> {
  const { data } = await api.get<AuthUser>('/auth/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
    skipAuthRefresh: true,
  })
  return data
}

export async function getActiveSessions(): Promise<ActiveSessionSummary[]> {
  const { data } = await api.get<{ items: ActiveSessionSummary[] }>('/auth/sessions')
  return data.items
}

export async function revokeSession(sessionId: string): Promise<void> {
  await api.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`)
}

export async function revokeOtherSessions(): Promise<{ revokedCount: number }> {
  const { data } = await api.post<{ revokedCount: number }>('/auth/sessions/revoke-others')
  return data
}

export async function getMe(): Promise<AuthUser> {
  const { data } = await api.get<AuthUser>('/auth/me')
  return data
}

export async function updateMe(body: { nickname?: string; avatarUrl?: string | null }): Promise<AuthUser> {
  const { data } = await api.patch<AuthUser>('/auth/me', body)
  return data
}

export async function changePassword(
  payload: {
    currentPassword: string
    newPassword: string
  },
  expectedContext?: AuthSessionContext,
): Promise<{ message: string; sessionCleared?: boolean }> {
  const authContext = expectedContext ?? getAuthSessionContext(useAuthStore.getState())
  if (!authContext) throw new AuthSessionChangedError()

  return withAuthCookieMutationLock(async () => {
    assertTabOwnsSession(authContext)
    // Only request server-side cookie clearing when Web Locks serialize
    // same-origin tabs; otherwise a late response could clear a newer login.
    const clearCookie = supportsCrossTabAuthLock()
    // A wrong current password is a business 401; refreshing and replaying would submit it twice.
    const { data } = await api.post<{ message: string }>(
      '/auth/password-change',
      {
        currentPassword: payload.currentPassword,
        newPassword: payload.newPassword,
        expectedSessionId: authContext.sessionId,
        clearCookie,
      },
      preAuthRequestConfig(),
    )

    let sessionCleared = false
    clearPendingAuthRefreshForSession({ userId: authContext.userId, sessionId: authContext.sessionId })
    if (matchesAuthSessionContext(authContext, getAuthSessionContext(useAuthStore.getState()))) {
      useAuthStore.getState().logout(authContext)
      broadcastAuthSessionChange(null)
      sessionCleared = true
    }
    return { ...data, sessionCleared }
  })
}

export function decodeAccessTokenRole(token: string | null): UserRole | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(
      decodeURIComponent(
        atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))
          .split('')
          .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      )
    )
    return (payload?.role as UserRole) ?? null
  } catch {
    return null
  }
}

/**
 * Fetch the user profile and self-heal role-skew between the access token's
 * `role` claim and the server-side role. If they disagree, force a refresh
 * (which mints a new access token with the up-to-date role) and re-fetch /me.
 * One retry max — if it still disagrees or refresh fails, the caller should logout.
 */
export async function fetchMeWithRoleHealing(): Promise<AuthUser> {
  const initialAuthState = useAuthStore.getState()
  const requestContext = getAuthSessionContext(initialAuthState)
  if (!requestContext) throw new AuthSessionChangedError()

  const me = await getMe()
  if (!matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) {
    throw new AuthSessionChangedError()
  }

  const tokenRole = decodeAccessTokenRole(useAuthStore.getState().accessToken)
  if (tokenRole && tokenRole === me.role) return me

  const staleToken = useAuthStore.getState().accessToken
  if (!staleToken) throw new AuthSessionChangedError()
  await refreshAccessToken(staleToken, requestContext)
  if (!matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) {
    throw new AuthSessionChangedError()
  }
  const refreshedProfile = await getMe()
  if (!matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))) {
    throw new AuthSessionChangedError()
  }
  return refreshedProfile
}

// --- Password reset + email verification (P0-D) ---

export async function forgotPassword(payload: {
  email: string
  humanVerification?: HumanVerificationProof
  turnstileToken?: string
}): Promise<{ message: string }> {
  const { data } = await api.post<{ message: string }>('/auth/forgot-password', payload, preAuthRequestConfig())
  return data
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await api.post('/auth/reset-password', { token, password }, preAuthRequestConfig())
}

export async function sendVerificationEmail(): Promise<{ ok: true }> {
  const { data } = await api.post<{ ok: true }>('/auth/send-verification')
  return data
}

export async function verifyEmail(token: string): Promise<{ ok: true }> {
  // A verification credential is deliberately not replayed by the generic
  // refresh interceptor. If the session is no longer valid, the page asks the
  // user to sign in and request a fresh mail instead of retaining the token.
  const { data } = await api.post<{ ok: true }>('/auth/verify-email', { token }, preAuthRequestConfig())
  return data
}
