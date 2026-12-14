import type { Prisma } from '@prisma/client'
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

/**
 * Read-side effective dual-bucket summary with lazy expiry deduction.
 * - Uninitialized accounts (`walletInitializedAt === null`, e.g. legacy rows / test fixtures)
 *   treat their entire balance/frozenBalance as `general`.
 * - Accounts with `checkinBalance === 0` skip the PointLot scan entirely.
 */
export async function getEffectiveWalletSummary(
  db: Db,
  userId: number,
  now: Date = new Date(),
): Promise<EffectiveWalletSummary> {
  const account = await db.pointAccount.findUnique({
    where: { userId },
    select: {
      balance: true,
      frozenBalance: true,
      generalBalance: true,
      generalFrozen: true,
      checkinBalance: true,
      checkinFrozen: true,
      sandboxBalance: true,
      walletInitializedAt: true,
    },
  })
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
  if (account.checkinBalance <= 0) {
    return {
      balance: account.generalBalance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.generalBalance,
      generalFrozen: account.generalFrozen,
      checkinBalance: 0,
      checkinFrozen: account.checkinFrozen,
      expiringSoonPoints: 0,
      nextExpiresAt: null,
      pendingExpiredPoints: 0,
      sandboxBalance: account.sandboxBalance,
    }
  }

  const soonCutoff = computeExpiringSoonCutoffUtc(now)
  const nowMs = now.getTime()
  const soonCutoffMs = soonCutoff.getTime()
  const activeLots = await db.pointLot.findMany({
    where: {
      userId,
      bucket: 'checkin',
      availablePoints: { gt: 0 },
    },
    select: {
      availablePoints: true,
      expiresAt: true,
    },
  })

  let expiredSum = 0
  let expiringSoonSum = 0
  let nextExpiresMs = Number.POSITIVE_INFINITY
  for (const lot of activeLots) {
    if (!lot.expiresAt) continue
    const expMs = lot.expiresAt.getTime()
    if (expMs <= nowMs) {
      expiredSum += lot.availablePoints
    } else {
      if (expMs < nextExpiresMs) nextExpiresMs = expMs
      if (expMs <= soonCutoffMs) {
        expiringSoonSum += lot.availablePoints
      }
    }
  }

  const pendingExpiredPoints = Math.min(account.checkinBalance, expiredSum)
  const checkinBalance = Math.max(0, account.checkinBalance - pendingExpiredPoints)
  return {
    balance: account.generalBalance + checkinBalance,
    frozenBalance: account.frozenBalance,
    generalBalance: account.generalBalance,
    generalFrozen: account.generalFrozen,
    checkinBalance,
    checkinFrozen: account.checkinFrozen,
    expiringSoonPoints: expiringSoonSum,
    nextExpiresAt: Number.isFinite(nextExpiresMs) ? new Date(nextExpiresMs).toISOString() : null,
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
      availablePoints: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: {
      id: true,
      originKind: true,
      availablePoints: true,
      expiresAt: true,
      graceApplied: true,
      createdAt: true,
    },
    orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    take: limit,
  })
  return lots.map(lot => ({
    id: lot.id,
    origin: lot.originKind,
    availablePoints: lot.availablePoints,
    expiresAt: lot.expiresAt ? lot.expiresAt.toISOString() : null,
    graceApplied: lot.graceApplied,
    createdAt: lot.createdAt.toISOString(),
  }))
}
