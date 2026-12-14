import type { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'
import { getSystemConfigValue } from './systemConfig.js'
import { computeRollingExpiryUtc } from './pointBuckets.js'

type Db = Prisma.TransactionClient | typeof prisma

export interface CheckinDeductCapContext {
  productId?: number
  categoryId?: number | null
  offerId?: number
}

/**
 * Resolve the effective check-in point deduction cap (basis points, 0..5000) for a checkout.
 *
 * Launch scope: reads the global SystemConfig `checkinDeductMaxBps` (default 2000 = 20%).
 * Extension point: future per-category / per-product / per-offer tier overrides (20%–50%)
 * plug into this single resolver without changing checkout, order creation, or storefront callers.
 */
export async function resolveCheckinDeductCapBps(
  db: Db = prisma,
  _context?: CheckinDeductCapContext,
): Promise<number> {
  return getSystemConfigValue('checkinDeductMaxBps', db)
}

/**
 * Snapshot the rolling expiration timestamp (Asia/Shanghai calendar days) for newly granted
 * check-in points based on `SystemConfig.checkinPointsTtlDays`. Returns `null` when TTL is 0.
 */
export async function resolveCheckinPointsExpiry(
  db: Db = prisma,
  grantedAt: Date = new Date(),
): Promise<Date | null> {
  const ttlDays = await getSystemConfigValue('checkinPointsTtlDays', db)
  return computeRollingExpiryUtc(grantedAt, ttlDays)
}
