import type { Prisma } from '@prisma/client'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'

export const CS_GRACE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export type LogicalPeriodGroupStatus = 'active' | 'grace' | 'closed'

export type PeriodGroupRow = {
  id: number
  merchantId: number
  status: string
  serviceEndedAt: Date | null
  graceCloseAt: Date | null
}

export type EntitlementSnapshot = {
  id: number
  merchantId: number
  periodGroupId: number
  purchaseOrderId: number
  planType: string
  status: string
  startsAt: Date
  originalEndsAt: Date
  endsAt: Date
  endedAt: Date | null
  endReason: string | null
  remainingReplies: number
}

export type LogicalPeriodGroupState = {
  periodGroupId: number
  merchantId: number
  storedStatus: string
  logicalStatus: LogicalPeriodGroupStatus
  effectiveServiceEndedAt: Date | null
  effectiveGraceCloseAt: Date | null
  activeEntitlement: EntitlementSnapshot | null
  hasEffectiveActiveService: boolean
  evaluatedAt: Date
}

type DbClient = Prisma.TransactionClient | typeof prisma

function isEntitlementLogicallyActiveAt(entitlement: EntitlementSnapshot, dbNow: Date): boolean {
  const nowMs = dbNow.getTime()
  if (entitlement.status === 'active') {
    if (entitlement.endsAt.getTime() <= nowMs) return false
    if (entitlement.planType === 'trial' && entitlement.remainingReplies <= 0) return false
    return true
  }
  if (entitlement.status === 'scheduled') {
    if (entitlement.startsAt.getTime() > nowMs || entitlement.endsAt.getTime() <= nowMs) return false
    if (entitlement.planType === 'trial' && entitlement.remainingReplies <= 0) return false
    return true
  }
  return false
}

/**
 * Evaluate the real-time logical status of a `CustomerServicePeriodGroup`
 * independent of whether lifecycle crons have run yet (design.md §2.1 & §3.1).
 *
 * Grace anchor rule:
 * - Stored `grace`/`closed` already carries immutable `serviceEndedAt` + `graceCloseAt`.
 * - Stored `active` whose entitlements have naturally expired anchors
 *   `effectiveServiceEndedAt` strictly to the latest original `endsAt` (NEVER late `dbNow`)
 *   and `effectiveGraceCloseAt = effectiveServiceEndedAt + 7 days`.
 * - If `dbNow >= effectiveGraceCloseAt`, logicalStatus is immediately `closed`.
 */
export function evaluateLogicalPeriodGroup(
  group: PeriodGroupRow,
  entitlements: readonly EntitlementSnapshot[],
  dbNow: Date,
): LogicalPeriodGroupState {
  const nowMs = dbNow.getTime()

  if (group.status === 'closed') {
    return {
      periodGroupId: group.id,
      merchantId: group.merchantId,
      storedStatus: group.status,
      logicalStatus: 'closed',
      effectiveServiceEndedAt: group.serviceEndedAt,
      effectiveGraceCloseAt: group.graceCloseAt,
      activeEntitlement: null,
      hasEffectiveActiveService: false,
      evaluatedAt: dbNow,
    }
  }

  if (group.status === 'grace') {
    const graceCloseAt = group.graceCloseAt
      ?? (group.serviceEndedAt ? new Date(group.serviceEndedAt.getTime() + CS_GRACE_WINDOW_MS) : null)
    const isClosed = graceCloseAt != null && nowMs >= graceCloseAt.getTime()
    return {
      periodGroupId: group.id,
      merchantId: group.merchantId,
      storedStatus: group.status,
      logicalStatus: isClosed ? 'closed' : 'grace',
      effectiveServiceEndedAt: group.serviceEndedAt,
      effectiveGraceCloseAt: graceCloseAt,
      activeEntitlement: null,
      hasEffectiveActiveService: false,
      evaluatedAt: dbNow,
    }
  }

  // Stored status === 'active': check for any logically active entitlement (active or due scheduled).
  const activeEntitlement = entitlements.find((e) => isEntitlementLogicallyActiveAt(e, dbNow)) ?? null
  if (activeEntitlement) {
    return {
      periodGroupId: group.id,
      merchantId: group.merchantId,
      storedStatus: group.status,
      logicalStatus: 'active',
      effectiveServiceEndedAt: null,
      effectiveGraceCloseAt: null,
      activeEntitlement,
      hasEffectiveActiveService: true,
      evaluatedAt: dbNow,
    }
  }

  // No logically active entitlement left in this active period group -> logically in grace or closed.
  // Anchor natural expiry strictly to the latest `endsAt` (or explicit `endedAt` if earlier).
  let anchor: Date | null = null
  for (const e of entitlements) {
    const candidate = e.endedAt && e.endedAt.getTime() < e.endsAt.getTime() ? e.endedAt : e.endsAt
    if (!anchor || candidate.getTime() > anchor.getTime()) {
      anchor = candidate
    }
  }
  const effectiveServiceEndedAt = anchor ?? dbNow
  const effectiveGraceCloseAt = new Date(effectiveServiceEndedAt.getTime() + CS_GRACE_WINDOW_MS)
  const logicalStatus: LogicalPeriodGroupStatus = nowMs >= effectiveGraceCloseAt.getTime() ? 'closed' : 'grace'

  return {
    periodGroupId: group.id,
    merchantId: group.merchantId,
    storedStatus: group.status,
    logicalStatus,
    effectiveServiceEndedAt,
    effectiveGraceCloseAt,
    activeEntitlement: null,
    hasEffectiveActiveService: false,
    evaluatedAt: dbNow,
  }
}

const ENTITLEMENT_SELECT = {
  id: true,
  merchantId: true,
  periodGroupId: true,
  purchaseOrderId: true,
  planType: true,
  status: true,
  startsAt: true,
  originalEndsAt: true,
  endsAt: true,
  endedAt: true,
  endReason: true,
  remainingReplies: true,
} satisfies Prisma.CustomerServiceEntitlementSelect

/**
 * Read a merchant's current logically-active service period group (or null).
 * When `lockShare` is true inside a transaction, locks PeriodGroup and Entitlements
 * in slot 7 (`ORDER BY id ASC FOR SHARE`).
 */
export async function readMerchantActiveServicePeriod(
  db: DbClient,
  merchantId: number,
  dbNow?: Date,
  options?: { lockShare?: boolean },
): Promise<LogicalPeriodGroupState | null> {
  if (options?.lockShare) {
    await db.$queryRaw`
      SELECT "id" FROM "CustomerServicePeriodGroup"
      WHERE "merchantId" = ${merchantId} AND "status" = 'active'
      ORDER BY "id" ASC
      FOR SHARE
    `
  }
  const group = await db.customerServicePeriodGroup.findFirst({
    where: { merchantId, status: 'active' },
    orderBy: { id: 'asc' },
    select: { id: true, merchantId: true, status: true, serviceEndedAt: true, graceCloseAt: true },
  })
  if (!group) return null

  if (options?.lockShare) {
    await db.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "periodGroupId" = ${group.id}
      ORDER BY "id" ASC
      FOR SHARE
    `
  }
  const entitlements = await db.customerServiceEntitlement.findMany({
    where: { periodGroupId: group.id },
    orderBy: { id: 'asc' },
    select: ENTITLEMENT_SELECT,
  })
  // Read authoritative clock AFTER acquiring final Slot 7 locks so waiting on locks cannot bypass expiry (P2-02).
  const effectiveNow = dbNow ?? (await readDbClockTimestamp(db))
  const state = evaluateLogicalPeriodGroup(group, entitlements, effectiveNow)
  return state.logicalStatus === 'active' ? state : null
}

/**
 * Read real-time logical state of a specific `CustomerServicePeriodGroup` by id.
 * When `lockShare` is true inside a transaction, locks PeriodGroup then Entitlements
 * (`ORDER BY id ASC FOR SHARE`, slot 7), and reads authoritative `clock_timestamp()`
 * strictly AFTER holding locks when `dbNow` is omitted (P2-02).
 */
export async function readPeriodGroupLogicalState(
  db: DbClient,
  periodGroupId: number,
  dbNow?: Date,
  options?: { lockShare?: boolean },
): Promise<LogicalPeriodGroupState | null> {
  if (options?.lockShare) {
    await db.$queryRaw`
      SELECT "id" FROM "CustomerServicePeriodGroup"
      WHERE "id" = ${periodGroupId}
      FOR SHARE
    `
  }
  const group = await db.customerServicePeriodGroup.findUnique({
    where: { id: periodGroupId },
    select: { id: true, merchantId: true, status: true, serviceEndedAt: true, graceCloseAt: true },
  })
  if (!group) return null

  if (options?.lockShare) {
    await db.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "periodGroupId" = ${group.id}
      ORDER BY "id" ASC
      FOR SHARE
    `
  }
  const entitlements = await db.customerServiceEntitlement.findMany({
    where: { periodGroupId: group.id },
    orderBy: { id: 'asc' },
    select: ENTITLEMENT_SELECT,
  })
  const effectiveNow = dbNow ?? (await readDbClockTimestamp(db))
  return evaluateLogicalPeriodGroup(group, entitlements, effectiveNow)
}

/** Batched read-only logical state lookup for list views and buyer global open-conversation cap. */
export async function readPeriodGroupLogicalStatesBatch(
  db: DbClient,
  periodGroupIds: readonly number[],
  dbNow: Date,
): Promise<Map<number, LogicalPeriodGroupState>> {
  const ids = [...new Set(periodGroupIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const result = new Map<number, LogicalPeriodGroupState>()
  if (ids.length === 0) return result

  const [groups, entitlements] = await Promise.all([
    db.customerServicePeriodGroup.findMany({
      where: { id: { in: ids } },
      select: { id: true, merchantId: true, status: true, serviceEndedAt: true, graceCloseAt: true },
    }),
    db.customerServiceEntitlement.findMany({
      where: { periodGroupId: { in: ids } },
      orderBy: { id: 'asc' },
      select: ENTITLEMENT_SELECT,
    }),
  ])

  const entByGroup = new Map<number, EntitlementSnapshot[]>()
  for (const e of entitlements) {
    const list = entByGroup.get(e.periodGroupId) ?? []
    list.push(e)
    entByGroup.set(e.periodGroupId, list)
  }
  for (const group of groups) {
    result.set(group.id, evaluateLogicalPeriodGroup(group, entByGroup.get(group.id) ?? [], dbNow))
  }
  return result
}
