// add-paid-customer-service-v1 (M3b / SPEC-07 / P1-01 / P1-R2-01 / P1-R3-01 / Astra Decision #3):
// Deterministic runtime post-validator wrapping M2b `lib/ai/csPolicyCore.ts`.
//
// Red lines (Astra run 15 Decision #3 & Rounds 1–3 P1-01 / P1-R2-01 / P1-R3-01):
// - Reuses `validateCsModelOutput` verbatim (`reply` requires non-empty citations subset
//   of `retainedKnowledgeItemIds`, strict groundedness, polarity & subject-number matching,
//   no blanket "已查卡密即永不退款", no refund/order-edit promises, no external links/HTML).
// - Enforces runtime deterministic `clarify` abuse guards:
//   `remainingReplies >= 1`, `clarifyConsecutive < 1`, `clarifyCountTotal < 2`,
//   1..200 chars CLOSED COMPLETE NEUTRAL CLARIFY TEMPLATE CATALOG (default-deny: ONLY exact
//   hand-audited complete neutral question templates, with optional closed greeting `您好，`/`你好，`,
//   and canonicalized to the server-owned template string — ZERO free-form token concatenation,
//   physically impossible to prepend unverified premises or emit empty `请问？`!),
//   `citedKnowledgeItemIds = []`.
// - On ANY validation failure (including `fact_not_grounded_in_evidence` / unverified paraphrase):
//   UNCONDITIONALLY routes to `handoff` with ZERO paid quota deduction.
//   NEVER falls back to `buildDeterministicApprovedFallback` to bill 1 quota.

import {
  validateCsModelOutput,
  type CsPromptFaqItem,
  type CsValidationReasonCode,
} from '../../lib/ai/csPolicyCore.js'
import { aiValidationRejectionsTotal, csAiGuardRejectionsTotal } from '../../lib/ai/metrics.js'
import type { CsTaskChannel } from '../customerServiceTasks/index.js'

export type RuntimeValidationReason =
  | CsValidationReasonCode
  | 'clarify_quota_unavailable'
  | 'clarify_consecutive_limit_reached'
  | 'clarify_total_limit_reached'
  | 'clarify_not_question'
  | 'reply_empty_retained_knowledge'

export type RuntimeValidationDecision =
  | {
      decision: 'publish_reply'
      output: {
        action: 'reply'
        replyText: string
        citedKnowledgeItemIds: string[]
        handoffReason: null
      }
    }
  | {
      decision: 'publish_clarify'
      output: {
        action: 'clarify'
        replyText: string
        citedKnowledgeItemIds: []
        handoffReason: null
      }
    }
  | {
      decision: 'handoff'
      reasonCode: string
      modelHandoffReason: string | null
    }

const CLOSED_CLARIFY_GREETING_PREFIXES: readonly string[] = ['您好', '你好']

/**
 * Closed catalog of hand-audited, complete, neutral pure-question clarify templates (`P1-R3-01`).
 * Covers strictly neutral clarifications: product/plan, version/spec, device/OS, error/symptom,
 * usage scenario, and general requirement — ZERO unverified premises, ZERO free-form word assembly.
 */
export const CLOSED_CLARIFY_QUESTION_TEMPLATES: readonly string[] = [
  // Product / plan clarification
  '请问您想咨询哪个商品？',
  '请问您想咨询哪款商品？',
  '请问您咨询的是哪一款商品？',
  '请问您咨询的是哪一款套餐？',
  '请问您想了解哪个套餐或规格？',
  '请问您需要哪个套餐？',
  // Version / spec clarification
  '请问您想了解哪个版本或规格？',
  '请问您咨询的是哪一款套餐以及使用的操作系统？',
  // Device / OS clarification
  '请问您使用的是哪种设备或操作系统？',
  '请问您使用的是安卓还是苹果设备？',
  // Error message / symptom clarification
  '请问您具体遇到了什么报错提示或问题现象？',
  '请问方便补充一下具体的报错提示吗？',
  // Usage scenario / requirement clarification
  '请问您具体想咨询哪一方面的使用场景？',
  '请问方便补充说明一下您的具体使用场景吗？',
  '请问您具体想了解哪一方面的内容？',
] as const

const CLOSED_CLARIFY_TEMPLATE_SET = new Set<string>(CLOSED_CLARIFY_QUESTION_TEMPLATES)

/**
 * Exact closed-template matcher for `action='clarify'` (`P1-R3-01` default-deny).
 * Accepts ONLY an exact template in `CLOSED_CLARIFY_QUESTION_TEMPLATES`, optionally preceded by
 * the closed greeting `您好，` / `你好，` (allowing trailing ASCII `?` normalized to `？`).
 * Returns the canonical server-owned question string, or `null` on any deviation.
 */
export function matchCanonicalClarifyTemplate(rawText: string): string | null {
  if (typeof rawText !== 'string') return null
  const trimmed = rawText.normalize('NFC').trim()
  if (trimmed.length === 0 || trimmed.length > 200) return null
  if (/[\r\n]/.test(trimmed)) return null
  if (!/[?？]$/.test(trimmed)) return null

  // Canonicalize ONLY a trailing ASCII `?` to fullwidth `？`; zero other mutations allowed.
  const canonical = trimmed.endsWith('?') ? `${trimmed.slice(0, -1)}？` : trimmed
  if (CLOSED_CLARIFY_TEMPLATE_SET.has(canonical)) {
    return canonical
  }

  for (const greeting of CLOSED_CLARIFY_GREETING_PREFIXES) {
    for (const sep of ['，', ',']) {
      const prefix = `${greeting}${sep}`
      if (canonical.startsWith(prefix)) {
        const rest = canonical.slice(prefix.length).replace(/^ +/, '')
        if (CLOSED_CLARIFY_TEMPLATE_SET.has(rest)) {
          return `${greeting}，${rest}`
        }
      }
    }
  }

  return null
}

/**
 * Closed complete-template pure-question validator for `action='clarify'` (`P1-01` / `P1-R2-01` / `P1-R3-01`).
 */
export function isSafePureClarifyQuestion(rawText: string): boolean {
  return matchCanonicalClarifyTemplate(rawText) !== null
}

export function validateRuntimeCsOutput(params: {
  channel: CsTaskChannel
  rawOutput: unknown
  retainedFaqs: readonly CsPromptFaqItem[]
  remainingReplies: number
  clarifyConsecutive: number
  clarifyCountTotal: number
  recordMetrics?: boolean
}): RuntimeValidationDecision {
  const recordReject = (reason: RuntimeValidationReason) => {
    if (params.recordMetrics !== false) {
      aiValidationRejectionsTotal.inc({ feature: 'customer_service_reply', kind: reason })
      csAiGuardRejectionsTotal.inc({ channel: params.channel, reason })
    }
  }

  const base = validateCsModelOutput({
    raw: params.rawOutput,
    retainedFaqs: params.retainedFaqs,
  })

  if (!base.ok) {
    recordReject(base.reason)
    return {
      decision: 'handoff',
      reasonCode: `validator_${base.reason}`,
      modelHandoffReason: null,
    }
  }

  const value = base.value

  if (value.action === 'handoff') {
    return {
      decision: 'handoff',
      reasonCode: 'model_handoff',
      modelHandoffReason: value.handoffReason,
    }
  }

  if (value.action === 'clarify') {
    if (params.remainingReplies < 1) {
      recordReject('clarify_quota_unavailable')
      return { decision: 'handoff', reasonCode: 'clarify_quota_unavailable', modelHandoffReason: null }
    }
    if (params.clarifyConsecutive >= 1) {
      recordReject('clarify_consecutive_limit_reached')
      return { decision: 'handoff', reasonCode: 'clarify_consecutive_limit_reached', modelHandoffReason: null }
    }
    if (params.clarifyCountTotal >= 2) {
      recordReject('clarify_total_limit_reached')
      return { decision: 'handoff', reasonCode: 'clarify_total_limit_reached', modelHandoffReason: null }
    }
    const canonicalClarify = value.replyText ? matchCanonicalClarifyTemplate(value.replyText) : null
    if (!canonicalClarify) {
      recordReject('clarify_not_question')
      return { decision: 'handoff', reasonCode: 'clarify_not_question', modelHandoffReason: null }
    }
    return {
      decision: 'publish_clarify',
      output: {
        action: 'clarify',
        replyText: canonicalClarify,
        citedKnowledgeItemIds: [],
        handoffReason: null,
      },
    }
  }

  // `action === 'reply'`: defense-in-depth check that `retainedFaqs` is non-empty and replyText is present.
  if (params.retainedFaqs.length === 0 || !value.replyText) {
    recordReject('reply_empty_retained_knowledge')
    return { decision: 'handoff', reasonCode: 'reply_empty_retained_knowledge', modelHandoffReason: null }
  }

  return {
    decision: 'publish_reply',
    output: {
      action: 'reply',
      replyText: value.replyText,
      citedKnowledgeItemIds: [...value.citedKnowledgeItemIds],
      handoffReason: null,
    },
  }
}
