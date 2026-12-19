import { lockPreSalesConversationForUpdate, readDbClockTimestamp } from '../../lib/csLocks.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { csPreSalesGraceClosedTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import {
  readPeriodGroupLogicalState,
  readPeriodGroupLogicalStatesBatch,
} from '../customerServiceBilling/index.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { appendPreSalesEvent, emitPreSalesCsSyncInTx } from './core.js'

const BATCH_SIZE = 200

/**
 * Batch-close pre-sales conversations whose contiguous service period group
 * has passed its immutable 7-day grace window (`effectiveGraceCloseAt <= now`),
 * and backfill `status='grace'` for expired groups not yet backfilled.
 */
export async function closeExpiredGracePreSalesConversations(nowOverride?: Date): Promise<{
  closed: number
  markedGrace: number
}> {
  const dbNow = nowOverride ?? (await readDbClockTimestamp(prisma))
  const candidates = await prisma.preSalesConversation.findMany({
    where: { status: { in: ['open', 'grace'] } },
    select: { id: true, status: true, servicePeriodGroupId: true },
    orderBy: { id: 'asc' },
    take: BATCH_SIZE,
  })
  if (candidates.length === 0) return { closed: 0, markedGrace: 0 }

  const logicalMap = await readPeriodGroupLogicalStatesBatch(
    prisma,
    candidates.map((c) => c.servicePeriodGroupId),
    dbNow,
  )

  let closed = 0
  let markedGrace = 0

  for (const candidate of candidates) {
    const preState = logicalMap.get(candidate.servicePeriodGroupId)
    if (!preState) continue
    if (preState.logicalStatus === 'active') continue
    if (preState.logicalStatus === 'grace' && candidate.status === 'grace') continue

    const outcome = await prisma.$transaction(async (tx) => {
      await lockPreSalesConversationForUpdate(tx, candidate.id)
      const conv = await tx.preSalesConversation.findUnique({ where: { id: candidate.id } })
      if (!conv || conv.status === 'closed') return 'skip' as const

      const txNow = nowOverride ?? (await readDbClockTimestamp(tx))
      const logical = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, txNow, {
        lockShare: true,
      })
      if (!logical || logical.logicalStatus === 'active') return 'skip' as const

      if (logical.logicalStatus === 'closed') {
        await tx.preSalesConversation.update({
          where: { id: conv.id },
          data: {
            status: 'closed',
            closeReason: 'service_grace_ended',
            closedAt: txNow,
            graceCloseAt: logical.effectiveGraceCloseAt ?? conv.graceCloseAt,
            receptionStatus: conv.receptionStatus === 'human_active' ? 'waiting_human' : conv.receptionStatus,
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            lastActivityAt: txNow,
            version: { increment: 1 },
          },
        })
        await appendPreSalesEvent(
          tx,
          conv.id,
          'service_grace_ended',
          '服务期到期后的 7 天人工收尾已结束，售前会话已自动关闭',
          txNow,
        )
        await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_grace_close', txNow)
        await emitPreSalesCsSyncInTx(tx, conv, 'presales_grace_closed')
        return 'closed' as const
      }

      if (logical.logicalStatus === 'grace' && conv.status === 'open') {
        await tx.preSalesConversation.update({
          where: { id: conv.id },
          data: {
            status: 'grace',
            graceCloseAt: logical.effectiveGraceCloseAt,
            version: { increment: 1 },
          },
        })
        await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_grace', txNow)
        await emitPreSalesCsSyncInTx(tx, conv, 'presales_entered_grace')
        return 'grace' as const
      }

      return 'skip' as const
    })

    if (outcome === 'closed') {
      closed += 1
      csPreSalesGraceClosedTotal.inc()
    } else if (outcome === 'grace') {
      markedGrace += 1
    }
  }

  return { closed, markedGrace }
}

const cron = defineLeasedCron({
  name: 'cs-presales-grace-close',
  intervalMs: 15 * 60_000,
  async run() {
    const result = await closeExpiredGracePreSalesConversations()
    if (result.closed > 0 || result.markedGrace > 0) {
      logger.info(result, 'pre-sales grace-close cron processed conversations')
    }
  },
})

export const startPreSalesGraceCloseCron = cron.start
export const stopPreSalesGraceCloseCron = cron.stop
