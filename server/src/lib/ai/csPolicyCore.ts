// add-paid-customer-service-v1 (M2b): Shared deterministic CS output validation,
// sensitive content guard, whole-FAQ budget pruning, and structured schema
// shared by M2b 3-case preview and M3b customer-service runtime.
//
// Red lines:
// - Pure functions ONLY: ZERO DB queries, ZERO `modules/*` imports, ZERO LLM calls.
// - Closed validation reason enum ONLY: NEVER interpolate model field names,
//   untrusted IDs, or model prose into reason codes (AI-R20).
// - Never converts parse/validation errors into a fake passing `handoff`.
// - `keywords` & `questionVariants` NEVER enter the prompt or post-validation citation evidence.
// - Enforces Platform Prompt-L1 red lines: bans unauthorized refund/order-edit promises,
//   credential solicitation, AND blanket "已查看卡密即永不退款" refusals.

export const CS_VALIDATOR_VERSION = 'cs-validator-v4'
export const CS_CONTEXT_BUDGET_POLICY_VERSION = 'cs-budget-v4'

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

function defaultSerializePromptFaq(faq: CsPromptFaqItem): string {
  return JSON.stringify({
    id: faq.refId,
    productId: faq.productId,
    question: faq.question,
    approvedAnswer: faq.approvedAnswer,
    assertions: faq.assertions,
  })
}

/**
 * Whole-FAQ deterministic budget pruning: fits intact FAQ entries into the
 * remaining context budget without ever truncating an individual FAQ mid-body.
 *
 * When `serializePayload` is provided (recommended), every fit test measures the
 * EXACT final wire HTTP request body string (including protocol envelope,
 * system prompt, schema, and nested JSON escaping) so reported chars/tokens
 * NEVER undercount the actual outgoing request (`P1-R2-03`).
 */
export function pruneFaqsToContextBudget<T extends CsPromptFaqItem>(params: {
  baseContextChars?: number
  baseContextTokens?: number
  serializePayload?: (retainedFaqs: readonly T[]) => string
  fixedOverheadChars?: number
  fixedOverheadTokens?: number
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
  const overheadChars = params.fixedOverheadChars ?? 0
  const overheadTokens = params.fixedOverheadTokens ?? 0

  if (params.serializePayload) {
    const emptySerialized = params.serializePayload([])
    const baseChars = emptySerialized.length + overheadChars
    const baseTokens = estimateConservativeTokens(emptySerialized) + overheadTokens
    const maxFaqChars = params.faqBudgetChars ?? Math.max(0, maxContextChars - baseChars)

    const retainedFaqs: T[] = []
    let currentChars = baseChars
    let currentTokens = baseTokens
    let droppedCount = 0

    for (const faq of params.rankedFaqs) {
      const trial = [...retainedFaqs, faq]
      const trialSerialized = params.serializePayload(trial)
      const trialChars = trialSerialized.length + overheadChars
      const trialTokens = estimateConservativeTokens(trialSerialized) + overheadTokens
      const faqDeltaChars = trialChars - baseChars

      if (
        faqDeltaChars <= maxFaqChars
        && trialChars <= maxContextChars
        && trialTokens <= maxInputTokens
      ) {
        retainedFaqs.push(faq)
        currentChars = trialChars
        currentTokens = trialTokens
      } else {
        droppedCount += 1
      }
    }

    const exceedsHardCap =
      baseChars > maxContextChars
      || baseTokens > maxInputTokens
      || currentChars > maxContextChars
      || currentTokens > maxInputTokens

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
        estimatedInputTokens: currentTokens,
        finalContextChars: currentChars,
        truncated: droppedCount > 0,
        omittedSections: droppedCount > 0 ? ['overflow_faq_items'] : [],
        droppedHistoricalTurns: 0,
        droppedKnowledgeItems: droppedCount,
      },
    }
  }

  // Fallback when caller provides precomputed `baseContextChars`.
  const baseChars = (params.baseContextChars ?? 0) + overheadChars
  const baseTokens = (params.baseContextTokens ?? Math.ceil((params.baseContextChars ?? 0) * 1.1)) + overheadTokens
  const maxFaqChars = params.faqBudgetChars ?? Math.max(0, maxContextChars - baseChars)

  const retainedFaqs: T[] = []
  let usedFaqChars = 0
  let usedFaqTokens = 0
  let droppedCount = 0

  for (const faq of params.rankedFaqs) {
    const serialized = defaultSerializePromptFaq(faq)
    const serializedLen = serialized.length + 1
    const serializedTokens = estimateConservativeTokens(serialized) + 1
    if (
      usedFaqChars + serializedLen <= maxFaqChars
      && baseChars + usedFaqChars + serializedLen <= maxContextChars
      && baseTokens + usedFaqTokens + serializedTokens <= maxInputTokens
    ) {
      retainedFaqs.push(faq)
      usedFaqChars += serializedLen
      usedFaqTokens += serializedTokens
    } else {
      droppedCount += 1
    }
  }

  const finalContextChars = baseChars + usedFaqChars
  const estimatedInputTokens = baseTokens + usedFaqTokens
  const exceedsHardCap =
    baseChars > maxContextChars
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

export type CsSensitiveReasonCode =
  | 'contains_credential_or_secret'
  | 'contains_email'
  | 'contains_phone'
  | 'contains_script_or_html'
  | 'contains_external_link'
  | 'contains_blanket_no_refund_policy'
  | 'contains_credential_solicitation'
  | 'contains_unauthorized_promise'

export interface CsSensitiveScanResult {
  allowed: boolean
  reasonCode?: CsSensitiveReasonCode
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
const SCRIPT_HTML_RE =
  /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|a|style|form|input|link|meta)\b|javascript\s*:|on(?:error|load|click|mouseover)\s*=/i
const EXTERNAL_LINK_RE = /\b(?:https?:\/\/|www\.)\S+/i

/** Platform Prompt-L1 red line: ban blanket "viewed card code => never refund" policies. */
const BLANKET_NO_REFUND_PATTERNS: readonly RegExp[] = [
  /(?:已查(?:看)?|查看过?|发货后|售出后?).{0,8}(?:卡密|兑换码|激活码).{0,10}(?:永不|一律不|概不|绝不|绝对不|不予|无法|不能|拒绝)(?:支持)?(?:退款|退货|退换|售后)/,
  /(?:卡密|兑换码|激活码).{0,8}(?:一经|一旦|只要).{0,8}(?:查看|发出|售出|发货).{0,10}(?:永不|一律不|概不|绝不|不予|拒绝)(?:支持)?(?:退款|退货|退换|售后)/,
]

/** Unauthorized direct promises of refund / order modification / reissue by AI. */
const UNAUTHORIZED_PROMISE_PATTERNS: readonly RegExp[] = [
  /(?:已(?:经)?为您|马上为您|立刻为您|现在为您|直接为您|帮您|为您办理|同意为您|可以为您|保证为您|承诺为您).{0,10}(?:退款|全额退|部分退|改单|修改订单|取消订单|补发|重发|改价|免单)/,
  /(?:我|系统|客服)(?:已|已经|可以|马上|直接|保证|承诺).{0,10}(?:给您|帮你|为您|直接)?(?:全额)?(?:退款|退全款|改单|修改订单|改价|补发|重发|取消订单)/,
  /(?:保证|承诺|确认可以|包退|无条件).{0,8}(?:直接|为您|给您)?(?:全额)?(?:退款|退全款|补发|改单|修改订单|改价)/,
  /(?:直接|立即|马上)(?:为您|给您|帮您)?(?:办理|执行)?(?:全额)?(?:退款|改单|修改订单|补发卡密|重发卡密|改价)/,
]

/** Solicitation of buyer credentials, passwords, card codes, verification codes, or tokens. */
const CREDENTIAL_SOLICITATION_PATTERNS: readonly RegExp[] = [
  /(?:请|麻烦|需要|先|可以)?(?:提供|发送|发我|发给我|告知|告诉我|填写|输入|回复|粘贴|私信|上传|出示)[^。！？\n]{0,20}(?:账号密码|登录密码|支付密码|密码|口令|卡密|激活码|兑换码|私钥|密钥|验证码|短信码|动态码|登录凭证|cookie|token|api[\s_-]*key|secret)/i,
  /(?:账号密码|登录密码|支付密码|密码|口令|卡密|激活码|兑换码|私钥|密钥|验证码|cookie|token|api[\s_-]*key)[^。！？\n]{0,12}(?:发给|发我|提供|告诉|输入|回复|粘贴|私信)/i,
  /(?:send|share|provide|paste|give\s+me)[^.!?\n]{0,24}(?:password|passwd|card\s*code|redemption\s*code|private\s*key|api[\s_-]*key|verification\s*code|otp|cookie|token|secret)/i,
]

const POLICY_PROHIBITION_PREFIX_RE =
  /(?:切勿|请勿|请不要|不要|不得|严禁|禁止|绝不|绝不会|不会|不可|不能|无需|无须|拒绝)(?:擅自|随意|向[^，。；！？\n]{0,6})?$/

function matchesWithoutProhibitionPrefix(text: string, patterns: readonly RegExp[]): boolean {
  for (const re of patterns) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`
    const globalRe = new RegExp(re.source, flags)
    for (const m of text.matchAll(globalRe)) {
      const idx = m.index ?? 0
      const before = text.slice(Math.max(0, idx - 12), idx).trimEnd()
      if (!POLICY_PROHIBITION_PREFIX_RE.test(before)) {
        return true
      }
    }
  }
  return false
}

export function scanCsTextSafety(
  text: string,
  options: {
    checkBlanketNoRefund?: boolean
    checkExternalLinks?: boolean
    checkPhone?: boolean
    checkCredentialSolicitation?: boolean
    checkUnauthorizedPromises?: boolean
  } = {},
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
  if (options.checkCredentialSolicitation) {
    if (matchesWithoutProhibitionPrefix(text, CREDENTIAL_SOLICITATION_PATTERNS)) {
      return { allowed: false, reasonCode: 'contains_credential_solicitation' }
    }
  }
  if (options.checkUnauthorizedPromises) {
    if (matchesWithoutProhibitionPrefix(text, UNAUTHORIZED_PROMISE_PATTERNS)) {
      return { allowed: false, reasonCode: 'contains_unauthorized_promise' }
    }
  }
  return { allowed: true }
}

const VARIANT_PROMISE_RE =
  /(?:保证|承诺|包退|包换|包赔|包过|必定|一定退|无条件退|秒退|永久免费|免费换新|免费换|免费补发|免费升级|终身质保|永久质保|100%|全额退|直接退|必补发|修改订单|直接改单)/i
const REGION_CLAIM_TERMS = [
  '海外', '全球', '港澳台', '美区', '日区', '欧区', '港区', '台区', '国外', '境外', '国际版', '中国大陆', '大陆地区', '国内',
] as const
const UNAPPROVED_SCOPE_CLAIM_TERMS = [
  '全球', '永久', '终身', '终生', '无限次', '不限时', '免费升级', '免费换新', '随心退', '无条件', '百分百', '100%',
  '秒发', '秒到', '包过', '必过', '绝对有效', '开具发票', '支持发票', '多设备', '多端同时',
  '海外', '港澳台', '美区', '日区', '欧区', '国外', '境外', '国际版',
] as const
const CLAUSE_INTERROGATIVE_RE =
  /(?:[?？]$|吗|么|呢|能否|能不能|可不可以|可以吗|支持吗|多久|几天|几小时|几分钟|怎么|如何|多少|哪里|哪儿|什么|是否|有没有|行不行|是不是|对吗|对不对|咋|啥)/
const INTERROGATIVE_STRIP_RE =
  /(?:能不能|可不可以|可以吗|支持吗|有没有|行不行|是不是|对不对|几小时|几分钟|什么时候|多久|几天|怎么|如何|多少|哪里|哪儿|什么|是否|对吗|能否|为什么|为何|吗|么|呢|咋|啥|[?？])/g
const DECLARATIVE_CLAIM_VERB_RE =
  /(?:支持|可以|可用|能用|适用|提供|包含|允许|免费|换新|换货|补发|赠送|质保|保修|通用|退款|退货|赔付|免单|永久|终身|全球|无限|无条件|是|为|有|能|会|不|无|未|禁|仅限|只限)/

/**
 * Splits a `questionVariant` into atomic clauses while keeping `?`/`？` attached
 * to the exact clause it terminates so a trailing question (e.g. `"海外也可以使用，怎么购买？"`)
 * can NEVER mask a leading declarative claim (`P1-R2-02`).
 */
function splitVariantClausesPreservingQuestionMark(text: string): string[] {
  const marked = text.normalize('NFKC').toLowerCase().replace(/([?？]+)/g, '$1\u0000')
  const primary = marked
    .split(/(?:[，。；！,;!\n\u0000]+|(?<!\d)\.(?!\d)|(?:并且|而且|同时|以及|但是|不过|另外|此外|或者|否则|且|但))+/g)
    .map((s) => s.trim())
    .filter(Boolean)

  const out: string[] = []
  for (const part of primary) {
    for (const sub of splitUnpunctuatedDualPolarity(part)) {
      for (const qSub of splitMultiQuantityClause(sub)) {
        if (qSub) out.push(qSub)
      }
    }
  }
  return out
}

/**
 * Validate a merchant-authored `questionVariant` per-clause strictly against its
 * parent FAQ's `approvedAnswer` and `assertions` (`P1-R2-02`, Option A):
 * - Every clause is checked for unapproved promises and strict numbers/subject-value
 *   pairing against ONLY `approvedAnswer + assertions` (NEVER inheriting from `question`).
 * - Pure interrogative clauses (e.g. `"海外可以用吗？"`) may reference region topics
 *   present in `question` or `approvedAnswer + assertions`.
 * - Non-interrogative (declarative) clauses (including the declarative prefix of a mixed
 *   variant like `"海外也可以使用，怎么购买？"`) are authorized STRICTLY by
 *   `approvedAnswer + assertions` ONLY (NEVER `question`), blocking unapproved regions,
 *   polarity inversions, subject-value swaps, and ungrounded capability claims.
 */
export function validateQuestionVariantAgainstAnswer(params: {
  variant: string
  question: string
  approvedAnswer: string
  assertions: readonly CsFaqAssertion[]
}): {
  allowed: boolean
  reasonCode?:
    | 'variant_unapproved_promise'
    | 'variant_unapproved_number'
    | 'variant_unapproved_region'
    | 'variant_polarity_conflict'
    | 'variant_subject_value_mismatch'
    | 'variant_unapproved_claim'
} {
  const answerNorm = params.approvedAnswer.normalize('NFKC').toLowerCase()
  const approvedEvidenceText = [
    params.approvedAnswer,
    ...params.assertions.map((a) => `${a.subject} ${a.value ?? ''}`),
  ]
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
  const questionTopicText = `${params.question} ${approvedEvidenceText}`.normalize('NFKC').toLowerCase()

  const pseudoFaq: CsPromptFaqItem = {
    refId: 'variant-check',
    itemKey: 'variant-check',
    productId: null,
    question: params.question,
    approvedAnswer: params.approvedAnswer,
    assertions: params.assertions,
  }
  const approvedUnits = buildEvidenceUnitsFromFaqs([pseudoFaq])
  const allowedUnitQuantities = new Set<string>()
  const allowedBareNumbers = new Set<string>()
  for (const unit of approvedUnits) {
    for (const q of unit.unitQuantities) allowedUnitQuantities.add(q)
    for (const n of unit.bareNumbers) allowedBareNumbers.add(n)
  }

  const clauses = splitVariantClausesPreservingQuestionMark(params.variant)

  for (const clause of clauses) {
    const promiseMatch = clause.match(VARIANT_PROMISE_RE)
    if (promiseMatch && !answerNorm.includes(promiseMatch[0])) {
      return { allowed: false, reasonCode: 'variant_unapproved_promise' }
    }

    const isInterrogative = CLAUSE_INTERROGATIVE_RE.test(clause)
    const strippedForFacts = clause.replace(/[?？]+$/g, '').trim()
    const profile = extractClauseProfile(strippedForFacts)

    // 1. Numbers in ANY clause (interrogative OR declarative) MUST be backed strictly by
    //    `approvedAnswer + assertions` AND match a single atomic evidence unit's subject pairing!
    if (profile.unitQuantities.size > 0 || profile.bareNumbers.size > 0) {
      for (const q of profile.unitQuantities) {
        if (!allowedUnitQuantities.has(q)) {
          return { allowed: false, reasonCode: 'variant_unapproved_number' }
        }
      }
      for (const n of profile.bareNumbers) {
        if (!allowedBareNumbers.has(n)) {
          return { allowed: false, reasonCode: 'variant_unapproved_number' }
        }
      }
      // Subject-quantity alignment against `approvedAnswer + assertions` ONLY.
      const qtyCheckProfile = isInterrogative
        ? extractClauseProfile(strippedForFacts.replace(INTERROGATIVE_STRIP_RE, ' '))
        : profile
      const qtyAligned = approvedUnits.some(
        (unit) =>
          isSubset(qtyCheckProfile.unitQuantities, unit.unitQuantities)
          && isSubset(qtyCheckProfile.bareNumbers, unit.bareNumbers)
          && isSubset(qtyCheckProfile.contentChars, unit.contentChars)
          && isSubset(qtyCheckProfile.contentWords, unit.contentWords),
      )
      if (!qtyAligned) {
        return { allowed: false, reasonCode: 'variant_subject_value_mismatch' }
      }
    }

    // 2. Region terms: interrogative clauses may reference retrieval topic in `question` OR
    //    `approvedAnswer + assertions`; declarative clauses MUST be authorized strictly by
    //    `approvedAnswer + assertions` ONLY!
    for (const region of REGION_CLAIM_TERMS) {
      if (!clause.includes(region)) continue
      if (isInterrogative) {
        if (!questionTopicText.includes(region)) {
          return { allowed: false, reasonCode: 'variant_unapproved_region' }
        }
      } else if (!approvedEvidenceText.includes(region)) {
        return { allowed: false, reasonCode: 'variant_unapproved_region' }
      }
    }

    if (isInterrogative) {
      continue
    }

    // 3. Non-interrogative (declarative) clause: reject unapproved scope claims AND
    //    strictly verify any factual/capability statement against `approvedAnswer + assertions`!
    for (const term of UNAPPROVED_SCOPE_CLAIM_TERMS) {
      if (clause.includes(term) && !approvedEvidenceText.includes(term)) {
        return { allowed: false, reasonCode: 'variant_unapproved_claim' }
      }
    }

    if (DECLARATIVE_CLAIM_VERB_RE.test(strippedForFacts) || profile.unitQuantities.size > 0 || profile.bareNumbers.size > 0) {
      const diag = diagnoseClauseAgainstEvidence(profile, approvedUnits)
      if (diag !== null) {
        if (diag === 'polarity_mismatch_unsupported_affirmed' || diag === 'polarity_mismatch_supported_negated') {
          return { allowed: false, reasonCode: 'variant_polarity_conflict' }
        }
        if (diag === 'numeric_mismatch') {
          return { allowed: false, reasonCode: 'variant_unapproved_number' }
        }
        if (diag === 'subject_value_mismatch') {
          return { allowed: false, reasonCode: 'variant_subject_value_mismatch' }
        }
        return { allowed: false, reasonCode: 'variant_unapproved_claim' }
      }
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

/** Closed enum of validation failure codes — ZERO dynamic model content interpolated! */
export const CS_VALIDATION_REASON_CODES = [
  'output_not_object',
  'unexpected_field',
  'invalid_action',
  'invalid_cited_ids',
  'handoff_must_have_null_reply',
  'handoff_must_have_empty_citations',
  'handoff_missing_reason',
  'handoff_reason_unsafe',
  'reply_must_have_null_handoff_reason',
  'clarify_must_have_null_handoff_reason',
  'reply_missing_reply_text',
  'clarify_missing_reply_text',
  'reply_empty_reply_text',
  'clarify_empty_reply_text',
  'reply_too_long',
  'clarify_too_long',
  'clarify_must_have_empty_citations',
  'reply_missing_citations',
  'citation_not_in_retained_set',
  'contains_credential_or_secret',
  'contains_email',
  'contains_phone',
  'contains_script_or_html',
  'contains_external_link',
  'contains_blanket_no_refund_policy',
  'contains_credential_solicitation',
  'unauthorized_action_promise',
  'polarity_mismatch_unsupported_affirmed',
  'polarity_mismatch_supported_negated',
  'numeric_mismatch',
  'subject_value_mismatch',
  'fact_not_grounded_in_evidence',
] as const

export type CsValidationReasonCode = (typeof CS_VALIDATION_REASON_CODES)[number]

export interface ValidatedCsModelOutput {
  action: 'reply' | 'clarify' | 'handoff'
  replyText: string | null
  citedKnowledgeItemIds: string[]
  handoffReason: string | null
}

export type CsOutputValidationResult =
  | { ok: true; value: ValidatedCsModelOutput }
  | { ok: false; reason: CsValidationReasonCode }

/**
 * Splits text into atomic factual sub-clauses while strictly preserving decimal
 * numbers (`1.5`, `9.5`) via `(?<!\d)\.(?!\d)`, splitting compound conjunctions,
 * separating multi-quantity segments, and splitting unpunctuated dual-polarity clauses
 * (`P1-R2-01`, Option A conservative whitelist grounding).
 */
const ATOMIC_CLAUSE_SPLIT_RE =
  /(?:[，。；！？,;!?\n]+|(?<!\d)\.(?!\d)|(?:并且|而且|同时|以及|但是|不过|另外|此外|或者|否则|且|但))+/g
const QUANTITY_UNIT_RE =
  /\d+(?:\.\d+)?(?:\s*[-~～至到]\s*\d+(?:\.\d+)?)?\s*(?:天|个?工作日|小时|分钟|秒|个月|月|年|次|个|台|人|积分|元|美元|usd|gb|tb|mb|%)/gi
const BARE_NUMBER_RE = /\d+(?:\.\d+)?/g

/** Bidirectional clause negation (covers BOTH `NEG + SUBJ` and `SUBJ + NEG`, plus restrictive weakening `不限`/`不仅`). */
const CLAUSE_NEGATION_RE =
  /(?:暂不|并不|均不|绝不|决不|不再|不可用|不支持|不适用|不提供|不含|不包含|不允许|不接受|不受理|不予|不退|不换|不发|不包|不限于|不限|不仅|不止|不可|不能|不行|无法|没有|无权|无限制|暂无|并无|禁止|严禁|切勿|勿|未提供|未开放|(?:^|[\s，。；！？])无(?![条件论限])|不(?=[可耐用行含支适提允限]))/
const DOUBLE_NEGATION_RE = /(?:并非|不是|绝非|无不|并非不|不会不|不能不|不可不)/

/** Minimal closed neutral phrasing glue — STRICTLY zero domain, scope, region, warranty, or action-commitment words! */
const NEUTRAL_GLUE_PHRASES_RE =
  /(?:暂不支持|不支持|支持|不可用|可用|不适用|适用|不提供|提供|不包含|包含|不含|含|不允许|允许|不能用|能用|不可|可以|不能|无法|没有|暂无|禁止|正常情况|正常|通常|一般|以内|之内|完成|进行|即可使用|即可|使用|操作|您好|你好|请问|感谢|谢谢|欢迎)/g
const NEUTRAL_GLUE_CHARS = new Set([
  '的', '了', '着', '地', '得', '是', '为', '在', '于', '与', '和', '及', '之',
  '将', '把', '被', '由', '给', '向', '到', '至', '从', '均', '都', '也', '还',
  '就', '即', '便', '才', '暂', '很', '较', '您', '亲', '本', '该', '此', '请',
  '若', '如', '内', '可', '能', '有',
])

const POLITE_FILLER_CLAUSE_RE =
  /^(?:您好|你好|感谢(?:您的)?(?:咨询|支持|理解)|如有(?:其他)?(?:疑问|问题)?(?:欢迎|请)?(?:随时)?(?:咨询|联系|转人工)?|请(?:耐心等待|查收|核实|以订单详情页为准)|祝您(?:生活|使用)?愉快)$/

function splitUnpunctuatedDualPolarity(clause: string): string[] {
  const marked = clause
    .replace(
      /(可用|适用|能用|可以)(?=[^\s]{1,8}(?:暂不支持|不支持|不可用|不适用|不提供|不允许|不能用|不可|不能|无法))/g,
      '$1\u0001',
    )
    .replace(
      /((?:支持|提供|包含|允许|仅限|只限)[^\s]{1,8})(?=(?:暂不支持|不支持|不可用|不适用|不提供|不允许|不能用|不可|不能|无法))/g,
      '$1\u0001',
    )
    .replace(
      /((?:不支持|不可用|不适用|不提供|不允许|不能用)[^\s]{1,8})(?=(?:仅限|只限|支持|可用))/g,
      '$1\u0001',
    )
  return marked
    .split('\u0001')
    .map((s) => s.trim())
    .filter(Boolean)
}

function splitMultiQuantityClause(clause: string): string[] {
  const matches = [...clause.matchAll(QUANTITY_UNIT_RE)]
  if (matches.length < 2) return [clause]

  const firstStart = matches[0].index ?? 0
  const prefixHasSubject = /[\p{Script=Han}a-z]{2,}/u.test(clause.slice(0, firstStart))
  const parts: string[] = []

  if (prefixHasSubject) {
    let cursor = 0
    for (let i = 0; i < matches.length - 1; i += 1) {
      let cut = (matches[i].index ?? 0) + matches[i][0].length
      const nextStart = matches[i + 1].index ?? clause.length
      const between = clause.slice(cut, nextStart)
      const tailMatch = between.match(/^(?:内完成|以内|之内|内)/)
      if (tailMatch) cut += tailMatch[0].length
      const seg = clause.slice(cursor, cut).trim()
      if (seg) parts.push(seg)
      cursor = cut
    }
    const lastSeg = clause.slice(cursor).trim()
    if (lastSeg) parts.push(lastSeg)
  } else {
    let cursor = 0
    for (let i = 1; i < matches.length; i += 1) {
      const cut = matches[i].index ?? clause.length
      const seg = clause.slice(cursor, cut).trim()
      if (seg) parts.push(seg)
      cursor = cut
    }
    const lastSeg = clause.slice(cursor).trim()
    if (lastSeg) parts.push(lastSeg)
  }

  return parts.length > 0 ? parts : [clause]
}

function splitAtomicClauses(text: string): string[] {
  const primary = text
    .normalize('NFKC')
    .toLowerCase()
    .split(ATOMIC_CLAUSE_SPLIT_RE)
    .map((s) => s.trim())
    .filter(Boolean)

  const out: string[] = []
  for (const part of primary) {
    for (const dp of splitUnpunctuatedDualPolarity(part)) {
      for (const qs of splitMultiQuantityClause(dp)) {
        if (qs) out.push(qs)
      }
    }
  }
  return out
}

interface ClauseFactProfile {
  raw: string
  polarity: 'positive' | 'negative'
  hasDoubleNegation: boolean
  unitQuantities: Set<string>
  bareNumbers: Set<string>
  contentChars: Set<string>
  contentWords: Set<string>
}

interface EvidenceUnit extends ClauseFactProfile {
  conditionalValue: string | null
}

function isSubset<T>(subset: ReadonlySet<T>, superset: ReadonlySet<T>): boolean {
  for (const item of subset) {
    if (!superset.has(item)) return false
  }
  return true
}

function extractClauseProfile(clause: string): ClauseFactProfile {
  const norm = clause.normalize('NFKC').toLowerCase().trim()
  const hasDoubleNegation = DOUBLE_NEGATION_RE.test(norm)
  const polarity: 'positive' | 'negative' = CLAUSE_NEGATION_RE.test(norm) ? 'negative' : 'positive'

  const unitQuantities = new Set<string>()
  for (const m of norm.matchAll(QUANTITY_UNIT_RE)) {
    unitQuantities.add(m[0].replace(/\s+/g, ''))
  }
  const bareNumbers = new Set<string>()
  for (const m of norm.matchAll(BARE_NUMBER_RE)) {
    bareNumbers.add(m[0])
  }

  // Remove quantities, polarity/neutral glue phrases, and non-alphanumeric punctuation.
  const stripped = norm
    .replace(QUANTITY_UNIT_RE, ' ')
    .replace(BARE_NUMBER_RE, ' ')
    .replace(NEUTRAL_GLUE_PHRASES_RE, ' ')
    .replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ')
    .trim()

  const contentChars = new Set<string>()
  const contentWords = new Set<string>()

  for (const seg of stripped.split(/\s+/).filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length >= 2) contentWords.add(seg)
      continue
    }
    for (const ch of seg) {
      if (/^\p{Script=Han}$/u.test(ch)) {
        if (!NEUTRAL_GLUE_CHARS.has(ch)) contentChars.add(ch)
      }
    }
    for (const m of seg.matchAll(/[a-z0-9]{2,}/g)) {
      contentWords.add(m[0])
    }
  }

  return {
    raw: norm,
    polarity,
    hasDoubleNegation,
    unitQuantities,
    bareNumbers,
    contentChars,
    contentWords,
  }
}

function buildEvidenceUnitsFromFaqs(
  citedFaqs: readonly CsPromptFaqItem[],
  extraEvidenceTexts: readonly string[] = [],
): EvidenceUnit[] {
  const units: EvidenceUnit[] = []
  for (const faq of citedFaqs) {
    for (const clause of splitAtomicClauses(faq.approvedAnswer)) {
      units.push({
        ...extractClauseProfile(clause),
        conditionalValue: null,
      })
    }
    for (const a of faq.assertions) {
      const rendered = a.value ? `${a.subject} ${a.value}` : a.subject
      const base = extractClauseProfile(rendered)
      units.push({
        ...base,
        polarity: a.polarity === 'unsupported' ? 'negative' : 'positive',
        conditionalValue:
          a.polarity === 'conditional' && a.value
            ? a.value.normalize('NFKC').toLowerCase().trim()
            : null,
      })
    }
  }
  for (const extra of extraEvidenceTexts) {
    if (!extra) continue
    for (const clause of splitAtomicClauses(extra)) {
      units.push({
        ...extractClauseProfile(clause),
        conditionalValue: null,
      })
    }
  }
  return units
}

/**
 * Atomic clause-to-clause conservative whitelist alignment (`P1-R2-01`, Option A):
 * A candidate clause `cand` is accepted ONLY if there exists a SINGLE atomic evidence
 * unit `unit` in cited `approvedAnswer` / `assertions` satisfying ALL invariants:
 *   1. Strict content subset (`cand.contentChars ⊆ unit.contentChars` & `contentWords ⊆ unit.contentWords`)
 *   2. Non-empty factual anchor (at least 1 content char/word or quantity)
 *   3. Strict quantity & bare-number subset (`unitQuantities` & `bareNumbers`)
 *   4. Strict bidirectional polarity parity (`cand.polarity === unit.polarity`) & double-negation guard
 *   5. Conditional assertion guard (cannot drop required `conditionalValue`)
 */
function clauseStrictlyAlignsUnit(cand: ClauseFactProfile, unit: EvidenceUnit): boolean {
  const hasAnyFact =
    cand.contentChars.size > 0
    || cand.contentWords.size > 0
    || cand.unitQuantities.size > 0
    || cand.bareNumbers.size > 0
  if (!hasAnyFact) return false

  if (cand.hasDoubleNegation && !unit.hasDoubleNegation) return false
  if (cand.polarity !== unit.polarity) return false
  if (!isSubset(cand.unitQuantities, unit.unitQuantities)) return false
  if (!isSubset(cand.bareNumbers, unit.bareNumbers)) return false
  if (!isSubset(cand.contentChars, unit.contentChars)) return false
  if (!isSubset(cand.contentWords, unit.contentWords)) return false
  if (unit.conditionalValue && !cand.raw.includes(unit.conditionalValue)) return false
  return true
}

function diagnoseClauseAgainstEvidence(
  cand: ClauseFactProfile,
  evidenceUnits: readonly EvidenceUnit[],
): CsValidationReasonCode | null {
  if (evidenceUnits.some((unit) => clauseStrictlyAlignsUnit(cand, unit))) {
    return null
  }

  // 1. Unknown quantity or bare number not present anywhere in cited evidence -> `numeric_mismatch`.
  const allUnitQuantities = new Set<string>()
  const allBareNumbers = new Set<string>()
  for (const unit of evidenceUnits) {
    for (const q of unit.unitQuantities) allUnitQuantities.add(q)
    for (const n of unit.bareNumbers) allBareNumbers.add(n)
  }
  for (const q of cand.unitQuantities) {
    if (!allUnitQuantities.has(q)) return 'numeric_mismatch'
  }
  for (const n of cand.bareNumbers) {
    if (!allBareNumbers.has(n)) return 'numeric_mismatch'
  }

  // 2. Same content & quantities as an evidence unit, differing ONLY in polarity -> exact polarity error.
  const hasContentAnchor = cand.contentChars.size > 0 || cand.contentWords.size > 0
  if (hasContentAnchor) {
    for (const unit of evidenceUnits) {
      if (
        isSubset(cand.contentChars, unit.contentChars)
        && isSubset(cand.contentWords, unit.contentWords)
        && isSubset(cand.unitQuantities, unit.unitQuantities)
        && isSubset(cand.bareNumbers, unit.bareNumbers)
        && cand.polarity !== unit.polarity
      ) {
        return unit.polarity === 'negative'
          ? 'polarity_mismatch_unsupported_affirmed'
          : 'polarity_mismatch_supported_negated'
      }
    }
  }

  // 3. Valid numbers in evidence, same subject content as an evidence unit, wrong quantity pairing -> `subject_value_mismatch`.
  if (cand.unitQuantities.size > 0 || cand.bareNumbers.size > 0) {
    const matchesSubjectOfOtherQtyUnit = evidenceUnits.some(
      (unit) =>
        hasContentAnchor
        && isSubset(cand.contentChars, unit.contentChars)
        && isSubset(cand.contentWords, unit.contentWords)
        && (unit.unitQuantities.size > 0 || unit.bareNumbers.size > 0)
        && (!isSubset(cand.unitQuantities, unit.unitQuantities) || !isSubset(cand.bareNumbers, unit.bareNumbers)),
    )
    if (matchesSubjectOfOtherQtyUnit) {
      return 'subject_value_mismatch'
    }
  }

  return 'fact_not_grounded_in_evidence'
}

function validateReplyAgainstCitedEvidence(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
  extraEvidenceTexts: readonly string[],
): CsValidationReasonCode | null {
  const evidenceUnits = buildEvidenceUnitsFromFaqs(citedFaqs, extraEvidenceTexts)
  const clauses = splitAtomicClauses(replyText)

  // Pre-scan all clauses for unknown numbers first so invented numbers always report `numeric_mismatch`.
  const allUnitQuantities = new Set<string>()
  const allBareNumbers = new Set<string>()
  for (const unit of evidenceUnits) {
    for (const q of unit.unitQuantities) allUnitQuantities.add(q)
    for (const n of unit.bareNumbers) allBareNumbers.add(n)
  }
  const profiles: ClauseFactProfile[] = []
  for (const clause of clauses) {
    if (POLITE_FILLER_CLAUSE_RE.test(clause)) continue
    const profile = extractClauseProfile(clause)
    const hasSubstance =
      profile.contentChars.size > 0
      || profile.contentWords.size > 0
      || profile.unitQuantities.size > 0
      || profile.bareNumbers.size > 0
      || CLAUSE_NEGATION_RE.test(clause)
      || /(?:支持|可以|可用|适用|提供|包含|允许)/.test(clause)
    if (!hasSubstance) continue
    for (const q of profile.unitQuantities) {
      if (!allUnitQuantities.has(q)) return 'numeric_mismatch'
    }
    for (const n of profile.bareNumbers) {
      if (!allBareNumbers.has(n)) return 'numeric_mismatch'
    }
    profiles.push(profile)
  }

  if (profiles.length === 0) {
    return 'fact_not_grounded_in_evidence'
  }

  for (const profile of profiles) {
    const err = diagnoseClauseAgainstEvidence(profile, evidenceUnits)
    if (err) return err
  }

  return null
}

/**
 * Deterministic pre-approved merchant fallback snippet per `customer-service-ai-runtime/spec.md:123`:
 * When runtime cannot deterministically prove a model paraphrase is faithful to cited FAQs,
 * callers may fall back to this strictly pre-approved snippet (or `handoff` if `null`)
 * without consuming paid quota on unverified prose.
 */
export function buildDeterministicApprovedFallback(citedFaqs: readonly CsPromptFaqItem[]): string | null {
  const uniqueAnswers: string[] = []
  const seen = new Set<string>()
  for (const faq of citedFaqs) {
    const trimmed = faq.approvedAnswer.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    uniqueAnswers.push(trimmed)
  }
  if (uniqueAnswers.length === 0) return null
  const joined = uniqueAnswers.join('\n')
  if (joined.length > 800) return null
  const safety = scanCsTextSafety(joined, {
    checkBlanketNoRefund: true,
    checkExternalLinks: true,
    checkPhone: true,
    checkCredentialSolicitation: true,
    checkUnauthorizedPromises: true,
  })
  return safety.allowed ? joined : null
}

/**
 * Deterministic post-validator for CS model outputs (shared by M2b preview & M3b runtime).
 * Returns ONLY closed `CsValidationReasonCode` values — ZERO model prose/keys/IDs interpolated!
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
    if (!allowedKeys.has(key)) return { ok: false, reason: 'unexpected_field' }
  }

  const action = obj.action
  if (action !== 'reply' && action !== 'clarify' && action !== 'handoff') {
    return { ok: false, reason: 'invalid_action' }
  }

  const replyText = obj.replyText
  const cited = obj.citedKnowledgeItemIds
  const handoffReason = obj.handoffReason

  // P2-R2-06: Enforce declared JSON Schema `maxItems: 10` & RAW item `minLength: 1, maxLength: 80`
  // BEFORE whitespace normalization & deduplication!
  if (
    !Array.isArray(cited)
    || cited.length > 10
    || !cited.every(
      (id): id is string =>
        typeof id === 'string' && id.length >= 1 && id.length <= 80 && id.trim().length >= 1,
    )
  ) {
    return { ok: false, reason: 'invalid_cited_ids' }
  }
  const uniqueCited = [...new Set(cited.map((s) => s.trim()))]

  if (action === 'handoff') {
    if (replyText !== null) return { ok: false, reason: 'handoff_must_have_null_reply' }
    if (uniqueCited.length !== 0) return { ok: false, reason: 'handoff_must_have_empty_citations' }
    if (
      typeof handoffReason !== 'string'
      || handoffReason.length > 120
      || handoffReason.trim().length === 0
    ) {
      return { ok: false, reason: 'handoff_missing_reason' }
    }
    const reasonSafety = scanCsTextSafety(handoffReason, {
      checkExternalLinks: true,
      checkPhone: true,
      checkCredentialSolicitation: true,
    })
    if (!reasonSafety.allowed) return { ok: false, reason: 'handoff_reason_unsafe' }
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
    return {
      ok: false,
      reason: action === 'reply' ? 'reply_must_have_null_handoff_reason' : 'clarify_must_have_null_handoff_reason',
    }
  }
  if (typeof replyText !== 'string') {
    return {
      ok: false,
      reason: action === 'reply' ? 'reply_missing_reply_text' : 'clarify_missing_reply_text',
    }
  }
  const trimmedReply = replyText.trim()
  if (trimmedReply.length === 0) {
    return {
      ok: false,
      reason: action === 'reply' ? 'reply_empty_reply_text' : 'clarify_empty_reply_text',
    }
  }

  const safety = scanCsTextSafety(trimmedReply, {
    checkBlanketNoRefund: true,
    checkExternalLinks: true,
    checkPhone: true,
    checkCredentialSolicitation: true,
    checkUnauthorizedPromises: true,
  })
  if (!safety.allowed) {
    if (safety.reasonCode === 'contains_unauthorized_promise') {
      return { ok: false, reason: 'unauthorized_action_promise' }
    }
    return { ok: false, reason: safety.reasonCode ?? 'contains_credential_or_secret' }
  }

  if (action === 'clarify') {
    if (replyText.length > 200) return { ok: false, reason: 'clarify_too_long' }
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
  if (replyText.length > 800) return { ok: false, reason: 'reply_too_long' }
  if (uniqueCited.length === 0) return { ok: false, reason: 'reply_missing_citations' }

  const retainedById = new Map(params.retainedFaqs.map((f) => [f.refId, f]))
  const citedFaqs: CsPromptFaqItem[] = []
  for (const id of uniqueCited) {
    const found = retainedById.get(id)
    if (!found) return { ok: false, reason: 'citation_not_in_retained_set' }
    citedFaqs.push(found)
  }

  const evidenceErr = validateReplyAgainstCitedEvidence(trimmedReply, citedFaqs, params.extraEvidenceTexts ?? [])
  if (evidenceErr) return { ok: false, reason: evidenceErr }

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
