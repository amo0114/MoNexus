import { describe, expect, it } from 'vitest'
import { hasPendingProtectedReturn, isReauthNavigationState, resolvePostAuthDestination } from './authNavigation'
import { stashMerchantSupportInviteToken } from '../utils/merchantSupportInviteHandoff'

const authState = {
  isLoggedIn: true,
  user: { id: 42 },
  accessToken: 'legacy-token',
  sessionId: 'sid-42',
  authEpoch: 3,
}

const SAMPLE_ORDER_GUID = '11111111-2222-4333-8444-555555555555'
const OTHER_ORDER_GUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('authNavigation helpers', () => {
  it('enforces returnToUserId ownership and rejects off-site/protocol-relative URLs', () => {
    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams('returnTo=//evil.example/phish'),
        navState: { returnTo: 'https://evil.example/steal' },
        profileId: 42,
        authState,
      }),
    ).toEqual({ to: '/', state: undefined })

    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams(),
        navState: { returnTo: '/support/TK-100', returnToUserId: 99 },
        profileId: 42,
        authState,
      }),
    ).toEqual({ to: '/', state: undefined })

    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams(),
        navState: { returnTo: '/support/TK-100', returnToUserId: 42 },
        profileId: 42,
        authState,
      }),
    ).toEqual({ to: '/support/TK-100', state: undefined })
  })

  it('forwards inviteHandoffId only for /merchant-support/join and resumeRechargeOrderId only when query matches', () => {
    const handoffId = stashMerchantSupportInviteToken('a'.repeat(64))
    expect(handoffId).toBeTruthy()
    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams(),
        navState: { returnTo: '/merchant-support/join', inviteHandoffId: handoffId },
        profileId: 42,
        authState,
      }),
    ).toEqual({
      to: '/merchant-support/join',
      state: { inviteHandoffId: handoffId },
    })

    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams(),
        navState: { returnTo: `/recharge?order=${SAMPLE_ORDER_GUID}`, resumeRechargeOrderId: SAMPLE_ORDER_GUID },
        profileId: 42,
        authState,
      }),
    ).toEqual({
      to: `/recharge?order=${SAMPLE_ORDER_GUID}`,
      state: { resumeRechargeOrderId: SAMPLE_ORDER_GUID },
    })

    expect(
      resolvePostAuthDestination({
        searchParams: new URLSearchParams(),
        navState: { returnTo: `/recharge?order=${OTHER_ORDER_GUID}`, resumeRechargeOrderId: SAMPLE_ORDER_GUID },
        profileId: 42,
        authState,
      }),
    ).toEqual({
      to: `/recharge?order=${OTHER_ORDER_GUID}`,
      state: undefined,
    })
  })

  it('detects reauth and pending protected return flags', () => {
    expect(isReauthNavigationState({ reauth: true })).toBe(true)
    expect(isReauthNavigationState({ reauth: false })).toBe(false)
    expect(hasPendingProtectedReturn(new URLSearchParams('returnTo=/product/12'), null)).toBe(true)
    expect(hasPendingProtectedReturn(new URLSearchParams(), { returnTo: '/orders' })).toBe(true)
    expect(hasPendingProtectedReturn(new URLSearchParams(), null)).toBe(false)
  })
})
