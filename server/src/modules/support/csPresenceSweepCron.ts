import { config } from '../../config/index.js'
import {
  deferFailedShopInRedis,
  isPresenceRedisEnabled,
  sweepDueShopsInRedis,
  type PresenceTimings,
} from '../../lib/csPresence.js'
import { reconcileAndPublishShopPresence } from '../../lib/csPresenceSync.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import {
  csPresenceActiveShops,
  csPresenceEventsTotal,
  csPresenceSweepOldestOverdueSeconds,
} from '../../lib/metrics.js'

const SWEEP_BATCH_LIMIT = 100
const DEFER_FAILED_SHOP_MS = 5_000

export type PresenceSweepBatchResult = {
  skipped: boolean
  dueCount: number
  processedCount: number
  failedCount: number
  totalActiveShops: number
  oldestOverdueSeconds: number
}

/**
 * Multi-instance-safe sweeper batch for expired CS presence leases, un-converged
 * `dirtyKey` retries, and cooldown trailing-edge syncs (`design.md §5.3`).
 */
export async function runCsPresenceExpirySweepBatch(options?: {
  batchLimit?: number
  deferMs?: number
  timings?: Partial<PresenceTimings>
}): Promise<PresenceSweepBatchResult> {
  if (!isPresenceRedisEnabled()) {
    return {
      skipped: true,
      dueCount: 0,
      processedCount: 0,
      failedCount: 0,
      totalActiveShops: 0,
      oldestOverdueSeconds: 0,
    }
  }

  const batchLimit = options?.batchLimit ?? SWEEP_BATCH_LIMIT
  const deferMs = options?.deferMs ?? DEFER_FAILED_SHOP_MS
  const swept = await sweepDueShopsInRedis(batchLimit)
  const oldestOverdueSeconds = Math.max(0, swept.oldestOverdueMs / 1000)

  csPresenceActiveShops.set(swept.totalActiveShops)
  csPresenceSweepOldestOverdueSeconds.set(oldestOverdueSeconds)

  let processedCount = 0
  let failedCount = 0

  for (const merchantId of swept.dueMerchantIds) {
    try {
      const res = await reconcileAndPublishShopPresence(merchantId, {
        trigger: 'presence_expiry_sweep',
        timings: options?.timings,
      })
      if (res.ok) {
        processedCount += 1
      } else {
        failedCount += 1
        if (res.presenceMode !== 'disabled') {
          await deferFailedShopInRedis(merchantId, deferMs, options?.timings).catch(
            (deferErr) => {
              logger.warn({ err: deferErr, merchantId }, 'cs presence defer failed for shop')
            },
          )
        }
      }
    } catch (err) {
      failedCount += 1
      csPresenceEventsTotal.inc({ event: 'sweep_shop', outcome: 'error' })
      logger.warn({ err, merchantId }, 'cs presence sweep failed for shop; deferring retry')
      await deferFailedShopInRedis(merchantId, deferMs, options?.timings).catch(
        (deferErr) => {
          logger.warn({ err: deferErr, merchantId }, 'cs presence defer failed for shop')
        },
      )
    }
  }

  return {
    skipped: false,
    dueCount: swept.dueMerchantIds.length,
    processedCount,
    failedCount,
    totalActiveShops: swept.totalActiveShops,
    oldestOverdueSeconds,
  }
}

const cron = defineLeasedCron({
  name: 'cs_presence_expiry_sweep',
  intervalMs: config.csPresence.sweepIntervalMs,
  run: async () => {
    const res = await runCsPresenceExpirySweepBatch()
    if (!res.skipped && (res.dueCount > 0 || res.failedCount > 0)) {
      logger.info(
        {
          dueCount: res.dueCount,
          processedCount: res.processedCount,
          failedCount: res.failedCount,
          totalActiveShops: res.totalActiveShops,
        },
        'cs presence expiry sweep batch completed',
      )
    }
  },
})

/**
 * Conditionally registers & starts the CronLease sweeper ONLY when Redis is enabled.
 * Zero PG CronLease overhead when `REDIS_ENABLED=false`.
 */
export function startCsPresenceSweepCron() {
  if (!config.redisEnabled) return
  cron.start()
}

export const stopCsPresenceSweepCron = cron.stop
