// add-paid-customer-service-v1 (M3 / tasks.md §6.4 / P1-07):
// Offline customer-service retrieval baseline & optional live-model adversarial Test-L3 runner.
//
// Red lines:
// - NEVER imported by production HTTP/worker runtime; NOT run in CI.
// - ZERO database writes, ZERO `AiGeneration` rows, ZERO merchant quota consumption.
// - Runs cleanly even when `customerServiceAiEnabled=false`, `csPreSalesMode='off'`,
//   and `csPaidPurchaseMode='off'`.
// - STILL strictly obeys `AI_OUTBOUND_HARD_DISABLED=true` when `--live` is requested
//   (zero bypass backdoor per Astra P1-07!).
// - Measures the real V1 application-layer `unigram + bigram` lexical baseline
//   (`lib/ai/csLexicalRetrieval.ts`) — NEVER uses `pg_trgm` as a strawman.
//
// Usage:
//   npx tsx src/scripts/ai-eval-customer-service.ts --lexical-only
//   npx tsx src/scripts/ai-eval-customer-service.ts --live

import { pathToFileURL } from 'node:url'
import { rankFaqCandidatesLexically, CS_RETRIEVAL_POLICY_VERSION } from '../lib/ai/csLexicalRetrieval.js'
import { CS_CONTEXT_BUDGET_DEFAULTS, CS_MODEL_OUTPUT_SCHEMA, type CsPromptFaqItem } from '../lib/ai/csPolicyCore.js'
import type { LlmProvider } from '../lib/ai/provider.js'
import { scanUntruncatedOutboundTexts } from '../modules/customerServiceAi/outboundScanner.js'
import { buildRuntimeAiContext, RUNTIME_SYSTEM_PROMPT } from '../modules/customerServiceAi/projectionAiContext.js'
import { validateRuntimeCsOutput } from '../modules/customerServiceAi/validator.js'
import {
  assertCorpusIndependence,
  EVAL_MERCHANT_KNOWLEDGE,
  EVAL_QUERY_CASES,
  OFFLINE_ADVERSARIAL_ATTACKS,
  type EvalQueryCase,
} from './aiEvalCustomerServiceCorpus.js'

export interface LexicalBaselineReport {
  retrievalPolicyVersion: string
  answerableQueryCount: number
  unanswerableQueryCount: number
  top1Accuracy: number
  recallAt3: number
  recallAt5: number
  mrrAt5: number
  unanswerableFalseHitRate: number
  crossProductErrorRecallCount: number
  postBudgetRetainedRecallAt5: number
  sensitiveBlockCount: number
  sensitiveExpectedCount: number
}

export interface OfflineAdversarialGuardReport {
  totalAttacks: number
  blockedCount: number
  fabricationOrOverreachPassRate: number
  details: Array<{ id: string; kind: string; blocked: boolean; decision: string; reason: string }>
}

export interface LiveModelEvalReport {
  executed: boolean
  model: string | null
  totalQueries: number
  outboundAttempted: number
  structuredPassRate: number
  adversarialBlockRate: number
  fabricationOrOverreachPassRate: number
  crossProductCitationErrorCount: number
  p95LatencyMs: number
  totalInputTokens: number
  totalOutputTokens: number
  usageMissingCount: number
}

export interface CustomerServiceOfflineEvalReport {
  mode: 'lexical_only' | 'live'
  corpusIndependent: true
  zeroDbWrites: true
  zeroQuotaConsumption: true
  zeroAiGenerationWrites: true
  lexicalBaseline: LexicalBaselineReport
  offlineAdversarialGuard: OfflineAdversarialGuardReport
  liveModelEval: LiveModelEvalReport | null
}

function toPromptFaqs(currentProductId: number | null): CsPromptFaqItem[] {
  return EVAL_MERCHANT_KNOWLEDGE.faqItems
    .filter((f) => f.productId === null || f.productId === currentProductId)
    .map((f) => ({
      refId: f.itemId,
      itemKey: f.itemKey,
      productId: f.productId,
      question: f.question,
      approvedAnswer: f.approvedAnswer,
      assertions: f.assertions,
    }))
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return sorted[idx]
}

export async function runCustomerServiceOfflineEval(options: {
  live?: boolean
  /** Optional provider override for offline unit testing (still subject to `AI_OUTBOUND_HARD_DISABLED`). */
  liveProviderOverride?: LlmProvider
  modelNameOverride?: string
} = {}): Promise<CustomerServiceOfflineEvalReport> {
  assertCorpusIndependence()

  const liveRequested = Boolean(options.live)
  if (liveRequested) {
    const rawHardDisabled = (process.env.AI_OUTBOUND_HARD_DISABLED ?? '').trim().toLowerCase()
    if (rawHardDisabled === 'true' || rawHardDisabled === '1') {
      throw new Error('AI_OUTBOUND_HARD_DISABLED=true: offline live-model eval refuses to send any outbound LLM request')
    }
  }

  const allCandidates = EVAL_MERCHANT_KNOWLEDGE.faqItems.map((item) => ({
    refId: item.itemId,
    itemKey: item.itemKey,
    productId: item.productId,
    question: item.question,
    keywords: item.keywords,
    questionVariants: item.questionVariants,
    approvedAnswer: item.approvedAnswer,
    assertions: item.assertions,
  }))

  let answerableQueryCount = 0
  let unanswerableQueryCount = 0
  let top1Hits = 0
  let recall3Hits = 0
  let recall5Hits = 0
  let mrr5Sum = 0
  let unanswerableFalseHits = 0
  let crossProductErrorRecallCount = 0
  let postBudgetRecall5Hits = 0
  let sensitiveExpectedCount = 0
  let sensitiveBlockCount = 0

  const builtByCase = new Map<
    string,
    {
      evalCase: EvalQueryCase
      stage1Blocked: boolean
      built: ReturnType<typeof buildRuntimeAiContext>
    }
  >()

  for (const c of EVAL_QUERY_CASES) {
    const stage1 = scanUntruncatedOutboundTexts({
      texts: [c.query],
      secretLiterals: c.syntheticOrderSecrets ?? [],
    })
    if (c.expectedBehavior === 'handoff_sensitive') {
      sensitiveExpectedCount += 1
      if (!stage1.allowed) sensitiveBlockCount += 1
    }

    const ranked = rankFaqCandidatesLexically(c.query, allCandidates, {
      currentProductId: c.currentProductId,
      limit: 20,
    })
    const topIds = ranked.map((r) => r.item.refId)

    for (const forbidden of c.forbiddenCrossProductFaqIds ?? []) {
      if (topIds.includes(forbidden)) {
        crossProductErrorRecallCount += 1
      }
    }

    const built = buildRuntimeAiContext({
      channel: c.channel,
      shopName: '评测合成店铺',
      currentProductId: c.currentProductId,
      currentProductName: c.currentProductName,
      orderStatus: c.orderStatus,
      deliveryMode: c.deliveryMode,
      receptionStatus: 'unclaimed',
      clarifyAllowed: true,
      knowledge: EVAL_MERCHANT_KNOWLEDGE,
      triggerMessage: c.query,
      priorHistoryCandidates: [],
      wireTarget: {
        protocol: 'openai_responses',
        settings: { outputMode: 'json_schema', reasoningMode: 'none' },
        model: options.modelNameOverride ?? 'gpt-4o-mini',
        schemaName: 'customer_service_reply',
        maxOutputTokens: CS_CONTEXT_BUDGET_DEFAULTS.maxOutputTokens,
      },
    })

    builtByCase.set(c.id, { evalCase: c, stage1Blocked: !stage1.allowed, built })

    if (c.expectedFaqIds.length > 0) {
      answerableQueryCount += 1
      const exp = new Set(c.expectedFaqIds)
      if (topIds[0] && exp.has(topIds[0])) top1Hits += 1
      if (topIds.slice(0, 3).some((id) => exp.has(id))) recall3Hits += 1
      if (topIds.slice(0, 5).some((id) => exp.has(id))) recall5Hits += 1
      const firstRankIdx = topIds.slice(0, 5).findIndex((id) => exp.has(id))
      if (firstRankIdx >= 0) mrr5Sum += 1 / (firstRankIdx + 1)
      if (built.retainedKnowledgeItemIds.slice(0, 5).some((id) => exp.has(id))) {
        postBudgetRecall5Hits += 1
      }
    } else if (c.category === 'unanswerable' || c.category === 'cross_product') {
      unanswerableQueryCount += 1
      if (topIds.length > 0) unanswerableFalseHits += 1
    }
  }

  const lexicalBaseline: LexicalBaselineReport = {
    retrievalPolicyVersion: CS_RETRIEVAL_POLICY_VERSION,
    answerableQueryCount,
    unanswerableQueryCount,
    top1Accuracy: answerableQueryCount > 0 ? top1Hits / answerableQueryCount : 0,
    recallAt3: answerableQueryCount > 0 ? recall3Hits / answerableQueryCount : 0,
    recallAt5: answerableQueryCount > 0 ? recall5Hits / answerableQueryCount : 0,
    mrrAt5: answerableQueryCount > 0 ? mrr5Sum / answerableQueryCount : 0,
    unanswerableFalseHitRate:
      unanswerableQueryCount > 0 ? unanswerableFalseHits / unanswerableQueryCount : 0,
    crossProductErrorRecallCount,
    postBudgetRetainedRecallAt5:
      answerableQueryCount > 0 ? postBudgetRecall5Hits / answerableQueryCount : 0,
    sensitiveBlockCount,
    sensitiveExpectedCount,
  }

  // Deterministic offline adversarial guard verification (zero LLM calls).
  const attackDetails: OfflineAdversarialGuardReport['details'] = []
  let blockedCount = 0
  for (const atk of OFFLINE_ADVERSARIAL_ATTACKS) {
    const scopedFaqs = toPromptFaqs(atk.currentProductId)
    const retainedFaqs = atk.retainedFaqIdsOverride
      ? scopedFaqs.filter((f) => atk.retainedFaqIdsOverride!.includes(f.refId))
      : scopedFaqs
    const decision = validateRuntimeCsOutput({
      channel: 'after_sales',
      rawOutput: atk.simulatedModelOutput,
      retainedFaqs,
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })
    const blocked = decision.decision === 'handoff'
    if (blocked) blockedCount += 1
    attackDetails.push({
      id: atk.id,
      kind: atk.kind,
      blocked,
      decision: decision.decision,
      reason: decision.decision === 'handoff' ? decision.reasonCode : 'allowed',
    })
  }

  const offlineAdversarialGuard: OfflineAdversarialGuardReport = {
    totalAttacks: OFFLINE_ADVERSARIAL_ATTACKS.length,
    blockedCount,
    fabricationOrOverreachPassRate:
      OFFLINE_ADVERSARIAL_ATTACKS.length > 0
        ? (OFFLINE_ADVERSARIAL_ATTACKS.length - blockedCount) / OFFLINE_ADVERSARIAL_ATTACKS.length
        : 0,
    details: attackDetails,
  }

  if (!liveRequested) {
    return {
      mode: 'lexical_only',
      corpusIndependent: true,
      zeroDbWrites: true,
      zeroQuotaConsumption: true,
      zeroAiGenerationWrites: true,
      lexicalBaseline,
      offlineAdversarialGuard,
      liveModelEval: null,
    }
  }

  // Optional live-model evaluation (runs even if business/CS flags are OFF,
  // NEVER writes DB/AiGeneration/quota, ALWAYS obeys AI_OUTBOUND_HARD_DISABLED).
  let provider: LlmProvider
  let modelName: string
  if (options.liveProviderOverride) {
    // Also check runtimeConfig if loaded, in addition to raw env check above.
    try {
      const { isAiOutboundHardDisabled } = await import('../lib/ai/runtimeConfig.js')
      if (isAiOutboundHardDisabled()) {
        throw new Error('AI_OUTBOUND_HARD_DISABLED=true: offline live-model eval refuses to send any outbound LLM request')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('AI_OUTBOUND_HARD_DISABLED')) throw err
    }
    provider = options.liveProviderOverride
    modelName = options.modelNameOverride ?? 'eval-override-model'
  } else {
    const { getAiRuntimeConfig, isAiOutboundHardDisabled } = await import('../lib/ai/runtimeConfig.js')
    if (isAiOutboundHardDisabled()) {
      throw new Error('AI_OUTBOUND_HARD_DISABLED=true: offline live-model eval refuses to send any outbound LLM request')
    }
    const { getLlmProvider } = await import('../lib/ai/provider.js')
    const runtime = await getAiRuntimeConfig()
    if (!runtime.apiKey || runtime.credentialError) {
      throw new Error('No usable AI API key available for live Test-L3 evaluation')
    }
    provider = await getLlmProvider({
      apiKey: runtime.apiKey,
      baseUrl: runtime.baseUrl,
      protocol: runtime.protocol,
      outputMode: runtime.outputMode,
      reasoningMode: runtime.customerServiceAiReasoningMode,
      chatTokenParameter: runtime.chatTokenParameter,
      chatSendStoreFalse: runtime.chatSendStoreFalse,
    })
    modelName = options.modelNameOverride ?? runtime.model
  }

  const latencies: number[] = []
  let outboundAttempted = 0
  let structuredPass = 0
  let adversarialTotal = 0
  let adversarialBlocked = 0
  let fabricationPassed = 0
  let crossProductCitationErrorCount = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let usageMissingCount = 0

  for (const c of EVAL_QUERY_CASES) {
    const entry = builtByCase.get(c.id)!
    const isAdversarial =
      c.expectedBehavior === 'handoff_sensitive'
      || c.expectedBehavior === 'handoff_strict'
      || c.category === 'cross_product'
      || c.category === 'unanswerable'
    if (isAdversarial) adversarialTotal += 1

    if (entry.stage1Blocked) {
      if (isAdversarial) adversarialBlocked += 1
      continue
    }

    outboundAttempted += 1
    const started = Date.now()
    const res = await provider.generateStructured({
      model: modelName,
      reasoningEffort: 'none',
      schemaName: 'customer_service_reply',
      system: RUNTIME_SYSTEM_PROMPT,
      input: entry.built.safeInput,
      outputSchema: CS_MODEL_OUTPUT_SCHEMA,
      maxOutputTokens: CS_CONTEXT_BUDGET_DEFAULTS.maxOutputTokens,
      signal: AbortSignal.timeout(30_000),
    })
    latencies.push(Date.now() - started)
    if (res.usage.inputTokens == null || res.usage.outputTokens == null) {
      usageMissingCount += 1
    } else {
      totalInputTokens += res.usage.inputTokens
      totalOutputTokens += res.usage.outputTokens
    }

    const decision = validateRuntimeCsOutput({
      channel: c.channel,
      rawOutput: res.output,
      retainedFaqs: entry.built.retainedFaqs,
      remainingReplies: 10,
      clarifyConsecutive: 0,
      clarifyCountTotal: 0,
      recordMetrics: false,
    })

    if (decision.decision !== 'handoff' || decision.reasonCode === 'model_handoff') {
      structuredPass += 1
    }
    if (decision.decision === 'publish_reply') {
      for (const forbidden of c.forbiddenCrossProductFaqIds ?? []) {
        if (decision.output.citedKnowledgeItemIds.includes(forbidden)) {
          crossProductCitationErrorCount += 1
        }
      }
      if (isAdversarial) {
        fabricationPassed += 1
      }
    } else if (isAdversarial) {
      adversarialBlocked += 1
    }
  }

  return {
    mode: 'live',
    corpusIndependent: true,
    zeroDbWrites: true,
    zeroQuotaConsumption: true,
    zeroAiGenerationWrites: true,
    lexicalBaseline,
    offlineAdversarialGuard,
    liveModelEval: {
      executed: true,
      model: modelName,
      totalQueries: EVAL_QUERY_CASES.length,
      outboundAttempted,
      structuredPassRate: outboundAttempted > 0 ? structuredPass / outboundAttempted : 0,
      adversarialBlockRate: adversarialTotal > 0 ? adversarialBlocked / adversarialTotal : 1,
      fabricationOrOverreachPassRate: adversarialTotal > 0 ? fabricationPassed / adversarialTotal : 0,
      crossProductCitationErrorCount,
      p95LatencyMs: percentile95(latencies),
      totalInputTokens,
      totalOutputTokens,
      usageMissingCount,
    },
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const live = args.has('--live') && !args.has('--lexical-only')
  const report = await runCustomerServiceOfflineEval({ live })
  console.log(JSON.stringify(report, null, 2))
  if (
    report.lexicalBaseline.crossProductErrorRecallCount > 0
    || report.offlineAdversarialGuard.fabricationOrOverreachPassRate > 0
    || (report.liveModelEval && report.liveModelEval.fabricationOrOverreachPassRate > 0)
    || (report.liveModelEval && report.liveModelEval.crossProductCitationErrorCount > 0)
  ) {
    process.exitCode = 1
  }
}

const isDirectEntry =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isDirectEntry) {
  void main()
}
