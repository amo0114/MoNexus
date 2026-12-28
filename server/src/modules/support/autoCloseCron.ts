import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { appendEvent, emitSupportTicketCsSyncInTx } from './core.js'
import { AUTO_CLOSE_AFTER_MS } from './schema.js'

const BATCH = 200

/** Closes resolved tickets nobody answered for three days; returns how many closed. */
export async function closeStaleResolvedTickets(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - AUTO_CLOSE_AFTER_MS)
  const candidates = await prisma.supportTicket.findMany({
    where: { status: 'resolved', resolvedAt: { lte: cutoff } },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: BATCH,
  })
  let closed = 0
  for (const { id } of candidates) {
    // The conditional update races fairly with a requester reply on the same row lock.
    const done = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: number
          channel: string
          requesterUserId: number
          merchantId: number | null
          assigneeUserId: number | null
          escalatedAt: Date | null
        }>
      >`
        UPDATE "SupportTicket"
        SET "status" = 'closed',
            "closedAt" = (${now}::timestamptz AT TIME ZONE 'UTC'),
            "closeReason" = 'auto_after_resolved',
            "receptionStatus" = CASE WHEN "receptionStatus" = 'human_active' THEN 'waiting_human' ELSE "receptionStatus" END,
            "lastHandledByUserId" = CASE WHEN "receptionStatus" = 'human_active' AND "claimedByUserId" IS NOT NULL THEN "claimedByUserId" ELSE "lastHandledByUserId" END,
            "claimedByUserId" = NULL,
            "claimedAt" = NULL,
            "claimExpiresAt" = NULL,
            "claimEpoch" = "claimEpoch" + 1,
            "clarifyConsecutive" = 0,
            "lastActivityAt" = (${now}::timestamptz AT TIME ZONE 'UTC'),
            "lastVisibleActivityAt" = (${now}::timestamptz AT TIME ZONE 'UTC'),
            "version" = "version" + 1,
            "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')
        WHERE "id" = ${id} AND "status" = 'resolved' AND "resolvedAt" <= (${cutoff}::timestamptz AT TIME ZONE 'UTC')
        RETURNING "id", "channel", "requesterUserId", "merchantId", "assigneeUserId", "escalatedAt"`
      if (rows.length === 0) return false
      await appendEvent(tx, id, 'closed_auto', '已解决后 3 天无回复，工单已自动关闭', 'public', now)
      await supersedeActiveTasksInTx(tx, 'after_sales', id, 'superseded_by_auto_close', now)
      await emitSupportTicketCsSyncInTx(tx, rows[0], 'support_auto_closed')
      return true
    })
    if (done) closed++
  }
  return closed
}

const cron = defineLeasedCron({
  name: 'support-ticket-auto-close',
  intervalMs: 15 * 60_000,
  async run() {
    const closed = await closeStaleResolvedTickets()
    if (closed > 0) logger.info({ closed }, 'support tickets auto-closed')
  },
})

export const startSupportAutoCloseCron = cron.start
export const stopSupportAutoCloseCron = cron.stop
