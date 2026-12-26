const ORDER_KEY = 'monexus:recharge:pendingOrderId'

export const RECHARGE_ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ActiveRechargeIntentMode = 'cancel' | 'resume'

interface ActiveRechargeIntentRecord {
  token: number
  locationKey: string
  sessionKey: string
  orderId: string
  mode: ActiveRechargeIntentMode
}

let activeRechargeIntentSeq = 0
const activeRechargeIntents = new Map<string, ActiveRechargeIntentRecord>()

/**
 * Registers the live cancel/resume intent of a mounted `RechargePage` keyed by its React Router
 * `location.key`, active auth `sessionKey`, and `orderId`. Survives `takePendingOrder()` after
 * the first `getRechargeOrder` lookup so any support exit (page link or top-bar AnnouncementCenter)
 * preserves same-Idempotency-Key retries even for pending-marker-only `/recharge?order=<UUID>` URLs.
 */
export function registerActiveRechargeIntent(opts: {
  locationKey: string
  sessionKey: string
  orderId: string
  mode: ActiveRechargeIntentMode
}): () => void {
  const token = ++activeRechargeIntentSeq
  activeRechargeIntents.set(opts.locationKey, {
    token,
    locationKey: opts.locationKey,
    sessionKey: opts.sessionKey,
    orderId: opts.orderId,
    mode: opts.mode,
  })
  return () => {
    const current = activeRechargeIntents.get(opts.locationKey)
    if (current && current.token === token) {
      activeRechargeIntents.delete(opts.locationKey)
    }
  }
}

export function readActiveRechargeIntent(opts: {
  locationKey: string | null | undefined
  sessionKey: string | null
  orderId: string | null
}): ActiveRechargeIntentMode | null {
  if (!opts.locationKey || !opts.sessionKey || !opts.orderId) return null
  const current = activeRechargeIntents.get(opts.locationKey)
  if (!current) return null
  if (current.sessionKey !== opts.sessionKey || current.orderId !== opts.orderId) return null
  return current.mode
}

export function isRechargeOrderId(value: string | null | undefined): value is string {
  return typeof value === 'string' && RECHARGE_ORDER_ID.test(value)
}

export function rememberPendingOrder(orderId: string): void {
  try {
    sessionStorage.setItem(ORDER_KEY, orderId)
  } catch {
    /* The provider may still return an explicit order ID. */
  }
}

export function peekPendingOrder(): string | null {
  try {
    return sessionStorage.getItem(ORDER_KEY)
  } catch {
    return null
  }
}

export function takePendingOrder(): string | null {
  const value = peekPendingOrder()
  if (value) {
    try {
      sessionStorage.removeItem(ORDER_KEY)
    } catch {
      /* Storage may be disabled. */
    }
  }
  return value
}

export function hasRechargeApprovalReturnParams(params: URLSearchParams): boolean {
  return params.has('token')
    || params.has('PayerID')
    || params.has('paymentId')
    || params.has('redirect_status')
    || params.has('success')
}

export function hasRechargeExplicitCancelParam(params: URLSearchParams): boolean {
  return params.get('success') === 'false'
    || params.get('redirect_status') === 'canceled'
    || params.get('redirect_status') === 'cancelled'
    || params.get('redirect_status') === 'failed'
}

export interface RechargeNavigationState {
  rawOrder: string | null
  orderParam: string | null
  history: boolean
  switchSourceId: string | null
  sessionOrderId: string | null
  orderId: string | null
  explicitCancel: boolean
  resumePayment: boolean
}

export function resolveRechargePendingOrderId(params: URLSearchParams, pending: string | null = peekPendingOrder()): string | null {
  if (!isRechargeOrderId(pending)) return null
  const rawOrder = params.get('order')
  const orderParam = isRechargeOrderId(rawOrder) ? rawOrder : null
  const history = params.get('history') === '1'
  if (rawOrder !== null && pending !== orderParam) return null
  if (!orderParam && history) return null
  return pending
}

/**
 * Single source of truth for resolving recharge order cancel/resume semantics from URL query
 * params, router state, and pending order storage. Shared by `RechargePage` and any support
 * navigation entry leaving `/recharge` (e.g. `RechargePage` link, `AnnouncementCenter`).
 */
export function resolveRechargeNavigationState(opts: {
  search: string
  locationState: unknown
  currentSessionKey: string | null
  sessionOrderId?: string | null
}): RechargeNavigationState {
  const params = new URLSearchParams(opts.search)
  const rawOrder = params.get('order')
  const orderParam = isRechargeOrderId(rawOrder) ? rawOrder : null
  const history = params.get('history') === '1'
  const rawSwitch = params.get('switchFrom')
  const switchSourceId = isRechargeOrderId(rawSwitch) ? rawSwitch : null
  const sessionOrderId =
    opts.sessionOrderId !== undefined
      ? opts.sessionOrderId
      : resolveRechargePendingOrderId(params)
  const orderId = orderParam ?? (switchSourceId ? null : sessionOrderId)

  const rawLocState =
    opts.locationState && typeof opts.locationState === 'object'
      ? (opts.locationState as {
          resumeRechargeOrderId?: unknown
          resumeRechargeSessionKey?: unknown
          canceledRechargeOrderId?: unknown
          canceledRechargeSessionKey?: unknown
        })
      : null

  const resumeStateSessionMatches =
    rawLocState?.resumeRechargeSessionKey === undefined
    || rawLocState.resumeRechargeSessionKey === opts.currentSessionKey
  const stateResumeOrderId =
    resumeStateSessionMatches && typeof rawLocState?.resumeRechargeOrderId === 'string'
      ? rawLocState.resumeRechargeOrderId
      : null

  const cancelStateSessionMatches =
    typeof rawLocState?.canceledRechargeSessionKey === 'string'
    && opts.currentSessionKey !== null
    && rawLocState.canceledRechargeSessionKey === opts.currentSessionKey
  const stateCanceledOrderId =
    cancelStateSessionMatches && typeof rawLocState?.canceledRechargeOrderId === 'string'
      ? rawLocState.canceledRechargeOrderId
      : null

  const explicitCancel =
    hasRechargeExplicitCancelParam(params)
    || Boolean(orderId && stateCanceledOrderId === orderId)

  const resumePayment = !explicitCancel && (
    Boolean(sessionOrderId && orderId === sessionOrderId)
    || hasRechargeApprovalReturnParams(params)
    || Boolean(orderId && stateResumeOrderId === orderId)
  )

  return {
    rawOrder,
    orderParam,
    history,
    switchSourceId,
    sessionOrderId,
    orderId,
    explicitCancel,
    resumePayment,
  }
}

/**
 * Derives the session-bound & order-bound router state patch (and pending-order consumption)
 * needed whenever ANY entry point navigates from `/recharge?...` into support and strips raw
 * payment callback parameters from the origin history slot.
 */
export function deriveRechargeSupportOriginTransition(opts: {
  search: string
  locationState: unknown
  currentSessionKey: string | null
  locationKey?: string | null
}): {
  statePatch?: Record<string, unknown>
  consumePendingOrderId?: string
} {
  if (!opts.currentSessionKey) return {}
  const resolved = resolveRechargeNavigationState({
    search: opts.search,
    locationState: opts.locationState,
    currentSessionKey: opts.currentSessionKey,
  })
  if (!resolved.orderId) return {}

  const activeIntent = readActiveRechargeIntent({
    locationKey: opts.locationKey,
    sessionKey: opts.currentSessionKey,
    orderId: resolved.orderId,
  })
  const explicitCancel = resolved.explicitCancel || activeIntent === 'cancel'
  const resumePayment = !explicitCancel && (resolved.resumePayment || activeIntent === 'resume')

  if (explicitCancel) {
    return {
      consumePendingOrderId: peekPendingOrder() === resolved.orderId ? resolved.orderId : undefined,
      statePatch: {
        canceledRechargeOrderId: resolved.orderId,
        canceledRechargeSessionKey: opts.currentSessionKey,
        resumeRechargeOrderId: undefined,
        resumeRechargeSessionKey: undefined,
      },
    }
  }

  if (resumePayment) {
    return {
      statePatch: {
        resumeRechargeOrderId: resolved.orderId,
        resumeRechargeSessionKey: opts.currentSessionKey,
        canceledRechargeOrderId: undefined,
        canceledRechargeSessionKey: undefined,
      },
    }
  }

  return {}
}
