import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import {
  getRealtimeEnvelope,
  getUnreadCount,
  listNotifications,
  markAllAsRead,
  markAsRead,
} from '../modules/notifications/service.js'
import { close as closeTicketAsAdmin } from '../modules/support/adminTickets.js'
import { closeStaleResolvedTickets } from '../modules/support/autoCloseCron.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let storage: DeliveryMemoryStorage
beforeEach(() => {
  storage = new DeliveryMemoryStorage()
  __setDeliveryStorageForTesting(storage)
})
afterEach(() => {
  __setDeliveryStorageForTesting(null)
})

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
 * Deterministic PostgreSQL advisory-lock waiter proof matching `csLocks.ts`
 * (`hashtextextended(advisoryKey, 0)`) and `pg_blocking_pids`.
 * Uses a dedicated `pg.Client` outside Prisma's connection pool so blocked HTTP
 * transactions can never starve the lock observer on low-vCPU CI runners.
 */
async function waitForAdvisoryWaiters(opts: {
  holderPid: number
  advisoryKey: string
  mode: 'ShareLock' | 'ExclusiveLock'
  expectedCount: number
  timeoutMs?: number
}): Promise<number[]> {
  const observer = new Client({ connectionString: process.env.DATABASE_URL })
  await observer.connect()
  try {
    const deadline = Date.now() + (opts.timeoutMs ?? 5000)
    while (Date.now() < deadline) {
      const res = await observer.query<{ pid: number }>(
        `SELECT DISTINCT w.pid
         FROM pg_locks w
         JOIN pg_locks h
           ON h.locktype = 'advisory'
          AND w.locktype = 'advisory'
          AND h.database IS NOT DISTINCT FROM w.database
          AND h.classid = w.classid
          AND h.objid = w.objid
          AND h.objsubid = 1
          AND w.objsubid = 1
         WHERE h.pid = $1
           AND h.granted = true
           AND w.granted = false
           AND w.mode = $2
           AND h.classid = (((hashtextextended($3, 0) >> 32) & 4294967295)::bigint)::oid
           AND h.objid = ((hashtextextended($3, 0) & 4294967295)::bigint)::oid
           AND $1 = ANY(pg_blocking_pids(w.pid))`,
        [opts.holderPid, opts.mode, opts.advisoryKey],
      )
      if (res.rows.length >= opts.expectedCount) return res.rows.map((r) => r.pid)
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(
      `Timed out waiting for ${opts.expectedCount} ${opts.mode} waiter(s) on advisory lock "${opts.advisoryKey}" blocked by pid ${opts.holderPid}`,
    )
  } finally {
    await observer.end().catch(() => {})
  }
}

/**
 * Deterministic PostgreSQL row-lock waiter proof using transitive `pg_blocking_pids`
 * closure (handles PostgreSQL's tuple-lock queue where the 2nd waiter blocks on the
 * 1st waiter's tuple lock rather than directly on the root holder's transactionid).
 */
async function waitForRowLockWaiters(opts: {
  holderPid: number
  tableName: string
  expectedCount: number
  timeoutMs?: number
}): Promise<number[]> {
  const observer = new Client({ connectionString: process.env.DATABASE_URL })
  await observer.connect()
  try {
    const deadline = Date.now() + (opts.timeoutMs ?? 5000)
    while (Date.now() < deadline) {
      const res = await observer.query<{ pid: number }>(
        `WITH RECURSIVE blocked(pid) AS (
           SELECT a.pid
           FROM pg_stat_activity a
           WHERE $1 = ANY(pg_blocking_pids(a.pid))
           UNION
           SELECT a.pid
           FROM pg_stat_activity a
           JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
         )
         SELECT DISTINCT b.pid
         FROM blocked b
         JOIN pg_locks rl ON rl.pid = b.pid AND rl.locktype = 'relation'
         JOIN pg_class c ON c.oid = rl.relation AND c.relname = $2`,
        [opts.holderPid, opts.tableName],
      )
      if (res.rows.length >= opts.expectedCount) return res.rows.map((r) => r.pid)
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(
      `Timed out waiting for ${opts.expectedCount} row waiter(s) on "${opts.tableName}" blocked by pid ${opts.holderPid}`,
    )
  } finally {
    await observer.end().catch(() => {})
  }
}

async function loginToken(email: string, password: string): Promise<string> {
  await prisma.user.updateMany({ where: { email }, data: { emailVerified: new Date() } })
  const res = await loginAs(email, password)
  return res.accessToken
}

async function enablePreSalesForShop(opts: {
  merchantId: number
  ownerUserId: number
  adminUserId: number
}) {
  await prisma.systemConfig.upsert({
    where: { key: 'csPreSalesMode' },
    create: { key: 'csPreSalesMode', value: 2 },
    update: { value: 2 },
  })
  await prisma.systemConfig.upsert({
    where: { key: 'csReadReceiptsEnabled' },
    create: { key: 'csReadReceiptsEnabled', value: 1 },
    update: { value: 1 },
  })
  const now = new Date()
  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `P1PLAN_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: 'P1 测试套餐',
      planType: 'trial',
      durationDays: 30,
      includedReplies: 50,
      pricePoints: 0,
      createdByUserId: opts.adminUserId,
      updatedByUserId: opts.adminUserId,
    },
  })
  const po = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261226-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      merchantId: opts.merchantId,
      buyerUserId: opts.ownerUserId,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: 'trial',
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: 50,
      pricePointsSnapshot: 0,
      status: 'completed',
      idempotencyKey: `po-${randomUUID()}`,
      requestPayloadHash: 'a'.repeat(64),
      chargedPoints: 0,
    },
  })
  const group = await prisma.customerServicePeriodGroup.create({
    data: { merchantId: opts.merchantId, status: 'active' },
  })
  await prisma.customerServiceEntitlement.create({
    data: {
      merchantId: opts.merchantId,
      periodGroupId: group.id,
      purchaseOrderId: po.id,
      planType: 'trial',
      status: 'active',
      startsAt: new Date(now.getTime() - 60_000),
      originalEndsAt: new Date(now.getTime() + 30 * 86400_000),
      endsAt: new Date(now.getTime() + 30 * 86400_000),
      includedReplies: 50,
      remainingReplies: 50,
    },
  })
  await prisma.merchantCsConfig.upsert({
    where: { merchantId: opts.merchantId },
    create: { merchantId: opts.merchantId, preSalesEnabled: true, preSalesAiEnabled: false, afterSalesAiEnabled: false },
    update: { preSalesEnabled: true, preSalesAiEnabled: false, afterSalesAiEnabled: false },
  })
  return { group }
}

async function addStaffMember(ownerToken: string, staffToken: string) {
  const invRes = await api.post('/api/merchant-support/staff/invites').set(authHeader(ownerToken))
  expect(invRes.status).toBe(201)
  const joinRes = await api.post('/api/merchant-support/join').set(authHeader(staffToken)).send({ token: invRes.body.token })
  expect(joinRes.status).toBe(200)
  return joinRes.body
}

async function setDutyActive(token: string) {
  const res = await api
    .put('/api/merchant-support/duty-status')
    .set(authHeader(token))
    .send({ dutyStatus: 'active' })
  expect(res.status).toBe(200)
  return res.body
}

async function createMerchantOrderAndTicket(opts: {
  merchantId: number
  ownerUserId: number
  buyerId: number
  buyerToken: string
  subject?: string
  withAttachment?: boolean
}) {
  const product = await createTestProduct(`P1商品-${randomUUID().slice(0, 6)}`, 100, 5, ['p1'], opts.merchantId)
  const order = await prisma.order.create({
    data: {
      orderNo: `MNOD-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      userId: opts.buyerId,
      productId: product.id,
      merchantId: opts.merchantId,
      price: 100,
      commissionRate: 0.1,
      commissionAmount: 10,
      status: 'delivered',
      productNameSnapshot: product.name,
      deliveryModeSnapshot: 'manual_service',
    },
  })
  let req = api
    .post('/api/support/conversations')
    .set(authHeader(opts.buyerToken))
    .set('Idempotency-Key', `tk-${randomUUID()}`)
    .field('orderId', String(order.id))
    .field('category', 'delivery')
    .field('body', opts.subject ? `${opts.subject}: 买家初始消息-SECRET-BODY` : '买家初始消息-SECRET-BODY')
  if (opts.withAttachment) {
    req = req.attach('files', ONE_PX_PNG, { filename: 'proof.png', contentType: 'image/png' })
  }
  const createRes = await req
  expect(createRes.status).toBe(201)
  const ticketNo = createRes.body.ticketNo as string
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })

  const firstMsg = await prisma.supportTicketMessage.findFirstOrThrow({
    where: { ticketId: ticket.id, visibility: 'public' },
    include: { attachments: { orderBy: { id: 'asc' } } },
    orderBy: { id: 'asc' },
  })
  const attachmentId = firstMsg.attachments[0]?.id ?? null

  return { order, ticket, ticketNo, attachmentId }
}

describe('Multi-CS P1 access control, D1 switch, dual tenure anchors & duty CAS', () => {
  it('enforces D1 shared-read toggle, immutable audit, suspended & history.read-only owner policies, genuine bi-directional PG Slot 3.5 barriers, list/unread linearization (P0-04), and lock-free attachment storage I/O (P1-06)', async () => {
    const { user: admin } = await createTestUser('p1-d1-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-d1-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-d1-staffa@test.local', 'pass123')
    const { user: staffB, password: staffBPw } = await createTestUser('p1-d1-staffb@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-d1-buyer@test.local', 'pass123')

    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })
    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffAToken = await loginToken(staffA.email, staffAPw)
    const staffBToken = await loginToken(staffB.email, staffBPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffAToken)
    await addStaffMember(ownerToken, staffBToken)

    // Strict mode default & /self P1 fields
    const selfOwner = await api.get('/api/merchant-support/self').set(authHeader(ownerToken))
    expect(selfOwner.status).toBe(200)
    expect(selfOwner.body).toMatchObject({
      memberRole: 'owner',
      canWrite: true,
      canManageTeamPolicy: true,
      sharedReadEnabled: false,
      dutyStatus: 'offline',
      dutyStatusVersion: 0,
      dutyTenureKey: `m:${merchant.id}:owner`,
    })

    // Staff cannot read or toggle team settings
    expect((await api.get('/api/merchant-support/settings').set(authHeader(staffAToken))).status).toBe(403)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(staffAToken)).send({ enabled: true })).status).toBe(403)

    // Owner enables shared-read without bumping authEpoch
    const enableRes = await api
      .put('/api/merchant-support/settings/shared-read')
      .set(authHeader(ownerToken))
      .send({ enabled: true, reasonCode: 'owner_enable_collaboration' })
    expect(enableRes.status).toBe(200)
    expect(enableRes.body.sharedReadEnabled).toBe(true)
    expect(enableRes.body.changed).toBe(true)
    expect(enableRes.body.recentAudits).toHaveLength(1)
    expect(enableRes.body.recentAudits[0]).toMatchObject({
      action: 'shared_read_toggled',
      previousMode: 'strict',
      nextMode: 'shared_read',
      reasonCode: 'owner_enable_collaboration',
    })

    const csConfig = await prisma.merchantCsConfig.findUniqueOrThrow({ where: { merchantId: merchant.id } })
    expect(csConfig.authEpoch).toBe(1)

    // Immutable audit DB trigger rejects UPDATE and DELETE
    const auditId = enableRes.body.recentAudits[0].id as number
    await expect(
      prisma.$executeRaw`UPDATE "MerchantCsPolicyAudit" SET "reasonCode" = 'tampered' WHERE id = ${auditId}`,
    ).rejects.toThrow(/immutable/i)
    await expect(
      prisma.$executeRaw`DELETE FROM "MerchantCsPolicyAudit" WHERE id = ${auditId}`,
    ).rejects.toThrow(/immutable/i)

    // Create BOTH an after-sales ticket (with attachment) AND a pre-sales conversation, Staff A claims both
    const { ticketNo, attachmentId } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      withAttachment: true,
    })
    const psCreate = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-d1-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前线性化验证消息' })
    expect(psCreate.status).toBe(201)
    const psNo = psCreate.body.conversationNo as string

    await setDutyActive(staffAToken)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffBToken))).status).toBe(200)
    expect((await api.get(`/api/merchant-support/pre-sales/${psNo}`).set(authHeader(staffBToken))).status).toBe(200)

    const staffLockKey = `merchant-staff:${merchant.id}`

    // Direction A1 (After-sales detail / incremental / attachment / /read) on EXACT `hashtextextended` Slot 3.5 EX!
    // Batched in <=3 concurrent blocked requests so Prisma's default pool never starves on 2-vCPU CI runners.
    const locker = new Client({ connectionString: process.env.DATABASE_URL })
    await locker.connect()
    try {
      const holderPid = await getBackendPid(locker)
      await locker.query('BEGIN')
      await locker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [staffLockKey])

      // Start all 3 supertest requests immediately via `.then(r => r)` BEFORE polling pg_locks!
      const detailP = api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffBToken)).then((r) => r)
      const incrP = api.get(`/api/merchant-support/tickets/${ticketNo}?afterMessageId=1`).set(authHeader(staffBToken)).then((r) => r)
      const attP = api.get(`/api/merchant-support/tickets/${ticketNo}/attachments/${attachmentId}`).set(authHeader(staffBToken)).then((r) => r)

      // Deterministically prove ALL 3 requests are blocked on holderPid's Slot 3.5 EX!
      const waitersA1a = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ShareLock',
        expectedCount: 3,
      })
      expect(waitersA1a).toHaveLength(3)

      await locker.query(
        `UPDATE "MerchantCsConfig" SET "staffSharedReadEnabled" = false WHERE "merchantId" = $1`,
        [merchant.id],
      )
      await locker.query('COMMIT')

      const [detailRes, incrRes, attRes] = await Promise.all([detailP, incrP, attP])
      expect(detailRes.status).toBe(404)
      expect(incrRes.status).toBe(404)
      expect(attRes.status).toBe(404)

      // Direction A1b: After-sales /read + Pre-sales detail/incremental
      await prisma.merchantCsConfig.update({ where: { merchantId: merchant.id }, data: { staffSharedReadEnabled: true } })
      await locker.query('BEGIN')
      await locker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [staffLockKey])

      const readP = api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(authHeader(staffBToken)).send({ lastReadMessageId: 1 }).then((r) => r)
      const psDetailP = api.get(`/api/merchant-support/pre-sales/${psNo}`).set(authHeader(staffBToken)).then((r) => r)
      const psIncrP = api.get(`/api/merchant-support/pre-sales/${psNo}?afterMessageId=1`).set(authHeader(staffBToken)).then((r) => r)

      const waitersA1b = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ShareLock',
        expectedCount: 3,
      })
      expect(waitersA1b).toHaveLength(3)

      await locker.query(
        `UPDATE "MerchantCsConfig" SET "staffSharedReadEnabled" = false WHERE "merchantId" = $1`,
        [merchant.id],
      )
      await locker.query('COMMIT')

      const [readRes, psDetailRes, psIncrRes] = await Promise.all([readP, psDetailP, psIncrP])
      expect(readRes.status).toBe(404)
      expect(psDetailRes.status).toBe(404)
      expect(psIncrRes.status).toBe(404)

      // Direction A2: Pre-sales /read + after-sales list + pre-sales list + unread-summary (P0-04 linearization!)
      await prisma.merchantCsConfig.update({ where: { merchantId: merchant.id }, data: { staffSharedReadEnabled: true } })
      await locker.query('BEGIN')
      await locker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [staffLockKey])

      const psReadP = api.post(`/api/merchant-support/pre-sales/${psNo}/read`).set(authHeader(staffBToken)).send({ lastReadMessageId: 1 }).then((r) => r)
      const asListP = api.get('/api/merchant-support/tickets?view=all').set(authHeader(staffBToken)).then((r) => r)
      const psListP = api.get('/api/merchant-support/pre-sales?view=all').set(authHeader(staffBToken)).then((r) => r)

      const waitersA2a = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ShareLock',
        expectedCount: 3,
      })
      expect(waitersA2a).toHaveLength(3)

      await locker.query(
        `UPDATE "MerchantCsConfig" SET "staffSharedReadEnabled" = false WHERE "merchantId" = $1`,
        [merchant.id],
      )
      await locker.query('COMMIT')

      const [psReadRes, asListRes, psListRes] = await Promise.all([psReadP, asListP, psListP])
      expect(psReadRes.status).toBe(404)
      expect(asListRes.status).toBe(200)
      expect(asListRes.body.items).toHaveLength(0)
      expect(asListRes.body.total).toBe(0)
      expect(psListRes.status).toBe(200)
      expect(psListRes.body.items).toHaveLength(0)
      expect(psListRes.body.total).toBe(0)

      // Direction A2b: Unread summary linearization against shared-read toggle
      await prisma.merchantCsConfig.update({ where: { merchantId: merchant.id }, data: { staffSharedReadEnabled: true } })
      await locker.query('BEGIN')
      await locker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [staffLockKey])

      const unreadP = api.get('/api/merchant-support/unread-summary').set(authHeader(staffBToken)).then((r) => r)
      const waitersA2b = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ShareLock',
        expectedCount: 1,
      })
      expect(waitersA2b).toHaveLength(1)

      await locker.query(
        `UPDATE "MerchantCsConfig" SET "staffSharedReadEnabled" = false WHERE "merchantId" = $1`,
        [merchant.id],
      )
      await locker.query('COMMIT')

      const unreadRes = await unreadP
      expect(unreadRes.status).toBe(200)
      expect(unreadRes.body).toMatchObject({
        merchantId: merchant.id,
        preSalesUnread: 0,
        afterSalesUnread: 0,
        totalUnread: 0,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 0,
      })

      // Direction B (Reverse barrier): holder holds Slot 3.5 SH (in-flight read) -> `PUT /settings/shared-read`
      // MUST genuinely block waiting for ExclusiveLock on holderPid until holder commits!
      await locker.query('BEGIN')
      await locker.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [staffLockKey])

      const toggleP = api
        .put('/api/merchant-support/settings/shared-read')
        .set(authHeader(ownerToken))
        .send({ enabled: true, reasonCode: 'owner_enable_collaboration' })
        .then((r) => r)

      const waitersB = await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: staffLockKey,
        mode: 'ExclusiveLock',
        expectedCount: 1,
      })
      expect(waitersB).toHaveLength(1)

      await locker.query('COMMIT')
      const toggleRes = await toggleP
      expect(toggleRes.status).toBe(200)
      expect(toggleRes.body.sharedReadEnabled).toBe(true)
    } finally {
      await locker.query('ROLLBACK').catch(() => {})
      await locker.end()
    }

    // Prove attachment object-storage I/O happens STRICTLY AFTER DB locks are released (P1-06):
    // Pause `storage.getObjectStream()` mid-download; while paused, `PUT /settings/shared-read` (needs Slot 3.5 EX!)
    // MUST succeed immediately without blocking on the paused object-storage download!
    const enteredStorageRead = deferred<void>()
    const releaseStorageRead = deferred<void>()
    const origGetObjectStream = storage.getObjectStream.bind(storage)
    storage.getObjectStream = async (objectKey: string) => {
      enteredStorageRead.resolve()
      await releaseStorageRead.promise
      return origGetObjectStream(objectKey)
    }
    try {
      const slowAttP = api
        .get(`/api/merchant-support/tickets/${ticketNo}/attachments/${attachmentId}`)
        .set(authHeader(staffBToken))
        .then((r) => r)
      await enteredStorageRead.promise

      // While object-storage download is stalled, Slot 3.5 EX MUST be completely free!
      const toggleWhileIoStalled = await api
        .put('/api/merchant-support/settings/shared-read')
        .set(authHeader(ownerToken))
        .send({ enabled: false, reasonCode: 'owner_disable_strict_default' })
      expect(toggleWhileIoStalled.status).toBe(200)
      expect(toggleWhileIoStalled.body.sharedReadEnabled).toBe(false)

      releaseStorageRead.resolve()
      const slowAttRes = await slowAttP
      expect(slowAttRes.status).toBe(200)
    } finally {
      storage.getObjectStream = origGetObjectStream
    }

    // Re-enable shared-read, then demote owner to true history.read-only (`status='active', role='user'`)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(200)
    await prisma.user.update({ where: { id: owner.id }, data: { role: 'user' } })
    const roSelf = await api.get('/api/merchant-support/self').set(authHeader(ownerToken))
    expect(roSelf.status).toBe(200)
    expect(roSelf.body).toMatchObject({ memberRole: 'owner', canWrite: false, canManageTeamPolicy: true })

    // True read-only owner CANNOT go active or releaseActiveClaims=true
    expect((await api.put('/api/merchant-support/duty-status').set(authHeader(ownerToken)).send({ dutyStatus: 'active' })).status).toBe(403)
    expect((await api.put('/api/merchant-support/duty-status').set(authHeader(ownerToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: `m:${merchant.id}:owner`,
    })).status).toBe(403)

    // True read-only owner CAN disable shared-read, CANNOT re-enable
    const roDisable = await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: false })
    expect(roDisable.status).toBe(200)
    expect(roDisable.body.sharedReadEnabled).toBe(false)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(403)

    // Suspended owner (`status='suspended', role='merchant'`) can also disable but cannot enable
    await prisma.user.update({ where: { id: owner.id }, data: { role: 'merchant' } })
    await prisma.merchantCsConfig.update({ where: { merchantId: merchant.id }, data: { staffSharedReadEnabled: true } })
    await prisma.merchant.update({ where: { id: merchant.id }, data: { status: 'suspended' } })
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: false })).status).toBe(200)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(403)
  })

  it('enforces pre-sales logical grace expiry across detail, list/pagination, unread-summary, notification SQL, and realtime envelope BEFORE graceCloseCron runs (P0-02)', async () => {
    const { user: admin } = await createTestUser('p1-exp-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-exp-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffZ, password: staffZPw } = await createTestUser('p1-exp-z@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-exp-buyer@test.local', 'pass123')

    await prisma.systemConfig.upsert({ where: { key: 'notificationEnabled' }, create: { key: 'notificationEnabled', value: 1 }, update: { value: 1 } })
    const { group } = await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })
    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffZToken = await loginToken(staffZ.email, staffZPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffZToken)
    await setDutyActive(staffZToken)

    // Buyer creates an unclaimed pre-sales conversation -> visible to strict staffZ while active
    const psRes = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-exp-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '宽限到期前售前消息' })
    expect(psRes.status).toBe(201)
    const convNo = psRes.body.conversationNo as string

    const listBefore = await api.get('/api/merchant-support/pre-sales?view=all').set(authHeader(staffZToken))
    expect(listBefore.status).toBe(200)
    expect(listBefore.body.items.some((i: { conversationNo: string }) => i.conversationNo === convNo)).toBe(true)
    const unreadBefore = await api.get('/api/merchant-support/unread-summary').set(authHeader(staffZToken))
    expect(unreadBefore.body.preSalesUnread).toBe(1)
    const notifBefore = await listNotifications(staffZ.id, { category: 'support' })
    const psNotif = notifBefore.notifications.find((n) => n.deeplink.includes(convNo))
    expect(psNotif).toBeDefined()
    expect(await getRealtimeEnvelope(psNotif!.id, staffZ.id)).not.toBeNull()

    // Logically expire the period group (`status='grace', graceCloseAt = now - 1h`) while physical `conv.status`
    // stays `'grace'` and `graceCloseCron` has NOT run!
    const pastEnd = new Date(Date.now() - 8 * 86400_000)
    const pastGrace = new Date(Date.now() - 3600_000)
    await prisma.customerServicePeriodGroup.update({
      where: { id: group.id },
      data: { status: 'grace', serviceEndedAt: pastEnd, graceCloseAt: pastGrace },
    })
    await prisma.preSalesConversation.update({
      where: { conversationNo: convNo },
      data: { status: 'grace', graceCloseAt: pastGrace },
    })

    // Strict-mode staffZ (never handled convNo) MUST NOT discover convNo on ANY endpoint!
    expect((await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(staffZToken))).status).toBe(404)
    for (const view of ['active', 'waiting_human', 'closed', 'all']) {
      const listAfter = await api.get(`/api/merchant-support/pre-sales?view=${view}`).set(authHeader(staffZToken))
      expect(listAfter.status).toBe(200)
      expect(listAfter.body.items).toHaveLength(0)
      expect(listAfter.body.total).toBe(0)
    }
    const unreadAfter = await api.get('/api/merchant-support/unread-summary').set(authHeader(staffZToken))
    expect(unreadAfter.body.preSalesUnread).toBe(0)
    expect((await listNotifications(staffZ.id, { category: 'support' })).notifications).toHaveLength(0)
    expect((await getUnreadCount(staffZ.id)).count).toBe(0)
    expect(await getRealtimeEnvelope(psNotif!.id, staffZ.id)).toBeNull()
    await expect(markAsRead(staffZ.id, psNotif!.id)).rejects.toMatchObject({ status: 404 })

    // Owner STILL sees logically closed conversation in `closed`/`all` and gets 409 STATE_CONFLICT on claim/reply/close!
    const ownerClosedList = await api.get('/api/merchant-support/pre-sales?view=closed').set(authHeader(ownerToken))
    expect(ownerClosedList.body.items.some((i: { conversationNo: string }) => i.conversationNo === convNo)).toBe(true)
    const claimExpired = await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(authHeader(ownerToken))
    expect(claimExpired.status).toBe(409)
    expect(claimExpired.body.error.code).toBe('STATE_CONFLICT')
    const replyExpired = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `exp-rep-${randomUUID()}`)
      .send({ body: '到期后尝试回复' })
    expect(replyExpired.status).toBe(409)
    expect(replyExpired.body.error.code).toBe('STATE_CONFLICT')
    const closeExpired = await api.post(`/api/merchant-support/pre-sales/${convNo}/close`).set(authHeader(ownerToken))
    expect(closeExpired.status).toBe(409)
    expect(closeExpired.body.error.code).toBe('STATE_CONFLICT')
  })

  it('enforces 6-step precedence (incl. 5d before 5g, STATE_CONFLICT, same-key replay & P1-05 post-upload lost-access replay), internal+takeover 400 (P1-03), 3-party decoupling, and redacted_after_action', async () => {
    const { user: admin } = await createTestUser('p1-mat-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-mat-owner@test.local', 'pass123', { status: 'active' })
    const { user: otherOwner, password: otherOwnerPw } = await createTestMerchant('p1-mat-other@test.local', 'pass123', { status: 'active' })
    const { user: staffX, password: staffXPw } = await createTestUser('p1-mat-x@test.local', 'pass123')
    const { user: staffY, password: staffYPw } = await createTestUser('p1-mat-y@test.local', 'pass123')
    const { user: staffZ, password: staffZPw } = await createTestUser('p1-mat-z@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-mat-buyer@test.local', 'pass123')

    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })
    const ownerToken = await loginToken(owner.email, ownerPw)
    const otherOwnerToken = await loginToken(otherOwner.email, otherOwnerPw)
    const staffXToken = await loginToken(staffX.email, staffXPw)
    const staffYToken = await loginToken(staffY.email, staffYPw)
    const staffZToken = await loginToken(staffZ.email, staffZPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffXToken)
    await addStaffMember(ownerToken, staffYToken)
    await addStaffMember(ownerToken, staffZToken)

    const { ticket, ticketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
    })

    // Cross-shop owner gets 404 (never 403)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(otherOwnerToken))).status).toBe(404)

    // Strict mode unclaimed queue: MUST actually appear in list, GET detail -> 403 CONVERSATION_CLAIM_REQUIRED
    const listYBefore = await api.get('/api/merchant-support/tickets?view=active').set(authHeader(staffYToken))
    expect(listYBefore.status).toBe(200)
    expect(listYBefore.body.items.some((i: { ticketNo: string }) => i.ticketNo === ticketNo)).toBe(true)
    const detailBeforeClaim = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffYToken))
    expect(detailBeforeClaim.status).toBe(403)
    expect(detailBeforeClaim.body.error.code).toBe('CONVERSATION_CLAIM_REQUIRED')

    // Offline staff Y cannot claim -> 409 DUTY_STATUS_NOT_ACTIVE
    const offlineClaim = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    expect(offlineClaim.status).toBe(409)
    expect(offlineClaim.body.error.code).toBe('DUTY_STATUS_NOT_ACTIVE')

    // Release on unclaimed returns 409 STATE_CONFLICT (not 403)
    const releaseUnclaimed = await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(authHeader(staffYToken))
    expect(releaseUnclaimed.status).toBe(409)
    expect(releaseUnclaimed.body.error.code).toBe('STATE_CONFLICT')

    // P1-03 server guard: contradictory `internal: true` + `takeover: true` MUST return 400
    const badTakeoverInternal = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `bad-int-tk-${randomUUID()}`)
      .field('body', '矛盾参数')
      .field('internal', 'true')
      .field('takeover', 'true')
    expect(badTakeoverInternal.status).toBe(400)

    // Staff Z claims, sends a message with `sameKey`, then releases; Staff Y claims ->
    // Staff Z now lacks `canDiscover`: replaying the EXACT SAME `sameKey` with DIFFERENT body MUST return 404 (Step 3 before Step 5a)!
    await setDutyActive(staffZToken)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffZToken))).status).toBe(200)
    const sameKey = `reuse-key-${randomUUID()}`
    expect(
      (await api.post(`/api/merchant-support/tickets/${ticketNo}/messages`).set(authHeader(staffZToken)).set('Idempotency-Key', sameKey).field('body', '原始回复内容').field('internal', 'false')).status,
    ).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(authHeader(staffZToken))).status).toBe(200)

    await setDutyActive(staffYToken)
    const claimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    expect(claimY.status).toBe(200)
    expect(claimY.body.accessState).toBe('full')
    expect(claimY.body.viewerAccess.mode).toBe('handler')

    // Ticket disappears from Z's list and Z's sameKey different-body replay returns 404 (Step 3 precedes 5a!)
    const listZHidden = await api.get('/api/merchant-support/tickets?view=all').set(authHeader(staffZToken))
    expect(listZHidden.body.items.some((i: { ticketNo: string }) => i.ticketNo === ticketNo)).toBe(false)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffZToken))).status).toBe(404)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffZToken))).status).toBe(404)
    const hiddenDigestConflict = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(authHeader(staffZToken))
      .set('Idempotency-Key', sameKey)
      .field('body', '不同摘要重放内容')
      .field('internal', 'false')
    expect(hiddenDigestConflict.status).toBe(404)

    // P1-04 (5d BEFORE 5g): enable shared_read temporarily so bystander Z has `canReadFullText=true`, `canResolve=false`:
    // - `resolve` WITH non-empty public `note` while Y is chatting MUST return 409 ALREADY_CLAIMED (5d before 5g!)
    // - `resolve` WITHOUT `note` returns 403 CONVERSATION_ACTION_FORBIDDEN (5g)
    // - Same-key different-body replay with full-text access returns 409 IDEMPOTENCY_KEY_REUSED (5a)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(200)
    const bystanderResolveWithNote = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/resolve`)
      .set(authHeader(staffZToken))
      .send({ note: '旁观者企图借解决发公开回复' })
    expect(bystanderResolveWithNote.status).toBe(409)
    expect(bystanderResolveWithNote.body.error.code).toBe('ALREADY_CLAIMED')

    const bystanderResolveNoNote = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/resolve`)
      .set(authHeader(staffZToken))
      .send({})
    expect(bystanderResolveNoNote.status).toBe(403)
    expect(bystanderResolveNoNote.body.error.code).toBe('CONVERSATION_ACTION_FORBIDDEN')

    const visibleDigestConflict = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(authHeader(staffZToken))
      .set('Idempotency-Key', sameKey)
      .field('body', '共享模式下不同摘要重放')
      .field('internal', 'false')
    expect(visibleDigestConflict.status).toBe(409)
    expect(visibleDigestConflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')

    // Restore strict mode
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: false })).status).toBe(200)

    // P1-05: Post-upload exact replay race where caller loses `canReadFullText` between upload & write tx!
    // Hold Slot 4.5 EX (`merchant-cs-duty:<merchantId>:<staffY.id>`) so reqA & reqB BOTH pass `preCheck`
    // and upload distinct blobs, then release Slot 4.5 for reqA -> reqA commits -> owner releases staffY's claim
    // (dropping staffY to unclaimed strict queue: `canDiscover=true, canReadFullText=false`) -> reqB enters write tx
    // and MUST return 404 (NEVER 403 CONVERSATION_CLAIM_REQUIRED) AND clean up its unreferenced duplicate blob!
    const blobsBeforeP105 = (await storage.list()).length
    const p105Key = `p105-replay-${randomUUID()}`
    const dutyLockKeyY = `merchant-cs-duty:${merchant.id}:${staffY.id}`
    const p105Holder = new Client({ connectionString: process.env.DATABASE_URL })
    await p105Holder.connect()
    try {
      const holderPid = await getBackendPid(p105Holder)
      await p105Holder.query('BEGIN')
      await p105Holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [dutyLockKeyY])

      const slowReplayP = api
        .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
        .set(authHeader(staffYToken))
        .set('Idempotency-Key', p105Key)
        .field('body', 'P1-05失权精确重放带图')
        .field('internal', 'false')
        .attach('files', ONE_PX_PNG, { filename: 'p105-b.png', contentType: 'image/png' })
        .then((r) => r)

      // Wait until slowReplayP passed preCheck, uploaded its blob, and is blocked at Slot 4.5 SH
      await waitForAdvisoryWaiters({
        holderPid,
        advisoryKey: dutyLockKeyY,
        mode: 'ShareLock',
        expectedCount: 1,
      })
      expect((await storage.list()).length).toBe(blobsBeforeP105 + 1)

      // Commit winning message + release staffY's claim inside the SAME transaction before unblocking slowReplayP!
      // Compute matching requestHash by inserting exact winner via direct DB or running after: wait —
      // even cleaner: let's insert a winning request with the EXACT hash! Wait: we can run reqA BEFORE holding Slot 4.5?
      // No, if reqA committed before slowReplayP started, preCheck would catch it.
      // So capture exact requestHash from `contentHash({ ticketNo, body, internal, images: [sha256] })`:
      const { createHash } = await import('node:crypto')
      const pngSha = createHash('sha256').update(ONE_PX_PNG).digest('hex')
      const expectedHash = createHash('sha256')
        .update(JSON.stringify({ ticketNo, body: 'P1-05失权精确重放带图', internal: false, images: [pngSha] }))
        .digest('hex')
      await p105Holder.query(
        `INSERT INTO "SupportTicketMessage" ("ticketId", "authorUserId", "authorRole", "senderType", "kind", "visibility", "body", "requestKey", "requestHash", "createdAt")
         VALUES ($1, $2, 'merchant', 'human', 'message', 'public', 'P1-05失权精确重放带图', $3, $4, NOW())`,
        [ticket.id, staffY.id, p105Key, expectedHash],
      )
      await p105Holder.query(
        `UPDATE "SupportTicket"
         SET "receptionStatus" = 'waiting_human', "claimedByUserId" = NULL, "claimedAt" = NULL, "claimExpiresAt" = NULL,
             "lastHandledByUserId" = NULL, "lastHandledStaffId" = NULL, "claimEpoch" = "claimEpoch" + 1
         WHERE id = $1`,
        [ticket.id],
      )
      await p105Holder.query('COMMIT')

      const slowReplayRes = await slowReplayP
      expect(slowReplayRes.status).toBe(404)
      // Duplicate unreferenced blob MUST be cleaned up!
      expect((await storage.list()).length).toBe(blobsBeforeP105)
    } finally {
      await p105Holder.query('ROLLBACK').catch(() => {})
      await p105Holder.end()
    }

    // Re-claim as Staff Y, then Owner assigns business assignee = Staff X (while Staff Y remains active claimant!)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))).status).toBe(200)
    const assignX = await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })
    expect(assignX.status).toBe(200)

    // 3-party decoupling:
    const resolveByY = await api.post(`/api/merchant-support/tickets/${ticketNo}/resolve`).set(authHeader(staffYToken)).send({})
    expect(resolveByY.status).toBe(403)
    expect(resolveByY.body.error.code).toBe('CONVERSATION_ACTION_FORBIDDEN')

    const detailX = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffXToken))
    expect(detailX.status).toBe(200)
    expect(detailX.body.viewerAccess).toMatchObject({
      mode: 'assignee',
      canReadFullText: true,
      canReplyPublic: false,
      canPostInternalNote: true,
      canResolve: true,
      canEmitPublicReceipt: false,
    })
    const noteByX = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(authHeader(staffXToken))
      .set('Idempotency-Key', `note-${randomUUID()}`)
      .send({ body: '负责人内部协同备注', internal: true })
    expect(noteByX.status).toBe(200)

    const resolveNoteByX = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/resolve`)
      .set(authHeader(staffXToken))
      .send({ note: '偷发公开回复' })
    expect(resolveNoteByX.status).toBe(409)
    expect(resolveNoteByX.body.error.code).toBe('ALREADY_CLAIMED')

    const resolveCleanByX = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/resolve`)
      .set(authHeader(staffXToken))
      .send({})
    expect(resolveCleanByX.status).toBe(200)
    expect(resolveCleanByX.body.status).toBe('resolved')

    // Platform internal note never leaked to merchant
    await prisma.supportTicketMessage.create({
      data: {
        ticketId: ticket.id,
        authorUserId: admin.id,
        authorRole: 'admin',
        senderType: 'human',
        kind: 'message',
        visibility: 'internal',
        body: 'PLATFORM-SECRET-INTERNAL-NOTE',
      },
    })
    const ownerCheck = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(ownerToken))
    expect(JSON.stringify(ownerCheck.body)).not.toContain('PLATFORM-SECRET-INTERNAL-NOTE')

    // Claiming a `resolved` ticket with full-text access (owner / assignee) MUST return 409 STATE_CONFLICT (P1-04)!
    const claimResolvedOwner = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(ownerToken))
    expect(claimResolvedOwner.status).toBe(409)
    expect(claimResolvedOwner.body.error.code).toBe('STATE_CONFLICT')
    // Ordinary staff Z without access gets 404
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffZToken))).status).toBe(404)

    // P1-04: In strict mode, X reassigns resolved ticket to Z -> X loses access -> returns redacted_after_action omitting `messages`!
    const reassignToZ = await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(staffXToken)).send({ assigneeUserId: staffZ.id })
    expect(reassignToZ.status).toBe(200)
    expect(reassignToZ.body.accessState).toBe('redacted_after_action')
    expect(reassignToZ.body.action).toBe('reassigned')
    expect('messages' in reassignToZ.body).toBe(false)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffXToken))).status).toBe(404)

    // Pre-sales: P0-03 release in strict mode returns redacted_after_action omitting `messages` + owner takeover writes audit
    const createPs = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前问题' })
    expect(createPs.status).toBe(201)
    const convNo = createPs.body.conversationNo as string

    expect((await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(authHeader(staffYToken))).status).toBe(200)
    const relPs = await api.post(`/api/merchant-support/pre-sales/${convNo}/release`).set(authHeader(staffYToken))
    expect(relPs.status).toBe(200)
    expect(relPs.body.accessState).toBe('redacted_after_action')
    expect(relPs.body.action).toBe('released')
    expect('messages' in relPs.body).toBe(false)

    // Re-claim by Y, enable shared_read -> Z reads read-only, cannot reply/close/takeover; owner takes over -> audit recorded
    expect((await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(authHeader(staffYToken))).status).toBe(200)
    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(200)

    const psZ = await api.get(`/api/merchant-support/pre-sales/${convNo}`).set(authHeader(staffZToken))
    expect(psZ.status).toBe(200)
    expect(psZ.body.viewerAccess.mode).toBe('shared_readonly')
    expect(psZ.body.viewerAccess.canReplyPublic).toBe(false)
    expect((await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(authHeader(staffZToken)).send({ takeover: true })).status).toBe(403)
    expect((await api.post(`/api/merchant-support/pre-sales/${convNo}/close`).set(authHeader(staffZToken))).status).toBe(403)

    const ownerNoTakeover = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `own-rep-${randomUUID()}`)
      .send({ body: '直接回复' })
    expect(ownerNoTakeover.status).toBe(409)
    expect(ownerNoTakeover.body.error.code).toBe('ALREADY_CLAIMED')

    const ownerTakeover = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/claim`)
      .set(authHeader(ownerToken))
      .send({ takeover: true })
    expect(ownerTakeover.status).toBe(200)

    const takeoverAudits = await prisma.merchantCsPolicyAudit.findMany({
      where: { merchantId: merchant.id, action: 'owner_takeover_pre_sales', targetRef: convNo },
    })
    expect(takeoverAudits).toHaveLength(1)
    expect(takeoverAudits[0]).toMatchObject({
      actorUserId: owner.id,
      previousClaimantUserId: staffY.id,
      nextClaimantUserId: owner.id,
    })
  })

  it('enforces dual tenure anchors across re-hire, bi-directional revoke vs buyer/admin/auto close concurrency (P1-07), legacy triggers, and pre-sales trigger isolation', async () => {
    const { user: admin } = await createTestUser('p1-ten-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-ten-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-ten-a@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-ten-buyer@test.local', 'pass123')
    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })

    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffAToken = await loginToken(staffA.email, staffAPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffAToken)
    await setDutyActive(staffAToken)

    const staffTenure1 = await prisma.merchantStaff.findFirstOrThrow({
      where: { merchantId: merchant.id, userId: staffA.id, status: 'active' },
    })

    // Ticket 1 & Pre-sales 1: claim & close -> zero double-increment, pre-sales trigger never references SupportTicket columns
    const t1 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T1' })
    expect((await api.post(`/api/merchant-support/tickets/${t1.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${t1.ticketNo}/close`).set(authHeader(staffAToken)).send({ reason: 'done' })).status).toBe(200)
    const t1Row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t1.ticket.id } })
    expect(t1Row.lastHandledByUserId).toBe(staffA.id)
    expect(t1Row.lastHandledStaffId).toBe(staffTenure1.id)
    expect(t1Row.claimEpoch).toBe(2)

    const ps1Res = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-ten-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前任职期测试' })
    const ps1No = ps1Res.body.conversationNo as string
    expect((await api.post(`/api/merchant-support/pre-sales/${ps1No}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/pre-sales/${ps1No}/close`).set(authHeader(staffAToken))).status).toBe(200)
    const ps1Row = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: ps1No } })
    expect(ps1Row.lastHandledByUserId).toBe(staffA.id)
    expect(ps1Row.lastHandledStaffId).toBe(staffTenure1.id)
    expect(ps1Row.claimEpoch).toBe(2)

    // Legacy mixed-version `resolved -> open` reopen clears lastHandled* & increments claimEpoch
    const t2 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T2-reopen' })
    expect((await api.post(`/api/merchant-support/tickets/${t2.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${t2.ticketNo}/resolve`).set(authHeader(staffAToken)).send({})).status).toBe(200)
    const epochBeforeLegacyReopen = (await prisma.supportTicket.findUniqueOrThrow({ where: { id: t2.ticket.id } })).claimEpoch
    await prisma.$executeRaw`
      UPDATE "SupportTicket"
      SET "status" = 'open', "resolvedAt" = NULL, "receptionStatus" = 'unclaimed', "claimedByUserId" = NULL
      WHERE id = ${t2.ticket.id}
    `
    const t2AfterReopen = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t2.ticket.id } })
    expect(t2AfterReopen.lastHandledByUserId).toBeNull()
    expect(t2AfterReopen.lastHandledStaffId).toBeNull()
    expect(t2AfterReopen.claimEpoch).toBe(epochBeforeLegacyReopen + 1)
    expect((await api.post(`/api/support/tickets/${t2.ticketNo}/withdraw`).set(authHeader(buyerToken))).status).toBe(200)
    expect((await api.get(`/api/merchant-support/tickets/${t2.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)

    // Legacy mixed-version release of `resolved + human_active` clears lastHandled* & increments claimEpoch
    const t3 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T3-res-rel' })
    await prisma.$executeRaw`
      UPDATE "SupportTicket"
      SET "status" = 'resolved', "resolvedAt" = NOW(), "receptionStatus" = 'human_active',
          "claimedByUserId" = ${staffA.id}, "lastHandledByUserId" = ${staffA.id},
          "lastHandledStaffId" = ${staffTenure1.id}, "claimEpoch" = 5
      WHERE id = ${t3.ticket.id}
    `
    await prisma.$executeRaw`
      UPDATE "SupportTicket"
      SET "receptionStatus" = 'waiting_human', "claimedByUserId" = NULL, "claimedAt" = NULL, "claimExpiresAt" = NULL
      WHERE id = ${t3.ticket.id}
    `
    const t3AfterRel = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t3.ticket.id } })
    expect(t3AfterRel.lastHandledByUserId).toBeNull()
    expect(t3AfterRel.lastHandledStaffId).toBeNull()
    expect(t3AfterRel.claimEpoch).toBe(6)
    expect((await api.get(`/api/merchant-support/tickets/${t3.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)

    // Bi-directional concurrency (R2-P0-01 & P1-07):
    // 1) Tenure #1: Revoke vs Buyer `/withdraw` racing on the SAME assigned ticket (real PG row-lock barrier)
    // 2) Tenure #2: Revoke vs Admin `/close` AND Revoke vs `closeStaleResolvedTickets` auto-close (real PG row-lock barrier)
    // After each re-hire, strict-mode Staff A MUST receive 404 on ALL prior-tenure historical & concurrently closed sessions!
    const tBuyerRace = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T-buyer-race' })
    expect((await api.post(`/api/merchant-support/tickets/${tBuyerRace.ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)

    const rowHolder = new Client({ connectionString: process.env.DATABASE_URL })
    await rowHolder.connect()
    try {
      const holderPid = await getBackendPid(rowHolder)
      await rowHolder.query('BEGIN')
      await rowHolder.query('SELECT "id" FROM "SupportTicket" WHERE "id" = $1 FOR UPDATE', [tBuyerRace.ticket.id])

      const revokeP = api.post(`/api/merchant-support/staff/${staffTenure1.id}/remove`).set(authHeader(ownerToken)).then((r) => r)
      const withdrawP = api.post(`/api/support/tickets/${tBuyerRace.ticketNo}/withdraw`).set(authHeader(buyerToken)).then((r) => r)

      await waitForRowLockWaiters({
        holderPid,
        tableName: 'SupportTicket',
        expectedCount: 2,
      })

      await rowHolder.query('COMMIT')
      const [revokeRes, withdrawRes] = await Promise.all([revokeP, withdrawP])
      expect(revokeRes.status).toBe(204)
      expect(withdrawRes.status).toBe(200)

      // Re-hire Staff A -> tenure #2 (strictly distinct MerchantStaff.id)
      await addStaffMember(ownerToken, staffAToken)
      const staffTenure2 = await prisma.merchantStaff.findFirstOrThrow({
        where: { merchantId: merchant.id, userId: staffA.id, status: 'active' },
      })
      expect(staffTenure2.id).not.toBe(staffTenure1.id)
      expect((await api.get(`/api/merchant-support/tickets/${t1.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
      expect((await api.get(`/api/merchant-support/tickets/${tBuyerRace.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
      expect((await api.get(`/api/merchant-support/pre-sales/${ps1No}`).set(authHeader(staffAToken))).status).toBe(404)

      // Tenure #2: race `removeStaff` against BOTH admin `/close` AND `closeStaleResolvedTickets` auto-close!
      const tAdminRace = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T-admin-race' })
      const tAutoRace = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T-auto-race' })
      expect((await api.post(`/api/merchant-support/tickets/${tAdminRace.ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)
      expect((await api.post(`/api/merchant-support/tickets/${tAutoRace.ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)
      expect((await api.post(`/api/merchant-support/tickets/${tAutoRace.ticketNo}/resolve`).set(authHeader(staffAToken)).send({})).status).toBe(200)
      await prisma.supportTicket.update({
        where: { id: tAutoRace.ticket.id },
        data: { resolvedAt: new Date(Date.now() - 4 * 86400_000) },
      })
      expect((await api.post(`/api/merchant-support/tickets/${tAdminRace.ticketNo}/escalate`).set(authHeader(staffAToken))).status).toBe(200)

      await rowHolder.query('BEGIN')
      await rowHolder.query(
        'SELECT "id" FROM "SupportTicket" WHERE "id" = ANY($1::int4[]) ORDER BY "id" ASC FOR UPDATE',
        [[tAdminRace.ticket.id, tAutoRace.ticket.id]],
      )

      const revokeP2 = api.post(`/api/merchant-support/staff/${staffTenure2.id}/remove`).set(authHeader(ownerToken)).then((r) => r)
      const adminCloseP = closeTicketAsAdmin(admin.id, tAdminRace.ticketNo, '并发管理员关闭', randomUUID())
      const autoCloseP = closeStaleResolvedTickets()

      await waitForRowLockWaiters({
        holderPid,
        tableName: 'SupportTicket',
        expectedCount: 3,
      })

      await rowHolder.query('COMMIT')
      const [revokeRes2, adminCloseRes, autoClosedCount] = await Promise.all([
        revokeP2,
        adminCloseP,
        autoCloseP,
      ])
      expect(revokeRes2.status).toBe(204)
      expect(adminCloseRes.status).toBe('closed')
      expect(autoClosedCount).toBeGreaterThanOrEqual(1)

      // Re-hire Staff A -> tenure #3 -> MUST get 404 on ALL prior-tenure historical & concurrently closed sessions!
      await addStaffMember(ownerToken, staffAToken)
      const staffTenure3 = await prisma.merchantStaff.findFirstOrThrow({
        where: { merchantId: merchant.id, userId: staffA.id, status: 'active' },
      })
      expect(staffTenure3.id).not.toBe(staffTenure2.id)
      for (const oldNo of [t1.ticketNo, tBuyerRace.ticketNo, tAdminRace.ticketNo, tAutoRace.ticketNo]) {
        expect((await api.get(`/api/merchant-support/tickets/${oldNo}`).set(authHeader(staffAToken))).status).toBe(404)
      }
      expect((await api.get(`/api/merchant-support/pre-sales/${ps1No}`).set(authHeader(staffAToken))).status).toBe(404)

      // R4-P1: Legacy revokeStaff simulation covering BOTH `lastHandledStaffId` (claimed+closed across BOTH channels,
      // unassigned!) AND `assigneeStaffId` (assigned+withdrawn), plus detail, attachment, and notification isolation!
      await prisma.systemConfig.upsert({ where: { key: 'notificationEnabled' }, create: { key: 'notificationEnabled', value: 1 }, update: { value: 1 } })
      await setDutyActive(staffAToken)

      // 1) After-sales claimed+closed (unassigned) with buyer attachment & merchant notification
      const t4Claim = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T4-claim-closed' })
      const t4BuyerAttRes = await api
        .post(`/api/support/tickets/${t4Claim.ticketNo}/messages`)
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', `t4-att-${randomUUID()}`)
        .field('body', '买家凭证图')
        .attach('files', ONE_PX_PNG, { filename: 't4-proof.png', contentType: 'image/png' })
      expect(t4BuyerAttRes.status).toBe(200)
      const t4AttRow = await prisma.supportTicketAttachment.findFirstOrThrow({ where: { ticketId: t4Claim.ticket.id } })
      expect((await api.post(`/api/merchant-support/tickets/${t4Claim.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
      expect((await api.post(`/api/merchant-support/tickets/${t4Claim.ticketNo}/close`).set(authHeader(staffAToken)).send({ reason: 'closed-in-tenure-3' })).status).toBe(200)
      const t4ClaimBefore = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t4Claim.ticket.id } })
      expect(t4ClaimBefore.assigneeUserId).toBeNull()
      expect(t4ClaimBefore.lastHandledByUserId).toBe(staffA.id)
      expect(t4ClaimBefore.lastHandledStaffId).toBe(staffTenure3.id)

      // 2) Pre-sales claimed+closed with merchant notification
      const ps4Create = await api
        .post('/api/pre-sales')
        .set(authHeader(buyerToken))
        .set('Idempotency-Key', `ps4-legacy-${randomUUID()}`)
        .send({ sourceType: 'shop', merchantId: merchant.id, body: '旧版离任售前终态锚点' })
      expect(ps4Create.status).toBe(201)
      const ps4No = ps4Create.body.conversationNo as string
      expect((await api.post(`/api/merchant-support/pre-sales/${ps4No}/claim`).set(authHeader(staffAToken))).status).toBe(200)
      expect((await api.post(`/api/merchant-support/pre-sales/${ps4No}/close`).set(authHeader(staffAToken))).status).toBe(200)
      const ps4Before = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: ps4No } })
      expect(ps4Before.lastHandledByUserId).toBe(staffA.id)
      expect(ps4Before.lastHandledStaffId).toBe(staffTenure3.id)

      // 3) After-sales assigned-only + buyer withdrawn (`assigneeStaffId` anchor)
      const t4Assign = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T4-assign-closed' })
      expect((await api.post(`/api/merchant-support/tickets/${t4Assign.ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)
      expect((await api.post(`/api/support/tickets/${t4Assign.ticketNo}/withdraw`).set(authHeader(buyerToken))).status).toBe(200)
      const t4AssignBefore = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t4Assign.ticket.id } })
      expect(t4AssignBefore.assigneeStaffId).toBe(staffTenure3.id)

      // Prove pre-revoke access works on detail, attachment, and merchant notifications for tenure #3
      expect((await api.get(`/api/merchant-support/tickets/${t4Claim.ticketNo}`).set(authHeader(staffAToken))).status).toBe(200)
      expect((await api.get(`/api/merchant-support/tickets/${t4Claim.ticketNo}/attachments/${t4AttRow.id}`).set(authHeader(staffAToken))).status).toBe(200)
      expect((await api.get(`/api/merchant-support/pre-sales/${ps4No}`).set(authHeader(staffAToken))).status).toBe(200)
      const notifsBeforeLegacyRevoke = await listNotifications(staffA.id, { category: 'support', limit: 50 })
      expect(notifsBeforeLegacyRevoke.notifications.some((n) => n.deeplink.includes(t4Claim.ticketNo))).toBe(true)
      expect(notifsBeforeLegacyRevoke.notifications.some((n) => n.deeplink.includes(ps4No))).toBe(true)

      // Legacy revokeStaff ONLY marks MerchantStaff revoked (leaving stale tenure #3 `lastHandledStaffId` & `assigneeStaffId` in DB!)
      await prisma.merchantStaff.update({ where: { id: staffTenure3.id }, data: { status: 'revoked', revokedAt: new Date() } })
      await addStaffMember(ownerToken, staffAToken)
      const staffTenure4 = await prisma.merchantStaff.findFirstOrThrow({
        where: { merchantId: merchant.id, userId: staffA.id, status: 'active' },
      })
      expect(staffTenure4.id).not.toBe(staffTenure3.id)
      // Confirm DB rows still hold non-null tenure #3 anchors (proving isolation comes from tenure-anchor matching, not cleanup)
      expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: t4Claim.ticket.id } })).lastHandledStaffId).toBe(staffTenure3.id)
      expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: ps4No } })).lastHandledStaffId).toBe(staffTenure3.id)
      expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: t4Assign.ticket.id } })).assigneeStaffId).toBe(staffTenure3.id)

      // Re-hired Staff A (tenure #4, strict mode) MUST be denied across details, attachment, and notifications!
      expect((await api.get(`/api/merchant-support/tickets/${t4Claim.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
      expect((await api.get(`/api/merchant-support/tickets/${t4Claim.ticketNo}/attachments/${t4AttRow.id}`).set(authHeader(staffAToken))).status).toBe(404)
      expect((await api.get(`/api/merchant-support/tickets/${t4Assign.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
      expect((await api.get(`/api/merchant-support/pre-sales/${ps4No}`).set(authHeader(staffAToken))).status).toBe(404)
      const notifsAfterRehire = await listNotifications(staffA.id, { category: 'support', limit: 50 })
      expect(notifsAfterRehire.notifications.some((n) => n.deeplink.includes(t4Claim.ticketNo))).toBe(false)
      expect(notifsAfterRehire.notifications.some((n) => n.deeplink.includes(ps4No))).toBe(false)

      // P1 removeStaff directly clears `lastHandledByUserId` & `lastHandledStaffId` on closed ticket T5 as well
      const t5 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T5-p1-revoke-closed' })
      await setDutyActive(staffAToken)
      expect((await api.post(`/api/merchant-support/tickets/${t5.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
      expect((await api.post(`/api/merchant-support/tickets/${t5.ticketNo}/close`).set(authHeader(staffAToken)).send({ reason: 'done' })).status).toBe(200)
      expect((await api.post(`/api/merchant-support/staff/${staffTenure4.id}/remove`).set(authHeader(ownerToken))).status).toBe(204)
      const t5AfterRevoke = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t5.ticket.id } })
      expect(t5AfterRevoke.lastHandledByUserId).toBeNull()
      expect(t5AfterRevoke.lastHandledStaffId).toBeNull()
    } finally {
      await rowHolder.query('ROLLBACK').catch(() => {})
      await rowHolder.end()
    }
  })

  it('filters merchant workbench notifications live with verified pre-revocation markAsRead arg order while preserving merchant-initiated platform tickets (R2-P1-01, P1-07)', async () => {
    const { user: admin, password: adminPw } = await createTestUser('p1-ntf-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-ntf-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-ntf-a@test.local', 'pass123')
    const { user: staffB, password: staffBPw } = await createTestUser('p1-ntf-b@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-ntf-buyer@test.local', 'pass123')

    await prisma.systemConfig.upsert({ where: { key: 'notificationEnabled' }, create: { key: 'notificationEnabled', value: 1 }, update: { value: 1 } })
    const adminToken = await loginToken(admin.email, adminPw)
    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffAToken = await loginToken(staffA.email, staffAPw)
    const staffBToken = await loginToken(staffB.email, staffBPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffAToken)
    await addStaffMember(ownerToken, staffBToken)

    // 1) Merchant-initiated platform ticket (channel='platform', requesterRole='merchant')
    const platRes = await api
      .post('/api/support/tickets')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `plat-${randomUUID()}`)
      .field('requesterRole', 'merchant')
      .field('category', 'other')
      .field('subject', '店铺结算咨询')
      .field('body', '请问结算周期')
    expect(platRes.status).toBe(201)
    const platTicketNo = platRes.body.ticketNo as string

    expect(
      (await api.post(`/api/admin/support-tickets/${platTicketNo}/messages`).set(authHeader(adminToken)).set('Idempotency-Key', `adm-rep-${randomUUID()}`).field('body', '平台已核实回复').field('internal', 'false')).status,
    ).toBe(200)
    expect(
      (await api.post(`/api/admin/support-tickets/${platTicketNo}/resolve`).set(authHeader(adminToken)).set('Idempotency-Key', `adm-res-${randomUUID()}`).send({ note: '已解决' })).status,
    ).toBe(200)

    const ownerPlatList = await listNotifications(owner.id, { category: 'support' })
    const platEventTypes = ownerPlatList.notifications.map((n) => n.eventType)
    expect(platEventTypes).toContain('support.replied_requester')
    expect(platEventTypes).toContain('support.resolved_requester')
    expect((await getUnreadCount(owner.id)).count).toBeGreaterThanOrEqual(2)
    expect(await getRealtimeEnvelope(ownerPlatList.notifications[0].id, owner.id)).not.toBeNull()

    // 2) Create 2 unclaimed merchant tickets: prove Staff B CAN markAsRead(userId, notifId) BEFORE claim,
    //    then Staff A claims ticket 1 -> exact same (staffB.id, notif1.id) now fails 404 across every notification API!
    const { ticketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'NTF-T1',
    })
    const { ticketNo: ticketNo2 } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'NTF-T2',
    })
    const beforeListB = await listNotifications(staffB.id, { category: 'support' })
    const targetNotifB1 = beforeListB.notifications.find((n) => n.deeplink.includes(ticketNo))
    const targetNotifB2 = beforeListB.notifications.find((n) => n.deeplink.includes(ticketNo2))
    expect(targetNotifB1).toBeDefined()
    expect(targetNotifB2).toBeDefined()
    expect((await getUnreadCount(staffB.id)).count).toBe(2)

    // Positive control BEFORE revocation: exact signature `markAsRead(userId, notificationId)` succeeds!
    const readBeforeRevoke = await markAsRead(staffB.id, targetNotifB2!.id)
    expect(readBeforeRevoke.status).toBe('read')
    expect(await getRealtimeEnvelope(targetNotifB1!.id, staffB.id)).not.toBeNull()

    // Staff A claims ticket 1 -> notif1 vanishes for Staff B immediately!
    await setDutyActive(staffAToken)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)

    const afterListB = await listNotifications(staffB.id, { category: 'support' })
    expect(afterListB.notifications.some((n) => n.id === targetNotifB1!.id)).toBe(false)
    expect((await getUnreadCount(staffB.id)).count).toBe(0)
    expect(await getRealtimeEnvelope(targetNotifB1!.id, staffB.id)).toBeNull()
    await expect(markAsRead(staffB.id, targetNotifB1!.id)).rejects.toMatchObject({ status: 404 })

    // Archived view also filters out revoked notifications
    await prisma.notification.update({ where: { id: targetNotifB1!.id }, data: { status: 'archived' } })
    expect(
      (await listNotifications(staffB.id, { status: 'archived', category: 'support' })).notifications.some(
        (n) => n.id === targetNotifB1!.id,
      ),
    ).toBe(false)
    // markAllAsRead does not touch hidden unread notifications
    await prisma.notification.update({ where: { id: targetNotifB1!.id }, data: { status: 'unread' } })
    expect((await markAllAsRead(staffB.id)).updated).toBe(0)

    // Owner-only CS quota alert stays visible to owner and hidden from staff
    await prisma.notification.create({
      data: {
        recipientUserId: owner.id,
        recipientRole: 'merchant',
        category: 'support',
        eventType: 'cs.quota_low_merchant',
        title: '额度预警',
        body: '剩余额度不足',
        level: 'warning',
        deeplink: '/merchant/customer-service',
        relatedMerchantId: merchant.id,
        dedupeKey: `quota-low-${merchant.id}-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 7 * 86400_000),
      },
    })
    const ownerAll = await listNotifications(owner.id, { category: 'support' })
    expect(ownerAll.notifications.some((n) => n.eventType === 'cs.quota_low_merchant')).toBe(true)
  })

  it('enforces bystander read-receipt suppression, raw non-empty exact publicReceiptEpoch (P1-02), and dual-epoch X->Z->X protection', async () => {
    const { user: admin } = await createTestUser('p1-rcpt-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-rcpt-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffX, password: staffXPw } = await createTestUser('p1-rcpt-x@test.local', 'pass123')
    const { user: staffY, password: staffYPw } = await createTestUser('p1-rcpt-y@test.local', 'pass123')
    const { user: staffZ, password: staffZPw } = await createTestUser('p1-rcpt-z@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-rcpt-buyer@test.local', 'pass123')
    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })

    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffXToken = await loginToken(staffX.email, staffXPw)
    const staffYToken = await loginToken(staffY.email, staffYPw)
    const staffZToken = await loginToken(staffZ.email, staffZPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffXToken)
    await addStaffMember(ownerToken, staffYToken)
    await addStaffMember(ownerToken, staffZToken)
    await setDutyActive(staffXToken)
    await setDutyActive(staffYToken)

    expect((await api.put('/api/merchant-support/settings/shared-read').set(authHeader(ownerToken)).send({ enabled: true })).status).toBe(200)

    const { ticket, ticketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
    })
    const buyerMsg = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: ticket.id, authorUserId: buyer.id },
    })

    // 1) Assign unclaimed ticket to X -> get X's initial epoch -> test P1-02 raw exact epoch validation
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })).status).toBe(200)
    const xDetail1 = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffXToken))
    const oldAssigneeEpoch = xDetail1.body.viewerAccess.publicReceiptEpoch as string
    expect(oldAssigneeEpoch).toContain(`unclaimed:assignee:${staffX.id}:`)

    // P1-02: missing, empty "", whitespace " ", and padded " epoch " MUST ALL return 200,
    // advance personal lastReadMessageId, return publicReceiptMessageId: null, and NEVER advance buyer receipt!
    for (const badEpoch of [undefined, '', '   ', ` ${oldAssigneeEpoch} `]) {
      const payload: Record<string, unknown> = {
        lastReadMessageId: buyerMsg.id,
        publicReceiptMessageId: buyerMsg.id,
      }
      if (badEpoch !== undefined) payload.publicReceiptEpoch = badEpoch
      const res = await api
        .post(`/api/merchant-support/tickets/${ticketNo}/read`)
        .set(authHeader(staffXToken))
        .send(payload)
      expect(res.status).toBe(200)
      expect(res.body.lastReadMessageId).toBe(buyerMsg.id)
      expect(res.body.publicReceiptMessageId).toBeNull()
    }
    expect(await prisma.conversationReceiptState.count()).toBe(0)

    // Same P1-02 raw exact epoch checks on pre-sales channel!
    const psCreate = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-rcpt-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前严格回执代次测试' })
    const psNo = psCreate.body.conversationNo as string
    const psBuyerMsgId = psCreate.body.messages[0].id as number
    const psClaim = await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(authHeader(staffYToken))
    const psValidEpoch = psClaim.body.viewerAccess.publicReceiptEpoch as string
    for (const badEpoch of [undefined, '', '   ', ` ${psValidEpoch} `]) {
      const payload: Record<string, unknown> = {
        lastReadMessageId: psBuyerMsgId,
        publicReceiptMessageId: psBuyerMsgId,
      }
      if (badEpoch !== undefined) payload.publicReceiptEpoch = badEpoch
      const res = await api
        .post(`/api/merchant-support/pre-sales/${psNo}/read`)
        .set(authHeader(staffYToken))
        .send(payload)
      expect(res.status).toBe(200)
      expect(res.body.lastReadMessageId).toBe(psBuyerMsgId)
      expect(res.body.publicReceiptMessageId).toBeNull()
    }
    expect(await prisma.conversationReceiptState.count()).toBe(0)
    const psValidRead = await api
      .post(`/api/merchant-support/pre-sales/${psNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: psBuyerMsgId, publicReceiptMessageId: psBuyerMsgId, publicReceiptEpoch: psValidEpoch })
    expect(psValidRead.status).toBe(200)
    expect(psValidRead.body.publicReceiptMessageId).toBe(psBuyerMsgId)
    // Calling /read WITHOUT publicReceiptMessageId does NOT echo historical watermark
    const psPersonalOnly = await api
      .post(`/api/merchant-support/pre-sales/${psNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: psBuyerMsgId })
    expect(psPersonalOnly.status).toBe(200)
    expect(psPersonalOnly.body.publicReceiptMessageId).toBeNull()

    // Reassign X -> Z -> X increments assignmentEpoch (R3-P1-02)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffZ.id })).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })).status).toBe(200)

    const staleReassignRes = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffXToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: oldAssigneeEpoch })
    expect(staleReassignRes.status).toBe(200)
    expect(staleReassignRes.body.publicReceiptMessageId).toBeNull()

    // 2) Staff Y claims -> bystander Z & supervising owner CANNOT emit public receipt; Y release/re-claim rotates epoch
    const claimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    const yEpoch1 = claimY.body.viewerAccess.publicReceiptEpoch as string
    expect(yEpoch1).toBe(`claim:${staffY.id}:1`)

    expect(
      (await api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(authHeader(staffZToken)).send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })).body.publicReceiptMessageId,
    ).toBeNull()
    expect(
      (await api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(authHeader(ownerToken)).send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })).body.publicReceiptMessageId,
    ).toBeNull()

    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(authHeader(staffYToken))).status).toBe(200)
    const reclaimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    const yEpoch2 = reclaimY.body.viewerAccess.publicReceiptEpoch as string
    expect(yEpoch2).not.toBe(yEpoch1)

    expect(
      (await api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(authHeader(staffYToken)).send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })).body.publicReceiptMessageId,
    ).toBeNull()
    const validClaimRead = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch2 })
    expect(validClaimRead.status).toBe(200)
    expect(validClaimRead.body.publicReceiptMessageId).toBe(buyerMsg.id)
    // Personal-only /read after public receipt does NOT echo historical watermark
    const asPersonalOnly = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: buyerMsg.id })
    expect(asPersonalOnly.status).toBe(200)
    expect(asPersonalOnly.body.publicReceiptMessageId).toBeNull()
  })

  it('enforces duty status dual CAS across active-v1 re-hire, absent-row v0 re-hire with auto-claim protection, consecutive legacy re-hire, and Slot 4.5 auto-claim vs batch-release serialization (P1-07)', async () => {
    const { user: admin } = await createTestUser('p1-cas-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-cas-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-cas-a@test.local', 'pass123')
    const { user: staffB, password: staffBPw } = await createTestUser('p1-cas-b@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-cas-buyer@test.local', 'pass123')
    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })

    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffAToken = await loginToken(staffA.email, staffAPw)
    const staffBToken = await loginToken(staffB.email, staffBPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffAToken)
    await addStaffMember(ownerToken, staffBToken)

    // 1) Start Staff A at `active v1` -> legacy revoke + consecutive legacy re-hires (#1 -> #2 -> #3):
    //    MUST NOT inherit prior `active` state, MUST report `offline`, AND stale `{ expectedVersion: 1, expectedTenureKey: tenureA1 }`
    //    MUST fail 409 STATE_CONFLICT without touching a newly claimed ticket in tenure #3!
    const selfA0 = await api.get('/api/merchant-support/self').set(authHeader(staffAToken))
    const tenureA1 = selfA0.body.dutyTenureKey as string
    const actA1 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'active',
      expectedVersion: 0,
      expectedTenureKey: tenureA1,
    })
    expect(actA1.status).toBe(200)
    expect(actA1.body).toMatchObject({ dutyStatus: 'active', version: 1, dutyTenureKey: tenureA1 })

    const rowA1 = await prisma.merchantStaff.findFirstOrThrow({ where: { merchantId: merchant.id, userId: staffA.id, status: 'active' } })
    await prisma.merchantStaff.update({ where: { id: rowA1.id }, data: { status: 'revoked', revokedAt: new Date() } })
    const rowA2 = await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staffA.id, invitedByUserId: owner.id } })
    await prisma.merchantStaff.update({ where: { id: rowA2.id }, data: { status: 'revoked', revokedAt: new Date() } })
    const rowA3 = await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staffA.id, invitedByUserId: owner.id } })

    const selfA3 = await api.get('/api/merchant-support/self').set(authHeader(staffAToken))
    expect(selfA3.body.dutyStatus).toBe('offline') // NEVER inherits prior-tenure active!
    expect(selfA3.body.dutyTenureKey).toBe(`m:${merchant.id}:staff:${rowA3.id}`)

    // Assign a new ticket to Staff A in tenure #3 -> Staff A auto-claims while offline -> stale tenure #1 release MUST fail 409 & preserve claim!
    const { ticketNo: newTenureTicketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'NewTenureA3',
    })
    expect((await api.post(`/api/merchant-support/tickets/${newTenureTicketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)
    expect(
      (await api.post(`/api/merchant-support/tickets/${newTenureTicketNo}/messages`).set(authHeader(staffAToken)).set('Idempotency-Key', `a3-auto-${randomUUID()}`).field('body', '新任职期自动认领回复').field('internal', 'false')).status,
    ).toBe(200)

    const staleActiveV1Rel = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 1,
      expectedTenureKey: tenureA1,
    })
    expect(staleActiveV1Rel.status).toBe(409)
    expect(staleActiveV1Rel.body.error.code).toBe('STATE_CONFLICT')
    const preservedA3 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: newTenureTicketNo } })
    expect(preservedA3.receptionStatus).toBe('human_active')
    expect(preservedA3.claimedByUserId).toBe(staffA.id)

    // 2) Absent-row (`v0`, NO MerchantCsDutyState row!) Staff B -> legacy revoke -> legacy re-hire (still absent-row `v0`!) ->
    //    auto-claim assigned ticket in tenure #2 -> delayed tenure #1 `{ expectedVersion: 0, expectedTenureKey: tenureB1, releaseActiveClaims: true }`
    //    MUST fail 409 STATE_CONFLICT AND preserve tenure #2's active claim!
    const selfB1 = await api.get('/api/merchant-support/self').set(authHeader(staffBToken))
    const tenureB1 = selfB1.body.dutyTenureKey as string
    expect(selfB1.body.dutyStatusVersion).toBe(0)
    expect(
      await prisma.merchantCsDutyState.findUnique({ where: { merchantId_userId: { merchantId: merchant.id, userId: staffB.id } } }),
    ).toBeNull()

    const rowB1 = await prisma.merchantStaff.findFirstOrThrow({ where: { merchantId: merchant.id, userId: staffB.id, status: 'active' } })
    await prisma.merchantStaff.update({ where: { id: rowB1.id }, data: { status: 'revoked', revokedAt: new Date() } })
    const rowB2 = await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staffB.id, invitedByUserId: owner.id } })
    const selfB2 = await api.get('/api/merchant-support/self').set(authHeader(staffBToken))
    const tenureB2 = selfB2.body.dutyTenureKey as string
    expect(tenureB2).toBe(`m:${merchant.id}:staff:${rowB2.id}`)
    expect(selfB2.body.dutyStatusVersion).toBe(0)

    const { ticketNo: absentRowTicketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'AbsentRowB2',
    })
    expect((await api.post(`/api/merchant-support/tickets/${absentRowTicketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffB.id })).status).toBe(200)
    expect(
      (await api.post(`/api/merchant-support/tickets/${absentRowTicketNo}/messages`).set(authHeader(staffBToken)).set('Idempotency-Key', `b2-auto-${randomUUID()}`).field('body', '缺行复聘自动认领回复').field('internal', 'false')).status,
    ).toBe(200)

    const staleAbsentV0Rel = await api.put('/api/merchant-support/duty-status').set(authHeader(staffBToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: tenureB1,
    })
    expect(staleAbsentV0Rel.status).toBe(409)
    expect(staleAbsentV0Rel.body.error.code).toBe('STATE_CONFLICT')
    const preservedB2 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: absentRowTicketNo } })
    expect(preservedB2.receptionStatus).toBe('human_active')
    expect(preservedB2.claimedByUserId).toBe(staffB.id)

    // 3) Same-tenure absent-row release consumes 0 -> 1, releases `absentRowTicketNo`, and delayed v0 retry fails 409 STATE_CONFLICT!
    const validB2Rel0 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffBToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: tenureB2,
    })
    expect(validB2Rel0.status).toBe(200)
    expect(validB2Rel0.body).toMatchObject({ dutyStatus: 'offline', version: 1, releasedAfterSalesCount: 1 })

    const retryB2V0 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffBToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: tenureB2,
    })
    expect(retryB2V0.status).toBe(409)
    expect(retryB2V0.body.error.code).toBe('STATE_CONFLICT')

    // Same-status offline -> offline release (0 claims) still consumes 1 -> 2
    const relZero = await api.put('/api/merchant-support/duty-status').set(authHeader(staffBToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 1,
      expectedTenureKey: tenureB2,
    })
    expect(relZero.status).toBe(200)
    expect(relZero.body.version).toBe(2)

    // 4) Real Slot 4.5 PG concurrency barrier: assigned Staff B auto-claim (Slot 4.5 SH) vs
    //    `PUT /duty-status { dutyStatus: 'offline', releaseActiveClaims: true }` (Slot 4.5 EX)!
    const { ticketNo: raceAutoTicketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'AutoClaimVsExitRace',
    })
    expect((await api.post(`/api/merchant-support/tickets/${raceAutoTicketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffB.id })).status).toBe(200)

    const dutyLockKeyB = `merchant-cs-duty:${merchant.id}:${staffB.id}`
    const dutyHolder = new Client({ connectionString: process.env.DATABASE_URL })
    await dutyHolder.connect()
    try {
      const holderPid = await getBackendPid(dutyHolder)
      await dutyHolder.query('BEGIN')
      await dutyHolder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [dutyLockKeyB])

      const autoClaimP = api
        .post(`/api/merchant-support/tickets/${raceAutoTicketNo}/messages`)
        .set(authHeader(staffBToken))
        .set('Idempotency-Key', `race-auto-${randomUUID()}`)
        .field('body', '并发自动认领')
        .field('internal', 'false')
        .then((r) => r)
      const batchExitP = api
        .put('/api/merchant-support/duty-status')
        .set(authHeader(staffBToken))
        .send({
          dutyStatus: 'offline',
          releaseActiveClaims: true,
          expectedVersion: 2,
          expectedTenureKey: tenureB2,
        })
        .then((r) => r)

      // Prove BOTH auto-claim (ShareLock) and batch-exit (ExclusiveLock) genuinely block on Slot 4.5!
      const [shWaiters, exWaiters] = await Promise.all([
        waitForAdvisoryWaiters({ holderPid, advisoryKey: dutyLockKeyB, mode: 'ShareLock', expectedCount: 1 }),
        waitForAdvisoryWaiters({ holderPid, advisoryKey: dutyLockKeyB, mode: 'ExclusiveLock', expectedCount: 1 }),
      ])
      expect(shWaiters).toHaveLength(1)
      expect(exWaiters).toHaveLength(1)

      await dutyHolder.query('COMMIT')
      const [autoRes, exitRes] = await Promise.all([autoClaimP, batchExitP])
      expect(autoRes.status).toBe(200)
      expect(exitRes.status).toBe(200)
      expect(exitRes.body.version).toBe(3)

      // Strict linearizable invariant:
      // - If auto-claim serialized BEFORE batch-exit: releasedAfterSalesCount === 1 AND ticket is `waiting_human` (`claimedByUserId === null`).
      // - If batch-exit serialized BEFORE auto-claim: releasedAfterSalesCount === 0 AND ticket is `human_active` (`claimedByUserId === staffB.id`).
      const finalRaceTicket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: raceAutoTicketNo } })
      if (exitRes.body.releasedAfterSalesCount === 1) {
        expect(finalRaceTicket.receptionStatus).toBe('waiting_human')
        expect(finalRaceTicket.claimedByUserId).toBeNull()
      } else {
        expect(exitRes.body.releasedAfterSalesCount).toBe(0)
        expect(finalRaceTicket.receptionStatus).toBe('human_active')
        expect(finalRaceTicket.claimedByUserId).toBe(staffB.id)
      }
    } finally {
      await dutyHolder.query('ROLLBACK').catch(() => {})
      await dutyHolder.end()
    }

    // 5) Dual-channel batch release: activate Staff A (tenure #3), claim BOTH a pre-sales conversation
    //    AND an after-sales ticket, then `offline + releaseActiveClaims: true` releases both in one tx!
    const selfA3BeforeAct = await api.get('/api/merchant-support/self').set(authHeader(staffAToken))
    const tenureA3 = selfA3BeforeAct.body.dutyTenureKey as string
    const verA3 = selfA3BeforeAct.body.dutyStatusVersion as number
    const actA3 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'active',
      expectedVersion: verA3,
      expectedTenureKey: tenureA3,
    })
    expect(actA3.status).toBe(200)
    expect(actA3.body.version).toBe(verA3 + 1)

    const { ticketNo: dualAsNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      subject: 'DualChannelReleaseAS',
    })
    const dualPsCreate = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-dual-rel-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '双通道批量释放售前' })
    expect(dualPsCreate.status).toBe(201)
    const dualPsNo = dualPsCreate.body.conversationNo as string

    expect((await api.post(`/api/merchant-support/tickets/${dualAsNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/pre-sales/${dualPsNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)

    const dualRelRes = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: verA3 + 1,
      expectedTenureKey: tenureA3,
    })
    expect(dualRelRes.status).toBe(200)
    // Staff A already held `newTenureTicketNo` plus `dualAsNo` (2 after-sales) and `dualPsNo` (1 pre-sales)
    expect(dualRelRes.body).toMatchObject({
      dutyStatus: 'offline',
      version: verA3 + 2,
      releasedPreSalesCount: 1,
      releasedAfterSalesCount: 2,
    })
    const dualAsRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: dualAsNo } })
    const dualPsRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: dualPsNo } })
    expect(dualAsRow.receptionStatus).toBe('waiting_human')
    expect(dualAsRow.claimedByUserId).toBeNull()
    expect(dualPsRow.receptionStatus).toBe('waiting_human')
    expect(dualPsRow.claimedByUserId).toBeNull()
  })
})
