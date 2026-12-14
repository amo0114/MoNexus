import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/httpError.js'
import { updateSystemConfig } from '../lib/systemConfig.js'
import { checkin, makeupCheckin } from '../modules/points/service.js'
import { getCheckoutPreview } from '../modules/checkout/service.js'
import { createOrder } from '../modules/orders/service.js'
import { captureHeldOrder } from '../modules/orders/accounting.js'
import { debitPointsForPromotionCharge } from '../modules/merchandising/promotions/points.js'
import { runCheckinPointsSplitMigration } from '../scripts/migrateCheckinPointsSplit.js'
import {
  creditInTx,
  findWalletInvariantViolations,
  reclassifyLegacyLotInTx,
  reserveInTx,
  spendInTx,
} from '../modules/wallet/index.js'
import { adjustUserPoints, getUserPointSources } from '../modules/admin/userAdmin.js'
import { getStats } from '../modules/admin/service.js'
import { requestRechargeRefund } from '../modules/recharge/refund.js'
import { openPaymentDispute } from '../modules/payment/disputes/service.js'
import { applyConfirmedPayment } from '../modules/payment/events/applyConfirmedPayment.js'
import { hashNormalizedPayload, recordPaymentObservation } from '../modules/payment/observations/record.js'
import { resetSimulatorState } from '../modules/payment/providers/simulator/index.js'
import { addCalendarDays, businessDateString } from '../lib/businessTime.js'
import {
  api,
  authHeader,
  createProductWithOffer,
  createTestMerchant,
  createTestUser,
  getDefaultOfferId,
  loginAs,
} from './helpers.js'

const SIM_TOKEN = 'checkin-bucket-sim-test-token'
const SIM_ACCOUNT = 'simulator:sandbox:default'
const originalRecharge = { ...config.recharge }

let seq = 0
function nextEmail(tag: string) {
  seq += 1
  return `${tag}-${seq}@checkin-flows.test`
}

async function createCreditedSimulatorRecharge(userEmail: string, amountMinor = '1000') {
  await prisma.rechargePricePolicy.create({
    data: {
      code: `rp-ck-${randomUUID()}`,
      version: Math.floor(Math.random() * 1_000_000) + 1,
      currency: 'CNY',
      currencyScale: 2,
      pointsNumerator: 1n,
      pointsDenominator: 1n,
      minAmountMinor: 100n,
      maxAmountMinor: 100_000n,
      amountStepMinor: 100n,
      dailyLimitMinor: 200_000n,
      monthlyLimitMinor: 1_000_000n,
      limitTimeZone: 'Asia/Shanghai',
      status: 'active',
      effectiveAt: new Date(),
    },
  })
  const { user } = await createTestUser(userEmail, 'pass12345', 'user', 0)
  const { accessToken } = await loginAs(userEmail, 'pass12345')
  const quote = await api
    .post('/api/recharge/quotes')
    .set(authHeader(accessToken))
    .send({
      currency: 'CNY',
      amountMinor,
      amountSource: 'custom',
      provider: 'simulator',
      paymentMethod: 'redirect',
    })
    .expect(201)
  const created = await api
    .post('/api/recharge/orders')
    .set(authHeader(accessToken))
    .set('Idempotency-Key', randomUUID())
    .send({ quoteId: quote.body.quoteId })
    .expect(201)
  const order = await prisma.rechargeOrder.findUniqueOrThrow({
    where: { id: created.body.orderId },
    include: { paymentIntent: { include: { attempts: true } } },
  })
  const attempt = order.paymentIntent!.attempts[0]!
  const payload: Prisma.InputJsonObject = {
    status: 'succeeded',
    providerPaymentId: attempt.providerPaymentId,
    amountMinor: order.amountMinor.toString(10),
    currency: order.currency,
    immutableStateVersion: 'succeeded:test',
  }
  const providerEventId = `evt_${randomUUID()}`
  const paid = await recordPaymentObservation({
    provider: 'simulator',
    providerAccountKey: SIM_ACCOUNT,
    source: 'webhook',
    verificationMethod: 'webhook_signature',
    paymentAttemptId: attempt.id,
    providerPaymentId: attempt.providerPaymentId,
    providerEventId,
    dedupeKey: `webhook:${providerEventId}`,
    eventType: 'payment.succeeded',
    payloadSha256: hashNormalizedPayload(payload),
    normalizedPayload: payload,
    signatureVerified: true,
  })
  expect((await applyConfirmedPayment(paid.id)).outcome).toBe('credited')
  return { user, accessToken, order, attempt }
}

beforeEach(() => {
  process.env.PAYMENT_SIMULATOR_TEST_TOKEN = SIM_TOKEN
  config.recharge.mode = 'sandbox'
  config.recharge.acceptNewOrders = true
  config.recharge.enabledCurrencies = ['CNY']
  config.recharge.registeredProviders = ['simulator']
  config.recharge.enabledProviders = ['simulator']
  resetSimulatorState()
})

afterEach(() => {
  Object.assign(config.recharge, originalRecharge)
  resetSimulatorState()
})

describe('Dual-bucket end-to-end business flows (T08, T13, checkout, makeup, promo, disputes, admin)', () => {
  it('credits daily check-in to checkin bucket with rolling expiry and allows makeup to spend checkin first', async () => {
    const { user } = await createTestUser(nextEmail('ck-makeup'), 'pass123', 'user', 0)
    await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })

    const res = await checkin(user.id)
    expect(res.totalReward).toBeGreaterThan(0)
    expect(res.checkinBalance).toBe(res.totalReward)
    expect(res.generalBalance).toBe(0)
    expect(res.expiresAt).toBeTruthy()

    // Add more checkin points so user can pay full makeup (default price 20) from checkin bucket
    const { user: admin } = await createTestUser(nextEmail('ck-admin'), 'pass123', 'admin', 0)
    await adjustUserPoints(admin.id, user.id, 'add', 50, '补发签到分测试补签', `adj-${randomUUID()}`, {
      bucket: 'checkin',
    })

    const yesterday = addCalendarDays(businessDateString(), -1)
    const makeup = await makeupCheckin(user.id, yesterday, 20)
    expect(makeup.checkinPointsUsed).toBe(20)
    expect(makeup.generalPointsUsed).toBe(0)
    expect(makeup.generalBalance).toBe(0)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('forbids check-in points for merchant promotion charges (general-only)', async () => {
    const { user } = await createTestUser(nextEmail('promo'), 'pass123', 'merchant', 0)
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `promo-ck:${user.id}`,
          userId: user.id,
          source: { kind: 'checkin', id: user.id },
          reasonCode: 'checkin_daily',
          log: { reason: '签到积分' },
        },
        { amount: 500, origin: 'reward', bucket: 'checkin' },
      ),
    )

    const failed = await prisma.$transaction(tx => debitPointsForPromotionCharge(tx, 9001, user.id, 100))
    expect(failed).toEqual({ ok: false, balance: 0 })

    // Credit general points -> promotion charge succeeds from general only
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `promo-gen:${user.id}`,
          userId: user.id,
          source: { kind: 'recharge', id: user.id },
          reasonCode: 'recharge_credit',
          log: { reason: '充值通用积分' },
        },
        { amount: 150, origin: 'recharge', bucket: 'general' },
      ),
    )
    const ok = await prisma.$transaction(tx => debitPointsForPromotionCharge(tx, 9002, user.id, 100))
    expect(ok.ok).toBe(true)
    const acct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(acct.generalBalance).toBe(50)
    expect(acct.checkinBalance).toBe(500)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T13: checkout preview, order split snapshot, merchant full settlement, and 409 anti-silent-overcharge on cap drop or expiry', async () => {
    const { user: admin } = await createTestUser(nextEmail('t13-admin'), 'pass123', 'admin', 0)
    const { user: merchantUser, merchant } = await createTestMerchant(nextEmail('t13-merch'), 'pass123')
    const { user: buyer } = await createTestUser(nextEmail('t13-buyer'), 'pass123', 'user', 0)
    await prisma.user.update({ where: { id: buyer.id }, data: { emailVerified: new Date() } })

    const product = await createProductWithOffer({
      data: {
        name: '双桶测试商品',
        type: '网络节点',
        description: '测试双桶结账',
        status: 'active',
        price: 100,
        stock: 10,
        deliveryMode: 'instant_fixed',
        fixedContent: 'DELIVERY-CODE-123',
        merchantId: merchant.id,
      },
    })
    const offerId = await getDefaultOfferId(product.id)

    // Give buyer 200 checkin (with future expiry) + 50 general -> total 250 >= 100, but 20% cap means 80 general needed -> shortfall 30!
    const soonExpiry = new Date(Date.now() + 60 * 60_000)
    const ckLotId = await prisma.$transaction(async tx => {
      const ck = await creditInTx(
        tx,
        {
          operationKey: `t13-ck:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'checkin', id: buyer.id },
          reasonCode: 'checkin_daily',
          log: { reason: '签到积分' },
        },
        { amount: 200, origin: 'reward', bucket: 'checkin', expiresAt: soonExpiry },
      )
      await creditInTx(
        tx,
        {
          operationKey: `t13-gen1:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'recharge', id: buyer.id },
          reasonCode: 'recharge_credit',
          log: { reason: '通用积分' },
        },
        { amount: 50, origin: 'recharge', bucket: 'general' },
      )
      return (await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: ck.operationId } })).id
    })

    const shortPreview = await getCheckoutPreview(buyer.id, product.id, offerId)
    expect(shortPreview).toMatchObject({
      sufficient: false,
      checkinCapBps: 2000,
      maxCheckinDeductible: 20,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalShortfall: 30,
    })
    await expect(
      createOrder(buyer.id, product.id, {
        offerId,
        expectedPrice: 100,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.code === 'POINT_INSUFFICIENT')

    // Top up 150 more general (total 200 general + 200 checkin)
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `t13-gen2:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'recharge', id: `${buyer.id}-2` },
          reasonCode: 'recharge_credit',
          log: { reason: '追加通用积分' },
        },
        { amount: 150, origin: 'recharge', bucket: 'general' },
      ),
    )

    const preview = await getCheckoutPreview(buyer.id, product.id, offerId)
    expect(preview).toMatchObject({
      sufficient: true,
      checkinCapBps: 2000,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalShortfall: 0,
    })

    // T13a: Admin lowers checkinDeductMaxBps from 2000 -> 1000 after preview -> MUST 409 CHECKOUT_CHANGED!
    await updateSystemConfig(admin.id, 'checkinDeductMaxBps', 1000)
    await expect(
      createOrder(buyer.id, product.id, {
        offerId,
        expectedPrice: 100,
        expectedCheckoutVersion: preview.checkoutVersion,
        useCheckinPoints: true,
        expectedCheckinCapBps: preview.checkinCapBps,
        expectedGeneralPointsUsed: preview.generalPointsUsed,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 409 && e.code === 'CHECKOUT_CHANGED')

    // Restore 2000 bps and create real order
    await updateSystemConfig(admin.id, 'checkinDeductMaxBps', 2000)
    const created = await createOrder(buyer.id, product.id, {
      offerId,
      expectedPrice: 100,
      expectedCheckoutVersion: preview.checkoutVersion,
      useCheckinPoints: true,
      expectedCheckinCapBps: 2000,
      expectedGeneralPointsUsed: 80,
      idempotencyKey: randomUUID(),
    })
    expect(created).toMatchObject({
      price: 100,
      checkinCapBpsSnapshot: 2000,
      checkinPointsUsed: 20,
      generalPointsUsed: 80,
      generalBalanceAfter: 120,
      checkinBalanceAfter: 180,
    })

    // Merchant settlement is still calculated on FULL original order price (100 - 10% commission = 90)
    const settlement = await prisma.settlement.findFirstOrThrow({ where: { orderId: created.orderId } })
    expect(settlement.orderAmount).toBe(100)
    expect(settlement.settlementAmount).toBe(90)
    expect(merchantUser.id).toBeGreaterThan(0)

    // Admin stats reports the 20-point check-in subsidy accurately
    const stats = await getStats()
    expect(stats.checkinSubsidy).toMatchObject({ consumed: 20, refunded: 0, net: 20 })

    // T13b: User gets another preview (expecting 80 general), then check-in lot expires before submit -> 409 CHECKOUT_CHANGED!
    const preview2 = await getCheckoutPreview(buyer.id, product.id, offerId)
    expect(preview2.generalPointsUsed).toBe(80)
    await prisma.pointLot.update({ where: { id: ckLotId }, data: { expiresAt: new Date(Date.now() - 10_000) } })
    await expect(
      createOrder(buyer.id, product.id, {
        offerId,
        expectedPrice: 100,
        expectedCheckoutVersion: preview2.checkoutVersion,
        useCheckinPoints: true,
        expectedCheckinCapBps: preview2.checkinCapBps,
        expectedGeneralPointsUsed: preview2.generalPointsUsed,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 409 && e.code === 'CHECKOUT_CHANGED')

    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T08: historical recharge cash refund with only legacy_unknown/checkin balance enters manual_review instead of freezing checkin points', async () => {
    const { user, order } = await createCreditedSimulatorRecharge(nextEmail('t08'), '500')

    // Convert this recharge order to pre-wallet shape: rename its WalletOperation key so
    // refundLotFilter falls back to `{ origins: ['legacy_unknown'], buckets: ['general'] }`,
    // and replace the user's balance with a stock-migrated legacy_unknown/checkin lot of 500.
    const creditOp = await prisma.walletOperation.findUniqueOrThrow({
      where: { operationKey: `recharge-credit:${order.id}` },
    })
    await prisma.walletOperation.update({
      where: { id: creditOp.id },
      data: { operationKey: `legacy-prewallet:${order.id}`, kind: 'legacy_init' },
    })
    const lot = await prisma.pointLot.findFirstOrThrow({ where: { sourceOperationId: creditOp.id } })
    await prisma.pointLot.update({ where: { id: lot.id }, data: { originKind: 'legacy_unknown' } })

    await prisma.$transaction(tx =>
      reclassifyLegacyLotInTx(
        tx,
        {
          operationKey: `legacy-split:${user.id}`,
          userId: user.id,
          source: { kind: 'migration', id: user.id },
          reasonCode: 'legacy_checkin_split',
          log: { reason: '存量拆分' },
        },
        { lotId: lot.id, amount: 500 },
      ),
    )

    await expect(
      requestRechargeRefund({
        userId: user.id,
        orderId: order.id,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.code === 'REFUND_REQUIRES_REVIEW')

    const refund = await prisma.rechargeRefund.findUniqueOrThrow({ where: { rechargeOrderId: order.id } })
    expect(refund.status).toBe('manual_review')
    expect(refund.reasonCode).toBe('REFUND_BALANCE_INSUFFICIENT')

    // Check-in balance MUST remain completely untouched (not frozen!)
    const acct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(acct.checkinBalance).toBe(500)
    expect(acct.checkinFrozen).toBe(0)
    expect(acct.frozenBalance).toBe(0)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('payment dispute recovery only freezes general points and never offsets cash debt with check-in points', async () => {
    const { user, order } = await createCreditedSimulatorRecharge(nextEmail('dispute'), '1000')
    // User spends 700 general (300 general left), and receives 1000 check-in points
    await prisma.$transaction(async tx => {
      await spendInTx(
        tx,
        {
          operationKey: `disp-spend:${user.id}`,
          userId: user.id,
          source: { kind: 'order', id: '99999' },
          reasonCode: 'order_spend',
          log: { reason: '测试消费' },
        },
        { amount: 700, buckets: ['general'] },
      )
      await creditInTx(
        tx,
        {
          operationKey: `disp-ck:${user.id}`,
          userId: user.id,
          source: { kind: 'checkin', id: user.id },
          reasonCode: 'checkin_daily',
          log: { reason: '签到' },
        },
        { amount: 1000, origin: 'reward', bucket: 'checkin' },
      )
    })

    const opened = await openPaymentDispute({
      provider: 'simulator',
      providerAccountKey: SIM_ACCOUNT,
      providerDisputeId: `disp-${randomUUID()}`,
      rechargeOrderId: order.id,
      amountMinor: 1000n,
      currency: 'CNY',
      reasonCode: 'fraudulent',
    })

    expect(opened.recoveryCase?.pointsHeld).toBe(300n)
    expect(opened.recoveryCase?.outstandingPoints).toBe(700n)
    const acct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(acct.generalBalance).toBe(0)
    expect(acct.generalFrozen).toBe(300)
    expect(acct.checkinBalance).toBe(1000)
    expect(acct.checkinFrozen).toBe(0)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('storefront affordable filter and /auth/me reflect dual-bucket cap and lazy expiry', async () => {
    const { user } = await createTestUser(nextEmail('affordable'), 'pass123', 'user', 0)
    const { accessToken } = await loginAs(user.email, 'pass123')

    // 80 general + 200 checkin at 20% cap -> max affordable price is min(280, floor(80*10000/8000)) = 100!
    await prisma.$transaction(async tx => {
      await creditInTx(
        tx,
        {
          operationKey: `aff-gen:${user.id}`,
          userId: user.id,
          source: { kind: 'recharge', id: user.id },
          reasonCode: 'recharge_credit',
          log: { reason: '充值' },
        },
        { amount: 80, origin: 'recharge', bucket: 'general' },
      )
      await creditInTx(
        tx,
        {
          operationKey: `aff-ck:${user.id}`,
          userId: user.id,
          source: { kind: 'checkin', id: user.id },
          reasonCode: 'checkin_daily',
          log: { reason: '签到' },
        },
        { amount: 200, origin: 'reward', bucket: 'checkin' },
      )
    })

    await createProductWithOffer({
      data: { name: '刚好可买100', type: '网络节点', description: 'ok', status: 'active', price: 100, deliveryMode: 'instant_fixed', fixedContent: 'A' },
    })
    await createProductWithOffer({
      data: { name: '超出通用上限101', type: '网络节点', description: 'no', status: 'active', price: 101, deliveryMode: 'instant_fixed', fixedContent: 'B' },
    })

    const meRes = await api.get('/api/auth/me').set(authHeader(accessToken)).expect(200)
    expect(meRes.body).toMatchObject({
      points: 280,
      generalPoints: 80,
      checkinPoints: 200,
      checkinDeductMaxBps: 2000,
    })

    const prodRes = await api.get('/api/products?affordable=true').set(authHeader(accessToken)).expect(200)
    const names = (prodRes.body.items as Array<{ name: string }>).map(p => p.name)
    expect(names).toContain('刚好可买100')
    expect(names).not.toContain('超出通用上限101')

    // Admin point sources endpoint exposes bucket breakdown
    const sources = await getUserPointSources(user.id)
    expect(sources).toMatchObject({ balance: 280, generalBalance: 80, checkinBalance: 200 })

    // P2-04: Real HTTP contract for GET /api/points/wallet matches frontend WalletBreakdown DTO
    const walletRes = await api.get('/api/points/wallet').set(authHeader(accessToken)).expect(200)
    expect(walletRes.body).toMatchObject({
      totalBalance: 280,
      generalBalance: 80,
      checkinBalance: 200,
      frozenBalance: 0,
      generalFrozen: 0,
      checkinFrozen: 0,
      expiringSoonCheckinPoints: 0,
      nextCheckinExpiresAt: null,
      checkinDeductMaxBps: 2000,
      checkinPointsTtlDays: 180,
    })
    expect(walletRes.body.checkinLots).toHaveLength(1)
    expect(walletRes.body.checkinLots[0]).toMatchObject({
      availablePoints: 200,
      frozenPoints: 0,
      expiresAt: null,
      graceApplied: false,
    })
  })

  it('P1-03: admin check-in adjustment retry across TTL config change replays cleanly without 409', async () => {
    const { user: admin } = await createTestUser(nextEmail('p103-admin'), 'pass123', 'admin', 0)
    const { user: target } = await createTestUser(nextEmail('p103-target'), 'pass123', 'user', 0)
    const key = randomUUID()

    const first = await adjustUserPoints(admin.id, target.id, 'add', 50, '活动补发', key, { bucket: 'checkin' })
    expect(first).toMatchObject({ newBalance: 50, generalBalance: 0, checkinBalance: 50, bucket: 'checkin' })

    // Change TTL (equivalent to crossing Shanghai midnight where derived expiresAt shifts)
    await updateSystemConfig(admin.id, 'checkinPointsTtlDays', 90)
    const replay = await adjustUserPoints(admin.id, target.id, 'add', 50, '活动补发', key, { bucket: 'checkin' })
    expect(replay).toMatchObject({ newBalance: 50, generalBalance: 0, checkinBalance: 50, bucket: 'checkin' })

    // Only one lot of 50 exists
    const lots = await prisma.pointLot.findMany({ where: { userId: target.id, bucket: 'checkin' } })
    expect(lots).toHaveLength(1)
    expect(lots[0].availablePoints).toBe(50)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P1-04: legacy pre-hold order (fundsHeld=false) fallback debit strictly uses general bucket and never drains check-in points', async () => {
    const { user: buyer } = await createTestUser(nextEmail('p104-buyer'), 'pass123', 'user', 0)
    const product = await createProductWithOffer({
      data: { name: '遗留人工商品', type: '网络节点', description: 'legacy', status: 'active', price: 60, stock: 5, deliveryMode: 'manual_service' },
    })
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `p104-ck:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'checkin', id: buyer.id },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到' },
        },
        { amount: 100, origin: 'reward', bucket: 'checkin' },
      ),
    )

    const legacyOrder = await prisma.order.create({
      data: {
        userId: buyer.id,
        productId: product.id,
        price: 60,
        status: 'delivered',
        deliveryModeSnapshot: 'manual_service',
        holdingPoints: 60,
        fundsHeld: false,
      },
    })

    // With 0 general + 100 checkin, legacy capture MUST fail with POINT_INSUFFICIENT (never touch checkin!)
    await expect(
      prisma.$transaction(tx =>
        captureHeldOrder(tx, { id: legacyOrder.id, userId: buyer.id, holdingPoints: 60, fundsHeld: false }, '遗留自动关单'),
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.code === 'POINT_INSUFFICIENT')

    const afterFail = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: buyer.id } })
    expect(afterFail).toMatchObject({ balance: 100, generalBalance: 0, checkinBalance: 100 })

    // Top up 60 general -> succeeds from general only, leaving all 100 checkin untouched
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `p104-gen:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'recharge', id: buyer.id },
          reasonCode: 'recharge_credit',
          log: { reason: '充值' },
        },
        { amount: 60, origin: 'recharge', bucket: 'general' },
      ),
    )
    const bal = await prisma.$transaction(tx =>
      captureHeldOrder(tx, { id: legacyOrder.id, userId: buyer.id, holdingPoints: 60, fundsHeld: false }, '遗留自动关单'),
    )
    expect(bal).toBe(100)
    const afterOk = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: buyer.id } })
    expect(afterOk).toMatchObject({ balance: 100, generalBalance: 0, checkinBalance: 100 })
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P1-05 & P2-05: manual-service reserve uses single clock for 409 CHECKOUT_CHANGED, and historical pre-upgrade orders are excluded from subsidy stats after stock migration', async () => {
    const { user: buyer } = await createTestUser(nextEmail('p105-buyer'), 'pass123', 'user', 0)
    await prisma.user.update({ where: { id: buyer.id }, data: { emailVerified: new Date() } })

    const manualProduct = await createProductWithOffer({
      data: { name: '人工单双桶测试', type: '网络节点', description: 'manual', status: 'active', price: 100, stock: 5, deliveryMode: 'manual_service' },
    })
    const offerId = await getDefaultOfferId(manualProduct.id)

    // Pre-upgrade check-in lot landed in 'general', spent partially on a historical order (checkinPointsUsed = 0)
    const preUpgradeLotId = await prisma.$transaction(async tx => {
      const ck = await creditInTx(
        tx,
        {
          operationKey: `checkin:${buyer.id}:2026-12-01`,
          userId: buyer.id,
          source: { kind: 'checkin', id: `${buyer.id}:2026-12-01` },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到' },
        },
        { amount: 150, origin: 'reward', bucket: 'general' },
      )
      const histOrder = await tx.order.create({
        data: {
          userId: buyer.id,
          productId: manualProduct.id,
          offerId,
          price: 50,
          status: 'completed',
          deliveryModeSnapshot: 'instant_fixed',
          checkinPointsUsed: 0,
          generalPointsUsed: 0,
        },
      })
      await spendInTx(
        tx,
        {
          operationKey: `order:${histOrder.id}:spend`,
          userId: buyer.id,
          source: { kind: 'order', id: histOrder.id },
          reasonCode: 'order_spend',
          log: { reason: '历史订单支付', orderId: histOrder.id },
        },
        { amount: 50, buckets: ['general'] },
      )
      return (await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: ck.operationId } })).id
    })

    // Run stock migration on the remaining 100 available points
    const mig = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(mig.conservation.ok).toBe(true)

    // P2-05: Dashboard subsidy stats MUST remain 0 for the pre-upgrade order (not retroactively counted!)
    const statsBeforeNewOrder = await getStats()
    expect(statsBeforeNewOrder.checkinSubsidy).toMatchObject({ held: 0, consumed: 0, refunded: 0, net: 0 })

    // Verify old lot stayed bucket='general' with reclassifiedPoints=100 while child lot is bucket='checkin'
    const oldLot = await prisma.pointLot.findUniqueOrThrow({ where: { id: preUpgradeLotId } })
    expect(oldLot).toMatchObject({ bucket: 'general', consumedPoints: 50, reclassifiedPoints: 100, availablePoints: 0 })

    // Now test P1-05 manual-service hold T13: give 100 general + expiring check-in lot
    const soonExpiry = new Date(Date.now() + 60 * 60_000)
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `p105-gen:${buyer.id}`,
          userId: buyer.id,
          source: { kind: 'recharge', id: buyer.id },
          reasonCode: 'recharge_credit',
          log: { reason: '充值' },
        },
        { amount: 100, origin: 'recharge', bucket: 'general' },
      ),
    )
    // Set expiry on buyer's checkin lot so it expires right before submit
    await prisma.pointLot.updateMany({ where: { userId: buyer.id, bucket: 'checkin' }, data: { expiresAt: soonExpiry } })
    const preview = await getCheckoutPreview(buyer.id, manualProduct.id, offerId)
    expect(preview).toMatchObject({ chargeType: 'hold', checkinPointsUsed: 20, generalPointsUsed: 80 })

    await prisma.pointLot.updateMany({ where: { userId: buyer.id, bucket: 'checkin' }, data: { expiresAt: new Date(Date.now() - 5_000) } })
    await expect(
      createOrder(buyer.id, manualProduct.id, {
        offerId,
        expectedPrice: 100,
        expectedCheckoutVersion: preview.checkoutVersion,
        useCheckinPoints: true,
        expectedCheckinCapBps: preview.checkinCapBps,
        expectedGeneralPointsUsed: preview.generalPointsUsed,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 409 && e.code === 'CHECKOUT_CHANGED')
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P2-R2-02: GET /api/points/wallet masks un-swept expired availablePoints to 0 on partially-frozen check-in lots', async () => {
    const email = nextEmail('p2r2-wallet')
    const { user } = await createTestUser(email, 'pass123', 'user', 0)
    const { accessToken } = await loginAs(email, 'pass123')
    const future = new Date(Date.now() + 60 * 60_000)

    await prisma.$transaction(async tx => {
      await creditInTx(
        tx,
        {
          operationKey: `p2r2-ck:${user.id}`,
          userId: user.id,
          source: { kind: 'checkin', id: user.id },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到' },
        },
        { amount: 100, origin: 'reward', bucket: 'checkin', expiresAt: future },
      )
      await reserveInTx(
        tx,
        {
          operationKey: `p2r2-res:${user.id}`,
          userId: user.id,
          source: { kind: 'order', id: 'p2r2' },
          reasonCode: 'order_reserve',
          log: { reason: '人工订单冻结' },
        },
        { amount: 40, split: { checkin: 40, general: 0 } },
      )
    })

    // Expire the lot without running background sweep yet (availablePoints=60 in DB, frozenPoints=40)
    await prisma.pointLot.updateMany({
      where: { userId: user.id, bucket: 'checkin' },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    })

    const walletRes = await api.get('/api/points/wallet').set(authHeader(accessToken)).expect(200)
    expect(walletRes.body).toMatchObject({
      totalBalance: 0,
      generalBalance: 0,
      checkinBalance: 0,
      frozenBalance: 40,
      generalFrozen: 0,
      checkinFrozen: 40,
    })
    expect(walletRes.body.checkinLots).toHaveLength(1)
    expect(walletRes.body.checkinLots[0]).toMatchObject({
      availablePoints: 0,
      frozenPoints: 40,
    })
  })
})
