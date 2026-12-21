import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bot, Loader2, Package, Send, UserRoundCheck, XCircle } from 'lucide-react'
import {
  closeBuyerPreSales,
  createPreSalesConversation,
  getBuyerPreSales,
  handoffBuyerPreSales,
  markBuyerPreSalesRead,
  sendBuyerPreSalesMessage,
  switchPreSalesContextProduct,
} from '../../api/preSales'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import {
  maxMessageIdOf,
  mergeMessagesById,
  resolveSubmittedAiDisclosureVersion,
  useCsDegradedPolling,
} from '../../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { IntentKey } from '../../utils/governance'
import AiDisclosureBanner from '../support/AiDisclosureBanner'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  formatTime,
} from '../support/supportLabels'
import ConfirmDialog from '../ui/ConfirmDialog'
import ErrorState from '../ui/ErrorState'
import { Skeleton } from '../ui/Skeleton'
import type { PreSalesBuyerDetail, PreSalesProductBrief } from '../../types/support'

const PRE_SALES_BODY_MAX = 2000

/**
 * Monotonically merges an incoming conversation snapshot into local state (`P1-06`):
 * - Always union-merges messages by id so a delayed POST/action response NEVER wipes
 *   newer messages already synced via `cs.sync`.
 * - Preserves newer header metadata (`receptionStatus`, `lastActivityAt`, `buyerMessageEpoch`)
 *   when a delayed mutation response carries an older snapshot, while preserving terminal
 *   `closed` transitions monotonically.
 */
function mergePreSalesDetail(
  prev: PreSalesBuyerDetail | null,
  incoming: PreSalesBuyerDetail,
  opts: { incremental?: boolean } = {},
): { merged: PreSalesBuyerDetail; hadNewerLocalState: boolean } {
  if (!prev || prev.conversationNo !== incoming.conversationNo) {
    return { merged: incoming, hadNewerLocalState: false }
  }
  const mergedMessages = mergeMessagesById(prev.messages, incoming.messages)
  const prevMaxId = maxMessageIdOf(prev.messages)
  const incomingMaxId = maxMessageIdOf(incoming.messages)
  const prevActivityMs = Date.parse(prev.lastActivityAt) || 0
  const incomingActivityMs = Date.parse(incoming.lastActivityAt) || 0
  const incomingIsStale =
    (!opts.incremental && incomingMaxId < prevMaxId)
    || incoming.buyerMessageEpoch < prev.buyerMessageEpoch
    || incomingActivityMs < prevActivityMs

  if (incomingIsStale) {
    const preserveClosed = incoming.status === 'closed' && prev.status !== 'closed'
    return {
      merged: {
        ...prev,
        ...(preserveClosed
          ? {
              status: incoming.status,
              storedStatus: incoming.storedStatus,
              closeReason: incoming.closeReason,
              closedAt: incoming.closedAt,
            }
          : {}),
        messages: mergedMessages,
      },
      hadNewerLocalState: true,
    }
  }

  const keepPrevClosed = prev.status === 'closed' && incoming.status !== 'closed'
  return {
    merged: {
      ...incoming,
      ...(keepPrevClosed
        ? {
            status: prev.status,
            storedStatus: prev.storedStatus,
            closeReason: prev.closeReason,
            closedAt: prev.closedAt,
          }
        : {}),
      messages: mergedMessages,
    },
    hadNewerLocalState: false,
  }
}

export interface PreSalesChatPanelProps {
  /** Existing conversation number, or null when starting a new conversation. */
  conversationNo: string | null
  /** Required when starting a new conversation (`conversationNo === null`). */
  merchantId?: number
  merchantName?: string
  /** Optional product context when opening from a PDP (used both on create and for "发送此商品" switch card). */
  candidateProduct?: PreSalesProductBrief | null
  /** Entry metadata for new conversation creation. */
  initialAiEnabled?: boolean
  initialAiDisclosureVersion?: string | null
  initialServiceHoursText?: string | null
  requiresEmailVerification?: boolean
  canStart?: boolean
  onConversationCreated?: (detail: PreSalesBuyerDetail) => void
}

/**
 * Reusable buyer pre-sales chat panel (mounted inside right-side `SideSheet` on
 * desktop and full-screen `/pre-sales/*` page on mobile).
 *
 * Red lines (SPEC-E1..E5 / P0-15 / Astra M4 run 16):
 * - Plain text only (ZERO attachment upload controls).
 * - Product switch card ONLY offers explicit "发送此商品" confirmation; NEVER auto-switches on open.
 * - Never default-injects `aiDisclosureVersion`; submits ONLY when disclosure banner is rendered.
 * - Synchronously wipes messages/draft/pending states on `currentSessionKey` change (`P0-15`).
 * - Incremental `?afterMessageId=` sync updates conversation header even when messages are empty.
 * - Monotonic `/read` cursor advances ONLY when visible & viewing bottom of thread.
 */
export default function PreSalesChatPanel({
  conversationNo,
  merchantId,
  merchantName,
  candidateProduct = null,
  initialAiEnabled = false,
  initialAiDisclosureVersion = null,
  initialServiceHoursText = null,
  requiresEmailVerification = false,
  canStart = true,
  onConversationCreated,
}: PreSalesChatPanelProps) {
  const showToast = useAppStore((s) => s.showToast)
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const [detailState, setDetailState] = useState<{
    conversationNo: string
    sessionKey: string | null
    detail: PreSalesBuyerDetail
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    conversationNo: string | null
    sessionKey: string | null
    message: string
    fatal: boolean
  } | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [switchingProduct, setSwitchingProduct] = useState(false)
  const [handoffBusy, setHandoffBusy] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const [closeBusy, setCloseBusy] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const checkReadVisibilityRef = useRef<() => void>(() => {})
  const sendIntent = useRef(new IntentKey())
  const switchIntent = useRef(new IntentKey())
  const loadReqRef = useRef(0)
  const visitGenRef = useRef(0)
  const lastReadSentRef = useRef(0)
  const activeConvNoRef = useRef<string | null>(conversationNo)
  const detailRef = useRef<PreSalesBuyerDetail | null>(null)
  const mountedRef = useRef(true)

  if (activeConvNoRef.current !== conversationNo) {
    activeConvNoRef.current = conversationNo
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastReadSentRef.current = 0
  }

  const detail =
    conversationNo && detailState?.conversationNo === conversationNo && detailState.sessionKey === currentSessionKey
      ? detailState.detail
      : null
  detailRef.current = detail

  const activeError =
    errorState && errorState.conversationNo === conversationNo && errorState.sessionKey === currentSessionKey
      ? errorState
      : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      visitGenRef.current += 1
      loadReqRef.current += 1
    }
  }, [])

  // P0-15: synchronous full wipe on account / session switch OR conversation switch.
  useEffect(() => {
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastReadSentRef.current = 0
    sendIntent.current.reset()
    switchIntent.current.reset()
    setDraft('')
    setSending(false)
    setSwitchingProduct(false)
    setHandoffBusy(false)
    setCloseOpen(false)
    setCloseBusy(false)
    setDetailState(null)
    setErrorState(null)
  }, [currentSessionKey, conversationNo])

  const evictFatal = useCallback((targetNo: string | null, sessionKey: string | null, message: string) => {
    visitGenRef.current += 1
    loadReqRef.current += 1
    sendIntent.current.reset()
    switchIntent.current.reset()
    setSending(false)
    setSwitchingProduct(false)
    setHandoffBusy(false)
    setCloseOpen(false)
    setCloseBusy(false)
    setDetailState(null)
    setErrorState({ conversationNo: targetNo, sessionKey, message, fatal: true })
  }, [])

  const isThreadBottomActuallyVisible = useCallback((el: HTMLDivElement): boolean => {
    const nearInnerBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48
    if (!nearInnerBottom) return false

    const scrollRect = el.getBoundingClientRect()
    const sentinel = bottomSentinelRef.current
    const sentinelRect = sentinel?.getBoundingClientRect()
    const rootRect = typeof document !== 'undefined' ? document.documentElement.getBoundingClientRect() : null
    // In jsdom (no layout engine), all rects are 0x0 unless mocked; keep inner scroll-geometry check working.
    const hasRealLayout =
      Boolean(rootRect && (rootRect.width > 0 || rootRect.height > 0))
      || scrollRect.width > 0
      || scrollRect.height > 0
      || Boolean(sentinelRect && (sentinelRect.width > 0 || sentinelRect.height > 0))
    if (!hasRealLayout) return true

    if (scrollRect.height <= 0 || typeof window === 'undefined') return false
    const vv = window.visualViewport
    const hasValidVisualViewport = Boolean(vv && vv.height > 0)
    const viewportTop = hasValidVisualViewport ? vv!.offsetTop : 0
    const viewportBottom = viewportTop + (hasValidVisualViewport ? vv!.height : window.innerHeight)
    let visibleTop = Math.max(viewportTop, scrollRect.top)
    let visibleBottom = Math.min(viewportBottom, scrollRect.bottom)
    // Also intersect with any scrollable/clipping ancestor (e.g. desktop SideSheet body).
    let parent = el.parentElement
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const overflowY = window.getComputedStyle(parent).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'hidden' || overflowY === 'clip') {
        const parentRect = parent.getBoundingClientRect()
        if (parentRect.height > 0) {
          visibleTop = Math.max(visibleTop, parentRect.top)
          visibleBottom = Math.min(visibleBottom, parentRect.bottom)
        }
      }
      parent = parent.parentElement
    }
    if (visibleBottom <= visibleTop) return false

    if (sentinelRect) {
      return sentinelRect.top <= visibleBottom + 4 && sentinelRect.bottom >= visibleTop - 4
    }
    return true
  }, [])

  const advanceReadCursorIfVisible = useCallback((targetNo: string, nextDetail: PreSalesBuyerDetail, reqSessionKey: string | null, reqVisitGen: number) => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const maxId = maxMessageIdOf(nextDetail.messages)
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    const el = scrollRef.current
    // P2-01 + P2-R2-01: NEVER advance /read before the message list is mounted, scrolled near bottom,
    // AND the bottom of the thread actually intersects the visible viewport (outer + inner scroll).
    if (!el || !isThreadBottomActuallyVisible(el)) return
    lastReadSentRef.current = maxId
    void markBuyerPreSalesRead(targetNo, maxId)
      .then(() => {
        if (
          mountedRef.current
          && visitGenRef.current === reqVisitGen
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        ) {
          void refreshSupportUnread()
        }
      })
      .catch(() => {
        // Keep monotonic cursor conservative on transient failure; allow retry next sync.
        if (lastReadSentRef.current === maxId) lastReadSentRef.current = Math.max(0, maxId - 1)
      })
  }, [isThreadBottomActuallyVisible, refreshSupportUnread])

  const commitDetailSnapshot = useCallback((
    targetNo: string,
    reqSessionKey: string | null,
    incoming: PreSalesBuyerDetail,
    opts?: { incremental?: boolean },
  ): boolean => {
    // P2-R2-05: compute staleness against `detailRef.current` synchronously OUTSIDE React's
    // functional updater so the updater stays 100% pure and never relies on React invoking
    // the updater synchronously during batched/concurrent updates.
    const refPrev = detailRef.current && detailRef.current.conversationNo === targetNo
      ? detailRef.current
      : null
    const { merged: nextForRef, hadNewerLocalState } = mergePreSalesDetail(refPrev, incoming, opts)
    detailRef.current = nextForRef

    setDetailState((prevState) => {
      const prevDetail =
        prevState && prevState.conversationNo === targetNo && prevState.sessionKey === reqSessionKey
          ? prevState.detail
          : null
      const { merged } = mergePreSalesDetail(prevDetail, incoming, opts)
      return { conversationNo: targetNo, sessionKey: reqSessionKey, detail: merged }
    })
    return hadNewerLocalState
  }, [])

  const loadDetail = useCallback(async (opts?: { background?: boolean; incremental?: boolean }) => {
    if (!conversationNo) return
    const targetNo = conversationNo
    const reqId = ++loadReqRef.current
    const reqVisitGen = visitGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    const currentDetail = detailRef.current
    const afterMessageId = opts?.incremental && currentDetail && currentDetail.conversationNo === targetNo
      ? maxMessageIdOf(currentDetail.messages)
      : undefined
    const isIncremental = Boolean(afterMessageId && afterMessageId > 0)

    const owns = () =>
      mountedRef.current
      && reqId === loadReqRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    if (!background) {
      setErrorState((prev) => (prev?.conversationNo === targetNo && prev.sessionKey === reqSessionKey ? null : prev))
    }

    try {
      const fetched = await getBuyerPreSales(targetNo, isIncremental ? { afterMessageId } : undefined)
      if (!owns()) return
      commitDetailSnapshot(targetNo, reqSessionKey, fetched, { incremental: isIncremental })
      setErrorState(null)
    } catch (err) {
      if (!owns()) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        evictFatal(targetNo, reqSessionKey, getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'))
        return
      }
      if (!background) {
        setErrorState({
          conversationNo: targetNo,
          sessionKey: reqSessionKey,
          message: getApiErrorMessage(err, '售前会话加载失败'),
          fatal: false,
        })
      }
    }
  }, [conversationNo, commitDetailSnapshot, evictFatal])

  useEffect(() => {
    if (!conversationNo) return
    void loadDetail()
  }, [conversationNo, currentSessionKey, loadDetail])

  const triggerIncrementalSync = useCallback(() => {
    if (!activeConvNoRef.current) return
    void loadDetail({ background: true, incremental: true })
  }, [loadDetail])

  useNotificationInvalidation('cs.buyer', triggerIncrementalSync)
  useNotificationInvalidation('all.visible', triggerIncrementalSync)
  useCsDegradedPolling({
    enabled: Boolean(conversationNo && !activeError?.fatal),
    onPoll: triggerIncrementalSync,
  })

  // P2-01 + P2-R2-01: advance /read ONLY after message list DOM is mounted, near inner bottom,
  // AND the bottom sentinel actually enters the visible browser viewport (outer scroll, inner scroll, resize, or layout shift).
  useEffect(() => {
    if (!detail || !conversationNo) {
      checkReadVisibilityRef.current = () => {}
      return
    }
    const checkAndAdvance = () => {
      const el = scrollRef.current
      if (!el) return
      if (isThreadBottomActuallyVisible(el)) {
        advanceReadCursorIfVisible(conversationNo, detail, currentSessionKey, visitGenRef.current)
      }
    }
    checkReadVisibilityRef.current = checkAndAdvance
    checkAndAdvance()
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkAndAdvance()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('scroll', checkAndAdvance, { passive: true, capture: true })
    window.addEventListener('resize', checkAndAdvance, { passive: true })
    const vv = window.visualViewport
    vv?.addEventListener('resize', checkAndAdvance)
    vv?.addEventListener('scroll', checkAndAdvance)
    let observer: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined' && bottomSentinelRef.current) {
      observer = new IntersectionObserver(() => {
        checkAndAdvance()
      }, { root: null, threshold: 0 })
      observer.observe(bottomSentinelRef.current)
    }
    return () => {
      checkReadVisibilityRef.current = () => {}
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('scroll', checkAndAdvance, { capture: true })
      window.removeEventListener('resize', checkAndAdvance)
      vv?.removeEventListener('resize', checkAndAdvance)
      vv?.removeEventListener('scroll', checkAndAdvance)
      observer?.disconnect()
    }
  }, [detail, conversationNo, currentSessionKey, advanceReadCursorIfVisible, isThreadBottomActuallyVisible])

  const effectiveAiEnabled = detail ? detail.aiEnabled : initialAiEnabled
  const effectiveDisclosureVersion = detail ? (detail.aiDisclosureVersion ?? null) : initialAiDisclosureVersion
  const effectiveServiceHoursText = detail ? detail.serviceHoursText : initialServiceHoursText
  const submittedDisclosureVersion = resolveSubmittedAiDisclosureVersion(
    effectiveAiEnabled,
    effectiveDisclosureVersion,
  )

  const isClosed = detail?.status === 'closed'
  const showSwitchProductCard = Boolean(
    detail
    && detail.status === 'open'
    && candidateProduct
    && detail.sourceProduct?.id !== candidateProduct.id,
  )
  const canRequestHuman = Boolean(
    detail
    && detail.status === 'open'
    && detail.aiEnabled
    && detail.receptionStatus !== 'waiting_human'
    && detail.receptionStatus !== 'human_active',
  )

  async function handleSend() {
    const body = draft.trim()
    if (!body || sending) return
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const targetNo = conversationNo
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    setSending(true)
    try {
      if (!targetNo) {
        if (!merchantId && !candidateProduct?.id) {
          showToast('缺少店铺或商品信息，无法发起咨询', 'error')
          return
        }
        const sourceType = candidateProduct ? 'product' : 'shop'
        const key = sendIntent.current.for({
          visitGen: reqVisitGen,
          op: 'create',
          sourceType,
          merchantId: sourceType === 'shop' ? merchantId : undefined,
          productId: sourceType === 'product' ? candidateProduct?.id : undefined,
          body,
          aiDisclosureVersion: submittedDisclosureVersion,
        })
        const created = await createPreSalesConversation(
          {
            sourceType,
            ...(sourceType === 'shop' ? { merchantId } : { productId: candidateProduct?.id }),
            body,
            ...(submittedDisclosureVersion !== undefined ? { aiDisclosureVersion: submittedDisclosureVersion } : {}),
          },
          key,
        )
        if (!owns()) return
        sendIntent.current.reset()
        setDraft('')
        setDetailState({ conversationNo: created.conversationNo, sessionKey: reqSessionKey, detail: created })
        onConversationCreated?.(created)
        void refreshSupportUnread()
      } else {
        const key = sendIntent.current.for({
          visitGen: reqVisitGen,
          op: 'message',
          conversationNo: targetNo,
          body,
          aiDisclosureVersion: submittedDisclosureVersion,
        })
        const updated = await sendBuyerPreSalesMessage(
          targetNo,
          {
            body,
            ...(submittedDisclosureVersion !== undefined ? { aiDisclosureVersion: submittedDisclosureVersion } : {}),
          },
          key,
        )
        if (!owns()) return
        sendIntent.current.reset()
        setDraft('')
        const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated)
        if (hadNewer) triggerIncrementalSync()
        void refreshSupportUnread()
      }
    } catch (err) {
      if (!owns()) return
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
        evictFatal(targetNo, reqSessionKey, getApiErrorMessage(err, '无法发送消息'))
        return
      }
      showToast(getApiErrorMessage(err, '发送失败，请稍后重试'), 'error')
    } finally {
      if (owns()) setSending(false)
    }
  }

  async function handleSwitchProduct() {
    if (!detail || !candidateProduct || switchingProduct) return
    const targetNo = detail.conversationNo
    const targetProductId = candidateProduct.id
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    setSwitchingProduct(true)
    try {
      const key = switchIntent.current.for({ visitGen: reqVisitGen, conversationNo: targetNo, productId: targetProductId })
      const updated = await switchPreSalesContextProduct(targetNo, targetProductId, key)
      if (!owns()) return
      switchIntent.current.reset()
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated)
      if (hadNewer) triggerIncrementalSync()
      showToast('已切换当前咨询商品', 'success')
    } catch (err) {
      if (!owns()) return
      showToast(getApiErrorMessage(err, '切换商品失败，请稍后重试'), 'error')
    } finally {
      if (owns()) setSwitchingProduct(false)
    }
  }

  async function handleHandoff() {
    if (!detail || handoffBusy) return
    const targetNo = detail.conversationNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    setHandoffBusy(true)
    try {
      const updated = await handoffBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated)
      if (hadNewer) triggerIncrementalSync()
      showToast(updated.handoffApplied === false ? '当前已由人工客服接待或排队中' : '已转人工客服，请稍候', 'info')
    } catch (err) {
      if (!owns()) return
      showToast(getApiErrorMessage(err, '转人工失败，请稍后重试'), 'error')
    } finally {
      if (owns()) setHandoffBusy(false)
    }
  }

  async function handleClose() {
    if (!detail || closeBusy) return
    const targetNo = detail.conversationNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    setCloseBusy(true)
    setCloseOpen(false)
    try {
      const updated = await closeBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated)
      if (hadNewer) triggerIncrementalSync()
      showToast('售前咨询已关闭', 'success')
    } catch (err) {
      if (!owns()) return
      showToast(getApiErrorMessage(err, '关闭失败'), 'error')
    } finally {
      if (owns()) setCloseBusy(false)
    }
  }

  if (activeError) {
    return (
      <div className="py-4" data-testid="presales-chat-error">
        <ErrorState
          title="无法打开售前咨询"
          description={activeError.message}
          onRetry={activeError.fatal ? undefined : () => void loadDetail()}
        />
      </div>
    )
  }

  if (conversationNo && !detail) {
    return (
      <div className="space-y-3 py-2" role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
        <Skeleton className="h-12 w-full rounded-xl" />
        <Skeleton className="h-20 w-4/5 rounded-xl" />
        <Skeleton className="h-16 w-3/5 rounded-xl ml-auto" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 flex-1 h-full min-h-min md:min-h-[360px]" data-testid="presales-chat-panel">
      {/* Header status & top handoff bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-semibold text-sm text-[var(--color-text)] truncate">
            {detail?.merchantName ?? merchantName ?? '店铺售前咨询'}
          </span>
          {detail && (
            <>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${PRE_SALES_STATUS_TONE[detail.status]}`} data-testid="presales-status-badge">
                {PRE_SALES_STATUS_LABELS[detail.status]}
              </span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[detail.receptionStatus]}`} data-testid="presales-reception-badge">
                {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canRequestHuman && (
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1"
              disabled={handoffBusy}
              onClick={() => void handleHandoff()}
              data-testid="presales-handoff-button"
            >
              <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
              {handoffBusy ? '转接中…' : '转人工客服'}
            </button>
          )}
          {detail && !isClosed && (
            <button
              type="button"
              className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-danger)] inline-flex items-center gap-1 cursor-pointer"
              disabled={closeBusy}
              onClick={() => setCloseOpen(true)}
              data-testid="presales-close-button"
            >
              <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
              结束咨询
            </button>
          )}
        </div>
      </div>

      {/* Disclosure + service hours */}
      <div className="shrink-0">
        <AiDisclosureBanner
          aiEnabled={effectiveAiEnabled}
          aiDisclosureVersion={effectiveDisclosureVersion}
          serviceHoursText={effectiveServiceHoursText}
          compact
        />
      </div>

      {/* Explicit "发送此商品" confirmation card when entering an existing shop chat from another product (B) */}
      {showSwitchProductCard && candidateProduct && (
        <div
          className="shrink-0 rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-background)] p-3 flex items-center justify-between gap-3"
          data-testid="presales-switch-product-card"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Package className="w-5 h-5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-xs text-[var(--color-text-muted)]">正在浏览同店另一款商品</div>
              <div className="text-sm font-semibold text-[var(--color-text)] truncate">{candidateProduct.name}</div>
              <div className="text-xs text-[var(--color-primary)] font-semibold">{candidateProduct.price} 积分</div>
            </div>
          </div>
          <button
            type="button"
            className="btn-primary btn-sm shrink-0"
            disabled={switchingProduct}
            onClick={() => void handleSwitchProduct()}
            data-testid="presales-switch-product-confirm"
          >
            {switchingProduct ? '发送中…' : '发送此商品'}
          </button>
        </div>
      )}

      {/* Current product context banner when creating a new product-sourced chat */}
      {!detail && candidateProduct && (
        <div className="shrink-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-[var(--color-text)] truncate">咨询商品：{candidateProduct.name}</span>
          <span className="text-[var(--color-primary)] font-bold shrink-0">{candidateProduct.price} 积分</span>
        </div>
      )}

      {/* Message list */}
      <div
        ref={scrollRef}
        className="flex-1 basis-0 min-h-[12rem] overflow-y-auto pr-1 md:basis-auto md:max-h-[55dvh]"
        onScroll={() => {
          checkReadVisibilityRef.current()
        }}
        data-testid="presales-message-list"
      >
        {!detail || detail.messages.length === 0 ? (
          <p className="text-xs text-center text-[var(--color-text-muted)] py-8">
            发送纯文本问题即可开始售前咨询。V1 售前咨询暂不支持发送图片或文件。
          </p>
        ) : (
          <ol className="flex flex-col gap-3" aria-label="售前对话记录">
            {detail.messages.map((m) => {
              if (m.kind === 'event') {
                return (
                  <li key={m.id} className="self-center text-xs text-[var(--color-text-muted)] text-center px-3" data-testid="presales-event">
                    {m.body} · {formatTime(m.createdAt)}
                  </li>
                )
              }
              if (m.kind === 'product_card') {
                return (
                  <li key={m.id} className="self-center w-full max-w-sm rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-xs" data-testid="presales-product-card-message">
                    <div className="text-[var(--color-text-muted)] mb-1">切换咨询商品 · {formatTime(m.createdAt)}</div>
                    <div className="font-semibold text-[var(--color-text)]">{m.contextProduct?.name ?? m.body}</div>
                    {m.contextProduct && (
                      <div className="mt-1 flex items-center justify-between">
                        <span className="text-[var(--color-primary)] font-bold">{m.contextProduct.price} 积分</span>
                        <Link to={`/product/${m.contextProduct.id}`} className="text-[var(--color-primary)] hover:underline">
                          查看商品
                        </Link>
                      </div>
                    )}
                  </li>
                )
              }
              const mine = m.author === 'buyer'
              const isAi = m.senderType === 'ai'
              const label = mine
                ? '我'
                : m.authorDisplayName || (isAi ? `${detail.merchantName} · AI 客服` : `${detail.merchantName} · 客服`)
              return (
                <li
                  key={m.id}
                  className={`flex flex-col gap-1 max-w-[88%] ${mine ? 'self-end items-end' : 'self-start items-start'}`}
                  data-testid="presales-message"
                >
                  <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
                    {isAi && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]" data-testid="ai-sender-badge">
                        <Bot className="w-3 h-3" aria-hidden="true" />AI
                      </span>
                    )}
                    <span>{label} · {formatTime(m.createdAt)}</span>
                  </span>
                  <div
                    className={`rounded-2xl border px-3.5 py-2.5 text-sm text-[var(--color-text)] whitespace-pre-wrap break-words ${
                      mine
                        ? 'bg-[var(--color-primary-tint)] border-[var(--color-primary-border-subtle)]'
                        : 'bg-[var(--color-surface)] border-[var(--color-border)]'
                    }`}
                  >
                    {m.body}
                  </div>
                  {isAi && canRequestHuman && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer disabled:opacity-50"
                      disabled={handoffBusy}
                      onClick={() => void handleHandoff()}
                      data-testid="ai-reply-handoff-button"
                    >
                      <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      未解决？转人工客服
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        )}
        <div ref={bottomSentinelRef} aria-hidden="true" className="h-px w-full shrink-0" data-testid="presales-bottom-sentinel" />
      </div>

      {/* Grace / Closed / Email Verification notices + Plain-text composer (NO attachments) */}
      {isClosed ? (
        <p className="shrink-0 text-xs text-center text-[var(--color-text-muted)] py-2 border-t border-[var(--color-border)]">
          该售前会话已关闭。
        </p>
      ) : !detail && requiresEmailVerification ? (
        <div className="shrink-0 rounded-xl bg-[var(--color-warning-bg)] px-3 py-2.5 text-xs text-[var(--color-warning-text)] flex items-center justify-between gap-2">
          <span>发起售前咨询前请先完成邮箱验证。</span>
          <Link to="/profile" className="font-semibold underline shrink-0">前往验证</Link>
        </div>
      ) : !detail && !canStart ? (
        <p className="shrink-0 text-xs text-[var(--color-text-muted)] border-t border-[var(--color-border)] pt-2">
          当前账号身份不可向该店铺发起买家售前咨询。
        </p>
      ) : (
        <div className="shrink-0 border-t border-[var(--color-border)] pt-3 flex flex-col gap-2">
          {detail?.status === 'grace' && (
            <p className="text-xs text-[var(--color-warning-text)] bg-[var(--color-warning-bg)] rounded-lg px-2.5 py-1.5">
              店铺客服服务已进入收尾期，仅支持人工客服继续沟通（{detail.graceCloseAt ? `预计 ${formatTime(detail.graceCloseAt)} 自动关闭` : '即将自动关闭'}）。
            </p>
          )}
          <div className="flex items-end gap-2">
            <textarea
              className="input flex-1 resize-none min-h-[72px] text-sm"
              value={draft}
              maxLength={PRE_SALES_BODY_MAX}
              placeholder="输入你想咨询的问题（仅支持纯文本，请勿粘贴密码或卡密）"
              aria-label="售前咨询消息"
              disabled={sending}
              onChange={(e) => setDraft(e.target.value)}
              data-testid="presales-composer-input"
            />
            <button
              type="button"
              className="btn-primary px-4 min-h-[44px] text-sm inline-flex items-center gap-1.5 shrink-0"
              disabled={!draft.trim() || sending}
              onClick={() => void handleSend()}
              data-testid="presales-composer-send"
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
              发送
            </button>
          </div>
          <p className="text-[11px] text-[var(--color-text-muted)]">仅支持纯文本消息（最多 {PRE_SALES_BODY_MAX} 字），不支持图片或文件附件。</p>
        </div>
      )}

      <ConfirmDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        title="结束售前咨询？"
        description="关闭后该会话将变为只读，无法继续发送消息。"
        confirmLabel="结束咨询"
        tone="danger"
        onConfirm={() => void handleClose()}
      />
    </div>
  )
}
