import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { NOTIFICATION_REALTIME_CHANNEL } from '../modules/notifications/realtime/constants.js'
import { parsePgPayload } from '../modules/notifications/realtime/protocol.js'
import { appendOrderEventToConversations } from '../modules/orderConversations/events.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

let seq = 0
const key = () => `cs-r1-fix-${++seq}`
const origRealtimeEnabled = config.notificationRealtime.enabled

beforeEach(() => __setDeliveryStorageForTesting(new DeliveryMemoryStorage()))
afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.notificationRealtime.enabled = origRealtimeEnabled
})

async function verifiedSession(email: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(email, 'pass123', role)
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  return { user, h: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

async function addStaff(owner: { h: Record<string, string> }, email: string) {
  const staff = await verifiedSession(email)
  const invite = await api.post('/api/merchant-support/staff/invites').set(owner.h).expect(201)
  await api.post('/api/merchant-support/join').set(staff.h).send({ token: invite.body.token }).expect(200)
  return staff
}

async function setConfig(k: string, value: number) {
  await prisma.systemConfig.upsert({ where: { key: k }, create: { key: k, value }, update: { value } })
}

async function waitForLockWaiter(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'
    `
    if (rows.length > 0) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('Timed out waiting for concurrent transaction to block on lock')
}

async function provisionShopCs(opts: {
  merchantId: number
  ownerUserId: number
  adminUserId: number
  endsAt?: Date
  preSalesAiEnabled?: boolean
  afterSalesAiEnabled?: boolean
  draftServiceHours?: string | null
  publishedServiceHours?: string | null
  withPublishedKnowledge?: boolean
}) {
  const now = new Date()
  const startsAt = new Date(now.getTime() - 60_000)
  const endsAt = opts.endsAt ?? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `R1_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: '复核测试套餐',
      planType: 'paid',
      durationDays: 30,
      includedReplies: 100,
      pricePoints: 100,
      createdByUserId: opts.adminUserId,
      updatedByUserId: opts.adminUserId,
    },
  })
  const chargeLog = await prisma.pointLog.create({
    data: { userId: opts.ownerUserId, type: 'out', amount: 100, balanceAfter: 4900, reason: '复核测试购买' },
  })
  const po = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261219-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      merchantId: opts.merchantId,
      buyerUserId: opts.ownerUserId,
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
  const group = await prisma.customerServicePeriodGroup.create({
    data: { merchantId: opts.merchantId, status: 'active' },
  })
  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId: opts.merchantId,
      periodGroupId: group.id,
      purchaseOrderId: po.id,
      planType: 'paid',
      status: 'active',
      includedReplies: 100,
      remainingReplies: 100,
      usedReplies: 0,
      startsAt,
      originalEndsAt: endsAt,
      endsAt,
    },
  })

  let activeKnowledgeVersionId: number | null = null
  if (opts.withPublishedKnowledge !== false) {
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
        serviceOverviewSnapshot: '本店提供数字商品服务',
        serviceHoursTextSnapshot: opts.publishedServiceHours === undefined ? '每日 09:00-22:00' : opts.publishedServiceHours,
        policyBoundarySnapshot: '不承诺站外退款',
        handoffRuleSnapshot: '无法解答转人工',
        faqItemsSnapshot: [{ itemId: 'faq-1', question: '发货时效', approvedAnswer: '自动发货' }],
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
      preSalesEnabled: true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      serviceHoursText: opts.draftServiceHours === undefined ? null : opts.draftServiceHours,
      activeKnowledgeVersionId,
    },
    update: {
      preSalesEnabled: true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      serviceHoursText: opts.draftServiceHours === undefined ? null : opts.draftServiceHours,
      activeKnowledgeVersionId,
    },
  })

  await prisma.aiRuntimeConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      apiKeyCiphertext: 'test-cipher',
      apiKeyLast4: '0001',
      version: 1,
    },
    update: {
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      apiKeyCiphertext: 'test-cipher',
      apiKeyLast4: '0001',
    },
  })

  return { group, entitlement, activeKnowledgeVersionId }
}

describe('M1 Astra Round 1 review fixes', () => {
  it('closes P0-01 staff revoke serialization (both channels & orders), P1-04 Order->SupportTicket deadlock, P1-09 cs.sync recipient isolation, and P2-01 claimant notification', async () => {
    const admin = await verifiedSession('r1-admin1@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('r1-owner1@test.local', 'pass123', {
      status: 'active',
      name: '并发核验铺',
    })
    await prisma.user.update({ where: { id: ownerUser.id }, data: { emailVerified: new Date() } })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const staffA = await addStaff(owner, 'r1-staffa@test.local')
    const staffB = await addStaff(owner, 'r1-staffb@test.local')
    const buyer = await verifiedSession('r1-buyer1@test.local')
    const product = await createTestProduct('并发商品', 100, 10, undefined, merchant.id)
    await provisionShopCs({ merchantId: merchant.id, ownerUserId: owner.user.id, adminUserId: admin.user.id })
    await setConfig('csPreSalesMode', 2)
    await setConfig('notificationEnabled', 1)

    // P2-01: Assign after-sales ticket to Staff A, Staff B claims (human_active), buyer replies -> Staff B notified, Staff A not notified.
    const order1 = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: merchant.id, productId: product.id, price: 100, status: 'delivered', orderNo: 'MN20261219-R10001' },
    })
    const conv1 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order1.id))
      .field('category', 'delivery')
      .field('body', '初始售后问题')
      .expect(201)
    const ticketNo1 = conv1.body.ticketNo as string
    await api.post(`/api/merchant-support/tickets/${ticketNo1}/assign`).set(owner.h).send({ assigneeUserId: staffA.user.id }).expect(200)
    await api.post(`/api/merchant-support/tickets/${ticketNo1}/claim`).set(staffB.h).expect(200)
    await prisma.notification.deleteMany()
    await api
      .post(`/api/support/tickets/${ticketNo1}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '买家追问应通知实际认领人B')
      .expect(200)
    const replyNotifs = await prisma.notification.findMany({ where: { eventType: 'support.requester_replied_merchant' } })
    expect(replyNotifs.map((n) => n.recipientUserId)).toEqual([staffB.user.id])

    // P1-09: Live PG LISTEN verifies dispute_escalated syncs buyer + merchant + admin, and merchant staff assignee NEVER gets scope='admin'.
    config.notificationRealtime.enabled = true
    const listener = new Client({ connectionString: process.env.DATABASE_URL })
    await listener.connect()
    const csSyncEvents: Array<{ userId: number; scope: string }> = []
    listener.on('notification', (msg) => {
      if (msg.channel !== NOTIFICATION_REALTIME_CHANNEL || !msg.payload) return
      const parsed = parsePgPayload(msg.payload)
      if (parsed?.kind === 'cs_sync') {
        csSyncEvents.push({ userId: parsed.recipientUserId, scope: parsed.scope })
      }
    })
    await listener.query(`LISTEN "${NOTIFICATION_REALTIME_CHANNEL}"`)

    // P1-04: Concurrently run Order FOR UPDATE -> appendOrderEventToConversations(dispute_escalated)
    // alongside buyer replyAsRequester (AI enqueue enabled) on the SAME order/ticket -> ZERO deadlock!
    const order2 = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: merchant.id, productId: product.id, price: 100, status: 'delivered', orderNo: 'MN20261219-R10002' },
    })
    const conv2 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order2.id))
      .field('category', 'after_sales')
      .field('body', '测试死锁消解')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    const ticketNo2 = conv2.body.ticketNo as string
    // Assign merchant staffA to ticketNo2 so we also prove staffA NEVER receives scope='admin'!
    await api.post(`/api/merchant-support/tickets/${ticketNo2}/assign`).set(owner.h).send({ assigneeUserId: staffA.user.id }).expect(200)
    csSyncEvents.length = 0

    // Hold Order FOR UPDATE on connection A, start buyer reply (waits on Order FOR SHARE), then escalate & commit connection A.
    const pgOrderConn = new Client({ connectionString: process.env.DATABASE_URL })
    await pgOrderConn.connect()
    try {
      await pgOrderConn.query('BEGIN')
      await pgOrderConn.query('SELECT "id" FROM "Order" WHERE "id" = $1 FOR UPDATE', [order2.id])

      const buyerReplyPromise = api
        .post(`/api/support/tickets/${ticketNo2}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', key())
        .field('body', '并发追问测试无死锁')
        .field('aiDisclosureVersion', '1.2')
        .then((r) => r)

      await waitForLockWaiter()
      // Release Order lock and immediately trigger dispute_escalated alongside buyer reply.
      await pgOrderConn.query('COMMIT')
      const [replyRes] = await Promise.all([
        buyerReplyPromise,
        prisma.$transaction((tx) => appendOrderEventToConversations(tx, order2.id, 'dispute_escalated')),
      ])
      expect(replyRes.status).toBe(200)
    } finally {
      await pgOrderConn.end()
    }

    await new Promise((r) => setTimeout(r, 150))
    await listener.end()

    // P1-09 assertions: buyer, merchant (owner/staff), and admin ALL received cs.sync; staffA did NOT receive scope='admin'!
    expect(csSyncEvents.some((e) => e.userId === buyer.user.id && e.scope === 'buyer')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === owner.user.id && e.scope === 'merchant')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === admin.user.id && e.scope === 'admin')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === staffA.user.id && e.scope === 'admin')).toBe(false)

    // P0-01: Concurrent revokeStaff vs in-flight merchant claim/reply on BOTH after-sales and pre-sales.
    const psConv = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前撤权并发测试', aiDisclosureVersion: '1.2' })
      .expect(201)
    const psNo = psConv.body.conversationNo as string

    const staffARow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staffA.user.id, status: 'active' } })
    const holder = new Client({ connectionString: process.env.DATABASE_URL })
    await holder.connect()
    try {
      // Simulate revokeStaff holding merchant-staff EX lock while Staff A's after-sales & pre-sales claims are already past middleware!
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`merchant-staff:${merchant.id}`])

      const afterSalesClaimPromise = api.post(`/api/merchant-support/tickets/${ticketNo2}/claim`).set(staffA.h).then((r) => r)
      const preSalesClaimPromise = api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staffA.h).then((r) => r)

      // Wait until both merchant write transactions block on Slot 3.5 (merchant-staff SH).
      await waitForLockWaiter()

      // Revoke Staff A inside the same EX lock holder BEFORE releasing the lock (exact Order A: revoke commits first).
      await holder.query(
        'UPDATE "MerchantStaff" SET "status" = $1, "revokedAt" = NOW(), "revokedByUserId" = $2 WHERE "id" = $3',
        ['revoked', owner.user.id, staffARow.id],
      )
      await holder.query('COMMIT')

      const [asRes, psRes] = await Promise.all([afterSalesClaimPromise, preSalesClaimPromise])
      expect(asRes.status).toBe(403)
      expect(psRes.status).toBe(403)

      // Neither conversation was stamped with the revoked staff member!
      const t2 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 } })
      const p1 = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })
      expect(t2.claimedByUserId).not.toBe(staffA.user.id)
      expect(p1.claimedByUserId).not.toBe(staffA.user.id)
    } finally {
      await holder.end()
    }

    // Order B: Staff B claims first, then removeStaff runs -> both claims immediately released to waiting_human.
    await api.post(`/api/merchant-support/tickets/${ticketNo2}/claim`).set(staffB.h).expect(200)
    await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staffB.h).expect(200)
    const staffBRow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staffB.user.id, status: 'active' } })
    await api.post(`/api/merchant-support/staff/${staffBRow.id}/remove`).set(owner.h).expect(204)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 } })).claimedByUserId).toBeNull()
    expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })).claimedByUserId).toBeNull()
  })

  it('closes P1-06 draft serviceHours isolation, P1-07 buyer-becomes-staff/admin write guard, P1-08 rollout mode on follow-up AI, P1-10 anti-enumeration, P2-02 logical grace-close on all writes, P2-03 cross-conversation rate limit, and P2-04 offline product create replay', async () => {
    const admin = await verifiedSession('r1-admin2@test.local', 'admin')
    const { user: owner1User, merchant: m1 } = await createTestMerchant('r1-owner2a@test.local', 'pass123', { status: 'active', name: '甲店' })
    await prisma.user.update({ where: { id: owner1User.id }, data: { emailVerified: new Date() } })
    const owner1 = { user: owner1User, h: authHeader((await loginAs(owner1User.email, 'pass123')).accessToken) }
    const { user: owner2User, merchant: m2 } = await createTestMerchant('r1-owner2b@test.local', 'pass123', { status: 'active', name: '乙店' })
    await prisma.user.update({ where: { id: owner2User.id }, data: { emailVerified: new Date() } })

    const buyer = await verifiedSession('r1-buyer2@test.local')
    const buyer2 = await verifiedSession('r1-buyer2b@test.local')
    const prodA = await createTestProduct('甲店商品A', 100, 10, undefined, m1.id)
    const prodB = await createTestProduct('甲店商品B', 100, 10, undefined, m1.id)
    const prodArchived = await createTestProduct('甲店归档品', 100, 10, undefined, m1.id)
    await prisma.product.update({ where: { id: prodArchived.id }, data: { archivedAt: new Date() } })
    const prodInactive = await createTestProduct('甲店下架品', 100, 10, undefined, m1.id)
    await prisma.product.update({ where: { id: prodInactive.id }, data: { status: 'inactive' } })
    const prodPlatform = await createTestProduct('平台自营品', 100, 10, [], undefined)

    // P1-06: Case 1 — NO published knowledge version, draft has serviceHoursText -> public entry returns null!
    await provisionShopCs({
      merchantId: m1.id,
      ownerUserId: owner1User.id,
      adminUserId: admin.user.id,
      withPublishedKnowledge: false,
      draftServiceHours: '未发布草稿营业时间',
    })
    await provisionShopCs({
      merchantId: m2.id,
      ownerUserId: owner2User.id,
      adminUserId: admin.user.id,
      withPublishedKnowledge: true,
      publishedServiceHours: null,
      draftServiceHours: '修改后的草稿营业时间',
    })

    // P1-10: When csPreSalesMode=0 (off), creating with product returns 409 CS_FEATURE_DISABLED (zero product probing).
    await setConfig('csPreSalesMode', 0)
    const offRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodArchived.id, merchantId: m2.id, body: '关闭态试探' })
      .expect(409)
    expect(offRes.body.error.code).toBe('CS_FEATURE_DISABLED')

    await setConfig('csPreSalesMode', 2)

    // P1-06 checks: unpublished draft NEVER leaks; published null + edited draft still returns null!
    const entryM1Unpub = await api.get(`/api/pre-sales/entry?merchantId=${m1.id}`).expect(200)
    expect(entryM1Unpub.body.serviceHoursText).toBeNull()
    const entryM2NullPub = await api.get(`/api/pre-sales/entry?merchantId=${m2.id}`).expect(200)
    expect(entryM2NullPub.body.serviceHoursText).toBeNull()

    // Now publish knowledge with explicit serviceHoursTextSnapshot on m1 -> visible!
    const preview = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: m1.id,
        draftHash: 'c'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: { ok: true },
        allPassed: true,
        confirmedByUserId: owner1User.id,
        confirmedAt: new Date(),
      },
    })
    const kvPub = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: m1.id,
        versionNo: 1,
        snapshotHash: 'c'.repeat(64),
        serviceOverviewSnapshot: '介绍',
        serviceHoursTextSnapshot: '已发布 10:00-20:00',
        policyBoundarySnapshot: '边界',
        handoffRuleSnapshot: '转人工',
        faqItemsSnapshot: [],
        publishedByUserId: owner1User.id,
        previewPassId: preview.id,
        legalConsentVersion: '1.2',
      },
    })
    await prisma.merchantCsConfig.update({
      where: { merchantId: m1.id },
      data: { activeKnowledgeVersionId: kvPub.id, serviceHoursText: '更晚的草稿 00:00-23:59' },
    })
    const entryM1Pub = await api.get(`/api/pre-sales/entry?merchantId=${m1.id}`).expect(200)
    expect(entryM1Pub.body.serviceHoursText).toBe('已发布 10:00-20:00')

    // P1-10: Hidden/archived/inactive/platform/nonexistent products with wrong merchantId ALL return unified 404; visible product with wrong merchantId returns 400!
    await api.post('/api/pre-sales').set(buyer.h).set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: 999999, merchantId: m2.id, body: '不存在商品' }).expect(404)
    await api.post('/api/pre-sales').set(buyer.h).set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodArchived.id, merchantId: m2.id, body: '归档商品错店' }).expect(404)
    await api.post('/api/pre-sales').set(buyer.h).set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodInactive.id, merchantId: m2.id, body: '下架商品错店' }).expect(404)
    await api.post('/api/pre-sales').set(buyer.h).set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodPlatform.id, merchantId: m2.id, body: '自营商品错店' }).expect(404)
    await api.post('/api/pre-sales').set(buyer.h).set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodA.id, merchantId: m2.id, body: '可见商品错店' }).expect(400)

    // P2-04: Product-sourced create succeeds with key K -> product goes inactive + archived -> exact replay succeeds, mismatched payload returns 409!
    const createKey = key()
    const createdA = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: prodA.id, body: '咨询商品A', aiDisclosureVersion: '1.2' })
      .expect(201)
    const convNoM1 = createdA.body.conversationNo as string
    expect(createdA.body.serviceHoursText).toBe('已发布 10:00-20:00')

    await prisma.product.update({ where: { id: prodA.id }, data: { status: 'inactive', archivedAt: new Date() } })
    const replayedOffline = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: prodA.id, body: '咨询商品A', aiDisclosureVersion: '1.2' })
      .expect(201)
    expect(replayedOffline.body.conversationNo).toBe(convNoM1)

    await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', createKey)
      .send({ sourceType: 'product', productId: prodA.id, body: '篡改正文', aiDisclosureVersion: '1.2' })
      .expect(409)

    // P1-08: Flip csPreSalesMode 2 -> 0 (off) & 1 (pilot, non-pilot shop): detail aiEnabled=false, follow-up still works manually, old pending AI task superseded, NO new AI task!
    const convRowM1 = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNoM1 } })
    expect(await prisma.customerServiceAiTask.count({ where: { channel: 'pre_sales', conversationId: convRowM1.id, status: 'pending' } })).toBe(1)

    await setConfig('csPreSalesMode', 0)
    const detailOff = await api.get(`/api/pre-sales/${convNoM1}`).set(buyer.h).expect(200)
    expect(detailOff.body.aiEnabled).toBe(false)
    await api
      .post(`/api/pre-sales/${convNoM1}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ body: '关闭模式下人工追问照常但不入队AI', aiDisclosureVersion: '1.2' })
      .expect(200)
    expect(await prisma.customerServiceAiTask.count({ where: { channel: 'pre_sales', conversationId: convRowM1.id, status: 'pending' } })).toBe(0)

    // Also test pilot mode not covering non-pilot shop m1.
    await setConfig('csPreSalesMode', 1)
    expect((await api.get(`/api/pre-sales/${convNoM1}`).set(buyer.h).expect(200)).body.aiEnabled).toBe(false)
    await api
      .post(`/api/pre-sales/${convNoM1}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ body: '非白名单试点模式不入队AI', aiDisclosureVersion: '1.2' })
      .expect(200)
    expect(await prisma.customerServiceAiTask.count({ where: { channel: 'pre_sales', conversationId: convRowM1.id, status: 'pending' } })).toBe(0)

    await setConfig('csPreSalesMode', 2)

    // P1-07: Buyer becomes active staff of m1 -> sendBuyerMessage, context-product, and handoff ALL return 403, while GET history stays 200!
    const inviteForBuyer = await api.post('/api/merchant-support/staff/invites').set(owner1.h).expect(201)
    await api.post('/api/merchant-support/join').set(buyer.h).send({ token: inviteForBuyer.body.token }).expect(200)

    await api.post(`/api/pre-sales/${convNoM1}/messages`).set(buyer.h).set('Idempotency-Key', key()).send({ body: '成客服后发言应拒绝' }).expect(403)
    await api.post(`/api/pre-sales/${convNoM1}/context-product`).set(buyer.h).set('Idempotency-Key', key()).send({ productId: prodB.id }).expect(403)
    await api.post(`/api/pre-sales/${convNoM1}/handoff`).set(buyer.h).expect(403)
    await api.get(`/api/pre-sales/${convNoM1}`).set(buyer.h).expect(200)

    // P2-03: Buyer-wide per-minute rate limit serialized across concurrent conversations + initial create!
    await setConfig('csPreSalesBuyerRateLimitPerMin', 2)
    const c1 = await api
      .post('/api/pre-sales')
      .set(buyer2.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: m1.id, body: '第1条(建单计入限额)' })
      .expect(201)
    const c2 = await api
      .post('/api/pre-sales')
      .set(buyer2.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: m2.id, body: '第2条(建单计入限额)' })
      .expect(201)
    // 3rd message across either conversation immediately hits 429; bump limit to 3 and race 3 concurrent messages across c1 & c2 -> strictly 1 succeeds, 2 get 429!
    await api.post(`/api/pre-sales/${c1.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', key()).send({ body: '超额第3条' }).expect(429)
    await setConfig('csPreSalesBuyerRateLimitPerMin', 3)
    const replayOkKey = key()
    const raced = await Promise.all([
      api.post(`/api/pre-sales/${c1.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', replayOkKey).send({ body: '并发A' }),
      api.post(`/api/pre-sales/${c2.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', key()).send({ body: '并发B' }),
      api.post(`/api/pre-sales/${c1.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', key()).send({ body: '并发C' }),
    ])
    expect(raced.map((r) => r.status).sort()).toEqual([200, 429, 429])
    // Replaying whichever succeeded (if replayOkKey won, or pick winner's key) does NOT consume rate limit:
    if (raced[0].status === 200) {
      await api.post(`/api/pre-sales/${c1.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', replayOkKey).send({ body: '并发A' }).expect(200)
    }

    // P2-02: Expire m1's period group past 7-day grace WITHOUT running grace-close cron -> ALL non-read writes immediately return 409!
    await setConfig('csPreSalesBuyerRateLimitPerMin', 20)
    await api.post(`/api/merchant-support/pre-sales/${c1.body.conversationNo}/claim`).set(owner1.h).expect(200)
    const c1Row = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: c1.body.conversationNo } })
    const expiredStartsAt = new Date(Date.now() - 38 * 24 * 60 * 60 * 1000)
    const expiredAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    await prisma.customerServiceEntitlement.updateMany({
      where: { periodGroupId: c1Row.servicePeriodGroupId },
      data: { startsAt: expiredStartsAt, endsAt: expiredAt, originalEndsAt: expiredAt },
    })

    // Stored status is STILL 'open', yet logicalStatus is 'closed' -> EVERY non-read write MUST return 409!
    await api.post(`/api/merchant-support/pre-sales/${c1.body.conversationNo}/release`).set(owner1.h).expect(409)
    await api.post(`/api/merchant-support/pre-sales/${c1.body.conversationNo}/close`).set(owner1.h).expect(409)
    await api.post(`/api/merchant-support/pre-sales/${c1.body.conversationNo}/claim`).set(owner1.h).expect(409)
    await api.post(`/api/merchant-support/pre-sales/${c1.body.conversationNo}/messages`).set(owner1.h).set('Idempotency-Key', key()).send({ body: '超期商家回复' }).expect(409)
    await api.post(`/api/pre-sales/${c1.body.conversationNo}/close`).set(buyer2.h).expect(409)
    await api.post(`/api/pre-sales/${c1.body.conversationNo}/handoff`).set(buyer2.h).expect(409)
    await api.post(`/api/pre-sales/${c1.body.conversationNo}/messages`).set(buyer2.h).set('Idempotency-Key', key()).send({ body: '超期买家发言' }).expect(409)
    await api.post(`/api/pre-sales/${c1.body.conversationNo}/context-product`).set(buyer2.h).set('Idempotency-Key', key()).send({ productId: prodB.id }).expect(409)

    // Verify stored row was NEVER overwritten with merchant_closed / buyer_closed!
    const c1After = await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: c1Row.id } })
    expect(c1After.closeReason).toBeNull()
  })
})
