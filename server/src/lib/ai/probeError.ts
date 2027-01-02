// Pure infrastructure helper for admin AI model probe structured error extraction,
// defense-in-depth secret scrubbing, and triage classification (auth / balance / parameters / ...).
//
// Red lines:
// - ZERO imports from `server/src/modules/*`, ZERO DB calls, ZERO network calls.
// - Business AI generations keep `captureUpstreamError = false` (SPEC-AI-001 §6.2);
//   upstream error body extraction is strictly opt-in for zero-business-data admin probes.
// - NEVER leak API keys (exact, URL-encoded, truncated prefix/middle echoes, Bearer/x-api-key,
//   provider key prefixes, JWTs, URL credentials, query tokens, PEM blocks, or long high-entropy tokens).

export const MAX_UPSTREAM_ERROR_BYTES = 16 * 1024
export const MAX_UPSTREAM_SUMMARY_CHARS = 240
export const MAX_UPSTREAM_SIGNAL_CHARS = 1024
export const MAX_UPSTREAM_CODE_CHARS = 64

export interface LlmUpstreamErrorSummary {
  /** Sanitized upstream error code (identifier-safe, <= 64 chars) when present. */
  code: string | null
  /** Sanitized upstream error type (identifier-safe, <= 64 chars) when present. */
  type: string | null
  /** Sanitized offending parameter name (identifier-safe, <= 64 chars) when present. */
  param: string | null
  /** Sanitized, bounded single-line upstream error summary (<= 240 chars). */
  summary: string | null
  /**
   * Optional additional sanitized diagnostic signals extracted from sibling allowlisted fields
   * (e.g. top-level `message` alongside `detail` or nested `error.type`) used strictly for
   * internal classification and never persisted to `AdminLog` or exposed verbatim as a separate API field.
   */
  extraSignals?: string
}

export type ModelProbeErrorCode =
  | 'unauthorized'
  | 'insufficient_balance'
  | 'model_unavailable'
  | 'invalid_parameters'
  | 'rate_limited'
  | 'timeout'
  | 'output_unparseable'
  | 'refused'
  | 'bad_request'
  | 'unavailable'
  | 'hard_disabled'

export type ModelProbeErrorCategory =
  | 'auth'
  | 'balance'
  | 'parameters'
  | 'model'
  | 'rate_limit'
  | 'output'
  | 'network'
  | 'policy'

export interface StructuredProbeError {
  code: ModelProbeErrorCode
  category: ModelProbeErrorCategory
  httpStatus: number | null
  upstreamCode: string | null
  upstreamSummary: string | null
}

export interface ProbeErrorLike {
  code?: string
  providerStatus?: number
  detail?: string
  upstreamError?: LlmUpstreamErrorSummary
  probeCode?: ModelProbeErrorCode
}

const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9._:/-]{1,64}$/

/**
 * Closed allowlist of standard, non-secret provider error codes/types permitted in persistent `AdminLog`.
 * Any unrecognized or custom upstream code is persisted as `null` so no custom key fragment can ever land in DB logs.
 */
const SAFE_AUDIT_UPSTREAM_CODES: ReadonlySet<string> = new Set([
  'invalid_api_key',
  'incorrect_api_key',
  'authentication_error',
  'unauthorized',
  'permission_error',
  'permission_denied',
  'forbidden',
  'account_deactivated',
  'insufficient_quota',
  'insufficient_balance',
  'insufficient_user_quota',
  'billing_hard_limit_reached',
  'billing_not_active',
  'credit_balance_too_low',
  'payment_required',
  'quota_exceeded',
  'quota_not_enough',
  'rate_limit_exceeded',
  'rate_limit_error',
  'too_many_requests',
  'requests',
  'tokens',
  'model_not_found',
  'model_not_available',
  'invalid_model',
  'not_found_error',
  'invalid_request_error',
  'invalid_parameters',
  'unsupported_parameter',
  'unknown_parameter',
  'invalid_value',
  'missing_required_parameter',
  'missing',
  'extra_forbidden',
  'value_error',
  'type_error',
  'string_type',
  'json_invalid',
  'validation_error',
  'unprocessable_entity',
  'bad_request',
  'context_length_exceeded',
  'content_policy_violation',
  'overloaded_error',
  'api_error',
  'server_error',
  'service_unavailable',
  'bad_gateway',
  'gateway_timeout',
  'upstream_error',
  'internal_error',
  'timeout',
  'billing_error',
])

export function sanitizeAuditUpstreamCode(code: string | null | undefined): string | null {
  if (typeof code !== 'string') return null
  const normalized = code.trim().toLowerCase()
  return SAFE_AUDIT_UPSTREAM_CODES.has(normalized) ? normalized : null
}

/**
 * Explicit classification map for unambiguous allowlisted protocol error codes/types (R3 P2-01),
 * ensuring code-only upstream payloads (without English explanation text) classify accurately.
 * Generic wrappers (`invalid_request_error`, `bad_request`) stay outside this map so message-level
 * balance/auth/model signals (e.g. Anthropic 400 credit-low) continue to take precedence.
 */
const EXPLICIT_BALANCE_CODES: ReadonlySet<string> = new Set([
  'insufficient_quota',
  'insufficient_balance',
  'insufficient_user_quota',
  'billing_hard_limit_reached',
  'billing_not_active',
  'billing_error',
  'credit_balance_too_low',
  'payment_required',
  'quota_exceeded',
  'quota_not_enough',
])

const EXPLICIT_AUTH_CODES: ReadonlySet<string> = new Set([
  'invalid_api_key',
  'incorrect_api_key',
  'authentication_error',
  'unauthorized',
  'account_deactivated',
])

const EXPLICIT_RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  'rate_limit_exceeded',
  'rate_limit_error',
  'too_many_requests',
])

const EXPLICIT_MODEL_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'model_not_found',
  'model_not_available',
  'invalid_model',
  'not_found_error',
])

const EXPLICIT_PARAMETER_CODES: ReadonlySet<string> = new Set([
  'invalid_parameters',
  'unsupported_parameter',
  'unknown_parameter',
  'invalid_value',
  'missing_required_parameter',
  'missing',
  'extra_forbidden',
  'type_error',
  'string_type',
  'json_invalid',
  'unprocessable_entity',
  'context_length_exceeded',
])

function hasExplicitCodeIn(
  upstream: LlmUpstreamErrorSummary | null,
  set: ReadonlySet<string>,
): boolean {
  if (!upstream) return false
  const c = upstream.code?.trim().toLowerCase()
  const t = upstream.type?.trim().toLowerCase()
  return Boolean((c && set.has(c)) || (t && set.has(t)))
}

function isExplicitProtocolCode(code: string | null | undefined): boolean {
  if (typeof code !== 'string') return false
  const normalized = code.trim().toLowerCase()
  return (
    EXPLICIT_BALANCE_CODES.has(normalized)
    || EXPLICIT_AUTH_CODES.has(normalized)
    || EXPLICIT_RATE_LIMIT_CODES.has(normalized)
    || EXPLICIT_MODEL_UNAVAILABLE_CODES.has(normalized)
    || EXPLICIT_PARAMETER_CODES.has(normalized)
  )
}

export function pickPreferredUpstreamCode(candidates: ReadonlyArray<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (c && isExplicitProtocolCode(c)) return c
  }
  for (const c of candidates) {
    if (c) return c
  }
  return null
}

// Share the closed vocabulary between display-safe credential diagnostics
// and classification. Only the classifier may search inside a longer message.
const BALANCE_STATUS = [
  /(?:insufficient|no|not enough) (?:(?:remaining|available|more|free|left|active|sufficient) )?(?:quota|balance|credits?|funds)/.source,
  /(?:exceeded|exhausted|depleted|reached|used up|consumed) (?:(?:its|their|this|that|your|the) )?(?:(?:current|monthly|hard) )?(?:quota|credits?|balance|funds|(?:spending|billing|usage) limit)/.source,
].join('|')
const BALANCE_SIGNAL_RE = new RegExp([
  /(?<![a-z0-9])(?:insufficient[_\s-]?(?:(?:account|user|credit|credits|billing|wallet|remaining|available|current|api|token)[_\s-]+)?(?:quota|balance|credits?|funds)|quota[_\s-]?(?:exceeded|exhausted|depleted|not[_\s-]?enough|insufficient|limit[_\s-]?reached|used[_\s-]?up)|billing[_\s-]?(?:hard[_\s-]?limit|not[_\s-]?active|inactive|suspended|disabled|required|issue|error)|payment[_\s-]?required|(?:credit|account|wallet|user|remaining|available)?[_\s-]?balance[_\s-]?(?:is[_\s-]?)?(?:insufficient|too[_\s-]?low|low|exhausted|depleted|empty|zero|not[_\s-]?enough)|(?:credit|credits|funds|quota)[_\s-]?(?:is|are|has|have)?[_\s-]?(?:insufficient|too[_\s-]?low|exhausted|depleted|used[_\s-]?up|run[_\s-]?out|zero)|out[_\s-]?of[_\s-]?(?:credits?|quota|balance|funds)|(?:exceeded|reached)[_\s]+(?:your[_\s]+|the[_\s]+)?(?:current[_\s]+|monthly[_\s]+|spending[_\s]+|usage[_\s]+|hard[_\s]+|billing[_\s]+)?(?:quota|credits?|spending[_\s-]+limit|billing[_\s-]+limit|usage[_\s-]+limit)|not[_\s]+enough[_\s]+(?:(?:account|user|remaining|available)[_\s]+)?(?:credits?|balance|quota|funds)|no[_\s]+(?:remaining[_\s]+)?(?:credits?|quota|balance|funds)|account[_\s]+(?:has[_\s]+)?(?:insufficient|no|zero)[_\s]+(?:balance|credits?|funds?|quota)|please[_\s]+(?:top[_\s-]*up|recharge|add[_\s]+(?:credits?|funds?|balance)))(?![a-z0-9])/.source,
  /余额不足|账户余额不足|可用余额不足|额度不足|额度已用尽|额度耗尽|配额不足|欠费|请充值|积分不足/.source,
  /\b(?:do(?:es)? not|do(?:es)?n['’]t) have enough (?:quota|credits?|balance|funds)\b/.source,
  String.raw`\b(?:${BALANCE_STATUS.replaceAll(' ', String.raw`\s+`)})\b`,
].join('|'), 'gi')

// Scope negation to the matched phrase. "Not enough" and "no available
// credits" are themselves positive shortage signals. A later affirmative
// diagnosis must survive even if another clause denies a quota failure.
function hasBalanceDiagnosticSignal(text: string): boolean {
  const boundary = /[.!?;|。！？；，,\r\n]+|\b(?:but|however|though|although|whereas|while|except|instead)\b|但是?|然而|不过|而是/i
  const negated = /(?:\b(?:not|never|without|no(?: longer)?)|n['’]t)(?: (?:yet|ever|actually|currently|already|really|fully|been|have|has|be|being|an?|the)){0,4}$/i
  const cause = /\b(?:due to|caused by|because of|related to|attributable to|a result of|resulting from|from)(?: (?:an?|the|your|our|their))?$/i
  const excluded = /(?:\bunrelated to|\bindependent of|\bnothing to do with)(?: (?:an?|the|your|our|their))?$|(?:并非|并不是|不是|并无|并未|没有|未曾|绝非|非|无关)(?:因(?:为)?|由于|由|源于|在于|发生|出现)?(?:账户|账号|可用|当前|用户)?$/i
  for (const clause of text.split(boundary)) {
    for (const match of clause.matchAll(BALANCE_SIGNAL_RE)) {
      const prefix = clause.slice(0, match.index).replace(/[\s_-]+/g, ' ').trimEnd()
      const suffix = clause.slice(match.index + match[0].length).trimStart()
      if (excluded.test(prefix) || negated.test(prefix.replace(cause, '').trimEnd())) continue
      if (/^(?:无关|没有关系|并非原因|不是原因|并不存在|未发生|并未发生|不是问题)/.test(suffix)) continue
      if (/^(?:(?:(?:is|are|was|were)\s+)?not|(?:is|are|was|were)n['’]t)\s+(?:(?:the|an?)\s+)?(?:root cause|cause|reason|issue|problem)\b/i.test(suffix)) continue
      if (/^(?:(?:is|are|was|were)\s+)?unrelated\b/i.test(suffix)) continue
      return true
    }
  }
  return false
}

const AUTH_SIGNAL_RE =
  /(?:(?:invalid|incorrect|expired|revoked|disabled|missing|malformed)[_\s-]?token(?![a-z0-9]|[_\s-]+(?:counts?|limits?|budgets?|usage|sizes?|lengths?|windows?|allowance|caps?|number|total|per|maximum|minimum|param(?:eter)?s?|ranges?|values?|quotas?|thresholds?|allocations?|bounds?)(?![a-z0-9]))|invalid[_\s-]?(?:api[_\s-]?key|auth|authentication|credentials?|(?:access|refresh|auth|id|session|bearer)[_\s-]?token|secret[_\s-]?key)|incorrect[_\s-]?(?:api[_\s-]?key|credentials?)|authentication[_\s-]?(?:error|failed|required|invalid)|unauthorized|unauthenticated|(?:expired|revoked|disabled|missing|malformed)[_\s-]?(?:api[_\s-]?key|credentials?)|(?:api[_\s-]?key|token|credentials?)[_\s-]?(?:is[_\s-]?)?(?:invalid|incorrect|missing|expired|revoked|disabled|not[_\s-]?found|unrecognized)|invalid\s+x-api-key|missing\s+(?:authorization|bearer|x-api-key)|无效的?\s*(?:api\s*key|密钥|令牌)|密钥无效|密钥错误|密钥已过期|鉴权失败|认证失败|身份验证失败|未授权)/i

const TOKEN_QUANTITY_SIGNAL_RE =
  /\btokens?[_\s-]+(?:counts?|limits?|budgets?|usage|sizes?|lengths?|windows?|allowance|caps?|number|total|per|maximum|minimum|param(?:eter)?s?|ranges?|values?|quotas?|thresholds?|allocations?|bounds?)(?![a-z0-9])|\b(?:invalid|incorrect|missing)\s+tokens\b/i

// A neutral header dump is not a diagnosis. A rejection directly qualifying
// the field remains evidence even after its value has been removed.
const CREDENTIAL_CONTEXT = String.raw`\b(?:(?:proxy )?authorization|www authenticate|bearer|(?:x )?api ?key|x auth(?: token)?|(?:set )?cookie|authentication|credentials?|(?:access|refresh|auth|id|session) ?token|(?:jwt|token) signature|secret key|(?:api|client) secret|subscription key)\b`
const CREDENTIAL_CONTEXT_RE = new RegExp(CREDENTIAL_CONTEXT + String.raw`(?!\s*[:=]\s*\[REDACTED\])`, 'i')
const DIRECT_CREDENTIAL_REJECTION_RE = new RegExp(
  String.raw`\b(?:invalid|incorrect|missing|expired|revoked|disabled|malformed|unrecognized|unauthorized|wrong|bad) +` + CREDENTIAL_CONTEXT, 'i',
)
const CREDENTIAL_FAILURE_RE =
  /\b(?:invalid|incorrect|expired|revoked|disabled|missing|malformed|rejected|denied|failed|required|unrecognized|mismatch|failure|bad|unsupported|empty|wrong|error|not valid|not authorized)\b/i
const CREDENTIAL_NEGATION_RE =
  /\b(?:(?:authentication|authorization|auth) (?:did not succeed|never succeeded|(?:is |was )?not (?:successful|authorized|authenticated))|(?:(?:x )?api ?key|token|credentials?) (?:is |are |was |were )?(?:not|never) (?:valid|authorized|authenticated)|(?:not|never) valid (?:api ?key|token|credentials?))\b/i
const CREDENTIAL_SUCCESS_RE =
  /\b(?:(?:authentication|authorization|auth) (?:has )?(?:succeeded|passed|was successful|successful)|(?:(?:x )?api ?key|token|credentials?) (?:is |are )?valid|valid (?:api ?key|token|credentials?))\b/i
const TOKEN_REJECTION_RE =
  /(?:^(?:invalid|incorrect|missing|malformed|rejected)[_\s-]+token[.!]?$|\b(?:expired|revoked|disabled)[_\s-]+token\b|\btoken[_\s-]+(?:is[_\s-]+)?(?:expired|invalid|revoked|disabled|missing|unrecognized|rejected)\b)/i

function hasCredentialRejection(text: string): boolean {
  // Inspect the token-value-status form before splitting dots or folding
  // hyphens inside the value. Only the fixed rejection signal survives.
  for (const match of text.matchAll(/\btoken\s+\S+\s+(?:has|is|was)\s+(?:expired|revoked|invalid|disabled|rejected|unrecognized)\b/gi)) {
    if (!TOKEN_QUANTITY_SIGNAL_RE.test(match[0])) return true
  }
  // Contrastive conjunctions separate diagnostics even without a full stop.
  // Negation belongs to the authentication phrase it modifies, not to another
  // field later in the message (e.g. "max_tokens is not valid").
  // "Error while checking credentials" describes a single failed operation.
  const boundary = /[.!?;|\r\n。！？；]+|[,\s](?:but|however|yet|though|although|while(?!\s+[a-z]+ing\b)|whereas|except)\b/i
  return text.split(boundary).some((part) => {
    const clause = part.replace(/[\s_-]+/g, ' ').trim()
    if (/\b(?:unauthorized|unauthenticated)\b|鉴权失败|认证失败|身份验证失败|未授权|无效的?\s*(?:api\s*key|密钥|令牌)|密钥(?:无效|错误|已过期)/i.test(clause)) return true
    if (/\b(?:invalid|incorrect|missing|unknown|revoked|expired|rejected|malformed) token \[REDACTED\]/i.test(clause)) return true
    if (/\btoken (?:has |is |was )?(?:expired|revoked|invalid|rejected|disabled|unrecognized)$/i.test(clause)
      && !TOKEN_QUANTITY_SIGNAL_RE.test(clause)) return true
    if (DIRECT_CREDENTIAL_REJECTION_RE.test(clause) || CREDENTIAL_NEGATION_RE.test(clause)) return true
    if (CREDENTIAL_SUCCESS_RE.test(clause)) return false
    return CREDENTIAL_CONTEXT_RE.test(clause) && CREDENTIAL_FAILURE_RE.test(clause)
  })
}

const NUMERIC_CONSTRAINT_RE =
  /\b(?:expect(?:ed)?|requires?|must be|should be|between|at least|at most|greater than|less than|minimum|maximum)\s+(?:(?:a|an|positive|negative|non-negative|unsigned|signed|from|between)\s+)*(?:[+-]?\d|integer\b|number\b|float\b)|[<>]=?\s*\d/i

function isTokenQuantityError(upstream: LlmUpstreamErrorSummary | null, signal: string): boolean {
  const param = upstream?.param?.split('.').pop()?.replace(/[-_]/g, '')
  if (param && LLM_TOKEN_COUNT_PARAM_RE.test(param)) return true
  if (TOKEN_QUANTITY_SIGNAL_RE.test(signal)) return true
  if (!/\btokens?\b/i.test(signal)) return false
  return NUMERIC_CONSTRAINT_RE.test(signal)
    || (signal.match(/[a-z][a-z_-]*/gi) ?? []).some((word) => LLM_TOKEN_COUNT_PARAM_RE.test(word.replace(/[-_]/g, '')))
}

const RATE_LIMIT_SIGNAL_RE =
  /(?:rate[_\s-]?limit(?:ed|[_\s-]?(?:exceeded|reached|error))?|too[_\s-]?many[_\s-]?requests|requests[_\s-]+per[_\s-]+(?:minute|second|day)[_\s-]+limit|tokens[_\s-]+per[_\s-]+(?:minute|second|day)[_\s-]+limit|触发限流|请求过于频繁)/i

const MODEL_UNAVAILABLE_SIGNAL_RE =
  /(?:model[_\s-]?not[_\s-]?(?:found|available|supported|enabled|accessible)|invalid[_\s-]?model\b(?!\s+(?:param|parameter|argument|option|config|setting))|not[_\s-]?found[_\s-]?error|no[_\s-]?such[_\s-]?model|(?<!\b(?:for|on|with|in)\s+(?:this|that)\s+)model(?:\s+['"`]?(?!(?:max_tokens|max_completion_tokens|max_output_tokens|temperature|top_p|top_k|response_format|json_schema|reasoning_effort|reasoning|thinking|tools|tool_choice|parallel_tool_calls|stream|stream_options|seed|stop|n|logprobs|top_logprobs|presence_penalty|frequency_penalty|logit_bias|output_config|structured_output|audio|modalities|prediction|store|metadata|user|param(?:eter)?s?|arguments?|options?|fields?|features?|settings?)(?![A-Za-z0-9._:/@+-]))(?:[A-Za-z0-9]|\[REDACTED\])(?:[A-Za-z0-9._:/@+-]|\[REDACTED\]){0,199}['"`]?)?\s+(?:does\s+not\s+exist|(?:(?:is|was)\s+)?(?:not\s+(?:found|available|supported|enabled|accessible)|unavailable|disabled|deprecated))\b|channel\s+not\s+found|no\s+available\s+channel|无可用渠道|模型不存在|未找到模型|模型不可用|不支持该模型)/i

const PARAMETER_SIGNAL_RE =
  /(?:unprocessable|invalid[_\s-]?(?:param|parameter|argument|request|schema|json[_\s-]?schema|response[_\s-]?format)|unsupported[_\s-]?(?:param|parameter|value|field)|unknown[_\s-]?(?:param|parameter|field)|extra[_\s-]?forbidden|missing[_\s-]?required|validation[_\s-]?error|\bvalue_error\b|response_format|json_schema|output_config|reasoning_effort|max_completion_tokens|max_output_tokens|max_tokens|\bthinking\b|\btemperature\b|\btop_p\b|structured[_\s-]?output|is\s+not\s+supported|does\s+not\s+support|参数错误|不支持该参数|不支持.*结构化)/i

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Universal mask-run pattern shared by both scrubbing and fail-closed residual leak detection
// (R4/R5/R6 P0-01): matches contiguous AND space-separated single mask glyphs (`****`, `* * * *`,
// `••••`, `• • • •`, `＊＊＊＊`, `★★★★`, `...`, `. . .`, `---`, `___`, `xxxx`), while excluding
// CJK sentence/quote punctuation so ordinary Chinese error messages are never misclassified as masks.
const NON_ASCII_MASK_CHAR = '[^\\x00-\\x7F\\p{L}\\p{N}\\s\\u3001\\u3002\\u3008-\\u3011\\u3014-\\u301F]'
const STRONG_MASK_CHAR = `(?:[*#?~]|${NON_ASCII_MASK_CHAR})`
const MASK_RUN_PATTERN = `(?:${STRONG_MASK_CHAR}(?:[ \\t]{0,2}${STRONG_MASK_CHAR}){1,32}|\\.(?:[ \\t]{0,2}\\.){1,32}|-(?:[ \\t]{0,2}-){2,32}|_(?:[ \\t]{0,2}_){2,32}|[xX](?:[ \\t]{0,2}[xX]){2,32})`
const SUSPICIOUS_KEY_CONTEXT_RE = new RegExp(
  `(?:${MASK_RUN_PATTERN}|\\b(?:api[\\s_-]?key|x[-_]?api[-_]?key|key|token|secret|auth|bearer|credential|header|masked|redacted|truncated|hidden|omitted)\\b\\s*[:=]?)`,
  'iu',
)

function decodePercentSequencesLossy(input: string): string {
  if (!input.includes('%')) return input
  return input.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq)
    } catch {
      // Fallback byte-by-byte decoding so malformed UTF-8 mixed with ASCII %HH never throws or hides key bytes.
      return seq.replace(/%([0-9A-Fa-f]{2})/g, (m, hex: string) => {
        const code = Number.parseInt(hex, 16)
        return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : m
      })
    }
  })
}

function decodeEscapesLossy(input: string): string {
  let out = input
  if (out.includes('\\')) {
    out = out
      .replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\x([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
  }
  if (out.includes('&')) {
    out = out
      .replace(/&#x([0-9A-Fa-f]{1,6});/gi, (m, hex: string) => {
        const cp = Number.parseInt(hex, 16)
        return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
      })
      .replace(/&#(\d{1,7});/g, (m, dec: string) => {
        const cp = Number.parseInt(dec, 10)
        return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
      })
      .replace(/&ast;/gi, '*')
      .replace(/&bull;/gi, '•')
      .replace(/&middot;/gi, '·')
      .replace(/&hellip;/gi, '...')
  }
  return out
}

function decodeEmbeddedBase64AndHex(input: string): string {
  const decodedParts: string[] = []
  const b64Candidates = new Set<string>([
    ...(input.match(/[A-Za-z0-9+/]{12,}={0,2}/g) ?? []),
    ...(input.match(/[A-Za-z0-9+/_-]{12,}={0,2}/g) ?? []),
  ])
  for (const tok of b64Candidates) {
    try {
      const norm = tok.replace(/-/g, '+').replace(/_/g, '/')
      const pad = norm.length % 4 === 0 ? norm : `${norm}${'='.repeat(4 - (norm.length % 4))}`
      const decoded = Buffer.from(pad, 'base64').toString('utf8')
      if (decoded && /[\x20-\x7e]{6,}/.test(decoded)) {
        decodedParts.push(decoded)
      }
    } catch {
      // Ignore non-decodable tokens.
    }
  }
  const hexTokens = input.match(/(?:[0-9A-Fa-f]{2}){6,}/g)
  if (hexTokens) {
    for (const tok of hexTokens) {
      try {
        const decoded = Buffer.from(tok, 'hex').toString('utf8')
        if (decoded && /[\x20-\x7e]{6,}/.test(decoded)) {
          decodedParts.push(decoded)
        }
      } catch {
        // Ignore non-decodable tokens.
      }
    }
  }
  return decodedParts.join(' ')
}

function buildCanonicalLeakViews(text: string): string[] {
  const v0 = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const v1 = decodePercentSequencesLossy(v0).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const v2 = decodePercentSequencesLossy(v1).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const v3 = decodeEscapesLossy(v0).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const v4 = decodePercentSequencesLossy(v3).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const vEncoded = decodeEmbeddedBase64AndHex(v1).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  const seen = new Set<string>()
  const views: string[] = []
  for (const candidate of [v0, v1, v2, v3, v4, vEncoded]) {
    if (!candidate) continue
    const lower = candidate.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      views.push(lower)
    }
  }
  return views
}

function buildKeyFragmentSet(keyLower: string, fragmentLen: number): Set<string> {
  const fragments = new Set<string>()
  for (let i = 0; i <= keyLower.length - fragmentLen; i += 1) {
    fragments.add(keyLower.slice(i, i + fragmentLen))
  }
  return fragments
}

function sharesKeyFragment(
  tokenLower: string,
  keyLower: string,
  fragmentLen: number,
  keyFragments: ReadonlySet<string>,
  keyFragments5: ReadonlySet<string>,
): boolean {
  if (keyLower.length < 8 || tokenLower.length < 5) return false
  const prefixLen = Math.min(6, keyLower.length)
  if (tokenLower.length >= prefixLen && tokenLower.startsWith(keyLower.slice(0, prefixLen))) {
    return true
  }
  if (keyLower.length >= 10 && /(?:\*{3,}|\.{3}|…)/.test(tokenLower)) {
    if (tokenLower.startsWith(keyLower.slice(0, 4)) || tokenLower.endsWith(keyLower.slice(-4))) {
      return true
    }
  }
  if (tokenLower.length >= fragmentLen && keyFragments.size > 0) {
    for (let i = 0; i <= tokenLower.length - fragmentLen; i += 1) {
      if (keyFragments.has(tokenLower.slice(i, i + fragmentLen))) return true
    }
  }
  // Catch 5-char custom key fragments containing digits or key punctuation without colliding on plain English words.
  if (tokenLower.length >= 5 && keyFragments5.size > 0 && /[0-9._~+/*…:-]/.test(tokenLower)) {
    for (let i = 0; i <= tokenLower.length - 5; i += 1) {
      if (keyFragments5.has(tokenLower.slice(i, i + 5))) return true
    }
  }
  return false
}

function hasResidualKnownKeyLeak(scrubbed: string, apiKey: string | null | undefined): boolean {
  const key = typeof apiKey === 'string' ? apiKey.trim().normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '') : ''
  if (key.length < 8) return false
  const keyLower = key.toLowerCase()
  const fragmentLen = Math.min(6, Math.max(4, Math.floor(keyLower.length / 2)))
  const p4 = keyLower.slice(0, 4)
  const s4 = keyLower.slice(-4)

  const views = buildCanonicalLeakViews(scrubbed)
  let anyHasP4 = false
  let anyHasS4 = false
  let anyHasSuspiciousContext = false

  for (const textLower of views) {
    // 1. Any residual contiguous key slice (6 chars for >=12-char keys, 4–5 for shorter keys)
    for (let i = 0; i <= keyLower.length - fragmentLen; i += 1) {
      if (textLower.includes(keyLower.slice(i, i + fragmentLen))) return true
    }

    const hasP4 = textLower.includes(p4)
    const hasS4 = textLower.includes(s4)
    if (hasP4) anyHasP4 = true
    if (hasS4) anyHasS4 = true

    // 2. Both 4-char prefix AND 4-char suffix surviving anywhere in the summary (even without mask symbols)
    if (anyHasP4 && anyHasS4) return true

    if (!anyHasSuspiciousContext && SUSPICIOUS_KEY_CONTEXT_RE.test(textLower)) {
      anyHasSuspiciousContext = true
    }
  }

  // 3. Single-sided 4-char prefix/suffix surviving alongside mask/symbol (contiguous OR spaced) or credential context
  if ((anyHasP4 || anyHasS4) && anyHasSuspiciousContext) {
    return true
  }
  return false
}

function scrubKnownApiKey(text: string, apiKey: string | null | undefined): string {
  const key = typeof apiKey === 'string' ? apiKey.trim().normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '') : ''
  // Normalize NFKC and strip zero-width format chars so fullwidth masks (`＊＊＊＊`), fullwidth
  // punctuation (`＝`), fullwidth digits/letters, and zero-width splits collapse before redaction (R5 P0-01).
  let out = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  if (!key) return out

  out = out.replace(new RegExp(escapeRegExp(key), 'gi'), '[REDACTED]')

  const encoded = encodeURIComponent(key)
  if (encoded !== key) {
    out = out.replace(new RegExp(escapeRegExp(encoded), 'gi'), '[REDACTED]')
  }

  if (key.length >= 8) {
    const keyLower = key.toLowerCase()
    const p4Lower = keyLower.slice(0, 4)
    const s4Lower = keyLower.slice(-4)
    const fragmentLen = Math.min(6, Math.max(4, Math.floor(keyLower.length / 2)))
    const keyFragments = buildKeyFragmentSet(keyLower, fragmentLen)
    const keyFragments5 = keyLower.length >= 10 && fragmentLen > 5 ? buildKeyFragmentSet(keyLower, 5) : new Set<string>()

    // Scrub direct Base64 / Base64URL / Hex encodings of the full key (R6 P0-01).
    const keyB64 = Buffer.from(key, 'utf8').toString('base64').replace(/=+$/, '')
    const keyB64Url = Buffer.from(key, 'utf8').toString('base64url')
    const keyHex = Buffer.from(key, 'utf8').toString('hex')
    for (const encodedKey of new Set([keyB64, keyB64Url, keyHex])) {
      if (encodedKey.length >= 11) {
        out = out.replace(new RegExp(escapeRegExp(encodedKey), 'gi'), '[REDACTED]')
      }
    }

    // R6 P0-01: scrub byte-by-byte / partial / double percent-encoded key tokens (`%73%6b...`, `%2573...`).
    if (out.includes('%')) {
      const hasContext =
        SUSPICIOUS_KEY_CONTEXT_RE.test(out)
        || SUSPICIOUS_KEY_CONTEXT_RE.test(decodePercentSequencesLossy(out).normalize('NFKC'))
      out = out.replace(/[A-Za-z0-9%._~+/*-]+/g, (token) => {
        if (!/%[0-9A-Fa-f]{2}/.test(token)) return token
        const d1 = decodePercentSequencesLossy(token).normalize('NFKC').toLowerCase()
        const d2 = decodePercentSequencesLossy(d1).normalize('NFKC').toLowerCase()
        for (const decoded of d1 === d2 ? [d1] : [d1, d2]) {
          if (
            decoded.includes(keyLower)
            || sharesKeyFragment(decoded, keyLower, fragmentLen, keyFragments, keyFragments5)
            || (decoded.includes(p4Lower) && decoded.includes(s4Lower))
            || (hasContext && (decoded.includes(p4Lower) || decoded.includes(s4Lower)))
          ) {
            return '[REDACTED]'
          }
        }
        return token
      })
    }

    // R6 P0-01: scrub backslash/HTML-entity encoded key tokens (`\u0073\u006b...`, `&#x73;...`).
    if (out.includes('\\') || out.includes('&')) {
      const hasContext = SUSPICIOUS_KEY_CONTEXT_RE.test(out)
      out = out.replace(/(?:\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}|&#x?[0-9A-Fa-f]+;|[A-Za-z0-9._~+/*-]){6,}/g, (token) => {
        if (!token.includes('\\') && !token.includes('&')) return token
        const decoded = decodeEscapesLossy(token).normalize('NFKC').toLowerCase()
        if (
          decoded.includes(keyLower)
          || sharesKeyFragment(decoded, keyLower, fragmentLen, keyFragments, keyFragments5)
          || (decoded.includes(p4Lower) && decoded.includes(s4Lower))
          || (hasContext && (decoded.includes(p4Lower) || decoded.includes(s4Lower)))
        ) {
          return '[REDACTED]'
        }
        return token
      })
    }

    // R4/R5/R6 P0-01: directly scrub masked prefix/suffix echoes BEFORE token scanning using
    // universal mask-run matching (both contiguous AND space-separated glyphs like `• • • •`, `* * * *`)
    // with optional whitespace on BOTH two-sided AND one-sided patterns. Quantifiers stay strictly bounded.
    const prefix3 = escapeRegExp(key.slice(0, 3))
    const suffix3 = escapeRegExp(key.slice(-3))
    const prefix4 = escapeRegExp(key.slice(0, 4))
    const suffix4 = escapeRegExp(key.slice(-4))
    const keyChar = '(?:[A-Za-z0-9_~+/-]|\\.(?!\\.))'
    const maskTailChar = `(?:[A-Za-z0-9_~+/*#-]|${NON_ASCII_MASK_CHAR})`
    out = out.replace(
      new RegExp(`${prefix3}${keyChar}{0,24}[ \\t]{0,2}${MASK_RUN_PATTERN}[ \\t]{0,2}${keyChar}{0,24}${suffix3}`, 'giu'),
      '[REDACTED]',
    )
    out = out.replace(
      new RegExp(`${prefix4}${keyChar}{0,24}[ \\t]{0,2}${MASK_RUN_PATTERN}(?:[ \\t]{0,2}${maskTailChar}){0,16}`, 'giu'),
      '[REDACTED]',
    )
    out = out.replace(
      new RegExp(`(?:${maskTailChar}[ \\t]{0,2}){0,16}${MASK_RUN_PATTERN}[ \\t]{0,2}${keyChar}{0,24}${suffix4}`, 'giu'),
      '[REDACTED]',
    )
  }

  return out
}

// A known-key fragment may itself be a field name (e.g. "secret"). Mask fragments only
// after examining assignments, so replacing the name cannot orphan the value.
function scrubKnownKeyFragments(text: string, apiKey: string | null | undefined): string {
  const key = apiKey?.trim().normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase()
  if (!key || key.length < 8) return text
  const len = Math.min(6, Math.max(4, Math.floor(key.length / 2)))
  const fragments = buildKeyFragmentSet(key, len)
  const shortFragments = key.length >= 10 && len > 5 ? buildKeyFragmentSet(key, 5) : new Set<string>()
  return text.replace(/[A-Za-z0-9._~+/*•●·∗…:=-]{5,}/g, (token) =>
    sharesKeyFragment(token.toLowerCase(), key, len, fragments, shortFragments) ? '[REDACTED]' : token,
  )
}

const LLM_TOKEN_COUNT_PARAM_RE =
  /^(?:(?:max|min|prompt|completion|input|output|total|context|cached|reasoning|num|billed|used|remaining|available)(?:completion|output|input|prompt)?tokens|token(?:limit|count|budget|usage|size|window|length))$/i

const SENSITIVE_X_HEADER_INNER_RE =
  /(?:api[-_]?key|auth(?:orization|enticate|token)?|secret|token|cookie|session|passwd|password|passphrase|cred(?:ential)?s?|csrf|xsrf|jwt|bearer|hmac|signature|(?:^|[-_])(?:api|access|key|sid|sig)(?:[-_]|$))/i

const SENSITIVE_SEGMENT_RE =
  /^(?:apikey|api[-_]?key|authorization|authenticate|auth|cookie|secret|token|password|passwd|passphrase|credentials?|session|session[-_]?id|sid|jwt|bearer|signature|sig|hmac|csrf|xsrf|key)$/i

const AUTHORIZATION_KNOWN_SCHEMES_RE =
  /^(?:bearer|basic|digest|apikey|api-key|aws4-hmac-sha256|hoba|mutual|negotiate|oauth|scram-sha-256|vapid|hmac|mac|sigv4|signature)$/i

const AUTHORIZATION_PROSE_WORDS: ReadonlySet<string> = new Set([
  'failed', 'required', 'error', 'denied', 'invalid', 'missing', 'header', 'headers', 'check',
  'rejected', 'expired', 'succeeded', 'is', 'was', 'has', 'not', 'disabled', 'enabled', 'for',
  'of', 'to', 'by', 'from', 'with', 'without', 'must', 'cannot', 'could', 'did', 'does',
  'unavailable', 'unsupported', 'refused', 'blocked', 'revoked', 'needed', 'expected', 'provided',
  'given', 'mismatch', 'timeout', 'scheme', 'method', 'type', 'format', 'scope', 'permission',
  'access', 'code', 'value', 'field', 'parameter', 'param', 'credentials', 'credential', 'service',
  'server', 'gateway', 'endpoint', 'request', 'response', 'client', 'user', 'account', 'policy',
  'rule', 'mode', 'level', 'status', 'state', 'result', 'info', 'details', 'message', 'reason',
  'issue', 'problem', 'failure', 'warning', 'notice', 'unknown', 'unrecognized', 'incorrect',
  'malformed', 'empty', 'null', 'none', 'key', 'token', 'values', 'valid', 'supplied', 'found',
  'in', 'at', 'on', 'should', 'passed', 'are', 'were', 'verification', 'presented', 'present',
])

// In compact field names "key" alone is ambiguous (monkey, turkey, hockey). Require a
// credential qualifier there. An explicit word boundary (tenantKey, tenant_key) is sufficient.
const COMPACT_CREDENTIAL_SUFFIX_RE =
  /(?:token|secret|password|passwd|passphrase|cookie|credentials?|auth|authorization|authenticate|session(?:id)?|signature|(?:api|access|auth|secret|private|public|signing|master|subscription|encryption|app|client|service|webhook|gateway|proxy|security|session|account|consumer|developer|project|tenant|user|ssh|hmac|bearer|id|refresh|oauth|csrf|xsrf)key)$/i

function isSensitiveCredentialName(rawName: string): boolean {
  const name = rawName.trim().replace(/^["'\\]+|["'\\]+$/g, '')
  if (/^api\s+(?:key(?:\s+provided)?|secret|token)$/i.test(name)) return true
  // Split before folding case, including acronym boundaries (APIKey, XAuthToken).
  const parts = name.split(/[.[\]"']+/).filter(Boolean)
  return parts.some(isSensitiveCredentialPart)
}

function isSensitiveCredentialPart(part: string): boolean {
  const leaf = part.trim()
    .replace(/([A-Z])(?=[A-Z][a-z])/g, '$1-')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
  const compact = leaf.replace(/[-_]/g, '')
  if (!compact || LLM_TOKEN_COUNT_PARAM_RE.test(compact)) return false
  if (COMPACT_CREDENTIAL_SUFFIX_RE.test(compact)) return true
  if (/^x[-_]/.test(leaf) && SENSITIVE_X_HEADER_INNER_RE.test(leaf.slice(2))) return true
  return leaf.split(/[-_]+/).some((part) => SENSITIVE_SEGMENT_RE.test(part))
}

const STRUCTURED_PAYLOAD_SYNTAX_RE = /(?:\{|\}|\[[\s"'\[{]|\\["']|\(\s*["'][^"']+["']\s*,)/

/**
 * Fail-closed check (R15 P0-01): after all redaction passes, if free text STILL looks like a
 * structured serialization (JSON/tuple/name-value object/escaped JSON) referencing headers or
 * credential keywords and retains any non-redacted value inside structured delimiters, discard it.
 */
function hasResidualStructuredSensitivePayload(scrubbed: string): boolean {
  if (!STRUCTURED_PAYLOAD_SYNTAX_RE.test(scrubbed)) return false
  const unescaped = scrubbed.replace(/\\(["'])/g, '$1')
  const names = unescaped.match(/[A-Za-z][A-Za-z0-9_.-]*/g) ?? []
  if (!names.some((name) => /^(?:request[-_]?|raw[-_]?)?headers$/i.test(name) || isSensitiveCredentialName(name))) return false
  // Strip already-safely-redacted `"<sensitive-key>": [REDACTED]` pairs so plain redacted debug
  // echoes like `{"x-api-key": [REDACTED], "secret": [REDACTED]}` remain valid, while ANY
  // structured header container (`"headers": ...`, tuples, name/value objects, escaped nested JSON,
  // or unredacted fields alongside credential keywords) fails closed.
  const withoutRedactedPairs = unescaped.replace(
    /["']([^"'\r\n]{1,64})["']\s*[:=]\s*\[REDACTED\]/gi,
    (m, keyName: string) => (isSensitiveCredentialName(keyName) ? '' : m),
  )
  // If any escaped quote or quoted literal / non-trivial value still remains inside `{...}` / `[...]` / `(...)`:
  if (/\\["']/.test(scrubbed)) return true
  if (/["'][^"']+["']/.test(withoutRedactedPairs)) return true
  return false
}

function isMultiTokenHeaderName(rawName: string): boolean {
  const normalized = rawName.trim().toLowerCase().replace(/^["'\\]+|["'\\]+$/g, '')
  const leaf = normalized.split('.').pop() || normalized
  return /(?:auth(?:orization|enticate)?|cookie)$/.test(leaf)
}

function isRedactedEndValue(rest: string): boolean {
  return /^\[REDACTED\][.,;]?$/.test(rest.trim())
}

function isAlreadySafelyRedactedKvValue(keyName: string, rest: string): boolean {
  const trimmed = rest.trim()
  if (isRedactedEndValue(trimmed)) return true
  if (isMultiTokenHeaderName(keyName)) return false
  // Allow an already-redacted single-token KV value terminated by sentence punctuation (e.g.
  // `Rejected key=[REDACTED]. Also [REDACTED].`), while the loop continues scanning the remainder
  // of the line for any subsequent sensitive assignment (`token=...`).
  return /^\[REDACTED\]\.\s+/.test(trimmed)
}

// Share the scanner across redaction and validation. Include dotted paths, array indices
// and bracketed parameters in both raw and decoded queries.
function credentialAssignmentPattern(): RegExp {
  return /(?<![A-Za-z0-9_-])(api\s+key(?:\s+provided)?|api\s+secret|api\s+token|[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\[\s*(?:(?:["'][A-Za-z0-9_.-]*["']?|[A-Za-z0-9_.-]+["']?)\s*)?\])*)\s*(?:=>|[:=])\s*/gi
}

// Labels can be chained before a value. Bound the scan and treat any
// additional labels as part of the sensitive tail, never as proof of prose.
const CREDENTIAL_LABEL_RE =
  /^(header|headers|value|values|token|key|string|field|param|parameter|provided|supplied|passed|sent|received|given|was|is|are|were|equals|as|of)(?=\s|[:=]|$)/i

// Only whole diagnostic phrases can follow a credential without being a
// value. No free-form project names, identifiers, or arbitrary English words.
const AUTH_STATUS_PROSE_RE = new RegExp(
  '^(?:' + /(?:invalid|incorrect|expired|revoked|disabled|missing|malformed|not valid|not authorized|not authenticated)(?: (?:or|and) (?:invalid|incorrect|expired|revoked|disabled|missing|malformed))?(?: (?:for|in) (?:this|the|your) (?:project|account|organization|region|workspace|request))?/.source
    + '|(?:has |have )?(?:' + BALANCE_STATUS + '))[.!?]?$',
  'i',
)

// Keep only closed count/validation prose after a bare "token". In
// particular, "value" can also be a label before an actual credential.
function isTokenDiagnosticProse(rest: string): boolean {
  if (/^(?:(?:value|format|supplied|provided|passed) )?(?:in|via) (?:the )?(?:HTTP )?(?:Proxy-)?Authorization header[.!?]?$/i.test(rest)) return true
  if (/^(?:signature(?: verification failed)?|(?:has |is |was )?(?:expired|revoked|invalid|disabled|valid|unrecognized|missing)|(?:is |was )?(?:not|never) (?:valid|authenticated|authorized))[.!?]?$/i.test(rest)) return true
  if (/^(?:is |was )?valid[.!;]\s+/i.test(rest)) return true
  if (!/^(?:counts?|limits?|budgets?|usage|sizes?|lengths?|windows?|allowance|caps?|number|total|per|maximum|minimum|param(?:eter)?s?|ranges?|values?|quotas?|thresholds?|allocations?|bounds?|settings?)\b/i.test(rest)) return false
  const tail = rest.replace(/^\w+/, '').trim()
  if (/^(?:exceeded|reached|supplied by caller|(?:is )?(?:invalid|too (?:high|low|large|small)))?[.!?]?$/i.test(tail)) return true
  const param = /^for\s+([\w-]+)(.*)$/i.exec(tail)
  if (param && !LLM_TOKEN_COUNT_PARAM_RE.test(param[1].replace(/[-_]/g, ''))) return false
  // Validate the entire constraint and any follow-up advice. An arbitrary
  // suffix could still be a credential, even after a known parameter name.
  const constraint = (param ? param[2] : tail).replace(/[.!?]\s+please reduce your request length[.!?]?$/i, '')
  if (/^[:=]?\s*(?:expected|must be|should be)\s+between\s+\d{1,10}\s+(?:to|and)\s+\d{1,10}[.!?]?$/i.test(constraint)) return true
  return /^(?: with this API key|[:=]?\s*(?:(?:expected|must be|should be|maximum|minimum|between)\s+)?(?:an? (?:positive )?integer|\d+(?: (?:to|and) \d+)?))?[.!?]?$/i.test(constraint)
}

// Return the last safe prefix position. Both redaction and the residual
// checks of nested percent/escape encodings must walk the entire label chain.
function spaceCredentialEnd(text: string): number | null {
  const prefix = /(?<![a-z0-9_%\\-])((?:api|access|auth|session|refresh|id|oauth|client|secret|private|signing|master|subscription|service|webhook|encryption|app|security|csrf|xsrf)[\s+]+(?:token|secret|key)|[a-z][a-z0-9_-]*)["']?(?:\s|\+|%(?:20|09|0a|0d)|\\(?:u00|x)(?:20|09|0a|0d)|\\[nrt])+/gi
  for (const match of text.matchAll(prefix)) {
    const name = match[1]
    const scheme = /^(?:bearer|basic|digest|apikey|oauth|aws4-hmac-sha256)$/i.test(name)
    const header = /^(?:(?:proxy[-_]?)?authorization|(?:set[-_]?)?cookie|x[-_]?auth[a-z0-9_-]*)$/i.test(name)
    const compound = /^(?:x[-_]|api\s)|(?:token|secret|key|password|passwd|cookie|sessionid|credentials?)$/i.test(name)
      && !/^(?:token|key|secret|credentials?)$/i.test(name) && isSensitiveCredentialName(name)
    const bareToken = /^token$/i.test(name)
    if (!scheme && !header && !compound && !bareToken && !/[\s+]/.test(name)) continue
    let end = match.index + name.length
    let rest = text.slice(match.index + match[0].length)
    if (bareToken && isTokenDiagnosticProse(rest)) continue
    let labels = 0
    while (labels < 4) {
      const label = CREDENTIAL_LABEL_RE.exec(rest)
      if (!label) break
      end = text.length - rest.length + label[0].length
      rest = text.slice(end).trimStart()
      labels++
    }
    const separator = /^(?:=>|[:=])/.exec(rest)
    if (separator) {
      end = text.length - rest.length + separator[0].length
      rest = text.slice(end).trimStart()
    }
    if (!rest || isRedactedEndValue(rest) || /^\[REDACTED\]\)[.,;]?$/.test(rest)) continue
    if (separator || CREDENTIAL_LABEL_RE.test(rest)) return end
    if (AUTH_STATUS_PROSE_RE.test(rest)) continue
    if (bareToken) return end
    const word = rest.match(/^\S+/)?.[0].toLowerCase() ?? ''
    const tail = rest.slice(word.length).trim()
    if (header && AUTHORIZATION_KNOWN_SCHEMES_RE.test(word) && isRedactedEndValue(tail)) continue
    // One common word must not exempt the rest of an ambiguous header.
    // Accept a complete status or a recognizable diagnostic phrase only.
    if ((!tail || /[.,;!?]$/.test(word)) && AUTHORIZATION_PROSE_WORDS.has(word.replace(/[.,;!?]$/, ''))) continue
    if (/^(?:(?:not|never) (?:valid|authorized|authenticated)|unexpectedly (?:empty|missing)|failed for account|does not have access to model [\w.-]+)(?:[.,;!?]|$)/i.test(rest)) continue
    if (/^valid\s+(?:but|however|yet|though|although|while|whereas|except)\b/i.test(rest)) continue
    const param = /^for\s+([\w-]+)/i.exec(rest)?.[1]
    if (param && LLM_TOKEN_COUNT_PARAM_RE.test(param.replace(/[-_]/g, ''))) continue
    return end
  }
  return null
}

function redactLineSensitiveAssignments(line: string): string {
  // 1. Bracketed header/cookie map assignments (`headers[Cookie]=...`, `cookies['sid']: ...`).
  // Match ONLY the prefix (never consuming rest-of-line on non-sensitive keys) so an earlier
  // non-sensitive assignment never skips a later sensitive assignment on the same line.
  const bracketPrefixRe = /\b(headers?|cookies?|meta|req|request)\s*\[\s*["']?([^\]\r\n]{1,64})["']?\s*\]\s*(?:=>|[:=])\s*/gi
  let bm: RegExpExecArray | null
  while ((bm = bracketPrefixRe.exec(line)) !== null) {
    const container = bm[1].toLowerCase()
    const keyName = bm[2]
    if (!container.startsWith('header') && !container.startsWith('cookie') && !isSensitiveCredentialName(keyName)) {
      continue
    }
    const rest = line.slice(bracketPrefixRe.lastIndex)
    if (!rest.trim() || isRedactedEndValue(rest)) continue
    return `${line.slice(0, bracketPrefixRe.lastIndex)}[REDACTED]`
  }

  // 2. Unquoted sensitive HTTP headers & credential assignments (`Cookie: ...`, `X-Auth: ...`, `token=...`).
  // Stop at the FIRST unquoted unredacted sensitive assignment on the line and redact through end-of-line,
  // including query and fragment values whose end may be ambiguous (quotes, spaces, folded lines).
  const unquotedPrefixRe = credentialAssignmentPattern()
  let um: RegExpExecArray | null
  while ((um = unquotedPrefixRe.exec(line)) !== null) {
    const keyName = um[1]
    if (!isSensitiveCredentialName(keyName)) continue
    const rest = line.slice(unquotedPrefixRe.lastIndex)
    if (!rest.trim() || isAlreadySafelyRedactedKvValue(keyName, rest)) continue
    return `${line.slice(0, unquotedPrefixRe.lastIndex)}[REDACTED]`
  }

  return line
}

// Inspect each canonical view before truncation. Decoding a password may
// introduce '/', '?', whitespace or another '@', so a URL parser alone
// cannot prove that the whole userinfo has been removed.
function hasUrlUserinfo(view: string): boolean {
  if (!view.includes('@')) return false
  const candidate = view.replaceAll('//[REDACTED]@', '//')
  const at = candidate.lastIndexOf('@')
  return at >= 0 && (candidate.slice(0, at).includes('//')
    || /(?:^|[\s="'(])[^/\s:]+:[^/\s@]+@[\w.-]+/i.test(candidate))
}

// Check URL structure before any other redactor can remove a delimiter,
// then validate the final result with the same bounded decoding loop.
function hasUnsafeCredentialView(scrubbed: string, urlsOnly = false): boolean {
  let view = scrubbed
  for (let depth = 0; depth <= 4; depth++) {
    if (hasUrlUserinfo(view) || (!urlsOnly && hasResidualUnredactedCredentialAssignment(view))) return true
    const decoded = decodeEscapesLossy(decodePercentSequencesLossy(view))
      .normalize('NFKC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\\(["'\\:=/@])/g, '$1')
      .replace(/\\[nrt]/g, ' ')
      .replace(/&(?:quot|apos);/gi, '"')
      .replace(/&colon;/gi, ':')
      .replace(/&equals;/gi, '=')
      .replace(/&sol;/gi, '/')
      .replace(/&commat;/gi, '@')
    if (decoded === view) return false
    view = decoded
  }
  return true
}

function hasResidualUnredactedCredentialAssignment(view: string): boolean {
  if (hasResidualStructuredSensitivePayload(view)) return true
  // An earlier exact/encoded known-key match may have replaced the name itself.
  if (/\[REDACTED\]["']?\s*[:=]\s*(?!\s|\[REDACTED\])\S/i.test(view)) return true
  // 1. Check bracketed header/cookie containers (`headers[Cookie]=...`, `cookies['sid']: ...`).
  const bracketRe = /\b(headers?|cookies?|meta|req|request)\s*\[\s*["']?([^\]\r\n]{1,64})["']?\s*\]\s*(?:=>|[:=])\s*/gi
  let bm: RegExpExecArray | null
  while ((bm = bracketRe.exec(view)) !== null) {
    const container = bm[1].toLowerCase()
    const key = bm[2]
    const rest = view.slice(bracketRe.lastIndex)
    if ((container.startsWith('header') || container.startsWith('cookie') || isSensitiveCredentialName(key)) && rest.trim() && !isRedactedEndValue(rest)) {
      return true
    }
  }

  // 2. Check quoted sensitive key assignments (`"Cookie": ...`, `'X-Auth': ...`).
  const quotedRe = /(["'])([^"'\r\n]{1,64})\1\s*(?:=>|[:=])\s*/gi
  let qm: RegExpExecArray | null
  while ((qm = quotedRe.exec(view)) !== null) {
    const keyName = qm[2]
    if (!isSensitiveCredentialName(keyName)) continue
    const rest = view.slice(quotedRe.lastIndex).trim()
    if (!rest) continue
    // Valid if value is strictly `[REDACTED]` (or `"[REDACTED]"`) followed by end-of-string,
    // JSON closing delimiter, period, OR (for non-multi-token headers) plain prose without `;=:[]{}'"`.
    if (isMultiTokenHeaderName(keyName)) {
      if (!/^(?:["']?\[REDACTED\]["']?)(?:\s*$|\s*[.,}\])](?:\s|$))/.test(rest)) return true
    } else if (
      !/^(?:["']?\[REDACTED\]["']?)(?:\s*$|\s*[.,}\])](?:\s|$)|\s+[^;=:'"`[\]{}]+$)/.test(rest)
    ) {
      return true
    }
  }

  // 3. Check unquoted sensitive header & key=value assignments (`Cookie: ...`, `X-Auth: ...`, `token=...`, `?api_key=...`).
  const unquotedRe = credentialAssignmentPattern()
  let um: RegExpExecArray | null
  while ((um = unquotedRe.exec(view)) !== null) {
    const keyName = um[1]
    if (!isSensitiveCredentialName(keyName)) continue
    const rest = view.slice(unquotedRe.lastIndex).trim()
    if (!rest) continue
    if (!isAlreadySafelyRedactedKvValue(keyName, rest)) {
      return true
    }
  }

  return spaceCredentialEnd(view) !== null
}

/**
 * Scrub secrets, credentials, control characters, and excessive length from an upstream
 * probe error string. Safe to call repeatedly (idempotent).
 */
export function scrubProbeErrorText(
  raw: string,
  apiKey?: string | null,
  maxChars = MAX_UPSTREAM_SUMMARY_CHARS,
): string | null {
  if (typeof raw !== 'string') return null
  // Never slice off a closing delimiter before inspecting the credential.
  if (raw.length > 4096) return null
  // Redact through the final literal @ in the authority. Encoded or
  // escaped delimiters are also checked after each decoding pass below.
  const withoutUserinfo = raw.replace(/\/\/[^/\s?#]*@/g, '//[REDACTED]@')
  if (hasUnsafeCredentialView(withoutUserinfo, true)) return null
  let out = scrubKnownApiKey(withoutUserinfo, apiKey)

  // Replace PEM blocks before collapsing newlines so multi-line blocks are fully removed.
  out = out.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/gi, '[REDACTED]')
  // R16/R17 P0-01: BEFORE collapsing newlines, scan each line cleanly without skipping past
  // non-sensitive prefixes (e.g. `invalid request: token=...`) and redact bracketed header maps
  // and ALL unquoted sensitive HTTP headers / credential assignments through end-of-line.
  out = out
    .split(/\r?\n/)
    .map((line) => redactLineSensitiveAssignments(line))
    .join('\n')
  // Preserve line boundaries until credential checks have seen folded values.
  out = out.replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]+/g, ' ').trim()
  if (!out) return null

  // Redact quoted/JSON sensitive keys (including escaped JSON keys `\"X-Api-Key\":\"...\"`,
  // scalar values AND JSON array values, R14/R15 P0-01). When a quoted sensitive key has an
  // UNQUOTED value (e.g. `"Cookie": prefs=[en]; foo=...`), consume to end-of-string.
  out = out.replace(
    /(\\*["'])([^"'\r\n]{1,64})\1(\s*(?:=>|[:=])\s*)(?:(?:bearer|basic|token)\s+)?(\[[^\]]*\]|\\*"(?:\\.|[^"\\])*\\*"|\\*'(?:\\.|[^'\\])*\\*'|[^\r\n]+)/gi,
    (match, quote: string, keyName: string, sep: string, val: string) => {
      if (!isSensitiveCredentialName(keyName)) return match
      const cleanQuote = quote.endsWith('"') ? '"' : quote.endsWith("'") ? "'" : ''
      const cleanSep = sep.trim() === '=>' ? ' => ' : `${sep.trim()} `
      // Quoted string or JSON array value inside a JSON object: redact just that value so sibling JSON keys stay parseable.
      if (
        val.startsWith('[')
        || val.startsWith('"')
        || val.startsWith("'")
        || val.startsWith('\\"')
        || val.startsWith("\\'")
      ) {
        return `${cleanQuote}${keyName}${cleanQuote}${cleanSep}[REDACTED]`
      }
      if (isRedactedEndValue(val)) return match
      return `${cleanQuote}${keyName}${cleanQuote}${cleanSep}[REDACTED]`
    },
  )
  // Redact header tuple pairs (`["X-Api-Key", "..."]`, `('X-Api-Key', '...')`) and name/value objects (R15 P0-01).
  out = out.replace(
    /([\[(]\s*["']([^"'\r\n]{1,64})["']\s*,\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,
    (match, prefix: string, keyName: string) =>
      isSensitiveCredentialName(keyName) ? `${prefix}"[REDACTED]"` : match,
  )
  out = out.replace(
    /(["'](?:name|key|header)["']\s*:\s*["']([^"'\r\n]{1,64})["']\s*,\s*["'](?:value|val)["']\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[[^\]]*\])/gi,
    (match, prefix: string, keyName: string) =>
      isSensitiveCredentialName(keyName) ? `${prefix}"[REDACTED]"` : match,
  )
  out = out.replace(
    /(["'](?:value|val)["']\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[[^\]]*\])(\s*,\s*["'](?:name|key|header)["']\s*:\s*["']([^"'\r\n]{1,64})["'])/gi,
    (match, prefix: string, suffix: string, keyName: string) =>
      isSensitiveCredentialName(keyName) ? `${prefix}"[REDACTED]"${suffix}` : match,
  )
  // Redact space-separated quoted values, including generic names like "token".
  out = out.replace(
    /((?<![A-Za-z0-9_.-])([A-Za-z][A-Za-z0-9_.-]*)\s+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,
    (match, prefix: string, keyName: string) =>
      isSensitiveCredentialName(keyName) ? `${prefix}[REDACTED]` : match,
  )
  const credentialEnd = spaceCredentialEnd(out)
  if (credentialEnd !== null) {
    const prefix = out.slice(0, credentialEnd)
    const closing = /\([^()]*$/.test(prefix) && out.endsWith(')') ? ')' : ''
    out = prefix + ' [REDACTED]' + closing
  }
  // Redact well-known provider key prefixes (including partially masked echoes with `*`, `…`, or bullet chars).
  out = out.replace(
    /\b(?:sk|pk|rk|ak|gsk|xai|hf|pplx|r8|pat|ghp|gho|ghs|glpat|xox[baprs]|AIza|AKIA)[-_A-Za-z0-9*…•●·∗]{6,}/gi,
    '[REDACTED]',
  )
  // Redact JWTs.
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]')
  // Redact opaque long mixed alphanumeric tokens (>= 32 chars) to catch unknown relay key formats.
  out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, (token) =>
    /[A-Za-z]/.test(token) && /\d/.test(token) ? '[REDACTED]' : token,
  )

  out = out.trim()
  if (!out) return null
  // R5/R15/R17 P0-01 fail-closed safety nets: if ANY residual known-key fragment, unredacted structured
  // credential/header payload, OR unredacted credential/header assignment survives after all redaction
  // passes (including percent-/escape-decoded views), discard the free-text summary conservatively.
  if (hasUnsafeCredentialView(out)) return null
  // Retain diagnostic clause boundaries when making the public summary single-line.
  out = out.replace(/[\r\n]+/g, '; ').replace(/\s+/g, ' ')
  out = scrubKnownKeyFragments(out, apiKey).replace(/(?:\[REDACTED\]){2,}/g, '[REDACTED]')
  if (hasResidualKnownKeyLeak(out, apiKey)) return null
  if (out.length > maxChars) {
    return `${out.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
  }
  return out
}

export function sanitizeUpstreamIdentifier(raw: unknown, apiKey?: string | null): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const asText = String(raw)
    return SAFE_IDENTIFIER_RE.test(asText) ? asText : null
  }
  if (typeof raw !== 'string') return null
  const scrubbed = scrubProbeErrorText(raw, apiKey, MAX_UPSTREAM_CODE_CHARS)
  if (!scrubbed || scrubbed.includes('[REDACTED]')) return null
  return SAFE_IDENTIFIER_RE.test(scrubbed) ? scrubbed : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/**
 * Shared structured-JSON prefix detector (R16/R17 P2-01): identifies JSON object/array dumps
 * (valid, malformed, or truncated) while preserving ordinary bracketed diagnostic prefixes like
 * `[gateway] Insufficient balance` or `[402] Insufficient balance` across ALL entry points
 * (`error.message`, `text/plain` response body, and top-level JSON string response body).
 */
function startsLikeStructuredJson(text: string): boolean {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('{')) return true
  if (!trimmed.startsWith('[')) return false
  return /^\[(?:\s*["'\[{\]]|\s+(?=\S)|\s*(?:null|true|false|-?\d+(?:\.\d+)?)\s*(?:,|\s*\]\s*$))/i.test(trimmed)
}

interface DiagnosticPair {
  display: string | null
  signal: string
}

// A credential may precede the only useful diagnostic on a line. Recover
// lost evidence from bounded, allowlisted message fields as fixed literals
// only. Never copy a match, credential value or raw suffix into extraSignals.
function lostDiagnosticSignals(raw: string, safe: string): string[] {
  if (raw === safe) return []
  const signals: string[] = []
  if (hasBalanceDiagnosticSignal(raw) && !hasBalanceDiagnosticSignal(safe)) signals.push('insufficient balance')
  if (RATE_LIMIT_SIGNAL_RE.test(raw) && !RATE_LIMIT_SIGNAL_RE.test(safe)) signals.push('rate limited')
  if (MODEL_UNAVAILABLE_SIGNAL_RE.test(raw) && !MODEL_UNAVAILABLE_SIGNAL_RE.test(safe)) signals.push('model not found')
  if (PARAMETER_SIGNAL_RE.test(raw) && !PARAMETER_SIGNAL_RE.test(safe)) signals.push('unsupported parameter')
  // Remove neutral header assignments before checking prose. Otherwise a
  // gateway's "rejected Cookie: ..." debug echo becomes an auth diagnosis.
  const prose = raw.replace(/\b[a-z][\w-]*\s*[:=]\s*\S+/gi, (assignment) => {
    const field = assignment.split(/[:=]/, 1)[0]
    return isSensitiveCredentialName(field) ? field + ': [REDACTED]' : assignment
  })
  if (!hasCredentialRejection(safe) && hasCredentialRejection(prose)) signals.push('authentication failed')
  return signals
}

function scrubSummaryAndSignal(
  raw: string,
  apiKey?: string | null,
  allowNestedJsonExtract = true,
): DiagnosticPair | null {
  const trimmed = raw.trim()
  // R15 P0-01 & R16/R17 P2-01: if an upstream stuffs a raw JSON object/array dump inside an allowlisted
  // message field (e.g. `{"headers":[["X-Api-Key","..."]]}` or `[["X-Api-Key","..."]]`), NEVER treat
  // the raw JSON dump as free text — only extract allowlisted inner prose message (depth 1).
  if (startsLikeStructuredJson(trimmed)) {
    if (!allowNestedJsonExtract) return null
    try {
      const inner = JSON.parse(trimmed)
      const innerRec = asRecord(inner)
      if (!innerRec) return null
      const innerErr = asRecord(innerRec.error)
      const innerCandidates = [
        innerErr && typeof innerErr.message === 'string' ? innerErr.message : null,
        innerErr && typeof innerErr.msg === 'string' ? innerErr.msg : null,
        typeof innerRec.message === 'string' ? innerRec.message : null,
        typeof innerRec.msg === 'string' ? innerRec.msg : null,
        typeof innerRec.detail === 'string' ? innerRec.detail : null,
      ]
      for (const candidate of innerCandidates) {
        if (!candidate) continue
        const pair = scrubSummaryAndSignal(candidate, apiKey, false)
        if (pair) return pair
      }
    } catch {
      // Malformed / truncated JSON dump in message field -> fail closed.
    }
    return null
  }
  const safe = scrubProbeErrorText(raw, apiKey, MAX_UPSTREAM_SIGNAL_CHARS)
  const bounded = scrubKnownApiKey(raw.slice(0, MAX_UPSTREAM_SIGNAL_CHARS), apiKey)
  const closed = lostDiagnosticSignals(bounded, safe ?? '')
  if (!safe && !closed.length) return null
  const display = safe ? scrubProbeErrorText(raw, apiKey, MAX_UPSTREAM_SUMMARY_CHARS) : null
  const signal = [...closed, safe].filter(Boolean).join(' | ').slice(0, MAX_UPSTREAM_SIGNAL_CHARS)
  return { display, signal }
}

function extractFastApiDetail(detail: unknown, apiKey?: string | null): LlmUpstreamErrorSummary | null {
  if (typeof detail === 'string') {
    const pair = scrubSummaryAndSignal(detail, apiKey)
    if (!pair) return null
    return pair.signal !== pair.display
      ? { code: null, type: null, param: null, summary: pair.display, extraSignals: pair.signal }
      : { code: null, type: null, param: null, summary: pair.display }
  }
  if (!Array.isArray(detail) || detail.length === 0) return null
  const first = asRecord(detail[0])
  if (!first) return null
  const loc = Array.isArray(first.loc)
    ? first.loc.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number').join('.')
    : null
  const msg = typeof first.msg === 'string' ? first.msg : null
  const type = sanitizeUpstreamIdentifier(first.type, apiKey)
  const param = sanitizeUpstreamIdentifier(loc, apiKey)
  const combined = loc && msg ? `${loc}: ${msg}` : msg ?? loc
  const pair = combined ? scrubSummaryAndSignal(combined, apiKey) : null
  const summary = pair?.display ?? null
  const extraSignals = pair && pair.signal !== pair.display ? pair.signal : undefined
  if (!type && !param && !summary && !extraSignals) return null
  return extraSignals
    ? { code: type, type, param, summary, extraSignals }
    : { code: type, type, param, summary }
}

function hasDiagnosticTextSignal(text: string): boolean {
  return (
    hasBalanceDiagnosticSignal(text)
    || hasCredentialRejection(text)
    || AUTH_SIGNAL_RE.test(text)
    || RATE_LIMIT_SIGNAL_RE.test(text)
    || MODEL_UNAVAILABLE_SIGNAL_RE.test(text)
    || TOKEN_QUANTITY_SIGNAL_RE.test(text)
    || PARAMETER_SIGNAL_RE.test(text)
  )
}

function extractSummaryFromParsedJson(parsed: unknown, apiKey?: string | null): LlmUpstreamErrorSummary | null {
  const root = asRecord(parsed)
  if (!root) return null

  const errObj = asRecord(root.error)
  const errDetail = errObj && errObj.detail !== undefined ? extractFastApiDetail(errObj.detail, apiKey) : null
  const rootDetail = root.detail !== undefined ? extractFastApiDetail(root.detail, apiKey) : null

  // Merge allowlisted structured fields across nested `error`, top-level `root`, and `detail`
  // WITHOUT early-returning so a generic `error.type` or boilerplate `detail` never masks
  // explicit codes or balance/auth/model diagnostics on sibling allowlisted fields (R5 P1-01, R6 P1-02).
  const code = pickPreferredUpstreamCode([
    errObj ? sanitizeUpstreamIdentifier(errObj.code, apiKey) : null,
    sanitizeUpstreamIdentifier(root.code, apiKey),
    errDetail?.code,
    rootDetail?.code,
  ])
  const type = pickPreferredUpstreamCode([
    errObj ? sanitizeUpstreamIdentifier(errObj.type, apiKey) : null,
    sanitizeUpstreamIdentifier(root.type, apiKey),
    errDetail?.type,
    rootDetail?.type,
  ])
  const param =
    (errObj ? sanitizeUpstreamIdentifier(errObj.param, apiKey) : null)
    ?? sanitizeUpstreamIdentifier(root.param, apiKey)
    ?? errDetail?.param
    ?? rootDetail?.param
    ?? null

  const pairFromDetail = (d: LlmUpstreamErrorSummary | null): DiagnosticPair | null => {
    const signal = d?.extraSignals ?? d?.summary
    return signal ? { display: d?.summary ?? null, signal } : null
  }

  const rawTextCandidates: Array<DiagnosticPair | null> = [
    errObj && typeof errObj.message === 'string' ? scrubSummaryAndSignal(errObj.message, apiKey) : null,
    errObj && typeof errObj.msg === 'string' ? scrubSummaryAndSignal(errObj.msg, apiKey) : null,
    pairFromDetail(errDetail),
    typeof root.message === 'string' ? scrubSummaryAndSignal(root.message, apiKey) : null,
    typeof root.msg === 'string' ? scrubSummaryAndSignal(root.msg, apiKey) : null,
    pairFromDetail(rootDetail),
    typeof root.error === 'string' ? scrubSummaryAndSignal(root.error, apiKey) : null,
  ]

  const distinctPairs: DiagnosticPair[] = []
  for (const pair of rawTextCandidates) {
    if (pair && !distinctPairs.some((existing) => existing.signal === pair.signal)) {
      distinctPairs.push(pair)
    }
  }

  // Prefer the first candidate carrying a recognized diagnostic signal (evaluated on bounded
  // scrubbed `signal` BEFORE 240-char display truncation, R13 P2-01) for display `summary`,
  // while preserving untruncated sanitized signals + remaining sanitized texts in `extraSignals`.
  const preferredIdx = distinctPairs.findIndex((pair) => pair.display && hasDiagnosticTextSignal(pair.signal))
  const summaryIdx = preferredIdx >= 0 ? preferredIdx : distinctPairs.findIndex((pair) => pair.display)
  const primary = distinctPairs[summaryIdx]
  const summary = primary?.display ?? null
  const signalList: string[] = []
  if (primary && primary.signal !== primary.display) {
    signalList.push(primary.signal)
  }
  for (let idx = 0; idx < distinctPairs.length; idx += 1) {
    if (idx !== summaryIdx) signalList.push(distinctPairs[idx].signal)
  }
  const extraSignals = signalList.length > 0
    ? signalList.join(' | ').slice(0, MAX_UPSTREAM_SIGNAL_CHARS * 2)
    : undefined

  if (!code && !type && !param && !summary && !extraSignals) return null
  return extraSignals
    ? { code, type, param, summary, extraSignals }
    : { code, type, param, summary }
}

function isLikelyHtml(text: string): boolean {
  const trimmed = text.trimStart()
  return /^<!doctype\s+html\b/i.test(trimmed) || /^<html\b/i.test(trimmed) || /<(?:head|body)\b/i.test(trimmed)
}

export interface ExtractUpstreamErrorOptions {
  contentType?: string | null
  truncated?: boolean
}

function isLikelyJsonPayload(rawBody: string, contentType?: string | null): boolean {
  if (startsLikeStructuredJson(rawBody)) return true
  if (contentType && /\bjson\b/i.test(contentType)) return true
  return false
}

/**
 * Parse a bounded upstream HTTP error response body (JSON, HTML, or plain text) into a
 * strictly sanitized `LlmUpstreamErrorSummary`. Returns `undefined` when nothing safe/useful exists.
 */
export function extractUpstreamErrorFromBody(
  rawBody: string,
  apiKey?: string | null,
  options?: ExtractUpstreamErrorOptions,
): LlmUpstreamErrorSummary | undefined {
  if (!rawBody || !rawBody.trim()) return undefined

  let parsedJson: unknown
  let isValidJson = false
  try {
    parsedJson = JSON.parse(rawBody)
    isValidJson = true
  } catch {
    // Non-JSON or truncated JSON upstream error body.
  }

  if (isValidJson) {
    // Strict JSON boundary (R6 P0-02 & R17 P2-01): when upstream returns valid JSON, ONLY extract from
    // allowlisted diagnostic fields. Never fall back to scrubbing/exposing arbitrary JSON objects
    // (e.g. `{ debug: { "x-api-key": "..." } }`) as plain text, while allowing ordinary bracketed
    // diagnostic prefixes inside top-level JSON strings (e.g. `"[gateway] Insufficient balance"`).
    if (typeof parsedJson === 'string') {
      const inner = parsedJson.trim()
      if (!inner || startsLikeStructuredJson(inner)) return undefined
      const pair = scrubSummaryAndSignal(inner, apiKey)
      if (!pair) return undefined
      return pair.signal !== pair.display
        ? { code: null, type: null, param: null, summary: pair.display, extraSignals: pair.signal }
        : { code: null, type: null, param: null, summary: pair.display }
    }
    return extractSummaryFromParsedJson(parsedJson, apiKey) ?? undefined
  }

  // R14 P0-01: NEVER fall back to plain-text display when a JSON-like or >16 KiB truncated body
  // fails JSON.parse (prevents truncated `{ "debug": { "headers": { "X-Api-Key": [...] } } }`
  // payloads from bypassing the strict JSON allowlist).
  if (isLikelyJsonPayload(rawBody, options?.contentType)) {
    return undefined
  }

  if (isLikelyHtml(rawBody)) {
    const titleMatch = rawBody.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i)
    const title = titleMatch ? scrubProbeErrorText(titleMatch[1], apiKey) : null
    return title ? { code: null, type: null, param: null, summary: title } : undefined
  }

  if (options?.truncated) {
    return undefined
  }

  const pair = scrubSummaryAndSignal(rawBody, apiKey)
  if (!pair) return undefined
  return pair.signal !== pair.display
    ? { code: null, type: null, param: null, summary: pair.display, extraSignals: pair.signal }
    : { code: null, type: null, param: null, summary: pair.display }
}

/**
 * Extract a strictly sanitized `LlmUpstreamErrorSummary` from an OpenAI SDK `APIError`-like object.
 */
export function extractUpstreamErrorFromSdkError(
  err: {
    status?: unknown
    code?: unknown
    type?: unknown
    param?: unknown
    error?: unknown
    message?: unknown
  },
  apiKey?: string | null,
): LlmUpstreamErrorSummary | undefined {
  const errObjPayload = asRecord(err.error)
  const fromPayload = extractSummaryFromParsedJson(err.error, apiKey)
  const code = pickPreferredUpstreamCode([sanitizeUpstreamIdentifier(err.code, apiKey), fromPayload?.code])
  const type = pickPreferredUpstreamCode([sanitizeUpstreamIdentifier(err.type, apiKey), fromPayload?.type])
  const param = sanitizeUpstreamIdentifier(err.param, apiKey) ?? fromPayload?.param ?? null

  let summary = fromPayload?.summary ?? null
  let extraSignals = fromPayload?.extraSignals
  if (!summary && typeof err.error === 'string') {
    const parsedErr = extractUpstreamErrorFromBody(err.error, apiKey)
    summary = parsedErr?.summary ?? null
    if (!extraSignals && parsedErr?.extraSignals) extraSignals = parsedErr.extraSignals
  }
  // If `err.error` was already a parsed JSON object lacking any allowlisted diagnostic fields,
  // do NOT fall back to scraping `err.message` (which is SDK's stringification of `err.error`, R6 P0-02).
  if (!summary && !errObjPayload && typeof err.message === 'string') {
    // OpenAI SDK formats message as `"400 <upstream text>"`; strip the redundant status prefix.
    const stripped = err.message.replace(/^\d{3}\s+/, '')
    if (stripped && stripped.toLowerCase() !== 'status code (no body)') {
      const parsedMsg = extractUpstreamErrorFromBody(stripped, apiKey)
      summary = parsedMsg?.summary ?? null
      if (!extraSignals && parsedMsg?.extraSignals) extraSignals = parsedMsg.extraSignals
    }
  }

  if (!code && !type && !param && !summary && !extraSignals) return undefined
  return extraSignals
    ? { code, type, param, summary, extraSignals }
    : { code, type, param, summary }
}

export interface BoundedErrorBodyResult {
  text: string
  truncated: boolean
}

/**
 * Read at most `MAX_UPSTREAM_ERROR_BYTES` from a fetch `Response` error body,
 * canceling the stream immediately once the limit is reached or when `signal` aborts
 * even if an in-flight `reader.read()` does not settle on its own.
 * Returns both the bounded text and whether reading hit the byte cap (`truncated`).
 */
export async function readBoundedErrorBody(
  response: Response,
  signal?: AbortSignal,
  maxBytes = MAX_UPSTREAM_ERROR_BYTES,
): Promise<BoundedErrorBodyResult> {
  if (signal?.aborted) {
    // Non-blocking cancel: an adversarial/stalled underlying cancel() MUST NOT stall an already-aborted probe.
    void response.body?.cancel().catch(() => {})
    return { text: '', truncated: false }
  }
  const reader = response.body?.getReader()
  if (!reader) return { text: '', truncated: false }

  let aborted = false
  let truncated = false
  let resolveAbort!: () => void
  const abortPromise = new Promise<{ aborted: true }>((resolve) => {
    resolveAbort = () => resolve({ aborted: true })
  })
  const triggerCancel = () => {
    try {
      void reader.cancel().catch(() => {})
    } catch {
      // Ignore synchronous cancel errors on already-errored streams.
    }
  }
  const onAbort = () => {
    aborted = true
    resolveAbort()
    triggerCancel()
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (!aborted) {
      if (signal?.aborted) {
        aborted = true
        triggerCancel()
        break
      }
      const next = await Promise.race([
        reader.read().then((res) => ({ aborted: false as const, res })),
        abortPromise,
      ])
      if (next.aborted || aborted || signal?.aborted) {
        aborted = true
        triggerCancel()
        break
      }
      const { done, value } = next.res
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - size
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining))
        size = maxBytes
        truncated = true
        // Trigger stream teardown immediately without awaiting an unbounded cancel() promise (R2 P2-01).
        triggerCancel()
        await Promise.resolve()
        break
      }
      chunks.push(value)
      size += value.byteLength
    }
  } catch {
    triggerCancel()
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // Lock may still be settling if an adversarial stream ignores cancel(); never throw from cleanup.
    }
  }
  return {
    text: !aborted && size > 0 ? Buffer.concat(chunks).toString('utf8') : '',
    truncated: !aborted && truncated,
  }
}

export async function readBoundedErrorBodyText(
  response: Response,
  signal?: AbortSignal,
  maxBytes = MAX_UPSTREAM_ERROR_BYTES,
): Promise<string> {
  const result = await readBoundedErrorBody(response, signal, maxBytes)
  return result.text
}

function sanitizeUpstreamSummaryObj(
  raw: LlmUpstreamErrorSummary | undefined,
  apiKey?: string | null,
): LlmUpstreamErrorSummary | null {
  if (!raw) return null
  const code = sanitizeUpstreamIdentifier(raw.code, apiKey)
  const type = sanitizeUpstreamIdentifier(raw.type, apiKey)
  const param = sanitizeUpstreamIdentifier(raw.param, apiKey)
  const summaryPair = raw.summary ? scrubSummaryAndSignal(raw.summary, apiKey) : null
  const summary = summaryPair?.display ?? null
  const signalParts: string[] = []
  if (summaryPair && summaryPair.signal !== summaryPair.display) {
    signalParts.push(summaryPair.signal)
  }
  if (raw.extraSignals) {
    const scrubbedExtra = scrubProbeErrorText(raw.extraSignals, apiKey, MAX_UPSTREAM_SIGNAL_CHARS * 2)
    if (scrubbedExtra && !signalParts.includes(scrubbedExtra)) {
      signalParts.push(scrubbedExtra)
    }
  }
  const extraSignals = signalParts.length > 0
    ? signalParts.join(' | ').slice(0, MAX_UPSTREAM_SIGNAL_CHARS * 2)
    : undefined
  if (!code && !type && !param && !summary && !extraSignals) return null
  return extraSignals
    ? { code, type, param, summary, extraSignals }
    : { code, type, param, summary }
}

function combinedSignalText(u: LlmUpstreamErrorSummary | null): string {
  if (!u) return ''
  return [u.code, u.type, u.summary, u.extraSignals].filter(Boolean).join(' ')
}

export function probeErrorCategoryOf(code: ModelProbeErrorCode): ModelProbeErrorCategory {
  switch (code) {
    case 'unauthorized':
      return 'auth'
    case 'insufficient_balance':
      return 'balance'
    case 'invalid_parameters':
    case 'bad_request':
      return 'parameters'
    case 'model_unavailable':
      return 'model'
    case 'rate_limited':
      return 'rate_limit'
    case 'refused':
    case 'output_unparseable':
      return 'output'
    case 'hard_disabled':
      return 'policy'
    case 'timeout':
    case 'unavailable':
      return 'network'
  }
}

export function makeStructuredProbeError(
  code: ModelProbeErrorCode,
  httpStatus: number | null = null,
  upstreamCode: string | null = null,
  upstreamSummary: string | null = null,
): StructuredProbeError {
  return {
    code,
    category: probeErrorCategoryOf(code),
    httpStatus,
    upstreamCode,
    upstreamSummary,
  }
}

/**
 * Classify a probe failure (`LlmError` or unknown error) into a structured diagnostic object
 * that preserves HTTP status and sanitized upstream error details while distinguishing
 * authentication, balance/quota, parameter/schema, model availability, rate-limit, and output issues.
 */
export function classifyProbeError(
  err: unknown,
  options?: { apiKey?: string | null },
): StructuredProbeError {
  const probeErr = err && typeof err === 'object' ? (err as ProbeErrorLike) : null
  const errCode = typeof probeErr?.code === 'string' ? probeErr.code : null
  const httpStatus =
    typeof probeErr?.providerStatus === 'number' && Number.isInteger(probeErr.providerStatus)
      ? probeErr.providerStatus
      : null
  const upstream = sanitizeUpstreamSummaryObj(probeErr?.upstreamError, options?.apiKey)
  // Emit only closed-allowlist standard protocol codes in StructuredProbeError.upstreamCode (R2 P0-01)
  // so arbitrary/custom upstream codes can never smuggle short key fragments into API responses or AdminLog.
  const upstreamCode = sanitizeAuditUpstreamCode(upstream?.code) ?? sanitizeAuditUpstreamCode(upstream?.type)
  const upstreamSummary = upstream?.summary ?? null
  const signalText = combinedSignalText(upstream)

  // Connection probes classify internally from bounded error bodies and attach ONLY a closed
  // `probeCode` (never retaining upstream free-text on `LlmError`); honor it directly.
  if (!upstream && probeErr?.probeCode) {
    return makeStructuredProbeError(probeErr.probeCode, httpStatus, null, null)
  }

  if (errCode === 'timeout') {
    return makeStructuredProbeError('timeout', null, null, null)
  }
  if (errCode === 'refused') {
    return makeStructuredProbeError('refused', httpStatus, upstreamCode, upstreamSummary)
  }
  if (errCode === 'output_unparseable') {
    return makeStructuredProbeError('output_unparseable', httpStatus, null, null)
  }

  // Exact HTTP status & upstream-signal classification (never collapses 400 / 402 / 422 blindly).
  if (httpStatus === 401) {
    return makeStructuredProbeError('unauthorized', 401, upstreamCode, upstreamSummary)
  }
  if (httpStatus === 402) {
    return makeStructuredProbeError('insufficient_balance', 402, upstreamCode, upstreamSummary)
  }
  if (httpStatus === 404) {
    return makeStructuredProbeError('model_unavailable', 404, upstreamCode, upstreamSummary)
  }

  if (httpStatus === 400 || httpStatus === 403 || httpStatus === 422 || httpStatus === 429) {
    // Phase A (R5 P2-01): Explicit allowlisted protocol error codes ALWAYS take precedence over
    // fuzzy natural-language message regexes (so e.g. 403 `code=invalid_parameters` with
    // `message="Invalid model parameters"` is never misclassified as `model_unavailable`).
    if (hasExplicitCodeIn(upstream, EXPLICIT_BALANCE_CODES)) {
      return makeStructuredProbeError('insufficient_balance', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_AUTH_CODES)) {
      return makeStructuredProbeError('unauthorized', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_RATE_LIMIT_CODES)) {
      return makeStructuredProbeError('rate_limited', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_MODEL_UNAVAILABLE_CODES)) {
      return makeStructuredProbeError('model_unavailable', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_PARAMETER_CODES)) {
      return makeStructuredProbeError('invalid_parameters', httpStatus, upstreamCode, upstreamSummary)
    }

    // Phase B: Natural-language text signals & HTTP status fallbacks when no explicit protocol code matched.
    if (signalText && hasBalanceDiagnosticSignal(signalText)) {
      return makeStructuredProbeError('insufficient_balance', httpStatus, upstreamCode, upstreamSummary)
    }
    // Gateways sometimes attach max_tokens to every failure. Explicit credential
    // rejections (including a bare "Invalid token") precede numeric diagnostics.
    // Keep the envelope separate: invalid_request_error alone cannot turn
    // a neutral header mention in the message into a rejection.
    const credentialFailure = [upstream?.code, upstream?.type, upstreamSummary, upstream?.extraSignals]
      .some((text) => text && hasCredentialRejection(text))
    if (httpStatus !== 429 && (credentialFailure || TOKEN_REJECTION_RE.test(upstreamSummary ?? ''))) {
      return makeStructuredProbeError('unauthorized', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus !== 429 && !RATE_LIMIT_SIGNAL_RE.test(signalText) && isTokenQuantityError(upstream, signalText)) {
      return makeStructuredProbeError('invalid_parameters', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus !== 429 && signalText && AUTH_SIGNAL_RE.test(signalText)) {
      return makeStructuredProbeError('unauthorized', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus === 429 || (signalText && RATE_LIMIT_SIGNAL_RE.test(signalText))) {
      return makeStructuredProbeError('rate_limited', httpStatus, upstreamCode, upstreamSummary)
    }
    // R8 P1-02 & R14 P2-01: a structured non-model `upstream.param` (e.g. `max_tokens`, `body.max_tokens`,
    // `temperature`, `response_format`) identifies a parameter incompatibility and MUST beat fuzzy
    // model-unavailability phrasing; normalize FastAPI / JSONPath envelope prefixes (`body.model`,
    // `query.model`, `payload.model`, `$.model`) so `loc: ["body", "model"]` is recognized as the model param.
    const isModelParam = Boolean(
      upstream?.param
      && /^(?:(?:body|query|path|payload|request|input|params)\.)?model$/.test(
        upstream.param.trim().toLowerCase().replace(/^\$\./, ''),
      ),
    )
    const hasNonModelParam = Boolean(upstream?.param && !isModelParam)
    if (hasNonModelParam) {
      return makeStructuredProbeError('invalid_parameters', httpStatus, upstreamCode, upstreamSummary)
    }
    if (signalText && MODEL_UNAVAILABLE_SIGNAL_RE.test(signalText)) {
      return makeStructuredProbeError('model_unavailable', httpStatus, upstreamCode, upstreamSummary)
    }
    if (
      httpStatus === 422
      || Boolean(upstream?.param)
      || (signalText && PARAMETER_SIGNAL_RE.test(signalText))
    ) {
      return makeStructuredProbeError('invalid_parameters', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus === 403) {
      return makeStructuredProbeError('model_unavailable', 403, upstreamCode, upstreamSummary)
    }
    return makeStructuredProbeError('bad_request', httpStatus, upstreamCode, upstreamSummary)
  }

  if (httpStatus !== null && httpStatus >= 500) {
    return makeStructuredProbeError('unavailable', httpStatus, upstreamCode, upstreamSummary)
  }
  if (httpStatus !== null && httpStatus >= 400) {
    if (hasExplicitCodeIn(upstream, EXPLICIT_BALANCE_CODES) || (signalText && hasBalanceDiagnosticSignal(signalText))) {
      return makeStructuredProbeError('insufficient_balance', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_AUTH_CODES) || (signalText && AUTH_SIGNAL_RE.test(signalText))) {
      return makeStructuredProbeError('unauthorized', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_MODEL_UNAVAILABLE_CODES)) {
      return makeStructuredProbeError('model_unavailable', httpStatus, upstreamCode, upstreamSummary)
    }
    if (hasExplicitCodeIn(upstream, EXPLICIT_PARAMETER_CODES)) {
      return makeStructuredProbeError('invalid_parameters', httpStatus, upstreamCode, upstreamSummary)
    }
    return makeStructuredProbeError('bad_request', httpStatus, upstreamCode, upstreamSummary)
  }

  if (errCode === 'rate_limited') {
    return makeStructuredProbeError('rate_limited', httpStatus, upstreamCode, upstreamSummary)
  }
  if (errCode === 'bad_request') {
    return makeStructuredProbeError('bad_request', httpStatus, upstreamCode, upstreamSummary)
  }
  return makeStructuredProbeError('unavailable', httpStatus, upstreamCode, upstreamSummary)
}
