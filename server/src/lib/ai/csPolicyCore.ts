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

export const CS_VALIDATOR_VERSION = 'cs-validator-v2'
export const CS_CONTEXT_BUDGET_POLICY_VERSION = 'cs-budget-v2'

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
 * EXACT final serialized payload string plus `fixedOverheadChars` /
 * `fixedOverheadTokens` (system prompt + output schema overhead) so the reported
 * budget NEVER undercounts real wire payload length.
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
    const serializedLen = serialized.length + 1 // comma separator in JSON array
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

const VARIANT_PROMISE_RE = /(?:保证|承诺|包退|包换|必定|一定退|无条件退|秒退|永久免费|100%|全额退|直接退|免费补发|必补发|修改订单|直接改单)/i
const REGION_CLAIM_TERMS = ['海外', '全球', '港澳台', '美区', '日区', '欧区', '港区', '台区', '国外', '境外', '国际版'] as const

/**
 * Validate a merchant-authored `questionVariant` against its parent FAQ's
 * `question`, `approvedAnswer`, and `assertions` (`P1-04`):
 * - Must pass safety + policy compliance (no secrets/links/blanket no-refund/unauthorized promises).
 * - Must NOT introduce numeric commitments not covered by `question`/`approvedAnswer`/`assertions`.
 * - Must NOT introduce guarantee/promise terms not present in `approvedAnswer`.
 * - Must NOT introduce region/scope claims not present in `question`/`approvedAnswer`/`assertions`.
 */
export function validateQuestionVariantAgainstAnswer(params: {
  variant: string
  question: string
  approvedAnswer: string
  assertions: readonly CsFaqAssertion[]
}): { allowed: boolean; reasonCode?: 'variant_unapproved_promise' | 'variant_unapproved_number' | 'variant_unapproved_region' } {
  const variantNorm = params.variant.normalize('NFKC').toLowerCase()
  const answerNorm = params.approvedAnswer.normalize('NFKC').toLowerCase()
  const scopeText = [
    params.question,
    params.approvedAnswer,
    ...params.assertions.map((a) => `${a.subject} ${a.value ?? ''}`),
  ]
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()

  const promiseMatch = variantNorm.match(VARIANT_PROMISE_RE)
  if (promiseMatch && !answerNorm.includes(promiseMatch[0])) {
    return { allowed: false, reasonCode: 'variant_unapproved_promise' }
  }

  const variantNums = extractQuantities(variantNorm)
  if (variantNums.size > 0) {
    const allowedNums = extractQuantities(scopeText)
    for (const num of variantNums) {
      if (!allowedNums.has(num)) {
        return { allowed: false, reasonCode: 'variant_unapproved_number' }
      }
    }
  }

  for (const region of REGION_CLAIM_TERMS) {
    if (variantNorm.includes(region) && !scopeText.includes(region)) {
      return { allowed: false, reasonCode: 'variant_unapproved_region' }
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

const CLAUSE_SPLIT_RE = /[，。；！？,.;!?\n]+/
const NEGATION_NEAR_RE = /(?:不|无|未|禁|暂不|不可|不能|无法|没有|仅限非|不含|不支持|不允许|不提供|不退|不换)/
const QUANTITY_UNIT_RE = /\d+(?:\.\d+)?\s*(?:天|工作日|小时|分钟|秒|个月|月|年|次|个|台|人|积分|元|美元|usd|gb|tb|mb|%)/gi
const EXPLICIT_NEGATIVE_CLAUSE_RE =
  /(?:暂?不支持|不可用|不可|不能|无法|不提供|不含|禁止|不允许|不退|不换|无|未提供|不支持使用)\s*([^\s，。；！？,.;!?\n]{2,16})/g
const EXPLICIT_POSITIVE_CLAUSE_RE =
  /(?:(?<![不无未禁暂])(?:支持|可以|提供|包含|允许|可用))\s*([^\s，。；！？,.;!?\n]{2,16})/g

const STOP_SUBJECT_TOKENS = new Set([
  '支持', '不支持', '可以', '不可', '不能', '提供', '不提供', '需要', '使用', '时间', '服务', '我们',
  '商品', '订单', '平台', '店铺', '一般', '通常', '大约', '以内', '左右', '以上', '以下', '内完成',
  '完成', '处理', '分钟', '小时', '工作日', '个月', '回复', '咨询', '人工', '客服', '用户', '买家',
])

function extractQuantities(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase()
  const out = new Set<string>()
  for (const m of normalized.matchAll(QUANTITY_UNIT_RE)) {
    out.add(m[0].replace(/\s+/g, ''))
  }
  return out
}

function extractSubjectTokens(clause: string): Set<string> {
  const stripped = clause
    .normalize('NFKC')
    .toLowerCase()
    .replace(QUANTITY_UNIT_RE, ' ')
    .replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ')
    .trim()
  const tokens = new Set<string>()
  for (const seg of stripped.split(/\s+/).filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length >= 2 && !STOP_SUBJECT_TOKENS.has(seg)) tokens.add(seg)
      continue
    }
    // Extract CJK bigrams for accurate subject matching (e.g. "发货", "售后", "海外", "质保").
    const chars = [...seg]
    if (chars.length >= 2) {
      for (let i = 0; i < chars.length - 1; i += 1) {
        const bg = chars[i] + chars[i + 1]
        if (!STOP_SUBJECT_TOKENS.has(bg)) tokens.add(bg)
      }
    }
  }
  return tokens
}

function setsIntersect(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const item of a) {
    if (b.has(item)) return true
  }
  return false
}

function extractFreeTextPolarityFacts(citedFaqs: readonly CsPromptFaqItem[]): {
  negatedSubjects: Set<string>
  affirmedSubjects: Set<string>
} {
  const negatedSubjects = new Set<string>()
  const affirmedSubjects = new Set<string>()

  for (const faq of citedFaqs) {
    const clauses = faq.approvedAnswer.normalize('NFKC').toLowerCase().split(CLAUSE_SPLIT_RE).filter(Boolean)
    for (const clause of clauses) {
      for (const m of clause.matchAll(EXPLICIT_NEGATIVE_CLAUSE_RE)) {
        const subj = m[1].trim()
        if (subj.length >= 2) {
          negatedSubjects.add(subj)
          // Also capture leading 2-char stem (e.g. "海外使用" -> "海外")
          const chars = [...subj]
          if (chars.length >= 2) negatedSubjects.add(chars.slice(0, 2).join(''))
        }
      }
      if (!NEGATION_NEAR_RE.test(clause)) {
        for (const m of clause.matchAll(EXPLICIT_POSITIVE_CLAUSE_RE)) {
          const subj = m[1].trim()
          if (subj.length >= 2) {
            affirmedSubjects.add(subj)
            const chars = [...subj]
            if (chars.length >= 2) affirmedSubjects.add(chars.slice(0, 2).join(''))
          }
        }
      }
    }
  }
  // If a subject appears in both (conditional phrasing), remove from unconditional sets.
  for (const s of [...negatedSubjects]) {
    if (affirmedSubjects.has(s)) {
      negatedSubjects.delete(s)
      affirmedSubjects.delete(s)
    }
  }
  return { negatedSubjects, affirmedSubjects }
}

function checkPolarityConsistency(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
): CsValidationReasonCode | null {
  const clauses = replyText.normalize('NFKC').toLowerCase().split(CLAUSE_SPLIT_RE).filter(Boolean)

  // 1. Structured assertions check.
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

  // 2. Free-text approvedAnswer clause polarity check (even when `assertions` is empty!).
  const { negatedSubjects, affirmedSubjects } = extractFreeTextPolarityFacts(citedFaqs)
  for (const clause of clauses) {
    for (const negSubj of negatedSubjects) {
      const idx = clause.indexOf(negSubj)
      if (idx === -1) continue
      const before = clause.slice(Math.max(0, idx - 8), idx)
      const after = clause.slice(idx + negSubj.length, Math.min(clause.length, idx + negSubj.length + 6))
      if (!NEGATION_NEAR_RE.test(before) && !NEGATION_NEAR_RE.test(after)) {
        return 'polarity_mismatch_unsupported_affirmed'
      }
    }
    for (const posSubj of affirmedSubjects) {
      const idx = clause.indexOf(posSubj)
      if (idx === -1) continue
      const before = clause.slice(Math.max(0, idx - 8), idx)
      const after = clause.slice(idx + posSubj.length, Math.min(clause.length, idx + posSubj.length + 6))
      if (NEGATION_NEAR_RE.test(before) || NEGATION_NEAR_RE.test(after)) {
        return 'polarity_mismatch_supported_negated'
      }
    }
  }

  return null
}

interface ClauseNumericFact {
  quantity: string
  subjectTokens: Set<string>
}

function extractClauseNumericFacts(texts: readonly string[]): ClauseNumericFact[] {
  const facts: ClauseNumericFact[] = []
  for (const text of texts) {
    const clauses = text.normalize('NFKC').toLowerCase().split(CLAUSE_SPLIT_RE).filter(Boolean)
    for (const clause of clauses) {
      const quantities = extractQuantities(clause)
      if (quantities.size === 0) continue
      const subjectTokens = extractSubjectTokens(clause)
      for (const quantity of quantities) {
        facts.push({ quantity, subjectTokens })
      }
    }
  }
  return facts
}

function checkSubjectNumericPairing(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
  extraAllowedEvidenceTexts: readonly string[],
): CsValidationReasonCode | null {
  const replyFacts = extractClauseNumericFacts([replyText])
  if (replyFacts.length === 0) return null

  const evidenceTexts: string[] = []
  for (const faq of citedFaqs) {
    evidenceTexts.push(faq.approvedAnswer)
    for (const a of faq.assertions) {
      if (a.value) evidenceTexts.push(`${a.subject} ${a.value}`)
    }
  }
  for (const extra of extraAllowedEvidenceTexts) {
    if (extra) evidenceTexts.push(extra)
  }

  const evidenceFacts = extractClauseNumericFacts(evidenceTexts)
  const allowedQuantities = new Set(evidenceFacts.map((f) => f.quantity))

  for (const cand of replyFacts) {
    // 1. Numeric quantity must exist in cited FAQ evidence.
    if (!allowedQuantities.has(cand.quantity)) {
      return 'numeric_mismatch'
    }

    // 2. Per-subject pairing: if candidate clause names a subject (e.g. "发货" or "售后"),
    //    verify that the same subject is paired with THIS exact quantity in evidence —
    //    never swapped across two subjects (e.g. "发货 3 天，售后 10 天" -> "发货 10 天，售后 3 天").
    if (cand.subjectTokens.size > 0) {
      const sameQtyFacts = evidenceFacts.filter((e) => e.quantity === cand.quantity)
      const diffQtyFacts = evidenceFacts.filter((e) => e.quantity !== cand.quantity)
      const matchedSameQty = sameQtyFacts.some(
        (e) => e.subjectTokens.size === 0 || setsIntersect(cand.subjectTokens, e.subjectTokens),
      )
      const conflictedDiffQty = diffQtyFacts.some(
        (e) => e.subjectTokens.size > 0 && setsIntersect(cand.subjectTokens, e.subjectTokens),
      )

      if (!matchedSameQty) {
        return 'subject_value_mismatch'
      }
      if (conflictedDiffQty && !sameQtyFacts.some((e) => setsIntersect(cand.subjectTokens, e.subjectTokens))) {
        return 'subject_value_mismatch'
      }
    }
  }
  return null
}

function checkReplyGroundedInEvidence(replyText: string, citedFaqs: readonly CsPromptFaqItem[]): boolean {
  const replyTokens = extractSubjectTokens(replyText)
  const replyNums = extractQuantities(replyText)
  const evidenceTokens = new Set<string>()
  const evidenceNums = new Set<string>()

  for (const faq of citedFaqs) {
    for (const t of extractSubjectTokens(faq.approvedAnswer)) evidenceTokens.add(t)
    for (const t of extractSubjectTokens(faq.question)) evidenceTokens.add(t)
    for (const n of extractQuantities(faq.approvedAnswer)) evidenceNums.add(n)
    for (const a of faq.assertions) {
      for (const t of extractSubjectTokens(a.subject)) evidenceTokens.add(t)
      if (a.value) {
        for (const t of extractSubjectTokens(a.value)) evidenceTokens.add(t)
        for (const n of extractQuantities(a.value)) evidenceNums.add(n)
      }
    }
  }

  if (setsIntersect(replyTokens, evidenceTokens)) return true
  if (setsIntersect(replyNums, evidenceNums)) return true
  return false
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
    if (!found) return { ok: false, reason: 'citation_not_in_retained_set' }
    citedFaqs.push(found)
  }

  if (!checkReplyGroundedInEvidence(trimmedReply, citedFaqs)) {
    return { ok: false, reason: 'fact_not_grounded_in_evidence' }
  }

  const polarityErr = checkPolarityConsistency(trimmedReply, citedFaqs)
  if (polarityErr) return { ok: false, reason: polarityErr }

  const numericErr = checkSubjectNumericPairing(trimmedReply, citedFaqs, params.extraEvidenceTexts ?? [])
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
