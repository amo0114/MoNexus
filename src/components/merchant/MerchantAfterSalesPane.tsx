import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, Headset, Package, PanelRight, User, X } from 'lucide-react'
import {
  claimMemberTicket,
  fetchMemberAttachment,
  getMemberTicket,
  listAssignableMembers,
  markMemberTicketRead,
  memberAssign,
  memberClose,
  memberEscalate,
  memberReply,
  memberResolve,
  releaseMemberTicket,
  updateDutyStatus,
} from '../../api/merchantSupport'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import {
  maxMessageIdOf,
  mergeMessagesById,
  useCsDegradedPolling,
} from '../../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { useChatBottomAnchor } from '../../hooks/useChatBottomAnchor'
import { useMerchantReadReceiptDwell } from '../../hooks/useMerchantReadReceiptDwell'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { IntentKey } from '../../utils/governance'
import { formatBadgeCount } from '../../utils/orderAttention'
import ConfirmDialog from '../ui/ConfirmDialog'
import EmptyState from '../ui/EmptyState'
import ErrorState from '../ui/ErrorState'
import SideSheet from '../ui/SideSheet'
import { Skeleton } from '../ui/Skeleton'
import ReplyComposer from '../support/ReplyComposer'
import TicketThread, { memberThread } from '../support/TicketThread'
import {
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
  CHAT_TONAL_ACTION_BUTTON_CLASS,
} from '../support/chatStyles'
import {
  formatOptimisticPreviewText,
  shouldVisuallyHideOptimisticMessage,
  type OptimisticOutgoingMessage,
} from '../support/optimisticOutgoing'
import { isEligibleBuyerMessageForMerchantReceipt } from '../support/readReceipt'
import {
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from '../support/supportLabels'
import type { ThreadPreviewProjectionUpdate } from '../support/threadPreviewOverlay'
import { CS_PRESENCE_STATE_LABELS } from './MerchantCsTeamPresenceStrip'
import { MerchantCsReceptionBar, StrictModeClaimRequiredCard } from './MerchantCsReceptionBar'
import {
  CS_DUTY_STATUS_LABELS,
  getApiErrorStatus,
  isAlreadyClaimedError,
  isClaimRequiredError,
  isDutyNotActiveError,
  isRedactedTicketActionResponse,
  isShopRevocationError,
  resolveAfterSalesViewerAccess,
} from './merchantCsAccess'
import type {
  CrossChannelWaitingAlertInfo,
  MerchantProjectionAuthGuard,
  MerchantRowWatermark,
  MerchantThreadRevocationReason,
  MerchantThreadScopeSnapshot,
  MerchantThreadUnreadableWatermark,
} from './merchantWorkbenchTypes'
import type {
  AssignableMember,
  MemberTicket,
  MerchantMemberSelf,
  MerchantShopPresenceView,
  MerchantSupportLastMessagePreview,
  MerchantTicketActionResponse,
  TicketStatus,
} from '../../types/support'

const MEMBER_STATUS: Record<TicketStatus, string> = {
  open: '待回复',
  waiting_requester: '等待买家',
  resolved: '已解决',
  closed: '已关闭',
}

function buildAfterSalesLastMessagePreview(ticket: MemberTicket): MerchantSupportLastMessagePreview | null {
  if (!ticket.messages || ticket.messages.length === 0) return null
  const latest = ticket.messages[ticket.messages.length - 1]
  if (!latest) return null
  const basePreview = formatOptimisticPreviewText(latest.body, latest.attachments.length)
  return {
    id: latest.id,
    kind: latest.kind,
    visibility: latest.visibility,
    author: latest.author === 'buyer' ? 'requester' : latest.author,
    senderType: latest.senderType ?? (latest.author === 'system' ? 'system' : 'human'),
    preview: latest.visibility === 'merchant_internal' ? `[店内备注] ${basePreview}` : basePreview,
    hasAttachments: latest.attachments.length > 0,
    createdAt: latest.createdAt,
  }
}

/**
 * Monotonically merges an incoming merchant ticket detail snapshot (`P2-01`):
 * - Always union-merges `messages` by ID.
 * - `receiptEffectiveAt` reflects the global admin kill-switch and is arbitrated strictly by
 *   request-start sequence (`receiptSupersededByOrder`), preventing a delayed earlier mutation
 *   response from re-enabling the dwell gate after a newer sync observed `receiptEffectiveAt: null`.
 */
export function mergeMemberTicket(
  prev: MemberTicket | null,
  incoming: MemberTicket,
  opts: {
    incremental?: boolean
    isMutation?: boolean
    headerSupersededByOrder?: boolean
    receiptSupersededByOrder?: boolean
  } = {},
): { merged: MemberTicket; authoritativeHeader: boolean; acceptedBusinessState: boolean } {
  if (!prev || prev.ticketNo !== incoming.ticketNo) {
    return { merged: incoming, authoritativeHeader: true, acceptedBusinessState: true }
  }
  const mergedMessages = mergeMessagesById(prev.messages, incoming.messages)
  const prevMaxId = maxMessageIdOf(prev.messages)
  const incomingMaxId = maxMessageIdOf(incoming.messages)
  const prevActivityMs = Date.parse(prev.lastActivityAt) || 0
  const incomingActivityMs = Date.parse(incoming.lastActivityAt) || 0
  const incomingStrictlyNewer = incomingMaxId > prevMaxId || incomingActivityMs > prevActivityMs
  const incomingStrictlyOlder =
    (!opts.incremental && incoming.messages.length > 0 && incomingMaxId < prevMaxId)
    || incomingActivityMs < prevActivityMs

  const receiptEffectiveAt = opts.receiptSupersededByOrder
    ? (prev.receiptEffectiveAt !== undefined ? prev.receiptEffectiveAt : incoming.receiptEffectiveAt)
    : (incoming.receiptEffectiveAt !== undefined ? incoming.receiptEffectiveAt : prev.receiptEffectiveAt)

  const headerIsStale =
    incomingStrictlyNewer && !incomingStrictlyOlder
      ? false
      : incomingStrictlyOlder
        ? true
        : opts.isMutation
          ? false
          : Boolean(opts.headerSupersededByOrder)

  if (headerIsStale) {
    const preserveClosed = incoming.status === 'closed' && prev.status !== 'closed'
    return {
      merged: {
        ...prev,
        receiptEffectiveAt,
        ...(preserveClosed
          ? {
              status: incoming.status,
              closedAt: incoming.closedAt,
            }
          : {}),
        messages: mergedMessages,
      },
      authoritativeHeader: false,
      acceptedBusinessState: preserveClosed,
    }
  }

  const keepPrevClosed = prev.status === 'closed' && incoming.status !== 'closed'
  return {
    merged: {
      ...incoming,
      receiptEffectiveAt,
      ...(keepPrevClosed
        ? {
            status: prev.status,
            closedAt: prev.closedAt,
          }
        : {}),
      messages: mergedMessages,
    },
    authoritativeHeader: !opts.headerSupersededByOrder,
    acceptedBusinessState: true,
  }
}

export interface MerchantAfterSalesPaneProps {
  self: MerchantMemberSelf
  shopPresence?: MerchantShopPresenceView | null
  ticketNo: string | null
  accessGenRef: MutableRefObject<number>
  strictPolicyConfirmGen?: number
  strictPolicyConfirmGenRef?: MutableRefObject<number>
  bulkAuthGen?: number
  bulkAuthGenRef?: MutableRefObject<number>
  threadRevocationGen?: number
  listDowngradeGen?: number
  occluded?: boolean
  isDesktopWorkbench?: boolean
  isWideWorkbench?: boolean
  crossChannelWaitingAlert?: CrossChannelWaitingAlertInfo | null
  allocateSyncSeq?: () => number
  getTargetRevocationGen?: (ticketNo: string) => number
  getTargetUnreadableWatermark?: (ticketNo: string) => MerchantThreadUnreadableWatermark | undefined
  observedRowWatermark?: MerchantRowWatermark | null
  onThreadProjection?: (
    ticketNo: string,
    scope: MerchantThreadScopeSnapshot,
    update: ThreadPreviewProjectionUpdate<MerchantSupportLastMessagePreview>,
    authGuard?: MerchantProjectionAuthGuard,
  ) => void
  onTargetThreadRevoked?: (
    ticketNo: string,
    scope: MerchantThreadScopeSnapshot,
    opts: { reason: MerchantThreadRevocationReason; closeIfActive: boolean; handledByActivePane?: boolean },
  ) => void
  onClose: () => void
  onChanged: () => void
  onDutyChanged?: () => void
  onAccessDenied: (message: string) => void
}

let fallbackAfterSalesSyncSeq = 0
const defaultAllocateSyncSeq = () => ++fallbackAfterSalesSyncSeq

export default function MerchantAfterSalesPane({
  self,
  shopPresence = null,
  ticketNo,
  accessGenRef,
  strictPolicyConfirmGen = 0,
  strictPolicyConfirmGenRef,
  bulkAuthGen = 0,
  bulkAuthGenRef,
  threadRevocationGen = 0,
  listDowngradeGen = 0,
  occluded = false,
  isDesktopWorkbench = false,
  isWideWorkbench = false,
  crossChannelWaitingAlert = null,
  allocateSyncSeq = defaultAllocateSyncSeq,
  getTargetRevocationGen,
  getTargetUnreadableWatermark,
  observedRowWatermark = null,
  onThreadProjection,
  onTargetThreadRevoked,
  onClose,
  onChanged,
  onDutyChanged,
  onAccessDenied,
}: MerchantAfterSalesPaneProps) {
  const showToast = useAppStore((s) => s.showToast)
  const modalDepth = useAppStore((s) => s.modalDepth)
  const me = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const allocateSyncSeqRef = useRef(allocateSyncSeq)
  allocateSyncSeqRef.current = allocateSyncSeq
  const getTargetRevocationGenRef = useRef(getTargetRevocationGen)
  getTargetRevocationGenRef.current = getTargetRevocationGen
  const getTargetUnreadableWatermarkRef = useRef(getTargetUnreadableWatermark)
  getTargetUnreadableWatermarkRef.current = getTargetUnreadableWatermark
  const onThreadProjectionRef = useRef(onThreadProjection)
  onThreadProjectionRef.current = onThreadProjection
  const onTargetThreadRevokedRef = useRef(onTargetThreadRevoked)
  onTargetThreadRevokedRef.current = onTargetThreadRevoked
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const onDutyChangedRef = useRef(onDutyChanged)
  onDutyChangedRef.current = onDutyChanged
  const onAccessDeniedRef = useRef(onAccessDenied)
  onAccessDeniedRef.current = onAccessDenied
  const localStrictPolicyConfirmGenRef = useRef(strictPolicyConfirmGen)
  localStrictPolicyConfirmGenRef.current = strictPolicyConfirmGen
  const liveStrictConfirmGenRef = strictPolicyConfirmGenRef ?? localStrictPolicyConfirmGenRef
  const localBulkAuthGenRef = useRef(bulkAuthGen)
  localBulkAuthGenRef.current = bulkAuthGen
  const liveBulkAuthGenRef = bulkAuthGenRef ?? localBulkAuthGenRef

  const [ticketState, setTicketState] = useState<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    strictPolicyConfirmGen: number
    targetRevocationGen: number
    ticket: MemberTicket
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    message: string
    notFound: boolean
    claimRequired?: boolean
  } | null>(null)
  const [membersState, setMembersState] = useState<{
    sessionKey: string | null
    merchantId: number
    members: AssignableMember[]
  } | null>(null)
  const [optimisticState, setOptimisticState] = useState<{
    scope: string
    items: OptimisticOutgoingMessage[]
  }>({ scope: '', items: [] })
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const [composerResetGen, setComposerResetGen] = useState(0)
  const [accessEpoch, setAccessEpoch] = useState(0)
  const [contextDrawerState, setContextDrawerState] = useState<{ scope: string; open: boolean }>({ scope: '', open: false })
  const [takeoverPrompt, setTakeoverPrompt] = useState<
    | { mode: 'claim' }
    | { mode: 'reply'; body: string; files: File[] }
    | null
  >(null)

  const replyIntent = useRef(new IntentKey())
  const fgLoadGenRef = useRef(0)
  const bgInFlightRef = useRef<{ reqId: number; scope: string; openGen: number } | null>(null)
  const pendingBgSyncRef = useRef(false)
  const bgReqIdRef = useRef(0)
  const membersRequestRef = useRef(0)
  const membersLoadedScopeRef = useRef<string | null>(null)
  const fetchSeqRef = useRef(0)
  const lastCommittedFetchSeqRef = useRef(0)
  const lastReceiptConfigSeqRef = useRef(0)
  /** Commit seq & activity timestamp of the latest explicit claim/takeover acquisition (R4 P0-01). */
  const lastAuthorizingMutationCommitSeqRef = useRef(0)
  const lastAuthorizingMutationActivityMsRef = useRef(0)
  const lastFgStartSeqRef = useRef(0)
  const activeFgTargetRevocationGenRef = useRef<number | null>(null)
  const activeFgRecoveryRef = useRef<{
    targetNo: string
    navGen: number
    bulkAuthGen: number
    targetRevocationGen: number
    fgGen: number
  } | null>(null)
  const lastConsumedDowngradeKeyRef = useRef<string | null>(null)
  const liveListDowngradeGenRef = useRef(listDowngradeGen)
  liveListDowngradeGenRef.current = listDowngradeGen
  const lastConsumedListDowngradeGenRef = useRef(listDowngradeGen)
  const lastHandledRowSignatureRef = useRef<string | null>(null)
  const [claimRequiredConfirmedNavScope, setClaimRequiredConfirmedNavScope] = useState<string | null>(null)
  const lastClaimRequiredSeqRef = useRef(0)
  const navGenRef = useRef(0)
  const openGenRef = useRef(0)
  const accessEpochRef = useRef(0)
  const latestTicketSnapshotRef = useRef<{
    scope: string
    ticketNo: string
    sessionKey: string | null
    merchantId: number
    targetRevocationGen: number
    ticket: MemberTicket
  } | null>(null)
  const prevAuthRef = useRef({
    merchantId: self.merchantId,
    dutyTenureKey: self.dutyTenureKey ?? null,
    memberRole: self.memberRole,
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    strictPolicyConfirmGen,
  })
  const policyRevocationGenRef = useRef(0)
  const prevAuth = prevAuthRef.current
  const cachedIsSharedReadonly =
    ticketState?.ticket.viewerAccess?.mode === 'shared_readonly'
    || latestTicketSnapshotRef.current?.ticket.viewerAccess?.mode === 'shared_readonly'
  const strictPolicyReconfirmedOnBystander =
    self.memberRole !== 'owner'
    && !self.sharedReadEnabled
    && prevAuth.strictPolicyConfirmGen !== strictPolicyConfirmGen
    && cachedIsSharedReadonly
  const authTightened =
    prevAuth.merchantId !== self.merchantId
    || prevAuth.dutyTenureKey !== (self.dutyTenureKey ?? null)
    || prevAuth.memberRole !== self.memberRole
    || (self.memberRole !== 'owner' && prevAuth.sharedReadEnabled && !self.sharedReadEnabled)
    || strictPolicyReconfirmedOnBystander
  if (authTightened) {
    policyRevocationGenRef.current += 1
  }
  prevAuthRef.current = {
    merchantId: self.merchantId,
    dutyTenureKey: self.dutyTenureKey ?? null,
    memberRole: self.memberRole,
    sharedReadEnabled: Boolean(self.sharedReadEnabled),
    strictPolicyConfirmGen,
  }
  const policyRevocationGen = policyRevocationGenRef.current

  const navScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? ''}:${policyRevocationGen}:${bulkAuthGen}:${ticketNo ?? ''}`
  const sheetScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${policyRevocationGen}:${bulkAuthGen}:${threadRevocationGen}:${ticketNo ?? ''}`
  const activeNavScopeRef = useRef<string | null>(navScope)
  const activeScopeRef = useRef<string | null>(sheetScope)
  const activeTicketNoRef = useRef<string | null>(ticketNo)
  const activeMerchantIdRef = useRef<number>(self.merchantId)
  const activeTenureKeyRef = useRef<string | null>(self.dutyTenureKey ?? null)
  const ticketRef = useRef<MemberTicket | null>(null)
  const lastReadSentRef = useRef(0)
  const mountedRef = useRef(true)

  if (activeNavScopeRef.current !== navScope) {
    activeNavScopeRef.current = navScope
    navGenRef.current += 1
    lastClaimRequiredSeqRef.current = 0
  }

  if (activeScopeRef.current !== sheetScope || activeTicketNoRef.current !== ticketNo) {
    activeScopeRef.current = sheetScope
    activeTicketNoRef.current = ticketNo
    activeMerchantIdRef.current = self.merchantId
    activeTenureKeyRef.current = self.dutyTenureKey ?? null
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    membersRequestRef.current += 1
    accessEpochRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastAuthorizingMutationCommitSeqRef.current = 0
    lastAuthorizingMutationActivityMsRef.current = 0
    lastFgStartSeqRef.current = 0
    activeFgTargetRevocationGenRef.current = null
    activeFgRecoveryRef.current = null
    lastConsumedDowngradeKeyRef.current = null
    lastConsumedListDowngradeGenRef.current = liveListDowngradeGenRef.current
    lastHandledRowSignatureRef.current = null
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    lastReadSentRef.current = 0
    replyIntent.current.reset()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openGenRef.current += 1
      fgLoadGenRef.current += 1
      bgInFlightRef.current = null
      pendingBgSyncRef.current = false
      membersRequestRef.current += 1
    }
  }, [])

  useEffect(() => {
    if (isWideWorkbench) {
      setContextDrawerState((prev) => (prev.open ? { scope: sheetScope, open: false } : prev))
    }
  }, [isWideWorkbench, sheetScope])
  const contextDrawerOpen = !isWideWorkbench && contextDrawerState.scope === sheetScope && contextDrawerState.open
  const setContextDrawerOpen = useCallback((open: boolean) => {
    setContextDrawerState({ scope: sheetScope, open })
  }, [sheetScope])

  const ticketRevokedByList = Boolean(
    ticketState && listDowngradeGen > 0 && ticketState.targetRevocationGen < listDowngradeGen,
  )
  const ticket =
    ticketNo
    && ticketState?.scope === sheetScope
    && ticketState.ticketNo === ticketNo
    && ticketState.sessionKey === currentSessionKey
    && ticketState.merchantId === self.merchantId
    && !ticketRevokedByList
      ? ticketState.ticket
      : null
  const error =
    ticketNo
    && errorState?.scope === sheetScope
    && errorState.ticketNo === ticketNo
    && errorState.sessionKey === currentSessionKey
    && errorState.merchantId === self.merchantId
      ? errorState
      : null
  const members =
    membersState && membersState.sessionKey === currentSessionKey && membersState.merchantId === self.merchantId
      ? membersState.members
      : []
  ticketRef.current =
    ticketNo
    && latestTicketSnapshotRef.current?.scope === sheetScope
    && latestTicketSnapshotRef.current.ticketNo === ticketNo
    && latestTicketSnapshotRef.current.sessionKey === currentSessionKey
    && latestTicketSnapshotRef.current.merchantId === self.merchantId
    && !(listDowngradeGen > 0 && latestTicketSnapshotRef.current.targetRevocationGen < listDowngradeGen)
      ? latestTicketSnapshotRef.current.ticket
      : ticket

  const activeOptimisticItems = useMemo(
    () => (optimisticState.scope === sheetScope ? optimisticState.items : []),
    [optimisticState, sheetScope],
  )
  const visibleOptimisticItems = useMemo(
    () =>
      ticket
        ? activeOptimisticItems.filter(
            (opt) =>
              !shouldVisuallyHideOptimisticMessage(
                opt,
                ticket.messages,
                (m) =>
                  m.author === 'merchant'
                  && m.kind === 'message'
                  && m.senderType !== 'ai'
                  && (opt.internal ? m.visibility === 'merchant_internal' : m.visibility === 'public'),
              ),
          )
        : [],
    [activeOptimisticItems, ticket],
  )

  const purgeConversationSheetCache = useCallback(() => {
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    membersRequestRef.current += 1
    accessEpochRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastAuthorizingMutationCommitSeqRef.current = 0
    lastAuthorizingMutationActivityMsRef.current = 0
    lastFgStartSeqRef.current = 0
    activeFgTargetRevocationGenRef.current = null
    activeFgRecoveryRef.current = null
    lastHandledRowSignatureRef.current = null
    lastReadSentRef.current = 0
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    replyIntent.current.reset()
    setAccessEpoch(accessEpochRef.current)
    setTicketState(null)
    setMembersState(null)
    setOptimisticState({ scope: '', items: [] })
    setTakeoverPrompt(null)
    setContextDrawerState({ scope: '', open: false })
    setCloseReason('')
    setInternal(false)
    setBusy(false)
  }, [])

  const isSupersededByUnreadableWatermark = useCallback((
    targetNo: string,
    activityAt: string | null | undefined,
  ): boolean => {
    const wm = getTargetUnreadableWatermarkRef.current?.(targetNo)
    const respMs = activityAt ? (Date.parse(activityAt) || 0) : 0
    return Boolean(wm && wm.activityMs > 0 && respMs > 0 && respMs < wm.activityMs)
  }, [])

  const handleTerminalAccessError = useCallback((
    err: unknown,
    targetNo: string,
    reqScopeSnapshot: MerchantThreadScopeSnapshot,
    reqSyncStartSeq = 0,
  ): boolean => {
    const status = getApiErrorStatus(err)
    if (isClaimRequiredError(err)) {
      purgeConversationSheetCache()
      const claimSeq = reqSyncStartSeq > 0 ? reqSyncStartSeq : allocateSyncSeqRef.current()
      if (claimSeq > lastClaimRequiredSeqRef.current) {
        lastClaimRequiredSeqRef.current = claimSeq
      }
      setClaimRequiredConfirmedNavScope(activeNavScopeRef.current)
      onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
        reason: 'claim_required',
        closeIfActive: false,
        handledByActivePane: true,
      })
      setErrorState({
        scope: activeScopeRef.current ?? '',
        ticketNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        message: getApiErrorMessage(err, '严格模式下请先认领该售后会话后再查看全文'),
        notFound: false,
        claimRequired: true,
      })
      return true
    }
    if (isShopRevocationError(err)) {
      setClaimRequiredConfirmedNavScope(null)
      lastClaimRequiredSeqRef.current = 0
      purgeConversationSheetCache()
      onAccessDeniedRef.current(getApiErrorMessage(err, '无法进入店铺工作台'))
      return true
    }
    if (status === 404) {
      setClaimRequiredConfirmedNavScope(null)
      lastClaimRequiredSeqRef.current = 0
      purgeConversationSheetCache()
      onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
        reason: 'not_found',
        closeIfActive: false,
        handledByActivePane: true,
      })
      setErrorState({
        scope: activeScopeRef.current ?? '',
        ticketNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        message: getApiErrorMessage(err, '该会话不存在或无权查看'),
        notFound: true,
        claimRequired: false,
      })
      onChangedRef.current()
      return true
    }
    if (status === 401) {
      setClaimRequiredConfirmedNavScope(null)
      lastClaimRequiredSeqRef.current = 0
      purgeConversationSheetCache()
      return true
    }
    return false
  }, [purgeConversationSheetCache])

  // P0-01: when an in-flight GET / personal /read / public receipt / reply settles AFTER switching
  // away from A (or closing/reopening A), still propagate target-level 403/404 or shop revocation
  // to the parent controller so A's cached list preview is immediately purged without disturbing B.
  const notifyLateErrorIfSameShop = useCallback((
    err: unknown,
    targetNo: string,
    reqScopeSnapshot: MerchantThreadScopeSnapshot,
    reqAccessGen: number,
  ) => {
    if (
      accessGenRef.current !== reqAccessGen
      || getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey
      || activeMerchantIdRef.current !== reqScopeSnapshot.merchantId
      || activeTenureKeyRef.current !== reqScopeSnapshot.dutyTenureKey
    ) {
      return
    }
    if (isShopRevocationError(err)) {
      onAccessDeniedRef.current(getApiErrorMessage(err, '无法进入店铺工作台'))
      return
    }
    const status = getApiErrorStatus(err)
    if (isClaimRequiredError(err) || status === 404) {
      onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
        reason: isClaimRequiredError(err) ? 'claim_required' : 'not_found',
        closeIfActive: false,
      })
      onChangedRef.current()
    }
  }, [accessGenRef])

  const commitTicketSnapshot = useCallback((
    targetNo: string,
    reqScopeSnapshot: MerchantThreadScopeSnapshot,
    incoming: MemberTicket,
    opts: {
      seq: number
      strictPolicyConfirmGen: number
      syncStartSeq: number
      incremental?: boolean
      isMutation?: boolean
      grantsClaimAuthority?: boolean
      authGuard?: MerchantProjectionAuthGuard
    },
  ): MemberTicket => {
    const headerSupersededByOrder = opts.seq < lastCommittedFetchSeqRef.current
    const receiptSupersededByOrder = opts.seq < lastReceiptConfigSeqRef.current
    const reqScope = activeScopeRef.current ?? ''
    const syncBase =
      latestTicketSnapshotRef.current
      && latestTicketSnapshotRef.current.scope === reqScope
      && latestTicketSnapshotRef.current.ticketNo === targetNo
      && latestTicketSnapshotRef.current.sessionKey === reqScopeSnapshot.sessionKey
      && latestTicketSnapshotRef.current.merchantId === reqScopeSnapshot.merchantId
        ? latestTicketSnapshotRef.current.ticket
        : null
    const syncResult = mergeMemberTicket(syncBase, incoming, {
      incremental: opts.incremental,
      isMutation: opts.isMutation,
      headerSupersededByOrder,
      receiptSupersededByOrder,
    })
    if (syncResult.authoritativeHeader && opts.seq > lastCommittedFetchSeqRef.current) {
      lastCommittedFetchSeqRef.current = opts.seq
    }
    if (
      incoming.receiptEffectiveAt !== undefined
      && !receiptSupersededByOrder
      && opts.seq > lastReceiptConfigSeqRef.current
    ) {
      lastReceiptConfigSeqRef.current = opts.seq
    }
    const committedTargetRevocationGen = opts.authGuard?.targetRevocationGen ?? (getTargetRevocationGenRef.current?.(targetNo) ?? 0)
    latestTicketSnapshotRef.current = {
      scope: reqScope,
      ticketNo: targetNo,
      sessionKey: reqScopeSnapshot.sessionKey,
      merchantId: reqScopeSnapshot.merchantId,
      targetRevocationGen: committedTargetRevocationGen,
      ticket: syncResult.merged,
    }
    ticketRef.current = syncResult.merged
    setTicketState((prev) => {
      const samePrev =
        prev
        && prev.scope === reqScope
        && prev.ticketNo === targetNo
        && prev.sessionKey === reqScopeSnapshot.sessionKey
        && prev.merchantId === reqScopeSnapshot.merchantId
          ? prev.ticket
          : null
      const { merged } = mergeMemberTicket(samePrev, incoming, {
        incremental: opts.incremental,
        isMutation: opts.isMutation,
        headerSupersededByOrder,
        receiptSupersededByOrder,
      })
      return {
        scope: reqScope,
        ticketNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        strictPolicyConfirmGen: opts.strictPolicyConfirmGen,
        targetRevocationGen: committedTargetRevocationGen,
        ticket: merged,
      }
    })

    // Publish 3-domain display-only projection for the merchant list (P1-03).
    const mergedTicket = syncResult.merged
    const canProjectText = mergedTicket.viewerAccess?.canReadFullText !== false
    const latestPreview = canProjectText ? buildAfterSalesLastMessagePreview(mergedTicket) : null
    const businessSeq =
      syncResult.acceptedBusinessState && opts.isMutation
        ? allocateSyncSeqRef.current()
        : opts.syncStartSeq
    // R4 P0-01: ONLY explicit claim/takeover acquisitions (`grantsClaimAuthority === true`)
    // can supersede a pre-commit list downgrade; ordinary replies/notes/resolves/GETs NEVER grant immunity!
    if (
      opts.grantsClaimAuthority === true
      && syncResult.acceptedBusinessState
      && canProjectText
      && businessSeq > lastAuthorizingMutationCommitSeqRef.current
    ) {
      lastAuthorizingMutationCommitSeqRef.current = businessSeq
      lastAuthorizingMutationActivityMsRef.current = Date.parse(mergedTicket.lastActivityAt) || 0
    }
    onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, {
      ...(latestPreview
        ? {
            authoritativeMessage: {
              messageId: latestPreview.id,
              lastMessage: latestPreview,
              activityAt: mergedTicket.lastActivityAt,
              seq: businessSeq,
            },
          }
        : {}),
      ...(syncResult.acceptedBusinessState
        ? {
            businessMeta: {
              seq: businessSeq,
              isMutationCommit: Boolean(opts.isMutation),
              grantsClaimAuthority: Boolean(opts.grantsClaimAuthority),
              ...(opts.grantsClaimAuthority ? { claimTargetRevocationGen: committedTargetRevocationGen } : {}),
              activityAt: mergedTicket.lastActivityAt,
              status: mergedTicket.status,
              receptionStatus: mergedTicket.receptionStatus,
              claimedBy: mergedTicket.claimedBy ?? null,
              assignee: mergedTicket.assignee,
              closedAt: mergedTicket.closedAt,
              canReadFullText: canProjectText,
            },
          }
        : {}),
    }, opts.authGuard)

    return syncResult.merged
  }, [])

  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor({
    scopeKey: ticket ? `${me?.id ?? 'guest'}:merchant-support:${ticket.ticketNo}` : null,
    itemCount: (ticket?.messages.length ?? 0) + visibleOptimisticItems.length,
    lastItemKey: visibleOptimisticItems.length > 0
      ? visibleOptimisticItems[visibleOptimisticItems.length - 1].clientId
      : ticket ? maxMessageIdOf(ticket.messages) : null,
    enabled: Boolean(ticketNo && ticket),
  })

  const reportReadIfVisible = useCallback((
    targetNo: string,
    maxId: number,
    reqScopeSnapshot: MerchantThreadScopeSnapshot = {
      sessionKey: getAuthSessionScopeKey(useAuthStore.getState()),
      merchantId: activeMerchantIdRef.current,
      dutyTenureKey: activeTenureKeyRef.current,
    },
    reqOpenGen: number = openGenRef.current,
    reqAccessGen: number = accessGenRef.current,
    reqBulkAuthGen: number = liveBulkAuthGenRef.current,
    reqTargetRevocationGen: number = getTargetRevocationGenRef.current?.(targetNo) ?? 0,
  ) => {
    if (typeof markMemberTicketRead !== 'function') return
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey) return
    if (activeMerchantIdRef.current !== reqScopeSnapshot.merchantId) return
    if (liveBulkAuthGenRef.current !== reqBulkAuthGen) return
    if ((getTargetRevocationGenRef.current?.(targetNo) ?? 0) !== reqTargetRevocationGen) return
    lastReadSentRef.current = maxId
    void markMemberTicketRead(targetNo, maxId).catch((err) => {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || liveBulkAuthGenRef.current !== reqBulkAuthGen
        || (getTargetRevocationGenRef.current?.(targetNo) ?? 0) !== reqTargetRevocationGen
        || openGenRef.current !== reqOpenGen
        || activeTicketNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqScopeSnapshot.merchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey
      ) {
        notifyLateErrorIfSameShop(err, targetNo, reqScopeSnapshot, reqAccessGen)
        return
      }
      if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot)) return
      if (lastReadSentRef.current === maxId) lastReadSentRef.current = 0
    })
  }, [accessGenRef, liveBulkAuthGenRef, handleTerminalAccessError, notifyLateErrorIfSameShop])

  const receiptEffectiveAtMs = useMemo(() => {
    const raw = ticket?.receiptEffectiveAt
    if (!raw) return null
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? null : ms
  }, [ticket?.receiptEffectiveAt])

  const receiptCandidates = useMemo(
    () =>
      (ticket?.messages ?? []).map((m) => ({
        id: m.id,
        eligible: isEligibleBuyerMessageForMerchantReceipt(m, receiptEffectiveAtMs, true),
      })),
    [ticket?.messages, receiptEffectiveAtMs],
  )

  const allowFreshServerDetail = Boolean(
    ticketState
    && ticketState.scope === sheetScope
    && ticketState.strictPolicyConfirmGen === strictPolicyConfirmGen,
  )
  const viewerAccess = useMemo(
    () => (ticket ? resolveAfterSalesViewerAccess(self, ticket, me?.id ?? null, { allowFreshServerDetail }) : null),
    [allowFreshServerDetail, me?.id, self, ticket],
  )
  const visibleTicket = ticket && viewerAccess?.canReadFullText ? ticket : null
  const selfRef = useRef(self)
  selfRef.current = self
  const meIdRef = useRef<number | null>(me?.id ?? null)
  meIdRef.current = me?.id ?? null
  const refreshDetailRef = useRef<(opts?: { background?: boolean }) => void>(() => {})

  const forceInternalReply = Boolean(viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote)
  useEffect(() => {
    if (forceInternalReply) {
      setInternal(true)
    }
  }, [forceInternalReply])

  const commitPublicReceipt = useCallback(async (publicReceiptMessageId: number) => {
    if (typeof markMemberTicketRead !== 'function') return 'ok' as const
    const currentTicket = ticketRef.current
    const targetNo = currentTicket?.ticketNo ?? activeTicketNoRef.current
    if (!targetNo || !currentTicket) return 'ok' as const
    const currentAccess = resolveAfterSalesViewerAccess(selfRef.current, currentTicket, meIdRef.current)
    if (!currentAccess.canEmitPublicReceipt || !currentAccess.publicReceiptEpoch) return 'ignored' as const
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'retryable' as const
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = liveBulkAuthGenRef.current
    const reqTargetRevocationGen = getTargetRevocationGenRef.current?.(targetNo) ?? 0
    const reqScopeSnapshot: MerchantThreadScopeSnapshot = {
      sessionKey: getAuthSessionScopeKey(useAuthStore.getState()),
      merchantId: activeMerchantIdRef.current,
      dutyTenureKey: activeTenureKeyRef.current,
    }
    const readCursorId = Math.max(
      lastReadSentRef.current,
      maxMessageIdOf(currentTicket.messages),
      publicReceiptMessageId,
    )
    if (readCursorId <= 0) return 'ok' as const
    try {
      const res = await markMemberTicketRead(targetNo, readCursorId, {
        publicReceiptMessageId,
        ...(currentAccess.publicReceiptEpoch ? { publicReceiptEpoch: currentAccess.publicReceiptEpoch } : {}),
      })
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && liveBulkAuthGenRef.current === reqBulkAuthGen
        && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
        && openGenRef.current === reqOpenGen
        && activeTicketNoRef.current === targetNo
        && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
      ) {
        lastReadSentRef.current = Math.max(lastReadSentRef.current, readCursorId)
      } else {
        return 'fatal' as const
      }
      if (
        res
        && (res.publicReceiptMessageId === null
          || (typeof res.publicReceiptMessageId === 'number' && res.publicReceiptMessageId < publicReceiptMessageId))
      ) {
        return 'ignored' as const
      }
      return 'ok' as const
    } catch (err) {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || liveBulkAuthGenRef.current !== reqBulkAuthGen
        || (getTargetRevocationGenRef.current?.(targetNo) ?? 0) !== reqTargetRevocationGen
        || openGenRef.current !== reqOpenGen
        || activeTicketNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqScopeSnapshot.merchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey
      ) {
        notifyLateErrorIfSameShop(err, targetNo, reqScopeSnapshot, reqAccessGen)
        return 'fatal' as const
      }
      if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot)) {
        return 'fatal' as const
      }
      return 'retryable' as const
    }
  }, [accessGenRef, liveBulkAuthGenRef, handleTerminalAccessError, notifyLateErrorIfSameShop])

  const canRunPublicReceiptDwell = Boolean(
    ticketNo
    && ticket
    && receiptEffectiveAtMs !== null
    && viewerAccess?.canEmitPublicReceipt
    && viewerAccess.publicReceiptEpoch,
  )

  // P2-01: ANY modal/drawer occlusion (`modalDepth > 0` or `contextDrawerOpen` or dialog) pauses dwell!
  const { registerMessageElement } = useMerchantReadReceiptDwell({
    scopeKey:
      ticket && ticketNo && viewerAccess?.publicReceiptEpoch
        ? `${sheetScope}:support:${accessEpoch}:${viewerAccess.publicReceiptEpoch}`
        : null,
    enabled: canRunPublicReceiptDwell,
    blocked: occluded || contextDrawerOpen || modalDepth > 0 || takeoverPrompt !== null,
    candidates: receiptCandidates,
    scrollContainerRef: threadScrollRef,
    onCommitReceipt: commitPublicReceipt,
    onReceiptIgnored: () => refreshDetailRef.current(),
  })

  useEffect(() => {
    if (!ticketNo || !ticket || typeof document === 'undefined') return
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const cur = ticketRef.current
      if (cur && cur.ticketNo === activeTicketNoRef.current) {
        reportReadIfVisible(cur.ticketNo, maxMessageIdOf(cur.messages))
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [ticketNo, ticket, reportReadIfVisible])

  const loadDetailRef = useRef<(opts?: { background?: boolean; isRecovery?: boolean }) => Promise<void>>(async () => {})
  const loadDetail = useCallback(async (opts?: { background?: boolean; isRecovery?: boolean }) => {
    const background = opts?.background === true
    const isRecovery = !background && opts?.isRecovery === true
    if (!ticketNo) {
      membersRequestRef.current += 1
      membersLoadedScopeRef.current = null
      latestTicketSnapshotRef.current = null
      ticketRef.current = null
      setTicketState(null)
      setMembersState(null)
      return
    }
    const targetNo = ticketNo
    const reqScope = activeScopeRef.current ?? ''
    const reqNavGen = navGenRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = liveBulkAuthGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqTargetRevocationGen = getTargetRevocationGenRef.current?.(targetNo) ?? 0
    const reqScopeSnapshot: MerchantThreadScopeSnapshot = {
      sessionKey: getAuthSessionScopeKey(useAuthStore.getState()),
      merchantId: self.merchantId,
      dutyTenureKey: self.dutyTenureKey ?? null,
    }

    // R6 P1-02: coalesce duplicate foreground recovery triggers (e.g. post-claim re-auth GET #3 +
    // subsequent readable list refreshes) onto the single in-flight recovery GET under the exact same
    // (targetNo, navGen, bulkAuthGen, targetRevocationGen) so newer triggers never cancel valid recovery.
    if (isRecovery) {
      const activeRecovery = activeFgRecoveryRef.current
      if (
        activeRecovery
        && activeRecovery.targetNo === targetNo
        && activeRecovery.navGen === reqNavGen
        && activeRecovery.bulkAuthGen === reqBulkAuthGen
        && activeRecovery.targetRevocationGen === reqTargetRevocationGen
      ) {
        return
      }
    }

    // Background incremental single-flight + trailing coalescing (independent of initial foreground GET
    // so `R5-P2` still allows a background GET to resolve ahead of a stalled foreground GET).
    if (background) {
      const activeBg = bgInFlightRef.current
      if (activeBg && activeBg.scope === reqScope && activeBg.openGen === reqOpenGen) {
        pendingBgSyncRef.current = true
        return
      }
    }

    const fgGen = background ? fgLoadGenRef.current : ++fgLoadGenRef.current
    const bgReqId = background ? ++bgReqIdRef.current : 0
    if (background) {
      bgInFlightRef.current = { reqId: bgReqId, scope: reqScope, openGen: reqOpenGen }
    } else {
      pendingBgSyncRef.current = false
      setErrorState((prev) => (prev?.ticketNo === ticketNo ? null : prev))
      activeFgRecoveryRef.current = isRecovery
        ? {
            targetNo,
            navGen: reqNavGen,
            bulkAuthGen: reqBulkAuthGen,
            targetRevocationGen: reqTargetRevocationGen,
            fgGen,
          }
        : null
    }

    const seq = ++fetchSeqRef.current
    const syncStartSeq = allocateSyncSeqRef.current()
    if (!background) {
      lastFgStartSeqRef.current = syncStartSeq
      activeFgTargetRevocationGenRef.current = reqTargetRevocationGen
    }

    const stillCurrent = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && liveBulkAuthGenRef.current === reqBulkAuthGen
      && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
      && openGenRef.current === reqOpenGen
      && activeTicketNoRef.current === targetNo
      && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
      && (background || fgGen === fgLoadGenRef.current)

    const releaseBgAndRunTrailing = () => {
      if (!background) return
      if (bgInFlightRef.current?.reqId === bgReqId) {
        bgInFlightRef.current = null
      }
      if (
        pendingBgSyncRef.current
        && mountedRef.current
        && accessGenRef.current === reqAccessGen
        && liveBulkAuthGenRef.current === reqBulkAuthGen
        && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
        && openGenRef.current === reqOpenGen
        && activeTicketNoRef.current === targetNo
        && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
      ) {
        pendingBgSyncRef.current = false
        void loadDetailRef.current({ background: true })
      }
    }

    const currentMaxId = background && ticketRef.current?.ticketNo === targetNo
      ? maxMessageIdOf(ticketRef.current.messages)
      : 0
    try {
      const next = currentMaxId > 0
        ? await getMemberTicket(targetNo, { afterMessageId: currentMaxId })
        : await getMemberTicket(targetNo)
      if (!stillCurrent()) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        return
      }
      // R4-P0: reject any in-flight `shared_readonly` detail response started before a newer `/self` strict confirmation.
      if (
        selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
        && next.viewerAccess?.mode === 'shared_readonly'
      ) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        void refreshDetailRef.current({ background: ticketRef.current !== null })
        return
      }
      // R5 P0-01: reject any detail 200 whose server activity is strictly older than an already-observed
      // `canReadFullText: false` list watermark in the current scope (NEVER commit text, overlay, or `/read`).
      if (isSupersededByUnreadableWatermark(targetNo, next.lastActivityAt)) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        if (!background && ticketRef.current === null) {
          if (syncStartSeq > lastClaimRequiredSeqRef.current) {
            lastClaimRequiredSeqRef.current = syncStartSeq
          }
          setClaimRequiredConfirmedNavScope(activeNavScopeRef.current)
          setErrorState({
            scope: activeScopeRef.current ?? '',
            ticketNo: targetNo,
            sessionKey: reqScopeSnapshot.sessionKey,
            merchantId: reqScopeSnapshot.merchantId,
            message: '严格模式下请先认领该售后会话后再查看全文',
            notFound: false,
            claimRequired: true,
          })
        }
        return
      }
      const merged = commitTicketSnapshot(targetNo, reqScopeSnapshot, next, {
        seq,
        strictPolicyConfirmGen: reqStrictConfirmGen,
        syncStartSeq,
        incremental: currentMaxId > 0,
        authGuard: {
          bulkAuthGen: reqBulkAuthGen,
          targetRevocationGen: reqTargetRevocationGen,
          strictPolicyConfirmGen: reqStrictConfirmGen,
        },
      })
      setClaimRequiredConfirmedNavScope(null)
      lastClaimRequiredSeqRef.current = 0
      setErrorState(null)
      reportReadIfVisible(
        targetNo,
        maxMessageIdOf(merged.messages),
        reqScopeSnapshot,
        reqOpenGen,
        reqAccessGen,
        reqBulkAuthGen,
        reqTargetRevocationGen,
      )
      const membersScopeToken = `${reqScopeSnapshot.sessionKey ?? 'guest'}:${reqScopeSnapshot.merchantId}:${targetNo}`
      if (membersLoadedScopeRef.current !== membersScopeToken) {
        // Dedicated members request generation (`R4-P2-01` + `R5-P2-01`):
        // triggers exactly once per active ticket scope regardless of whether foreground or background resolves first.
        membersLoadedScopeRef.current = membersScopeToken
        const membersReqId = ++membersRequestRef.current
        const membersStillCurrent = () =>
          mountedRef.current
          && accessGenRef.current === reqAccessGen
          && liveBulkAuthGenRef.current === reqBulkAuthGen
          && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
          && openGenRef.current === reqOpenGen
          && membersReqId === membersRequestRef.current
          && activeTicketNoRef.current === targetNo
          && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
        listAssignableMembers()
          .then((list) => {
            if (membersStillCurrent()) {
              setMembersState({ sessionKey: reqScopeSnapshot.sessionKey, merchantId: reqScopeSnapshot.merchantId, members: list })
            }
          })
          .catch(() => {
            if (membersStillCurrent()) {
              if (membersLoadedScopeRef.current === membersScopeToken) {
                membersLoadedScopeRef.current = null
              }
              setMembersState({ sessionKey: reqScopeSnapshot.sessionKey, merchantId: reqScopeSnapshot.merchantId, members: [] })
            }
          })
      }
      releaseBgAndRunTrailing()
    } catch (err) {
      if (!stillCurrent()) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        notifyLateErrorIfSameShop(err, targetNo, reqScopeSnapshot, reqAccessGen)
        return
      }
      if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot, syncStartSeq)) return
      if (!background) {
        setErrorState({
          scope: activeScopeRef.current ?? '',
          ticketNo: targetNo,
          sessionKey: reqScopeSnapshot.sessionKey,
          merchantId: reqScopeSnapshot.merchantId,
          message: getApiErrorMessage(err, '会话加载失败'),
          notFound: false,
        })
      } else {
        // P1-04: even while initial foreground GET is pending (`ticketRef.current === null`),
        // release background single-flight and drain any coalesced trailing refresh.
        const hasTrailing = pendingBgSyncRef.current
        releaseBgAndRunTrailing()
        if (ticketRef.current === null && !hasTrailing) {
          setErrorState((prev) => {
            // R5 P1-03: never let a transient background network error clobber an already-confirmed
            // `claimRequired` or `notFound` authorization state for this same scope/target.
            if (
              prev
              && prev.scope === (activeScopeRef.current ?? '')
              && prev.ticketNo === targetNo
              && (prev.claimRequired || prev.notFound)
            ) {
              return prev
            }
            return {
              scope: activeScopeRef.current ?? '',
              ticketNo: targetNo,
              sessionKey: reqScopeSnapshot.sessionKey,
              merchantId: reqScopeSnapshot.merchantId,
              message: getApiErrorMessage(err, '会话加载失败'),
              notFound: false,
            }
          })
        }
      }
    } finally {
      if (!background && activeFgRecoveryRef.current?.fgGen === fgGen) {
        activeFgRecoveryRef.current = null
      }
      if (!background && fgGen === fgLoadGenRef.current) {
        // R6 P1-01: only clear `activeFgTargetRevocationGenRef` when this foreground GET settled
        // under the same targetRevocationGen; if a same-batch list downgrade bumped targetRevocationGen
        // before React flushed the downgrade effect, keep the stale gen marker so the effect consumes
        // it once and triggers the single re-auth GET instead of stalling on `<Skeleton />`.
        const liveTargetRevocationGen = getTargetRevocationGenRef.current?.(targetNo) ?? 0
        if (liveTargetRevocationGen === reqTargetRevocationGen) {
          activeFgTargetRevocationGenRef.current = null
        }
      }
    }
  }, [
    ticketNo,
    accessGenRef,
    liveBulkAuthGenRef,
    liveStrictConfirmGenRef,
    commitTicketSnapshot,
    handleTerminalAccessError,
    isSupersededByUnreadableWatermark,
    notifyLateErrorIfSameShop,
    reportReadIfVisible,
    self.merchantId,
    self.dutyTenureKey,
  ])
  loadDetailRef.current = loadDetail

  const handleDetailSync = useCallback((opts?: { background?: boolean }) => {
    if (!activeTicketNoRef.current) return
    void loadDetail({ background: opts?.background ?? true })
  }, [loadDetail])
  refreshDetailRef.current = handleDetailSync
  const handleDetailSyncBg = useCallback(() => handleDetailSync({ background: true }), [handleDetailSync])
  useNotificationInvalidation('cs.merchant', handleDetailSyncBg)
  useNotificationInvalidation('all.visible', handleDetailSyncBg)
  useCsDegradedPolling({
    enabled: Boolean(ticketNo) && Boolean(ticket),
    onPoll: handleDetailSyncBg,
  })

  // Reset & initial foreground load MUST run before the observedRowWatermark downgrade effect
  // so opening an already-claimable row captures the current `targetRevocationGen` first (P0-01).
  useEffect(() => {
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    membersRequestRef.current += 1
    membersLoadedScopeRef.current = null
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastAuthorizingMutationCommitSeqRef.current = 0
    lastAuthorizingMutationActivityMsRef.current = 0
    lastFgStartSeqRef.current = 0
    activeFgTargetRevocationGenRef.current = null
    activeFgRecoveryRef.current = null
    lastConsumedDowngradeKeyRef.current = null
    lastConsumedListDowngradeGenRef.current = liveListDowngradeGenRef.current
    lastHandledRowSignatureRef.current = null
    latestTicketSnapshotRef.current = null
    ticketRef.current = null
    setTicketState(null)
    setErrorState(null)
    setMembersState(null)
    setOptimisticState({ scope: sheetScope, items: [] })
    setAccessEpoch(accessEpochRef.current)
    replyIntent.current.reset()
    setInternal(false)
    setCloseReason('')
    setBusy(false)
    setTakeoverPrompt(null)
    if (ticketNo) {
      void loadDetail()
    }
    return () => {
      openGenRef.current += 1
      fgLoadGenRef.current += 1
      bgInFlightRef.current = null
      pendingBgSyncRef.current = false
      membersRequestRef.current += 1
    }
  }, [loadDetail, ticketNo, currentSessionKey, self.merchantId, policyRevocationGen, bulkAuthGen, threadRevocationGen, sheetScope])

  useEffect(() => {
    setClaimRequiredConfirmedNavScope(null)
    lastClaimRequiredSeqRef.current = 0
  }, [navScope])

  // R7 P0-01 + P1-01: independent per-target list downgrade consumer — fires even when a same-batch
  // follow-up list omits the downgraded row (making `observedRowWatermark` become `null`), purging
  // cached full-text or an invalidated foreground GET and running exactly one fresh re-auth GET.
  useEffect(() => {
    if (!ticketNo || listDowngradeGen <= lastConsumedListDowngradeGenRef.current) return
    lastConsumedListDowngradeGenRef.current = listDowngradeGen
    const hadStaleLoadedTicket = Boolean(
      latestTicketSnapshotRef.current
      && latestTicketSnapshotRef.current.scope === sheetScope
      && latestTicketSnapshotRef.current.ticketNo === ticketNo
      && latestTicketSnapshotRef.current.targetRevocationGen < listDowngradeGen,
    )
    const fgPredatesDowngradeGen =
      activeFgTargetRevocationGenRef.current !== null
      && activeFgTargetRevocationGenRef.current < listDowngradeGen
    if (hadStaleLoadedTicket || fgPredatesDowngradeGen) {
      purgeConversationSheetCache()
      void loadDetail({ background: false })
    }
  }, [listDowngradeGen, ticketNo, sheetScope, loadDetail, purgeConversationSheetCache])

  // List -> detail immediate sync trigger, convergent downgrade re-auth, & claim-card recovery (R4/R5).
  const hasLoadedTicket = Boolean(ticket && ticket.ticketNo === ticketNo)
  const showingClaimRequiredCard = Boolean(error?.claimRequired)
  const eligibleForReadableUpgradeRecovery = Boolean(
    showingClaimRequiredCard || claimRequiredConfirmedNavScope === navScope,
  )
  useEffect(() => {
    if (!observedRowWatermark || !ticketNo) return
    if (observedRowWatermark.targetNo !== ticketNo) return

    if (!observedRowWatermark.canReadFullText) {
      const downgradeKey = `${observedRowWatermark.targetNo}:${observedRowWatermark.snapshotStartSeq}`
      if (lastConsumedDowngradeKeyRef.current === downgradeKey) return
      const wmActivityMs = Date.parse(observedRowWatermark.lastActivityAt) || 0
      const exemptByRecentClaim =
        observedRowWatermark.downgradeExemptedByClaim === true
        || (
          lastAuthorizingMutationCommitSeqRef.current > observedRowWatermark.snapshotStartSeq
          && !(
            wmActivityMs > 0
            && lastAuthorizingMutationActivityMsRef.current > 0
            && wmActivityMs > lastAuthorizingMutationActivityMsRef.current
          )
        )
      if (exemptByRecentClaim) {
        lastConsumedDowngradeKeyRef.current = downgradeKey
        return
      }
      const currentLoaded = Boolean(ticketRef.current && ticketRef.current.ticketNo === ticketNo)
      const liveTargetRevocationGen = getTargetRevocationGenRef.current?.(ticketNo) ?? 0
      const fgPredatesRevocationGen =
        activeFgTargetRevocationGenRef.current !== null
        && activeFgTargetRevocationGenRef.current !== liveTargetRevocationGen
      lastConsumedDowngradeKeyRef.current = downgradeKey
      // R4 P1-01: never re-trigger `onChanged()` from a list-originated downgrade (prevents self-feeding
      // list->downgrade->list loops), and only re-auth when cached full-text exists or the active
      // foreground GET predated a real revocation-gen transition.
      if (currentLoaded || fgPredatesRevocationGen) {
        purgeConversationSheetCache()
        void loadDetail({ background: false })
      }
      return
    }

    if (!hasLoadedTicket) {
      // R4/R5 P1-02 + P1-03: if the pane has confirmed `claimRequired` for this navScope (even if a
      // transient network error temporarily replaced the error card) and a NEWER list snapshot now
      // reports `canReadFullText === true`, trigger one deduplicated foreground reload!
      const minFreshSeq = Math.max(lastFgStartSeqRef.current, lastClaimRequiredSeqRef.current)
      if (
        eligibleForReadableUpgradeRecovery
        && !busy
        && observedRowWatermark.snapshotStartSeq > minFreshSeq
      ) {
        const recoverySig = `recover:${observedRowWatermark.targetNo}:${observedRowWatermark.snapshotStartSeq}`
        if (lastHandledRowSignatureRef.current !== recoverySig) {
          lastHandledRowSignatureRef.current = recoverySig
          void loadDetail({ background: false, isRecovery: true })
        }
      }
      return
    }
    const current = ticketRef.current
    if (!current || current.ticketNo !== ticketNo) return

    const rowMsgId = observedRowWatermark.lastMessageId ?? 0
    const curMaxId = maxMessageIdOf(current.messages)
    const rowActivityMs = Date.parse(observedRowWatermark.lastActivityAt) || 0
    const curActivityMs = Date.parse(current.lastActivityAt) || 0
    const rowAhead =
      rowMsgId > curMaxId
      || rowActivityMs > curActivityMs
      || observedRowWatermark.status !== current.status
      || (Boolean(observedRowWatermark.receptionStatus) && observedRowWatermark.receptionStatus !== (current.receptionStatus ?? ''))
    if (!rowAhead) return

    const signature = [
      observedRowWatermark.targetNo,
      observedRowWatermark.lastMessageId ?? '',
      observedRowWatermark.lastActivityAt,
      observedRowWatermark.status,
      observedRowWatermark.receptionStatus,
    ].join('|')
    if (lastHandledRowSignatureRef.current === signature) return
    lastHandledRowSignatureRef.current = signature
    void loadDetail({ background: true })
  }, [observedRowWatermark, ticketNo, hasLoadedTicket, eligibleForReadableUpgradeRecovery, busy, loadDetail, purgeConversationSheetCache])

  const loadAttachment = useCallback((id: number) => fetchMemberAttachment(ticketNo ?? '', id), [ticketNo])

  const applyTicketMutationResult = useCallback((
    targetNo: string,
    updated: MerchantTicketActionResponse,
    reqScopeSnapshot: MerchantThreadScopeSnapshot,
    reqOpenGen: number,
    reqAccessGen: number,
    reqBulkAuthGen: number,
    seq: number,
    syncStartSeq: number,
    reqStrictConfirmGen: number,
    reqTargetRevocationGen: number,
    grantsClaimAuthority: boolean,
  ): boolean => {
    if (isRedactedTicketActionResponse(updated)) {
      purgeConversationSheetCache()
      onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
        reason: 'redacted_after_action',
        closeIfActive: true,
        handledByActivePane: true,
      })
      showToast(
        updated.action === 'released'
          ? '已释放接待，严格模式下不再保留该会话全文'
          : updated.action === 'reassigned'
            ? '已更新工单负责人，严格模式下不再保留该会话全文'
            : '操作已完成，当前已无该会话全文权限',
        'info',
      )
      onCloseRef.current()
      return false
    }
    if (
      selfRef.current.memberRole !== 'owner'
      && !selfRef.current.sharedReadEnabled
      && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
      && updated.viewerAccess?.mode === 'shared_readonly'
    ) {
      purgeConversationSheetCache()
      void refreshDetailRef.current({ background: false })
      return false
    }
    const merged = commitTicketSnapshot(targetNo, reqScopeSnapshot, updated, {
      seq,
      strictPolicyConfirmGen: reqStrictConfirmGen,
      syncStartSeq,
      isMutation: true,
      grantsClaimAuthority,
      authGuard: {
        bulkAuthGen: reqBulkAuthGen,
        targetRevocationGen: reqTargetRevocationGen,
        strictPolicyConfirmGen: reqStrictConfirmGen,
      },
    })
    setClaimRequiredConfirmedNavScope(null)
    lastClaimRequiredSeqRef.current = 0
    setErrorState(null)
    reportReadIfVisible(
      targetNo,
      maxMessageIdOf(merged.messages),
      reqScopeSnapshot,
      reqOpenGen,
      reqAccessGen,
      reqBulkAuthGen,
      reqTargetRevocationGen,
    )
    return true
  }, [commitTicketSnapshot, liveStrictConfirmGenRef, purgeConversationSheetCache, reportReadIfVisible, showToast])

  async function act(
    run: () => Promise<MerchantTicketActionResponse>,
    failure: string,
    opts?: { isReleaseAction?: boolean; grantsClaimAuthority?: boolean },
  ) {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return false
    const seq = ++fetchSeqRef.current
    const syncStartSeq = allocateSyncSeqRef.current()
    const reqNavGen = navGenRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = liveBulkAuthGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqTargetRevocationGen = getTargetRevocationGenRef.current?.(targetNo) ?? 0
    const reqScopeSnapshot: MerchantThreadScopeSnapshot = {
      sessionKey: getAuthSessionScopeKey(useAuthStore.getState()),
      merchantId: self.merchantId,
      dutyTenureKey: self.dutyTenureKey ?? null,
    }
    const sameShopScope = () =>
      accessGenRef.current === reqAccessGen
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
    const stillOnSameTarget = () =>
      mountedRef.current
      && sameShopScope()
      && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
      && activeTenureKeyRef.current === reqScopeSnapshot.dutyTenureKey
      && navGenRef.current === reqNavGen
      && activeTicketNoRef.current === targetNo
    const stillShowingTarget = () =>
      stillOnSameTarget()
      && openGenRef.current === reqOpenGen
    const ownsTarget = () =>
      stillShowingTarget()
      && liveBulkAuthGenRef.current === reqBulkAuthGen
      && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
    setBusy(true)
    try {
      const updated = await run()
      let keptOpen = false
      const supersededByUnreadable =
        !isRedactedTicketActionResponse(updated)
        && isSupersededByUnreadableWatermark(targetNo, updated.lastActivityAt)
      if (ownsTarget() && !supersededByUnreadable) {
        keptOpen = applyTicketMutationResult(
          targetNo,
          updated,
          reqScopeSnapshot,
          reqOpenGen,
          reqAccessGen,
          reqBulkAuthGen,
          seq,
          syncStartSeq,
          reqStrictConfirmGen,
          reqTargetRevocationGen,
          Boolean(opts?.grantsClaimAuthority),
        )
      } else if (isRedactedTicketActionResponse(updated) && sameShopScope()) {
        // P0-02: even if the agent already switched to ticket B or closed the pane, scrub revoked A's
        // cached list preview & overlay without closing or disturbing B.
        onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
          reason: 'redacted_after_action',
          closeIfActive: false,
        })
      } else if (
        opts?.grantsClaimAuthority
        && !supersededByUnreadable
        && stillOnSameTarget()
        && liveBulkAuthGenRef.current === reqBulkAuthGen
      ) {
        // R4/R5/R6 P1-02: claim/takeover succeeded while targetRevocationGen or cache-purge openGen moved
        // underneath it (e.g. late background 403) without being superseded by a newer unreadable list:
        // NEVER commit stale text directly; trigger one coalesced foreground recovery GET!
        void loadDetail({ background: false, isRecovery: true })
      }
      if (sameShopScope()) {
        onChangedRef.current()
      }
      return keptOpen && ownsTarget()
    } catch (err) {
      const status = getApiErrorStatus(err)
      const code = getApiErrorCode(err)
      const isReleaseConflict = Boolean(opts?.isReleaseAction && status === 409 && code === 'STATE_CONFLICT')

      if (ownsTarget()) {
        if (isReleaseConflict) {
          // P0-02 (R4): release 409 STATE_CONFLICT means another tab/process already revoked
          // claim ownership — conservatively purge cached full-text & overlay and re-auth.
          purgeConversationSheetCache()
          onTargetThreadRevoked?.(targetNo, reqScopeSnapshot, {
            reason: 'release_conflict',
            closeIfActive: false,
            handledByActivePane: true,
          })
          showToast(getApiErrorMessage(err, '接待归属已变更，已为你重新核验权限'), 'warning')
          onChanged()
          void loadDetail({ background: false })
          return false
        }
        if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot, syncStartSeq)) return false
        if (isAlreadyClaimedError(err)) {
          void loadDetail({ background: true })
          if (self.memberRole === 'owner') {
            setTakeoverPrompt({ mode: 'claim' })
            return false
          }
        }
        if (isDutyNotActiveError(err)) {
          onDutyChanged?.()
        }
        showToast(getApiErrorMessage(err, failure), 'error')
      } else if (sameShopScope() && (isReleaseConflict || isClaimRequiredError(err) || status === 404 || isShopRevocationError(err))) {
        if (isShopRevocationError(err)) {
          onAccessDeniedRef.current(getApiErrorMessage(err, '无法进入店铺工作台'))
          return false
        }
        // P0-02: target-scoped late revocation cleanup for A even after switching to B or closing pane.
        onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
          reason: isReleaseConflict ? 'release_conflict' : isClaimRequiredError(err) ? 'claim_required' : 'not_found',
          closeIfActive: false,
        })
        onChangedRef.current()
      }
      return false
    } finally {
      if (stillShowingTarget()) setBusy(false)
    }
  }

  async function activateDutyAndClaim() {
    const targetNo = ticket?.ticketNo ?? ticketNo
    if (!targetNo) return
    await act(async () => {
      await updateDutyStatus({
        dutyStatus: 'active',
        ...(self.dutyStatusVersion !== undefined ? { expectedVersion: self.dutyStatusVersion } : {}),
        ...(self.dutyTenureKey ? { expectedTenureKey: self.dutyTenureKey } : {}),
      })
      onDutyChanged?.()
      return claimMemberTicket(targetNo)
    }, '开始接待并认领失败', { grantsClaimAuthority: true })
  }

  async function replyWithOptions(body: string, files: File[], takeover = false) {
    if (!ticket) return false
    const targetNo = ticket.ticketNo
    const seq = ++fetchSeqRef.current
    const syncStartSeq = allocateSyncSeqRef.current()
    const reqScope = activeScopeRef.current ?? ''
    const reqNavGen = navGenRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = liveBulkAuthGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqTargetRevocationGen = getTargetRevocationGenRef.current?.(targetNo) ?? 0
    const reqScopeSnapshot: MerchantThreadScopeSnapshot = {
      sessionKey: getAuthSessionScopeKey(useAuthStore.getState()),
      merchantId: self.merchantId,
      dutyTenureKey: self.dutyTenureKey ?? null,
    }
    const effectiveInternal = takeover
      ? false
      : (viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote
        ? true
        : internal)
    const sameShopScope = () =>
      accessGenRef.current === reqAccessGen
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
    const stillOnSameTarget = () =>
      mountedRef.current
      && sameShopScope()
      && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
      && activeTenureKeyRef.current === reqScopeSnapshot.dutyTenureKey
      && navGenRef.current === reqNavGen
      && activeTicketNoRef.current === targetNo
    const stillShowingTarget = () =>
      stillOnSameTarget()
      && openGenRef.current === reqOpenGen
    const ownsTarget = () =>
      stillShowingTarget()
      && liveBulkAuthGenRef.current === reqBulkAuthGen
      && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen

    const key = replyIntent.current.for({
      openGen: reqOpenGen,
      ticketNo: targetNo,
      body,
      internal: effectiveInternal,
      takeover,
      files: files.map((f) => [f.name, f.size]),
    })
    const priorMaxMessageId = maxMessageIdOf(ticketRef.current?.messages)
    const nowIso = new Date().toISOString()
    const clientId = `mas-opt-${seq}-${Date.now()}`
    const optimisticItem: OptimisticOutgoingMessage = {
      clientId,
      idempotencyKey: key,
      body,
      createdAt: nowIso,
      status: 'sending',
      priorMaxMessageId,
      internal: effectiveInternal,
      attachmentCount: files.length,
    }

    setOptimisticState((prev) => ({
      scope: reqScope,
      items: prev.scope === reqScope ? [...prev.items, optimisticItem] : [optimisticItem],
    }))
    if (viewerAccess?.canReadFullText) {
      const basePreview = formatOptimisticPreviewText(body, files.length)
      onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, {
        optimisticMessage: {
          clientId,
          lastMessage: {
            id: 0,
            kind: 'message',
            visibility: effectiveInternal ? 'merchant_internal' : 'public',
            author: 'merchant',
            senderType: 'human',
            preview: effectiveInternal ? `[店内备注] ${basePreview}` : basePreview,
            hasAttachments: files.length > 0,
            createdAt: nowIso,
          },
          activityAt: nowIso,
          seq: syncStartSeq,
        },
      }, {
        bulkAuthGen: reqBulkAuthGen,
        targetRevocationGen: reqTargetRevocationGen,
        strictPolicyConfirmGen: reqStrictConfirmGen,
      })
    }
    scrollThreadToBottom()

    try {
      const updated = await memberReply(
        targetNo,
        { body, internal: effectiveInternal, ...(takeover ? { takeover: true } : {}) },
        files,
        key,
      )
      let keptOpen = false
      const supersededByUnreadable =
        !isRedactedTicketActionResponse(updated)
        && isSupersededByUnreadableWatermark(targetNo, updated.lastActivityAt)
      if (ownsTarget() && !supersededByUnreadable) {
        setOptimisticState((prev) => ({
          scope: reqScope,
          items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
        }))
        onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        keptOpen = applyTicketMutationResult(
          targetNo,
          updated,
          reqScopeSnapshot,
          reqOpenGen,
          reqAccessGen,
          reqBulkAuthGen,
          seq,
          syncStartSeq,
          reqStrictConfirmGen,
          reqTargetRevocationGen,
          takeover,
        )
        if (keptOpen) {
          if (takeover) {
            setInternal(false)
            setComposerResetGen((n) => n + 1)
          }
          replyIntent.current.reset()
          scrollThreadToBottom()
        }
      } else if (sameShopScope()) {
        if (stillOnSameTarget()) {
          setOptimisticState((prev) => ({
            scope: reqScope,
            items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
          }))
        }
        if (isRedactedTicketActionResponse(updated)) {
          onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
            reason: 'redacted_after_action',
            closeIfActive: false,
          })
        } else if (
          supersededByUnreadable
          || (
            selfRef.current.memberRole !== 'owner'
            && !selfRef.current.sharedReadEnabled
            && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
            && updated.viewerAccess?.mode === 'shared_readonly'
          )
        ) {
          onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        } else {
          if (takeover && stillOnSameTarget() && liveBulkAuthGenRef.current === reqBulkAuthGen) {
            void loadDetail({ background: false, isRecovery: true })
          }
          // P1-02: post-switch 2xx MUST clear this send's optimistic preview (and project the confirmed
          // message if readable) so newer server messages on A are never masked by stale optimistic text.
          const canProjectText = updated.viewerAccess?.canReadFullText !== false
          const latestPreview = canProjectText ? buildAfterSalesLastMessagePreview(updated) : null
          const commitSeq = allocateSyncSeqRef.current()
          onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, {
            clearOptimisticClientId: clientId,
            ...(latestPreview
              ? {
                  authoritativeMessage: {
                    messageId: latestPreview.id,
                    lastMessage: latestPreview,
                    activityAt: updated.lastActivityAt,
                    seq: commitSeq,
                  },
                }
              : {}),
            businessMeta: {
              seq: commitSeq,
              isMutationCommit: true,
              grantsClaimAuthority: takeover,
              ...(takeover ? { claimTargetRevocationGen: reqTargetRevocationGen } : {}),
              activityAt: updated.lastActivityAt,
              status: updated.status,
              receptionStatus: updated.receptionStatus,
              claimedBy: updated.claimedBy ?? null,
              assignee: updated.assignee,
              closedAt: updated.closedAt,
              canReadFullText: canProjectText,
            },
          }, {
            bulkAuthGen: reqBulkAuthGen,
            targetRevocationGen: reqTargetRevocationGen,
            strictPolicyConfirmGen: reqStrictConfirmGen,
          })
        }
      }
      if (sameShopScope()) {
        onChangedRef.current()
      }
      return keptOpen && ownsTarget()
    } catch (err) {
      if (ownsTarget()) {
        setOptimisticState((prev) => ({
          scope: reqScope,
          items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
        }))
        onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot)) return false
        if (isAlreadyClaimedError(err) && self.memberRole === 'owner' && !takeover) {
          void loadDetail({ background: true })
          setTakeoverPrompt({ mode: 'reply', body, files })
          return false
        }
        if (isDutyNotActiveError(err)) {
          onDutyChangedRef.current?.()
        }
        showToast(getApiErrorMessage(err, '发送失败'), 'error')
      } else if (sameShopScope()) {
        if (stillShowingTarget()) {
          setOptimisticState((prev) => ({
            scope: reqScope,
            items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
          }))
        }
        onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        // P0-01: late reply 403/404 or shop revocation after switching away MUST still scrub A.
        notifyLateErrorIfSameShop(err, targetNo, reqScopeSnapshot, reqAccessGen)
      }
      return false
    }
  }

  function reply(body: string, files: File[]) {
    return replyWithOptions(body, files, false)
  }

  if (!ticketNo) return null

  const canReplyOrNote = Boolean(viewerAccess && (viewerAccess.canReplyPublic || viewerAccess.canPostInternalNote))
  const internalOnlyMode = Boolean(viewerAccess && !viewerAccess.canReplyPublic && viewerAccess.canPostInternalNote)
  const effectiveInternal = internalOnlyMode ? true : internal
  const canShowFooterControls = Boolean(
    canReplyOrNote || viewerAccess?.canResolve || viewerAccess?.canClose,
  )

  const contextCardContent = visibleTicket ? (
    <div className="flex flex-col gap-3 text-sm">
      <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-text)]">
          <User className="w-3.5 h-3.5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
          买家与接待信息
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
          <dt className={CHAT_MUTED_TEXT_CLASS}>工单编号</dt>
          <dd className="font-mono text-[var(--color-text)] break-all">{visibleTicket.ticketNo}</dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>分类</dt>
          <dd className="text-[var(--color-text)]">{categoryLabel(visibleTicket.category)}</dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>买家</dt>
          <dd className="text-[var(--color-text)] break-all">
            {visibleTicket.buyer.nickname ? `${visibleTicket.buyer.nickname} · ` : ''}{visibleTicket.buyer.email}
          </dd>
          {visibleTicket.receptionStatus && (
            <>
              <dt className={CHAT_MUTED_TEXT_CLASS}>接待状态</dt>
              <dd className="text-[var(--color-text)]">
                {RECEPTION_STATUS_LABELS[visibleTicket.receptionStatus]}
                {visibleTicket.claimedBy ? ` · ${visibleTicket.claimedBy.nickname ?? `客服 #${visibleTicket.claimedBy.id}`}` : ''}
              </dd>
            </>
          )}
          <dt className={CHAT_MUTED_TEXT_CLASS}>处理人</dt>
          <dd className="text-[var(--color-text)]">{visibleTicket.assignee?.nickname ?? '未分派'}</dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>创建时间</dt>
          <dd className="text-[var(--color-text)]">{formatTime(visibleTicket.createdAt)}</dd>
          {visibleTicket.escalatedAt && (
            <>
              <dt className={CHAT_MUTED_TEXT_CLASS}>平台介入</dt>
              <dd className="text-[var(--color-warning-text)] font-medium">
                {formatTime(visibleTicket.escalatedAt)} 起，结案由平台处理
              </dd>
            </>
          )}
          {visibleTicket.overdue && (
            <>
              <dt className={CHAT_MUTED_TEXT_CLASS}>SLA 提醒</dt>
              <dd className="text-[var(--color-danger-text)] font-semibold">超过 24 小时未回复</dd>
            </>
          )}
        </dl>
      </section>

      {visibleTicket.order && (
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-text)]">
            <Package className="w-3.5 h-3.5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
            关联订单上下文
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
            <dt className={CHAT_MUTED_TEXT_CLASS}>订单号</dt>
            <dd className="font-mono text-[var(--color-text)] break-all">
              {visibleTicket.order.orderNo ?? `#${visibleTicket.order.id}`}
            </dd>
            {visibleTicket.order.productNameSnapshot && (
              <>
                <dt className={CHAT_MUTED_TEXT_CLASS}>商品</dt>
                <dd className="text-[var(--color-text)] break-words font-medium">
                  {visibleTicket.order.productNameSnapshot}
                </dd>
              </>
            )}
            <dt className={CHAT_MUTED_TEXT_CLASS}>规格</dt>
            <dd className="text-[var(--color-text)]">{visibleTicket.order.offerNameSnapshot ?? '默认规格'}</dd>
            <dt className={CHAT_MUTED_TEXT_CLASS}>金额</dt>
            <dd className="text-[var(--color-points)] font-bold tabular-nums">
              {visibleTicket.order.price.toLocaleString('zh-CN')} 积分
            </dd>
            <dt className={CHAT_MUTED_TEXT_CLASS}>订单状态</dt>
            <dd className="text-[var(--color-text)]">{visibleTicket.order.status}</dd>
            <dt className={CHAT_MUTED_TEXT_CLASS}>下单时间</dt>
            <dd className="text-[var(--color-text)]">{formatTime(visibleTicket.order.createdAt)}</dd>
          </dl>
        </section>
      )}
    </div>
  ) : null

  return (
    <>
      <div
        className={
          isDesktopWorkbench
            ? 'flex-1 min-w-0 min-h-0 flex items-stretch gap-3 w-full h-full'
            : 'fixed inset-0 z-[44] overflow-y-auto overscroll-y-contain bg-[var(--color-background)] p-2 sm:p-3 flex flex-col'
        }
        data-testid="merchant-support-sheet"
      >
        {/* Center Chat Column */}
        <section
          className={
            isDesktopWorkbench
              ? 'card !p-0 flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden h-full'
              : 'card !p-0 w-full flex flex-col shrink-0'
          }
          aria-label="订单售后会话详情"
        >
          {/* Header */}
          <header className={`shrink-0 ${isDesktopWorkbench ? 'px-3 py-2' : 'px-4 py-3'} border-b border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2`}>
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {!isDesktopWorkbench && (
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  aria-label="返回列表"
                  data-testid="merchant-workbench-back"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text)] hover:border-[var(--color-primary-tint-strong)] cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              <div className="min-w-0 flex-1">
                <h2 className="font-heading text-sm sm:text-base font-bold text-[var(--color-text)] truncate">
                  {visibleTicket?.order?.productNameSnapshot ?? visibleTicket?.subject ?? '订单会话'}
                </h2>
                {visibleTicket && (
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS} truncate`}>
                    {visibleTicket.ticketNo} · {categoryLabel(visibleTicket.category)} · 买家 {visibleTicket.buyer.nickname ?? visibleTicket.buyer.email}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
              {visibleTicket && (
                <>
                  {visibleTicket.receptionStatus && (
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[visibleTicket.receptionStatus]}`}>
                      {RECEPTION_STATUS_LABELS[visibleTicket.receptionStatus]}
                    </span>
                  )}
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[visibleTicket.status]}`}>
                    {MEMBER_STATUS[visibleTicket.status]}
                  </span>
                </>
              )}
              {visibleTicket && !isWideWorkbench && (
                <button
                  type="button"
                  onClick={() => setContextDrawerOpen(!contextDrawerOpen)}
                  aria-expanded={contextDrawerOpen}
                  data-testid="merchant-workbench-context-toggle"
                  className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg inline-flex items-center gap-1 py-1 px-2 text-xs cursor-pointer`}
                >
                  <PanelRight className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">订单与信息</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                aria-label="关闭"
                title="关闭会话"
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg ${CHAT_MUTED_TEXT_CLASS} hover:text-[var(--color-text)] hover:bg-[color-mix(in_srgb,var(--color-border)_50%,transparent)] transition-colors cursor-pointer disabled:opacity-50`}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* P1-06: Mobile full-screen drill-down keeps cross-channel waiting-human alert visible & clickable */}
          {!isDesktopWorkbench && crossChannelWaitingAlert && crossChannelWaitingAlert.count > 0 && (
            <div
              role="status"
              aria-live="polite"
              data-testid="merchant-cross-channel-waiting-alert"
              className="shrink-0 border-b border-[color-mix(in_srgb,var(--color-warning-text)_30%,transparent)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] px-3 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2"
            >
              <span className="inline-flex items-center gap-1.5 font-semibold min-w-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {crossChannelWaitingAlert.targetLabel}有 {formatBadgeCount(crossChannelWaitingAlert.count)} 条未认领待人工会话
                </span>
              </span>
              <button
                type="button"
                onClick={crossChannelWaitingAlert.onJump}
                data-testid="merchant-cross-channel-jump"
                className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg inline-flex items-center gap-1 shrink-0 py-1 px-2.5 text-xs font-semibold cursor-pointer`}
              >
                <span>立即前往{crossChannelWaitingAlert.targetLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Body */}
          {error ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
              {error.claimRequired ? (
                <StrictModeClaimRequiredCard
                  channel="after_sales"
                  self={self}
                  busy={busy}
                  message={error.message}
                  onClaim={() => {
                    if (!ticketNo) return
                    void act(() => claimMemberTicket(ticketNo), '认领失败', { grantsClaimAuthority: true })
                  }}
                  onActivateAndClaim={() => void activateDutyAndClaim()}
                  onBack={onClose}
                />
              ) : error.notFound ? (
                <EmptyState icon={Headset} spotIcon="empty-support" title="会话不存在或无权查看" description={error.message} compact />
              ) : (
                <ErrorState title="会话加载失败" description={error.message} onRetry={() => void loadDetail()} testId="merchant-support-detail-error" />
              )}
            </div>
          ) : !ticket || !viewerAccess?.canReadFullText ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4" role="status" aria-label="正在加载会话" data-testid="merchant-support-detail-skeleton">
              <div className="space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
              <Skeleton className="h-20 w-5/6 rounded-xl" />
              <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
          ) : (
            <>
              {/* Compact Metadata + Reception Bar */}
              <div className={`shrink-0 ${isDesktopWorkbench ? 'px-3 py-1.5 gap-1' : 'px-4 py-2.5 gap-2'} border-b border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col`}>
                <div className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                  {ticket.receptionStatus && (
                    <span data-testid="merchant-ticket-reception" className="text-[var(--color-text)] font-medium">
                      {RECEPTION_STATUS_LABELS[ticket.receptionStatus]}
                      {ticket.claimedBy ? ` · ${ticket.claimedBy.nickname ?? `客服 #${ticket.claimedBy.id}`}` : ''}
                    </span>
                  )}
                  {!isWideWorkbench && ticket.order && (
                    <span className="truncate">
                      订单 {ticket.order.orderNo ?? `#${ticket.order.id}`} · {ticket.order.price} 积分 · {ticket.order.status}
                    </span>
                  )}
                  {ticket.escalatedAt && (
                    <span className="text-[var(--color-warning-text)] font-medium">
                      平台已介入（{formatTime(ticket.escalatedAt)}）
                    </span>
                  )}
                </div>

                {viewerAccess && (
                  <MerchantCsReceptionBar
                    channel="after_sales"
                    self={self}
                    viewerAccess={viewerAccess}
                    claimedBy={ticket.claimedBy ?? null}
                    busy={busy}
                    onClaim={typeof claimMemberTicket === 'function'
                      ? () => void act(() => claimMemberTicket(ticket.ticketNo), '认领失败', { grantsClaimAuthority: true })
                      : undefined}
                    onActivateAndClaim={typeof claimMemberTicket === 'function'
                      ? () => void activateDutyAndClaim()
                      : undefined}
                    onRelease={typeof releaseMemberTicket === 'function'
                      ? () => void act(() => releaseMemberTicket(ticket.ticketNo), '释放失败', { isReleaseAction: true })
                      : undefined}
                    onTakeover={typeof claimMemberTicket === 'function'
                      ? () => setTakeoverPrompt({ mode: 'claim' })
                      : undefined}
                    extraActions={(viewerAccess.canAssign || viewerAccess.canEscalate) ? (
                      <>
                        {viewerAccess.canAssign && (
                          <select
                            aria-label="处理人"
                            className="input appearance-none cursor-pointer w-auto !py-1 text-xs"
                            value={ticket.assignee?.id ?? ''}
                            disabled={busy}
                            onChange={(e) => {
                              const id = e.target.value ? Number(e.target.value) : null
                              void act(() => memberAssign(ticket.ticketNo, id), '分派失败')
                            }}
                          >
                            <option value="">未分派</option>
                            {(() => {
                              const liveRoster =
                                shopPresence
                                && shopPresence.self.dutyTenureKey === self.dutyTenureKey
                                && shopPresence.members.length > 0
                                  ? shopPresence.members
                                  : null
                              if (liveRoster) {
                                const initialById = new Map(members.map((m) => [m.id, m]))
                                return liveRoster.map((pm) => {
                                  const initial = initialById.get(pm.userId)
                                  const displayName =
                                    pm.nickname ?? initial?.nickname ?? pm.email ?? initial?.email ?? `成员 #${pm.userId}`
                                  const statusSuffix =
                                    pm.presenceState && pm.presenceState !== 'unknown'
                                      ? ` · ${CS_PRESENCE_STATE_LABELS[pm.presenceState]}`
                                      : pm.dutyStatus
                                        ? ` · ${CS_DUTY_STATUS_LABELS[pm.dutyStatus]}`
                                        : ''
                                  return (
                                    <option key={pm.userId} value={pm.userId}>
                                      {displayName}
                                      {pm.role === 'owner' ? '（店主）' : ''}
                                      {statusSuffix}
                                    </option>
                                  )
                                })
                              }
                              return members.map((m) => {
                                const statusSuffix =
                                  m.presenceState && m.presenceState !== 'unknown'
                                    ? ` · ${CS_PRESENCE_STATE_LABELS[m.presenceState]}`
                                    : m.dutyStatus
                                      ? ` · ${CS_DUTY_STATUS_LABELS[m.dutyStatus]}`
                                      : ''
                                return (
                                  <option key={m.id} value={m.id}>
                                    {m.nickname ?? m.email ?? `成员 #${m.id}`}
                                    {m.role === 'owner' ? '（店主）' : ''}
                                    {statusSuffix}
                                  </option>
                                )
                              })
                            })()}
                          </select>
                        )}
                        {viewerAccess.canEscalate && (
                          <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`} disabled={busy} onClick={() => void act(() => memberEscalate(ticket.ticketNo), '申请失败')}>
                            申请平台介入
                          </button>
                        )}
                      </>
                    ) : null}
                  />
                )}
              </div>

              {/* Scrollable Messages */}
              <div
                ref={threadScrollRef}
                onScroll={handleThreadScroll}
                className={
                  isDesktopWorkbench
                    ? 'flex-1 basis-0 min-h-[64px] overflow-y-auto overscroll-contain bg-[var(--color-background)] p-3 sm:p-3.5'
                    : 'max-h-[min(52dvh,420px)] overflow-y-auto bg-[var(--color-background)] p-3.5'
                }
                data-testid="merchant-support-message-list"
              >
                <div ref={threadContentRef}>
                  <TicketThread
                    items={memberThread(ticket.messages)}
                    scope="requester"
                    ticketNo={ticket.ticketNo}
                    loadAttachment={loadAttachment}
                    registerMessageElement={registerMessageElement}
                    optimisticItems={visibleOptimisticItems}
                  />
                </div>
              </div>

              {/* Pinned Composer & Resolution Controls */}
              {canShowFooterControls && (
                <div className="shrink-0 flex flex-col gap-1.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2">
                  {canReplyOrNote && (
                    <ReplyComposer
                      key={`${sheetScope}:composer:${composerResetGen}`}
                      onSubmit={reply}
                      submitLabel={effectiveInternal ? '保存店内备注' : '回复买家'}
                      placeholder={effectiveInternal ? '仅本店成员和平台可见' : '买家会收到通知'}
                      compact={isDesktopWorkbench}
                      clearWhileSending
                      extra={(
                        <label className="inline-flex items-center gap-1.5 text-xs sm:text-sm cursor-pointer text-[var(--color-text)]">
                          <input
                            type="checkbox"
                            checked={effectiveInternal}
                            disabled={internalOnlyMode}
                            onChange={(e) => setInternal(e.target.checked)}
                          />
                          店内备注{internalOnlyMode ? '（当前仅可记录店内备注）' : ''}
                        </label>
                      )}
                    />
                  )}
                  {(viewerAccess?.canResolve || viewerAccess?.canClose) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {viewerAccess?.canResolve && (
                        <button
                          type="button"
                          className={`${CHAT_TONAL_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`}
                          disabled={busy}
                          onClick={() => void act(() => memberResolve(ticket.ticketNo), '操作失败')}
                        >
                          标记已解决
                        </button>
                      )}
                      {viewerAccess?.canClose && (
                        <>
                          <input className="input flex-1 min-w-[140px] !py-1 text-xs" placeholder="关闭原因（买家不可见）" value={closeReason} maxLength={500} onChange={(e) => setCloseReason(e.target.value)} />
                          <button
                            type="button"
                            className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`}
                            disabled={busy || !closeReason.trim()}
                            onClick={async () => { if (await act(() => memberClose(ticket.ticketNo, closeReason.trim()), '关闭失败')) setCloseReason('') }}
                          >
                            关闭会话
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        {/* Right Order & Buyer Context Rail (>=1280px 3-column workbench) */}
        {isWideWorkbench && visibleTicket && (
          <aside
            className="w-[276px] 2xl:w-[296px] shrink-0 min-h-0 card !p-0 flex flex-col overflow-hidden"
            aria-label="订单与买家上下文"
            data-testid="merchant-workbench-context-rail"
          >
            <div className="shrink-0 px-3.5 py-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
              <h3 className="font-heading text-xs font-bold text-[var(--color-text)]">订单与买家上下文</h3>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5">
              {contextCardContent}
            </div>
          </aside>
        )}
      </div>

      {/* Collapsible Context Drawer (<1280px) */}
      {!isWideWorkbench && visibleTicket && (
        <SideSheet
          open={contextDrawerOpen}
          onOpenChange={setContextDrawerOpen}
          title="订单与买家上下文"
          description={visibleTicket.ticketNo}
          testId="merchant-context-drawer"
        >
          {contextCardContent}
        </SideSheet>
      )}

      <ConfirmDialog
        open={takeoverPrompt !== null}
        onOpenChange={(open) => { if (!open) setTakeoverPrompt(null) }}
        title="确认接管当前会话？"
        description={`该会话当前由「${ticket?.claimedBy?.nickname ?? '其他客服'}」接待中。确认后将立即改由你接待${takeoverPrompt?.mode === 'reply' ? '并发送回复' : ''}。`}
        confirmLabel="确认接管"
        onConfirm={async () => {
          const current = takeoverPrompt
          setTakeoverPrompt(null)
          if (!ticket || !current) return
          if (current.mode === 'reply') {
            await replyWithOptions(current.body, current.files, true)
          } else {
            await act(() => claimMemberTicket(ticket.ticketNo, { takeover: true }), '接管失败', { grantsClaimAuthority: true })
          }
        }}
      />
    </>
  )
}
