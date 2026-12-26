import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import {
  getRealtimeEnvelope,
  getUnreadCount,
  listNotifications,
  markAllAsRead,
  markAsRead,
} from '../modules/notifications/service.js'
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
  it('enforces D1 shared-read toggle, immutable audit, suspended & history.read-only owner policies, and PG Slot 3.5 EX linearizability', async () => {
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-d1-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-d1-staffa@test.local', 'pass123')
    const { user: staffB, password: staffBPw } = await createTestUser('p1-d1-staffb@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-d1-buyer@test.local', 'pass123')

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

    // Owner enables shared-read lazily without paid CS plan & without bumping authEpoch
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

    // Create ticket, Staff A claims it -> Staff B can read in shared_read mode
    const { ticketNo, attachmentId } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
      withAttachment: true,
    })
    await setDutyActive(staffAToken)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffBToken))).status).toBe(200)

    // Bi-directional PG lock barrier (P0-02): hold Slot 3.5 EX on another PG connection,
    // verify Staff B's GET detail / incremental / attachment / /read block until Slot 3.5 EX commits sharedReadEnabled=false,
    // and then immediately observe strict revocation (404)!
    const locker = new Client({ connectionString: process.env.DATABASE_URL })
    await locker.connect()
    try {
      await locker.query('BEGIN')
      await locker.query(`SELECT pg_advisory_xact_lock(hashtext('merchant-staff'), $1)`, [merchant.id])

      const detailPromise = api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffBToken))
      const incrPromise = api.get(`/api/merchant-support/tickets/${ticketNo}?afterMessageId=1`).set(authHeader(staffBToken))
      const attPromise = api.get(`/api/merchant-support/tickets/${ticketNo}/attachments/${attachmentId}`).set(authHeader(staffBToken))
      const readPromise = api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(authHeader(staffBToken)).send({ lastReadMessageId: 1 })

      // Give HTTP requests time to reach Slot 3.5 SH wait queue
      await new Promise((r) => setTimeout(r, 150))
      await locker.query(
        `UPDATE "MerchantCsConfig" SET "staffSharedReadEnabled" = false WHERE "merchantId" = $1`,
        [merchant.id],
      )
      await locker.query('COMMIT')

      const [detailRes, incrRes, attRes, readRes] = await Promise.all([detailPromise, incrPromise, attPromise, readPromise])
      expect(detailRes.status).toBe(404)
      expect(incrRes.status).toBe(404)
      expect(attRes.status).toBe(404)
      expect(readRes.status).toBe(404)
    } finally {
      await locker.query('ROLLBACK').catch(() => {})
      await locker.end()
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

  it('enforces 6-step precedence, 3-party after-sales assignee/claimant decoupling (P0-01), redacted_after_action (P0-03/P1-04), and shared-read bystander write restrictions', async () => {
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

    // Strict mode unclaimed queue: discoverable in list, GET detail -> 403 CONVERSATION_CLAIM_REQUIRED
    const listY = await api.get('/api/merchant-support/tickets?view=waiting_human').set(authHeader(staffYToken))
    expect(listY.status).toBe(200)
    const detailBeforeClaim = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffYToken))
    expect(detailBeforeClaim.status).toBe(403)
    expect(detailBeforeClaim.body.error.code).toBe('CONVERSATION_CLAIM_REQUIRED')

    // Offline staff Y cannot claim -> 409 DUTY_STATUS_NOT_ACTIVE
    const offlineClaim = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    expect(offlineClaim.status).toBe(409)
    expect(offlineClaim.body.error.code).toBe('DUTY_STATUS_NOT_ACTIVE')

    // Release on unclaimed returns 409 (not 403)
    const releaseUnclaimed = await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(authHeader(staffYToken))
    expect(releaseUnclaimed.status).toBe(409)

    // Staff Y goes active and claims -> Staff Z immediately gets 404 (including on mismatched idempotency reply!)
    await setDutyActive(staffYToken)
    const claimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    expect(claimY.status).toBe(200)
    expect(claimY.body.accessState).toBe('full')
    expect(claimY.body.viewerAccess.mode).toBe('handler')

    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffZToken))).status).toBe(404)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffZToken))).status).toBe(404)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/messages`).set(authHeader(staffZToken)).set('Idempotency-Key', `k-${randomUUID()}`).send({ body: 'steal', internal: false })).status).toBe(404)

    // Owner assigns business assignee = Staff X (while Staff Y remains active claimant!)
    const assignX = await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })
    expect(assignX.status).toBe(200)

    // 3-party decoupling:
    // - Y (claimant) CANNOT resolve/close/assign while X is assignee (403 CONVERSATION_ACTION_FORBIDDEN)
    const resolveByY = await api.post(`/api/merchant-support/tickets/${ticketNo}/resolve`).set(authHeader(staffYToken)).send({})
    expect(resolveByY.status).toBe(403)
    expect(resolveByY.body.error.code).toBe('CONVERSATION_ACTION_FORBIDDEN')

    // - X (business assignee, still offline!) CAN read full text & post internal note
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

    // - P0-01: X CANNOT smuggle a non-empty public `note` in /resolve while Y is actively chatting -> 409 ALREADY_CLAIMED
    const resolveNoteByX = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/resolve`)
      .set(authHeader(staffXToken))
      .send({ note: '偷发公开回复' })
    expect(resolveNoteByX.status).toBe(409)
    expect(resolveNoteByX.body.error.code).toBe('ALREADY_CLAIMED')

    // - X CAN resolve WITHOUT public note even while Y is chatting!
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

    // Ordinary staff Z CANNOT claim a resolved ticket -> 404
    await setDutyActive(staffZToken)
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

    // Owner without takeover=true gets 409 ALREADY_CLAIMED; with takeover=true succeeds & writes audit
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

  it('enforces dual tenure anchors on re-hire, legacy revokeStaff, legacy resolved->open reopen, legacy resolved release, and pre-sales trigger isolation (R2-P0-01 ~ R5-P0-02)', async () => {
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
      where: { merchantId: merchant.id, userId: staffA.id, revokedAt: null },
    })

    // Ticket 1: Staff A claims & closes -> lastHandledStaffId = tenure1
    const t1 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T1' })
    expect((await api.post(`/api/merchant-support/tickets/${t1.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${t1.ticketNo}/close`).set(authHeader(staffAToken)).send({ reason: 'done' })).status).toBe(200)
    const t1Row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t1.ticket.id } })
    expect(t1Row.lastHandledByUserId).toBe(staffA.id)
    expect(t1Row.lastHandledStaffId).toBe(staffTenure1.id)
    expect(t1Row.claimEpoch).toBe(2) // zero double-increment: claim(1) + close(2)

    // Pre-sales 1: Staff A claims & closes -> triggers on PreSalesConversation succeed without referencing SupportTicket columns (R5-P0-01)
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

    // R4-P0-01: Legacy mixed-version `resolved -> open` reopen (only updating status='open', claimedByUserId=NULL) clears lastHandled* & increments claimEpoch
    const t2 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T2-reopen' })
    expect((await api.post(`/api/merchant-support/tickets/${t2.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${t2.ticketNo}/resolve`).set(authHeader(staffAToken)).send({})).status).toBe(200)
    const t2Resolved = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t2.ticket.id } })
    expect(t2Resolved.lastHandledByUserId).toBe(staffA.id)
    const epochBeforeLegacyReopen = t2Resolved.claimEpoch
    // Simulate legacy writer reopening without touching lastHandled*
    await prisma.$executeRaw`
      UPDATE "SupportTicket"
      SET "status" = 'open', "resolvedAt" = NULL, "receptionStatus" = 'unclaimed', "claimedByUserId" = NULL
      WHERE id = ${t2.ticket.id}
    `
    const t2AfterReopen = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t2.ticket.id } })
    expect(t2AfterReopen.lastHandledByUserId).toBeNull()
    expect(t2AfterReopen.lastHandledStaffId).toBeNull()
    expect(t2AfterReopen.claimEpoch).toBe(epochBeforeLegacyReopen + 1)
    // Buyer withdraws -> Staff A MUST NOT regain terminal access!
    expect((await api.post(`/api/support/tickets/${t2.ticketNo}/withdraw`).set(authHeader(buyerToken))).status).toBe(200)
    expect((await api.get(`/api/merchant-support/tickets/${t2.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)

    // R5-P0-02: Legacy mixed-version release of `resolved + human_active` clears lastHandled* & increments claimEpoch
    const t3 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T3-res-rel' })
    await prisma.$executeRaw`
      UPDATE "SupportTicket"
      SET "status" = 'resolved', "resolvedAt" = NOW(), "receptionStatus" = 'human_active',
          "claimedByUserId" = ${staffA.id}, "lastHandledByUserId" = ${staffA.id},
          "lastHandledStaffId" = ${staffTenure1.id}, "claimEpoch" = 5
      WHERE id = ${t3.ticket.id}
    `
    // Simulate legacy release/timeout clearing claimedByUserId while status stays 'resolved'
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

    // R2-P0-01 & R3-P0-02: Simulate legacy revokeStaff (leaving assigneeStaffId & lastHandledStaffId pointing to tenure #1!) -> re-hire -> MUST stay 404!
    const t4 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T4-assignee-closed' })
    expect((await api.post(`/api/merchant-support/tickets/${t4.ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffA.id })).status).toBe(200)
    expect((await api.post(`/api/support/tickets/${t4.ticketNo}/withdraw`).set(authHeader(buyerToken))).status).toBe(200)

    // Legacy revokeStaff ONLY marks MerchantStaff revoked (doesn't touch closed rows or duty table!)
    await prisma.merchantStaff.update({ where: { id: staffTenure1.id }, data: { status: 'revoked', revokedAt: new Date() } })

    // Re-hire Staff A -> new MerchantStaff.id (tenure #2)
    await addStaffMember(ownerToken, staffAToken)
    const staffTenure2 = await prisma.merchantStaff.findFirstOrThrow({
      where: { merchantId: merchant.id, userId: staffA.id, revokedAt: null },
    })
    expect(staffTenure2.id).not.toBe(staffTenure1.id)

    // Re-hired Staff A gets 404 on ALL tenure #1 historical conversations (T1, T4, PS1)!
    expect((await api.get(`/api/merchant-support/tickets/${t1.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
    expect((await api.get(`/api/merchant-support/tickets/${t4.ticketNo}`).set(authHeader(staffAToken))).status).toBe(404)
    expect((await api.get(`/api/merchant-support/pre-sales/${ps1No}`).set(authHeader(staffAToken))).status).toBe(404)

    // And P1 removeStaff clears lastHandled* on all statuses directly too
    const t5 = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken, subject: 'T5-p1-revoke' })
    await setDutyActive(staffAToken)
    expect((await api.post(`/api/merchant-support/tickets/${t5.ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${t5.ticketNo}/close`).set(authHeader(staffAToken)).send({ reason: 'done' })).status).toBe(200)
    expect((await api.post(`/api/merchant-support/staff/${staffTenure2.id}/remove`).set(authHeader(ownerToken))).status).toBe(204)
    const t5AfterRevoke = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t5.ticket.id } })
    expect(t5AfterRevoke.lastHandledByUserId).toBeNull()
    expect(t5AfterRevoke.lastHandledStaffId).toBeNull()
  })

  it('filters merchant workbench notifications live by conversation authority while preserving merchant-initiated platform tickets (R2-P1-01)', async () => {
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

    const adminReply = await api
      .post(`/api/admin/support-tickets/${platTicketNo}/messages`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', `adm-rep-${randomUUID()}`)
      .field('body', '平台已核实回复')
      .field('internal', 'false')
    expect(adminReply.status).toBe(200)

    const adminResolve = await api
      .post(`/api/admin/support-tickets/${platTicketNo}/resolve`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', `adm-res-${randomUUID()}`)
      .send({ note: '已解决' })
    expect(adminResolve.status).toBe(200)

    // Owner MUST see BOTH support.replied_requester and support.resolved_requester across list, unread, envelope, and markAsRead!
    const ownerPlatList = await listNotifications(owner.id, { category: 'support' })
    const platEventTypes = ownerPlatList.notifications.map((n) => n.eventType)
    expect(platEventTypes).toContain('support.replied_requester')
    expect(platEventTypes).toContain('support.resolved_requester')
    expect((await getUnreadCount(owner.id)).count).toBeGreaterThanOrEqual(2)
    expect(await getRealtimeEnvelope(ownerPlatList.notifications[0].id, owner.id)).not.toBeNull()

    // 2) Merchant order conversation notification -> visible to Staff B while unclaimed -> VANISHES as soon as Staff A claims in strict mode!
    const { ticketNo } = await createMerchantOrderAndTicket({
      merchantId: merchant.id,
      ownerUserId: owner.id,
      buyerId: buyer.id,
      buyerToken,
    })
    const beforeListB = await listNotifications(staffB.id, { category: 'support' })
    const targetNotifB = beforeListB.notifications.find((n) => n.deeplink.includes(ticketNo))
    expect(targetNotifB).toBeDefined()
    expect((await getUnreadCount(staffB.id)).count).toBe(1)

    await setDutyActive(staffAToken)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)

    expect((await listNotifications(staffB.id, { category: 'support' })).notifications).toHaveLength(0)
    expect((await getUnreadCount(staffB.id)).count).toBe(0)
    expect(await getRealtimeEnvelope(targetNotifB!.id, staffB.id)).toBeNull()
    await expect(markAsRead(targetNotifB!.id, staffB.id)).rejects.toMatchObject({ status: 404 })
    // Archived view also filters out revoked notifications
    await prisma.notification.update({ where: { id: targetNotifB!.id }, data: { status: 'archived' } })
    expect((await listNotifications(staffB.id, { status: 'archived', category: 'support' })).notifications).toHaveLength(0)
    // markAllAsRead does not touch hidden unread notifications
    await prisma.notification.update({ where: { id: targetNotifB!.id }, data: { status: 'unread' } })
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

  it('enforces bystander read-receipt suppression and mandatory dual-epoch publicReceiptEpoch (R2-P1-03, R3-P1-01, R3-P1-02)', async () => {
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

    // Enable shared-read for bystander test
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

    // 1) Assign unclaimed ticket to X -> get X's initial epoch -> reassign X -> Z -> X -> old epoch MUST be rejected!
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })).status).toBe(200)
    const xDetail1 = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(authHeader(staffXToken))
    const oldAssigneeEpoch = xDetail1.body.viewerAccess.publicReceiptEpoch as string
    expect(oldAssigneeEpoch).toContain(`unclaimed:assignee:${staffX.id}:`)

    // Missing epoch (legacy client) MUST NOT advance public receipt (R3-P1-01)
    const missingEpochRes = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffXToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id })
    expect(missingEpochRes.status).toBe(200)
    expect(missingEpochRes.body.publicReceiptMessageId).toBeNull()

    // Reassign X -> Z -> X increments assignmentEpoch (R3-P1-02)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffZ.id })).status).toBe(200)
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffX.id })).status).toBe(200)

    const staleReassignRes = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffXToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: oldAssigneeEpoch })
    expect(staleReassignRes.status).toBe(200)
    expect(staleReassignRes.body.publicReceiptMessageId).toBeNull()

    // 2) Staff Y claims -> Y gets claimEpoch; bystander Z & supervising owner CANNOT emit public receipt;
    //    unrelated reassign X -> Z does NOT invalidate Y's active claimEpoch!
    const claimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    const yEpoch1 = claimY.body.viewerAccess.publicReceiptEpoch as string
    expect(yEpoch1).toBe(`claim:${staffY.id}:1`)

    const bystanderRead = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffZToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })
    expect(bystanderRead.status).toBe(200)
    expect(bystanderRead.body.publicReceiptMessageId).toBeNull()

    const ownerSupervisionRead = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(ownerToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })
    expect(ownerSupervisionRead.status).toBe(200)
    expect(ownerSupervisionRead.body.publicReceiptMessageId).toBeNull()

    // Unrelated reassign X -> Z keeps Y's claimEpoch intact
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/assign`).set(authHeader(ownerToken)).send({ assigneeUserId: staffZ.id })).status).toBe(200)

    // Y releases & re-claims -> old yEpoch1 MUST fail (R2-P1-03), new yEpoch2 succeeds!
    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/release`).set(authHeader(staffYToken))).status).toBe(200)
    const reclaimY = await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffYToken))
    const yEpoch2 = reclaimY.body.viewerAccess.publicReceiptEpoch as string
    expect(yEpoch2).not.toBe(yEpoch1)

    const staleClaimRead = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch1 })
    expect(staleClaimRead.status).toBe(200)
    expect(staleClaimRead.body.publicReceiptMessageId).toBeNull()

    const validClaimRead = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(authHeader(staffYToken))
      .send({ lastReadMessageId: buyerMsg.id, publicReceiptMessageId: buyerMsg.id, publicReceiptEpoch: yEpoch2 })
    expect(validClaimRead.status).toBe(200)
    expect(validClaimRead.body.publicReceiptMessageId).toBe(buyerMsg.id)
  })

  it('enforces duty status dual CAS (expectedTenureKey + expectedVersion) across absent-row, same-status retry, consecutive legacy re-hire & batch release (R2-P1-04, R4-P1-01, R5-P1-01)', async () => {
    const { user: admin } = await createTestUser('p1-cas-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant, password: ownerPw } = await createTestMerchant('p1-cas-owner@test.local', 'pass123', { status: 'active' })
    const { user: staffA, password: staffAPw } = await createTestUser('p1-cas-a@test.local', 'pass123')
    const { user: buyer, password: buyerPw } = await createTestUser('p1-cas-buyer@test.local', 'pass123')
    await enablePreSalesForShop({ merchantId: merchant.id, ownerUserId: owner.id, adminUserId: admin.id })

    const ownerToken = await loginToken(owner.email, ownerPw)
    const staffAToken = await loginToken(staffA.email, staffAPw)
    const buyerToken = await loginToken(buyer.email, buyerPw)
    await addStaffMember(ownerToken, staffAToken)

    // 1) Absent-row offline release consumes version 0 -> 1; delayed retry with v0 returns 409 STATE_CONFLICT
    const self0 = await api.get('/api/merchant-support/self').set(authHeader(staffAToken))
    const tenureKey1 = self0.body.dutyTenureKey as string
    expect(self0.body.dutyStatusVersion).toBe(0)

    const rel0 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: tenureKey1,
    })
    expect(rel0.status).toBe(200)
    expect(rel0.body.version).toBe(1)

    const staleRetry0 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 0,
      expectedTenureKey: tenureKey1,
    })
    expect(staleRetry0.status).toBe(409)
    expect(staleRetry0.body.error.code).toBe('STATE_CONFLICT')

    // 2) Same-status offline -> offline release (0 claims) still consumes version 1 -> 2
    const rel1 = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 1,
      expectedTenureKey: tenureKey1,
    })
    expect(rel1.status).toBe(200)
    expect(rel1.body.version).toBe(2)

    // 3) Activate, claim both a pre-sales & after-sales chat, then offline + releaseActiveClaims=true releases both cleanly
    const actRes = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'active',
      expectedVersion: 2,
      expectedTenureKey: tenureKey1,
    })
    expect(actRes.status).toBe(200)
    expect(actRes.body.version).toBe(3)

    const { ticketNo } = await createMerchantOrderAndTicket({ merchantId: merchant.id, ownerUserId: owner.id, buyerId: buyer.id, buyerToken })
    const psRes = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `ps-cas-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '批量释放售前' })
    const psNo = psRes.body.conversationNo as string

    expect((await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)
    expect((await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(authHeader(staffAToken))).status).toBe(200)

    const batchRel = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 3,
      expectedTenureKey: tenureKey1,
    })
    expect(batchRel.status).toBe(200)
    expect(batchRel.body).toMatchObject({
      dutyStatus: 'offline',
      version: 4,
      releasedPreSalesCount: 1,
      releasedAfterSalesCount: 1,
    })

    // 4) R5-P1-01: Consecutive legacy re-hires (#1 -> #2 -> #3): stale expectedTenureKey ALWAYS returns 409 STATE_CONFLICT!
    const staffRow1 = await prisma.merchantStaff.findFirstOrThrow({ where: { merchantId: merchant.id, userId: staffA.id, status: 'active' } })
    await prisma.merchantStaff.update({ where: { id: staffRow1.id }, data: { status: 'revoked', revokedAt: new Date() } })
    // Simulate legacy re-hire directly inserting MerchantStaff #2 without touching duty row
    const staffRow2 = await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staffA.id, invitedByUserId: owner.id } })
    await prisma.merchantStaff.update({ where: { id: staffRow2.id }, data: { status: 'revoked', revokedAt: new Date() } })
    const staffRow3 = await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staffA.id, invitedByUserId: owner.id } })

    const selfRehired = await api.get('/api/merchant-support/self').set(authHeader(staffAToken))
    expect(selfRehired.body.dutyStatus).toBe('offline') // never inherits prior tenure active!
    expect(selfRehired.body.dutyTenureKey).toBe(`m:${merchant.id}:staff:${staffRow3.id}`)

    // Even passing the exact current version (4) with old tenureKey1 MUST be rejected 409!
    const crossTenureRel = await api.put('/api/merchant-support/duty-status').set(authHeader(staffAToken)).send({
      dutyStatus: 'offline',
      releaseActiveClaims: true,
      expectedVersion: 4,
      expectedTenureKey: tenureKey1,
    })
    expect(crossTenureRel.status).toBe(409)
    expect(crossTenureRel.body.error.code).toBe('STATE_CONFLICT')
  })
})
