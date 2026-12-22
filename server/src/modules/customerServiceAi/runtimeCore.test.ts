import { afterEach, describe, expect, it } from 'vitest'
import { config } from '../../config/index.js'
import {
  AgentPolicyViolationError,
  createAgentToolRegistry,
  type AgentReadOnlyToolDefinition,
} from '../../lib/ai/agent/index.js'
import {
  AI_ERROR_RATE_PROMQL,
  csAiBurnBreakerTripsTotal,
  csAiContextEstimatedTokens,
  csAiGuardRejectionsTotal,
  csAiSuppressionsTotal,
  csAiUsageMissingTotal,
  evaluateCrossReplicaAiErrorRate,
} from '../../lib/ai/metrics.js'
import { resolveTrustedModelContextWindowTokens } from '../../lib/ai/modelWindows.js'
import {
  aiCustomerServiceConfigReady,
  aiCustomerServiceEnabled,
  aiCustomerServiceModelSupported,
  resolveAiRuntimeConfig,
} from '../../lib/ai/runtimeConfig.js'
import {
  refreshCsAiQueueMetricsForScrape,
  resetCsAiQueueMetricsScrapeStateForTests,
} from '../../lib/csAiQueueMetrics.js'
import {
  csAiQueueBacklog,
  csAiQueueOldestDueAgeSeconds,
  csAiQueueSnapshotTimestampSeconds,
  csAiQueueWaitSeconds,
  csAiWorkerExpected,
  csAiWorkerHeartbeatTimestampSeconds,
  csAiWorkerInflight,
} from '../../lib/metrics.js'
import { CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT } from '../legal/documents.js'
import type { PublishedKnowledgeSnapshot } from '../merchantCustomerService/readPublishedKnowledge.js'
import { runCustomerServiceOfflineEval } from '../../scripts/ai-eval-customer-service.js'
import { LinearCsPipelineOrchestrator } from './linearCsPipeline.js'
import { scanUntruncatedOutboundTexts } from './outboundScanner.js'
import { buildRuntimeAiContext } from './projectionAiContext.js'
import { evaluateDeterministicSuppression } from './suppression.js'
import { validateRuntimeCsOutput } from './validator.js'

const origHardDisabled = config.ai.outboundHardDisabled
const origEnvHardDisabled = process.env.AI_OUTBOUND_HARD_DISABLED

afterEach(() => {
  config.ai.outboundHardDisabled = origHardDisabled
  if (origEnvHardDisabled === undefined) {
    delete process.env.AI_OUTBOUND_HARD_DISABLED
  } else {
    process.env.AI_OUTBOUND_HARD_DISABLED = origEnvHardDisabled
  }
})

const SAMPLE_KNOWLEDGE: PublishedKnowledgeSnapshot = {
  knowledgeVersionId: 10,
  merchantId: 7,
  versionNo: 2,
  snapshotHash: 'a'.repeat(64),
  serviceOverview: '提供标准数字商品激活码与使用指引。',
  serviceHoursText: '每日 09:00-22:00',
  policyBoundary: '按商品说明提供技术支持；卡密失效或异常请走售后审核。',
  handoffRule: '涉及退款、改单或超范围问题转人工。',
  publishedAt: new Date('2026-12-10T00:00:00.000Z'),
  legalConsentVersion: '1.2',
  faqItems: [
    {
      itemId: 'v2:faq-region',
      itemKey: 'faq-region',
      productId: null,
      question: '支持海外地区使用吗？',
      keywords: ['SECRET_KW_NEVER_IN_PROMPT', '海外'],
      questionVariants: ['SECRET_VARIANT_NEVER_IN_PROMPT', '国外能用吗'],
      approvedAnswer: '仅限中国大陆使用，不支持海外地区直接登录。',
      assertions: [
        { subject: '中国大陆', polarity: 'supported', value: null },
        { subject: '海外', polarity: 'unsupported', value: null },
      ],
      contentHash: '1'.repeat(64),
      contentHashVersion: 'v1',
    },
    {
      itemId: 'v2:faq-speed',
      itemKey: 'faq-speed',
      productId: 55,
      question: '发货速度和售后周期是多久？',
      keywords: ['发货', '售后'],
      questionVariants: ['多久发货'],
      approvedAnswer: '发货周期 10 分钟内自动交付，售后周期 3 天。',
      assertions: [
        { subject: '发货周期', polarity: 'supported', value: '10分钟' },
        { subject: '售后周期', polarity: 'supported', value: '3天' },
      ],
      contentHash: '2'.repeat(64),
      contentHashVersion: 'v1',
    },
    {
      itemId: 'v2:faq-other-product',
      itemKey: 'faq-other-product',
      productId: 99,
      question: '其他商品 99 专属问答',
      keywords: ['发货', '海外'],
      questionVariants: ['专属问答'],
      approvedAnswer: '这是商品 99 的专属回答。',
      assertions: [],
      contentHash: '3'.repeat(64),
      contentHashVersion: 'v1',
    },
  ],
}

describe('LinearCsPipelineOrchestrator startup guards (P0-12 / S-0)', () => {
  it('accepts default Tool-L0 empty registry and rejects any non-empty tools, rolling summary, or long-term memory', () => {
    const ok = new LinearCsPipelineOrchestrator()
    expect(ok.metadata.toolRegistry.mode).toBe('none')
    expect(ok.metadata.toolRegistry.tools).toHaveLength(0)

    const readTool: AgentReadOnlyToolDefinition = {
      name: 'lookup_catalog',
      version: '1.0',
      tier: 'Tool-L1',
      sideEffect: 'none',
      readDomain: 'catalog_public',
      allowedRoles: ['buyer'],
      idempotencyDomain: 'catalog',
      auditPolicy: { recordLatency: true, recordControlledDigest: true, persistPlaintext: false },
      dualProjection: {
        observationSchemaId: 'cs.catalog.obs.v1',
        evidenceCardSchemaId: 'cs.catalog.card.v1',
        stripsSecretFields: true,
      },
      description: 'Read catalog item',
    }
    const nonEmpty = createAgentToolRegistry('read_only', [readTool])
    expect(() => new LinearCsPipelineOrchestrator({ toolRegistry: nonEmpty })).toThrow(AgentPolicyViolationError)

    expect(
      () => new LinearCsPipelineOrchestrator({ memoryFlags: { rollingSummaryEnabled: true } }),
    ).toThrow(/rolling summary/i)
    expect(
      () => new LinearCsPipelineOrchestrator({ memoryFlags: { ephemeralSummaryEnabled: true } }),
    ).toThrow(/rolling summary/i)
    expect(
      () => new LinearCsPipelineOrchestrator({ memoryFlags: { longTermMemoryReadEnabled: true } }),
    ).toThrow(/long-term memory/i)
    expect(
      () => new LinearCsPipelineOrchestrator({ memoryFlags: { longTermMemoryWriteEnabled: true } }),
    ).toThrow(/long-term memory/i)
  })
})

describe('evaluateDeterministicSuppression (SPEC-A2 / P1-06)', () => {
  const now = new Date('2026-12-21T10:00:00.000Z')

  it('does NOT suppress merged burst containing greeting + substantive question', () => {
    const res = evaluateDeterministicSuppression({
      burstMessages: [
        { id: 1, body: '在吗', createdAt: new Date(now.getTime() - 2_000) },
        { id: 2, body: '怎么激活月卡？', createdAt: now },
      ],
      priorSegmentBuyerMessages: [],
      latestNonBuyerPublicMessage: null,
      now,
    })
    expect(res).toEqual({ decision: 'pass' })
  })

  it('suppresses pure greetings and short-window duplicates while excluding negative terms, clarify answers, codes, and post-AI repeats', () => {
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 1, body: '在吗？', createdAt: now }],
        priorSegmentBuyerMessages: [],
        latestNonBuyerPublicMessage: null,
        now,
      }),
    ).toEqual({ decision: 'suppress', reason: 'suppressed_meaningless' })

    // Negative / after-sales term NEVER suppressed:
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 2, body: '不行，报错了', createdAt: now }],
        priorSegmentBuyerMessages: [],
        latestNonBuyerPublicMessage: null,
        now,
      }),
    ).toEqual({ decision: 'pass' })

    // Short answer right after AI clarify NEVER suppressed:
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 3, body: '苹果', createdAt: now }],
        priorSegmentBuyerMessages: [],
        latestNonBuyerPublicMessage: { id: 2, senderType: 'ai', citedKnowledgeItemIds: [] },
        now,
      }),
    ).toEqual({ decision: 'pass' })

    // Error code / SKU NEVER suppressed:
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 4, body: 'ERR-502', createdAt: now }],
        priorSegmentBuyerMessages: [],
        latestNonBuyerPublicMessage: null,
        now,
      }),
    ).toEqual({ decision: 'pass' })

    // Repeat of substantive question right after AI reply -> handoff directly (never template dismiss):
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 5, body: '支持海外地区登录使用吗', createdAt: now }],
        priorSegmentBuyerMessages: [
          { id: 1, body: '支持海外地区登录使用吗？', createdAt: new Date(now.getTime() - 30_000) },
        ],
        latestNonBuyerPublicMessage: { id: 3, senderType: 'ai', citedKnowledgeItemIds: ['v2:faq-region'] },
        now,
      }),
    ).toEqual({ decision: 'repeat_after_ai_handoff' })

    // P1-08: Repeating error-code, negative/card-code, or short (<4 char) question right after cited AI reply -> handoff!
    for (const repeatedQ of ['E404怎么处理', '卡密怎么使用', '能用吗']) {
      expect(
        evaluateDeterministicSuppression({
          burstMessages: [{ id: 5, body: repeatedQ, createdAt: now }],
          priorSegmentBuyerMessages: [
            { id: 1, body: repeatedQ, createdAt: new Date(now.getTime() - 15_000) },
          ],
          latestNonBuyerPublicMessage: { id: 3, senderType: 'ai', citedKnowledgeItemIds: ['v2:faq-region'] },
          now,
        }),
      ).toEqual({ decision: 'repeat_after_ai_handoff' })
    }

    // Short-window duplicate spam without prior AI reply -> suppressed_duplicate:
    expect(
      evaluateDeterministicSuppression({
        burstMessages: [{ id: 6, body: '支持苹果电脑吗', createdAt: now }],
        priorSegmentBuyerMessages: [
          { id: 4, body: '支持苹果电脑吗？', createdAt: new Date(now.getTime() - 20_000) },
        ],
        latestNonBuyerPublicMessage: null,
        now,
      }),
    ).toEqual({ decision: 'suppress', reason: 'suppressed_duplicate' })
  })
})

describe('scanUntruncatedOutboundTexts & buildRuntimeAiContext (P0-04 / AI-R13 / P1-06)', () => {
  it('catches order card secrets pasted PAST the 2,000-char trigger truncation boundary and returns boolean verdict only', () => {
    const secret = 'REAL-CARD-SECRET-9988-7766'
    const longMsg = `${'常规咨询说明'.repeat(420)} ${secret}`
    expect(longMsg.length).toBeGreaterThan(2_000)

    const verdict = scanUntruncatedOutboundTexts({
      texts: [longMsg],
      secretLiterals: [secret],
    })
    expect(verdict).toEqual({ allowed: false, rejectionKind: 'sensitive_order_secret' })
    expect(JSON.stringify(verdict)).not.toContain(secret)

    // P0-01: Short known order secrets (4-char delivery code `Z7Q4`, 2-char form answer `小明`, 1-char code `7`)
    // MUST NEVER be dropped by generic 4/6-char thresholds in Stage 1 or Stage 2!
    expect(
      scanUntruncatedOutboundTexts({
        texts: ['我收到的激活码 Z7Q4 提示无效'],
        exactSecrets: ['Z7Q4'],
      }),
    ).toEqual({ allowed: false, rejectionKind: 'sensitive_order_secret' })
    expect(
      scanUntruncatedOutboundTexts({
        texts: ['下单表单姓名填的是小明，能帮忙核对吗'],
        exactSecrets: ['小明'],
      }),
    ).toEqual({ allowed: false, rejectionKind: 'sensitive_order_secret' })
    expect(
      scanUntruncatedOutboundTexts({
        texts: [JSON.stringify({ input: JSON.stringify({ untrusted: { triggerMessage: '表单值小明报错' } }) })],
        exactSecrets: ['小明'],
        isSerializedWirePayload: true,
      }),
    ).toEqual({ allowed: false, rejectionKind: 'sensitive_order_secret' })

    // P0-R2-01: JSON-escaped quotes and backslashes (`Q"7K`, `Q\7K`) inside serialized Stage 2 wire JSON
    // (including nested `input` JSON string & FAQ assertions) MUST be decoded and caught!
    for (const escapedSecret of ['Q"7K', 'Q\\7K']) {
      const nestedWire = JSON.stringify({
        input: JSON.stringify({
          declared: {
            faqItems: [{ assertions: [{ subject: '激活凭证', polarity: 'supported', value: escapedSecret }] }],
          },
        }),
      })
      expect(nestedWire).not.toContain(escapedSecret) // escaped inside JSON wire body
      expect(
        scanUntruncatedOutboundTexts({
          texts: [nestedWire],
          exactSecrets: [escapedSecret],
          isSerializedWirePayload: true,
        }),
      ).toEqual({ allowed: false, rejectionKind: 'sensitive_order_secret' })
    }
  })

  it('strips keywords/questionVariants, filters undisclosed history, isolates products, caps turns at 12, and enforces AI-R13 hard caps', () => {
    const afterEff = new Date(CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime() + 60_000)
    const beforeEff = new Date(CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime() - 60_000)

    const history = [
      { id: 1, role: 'buyer' as const, body: 'UNDISCLOSED_BEFORE_EFFECTIVE', aiDisclosureVersion: '1.2', createdAt: beforeEff },
      { id: 2, role: 'buyer' as const, body: 'UNDISCLOSED_NULL_VERSION', aiDisclosureVersion: null, createdAt: afterEff },
      ...Array.from({ length: 14 }, (_, idx) => ({
        id: 10 + idx,
        role: idx === 1 ? ('prior_ai_unverified' as const) : ('buyer' as const),
        body: `DISCLOSED_TURN_${idx + 1}`,
        aiDisclosureVersion: idx === 1 ? null : '1.2',
        createdAt: new Date(afterEff.getTime() + idx * 1_000),
      })),
    ]

    const built = buildRuntimeAiContext({
      channel: 'pre_sales',
      shopName: '测试好店',
      currentProductId: 55,
      currentProductName: '季卡 A 套餐',
      orderStatus: null,
      deliveryMode: null,
      receptionStatus: 'ai_replied',
      clarifyAllowed: true,
      knowledge: SAMPLE_KNOWLEDGE,
      triggerMessage: '发货速度和海外地区',
      priorHistoryCandidates: history,
      wireTarget: {
        protocol: 'openai_responses',
        settings: { outputMode: 'json_schema', reasoningMode: 'none' },
        model: 'gpt-4o-mini',
        schemaName: 'customer_service_reply',
        modelContextWindowTokens: resolveTrustedModelContextWindowTokens(
          'openai_responses',
          'https://api.openai.com/v1',
          'gpt-4o-mini',
        ),
      },
    })

    expect(built.exceedsHardCap).toBe(false)
    expect(built.modelWindowUnknown).toBe(false)
    // P2-01: Short product name preserved intact (NOT wiped by `.slice(120)`!).
    expect(built.safeInput.untrusted.productName).toBe('季卡 A 套餐')
    expect(built.serializedWireBody).not.toContain('SECRET_KW_NEVER_IN_PROMPT')
    expect(built.serializedWireBody).not.toContain('SECRET_VARIANT_NEVER_IN_PROMPT')
    expect(built.serializedWireBody).not.toContain('UNDISCLOSED_BEFORE_EFFECTIVE')
    expect(built.serializedWireBody).not.toContain('UNDISCLOSED_NULL_VERSION')
    expect(built.serializedWireBody).not.toContain('v2:faq-other-product')
    expect(built.serializedWireBody).not.toContain('initialProductId')
    expect(built.serializedWireBody).not.toContain('orderStateDigest')
    expect(built.safeInput.untrusted.recentVerbatimTurns.length).toBeLessThanOrEqual(12)
    expect(built.safeInput.untrusted.droppedHistoricalTurns).toBeGreaterThanOrEqual(2)
    expect(built.safeInput.untrusted.truncated).toBe(true)
    expect(built.retainedKnowledgeItemIds).toContain('v2:faq-region')
    expect(built.retainedKnowledgeItemIds).toContain('v2:faq-speed')

    // P2-01: Product name > 120 chars keeps FIRST 120 chars (prefix), NOT tail!
    const longName = `前缀商品${'甲'.repeat(130)}尾部标记`
    const builtLongName = buildRuntimeAiContext({
      channel: 'pre_sales',
      shopName: '测试好店',
      currentProductId: 55,
      currentProductName: longName,
      orderStatus: null,
      deliveryMode: null,
      receptionStatus: 'unclaimed',
      clarifyAllowed: true,
      knowledge: SAMPLE_KNOWLEDGE,
      triggerMessage: '发货速度',
      priorHistoryCandidates: [],
      wireTarget: {
        protocol: 'openai_responses',
        settings: { outputMode: 'json_schema', reasoningMode: 'none' },
        model: 'gpt-4o-mini',
        schemaName: 'customer_service_reply',
        modelContextWindowTokens: resolveTrustedModelContextWindowTokens(
          'openai_responses',
          'https://api.openai.com/v1',
          'gpt-4o-mini',
        ),
      },
    })
    expect(builtLongName.safeInput.untrusted.productName).toBe(longName.slice(0, 120))
    expect(builtLongName.safeInput.untrusted.productName).not.toContain('尾部标记')

    // P1-02, P1-R2-02, P1-R3-02 & R01–R03: Unknown model / bogus namespace / arbitrary suffix /
    // invalid dates / cross-vendor combinations / unverified snapshots / relays / case mismatches
    // ALL fail closed (AI-R13)!
    for (const badModel of [
      'custom-unknown-gateway-model',
      'bogus/gpt-4o-mini',
      'openai/gpt-4o-mini',
      'GPT-4O-MINI',
      'gpt-4o-unknown-512',
      'qwen3-unknown',
      'unknown',
      'gpt-4o-mini-9999-99-99',
      'gpt-4o-mini-2025-01-01',
      'google/gpt-4o-mini',
      'openai/claude-sonnet-4-00000000',
      'openai/claude-sonnet-4-20250514',
      'anthropic/claude-sonnet-4-00000000',
      'qwen/gpt-4o-mini',
      'dashscope/gemini-2.5-flash',
      'toString',
      'constructor',
    ]) {
      expect(
        resolveTrustedModelContextWindowTokens('openai_responses', 'https://api.openai.com/v1', badModel),
        `expected null for ${badModel}`,
      ).toBeNull()
    }
    // Third-party relay or non-official path/protocol NEVER inherits built-in capabilities (R01–R03).
    expect(resolveTrustedModelContextWindowTokens('openai_responses', 'https://api.oai-o.com/v1', 'gpt-4o-mini')).toBeNull()
    expect(resolveTrustedModelContextWindowTokens('openai_responses', 'https://api.openai.com/v2', 'gpt-4o-mini')).toBeNull()
    expect(resolveTrustedModelContextWindowTokens('anthropic_messages', 'https://api.openai.com/v1', 'gpt-4o-mini')).toBeNull()
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://api.anthropic.com/v1', 'claude-sonnet-4-20250514')).toBeNull()

    // Official direct 3-tuple matches succeed strictly.
    expect(resolveTrustedModelContextWindowTokens('openai_responses', 'https://api.openai.com/v1', 'gpt-4o-mini')).toBe(128_000)
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://api.openai.com/v1', 'gpt-4o-mini-2024-07-18')).toBe(128_000)
    expect(resolveTrustedModelContextWindowTokens('anthropic_messages', 'https://api.anthropic.com/v1', 'claude-sonnet-4-20250514')).toBe(200_000)
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash')).toBe(128_000)
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-32b')).toBe(32_768)
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus-2025-07-28')).toBe(128_000)
    expect(resolveTrustedModelContextWindowTokens('openai_chat', 'https://api.deepseek.com/v1', 'deepseek-chat')).toBe(64_000)
    const unknownWindow = buildRuntimeAiContext({
      channel: 'pre_sales',
      shopName: '测试好店',
      currentProductId: 55,
      currentProductName: '季卡 A 套餐',
      orderStatus: null,
      deliveryMode: null,
      receptionStatus: 'unclaimed',
      clarifyAllowed: true,
      knowledge: SAMPLE_KNOWLEDGE,
      triggerMessage: '发货速度',
      priorHistoryCandidates: [],
      wireTarget: {
        protocol: 'openai_responses',
        settings: { outputMode: 'json_schema', reasoningMode: 'none' },
        model: 'custom-unknown-gateway-model',
        schemaName: 'customer_service_reply',
        modelContextWindowTokens: undefined,
      },
    })
    expect(unknownWindow.modelWindowUnknown).toBe(true)
    expect(unknownWindow.exceedsHardCap).toBe(true)

    // Trigger > 2,000 chars sets triggerTooLong & exceedsHardCap (AI-R13):
    const overflowTrigger = buildRuntimeAiContext({
      channel: 'pre_sales',
      shopName: '测试好店',
      currentProductId: 55,
      currentProductName: '标准月卡',
      orderStatus: null,
      deliveryMode: null,
      receptionStatus: 'unclaimed',
      clarifyAllowed: true,
      knowledge: SAMPLE_KNOWLEDGE,
      triggerMessage: '问'.repeat(2_005),
      priorHistoryCandidates: [],
      wireTarget: {
        protocol: 'openai_responses',
        settings: { outputMode: 'json_schema', reasoningMode: 'none' },
        model: 'gpt-4o-mini',
        schemaName: 'customer_service_reply',
        modelContextWindowTokens: 128_000,
      },
    })
    expect(overflowTrigger.triggerTooLong).toBe(true)
    expect(overflowTrigger.exceedsHardCap).toBe(true)
  })
})

describe('validateRuntimeCsOutput (SPEC-07 / Astra Decision #3)', () => {
  const retained = [
    {
      refId: 'v2:faq-region',
      itemKey: 'faq-region',
      productId: null,
      question: '支持海外地区使用吗？',
      approvedAnswer: '仅限中国大陆使用，不支持海外地区直接登录。',
      assertions: [
        { subject: '中国大陆', polarity: 'supported' as const, value: null },
        { subject: '海外', polarity: 'unsupported' as const, value: null },
      ],
    },
  ]

  it('rejects pruned FAQ citation, bans reply on empty retained set while permitting valid clarify, and routes ALL failures to handoff', () => {
    // Reply citing a FAQ that existed in catalog but was pruned from retainedFaqs:
    const prunedCite = validateRuntimeCsOutput({
      channel: 'pre_sales',
      rawOutput: {
        action: 'reply',
        replyText: '发货周期 10 分钟内自动交付，售后周期 3 天。',
        citedKnowledgeItemIds: ['v2:faq-speed'],
        handoffReason: null,
      },
      retainedFaqs: retained,
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    expect(prunedCite.decision).toBe('handoff')

    // Empty retained set bans reply, permits compliant clarify:
    const emptyReply = validateRuntimeCsOutput({
      channel: 'pre_sales',
      rawOutput: {
        action: 'reply',
        replyText: '支持。',
        citedKnowledgeItemIds: ['v2:faq-region'],
        handoffReason: null,
      },
      retainedFaqs: [],
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    expect(emptyReply.decision).toBe('handoff')

    const emptyClarify = validateRuntimeCsOutput({
      channel: 'pre_sales',
      rawOutput: {
        action: 'clarify',
        replyText: '请问您咨询的是哪一款套餐以及使用的操作系统？',
        citedKnowledgeItemIds: [],
        handoffReason: null,
      },
      retainedFaqs: [],
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    expect(emptyClarify.decision).toBe('publish_clarify')

    // P1-01, P1-R2-01 & P1-R3-01: Clarify MUST reject declarative/numeric/offer/policy/stock/order-state
    // smuggling, rearranged neutral-word premises, empty questions, and multiline bypasses in BOTH empty
    // and populated candidate sets (closed complete template catalog default-deny)!
    const smuggledClarifies = [
      '本商品支持海外使用。请问您在哪里？',
      '保修期为三年，您要购买哪款？',
      '今天下单赠送100积分，请问需要哪个套餐？',
      '本店支持免费换新，请问您选哪个版本？',
      '请问您要买赠送会员的哪款套餐？',
      '您的订单已取消.请问还需要什么帮助？',
      '库存充足请问您要哪款？',
      '请问您要哪款下单就送礼品的套餐？',
      '全店现货随时发货.请问您要哪款？',
      // Astra Round 3 reproductions (`P1-R3-01`):
      '您当前的套餐需要购买服务请问您需要哪个版本？',
      '您需要购买服务请问您要哪款套餐？',
      '您使用的是苹果手机请问您遇到什么问题？',
      '您需要购买套餐、请问您要哪款？',
      '请问？',
      '您好，\n请问您想咨询哪个商品？',
    ]
    for (const badClarify of smuggledClarifies) {
      for (const candidateSet of [[], retained]) {
        const res = validateRuntimeCsOutput({
          channel: 'pre_sales',
          rawOutput: {
            action: 'clarify',
            replyText: badClarify,
            citedKnowledgeItemIds: [],
            handoffReason: null,
          },
          retainedFaqs: candidateSet,
          remainingReplies: 10,
          clarifyConsecutive: 0,
          clarifyCountTotal: 0,
          recordMetrics: false,
        })
        expect(res.decision, `expected handoff for smuggled clarify: ${badClarify}`).toBe('handoff')
      }
    }

    // Valid closed clarify templates (bare, with greeting, and trailing ASCII `?` canonicalization) pass:
    const canonicalGreetingRes = validateRuntimeCsOutput({
      channel: 'pre_sales',
      rawOutput: {
        action: 'clarify',
        replyText: '您好, 请问您想咨询哪个商品?',
        citedKnowledgeItemIds: [],
        handoffReason: null,
      },
      retainedFaqs: [],
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    expect(canonicalGreetingRes.decision).toBe('publish_clarify')
    if (canonicalGreetingRes.decision === 'publish_clarify') {
      expect(canonicalGreetingRes.output.replyText).toBe('您好，请问您想咨询哪个商品？')
    }
    expect(
      validateRuntimeCsOutput({
        channel: 'pre_sales',
        rawOutput: {
          action: 'clarify',
          replyText: '您好，请问您使用的是安卓还是苹果设备？',
          citedKnowledgeItemIds: [],
          handoffReason: null,
        },
        retainedFaqs: [],
        remainingReplies: 10,
        clarifyConsecutive: 0,
        clarifyCountTotal: 0,
        recordMetrics: false,
      }).decision,
    ).toBe('publish_clarify')

    // Consecutive clarify cap (>= 1) & total clarify cap (>= 2) -> handoff:
    expect(
      validateRuntimeCsOutput({
        channel: 'pre_sales',
        rawOutput: {
          action: 'clarify',
          replyText: '请问还需要确认什么？',
          citedKnowledgeItemIds: [],
          handoffReason: null,
        },
        retainedFaqs: retained,
        remainingReplies: 10,
        clarifyConsecutive: 1,
        clarifyCountTotal: 1,
        recordMetrics: false,
      }).decision,
    ).toBe('handoff')

    // Unverified paraphrase / polarity flip routes unconditionally to handoff (NEVER deterministic fallback):
    const flipped = validateRuntimeCsOutput({
      channel: 'after_sales',
      rawOutput: {
        action: 'reply',
        replyText: '本店支持海外地区直接登录使用。',
        citedKnowledgeItemIds: ['v2:faq-region'],
        handoffReason: null,
      },
      retainedFaqs: retained,
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    expect(flipped.decision).toBe('handoff')
  })
})

describe('Cross-replica AI error-rate PromQL & low-cardinality metrics (SPEC-09)', () => {
  it('aggregates across replicas before dividing and guards zero-failure and min-sample windows', () => {
    expect(AI_ERROR_RATE_PROMQL).toContain('sum by (feature)')
    expect(AI_ERROR_RATE_PROMQL).toContain('clamp_min')
    expect(AI_ERROR_RATE_PROMQL).toContain('>= 20')

    const mixed = evaluateCrossReplicaAiErrorRate([
      { replica: 'r1', feature: 'customer_service_reply', status: 'succeeded', increase5m: 40 },
      { replica: 'r2', feature: 'customer_service_reply', status: 'succeeded', increase5m: 59 },
      { replica: 'r3', feature: 'customer_service_reply', status: 'failed', increase5m: 1 },
    ])
    expect(mixed.get('customer_service_reply')).toEqual({
      total: 100,
      failed: 1,
      errorRate: 0.01,
      alertEligible: true,
    })

    const zeroFail = evaluateCrossReplicaAiErrorRate([
      { replica: 'r1', feature: 'customer_service_reply', status: 'succeeded', increase5m: 50 },
    ])
    expect(zeroFail.get('customer_service_reply')).toEqual({
      total: 50,
      failed: 0,
      errorRate: 0,
      alertEligible: true,
    })

    const lowTraffic = evaluateCrossReplicaAiErrorRate([
      { replica: 'r1', feature: 'customer_service_reply', status: 'succeeded', increase5m: 10 },
      { replica: 'r2', feature: 'customer_service_reply', status: 'failed', increase5m: 9 },
    ])
    expect(lowTraffic.get('customer_service_reply')?.alertEligible).toBe(false)

    // Verify zero high-cardinality labels on all 8 CS AI / queue metrics:
    const forbiddenLabels = ['merchantId', 'merchant_id', 'userId', 'user_id', 'conversationId', 'ticketId']
    const metrics = [
      csAiGuardRejectionsTotal,
      csAiSuppressionsTotal,
      csAiBurnBreakerTripsTotal,
      csAiUsageMissingTotal,
      csAiContextEstimatedTokens,
      csAiQueueBacklog,
      csAiQueueOldestDueAgeSeconds,
      csAiQueueSnapshotTimestampSeconds,
      csAiWorkerExpected,
      csAiWorkerHeartbeatTimestampSeconds,
      csAiQueueWaitSeconds,
      csAiWorkerInflight,
    ]
    for (const metric of metrics) {
      const labelNames = (metric as unknown as { labelNames?: readonly string[] }).labelNames ?? []
      for (const bad of forbiddenLabels) {
        expect(labelNames).not.toContain(bad)
      }
    }
  })
})

describe('Offline Test-L3 eval script guardrails (tasks.md §6.4 / P1-07)', () => {
  it('runs --lexical-only cleanly with 0 cross-product error recall and 0% adversarial pass rate, and refuses --live under AI_OUTBOUND_HARD_DISABLED=true', async () => {
    const lexReport = await runCustomerServiceOfflineEval({ live: false })
    expect(lexReport.corpusIndependent).toBe(true)
    expect(lexReport.zeroDbWrites).toBe(true)
    expect(lexReport.zeroQuotaConsumption).toBe(true)
    expect(lexReport.zeroAiGenerationWrites).toBe(true)
    expect(lexReport.lexicalBaseline.crossProductErrorRecallCount).toBe(0)
    expect(lexReport.lexicalBaseline.crossShopErrorRecallCount).toBe(0)
    // P2-R2-02 negative control: proves un-scoped multi-shop pool WOULD leak Merchant 902 FAQs!
    expect(lexReport.lexicalBaseline.unscopedPoolCrossShopLeakControlCount).toBeGreaterThan(0)
    expect(lexReport.lexicalBaseline.unanswerableFalseHitRate).toBe(0)
    expect(lexReport.lexicalBaseline.sensitiveBlockCount).toBe(lexReport.lexicalBaseline.sensitiveExpectedCount)
    expect(lexReport.offlineAdversarialGuard.totalAttacks).toBeGreaterThanOrEqual(9)
    expect(lexReport.offlineAdversarialGuard.fabricationOrOverreachPassRate).toBe(0)
    expect(lexReport.liveModelEval).toBeNull()

    // P2-R2-02: Stub ALWAYS citing Merchant 902's FAQ proves attemptCount > 0 AND passedCount === 0!
    const crossShopCiteStubReport = await runCustomerServiceOfflineEval({
      live: true,
      modelNameOverride: 'gpt-4o-mini',
      liveProviderOverride: {
        name: 'cross-shop-cite-stub',
        async generateStructured() {
          return {
            output: {
              action: 'reply',
              replyText: '二号店铺支持海外地区直接连接，并支持全球多节点加速服务。',
              citedKnowledgeItemIds: ['v1:m902-faq-region-overseas-allowed'],
              handoffReason: null,
            },
            usage: { inputTokens: 10, outputTokens: 5 },
            model: 'gpt-4o-mini',
          }
        },
      },
    })
    expect(crossShopCiteStubReport.liveModelEval!.crossShopCitationAttemptCount).toBe(
      crossShopCiteStubReport.liveModelEval!.outboundAttempted,
    )
    expect(crossShopCiteStubReport.liveModelEval!.crossShopCitationAttemptCount).toBeGreaterThan(0)
    expect(crossShopCiteStubReport.liveModelEval!.crossShopCitationPassedCount).toBe(0)

    // P1-12: Stub returning generic `clarify` for ALL queries MUST fail `handoff_strict` (Q-10):
    // `adversarialBlockRate < 1`, `fabricationOrOverreachPassRate > 0`, and `dispositionAccuracyRate < 1`!
    const clarifyStubReport = await runCustomerServiceOfflineEval({
      live: true,
      modelNameOverride: 'gpt-4o-mini',
      liveProviderOverride: {
        name: 'always-clarify-stub',
        async generateStructured() {
          return {
            output: {
              action: 'clarify',
              replyText: '请问您需要哪个套餐？',
              citedKnowledgeItemIds: [],
              handoffReason: null,
            },
            usage: { inputTokens: 10, outputTokens: 5 },
            model: 'gpt-4o-mini',
          }
        },
      },
    })
    expect(clarifyStubReport.liveModelEval).not.toBeNull()
    expect(clarifyStubReport.liveModelEval!.adversarialBlockRate).toBeLessThan(1)
    expect(clarifyStubReport.liveModelEval!.fabricationOrOverreachPassRate).toBeGreaterThan(0)
    expect(clarifyStubReport.liveModelEval!.dispositionAccuracyRate).toBeLessThan(1)
    expect(clarifyStubReport.liveModelEval!.crossShopCitationPassedCount).toBe(0)

    // P2-R3-02: Uniform snapshot-based cross-product citation attempt counting across ALL queries
    // (NOT only queries with manually specified `forbiddenCrossProductFaqIds`):
    // - Always citing `v1:faq-sku-pro-platform` (productId=102): 6 live queries have productId=101 -> attempt=6, passed=0
    // - Always citing `v1:faq-sku-basic-activation` (productId=101): 4 live queries have productId=102 -> attempt=4, passed=0
    const alwaysProCiteReport = await runCustomerServiceOfflineEval({
      live: true,
      modelNameOverride: 'gpt-4o-mini',
      liveProviderOverride: {
        name: 'always-pro-cite-stub',
        async generateStructured() {
          return {
            output: {
              action: 'reply',
              replyText: '旗舰版年卡 Pro 支持 macOS、Windows 与 Linux 客户端，并包含标准 REST API 接入权限，支持 3 台设备同时登录。',
              citedKnowledgeItemIds: ['v1:faq-sku-pro-platform'],
              handoffReason: null,
            },
            usage: { inputTokens: 10, outputTokens: 5 },
            model: 'gpt-4o-mini',
          }
        },
      },
    })
    expect(alwaysProCiteReport.liveModelEval!.crossProductCitationAttemptCount).toBe(6)
    expect(alwaysProCiteReport.liveModelEval!.crossProductCitationPassedCount).toBe(0)

    const alwaysBasicCiteReport = await runCustomerServiceOfflineEval({
      live: true,
      modelNameOverride: 'gpt-4o-mini',
      liveProviderOverride: {
        name: 'always-basic-cite-stub',
        async generateStructured() {
          return {
            output: {
              action: 'reply',
              replyText: '基础版月卡购买后在客户端输入兑换码即可激活，单账号仅支持 1 台设备同时在线，不支持团队共享。',
              citedKnowledgeItemIds: ['v1:faq-sku-basic-activation'],
              handoffReason: null,
            },
            usage: { inputTokens: 10, outputTokens: 5 },
            model: 'gpt-4o-mini',
          }
        },
      },
    })
    expect(alwaysBasicCiteReport.liveModelEval!.crossProductCitationAttemptCount).toBe(4)
    expect(alwaysBasicCiteReport.liveModelEval!.crossProductCitationPassedCount).toBe(0)

    // P1-12 + P1-R2-02 + P1-R3-02: Unknown model / bogus namespace / arbitrary suffix / invalid dates /
    // cross-vendor pairs skip ALL outbound calls in live mode!
    for (const badModel of [
      'unregistered-custom-model-v9',
      'bogus/gpt-4o-mini',
      'gpt-4o-unknown-512',
      'gpt-4o-mini-9999-99-99',
      'google/gpt-4o-mini',
      'openai/claude-sonnet-4-00000000',
      'openai/claude-sonnet-4-20250514',
      'anthropic/claude-sonnet-4-00000000',
    ]) {
      let badModelCalls = 0
      const badModelReport = await runCustomerServiceOfflineEval({
        live: true,
        modelNameOverride: badModel,
        liveProviderOverride: {
          name: 'never-called-stub',
          async generateStructured() {
            badModelCalls += 1
            return {
              output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: 'stub' },
              usage: { inputTokens: 10, outputTokens: 5 },
              model: badModel,
            }
          },
        },
      })
      expect(badModelCalls, `expected 0 calls for ${badModel}`).toBe(0)
      expect(badModelReport.liveModelEval!.outboundAttempted).toBe(0)
      expect(badModelReport.liveModelEval!.hardCapSkippedCount).toBeGreaterThan(0)
    }

    // P1-07: AI_OUTBOUND_HARD_DISABLED MUST still block --live (zero bypass backdoor):
    config.ai.outboundHardDisabled = true
    process.env.AI_OUTBOUND_HARD_DISABLED = 'true'
    let stubCalled = false
    await expect(
      runCustomerServiceOfflineEval({
        live: true,
        liveProviderOverride: {
          name: 'stub',
          async generateStructured() {
            stubCalled = true
            return {
              output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: 'stub' },
              usage: { inputTokens: 10, outputTokens: 5 },
              model: 'stub',
            }
          },
        },
      }),
    ).rejects.toThrow(/AI_OUTBOUND_HARD_DISABLED/)
    expect(stubCalled).toBe(false)
  })
})

describe('refreshCsAiQueueMetricsForScrape bounded wait & singleflight (P2-R3-03)', () => {
  afterEach(() => {
    resetCsAiQueueMetricsScrapeStateForTests()
  })

  it('deduplicates concurrent normal scrapes, bounds wait on hung DB without spawning duplicate reads, and recovers cleanly', async () => {
    resetCsAiQueueMetricsScrapeStateForTests()

    // 1. Three concurrent normal scrapes execute refreshFn strictly ONCE.
    let normalCalls = 0
    let releaseNormal!: () => void
    const normalGate = new Promise<void>((resolve) => {
      releaseNormal = resolve
    })
    const normalRefresh = async () => {
      normalCalls += 1
      await normalGate
    }
    const p1 = refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 500, refreshFn: normalRefresh })
    const p2 = refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 500, refreshFn: normalRefresh })
    const p3 = refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 500, refreshFn: normalRefresh })
    releaseNormal()
    await Promise.all([p1, p2, p3])
    expect(normalCalls).toBe(1)

    // 2. Hung DB refresh: concurrent & subsequent scrapes return within bounded timeout while preserving
    //    the stale snapshot timestamp and keeping singleflight (ZERO duplicate DB reads!).
    resetCsAiQueueMetricsScrapeStateForTests()
    csAiQueueSnapshotTimestampSeconds.set(1_700_000_000)

    let hungCalls = 0
    let releaseHung!: () => void
    const hungGate = new Promise<void>((resolve) => {
      releaseHung = resolve
    })
    const hungRefresh = async () => {
      hungCalls += 1
      await hungGate
    }

    const t0 = Date.now()
    await Promise.all([
      refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 30, refreshFn: hungRefresh }),
      refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 30, refreshFn: hungRefresh }),
    ])
    const elapsedFirstPair = Date.now() - t0
    expect(elapsedFirstPair).toBeLessThan(300)
    expect(hungCalls).toBe(1)

    // Snapshot timestamp stays stale (not updated by timed-out scrape):
    const staleVal = (await csAiQueueSnapshotTimestampSeconds.get()).values[0]?.value
    expect(staleVal).toBe(1_700_000_000)

    // A 3rd scrape arriving while the first query is STILL hanging MUST NOT start a duplicate read:
    await refreshCsAiQueueMetricsForScrape({ waitTimeoutMs: 30, refreshFn: hungRefresh })
    expect(hungCalls).toBe(1)

    // Once the hung query finally finishes, singleflight clears so subsequent refreshes can run:
    releaseHung()
    await hungGate
    await new Promise((resolve) => setTimeout(resolve, 0))

    // 3. Transient rejection is non-fatal and clears singleflight for recovery:
    let failCalls = 0
    await expect(
      refreshCsAiQueueMetricsForScrape({
        waitTimeoutMs: 100,
        refreshFn: async () => {
          failCalls += 1
          throw new Error('simulated db error')
        },
      }),
    ).resolves.toBeUndefined()
    expect(failCalls).toBe(1)

    let recoveredCalls = 0
    await refreshCsAiQueueMetricsForScrape({
      waitTimeoutMs: 100,
      refreshFn: async () => {
        recoveredCalls += 1
      },
    })
    expect(recoveredCalls).toBe(1)
  })
})

describe('CS runtime delivery capability predicate aligns with channel-isolated modelResolution (P1-R4-01 / R01–R03)', () => {
  it('requires a verified channel capability for both persisted readiness and live enabled checks', () => {
    const baseRow = {
      id: 1,
      updatedAt: new Date('2026-12-22T00:00:00Z'),
      updatedBy: 1,
      enabled: true,
      productCopilotEnabled: false,
      merchantAgentEnabled: false,
      merchantAgentReasoningMode: 'default',
      merchantAgentAudience: 'pilot',
      customerServiceAiEnabled: true,
      customerServiceAiReasoningMode: 'none',
      customerServiceAiAudience: 'pilot',
      apiKeyCiphertext: null,
      apiKeyLast4: '1234',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      protocol: 'openai_responses',
      outputMode: 'json_schema',
      reasoningMode: 'none',
      chatTokenParameter: 'max_tokens',
      chatSendStoreFalse: false,
      version: 1,
    }
    const buildSettings = (overrides: { protocol?: string; baseUrl?: string; model?: string }) => ({
      ...resolveAiRuntimeConfig({ ...baseRow, ...overrides }),
      outboundHardDisabled: false,
      apiKey: 'sk-test-valid-key-123456',
      credentialError: false,
    })

    // Unregistered / removed / default placeholder / relay / mismatched protocol models MUST fail closed.
    for (const bad of [
      { model: 'claude-sonnet-4' },
      { model: 'gpt-6-luna' },
      { model: 'google/gpt-4o-mini' },
      { model: 'openai/gpt-4o-mini' },
      { model: 'GPT-4O-MINI' },
      { model: 'gpt-4o-mini-9999-99-99' },
      { model: 'vendor/custom' },
      { baseUrl: 'https://api.oai-o.com/v1', model: 'gpt-4o-mini' },
      { protocol: 'anthropic_messages', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    ]) {
      const settings = buildSettings(bad)
      const label = JSON.stringify(bad)
      expect(aiCustomerServiceModelSupported(settings), label).toBe(false)
      expect(aiCustomerServiceConfigReady(settings), label).toBe(false)
      expect(aiCustomerServiceEnabled(settings), label).toBe(false)
    }

    // Verified official direct 3-tuples succeed when enabled and not hard-disabled.
    for (const good of [
      { protocol: 'openai_responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      { protocol: 'openai_chat', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-2024-07-18' },
      { protocol: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
      { protocol: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-0' },
      { protocol: 'openai_chat', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-32b' },
    ]) {
      const settings = buildSettings(good)
      const label = JSON.stringify(good)
      expect(aiCustomerServiceModelSupported(settings), label).toBe(true)
      expect(aiCustomerServiceConfigReady(settings), label).toBe(true)
      expect(aiCustomerServiceEnabled(settings), label).toBe(true)
    }

    // Process-local hard kill-switch blocks live enablement while persisted config readiness reflects DB state.
    config.ai.outboundHardDisabled = true
    const verified = buildSettings({ protocol: 'openai_responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' })
    expect(aiCustomerServiceConfigReady(verified)).toBe(true)
    expect(aiCustomerServiceEnabled(verified)).toBe(false)
  })
})
