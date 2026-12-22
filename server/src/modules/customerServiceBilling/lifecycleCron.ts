import { lockCsBillingMerchant, readDbClockTimestamp } from '../../lib/csLocks.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { csEntitlementLifecycleTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { advanceMerchantLifecycleInTx } from './lifecycle.js'

const BATCH_SIZE = 200

/** Round-robin cursor across ticks so a failing low-ID shop never starves later shops (`P2-03`). */
let lastCursorMerchantId = 0

export function resetCsEntitlementLifecycleCursorForTests() {
  lastCursorMerchantId = 0
}

/**
 * Manual recovery / single-shop advancement helper (exported for admin/ops retry).
 */
export async function advanceSingleMerchantLifecycle(merchantId: number, nowOverride?: Date) {
  return prisma.$transaction(async (tx) => {
    await lockCsBillingMerchant(tx, merchantId)
    return advanceMerchantLifecycleInTx(tx, merchantId, nowOverride)
  })
}

async function selectDueMerchantIds(dbNow: Date, afterMerchantId: number, limit: number): Promise<number[]> {
  if (limit <= 0) return []
  const rows = await prisma.$queryRaw<Array<{ merchantId: number }>>`
    SELECT DISTINCT "merchantId"
    FROM (
      SELECT "merchantId"
      FROM "CustomerServiceEntitlement"
      WHERE (
        "status" = 'active'
        AND ("endsAt" <= ${dbNow} OR ("planType" = 'trial' AND "remainingReplies" <= 0))
      )
      OR (
        "status" = 'scheduled'
        AND "startsAt" <= ${dbNow}
      )
      UNION
      SELECT "merchantId"
      FROM "CustomerServicePeriodGroup"
      WHERE "status" = 'grace' AND "graceCloseAt" <= ${dbNow}
    ) AS due
    WHERE "merchantId" > ${afterMerchantId}
    ORDER BY "merchantId" ASC
    LIMIT ${limit}
  `
  return rows.map((r) => r.merchantId)
}

/**
 * Periodic batch advancement of customer service entitlements & period groups
 * (tasks.md §4.2, design.md §5, P2-03):
 * - Per-merchant fault isolation: a failing shop is logged & metered and NEVER
 *   aborts remaining shops in the batch.
 * - Round-robin cursor with wrap-around prevents a poison low `merchantId` from
 *   starving higher `merchantId` shops across ticks.
 * - `advanceMerchantLifecycleInTx` reads `clock_timestamp()` strictly AFTER Slot 7 locks (`P1-08`).
 */
export async function runCsEntitlementLifecycleBatch(
  nowOverride?: Date,
  options: {
    advanceMerchant?: (merchantId: number, nowOverride?: Date) => Promise<{ transitionedCount: number }>
  } = {},
): Promise<{
  processedMerchants: number
  failedMerchants: number
  failedMerchantIds: number[]
  transitions: number
}> {
  const dbNow = nowOverride ?? (await readDbClockTimestamp(prisma))
  const advanceFn = options.advanceMerchant ?? advanceSingleMerchantLifecycle

  const forwardIds = await selectDueMerchantIds(dbNow, lastCursorMerchantId, BATCH_SIZE)
  let candidateIds = forwardIds
  if (forwardIds.length < BATCH_SIZE && lastCursorMerchantId > 0) {
    // Wrap around from 0 up to the remaining batch budget.
    const wrapIds = await selectDueMerchantIds(dbNow, 0, BATCH_SIZE - forwardIds.length)
    const seen = new Set(forwardIds)
    candidateIds = [...forwardIds, ...wrapIds.filter((id) => !seen.has(id))]
  }

  if (candidateIds.length === 0) {
    lastCursorMerchantId = 0
    return { processedMerchants: 0, failedMerchants: 0, failedMerchantIds: [], transitions: 0 }
  }

  let transitions = 0
  let processedMerchants = 0
  const failedMerchantIds: number[] = []

  for (const merchantId of candidateIds) {
    try {
      const result = await advanceFn(merchantId, nowOverride)
      transitions += result.transitionedCount
      processedMerchants += 1
      csEntitlementLifecycleTotal.inc({ outcome: 'succeeded' })
    } catch (err) {
      failedMerchantIds.push(merchantId)
      csEntitlementLifecycleTotal.inc({ outcome: 'failed' })
      logger.error(
        { merchantId, err },
        'cs-entitlement-lifecycle failed for merchant; continuing batch (manual retry: advanceSingleMerchantLifecycle)',
      )
    }
    lastCursorMerchantId = merchantId
  }

  if (candidateIds.length < BATCH_SIZE) {
    // Completed a full sweep; wrap cleanly for the next tick.
    lastCursorMerchantId = 0
  }

  return {
    processedMerchants,
    failedMerchants: failedMerchantIds.length,
    failedMerchantIds,
    transitions,
  }
}

const cron = defineLeasedCron({
  name: 'cs-entitlement-lifecycle',
  intervalMs: 60_000,
  run: async () => {
    const result = await runCsEntitlementLifecycleBatch()
    if (result.transitions > 0 || result.failedMerchants > 0) {
      logger.info(
        {
          processedMerchants: result.processedMerchants,
          failedMerchants: result.failedMerchants,
          transitions: result.transitions,
        },
        'cs-entitlement-lifecycle batch completed',
      )
    }
  },
})

export function startCsEntitlementLifecycleCron() {
  cron.start()
}

export function stopCsEntitlementLifecycleCron() {
  cron.stop()
}
