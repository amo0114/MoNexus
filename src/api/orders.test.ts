import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./client', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}))

import client from './client'
import { createOrder, getCheckoutPreview } from './orders'

const mockPost = client.post as unknown as ReturnType<typeof vi.fn>

const ORDER_RESULT = {
  orderId: 11,
  productName: '条款商品',
  price: 100,
  status: 'delivered',
  deliveryMode: 'instant_inventory',
  balanceAfter: 900,
  merchantId: null,
  merchantName: null,
}

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue({ data: ORDER_RESULT })
})

describe('createOrder checkout term fields', () => {
  it('ORD-004: envelopes generic preview and purchase input without overriding core fields', async () => {
    vi.mocked(client.get).mockResolvedValue({ data: {} })
    await getCheckoutPreview(42, 7, { account: 'chosen-account', productId: '999' })
    expect(client.get).toHaveBeenLastCalledWith('/checkout/preview', {
      params: { productId: 42, offerId: 7, extensionInput: JSON.stringify({ account: 'chosen-account', productId: '999' }) },
    })
    await createOrder(42, { expectedPrice: 100, idempotencyKey: 'key', expectedProductContentVersion: 1,
      expectedAssuranceGrantId: null, orderInput: { account: 'chosen-account', quantity: 2, enabled: true, productId: 999 } })
    const body = mockPost.mock.calls[0][1]
    expect(body).toMatchObject({ productId: 42, extensionInput: { account: 'chosen-account', quantity: 2, enabled: true, productId: 999 } })
    expect(body).not.toHaveProperty('account')
  })

  it('threads the stable account and opaque target version through preview and order HTTP', async () => {
    vi.mocked(client.get).mockResolvedValue({ data: {} })
    await getCheckoutPreview(42, 7, { xboardAccountLinkId: 'account-id' })
    expect(client.get).toHaveBeenCalledWith('/checkout/preview', { params: { productId: 42, offerId: 7, xboardAccountLinkId: 'account-id' } })
    await createOrder(42, { expectedPrice: 100, idempotencyKey: 'key', expectedProductContentVersion: 1,
      expectedAssuranceGrantId: null, orderInput: { xboardAccountLinkId: 'account-id', expectedXboardTargetVersion: 'target-version' } })
    expect(mockPost.mock.calls[0][1]).toMatchObject({ xboardAccountLinkId: 'account-id', expectedXboardTargetVersion: 'target-version' })
  })
  it('POSTs expectedProductContentVersion and expectedAssuranceGrantId: null from the confirmed preview', async () => {
    await createOrder(42, {
      expectedPrice: 100,
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      offerId: 7,
      expectedPurchaseFormVersion: 'pf-v1',
      expectedCheckoutVersion: 'co-v1',
      expectedProductContentVersion: 3,
      expectedAssuranceGrantId: null,
    })

    expect(mockPost).toHaveBeenCalledTimes(1)
    const [path, body, config] = mockPost.mock.calls[0]
    expect(path).toBe('/orders')
    expect(body).toEqual({
      productId: 42,
      offerId: 7,
      expectedPrice: 100,
      expectedPurchaseFormVersion: 'pf-v1',
      expectedCheckoutVersion: 'co-v1',
      expectedProductContentVersion: 3,
      expectedAssuranceGrantId: null,
    })
    expect(Object.prototype.hasOwnProperty.call(body, 'expectedAssuranceGrantId')).toBe(true)
    expect(JSON.parse(JSON.stringify(body)).expectedAssuranceGrantId).toBeNull()
    expect(config).toEqual({
      headers: { 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
    })
  })

  it('POSTs a numeric expectedAssuranceGrantId together with the content version', async () => {
    await createOrder(42, {
      expectedPrice: 100,
      idempotencyKey: '22222222-2222-4222-8222-222222222222',
      expectedProductContentVersion: 1,
      expectedAssuranceGrantId: 9,
    })

    const body = mockPost.mock.calls[0][1]
    expect(body).toMatchObject({
      productId: 42,
      expectedProductContentVersion: 1,
      expectedAssuranceGrantId: 9,
    })
  })
})

it('passes the quoted HTTP revision for purchase and renewal with the caller intent key', async () => {
  await createOrder(42, { expectedPrice: 20, offerId: 7, idempotencyKey: 'purchase',
    expectedProductContentVersion: 2, expectedAssuranceGrantId: null, expectedHttpFulfillmentRevisionId: 'http-original' })
  await createOrder(42, { expectedPrice: 20, offerId: 7, idempotencyKey: 'renewal', renewalOfOrderId: 14,
    expectedProductContentVersion: 3, expectedAssuranceGrantId: null, expectedHttpFulfillmentRevisionId: 'http-renewed' })
  expect(mockPost).toHaveBeenNthCalledWith(1, '/orders', expect.objectContaining({
    expectedHttpFulfillmentRevisionId: 'http-original',
  }), { headers: { 'Idempotency-Key': 'purchase' } })
  expect(mockPost).toHaveBeenNthCalledWith(2, '/orders', expect.objectContaining({
    expectedHttpFulfillmentRevisionId: 'http-renewed', renewalOfOrderId: 14,
  }), { headers: { 'Idempotency-Key': 'renewal' } })
})
