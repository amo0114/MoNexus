import type { Prisma } from '@prisma/client'
import type { SupportLastMessagePreview } from '../../lib/conversationListSummaries.js'
import type { PeerReadReceipt } from '../../lib/conversationReadState.js'
import type { BuyerShopCsStatus } from '../../lib/csPresenceSync.js'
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
    receptionStatus: ticket.receptionStatus,
  }
}

/** Requester view: staff identity is never exposed, only "平台客服" or "店铺名 · 客服" / "店铺名 · AI 客服". */
export function serializeRequesterTicket(
  ticket: TicketRow,
  messages: MessageRow[],
  options?: {
    unreadCount?: number
    aiEnabled?: boolean
    aiDisclosureVersion?: string | null
    serviceHoursText?: string | null
    peerReadReceipt?: PeerReadReceipt | null
    shopCsStatus?: BuyerShopCsStatus
  },
) {
  const merchantName = ticket.channel === 'merchant' ? ticket.merchant?.name ?? null : null
  const isMerchantChannel = ticket.channel === 'merchant'
  const aiEnabled = isMerchantChannel ? Boolean(options?.aiEnabled) : false
  const aiDisclosureVersion = isMerchantChannel && aiEnabled ? (options?.aiDisclosureVersion ?? null) : null
  const serviceHoursText = isMerchantChannel ? (options?.serviceHoursText ?? null) : null
  const peerReadReceipt = isMerchantChannel ? (options?.peerReadReceipt ?? null) : null
  return {
    ...baseTicket(ticket),
    // Buyer/requester views expose only buyer-visible public activity timestamps (never internal notes or triage).
    lastActivityAt: ticket.lastVisibleActivityAt,
    lastVisibleActivityAt: ticket.lastVisibleActivityAt,
    merchantName,
    aiEnabled,
    aiDisclosureVersion,
    serviceHoursText,
    peerReadReceipt,
    ...(isMerchantChannel && options?.shopCsStatus !== undefined ? { shopCsStatus: options.shopCsStatus } : {}),
    ...(options?.unreadCount !== undefined ? { unreadCount: options.unreadCount } : {}),
    messages: messages.map((m) => {
      const author = m.authorRole === 'admin'
        ? 'platform'
        : m.authorRole === 'system'
          ? 'system'
          : m.authorUserId === ticket.requesterUserId ? 'requester' : 'merchant'
      const authorDisplayName = author === 'merchant'
        ? m.senderType === 'ai'
          ? `${merchantName ?? '商家'} · AI 客服`
          : `${merchantName ?? '商家'} · 客服`
        : author === 'platform'
          ? '平台客服'
          : null
      return {
        id: m.id,
        kind: m.kind,
        author,
        senderType: m.senderType,
        authorDisplayName,
        body: m.body,
        eventCode: m.eventCode,
        aiDisclosureVersion: m.aiDisclosureVersion,
        knowledgeVersionId: m.knowledgeVersionId,
        createdAt: m.createdAt,
        attachments: m.attachments,
      }
    }),
  }
}

export function serializeRequesterListItem(
  ticket: TicketRow,
  options?: {
    unreadCount?: number
    lastMessage?: SupportLastMessagePreview | null
    readByCounterparty?: boolean | null
  },
) {
  const isMerchantChannel = ticket.channel === 'merchant'
  return {
    ...baseTicket(ticket),
    // Buyer/requester list exposes only public-activity timestamp (never internal note or triage activity).
    lastActivityAt: ticket.lastVisibleActivityAt,
    lastVisibleActivityAt: ticket.lastVisibleActivityAt,
    merchantName: isMerchantChannel ? ticket.merchant?.name ?? null : null,
    lastMessage: options?.lastMessage ?? null,
    readByCounterparty: isMerchantChannel ? (options?.readByCounterparty ?? null) : null,
    ...(options?.unreadCount !== undefined ? { unreadCount: options.unreadCount } : {}),
  }
}

type AdminTicketRow = TicketRow & {
  requester: { id: number; email: string; nickname: string | null }
  assignee: { id: number; email: string; nickname: string | null } | null
  merchant: { id: number; name: string; status: string } | null
}

export function serializeAdminListItem(ticket: AdminTicketRow, now = new Date(), unreadCount?: number) {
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
    ...(unreadCount !== undefined ? { unreadCount } : {}),
  }
}

export function serializeAdminTicket(
  ticket: AdminTicketRow,
  messages: MessageRow[],
  order: { id: number; orderNo: string | null; status: string; productNameSnapshot: string | null } | null,
  unreadCount?: number,
) {
  return {
    ...serializeAdminListItem(ticket, new Date(), unreadCount),
    order,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      visibility: m.visibility,
      authorRole: m.authorRole,
      senderType: m.senderType,
      author: m.author,
      body: m.body,
      eventCode: m.eventCode,
      aiDisclosureVersion: m.aiDisclosureVersion,
      knowledgeVersionId: m.knowledgeVersionId,
      citedKnowledgeItemIds: m.citedKnowledgeItemIds,
      createdAt: m.createdAt,
      attachments: m.attachments,
    })),
  }
}
