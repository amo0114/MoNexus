import * as Sentry from '@sentry/react'
import type { Breadcrumb, ErrorEvent, EventHint, BrowserOptions } from '@sentry/react'

const REDACTED = '[REDACTED]'

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'appealtoken',
  'code',
  'secret',
  'password',
  'payerid',
  'paymentid',
  'access_token',
  'refresh_token',
  'session_id',
  'authorization',
  'invite',
  'invitecode',
  'invite_code',
  'email',
])

const SENSITIVE_OBJECT_KEYS = new Set([
  ...SENSITIVE_QUERY_KEYS,
  'cookie',
  'set-cookie',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'humanverification',
  'payload',
  'turnstiletoken',
  'challengeid',
  'recoverycodes',
  'recoverycode',
  'manualkey',
  'provisioninguri',
])

const SENSITIVE_PATH_PATTERNS: readonly RegExp[] = [
  /^(\/+reset-password\/+)([^/]+)(\/*)$/i,
  /^(\/+i\/+)([^/]+)(\/*)$/i,
]

const SENSITIVE_BODY_URL_PATTERN = /(?:^|\/)(?:api\/)?(?:auth|portable-restore|ban-appeal)(?:\/|\?|$)/i

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_QUERY_KEYS.has(key.toLowerCase())
}

function isSensitiveObjectKey(key: string): boolean {
  return SENSITIVE_OBJECT_KEYS.has(key.toLowerCase())
}

function resolveEffectiveRequestUrl(record: Record<string, unknown>): string | null {
  const rawUrl = typeof record.url === 'string' ? record.url.trim() : ''
  const rawBase = typeof record.baseURL === 'string'
    ? record.baseURL.trim()
    : typeof record.baseUrl === 'string'
      ? record.baseUrl.trim()
      : ''
  if (!rawUrl && !rawBase) return null
  if (rawUrl && /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)) return rawUrl
  if (rawBase) {
    const trimmedBase = rawBase.replace(/\/+$/, '')
    const normalizedPath = rawUrl ? (rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`) : ''
    return `${trimmedBase}${normalizedPath}`
  }
  return rawUrl
}

function isSensitiveBodyUrl(url: unknown): boolean {
  if (typeof url !== 'string' || !url) return false
  return SENSITIVE_BODY_URL_PATTERN.test(url)
}

function decodePathnameSafely(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

function sanitizeFragment(rawHash: string): string {
  if (!rawHash || rawHash === '#') return rawHash
  const body = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash
  if (body.includes('=')) {
    const params = new URLSearchParams(body)
    let changed = false
    for (const key of [...params.keys()]) {
      if (isSensitiveKey(key)) {
        params.set(key, REDACTED)
        changed = true
      }
    }
    if (changed) return `#${params.toString()}`
  }
  if (/[=](?:[0-9a-f]{16,}|[A-Za-z0-9._-]{16,})/i.test(rawHash)) {
    return `#${REDACTED}`
  }
  return rawHash
}

/**
 * Redacts credential-bearing path segments, query parameters, and URL fragments
 * from full URLs or relative app paths so tokens and invite codes never leave
 * the browser in telemetry payloads.
 */
export function sanitizeSensitiveUrl(raw: string): string {
  if (!raw || typeof raw !== 'string') return raw
  const looksAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
  const looksRelative = raw.startsWith('/')
  const looksQueryOnly = raw.startsWith('?')
  if (!looksAbsolute && !looksRelative && !looksQueryOnly) {
    if (raw.includes('=')) {
      const params = new URLSearchParams(raw)
      let changed = false
      for (const key of [...params.keys()]) {
        if (isSensitiveKey(key)) {
          params.set(key, REDACTED)
          changed = true
        }
      }
      if (changed) return params.toString()
    }
    return raw
  }

  try {
    const base = 'https://monexus.invalid'
    const input = looksQueryOnly ? `/${raw}` : raw
    const url = new URL(input, base)
    const decodedPathname = decodePathnameSafely(url.pathname)
    let pathname = url.pathname
    for (const pattern of SENSITIVE_PATH_PATTERNS) {
      if (pattern.test(decodedPathname)) {
        pathname = decodedPathname.replace(pattern, `$1${REDACTED}$3`)
      }
    }
    const params = new URLSearchParams(url.search)
    for (const key of [...params.keys()]) {
      if (isSensitiveKey(key)) {
        params.set(key, REDACTED)
      }
    }
    const search = params.size > 0 ? `?${params.toString()}` : ''
    const hash = sanitizeFragment(url.hash)
    if (looksQueryOnly) return search
    if (looksAbsolute) return `${url.origin}${pathname}${search}${hash}`
    return `${pathname}${search}${hash}`
  } catch {
    return raw.replace(
      /([?&#](?:token|appealToken|code|secret|password|invite|inviteCode|email|PayerID|paymentId|access_token|refresh_token)=)[^&#]*/gi,
      `$1${REDACTED}`,
    )
  }
}

function scrubUnknown(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    if (
      value.startsWith('/')
      || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
      || /(?:^|[?&#])(?:token|invite|code|password|email)=/i.test(value)
    ) {
      return sanitizeSensitiveUrl(value)
    }
    return value
  }
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, seen))
  }

  const record = value as Record<string, unknown>
  const effectiveUrl = resolveEffectiveRequestUrl(record)
  const redactRequestBody = isSensitiveBodyUrl(effectiveUrl)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) {
    const lower = k.toLowerCase()
    if (redactRequestBody && (lower === 'data' || lower === 'body')) {
      out[k] = REDACTED
    } else if (isSensitiveObjectKey(k)) {
      out[k] = REDACTED
    } else if (
      (lower === 'referer' || lower === 'referrer' || lower === 'url' || k === 'from' || k === 'to')
      && typeof v === 'string'
    ) {
      out[k] = sanitizeSensitiveUrl(v)
    } else {
      out[k] = scrubUnknown(v, seen)
    }
  }
  return out
}

export function scrubSentryBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const next: Breadcrumb = { ...breadcrumb }
  if (typeof next.message === 'string') {
    next.message = sanitizeSensitiveUrl(next.message)
  }
  if (next.data && typeof next.data === 'object') {
    next.data = scrubUnknown(next.data) as Record<string, unknown>
  }
  return next
}

export function scrubSentryEvent(event: ErrorEvent, _hint?: EventHint): ErrorEvent {
  const next: ErrorEvent = { ...event }
  if (next.request) {
    const req = { ...next.request }
    const redactBody = isSensitiveBodyUrl(req.url)
    if (typeof req.url === 'string') req.url = sanitizeSensitiveUrl(req.url)
    if (redactBody && req.data !== undefined) {
      req.data = REDACTED
    } else if (req.data !== undefined) {
      req.data = scrubUnknown(req.data)
    }
    if (typeof req.query_string === 'string') {
      req.query_string = sanitizeSensitiveUrl(req.query_string)
    } else if (req.query_string && typeof req.query_string === 'object') {
      req.query_string = scrubUnknown(req.query_string) as typeof req.query_string
    }
    if (req.headers && typeof req.headers === 'object') {
      req.headers = scrubUnknown(req.headers) as Record<string, string>
    }
    next.request = req
  }
  if (Array.isArray(next.breadcrumbs)) {
    next.breadcrumbs = next.breadcrumbs.map((b) => scrubSentryBreadcrumb(b))
  }
  if (next.extra && typeof next.extra === 'object') {
    next.extra = scrubUnknown(next.extra) as Record<string, unknown>
  }
  if (next.contexts && typeof next.contexts === 'object') {
    next.contexts = scrubUnknown(next.contexts) as typeof next.contexts
  }
  return next
}

export function createSentryInitOptions(dsn: string): BrowserOptions {
  return {
    dsn,
    integrations: [],
    beforeBreadcrumb: scrubSentryBreadcrumb,
    beforeSend: scrubSentryEvent,
  }
}

export function captureException(err: unknown, context?: Record<string, unknown>) {
  if (!import.meta.env.VITE_SENTRY_DSN) return
  Sentry.captureException(err, { extra: context ? (scrubUnknown(context) as Record<string, unknown>) : undefined })
}
