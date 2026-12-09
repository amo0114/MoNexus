import { describe, expect, it } from 'vitest'
import {
  buildProtectedReturnTo,
  parseSafeProductReturnTo,
  parseSafeProtectedReturnTo,
} from './returnTo'
import {
  clearMerchantSupportInviteToken,
  peekMerchantSupportInviteToken,
  stashMerchantSupportInviteToken,
} from './merchantSupportInviteHandoff'

describe('parseSafeProductReturnTo', () => {
  it('accepts an in-site product path with optional offerId and xboardAccountLinkId', () => {
    expect(parseSafeProductReturnTo('/product/42')).toBe('/product/42')
    expect(parseSafeProductReturnTo('/product/42?offerId=7')).toBe('/product/42?offerId=7')
    expect(parseSafeProductReturnTo('/product/42?offerId=7&xboardAccountLinkId=account-id')).toBe(
      '/product/42?offerId=7&xboardAccountLinkId=account-id',
    )
    expect(parseSafeProductReturnTo('/product/42?xboardAccountLinkId=acc_123')).toBe(
      '/product/42?xboardAccountLinkId=acc_123',
    )
  })

  it('rejects off-site, protocol-relative, duplicate, and encoded traversal targets', () => {
    expect(parseSafeProductReturnTo('https://evil.example/product/1')).toBeNull()
    expect(parseSafeProductReturnTo('//evil.example/product/1')).toBeNull()
    expect(parseSafeProductReturnTo('/\\evil')).toBeNull()
    expect(parseSafeProductReturnTo('/product/12/../admin')).toBeNull()
    expect(parseSafeProductReturnTo('/product/abc')).toBeNull()
    expect(parseSafeProductReturnTo('/product/0')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?offerId=2&offerId=3')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?xboardAccountLinkId=a&xboardAccountLinkId=b')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?xboardAccountLinkId=bad/slash')).toBeNull()
    expect(parseSafeProductReturnTo('/orders')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?offerId=7&next=/admin')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1#token')).toBeNull()
    expect(parseSafeProductReturnTo('%2Fproduct%2F1%2F..%2Fadmin')).toBeNull()
  })
})

describe('parseSafeProtectedReturnTo & buildProtectedReturnTo', () => {
  it('accepts allowlisted protected routes and their valid query parameters', () => {
    expect(parseSafeProtectedReturnTo('/orders?tab=active&focus=42')).toBe('/orders?tab=active&focus=42')
    expect(parseSafeProtectedReturnTo('/orders?focusReview=15')).toBe('/orders?focusReview=15')
    expect(parseSafeProtectedReturnTo('/profile?tab=assets')).toBe('/profile?tab=assets')
    expect(parseSafeProtectedReturnTo('/support/TKT-2026-01')).toBe('/support/TKT-2026-01')
    expect(parseSafeProtectedReturnTo('/support/new?category=recharge')).toBe('/support/new?category=recharge')
    expect(parseSafeProtectedReturnTo('/merchant/orders/123')).toBe('/merchant/orders/123')
    expect(parseSafeProtectedReturnTo('/merchant/reviews?focus=9')).toBe('/merchant/reviews?focus=9')
    expect(parseSafeProtectedReturnTo('/merchant?availabilityProductId=8&offerId=3')).toBe(
      '/merchant?availabilityProductId=8&offerId=3',
    )
    expect(parseSafeProtectedReturnTo('/recharge?order=RCH-100&returnTo=%2Fproduct%2F42%3FofferId%3D7')).toBe(
      '/recharge?order=RCH-100&returnTo=%2Fproduct%2F42%3FofferId%3D7',
    )
  })

  it('rejects unknown paths, disallowed params, hashes, control chars, and traversal', () => {
    expect(parseSafeProtectedReturnTo('https://evil.example/orders')).toBeNull()
    expect(parseSafeProtectedReturnTo('//evil.example/orders')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders#frag')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?tab=unknown')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?next=https://evil.example')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant/does-not-exist')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant/orders/abc')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant-support/join?token=' + 'a'.repeat(64))).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders\n/evil')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders/../admin')).toBeNull()
  })

  it('buildProtectedReturnTo strips sensitive invite token while preserving /merchant-support/join', () => {
    expect(
      buildProtectedReturnTo({ pathname: '/merchant-support/join', search: `?token=${'a'.repeat(64)}` }),
    ).toBe('/merchant-support/join')
    expect(buildProtectedReturnTo({ pathname: '/orders', search: '?tab=delivered&junk=1' })).toBe(
      '/orders?tab=delivered',
    )
    expect(buildProtectedReturnTo({ pathname: '/does-not-exist', search: '?a=1' })).toBeNull()
  })
})

describe('merchantSupportInviteHandoff', () => {
  it('stores valid 64-hex tokens in memory with TTL and clears cleanly', () => {
    const valid = 'a'.repeat(64)
    clearMerchantSupportInviteToken()
    expect(peekMerchantSupportInviteToken()).toBeNull()
    expect(stashMerchantSupportInviteToken('bad-token')).toBe(false)
    expect(peekMerchantSupportInviteToken()).toBeNull()

    expect(stashMerchantSupportInviteToken(valid, 1000)).toBe(true)
    expect(peekMerchantSupportInviteToken(2000)).toBe(valid)
    expect(peekMerchantSupportInviteToken(1000 + 11 * 60 * 1000)).toBeNull()

    stashMerchantSupportInviteToken(valid, 5000)
    clearMerchantSupportInviteToken()
    expect(peekMerchantSupportInviteToken(5001)).toBeNull()
  })
})
