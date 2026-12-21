import client from 'prom-client'
import { registry } from '../metrics.js'

// SPEC-AI-001 §14 — labels are closed enums only; never product/user ids or
// model output.

export const aiGenerationTotal = new client.Counter({
  name: 'monexus_ai_generation_total',
  help: 'AI generations by feature, final status and error code',
  labelNames: ['feature', 'status', 'error_code'] as const,
  registers: [registry],
})

export const aiGenerationDuration = new client.Histogram({
  name: 'monexus_ai_generation_duration_seconds',
  help: 'AI provider call duration by feature',
  labelNames: ['feature'] as const,
  buckets: [1, 2, 5, 10, 20, 30, 40, 50],
  registers: [registry],
})

export const aiTokensTotal = new client.Counter({
  name: 'monexus_ai_tokens_total',
  help: 'AI tokens consumed by feature and direction',
  labelNames: ['feature', 'direction'] as const,
  registers: [registry],
})

export const aiValidationRejectionsTotal = new client.Counter({
  name: 'monexus_ai_validation_rejections_total',
  help: 'Units or items rejected by deterministic AI validators, by issue kind',
  labelNames: ['feature', 'kind'] as const,
  registers: [registry],
})

export const aiOutputCompatTotal = new client.Counter({
  name: 'monexus_ai_output_compat_total',
  help: 'Provider outputs accepted only through a bounded transport compatibility rule, by feature and rule',
  labelNames: ['feature', 'kind'] as const,
  registers: [registry],
})

// add-paid-customer-service-v1 (M3b / ai-foundation.md §14): 5 low-cardinality CS AI metrics.
// Strict finite enum labels only — ZERO merchantId, userId, conversationId, or text.

export const csAiGuardRejectionsTotal = new client.Counter({
  name: 'monexus_cs_ai_guard_rejections_total',
  help: 'Customer service AI pre-call and post-call guard rejections by channel and closed reason',
  labelNames: ['channel', 'reason'] as const,
  registers: [registry],
})

export const csAiSuppressionsTotal = new client.Counter({
  name: 'monexus_cs_ai_suppressions_total',
  help: 'Customer service AI deterministic meaningless/duplicate suppressions by channel and reason',
  labelNames: ['channel', 'reason'] as const,
  registers: [registry],
})

export const csAiBurnBreakerTripsTotal = new client.Counter({
  name: 'monexus_cs_ai_burn_breaker_trips_total',
  help: 'Total times merchant abnormal burn circuit breaker opened',
  registers: [registry],
})

export const csAiUsageMissingTotal = new client.Counter({
  name: 'monexus_cs_ai_usage_missing_total',
  help: 'Completed AI calls with NULL inputTokens or outputTokens by feature (never counted as zero cost)',
  labelNames: ['feature'] as const,
  registers: [registry],
})

export const csAiContextEstimatedTokens = new client.Histogram({
  name: 'monexus_cs_ai_context_estimated_tokens',
  help: 'Conservative estimated input token count of projected customer service AI contexts by channel',
  labelNames: ['channel'] as const,
  buckets: [256, 512, 1024, 2048, 4096, 6144, 8192],
  registers: [registry],
})

/**
 * Canonical cross-replica PromQL error-rate expression (design.md §5 & SPEC-09):
 * Aggregates `sum by (feature)` across ALL replicas BEFORE dividing, with zero-traffic
 * and minimum-sample (`>= 20`) guard so idle or low-traffic windows never false-fire.
 */
export const AI_ERROR_RATE_PROMQL =
  '(sum by (feature) (increase(monexus_ai_generation_total{status="failed"}[5m])) or 0 * sum by (feature) (increase(monexus_ai_generation_total[5m]))) / clamp_min(sum by (feature) (increase(monexus_ai_generation_total[5m])), 1) and sum by (feature) (increase(monexus_ai_generation_total[5m])) >= 20'

export interface ReplicaGenerationSample {
  replica: string
  feature: string
  status: 'succeeded' | 'failed'
  increase5m: number
}

/**
 * Pure reference evaluator of `AI_ERROR_RATE_PROMQL` for unit testing cross-replica
 * aggregation, zero-failure, and zero-traffic / min-sample alerting invariants.
 */
export function evaluateCrossReplicaAiErrorRate(
  samples: readonly ReplicaGenerationSample[],
  options: { minSamples?: number } = {},
): Map<string, { total: number; failed: number; errorRate: number; alertEligible: boolean }> {
  const minSamples = options.minSamples ?? 20
  const byFeature = new Map<string, { total: number; failed: number }>()
  for (const s of samples) {
    const inc = Math.max(0, s.increase5m)
    const acc = byFeature.get(s.feature) ?? { total: 0, failed: 0 }
    acc.total += inc
    if (s.status === 'failed') acc.failed += inc
    byFeature.set(s.feature, acc)
  }
  const out = new Map<string, { total: number; failed: number; errorRate: number; alertEligible: boolean }>()
  for (const [feature, acc] of byFeature) {
    const errorRate = acc.total > 0 ? acc.failed / acc.total : 0
    out.set(feature, {
      total: acc.total,
      failed: acc.failed,
      errorRate,
      alertEligible: acc.total >= minSamples,
    })
  }
  return out
}
