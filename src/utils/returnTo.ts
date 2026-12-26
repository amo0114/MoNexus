import { matchRoutes } from 'react-router-dom'
import { EDITOR_FOCUS_VALUES, parsePositiveId } from '../components/merchant/workbench/navigation'

const MAX_RETURN_TO_LENGTH = 256
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const SAFE_SHORT_KEY = /^[A-Za-z0-9_-]{1,32}$/
const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const PRODUCT_PATH = /^\/product\/([1-9]\d{0,9})$/i

const APPROVAL_RETURN_PARAMS = ['token', 'PayerID', 'paymentId', 'redirect_status', 'success'] as const

type ParamValidator = (value: string) => boolean

interface ProtectedRouteRule {
  path: string
  canonicalPath: (params: Record<string, string | undefined>) => string | null
  allowedParams?: ReadonlyMap<string, ParamValidator>
}

const isPositiveInt32 = (value: string): boolean => parsePositiveId(value) !== null
const isEditorFocus = (value: string): boolean => (EDITOR_FOCUS_VALUES as readonly string[]).includes(value)

const PROTECTED_ROUTE_RULES: readonly ProtectedRouteRule[] = [
  {
    path: '/profile',
    canonicalPath: () => '/profile',
    allowedParams: new Map<string, ParamValidator>([
      ['tab', (v) => v === 'orders' || v === 'assets' || v === 'settings'],
    ]),
  },
  {
    path: '/recharge',
    canonicalPath: () => '/recharge',
    allowedParams: new Map<string, ParamValidator>([
      ['order', (v) => GUID_RE.test(v)],
      ['history', (v) => v === '1'],
      ['switchFrom', (v) => GUID_RE.test(v)],
      ['returnTo', (v) => parseSafeProductReturnTo(v) !== null],
    ]),
  },
  {
    path: '/orders',
    canonicalPath: () => '/orders',
    allowedParams: new Map<string, ParamValidator>([
      ['tab', (v) => v === 'all' || v === 'active' || v === 'delivered' || v === 'done' || v === 'pendingReview'],
      ['focus', isPositiveInt32],
      ['focusReview', isPositiveInt32],
    ]),
  },
  { path: '/notifications', canonicalPath: () => '/notifications' },
  {
    path: '/support',
    canonicalPath: () => '/support',
    allowedParams: new Map<string, ParamValidator>([
      ['tab', (v) => v === 'tickets' || v === 'pre-sales'],
      ['channel', (v) => v === 'pre_sales' || v === 'after_sales' || v === 'platform'],
      ['status', (v) => v === 'active' || v === 'closed'],
      ['unreadOnly', (v) => v === 'true'],
    ]),
  },
  {
    path: '/pre-sales/new',
    canonicalPath: () => '/pre-sales/new',
    allowedParams: new Map<string, ParamValidator>([
      ['merchantId', isPositiveInt32],
      ['productId', isPositiveInt32],
    ]),
  },
  {
    path: '/pre-sales/:conversationNo',
    canonicalPath: ({ conversationNo }) =>
      conversationNo && SAFE_ID.test(conversationNo) ? `/pre-sales/${conversationNo}` : null,
    allowedParams: new Map<string, ParamValidator>([
      ['productId', isPositiveInt32],
    ]),
  },
  {
    path: '/shops/:merchantId',
    canonicalPath: ({ merchantId }) =>
      merchantId && isPositiveInt32(merchantId) ? `/shops/${merchantId}` : null,
  },
  {
    path: '/support/new',
    canonicalPath: () => '/support/new',
    allowedParams: new Map<string, ParamValidator>([
      ['category', (v) => SAFE_SHORT_KEY.test(v)],
      ['to', (v) => v === 'merchant'],
      ['as', (v) => v === 'merchant' || v === 'user'],
      ['orderId', isPositiveInt32],
    ]),
  },
  {
    path: '/support/:ticketNo',
    canonicalPath: ({ ticketNo }) => (ticketNo && SAFE_ID.test(ticketNo) ? `/support/${ticketNo}` : null),
  },
  {
    path: '/merchant-support',
    canonicalPath: () => '/merchant-support',
    allowedParams: new Map<string, ParamValidator>([['ticket', (v) => SAFE_ID.test(v)]]),
  },
  { path: '/merchant-support/join', canonicalPath: () => '/merchant-support/join' },
  { path: '/leaderboard', canonicalPath: () => '/leaderboard' },
  { path: '/admin', canonicalPath: () => '/admin' },
  { path: '/admin/products/new', canonicalPath: () => '/admin/products/new' },
  {
    path: '/admin/products/:id/edit',
    canonicalPath: ({ id }) => (id && isPositiveInt32(id) ? `/admin/products/${id}/edit` : null),
    allowedParams: new Map<string, ParamValidator>([
      ['focus', isEditorFocus],
      ['offerId', isPositiveInt32],
    ]),
  },
  {
    path: '/merchant/apply',
    canonicalPath: () => '/merchant/apply',
    allowedParams: new Map<string, ParamValidator>([['view', (v) => v === 'status']]),
  },
  { path: '/merchant/products/new', canonicalPath: () => '/merchant/products/new' },
  {
    path: '/merchant/products/:id/edit',
    canonicalPath: ({ id }) => (id && isPositiveInt32(id) ? `/merchant/products/${id}/edit` : null),
    allowedParams: new Map<string, ParamValidator>([
      ['focus', isEditorFocus],
      ['offerId', isPositiveInt32],
    ]),
  },
  { path: '/merchant/dashboard', canonicalPath: () => '/merchant/dashboard' },
  {
    path: '/merchant/workbench',
    canonicalPath: () => '/merchant/workbench',
    allowedParams: new Map<string, ParamValidator>([['view', (v) => v === 'urgent' || v === 'all']]),
  },
  {
    path: '/merchant/reviews',
    canonicalPath: () => '/merchant/reviews',
    allowedParams: new Map<string, ParamValidator>([['focus', isPositiveInt32]]),
  },
  {
    path: '/merchant/promotions',
    canonicalPath: () => '/merchant/promotions',
    allowedParams: new Map<string, ParamValidator>([['view', (v) => v === 'records']]),
  },
  {
    path: '/merchant',
    canonicalPath: () => '/merchant',
    allowedParams: new Map<string, ParamValidator>([
      ['availabilityProductId', isPositiveInt32],
      ['offerId', isPositiveInt32],
      ['inventoryLog', isPositiveInt32],
    ]),
  },
  { path: '/profile/browsing-history', canonicalPath: () => '/profile/browsing-history' },
  { path: '/merchant/orders', canonicalPath: () => '/merchant/orders' },
  {
    path: '/merchant/orders/:orderId',
    canonicalPath: ({ orderId }) => (orderId && isPositiveInt32(orderId) ? `/merchant/orders/${orderId}` : null),
  },
  { path: '/merchant/customer-service', canonicalPath: () => '/merchant/customer-service' },
  { path: '/merchant/category-applications', canonicalPath: () => '/merchant/category-applications' },
]

const PROTECTED_MATCH_ROUTES = PROTECTED_ROUTE_RULES.map((rule) => ({ path: rule.path, rule }))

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
    if (rawPath !== url.pathname && rawPath.replace(/\/+$/, '') !== url.pathname.replace(/\/+$/, '')) {
      return null
    }
    return url
  } catch {
    return null
  }
}

export function parseSafeProductReturnTo(value: string | null | undefined): string | null {
  if (!value || !/^\/product\//i.test(value)) return null
  const url = parseSafeInternalUrl(value)
  if (!url) return null
  const match = PRODUCT_PATH.exec(url.pathname)
  if (!match || !isPositiveInt32(match[1])) return null

  const normalized = new URLSearchParams()
  for (const key of new Set(url.searchParams.keys())) {
    if (key !== 'offerId' && key !== 'xboardAccountLinkId') return null
    const values = url.searchParams.getAll(key)
    if (values.length > 1) return null
    const val = values[0]
    if (key === 'offerId' && !isPositiveInt32(val)) return null
    if (key === 'xboardAccountLinkId' && !GUID_RE.test(val)) return null
    normalized.set(key, val)
  }
  return `/product/${match[1]}${normalized.size ? `?${normalized}` : ''}`
}

function matchProtectedRoute(pathname: string): {
  rule: ProtectedRouteRule
  canonicalPathname: string
} | null {
  const matches = matchRoutes(PROTECTED_MATCH_ROUTES, { pathname })
  const leaf = matches?.[matches.length - 1]
  if (!leaf) return null
  const rule = (leaf.route as { rule: ProtectedRouteRule }).rule
  const canonicalPathname = rule.canonicalPath(leaf.params as Record<string, string | undefined>)
  if (!canonicalPathname) return null
  return { rule, canonicalPathname }
}

export function parseSafeProtectedReturnTo(value: unknown): string | null {
  const url = parseSafeInternalUrl(value)
  if (!url) return null
  const matched = matchProtectedRoute(url.pathname)
  if (!matched) return null

  const allowedParams = matched.rule.allowedParams
  const normalized = new URLSearchParams()
  for (const key of new Set(url.searchParams.keys())) {
    const validator = allowedParams?.get(key)
    if (!validator) return null
    const values = url.searchParams.getAll(key)
    if (values.length > 1) return null
    const val = values[0]
    if (!validator(val)) return null
    normalized.set(key, val)
  }

  const result = `${matched.canonicalPathname}${normalized.size ? `?${normalized}` : ''}`
  return result.length <= MAX_RETURN_TO_LENGTH ? result : null
}

/**
 * Builds a sanitized in-app return destination from a protected route location,
 * stripping unrecognized or sensitive query parameters (e.g. invite tokens or raw PayPal params).
 */
export function buildProtectedReturnTo(location: { pathname: string; search?: string }): string | null {
  const pathnameUrl = parseSafeInternalUrl(location.pathname)
  if (!pathnameUrl) return null
  const matched = matchProtectedRoute(pathnameUrl.pathname)
  if (!matched) return null

  const allowedParams = matched.rule.allowedParams
  const normalized = new URLSearchParams()
  if (location.search && allowedParams) {
    const incoming = new URLSearchParams(location.search)
    for (const [key, validator] of allowedParams.entries()) {
      const values = incoming.getAll(key)
      if (values.length === 1 && validator(values[0])) {
        normalized.set(key, values[0])
      }
    }
  }
  const candidate = `${matched.canonicalPathname}${normalized.size ? `?${normalized}` : ''}`
  return parseSafeProtectedReturnTo(candidate)
}

/**
 * Extracts a safe order-bound boolean resume signal when an unauthenticated user
 * returns from an external payment provider (e.g. PayPal PayerID/token) to /recharge.
 */
export function extractRechargeResumeOrderId(location: { pathname: string; search?: string }): string | null {
  const pathnameUrl = parseSafeInternalUrl(location.pathname)
  if (!pathnameUrl) return null
  const matched = matchProtectedRoute(pathnameUrl.pathname)
  if (!matched || matched.canonicalPathname !== '/recharge') return null
  if (!location.search) return null
  const params = new URLSearchParams(location.search)
  const orderId = params.get('order')
  if (!orderId || !GUID_RE.test(orderId)) return null
  const hasApproval = APPROVAL_RETURN_PARAMS.some((key) => params.has(key))
  return hasApproval ? orderId : null
}
