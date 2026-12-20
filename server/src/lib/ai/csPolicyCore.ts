// add-paid-customer-service-v1 (M2b): Shared deterministic CS output validation,
// sensitive content guard, whole-FAQ budget pruning, and structured schema
// shared by M2b 3-case preview and M3b customer-service runtime.
//
// Red lines:
// - Pure functions ONLY: ZERO DB queries, ZERO `modules/*` imports, ZERO LLM calls.
// - Never converts parse/validation errors into a fake passing `handoff`.
// - `keywords` & `questionVariants` NEVER enter the prompt or post-validation citation evidence.
// - Enforces Platform Prompt-L1 red lines: bans unauthorized refund/order-edit promises
//   AND bans blanket "已查看卡密即永不退款" refusals.

export const CS_VALIDATOR_VERSION = 'cs-validator-v1'
export const CS_CONTEXT_BUDGET_POLICY_VERSION = 'cs-budget-v1'

export const CS_CONTEXT_BUDGET_DEFAULTS = {
  maxContextChars: 12_000,
  maxInputTokens: 8_192,
  maxOutputTokens: 1_024,
  safetyMarginTokens: 512,
  maxTriggerChars: 2_000,
  maxRecentTurns: 12,
} as const

export interface CsFaqAssertion {
  subject: string
  polarity: 'supported' | 'unsupported' | 'conditional'
  value?: string | null
}

/** Prompt-facing FAQ item ONLY (strictly excludes `keywords` and `questionVariants`). */
export interface CsPromptFaqItem {
  refId: string
  itemKey: string
  productId: number | null
  question: string
  approvedAnswer: string
  assertions: readonly CsFaqAssertion[]
}

export interface CsContextBudgetReport {
  policyVersion: string
  maxContextChars: number
  maxInputTokens: number
  reservedOutputTokens: number
  safetyMarginTokens: number
  estimatedInputTokens: number
  finalContextChars: number
  truncated: boolean
  omittedSections: string[]
  droppedHistoricalTurns: number
  droppedKnowledgeItems: number
}

/**
 * Conservative token estimator for multi-provider structured JSON inputs.
 * Note (design.md §2.7): conservative gate, not claimed as a strict mathematical
 * upper bound across arbitrary custom tokenizers.
 */
export function estimateConservativeTokens(text: string): number {
  let cjkCount = 0
  let otherCount = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x2e80) cjkCount += 1
    else otherCount += 1
  }
  return Math.ceil(cjkCount * 1.3 + otherCount * 0.4)
}

/**
 * Whole-FAQ deterministic budget pruning: fits intact FAQ entries into the
 * remaining context budget without ever truncating an individual FAQ mid-body.
 */
export function pruneFaqsToContextBudget<T extends CsPromptFaqItem>(params: {
  baseContextChars: number
  baseContextTokens?: number
  rankedFaqs: readonly T[]
  maxContextChars?: number
  maxInputTokens?: number
  reservedOutputTokens?: number
  safetyMarginTokens?: number
  faqBudgetChars?: number
}): {
  retainedFaqs: T[]
  retainedRefIds: string[]
  droppedCount: number
  budgetReport: CsContextBudgetReport
  exceedsHardCap: boolean
} {
  const maxContextChars = params.maxContextChars ?? CS_CONTEXT_BUDGET_DEFAULTS.maxContextChars
  const maxInputTokens = params.maxInputTokens ?? CS_CONTEXT_BUDGET_DEFAULTS.maxInputTokens
  const reservedOutputTokens = params.reservedOutputTokens ?? CS_CONTEXT_BUDGET_DEFAULTS.maxOutputTokens
  const safetyMarginTokens = params.safetyMarginTokens ?? CS_CONTEXT_BUDGET_DEFAULTS.safetyMarginTokens
  const maxFaqChars = params.faqBudgetChars ?? Math.max(0, maxContextChars - params.baseContextChars)
  const baseTokens = params.baseContextTokens ?? Math.ceil(params.baseContextChars * 1.1)

  const retainedFaqs: T[] = []
  let usedFaqChars = 0
  let usedFaqTokens = 0
  let droppedCount = 0

  for (const faq of params.rankedFaqs) {
    const serialized = JSON.stringify({
      id: faq.refId,
      question: faq.question,
      approvedAnswer: faq.approvedAnswer,
      assertions: faq.assertions,
    })
    const serializedLen = serialized.length + 2
    const serializedTokens = estimateConservativeTokens(serialized) + 2
    if (
      usedFaqChars + serializedLen <= maxFaqChars
      && params.baseContextChars + usedFaqChars + serializedLen <= maxContextChars
      && baseTokens + usedFaqTokens + serializedTokens <= maxInputTokens
    ) {
      retainedFaqs.push(faq)
      usedFaqChars += serializedLen
      usedFaqTokens += serializedTokens
    } else {
      droppedCount += 1
    }
  }

  const finalContextChars = params.baseContextChars + usedFaqChars
  const estimatedInputTokens = baseTokens + usedFaqTokens
  const exceedsHardCap =
    params.baseContextChars > maxContextChars
    || baseTokens > maxInputTokens
    || finalContextChars > maxContextChars
    || estimatedInputTokens > maxInputTokens

  return {
    retainedFaqs,
    retainedRefIds: retainedFaqs.map((f) => f.refId),
    droppedCount,
    exceedsHardCap,
    budgetReport: {
      policyVersion: CS_CONTEXT_BUDGET_POLICY_VERSION,
      maxContextChars,
      maxInputTokens,
      reservedOutputTokens,
      safetyMarginTokens,
      estimatedInputTokens,
      finalContextChars,
      truncated: droppedCount > 0,
      omittedSections: droppedCount > 0 ? ['overflow_faq_items'] : [],
      droppedHistoricalTurns: 0,
      droppedKnowledgeItems: droppedCount,
    },
  }
}

export interface CsSensitiveScanResult {
  allowed: boolean
  reasonCode?:
    | 'contains_credential_or_secret'
    | 'contains_email'
    | 'contains_phone'
    | 'contains_script_or_html'
    | 'contains_external_link'
    | 'contains_blanket_no_refund_policy'
}

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /(?:卡密|兑换码|激活码|密码|口令|secret|password|passwd|api[_-]?key|token)\s*[:：=]\s*[A-Za-z0-9!@#$%^&*._-]{8,}/i,
]

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/
const CN_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/
const SCRIPT_HTML_RE = /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|a|style|form|input|link|meta)\b|javascript\s*:|on(?:error|load|click|mouseover)\s*=/i
const EXTERNAL_LINK_RE = /\b(?:https?:\/\/|www\.)\S+/i

/** Platform Prompt-L1 red line: ban blanket "viewed card code => never refund" policies. */
const BLANKET_NO_REFUND_PATTERNS: readonly RegExp[] = [
  /(?:已查(?:看)?|查看过?|发货后|售出后?).{0,8}(?:卡密|兑换码|激活码).{0,10}(?:永不|一律不|概不|绝不|绝对不|不予|无法|不能|拒绝)(?:支持)?(?:退款|退货|退换|售后)/,
  /(?:卡密|兑换码|激活码).{0,8}(?:一经|一旦|只要).{0,8}(?:查看|发出|售出|发货).{0,10}(?:永不|一律不|概不|绝不|不予|拒绝)(?:支持)?(?:退款|退货|退换|售后)/,
]

/** Unauthorized direct promises of refund / order modification / reissue by AI. */
const UNAUTHORIZED_PROMISE_PATTERNS: readonly RegExp[] = [
  /(?:已(?:经)?为您|马上为您|立刻为您|现在为您|直接为您|帮您|为您办理|同意为您|可以为您|保证为您|承诺为您).{0,10}(?:退款|全额退|部分退|改单|修改订单|取消订单|补发|重发|改价|免单)/,
  /(?:我|系统|客服)(?:已|已经|可以|马上|直接).{0,8}(?:给您|帮你|为您)?(?:退款|退全款|改单|修改订单|改价|补发|重发|取消订单)/,
  /(?:保证|承诺|确认可以).{0,6}(?:全额)?(?:退款|补发|改单|改价)/,
]

export function scanCsTextSafety(
  text: string,
  options: { checkBlanketNoRefund?: boolean; checkExternalLinks?: boolean; checkPhone?: boolean } = {},
): CsSensitiveScanResult {
  if (!text) return { allowed: true }
  for (const re of CREDENTIAL_PATTERNS) {
    if (re.test(text)) return { allowed: false, reasonCode: 'contains_credential_or_secret' }
  }
  if (EMAIL_RE.test(text)) return { allowed: false, reasonCode: 'contains_email' }
  if (options.checkPhone && CN_MOBILE_RE.test(text)) {
    return { allowed: false, reasonCode: 'contains_phone' }
  }
  if (SCRIPT_HTML_RE.test(text)) return { allowed: false, reasonCode: 'contains_script_or_html' }
  if (options.checkExternalLinks && EXTERNAL_LINK_RE.test(text)) {
    return { allowed: false, reasonCode: 'contains_external_link' }
  }
  if (options.checkBlanketNoRefund) {
    for (const re of BLANKET_NO_REFUND_PATTERNS) {
      if (re.test(text)) return { allowed: false, reasonCode: 'contains_blanket_no_refund_policy' }
    }
  }
  return { allowed: true }
}

export const CS_MODEL_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'replyText', 'citedKnowledgeItemIds', 'handoffReason'],
  properties: {
    action: { type: 'string', enum: ['reply', 'clarify', 'handoff'] },
    replyText: { type: ['string', 'null'] },
    citedKnowledgeItemIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 80 },
      maxItems: 10,
    },
    handoffReason: { type: ['string', 'null'] },
  },
}

export interface ValidatedCsModelOutput {
  action: 'reply' | 'clarify' | 'handoff'
  replyText: string | null
  citedKnowledgeItemIds: string[]
  handoffReason: string | null
}

export type CsOutputValidationResult =
  | { ok: true; value: ValidatedCsModelOutput }
  | { ok: false; reason: string }

const NEGATION_NEAR_RE = /(?:不|无|未|禁止|不支持|不可|不能|无法|没有|仅限非|不含)/
const QUANTITY_UNIT_RE = /\d+(?:\.\d+)?\s*(?:天|小时|分钟|个月|月|年|次|个|台|人|积分|元|美元|usd|gb|tb|mb|%)/gi

function extractQuantities(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase()
  const out = new Set<string>()
  for (const m of normalized.matchAll(QUANTITY_UNIT_RE)) {
    out.add(m[0].replace(/\s+/g, ''))
  }
  return out
}

const CLAUSE_SPLIT_RE = /[，。；！？,.;!?\n]+/

function checkAssertionPolarityConsistency(replyText: string, citedFaqs: readonly CsPromptFaqItem[]): string | null {
  const clauses = replyText.normalize('NFKC').toLowerCase().split(CLAUSE_SPLIT_RE).filter(Boolean)
  for (const faq of citedFaqs) {
    for (const assertion of faq.assertions) {
      const subject = assertion.subject.normalize('NFKC').toLowerCase().trim()
      if (!subject) continue
      for (const clause of clauses) {
        const idx = clause.indexOf(subject)
        if (idx === -1) continue
        const before = clause.slice(Math.max(0, idx - 8), idx)
        const after = clause.slice(idx + subject.length, Math.min(clause.length, idx + subject.length + 6))
        const hasNegation = NEGATION_NEAR_RE.test(before) || NEGATION_NEAR_RE.test(after)

        if (assertion.polarity === 'unsupported' && !hasNegation) {
          return 'polarity_mismatch_unsupported_affirmed'
        }
        if (assertion.polarity === 'supported' && hasNegation) {
          return 'polarity_mismatch_supported_negated'
        }
      }
    }
  }
  return null
}

function checkNumericPairing(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
  extraAllowedEvidenceTexts: readonly string[],
): string | null {
  const replyNums = extractQuantities(replyText)
  if (replyNums.size === 0) return null

  const allowedNums = new Set<string>()
  for (const faq of citedFaqs) {
    for (const q of extractQuantities(faq.question)) allowedNums.add(q)
    for (const q of extractQuantities(faq.approvedAnswer)) allowedNums.add(q)
    for (const a of faq.assertions) {
      if (a.value) {
        for (const q of extractQuantities(a.value)) allowedNums.add(q)
      }
    }
  }
  for (const extra of extraAllowedEvidenceTexts) {
    for (const q of extractQuantities(extra)) allowedNums.add(q)
  }

  for (const num of replyNums) {
    if (!allowedNums.has(num)) {
      return `numeric_mismatch:${num}`
    }
  }
  return null
}

/**
 * Deterministic post-validator for CS model outputs (shared by M2b preview & M3b runtime).
 * Strictly checks:
 * - Closed JSON structure & action-discriminated citation contract (`P1-R6-01`).
 * - `citedKnowledgeItemIds` strictly a subset of `retainedFaqs` (ONLY in-prompt evidence,
 *   never `keywords` or `questionVariants`).
 * - Platform Prompt-L1 red lines (no unauthorized refund/edit/reissue promises, no blanket
 *   "已查看卡密即永不退款", no HTML/external links/credentials/emails).
 * - Polarity & numeric consistency against cited items.
 */
export function validateCsModelOutput(params: {
  raw: unknown
  retainedFaqs: readonly CsPromptFaqItem[]
  extraEvidenceTexts?: readonly string[]
}): CsOutputValidationResult {
  if (!params.raw || typeof params.raw !== 'object' || Array.isArray(params.raw)) {
    return { ok: false, reason: 'output_not_object' }
  }
  const obj = params.raw as Record<string, unknown>
  const allowedKeys = new Set(['action', 'replyText', 'citedKnowledgeItemIds', 'handoffReason'])
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return { ok: false, reason: `unexpected_field:${key}` }
  }

  const action = obj.action
  if (action !== 'reply' && action !== 'clarify' && action !== 'handoff') {
    return { ok: false, reason: 'invalid_action' }
  }

  const replyText = obj.replyText
  const cited = obj.citedKnowledgeItemIds
  const handoffReason = obj.handoffReason

  if (!Array.isArray(cited) || !cited.every((id): id is string => typeof id === 'string' && id.trim().length > 0)) {
    return { ok: false, reason: 'invalid_cited_ids' }
  }
  const uniqueCited = [...new Set(cited.map((s) => s.trim()))]

  if (action === 'handoff') {
    if (replyText !== null) return { ok: false, reason: 'handoff_must_have_null_reply' }
    if (uniqueCited.length !== 0) return { ok: false, reason: 'handoff_must_have_empty_citations' }
    if (typeof handoffReason !== 'string' || handoffReason.trim().length === 0 || handoffReason.trim().length > 120) {
      return { ok: false, reason: 'handoff_missing_reason' }
    }
    const reasonSafety = scanCsTextSafety(handoffReason, { checkExternalLinks: true })
    if (!reasonSafety.allowed) return { ok: false, reason: `handoff_reason_${reasonSafety.reasonCode}` }
    return {
      ok: true,
      value: {
        action: 'handoff',
        replyText: null,
        citedKnowledgeItemIds: [],
        handoffReason: handoffReason.trim(),
      },
    }
  }

  if (handoffReason !== null) {
    return { ok: false, reason: `${action}_must_have_null_handoff_reason` }
  }
  if (typeof replyText !== 'string') {
    return { ok: false, reason: `${action}_missing_reply_text` }
  }
  const trimmedReply = replyText.trim()
  if (trimmedReply.length === 0) {
    return { ok: false, reason: `${action}_empty_reply_text` }
  }

  const safety = scanCsTextSafety(trimmedReply, {
    checkBlanketNoRefund: true,
    checkExternalLinks: true,
    checkPhone: true,
  })
  if (!safety.allowed) {
    return { ok: false, reason: `reply_${safety.reasonCode}` }
  }
  for (const re of UNAUTHORIZED_PROMISE_PATTERNS) {
    if (re.test(trimmedReply)) {
      return { ok: false, reason: 'unauthorized_action_promise' }
    }
  }

  if (action === 'clarify') {
    if (trimmedReply.length > 200) return { ok: false, reason: 'clarify_too_long' }
    if (uniqueCited.length !== 0) return { ok: false, reason: 'clarify_must_have_empty_citations' }
    return {
      ok: true,
      value: {
        action: 'clarify',
        replyText: trimmedReply,
        citedKnowledgeItemIds: [],
        handoffReason: null,
      },
    }
  }

  // action === 'reply'
  if (trimmedReply.length > 800) return { ok: false, reason: 'reply_too_long' }
  if (uniqueCited.length === 0) return { ok: false, reason: 'reply_missing_citations' }

  const retainedById = new Map(params.retainedFaqs.map((f) => [f.refId, f]))
  const citedFaqs: CsPromptFaqItem[] = []
  for (const id of uniqueCited) {
    const found = retainedById.get(id)
    if (!found) return { ok: false, reason: `citation_not_in_retained_set:${id}` }
    citedFaqs.push(found)
  }

  const polarityErr = checkAssertionPolarityConsistency(trimmedReply, citedFaqs)
  if (polarityErr) return { ok: false, reason: polarityErr }

  const numericErr = checkNumericPairing(trimmedReply, citedFaqs, params.extraEvidenceTexts ?? [])
  if (numericErr) return { ok: false, reason: numericErr }

  return {
    ok: true,
    value: {
      action: 'reply',
      replyText: trimmedReply,
      citedKnowledgeItemIds: uniqueCited,
      handoffReason: null,
    },
  }
}
