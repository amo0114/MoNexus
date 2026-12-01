import type { Prisma } from '@prisma/client'
import { autoCloseAt } from './core.js'
import { ESCALATION_RESPONSE_MS } from './schema.js'

/** Mirrors adminTickets.overdueWhere for one row. */
function isOverdue(ticket: Prisma.SupportTicketGetPayload<object>, now: Date) {
  if (ticket.status === 'closed') return false
  if (ticket.channel === 'merchant')
    return Boolean(ticket.escalatedAt && !ticket.platformRespondedAt && ticket.escalatedAt.getTime() + ESCALATION_RESPONSE_MS < now.getTime())
  return !ticket.firstRespondedAt && ticket.firstResponseDueAt < now
}

export const MESSAGE_INCLUDE = {
  attachments: { select: { id: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
  author: { select: { id: true, email: true, nickname: true } },
} satisfies Prisma.SupportTicketMessageInclude

type MessageRow = Prisma.SupportTicketMessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>
type TicketRow = Prisma.SupportTicketGetPayload<{
  include: { order: { select: { id: true; orderNo: true } } }
}> & { merchant?: { name: string } | null }

function baseTicket(ticket: TicketRow) {
  return {
    ticketNo: ticket.ticketNo,
    channel: ticket.channel,
    requesterRole: ticket.requesterRole,
    category: ticket.category,
    subject: ticket.subject,
    status: ticket.status,
    order: ticket.order ? { id: ticket.order.id, orderNo: ticket.order.orderNo } : null,
    createdAt: ticket.createdAt,
    lastActivityAt: ticket.lastActivityAt,
    resolvedAt: ticket.resolvedAt,
    autoCloseAt: ticket.status === 'resolved' ? autoCloseAt(ticket.resolvedAt) : null,
    closedAt: ticket.closedAt,
    closeReason: ticket.closeReason,
    appealOutcome: ticket.appealOutcome,
    escalatedAt: ticket.escalatedAt,
    firstResponseDueAt: ticket.firstResponseDueAt,
    firstRespondedAt: ticket.firstRespondedAt,
  }
}

/** Requester view: staff identity is never exposed, only "平台客服" or "店铺名 · 客服". */
export function serializeRequesterTicket(ticket: TicketRow, messages: MessageRow[]) {
  return {
    ...baseTicket(ticket),
    merchantName: ticket.channel === 'merchant' ? ticket.merchant?.name ?? null : null,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      author: m.authorRole === 'admin'
        ? 'platform'
        : m.authorRole === 'system'
          ? 'system'
          : m.authorUserId === ticket.requesterUserId ? 'requester' : 'merchant',
      body: m.body,
      eventCode: m.eventCode,
      createdAt: m.createdAt,
      attachments: m.attachments,
    })),
  }
}

export function serializeRequesterListItem(ticket: TicketRow) {
  return baseTicket(ticket)
}

type AdminTicketRow = TicketRow & {
  requester: { id: number; email: string; nickname: string | null }
  assignee: { id: number; email: string; nickname: string | null } | null
  merchant: { id: number; name: string; status: string } | null
}

export function serializeAdminListItem(ticket: AdminTicketRow, now = new Date()) {
  return {
    ...baseTicket(ticket),
    id: ticket.id,
    priority: ticket.priority,
    requester: ticket.requester,
    merchant: ticket.merchant,
    assignee: ticket.assignee,
    firstResponseDueAt: ticket.firstResponseDueAt,
    firstRespondedAt: ticket.firstRespondedAt,
    platformRespondedAt: ticket.platformRespondedAt,
    overdue: isOverdue(ticket, now),
    version: ticket.version,
  }
}

export function serializeAdminTicket(
  ticket: AdminTicketRow,
  messages: MessageRow[],
  order: { id: number; orderNo: string | null; status: string; productNameSnapshot: string | null } | null,
) {
  return {
    ...serializeAdminListItem(ticket),
    order,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      visibility: m.visibility,
      authorRole: m.authorRole,
      author: m.author,
      body: m.body,
      eventCode: m.eventCode,
      createdAt: m.createdAt,
      attachments: m.attachments,
    })),
  }
}
