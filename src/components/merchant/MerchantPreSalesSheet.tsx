import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MutableRefObject } from 'react'
import { Bot, Headset, Send, XCircle } from 'lucide-react'
import { updateDutyStatus } from '../../api/merchantSupport'
import {
  claimMerchantPreSales,
  closeMerchantPreSales,
  getMerchantPreSales,
  markMerchantPreSalesRead,
  releaseMerchantPreSales,
  replyMerchantPreSales,
} from '../../api/preSales'
import { getApiErrorMessage } from '../../api/error'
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
  CHAT_TIME_DIVIDER_CLASS,
} from '../support/chatStyles'
import { computeChatTimeDividers } from '../support/chatTimeline'
import { ProductSwitchTimelineEvent } from '../support/ProductContextCard'
import { isEligibleBuyerMessageForMerchantReceipt } from '../support/readReceipt'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  formatTime,
} from '../support/supportLabels'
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
  MerchantMemberSelf,
  MerchantPreSalesActionResponse,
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
): { merged: PreSalesMerchantDetail; authoritativeHeader: boolean } {
  if (!prev || prev.conversationNo !== incoming.conversationNo) {
    return { merged: incoming, authoritativeHeader: true }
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
  }
}

export interface MerchantPreSalesSheetProps {
  self: MerchantMemberSelf
  conversationNo: string | null
  accessGenRef: MutableRefObject<number>
  strictPolicyConfirmGen?: number
  strictPolicyConfirmGenRef?: MutableRefObject<number>
  occluded?: boolean
  onClose: () => void
  onChanged: () => void
  onDutyChanged?: () => void
  onAccessDenied: (message: string) => void
}

export default function MerchantPreSalesSheet({
  self,
  conversationNo,
  accessGenRef,
  strictPolicyConfirmGen = 0,
  strictPolicyConfirmGenRef,
  occluded = false,
  onClose,
  onChanged,
  onDutyChanged,
  onAccessDenied,
}: MerchantPreSalesSheetProps) {
  const showToast = useAppStore((s) => s.showToast)
  const me = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const localStrictPolicyConfirmGenRef = useRef(strictPolicyConfirmGen)
  localStrictPolicyConfirmGenRef.current = strictPolicyConfirmGen
  const liveStrictConfirmGenRef = strictPolicyConfirmGenRef ?? localStrictPolicyConfirmGenRef
  const [detailState, setDetailState] = useState<{
    scope: string
    conversationNo: string
    sessionKey: string | null
    merchantId: number
    strictPolicyConfirmGen: number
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
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [takeoverPrompt, setTakeoverPrompt] = useState<'claim' | 'reply' | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [accessEpoch, setAccessEpoch] = useState(0)

  const replyIntentRef = useRef(new IntentKey())
  const detailReqRef = useRef(0)
  const fetchSeqRef = useRef(0)
  const lastCommittedFetchSeqRef = useRef(0)
  const lastReceiptConfigSeqRef = useRef(0)
  const openGenRef = useRef(0)
  const accessEpochRef = useRef(0)
  const latestDetailSnapshotRef = useRef<{
    scope: string
    conversationNo: string
    sessionKey: string | null
    merchantId: number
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

  const sheetScope = `${currentSessionKey ?? 'guest'}:${self.merchantId}:${policyRevocationGen}:${conversationNo ?? ''}`
  const activeScopeRef = useRef<string | null>(sheetScope)
  const activeNoRef = useRef<string | null>(conversationNo)
  const activeMerchantIdRef = useRef<number>(self.merchantId)
  const detailRef = useRef<PreSalesMerchantDetail | null>(null)
  const lastReadSentRef = useRef(0)
  const mountedRef = useRef(true)

  if (activeScopeRef.current !== sheetScope || activeNoRef.current !== conversationNo) {
    activeScopeRef.current = sheetScope
    activeNoRef.current = conversationNo
    activeMerchantIdRef.current = self.merchantId
    openGenRef.current += 1
    detailReqRef.current += 1
    accessEpochRef.current += 1
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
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
      detailReqRef.current += 1
    }
  }, [])

  const detail =
    conversationNo
    && detailState?.scope === sheetScope
    && detailState.conversationNo === conversationNo
    && detailState.sessionKey === currentSessionKey
    && detailState.merchantId === self.merchantId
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
      ? latestDetailSnapshotRef.current.detail
      : detail

  const purgeConversationSheetCache = useCallback(() => {
    openGenRef.current += 1
    detailReqRef.current += 1
    accessEpochRef.current += 1
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    lastReadSentRef.current = 0
    latestDetailSnapshotRef.current = null
    detailRef.current = null
    replyIntentRef.current.reset()
    setAccessEpoch(accessEpochRef.current)
    setDetailState(null)
    setBody('')
    setTakeoverPrompt(null)
    setCloseOpen(false)
    setBusy(false)
    setSending(false)
  }, [])

  const handleTerminalAccessError = useCallback((
    err: unknown,
    targetNo: string,
    reqSessionKey: string | null,
    reqMerchantId: number,
  ): boolean => {
    const status = getApiErrorStatus(err)
    if (isClaimRequiredError(err)) {
      purgeConversationSheetCache()
      setErrorState({
        scope: activeScopeRef.current ?? '',
        conversationNo: targetNo,
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        message: getApiErrorMessage(err, '严格模式下请先认领该售前会话后再查看全文'),
        notFound: false,
        claimRequired: true,
      })
      return true
    }
    if (isShopRevocationError(err)) {
      purgeConversationSheetCache()
      onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
      return true
    }
    if (status === 404) {
      purgeConversationSheetCache()
      setErrorState({
        scope: activeScopeRef.current ?? '',
        conversationNo: targetNo,
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        message: getApiErrorMessage(err, '该售前咨询不存在或无权查看'),
        notFound: true,
        claimRequired: false,
      })
      onChanged()
      return true
    }
    if (status === 401) {
      purgeConversationSheetCache()
      return true
    }
    return false
  }, [onAccessDenied, onChanged, purgeConversationSheetCache])

  const commitDetailSnapshot = useCallback((
    targetNo: string,
    reqSessionKey: string | null,
    reqMerchantId: number,
    incoming: PreSalesMerchantDetail,
    opts: { seq: number; strictPolicyConfirmGen: number; incremental?: boolean; isMutation?: boolean },
  ): PreSalesMerchantDetail => {
    const headerSupersededByOrder = opts.seq < lastCommittedFetchSeqRef.current
    const receiptSupersededByOrder = opts.seq < lastReceiptConfigSeqRef.current
    const reqScope = activeScopeRef.current ?? ''
    const syncBase =
      latestDetailSnapshotRef.current
      && latestDetailSnapshotRef.current.scope === reqScope
      && latestDetailSnapshotRef.current.conversationNo === targetNo
      && latestDetailSnapshotRef.current.sessionKey === reqSessionKey
      && latestDetailSnapshotRef.current.merchantId === reqMerchantId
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
    latestDetailSnapshotRef.current = {
      scope: reqScope,
      conversationNo: targetNo,
      sessionKey: reqSessionKey,
      merchantId: reqMerchantId,
      detail: syncResult.merged,
    }
    detailRef.current = syncResult.merged
    setDetailState((prev) => {
      const samePrev =
        prev
        && prev.scope === reqScope
        && prev.conversationNo === targetNo
        && prev.sessionKey === reqSessionKey
        && prev.merchantId === reqMerchantId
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
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        strictPolicyConfirmGen: opts.strictPolicyConfirmGen,
        detail: merged,
      }
    })
    return syncResult.merged
  }, [])

  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor<HTMLDivElement, HTMLOListElement>({
    scopeKey: detail ? `${me?.id ?? 'guest'}:merchant-presales:${detail.conversationNo}` : null,
    itemCount: detail?.messages.length ?? 0,
    lastItemKey: detail ? maxMessageIdOf(detail.messages) : null,
    enabled: Boolean(conversationNo && detail),
  })

  const reportReadIfVisible = useCallback((
    targetNo: string,
    maxId: number,
    reqSessionKey: string | null = getAuthSessionScopeKey(useAuthStore.getState()),
    reqOpenGen: number = openGenRef.current,
    reqAccessGen: number = accessGenRef.current,
    reqMerchantId: number = activeMerchantIdRef.current,
  ) => {
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
    if (activeMerchantIdRef.current !== reqMerchantId) return
    lastReadSentRef.current = maxId
    void markMerchantPreSalesRead(targetNo, maxId).catch((err) => {
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || openGenRef.current !== reqOpenGen
        || activeNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqMerchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      // P1-02: personal /read 401/403/404 must evict the sheet & stop dwell immediately.
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return
      if (lastReadSentRef.current === maxId) lastReadSentRef.current = 0
    })
  }, [accessGenRef, handleTerminalAccessError])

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
    const reqMerchantId = activeMerchantIdRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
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
        && openGenRef.current === reqOpenGen
        && activeNoRef.current === targetNo
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        lastReadSentRef.current = Math.max(lastReadSentRef.current, readCursorId)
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
        || openGenRef.current !== reqOpenGen
        || activeNoRef.current !== targetNo
        || activeMerchantIdRef.current !== reqMerchantId
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return 'fatal' as const
      }
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) {
        return 'fatal' as const
      }
      return 'retryable' as const
    }
  }, [accessGenRef, handleTerminalAccessError])

  const canRunPublicReceiptDwell = Boolean(
    conversationNo
    && detail
    && receiptEffectiveAtMs !== null
    && viewerAccess?.canEmitPublicReceipt
    && viewerAccess.publicReceiptEpoch,
  )

  const { registerMessageElement } = useMerchantReadReceiptDwell({
    scopeKey:
      detail && conversationNo && viewerAccess?.publicReceiptEpoch
        ? `${sheetScope}:presales:${accessEpoch}:${viewerAccess.publicReceiptEpoch}`
        : null,
    enabled: canRunPublicReceiptDwell,
    blocked: occluded || takeoverPrompt !== null || closeOpen,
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

  const loadDetail = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++detailReqRef.current
    const seq = ++fetchSeqRef.current
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) {
      setErrorState((prev) => (prev?.conversationNo === conversationNo ? null : prev))
    }
    if (!conversationNo) {
      latestDetailSnapshotRef.current = null
      detailRef.current = null
      setDetailState(null)
      return
    }
    const targetNo = conversationNo
    const stillCurrent = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && reqId === detailReqRef.current
      && openGenRef.current === reqOpenGen
      && activeNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    const currentMaxId = background && detailRef.current?.conversationNo === targetNo
      ? maxMessageIdOf(detailRef.current.messages)
      : 0

    try {
      const next = await getMerchantPreSales(
        targetNo,
        currentMaxId > 0 ? { afterMessageId: currentMaxId } : undefined,
      )
      if (!stillCurrent()) return
      // R4-P0: reject any in-flight `shared_readonly` pre-sales detail started before a newer `/self` strict confirmation.
      if (
        selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== liveStrictConfirmGenRef.current
        && next.viewerAccess?.mode === 'shared_readonly'
      ) {
        if (reqId === detailReqRef.current) {
          void refreshDetailRef.current({ background: detailRef.current !== null })
        }
        return
      }
      const merged = commitDetailSnapshot(targetNo, reqSessionKey, reqMerchantId, next, {
        seq,
        strictPolicyConfirmGen: reqStrictConfirmGen,
        incremental: currentMaxId > 0,
      })
      setErrorState(null)
      reportReadIfVisible(targetNo, maxMessageIdOf(merged.messages), reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId)
    } catch (err) {
      if (!stillCurrent()) return
      if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return
      if (!background || detailRef.current === null) {
        setErrorState({
          scope: activeScopeRef.current ?? '',
          conversationNo: targetNo,
          sessionKey: reqSessionKey,
          merchantId: reqMerchantId,
          message: getApiErrorMessage(err, '售前咨询加载失败'),
          notFound: false,
        })
      }
    }
  }, [conversationNo, accessGenRef, liveStrictConfirmGenRef, commitDetailSnapshot, handleTerminalAccessError, reportReadIfVisible, self.merchantId])

  useEffect(() => {
    openGenRef.current += 1
    lastCommittedFetchSeqRef.current = 0
    lastReceiptConfigSeqRef.current = 0
    latestDetailSnapshotRef.current = null
    detailRef.current = null
    replyIntentRef.current.reset()
    setDetailState(null)
    setErrorState(null)
    setAccessEpoch(accessEpochRef.current)
    setBody('')
    setBusy(false)
    setSending(false)
    setTakeoverPrompt(null)
    setCloseOpen(false)
    void loadDetail()
    return () => {
      openGenRef.current += 1
      detailReqRef.current += 1
    }
  }, [loadDetail, currentSessionKey, self.merchantId, policyRevocationGen])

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

  const applyMutationResult = useCallback((
    targetNo: string,
    updated: MerchantPreSalesActionResponse,
    reqSessionKey: string | null,
    reqOpenGen: number,
    reqAccessGen: number,
    reqMerchantId: number,
    seq: number,
    reqStrictConfirmGen: number,
  ): boolean => {
    if (isRedactedPreSalesActionResponse(updated)) {
      // P0-03: never pass redacted_after_action through mergeMerchantPreSalesDetail / mergeMessagesById.
      purgeConversationSheetCache()
      showToast(
        updated.action === 'released'
          ? '已释放接待，严格模式下不再保留该会话全文'
          : '操作已完成，当前已无该会话全文权限',
        'info',
      )
      onClose()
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
    const merged = commitDetailSnapshot(targetNo, reqSessionKey, reqMerchantId, updated, {
      seq,
      strictPolicyConfirmGen: reqStrictConfirmGen,
      isMutation: true,
    })
    setErrorState(null)
    reportReadIfVisible(targetNo, maxMessageIdOf(merged.messages), reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId)
    return true
  }, [commitDetailSnapshot, liveStrictConfirmGenRef, onClose, purgeConversationSheetCache, reportReadIfVisible, showToast])

  async function runAction(action: () => Promise<MerchantPreSalesActionResponse>, failureMessage: string) {
    const targetNo = detail?.conversationNo ?? conversationNo
    if (!targetNo) return false
    const seq = ++fetchSeqRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    const owns = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    setBusy(true)
    try {
      const updated = await action()
      let keptOpen = false
      if (owns()) {
        keptOpen = applyMutationResult(targetNo, updated, reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId, seq, reqStrictConfirmGen)
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
      return keptOpen && owns()
    } catch (err) {
      if (owns()) {
        if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return false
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
      }
      return false
    } finally {
      if (owns()) setBusy(false)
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
    }, '开始接待并认领失败')
  }

  async function submitReply(takeover = false) {
    const targetNo = detail?.conversationNo ?? conversationNo
    const trimmed = body.trim()
    if (!targetNo || !trimmed || sending) return
    const seq = ++fetchSeqRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqOpenGen = openGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqStrictConfirmGen = liveStrictConfirmGenRef.current
    const reqMerchantId = self.merchantId
    const owns = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && openGenRef.current === reqOpenGen
      && activeNoRef.current === targetNo
      && activeMerchantIdRef.current === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
    setSending(true)
    try {
      const key = replyIntentRef.current.for({
        openGen: reqOpenGen,
        conversationNo: targetNo,
        body: trimmed,
        takeover,
      })
      const updated = await replyMerchantPreSales(targetNo, { body: trimmed, takeover }, key)
      if (owns()) {
        const keptOpen = applyMutationResult(targetNo, updated, reqSessionKey, reqOpenGen, reqAccessGen, reqMerchantId, seq, reqStrictConfirmGen)
        if (keptOpen) {
          setBody('')
          replyIntentRef.current.reset()
          scrollThreadToBottom()
        }
      }
      if (
        mountedRef.current
        && accessGenRef.current === reqAccessGen
        && activeMerchantIdRef.current === reqMerchantId
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      ) {
        onChanged()
      }
    } catch (err) {
      if (owns()) {
        if (handleTerminalAccessError(err, targetNo, reqSessionKey, reqMerchantId)) return
        if (isAlreadyClaimedError(err)) {
          void loadDetail({ background: true })
          if (self.memberRole === 'owner' && !takeover) {
            setTakeoverPrompt('reply')
            return
          }
        }
        if (isDutyNotActiveError(err)) {
          onDutyChanged?.()
        }
        showToast(getApiErrorMessage(err, '发送回复失败'), 'error')
      }
    } finally {
      if (owns()) setSending(false)
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault()
    void submitReply(false)
  }

  const canReplyPublic = Boolean(viewerAccess?.canReplyPublic)
  const timeDividers = detail ? computeChatTimeDividers(detail.messages, (m) => m.createdAt) : []

  return (
    <>
      <SideSheet
        open={Boolean(conversationNo)}
        onOpenChange={(open) => { if (!open) onClose() }}
        title={visibleDetail?.sourceProduct?.name ?? '店铺售前咨询'}
        description={visibleDetail ? `${visibleDetail.conversationNo} · 买家 ${visibleDetail.buyer.nickname ?? visibleDetail.buyer.email}` : undefined}
        meta={visibleDetail && (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${PRE_SALES_STATUS_TONE[visibleDetail.status]}`}>
              {PRE_SALES_STATUS_LABELS[visibleDetail.status]}
            </span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${RECEPTION_STATUS_TONE[visibleDetail.receptionStatus]}`}>
              {RECEPTION_STATUS_LABELS[visibleDetail.receptionStatus]}
            </span>
          </span>
        )}
        locked={busy || sending}
        testId="merchant-pre-sales-sheet"
      >
        {error ? (
          error.claimRequired ? (
            <StrictModeClaimRequiredCard
              channel="pre_sales"
              self={self}
              busy={busy}
              message={error.message}
              onClaim={() => {
                if (!conversationNo) return
                void runAction(() => claimMerchantPreSales(conversationNo), '认领失败')
              }}
              onActivateAndClaim={() => void activateDutyAndClaim()}
              onBack={onClose}
            />
          ) : error.notFound ? (
            <EmptyState icon={Headset} spotIcon="empty-support" title="售前咨询不存在或无权查看" description={error.message} compact />
          ) : (
            <ErrorState title="售前咨询加载失败" description={error.message} onRetry={() => void loadDetail()} />
          )
        ) : !detail || !viewerAccess?.canReadFullText ? (
          <div className="space-y-4 py-2" role="status" aria-label="正在加载售前咨询">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-20 w-5/6 rounded-xl" />
            <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-[var(--color-text-muted)]">买家</dt>
              <dd className="break-all">
                {detail.buyer.nickname ? `${detail.buyer.nickname} · ` : ''}{detail.buyer.email}
              </dd>
              <dt className="text-[var(--color-text-muted)]">咨询来源</dt>
              <dd>
                {detail.sourceProduct
                  ? `${detail.sourceProduct.name}（${detail.sourceProduct.price} 积分）`
                  : '店铺主页通用咨询'}
              </dd>
              <dt className="text-[var(--color-text-muted)]">当前接待</dt>
              <dd data-testid="merchant-pre-sales-reception">
                {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                {detail.claimedBy ? ` · ${detail.claimedBy.nickname ?? `客服 #${detail.claimedBy.id}`}` : ''}
              </dd>
              {detail.status === 'grace' && detail.graceCloseAt && (
                <>
                  <dt className="text-[var(--color-text-muted)]">收尾截止</dt>
                  <dd className="text-[var(--color-warning-text)]">{formatTime(detail.graceCloseAt)} 后将自动关闭</dd>
                </>
              )}
            </dl>

            {viewerAccess && (
              <MerchantCsReceptionBar
                channel="pre_sales"
                self={self}
                viewerAccess={viewerAccess}
                claimedBy={detail.claimedBy}
                busy={busy}
                onClaim={() => void runAction(() => claimMerchantPreSales(detail.conversationNo), '认领失败')}
                onActivateAndClaim={() => void activateDutyAndClaim()}
                onRelease={() => void runAction(() => releaseMerchantPreSales(detail.conversationNo), '释放失败')}
                onTakeover={() => setTakeoverPrompt('claim')}
                extraActions={viewerAccess.canClose ? (
                  <button
                    type="button"
                    className="btn-secondary btn-sm inline-flex items-center gap-1 ml-auto"
                    disabled={busy}
                    data-testid="merchant-pre-sales-close"
                    onClick={() => setCloseOpen(true)}
                  >
                    <XCircle className="w-4 h-4" aria-hidden="true" />关闭咨询
                  </button>
                ) : null}
              />
            )}

            <div
              ref={threadScrollRef}
              onScroll={handleThreadScroll}
              className="max-h-[min(48dvh,420px)] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5"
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
              </ol>
            </div>

            {canReplyPublic && (
              <form
                onSubmit={handleFormSubmit}
                className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4"
                data-testid="merchant-pre-sales-reply-form"
              >
                <p className="text-xs text-[var(--color-text-muted)]">
                  售前咨询仅支持纯文本回复（最多 2,000 字）{!detail.claimedBy ? '；直接回复将自动认领当前会话。' : '。'}
                </p>
                <textarea
                  className="input w-full min-h-[84px]"
                  placeholder="输入纯文本回复内容…"
                  value={body}
                  maxLength={2000}
                  disabled={sending}
                  onChange={(e) => setBody(e.target.value)}
                  aria-label="回复买家内容"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[var(--color-text-muted)]">{body.length} / 2000</span>
                  <button
                    type="submit"
                    className="btn-primary btn-sm inline-flex items-center gap-1"
                    disabled={sending || !body.trim()}
                    data-testid="merchant-pre-sales-send"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    {sending ? '发送中…' : '回复买家'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </SideSheet>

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
            await runAction(() => claimMerchantPreSales(detail.conversationNo, { takeover: true }), '接管失败')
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
      <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
        {isAi && <Bot className="w-3.5 h-3.5 text-[var(--color-primary)]" aria-hidden="true" />}
        <span className="font-medium text-[var(--color-text)]">{senderLabel}</span>
        {isAi && (
          <span className={`rounded bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-semibold ${CHAT_ACTION_LINK_CLASS}`}>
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
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]" data-testid="ai-knowledge-citations">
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
