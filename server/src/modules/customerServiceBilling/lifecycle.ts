import type { CustomerServiceEntitlement, CustomerServicePeriodGroup, Prisma } from '@prisma/client'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { HttpError } from '../../lib/httpError.js'
import { CS_GRACE_WINDOW_MS } from './readEntitlement.js'

export const DAY_MS = 24 * 60 * 60 * 1000

export type BillingTx = Prisma.TransactionClient

export interface MerchantLifecycleState {
  activeGroup: CustomerServicePeriodGroup | null
  activeEntitlement: CustomerServiceEntitlement | null
  scheduledEntitlement: CustomerServiceEntitlement | null
  transitionedCount: number
  /** Authoritative post-Slot-7-lock DB timestamp used for all transitions. */
  dbNow: Date
}

/**
 * Unified write-side lifecycle advancement for one merchant (design.md §3.1).
 *
 * Caller MUST hold Slot 6 (`lockCsBillingMerchant(tx, merchantId)`).
 * Locks Slot 7 (`CustomerServicePeriodGroup` then `CustomerServiceEntitlement`
 * `ORDER BY id ASC FOR UPDATE`) and advances arbitrarily many overdue transitions:
 * - Natural expiry (`dbNow >= endsAt`, including `dbNow === endsAt`) releases the
 *   `active` partial-unique slot BEFORE promoting a due `scheduled` entitlement.
 * - Multi-period Cron delay (past both A and B) loops until the true live state
 *   is reached, anchoring natural expiry strictly to the final original `endsAt`
 *   (and closing immediately if `dbNow >= endsAt + 7d`).
 * - Never writes a zero-delta `expire_forfeit` ledger row when `remainingReplies === 0`.
 * - Closes overdue `grace` period groups whose `graceCloseAt <= dbNow`.
 */
export async function advanceMerchantLifecycleInTx(
  tx: BillingTx,
  merchantId: number,
  dbNowOverride?: Date,
  targetEntitlementId?: number,
): Promise<MerchantLifecycleState> {
  let transitionedCount = 0

  // Lock all non-closed period groups for this merchant in id ASC order (Slot 7).
  await tx.$queryRaw`
    SELECT "id" FROM "CustomerServicePeriodGroup"
    WHERE "merchantId" = ${merchantId} AND "status" IN ('active', 'grace')
    ORDER BY "id" ASC
    FOR UPDATE
  `
  // Lock all non-terminal entitlements (plus optional historical target entitlement)
  // in ONE atomic id ASC query (Slot 7) BEFORE reading `clock_timestamp()` (`P1-08`).
  if (targetEntitlementId !== undefined) {
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "merchantId" = ${merchantId}
        AND ("status" IN ('active', 'scheduled') OR "id" = ${targetEntitlementId})
      ORDER BY "id" ASC
      FOR UPDATE
    `
  } else {
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "merchantId" = ${merchantId} AND "status" IN ('active', 'scheduled')
      ORDER BY "id" ASC
      FOR UPDATE
    `
  }

  // Single authoritative post-Slot-7-lock DB clock read (`P1-08`).
  const dbNow = dbNowOverride ?? (await readDbClockTimestamp(tx))

  // 1. Close any existing `grace` groups whose graceCloseAt <= dbNow.
  const overdueGrace = await tx.customerServicePeriodGroup.findMany({
    where: {
      merchantId,
      status: 'grace',
      graceCloseAt: { lte: dbNow },
    },
    orderBy: { id: 'asc' },
  })
  for (const g of overdueGrace) {
    await tx.customerServicePeriodGroup.update({
      where: { id: g.id },
      data: { status: 'closed' },
    })
    transitionedCount += 1
  }

  // 2. Advance active PeriodGroup & active/scheduled entitlements iteratively.
  let activeGroup = await tx.customerServicePeriodGroup.findFirst({
    where: { merchantId, status: 'active' },
    orderBy: { id: 'asc' },
  })

  if (!activeGroup) {
    return {
      activeGroup: null,
      activeEntitlement: null,
      scheduledEntitlement: null,
      transitionedCount,
      dbNow,
    }
  }

  // Guard loop bound (at most 1 active + 1 scheduled -> <= 4 iterations, defensive cap 10).
  for (let iter = 0; iter < 10; iter += 1) {
    const liveEntitlements = await tx.customerServiceEntitlement.findMany({
      where: {
        merchantId,
        periodGroupId: activeGroup.id,
        status: { in: ['active', 'scheduled'] },
      },
      orderBy: { id: 'asc' },
    })

    const active = liveEntitlements.find((e) => e.status === 'active') ?? null
    const scheduled = liveEntitlements.find((e) => e.status === 'scheduled') ?? null

    if (active) {
      const trialExhausted = active.planType === 'trial' && active.remainingReplies <= 0
      const naturallyExpired = dbNow.getTime() >= active.endsAt.getTime()

      if (!trialExhausted && !naturallyExpired) {
        return {
          activeGroup,
          activeEntitlement: active,
          scheduledEntitlement: scheduled,
          transitionedCount,
          dbNow,
        }
      }

      const forfeit = active.remainingReplies
      const endReason = trialExhausted && !naturallyExpired ? 'trial_quota_exhausted' : 'expired_natural'
      const endedAt = endReason === 'trial_quota_exhausted' ? (active.endedAt ?? dbNow) : active.endsAt

      // Release the `active` partial-unique slot BEFORE promoting any `scheduled` row.
      await tx.customerServiceEntitlement.update({
        where: { id: active.id },
        data: {
          status: 'expired',
          endedAt,
          endReason,
          forfeitedReplies: active.forfeitedReplies + forfeit,
          remainingReplies: 0,
          version: { increment: 1 },
        },
      })
      if (forfeit > 0) {
        await tx.customerServiceQuotaLedger.create({
          data: {
            merchantId,
            entitlementId: active.id,
            kind: 'expire_forfeit',
            delta: -forfeit,
            remainingAfter: 0,
            createdAt: dbNow,
          },
        })
      }
      transitionedCount += 1

      if (scheduled && dbNow.getTime() >= scheduled.startsAt.getTime()) {
        await tx.customerServiceEntitlement.update({
          where: { id: scheduled.id },
          data: {
            status: 'active',
            version: { increment: 1 },
          },
        })
        transitionedCount += 1
        // Continue loop: if dbNow >= scheduled.endsAt as well, B will also expire cleanly.
        continue
      }

      if (!scheduled) {
        const serviceEndedAt = endedAt
        const graceCloseAt = new Date(serviceEndedAt.getTime() + CS_GRACE_WINDOW_MS)
        const nextGroupStatus = dbNow.getTime() >= graceCloseAt.getTime() ? 'closed' : 'grace'
        await tx.customerServicePeriodGroup.update({
          where: { id: activeGroup.id },
          data: {
            status: nextGroupStatus,
            serviceEndedAt,
            graceCloseAt,
          },
        })
        transitionedCount += 1
        return {
          activeGroup: null,
          activeEntitlement: null,
          scheduledEntitlement: null,
          transitionedCount,
          dbNow,
        }
      }

      // Edge case: scheduled exists with startsAt > dbNow (e.g., future-dated); loop ends safely.
      return {
        activeGroup,
        activeEntitlement: null,
        scheduledEntitlement: scheduled,
        transitionedCount,
        dbNow,
      }
    }

    // No `active` entitlement in this active PeriodGroup.
    if (scheduled && dbNow.getTime() >= scheduled.startsAt.getTime()) {
      await tx.customerServiceEntitlement.update({
        where: { id: scheduled.id },
        data: {
          status: 'active',
          version: { increment: 1 },
        },
      })
      transitionedCount += 1
      continue
    }

    if (!scheduled) {
      // Orphaned `active` PeriodGroup with no active/scheduled entitlements: anchor to latest ended entitlement.
      const allGroupEnts = await tx.customerServiceEntitlement.findMany({
        where: { periodGroupId: activeGroup.id },
        orderBy: { id: 'asc' },
        select: { endsAt: true, endedAt: true },
      })
      let anchor: Date | null = null
      for (const e of allGroupEnts) {
        const candidate = e.endedAt && e.endedAt.getTime() < e.endsAt.getTime() ? e.endedAt : e.endsAt
        if (!anchor || candidate.getTime() > anchor.getTime()) {
          anchor = candidate
        }
      }
      const serviceEndedAt = anchor ?? dbNow
      const graceCloseAt = new Date(serviceEndedAt.getTime() + CS_GRACE_WINDOW_MS)
      const nextGroupStatus = dbNow.getTime() >= graceCloseAt.getTime() ? 'closed' : 'grace'
      await tx.customerServicePeriodGroup.update({
        where: { id: activeGroup.id },
        data: {
          status: nextGroupStatus,
          serviceEndedAt,
          graceCloseAt,
        },
      })
      transitionedCount += 1
      return {
        activeGroup: null,
        activeEntitlement: null,
        scheduledEntitlement: null,
        transitionedCount,
        dbNow,
      }
    }

    return {
      activeGroup,
      activeEntitlement: null,
      scheduledEntitlement: scheduled,
      transitionedCount,
      dbNow,
    }
  }

  // Fallback re-read after loop cap.
  activeGroup = await tx.customerServicePeriodGroup.findFirst({
    where: { merchantId, status: 'active' },
    orderBy: { id: 'asc' },
  })
  if (!activeGroup) {
    return { activeGroup: null, activeEntitlement: null, scheduledEntitlement: null, transitionedCount, dbNow }
  }
  const finalEnts = await tx.customerServiceEntitlement.findMany({
    where: { merchantId, periodGroupId: activeGroup.id, status: { in: ['active', 'scheduled'] } },
    orderBy: { id: 'asc' },
  })
  return {
    activeGroup,
    activeEntitlement: finalEnts.find((e) => e.status === 'active') ?? null,
    scheduledEntitlement: finalEnts.find((e) => e.status === 'scheduled') ?? null,
    transitionedCount,
    dbNow,
  }
}

export interface ConsumePaidReplyQuotaInput {
  merchantId: number
  entitlementId: number
  aiTaskId: number
  channel: 'pre_sales' | 'after_sales'
  conversationRef: string
  dbNow: Date
}

export interface ConsumePaidReplyQuotaResult {
  ledgerId: number
  entitlementId: number
  periodGroupId: number
  planType: 'trial' | 'paid'
  beforeRemaining: number
  afterRemaining: number
  totalReplies: number
  trialExhaustedToGrace: boolean
}

/**
 * Transactional quota consumption contract exported for M3b checkpoint ③
 * (tasks.md §4.2, design.md §3.1 & §3.3).
 *
 * Lock order: Slot 7 (`PeriodGroup FOR UPDATE` -> `Entitlement FOR UPDATE`),
 * NEVER locks any other conversation rows when a trial hits 0 and enters grace.
 * - `paid` reaching 0 remains `active` until `endsAt` and NEVER activates `scheduled`.
 * - `trial` reaching 0 synchronously transitions `trial -> expired (trial_quota_exhausted)`
 *   and `PeriodGroup -> grace (serviceEndedAt = dbNow, graceCloseAt = dbNow + 7d)`.
 * - Enforces strict `dbNow < endsAt` (`dbNow === endsAt` is already expired).
 */
export async function consumePaidReplyQuotaInTx(
  tx: BillingTx,
  input: ConsumePaidReplyQuotaInput,
): Promise<ConsumePaidReplyQuotaResult> {
  const entitlementMeta = await tx.customerServiceEntitlement.findUnique({
    where: { id: input.entitlementId },
    select: { id: true, merchantId: true, periodGroupId: true },
  })
  if (!entitlementMeta || entitlementMeta.merchantId !== input.merchantId) {
    throw new HttpError(409, 'CS_QUOTA_EXHAUSTED', '服务期权益不存在或已失效')
  }

  // Slot 7 strictly monotonic: PeriodGroup BEFORE Entitlement.
  await tx.$queryRaw`
    SELECT "id" FROM "CustomerServicePeriodGroup"
    WHERE "id" = ${entitlementMeta.periodGroupId}
    FOR UPDATE
  `
  await tx.$queryRaw`
    SELECT "id" FROM "CustomerServiceEntitlement"
    WHERE "id" = ${input.entitlementId}
    FOR UPDATE
  `

  const [group, entitlement] = await Promise.all([
    tx.customerServicePeriodGroup.findUnique({ where: { id: entitlementMeta.periodGroupId } }),
    tx.customerServiceEntitlement.findUnique({ where: { id: input.entitlementId } }),
  ])

  if (
    !group
    || group.status !== 'active'
    || !entitlement
    || entitlement.merchantId !== input.merchantId
    || entitlement.status !== 'active'
    || input.dbNow.getTime() >= entitlement.endsAt.getTime()
    || entitlement.remainingReplies < 1
  ) {
    throw new HttpError(409, 'CS_QUOTA_EXHAUSTED', '有效 AI 回复额度已耗尽或服务期已结束')
  }

  const beforeRemaining = entitlement.remainingReplies
  const afterRemaining = beforeRemaining - 1
  const totalReplies = entitlement.includedReplies + entitlement.bonusReplies
  const trialExhaustedToGrace = entitlement.planType === 'trial' && afterRemaining === 0

  if (trialExhaustedToGrace) {
    await tx.customerServiceEntitlement.update({
      where: { id: entitlement.id },
      data: {
        usedReplies: entitlement.usedReplies + 1,
        remainingReplies: 0,
        status: 'expired',
        endedAt: input.dbNow,
        endReason: 'trial_quota_exhausted',
        version: { increment: 1 },
      },
    })
    await tx.customerServicePeriodGroup.update({
      where: { id: group.id },
      data: {
        status: 'grace',
        serviceEndedAt: input.dbNow,
        graceCloseAt: new Date(input.dbNow.getTime() + CS_GRACE_WINDOW_MS),
      },
    })
  } else {
    await tx.customerServiceEntitlement.update({
      where: { id: entitlement.id },
      data: {
        usedReplies: entitlement.usedReplies + 1,
        remainingReplies: afterRemaining,
        version: { increment: 1 },
      },
    })
  }

  const ledger = await tx.customerServiceQuotaLedger.create({
    data: {
      merchantId: input.merchantId,
      entitlementId: entitlement.id,
      kind: 'ai_reply_consume',
      delta: -1,
      remainingAfter: afterRemaining,
      aiTaskId: input.aiTaskId,
      channel: input.channel,
      conversationRef: input.conversationRef,
      createdAt: input.dbNow,
    },
    select: { id: true },
  })

  return {
    ledgerId: ledger.id,
    entitlementId: entitlement.id,
    periodGroupId: group.id,
    planType: entitlement.planType as 'trial' | 'paid',
    beforeRemaining,
    afterRemaining,
    totalReplies,
    trialExhaustedToGrace,
  }
}
