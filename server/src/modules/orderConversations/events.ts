import type { Prisma } from '@prisma/client'
import { emitSupportTicketCsSyncInTx } from '../../lib/supportCsSync.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'

// A leaf module on purpose: orders calls in here inside its own transaction, so
// this file imports no other domain module outside pure leaf `customerServiceTasks`
// (the support module sits on the far side of auth/governance and would otherwise
// join the orders dependency cycle, AG-05).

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
 * operations that touch Order also lock Order FOR SHARE before SupportTicket,
 * so there is no reverse edge. A failure here rolls the order transaction back.
 */
export async function appendOrderEventToConversations(
  tx: Prisma.TransactionClient,
  orderId: number,
  event: OrderConversationEvent,
): Promise<void> {
  const tickets = await tx.$queryRaw<
    Array<{
      id: number
      channel: string
      requesterUserId: number
      merchantId: number | null
      assigneeUserId: number | null
      escalatedAt: Date | null
    }>
  >`
    SELECT "id", "channel", "requesterUserId", "merchantId", "assigneeUserId", "escalatedAt"
    FROM "SupportTicket"
    WHERE "orderId" = ${orderId} AND "channel" = 'merchant' AND "status" <> 'closed'
    ORDER BY "id" FOR UPDATE`
  const now = new Date()
  for (const ticket of tickets) {
    await tx.supportTicketMessage.create({
      data: { ticketId: ticket.id, authorRole: 'system', senderType: 'system', kind: 'event', visibility: 'public', body: EVENT_TEXT[event], eventCode: `order_${event}`, createdAt: now },
    })
    const escalate = event === 'dispute_escalated' && !ticket.escalatedAt
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        version: { increment: 1 },
        lastActivityAt: now,
        lastVisibleActivityAt: now,
        ...(escalate ? { escalatedAt: now, escalatedByRole: 'system' } : {}),
      },
    })
    if (escalate) {
      await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_order_escalation', now)
    }
    await emitSupportTicketCsSyncInTx(
      tx,
      { ...ticket, escalatedAt: escalate ? now : ticket.escalatedAt },
      `order_${event}`,
    )
  }
}
