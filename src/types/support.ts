export type TicketStatus = 'open' | 'waiting_requester' | 'resolved' | 'closed'
export type RequesterRole = 'user' | 'merchant'
export type AppealOutcome = 'upheld' | 'released'
export type ReceptionStatus = 'unclaimed' | 'ai_replied' | 'waiting_human' | 'human_active'
export type SenderType = 'human' | 'ai' | 'system'
export type CsDutyStatus = 'active' | 'paused' | 'offline'
export type CsPresenceMode = 'redis' | 'degraded' | 'disabled'
export type CsPresenceState =
  | 'online'
  | 'away'
  | 'paused'
  | 'standby'
  | 'offline'
  | 'unknown'
export type ShopCsStatusValue = 'human_online' | 'human_away' | 'human_offline' | 'unknown'

export interface BuyerShopCsStatus {
  status: ShopCsStatusValue
  presenceMode: CsPresenceMode
}

export interface MerchantPresenceMember {
  userId: number
  nickname: string | null
  email: string | null
  role: 'owner' | 'staff'
  dutyStatus: CsDutyStatus
  dutyStatusUpdatedAt: string | null
  isConnected: boolean | null
  presenceState: CsPresenceState
  activeLeaseCount: number | null
}

export interface MerchantShopPresenceView {
  presenceMode: CsPresenceMode
  asOf: string
  leaseTtlMs: number
  heartbeatIntervalMs: number
  shopStatus: ShopCsStatusValue
  summary: {
    totalMembers: number
    onlineActiveCount: number | null
    onlinePausedCount: number | null
    disconnectedActiveCount: number | null
    connectedCount: number | null
  }
  self: {
    userId: number
    dutyStatus: CsDutyStatus
    dutyTenureKey: string
    isConnected: boolean | null
    presenceState: CsPresenceState
    activeLeaseCount: number | null
  }
  members: MerchantPresenceMember[]
}

export interface MerchantPresenceHeartbeatResponse {
  ok: boolean
  presenceMode: CsPresenceMode
  leaseId: string
  dutyTenureKey: string
  activeLeaseCount: number | null
  leaseExpiresAt: string | null
  leaseTtlMs: number
  heartbeatIntervalMs: number
  shopPresence: MerchantShopPresenceView | null
}

export interface MerchantPresenceReleaseResponse {
  ok: boolean
  presenceMode: CsPresenceMode
  released: boolean
}

export type ViewerAccessMode =
  | 'owner_handler'
  | 'owner_supervision'
  | 'handler'
  | 'assignee'
  | 'terminal_handler'
  | 'shared_readonly'
  | 'claimable'
  | 'hidden'

export interface ViewerAccess {
  mode: ViewerAccessMode
  sharedReadEnabled: boolean
  canReadFullText: boolean
  canReplyPublic: boolean
  canPostInternalNote: boolean
  canClaim: boolean
  canTakeover: boolean
  canRelease: boolean
  canAssign: boolean
  canResolve: boolean
  canClose: boolean
  canEscalate: boolean
  canEmitPublicReceipt: boolean
  publicReceiptEpoch: string | null
}

export interface TicketAttachment {
  id: number
  mimeType: string
  size: number
}

export interface SupportLastMessagePreview {
  id: number
  kind: 'message' | 'event'
  author: 'requester' | 'merchant' | 'platform' | 'system'
  senderType: SenderType
  preview: string
  hasAttachments: boolean
  createdAt: string
}

export interface MerchantSupportLastMessagePreview extends Omit<SupportLastMessagePreview, 'author'> {
  author: 'buyer' | 'requester' | 'merchant' | 'platform' | 'system'
  visibility: 'public' | 'merchant_internal'
}

export interface PreSalesLastMessagePreview {
  id: number
  kind: 'message' | 'event' | 'product_card'
  author: 'buyer' | 'merchant' | 'system'
  senderType: SenderType
  preview: string
  hasAttachments: false
  createdAt: string
}

export interface PeerReadReceipt {
  lastReadMessageId: number
}

export interface TicketSummary {
  ticketNo: string
  channel: string
  requesterRole: RequesterRole
  category: string
  subject: string
  status: TicketStatus
  order: { id: number; orderNo: string | null } | null
  merchantName?: string | null
  merchantAvatarUrl?: string | null
  createdAt: string
  lastActivityAt: string
  lastVisibleActivityAt?: string
  resolvedAt: string | null
  autoCloseAt: string | null
  closedAt: string | null
  closeReason: string | null
  appealOutcome: AppealOutcome | null
  escalatedAt: string | null
  firstResponseDueAt: string
  firstRespondedAt: string | null
  receptionStatus?: ReceptionStatus
  unreadCount?: number
  lastMessage?: SupportLastMessagePreview | null
  readByCounterparty?: boolean | null
}

export interface RequesterMessage {
  id: number
  kind: 'message' | 'event'
  author: 'requester' | 'platform' | 'merchant' | 'system'
  senderType?: SenderType
  authorDisplayName?: string | null
  body: string
  eventCode: string | null
  aiDisclosureVersion?: string | null
  knowledgeVersionId?: number | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface RequesterTicket extends TicketSummary {
  /** Order conversations only: merchant replies are shown as "店铺名 · 客服" / "店铺名 · AI 客服". */
  merchantName: string | null
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  shopCsStatus?: BuyerShopCsStatus
  peerReadReceipt?: PeerReadReceipt | null
  messages: RequesterMessage[]
}

export interface OpenOrderConversationContext {
  ticketNo: string | null
  aiEnabled: boolean
  aiDisclosureVersion: string | null
  serviceHoursText: string | null
}

export interface SupportUnreadSummary {
  preSalesUnread: number
  afterSalesUnread: number
  platformTicketUnread: number
  totalUnread: number
}

export type InboxChannelFilter = 'all' | 'pre_sales' | 'after_sales' | 'platform'
export type InboxStatusFilter = 'all' | 'active' | 'closed'
export type InboxItemChannel = 'pre_sales' | 'after_sales' | 'platform'
export type InboxSourceType = 'pre_sales' | 'support'

export interface UnifiedInboxOrderSummary {
  id: number
  orderNo: string | null
  productName: string | null
}

export interface UnifiedInboxItem {
  key: string
  sourceType: InboxSourceType
  sourceId: number
  channel: InboxItemChannel
  businessNo: string
  routePath: string
  title: string
  subtitle: string | null
  merchantId: number | null
  merchantName: string | null
  merchantAvatarUrl: string | null
  requesterRole: RequesterRole | null
  category: string | null
  subject: string | null
  order: UnifiedInboxOrderSummary | null
  sourceProduct: PreSalesProductBrief | null
  status: 'open' | 'grace' | 'waiting_requester' | 'resolved' | 'closed'
  receptionStatus: ReceptionStatus | string
  escalatedAt: string | null
  closedAt: string | null
  graceCloseAt: string | null
  createdAt: string
  lastVisibleActivityAt: string
  unreadCount: number
  lastMessage: PreSalesLastMessagePreview | SupportLastMessagePreview | null
  readByCounterparty: boolean | null
}

export interface UnifiedInboxResponse {
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  unreadSummary: SupportUnreadSummary
}

export interface MerchantUnreadSummary {
  merchantId?: number
  dutyTenureKey?: string
  preSalesUnread: number
  afterSalesUnread: number
  totalUnread: number
  preSalesWaitingHuman?: number
  afterSalesWaitingHuman?: number
  totalWaitingHuman?: number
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
  senderType?: SenderType
  author: Person | null
  body: string
  eventCode: string | null
  aiDisclosureVersion?: string | null
  knowledgeVersionId?: number | null
  citedKnowledgeItemIds?: string[] | null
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
  receptionStatus?: ReceptionStatus
  claimedBy?: { id: number; nickname: string | null } | null
  claimedAt?: string | null
  claimExpiresAt?: string | null
  unreadCount?: number
  lastMessage?: MerchantSupportLastMessagePreview | null
  viewerAccess?: ViewerAccess
}

export interface MemberMessage {
  id: number
  kind: 'message' | 'event'
  visibility: 'public' | 'merchant_internal'
  author: 'buyer' | 'merchant' | 'platform' | 'system'
  senderType?: SenderType
  authorName: string | null
  body: string
  eventCode: string | null
  knowledgeVersionId?: number | null
  citedKnowledgeItemIds?: string[] | null
  createdAt: string
  attachments: TicketAttachment[]
}

export interface MemberTicket extends MemberTicketSummary {
  accessState?: 'full'
  receiptEffectiveAt?: string | null
  messages: MemberMessage[]
}

export interface RedactedAfterActionTicket {
  accessState: 'redacted_after_action'
  action: 'released' | 'reassigned' | 'resolved' | 'closed' | 'escalated'
  ticketNo: string
  status: TicketStatus
  receptionStatus: ReceptionStatus
  viewerAccess: ViewerAccess
}

export type MerchantTicketActionResponse = MemberTicket | RedactedAfterActionTicket

export interface MerchantMemberSelf {
  merchantId: number
  merchantName: string
  memberRole: 'owner' | 'staff'
  canWrite: boolean
  canManageTeamPolicy?: boolean
  sharedReadEnabled?: boolean
  dutyStatus?: CsDutyStatus
  dutyStatusVersion?: number
  dutyTenureKey?: string
  dutyStatusUpdatedAt?: string | null
}

export interface AssignableMember {
  id: number
  nickname: string | null
  email: string | null
  role: 'owner' | 'staff'
  dutyStatus?: CsDutyStatus
  dutyStatusUpdatedAt?: string | null
  isConnected?: boolean | null
  presenceState?: CsPresenceState
}

export interface DutyStatusUpdateResult {
  dutyStatus: CsDutyStatus
  statusUpdatedAt: string | null
  version: number
  dutyTenureKey: string
  releasedPreSalesCount: number
  releasedAfterSalesCount: number
}

export interface MerchantCsPolicyAuditItem {
  id: number
  action: 'shared_read_toggled' | 'owner_takeover_pre_sales' | 'owner_takeover_after_sales' | string
  previousMode: string | null
  nextMode: string | null
  targetRef: string | null
  previousClaimant: { id: number; nickname: string | null } | null
  nextClaimant: { id: number; nickname: string | null } | null
  reasonCode: string
  actor: { id: number; nickname: string | null }
  createdAt: string
}

export interface MerchantCsTeamSettings {
  sharedReadEnabled: boolean
  updatedAt: string | null
  updatedBy: { id: number; nickname: string | null } | null
  canEnableSharedRead: boolean
  recentAudits: MerchantCsPolicyAuditItem[]
  changed?: boolean
}

export interface StaffOverview {
  staff: Array<{ id: number; createdAt: string; user: { id: number; email: string; nickname: string | null } }>
  invites: Array<{ id: number; createdAt: string; expiresAt: string }>
  limit: number
  /** False covers paused/ineligible shops. Optional during rolling frontend/backend updates. */
  canInviteStaff?: boolean
}

// --- Pre-sales Conversations (add-paid-customer-service-v1) ---

export type PreSalesStatus = 'open' | 'grace' | 'closed'

export interface PreSalesProductBrief {
  id: number
  name: string
  imageUrl: string | null
  price: number
}

export type PreSalesEntry =
  | {
      available: false
      reason: 'product_unavailable' | 'merchant_unavailable' | 'service_unavailable'
    }
  | {
      available: true
      merchantId: number
      merchantName: string
      serviceHoursText: string | null
      aiEnabled: boolean
      aiDisclosureVersion: string | null
      requiresLogin: boolean
      requiresEmailVerification: boolean
      canStart: boolean
      existingConversationNo: string | null
      existingSourceProductId?: number | null
      shopCsStatus?: BuyerShopCsStatus
    }

export interface PreSalesBuyerListItem {
  conversationNo: string
  merchantId: number
  merchantName: string
  merchantAvatarUrl?: string | null
  merchantStatus: string
  sourceType: 'shop' | 'product'
  initialProduct: PreSalesProductBrief | null
  sourceProduct: PreSalesProductBrief | null
  status: PreSalesStatus
  storedStatus: PreSalesStatus
  closeReason: string | null
  closedAt: string | null
  graceCloseAt: string | null
  receptionStatus: ReceptionStatus
  serviceHoursText: string | null
  unreadCount: number
  lastActivityAt: string
  lastVisibleActivityAt?: string
  createdAt: string
  lastMessage?: PreSalesLastMessagePreview | null
  readByCounterparty?: boolean | null
  viewerAccess?: ViewerAccess
}

export interface PreSalesBuyerMessage {
  id: number
  kind: 'message' | 'event' | 'product_card'
  author: 'buyer' | 'merchant' | 'system'
  senderType: SenderType
  authorDisplayName: string | null
  body: string
  eventCode: string | null
  contextProductIdSnapshot: number | null
  contextProduct: PreSalesProductBrief | null
  aiDisclosureVersion: string | null
  knowledgeVersionId: number | null
  createdAt: string
}

export interface PreSalesBuyerDetail extends PreSalesBuyerListItem {
  aiEnabled: boolean
  aiDisclosureVersion?: string | null
  shopCsStatus?: BuyerShopCsStatus
  buyerMessageEpoch: number
  peerReadReceipt?: PeerReadReceipt | null
  messages: PreSalesBuyerMessage[]
}

export interface PreSalesMerchantListItem {
  conversationNo: string
  merchantId: number
  merchantName: string
  buyer: { email: string; nickname: string | null }
  sourceType: 'shop' | 'product'
  initialProduct: PreSalesProductBrief | null
  sourceProduct: PreSalesProductBrief | null
  status: PreSalesStatus
  storedStatus: PreSalesStatus
  closeReason: string | null
  closedAt: string | null
  graceCloseAt: string | null
  receptionStatus: ReceptionStatus
  claimedBy: { id: number; nickname: string | null } | null
  claimedAt: string | null
  claimExpiresAt: string | null
  serviceHoursText: string | null
  unreadCount: number
  lastActivityAt: string
  lastVisibleActivityAt?: string
  createdAt: string
  lastMessage?: PreSalesLastMessagePreview | null
  readByCounterparty?: boolean | null
  viewerAccess?: ViewerAccess
}

export interface PreSalesMerchantMessage {
  id: number
  kind: 'message' | 'event' | 'product_card'
  author: 'buyer' | 'merchant' | 'system'
  senderType: SenderType
  authorName: string | null
  body: string
  eventCode: string | null
  contextProductIdSnapshot: number | null
  contextProduct: PreSalesProductBrief | null
  aiDisclosureVersion: string | null
  knowledgeVersionId: number | null
  citedKnowledgeItemIds: string[] | null
  createdAt: string
}

export interface PreSalesMerchantDetail extends PreSalesMerchantListItem {
  accessState?: 'full'
  buyerMessageEpoch: number
  receiptEffectiveAt?: string | null
  messages: PreSalesMerchantMessage[]
}

export interface RedactedAfterActionPreSales {
  accessState: 'redacted_after_action'
  action: 'released' | 'closed'
  conversationNo: string
  status: PreSalesStatus
  receptionStatus: ReceptionStatus
  viewerAccess: ViewerAccess
}

export type MerchantPreSalesActionResponse = PreSalesMerchantDetail | RedactedAfterActionPreSales

export interface MerchantStaffCsSummary {
  merchantId: number
  switches: {
    preSalesEnabled: boolean
    preSalesAiEnabled: boolean
    afterSalesAiEnabled: boolean
    aiPaused: boolean
    aiGraceDelaySec: number
  }
  publishedKnowledge: {
    knowledgeVersionId: number
    versionNo: number
    serviceHoursText: string | null
    faqCount: number
    publishedAt: string
  } | null
  servicePeriod: {
    periodGroupId: number | null
    logicalStatus: 'active' | 'grace' | 'closed'
    hasEffectiveActiveService: boolean
    planType: string | null
    endsAt: string | null
    remainingReplies: number
  }
}
