import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MutableRefObject } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, Bot, Headset, Loader2, Package, PanelRight, Send, User, X, XCircle } from 'lucide-react'
import { updateDutyStatus } from '../../api/merchantSupport'
import {
  claimMerchantPreSales,
  closeMerchantPreSales,
  getMerchantPreSales,
  markMerchantPreSalesRead,
  releaseMerchantPreSales,
  replyMerchantPreSales,
} from '../../api/preSales'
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
import {
  CHAT_ACTION_LINK_CLASS,
  CHAT_BUBBLE_AI_MERCHANT_CLASS,
  CHAT_BUBBLE_BASE_CLASS,
  CHAT_BUBBLE_MINE_CLASS,
  CHAT_BUBBLE_THEIRS_CLASS,
  CHAT_EVENT_ROW_CLASS,
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
  CHAT_TIME_DIVIDER_CLASS,
} from '../support/chatStyles'
import { computeChatTimeDividers } from '../support/chatTimeline'
import {
  formatOptimisticPreviewText,
  shouldVisuallyHideOptimisticMessage,
  type OptimisticOutgoingMessage,
} from '../support/optimisticOutgoing'
import { ProductSwitchTimelineEvent } from '../support/ProductContextCard'
import { isEligibleBuyerMessageForMerchantReceipt } from '../support/readReceipt'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  formatTime,
} from '../support/supportLabels'
import type { ThreadPreviewProjectionUpdate } from '../support/threadPreviewOverlay'
import {
  getApiErrorStatus,
  isAlreadyClaimedError,
  isClaimRequiredError,
  isDutyNotActiveError,
  isRedactedPreSalesActionResponse,
  isShopRevocationError,
  resolvePreSalesViewerAccess,
} from './merchantCsAccess'
import { MerchantCsReceptionBar, StrictModeClaimRequiredCard } from './MerchantCsReceptionBar'
import type {
  CrossChannelWaitingAlertInfo,
  MerchantProjectionAuthGuard,
  MerchantRowWatermark,
  MerchantThreadRevocationReason,
  MerchantThreadScopeSnapshot,
  MerchantThreadUnreadableWatermark,
} from './merchantWorkbenchTypes'
import type {
  MerchantMemberSelf,
  MerchantPreSalesActionResponse,
  PreSalesLastMessagePreview,
  PreSalesMerchantDetail,
  PreSalesMerchantMessage,
} from '../../types/support'

const PRE_SALES_EVENT_LABELS: Record<string, string> = {
  handoff_requested: '买家已申请转接人工客服',
  claimed: '客服已认领接待',
  released: '客服已释放接待',
  closed: '售前咨询已关闭',
  product_switched: '买家切换了咨询商品',
}

function buildPreSalesLastMessagePreview(detail: PreSalesMerchantDetail): PreSalesLastMessagePreview | null {
  if (!detail.messages || detail.messages.length === 0) return null
  const latest = detail.messages[detail.messages.length - 1]
  if (!latest) return null
  return {
    id: latest.id,
    kind: latest.kind,
    author: latest.author,
    senderType: latest.senderType,
    preview: latest.kind === 'product_card'
      ? `[商品] ${latest.contextProduct?.name ?? latest.body}`
      : formatOptimisticPreviewText(latest.body, 0),
    hasAttachments: false,
    createdAt: latest.createdAt,
  }
}

/**
 * Monotonically merges an incoming merchant pre-sales detail snapshot (`P2-01`):
 * - Always union-merges `messages` by ID.
 * - `receiptEffectiveAt` reflects the global admin kill-switch and is arbitrated strictly by
 *   request-start sequence (`receiptSupersededByOrder`), so a delayed earlier mutation response
 *   can never re-enable the dwell gate after a newer sync observed `receiptEffectiveAt: null`.
 * - Conversation header preserves monotonic `closed` and avoids stale mutation overwrites.
 */
function mergeMerchantPreSalesDetail(
  prev: PreSalesMerchantDetail | null,
  incoming: PreSalesMerchantDetail,
  opts: {
    incremental?: boolean
    isMutation?: boolean
    headerSupersededByOrder?: boolean
    receiptSupersededByOrder?: boolean
  } = {},
): { merged: PreSalesMerchantDetail; authoritativeHeader: boolean; acceptedBusinessState: boolean } {
  if (!prev || prev.conversationNo !== incoming.conversationNo) {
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

  // Separate config-level `receiptEffectiveAt` sequence gating from business header freshness:
  // ordinary pre-sales claim intentionally does not bump `lastActivityAt` or add a message,
  // so equal-progress mutations still apply their business state while respecting `receiptSupersededByOrder`.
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
              storedStatus: incoming.storedStatus,
              closedAt: incoming.closedAt,
              closeReason: incoming.closeReason,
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
            storedStatus: prev.storedStatus,
            closedAt: prev.closedAt,
            closeReason: prev.closeReason,
          }
        : {}),
      messages: mergedMessages,
    },
    authoritativeHeader: !opts.headerSupersededByOrder,
    acceptedBusinessState: true,
  }
}

export interface MerchantPreSalesSheetProps {
  self: MerchantMemberSelf
  conversationNo: string | null
  accessGenRef: MutableRefObject<number>
  strictPolicyConfirmGen?: number
  strictPolicyConfirmGenRef?: MutableRefObject<number>
  /** Parent-owned bulk release authorization generation (P0-02). */
  bulkAuthGen?: number
  bulkAuthGenRef?: MutableRefObject<number>
  /** Parent-owned per-thread revocation generation bumped when list observes `canReadFullText: false` (P0-02). */
  threadRevocationGen?: number
  listDowngradeGen?: number
  occluded?: boolean
  isDesktopWorkbench?: boolean
  isWideWorkbench?: boolean
  crossChannelWaitingAlert?: CrossChannelWaitingAlertInfo | null
  allocateSyncSeq?: () => number
  getTargetRevocationGen?: (conversationNo: string) => number
  getTargetUnreadableWatermark?: (conversationNo: string) => MerchantThreadUnreadableWatermark | undefined
  observedRowWatermark?: MerchantRowWatermark | null
  onThreadProjection?: (
    conversationNo: string,
    scope: MerchantThreadScopeSnapshot,
    update: ThreadPreviewProjectionUpdate<PreSalesLastMessagePreview>,
    authGuard?: MerchantProjectionAuthGuard,
  ) => void
  onTargetThreadRevoked?: (
    conversationNo: string,
    scope: MerchantThreadScopeSnapshot,
    opts: { reason: MerchantThreadRevocationReason; closeIfActive: boolean; handledByActivePane?: boolean },
  ) => void
  onClose: () => void
  onChanged: () => void
  onDutyChanged?: () => void
  onAccessDenied: (message: string) => void
}

let fallbackPreSalesSyncSeq = 0
const defaultAllocateSyncSeq = () => ++fallbackPreSalesSyncSeq

export default function MerchantPreSalesSheet({
  self,
  conversationNo,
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
}: MerchantPreSalesSheetProps) {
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

  const [detailState, setDetailState] = useState<{
    scope: string
    conversationNo: string
    sessionKey: string | null
    merchantId: number
    strictPolicyConfirmGen: number
    targetRevocationGen: number
    detail: PreSalesMerchantDetail
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    scope: string
    conversationNo: string
    sessionKey: string | null
    merchantId: number
    message: string
    notFound: boolean
    claimRequired?: boolean
  } | null>(null)
  const [optimisticState, setOptimisticState] = useState<{
    scope: string
    items: OptimisticOutgoingMessage[]
  }>({ scope: '', items: [] })
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [takeoverPrompt, setTakeoverPrompt] = useState<'claim' | 'reply' | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [contextDrawerState, setContextDrawerState] = useState<{ scope: string; open: boolean }>({ scope: '', open: false })
  const [accessEpoch, setAccessEpoch] = useState(0)

  const replyIntentRef = useRef(new IntentKey())
  const fgLoadGenRef = useRef(0)
  const bgInFlightRef = useRef<{ reqId: number; scope: string; openGen: number } | null>(null)
  const pendingBgSyncRef = useRef(false)
  const bgReqIdRef = useRef(0)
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
  const latestDetailSnapshotRef = useRef<{
    scope: string
    conversationNo: string
    sessionKey: string | null
    merchantId: number
    targetRevocationGen: number
    detail: PreSalesMerchantDetail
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
    detailState?.detail.viewerAccess?.mode === 'shared_readonly'
    || latestDetailSnapshotRef.current?.detail.viewerAccess?.mode === 'shared_readonly'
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

  const navScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? ''}:${policyRevocationGen}:${bulkAuthGen}:${conversationNo ?? ''}`
  const sheetScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${policyRevocationGen}:${bulkAuthGen}:${threadRevocationGen}:${conversationNo ?? ''}`
  const activeNavScopeRef = useRef<string | null>(navScope)
  const activeScopeRef = useRef<string | null>(sheetScope)
  const activeNoRef = useRef<string | null>(conversationNo)
  const activeMerchantIdRef = useRef<number>(self.merchantId)
  const activeTenureKeyRef = useRef<string | null>(self.dutyTenureKey ?? null)
  const detailRef = useRef<PreSalesMerchantDetail | null>(null)
  const lastReadSentRef = useRef(0)
  const mountedRef = useRef(true)

  if (activeNavScopeRef.current !== navScope) {
    activeNavScopeRef.current = navScope
    navGenRef.current += 1
    lastClaimRequiredSeqRef.current = 0
  }

  if (activeScopeRef.current !== sheetScope || activeNoRef.current !== conversationNo) {
    activeScopeRef.current = sheetScope
    activeNoRef.current = conversationNo
    activeMerchantIdRef.current = self.merchantId
    activeTenureKeyRef.current = self.dutyTenureKey ?? null
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    accessEpochRef.current += 1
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
    latestDetailSnapshotRef.current = null
    detailRef.current = null
    lastReadSentRef.current = 0
    replyIntentRef.current.reset()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openGenRef.current += 1
      fgLoadGenRef.current += 1
      bgInFlightRef.current = null
      pendingBgSyncRef.current = false
    }
  }, [])

  // Close collapsible context drawer whenever entering wide 3-column desktop mode.
  useEffect(() => {
    if (isWideWorkbench) {
      setContextDrawerState((prev) => (prev.open ? { scope: sheetScope, open: false } : prev))
    }
  }, [isWideWorkbench, sheetScope])
  const contextDrawerOpen = !isWideWorkbench && contextDrawerState.scope === sheetScope && contextDrawerState.open
  const setContextDrawerOpen = useCallback((open: boolean) => {
    setContextDrawerState({ scope: sheetScope, open })
  }, [sheetScope])

  const detailRevokedByList = Boolean(
    detailState && listDowngradeGen > 0 && detailState.targetRevocationGen < listDowngradeGen,
  )
  const detail =
    conversationNo
    && detailState?.scope === sheetScope
    && detailState.conversationNo === conversationNo
    && detailState.sessionKey === currentSessionKey
    && detailState.merchantId === self.merchantId
    && !detailRevokedByList
      ? detailState.detail
      : null
  const error =
    conversationNo
    && errorState?.scope === sheetScope
    && errorState.conversationNo === conversationNo
    && errorState.sessionKey === currentSessionKey
    && errorState.merchantId === self.merchantId
      ? errorState
      : null
  detailRef.current =
    conversationNo
    && latestDetailSnapshotRef.current?.scope === sheetScope
    && latestDetailSnapshotRef.current.conversationNo === conversationNo
    && latestDetailSnapshotRef.current.sessionKey === currentSessionKey
    && latestDetailSnapshotRef.current.merchantId === self.merchantId
    && !(listDowngradeGen > 0 && latestDetailSnapshotRef.current.targetRevocationGen < listDowngradeGen)
      ? latestDetailSnapshotRef.current.detail
      : detail

  const activeOptimisticItems = useMemo(
    () => (optimisticState.scope === sheetScope ? optimisticState.items : []),
    [optimisticState, sheetScope],
  )
  const visibleOptimisticItems = useMemo(
    () =>
      detail
        ? activeOptimisticItems.filter(
            (opt) =>
              !shouldVisuallyHideOptimisticMessage(
                opt,
                detail.messages,
                (m) => m.author === 'merchant' && m.kind === 'message' && m.senderType === 'human',
              ),
          )
        : [],
    [activeOptimisticItems, detail],
  )

  const purgeConversationSheetCache = useCallback(() => {
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    accessEpochRef.current += 1
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastAuthorizingMutationCommitSeqRef.current = 0
    lastAuthorizingMutationActivityMsRef.current = 0
    lastFgStartSeqRef.current = 0
    activeFgTargetRevocationGenRef.current = null
    activeFgRecoveryRef.current = null
    lastHandledRowSignatureRef.current = null
    lastReadSentRef.current = 0
    latestDetailSnapshotRef.current = null
    detailRef.current = null
    replyIntentRef.current.reset()
    setAccessEpoch(accessEpochRef.current)
    setDetailState(null)
    setOptimisticState({ scope: '', items: [] })
    setBody('')
    setTakeoverPrompt(null)
    setCloseOpen(false)
    setContextDrawerState({ scope: '', open: false })
    setBusy(false)
    setSending(false)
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
        conversationNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        message: getApiErrorMessage(err, '严格模式下请先认领该售前会话后再查看全文'),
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
        conversationNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        message: getApiErrorMessage(err, '该售前咨询不存在或无权查看'),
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

  const commitDetailSnapshot = useCallback((
    targetNo: string,
    reqScopeSnapshot: MerchantThreadScopeSnapshot,
    incoming: PreSalesMerchantDetail,
    opts: {
      seq: number
      strictPolicyConfirmGen: number
      syncStartSeq: number
      incremental?: boolean
      isMutation?: boolean
      grantsClaimAuthority?: boolean
      authGuard?: MerchantProjectionAuthGuard
    },
  ): PreSalesMerchantDetail => {
    const headerSupersededByOrder = opts.seq < lastCommittedFetchSeqRef.current
    const receiptSupersededByOrder = opts.seq < lastReceiptConfigSeqRef.current
    const reqScope = activeScopeRef.current ?? ''
    const syncBase =
      latestDetailSnapshotRef.current
      && latestDetailSnapshotRef.current.scope === reqScope
      && latestDetailSnapshotRef.current.conversationNo === targetNo
      && latestDetailSnapshotRef.current.sessionKey === reqScopeSnapshot.sessionKey
      && latestDetailSnapshotRef.current.merchantId === reqScopeSnapshot.merchantId
        ? latestDetailSnapshotRef.current.detail
        : null
    const syncResult = mergeMerchantPreSalesDetail(syncBase, incoming, {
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
    latestDetailSnapshotRef.current = {
      scope: reqScope,
      conversationNo: targetNo,
      sessionKey: reqScopeSnapshot.sessionKey,
      merchantId: reqScopeSnapshot.merchantId,
      targetRevocationGen: committedTargetRevocationGen,
      detail: syncResult.merged,
    }
    detailRef.current = syncResult.merged
    setDetailState((prev) => {
      const samePrev =
        prev
        && prev.scope === reqScope
        && prev.conversationNo === targetNo
        && prev.sessionKey === reqScopeSnapshot.sessionKey
        && prev.merchantId === reqScopeSnapshot.merchantId
          ? prev.detail
          : null
      const { merged } = mergeMerchantPreSalesDetail(samePrev, incoming, {
        incremental: opts.incremental,
        isMutation: opts.isMutation,
        headerSupersededByOrder,
        receiptSupersededByOrder,
      })
      return {
        scope: reqScope,
        conversationNo: targetNo,
        sessionKey: reqScopeSnapshot.sessionKey,
        merchantId: reqScopeSnapshot.merchantId,
        strictPolicyConfirmGen: opts.strictPolicyConfirmGen,
        targetRevocationGen: committedTargetRevocationGen,
        detail: merged,
      }
    })

    // Publish 3-domain display-only projection for the merchant list (P1-03):
    // - messageLayer: authoritative latest message preview (only when viewerAccess allows full text)
    // - businessMetaLayer: commit-time `commitSeq` for accepted mutations; `syncStartSeq` for GETs
    // - receiptMetaLayer: strictly `syncStartSeq` (never late mutation commitSeq)
    const mergedDetail = syncResult.merged
    const canProjectText = mergedDetail.viewerAccess?.canReadFullText !== false
    const latestPreview = canProjectText ? buildPreSalesLastMessagePreview(mergedDetail) : null
    const businessSeq =
      syncResult.acceptedBusinessState && opts.isMutation
        ? allocateSyncSeqRef.current()
        : opts.syncStartSeq
    // R4 P0-01: ONLY explicit claim/takeover acquisitions (`grantsClaimAuthority === true`)
    // can supersede a pre-commit list downgrade; ordinary replies/close/GETs NEVER grant immunity!
    if (
      opts.grantsClaimAuthority === true
      && syncResult.acceptedBusinessState
      && canProjectText
      && businessSeq > lastAuthorizingMutationCommitSeqRef.current
    ) {
      lastAuthorizingMutationCommitSeqRef.current = businessSeq
      lastAuthorizingMutationActivityMsRef.current = Date.parse(mergedDetail.lastActivityAt) || 0
    }
    onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, {
      ...(latestPreview
        ? {
            authoritativeMessage: {
              messageId: latestPreview.id,
              lastMessage: latestPreview,
              activityAt: mergedDetail.lastVisibleActivityAt ?? mergedDetail.lastActivityAt,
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
              activityAt: mergedDetail.lastActivityAt,
              status: mergedDetail.status,
              receptionStatus: mergedDetail.receptionStatus,
              claimedBy: mergedDetail.claimedBy,
              closedAt: mergedDetail.closedAt,
              graceCloseAt: mergedDetail.graceCloseAt,
              canReadFullText: canProjectText,
            },
          }
        : {}),
      ...(incoming.receiptEffectiveAt !== undefined && !receiptSupersededByOrder
        ? {
            receiptMeta: {
              seq: opts.syncStartSeq,
              readByCounterparty: mergedDetail.readByCounterparty ?? null,
              forMessageId: latestPreview?.id ?? null,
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
  } = useChatBottomAnchor<HTMLDivElement, HTMLOListElement>({
    scopeKey: detail ? `${me?.id ?? 'guest'}:merchant-presales:${detail.conversationNo}` : null,
    itemCount: (detail?.messages.length ?? 0) + visibleOptimisticItems.length,
    lastItemKey: visibleOptimisticItems.length > 0
      ? visibleOptimisticItems[visibleOptimisticItems.length - 1].clientId
      : detail ? maxMessageIdOf(detail.messages) : null,
    enabled: Boolean(conversationNo && detail),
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
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey) return
    if (activeMerchantIdRef.current !== reqScopeSnapshot.merchantId) return
    if (liveBulkAuthGenRef.current !== reqBulkAuthGen) return
    if ((getTargetRevocationGenRef.current?.(targetNo) ?? 0) !== reqTargetRevocationGen) return
    lastReadSentRef.current = maxId
    void markMerchantPreSalesRead(targetNo, maxId).catch((err) => {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || liveBulkAuthGenRef.current !== reqBulkAuthGen
        || (getTargetRevocationGenRef.current?.(targetNo) ?? 0) !== reqTargetRevocationGen
        || openGenRef.current !== reqOpenGen
        || activeNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqScopeSnapshot.merchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqScopeSnapshot.sessionKey
      ) {
        notifyLateErrorIfSameShop(err, targetNo, reqScopeSnapshot, reqAccessGen)
        return
      }
      // P1-02: personal /read 401/403/404 must evict the pane & stop dwell immediately.
      if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot)) return
      if (lastReadSentRef.current === maxId) lastReadSentRef.current = 0
    })
  }, [accessGenRef, liveBulkAuthGenRef, handleTerminalAccessError, notifyLateErrorIfSameShop])

  const receiptEffectiveAtMs = useMemo(() => {
    const raw = detail?.receiptEffectiveAt
    if (!raw) return null
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? null : ms
  }, [detail?.receiptEffectiveAt])

  const receiptCandidates = useMemo(
    () =>
      (detail?.messages ?? []).map((m) => ({
        id: m.id,
        eligible: isEligibleBuyerMessageForMerchantReceipt(m, receiptEffectiveAtMs, false),
      })),
    [detail?.messages, receiptEffectiveAtMs],
  )

  const allowFreshServerDetail = Boolean(
    detailState
    && detailState.scope === sheetScope
    && detailState.strictPolicyConfirmGen === strictPolicyConfirmGen,
  )
  const viewerAccess = useMemo(
    () => (detail ? resolvePreSalesViewerAccess(self, detail, me?.id ?? null, { allowFreshServerDetail }) : null),
    [allowFreshServerDetail, detail, me?.id, self],
  )
  const visibleDetail = detail && viewerAccess?.canReadFullText ? detail : null
  const selfRef = useRef(self)
  selfRef.current = self
  const meIdRef = useRef<number | null>(me?.id ?? null)
  meIdRef.current = me?.id ?? null
  const refreshDetailRef = useRef<(opts?: { background?: boolean }) => void>(() => {})

  const commitPublicReceipt = useCallback(async (publicReceiptMessageId: number) => {
    const currentDetail = detailRef.current
    const targetNo = currentDetail?.conversationNo ?? activeNoRef.current
    if (!targetNo || !currentDetail) return 'ok' as const
    const currentAccess = resolvePreSalesViewerAccess(selfRef.current, currentDetail, meIdRef.current)
    // P1-02: require an explicit non-empty server `publicReceiptEpoch` before emitting public receipts.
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
      maxMessageIdOf(currentDetail.messages),
      publicReceiptMessageId,
    )
    if (readCursorId <= 0) return 'ok' as const
    try {
      const res = await markMerchantPreSalesRead(targetNo, readCursorId, {
        publicReceiptMessageId,
        ...(currentAccess.publicReceiptEpoch ? { publicReceiptEpoch: currentAccess.publicReceiptEpoch } : {}),
      })
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && liveBulkAuthGenRef.current === reqBulkAuthGen
        && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
        && openGenRef.current === reqOpenGen
        && activeNoRef.current === targetNo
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
        || activeNoRef.current !== targetNo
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
    conversationNo
    && detail
    && receiptEffectiveAtMs !== null
    && viewerAccess?.canEmitPublicReceipt
    && viewerAccess.publicReceiptEpoch,
  )

  // P2-01: ANY modal/drawer occlusion (`modalDepth > 0` or `contextDrawerOpen` or dialog) pauses dwell!
  const { registerMessageElement } = useMerchantReadReceiptDwell({
    scopeKey:
      detail && conversationNo && viewerAccess?.publicReceiptEpoch
        ? `${sheetScope}:presales:${accessEpoch}:${viewerAccess.publicReceiptEpoch}`
        : null,
    enabled: canRunPublicReceiptDwell,
    blocked: occluded || contextDrawerOpen || modalDepth > 0 || takeoverPrompt !== null || closeOpen,
    candidates: receiptCandidates,
    scrollContainerRef: threadScrollRef,
    onCommitReceipt: commitPublicReceipt,
    onReceiptIgnored: () => refreshDetailRef.current(),
  })

  useEffect(() => {
    if (!conversationNo || !detail || typeof document === 'undefined') return
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const cur = detailRef.current
      if (cur && cur.conversationNo === activeNoRef.current) {
        reportReadIfVisible(cur.conversationNo, maxMessageIdOf(cur.messages))
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [conversationNo, detail, reportReadIfVisible])

  const loadDetailRef = useRef<(opts?: { background?: boolean; isRecovery?: boolean }) => Promise<void>>(async () => {})
  const loadDetail = useCallback(async (opts?: { background?: boolean; isRecovery?: boolean }) => {
    const background = opts?.background === true
    const isRecovery = !background && opts?.isRecovery === true
    if (!conversationNo) {
      latestDetailSnapshotRef.current = null
      detailRef.current = null
      setDetailState(null)
      return
    }
    const targetNo = conversationNo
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

    // Background incremental single-flight with trailing coalescing (independent of initial foreground GET).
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
      setErrorState((prev) => (prev?.conversationNo === conversationNo ? null : prev))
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
      && activeNoRef.current === targetNo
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
        && activeNoRef.current === targetNo
        && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
      ) {
        pendingBgSyncRef.current = false
        void loadDetailRef.current({ background: true })
      }
    }

    const currentMaxId = background && detailRef.current?.conversationNo === targetNo
      ? maxMessageIdOf(detailRef.current.messages)
      : 0

    try {
      const next = await getMerchantPreSales(
        targetNo,
        currentMaxId > 0 ? { afterMessageId: currentMaxId } : undefined,
      )
      if (!stillCurrent()) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        return
      }
      // R4-P0: reject any in-flight `shared_readonly` pre-sales detail started before a newer `/self` strict confirmation.
      if (
        selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
        && next.viewerAccess?.mode === 'shared_readonly'
      ) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        void refreshDetailRef.current({ background: detailRef.current !== null })
        return
      }
      // R5 P0-01: reject any detail 200 whose server activity is strictly older than an already-observed
      // `canReadFullText: false` list watermark in the current scope (NEVER commit text, overlay, or `/read`).
      if (isSupersededByUnreadableWatermark(targetNo, next.lastActivityAt)) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        if (!background && detailRef.current === null) {
          if (syncStartSeq > lastClaimRequiredSeqRef.current) {
            lastClaimRequiredSeqRef.current = syncStartSeq
          }
          setClaimRequiredConfirmedNavScope(activeNavScopeRef.current)
          setErrorState({
            scope: activeScopeRef.current ?? '',
            conversationNo: targetNo,
            sessionKey: reqScopeSnapshot.sessionKey,
            merchantId: reqScopeSnapshot.merchantId,
            message: '严格模式下请先认领该售前会话后再查看全文',
            notFound: false,
            claimRequired: true,
          })
        }
        return
      }
      const merged = commitDetailSnapshot(targetNo, reqScopeSnapshot, next, {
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
          conversationNo: targetNo,
          sessionKey: reqScopeSnapshot.sessionKey,
          merchantId: reqScopeSnapshot.merchantId,
          message: getApiErrorMessage(err, '售前咨询加载失败'),
          notFound: false,
        })
      } else {
        // P1-04: even while initial foreground GET is pending (`detailRef.current === null`),
        // release background single-flight and drain any coalesced trailing refresh.
        const hasTrailing = pendingBgSyncRef.current
        releaseBgAndRunTrailing()
        if (detailRef.current === null && !hasTrailing) {
          setErrorState((prev) => {
            // R5 P1-03: never let a transient background network error clobber an already-confirmed
            // `claimRequired` or `notFound` authorization state for this same scope/target.
            if (
              prev
              && prev.scope === (activeScopeRef.current ?? '')
              && prev.conversationNo === targetNo
              && (prev.claimRequired || prev.notFound)
            ) {
              return prev
            }
            return {
              scope: activeScopeRef.current ?? '',
              conversationNo: targetNo,
              sessionKey: reqScopeSnapshot.sessionKey,
              merchantId: reqScopeSnapshot.merchantId,
              message: getApiErrorMessage(err, '售前咨询加载失败'),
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
    conversationNo,
    accessGenRef,
    liveBulkAuthGenRef,
    liveStrictConfirmGenRef,
    commitDetailSnapshot,
    handleTerminalAccessError,
    isSupersededByUnreadableWatermark,
    notifyLateErrorIfSameShop,
    reportReadIfVisible,
    self.merchantId,
    self.dutyTenureKey,
  ])
  loadDetailRef.current = loadDetail

  useEffect(() => {
    openGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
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
    latestDetailSnapshotRef.current = null
    detailRef.current = null
    replyIntentRef.current.reset()
    setDetailState(null)
    setErrorState(null)
    setOptimisticState({ scope: sheetScope, items: [] })
    setAccessEpoch(accessEpochRef.current)
    setBody('')
    setBusy(false)
    setSending(false)
    setTakeoverPrompt(null)
    setCloseOpen(false)
    if (conversationNo) {
      void loadDetail()
    }
    return () => {
      openGenRef.current += 1
      fgLoadGenRef.current += 1
      bgInFlightRef.current = null
      pendingBgSyncRef.current = false
    }
  }, [loadDetail, conversationNo, currentSessionKey, self.merchantId, policyRevocationGen, bulkAuthGen, threadRevocationGen, sheetScope])

  const handleSync = useCallback((opts?: { background?: boolean }) => {
    if (!activeNoRef.current) return
    void loadDetail({ background: opts?.background ?? true })
  }, [loadDetail])
  refreshDetailRef.current = handleSync
  const handleSyncBg = useCallback(() => handleSync({ background: true }), [handleSync])

  useNotificationInvalidation('cs.merchant', handleSyncBg)
  useNotificationInvalidation('all.visible', handleSyncBg)
  useCsDegradedPolling({
    enabled: Boolean(conversationNo) && Boolean(detail),
    onPoll: handleSyncBg,
  })

  useEffect(() => {
    setClaimRequiredConfirmedNavScope(null)
    lastClaimRequiredSeqRef.current = 0
  }, [navScope])

  // R7 P0-01 + P1-01: independent per-target list downgrade consumer — fires even when a same-batch
  // follow-up list omits the downgraded row (making `observedRowWatermark` become `null`), purging
  // cached full-text or an invalidated foreground GET and running exactly one fresh re-auth GET.
  useEffect(() => {
    if (!conversationNo || listDowngradeGen <= lastConsumedListDowngradeGenRef.current) return
    lastConsumedListDowngradeGenRef.current = listDowngradeGen
    const hadStaleLoadedDetail = Boolean(
      latestDetailSnapshotRef.current
      && latestDetailSnapshotRef.current.scope === sheetScope
      && latestDetailSnapshotRef.current.conversationNo === conversationNo
      && latestDetailSnapshotRef.current.targetRevocationGen < listDowngradeGen,
    )
    const fgPredatesDowngradeGen =
      activeFgTargetRevocationGenRef.current !== null
      && activeFgTargetRevocationGenRef.current < listDowngradeGen
    if (hadStaleLoadedDetail || fgPredatesDowngradeGen) {
      purgeConversationSheetCache()
      void loadDetail({ background: false })
    }
  }, [listDowngradeGen, conversationNo, sheetScope, loadDetail, purgeConversationSheetCache])

  // List -> detail immediate sync trigger, convergent downgrade re-auth, & claim-card recovery (R4/R5).
  const hasLoadedDetail = Boolean(detail && detail.conversationNo === conversationNo)
  const showingClaimRequiredCard = Boolean(error?.claimRequired)
  const eligibleForReadableUpgradeRecovery = Boolean(
    showingClaimRequiredCard || claimRequiredConfirmedNavScope === navScope,
  )
  useEffect(() => {
    if (!observedRowWatermark || !conversationNo) return
    if (observedRowWatermark.targetNo !== conversationNo) return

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
      const currentLoaded = Boolean(detailRef.current && detailRef.current.conversationNo === conversationNo)
      const liveTargetRevocationGen = getTargetRevocationGenRef.current?.(conversationNo) ?? 0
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

    if (!hasLoadedDetail) {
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
    const current = detailRef.current
    if (!current || current.conversationNo !== conversationNo) return

    const rowMsgId = observedRowWatermark.lastMessageId ?? 0
    const curMaxId = maxMessageIdOf(current.messages)
    const rowActivityMs = Date.parse(observedRowWatermark.lastActivityAt) || 0
    const curActivityMs = Date.parse(current.lastActivityAt) || 0
    const rowAhead =
      rowMsgId > curMaxId
      || rowActivityMs > curActivityMs
      || observedRowWatermark.status !== current.status
      || observedRowWatermark.receptionStatus !== current.receptionStatus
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
  }, [observedRowWatermark, conversationNo, hasLoadedDetail, eligibleForReadableUpgradeRecovery, busy, loadDetail, purgeConversationSheetCache])

  const applyMutationResult = useCallback((
    targetNo: string,
    updated: MerchantPreSalesActionResponse,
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
    if (isRedactedPreSalesActionResponse(updated)) {
      // P0-03: never pass redacted_after_action through mergeMerchantPreSalesDetail / mergeMessagesById.
      purgeConversationSheetCache()
      onTargetThreadRevokedRef.current?.(targetNo, reqScopeSnapshot, {
        reason: 'redacted_after_action',
        closeIfActive: true,
        handledByActivePane: true,
      })
      showToast(
        updated.action === 'released'
          ? '已释放接待，严格模式下不再保留该会话全文'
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
    const merged = commitDetailSnapshot(targetNo, reqScopeSnapshot, updated, {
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
  }, [commitDetailSnapshot, liveStrictConfirmGenRef, purgeConversationSheetCache, reportReadIfVisible, showToast])

  async function runAction(
    action: () => Promise<MerchantPreSalesActionResponse>,
    failureMessage: string,
    opts?: { isReleaseAction?: boolean; grantsClaimAuthority?: boolean },
  ) {
    const targetNo = detail?.conversationNo ?? conversationNo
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
      && activeNoRef.current === targetNo
    const stillShowingTarget = () =>
      stillOnSameTarget()
      && openGenRef.current === reqOpenGen
    const owns = () =>
      stillShowingTarget()
      && liveBulkAuthGenRef.current === reqBulkAuthGen
      && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen
    setBusy(true)
    try {
      const updated = await action()
      let keptOpen = false
      const supersededByUnreadable =
        !isRedactedPreSalesActionResponse(updated)
        && isSupersededByUnreadableWatermark(targetNo, updated.lastActivityAt)
      if (owns() && !supersededByUnreadable) {
        keptOpen = applyMutationResult(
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
      } else if (isRedactedPreSalesActionResponse(updated) && sameShopScope()) {
        // P0-02: even if the agent already switched to conversation B or closed the pane, scrub revoked A's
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
      return keptOpen && owns()
    } catch (err) {
      const status = getApiErrorStatus(err)
      const code = getApiErrorCode(err)
      const isReleaseConflict = Boolean(opts?.isReleaseAction && status === 409 && code === 'STATE_CONFLICT')

      if (owns()) {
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
            setTakeoverPrompt('claim')
            return false
          }
        }
        if (isDutyNotActiveError(err)) {
          onDutyChanged?.()
        }
        showToast(getApiErrorMessage(err, failureMessage), 'error')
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
    const targetNo = detail?.conversationNo ?? conversationNo
    if (!targetNo) return
    await runAction(async () => {
      await updateDutyStatus({
        dutyStatus: 'active',
        ...(self.dutyStatusVersion !== undefined ? { expectedVersion: self.dutyStatusVersion } : {}),
        ...(self.dutyTenureKey ? { expectedTenureKey: self.dutyTenureKey } : {}),
      })
      onDutyChanged?.()
      return claimMerchantPreSales(targetNo)
    }, '开始接待并认领失败', { grantsClaimAuthority: true })
  }

  async function submitReply(takeover = false) {
    const targetNo = detail?.conversationNo ?? conversationNo
    const trimmed = body.trim()
    if (!targetNo || !trimmed || sending) return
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
    const sameShopScope = () =>
      accessGenRef.current === reqAccessGen
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqScopeSnapshot.sessionKey
    const stillOnSameTarget = () =>
      mountedRef.current
      && sameShopScope()
      && activeMerchantIdRef.current === reqScopeSnapshot.merchantId
      && activeTenureKeyRef.current === reqScopeSnapshot.dutyTenureKey
      && navGenRef.current === reqNavGen
      && activeNoRef.current === targetNo
    const stillShowingTarget = () =>
      stillOnSameTarget()
      && openGenRef.current === reqOpenGen
    const owns = () =>
      stillShowingTarget()
      && liveBulkAuthGenRef.current === reqBulkAuthGen
      && (getTargetRevocationGenRef.current?.(targetNo) ?? 0) === reqTargetRevocationGen

    const key = replyIntentRef.current.for({
      openGen: reqOpenGen,
      conversationNo: targetNo,
      body: trimmed,
      takeover,
    })
    const priorMaxMessageId = maxMessageIdOf(detailRef.current?.messages)
    const nowIso = new Date().toISOString()
    const clientId = `mps-opt-${seq}-${Date.now()}`
    const optimisticItem: OptimisticOutgoingMessage = {
      clientId,
      idempotencyKey: key,
      body: trimmed,
      createdAt: nowIso,
      status: 'sending',
      priorMaxMessageId,
    }

    const submittedBody = body
    setSending(true)
    setBody('')
    setOptimisticState((prev) => ({
      scope: reqScope,
      items: prev.scope === reqScope ? [...prev.items, optimisticItem] : [optimisticItem],
    }))
    if (viewerAccess?.canReadFullText) {
      onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, {
        optimisticMessage: {
          clientId,
          lastMessage: {
            id: 0,
            kind: 'message',
            author: 'merchant',
            senderType: 'human',
            preview: formatOptimisticPreviewText(trimmed, 0),
            hasAttachments: false,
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
      const updated = await replyMerchantPreSales(targetNo, { body: trimmed, takeover }, key)
      const supersededByUnreadable =
        !isRedactedPreSalesActionResponse(updated)
        && isSupersededByUnreadableWatermark(targetNo, updated.lastActivityAt)
      if (owns() && !supersededByUnreadable) {
        setOptimisticState((prev) => ({
          scope: reqScope,
          items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
        }))
        onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        const keptOpen = applyMutationResult(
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
          setBody('')
          replyIntentRef.current.reset()
          scrollThreadToBottom()
        }
      } else if (sameShopScope()) {
        if (stillOnSameTarget()) {
          setOptimisticState((prev) => ({
            scope: reqScope,
            items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
          }))
        }
        if (isRedactedPreSalesActionResponse(updated)) {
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
          const latestPreview = canProjectText ? buildPreSalesLastMessagePreview(updated) : null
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
              claimedBy: updated.claimedBy,
              closedAt: updated.closedAt,
              graceCloseAt: updated.graceCloseAt,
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
    } catch (err) {
      if (owns()) {
        setOptimisticState((prev) => ({
          scope: reqScope,
          items: prev.scope === reqScope ? prev.items.filter((item) => item.clientId !== clientId) : [],
        }))
        onThreadProjectionRef.current?.(targetNo, reqScopeSnapshot, { clearOptimisticClientId: clientId })
        if (handleTerminalAccessError(err, targetNo, reqScopeSnapshot)) return
        setBody(submittedBody)
        if (isAlreadyClaimedError(err)) {
          void loadDetail({ background: true })
          if (self.memberRole === 'owner' && !takeover) {
            setTakeoverPrompt('reply')
            return
          }
        }
        if (isDutyNotActiveError(err)) {
          onDutyChangedRef.current?.()
        }
        showToast(getApiErrorMessage(err, '发送回复失败'), 'error')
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
    } finally {
      if (stillShowingTarget()) setSending(false)
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault()
    void submitReply(false)
  }

  if (!conversationNo) return null

  const canReplyPublic = Boolean(viewerAccess?.canReplyPublic)
  const timeDividers = detail ? computeChatTimeDividers(detail.messages, (m) => m.createdAt) : []

  const contextCardContent = visibleDetail ? (
    <div className="flex flex-col gap-3 text-sm">
      <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-text)]">
          <User className="w-3.5 h-3.5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
          买家与会话信息
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
          <dt className={CHAT_MUTED_TEXT_CLASS}>会话编号</dt>
          <dd className="font-mono text-[var(--color-text)] break-all">{visibleDetail.conversationNo}</dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>买家</dt>
          <dd className="text-[var(--color-text)] break-all">
            {visibleDetail.buyer.nickname ? `${visibleDetail.buyer.nickname} · ` : ''}{visibleDetail.buyer.email}
          </dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>当前接待</dt>
          <dd className="text-[var(--color-text)]">
            {RECEPTION_STATUS_LABELS[visibleDetail.receptionStatus]}
            {visibleDetail.claimedBy ? ` · ${visibleDetail.claimedBy.nickname ?? `客服 #${visibleDetail.claimedBy.id}`}` : ''}
          </dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>创建时间</dt>
          <dd className="text-[var(--color-text)]">{formatTime(visibleDetail.createdAt)}</dd>
          <dt className={CHAT_MUTED_TEXT_CLASS}>最近活跃</dt>
          <dd className="text-[var(--color-text)]">{formatTime(visibleDetail.lastActivityAt)}</dd>
          {visibleDetail.status === 'grace' && visibleDetail.graceCloseAt && (
            <>
              <dt className={CHAT_MUTED_TEXT_CLASS}>收尾截止</dt>
              <dd className="text-[var(--color-warning-text)] font-medium">{formatTime(visibleDetail.graceCloseAt)} 后自动关闭</dd>
            </>
          )}
        </dl>
      </section>

      <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-text)]">
          <Package className="w-3.5 h-3.5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
          咨询商品上下文
        </div>
        {visibleDetail.sourceProduct ? (
          <div className="flex items-start gap-2.5">
            {visibleDetail.sourceProduct.imageUrl && (
              <img
                src={visibleDetail.sourceProduct.imageUrl}
                alt={visibleDetail.sourceProduct.name}
                className="w-12 h-12 rounded-lg object-cover border border-[var(--color-border)] shrink-0"
              />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-semibold text-[var(--color-text)] break-words">
                {visibleDetail.sourceProduct.name}
              </p>
              <p className="text-xs font-bold tabular-nums text-[var(--color-points)]">
                {visibleDetail.sourceProduct.price.toLocaleString('zh-CN')} 积分
              </p>
            </div>
          </div>
        ) : (
          <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>店铺主页通用咨询（未绑定特定商品）</p>
        )}
        {visibleDetail.initialProduct && visibleDetail.initialProduct.id !== visibleDetail.sourceProduct?.id && (
          <p className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS} pt-1 border-t border-[var(--color-border)]`}>
            初始咨询商品：{visibleDetail.initialProduct.name}
          </p>
        )}
      </section>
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
        data-testid="merchant-pre-sales-sheet"
      >
        {/* Center Chat Column */}
        <section
          className={
            isDesktopWorkbench
              ? 'card !p-0 flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden h-full'
              : 'card !p-0 w-full flex flex-col shrink-0'
          }
          aria-label="售前会话详情"
        >
          {/* Header */}
          <header className="shrink-0 px-3 py-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {!isDesktopWorkbench && (
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy || sending}
                  aria-label="返回列表"
                  data-testid="merchant-workbench-back"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text)] hover:border-[var(--color-primary-tint-strong)] cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="font-heading text-sm sm:text-base font-bold text-[var(--color-text)] truncate">
                    {visibleDetail?.sourceProduct?.name ?? '店铺售前咨询'}
                  </h2>
                </div>
                {visibleDetail && (
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS} truncate`}>
                    {visibleDetail.conversationNo} · 买家 {visibleDetail.buyer.nickname ?? visibleDetail.buyer.email}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
              {visibleDetail && (
                <>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${PRE_SALES_STATUS_TONE[visibleDetail.status]}`}>
                    {PRE_SALES_STATUS_LABELS[visibleDetail.status]}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[visibleDetail.receptionStatus]}`}>
                    {RECEPTION_STATUS_LABELS[visibleDetail.receptionStatus]}
                  </span>
                </>
              )}
              {visibleDetail && !isWideWorkbench && (
                <button
                  type="button"
                  onClick={() => setContextDrawerOpen(!contextDrawerOpen)}
                  aria-expanded={contextDrawerOpen}
                  data-testid="merchant-workbench-context-toggle"
                  className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg inline-flex items-center gap-1 py-1 px-2 text-xs cursor-pointer`}
                >
                  <PanelRight className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">商品与信息</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={busy || sending}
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

          {/* Main Body */}
          {error ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
              {error.claimRequired ? (
                <StrictModeClaimRequiredCard
                  channel="pre_sales"
                  self={self}
                  busy={busy}
                  message={error.message}
                  onClaim={() => {
                    if (!conversationNo) return
                    void runAction(() => claimMerchantPreSales(conversationNo), '认领失败', { grantsClaimAuthority: true })
                  }}
                  onActivateAndClaim={() => void activateDutyAndClaim()}
                  onBack={onClose}
                />
              ) : error.notFound ? (
                <EmptyState icon={Headset} spotIcon="empty-support" title="售前咨询不存在或无权查看" description={error.message} compact />
              ) : (
                <ErrorState title="售前咨询加载失败" description={error.message} onRetry={() => void loadDetail()} />
              )}
            </div>
          ) : !detail || !viewerAccess?.canReadFullText ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4" role="status" aria-label="正在加载售前咨询">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-20 w-5/6 rounded-xl" />
              <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
            </div>
          ) : (
            <>
              {/* Compact Metadata + Reception Bar */}
              <div className="shrink-0 px-3 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col gap-1">
                <div className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                  <span data-testid="merchant-pre-sales-reception" className="text-[var(--color-text)] font-medium">
                    {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                    {detail.claimedBy ? ` · ${detail.claimedBy.nickname ?? `客服 #${detail.claimedBy.id}`}` : ''}
                  </span>
                  {!isWideWorkbench && (
                    <span className="truncate">
                      {detail.sourceProduct
                        ? `${detail.sourceProduct.name}（${detail.sourceProduct.price} 积分）`
                        : '店铺主页通用咨询'}
                    </span>
                  )}
                  {detail.status === 'grace' && detail.graceCloseAt && (
                    <span className="text-[var(--color-warning-text)] font-medium">
                      {formatTime(detail.graceCloseAt)} 后将自动关闭
                    </span>
                  )}
                </div>

                {viewerAccess && (
                  <MerchantCsReceptionBar
                    channel="pre_sales"
                    self={self}
                    viewerAccess={viewerAccess}
                    claimedBy={detail.claimedBy}
                    busy={busy}
                    onClaim={() => void runAction(() => claimMerchantPreSales(detail.conversationNo), '认领失败', { grantsClaimAuthority: true })}
                    onActivateAndClaim={() => void activateDutyAndClaim()}
                    onRelease={() => void runAction(() => releaseMerchantPreSales(detail.conversationNo), '释放失败', { isReleaseAction: true })}
                    onTakeover={() => setTakeoverPrompt('claim')}
                    extraActions={viewerAccess.canClose ? (
                      <button
                        type="button"
                        className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 ml-auto cursor-pointer disabled:opacity-50`}
                        disabled={busy}
                        data-testid="merchant-pre-sales-close"
                        onClick={() => setCloseOpen(true)}
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />关闭咨询
                      </button>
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
                data-testid="merchant-presales-message-list"
              >
                <ol ref={threadContentRef} className="flex flex-col gap-2.5" aria-label="售前咨询记录">
                  {detail.messages.map((m, idx) => (
                    <Fragment key={m.id}>
                      {timeDividers[idx] && (
                        <li className={CHAT_TIME_DIVIDER_CLASS} data-testid="chat-time-divider">
                          <time dateTime={m.createdAt}>{timeDividers[idx]}</time>
                        </li>
                      )}
                      <PreSalesMerchantMessageItem
                        message={m}
                        registerBubbleRef={registerMessageElement}
                      />
                    </Fragment>
                  ))}
                  {visibleOptimisticItems.map((opt) => (
                    <li
                      key={opt.clientId}
                      className="flex flex-col gap-1 max-w-[88%] self-end items-end"
                      data-testid="support-optimistic-message"
                      data-send-status={opt.status}
                    >
                      <span className="sr-only">我发送的消息</span>
                      <div className={`${CHAT_BUBBLE_BASE_CLASS} text-sm leading-relaxed ${CHAT_BUBBLE_MINE_CLASS}`}>
                        {opt.body}
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] leading-4 ${CHAT_MUTED_TEXT_CLASS}`}
                        role="status"
                        data-testid="support-optimistic-status"
                      >
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        发送中…
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Pinned Composer */}
              {canReplyPublic && (
                <form
                  onSubmit={handleFormSubmit}
                  className="shrink-0 flex flex-col gap-1.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2"
                  data-testid="merchant-pre-sales-reply-form"
                >
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                    售前咨询仅支持纯文本回复（最多 2,000 字）{!detail.claimedBy ? '；直接回复将自动认领当前会话。' : '。'}
                  </p>
                  <textarea
                    className={`input w-full ${isDesktopWorkbench ? 'min-h-[48px] max-h-[120px] py-1.5 text-sm' : 'min-h-[68px] max-h-[140px]'}`}
                    placeholder="输入纯文本回复内容…"
                    value={body}
                    maxLength={2000}
                    disabled={sending}
                    onChange={(e) => setBody(e.target.value)}
                    aria-label="回复买家内容"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs ${CHAT_MUTED_TEXT_CLASS} tabular-nums`}>{body.length} / 2000</span>
                    <button
                      type="submit"
                      className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors`}
                      disabled={sending || !body.trim()}
                      data-testid="merchant-pre-sales-send"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      {sending ? '发送中…' : '回复买家'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </section>

        {/* Right Context Rail (>=1280px 3-column workbench) */}
        {isWideWorkbench && visibleDetail && (
          <aside
            className="w-[276px] 2xl:w-[296px] shrink-0 min-h-0 card !p-0 flex flex-col overflow-hidden"
            aria-label="商品与买家上下文"
            data-testid="merchant-workbench-context-rail"
          >
            <div className="shrink-0 px-3.5 py-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
              <h3 className="font-heading text-xs font-bold text-[var(--color-text)]">商品与买家上下文</h3>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5">
              {contextCardContent}
            </div>
          </aside>
        )}
      </div>

      {/* Collapsible Context Drawer (<1280px) */}
      {!isWideWorkbench && visibleDetail && (
        <SideSheet
          open={contextDrawerOpen}
          onOpenChange={setContextDrawerOpen}
          title="商品与买家上下文"
          description={visibleDetail.conversationNo}
          testId="merchant-context-drawer"
        >
          {contextCardContent}
        </SideSheet>
      )}

      <ConfirmDialog
        open={takeoverPrompt !== null}
        onOpenChange={(open) => { if (!open) setTakeoverPrompt(null) }}
        title="确认接管当前咨询？"
        description={`该会话当前由「${detail?.claimedBy?.nickname ?? '其他客服'}」接待中。确认后将立即改由你接待${takeoverPrompt === 'reply' ? '并发送回复' : ''}。`}
        confirmLabel="确认接管"
        onConfirm={async () => {
          const mode = takeoverPrompt
          setTakeoverPrompt(null)
          if (!detail) return
          if (mode === 'reply') {
            await submitReply(true)
          } else {
            await runAction(() => claimMerchantPreSales(detail.conversationNo, { takeover: true }), '接管失败', { grantsClaimAuthority: true })
          }
        }}
      />

      <ConfirmDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        title="关闭此售前咨询？"
        description="关闭后双方将无法继续在此咨询内发言；买家如需再次咨询可发起新会话。"
        confirmLabel="确认关闭"
        tone="danger"
        onConfirm={async () => {
          setCloseOpen(false)
          if (!detail) return
          await runAction(() => closeMerchantPreSales(detail.conversationNo), '关闭失败')
        }}
      />
    </>
  )
}

function PreSalesMerchantMessageItem({
  message: m,
  registerBubbleRef,
}: {
  message: PreSalesMerchantMessage
  registerBubbleRef?: (messageId: number, el: HTMLElement | null) => void
}) {
  if (m.kind === 'event') {
    const label = (m.eventCode && PRE_SALES_EVENT_LABELS[m.eventCode]) || m.body || '会话状态已更新'
    return (
      <li className={CHAT_EVENT_ROW_CLASS} title={formatTime(m.createdAt)}>
        <span>{label}</span>
        <span className="sr-only">（{formatTime(m.createdAt)}）</span>
      </li>
    )
  }

  if (m.kind === 'product_card') {
    return (
      <ProductSwitchTimelineEvent
        product={m.contextProduct}
        fallbackBody={m.body}
        formattedTime={formatTime(m.createdAt)}
        showProductLink={false}
      />
    )
  }

  const isMerchant = m.author === 'merchant'
  const isAi = m.senderType === 'ai'
  const bubbleTone = isMerchant
    ? isAi
      ? CHAT_BUBBLE_AI_MERCHANT_CLASS
      : CHAT_BUBBLE_MINE_CLASS
    : CHAT_BUBBLE_THEIRS_CLASS
  const senderLabel = isAi ? 'AI 客服' : isMerchant ? (m.authorName ?? '本店客服') : (m.authorName ?? '买家')

  return (
    <li className={`flex flex-col gap-1 max-w-[88%] ${isMerchant ? 'self-end items-end' : 'self-start items-start'}`}>
      <span className={`inline-flex flex-wrap items-center gap-1.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
        {isAi && <Bot className={`w-3.5 h-3.5 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />}
        <span className="font-medium text-[var(--color-text)]">{senderLabel}</span>
        {isAi && (
          <span className={`rounded bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] px-1.5 py-0.5 text-[10px] font-semibold ${CHAT_ACTION_LINK_CLASS}`}>
            AI 辅助回复
          </span>
        )}
        <span className="sr-only">发送于 {formatTime(m.createdAt)}</span>
      </span>
      <div
        ref={registerBubbleRef ? (el) => registerBubbleRef(m.id, el) : undefined}
        className={`${CHAT_BUBBLE_BASE_CLASS} text-sm leading-relaxed ${bubbleTone}`}
        title={formatTime(m.createdAt)}
      >
        {m.body}
      </div>
      {isAi && (m.knowledgeVersionId != null || (m.citedKnowledgeItemIds && m.citedKnowledgeItemIds.length > 0)) && (
        <div className={`flex flex-wrap items-center gap-1.5 text-[11px] ${CHAT_MUTED_TEXT_CLASS}`} data-testid="ai-knowledge-citations">
          {m.knowledgeVersionId != null && (
            <span className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 border border-[var(--color-border)]">
              知识版本 #{m.knowledgeVersionId}
            </span>
          )}
          {m.citedKnowledgeItemIds?.map((itemId) => (
            <span key={itemId} className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 border border-[var(--color-border)] font-mono">
              引用 {itemId}
            </span>
          ))}
        </div>
      )}
    </li>
  )
}
