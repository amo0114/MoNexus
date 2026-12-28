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
  'value_error',
  'type_error',
  'string_type',
  'json_invalid',
  'validation_error',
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

const BALANCE_SIGNAL_RE =
  /(?:insufficient[_\s-]?(?:quota|balance|credit|credits|funds|user[_\s-]?quota)|quota[_\s-]?(?:exceeded|not[_\s-]?enough)|billing[_\s-]?(?:hard[_\s-]?limit|not[_\s-]?active)|payment[_\s-]?required|credit[_\s-]?balance[_\s-]?(?:is[_\s-]?)?too[_\s-]?low|balance[_\s-]?(?:is[_\s-]?)?(?:insufficient|too[_\s-]?low|exhausted|zero)|out[_\s-]?of[_\s-]?credit|exceeded\s+your\s+current\s+quota|not\s+enough\s+(?:credit|credits|balance)|account\s+balance\s+(?:is\s+)?(?:insufficient|low|empty|zero)|余额不足|额度不足|额度已用尽|欠费|请充值)/i

const AUTH_SIGNAL_RE =
  /(?:invalid[_\s-]?(?:api[_\s-]?key|auth|authentication|token|credentials?)|incorrect[_\s-]?api[_\s-]?key|authentication[_\s-]?(?:error|failed)|unauthorized|expired[_\s-]?(?:api[_\s-]?key|token)|api[_\s-]?key[_\s-]?(?:is[_\s-]?)?(?:invalid|missing|expired|revoked|disabled)|invalid\s+x-api-key|missing\s+bearer|无效的?\s*(?:api\s*key|密钥|令牌)|密钥无效|鉴权失败|身份验证失败|未授权)/i

const MODEL_UNAVAILABLE_SIGNAL_RE =
  /(?:model[_\s-]?not[_\s-]?(?:found|available)|invalid[_\s-]?model\b(?!\s+(?:param|parameter|argument|option|config|setting))|not[_\s-]?found[_\s-]?error|no[_\s-]?such[_\s-]?model|model\b[^.]{0,60}\bdoes\s+not\s+exist|model[_\s-]?(?:is[_\s-]?)?(?:not\s+available|unavailable|disabled|not\s+supported\s+for\s+this\s+key)|channel\s+not\s+found|无可用渠道|模型不存在|未找到模型)/i

const PARAMETER_SIGNAL_RE =
  /(?:unprocessable|invalid[_\s-]?(?:param|parameter|argument|request|schema|json[_\s-]?schema|response[_\s-]?format)|unsupported[_\s-]?(?:param|parameter|value|field)|unknown[_\s-]?(?:param|parameter|field)|extra[_\s-]?forbidden|missing[_\s-]?required|validation[_\s-]?error|response_format|json_schema|output_config|reasoning_effort|max_completion_tokens|max_output_tokens|max_tokens|\bthinking\b|structured[_\s-]?output|参数错误|不支持该参数|不支持.*结构化)/i

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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
  const key = typeof apiKey === 'string' ? apiKey.trim().normalize('NFKC') : ''
  if (key.length < 8) return false
  const textLower = scrubbed.normalize('NFKC').toLowerCase()
  const keyLower = key.toLowerCase()

  // 1. Any residual contiguous key slice (6 chars for >=12-char keys, 4–5 for shorter keys)
  const fragmentLen = Math.min(6, Math.max(4, Math.floor(keyLower.length / 2)))
  for (let i = 0; i <= keyLower.length - fragmentLen; i += 1) {
    if (textLower.includes(keyLower.slice(i, i + fragmentLen))) return true
  }

  // 2. Both 4-char prefix AND 4-char suffix surviving anywhere in the summary (even without mask symbols)
  const p4 = keyLower.slice(0, 4)
  const s4 = keyLower.slice(-4)
  const hasP4 = textLower.includes(p4)
  const hasS4 = textLower.includes(s4)
  if (hasP4 && hasS4) return true

  // 3. Single-sided 4-char prefix/suffix surviving alongside mask/symbol or credential-assignment context
  if (hasP4 || hasS4) {
    const suspiciousContextRe =
      /(?:[*#?~._-]{2,}|[^\x00-\x7F\p{L}\p{N}\s]{2,}|\b(?:api[\s_-]?key|x-api-key|key|token|secret|auth|bearer|credential)\b\s*[:=]?)/iu
    if (suspiciousContextRe.test(textLower)) return true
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
    // R4/R5 P0-01: directly scrub masked prefix/suffix echoes BEFORE token scanning using
    // universal mask-run matching (ASCII `*#?~._-`/`xxx` AND any 2+ consecutive non-ASCII
    // symbol/punctuation glyphs like `••••`, `★★★★`, `●●●●`) with optional whitespace on BOTH
    // two-sided AND one-sided patterns. Quantifiers stay strictly bounded.
    const prefix3 = escapeRegExp(key.slice(0, 3))
    const suffix3 = escapeRegExp(key.slice(-3))
    const prefix4 = escapeRegExp(key.slice(0, 4))
    const suffix4 = escapeRegExp(key.slice(-4))
    const maskRun = '(?:\\*{2,}|\\.{2,}|#{2,}|\\?{2,}|~{2,}|-{3,}|_{3,}|[xX]{3,}|[^\\x00-\\x7F\\p{L}\\p{N}\\s]{2,})'
    const keyChar = '(?:[A-Za-z0-9_~+/-]|\\.(?!\\.))'
    out = out.replace(
      new RegExp(`${prefix3}${keyChar}{0,24}\\s{0,2}${maskRun}\\s{0,2}${keyChar}{0,24}${suffix3}`, 'giu'),
      '[REDACTED]',
    )
    out = out.replace(
      new RegExp(`${prefix4}${keyChar}{0,24}\\s{0,2}${maskRun}(?:[A-Za-z0-9_~+/*#-]|[^\\x00-\\x7F\\p{L}\\p{N}\\s]){0,16}`, 'giu'),
      '[REDACTED]',
    )
    out = out.replace(
      new RegExp(`(?:[A-Za-z0-9_~+/*#-]|[^\\x00-\\x7F\\p{L}\\p{N}\\s]){0,16}${maskRun}\\s{0,2}${keyChar}{0,24}${suffix4}`, 'giu'),
      '[REDACTED]',
    )

    const keyLower = key.toLowerCase()
    // Match every 6-char contiguous slice (or 4–5 chars for shorter keys) at all even & odd offsets
    // so valid >=16-char admin keys never leak 6-, 7-, or 8-char middle fragments.
    const fragmentLen = Math.min(6, Math.max(4, Math.floor(keyLower.length / 2)))
    const keyFragments = buildKeyFragmentSet(keyLower, fragmentLen)
    const keyFragments5 = keyLower.length >= 10 && fragmentLen > 5 ? buildKeyFragmentSet(keyLower, 5) : new Set<string>()
    out = out.replace(/[A-Za-z0-9._~+/*•●·∗…:=-]{5,}/g, (token) =>
      sharesKeyFragment(token.toLowerCase(), keyLower, fragmentLen, keyFragments, keyFragments5) ? '[REDACTED]' : token,
    )
  }

  return out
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
  // Scrub full/known key BEFORE any length slicing so a key near the cutoff cannot leak half-sliced.
  let out = scrubKnownApiKey(raw, apiKey)
  // Keep working text bounded before pattern passes.
  if (out.length > 4096) out = out.slice(0, 4096)

  // Replace PEM blocks before collapsing newlines so multi-line blocks are fully removed.
  out = out.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/gi, '[REDACTED]')
  // Strip control characters and normalize whitespace to a single line.
  out = out.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!out) return null

  // Redact URL userinfo credentials (`https://user:pass@host`).
  out = out.replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
  // Redact sensitive URL query parameters (`?api_key=...`, `&token=...`).
  out = out.replace(
    /([?&](?:api[-_]?key|apikey|key|token|access[-_]?token|auth|secret|sig|signature|password)=)[^&\s'"<>]+/gi,
    '$1[REDACTED]',
  )
  // Redact explicit header / key-value credential assignments (`Authorization: ...`, `x-api-key: ...`).
  out = out.replace(
    /\b(authorization|x-api-key|api[\s_-]?key|access[-_]?token|secret[-_]?key|client[-_]?secret|password)\s*([:=])\s*(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;'"`}\]]+)/gi,
    '$1$2 [REDACTED]',
  )
  // Redact Bearer tokens (`Bearer ...`).
  out = out.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/*…=-]{6,}/gi, '$1 [REDACTED]')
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

  out = out.replace(/\s+/g, ' ').trim()
  if (!out) return null
  // R5 P0-01 fail-closed safety net: if ANY residual known-key fragment or suspicious prefix/suffix
  // still survives after all redaction passes, conservatively discard the free-text summary.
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

function extractFastApiDetail(detail: unknown, apiKey?: string | null): LlmUpstreamErrorSummary | null {
  if (typeof detail === 'string') {
    const summary = scrubProbeErrorText(detail, apiKey)
    return summary ? { code: null, type: null, param: null, summary } : null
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
  const summary = combined ? scrubProbeErrorText(combined, apiKey) : null
  if (!type && !param && !summary) return null
  return { code: type, type, param, summary }
}

function extractSummaryFromParsedJson(parsed: unknown, apiKey?: string | null): LlmUpstreamErrorSummary | null {
  const root = asRecord(parsed)
  if (!root) return null

  const topCode = sanitizeUpstreamIdentifier(root.code, apiKey)
  const topType = sanitizeUpstreamIdentifier(root.type, apiKey)
  const topParam = sanitizeUpstreamIdentifier(root.param, apiKey)

  // 1. OpenAI / Anthropic / OpenRouter / NewAPI nested `{ error: { message, type, code, param } }`
  const errObj = asRecord(root.error)
  if (errObj) {
    const code = sanitizeUpstreamIdentifier(errObj.code, apiKey) ?? topCode
    const type = sanitizeUpstreamIdentifier(errObj.type, apiKey) ?? topType
    const param = sanitizeUpstreamIdentifier(errObj.param, apiKey) ?? topParam
    const rawMsg =
      typeof errObj.message === 'string'
        ? errObj.message
        : typeof errObj.msg === 'string'
          ? errObj.msg
          : typeof errObj.detail === 'string'
            ? errObj.detail
            : null
    const summary = rawMsg ? scrubProbeErrorText(rawMsg, apiKey) : null
    if (code || type || param || summary) {
      return { code, type, param, summary }
    }
  }

  // 2 & 3. Merge FastAPI / vLLM / SGLang `{ detail: [...] | "..." }` WITH top-level flat fields
  // (`code`, `type`, `param`, `message`, `msg`, `error`) so extra `detail` never drops top-level codes (R5 P1-01).
  const fastApi = root.detail !== undefined ? extractFastApiDetail(root.detail, apiKey) : null
  const rawMsg =
    typeof root.message === 'string'
      ? root.message
      : typeof root.msg === 'string'
        ? root.msg
        : typeof root.error === 'string'
          ? root.error
          : null
  const topSummary = rawMsg ? scrubProbeErrorText(rawMsg, apiKey) : null

  const code = topCode ?? fastApi?.code ?? null
  const type = topType ?? fastApi?.type ?? null
  const param = topParam ?? fastApi?.param ?? null
  const summary = fastApi?.summary ?? topSummary ?? null
  if (code || type || param || summary) {
    return { code, type, param, summary }
  }
  return null
}

function isLikelyHtml(text: string): boolean {
  const trimmed = text.trimStart()
  return /^<!doctype\s+html\b/i.test(trimmed) || /^<html\b/i.test(trimmed) || /<(?:head|body)\b/i.test(trimmed)
}

/**
 * Parse a bounded upstream HTTP error response body (JSON, HTML, or plain text) into a
 * strictly sanitized `LlmUpstreamErrorSummary`. Returns `undefined` when nothing safe/useful exists.
 */
export function extractUpstreamErrorFromBody(
  rawBody: string,
  apiKey?: string | null,
): LlmUpstreamErrorSummary | undefined {
  if (!rawBody || !rawBody.trim()) return undefined

  try {
    const parsed: unknown = JSON.parse(rawBody)
    const fromJson = extractSummaryFromParsedJson(parsed, apiKey)
    if (fromJson) return fromJson
  } catch {
    // Non-JSON upstream error body; fall through to HTML / plain-text extraction.
  }

  if (isLikelyHtml(rawBody)) {
    const titleMatch = rawBody.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i)
    const title = titleMatch ? scrubProbeErrorText(titleMatch[1], apiKey) : null
    return title ? { code: null, type: null, param: null, summary: title } : undefined
  }

  const summary = scrubProbeErrorText(rawBody, apiKey)
  return summary ? { code: null, type: null, param: null, summary } : undefined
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
  const fromPayload = extractSummaryFromParsedJson(err.error, apiKey)
  const code = sanitizeUpstreamIdentifier(err.code, apiKey) ?? fromPayload?.code ?? null
  const type = sanitizeUpstreamIdentifier(err.type, apiKey) ?? fromPayload?.type ?? null
  const param = sanitizeUpstreamIdentifier(err.param, apiKey) ?? fromPayload?.param ?? null

  let summary = fromPayload?.summary ?? null
  if (!summary && typeof err.error === 'string') {
    summary = extractUpstreamErrorFromBody(err.error, apiKey)?.summary ?? null
  }
  if (!summary && typeof err.message === 'string') {
    // OpenAI SDK formats message as `"400 <upstream text>"`; strip the redundant status prefix.
    const stripped = err.message.replace(/^\d{3}\s+/, '')
    if (stripped && stripped.toLowerCase() !== 'status code (no body)') {
      summary = extractUpstreamErrorFromBody(stripped, apiKey)?.summary ?? null
    }
  }

  if (!code && !type && !param && !summary) return undefined
  return { code, type, param, summary }
}

/**
 * Read at most `MAX_UPSTREAM_ERROR_BYTES` from a fetch `Response` error body,
 * canceling the stream immediately once the limit is reached or when `signal` aborts
 * even if an in-flight `reader.read()` does not settle on its own.
 */
export async function readBoundedErrorBodyText(
  response: Response,
  signal?: AbortSignal,
  maxBytes = MAX_UPSTREAM_ERROR_BYTES,
): Promise<string> {
  if (signal?.aborted) {
    // Non-blocking cancel: an adversarial/stalled underlying cancel() MUST NOT stall an already-aborted probe.
    void response.body?.cancel().catch(() => {})
    return ''
  }
  const reader = response.body?.getReader()
  if (!reader) return ''

  let aborted = false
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
  return !aborted && size > 0 ? Buffer.concat(chunks).toString('utf8') : ''
}

function sanitizeUpstreamSummaryObj(
  raw: LlmUpstreamErrorSummary | undefined,
  apiKey?: string | null,
): LlmUpstreamErrorSummary | null {
  if (!raw) return null
  const code = sanitizeUpstreamIdentifier(raw.code, apiKey)
  const type = sanitizeUpstreamIdentifier(raw.type, apiKey)
  const param = sanitizeUpstreamIdentifier(raw.param, apiKey)
  const summary = raw.summary ? scrubProbeErrorText(raw.summary, apiKey) : null
  if (!code && !type && !param && !summary) return null
  return { code, type, param, summary }
}

function combinedSignalText(u: LlmUpstreamErrorSummary | null): string {
  if (!u) return ''
  return [u.code, u.type, u.summary].filter(Boolean).join(' ')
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
    if (signalText && BALANCE_SIGNAL_RE.test(signalText)) {
      return makeStructuredProbeError('insufficient_balance', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus !== 429 && signalText && AUTH_SIGNAL_RE.test(signalText)) {
      return makeStructuredProbeError('unauthorized', httpStatus, upstreamCode, upstreamSummary)
    }
    if (httpStatus === 429) {
      return makeStructuredProbeError('rate_limited', 429, upstreamCode, upstreamSummary)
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
    if (hasExplicitCodeIn(upstream, EXPLICIT_BALANCE_CODES) || (signalText && BALANCE_SIGNAL_RE.test(signalText))) {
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
