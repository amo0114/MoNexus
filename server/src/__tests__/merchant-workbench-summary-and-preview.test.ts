import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled

async function setConfig(key: string, value: number) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

beforeEach(async () => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  config.notificationRealtime.enabled = true
  await setConfig('notificationEnabled', 1)
  await setConfig('csPreSalesMode', 2)
  await setConfig('csReadReceiptsEnabled', 1)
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

async function provisionPreSalesShop(merchantId: number, ownerUserId: number, adminUserId: number) {
  const now = new Date()
  const startsAt = new Date(now.getTime() - 60_000)
  const endsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `WB_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: '工作台测试套餐',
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
      orderNo: `MNCS20261227-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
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
  await prisma.merchantCsKnowledgeVersion.create({
    data: {
      merchantId,
      versionNo: 1,
      snapshotHash: 'b'.repeat(64),
      serviceOverviewSnapshot: '本店提供数字商品服务',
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
  return { periodGroup, entitlement }
}

async function createMerchantOrder(buyerUserId: number, merchantId: number, label: string) {
  const product = await createTestProduct(`商品-${label}`, 100, 5, ['item-1'], merchantId)
  const order = await prisma.order.create({
    data: {
      orderNo: `ORD-${label}-${randomUUID().slice(0, 8)}`,
      userId: buyerUserId,
      productId: product.id,
      merchantId,
      productNameSnapshot: product.name,
      offerNameSnapshot: '默认规格',
      price: 100,
      status: 'paid',
      deliveryModeSnapshot: 'manual_service',
    },
  })
  return { productId: product.id, orderId: order.id }
}

describe('Merchant workbench unread-summary waitingHuman + MVCC-consistent lastMessage preview (P0-01 / P1-04 / P1-05)', () => {
  it('returns authoritative merchantId, dutyTenureKey, and waitingHuman counts while excluding logically-expired pre-sales groups for both owner and staff', async () => {
    const admin = await verifiedSession('wb-sum-admin@test.local', 'admin')
    const shop = await createVerifiedShop('wb-sum-owner@test.local', '工作台摘要店铺')
    const staff = await addShopStaff(shop.h, 'wb-sum-staff@test.local')
    const buyer = await verifiedSession('wb-sum-buyer@test.local')

    const { periodGroup, entitlement } = await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'WBSUM')

    // 1. Create a pre-sales conversation and request human handoff -> waiting_human = 1
    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `wb-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '售前请转人工' })
      .expect(201)
    const psNo = psRes.body.conversationNo as string
    await api.post(`/api/pre-sales/${psNo}/handoff`).set(buyer.h).expect(200)

    // 2. Create an after-sales conversation and request human handoff -> waiting_human = 1
    const tkRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `wb-tk-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'delivery')
      .field('body', '售后请转人工')
      .expect(201)
    const tkNo = tkRes.body.ticketNo as string
    await api.post(`/api/support/tickets/${tkNo}/handoff`).set(buyer.h).expect(200)

    // Check owner summary
    const ownerSum = await api.get('/api/merchant-support/unread-summary').set(shop.h).expect(200)
    expect(ownerSum.body).toMatchObject({
      merchantId: shop.merchant.id,
      dutyTenureKey: `m:${shop.merchant.id}:owner`,
      preSalesWaitingHuman: 1,
      afterSalesWaitingHuman: 1,
      totalWaitingHuman: 2,
    })

    // Check staff summary (includes staff tenure key)
    const staffRow = await prisma.merchantStaff.findFirstOrThrow({
      where: { merchantId: shop.merchant.id, userId: staff.user.id },
    })
    const staffSum = await api.get('/api/merchant-support/unread-summary').set(staff.h).expect(200)
    expect(staffSum.body).toMatchObject({
      merchantId: shop.merchant.id,
      dutyTenureKey: `m:${shop.merchant.id}:staff:${staffRow.id}`,
      preSalesWaitingHuman: 1,
      afterSalesWaitingHuman: 1,
      totalWaitingHuman: 2,
    })

    // Expire the pre-sales period group logically (10 days past end, BEFORE graceCloseCron marks DB closed!)
    const expiredAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    const oldStartsAt = new Date(expiredAt.getTime() - 30 * 24 * 60 * 60 * 1000)
    await prisma.customerServiceEntitlement.update({
      where: { id: entitlement.id },
      data: { startsAt: oldStartsAt, originalEndsAt: expiredAt, endsAt: expiredAt, endedAt: expiredAt, status: 'expired' },
    })
    await prisma.customerServicePeriodGroup.update({
      where: { id: periodGroup.id },
      data: { status: 'grace', serviceEndedAt: expiredAt, graceCloseAt: new Date(expiredAt.getTime() + 7 * 24 * 60 * 60 * 1000) },
    })

    // BOTH owner AND staff MUST observe preSalesWaitingHuman === 0 immediately!
    const ownerAfterExpiry = await api.get('/api/merchant-support/unread-summary').set(shop.h).expect(200)
    expect(ownerAfterExpiry.body.preSalesWaitingHuman).toBe(0)
    expect(ownerAfterExpiry.body.afterSalesWaitingHuman).toBe(1)
    expect(ownerAfterExpiry.body.totalWaitingHuman).toBe(1)

    const staffAfterExpiry = await api.get('/api/merchant-support/unread-summary').set(staff.h).expect(200)
    expect(staffAfterExpiry.body.preSalesWaitingHuman).toBe(0)
    expect(staffAfterExpiry.body.afterSalesWaitingHuman).toBe(1)
    expect(staffAfterExpiry.body.totalWaitingHuman).toBe(1)
  })

  it('P0-01: enforces strict claimable lastMessage:null and prevents concurrent owner takeover TOCTOU leakage in BOTH after-sales and pre-sales merchant lists', async () => {
    const admin = await verifiedSession('wb-p001-admin@test.local', 'admin')
    const shop = await createVerifiedShop('wb-p001-owner@test.local', '并发隔离店铺')
    const staff = await addShopStaff(shop.h, 'wb-p001-staff@test.local')
    const buyer = await verifiedSession('wb-p001-buyer@test.local')

    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'P001')

    // Create one after-sales ticket and one pre-sales conversation
    const tkRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `p001-tk-${randomUUID()}`)
      .field('orderId', String(orderId))
      .field('category', 'delivery')
      .field('body', '严格模式保密售后消息')
      .expect(201)
    const tkNo = tkRes.body.ticketNo as string

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `p001-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '严格模式保密售前消息' })
      .expect(201)
    const psNo = psRes.body.conversationNo as string

    // 1. Before claiming (strict mode default): staff sees claimable rows with lastMessage === null!
    const preClaimTkList = await api.get('/api/merchant-support/tickets?view=active').set(staff.h).expect(200)
    const preClaimTkRow = preClaimTkList.body.items.find((x: { ticketNo: string }) => x.ticketNo === tkNo)
    expect(preClaimTkRow.viewerAccess.canReadFullText).toBe(false)
    expect(preClaimTkRow.lastMessage).toBeNull()

    const preClaimPsList = await api.get('/api/merchant-support/pre-sales?view=active').set(staff.h).expect(200)
    const preClaimPsRow = preClaimPsList.body.items.find((x: { conversationNo: string }) => x.conversationNo === psNo)
    expect(preClaimPsRow.viewerAccess.canReadFullText).toBe(false)
    expect(preClaimPsRow.lastMessage).toBeNull()

    // Owner sees full previews (and internal notes are prefixed with [店内备注])
    const ownerTkList = await api.get('/api/merchant-support/tickets?view=active').set(shop.h).expect(200)
    expect(ownerTkList.body.items.find((x: { ticketNo: string }) => x.ticketNo === tkNo).lastMessage).toMatchObject({
      preview: '严格模式保密售后消息',
      visibility: 'public',
    })

    // 2. Staff activates duty and claims both conversations -> now sees lastMessage!
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(`/api/merchant-support/tickets/${tkNo}/claim`).set(staff.h).send({}).expect(200)
    await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staff.h).send({}).expect(200)

    const claimedTkList = await api.get('/api/merchant-support/tickets?view=active').set(staff.h).expect(200)
    expect(claimedTkList.body.items.find((x: { ticketNo: string }) => x.ticketNo === tkNo).lastMessage?.preview).toBe(
      '严格模式保密售后消息',
    )

    // 3. Controlled TOCTOU race on AFTER-SALES:
    //    Inject owner force-takeover + sensitive post-takeover reply AFTER findMany (S1) but
    //    BEFORE loadSupportMerchantListSummariesBatch (S2) runs!
    const origTx = prisma.$transaction.bind(prisma)
    let injectedTkTakeover = false
    let tkRawCalls = 0
    const tkSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedTkTakeover) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                tkRawCalls += 1
                // Skip lock/clock raw queries until the summary LATERAL query runs after findMany
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (!injectedTkTakeover && joined.includes('SupportTicketMessage')) {
                  injectedTkTakeover = true
                  await api
                    .post(`/api/merchant-support/tickets/${tkNo}/claim`)
                    .set(shop.h)
                    .send({ takeover: true })
                    .expect(200)
                  await api
                    .post(`/api/merchant-support/tickets/${tkNo}/messages`)
                    .set(shop.h)
                    .set('Idempotency-Key', `post-takeover-tk-${randomUUID()}`)
                    .field('body', '接管后绝密售后消息XXX')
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

    const raceTkRes = await api.get('/api/merchant-support/tickets?view=active').set(staff.h).expect(200)
    tkSpy.mockRestore()
    expect(injectedTkTakeover).toBe(true)
    expect(tkRawCalls).toBeGreaterThan(0)
    // P0-04: after strict-mode owner takeover, row is no longer discoverable -> dropped completely
    // (never emitted with stale viewerAccess.canReadFullText: true).
    const raceTkRow = raceTkRes.body.items.find((x: { ticketNo: string }) => x.ticketNo === tkNo)
    expect(raceTkRow).toBeUndefined()

    // 4. Controlled TOCTOU race on PRE-SALES:
    //    Inject owner force-takeover + sensitive post-takeover reply AFTER findMany (S1) but
    //    BEFORE loadPreSalesMerchantListSummariesBatch (S2) runs!
    let injectedPsTakeover = false
    const psSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedPsTakeover) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (!injectedPsTakeover && joined.includes('PreSalesMessage')) {
                  injectedPsTakeover = true
                  await api
                    .post(`/api/merchant-support/pre-sales/${psNo}/claim`)
                    .set(shop.h)
                    .send({ takeover: true })
                    .expect(200)
                  await api
                    .post(`/api/merchant-support/pre-sales/${psNo}/messages`)
                    .set(shop.h)
                    .set('Idempotency-Key', `post-takeover-ps-${randomUUID()}`)
                    .send({ body: '接管后绝密售前消息YYY' })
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

    const racePsRes = await api.get('/api/merchant-support/pre-sales?view=active').set(staff.h).expect(200)
    psSpy.mockRestore()
    expect(injectedPsTakeover).toBe(true)
    // P0-04: after strict-mode owner takeover, row is dropped (never stale canReadFullText: true).
    const racePsRow = racePsRes.body.items.find((x: { conversationNo: string }) => x.conversationNo === psNo)
    expect(racePsRow).toBeUndefined()
  })

  it('P0-04 + P1-01: tightens viewerAccess on concurrent release & reassign, excludes platform internal notes over merchant_internal, and reads atomic dual-channel summary across bulk release', async () => {
    const admin = await verifiedSession('wb-p004-admin@test.local', 'admin')
    const shop = await createVerifiedShop('wb-p004-owner@test.local', '并发收紧与原子摘要店')
    const staff1 = await addShopStaff(shop.h, 'wb-p004-staff1@test.local')
    const staff2 = await addShopStaff(shop.h, 'wb-p004-staff2@test.local')
    const buyer = await verifiedSession('wb-p004-buyer@test.local')

    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const { orderId: orderId1 } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'P004A')
    const { orderId: orderId2 } = await createMerchantOrder(buyer.user.id, shop.merchant.id, 'P004B')

    await api.put('/api/merchant-support/duty-status').set(staff1.h).send({ dutyStatus: 'active' }).expect(200)
    await api.put('/api/merchant-support/duty-status').set(staff2.h).send({ dutyStatus: 'active' }).expect(200)

    const tk1Res = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `p004-tk1-${randomUUID()}`)
      .field('orderId', String(orderId1))
      .field('category', 'delivery')
      .field('body', '释放竞态初始售后消息')
      .expect(201)
    const tk1No = tk1Res.body.ticketNo as string

    const tk2Res = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', `p004-tk2-${randomUUID()}`)
      .field('orderId', String(orderId2))
      .field('category', 'delivery')
      .field('body', '重分派竞态初始售后消息')
      .expect(201)
    const tk2No = tk2Res.body.ticketNo as string

    const psRes = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `p004-ps-${randomUUID()}`)
      .send({ sourceType: 'shop', merchantId: shop.merchant.id, body: '释放竞态初始售前消息' })
      .expect(201)
    const psNo = psRes.body.conversationNo as string

    // 1. Competing visibility preview: merchant_internal followed by newer platform `internal` note ->
    //    merchant list MUST show `[店内备注] ...` and NEVER leak platform `internal` body!
    await api.post(`/api/merchant-support/tickets/${tk1No}/claim`).set(staff1.h).send({}).expect(200)
    await api
      .post(`/api/merchant-support/tickets/${tk1No}/messages`)
      .set(staff1.h)
      .set('Idempotency-Key', `p004-mi-${randomUUID()}`)
      .field('body', '本店内部备注正文')
      .field('internal', 'true')
      .expect(200)
    const tk1Db = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: tk1No }, select: { id: true } })
    await prisma.supportTicketMessage.create({
      data: {
        ticketId: tk1Db.id,
        kind: 'message',
        visibility: 'internal',
        authorRole: 'admin',
        authorUserId: admin.user.id,
        senderType: 'human',
        body: '平台绝密风控备注不可泄露给商家',
      },
    })
    const visCheck = await api.get('/api/merchant-support/tickets?view=active').set(staff1.h).expect(200)
    const visRow = visCheck.body.items.find((x: { ticketNo: string }) => x.ticketNo === tk1No)
    expect(visRow.lastMessage).toMatchObject({
      visibility: 'merchant_internal',
      preview: '[店内备注] 本店内部备注正文',
    })
    expect(JSON.stringify(visCheck.body)).not.toContain('平台绝密风控备注不可泄露给商家')

    // 2. Concurrent RELEASE between findMany (S1) and LATERAL (S2) on AFTER-SALES:
    //    Row remains discoverable as `claimable`, MUST tighten viewerAccess.canReadFullText=false AND lastMessage=null!
    const origTx = prisma.$transaction.bind(prisma)
    let injectedRelease = false
    const releaseSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedRelease) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (!injectedRelease && joined.includes('SupportTicketMessage')) {
                  injectedRelease = true
                  await api.post(`/api/merchant-support/tickets/${tk1No}/release`).set(staff1.h).send({}).expect(200)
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

    const releaseRaceRes = await api.get('/api/merchant-support/tickets?view=active').set(staff1.h).expect(200)
    releaseSpy.mockRestore()
    expect(injectedRelease).toBe(true)
    const releasedRow = releaseRaceRes.body.items.find((x: { ticketNo: string }) => x.ticketNo === tk1No)
    expect(releasedRow).toBeDefined()
    expect(releasedRow.viewerAccess.canReadFullText).toBe(false)
    expect(releasedRow.viewerAccess.mode).toBe('claimable')
    expect(releasedRow.receptionStatus).toBe('waiting_human')
    expect(releasedRow.claimedBy).toBeNull()
    expect(releasedRow.claimedAt).toBeNull()
    expect(releasedRow.claimExpiresAt).toBeNull()
    expect(releasedRow.lastMessage).toBeNull()

    // 3. Concurrent REASSIGN AWAY between findMany (S1) and LATERAL (S2) on AFTER-SALES:
    //    Assign tk2 to staff1 (unclaimed) -> owner reassigns tk2 to staff2 mid-flight ->
    //    staff1 MUST see tightened viewerAccess.canReadFullText=false AND lastMessage=null!
    await api
      .post(`/api/merchant-support/tickets/${tk2No}/assign`)
      .set(shop.h)
      .send({ assigneeUserId: staff1.user.id })
      .expect(200)
    let injectedReassign = false
    const reassignSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedReassign) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (!injectedReassign && joined.includes('SupportTicketMessage')) {
                  injectedReassign = true
                  await api
                    .post(`/api/merchant-support/tickets/${tk2No}/assign`)
                    .set(shop.h)
                    .send({ assigneeUserId: staff2.user.id })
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

    const reassignRaceRes = await api.get('/api/merchant-support/tickets?view=active').set(staff1.h).expect(200)
    reassignSpy.mockRestore()
    expect(injectedReassign).toBe(true)
    const reassignedRow = reassignRaceRes.body.items.find((x: { ticketNo: string }) => x.ticketNo === tk2No)
    expect(reassignedRow).toBeDefined()
    expect(reassignedRow.viewerAccess.canReadFullText).toBe(false)
    expect(reassignedRow.viewerAccess.mode).toBe('claimable')
    expect(reassignedRow.lastMessage).toBeNull()

    // 4. P1-01: Single-statement MVCC atomic summary across concurrent dual-channel bulk release:
    //    Verify (a) getMerchantUnreadSummary runs ONE atomic SQL query for all 4 counts, and
    //    (b) all 4 counts (preSalesUnread, afterSalesUnread, preSalesWaitingHuman, afterSalesWaitingHuman)
    //    transition together cleanly across concurrent dual-channel bulk_release.
    await api.post(`/api/merchant-support/tickets/${tk1No}/claim`).set(staff1.h).send({}).expect(200)
    await api.post(`/api/merchant-support/pre-sales/${psNo}/claim`).set(staff1.h).send({}).expect(200)
    await api.post(`/api/merchant-support/tickets/${tk2No}/claim`).set(staff2.h).send({}).expect(200)

    let summarySqlCount = 0
    const summarySpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function') {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (joined.includes('preSalesWaitingHuman') || joined.includes('afterSalesWaitingHuman')) {
                  summarySqlCount += 1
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

    const preBulk = await api.get('/api/merchant-support/unread-summary').set(shop.h).expect(200)
    summarySpy.mockRestore()
    expect(summarySqlCount).toBe(1)
    expect(preBulk.body.preSalesWaitingHuman).toBe(0)
    expect(preBulk.body.afterSalesWaitingHuman).toBe(0)
    expect(preBulk.body.preSalesUnread).toBeGreaterThanOrEqual(1)
    expect(preBulk.body.afterSalesUnread).toBeGreaterThanOrEqual(1)

    // For staff1 (strict mode): while staff1 holds both psNo & tk1No, staff1 discovers them;
    // when staff1 goes offline with releaseActiveClaims=true, both become waiting_human (claimable)
    // and both unread & waiting counts change atomically in ONE transaction.
    const staff1Self = await api.get('/api/merchant-support/self').set(staff1.h).expect(200)
    const [summaryRes, offlineRes] = await Promise.all([
      api.get('/api/merchant-support/unread-summary').set(shop.h).expect(200),
      api
        .put('/api/merchant-support/duty-status')
        .set(staff1.h)
        .send({
          dutyStatus: 'offline',
          releaseActiveClaims: true,
          expectedVersion: staff1Self.body.dutyStatusVersion,
          expectedTenureKey: staff1Self.body.dutyTenureKey,
        })
        .expect(200),
    ])
    expect(offlineRes.body.releasedPreSalesCount).toBe(1)
    expect(offlineRes.body.releasedAfterSalesCount).toBe(1)
    // All 4 counts MUST reflect a single atomic snapshot (pre: 0/0 waiting, post: 1/1 waiting; unread intact on both channels).
    expect(summaryRes.body.preSalesWaitingHuman).toBe(summaryRes.body.afterSalesWaitingHuman)
    expect([0, 1]).toContain(summaryRes.body.preSalesWaitingHuman)
    expect(summaryRes.body.totalWaitingHuman).toBe(
      summaryRes.body.preSalesWaitingHuman + summaryRes.body.afterSalesWaitingHuman,
    )
    expect(summaryRes.body.preSalesUnread).toBe(preBulk.body.preSalesUnread)
    expect(summaryRes.body.afterSalesUnread).toBe(preBulk.body.afterSalesUnread)
    expect(summaryRes.body.totalUnread).toBe(
      summaryRes.body.preSalesUnread + summaryRes.body.afterSalesUnread,
    )

    const postBulk = await api.get('/api/merchant-support/unread-summary').set(shop.h).expect(200)
    expect(postBulk.body.preSalesWaitingHuman).toBe(1)
    expect(postBulk.body.afterSalesWaitingHuman).toBe(1)
    expect(postBulk.body.totalWaitingHuman).toBe(2)
    expect(postBulk.body.preSalesUnread).toBe(preBulk.body.preSalesUnread)
    expect(postBulk.body.afterSalesUnread).toBe(preBulk.body.afterSalesUnread)
  })

  it('F4: single-statement MVCC atomic pagination never double-decrements total across concurrent takeover on 22-item multi-page list', async () => {
    const shop = await createVerifiedShop('wb-f4-owner@test.local', '分页原子计数测试店')
    const staff = await addShopStaff(shop.h, 'wb-f4-staff@test.local')
    const buyers = await Promise.all(
      Array.from({ length: 5 }, (_, idx) => verifiedSession(`wb-f4-buyer-${idx}@test.local`)),
    )
    await api.put('/api/merchant-support/duty-status').set(staff.h).send({ dutyStatus: 'active' }).expect(200)

    const ticketNos: string[] = []
    for (let i = 0; i < 22; i += 1) {
      const buyer = buyers[i % buyers.length]
      const { orderId } = await createMerchantOrder(buyer.user.id, shop.merchant.id, `F4P${i}`)
      const res = await api
        .post('/api/support/conversations')
        .set(buyer.h)
        .set('Idempotency-Key', `f4-tk-${i}-${randomUUID()}`)
        .field('orderId', String(orderId))
        .field('category', 'delivery')
        .field('body', `分页工单消息-${i}`)
        .expect(201)
      ticketNos.push(res.body.ticketNo as string)
    }

    // Staff claims ticket #0 so it sits on Page 1; owner concurrently takes it over while staff queries Page 1 (pageSize=20)
    const targetNo = ticketNos[0]
    await api.post(`/api/merchant-support/tickets/${targetNo}/claim`).set(staff.h).send({}).expect(200)

    const origTx = prisma.$transaction.bind(prisma)
    let injectedTakeover = false
    let pageQueryCount = 0
    const pageSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedTakeover) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (joined.includes('totalCount') && joined.includes('SupportTicketMessage')) {
                  pageQueryCount += 1
                  if (!injectedTakeover) {
                    injectedTakeover = true
                    await api
                      .post(`/api/merchant-support/tickets/${targetNo}/claim`)
                      .set(shop.h)
                      .send({ takeover: true })
                      .expect(200)
                  }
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

    const page1Res = await api.get('/api/merchant-support/tickets?view=active&page=1&pageSize=20').set(staff.h).expect(200)
    pageSpy.mockRestore()
    expect(injectedTakeover).toBe(true)
    expect(pageQueryCount).toBe(1)
    // Total MUST be 21 (NOT double-decremented to 20!), keeping Page 2 reachable!
    expect(page1Res.body.total).toBe(21)
    expect(page1Res.body.items).toHaveLength(20)
    expect(page1Res.body.items.find((x: { ticketNo: string }) => x.ticketNo === targetNo)).toBeUndefined()

    const page2Res = await api.get('/api/merchant-support/tickets?view=active&page=2&pageSize=20').set(staff.h).expect(200)
    expect(page2Res.body.total).toBe(21)
    expect(page2Res.body.items).toHaveLength(1)
  })

  it('P1-02: pre-sales list never mixes post-query concurrent product switch or buyer close from hydration into atomic snapshot', async () => {
    const admin = await verifiedSession('wb-p102-admin@test.local', 'admin')
    const shop = await createVerifiedShop('wb-p102-owner@test.local', '售前原子快照一致性店铺')
    await provisionPreSalesShop(shop.merchant.id, shop.user.id, admin.user.id)
    const prodA = await createTestProduct('初始咨询商品A', 100, 5, ['a1'], shop.merchant.id)
    const prodB = await createTestProduct('并发切换商品B', 200, 5, ['b1'], shop.merchant.id)
    const buyer = await verifiedSession('wb-p102-buyer@test.local')

    const created = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', `p102-ps-${randomUUID()}`)
      .send({ sourceType: 'product', productId: prodA.id, body: '商品A售前初始提问' })
      .expect(201)
    const convNo = created.body.conversationNo as string

    const origTx = prisma.$transaction.bind(prisma)
    let injectedMutationAfterAtomicSql = false
    const raceSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fnOrOps: unknown, opts?: unknown) => {
      if (typeof fnOrOps !== 'function' || injectedMutationAfterAtomicSql) {
        return (origTx as (...args: unknown[]) => unknown)(fnOrOps, opts)
      }
      return (origTx as (...args: unknown[]) => unknown)(async (tx: Record<string, unknown>) => {
        const origRaw = (tx.$queryRaw as (...args: unknown[]) => Promise<unknown>).bind(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$queryRaw') {
              return async (...args: unknown[]) => {
                const result = await origRaw(...args)
                const sqlObj = args[0] as { strings?: readonly string[] } | undefined
                const joined = sqlObj?.strings ? sqlObj.strings.join(' ') : ''
                if (!injectedMutationAfterAtomicSql && joined.includes('totalCount') && joined.includes('PreSalesMessage')) {
                  injectedMutationAfterAtomicSql = true
                  // Inject BOTH concurrent product switch AND buyer close AFTER atomic SQL snapshot
                  // and BEFORE Prisma `preSalesConversation.findMany` hydration!
                  await api
                    .post(`/api/pre-sales/${convNo}/context-product`)
                    .set(buyer.h)
                    .set('Idempotency-Key', `p102-sw-${randomUUID()}`)
                    .send({ productId: prodB.id })
                    .expect(200)
                  await api
                    .post(`/api/pre-sales/${convNo}/close`)
                    .set(buyer.h)
                    .send({})
                    .expect(200)
                }
                return result
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        return (fnOrOps as (client: unknown) => Promise<unknown>)(wrappedTx)
      }, opts)
    }) as typeof prisma.$transaction)

    const listRes = await api.get('/api/merchant-support/pre-sales?view=active').set(shop.h).expect(200)
    raceSpy.mockRestore()
    expect(injectedMutationAfterAtomicSql).toBe(true)

    const row = listRes.body.items.find((x: { conversationNo: string }) => x.conversationNo === convNo)
    expect(row).toBeDefined()
    // Every mutable field MUST strictly match the atomic snapshot (open, no closeReason, prodA, original preview):
    expect(row.status).toBe('open')
    expect(row.storedStatus).toBe('open')
    expect(row.closeReason).toBeNull()
    expect(row.closedAt).toBeNull()
    expect(row.sourceProduct).toMatchObject({ id: prodA.id, name: '初始咨询商品A', price: 100 })
    expect(row.lastMessage?.preview).toBe('商品A售前初始提问')

    // Subsequent closed query observes the committed post-mutation state cleanly
    const closedRes = await api.get('/api/merchant-support/pre-sales?view=closed').set(shop.h).expect(200)
    const closedRow = closedRes.body.items.find((x: { conversationNo: string }) => x.conversationNo === convNo)
    expect(closedRow).toBeDefined()
    expect(closedRow.status).toBe('closed')
    expect(closedRow.closeReason).toBe('buyer_closed')
    expect(closedRow.sourceProduct).toMatchObject({ id: prodB.id, name: '并发切换商品B', price: 200 })
  })
})
