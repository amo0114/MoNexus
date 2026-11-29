import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { api, createTestUser, createTestProduct, loginAs, authHeader } from './helpers.js'
import { getActiveNetworkNodeCategoryId } from './catalogFixture.js'
import { prisma } from '../lib/prisma.js'
import { emptyProductDetails } from '../lib/productCatalog/templates/productDetails.js'
import { expectOpenApiResponse, expectOpenApiRequest } from './openapiContract.js'

describe('OpenAPI response contract (core buyer journey)', () => {
  it('matches the documented responses for products, checkout, orders and the current user', async () => {
    await createTestUser('contract@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('契约商品', 100, 2, ['c-1', 'c-2'])
    const { accessToken } = await loginAs('contract@test.local', 'pass123')
    const auth = authHeader(accessToken)

    expectOpenApiResponse(await api.get('/api/products').expect(200), 'GET', '/api/products')
    expectOpenApiResponse(await api.get(`/api/products/${product.id}`).expect(200), 'GET', '/api/products/{id}')
    expectOpenApiResponse(
      await api.get('/api/checkout/preview').query({ productId: product.id }).set(auth).expect(200),
      'GET', '/api/checkout/preview',
    )
    const order = await api.post('/api/orders').set(auth).send({ productId: product.id, expectedPrice: 100 }).expect(201)
    expectOpenApiResponse(order, 'POST', '/api/orders')
    expectOpenApiResponse(await api.get(`/api/orders/${order.body.orderId}`).set(auth).expect(200), 'GET', '/api/orders/{id}')
    expectOpenApiResponse(await api.get('/api/auth/me').set(auth).expect(200), 'GET', '/api/auth/me')
  })
})

describe('OpenAPI product creation contract', () => {
  it('describes both legacy and V2 drafts through the real admin endpoint', async () => {
    const { user: admin } = await createTestUser('contract-products-admin@test.local', 'pass123', 'admin')
    const auth = authHeader((await loginAs(admin.email, 'pass123')).accessToken)
    const categoryId = await getActiveNetworkNodeCategoryId()
    const key = 'fulfillment:http:contract'
    const providerId = 'http_contract'
    const revision = await prisma.integrationConfigRevision.create({ data: {
      id: randomUUID(), key,
      settings: {
        protocolVersion: 1, label: '契约供应商', baseUrl: 'https://provider.example/a', keyId: 'contract-key',
        supportsCancel: true, allowedInputKeys: ['account'],
      },
    } })
    await prisma.integrationConfig.create({ data: { key, version: 1, enabled: true, activeRevisionId: revision.id } })

    const path = '/api/admin/products'
    const legacy = { name: '旧版草稿', categoryId, price: 100 }
    expectOpenApiRequest(legacy, 'POST', path)
    expectOpenApiResponse(await api.post(path).set(auth).send(legacy).expect(201), 'POST', path)

    const v2 = {
      editorVersion: 2, name: 'HTTP 订阅草稿', categoryId, templateKey: 'subscription', templateVersion: 1,
      description: '订阅产品说明', richDescription: null, descriptionImages: [], images: [], visibility: 'members_only',
      attributes: { serviceName: '游戏订阅' }, details: emptyProductDetails(),
      purchaseForm: [{ key: 'account', label: '账号', type: 'text', required: true }],
      offers: [{
        name: '月卡', price: 100, originalPrice: null, attributes: {}, deliveryMode: 'manual_service', stockMode: 'unlimited',
        validityDays: 30, fixedContentType: 'text', fixedContent: null, fixedFileId: null, deliveryFields: null,
        autoProvision: false, externalIntegration: providerId, externalSku: 'monthly', externalInputKeys: ['account'],
      }],
    }
    expectOpenApiRequest(v2, 'POST', path)
    expectOpenApiRequest({ ...v2, categoryId: undefined }, 'POST', path, false)
    expectOpenApiRequest({ ...v2, purchaseForm: undefined }, 'POST', path, false)
    const created = await api.post(path).set(auth).send(v2).expect(201)
    expectOpenApiResponse(created, 'POST', path)
    expect(created.body).toEqual({
      id: expect.any(Number), status: 'draft', contentVersion: 1, nextStep: 'availability',
      offers: [{ id: expect.any(Number), name: '月卡', isDefault: true }],
    })
    expect(await prisma.offer.findUniqueOrThrow({ where: { id: created.body.offers[0].id } }))
      .toMatchObject({ externalIntegration: providerId, externalInputKeys: ['account'] })
  })
})
