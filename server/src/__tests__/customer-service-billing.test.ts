import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { createAiFetch } from '../lib/ai/endpoint.js'
import * as openaiAdapter from '../lib/ai/openaiProvider.js'
import { getLlmProvider, setLlmProviderForTests } from '../lib/ai/provider.js'
import { markAiSafe } from '../lib/ai/safe.js'
import { runAiTask } from '../lib/ai/task.js'
import { readDbClockTimestamp } from '../lib/csLocks.js'
import { prisma } from '../lib/prisma.js'
import {
  consumePaidReplyQuotaInTx,
  DAY_MS,
  resetCsEntitlementLifecycleCursorForTests,
  runCsEntitlementLifecycleBatch,
} from '../modules/customerServiceBilling/index.js'
import * as walletModule from '../modules/wallet/index.js'
import { creditInTx, POINT_ACCOUNT_HARD_CAP } from '../modules/wallet/index.js'
import {
  api,
  authHeader,
  createProductWithOffer,
  createTestUser,
  loginAs,
} from './helpers.js'
import { expectOpenApiRequest, expectStrictOpenApiResponse } from './openapiContract.js'

const TEST_AI_KEY = 'sk-test-CS_BILLING_KEY_1234567890'
const originalAi = { ...config.ai }

async function setupAdminAndMerchants() {
  const { user: admin, password: adminPassword } = await createTestUser(
    'cs-billing-admin@test.local',
    'pass123',
    'admin',
    0,
  )
  const adminToken = (await loginAs(admin.email, adminPassword)).accessToken

  const { user: ownerA, password: passA } = await createTestUser(
    'cs-owner-a@test.local',
    'pass123',
    'merchant',
    2000,
  )
  await prisma.user.update({ where: { id: ownerA.id }, data: { emailVerified: new Date() } })
  const merchantA = await prisma.merchant.create({
    data: { userId: ownerA.id, name: '商家A旗舰店', status: 'active', customerServiceAiPilot: true },
  })
  const tokenA = (await loginAs(ownerA.email, passA)).accessToken

  const { user: ownerB, password: passB } = await createTestUser(
    'cs-owner-b@test.local',
    'pass123',
    'merchant',
    2000,
  )
  await prisma.user.update({ where: { id: ownerB.id }, data: { emailVerified: new Date() } })
  const merchantB = await prisma.merchant.create({
    data: { userId: ownerB.id, name: '商家B精品店', status: 'active', customerServiceAiPilot: false },
  })
  const tokenB = (await loginAs(ownerB.email, passB)).accessToken

  const { user: staffUser, password: staffPass } = await createTestUser(
    'cs-staff-a@test.local',
    'pass123',
    'user',
    100,
  )
  await prisma.user.update({ where: { id: staffUser.id }, data: { emailVerified: new Date() } })
  await prisma.merchantStaff.create({
    data: {
      merchantId: merchantA.id,
      userId: staffUser.id,
      invitedByUserId: ownerA.id,
      status: 'active',
    },
  })
  const staffToken = (await loginAs(staffUser.email, staffPass)).accessToken

  return {
    admin,
    adminToken,
    ownerA,
    merchantA,
    tokenA,
    ownerB,
    merchantB,
    tokenB,
    staffUser,
    staffToken,
  }
}

async function enableFullCsRollout(adminToken: string) {
  // Enable AI + CS AI with audience=all first.
  const currentAi = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
  expectStrictOpenApiResponse(currentAi, 'GET', '/api/admin/ai/config')

  const putAiBody = {
    expectedVersion: currentAi.body.version,
    enabled: true,
    productCopilotEnabled: true,
    customerServiceAiEnabled: true,
    customerServiceAiAudience: 'all',
    model: 'gpt-4o-mini',
    apiKey: TEST_AI_KEY,
  }
  expectOpenApiRequest(putAiBody, 'PUT', '/api/admin/ai/config')
  await api.put('/api/admin/ai/config').set(authHeader(adminToken)).send(putAiBody).expect(200)

  const rolloutBody = {
    csPreSalesMode: 'all',
    csTrialMode: 'all',
    csPaidPurchaseMode: 'all',
  }
  expectOpenApiRequest(rolloutBody, 'PUT', '/api/admin/customer-service/rollout')
  const rollout = await api
    .put('/api/admin/customer-service/rollout')
    .set(authHeader(adminToken))
    .send(rolloutBody)
    .expect(200)
  expectStrictOpenApiResponse(rollout, 'GET', '/api/admin/customer-service/rollout')
}

async function createPlans(adminToken: string) {
  const trialPayload = {
    code: 'cs-trial-7d',
    label: '7 天免费试用',
    planType: 'trial',
    durationDays: 7,
    includedReplies: 5,
    pricePoints: 0,
    sortOrder: 1,
  }
  expectOpenApiRequest(trialPayload, 'POST', '/api/admin/customer-service/plans')
  const trialRes = await api
    .post('/api/admin/customer-service/plans')
    .set(authHeader(adminToken))
    .send(trialPayload)
    .expect(201)
  expectStrictOpenApiResponse(trialRes, 'POST', '/api/admin/customer-service/plans')

  const paidPayload = {
    code: 'cs-pro-30d',
    label: '30 天专业版',
    planType: 'paid',
    durationDays: 30,
    includedReplies: 100,
    pricePoints: 300,
    sortOrder: 2,
  }
  const paidRes = await api
    .post('/api/admin/customer-service/plans')
    .set(authHeader(adminToken))
    .send(paidPayload)
    .expect(201)
  expectStrictOpenApiResponse(paidRes, 'POST', '/api/admin/customer-service/plans')

  return { trialPlan: trialRes.body, paidPlan: paidRes.body }
}

beforeEach(() => {
  Object.assign(config.ai, {
    enabled: false,
    productCopilotEnabled: false,
    openaiApiKey: undefined,
    credentialsEncKey: 'ab'.repeat(32),
    outboundHardDisabled: false,
  })
  setLlmProviderForTests(null)
})

afterEach(() => {
  Object.assign(config.ai, originalAi)
  setLlmProviderForTests(null)
  vi.restoreAllMocks()
})

describe('M2a customerServiceBilling + AI_OUTBOUND_HARD_DISABLED', () => {
  it('enforces 3-layer AI_OUTBOUND_HARD_DISABLED (provider, fetch, runAiTask, admin probe) and S2 replay-before-503 on purchase/trial', async () => {
    const { admin, adminToken, ownerA, tokenA } = await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)
    const { trialPlan, paidPlan } = await createPlans(adminToken)

    // Pre-commit one paid purchase BEFORE hard-disable turns on.
    const preBuyBody = {
      planId: paidPlan.id,
      expectedPricePoints: 300,
      expectedPlanVersion: paidPlan.version,
    }
    expectOpenApiRequest(preBuyBody, 'POST', '/api/merchant/customer-service/purchase')
    const preBuy = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'pre-hard-disable-buy-1')
      .send(preBuyBody)
      .expect(201)
    expectStrictOpenApiResponse(preBuy, 'POST', '/api/merchant/customer-service/purchase')

    const balanceAfterPreBuy = (await prisma.pointAccount.findUniqueOrThrow({ where: { userId: ownerA.id } }))
      .generalBalance
    expect(balanceAfterPreBuy).toBe(1700)

    // Activate process-level hard kill-switch above DB config!
    config.ai.outboundHardDisabled = true

    // Layer 1 & 2: getLlmProvider rejects even with providerOverride set!
    setLlmProviderForTests({ name: 'stub', generateStructured: vi.fn() })
    await expect(getLlmProvider()).rejects.toMatchObject({ code: 'unavailable' })

    // Layer 3: createAiFetch refuses network exit!
    const guardedFetch = createAiFetch('https://api.openai.com/v1')
    await expect(guardedFetch('https://api.openai.com/v1/models')).rejects.toThrow(/hard disabled/i)

    // runAiTask fails closed with 404 (preserving existing Copilot/Agent contract) & 0 AiGeneration rows.
    await expect(
      runAiTask({
        feature: 'product_content_copilot',
        actor: { userId: admin.id, role: 'admin' },
        target: { type: 'product', id: 1 },
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'a'.repeat(64),
        deadlineMs: 5000,
        run: async () => ({ value: 'nope' }),
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(await prisma.aiGeneration.count()).toBe(0)

    // Admin connection probe returns existing failure contract without invoking upstream probe.
    const openaiProbeSpy = vi.spyOn(openaiAdapter, 'probeOpenAiConnection')
    const aiCfg = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    expect(aiCfg.body.aiOutboundHardDisabled).toBe(true)
    const probeRes = await api
      .post('/api/admin/ai/test')
      .set(authHeader(adminToken))
      .send({ expectedVersion: aiCfg.body.version })
      .expect(200)
    expect(probeRes.body).toMatchObject({ ok: false, code: 'unavailable' })
    expect(openaiProbeSpy).not.toHaveBeenCalled()

    // Readiness public JSON contract stays unchanged (does not break existing health contract).
    const ready = await api.get('/api/health/ready').expect(200)
    expect(Object.keys(ready.body).sort()).toEqual(['checks', 'status', 'timestamp'])

    // Admin rollout reports process-local aiOutboundHardDisabled=true.
    const rolloutRead = await api.get('/api/admin/customer-service/rollout').set(authHeader(adminToken)).expect(200)
    expect(rolloutRead.body.aiOutboundHardDisabled).toBe(true)

    // S2 Step ③: brand-new purchase & trial fail closed with 503 CS_AI_HARD_DISABLED and 0 wallet debit!
    const newBuyRes = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'new-buy-during-hard-disable')
      .send(preBuyBody)
      .expect(503)
    expect(newBuyRes.body.error.code).toBe('CS_AI_HARD_DISABLED')
    expectStrictOpenApiResponse(newBuyRes, 'POST', '/api/merchant/customer-service/purchase')

    const newTrialRes = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'new-trial-during-hard-disable')
      .send({ planId: trialPlan.id, expectedPlanVersion: trialPlan.version })
      .expect(503)
    expect(newTrialRes.body.error.code).toBe('CS_AI_HARD_DISABLED')

    const balanceAfterBlocked = (await prisma.pointAccount.findUniqueOrThrow({ where: { userId: ownerA.id } }))
      .generalBalance
    expect(balanceAfterBlocked).toBe(1700)
    expect(await prisma.customerServicePurchaseOrder.count()).toBe(1)

    // S2 Step ②: replaying the pre-existing committed purchase STILL returns 200 idempotently!
    const replayRes = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'pre-hard-disable-buy-1')
      .send(preBuyBody)
      .expect(200)
    expect(replayRes.body.replayed).toBe(true)
    expect(replayRes.body.order.orderNo).toBe(preBuy.body.order.orderNo)
    expectStrictOpenApiResponse(replayRes, 'POST', '/api/merchant/customer-service/purchase')
  })

  it('cross-validates rollout writes and atomically downgrades csPaidPurchaseMode when AI audience narrows or disables', async () => {
    const { adminToken, tokenA, tokenB } = await setupAdminAndMerchants()
    const { paidPlan } = await createPlans(adminToken)

    // Cannot enable paid purchase before AI is enabled.
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(409)

    await enableFullCsRollout(adminToken)

    // Narrowing customerServiceAiAudience: all -> pilot MUST atomically downgrade csPaidPurchaseMode: all -> pilot!
    const cfg1 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfg1.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        customerServiceAiAudience: 'pilot',
      })
      .expect(200)

    const rolloutAfterNarrow = await api
      .get('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .expect(200)
    expect(rolloutAfterNarrow.body.csPaidPurchaseMode).toBe('pilot')

    // Non-pilot merchant B is now rejected with 409, zero debit.
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'non-pilot-blocked-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(409)

    // Disabling AI atomically downgrades csPaidPurchaseMode -> off; re-enabling AI does NOT auto-restore paid mode!
    const cfg2 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({ expectedVersion: cfg2.body.version, enabled: false, productCopilotEnabled: false })
      .expect(200)

    const rolloutAfterDisable = await api
      .get('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .expect(200)
    expect(rolloutAfterDisable.body.csPaidPurchaseMode).toBe('off')

    const cfg3 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfg3.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        customerServiceAiAudience: 'all',
      })
      .expect(200)

    const rolloutAfterReenable = await api
      .get('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .expect(200)
    expect(rolloutAfterReenable.body.csPaidPurchaseMode).toBe('off')

    // Pilot merchant A also cannot purchase while paid mode remains off.
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'off-mode-blocked-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(409)
  })

  it('handles concurrent double-trial race, trial upgrade override, renewal, dual-bucket/restriction rollback, and plan-change replay (SPEC-03)', async () => {
    const { adminToken, ownerA, merchantA, tokenA, ownerB, tokenB } = await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)
    const { trialPlan, paidPlan } = await createPlans(adminToken)

    // Merchant plans list exposes version & eligibility.
    const plansView = await api.get('/api/merchant/customer-service/plans').set(authHeader(tokenA)).expect(200)
    expectStrictOpenApiResponse(plansView, 'GET', '/api/merchant/customer-service/plans')
    expect(plansView.body.eligibility.trialEligible).toBe(true)

    // Concurrent double-trial claim with two distinct keys -> strictly 1 succeeds (201) and 1 fails (409)!
    const [t1, t2] = await Promise.all([
      api
        .post('/api/merchant/customer-service/trial')
        .set(authHeader(tokenA))
        .set('Idempotency-Key', 'trial-race-1')
        .send({ planId: trialPlan.id, expectedPlanVersion: trialPlan.version }),
      api
        .post('/api/merchant/customer-service/trial')
        .set(authHeader(tokenA))
        .set('Idempotency-Key', 'trial-race-2')
        .send({ planId: trialPlan.id, expectedPlanVersion: trialPlan.version }),
    ])
    expect([t1.status, t2.status].sort()).toEqual([201, 409])
    const wonTrial = t1.status === 201 ? t1 : t2
    expect(wonTrial.body.order.chargedPoints).toBe(0)
    expect(wonTrial.body.order.chargePointLogId).toBeNull()

    // Upgrade trial to paid requires confirmOverrideTrial=true.
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'upgrade-no-confirm')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(409)

    const upgrade = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'upgrade-confirmed-1')
      .send({
        planId: paidPlan.id,
        expectedPricePoints: 300,
        expectedPlanVersion: paidPlan.version,
        confirmOverrideTrial: true,
      })
      .expect(201)
    expectStrictOpenApiResponse(upgrade, 'POST', '/api/merchant/customer-service/purchase')
    expect(upgrade.body.periodGroupId).toBe(wonTrial.body.periodGroupId)
    const upgradeEnt = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: upgrade.body.entitlementId },
    })
    expect(upgradeEnt.status).toBe('active')

    // Old trial was superseded & forfeited remaining replies.
    const oldTrialEnt = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: wonTrial.body.entitlementId },
    })
    expect(oldTrialEnt.status).toBe('superseded_by_paid')
    expect(oldTrialEnt.forfeitedReplies).toBe(5)
    expect(oldTrialEnt.remainingReplies).toBe(0)

    // Admin reprices & deactivates plan -> replaying upgrade-confirmed-1 STILL returns original snapshot (200)!
    const updatedPlan = await api
      .put(`/api/admin/customer-service/plans/${paidPlan.id}`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: paidPlan.version, pricePoints: 450 })
      .expect(200)
    expect(updatedPlan.body.version).toBe(paidPlan.version + 1)
    await api.post(`/api/admin/customer-service/plans/${paidPlan.id}/deactivate`).set(authHeader(adminToken)).expect(200)

    const replayUpgrade = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'upgrade-confirmed-1')
      .send({
        planId: paidPlan.id,
        expectedPricePoints: 300,
        expectedPlanVersion: paidPlan.version,
        confirmOverrideTrial: true,
      })
      .expect(200)
    expectStrictOpenApiResponse(replayUpgrade, 'POST', '/api/merchant/customer-service/purchase')
    expect(replayUpgrade.body).toEqual({ ...upgrade.body, replayed: true })

    // Same idempotency key with different payload -> 409 IDEMPOTENCY_KEY_REUSED.
    const reused = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'upgrade-confirmed-1')
      .send({
        planId: paidPlan.id,
        expectedPricePoints: 450,
        expectedPlanVersion: paidPlan.version,
        confirmOverrideTrial: true,
      })
      .expect(409)
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')

    // Re-activate plan; stale price -> 409 PRICE_CHANGED; stale version -> 409 CHECKOUT_CHANGED.
    const reactivated = await api
      .post(`/api/admin/customer-service/plans/${paidPlan.id}/activate`)
      .set(authHeader(adminToken))
      .expect(200)

    const priceChanged = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'renew-price-mismatch')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: reactivated.body.version })
      .expect(409)
    expect(priceChanged.body.error.code).toBe('PRICE_CHANGED')

    const verChanged = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'renew-ver-mismatch')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: paidPlan.version })
      .expect(409)
    expect(verChanged.body.error.code).toBe('CHECKOUT_CHANGED')

    // Valid renewal creates `scheduled` in same PeriodGroup; 2nd renewal rejected (409).
    const renew = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'renew-valid-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: reactivated.body.version })
      .expect(201)
    expect(renew.body.periodGroupId).toBe(upgrade.body.periodGroupId)
    const renewEnt = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: renew.body.entitlementId },
    })
    expect(renewEnt.status).toBe('scheduled')
    expect(renewEnt.startsAt.getTime()).toBe(upgradeEnt.endsAt.getTime())

    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'renew-valid-2-blocked')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: reactivated.body.version })
      .expect(409)

    // Checkin-only balance (general=0, checkin=1000) -> 400 POINT_INSUFFICIENT, zero orders/logs!
    await prisma.pointAccount.update({
      where: { userId: ownerB.id },
      data: { balance: 0, generalBalance: 0, checkinBalance: 0, walletInitializedAt: new Date() },
    })
    await prisma.$transaction((tx) =>
      creditInTx(
        tx,
        {
          operationKey: 'test-b-checkin-only',
          userId: ownerB.id,
          source: { kind: 'test', id: 'checkin-only' },
          reasonCode: 'checkin_reward',
          log: { reason: '测试签到纽粒' },
        },
        { amount: 1000, origin: 'reward', bucket: 'checkin' },
      ),
    )
    const insuffRes = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-checkin-only-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: reactivated.body.version })
      .expect(400)
    expect(insuffRes.body.error.code).toBe('POINT_INSUFFICIENT')

    // Account spending restriction -> 403 ACCOUNT_SPENDING_RESTRICTED, zero debit!
    await prisma.accountRestriction.create({
      data: {
        userId: ownerB.id,
        sourceType: 'payment_dispute',
        sourceId: randomUUID(),
        status: 'active',
        blocksPointSpending: true,
        blocksRecharge: false,
      },
    })
    const restrictedRes = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-restricted-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: reactivated.body.version })
      .expect(403)
    expect(restrictedRes.body.error.code).toBe('ACCOUNT_SPENDING_RESTRICTED')

    // Verify paid-history merchant B cannot claim trial later.
    await prisma.accountRestriction.deleteMany({ where: { userId: ownerB.id } })
    await prisma.$transaction((tx) =>
      creditInTx(
        tx,
        {
          operationKey: 'test-b-general-topup',
          userId: ownerB.id,
          source: { kind: 'test', id: 'general-topup' },
          reasonCode: 'admin_adjustment',
          log: { reason: '测试充值通用积分' },
        },
        { amount: 1000, origin: 'recharge', bucket: 'general' },
      ),
    )
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-paid-first-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 450, expectedPlanVersion: reactivated.body.version })
      .expect(201)
    await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-trial-after-paid')
      .send({ planId: trialPlan.id, expectedPlanVersion: trialPlan.version })
      .expect(409)
  })

  it('enforces paid-vs-trial zero-quota semantics and multi-period delayed lifecycle cron anchored strictly to original endsAt (P0-13, SPEC-05)', async () => {
    const { adminToken, merchantA, tokenA, merchantB, tokenB } = await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)

    const trialRes = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'trial-1', label: '1 次试用', planType: 'trial', durationDays: 7, includedReplies: 1, pricePoints: 0 })
      .expect(201)
    const paidRes = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'paid-1', label: '1 次付费', planType: 'paid', durationDays: 10, includedReplies: 1, pricePoints: 100 })
      .expect(201)

    // Merchant A: trial with 1 reply -> consuming last reply synchronously ends trial & sets PeriodGroup -> grace!
    const tClaim = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'trial-1-claim')
      .send({ planId: trialRes.body.id, expectedPlanVersion: trialRes.body.version })
      .expect(201)

    // Create a minimal dummy published knowledge version + AI task to satisfy FK on CustomerServiceQuotaLedger.aiTaskId.
    const passA = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: merchantA.id,
        draftHash: 'a'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: [],
        allPassed: true,
      },
    })
    const kvA = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 1,
        snapshotHash: 'a'.repeat(64),
        serviceOverviewSnapshot: 'overview',
        policyBoundarySnapshot: 'boundary',
        handoffRuleSnapshot: 'handoff',
        faqItemsSnapshot: [],
        publishedByUserId: merchantA.userId,
        previewPassId: passA.id,
        legalConsentVersion: '1.2',
      },
    })
    const taskTrial = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 1,
        merchantId: merchantA.id,
        triggerMessageId: 1,
        buyerMessageEpoch: 1,
        entitlementId: tClaim.body.entitlementId,
        knowledgeVersionIdSnapshot: kvA.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        scheduledRunAt: new Date(),
      },
    })

    const consumeNow = new Date()
    const trialConsume = await prisma.$transaction((tx) =>
      consumePaidReplyQuotaInTx(tx, {
        merchantId: merchantA.id,
        entitlementId: tClaim.body.entitlementId,
        aiTaskId: taskTrial.id,
        channel: 'pre_sales',
        conversationRef: 'MNPS-TEST-1',
        dbNow: consumeNow,
      }),
    )
    expect(trialConsume.afterRemaining).toBe(0)
    expect(trialConsume.trialExhaustedToGrace).toBe(true)

    const trialEntAfter = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: tClaim.body.entitlementId },
    })
    expect(trialEntAfter.status).toBe('expired')
    expect(trialEntAfter.endReason).toBe('trial_quota_exhausted')
    const trialGroupAfter = await prisma.customerServicePeriodGroup.findUniqueOrThrow({
      where: { id: tClaim.body.periodGroupId },
    })
    expect(trialGroupAfter.status).toBe('grace')
    expect(trialGroupAfter.serviceEndedAt?.getTime()).toBe(consumeNow.getTime())

    // Merchant B: paid A (1 reply) + scheduled B (1 reply)
    const buyA = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-paid-a')
      .send({ planId: paidRes.body.id, expectedPricePoints: 100, expectedPlanVersion: paidRes.body.version })
      .expect(201)
    const buyB = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-paid-b')
      .send({ planId: paidRes.body.id, expectedPricePoints: 100, expectedPlanVersion: paidRes.body.version })
      .expect(201)

    const passB = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: merchantB.id,
        draftHash: 'b'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: [],
        allPassed: true,
      },
    })
    const kvB = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantB.id,
        versionNo: 1,
        snapshotHash: 'b'.repeat(64),
        serviceOverviewSnapshot: 'overview',
        policyBoundarySnapshot: 'boundary',
        handoffRuleSnapshot: 'handoff',
        faqItemsSnapshot: [],
        publishedByUserId: merchantB.userId,
        previewPassId: passB.id,
        legalConsentVersion: '1.2',
      },
    })
    const taskPaid = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 2,
        merchantId: merchantB.id,
        triggerMessageId: 2,
        buyerMessageEpoch: 1,
        entitlementId: buyA.body.entitlementId,
        knowledgeVersionIdSnapshot: kvB.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        scheduledRunAt: new Date(),
      },
    })

    // Paid hitting 0 stays `active` and does NOT promote scheduled B!
    const paidConsume = await prisma.$transaction((tx) =>
      consumePaidReplyQuotaInTx(tx, {
        merchantId: merchantB.id,
        entitlementId: buyA.body.entitlementId,
        aiTaskId: taskPaid.id,
        channel: 'pre_sales',
        conversationRef: 'MNPS-TEST-2',
        dbNow: new Date(),
      }),
    )
    expect(paidConsume.afterRemaining).toBe(0)
    expect(paidConsume.trialExhaustedToGrace).toBe(false)
    expect(
      (await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })).status,
    ).toBe('active')
    const bBeforeCron = await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })
    expect(bBeforeCron.status).toBe('scheduled')

    // Cron delayed past BOTH A and B (B.endsAt + 2 hours): advances both A and B cleanly,
    // skips zero-delta forfeit for A (remaining=0), forfeits B (remaining=1), and anchors grace strictly to B.endsAt!
    const bEndsAt = bBeforeCron.endsAt
    const lateCronNow = new Date(bEndsAt.getTime() + 2 * 60 * 60 * 1000)
    await runCsEntitlementLifecycleBatch(lateCronNow)

    const aFinal = await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })
    const bFinal = await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })
    const groupB = await prisma.customerServicePeriodGroup.findUniqueOrThrow({
      where: { id: buyA.body.periodGroupId },
    })

    expect(aFinal.status).toBe('expired')
    expect(bFinal.status).toBe('expired')
    expect(bFinal.forfeitedReplies).toBe(1)
    expect(groupB.status).toBe('grace')
    // Strictly anchored to original B.endsAt, NOT lateCronNow!
    expect(groupB.serviceEndedAt?.getTime()).toBe(bEndsAt.getTime())
    expect(groupB.graceCloseAt?.getTime()).toBe(bEndsAt.getTime() + 7 * DAY_MS)

    // Zero-delta forfeit must NOT exist for A.
    const aForfeits = await prisma.customerServiceQuotaLedger.count({
      where: { entitlementId: buyA.body.entitlementId, kind: 'expire_forfeit' },
    })
    expect(aForfeits).toBe(0)

    // Advancing past graceCloseAt closes groupB.
    await runCsEntitlementLifecycleBatch(new Date(bEndsAt.getTime() + 7 * DAY_MS))
    expect((await prisma.customerServicePeriodGroup.findUniqueOrThrow({ where: { id: groupB.id } })).status).toBe(
      'closed',
    )
  })

  it('enforces refund adjustment & outage compensation mutex, B bonusDuration preservation, zero-refund, hard-cap rollback, and suspended/cross-shop isolation (P0-02, SPEC-05, SPEC-08)', async () => {
    const { adminToken, ownerA, merchantA, tokenA, ownerB, merchantB, tokenB, staffToken } =
      await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)
    const { paidPlan } = await createPlans(adminToken)

    // Merchant A purchases active A (30d) + renewal scheduled B (30d).
    const buyA = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'a-buy-1')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(201)
    const buyB = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'a-buy-2')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(201)

    // Give scheduled B a pure-days outage compensation (+2 days, 0 replies) -> ZERO quota ledger rows!
    const compB = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'comp-b-1')
      .send({ outageEventId: 'OUTAGE-2026-01', bonusDays: 2, bonusReplies: 0, reason: '平台停服 2 天补偿' })
      .expect(201)
    expectStrictOpenApiResponse(compB, 'POST', '/api/admin/customer-service/orders/{orderNo}/outage-compensation')
    expect(compB.body.quotaLedgerId).toBeNull()
    expect(
      await prisma.customerServiceQuotaLedger.count({
        where: { entitlementId: buyB.body.entitlementId, kind: 'outage_grant' },
      }),
    ).toBe(0)

    // Replay same key same payload -> 200; same key diff payload -> 409 IDEMPOTENCY_KEY_REUSED; diff key same event -> 409!
    const compBReplay = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'comp-b-1')
      .send({ outageEventId: 'OUTAGE-2026-01', bonusDays: 2, bonusReplies: 0, reason: '平台停服 2 天补偿' })
      .expect(200)
    expectStrictOpenApiResponse(compBReplay, 'POST', '/api/admin/customer-service/orders/{orderNo}/outage-compensation')
    expect(compBReplay.body).toEqual({ ...compB.body, replayed: true })

    const compBReused = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'comp-b-1')
      .send({ outageEventId: 'OUTAGE-2026-01', bonusDays: 3, bonusReplies: 0, reason: '平台停服 2 天补偿' })
      .expect(409)
    expect(compBReused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')

    await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'comp-b-diff-key-same-event')
      .send({ outageEventId: 'OUTAGE-2026-01', bonusDays: 1, bonusReplies: 0, reason: '重复补偿同事件' })
      .expect(409)

    // Full refund on A with revokeEntitlement=false -> 400 (does NOT consume one-time chance!).
    await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'refund-a-bad')
      .send({ refundPoints: 300, revokeEntitlement: false, reasonCategory: 'merchant_cancel', reason: '非法保留权益' })
      .expect(400)

    // Valid full refund on A -> revokes ONLY A, refunds 300 pts, AND promotes B immediately preserving 30d + 2d = 32d!
    const refundA = await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'refund-a-full')
      .send({
        refundPoints: 300,
        revokeEntitlement: true,
        reasonCategory: 'outage_refund',
        outageEventId: 'OUTAGE-2026-A',
        reason: '停服全额退款',
      })
      .expect(200)
    expectStrictOpenApiResponse(refundA, 'POST', '/api/admin/customer-service/orders/{orderNo}/refund-adjustment')
    expect(refundA.body.order.status).toBe('refunded_full')
    expect(refundA.body.entitlementId).toBe(buyA.body.entitlementId)
    expect(
      (await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })).status,
    ).toBe('revoked')

    const promotedB = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: buyB.body.entitlementId },
    })
    expect(promotedB.status).toBe('active')
    expect(promotedB.remainingReplies).toBe(100)
    // Exact preservation of B's 30d snapshot + 2d bonusDuration = 32 days!
    expect(promotedB.originalEndsAt.getTime() - promotedB.startsAt.getTime()).toBe(30 * DAY_MS)
    expect(promotedB.endsAt.getTime() - promotedB.originalEndsAt.getTime()).toBe(2 * DAY_MS)

    // Bidirectional mutex: A is refunded_full -> any outage compensation on A returns 409!
    await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'comp-a-after-full-refund')
      .send({ outageEventId: 'OUTAGE-2026-X', bonusDays: 1, bonusReplies: 0, reason: '全退后禁补偿' })
      .expect(409)

    // Bidirectional mutex on B: outage_refund with same OUTAGE-2026-01 -> 409!
    await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'refund-b-same-outage')
      .send({
        refundPoints: 100,
        revokeEntitlement: false,
        reasonCategory: 'outage_refund',
        outageEventId: 'OUTAGE-2026-01',
        reason: '同停服事件禁双重赔付',
      })
      .expect(409)

    // Zero-refund decision (`no_refund`) on Merchant B's order: NEVER calls wallet, writes null refundPointLogId, consumes chance.
    const buyM2 = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-zero-refund-order')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(201)

    const zeroRefund = await api
      .post(`/api/admin/customer-service/orders/${buyM2.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'b-zero-refund-1')
      .send({ refundPoints: 0, revokeEntitlement: false, reasonCategory: 'no_refund', reason: '经核实无异常不予退款' })
      .expect(200)
    expect(zeroRefund.body.order.refundPointLogId).toBeNull()
    expect(zeroRefund.body.order.refundedPoints).toBe(0)
    // Subsequent adjustment with new key -> 409 (chance consumed).
    await api
      .post(`/api/admin/customer-service/orders/${buyM2.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'b-zero-refund-2')
      .send({ refundPoints: 100, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: '二次尝试' })
      .expect(409)

    // POINT_BALANCE_HARD_CAP rollback on refund: bump ownerA near hard cap so refunding B fails and rolls back atomically!
    const acctA = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: ownerA.id } })
    const topUpToNearCap = POINT_ACCOUNT_HARD_CAP - acctA.balance - 10
    await prisma.$transaction((tx) =>
      creditInTx(
        tx,
        {
          operationKey: 'test-near-hard-cap',
          userId: ownerA.id,
          source: { kind: 'test', id: 'cap' },
          reasonCode: 'admin_adjustment',
          log: { reason: '测试逼近硬上限' },
        },
        { amount: topUpToNearCap, origin: 'admin_adjustment', bucket: 'general' },
      ),
    )

    const capRes = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'refund-b-hard-cap')
      .send({ refundPoints: 300, revokeEntitlement: true, reasonCategory: 'billing_error', reason: '触达硬上限回滚测试' })
      .expect(400)
    expect(capRes.body.error.code).toBe('POINT_BALANCE_HARD_CAP')
    const orderBAfterCap = await prisma.customerServicePurchaseOrder.findUniqueOrThrow({
      where: { orderNo: buyB.body.order.orderNo },
    })
    expect(orderBAfterCap.adjustmentDecidedAt).toBeNull()
    expect(
      (await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })).status,
    ).toBe('active')

    // Ownership, staff 403, suspended GET reconciliation (no raw idempotencyKey echoed!), and P0-02 cross-shop 404!
    await prisma.merchant.update({ where: { id: merchantA.id }, data: { status: 'suspended' } })

    const suspOrders = await api.get('/api/merchant/customer-service/orders').set(authHeader(tokenA)).expect(200)
    expectStrictOpenApiResponse(suspOrders, 'GET', '/api/merchant/customer-service/orders')
    expect(JSON.stringify(suspOrders.body)).not.toContain('a-buy-1')

    const suspOrderDetail = await api
      .get(`/api/merchant/customer-service/orders/${buyA.body.order.orderNo}`)
      .set(authHeader(tokenA))
      .expect(200)
    expectStrictOpenApiResponse(suspOrderDetail, 'GET', '/api/merchant/customer-service/orders/{orderNo}')

    const suspEnts = await api.get('/api/merchant/customer-service/entitlements').set(authHeader(tokenA)).expect(200)
    expectStrictOpenApiResponse(suspEnts, 'GET', '/api/merchant/customer-service/entitlements')

    await api
      .get(`/api/merchant/customer-service/entitlements/${buyB.body.entitlementId}`)
      .set(authHeader(tokenA))
      .expect(200)

    // Suspended write / non-whitelisted routes -> 403.
    await api.get('/api/merchant/customer-service/plans').set(authHeader(tokenA)).expect(403)
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'susp-buy-blocked')
      .send({ planId: paidPlan.id, expectedPricePoints: 300, expectedPlanVersion: paidPlan.version })
      .expect(403)

    // Staff gets 403 on all merchant billing routes, 200 on merchant-support summary.
    await api.get('/api/merchant/customer-service/orders').set(authHeader(staffToken)).expect(403)
    await api.get('/api/merchant/customer-service/entitlements').set(authHeader(staffToken)).expect(403)
    const staffSummary = await api
      .get('/api/merchant-support/customer-service/summary')
      .set(authHeader(staffToken))
      .expect(200)
    expectStrictOpenApiResponse(staffSummary, 'GET', '/api/merchant-support/customer-service/summary')

    // Cross-shop anti-enumeration 404 (CS billing + P0-02 trade order GET /api/merchant/orders/:O1).
    await api.get(`/api/merchant/customer-service/orders/${buyA.body.order.orderNo}`).set(authHeader(tokenB)).expect(404)
    await api.get(`/api/merchant/customer-service/entitlements/${buyB.body.entitlementId}`).set(authHeader(tokenB)).expect(404)

    // Malformed orderNo / encoded slash / PG int32 overflow -> 400 or 404.
    await api.get('/api/merchant/customer-service/orders/bad-order-no').set(authHeader(tokenB)).expect(400)
    await api.get('/api/merchant/customer-service/orders/MNCS20260101-AAA%2FBBB').set(authHeader(tokenB)).expect(400)
    await api.get('/api/merchant/customer-service/entitlements/9999999999').set(authHeader(tokenB)).expect(400)

    // P0-02: Merchant B cannot read Merchant A's trade order via GET /api/merchant/orders/:O1 (404).
    const prodA = await createProductWithOffer({
      data: { merchantId: merchantA.id, name: 'A商品', type: '网络节点', price: 10, stock: 5, status: 'active' },
    })
    const tradeOrder = await prisma.order.create({
      data: {
        orderNo: 'MN20261220-TESTP0020001',
        userId: ownerB.id,
        productId: prodA.id,
        merchantId: merchantA.id,
        price: 10,
        status: 'delivered',
      },
    })
    await api.get(`/api/merchant/orders/${tradeOrder.id}`).set(authHeader(tokenB)).expect(404)
  })

  it('enforces concurrent refund-vs-compensation mutex, consumed compensation full-refund guard, active-A shift of scheduled-B, scheduled-only revocation, expired-order refund isolation, and purchase-vs-reprice serialization', async () => {
    const { adminToken, merchantA, tokenA, merchantB, tokenB } = await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)

    const smallPlanRes = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'cs-small-10d', label: '10 天小包', planType: 'paid', durationDays: 10, includedReplies: 2, pricePoints: 100 })
      .expect(201)
    const smallPlan = smallPlanRes.body

    // 1. Active A + scheduled B: pure-days compensation on A shifts B's startsAt/originalEndsAt/endsAt by +3d.
    const buyA = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'race-a-1')
      .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version })
      .expect(201)
    const buyB = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'race-a-2')
      .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version })
      .expect(201)

    const bBeforeShift = await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })
    await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'shift-a-3d')
      .send({ outageEventId: 'OUTAGE-SHIFT-1', bonusDays: 3, bonusReplies: 2, reason: '停服延长 3 天并赠 2 次' })
      .expect(201)

    const bAfterShift = await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })
    expect(bAfterShift.startsAt.getTime() - bBeforeShift.startsAt.getTime()).toBe(3 * DAY_MS)
    expect(bAfterShift.originalEndsAt.getTime() - bBeforeShift.originalEndsAt.getTime()).toBe(3 * DAY_MS)
    expect(bAfterShift.endsAt.getTime() - bBeforeShift.endsAt.getTime()).toBe(3 * DAY_MS)

    // 2. Revoking scheduled B leaves active A completely untouched; replay returns identical immutable receipt without raw idempotencyKey.
    const revokeB = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'revoke-b-only')
      .send({ refundPoints: 100, revokeEntitlement: true, reasonCategory: 'merchant_cancel', reason: '取消未生效续费单' })
      .expect(200)
    expect(revokeB.body.replayed).toBe(false)
    expect(
      (await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB.body.entitlementId } })).status,
    ).toBe('revoked')
    expect(JSON.stringify(revokeB.body)).not.toContain('revoke-b-only')
    const revokeBReplay = await api
      .post(`/api/admin/customer-service/orders/${buyB.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'revoke-b-only')
      .send({ refundPoints: 100, revokeEntitlement: true, reasonCategory: 'merchant_cancel', reason: '取消未生效续费单' })
      .expect(200)
    expect(revokeBReplay.body).toEqual({ ...revokeB.body, replayed: true })
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })).status).toBe('active')

    // 3. FIFO consumed bonus replies on A -> blocks full refund (409), allows partial refund (200).
    await prisma.customerServiceEntitlement.update({
      where: { id: buyA.body.entitlementId },
      data: { usedReplies: 3, remainingReplies: 1 }, // included=2, bonus=2 -> usedBonusReplies=1 > 0
    })
    await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'a-full-blocked-consumed')
      .send({ refundPoints: 100, revokeEntitlement: true, reasonCategory: 'billing_error', reason: '已消耗补偿禁全退' })
      .expect(409)
    await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'a-partial-ok')
      .send({ refundPoints: 40, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: '部分折让退款' })
      .expect(200)

    // 4. Concurrent refund-adjustment vs outage-compensation on the SAME purchaseOrderId + SAME outageEventId -> strictly 1 wins, 1 gets 409!
    const buyM2 = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-mutex-order')
      .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version })
      .expect(201)

    const [rRace, cRace] = await Promise.all([
      api
        .post(`/api/admin/customer-service/orders/${buyM2.body.order.orderNo}/refund-adjustment`)
        .set(authHeader(adminToken))
        .set('Idempotency-Key', 'race-outage-refund')
        .send({
          refundPoints: 50,
          revokeEntitlement: false,
          reasonCategory: 'outage_refund',
          outageEventId: 'OUTAGE-RACE-1',
          reason: '并发停服退款',
        }),
      api
        .post(`/api/admin/customer-service/orders/${buyM2.body.order.orderNo}/outage-compensation`)
        .set(authHeader(adminToken))
        .set('Idempotency-Key', 'race-outage-comp')
        .send({
          outageEventId: 'OUTAGE-RACE-1',
          bonusDays: 1,
          bonusReplies: 5,
          reason: '并发停服补偿',
        }),
    ])
    const raceStatuses = [rRace.status, cRace.status].sort((a, b) => a - b)
    expect(raceStatuses[1]).toBe(409)
    expect([200, 201]).toContain(raceStatuses[0])

    // 5. Refunding historical expired order leaves a newer PeriodGroup untouched and writes zero `refund_revoke` ledger rows.
    const pastStart = new Date(Date.now() - 12 * DAY_MS)
    const pastEnd = new Date(Date.now() - 2 * DAY_MS)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyM2.body.entitlementId },
      data: { startsAt: pastStart, endsAt: pastEnd, originalEndsAt: pastEnd },
    })
    await runCsEntitlementLifecycleBatch(new Date())
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyM2.body.entitlementId } })).status).toBe('expired')

    // Outage compensation on expired historical order MUST fail (never revives).
    await api
      .post(`/api/admin/customer-service/orders/${buyM2.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'b-expired-comp-blocked')
      .send({ outageEventId: 'OUTAGE-EXPIRED-NO-REVIVE', bonusDays: 2, bonusReplies: 0, reason: '过期单禁复活' })
      .expect(409)

    // Create a fresh order that expires naturally, then start a newer PeriodGroup and refund the expired order.
    const buyM2Hist = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-hist-order')
      .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version })
      .expect(201)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyM2Hist.body.entitlementId },
      data: { startsAt: pastStart, endsAt: pastEnd, originalEndsAt: pastEnd },
    })
    await runCsEntitlementLifecycleBatch(new Date())

    const buyM2New = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'b-new-period-order')
      .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version })
      .expect(201)
    expect(buyM2New.body.periodGroupId).not.toBe(buyM2Hist.body.periodGroupId)

    await api
      .post(`/api/admin/customer-service/orders/${buyM2Hist.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'b-hist-full-refund')
      .send({ refundPoints: 100, revokeEntitlement: true, reasonCategory: 'billing_error', reason: '历史过期单账单更正退款' })
      .expect(200)
    // Newer PeriodGroup & active entitlement untouched; zero `refund_revoke` rows written for already-expired order.
    expect(
      (await prisma.customerServicePeriodGroup.findUniqueOrThrow({ where: { id: buyM2New.body.periodGroupId } })).status,
    ).toBe('active')
    expect(
      (await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyM2New.body.entitlementId } })).status,
    ).toBe('active')
    expect(
      await prisma.customerServiceQuotaLedger.count({
        where: { entitlementId: buyM2Hist.body.entitlementId, kind: 'refund_revoke' },
      }),
    ).toBe(0)

    // 6. Concurrent purchase vs admin plan reprice (Slot 2 SH vs EX): zero TOCTOU!
    const [pRace, uRace] = await Promise.all([
      api
        .post('/api/merchant/customer-service/purchase')
        .set(authHeader(tokenB))
        .set('Idempotency-Key', 'b-reprice-race')
        .send({ planId: smallPlan.id, expectedPricePoints: 100, expectedPlanVersion: smallPlan.version }),
      api
        .put(`/api/admin/customer-service/plans/${smallPlan.id}`)
        .set(authHeader(adminToken))
        .send({ expectedVersion: smallPlan.version, pricePoints: 180 }),
    ])
    expect(uRace.status).toBe(200)
    expect([201, 409]).toContain(pRace.status)
    if (pRace.status === 201) {
      // Won before reprice -> strictly charged old price 100, never 180.
      expect(pRace.body.order.chargedPoints).toBe(100)
      expect(pRace.body.order.planVersion).toBe(smallPlan.version)
    } else {
      expect(['PRICE_CHANGED', 'CHECKOUT_CHANGED']).toContain(pRace.body.error.code)
    }
    expect(merchantA.id).not.toBe(merchantB.id)
  })

  it('closes Round 1 billing findings: post-lock Slot 7 expiry crossing (P1-08), immutable replay without advancing other entitlements (P1-09), logically-active B eligibility (P2-02), cron per-shop fault isolation (P2-03), and OpenAPI list query params (P2-06)', async () => {
    const { adminToken, merchantA, tokenA, merchantB, tokenB } = await setupAdminAndMerchants()
    await enableFullCsRollout(adminToken)

    const planRes = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'r1-billing-plan', label: 'Round1 测试包', planType: 'paid', durationDays: 10, includedReplies: 5, pricePoints: 100 })
      .expect(201)
    const plan = planRes.body

    // P2-06: Verify all 8 new GET list endpoints declare query parameters in OpenAPI & accept real filtered queries.
    const openapiDoc = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../../docs/superpowers/specs/monexus-api-openapi.json'), 'utf8'),
    ) as { paths: Record<string, { get?: { parameters?: Array<{ name: string; in: string }> } }> }
    const expectedListParams: Record<string, string[]> = {
      '/api/merchant/customer-service/orders': ['page', 'pageSize', 'status'],
      '/api/merchant/customer-service/entitlements': ['page', 'pageSize', 'status'],
      '/api/merchant/customer-service/quota-ledger': ['page', 'pageSize', 'entitlementId', 'kind'],
      '/api/admin/customer-service/plans': ['status', 'planType'],
      '/api/admin/customer-service/orders': ['page', 'pageSize', 'merchantId', 'status', 'planType'],
      '/api/admin/customer-service/entitlements': ['page', 'pageSize', 'merchantId', 'status', 'planType'],
      '/api/admin/customer-service/quota-ledger': ['page', 'pageSize', 'merchantId', 'entitlementId', 'kind'],
      '/api/admin/customer-service/merchants': ['page', 'pageSize', 'pilot', 'search'],
    }
    for (const [routePath, paramNames] of Object.entries(expectedListParams)) {
      const documented = (openapiDoc.paths[routePath]?.get?.parameters ?? [])
        .filter((p) => p.in === 'query')
        .map((p) => p.name)
      for (const name of paramNames) {
        expect(documented).toContain(name)
      }
    }
    await api.get('/api/admin/customer-service/plans?status=active&planType=paid').set(authHeader(adminToken)).expect(200)
    await api.get('/api/admin/customer-service/merchants?page=1&pageSize=10&pilot=true&search=商家A').set(authHeader(adminToken)).expect(200)

    // P1-R2-04 & P2-R2-05: Strict write-once immutable receipts on ALL 4 idempotent POST endpoints!
    // Every replay MUST be deep-equal (`{ ...first.body, replayed: true }`) across arbitrary
    // post-commit lifecycle progression, compensations, revocations, and real DB timestamps!
    const buyA = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'p109-immutable-buy')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    expectStrictOpenApiResponse(buyA, 'POST', '/api/merchant/customer-service/purchase')

    // Grant outage compensation on A (+2 days, +3 replies), then verify live entitlement via GET.
    const compA = await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'p109-comp-1')
      .send({ outageEventId: 'OUTAGE-P109-1', bonusDays: 2, bonusReplies: 3, reason: '补偿测试' })
      .expect(201)
    expectStrictOpenApiResponse(compA, 'POST', '/api/admin/customer-service/orders/{orderNo}/outage-compensation')
    expect(typeof compA.body.quotaLedgerId).toBe('number')
    const entAfterComp = await api
      .get(`/api/admin/customer-service/entitlements/${buyA.body.entitlementId}`)
      .set(authHeader(adminToken))
      .expect(200)
    expectStrictOpenApiResponse(entAfterComp, 'GET', '/api/admin/customer-service/entitlements/{id}')
    expect(entAfterComp.body.remainingReplies).toBe(8)

    // Consume 1 reply AFTER compensation using real DB clock (`P2-R2-05` — zero future offset!).
    const passA = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: merchantA.id,
        draftHash: 'c'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: [],
        allPassed: true,
      },
    })
    const kvA = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 1,
        snapshotHash: 'c'.repeat(64),
        serviceOverviewSnapshot: 'overview',
        policyBoundarySnapshot: 'boundary',
        handoffRuleSnapshot: 'handoff',
        faqItemsSnapshot: [],
        publishedByUserId: merchantA.userId,
        previewPassId: passA.id,
        legalConsentVersion: '1.2',
      },
    })
    const taskA = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 801,
        merchantId: merchantA.id,
        triggerMessageId: 801,
        buyerMessageEpoch: 1,
        entitlementId: buyA.body.entitlementId,
        knowledgeVersionIdSnapshot: kvA.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        scheduledRunAt: new Date(),
      },
    })
    await prisma.$transaction(async (tx) => {
      const dbNow = await readDbClockTimestamp(tx)
      await consumePaidReplyQuotaInTx(tx, {
        merchantId: merchantA.id,
        entitlementId: buyA.body.entitlementId,
        aiTaskId: taskA.id,
        channel: 'pre_sales',
        conversationRef: 'MNPS-P109-1',
        dbNow,
      })
    })

    // Partial refund AFTER consumption.
    const refundA = await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'p109-refund-1')
      .send({ refundPoints: 30, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: '折让测试' })
      .expect(200)
    expectStrictOpenApiResponse(refundA, 'POST', '/api/admin/customer-service/orders/{orderNo}/refund-adjustment')
    const entAfterRefund = await api
      .get(`/api/merchant/customer-service/entitlements/${buyA.body.entitlementId}`)
      .set(authHeader(tokenA))
      .expect(200)
    expect(entAfterRefund.body.remainingReplies).toBe(7)

    // Move A's endsAt into the past (overdue!) WITHOUT running cron, then replay compA, refundA, and buyA:
    // Replays MUST NOT advance/expire/forfeit A AND MUST be bit-for-bit deep-equal to initial receipts!
    const pastStart = new Date(Date.now() - 12 * DAY_MS)
    const pastEnd = new Date(Date.now() - 2 * DAY_MS)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyA.body.entitlementId },
      data: { startsAt: pastStart, originalEndsAt: pastEnd, endsAt: pastEnd },
    })

    const compReplay = await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'p109-comp-1')
      .send({ outageEventId: 'OUTAGE-P109-1', bonusDays: 2, bonusReplies: 3, reason: '补偿测试' })
      .expect(200)
    expectStrictOpenApiResponse(compReplay, 'POST', '/api/admin/customer-service/orders/{orderNo}/outage-compensation')
    expect(compReplay.body).toEqual({ ...compA.body, replayed: true })
    // A MUST still NOT have been expired/forfeited by the replay!
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })).status).toBe('active')
    expect(
      await prisma.customerServiceQuotaLedger.count({ where: { entitlementId: buyA.body.entitlementId, kind: 'expire_forfeit' } }),
    ).toBe(0)

    const refundReplay = await api
      .post(`/api/admin/customer-service/orders/${buyA.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'p109-refund-1')
      .send({ refundPoints: 30, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: '折让测试' })
      .expect(200)
    expectStrictOpenApiResponse(refundReplay, 'POST', '/api/admin/customer-service/orders/{orderNo}/refund-adjustment')
    expect(refundReplay.body).toEqual({ ...refundA.body, replayed: true })
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyA.body.entitlementId } })).status).toBe('active')

    const buyAReplay = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'p109-immutable-buy')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(200)
    expectStrictOpenApiResponse(buyAReplay, 'POST', '/api/merchant/customer-service/purchase')
    expect(buyAReplay.body).toEqual({ ...buyA.body, replayed: true })

    // P1-R2-04 Sequence 1: A active -> scheduled B revoked -> buy scheduled C -> replay C is strictly deep-equal!
    const { user: ownerC, password: passC } = await createTestUser('cs-owner-r2seq1@test.local', 'pass123', 'merchant', 2000)
    await prisma.user.update({ where: { id: ownerC.id }, data: { emailVerified: new Date() } })
    await prisma.merchant.create({ data: { userId: ownerC.id, name: '商家R2Seq1', status: 'active', customerServiceAiPilot: true } })
    const tokenC = (await loginAs(ownerC.email, passC)).accessToken
    const seq1A = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenC))
      .set('Idempotency-Key', 'r2-seq1-a')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    const seq1B = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenC))
      .set('Idempotency-Key', 'r2-seq1-b')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    await api
      .post(`/api/admin/customer-service/orders/${seq1B.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq1-revoke-b')
      .send({ refundPoints: 100, revokeEntitlement: true, reasonCategory: 'merchant_cancel', reason: '取消 B' })
      .expect(200)
    const seq1C = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenC))
      .set('Idempotency-Key', 'r2-seq1-c')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    // Shift C via A compensation, then replay C -> strictly bit-for-bit identical!
    await api
      .post(`/api/admin/customer-service/orders/${seq1A.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq1-comp-a')
      .send({ outageEventId: 'OUTAGE-R2-SEQ1', bonusDays: 2, bonusReplies: 0, reason: 'A 延长顺延 C' })
      .expect(201)
    const seq1CReplay = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenC))
      .set('Idempotency-Key', 'r2-seq1-c')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(200)
    expect(seq1CReplay.body).toEqual({ ...seq1C.body, replayed: true })

    // P1-R2-04 Sequence 2: scheduled C partial refund -> A compensated +2d shifting C -> replay C refund is strictly deep-equal!
    const seq2RefundC = await api
      .post(`/api/admin/customer-service/orders/${seq1C.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq2-refund-c')
      .send({ refundPoints: 20, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: 'C 部分折让' })
      .expect(200)
    await api
      .post(`/api/admin/customer-service/orders/${seq1A.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq2-comp-a-2')
      .send({ outageEventId: 'OUTAGE-R2-SEQ2', bonusDays: 2, bonusReplies: 0, reason: 'A 再延长 2 天' })
      .expect(201)
    const seq2RefundCReplay = await api
      .post(`/api/admin/customer-service/orders/${seq1C.body.order.orderNo}/refund-adjustment`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq2-refund-c')
      .send({ refundPoints: 20, revokeEntitlement: false, reasonCategory: 'goodwill_partial', reason: 'C 部分折让' })
      .expect(200)
    expect(seq2RefundCReplay.body).toEqual({ ...seq2RefundC.body, replayed: true })

    // P2-02: When A expires (`A.endsAt <= now === B.startsAt`) before cron runs, `GET /plans` reports B as active & eligible to renew!
    const buyB1 = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'p202-b1')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    const buyB2 = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'p202-b2')
      .send({ planId: plan.id, expectedPricePoints: 100, expectedPlanVersion: plan.version })
      .expect(201)
    const bTakeoverTime = new Date(Date.now() - 1_000)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyB1.body.entitlementId },
      data: {
        startsAt: new Date(bTakeoverTime.getTime() - 10 * DAY_MS),
        originalEndsAt: bTakeoverTime,
        endsAt: bTakeoverTime,
      },
    })
    await prisma.customerServiceEntitlement.update({
      where: { id: buyB2.body.entitlementId },
      data: {
        startsAt: bTakeoverTime,
        originalEndsAt: new Date(bTakeoverTime.getTime() + 10 * DAY_MS),
        endsAt: new Date(bTakeoverTime.getTime() + 10 * DAY_MS),
      },
    })
    const plansWhileBTookOver = await api.get('/api/merchant/customer-service/plans').set(authHeader(tokenB)).expect(200)
    expect(plansWhileBTookOver.body.eligibility.hasActiveService).toBe(true)
    expect(plansWhileBTookOver.body.eligibility.hasScheduledEntitlement).toBe(false)
    expect(plansWhileBTookOver.body.eligibility.paidPurchaseEligible).toBe(true)

    // P2-03: Lifecycle cron per-merchant fault isolation — failing low merchantId A MUST NOT block higher merchantId B!
    resetCsEntitlementLifecycleCursorForTests()
    const batchResult = await runCsEntitlementLifecycleBatch(undefined, {
      advanceMerchant: async (mId, nowOverride) => {
        if (mId === merchantA.id) throw new Error('simulated poison merchant failure')
        const { advanceSingleMerchantLifecycle } = await import('../modules/customerServiceBilling/index.js')
        return advanceSingleMerchantLifecycle(mId, nowOverride)
      },
    })
    expect(batchResult.failedMerchants).toBe(1)
    expect(batchResult.failedMerchantIds).toEqual([merchantA.id])
    expect(batchResult.processedMerchants).toBeGreaterThanOrEqual(1)
    // Merchant B STILL advanced cleanly despite Merchant A failing!
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB1.body.entitlementId } })).status).toBe('expired')
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: buyB2.body.entitlementId } })).status).toBe('active')

    // P1-R2-04 Sequence 3: B2 naturally activated from scheduled -> compensated -> later mutated -> replay B2 comp is strictly deep-equal!
    const seq3CompB2 = await api
      .post(`/api/admin/customer-service/orders/${buyB2.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq3-comp-b2')
      .send({ outageEventId: 'OUTAGE-R2-SEQ3', bonusDays: 1, bonusReplies: 2, reason: '自然接管后补偿' })
      .expect(201)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyB2.body.entitlementId },
      data: { usedReplies: 1, remainingReplies: 6, version: { increment: 1 } },
    })
    const seq3CompB2Replay = await api
      .post(`/api/admin/customer-service/orders/${buyB2.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'r2-seq3-comp-b2')
      .send({ outageEventId: 'OUTAGE-R2-SEQ3', bonusDays: 1, bonusReplies: 2, reason: '自然接管后补偿' })
      .expect(200)
    expect(seq3CompB2Replay.body).toEqual({ ...seq3CompB2.body, replayed: true })

    // P1-08 (real two-tx Slot 7 blocking crossing `endsAt`):
    // Hold `CustomerServiceEntitlement FOR UPDATE` until `endsAt` passes -> `POST /outage-compensation`
    // blocks before `endsAt`, unblocks AFTER `endsAt`, reads post-lock clock -> expires & returns 409!
    const soonEndsAt = new Date(Date.now() + 350)
    await prisma.customerServiceEntitlement.update({
      where: { id: buyB2.body.entitlementId },
      data: {
        startsAt: new Date(soonEndsAt.getTime() - 60_000),
        originalEndsAt: soonEndsAt,
        endsAt: soonEndsAt,
      },
    })
    let releaseEntLock!: () => void
    const entLocked = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "CustomerServiceEntitlement"
          WHERE "id" = ${buyB2.body.entitlementId}
          FOR UPDATE
        `
        resolve()
        await new Promise<void>((r) => {
          releaseEntLock = r
        })
      })
    })
    await entLocked

    const compBlockedPromise = api
      .post(`/api/admin/customer-service/orders/${buyB2.body.order.orderNo}/outage-compensation`)
      .set(authHeader(adminToken))
      .set('Idempotency-Key', 'p108-cross-expiry-comp')
      .send({ outageEventId: 'OUTAGE-P108-CROSS', bonusDays: 2, bonusReplies: 0, reason: '跨到期锁等待测试' })

    await new Promise((r) => setTimeout(r, 450)) // cross `endsAt` while holding Slot 7 lock
    releaseEntLock()
    const compBlockedRes = await compBlockedPromise
    expect(compBlockedRes.status).toBe(409)
  })

  it('blocks rollout, purchase, renewal, and trial when model context window is unregistered, auto-downgrades on model switch, and preserves committed idempotent replays (P1-R4-01)', async () => {
    const { adminToken, ownerA, merchantA, tokenA, ownerB, merchantB, tokenB } = await setupAdminAndMerchants()
    const { trialPlan, paidPlan } = await createPlans(adminToken)

    // 1. Default placeholder model (`gpt-6-luna`) and removed alias (`claude-sonnet-4`) MUST block opening
    //    both `csPaidPurchaseMode` and `csTrialMode` in admin rollout even when AI + CS AI + API key are enabled.
    const initAi = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    expect(initAi.body.model).toBe('gpt-6-luna')
    const cfgDefaultModel = await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: initAi.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        customerServiceAiAudience: 'all',
        apiKey: TEST_AI_KEY,
      })
      .expect(200)
    expect(cfgDefaultModel.body.model).toBe('gpt-6-luna')

    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(409)
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all' })
      .expect(409)
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'pilot', csPaidPurchaseMode: 'pilot' })
      .expect(409)
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'pilot', csTrialMode: 'pilot' })
      .expect(409)

    // Switch to verified `gpt-4o-mini` and open full rollout -> commit one paid order (merchantA) + one trial (merchantB)
    // to verify idempotent replay remains unaffected when model later becomes unverified.
    await enableFullCsRollout(adminToken)

    const paidBuyBody = {
      planId: paidPlan.id,
      expectedPricePoints: paidPlan.pricePoints,
      expectedPlanVersion: paidPlan.version,
    }
    const committedBuy = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'p1-r4-01-committed-buy-1')
      .send(paidBuyBody)
      .expect(201)

    const trialClaimBody = {
      planId: trialPlan.id,
      expectedPlanVersion: trialPlan.version,
    }
    const committedTrial = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenB))
      .set('Idempotency-Key', 'p1-r4-01-committed-trial-1')
      .send(trialClaimBody)
      .expect(201)

    // Provision a fresh 3rd merchant (merchantC) with points & zero order history to test fresh purchase & trial blocks.
    const { user: ownerC, password: passC } = await createTestUser('cs-billing-owner-c@test.local', 'pass123', 'merchant', 1500)
    await prisma.user.update({ where: { id: ownerC.id }, data: { emailVerified: new Date() } })
    const merchantC = await prisma.merchant.create({
      data: { userId: ownerC.id, name: '未登记模型校验店', status: 'active', customerServiceAiPilot: true },
    })
    const tokenC = (await loginAs(ownerC.email, passC)).accessToken

    // 2. Switching model from verified `gpt-4o-mini` -> unregistered `claude-sonnet-4` MUST atomically
    //    auto-downgrade BOTH `csPaidPurchaseMode` and `csTrialMode` to `off` under Slot 2 EX!
    const cfgBeforeSwitch = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfgBeforeSwitch.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        customerServiceAiAudience: 'all',
        model: 'claude-sonnet-4',
      })
      .expect(200)

    const rolloutAfterBadModel = await api
      .get('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .expect(200)
    expect(rolloutAfterBadModel.body.csPaidPurchaseMode).toBe('off')
    expect(rolloutAfterBadModel.body.csTrialMode).toBe('off')

    // Admin rollout MUST reject reopening while `claude-sonnet-4` is configured.
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(409)

    // 3. Even if rollout flags were forced open directly in DB (e.g. legacy DB state / out-of-band update),
    //    purchase, renewal, trial, and plans eligibility MUST all fail closed for both `claude-sonnet-4` and `gpt-6-luna`!
    for (const key of ['csPreSalesMode', 'csTrialMode', 'csPaidPurchaseMode'] as const) {
      await prisma.systemConfig.upsert({
        where: { key },
        create: { key, value: 2 },
        update: { value: 2 },
      })
    }

    const spendSpy = vi.spyOn(walletModule, 'spendInTx')
    for (const badModel of ['claude-sonnet-4', 'gpt-6-luna'] as const) {
      await prisma.aiRuntimeConfig.update({
        where: { id: 1 },
        data: { model: badModel, version: { increment: 1 } },
      })

      // Plans eligibility hides both trial & paid purchase.
      const plansRes = await api.get('/api/merchant/customer-service/plans').set(authHeader(tokenC)).expect(200)
      expect(plansRes.body.eligibility.paidPurchaseEligible, badModel).toBe(false)
      expect(plansRes.body.eligibility.trialEligible, badModel).toBe(false)

      // Fresh paid purchase rejected 409, ZERO wallet calls, ZERO balance change, ZERO orders/entitlements.
      await api
        .post('/api/merchant/customer-service/purchase')
        .set(authHeader(tokenC))
        .set('Idempotency-Key', `p1-r4-01-blocked-buy-${badModel}`)
        .send(paidBuyBody)
        .expect(409)

      // Renewal for merchantA (who already has an active paid entitlement) also rejected 409, ZERO wallet calls.
      await api
        .post('/api/merchant/customer-service/purchase')
        .set(authHeader(tokenA))
        .set('Idempotency-Key', `p1-r4-01-blocked-renew-${badModel}`)
        .send(paidBuyBody)
        .expect(409)

      // Fresh trial claim rejected 409, ZERO order/entitlement, one-time trial NOT consumed.
      await api
        .post('/api/merchant/customer-service/trial')
        .set(authHeader(tokenC))
        .set('Idempotency-Key', `p1-r4-01-blocked-trial-${badModel}`)
        .send(trialClaimBody)
        .expect(409)

      // Pre-existing committed purchase & trial STILL replay idempotently (200, replayed=true)!
      const replayBuy = await api
        .post('/api/merchant/customer-service/purchase')
        .set(authHeader(tokenA))
        .set('Idempotency-Key', 'p1-r4-01-committed-buy-1')
        .send(paidBuyBody)
        .expect(200)
      expect(replayBuy.body.replayed).toBe(true)
      expect(replayBuy.body.order.orderNo).toBe(committedBuy.body.order.orderNo)

      const replayTrial = await api
        .post('/api/merchant/customer-service/trial')
        .set(authHeader(tokenB))
        .set('Idempotency-Key', 'p1-r4-01-committed-trial-1')
        .send(trialClaimBody)
        .expect(200)
      expect(replayTrial.body.replayed).toBe(true)
      expect(replayTrial.body.order.orderNo).toBe(committedTrial.body.order.orderNo)
    }

    expect(spendSpy).not.toHaveBeenCalled()
    expect((await prisma.pointAccount.findUniqueOrThrow({ where: { userId: ownerC.id } })).generalBalance).toBe(1500)
    expect((await prisma.pointAccount.findUniqueOrThrow({ where: { userId: ownerA.id } })).generalBalance).toBe(1700)
    expect(await prisma.customerServicePurchaseOrder.count({ where: { merchantId: merchantC.id } })).toBe(0)
    expect(await prisma.customerServiceEntitlement.count({ where: { merchantId: merchantC.id } })).toBe(0)
    expect(await prisma.customerServiceEntitlement.count({ where: { merchantId: merchantA.id } })).toBe(1)
    expect(await prisma.customerServiceEntitlement.count({ where: { merchantId: merchantB.id } })).toBe(1)
    expect(ownerB.id).toBeGreaterThan(0)

    // 4. Positive control: restoring verified official direct Anthropic `claude-sonnet-4-20250514`
    //    via `PUT /api/admin/ai/config` does NOT auto-reopen downgraded rollout modes; after explicit
    //    admin rollout reopen, merchantC can claim its untouched one-time trial (201) and merchantA can renew (201).
    await prisma.systemConfig.update({ where: { key: 'csPaidPurchaseMode' }, data: { value: 0 } })
    await prisma.systemConfig.update({ where: { key: 'csTrialMode' }, data: { value: 0 } })
    const cfgBeforeRestore = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfgBeforeRestore.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        customerServiceAiAudience: 'all',
        protocol: 'anthropic_messages',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-4-20250514',
        apiKey: TEST_AI_KEY,
      })
      .expect(200)

    const rolloutStillOff = await api.get('/api/admin/customer-service/rollout').set(authHeader(adminToken)).expect(200)
    expect(rolloutStillOff.body.csPaidPurchaseMode).toBe('off')
    expect(rolloutStillOff.body.csTrialMode).toBe('off')

    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    const plansRestored = await api.get('/api/merchant/customer-service/plans').set(authHeader(tokenC)).expect(200)
    expect(plansRestored.body.eligibility.trialEligible).toBe(true)
    expect(plansRestored.body.eligibility.paidPurchaseEligible).toBe(true)

    const trialSuccess = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenC))
      .set('Idempotency-Key', 'p1-r4-01-trial-after-verified-model')
      .send(trialClaimBody)
      .expect(201)
    expect(trialSuccess.body.order.chargedPoints).toBe(0)

    const renewSuccess = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'p1-r4-01-renew-after-verified-model')
      .send(paidBuyBody)
      .expect(201)
    expect(renewSuccess.body.order.chargedPoints).toBe(300)
    expect(spendSpy).toHaveBeenCalledTimes(1)
  })
})
