import { addCalendarDays, businessDateString, businessDayStartUtc } from './businessTime.js'

export type PointBucket = 'general' | 'checkin'
export type PointLogBucket = PointBucket | 'mixed'

export const CHECKIN_DEDUCT_BPS_BASE = 10_000
export const CHECKIN_DEDUCT_MAX_BPS_LIMIT = 5_000
export const CHECKIN_REFUND_GRACE_DAYS = 7
export const CHECKIN_EXPIRING_SOON_DAYS = 30

export interface CheckoutPointSplitInput {
  price: number
  generalBalance: number
  checkinBalance: number
  capBps: number
  useCheckinPoints?: boolean
}

export interface CheckoutPointSplit {
  checkinCapBps: number
  maxCheckinDeductible: number
  checkinPointsUsed: number
  generalPointsUsed: number
  generalShortfall: number
  sufficient: boolean
  useCheckinPoints: boolean
  generalBalanceBefore: number
  generalBalanceAfter: number
  checkinBalanceBefore: number
  checkinBalanceAfter: number
  totalBalanceBefore: number
  totalBalanceAfter: number
}

/**
 * 单笔订单可用签到积分抵扣的上限（整数向下取整，防浮点溢出）。
 */
export function computeCheckinDeductCap(price: number, capBps: number): number {
  if (!Number.isInteger(price) || price <= 0) return 0
  if (!Number.isInteger(capBps) || capBps <= 0) return 0
  const boundedBps = Math.min(capBps, CHECKIN_DEDUCT_BPS_BASE)
  return Number((BigInt(price) * BigInt(boundedBps)) / BigInt(CHECKIN_DEDUCT_BPS_BASE))
}

/**
 * 计算单笔订单的签到积分/通用积分扣减拆分方案。
 * 扣款原则：启用抵扣时先扣签到积分（上限内），剩余全部由通用积分承担。
 */
export function computeCheckoutPointSplit(input: CheckoutPointSplitInput): CheckoutPointSplit {
  const price = Math.max(0, Math.floor(input.price))
  const generalBalanceBefore = Math.max(0, Math.floor(input.generalBalance))
  const checkinBalanceBefore = Math.max(0, Math.floor(input.checkinBalance))
  const checkinCapBps = Math.max(0, Math.min(CHECKIN_DEDUCT_BPS_BASE, Math.floor(input.capBps)))
  const useCheckinPoints = input.useCheckinPoints !== false

  const maxCheckinDeductible = computeCheckinDeductCap(price, checkinCapBps)
  const checkinPointsUsed = useCheckinPoints
    ? Math.min(maxCheckinDeductible, checkinBalanceBefore, price)
    : 0
  const generalPointsUsed = Math.max(0, price - checkinPointsUsed)
  const generalShortfall = Math.max(0, generalPointsUsed - generalBalanceBefore)
  const sufficient = generalShortfall === 0

  const generalBalanceAfter = sufficient ? generalBalanceBefore - generalPointsUsed : generalBalanceBefore
  const checkinBalanceAfter = sufficient ? checkinBalanceBefore - checkinPointsUsed : checkinBalanceBefore
  const totalBalanceBefore = generalBalanceBefore + checkinBalanceBefore
  const totalBalanceAfter = generalBalanceAfter + checkinBalanceAfter

  return {
    checkinCapBps,
    maxCheckinDeductible,
    checkinPointsUsed,
    generalPointsUsed,
    generalShortfall,
    sufficient,
    useCheckinPoints,
    generalBalanceBefore,
    generalBalanceAfter,
    checkinBalanceBefore,
    checkinBalanceAfter,
    totalBalanceBefore,
    totalBalanceAfter,
  }
}

/**
 * 给定通用可用积分 C、签到可用积分 P 与全站抵扣上限 capBps，
 * 精确返回「当前余额可买得起的最高商品整数价格」。
 *
 * 数学证明：
 *   可买条件为 price - min(P, floor(price * bps / 10000)) <= C
 *   等价于同时满足：
 *     1) price <= C + P
 *     2) ceil(price * (10000 - bps) / 10000) <= C  <=>  price * (10000 - bps) <= C * 10000
 *        <=> price <= floor(C * 10000 / (10000 - bps))
 *   两者取 min 即为精确整数解。
 */
export function computeMaxAffordablePrice(
  generalBalance: number,
  checkinBalance: number,
  capBps: number,
): number {
  const general = Math.max(0, Math.floor(generalBalance))
  const checkin = Math.max(0, Math.floor(checkinBalance))
  const bps = Math.max(0, Math.min(CHECKIN_DEDUCT_BPS_BASE, Math.floor(capBps)))

  if (bps === 0 || checkin === 0) return general
  if (bps >= CHECKIN_DEDUCT_BPS_BASE) {
    const sum = BigInt(general) + BigInt(checkin)
    return Number(sum > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : sum)
  }

  const bySum = BigInt(general) + BigInt(checkin)
  const byRatio = (BigInt(general) * BigInt(CHECKIN_DEDUCT_BPS_BASE)) / BigInt(CHECKIN_DEDUCT_BPS_BASE - bps)
  const answer = bySum < byRatio ? bySum : byRatio
  return Number(answer > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : answer)
}

/**
 * 计算签到积分滚动到期时刻（上海自然日，左闭右开：now >= expiresAt 视为过期）。
 * ttlDays <= 0 返回 null（永不过期）。
 */
export function computeRollingExpiryUtc(grantedAt: Date, ttlDays: number): Date | null {
  if (!Number.isInteger(ttlDays) || ttlDays <= 0) return null
  const grantDay = businessDateString(grantedAt)
  return businessDayStartUtc(addCalendarDays(grantDay, ttlDays + 1))
}

/**
 * 已过期签到积分退款/释放时给予的一次性宽限到期时刻（上海自然日，默认 7 天）。
 */
export function computeGraceExpiryUtc(
  refundedAt: Date,
  graceDays: number = CHECKIN_REFUND_GRACE_DAYS,
): Date {
  const refundDay = businessDateString(refundedAt)
  return businessDayStartUtc(addCalendarDays(refundDay, Math.max(1, Math.floor(graceDays)) + 1))
}

/**
 * 「即将到期」统计窗口上限（默认 30 个上海自然日内的到期批次）。
 */
export function computeExpiringSoonCutoffUtc(
  now: Date,
  withinDays: number = CHECKIN_EXPIRING_SOON_DAYS,
): Date {
  const today = businessDateString(now)
  return businessDayStartUtc(addCalendarDays(today, Math.max(1, Math.floor(withinDays)) + 1))
}
