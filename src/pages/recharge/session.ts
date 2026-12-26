import { parseSafeProductReturnTo } from '../../utils/returnTo'
import type { RechargeResumeTarget } from '../../api/recharge'
import {
  RECHARGE_ORDER_ID,
  isRechargeOrderId,
  rememberPendingOrder,
  takePendingOrder,
  peekPendingOrder,
} from '../../domain/recharge/returnState'

export {
  RECHARGE_ORDER_ID,
  isRechargeOrderId,
  rememberPendingOrder,
  takePendingOrder,
  peekPendingOrder,
}

const RETURN_PREFIX = 'monexus:recharge:returnTo:'
export const RETURN_MAX_AGE = 24 * 60 * 60_000

export function rememberRechargeReturnTo(orderId: string, value: string | null): void {
  const target = parseSafeProductReturnTo(value)
  if (!isRechargeOrderId(orderId) || !target) return
  try {
    sessionStorage.setItem(RETURN_PREFIX + orderId, JSON.stringify({ target, until: Date.now() + RETURN_MAX_AGE }))
  } catch { /* Storage may be disabled. */ }
}

export function readRechargeReturnTo(orderId: string): string | null {
  if (!isRechargeOrderId(orderId)) return null
  try {
    const key = RETURN_PREFIX + orderId
    const raw = sessionStorage.getItem(key)
    if (!raw) return null
    // Keep in-flight contexts from the previous browser version during rollout.
    if (raw.startsWith('/')) return parseSafeProductReturnTo(raw)
    const item: { target: string; until: number } = JSON.parse(raw)
    if (!(item.until > Date.now())) {
      sessionStorage.removeItem(key)
      return null
    }
    return parseSafeProductReturnTo(item.target)
  } catch { return null }
}

/** The optional server hint excludes xboardAccountLinkId and the actual URL. */
export function rechargeResumeTarget(value: string | null | undefined): RechargeResumeTarget | undefined {
  const target = parseSafeProductReturnTo(value)
  if (!target) return undefined
  const product = new URL(target, 'https://monexus.invalid')
  const productId = Number(product.pathname.slice('/product/'.length))
  const offerId = Number(product.searchParams.get('offerId'))
  return { productId, ...(offerId > 0 ? { offerId } : {}) }
}
const COMPLETE_PREFIX = 'monexus:recharge:completeKey:'

export function completeIdempotencyKey(orderId: string): string {
  const key = `${COMPLETE_PREFIX}${orderId}`
  try {
    const existing = sessionStorage.getItem(key)
    if (existing) return existing
    const next = crypto.randomUUID()
    sessionStorage.setItem(key, next)
    return next
  } catch {
    // Completion is scoped by user and operation, with the order UUID as
    // its only input. Reuse that UUID across retries without browser storage.
    return orderId
  }
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}
