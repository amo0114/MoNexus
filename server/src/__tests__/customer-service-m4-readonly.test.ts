import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
import { merchantBurnCircuitScope } from '../lib/ai/csCircuitBreaker.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { setAuthorization, type AdminPermission } from '../modules/adminAuthorization/service.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

let seq = 0
const key = () => `cs-m4-ro-${++seq}`
const origAiCredEncKey = config.ai.credentialsEncKey

beforeEach(() => __setDeliveryStorageForTesting(new DeliveryMemoryStorage()))
afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.ai.credentialsEncKey = origAiCredEncKey
})

async function grantAdminPermissions(superAdminId: number, targetUserId: number, permissions: AdminPermission[]) {
  const existing = await prisma.adminAuthorization.findUniqueOrThrow({ where: { userId: targetUserId } })
  await setAuthorization(superAdminId, targetUserId, key(), {
    tier: 'operator',
    expectedVersion: existing.version,
    permissions,
    reason: 'm4 readonly test grant',
  })
}

async function session(email: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(email, 'pass123', role)
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  return { user, h: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

async function seedPublishedMerchantCs(opts: {
  merchantId: number
  ownerUserId: number
  adminUserId: number
  publishedHours: string | null
  draftHours: string | null
  remainingReplies?: number
  includedReplies?: number
  afterSalesAiEnabled?: boolean
  preSalesAiEnabled?: boolean
}) {
  config.ai.credentialsEncKey = 'cd'.repeat(32)
  const ciphertext = encryptAiApiKey('sk-test-m4-readonly-key-0001')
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
      merchantId: opts.merchantId,
      draftHash: 'e'.repeat(64),
      promptVersion: 'v1',
      validatorVersion: 'v1',
      previewSuiteVersion: 'v1',
      caseResults: [],
      allPassed: true,
      confirmedByUserId: opts.ownerUserId,
      confirmedAt: now,
    },
  })
  const version = await prisma.merchantCsKnowledgeVersion.create({
    data: {
      merchantId: opts.merchantId,
      versionNo: 1,
      snapshotHash: 'e'.repeat(64),
      serviceOverviewSnapshot: '主营测试服务',
      serviceHoursTextSnapshot: opts.publishedHours,
      policyBoundarySnapshot: '按平台规则处理',
      handoffRuleSnapshot: '复杂问题转人工',
      faqItemsSnapshot: [],
      publishedByUserId: opts.ownerUserId,
      previewPassId: preview.id,
      legalConsentVersion: '1.2',
    },
  })
  await prisma.merchantCsConfig.upsert({
    where: { merchantId: opts.merchantId },
    create: {
      merchantId: opts.merchantId,
      preSalesEnabled: true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      activeKnowledgeVersionId: version.id,
      serviceHoursText: opts.draftHours,
      updatedByUserId: opts.ownerUserId,
    },
    update: {
      preSalesEnabled: true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      activeKnowledgeVersionId: version.id,
      serviceHoursText: opts.draftHours,
      updatedByUserId: opts.ownerUserId,
    },
  })

  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `m4-plan-${++seq}`,
      label: 'M4 测试套餐',
      planType: 'trial',
      durationDays: 30,
      includedReplies: opts.includedReplies ?? 100,
      pricePoints: 0,
      status: 'active',
      createdByUserId: opts.adminUserId,
      updatedByUserId: opts.adminUserId,
    },
  })
  const group = await prisma.customerServicePeriodGroup.create({
    data: { merchantId: opts.merchantId, status: 'active' },
  })
  const order = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261221-M4RO${String(++seq).padStart(8, '0')}`,
      merchantId: opts.merchantId,
      buyerUserId: opts.ownerUserId,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: 'trial',
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: opts.includedReplies ?? 100,
      pricePointsSnapshot: 0,
      chargedPoints: 0,
      status: 'completed',
      idempotencyKey: key(),
      requestPayloadHash: 'f'.repeat(64),
    },
  })
  const included = opts.includedReplies ?? 100
  const remaining = opts.remainingReplies ?? 100
  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId: opts.merchantId,
      periodGroupId: group.id,
      purchaseOrderId: order.id,
      planType: 'trial',
      status: 'active',
      startsAt: now,
      originalEndsAt: new Date(now.getTime() + 30 * 86_400_000),
      endsAt: new Date(now.getTime() + 30 * 86_400_000),
      includedReplies: included,
      bonusReplies: 0,
      usedReplies: included - remaining,
      remainingReplies: remaining,
    },
  })
  return { version, group, entitlement, order }
}

describe('M4 additive read-only contracts (B1 / B2 / B3)', () => {
  it('B1: enforces order ownership 404, exposes published serviceHoursText only, hides AI on platform tickets, and adds aiDisclosureVersion to pre-sales detail', async () => {
    const admin = await session('m4-b1-admin@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('m4-b1-owner@test.local', 'pass123', {
      status: 'active',
      name: '晨星数码店',
    })
    const buyer = await session('m4-b1-buyer@test.local')
    const stranger = await session('m4-b1-stranger@test.local')

    await seedPublishedMerchantCs({
      merchantId: merchant.id,
      ownerUserId: ownerUser.id,
      adminUserId: admin.user.id,
      publishedHours: '每日 09:00-21:00（已发布）',
      draftHours: '草稿营业时间（绝不可泄露）',
      remainingReplies: 20,
    })
    await prisma.systemConfig.upsert({
      where: { key: 'csPreSalesMode' },
      create: { key: 'csPreSalesMode', value: 2 },
      update: { value: 2 },
    })

    const product = await createTestProduct('测试云盘会员', 50, 5, ['code-1'], merchant.id)
    const merchantOrder = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: merchant.id, productId: product.id, price: 50, status: 'delivered' },
    })
    const platformOrder = await prisma.order.create({
      data: { userId: buyer.user.id, merchantId: null, productId: product.id, price: 50, status: 'delivered' },
    })

    // Cross-user or nonexistent orderId MUST return 404 before exposing any shop config.
    await api.get(`/api/support/orders/${merchantOrder.id}/conversation`).set(stranger.h).expect(404)
    await api.get('/api/support/orders/99999999/conversation').set(buyer.h).expect(404)

    // Platform order returns aiEnabled=false, aiDisclosureVersion=null, serviceHoursText=null.
    const platRes = await api.get(`/api/support/orders/${platformOrder.id}/conversation`).set(buyer.h).expect(200)
    expect(platRes.body).toEqual({
      ticketNo: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      serviceHoursText: null,
    })

    // Own merchant order returns aiEnabled=true, aiDisclosureVersion='1.2', published serviceHoursText (NOT draft).
    const preOpen = await api.get(`/api/support/orders/${merchantOrder.id}/conversation`).set(buyer.h).expect(200)
    expect(preOpen.body).toEqual({
      ticketNo: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-21:00（已发布）',
    })

    // Create merchant order conversation -> detail returns aiEnabled=true, aiDisclosureVersion='1.2', published serviceHoursText.
    const convRes = await api
      .post('/api/support/conversations')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('orderId', String(merchantOrder.id))
      .field('category', 'delivery')
      .field('body', '请问如何使用')
      .field('aiDisclosureVersion', '1.2')
      .expect(201)
    expect(convRes.body.aiEnabled).toBe(true)
    expect(convRes.body.aiDisclosureVersion).toBe('1.2')
    expect(convRes.body.serviceHoursText).toBe('每日 09:00-21:00（已发布）')

    // Platform ticket ALWAYS returns aiEnabled=false, aiDisclosureVersion=null, serviceHoursText=null.
    const platTicket = await api
      .post('/api/support/tickets')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .field('requesterRole', 'user')
      .field('category', 'account')
      .field('subject', '平台工单测试')
      .field('body', '账号问题')
      .expect(201)
    expect(platTicket.body.aiEnabled).toBe(false)
    expect(platTicket.body.aiDisclosureVersion).toBeNull()
    expect(platTicket.body.serviceHoursText).toBeNull()

    // Pre-sales conversation detail returns top-level aiDisclosureVersion='1.2' when AI is enabled.
    const psCreate = await api
      .post('/api/pre-sales')
      .set(buyer.h)
      .set('Idempotency-Key', key())
      .send({ sourceType: 'product', productId: product.id, body: '支持哪些平台？', aiDisclosureVersion: '1.2' })
      .expect(201)
    expect(psCreate.body.aiEnabled).toBe(true)
    expect(psCreate.body.aiDisclosureVersion).toBe('1.2')
  })

  it('B2: exposes consumptionHealth on /config and suspended-safe /entitlements without fabricated openedAt', async () => {
    const admin = await session('m4-b2-admin@test.local', 'admin')
    const { user: ownerUser, merchant } = await createTestMerchant('m4-b2-owner@test.local', 'pass123', {
      status: 'active',
      name: '极光旗舰店',
    })
    const ownerH = authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken)

    // 100 total replies, 20 remaining -> ceil(100 * 20 / 100) = 20 -> isLowWatermark=true, isExhausted=false.
    const { entitlement } = await seedPublishedMerchantCs({
      merchantId: merchant.id,
      ownerUserId: ownerUser.id,
      adminUserId: admin.user.id,
      publishedHours: '09:00-18:00',
      draftHours: '09:00-18:00',
      includedReplies: 100,
      remainingReplies: 20,
    })

    const now = new Date()
    await prisma.customerServiceQuotaLedger.createMany({
      data: [
        {
          merchantId: merchant.id,
          entitlementId: entitlement.id,
          kind: 'ai_reply_consume',
          delta: -1,
          remainingAfter: 21,
          createdAt: new Date(now.getTime() - 3 * 60_000),
        },
        {
          merchantId: merchant.id,
          entitlementId: entitlement.id,
          kind: 'ai_reply_consume',
          delta: -1,
          remainingAfter: 20,
          createdAt: new Date(now.getTime() - 2 * 60 * 60_000),
        },
        // Non-consumption ledger entry MUST NOT inflate trend counts.
        {
          merchantId: merchant.id,
          entitlementId: entitlement.id,
          kind: 'grant',
          delta: 100,
          remainingAfter: 100,
          createdAt: new Date(now.getTime() - 1 * 60_000),
        },
      ],
    })
    const openedUntil = new Date(now.getTime() + 15 * 60_000)
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope: merchantBurnCircuitScope(merchant.id) },
      create: { scope: merchantBurnCircuitScope(merchant.id), state: 'open', openedUntil, version: 2 },
      update: { state: 'open', openedUntil, version: 2 },
    })

    const cfgRes = await api.get('/api/merchant/customer-service/config').set(ownerH).expect(200)
    expect(cfgRes.body.consumptionHealth).toMatchObject({
      hasActiveEntitlement: true,
      activeEntitlementId: entitlement.id,
      lowWatermarkPercent: 20,
      lowWatermarkThreshold: 20,
      totalReplies: 100,
      usedReplies: 80,
      remainingReplies: 20,
      isLowWatermark: true,
      isExhausted: false,
      trendWindowMin: 10,
      configuredBurnWindowMin: 10,
      recentConsumed10m: 1,
      recentConsumed24h: 2,
      aiOutboundHardDisabledScope: 'api_instance',
      burnCircuit: {
        state: 'open',
        isOpen: true,
      },
    })
    expect('openedAt' in cfgRes.body.consumptionHealth.burnCircuit).toBe(false)

    // Suspend merchant: /config blocked with 403, /entitlements STILL accessible with consumptionHealth!
    await prisma.merchant.update({ where: { id: merchant.id }, data: { status: 'suspended' } })
    await api.get('/api/merchant/customer-service/config').set(ownerH).expect(403)
    const entRes = await api.get('/api/merchant/customer-service/entitlements').set(ownerH).expect(200)
    expect(entRes.body.consumptionHealth).toMatchObject({
      hasActiveEntitlement: true,
      remainingReplies: 20,
      isLowWatermark: true,
      isExhausted: false,
      recentConsumed10m: 1,
      recentConsumed24h: 2,
      burnCircuit: { state: 'open', isOpen: true },
    })
  })

  it('B3: enforces customer_service.read + no-store, separates NULL usage & post-gen rejections, and ranks only anomalous buyers', async () => {
    const superAdmin = await session('m4-b3-super@test.local', 'admin')
    const deniedAdmin = await session('m4-b3-denied@test.local', 'admin')
    const readerAdmin = await session('m4-b3-reader@test.local', 'admin')
    await grantAdminPermissions(superAdmin.user.id, deniedAdmin.user.id, ['orders.read'])
    await grantAdminPermissions(superAdmin.user.id, readerAdmin.user.id, ['customer_service.read'])

    await api.get('/api/admin/customer-service/observability').set(deniedAdmin.h).expect(403)

    const { user: ownerUser, merchant } = await createTestMerchant('m4-b3-owner@test.local', 'pass123', {
      status: 'active',
      name: '观测测试店',
    })
    const { version, group, entitlement } = await seedPublishedMerchantCs({
      merchantId: merchant.id,
      ownerUserId: ownerUser.id,
      adminUserId: superAdmin.user.id,
      publishedHours: null,
      draftHours: null,
    })

    const normalBuyer = await session('m4-b3-normal@test.local')
    const anomalyBuyer = await session('m4-b3-anomaly@test.local')

    const normalConv = await prisma.preSalesConversation.create({
      data: {
        conversationNo: `MNPS20261221-NORM00000001`,
        buyerUserId: normalBuyer.user.id,
        merchantId: merchant.id,
        servicePeriodGroupId: group.id,
        sourceType: 'shop',
        status: 'open',
        receptionStatus: 'ai_replied',
        requestKey: key(),
        requestHash: '1'.repeat(64),
      },
    })
    const anomalyConv = await prisma.preSalesConversation.create({
      data: {
        conversationNo: `MNPS20261221-ANOM00000001`,
        buyerUserId: anomalyBuyer.user.id,
        merchantId: merchant.id,
        servicePeriodGroupId: group.id,
        sourceType: 'shop',
        status: 'open',
        receptionStatus: 'waiting_human',
        requestKey: key(),
        requestHash: '2'.repeat(64),
      },
    })

    const now = new Date()
    // 1) Known usage + NULL usage AiGenerations
    const genKnown = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorRole: 'system',
        merchantId: merchant.id,
        targetType: 'cs_pre_sales',
        targetId: normalConv.id,
        provider: 'openai',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'a'.repeat(64),
        status: 'succeeded',
        inputTokens: 300,
        outputTokens: 80,
      },
    })
    const genNullUsage = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorRole: 'system',
        merchantId: merchant.id,
        targetType: 'cs_pre_sales',
        targetId: anomalyConv.id,
        provider: 'openai',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'b'.repeat(64),
        status: 'succeeded',
        inputTokens: null,
        outputTokens: null,
      },
    })
    const genPostRejected = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorRole: 'system',
        merchantId: merchant.id,
        targetType: 'cs_pre_sales',
        targetId: anomalyConv.id,
        provider: 'openai',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'c'.repeat(64),
        status: 'succeeded',
        inputTokens: 200,
        outputTokens: 50,
      },
    })

    // 2) Billable quota ledger row (independent source)
    await prisma.customerServiceQuotaLedger.create({
      data: {
        merchantId: merchant.id,
        entitlementId: entitlement.id,
        kind: 'ai_reply_consume',
        delta: -1,
        remainingAfter: 99,
      },
    })

    // 3) Tasks covering every observability bucket + normal high-volume vs anomalous buyer
    await prisma.customerServiceAiTask.createMany({
      data: [
        // Normal buyer: 2 published replies + 1 clarify -> anomalyScore = 0 (MUST NOT appear in topAnomalyBuyers!)
        {
          channel: 'pre_sales',
          conversationId: normalConv.id,
          merchantId: merchant.id,
          triggerMessageId: 101,
          buyerMessageEpoch: 1,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'published',
          lastOutcomeCode: 'published_reply',
          aiGenerationId: genKnown.id,
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: normalConv.id,
          merchantId: merchant.id,
          triggerMessageId: 102,
          buyerMessageEpoch: 2,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'published',
          lastOutcomeCode: 'published_clarify',
          aiGenerationId: null,
          scheduledRunAt: now,
          completedAt: now,
        },
        // Anomaly buyer: suppressed + guard rejection + outbound_outcome_unknown + post-generation rejected
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 201,
          buyerMessageEpoch: 1,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'discarded_stale',
          lastOutcomeCode: 'suppressed_duplicate',
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 202,
          buyerMessageEpoch: 2,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'handoff',
          lastOutcomeCode: 'sensitive_pattern',
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 203,
          buyerMessageEpoch: 3,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'failed_terminal',
          lastOutcomeCode: 'outbound_outcome_unknown',
          aiGenerationId: genNullUsage.id,
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 204,
          buyerMessageEpoch: 4,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'handoff',
          lastOutcomeCode: 'unsupported_claim',
          aiGenerationId: genPostRejected.id,
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 205,
          buyerMessageEpoch: 5,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'handoff',
          lastOutcomeCode: 'buyer_daily_limit_exceeded',
          scheduledRunAt: now,
          completedAt: now,
        },
        {
          channel: 'pre_sales',
          conversationId: anomalyConv.id,
          merchantId: merchant.id,
          triggerMessageId: 206,
          buyerMessageEpoch: 6,
          entitlementId: entitlement.id,
          knowledgeVersionIdSnapshot: version.id,
          configAuthEpochSnapshot: 1,
          runtimeConfigVersionSnapshot: 1,
          status: 'superseded',
          lastOutcomeCode: 'superseded_after_sales_rate_limited',
          scheduledRunAt: now,
          completedAt: now,
        },
      ],
    })

    const res = await api
      .get('/api/admin/customer-service/observability?days=7')
      .set(readerAdmin.h)
      .expect(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body.window.days).toBe(7)
    expect(res.body.window.timeZone).toBe('Asia/Shanghai')
    expect(res.body.costAttribution).toMatchObject({
      totalCalls: 3,
      knownUsageCalls: 2,
      missingUsageCalls: 1,
      knownInputTokens: 500,
      knownOutputTokens: 130,
      outboundOutcomeUnknownTasks: 1,
      publishedBillableReplies: 1,
      freeClarifies: 1,
      preOutboundSuppressedTasks: 1,
      postGenerationInvalidatedOrRejectedTasks: 1,
    })

    // Only anomalyBuyer appears; normalBuyer excluded; maskedEmail omitted by default.
    // Daily limit hits and per-minute rate limit hits are reported strictly separately (P2-02).
    expect(res.body.topAnomalyBuyers).toHaveLength(1)
    expect(res.body.topAnomalyBuyers[0]).toEqual({
      buyerUserId: anomalyBuyer.user.id,
      preSalesTasks: 6,
      afterSalesTasks: 0,
      totalTasks: 6,
      suppressedCount: 1,
      dailyLimitHits: 1,
      rateLimitHits: 1,
      guardRejections: 1,
      anomalyScore: 10,
    })
    expect(res.body.anomalyRule.formula).toBe(
      'suppressedCount * 2 + dailyLimitHits * 3 + rateLimitHits * 2 + guardRejections * 3',
    )
    expect(typeof res.body.anomalyRule.coverageNote).toBe('string')
    expect(res.body.anomalyRule.coverageNote.length).toBeGreaterThan(0)
    expect('maskedEmail' in res.body.topAnomalyBuyers[0]).toBe(false)

    // When includeMaskedEmail=true is explicitly requested, maskedEmail is included.
    const withEmail = await api
      .get('/api/admin/customer-service/observability?days=7&includeMaskedEmail=true')
      .set(readerAdmin.h)
      .expect(200)
    expect(withEmail.body.topAnomalyBuyers[0].maskedEmail).toBe('m4***@test.local')
  })
})
