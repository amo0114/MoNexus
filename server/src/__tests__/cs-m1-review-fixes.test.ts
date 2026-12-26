import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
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

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000' +
    '000d4944415478da63606060600000000500017aa85750' +
    '0000000049454e44ae426082',
  'hex',
)

let seq = 0
const key = () => `cs-r1-fix-${++seq}`
const origRealtimeEnabled = config.notificationRealtime.enabled
const origCredentialsEncKey = config.ai.credentialsEncKey
let storage: DeliveryMemoryStorage

beforeEach(() => {
  storage = new DeliveryMemoryStorage()
  __setDeliveryStorageForTesting(storage)
})
afterEach(() => {
  vi.restoreAllMocks()
  __setDeliveryStorageForTesting(null)
  config.notificationRealtime.enabled = origRealtimeEnabled
  config.ai.credentialsEncKey = origCredentialsEncKey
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function getBackendPid(conn: Client): Promise<number> {
  const res = await conn.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  return res.rows[0].pid
}

/**
 * P2-R2-02: Verify exact lock-graph blocking via holder PID, `pg_blocking_pids`,
 * and target advisory key (`hashtextextended(advisoryKey, 0)`) + lock mode.
 */
async function waitForAdvisoryWaiters(opts: {
  holderPid: number
  advisoryKey: string
  mode: 'ShareLock' | 'ExclusiveLock'
  expectedCount: number
  timeoutMs?: number
}): Promise<number[]> {
  const deadline = Date.now() + (opts.timeoutMs ?? 5000)
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
      SELECT DISTINCT w.pid
      FROM pg_locks w
      JOIN pg_locks h
        ON h.locktype = 'advisory'
       AND w.locktype = 'advisory'
       AND h.database IS NOT DISTINCT FROM w.database
       AND h.classid = w.classid
       AND h.objid = w.objid
       AND h.objsubid = 1
       AND w.objsubid = 1
      WHERE h.pid = ${opts.holderPid}
        AND h.granted = true
        AND w.granted = false
        AND w.mode = ${opts.mode}
        AND h.classid = (((hashtextextended(${opts.advisoryKey}, 0) >> 32) & 4294967295)::bigint)::oid
        AND h.objid = ((hashtextextended(${opts.advisoryKey}, 0) & 4294967295)::bigint)::oid
        AND ${opts.holderPid} = ANY(pg_blocking_pids(w.pid))
    `
    if (rows.length >= opts.expectedCount) return rows.map((r) => r.pid)
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(
    `Timed out waiting for ${opts.expectedCount} ${opts.mode} waiter(s) on advisory lock "${opts.advisoryKey}" blocked by pid ${opts.holderPid}`,
  )
}

/**
 * P2-R2-02: Verify exact row-lock contention via holder PID, `pg_blocking_pids`,
 * and waiter holding `RowShareLock` on the exact target table (`"Order"`, `"SupportTicket"`, etc.).
 */
async function waitForRowLockWaiters(opts: {
  holderPid: number
  tableName: string
  expectedCount: number
  timeoutMs?: number
}): Promise<number[]> {
  const deadline = Date.now() + (opts.timeoutMs ?? 5000)
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
      SELECT DISTINCT w.pid
      FROM pg_locks w
      WHERE w.granted = false
        AND ${opts.holderPid} = ANY(pg_blocking_pids(w.pid))
        AND EXISTS (
          SELECT 1
          FROM pg_locks r
          WHERE r.pid = w.pid
            AND r.relation = to_regclass(${opts.tableName})
            AND r.mode = 'RowShareLock'
            AND r.granted = true
        )
    `
    if (rows.length >= opts.expectedCount) return rows.map((r) => r.pid)
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(
    `Timed out waiting for ${opts.expectedCount} row-lock waiter(s) on ${opts.tableName} blocked by pid ${opts.holderPid}`,
  )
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

  config.ai.credentialsEncKey = 'ab'.repeat(32)
  const encryptedTestKey = encryptAiApiKey('sk-test-m1-review-fixes-key-0001')
  await prisma.aiRuntimeConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      model: 'gpt-4o-mini',
      apiKeyCiphertext: encryptedTestKey,
      apiKeyLast4: '0001',
      version: 1,
    },
    update: {
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      model: 'gpt-4o-mini',
      apiKeyCiphertext: encryptedTestKey,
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
    await api.put('/api/merchant-support/duty-status').set(staffB.h).send({ dutyStatus: 'active' }).expect(200)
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

    // P1-04 / P2-R2-02: Hold Order FOR UPDATE inside ONE transaction, wait until buyer
    // replyAsRequester is provably blocked by THAT PID on "Order" (via pg_blocking_pids),
    // then in the SAME Order-holding transaction call appendOrderEventToConversations
    // (which locks "SupportTicket" FOR UPDATE). Any regression to SupportTicket -> Order
    // order would deterministically deadlock with PG 40P01!
    const orderLocked = deferred<number>()
    const allowOrderTxContinue = deferred<void>()
    const orderTxPromise = prisma.$transaction(
      async (orderTx) => {
        const [{ pid }] = await orderTx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
        await orderTx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order2.id} FOR UPDATE`
        orderLocked.resolve(pid)
        await allowOrderTxContinue.promise
        // Still holding Order FOR UPDATE -> now acquire SupportTicket FOR UPDATE in the SAME tx!
        await appendOrderEventToConversations(orderTx, order2.id, 'dispute_escalated')
      },
      { timeout: 15000 },
    )

    const orderTxPid = await orderLocked.promise
    const buyerReplyPromise = api
      .post(`/api/support/tickets/${ticketNo2}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '并发追问测试无死锁')
      .field('aiDisclosureVersion', '1.2')
      .then((r) => r)

    // Verify buyerReply is specifically blocked by orderTxPid on "Order" BEFORE acquiring SupportTicket.
    const orderWaiters = await waitForRowLockWaiters({
      holderPid: orderTxPid,
      tableName: '"Order"',
      expectedCount: 1,
    })
    expect(orderWaiters.length).toBe(1)

    allowOrderTxContinue.resolve()
    const [replyRes] = await Promise.all([buyerReplyPromise, orderTxPromise])
    expect(replyRes.status).toBe(200)

    await new Promise((r) => setTimeout(r, 150))
    await listener.end()

    // P1-09 assertions: buyer, merchant (owner/staff), and admin ALL received cs.sync; staffA did NOT receive scope='admin'!
    expect(csSyncEvents.some((e) => e.userId === buyer.user.id && e.scope === 'buyer')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === owner.user.id && e.scope === 'merchant')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === admin.user.id && e.scope === 'admin')).toBe(true)
    expect(csSyncEvents.some((e) => e.userId === staffA.user.id && e.scope === 'admin')).toBe(false)

    // P0-01 + P0-R2-01 + P2-R2-02: Concurrent revokeStaff vs in-flight merchant writes
    // (after-sales claim, pre-sales claim, AND after-sales fast-path idempotent replay).
    const psConv = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前撤权并发测试', aiDisclosureVersion: '1.2' })
      .expect(201)
    const psNo = psConv.body.conversationNo as string

    // Staff A posts a legitimate reply first so we have an existing `prior` row for P0-R2-01 fast-path replay.
    const staffAReplayKey = key()
    await api
      .post(`/api/merchant-support/tickets/${ticketNo2}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', staffAReplayKey)
      .field('body', '客服A首次合法回复')
      .expect(200)
    // Release claim so we can also race after-sales claim cleanly.
    await api.post(`/api/merchant-support/tickets/${ticketNo2}/release`).set(owner.h).expect(200)

    const staffARow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staffA.user.id, status: 'active' } })
    const staffLockKey = `merchant-staff:${merchant.id}`
    const holder = new Client({ connectionString: process.env.DATABASE_URL })
    await holder.connect()
    try {
      const holderPid = await getBackendPid(holder)
      // Simulate revokeStaff holding merchant-staff EX lock while Staff A's 3 requests pass middleware!
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [staffLockKey])

      const afterSalesClaimPromise = api.post(`/api/merchant-support/tickets/${ticketNo2}/claim`).set(staffA.h).then((r) => r)
      const preSalesClaimPromise = api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staffA.h).then((r) => r)
      const afterSalesReplayPromise = api
        .post(`/api/merchant-support/tickets/${ticketNo2}/messages`)
        .set(staffA.h)
        .set('Idempotency-Key', staffAReplayKey)
        .field('body', '客服A首次合法回复')
        .then((r) => r)

      // P2-R2-02: Verify ALL 3 concurrent requests are provably blocked by holderPid on merchant-staff ShareLock!
      const blockedPids = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ShareLock',
        expectedCount: 3,
      })
      expect(blockedPids.length).toBe(3)

      // Revoke Staff A inside the EX lock holder BEFORE releasing (Order A: revoke commits first).
      await holder.query(
        'UPDATE "MerchantStaff" SET "status" = $1, "revokedAt" = NOW(), "revokedByUserId" = $2 WHERE "id" = $3',
        ['revoked', owner.user.id, staffARow.id],
      )
      await holder.query('COMMIT')

      const [asRes, psRes, replayRes] = await Promise.all([
        afterSalesClaimPromise,
        preSalesClaimPromise,
        afterSalesReplayPromise,
      ])
      expect(asRes.status).toBe(403)
      expect(psRes.status).toBe(403)
      // P0-R2-01: fast-path replay MUST reject with 403 and leak ZERO conversation content!
      expect(replayRes.status).toBe(403)
      expect(replayRes.body.messages).toBeUndefined()

      // Neither conversation was stamped with the revoked staff member!
      const t2 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 } })
      const p1 = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })
      expect(t2.claimedByUserId).not.toBe(staffA.user.id)
      expect(p1.claimedByUserId).not.toBe(staffA.user.id)
    } finally {
      await holder.end()
    }

    // Order B (P2-R2-02 true concurrent blocking): Staff B's claim holds Slot 3.5 SH while waiting
    // on SupportTicket EX; owner's removeStaff MUST block specifically on claim's PID for Slot 3.5 EX;
    // once SupportTicket releases, claim commits first and removeStaff immediately unblocks & releases the claim!
    const t2Row = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 }, select: { id: true } })
    const staffBRow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staffB.user.id, status: 'active' } })
    await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staffB.h).expect(200)

    const ticketBlocker = new Client({ connectionString: process.env.DATABASE_URL })
    await ticketBlocker.connect()
    try {
      const ticketBlockerPid = await getBackendPid(ticketBlocker)
      await ticketBlocker.query('BEGIN')
      await ticketBlocker.query('SELECT "id" FROM "SupportTicket" WHERE "id" = $1 FOR UPDATE', [t2Row.id])

      const staffBClaimPromise = api.post(`/api/merchant-support/tickets/${ticketNo2}/claim`).set(staffB.h).then((r) => r)
      // Wait until Staff B's claim holds Slot 3.5 SH and blocks on SupportTicket FOR UPDATE.
      const [claimPid] = await waitForRowLockWaiters({
        holderPid: ticketBlockerPid,
        tableName: '"SupportTicket"',
        expectedCount: 1,
      })

      // Now invoke real removeStaff -> MUST block specifically on claimPid for Slot 3.5 ExclusiveLock!
      const removeStaffPromise = api.post(`/api/merchant-support/staff/${staffBRow.id}/remove`).set(owner.h).then((r) => r)
      const revokeWaiters = await waitForAdvisoryWaiters({
        holderPid: claimPid,
        advisoryKey: staffLockKey,
        mode: 'ExclusiveLock',
        expectedCount: 1,
      })
      expect(revokeWaiters.length).toBe(1)

      // Release SupportTicket -> Staff B's claim commits first, then removeStaff immediately acquires Slot 3.5 EX & releases both claims!
      await ticketBlocker.query('COMMIT')
      const [claimRes, removeRes] = await Promise.all([staffBClaimPromise, removeStaffPromise])
      expect(removeRes.status).toBe(204)
      expect([200, 403]).toContain(claimRes.status)
    } finally {
      await ticketBlocker.end()
    }
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 } })).claimedByUserId).toBeNull()
    expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })).claimedByUserId).toBeNull()
    const releaseEvent = await prisma.supportTicketMessage.findFirst({
      where: { ticketId: t2Row.id, eventCode: 'staff_revoked_claim_released' },
    })
    expect(releaseEvent).not.toBeNull()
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

  it('closes P0-R2-02 committed attachment preservation on post-commit revocation, post-commit read failure, concurrent idempotent replay, and unknown commit outcome', async () => {
    const { user: ownerUser, merchant } = await createTestMerchant('r2-att-owner@test.local', 'pass123', {
      status: 'active',
      name: '附件保真铺',
    })
    await prisma.user.update({ where: { id: ownerUser.id }, data: { emailVerified: new Date() } })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const staff1 = await addStaff(owner, 'r2-att-staff1@test.local')
    const staff2 = await addStaff(owner, 'r2-att-staff2@test.local')
    const buyer = await verifiedSession('r2-att-buyer@test.local')
    const product = await createTestProduct('附件商品', 100, 10, undefined, merchant.id)
    const order = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: merchant.id, productId: product.id, price: 100, status: 'delivered', orderNo: 'MN20261219-R2ATT1' },
    })
    const conv = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order.id))
      .field('category', 'delivery')
      .field('body', '附件保真测试工单')
      .expect(201)
    const ticketNo = conv.body.ticketNo as string
    const ticketRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })

    // Case 1: Post-commit staff revocation (commit succeeds -> post-commit `getForMember` returns 403)
    // MUST preserve the committed attachment file so buyer & owner can still read it!
    await api.put('/api/merchant-support/duty-status').set(staff1.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staff1.h).expect(200)
    const staff1Row = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staff1.user.id, status: 'active' } })
    const origTicketFindFirst = prisma.supportTicket.findFirst.bind(prisma.supportTicket)
    let staff1PostCommitRevoked = false
    const staffSpy = vi.spyOn(prisma.supportTicket, 'findFirst').mockImplementation((async (args: Parameters<typeof prisma.supportTicket.findFirst>[0]) => {
      if (!staff1PostCommitRevoked) {
        const committedMsg = await prisma.supportTicketMessage.findFirst({
          where: { ticketId: ticketRow.id, authorUserId: staff1.user.id, body: '提交后撤权带图' },
          select: { id: true },
        })
        if (committedMsg) {
          staff1PostCommitRevoked = true
          await prisma.merchantStaff.update({
            where: { id: staff1Row.id },
            data: { status: 'revoked', revokedAt: new Date(), revokedByUserId: owner.user.id },
          })
        }
      }
      return origTicketFindFirst(args)
    }) as typeof prisma.supportTicket.findFirst)

    try {
      const res1 = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(staff1.h)
        .set('Idempotency-Key', key())
        .field('body', '提交后撤权带图')
        .attach('files', TINY_PNG, { filename: 'revoked-post-commit.png', contentType: 'image/png' })
      expect(res1.status).toBe(403)
    } finally {
      staffSpy.mockRestore()
    }
    expect(staff1PostCommitRevoked).toBe(true)

    const msg1 = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: ticketRow.id, body: '提交后撤权带图' },
      include: { attachments: true },
    })
    expect(msg1.attachments).toHaveLength(1)
    expect(await storage.objectExists(msg1.attachments[0].objectKey)).toBe(true)
    const dl1Buyer = await api.get(`/api/support/tickets/${ticketNo}/attachments/${msg1.attachments[0].id}`).set(buyer.h).expect(200)
    expect(Buffer.compare(dl1Buyer.body, TINY_PNG)).toBe(0)
    const dl1Owner = await api.get(`/api/merchant-support/tickets/${ticketNo}/attachments/${msg1.attachments[0].id}`).set(owner.h).expect(200)
    expect(Buffer.compare(dl1Owner.body, TINY_PNG)).toBe(0)

    // Release staff1's claim (Case 1 updated merchantStaff directly in DB to simulate post-commit revocation)
    // so staff2 can legitimately claim & reply under P1 strict-mode reception ownership.
    await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(owner.h).expect(200)
    await api.put('/api/merchant-support/duty-status').set(staff2.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staff2.h).expect(200)

    // Case 2: Post-commit detail read failure (`getForMember` throws) MUST preserve the committed attachment file!
    let injectedReadError = false
    const readSpy = vi.spyOn(prisma.supportTicket, 'findFirst').mockImplementation((async (args: Parameters<typeof prisma.supportTicket.findFirst>[0]) => {
      if (!injectedReadError) {
        const committedMsg = await prisma.supportTicketMessage.findFirst({
          where: { ticketId: ticketRow.id, authorUserId: staff2.user.id, body: '提交后读取失败带图' },
          select: { id: true },
        })
        if (committedMsg) {
          injectedReadError = true
          throw new Error('simulated post-commit detail read failure')
        }
      }
      return origTicketFindFirst(args)
    }) as typeof prisma.supportTicket.findFirst)

    try {
      const res2 = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(staff2.h)
        .set('Idempotency-Key', key())
        .field('body', '提交后读取失败带图')
        .attach('files', TINY_PNG, { filename: 'read-fail-post-commit.png', contentType: 'image/png' })
      expect(res2.status).toBe(500)
    } finally {
      readSpy.mockRestore()
    }
    expect(injectedReadError).toBe(true)

    const msg2 = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: ticketRow.id, body: '提交后读取失败带图' },
      include: { attachments: true },
    })
    expect(msg2.attachments).toHaveLength(1)
    expect(await storage.objectExists(msg2.attachments[0].objectKey)).toBe(true)
    const dl2 = await api.get(`/api/support/tickets/${ticketNo}/attachments/${msg2.attachments[0].id}`).set(buyer.h).expect(200)
    expect(Buffer.compare(dl2.body, TINY_PNG)).toBe(0)

    // Case 3: Concurrent idempotent replay race with attachments -> BOTH return 200,
    // committed attachment stays readable, AND losing unreferenced duplicate blob is cleaned up!
    // Hold Slot 4.5 EX (`merchant-cs-duty:<merchantId>:<staff2UserId>`) so both requests pass `preCheck`,
    // upload distinct objectKeys, and deterministically block on Slot 4.5 SH inside the write transaction.
    const blobsBeforeRace = (await storage.list()).length
    const raceKey = key()
    const dutyLockKey = `merchant-cs-duty:${merchant.id}:${staff2.user.id}`
    const holder = new Client({ connectionString: process.env.DATABASE_URL })
    await holder.connect()
    try {
      const holderPid = await getBackendPid(holder)
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [dutyLockKey])

      const reqA = api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(staff2.h)
        .set('Idempotency-Key', raceKey)
        .field('body', '带图幂等并发竞争')
        .attach('files', TINY_PNG, { filename: 'race-a.png', contentType: 'image/png' })
        .then((r) => r)
      const reqB = api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(staff2.h)
        .set('Idempotency-Key', raceKey)
        .field('body', '带图幂等并发竞争')
        .attach('files', TINY_PNG, { filename: 'race-b.png', contentType: 'image/png' })
        .then((r) => r)

      // Both passed `preCheck`, uploaded distinct objectKeys, and are now blocked at Slot 4.5!
      const raceWaiters = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: dutyLockKey,
        mode: 'ShareLock',
        expectedCount: 2,
      })
      expect(raceWaiters.length).toBe(2)
      expect((await storage.list()).length).toBe(blobsBeforeRace + 2)

      await holder.query('COMMIT')
      const [resA, resB] = await Promise.all([reqA, reqB])
      expect(resA.status).toBe(200)
      expect(resB.status).toBe(200)
    } finally {
      await holder.end()
    }

    const raceMsgs = await prisma.supportTicketMessage.findMany({
      where: { ticketId: ticketRow.id, body: '带图幂等并发竞争' },
      include: { attachments: true },
    })
    expect(raceMsgs).toHaveLength(1)
    expect(raceMsgs[0].attachments).toHaveLength(1)
    // Losing duplicate blob was cleaned up, while winning blob remains intact & readable!
    expect((await storage.list()).length).toBe(blobsBeforeRace + 1)
    const dl3 = await api.get(`/api/support/tickets/${ticketNo}/attachments/${raceMsgs[0].attachments[0].id}`).set(buyer.h).expect(200)
    expect(Buffer.compare(dl3.body, TINY_PNG)).toBe(0)

    // Case 4: Unknown DB commit outcome (transport error after commit) conservatively preserves committed attachment!
    const origTx = prisma.$transaction.bind(prisma)
    let injectedUnknownErr = false
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
      const result = await (origTx as (...a: unknown[]) => Promise<unknown>)(...args)
      if (!injectedUnknownErr) {
        const committedMsg = await prisma.supportTicketMessage.findFirst({
          where: { ticketId: ticketRow.id, authorUserId: staff2.user.id, body: '未知提交结果保守保留' },
          select: { id: true },
        })
        if (committedMsg) {
          injectedUnknownErr = true
          throw new Error('Connection terminated unexpectedly after commit')
        }
      }
      return result
    }) as typeof prisma.$transaction)

    try {
      const res4 = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(staff2.h)
        .set('Idempotency-Key', key())
        .field('body', '未知提交结果保守保留')
        .attach('files', TINY_PNG, { filename: 'unknown-outcome.png', contentType: 'image/png' })
      expect(res4.status).toBe(500)
    } finally {
      txSpy.mockRestore()
    }
    expect(injectedUnknownErr).toBe(true)

    const msg4 = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: ticketRow.id, body: '未知提交结果保守保留' },
      include: { attachments: true },
    })
    expect(msg4.attachments).toHaveLength(1)
    expect(await storage.objectExists(msg4.attachments[0].objectKey)).toBe(true)
    const dl4 = await api.get(`/api/support/tickets/${ticketNo}/attachments/${msg4.attachments[0].id}`).set(buyer.h).expect(200)
    expect(Buffer.compare(dl4.body, TINY_PNG)).toBe(0)
  })

  it('closes P1-R2-02 owner ban read-only pre-sales boundary (GET readable with aiEnabled=false, all buyer writes incl. close rejected, closeReason untouched)', async () => {
    const admin = await verifiedSession('r2-ban-admin@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('r2-ban-owner@test.local', 'pass123', {
      status: 'active',
      name: '店主封禁铺',
    })
    await prisma.user.update({ where: { id: ownerUser.id }, data: { emailVerified: new Date() } })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const staff = await addStaff(owner, 'r2-ban-staff@test.local')
    const buyer = await verifiedSession('r2-ban-buyer@test.local')
    const prodA = await createTestProduct('封禁测试品A', 100, 10, undefined, merchant.id)
    const prodB = await createTestProduct('封禁测试品B', 100, 10, undefined, merchant.id)

    await provisionShopCs({ merchantId: merchant.id, ownerUserId: ownerUser.id, adminUserId: admin.user.id })
    await setConfig('csPreSalesMode', 2)

    const created = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: prodA.id, body: '封禁前咨询', aiDisclosureVersion: '1.2' })
      .expect(201)
    const conversationNo = created.body.conversationNo as string
    expect(created.body.aiEnabled).toBe(true)

    // Ban shop owner while keeping merchant.status = 'active'!
    await prisma.accountBan.create({
      data: {
        userId: ownerUser.id,
        reasonCode: 'policy_violation',
        reason: '店主违规封禁',
        createdByUserId: admin.user.id,
      },
    })

    // Buyer GET remains 200 read-only history, with aiEnabled = false!
    const detailAfterBan = await api.get(`/api/pre-sales/${conversationNo}`).set(buyer.h).expect(200)
    expect(detailAfterBan.body.aiEnabled).toBe(false)
    expect(detailAfterBan.body.status).toBe('open')

    // ALL buyer business writes (messages, context-product, handoff, AND close) MUST be rejected with 409!
    await api.post(`/api/pre-sales/${conversationNo}/messages`).set(buyer.h).set('Idempotency-Key', key()).send({ body: '封禁后追问' }).expect(409)
    await api.post(`/api/pre-sales/${conversationNo}/context-product`).set(buyer.h).set('Idempotency-Key', key()).send({ productId: prodB.id }).expect(409)
    await api.post(`/api/pre-sales/${conversationNo}/handoff`).set(buyer.h).expect(409)
    await api.post(`/api/pre-sales/${conversationNo}/close`).set(buyer.h).expect(409)

    // Stored conversation MUST remain open with closeReason untouched (null)!
    const convAfter = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo } })
    expect(convAfter.status).toBe('open')
    expect(convAfter.closeReason).toBeNull()

    // Merchant staff access returns 403.
    await api.get(`/api/merchant-support/pre-sales/${conversationNo}`).set(staff.h).expect(403)
  })

  it('closes P2-R2-01 platform ticket cs.sync prioritizes verified tail assignee when > 50 active support admins exist', async () => {
    await setConfig('notificationEnabled', 1)
    const buyer = await verifiedSession('r2-55-buyer@test.local')

    // Seed 55 unbanned active support admins ordered by ascending userId.
    const adminIds: number[] = []
    for (let i = 1; i <= 55; i++) {
      const { user } = await createTestUser(`r2-55-admin-${String(i).padStart(2, '0')}@test.local`, 'pass123', 'admin')
      await prisma.adminAuthorization.upsert({
        where: { userId: user.id },
        create: { userId: user.id, tier: 'super' },
        update: { tier: 'super' },
      })
      adminIds.push(user.id)
    }
    adminIds.sort((a, b) => a - b)
    const tailAssigneeId = adminIds[adminIds.length - 1]
    expect(adminIds.indexOf(tailAssigneeId)).toBe(54)

    // Create a platform ticket and assign it to the 55th (tail) admin.
    const created = await api
      .post('/api/support/tickets')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('requesterRole', 'user')
      .field('category', 'account')
      .field('subject', '超50管理员分派同步测试')
      .field('body', '需要同步给第55位分派管理员')
      .expect(201)
    const ticketNo = created.body.ticketNo as string
    await prisma.supportTicket.update({
      where: { ticketNo },
      data: { assigneeUserId: tailAssigneeId },
    })

    // Listen to live PG cs.sync notifications and trigger a buyer reply.
    config.notificationRealtime.enabled = true
    const listener = new Client({ connectionString: process.env.DATABASE_URL })
    await listener.connect()
    const adminSyncRecipients = new Set<number>()
    listener.on('notification', (msg) => {
      if (msg.channel !== NOTIFICATION_REALTIME_CHANNEL || !msg.payload) return
      const parsed = parsePgPayload(msg.payload)
      if (parsed?.kind === 'cs_sync' && parsed.scope === 'admin') {
        adminSyncRecipients.add(parsed.recipientUserId)
      }
    })
    await listener.query(`LISTEN "${NOTIFICATION_REALTIME_CHANNEL}"`)

    try {
      await api
        .post(`/api/support/tickets/${ticketNo}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', key())
        .field('body', '买家追问触发admin同步')
        .expect(200)
      await new Promise((r) => setTimeout(r, 200))
    } finally {
      await listener.end()
    }

    // Bounded fan-out stays strictly at 50 AND guarantees the verified 55th tail assignee is included!
    expect(adminSyncRecipients.size).toBe(50)
    expect(adminSyncRecipients.has(tailAssigneeId)).toBe(true)
  })

  it('closes P0-R3-01: storedObject.findMany failure in discardUnrecorded preserves committed attachments across ALL 5 other support attachment write paths', async () => {
    const admin = await verifiedSession('r3-att-admin@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('r3-att-owner@test.local', 'pass123', {
      status: 'active',
      name: '共享清理保真铺',
    })
    await prisma.user.update({ where: { id: ownerUser.id }, data: { emailVerified: new Date() } })
    const buyer = await verifiedSession('r3-att-buyer@test.local')
    const product = await createTestProduct('共享清理品', 100, 10, undefined, merchant.id)
    const order = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: merchant.id, productId: product.id, price: 100, status: 'delivered', orderNo: 'MN20261219-R3ATT1' },
    })

    // Fault-inject `prisma.storedObject.findMany` to ALWAYS reject during this test so every
    // post-commit `discardUnrecorded(uploads)` hits its catch path!
    const storedObjSpy = vi
      .spyOn(prisma.storedObject, 'findMany')
      .mockRejectedValue(new Error('simulated storedObject.findMany failure'))

    try {
      // 1) createTicket (POST /api/support/tickets)
      const ticketRes = await api
        .post('/api/support/tickets')
        .set(buyer.h)
        .set('Idempotency-Key', key())
        .field('requesterRole', 'user')
        .field('category', 'account')
        .field('subject', '新建工单带图故障注入')
        .field('body', '新建工单附件应保真')
        .attach('files', TINY_PNG, { filename: 'create-ticket.png', contentType: 'image/png' })
        .expect(201)
      const ticketNo = ticketRes.body.ticketNo as string
      const createAttId = ticketRes.body.messages[0].attachments[0].id as number
      const createAtt = await prisma.supportTicketAttachment.findUniqueOrThrow({ where: { id: createAttId } })
      expect(await storage.objectExists(createAtt.objectKey)).toBe(true)
      const dlCreate = await api.get(`/api/support/tickets/${ticketNo}/attachments/${createAttId}`).set(buyer.h).expect(200)
      expect(Buffer.compare(dlCreate.body, TINY_PNG)).toBe(0)

      // 2) replyAsRequester (POST /api/support/tickets/:ticketNo/messages)
      const buyerReplyRes = await api
        .post(`/api/support/tickets/${ticketNo}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', key())
        .field('body', '买家追问带图故障注入')
        .attach('files', TINY_PNG, { filename: 'buyer-reply.png', contentType: 'image/png' })
        .expect(200)
      const buyerReplyMsg = buyerReplyRes.body.messages.find((m: { body: string }) => m.body === '买家追问带图故障注入')
      const buyerReplyAttId = buyerReplyMsg.attachments[0].id as number
      const buyerReplyAtt = await prisma.supportTicketAttachment.findUniqueOrThrow({ where: { id: buyerReplyAttId } })
      expect(await storage.objectExists(buyerReplyAtt.objectKey)).toBe(true)
      const dlBuyerReply = await api.get(`/api/support/tickets/${ticketNo}/attachments/${buyerReplyAttId}`).set(buyer.h).expect(200)
      expect(Buffer.compare(dlBuyerReply.body, TINY_PNG)).toBe(0)

      // 3) adminTickets.reply (POST /api/admin/support-tickets/:ticketNo/messages)
      const adminReplyRes = await api
        .post(`/api/admin/support-tickets/${ticketNo}/messages`)
        .set(admin.h)
        .set('Idempotency-Key', key())
        .field('body', '管理员回复带图故障注入')
        .attach('files', TINY_PNG, { filename: 'admin-reply.png', contentType: 'image/png' })
        .expect(200)
      const adminReplyMsg = adminReplyRes.body.messages.find((m: { body: string }) => m.body === '管理员回复带图故障注入')
      const adminReplyAttId = adminReplyMsg.attachments[0].id as number
      const adminReplyAtt = await prisma.supportTicketAttachment.findUniqueOrThrow({ where: { id: adminReplyAttId } })
      expect(await storage.objectExists(adminReplyAtt.objectKey)).toBe(true)
      const dlAdminReply = await api.get(`/api/admin/support-tickets/${ticketNo}/attachments/${adminReplyAttId}`).set(admin.h).expect(200)
      expect(Buffer.compare(dlAdminReply.body, TINY_PNG)).toBe(0)

      // 4) createConversation (POST /api/support/conversations)
      const convRes = await api
        .post('/api/support/conversations')
        .set(buyer.h)
        .set('Idempotency-Key', key())
        .field('orderId', String(order.id))
        .field('category', 'delivery')
        .field('body', '新建订单会话带图故障注入')
        .attach('files', TINY_PNG, { filename: 'create-conv.png', contentType: 'image/png' })
        .expect(201)
      const convNo = convRes.body.ticketNo as string
      const convAttId = convRes.body.messages[0].attachments[0].id as number
      const convAtt = await prisma.supportTicketAttachment.findUniqueOrThrow({ where: { id: convAttId } })
      expect(await storage.objectExists(convAtt.objectKey)).toBe(true)
      const dlConv = await api.get(`/api/support/tickets/${convNo}/attachments/${convAttId}`).set(buyer.h).expect(200)
      expect(Buffer.compare(dlConv.body, TINY_PNG)).toBe(0)

      // 5) createAppeal (POST /api/ban-appeal)
      const { user: bannedAccount } = await createTestUser('r3-att-banned@test.local', 'pass123')
      await prisma.accountBan.create({
        data: { userId: bannedAccount.id, reasonCode: 'policy_violation', reason: '申诉附件保真测试', createdByUserId: admin.user.id },
      })
      const loginBanned = await api.post('/api/auth/login').send({ email: bannedAccount.email, password: 'pass123' }).expect(400)
      const appealToken = loginBanned.body.error.details.appealToken as string
      const appealRes = await api
        .post('/api/ban-appeal')
        .set('X-Ban-Appeal-Token', appealToken)
        .set('Idempotency-Key', key())
        .field('body', '封禁申诉带图故障注入')
        .attach('files', TINY_PNG, { filename: 'ban-appeal.png', contentType: 'image/png' })
        .expect(201)
      const appealAttId = appealRes.body.messages[0].attachments[0].id as number
      const appealAtt = await prisma.supportTicketAttachment.findUniqueOrThrow({ where: { id: appealAttId } })
      expect(await storage.objectExists(appealAtt.objectKey)).toBe(true)
      const dlAppeal = await api.get(`/api/ban-appeal/attachments/${appealAttId}`).set('X-Ban-Appeal-Token', appealToken).expect(200)
      expect(Buffer.compare(dlAppeal.body, TINY_PNG)).toBe(0)

      expect(storedObjSpy).toHaveBeenCalledTimes(5)
    } finally {
      storedObjSpy.mockRestore()
    }
  })
})
