import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
} from '../modules/legal/documents.js'
import {
  buildInboxPreSalesCandidatesQuery,
  buildInboxSupportCandidatesQuery,
  decodeInboxCursor,
  encodeInboxCursor,
} from '../modules/support/inbox.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled

// Real Prisma query-event collector observing ALL SQL (both ORM calls and $queryRaw).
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

beforeEach(async () => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  config.notificationRealtime.enabled = true
  await setConfig('csPreSalesMode', 2)
  await setConfig('csReadReceiptsEnabled', 1)
  await setConfig('notificationEnabled', 1)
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
      code: `INBOX_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: '统一收件箱测试套餐',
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
  const purchaseOrder = await prisma.customerServicePurchaseOrder.create({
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
      startsAt,
      originalEndsAt: endsAt,
      endsAt,
      includedReplies: 100,
      remainingReplies: 100,
      usedReplies: 0,
    },
  })
  await prisma.merchantCsConfig.upsert({
    where: { merchantId },
    create: {
      merchantId,
      preSalesEnabled: true,
      preSalesAiEnabled: false,
      afterSalesAiEnabled: false,
      aiPaused: false,
    },
    update: {
      preSalesEnabled: true,
      preSalesAiEnabled: false,
      afterSalesAiEnabled: false,
      aiPaused: false,
    },
  })
  return { group, entitlement }
}

async function createMerchantOrder(
  buyerUserId: number,
  merchantId: number,
  options: {
    name?: string
    productNameSnapshot?: string | null
    orderNo?: string
  } = {},
) {
  const productName = options.name ?? `商品-${randomUUID().slice(0, 6)}`
  const product = await createTestProduct(productName, 50, 3, ['k1', 'k2', 'k3'], merchantId)
  const order = await prisma.order.create({
    data: {
      userId: buyerUserId,
      productId: product.id,
      merchantId,
      price: 50,
      status: 'delivered',
      orderNo: options.orderNo ?? `MN20261224-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
      productNameSnapshot:
        options.productNameSnapshot !== undefined ? options.productNameSnapshot : product.name,
    },
  })
  return { product, order }
}

async function createPreSalesViaApi(
  buyerH: Record<string, string>,
  merchantId: number,
  productId: number | undefined,
  body: string,
) {
  const res = await api
    .post('/api/pre-sales')
    .set(buyerH)
    .set('Idempotency-Key', `ps-${randomUUID()}`)
    .send(
      productId !== undefined
        ? {
            sourceType: 'product',
            productId,
            body,
            aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
          }
        : {
            sourceType: 'shop',
            merchantId,
            body,
            aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
          },
    )
    .expect(201)
  return res.body as { conversationNo: string; messages: Array<{ id: number }> }
}

async function createAfterSalesViaApi(
  buyerH: Record<string, string>,
  orderId: number,
  body: string,
) {
  const res = await api
    .post('/api/support/conversations')
    .set(buyerH)
    .set('Idempotency-Key', `as-${randomUUID()}`)
    .field('orderId', String(orderId))
    .field('category', 'delivery')
    .field('body', body)
    .expect(201)
  return res.body as { ticketNo: string; messages: Array<{ id: number }> }
}

async function createPlatformTicketViaApi(
  requesterH: Record<string, string>,
  subject: string,
  body: string,
  options?: { requesterRole?: 'user' | 'merchant'; category?: string; orderId?: number },
) {
  let req = api
    .post('/api/support/tickets')
    .set(requesterH)
    .set('Idempotency-Key', `pt-${randomUUID()}`)
    .field('requesterRole', options?.requesterRole ?? 'user')
    .field('category', options?.category ?? 'other')
    .field('subject', subject)
    .field('body', body)
  if (options?.orderId !== undefined) {
    req = req.field('orderId', String(options.orderId))
  }
  const res = await req.expect(201)
  return res.body as { ticketNo: string; messages: Array<{ id: number }> }
}

function collectPlanNodes(plan: Record<string, unknown>, acc: Array<{ nodeType: string; indexName?: string }> = []) {
  acc.push({
    nodeType: String(plan['Node Type'] ?? ''),
    indexName: typeof plan['Index Name'] === 'string' ? plan['Index Name'] : undefined,
  })
  const children = plan.Plans
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child && typeof child === 'object') {
        collectPlanNodes(child as Record<string, unknown>, acc)
      }
    }
  }
  return acc
}

/**
 * Extract the exact SQL sequence belonging to the single `REPEATABLE READ` inbox transaction.
 * Scoping the strict O(1) equality assertion to the inbox transaction avoids intermittent 1-query
 * jitter from unrelated global 1s-TTL middleware (`refreshOptionalFulfillment` -> `IntegrationConfig`)
 * while still catching any ORM or `$queryRaw` N+1 inside `listUnifiedInbox` AND verifying zero
 * inbox-domain queries escape outside the transaction snapshot.
 */
function extractRepeatableReadTxQueries(queries: readonly string[]): string[] {
  const rrStart = queries.findIndex((q) => /REPEATABLE READ/i.test(q))
  expect(rrStart).toBeGreaterThanOrEqual(0)
  expect(queries.slice(rrStart + 1).some((q) => /REPEATABLE READ/i.test(q))).toBe(false)
  const commitIdx = queries.findIndex((q, idx) => idx > rrStart && /^\s*COMMIT\b/i.test(q))
  expect(commitIdx).toBeGreaterThan(rrStart)
  const outsideTx = [...queries.slice(0, rrStart), ...queries.slice(commitIdx + 1)]
  expect(
    outsideTx.some((q) =>
      /SupportTicket|PreSalesConversation|PreSalesMessage|ConversationReadState|ConversationReceiptState/i.test(q),
    ),
  ).toBe(false)
  return queries.slice(rrStart, commitIdx + 1)
}

describe('Phase 2 · PR 4 — Unified Multi-Channel Inbox API (GET /api/support/inbox)', () => {
  it('enforces auth, banned-user guard, cross-user isolation, and hides shop customer threads from merchant buyer inbox', async () => {
    const admin = await verifiedSession('inbox-iso-admin@test.local', 'admin')
    const shop = await createVerifiedShop('inbox-iso-shop@test.local', '孤岛测试商店')
    const buyerA = await verifiedSession('inbox-iso-buyer-a@test.local')
    const buyerB = await verifiedSession('inbox-iso-buyer-b@test.local')
    const bannedUser = await verifiedSession('inbox-iso-banned@test.local')

    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const product = await createTestProduct('隔离测试商品', 50, 3, ['k1', 'k2', 'k3'], shop.merchant.id)
    const { order } = await createMerchantOrder(buyerA.user.id, shop.merchant.id, { name: '隔离售后商品' })

    const ps = await createPreSalesViaApi(buyerA.h, shop.merchant.id, product.id, '售前隔离消息')
    const asTicket = await createAfterSalesViaApi(buyerA.h, order.id, '售后隔离消息')
    const pt = await createPlatformTicketViaApi(buyerA.h, '平台隔离工单', '平台隔离正文')

    // Merchant owner files a platform ticket as requesterRole='merchant' (DB stores merchantId!).
    const merchantPlatformTicket = await createPlatformTicketViaApi(
      shop.h,
      '商家结算平台工单',
      '商家自己提给平台的工单正文',
      { requesterRole: 'merchant', category: 'settlement' },
    )

    // Unauthenticated -> 401
    await api.get('/api/support/inbox').expect(401)

    // Banned user -> 403
    await prisma.accountBan.create({
      data: {
        userId: bannedUser.user.id,
        reasonCode: 'abuse',
        createdByUserId: admin.user.id,
      },
    })
    await api.get('/api/support/inbox').set(bannedUser.h).expect(403)

    // Buyer B sees zero of Buyer A's items
    const bRes = await api.get('/api/support/inbox').set(buyerB.h).expect(200)
    expect(bRes.body.items).toEqual([])
    expect(bRes.body.hasMore).toBe(false)
    expect(bRes.body.nextCursor).toBeNull()
    expect(bRes.body.unreadSummary).toEqual({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })

    // Buyer A sees strictly their 3 items
    const aRes = await api.get('/api/support/inbox').set(buyerA.h).expect(200)
    expect(aRes.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [ps.conversationNo, asTicket.ticketNo, pt.ticketNo].sort(),
    )

    // Merchant owner's buyer inbox NEVER shows Buyer A's pre-sales or after-sales threads;
    // it shows ONLY the platform ticket filed by the merchant owner, with merchantId/merchantName hidden!
    const shopInbox = await api.get('/api/support/inbox').set(shop.h).expect(200)
    expect(shopInbox.body.items).toHaveLength(1)
    expect(shopInbox.body.items[0]).toMatchObject({
      channel: 'platform',
      businessNo: merchantPlatformTicket.ticketNo,
      routePath: `/support/${merchantPlatformTicket.ticketNo}`,
      title: '商家结算平台工单',
      subtitle: '平台工单 · 商家身份',
      merchantId: null,
      merchantName: null,
      merchantAvatarUrl: null,
      requesterRole: 'merchant',
      readByCounterparty: null,
    })
  })

  it('merges cross-table rows in deterministic (lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC) order with zero duplicates or skips across exact timestamp ties', async () => {
    const admin = await verifiedSession('inbox-tie-admin@test.local', 'admin')
    const shop1 = await createVerifiedShop('inbox-tie-shop1@test.local', '并列测试店甲')
    const shop2 = await createVerifiedShop('inbox-tie-shop2@test.local', '并列测试店乙')
    const shop3 = await createVerifiedShop('inbox-tie-shop3@test.local', '并列测试店丙')
    const buyer = await verifiedSession('inbox-tie-buyer@test.local')

    await provisionPreSalesShop(shop1.merchant.id, shop1.user.id, admin.user.id)
    await provisionPreSalesShop(shop2.merchant.id, shop2.user.id, admin.user.id)
    await provisionPreSalesShop(shop3.merchant.id, shop3.user.id, admin.user.id)

    const { order: order1 } = await createMerchantOrder(buyer.user.id, shop1.merchant.id, { name: '并列商品1' })
    const { order: order2 } = await createMerchantOrder(buyer.user.id, shop2.merchant.id, { name: '并列商品2' })

    // Create 3 pre-sales + 4 support tickets (2 after-sales + 2 platform) = 7 total items.
    const ps1 = await createPreSalesViaApi(buyer.h, shop1.merchant.id, undefined, '售前1')
    const ps2 = await createPreSalesViaApi(buyer.h, shop2.merchant.id, undefined, '售前2')
    const ps3 = await createPreSalesViaApi(buyer.h, shop3.merchant.id, undefined, '售前3')
    const as1 = await createAfterSalesViaApi(buyer.h, order1.id, '售后1')
    const as2 = await createAfterSalesViaApi(buyer.h, order2.id, '售后2')
    const pt1 = await createPlatformTicketViaApi(buyer.h, '平台1', '平台正文1')
    const pt2 = await createPlatformTicketViaApi(buyer.h, '平台2', '平台正文2')

    const psRows = await prisma.preSalesConversation.findMany({
      where: { conversationNo: { in: [ps1.conversationNo, ps2.conversationNo, ps3.conversationNo] } },
      orderBy: { id: 'asc' },
    })
    const stRows = await prisma.supportTicket.findMany({
      where: { ticketNo: { in: [as1.ticketNo, as2.ticketNo, pt1.ticketNo, pt2.ticketNo] } },
      orderBy: { id: 'asc' },
    })
    expect(psRows).toHaveLength(3)
    expect(stRows).toHaveLength(4)

    const tNewest = new Date('2026-12-24T02:00:00.001Z')
    const tTie = new Date('2026-12-24T02:00:00.000Z')
    const tOlderTie = new Date('2026-12-24T01:59:59.999Z')

    // Assign exact millisecond timestamps:
    // - tNewest: stRows[0]
    // - tTie (4-way cross-table tie!): stRows[2] (high id), stRows[1] (low id), psRows[1] (high id), psRows[0] (low id)
    // - tOlderTie (2-way cross-table tie!): stRows[3], psRows[2]
    await prisma.supportTicket.update({ where: { id: stRows[0].id }, data: { lastVisibleActivityAt: tNewest } })
    await prisma.supportTicket.update({ where: { id: stRows[1].id }, data: { lastVisibleActivityAt: tTie } })
    await prisma.supportTicket.update({ where: { id: stRows[2].id }, data: { lastVisibleActivityAt: tTie } })
    await prisma.supportTicket.update({ where: { id: stRows[3].id }, data: { lastVisibleActivityAt: tOlderTie } })
    await prisma.preSalesConversation.update({ where: { id: psRows[0].id }, data: { lastActivityAt: tTie } })
    await prisma.preSalesConversation.update({ where: { id: psRows[1].id }, data: { lastActivityAt: tTie } })
    await prisma.preSalesConversation.update({ where: { id: psRows[2].id }, data: { lastActivityAt: tOlderTie } })

    const expectedOrder = [
      `support:${stRows[0].id}`,
      `support:${stRows[2].id}`,
      `support:${stRows[1].id}`,
      `pre_sales:${psRows[1].id}`,
      `pre_sales:${psRows[0].id}`,
      `support:${stRows[3].id}`,
      `pre_sales:${psRows[2].id}`,
    ]

    for (const limit of [1, 2, 3, 4, 7, 20]) {
      const collected: string[] = []
      let cursor: string | null = null
      let pages = 0
      while (true) {
        pages += 1
        expect(pages).toBeLessThanOrEqual(10)
        const query: string = cursor
          ? `/api/support/inbox?limit=${limit}&cursor=${encodeURIComponent(cursor)}`
          : `/api/support/inbox?limit=${limit}`
        const res = await api.get(query).set(buyer.h).expect(200)
        expect(res.body.items.length).toBeLessThanOrEqual(limit)
        for (const item of res.body.items) {
          collected.push(item.key)
        }
        if (res.body.hasMore) {
          expect(typeof res.body.nextCursor).toBe('string')
          cursor = res.body.nextCursor
        } else {
          expect(res.body.nextCursor).toBeNull()
          break
        }
      }
      expect(collected).toEqual(expectedOrder)
    }

    // Cross-channel cursor continuity:
    // 1) Cursor pointing to `(tTie, 'support', stRows[1].id)` passed to `channel=pre_sales` MUST still include BOTH pre_sales rows at `tTie` plus `tOlderTie`!
    const supportTieCursor = encodeInboxCursor({
      lastVisibleActivityAt: tTie,
      sourceType: 'support',
      sourceId: stRows[1].id,
    })
    const crossPreSales = await api
      .get(`/api/support/inbox?channel=pre_sales&cursor=${encodeURIComponent(supportTieCursor)}`)
      .set(buyer.h)
      .expect(200)
    expect(crossPreSales.body.items.map((i: { key: string }) => i.key)).toEqual([
      `pre_sales:${psRows[1].id}`,
      `pre_sales:${psRows[0].id}`,
      `pre_sales:${psRows[2].id}`,
    ])

    // 2) Cursor pointing to `(tTie, 'pre_sales', psRows[1].id)` passed to `channel=all` MUST exclude all support rows at `tTie`!
    const preSalesTieCursor = encodeInboxCursor({
      lastVisibleActivityAt: tTie,
      sourceType: 'pre_sales',
      sourceId: psRows[1].id,
    })
    const afterPreSalesTie = await api
      .get(`/api/support/inbox?cursor=${encodeURIComponent(preSalesTieCursor)}`)
      .set(buyer.h)
      .expect(200)
    expect(afterPreSalesTie.body.items.map((i: { key: string }) => i.key)).toEqual([
      `pre_sales:${psRows[0].id}`,
      `support:${stRows[3].id}`,
      `pre_sales:${psRows[2].id}`,
    ])
  })

  it('strictly validates query parameters and opaque cursors (rejects malformed, out-of-range, and non-canonical inputs with 400)', async () => {
    const buyer = await verifiedSession('inbox-val-buyer@test.local')
    await createPlatformTicketViaApi(buyer.h, '参数校验工单', '参数校验正文')

    // Invalid query enums / numbers / booleans / length
    for (const qs of [
      'channel=merchant',
      'channel=invalid',
      'status=open',
      'unreadOnly=1',
      'unreadOnly=yes',
      'unreadOnly=foo',
      'unreadOnly=',
      'limit=0',
      'limit=51',
      'limit=-1',
      'limit=1.5',
      'limit=1e1',
      'limit=abc',
      'limit=',
      `q=${'a'.repeat(101)}`,
      `q=${encodeURIComponent(' '.repeat(201))}`,
      'q=%00',
      'q=probe%00one',
      'q=%20%00%20',
      'q=a&q=b',
      'cursor=',
    ]) {
      await api.get(`/api/support/inbox?${qs}`).set(buyer.h).expect(400)
    }

    // Whitespace-only `q` is treated as no search filter and returns all items.
    const wsRes = await api.get(`/api/support/inbox?q=${encodeURIComponent('   ')}`).set(buyer.h).expect(200)
    expect(wsRes.body.items).toHaveLength(1)

    // Invalid cursors
    const encodeRaw = (obj: unknown) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
    const validCursor = encodeInboxCursor({
      lastVisibleActivityAt: new Date('2026-12-24T00:00:00.000Z'),
      sourceType: 'support',
      sourceId: 42,
    })
    expect(decodeInboxCursor(validCursor)).toEqual({
      v: 1,
      ts: '2026-12-24T00:00:00.000Z',
      t: 'support',
      id: 42,
    })

    const badCursors = [
      'not-json-at-all',
      'abc+def/==',
      `${validCursor}=`,
      ` ${validCursor} `,
      // Non-canonical trailing bits in base64url (last char flipped to set ignored bit)
      'e30B',
      encodeRaw({ v: 2, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: 1 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'merchant', id: 1 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00Z', t: 'support', id: 1 }),
      encodeRaw({ v: 1, ts: '2026-02-31T00:00:00.000Z', t: 'support', id: 1 }),
      encodeRaw({ v: 1, ts: '1969-12-31T23:59:59.000Z', t: 'support', id: 1 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: 0 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: -5 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: 1.5 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: 2_147_483_648 }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: '1' }),
      encodeRaw({ v: 1, ts: '2026-12-24T00:00:00.000Z', t: 'support', id: 1, extra: true }),
    ]
    for (const bad of badCursors) {
      await api.get(`/api/support/inbox?cursor=${encodeURIComponent(bad)}`).set(buyer.h).expect(400)
    }
  })

  it('filters by channel, status (including logically-closed and grace pre-sales before cron), and unreadOnly deep pagination without short pages', async () => {
    const admin = await verifiedSession('inbox-flt-admin@test.local', 'admin')
    const shopActive = await createVerifiedShop('inbox-flt-shop1@test.local', '活跃店铺')
    const shopGrace = await createVerifiedShop('inbox-flt-shop2@test.local', '宽限期店铺')
    const shopExpired = await createVerifiedShop('inbox-flt-shop3@test.local', '已过期未归档店铺')
    const buyer = await verifiedSession('inbox-flt-buyer@test.local')

    await provisionPreSalesShop(shopActive.merchant.id, shopActive.user.id, admin.user.id)
    const graceProv = await provisionPreSalesShop(shopGrace.merchant.id, shopGrace.user.id, admin.user.id)
    const expiredProv = await provisionPreSalesShop(shopExpired.merchant.id, shopExpired.user.id, admin.user.id)

    const { order: orderOpen } = await createMerchantOrder(buyer.user.id, shopActive.merchant.id, { name: '进行中售后品' })
    const { order: orderInternalOnly } = await createMerchantOrder(buyer.user.id, shopActive.merchant.id, { name: '仅内部备注售后品' })
    const { order: orderClosed } = await createMerchantOrder(buyer.user.id, shopActive.merchant.id, { name: '已关闭售后品' })

    const psActive = await createPreSalesViaApi(buyer.h, shopActive.merchant.id, undefined, '活跃售前')
    const psGrace = await createPreSalesViaApi(buyer.h, shopGrace.merchant.id, undefined, '宽限售前')
    const psLogicallyClosed = await createPreSalesViaApi(buyer.h, shopExpired.merchant.id, undefined, '逻辑已关闭售前')
    const asActive = await createAfterSalesViaApi(buyer.h, orderOpen.id, '进行中售后')
    const asInternalOnly = await createAfterSalesViaApi(buyer.h, orderInternalOnly.id, '仅内部备注售后')
    const asClosed = await createAfterSalesViaApi(buyer.h, orderClosed.id, '准备关闭售后')
    const ptOpen = await createPlatformTicketViaApi(buyer.h, '进行中平台工单', '平台内容')
    const ptClosed = await createPlatformTicketViaApi(buyer.h, '已撤回平台工单', '平台撤回内容')

    // Put shopGrace into logical grace (entitlement ended 2 days ago -> grace still has ~5 days left; stored status stays 'open').
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    const graceStart = new Date(twoDaysAgo.getTime() - 30 * 24 * 60 * 60 * 1000)
    await prisma.customerServiceEntitlement.update({
      where: { id: graceProv.entitlement.id },
      data: { startsAt: graceStart, endsAt: twoDaysAgo, originalEndsAt: twoDaysAgo },
    })

    // Put shopExpired into logical closed (entitlement ended 10 days ago -> 7-day grace expired 3 days ago; stored status STILL 'open'!).
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    const expiredStart = new Date(tenDaysAgo.getTime() - 30 * 24 * 60 * 60 * 1000)
    await prisma.customerServiceEntitlement.update({
      where: { id: expiredProv.entitlement.id },
      data: { startsAt: expiredStart, endsAt: tenDaysAgo, originalEndsAt: tenDaysAgo },
    })

    // Close asClosed (merchant close) and ptClosed (buyer withdraw)
    await api
      .post(`/api/merchant-support/tickets/${asClosed.ticketNo}/close`)
      .set(shopActive.h)
      .set('Idempotency-Key', `m-close-${randomUUID()}`)
      .send({ reason: '测试关闭售后' })
      .expect(200)
    await api.post(`/api/support/tickets/${ptClosed.ticketNo}/withdraw`).set(buyer.h).expect(200)

    // Channel filters
    const chPreSales = await api.get('/api/support/inbox?channel=pre_sales').set(buyer.h).expect(200)
    expect(chPreSales.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [psActive.conversationNo, psGrace.conversationNo, psLogicallyClosed.conversationNo].sort(),
    )
    const logicalClosedItem = chPreSales.body.items.find(
      (i: { businessNo: string }) => i.businessNo === psLogicallyClosed.conversationNo,
    )
    const graceItem = chPreSales.body.items.find(
      (i: { businessNo: string }) => i.businessNo === psGrace.conversationNo,
    )
    expect(logicalClosedItem.status).toBe('closed')
    expect(graceItem.status).toBe('grace')
    expect(graceItem.graceCloseAt).not.toBeNull()

    const chAfterSales = await api.get('/api/support/inbox?channel=after_sales').set(buyer.h).expect(200)
    expect(chAfterSales.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [asActive.ticketNo, asInternalOnly.ticketNo, asClosed.ticketNo].sort(),
    )

    const chPlatform = await api.get('/api/support/inbox?channel=platform').set(buyer.h).expect(200)
    expect(chPlatform.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [ptOpen.ticketNo, ptClosed.ticketNo].sort(),
    )

    // Status=active MUST include psGrace and EXCLUDE psLogicallyClosed, asClosed, ptClosed!
    const activeRes = await api.get('/api/support/inbox?status=active').set(buyer.h).expect(200)
    expect(activeRes.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [psActive.conversationNo, psGrace.conversationNo, asActive.ticketNo, asInternalOnly.ticketNo, ptOpen.ticketNo].sort(),
    )

    // Status=closed MUST include psLogicallyClosed (even though stored status='open'!), asClosed, ptClosed!
    const closedRes = await api.get('/api/support/inbox?status=closed').set(buyer.h).expect(200)
    expect(closedRes.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [psLogicallyClosed.conversationNo, asClosed.ticketNo, ptClosed.ticketNo].sort(),
    )
    // Also verify channel=pre_sales&status=closed specifically when ONLY logically-closed exists (0 stored closed rows)
    const closedPreSalesOnly = await api
      .get('/api/support/inbox?channel=pre_sales&status=closed')
      .set(buyer.h)
      .expect(200)
    expect(closedPreSalesOnly.body.items.map((i: { businessNo: string }) => i.businessNo)).toEqual([
      psLogicallyClosed.conversationNo,
    ])

    // UnreadOnly deep pagination:
    // Make the 3 OLDER threads unread (merchant/admin public replies), while keeping newer threads READ
    // (including a merchant_internal note on asClosed — must NOT count as unread!).
    await api
      .post(`/api/merchant-support/pre-sales/${psActive.conversationNo}/messages`)
      .set(shopActive.h)
      .set('Idempotency-Key', `m-ps-${randomUUID()}`)
      .send({ body: '商家售前回复1' })
      .expect(200)
    await api
      .post(`/api/merchant-support/tickets/${asActive.ticketNo}/messages`)
      .set(shopActive.h)
      .set('Idempotency-Key', `m-as-${randomUUID()}`)
      .field('body', '商家售后公开回复')
      .field('internal', 'false')
      .expect(200)
    await api
      .post(`/api/admin/support-tickets/${ptOpen.ticketNo}/messages`)
      .set(admin.h)
      .set('Idempotency-Key', `a-pt-${randomUUID()}`)
      .field('body', '平台客服公开回复')
      .field('internal', 'false')
      .expect(200)
    // Internal note on an OPEN otherwise-read ticket (must NOT trigger unread!)
    await api
      .post(`/api/merchant-support/tickets/${asInternalOnly.ticketNo}/messages`)
      .set(shopActive.h)
      .set('Idempotency-Key', `m-int-${randomUUID()}`)
      .field('body', '商家内部备注不应触发未读')
      .field('internal', 'true')
      .expect(200)

    // Push the 5 READ threads strictly ahead of the maximum actual unread activity timestamp
    // (derived dynamically rather than a fixed future calendar date so the test never expires).
    const [unreadPsRow, unreadAsRow, unreadPtRow] = await Promise.all([
      prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: psActive.conversationNo }, select: { lastActivityAt: true } }),
      prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: asActive.ticketNo }, select: { lastVisibleActivityAt: true } }),
      prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: ptOpen.ticketNo }, select: { lastVisibleActivityAt: true } }),
    ])
    const maxUnreadMs = Math.max(
      unreadPsRow.lastActivityAt.getTime(),
      unreadAsRow.lastVisibleActivityAt.getTime(),
      unreadPtRow.lastVisibleActivityAt.getTime(),
      Date.now(),
    )
    const tAheadOfUnread = new Date(maxUnreadMs + 60_000)
    await prisma.preSalesConversation.update({ where: { conversationNo: psGrace.conversationNo }, data: { lastActivityAt: tAheadOfUnread } })
    await prisma.preSalesConversation.update({ where: { conversationNo: psLogicallyClosed.conversationNo }, data: { lastActivityAt: tAheadOfUnread } })
    await prisma.supportTicket.update({ where: { ticketNo: asInternalOnly.ticketNo }, data: { lastVisibleActivityAt: tAheadOfUnread } })
    await prisma.supportTicket.update({ where: { ticketNo: asClosed.ticketNo }, data: { lastVisibleActivityAt: tAheadOfUnread } })
    await prisma.supportTicket.update({ where: { ticketNo: ptClosed.ticketNo }, data: { lastVisibleActivityAt: tAheadOfUnread } })

    // Precondition proof: unfiltered page 1 (`limit=2`) MUST contain strictly read items (`unreadCount === 0`),
    // ensuring `unreadOnly=true` must filter in SQL before candidate truncation rather than post-filtering page 1.
    const unfilteredP1 = await api.get('/api/support/inbox?limit=2').set(buyer.h).expect(200)
    expect(unfilteredP1.body.items).toHaveLength(2)
    expect(unfilteredP1.body.items.map((i: { unreadCount: number }) => i.unreadCount)).toEqual([0, 0])

    const unreadP1 = await api.get('/api/support/inbox?unreadOnly=true&limit=2').set(buyer.h).expect(200)
    expect(unreadP1.body.items).toHaveLength(2)
    expect(unreadP1.body.hasMore).toBe(true)
    expect(unreadP1.body.nextCursor).not.toBeNull()
    expect(unreadP1.body.unreadSummary).toEqual({
      preSalesUnread: 1,
      afterSalesUnread: 1,
      platformTicketUnread: 1,
      totalUnread: 3,
    })

    const unreadP2 = await api
      .get(`/api/support/inbox?unreadOnly=true&limit=2&cursor=${encodeURIComponent(unreadP1.body.nextCursor)}`)
      .set(buyer.h)
      .expect(200)
    expect(unreadP2.body.items).toHaveLength(1)
    expect(unreadP2.body.hasMore).toBe(false)
    expect(unreadP2.body.nextCursor).toBeNull()
    const allUnreadNos = [...unreadP1.body.items, ...unreadP2.body.items].map(
      (i: { businessNo: string; unreadCount: number }) => {
        expect(i.unreadCount).toBeGreaterThan(0)
        return i.businessNo
      },
    )
    expect(allUnreadNos.sort()).toEqual([psActive.conversationNo, asActive.ticketNo, ptOpen.ticketNo].sort())

    // Filtering by channel=platform still returns full cross-channel unreadSummary matching /unread-summary!
    const unreadSummaryEndpoint = await api.get('/api/support/unread-summary').set(buyer.h).expect(200)
    const filteredPlatform = await api.get('/api/support/inbox?channel=platform').set(buyer.h).expect(200)
    expect(filteredPlatform.body.unreadSummary).toEqual(unreadSummaryEndpoint.body)

    // Marking one unread ticket read removes it from unreadOnly=true immediately
    const ptDetail = await api.get(`/api/support/tickets/${ptOpen.ticketNo}`).set(buyer.h).expect(200)
    const maxPtMsgId = ptDetail.body.messages[ptDetail.body.messages.length - 1].id
    await api
      .post(`/api/support/tickets/${ptOpen.ticketNo}/read`)
      .set(buyer.h)
      .send({ lastReadMessageId: maxPtMsgId })
      .expect(200)
    const unreadAfterRead = await api.get('/api/support/inbox?unreadOnly=true').set(buyer.h).expect(200)
    expect(unreadAfterRead.body.items.map((i: { businessNo: string }) => i.businessNo).sort()).toEqual(
      [psActive.conversationNo, asActive.ticketNo].sort(),
    )
    expect(unreadAfterRead.body.unreadSummary).toEqual({
      preSalesUnread: 1,
      afterSalesUnread: 1,
      platformTicketUnread: 0,
      totalUnread: 2,
    })
  })

  it('searches strictly on business fields with LIKE wildcard escaping, order snapshot priority, and zero message-body or hidden-merchant leakage', async () => {
    const admin = await verifiedSession('inbox-q-admin@test.local', 'admin')
    const shopAlpha = await createVerifiedShop('inbox-q-alpha@test.local', 'AlphaStar 旗舰店')
    const shopBeta = await createVerifiedShop('inbox-q-beta@test.local', 'Beta_50%\\特殊店')
    const buyer = await verifiedSession('inbox-q-buyer@test.local')

    await provisionPreSalesShop(shopAlpha.merchant.id, shopAlpha.user.id, admin.user.id)
    await provisionPreSalesShop(shopBeta.merchant.id, shopBeta.user.id, admin.user.id)

    const initialProd = await createTestProduct('初始云主机套餐', 100, 3, ['k1', 'k2', 'k3'], shopAlpha.merchant.id)
    const switchedProd = await createTestProduct('切换后GPU算力包', 200, 3, ['k1', 'k2', 'k3'], shopAlpha.merchant.id)

    const psAlpha = await createPreSalesViaApi(
      buyer.h,
      shopAlpha.merchant.id,
      initialProd.id,
      'SECRET_PRESALES_BODY_TOKEN_999',
    )
    // Switch context product so initialProduct !== sourceProduct
    await api
      .post(`/api/pre-sales/${psAlpha.conversationNo}/context-product`)
      .set(buyer.h)
      .set('Idempotency-Key', `ctx-${randomUUID()}`)
      .send({ productId: switchedProd.id })
      .expect(200)

    // Order with frozen snapshot (then rename live Product to ensure snapshot is authoritative!)
    const snapOrder = await createMerchantOrder(buyer.user.id, shopAlpha.merchant.id, {
      name: '下单时冻结商品名',
      productNameSnapshot: '下单时冻结商品名',
      orderNo: 'MNORD-SEARCH-SNAP-01',
    })
    await prisma.product.update({
      where: { id: snapOrder.product.id },
      data: { name: '改名后的新商品名SHOULD_NOT_MATCH' },
    })
    const asSnap = await createAfterSalesViaApi(buyer.h, snapOrder.order.id, 'SECRET_AFTERSALES_BODY_TOKEN_888')

    // Legacy order with productNameSnapshot = null -> falls back to Product.name
    const legacyOrder = await createMerchantOrder(buyer.user.id, shopBeta.merchant.id, {
      name: '历史回退商品名LEGACY',
      productNameSnapshot: null,
      orderNo: 'MNORD-SEARCH-LEG-02',
    })
    const asLegacy = await createAfterSalesViaApi(buyer.h, legacyOrder.order.id, '普通售后消息')

    // Merchant internal note with unique secret token
    await api
      .post(`/api/merchant-support/tickets/${asSnap.ticketNo}/messages`)
      .set(shopAlpha.h)
      .set('Idempotency-Key', `q-int-${randomUUID()}`)
      .field('body', 'SECRET_INTERNAL_NOTE_TOKEN_777')
      .field('internal', 'true')
      .expect(200)

    // Platform ticket with literal % / _ / \ in subject
    const ptWild = await createPlatformTicketViaApi(
      buyer.h,
      '折扣100%_测试\\工单',
      'SECRET_PLATFORM_BODY_TOKEN_666',
    )

    // Merchant owner's own platform ticket (channel='platform', merchantId = shopAlpha.merchant.id)
    const merchantOwnPlatform = await createPlatformTicketViaApi(
      shopAlpha.h,
      '纯平台结算咨询',
      '普通正文',
      { requesterRole: 'merchant', category: 'settlement' },
    )

    const searchNos = async (h: Record<string, string>, q: string) => {
      const res = await api
        .get(`/api/support/inbox?q=${encodeURIComponent(q)}`)
        .set(h)
        .expect(200)
      return res.body.items.map((i: { businessNo: string }) => i.businessNo).sort()
    }

    // 1) Case-insensitive shop name search matches pre-sales + after-sales of AlphaStar
    expect(await searchNos(buyer.h, 'alphastar')).toEqual([asSnap.ticketNo, psAlpha.conversationNo].sort())

    // 2) Pre-sales matches BOTH sourceProduct.name and initialProduct.name
    expect(await searchNos(buyer.h, '初始云主机')).toEqual([psAlpha.conversationNo])
    expect(await searchNos(buyer.h, 'GPU算力包')).toEqual([psAlpha.conversationNo])

    // 3) After-sales matches orderNo, frozen productNameSnapshot (NOT renamed Product.name!), and legacy fallback
    expect(await searchNos(buyer.h, 'MNORD-SEARCH-SNAP-01')).toEqual([asSnap.ticketNo])
    expect(await searchNos(buyer.h, '下单时冻结商品名')).toEqual([asSnap.ticketNo])
    expect(await searchNos(buyer.h, 'SHOULD_NOT_MATCH')).toEqual([])
    expect(await searchNos(buyer.h, '历史回退商品名LEGACY')).toEqual([asLegacy.ticketNo])

    // 4) Matches ticketNo and conversationNo
    expect(await searchNos(buyer.h, psAlpha.conversationNo)).toEqual([psAlpha.conversationNo])
    expect(await searchNos(buyer.h, ptWild.ticketNo)).toEqual([ptWild.ticketNo])

    // 5) Literal LIKE wildcards (%, _, \) are escaped — MUST NOT act as wildcards matching all rows!
    expect(await searchNos(buyer.h, '100%_')).toEqual([ptWild.ticketNo])
    expect(await searchNos(buyer.h, '50%\\特殊')).toEqual([asLegacy.ticketNo])
    expect(await searchNos(buyer.h, '%')).toEqual([asLegacy.ticketNo, ptWild.ticketNo].sort())

    // 6) NEVER matches message bodies or internal notes!
    expect(await searchNos(buyer.h, 'SECRET_PRESALES_BODY_TOKEN_999')).toEqual([])
    expect(await searchNos(buyer.h, 'SECRET_AFTERSALES_BODY_TOKEN_888')).toEqual([])
    expect(await searchNos(buyer.h, 'SECRET_INTERNAL_NOTE_TOKEN_777')).toEqual([])
    expect(await searchNos(buyer.h, 'SECRET_PLATFORM_BODY_TOKEN_666')).toEqual([])

    // 7) NEVER matches hidden Merchant.name on a merchant-requester `channel='platform'` ticket!
    expect(await searchNos(shopAlpha.h, 'AlphaStar')).toEqual([])
    expect(await searchNos(shopAlpha.h, '纯平台结算咨询')).toEqual([merchantOwnPlatform.ticketNo])

    // 8) Search results paginate cleanly with limit=1
    const p1 = await api
      .get(`/api/support/inbox?q=${encodeURIComponent('alphastar')}&limit=1`)
      .set(buyer.h)
      .expect(200)
    expect(p1.body.items).toHaveLength(1)
    expect(p1.body.hasMore).toBe(true)
    const p2 = await api
      .get(`/api/support/inbox?q=${encodeURIComponent('alphastar')}&limit=1&cursor=${encodeURIComponent(p1.body.nextCursor)}`)
      .set(buyer.h)
      .expect(200)
    expect(p2.body.items).toHaveLength(1)
    expect(p2.body.hasMore).toBe(false)
    expect([p1.body.items[0].businessNo, p2.body.items[0].businessNo].sort()).toEqual(
      [asSnap.ticketNo, psAlpha.conversationNo].sort(),
    )
  })

  it('isolates internal notes & admin triage, reflects readByCounterparty & kill-switch, and maintains REPEATABLE READ snapshot consistency + non-UTC TZ parity', async () => {
    const admin = await verifiedSession('inbox-rr-admin@test.local', 'admin')
    const shop = await createVerifiedShop('inbox-rr-shop@test.local', '快照一致性商店')
    const buyer = await verifiedSession('inbox-rr-buyer@test.local')

    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const { order } = await createMerchantOrder(buyer.user.id, shop.merchant.id, { name: '快照测试商品' })

    const ps = await createPreSalesViaApi(buyer.h, shop.merchant.id, undefined, '售前买家首条消息')
    const asTicket = await createAfterSalesViaApi(buyer.h, order.id, '售后买家首条消息')
    const pt = await createPlatformTicketViaApi(buyer.h, '平台工单无回执', '平台首条消息')

    const psMsgId = ps.messages[ps.messages.length - 1].id
    const asMsgId = asTicket.messages[asTicket.messages.length - 1].id

    // Ensure timestamps are post-cutoff so read receipts are eligible.
    const postCutoff = new Date(Math.max(Date.now(), CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.getTime() + 60_000))
    await prisma.preSalesMessage.update({ where: { id: psMsgId }, data: { createdAt: postCutoff } })
    await prisma.supportTicketMessage.update({ where: { id: asMsgId }, data: { createdAt: postCutoff } })
    const beforeAsRow = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: asTicket.ticketNo } })

    // Merchant internal note + admin triage priority/assignee MUST NOT change lastVisibleActivityAt or lastMessage preview
    await api
      .post(`/api/merchant-support/tickets/${asTicket.ticketNo}/messages`)
      .set(shop.h)
      .set('Idempotency-Key', `rr-int-${randomUUID()}`)
      .field('body', '绝对保密的内部备注')
      .field('internal', 'true')
      .expect(200)
    await api
      .post(`/api/admin/support-tickets/${pt.ticketNo}/priority`)
      .set(admin.h)
      .set('Idempotency-Key', `adm-prio-${randomUUID()}`)
      .send({ priority: 'high' })
      .expect(200)

    // Advance public read receipts on pre-sales & after-sales (passing live publicReceiptEpoch)
    await setConfig('csReadReceiptsEnabled', 1)
    const psMerchantDetail = await api.get(`/api/merchant-support/pre-sales/${ps.conversationNo}`).set(shop.h).expect(200)
    const asMerchantDetail = await api.get(`/api/merchant-support/tickets/${asTicket.ticketNo}`).set(shop.h).expect(200)
    await api
      .post(`/api/merchant-support/pre-sales/${ps.conversationNo}/read`)
      .set(shop.h)
      .send({
        lastReadMessageId: psMsgId,
        publicReceiptMessageId: psMsgId,
        publicReceiptEpoch: psMerchantDetail.body.viewerAccess.publicReceiptEpoch,
      })
      .expect(200)
    await api
      .post(`/api/merchant-support/tickets/${asTicket.ticketNo}/read`)
      .set(shop.h)
      .send({
        lastReadMessageId: asMsgId,
        publicReceiptMessageId: asMsgId,
        publicReceiptEpoch: asMerchantDetail.body.viewerAccess.publicReceiptEpoch,
      })
      .expect(200)

    const withReceipts = await api.get('/api/support/inbox').set(buyer.h).expect(200)
    const psItem = withReceipts.body.items.find((i: { businessNo: string }) => i.businessNo === ps.conversationNo)
    const asItem = withReceipts.body.items.find((i: { businessNo: string }) => i.businessNo === asTicket.ticketNo)
    const ptItem = withReceipts.body.items.find((i: { businessNo: string }) => i.businessNo === pt.ticketNo)

    expect(psItem.readByCounterparty).toBe(true)
    expect(asItem.readByCounterparty).toBe(true)
    expect(ptItem.readByCounterparty).toBeNull()
    expect(asItem.lastMessage.preview).toBe('售后买家首条消息')
    expect(new Date(asItem.lastVisibleActivityAt).toISOString()).toBe(beforeAsRow.lastVisibleActivityAt.toISOString())

    // Kill-switch OFF -> readByCounterparty immediately becomes null on all rows
    await setConfig('csReadReceiptsEnabled', 0)
    const killOff = await api.get('/api/support/inbox').set(buyer.h).expect(200)
    for (const item of killOff.body.items) {
      expect(item.readByCounterparty).toBeNull()
    }
    await setConfig('csReadReceiptsEnabled', 1)

    // Non-UTC PG session timezone parity (UTC vs Asia/Shanghai vs America/New_York)
    // Anchor `fixedTie` strictly in the past so the subsequent real-time merchant reply strictly advances it.
    const fixedTie = new Date(Date.now() - 10 * 60 * 1000)
    const fixedTiePlus1ms = new Date(fixedTie.getTime() + 1)
    await prisma.supportTicket.update({ where: { ticketNo: asTicket.ticketNo }, data: { lastVisibleActivityAt: fixedTie } })
    await prisma.preSalesConversation.update({ where: { conversationNo: ps.conversationNo }, data: { lastActivityAt: fixedTie } })

    const resultsByTz: Record<string, { supportTs: string; preSalesTs: string }> = {}
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
      const pair = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${tz}'`)
        const [stRows, psRows] = await Promise.all([
          tx.$queryRaw<Array<{ id: number; lastVisibleActivityAt: Date }>>(
            buildInboxSupportCandidatesQuery({
              userId: buyer.user.id,
              channel: 'after_sales',
              status: 'all',
              unreadOnly: false,
              likePattern: null,
              cursor: { v: 1, ts: fixedTiePlus1ms.toISOString(), t: 'pre_sales', id: 1 },
              take: 5,
            }),
          ),
          tx.$queryRaw<Array<{ id: number; lastVisibleActivityAt: Date }>>(
            buildInboxPreSalesCandidatesQuery({
              userId: buyer.user.id,
              status: 'all',
              logicallyClosedGroupIds: [],
              unreadOnly: false,
              likePattern: null,
              cursor: { v: 1, ts: fixedTie.toISOString(), t: 'support', id: 1 },
              take: 5,
            }),
          ),
        ])
        return {
          supportTs: new Date(stRows[0].lastVisibleActivityAt).toISOString(),
          preSalesTs: new Date(psRows[0].lastVisibleActivityAt).toISOString(),
        }
      })
      resultsByTz[tz] = pair
    }
    expect(resultsByTz.UTC).toEqual({
      supportTs: fixedTie.toISOString(),
      preSalesTs: fixedTie.toISOString(),
    })
    expect(resultsByTz['Asia/Shanghai']).toEqual(resultsByTz.UTC)
    expect(resultsByTz['America/New_York']).toEqual(resultsByTz.UTC)

    // REPEATABLE READ snapshot consistency under concurrent merchant replies (both after-sales & pre-sales):
    // Wrap prisma.$transaction to inject a real committed merchant reply AFTER candidate selection
    // and BEFORE batch unread / summary queries execute inside the same inbox transaction!
    const origTx = prisma.$transaction.bind(prisma)
    let injected = false
    let rawCalls = 0
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injected) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                rawCalls += 1
                // After dbNow (1), preSalesUnread (2), supportUnread (3), and supportCandidates (4),
                // inject a real committed merchant reply right before unread/summary hydration (5)!
                if (rawCalls === 5 && !injected) {
                  injected = true
                  await api
                    .post(`/api/merchant-support/tickets/${asTicket.ticketNo}/messages`)
                    .set(shop.h)
                    .set('Idempotency-Key', `rr-conc-${randomUUID()}`)
                    .field('body', '并发提交的新商家回复')
                    .field('internal', 'false')
                    .expect(200)
                }
                return origRaw(...args)
              }
            }
            const val = Reflect.get(target, prop, receiver)
            return typeof val === 'function' ? val.bind(target) : val
          },
        })
        return (fnOrOps as (t: unknown) => Promise<unknown>)(wrappedTx)
      }, opts)
    }) as typeof prisma.$transaction)

    const duringRace = await api.get('/api/support/inbox?channel=after_sales').set(buyer.h).expect(200)
    txSpy.mockRestore()
    expect(injected).toBe(true)
    const tornCandidate = duringRace.body.items.find((i: { businessNo: string }) => i.businessNo === asTicket.ticketNo)
    // Snapshot MUST remain coherent: pre-reply preview, status='open', unreadCount=0, timestamp unchanged!
    expect(tornCandidate.lastMessage.preview).toBe('售后买家首条消息')
    expect(tornCandidate.status).toBe('open')
    expect(tornCandidate.unreadCount).toBe(0)
    expect(new Date(tornCandidate.lastVisibleActivityAt).toISOString()).toBe(fixedTie.toISOString())

    // Next fresh request sees the committed merchant reply coherently across all fields
    const afterRace = await api.get('/api/support/inbox?channel=after_sales').set(buyer.h).expect(200)
    const updatedItem = afterRace.body.items.find((i: { businessNo: string }) => i.businessNo === asTicket.ticketNo)
    expect(updatedItem.lastMessage.preview).toBe('并发提交的新商家回复')
    expect(updatedItem.status).toBe('waiting_requester')
    expect(updatedItem.unreadCount).toBe(1)
    expect(new Date(updatedItem.lastVisibleActivityAt).getTime()).toBeGreaterThan(fixedTie.getTime())

    // Verify REPEATABLE READ on concurrent pre-sales merchant reply too!
    let injectedPs = false
    let psRawCalls = 0
    const psTxSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedPs) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                psRawCalls += 1
                if (psRawCalls === 5 && !injectedPs) {
                  injectedPs = true
                  await api
                    .post(`/api/merchant-support/pre-sales/${ps.conversationNo}/messages`)
                    .set(shop.h)
                    .set('Idempotency-Key', `rr-ps-conc-${randomUUID()}`)
                    .send({ body: '并发提交的售前商家回复' })
                    .expect(200)
                }
                return origRaw(...args)
              }
            }
            const val = Reflect.get(target, prop, receiver)
            return typeof val === 'function' ? val.bind(target) : val
          },
        })
        return (fnOrOps as (t: unknown) => Promise<unknown>)(wrappedTx)
      }, opts)
    }) as typeof prisma.$transaction)

    const duringPsRace = await api.get('/api/support/inbox?channel=pre_sales').set(buyer.h).expect(200)
    psTxSpy.mockRestore()
    expect(injectedPs).toBe(true)
    const psTorn = duringPsRace.body.items.find((i: { businessNo: string }) => i.businessNo === ps.conversationNo)
    expect(psTorn.lastMessage.preview).toBe('售前买家首条消息')
    expect(psTorn.unreadCount).toBe(0)
    expect(new Date(psTorn.lastVisibleActivityAt).toISOString()).toBe(fixedTie.toISOString())

    const afterPsRace = await api.get('/api/support/inbox?channel=pre_sales').set(buyer.h).expect(200)
    const psUpdated = afterPsRace.body.items.find((i: { businessNo: string }) => i.businessNo === ps.conversationNo)
    expect(psUpdated.lastMessage.preview).toBe('并发提交的售前商家回复')
    expect(psUpdated.unreadCount).toBe(1)
    expect(new Date(psUpdated.lastVisibleActivityAt).getTime()).toBeGreaterThan(fixedTie.getTime())
  })

  it('keeps constant O(1) SQL query count (zero N+1) and verifies production EXPLAIN plans use composite indexes with zero Sort', async () => {
    const admin = await verifiedSession('inbox-perf-admin@test.local', 'admin')
    const buyer = await verifiedSession('inbox-perf-buyer@test.local')
    const noiseBuyer = await verifiedSession('inbox-perf-noise@test.local')

    // Create 5 shops for pre-sales + after-sales items owned by `buyer`
    const shops: Array<Awaited<ReturnType<typeof createVerifiedShop>>> = []
    for (let i = 0; i < 5; i += 1) {
      const s = await createVerifiedShop(`inbox-perf-shop-${i}@test.local`, `性能店铺${i}`)
      await provisionPreSalesShop(s.merchant.id, s.user.id, admin.user.id)
      shops.push(s)
    }

    // First create just 1 pre-sales + 1 after-sales item (= 2 items) and capture SQL query count.
    const { order: firstOrder } = await createMerchantOrder(buyer.user.id, shops[0].merchant.id, { name: '性能商品0' })
    await createPreSalesViaApi(buyer.h, shops[0].merchant.id, undefined, '性能售前0')
    await createAfterSalesViaApi(buyer.h, firstOrder.id, '性能售后0')

    const { result: smallRes, queries: smallQueries } = await captureSqlQueries(() =>
      api.get('/api/support/inbox?limit=20').set(buyer.h).expect(200),
    )
    expect(smallRes.body.items).toHaveLength(2)

    // Now add 4 more pre-sales + 4 more after-sales (= 10 items total) and verify query count does NOT grow!
    for (let i = 1; i < 5; i += 1) {
      const { order } = await createMerchantOrder(buyer.user.id, shops[i].merchant.id, { name: `性能商品${i}` })
      await createPreSalesViaApi(buyer.h, shops[i].merchant.id, undefined, `性能售前${i}`)
      await createAfterSalesViaApi(buyer.h, order.id, `性能售后${i}`)
    }
    // Also add 2 platform tickets (total 12 items across all 3 channels)
    await createPlatformTicketViaApi(buyer.h, '性能平台工单1', '平台1')
    await createPlatformTicketViaApi(buyer.h, '性能平台工单2', '平台2')

    const { result: largeRes, queries: largeQueries } = await captureSqlQueries(() =>
      api.get('/api/support/inbox?limit=20').set(buyer.h).expect(200),
    )
    expect(largeRes.body.items).toHaveLength(12)
    const smallInboxTxQueries = extractRepeatableReadTxQueries(smallQueries)
    const largeInboxTxQueries = extractRepeatableReadTxQueries(largeQueries)
    expect(largeInboxTxQueries.length).toBeGreaterThan(0)
    expect(largeInboxTxQueries.length).toBe(smallInboxTxQueries.length)

    // Verify all 4 inbox indexes exist in pg_indexes
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx',
          'SupportTicket_requester_channel_visible_id_idx',
          'PreSalesConversation_buyerUserId_lastActivityAt_id_idx',
          'PreSalesConversation_buyer_status_activity_id_idx'
        )
    `
    expect(indexes.map((i) => i.indexname).sort()).toEqual([
      'PreSalesConversation_buyerUserId_lastActivityAt_id_idx',
      'PreSalesConversation_buyer_status_activity_id_idx',
      'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx',
      'SupportTicket_requester_channel_visible_id_idx',
    ])

    // Seed background rows + ANALYZE + run all 6 production EXPLAIN (ANALYZE, FORMAT JSON) checks
    // inside a rolled-back transaction so PostgreSQL chooses index-backed candidate plans naturally
    // WITHOUT disabling seqscan AND leaves zero stale `pg_statistic` pollution for subsequent test files!
    const ROLLBACK_EXPLAIN = Symbol('rollback-explain')
    type PlanNode = { nodeType: string; indexName?: string }
    let explainResults: {
      stAllNodes: PlanNode[]
      stMerchantNodes: PlanNode[]
      stPlatformNodes: PlanNode[]
      psAllNodes: PlanNode[]
      psClosedNodes: PlanNode[]
      psActiveNodes: PlanNode[]
    } | null = null

    try {
      await prisma.$transaction(
        async (tx) => {
          const now = Date.now()
          const noiseEndedAt = new Date(now - 20 * 24 * 60 * 60 * 1000)
          const noiseGraceCloseAt = new Date(now - 13 * 24 * 60 * 60 * 1000)
          const noiseGroup = await tx.customerServicePeriodGroup.create({
            data: {
              merchantId: shops[0].merchant.id,
              status: 'closed',
              serviceEndedAt: noiseEndedAt,
              graceCloseAt: noiseGraceCloseAt,
            },
          })
          await tx.supportTicket.createMany({
            data: Array.from({ length: 300 }, (_, idx) => {
              const ts = new Date(now - idx * 1000)
              return {
                ticketNo: `MNTK20261224-NS${String(idx).padStart(10, '0')}`,
                channel: idx % 2 === 0 ? 'merchant' : 'platform',
                requesterUserId: noiseBuyer.user.id,
                requesterRole: 'user',
                merchantId: idx % 2 === 0 ? shops[0].merchant.id : null,
                category: 'other',
                subject: `噪音工单 ${idx}`,
                status: idx % 3 === 0 ? 'closed' : 'open',
                firstResponseDueAt: ts,
                lastActivityAt: ts,
                lastVisibleActivityAt: ts,
                requestKey: `noise-st-${idx}`,
                requestHash: 'b'.repeat(64),
              }
            }),
          })
          await tx.preSalesConversation.createMany({
            data: Array.from({ length: 300 }, (_, idx) => {
              const ts = new Date(now - idx * 1000)
              return {
                conversationNo: `MNPS20261224-NS${String(idx).padStart(10, '0')}`,
                merchantId: shops[0].merchant.id,
                buyerUserId: noiseBuyer.user.id,
                servicePeriodGroupId: noiseGroup.id,
                sourceType: 'shop',
                status: idx % 2 === 0 ? 'closed' : 'grace',
                lastActivityAt: ts,
                requestKey: `noise-ps-${idx}`,
                requestHash: 'c'.repeat(64),
              }
            }),
          })
          await tx.$executeRawUnsafe('ANALYZE "SupportTicket"')
          await tx.$executeRawUnsafe('ANALYZE "PreSalesConversation"')

          const sampleCursor = {
            v: 1 as const,
            ts: new Date(now + 60_000).toISOString(),
            t: 'support' as const,
            id: 999_999,
          }
          const samplePreSalesCursor = {
            v: 1 as const,
            ts: new Date(now + 60_000).toISOString(),
            t: 'pre_sales' as const,
            id: 999_999,
          }

          const [stAllPlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxSupportCandidatesQuery({
              userId: noiseBuyer.user.id,
              channel: 'all',
              status: 'all',
              unreadOnly: false,
              likePattern: null,
              cursor: sampleCursor,
              take: 21,
            })}`,
          )
          const [stMerchantPlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxSupportCandidatesQuery({
              userId: noiseBuyer.user.id,
              channel: 'after_sales',
              status: 'all',
              unreadOnly: false,
              likePattern: null,
              cursor: sampleCursor,
              take: 21,
            })}`,
          )
          const [stPlatformPlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxSupportCandidatesQuery({
              userId: noiseBuyer.user.id,
              channel: 'platform',
              status: 'all',
              unreadOnly: false,
              likePattern: null,
              cursor: null,
              take: 21,
            })}`,
          )
          const [psAllPlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxPreSalesCandidatesQuery({
              userId: noiseBuyer.user.id,
              status: 'all',
              logicallyClosedGroupIds: [],
              unreadOnly: false,
              likePattern: null,
              cursor: samplePreSalesCursor,
              take: 21,
            })}`,
          )
          const [psClosedPlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxPreSalesCandidatesQuery({
              userId: noiseBuyer.user.id,
              status: 'closed',
              logicallyClosedGroupIds: [],
              unreadOnly: false,
              likePattern: null,
              cursor: samplePreSalesCursor,
              take: 21,
            })}`,
          )
          const [psActivePlan] = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> }>>(
            Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${buildInboxPreSalesCandidatesQuery({
              userId: noiseBuyer.user.id,
              status: 'active',
              logicallyClosedGroupIds: [],
              unreadOnly: false,
              likePattern: null,
              cursor: samplePreSalesCursor,
              take: 21,
            })}`,
          )

          explainResults = {
            stAllNodes: collectPlanNodes(stAllPlan['QUERY PLAN'][0].Plan),
            stMerchantNodes: collectPlanNodes(stMerchantPlan['QUERY PLAN'][0].Plan),
            stPlatformNodes: collectPlanNodes(stPlatformPlan['QUERY PLAN'][0].Plan),
            psAllNodes: collectPlanNodes(psAllPlan['QUERY PLAN'][0].Plan),
            psClosedNodes: collectPlanNodes(psClosedPlan['QUERY PLAN'][0].Plan),
            psActiveNodes: collectPlanNodes(psActivePlan['QUERY PLAN'][0].Plan),
          }
          throw ROLLBACK_EXPLAIN
        },
        { timeout: 15_000 },
      )
    } catch (err) {
      if (err !== ROLLBACK_EXPLAIN) throw err
    }

    expect(explainResults).not.toBeNull()
    const plans = explainResults!

    // 1) SupportTicket channel='all' (with cursor) -> SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx, ZERO Sort
    expect(plans.stAllNodes.some((n) => n.indexName === 'SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx')).toBe(true)
    expect(plans.stAllNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    // 2) SupportTicket channel='after_sales' (with cursor) -> SupportTicket_requester_channel_visible_id_idx, ZERO Sort
    expect(plans.stMerchantNodes.some((n) => n.indexName === 'SupportTicket_requester_channel_visible_id_idx')).toBe(true)
    expect(plans.stMerchantNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    // 3) SupportTicket channel='platform' (no cursor) -> SupportTicket_requester_channel_visible_id_idx, ZERO Sort
    expect(plans.stPlatformNodes.some((n) => n.indexName === 'SupportTicket_requester_channel_visible_id_idx')).toBe(true)
    expect(plans.stPlatformNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    // 4) PreSalesConversation status='all' (with cursor) -> PreSalesConversation_buyerUserId_lastActivityAt_id_idx, ZERO Sort
    expect(plans.psAllNodes.some((n) => n.indexName === 'PreSalesConversation_buyerUserId_lastActivityAt_id_idx')).toBe(true)
    expect(plans.psAllNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    // 5) PreSalesConversation status='closed' (with cursor, logicallyClosedGroupIds=[]) -> PreSalesConversation_buyer_status_activity_id_idx, ZERO Sort
    expect(plans.psClosedNodes.some((n) => n.indexName === 'PreSalesConversation_buyer_status_activity_id_idx')).toBe(true)
    expect(plans.psClosedNodes.some((n) => n.nodeType === 'Sort')).toBe(false)

    // 6) PreSalesConversation status='active' (with cursor) -> PreSalesConversation_buyerUserId_lastActivityAt_id_idx, ZERO Sort
    expect(plans.psActiveNodes.some((n) => n.indexName === 'PreSalesConversation_buyerUserId_lastActivityAt_id_idx')).toBe(true)
    expect(plans.psActiveNodes.some((n) => n.nodeType === 'Sort')).toBe(false)
  })
})
