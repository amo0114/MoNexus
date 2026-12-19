import type { Prisma } from '@prisma/client'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'

// A leaf module on purpose: orders calls in here inside its own transaction, so
// this file imports no other module (the support module sits on the far side of
// auth/governance and would otherwise join the orders dependency cycle, AG-05).

export type OrderConversationEvent = 'disputed' | 'dispute_escalated' | 'refunded' | 'closed'

const EVENT_TEXT: Record<OrderConversationEvent, string> = {
  disputed: '订单已进入争议处理',
  dispute_escalated: '订单争议已提交平台裁决，平台已介入本会话',
  refunded: '订单已退款',
  closed: '订单已完成',
}

/**
 * The only entry point the orders module calls. The caller already holds the
 * Order row lock, so the order is fixed: Order → SupportTicket. Conversation
 * operations never lock Order, so there is no reverse edge. A failure here
 * rolls the order transaction back; it is never skipped.
 */
export async function appendOrderEventToConversations(
  tx: Prisma.TransactionClient,
  orderId: number,
  event: OrderConversationEvent,
): Promise<void> {
  const tickets = await tx.$queryRaw<Array<{ id: number; escalatedAt: Date | null; requesterUserId: number }>>`
    SELECT "id", "escalatedAt", "requesterUserId" FROM "SupportTicket"
    WHERE "orderId" = ${orderId} AND "channel" = 'merchant' AND "status" <> 'closed'
    ORDER BY "id" FOR UPDATE`
  const now = new Date()
  for (const ticket of tickets) {
    await tx.supportTicketMessage.create({
      data: { ticketId: ticket.id, authorRole: 'system', senderType: 'system', kind: 'event', visibility: 'public', body: EVENT_TEXT[event], eventCode: `order_${event}` },
    })
    const escalate = event === 'dispute_escalated' && !ticket.escalatedAt
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        version: { increment: 1 },
        lastActivityAt: now,
        ...(escalate ? { escalatedAt: now, escalatedByRole: 'system' } : {}),
      },
    })
    if (escalate) {
      await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_order_escalation', now)
    }
    await emitCsSyncInTx(tx, ticket.requesterUserId, 'buyer', `order_${event}`)
  }
}
