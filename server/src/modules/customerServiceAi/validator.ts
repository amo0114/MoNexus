// add-paid-customer-service-v1 (M3b / SPEC-07 / P1-01 / P1-R2-01 / Astra Decision #3):
// Deterministic runtime post-validator wrapping M2b `lib/ai/csPolicyCore.ts`.
//
// Red lines (Astra run 15 Decision #3 & Round 1/2 P1-01 / P1-R2-01):
// - Reuses `validateCsModelOutput` verbatim (`reply` requires non-empty citations subset
//   of `retainedKnowledgeItemIds`, strict groundedness, polarity & subject-number matching,
//   no blanket "已查卡密即永不退款", no refund/order-edit promises, no external links/HTML).
// - Enforces runtime deterministic `clarify` abuse guards:
//   `remainingReplies >= 1`, `clarifyConsecutive < 1`, `clarifyCountTotal < 2`,
//   1..200 chars CLOSED POSITIVE NEUTRAL CLARIFY GRAMMAR (default-deny: 100% of characters
//   must be covered by the closed neutral greeting/interrogative/topic-facet token set,
//   zero numbers, zero `.`/`。`/`！`/`!`/`；`/`;`/newlines/mid-text `?`, strictly ONE pure
//   question ending in `?`/`？` with ZERO arbitrary words — physically impossible to smuggle
//   unverified order status, stock, promo, gift, shipping, warranty, region, or policy claims!),
//   `citedKnowledgeItemIds = []`.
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

/** Closed pure-neutral greeting/framing lead-in allowlist (zero factual assertions allowed). */
const CLARIFY_ALLOWED_NEUTRAL_LEAD_RE =
  /^(?:您好|你好|抱歉|不好意思|麻烦您?|为了(?:更准确地?|更好地?|方便)?(?:为您|帮您)?(?:解答|核实|确认|处理|排查)|方便的话|若方便的话|如果方便的话|关于您咨询的问题|关于这个问题)$/

/** Question clause MUST begin with a closed neutral inquiry starter (never a declarative subject). */
const CLARIFY_ALLOWED_QUESTION_START_RE =
  /^(?:请问|能否|可否|是否|方便|请(?:补充|说明|确认|告知|提供|描述)|(?:您|你)(?:咨询|想咨询|想了解|需要|还需要|要|目前|当前|具体|使用|遇到|碰到|希望))/

const CLARIFY_QUESTION_SIGNAL_RE =
  /请问|能否|可否|是否|方便|哪一款|哪一种|哪一个|哪一方面|哪方面|哪个|哪款|哪种|哪一|哪些|哪里|什么样|什么|怎么|如何|还是|吗[?？]$|呢[?？]$/i

/**
 * Closed positive token allowlist for `action='clarify'` (`P1-R2-01` default-deny).
 * Sorted longest-first for greedy exact consumption: ANY character not covered by this
 * closed neutral inquiry vocabulary immediately rejects the clarify text!
 * Deliberately excludes ALL order-state, stock, shipping, gift, promo, price, refund,
 * warranty, region-claim, credential, and merchant-promise words.
 */
const CLARIFY_CLOSED_NEUTRAL_TOKENS: readonly string[] = [
  // Multi-char inquiry phrases & connectors
  '哪一方面', '哪一款', '哪一种', '哪一个', '哪方面', '什么样', '操作系统', '网络环境', '使用场景',
  '报错提示', '报错信息', '补充一下', '说明一下', '确认一下', '告知一下', '描述一下', '还需要',
  '客户端', '网页端', '桌面端', '移动端', 'windows', 'android', 'macos', 'linux', 'ios',
  '请问', '能否', '可否', '是否', '方便', '麻烦', '具体', '主要', '目前', '当前', '这里', '这边',
  '希望', '需要', '正在', '一下', '哪个', '哪款', '哪种', '哪一', '哪些', '哪里', '什么', '怎么',
  '如何', '还是', '或者', '以及', '关于', '针对', '的是', '是不是', '有没有', '有什么', '有哪些',
  '可以告诉', '可以说明', '可以补充', '可以确认', '可以描述', '可以提供',
  // Neutral user-side inquiry verbs
  '咨询', '了解', '选择', '选购', '购买', '使用', '遇到', '碰到', '出现', '说明', '补充', '确认',
  '核实', '告诉', '告知', '排查', '处理', '解答', '帮助', '查看', '描述', '提供',
  // Neutral generic topic-facet nouns (ZERO stock/order/gift/shipping/warranty/region/policy claims)
  '商品', '产品', '套餐', '版本', '规格', '型号', '配置', '服务', '功能', '设备', '系统', '平台',
  '软件', '终端', '环境', '地区', '区域', '场景', '用途', '需求', '问题', '报错', '提示', '现象',
  '步骤', '环节', '操作', '方式', '方面', '细节', '情况', '类型', '渠道', '内容', '信息',
  '安卓', '苹果', '电脑', '手机',
  // Closed single-char particles/pronouns/connectors ONLY
  '您', '你', '想', '要', '的', '在', '对', '和', '与', '或', '跟', '吗', '呢', '、', ' ',
].sort((a, b) => b.length - a.length)

function isCoveredByClosedNeutralClarifyVocabulary(questionBodyWithoutTrailingQ: string): boolean {
  const lower = questionBodyWithoutTrailingQ.toLowerCase()
  let idx = 0
  while (idx < lower.length) {
    let matchedLen = 0
    for (const tok of CLARIFY_CLOSED_NEUTRAL_TOKENS) {
      if (lower.startsWith(tok, idx)) {
        matchedLen = tok.length
        break
      }
    }
    if (matchedLen === 0) return false
    idx += matchedLen
  }
  return lower.length > 0
}

/**
 * Constrained closed-vocabulary pure-question validator for `action='clarify'` (`P1-01` & `P1-R2-01`).
 * Default-deny: rejects ANY multi-sentence utterance (including ASCII `.`), ANY numeric/quantity token,
 * ANY unapproved lead-in clause, and ANY single word/character outside the closed neutral inquiry vocabulary.
 */
export function isSafePureClarifyQuestion(rawText: string): boolean {
  const trimmed = rawText.normalize('NFC').trim()
  if (trimmed.length === 0 || trimmed.length > 200) return false

  // Must end with a question mark and contain ZERO internal sentence-ending punctuation
  // (including ASCII `.`), colons, line breaks, or mid-text question marks.
  if (!/[?？]$/.test(trimmed)) return false
  const withoutTrailingQ = trimmed.slice(0, -1)
  if (/[.。！!；;：:？?\r\n]/.test(withoutTrailingQ)) return false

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

  // Split by top-level comma clauses: at most 2 parts (`[closed neutral lead], <pure question>`).
  const clauses = withoutTrailingQ
    .split(/[，,]/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0)
  if (clauses.length === 0 || clauses.length > 2) return false

  if (clauses.length === 2) {
    const [lead] = clauses
    if (!CLARIFY_ALLOWED_NEUTRAL_LEAD_RE.test(lead)) return false
  }

  const questionClauseBody = clauses[clauses.length - 1]
  const questionClauseWithQ = `${questionClauseBody}？`
  if (!CLARIFY_ALLOWED_QUESTION_START_RE.test(questionClauseBody)) return false
  if (!CLARIFY_QUESTION_SIGNAL_RE.test(questionClauseWithQ)) return false

  // Closed positive token coverage: 100% of characters MUST belong to the neutral inquiry vocabulary!
  return isCoveredByClosedNeutralClarifyVocabulary(questionClauseBody)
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
