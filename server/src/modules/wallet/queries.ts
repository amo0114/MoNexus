import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import type { PointBucket } from '../../lib/pointBuckets.js'
export {
  getEffectiveWalletSummary,
  listActiveCheckinLots,
  type EffectiveWalletSummary,
} from '../../lib/walletRead.js'
import { availableInLots } from './allocation.js'
import type { LotFilter, WalletOriginKind } from './types.js'

type Db = Prisma.TransactionClient | typeof prisma

/** Available points held by matching lots. Call after locking the account. */
export async function availablePointsIn(
  tx: Prisma.TransactionClient,
  userId: number,
  filter: LotFilter & { now?: Date },
) {
  return availableInLots(tx, userId, filter)
}

export async function findOperationByKey(db: Db, operationKey: string) {
  return db.walletOperation.findUnique({ where: { operationKey } })
}

export type SourceComposition = Partial<Record<WalletOriginKind, number>>

/**
 * Original payment composition of an order by origin, independent of later
 * refunds; also the basis for reward-subsidy responsibility.
 */
export async function orderPaymentComposition(db: Db, orderId: number) {
  const ops = await db.walletOperation.findMany({
    where: { operationKey: { in: [`order:${orderId}:spend`, `order:${orderId}:reserve`] } },
    select: { id: true, kind: true },
  })
  const op = ops[0]
  if (!op) return null
  const rows = await db.walletAllocation.findMany({
    where: { operationId: op.id },
    select: { frozenDelta: true, consumedDelta: true, lot: { select: { originKind: true } } },
  })
  const result: SourceComposition = {}
  for (const row of rows) {
    const points = Math.max(row.frozenDelta, row.consumedDelta)
    if (points <= 0) continue
    const origin = row.lot.originKind as WalletOriginKind
    result[origin] = (result[origin] ?? 0) + points
  }
  return result
}

/**
 * Current available/frozen points per origin for one account.
 * Excludes already-expired-but-unsettled check-in lots from available totals
 * and excludes internal reclassification / grace re-issuance from issued totals.
 */
export async function accountSources(db: Db, userId: number, now: Date = new Date()) {
  const lots = await db.pointLot.findMany({
    where: { userId },
    select: {
      originKind: true,
      bucket: true,
      availablePoints: true,
      frozenPoints: true,
      issuedPoints: true,
      expiresAt: true,
      originLotId: true,
    },
  })
  const byOrigin = new Map<
    WalletOriginKind,
    { origin: WalletOriginKind; available: number; frozen: number; issued: number; generalAvailable: number; checkinAvailable: number }
  >()
  for (const lot of lots) {
    const origin = lot.originKind as WalletOriginKind
    const entry = byOrigin.get(origin) ?? {
      origin,
      available: 0,
      frozen: 0,
      issued: 0,
      generalAvailable: 0,
      checkinAvailable: 0,
    }
    const isExpired = lot.bucket === 'checkin' && lot.expiresAt != null && lot.expiresAt.getTime() <= now.getTime()
    const effectiveAvail = isExpired ? 0 : lot.availablePoints
    entry.available += effectiveAvail
    entry.frozen += lot.frozenPoints
    // Avoid double-counting internal reclassification or refund-grace re-issuance in cumulative issued.
    if (lot.originLotId == null) {
      entry.issued += lot.issuedPoints
    }
    if (lot.bucket === 'checkin') entry.checkinAvailable += effectiveAvail
    else entry.generalAvailable += effectiveAvail
    byOrigin.set(origin, entry)
  }
  return [...byOrigin.values()]
}

export type WalletInvariantViolation = {
  userId: number
  balance: number
  frozenBalance: number
  generalBalance: number
  generalFrozen: number
  checkinBalance: number
  checkinFrozen: number
  lotAvailable: number
  lotFrozen: number
  lotGeneralAvailable: number
  lotGeneralFrozen: number
  lotCheckinAvailable: number
  lotCheckinFrozen: number
}

/**
 * Read-only conservation check: initialized accounts must equal their lots
 * in both total and per-bucket projections. Reports differences; never overwrites.
 */
export async function findWalletInvariantViolations(
  db: Db = prisma,
  limit = 100,
): Promise<WalletInvariantViolation[]> {
  const rows = await db.$queryRaw<
    Array<{
      userId: number
      balance: number
      frozenBalance: number
      generalBalance: number
      generalFrozen: number
      checkinBalance: number
      checkinFrozen: number
      lotAvailable: bigint | null
      lotFrozen: bigint | null
      lotGeneralAvailable: bigint | null
      lotGeneralFrozen: bigint | null
      lotCheckinAvailable: bigint | null
      lotCheckinFrozen: bigint | null
    }>
  >`
    SELECT
      a."userId",
      a."balance",
      a."frozenBalance",
      a."generalBalance",
      a."generalFrozen",
      a."checkinBalance",
      a."checkinFrozen",
      COALESCE(SUM(l."availablePoints"), 0)::bigint AS "lotAvailable",
      COALESCE(SUM(l."frozenPoints"), 0)::bigint AS "lotFrozen",
      COALESCE(SUM(CASE WHEN l."bucket" = 'general' THEN l."availablePoints" ELSE 0 END), 0)::bigint AS "lotGeneralAvailable",
      COALESCE(SUM(CASE WHEN l."bucket" = 'general' THEN l."frozenPoints" ELSE 0 END), 0)::bigint AS "lotGeneralFrozen",
      COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' THEN l."availablePoints" ELSE 0 END), 0)::bigint AS "lotCheckinAvailable",
      COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' THEN l."frozenPoints" ELSE 0 END), 0)::bigint AS "lotCheckinFrozen"
    FROM "PointAccount" a
    LEFT JOIN "PointLot" l ON l."userId" = a."userId"
    WHERE a."walletInitializedAt" IS NOT NULL
    GROUP BY a."userId", a."balance", a."frozenBalance", a."generalBalance", a."generalFrozen", a."checkinBalance", a."checkinFrozen"
    HAVING a."balance" <> COALESCE(SUM(l."availablePoints"), 0)
        OR a."frozenBalance" <> COALESCE(SUM(l."frozenPoints"), 0)
        OR a."balance" <> a."generalBalance" + a."checkinBalance"
        OR a."frozenBalance" <> a."generalFrozen" + a."checkinFrozen"
        OR a."generalBalance" <> COALESCE(SUM(CASE WHEN l."bucket" = 'general' THEN l."availablePoints" ELSE 0 END), 0)
        OR a."generalFrozen" <> COALESCE(SUM(CASE WHEN l."bucket" = 'general' THEN l."frozenPoints" ELSE 0 END), 0)
        OR a."checkinBalance" <> COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' THEN l."availablePoints" ELSE 0 END), 0)
        OR a."checkinFrozen" <> COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' THEN l."frozenPoints" ELSE 0 END), 0)
    ORDER BY a."userId"
    LIMIT ${limit}`

  return rows.map(row => ({
    userId: row.userId,
    balance: row.balance,
    frozenBalance: row.frozenBalance,
    generalBalance: row.generalBalance,
    generalFrozen: row.generalFrozen,
    checkinBalance: row.checkinBalance,
    checkinFrozen: row.checkinFrozen,
    lotAvailable: Number(row.lotAvailable ?? 0),
    lotFrozen: Number(row.lotFrozen ?? 0),
    lotGeneralAvailable: Number(row.lotGeneralAvailable ?? 0),
    lotGeneralFrozen: Number(row.lotGeneralFrozen ?? 0),
    lotCheckinAvailable: Number(row.lotCheckinAvailable ?? 0),
    lotCheckinFrozen: Number(row.lotCheckinFrozen ?? 0),
  }))
}

export type BucketOrderComposition = {
  general: number
  checkin: number
}

/** Exact bucket composition of an order's initial spend/reserve operation. */
export async function orderBucketComposition(db: Db, orderId: number): Promise<BucketOrderComposition | null> {
  const op = await db.walletOperation.findFirst({
    where: { operationKey: { in: [`order:${orderId}:spend`, `order:${orderId}:reserve`] } },
    select: { id: true },
  })
  if (!op) return null
  const rows = await db.walletAllocation.findMany({
    where: { operationId: op.id },
    select: { frozenDelta: true, consumedDelta: true, lot: { select: { bucket: true } } },
  })
  let general = 0
  let checkin = 0
  for (const row of rows) {
    const points = Math.max(row.frozenDelta, row.consumedDelta)
    if (points <= 0) continue
    if ((row.lot.bucket as PointBucket) === 'checkin') checkin += points
    else general += points
  }
  return { general, checkin }
}
