import { describe, expect, it } from 'vitest'
import {
  buildProtectedReturnTo,
  extractRechargeResumeOrderId,
  parseSafeProductReturnTo,
  parseSafeProtectedReturnTo,
} from './returnTo'
import {
  bindMerchantSupportInviteHandoffSession,
  clearMerchantSupportInviteToken,
  peekMerchantSupportInviteToken,
  readMerchantSupportInviteHandoff,
  stashMerchantSupportInviteToken,
} from './merchantSupportInviteHandoff'

const VALID_GUID = '11111111-2222-4333-8444-555555555555'

describe('parseSafeProductReturnTo', () => {
  it('accepts an in-site product path with optional offerId and GUID xboardAccountLinkId', () => {
    expect(parseSafeProductReturnTo('/product/42')).toBe('/product/42')
    expect(parseSafeProductReturnTo('/product/42?offerId=7')).toBe('/product/42?offerId=7')
    expect(parseSafeProductReturnTo(`/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`)).toBe(
      `/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`,
    )
    expect(parseSafeProductReturnTo(`/Product/42?xboardAccountLinkId=${VALID_GUID}`)).toBe(
      `/product/42?xboardAccountLinkId=${VALID_GUID}`,
    )
  })

  it('rejects off-site, protocol-relative, duplicate, out-of-range, non-GUID, and encoded traversal targets', () => {
    expect(parseSafeProductReturnTo('https://evil.example/product/1')).toBeNull()
    expect(parseSafeProductReturnTo('//evil.example/product/1')).toBeNull()
    expect(parseSafeProductReturnTo('/\\evil')).toBeNull()
    expect(parseSafeProductReturnTo('/product/12/../admin')).toBeNull()
    expect(parseSafeProductReturnTo('/product/abc')).toBeNull()
    expect(parseSafeProductReturnTo('/product/0')).toBeNull()
    expect(parseSafeProductReturnTo('/product/9007199254740993')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?offerId=2&offerId=3')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?offerId=9007199254740993')).toBeNull()
    expect(parseSafeProductReturnTo(`/product/1?xboardAccountLinkId=${VALID_GUID}&xboardAccountLinkId=${VALID_GUID}`)).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?xboardAccountLinkId=not-a-guid')).toBeNull()
    expect(parseSafeProductReturnTo('/orders')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1?offerId=7&next=/admin')).toBeNull()
    expect(parseSafeProductReturnTo('/product/1#token')).toBeNull()
    expect(parseSafeProductReturnTo('%2Fproduct%2F1%2F..%2Fadmin')).toBeNull()
  })
})

describe('parseSafeProtectedReturnTo & buildProtectedReturnTo', () => {
  it('accepts allowlisted protected routes with case-insensitive matching and real business params', () => {
    expect(parseSafeProtectedReturnTo('/Orders/?tab=active&focus=42')).toBe('/orders?tab=active&focus=42')
    expect(parseSafeProtectedReturnTo('/orders?tab=pendingReview')).toBe('/orders?tab=pendingReview')
    expect(parseSafeProtectedReturnTo('/orders?focusReview=15')).toBe('/orders?focusReview=15')
    expect(parseSafeProtectedReturnTo('/profile?tab=assets')).toBe('/profile?tab=assets')
    expect(parseSafeProtectedReturnTo('/support/TKT-2026-01')).toBe('/support/TKT-2026-01')
    expect(parseSafeProtectedReturnTo('/support/new?category=recharge')).toBe('/support/new?category=recharge')
    expect(parseSafeProtectedReturnTo('/support/new?to=merchant&orderId=42')).toBe('/support/new?to=merchant&orderId=42')
    expect(parseSafeProtectedReturnTo('/support?tab=pre-sales')).toBe('/support?tab=pre-sales')
    expect(parseSafeProtectedReturnTo('/support?channel=pre_sales&status=active&unreadOnly=true')).toBe(
      '/support?channel=pre_sales&status=active&unreadOnly=true',
    )
    expect(parseSafeProtectedReturnTo('/merchant/customer-service')).toBe('/merchant/customer-service')
    expect(parseSafeProtectedReturnTo('/shops/10')).toBe('/shops/10')
    expect(parseSafeProtectedReturnTo('/pre-sales/new?merchantId=10&productId=202')).toBe('/pre-sales/new?merchantId=10&productId=202')
    expect(parseSafeProtectedReturnTo('/pre-sales/MNPS-01?productId=202')).toBe('/pre-sales/MNPS-01?productId=202')
    expect(parseSafeProtectedReturnTo('/merchant-support?ticket=TKT-9')).toBe('/merchant-support?ticket=TKT-9')
    expect(parseSafeProtectedReturnTo('/merchant/orders/123')).toBe('/merchant/orders/123')
    expect(parseSafeProtectedReturnTo('/merchant/workbench?view=urgent')).toBe('/merchant/workbench?view=urgent')
    expect(parseSafeProtectedReturnTo('/merchant/apply?view=status')).toBe('/merchant/apply?view=status')
    expect(parseSafeProtectedReturnTo('/merchant/promotions?view=records')).toBe('/merchant/promotions?view=records')
    expect(parseSafeProtectedReturnTo('/merchant/reviews?focus=9')).toBe('/merchant/reviews?focus=9')
    expect(parseSafeProtectedReturnTo('/merchant?availabilityProductId=8&offerId=3&inventoryLog=42')).toBe(
      '/merchant?availabilityProductId=8&offerId=3&inventoryLog=42',
    )
    expect(parseSafeProtectedReturnTo('/merchant/products/9/edit?focus=offers&offerId=3')).toBe(
      '/merchant/products/9/edit?focus=offers&offerId=3',
    )
    expect(parseSafeProtectedReturnTo(`/recharge?order=${VALID_GUID}&returnTo=%2Fproduct%2F42%3FofferId%3D7`)).toBe(
      `/recharge?order=${VALID_GUID}&returnTo=%2Fproduct%2F42%3FofferId%3D7`,
    )
  })

  it('rejects prototype keys, out-of-range IDs, unknown paths, disallowed params, hashes, and traversal', () => {
    expect(parseSafeProtectedReturnTo('https://evil.example/orders')).toBeNull()
    expect(parseSafeProtectedReturnTo('//evil.example/orders')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders#frag')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?tab=unknown')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?constructor=x')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?__proto__=x')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?toString=x')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders?next=https://evil.example')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant/does-not-exist')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant/orders/abc')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant/orders/9007199254740993')).toBeNull()
    expect(parseSafeProtectedReturnTo('/merchant-support/join?token=' + 'a'.repeat(64))).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders\n/evil')).toBeNull()
    expect(parseSafeProtectedReturnTo('/orders/../admin')).toBeNull()
    expect(parseSafeProtectedReturnTo('/support?q=secret')).toBeNull()
    expect(parseSafeProtectedReturnTo('/support?channel=unknown')).toBeNull()
    expect(parseSafeProtectedReturnTo('/support?unreadOnly=false')).toBeNull()
  })

  it('buildProtectedReturnTo preserves valid deep links while stripping sensitive or unknown params', () => {
    expect(
      buildProtectedReturnTo({ pathname: '/merchant-support/join', search: `?token=${'a'.repeat(64)}` }),
    ).toBe('/merchant-support/join')
    expect(buildProtectedReturnTo({ pathname: '/Orders/', search: '?tab=active&junk=1' })).toBe(
      '/orders?tab=active',
    )
    expect(buildProtectedReturnTo({ pathname: '/merchant', search: '?inventoryLog=42' })).toBe(
      '/merchant?inventoryLog=42',
    )
    expect(buildProtectedReturnTo({ pathname: '/support/new', search: '?to=merchant&orderId=42' })).toBe(
      '/support/new?to=merchant&orderId=42',
    )
    expect(buildProtectedReturnTo({ pathname: '/recharge', search: '?order=11111111-2222-4333-8444-555555555555&PayerID=PAYER123' })).toBe(
      '/recharge?order=11111111-2222-4333-8444-555555555555',
    )
    expect(buildProtectedReturnTo({ pathname: '/does-not-exist', search: '?a=1' })).toBeNull()
  })

  it('extractRechargeResumeOrderId binds approval resume signal strictly to a valid recharge order', () => {
    const orderId = '11111111-2222-4333-8444-555555555555'
    expect(extractRechargeResumeOrderId({ pathname: '/recharge', search: `?order=${orderId}&PayerID=PAYER1` })).toBe(orderId)
    expect(extractRechargeResumeOrderId({ pathname: '/Recharge/', search: `?order=${orderId}&token=PAYTOK` })).toBe(orderId)
    expect(extractRechargeResumeOrderId({ pathname: '/recharge', search: `?order=${orderId}` })).toBeNull()
    expect(extractRechargeResumeOrderId({ pathname: '/recharge', search: '?PayerID=PAYER1' })).toBeNull()
    expect(extractRechargeResumeOrderId({ pathname: '/orders', search: `?order=${orderId}&PayerID=PAYER1` })).toBeNull()
  })
})

describe('merchantSupportInviteHandoff', () => {
  it('binds valid 64-hex tokens to correlation handoffId and sessionScope with TTL and StrictMode idempotency', () => {
    const valid = 'a'.repeat(64)
    clearMerchantSupportInviteToken()
    expect(stashMerchantSupportInviteToken('bad-token')).toBeNull()

    const handoffId = stashMerchantSupportInviteToken(valid, { sourceKey: 'nav-1', now: 1000 })
    expect(handoffId).toBeTruthy()
    // StrictMode double render with same sourceKey & token reuses the same handoffId
    expect(stashMerchantSupportInviteToken(valid, { sourceKey: 'nav-1', now: 1050 })).toBe(handoffId)

    // Missing or mismatched handoffId cannot read the stashed invite
    expect(peekMerchantSupportInviteToken(undefined, { now: 2000 })).toBeNull()
    expect(peekMerchantSupportInviteToken('wrong-id', { now: 2000 })).toBeNull()
    expect(peekMerchantSupportInviteToken(handoffId, { now: 2000 })).toBe(valid)

    // Session binding isolates the handoff to the session that completed login
    expect(bindMerchantSupportInviteHandoffSession(handoffId, 'user-7:sid-1:1', 2500)).toBe(true)
    expect(peekMerchantSupportInviteToken(handoffId, { sessionScope: 'user-7:sid-1:1', now: 3000 })).toBe(valid)
    expect(peekMerchantSupportInviteToken(handoffId, { sessionScope: 'user-9:sid-2:2', now: 3000 })).toBeNull()

    // Expiry invalidates lookup
    expect(readMerchantSupportInviteHandoff(handoffId, { sessionScope: 'user-7:sid-1:1', now: 1000 + 11 * 60 * 1000 })).toEqual({
      status: 'expired',
    })
  })
})
