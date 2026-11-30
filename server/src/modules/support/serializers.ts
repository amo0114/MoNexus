import type { Prisma } from '@prisma/client'
import { autoCloseAt } from './core.js'

export const MESSAGE_INCLUDE = {
  attachments: { select: { id: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
  author: { select: { id: true, email: true, nickname: true } },
} satisfies Prisma.SupportTicketMessageInclude

type MessageRow = Prisma.SupportTicketMessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>
type TicketRow = Prisma.SupportTicketGetPayload<{
  include: { order: { select: { id: true; orderNo: true } } }
}>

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
  }
}

/** Requester view: staff identity is never exposed, only "平台客服". */
export function serializeRequesterTicket(ticket: TicketRow, messages: MessageRow[]) {
  return {
    ...baseTicket(ticket),
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      author: m.authorRole === 'admin' ? 'platform' : m.authorRole === 'system' ? 'system' : 'requester',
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
    overdue: ticket.status !== 'closed' && !ticket.firstRespondedAt && ticket.firstResponseDueAt < now,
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
