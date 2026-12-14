import { formatDate } from '../utils/datetime'

export const BPS_DENOMINATOR = 10_000
export const MAX_CHECKIN_DEDUCT_BPS = 5_000

export type PointBucket = 'general' | 'checkin'
export type PointLogBucket = 'general' | 'checkin' | 'mixed'

export interface CheckoutPointSplitInput {
  price: number
  generalBalance: number
  checkinBalance: number
  checkinCapBps: number
  useCheckinPoints?: boolean
}

export interface CheckoutPointSplit {
  price: number
  checkinCapBps: number
  maxCheckinDeductible: number
  checkinPointsUsed: number
  generalPointsUsed: number
  generalShortfall: number
  sufficient: boolean
  generalBalanceAfter: number
  checkinBalanceAfter: number
  balanceAfter: number
}

export function computeCheckinDeductCap(price: number, capBps: number): number {
  const safePrice = Number.isFinite(price) && price > 0 ? Math.floor(price) : 0
  const safeCapBps = Number.isFinite(capBps)
    ? Math.max(0, Math.min(BPS_DENOMINATOR, Math.floor(capBps)))
    : 0
  if (safePrice === 0 || safeCapBps === 0) return 0
  return Math.min(safePrice, Math.floor((safePrice * safeCapBps) / BPS_DENOMINATOR))
}

/**
 * Exact closed-form maximum affordable integer price (mirrors server/src/lib/pointBuckets.ts).
 */
export function computeMaxAffordablePrice(
  generalBalance: number,
  checkinBalance: number,
  capBps: number,
): number {
  const g = Number.isFinite(generalBalance) && generalBalance > 0 ? Math.floor(generalBalance) : 0
  const c = Number.isFinite(checkinBalance) && checkinBalance > 0 ? Math.floor(checkinBalance) : 0
  const b = Number.isFinite(capBps)
    ? Math.max(0, Math.min(BPS_DENOMINATOR, Math.floor(capBps)))
    : 0
  if (b === 0) return g
  if (b >= BPS_DENOMINATOR) return g + c
  const denom = BPS_DENOMINATOR - b
  const capBound = Math.floor((g * BPS_DENOMINATOR) / denom)
  return Math.min(g + c, capBound)
}

export function computeCheckoutPointSplit(input: CheckoutPointSplitInput): CheckoutPointSplit {
  const price = Number.isFinite(input.price) && input.price > 0 ? Math.floor(input.price) : 0
  const generalBalance = Number.isFinite(input.generalBalance) && input.generalBalance > 0
    ? Math.floor(input.generalBalance)
    : 0
  const checkinBalance = Number.isFinite(input.checkinBalance) && input.checkinBalance > 0
    ? Math.floor(input.checkinBalance)
    : 0
  const checkinCapBps = Number.isFinite(input.checkinCapBps)
    ? Math.max(0, Math.min(BPS_DENOMINATOR, Math.floor(input.checkinCapBps)))
    : 0
  const useCheckin = input.useCheckinPoints !== false

  const maxCheckinDeductible = computeCheckinDeductCap(price, checkinCapBps)
  const checkinPointsUsed = useCheckin ? Math.min(checkinBalance, maxCheckinDeductible) : 0
  const generalPointsUsed = price - checkinPointsUsed
  const generalShortfall = Math.max(0, generalPointsUsed - generalBalance)
  const sufficient = generalShortfall === 0

  return {
    price,
    checkinCapBps,
    maxCheckinDeductible,
    checkinPointsUsed,
    generalPointsUsed,
    generalShortfall,
    sufficient,
    generalBalanceAfter: generalBalance - generalPointsUsed,
    checkinBalanceAfter: checkinBalance - checkinPointsUsed,
    balanceAfter: (generalBalance + checkinBalance) - price,
  }
}

export function formatCapBpsPercent(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0%'
  const pct = bps / 100
  return `${Number.isInteger(pct) ? pct : Number(pct.toFixed(2))}%`
}

/**
 * Formats a check-in lot `expiresAt` (exclusive Shanghai midnight boundary) as the
 * inclusive last valid calendar date in Asia/Shanghai (e.g. "2027/6/12").
 */
export function formatCheckinLastValidDate(expiresAt: string | null | undefined): string | null {
  if (!expiresAt) return null
  const ms = Date.parse(expiresAt)
  if (Number.isNaN(ms)) return null
  return formatDate(new Date(ms - 1000))
}
