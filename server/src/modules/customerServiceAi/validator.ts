// add-paid-customer-service-v1 (M3b / SPEC-07 / P1-01 / Astra Decision #3):
// Deterministic runtime post-validator wrapping M2b `lib/ai/csPolicyCore.ts`.
//
// Red lines (Astra run 15 Decision #3 & Round 1 P1-01):
// - Reuses `validateCsModelOutput` verbatim (`reply` requires non-empty citations subset
//   of `retainedKnowledgeItemIds`, strict groundedness, polarity & subject-number matching,
//   no blanket "已查卡密即永不退款", no refund/order-edit promises, no external links/HTML).
// - Enforces runtime deterministic `clarify` abuse guards:
//   `remainingReplies >= 1`, `clarifyConsecutive < 1`, `clarifyCountTotal < 2`,
//   1..200 chars CONSTRAINED PURE QUESTION (single sentence ending in `?`/`？`,
//   zero numbers/quantities, at most ONE closed neutral greeting/framing lead-in clause,
//   zero declarative/policy/offer/region/warranty/premise assertions), `citedKnowledgeItemIds = []`.
// - On ANY validation failure (including `fact_not_grounded_in_evidence` / unverified paraphrase):
//   UNCONDITIONALLY routes to `handoff` with ZERO paid quota deduction.
//   NEVER falls back to `buildDeterministicApprovedFallback` to bill 1 quota.

import {
  extractAllNumericTokens,
  scanCsTextSafety,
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

const CLARIFY_QUESTION_SIGNAL_RE =
  /请问|能否|可否|是否|方便|哪个|哪款|哪种|哪一|哪些|哪方面|哪里|什么|怎么|如何|还是|吗[?？]$|呢[?？]$/i

/** Closed pure-neutral greeting/framing lead-in allowlist (zero factual assertions allowed). */
const CLARIFY_ALLOWED_NEUTRAL_LEAD_RE =
  /^(?:您好|你好|抱歉|不好意思|麻烦您?|为了(?:更准确地?|更好地?|方便)?(?:为您|帮您)?(?:解答|核实|确认|处理|推荐|排查)|方便的话|若方便的话|如果方便的话|关于您咨询的问题|关于这个问题)$/

/** Forbids smuggling declarative policy, offer, region, warranty, refund, or premise claims into `clarify`. */
const CLARIFY_FORBIDDEN_CLAIM_RE =
  /(?:支持|不支持|可用|不可用|能用|不能用|仅限|赠送|送您|送给|免费|包邮|优惠|折扣|满减|立减|返现|返积分|保修|质保|延保|包退|包换|包赔|包过|退款|退钱|退货|补发|换新|换货|改价|改单|修改订单|取消订单|保证|确保|承诺|确认已|已经|已完成|已发货|已处理|已到账|立即|马上|直接为您|今天下单|下单即|买一送一|永久|终身|终生|无条件|无限次|不限时|秒发|秒到|开具发票|开发票|海外|国外|境外|全球|中国大陆|大陆地区|港澳台|美区|日区|欧区|因为|由于|鉴于|既然|本店(?:提供|有|可以|能够|一律|均|都)|本商品|该商品|我们(?:提供|可以|能够|已|会|将)|包含|自带|附赠|配有|享受|享有)/i

/**
 * Constrained pure-question structure validator for `action='clarify'` (`P1-01`).
 * Rejects any multi-sentence utterance, numeric/quantity token, free-form declarative
 * lead-in clause, policy/offer/region/warranty/premise statement, or safety violation.
 */
export function isSafePureClarifyQuestion(rawText: string): boolean {
  const trimmed = rawText.normalize('NFC').trim()
  if (trimmed.length === 0 || trimmed.length > 200) return false

  // Must end with a question mark and contain ZERO internal sentence-ending punctuation,
  // line breaks, or mid-text question marks (strictly ONE single-sentence question).
  if (!/[?？]$/.test(trimmed)) return false
  const withoutTrailingQ = trimmed.slice(0, -1)
  if (/[。！!；;？?\r\n]/.test(withoutTrailingQ)) return false

  // ZERO numbers / quantities (Arabic, Chinese numerals, Unicode digits, percentages, units).
  if (extractAllNumericTokens(trimmed).all.size > 0) return false

  // Full safety scan (credentials, email, phone, HTML, external links, credential solicitation, promises).
  const safety = scanCsTextSafety(trimmed, {
    checkPhone: true,
    checkExternalLinks: true,
    checkBlanketNoRefund: true,
    checkCredentialSolicitation: true,
    checkUnauthorizedPromises: true,
  })
  if (!safety.allowed) return false

  // Forbid declarative/policy/offer/region/warranty/premise claims anywhere in the clarify text.
  if (CLARIFY_FORBIDDEN_CLAIM_RE.test(trimmed)) return false

  // Split by top-level comma clauses: at most 2 parts (`[closed neutral lead], <pure question>`).
  const clauses = trimmed
    .split(/[，,]/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0)
  if (clauses.length === 0 || clauses.length > 2) return false

  if (clauses.length === 2) {
    const [lead] = clauses
    if (!CLARIFY_ALLOWED_NEUTRAL_LEAD_RE.test(lead)) return false
  }

  const questionClause = clauses[clauses.length - 1]
  if (!CLARIFY_QUESTION_SIGNAL_RE.test(questionClause)) return false

  return true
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
    if (!value.replyText || !isSafePureClarifyQuestion(value.replyText)) {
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
