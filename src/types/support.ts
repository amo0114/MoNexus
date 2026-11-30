export type TicketStatus = 'open' | 'waiting_requester' | 'resolved' | 'closed'
export type RequesterRole = 'user' | 'merchant'

export interface TicketAttachment {
  id: number
  mimeType: string
  size: number
}

export interface TicketSummary {
  ticketNo: string
  channel: string
  requesterRole: RequesterRole
  category: string
  subject: string
  status: TicketStatus
  order: { id: number; orderNo: string | null } | null
  createdAt: string
  lastActivityAt: string
  resolvedAt: string | null
  autoCloseAt: string | null
  closedAt: string | null
  closeReason: string | null
}

export interface RequesterMessage {
  id: number
  kind: 'message' | 'event'
  author: 'requester' | 'platform' | 'system'
  body: string
  eventCode: string | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface RequesterTicket extends TicketSummary {
  messages: RequesterMessage[]
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface Person {
  id: number
  email: string
  nickname: string | null
}

export interface AdminTicketSummary extends TicketSummary {
  id: number
  priority: 'normal' | 'high'
  requester: Person
  merchant: { id: number; name: string; status: string } | null
  assignee: Person | null
  firstResponseDueAt: string
  firstRespondedAt: string | null
  overdue: boolean
  version: number
}

export interface AdminMessage {
  id: number
  kind: 'message' | 'event'
  visibility: 'public' | 'internal'
  authorRole: 'user' | 'merchant' | 'admin' | 'system'
  author: Person | null
  body: string
  eventCode: string | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface AdminTicket extends Omit<AdminTicketSummary, 'order'> {
  order: { id: number; orderNo: string | null; status: string; productNameSnapshot: string | null } | null
  messages: AdminMessage[]
}
