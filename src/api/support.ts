import api from './client'
import type { AdminTicket, AppealOutcome, AdminTicketSummary, Page, Person, RequesterRole, RequesterTicket, TicketSummary } from '../types/support'

function form(fields: Record<string, string | number | boolean | undefined>, files: File[]) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) data.append(key, String(value))
  for (const file of files) data.append('files', file)
  return data
}

const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } })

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

export async function getMyTicket(ticketNo: string) {
  const { data } = await api.get<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}`)
  return data
}

export async function replyToTicket(ticketNo: string, body: string, files: File[], key: string) {
  const { data } = await api.post<RequesterTicket>(`/support/tickets/${encodeURIComponent(ticketNo)}/messages`, form({ body }, files), idem(key))
  return data
}

/** The buyer's open conversation for this order, if any: the entry point opens it instead of a new one. */
export async function getOpenConversation(orderId: number) {
  const { data } = await api.get<{ ticketNo: string | null }>(`/support/orders/${orderId}/conversation`)
  return data.ticketNo
}

export async function createConversation(input: { orderId: number; category: string; body: string }, files: File[], key: string) {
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

export async function getAdminTicket(ticketNo: string) {
  const { data } = await api.get<AdminTicket>(`/admin/support-tickets/${encodeURIComponent(ticketNo)}`)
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
