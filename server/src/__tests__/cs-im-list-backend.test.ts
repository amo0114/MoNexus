import { readFileSync } from 'node:fs'
import pathMod from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import {
  buildPreSalesLatestMessagesQuery,
  buildPreSalesVerifiedReceiptsQuery,
  buildSupportLatestPublicMessagesQuery,
  buildSupportVerifiedReceiptsQuery,
  loadSupportRequesterListSummariesBatch,
  normalizePreviewText,
} from '../lib/conversationListSummaries.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
} from '../modules/legal/documents.js'
import { appendOrderEventToConversations } from '../modules/orderConversations/events.js'
import { publishAfterSalesAiMessageInTx } from '../modules/support/aiPublish.js'
import { closeStaleResolvedTickets } from '../modules/support/autoCloseCron.js'
import { releaseExpiredReceptionClaims } from '../modules/support/claimTimeoutCron.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

// P2-03: real Prisma query-event collector observing ALL SQL (both ORM calls and $queryRaw).
let activeSqlQueries: string[] | null = null
;(
  prisma as unknown as {
    $on: (event: 'query', cb: (e: { query: string; params: string }) => void) => void
  }
).$on('query', (event) => {
  if (activeSqlQueries !== null) {
    activeSqlQueries.push(event.query)
  }
})

async function captureSqlQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
  const bucket: string[] = []
  activeSqlQueries = bucket
  try {
    const result = await fn()
    return { result, queries: bucket }
  } finally {
    activeSqlQueries = null
  }
}

beforeEach(() => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  config.notificationRealtime.enabled = true
})

afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.notificationRealtime.enabled = origRealtimeEnabled
  vi.restoreAllMocks()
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
      code: `IM_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: 'IM列表测试套餐',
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
      orderNo: `MNCS20261224-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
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

async function createMerchantOrder(buyerUserId: number, merchantId: number, suffix = '') {
  const product = await createTestProduct(`售后测试商品${suffix}`, 100, 3, ['k1', 'k2', 'k3'], merchantId)
  const order = await prisma.order.create({
    data: {
      userId: buyerUserId,
      merchantId,
      productId: product.id,
      price: 100,
      status: 'delivered',
      orderNo: `MN20261224-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
    },
  })
  return { product, orderId: order.id, orderNo: order.orderNo }
}

function collectPlanNodes(plan: Record<string, unknown>, out: Array<{ nodeType: string; indexName?: string }> = []) {
  out.push({
    nodeType: String(plan['Node Type'] ?? ''),
    indexName: typeof plan['Index Name'] === 'string' ? plan['Index Name'] : undefined,
  })
  const subplans = plan['Plans']
  if (Array.isArray(subplans)) {
    for (const child of subplans) {
      if (child && typeof child === 'object') {
        collectPlanNodes(child as Record<string, unknown>, out)
      }
    }
  }
  return out
}

describe('Customer Service IM List Backend (Phase 1 PR 2)', () => {
  it('isolates SupportTicket.lastVisibleActivityAt and buyer list ordering/previews from internal notes, triage, claims, timeouts, and staff revocation', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('im-iso-admin@test.local', 'admin')
    const shop = await createVerifiedShop('im-iso-owner@test.local', '隔离测试旗舰店')
    const staff = await addShopStaff(shop.h, 'im-iso-staff@test.local')
    const buyer = await verifiedSession('im-iso-buyer@test.local')
    const otherBuyer = await verifiedSession('im-iso-other@test.local')

    const { orderId: orderA } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'A')
    const { orderId: orderB } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'B')

    // Create Ticket A first (older), then Ticket B (newer).
    const resA = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `iso-a-${randomUUID()}`)
      .field('orderId', String(orderA))
      .field('category', 'delivery')
      .field('body', '  第一行问题\n\n\t第二行补充  ')
      .expect(201)
    const ticketNoA = resA.body.ticketNo as string

    await new Promise((r) => setTimeout(r, 30))

    const resB = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `iso-b-${randomUUID()}`)
      .field('orderId', String(orderB))
      .field('category', 'usage')
      .field('body', '较新的售后咨询B')
      .expect(201)
    const ticketNoB = resB.body.ticketNo as string

    // Platform ticket opened by a merchant requester (must expose merchantName: null & readByCounterparty: null).
    const merchPlat = await api
      .post('/api/support/tickets')
      .set(shop.h)
      .set('Idempotency-Key', `iso-mp-${randomUUID()}`)
      .field('requesterRole', 'merchant')
      .field('category', 'settlement')
      .field('subject', '商家结算工单')
      .field('body', '核对本期结算明细')
      .expect(201)
    const merchPlatNo = merchPlat.body.ticketNo as string

    // Buyer list initially orders [B, A] with normalized public preview and merchantName.
    const initialList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    expect(initialList.body.items.map((x: { ticketNo: string }) => x.ticketNo)).toEqual([ticketNoB, ticketNoA])
    const itemA0 = initialList.body.items[1]
    expect(itemA0.merchantName).toBe('隔离测试旗舰店')
    expect(itemA0.lastVisibleActivityAt).toBe(itemA0.lastActivityAt)
    expect(itemA0.lastMessage).toMatchObject({
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      preview: '第一行问题 第二行补充',
      hasAttachments: false,
    })
    const originalVisibleAtA = itemA0.lastVisibleActivityAt as string

    // Verify merchant-requester platform ticket keeps merchantName: null, author: 'requester', readByCounterparty: null.
    const shopOwnTickets = await api.get('/api/support/tickets?status=all').set(shop.h).expect(200)
    const mpItem = shopOwnTickets.body.items.find((x: { ticketNo: string }) => x.ticketNo === merchPlatNo)
    expect(mpItem).toBeDefined()
    expect(mpItem.merchantName).toBeNull()
    expect(mpItem.readByCounterparty).toBeNull()
    expect(mpItem.lastMessage).toMatchObject({
      author: 'requester',
      preview: '核对本期结算明细',
    })
    const originalMpVisibleAt = mpItem.lastVisibleActivityAt as string

    await new Promise((r) => setTimeout(r, 30))

    // Perform EVERY internal / triage mutation on Ticket A & platform ticket:
    // 0) Activate staff duty and claim Ticket A under Multi-CS P1
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(`/api/merchant-support/tickets/${ticketNoA}/claim`).set(staff.h).send({}).expect(200)

    // 1) Merchant internal text note + image attachment
    await api
      .post(`/api/merchant-support/tickets/${ticketNoA}/messages`)
      .set(staff.h)
      .set('Idempotency-Key', `iso-mnote-${randomUUID()}`)
      .field('body', '绝密商家内部备注，绝对不可泄露给买家')
      .field('internal', 'true')
      .attach('files', ONE_PX_PNG, { filename: 'secret.png', contentType: 'image/png' })
      .expect(200)

    // 2) Merchant release, re-claim, and assign
    await api.post(`/api/merchant-support/tickets/${ticketNoA}/release`).set(staff.h).expect(200)
    await api.post(`/api/merchant-support/tickets/${ticketNoA}/claim`).set(staff.h).send({}).expect(200)
    await api
      .post(`/api/merchant-support/tickets/${ticketNoA}/assign`)
      .set(shop.h)
      .send({ assigneeUserId: staff.user.id })
      .expect(200)

    // 3) Admin internal note on Ticket A (pre-escalation allowed)
    await api
      .post(`/api/admin/support-tickets/${ticketNoA}/messages`)
      .set(admin.h)
      .set('Idempotency-Key', `iso-anote-${randomUUID()}`)
      .field('body', '平台后台风控内部备注')
      .field('internal', 'true')
      .expect(200)

    // 4) Claim timeout release cron on Ticket A
    const rowA = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNoA } })
    await prisma.supportTicket.update({
      where: { id: rowA.id },
      data: { claimExpiresAt: new Date(Date.now() - 5_000) },
    })
    const timeoutOutcome = await releaseExpiredReceptionClaims(new Date(Date.now() + 1_000))
    expect(timeoutOutcome.afterSalesReleased).toBe(1)

    // 5) Re-claim then remove staff (revokeStaff internal release event)
    await api.post(`/api/merchant-support/tickets/${ticketNoA}/claim`).set(staff.h).send({}).expect(200)
    const staffList = await api.get('/api/merchant-support/staff').set(shop.h).expect(200)
    await api.post(`/api/merchant-support/staff/${staffList.body.staff[0].id}/remove`).set(shop.h).expect(204)

    // 6) Admin triage on platform ticket: internal note, assign, setPriority
    await api
      .post(`/api/admin/support-tickets/${merchPlatNo}/messages`)
      .set(admin.h)
      .set('Idempotency-Key', `iso-mp-note-${randomUUID()}`)
      .field('body', '管理员内部核对记录')
      .field('internal', 'true')
      .expect(200)
    await api
      .post(`/api/admin/support-tickets/${merchPlatNo}/assign`)
      .set(admin.h)
      .set('Idempotency-Key', `iso-mp-asg-${randomUUID()}`)
      .send({ assigneeUserId: admin.user.id })
      .expect(200)
    await api
      .post(`/api/admin/support-tickets/${merchPlatNo}/priority`)
      .set(admin.h)
      .set('Idempotency-Key', `iso-mp-pri-${randomUUID()}`)
      .send({ priority: 'high' })
      .expect(200)

    // DB check: raw lastActivityAt DID advance on internal activity, while lastVisibleActivityAt stayed FROZEN.
    const dbRowA = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ticketNoA } })
    expect(dbRowA.lastVisibleActivityAt.toISOString()).toBe(originalVisibleAtA)
    expect(dbRowA.lastActivityAt.getTime()).toBeGreaterThan(dbRowA.lastVisibleActivityAt.getTime())

    // Merchant & admin list endpoints still observe raw lastActivityAt (> lastVisibleActivityAt).
    const merchList = await api.get('/api/merchant-support/tickets?view=all').set(shop.h).expect(200)
    const merchRowA = merchList.body.items.find((x: { ticketNo: string }) => x.ticketNo === ticketNoA)
    expect(new Date(merchRowA.lastActivityAt).getTime()).toBeGreaterThan(new Date(originalVisibleAtA).getTime())

    const adminList = await api.get('/api/admin/support-tickets?channel=platform&status=all').set(admin.h).expect(200)
    const adminMpRow = adminList.body.items.find((x: { ticketNo: string }) => x.ticketNo === merchPlatNo)
    expect(new Date(adminMpRow.lastActivityAt).getTime()).toBeGreaterThan(new Date(originalMpVisibleAt).getTime())

    // Buyer list STILL orders [B, A], keeps exact originalVisibleAtA on BOTH lastVisibleActivityAt & lastActivityAt,
    // and keeps original public lastMessage with ZERO leakage of internal notes or attachments.
    const afterInternalBuyerList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    expect(afterInternalBuyerList.body.items.map((x: { ticketNo: string }) => x.ticketNo)).toEqual([ticketNoB, ticketNoA])
    const itemA1 = afterInternalBuyerList.body.items[1]
    expect(itemA1.lastVisibleActivityAt).toBe(originalVisibleAtA)
    expect(itemA1.lastActivityAt).toBe(originalVisibleAtA)
    expect(itemA1.lastMessage.preview).toBe('第一行问题 第二行补充')
    expect(itemA1.lastMessage.hasAttachments).toBe(false)

    // Buyer detail ALSO exposes only buyer-visible activity timestamp.
    const detailA = await api.get(`/api/support/tickets/${ticketNoA}`).set(buyer.h).expect(200)
    expect(detailA.body.lastVisibleActivityAt).toBe(originalVisibleAtA)
    expect(detailA.body.lastActivityAt).toBe(originalVisibleAtA)

    // Platform ticket requester list also stayed frozen & un-leaked after admin internal note/assign/priority.
    const shopOwnAfter = await api.get('/api/support/tickets?status=all').set(shop.h).expect(200)
    const mpAfter = shopOwnAfter.body.items.find((x: { ticketNo: string }) => x.ticketNo === merchPlatNo)
    expect(mpAfter.lastVisibleActivityAt).toBe(originalMpVisibleAt)
    expect(mpAfter.lastActivityAt).toBe(originalMpVisibleAt)
    expect(mpAfter.lastMessage.preview).toBe('核对本期结算明细')

    // Cross-user isolation: another buyer sees ZERO of buyer's tickets.
    const otherList = await api.get('/api/support/tickets?status=all').set(otherBuyer.h).expect(200)
    expect(otherList.body.items).toEqual([])
    expect(otherList.body.total).toBe(0)

    await new Promise((r) => setTimeout(r, 30))

    // Now merchant posts a PUBLIC reply on Ticket A -> advances lastVisibleActivityAt & moves Ticket A above Ticket B.
    await api
      .post(`/api/merchant-support/tickets/${ticketNoA}/messages`)
      .set(shop.h)
      .set('Idempotency-Key', `iso-mpub-${randomUUID()}`)
      .field('body', '商家公开回复：已为您处理')
      .field('internal', 'false')
      .expect(200)

    const afterPublicList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    expect(afterPublicList.body.items.map((x: { ticketNo: string }) => x.ticketNo)).toEqual([ticketNoA, ticketNoB])
    expect(new Date(afterPublicList.body.items[0].lastVisibleActivityAt).getTime()).toBeGreaterThan(
      new Date(originalVisibleAtA).getTime(),
    )
    expect(afterPublicList.body.items[0].lastMessage).toMatchObject({
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      preview: '商家公开回复：已为您处理',
      hasAttachments: false,
    })
    expect(afterPublicList.body.items[0].readByCounterparty).toBeNull()

    // Merchant closes Ticket A with an internal reason -> buyer sees ONLY the public closed event, NEVER the internal reason.
    await api
      .post(`/api/merchant-support/tickets/${ticketNoA}/close`)
      .set(shop.h)
      .send({ reason: '商家私密关闭原因XXX' })
      .expect(200)
    const afterCloseList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    const closedA = afterCloseList.body.items.find((x: { ticketNo: string }) => x.ticketNo === ticketNoA)
    expect(closedA.lastMessage).toMatchObject({
      kind: 'event',
      author: 'system',
      senderType: 'system',
      preview: '商家已关闭该会话',
    })
    expect(closedA.lastMessage.preview).not.toContain('商家私密关闭原因XXX')
  })

  it('derives batch public previews and readByCounterparty accurately across pre-sales and support (including kill-switch, cutoff, AI, images, product cards, and rogue DB pointers)', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('im-sum-admin@test.local', 'admin')
    const shop1 = await createVerifiedShop('im-sum-s1@test.local', '数码一号店')
    const shop2 = await createVerifiedShop('im-sum-s2@test.local', '云服二号店')
    const shop3 = await createVerifiedShop('im-sum-s3@test.local', '工具三号店')
    const shop4 = await createVerifiedShop('im-sum-s4@test.local', '素材四号店')
    const shop5 = await createVerifiedShop('im-sum-s5@test.local', '设计五号店')
    const buyer = await verifiedSession('im-sum-buyer@test.local')

    const prov1 = await provisionPreSalesShop(shop1.merchant.id, shop1.user.id, admin.user.id)
    await provisionPreSalesShop(shop2.merchant.id, shop2.user.id, admin.user.id)
    await provisionPreSalesShop(shop3.merchant.id, shop3.user.id, admin.user.id)
    await provisionPreSalesShop(shop4.merchant.id, shop4.user.id, admin.user.id)
    await provisionPreSalesShop(shop5.merchant.id, shop5.user.id, admin.user.id)

    const prod1 = await createTestProduct('超级云主机专业版', 100, 5, ['p1'], shop1.merchant.id)
    const prod2 = await createTestProduct('极速代理节点套餐', 120, 5, ['p2'], shop2.merchant.id)
    const prod2b = await createTestProduct('第二款切换商品名称', 130, 5, ['p2b'], shop2.merchant.id)

    // --- Pre-sales 5 conversations covering every preview & readByCounterparty branch ---
    // PS1: Buyer long message with emoji at code point 120 (P3-01: independent fixed expected string, zero surrogate split)
    const boundaryPrefix = '甲'.repeat(119)
    const longEmojiMsg = `${boundaryPrefix}🎉尾巴超长内容`
    const expectedEmojiPreview = `${boundaryPrefix}🎉…`
    expect(normalizePreviewText(`${'乙'.repeat(120)}🎉尾巴`)).toBe(`${'乙'.repeat(120)}…`)
    const ps1 = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps1-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prod1.id, body: longEmojiMsg })
      .expect(201)
    const ps1No = ps1.body.conversationNo as string
    const ps1MsgId = ps1.body.messages[0].id as number
    const ps1Detail = await api.get(`/api/merchant-support/pre-sales/${ps1No}`).set(shop1.h).expect(200)
    await api
      .post(`/api/merchant-support/pre-sales/${ps1No}/read`)
      .set(shop1.h)
      .send({ lastReadMessageId: ps1MsgId, publicReceiptMessageId: ps1MsgId, publicReceiptEpoch: ps1Detail.body.viewerAccess.publicReceiptEpoch })
      .expect(200)

    // PS2: Buyer message #1 read, then buyer switches context product -> latest is product_card -> preview "[商品] ..." & readByCounterparty: null
    const ps2 = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps2-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prod2.id, body: '先咨询商品A' })
      .expect(201)
    const ps2No = ps2.body.conversationNo as string
    const ps2Msg1Id = ps2.body.messages[0].id as number
    const ps2Detail = await api.get(`/api/merchant-support/pre-sales/${ps2No}`).set(shop2.h).expect(200)
    await api
      .post(`/api/merchant-support/pre-sales/${ps2No}/read`)
      .set(shop2.h)
      .send({ lastReadMessageId: ps2Msg1Id, publicReceiptMessageId: ps2Msg1Id, publicReceiptEpoch: ps2Detail.body.viewerAccess.publicReceiptEpoch })
      .expect(200)
    await api
      .post(`/api/pre-sales/${ps2No}/context-product`)
      .set(buyer.h)
      .set('Idempotency-Key', `ps2-sw-${randomUUID()}`)
      .send({ productId: prod2b.id })
      .expect(200)

    // PS3: Buyer message #1 read, then buyer sends unread #2 -> readByCounterparty: null (NOT false)
    const ps3 = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps3-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop3.merchant.id, body: '第一条已读' })
      .expect(201)
    const ps3No = ps3.body.conversationNo as string
    const ps3Msg1Id = ps3.body.messages[0].id as number
    const ps3Detail = await api.get(`/api/merchant-support/pre-sales/${ps3No}`).set(shop3.h).expect(200)
    await api
      .post(`/api/merchant-support/pre-sales/${ps3No}/read`)
      .set(shop3.h)
      .send({ lastReadMessageId: ps3Msg1Id, publicReceiptMessageId: ps3Msg1Id, publicReceiptEpoch: ps3Detail.body.viewerAccess.publicReceiptEpoch })
      .expect(200)
    await api
      .post(`/api/pre-sales/${ps3No}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `ps3-m2-${randomUUID()}`)
      .send({ body: '第二条未读消息' })
      .expect(200)

    // PS4: Pre-cutoff buyer message with rogue DB receipt row -> readByCounterparty: null (defense-in-depth)
    const ps4 = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps4-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop4.merchant.id, body: '历史消息' })
      .expect(201)
    const ps4No = ps4.body.conversationNo as string
    const ps4MsgId = ps4.body.messages[0].id as number
    const ps4Row = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: ps4No } })
    await prisma.preSalesMessage.update({
      where: { id: ps4MsgId },
      data: { createdAt: new Date(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime() - 1) },
    })
    await prisma.conversationReceiptState.create({
      data: {
        conversationType: 'pre_sales',
        conversationId: ps4Row.id,
        readerSide: 'merchant',
        lastViewedPublicMessageId: ps4MsgId,
      },
    })

    // PS5: Eligible post-cutoff buyer message with corrupted rogue DB receipt pointer (999_999_999) -> readByCounterparty: null
    const ps5 = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `ps5-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop5.merchant.id, body: '被伪造指针的售前消息' })
      .expect(201)
    const ps5No = ps5.body.conversationNo as string
    const ps5Row = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: ps5No } })
    await prisma.conversationReceiptState.create({
      data: {
        conversationType: 'pre_sales',
        conversationId: ps5Row.id,
        readerSide: 'merchant',
        lastViewedPublicMessageId: 999_999_999,
      },
    })

    const psList = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    const byPsNo = new Map<string, Record<string, unknown>>(
      psList.body.items.map((x: Record<string, unknown>) => [x.conversationNo as string, x]),
    )
    expect(byPsNo.get(ps1No)?.lastVisibleActivityAt).toBe(byPsNo.get(ps1No)?.lastActivityAt)
    expect(byPsNo.get(ps1No)?.readByCounterparty).toBe(true)
    expect(byPsNo.get(ps1No)?.lastMessage).toMatchObject({
      id: ps1MsgId,
      kind: 'message',
      author: 'buyer',
      senderType: 'human',
      preview: expectedEmojiPreview,
      hasAttachments: false,
    })
    const actualPs1Preview = (byPsNo.get(ps1No)?.lastMessage as { preview: string }).preview
    expect(Array.from(actualPs1Preview)).toHaveLength(121)
    expect(Buffer.from(actualPs1Preview, 'utf8').toString('utf8')).toBe(actualPs1Preview)

    expect(byPsNo.get(ps2No)?.readByCounterparty).toBeNull()
    expect(byPsNo.get(ps2No)?.lastMessage).toMatchObject({
      kind: 'product_card',
      author: 'buyer',
      preview: '[商品] 第二款切换商品名称',
      hasAttachments: false,
    })

    expect(byPsNo.get(ps3No)?.readByCounterparty).toBeNull()
    expect(byPsNo.get(ps3No)?.lastMessage).toMatchObject({ preview: '第二条未读消息' })

    expect(byPsNo.get(ps4No)?.readByCounterparty).toBeNull()
    expect(byPsNo.get(ps5No)?.readByCounterparty).toBeNull()

    // --- Support tickets covering image-only, text+image, AI reply, platform ticket, rogue receipt ---
    const { orderId: ord1 } = await createMerchantOrder(buyer.user.id, shop1.merchant.id, '1')
    const { orderId: ord2 } = await createMerchantOrder(buyer.user.id, shop2.merchant.id, '2')
    const { orderId: ord3 } = await createMerchantOrder(buyer.user.id, shop3.merchant.id, '3')

    // T1: Initial image-only message triggers automatic public `ai_handoff_attachment` event -> latest is system event.
    // Then a follow-up image-only buyer message (already in `waiting_human`) becomes the latest public message;
    // merchant reads it -> preview "[图片]", hasAttachments: true, readByCounterparty: true.
    const t1 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `t1-${randomUUID()}`)
      .field('orderId', String(ord1))
      .field('category', 'delivery')
      .attach('files', ONE_PX_PNG, { filename: 'only1.png', contentType: 'image/png' })
      .expect(201)
    const t1No = t1.body.ticketNo as string
    const t1InitialList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    const t1InitialItem = t1InitialList.body.items.find((x: { ticketNo: string }) => x.ticketNo === t1No)
    expect(t1InitialItem.lastMessage).toMatchObject({
      kind: 'event',
      author: 'system',
      senderType: 'system',
      hasAttachments: false,
    })
    expect(t1InitialItem.readByCounterparty).toBeNull()

    const t1FollowUp = await api
      .post(`/api/support/tickets/${t1No}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', `t1-img2-${randomUUID()}`)
      .attach('files', ONE_PX_PNG, { filename: 'only2.png', contentType: 'image/png' })
      .expect(200)
    const t1MsgId = t1FollowUp.body.messages[t1FollowUp.body.messages.length - 1].id as number
    const t1Detail = await api.get(`/api/merchant-support/tickets/${t1No}`).set(shop1.h).expect(200)
    await api
      .post(`/api/merchant-support/tickets/${t1No}/read`)
      .set(shop1.h)
      .send({ lastReadMessageId: t1MsgId, publicReceiptMessageId: t1MsgId, publicReceiptEpoch: t1Detail.body.viewerAccess.publicReceiptEpoch })
      .expect(200)

    // T2: Text + image buyer message with rogue DB receipt pointing to internal note -> preview "[图片] 请看截图", readByCounterparty: null
    const t2 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `t2-${randomUUID()}`)
      .field('orderId', String(ord2))
      .field('category', 'usage')
      .field('body', '请看截图')
      .attach('files', ONE_PX_PNG, { filename: 'mix.png', contentType: 'image/png' })
      .expect(201)
    const t2No = t2.body.ticketNo as string
    const t2Row = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: t2No } })
    const t2Note = await api
      .post(`/api/merchant-support/tickets/${t2No}/messages`)
      .set(shop2.h)
      .set('Idempotency-Key', `t2-note-${randomUUID()}`)
      .field('body', '内部记录')
      .field('internal', 'true')
      .expect(200)
    const t2InternalNoteId = t2Note.body.messages[t2Note.body.messages.length - 1].id as number
    await prisma.conversationReceiptState.create({
      data: {
        conversationType: 'support',
        conversationId: t2Row.id,
        readerSide: 'merchant',
        lastViewedPublicMessageId: t2InternalNoteId,
      },
    })

    // T3: After-sales AI reply -> bumps lastVisibleActivityAt, author: 'merchant', senderType: 'ai', readByCounterparty: null
    const t3 = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `t3-${randomUUID()}`)
      .field('orderId', String(ord3))
      .field('category', 'usage')
      .field('body', '请问如何使用')
      .field('aiDisclosureVersion', CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION)
      .expect(201)
    const t3No = t3.body.ticketNo as string
    const t3Row = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: t3No } })
    const aiTask = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'after_sales',
        conversationId: t3Row.id,
        merchantId: shop1.merchant.id,
        triggerMessageId: t3.body.messages[0].id as number,
        buyerMessageEpoch: t3Row.buyerMessageEpoch,
        entitlementId: prov1.entitlement.id,
        knowledgeVersionIdSnapshot: prov1.knowledgeVersion.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        orderId: ord3,
        status: 'published',
        scheduledRunAt: new Date(),
        completedAt: new Date(),
      },
    })
    const aiReplyTime = new Date(t3Row.lastVisibleActivityAt.getTime() + 5_000)
    await prisma.$transaction((tx) =>
      publishAfterSalesAiMessageInTx(tx, {
        ticket: t3Row,
        aiTaskId: aiTask.id,
        knowledgeVersionId: prov1.knowledgeVersion.id,
        citedKnowledgeItemIds: ['faq-1'],
        aiGenerationId: null,
        action: 'reply',
        body: 'AI 客服自动回复指引',
        dbNow: aiReplyTime,
      }),
    )

    // T4: Platform ticket with rogue DB receipt row -> merchantName: null, readByCounterparty: null
    const t4 = await api
      .post('/api/support/tickets')
      .set(buyer.h)
      .set('Idempotency-Key', `t4-${randomUUID()}`)
      .field('requesterRole', 'user')
      .field('category', 'other')
      .field('subject', '平台工单测试')
      .field('body', '平台问题正文')
      .expect(201)
    const t4No = t4.body.ticketNo as string
    const t4Row = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: t4No } })
    await prisma.conversationReceiptState.create({
      data: {
        conversationType: 'support',
        conversationId: t4Row.id,
        readerSide: 'merchant',
        lastViewedPublicMessageId: t4.body.messages[0].id as number,
      },
    })

    // T5: Empty ticket with zero public messages -> lastMessage: null, readByCounterparty: null
    const emptyTicket = await prisma.supportTicket.create({
      data: {
        ticketNo: `MNTK20261224-EMPTY${randomUUID().slice(0, 6).toUpperCase()}`,
        channel: 'platform',
        requesterUserId: buyer.user.id,
        requesterRole: 'user',
        category: 'other',
        subject: '空消息兜底工单',
        firstResponseDueAt: new Date(Date.now() + 86_400_000),
        lastActivityAt: new Date(Date.now() - 10_000),
        lastVisibleActivityAt: new Date(Date.now() - 10_000),
        requestKey: `empty-${randomUUID()}`,
        requestHash: 'e'.repeat(64),
      },
    })

    const supList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    const byTicketNo = new Map<string, Record<string, unknown>>(
      supList.body.items.map((x: Record<string, unknown>) => [x.ticketNo as string, x]),
    )

    expect(byTicketNo.get(t1No)?.merchantName).toBe('数码一号店')
    expect(byTicketNo.get(t1No)?.readByCounterparty).toBe(true)
    expect(byTicketNo.get(t1No)?.lastMessage).toMatchObject({
      id: t1MsgId,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      preview: '[图片]',
      hasAttachments: true,
    })

    expect(byTicketNo.get(t2No)?.merchantName).toBe('云服二号店')
    expect(byTicketNo.get(t2No)?.readByCounterparty).toBeNull()
    expect(byTicketNo.get(t2No)?.lastMessage).toMatchObject({
      kind: 'message',
      author: 'requester',
      preview: '[图片] 请看截图',
      hasAttachments: true,
    })

    expect(byTicketNo.get(t3No)?.merchantName).toBe('工具三号店')
    expect(byTicketNo.get(t3No)?.lastVisibleActivityAt).toBe(aiReplyTime.toISOString())
    expect(byTicketNo.get(t3No)?.readByCounterparty).toBeNull()
    expect(byTicketNo.get(t3No)?.lastMessage).toMatchObject({
      kind: 'message',
      author: 'merchant',
      senderType: 'ai',
      preview: 'AI 客服自动回复指引',
      hasAttachments: false,
    })

    expect(byTicketNo.get(t4No)?.merchantName).toBeNull()
    expect(byTicketNo.get(t4No)?.readByCounterparty).toBeNull()
    expect(byTicketNo.get(t4No)?.lastMessage).toMatchObject({ preview: '平台问题正文' })

    expect(byTicketNo.get(emptyTicket.ticketNo)?.lastMessage).toBeNull()
    expect(byTicketNo.get(emptyTicket.ticketNo)?.readByCounterparty).toBeNull()

    // Kill-switch = 0 hides readByCounterparty across BOTH endpoints without affecting previews.
    await setConfig('csReadReceiptsEnabled', 0)
    const psDisabled = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    expect(psDisabled.body.items.every((x: { readByCounterparty: unknown }) => x.readByCounterparty === null)).toBe(true)
    const supDisabled = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    expect(supDisabled.body.items.every((x: { readByCounterparty: unknown }) => x.readByCounterparty === null)).toBe(true)

    // Re-enabling kill-switch restores readByCounterparty: true on PS1 and T1.
    await setConfig('csReadReceiptsEnabled', 1)
    const psRestored = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    expect(psRestored.body.items.find((x: { conversationNo: string }) => x.conversationNo === ps1No)?.readByCounterparty).toBe(true)
    const supRestored = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    expect(supRestored.body.items.find((x: { ticketNo: string }) => x.ticketNo === t1No)?.readByCounterparty).toBe(true)
  })

  it('keeps batch query count constant (no N+1), remains immune to non-UTC PG session TimeZone, and uses planned indexes in EXPLAIN', async () => {
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('im-plan-admin@test.local', 'admin')
    const buyer = await verifiedSession('im-plan-buyer@test.local')
    const createdTicketIds: number[] = []
    const createdPreSalesIds: number[] = []

    // Create 6 shops, 6 pre-sales conversations, and 6 merchant after-sales tickets with read receipts.
    for (let i = 0; i < 6; i += 1) {
      const shop = await createVerifiedShop(`im-plan-s${i}@test.local`, `性能店铺${i}`)
      await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
      const ps = await api
        .post('/api/pre-sales')
        .set(buyer.h)
        .set('Idempotency-Key', `plan-ps-${i}-${randomUUID()}`)
        .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: `售前批量消息 ${i}` })
        .expect(201)
      const psNo = ps.body.conversationNo as string
      const psMsgId = ps.body.messages[0].id as number
      const psDetail = await api.get(`/api/merchant-support/pre-sales/${psNo}`).set(shop.h).expect(200)
      await api
        .post(`/api/merchant-support/pre-sales/${psNo}/read`)
        .set(shop.h)
        .send({ lastReadMessageId: psMsgId, publicReceiptMessageId: psMsgId, publicReceiptEpoch: psDetail.body.viewerAccess.publicReceiptEpoch })
        .expect(200)
      const psRow = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psNo } })
      createdPreSalesIds.push(psRow.id)

      const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id, `${i}`)
      const tk = await api
        .post('/api/support/conversations')
        .set(buyer.h)
        .set('Idempotency-Key', `plan-tk-${i}-${randomUUID()}`)
        .field('orderId', String(orderId))
        .field('category', 'delivery')
        .field('body', `售后批量消息 ${i}`)
        .expect(201)
      const tkNo = tk.body.ticketNo as string
      const tkMsgId = tk.body.messages[0].id as number
      const tkDetail = await api.get(`/api/merchant-support/tickets/${tkNo}`).set(shop.h).expect(200)
      await api
        .post(`/api/merchant-support/tickets/${tkNo}/read`)
        .set(shop.h)
        .send({ lastReadMessageId: tkMsgId, publicReceiptMessageId: tkMsgId, publicReceiptEpoch: tkDetail.body.viewerAccess.publicReceiptEpoch })
        .expect(200)
      const tkRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: tkNo } })
      createdTicketIds.push(tkRow.id)
    }

    // 1) P2-03: count ALL real SQL queries via Prisma query event (catches both ORM calls like findFirst AND $queryRaw),
    // and assert returned item counts (1 vs 6) + identical total SQL count (strictly zero N+1).
    const sup1 = await captureSqlQueries(() =>
      api.get('/api/support/tickets?status=all&page=1&pageSize=1').set(buyer.h).expect(200),
    )
    expect(sup1.result.body.items).toHaveLength(1)

    const sup6 = await captureSqlQueries(() =>
      api.get('/api/support/tickets?status=all&page=1&pageSize=6').set(buyer.h).expect(200),
    )
    expect(sup6.result.body.items).toHaveLength(6)
    expect(sup6.queries.length).toBe(sup1.queries.length)
    expect(sup6.queries.some((q) => /REPEATABLE READ/i.test(q))).toBe(true)

    const ps1Cap = await captureSqlQueries(() =>
      api.get('/api/pre-sales?status=all&page=1&pageSize=1').set(buyer.h).expect(200),
    )
    expect(ps1Cap.result.body.items).toHaveLength(1)

    const ps6Cap = await captureSqlQueries(() =>
      api.get('/api/pre-sales?status=all&page=1&pageSize=6').set(buyer.h).expect(200),
    )
    expect(ps6Cap.result.body.items).toHaveLength(6)
    expect(ps6Cap.queries.length).toBe(ps1Cap.queries.length)
    expect(ps6Cap.queries.some((q) => /REPEATABLE READ/i.test(q))).toBe(true)

    // 2) Timezone immunity: SupportTicketMessage cutoff boundary works identically under non-UTC PG TimeZone.
    const cutoffTicketId = createdTicketIds[0]
    const exactCutoffMsg = await prisma.supportTicketMessage.create({
      data: {
        ticketId: cutoffTicketId,
        authorUserId: buyer.user.id,
        authorRole: 'user',
        senderType: 'human',
        kind: 'message',
        visibility: 'public',
        body: '精确切点消息',
        createdAt: new Date(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime()),
      },
    })
    await prisma.conversationReceiptState.update({
      where: {
        conversationType_readerSide_conversationId: {
          conversationType: 'support',
          readerSide: 'merchant',
          conversationId: cutoffTicketId,
        },
      },
      data: { lastViewedPublicMessageId: exactCutoffMsg.id },
    })

    for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
      const summaryMap = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${tz}'`)
        return loadSupportRequesterListSummariesBatch(tx, {
          tickets: [{ id: cutoffTicketId, channel: 'merchant', requesterUserId: buyer.user.id }],
          receiptsEnabled: true,
          receiptEffectiveAt: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
        })
      })
      const entry = summaryMap.get(cutoffTicketId)
      expect(entry?.lastMessage?.createdAt.toISOString()).toBe(CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString())
      expect(entry?.readByCounterparty).toBe(true)
    }

    // 3) Verify all planned indexes exist and are chosen cleanly by PostgreSQL EXPLAIN (no Sort on list queries).
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx',
          'SupportTicketMessage_ticketId_visibility_id_idx',
          'PreSalesConversation_buyerUserId_lastActivityAt_id_idx',
          'PreSalesMessage_conversationId_id_idx',
          'ConversationReceiptState_type_side_conv_key'
        )
    `
    expect(indexes.map((i) => i.indexname).sort()).toEqual([
      'ConversationReceiptState_type_side_conv_key',
      'PreSalesConversation_buyerUserId_lastActivityAt_id_idx',
      'PreSalesMessage_conversationId_id_idx',
      'SupportTicketMessage_ticketId_visibility_id_idx',
      'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx',
    ])

    // 3b) P2-03 / R2-P2-02: EXPLAIN (ANALYZE, FORMAT JSON) directly on the SHARED production Prisma.Sql builders
    // (zero copied SQL between production and tests, WITHOUT forcing enable_seqscan = off)!
    const [supportPreviewAnalyze] = await prisma.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
      Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildSupportLatestPublicMessagesQuery(createdTicketIds)}`,
    )
    const supportPreviewNodes = collectPlanNodes(supportPreviewAnalyze['QUERY PLAN'][0].Plan)
    expect(supportPreviewNodes.some((n) => n.indexName === 'SupportTicketMessage_ticketId_visibility_id_idx')).toBe(true)
    expect(supportPreviewNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    const [preSalesPreviewAnalyze] = await prisma.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
      Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildPreSalesLatestMessagesQuery(createdPreSalesIds)}`,
    )
    const preSalesPreviewNodes = collectPlanNodes(preSalesPreviewAnalyze['QUERY PLAN'][0].Plan)
    expect(preSalesPreviewNodes.some((n) => n.indexName === 'PreSalesMessage_conversationId_id_idx')).toBe(true)
    expect(preSalesPreviewNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    const [supportReceiptJoinAnalyze] = await prisma.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
      Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildSupportVerifiedReceiptsQuery(
        createdTicketIds,
        CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
      )}`,
    )
    const supportReceiptNodes = collectPlanNodes(supportReceiptJoinAnalyze['QUERY PLAN'][0].Plan)
    expect(supportReceiptNodes.some((n) => n.indexName === 'ConversationReceiptState_type_side_conv_key')).toBe(true)

    const [preSalesReceiptJoinAnalyze] = await prisma.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
      Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildPreSalesVerifiedReceiptsQuery(
        createdPreSalesIds,
        CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
      )}`,
    )
    const preSalesReceiptNodes = collectPlanNodes(preSalesReceiptJoinAnalyze['QUERY PLAN'][0].Plan)
    expect(preSalesReceiptNodes.some((n) => n.indexName === 'ConversationReceiptState_type_side_conv_key')).toBe(true)

    // Verify list ordering indexes support index-ordered scans with zero Sort node.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')

      const [ticketListExplain] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>`
        EXPLAIN (FORMAT JSON)
        SELECT "id", "ticketNo", "lastVisibleActivityAt"
        FROM "SupportTicket"
        WHERE "requesterUserId" = ${buyer.user.id}
        ORDER BY "lastVisibleActivityAt" DESC, "id" DESC
        LIMIT 20
      `
      const ticketListNodes = collectPlanNodes(ticketListExplain['QUERY PLAN'][0].Plan)
      expect(ticketListNodes.some((n) => n.indexName === 'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx')).toBe(true)
      expect(ticketListNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

      const [preSalesListExplain] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>`
        EXPLAIN (FORMAT JSON)
        SELECT "id", "conversationNo", "lastActivityAt"
        FROM "PreSalesConversation"
        WHERE "buyerUserId" = ${buyer.user.id}
        ORDER BY "lastActivityAt" DESC, "id" DESC
        LIMIT 20
      `
      const preSalesListNodes = collectPlanNodes(preSalesListExplain['QUERY PLAN'][0].Plan)
      expect(preSalesListNodes.some((n) => n.indexName === 'PreSalesConversation_buyerUserId_lastActivityAt_id_idx')).toBe(true)
      expect(preSalesListNodes.some((n) => n.nodeType === 'Sort')).toBe(false)
    })
  })

  it('backfills lastVisibleActivityAt accurately from migration SQL and updates it on order events and auto-close cron', async () => {
    const shop = await createVerifiedShop('im-bf-owner@test.local', '回填验证店铺')
    const buyer = await verifiedSession('im-bf-buyer@test.local')
    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'BF')

    const tCreated = new Date('2026-12-20T08:00:00.000Z')
    const tPublic = new Date('2026-12-20T09:00:00.000Z')
    const tInternal = new Date('2026-12-20T12:00:00.000Z')

    // Ticket 1: has public message at 09:00 and newer merchant_internal note at 12:00 -> backfill MUST pick 09:00.
    const tWithInternal = await prisma.supportTicket.create({
      data: {
        ticketNo: `MNTK20261224-BF1${randomUUID().slice(0, 6).toUpperCase()}`,
        channel: 'merchant',
        requesterUserId: buyer.user.id,
        requesterRole: 'user',
        merchantId: shop.merchant.id,
        orderId,
        category: 'delivery',
        subject: '回填测试工单1',
        firstResponseDueAt: new Date(tCreated.getTime() + 86_400_000),
        createdAt: tCreated,
        lastActivityAt: tInternal,
        lastVisibleActivityAt: new Date('2026-12-24T00:00:00.000Z'), // stale default before backfill
        requestKey: `bf1-${randomUUID()}`,
        requestHash: '1'.repeat(64),
      },
    })
    await prisma.supportTicketMessage.createMany({
      data: [
        {
          ticketId: tWithInternal.id,
          authorUserId: buyer.user.id,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: '公开消息',
          createdAt: tPublic,
        },
        {
          ticketId: tWithInternal.id,
          authorUserId: shop.user.id,
          authorRole: 'merchant',
          senderType: 'human',
          kind: 'message',
          visibility: 'merchant_internal',
          body: '较晚内部备注',
          createdAt: tInternal,
        },
      ],
    })

    // Ticket 2: zero public messages (only internal note) -> backfill MUST fall back to ticket.createdAt (08:00).
    const tNoPublic = await prisma.supportTicket.create({
      data: {
        ticketNo: `MNTK20261224-BF2${randomUUID().slice(0, 6).toUpperCase()}`,
        channel: 'platform',
        requesterUserId: buyer.user.id,
        requesterRole: 'user',
        category: 'other',
        subject: '回填测试工单2',
        firstResponseDueAt: new Date(tCreated.getTime() + 86_400_000),
        createdAt: tCreated,
        lastActivityAt: tInternal,
        lastVisibleActivityAt: new Date('2026-12-24T00:00:00.000Z'),
        requestKey: `bf2-${randomUUID()}`,
        requestHash: '2'.repeat(64),
      },
    })
    await prisma.supportTicketMessage.create({
      data: {
        ticketId: tNoPublic.id,
        authorUserId: shop.user.id,
        authorRole: 'admin',
        senderType: 'human',
        kind: 'message',
        visibility: 'internal',
        body: '仅有内部记录',
        createdAt: tInternal,
      },
    })

    // Execute the exact backfill migration SQL (20261224120200_backfill_support_ticket_last_visible_activity_at)
    // via a pg.Client (Simple Query Protocol, matching prisma migrate deploy autocommit DO $$ COMMIT behavior)
    // while observing real pg_locks via a temporary BEFORE UPDATE trigger to prove ZERO AccessExclusiveLock (P2-02).
    const backfillPath = pathMod.resolve(
      pathMod.dirname(fileURLToPath(import.meta.url)),
      '../../prisma/migrations/20261224120200_backfill_support_ticket_last_visible_activity_at/migration.sql',
    )
    const backfillSql = readFileSync(backfillPath, 'utf8')
    const simplePg = new Client({ connectionString: process.env.DATABASE_URL })
    await simplePg.connect()
    let observedLocks: string[] = []
    try {
      await prisma.$executeRawUnsafe(
        'CREATE TABLE IF NOT EXISTS public._test_backfill_lock_audit (mode text NOT NULL);',
      )
      await prisma.$executeRawUnsafe('TRUNCATE public._test_backfill_lock_audit;')
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION public._test_record_backfill_locks() RETURNS trigger AS $$
        BEGIN
          INSERT INTO public._test_backfill_lock_audit (mode)
          SELECT DISTINCT mode
          FROM pg_locks
          WHERE pid = pg_backend_pid()
            AND relation = 'public."SupportTicket"'::regclass
            AND granted = true;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `)
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS _test_record_backfill_locks_trg ON public."SupportTicket";',
      )
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER _test_record_backfill_locks_trg
        BEFORE UPDATE ON public."SupportTicket"
        FOR EACH STATEMENT
        EXECUTE FUNCTION public._test_record_backfill_locks();
      `)
      await simplePg.query(backfillSql)
      const lockRows = await prisma.$queryRawUnsafe<Array<{ mode: string }>>(
        'SELECT DISTINCT mode FROM public._test_backfill_lock_audit ORDER BY mode',
      )
      observedLocks = lockRows.map((r) => r.mode)
    } finally {
      await simplePg.end()
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS _test_record_backfill_locks_trg ON public."SupportTicket";',
      )
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS public._test_record_backfill_locks();')
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS public._test_backfill_lock_audit;')
    }
    expect(observedLocks).toContain('RowExclusiveLock')
    expect(observedLocks).not.toContain('AccessExclusiveLock')

    const afterBf1 = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tWithInternal.id } })
    const afterBf2 = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tNoPublic.id } })
    expect(afterBf1.lastVisibleActivityAt.toISOString()).toBe(tPublic.toISOString())
    expect(afterBf2.lastVisibleActivityAt.toISOString()).toBe(tCreated.toISOString())

    // R2-P1-01 + R2-P2-01:
    // 1) R2-P1-01: Concurrent legacy public reply holds FOR UPDATE on ticket1 (in Batch 1), inserts a new
    //    public message (trigger advances lastVisibleActivityAt), and commits while backfill is waiting on
    //    that lock. Backfill's separate post-lock READ COMMITTED statement MUST see the new committed reply
    //    and NEVER overwrite it back to the historical timestamp!
    // 2) R2-P2-01: Two tickets at explicit IDs 100101 (Batch 1) and 101101 (Batch 2). While Batch 2 is
    //    blocked on 101101, Batch 1 MUST have already committed so `FOR UPDATE NOWAIT` on 100101 succeeds
    //    immediately (zero 55P03) and observes its committed backfilled value!
    const batch1Id = 100101
    const batch2Id = 101101
    const tHist = new Date('2026-11-01T00:00:00.000Z')
    const tStaleDefault = new Date('2026-12-23T22:00:00.000Z')
    const tConcurrentPublic = new Date('2026-12-23T22:51:35.092Z')

    await prisma.supportTicket.createMany({
      data: [
        {
          id: batch1Id,
          ticketNo: `MNTK20261224-B1${randomUUID().slice(0, 6).toUpperCase()}`,
          channel: 'platform',
          requesterUserId: buyer.user.id,
          requesterRole: 'user',
          category: 'other',
          subject: '批次1并发回填工单',
          firstResponseDueAt: new Date(tHist.getTime() + 86_400_000),
          createdAt: tHist,
          lastActivityAt: tHist,
          lastVisibleActivityAt: tStaleDefault,
          requestKey: `b1-${randomUUID()}`,
          requestHash: 'a'.repeat(64),
        },
        {
          id: batch2Id,
          ticketNo: `MNTK20261224-B2${randomUUID().slice(0, 6).toUpperCase()}`,
          channel: 'platform',
          requesterUserId: buyer.user.id,
          requesterRole: 'user',
          category: 'other',
          subject: '批次2跨批锁释放工单',
          firstResponseDueAt: new Date(tHist.getTime() + 86_400_000),
          createdAt: tHist,
          lastActivityAt: tHist,
          lastVisibleActivityAt: tStaleDefault,
          requestKey: `b2-${randomUUID()}`,
          requestHash: 'b'.repeat(64),
        },
      ],
    })
    await prisma.supportTicketMessage.createMany({
      data: [
        {
          ticketId: batch1Id,
          authorUserId: buyer.user.id,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: '批次1历史公开消息',
          createdAt: tHist,
        },
        {
          ticketId: batch2Id,
          authorUserId: buyer.user.id,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: '批次2历史公开消息',
          createdAt: tHist,
        },
      ],
    })

    const waitBlocked = async (waitingPid: number, blockerPid: number) => {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const rows = await prisma.$queryRaw<Array<{ blocked: boolean }>>`
          SELECT (${blockerPid}::int4 = ANY(pg_blocking_pids(${waitingPid}::int4))) AS blocked
        `
        if (rows[0]?.blocked) return true
        await new Promise((r) => setTimeout(r, 25))
      }
      return false
    }

    const legacyWriter = new Client({ connectionString: process.env.DATABASE_URL })
    const batch2Blocker = new Client({ connectionString: process.env.DATABASE_URL })
    const backfillRunner = new Client({ connectionString: process.env.DATABASE_URL })
    const batch1Prober = new Client({ connectionString: process.env.DATABASE_URL })
    await Promise.all([
      legacyWriter.connect(),
      batch2Blocker.connect(),
      backfillRunner.connect(),
      batch1Prober.connect(),
    ])
    let backfillPromise: Promise<unknown> | null = null
    try {
      const writerPid = (await legacyWriter.query<{ pid: number }>('SELECT pg_backend_pid()::int4 AS pid')).rows[0].pid
      const blockerPid = (await batch2Blocker.query<{ pid: number }>('SELECT pg_backend_pid()::int4 AS pid')).rows[0].pid
      const runnerPid = (await backfillRunner.query<{ pid: number }>('SELECT pg_backend_pid()::int4 AS pid')).rows[0].pid

      // Hold FOR UPDATE on Batch 1 ticket (simulating in-flight legacy public reply) AND Batch 2 ticket (to pause Batch 2).
      await legacyWriter.query('BEGIN')
      await legacyWriter.query('SELECT "id" FROM public."SupportTicket" WHERE "id" = $1 FOR UPDATE', [batch1Id])
      // Legacy public reply writes SupportTicketMessage (trigger advances lastVisibleActivityAt) + bumps only lastActivityAt.
      await legacyWriter.query(
        `INSERT INTO public."SupportTicketMessage" ("ticketId", "authorUserId", "authorRole", "senderType", "kind", "visibility", "body", "createdAt")
         VALUES ($1, $2, 'user', 'human', 'message', 'public', '并发旧服务公开回复', ($3::timestamptz AT TIME ZONE 'UTC'))`,
        [batch1Id, buyer.user.id, tConcurrentPublic.toISOString()],
      )
      await legacyWriter.query(
        `UPDATE public."SupportTicket" SET "lastActivityAt" = ($2::timestamptz AT TIME ZONE 'UTC') WHERE "id" = $1`,
        [batch1Id, tConcurrentPublic.toISOString()],
      )

      await batch2Blocker.query('BEGIN')
      await batch2Blocker.query('SELECT "id" FROM public."SupportTicket" WHERE "id" = $1 FOR UPDATE', [batch2Id])

      // Start the real backfill migration SQL; Batch 1 MUST block waiting on legacyWriter (writerPid).
      backfillPromise = backfillRunner.query(backfillSql)
      expect(await waitBlocked(runnerPid, writerPid)).toBe(true)

      // Commit the concurrent legacy public reply! Batch 1 wakes up, computes fresh post-lock snapshot, and COMMITs!
      await legacyWriter.query('COMMIT')

      // Backfill now advances to Batch 2 and blocks waiting on batch2Blocker (blockerPid).
      expect(await waitBlocked(runnerPid, blockerPid)).toBe(true)

      // R2-P2-01 proof: WHILE Batch 2 is STILL blocked, Batch 1 row lock MUST ALREADY be released (NOWAIT succeeds!)
      // AND R2-P1-01 proof: Batch 1's lastVisibleActivityAt MUST preserve tConcurrentPublic (NEVER overwritten to tHist!).
      await batch1Prober.query('BEGIN')
      const probeRes = await batch1Prober.query<{ id: number; visibleAt: Date }>(
        `SELECT "id", ("lastVisibleActivityAt" AT TIME ZONE 'UTC') AS "visibleAt"
         FROM public."SupportTicket"
         WHERE "id" = $1
         FOR UPDATE NOWAIT`,
        [batch1Id],
      )
      await batch1Prober.query('ROLLBACK')
      expect(probeRes.rows).toHaveLength(1)
      expect(probeRes.rows[0].visibleAt.toISOString()).toBe(tConcurrentPublic.toISOString())

      // Unblock Batch 2 and wait for backfill to finish completely.
      await batch2Blocker.query('COMMIT')
      await backfillPromise
      backfillPromise = null

      const finalBatch1 = await prisma.supportTicket.findUniqueOrThrow({ where: { id: batch1Id } })
      const finalBatch2 = await prisma.supportTicket.findUniqueOrThrow({ where: { id: batch2Id } })
      expect(finalBatch1.lastVisibleActivityAt.toISOString()).toBe(tConcurrentPublic.toISOString())
      expect(finalBatch2.lastVisibleActivityAt.toISOString()).toBe(tHist.toISOString())
    } finally {
      await legacyWriter.query('ROLLBACK').catch(() => {})
      await batch2Blocker.query('ROLLBACK').catch(() => {})
      await batch1Prober.query('ROLLBACK').catch(() => {})
      if (backfillPromise) await Promise.allSettled([backfillPromise])
      await Promise.allSettled([
        legacyWriter.end(),
        batch2Blocker.end(),
        backfillRunner.end(),
        batch1Prober.end(),
      ])
    }

    // P1-01 rolling-deploy / rollback compatibility:
    // 1) Legacy INSERT omitting lastVisibleActivityAt under Asia/Shanghai PG session stores exact UTC (no +8h drift).
    const beforeUtcMs = Date.now()
    const legacyTicketId = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Asia/Shanghai'")
      const [inserted] = await tx.$queryRaw<Array<{ id: number }>>`
        INSERT INTO "SupportTicket" (
          "ticketNo", "channel", "requesterUserId", "requesterRole",
          "category", "subject", "firstResponseDueAt", "lastActivityAt",
          "requestKey", "requestHash", "updatedAt"
        )
        VALUES (
          ${`MNTK20261224-LEG${randomUUID().slice(0, 6).toUpperCase()}`},
          'platform',
          ${buyer.user.id},
          'user',
          'other',
          '旧版本兼容创建测试',
          NOW() + INTERVAL '24 hours',
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
          ${`leg-${randomUUID()}`},
          ${'9'.repeat(64)},
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        )
        RETURNING "id"
      `
      return inserted.id
    })
    const afterUtcMs = Date.now()
    const legacyCreatedRow = await prisma.supportTicket.findUniqueOrThrow({ where: { id: legacyTicketId } })
    expect(legacyCreatedRow.lastVisibleActivityAt.getTime()).toBeGreaterThanOrEqual(beforeUtcMs - 5_000)
    expect(legacyCreatedRow.lastVisibleActivityAt.getTime()).toBeLessThanOrEqual(afterUtcMs + 5_000)

    // 2) Legacy public reply (inserts public message + updates ONLY lastActivityAt) advances lastVisibleActivityAt via trigger.
    const tLegacyReply = new Date('2026-12-20T14:00:00.000Z')
    const tLegacyInternal = new Date('2026-12-20T18:00:00.000Z')
    await prisma.$transaction(async (tx) => {
      await tx.supportTicketMessage.create({
        data: {
          ticketId: tWithInternal.id,
          authorUserId: buyer.user.id,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: '旧服务公开回复',
          createdAt: tLegacyReply,
        },
      })
      await tx.supportTicket.update({
        where: { id: tWithInternal.id },
        data: { lastActivityAt: tLegacyReply },
      })
    })
    const afterLegacyPublic = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tWithInternal.id } })
    expect(afterLegacyPublic.lastVisibleActivityAt.toISOString()).toBe(tLegacyReply.toISOString())

    // 3) Legacy internal note (inserts merchant_internal message + updates ONLY lastActivityAt) NEVER advances lastVisibleActivityAt.
    await prisma.$transaction(async (tx) => {
      await tx.supportTicketMessage.create({
        data: {
          ticketId: tWithInternal.id,
          authorUserId: shop.user.id,
          authorRole: 'merchant',
          senderType: 'human',
          kind: 'message',
          visibility: 'merchant_internal',
          body: '旧服务内部备注',
          createdAt: tLegacyInternal,
        },
      })
      await tx.supportTicket.update({
        where: { id: tWithInternal.id },
        data: { lastActivityAt: tLegacyInternal },
      })
    })
    const afterLegacyInternal = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tWithInternal.id } })
    expect(afterLegacyInternal.lastVisibleActivityAt.toISOString()).toBe(tLegacyReply.toISOString())
    expect(afterLegacyInternal.lastActivityAt.toISOString()).toBe(tLegacyInternal.toISOString())

    // Public order event (appendOrderEventToConversations) bumps lastVisibleActivityAt & appears in lastMessage.
    await prisma.$transaction((tx) => appendOrderEventToConversations(tx, orderId, 'disputed'))
    const afterOrderEvent = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tWithInternal.id } })
    expect(afterOrderEvent.lastVisibleActivityAt.getTime()).toBeGreaterThan(tLegacyReply.getTime())

    // Auto-close cron bumps lastVisibleActivityAt & sets public closed_auto event preview.
    const resolvedAt = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
    await prisma.supportTicket.update({
      where: { id: tWithInternal.id },
      data: { status: 'resolved', resolvedAt },
    })
    const autoCloseNow = new Date(Date.now() + 5_000)
    const closedCount = await closeStaleResolvedTickets(autoCloseNow)
    expect(closedCount).toBe(1)
    const afterAutoClose = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tWithInternal.id } })
    expect(afterAutoClose.lastVisibleActivityAt.toISOString()).toBe(autoCloseNow.toISOString())
    const buyerList = await api.get('/api/support/tickets?status=closed').set(buyer.h).expect(200)
    const autoClosedItem = buyerList.body.items.find((x: { ticketNo: string }) => x.ticketNo === tWithInternal.ticketNo)
    expect(autoClosedItem.lastVisibleActivityAt).toBe(autoCloseNow.toISOString())
    expect(autoClosedItem.lastMessage).toMatchObject({
      kind: 'event',
      author: 'system',
      preview: '已解决后 3 天无回复，工单已自动关闭',
    })
  })

  it('guarantees REPEATABLE READ snapshot consistency under concurrent replies (P1-02) and isolates ordinary pre-sales claim timestamp (P2-01)', async () => {
    await setConfig('notificationEnabled', 1)
    await setConfig('csPreSalesMode', 2)
    await setConfig('csReadReceiptsEnabled', 1)

    const admin = await verifiedSession('im-snap-admin@test.local', 'admin')
    const shopA = await createVerifiedShop('im-snap-shopa@test.local', '快照测试店铺A')
    const shopB = await createVerifiedShop('im-snap-shopb@test.local', '快照测试店铺B')
    const staffA = await addShopStaff(shopA.h, 'im-snap-staffa@test.local')
    const buyer = await verifiedSession('im-snap-buyer@test.local')

    await provisionPreSalesShop(shopA.merchant.id, shopA.user.id, admin.user.id)
    await provisionPreSalesShop(shopB.merchant.id, shopB.user.id, admin.user.id)

    // --- P2-01: ordinary pre-sales claim MUST NOT advance buyer lastVisibleActivityAt or reorder list ---
    const psOlder = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `p201-old-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shopA.merchant.id, body: '较早的售前咨询' })
      .expect(201)
    const psOlderNo = psOlder.body.conversationNo as string
    const psOlderOriginalVisibleAt = psOlder.body.lastVisibleActivityAt as string

    await new Promise((r) => setTimeout(r, 40))

    const psNewer = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `p201-new-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shopB.merchant.id, body: '较新的售前咨询' })
      .expect(201)
    const psNewerNo = psNewer.body.conversationNo as string

    await new Promise((r) => setTimeout(r, 40))

    // Multi-CS P1: activate staffA duty before claiming psOlderNo
    await api.put('/api/merchant-support/duty-status').set(staffA.h).send({ dutyStatus: 'active' }).expect(200)

    // Ordinary staff claim on psOlder writes NO PreSalesMessage -> buyer list order & timestamp MUST NOT change.
    const claimed = await api
      .post(`/api/merchant-support/pre-sales/${psOlderNo}/claim`)
      .set(staffA.h)
      .send({})
      .expect(200)
    expect(claimed.body.receptionStatus).toBe('human_active')
    expect(claimed.body.claimedAt).not.toBeNull()

    const psListAfterClaim = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    expect(psListAfterClaim.body.items.map((x: { conversationNo: string }) => x.conversationNo)).toEqual([
      psNewerNo,
      psOlderNo,
    ])
    const olderAfterClaim = psListAfterClaim.body.items[1]
    expect(olderAfterClaim.lastVisibleActivityAt).toBe(psOlderOriginalVisibleAt)
    expect(olderAfterClaim.lastActivityAt).toBe(psOlderOriginalVisibleAt)
    expect(olderAfterClaim.lastMessage.preview).toBe('较早的售前咨询')

    const psDetailAfterClaim = await api.get(`/api/pre-sales/${psOlderNo}`).set(buyer.h).expect(200)
    expect(psDetailAfterClaim.body.lastVisibleActivityAt).toBe(psOlderOriginalVisibleAt)

    await new Promise((r) => setTimeout(r, 40))

    // Owner takeover DOES append a public `owner_takeover` event -> DOES advance lastVisibleActivityAt & preview.
    await api
      .post(`/api/merchant-support/pre-sales/${psOlderNo}/claim`)
      .set(shopA.h)
      .send({ takeover: true })
      .expect(200)
    const psListAfterTakeover = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    expect(psListAfterTakeover.body.items[0].conversationNo).toBe(psOlderNo)
    expect(new Date(psListAfterTakeover.body.items[0].lastVisibleActivityAt).getTime()).toBeGreaterThan(
      new Date(psOlderOriginalVisibleAt).getTime(),
    )
    expect(psListAfterTakeover.body.items[0].lastMessage).toMatchObject({
      kind: 'event',
      author: 'system',
      preview: '店主已接管该售前会话',
    })

    // --- P1-02: controlled concurrent merchant reply BETWEEN main list query and LATERAL summaries ---
    const { orderId } = await createMerchantOrder(buyer.user.id, shopA.merchant.id, 'SNAP')
    const tkRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `snap-tk-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'delivery')
      .field('body', '并发快照测试初始售后消息')
      .expect(201)
    const snapTicketNo = tkRes.body.ticketNo as string
    const snapTicketOriginalVisibleAt = tkRes.body.lastVisibleActivityAt as string

    const origTx = prisma.$transaction.bind(prisma)
    let injectedSupportReply = false
    const supportSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedSupportReply) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                if (!injectedSupportReply) {
                  injectedSupportReply = true
                  // Commit a real merchant public reply AFTER findMany has already read `status='open'`!
                  await api
                    .post(`/api/merchant-support/tickets/${snapTicketNo}/messages`)
                    .set(shopA.h)
                    .set('Idempotency-Key', `snap-mrep-${randomUUID()}`)
                    .field('body', '并发提交的商家公开回复')
                    .field('internal', 'false')
                    .expect(200)
                }
                return origRaw(...args)
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        return (fnOrOps as (client: unknown) => Promise<unknown>)(wrappedTx)
      }, opts)
    }) as typeof prisma.$transaction)

    const concurrentSupportList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    supportSpy.mockRestore()
    expect(injectedSupportReply).toBe(true)

    // Snapshot MUST be 100% mutually consistent (all pre-reply fields together, ZERO torn read):
    const snapTicketItem = concurrentSupportList.body.items.find(
      (x: { ticketNo: string }) => x.ticketNo === snapTicketNo,
    )
    expect(snapTicketItem.status).toBe('open')
    expect(snapTicketItem.unreadCount).toBe(0)
    expect(snapTicketItem.lastVisibleActivityAt).toBe(snapTicketOriginalVisibleAt)
    expect(snapTicketItem.lastMessage.preview).toBe('并发快照测试初始售后消息')

    // Subsequent read observes the committed merchant reply consistently across all fields:
    const postSupportList = await api.get('/api/support/tickets?status=all').set(buyer.h).expect(200)
    const postTicketItem = postSupportList.body.items.find(
      (x: { ticketNo: string }) => x.ticketNo === snapTicketNo,
    )
    expect(postTicketItem.status).toBe('waiting_requester')
    expect(postTicketItem.unreadCount).toBe(1)
    expect(postTicketItem.lastMessage.preview).toBe('并发提交的商家公开回复')
    expect(new Date(postTicketItem.lastVisibleActivityAt).getTime()).toBeGreaterThan(
      new Date(snapTicketOriginalVisibleAt).getTime(),
    )

    // Same P1-02 controlled concurrent reply check on GET /api/pre-sales!
    const psSnapOriginalVisibleAt = psNewer.body.lastVisibleActivityAt as string
    let injectedPreSalesReply = false
    let preSalesRawCount = 0
    const preSalesSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedPreSalesReply) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                preSalesRawCount += 1
                // Skip the first $queryRaw (readDbClockTimestamp); inject AFTER findMany before unread/summary!
                if (preSalesRawCount === 2 && !injectedPreSalesReply) {
                  injectedPreSalesReply = true
                  await api
                    .post(`/api/merchant-support/pre-sales/${psNewerNo}/messages`)
                    .set(shopB.h)
                    .set('Idempotency-Key', `snap-psrep-${randomUUID()}`)
                    .send({ body: '并发提交的售前商家回复' })
                    .expect(200)
                }
                return origRaw(...args)
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        return (fnOrOps as (client: unknown) => Promise<unknown>)(wrappedTx)
      }, opts)
    }) as typeof prisma.$transaction)

    const concurrentPreSalesList = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    preSalesSpy.mockRestore()
    expect(injectedPreSalesReply).toBe(true)

    const snapPsItem = concurrentPreSalesList.body.items.find(
      (x: { conversationNo: string }) => x.conversationNo === psNewerNo,
    )
    expect(snapPsItem.receptionStatus).toBe('unclaimed')
    expect(snapPsItem.unreadCount).toBe(0)
    expect(snapPsItem.lastVisibleActivityAt).toBe(psSnapOriginalVisibleAt)
    expect(snapPsItem.lastMessage.preview).toBe('较新的售前咨询')

    const postPreSalesList = await api.get('/api/pre-sales?status=all').set(buyer.h).expect(200)
    const postPsItem = postPreSalesList.body.items.find(
      (x: { conversationNo: string }) => x.conversationNo === psNewerNo,
    )
    expect(postPsItem.receptionStatus).toBe('human_active')
    expect(postPsItem.unreadCount).toBe(1)
    expect(postPsItem.lastMessage.preview).toBe('并发提交的售前商家回复')
  })
})
