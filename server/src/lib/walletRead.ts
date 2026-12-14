import { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'
import { computeExpiringSoonCutoffUtc } from './pointBuckets.js'

type Db = Prisma.TransactionClient | typeof prisma

export type EffectiveWalletSummary = {
  /** Spendable total = generalBalance + checkinBalance (lazy-excluding expired check-in lots). */
  balance: number
  frozenBalance: number
  generalBalance: number
  generalFrozen: number
  checkinBalance: number
  checkinFrozen: number
  /** Valid check-in points expiring within the next 30 Shanghai calendar days. */
  expiringSoonPoints: number
  /** Earliest upcoming expiry timestamp among currently valid check-in lots. */
  nextExpiresAt: string | null
  /** Expired-but-not-yet-swept check-in points excluded on read. */
  pendingExpiredPoints: number
  sandboxBalance: number
}

type SummaryRow = {
  balance: number
  frozenBalance: number
  generalBalance: number
  generalFrozen: number
  checkinBalance: number
  checkinFrozen: number
  sandboxBalance: number
  walletInitializedAt: Date | null
  expiredSum: bigint
  expiringSoonSum: bigint
  nextExpiresAt: Date | null
}

/**
 * Read-side effective dual-bucket summary with lazy expiry deduction.
 * Uses a SINGLE MVCC-consistent SQL statement joining PointAccount and PointLot (P2-01)
 * with explicit `timestamptz AT TIME ZONE 'UTC'` conversion against Prisma's UTC
 * `TIMESTAMP(3)` column so there is neither a two-query snapshot race nor a DB-timezone shift.
 *
 * - Uninitialized accounts (`walletInitializedAt IS NULL`, e.g. legacy rows / test fixtures)
 *   treat their entire balance/frozenBalance as `general`.
 */
export async function getEffectiveWalletSummary(
  db: Db,
  userId: number,
  now: Date = new Date(),
): Promise<EffectiveWalletSummary> {
  const soonCutoff = computeExpiringSoonCutoffUtc(now)
  const nowIso = now.toISOString()
  const soonIso = soonCutoff.toISOString()

  const rows = await db.$queryRaw<SummaryRow[]>(Prisma.sql`
    SELECT
      a."balance",
      a."frozenBalance",
      a."generalBalance",
      a."generalFrozen",
      a."checkinBalance",
      a."checkinFrozen",
      a."sandboxBalance",
      a."walletInitializedAt",
      COALESCE(SUM(
        CASE
          WHEN l."expiresAt" IS NOT NULL
           AND l."expiresAt" <= (${nowIso}::timestamptz AT TIME ZONE 'UTC')
          THEN l."availablePoints"
          ELSE 0
        END
      ), 0)::bigint AS "expiredSum",
      COALESCE(SUM(
        CASE
          WHEN l."expiresAt" IS NOT NULL
           AND l."expiresAt" > (${nowIso}::timestamptz AT TIME ZONE 'UTC')
           AND l."expiresAt" <= (${soonIso}::timestamptz AT TIME ZONE 'UTC')
          THEN l."availablePoints"
          ELSE 0
        END
      ), 0)::bigint AS "expiringSoonSum",
      MIN(
        CASE
          WHEN l."expiresAt" IS NOT NULL
           AND l."expiresAt" > (${nowIso}::timestamptz AT TIME ZONE 'UTC')
          THEN l."expiresAt"
          ELSE NULL
        END
      ) AS "nextExpiresAt"
    FROM "PointAccount" a
    LEFT JOIN "PointLot" l
      ON l."userId" = a."userId"
     AND l."bucket" = 'checkin'
     AND l."availablePoints" > 0
    WHERE a."userId" = ${userId}
    GROUP BY
      a."userId",
      a."balance",
      a."frozenBalance",
      a."generalBalance",
      a."generalFrozen",
      a."checkinBalance",
      a."checkinFrozen",
      a."sandboxBalance",
      a."walletInitializedAt"
  `)

  const account = rows[0]
  if (!account) {
    return {
      balance: 0,
      frozenBalance: 0,
      generalBalance: 0,
      generalFrozen: 0,
      checkinBalance: 0,
      checkinFrozen: 0,
      expiringSoonPoints: 0,
      nextExpiresAt: null,
      pendingExpiredPoints: 0,
      sandboxBalance: 0,
    }
  }
  if (!account.walletInitializedAt) {
    return {
      balance: account.balance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.balance,
      generalFrozen: account.frozenBalance,
      checkinBalance: 0,
      checkinFrozen: 0,
      expiringSoonPoints: 0,
      nextExpiresAt: null,
      pendingExpiredPoints: 0,
      sandboxBalance: account.sandboxBalance,
    }
  }

  const expiredSum = Math.max(0, Number(account.expiredSum ?? 0n))
  const expiringSoonPoints = Math.max(0, Number(account.expiringSoonSum ?? 0n))
  const pendingExpiredPoints = Math.min(account.checkinBalance, expiredSum)
  const checkinBalance = Math.max(0, account.checkinBalance - pendingExpiredPoints)

  // Note: Prisma returns `TIMESTAMP(3)` values parsed as UTC Date objects via `$queryRaw`.
  const nextExpiresAt = account.nextExpiresAt ? account.nextExpiresAt.toISOString() : null

  return {
    balance: account.generalBalance + checkinBalance,
    frozenBalance: account.frozenBalance,
    generalBalance: account.generalBalance,
    generalFrozen: account.generalFrozen,
    checkinBalance,
    checkinFrozen: account.checkinFrozen,
    expiringSoonPoints,
    nextExpiresAt,
    pendingExpiredPoints,
    sandboxBalance: account.sandboxBalance,
  }
}

/** Expiring check-in lots breakdown for a user's profile / wallet panel. */
export async function listActiveCheckinLots(
  db: Db,
  userId: number,
  now: Date = new Date(),
  limit = 20,
) {
  const lots = await db.pointLot.findMany({
    where: {
      userId,
      bucket: 'checkin',
      OR: [
        { availablePoints: { gt: 0 }, expiresAt: null },
        { availablePoints: { gt: 0 }, expiresAt: { gt: now } },
        { frozenPoints: { gt: 0 } },
      ],
    },
    select: {
      id: true,
      originKind: true,
      availablePoints: true,
      frozenPoints: true,
      expiresAt: true,
      graceApplied: true,
      createdAt: true,
    },
    orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    take: limit,
  })
  const nowMs = now.getTime()
  return lots.map(lot => {
    // Expired-but-partially-frozen lots remain visible for their frozenPoints, while
    // their pending-expired availablePoints MUST display as 0 so lot details agree with summary (P2-R2-02).
    const isExpired = lot.expiresAt != null && lot.expiresAt.getTime() <= nowMs
    return {
      id: lot.id,
      origin: lot.originKind,
      availablePoints: isExpired ? 0 : lot.availablePoints,
      frozenPoints: lot.frozenPoints,
      expiresAt: lot.expiresAt ? lot.expiresAt.toISOString() : null,
      graceApplied: lot.graceApplied,
      createdAt: lot.createdAt.toISOString(),
    }
  })
}
