// add-paid-customer-service-v1 (M3b / S1b / Astra Decision #1):
// Dedicated expired-lease reaper cron (`cs-ai-task-reaper`) via `defineLeasedCron`.
//
// Red lines:
// - Runs on `config.processRole !== 'api'` and stays active EVEN when `AI_OUTBOUND_HARD_DISABLED=true`
//   so stuck leased tasks are always cleaned up cleanly (Astra Decision #1).
// - Handles ONLY Branch 4 (`status='leased' AND leaseUntil <= dbNow AND aiGenerationId IS NOT NULL`,
//   REGARDLESS of `attemptCount`, -> `failed_terminal(outbound_outcome_unknown)`) and Branch 5
//   (`status='leased' AND leaseUntil <= dbNow AND aiGenerationId IS NULL AND attemptCount >= maxAttempts`,
//   -> `failed_terminal(max_attempts_exhausted)`).
// - NEVER touches Branch 3 reclaimable rows (`aiGenerationId IS NULL AND attemptCount < maxAttempts`)
//   or already-terminal rows (`published`/`handoff`/`superseded`/`discarded_stale`/`failed_terminal`)
//   even when they retain historical `leaseToken`/`leaseUntil`.
// - Strictly locks `Slot 5 (EX) -> Slot 8 (EX)` with independent expired-lease CAS
//   (`WHERE status='leased' AND leaseToken=$expected AND leaseUntil <= dbNow`).

import { lockPreSalesConversationForUpdate, readDbClockTimestamp } from '../../lib/csLocks.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import {
  csAiQueueBacklog,
  csAiQueueOldestDueAgeSeconds,
  csAiTasksTotal,
} from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import {
  appendPreSalesEvent,
  emitPreSalesCsSyncInTx,
  notifyPreSalesMerchantSide,
} from '../preSales/core.js'
import { appendEvent, emitSupportTicketCsSyncInTx } from '../support/core.js'
import { notifyMerchantSide } from '../support/merchantMembers.js'

const REAPER_BATCH_SIZE = 100

export interface ReapExpiredCsAiTasksResult {
  branch4Reaped: number
  branch5Reaped: number
  escalatedToHuman: number
  failedTasks: number
}

async function refreshQueueBacklogMetrics(dbNow: Date): Promise<void> {
  const [pendingRows, expiredLeasedRows] = await Promise.all([
    prisma.$queryRaw<Array<{ channel: string; count: number; oldestScheduledAt: Date | null }>>`
      SELECT "channel", COUNT(*)::int AS "count", MIN("scheduledRunAt") AS "oldestScheduledAt"
      FROM "CustomerServiceAiTask"
      WHERE "status" = 'pending'
        AND "scheduledRunAt" <= ${dbNow}
      GROUP BY "channel"
    `,
    prisma.$queryRaw<Array<{ channel: string; count: number }>>`
      SELECT "channel", COUNT(*)::int AS "count"
      FROM "CustomerServiceAiTask"
      WHERE "status" = 'leased'
        AND "leaseUntil" <= ${dbNow}
      GROUP BY "channel"
    `,
  ])

  const pendingByChannel = new Map(pendingRows.map((r) => [r.channel, r]))
  const leasedByChannel = new Map(expiredLeasedRows.map((r) => [r.channel, Number(r.count)]))

  for (const ch of ['pre_sales', 'after_sales'] as const) {
    const p = pendingByChannel.get(ch)
    csAiQueueBacklog.set({ channel: ch, state: 'pending_due' }, p ? Number(p.count) : 0)
    csAiQueueBacklog.set({ channel: ch, state: 'leased_expired' }, leasedByChannel.get(ch) ?? 0)
    const oldestAgeSec = p?.oldestScheduledAt
      ? Math.max(0, (dbNow.getTime() - p.oldestScheduledAt.getTime()) / 1000)
      : 0
    csAiQueueOldestDueAgeSeconds.set({ channel: ch }, oldestAgeSec)
  }
}

/**
 * Reap one batch of expired Branch 4 & Branch 5 leased AI tasks (`Slot 5 EX -> Slot 8 EX`)
 * and refresh `monexus_cs_ai_queue_backlog`.
 */
export async function reapExpiredCsAiTasksOnce(
  nowOverride?: Date,
): Promise<ReapExpiredCsAiTasksResult> {
  const scanNow = nowOverride ?? (await readDbClockTimestamp(prisma))

  const candidates = await prisma.$queryRaw<
    Array<{
      id: number
      channel: string
      conversationId: number
      leaseToken: string | null
    }>
  >`
    SELECT "id", "channel", "conversationId", "leaseToken"
    FROM "CustomerServiceAiTask"
    WHERE "status" = 'leased'
      AND "leaseUntil" <= ${scanNow}
      AND ("aiGenerationId" IS NOT NULL OR "attemptCount" >= "maxAttempts")
    ORDER BY "id" ASC
    LIMIT ${REAPER_BATCH_SIZE}
  `

  let branch4Reaped = 0
  let branch5Reaped = 0
  let escalatedToHuman = 0
  let failedTasks = 0

  for (const cand of candidates) {
    if (!cand.leaseToken) continue
    const channel = cand.channel === 'after_sales' ? 'after_sales' : 'pre_sales'
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        // Slot 5 (EX): lock conversation/ticket BEFORE Slot 8 (EX).
        if (channel === 'pre_sales') {
          await lockPreSalesConversationForUpdate(tx, cand.conversationId)
        } else {
          await tx.$queryRaw`
            SELECT "id" FROM "SupportTicket"
            WHERE "id" = ${cand.conversationId}
            FOR UPDATE
          `
        }

        // Slot 8 (EX): lock task row.
        await tx.$queryRaw`
          SELECT "id" FROM "CustomerServiceAiTask"
          WHERE "id" = ${cand.id}
          FOR UPDATE
        `

        const dbNow = nowOverride ?? (await readDbClockTimestamp(tx))
        const task = await tx.customerServiceAiTask.findUnique({ where: { id: cand.id } })
        if (
          !task
          || task.channel !== cand.channel
          || task.conversationId !== cand.conversationId
          || task.status !== 'leased'
          || task.leaseToken !== cand.leaseToken
          || task.leaseUntil === null
          || task.leaseUntil.getTime() > dbNow.getTime()
        ) {
          return null
        }

        // Branch 4 strictly takes precedence over Branch 5 whenever `aiGenerationId IS NOT NULL`
        // regardless of `attemptCount` (SPEC / S1b).
        let branch: 4 | 5
        let outcomeCode: 'outbound_outcome_unknown' | 'max_attempts_exhausted'
        if (task.aiGenerationId !== null) {
          branch = 4
          outcomeCode = 'outbound_outcome_unknown'
        } else if (task.attemptCount >= task.maxAttempts) {
          branch = 5
          outcomeCode = 'max_attempts_exhausted'
        } else {
          // Reclaimable Branch 3 row: reaper NEVER touches it.
          return null
        }

        // Independent expired-lease CAS (`leaseUntil <= dbNow`, plus real-time `clock_timestamp()` when no test override).
        const affected = nowOverride
          ? await tx.$executeRaw`
              UPDATE "CustomerServiceAiTask"
              SET "status" = 'failed_terminal',
                  "lastOutcomeCode" = ${outcomeCode},
                  "completedAt" = ${dbNow},
                  "updatedAt" = ${dbNow}
              WHERE "id" = ${task.id}
                AND "status" = 'leased'
                AND "leaseToken" = ${cand.leaseToken}
                AND "leaseUntil" <= ${dbNow}
            `
          : await tx.$executeRaw`
              UPDATE "CustomerServiceAiTask"
              SET "status" = 'failed_terminal',
                  "lastOutcomeCode" = ${outcomeCode},
                  "completedAt" = ${dbNow},
                  "updatedAt" = ${dbNow}
              WHERE "id" = ${task.id}
                AND "status" = 'leased'
                AND "leaseToken" = ${cand.leaseToken}
                AND "leaseUntil" <= ${dbNow}
                AND "leaseUntil" <= clock_timestamp()
            `
        if (Number(affected) !== 1) return null

        let escalated = false
        if (channel === 'pre_sales') {
          const conv = await tx.preSalesConversation.findUnique({ where: { id: task.conversationId } })
          if (
            conv
            && conv.merchantId === task.merchantId
            && conv.status === 'open'
            && (conv.receptionStatus === 'unclaimed' || conv.receptionStatus === 'ai_replied')
            && conv.buyerMessageEpoch === task.buyerMessageEpoch
            && conv.sourceProductId === task.sourceProductIdSnapshot
          ) {
            await tx.preSalesConversation.update({
              where: { id: conv.id },
              data: {
                receptionStatus: 'waiting_human',
                claimedByUserId: null,
                claimedAt: null,
                claimExpiresAt: null,
                lastActivityAt: dbNow,
                version: { increment: 1 },
              },
            })
            const ev = await appendPreSalesEvent(
              tx,
              conv.id,
              'ai_handoff_reaper',
              '会话已转交人工客服接待，请稍候。',
              dbNow,
            )
            await notifyPreSalesMerchantSide(
              tx,
              { ...conv, claimedByUserId: null },
              'presales.ai_handoff_merchant',
              ev.id,
              { everyone: true },
            )
            await emitPreSalesCsSyncInTx(tx, conv, 'presales_ai_handoff')
            escalated = true
          }
        } else {
          const ticket = await tx.supportTicket.findUnique({ where: { id: task.conversationId } })
          if (
            ticket
            && ticket.channel === 'merchant'
            && ticket.merchantId === task.merchantId
            && ticket.status === 'open'
            && ticket.escalatedAt === null
            && (ticket.receptionStatus === 'unclaimed' || ticket.receptionStatus === 'ai_replied')
            && ticket.buyerMessageEpoch === task.buyerMessageEpoch
          ) {
            await tx.supportTicket.update({
              where: { id: ticket.id },
              data: {
                receptionStatus: 'waiting_human',
                claimedByUserId: null,
                claimedAt: null,
                claimExpiresAt: null,
                lastActivityAt: dbNow,
                version: { increment: 1 },
              },
            })
            const ev = await appendEvent(
              tx,
              ticket.id,
              'ai_handoff_reaper',
              '会话已转交人工客服接待，请稍候。',
              'public',
              dbNow,
            )
            await notifyMerchantSide(tx, ticket, 'support.ai_handoff_merchant', ev.id, { everyone: true })
            await emitSupportTicketCsSyncInTx(tx, ticket, 'support_ai_handoff')
            escalated = true
          }
        }

        csAiTasksTotal.inc({ channel, outcome: 'failed_terminal' })
        return { branch, escalated }
      })

      if (outcome) {
        if (outcome.branch === 4) branch4Reaped += 1
        else branch5Reaped += 1
        if (outcome.escalated) escalatedToHuman += 1
      }
    } catch (err) {
      failedTasks += 1
      logger.error({ err, taskId: cand.id, channel }, 'cs-ai-task-reaper failed for task; continuing batch')
    }
  }

  await refreshQueueBacklogMetrics(scanNow)

  return {
    branch4Reaped,
    branch5Reaped,
    escalatedToHuman,
    failedTasks,
  }
}

const reaperCron = defineLeasedCron({
  name: 'cs-ai-task-reaper',
  intervalMs: 60_000,
  run: async () => {
    const res = await reapExpiredCsAiTasksOnce()
    if (res.branch4Reaped > 0 || res.branch5Reaped > 0 || res.failedTasks > 0) {
      logger.info(res, 'cs-ai-task-reaper batch completed')
    }
  },
})

export function startCsAiTaskReaperCron(): void {
  reaperCron.start()
}

export function stopCsAiTaskReaperCron(): void {
  reaperCron.stop()
}
