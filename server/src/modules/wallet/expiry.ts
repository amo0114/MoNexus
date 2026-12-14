import client from 'prom-client'
import { prisma } from '../../lib/prisma.js'
import { registry } from '../../lib/metrics.js'
import { logger } from '../../lib/logger.js'
import { dbClockTimestamp, lockAccount, settleExpiredLotsInTx } from './commands.js'

const DEFAULT_BATCH_SIZE = 100

export const checkinExpiryRunsTotal = new client.Counter({
  name: 'monexus_checkin_expiry_runs_total',
  help: 'Check-in points expiry cron runs by outcome',
  labelNames: ['status'] as const,
  registers: [registry],
})

export const checkinExpiryLotsTotal = new client.Counter({
  name: 'monexus_checkin_expiry_lots_total',
  help: 'Total check-in point lots expired by background sweep',
  registers: [registry],
})

export const checkinExpiryPointsTotal = new client.Counter({
  name: 'monexus_checkin_expiry_points_total',
  help: 'Total check-in points expired by background sweep',
  registers: [registry],
})

export const checkinExpiryFailuresTotal = new client.Counter({
  name: 'monexus_checkin_expiry_failures_total',
  help: 'Total per-user check-in expiry settlement failures isolated during sweep',
  registers: [registry],
})

export interface CheckinExpiryBatchResult {
  usersProcessed: number
  lotsExpired: number
  pointsExpired: number
  failedUsers: Array<{ userId: number; error: string }>
  hasMore: boolean
}

/**
 * Background check-in point expiry sweep.
 *
 * Lock & fault-isolation discipline (P1-07):
 *   1. Read-only cursor scan (NO locks) using `PointLot_checkin_expiry_scan_idx`.
 *   2. Per candidate user in ascending `userId` order, open a short transaction,
 *      lock `PointAccount FOR UPDATE`, re-check expired lots using post-lock
 *      `clock_timestamp()`, and settle `available -> expired`.
 *   3. Errors on any single user are isolated, logged, counted, and recorded in
 *      `failedUsers`; the cursor advances past poison accounts so healthy users
 *      are never starved.
 *   Never locks `PointLot` before `PointAccount`.
 */
export async function runCheckinExpiryBatch(options?: {
  batchSize?: number
  now?: Date
}): Promise<CheckinExpiryBatchResult> {
  const batchSize = Math.max(1, Math.min(500, Math.trunc(options?.batchSize ?? DEFAULT_BATCH_SIZE)))
  const maxScanned = batchSize * 3
  const scanNow = options?.now ?? new Date()

  let lotsExpired = 0
  let pointsExpired = 0
  let usersProcessed = 0
  let usersScanned = 0
  let cursorUserId = 0
  let hasMore = false
  const failedUsers: Array<{ userId: number; error: string }> = []

  try {
    while (usersProcessed < batchSize && usersScanned < maxScanned) {
      const remainingToScan = Math.min(batchSize, maxScanned - usersScanned)
      const candidates = await prisma.pointLot.findMany({
        where: {
          bucket: 'checkin',
          availablePoints: { gt: 0 },
          expiresAt: { lte: scanNow },
          userId: { gt: cursorUserId },
        },
        distinct: ['userId'],
        select: { userId: true },
        orderBy: { userId: 'asc' },
        take: remainingToScan + 1,
      })

      if (candidates.length === 0) {
        hasMore = false
        break
      }

      const pageHasMore = candidates.length > remainingToScan
      const userIds = candidates.slice(0, remainingToScan).map(row => row.userId)
      hasMore = pageHasMore

      for (const userId of userIds) {
        cursorUserId = userId
        usersScanned += 1
        try {
          const settled = await prisma.$transaction(async tx => {
            await lockAccount(tx, userId)
            const txNow = options?.now ?? (await dbClockTimestamp(tx))
            return settleExpiredLotsInTx(tx, userId, txNow)
          })
          usersProcessed += 1
          lotsExpired += settled.lotsExpired
          pointsExpired += settled.pointsExpired
        } catch (userErr) {
          const msg = userErr instanceof Error ? userErr.message : String(userErr)
          failedUsers.push({ userId, error: msg })
          checkinExpiryFailuresTotal.inc()
          logger.error({ err: userErr, userId }, 'check-in points expiry failed for user; isolated and continuing')
        }
        if (usersProcessed >= batchSize || usersScanned >= maxScanned) {
          hasMore = true
          break
        }
      }

      if (!pageHasMore) break
    }

    checkinExpiryRunsTotal.inc({ status: failedUsers.length > 0 ? 'partial' : 'ok' })
    if (lotsExpired > 0) checkinExpiryLotsTotal.inc(lotsExpired)
    if (pointsExpired > 0) checkinExpiryPointsTotal.inc(pointsExpired)

    return { usersProcessed, lotsExpired, pointsExpired, failedUsers, hasMore }
  } catch (err) {
    checkinExpiryRunsTotal.inc({ status: 'error' })
    logger.error({ err }, 'check-in points expiry batch failed')
    throw err
  }
}

/** Read-only backlog summary for Prometheus gauges and admin monitoring. */
export async function getCheckinExpiryBacklog(now: Date = new Date()): Promise<{
  lots: number
  points: number
  oldestExpiresAt: Date | null
}> {
  const agg = await prisma.pointLot.aggregate({
    where: {
      bucket: 'checkin',
      availablePoints: { gt: 0 },
      expiresAt: { lte: now },
    },
    _count: { id: true },
    _sum: { availablePoints: true },
    _min: { expiresAt: true },
  })
  return {
    lots: agg._count.id,
    points: agg._sum.availablePoints ?? 0,
    oldestExpiresAt: agg._min.expiresAt ?? null,
  }
}
