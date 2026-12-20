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

export const CS_VALIDATOR_VERSION = 'cs-validator-v8'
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
  /(?:保证|承诺|包退|包换|包赔|包过|延保|上门安装|上门服务|赠送|送会员|送卡密|免费送|免费试用|先试后买|先用后付|买一送一|返现|返积分|必定|一定退|无条件退|秒退|永久免费|免费换新|免费换|免费补发|免费升级|终身质保|永久质保|100%|全额退|直接退|必补发|修改订单|直接改单)/i
const REGION_CLAIM_TERMS = [
  '海外', '全球', '港澳台', '美区', '日区', '欧区', '港区', '台区', '国外', '境外', '国际版', '中国大陆', '大陆地区', '国内',
] as const
const UNAPPROVED_SCOPE_CLAIM_TERMS = [
  '全球', '永久', '终身', '终生', '无限次', '不限时', '免费升级', '免费换新', '免费试用', '延保', '上门安装', '上门服务',
  '随心退', '无条件', '百分百', '100%', '秒发', '秒到', '包过', '必过', '绝对有效', '开具发票', '支持发票',
  '多设备', '多端同时',
] as const

/**
 * Unified whole-sentence closed pure-interrogative grammar (`P1-R2-02` Round 8):
 * - ONE single source of truth for polar & wh question tokens shared by BOTH
 *   `splitVariantClauses` and `isClosedPureInterrogativeClause` (zero drift!).
 * - Explicitly constrains EVERY prefix before a question token (`isNeutralQuestionPrefix`)
 *   and EVERY suffix after a question token (`isValidQuestionSuffix`), plus chained
 *   hidden assertions before `吗`/`嘛` & tag questions (`对吗`/`是吗`/`行吗`/`好吗`).
 * - Preserves rate-unit slashes (`100 Mb/s`, `100 MB/s`, `100 次/天`) before clause
 *   splitting (`P2-R7-01`), while still splitting non-unit statement slashes (`/`/`／`).
 * - Detects full-width (`０-９`) & Unicode decimal/other numbers (`\p{Nd}\p{Nl}\p{No}`)
 *   inside `extractAllNumericTokens` while keeping NFC + case + superscript lossless
 *   exact fact verification untouched (`P1-R7-01`, `P1-R2-01`).
 */
const DECLARATIVE_STARTER_RE =
  /^(?:那么|这么|所以|因此|于是|可见|说明|总之|其实|显然|确实|当然|肯定|必定|一定|绝对|无论|不管|不论|凡是|只要|先|购买就|买就|下单就|付款就)/
const CORRELATIVE_OR_SEQUENTIAL_DECLARATIVE_RE =
  /(?:(多少|什么|哪里|哪儿|多久|怎么|如何|几[天个次]).*\1|先[^?？]{1,16}再|决定是否|看是否|确认是否|判断是否|(?:买|充|满)[^?？]{1,8}(?:送|返|减)|无论|不管|不论|凡是|只要|(?:什么|哪里|哪儿|哪个|哪种|多久|几天|多少|怎么|如何|什么时候)[^?？]{0,8}(?:都|均|一律|通通|全部|就|也(?:可以|能|支持|可用|行|送|退|换)))/

const UNIFIED_POLAR_TOKENS = [
  '可不可以', '能不能用', '可不可用', '需不需要', '支不支持', '包不包括',
  '能不能', '行不行', '是不是', '对不对', '好不好', '要不要', '会不会', '有没有',
  '用不用', '算不算', '含不含', '能否', '是否',
] as const

const UNIFIED_WH_TOKENS = [
  '什么时候', '几小时', '几分钟', '多少天', '多少钱',
  '多久', '几天', '怎么', '如何', '哪里', '哪儿', '哪家', '哪个', '哪种',
  '为什么', '为何', '什么', '咋', '啥',
] as const

const POLAR_TOKEN_ALT = UNIFIED_POLAR_TOKENS.join('|')
const WH_TOKEN_ALT = `${UNIFIED_WH_TOKENS.join('|')}|多少(?=[天时分秒个次钱块元积分]|[?？]*$)`

const ANY_EMBEDDED_QUESTION_RE = new RegExp(`(?:${POLAR_TOKEN_ALT}|${WH_TOKEN_ALT})`)
const WHOLE_YESNO_QUESTION_RE = /^[^?？。！!]+(?:吗|嘛)[?？]*$/
const WHOLE_POLAR_QUESTION_RE = new RegExp(
  `^([^?？。！!]{0,12})(${POLAR_TOKEN_ALT})([^?？。！!]{0,20})[?？]*$`,
)
const WHOLE_WH_QUESTION_RE = new RegExp(
  `^([^?？。！!]{0,12})(${WH_TOKEN_ALT})([^?？。！!]{0,20})[?？]*$`,
)

const INTERROGATIVE_STRIP_RE = new RegExp(
  `(?:${POLAR_TOKEN_ALT}|${WH_TOKEN_ALT}|可以吗|支持吗|对吗|是吗|行吗|好吗|真的吗|没错吗|(?:吗|嘛|呢)(?=[?？]*$)|[?？])`,
  'g',
)

const NEUTRAL_BUYER_PREFIX_WORDS_RE =
  /(?:请问一下|请问下|请问|想咨询一下|想咨询|咨询一下|咨询|想问一下|想问下|想问|问一下|问下|已经?下单|已经?购买|已经?付款|已经?支付|已经?到期|已经?过期|已买|买完|买了|下单|购买|付款|支付|到期|过期|续费|激活|发货|使用|以后|之后|后|大概|一般|通常|正常情况下?|这个商品|该商品|本商品|这款商品|这款|这个|商品|产品|订单|卡密|需要|要)/g

const PREFIX_DECLARATIVE_MARKER_RE =
  /(?:支持|可以|可用|能用|适用|通用|有效(?!期)|提供|包含|含有|允许|开放|开通|覆盖|兼容|适配|免费|试用|赠送|(?<![发配传推])送|返现|返积分|返利|享|延保|质保|保修|上门|定制|包退|包换|包赔|包过|包邮|包安装|必定|一定|肯定|绝对|保证|承诺|直接|立即|马上|随时|永久|终身|终生|全球|全额|无条件|也|都|均|就|即|已|已经|能够|(?<![功性智技产动潜无万可])能(?![力源量])|(?<![机学体社误理])会(?![员议话场])|(?<![所拥原自现已])有(?!效期)|(?<![但还只就])是|作为|成为|即为|均为|皆为|属于|不(?!知道)|(?<![绝])无(?!法)|未|禁|非|仅|只|才|再|先|决定|至少|以上|以下|以内|超过)/

const SUFFIX_EMBEDDED_ADDITIVE_CLAIM_RE =
  /(?:也可以|也能|也支持|也可用|也适用|也提供|也包含|也允许|也开通|也免费|也送|也赠|也返|也退|也换|也行)/
const SUFFIX_EMBEDDED_CAPABILITY_RE =
  /(?:可以使用|可以用|可用|能用|支持|适用|通用|提供|包含|允许|开通|开放|免费|试用|赠送|延保|上门|定制)/
const SELF_COMPLETE_WH_TOKENS = new Set(['多少钱', '多少天'])

const TAG_QUESTION_SPLIT_RE = /^(.{2,30}?)((?:对吗|是吗|真的吗|没错吗)[?？]*)$/
const CHAINED_CAPABILITY_YESNO_RE =
  /^(.{0,12}(?:(?:也可以|也能|可以|(?<![功性智技产动潜无万可])能(?![力源量])|支持|适用|直接|正常)[^?？。！!吗嘛]{0,6}(?:使用|用)|可用|适用|通用|有效(?!期)|没问题))((?:需要|要|会|可以|能|支持|提供|包含|允许|还|顺便|包邮|加价|加钱|收费|扣费|绑|预约|排队|赠送|送|返|退|换|补|对|是|行|好|真的|没错)[^?？。！!吗嘛]{0,20}(?:吗|嘛)[?？]*)$/
const CHAINED_VERB_OBJ_YESNO_RE =
  /^(.{0,10}(?:支持|提供|包含|允许|开通|开放)[^?？。！!吗嘛]{1,12})((?:需要|要(?:加|收|扣|绑|填|等|排|预|买|另|额)|会(?:加|涨|扣|收|封|限|卡|慢|掉|影)|还(?:要|需|能|会|可|支|送|赠|包|含|有|带)|可以|能|顺便|包邮|加价|加钱|收费|预约|排队|赠送|对|是|行|好)[^?？。！!吗嘛]{0,16}(?:吗|嘛)[?？]*)$/

const NON_NEUTRAL_PHRASE_MARKER_RE =
  /(?:支持|可以|可用|能用|适用|提供|包含|允许|免费|试用|换|退|补|赠|送|返|保|享|安装|上门|决定|先|是|为|有|能|会|不|无|未|禁|非|仅|只|需|须|才|至少|以上|以下|以内|超过|保证|承诺)/

const RATE_UNIT_SLASH_SENTINEL = '\u0002'
const ASCII_RATE_UNIT_SLASH_RE =
  /(?<=(?<![A-Za-z])(?:[KMGT]?[Bb]))\/(?=(?:s|sec|min|h|hr|d|day)(?![A-Za-z]))/g
const CN_RATE_UNIT_SLASH_RE =
  /(?<=[0-9０-９]\s*(?:次|个|台|人|积分|元|块|美元|USD|usd|GB|TB|MB|KB|Mb|Gb|Kb|条|单|份|张))\/(?=(?:秒|分钟|小时|天|日|周|个月|月|年|人|台|次|单|账号|设备))/g

const ARABIC_QUANTITY_UNIT_RE =
  /\d+(?:\.\d+)?[²³¹⁰⁴⁵⁶⁷⁸⁹]*(?:\s*[-~～至到]\s*\d+(?:\.\d+)?[²³¹⁰⁴⁵⁶⁷⁸⁹]*)?\s*(?:天|个?工作日|小时|分钟|秒|个月|月|年|周|星期|日|次|个|台|人|积分|元|块|折|倍|单|件|份|张|套|美元|USD|usd|MB\/s|Mb\/s|GB\/s|Gb\/s|KB\/s|Kb\/s|TB\/s|Tb\/s|MBps|Mbps|GBps|Gbps|KBps|Kbps|TBps|Tbps|GB|TB|MB|KB|Mb|Gb|Kb|%)(?:\/(?:秒|分钟|小时|天|日|周|个月|月|年|人|台|次|单|账号|设备))?/g
const CHINESE_QUANTITY_UNIT_RE =
  /[零〇一二两三四五六七八九十百千万亿半壹贰叁肆伍陆柒捌玖拾佰仟萬]+\s*(?:天|个?工作日|小时|分钟|秒|个月|月|年|周|星期|日|次|个|台|人|折|积分|元|块|单|件|份|张|套|倍)/g
const BARE_NUMBER_RE = /\d+(?:\.\d+)?[²³¹⁰⁴⁵⁶⁷⁸⁹]*/g
const RESIDUAL_UNICODE_NUMBER_RE = /[\p{Nd}\p{Nl}\p{No}]+/gu

function isNeutralQuestionPrefix(
  prefix: string,
  questionNormalized: string,
  answerExact: string,
): boolean {
  const trimmed = prefix.trim()
  if (!trimmed) return true
  if (trimmed.length > 12) return false
  if (extractAllNumericTokens(trimmed).all.size > 0) return false

  const stripped = trimmed.replace(NEUTRAL_BUYER_PREFIX_WORDS_RE, '').trim()
  if (PREFIX_DECLARATIVE_MARKER_RE.test(stripped)) {
    return false
  }
  if (!stripped) {
    return true
  }
  const residualExact = normalizeApprovedFactExact(stripped)
  if (!residualExact) return true
  return (
    isUnnegatedContiguousSubstring(residualExact, questionNormalized)
    || isUnnegatedContiguousSubstring(residualExact, answerExact)
  )
}

function isValidQuestionSuffix(
  token: string,
  suffix: string,
  questionNormalized: string,
  answerExact: string,
  approvedFragments: ReadonlySet<string>,
): boolean {
  const trimmed = suffix.replace(/[?？]+$/g, '').trim()
  if (!trimmed) return true

  const trimmedExact = normalizeApprovedFactExact(trimmed)
  if (trimmedExact && approvedFragments.has(trimmedExact)) {
    return true
  }

  if (SUFFIX_EMBEDDED_ADDITIVE_CLAIM_RE.test(trimmed)) {
    return false
  }
  if (SELF_COMPLETE_WH_TOKENS.has(token) && SUFFIX_EMBEDDED_CAPABILITY_RE.test(trimmed)) {
    return false
  }

  const capMatch = trimmed.match(SUFFIX_EMBEDDED_CAPABILITY_RE)
  if (capMatch && typeof capMatch.index === 'number' && capMatch.index > 0) {
    const beforeCap = trimmed.slice(0, capMatch.index).trim()
    if (/^(?:正常|直接|继续)/.test(beforeCap)) return false
    const beforeExact = normalizeApprovedFactExact(beforeCap)
    const isBareTopic =
      beforeExact.length > 0
      && beforeExact.length <= 8
      && !PREFIX_DECLARATIVE_MARKER_RE.test(beforeCap)
      && (isUnnegatedContiguousSubstring(beforeExact, questionNormalized)
        || isUnnegatedContiguousSubstring(beforeExact, answerExact))
    if (!isBareTopic) {
      return false
    }
  }

  return true
}

function splitChainedYesNoAssertion(
  part: string,
  approvedFragments: ReadonlySet<string>,
  questionNormalized: string,
  answerExact: string,
): [string, string] | null {
  if (!WHOLE_YESNO_QUESTION_RE.test(part)) return null
  const bodyWithoutParticle = part.replace(/(?:吗|嘛)[?？]*$/g, '').trim()
  const bodyExact = normalizeApprovedFactExact(bodyWithoutParticle)
  if (bodyExact && (approvedFragments.has(bodyExact) || isExactClauseSpanInAnswer(bodyExact, answerExact))) {
    return null
  }

  const tagMatch = part.match(TAG_QUESTION_SPLIT_RE)
  if (tagMatch) {
    const [, lead = '', tail = ''] = tagMatch
    const leadTrim = lead.trim()
    const leadExact = normalizeApprovedFactExact(leadTrim)
    if (
      leadTrim
      && !(leadExact && approvedFragments.has(leadExact))
      && !isNeutralQuestionPrefix(leadTrim, questionNormalized, answerExact)
    ) {
      return [leadTrim, tail.trim()]
    }
  }

  const capChain = part.match(CHAINED_CAPABILITY_YESNO_RE)
  if (capChain) {
    return [capChain[1].trim(), capChain[2].trim()]
  }

  const verbObjChain = part.match(CHAINED_VERB_OBJ_YESNO_RE)
  if (verbObjChain) {
    return [verbObjChain[1].trim(), verbObjChain[2].trim()]
  }

  return null
}

function isClosedPureInterrogativeClause(
  clause: string,
  questionNormalized: string,
  answerExact: string,
  approvedFragments: ReadonlySet<string>,
): boolean {
  const trimmed = clause.trim()
  if (!trimmed) return false
  if (/[。！!]$/.test(trimmed)) return false
  if (DECLARATIVE_STARTER_RE.test(trimmed)) return false
  if (CORRELATIVE_OR_SEQUENTIAL_DECLARATIVE_RE.test(trimmed)) return false

  const polarMatch = trimmed.match(WHOLE_POLAR_QUESTION_RE)
  if (polarMatch) {
    const [, prefix = '', token = '', suffix = ''] = polarMatch
    return (
      isNeutralQuestionPrefix(prefix, questionNormalized, answerExact)
      && isValidQuestionSuffix(token, suffix, questionNormalized, answerExact, approvedFragments)
    )
  }

  const whMatch = trimmed.match(WHOLE_WH_QUESTION_RE)
  if (whMatch) {
    const [, prefix = '', token = '', suffix = ''] = whMatch
    return (
      isNeutralQuestionPrefix(prefix, questionNormalized, answerExact)
      && isValidQuestionSuffix(token, suffix, questionNormalized, answerExact, approvedFragments)
    )
  }

  if (WHOLE_YESNO_QUESTION_RE.test(trimmed)) {
    if (splitChainedYesNoAssertion(trimmed, approvedFragments, questionNormalized, answerExact) !== null) {
      return false
    }
    return true
  }

  return false
}

/**
 * Splits a `questionVariant` into atomic clauses while preserving case, NFC, and
 * recognized rate-unit slashes (`100 Mb/s`, `100 MB/s`, `100 次/天`), preserving
 * trailing `?`/`？`/`。`/`！`/`!` markers, splitting on ALL separators (commas,
 * enumeration comma `、`, semicolons, non-time colons `:`/`：`, dashes, pipes/non-unit
 * slashes, Han-space-Han), and splitting non-neutral declarative prefixes before ANY
 * unified polar/wh/yes-no/tag question marker (`P1-R2-02`, `P2-R7-01`).
 */
function splitVariantClauses(
  variant: string,
  questionNormalized: string,
  answerExact: string,
  approvedFragments: ReadonlySet<string>,
): string[] {
  const marked = variant
    .normalize('NFC')
    .replace(ASCII_RATE_UNIT_SLASH_RE, RATE_UNIT_SLASH_SENTINEL)
    .replace(CN_RATE_UNIT_SLASH_RE, RATE_UNIT_SLASH_SENTINEL)
    .replace(/([?？。！!]+)/g, '$1\u0000')
    .replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '\u0000')

  const primary = marked
    .split(
      /(?:[，、；：,;\n\u0000]+|(?<![0-9０-９]):(?![0-9０-９])|(?<![0-9０-９])\.(?![0-9０-９])|(?:——|—|--|[|｜／/])+|(?:并且|而且|同时|以及|但是|不过|另外|此外|或者|否则|且|但))+/g,
    )
    .map((s) => s.replaceAll(RATE_UNIT_SLASH_SENTINEL, '/').trim())
    .filter(Boolean)

  const out: string[] = []
  for (const part of primary) {
    const qMatch = part.match(ANY_EMBEDDED_QUESTION_RE)
    if (qMatch && typeof qMatch.index === 'number' && qMatch.index > 0) {
      const prefix = part.slice(0, qMatch.index).trim()
      const suffix = part.slice(qMatch.index).trim()
      if (prefix && !isNeutralQuestionPrefix(prefix, questionNormalized, answerExact)) {
        out.push(prefix)
        if (suffix) out.push(suffix)
        continue
      }
    }
    const chainedYesNo = splitChainedYesNoAssertion(part, approvedFragments, questionNormalized, answerExact)
    if (chainedYesNo) {
      out.push(chainedYesNo[0], chainedYesNo[1])
      continue
    }
    out.push(part)
  }
  return out
}

/**
 * Validate a merchant-authored `questionVariant` strictly under Option A (`P1-R2-02` Round 7):
 * - Whole-sentence anchored pure-interrogative grammar ONLY (rejects correlative promotions
 *   like `买多少送多少`, sequential clauses `先免费试用再决定是否购买`, enumeration comma &
 *   embedded `是否`/`能否` declarative prefixes).
 * - NFC + case-preserving numeric/unit/superscript validation strictly against `approvedAnswer + assertions`.
 * - Non-interrogative clauses are **default-deny**: accepted ONLY for lossless exact matches of
 *   approved units or short un-negated neutral search substrings of `question`.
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
  const answerNorm = params.approvedAnswer.normalize('NFC')
  const approvedEvidenceText = [
    params.approvedAnswer,
    ...params.assertions.map((a) => `${a.subject} ${a.value ?? ''}`),
  ]
    .join(' ')
    .normalize('NFC')
  const questionNorm = params.question.normalize('NFC')
  const questionTopicText = `${questionNorm} ${approvedEvidenceText}`
  const questionNormalized = normalizeApprovedFactExact(params.question)
  const answerExact = normalizeApprovedFactExact(params.approvedAnswer)

  const pseudoFaq: CsPromptFaqItem = {
    refId: 'variant-check',
    itemKey: 'variant-check',
    productId: null,
    question: params.question,
    approvedAnswer: params.approvedAnswer,
    assertions: params.assertions,
  }
  const approvedFragments = buildApprovedFragmentSet([pseudoFaq])
  const approvedNumeric = extractAllNumericTokens(approvedEvidenceText)
  const clauses = splitVariantClauses(params.variant, questionNormalized, answerExact, approvedFragments)
  if (clauses.length === 0) {
    return { allowed: false, reasonCode: 'variant_unapproved_claim' }
  }

  for (const clause of clauses) {
    const promiseMatch = clause.match(VARIANT_PROMISE_RE)
    if (promiseMatch && !answerNorm.toLowerCase().includes(promiseMatch[0].toLowerCase())) {
      return { allowed: false, reasonCode: 'variant_unapproved_promise' }
    }

    const isInterrogative = isClosedPureInterrogativeClause(
      clause,
      questionNormalized,
      answerExact,
      approvedFragments,
    )
    const strippedForFacts = clause.replace(/[?？。！!]+$/g, '').trim()

    // 1. Arabic/Chinese numbers, superscripts, and case-sensitive units in ANY clause MUST exist
    //    in `approvedAnswer + assertions` and align losslessly with the approved answer or an assertion!
    const clauseNumeric = extractAllNumericTokens(strippedForFacts)
    if (clauseNumeric.all.size > 0) {
      for (const tok of clauseNumeric.all) {
        if (!approvedNumeric.all.has(tok)) {
          return { allowed: false, reasonCode: 'variant_unapproved_number' }
        }
      }
      const coreText = isInterrogative
        ? strippedForFacts.replace(INTERROGATIVE_STRIP_RE, ' ').trim()
        : strippedForFacts
      const coreExact = normalizeApprovedFactExact(coreText)
      const exactApprovedMatch =
        approvedFragments.has(coreExact)
        || (isInterrogative && coreExact.length > 0 && isExactClauseSpanInAnswer(coreExact, answerExact))
      if (!exactApprovedMatch) {
        return { allowed: false, reasonCode: 'variant_subject_value_mismatch' }
      }
    }

    // 2. Region terms: pure interrogatives may reference `question` OR `approvedAnswer + assertions`;
    //    non-interrogatives are authorized strictly by `approvedAnswer + assertions` ONLY!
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
      for (const term of UNAPPROVED_SCOPE_CLAIM_TERMS) {
        if (clause.includes(term) && !questionTopicText.includes(term)) {
          return { allowed: false, reasonCode: 'variant_unapproved_claim' }
        }
      }
      continue
    }

    // 3. Non-interrogative clause — DEFAULT DENY:
    //    (a) Lossless exact match of an approved whole unit from `approvedAnswer + assertions`!
    const exactClause = normalizeApprovedFactExact(strippedForFacts)
    if (exactClause && approvedFragments.has(exactClause)) {
      continue
    }

    //    (b) Short neutral search noun phrase appearing as an un-negated contiguous substring of `question`
    //        (zero claim/polarity/condition words, zero numbers, zero unapproved scope claims).
    const isShortNeutralQuestionTopic =
      exactClause.length >= 2
      && exactClause.length <= 12
      && clauseNumeric.all.size === 0
      && !NON_NEUTRAL_PHRASE_MARKER_RE.test(strippedForFacts)
      && isUnnegatedContiguousSubstring(exactClause, questionNormalized)
    if (isShortNeutralQuestionTopic) {
      continue
    }

    // Otherwise REJECT with accurate diagnostic code.
    const diag = diagnoseRejectedReply(strippedForFacts, [pseudoFaq])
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
 * Lossless (injective) NFC + case-preserving normalization for Option A exact fact matching
 * (`P1-R2-01` Round 7):
 * - Uses `NFC` ONLY (NEVER `NFKC` -> preserves superscripts `10²` ≠ `102` and exact Unicode semantics!).
 * - Preserves ASCII case (`100 Mb/s` ≠ `100 MB/s`, `100 Mbps` ≠ `100 MBps`, `A套餐` ≠ `B套餐`).
 * - STRICTLY PRESERVES range/comparison/sign symbols (`-`, `~`, `<`, `>`, `=`, `+`, `/`, `%`, `.`)
 *   and ALL interior punctuation (`，`, `、`, `：`, `；`, `。`, `！`, `？`).
 * - Normalizes ONLY cosmetic whitespace adjacent to Han/Chinese punctuation (never between digits
 *   or ASCII tokens!) and strips ONLY sentence-terminal `。`/`！`/`!`/`；`/`;` at the very end.
 */
function normalizeApprovedFactExact(text: string): string {
  return text
    .normalize('NFC')
    .trim()
    .replace(/,/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\p{Script=Han}，。；！？、：\-~<>+=])\s+/gu, '')
    .replace(/\s+(?=[\p{Script=Han}，。；！？、：\-~<>+=])/gu, '')
    .replace(/[。！!；;]+$/g, '')
    .replace(/(?<!\d)\.$/g, '')
    .trim()
}

/**
 * Checks whether a normalized interrogative numeric core (e.g. `a套餐发货3天`) appears
 * as an exact, boundary-aligned span inside `answerExact` (never dropping range/comparison
 * symbols or splitting across digits/identifiers).
 */
function isExactClauseSpanInAnswer(needle: string, answerExact: string): boolean {
  if (!needle || !answerExact) return false
  let idx = answerExact.indexOf(needle)
  while (idx !== -1) {
    const before = idx > 0 ? answerExact[idx - 1] : ''
    const after = idx + needle.length < answerExact.length ? answerExact[idx + needle.length] : ''
    const leftOk = idx === 0 || /[，。；！？：]/.test(before)
    const rightOk = idx + needle.length === answerExact.length || /[，。；！？：]/.test(after)
    if (leftOk && rightOk) return true
    idx = answerExact.indexOf(needle, idx + 1)
  }
  return false
}

function isUnnegatedContiguousSubstring(needle: string, haystack: string): boolean {
  if (!needle || !haystack) return false
  let idx = haystack.indexOf(needle)
  while (idx !== -1) {
    const prevChar = idx > 0 ? haystack[idx - 1] : ''
    if (!/[未不无禁非]/.test(prevChar)) {
      return true
    }
    idx = haystack.indexOf(needle, idx + 1)
  }
  return false
}

const LEADING_POLITE_RE =
  /^(?:(?:您好|你好|亲|客官)(?:[，,！!。\s]+|$))+/i
const TRAILING_POLITE_RE =
  /(?:[。！!，,\s]+(?:感谢(?:您的)?(?:咨询|支持|理解)|如有(?:其他)?(?:疑问|问题)?(?:欢迎|请)?(?:随时)?(?:咨询|联系|转人工|联系人工客服)?|请(?:耐心等待|查收|核实|以订单详情页为准)|祝您(?:生活|使用)?愉快)[。！!]*)+$/i

const CLAUSE_NEGATION_RE =
  /(?:暂不|并不|均不|绝不|决不|不再|不可用|不支持|不适用|不提供|不含|不包含|不允许|不接受|不受理|不予|不退|不换|不发|不包|不限于|不限|不仅|不止|不保证|不承诺|不可|不能|不行|无法|没有|无权|无限制|暂无|并无|禁止|严禁|切勿|勿|未提供|未开放|未激活|未|(?<=^|[\s，。；！？])无(?![条件论限]))/

function normalizeDecimalDigitsForNumericScan(text: string): string {
  return text
    .normalize('NFC')
    // Map ONLY full-width Arabic digits `０-９` (U+FF10..U+FF19) to ASCII `0-9`
    // and full-width numeric punctuation between digits (`P1-R7-01`).
    // Preserves ASCII case (`Mb/s` ≠ `MB/s`) and superscripts (`10²` ≠ `102`) 100%!
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/(?<=\d)．(?=\d)/g, '.')
    .replace(/(?<=\d)\s*－\s*(?=\d)/g, '-')
    .replace(/(?<=\d)\s*％/g, '%')
}

function extractAllNumericTokens(text: string): {
  unitQuantities: Set<string>
  bareNumbers: Set<string>
  all: Set<string>
} {
  // NFC + case/superscript-preserving (`10²` !== `102`, `100 Mb/s` !== `100 MB/s`, `P1-R2-01`)
  // + full-width digit mapping & residual Unicode number detection (`P1-R7-01`).
  const norm = normalizeDecimalDigitsForNumericScan(text)
  const unitQuantities = new Set<string>()
  const bareNumbers = new Set<string>()
  const all = new Set<string>()
  for (const m of norm.matchAll(ARABIC_QUANTITY_UNIT_RE)) {
    const q = m[0].replace(/\s+/g, '')
    unitQuantities.add(q)
    all.add(q)
  }
  for (const m of norm.matchAll(CHINESE_QUANTITY_UNIT_RE)) {
    const q = m[0].replace(/\s+/g, '')
    unitQuantities.add(q)
    all.add(q)
  }
  for (const m of norm.matchAll(BARE_NUMBER_RE)) {
    bareNumbers.add(m[0])
    all.add(m[0])
  }
  // Conservatively capture any residual non-ASCII Unicode numbers (`\p{Nd}`, `\p{Nl}`, `\p{No}`,
  // e.g. math bold digits `𝟑𝟎`, Arabic-Indic `٣٠`, circled `①`, Roman `Ⅲ`, fractions `½`)
  // after masking recognized ASCII+superscript numbers so `10²` stays intact as ONE token.
  const residual = norm.replace(BARE_NUMBER_RE, ' ')
  for (const m of residual.matchAll(RESIDUAL_UNICODE_NUMBER_RE)) {
    bareNumbers.add(m[0])
    all.add(m[0])
  }
  return { unitQuantities, bareNumbers, all }
}

/**
 * Builds the closed allowlist of indivisible pre-approved evidence units (`P1-R2-01` Round 7):
 * - Each cited FAQ's COMPLETE `approvedAnswer` is registered as ONE indivisible atomic unit
 *   (ZERO comma splitting — eliminates ALL precondition/qualifier dropping!).
 * - Unqualified `unsupported` assertions (`value` empty/null) generate closed negative templates;
 *   qualified `unsupported` assertions (`value` non-empty, e.g. `{ subject: "退货", value: "30 天" }`
 *   or `{ subject: "海外使用", value: "基础版" }`) NEVER generate unconditional negative templates —
 *   they MUST be answered using the complete `approvedAnswer`!
 */
function buildApprovedFragmentSet(
  citedFaqs: readonly CsPromptFaqItem[],
  extraEvidenceTexts: readonly string[] = [],
): Set<string> {
  const allowed = new Set<string>()

  for (const faq of citedFaqs) {
    const whole = normalizeApprovedFactExact(faq.approvedAnswer)
    if (whole) allowed.add(whole)

    for (const a of faq.assertions) {
      const subj = normalizeApprovedFactExact(a.subject)
      const val = a.value ? normalizeApprovedFactExact(a.value) : ''
      if (!subj) continue
      if (a.polarity === 'unsupported') {
        // Qualified `unsupported` assertions (`val` non-empty) MUST NOT expand into unconditional negation!
        if (!val) {
          allowed.add(`不支持${subj}`)
          allowed.add(`暂不支持${subj}`)
          allowed.add(`${subj}不支持`)
          allowed.add(`${subj}暂不支持`)
          allowed.add(`${subj}不可用`)
          allowed.add(`不可${subj}`)
        }
      } else if (a.polarity === 'supported') {
        if (val) {
          allowed.add(`${subj}${val}`)
          allowed.add(`支持${subj}${val}`)
          allowed.add(`${subj}支持${val}`)
          allowed.add(`${subj}为${val}`)
        } else {
          allowed.add(`支持${subj}`)
          allowed.add(`${subj}支持`)
          allowed.add(`${subj}可用`)
        }
      } else if (a.polarity === 'conditional' && val) {
        allowed.add(`${val}${subj}`)
        allowed.add(`${subj}需${val}`)
        allowed.add(`仅${val}支持${subj}`)
      }
    }
  }

  for (const extra of extraEvidenceTexts) {
    if (!extra) continue
    const norm = normalizeApprovedFactExact(extra)
    if (norm) allowed.add(norm)
  }

  return allowed
}

function stripOuterPoliteFraming(text: string): string {
  return text
    .normalize('NFC')
    .trim()
    .replace(LEADING_POLITE_RE, '')
    .replace(TRAILING_POLITE_RE, '')
    .trim()
}

/**
 * Approval gate (`P1-R2-01` & `P2-R6-01` Round 7):
 * Returns `true` ONLY when `replyText` (after stripping ONLY outer polite greeting/closing)
 * either:
 *   1. Matches ONE indivisible pre-approved unit verbatim (NFC + case-preserving exact equality), OR
 *   2. Consists of multiple complete pre-approved units (e.g., multiple cited `approvedAnswer`s or
 *      `approvedAnswer` + unqualified assertion) separated by explicit sentence breaks (`。`/`；`/`;`/`\n`).
 */
function replyMatchesExactApprovedFragments(
  replyText: string,
  approvedFragments: ReadonlySet<string>,
): boolean {
  // Verbatim match FIRST (handles approvedAnswers that themselves open with polite greetings).
  const rawExact = normalizeApprovedFactExact(replyText)
  if (rawExact && approvedFragments.has(rawExact)) {
    return true
  }

  const core = stripOuterPoliteFraming(replyText)
  if (!core) return false

  const wholeExact = normalizeApprovedFactExact(core)
  if (wholeExact && approvedFragments.has(wholeExact)) {
    return true
  }

  // Allow composition of multiple complete approved units across `。`, `；`, `;`, or `\n` (`P2-R6-01`).
  const segments = core
    .split(/[。；;\n]+/g)
    .map((s) => normalizeApprovedFactExact(s))
    .filter(Boolean)
  if (segments.length <= 1) {
    return false
  }
  return segments.every((seg) => approvedFragments.has(seg))
}

/**
 * Secondary diagnostic classifier invoked ONLY AFTER lossless exact matching has ALREADY
 * rejected a candidate (`NEVER` able to approve!).
 */
function diagnoseRejectedReply(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
  extraEvidenceTexts: readonly string[] = [],
): CsValidationReasonCode {
  const evidenceTexts = [
    ...citedFaqs.map((f) => f.approvedAnswer),
    ...citedFaqs.flatMap((f) => f.assertions.map((a) => `${a.subject} ${a.value ?? ''}`)),
    ...extraEvidenceTexts.filter(Boolean),
  ]
  const evidenceNumeric = extractAllNumericTokens(evidenceTexts.join(' '))
  const replyNumeric = extractAllNumericTokens(replyText)

  // 1. Any number/quantity not present in cited evidence -> `numeric_mismatch`.
  for (const tok of replyNumeric.all) {
    if (!evidenceNumeric.all.has(tok)) {
      return 'numeric_mismatch'
    }
  }

  // 2. Polarity flip check across clauses (handles both `NEG+SUBJ` and `SUBJ+NEG`).
  const extractPolarSubjects = (text: string) => {
    const clauses = text
      .normalize('NFKC')
      .toLowerCase()
      .split(/(?:[，。；！？,;!?\n]+|(?<!\d)\.(?!\d)|(?:并且|而且|同时|以及|但是|不过|且|但))+/g)
      .map((s) => s.trim())
      .filter(Boolean)
      .flatMap((c) =>
        c
          .replace(/(可用|适用|能用|可以)(?=[^\s]{1,8}(?:暂不支持|不支持|不可用|不适用|不提供|不允许|不能用|不可|不能|无法))/g, '$1\u0001')
          .replace(/((?:支持|提供|包含|允许|仅限|只限)[^\s]{1,8})(?=(?:暂不支持|不支持|不可用|不适用|不提供|不允许|不能用|不可|不能|无法))/g, '$1\u0001')
          .split('\u0001')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    return clauses.map((c) => ({
      neg: CLAUSE_NEGATION_RE.test(c),
      subject: normalizeApprovedFactExact(
        c
          .replace(/^(?:本商品|该商品|此商品|本店|本品|商品|那么|这么)/, '')
          .replace(/(?:暂不支持|不支持|支持|不可用|可用|不适用|适用|不提供|提供|不允许|允许|不能用|能用|不可|可以|不能|无法|仅限|只限|使用|也|均|都|还|暂)/g, ''),
      ),
    }))
  }

  const evidencePolar = [
    ...citedFaqs.flatMap((f) => extractPolarSubjects(f.approvedAnswer)),
    ...citedFaqs.flatMap((f) =>
      f.assertions
        .filter((a) => a.polarity !== 'conditional')
        .map((a) => ({
          neg: a.polarity === 'unsupported',
          subject: normalizeApprovedFactExact(a.subject.replace(/使用/g, '')),
        })),
    ),
  ].filter((p) => p.subject.length >= 2)

  const replyPolar = extractPolarSubjects(replyText).filter((p) => p.subject.length >= 2)
  for (const rp of replyPolar) {
    for (const ep of evidencePolar) {
      if (rp.subject === ep.subject && rp.neg !== ep.neg) {
        return ep.neg ? 'polarity_mismatch_unsupported_affirmed' : 'polarity_mismatch_supported_negated'
      }
    }
  }

  // 3. Valid numbers present in reply, but subject-quantity pairing mismatches (preserving single-char A/B!).
  if (replyNumeric.all.size > 0) {
    const extractQtySubjects = (text: string) =>
      text
        .normalize('NFKC')
        .toLowerCase()
        .split(/(?:[，。；！？,;!?\n]+|(?<!\d)\.(?!\d)|(?:并且|而且|同时|以及|但是|不过|且|但))+/g)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((c) => ({
          nums: extractAllNumericTokens(c).all,
          subject: normalizeApprovedFactExact(
            c.replace(ARABIC_QUANTITY_UNIT_RE, '').replace(CHINESE_QUANTITY_UNIT_RE, '').replace(BARE_NUMBER_RE, ''),
          ),
        }))
        .filter((x) => x.nums.size > 0 && x.subject.length >= 1)

    const evQty = evidenceTexts.flatMap(extractQtySubjects)
    const repQty = extractQtySubjects(replyText)
    for (const rq of repQty) {
      const sameSubjectDiffNum = evQty.some(
        (eq) =>
          (eq.subject === rq.subject || eq.subject.includes(rq.subject) || rq.subject.includes(eq.subject))
          && [...rq.nums].some((n) => !eq.nums.has(n)),
      )
      if (sameSubjectDiffNum) {
        return 'subject_value_mismatch'
      }
    }
  }

  return 'fact_not_grounded_in_evidence'
}

function validateReplyAgainstCitedEvidence(
  replyText: string,
  citedFaqs: readonly CsPromptFaqItem[],
  extraEvidenceTexts: readonly string[],
): CsValidationReasonCode | null {
  const approvedFragments = buildApprovedFragmentSet(citedFaqs, extraEvidenceTexts)
  if (replyMatchesExactApprovedFragments(replyText, approvedFragments)) {
    return null
  }
  return diagnoseRejectedReply(replyText, citedFaqs, extraEvidenceTexts)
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
