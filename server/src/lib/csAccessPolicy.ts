import { Prisma } from '@prisma/client'

/**
 * Pure, module-dependency-free Multi-CS P1 access control policy (`server/src/lib/`).
 *
 * Shared cleanly by `support`, `preSales`, and `notifications` without introducing
 * any cross-module cycle under AG-05 (`orders -> notifications`, so `notifications`
 * must never import `support` / `preSales` / `merchantGovernance`).
 */

export const CS_DUTY_STATUSES = ['active', 'paused', 'offline'] as const
export type CsDutyStatus = (typeof CS_DUTY_STATUSES)[number]

export const CS_POLICY_MODES = ['strict', 'shared_read'] as const
export type CsPolicyMode = (typeof CS_POLICY_MODES)[number]

export const CS_POLICY_REASON_CODES = [
  'owner_enable_collaboration',
  'owner_disable_strict_default',
  'owner_policy_update',
  'owner_force_takeover',
] as const
export type CsPolicyReasonCode = (typeof CS_POLICY_REASON_CODES)[number]

export const CS_POLICY_AUDIT_ACTIONS = [
  'shared_read_toggled',
  'owner_takeover_pre_sales',
  'owner_takeover_after_sales',
] as const
export type CsPolicyAuditAction = (typeof CS_POLICY_AUDIT_ACTIONS)[number]

export type ViewerAccessMode =
  | 'owner_handler'
  | 'owner_supervision'
  | 'handler'
  | 'assignee'
  | 'terminal_handler'
  | 'shared_readonly'
  | 'claimable'
  | 'hidden'

export type ViewerAccess = {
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

export type CsMemberActor = {
  userId: number
  merchantId: number
  memberRole: 'owner' | 'staff'
  /** Active `MerchantStaff.id` for staff members; `null` for the shop owner. */
  staffId: number | null
  canRead: boolean
  canWrite: boolean
}

export type CsDutyStateRowSnapshot = {
  staffId: number | null
  dutyStatus: string
  statusUpdatedAt: Date
  version: number
} | null

export type EffectiveCsDutyState = {
  dutyStatus: CsDutyStatus
  version: number
  statusUpdatedAt: Date | null
  dutyTenureKey: string
  isCurrentTenure: boolean
}

/**
 * P1 force takeover is owner-only; isolated as a single predicate so future
 * authorized-supervisor org management can extend one place cleanly.
 */
export function canForceTakeover(member: Pick<CsMemberActor, 'memberRole'>): boolean {
  return member.memberRole === 'owner'
}

/** Unforgeable shop+tenure identifier used for `PUT /duty-status` dual CAS. */
export function buildDutyTenureKey(
  member: Pick<CsMemberActor, 'merchantId' | 'memberRole' | 'staffId'>,
): string {
  if (member.memberRole === 'owner') {
    return `m:${member.merchantId}:owner`
  }
  return `m:${member.merchantId}:staff:${member.staffId ?? 0}`
}

export function normalizeCsDutyStatus(raw: string | null | undefined): CsDutyStatus {
  if (raw === 'active' || raw === 'paused' || raw === 'offline') return raw
  return 'offline'
}

/**
 * Single read model for `MerchantCsDutyState`:
 * - Absent rows OR rows stamped with a prior `MerchantStaff.id` tenure always evaluate as
 *   `offline` (never inheriting prior-tenure `active` status after legacy revocation).
 * - Stored `version` stays strictly monotonic across tenures (`0` when absent).
 */
export function readEffectiveDutyState(
  row: CsDutyStateRowSnapshot,
  member: Pick<CsMemberActor, 'merchantId' | 'memberRole' | 'staffId'>,
): EffectiveCsDutyState {
  const dutyTenureKey = buildDutyTenureKey(member)
  const isCurrentTenure = row !== null && (
    member.memberRole === 'owner'
      ? row.staffId === null
      : member.staffId !== null && row.staffId === member.staffId
  )
  if (isCurrentTenure && row) {
    return {
      dutyStatus: normalizeCsDutyStatus(row.dutyStatus),
      version: row.version,
      statusUpdatedAt: row.statusUpdatedAt,
      dutyTenureKey,
      isCurrentTenure: true,
    }
  }
  return {
    dutyStatus: 'offline',
    version: row ? row.version : 0,
    statusUpdatedAt: null,
    dutyTenureKey,
    isCurrentTenure: false,
  }
}

export function isValidPublicReceiptEpoch(
  provided: string | null | undefined,
  expected: string | null,
): boolean {
  return Boolean(expected && typeof provided === 'string' && provided.length > 0 && provided === expected)
}

export type PreSalesAccessSubject = {
  merchantId: number
  buyerUserId: number
  status: string // open | grace | closed
  receptionStatus: string // unclaimed | ai_replied | waiting_human | human_active
  claimedByUserId: number | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
}

export type PreSalesAccessFacts = {
  isSameShop: boolean
  isOwnBuyer: boolean
  isOwner: boolean
  isActiveLifecycle: boolean
  isTerminalLifecycle: boolean
  isActiveClaimant: boolean
  isClaimedByOther: boolean
  isUnclaimedActiveQueue: boolean
  isTerminalHandler: boolean
  canReadFullText: boolean
  canDiscover: boolean
  canEmitPublicReceipt: boolean
  publicReceiptEpoch: string | null
  viewerAccess: ViewerAccess
}

export function evaluatePreSalesAccess(
  member: CsMemberActor,
  conv: PreSalesAccessSubject,
  options: {
    sharedReadEnabled: boolean
    /** True when service-period grace logically ended even if graceCloseCron has not yet marked closed. */
    logicalClosed?: boolean
  },
): PreSalesAccessFacts {
  const isSameShop = conv.merchantId === member.merchantId
  const isOwnBuyer = conv.buyerUserId === member.userId
  const isOwner = member.memberRole === 'owner'
  const isTerminalLifecycle = conv.status === 'closed' || Boolean(options.logicalClosed)
  const isActiveLifecycle = !isTerminalLifecycle && (conv.status === 'open' || conv.status === 'grace')
  const isActiveClaimant = conv.receptionStatus === 'human_active' && conv.claimedByUserId === member.userId
  const isClaimedByOther =
    conv.receptionStatus === 'human_active'
    && conv.claimedByUserId !== null
    && conv.claimedByUserId !== member.userId
  const isUnclaimedActiveQueue = isActiveLifecycle && !isActiveClaimant && !isClaimedByOther
  const isTerminalHandler =
    isTerminalLifecycle
    && conv.lastHandledByUserId === member.userId
    && (isOwner || (member.staffId !== null && conv.lastHandledStaffId === member.staffId))

  const visibleBase = isSameShop && !isOwnBuyer
  const canReadFullText = visibleBase && (
    isOwner || options.sharedReadEnabled || isActiveClaimant || isTerminalHandler
  )
  const canDiscover = visibleBase && (canReadFullText || isUnclaimedActiveQueue)

  // Non-overlapping top-to-bottom public read-receipt authority & epoch computation
  let canEmitPublicReceipt = false
  let publicReceiptEpoch: string | null = null
  if (canReadFullText) {
    if (isActiveClaimant) {
      canEmitPublicReceipt = true
      publicReceiptEpoch = `claim:${member.userId}:${conv.claimEpoch}`
    } else if (isClaimedByOther) {
      canEmitPublicReceipt = false
      publicReceiptEpoch = null
    } else if (isActiveLifecycle) {
      if (isOwner) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `unclaimed:owner:${member.userId}:${conv.claimEpoch}`
      }
    } else if (isTerminalLifecycle) {
      if (isTerminalHandler) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `terminal:handler:${member.userId}:${conv.claimEpoch}`
      } else if (isOwner && (conv.lastHandledByUserId === null || conv.lastHandledByUserId === member.userId)) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `terminal:owner:${member.userId}:${conv.claimEpoch}`
      }
    }
  }

  let mode: ViewerAccessMode = 'hidden'
  if (canReadFullText) {
    if (isActiveClaimant) mode = isOwner ? 'owner_handler' : 'handler'
    else if (isOwner) mode = isClaimedByOther ? 'owner_supervision' : 'owner_handler'
    else if (isTerminalHandler) mode = 'terminal_handler'
    else mode = 'shared_readonly'
  } else if (canDiscover) {
    mode = 'claimable'
  }

  const canReplyPublic =
    visibleBase
    && member.canWrite
    && isActiveLifecycle
    && (isActiveClaimant || (!isClaimedByOther && isOwner))

  const canClaim = visibleBase && member.canWrite && isUnclaimedActiveQueue
  const canTakeover = visibleBase && member.canWrite && isActiveLifecycle && isClaimedByOther && canForceTakeover(member)
  const canRelease =
    visibleBase
    && member.canWrite
    && isActiveLifecycle
    && conv.receptionStatus === 'human_active'
    && (isActiveClaimant || isOwner)
  const canClose = visibleBase && member.canWrite && isActiveLifecycle && (isActiveClaimant || isOwner)

  return {
    isSameShop,
    isOwnBuyer,
    isOwner,
    isActiveLifecycle,
    isTerminalLifecycle,
    isActiveClaimant,
    isClaimedByOther,
    isUnclaimedActiveQueue,
    isTerminalHandler,
    canReadFullText,
    canDiscover,
    canEmitPublicReceipt,
    publicReceiptEpoch,
    viewerAccess: {
      mode,
      sharedReadEnabled: options.sharedReadEnabled,
      canReadFullText,
      canReplyPublic,
      canPostInternalNote: false,
      canClaim,
      canTakeover,
      canRelease,
      canAssign: false,
      canResolve: false,
      canClose,
      canEscalate: false,
      canEmitPublicReceipt,
      publicReceiptEpoch,
    },
  }
}

export type AfterSalesAccessSubject = {
  channel: string
  merchantId: number | null
  requesterUserId: number
  status: string // open | waiting_requester | resolved | closed
  escalatedAt: Date | null
  assigneeUserId: number | null
  assigneeStaffId: number | null
  assignmentEpoch: number
  receptionStatus: string // unclaimed | ai_replied | waiting_human | human_active
  claimedByUserId: number | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
}

export type AfterSalesAccessFacts = {
  isSameShop: boolean
  isOwnBuyer: boolean
  isOwner: boolean
  isActiveLifecycle: boolean
  isTerminalLifecycle: boolean
  isActiveClaimant: boolean
  isClaimedByOther: boolean
  isUnclaimedActiveQueue: boolean
  isBusinessAssignee: boolean
  isTerminalHandler: boolean
  canReadFullText: boolean
  canDiscover: boolean
  canReplyPublic: boolean
  canPostInternalNote: boolean
  canAssign: boolean
  canResolve: boolean
  canResolveWithPublicNote: boolean
  canClose: boolean
  canEscalate: boolean
  canRelease: boolean
  canEmitPublicReceipt: boolean
  publicReceiptEpoch: string | null
  viewerAccess: ViewerAccess
}

export function evaluateAfterSalesAccess(
  member: CsMemberActor,
  ticket: AfterSalesAccessSubject,
  options: { sharedReadEnabled: boolean },
): AfterSalesAccessFacts {
  const isSameShop = ticket.channel === 'merchant' && ticket.merchantId === member.merchantId
  const isOwnBuyer = ticket.requesterUserId === member.userId
  const isOwner = member.memberRole === 'owner'
  const isActiveLifecycle = ticket.status === 'open' || ticket.status === 'waiting_requester'
  const isTerminalLifecycle = ticket.status === 'resolved' || ticket.status === 'closed'
  const isActiveClaimant = ticket.receptionStatus === 'human_active' && ticket.claimedByUserId === member.userId
  const isClaimedByOther =
    ticket.receptionStatus === 'human_active'
    && ticket.claimedByUserId !== null
    && ticket.claimedByUserId !== member.userId
  // Strictly excludes `resolved` and `closed` so ordinary staff can never claim terminal tickets.
  const isUnclaimedActiveQueue = isActiveLifecycle && !isActiveClaimant && !isClaimedByOther

  // Dual MerchantStaff.id tenure anchors (immune to concurrent close or legacy revokeStaff).
  const isBusinessAssignee =
    ticket.assigneeUserId === member.userId
    && (isOwner || (member.staffId !== null && ticket.assigneeStaffId === member.staffId))
  const isTerminalHandler =
    isTerminalLifecycle
    && ticket.lastHandledByUserId === member.userId
    && (isOwner || (member.staffId !== null && ticket.lastHandledStaffId === member.staffId))

  const visibleBase = isSameShop && !isOwnBuyer
  const canReadFullText = visibleBase && (
    isOwner || options.sharedReadEnabled || isActiveClaimant || isBusinessAssignee || isTerminalHandler
  )
  const canDiscover = visibleBase && (canReadFullText || isUnclaimedActiveQueue)

  // Non-overlapping top-to-bottom public read-receipt authority & dual-epoch computation
  let canEmitPublicReceipt = false
  let publicReceiptEpoch: string | null = null
  if (canReadFullText) {
    if (isActiveClaimant) {
      canEmitPublicReceipt = true
      publicReceiptEpoch = `claim:${member.userId}:${ticket.claimEpoch}`
    } else if (isClaimedByOther) {
      canEmitPublicReceipt = false
      publicReceiptEpoch = null
    } else if (isActiveLifecycle) {
      if (isOwner) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `unclaimed:owner:${member.userId}:${ticket.claimEpoch}`
      } else if (isBusinessAssignee) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `unclaimed:assignee:${member.userId}:${ticket.claimEpoch}:${ticket.assignmentEpoch}`
      }
    } else if (isTerminalLifecycle) {
      if (isTerminalHandler) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `terminal:handler:${member.userId}:${ticket.claimEpoch}`
      } else if (isBusinessAssignee) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `terminal:assignee:${member.userId}:${ticket.claimEpoch}:${ticket.assignmentEpoch}`
      } else if (isOwner && (ticket.lastHandledByUserId === null || ticket.lastHandledByUserId === member.userId)) {
        canEmitPublicReceipt = true
        publicReceiptEpoch = `terminal:owner:${member.userId}:${ticket.claimEpoch}`
      }
    }
  }

  let mode: ViewerAccessMode = 'hidden'
  if (canReadFullText) {
    if (isActiveClaimant) mode = isOwner ? 'owner_handler' : 'handler'
    else if (isOwner) mode = isClaimedByOther ? 'owner_supervision' : 'owner_handler'
    else if (isBusinessAssignee) mode = 'assignee'
    else if (isTerminalHandler) mode = 'terminal_handler'
    else mode = 'shared_readonly'
  } else if (canDiscover) {
    mode = 'claimable'
  }

  const notClosed = ticket.status !== 'closed'
  const notEscalated = ticket.escalatedAt == null
  const hasBusinessResolutionRole =
    isOwner || (ticket.assigneeUserId !== null ? isBusinessAssignee : isActiveClaimant)

  const canReplyPublic =
    visibleBase
    && member.canWrite
    && isActiveLifecycle
    && (isActiveClaimant || (!isClaimedByOther && (isOwner || isBusinessAssignee)))
  const canPostInternalNote =
    visibleBase && member.canWrite && notClosed && (isOwner || isActiveClaimant || isBusinessAssignee)
  const canClaim = visibleBase && member.canWrite && isUnclaimedActiveQueue
  const canTakeover =
    visibleBase && member.canWrite && isActiveLifecycle && isClaimedByOther && canForceTakeover(member)
  // Allows releasing legacy `resolved + human_active` as well as active claims.
  const canRelease =
    visibleBase
    && member.canWrite
    && notClosed
    && ticket.receptionStatus === 'human_active'
    && (isActiveClaimant || isOwner)
  const canAssign =
    visibleBase
    && member.canWrite
    && notClosed
    && (isOwner || isBusinessAssignee || (ticket.assigneeUserId === null && isActiveClaimant))
  const canResolve = visibleBase && member.canWrite && isActiveLifecycle && notEscalated && hasBusinessResolutionRole
  const canResolveWithPublicNote = canResolve && !isClaimedByOther
  const canClose = visibleBase && member.canWrite && notClosed && notEscalated && hasBusinessResolutionRole
  const canEscalate =
    visibleBase
    && member.canWrite
    && isActiveLifecycle
    && notEscalated
    && (isOwner || isBusinessAssignee || isActiveClaimant)

  return {
    isSameShop,
    isOwnBuyer,
    isOwner,
    isActiveLifecycle,
    isTerminalLifecycle,
    isActiveClaimant,
    isClaimedByOther,
    isUnclaimedActiveQueue,
    isBusinessAssignee,
    isTerminalHandler,
    canReadFullText,
    canDiscover,
    canReplyPublic,
    canPostInternalNote,
    canAssign,
    canResolve,
    canResolveWithPublicNote,
    canClose,
    canEscalate,
    canRelease,
    canEmitPublicReceipt,
    publicReceiptEpoch,
    viewerAccess: {
      mode,
      sharedReadEnabled: options.sharedReadEnabled,
      canReadFullText,
      canReplyPublic,
      canPostInternalNote,
      canClaim,
      canTakeover,
      canRelease,
      canAssign,
      canResolve,
      canClose,
      canEscalate,
      canEmitPublicReceipt,
      publicReceiptEpoch,
    },
  }
}

/**
 * Explicit business-direction classification for `category = 'support'` notifications.
 * Guarantees merchant-initiated platform tickets (`support.replied_requester`,
 * `support.resolved_requester`) are authorized as requester notifications rather than
 * merchant CS workbench conversations (`R2-P1-01`).
 */
export const REQUESTER_SUPPORT_NOTIFICATION_EVENTS = [
  'support.replied_requester',
  'support.resolved_requester',
  'support.merchant_replied_requester',
  'support.escalated_requester',
  'support.ai_replied_requester',
  'presales.merchant_replied_buyer',
  'presales.ai_replied_buyer',
] as const

export const MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS = [
  'support.conversation_created_merchant',
  'support.requester_replied_merchant',
  'support.platform_replied_merchant',
  'support.assigned_merchant',
  'support.escalated_merchant',
  'support.ai_handoff_merchant',
  'support.buyer_handoff_merchant',
  'support.claim_timeout_merchant',
] as const

export const MERCHANT_PRE_SALES_NOTIFICATION_EVENTS = [
  'presales.created_merchant',
  'presales.buyer_replied_merchant',
  'presales.ai_handoff_merchant',
  'presales.buyer_handoff_merchant',
  'presales.claim_timeout_merchant',
] as const

export const OWNER_ONLY_CS_NOTIFICATION_EVENTS = [
  'cs.quota_low_merchant',
  'cs.quota_exhausted_merchant',
  'cs.burn_breaker_opened_merchant',
] as const

const REQUESTER_EVENT_SET = new Set<string>(REQUESTER_SUPPORT_NOTIFICATION_EVENTS)
const MERCHANT_AFTER_SALES_SET = new Set<string>(MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS)
const MERCHANT_PRE_SALES_SET = new Set<string>(MERCHANT_PRE_SALES_NOTIFICATION_EVENTS)
const OWNER_ONLY_CS_SET = new Set<string>(OWNER_ONLY_CS_NOTIFICATION_EVENTS)

export type SupportNotificationDirection =
  | 'requester'
  | 'admin'
  | 'owner_only_cs'
  | 'merchant_after_sales'
  | 'merchant_pre_sales'
  | 'unknown_merchant'

export function classifySupportNotificationDirection(
  eventType: string,
  recipientRole: string,
): SupportNotificationDirection {
  if (recipientRole === 'admin') return 'admin'
  if (REQUESTER_EVENT_SET.has(eventType)) return 'requester'
  if (recipientRole === 'user') return 'requester'
  if (OWNER_ONLY_CS_SET.has(eventType)) return 'owner_only_cs'
  if (MERCHANT_AFTER_SALES_SET.has(eventType)) return 'merchant_after_sales'
  if (MERCHANT_PRE_SALES_SET.has(eventType)) return 'merchant_pre_sales'
  return 'unknown_merchant'
}

const PRE_SALES_GRACE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export type PreSalesPeriodGroupLogicalInput = {
  status: string
  serviceEndedAt: Date | null
  graceCloseAt: Date | null
}

export type PreSalesEntitlementLogicalInput = {
  planType: string
  status: string
  startsAt: Date
  endsAt: Date
  endedAt: Date | null
  remainingReplies: number
}

/**
 * Pure logical-expiry evaluator mirroring `customerServiceBilling/readEntitlement.ts`
 * so `notifications` can determine pre-sales logical closure without importing billing modules (AG-05).
 */
export function isPreSalesPeriodGroupLogicallyClosed(
  group: PreSalesPeriodGroupLogicalInput | null | undefined,
  entitlements: readonly PreSalesEntitlementLogicalInput[],
  dbNow: Date,
): boolean {
  if (!group || group.status === 'closed') return true
  const nowMs = dbNow.getTime()
  if (group.status === 'grace') {
    const graceCloseAt = group.graceCloseAt
      ?? (group.serviceEndedAt ? new Date(group.serviceEndedAt.getTime() + PRE_SALES_GRACE_WINDOW_MS) : null)
    return graceCloseAt !== null && nowMs >= graceCloseAt.getTime()
  }
  const hasActiveEntitlement = entitlements.some((e) => {
    if (e.planType === 'trial' && e.remainingReplies <= 0) return false
    if (e.status === 'active') return e.endsAt.getTime() > nowMs
    if (e.status === 'scheduled') return e.startsAt.getTime() <= nowMs && e.endsAt.getTime() > nowMs
    return false
  })
  if (hasActiveEntitlement) return false
  let anchor: Date | null = null
  for (const e of entitlements) {
    const candidate = e.endedAt && e.endedAt.getTime() < e.endsAt.getTime() ? e.endedAt : e.endsAt
    if (!anchor || candidate.getTime() > anchor.getTime()) {
      anchor = candidate
    }
  }
  const effectiveServiceEndedAt = anchor ?? dbNow
  const effectiveGraceCloseAt = new Date(effectiveServiceEndedAt.getTime() + PRE_SALES_GRACE_WINDOW_MS)
  return nowMs >= effectiveGraceCloseAt.getTime()
}

/**
 * SQL predicate evaluating whether alias `c` (`"PreSalesConversation"`) is logically closed at `dbNow`,
 * matching `evaluateLogicalPeriodGroup` & `isPreSalesPeriodGroupLogicallyClosed` 1-to-1.
 */
export function buildPreSalesLogicallyClosedSql(dbNow: Date): Prisma.Sql {
  return Prisma.sql`(
    c."status" = 'closed'
    OR NOT EXISTS (
      SELECT 1
      FROM "CustomerServicePeriodGroup" pg
      WHERE pg."id" = c."servicePeriodGroupId"
        AND pg."status" <> 'closed'
        AND (
          (
            pg."status" = 'grace'
            AND (
              COALESCE(pg."graceCloseAt", pg."serviceEndedAt" + INTERVAL '7 days') IS NULL
              OR COALESCE(pg."graceCloseAt", pg."serviceEndedAt" + INTERVAL '7 days') > ${dbNow}
            )
          )
          OR (
            pg."status" = 'active'
            AND (
              EXISTS (
                SELECT 1
                FROM "CustomerServiceEntitlement" e
                WHERE e."periodGroupId" = pg."id"
                  AND (
                    (e."status" = 'active' AND e."endsAt" > ${dbNow})
                    OR (e."status" = 'scheduled' AND e."startsAt" <= ${dbNow} AND e."endsAt" > ${dbNow})
                  )
                  AND (e."planType" <> 'trial' OR e."remainingReplies" > 0)
              )
              OR (
                SELECT MAX(LEAST(e."endsAt", COALESCE(e."endedAt", e."endsAt")))
                FROM "CustomerServiceEntitlement" e
                WHERE e."periodGroupId" = pg."id"
              ) IS NULL
              OR (
                SELECT MAX(LEAST(e."endsAt", COALESCE(e."endedAt", e."endsAt")))
                FROM "CustomerServiceEntitlement" e
                WHERE e."periodGroupId" = pg."id"
              ) + INTERVAL '7 days' > ${dbNow}
            )
          )
        )
    )
  )`
}
