import { expect, it } from 'vitest'
import {
  api,
  authHeader,
  createTestProduct,
  createTestUser,
  getDefaultOfferId,
  loginAs,
  makeManualService,
} from '../../__tests__/helpers.js'
import { config } from '../../config/index.js'
import {
  __clearFakaCapacityCacheForTests,
  __setFakaCapacityProbeForTests,
} from '../../lib/fakaBridge/capacity.js'
import { prisma } from '../../lib/prisma.js'

it('projects a cheaper appended Faka offer into listing prices, price order and affordability', async () => {
  const previousConfig = { ...config.fakaBridge }
  Object.assign(config.fakaBridge, {
    enabled: true,
    url: 'https://xboard.test/plugin/faka-bridge/order-paid',
    secret: 'test-only-faka-fixture',
  })
  __setFakaCapacityProbeForTests(async sku => ({
    sku,
    planId: 77,
    capacityLimit: null,
    activeUsers: 0,
    remaining: null,
    sellable: true,
    source: 'xboard',
  }))

  try {
    const admin = await createTestUser('faka-price-admin@test.local', 'pass123', 'admin')
    const buyer = await createTestUser('faka-price-buyer@test.local', 'pass123', 'user', 150)
    const adminAuth = await loginAs(admin.user.email, admin.password)
    const buyerAuth = await loginAs(buyer.user.email, buyer.password)
    const product = await createTestProduct('Xboard 套餐', 300, 0, [])
    await makeManualService(product.id)
    await prisma.offer.update({
      where: { id: await getDefaultOfferId(product.id) },
      data: { externalIntegration: 'faka_bridge', externalSku: 'plan-77-yearly' },
    })
    const other = await createTestProduct('其他商品', 200)

    await api.post(`/api/admin/products/${product.id}/faka-offers`)
      .set(authHeader(adminAuth.accessToken))
      .send({ offers: [{ period: 'monthly', offerName: '月付', pricePoints: 120 }] })
      .expect(201)

    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ price: 120 })
    const auth = authHeader(buyerAuth.accessToken)
    const expectedProduct = expect.objectContaining({ id: product.id, price: 120 })

    const list = await api.get('/api/products').set(auth).expect(200)
    expect(list.body.items).toContainEqual(expectedProduct)

    const sorted = await api.get('/api/products').set(auth).query({ sort: 'price_asc' }).expect(200)
    expect(sorted.body.items).toEqual([expectedProduct, expect.objectContaining({ id: other.id, price: 200 })])

    const affordable = await api.get('/api/products').set(auth).query({ affordable: true }).expect(200)
    expect(affordable.body.items).toEqual([expectedProduct])
  } finally {
    __clearFakaCapacityCacheForTests()
    Object.assign(config.fakaBridge, previousConfig)
  }
})
