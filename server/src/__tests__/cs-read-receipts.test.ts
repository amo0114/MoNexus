import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { CS_PLATFORM_CONFIG_LOCK_CLASS } from '../lib/csLocks.js'
import { csSyncSignalsTotal } from '../lib/metrics.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
} from '../modules/legal/documents.js'
import { NOTIFICATION_REALTIME_CHANNEL } from '../modules/notifications/realtime/constants.js'
import { serializeCsSyncPgPayload } from '../modules/notifications/realtime/protocol.js'
import { publishAfterSalesAiMessageInTx } from '../modules/support/aiPublish.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled
const origLegalEnabled = config.legalPages.enabled
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

beforeEach(() => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  config.notificationRealtime.enabled = true
})

afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.notificationRealtime.enabled = origRealtimeEnabled
  config.legalPages.enabled = origLegalEnabled
})

async function verifiedSession(email: string, role: 'user' | 'admin' = 'user', balance = 5000) {
  const { user, password } = await createTestUser(email, 'Pass1234!', role, balance)
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  const { accessToken } = await loginAs(email, password)
  return { user, token: accessToken, h: authHeader(accessToken) }
}

async function createVerifiedShop(email: string, name: string) {
  const { user, merchant, password } = await createTestMerchant(email, 'Pass1234!', {
    status: 'active',
    name,
  })
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  const { accessToken } = await loginAs(email, password)
  return { user, merchant, token: accessToken, h: authHeader(accessToken) }
}

async function addShopStaff(ownerH: Record<string, string>, email: string) {
  const staff = await verifiedSession(email)
  const invite = await api.post('/api/merchant-support/staff/invites').set(ownerH).expect(201)
  await api.post('/api/merchant-support/join').set(staff.h).send({ token: invite.body.token }).expect(200)
  return staff
}

async function setConfig(key: string, value: number) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

async function provisionPreSalesShop(merchantId: number, ownerUserId: number, adminUserId: number) {
  const now = new Date()
  const startsAt = new Date(now.getTime() - 60_000)
  const endsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `RR_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: '已读测试套餐',
      planType: 'paid',
      durationDays: 30,
      includedReplies: 100,
      pricePoints: 100,
      createdByUserId: adminUserId,
      updatedByUserId: adminUserId,
    },
  })
  const chargeLog = await prisma.pointLog.create({
    data: { userId: ownerUserId, type: 'out', amount: 100, balanceAfter: 4900, reason: '购买客服套餐' },
  })
  const po = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261223-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      merchantId,
      buyerUserId: ownerUserId,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: 'paid',
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: 100,
      pricePointsSnapshot: 100,
      status: 'completed',
      idempotencyKey: `po-${randomUUID()}`,
      requestPayloadHash: 'a'.repeat(64),
      chargePointLogId: chargeLog.id,
      chargedPoints: 100,
    },
  })
  const periodGroup = await prisma.customerServicePeriodGroup.create({
    data: { merchantId, status: 'active' },
  })
  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId,
      periodGroupId: periodGroup.id,
      purchaseOrderId: po.id,
      planType: 'paid',
      status: 'active',
      startsAt,
      originalEndsAt: endsAt,
      endsAt,
      includedReplies: 100,
      remainingReplies: 100,
      usedReplies: 0,
    },
  })
  const preview = await prisma.merchantCsPreviewPass.create({
    data: {
      merchantId,
      draftHash: 'b'.repeat(64),
      promptVersion: 'v1',
      validatorVersion: 'v1',
      previewSuiteVersion: 'v1',
      caseResults: { ok: true },
      allPassed: true,
      confirmedByUserId: ownerUserId,
      confirmedAt: now,
    },
  })
  const knowledgeVersion = await prisma.merchantCsKnowledgeVersion.create({
    data: {
      merchantId,
      versionNo: 1,
      snapshotHash: 'b'.repeat(64),
      serviceOverviewSnapshot: '本店提供自动发货数字服务',
      serviceHoursTextSnapshot: '每日 09:00-22:00',
      policyBoundarySnapshot: '不承诺站外退款',
      handoffRuleSnapshot: '无法回答时转人工',
      faqItemsSnapshot: [{ itemId: 'faq-1', question: '发货多久生效', approvedAnswer: '默认自动发货' }],
      publishedByUserId: ownerUserId,
      previewPassId: preview.id,
      legalConsentVersion: '1.2',
    },
  })
  await prisma.merchantCsConfig.upsert({
    where: { merchantId },
    create: { merchantId, preSalesEnabled: true, preSalesAiEnabled: false, afterSalesAiEnabled: false },
    update: { preSalesEnabled: true },
  })
  return { entitlement, knowledgeVersion }
}

async function openCsSyncListener() {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const payloads: string[] = []
  client.on('notification', (msg) => {
    if (msg.channel === NOTIFICATION_REALTIME_CHANNEL && msg.payload) {
      payloads.push(msg.payload)
    }
  })
  await client.query(`LISTEN "${NOTIFICATION_REALTIME_CHANNEL}"`)
  return {
    payloads,
    clear() {
      payloads.length = 0
    },
    async flush(ms = 60) {
      await new Promise((resolve) => setTimeout(resolve, ms))
      return [...payloads]
    },
    async close() {
      await client.end()
    },
  }
}

async function waitForCondition<T>(
  probe: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastValue = await probe()
  while (!predicate(lastValue) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    lastValue = await probe()
  }
  return lastValue
}

async function createMerchantOrder(buyerUserId: number, merchantId: number) {
  const product = await createTestProduct('售后已读测试商品', 100, 3, ['k1', 'k2', 'k3'], merchantId)
  const order = await prisma.order.create({
    data: {
      userId: buyerUserId,
      merchantId,
      productId: product.id,
      price: 100,
      status: 'delivered',
      orderNo: `MN20261223-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
    },
  })
  return { product, orderId: order.id }
}

describe('Customer Service Read Receipts Foundation (PR 1)', () => {
  it('enforces ConversationReceiptState DB CHECK constraints and unique key', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO "ConversationReceiptState" ("conversationType", "conversationId", "readerSide", "lastViewedPublicMessageId", "updatedAt")
        VALUES ('invalid', 1, 'merchant', 10, NOW())
      `,
    ).rejects.toThrow(/ConversationReceiptState_conversationType_check/)

    await expect(
      prisma.$executeRaw`
        INSERT INTO "ConversationReceiptState" ("conversationType", "conversationId", "readerSide", "lastViewedPublicMessageId", "updatedAt")
        VALUES ('pre_sales', 1, 'buyer', 10, NOW())
      `,
    ).rejects.toThrow(/ConversationReceiptState_readerSide_check/)

    await expect(
      prisma.$executeRaw`
        INSERT INTO "ConversationReceiptState" ("conversationType", "conversationId", "readerSide", "lastViewedPublicMessageId", "updatedAt")
        VALUES ('support', 1, 'merchant', -1, NOW())
      `,
    ).rejects.toThrow(/ConversationReceiptState_lastViewedPublicMessageId_check/)
  })

  it('handles pre-sales monotonic receipts, incremental sync, concurrency dedup, eligibility checks, cutoff boundary, and defense-in-depth projection', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('rr-ps-admin@test.local', 'admin')
    const shop = await createVerifiedShop('rr-ps-owner@test.local', '售前已读测试店')
    const staffA = await addShopStaff(shop.h, 'rr-ps-staff-a@test.local')
    const staffB = await addShopStaff(shop.h, 'rr-ps-staff-b@test.local')
    const buyer = await verifiedSession('rr-ps-buyer@test.local')
    const otherBuyer = await verifiedSession('rr-ps-other-buyer@test.local')

    const { entitlement, knowledgeVersion } = await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const prodA = await createTestProduct('售前商品A', 120, 5, ['a1', 'a2'], shop.merchant.id)
    const prodB = await createTestProduct('售前商品B', 150, 5, ['b1', 'b2'], shop.merchant.id)

    const created = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps-create-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prodA.id, body: '请问商品A支持哪些地区？' })
      .expect(201)
    const convNo = created.body.conversationNo as string
    const msg1Id = created.body.messages[0].id as number

    const followUp = await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `ps-msg2-${randomUUID()}`)
      .send({ body: '另外发货要多久？' })
      .expect(200)
    const msg2Id = followUp.body.messages[followUp.body.messages.length - 1].id as number

    // Context product card + system event + merchant human reply + AI reply + another buyer's conversation message.
    const switched = await api
      .post(`/api/pre-sales/${convNo}/context-product`)
      .set(buyer.h)
      .set('Idempotency-Key', `ps-ctx-${randomUUID()}`)
      .send({ productId: prodB.id })
      .expect(200)
    const productCardMsg = switched.body.messages.find((m: { kind: string }) => m.kind === 'product_card')
    expect(productCardMsg).toBeDefined()

    const handoff = await api.post(`/api/pre-sales/${convNo}/handoff`).set(buyer.h).expect(200)
    const eventMsg = handoff.body.messages.find((m: { kind: string }) => m.kind === 'event')
    expect(eventMsg).toBeDefined()

    // Multi-CS P1: activate staffA duty and claim convNo before replying / advancing public receipts.
    await api.put('/api/merchant-support/duty-status').set(staffA.h).send({ dutyStatus: 'active' }).expect(200)
    const claimPs = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staffA.h).expect(200)
    const psEpoch = claimPs.body.viewerAccess.publicReceiptEpoch as string
    expect(psEpoch).toBeTruthy()
    await api.put('/api/merchant-support/settings/shared-read').set(shop.h).send({ enabled: true }).expect(200)

    const mReply = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', `ps-mrep-${randomUUID()}`)
      .send({ body: '都是即时自动发货的' })
      .expect(200)
    const merchantReplyId = mReply.body.messages[mReply.body.messages.length - 1].id as number

    const convRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
    const aiTask = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: convRow.id,
        merchantId: shop.merchant.id,
        triggerMessageId: msg2Id,
        buyerMessageEpoch: convRow.buyerMessageEpoch,
        entitlementId: entitlement.id,
        knowledgeVersionIdSnapshot: knowledgeVersion.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        status: 'published',
        scheduledRunAt: new Date(),
        completedAt: new Date(),
      },
    })
    const aiMsg = await prisma.preSalesMessage.create({
      data: {
        conversationId: convRow.id,
        authorUserId: null,
        authorRole: 'merchant',
        senderType: 'ai',
        kind: 'message',
        body: 'AI 客服补充说明',
        aiTaskId: aiTask.id,
      },
    })

    const otherConv = await api
      .post('/api/pre-sales')
      .set(otherBuyer.h)
      .set('Idempotency-Key', `ps-other-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '别的买家的咨询' })
      .expect(201)
    const otherBuyerMsgId = otherConv.body.messages[0].id as number

    // Initial state: buyer sees peerReadReceipt: null; merchant sees receiptEffectiveAt.
    const initialBuyer = await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)
    expect(initialBuyer.body.peerReadReceipt).toBeNull()
    const initialMerchant = await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(staffA.h).expect(200)
    expect(initialMerchant.body.receiptEffectiveAt).toBe(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString())

    // Schema guard: publicReceiptMessageId > lastReadMessageId -> 400; buyer /read with publicReceiptMessageId -> 400.
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(staffA.h)
      .send({ lastReadMessageId: msg1Id, publicReceiptMessageId: msg2Id })
      .expect(400)
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(staffA.h)
      .send({ lastReadMessageId: msg1Id, publicReceiptMessageId: 0 })
      .expect(400)
    await api
      .post(`/api/pre-sales/${convNo}/read`)
      .set(buyer.h)
      .send({ lastReadMessageId: merchantReplyId, publicReceiptMessageId: msg1Id })
      .expect(400)

    const listener = await openCsSyncListener()
    try {
      const buyerSignal = serializeCsSyncPgPayload(buyer.user.id, 'buyer')
      const staffASignal = serializeCsSyncPgPayload(staffA.user.id, 'merchant')

      // 1) Merchant /read WITHOUT publicReceiptMessageId -> clears personal unread, zero receipt, 1 self sync, 0 buyer sync.
      const r1 = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: aiMsg.id })
        .expect(200)
      expect(r1.body.lastReadMessageId).toBe(aiMsg.id)
      expect(r1.body.publicReceiptMessageId).toBeNull()
      let events = await listener.flush()
      expect(events.filter((p) => p === staffASignal)).toHaveLength(1)
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)
      expect(await prisma.conversationReceiptState.count()).toBe(0)

      // 2) Duplicate personal /read -> ZERO cs.sync emitted (no-op suppression).
      listener.clear()
      await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: aiMsg.id })
        .expect(200)
      events = await listener.flush()
      expect(events).toHaveLength(0)

      // 3) Ineligible targets: merchant reply, AI reply, event, product_card, cross-conv msg, nonexistent ID -> all no-op.
      listener.clear()
      for (const badId of [
        merchantReplyId,
        aiMsg.id,
        eventMsg.id as number,
        productCardMsg.id as number,
        otherBuyerMsgId,
        999_999_999,
      ]) {
        const res = await api
          .post(`/api/merchant-support/pre-sales/${convNo}/read`)
          .set(staffA.h)
          .send({ lastReadMessageId: Math.max(aiMsg.id, badId), publicReceiptMessageId: badId, publicReceiptEpoch: psEpoch })
          .expect(200)
        expect(res.body.publicReceiptMessageId).toBeNull()
      }
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)
      expect(await prisma.conversationReceiptState.count()).toBe(0)

      // 4) Eligible buyer message msg1 -> advances receipt to msg1, emits 0 self sync & strictly 1 buyer sync.
      listener.clear()
      const r2 = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg1Id, publicReceiptEpoch: psEpoch })
        .expect(200)
      expect(r2.body.publicReceiptMessageId).toBe(msg1Id)
      events = await listener.flush()
      expect(events.filter((p) => p === staffASignal)).toHaveLength(0)
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)

      // Buyer full detail AND incremental ?afterMessageId=aiMsg.id (empty messages) both return minimal peerReadReceipt.
      const buyerFull = await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)
      expect(buyerFull.body.peerReadReceipt).toEqual({ lastReadMessageId: msg1Id })
      expect(Object.keys(buyerFull.body.peerReadReceipt)).toEqual(['lastReadMessageId'])

      const buyerDelta = await api.get(`/api/pre-sales/${convNo}?afterMessageId=${aiMsg.id}`).set(buyer.h).expect(200)
      expect(buyerDelta.body.messages).toEqual([])
      expect(buyerDelta.body.peerReadReceipt).toEqual({ lastReadMessageId: msg1Id })
      expect(Object.keys(buyerDelta.body.peerReadReceipt)).toEqual(['lastReadMessageId'])

      // 5) Concurrent 5-way advance to msg2 by authorized claimant (plus bystander staffB/owner suppressed) -> strictly 1 buyer cs.sync.
      listener.clear()
      const concurrentResponses = await Promise.all([
        api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(staffA.h).send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch }),
        api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(staffA.h).send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch }),
        api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(staffA.h).send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch }),
        api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(staffA.h).send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch }),
        api.post(`/api/merchant-support/pre-sales/${convNo}/read`).set(staffA.h).send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch }),
      ])
      for (const res of concurrentResponses) {
        expect(res.status).toBe(200)
        expect(res.body.publicReceiptMessageId).toBe(msg2Id)
      }
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)

      // 6) Regressive replay (msg1 < msg2) -> stays at msg2, 0 buyer sync; bystander staffB returns null.
      listener.clear()
      const regressive = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg1Id, publicReceiptEpoch: psEpoch })
        .expect(200)
      expect(regressive.body.publicReceiptMessageId).toBe(msg2Id)
      const bystanderRead = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffB.h)
        .send({ lastReadMessageId: aiMsg.id, publicReceiptMessageId: msg2Id, publicReceiptEpoch: psEpoch })
        .expect(200)
      expect(bystanderRead.body.publicReceiptMessageId).toBeNull()
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)

      // 7) Buyer personal /read advances once -> 1 buyer self sync; duplicate replay -> 0 sync.
      listener.clear()
      await api.post(`/api/pre-sales/${convNo}/read`).set(buyer.h).send({ lastReadMessageId: aiMsg.id }).expect(200)
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)
      listener.clear()
      await api.post(`/api/pre-sales/${convNo}/read`).set(buyer.h).send({ lastReadMessageId: aiMsg.id }).expect(200)
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)

      // 8) Historical cutoff boundary: 1ms before cutoff rejected; exact cutoff accepted.
      await prisma.conversationReceiptState.deleteMany({ where: { conversationType: 'pre_sales', conversationId: convRow.id } })
      const preCutoffMsg = await prisma.preSalesMessage.create({
        data: {
          conversationId: convRow.id,
          authorUserId: buyer.user.id,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'message',
          body: '历史生效前消息',
          createdAt: new Date(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime() - 1),
        },
      })
      const exactCutoffMsg = await prisma.preSalesMessage.create({
        data: {
          conversationId: convRow.id,
          authorUserId: buyer.user.id,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'message',
          body: '边界生效消息',
          createdAt: new Date(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime()),
        },
      })

      listener.clear()
      const preRes = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: exactCutoffMsg.id, publicReceiptMessageId: preCutoffMsg.id, publicReceiptEpoch: psEpoch })
        .expect(200)
      expect(preRes.body.publicReceiptMessageId).toBeNull()
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)

      // Defense-in-depth read check: corrupted DB row pointing to preCutoffMsg still projects null on buyer detail.
      await prisma.conversationReceiptState.create({
        data: {
          conversationType: 'pre_sales',
          conversationId: convRow.id,
          readerSide: 'merchant',
          lastViewedPublicMessageId: preCutoffMsg.id,
        },
      })
      const badRowDetail = await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)
      expect(badRowDetail.body.peerReadReceipt).toBeNull()
      await prisma.conversationReceiptState.deleteMany({ where: { conversationType: 'pre_sales', conversationId: convRow.id } })

      // Exact cutoff message IS eligible and advances receipt cleanly.
      listener.clear()
      const exactRes = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: exactCutoffMsg.id, publicReceiptMessageId: exactCutoffMsg.id, publicReceiptEpoch: psEpoch })
        .expect(200)
      expect(exactRes.body.publicReceiptMessageId).toBe(exactCutoffMsg.id)
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)
    } finally {
      await listener.close()
    }
  })

  it('handles after-sales receipts, image-only buyer messages, internal note & admin isolation, platform null, and AI publish independence', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('rr-as-admin@test.local', 'admin')
    const shop = await createVerifiedShop('rr-as-owner@test.local', '售后已读测试店')
    const staffA = await addShopStaff(shop.h, 'rr-as-staff-a@test.local')
    const staffB = await addShopStaff(shop.h, 'rr-as-staff-b@test.local')
    const buyer = await verifiedSession('rr-as-buyer@test.local')
    const buyer2 = await verifiedSession('rr-as-buyer2@test.local')

    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id)
    const { orderId: order2Id } = await createMerchantOrder(buyer2.user.id, shop.merchant.id)

    const convRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `as-create-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'usage')
      .field('body', '你好，核对一下订单交付说明')
      .expect(201)
    const ticketNo = convRes.body.ticketNo as string
    const msg1Id = convRes.body.messages[0].id as number

    // Buyer sends an image-only public message (body === '') -> MUST be eligible for read receipt.
    const imgReply = await api
      .post(`/api/support/tickets/${ticketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `as-img-${randomUUID()}`)
      .attach('files', ONE_PX_PNG, { filename: 'proof.png', contentType: 'image/png' })
      .expect(200)
    const imgMsg = imgReply.body.messages.find(
      (m: { kind: string; author: string; body: string; attachments: unknown[] }) =>
        m.kind === 'message' && m.author === 'requester' && m.body === '' && m.attachments.length === 1,
    )
    expect(imgMsg).toBeDefined()
    const imgMsgId = imgMsg.id as number

    // Multi-CS P1: activate staffA duty and claim ticketNo before internal notes / public replies / receipts.
    await api.put('/api/merchant-support/duty-status').set(staffA.h).send({ dutyStatus: 'active' }).expect(200)
    const claimAs = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staffA.h).expect(200)
    const asEpoch = claimAs.body.viewerAccess.publicReceiptEpoch as string
    expect(asEpoch).toBeTruthy()
    expect(staffB.user.id).toBeGreaterThan(0)

    // Merchant internal note + merchant public reply.
    const noteRes = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', `as-note-${randomUUID()}`)
      .field('body', '内部核查备注，不给买家看')
      .field('internal', 'true')
      .expect(200)
    const merchantInternalId = noteRes.body.messages[noteRes.body.messages.length - 1].id as number

    const pubReply = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', `as-mrep-${randomUUID()}`)
      .field('body', '好的，马上核实')
      .field('internal', 'false')
      .expect(200)
    const merchantPublicId = pubReply.body.messages[pubReply.body.messages.length - 1].id as number

    // Escalate so admin can write internal note and public reply; also create another buyer's ticket for cross-ticket isolation.
    const escalated = await api.post(`/api/support/tickets/${ticketNo}/escalate`).set(buyer.h).expect(200)
    const escalateEvent = escalated.body.messages.find((m: { kind: string }) => m.kind === 'event')
    expect(escalateEvent).toBeDefined()

    const adminNote = await api
      .post(`/api/admin/support-tickets/${ticketNo}/messages`)
      .set(admin.h)
      .set('Idempotency-Key', `as-anote-${randomUUID()}`)
      .field('body', '平台内部记录')
      .field('internal', 'true')
      .expect(200)
    const adminInternalId = adminNote.body.messages[adminNote.body.messages.length - 1].id as number

    const adminPub = await api
      .post(`/api/admin/support-tickets/${ticketNo}/messages`)
      .set(admin.h)
      .set('Idempotency-Key', `as-apub-${randomUUID()}`)
      .field('body', '平台已介入协助处理')
      .field('internal', 'false')
      .expect(200)
    const adminPublicId = adminPub.body.messages[adminPub.body.messages.length - 1].id as number

    const otherTicketRes = await api
      .post('/api/support/conversations')
      .set(buyer2.h)
      .set('Idempotency-Key', `as-other-${randomUUID()}`)
      .field('orderId', String(order2Id))
      .field('category', 'usage')
      .field('body', '另一个买家的售后消息')
      .expect(201)
    const otherBuyerMsgId = otherTicketRes.body.messages[0].id as number

    // Merchant detail exposes receiptEffectiveAt.
    const merchDetail = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(staffA.h).expect(200)
    expect(merchDetail.body.receiptEffectiveAt).toBe(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString())

    // Buyer / admin /read reject unexpected publicReceiptMessageId with 400.
    await api
      .post(`/api/support/tickets/${ticketNo}/read`)
      .set(buyer.h)
      .send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: msg1Id })
      .expect(400)
    await api
      .post(`/api/admin/support-tickets/${ticketNo}/read`)
      .set(admin.h)
      .send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: msg1Id })
      .expect(400)

    const listener = await openCsSyncListener()
    try {
      const buyerSignal = serializeCsSyncPgPayload(buyer.user.id, 'buyer')
      const adminSignal = serializeCsSyncPgPayload(admin.user.id, 'admin')

      // Admin /read updates only admin personal cursor (1 self sync on advance, 0 on replay) and NEVER writes ConversationReceiptState.
      await api
        .post(`/api/admin/support-tickets/${ticketNo}/read`)
        .set(admin.h)
        .send({ lastReadMessageId: adminPublicId })
        .expect(200)
      let events = await listener.flush()
      expect(events.filter((p) => p === adminSignal)).toHaveLength(1)
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)
      expect(await prisma.conversationReceiptState.count()).toBe(0)

      listener.clear()
      await api
        .post(`/api/admin/support-tickets/${ticketNo}/read`)
        .set(admin.h)
        .send({ lastReadMessageId: adminPublicId })
        .expect(200)
      events = await listener.flush()
      expect(events).toHaveLength(0)

      // Merchant /read with ineligible targets (merchant internal note, merchant public reply, admin internal/public, event, cross-ticket) -> all no-op.
      listener.clear()
      for (const badId of [
        merchantInternalId,
        merchantPublicId,
        adminInternalId,
        adminPublicId,
        escalateEvent.id as number,
        otherBuyerMsgId,
        999_999_999,
      ]) {
        const res = await api
          .post(`/api/merchant-support/tickets/${ticketNo}/read`)
          .set(staffA.h)
          .send({ lastReadMessageId: Math.max(adminPublicId, badId), publicReceiptMessageId: badId, publicReceiptEpoch: asEpoch })
          .expect(200)
        expect(res.body.publicReceiptMessageId).toBeNull()
      }
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)

      // Advance to buyer text msg1 -> 1 buyer sync, full & incremental ?afterMessageId detail expose peerReadReceipt.
      listener.clear()
      const r1 = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: msg1Id, publicReceiptEpoch: asEpoch })
        .expect(200)
      expect(r1.body.publicReceiptMessageId).toBe(msg1Id)
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)

      const buyerDelta = await api.get(`/api/support/tickets/${ticketNo}?afterMessageId=${adminPublicId}`).set(buyer.h).expect(200)
      expect(buyerDelta.body.messages).toEqual([])
      expect(buyerDelta.body.peerReadReceipt).toEqual({ lastReadMessageId: msg1Id })
      expect(Object.keys(buyerDelta.body.peerReadReceipt)).toEqual(['lastReadMessageId'])

      // Concurrent 3-way advance to image-only buyer message imgMsgId by authorized claimant -> strictly 1 buyer sync.
      listener.clear()
      const concurrent = await Promise.all([
        api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(staffA.h).send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: imgMsgId, publicReceiptEpoch: asEpoch }),
        api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(staffA.h).send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: imgMsgId, publicReceiptEpoch: asEpoch }),
        api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(staffA.h).send({ lastReadMessageId: adminPublicId, publicReceiptMessageId: imgMsgId, publicReceiptEpoch: asEpoch }),
      ])
      for (const res of concurrent) {
        expect(res.status).toBe(200)
        expect(res.body.publicReceiptMessageId).toBe(imgMsgId)
      }
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(1)

      // Platform ticket NEVER projects peerReadReceipt even if a rogue receipt row exists in DB.
      const platformRes = await api
        .post('/api/support/tickets')
        .set(buyer.h)
        .set('Idempotency-Key', `plat-${randomUUID()}`)
        .field('requesterRole', 'user')
        .field('category', 'other')
        .field('subject', '平台咨询测试')
        .field('body', '请问平台规则')
        .expect(201)
      const platformTicketNo = platformRes.body.ticketNo as string
      const platformMsgId = platformRes.body.messages[0].id as number
      const platformTicketRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: platformTicketNo } })
      await prisma.conversationReceiptState.create({
        data: {
          conversationType: 'support',
          conversationId: platformTicketRow.id,
          readerSide: 'merchant',
          lastViewedPublicMessageId: platformMsgId,
        },
      })
      const platformDetail = await api.get(`/api/support/tickets/${platformTicketNo}`).set(buyer.h).expect(200)
      expect(platformDetail.body.peerReadReceipt).toBeNull()

      // Defense-in-depth read check on merchant after-sales ticket: rogue DB row pointing to internal note or pre-cutoff message projects null.
      const ticketRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
      const preCutoffSupportMsg = await prisma.supportTicketMessage.create({
        data: {
          ticketId: ticketRow.id,
          authorUserId: buyer.user.id,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: '售后生效前历史消息',
          createdAt: new Date(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime() - 1),
        },
      })
      for (const badStoredId of [merchantInternalId, preCutoffSupportMsg.id]) {
        await prisma.conversationReceiptState.update({
          where: {
            conversationType_readerSide_conversationId: {
              conversationType: 'support',
              readerSide: 'merchant',
              conversationId: ticketRow.id,
            },
          },
          data: { lastViewedPublicMessageId: badStoredId },
        })
        const rogueDetail = await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)
        expect(rogueDetail.body.peerReadReceipt).toBeNull()
      }

      // AI publish (after-sales) continues working with v1.2, NEVER creates/advances ConversationReceiptState,
      // and merchant /read targeting the AI message ID is rejected as a no-op.
      const { entitlement: asEnt, knowledgeVersion: asKv } = await provisionPreSalesShop(
        shop.merchant.id,
        shop.user.id,
        admin.user.id,
      )
      const aiOrder = await createMerchantOrder(buyer.user.id, shop.merchant.id)
      const aiTicket = await api
        .post('/api/support/conversations')
        .set(buyer.h)
        .set('Idempotency-Key', `as-ai-${randomUUID()}`)
        .field('orderId', String(aiOrder.orderId))
        .field('category', 'usage')
        .field('body', 'AI 补位不推进已读测试')
        .field('aiDisclosureVersion', CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION)
        .expect(201)
      const aiTicketNo = aiTicket.body.ticketNo as string
      const aiBuyerMsgId = aiTicket.body.messages[0].id as number
      const aiTicketRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: aiTicketNo } })
      const asAiTask = await prisma.customerServiceAiTask.create({
        data: {
          channel: 'after_sales',
          conversationId: aiTicketRow.id,
          merchantId: shop.merchant.id,
          triggerMessageId: aiBuyerMsgId,
          buyerMessageEpoch: aiTicketRow.buyerMessageEpoch,
          entitlementId: asEnt.id,
          knowledgeVersionIdSnapshot: asKv.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          orderId: aiOrder.orderId,
          status: 'published',
          scheduledRunAt: new Date(),
          completedAt: new Date(),
        },
      })
      const publishedAiMsg = await prisma.$transaction((tx) =>
        publishAfterSalesAiMessageInTx(tx, {
          ticket: aiTicketRow,
          aiTaskId: asAiTask.id,
          knowledgeVersionId: asKv.id,
          citedKnowledgeItemIds: ['faq-1'],
          aiGenerationId: null,
          action: 'reply',
          body: '这是 AI 自动回复',
          dbNow: new Date(),
        }),
      )
      expect(
        await prisma.conversationReceiptState.findFirst({
          where: { conversationType: 'support', conversationId: aiTicketRow.id },
        }),
      ).toBeNull()
      const aiClaim = await api.post(`/api/merchant-support/tickets/${aiTicketNo}/claim`).set(staffA.h).expect(200)
      const aiEpoch = aiClaim.body.viewerAccess.publicReceiptEpoch as string
      listener.clear()
      const aiTargetRead = await api
        .post(`/api/merchant-support/tickets/${aiTicketNo}/read`)
        .set(staffA.h)
        .send({ lastReadMessageId: publishedAiMsg.id, publicReceiptMessageId: publishedAiMsg.id, publicReceiptEpoch: aiEpoch })
        .expect(200)
      expect(aiTargetRead.body.publicReceiptMessageId).toBeNull()
      events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)
      const aiTicketDetail = await api.get(`/api/support/tickets/${aiTicketNo}`).set(buyer.h).expect(200)
      expect(aiTicketDetail.body.peerReadReceipt).toBeNull()
    } finally {
      await listener.close()
    }
  })

  it('enforces cross-shop 404, revoked staff 403 without revoking committed receipts, runtime kill-switch, and legal v1.3 / AI v1.2 decoupling', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)
    config.legalPages.enabled = true

    const admin = await verifiedSession('rr-auth-admin@test.local', 'admin')
    const shopA = await createVerifiedShop('rr-auth-shopa@test.local', '权限店铺A')
    const shopB = await createVerifiedShop('rr-auth-shopb@test.local', '权限店铺B')
    const staff = await addShopStaff(shopA.h, 'rr-auth-staff@test.local')
    const buyer = await verifiedSession('rr-auth-buyer@test.local')

    await provisionPreSalesShop(shopA.merchant.id, shopA.user.id, admin.user.id)

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `auth-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shopA.merchant.id, body: '第一条售前消息' })
      .expect(201)
    const convNo = psRes.body.conversationNo as string
    const psMsg1Id = psRes.body.messages[0].id as number

    const { orderId } = await createMerchantOrder(buyer.user.id, shopA.merchant.id)
    const asRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `auth-as-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'delivery')
      .field('body', '第一条售后消息')
      .expect(201)
    const ticketNo = asRes.body.ticketNo as string
    const asMsg1Id = asRes.body.messages[0].id as number

    // Buyer-who-later-became-staff cannot call merchant /read on their own buyer conversation -> 404.
    const futureStaff = await verifiedSession('rr-auth-buyer-turned-staff@test.local')
    const ownBuyerConv = await api
      .post('/api/pre-sales')
      .set(futureStaff.h)
      .set('Idempotency-Key', `auth-self-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shopA.merchant.id, body: '成为客服前发出的售前消息' })
      .expect(201)
    const ownConvNo = ownBuyerConv.body.conversationNo as string
    const ownMsgId = ownBuyerConv.body.messages[0].id as number
    const selfInvite = await api.post('/api/merchant-support/staff/invites').set(shopA.h).expect(201)
    await api.post('/api/merchant-support/join').set(futureStaff.h).send({ token: selfInvite.body.token }).expect(200)
    await api
      .post(`/api/merchant-support/pre-sales/${ownConvNo}/read`)
      .set(futureStaff.h)
      .send({ lastReadMessageId: ownMsgId, publicReceiptMessageId: ownMsgId })
      .expect(404)

    // Cross-shop anti-enumeration: Shop B gets 404 (not 403) on both pre-sales and after-sales /read.
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(shopB.h)
      .send({ lastReadMessageId: psMsg1Id, publicReceiptMessageId: psMsg1Id })
      .expect(404)
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(shopB.h)
      .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id })
      .expect(404)
    expect(await prisma.conversationReceiptState.count()).toBe(0)

    // Staff activates duty, claims convNo & ticketNo, and advances receipt on psMsg1Id and asMsg1Id BEFORE removal.
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    const psClaim = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staff.h).expect(200)
    const asClaim = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staff.h).expect(200)
    const psEpoch = psClaim.body.viewerAccess.publicReceiptEpoch as string
    const asEpoch = asClaim.body.viewerAccess.publicReceiptEpoch as string
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(staff.h)
      .send({ lastReadMessageId: psMsg1Id, publicReceiptMessageId: psMsg1Id, publicReceiptEpoch: psEpoch })
      .expect(200)
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(staff.h)
      .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id, publicReceiptEpoch: asEpoch })
      .expect(200)

    // Remove staff from Shop A -> staff gets 403 on subsequent /read, while already-committed receipts STAY intact.
    const staffList = await api.get('/api/merchant-support/staff').set(shopA.h).expect(200)
    const staffRowId = staffList.body.staff[0].id as number
    await api.post(`/api/merchant-support/staff/${staffRowId}/remove`).set(shopA.h).expect(204)

    const psMsg2Res = await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `auth-ps2-${randomUUID()}`)
      .send({ body: '离职后发送的第二条售前消息' })
      .expect(200)
    const psMsg2Id = psMsg2Res.body.messages[psMsg2Res.body.messages.length - 1].id as number

    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(staff.h)
      .send({ lastReadMessageId: psMsg2Id, publicReceiptMessageId: psMsg2Id })
      .expect(403)
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(staff.h)
      .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id })
      .expect(403)

    // Committed receipts remain intact at psMsg1Id and asMsg1Id.
    const buyerPsAfterRevoke = await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)
    expect(buyerPsAfterRevoke.body.peerReadReceipt).toEqual({ lastReadMessageId: psMsg1Id })
    const buyerAsAfterRevoke = await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)
    expect(buyerAsAfterRevoke.body.peerReadReceipt).toEqual({ lastReadMessageId: asMsg1Id })

    // Runtime kill-switch: admin sets csReadReceiptsEnabled = 0.
    await api
      .put('/api/admin/config/csReadReceiptsEnabled')
      .set(admin.h)
      .send({ value: 0 })
      .expect(200)

    // Merchant detail returns receiptEffectiveAt: null; buyer detail hides peerReadReceipt (null).
    expect((await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(shopA.h).expect(200)).body.receiptEffectiveAt).toBeNull()
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(shopA.h).expect(200)).body.receiptEffectiveAt).toBeNull()
    expect((await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)).body.peerReadReceipt).toBeNull()
    expect((await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)).body.peerReadReceipt).toBeNull()

    // While disabled: merchant /read clears own unreadCount, does NOT advance receipt, emits 0 buyer cs.sync, returns null.
    const listener = await openCsSyncListener()
    try {
      const buyerSignal = serializeCsSyncPgPayload(buyer.user.id, 'buyer')
      const disabledRead = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(shopA.h)
        .send({ lastReadMessageId: psMsg2Id, publicReceiptMessageId: psMsg2Id })
        .expect(200)
      expect(disabledRead.body.lastReadMessageId).toBe(psMsg2Id)
      expect(disabledRead.body.publicReceiptMessageId).toBeNull()
      expect((await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(shopA.h).expect(200)).body.unreadCount).toBe(0)
      const events = await listener.flush()
      expect(events.filter((p) => p === buyerSignal)).toHaveLength(0)
    } finally {
      await listener.close()
    }

    // Re-enabling kill-switch restores the previously committed psMsg1Id (NOT psMsg2Id, which was skipped while disabled).
    await api
      .put('/api/admin/config/csReadReceiptsEnabled')
      .set(admin.h)
      .send({ value: 1 })
      .expect(200)
    expect((await api.get(`/api/pre-sales/${convNo}`).set(buyer.h).expect(200)).body.peerReadReceipt).toEqual({
      lastReadMessageId: psMsg1Id,
    })

    // Legal privacy v1.3 is live while v1.2 remains pinned & AI disclosure constant stays '1.2'.
    const privacyLatest = await api.get('/api/legal/documents/privacy').expect(200)
    const privacyV12 = await api.get('/api/legal/documents/privacy?version=1.2').expect(200)
    expect(privacyLatest.body.version).toBe('1.3')
    expect(privacyV12.body.version).toBe('1.2')
    expect(privacyLatest.body.contentHash).not.toBe(privacyV12.body.contentHash)
    expect(CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION).toBe('1.2')
  })

  it('serializes csReadReceiptsEnabled kill-switch toggles against in-flight merchant /read in both directions (P1-01)', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('rr-race-admin@test.local', 'admin')
    const shop = await createVerifiedShop('rr-race-owner@test.local', '并发开关测试店')
    const staff = await addShopStaff(shop.h, 'rr-race-staff@test.local')
    const buyer = await verifiedSession('rr-race-buyer@test.local')
    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `race-ps1-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '第一条并发开关测试消息' })
      .expect(201)
    const convNo = psRes.body.conversationNo as string
    const psMsg1Id = psRes.body.messages[0].id as number

    const psRes2 = await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `race-ps2-${randomUUID()}`)
      .send({ body: '第二条并发开关测试消息' })
      .expect(200)
    const psMsg2Id = psRes2.body.messages[psRes2.body.messages.length - 1].id as number

    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id)
    const asRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `race-as1-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'usage')
      .field('body', '售后并发开关测试消息')
      .expect(201)
    const ticketNo = asRes.body.ticketNo as string
    const asMsg1Id = asRes.body.messages[0].id as number

    // Activate staff duty and claim both conversations, then seed receipt row at psMsg1Id.
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    const racePsClaim = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staff.h).expect(200)
    const raceAsClaim = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staff.h).expect(200)
    const racePsEpoch = racePsClaim.body.viewerAccess.publicReceiptEpoch as string
    const raceAsEpoch = raceAsClaim.body.viewerAccess.publicReceiptEpoch as string

    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/read`)
      .set(staff.h)
      .send({ lastReadMessageId: psMsg1Id, publicReceiptMessageId: psMsg1Id, publicReceiptEpoch: racePsEpoch })
      .expect(200)
    const convRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })

    const listener = await openCsSyncListener()
    const blocker = new Client({ connectionString: process.env.DATABASE_URL })
    await blocker.connect()
    const pendingRequests: Array<Promise<unknown>> = []
    try {
      const buyerSignal = serializeCsSyncPgPayload(buyer.user.id, 'buyer')

      // Direction 1: merchant /read starts first (holds Slot 2 SH) and blocks on a real FOR UPDATE lock on the
      // existing receipt row; concurrent real admin disable MUST queue on Slot 2 EX blocked by merchantTxPid
      // until merchant /read commits.
      await blocker.query('BEGIN')
      const { rows: blockerPidRows1 } = await blocker.query<{ pid: number }>(
        'SELECT pg_backend_pid()::int4 AS pid',
      )
      const blockerPid1 = blockerPidRows1[0].pid
      await blocker.query(
        `SELECT "id" FROM "ConversationReceiptState"
         WHERE "conversationType" = 'pre_sales' AND "readerSide" = 'merchant' AND "conversationId" = $1
         FOR UPDATE`,
        [convRow.id],
      )

      let merchantDone = false
      const merchantReadPromise = api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: psMsg2Id, publicReceiptMessageId: psMsg2Id, publicReceiptEpoch: racePsEpoch })
        .then((res) => {
          merchantDone = true
          return res
        })
      pendingRequests.push(merchantReadPromise)

      // Deterministically verify merchant tx holds Slot 2 SH in current_database() AND is blocked by blockerPid1.
      const merchantLockPids = await waitForCondition(
        async () => {
          const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT DISTINCT l.pid::int4 AS pid
            FROM pg_locks l
            WHERE l.locktype = 'advisory'
              AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND l.classid = ${CS_PLATFORM_CONFIG_LOCK_CLASS}::oid
              AND l.objid = 2::oid
              AND l.objsubid = 2
              AND l.mode = 'ShareLock'
              AND l.granted = true
              AND ${blockerPid1}::int4 = ANY(pg_blocking_pids(l.pid))
          `
          return rows.map((r) => r.pid)
        },
        (pids) => pids.length === 1,
      )
      expect(merchantLockPids).toHaveLength(1)
      const merchantTxPid = merchantLockPids[0]

      let adminDone = false
      const adminDisablePromise = api
        .put('/api/admin/config/csReadReceiptsEnabled')
        .set(admin.h)
        .send({ value: 0 })
        .then((res) => {
          adminDone = true
          return res
        })
      pendingRequests.push(adminDisablePromise)

      // Deterministically verify real admin PUT is queued on Slot 2 EX specifically blocked by merchantTxPid.
      const adminWaitingPids = await waitForCondition(
        async () => {
          const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT DISTINCT l.pid::int4 AS pid
            FROM pg_locks l
            WHERE l.locktype = 'advisory'
              AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND l.classid = ${CS_PLATFORM_CONFIG_LOCK_CLASS}::oid
              AND l.objid = 2::oid
              AND l.objsubid = 2
              AND l.mode = 'ExclusiveLock'
              AND l.granted = false
              AND ${merchantTxPid}::int4 = ANY(pg_blocking_pids(l.pid))
          `
          return rows.map((r) => r.pid)
        },
        (pids) => pids.length === 1,
      )
      expect(adminWaitingPids).toHaveLength(1)
      expect(merchantDone).toBe(false)
      expect(adminDone).toBe(false)

      await blocker.query('COMMIT')
      const [merchantRes, adminRes] = await Promise.all([merchantReadPromise, adminDisablePromise])
      expect(merchantRes.status).toBe(200)
      expect(merchantRes.body.publicReceiptMessageId).toBe(psMsg2Id)
      expect(adminRes.status).toBe(200)
      const persistedReceipt = await prisma.conversationReceiptState.findUniqueOrThrow({
        where: {
          conversationType_readerSide_conversationId: {
            conversationType: 'pre_sales',
            readerSide: 'merchant',
            conversationId: convRow.id,
          },
        },
      })
      expect(persistedReceipt.lastViewedPublicMessageId).toBe(psMsg2Id)
      const persistedSwitch = await prisma.systemConfig.findUniqueOrThrow({
        where: { key: 'csReadReceiptsEnabled' },
      })
      expect(persistedSwitch.value).toBe(0)

      // Drain the 1 signal emitted by the earlier committed in-flight read, then verify zero post-disable advances.
      expect((await listener.flush(80)).filter((p) => p === buyerSignal)).toHaveLength(1)
      listener.clear()
      const postDisableAs = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id, publicReceiptEpoch: raceAsEpoch })
        .expect(200)
      expect(postDisableAs.body.publicReceiptMessageId).toBeNull()
      expect((await listener.flush(80)).filter((p) => p === buyerSignal)).toHaveLength(0)

      // Direction 2: missing SystemConfig row (default = 1) — admin disable holds Slot 2 EX first;
      // dispatch BOTH pre-sales & after-sales /read BEFORE COMMIT, confirm both deterministically wait on Slot 2 SH
      // blocked by blockerPid2, and after COMMIT both observe disabled=0 with zero receipt writes or signals.
      await prisma.systemConfig.deleteMany({ where: { key: 'csReadReceiptsEnabled' } })
      await prisma.conversationReceiptState.deleteMany()
      listener.clear()

      await blocker.query('BEGIN')
      const { rows: blockerPidRows2 } = await blocker.query<{ pid: number }>(
        'SELECT pg_backend_pid()::int4 AS pid',
      )
      const blockerPid2 = blockerPidRows2[0].pid
      await blocker.query(
        'SELECT pg_advisory_xact_lock($1::int4, 2::int4)',
        [CS_PLATFORM_CONFIG_LOCK_CLASS],
      )
      await blocker.query(
        `INSERT INTO "SystemConfig" ("key", "value", "description", "updatedAt")
         VALUES ('csReadReceiptsEnabled', 0, 'test-concurrent-disable', NOW())
         ON CONFLICT ("key") DO UPDATE SET "value" = 0, "updatedAt" = NOW()`,
      )

      let psDone = false
      let asDone = false
      const psConcurrent = api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: psMsg2Id, publicReceiptMessageId: psMsg2Id, publicReceiptEpoch: racePsEpoch })
        .then((res) => {
          psDone = true
          return res
        })
      const asConcurrent = api
        .post(`/api/merchant-support/tickets/${ticketNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id, publicReceiptEpoch: raceAsEpoch })
        .then((res) => {
          asDone = true
          return res
        })
      const concurrentReads = Promise.all([psConcurrent, asConcurrent])
      pendingRequests.push(concurrentReads)

      const waitingShareLockPids = await waitForCondition(
        async () => {
          const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT DISTINCT l.pid::int4 AS pid
            FROM pg_locks l
            WHERE l.locktype = 'advisory'
              AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND l.classid = ${CS_PLATFORM_CONFIG_LOCK_CLASS}::oid
              AND l.objid = 2::oid
              AND l.objsubid = 2
              AND l.mode = 'ShareLock'
              AND l.granted = false
              AND ${blockerPid2}::int4 = ANY(pg_blocking_pids(l.pid))
          `
          return rows.map((r) => r.pid)
        },
        (pids) => pids.length === 2,
      )
      expect(waitingShareLockPids).toHaveLength(2)
      expect(psDone).toBe(false)
      expect(asDone).toBe(false)

      await blocker.query('COMMIT')

      const [psAfter, asAfter] = await concurrentReads
      expect(psAfter.status).toBe(200)
      expect(asAfter.status).toBe(200)
      expect(psAfter.body.publicReceiptMessageId).toBeNull()
      expect(asAfter.body.publicReceiptMessageId).toBeNull()
      expect(await prisma.conversationReceiptState.count()).toBe(0)
      expect((await listener.flush(80)).filter((p) => p === buyerSignal)).toHaveLength(0)
    } finally {
      await blocker.query('ROLLBACK').catch(() => {})
      await Promise.allSettled(pendingRequests)
      await blocker.end()
      await listener.close()
    }
  })

  it('does not increment monexus_cs_sync_signals_total when a merchant /read transaction rolls back at commit (P2-01)', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('rr-rb-admin@test.local', 'admin')
    const shop = await createVerifiedShop('rr-rb-owner@test.local', '回滚指标测试店')
    const staff = await addShopStaff(shop.h, 'rr-rb-staff@test.local')
    const buyer = await verifiedSession('rr-rb-buyer@test.local')
    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `rb-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '回滚售前测试消息' })
      .expect(201)
    const convNo = psRes.body.conversationNo as string
    const psMsg1Id = psRes.body.messages[0].id as number

    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id)
    const asRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `rb-as-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'usage')
      .field('body', '回滚售后测试消息')
      .expect(201)
    const ticketNo = asRes.body.ticketNo as string
    const asMsg1Id = asRes.body.messages[0].id as number

    // Multi-CS P1: activate staff duty & claim both conversations before testing commit rollback
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    const rbPsClaim = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staff.h).expect(200)
    const rbAsClaim = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staff.h).expect(200)
    const rbPsEpoch = rbPsClaim.body.viewerAccess.publicReceiptEpoch as string
    const rbAsEpoch = rbAsClaim.body.viewerAccess.publicReceiptEpoch as string

    const readCounter = async (scope: string, trigger: string) => {
      const metric = await csSyncSignalsTotal.get()
      return metric.values.find((v) => v.labels.scope === scope && v.labels.trigger === trigger)?.value ?? 0
    }

    const beforeBuyerReceipt = await readCounter('buyer', 'read_receipt')
    const beforeMerchantCursor = await readCounter('merchant', 'read_cursor')

    const listener = await openCsSyncListener()
    try {
      // Deferred constraint trigger fails strictly at COMMIT time (after pg_notify has already executed inside tx).
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION public.test_fail_receipt_commit() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'simulated_commit_rollback';
        END;
        $$ LANGUAGE plpgsql;
      `)
      await prisma.$executeRawUnsafe(`
        CREATE CONSTRAINT TRIGGER test_fail_receipt_commit_trg
        AFTER INSERT OR UPDATE ON public."ConversationReceiptState"
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION public.test_fail_receipt_commit();
      `)

      const psFail = await api
        .post(`/api/merchant-support/pre-sales/${convNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: psMsg1Id, publicReceiptMessageId: psMsg1Id, publicReceiptEpoch: rbPsEpoch })
      expect(psFail.status).toBe(500)

      const asFail = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/read`)
        .set(staff.h)
        .send({ lastReadMessageId: asMsg1Id, publicReceiptMessageId: asMsg1Id, publicReceiptEpoch: rbAsEpoch })
      expect(asFail.status).toBe(500)

      expect(await prisma.conversationReceiptState.count()).toBe(0)
      expect(await prisma.conversationReadState.count()).toBe(0)
      expect(await listener.flush(80)).toHaveLength(0)
      expect(await readCounter('buyer', 'read_receipt')).toBe(beforeBuyerReceipt)
      expect(await readCounter('merchant', 'read_cursor')).toBe(beforeMerchantCursor)
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS test_fail_receipt_commit_trg ON public."ConversationReceiptState";',
      )
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public.test_fail_receipt_commit();')
      await listener.close()
    }
  })
})
