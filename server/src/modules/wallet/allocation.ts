import type { Prisma } from '@prisma/client'
import { pointBalanceConflict } from '../../lib/httpError.js'
import type { LotFilter, PointBucket, WalletOriginKind } from './types.js'

type Tx = Prisma.TransactionClient

export type Movement = {
  lotId: number
  availableDelta: number
  frozenDelta: number
  consumedDelta: number
  expiredDelta?: number
  reclassifiedDelta?: number
  parentAllocationId?: number | null
}

export type Pick = {
  lotId: number
  points: number
  bucket: PointBucket
  originKind: WalletOriginKind
}

/**
 * Default consumption priority inside the general bucket when no explicit origin or
 * source filter is supplied: preserve cash-refundable recharge lots last and merchant
 * settlement lots behind non-refundable grants.
 */
const GENERAL_ORIGIN_PRIORITY: Record<string, number> = {
  reward: 0,
  admin_adjustment: 1,
  legacy_unknown: 2,
  merchant_settlement: 3,
  recharge: 4,
}

function compareCheckinFefo(
  a: { id: number; expiresAt: Date | null },
  b: { id: number; expiresAt: Date | null },
): number {
  const aTime = a.expiresAt ? a.expiresAt.getTime() : Number.POSITIVE_INFINITY
  const bTime = b.expiresAt ? b.expiresAt.getTime() : Number.POSITIVE_INFINITY
  if (aTime !== bTime) return aTime - bTime
  return a.id - b.id
}

function compareGeneralOrder(
  a: { id: number; originKind: string },
  b: { id: number; originKind: string },
  useOriginPriority: boolean,
): number {
  if (useOriginPriority) {
    const aRank = GENERAL_ORIGIN_PRIORITY[a.originKind] ?? 99
    const bRank = GENERAL_ORIGIN_PRIORITY[b.originKind] ?? 99
    if (aRank !== bRank) return aRank - bRank
  }
  return a.id - b.id
}

/**
 * Deterministic lot picking under the caller's PointAccount lock:
 *   1. Hard filters: onlySourceOperationIds, buckets, origins, legacyOnly, unexpired (when availablePoints + now).
 *   2. Priority: preferSourceOperationIds > bucket/origin policy (checkin: FEFO; general: non-recharge first) > id ASC.
 */
export async function pickLots(
  tx: Tx,
  userId: number,
  amount: number,
  field: 'availablePoints' | 'frozenPoints',
  filter: LotFilter & { legacyOnly?: boolean; now?: Date } = {},
  allowPartial = false,
): Promise<Pick[]> {
  if (amount === 0) return []
  const lots = await tx.pointLot.findMany({
    where: {
      userId,
      [field]: { gt: 0 },
      ...(filter.buckets ? { bucket: { in: filter.buckets } } : {}),
      ...(filter.origins ? { originKind: { in: filter.origins } } : {}),
      ...(filter.onlySourceOperationIds ? { sourceOperationId: { in: filter.onlySourceOperationIds } } : {}),
      ...(filter.legacyOnly ? { sourceOperation: { kind: 'legacy_init' } } : {}),
      ...(field === 'availablePoints' && filter.now
        ? { OR: [{ expiresAt: null }, { expiresAt: { gt: filter.now } }] }
        : {}),
    },
    select: {
      id: true,
      bucket: true,
      originKind: true,
      expiresAt: true,
      sourceOperationId: true,
      availablePoints: true,
      frozenPoints: true,
    },
    orderBy: { id: 'asc' },
  })

  const preferred = new Set(filter.preferSourceOperationIds ?? [])
  const hasExplicitOriginOrSource =
    Boolean(filter.origins?.length) || Boolean(filter.onlySourceOperationIds?.length)
  const useGeneralOriginPriority =
    field === 'availablePoints'
    && filter.preferGeneralNonRecharge !== false
    && !hasExplicitOriginOrSource

  lots.sort((a, b) => {
    const prefDiff = Number(preferred.has(b.sourceOperationId)) - Number(preferred.has(a.sourceOperationId))
    if (prefDiff !== 0) return prefDiff

    // If both lots are check-in lots, apply FEFO (earliest expiry first, NULLS LAST).
    if (a.bucket === 'checkin' && b.bucket === 'checkin') {
      return compareCheckinFefo(a, b)
    }
    // If both lots are general lots, apply origin priority (or id ASC when explicitly constrained).
    if (a.bucket === 'general' && b.bucket === 'general') {
      return compareGeneralOrder(a, b, useGeneralOriginPriority)
    }
    // Mixed buckets without explicit split/order: keep deterministic order (general before checkin).
    if (a.bucket !== b.bucket) {
      return a.bucket === 'general' ? -1 : 1
    }
    return a.id - b.id
  })

  const picks: Pick[] = []
  let left = amount
  for (const lot of lots) {
    if (left === 0) break
    const take = Math.min(left, lot[field])
    picks.push({
      lotId: lot.id,
      points: take,
      bucket: lot.bucket as PointBucket,
      originKind: lot.originKind as WalletOriginKind,
    })
    left -= take
  }
  if (left > 0 && !allowPartial) {
    // The account row already accepted the change, so missing lot cover is a
    // projection mismatch, not an ordinary "insufficient points" case.
    throw pointBalanceConflict('积分来源记录与余额不一致，请联系管理员')
  }
  return picks
}

export async function availableInLots(
  tx: Tx,
  userId: number,
  filter: LotFilter & { now?: Date } = {},
): Promise<number> {
  const result = await tx.pointLot.aggregate({
    where: {
      userId,
      availablePoints: { gt: 0 },
      ...(filter.buckets ? { bucket: { in: filter.buckets } } : {}),
      ...(filter.origins ? { originKind: { in: filter.origins } } : {}),
      ...(filter.onlySourceOperationIds ? { sourceOperationId: { in: filter.onlySourceOperationIds } } : {}),
      ...(filter.now ? { OR: [{ expiresAt: null }, { expiresAt: { gt: filter.now } }] } : {}),
    },
    _sum: { availablePoints: true },
  })
  return result._sum.availablePoints ?? 0
}

export type OutstandingAllocation = {
  allocationId: number
  lotId: number
  points: number
  bucket: PointBucket
  originKind: WalletOriginKind
  expiresAt: Date | null
  graceApplied: boolean
  originLotId: number | null
}

/**
 * What is still outstanding on an operation's allocations: frozen points of a
 * reserve not yet captured/released, or consumed points of a spend/capture not
 * yet refunded. Children carry the opposite sign of the parent delta.
 */
export async function outstandingAllocations(
  tx: Tx,
  operationId: number,
  field: 'frozenDelta' | 'consumedDelta',
): Promise<OutstandingAllocation[]> {
  const rows = await tx.walletAllocation.findMany({
    where: { operationId, [field]: { gt: 0 } },
    select: {
      id: true,
      lotId: true,
      [field]: true,
      lot: {
        select: {
          bucket: true,
          originKind: true,
          expiresAt: true,
          graceApplied: true,
          originLotId: true,
        },
      },
      children: { select: { [field]: true } },
    },
    orderBy: { id: 'asc' },
  }) as unknown as Array<
    {
      id: number
      lotId: number
      lot: {
        bucket: string
        originKind: string
        expiresAt: Date | null
        graceApplied: boolean
        originLotId: number | null
      }
      children: Array<Record<string, number>>
    } & Record<string, number>
  >
  return rows
    .map(row => ({
      allocationId: row.id,
      lotId: row.lotId,
      points: row[field] + row.children.reduce((sum, child) => sum + child[field], 0),
      bucket: row.lot.bucket as PointBucket,
      originKind: row.lot.originKind as WalletOriginKind,
      expiresAt: row.lot.expiresAt,
      graceApplied: row.lot.graceApplied,
      originLotId: row.lot.originLotId,
    }))
    .filter(row => row.points > 0)
}

export async function applyMovements(tx: Tx, movements: Movement[]) {
  for (const m of movements) {
    // PointLot CHECK enforces non-negative states and issued = sum of all 5 states.
    await tx.$executeRaw`
      UPDATE "PointLot"
      SET "availablePoints" = "availablePoints" + ${m.availableDelta},
          "frozenPoints" = "frozenPoints" + ${m.frozenDelta},
          "consumedPoints" = "consumedPoints" + ${m.consumedDelta},
          "expiredPoints" = "expiredPoints" + ${m.expiredDelta ?? 0},
          "reclassifiedPoints" = "reclassifiedPoints" + ${m.reclassifiedDelta ?? 0}
      WHERE "id" = ${m.lotId}`
  }
}
