import { api, authHeader, createTestMerchant, createTestProduct, createTestUser, loginAs } from '../../__tests__/helpers.js'
import { prisma } from '../../lib/prisma.js'

export async function reviewAccount(name: string, role: 'user' | 'admin' = 'user') {
  const email = `${name}@reviews.example.invalid`
  const { user } = await createTestUser(email, 'pass123', role)
  return { user, auth: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

export async function reviewMerchant(name: string) {
  const email = `${name}@reviews.example.invalid`
  const { user, merchant } = await createTestMerchant(email, 'pass123', { status: 'active', name })
  return { user, merchant, auth: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

export async function reviewFixture(merchantId?: number) {
  const buyer = await reviewAccount('review-buyer')
  const product = await createTestProduct('测试评价商品', 100, 0, [], merchantId)
  const offer = await prisma.offer.findFirstOrThrow({ where: { productId: product.id, isDefault: true } })
  const order = await prisma.order.create({
    data: {
      userId: buyer.user.id, productId: product.id, merchantId, price: 100, status: 'delivered',
      offerId: offer.id, offerNameSnapshot: offer.name,
    },
  })
  const orderPath = `/api/orders/${order.id}`
  const publicPath = `/api/products/${product.id}/reviews`
  return { buyer, product, offer, order, orderPath, publicPath }
}

export async function seedReview(fixture: Awaited<ReturnType<typeof reviewFixture>>, input: Record<string, unknown> = {}) {
  const response = await api.post(`${fixture.orderPath}/review`).set(fixture.buyer.auth).send({ rating: 5, ...input }).expect(201)
  const id: number = response.body.id
  return {
    id,
    body: response.body,
    path: `/api/reviews/${id}`,
    adminPath: `/api/admin/reviews/${id}`,
    replyPath: `/api/merchant/reviews/${id}/reply`,
  }
}
