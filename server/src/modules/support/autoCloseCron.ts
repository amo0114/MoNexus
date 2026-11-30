import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { appendEvent } from './core.js'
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
      const rows = await tx.$queryRaw<{ id: number }[]>`
        UPDATE "SupportTicket"
        SET "status" = 'closed', "closedAt" = ${now}, "closeReason" = 'auto_after_resolved',
            "lastActivityAt" = ${now}, "version" = "version" + 1, "updatedAt" = ${now}
        WHERE "id" = ${id} AND "status" = 'resolved' AND "resolvedAt" <= ${cutoff}
        RETURNING "id"`
      if (rows.length === 0) return false
      await appendEvent(tx, id, 'closed_auto', '已解决后 3 天无回复，工单已自动关闭')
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
