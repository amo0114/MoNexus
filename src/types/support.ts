export type TicketStatus = 'open' | 'waiting_requester' | 'resolved' | 'closed'
export type RequesterRole = 'user' | 'merchant'
export type AppealOutcome = 'upheld' | 'released'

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
  appealOutcome: AppealOutcome | null
  escalatedAt: string | null
  firstResponseDueAt: string
  firstRespondedAt: string | null
}

export interface RequesterMessage {
  id: number
  kind: 'message' | 'event'
  author: 'requester' | 'platform' | 'merchant' | 'system'
  body: string
  eventCode: string | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface RequesterTicket extends TicketSummary {
  /** Order conversations only: merchant replies are shown as "店铺名 · 客服". */
  merchantName: string | null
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
  platformRespondedAt: string | null
  overdue: boolean
  version: number
}

export interface AdminMessage {
  id: number
  kind: 'message' | 'event'
  visibility: 'public' | 'internal' | 'merchant_internal'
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
  /** Only on ban appeals: the full ban record, including the internal reason. */
  ban: {
    id: string
    reasonCode: string
    reason: string | null
    startsAt: string | null
    expiresAt: string | null
    createdAt: string
    releasedAt: string | null
    releaseReason: string | null
    creator: Person | null
  } | null
}

/** What a banned user may see: category code and dates, never the internal reason. */
export interface BanAppealOverview {
  ban: { id: string; reasonCode: string; startsAt: string; expiresAt: string | null }
  appeal: RequesterTicket | null
}

/** Merchant-side view of an order conversation; buyer data is masked, delivery content absent. */
export interface MemberTicketSummary {
  ticketNo: string
  category: string
  subject: string
  status: TicketStatus
  order: {
    id: number
    orderNo: string | null
    productNameSnapshot: string | null
    offerNameSnapshot: string | null
    status: string
    deliveryModeSnapshot: string | null
    createdAt: string
    price: number
  } | null
  buyer: { email: string; nickname: string | null }
  assignee: { id: number; nickname: string | null } | null
  escalatedAt: string | null
  firstResponseDueAt: string
  firstRespondedAt: string | null
  overdue: boolean
  createdAt: string
  lastActivityAt: string
  resolvedAt: string | null
  autoCloseAt: string | null
  closedAt: string | null
}

export interface MemberMessage {
  id: number
  kind: 'message' | 'event'
  visibility: 'public' | 'merchant_internal'
  author: 'buyer' | 'merchant' | 'platform' | 'system'
  authorName: string | null
  body: string
  eventCode: string | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface MemberTicket extends MemberTicketSummary {
  messages: MemberMessage[]
}

export interface MerchantMemberSelf {
  merchantId: number
  merchantName: string
  memberRole: 'owner' | 'staff'
  canWrite: boolean
}

export interface AssignableMember {
  id: number
  nickname: string | null
  email: string | null
  role: 'owner' | 'staff'
}

export interface StaffOverview {
  staff: Array<{ id: number; createdAt: string; user: { id: number; email: string; nickname: string | null } }>
  invites: Array<{ id: number; createdAt: string; expiresAt: string }>
  limit: number
  /** False covers paused/ineligible shops. Optional during rolling frontend/backend updates. */
  canInviteStaff?: boolean
}
