import { matchRoutes, type NavigateFunction } from 'react-router-dom'
import {
  deriveRechargeSupportOriginTransition,
  peekPendingOrder,
  takePendingOrder,
} from '../domain/recharge/returnState'
import { useAppStore } from '../stores/appStore'
import {
  buildProtectedReturnTo,
  parseSafeProductReturnTo,
  parseSafeProtectedReturnTo,
} from './returnTo'

export interface SupportReturnLocationState {
  entrySessionKey?: string | null
  returnTo?: string
  returnLabel?: string
  returnViaHistoryBack?: boolean
  originHistoryIdx?: number | null
}

export interface SupportReturnTarget {
  returnTo: string
  returnLabel: string
  isSupportList: boolean
  canPopBack: boolean
  originHistoryIdx: number | null
}

export interface DefaultSupportReturn {
  returnTo: string
  returnLabel: string
  isSupportList: boolean
}

export const DEFAULT_PRESALES_RETURN: DefaultSupportReturn = {
  returnTo: '/support?tab=pre-sales',
  returnLabel: '返回客服消息',
  isSupportList: true,
}

export const DEFAULT_TICKET_RETURN: DefaultSupportReturn = {
  returnTo: '/support',
  returnLabel: '我的工单',
  isSupportList: true,
}

export type HistoryIdxReader = () => number | null

function defaultReadBrowserHistoryIdx(): number | null {
  if (typeof window === 'undefined') return null
  const idx = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof idx === 'number' && Number.isSafeInteger(idx) && idx >= 0 ? idx : null
}

let historyIdxReader: HistoryIdxReader = defaultReadBrowserHistoryIdx

export function readBrowserHistoryIdx(): number | null {
  return historyIdxReader()
}

/** Test-only hook for deterministic history index assertions without guessing router internals. */
export function setHistoryIdxReaderForTests(reader: HistoryIdxReader | null): void {
  historyIdxReader = reader ?? defaultReadBrowserHistoryIdx
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function splitPathAndQuery(raw: string): { pathname: string; search: string } {
  const qIdx = raw.indexOf('?')
  if (qIdx === -1) return { pathname: raw, search: '' }
  return { pathname: raw.slice(0, qIdx), search: raw.slice(qIdx) }
}

const SAFE_SUPPORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const BARE_SUPPORT_ROUTES = [{ path: '/support' }]
const BUYER_SUPPORT_ENTRY_ROUTES = [
  { path: '/pre-sales/new', paramKey: null },
  { path: '/pre-sales/:conversationNo', paramKey: 'conversationNo' },
  { path: '/support/new', paramKey: null },
  { path: '/support/:ticketNo', paramKey: 'ticketNo' },
] as const

/**
 * Exact check for whether a navigation deeplink enters a buyer support conversation or composer route.
 * Uses React Router `matchRoutes` so case, trailing-slash, and percent-encoded route variants match
 * the exact same semantics as `<Route>`.
 */
export function isBuyerSupportEntryRoute(deeplink: string | null | undefined): boolean {
  if (typeof deeplink !== 'string' || !deeplink.startsWith('/')) return false
  const { pathname } = splitPathAndQuery(deeplink)
  const matches = matchRoutes(
    BUYER_SUPPORT_ENTRY_ROUTES.map((r) => ({ path: r.path, paramKey: r.paramKey })),
    { pathname },
  )
  const leaf = matches?.[matches.length - 1]
  if (!leaf) return false
  const paramKey = (leaf.route as { paramKey: string | null }).paramKey
  if (!paramKey) return true
  const rawParam = (leaf.params as Record<string, string | undefined>)[paramKey]
  return typeof rawParam === 'string' && SAFE_SUPPORT_ID_RE.test(rawParam)
}

export function isBareSupportInboxPath(pathname: string): boolean {
  return Boolean(matchRoutes(BARE_SUPPORT_ROUTES, { pathname }))
}

const SHOP_PATH_RE = /^\/shops\/[1-9]\d{0,9}$/
const MERCHANT_ORDER_PATH_RE = /^\/merchant\/orders\/[1-9]\d{0,9}$/
const MERCHANT_WORKBENCH_PATHS = new Set<string>([
  '/merchant',
  '/merchant/workbench',
  '/merchant/dashboard',
  '/merchant/orders',
  '/merchant/reviews',
  '/merchant/promotions',
  '/merchant/category-applications',
  '/merchant/customer-service',
])

function stripOrdersModalFocusParams(safeOrdersUrl: string): string {
  const { search } = splitPathAndQuery(safeOrdersUrl)
  if (!search) return '/orders'
  const params = new URLSearchParams(search)
  params.delete('focus')
  params.delete('focusReview')
  const qs = params.toString()
  return qs ? `/orders?${qs}` : '/orders'
}

/**
 * Strips `xboardAccountLinkId` from any nested `/product/:id?...` inside `/recharge?returnTo=...`
 * while preserving an optional valid `offerId`, so account-bound params never ride into support router state.
 */
function sanitizeNestedProductReturnTo(rawProductUrl: string): string | null {
  const safeProduct = parseSafeProductReturnTo(rawProductUrl)
  if (!safeProduct) return null
  const { pathname, search } = splitPathAndQuery(safeProduct)
  if (!search) return pathname
  const params = new URLSearchParams(search)
  const offerValues = params.getAll('offerId')
  if (offerValues.length === 1) {
    const withOffer = parseSafeProductReturnTo(`${pathname}?offerId=${encodeURIComponent(offerValues[0])}`)
    if (withOffer) return withOffer
  }
  return pathname
}

function sanitizeRechargeUrlForSupport(safeRechargeUrl: string): string {
  const { search } = splitPathAndQuery(safeRechargeUrl)
  if (!search) return '/recharge'
  const params = new URLSearchParams(search)
  const nestedReturnTo = params.get('returnTo')
  if (nestedReturnTo !== null) {
    const cleaned = sanitizeNestedProductReturnTo(nestedReturnTo)
    if (cleaned) params.set('returnTo', cleaned)
    else params.delete('returnTo')
  }
  const qs = params.toString()
  return qs ? `/recharge?${qs}` : '/recharge'
}

const MERCHANT_VIEW_PARAM_ROUTES = new Set<string>([
  '/merchant/workbench',
  '/merchant/promotions',
])

/**
 * Strict allowlist validator for support return targets.
 * - Matches exact routes (never `startsWith('/support')`, which would treat `/support/new` or `/support/:ticketNo` as list).
 * - Always derives `returnLabel` from the canonical route rather than trusting arbitrary router state text.
 * - Strips sensitive / modal-reopening params (`xboardAccountLinkId`, `focus`, `focusReview`, PayPal callback params, inbox `q`).
 */
export function resolveCanonicalSupportOrigin(
  raw: string | null | undefined,
  defaultSupportLabel: string = DEFAULT_PRESALES_RETURN.returnLabel,
): { returnTo: string; returnLabel: string; isSupportList: boolean } | null {
  if (typeof raw !== 'string' || !raw) return null
  if (raw === '/') {
    return { returnTo: '/', returnLabel: '返回商城', isSupportList: false }
  }

  const safeProductWithQuery = parseSafeProductReturnTo(raw)
  if (safeProductWithQuery) {
    return {
      returnTo: splitPathAndQuery(safeProductWithQuery).pathname,
      returnLabel: '返回商品详情',
      isSupportList: false,
    }
  }

  const safeProtected = parseSafeProtectedReturnTo(raw)
  if (!safeProtected) return null

  const { pathname: canonicalPath } = splitPathAndQuery(safeProtected)

  if (SHOP_PATH_RE.test(canonicalPath)) {
    return { returnTo: canonicalPath, returnLabel: '返回店铺', isSupportList: false }
  }
  if (canonicalPath === '/support') {
    return { returnTo: safeProtected, returnLabel: defaultSupportLabel, isSupportList: true }
  }
  if (canonicalPath === '/orders') {
    return {
      returnTo: stripOrdersModalFocusParams(safeProtected),
      returnLabel: '返回我的订单',
      isSupportList: false,
    }
  }
  if (canonicalPath === '/profile' || canonicalPath === '/profile/browsing-history') {
    return { returnTo: safeProtected, returnLabel: '返回个人中心', isSupportList: false }
  }
  if (canonicalPath === '/notifications') {
    return { returnTo: '/notifications', returnLabel: '返回消息中心', isSupportList: false }
  }
  if (canonicalPath === '/recharge') {
    return {
      returnTo: sanitizeRechargeUrlForSupport(safeProtected),
      returnLabel: '返回充值',
      isSupportList: false,
    }
  }
  if (canonicalPath === '/merchant-support') {
    return { returnTo: '/merchant-support', returnLabel: '返回客服工作台', isSupportList: false }
  }
  if (MERCHANT_VIEW_PARAM_ROUTES.has(canonicalPath)) {
    return { returnTo: safeProtected, returnLabel: '返回商家中心', isSupportList: false }
  }
  if (MERCHANT_WORKBENCH_PATHS.has(canonicalPath) || MERCHANT_ORDER_PATH_RE.test(canonicalPath)) {
    return { returnTo: canonicalPath, returnLabel: '返回商家中心', isSupportList: false }
  }

  return null
}

/**
 * Builds the clean URL that is safe to remain in the current browser history entry
 * before pushing a support conversation (P1-02):
 * - Product detail: preserves only optional valid `offerId`, stripping `xboardAccountLinkId` and unknown params.
 * - Orders: preserves only optional valid `tab`, stripping `focus` and `focusReview` so POP won't reopen modals.
 * - Recharge: preserves only `buildProtectedReturnTo` allowlisted params, stripping PayPal approval params (`PayerID`, `token`, `paymentId`, `redirect_status`, `success`).
 * - Support inbox / Shop storefront: keeps native URL intact (including same-session inbox `q` search, which is never copied into `returnTo`).
 */
function resolveCleanOriginHistoryUrl(
  location: { pathname: string; search: string },
  canonicalReturnTo: string,
): string {
  const { pathname, search } = location
  const { pathname: canonicalPath } = splitPathAndQuery(canonicalReturnTo)

  if (canonicalPath.startsWith('/product/')) {
    const params = new URLSearchParams(search)
    const offerValues = params.getAll('offerId')
    if (offerValues.length === 1) {
      const withOffer = parseSafeProductReturnTo(`${canonicalPath}?offerId=${encodeURIComponent(offerValues[0])}`)
      if (withOffer) return withOffer
    }
    return canonicalPath
  }

  if (canonicalPath === '/orders' || canonicalPath === '/recharge') {
    return canonicalReturnTo
  }

  if (canonicalPath === '/support' || SHOP_PATH_RE.test(canonicalPath)) {
    return `${pathname}${search}`
  }

  return canonicalReturnTo
}

/**
 * Builds validated `returnTo` from an arbitrary current route location (ignoring unrecognized params
 * such as inbox `q`, `xboardAccountLinkId`, `focus`, or PayPal callback params).
 */
export function resolveReturnOriginFromLocation(
  location: { pathname: string; search?: string },
  defaultSupportLabel: string = DEFAULT_PRESALES_RETURN.returnLabel,
): { returnTo: string; returnLabel: string; isSupportList: boolean } | null {
  const pathname = location.pathname
  const search = location.search ?? ''

  if (pathname === '/') {
    return { returnTo: '/', returnLabel: '返回商城', isSupportList: false }
  }

  const safeProduct = parseSafeProductReturnTo(pathname)
  if (safeProduct) {
    return { returnTo: safeProduct, returnLabel: '返回商品详情', isSupportList: false }
  }

  const builtProtected = buildProtectedReturnTo({ pathname, search })
  if (!builtProtected) return null
  return resolveCanonicalSupportOrigin(builtProtected, defaultSupportLabel)
}

/**
 * Prepares the current browser history entry (normalizing dirty query params like
 * `xboardAccountLinkId`, `focus`, or PayPal callback params via `replaceState` before PUSH)
 * and constructs a session-bound `SupportReturnLocationState` for pushing a support route.
 *
 * Call ONLY inside a user-triggered navigation event (never during render).
 */
export function prepareSupportReturnStateForPush(opts: {
  location: { pathname: string; search: string }
  /** Optional React Router `location.key` for reading mounted page transition state (defaults to browser history key / `'default'`). */
  locationKey?: string
  currentSessionKey: string | null
  allowHistoryBack?: boolean
  defaultSupportLabel?: string
  /** Optional explicit origin idx captured at click time (for async navigations after verification). */
  capturedOriginIdx?: number | null
  /**
   * Optional patch merged into the current browser history entry's React Router `usr` state
   * when normalizing the origin slot before PUSH (e.g. preserving recharge explicitCancel or
   * resumeRechargeOrderId after stripping raw provider query params).
   */
  originHistoryStatePatch?: Record<string, unknown>
}): SupportReturnLocationState | undefined {
  const {
    location,
    locationKey,
    currentSessionKey,
    allowHistoryBack = true,
    defaultSupportLabel = DEFAULT_PRESALES_RETURN.returnLabel,
    capturedOriginIdx,
    originHistoryStatePatch,
  } = opts
  if (!currentSessionKey) return undefined

  const origin = resolveReturnOriginFromLocation(location, defaultSupportLabel)
  if (!origin) return undefined

  const currentIdx = capturedOriginIdx !== undefined ? capturedOriginIdx : readBrowserHistoryIdx()
  const cleanHistoryUrl = resolveCleanOriginHistoryUrl(location, origin.returnTo)
  const currentUrl = `${location.pathname}${location.search}`

  // P1-01 / P1-02: Whenever ANY support entry leaves `/recharge` (e.g. RechargePage's own link
  // or top-bar AnnouncementCenter), centrally preserve session- & order-bound explicitCancel or
  // resumeRechargeOrderId before stripping raw payment callback parameters from the history entry.
  const rawHistoryState =
    typeof window !== 'undefined' && window.history.state && typeof window.history.state === 'object'
      ? (window.history.state as Record<string, unknown>)
      : null
  const isRechargeOrigin = origin.returnTo === '/recharge' || origin.returnTo.startsWith('/recharge?')
  const resolvedLocationKey =
    locationKey
    ?? (typeof rawHistoryState?.key === 'string' && rawHistoryState.key.length > 0 ? rawHistoryState.key : 'default')
  const rechargeTransition = isRechargeOrigin
    ? deriveRechargeSupportOriginTransition({
        search: location.search,
        locationState: rawHistoryState?.usr,
        currentSessionKey,
        locationKey: resolvedLocationKey,
      })
    : {}
  if (rechargeTransition.consumePendingOrderId && peekPendingOrder() === rechargeTransition.consumePendingOrderId) {
    takePendingOrder()
  }

  const effectiveStatePatch =
    rechargeTransition.statePatch || originHistoryStatePatch
      ? {
          ...(rechargeTransition.statePatch ?? {}),
          ...(originHistoryStatePatch ?? {}),
        }
      : undefined
  const hasStatePatch = Boolean(effectiveStatePatch && Object.keys(effectiveStatePatch).length > 0)
  let historyClean = currentUrl === cleanHistoryUrl && !hasStatePatch

  if (!historyClean && allowHistoryBack && currentIdx !== null && typeof window !== 'undefined') {
    const liveUrl = `${window.location.pathname}${window.location.search}`
    if (liveUrl === currentUrl && typeof window.history.replaceState === 'function') {
      if (hasStatePatch && !rawHistoryState) {
        historyClean = false
      } else {
        try {
          const nextHistoryState =
            hasStatePatch && rawHistoryState
              ? (() => {
                  const existingUsr =
                    rawHistoryState.usr && typeof rawHistoryState.usr === 'object'
                      ? (rawHistoryState.usr as Record<string, unknown>)
                      : {}
                  const mergedUsr: Record<string, unknown> = { ...existingUsr }
                  for (const [k, v] of Object.entries(effectiveStatePatch!)) {
                    if (v === undefined) delete mergedUsr[k]
                    else mergedUsr[k] = v
                  }
                  return {
                    ...rawHistoryState,
                    usr: Object.keys(mergedUsr).length > 0 ? mergedUsr : null,
                  }
                })()
              : window.history.state
          window.history.replaceState(nextHistoryState, '', cleanHistoryUrl)
          historyClean = `${window.location.pathname}${window.location.search}` === cleanHistoryUrl
        } catch {
          historyClean = false
        }
      }
    }
  }

  const canRecordHistoryBack = Boolean(allowHistoryBack && currentIdx !== null && historyClean)
  return {
    entrySessionKey: currentSessionKey,
    returnTo: origin.returnTo,
    returnLabel: origin.returnLabel,
    returnViaHistoryBack: canRecordHistoryBack,
    ...(canRecordHistoryBack ? { originHistoryIdx: currentIdx } : {}),
  }
}

/**
 * Pure render-safe helper for `<Link state={...}>` on routes whose URL never requires
 * `replaceState` normalization (e.g. bare `/support` inbox rows).
 */
export function buildPassiveSupportReturnState(opts: {
  location: { pathname: string; search: string }
  currentSessionKey: string | null
  allowHistoryBack?: boolean
  defaultSupportLabel?: string
}): SupportReturnLocationState | undefined {
  const {
    location,
    currentSessionKey,
    allowHistoryBack = true,
    defaultSupportLabel = DEFAULT_PRESALES_RETURN.returnLabel,
  } = opts
  if (!currentSessionKey) return undefined

  const origin = resolveReturnOriginFromLocation(location, defaultSupportLabel)
  if (!origin) return undefined

  const currentIdx = readBrowserHistoryIdx()
  const cleanHistoryUrl = resolveCleanOriginHistoryUrl(location, origin.returnTo)
  const currentUrl = `${location.pathname}${location.search}`
  const canRecordHistoryBack = Boolean(
    allowHistoryBack && currentIdx !== null && currentUrl === cleanHistoryUrl,
  )

  return {
    entrySessionKey: currentSessionKey,
    returnTo: origin.returnTo,
    returnLabel: origin.returnLabel,
    returnViaHistoryBack: canRecordHistoryBack,
    ...(canRecordHistoryBack ? { originHistoryIdx: currentIdx } : {}),
  }
}

/**
 * Strictly resolves the active return target from router `location.state`:
 * - Enforces P0-01: router state MUST be ignored unless `entrySessionKey` strictly matches `currentSessionKey`.
 * - Enforces exact route allowlist and derives `returnLabel` from the canonical route.
 * - Enables native POP (`canPopBack: true`) ONLY when all 6 invariants hold:
 *   1. Session matches (`entrySessionKey === currentSessionKey`)
 *   2. `returnTo` passes strict allowlist
 *   3. `returnViaHistoryBack === true`
 *   4. Live `currentIdx` is a positive safe integer (`> 0`)
 *   5. `originHistoryIdx` is a non-negative safe integer
 *   6. `currentIdx === originHistoryIdx + 1` (strictly adjacent)
 */
export function resolveSupportReturnTarget(
  rawState: unknown,
  currentSessionKey: string | null,
  defaultReturn: DefaultSupportReturn,
): SupportReturnTarget {
  const locState =
    rawState && typeof rawState === 'object'
      ? (rawState as SupportReturnLocationState)
      : null

  const sessionTrusted = Boolean(
    locState
    && typeof locState.entrySessionKey === 'string'
    && currentSessionKey
    && locState.entrySessionKey === currentSessionKey,
  )

  if (!sessionTrusted || !locState) {
    return {
      ...defaultReturn,
      canPopBack: false,
      originHistoryIdx: null,
    }
  }

  const canonical = resolveCanonicalSupportOrigin(locState.returnTo, defaultReturn.returnLabel)
  if (!canonical) {
    return {
      ...defaultReturn,
      canPopBack: false,
      originHistoryIdx: null,
    }
  }

  const currentIdx = readBrowserHistoryIdx()
  const originIdx = isNonNegativeSafeInt(locState.originHistoryIdx) ? locState.originHistoryIdx : null
  const canPopBack = Boolean(
    locState.returnViaHistoryBack === true
    && currentIdx !== null
    && currentIdx > 0
    && originIdx !== null
    && currentIdx === originIdx + 1,
  )

  return {
    returnTo: canonical.returnTo,
    returnLabel: canonical.returnLabel,
    isSupportList: canonical.isSupportList,
    canPopBack,
    originHistoryIdx: canPopBack ? originIdx : null,
  }
}

/**
 * Extracts ONLY validated, session-owned return navigation fields to forward across
 * same-slot `{ replace: true }` transitions (e.g. `/pre-sales/new -> /pre-sales/:convNo`
 * or `/support/new -> /support/:ticketNo`). Never copies `candidateProduct` or `preservedDraft`.
 */
export function buildForwardedSupportReturnState(
  rawState: unknown,
  currentSessionKey: string | null,
  defaultReturn: DefaultSupportReturn,
): SupportReturnLocationState | undefined {
  if (!currentSessionKey) return undefined
  const resolved = resolveSupportReturnTarget(rawState, currentSessionKey, defaultReturn)
  const locState =
    rawState && typeof rawState === 'object'
      ? (rawState as SupportReturnLocationState)
      : null
  const hasTrustedOrigin = Boolean(
    locState
    && typeof locState.entrySessionKey === 'string'
    && locState.entrySessionKey === currentSessionKey
    && resolveCanonicalSupportOrigin(locState.returnTo, defaultReturn.returnLabel) !== null,
  )
  if (!hasTrustedOrigin) return undefined

  return {
    entrySessionKey: currentSessionKey,
    returnTo: resolved.returnTo,
    returnLabel: resolved.returnLabel,
    returnViaHistoryBack: resolved.canPopBack,
    ...(resolved.canPopBack && resolved.originHistoryIdx !== null
      ? { originHistoryIdx: resolved.originHistoryIdx }
      : {}),
  }
}

/**
 * For desktop workspace left-rail thread switches (`A -> B` with `replace: true`, P1-03):
 * - Inherits list return metadata ONLY when the current thread genuinely came from the `/support` list
 *   and sits directly above it (`isSupportList && canPopBack`).
 * - Drops product / shop / order / notification origin when switching to another thread so
 *   thread B never claims to return to thread A's unrelated product or notification.
 */
export function buildDesktopRailSwitchReturnState(
  rawState: unknown,
  currentSessionKey: string | null,
  defaultReturn: DefaultSupportReturn,
): SupportReturnLocationState | undefined {
  if (!currentSessionKey) return undefined
  const resolved = resolveSupportReturnTarget(rawState, currentSessionKey, defaultReturn)
  if (!resolved.isSupportList || !resolved.canPopBack || resolved.originHistoryIdx === null) {
    return undefined
  }
  return {
    entrySessionKey: currentSessionKey,
    returnTo: resolved.returnTo,
    returnLabel: resolved.returnLabel,
    returnViaHistoryBack: true,
    originHistoryIdx: resolved.originHistoryIdx,
  }
}

export function executeSupportBackNavigation(
  navigate: NavigateFunction,
  target: Pick<SupportReturnTarget, 'returnTo' | 'canPopBack'>,
  opts?: { forceReplace?: boolean },
): void {
  if (!opts?.forceReplace && target.canPopBack) {
    navigate(-1)
    return
  }
  navigate(target.returnTo, { replace: true })
}

/**
 * Shared product-detail back navigation across Mobile, Tablet, and Desktop:
 * - Uses native `navigate(-1)` when an in-app prior browser history entry exists (`idx > 0`).
 * - Falls back with `{ replace: true }` to the product category or store home (preserving
 *   existing store category/query state sync) so direct-entry pages never exit the site or loop.
 */
export function navigateBackFromProduct(
  navigate: NavigateFunction,
  product: { category?: { code?: string | null } | null; type?: string | null },
): void {
  const currentIdx = readBrowserHistoryIdx()
  if (currentIdx !== null && currentIdx > 0) {
    navigate(-1)
    return
  }
  const categoryCode = product.category?.code || product.type
  if (categoryCode) {
    useAppStore.getState().setStoreCategory(categoryCode)
    useAppStore.getState().setStoreQuery('')
    navigate(`/?category=${encodeURIComponent(categoryCode)}`, { replace: true })
  } else {
    navigate('/', { replace: true })
  }
}
