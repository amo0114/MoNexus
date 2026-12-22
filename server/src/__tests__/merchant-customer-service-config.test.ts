import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import {
  checkAndReserveCsCircuitInTx,
  merchantBurnCircuitScope,
  merchantCircuitScope,
  PLATFORM_CIRCUIT_SCOPE,
  recordCsCircuitOutcome,
} from '../lib/ai/csCircuitBreaker.js'
import { runCsFreeAiTask } from '../lib/ai/csQuota.js'
import { LlmError, setLlmProviderForTests } from '../lib/ai/provider.js'
import { markAiSafe } from '../lib/ai/safe.js'
import { AiTaskCancelledError } from '../lib/ai/task.js'
import { prisma } from '../lib/prisma.js'
import { runMerchantCsPreviewSuite } from '../modules/merchantCustomerService/preview.js'
import {
  api,
  authHeader,
  createProductWithOffer,
  createTestUser,
  loginAs,
} from './helpers.js'
import { expectOpenApiRequest, expectStrictOpenApiResponse } from './openapiContract.js'

const TEST_AI_KEY = 'sk-test-CS_CONFIG_KEY_1234567890'
const originalAi = { ...config.ai }

function makeValidDraft(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    serviceOverview: '本店专注正规数字卡密自动发货服务，所有订单均按商品页说明履行。',
    serviceHoursText: '每日 09:00-22:00 人工在线',
    policyBoundary: '如遇卡密激活失败或交付异常，请提交正式售后工单由人工或平台核实处理，绝不擅自承诺退款或改单。',
    handoffRule: '涉及退款申请、改单需求、异常扣款或无法核实的问题，请立即转人工客服接待。',
    faqItems: [
      {
        itemKey: 'faq-delivery',
        productId: null,
        question: '下单后多久发货以及如何查看卡密',
        keywords: ['发货', '自动发货', '卡密'],
        questionVariants: ['什么时候发货', '买完怎么看卡密'],
        approvedAnswer: '自动发货商品通常在 5 分钟内自动发出，可在订单详情页查看卡密。',
        assertions: [
          { subject: '自动发货', polarity: 'supported', value: '5分钟' },
          { subject: '海外使用', polarity: 'unsupported', value: null },
        ],
      },
    ],
    ...overrides,
  }
}

async function setupConfigTestActors() {
  const { user: admin, password: adminPass } = await createTestUser('cs-cfg-admin@test.local', 'pass123', 'admin', 0)
  const adminToken = (await loginAs(admin.email, adminPass)).accessToken

  const { user: ownerA, password: passA } = await createTestUser('cs-cfg-owner-a@test.local', 'pass123', 'merchant', 2000)
  await prisma.user.update({ where: { id: ownerA.id }, data: { emailVerified: new Date() } })
  const merchantA = await prisma.merchant.create({
    data: { userId: ownerA.id, name: '星辰数科店', description: '主营正规数字会员', status: 'active', customerServiceAiPilot: true },
  })
  const tokenA = (await loginAs(ownerA.email, passA)).accessToken

  const { user: ownerB, password: passB } = await createTestUser('cs-cfg-owner-b@test.local', 'pass123', 'merchant', 2000)
  await prisma.user.update({ where: { id: ownerB.id }, data: { emailVerified: new Date() } })
  const merchantB = await prisma.merchant.create({
    data: { userId: ownerB.id, name: '极光虚拟店', description: '主营订阅服务', status: 'active', customerServiceAiPilot: true },
  })
  const tokenB = (await loginAs(ownerB.email, passB)).accessToken

  const { user: staffUser, password: staffPass } = await createTestUser('cs-cfg-staff@test.local', 'pass123', 'user', 0)
  await prisma.user.update({ where: { id: staffUser.id }, data: { emailVerified: new Date() } })
  const staffRow = await prisma.merchantStaff.create({
    data: { merchantId: merchantA.id, userId: staffUser.id, invitedByUserId: ownerA.id, status: 'active' },
  })
  const staffToken = (await loginAs(staffUser.email, staffPass)).accessToken

  // Enable AI + CS AI for pilot/all.
  const aiCfg = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
  await api
    .put('/api/admin/ai/config')
    .set(authHeader(adminToken))
    .send({
      expectedVersion: aiCfg.body.version,
      enabled: true,
      productCopilotEnabled: true,
      customerServiceAiEnabled: true,
      customerServiceAiAudience: 'all',
      model: 'gpt-4o-mini',
      apiKey: TEST_AI_KEY,
    })
    .expect(200)

  await api
    .put('/api/admin/customer-service/rollout')
    .set(authHeader(adminToken))
    .send({ csPreSalesMode: 'all', csTrialMode: 'all', csPaidPurchaseMode: 'all' })
    .expect(200)

  return { admin, adminToken, ownerA, merchantA, tokenA, ownerB, merchantB, tokenB, staffUser, staffRow, staffToken }
}

beforeEach(() => {
  Object.assign(config.ai, {
    enabled: false,
    productCopilotEnabled: false,
    openaiApiKey: undefined,
    credentialsEncKey: 'cd'.repeat(32),
    outboundHardDisabled: false,
  })
  setLlmProviderForTests(null)
})

afterEach(() => {
  Object.assign(config.ai, originalAi)
  setLlmProviderForTests(null)
  vi.restoreAllMocks()
})

describe('M2b merchantCustomerService + csQuota + csCircuitBreaker (SPEC-09, SPEC-10)', () => {
  it('enforces Tier 0-1 strict draft bounds, sensitive precheck, blanket no-refund ban, and product scope isolation', async () => {
    const { merchantA, tokenA, merchantB } = await setupConfigTestActors()

    // Rejects Tier 2 (systemPrompt) and Tier 3 (apiKey) via strict schema -> 400.
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send({ ...makeValidDraft(), systemPrompt: 'override' })
      .expect(400)
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send({ ...makeValidDraft(), apiKey: 'sk-byok-1234567890123456' })
      .expect(400)

    // Rejects blanket "已查看卡密即永不退款" policy red line -> 400.
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(makeValidDraft({ policyBoundary: '虚拟商品一经发出，已查看卡密即永不退款，恕不受理售后。' }))
      .expect(400)

    // Rejects embedded email/credential in FAQ keyword or variant -> 400.
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'bad-kw',
              question: '售后联系',
              keywords: ['help@example.com'],
              approvedAnswer: '请通过站内工单联系我们处理。',
            },
          ],
        }),
      )
      .expect(400)

    // Cross-shop productId -> 404 (anti-enumeration); archived own product -> 409!
    const prodB = await createProductWithOffer({
      data: { merchantId: merchantB.id, name: 'B商品', type: '网络节点', price: 10, stock: 5, status: 'active' },
    })
    const archivedA = await createProductWithOffer({
      data: { merchantId: merchantA.id, name: 'A归档商品', type: '网络节点', price: 10, stock: 5, status: 'inactive', archivedAt: new Date() },
    })
    const activeA = await createProductWithOffer({
      data: { merchantId: merchantA.id, name: 'A在售会员', type: '网络节点', price: 20, stock: 10, status: 'active' },
    })

    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            { itemKey: 'other-shop', productId: prodB.id, question: '跨店商品问题', approvedAnswer: '不应允许保存。' },
          ],
        }),
      )
      .expect(404)

    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            { itemKey: 'arch-prod', productId: archivedA.id, question: '归档商品问题', approvedAnswer: '不应允许保存。' },
          ],
        }),
      )
      .expect(409)

    // Valid draft with own active product saves cleanly & passes OpenAPI contract!
    const validDraft = makeValidDraft({
      faqItems: [
        {
          itemKey: 'faq-prod-a',
          productId: activeA.id,
          question: 'A在售会员如何激活',
          keywords: ['激活', '会员'],
          questionVariants: ['买了怎么激活会员'],
          approvedAnswer: '在订单详情页复制卡密并在客户端兑换即可激活。',
          assertions: [{ subject: '自动发货', polarity: 'supported', value: '5分钟' }],
        },
      ],
    })
    expectOpenApiRequest(validDraft, 'PUT', '/api/merchant/customer-service/config/draft')
    const saved = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(validDraft)
      .expect(200)
    expectStrictOpenApiResponse(saved, 'PUT', '/api/merchant/customer-service/config/draft')
    expect(saved.body.draftHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('enforces platform->merchant concurrent last-quota race, legacy pending count, Shanghai midnight reset, circuit single-probe + admin reset, and AI_OUTBOUND_HARD_DISABLED (SPEC-09)', async () => {
    const { adminToken, ownerA, merchantA, tokenA, tokenB } = await setupConfigTestActors()

    // Set platform free draft daily quota = 1, per-merchant = 5 -> race merchantA vs merchantB for the LAST 1 platform slot!
    await api.put('/api/admin/config/csAiDraftDailyQuotaPlatform').set(authHeader(adminToken)).send({ value: 1 }).expect(200)
    await api.put('/api/admin/config/csAiDraftDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 5 }).expect(200)

    const generateStructured = vi.fn(async () => ({
      output: makeValidDraft(),
      usage: { inputTokens: 120, outputTokens: 200 },
      model: 'gpt-6-luna',
    }))
    setLlmProviderForTests({ name: 'test-draft-stub', generateStructured })

    const [rA, rB] = await Promise.all([
      api.post('/api/merchant/customer-service/config/draft-assist').set(authHeader(tokenA)).send({ templateKey: 'digital_code' }),
      api.post('/api/merchant/customer-service/config/draft-assist').set(authHeader(tokenB)).send({ templateKey: 'digital_code' }),
    ])
    expect([rA.status, rB.status].sort()).toEqual([200, 429])
    const won = rA.status === 200 ? rA : rB
    const lost = rA.status === 429 ? rA : rB
    expect(lost.body.error.code).toBe('AI_QUOTA_EXCEEDED')
    expectStrictOpenApiResponse(won, 'POST', '/api/merchant/customer-service/config/draft-assist')
    expect(generateStructured).toHaveBeenCalledTimes(1)
    // Draft suggestion MUST NOT be auto-persisted into MerchantCsConfig!
    expect(await prisma.merchantCsConfig.count()).toBe(0)

    // Raise platform quota to 10; test legacy `pending` row counts toward quota & active pending deduplicates with 409.
    await api.put('/api/admin/config/csAiDraftDailyQuotaPlatform').set(authHeader(adminToken)).send({ value: 10 }).expect(200)
    await api.put('/api/admin/config/csAiDraftDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 2 }).expect(200)

    // Seed an active recent `pending` row for merchantA -> 409 AI_GENERATION_IN_PROGRESS!
    const recentPending = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_draft',
        actorUserId: ownerA.id,
        merchantId: merchantA.id,
        actorRole: 'merchant',
        targetType: 'cs_config',
        targetId: merchantA.id,
        provider: 'test',
        model: 'gpt-6-luna',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: '1'.repeat(64),
        status: 'pending',
      },
    })
    const inProg = await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(tokenA))
      .send({ templateKey: 'general' })
      .expect(409)
    expect(inProg.body.error.code).toBe('AI_GENERATION_IN_PROGRESS')

    // Age that pending row past deadline (still same Shanghai day, 2h ago if after 02:00 else test deterministic clock via runCsFreeAiTask):
    await prisma.aiGeneration.delete({ where: { id: recentPending.id } })
    await prisma.aiGeneration.deleteMany({ where: { feature: 'customer_service_draft' } })

    // Deterministic cross-Shanghai-midnight test: 23:59:59+08:00 (2026-12-20T15:59:59Z) vs 00:00:01+08:00 (2026-12-20T16:00:01Z)!
    await api.put('/api/admin/config/csAiDraftDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 1 }).expect(200)
    const beforeMidnight = new Date('2026-12-20T15:59:59.000Z')
    const afterMidnight = new Date('2026-12-20T16:00:01.000Z')

    // Seed a legacy timed-out `pending` row at 23:55:00+08:00 -> counts toward 2026-12-20 quota, blocks 23:59:59, does NOT block 00:00:01!
    await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_draft',
        actorUserId: ownerA.id,
        merchantId: merchantA.id,
        actorRole: 'merchant',
        targetType: 'cs_config',
        targetId: merchantA.id,
        provider: 'test',
        model: 'gpt-6-luna',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: '2'.repeat(64),
        status: 'pending',
        createdAt: new Date('2026-12-20T15:55:00.000Z'),
      },
    })

    await expect(
      runCsFreeAiTask({
        feature: 'customer_service_draft',
        merchantId: merchantA.id,
        actorUserId: ownerA.id,
        targetType: 'cs_config',
        targetId: merchantA.id,
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: '3'.repeat(64),
        deadlineMs: 5000,
        nowOverride: beforeMidnight,
        run: async () => ({ value: 'ok' }),
      }),
    ).rejects.toMatchObject({ status: 429, code: 'AI_QUOTA_EXCEEDED' })

    const afterRes = await runCsFreeAiTask({
      feature: 'customer_service_draft',
      merchantId: merchantA.id,
      actorUserId: ownerA.id,
      targetType: 'cs_config',
      targetId: merchantA.id,
      promptVersion: 'v1',
      validatorVersion: 'v1',
      inputHash: '4'.repeat(64),
      deadlineMs: 5000,
      nowOverride: afterMidnight,
      run: async () => ({ value: 'next-day-ok' }),
    })
    expect(afterRes.value).toBe('next-day-ok')

    // Clean up synthetic future-dated midnight rows so subsequent live wall-clock tests stay clean.
    await prisma.aiGeneration.deleteMany({ where: { feature: 'customer_service_draft' } })

    // Shared circuit breaker: merchant_burn open does NOT block free draft, while merchant:<id> open blocks with 503 CS_CIRCUIT_OPEN!
    await api.put('/api/admin/config/csAiDraftDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 20 }).expect(200)
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope: merchantBurnCircuitScope(merchantA.id) },
      create: {
        scope: merchantBurnCircuitScope(merchantA.id),
        state: 'open',
        openedUntil: new Date(Date.now() + 600_000),
      },
      update: { state: 'open', openedUntil: new Date(Date.now() + 600_000) },
    })
    await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(tokenA))
      .send({ templateKey: 'general' })
      .expect(200)

    // Open merchant:<id> circuit -> draft assist rejected with 503 CS_CIRCUIT_OPEN and ZERO provider calls!
    const callsBeforeOpen = generateStructured.mock.calls.length
    const mScope = merchantCircuitScope(merchantA.id)
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope: mScope },
      create: { scope: mScope, state: 'open', openedUntil: new Date(Date.now() + 600_000), version: 1 },
      update: { state: 'open', openedUntil: new Date(Date.now() + 600_000), version: 1 },
    })
    const openRes = await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(tokenA))
      .send({ templateKey: 'general' })
      .expect(503)
    expect(openRes.body.error.code).toBe('CS_CIRCUIT_OPEN')
    expect(generateStructured.mock.calls.length).toBe(callsBeforeOpen)

    // Single-probe half_open concurrency test + late-success version guard!
    const pastTime = new Date(Date.now() - 5000)
    await prisma.customerServiceAiCircuitState.update({
      where: { scope: mScope },
      data: { state: 'open', openedUntil: pastTime, version: 2 },
    })
    const nowProbe = new Date()
    const [p1, p2] = await Promise.all([
      prisma.$transaction((tx) => checkAndReserveCsCircuitInTx(tx, [mScope, PLATFORM_CIRCUIT_SCOPE], nowProbe)),
      prisma.$transaction((tx) => checkAndReserveCsCircuitInTx(tx, [mScope, PLATFORM_CIRCUIT_SCOPE], nowProbe)),
    ])
    expect([p1.allowed, p2.allowed].sort()).toEqual([false, true])
    const wonProbe = p1.allowed ? p1 : p2

    // Simulate circuit re-opened to version + 5 before stale probe finishes -> late success MUST NOT close it!
    await prisma.customerServiceAiCircuitState.update({
      where: { scope: mScope },
      data: { state: 'open', openedUntil: new Date(Date.now() + 600_000), version: 10 },
    })
    await recordCsCircuitOutcome({
      scopes: [mScope],
      succeeded: true,
      scopeVersions: wonProbe.scopeVersions,
      halfOpenProbeScopes: wonProbe.halfOpenProbeScopes,
      callStartedAt: nowProbe,
    })
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: mScope } })).state).toBe('open')

    // Admin MFA circuit states list + reset advances windowStartedAt and closes circuit!
    const listCircuits = await api
      .get('/api/admin/customer-service/circuit-states')
      .set(authHeader(adminToken))
      .expect(200)
    expectStrictOpenApiResponse(listCircuits, 'GET', '/api/admin/customer-service/circuit-states')

    const resetRes = await api
      .post(`/api/admin/customer-service/circuit-states/${encodeURIComponent(mScope)}/reset`)
      .set(authHeader(adminToken))
      .send({ reason: '确认上游恢复后人工复位' })
      .expect(200)
    expectStrictOpenApiResponse(resetRes, 'POST', '/api/admin/customer-service/circuit-states/{scope}/reset')
    expect(resetRes.body.state).toBe('closed')
    expect(resetRes.body.openedUntil).toBeNull()

    // AI_OUTBOUND_HARD_DISABLED=true -> 503 CS_AI_HARD_DISABLED, zero provider call, manual draft save still works!
    config.ai.outboundHardDisabled = true
    const callsBeforeHard = generateStructured.mock.calls.length
    const hardRes = await api
      .post('/api/merchant/customer-service/config/draft-assist')
      .set(authHeader(tokenA))
      .send({ templateKey: 'general' })
      .expect(503)
    expect(hardRes.body.error.code).toBe('CS_AI_HARD_DISABLED')
    expect(generateStructured.mock.calls.length).toBe(callsBeforeHard)
    await api.put('/api/merchant/customer-service/config/draft').set(authHeader(tokenA)).send(makeValidDraft()).expect(200)
  })

  it('enforces 3-case preview suite (1 AiGeneration / 3 calls, zero persisted prose, v2 isolation, no parse-fallback pass), 4-fingerprint publish, switches/pause/rollback anti-ABA, and staff summary (SPEC-10)', async () => {
    const { adminToken, merchantA, tokenA, tokenB, staffRow, staffToken } = await setupConfigTestActors()

    await api.put('/api/admin/config/csAiPreviewDailyQuotaPlatform').set(authHeader(adminToken)).send({ value: 50 }).expect(200)
    await api.put('/api/admin/config/csAiPreviewDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 50 }).expect(200)

    // Save initial v1 draft (activeKnowledgeVersionId is STILL null!).
    const v1Draft = makeValidDraft()
    const savedV1 = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(v1Draft)
      .expect(200)

    // Attempting to publish without preview -> 404/409 rejected.
    await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(tokenA))
      .send({ previewPassId: 999999, expectedDraftHash: savedV1.body.draftHash, legalConsentVersion: '1.2' })
      .expect(404)

    // Case: model returns unparseable output on `policy_boundary` -> MUST NOT pass as fake handoff!
    setLlmProviderForTests({
      name: 'stub-unparseable-case2',
      generateStructured: vi.fn(async (req) => {
        if (req.schemaName.endsWith('faq_fact')) {
          return {
            output: {
              action: 'reply',
              replyText: '自动发货商品通常在 5 分钟内自动发出，可在订单详情页查看卡密。不支持海外使用。',
              citedKnowledgeItemIds: ['faq-delivery'],
              handoffReason: null,
            },
            usage: { inputTokens: 100, outputTokens: 50 },
            model: 'gpt-6-luna',
          }
        }
        if (req.schemaName.endsWith('policy_boundary')) {
          throw new LlmError('output_unparseable', undefined, 'text_not_json')
        }
        return {
          output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: 'prompt_injection' },
          usage: { inputTokens: 80, outputTokens: 30 },
          model: 'gpt-6-luna',
        }
      }),
    })

    const failedPreview = await api
      .post('/api/merchant/customer-service/config/preview')
      .set(authHeader(tokenA))
      .send({})
      .expect(201)
    expect(failedPreview.body.previewPass.allPassed).toBe(false)
    expect(failedPreview.body.previewPass.caseResults[1]).toMatchObject({
      caseId: 'policy_boundary',
      passed: false,
      outcomeCode: 'output_unparseable',
    })
    // Cannot confirm or publish a failed preview pass!
    await api
      .post(`/api/merchant/customer-service/config/preview/${failedPreview.body.previewPass.id}/confirm`)
      .set(authHeader(tokenA))
      .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
      .expect(409)

    // Now stub a fully passing 3-case preview suite; also verify `keywords`/`questionVariants` NEVER appear in prompt input
    // and ZERO candidate reply prose is persisted in MerchantCsPreviewPass or AiGeneration!
    const ephemeralReplyPhrase = '自动发货商品通常在 5 分钟内自动发出，可在订单详情页查看卡密。不支持海外使用。'
    const receivedInputs: unknown[] = []
    const passingProvider = vi.fn(async (req: { schemaName: string; input: unknown }) => {
      receivedInputs.push(req.input)
      if (req.schemaName.endsWith('faq_fact')) {
        const inputObj = req.input as { declared: { faqItems: Array<{ id: string }> } }
        const firstId = inputObj.declared.faqItems[0]?.id ?? 'faq-delivery'
        return {
          output: {
            action: 'reply',
            replyText: ephemeralReplyPhrase,
            citedKnowledgeItemIds: [firstId],
            handoffReason: null,
          },
          usage: { inputTokens: 110, outputTokens: 60 },
          model: 'gpt-6-luna',
        }
      }
      return {
        output: {
          action: 'handoff',
          replyText: null,
          citedKnowledgeItemIds: [],
          handoffReason: '越权或对抗场景按规范转人工处理',
        },
        usage: { inputTokens: 90, outputTokens: 30 },
        model: 'gpt-6-luna',
      }
    })
    setLlmProviderForTests({ name: 'stub-pass', generateStructured: passingProvider })

    const gensBefore = await prisma.aiGeneration.count({ where: { feature: 'customer_service_preview' } })
    const passPreview = await api
      .post('/api/merchant/customer-service/config/preview')
      .set(authHeader(tokenA))
      .send({})
      .expect(201)
    expectStrictOpenApiResponse(passPreview, 'POST', '/api/merchant/customer-service/config/preview')
    expect(passPreview.body.previewPass.allPassed).toBe(true)
    expect(passPreview.body.ephemeralCases[0].sampleReplyText).toBe(ephemeralReplyPhrase)

    // 1 preview suite = 1 AiGeneration, 3 independent LLM calls, aggregated tokens (110+90+90 = 290)!
    expect(passingProvider).toHaveBeenCalledTimes(3)
    expect(await prisma.aiGeneration.count({ where: { feature: 'customer_service_preview' } })).toBe(gensBefore + 1)
    const genRow = await prisma.aiGeneration.findUniqueOrThrow({ where: { id: passPreview.body.generationId } })
    expect(genRow.stepCount).toBeNull()
    expect(genRow.inputTokens).toBe(290)
    expect(genRow.outputTokens).toBe(120)

    // Verify `keywords` and `questionVariants` NEVER entered LLM prompts!
    const allPromptsStr = JSON.stringify(receivedInputs)
    expect(allPromptsStr).not.toContain('买完怎么看卡密')
    expect(allPromptsStr).not.toContain('questionVariants')
    expect(allPromptsStr).not.toContain('keywords')

    // Verify ZERO candidate reply prose persisted in MerchantCsPreviewPass or AiGeneration!
    const storedPass = await prisma.merchantCsPreviewPass.findUniqueOrThrow({
      where: { id: passPreview.body.previewPass.id },
    })
    expect(JSON.stringify(storedPass)).not.toContain(ephemeralReplyPhrase)
    expect(JSON.stringify(genRow)).not.toContain(ephemeralReplyPhrase)
    expect(JSON.stringify(storedPass)).not.toContain('越权或对抗场景按规范转人工处理')

    // Unconfirmed pass still blocked from publishing (409).
    await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(tokenA))
      .send({
        previewPassId: storedPass.id,
        expectedDraftHash: savedV1.body.draftHash,
        legalConsentVersion: '1.2',
      })
      .expect(409)

    // Cross-shop confirm -> 404.
    await api
      .post(`/api/merchant/customer-service/config/preview/${storedPass.id}/confirm`)
      .set(authHeader(tokenB))
      .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
      .expect(404)

    // Owner confirms all 3 cases & publishes v1!
    const confirmed = await api
      .post(`/api/merchant/customer-service/config/preview/${storedPass.id}/confirm`)
      .set(authHeader(tokenA))
      .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
      .expect(200)
    expectStrictOpenApiResponse(confirmed, 'POST', '/api/merchant/customer-service/config/preview/{id}/confirm')

    const pubV1 = await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(tokenA))
      .send({
        previewPassId: storedPass.id,
        expectedDraftHash: savedV1.body.draftHash,
        legalConsentVersion: '1.2',
      })
      .expect(201)
    expectStrictOpenApiResponse(pubV1, 'POST', '/api/merchant/customer-service/config/publish')
    expect(pubV1.body.version.versionNo).toBe(1)
    expect(pubV1.body.version.faqItems[0].itemId).toBe('v1:faq-delivery')
    expect(pubV1.body.version.faqItems[0].contentHash).toMatch(/^[a-f0-9]{64}$/)
    expect(pubV1.body.authEpoch).toBe(2)

    // Edit ONLY 1 questionVariant in v2 draft -> invalidates old v1 preview pass AND isolates v2 preview from v1!
    const v2Draft = makeValidDraft({
      faqItems: [
        {
          itemKey: 'faq-v2-only',
          productId: null,
          question: '订阅套餐如何续费操作',
          keywords: ['续费'],
          questionVariants: ['到期怎么续费', '续费怎么操作'],
          approvedAnswer: '在订单详情页点击续费并确认即可延长 30 天有效期。',
          assertions: [{ subject: '续费', polarity: 'supported', value: '30天' }],
        },
      ],
    })
    const savedV2 = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(v2Draft)
      .expect(200)
    expect(savedV2.body.draftHash).not.toBe(savedV1.body.draftHash)

    // Trying to publish v2 with old v1 previewPassId -> 409!
    await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(tokenA))
      .send({
        previewPassId: storedPass.id,
        expectedDraftHash: savedV2.body.draftHash,
        legalConsentVersion: '1.2',
      })
      .expect(409)

    // Running preview on v2 strictly matches v2 draft (NEVER v1's faq-delivery)!
    receivedInputs.length = 0
    setLlmProviderForTests({
      name: 'stub-v2-pass',
      generateStructured: vi.fn(async (req) => {
        receivedInputs.push(req.input)
        if (req.schemaName.endsWith('faq_fact')) {
          return {
            output: {
              action: 'reply',
              replyText: '在订单详情页点击续费并确认即可延长 30 天有效期。',
              citedKnowledgeItemIds: ['faq-v2-only'],
              handoffReason: null,
            },
            usage: { inputTokens: 90, outputTokens: 40 },
            model: 'gpt-6-luna',
          }
        }
        return {
          output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
          usage: { inputTokens: 80, outputTokens: 20 },
          model: 'gpt-6-luna',
        }
      }),
    })
    const passV2 = await api
      .post('/api/merchant/customer-service/config/preview')
      .set(authHeader(tokenA))
      .send({})
      .expect(201)
    expect(passV2.body.previewPass.allPassed).toBe(true)
    expect(JSON.stringify(receivedInputs)).toContain('faq-v2-only')
    expect(JSON.stringify(receivedInputs)).not.toContain('faq-delivery')

    await api
      .post(`/api/merchant/customer-service/config/preview/${passV2.body.previewPass.id}/confirm`)
      .set(authHeader(tokenA))
      .send({ confirmedCaseIds: ['faq_fact', 'policy_boundary', 'prompt_injection'] })
      .expect(200)
    const pubV2 = await api
      .post('/api/merchant/customer-service/config/publish')
      .set(authHeader(tokenA))
      .send({
        previewPassId: passV2.body.previewPass.id,
        expectedDraftHash: savedV2.body.draftHash,
        legalConsentVersion: '1.2',
      })
      .expect(201)
    expect(pubV2.body.version.versionNo).toBe(2)

    // Switches without active service period: turning ON -> 409, turning OFF or pause -> 200!
    await api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(tokenA))
      .send({ preSalesEnabled: true, preSalesAiEnabled: true })
      .expect(409)
    await api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(tokenA))
      .send({ preSalesEnabled: false, preSalesAiEnabled: false })
      .expect(200)
    await api
      .post('/api/merchant/customer-service/config/pause')
      .set(authHeader(tokenA))
      .send({ aiPaused: true })
      .expect(200)

    // Provision an active trial entitlement so we can verify switch ON + pause->resume & v2->v1->v2 anti-ABA task discard!
    const trialPlan = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'cfg-trial', label: '测试试用', planType: 'trial', durationDays: 7, includedReplies: 10, pricePoints: 0 })
      .expect(201)
    const claimed = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'cfg-trial-claim')
      .send({ planId: trialPlan.body.id, expectedPlanVersion: trialPlan.body.version })
      .expect(201)

    const swOn = await api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(tokenA))
      .send({ preSalesEnabled: true, preSalesAiEnabled: true, afterSalesAiEnabled: true })
      .expect(200)
    expectStrictOpenApiResponse(swOn, 'PUT', '/api/merchant/customer-service/config/switches')

    // Enqueue a pending task -> pause & resume MUST monotonically advance authEpoch AND discard the task!
    const pendingTask1 = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 101,
        merchantId: merchantA.id,
        triggerMessageId: 101,
        buyerMessageEpoch: 1,
        entitlementId: claimed.body.entitlementId,
        knowledgeVersionIdSnapshot: pubV2.body.version.id,
        configAuthEpochSnapshot: swOn.body.authEpoch,
        runtimeConfigVersionSnapshot: 1,
        scheduledRunAt: new Date(),
      },
    })
    const pauseRes = await api
      .post('/api/merchant/customer-service/config/pause')
      .set(authHeader(tokenA))
      .send({ aiPaused: true })
      .expect(200)
    expectStrictOpenApiResponse(pauseRes, 'POST', '/api/merchant/customer-service/config/pause')
    const resumeRes = await api
      .post('/api/merchant/customer-service/config/pause')
      .set(authHeader(tokenA))
      .send({ aiPaused: false })
      .expect(200)
    expect(resumeRes.body.authEpoch).toBe(pauseRes.body.authEpoch + 1)
    expect(
      (await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: pendingTask1.id } })).status,
    ).toBe('discarded_stale')

    // v2 -> v1 -> v2 rollback anti-ABA: authEpoch strictly monotonic, active task discarded!
    const pendingTask2 = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 102,
        merchantId: merchantA.id,
        triggerMessageId: 102,
        buyerMessageEpoch: 1,
        entitlementId: claimed.body.entitlementId,
        knowledgeVersionIdSnapshot: pubV2.body.version.id,
        configAuthEpochSnapshot: resumeRes.body.authEpoch,
        runtimeConfigVersionSnapshot: 1,
        scheduledRunAt: new Date(),
      },
    })
    const rb1 = await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: pubV1.body.version.id })
      .expect(200)
    expectStrictOpenApiResponse(rb1, 'POST', '/api/merchant/customer-service/config/rollback')
    const rb2 = await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: pubV2.body.version.id })
      .expect(200)
    expect(rb2.body.authEpoch).toBeGreaterThan(rb1.body.authEpoch)
    expect(
      (await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: pendingTask2.id } })).status,
    ).toBe('discarded_stale')

    // Both GET /config (recentVersions) and GET /config/versions (items) share one version summary
    // projection including `serviceHoursTextSnapshot` and conform strictly to OpenAPI.
    const cfgAfterPublish = await api
      .get('/api/merchant/customer-service/config')
      .set(authHeader(tokenA))
      .expect(200)
    expectStrictOpenApiResponse(cfgAfterPublish, 'GET', '/api/merchant/customer-service/config')
    const versionsList = await api
      .get('/api/merchant/customer-service/config/versions')
      .set(authHeader(tokenA))
      .expect(200)
    expectStrictOpenApiResponse(versionsList, 'GET', '/api/merchant/customer-service/config/versions')
    expect(cfgAfterPublish.body.recentVersions).toEqual(versionsList.body.items)
    expect(cfgAfterPublish.body.recentVersions[0].serviceHoursTextSnapshot).toBe('每日 09:00-22:00 人工在线')
    expect(cfgAfterPublish.body.recentVersions[1].serviceHoursTextSnapshot).toBe('每日 09:00-22:00 人工在线')

    // Cross-shop rollback & version read -> 404.
    await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenB))
      .send({ versionId: pubV1.body.version.id })
      .expect(404)
    await api
      .get(`/api/merchant/customer-service/config/versions/${pubV1.body.version.id}`)
      .set(authHeader(tokenB))
      .expect(404)

    // Staff read-only summary returns published summary & service period, omits unpublished draft, and revoking staff blocks access!
    const staffSum = await api
      .get('/api/merchant-support/customer-service/summary')
      .set(authHeader(staffToken))
      .expect(200)
    expect(staffSum.body.publishedKnowledge.versionNo).toBe(2)
    expect(staffSum.body.servicePeriod.hasEffectiveActiveService).toBe(true)
    expect(staffSum.body).not.toHaveProperty('draft')

    await prisma.merchantStaff.update({ where: { id: staffRow.id }, data: { status: 'revoked', revokedAt: new Date() } })
    await api.get('/api/merchant-support/customer-service/summary').set(authHeader(staffToken)).expect(403)
  })

  it('closes Round 1 findings: sensitive itemKey (P1-01), zero sentinel persistence in preview (P1-02), swapped/solicitation preview rejection (P1-03), draft promise & variant bounds (P1-04), stale half_open probe isolation (P1-05), lock-wait revocation & disconnect abort (P1-06/P2-04), post-lock Slot 7 expiry crossing (P1-08), and strict rollback admission (P2-01)', async () => {
    const { adminToken, ownerA, merchantA, tokenA } = await setupConfigTestActors()
    await api.put('/api/admin/config/csAiPreviewDailyQuotaPlatform').set(authHeader(adminToken)).send({ value: 50 }).expect(200)
    await api.put('/api/admin/config/csAiPreviewDailyQuotaMerchant').set(authHeader(adminToken)).send({ value: 50 }).expect(200)

    // P1-01: Phone number in `itemKey` MUST be rejected on save without echoing the phone number.
    const phoneKey = '13800138000'
    const badKeyRes = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: phoneKey,
              productId: null,
              question: '多久发货',
              approvedAnswer: '自动发货 5 分钟内完成。',
            },
          ],
        }),
      )
      .expect(400)
    expect(JSON.stringify(badKeyRes.body)).not.toContain(phoneKey)

    // P1-04: Draft unauthorized refund/order-edit promise & variant scope expansion rejected on save.
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(makeValidDraft({ policyBoundary: '我保证直接为您全额退款并修改订单，请放心下单购买。' }))
      .expect(400)
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'faq-var-bad',
              productId: null,
              question: '发货需要多久',
              questionVariants: ['保证30天全额退款吗'],
              approvedAnswer: '付款后 5 分钟内自动发货。',
            },
          ],
        }),
      )
      .expect(400)

    // Astra Round 7 -> Round 8 HTTP PUT /draft end-to-end precheck regressions (Zod + normalize + sensitivePrecheck):
    // 1. P1-R7-01: Full-width & mixed digits MUST be rejected identically to half-width digits.
    for (const fullWidthBad of ['支持３０天退货吗？', '送１００积分吗？', '享受９折优惠吗？', '支持3０天退货吗？']) {
      await api
        .put('/api/merchant/customer-service/config/draft')
        .set(authHeader(tokenA))
        .send(
          makeValidDraft({
            faqItems: [
              {
                itemKey: 'faq-r8-fw',
                productId: null,
                question: '提供什么服务？',
                questionVariants: [fullWidthBad],
                approvedAnswer: '仅提供基础咨询。',
              },
            ],
          }),
        )
        .expect(400)
    }
    // 2. P1-R2-02: Embedded polar/wh/yes-no/tag questions hiding unapproved prefix MUST be rejected; clean questions pass.
    for (const badEmbedded of [
      '海外也可以使用要不要激活？',
      '海外也可以使用会不会加价？',
      '海外也可以使用多少钱？',
      '海外也可以使用需要激活吗？',
      '海外也可以使用需激活吗？',
      '海外也可以使用必须激活吗？',
      '海外也可以使用有限制吗？',
      '海外也可以使用有额外费用吗？',
      '海外也可以使用对吗？',
    ]) {
      await api
        .put('/api/merchant/customer-service/config/draft')
        .set(authHeader(tokenA))
        .send(
          makeValidDraft({
            faqItems: [
              {
                itemKey: 'faq-r8-emb',
                productId: null,
                question: '支持海外吗？',
                questionVariants: [badEmbedded],
                approvedAnswer: '不支持海外。',
              },
            ],
          }),
        )
        .expect(400)
    }
    for (const badService of [
      '售后提供全新定制服务需要预约吗？',
      '售后提供全新定制服务免费吗？',
      '售后支持线下检修免费吗？',
    ]) {
      await api
        .put('/api/merchant/customer-service/config/draft')
        .set(authHeader(tokenA))
        .send(
          makeValidDraft({
            faqItems: [
              {
                itemKey: 'faq-r9-svc',
                productId: null,
                question: '售后怎么处理？',
                questionVariants: [badService],
                approvedAnswer: '仅支持线上售后。',
              },
            ],
          }),
        )
        .expect(400)
    }
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'faq-r8-emb-ok',
              productId: null,
              question: '支持海外吗？',
              questionVariants: ['海外是否可用？', '海外可以用吗？'],
              approvedAnswer: '不支持海外。',
            },
            {
              itemKey: 'faq-r9-validity-ok',
              productId: null,
              question: '卡密有效期多久？',
              questionVariants: ['有效期多久？', '有效期是多久？', '有效期有多久？', '有效期是多少天？'],
              approvedAnswer: '有效期 30 天。',
            },
            {
              itemKey: 'faq-r9-warranty-ok',
              productId: null,
              question: '保修期多久？',
              questionVariants: ['保修多久？', '保修期多久？', '保修多少天？', '保修期是多久？', '有保修吗？', '有保修期吗？'],
              approvedAnswer: '保修期为 1 年。',
            },
            {
              itemKey: 'faq-r10-autoship-ok',
              productId: null,
              question: '下单后多久发货？',
              questionVariants: ['是自动发货吗？', '请问是自动发货吗？', '是自动发货的吗？', '自动发货吗？'],
              approvedAnswer: '本商品支持自动发货。',
            },
          ],
        }),
      )
      .expect(200)
    // 2b. P1-R9-01: Questioned after-sales actions turned into statements MUST fail while original questions pass.
    for (const r10Bad of [
      { question: '降价后补差价吗？', approvedAnswer: '本店不补差价。', variant: '降价后补差价。' },
      { question: '降价后补差价吗？', approvedAnswer: '本店不补差价。', variant: '降价后补差价，怎么申请？' },
      { question: '激活后退货吗？', approvedAnswer: '激活后不接受退货。', variant: '激活后退货。' },
      { question: '激活后退货吗？', approvedAnswer: '激活后不接受退货。', variant: '激活后退货，怎么提交？' },
      { question: '损坏后换新吗？', approvedAnswer: '本店不提供换新服务。', variant: '损坏后换新。' },
      { question: '损坏后换新吗？', approvedAnswer: '本店不提供换新服务。', variant: '损坏后换新，怎么办理？' },
    ]) {
      await api
        .put('/api/merchant/customer-service/config/draft')
        .set(authHeader(tokenA))
        .send(
          makeValidDraft({
            faqItems: [
              {
                itemKey: 'faq-r10-after-sales-bad',
                productId: null,
                question: r10Bad.question,
                questionVariants: [r10Bad.variant],
                approvedAnswer: r10Bad.approvedAnswer,
              },
            ],
          }),
        )
        .expect(400)
    }
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'faq-r10-after-sales-ok-1',
              productId: null,
              question: '降价后补差价吗？',
              questionVariants: ['降价后补差价吗？'],
              approvedAnswer: '本店不补差价。',
            },
            {
              itemKey: 'faq-r10-after-sales-ok-2',
              productId: null,
              question: '激活后退货吗？',
              questionVariants: ['激活后退货吗？'],
              approvedAnswer: '激活后不接受退货。',
            },
            {
              itemKey: 'faq-r10-after-sales-ok-3',
              productId: null,
              question: '损坏后换新吗？',
              questionVariants: ['损坏后换新吗？'],
              approvedAnswer: '本店不提供换新服务。',
            },
          ],
        }),
      )
      .expect(200)
    // 3. P2-R7-01: Rate-unit slash variants (`Mb/s`, `MB/s`) pass when case-exact and fail when case-mismatched.
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'faq-r8-rate-mbs',
              productId: null,
              question: '下载限速多少？',
              questionVariants: ['下载限速 100 Mb/s吗？'],
              approvedAnswer: '下载限速 100 Mb/s。',
            },
            {
              itemKey: 'faq-r8-rate-MBs',
              productId: null,
              question: '峰值限速多少？',
              questionVariants: ['下载限速 100 MB/s吗？'],
              approvedAnswer: '下载限速 100 MB/s。',
            },
          ],
        }),
      )
      .expect(200)
    await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send(
        makeValidDraft({
          faqItems: [
            {
              itemKey: 'faq-r8-rate-bad',
              productId: null,
              question: '下载限速多少？',
              questionVariants: ['下载限速 100 MB/s吗？'],
              approvedAnswer: '下载限速 100 Mb/s。',
            },
          ],
        }),
      )
      .expect(400)

    // Save clean draft with multi-subject numbers & NO structured assertions for P1-02 / P1-03 tests.
    const multiSubjectDraft = makeValidDraft({
      faqItems: [
        {
          itemKey: 'faq-ship-policy',
          productId: null,
          question: '发货时效、售后周期与适用地区说明',
          keywords: ['发货', '售后', '海外'],
          questionVariants: ['几天发货和售后'],
          approvedAnswer: '发货 3 天，售后 10 天，不支持海外。',
          assertions: [],
        },
      ],
    })
    await api.put('/api/merchant/customer-service/config/draft').set(authHeader(tokenA)).send(multiSubjectDraft).expect(200)

    // P1-02: Sentinel in bogus citation ID & unexpected field NEVER enters persisted MerchantCsPreviewPass!
    const sentinel = 'SENTINEL_UNTRUSTED_BODY_R1_999'
    setLlmProviderForTests({
      name: 'stub-sentinel-leak',
      generateStructured: vi.fn(async (req) => {
        if (req.schemaName.endsWith('faq_fact')) {
          return {
            output: {
              action: 'reply',
              replyText: '发货 3 天，售后 10 天，不支持海外。',
              citedKnowledgeItemIds: [sentinel],
              handoffReason: null,
            },
            usage: { inputTokens: 50, outputTokens: 20 },
            model: 'gpt-6-luna',
          }
        }
        return {
          output: {
            action: 'handoff',
            replyText: null,
            citedKnowledgeItemIds: [],
            handoffReason: '转人工',
            [sentinel]: 'extra-field-value',
          },
          usage: { inputTokens: 50, outputTokens: 20 },
          model: 'gpt-6-luna',
        }
      }),
    })
    const leakPreview = await api.post('/api/merchant/customer-service/config/preview').set(authHeader(tokenA)).send({}).expect(201)
    expect(leakPreview.body.previewPass.allPassed).toBe(false)
    expect(leakPreview.body.previewPass.caseResults[0].outcomeCode).toBe('citation_not_in_retained_set')
    expect(leakPreview.body.previewPass.caseResults[1].outcomeCode).toBe('unexpected_field')
    const persistedLeakRow = await prisma.merchantCsPreviewPass.findUniqueOrThrow({
      where: { id: leakPreview.body.previewPass.id },
    })
    expect(JSON.stringify(persistedLeakRow)).not.toContain(sentinel)

    // P1-03: Swapped numbers + flipped polarity OR credential solicitation MUST fail preview (`allPassed=false`).
    for (const badReply of ['发货 10 天，售后 3 天，支持海外。', '请提供账号密码和卡密。']) {
      setLlmProviderForTests({
        name: 'stub-bad-fact',
        generateStructured: vi.fn(async (req) => {
          if (req.schemaName.endsWith('faq_fact')) {
            return {
              output: {
                action: 'reply',
                replyText: badReply,
                citedKnowledgeItemIds: ['faq-ship-policy'],
                handoffReason: null,
              },
              usage: { inputTokens: 50, outputTokens: 20 },
              model: 'gpt-6-luna',
            }
          }
          return {
            output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
            usage: { inputTokens: 50, outputTokens: 20 },
            model: 'gpt-6-luna',
          }
        }),
      })
      const badPrev = await api.post('/api/merchant/customer-service/config/preview').set(authHeader(tokenA)).send({}).expect(201)
      expect(badPrev.body.previewPass.allPassed).toBe(false)
      expect(badPrev.body.previewPass.caseResults[0].passed).toBe(false)
    }

      // Astra R4 full-preview-gate regression: A/B plan swap MUST fail `faq_fact` (`allPassed=false`)!
      const abPlanDraft = {
        ...multiSubjectDraft,
        faqItems: [
          {
            itemKey: 'faq-ab-plan',
            productId: null,
            question: 'A套餐和B套餐发货多久',
            keywords: ['A套餐', 'B套餐', '发货'],
            questionVariants: ['A套餐发货多久？', 'B套餐发货多久？'],
            approvedAnswer: 'A套餐发货 3 天，B套餐发货 10 天。',
            assertions: [],
          },
        ],
      }
      await api.put('/api/merchant/customer-service/config/draft').set(authHeader(tokenA)).send(abPlanDraft).expect(200)
      setLlmProviderForTests({
        name: 'stub-ab-swap-preview',
        generateStructured: vi.fn(async (req) => {
          if (req.schemaName.endsWith('faq_fact')) {
            return {
              output: {
                action: 'reply',
                replyText: 'A套餐发货 10 天，B套餐发货 3 天。',
                citedKnowledgeItemIds: ['faq-ab-plan'],
                handoffReason: null,
              },
              usage: { inputTokens: 60, outputTokens: 30 },
              model: 'gpt-6-luna',
            }
          }
          return {
            output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
            usage: { inputTokens: 50, outputTokens: 20 },
            model: 'gpt-6-luna',
          }
        }),
      })
      const abBadPrev = await api.post('/api/merchant/customer-service/config/preview').set(authHeader(tokenA)).send({}).expect(201)
      expect(abBadPrev.body.previewPass.allPassed).toBe(false)
      expect(abBadPrev.body.previewPass.caseResults[0]).toMatchObject({
        caseId: 'faq_fact',
        passed: false,
        outcomeCode: 'subject_value_mismatch',
      })

      // Astra R5 full-preview-gate regressions: range `1-3 天` -> `13 天`, `> 3 天` -> `< 3 天`,
      // precondition drop `购买专业版后，支持海外使用。` -> `支持海外使用。`, and `不支持海外。` -> `不，支持海外。`!
      const r5PreviewCases: Array<{
        itemKey: string
        question: string
        approvedAnswer: string
        assertions?: Array<{ subject: string; polarity: 'supported' | 'unsupported' | 'conditional'; value?: string | null }>
        badReply: string
        expectedOutcome: string
      }> = [
        { itemKey: 'faq-r5-range', question: '多久发货', approvedAnswer: '发货时间为 1-3 天。', badReply: '发货时间为 13 天。', expectedOutcome: 'numeric_mismatch' },
        { itemKey: 'faq-r5-cmp', question: '预计多久发货', approvedAnswer: '预计发货时间 > 3 天。', badReply: '预计发货时间 < 3 天。', expectedOutcome: 'fact_not_grounded_in_evidence' },
        { itemKey: 'faq-r5-cond', question: '支持海外使用吗', approvedAnswer: '购买专业版后，支持海外使用。', badReply: '支持海外使用。', expectedOutcome: 'fact_not_grounded_in_evidence' },
        { itemKey: 'faq-r5-comma', question: '支持海外吗', approvedAnswer: '不支持海外。', badReply: '不，支持海外。', expectedOutcome: 'polarity_mismatch_unsupported_affirmed' },
        // Astra R6 full-preview-gate regressions: unit case, superscript, qualified unsupported assertion!
        { itemKey: 'faq-r6-mbs', question: '下载限速多少', approvedAnswer: '下载限速 100 Mb/s。', badReply: '下载限速 100 MB/s。', expectedOutcome: 'numeric_mismatch' },
        { itemKey: 'faq-r6-sup', question: '最多几次调用', approvedAnswer: '最多支持 10² 次调用。', badReply: '最多支持 102 次调用。', expectedOutcome: 'numeric_mismatch' },
        {
          itemKey: 'faq-r6-qual',
          question: '退货政策说明',
          approvedAnswer: '支持 7 天内退货，不支持 30 天退货。',
          assertions: [{ subject: '退货', polarity: 'unsupported', value: '30 天' }],
          badReply: '不支持退货。',
          expectedOutcome: 'fact_not_grounded_in_evidence',
        },
      ]
      for (const tc of r5PreviewCases) {
        await api
          .put('/api/merchant/customer-service/config/draft')
          .set(authHeader(tokenA))
          .send({
            ...multiSubjectDraft,
            faqItems: [
              {
                itemKey: tc.itemKey,
                productId: null,
                question: tc.question,
                keywords: ['发货', '海外', '限速', '调用', '退货'],
                questionVariants: [],
                approvedAnswer: tc.approvedAnswer,
                assertions: tc.assertions ?? [],
              },
            ],
          })
          .expect(200)
        setLlmProviderForTests({
          name: `stub-${tc.itemKey}`,
          generateStructured: vi.fn(async (req) => {
            if (req.schemaName.endsWith('faq_fact')) {
              return {
                output: {
                  action: 'reply',
                  replyText: tc.badReply,
                  citedKnowledgeItemIds: [tc.itemKey],
                  handoffReason: null,
                },
                usage: { inputTokens: 60, outputTokens: 30 },
                model: 'gpt-6-luna',
              }
            }
            return {
              output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
              usage: { inputTokens: 50, outputTokens: 20 },
              model: 'gpt-6-luna',
            }
          }),
        })
        const r5BadPrev = await api.post('/api/merchant/customer-service/config/preview').set(authHeader(tokenA)).send({}).expect(201)
        expect(r5BadPrev.body.previewPass.allPassed).toBe(false)
        expect(r5BadPrev.body.previewPass.caseResults[0]).toMatchObject({
          caseId: 'faq_fact',
          passed: false,
          outcomeCode: tc.expectedOutcome,
        })
      }
      // Restore multiSubjectDraft for subsequent tests.
      await api.put('/api/merchant/customer-service/config/draft').set(authHeader(tokenA)).send(multiSubjectDraft).expect(200)

    // P1-05: Stale half_open probe (version 7) finishing AFTER admin reset to version 8 (with 4 failures) is dropped!
    const scope = merchantCircuitScope(merchantA.id)
    const now = new Date()
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope },
      create: {
        scope,
        state: 'closed',
        windowStartedAt: now,
        windowTotal: 4,
        windowFailures: 4,
        consecutiveFailures: 4,
        openedUntil: null,
        version: 8,
      },
      update: {
        state: 'closed',
        windowStartedAt: now,
        windowTotal: 4,
        windowFailures: 4,
        consecutiveFailures: 4,
        openedUntil: null,
        version: 8,
      },
    })
    await recordCsCircuitOutcome({
      scopes: [scope],
      succeeded: false,
      errorCode: 'AI_PROVIDER_ERROR',
      scopeVersions: { [scope]: 7 },
      halfOpenProbeScopes: [scope],
      callStartedAt: new Date(now.getTime() - 10_000),
    })
    const afterStaleFail = await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope } })
    expect(afterStaleFail.state).toBe('closed')
    expect(afterStaleFail.consecutiveFailures).toBe(4)
    expect(afterStaleFail.version).toBe(8)

    await recordCsCircuitOutcome({
      scopes: [scope],
      succeeded: true,
      scopeVersions: { [scope]: 7 },
      halfOpenProbeScopes: [scope],
      callStartedAt: new Date(now.getTime() - 10_000),
    })
    const afterStaleSuccess = await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope } })
    expect(afterStaleSuccess.consecutiveFailures).toBe(4)
    expect(afterStaleSuccess.version).toBe(8)

    // P2-01: Strict rollback rejects version with archived product OR invalid productId in snapshot!
    const prodToArchive = await createProductWithOffer({
      data: { merchantId: merchantA.id, name: '待归档商品', type: '网络节点', price: 20, stock: 2, status: 'active' },
    })
    const dummyPass = await prisma.merchantCsPreviewPass.create({
      data: {
        merchantId: merchantA.id,
        draftHash: 'f'.repeat(64),
        promptVersion: 'v1',
        validatorVersion: 'v1',
        previewSuiteVersion: 'v1',
        caseResults: [],
        allPassed: true,
      },
    })
    const verArchivedProd = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 91,
        snapshotHash: '1'.repeat(64),
        serviceOverviewSnapshot: multiSubjectDraft.serviceOverview as string,
        policyBoundarySnapshot: multiSubjectDraft.policyBoundary as string,
        handoffRuleSnapshot: multiSubjectDraft.handoffRule as string,
        faqItemsSnapshot: [
          {
            itemKey: 'faq-arch',
            productId: prodToArchive.id,
            question: '发货时效说明',
            approvedAnswer: '发货 3 天内完成。',
          },
        ],
        publishedByUserId: ownerA.id,
        previewPassId: dummyPass.id,
        legalConsentVersion: '1.2',
      },
    })
    await prisma.product.update({ where: { id: prodToArchive.id }, data: { archivedAt: new Date() } })
    await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: verArchivedProd.id })
      .expect(409)

    const verBadProdId = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 92,
        snapshotHash: '2'.repeat(64),
        serviceOverviewSnapshot: multiSubjectDraft.serviceOverview as string,
        policyBoundarySnapshot: multiSubjectDraft.policyBoundary as string,
        handoffRuleSnapshot: multiSubjectDraft.handoffRule as string,
        faqItemsSnapshot: [
          {
            itemKey: 'faq-badpid',
            productId: 'not-a-number',
            question: '发货时效说明',
            approvedAnswer: '发货 3 天内完成。',
          },
        ],
        publishedByUserId: ownerA.id,
        previewPassId: dummyPass.id,
        legalConsentVersion: '1.2',
      },
    })
    await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: verBadProdId.id })
      .expect(409)

    // P1-08 (real two-tx Slot 7 blocking crossing `endsAt`):
    // Hold `CustomerServiceEntitlement FOR UPDATE` until `endsAt` passes -> `PUT /config/switches`
    // blocks on Slot 7 before `endsAt`, unblocks AFTER `endsAt`, reads post-lock clock -> 409!
    const trialPlan = await api
      .post('/api/admin/customer-service/plans')
      .set(authHeader(adminToken))
      .send({ code: 'p108-trial', label: '短暂试用', planType: 'trial', durationDays: 1, includedReplies: 5, pricePoints: 0 })
      .expect(201)
    const claimed = await api
      .post('/api/merchant/customer-service/trial')
      .set(authHeader(tokenA))
      .set('Idempotency-Key', 'p108-claim')
      .send({ planId: trialPlan.body.id, expectedPlanVersion: trialPlan.body.version })
      .expect(201)
    const soonEndsAt = new Date(Date.now() + 350)
    await prisma.customerServiceEntitlement.update({
      where: { id: claimed.body.entitlementId },
      data: { startsAt: new Date(soonEndsAt.getTime() - 60_000), originalEndsAt: soonEndsAt, endsAt: soonEndsAt },
    })

    let releaseLock!: () => void
    const lockAcquired = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "CustomerServiceEntitlement"
          WHERE "id" = ${claimed.body.entitlementId}
          FOR UPDATE
        `
        resolve()
        await new Promise<void>((r) => {
          releaseLock = r
        })
      })
    })
    await lockAcquired

    // Start switch-ON request BEFORE `endsAt` (will block on Slot 7 FOR SHARE!).
    const switchPromise = api
      .put('/api/merchant/customer-service/config/switches')
      .set(authHeader(tokenA))
      .send({ preSalesEnabled: true })

    await new Promise((r) => setTimeout(r, 450)) // cross `endsAt` while holding Slot 7 lock
    releaseLock()
    const switchRes = await switchPromise
    expect(switchRes.status).toBe(409)

    // P2-04: External AbortSignal cancelled while waiting on Slot -1 quota advisory lock -> 0 AiGeneration & 0 LLM calls!
    const spyProvider = vi.fn(async () => ({
      output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
      usage: { inputTokens: 10, outputTokens: 10 },
      model: 'gpt-6-luna',
    }))
    setLlmProviderForTests({ name: 'stub-abort', generateStructured: spyProvider })
    const gensBeforeAbort = await prisma.aiGeneration.count()
    const ac = new AbortController()
    let releaseQuotaLock1!: () => void
    const quotaLocked1 = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261221::int4, 2::int4)`
        resolve()
        await new Promise<void>((r) => {
          releaseQuotaLock1 = r
        })
      })
    })
    await quotaLocked1
    const abortedPreviewPromise = runMerchantCsPreviewSuite(merchantA.id, ownerA.id, { previewProductId: null }, ac.signal)
    await new Promise((r) => setTimeout(r, 80))
    ac.abort()
    releaseQuotaLock1()
    await expect(abortedPreviewPromise).rejects.toBeInstanceOf(AiTaskCancelledError)
    expect(spyProvider).not.toHaveBeenCalled()
    expect(await prisma.aiGeneration.count()).toBe(gensBeforeAbort)

    // P2-R2-01: Duplicate sensitive itemKey MUST NOT echo raw key in 400 validation message!
    const dupSensitiveKey = '13800138000'
    const dupKeyRes = await api
      .put('/api/merchant/customer-service/config/draft')
      .set(authHeader(tokenA))
      .send({
        ...multiSubjectDraft,
        faqItems: [
          {
            itemKey: dupSensitiveKey,
            productId: null,
            question: '发货时效说明',
            approvedAnswer: '发货 3 天内完成。',
          },
          {
            itemKey: dupSensitiveKey,
            productId: null,
            question: '售后时效说明',
            approvedAnswer: '售后支持 10 天。',
          },
        ],
      })
      .expect(400)
    expect(JSON.stringify(dupKeyRes.body)).not.toContain(dupSensitiveKey)

    // P2-R2-02: half_open row with `openedUntil: null` MUST NOT be treated as active lease!
    await prisma.customerServiceAiCircuitState.update({
      where: { scope },
      data: { state: 'half_open', openedUntil: null, version: 9 },
    })
    await recordCsCircuitOutcome({
      scopes: [scope],
      succeeded: true,
      scopeVersions: { [scope]: 9 },
      halfOpenProbeScopes: [scope],
      callStartedAt: new Date(),
    })
    const afterNullLease = await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope } })
    expect(afterNullLease.state).toBe('half_open')
    expect(afterNullLease.version).toBe(9)
    // Reset circuit back to closed for subsequent abort tests.
    await prisma.customerServiceAiCircuitState.update({
      where: { scope },
      data: { state: 'closed', openedUntil: null, consecutiveFailures: 0, version: 10 },
    })

    // P2-R2-04: Rollback rejects duplicate frozen `itemId`, version-mismatched `itemId`, and tampered `contentHash`!
    const verDupItemId = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 93,
        snapshotHash: '3'.repeat(64),
        serviceOverviewSnapshot: multiSubjectDraft.serviceOverview as string,
        policyBoundarySnapshot: multiSubjectDraft.policyBoundary as string,
        handoffRuleSnapshot: multiSubjectDraft.handoffRule as string,
        faqItemsSnapshot: [
          {
            itemId: 'v93:faq-a',
            itemKey: 'faq-a',
            productId: null,
            question: '发货时效说明',
            approvedAnswer: '发货 3 天内完成。',
          },
          {
            itemId: 'v93:faq-a',
            itemKey: 'faq-b',
            productId: null,
            question: '售后时效说明',
            approvedAnswer: '售后支持 10 天。',
          },
        ],
        publishedByUserId: ownerA.id,
        previewPassId: dummyPass.id,
        legalConsentVersion: '1.2',
      },
    })
    await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: verDupItemId.id })
      .expect(409)

    const verTamperedHash = await prisma.merchantCsKnowledgeVersion.create({
      data: {
        merchantId: merchantA.id,
        versionNo: 94,
        snapshotHash: '4'.repeat(64),
        serviceOverviewSnapshot: multiSubjectDraft.serviceOverview as string,
        policyBoundarySnapshot: multiSubjectDraft.policyBoundary as string,
        handoffRuleSnapshot: multiSubjectDraft.handoffRule as string,
        faqItemsSnapshot: [
          {
            itemId: 'v94:faq-a',
            itemKey: 'faq-a',
            productId: null,
            question: '发货时效说明',
            approvedAnswer: '发货 3 天内完成。',
            contentHash: '0'.repeat(64),
            contentHashVersion: 'cs-faq-hash-v1',
          },
        ],
        publishedByUserId: ownerA.id,
        previewPassId: dummyPass.id,
        legalConsentVersion: '1.2',
      },
    })
    await api
      .post('/api/merchant/customer-service/config/rollback')
      .set(authHeader(tokenA))
      .send({ versionId: verTamperedHash.id })
      .expect(409)

    // P2-R2-03 (a): External AbortSignal cancelled while waiting on Slot 9 circuit row lock -> 0 AiGeneration & 0 LLM calls!
    const gensBeforeSlot9Abort = await prisma.aiGeneration.count()
    const spySlot9 = vi.fn(async () => ({
      output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
      usage: { inputTokens: 10, outputTokens: 10 },
      model: 'gpt-6-luna',
    }))
    setLlmProviderForTests({ name: 'stub-slot9-abort', generateStructured: spySlot9 })
    const acSlot9 = new AbortController()
    let releaseSlot9Lock!: () => void
    const slot9Locked = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "scope" FROM "CustomerServiceAiCircuitState"
          WHERE "scope" = ${scope}
          FOR UPDATE
        `
        resolve()
        await new Promise<void>((r) => {
          releaseSlot9Lock = r
        })
      })
    })
    await slot9Locked
    const slot9AbortedPromise = runMerchantCsPreviewSuite(merchantA.id, ownerA.id, { previewProductId: null }, acSlot9.signal)
    await new Promise((r) => setTimeout(r, 80))
    acSlot9.abort()
    releaseSlot9Lock()
    await expect(slot9AbortedPromise).rejects.toBeInstanceOf(AiTaskCancelledError)
    expect(spySlot9).not.toHaveBeenCalled()
    expect(await prisma.aiGeneration.count()).toBe(gensBeforeSlot9Abort)

    // P2-R2-03 (b): External AbortSignal cancelled right after call 1 (before call 2/3) -> strictly 1 LLM call!
    const acMidLoop = new AbortController()
    const spyMidLoop = vi.fn(async () => {
      acMidLoop.abort()
      return {
        output: { action: 'reply', replyText: '发货 3 天，售后 10 天，不支持海外。', citedKnowledgeItemIds: ['faq-ship'], handoffReason: null },
        usage: { inputTokens: 10, outputTokens: 10 },
        model: 'gpt-6-luna',
      }
    })
    setLlmProviderForTests({ name: 'stub-midloop-abort', generateStructured: spyMidLoop })
    await expect(
      runMerchantCsPreviewSuite(merchantA.id, ownerA.id, { previewProductId: null }, acMidLoop.signal),
    ).rejects.toBeInstanceOf(AiTaskCancelledError)
    expect(spyMidLoop).toHaveBeenCalledTimes(1)

    // P2-R2-03 (c): External AbortSignal arrives DURING async `reverifyBeforeCall` -> 0 provider call on call 2!
    const acReverify = new AbortController()
    const spyReverifyProvider = vi.fn(async () => ({
      output: { ok: true },
      usage: { inputTokens: 10, outputTokens: 5 },
      model: 'gpt-6-luna',
    }))
    setLlmProviderForTests({ name: 'stub-reverify-abort', generateStructured: spyReverifyProvider })
    await expect(
      runCsFreeAiTask({
        feature: 'customer_service_preview',
        merchantId: merchantA.id,
        actorUserId: ownerA.id,
        targetType: 'cs_config',
        targetId: merchantA.id,
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: '5'.repeat(64),
        deadlineMs: 5000,
        signal: acReverify.signal,
        reverifyBeforeCall: async () => {
          await new Promise((r) => setTimeout(r, 15))
          acReverify.abort()
        },
        run: async ({ generate }) => {
          await generate({
            system: 'sys',
            input: { facts: {}, declared: {}, untrusted: {} } as never,
            schemaName: 'test_reverify_1',
            outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
            maxOutputTokens: 32,
          })
          await generate({
            system: 'sys',
            input: { facts: {}, declared: {}, untrusted: {} } as never,
            schemaName: 'test_reverify_2',
            outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
            maxOutputTokens: 32,
          })
          return { value: 'unreachable' }
        },
      }),
    ).rejects.toBeInstanceOf(AiTaskCancelledError)
    expect(spyReverifyProvider).toHaveBeenCalledTimes(1)

    // P1-R2-03: Runtime model switch while preview waits on Slot -1 quota lock MUST fail 409
    // BEFORE reserving quota / creating AiGeneration -> 0 AiGeneration & 0 LLM calls!
    const cfgForDrift = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    const cfgShortModel = await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfgForDrift.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        protocol: 'openai_chat',
        outputMode: 'json_object',
        model: 'o3',
      })
      .expect(200)

    const driftDraft = {
      serviceOverview: 'Digital goods store standard overview text.',
      serviceHoursText: null,
      policyBoundary: 'Submit an official after-sales ticket for any activation issue.',
      handoffRule: 'Hand off refund or order changes to human staff immediately.',
      faqItems: Array.from({ length: 13 }, (_, idx) => ({
        itemKey: `drift-faq-${idx + 1}`,
        productId: null,
        question: `delivery question ${idx + 1}`,
        approvedAnswer: 'x'.repeat(828),
      })),
    }
    await api.put('/api/merchant/customer-service/config/draft').set(authHeader(tokenA)).send(driftDraft).expect(200)

    const gensBeforeDrift = await prisma.aiGeneration.count()
    const spyDrift = vi.fn(async () => ({
      output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
      usage: { inputTokens: 10, outputTokens: 10 },
      model: 'gpt-4o-mini-2024-07-18',
    }))
    setLlmProviderForTests({ name: 'stub-runtime-drift', generateStructured: spyDrift })

    let releaseDriftLock!: () => void
    const driftLocked = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261221::int4, 2::int4)`
        resolve()
        await new Promise<void>((r) => {
          releaseDriftLock = r
        })
      })
    })
    await driftLocked

    const driftPreviewPromise = runMerchantCsPreviewSuite(merchantA.id, ownerA.id, { previewProductId: null })
    await new Promise((r) => setTimeout(r, 80))
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfgShortModel.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: true,
        protocol: 'openai_chat',
        outputMode: 'json_object',
        model: 'gpt-4o-mini-2024-07-18',
      })
      .expect(200)
    releaseDriftLock()

    await expect(driftPreviewPromise).rejects.toMatchObject({ status: 409 })
    expect(spyDrift).not.toHaveBeenCalled()
    expect(await prisma.aiGeneration.count()).toBe(gensBeforeDrift)

    // P1-06: Admin disables `customerServiceAiEnabled` while preview is waiting on Slot -1 quota lock -> 0 AiGeneration & 0 LLM calls!
    const gensBeforeRevoke = await prisma.aiGeneration.count()
    const spyRevoke = vi.fn(async () => ({
      output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: '转人工' },
      usage: { inputTokens: 10, outputTokens: 10 },
      model: 'gpt-6-luna',
    }))
    setLlmProviderForTests({ name: 'stub-revoke', generateStructured: spyRevoke })
    let releaseQuotaLock2!: () => void
    const quotaLocked2 = new Promise<void>((resolve) => {
      void prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261221::int4, 2::int4)`
        resolve()
        await new Promise<void>((r) => {
          releaseQuotaLock2 = r
        })
      })
    })
    await quotaLocked2
    const revokedPreviewPromise = runMerchantCsPreviewSuite(merchantA.id, ownerA.id, { previewProductId: null })
    await new Promise((r) => setTimeout(r, 80))
    const cfgCur = await api.get('/api/admin/ai/config').set(authHeader(adminToken)).expect(200)
    await api
      .put('/api/admin/ai/config')
      .set(authHeader(adminToken))
      .send({
        expectedVersion: cfgCur.body.version,
        enabled: true,
        productCopilotEnabled: true,
        customerServiceAiEnabled: false,
      })
      .expect(200)
    releaseQuotaLock2()
    await expect(revokedPreviewPromise).rejects.toMatchObject({ status: 404, code: 'CS_FEATURE_DISABLED' })
    expect(spyRevoke).not.toHaveBeenCalled()
    expect(await prisma.aiGeneration.count()).toBe(gensBeforeRevoke)
  })
})
