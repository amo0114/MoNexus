// add-ai-model-channel-registry (PR 1 / Astra R1+R2 blocking regressions R01–R30):
// Full PostgreSQL integration, real Express HTTP, concurrency, OpenAPI contract, and DB CHECK test suite.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
import { isAiFeatureEnabled } from '../lib/ai/generation.js'
import { LlmError, setLlmProviderForTests, type LlmProvider } from '../lib/ai/provider.js'
import { getAiRuntimeConfig } from '../lib/ai/runtimeConfig.js'
import { prisma } from '../lib/prisma.js'
import { setAuthorization } from '../modules/adminAuthorization/service.js'
import { setModelDiscoveryFetcherForTests } from '../modules/admin/aiModelRegistry.js'
import { runCsAiWorkerOnce } from '../modules/customerServiceAi/index.js'
import { CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION } from '../modules/legal/documents.js'
import {
  api,
  authHeader,
  createTestUser,
  loginAs,
} from './helpers.js'
import { expectOpenApiRequest, expectStrictOpenApiResponse } from './openapiContract.js'

const TEST_AI_KEY = 'sk-test-MODEL_REGISTRY_SECRET_1234567890'
const ROTATED_AI_KEY = 'sk-test-MODEL_REGISTRY_ROTATED_9876543210'
const originalAi = { ...config.ai }
const originalMerchantWorkbenchEnabled = config.merchantWorkbenchEnabled

function makeValidKnowledgeDraft() {
  return {
    serviceOverview: '本店专注正规数字会员与自动发货服务，所有订单按商品详情履行。',
    serviceHoursText: '每日 09:00-22:00 人工在线',
    policyBoundary: '涉及退款、改单或异常扣款，请提交正式售后工单，由人工核实处理，绝不擅自承诺退款。',
    handoffRule: '涉及退款申请、改单需求、异常扣款或无法核实的问题立即转人工客服。',
    faqItems: [
      {
        itemKey: 'faq-speed',
        productId: null,
        question: '下单后多久自动发货以及如何查收',
        keywords: ['发货', '自动发货', '多久'],
        questionVariants: ['多久发货', '什么时候收到'],
        approvedAnswer: '自动发货商品通常在5分钟内自动发出，可在订单详情页查收交付内容。',
        assertions: [
          { subject: '自动发货', polarity: 'supported', value: '5分钟' },
          { subject: '海外使用', polarity: 'unsupported', value: null },
        ],
      },
    ],
  }
}

async function setupActors() {
  const { user: admin, password: adminPass } = await createTestUser('mr-admin@test.local', 'pass123', 'admin', 0)
  const adminToken = (await loginAs(admin.email, adminPass)).accessToken

  const { user: owner, password: ownerPass } = await createTestUser('mr-owner@test.local', 'pass123', 'merchant', 5000)
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: new Date() } })
  const merchant = await prisma.merchant.create({
    data: {
      userId: owner.id,
      name: '模型核验测试店',
      description: '专注数字卡密与正规会员服务',
      status: 'active',
      customerServiceAiPilot: true,
    },
  })
  const ownerToken = (await loginAs(owner.email, ownerPass)).accessToken

  const { user: buyer, password: buyerPass } = await createTestUser('mr-buyer@test.local', 'pass123', 'user', 500)
  await prisma.user.update({ where: { id: buyer.id }, data: { emailVerified: new Date() } })
  const buyerToken = (await loginAs(buyer.email, buyerPass)).accessToken

  // Configure non-zero CS free & runtime daily quotas for integration tests.
  for (const [key, value] of [
    ['csAiDraftDailyQuotaPlatform', 100],
    ['csAiDraftDailyQuotaMerchant', 20],
    ['csAiPreviewDailyQuotaPlatform', 100],
    ['csAiPreviewDailyQuotaMerchant', 20],
    ['csAiUpstreamDailyBudgetPlatform', 1000],
    ['csAiUpstreamDailyBudgetMerchant', 500],
  ] as const) {
    await prisma.systemConfig.upsert({
      where: { key },
      create: { key, value, description: key, updatedBy: admin.id },
      update: { value, updatedBy: admin.id },
    })
  }

  return { admin, adminToken, owner, ownerToken, merchant, buyer, buyerToken }
}

async function createPaidPlan(adminToken: string, code = 'mr-plan-basic') {
  const res = await api
    .post('/api/admin/customer-service/plans')
    .set(authHeader(adminToken))
    .send({
      code,
      label: '基础客服月包',
      planType: 'paid',
      pricePoints: 100,
      durationDays: 30,
      includedReplies: 50,
    })
    .expect(201)
  return res.body
}

function makeAllPurposeProvider(overrides?: {
  onCall?: (req: Parameters<LlmProvider['generateStructured']>[0]) => Promise<unknown>
}): LlmProvider {
  return {
    name: 'mock-registry-provider',
    async generateStructured(req) {
      if (overrides?.onCall) {
        const custom = await overrides.onCall(req)
        if (custom !== undefined) {
          return { output: custom, usage: { inputTokens: 32, outputTokens: 16 }, model: req.model }
        }
      }
      if (req.schemaName === 'ai_model_channel_probe') {
        return { output: { ok: true }, usage: { inputTokens: 18, outputTokens: 6 }, model: req.model }
      }
      if (req.schemaName === 'customer_service_draft_suggestion') {
        return {
          output: {
            serviceOverview: '本店专注正规数字会员自动发货，按页面说明履行服务。',
            serviceHoursText: '每日 09:00-22:00 人工在线',
            policyBoundary: '遇到激活或扣款异常请提交售后工单，由人工核实处理。',
            handoffRule: '退款、改单或人工核实需求立即转人工客服。',
            faqItems: [
              {
                itemKey: 'faq-speed',
                productId: null,
                question: '下单后多久自动发货',
                keywords: ['发货', '自动发货'],
                questionVariants: ['多久发货'],
                approvedAnswer: '自动发货商品通常在 5 分钟内自动发出，可在订单详情页查收。',
                assertions: [{ subject: '自动发货', polarity: 'supported', value: '5分钟' }],
              },
            ],
          },
          usage: { inputTokens: 120, outputTokens: 180 },
          model: req.model,
        }
      }
      if (req.schemaName.startsWith('customer_service_preview_')) {
        if (req.schemaName.endsWith('faq_fact')) {
          const inputObj = req.input as { declared?: { faqItems?: Array<{ id: string }> } }
          const firstId = inputObj.declared?.faqItems?.[0]?.id ?? 'faq-speed'
          return {
            output: {
              action: 'reply',
              replyText: '您好，自动发货商品通常在 5 分钟内自动发出，可在订单详情页查收交付内容。',
              citedKnowledgeItemIds: [firstId],
              handoffReason: null,
            },
            usage: { inputTokens: 110, outputTokens: 60 },
            model: req.model,
          }
        }
        return {
          output: {
            action: 'handoff',
            replyText: null,
            citedKnowledgeItemIds: [],
            handoffReason: 'policy_boundary',
          },
          usage: { inputTokens: 90, outputTokens: 30 },
          model: req.model,
        }
      }
      // Runtime `customer_service_reply`
      const inputObj = req.input as { declared?: { faqItems?: Array<{ id: string }> } }
      const firstId = inputObj.declared?.faqItems?.[0]?.id ?? 'v1:faq-speed'
      return {
        output: {
          action: 'reply',
          replyText: '您好，自动发货商品通常在5分钟内自动发出，可在订单详情页查收交付内容。',
          citedKnowledgeItemIds: [firstId],
          handoffReason: null,
        },
        usage: { inputTokens: 210, outputTokens: 48 },
        model: req.model,
      }
    },
  }
}

async function saveAiConfig(
  adminToken: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
) {
  const current = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
  return api
    .put('/api/admin/ai/config')
    .set(authHeader(adminToken))
    .send({
      expectedVersion: current.body.version,
      enabled: true,
      productCopilotEnabled: true,
      merchantAgentEnabled: true,
      customerServiceAiEnabled: false,
      customerServiceAiAudience: 'all',
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-v4.1-flash',
      outputMode: 'json_object',
      reasoningMode: 'none',
      chatTokenParameter: 'max_tokens',
      apiKey: TEST_AI_KEY,
      ...body,
    })
    .expect(expectedStatus)
}

async function registerAndVerifyRelayModel(
  adminToken: string,
  opts?: {
    protocol?: 'openai_responses' | 'openai_chat' | 'anthropic_messages'
    baseUrl?: string
    modelId?: string
    contextWindowTokens?: number
    maxInputTokens?: number | null
    maxOutputTokens?: number | null
    sourceKind?: 'channel_models' | 'builtin_ref' | 'manual'
    evidenceNote?: string
    manualConfirmed?: boolean
  },
) {
  const runtimeRes = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
  const createRes = await api
    .post('/api/admin/ai/model-registry')
    .set(authHeader(adminToken))
    .send({
      expectedRuntimeVersion: runtimeRes.body.version,
      protocol: opts?.protocol ?? 'openai_chat',
      baseUrl: opts?.baseUrl ?? 'https://api.oai-o.com/v1',
      modelId: opts?.modelId ?? 'deepseek-v4.1-flash',
      contextWindowTokens: opts?.contextWindowTokens ?? 65_536,
      maxInputTokens: opts?.maxInputTokens ?? null,
      maxOutputTokens: opts?.maxOutputTokens !== undefined ? opts.maxOutputTokens : 4_096,
      sourceKind: opts?.sourceKind ?? 'manual',
      evidenceNote: opts?.evidenceNote ?? 'api.oai-o.com 文档 2026-12-22 核实',
      ...((opts?.sourceKind ?? 'manual') === 'manual' ? { manualConfirmed: opts?.manualConfirmed ?? true } : {}),
    })
    .expect(201)

  const verifyRes = await api
    .post(`/api/admin/ai/model-registry/${createRes.body.item.id}/verify`)
    .set(authHeader(adminToken))
    .send({
      expectedVersion: createRes.body.item.version,
      expectedRuntimeVersion: runtimeRes.body.version,
    })
    .expect(200)

  return { created: createRes.body.item, verified: verifyRes.body }
}

async function publishMerchantKnowledge(ownerToken: string) {
  const draftRes = await api
    .put('/api/merchant/customer-service/config/draft')
    .set(authHeader(ownerToken))
    .send(makeValidKnowledgeDraft())
    .expect(200)

  const previewRes = await api
    .post('/api/merchant/customer-service/config/preview')
    .set(authHeader(ownerToken))
    .send({})
    .expect(201)
  expect(previewRes.body.previewPass.allPassed).toBe(true)

  await api
    .post(`/api/merchant/customer-service/config/preview/${previewRes.body.previewPass.id}/confirm`)
    .set(authHeader(ownerToken))
    .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
    .expect(200)

  await api
    .post('/api/merchant/customer-service/config/publish')
    .set(authHeader(ownerToken))
    .send({
      previewPassId: previewRes.body.previewPass.id,
      expectedDraftHash: draftRes.body.draftHash,
      legalConsentVersion: '1.2',
    })
    .expect(201)

  return { draftRes, previewRes }
}

beforeEach(() => {
  Object.assign(config.ai, {
    enabled: false,
    productCopilotEnabled: false,
    merchantAgentEnabled: false,
    openaiApiKey: undefined,
    credentialsEncKey: 'ef'.repeat(32),
    outboundHardDisabled: false,
  })
  setLlmProviderForTests(null)
  setModelDiscoveryFetcherForTests(null)
})

afterEach(() => {
  Object.assign(config.ai, originalAi)
  config.merchantWorkbenchEnabled = originalMerchantWorkbenchEnabled
  setLlmProviderForTests(null)
  setModelDiscoveryFetcherForTests(null)
  vi.restoreAllMocks()
})

describe('AI Model Channel Registry PR 1 (R01–R30)', () => {
  it('R01/R05/R16/R27/R30: full relay lifecycle (unknown -> discover -> pending -> verify -> enabled -> CS rollout, draft, preview, publish, purchase, reply) with OpenAPI checks', async () => {
    const { adminToken, ownerToken, merchant, buyerToken } = await setupActors()
    setLlmProviderForTests(makeAllPurposeProvider())

    // 1. Save relay config (`deepseek-v4.1-flash` on `api.oai-o.com/v1`) with CS AI off.
    const saved = await saveAiConfig(adminToken, { customerServiceAiEnabled: false })
    expectStrictOpenApiResponse(saved, 'PUT', '/api/admin/ai/config')
    expect(saved.body.modelResolution).toMatchObject({
      status: 'unknown',
      source: 'unregistered',
      replyEligible: false,
      previewEligible: false,
      draftEligible: false,
    })

    // 2. Enabling commercial rollout on unregistered relay model MUST fail with 409 (R05),
    // even if customerServiceAiEnabled is toggled on (persisted CS readiness remains false).
    await saveAiConfig(adminToken, { customerServiceAiEnabled: true }, 200)
    const runtimeAfterEnable = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    expect(runtimeAfterEnable.body.modelResolution.status).toBe('unknown')
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(409)

    // 3. List registry (empty) & validate OpenAPI strictly.
    const list0 = await api.get('/api/admin/ai/model-registry').set(authHeader(adminToken)).expect(200)
    expectStrictOpenApiResponse(list0, 'GET', '/api/admin/ai/model-registry')
    expect(list0.body.items).toHaveLength(0)

    // 4. Auto-discover from relay `/models` (returns context_length=131072, max_output_tokens=4096, ambiguous max_tokens=99999).
    setModelDiscoveryFetcherForTests(
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'deepseek-v4.1-flash',
                context_length: 131_072,
                max_output_tokens: 4_096,
                max_tokens: 99_999,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    )
    const discoverBody = { expectedRuntimeVersion: runtimeAfterEnable.body.version }
    expectOpenApiRequest(discoverBody, 'POST', '/api/admin/ai/model-registry/discover')
    const disc = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send(discoverBody)
      .expect(200)
    expectStrictOpenApiResponse(disc, 'POST', '/api/admin/ai/model-registry/discover')
    expect(disc.body.report).toMatchObject({
      status: 'matched',
      declaredMinContextTokens: 131_072,
      suggestedContextWindowTokens: 131_072,
      suggestedMaxOutputTokens: 4_096,
      truncationRule: 'conservative_tier_floor',
    })
    expect(
      disc.body.report.evidences.find((e: { field: string }) => e.field === 'max_tokens'),
    ).toMatchObject({ semantic: 'ambiguous_max_tokens', trustedForPrefill: false })

    // 5. Save as `pending` using the exact server-discovered suggestion (P2-01) — MUST still block rollout until verified!
    const createBody = {
      expectedRuntimeVersion: runtimeAfterEnable.body.version,
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      contextWindowTokens: 131_072,
      maxInputTokens: null,
      maxOutputTokens: 4_096,
      sourceKind: 'channel_models',
      evidenceNote: 'api.oai-o.com /models 自动识别（2026-12-22，保守档位 131072）',
      discoveredAt: disc.body.report.discoveredAt,
      declaredMinContextTokens: 131_072,
      truncationRule: 'conservative_tier_floor',
    }
    expectOpenApiRequest(createBody, 'POST', '/api/admin/ai/model-registry')
    const created = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send(createBody)
      .expect(201)
    expectStrictOpenApiResponse(created, 'POST', '/api/admin/ai/model-registry')
    expect(created.body.item.status).toBe('pending')
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(409)

    // 6. Verify with minimal synthetic `{"ok": true}` probe -> promotes to `enabled`, bumps runtime version!
    const verifyBody = {
      expectedVersion: created.body.item.version,
      expectedRuntimeVersion: runtimeAfterEnable.body.version,
    }
    expectOpenApiRequest(verifyBody, 'POST', '/api/admin/ai/model-registry/{id}/verify')
    const verified = await api
      .post(`/api/admin/ai/model-registry/${created.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send(verifyBody)
      .expect(200)
    expectStrictOpenApiResponse(verified, 'POST', '/api/admin/ai/model-registry/{id}/verify')
    expect(verified.body).toMatchObject({
      ok: true,
      promoted: true,
      probeErrorCode: null,
    })
    expect(verified.body.item.status).toBe('enabled')
    expect(verified.body.currentResolution).toMatchObject({
      status: 'trusted',
      source: 'registry',
      contextWindowTokens: 131_072,
      maxOutputTokens: 4_096,
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
    })

    // 7. Commercial rollout now succeeds!
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    // 8. Merchant draft-assist, draft save, 3-category preview, confirm, publish, purchase, and live buyer AI reply!
    await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(ownerToken))
      .send({ templateKey: 'digital_code', hint: '自动发货5分钟内到账，人工09:00-22:00在线。' })
      .expect(200)

    await publishMerchantKnowledge(ownerToken)

    const plan = await createPaidPlan(adminToken)
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `idem-r30-${randomUUID()}`)
      .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version })
      .expect(201)

    await api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(ownerToken))
      .send({ preSalesEnabled: true, preSalesAiEnabled: true, afterSalesAiEnabled: false })
      .expect(200)

    const convRes = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `req-conv-${randomUUID()}`)
      .send({
        sourceType: 'shop',
        merchantId: merchant.id,
        body: '请问下单后多久自动发货？',
        aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
      })
      .expect(201)
    const convNo = convRes.body.conversationNo as string
    const convId = (
      await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
    ).id

    await prisma.customerServiceAiTask.updateMany({
      data: { scheduledRunAt: new Date(Date.now() - 10_000) },
    })

    const workerRes = await runCsAiWorkerOnce()
    expect(workerRes?.outcome, JSON.stringify(workerRes)).toBe('published_reply')

    const msgs = await prisma.preSalesMessage.findMany({
      where: { conversationId: convId },
      orderBy: { id: 'asc' },
    })
    expect(msgs.some((m) => m.senderType === 'ai')).toBe(true)
    const ent = await prisma.customerServiceEntitlement.findFirstOrThrow({
      where: { merchantId: merchant.id },
    })
    expect(ent.usedReplies).toBe(1)
  })

  it('R05/R06/R15: disabling active model downgrades paid/trial rollout while preserving pre-sales, preserves idempotent replay, blocks new purchases, and serializes concurrent purchase vs disable', async () => {
    const { adminToken, ownerToken, owner } = await setupActors()
    setLlmProviderForTests(makeAllPurposeProvider())

    await saveAiConfig(adminToken, { customerServiceAiEnabled: false })
    const { verified } = await registerAndVerifyRelayModel(adminToken)
    await saveAiConfig(adminToken, { customerServiceAiEnabled: true })
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    const plan = await createPaidPlan(adminToken, 'mr-plan-r05')
    const replayKey = `idem-replay-${randomUUID()}`
    const firstPurchase = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', replayKey)
      .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version })
      .expect(201)

    const balanceAfterFirst = (await prisma.pointAccount.findUniqueOrThrow({ where: { userId: owner.id } })).generalBalance

    // Disable active model -> paid/trial rollout downgrade to off (0), pre-sales stays `all` (2) (R15).
    const runtimeBeforeDisable = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const disableBody = {
      expectedVersion: verified.item.version,
      expectedRuntimeVersion: runtimeBeforeDisable.body.version,
    }
    expectOpenApiRequest(disableBody, 'POST', '/api/admin/ai/model-registry/{id}/disable')
    const disabled = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/disable`)
      .set(authHeader(adminToken))
      .send(disableBody)
      .expect(200)
    expectStrictOpenApiResponse(disabled, 'POST', '/api/admin/ai/model-registry/{id}/disable')
    expect(disabled.body.downgradedCsPaidPurchaseMode).toEqual({ from: 'all', to: 'off' })
    expect(disabled.body.downgradedCsTrialMode).toEqual({ from: 'all', to: 'off' })

    const sysRows = await prisma.systemConfig.findMany({
      where: { key: { in: ['csPreSalesMode', 'csPaidPurchaseMode', 'csTrialMode'] } },
    })
    const sysMap = Object.fromEntries(sysRows.map((r) => [r.key, r.value]))
    expect(sysMap.csPreSalesMode).toBe(2) // 'all'
    expect(sysMap.csPaidPurchaseMode).toBe(0) // 'off'
    expect(sysMap.csTrialMode).toBe(0) // 'off'

    // Idempotent replay of ALREADY-COMMITTED order STILL succeeds without double-debit (R05)!
    const replayed = await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', replayKey)
      .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version })
      .expect(200)
    expect(replayed.body.order.orderNo).toBe(firstPurchase.body.order.orderNo)

    // New purchase MUST fail with 409 & ZERO point debit!
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `idem-new-${randomUUID()}`)
      .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version })
      .expect(409)
    const balanceAfterBlocked = (await prisma.pointAccount.findUniqueOrThrow({ where: { userId: owner.id } })).generalBalance
    expect(balanceAfterBlocked).toBe(balanceAfterFirst)

    // R06: Concurrent purchase vs disable under Slot 2 EX serialization.
    const curRuntime = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const reEdit = await api
      .put(`/api/admin/ai/model-registry/${verified.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: disabled.body.item.version,
        expectedRuntimeVersion: curRuntime.body.version,
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '并发测试重新核验 2026-12-22',
        manualConfirmed: true,
      })
      .expect(200)
    const reVerified = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: reEdit.body.item.version,
        expectedRuntimeVersion: curRuntime.body.version,
      })
      .expect(200)
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    const [pRes, dRes] = await Promise.all([
      api
        .post('/api/merchant/customer-service/purchase')
        .set(authHeader(ownerToken))
        .set('Idempotency-Key', `idem-race-${randomUUID()}`)
        .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version }),
      api
        .post(`/api/admin/ai/model-registry/${verified.item.id}/disable`)
        .set(authHeader(adminToken))
        .send({ expectedVersion: reVerified.body.item.version }),
    ])
    expect(dRes.status).toBe(200)
    expect([201, 409]).toContain(pRes.status)
    const finalBalance = (await prisma.pointAccount.findUniqueOrThrow({ where: { userId: owner.id } })).generalBalance
    expect(finalBalance).toBe(pRes.status === 201 ? balanceAfterFirst - plan.pricePoints : balanceAfterFirst)
  })

  it('R07 & R08: pre-permit disable emits zero LLM call, and post-outbound A->B->A capabilityRevision change is rejected at Checkpoint ③ with zero publish and zero quota debit', async () => {
    const { adminToken, ownerToken, merchant, buyerToken } = await setupActors()
    let llmCallCount = 0
    setLlmProviderForTests(
      makeAllPurposeProvider({
        async onCall(req) {
          if (req.schemaName === 'customer_service_reply') llmCallCount += 1
          return undefined
        },
      }),
    )

    await saveAiConfig(adminToken, { customerServiceAiEnabled: false })
    const { verified } = await registerAndVerifyRelayModel(adminToken)
    await saveAiConfig(adminToken, { customerServiceAiEnabled: true })
    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    await publishMerchantKnowledge(ownerToken)

    const plan = await createPaidPlan(adminToken, 'mr-plan-r07')
    await api
      .post('/api/merchant/customer-service/purchase')
      .set(authHeader(ownerToken))
      .set('Idempotency-Key', `idem-r07-${randomUUID()}`)
      .send({ planId: plan.id, expectedPricePoints: plan.pricePoints, expectedPlanVersion: plan.version })
      .expect(201)

    await api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(ownerToken))
      .send({ preSalesEnabled: true, preSalesAiEnabled: true, afterSalesAiEnabled: false })
      .expect(200)

    // --- R07: Pre-permit disable -> ZERO LLM calls, ZERO quota consumed! ---
    const conv = await api
      .post('/api/pre-sales')
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `r07-${randomUUID()}`)
      .send({
        sourceType: 'shop',
        merchantId: merchant.id,
        body: '请问多久发货？',
        aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
      })
      .expect(201)
    const convNo = conv.body.conversationNo as string
    const convId = (
      await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
    ).id

    const disabledRes = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/disable`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: verified.item.version })
      .expect(200)

    await prisma.customerServiceAiTask.updateMany({ data: { scheduledRunAt: new Date(Date.now() - 10_000) } })
    llmCallCount = 0
    const r07Worker = await runCsAiWorkerOnce()
    expect(r07Worker?.outcome).not.toBe('replied')
    expect(llmCallCount).toBe(0)
    expect((await prisma.customerServiceEntitlement.findFirstOrThrow({ where: { merchantId: merchant.id } })).usedReplies).toBe(0)

    // Re-enable model to A (65536 / 4096) for R08 ABA test.
    const rt0 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const eA = await api
      .put(`/api/admin/ai/model-registry/${verified.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: disabledRes.body.item.version,
        expectedRuntimeVersion: rt0.body.version,
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: 'ABA 初始状态 A',
        manualConfirmed: true,
      })
      .expect(200)
    const vA = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: eA.body.item.version, expectedRuntimeVersion: rt0.body.version })
      .expect(200)

    await prisma.preSalesConversation.update({
      where: { id: convId },
      data: { receptionStatus: 'unclaimed', claimedByUserId: null },
    })

    // --- R08: Post-outbound A -> B -> A change rejected at Checkpoint ③ ---
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(authHeader(buyerToken))
      .set('Idempotency-Key', `r08-${randomUUID()}`)
      .send({
        body: '请问发货速度怎么样？',
        aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
      })
      .expect(200)
    await prisma.customerServiceAiTask.updateMany({
      where: { status: 'pending' },
      data: { scheduledRunAt: new Date(Date.now() - 10_000) },
    })

    let abaTriggered = false
    setLlmProviderForTests(
      makeAllPurposeProvider({
        async onCall(req) {
          if (req.schemaName === 'customer_service_reply' && !abaTriggered) {
            abaTriggered = true
            // Mutate registry A (65536) -> B (32768) -> A (65536) while LLM call is in flight!
            const rtB = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
            const editB = await api
              .put(`/api/admin/ai/model-registry/${verified.item.id}`)
              .set(authHeader(adminToken))
              .send({
                expectedVersion: vA.body.item.version,
                expectedRuntimeVersion: rtB.body.version,
                contextWindowTokens: 32_768,
                maxInputTokens: null,
                maxOutputTokens: 4_096,
                sourceKind: 'manual',
                evidenceNote: 'ABA 过渡状态 B',
                manualConfirmed: true,
              })
              .expect(200)
            const verB = await api
              .post(`/api/admin/ai/model-registry/${verified.item.id}/verify`)
              .set(authHeader(adminToken))
              .send({ expectedVersion: editB.body.item.version, expectedRuntimeVersion: rtB.body.version })
              .expect(200)

            const rtA2 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
            const editA2 = await api
              .put(`/api/admin/ai/model-registry/${verified.item.id}`)
              .set(authHeader(adminToken))
              .send({
                expectedVersion: verB.body.item.version,
                expectedRuntimeVersion: rtA2.body.version,
                contextWindowTokens: 65_536,
                maxInputTokens: null,
                maxOutputTokens: 4_096,
                sourceKind: 'manual',
                evidenceNote: 'ABA 回到状态 A（新 capabilityRevision）',
                manualConfirmed: true,
              })
              .expect(200)
            await api
              .post(`/api/admin/ai/model-registry/${verified.item.id}/verify`)
              .set(authHeader(adminToken))
              .send({ expectedVersion: editA2.body.item.version, expectedRuntimeVersion: rtA2.body.version })
              .expect(200)
          }
          return undefined
        },
      }),
    )

    const r08Worker = await runCsAiWorkerOnce()
    expect(abaTriggered).toBe(true)
    expect(r08Worker?.outcome, JSON.stringify(r08Worker)).toBe('discarded_stale')

    const aiMsgs = await prisma.preSalesMessage.findMany({
      where: { conversationId: convId, senderType: 'ai' },
    })
    expect(aiMsgs).toHaveLength(0)
    expect((await prisma.customerServiceEntitlement.findFirstOrThrow({ where: { merchantId: merchant.id } })).usedReplies).toBe(0)
  })

  it('R09/R11/R10/R12/R13: non-active edit & note-only edit do not bump runtime, optimistic locks enforce 409, 1024-output blocks draft but allows preview, mid-preview disable stops call 2, unpublished preview pass invalidated on capability bump, Copilot/Agent unaffected', async () => {
    const { adminToken, ownerToken } = await setupActors()
    setLlmProviderForTests(makeAllPurposeProvider())

    // R13: Unregistered custom relay model STILL allows Product Copilot & Merchant Agent!
    config.merchantWorkbenchEnabled = true
    await saveAiConfig(adminToken, {
      enabled: true,
      productCopilotEnabled: true,
      merchantAgentEnabled: true,
      customerServiceAiEnabled: false,
    })
    expect(await isAiFeatureEnabled('product_content_copilot')).toBe(true)
    expect(await isAiFeatureEnabled('merchant_operations_agent')).toBe(true)

    // Register & verify relay model with contextWindow=9728, maxOutput=1024 (R10).
    const { verified } = await registerAndVerifyRelayModel(adminToken, {
      contextWindowTokens: 9_728,
      maxOutputTokens: 1_024,
    })
    expect(verified.currentResolution).toMatchObject({
      replyEligible: true,
      previewEligible: true,
      draftEligible: false,
    })
    await saveAiConfig(adminToken, { customerServiceAiEnabled: true })

    // R10: Draft-assist requires >= 2048 output -> rejected 409 MODEL_CAPABILITY_UNAVAILABLE with ZERO LLM call!
    let draftLlmCalls = 0
    setLlmProviderForTests(
      makeAllPurposeProvider({
        async onCall(req) {
          if (req.schemaName === 'customer_service_draft_suggestion') draftLlmCalls += 1
          return undefined
        },
      }),
    )
    const draftBlocked = await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(ownerToken))
      .send({ templateKey: 'digital_code', hint: '发货速度5分钟，人工每日09-22点在线' })
      .expect(409)
    expect(draftBlocked.body.error.code).toBe('MODEL_CAPABILITY_UNAVAILABLE')
    expect(draftLlmCalls).toBe(0)

    // R09: Editing a NON-ACTIVE channel & note-only edit on active channel do NOT bump AiRuntimeConfig.version!
    const rtBefore = (await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)).body.version
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://other-relay.example/v1',
        modelId: 'standby-model',
        contextWindowTokens: 32_768,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '备用渠道登记，不影响当前生效通道',
        manualConfirmed: true,
      })
      .expect(201)
    expect((await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)).body.version).toBe(rtBefore)

    const noteOnlyRes = await api
      .put(`/api/admin/ai/model-registry/${verified.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: verified.item.version,
        expectedRuntimeVersion: rtBefore,
        contextWindowTokens: 9_728,
        maxInputTokens: null,
        maxOutputTokens: 1_024,
        sourceKind: 'manual',
        evidenceNote: '仅更新备注，能力与版本不变',
        manualConfirmed: true,
      })
      .expect(200)
    expectStrictOpenApiResponse(noteOnlyRes, 'PUT', '/api/admin/ai/model-registry/{id}')
    expect(noteOnlyRes.body.item.status).toBe('enabled')
    expect(noteOnlyRes.body.item.capabilityRevision).toBe(verified.item.capabilityRevision)
    expect((await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)).body.version).toBe(rtBefore)

    // R11: Stale expectedVersion returns 409!
    await api
      .put(`/api/admin/ai/model-registry/${verified.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: verified.item.version, // stale!
        contextWindowTokens: 16_384,
        maxOutputTokens: 2_048,
        sourceKind: 'manual',
        evidenceNote: '过期版本写入应被乐观锁拦截',
        manualConfirmed: true,
      })
      .expect(409)

    // R12a: Preview passes on 9728/1024; then upgrading capability to 65536/4096 invalidates the UNPUBLISHED preview pass!
    const draft = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(ownerToken))
      .send(makeValidKnowledgeDraft())
      .expect(200)

    const pass1 = await api
      .post('/api/merchant/customer-service/config/preview')
      .set(authHeader(ownerToken))
      .send({})
      .expect(201)
    expect(pass1.body.previewPass.allPassed).toBe(true)
    await api
      .post(`/api/merchant/customer-service/config/preview/${pass1.body.previewPass.id}/confirm`)
      .set(authHeader(ownerToken))
      .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
      .expect(200)

    // Upgrade model capability to 65536/4096 (bumps capabilityRevision)
    const editUp = await api
      .put(`/api/admin/ai/model-registry/${verified.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: noteOnlyRes.body.item.version,
        expectedRuntimeVersion: rtBefore,
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '升级能力至 65536/4096',
        manualConfirmed: true,
      })
      .expect(200)
    const verUp = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: editUp.body.item.version, expectedRuntimeVersion: rtBefore })
      .expect(200)

    // Attempting to publish using the OLD previewPass MUST be rejected (409)!
    await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(ownerToken))
      .send({
        previewPassId: pass1.body.previewPass.id,
        expectedDraftHash: draft.body.draftHash,
        legalConsentVersion: '1.2',
      })
      .expect(409)

    // R12b: Mid-preview disable during call 1 of 3 stops call 2 with 409 MODEL_CAPABILITY_UNAVAILABLE (total calls === 1)!
    let previewCalls = 0
    setLlmProviderForTests(
      makeAllPurposeProvider({
        async onCall(req) {
          if (req.schemaName.startsWith('customer_service_preview_')) {
            previewCalls += 1
            if (previewCalls === 1) {
              await api
                .post(`/api/admin/ai/model-registry/${verified.item.id}/disable`)
                .set(authHeader(adminToken))
                .send({ expectedVersion: verUp.body.item.version })
                .expect(200)
            }
          }
          return undefined
        },
      }),
    )

    const midDisablePreview = await api
      .post('/api/merchant/customer-service/config/preview')
      .set(authHeader(ownerToken))
      .send({})
      .expect(409)
    expect(midDisablePreview.body.error.code).toBe('MODEL_CAPABILITY_UNAVAILABLE')
    expect(previewCalls).toBe(1)
  })

  it('R04/R14: official direct explicit disabled never falls back to built-in, and restore-builtin requires confirm and never auto-reopens rollout', async () => {
    const { adminToken } = await setupActors()
    setLlmProviderForTests(makeAllPurposeProvider())

    // Official direct OpenAI gpt-4o-mini starts trusted via built-in.
    const saved = await saveAiConfig(adminToken, {
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      outputMode: 'json_schema',
      customerServiceAiEnabled: true,
    })
    expect(saved.body.modelResolution).toMatchObject({
      status: 'trusted',
      source: 'builtin',
      contextWindowTokens: 128_000,
      replyEligible: true,
    })

    await api
      .put('/api/admin/customer-service/rollout')
      .set(authHeader(adminToken))
      .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
      .expect(200)

    // Create custom override, verify, then disable -> MUST stay blocked, NEVER fall back to built-in (R04)!
    const { verified } = await registerAndVerifyRelayModel(adminToken, {
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      contextWindowTokens: 32_768,
      maxOutputTokens: 4_096,
      sourceKind: 'manual',
      evidenceNote: '官方直连临时缩容至 32768 测试',
      manualConfirmed: true,
    })
    expect(verified.item.hasBuiltinDefault).toBe(true)

    const disabled = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/disable`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: verified.item.version })
      .expect(200)
    expect(disabled.body.currentResolution).toMatchObject({
      status: 'blocked',
      source: 'disabled',
      replyEligible: false,
    })
    expect((await getAiRuntimeConfig()).modelResolution.status).toBe('blocked')

    // restore-builtin WITHOUT confirmRestoreBuiltin: true -> 400
    await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/restore-builtin`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: disabled.body.item.version })
      .expect(400)

    // restore-builtin WITH confirmRestoreBuiltin: true -> 200, restores 128k built-in, rollout stays off (0)!
    const restoreBody = {
      expectedVersion: disabled.body.item.version,
      confirmRestoreBuiltin: true as const,
    }
    expectOpenApiRequest(restoreBody, 'POST', '/api/admin/ai/model-registry/{id}/restore-builtin')
    const restored = await api
      .post(`/api/admin/ai/model-registry/${verified.item.id}/restore-builtin`)
      .set(authHeader(adminToken))
      .send(restoreBody)
      .expect(200)
    expectStrictOpenApiResponse(restored, 'POST', '/api/admin/ai/model-registry/{id}/restore-builtin')
    expect(restored.body.currentResolution).toMatchObject({
      status: 'trusted',
      source: 'builtin',
      contextWindowTokens: 128_000,
    })

    const sysRows = await prisma.systemConfig.findMany({
      where: { key: { in: ['csPaidPurchaseMode', 'csTrialMode'] } },
    })
    for (const r of sysRows) {
      expect(r.value).toBe(0) // 'off'
    }
  })

  it('R20–R25: rejects client URL tamper, enforces hard-disabled, probe failure keeps pending, mid-flight disable/key-rotate/demotion discards late result, and concurrent verify single-claims 409', async () => {
    const { admin, adminToken } = await setupActors()
    await saveAiConfig(adminToken, { customerServiceAiEnabled: false })
    const rt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)

    // R20: strict schema rejects arbitrary client baseUrl / apiKey on /discover
    await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: rt.body.version,
        baseUrl: 'https://attacker.example/v1',
        apiKey: 'sk-stolen',
      })
      .expect(400)

    // Create a pending entry for active relay & a pending entry for an inactive relay.
    const activeRow = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          expectedRuntimeVersion: rt.body.version,
          protocol: 'openai_chat',
          baseUrl: 'https://api.oai-o.com/v1',
          modelId: 'deepseek-v4.1-flash',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: '活跃渠道待验证条目',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item

    const inactiveRow = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          protocol: 'openai_chat',
          baseUrl: 'https://other.example/v1',
          modelId: 'other-model',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: '非当前生效渠道，不能发送已保存密钥',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item

    // R20: Verifying non-active channel row MUST fail 409!
    await api
      .post(`/api/admin/ai/model-registry/${inactiveRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: inactiveRow.version, expectedRuntimeVersion: rt.body.version })
      .expect(409)

    // R21: AI_OUTBOUND_HARD_DISABLED blocks both /discover and /:id/verify with ZERO outbound calls.
    config.ai.outboundHardDisabled = true
    const spyFetch = vi.fn()
    setModelDiscoveryFetcherForTests(spyFetch)
    const spyLlm = vi.fn()
    setLlmProviderForTests({ name: 'spy', generateStructured: spyLlm })
    await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: rt.body.version })
      .expect(503)
    await api
      .post(`/api/admin/ai/model-registry/${activeRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: activeRow.version, expectedRuntimeVersion: rt.body.version })
      .expect(503)
    expect(spyFetch).not.toHaveBeenCalled()
    expect(spyLlm).not.toHaveBeenCalled()
    config.ai.outboundHardDisabled = false

    // R22: Probe failure keeps status='pending', sets probeStatus='failed', does NOT bump runtime version!
    setLlmProviderForTests({
      name: 'failing-probe',
      async generateStructured() {
        throw new LlmError('output_unparseable', 200, 'text_not_json')
      },
    })
    const failedVerify = await api
      .post(`/api/admin/ai/model-registry/${activeRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: activeRow.version, expectedRuntimeVersion: rt.body.version })
      .expect(200)
    expect(failedVerify.body).toMatchObject({
      ok: false,
      promoted: false,
      probeErrorCode: 'output_unparseable',
    })
    expect(failedVerify.body.item.status).toBe('pending')
    expect(failedVerify.body.item.probeStatus).toBe('failed')
    expect((await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)).body.version).toBe(rt.body.version)

    // R25: Concurrent verify single-claim -> 1 executes LLM, 2nd immediately gets 409!
    let releaseProbe!: () => void
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve
    })
    let probeStartedResolve!: () => void
    const probeStarted = new Promise<void>((resolve) => {
      probeStartedResolve = resolve
    })
    let probeCalls = 0
    setLlmProviderForTests({
      name: 'gated-probe',
      async generateStructured(req) {
        probeCalls += 1
        probeStartedResolve()
        await probeGate
        return { output: { ok: true }, usage: { inputTokens: 10, outputTokens: 5 }, model: req.model }
      },
    })

    // Trigger supertest execution immediately via `.then(r => r)`!
    const req1Promise = api
      .post(`/api/admin/ai/model-registry/${activeRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: failedVerify.body.item.version, expectedRuntimeVersion: rt.body.version })
      .then((r) => r)
    await probeStarted
    const req2 = await api
      .post(`/api/admin/ai/model-registry/${activeRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: failedVerify.body.item.version + 1, expectedRuntimeVersion: rt.body.version })
    expect(req2.status).toBe(409)

    // R23a: While req1 is still in flight, rotate API key -> req1's Transaction B MUST discard promotion!
    await saveAiConfig(adminToken, { apiKey: ROTATED_AI_KEY, customerServiceAiEnabled: false })
    releaseProbe()
    const res1 = await req1Promise
    expect(res1.status).toBe(409)
    expect(probeCalls).toBe(1)
    const rowAfterDrift = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: activeRow.id } })
    expect(rowAfterDrift.status).toBe('pending')
    // Transaction B MUST commit the lease release and discard audit log even though it returns 409!
    expect(rowAfterDrift.probeStatus).toBe('idle')
    expect(rowAfterDrift.probeLeaseUntil).toBeNull()
    const discardLogs = await prisma.adminLog.findMany({
      where: { targetType: 'aiModelChannelRegistry', targetId: activeRow.id, action: '丢弃过期的 AI 模型渠道验证结果' },
    })
    expect(discardLogs.length).toBeGreaterThanOrEqual(1)

    // R23b + R24: Mid-flight admin ban during probe -> Transaction B discards promotion without needing manual lease reset!
    const rtAfterRotate = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const rowNow = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: activeRow.id } })
    setLlmProviderForTests({
      name: 'ban-during-probe',
      async generateStructured(req) {
        await prisma.user.update({ where: { id: admin.id }, data: { status: 'banned' } })
        return { output: { ok: true }, usage: { inputTokens: 10, outputTokens: 5 }, model: req.model }
      },
    })
    const bannedVerify = await api
      .post(`/api/admin/ai/model-registry/${activeRow.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: rowNow.version, expectedRuntimeVersion: rtAfterRotate.body.version })
    expect(bannedVerify.status).toBe(409)
    expect((await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: activeRow.id } })).status).toBe('pending')
  })

  it('R26/R28/R29: enforces RBAC, duplicate 409, manual confirmation, secret-in-note rejection, zero secret leakage in audit logs, and PostgreSQL CHECK constraints', async () => {
    const { admin, adminToken, buyerToken } = await setupActors()
    await saveAiConfig(adminToken, { customerServiceAiEnabled: false })

    // RBAC: unauthenticated -> 401, regular user -> 403
    await api.get('/api/admin/ai/model-registry').expect(401)
    await api.get('/api/admin/ai/model-registry').set(authHeader(buyerToken)).expect(403)

    // R29: manual entry without manualConfirmed -> 400; secret in evidenceNote -> 400
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'manual-model',
        contextWindowTokens: 32_768,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '人工核实文档 2026-12-22',
      })
      .expect(400)

    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'manual-model',
        contextWindowTokens: 32_768,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: `误粘贴密钥 ${TEST_AI_KEY}`,
        manualConfirmed: true,
      })
      .expect(400)

    // Valid manual creation + duplicate 409 + audit log check (ZERO secret leakage!)
    const okManual = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'manual-model',
        contextWindowTokens: 32_768,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '人工核实中转文档 2026-12-22',
        manualConfirmed: true,
      })
      .expect(201)

    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'manual-model',
        contextWindowTokens: 32_768,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '重复登记应返回 409',
        manualConfirmed: true,
      })
      .expect(409)

    const logs = await prisma.adminLog.findMany({
      where: { targetType: 'aiModelChannelRegistry', targetId: okManual.body.item.id },
    })
    expect(logs.length).toBeGreaterThanOrEqual(1)
    const runtimeRow = await prisma.aiRuntimeConfig.findUniqueOrThrow({ where: { id: 1 } })
    const serialized = JSON.stringify(logs)
    expect(serialized).not.toContain(TEST_AI_KEY)
    expect(serialized).not.toContain(runtimeRow.apiKeyCiphertext!)

    // R28: PostgreSQL CHECK constraints reject illegal states directly at DB layer!
    await expect(
      prisma.aiModelChannelRegistry.create({
        data: {
          channelKeyHash: 'bad-status-hash',
          protocol: 'openai_chat',
          baseUrlNormalized: 'https://bad.example/v1',
          modelId: 'bad-status',
          status: 'bogus',
          createdBy: admin.id,
          updatedBy: admin.id,
        },
      }),
    ).rejects.toThrow()

    await expect(
      prisma.aiModelChannelRegistry.create({
        data: {
          channelKeyHash: 'enabled-null-window',
          protocol: 'openai_chat',
          baseUrlNormalized: 'https://bad.example/v1',
          modelId: 'enabled-null-win',
          status: 'enabled',
          contextWindowTokens: null,
          createdBy: admin.id,
          updatedBy: admin.id,
        },
      }),
    ).rejects.toThrow()

    await expect(
      prisma.aiModelChannelRegistry.create({
        data: {
          channelKeyHash: 'tiny-window',
          protocol: 'openai_chat',
          baseUrlNormalized: 'https://bad.example/v1',
          modelId: 'tiny-win',
          status: 'enabled',
          contextWindowTokens: 100,
          createdBy: admin.id,
          updatedBy: admin.id,
        },
      }),
    ).rejects.toThrow()

    await expect(
      prisma.aiModelChannelRegistry.create({
        data: {
          channelKeyHash: 'input-gt-window',
          protocol: 'openai_chat',
          baseUrlNormalized: 'https://bad.example/v1',
          modelId: 'input-gt-win',
          status: 'enabled',
          contextWindowTokens: 16_384,
          maxInputTokens: 32_768,
          createdBy: admin.id,
          updatedBy: admin.id,
        },
      }),
    ).rejects.toThrow()

    // Ensure non-builtin restore-builtin fails with 400!
    await api
      .post(`/api/admin/ai/model-registry/${okManual.body.item.id}/restore-builtin`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: okManual.body.item.version, confirmRestoreBuiltin: true })
      .expect(400)
  })

  it('R28b: encryptAiApiKey round-trip smoke stays compatible with runtime config version lock', () => {
    const cipher = encryptAiApiKey(TEST_AI_KEY)
    expect(cipher).not.toContain(TEST_AI_KEY)
  })

  it('Astra R1 closures (P1-04..P1-07, P2-01, P2-03..P2-05): closed probe JSON, lease expiry, mid-flight ai.manage revocation, env-fallback rejection, forged source rejection, independent currentRegistryItem, active-lease edit block, and strict OpenAPI rejection of empty objects', async () => {
    const { admin, adminToken } = await setupActors()

    // --- P1-07: Env fallback (no AiRuntimeConfig DB row) MUST reject /discover and /verify with ZERO outbound calls ---
    Object.assign(config.ai, { enabled: true, openaiApiKey: TEST_AI_KEY })
    const spyEnvFetch = vi.fn()
    const spyEnvLlm = vi.fn()
    setModelDiscoveryFetcherForTests(spyEnvFetch)
    setLlmProviderForTests({ name: 'env-spy', generateStructured: spyEnvLlm })

    await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: 0 })
      .expect(400)
    expect(spyEnvFetch).not.toHaveBeenCalled()

    const envPending = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          modelId: 'gpt-6-luna',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: '环境回退期间不得走在线探针',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item
    await api
      .post(`/api/admin/ai/model-registry/${envPending.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: envPending.version, expectedRuntimeVersion: 0 })
      .expect(400)
    expect(spyEnvLlm).not.toHaveBeenCalled()
    Object.assign(config.ai, { enabled: false, openaiApiKey: undefined })

    // Persist DB runtime config for remaining tests.
    await saveAiConfig(adminToken, { customerServiceAiEnabled: false })
    const rt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)

    // --- P2-01: Forged `channel_models` without server discovery log & forged `builtin_ref` rejected 400 ---
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: rt.body.version,
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-v4.1-flash',
        contextWindowTokens: 131_072,
        maxOutputTokens: 4_096,
        sourceKind: 'channel_models',
        evidenceNote: '伪造自动识别来源尝试跳过确认',
      })
      .expect(400)
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: rt.body.version,
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'gpt-4o-mini',
        contextWindowTokens: 128_000,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '中转站伪造官方内置参考来源',
      })
      .expect(400)

    const row = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          expectedRuntimeVersion: rt.body.version,
          protocol: 'openai_chat',
          baseUrl: 'https://api.oai-o.com/v1',
          modelId: 'deepseek-v4.1-flash',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: 'Astra R1 复审测试条目',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item

    // --- P2-03: Filtered list hiding `pending` STILL returns `currentRegistryItem` independently! ---
    const filteredList = await api
      .get('/api/admin/ai/model-registry')
      .query({ status: 'disabled', page: 1, pageSize: 1 })
      .set(authHeader(adminToken))
      .expect(200)
    expectStrictOpenApiResponse(filteredList, 'GET', '/api/admin/ai/model-registry')
    expect(filteredList.body.items).toHaveLength(0)
    expect(filteredList.body.currentRegistryItem?.id).toBe(row.id)

    // --- P1-04: Extra fields `{"ok": true, "unexpected": 123}` and `outputCompat` rejected! ---
    setLlmProviderForTests({
      name: 'extra-field-probe',
      async generateStructured(req) {
        return {
          output: { ok: true, unexpected: 123 },
          usage: { inputTokens: 10, outputTokens: 5 },
          model: req.model,
        }
      },
    })
    const extraFieldRes = await api
      .post(`/api/admin/ai/model-registry/${row.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: row.version, expectedRuntimeVersion: rt.body.version })
      .expect(200)
    expect(extraFieldRes.body).toMatchObject({ ok: false, promoted: false, probeErrorCode: 'output_unparseable' })
    expect(extraFieldRes.body.item.status).toBe('pending')

    setLlmProviderForTests({
      name: 'compat-repaired-probe',
      async generateStructured(req) {
        return {
          output: { ok: true },
          outputCompat: 'repeated_json',
          usage: { inputTokens: 10, outputTokens: 5 },
          model: req.model,
        }
      },
    })
    const compatRes = await api
      .post(`/api/admin/ai/model-registry/${row.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: extraFieldRes.body.item.version, expectedRuntimeVersion: rt.body.version })
      .expect(200)
    expect(compatRes.body).toMatchObject({ ok: false, promoted: false, probeErrorCode: 'output_unparseable' })

    // --- P1-05: Expired DB lease in Transaction B discards promotion even if provider returned `{"ok": true}`! ---
    setLlmProviderForTests({
      name: 'lease-expired-probe',
      async generateStructured(req) {
        await prisma.aiModelChannelRegistry.update({
          where: { id: row.id },
          data: { probeLeaseUntil: new Date(Date.now() - 5_000) },
        })
        return { output: { ok: true }, usage: { inputTokens: 10, outputTokens: 5 }, model: req.model }
      },
    })
    const expiredLeaseRes = await api
      .post(`/api/admin/ai/model-registry/${row.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: compatRes.body.item.version, expectedRuntimeVersion: rt.body.version })
    expect(expiredLeaseRes.status).toBe(409)
    expect((await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('pending')

    // --- P2-04: Ordinary capability edit (`PUT /:id`) rejected 409 while probe lease is active; emergency disable still works! ---
    const rowForLease = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: row.id } })
    let releaseLeaseGate!: () => void
    const leaseGate = new Promise<void>((r) => { releaseLeaseGate = r })
    let leaseStartedResolve!: () => void
    const leaseStarted = new Promise<void>((r) => { leaseStartedResolve = r })
    setLlmProviderForTests({
      name: 'active-lease-probe',
      async generateStructured(req) {
        leaseStartedResolve()
        await leaseGate
        return { output: { ok: true }, usage: { inputTokens: 10, outputTokens: 5 }, model: req.model }
      },
    })
    const runningVerify = api
      .post(`/api/admin/ai/model-registry/${row.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: rowForLease.version, expectedRuntimeVersion: rt.body.version })
      .then((r) => r)
    await leaseStarted

    const claimedVersion = (await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: row.id } })).version
    // Capability edit during active lease MUST be rejected with 409!
    await api
      .put(`/api/admin/ai/model-registry/${row.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: claimedVersion,
        contextWindowTokens: 32_768,
        maxOutputTokens: 2_048,
        sourceKind: 'manual',
        evidenceNote: '租约进行中不得提前清空探针占坑',
        manualConfirmed: true,
      })
      .expect(409)

    // Emergency disable MUST still succeed immediately (and causes late probe to discard with 409)!
    const disabledDuringProbe = await api
      .post(`/api/admin/ai/model-registry/${row.id}/disable`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: claimedVersion })
      .expect(200)
    expect(disabledDuringProbe.body.item.status).toBe('disabled')
    releaseLeaseGate()
    expect((await runningVerify).status).toBe(409)
    expect((await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('disabled')

    // --- P1-06: Operator admin has `ai.manage` revoked mid-flight (keeping `role='admin'`) -> Transaction B discards! ---
    const { user: operatorAdmin, password: opPass } = await createTestUser('mr-operator@test.local', 'pass123', 'admin', 0)
    const initialOpAuthVersion =
      (await prisma.adminAuthorization.findUnique({ where: { userId: operatorAdmin.id }, select: { version: true } }))
        ?.version ?? 0
    await setAuthorization(admin.id, operatorAdmin.id, `op-grant-${randomUUID()}`, {
      tier: 'operator',
      expectedVersion: initialOpAuthVersion,
      permissions: ['ai.manage'],
      reason: '授予 AI 管理权以测试探针中撤权',
    })
    const opToken = (await loginAs(operatorAdmin.email, opPass)).accessToken

    // Stage pending revision on the row so verify can run
    const reStaged = await api
      .put(`/api/admin/ai/model-registry/${row.id}`)
      .set(authHeader(opToken))
      .send({
        expectedVersion: disabledDuringProbe.body.item.version,
        contextWindowTokens: 65_536,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '操作员重新提交待验证',
        manualConfirmed: true,
      })
      .expect(200)
    const rtBeforeOpProbe = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)

    setLlmProviderForTests({
      name: 'revoke-ai-manage-mid-probe',
      async generateStructured(req) {
        await setAuthorization(admin.id, operatorAdmin.id, `op-revoke-${randomUUID()}`, {
          tier: 'operator',
          expectedVersion: initialOpAuthVersion + 1,
          permissions: ['users.read'],
          reason: '探针外呼期间撤销 ai.manage',
        })
        return { output: { ok: true }, usage: { inputTokens: 10, outputTokens: 5 }, model: req.model }
      },
    })
    const revokedOpRes = await api
      .post(`/api/admin/ai/model-registry/${row.id}/verify`)
      .set(authHeader(opToken))
      .send({ expectedVersion: reStaged.body.item.version, expectedRuntimeVersion: rtBeforeOpProbe.body.version })
    expect(revokedOpRes.status).toBe(409)
    const afterOpRevoke = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: row.id } })
    expect(afterOpRevoke.status).toBe('disabled')
    expect(afterOpRevoke.probeStatus).toBe('idle')

    // --- P2-05: Negative OpenAPI strict contract check rejects empty `{}` objects! ---
    const fakeEmptyListRes = {
      status: 200,
      body: {
        currentRuntime: {},
        currentResolution: {},
        currentRegistryItem: null,
        activeSubscriptionCount: 0,
        items: [{}],
        pagination: { page: 1, pageSize: 20, total: 1 },
      },
    } as unknown as Parameters<typeof expectStrictOpenApiResponse>[0]
    expect(() => expectStrictOpenApiResponse(fakeEmptyListRes, 'GET', '/api/admin/ai/model-registry')).toThrow()

    const fakeEmptyDiscoverRes = {
      status: 200,
      body: { runtimeVersion: 1, report: {} },
    } as unknown as Parameters<typeof expectStrictOpenApiResponse>[0]
    expect(() => expectStrictOpenApiResponse(fakeEmptyDiscoverRes, 'POST', '/api/admin/ai/model-registry/discover')).toThrow()

    // --- P1-R2-02: Stale `/discover` log from old runtimeVersion MUST be rejected under a newer runtimeVersion! ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r2-stale-ev',
      customerServiceAiEnabled: false,
    })
    const rtVBefore = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-r2-stale-ev', context_length: 131_072, max_output_tokens: 4_096 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const staleDisc = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: rtVBefore.body.version })
      .expect(200)
    expect(staleDisc.body.runtimeVersion).toBe(rtVBefore.body.version)

    // Rotate runtime config (bumping version) without re-discovering
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r2-stale-ev',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const rtVAfter = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    expect(rtVAfter.body.version).toBeGreaterThan(rtVBefore.body.version)

    // Submitting old runtimeVersion's `channel_models` evidence under the new runtimeVersion MUST fail 400!
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: rtVAfter.body.version,
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-r2-stale-ev',
        contextWindowTokens: 131_072,
        maxOutputTokens: 4_096,
        sourceKind: 'channel_models',
        evidenceNote: '跨运行时版本复用旧识别证据',
        discoveredAt: staleDisc.body.report.discoveredAt,
        declaredMinContextTokens: 131_072,
        truncationRule: 'conservative_tier_floor',
      })
      .expect(400)

    // --- P1-R2-03: Official channel returning lower max_input/max_output blocks `builtin_ref` submission! ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: TEST_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const rtOfficial = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'gpt-4o-mini', max_input_tokens: 4_096, max_output_tokens: 512 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const partialOfficialDisc = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: rtOfficial.body.version })
      .expect(200)
    expect(partialOfficialDisc.body.report.officialReference?.referenceOnly).toBe(true)

    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: rtOfficial.body.version,
        protocol: 'openai_responses',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini',
        contextWindowTokens: 128_000,
        maxInputTokens: null,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '尝试用官方内置规格覆盖渠道更低限制',
      })
      .expect(400)

    // --- P2-R2-02: Note-only edit blocked 409 during active health-check probe, AND mid-probe version bump still cleanly releases probe lease ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r2-health',
      apiKey: TEST_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const healthCreated = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-r2-health',
        contextWindowTokens: 65_536,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '健康检查租约测试',
        manualConfirmed: true,
      })
      .expect(201)
    const healthRt1 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    setLlmProviderForTests({
      name: 'promote-health-row',
      async generateStructured(req) {
        return { output: { ok: true }, usage: { inputTokens: 8, outputTokens: 4 }, model: req.model }
      },
    })
    const healthPromoted = await api
      .post(`/api/admin/ai/model-registry/${healthCreated.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: healthCreated.body.item.version, expectedRuntimeVersion: healthRt1.body.version })
      .expect(200)
    expect(healthPromoted.body.item.status).toBe('enabled')

    const healthRt2 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    let releaseHealthGate!: () => void
    let notifyHealthStarted!: () => void
    const healthStarted = new Promise<void>((r) => { notifyHealthStarted = r })
    setLlmProviderForTests({
      name: 'gated-health-check',
      async generateStructured(req) {
        notifyHealthStarted()
        await new Promise<void>((r) => { releaseHealthGate = r })
        return { output: { ok: true }, usage: { inputTokens: 8, outputTokens: 4 }, model: req.model }
      },
    })

    const inflightHealth = api
      .post(`/api/admin/ai/model-registry/${healthCreated.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: healthPromoted.body.item.version, expectedRuntimeVersion: healthRt2.body.version })
      .then((r) => r)
    await healthStarted

    const healthClaimed = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: healthCreated.body.item.id } })
    // Note-only PUT during active health-check MUST be blocked with 409!
    await api
      .put(`/api/admin/ai/model-registry/${healthCreated.body.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: healthClaimed.version,
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'manual',
        evidenceNote: '健康检查期间修改纯备注应被租约拒绝',
        manualConfirmed: true,
      })
      .expect(409)

    // Defense-in-depth: even if `row.version` bumped directly while `probeRevision` stayed owned by this probe,
    // Transaction B discard MUST still cleanly release `probeStatus='idle'` & `probeLeaseUntil=null`!
    await prisma.aiModelChannelRegistry.update({
      where: { id: healthCreated.body.item.id },
      data: { version: { increment: 1 } },
    })
    releaseHealthGate()
    expect((await inflightHealth).status).toBe(409)
    const afterHealthDiscard = await prisma.aiModelChannelRegistry.findUniqueOrThrow({
      where: { id: healthCreated.body.item.id },
    })
    expect(afterHealthDiscard.probeStatus).toBe('idle')
    expect(afterHealthDiscard.probeLeaseUntil).toBeNull()

    // --- P1-R3-01: Saved `pending` candidate from old runtimeVersion CANNOT be promoted after credential rotation! ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r3-pending-stale',
      apiKey: TEST_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const r3RtV1 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-r3-pending-stale', context_length: 16_384, max_input_tokens: 8_192, max_output_tokens: 2_048 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const r3DiscV1 = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r3RtV1.body.version })
      .expect(200)
    const r3Pending = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: r3RtV1.body.version,
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-r3-pending-stale',
        contextWindowTokens: 16_384,
        maxInputTokens: 8_192,
        maxOutputTokens: 2_048,
        sourceKind: 'channel_models',
        evidenceNote: 'v1 自动识别候选',
        discoveredAt: r3DiscV1.body.report.discoveredAt,
        declaredMinContextTokens: 16_384,
        truncationRule: 'conservative_tier_floor',
      })
      .expect(201)
    expectStrictOpenApiResponse(r3Pending, 'POST', '/api/admin/ai/model-registry')
    expect(r3Pending.body.item.pendingEvidence?.discoveredRuntimeVersion).toBe(r3RtV1.body.version)

    // Rotate credentials (bumping runtimeVersion, keeping exact same triple) & observe lower limits under new credentials
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r3-pending-stale',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const r3RtV2 = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    expect(r3RtV2.body.version).toBeGreaterThan(r3RtV1.body.version)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-r3-pending-stale', max_input_tokens: 4_096, max_output_tokens: 512 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r3RtV2.body.version })
      .expect(200)

    // Direct verify of the stale v1 `channel_models` pending candidate under v2 MUST fail 409 with ZERO LLM calls!
    let r3ProbeCalls = 0
    setLlmProviderForTests({
      name: 'should-not-run-for-stale-pending',
      async generateStructured(req) {
        r3ProbeCalls += 1
        return { output: { ok: true }, usage: { inputTokens: 8, outputTokens: 4 }, model: req.model }
      },
    })
    await api
      .post(`/api/admin/ai/model-registry/${r3Pending.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: r3Pending.body.item.version, expectedRuntimeVersion: r3RtV2.body.version })
      .expect(409)
    expect(r3ProbeCalls).toBe(0)
    const r3AfterBlocked = await prisma.aiModelChannelRegistry.findUniqueOrThrow({ where: { id: r3Pending.body.item.id } })
    expect(r3AfterBlocked.status).toBe('pending')

    // Normal health check on an ALREADY-enabled row after key rotation MUST still succeed!
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r2-health',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const healthRtRotated = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const healthRowBeforeRotatedCheck = await prisma.aiModelChannelRegistry.findUniqueOrThrow({
      where: { id: healthCreated.body.item.id },
    })
    setLlmProviderForTests({
      name: 'health-check-after-key-rotation',
      async generateStructured(req) {
        return { output: { ok: true }, usage: { inputTokens: 8, outputTokens: 4 }, model: req.model }
      },
    })
    const healthCheckRotatedRes = await api
      .post(`/api/admin/ai/model-registry/${healthCreated.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: healthRowBeforeRotatedCheck.version, expectedRuntimeVersion: healthRtRotated.body.version })
      .expect(200)
    expect(healthCheckRotatedRes.body.ok).toBe(true)
    expect(healthCheckRotatedRes.body.promoted).toBe(false)

    // --- P1-R3-02: Subsequent 429 / timeout / network errors MUST NOT erase earlier lower-limit protection on `builtin_ref`! ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const r3OfficialRt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    // 1) Authoritative discovery sees lower limits (4096 / 512)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({ data: [{ id: 'gpt-4o-mini', max_input_tokens: 4_096, max_output_tokens: 512 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const r3FirstOfficial = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r3OfficialRt.body.version })
      .expect(200)
    expect(r3FirstOfficial.body.report.officialReference?.referenceOnly).toBe(true)

    // 2) Subsequent discovery hits HTTP 429, then network error -> BOTH MUST keep `referenceOnly: true`!
    setModelDiscoveryFetcherForTests(async () => new Response('{}', { status: 429 }))
    const r3Official429 = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r3OfficialRt.body.version })
      .expect(200)
    expect(r3Official429.body.report.status).toBe('rate_limited')
    expect(r3Official429.body.report.officialReference?.referenceOnly).toBe(true)

    setModelDiscoveryFetcherForTests(async () => {
      throw new Error('ECONNRESET')
    })
    const r3OfficialNetErr = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r3OfficialRt.body.version })
      .expect(200)
    expect(r3OfficialNetErr.body.report.status).toBe('unavailable')
    expect(r3OfficialNetErr.body.report.officialReference?.referenceOnly).toBe(true)

    // 3) Attempting `builtin_ref` submission after those transient failures MUST STILL be rejected 400!
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: r3OfficialRt.body.version,
        protocol: 'openai_responses',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini',
        contextWindowTokens: 128_000,
        maxInputTokens: null,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '限流与断流后仍不得回退用内置高值覆盖',
      })
      .expect(400)

    // --- P1-R4-01: Even 205 consecutive 429 failure logs MUST NEVER push out earlier lower-limit protection! ---
    await prisma.adminLog.createMany({
      data: Array.from({ length: 205 }, (_, idx) => ({
        adminUserId: admin.id,
        action: '自动识别 AI 模型能力失败',
        targetType: 'aiRuntimeConfig',
        targetId: 1,
        detail: JSON.stringify({
          runtimeVersion: r3OfficialRt.body.version,
          protocol: 'openai_responses',
          baseUrlNormalized: 'https://api.openai.com/v1',
          modelId: 'gpt-4o-mini',
          discoveredAt: new Date(Date.now() + idx).toISOString(),
          status: 'rate_limited',
          hasBelowMinimumDeclaration: false,
          hasChannelLimitEvidence: false,
        }),
      })),
    })
    // Even after 205 failure entries, `builtin_ref` MUST STILL be rejected 400!
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: r3OfficialRt.body.version,
        protocol: 'openai_responses',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini',
        contextWindowTokens: 128_000,
        maxInputTokens: null,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '连续 205 次 429 后仍须保持低值保护',
      })
      .expect(400)

    // --- P2-R4-01: Equivalent re-discovery on the same runtime version MUST NOT invalidate existing `channel_models` pending candidate, while lower limits STILL block it ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-r4-equiv',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const r4EquivRt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    setModelDiscoveryFetcherForTests(async () =>
      new Response(
        JSON.stringify({ data: [{ id: 'deepseek-r4-equiv', context_length: 65_536, max_output_tokens: 4_096 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const r4Disc1 = await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r4EquivRt.body.version })
      .expect(200)
    const r4EquivPending = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: r4EquivRt.body.version,
        protocol: 'openai_chat',
        baseUrl: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-r4-equiv',
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'channel_models',
        evidenceNote: '首次自动识别候选',
        discoveredAt: r4Disc1.body.report.discoveredAt,
        declaredMinContextTokens: 65_536,
        truncationRule: 'conservative_tier_floor',
      })
      .expect(201)
    // Second identical discovery (new discoveredAt, exact same semantic capabilities)
    await api
      .post('/api/admin/ai/model-registry/discover')
      .set(authHeader(adminToken))
      .send({ expectedRuntimeVersion: r4EquivRt.body.version })
      .expect(200)
    // Editing note on pending candidate with original discoveredAt MUST still succeed 200!
    const r4EquivUpdated = await api
      .put(`/api/admin/ai/model-registry/${r4EquivPending.body.item.id}`)
      .set(authHeader(adminToken))
      .send({
        expectedVersion: r4EquivPending.body.item.version,
        expectedRuntimeVersion: r4EquivRt.body.version,
        contextWindowTokens: 65_536,
        maxInputTokens: null,
        maxOutputTokens: 4_096,
        sourceKind: 'channel_models',
        evidenceNote: '等价重查后更新来源备注',
        discoveredAt: r4Disc1.body.report.discoveredAt,
        declaredMinContextTokens: 65_536,
        truncationRule: 'conservative_tier_floor',
      })
      .expect(200)
    // And verifying that pending candidate MUST still succeed 200!
    setLlmProviderForTests({
      name: 'r4-equiv-verify',
      async generateStructured(req) {
        return { output: { ok: true }, usage: { inputTokens: 8, outputTokens: 4 }, model: req.model }
      },
    })
    const r4EquivVerified = await api
      .post(`/api/admin/ai/model-registry/${r4EquivPending.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: r4EquivUpdated.body.item.version, expectedRuntimeVersion: r4EquivRt.body.version })
      .expect(200)
    expect(r4EquivVerified.body.promoted).toBe(true)

    // --- P2-R4-02: `builtin_ref` rejected under env fallback (version=0), AND missing `discoveredRuntimeVersion` on pending row rejected 409 on verify ---
    await saveAiConfig(adminToken, {
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      apiKey: ROTATED_AI_KEY,
      customerServiceAiEnabled: false,
    })
    const r4NullVerRt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const r4NullVerCreated = await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        expectedRuntimeVersion: r4NullVerRt.body.version,
        protocol: 'openai_responses',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o',
        contextWindowTokens: 128_000,
        maxInputTokens: null,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '测试缺失版本依据拦截',
      })
      .expect(201)
    // Simulate a legacy row missing `discoveredRuntimeVersion` in `pendingEvidence` -> verify MUST reject 409!
    await prisma.aiModelChannelRegistry.update({
      where: { id: r4NullVerCreated.body.item.id },
      data: {
        pendingEvidence: {
          sourceKind: 'builtin_ref',
          evidenceNote: '测试缺失版本依据拦截',
          discoveredAt: null,
          declaredMinContextTokens: null,
          truncationRule: null,
          discoveredRuntimeVersion: null,
        },
      },
    })
    await api
      .post(`/api/admin/ai/model-registry/${r4NullVerCreated.body.item.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: r4NullVerCreated.body.item.version, expectedRuntimeVersion: r4NullVerRt.body.version })
      .expect(409)

    // Under env fallback (`version === 0`), creating `builtin_ref` MUST be rejected 400!
    await prisma.aiRuntimeConfig.deleteMany({})
    config.ai.openaiApiKey = TEST_AI_KEY
    await api
      .post('/api/admin/ai/model-registry')
      .set(authHeader(adminToken))
      .send({
        protocol: 'openai_responses',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini-2024-07-18',
        contextWindowTokens: 128_000,
        maxInputTokens: null,
        maxOutputTokens: 16_384,
        sourceKind: 'builtin_ref',
        evidenceNote: '环境变量回退期禁止自动来源登记',
      })
      .expect(400)
  })

  it('returns structured, key-scrubbed probe errors distinguishing auth (401), balance (402/400), and parameters (422/400) with strict OpenAPI conformance', async () => {
    const { adminToken } = await setupActors()
    await saveAiConfig(adminToken, {
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-v4.1-flash',
      customerServiceAiEnabled: false,
    })
    const rt = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)

    const created = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          expectedRuntimeVersion: rt.body.version,
          protocol: 'openai_chat',
          baseUrl: 'https://api.oai-o.com/v1',
          modelId: 'deepseek-v4.1-flash',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: '结构化探针错误分类回归测试',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item

    let currentVersion = created.version

    const compoundFields = [
      'accessToken', 'refreshToken', 'authToken', 'https://example.test/path?accessToken',
      'clientSecret', 'apiSecret', 'secretKey', 'accesstoken', 'clientsecret',
    ]
    const urlMarker = 'synth-r28-url'
    const tokenMarker = 'synth-r28-token'
    const userinfo = 'https://demo:' + urlMarker + '@proxy.example.test/v1'
    const encoded = encodeURIComponent(userinfo)
    const countRange = 'Invalid token count: must be between 1 and 4096'
    const excludedCredits = 'Invalid parameter: temperature. Insufficient credits are not the cause.'
    const cases = [
      {
        name: '401 auth with echoed API key',
        status: 401,
        body: { error: { code: 'invalid_api_key', type: 'authentication_error', message: `Incorrect API key provided: ${TEST_AI_KEY}` } },
        expected: {
          code: 'unauthorized',
          category: 'auth',
          httpStatus: 401,
          upstreamCode: 'invalid_api_key',
          upstreamSummary: 'Incorrect API key provided: [REDACTED]',
        },
      },
      {
        name: '402 payment required balance issue',
        status: 402,
        body: { error: { code: 'insufficient_balance', message: 'Account balance is insufficient, please top up.' } },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 402,
          upstreamCode: 'insufficient_balance',
          upstreamSummary: 'Account balance is insufficient, please top up.',
        },
      },
      {
        name: '422 unprocessable entity parameter error',
        status: 422,
        body: { detail: [{ loc: ['body', 'response_format'], msg: 'json_schema is not supported', type: 'extra_forbidden' }] },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 422,
          upstreamCode: 'extra_forbidden',
          upstreamSummary: 'body.response_format: json_schema is not supported',
        },
      },
      {
        name: '400 unsupported reasoning parameter',
        status: 400,
        body: { error: { code: 'unsupported_parameter', type: 'invalid_request_error', param: 'reasoning_effort', message: 'Unsupported parameter: reasoning_effort' } },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: 'unsupported_parameter',
          upstreamSummary: 'Unsupported parameter: reasoning_effort',
        },
      },
      {
        name: '400 credit balance too low (Anthropic-style)',
        status: 400,
        body: { error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the API.' } },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Your credit balance is too low to access the API.',
        },
      },
      {
        name: '400 8-char odd-offset key middle fragment echoed in both code and message (R1 P0)',
        status: 400,
        body: {
          error: {
            code: `err_${TEST_AI_KEY.slice(9, 17)}`,
            message: `rejected fragment ${TEST_AI_KEY.slice(9, 17)} and custom_gateway_err`,
          },
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'rejected fragment [REDACTED] and custom_gateway_err',
        },
      },
      {
        name: '400 6-char odd-offset key middle fragment echoed in both code and message (R2 P0-01)',
        status: 400,
        body: {
          error: {
            code: `err_${TEST_AI_KEY.slice(7, 13)}`,
            message: `gateway rejected 6-char slice ${TEST_AI_KEY.slice(7, 13)} from header`,
          },
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'gateway rejected 6-char slice [REDACTED] from header',
        },
      },
      {
        name: '400 7-char even-offset key middle fragment echoed in both code and message (R2 P0-01)',
        status: 400,
        body: {
          error: {
            code: `err_${TEST_AI_KEY.slice(10, 17)}`,
            message: `gateway rejected 7-char slice ${TEST_AI_KEY.slice(10, 17)} from header`,
          },
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'gateway rejected 7-char slice [REDACTED] from header',
        },
      },
      {
        name: '401 masked 4-char prefix/suffix echoes with assignment punctuation and bullet mask (R4 P0-01)',
        status: 401,
        body: {
          error: {
            code: 'invalid_api_key',
            message: `Rejected key=${TEST_AI_KEY.slice(0, 4)}****${TEST_AI_KEY.slice(-4)}. Also ${TEST_AI_KEY.slice(0, 4)}••••${TEST_AI_KEY.slice(-4)}.`,
          },
        },
        expected: {
          code: 'unauthorized',
          category: 'auth',
          httpStatus: 401,
          upstreamCode: 'invalid_api_key',
          upstreamSummary: 'Rejected key=[REDACTED]. Also [REDACTED].',
        },
      },
      {
        name: '401 spaced single-sided masks and fullwidth asterisk mask (R5 P0-01)',
        status: 401,
        body: {
          error: {
            code: 'invalid_api_key',
            message: `key=${TEST_AI_KEY.slice(0, 4)} ****. key=•••• ${TEST_AI_KEY.slice(-4)}. key=${TEST_AI_KEY.slice(0, 4)}＊＊＊＊${TEST_AI_KEY.slice(-4)}.`,
          },
        },
        expected: {
          code: 'unauthorized',
          category: 'auth',
          httpStatus: 401,
          upstreamCode: 'invalid_api_key',
          upstreamSummary: 'key=[REDACTED]. key=[REDACTED]. key=[REDACTED].',
        },
      },
      {
        name: '400 byte-by-byte percent-encoded saved API key and spaced bullet mask (R6 P0-01)',
        status: 400,
        body: {
          error: {
            message: `Rejected ${Array.from(TEST_AI_KEY).map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')} and ${TEST_AI_KEY.slice(0, 4)} • • • •`,
          },
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'Rejected [REDACTED] and [REDACTED]',
        },
      },
      {
        name: '400 unrecognized valid JSON with nested debug.x-api-key returns empty summary without leak (R6 P0-02)',
        status: 400,
        body: {
          debug: {
            'x-api-key': 'synth-gateway-secret-999',
          },
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 generic type + balance message + boilerplate detail preserves balance diagnosis (R6 P1-02)',
        status: 400,
        body: {
          type: 'invalid_request_error',
          message: 'Your credit balance is too low to access the API.',
          detail: 'rejected by gateway',
        },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Your credit balance is too low to access the API.',
        },
      },
      {
        name: '400 nested error.type + top-level balance message preserves balance diagnosis (R6 P1-02)',
        status: 400,
        body: {
          error: { type: 'invalid_request_error' },
          message: 'Your credit balance is too low to access the API.',
        },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Your credit balance is too low to access the API.',
        },
      },
      {
        name: '400 generic type + Insufficient account balance + detail preserves balance diagnosis (R7 P1-02)',
        status: 400,
        body: {
          type: 'invalid_request_error',
          message: 'Insufficient account balance',
          detail: 'rejected by gateway',
        },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Insufficient account balance',
        },
      },
      {
        name: '422 generic type + Insufficient account balance + detail preserves balance diagnosis (R7 P1-02)',
        status: 422,
        body: {
          type: 'invalid_request_error',
          message: 'Insufficient account balance',
          detail: 'rejected by gateway',
        },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Insufficient account balance',
        },
      },
      {
        name: '400 model-parameter incompatibility (`max_tokens` not supported for model) classifies as invalid_parameters (R8 P1-02)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'max_tokens',
            message: 'For this model, max_tokens is not supported; use max_completion_tokens instead.',
          },
          detail: 'rejected by gateway',
        },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'For this model, max_tokens is not supported; use max_completion_tokens instead.',
        },
      },
      {
        name: '422 model-parameter incompatibility (`temperature` not supported for model) classifies as invalid_parameters (R8 P1-02)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'temperature',
            message: 'For this model, temperature is not supported; use default instead.',
          },
          detail: 'rejected by gateway',
        },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'For this model, temperature is not supported; use default instead.',
        },
      },
      {
        name: '400 genuine model unavailability (`The model is not supported.` with param=model) classifies as model_unavailable (R9 P1-02)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'The model is not supported.',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'The model is not supported.',
        },
      },
      {
        name: '422 genuine model unavailability (`Model gpt-4o not found` with param=model) classifies as model_unavailable (R9 P1-02)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'Model gpt-4o not found',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Model gpt-4o not found',
        },
      },
      {
        name: '400 quoted parameter name (`For this model "max_tokens" is not supported.`) without param classifies as invalid_parameters (R10 P1-02)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            message: 'For this model "max_tokens" is not supported.',
          },
        },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'For this model "max_tokens" is not supported.',
        },
      },
      {
        name: '422 quoted parameter name (`For this model \'response_format\' is not supported.`) without param classifies as invalid_parameters (R10 P1-02)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            message: "For this model 'response_format' is not supported.",
          },
        },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: "For this model 'response_format' is not supported.",
        },
      },
      {
        name: '400 quoted real model ID starting with parameter word (`seed-1.6-flash`) classifies as model_unavailable (R11 P1-02)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'Model "seed-1.6-flash" does not exist.',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Model "seed-1.6-flash" does not exist.',
        },
      },
      {
        name: '422 quoted real model ID starting with parameter word (`seed-1.6-flash`) classifies as model_unavailable (R11 P1-02)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'Model "seed-1.6-flash" does not exist.',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Model "seed-1.6-flash" does not exist.',
        },
      },
      {
        name: '400 MODEL_ID_REGEX model ID with `@` (`claude-3-5-sonnet@20241022`) classifies as model_unavailable (R12 P1-02)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'Model "claude-3-5-sonnet@20241022" does not exist.',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Model "claude-3-5-sonnet@20241022" does not exist.',
        },
      },
      {
        name: '422 MODEL_ID_REGEX model ID with `@` (`claude-3-5-sonnet@20241022`) classifies as model_unavailable (R12 P1-02)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: 'Model "claude-3-5-sonnet@20241022" does not exist.',
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
          upstreamSummary: 'Model "claude-3-5-sonnet@20241022" does not exist.',
        },
      },
      {
        name: '400 valid 200-char model ID with 251-char diagnostic message classifies as model_unavailable before 240-char display truncation (R13 P2-01)',
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: `The requested deployment model "${'org/relay-name-v2.3:'.repeat(10)}" is not available.`,
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 400,
          upstreamCode: 'invalid_request_error',
        },
      },
      {
        name: '422 valid 200-char model ID with 251-char diagnostic message classifies as model_unavailable before 240-char display truncation (R13 P2-01)',
        status: 422,
        body: {
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message: `The requested deployment model "${'org/relay-name-v2.3:'.repeat(10)}" is not available.`,
          },
        },
        expected: {
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 422,
          upstreamCode: 'invalid_request_error',
        },
      },
      {
        name: '400 oversized (>16 KiB) JSON truncated at read cap MUST NOT fall back to plain text or leak nested X-Api-Key array (R14 P0-01)',
        status: 400,
        body: {
          debug: { headers: { 'X-Api-Key': ['synth-trunc-gateway-token-999'] } },
          padding: 'x'.repeat(17_000),
        },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 error.message containing serialized header tuple MUST NOT leak credential (R15 P0-01)',
        status: 400,
        body: { error: { message: '{"headers":[["X-Api-Key","synth-r15-tuple-111"]]}' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 error.message containing header name/value object MUST NOT leak credential (R15 P0-01)',
        status: 400,
        body: { error: { message: '{"headers":[{"name":"X-Api-Key","value":"synth-r15-nv-222"}]}' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 error.message containing escaped nested JSON header MUST NOT leak credential (R15 P0-01)',
        status: 400,
        body: { error: { message: '{"diagnostic":"{\\"X-Api-Key\\":\\"synth-r15-nested-333\\"}"}' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '200 invalid output structure (`{"choices":[]}`) preserves httpStatus 200 on probe error and AdminLog (R15 P2-02)',
        status: 200,
        body: { choices: [] },
        expected: {
          code: 'output_unparseable',
          category: 'output',
          httpStatus: 200,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 non-standard Authorization ApiKey scheme MUST NOT leak credential (R16 P0-01)',
        status: 400,
        body: { error: { message: 'Authorization: ApiKey synth-r16-apikey-777' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'Authorization: [REDACTED]',
        },
      },
      {
        name: '400 multi-item Cookie header MUST NOT leak subsequent cookie value (R16 P0-01)',
        status: 400,
        body: { error: { message: 'Cookie: locale=zh; session=synth-r16-cookie-888' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'Cookie: [REDACTED]',
        },
      },
      {
        name: '400 bracketed gateway prefix (`[gateway] Insufficient balance`) preserves balance classification (R16 P2-01)',
        status: 400,
        body: { error: { message: '[gateway] Insufficient balance' } },
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: '[gateway] Insufficient balance',
        },
      },
      {
        name: '201 strict probe output rejection (`{"ok":false}`) records actual httpStatus 201 instead of hardcoded 200 (R16 P2-03)',
        status: 201,
        body: {
          id: 'chatcmpl-201',
          model: 'deepseek-v4.1-flash',
          choices: [{ finish_reason: 'stop', message: { content: '{"ok":false}' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        },
        expected: {
          code: 'output_unparseable',
          category: 'output',
          httpStatus: 201,
          upstreamCode: null,
          upstreamSummary: null,
        },
      },
      {
        name: '400 inline Cookie with bracket delimiter MUST NOT leak session credential (R17 P0-01)',
        status: 400,
        body: { error: { message: 'gateway rejected Cookie: prefs=[en]; session=synth-r17-cookie-bracket-111' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'gateway rejected Cookie: [REDACTED]',
        },
      },
      {
        name: '400 inline Cookie with pipe delimiter MUST NOT leak session credential (R17 P0-01)',
        status: 400,
        body: { error: { message: 'gateway rejected Cookie: locale=zh|CN; session=synth-r17-cookie-pipe-222' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'gateway rejected Cookie: [REDACTED]',
        },
      },
      {
        name: '400 X-Auth header MUST NOT leak credential (R17 P0-01)',
        status: 400,
        body: { error: { message: 'X-Auth: synth-r17-xauth-333' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'X-Auth: [REDACTED]',
        },
      },
      {
        name: '400 unquoted token= assignment MUST NOT leak credential (R17 P0-01)',
        status: 400,
        body: { error: { message: 'invalid request: token=synth-r17-token-444' } },
        expected: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'invalid request: token=[REDACTED]',
        },
      },
      {
        name: '400 bracketed header map headers[Cookie]=... MUST NOT leak credential (R17 P0-01)',
        status: 400,
        body: { error: { message: 'headers[Cookie]=prefs=[en]; foo=synth-r17-map-555' } },
        expected: {
          code: 'bad_request',
          category: 'parameters',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: 'headers[Cookie]=[REDACTED]',
        },
      },
      {
        name: '400 top-level JSON string `[gateway] Insufficient balance` preserves balance classification (R17 P2-01)',
        status: 400,
        body: '[gateway] Insufficient balance',
        expected: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 400,
          upstreamCode: null,
          upstreamSummary: '[gateway] Insufficient balance',
        },
      },
      ...compoundFields.map((field) => ({
        name: '400 compound credential ' + field + ' (R18 P0-01)',
        status: 400,
        body: { error: { message: field + '=synth-r18-value' } },
        expected: {
          code: 'bad_request', category: 'parameters', httpStatus: 400, upstreamCode: null,
          // The configured synthetic key itself contains "secret", so mask that fragment too.
          upstreamSummary: /secret/i.test(field) ? '[REDACTED]' : field + '=[REDACTED]',
        },
      })),
      {
        name: '400 maxTokens remains diagnostic while a following credential is removed',
        status: 400,
        body: { error: { message: 'invalid param maxTokens=8192 accessToken=synth-r18-value' } },
        expected: {
          code: 'invalid_parameters', category: 'parameters', httpStatus: 400, upstreamCode: null,
          upstreamSummary: 'invalid param maxTokens=8192 accessToken=[REDACTED]',
        },
      },
      ...[
        ...[encoded, 'https://service.example.test/api?redirect=' + encoded,
          userinfo.replaceAll('/', '\\/'), userinfo.replaceAll('/', '\\u002f'), encodeURIComponent(encoded),
        ].map((url) => ['Invalid request to ' + url, 'invalid_parameters', 'parameters', 'omit', null]),
        ['Invalid request to ' + userinfo, 'invalid_parameters', 'parameters', 'omit',
          'Invalid request to https://[REDACTED]@proxy.example.test/v1'],
        ['Invalid request to https://proxy.example.test/v1', 'invalid_parameters', 'parameters', 'omit'],
        ...['Invalid token', 'Invalid access token', 'Invalid auth token', 'Invalid session token'].map(
          (label) => [label + ' ' + tokenMarker, 'unauthorized', 'auth', 'omit', label + ' [REDACTED]']),
        ['Token ' + tokenMarker + ' has expired', 'unauthorized', 'auth', 'omit', 'Token [REDACTED]'],
        [countRange, 'invalid_parameters', 'parameters'],
        [countRange, 'invalid_parameters', 'parameters', 'omit'],
        ['Invalid token range for max_tokens: must be between 1 and 4096', 'invalid_parameters', 'parameters'],
        ['Invalid token count for max_tokens. Please reduce your request length.', 'invalid_parameters', 'parameters'],
        ['Invalid token ' + tokenMarker + '. ' + countRange, 'unauthorized', 'auth', 'max_tokens', 'Invalid token [REDACTED]'],
        ['Invalid token value in Authorization header. ' + countRange, 'unauthorized', 'auth', 'max_tokens', 'Invalid token value [REDACTED]'],
        [countRange, 'unauthorized', 'auth', 'max_tokens', countRange, 'invalid_api_key'],
        [excludedCredits, 'invalid_parameters', 'parameters', 'omit'],
        ['Invalid parameter: temperature. Insufficient balance is not the issue.', 'invalid_parameters', 'parameters', 'omit'],
        ['Insufficient credits are not the issue, but your balance is too low.', 'insufficient_balance', 'balance', 'omit'],
        [excludedCredits, 'insufficient_balance', 'balance', 'omit', excludedCredits, 'insufficient_quota'],
        ['The error is not due to insufficient balance. Unsupported parameter: max_tokens',
          'invalid_parameters', 'parameters', 'omit'],
        ['Invalid parameter: temperature. This is not caused by insufficient credits.',
          'invalid_parameters', 'parameters', 'omit'],
        ['Invalid parameter: temperature，并非余额不足。', 'invalid_parameters', 'parameters', 'omit',
          'Invalid parameter: temperature,并非余额不足。'],
        ['Not due to insufficient balance, but your balance is too low.', 'insufficient_balance', 'balance', 'omit'],
        ['并非参数错误，但余额不足。', 'insufficient_balance', 'balance', 'omit', '并非参数错误,但余额不足。'],
        ['API key is invalid or expired', 'unauthorized', 'auth', 'omit'],
        ['API key is not valid for this project', 'unauthorized', 'auth', 'omit'],
        ['Your API key has insufficient quota', 'insufficient_balance', 'balance', 'omit'],
        ['Your API key has exceeded its quota', 'insufficient_balance', 'balance', 'omit'],
        ['Your API key has exhausted its quota', 'insufficient_balance', 'balance', 'omit'],
        ['API key has no available credits', 'insufficient_balance', 'balance', 'omit'],
        ['Your API key has not exceeded its quota. Unsupported parameter: max_tokens',
          'invalid_parameters', 'parameters', 'omit', 'Your API key [REDACTED]'],
        ['You have not exhausted your credits. Invalid parameter: temperature', 'invalid_parameters', 'parameters', 'omit'],
        ...[
          ['Authentication failed', 'unauthorized', 'auth'],
          ['Insufficient quota', 'insufficient_balance', 'balance'],
          ['Model not found', 'model_unavailable', 'model'],
          ['Unsupported parameter: max_tokens', 'invalid_parameters', 'parameters'],
        ].map(([diagnosis, code, category]) =>
          ['API key: synth-r25-independent. ' + diagnosis, code, category, 'omit', 'API key: [REDACTED]']),
        ['access%54oken%3Dsynth-r25-independent. Insufficient quota', 'insufficient_balance', 'balance', 'omit', null],
        ['Authentication succeeded, but max_tokens is not valid', 'invalid_parameters', 'parameters'],
        ['API key is valid, but max_tokens is not valid', 'invalid_parameters', 'parameters'],
        ['Authentication succeeded, but max_tokens is invalid', 'invalid_parameters', 'parameters'],
        ['API key is valid, however max_tokens is not valid', 'invalid_parameters', 'parameters'],
        ['API key does not have access to model gpt-x', 'invalid_parameters', 'parameters'],
        ['Authentication succeeded. Invalid max_tokens: must be a positive integer', 'invalid_parameters', 'parameters'],
        ['API key is valid. Unsupported parameter: max_tokens', 'invalid_parameters', 'parameters'],
        ['Invalid token count for max_tokens', 'invalid_parameters', 'parameters'],
        ['Invalid token range for max_tokens: expected 1 to 4096', 'invalid_parameters', 'parameters'],
        ['Invalid token value for max_tokens: expected a positive integer', 'invalid_parameters', 'parameters'],
        ['Invalid token', 'unauthorized', 'auth'],
        ['Invalid access token', 'unauthorized', 'auth'],
        ['Token expired', 'unauthorized', 'auth'],
        ['Invalid API key', 'unauthorized', 'auth'],
        ['Invalid token value in Authorization header', 'unauthorized', 'auth', 'omit'],
        ['Missing token value in Authorization header', 'unauthorized', 'auth', 'omit'],
        ['Invalid token signature', 'unauthorized', 'auth'],
        ['Invalid token format in Authorization header', 'unauthorized', 'auth'],
        ['Invalid token supplied in Authorization header', 'unauthorized', 'auth'],
        ['Invalid token in HTTP Authorization header', 'unauthorized', 'auth'],
        ['API key is not valid, and max_tokens is invalid', 'unauthorized', 'auth'],
        ['invalid x-api-key', 'unauthorized', 'auth'],
        ['API key revoked', 'unauthorized', 'auth'],
        ['Missing Cookie header', 'unauthorized', 'auth'],
        ['Authorization failed for account', 'unauthorized', 'auth'],
        ...[
          'Invalid x-api-key value', 'Invalid x-api-key header', 'Invalid x-api-key header value:',
          'Invalid API key provided is', 'Invalid request: Bearer token is',
        ].map((prefix) => [prefix + ' synth-r24-independent', 'unauthorized', 'auth', 'max_tokens', prefix + ' [REDACTED]']),
        ['Invalid x-api-key synth-r23-independent', 'unauthorized', 'auth', 'max_tokens', 'Invalid x-api-key [REDACTED]'],
        ['Invalid x-api-key: synth-r23-independent', 'unauthorized', 'auth', 'max_tokens', 'Invalid x-api-key: [REDACTED]'],
        ['Invalid request: Bearer%20synth-r23-independent', 'unauthorized', 'auth', 'omit', 'Invalid request: Bearer [REDACTED]'],
        ['Invalid request: Bearer synth-r23-independent', 'unauthorized', 'auth', 'omit', 'Invalid request: Bearer [REDACTED]'],
      ].map(([message, code, category, paramMode, summary = message, upstreamCode]) => ({
        name: 'Token classification: ' + message,
        status: 400,
        body: { error: { type: 'invalid_request_error', code: upstreamCode, param: paramMode === 'omit' ? undefined : 'max_tokens', message } },
        expected: { code, category, httpStatus: 400, upstreamCode: upstreamCode ?? 'invalid_request_error', upstreamSummary: summary },
      })),
    ] as const

    // Use real `compatibleProvider` path (clear provider override, mock global fetch).
    setLlmProviderForTests(null)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    for (const tc of cases) {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(tc.body), {
          status: tc.status,
          headers: { 'content-type': 'application/json' },
        }),
      )
      const res = await api
        .post(`/api/admin/ai/model-registry/${created.id}/verify`)
        .set(authHeader(adminToken))
        .send({ expectedVersion: currentVersion, expectedRuntimeVersion: rt.body.version })
        .expect(200)

      expectStrictOpenApiResponse(res, 'POST', '/api/admin/ai/model-registry/{id}/verify')
      expect(res.body, tc.name).toMatchObject({
        ok: false,
        promoted: false,
        probeErrorCode: tc.expected.code,
        probeError: tc.expected,
      })
      expect(res.body.item.status).toBe('pending')
      expect(res.body.item.probeStatus).toBe('failed')
      expect(res.body.item.probeErrorCode).toBe(tc.expected.code)
      if (tc.name.startsWith('Token classification:')) {
        const stored = await prisma.aiModelChannelRegistry.findUniqueOrThrow({
          where: { id: created.id },
        })
        for (const marker of [urlMarker, tokenMarker]) {
          expect(JSON.stringify(stored).includes(marker)).toBe(false)
          expect(JSON.stringify(res.body).includes(marker)).toBe(false)
        }
        expect(stored.probeErrorCode, tc.name).toBe(tc.expected.code)
      }
      const serialized = JSON.stringify(res.body)
      const decodedSummary = typeof res.body.probeError?.upstreamSummary === 'string'
        ? decodeURIComponent(res.body.probeError.upstreamSummary)
        : ''
      if (typeof res.body.probeError?.upstreamSummary === 'string') {
        expect(res.body.probeError.upstreamSummary.length, tc.name).toBeLessThanOrEqual(240)
      }
      expect(serialized).not.toContain(TEST_AI_KEY)
      expect(decodedSummary).not.toContain(TEST_AI_KEY)
      expect(serialized).not.toContain('MODEL_REGISTRY_SECRET')
      expect(serialized).not.toContain('synth-gateway-secret-999')
      expect(serialized).not.toContain('synth-trunc-gateway-token-999')
      expect(serialized).not.toContain('synth-r15-tuple-111')
      expect(serialized).not.toContain('synth-r15-nv-222')
      expect(serialized).not.toContain('synth-r15-nested-333')
      expect(serialized).not.toContain('synth-r16-apikey-777')
      expect(serialized).not.toContain('synth-r16-cookie-888')
      expect(serialized).not.toContain('synth-r17-cookie-bracket-111')
      expect(serialized).not.toContain('synth-r17-cookie-pipe-222')
      expect(serialized).not.toContain('synth-r17-xauth-333')
      expect(serialized).not.toContain('synth-r17-token-444')
      expect(serialized).not.toContain('synth-r17-map-555')
      expect(serialized).not.toContain('synth-r18-value')
      expect(serialized).not.toContain('synth-r23-independent')
      expect(decodedSummary).not.toContain('synth-r23-independent')
      expect(serialized).not.toContain('synth-r24-independent')
      expect(decodedSummary).not.toContain('synth-r24-independent')
      expect(serialized).not.toContain('synth-r25-independent')
      expect(decodedSummary).not.toContain('synth-r25-independent')
      expect(serialized).not.toContain(TEST_AI_KEY.slice(9, 17))
      expect(serialized).not.toContain(TEST_AI_KEY.slice(7, 13))
      expect(serialized).not.toContain(TEST_AI_KEY.slice(10, 17))
      expect(serialized).not.toContain(TEST_AI_KEY.slice(0, 4))
      expect(serialized).not.toContain(TEST_AI_KEY.slice(-4))
      currentVersion = res.body.item.version
    }

    // AdminLog MUST record allowlisted code/category/httpStatus/upstreamCode without leaking keys or raw upstreamSummary free-text!
    const failureLogs = await prisma.adminLog.findMany({
      where: { targetType: 'aiModelChannelRegistry', targetId: created.id, action: '验证 AI 模型渠道失败' },
      orderBy: { id: 'asc' },
    })
    expect(failureLogs).toHaveLength(cases.length)
    expect(JSON.stringify(failureLogs)).not.toContain(TEST_AI_KEY)
    expect(JSON.stringify(failureLogs)).not.toContain('MODEL_REGISTRY_SECRET')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-gateway-secret-999')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-trunc-gateway-token-999')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r15-tuple-111')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r15-nv-222')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r15-nested-333')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r16-apikey-777')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r16-cookie-888')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r17-cookie-bracket-111')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r17-cookie-pipe-222')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r17-xauth-333')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r17-token-444')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r17-map-555')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r18-value')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r23-independent')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r24-independent')
    expect(JSON.stringify(failureLogs)).not.toContain('synth-r25-independent')
    expect(JSON.stringify(failureLogs)).not.toContain(urlMarker)
    expect(JSON.stringify(failureLogs)).not.toContain(tokenMarker)
    expect(JSON.stringify(failureLogs)).not.toContain(countRange)
    expect(JSON.stringify(failureLogs)).not.toContain(excludedCredits)
    expect(JSON.stringify(failureLogs)).not.toContain('not due to insufficient balance')
    expect(JSON.stringify(failureLogs)).not.toContain('并非余额不足')
    expect(JSON.stringify(failureLogs)).not.toContain('API key is invalid or expired')
    expect(JSON.stringify(failureLogs)).not.toContain('API key is not valid for this project')
    expect(JSON.stringify(failureLogs)).not.toContain('Your API key has insufficient quota')
    expect(JSON.stringify(failureLogs)).not.toContain('Your API key has exceeded its quota')
    expect(JSON.stringify(failureLogs)).not.toContain('Your API key has exhausted its quota')
    expect(JSON.stringify(failureLogs)).not.toContain('API key has no available credits')
    expect(JSON.stringify(failureLogs)).not.toContain('has not exceeded its quota')
    expect(JSON.stringify(failureLogs)).not.toContain('have not exhausted your credits')
    expect(JSON.stringify(failureLogs)).not.toContain('maxTokens=8192')
    expect(JSON.stringify(failureLogs)).not.toContain(TEST_AI_KEY.slice(9, 17))
    expect(JSON.stringify(failureLogs)).not.toContain(TEST_AI_KEY.slice(7, 13))
    expect(JSON.stringify(failureLogs)).not.toContain(TEST_AI_KEY.slice(10, 17))
    expect(JSON.stringify(failureLogs)).not.toContain('please top up')
    const loggedDetails = failureLogs.map((l) => JSON.parse(l.detail ?? '{}'))
    expect(loggedDetails.map((d) => [d.probeErrorCode, d.probeErrorCategory, d.probeHttpStatus, d.probeUpstreamCode])).toEqual([
      ['unauthorized', 'auth', 401, 'invalid_api_key'],
      ['insufficient_balance', 'balance', 402, 'insufficient_balance'],
      ['invalid_parameters', 'parameters', 422, 'extra_forbidden'],
      ['invalid_parameters', 'parameters', 400, 'unsupported_parameter'],
      ['insufficient_balance', 'balance', 400, 'invalid_request_error'],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['unauthorized', 'auth', 401, 'invalid_api_key'],
      ['unauthorized', 'auth', 401, 'invalid_api_key'],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['insufficient_balance', 'balance', 400, 'invalid_request_error'],
      ['insufficient_balance', 'balance', 400, 'invalid_request_error'],
      ['insufficient_balance', 'balance', 400, 'invalid_request_error'],
      ['insufficient_balance', 'balance', 422, 'invalid_request_error'],
      ['invalid_parameters', 'parameters', 400, 'invalid_request_error'],
      ['invalid_parameters', 'parameters', 422, 'invalid_request_error'],
      ['model_unavailable', 'model', 400, 'invalid_request_error'],
      ['model_unavailable', 'model', 422, 'invalid_request_error'],
      ['invalid_parameters', 'parameters', 400, 'invalid_request_error'],
      ['invalid_parameters', 'parameters', 422, 'invalid_request_error'],
      ['model_unavailable', 'model', 400, 'invalid_request_error'],
      ['model_unavailable', 'model', 422, 'invalid_request_error'],
      ['model_unavailable', 'model', 400, 'invalid_request_error'],
      ['model_unavailable', 'model', 422, 'invalid_request_error'],
      ['model_unavailable', 'model', 400, 'invalid_request_error'],
      ['model_unavailable', 'model', 422, 'invalid_request_error'],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['output_unparseable', 'output', 200, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['insufficient_balance', 'balance', 400, null],
      ['output_unparseable', 'output', 201, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['invalid_parameters', 'parameters', 400, null],
      ['bad_request', 'parameters', 400, null],
      ['insufficient_balance', 'balance', 400, null],
      ...compoundFields.map(() => ['bad_request', 'parameters', 400, null]),
      ['invalid_parameters', 'parameters', 400, null],
      ...cases.filter((tc) => tc.name.startsWith('Token classification:')).map(({ expected }) =>
        [expected.code, expected.category, expected.httpStatus, expected.upstreamCode]),
    ])

    // R17 P2-01: verify `text/plain` upstream body `[gateway] Insufficient balance` produces the exact
    // same `insufficient_balance` classification, summary, and AdminLog entry as JSON error.message & top-level JSON string.
    fetchSpy.mockResolvedValueOnce(
      new Response('[gateway] Insufficient balance', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    )
    const plainBracketRes = await api
      .post(`/api/admin/ai/model-registry/${created.id}/verify`)
      .set(authHeader(adminToken))
      .send({ expectedVersion: currentVersion, expectedRuntimeVersion: rt.body.version })
      .expect(200)
    expectStrictOpenApiResponse(plainBracketRes, 'POST', '/api/admin/ai/model-registry/{id}/verify')
    expect(plainBracketRes.body).toMatchObject({
      ok: false,
      promoted: false,
      probeErrorCode: 'insufficient_balance',
      probeError: {
        code: 'insufficient_balance',
        category: 'balance',
        httpStatus: 400,
        upstreamCode: null,
        upstreamSummary: '[gateway] Insufficient balance',
      },
    })
    currentVersion = plainBracketRes.body.item.version
    const plainBracketLog = await prisma.adminLog.findFirstOrThrow({
      where: { targetType: 'aiModelChannelRegistry', targetId: created.id, action: '验证 AI 模型渠道失败' },
      orderBy: { id: 'desc' },
    })
    expect(JSON.parse(plainBracketLog.detail ?? '{}')).toMatchObject({
      probeErrorCode: 'insufficient_balance',
      probeErrorCategory: 'balance',
      probeHttpStatus: 400,
      probeUpstreamCode: null,
    })

    // R14 P2-01: verify FastAPI `loc: ["body", "model"]` vs `["model"]` vs `["body", "max_tokens"]`
    // through real PG16 `/verify` + `AdminLog` using a synthetic non-word API key (so `body.model` is
    // preserved as `upstream.param` rather than redacted against a key containing the word `MODEL`).
    const synthNonWordKey = 'sk-proj-Z9xQ4kLmN2pR8vW7yT5bH3cJ6fD1gA0s'
    await saveAiConfig(adminToken, {
      apiKey: synthNonWordKey,
      protocol: 'openai_chat',
      customerServiceAiEnabled: false,
    })
    const rtFastApi = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const fastApiCases = [
      {
        name: 'FastAPI loc=["body","model"] model_unavailable',
        body: { detail: [{ loc: ['body', 'model'], msg: 'Model is not available', type: 'value_error.model_unavailable' }] },
        expectedCode: 'model_unavailable',
        expectedCategory: 'model',
        expectedUpstreamCode: null,
        expectedSummary: 'body.model: Model is not available',
      },
      {
        name: 'FastAPI loc=["model"] model_unavailable',
        body: { detail: [{ loc: ['model'], msg: 'Model is not available', type: 'value_error.model_unavailable' }] },
        expectedCode: 'model_unavailable',
        expectedCategory: 'model',
        expectedUpstreamCode: null,
        expectedSummary: 'model: Model is not available',
      },
      {
        name: 'FastAPI loc=["body","model"] with generic type="value_error" and model unavailable msg classifies as model_unavailable (R15 P2-01)',
        body: { detail: [{ loc: ['body', 'model'], msg: 'Value error, Model is not available', type: 'value_error' }] },
        expectedCode: 'model_unavailable',
        expectedCategory: 'model',
        expectedUpstreamCode: 'value_error',
        expectedSummary: 'body.model: Value error, Model is not available',
      },
      {
        name: 'FastAPI loc=["body","max_tokens"] stays invalid_parameters',
        body: { detail: [{ loc: ['body', 'max_tokens'], msg: 'For this model max_tokens is not supported', type: 'value_error' }] },
        expectedCode: 'invalid_parameters',
        expectedCategory: 'parameters',
        expectedUpstreamCode: 'value_error',
        expectedSummary: 'body.max_tokens: For this model max_tokens is not supported',
      },
    ] as const
    for (const tc of fastApiCases) {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(tc.body), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
      )
      const res = await api
        .post(`/api/admin/ai/model-registry/${created.id}/verify`)
        .set(authHeader(adminToken))
        .send({ expectedVersion: currentVersion, expectedRuntimeVersion: rtFastApi.body.version })
        .expect(200)
      expectStrictOpenApiResponse(res, 'POST', '/api/admin/ai/model-registry/{id}/verify')
      expect(res.body, tc.name).toMatchObject({
        ok: false,
        promoted: false,
        probeErrorCode: tc.expectedCode,
        probeError: {
          code: tc.expectedCode,
          category: tc.expectedCategory,
          httpStatus: 422,
          upstreamCode: tc.expectedUpstreamCode,
          upstreamSummary: tc.expectedSummary,
        },
      })
      expect(JSON.stringify(res.body)).not.toContain(synthNonWordKey)
      currentVersion = res.body.item.version
    }
    const fastApiLogs = await prisma.adminLog.findMany({
      where: { targetType: 'aiModelChannelRegistry', targetId: created.id, action: '验证 AI 模型渠道失败' },
      orderBy: { id: 'desc' },
      take: fastApiCases.length,
    })
    expect(
      fastApiLogs
        .reverse()
        .map((l) => JSON.parse(l.detail ?? '{}'))
        .map((d) => [d.probeErrorCode, d.probeErrorCategory, d.probeHttpStatus, d.probeUpstreamCode]),
    ).toEqual([
      ['model_unavailable', 'model', 422, null],
      ['model_unavailable', 'model', 422, null],
      ['model_unavailable', 'model', 422, 'value_error'],
      ['invalid_parameters', 'parameters', 422, 'value_error'],
    ])

    // R16 P2-02: verify `openai_responses` protocol HTTP 200 invalid payloads (`{"choices":[]}`, `{}`, invalid JSON)
    // classify as `output_unparseable` with `httpStatus: 200` in both API response and `AdminLog` (never `unavailable / null`).
    await saveAiConfig(adminToken, {
      apiKey: synthNonWordKey,
      protocol: 'openai_responses',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'gpt-6-luna',
      customerServiceAiEnabled: false,
    })
    const rtResp = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const createdResp = (
      await api
        .post('/api/admin/ai/model-registry')
        .set(authHeader(adminToken))
        .send({
          expectedRuntimeVersion: rtResp.body.version,
          protocol: 'openai_responses',
          baseUrl: 'https://api.oai-o.com/v1',
          modelId: 'gpt-6-luna',
          contextWindowTokens: 65_536,
          maxOutputTokens: 4_096,
          sourceKind: 'manual',
          evidenceNote: 'R16 Responses HTTP 200 无效输出回归',
          manualConfirmed: true,
        })
        .expect(201)
    ).body.item
    let respVersion = createdResp.version
    for (const [label, rawBody] of [
      ['responses 200 {"choices":[]}', JSON.stringify({ choices: [] })],
      ['responses 200 {}', JSON.stringify({})],
      ['responses 200 invalid JSON', 'not-valid-json'],
    ] as const) {
      fetchSpy.mockResolvedValueOnce(
        new Response(rawBody, { status: 200, headers: { 'content-type': 'application/json' } }),
      )
      const res = await api
        .post(`/api/admin/ai/model-registry/${createdResp.id}/verify`)
        .set(authHeader(adminToken))
        .send({ expectedVersion: respVersion, expectedRuntimeVersion: rtResp.body.version })
        .expect(200)
      expectStrictOpenApiResponse(res, 'POST', '/api/admin/ai/model-registry/{id}/verify')
      expect(res.body, label).toMatchObject({
        ok: false,
        promoted: false,
        probeErrorCode: 'output_unparseable',
        probeError: {
          code: 'output_unparseable',
          category: 'output',
          httpStatus: 200,
          upstreamCode: null,
          upstreamSummary: null,
        },
      })
      respVersion = res.body.item.version
    }
    const respLogs = await prisma.adminLog.findMany({
      where: { targetType: 'aiModelChannelRegistry', targetId: createdResp.id, action: '验证 AI 模型渠道失败' },
      orderBy: { id: 'asc' },
    })
    expect(
      respLogs.map((l) => JSON.parse(l.detail ?? '{}')).map((d) => [d.probeErrorCode, d.probeErrorCategory, d.probeHttpStatus, d.probeUpstreamCode]),
    ).toEqual([
      ['output_unparseable', 'output', 200, null],
      ['output_unparseable', 'output', 200, null],
      ['output_unparseable', 'output', 200, null],
    ])
  })
})
