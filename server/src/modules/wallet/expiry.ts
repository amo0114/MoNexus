import { randomUUID } from 'node:crypto'
import client from 'prom-client'
import { prisma } from '../../lib/prisma.js'
import { HttpError } from '../../lib/httpError.js'
import { registry } from '../../lib/metrics.js'
import { logger } from '../../lib/logger.js'
import { dbClockTimestamp, lockAccount, settleExpiredLotsInTx } from './commands.js'

const DEFAULT_BATCH_SIZE = 100

/**
 * Resumable cross-tick cursor with wrap-around (P2-R2-01):
 * If leading accounts fail repeatedly across ticks, subsequent ticks advance past
 * them so higher userIds are never starved, then wrap back to 0 once the tail is reached.
 */
let sweepCursorUserId = 0

export function resetCheckinExpirySweepCursorForTests() {
  sweepCursorUserId = 0
}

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

export interface CheckinExpiryFailedUser {
  userId: number
  /** Stable error code (never raw internal/SQL exception message, P2-R2-04). */
  errorCode: string
  /** Correlation ID linking API response to structured internal logs. */
  incidentId: string
}

export interface CheckinExpiryBatchResult {
  usersProcessed: number
  lotsExpired: number
  pointsExpired: number
  failedUsers: CheckinExpiryFailedUser[]
  nextCursorUserId: number
  hasMore: boolean
}

/**
 * Background check-in point expiry sweep.
 *
 * Lock & fault-isolation discipline (P1-07, P2-R2-01, P2-R2-04):
 *   1. Read-only cursor scan (NO locks) using `PointLot_checkin_expiry_scan_idx`.
 *   2. Per candidate user in ascending `userId` order, open a short transaction,
 *      lock `PointAccount FOR UPDATE`, re-check expired lots using post-lock
 *      `clock_timestamp()`, and settle `available -> expired`.
 *   3. Errors on any single user are isolated, logged with an `incidentId`, counted,
 *      and exposed only via stable `{ userId, errorCode, incidentId }` (no raw error text).
 *   4. Cross-tick resumable cursor advances past failed batches and wraps around at
 *      the tail so even >300 persistent poison accounts cannot starve healthy accounts.
 *   Never locks `PointLot` before `PointAccount`.
 */
export async function runCheckinExpiryBatch(options?: {
  batchSize?: number
  now?: Date
  startAfterUserId?: number
}): Promise<CheckinExpiryBatchResult> {
  const batchSize = Math.max(1, Math.min(500, Math.trunc(options?.batchSize ?? DEFAULT_BATCH_SIZE)))
  const maxScanned = batchSize * 3
  const scanNow = options?.now ?? new Date()
  const useManagedCursor = options?.startAfterUserId === undefined

  let lotsExpired = 0
  let pointsExpired = 0
  let usersProcessed = 0
  let usersScanned = 0
  const initialCursor = useManagedCursor ? sweepCursorUserId : Math.max(0, Math.trunc(options.startAfterUserId!))
  let cursorUserId = initialCursor
  let hasMore = false
  let wrappedThisTick = false
  const failedUsers: CheckinExpiryFailedUser[] = []
  const visitedInTick = new Set<number>()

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
        if (useManagedCursor && cursorUserId > 0 && !wrappedThisTick) {
          // Reached tail: wrap back to 0 once in case lower userIds remain or became due.
          cursorUserId = 0
          wrappedThisTick = true
          continue
        }
        hasMore = false
        if (useManagedCursor) cursorUserId = 0
        break
      }

      const pageHasMore = candidates.length > remainingToScan
      const userIds = candidates.slice(0, remainingToScan).map(row => row.userId)

      let hitAlreadyVisited = false
      let processedInPage = 0
      for (const userId of userIds) {
        if (visitedInTick.has(userId)) {
          hitAlreadyVisited = true
          hasMore = false
          break
        }
        visitedInTick.add(userId)
        processedInPage += 1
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
          const incidentId = randomUUID()
          const errorCode = userErr instanceof HttpError ? userErr.code : 'INTERNAL_ERROR'
          failedUsers.push({ userId, errorCode, incidentId })
          checkinExpiryFailuresTotal.inc()
          logger.error(
            { err: userErr, userId, errorCode, incidentId },
            'check-in points expiry failed for user; isolated and continuing',
          )
        }
        if (usersProcessed >= batchSize || usersScanned >= maxScanned) {
          break
        }
      }

      const exhaustedPage = processedInPage === userIds.length
      if (hitAlreadyVisited) {
        if (useManagedCursor) cursorUserId = 0
        break
      }

      if (!exhaustedPage || pageHasMore) {
        // More users exist beyond cursorUserId (either later in this page or on a subsequent page).
        hasMore = true
        continue
      }

      // Reached the end of the table (`!pageHasMore && exhaustedPage`).
      if (!useManagedCursor) {
        hasMore = false
        break
      }

      cursorUserId = 0
      if (initialCursor > 0 && !wrappedThisTick) {
        wrappedThisTick = true
        if (usersProcessed < batchSize && usersScanned < maxScanned) {
          continue
        }
        // Budget exhausted right at tail; lower IDs will be revisited from 0 on next tick.
        hasMore = false
        break
      }

      hasMore = false
      break
    }

    if (useManagedCursor) {
      sweepCursorUserId = cursorUserId
    }

    checkinExpiryRunsTotal.inc({ status: failedUsers.length > 0 ? 'partial' : 'ok' })
    if (lotsExpired > 0) checkinExpiryLotsTotal.inc(lotsExpired)
    if (pointsExpired > 0) checkinExpiryPointsTotal.inc(pointsExpired)

    return {
      usersProcessed,
      lotsExpired,
      pointsExpired,
      failedUsers,
      nextCursorUserId: cursorUserId,
      hasMore,
    }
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
