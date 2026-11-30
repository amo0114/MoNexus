import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { api, createTestUser, createTestProduct, loginAs, authHeader } from './helpers.js'
import { getActiveNetworkNodeCategoryId } from './catalogFixture.js'
import { prisma } from '../lib/prisma.js'
import { emptyProductDetails } from '../lib/productCatalog/templates/productDetails.js'
import { createProductSchema } from '../modules/admin/schema.js'
import { expectOpenApiResponse, expectOpenApiRequest, expectStrictOpenApiResponse, getOpenApiSpec } from './openapiContract.js'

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
    const key = 'fulfillment:http:contract_key'
    const providerId = 'http_contract_key'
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
    const legacyBound = { ...legacy, deliveryMode: 'manual_service', externalIntegration: ' Demo_License ', externalSku: 'monthly' }
    expectOpenApiRequest(legacyBound, 'POST', path)
    const legacyCreated = await api.post(path).set(auth).send(legacyBound).expect(201)
    expect(await prisma.offer.findFirstOrThrow({ where: { productId: legacyCreated.body.id } }))
      .toMatchObject({ externalIntegration: 'demo_license', externalSku: 'monthly' })
    const unicodeLegacy = { ...legacyBound, externalIntegration: 'FAKA_BRIDGE' }
    expectOpenApiRequest(unicodeLegacy, 'POST', path, false)
    expect(createProductSchema.safeParse(unicodeLegacy).success).toBe(false)
    await api.post(path).set(auth).send(unicodeLegacy).expect(400)

    const mixedCaseProviderId = ' HTTP_Contract_Key '
    for (const externalIntegration of [providerId, mixedCaseProviderId]) {
      const legacyHttp = { ...legacy, deliveryMode: 'manual_service', externalIntegration, externalSku: 'monthly' }
      expectOpenApiRequest(legacyHttp, 'POST', path, false)
      await api.post(path).set(auth).send(legacyHttp).expect(400)
    }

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
    const withOffer = (offer: object) => ({ ...v2, offers: [offer] })
    const [httpOffer] = v2.offers
    const { externalIntegration: _provider, externalSku: _sku, externalInputKeys: _keys, ...manualOffer } = httpOffer
    const unboundOffer = { ...manualOffer, externalIntegration: null, externalSku: null }
    const manual = withOffer(unboundOffer)
    expectOpenApiRequest(manual, 'POST', path)
    expectOpenApiResponse(await api.post(path).set(auth).send(manual).expect(201), 'POST', path)
    const otherProvider = withOffer({ ...manualOffer, externalIntegration: ' Demo_License ', externalSku: 'yearly' })
    expectOpenApiRequest(otherProvider, 'POST', path)
    await api.post(path).set(auth).send(otherProvider).expect(201)
    for (const invalidOffer of [
      { ...manualOffer, externalInputKeys: [] },
      { ...manualOffer, externalIntegration: null, externalInputKeys: ['account'] },
      { ...manualOffer, externalIntegration: 'DEMO_LICENSE', externalSku: 'monthly', externalInputKeys: ['account'] },
      { ...manualOffer, externalIntegration: 'Demo_License', externalSku: 'yearly', deliveryMode: 'instant_inventory', stockMode: 'limited' },
      { ...httpOffer, externalIntegration: mixedCaseProviderId, externalInputKeys: undefined },
      { ...httpOffer, externalIntegration: 'HTTP_Contract_Key' },
    ]) {
      const invalid = withOffer(invalidOffer)
      expectOpenApiRequest(invalid, 'POST', path, false)
      await api.post(path).set(auth).send(invalid).expect(400)
    }
    const sku = 'a'.repeat(64)
    const normalizedBinding = { ...httpOffer, externalIntegration: mixedCaseProviderId, externalSku: ` ${sku.toUpperCase()} ` }
    expectOpenApiRequest(withOffer(normalizedBinding), 'POST', path)
    const created = await api.post(path).set(auth).send(withOffer(normalizedBinding)).expect(201)
    expectOpenApiResponse(created, 'POST', path)
    expect(created.body).toEqual({
      id: expect.any(Number), status: 'draft', contentVersion: 1, nextStep: 'availability',
      offers: [{ id: expect.any(Number), name: '月卡', isDefault: true }],
    })
    expect(await prisma.offer.findUniqueOrThrow({ where: { id: created.body.offers[0].id } }))
      .toMatchObject({ externalIntegration: providerId, externalSku: sku, externalInputKeys: ['account'] })

    const offerPath = `${path}/${created.body.id}/offers`
    const offerTemplate = `${path}/{id}/offers`
    for (const invalid of [
      { ...manualOffer, externalIntegration: ' http_9 ', externalSku: 'monthly' },
      { ...manualOffer, externalSku: 'monthly' },
      { ...unboundOffer, externalSku: 'monthly' },
      { ...httpOffer, deliveryMode: 'instant_inventory', stockMode: 'limited' },
      { ...httpOffer, externalSku: 'two words' },
      { ...httpOffer, externalSku: 'Key' },
      { ...httpOffer, externalSku: sku + 'a' },
    ]) {
      expectOpenApiRequest(withOffer(invalid), 'POST', path, false)
      await api.post(path).set(auth).send(withOffer(invalid)).expect(400)
      expectOpenApiRequest(invalid, 'POST', offerTemplate, false)
      await api.post(offerPath).set(auth).send(invalid).expect(400)
    }
    expectOpenApiRequest(unboundOffer, 'POST', offerTemplate)
    const unboundAdded = await api.post(offerPath).set(auth).send(unboundOffer).expect(201)
    expectOpenApiResponse(unboundAdded, 'POST', offerTemplate)
    const standaloneSku = 'b'.repeat(64)
    const standaloneBinding = { ...normalizedBinding, externalSku: ` ${standaloneSku.toUpperCase()} ` }
    expectOpenApiRequest(standaloneBinding, 'POST', offerTemplate)
    const added = await api.post(offerPath).set(auth).send(standaloneBinding).expect(201)
    expectOpenApiResponse(added, 'POST', offerTemplate)
    expect(added.body).toMatchObject({ externalIntegration: providerId, externalSku: standaloneSku, externalInputKeys: ['account'] })

    const patchPath = `${offerPath}/${added.body.id}`
    const patchTemplate = `${offerTemplate}/{offerId}`
    const readOnlyPatch = { externalIntegration: 'http_test' }
    expectOpenApiRequest(readOnlyPatch, 'PATCH', patchTemplate, false)
    await api.patch(patchPath).set(auth).send(readOnlyPatch).expect(400)
    const keysOnly = { externalInputKeys: [] }
    expectOpenApiRequest(keysOnly, 'PATCH', patchTemplate, false)
    const missingVersion = await api.patch(patchPath).set(auth).send(keysOnly).expect(409)
    expect(missingVersion.body.error.code).toBe('CHECKOUT_CHANGED')
    const validPatch = { ...keysOnly, expectedCheckoutVersion: added.body.checkoutVersion }
    expectOpenApiRequest(validPatch, 'PATCH', patchTemplate)
    const updated = await api.patch(patchPath).set(auth).send(validPatch).expect(200)
    expectOpenApiResponse(updated, 'PATCH', patchTemplate)
    expect(updated.body.externalInputKeys).toEqual([])

    const unboundPatchPath = `${offerPath}/${unboundAdded.body.id}`
    const longEmojiName = ` ${'📦'.repeat(50)} `
    expectOpenApiRequest({ name: longEmojiName }, 'PATCH', patchTemplate)
    const renamed = await api.patch(unboundPatchPath).set(auth).send({ name: longEmojiName }).expect(200)
    expectOpenApiResponse(renamed, 'PATCH', patchTemplate)
    expect(renamed.body.name).toBe('📦'.repeat(50))
    const overEmojiName = { name: '📦'.repeat(51) }
    expectOpenApiRequest(overEmojiName, 'PATCH', patchTemplate, false)
    await api.patch(unboundPatchPath).set(auth).send(overEmojiName).expect(400)

    const longEmojiFixed = { deliveryMode: 'instant_fixed', fixedContentType: 'text', fixedContent: '📦'.repeat(2501) }
    expectOpenApiRequest(longEmojiFixed, 'PATCH', patchTemplate)
    const fixedUpdated = await api.patch(unboundPatchPath).set(auth).send(longEmojiFixed).expect(200)
    expectOpenApiResponse(fixedUpdated, 'PATCH', patchTemplate)
    const overEmojiFixed = { deliveryMode: 'instant_fixed', fixedContentType: 'text', fixedContent: '📦'.repeat(5001) }
    expectOpenApiRequest(overEmojiFixed, 'PATCH', patchTemplate, false)
    await api.patch(unboundPatchPath).set(auth).send(overEmojiFixed).expect(400)
  })
})

describe('OpenAPI review v2 contract', () => {
  it('uses OpenAPI 3.0.3 valid nullable schemas with no $ref siblings or typeless nullable across review and order-review DTOs', () => {
    const spec = getOpenApiSpec()
    const seen = new Set<string>()
    const violations: string[] = []
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) {
        node.forEach((item, i) => walk(item, `${path}[${i}]`))
        return
      }
      if (!node || typeof node !== 'object') return
      const obj = node as Record<string, unknown>
      if (obj.nullable === true && !('type' in obj)) {
        violations.push(`typeless-nullable:${path}`)
      }
      if (typeof obj.$ref === 'string') {
        if (Object.keys(obj).length > 1) {
          violations.push(`ref-sibling:${path}:${Object.keys(obj).join(',')}`)
        }
        const refName = obj.$ref.replace('#/components/schemas/', '')
        if (!seen.has(refName)) {
          seen.add(refName)
          const target = spec.components.schemas[refName]
          expect(target, `OpenAPI schema ${refName} referenced at ${path}`).toBeDefined()
          walk(target, refName)
        }
        return
      }
      for (const [k, v] of Object.entries(obj)) walk(v, `${path}.${k}`)
    }
    for (const root of [
      'UserOrderDetail', 'UserOrderPage', 'PublicProductDetail', 'ShopProductPage',
      'PublicReviewPage', 'MerchantReviewPage', 'MerchantReviewSummary',
      'AdminReviewPage', 'AdminReviewReportPage', 'BuyerReview', 'ManagedReply',
      'PublicProductPage',
    ]) {
      const schema = spec.components.schemas[root]
      expect(schema, `OpenAPI root schema ${root} exists`).toBeDefined()
      seen.add(root)
      walk(schema, root)
    }
    expect(violations).toEqual([])
  })

  it('validates every review route and audience against real HTTP DTOs under strict OAS 3.0.3 rules', async () => {
    const { reviewAccount, reviewFixture, reviewMerchant } = await import('../modules/reviews/testFixtures.js')
    const seller = await reviewMerchant('contract-review-seller')
    const f = await reviewFixture(seller.merchant.id)
    const admin = await reviewAccount('contract-review-admin', 'admin')
    const voter = await reviewAccount('contract-review-voter')
    const buyerApi = '/api/orders/{id}'

    // Unreviewed order: review === null and reviewSummary === null must pass strict OAS 3.0.3 validation
    const unreviewedDetail = await api.get(f.orderPath).set(f.buyer.auth).expect(200)
    expect(unreviewedDetail.body.review).toBeNull()
    expectStrictOpenApiResponse(unreviewedDetail, 'GET', buyerApi)
    const unreviewedPage = await api.get('/api/orders/page').set(f.buyer.auth).expect(200)
    expect(unreviewedPage.body.items[0].reviewSummary).toBeNull()
    expectStrictOpenApiResponse(unreviewedPage, 'GET', '/api/orders/page')

    // Plain initial review: followUp/merchantReply/moderationReasonCode are all null
    const write = { rating: 4, comment: '公开内容', tagCodes: ['as_described'] }
    const initialRes = await api.post(f.orderPath + '/review').set(f.buyer.auth).send(write).expect(201)
    expect(initialRes.body).toMatchObject({ followUp: null, merchantReply: null, moderationReasonCode: null })
    expectStrictOpenApiResponse(initialRes, 'POST', buyerApi + '/review')
    expectOpenApiRequest(write, 'POST', buyerApi + '/review')
    const id: number = initialRes.body.id
    const adminPath = `/api/admin/reviews/${id}`
    const adminTemplate = '/api/admin/reviews/{id}'
    const community = `/api/reviews/${id}`
    const communityTemplate = '/api/reviews/{id}'
    const replyPath = `/api/merchant/reviews/${id}/reply`
    const replyTemplate = '/api/merchant/reviews/{id}/reply'

    // Validate plain initial review across buyer, public, merchant, and admin projections while nullable fields are null
    await api.get(f.orderPath).set(f.buyer.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', buyerApi))
    await api.get(f.publicPath).set(voter.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/products/{id}/reviews'))
    await api.get('/api/merchant/reviews').set(seller.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/merchant/reviews'))
    await api.get('/api/admin/reviews').set(admin.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/admin/reviews'))
    await api.get(adminPath + '/reports').set(admin.auth).expect(200)
      .expect(result => {
        expect(result.body.moderationActions).toEqual([])
        expectStrictOpenApiResponse(result, 'GET', adminTemplate + '/reports')
      })

    await api.put(f.orderPath + '/review').set(f.buyer.auth).send({ rating: 5, isAnonymous: true }).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'PUT', buyerApi + '/review'))
    await api.post(f.orderPath + '/review/follow-up').set(f.buyer.auth).send({ text: '追评内容' }).expect(201)
      .expect(result => expectStrictOpenApiResponse(result, 'POST', buyerApi + '/review/follow-up'))
    await api.get(f.orderPath).set(f.buyer.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', buyerApi))
    await api.get('/api/orders/page').set(f.buyer.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/orders/page'))
    await api.get(community + '/own-order').set(f.buyer.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', communityTemplate + '/own-order'))

    await api.post(replyPath).set(seller.auth).send({ text: '首次回复' }).expect(201)
      .expect(result => expectStrictOpenApiResponse(result, 'POST', replyTemplate))
    await api.put(replyPath).set(seller.auth).send({ text: '更新回复' }).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'PUT', replyTemplate))
    await api.get('/api/merchant/reviews').set(seller.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/merchant/reviews'))
    await api.get('/api/merchant/reviews/summary').set(seller.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/merchant/reviews/summary'))

    await api.put(community + '/helpful').set(voter.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'PUT', communityTemplate + '/helpful'))
    await api.get(f.publicPath).set(voter.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/products/{id}/reviews'))
    await api.delete(community + '/helpful').set(voter.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'DELETE', communityTemplate + '/helpful'))
    const report = { target: 'merchant_reply', contentVersion: 2, reasonCode: 'spam' }
    const submitted = await api.post(community + '/reports').set(voter.auth).send(report).expect(201)
      .expect(result => expectStrictOpenApiResponse(result, 'POST', communityTemplate + '/reports'))
    await api.post(community + '/reports').set(voter.auth).send(report).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'POST', communityTemplate + '/reports'))

    await api.get('/api/admin/reviews').set(admin.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/admin/reviews'))
    await api.get(adminPath + '/reports').set(admin.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', adminTemplate + '/reports'))
    const moderated = await api.post(adminPath + '/moderation').set(admin.auth).send({
      target: 'merchant_reply', action: 'hide', expectedVersion: 2, reasonCode: 'policy_violation',
    }).expect(200).expect(result => expectStrictOpenApiResponse(result, 'POST', adminTemplate + '/moderation'))
    await api.get(adminPath + '/reports').set(admin.auth).expect(200)
      .expect(result => {
        expect(result.body.moderationActions).toEqual([
          expect.objectContaining({ id: moderated.body.actionId, target: 'merchant_reply', targetContentVersion: 2, action: 'hide' }),
        ])
        expectStrictOpenApiResponse(result, 'GET', adminTemplate + '/reports')
      })
    const resolve = {
      ids: [submitted.body.id], target: 'merchant_reply', targetContentVersion: 2, decision: 'actioned',
      reasonCode: 'policy_violation', moderationActionId: moderated.body.actionId,
    }
    await api.post(adminPath + '/reports/resolve').set(admin.auth).send(resolve).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'POST', adminTemplate + '/reports/resolve'))
    await api.get(`/api/shops/${seller.merchant.id}/products`).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/shops/{merchantId}/products'))
    await api.get(`/api/products/${f.product.id}`).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/products/{id}'))
    await api.get('/api/products').query({ sort: 'rating_desc' }).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'GET', '/api/products'))
    await api.delete(adminPath).set(admin.auth).expect(200)
      .expect(result => expectStrictOpenApiResponse(result, 'DELETE', adminTemplate))
  })
})
