const MAX_RETURN_TO_LENGTH = 256
const POSITIVE_INT = /^[1-9]\d*$/
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const SAFE_SHORT_KEY = /^[A-Za-z0-9_-]{1,32}$/
const PRODUCT_PATH = /^\/product\/([1-9]\d*)$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

type ParamValidator = (value: string) => boolean

interface ProtectedRouteRule {
  pattern: RegExp
  params?: Record<string, ParamValidator>
}

const PROTECTED_ROUTE_RULES: readonly ProtectedRouteRule[] = [
  { pattern: /^\/profile$/, params: { tab: (v) => v === 'orders' || v === 'assets' || v === 'settings' } },
  {
    pattern: /^\/recharge$/,
    params: {
      order: (v) => SAFE_ID.test(v),
      history: (v) => v === '1',
      switchFrom: (v) => SAFE_ID.test(v),
      returnTo: (v) => parseSafeProductReturnTo(v) !== null,
    },
  },
  {
    pattern: /^\/orders$/,
    params: {
      tab: (v) => v === 'all' || v === 'active' || v === 'delivered' || v === 'done',
      focus: (v) => POSITIVE_INT.test(v),
      focusReview: (v) => POSITIVE_INT.test(v),
    },
  },
  { pattern: /^\/notifications$/ },
  { pattern: /^\/support$/ },
  { pattern: /^\/support\/new$/, params: { category: (v) => SAFE_SHORT_KEY.test(v) } },
  { pattern: /^\/support\/[A-Za-z0-9_-]{1,64}$/ },
  { pattern: /^\/merchant-support$/ },
  { pattern: /^\/merchant-support\/join$/ },
  { pattern: /^\/leaderboard$/ },
  { pattern: /^\/admin$/ },
  { pattern: /^\/admin\/products\/new$/ },
  { pattern: /^\/admin\/products\/[1-9]\d*\/edit$/ },
  { pattern: /^\/merchant\/apply$/ },
  { pattern: /^\/merchant\/products\/new$/ },
  { pattern: /^\/merchant\/products\/[1-9]\d*\/edit$/ },
  { pattern: /^\/merchant\/dashboard$/ },
  { pattern: /^\/merchant\/workbench$/ },
  { pattern: /^\/merchant\/reviews$/, params: { focus: (v) => POSITIVE_INT.test(v) } },
  { pattern: /^\/merchant\/promotions$/ },
  {
    pattern: /^\/merchant$/,
    params: {
      availabilityProductId: (v) => POSITIVE_INT.test(v),
      offerId: (v) => POSITIVE_INT.test(v),
    },
  },
  { pattern: /^\/merchant\/orders$/ },
  { pattern: /^\/merchant\/orders\/[1-9]\d*$/ },
  { pattern: /^\/merchant\/category-applications$/ },
]

function parseSafeInternalUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value || value.length > MAX_RETURN_TO_LENGTH) return null
  if (!value.startsWith('/') || value.includes('\\') || value.includes('//') || CONTROL_CHARS.test(value)) {
    return null
  }
  try {
    const decoded = decodeURIComponent(value)
    if (decoded !== value && (decoded.includes('\\') || decoded.includes('//') || CONTROL_CHARS.test(decoded))) {
      return null
    }
    const url = new URL(value, 'https://monexus.invalid')
    if (url.origin !== 'https://monexus.invalid') return null
    if (url.username || url.password || url.hash) return null
    // Reject dot-segment traversal like /product/12/../admin
    const rawPath = value.split('?')[0]
    if (rawPath !== url.pathname && `${rawPath.replace(/\/+$/, '')}` !== url.pathname.replace(/\/+$/, '')) {
      return null
    }
    return url
  } catch {
    return null
  }
}

export function parseSafeProductReturnTo(value: string | null | undefined): string | null {
  if (!value?.startsWith('/product/')) return null
  const url = parseSafeInternalUrl(value)
  if (!url) return null
  if (!PRODUCT_PATH.test(url.pathname)) return null

  const normalized = new URLSearchParams()
  for (const key of new Set(url.searchParams.keys())) {
    if (key !== 'offerId' && key !== 'xboardAccountLinkId') return null
    const values = url.searchParams.getAll(key)
    if (values.length > 1) return null
    const val = values[0]
    if (key === 'offerId' && !POSITIVE_INT.test(val)) return null
    if (key === 'xboardAccountLinkId' && !SAFE_ID.test(val)) return null
    normalized.set(key, val)
  }
  return `${url.pathname}${normalized.size ? `?${normalized}` : ''}`
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

export function parseSafeProtectedReturnTo(value: unknown): string | null {
  const url = parseSafeInternalUrl(value)
  if (!url) return null
  const pathname = normalizePathname(url.pathname)
  const rule = PROTECTED_ROUTE_RULES.find((r) => r.pattern.test(pathname))
  if (!rule) return null

  const allowedParams = rule.params ?? {}
  const normalized = new URLSearchParams()
  for (const key of new Set(url.searchParams.keys())) {
    const validator = allowedParams[key]
    if (!validator) return null
    const values = url.searchParams.getAll(key)
    if (values.length > 1) return null
    const val = values[0]
    if (!validator(val)) return null
    normalized.set(key, val)
  }

  const result = `${pathname}${normalized.size ? `?${normalized}` : ''}`
  return result.length <= MAX_RETURN_TO_LENGTH ? result : null
}

/**
 * Builds a sanitized in-app return destination from a protected route location,
 * stripping unrecognized or sensitive query parameters (e.g. invite tokens).
 */
export function buildProtectedReturnTo(location: { pathname: string; search?: string }): string | null {
  const rawPathname = normalizePathname(location.pathname)
  const pathnameUrl = parseSafeInternalUrl(rawPathname)
  if (!pathnameUrl) return null
  const pathname = normalizePathname(pathnameUrl.pathname)
  const rule = PROTECTED_ROUTE_RULES.find((r) => r.pattern.test(pathname))
  if (!rule) return null

  const allowedParams = rule.params ?? {}
  const normalized = new URLSearchParams()
  if (location.search) {
    const incoming = new URLSearchParams(location.search)
    for (const [key, validator] of Object.entries(allowedParams)) {
      const values = incoming.getAll(key)
      if (values.length === 1 && validator(values[0])) {
        normalized.set(key, values[0])
      }
    }
  }
  const candidate = `${pathname}${normalized.size ? `?${normalized}` : ''}`
  return parseSafeProtectedReturnTo(candidate)
}
