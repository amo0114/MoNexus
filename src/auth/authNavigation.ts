import { getAuthSessionScopeKey, type AuthSessionScopeSnapshot } from './sessionContext'
import { bindMerchantSupportInviteHandoffSession } from '../utils/merchantSupportInviteHandoff'
import { parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'

export interface AuthNavigationState {
  returnTo?: unknown
  returnToUserId?: unknown
  inviteHandoffId?: unknown
  resumeRechargeOrderId?: unknown
  reauth?: unknown
}

export interface PostAuthDestination {
  to: string
  state?: Record<string, string>
}

export function isReauthNavigationState(navState: AuthNavigationState | null | undefined): boolean {
  return navState?.reauth === true
}

export function hasPendingProtectedReturn(
  searchParams: URLSearchParams,
  navState: AuthNavigationState | null | undefined,
): boolean {
  const queryReturnTo = parseSafeProductReturnTo(searchParams.get('returnTo'))
  const stateReturnTo = parseSafeProtectedReturnTo(navState?.returnTo)
  const inviteHandoffId = typeof navState?.inviteHandoffId === 'string' && navState.inviteHandoffId.length > 0
  const resumeRechargeOrderId = typeof navState?.resumeRechargeOrderId === 'string' && navState.resumeRechargeOrderId.length > 0
  return Boolean(queryReturnTo || stateReturnTo || inviteHandoffId || resumeRechargeOrderId)
}

/**
 * Resolves the post-authentication destination uniformly across password login,
 * MFA completion, and already-logged-in redirect on `/login` or `/register`.
 * Enforces `returnToUserId` ownership, binds `inviteHandoffId` only when the
 * target matches `/merchant-support/join` with a valid session scope, and only
 * forwards `resumeRechargeOrderId` when it matches the `/recharge?order=...`
 * query parameter.
 */
export function resolvePostAuthDestination(input: {
  searchParams: URLSearchParams
  navState: AuthNavigationState | null | undefined
  profileId: number
  authState: AuthSessionScopeSnapshot
}): PostAuthDestination {
  const { searchParams, navState, profileId, authState } = input
  const queryReturnTo = parseSafeProductReturnTo(searchParams.get('returnTo'))
  const stateReturnTo = parseSafeProtectedReturnTo(navState?.returnTo)
  const returnToUserId = typeof navState?.returnToUserId === 'number' && Number.isSafeInteger(navState.returnToUserId)
    ? navState.returnToUserId
    : null
  const inviteHandoffId = typeof navState?.inviteHandoffId === 'string' ? navState.inviteHandoffId : null
  const resumeRechargeOrderId = typeof navState?.resumeRechargeOrderId === 'string' ? navState.resumeRechargeOrderId : null

  const candidateReturnTo = queryReturnTo ?? stateReturnTo ?? '/'
  const effectiveReturnTo =
    !queryReturnTo && returnToUserId !== null && profileId !== returnToUserId
      ? '/'
      : candidateReturnTo

  const forwardState: Record<string, string> = {}
  if (effectiveReturnTo === '/merchant-support/join' && inviteHandoffId) {
    const sessionScope = getAuthSessionScopeKey(authState)
    if (bindMerchantSupportInviteHandoffSession(inviteHandoffId, sessionScope)) {
      forwardState.inviteHandoffId = inviteHandoffId
    }
  }
  if (resumeRechargeOrderId && effectiveReturnTo.startsWith('/recharge')) {
    try {
      const targetOrder = new URL(effectiveReturnTo, 'https://monexus.invalid').searchParams.get('order')
      if (targetOrder === resumeRechargeOrderId) {
        forwardState.resumeRechargeOrderId = resumeRechargeOrderId
      }
    } catch {
      // Ignore malformed URL
    }
  }

  return {
    to: effectiveReturnTo,
    state: Object.keys(forwardState).length > 0 ? forwardState : undefined,
  }
}
