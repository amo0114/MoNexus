import { getApiErrorCode } from '../../api/error'
import type {
  CsDutyStatus,
  MemberTicket,
  MerchantMemberSelf,
  MerchantPreSalesActionResponse,
  MerchantTicketActionResponse,
  PreSalesMerchantDetail,
  RedactedAfterActionPreSales,
  RedactedAfterActionTicket,
  ViewerAccess,
  ViewerAccessMode,
} from '../../types/support'

export const CS_DUTY_STATUS_LABELS: Record<CsDutyStatus, string> = {
  active: '接待中',
  paused: '暂离挂起',
  offline: '未开始接待',
}

export const CS_DUTY_STATUS_TONES: Record<CsDutyStatus, string> = {
  active: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]',
  paused: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]',
  offline: 'bg-[var(--color-surface)] text-[var(--color-text-muted)] border-[var(--color-border)]',
}

export const VIEWER_ACCESS_MODE_LABELS: Record<ViewerAccessMode, string> = {
  owner_handler: '店主接待',
  owner_supervision: '店主旁观',
  handler: '本人接待',
  assignee: '业务负责人',
  terminal_handler: '历史接待',
  shared_readonly: '同店共享只读',
  claimable: '待认领',
  hidden: '无权查看',
}

export function getApiErrorStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status
}

export function isAlreadyClaimedError(err: unknown): boolean {
  const code = getApiErrorCode(err)
  return code === 'ALREADY_CLAIMED' || code === 'CONVERSATION_CLAIMED_BY_OTHER'
}

export function isClaimRequiredError(err: unknown): boolean {
  return getApiErrorCode(err) === 'CONVERSATION_CLAIM_REQUIRED'
}

export function isActionForbiddenError(err: unknown): boolean {
  return getApiErrorCode(err) === 'CONVERSATION_ACTION_FORBIDDEN'
}

export function isTakeoverForbiddenError(err: unknown): boolean {
  return getApiErrorCode(err) === 'CONVERSATION_TAKEOVER_FORBIDDEN'
}

export function isDutyNotActiveError(err: unknown): boolean {
  return getApiErrorCode(err) === 'DUTY_STATUS_NOT_ACTIVE'
}

/**
 * Single-conversation 403 subcodes must NEVER evict the whole shop workbench;
 * only shop-level `403 FORBIDDEN` (membership/shop revocation) triggers global eviction.
 */
export function isConversationLevelForbiddenError(err: unknown): boolean {
  return (
    isClaimRequiredError(err)
    || isActionForbiddenError(err)
    || isTakeoverForbiddenError(err)
    || isDutyNotActiveError(err)
  )
}

export function isShopRevocationError(err: unknown): boolean {
  if (isConversationLevelForbiddenError(err)) return false
  const status = getApiErrorStatus(err)
  const code = getApiErrorCode(err)
  return status === 403 || code === 'FORBIDDEN'
}

export function isRedactedTicketActionResponse(
  res: MerchantTicketActionResponse,
): res is RedactedAfterActionTicket {
  return res.accessState === 'redacted_after_action'
}

export function isRedactedPreSalesActionResponse(
  res: MerchantPreSalesActionResponse,
): res is RedactedAfterActionPreSales {
  return res.accessState === 'redacted_after_action'
}

export function resolvePreSalesViewerAccess(
  self: MerchantMemberSelf,
  detail: PreSalesMerchantDetail,
  currentUserId: number | null,
  options?: { allowFreshServerDetail?: boolean },
): ViewerAccess {
  if (detail.viewerAccess) {
    // Defense-in-depth (P0-01): never trust a cached `shared_readonly` snapshot after `self.sharedReadEnabled` flipped off,
    // unless the caller proves this server detail was fetched strictly after the latest `/self` strict confirmation.
    if (
      !options?.allowFreshServerDetail
      && self.memberRole !== 'owner'
      && self.sharedReadEnabled === false
      && detail.viewerAccess.mode === 'shared_readonly'
    ) {
      return {
        mode: 'hidden',
        sharedReadEnabled: false,
        canReadFullText: false,
        canReplyPublic: false,
        canPostInternalNote: false,
        canClaim: false,
        canTakeover: false,
        canRelease: false,
        canAssign: false,
        canResolve: false,
        canClose: false,
        canEscalate: false,
        canEmitPublicReceipt: false,
        publicReceiptEpoch: null,
      }
    }
    return detail.viewerAccess
  }
  const isOwner = self.memberRole === 'owner'
  const isActive = detail.status !== 'closed'
  const isActiveClaimant = Boolean(
    detail.receptionStatus === 'human_active' && detail.claimedBy && currentUserId !== null && detail.claimedBy.id === currentUserId,
  )
  const isClaimedByOther = Boolean(
    detail.receptionStatus === 'human_active' && detail.claimedBy && (currentUserId === null || detail.claimedBy.id !== currentUserId),
  )
  const isUnclaimedActive = isActive && !isActiveClaimant && !isClaimedByOther
  return {
    mode: isActiveClaimant
      ? (isOwner ? 'owner_handler' : 'handler')
      : isOwner
        ? (isClaimedByOther ? 'owner_supervision' : 'owner_handler')
        : 'shared_readonly',
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    canReadFullText: true,
    canReplyPublic: self.canWrite && isActive && (isActiveClaimant || (!isClaimedByOther && isOwner)),
    canPostInternalNote: false,
    canClaim: self.canWrite && isUnclaimedActive,
    canTakeover: self.canWrite && isActive && isClaimedByOther && isOwner,
    canRelease: self.canWrite && isActive && detail.receptionStatus === 'human_active' && (isActiveClaimant || isOwner),
    canAssign: false,
    canResolve: false,
    canClose: self.canWrite && isActive && (isActiveClaimant || isOwner),
    canEscalate: false,
    canEmitPublicReceipt: !isClaimedByOther && (isActiveClaimant || isOwner),
    publicReceiptEpoch: null,
  }
}

export function resolveAfterSalesViewerAccess(
  self: MerchantMemberSelf,
  ticket: MemberTicket,
  currentUserId: number | null,
  options?: { allowFreshServerDetail?: boolean },
): ViewerAccess {
  if (ticket.viewerAccess) {
    // Defense-in-depth (P0-01): never trust a cached `shared_readonly` snapshot after `self.sharedReadEnabled` flipped off,
    // unless the caller proves this server detail was fetched strictly after the latest `/self` strict confirmation.
    if (
      !options?.allowFreshServerDetail
      && self.memberRole !== 'owner'
      && self.sharedReadEnabled === false
      && ticket.viewerAccess.mode === 'shared_readonly'
    ) {
      return {
        mode: 'hidden',
        sharedReadEnabled: false,
        canReadFullText: false,
        canReplyPublic: false,
        canPostInternalNote: false,
        canClaim: false,
        canTakeover: false,
        canRelease: false,
        canAssign: false,
        canResolve: false,
        canClose: false,
        canEscalate: false,
        canEmitPublicReceipt: false,
        publicReceiptEpoch: null,
      }
    }
    return ticket.viewerAccess
  }
  const isOwner = self.memberRole === 'owner'
  const isActive = ticket.status === 'open' || ticket.status === 'waiting_requester'
  const notClosed = ticket.status !== 'closed'
  const notEscalated = !ticket.escalatedAt
  const isActiveClaimant = Boolean(
    ticket.receptionStatus === 'human_active' && ticket.claimedBy && currentUserId !== null && ticket.claimedBy.id === currentUserId,
  )
  const isClaimedByOther = Boolean(
    ticket.receptionStatus === 'human_active' && ticket.claimedBy && (currentUserId === null || ticket.claimedBy.id !== currentUserId),
  )
  const isAssignee = Boolean(ticket.assignee && currentUserId !== null && ticket.assignee.id === currentUserId)
  const isUnclaimedActive = isActive && !isActiveClaimant && !isClaimedByOther
  const hasResolutionRole = isOwner || (ticket.assignee ? isAssignee : isActiveClaimant)
  return {
    mode: isActiveClaimant
      ? (isOwner ? 'owner_handler' : 'handler')
      : isOwner
        ? (isClaimedByOther ? 'owner_supervision' : 'owner_handler')
        : isAssignee
          ? 'assignee'
          : 'shared_readonly',
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    canReadFullText: true,
    canReplyPublic: self.canWrite && isActive && (isActiveClaimant || (!isClaimedByOther && (isOwner || isAssignee))),
    canPostInternalNote: self.canWrite && notClosed && (isOwner || isActiveClaimant || isAssignee),
    canClaim: self.canWrite && isUnclaimedActive,
    canTakeover: self.canWrite && isActive && isClaimedByOther && isOwner,
    canRelease: self.canWrite && notClosed && ticket.receptionStatus === 'human_active' && (isActiveClaimant || isOwner),
    canAssign: self.canWrite && notClosed && (isOwner || isAssignee || (!ticket.assignee && isActiveClaimant)),
    canResolve: self.canWrite && isActive && notEscalated && hasResolutionRole,
    canClose: self.canWrite && notClosed && notEscalated && hasResolutionRole,
    canEscalate: self.canWrite && isActive && notEscalated && (isOwner || isAssignee || isActiveClaimant),
    canEmitPublicReceipt: !isClaimedByOther && (isActiveClaimant || isAssignee || isOwner),
    publicReceiptEpoch: null,
  }
}
