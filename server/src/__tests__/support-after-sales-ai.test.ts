import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { appendOrderEventToConversations } from '../modules/orderConversations/events.js'
import { publishAfterSalesAiMessageInTx } from '../modules/support/aiPublish.js'
import { releaseExpiredReceptionClaims } from '../modules/support/claimTimeoutCron.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

let seq = 0
const key = () => `cs-as-test-${++seq}`

const origAiCredEncKey = config.ai.credentialsEncKey
beforeEach(() => __setDeliveryStorageForTesting(new DeliveryMemoryStorage()))
afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.ai.credentialsEncKey = origAiCredEncKey
})

async function session(email: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(email, 'pass123', role)
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  return { user, h: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

async function addStaff(owner: { h: Record<string, string> }, email: string) {
  const staff = await session(email)
  const invite = await api.post('/api/merchant-support/staff/invites').set(owner.h).expect(201)
  await api.post('/api/merchant-support/join').set(staff.h).send({ token: invite.body.token }).expect(200)
  return staff
}

async function setRolloutMode(key: 'csPreSalesMode' | 'csTrialMode' | 'csPaidPurchaseMode', value: 0 | 1 | 2) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

async function enableCsAiForMerchant(merchantId: number, ownerUserId: number, adminUserId: number) {
  config.ai.credentialsEncKey = 'ab'.repeat(32)
  const ciphertext = encryptAiApiKey('sk-test-aftersales-cs-key-0001')
  await prisma.aiRuntimeConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      model: 'gpt-4o-mini',
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: '0001',
      version: 1,
    },
    update: {
      enabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      model: 'gpt-4o-mini',
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: '0001',
    },
  })
  const now = new Date()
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
  const kv = await prisma.merchantCsKnowledgeVersion.create({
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
    create: {
      merchantId,
      preSalesEnabled: true,
      preSalesAiEnabled: true,
      afterSalesAiEnabled: true,
      aiPaused: false,
      activeKnowledgeVersionId: kv.id,
      authEpoch: 1,
    },
    update: {
      preSalesEnabled: true,
      preSalesAiEnabled: true,
      afterSalesAiEnabled: true,
      aiPaused: false,
      activeKnowledgeVersionId: kv.id,
    },
  })

  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `PLAN_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: '售后测试套餐',
      planType: 'paid',
      durationDays: 30,
      includedReplies: 100,
      pricePoints: 100,
      createdByUserId: adminUserId,
      updatedByUserId: adminUserId,
    },
  })
  const chargePointLog = await prisma.pointLog.create({
    data: {
      userId: ownerUserId,
      type: 'out',
      amount: 100,
      balanceAfter: 4900,
      reason: '测试购买客服服务',
    },
  })
  const purchaseOrder = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261219-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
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
      chargePointLogId: chargePointLog.id,
      chargedPoints: 100,
    },
  })
  const startsAt = new Date(now.getTime() - 60_000)
  const endsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const group = await prisma.customerServicePeriodGroup.create({
    data: {
      merchantId,
      status: 'active',
    },
  })
  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId,
      periodGroupId: group.id,
      purchaseOrderId: purchaseOrder.id,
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
  return { kv, group, entitlement }
}

async function createOrder(userId: number, merchantId: number, productId: number, suffix: string) {
  return prisma.order.create({
    data: {
      userId,
      merchantId,
      productId,
      price: 100,
      status: 'delivered',
      orderNo: `MN20261219-AS${suffix}`,
    },
  })
}

describe('support after-sales AI extensions (M1 Task 3.3)', () => {
  it('enforces A3 senderType consistency, dual-path aiDisclosureVersion, resolve/dispute supersede, and resolved reopen without AI', async () => {
    const admin = await session('as-admin1@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('as-owner1@test.local', 'pass123', {
      status: 'active',
      name: '星河小店',
    })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const buyer = await session('as-buyer1@test.local')
    const product = await createTestProduct('售后商品A', 100, 10, undefined, merchant.id)

    // Unsubscribed shop: after-sales works normally without any AI or billing blocker.
    const unsubOrder = await createOrder(buyer.user.id, merchant.id, product.id, '0001')
    const unsubConv = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(unsubOrder.id))
      .field('category', 'delivery')
      .field('body', '未开通付费客服也能正常建单')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    expect(unsubConv.body.receptionStatus).toBe('unclaimed')
    expect(await prisma.customerServiceAiTask.count()).toBe(0)

    // Now enable paid CS AI for this shop.
    await enableCsAiForMerchant(merchant.id, owner.user.id, admin.user.id)

    // 1) Legacy client omits aiDisclosureVersion -> succeeds human flow, zero AI task.
    const orderLegacy = await createOrder(buyer.user.id, merchant.id, product.id, '0002')
    const legacyRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(orderLegacy.id))
      .field('category', 'usage')
      .field('body', '旧版客户端未带告知版本')
      .expect(201)
    const legacyTicketNo = legacyRes.body.ticketNo as string
    expect(legacyRes.body.messages[0].senderType).toBe('human')
    expect(legacyRes.body.messages[0].aiDisclosureVersion).toBeNull()
    expect(await prisma.customerServiceAiTask.count()).toBe(0)

    // 2) Stale aiDisclosureVersion on reply -> 409 LEGAL_AGREEMENT_STALE.
    const staleReply = await api
      .post(`/api/support/tickets/${legacyTicketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '旧版本告知')
      .field('aiDisclosureVersion', '1.0')
      .expect(409)
    expect(staleReply.body.error.code).toBe('LEGAL_AGREEMENT_STALE')

    // 3) Valid aiDisclosureVersion on reply -> stores version and enqueues AI task with orderStateDigest.
    const replyOk = await api
      .post(`/api/support/tickets/${legacyTicketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '现在带上最新隐私政策版本 1.2')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    expect(replyOk.body.messages[1].aiDisclosureVersion).toBe('1.2')
    const legacyTicketRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: legacyTicketNo } })
    const tasksAfterReply = await prisma.customerServiceAiTask.findMany({
      where: { channel: 'after_sales', conversationId: legacyTicketRow.id },
    })
    expect(tasksAfterReply).toHaveLength(1)
    expect(tasksAfterReply[0].status).toBe('pending')
    expect(tasksAfterReply[0].orderStateDigest).toMatch(/^[a-f0-9]{64}$/)

    // 4) Direct resolveAsMember WITHOUT note supersedes in-flight AI task immediately (#2) & writes senderType='system'.
    await api
      .post(`/api/merchant-support/tickets/${legacyTicketNo}/resolve`)
      .set(owner.h)
      .send({})
      .expect(200)
    const resolvedTask = await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: tasksAfterReply[0].id } })
    expect(resolvedTask.status).toBe('superseded')
    expect(resolvedTask.lastOutcomeCode).toBe('superseded_by_resolve')
    const resolvedEvent = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: legacyTicketRow.id, eventCode: 'resolved' },
    })
    expect(resolvedEvent.senderType).toBe('system')

    // 5) Buyer replies to resolved ticket WITH aiDisclosureVersion='1.2' -> reopens to waiting_human, NO AI task (A3).
    const reopenRes = await api
      .post(`/api/support/tickets/${legacyTicketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '其实还有问题，追问一下')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    expect(reopenRes.body.status).toBe('open')
    expect(reopenRes.body.resolvedAt).toBeNull()
    expect(reopenRes.body.receptionStatus).toBe('waiting_human')
    const reopenedEvent = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: legacyTicketRow.id, eventCode: 'reopened' },
    })
    expect(reopenedEvent.senderType).toBe('system')
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: legacyTicketRow.id, status: 'pending' },
      }),
    ).toBe(0)

    // 6) Create conversation WITH aiDisclosureVersion='1.2' -> enqueues immediately; dispute_escalated event writes senderType='system' and supersedes task.
    const orderDispute = await createOrder(buyer.user.id, merchant.id, product.id, '0003')
    const dispRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(orderDispute.id))
      .field('category', 'after_sales')
      .field('body', '申请售后帮助')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    const dispTicket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: dispRes.body.ticketNo } })
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: dispTicket.id, status: 'pending' },
      }),
    ).toBe(1)

    await prisma.$transaction(async (tx) => {
      await appendOrderEventToConversations(tx, orderDispute.id, 'dispute_escalated')
    })
    const dispEvent = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: dispTicket.id, eventCode: 'order_dispute_escalated' },
    })
    expect(dispEvent.senderType).toBe('system')
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: dispTicket.id, status: 'pending' },
      }),
    ).toBe(0)
    const dispSuperseded = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'after_sales', conversationId: dispTicket.id },
    })
    expect(dispSuperseded.status).toBe('superseded')
    expect(dispSuperseded.lastOutcomeCode).toBe('superseded_by_order_escalation')

    // 7) DB CHECK rejects invalid senderType combinations (kind='event' with ai or non-system author; ai with authorUserId).
    await expect(
      prisma.supportTicketMessage.create({
        data: {
          ticketId: dispTicket.id,
          authorRole: 'system',
          senderType: 'ai',
          kind: 'event',
          visibility: 'public',
          body: 'bad ai event',
          eventCode: 'bad_test',
        },
      }),
    ).rejects.toThrow()

    await expect(
      prisma.supportTicketMessage.create({
        data: {
          ticketId: dispTicket.id,
          authorUserId: owner.user.id,
          authorRole: 'merchant',
          senderType: 'ai',
          kind: 'message',
          visibility: 'public',
          body: 'bad ai with author',
        },
      }),
    ).rejects.toThrow()
  })

  it('decouples assign from reception, preserves 2-stage 24h SLA under AI replies, clears claimExpiresAt on human reply, and releases claims on timeout & staff revoke', async () => {
    const admin = await session('as-admin2@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('as-owner2@test.local', 'pass123', {
      status: 'active',
      name: '晨曦铺子',
    })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const staff = await addStaff(owner, 'as-staff2@test.local')
    const buyer = await session('as-buyer2@test.local')
    const product = await createTestProduct('售后商品B', 100, 10, undefined, merchant.id)
    const { kv } = await enableCsAiForMerchant(merchant.id, owner.user.id, admin.user.id)
    await setRolloutMode('csPreSalesMode', 2)

    // Conversation 1: AI reply SLA non-pollution & assign != claim (#2, #4).
    const order1 = await createOrder(buyer.user.id, merchant.id, product.id, '0011')
    const conv1 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order1.id))
      .field('category', 'delivery')
      .field('body', '发货多久生效？')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    const ticketNo1 = conv1.body.ticketNo as string
    const ticket1 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo1 } })
    const task1 = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'after_sales', conversationId: ticket1.id },
    })

    // Assign to staff -> receptionStatus stays 'unclaimed'!
    const assigned = await api
      .post(`/api/merchant-support/tickets/${ticketNo1}/assign`)
      .set(owner.h)
      .send({ assigneeUserId: staff.user.id })
      .expect(200)
    expect(assigned.body.assignee.id).toBe(staff.user.id)
    expect(assigned.body.receptionStatus).toBe('unclaimed')

    // Narrow AI publish: writes senderType='ai', NEVER pollutes status/firstRespondedAt/firstResponseDueAt/platformRespondedAt.
    const originalDueAt = ticket1.firstResponseDueAt
    await prisma.$transaction(async (tx) => {
      await publishAfterSalesAiMessageInTx(tx, {
        ticket: ticket1,
        body: '您好，该商品为自动发货，一般 1 分钟内生效。',
        aiTaskId: task1.id,
        knowledgeVersionId: kv.id,
        citedKnowledgeItemIds: ['faq-1'],
        aiGenerationId: null,
        action: 'reply',
        dbNow: new Date(),
      })
    })
    const afterAi = await api.get(`/api/support/tickets/${ticketNo1}`).set(buyer.h).expect(200)
    expect(afterAi.body.status).toBe('open')
    expect(afterAi.body.firstRespondedAt).toBeNull()
    expect(new Date(afterAi.body.firstResponseDueAt).getTime()).toBe(originalDueAt.getTime())
    expect(afterAi.body.receptionStatus).toBe('ai_replied')
    const aiMsg = afterAi.body.messages.find((m: { senderType: string }) => m.senderType === 'ai')
    expect(aiMsg).toBeTruthy()
    expect(aiMsg.authorDisplayName).toBe('晨曦铺子 · AI 客服')
    expect(aiMsg.knowledgeVersionId).toBe(kv.id)

    // Before 24h: buyer still cannot escalate (AI did NOT count as merchant first reply).
    await api.post(`/api/support/tickets/${ticketNo1}/escalate`).set(buyer.h).expect(409)

    // Stage 1 overdue (25h after create): merchant shows overdue=true, buyer escalates, admin NOT yet overdue.
    await prisma.supportTicket.update({
      where: { id: ticket1.id },
      data: { firstResponseDueAt: new Date(Date.now() - 60 * 60 * 1000) },
    })
    const mList = await api.get('/api/merchant-support/tickets').set(owner.h).expect(200)
    expect(mList.body.items.find((x: { ticketNo: string }) => x.ticketNo === ticketNo1).overdue).toBe(true)

    await api.post(`/api/support/tickets/${ticketNo1}/escalate`).set(buyer.h).expect(200)
    const adminListEarly = await api.get('/api/admin/support-tickets?channel=escalated').set(admin.h).expect(200)
    expect(adminListEarly.body.items.find((x: { ticketNo: string }) => x.ticketNo === ticketNo1).overdue).toBe(false)

    // Stage 2 overdue (25h after escalation without platform reply): admin now shows overdue=true.
    await prisma.supportTicket.update({
      where: { id: ticket1.id },
      data: { escalatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    const adminListLate = await api.get('/api/admin/support-tickets?channel=escalated').set(admin.h).expect(200)
    expect(adminListLate.body.items.find((x: { ticketNo: string }) => x.ticketNo === ticketNo1).overdue).toBe(true)

    // Conversation 2: claim -> human reply clears claimExpiresAt -> no false timeout -> buyer reply starts idle timer -> cron releases to waiting_human (no AI).
    const order2 = await createOrder(buyer.user.id, merchant.id, product.id, '0012')
    const conv2 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order2.id))
      .field('category', 'usage')
      .field('body', '需要人工协助')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    const ticketNo2 = conv2.body.ticketNo as string
    const ticket2 = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo2 } })

    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    const claimed = await api.post(`/api/merchant-support/tickets/${ticketNo2}/claim`).set(staff.h).expect(200)
    expect(claimed.body.receptionStatus).toBe('human_active')
    expect(claimed.body.claimedBy.id).toBe(staff.user.id)
    expect(claimed.body.claimExpiresAt).not.toBeNull()
    // Claim immediately superseded active AI task.
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket2.id, status: 'pending' },
      }),
    ).toBe(0)

    // Staff sends public human reply -> sets firstRespondedAt, clears claimExpiresAt=null!
    const staffReplied = await api
      .post(`/api/merchant-support/tickets/${ticketNo2}/messages`)
      .set(staff.h)
      .set('Idempotency-Key', key())
      .field('body', '您好，请提供一下报错截图')
      .expect(200)
    expect(staffReplied.body.status).toBe('waiting_requester')
    expect(staffReplied.body.firstRespondedAt).not.toBeNull()
    expect(staffReplied.body.receptionStatus).toBe('human_active')
    expect(staffReplied.body.claimExpiresAt).toBeNull()

    // Cron even 2 hours later MUST NOT release while claimExpiresAt is null (waiting for buyer!).
    const noRelease = await releaseExpiredReceptionClaims(new Date(Date.now() + 2 * 60 * 60 * 1000))
    expect(noRelease.afterSalesReleased).toBe(0)

    // Buyer follows up -> initializes claimExpiresAt!
    await api
      .post(`/api/support/tickets/${ticketNo2}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '已经发您看下')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    const ticket2AfterFollow = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket2.id } })
    expect(ticket2AfterFollow.claimExpiresAt).not.toBeNull()

    // Now run claim-timeout cron past claimExpiresAt -> releases back to waiting_human without AI.
    const released = await releaseExpiredReceptionClaims(new Date(ticket2AfterFollow.claimExpiresAt!.getTime() + 1000))
    expect(released.afterSalesReleased).toBe(1)
    const ticket2Released = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket2.id } })
    expect(ticket2Released.receptionStatus).toBe('waiting_human')
    expect(ticket2Released.claimedByUserId).toBeNull()
    expect(ticket2Released.claimExpiresAt).toBeNull()
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket2.id, status: 'pending' },
      }),
    ).toBe(0)

    // Conversation 3 + PreSales Conversation: staff claims BOTH, then owner removes staff -> BOTH released to waiting_human.
    const order3 = await createOrder(buyer.user.id, merchant.id, product.id, '0013')
    const conv3 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order3.id))
      .field('category', 'delivery')
      .field('body', '离职释放测试')
      .expect(201)
    const ticketNo3 = conv3.body.ticketNo as string
    await api.post(`/api/merchant-support/tickets/${ticketNo3}/claim`).set(staff.h).expect(200)

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前离职释放测试', aiDisclosureVersion: '1.2' })
      .expect(201)
    const psNo = psRes.body.conversationNo as string
    await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staff.h).expect(200)

    const staffRow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staff.user.id, status: 'active' } })
    await api.post(`/api/merchant-support/staff/${staffRow.id}/remove`).set(owner.h).expect(204)

    const ticket3AfterRevoke = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNo3 } })
    expect(ticket3AfterRevoke.receptionStatus).toBe('waiting_human')
    expect(ticket3AfterRevoke.claimedByUserId).toBeNull()

    const psAfterRevoke = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })
    expect(psAfterRevoke.receptionStatus).toBe('waiting_human')
    expect(psAfterRevoke.claimedByUserId).toBeNull()
  })

  it('implements E1-E3 buyer handoff, afterMessageId incremental fetch, monotonic clamped read cursors, support.read admin read, and unread summaries', async () => {
    const superAdmin = await session('as-admin3@test.local', 'admin')
    // Create a support.read-only limited admin (explicitly NOT support.handle)
    const readOnlyAdmin = await session('as-readonly-admin@test.local', 'admin')
    await prisma.adminAuthorization.upsert({
      where: { userId: readOnlyAdmin.user.id },
      create: { userId: readOnlyAdmin.user.id, tier: 'operator' },
      update: { tier: 'operator' },
    })
    await prisma.adminPermissionGrant.create({
      data: {
        userId: readOnlyAdmin.user.id,
        permissionCode: 'support.read',
        grantedBy: superAdmin.user.id,
        reason: 'test support.read-only admin',
      },
    })

    const { user: ownerUser, merchant } = await createTestMerchant('as-owner3@test.local', 'pass123', {
      status: 'active',
      name: '微风铺子',
    })
    const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
    const staff = await addStaff(owner, 'as-staff3@test.local')
    const buyer = await session('as-buyer3@test.local')
    const stranger = await session('as-stranger3@test.local')
    const otherShop = await createTestMerchant('as-other3@test.local', 'pass123', { status: 'active', name: '别家' })
    const otherOwnerH = authHeader((await loginAs(otherShop.user.email, 'pass123')).accessToken)

    const product = await createTestProduct('售后商品C', 100, 10, undefined, merchant.id)
    await enableCsAiForMerchant(merchant.id, owner.user.id, superAdmin.user.id)
    await setRolloutMode('csPreSalesMode', 2)

    // 1) Buyer creates after-sales conversation with AI task enqueued, then clicks one-click handoff (E3).
    const order = await createOrder(buyer.user.id, merchant.id, product.id, '0021')
    const convRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(order.id))
      .field('category', 'after_sales')
      .field('body', '请问如何使用')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    const ticketNo = convRes.body.ticketNo as string
    const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
    const initialDueAt = ticket.firstResponseDueAt.getTime()

    const handoff1 = await api.post(`/api/support/tickets/${ticketNo}/handoff`).set(buyer.h).expect(200)
    expect(handoff1.body.handoffApplied).toBe(true)
    expect(handoff1.body.receptionStatus).toBe('waiting_human')
    expect(handoff1.body.status).toBe('open')
    expect(handoff1.body.firstRespondedAt).toBeNull()
    expect(new Date(handoff1.body.firstResponseDueAt).getTime()).toBe(initialDueAt)
    expect(handoff1.body.escalatedAt).toBeNull()
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket.id, status: 'pending' },
      }),
    ).toBe(0)

    // Repeat handoff is idempotent (no duplicate event).
    const handoff2 = await api.post(`/api/support/tickets/${ticketNo}/handoff`).set(buyer.h).expect(200)
    expect(handoff2.body.handoffApplied).toBe(false)
    expect(
      await prisma.supportTicketMessage.count({
        where: { ticketId: ticket.id, eventCode: 'buyer_requested_human' },
      }),
    ).toBe(1)

    // Follow-up message after handoff NEVER re-triggers AI.
    await api
      .post(`/api/support/tickets/${ticketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('body', '转人工后继续追问')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket.id, status: 'pending' },
      }),
    ).toBe(0)

    // Waiting-human view on merchant list includes this ticket.
    const waitingList = await api.get('/api/merchant-support/tickets?view=waiting_human').set(owner.h).expect(200)
    expect(waitingList.body.items.some((t: { ticketNo: string }) => t.ticketNo === ticketNo)).toBe(true)

    // Owner claims -> buyer clicking handoff MUST NOT kick active human.
    await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(owner.h).expect(200)
    const handoffWhileActive = await api.post(`/api/support/tickets/${ticketNo}/handoff`).set(buyer.h).expect(200)
    expect(handoffWhileActive.body.handoffApplied).toBe(false)
    expect(handoffWhileActive.body.receptionStatus).toBe('human_active')

    // 2) Owner replies publicly, writes a merchant_internal note; then escalate + superAdmin replies publicly + writes platform internal note.
    const merchantReplyRes = await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(owner.h)
      .set('Idempotency-Key', key())
      .field('body', '人工客服已收到，马上为您处理')
      .expect(200)
    const merchantPublicMsg = merchantReplyRes.body.messages.find(
      (m: { body: string }) => m.body === '人工客服已收到，马上为您处理',
    )
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(owner.h)
      .set('Idempotency-Key', key())
      .field('body', '仅店内可见备注')
      .field('internal', 'true')
      .expect(200)

    await api.post(`/api/support/tickets/${ticketNo}/escalate`).set(buyer.h).expect(200)
    await api
      .post(`/api/admin/support-tickets/${ticketNo}/messages`)
      .set(superAdmin.h)
      .set('Idempotency-Key', key())
      .field('body', '平台客服已介入处理')
      .expect(200)
    await api
      .post(`/api/admin/support-tickets/${ticketNo}/messages`)
      .set(superAdmin.h)
      .set('Idempotency-Key', key())
      .field('body', '仅平台内部可见备注')
      .field('internal', 'true')
      .expect(200)

    // 3) Verify afterMessageId incremental fetch on buyer, merchant, and admin.
    const buyerIncr = await api
      .get(`/api/support/tickets/${ticketNo}?afterMessageId=${merchantPublicMsg.id}`)
      .set(buyer.h)
      .expect(200)
    expect(buyerIncr.body.messages.some((m: { body: string }) => m.body === '平台客服已介入处理')).toBe(true)
    expect(buyerIncr.body.messages.some((m: { body: string }) => m.body === '仅店内可见备注')).toBe(false)
    expect(buyerIncr.body.messages.some((m: { body: string }) => m.body === '仅平台内部可见备注')).toBe(false)

    // Enable shop shared-read mode so non-claimant colleague `staff` can read full text,
    // incremental `afterMessageId`, and maintain an independent personal unread counter.
    await api
      .put('/api/merchant-support/settings/shared-read')
      .set(owner.h)
      .send({ enabled: true, reasonCode: 'owner_enable_collaboration' })
      .expect(200)

    const merchantIncr = await api
      .get(`/api/merchant-support/tickets/${ticketNo}?afterMessageId=${merchantPublicMsg.id}`)
      .set(staff.h)
      .expect(200)
    expect(merchantIncr.body.messages.some((m: { body: string }) => m.body === '仅店内可见备注')).toBe(true)
    expect(merchantIncr.body.messages.some((m: { body: string }) => m.body === '平台客服已介入处理')).toBe(true)
    expect(merchantIncr.body.messages.some((m: { body: string }) => m.body === '仅平台内部可见备注')).toBe(false)

    const adminIncr = await api
      .get(`/api/admin/support-tickets/${ticketNo}?afterMessageId=${merchantPublicMsg.id}`)
      .set(readOnlyAdmin.h)
      .expect(200)
    expect(adminIncr.body.messages.some((m: { body: string }) => m.body === '仅平台内部可见备注')).toBe(true)

    // 4) E2 Unread assertions:
    // Buyer unread = 2 (merchant public reply + admin public reply; excludes system events, own messages, merchant_internal & internal notes).
    const buyerDetail = await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)
    expect(buyerDetail.body.unreadCount).toBe(2)

    // Owner unread = 3 (2 buyer messages + 1 admin public reply; excludes own merchant_internal note and platform internal note!).
    const ownerDetail = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(owner.h).expect(200)
    expect(ownerDetail.body.unreadCount).toBe(3)

    // Staff unread = 4 (2 buyer messages + 1 admin public reply + 1 colleague merchant_internal note!).
    const staffDetail = await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(staff.h).expect(200)
    expect(staffDetail.body.unreadCount).toBe(4)

    // 5) Monotonic & clamped /read + colleague isolation + cross-user/cross-shop 404.
    const latestPublic = await prisma.supportTicketMessage.findFirstOrThrow({
      where: { ticketId: ticket.id, visibility: 'public' },
      orderBy: { id: 'desc' },
    })
    const buyerReadClamp = await api
      .post(`/api/support/tickets/${ticketNo}/read`)
      .set(buyer.h)
      .send({ lastReadMessageId: 999999999 })
      .expect(200)
    expect(buyerReadClamp.body.lastReadMessageId).toBe(latestPublic.id)

    // Out-of-order smaller cursor does NOT regress.
    const buyerReadRegress = await api
      .post(`/api/support/tickets/${ticketNo}/read`)
      .set(buyer.h)
      .send({ lastReadMessageId: 1 })
      .expect(200)
    expect(buyerReadRegress.body.lastReadMessageId).toBe(latestPublic.id)

    // Owner marks merchant ticket read -> owner unread becomes 0 while staff unread stays 4!
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/read`)
      .set(owner.h)
      .send({ lastReadMessageId: 999999999 })
      .expect(200)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(owner.h).expect(200)).body.unreadCount).toBe(0)
    expect((await api.get(`/api/merchant-support/tickets/${ticketNo}`).set(staff.h).expect(200)).body.unreadCount).toBe(4)

    // Cross-user / cross-shop /read returns 404.
    await api.post(`/api/support/tickets/${ticketNo}/read`).set(stranger.h).send({ lastReadMessageId: 1 }).expect(404)
    await api.post(`/api/merchant-support/tickets/${ticketNo}/read`).set(otherOwnerH).send({ lastReadMessageId: 1 }).expect(404)

    // support.read-only admin CAN mark admin ticket read (200), CANNOT post admin reply (403).
    const readOnlyAdminRead = await api
      .post(`/api/admin/support-tickets/${ticketNo}/read`)
      .set(readOnlyAdmin.h)
      .send({ lastReadMessageId: 999999999 })
      .expect(200)
    expect(readOnlyAdminRead.body.lastReadMessageId).toBeGreaterThan(0)
    expect(
      (await api.get(`/api/admin/support-tickets/${ticketNo}`).set(readOnlyAdmin.h).expect(200)).body.unreadCount,
    ).toBe(0)
    await api
      .post(`/api/admin/support-tickets/${ticketNo}/messages`)
      .set(readOnlyAdmin.h)
      .set('Idempotency-Key', key())
      .field('body', '无 handle 权限不能回复')
      .expect(403)

    // 6) Merchant-requester platform ticket self-messages MUST NOT count in site-wide unread; admin reply DOES count!
    const merchantPlatformTicket = await api
      .post('/api/support/tickets')
      .set(owner.h)
      .set('Idempotency-Key', key())
      .field('requesterRole', 'merchant')
      .field('category', 'settlement')
      .field('subject', '结算周期咨询')
      .field('body', '请问本月结算何时到账')
      .expect(201)
    const ptNo = merchantPlatformTicket.body.ticketNo as string
    const ownerSummaryBeforeAdmin = await api.get('/api/support/unread-summary').set(owner.h).expect(200)
    expect(ownerSummaryBeforeAdmin.body).toEqual({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })

    await api
      .post(`/api/admin/support-tickets/${ptNo}/messages`)
      .set(superAdmin.h)
      .set('Idempotency-Key', key())
      .field('body', '已安排于次日结算')
      .expect(200)
    const ownerSummaryAfterAdmin = await api.get('/api/support/unread-summary').set(owner.h).expect(200)
    expect(ownerSummaryAfterAdmin.body.platformTicketUnread).toBe(1)
    expect(ownerSummaryAfterAdmin.body.totalUnread).toBe(1)

    // 7) Pre-sales message + merchant unread summary aggregates preSalesUnread + afterSalesUnread cleanly.
    const psConv = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'shop', merchantId: merchant.id, body: '售前未读汇总测试', aiDisclosureVersion: '1.2' })
      .expect(201)
    await api
      .post(`/api/merchant-support/pre-sales/${psConv.body.conversationNo}/messages`)
      .set(owner.h)
      .set('Idempotency-Key', key())
      .send({ body: '您好，欢迎咨询' })
      .expect(200)

    const buyerSummary = await api.get('/api/support/unread-summary').set(buyer.h).expect(200)
    expect(buyerSummary.body).toEqual({
      preSalesUnread: 1,
      afterSalesUnread: 0, // buyer marked after-sales read above
      platformTicketUnread: 0,
      totalUnread: 1,
    })

    const staffMerchantSummary = await api.get('/api/merchant-support/unread-summary').set(staff.h).expect(200)
    expect(staffMerchantSummary.body).toMatchObject({
      merchantId: merchant.id,
      preSalesUnread: 1, // buyer's pre-sales message
      afterSalesUnread: 4, // 2 buyer + 1 admin public + 1 owner merchant_internal
      totalUnread: 5,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 0,
    })
    expect(typeof staffMerchantSummary.body.dutyTenureKey).toBe('string')
    expect(staffMerchantSummary.body.dutyTenureKey).toMatch(new RegExp(`^m:${merchant.id}:staff:`))
  })
})
