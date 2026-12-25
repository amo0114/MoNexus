import api from './client'
import type {
  AdminTicket,
  AdminTicketSummary,
  AppealOutcome,
  InboxChannelFilter,
  InboxStatusFilter,
  OpenOrderConversationContext,
  Page,
  Person,
  RequesterRole,
  RequesterTicket,
  SupportUnreadSummary,
  TicketSummary,
  UnifiedInboxResponse,
} from '../types/support'

function form(fields: Record<string, string | number | boolean | undefined>, files: File[]) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) data.append(key, String(value))
  for (const file of files) data.append('files', file)
  return data
}

const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } })

export async function getSupportUnreadSummary(): Promise<SupportUnreadSummary> {
  const { data } = await api.get<SupportUnreadSummary>('/support/unread-summary')
  return data
}

export interface SupportInboxQuery {
  channel?: InboxChannelFilter
  status?: InboxStatusFilter
  unreadOnly?: boolean
  q?: string
  limit?: number
  cursor?: string
}

export async function listSupportInbox(params: SupportInboxQuery = {}): Promise<UnifiedInboxResponse> {
  const query: Record<string, string | number> = {}
  if (params.channel) query.channel = params.channel
  if (params.status) query.status = params.status
  if (params.unreadOnly) query.unreadOnly = 'true'
  const cleanedQ = params.q?.replace(/\u0000/g, '').trim()
  if (cleanedQ) query.q = cleanedQ
  if (params.limit !== undefined) query.limit = params.limit
  if (params.cursor) query.cursor = params.cursor
  const { data } = await api.get<UnifiedInboxResponse>('/support/inbox', { params: query })
  return data
}

export async function listMyTickets(params: { status?: 'active' | 'closed' | 'all'; page?: number; pageSize?: number } = {}) {
  const { data } = await api.get<Page<TicketSummary>>('/support/tickets', { params })
  return data
}

export async function createTicket(
  input: { requesterRole: RequesterRole; category: string; subject: string; body: string; orderId?: number },
  files: File[],
  key: string,
) {
  const { data } = await api.post<RequesterTicket>('/support/tickets', form(input, files), idem(key))
  return data
}

export async function getMyTicket(ticketNo: string, options?: { afterMessageId?: number }) {
  const { data } = await api.get<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}`, {
    params: options?.afterMessageId != null ? { afterMessageId: options.afterMessageId } : undefined,
  })
  return data
}

/**
 * NOTE: NEVER default-inject `aiDisclosureVersion` here. Only pass it when the UI
 * rendered and verified the matching server-supported disclosure banner.
 */
export async function replyToTicket(
  ticketNo: string,
  body: string,
  files: File[],
  key: string,
  options?: { aiDisclosureVersion?: string },
) {
  const fields: Record<string, string | undefined> = {
    body,
    ...(options?.aiDisclosureVersion !== undefined ? { aiDisclosureVersion: options.aiDisclosureVersion } : {}),
  }
  const { data } = await api.post<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}/messages`, form(fields, files), idem(key))
  return data
}

export async function handoffTicket(ticketNo: string): Promise<RequesterTicket & { handoffApplied?: boolean }> {
  const { data } = await api.post<RequesterTicket & { handoffApplied?: boolean }>(
    `/support/tickets/${encodeURIComponent(ticketNo)}/handoff`,
  )
  return data
}

export async function markTicketRead(
  ticketNo: string,
  lastReadMessageId: number,
): Promise<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }> {
  const { data } = await api.post<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }>(
    `/support/tickets/${encodeURIComponent(ticketNo)}/read`,
    { lastReadMessageId },
  )
  return data
}

/** Full order-conversation context including after-sales AI visibility & published service hours (B1). */
export async function getOpenConversationContext(orderId: number): Promise<OpenOrderConversationContext> {
  const { data } = await api.get<OpenOrderConversationContext>(`/support/orders/${orderId}/conversation`)
  return {
    ticketNo: data.ticketNo ?? null,
    aiEnabled: Boolean(data.aiEnabled),
    aiDisclosureVersion: data.aiDisclosureVersion ?? null,
    serviceHoursText: data.serviceHoursText ?? null,
  }
}

/** The buyer's open conversation for this order, if any: the entry point opens it instead of a new one. */
export async function getOpenConversation(orderId: number) {
  const ctx = await getOpenConversationContext(orderId)
  return ctx.ticketNo
}

/**
 * NOTE: NEVER default-inject `aiDisclosureVersion` here.
 */
export async function createConversation(
  input: { orderId: number; category: string; body: string; aiDisclosureVersion?: string },
  files: File[],
  key: string,
) {
  const { data } = await api.post<RequesterTicket>('/support/conversations', form(input, files), idem(key))
  return data
}

export async function escalateTicket(ticketNo: string) {
  const { data } = await api.post<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}/escalate`)
  return data
}

export async function confirmTicket(ticketNo: string) {
  const { data } = await api.post<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}/confirm`)
  return data
}

export async function withdrawTicket(ticketNo: string) {
  const { data } = await api.post<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}/withdraw`)
  return data
}

/** Attachments need the bearer token, so they are fetched as blobs rather than linked directly. */
export async function fetchAttachment(scope: 'requester' | 'admin', ticketNo: string, attachmentId: number) {
  const base = scope === 'admin' ? '/admin/support-tickets' : '/support/tickets'
  const { data } = await api.get<Blob>(`${base}/${encodeURIComponent(ticketNo)}/attachments/${attachmentId}`, { responseType: 'blob' })
  return data
}

export interface AdminTicketQuery {
  status?: string
  assignee?: 'me' | 'unassigned' | 'all'
  category?: string
  requesterRole?: RequesterRole
  channel?: 'queue' | 'platform' | 'merchant' | 'escalated'
  overdue?: 'true'
  q?: string
  page?: number
  pageSize?: number
}

export async function listAdminTickets(params: AdminTicketQuery) {
  const { data } = await api.get<Page<AdminTicketSummary>>('/admin/support-tickets', { params })
  return data
}

export async function getSupportQueueSummary() {
  const { data } = await api.get<{ unassigned: number; overdue: number }>('/admin/support-tickets/summary')
  return data
}

export async function listSupportAssignees() {
  const { data } = await api.get<{ items: Person[] }>('/admin/support-tickets/assignees')
  return data.items
}

export async function getAdminTicket(ticketNo: string, options?: { afterMessageId?: number }) {
  const { data } = await api.get<AdminTicket>(`/admin/support-tickets/${encodeURIComponent(ticketNo)}`, {
    params: options?.afterMessageId != null ? { afterMessageId: options.afterMessageId } : undefined,
  })
  return data
}

export async function markAdminTicketRead(
  ticketNo: string,
  lastReadMessageId: number,
): Promise<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }> {
  const { data } = await api.post<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }>(
    `/admin/support-tickets/${encodeURIComponent(ticketNo)}/read`,
    { lastReadMessageId },
  )
  return data
}

const adminUrl = (ticketNo: string, action: string) => `/admin/support-tickets/${encodeURIComponent(ticketNo)}/${action}`

export async function adminReply(ticketNo: string, input: { body: string; internal: boolean }, files: File[], key: string) {
  const { data } = await api.post<AdminTicket>(adminUrl(ticketNo, 'messages'), form(input, files), idem(key))
  return data
}

export async function adminAssign(ticketNo: string, assigneeUserId: number | null, key: string) {
  const { data } = await api.post<AdminTicket>(adminUrl(ticketNo, 'assign'), { assigneeUserId }, idem(key))
  return data
}

export async function adminSetPriority(ticketNo: string, priority: 'normal' | 'high', key: string) {
  const { data } = await api.post<AdminTicket>(adminUrl(ticketNo, 'priority'), { priority }, idem(key))
  return data
}

export async function adminResolve(
  ticketNo: string,
  input: { note?: string; appealOutcome?: AppealOutcome },
  key: string,
) {
  const { data } = await api.post<AdminTicket>(adminUrl(ticketNo, 'resolve'), input, idem(key))
  return data
}

export async function adminClose(ticketNo: string, reason: string, key: string) {
  const { data } = await api.post<AdminTicket>(adminUrl(ticketNo, 'close'), { reason }, idem(key))
  return data
}
