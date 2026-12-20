import { lockCsBillingMerchant, readDbClockTimestamp } from '../../lib/csLocks.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { advanceMerchantLifecycleInTx } from './lifecycle.js'

const BATCH_SIZE = 200

/**
 * Periodic batch advancement of customer service entitlements & period groups
 * (tasks.md §4.2, design.md §5):
 * - Seamlessly promotes due `scheduled -> active` entitlements.
 * - Expires overdue `active` entitlements (forfeiting remaining replies if > 0)
 *   and anchors `PeriodGroup -> grace/closed` strictly to original `endsAt`.
 * - Closes overdue `grace` groups once `graceCloseAt <= dbNow`.
 */
export async function runCsEntitlementLifecycleBatch(nowOverride?: Date): Promise<{
  processedMerchants: number
  transitions: number
}> {
  const dbNow = nowOverride ?? (await readDbClockTimestamp(prisma))

  const candidates = await prisma.$queryRaw<Array<{ merchantId: number }>>`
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
    ORDER BY "merchantId" ASC
    LIMIT ${BATCH_SIZE}
  `

  if (candidates.length === 0) {
    return { processedMerchants: 0, transitions: 0 }
  }

  let transitions = 0
  for (const row of candidates) {
    const result = await prisma.$transaction(async (tx) => {
      await lockCsBillingMerchant(tx, row.merchantId)
      const txNow = nowOverride ?? (await readDbClockTimestamp(tx))
      return advanceMerchantLifecycleInTx(tx, row.merchantId, txNow)
    })
    transitions += result.transitionedCount
  }

  return {
    processedMerchants: candidates.length,
    transitions,
  }
}

const cron = defineLeasedCron({
  name: 'cs-entitlement-lifecycle',
  intervalMs: 60_000,
  run: async () => {
    const result = await runCsEntitlementLifecycleBatch()
    if (result.transitions > 0) {
      logger.info(result, 'cs-entitlement-lifecycle advanced entitlements')
    }
  },
})

export function startCsEntitlementLifecycleCron() {
  cron.start()
}

export function stopCsEntitlementLifecycleCron() {
  cron.stop()
}
