import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { badRequest, paymentStateUnknown } from '../lib/httpError.js'
import { prisma } from '../lib/prisma.js'
import { paymentSettingsDefinition } from '../modules/admin/paymentSettings.js'
import { applyConfirmedPayment } from '../modules/payment/events/applyConfirmedPayment.js'
import { MANUAL_PAYMENT_RESOLUTION } from '../modules/payment/events/manualResolution.js'
import { buildNormalizedPaymentPayload, hashNormalizedPayload, recordNormalizedPaymentFact, recordPaymentObservation } from '../modules/payment/observations/record.js'
import { stripeProvider } from '../modules/payment/providers/stripe/index.js'
import { readVmqfoxMaintenance, VmqfoxCreateRejected } from '../modules/payment/providers/vmqfox/availability.js'
import { recoverUnknownPayments } from '../modules/payment/workers/index.js'
import * as providerRegistry from '../modules/payment/providers/registry.js'
import type { NormalizedPayment, CreateProviderPaymentInput } from '../modules/payment/providers/types.js'
import { vmqfoxProvider } from '../modules/payment/providers/vmqfox/index.js'
import { wechatPayProvider } from '../modules/payment/providers/wechatPay/index.js'
import { toNormalizedPayment, type WechatTransaction } from '../modules/payment/providers/wechatPay/mapping.js'
import { resolveReconcileRequiredOrder } from '../modules/payment/reconciliation/service.js'
import { api, authHeader, createTestUser, loginAs } from './helpers.js'
import { expectOpenApiRequest, expectStrictOpenApiResponse } from './openapiContract.js'

const maintenancePath = '/api/admin/integrations/payments/vmqfox/maintenance'
const initialRecharge = { ...config.recharge }
const initialIntegrationKey = config.integrationCredentialsEncKey
const vmqBody = { currency: 'CNY', amountMinor: '5000', amountSource: 'custom', provider: 'vmqfox', paymentMethod: 'wechat' }
const usingStripe = (switchFromOrderId: string) => ({ ...vmqBody, provider: 'stripe', paymentMethod: 'wechat_pay', switchFromOrderId })

async function actor(role: 'admin' | 'user') {
  const account = await createTestUser(`${randomUUID()}@test.local`, 'fixture-test-password', role)
  const login = await loginAs(account.user.email, account.password)
  return { id: account.user.id, headers: authHeader(login.accessToken) }
}

function quote(headers: Record<string, string>, body = vmqBody) {
  return api.post('/api/recharge/quotes').set(headers).send(body)
}

function create(headers: Record<string, string>, quoteId: string, key = randomUUID()) {
  return api.post('/api/recharge/orders').set(headers).set('Idempotency-Key', key).send({ quoteId })
}

function configuration(headers: Record<string, string>) {
  return api.get('/api/recharge/config?currency=CNY').set(headers)
}

function vmqPayment(input: CreateProviderPaymentInput) {
  return {
    amountMinor: input.amountMinor, requestIdempotencyKey: input.requestIdempotencyKey,
    status: 'requires_action' as const, providerPaymentId: input.paymentAttemptId,
    action: { type: 'qr_code' as const, content: 'wxp:fixture', display: 'text' as const, expiresAt: new Date(Date.now() + 60_000).toISOString() },
  }
}

function stripePayment(input: CreateProviderPaymentInput) {
  const id = `cs_${input.paymentAttemptId}`
  return {
    amountMinor: input.amountMinor, requestIdempotencyKey: input.requestIdempotencyKey,
    status: 'requires_action' as const, providerPaymentId: id, providerOrderId: id,
    action: { type: 'redirect' as const, url: 'https://checkout.stripe.com/c/pay/fixture', expiresAt: new Date(Date.now() + 60_000).toISOString() },
  }
}

function errorDetail(body: { error: { details: Array<{ field: string; message: string }> } }, field: string) {
  const detail = body.error.details.find(value => value.field === field)
  if (!detail) throw new Error(`Missing error detail ${field}`)
  return detail.message
}

function closeFact(provider: 'vmqfox' | 'stripe', paymentId: string): NormalizedPayment {
  return {
    status: 'cancelled', amountMinor: 5000n, quotedAmountMinor: 5000n, currency: 'CNY',
    quotedPaymentMethod: provider === 'stripe' ? 'wechat_pay' : 'wechat',
    providerPaymentId: paymentId, providerCaptureId: null, providerAccountKey: provider,
    providerOrderId: provider === 'stripe' ? paymentId : undefined, immutableStateVersion: 'closed',
  }
}

async function acceptVmqOrder(headers: Record<string, string>) {
  vi.spyOn(vmqfoxProvider, 'createPayment').mockImplementation(async input => vmqPayment(input))
  const accepted = await quote(headers).expect(201)
  const { body } = await create(headers, accepted.body.quoteId).expect(201)
  return { orderId: body.orderId as string, attemptId: body.activeAttempt.id as string }
}

async function acceptWechatOrder(headers: Record<string, string>, transaction: WechatTransaction) {
  const mchid = 'wechat-routing-merchant'
  const appid = 'wechat-routing-app'
  const providerAccountKey = `wechat_pay:${mchid}`
  config.recharge.enabledProviders = ['wechat_pay']
  config.recharge.registeredProviders = ['wechat_pay']
  vi.spyOn(wechatPayProvider, 'selectAccount').mockResolvedValue({ providerAccountKey })
  vi.spyOn(wechatPayProvider, 'createPayment').mockImplementation(async input => vmqPayment(input))
  const advertised = await quote(headers, { ...vmqBody, provider: 'wechat_pay', paymentMethod: 'native' }).expect(201)
  const { body } = await create(headers, advertised.body.quoteId).expect(201)
  const attemptId: string = body.activeAttempt.id
  const payment = toNormalizedPayment({
    providerAccountKey, expectedMchid: mchid, expectedAppid: appid,
    transaction: { mchid, appid, out_trade_no: attemptId, trade_state: 'CLOSED', ...transaction },
  })
  vi.spyOn(wechatPayProvider, 'closePayment').mockResolvedValue({
    status: 'cancelled', providerPaymentId: attemptId, immutableStateVersion: `CLOSED:${attemptId}`,
  })
  vi.spyOn(wechatPayProvider, 'queryPayment').mockResolvedValue(payment)
  return { orderId: body.orderId as string, attemptId, payment }
}

async function rejectVmqOrder(headers: Record<string, string>) {
  vi.spyOn(vmqfoxProvider, 'createPayment').mockRejectedValue(new VmqfoxCreateRejected('monitor_offline', 'fixture refusal'))
  const advertised = await quote(headers).expect(201)
  const key = randomUUID()
  const refusal = await create(headers, advertised.body.quoteId, key).expect(409)
  return { orderId: errorDetail(refusal.body, 'orderId'), key }
}

async function lateSuccessForSource(orderId: string) {
  const attempt = await prisma.paymentAttempt.findFirstOrThrow({ where: { paymentIntent: { rechargeOrderId: orderId } } })
  const payment: NormalizedPayment = { ...closeFact('vmqfox', attempt.id), status: 'succeeded', immutableStateVersion: 'late' }
  const event = await recordNormalizedPaymentFact({
    source: 'provider_query', provider: 'vmqfox', providerAccountKey: 'vmqfox', paymentAttemptId: attempt.id, payment,
  })
  expect(await applyConfirmedPayment(event.id)).toMatchObject({ outcome: 'reconcile_required' })
  vi.spyOn(vmqfoxProvider, 'queryPayment').mockResolvedValue(payment)
}

async function activateDatabaseVmq(adminId: number) {
  const managed = paymentSettingsDefinition('vmqfox').api
  const draft = await managed.save(adminId, {
    expectedVersion: 0,
    settings: { provider: 'vmqfox', mode: 'live', merchantId: 'routing-fixture', baseUrl: 'https://pay.snowvictor.com', maxAmountMinor: '10000', requestTimeoutMs: 5000 },
    credentials: { provider: 'vmqfox', merchantKey: 'routing-fixture-only' },
  })
  await managed.test(adminId, draft.version)
  return managed.activate(adminId, draft.version)
}

beforeEach(async () => {
  await prisma.rechargeProviderMaintenance.deleteMany()
  Object.assign(config.recharge, {
    mode: 'live', acceptNewOrders: true, enabledCurrencies: ['CNY'], webhookPublicBaseUrl: 'https://app.example.test',
    enabledProviders: ['vmqfox', 'stripe'], registeredProviders: ['vmqfox', 'stripe'],
  })
  config.integrationCredentialsEncKey = 'ac'.repeat(32)
  await prisma.rechargePricePolicy.create({ data: {
    code: 'cny-routing-fixture', version: 1, currency: 'CNY', currencyScale: 2,
    pointsNumerator: 1n, pointsDenominator: 1n, status: 'active', effectiveAt: new Date(),
    minAmountMinor: 100n, maxAmountMinor: 60_000n, amountStepMinor: 100n,
    dailyLimitMinor: 60_000n, monthlyLimitMinor: 100_000n, limitTimeZone: 'Asia/Shanghai',
  } })
  for (const [name, provider, minimum, methods] of [
    ['vmqfox', vmqfoxProvider, 100n, ['wechat', 'alipay']],
    ['stripe', stripeProvider, 5000n, ['wechat_pay', 'card']],
    ['wechat_pay', wechatPayProvider, 100n, ['native']],
  ] as const) {
    vi.spyOn(provider, 'selectAccount').mockResolvedValue({ providerAccountKey: name })
    vi.spyOn(provider, 'getCapabilities').mockResolvedValue({
      capabilityVersion: 'routing-test', capabilityDigest: name,
      paymentMethods: [...methods], supportedCurrencies: ['CNY'],
      minimumAmountMinor: minimum, maximumAmountMinor: 100_000n,
      actionTypes: [name === 'stripe' ? 'redirect' : 'qr_code'],
      supportsBuyerApprovalCapture: false, supportsRefunds: false, supportsPartialRefund: false,
      supportsDisputes: false, supportsReconciliation: false,
    })
  }
})

afterEach(async () => {
  await prisma.rechargeProviderMaintenance.deleteMany()
  vi.restoreAllMocks()
  Object.assign(config.recharge, initialRecharge)
  config.integrationCredentialsEncKey = initialIntegrationKey
})

describe('recharge payment routing', () => {
  it('gates maintenance by MFA and permission, audits CAS once and projects legacy maintenance', async () => {
    const admin = await actor('admin')
    const buyer = await actor('user')
    await api.get(maintenancePath).expect(401)
    await api.get(maintenancePath).set(buyer.headers).expect(403)
    const session = await prisma.refreshToken.findFirstOrThrow({ where: { userId: admin.id, revoked: false } })
    const noMfa = jwt.sign({ userId: admin.id, role: 'admin', sid: session.sessionId }, config.jwtSecret, { expiresIn: '15m' })
    await api.put(maintenancePath).set(authHeader(noMfa)).send({ enabled: true, expectedVersion: 0 }).expect(403)

    const previousQuote = await quote(buyer.headers).expect(201)
    const initial = await configuration(buyer.headers).expect(200)
    expect(initial.body.effectiveMinAmountMinor).toBe('100')
    expect(initial.body.providers[1].paymentMethods[0]).toMatchObject({
      effectiveMinAmountMinor: '5000', effectiveMaxAmountMinor: '60000',
    })

    await api.put(maintenancePath).set(admin.headers)
      .send({ enabled: true, endsAt: '2027-01-01T00:00:00+25:00', expectedVersion: 0 }).expect(400)
    await api.put(maintenancePath).set(admin.headers)
      .send({ enabled: true, endsAt: '2000-01-01T00:00:00+08:00', expectedVersion: 0 }).expect(400)
    const input = { enabled: true, endsAt: null, expectedVersion: 0 }
    expectOpenApiRequest(input, 'PUT', maintenancePath)
    const updates = await Promise.all([1, 2].map(() => api.put(maintenancePath).set(admin.headers).send(input)))
    expect(updates.map(response => response.status).sort()).toEqual([200, 409])
    const current = await api.get(maintenancePath).set(admin.headers).expect(200)
    expectStrictOpenApiResponse(current, 'GET', maintenancePath)
    expect(current.body).toMatchObject({ enabled: true, active: true, version: 1, providerDisabled: false })
    const log = await prisma.adminLog.findMany({ where: { actionCode: 'payment.vmqfox.maintenance' } })
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ adminUserId: admin.id, detailSafe: { before: { enabled: false }, after: { enabled: true } } })
    expect(await prisma.integrationConfigRevision.count()).toBe(0)

    const during = await configuration(buyer.headers).expect(200)
    expectStrictOpenApiResponse(during, 'GET', '/api/recharge/config')
    expect(during.body).toMatchObject({ effectiveMinAmountMinor: '5000', vmqfoxMaintenance: { active: true } })
    for (const response of [
      await quote(buyer.headers).expect(503),
      await create(buyer.headers, previousQuote.body.quoteId).expect(503),
    ]) expect(response.body.error.details).toContainEqual({ field: 'reason', message: 'maintenance' })
    expect(await prisma.rechargeOrder.count()).toBe(0)
    expect(await prisma.rechargeLimitReservation.count()).toBe(0)

    config.recharge.enabledProviders = ['stripe']
    expect((await configuration(buyer.headers)).body.vmqfoxMaintenance.active).toBe(false)
    expect((await api.get(maintenancePath).set(admin.headers)).body.providerDisabled).toBe(true)
    await prisma.adminAuthorization.update({ where: { userId: admin.id }, data: { tier: 'operator' } })
    await api.get(maintenancePath).set(admin.headers).expect(403)
    await api.put(maintenancePath).set(admin.headers).send({ enabled: false, expectedVersion: 1 }).expect(403)
  })

  it('rolls back maintenance when the audit insert fails', async () => {
    const admin = await actor('admin')
    await prisma.$executeRaw`CREATE FUNCTION "test_recharge_audit_failure"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test maintenance audit failure'; END;
    $$`
    try {
      await prisma.$executeRaw`CREATE TRIGGER "test_recharge_audit_failure" BEFORE INSERT ON "AdminLog"
        FOR EACH ROW WHEN (NEW."actionCode" = 'payment.vmqfox.maintenance') EXECUTE FUNCTION "test_recharge_audit_failure"()`
      await api.put(maintenancePath).set(admin.headers).send({ enabled: true, expectedVersion: 0 }).expect(500)
      expect(await prisma.rechargeProviderMaintenance.count()).toBe(0)
      expect(await prisma.adminLog.count({ where: { actionCode: 'payment.vmqfox.maintenance' } })).toBe(0)
    } finally {
      await prisma.$executeRaw`DROP TRIGGER IF EXISTS "test_recharge_audit_failure" ON "AdminLog"`
      await prisma.$executeRaw`DROP FUNCTION "test_recharge_audit_failure"()`
    }
  })

  it('blocks database VMQ after env removal, then reopens at the absolute end time', async () => {
    const admin = await actor('admin')
    const buyer = await actor('user')
    await activateDatabaseVmq(admin.id)
    config.recharge.enabledProviders = ['stripe']
    await quote(buyer.headers).expect(201)
    const endsAt = new Date(Date.now() + 60_000).toISOString()
    await api.put(maintenancePath).set(admin.headers).send({ enabled: true, endsAt, expectedVersion: 0 }).expect(200)
    await quote(buyer.headers).expect(503)
    expect((await readVmqfoxMaintenance(prisma, new Date(Date.parse(endsAt) - 1)))?.active).toBe(true)
    expect((await readVmqfoxMaintenance(prisma, new Date(endsAt)))?.active).toBe(false)
    expect(await prisma.integrationConfigRevision.count()).toBe(1)
    await prisma.rechargeProviderMaintenance.update({ where: { provider: 'vmqfox' }, data: { endsAt: new Date(0) } })
    expect((await api.get(maintenancePath).set(admin.headers)).body).toMatchObject({ active: false, version: 1 })
    await quote(buyer.headers).expect(201)
  })

  it('completes deterministic refusal before replying and permits exactly one linked Stripe order', async () => {
    const buyer = await actor('user')
    const outsider = await actor('user')
    const createdVmq = vi.spyOn(vmqfoxProvider, 'createPayment')
      .mockRejectedValue(new VmqfoxCreateRejected('monitor_offline', 'fixture rejection'))
    const createdStripe = vi.spyOn(stripeProvider, 'createPayment').mockImplementation(async input => ({
      requestIdempotencyKey: input.requestIdempotencyKey,
      providerPaymentId: 'cs_routing_fixture', providerOrderId: 'cs_routing_fixture',
      status: 'requires_action', amountMinor: 5000n,
      action: { type: 'redirect', url: 'https://checkout.stripe.com/c/pay/fixture', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    }))
    const first = await quote(buyer.headers).expect(201)
    const key = randomUUID()
    const failed = await create(buyer.headers, first.body.quoteId, key).expect(409)
    expectStrictOpenApiResponse(failed, 'POST', '/api/recharge/orders')
    expect(failed.body.error.details).toContainEqual({ field: 'reason', message: 'monitor_offline' })
    const orderId = failed.body.error.details.find((detail: { field: string }) => detail.field === 'orderId').message as string
    expect(await prisma.rechargeIdempotencyRecord.findFirst({ where: { key } })).toMatchObject({
      status: 'completed', resultId: orderId,
    })
    expect(await prisma.paymentAttempt.findFirst()).toMatchObject({
      terminalEvidence: { kind: 'create_rejected', reason: 'monitor_offline' },
    })
    expect(await prisma.rechargeLimitReservation.count({ where: { status: 'reserved' } })).toBe(0)
    const replay = await create(buyer.headers, first.body.quoteId, key).expect(201)
    expect(replay.body).toMatchObject({ orderId, status: 'failed', stripeSwitch: { eligible: true } })
    expect(createdVmq).toHaveBeenCalledTimes(1)
    await quote(outsider.headers, usingStripe(orderId)).expect(404)
    await quote(buyer.headers, { ...usingStripe(orderId), paymentMethod: 'card' }).expect(409)
    const duplicate = await Promise.all([1, 2].map(() => quote(buyer.headers, usingStripe(orderId)).expect(201)))
    const pair = await Promise.all(duplicate.map(q => create(buyer.headers, q.body.quoteId).expect(201)))
    expect(pair[0].body.orderId).toBe(pair[1].body.orderId)
    expect(createdStripe).toHaveBeenCalled()
    expect(await prisma.rechargePaymentSwitch.count()).toBe(1)
    expect(await prisma.rechargeOrder.count()).toBe(2)
    expect(await prisma.rechargeLimitReservation.count({ where: { status: 'reserved' } })).toBe(2)

    const detail = await api.get(`/api/recharge/orders/${orderId}`).set(buyer.headers).expect(200)
    expectStrictOpenApiResponse(detail, 'GET', '/api/recharge/orders/{id}')
    const list = await api.get('/api/recharge/orders').set(buyer.headers).expect(200)
    expect(list.body.items.find((item: { orderId: string }) => item.orderId === orderId).stripeSwitch)
      .toEqual(detail.body.stripeSwitch)
    expect(detail.body.stripeSwitch).toMatchObject({ eligible: false, successorOrderId: pair[0].body.orderId })

    // A verified late payment may enter reconciliation, but a live successor blocks both manual steps.
    const original = await prisma.rechargeOrder.update({
      where: { id: orderId }, data: { status: 'reconcile_required' }, include: { paymentIntent: { include: { attempts: true } } },
    })
    const attempt = original.paymentIntent!.attempts[0]
    await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { providerPaymentId: 'late-vmq' } })
    const payment = {
      status: 'succeeded' as const, providerPaymentId: 'late-vmq', providerCaptureId: null,
      amountMinor: 5000n, currency: 'CNY' as const, providerAccountKey: original.providerAccountKey, immutableStateVersion: 'late',
    }
    vi.spyOn(vmqfoxProvider, 'queryPayment').mockResolvedValue(payment)
    await expect(resolveReconcileRequiredOrder({ orderId, action: 'credit', actorUserId: buyer.id }))
      .rejects.toThrow('关联充值仍可付款')

    const normalizedPayload = { ...buildNormalizedPaymentPayload(payment), orderId, action: 'credit', actorUserId: buyer.id }
    const queued = await recordPaymentObservation({
      provider: original.provider, providerAccountKey: original.providerAccountKey, source: 'reconciliation',
      verificationMethod: 'authenticated_provider_api', paymentAttemptId: attempt.id,
      providerPaymentId: payment.providerPaymentId, dedupeKey: 'queued-routing-fixture',
      eventType: MANUAL_PAYMENT_RESOLUTION, payloadSha256: hashNormalizedPayload(normalizedPayload), normalizedPayload,
    })
    await expect(applyConfirmedPayment(queued.id)).resolves.toMatchObject({
      outcome: 'ignored',
      blockingRelatedOrder: { id: pair[0].body.orderId, status: 'pending_payment' },
    })
    expect(await prisma.rechargeCredit.count()).toBe(0)
  })

  it('waits for provider-terminal proof before allowing a payable VMQFox order to switch', async () => {
    const buyer = await actor('user')
    vi.spyOn(vmqfoxProvider, 'createPayment').mockImplementation(async input => ({
      amountMinor: input.amountMinor, requestIdempotencyKey: input.requestIdempotencyKey,
      status: 'requires_action', providerPaymentId: 'vmq-route-pending',
      action: { type: 'qr_code', content: 'wxp:fixture', display: 'text', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    }))
    vi.spyOn(vmqfoxProvider, 'closePayment').mockResolvedValue({
      status: 'processing', providerPaymentId: 'vmq-route-pending', immutableStateVersion: 'pending',
    })
    const remote = {
      providerPaymentId: 'vmq-route-pending', providerCaptureId: null, amountMinor: 5000n,
      quotedAmountMinor: 5000n, quotedPaymentMethod: 'wechat', currency: 'CNY' as const,
      providerAccountKey: 'vmqfox',
    }
    const query = vi.spyOn(vmqfoxProvider, 'queryPayment').mockResolvedValue({
      ...remote, status: 'processing', immutableStateVersion: 'pending',
    })
    const acceptedQuote = await quote(buyer.headers).expect(201)
    const { body: accepted } = await create(buyer.headers, acceptedQuote.body.quoteId).expect(201)
    const cancel = () => api.post(`/api/recharge/orders/${accepted.orderId}/cancel`)
      .set(buyer.headers).set('Idempotency-Key', randomUUID()).send({}).expect(200)
    expect((await cancel()).body).toMatchObject({ status: 'closure_pending', stripeSwitch: { eligible: false } })
    await quote(buyer.headers, usingStripe(accepted.orderId)).expect(409)
    expect(await prisma.rechargeLimitReservation.count({ where: { status: 'reserved' } })).toBe(2)
    query.mockResolvedValue({ ...remote, status: 'cancelled', immutableStateVersion: 'closed' })
    const closed = await cancel()
    expectStrictOpenApiResponse(closed, 'POST', '/api/recharge/orders/{id}/cancel')
    expect(closed.body).toMatchObject({ status: 'cancelled', stripeSwitch: { eligible: true } })
    expect(await prisma.rechargeLimitReservation.count({ where: { status: 'reserved' } })).toBe(0)
    await quote(buyer.headers, usingStripe(accepted.orderId)).expect(201)
  })

  it('recovers an order committed before maintenance with its original account revision and request key', async () => {
    const admin = await actor('admin')
    const buyer = await actor('user')
    const { activeRevisionId } = await activateDatabaseVmq(admin.id)
    expect(activeRevisionId).toBeTruthy()
    const resolveProvider = vi.spyOn(providerRegistry, 'resolveHistoricalProvider').mockResolvedValue(vmqfoxProvider)
    let enter!: () => void
    let release!: () => void
    const providerEntered = new Promise<void>(resolve => { enter = resolve })
    const mayReturn = new Promise<void>(resolve => { release = resolve })
    const providerCreate = vi.spyOn(vmqfoxProvider, 'createPayment').mockImplementationOnce(async () => {
      enter()
      await mayReturn
      throw paymentStateUnknown()
    }).mockImplementation(async input => vmqPayment(input))
    const advertised = await quote(buyer.headers).expect(201)
    const key = randomUUID()
    const first = create(buyer.headers, advertised.body.quoteId, key).then(response => response)
    try {
      await Promise.race([providerEntered, first.then(() => { throw new Error('VMQ create was never reached') })])
      const committed = await prisma.rechargeOrder.findUniqueOrThrow({ where: { quoteId: advertised.body.quoteId } })
      expect(committed.providerCredentialRevisionId).toBe(activeRevisionId)
      await api.put(maintenancePath).set(admin.headers).send({ enabled: true, expectedVersion: 0 }).expect(200)
      await quote(buyer.headers).expect(503)
    } finally {
      release()
      await first
    }
    expect((await first).body.error.code).toBe('PAYMENT_STATE_UNKNOWN')
    const replay = await create(buyer.headers, advertised.body.quoteId, key).expect(201)
    expect(replay.body).toMatchObject({ orderId: errorDetail((await first).body, 'orderId'), status: 'pending_payment' })
    expect(resolveProvider.mock.calls).toEqual([['vmqfox', activeRevisionId], ['vmqfox', activeRevisionId]])
    expect(providerCreate.mock.calls[0][0].requestIdempotencyKey).toBe(providerCreate.mock.calls[1][0].requestIdempotencyKey)
    expect(await prisma.rechargeOrder.count()).toBe(1)
  })

  it('blocks both switch quote and order when a verified success event has already landed', async () => {
    const buyer = await actor('user')
    const { orderId } = await rejectVmqOrder(buyer.headers)
    const quoted = await quote(buyer.headers, usingStripe(orderId)).expect(201)
    const attempt = await prisma.paymentAttempt.findFirstOrThrow({ where: { paymentIntent: { rechargeOrderId: orderId } } })
    await recordNormalizedPaymentFact({
      source: 'provider_query', provider: 'vmqfox', providerAccountKey: 'vmqfox', paymentAttemptId: attempt.id,
      payment: { ...closeFact('vmqfox', attempt.id), status: 'succeeded' },
    })
    await quote(buyer.headers, usingStripe(orderId)).expect(409)
    await create(buyer.headers, quoted.body.quoteId).expect(409)
    expect(await prisma.rechargePaymentSwitch.count()).toBe(0)
    expect(await prisma.rechargeQuote.findUnique({ where: { id: quoted.body.quoteId } })).toMatchObject({ consumedAt: null })
  })

  it('uses new keys for retries and rejects expired, consumed or over-quota switch quotes', async () => {
    const buyer = await actor('user')
    const { orderId, key } = await rejectVmqOrder(buyer.headers)
    const retryQuote = await quote(buyer.headers, { ...vmqBody, amountMinor: '60000' }).expect(201)
    const conflict = await create(buyer.headers, retryQuote.body.quoteId, key).expect(409)
    expect(conflict.body.error.code).toBe('CONFLICT')
    vi.mocked(vmqfoxProvider.createPayment).mockImplementation(async input => vmqPayment(input))
    const retry = await create(buyer.headers, retryQuote.body.quoteId, randomUUID()).expect(201)
    expect(retry.body.status).toBe('pending_payment')
    expect(retry.body.orderId).not.toBe(orderId)

    for (const [label, data] of [['expired', { expiresAt: new Date(0) }], ['consumed', { consumedAt: new Date() }]] as const) {
      const advertised = await quote(buyer.headers, usingStripe(orderId)).expect(201)
      await prisma.rechargeQuote.update({ where: { id: advertised.body.quoteId }, data })
      const response = await create(buyer.headers, advertised.body.quoteId).expect(409)
      expect(response.body.error.code, label).toBe('RECHARGE_QUOTE_EXPIRED')
    }
    const limited = await quote(buyer.headers, usingStripe(orderId)).expect(201)
    const denied = await create(buyer.headers, limited.body.quoteId).expect(409)
    expect(denied.body.error.code).toBe('RECHARGE_LIMIT_EXCEEDED')
    expect(await prisma.rechargePaymentSwitch.count()).toBe(0)
    expect(await prisma.rechargeQuote.findUnique({ where: { id: limited.body.quoteId } })).toMatchObject({ consumedAt: null })
  })

  it('opens a switch from worker-verified expiry and rejects mismatched terminal facts', async () => {
    const buyer = await actor('user')
    const { orderId, attemptId } = await acceptVmqOrder(buyer.headers)
    await prisma.paymentAttempt.update({ where: { id: attemptId }, data: { updatedAt: new Date(0) } })
    const fact = closeFact('vmqfox', attemptId)
    const query = vi.spyOn(vmqfoxProvider, 'queryPayment')
    const mismatches: Partial<NormalizedPayment>[] = [
      { providerPaymentId: randomUUID() }, { providerAccountKey: 'wrong-account' }, { currency: 'USD' },
      { amountMinor: 4999n }, { amountMinor: 0n, rawStatus: 'CLOSED' },
      { quotedAmountMinor: 4999n }, { quotedPaymentMethod: 'alipay' },
    ]
    for (const mismatch of mismatches) {
      query.mockResolvedValue({ ...fact, ...mismatch })
      await recoverUnknownPayments()
      expect(await prisma.rechargeOrder.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'pending_payment' })
      expect(await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })).toMatchObject({ terminalEvidence: null })
      expect(await prisma.rechargeLimitReservation.count({ where: { rechargeOrderId: orderId, status: 'reserved' } })).toBe(2)
    }
    query.mockResolvedValue(fact)
    await recoverUnknownPayments()
    const closed = await api.get(`/api/recharge/orders/${orderId}`).set(buyer.headers).expect(200)
    expectStrictOpenApiResponse(closed, 'GET', '/api/recharge/orders/{id}')
    expect(closed.body).toMatchObject({ status: 'cancelled', stripeSwitch: { eligible: true } })
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })).toMatchObject({
      terminalEvidence: { kind: 'provider_terminal', providerPaymentId: attemptId, state: 'closed' },
    })
    await quote(buyer.headers, usingStripe(orderId)).expect(201)
  })

  it('keeps the reservation when a worker polls a reconcile_required order', async () => {
    const buyer = await actor('user')
    const { orderId, attemptId } = await acceptVmqOrder(buyer.headers)
    await prisma.rechargeOrder.update({ where: { id: orderId }, data: { status: 'reconcile_required' } })
    await prisma.paymentAttempt.update({ where: { id: attemptId }, data: { updatedAt: new Date(0) } })
    vi.spyOn(vmqfoxProvider, 'queryPayment').mockResolvedValue(closeFact('vmqfox', attemptId))
    await recoverUnknownPayments()
    expect(await prisma.rechargeOrder.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'reconcile_required' })
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })).toMatchObject({ status: 'requires_action', terminalEvidence: null })
    expect(await prisma.rechargeLimitReservation.count({ where: { rechargeOrderId: orderId, status: 'reserved' } })).toBe(2)
  })

  it.each([
    { action: 'cancel', tradeState: 'CLOSED', status: 'cancelled' },
    { action: 'recover', tradeState: 'CLOSED', status: 'cancelled' },
    { action: 'recover', tradeState: 'REVOKED', status: 'cancelled' },
    { action: 'recover', tradeState: 'PAYERROR', status: 'failed' },
  ])('releases WeChat reservations on $action after $tradeState without amount', async ({ action, tradeState, status }) => {
    const buyer = await actor('user')
    const { orderId, attemptId, payment } = await acceptWechatOrder(buyer.headers, { trade_state: tradeState })
    expect(payment).toMatchObject({ amountMinor: 0n, status, rawStatus: tradeState })

    if (action === 'cancel') {
      const response = await api.post(`/api/recharge/orders/${orderId}/cancel`)
        .set(buyer.headers).set('Idempotency-Key', randomUUID()).expect(200)
      expect(response.body.status).toBe(status)
    } else {
      await prisma.paymentAttempt.update({ where: { id: attemptId }, data: { updatedAt: new Date(0) } })
      expect(await recoverUnknownPayments()).toBe(1)
    }

    expect(await prisma.rechargeOrder.findUnique({ where: { id: orderId } })).toMatchObject({ status })
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })).toMatchObject({
      status, terminalEvidence: { kind: 'provider_terminal', providerPaymentId: attemptId, state: `${tradeState}:${attemptId}` },
    })
    expect(await prisma.rechargeLimitReservation.count({ where: { rechargeOrderId: orderId, status: 'released' } })).toBe(2)
    expect(await prisma.rechargeLimitBucket.count({ where: { userId: buyer.id, reservedMinor: 0n } })).toBe(2)
  })

  it.each([
    { mismatch: 'amount', transaction: { amount: { total: 4900, currency: 'CNY' } }, status: 'cancelled' },
    { mismatch: 'invalid total', transaction: { amount: { total: -1, currency: 'CNY' } }, status: 'unknown' },
    { mismatch: 'mchid', transaction: { mchid: 'wrong-merchant' }, status: 'unknown' },
    { mismatch: 'appid', transaction: { appid: 'wrong-app' }, status: 'unknown' },
  ])('keeps WeChat reservations on CLOSED with mismatched $mismatch', async ({ transaction, status }) => {
    const buyer = await actor('user')
    const { orderId, attemptId, payment } = await acceptWechatOrder(buyer.headers, transaction)
    expect(payment.status).toBe(status)
    const response = await api.post(`/api/recharge/orders/${orderId}/cancel`)
      .set(buyer.headers).set('Idempotency-Key', randomUUID()).expect(200)
    expect(response.body.status).toBe('closure_pending')
    expect(await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })).toMatchObject({ terminalEvidence: null })
    expect(await prisma.rechargeLimitReservation.count({ where: { rechargeOrderId: orderId, status: 'reserved' } })).toBe(2)
    expect(await prisma.rechargeLimitBucket.count({ where: { userId: buyer.id, reservedMinor: 5000n } })).toBe(2)
  })

  it.each(['provider_terminal', 'create_rejected'] as const)('allows source recovery after Stripe evidence %s', async evidence => {
    const buyer = await actor('user')
    const admin = await actor('admin')
    const { orderId } = await rejectVmqOrder(buyer.headers)
    const advertised = await quote(buyer.headers, usingStripe(orderId)).expect(201)
    const createStripe = vi.spyOn(stripeProvider, 'createPayment')
    if (evidence === 'provider_terminal') {
      createStripe.mockImplementation(async input => stripePayment(input))
      const accepted = await create(buyer.headers, advertised.body.quoteId).expect(201)
      const attemptId = accepted.body.activeAttempt.id
      await prisma.paymentAttempt.update({ where: { id: attemptId }, data: { updatedAt: new Date(0) } })
      vi.spyOn(stripeProvider, 'queryPayment').mockResolvedValue(closeFact('stripe', accepted.body.activeAttempt.providerPaymentId))
      await recoverUnknownPayments()
    } else {
      createStripe.mockRejectedValue(badRequest('Stripe fixture rejected creation'))
      await create(buyer.headers, advertised.body.quoteId).expect(400)
    }
    const link = await prisma.rechargePaymentSwitch.findUniqueOrThrow({ where: { sourceOrderId: orderId } })
    expect(await prisma.paymentAttempt.findFirst({ where: { paymentIntent: { rechargeOrderId: link.successorOrderId } } }))
      .toMatchObject({ terminalEvidence: { kind: evidence } })
    await lateSuccessForSource(orderId)
    const resolved = await api.post(`/api/admin/recharge/orders/${orderId}/reconcile/resolve`)
      .set(admin.headers).send({ action: 'credit' }).expect(200)
    expect(resolved.body.status).toBe('credited')
    expect(await prisma.rechargeCredit.count()).toBe(1)
  })

  it('exposes both links and Stripe credit status in admin order and reconciliation responses', async () => {
    const buyer = await actor('user')
    const admin = await actor('admin')
    const { orderId } = await rejectVmqOrder(buyer.headers)
    vi.spyOn(stripeProvider, 'createPayment').mockImplementation(async input => stripePayment(input))
    const advertised = await quote(buyer.headers, usingStripe(orderId)).expect(201)
    const stripe = (await create(buyer.headers, advertised.body.quoteId).expect(201)).body
    const paid = await recordNormalizedPaymentFact({
      source: 'provider_query', provider: 'stripe', providerAccountKey: 'stripe', paymentAttemptId: stripe.activeAttempt.id,
      payment: { ...closeFact('stripe', stripe.activeAttempt.providerPaymentId), status: 'succeeded' },
    })
    expect(await applyConfirmedPayment(paid.id)).toMatchObject({ outcome: 'credited' })
    await lateSuccessForSource(orderId)
    const source = await api.get(`/api/admin/recharge/orders/${orderId}`).set(admin.headers).expect(200)
    const successor = await api.get(`/api/admin/recharge/orders/${stripe.orderId}`).set(admin.headers).expect(200)
    expectStrictOpenApiResponse(source, 'GET', '/api/admin/recharge/orders/{id}')
    expectStrictOpenApiResponse(successor, 'GET', '/api/admin/recharge/orders/{id}')
    expect(source.body.switchTo).toMatchObject({
      id: stripe.orderId, provider: 'stripe', paymentMethod: 'wechat_pay', status: 'credited',
      creditId: expect.any(String), paidAt: expect.any(String), creditedAt: expect.any(String),
    })
    expect(successor.body.switchFrom).toMatchObject({
      id: orderId, provider: 'vmqfox', paymentMethod: 'wechat', status: 'reconcile_required',
      creditId: null, paidAt: null, creditedAt: null,
    })
    const list = await api.get('/api/admin/recharge/orders').set(admin.headers).expect(200)
    expectStrictOpenApiResponse(list, 'GET', '/api/admin/recharge/orders')
    expect(list.body.items.find((item: { orderId: string }) => item.orderId === orderId).switchTo).toEqual(source.body.switchTo)
    const recon = await api.get('/api/admin/payments/reconciliation-items').set(admin.headers).expect(200)
    expectStrictOpenApiResponse(recon, 'GET', '/api/admin/payments/reconciliation-items')
    expect(recon.body.items.find((item: { rechargeOrderId: string }) => item.rechargeOrderId === orderId).switchTo).toEqual(source.body.switchTo)
    const runs = await api.get('/api/admin/payments/reconciliation-runs').set(admin.headers).expect(200)
    expectStrictOpenApiResponse(runs, 'GET', '/api/admin/payments/reconciliation-runs')
    expect(runs.body.items.flatMap((run: { items: unknown[] }) => run.items))
      .toContainEqual(expect.objectContaining({ rechargeOrderId: orderId, switchTo: source.body.switchTo }))
    const { reconciliationRunId } = await prisma.reconciliationItem.findFirstOrThrow({ where: { rechargeOrderId: orderId } })
    await prisma.reconciliationRun.update({ where: { id: reconciliationRunId }, data: { status: 'pending' } })
    for (const attempt of ['execute', 'replay']) {
      const rerun = await api.post(`/api/admin/payments/reconciliation-runs/${reconciliationRunId}/rerun`)
        .set(admin.headers).expect(200)
      expect(rerun.body, attempt).toMatchObject({
        status: 'completed',
        items: expect.arrayContaining([expect.objectContaining({ rechargeOrderId: orderId, switchTo: source.body.switchTo })]),
      })
    }
    const response = await api.post(`/api/admin/recharge/orders/${orderId}/reconcile/resolve`)
      .set(admin.headers).send({ action: 'credit' }).expect(409)
    expectStrictOpenApiResponse(response, 'POST', '/api/admin/recharge/orders/{id}/reconcile/resolve')
    expect(errorDetail(response.body, 'relatedOrderId')).toBe(stripe.orderId)
    expect(errorDetail(response.body, 'relatedOrderStatus')).toBe('credited')
    expect(await prisma.rechargeCredit.count()).toBe(1)
  })

  it('keeps unknown attempts and rejects historical terminal orders without structured evidence', async () => {
    const buyer = await actor('user')
    const createVmq = vi.spyOn(vmqfoxProvider, 'createPayment').mockRejectedValue(paymentStateUnknown())
    const first = await quote(buyer.headers).expect(201)
    const key = randomUUID()
    const unknown = await create(buyer.headers, first.body.quoteId, key).expect(409)
    expect(unknown.body.error.code).toBe('PAYMENT_STATE_UNKNOWN')
    createVmq.mockRejectedValue(new VmqfoxCreateRejected('monitor_offline', 'fixture rejection'))
    const retry = await create(buyer.headers, first.body.quoteId, key).expect(409)
    expect(retry.body.error.code).toBe('PAYMENT_STATE_UNKNOWN')
    expect(createVmq.mock.calls[0][0].requestIdempotencyKey).toBe(createVmq.mock.calls[1][0].requestIdempotencyKey)
    const original = await prisma.rechargeOrder.findFirstOrThrow()
    expect(await prisma.rechargeLimitReservation.count({ where: { status: 'reserved' } })).toBe(2)
    await quote(buyer.headers, usingStripe(original.id)).expect(409)
    await prisma.paymentAttempt.updateMany({ data: { status: 'failed' } })
    await prisma.rechargeOrder.update({ where: { id: original.id }, data: { status: 'failed' } })
    await quote(buyer.headers, usingStripe(original.id)).expect(409)
    expect((await api.get(`/api/recharge/orders/${original.id}`).set(buyer.headers)).body.stripeSwitch.eligible).toBe(false)
  })
})
