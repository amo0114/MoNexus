import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
import { prisma } from '../lib/prisma.js'
import { createBan } from '../modules/accountGovernance/service.js'
import { decideMerchant } from '../modules/merchantGovernance/lifecycle.js'
import { NOTIFICATION_REALTIME_CHANNEL } from '../modules/notifications/realtime/constants.js'
import { serializeCsSyncPgPayload } from '../modules/notifications/realtime/protocol.js'
import { closeExpiredGracePreSalesConversations } from '../modules/preSales/graceCloseCron.js'
import { api, authHeader, createTestMerchant, createTestProduct, createTestUser, loginAs } from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled
const origAiCredEncKey = config.ai.credentialsEncKey

afterEach(() => {
  config.notificationRealtime.enabled = origRealtimeEnabled
  config.ai.credentialsEncKey = origAiCredEncKey
})

async function setRolloutMode(key: 'csPreSalesMode' | 'csTrialMode' | 'csPaidPurchaseMode', value: 0 | 1 | 2) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

async function provisionShopCsService(opts: {
  merchantId: number
  ownerUserId: number
  adminUserId: number
  planType?: 'trial' | 'paid'
  startsAt?: Date
  endsAt?: Date
  remainingReplies?: number
  preSalesEnabled?: boolean
  preSalesAiEnabled?: boolean
  aiPaused?: boolean
  serviceHoursText?: string | null
  withPublishedKnowledge?: boolean
}) {
  const now = new Date()
  const startsAt = opts.startsAt ?? new Date(now.getTime() - 60_000)
  const endsAt = opts.endsAt ?? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const remainingReplies = opts.remainingReplies ?? 100
  const planType = opts.planType ?? 'paid'

  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `PLAN_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: planType === 'trial' ? '试用套餐' : '月度套餐',
      planType,
      durationDays: 30,
      includedReplies: Math.max(1, remainingReplies),
      pricePoints: planType === 'trial' ? 0 : 100,
      createdByUserId: opts.adminUserId,
      updatedByUserId: opts.adminUserId,
    },
  })

  const chargePointLog = planType === 'paid'
    ? await prisma.pointLog.create({
        data: {
          userId: opts.ownerUserId,
          type: 'out',
          amount: 100,
          balanceAfter: 4900,
          reason: '测试购买客服服务',
        },
      })
    : null

  const purchaseOrder = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261219-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      merchantId: opts.merchantId,
      buyerUserId: opts.ownerUserId,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: planType,
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: Math.max(1, remainingReplies),
      pricePointsSnapshot: planType === 'trial' ? 0 : 100,
      status: 'completed',
      idempotencyKey: `po-${randomUUID()}`,
      requestPayloadHash: 'a'.repeat(64),
      chargePointLogId: chargePointLog?.id ?? null,
      chargedPoints: planType === 'trial' ? 0 : 100,
    },
  })

  const periodGroup = await prisma.customerServicePeriodGroup.create({
    data: {
      merchantId: opts.merchantId,
      status: 'active',
    },
  })

  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId: opts.merchantId,
      periodGroupId: periodGroup.id,
      purchaseOrderId: purchaseOrder.id,
      planType,
      status: 'active',
      startsAt,
      originalEndsAt: endsAt,
      endsAt,
      includedReplies: Math.max(1, remainingReplies),
      remainingReplies,
      usedReplies: 0,
    },
  })

  let activeKnowledgeVersionId: number | null = null
  if (opts.withPublishedKnowledge) {
    const preview = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: opts.merchantId,
        draftHash: 'b'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: { ok: true },
        allPassed: true,
        confirmedByUserId: opts.ownerUserId,
        confirmedAt: now,
      },
    })
    const kv = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: opts.merchantId,
        versionNo: 1,
        snapshotHash: 'b'.repeat(64),
        serviceOverviewSnapshot: '本店提供数字授权服务',
        serviceHoursTextSnapshot: opts.serviceHoursText ?? '每日 09:00-22:00',
        policyBoundarySnapshot: '不承诺站外退款',
        handoffRuleSnapshot: '无法回答时转人工',
        faqItemsSnapshot: [{ itemId: 'faq-1', question: '支持吗', approvedAnswer: '支持。' }],
        publishedByUserId: opts.ownerUserId,
        previewPassId: preview.id,
        legalConsentVersion: '1.2',
      },
    })
    activeKnowledgeVersionId = kv.id
  }

  await prisma.merchantCsConfig.upsert({
    where: { merchantId: opts.merchantId },
    create: {
      merchantId: opts.merchantId,
      preSalesEnabled: opts.preSalesEnabled ?? true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? false,
      afterSalesAiEnabled: false,
      aiPaused: opts.aiPaused ?? false,
      serviceHoursText: opts.serviceHoursText ?? '每日 09:00-22:00',
      activeKnowledgeVersionId,
    },
    update: {
      preSalesEnabled: opts.preSalesEnabled ?? true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? false,
      aiPaused: opts.aiPaused ?? false,
      serviceHoursText: opts.serviceHoursText ?? '每日 09:00-22:00',
      ...(activeKnowledgeVersionId ? { activeKnowledgeVersionId } : {}),
    },
  })

  return { periodGroup, entitlement, purchaseOrder, activeKnowledgeVersionId }
}

async function enableGlobalCsAi(audience: 'pilot' | 'all' = 'all') {
  config.ai.credentialsEncKey = 'ab'.repeat(32)
  const ciphertext = encryptAiApiKey('sk-test-presales-cs-key-9999')
  await prisma.aiRuntimeConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: true,
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: '9999',
      customerServiceAiEnabled: true,
      customerServiceAiAudience: audience,
      customerServiceAiReasoningMode: 'default',
      model: 'gpt-4o-mini',
    },
    update: {
      enabled: true,
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: '9999',
      customerServiceAiEnabled: true,
      customerServiceAiAudience: audience,
      model: 'gpt-4o-mini',
    },
  })
}

describe('Task 3.2 independent preSales module (#3, #6, #8, #10, E1-E5)', () => {
  it('enforces #6 isolation: rollout modes, strict email verification, visibility/archived checks, ticket cap separation, 404 ownership & buyer-becomes-staff exclusion', async () => {
    await prisma.systemConfig.upsert({
      where: { key: 'emailVerificationRequiredForValue' },
      create: { key: 'emailVerificationRequiredForValue', value: 0 },
      update: { value: 0 },
    })

    const { user: admin } = await createTestUser('ps-iso-admin@test.local', 'pass1234', 'admin')
    const { user: ownerA, merchant: shopA } = await createTestMerchant('ps-iso-shopa@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '店铺A',
    })
    const { user: ownerB, merchant: shopB } = await createTestMerchant('ps-iso-shopb@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '店铺B',
    })
    const { user: unverifiedBuyer } = await createTestUser('ps-iso-unver@test.local', 'pass1234', 'user')
    const { user: buyer } = await createTestUser('ps-iso-buyer@test.local', 'pass1234', 'user')
    const { user: otherBuyer } = await createTestUser('ps-iso-other@test.local', 'pass1234', 'user')
    await prisma.user.updateMany({
      where: { id: { in: [buyer.id, otherBuyer.id, ownerA.id, ownerB.id] } },
      data: { emailVerified: new Date() },
    })

    await provisionShopCsService({ merchantId: shopA.id, ownerUserId: ownerA.id, adminUserId: admin.id, preSalesEnabled: true, preSalesAiEnabled: false })
    await provisionShopCsService({ merchantId: shopB.id, ownerUserId: ownerB.id, adminUserId: admin.id, preSalesEnabled: true, preSalesAiEnabled: false })

    const productA = await createTestProduct('店铺A上架品', 100, 10, [], shopA.id)
    const archivedProductA = await createTestProduct('店铺A归档品', 100, 10, [], shopA.id)
    await prisma.product.update({ where: { id: archivedProductA.id }, data: { archivedAt: new Date() } })
    const selfProduct = await createTestProduct('平台自营品', 100, 10, [], undefined)

    const { accessToken: buyerToken } = await loginAs('ps-iso-buyer@test.local', 'pass1234')
    const { accessToken: otherToken } = await loginAs('ps-iso-other@test.local', 'pass1234')
    const { accessToken: unverToken } = await loginAs('ps-iso-unver@test.local', 'pass1234')
    const { accessToken: ownerAToken } = await loginAs('ps-iso-shopa@test.local', 'pass1234')
    const { accessToken: ownerBToken } = await loginAs('ps-iso-shopb@test.local', 'pass1234')

    // 1) Rollout mode 'off' (0) hides entry & blocks creation.
    await setRolloutMode('csPreSalesMode', 0)
    const entryOff = await api.get(`/api/pre-sales/entry?productId=${productA.id}`).set(authHeader(buyerToken)).expect(200)
    expect(entryOff.body.available).toBe(false)
    await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `off-${randomUUID()}`)
      .send({ sourceType: 'product', productId: productA.id, body: '你好' })
      .expect(409)

    // 2) Rollout mode 'pilot' (1) covers only customerServiceAiPilot=true shops.
    await setRolloutMode('csPreSalesMode', 1)
    await prisma.merchant.update({ where: { id: shopA.id }, data: { customerServiceAiPilot: true } })
    expect((await api.get(`/api/pre-sales/entry?productId=${productA.id}`).set(authHeader(buyerToken)).expect(200)).body.available).toBe(true)
    expect((await api.get(`/api/pre-sales/entry?merchantId=${shopB.id}`).set(authHeader(buyerToken)).expect(200)).body.available).toBe(false)

    // Switch to 'all' (2).
    await setRolloutMode('csPreSalesMode', 2)

    // 3) Unverified buyer blocked even when emailVerificationRequiredForValue=0.
    const unverRes = await api
      .post('/api/pre-sales')
      .set(authHeader(unverToken))
      .set('Idempotency-Key', `unver-${randomUUID()}`)
      .send({ sourceType: 'product', productId: productA.id, body: '未验邮提问' })
      .expect(403)
    expect(unverRes.body.error.code).toBe('EMAIL_VERIFICATION_REQUIRED')

    // 4) Tampered merchantId/productId, archived product, and self-operated product rejected.
    await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `tamper-${randomUUID()}`)
      .send({ sourceType: 'product', productId: productA.id, merchantId: shopB.id, body: '跨店篡改' })
      .expect(400)
    await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `arch-${randomUUID()}`)
      .send({ sourceType: 'product', productId: archivedProductA.id, body: '归档商品' })
      .expect(404)
    await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `self-${randomUUID()}`)
      .send({ sourceType: 'product', productId: selfProduct.id, body: '自营商品' })
      .expect(404)

    // 5) Buyer already at max platform tickets (5) + max order conversations (10) can STILL open pre-sales!
    const now = new Date()
    for (let i = 0; i < 5; i++) {
      await prisma.supportTicket.create({
        data: {
          ticketNo: `MNTK20261219-PLAT0000000${i}`,
          channel: 'platform',
          requesterUserId: buyer.id,
          requesterRole: 'user',
          category: 'other',
          subject: `平台工单 ${i}`,
          firstResponseDueAt: new Date(now.getTime() + 86_400_000),
          requestKey: `plat-${i}-${randomUUID()}`,
          requestHash: 'c'.repeat(64),
        },
      })
    }
    for (let i = 0; i < 10; i++) {
      await prisma.supportTicket.create({
        data: {
          ticketNo: `MNTK20261219-MRCH0000000${i}`,
          channel: 'merchant',
          requesterUserId: buyer.id,
          requesterRole: 'user',
          merchantId: shopA.id,
          category: 'usage',
          subject: `售后会话 ${i}`,
          firstResponseDueAt: new Date(now.getTime() + 86_400_000),
          requestKey: `mrch-${i}-${randomUUID()}`,
          requestHash: 'd'.repeat(64),
        },
      })
    }

    const createKey = `create-${randomUUID()}`
    const created = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: productA.id, body: '请问支持续费吗？' })
      .expect(201)
    const convNo = created.body.conversationNo as string
    expect(convNo).toMatch(/^MNPS/)
    expect(created.body.initialProduct.id).toBe(productA.id)
    expect(created.body.sourceProduct.id).toBe(productA.id)
    expect(created.body.messages[0].contextProductIdSnapshot).toBe(productA.id)

    // Pure manual pre-sales (`preSalesAiEnabled=false`) must NEVER enqueue an AI task (#6 ⑦).
    expect(await prisma.customerServiceAiTask.count()).toBe(0)

    // 6) Replay with same key returns same conversation; different payload returns 409 IDEMPOTENCY_KEY_REUSED (#3).
    const replayed = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: productA.id, body: '请问支持续费吗？' })
      .expect(201)
    expect(replayed.body.conversationNo).toBe(convNo)

    await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: productA.id, body: '改了正文' })
      .expect(409)

    // 7) Cross-user & cross-shop 404 isolation.
    await api.get(`/api/pre-sales/${convNo}`).set(authHeader(otherToken)).expect(404)
    await api.post(`/api/pre-sales/${convNo}/read`).set(authHeader(otherToken)).send({ lastReadMessageId: 1 }).expect(404)
    await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(ownerBToken)).expect(404)
    await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(ownerAToken)).expect(200)

    // 8) Buyer later becomes staff of shopA -> excluded from merchant pre-sales list & detail returns 404!
    await prisma.merchantStaff.create({
      data: { merchantId: shopA.id, userId: buyer.id, invitedByUserId: ownerA.id },
    })
    const staffList = await api.get('/api/merchant-support/pre-sales').set(authHeader(buyerToken)).expect(200)
    expect(staffList.body.items).toHaveLength(0)
    await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(buyerToken)).expect(404)

    // 9) Concurrent creation across two shops obeys global open cap via Slot 0 lock (#6 ⑥).
    await prisma.systemConfig.upsert({
      where: { key: 'csPreSalesMaxOpenPerBuyer' },
      create: { key: 'csPreSalesMaxOpenPerBuyer', value: 1 },
      update: { value: 1 },
    })
    const [r1, r2] = await Promise.all([
      api
        .post('/api/pre-sales')
        .set(authHeader(otherToken))
        .set('Idempotency-Key', `cap-a-${randomUUID()}`)
        .send({ sourceType: 'shop', merchantId: shopA.id, body: '并发问店A' }),
      api
        .post('/api/pre-sales')
        .set(authHeader(otherToken))
        .set('Idempotency-Key', `cap-b-${randomUUID()}`)
        .send({ sourceType: 'shop', merchantId: shopB.id, body: '并发问店B' }),
    ])
    expect([r1.status, r2.status].sort()).toEqual([201, 409])
  })

  it('enforces E4 product context switching, unchanged receipt replay, cross-table Slot 0.5 concurrency, DB 4-branch CHECK & V1 attachment rejection', async () => {
    await setRolloutMode('csPreSalesMode', 2)
    await enableGlobalCsAi('all')

    const { user: admin } = await createTestUser('ps-e4-admin@test.local', 'pass1234', 'admin')
    const { user: ownerA, merchant: shopA } = await createTestMerchant('ps-e4-shopa@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '切品店铺A',
    })
    const { user: ownerB, merchant: shopB } = await createTestMerchant('ps-e4-shopb@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '切品店铺B',
    })
    const { user: buyer } = await createTestUser('ps-e4-buyer@test.local', 'pass1234', 'user')
    await prisma.user.updateMany({
      where: { id: { in: [buyer.id, ownerA.id, ownerB.id] } },
      data: { emailVerified: new Date() },
    })

    await provisionShopCsService({
      merchantId: shopA.id,
      ownerUserId: ownerA.id,
      adminUserId: admin.id,
      preSalesEnabled: true,
      preSalesAiEnabled: true,
      withPublishedKnowledge: true,
    })
    await provisionShopCsService({
      merchantId: shopB.id,
      ownerUserId: ownerB.id,
      adminUserId: admin.id,
      preSalesEnabled: true,
      preSalesAiEnabled: false,
    })

    const prodA = await createTestProduct('商品A', 100, 10, [], shopA.id)
    const prodB = await createTestProduct('商品B', 200, 10, [], shopA.id)
    const prodC = await createTestProduct('商品C', 300, 10, [], shopA.id)
    const inactiveProd = await createTestProduct('未归档已下架商品', 100, 10, [], shopA.id)
    await prisma.product.update({ where: { id: inactiveProd.id }, data: { status: 'inactive' } })
    const archivedProd = await createTestProduct('已归档商品', 100, 10, [], shopA.id)
    await prisma.product.update({ where: { id: archivedProd.id }, data: { archivedAt: new Date() } })
    const foreignProd = await createTestProduct('外店商品', 100, 10, [], shopB.id)

    const { accessToken: buyerToken } = await loginAs('ps-e4-buyer@test.local', 'pass1234')

    // V1 attachment rejection at entry (JSON attachments field & multipart).
    const attachJsonRes = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `att-json-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prodA.id, body: '带附件', attachments: ['img1'] })
      .expect(400)
    expect(attachJsonRes.body.error.code).toBe('CS_ATTACHMENTS_NOT_SUPPORTED')

    const attachMultipartRes = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `att-mp-${randomUUID()}`)
      .field('sourceType', 'product')
      .field('productId', String(prodA.id))
      .field('body', '带图片')
      .attach('images', Buffer.from('fake-png'), 'a.png')
      .expect(400)
    expect(attachMultipartRes.body.error.code).toBe('CS_ATTACHMENTS_NOT_SUPPORTED')

    // Create conversation on Product A with disclosure -> enqueues pending AI task with sourceProductIdSnapshot=prodA.id.
    const convA = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `convA-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prodA.id, body: '商品A支持Mac吗？', aiDisclosureVersion: '1.2' })
      .expect(201)
    const convNoA = convA.body.conversationNo as string
    const firstMsgId = convA.body.messages[0].id as number

    const convRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNoA } })
    const initialTask = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: convRow.id, status: 'pending' },
    })
    expect(initialTask.sourceProductIdSnapshot).toBe(prodA.id)

    // Reject cross-shop (404), inactive unarchived (409), archived (409).
    await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `sw-for-${randomUUID()}`)
      .send({ productId: foreignProd.id })
      .expect(404)
    await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `sw-inact-${randomUUID()}`)
      .send({ productId: inactiveProd.id })
      .expect(409)
    await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `sw-arch-${randomUUID()}`)
      .send({ productId: archivedProd.id })
      .expect(409)

    // Switch A -> B: writes product_card(B), preserves initialProductId=A & historical msg snapshot=A, supersedes task A!
    const switchKeyAB = `sw-ab-${randomUUID()}`
    const switchedAB = await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', switchKeyAB)
      .send({ productId: prodB.id })
      .expect(200)
    expect(switchedAB.body.switchOutcome).toBe('switched')
    expect(switchedAB.body.initialProduct.id).toBe(prodA.id)
    expect(switchedAB.body.sourceProduct.id).toBe(prodB.id)
    const cardMsg = switchedAB.body.messages.find((m: { kind: string }) => m.kind === 'product_card')
    expect(cardMsg.contextProductIdSnapshot).toBe(prodB.id)
    expect(switchedAB.body.messages.find((m: { id: number }) => m.id === firstMsgId).contextProductIdSnapshot).toBe(prodA.id)

    const taskAfterSwitch = await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: initialTask.id } })
    expect(taskAfterSwitch.status).toBe('superseded')
    expect(taskAfterSwitch.lastOutcomeCode).toBe('superseded_by_product_switch')

    // No-op switch K -> B (unchanged), then K2 -> C (switched), then out-of-order replay K -> B: MUST NOT overwrite C!
    const keyNoopB = `sw-noop-b-${randomUUID()}`
    const noopRes = await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', keyNoopB)
      .send({ productId: prodB.id })
      .expect(200)
    expect(noopRes.body.switchOutcome).toBe('unchanged')
    expect(noopRes.body.switchMessageId).toBeNull()

    const switchC = await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `sw-c-${randomUUID()}`)
      .send({ productId: prodC.id })
      .expect(200)
    expect(switchC.body.sourceProduct.id).toBe(prodC.id)
    const epochAtC = switchC.body.buyerMessageEpoch as number

    // Out-of-order replay of K -> B and switchKeyAB -> B must replay receipt and keep sourceProduct=C!
    const replayNoopB = await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', keyNoopB)
      .send({ productId: prodB.id })
      .expect(200)
    expect(replayNoopB.body.replayed).toBe(true)
    expect(replayNoopB.body.switchOutcome).toBe('unchanged')
    expect(replayNoopB.body.sourceProduct.id).toBe(prodC.id)
    expect(replayNoopB.body.buyerMessageEpoch).toBe(epochAtC)

    // Round-trip C -> A preserves initialProductId=A and works cleanly.
    const roundTripA = await api
      .post(`/api/pre-sales/${convNoA}/context-product`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `sw-rt-a-${randomUUID()}`)
      .send({ productId: prodA.id })
      .expect(200)
    expect(roundTripA.body.sourceProduct.id).toBe(prodA.id)
    expect(roundTripA.body.initialProduct.id).toBe(prodA.id)

    // Cross-conversation concurrent same-key K: convA unchanged switch vs convB ordinary message (Slot 0.5)!
    const convB = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `convB-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shopB.id, body: '店B咨询' })
      .expect(201)
    const convNoB = convB.body.conversationNo as string

    const sharedKey = `shared-cross-${randomUUID()}`
    const [raceSwitch, raceMsg] = await Promise.all([
      api
        .post(`/api/pre-sales/${convNoA}/context-product`)
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', sharedKey)
        .send({ productId: prodA.id }), // unchanged!
      api
        .post(`/api/pre-sales/${convNoB}/messages`)
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', sharedKey)
        .send({ body: '普通消息并发竞争同键' }),
    ])
    expect([raceSwitch.status, raceMsg.status].sort()).toEqual([200, 409])
    const loser = raceSwitch.status === 409 ? raceSwitch : raceMsg
    expect(loser.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')

    // DB 4-branch CHECK rejects invalid PreSalesMessage combinations.
    await expect(
      prisma.preSalesMessage.create({
        data: {
          conversationId: convRow.id,
          authorUserId: buyer.id,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'product_card',
          body: '非法无商品ID卡片',
          contextProductIdSnapshot: null,
        },
      }),
    ).rejects.toThrow()
  })

  it('enforces E3 handoff, claim/release/reply timers, E1/E2 read cursors & cs.sync, #10 grace anchor + day-6 renewal, and #8 governance', async () => {
    config.notificationRealtime.enabled = true
    await prisma.systemConfig.upsert({
      where: { key: 'notificationEnabled' },
      create: { key: 'notificationEnabled', value: 1 },
      update: { value: 1 },
    })
    await setRolloutMode('csPreSalesMode', 2)
    await enableGlobalCsAi('all')

    const { user: admin } = await createTestUser('ps-life-admin@test.local', 'pass1234', 'admin')
    const { user: owner, merchant: shop } = await createTestMerchant('ps-life-owner@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '全周期店铺',
    })
    const { user: staffA } = await createTestUser('ps-life-staffa@test.local', 'pass1234', 'user')
    const { user: staffB } = await createTestUser('ps-life-staffb@test.local', 'pass1234', 'user')
    const { user: buyer } = await createTestUser('ps-life-buyer@test.local', 'pass1234', 'user')
    await prisma.user.updateMany({
      where: { id: { in: [owner.id, staffA.id, staffB.id, buyer.id] } },
      data: { emailVerified: new Date() },
    })
    await prisma.merchantStaff.createMany({
      data: [
        { merchantId: shop.id, userId: staffA.id, invitedByUserId: owner.id },
        { merchantId: shop.id, userId: staffB.id, invitedByUserId: owner.id },
      ],
    })

    const { periodGroup: group1, entitlement: ent1 } = await provisionShopCsService({
      merchantId: shop.id,
      ownerUserId: owner.id,
      adminUserId: admin.id,
      preSalesEnabled: true,
      preSalesAiEnabled: true,
      withPublishedKnowledge: true,
    })

    const { accessToken: ownerToken } = await loginAs('ps-life-owner@test.local', 'pass1234')
    const { accessToken: buyerToken } = await loginAs('ps-life-buyer@test.local', 'pass1234')
    const { accessToken: staffAToken } = await loginAs('ps-life-staffa@test.local', 'pass1234')
    const { accessToken: staffBToken } = await loginAs('ps-life-staffb@test.local', 'pass1234')

    const created = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `life-c1-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.id, body: '请问怎么发货？', aiDisclosureVersion: '1.2' })
      .expect(201)
    const convNo = created.body.conversationNo as string
    const msg1Id = created.body.messages[0].id as number

    // E3: buyer clicks handoff -> supersedes pending AI task, writes single event, repeat click idempotent, follow-up does NOT enqueue AI!
    const handoff1 = await api.post(`/api/pre-sales/${convNo}/handoff`).set(authHeader(buyerToken)).expect(200)
    expect(handoff1.body.receptionStatus).toBe('waiting_human')
    expect(handoff1.body.handoffApplied).toBe(true)
    expect(await prisma.customerServiceAiTask.count({ where: { status: { in: ['pending', 'leased'] } } })).toBe(0)

    const handoff2 = await api.post(`/api/pre-sales/${convNo}/handoff`).set(authHeader(buyerToken)).expect(200)
    expect(handoff2.body.handoffApplied).toBe(false)
    expect(handoff2.body.messages.filter((m: { eventCode: string | null }) => m.eventCode === 'buyer_requested_human')).toHaveLength(1)

    // Follow-up in waiting_human must NOT enqueue AI.
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `life-f1-${randomUUID()}`)
      .send({ body: '在吗？', aiDisclosureVersion: '1.2' })
      .expect(200)
    expect(await prisma.customerServiceAiTask.count({ where: { status: { in: ['pending', 'leased'] } } })).toBe(0)

    // Activate staffA duty before claiming under Multi-CS P1, and enable shared-read for colleague B unread isolation check.
    await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({ dutyStatus: 'active' }).expect(200)
    await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true }).expect(200)

    // E1: claim emits cs.sync(buyer) even without a bell notification; sets claimExpiresAt because buyer message is unanswered!
    const pgClient = new Client({ connectionString: process.env.DATABASE_URL })
    await pgClient.connect()
    const syncPayloads: string[] = []
    pgClient.on('notification', (m) => { if (m.payload) syncPayloads.push(m.payload) })
    await pgClient.query(`LISTEN ${NOTIFICATION_REALTIME_CHANNEL}`)
    try {
      const claimed = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(authHeader(staffAToken)).expect(200)
      expect(claimed.body.receptionStatus).toBe('human_active')
      expect(claimed.body.claimedBy.id).toBe(staffA.id)
      expect(claimed.body.claimExpiresAt).not.toBeNull()
      await new Promise((r) => setTimeout(r, 80))
      expect(syncPayloads).toContain(serializeCsSyncPgPayload(buyer.id, 'buyer'))
    } finally {
      await pgClient.end()
    }

    // E3: buyer clicks handoff while human_active -> NEVER kicks human!
    const handoffWhileHuman = await api.post(`/api/pre-sales/${convNo}/handoff`).set(authHeader(buyerToken)).expect(200)
    expect(handoffWhileHuman.body.receptionStatus).toBe('human_active')
    expect(handoffWhileHuman.body.handoffApplied).toBe(false)

    // Merchant reply clears claimExpiresAt = null!
    const mReply = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(authHeader(staffAToken))
      .set('Idempotency-Key', `mrep-${randomUUID()}`)
      .send({ body: '你好，马上为你解答！' })
      .expect(200)
    expect(mReply.body.claimExpiresAt).toBeNull()
    const merchantMsgId = mReply.body.messages[mReply.body.messages.length - 1].id as number

    // E1 incremental fetch with afterMessageId & E2 clamped monotonic read cursor + colleague isolation!
    const delta = await api.get(`/api/pre-sales/${convNo}?afterMessageId=${msg1Id}`).set(authHeader(buyerToken)).expect(200)
    expect(delta.body.messages.every((m: { id: number }) => m.id > msg1Id)).toBe(true)
    expect(delta.body.unreadCount).toBe(1)

    // Out-of-range read cursor gets clamped to max message id; lower value cannot roll back (GREATEST).
    const read1 = await api.post(`/api/pre-sales/${convNo}/read`).set(authHeader(buyerToken)).send({ lastReadMessageId: 999_999 }).expect(200)
    expect(read1.body.lastReadMessageId).toBe(merchantMsgId)
    const read2 = await api.post(`/api/pre-sales/${convNo}/read`).set(authHeader(buyerToken)).send({ lastReadMessageId: msg1Id }).expect(200)
    expect(read2.body.lastReadMessageId).toBe(merchantMsgId)

    // Colleague A marks read -> colleague B still sees unreadCount = 2 (buyer sent 2 messages)!
    await api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(authHeader(staffAToken)).send({ lastReadMessageId: merchantMsgId }).expect(200)
    const detailA = await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(staffAToken)).expect(200)
    const detailB = await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(staffBToken)).expect(200)
    expect(detailA.body.unreadCount).toBe(0)
    expect(detailB.body.unreadCount).toBe(2)

    // #8 Suspended shop: blocks new pre-sales, allows existing conversation manual reply!
    await decideMerchant(admin.id, shop.id, 'suspend', { reasonCode: 'check', note: 'test suspend' }, `susp-${randomUUID()}`)
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(authHeader(staffAToken))
      .set('Idempotency-Key', `mrep-susp-${randomUUID()}`)
      .send({ body: '停用期间人工收尾回复' })
      .expect(200)
    await decideMerchant(admin.id, shop.id, 'restore', { reasonCode: 'ok', note: 'restore' }, `rest-${randomUUID()}`)

    // #10 Natural expiry (cron delayed 2 hours!) -> anchors strictly to original endsAt + 7d; day-6 renewal opens NEW conversation!
    const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    await prisma.customerServiceEntitlement.update({
      where: { id: ent1.id },
      data: {
        startsAt: new Date(sixDaysAgo.getTime() - 30 * 24 * 60 * 60 * 1000),
        originalEndsAt: sixDaysAgo,
        endsAt: sixDaysAgo,
      },
    })
    // Before cron runs, detail already reports logical grace anchored strictly to sixDaysAgo + 7d!
    const logicalGrace = await api.get(`/api/pre-sales/${convNo}`).set(authHeader(buyerToken)).expect(200)
    expect(logicalGrace.body.status).toBe('grace')
    expect(new Date(logicalGrace.body.graceCloseAt).getTime()).toBe(sixDaysAgo.getTime() + 7 * 24 * 60 * 60 * 1000)

    // Day-6 renewal: old group marked grace, new active group created -> same buyer can open a brand-new `open` conversation!
    await prisma.customerServicePeriodGroup.update({
      where: { id: group1.id },
      data: {
        status: 'grace',
        serviceEndedAt: sixDaysAgo,
        graceCloseAt: new Date(sixDaysAgo.getTime() + 7 * 24 * 60 * 60 * 1000),
      },
    })
    await prisma.customerServiceEntitlement.update({
      where: { id: ent1.id },
      data: { status: 'expired', endedAt: sixDaysAgo, endReason: 'expired_natural' },
    })
    await provisionShopCsService({
      merchantId: shop.id,
      ownerUserId: owner.id,
      adminUserId: admin.id,
      preSalesEnabled: true,
      preSalesAiEnabled: false,
    })
    const newPeriodConv = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `renew-c2-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.id, body: '新服务期开启新会话' })
      .expect(201)
    expect(newPeriodConv.body.conversationNo).not.toBe(convNo)

    // Move old group past original endsAt + 7d -> write to old conv rejected real-time (409) BEFORE cron runs, then cron closes it!
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await prisma.customerServicePeriodGroup.update({
      where: { id: group1.id },
      data: {
        serviceEndedAt: eightDaysAgo,
        graceCloseAt: new Date(eightDaysAgo.getTime() + 7 * 24 * 60 * 60 * 1000),
      },
    })
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `past-grace-${randomUUID()}`)
      .send({ body: '超过7天尝试发言' })
      .expect(409)

    const cronRes = await closeExpiredGracePreSalesConversations()
    expect(cronRes.closed).toBe(1)
    const closedRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
    expect(closedRow.status).toBe('closed')
    expect(closedRow.closeReason).toBe('service_grace_ended')

    // #8 Owner banned -> merchant workbench returns 403, buyer write to newPeriodConv returns 409 (read-only)!
    await createBan(admin.id, owner.id, `ban-own-${randomUUID()}`, {
      reasonCode: 'fraud',
      reason: 'ban shop owner',
      expiresAt: null,
    })
    await api.get(`/api/merchant-support/pre-sales/${newPeriodConv.body.conversationNo}`).set(authHeader(staffAToken)).expect(403)
    await api
      .post(`/api/pre-sales/${newPeriodConv.body.conversationNo}/messages`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `after-ban-${randomUUID()}`)
      .send({ body: '封禁后尝试发言' })
      .expect(409)
    await api.get(`/api/pre-sales/${newPeriodConv.body.conversationNo}`).set(authHeader(buyerToken)).expect(200)
  })

  it('serializes #8 concurrent owner ban with pre-sales creation (Slot 3 lock) and #3 concurrent same-key buyer messages', async () => {
    await setRolloutMode('csPreSalesMode', 2)
    const { user: admin } = await createTestUser('ps-race-admin@test.local', 'pass1234', 'admin')
    const { user: owner, merchant: shop } = await createTestMerchant('ps-race-owner@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '竞态店铺',
    })
    const { user: buyer } = await createTestUser('ps-race-buyer@test.local', 'pass1234', 'user')
    await prisma.user.updateMany({
      where: { id: { in: [owner.id, buyer.id] } },
      data: { emailVerified: new Date() },
    })
    await provisionShopCsService({
      merchantId: shop.id,
      ownerUserId: owner.id,
      adminUserId: admin.id,
      preSalesEnabled: true,
      preSalesAiEnabled: false,
    })

    const { accessToken: buyerToken } = await loginAs('ps-race-buyer@test.local', 'pass1234')

    // 1) Concurrent same-key buyer message replay produces strictly 1 message.
    const conv = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `race-c1-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.id, body: '开场问题' })
      .expect(201)
    const convNo = conv.body.conversationNo as string

    const dupKey = `dup-msg-${randomUUID()}`
    const [m1, m2] = await Promise.all([
      api
        .post(`/api/pre-sales/${convNo}/messages`)
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', dupKey)
        .send({ body: '断线重放同一条消息' }),
      api
        .post(`/api/pre-sales/${convNo}/messages`)
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', dupKey)
        .send({ body: '断线重放同一条消息' }),
    ])
    expect(m1.status).toBe(200)
    expect(m2.status).toBe(200)
    const convRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
    const dupMessages = await prisma.preSalesMessage.findMany({
      where: { conversationId: convRow.id, body: '断线重放同一条消息' },
    })
    expect(dupMessages).toHaveLength(1)

    // 2) Concurrent createBan(owner) vs new pre-sales creation by another buyer: Slot 3 serializes with zero deadlock.
    const { user: buyer2 } = await createTestUser('ps-race-buyer2@test.local', 'pass1234', 'user')
    await prisma.user.update({ where: { id: buyer2.id }, data: { emailVerified: new Date() } })
    const { accessToken: buyer2Token } = await loginAs('ps-race-buyer2@test.local', 'pass1234')

    const [banResult, createResult] = await Promise.all([
      createBan(admin.id, owner.id, `race-ban-${randomUUID()}`, {
        reasonCode: 'abuse',
        reason: 'concurrent ban test',
        expiresAt: null,
      }),
      api
        .post('/api/pre-sales')
        .set(authHeader(buyer2Token))
        .set('Idempotency-Key', `race-c2-${randomUUID()}`)
        .send({ sourceType: 'shop', merchantId: shop.id, body: '并发建单' }),
    ])
    expect(banResult.effective).toBe(true)
    expect([201, 409]).toContain(createResult.status)

    // After ban has committed, any subsequent creation MUST be rejected with 409.
    const { user: buyer3 } = await createTestUser('ps-race-buyer3@test.local', 'pass1234', 'user')
    await prisma.user.update({ where: { id: buyer3.id }, data: { emailVerified: new Date() } })
    const { accessToken: buyer3Token } = await loginAs('ps-race-buyer3@test.local', 'pass1234')
    await api
      .post('/api/pre-sales')
      .set(authHeader(buyer3Token))
      .set('Idempotency-Key', `race-c3-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.id, body: '封禁后建单' })
      .expect(409)
  })
})
