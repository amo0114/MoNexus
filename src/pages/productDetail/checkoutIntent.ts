import { create } from 'zustand'
import type { createOrder } from '../../api/orders'
import { getApiErrorCode } from '../../api/error'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useAuthStore } from '../../stores/authStore'

type OrderRequest = Omit<Parameters<typeof createOrder>[1], 'verificationPassword'>
type IntentStatus = 'submitting' | 'unknown' | 'expired'

export interface CheckoutIntent {
  key: string
  sessionKey: string
  productId: number
  offerName: string
  request: OrderRequest
  requiresVerification: boolean
  startedAt: number
  startedWallAt: number
  status: IntentStatus
}

// The server retains completed idempotency records for 24 hours. Measure from
// submission, so the client stops replaying before the server can drop the record.
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000

const useCheckoutIntents = create<{ intents: Map<string, CheckoutIntent> }>(() => ({ intents: new Map() }))

useAuthStore.subscribe((state, previous) => {
  if (getAuthSessionScopeKey(state) !== getAuthSessionScopeKey(previous)) {
    useCheckoutIntents.setState({ intents: new Map() })
  }
})

function findIntent(intents: Map<string, CheckoutIntent>, sessionKey: string | null, productId: number | undefined) {
  return [...intents.values()].find(intent => intent.sessionKey === sessionKey && intent.productId === productId)
}

export function usePendingCheckoutIntent(sessionKey: string | null, productId: number | undefined) {
  return useCheckoutIntents(state => findIntent(state.intents, sessionKey, productId))
}

export function beginCheckoutIntent(
  sessionKey: string,
  productId: number,
  offer: { id: number; name: string },
  request: OrderRequest,
  requiresVerification: boolean,
) {
  const { intents } = useCheckoutIntents.getState()
  // Resolve the previous attempt before beginning another checkout for this product.
  if (findIntent(intents, sessionKey, productId)) return
  // Copy the submitted fields so a later form or extension change cannot mutate a replay.
  // Passwords are deliberately excluded and re-entered when needed.
  const { idempotencyKey, ...payload } = request
  const fingerprint = JSON.stringify(payload, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    const fields = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]))
  })
  const key = JSON.stringify([sessionKey, productId, offer.id, fingerprint])
  const intent: CheckoutIntent = {
    key,
    sessionKey,
    productId,
    offerName: offer.name,
    request: { ...JSON.parse(fingerprint) as Omit<OrderRequest, 'idempotencyKey'>, idempotencyKey },
    requiresVerification,
    startedAt: performance.now(),
    startedWallAt: Date.now(),
    status: 'submitting',
  }
  useCheckoutIntents.setState({ intents: new Map(intents).set(key, intent) })
  return intent
}

export function checkoutIntentExpired(intent: CheckoutIntent) {
  // The wall clock covers sleep. The monotonic clock covers backward clock changes.
  return intent.status === 'expired'
    || Date.now() - intent.startedWallAt >= REPLAY_WINDOW_MS
    || performance.now() - intent.startedAt >= REPLAY_WINDOW_MS
}

export function updateCheckoutIntent(intent: CheckoutIntent, status: IntentStatus | 'clear') {
  const { intents } = useCheckoutIntents.getState()
  if (intents.get(intent.key) !== intent) return
  const next = new Map(intents)
  if (status === 'clear') {
    next.delete(intent.key)
    useCheckoutIntents.setState({ intents: next })
    return
  }
  const updatedIntent: CheckoutIntent = { ...intent, status }
  next.set(intent.key, updatedIntent)
  useCheckoutIntents.setState({ intents: next })
  return updatedIntent
}

// CONFLICT can mean the original request is still processing. Unrecognized
// responses (including gateway 4xx, rate limits and 5xx) keep the original key.
const definiteRejectionCodes = new Set([
  'PRICE_CHANGED', 'CHECKOUT_CHANGED', 'POINT_INSUFFICIENT', 'INSUFFICIENT_POINTS',
  'OUT_OF_STOCK', 'VALIDATION_ERROR', 'BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND',
  'PURCHASE_NOT_ALLOWED', 'ACCOUNT_SPENDING_RESTRICTED', 'AUTO_PROVISION_UNAVAILABLE',
  'PROVISION_EMAIL_UNVERIFIED', 'XBOARD_PAID_RESET_UNAVAILABLE', 'XBOARD_CAPABILITY_UNAVAILABLE',
  'XBOARD_ACCOUNT_UNRESOLVED', 'XBOARD_ACCOUNT_SELECTION_REQUIRED', 'XBOARD_BINDING_CHANGED',
  'EMAIL_VERIFICATION_REQUIRED', 'LEGAL_AGREEMENT_REQUIRED', 'LEGAL_AGREEMENT_STALE',
  'VERIFICATION_REQUIRED', 'VERIFICATION_FAILED', 'TOO_MANY_ATTEMPTS', 'VALUE_POLICY_CHANGED',
])

// These errors can be returned before the server checks its idempotency record.
const preflightRejectionCodes = new Set([
  'BAD_REQUEST', 'VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND', 'EMAIL_VERIFICATION_REQUIRED',
])

export function classifyCheckoutError(error: unknown, previouslyUnknown: boolean) {
  const { code, response } = (error ?? {}) as { code?: string; response?: { status?: number } }
  const status = response?.status
  if (code === 'ECONNABORTED' || status === undefined || status < 400 || status >= 500) return 'unknown'
  const apiCode = getApiErrorCode(error)
  if (apiCode === 'IDEMPOTENCY_KEY_EXPIRED') return 'expired'
  if (!apiCode || (previouslyUnknown && preflightRejectionCodes.has(apiCode))) return 'unknown'
  return definiteRejectionCodes.has(apiCode) ? 'rejected' : 'unknown'
}
