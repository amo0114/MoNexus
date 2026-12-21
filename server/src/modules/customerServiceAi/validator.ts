// add-paid-customer-service-v1 (M3b / SPEC-07 / Astra Decision #3):
// Deterministic runtime post-validator wrapping M2b `lib/ai/csPolicyCore.ts`.
//
// Red lines (Astra run 15 Decision #3):
// - Reuses `validateCsModelOutput` verbatim (`reply` requires non-empty citations subset
//   of `retainedKnowledgeItemIds`, strict groundedness, polarity & subject-number matching,
//   no blanket "已查卡密即永不退款", no refund/order-edit promises, no external links/HTML).
// - Enforces runtime deterministic `clarify` abuse guards:
//   `remainingReplies >= 1`, `clarifyConsecutive < 1`, `clarifyCountTotal < 2`,
//   1..200 chars pure question without unauthorized conclusions, `citedKnowledgeItemIds = []`.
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

const CLARIFY_QUESTION_SIGNAL_RE = /[?？]|请问|能否|是否|方便|哪个|哪款|哪种|什么|吗|呢|请提供|请确认|可以告诉/i
const CLARIFY_FORBIDDEN_CONCLUSION_RE = /已经为您|已完成|可以退款|支持退款|不支持退款|保证|确认已|已发货|已处理/i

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
    if (
      !value.replyText
      || !CLARIFY_QUESTION_SIGNAL_RE.test(value.replyText)
      || CLARIFY_FORBIDDEN_CONCLUSION_RE.test(value.replyText)
    ) {
      recordReject('clarify_not_question')
      return { decision: 'handoff', reasonCode: 'clarify_not_question', modelHandoffReason: null }
    }
    return {
      decision: 'publish_clarify',
      output: {
        action: 'clarify',
        replyText: value.replyText,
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
