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

export interface CheckinExpiryBatchResult {
  usersProcessed: number
  lotsExpired: number
  pointsExpired: number
  hasMore: boolean
}

/**
 * Background check-in point expiry sweep.
 *
 * Lock discipline:
 *   1. Read-only candidate scan (NO locks) using `PointLot_checkin_expiry_scan_idx`.
 *   2. Per candidate user in ascending `userId` order, open a short transaction,
 *      lock `PointAccount FOR UPDATE`, re-check expired lots using post-lock
 *      `clock_timestamp()`, and settle `available -> expired`.
 *   Never locks `PointLot` before `PointAccount`.
 */
export async function runCheckinExpiryBatch(options?: {
  batchSize?: number
  now?: Date
}): Promise<CheckinExpiryBatchResult> {
  const batchSize = Math.max(1, Math.min(500, Math.trunc(options?.batchSize ?? DEFAULT_BATCH_SIZE)))
  const scanNow = options?.now ?? new Date()

  try {
    const candidates = await prisma.$queryRaw<Array<{ userId: number }>>`
      SELECT DISTINCT "userId"
      FROM "PointLot"
      WHERE "bucket" = 'checkin'
        AND "availablePoints" > 0
        AND "expiresAt" IS NOT NULL
        AND "expiresAt" <= ${scanNow}
      ORDER BY "userId" ASC
      LIMIT ${batchSize + 1}`

    const hasMore = candidates.length > batchSize
    const userIds = candidates.slice(0, batchSize).map(row => row.userId)

    let lotsExpired = 0
    let pointsExpired = 0
    let usersProcessed = 0

    for (const userId of userIds) {
      const settled = await prisma.$transaction(async tx => {
        await lockAccount(tx, userId)
        const txNow = options?.now ?? (await dbClockTimestamp(tx))
        return settleExpiredLotsInTx(tx, userId, txNow)
      })
      usersProcessed += 1
      lotsExpired += settled.lotsExpired
      pointsExpired += settled.pointsExpired
    }

    checkinExpiryRunsTotal.inc({ status: 'ok' })
    if (lotsExpired > 0) checkinExpiryLotsTotal.inc(lotsExpired)
    if (pointsExpired > 0) checkinExpiryPointsTotal.inc(pointsExpired)

    return { usersProcessed, lotsExpired, pointsExpired, hasMore }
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
