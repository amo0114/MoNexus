import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  ChevronRight,
  Clock,
  Loader2,
  Lock,
  MailWarning,
  MessageSquare,
  MessageSquareMore,
  MoreHorizontal,
  Package,
  Send,
  ShieldAlert,
  Store,
  UserRoundCheck,
  XCircle,
} from 'lucide-react'
import {
  closeBuyerPreSales,
  createPreSalesConversation,
  getBuyerPreSales,
  getPreSalesEntry,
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
import AiDisclosureBanner, { type AiDisclosureContextMode } from '../support/AiDisclosureBanner'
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
import { PreSalesServiceInfoDialog } from './PreSalesContextRail'
import type { PreSalesCandidateProduct } from '../../hooks/usePreSalesEntry'
import type { PreSalesBuyerDetail, PreSalesBuyerMessage } from '../../types/support'

const PRE_SALES_BODY_MAX = 2000

/**
 * Owner-approved V1 static neutral quick-prompt chips for `/pre-sales/new`.
 * Clicking fills the composer textarea and focuses it; NEVER auto-sends or creates a conversation.
 */
export const PRE_SALES_QUICK_PROMPTS = [
  '购买后如何交付？',
  '支持哪些设备？',
  '有效期从何时算起？',
  '使用前需要准备什么？',
] as const

function closeReasonCopy(closeReason: string | null | undefined): string {
  if (closeReason === 'buyer_closed') return '你已结束本次咨询，仅可查看记录。'
  if (closeReason === 'merchant_closed') return '店铺已结束本次咨询，仅可查看记录。'
  if (closeReason === 'service_grace_ended') return '服务收尾期已结束，会话已自动关闭，仅可查看记录。'
  return '本次咨询已关闭，仅可查看记录。'
}

/**
 * Shared 2D visible-viewport intersection check (`P1-01` & `P1-R2-03`).
 * Intersects `targetRect` against `visualViewport` (both X and Y, including
 * pinch-zoom `offsetLeft`/`offsetTop` and `width`/`height`) and every
 * scrolling/clipping ancestor container along both axes.
 */
function hasPositive2DViewportIntersection(
  anchorEl: HTMLElement,
  targetRect: DOMRect,
): boolean {
  if (targetRect.width <= 0 || targetRect.height <= 0 || typeof window === 'undefined') {
    return false
  }
  const vv = window.visualViewport
  const hasValidVvX = Boolean(vv && typeof vv.width === 'number' && vv.width > 0)
  const hasValidVvY = Boolean(vv && typeof vv.height === 'number' && vv.height > 0)
  let visibleLeft = hasValidVvX && typeof vv!.offsetLeft === 'number' ? vv!.offsetLeft : 0
  let visibleTop = hasValidVvY && typeof vv!.offsetTop === 'number' ? vv!.offsetTop : 0
  let visibleRight = visibleLeft + (hasValidVvX ? vv!.width : window.innerWidth)
  let visibleBottom = visibleTop + (hasValidVvY ? vv!.height : window.innerHeight)

  let parent = anchorEl.parentElement
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const pStyle = window.getComputedStyle(parent)
    const clipsX = pStyle.overflowX === 'auto' || pStyle.overflowX === 'scroll' || pStyle.overflowX === 'hidden' || pStyle.overflowX === 'clip'
    const clipsY = pStyle.overflowY === 'auto' || pStyle.overflowY === 'scroll' || pStyle.overflowY === 'hidden' || pStyle.overflowY === 'clip'
    if (clipsX || clipsY) {
      const pRect = parent.getBoundingClientRect()
      if (clipsX) {
        if (pRect.width <= 0) return false
        visibleLeft = Math.max(visibleLeft, pRect.left)
        visibleRight = Math.min(visibleRight, pRect.right)
      }
      if (clipsY) {
        if (pRect.height <= 0) return false
        visibleTop = Math.max(visibleTop, pRect.top)
        visibleBottom = Math.min(visibleBottom, pRect.bottom)
      }
    }
    parent = parent.parentElement
  }

  const intersectW = Math.min(targetRect.right, visibleRight) - Math.max(targetRect.left, visibleLeft)
  const intersectH = Math.min(targetRect.bottom, visibleBottom) - Math.max(targetRect.top, visibleTop)
  return intersectW > 0 && intersectH > 0
}

/**
 * Verify that the rendered AI disclosure banner DOM node is genuinely mounted,
 * not CSS-hidden, and visibly intersects `visualViewport` as well as every
 * clipping/scrollable ancestor in 2D before submitting `aiDisclosureVersion` (`R3` / P1-01).
 */
function isDisclosureBannerActuallyVisible(el: HTMLDivElement | null): boolean {
  if (!el || !el.isConnected) return false
  if (typeof window === 'undefined') return true
  let cur: HTMLElement | null = el
  while (cur && cur !== document.documentElement) {
    if (cur.hasAttribute('hidden')) return false
    const style = window.getComputedStyle(cur)
    if (
      style.display === 'none'
      || style.visibility === 'hidden'
      || (style.opacity !== '' && Number(style.opacity) === 0)
    ) {
      return false
    }
    cur = cur.parentElement
  }
  const rootRect = document.documentElement.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  const hasRealLayout =
    rootRect.width > 0 || rootRect.height > 0 || rect.width > 0 || rect.height > 0
  if (!hasRealLayout) return true
  return hasPositive2DViewportIntersection(el, rect)
}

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
  opts: { incremental?: boolean; headerSupersededByOrder?: boolean } = {},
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
    Boolean(opts.headerSupersededByOrder)
    || (!opts.incremental && incomingMaxId < prevMaxId)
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
              aiEnabled: false,
              aiDisclosureVersion: null,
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
            aiEnabled: false,
            aiDisclosureVersion: null,
          }
        : {}),
      messages: mergedMessages,
    },
    hadNewerLocalState: false,
  }
}

interface PendingUnknownSend {
  op: 'create' | 'message'
  conversationNo: string | null
  body: string
  sourceType: 'shop' | 'product' | null
  merchantId: number | undefined
  productId: number | null
  contextProductIdSnapshot: number | null
  aiDisclosureVersion: string | undefined
  attemptedDisclosureVersions: Array<string | undefined>
  idempotencyKey: string
  priorMaxMessageId: number
  /** P1-R8-01: once reconciliation observed mismatch/unavailable, even a matching disclosure retry MUST re-verify eligibility first. */
  requiresReconcileBeforeReplay?: boolean
}

function addAttemptedDisclosure(
  list: Array<string | undefined>,
  version: string | undefined,
): Array<string | undefined> {
  return list.includes(version) ? list : [...list, version]
}

function matchesPendingBuyerMessage(
  m: PreSalesBuyerMessage,
  pending: PendingUnknownSend,
): boolean {
  if (m.id <= pending.priorMaxMessageId) return false
  if (m.kind !== 'message' || m.author !== 'buyer') return false
  if (m.body !== pending.body) return false
  if ((m.contextProductIdSnapshot ?? null) !== pending.contextProductIdSnapshot) return false
  const msgDisclosure = m.aiDisclosureVersion ?? undefined
  return pending.attemptedDisclosureVersions.includes(msgDisclosure)
}

function matchesPendingCreatedConversation(
  conv: PreSalesBuyerDetail,
  pending: PendingUnknownSend,
): boolean {
  if (pending.op !== 'create') return false
  if (conv.sourceType !== pending.sourceType) return false
  if ((conv.initialProduct?.id ?? null) !== pending.productId) return false
  if (pending.sourceType === 'shop' && pending.merchantId != null && conv.merchantId !== pending.merchantId) {
    return false
  }
  const firstBuyerMsg = conv.messages.find((m) => m.kind === 'message' && m.author === 'buyer')
  if (!firstBuyerMsg) return false
  if (firstBuyerMsg.body !== pending.body) return false
  if ((firstBuyerMsg.contextProductIdSnapshot ?? null) !== pending.productId) return false
  const msgDisclosure = firstBuyerMsg.aiDisclosureVersion ?? undefined
  return pending.attemptedDisclosureVersions.includes(msgDisclosure)
}

export interface PreSalesPanelSyncSnapshot {
  detail: PreSalesBuyerDetail | null
  loading: boolean
  switchingProduct: boolean
  fatalError: boolean
}

export interface PreSalesChatPanelProps {
  /** Existing conversation number, or null when starting a new conversation. */
  conversationNo: string | null
  /** Required when starting a new conversation (`conversationNo === null`). */
  merchantId?: number
  merchantName?: string
  /** Authoritative product ID from URL when starting a product-sourced conversation (`P1-02`). */
  targetProductId?: number
  /** Optional product context when opening from a PDP (used both on create and for "发送此商品" switch card). */
  candidateProduct?: PreSalesCandidateProduct | null
  /** Entry metadata for new conversation creation. */
  initialAiEnabled?: boolean
  initialAiDisclosureVersion?: string | null
  initialServiceHoursText?: string | null
  requiresEmailVerification?: boolean
  canStart?: boolean
  /** Mobile `<768px` full-screen immersive presentation (AppBar absorbs back + overflow menu). */
  mobileImmersive?: boolean
  /** Safe internal return path used by mobile immersive AppBar back button. */
  returnTo?: string
  returnLabel?: string
  /** Hide inline product/switch bar on desktop `≥1024px` where `PreSalesRightRail` hosts the sole product cards. */
  hideInlineProductContext?: boolean
  onConversationCreated?: (detail: PreSalesBuyerDetail) => void
  onSyncSnapshotChange?: (snapshot: PreSalesPanelSyncSnapshot) => void
  /** Exposes the panel's single idempotent switch handler to the desktop right rail. */
  switchProductActionRef?: React.MutableRefObject<(() => void) | null>
}

/**
 * Buyer pre-sales chat workspace (Desktop Option B main column, Tablet single column,
 * and Mobile full-screen immersive `/pre-sales/*`).
 *
 * Red lines (SPEC-E1..E5 / P0-15 / Astra design spec):
 * - Plain text only (ZERO attachment upload controls).
 * - Product switch card ONLY offers explicit "发送此商品" confirmation; NEVER auto-switches on open.
 * - Never default-injects `aiDisclosureVersion`; submits ONLY when disclosure banner is mounted & visible.
 * - Synchronously wipes messages/draft/pending states on `currentSessionKey` change (`P0-15`).
 * - Incremental `?afterMessageId=` sync updates conversation header even when messages are empty.
 * - Monotonic `/read` cursor advances ONLY when visible & viewing bottom of thread (`P2-01`).
 */
export default function PreSalesChatPanel({
  conversationNo,
  merchantId,
  merchantName,
  targetProductId,
  candidateProduct = null,
  initialAiEnabled = false,
  initialAiDisclosureVersion = null,
  initialServiceHoursText = null,
  requiresEmailVerification = false,
  canStart = true,
  mobileImmersive = false,
  returnTo = '/support?tab=pre-sales',
  returnLabel = '返回客服消息',
  hideInlineProductContext = false,
  onConversationCreated,
  onSyncSnapshotChange,
  switchProductActionRef,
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
  const [menuOpen, setMenuOpen] = useState(false)
  const [serviceInfoOpen, setServiceInfoOpen] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const disclosureBannerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const lastAppliedPromptRef = useRef<string | null>(null)
  const checkReadVisibilityRef = useRef<() => void>(() => {})
  const sendIntent = useRef(new IntentKey())
  const switchIntent = useRef(new IntentKey())
  // P1-R2-02 + P1-R3-01..03 + P2-R3-01: retain pending unknown-outcome send metadata
  // (original key, original priorMaxMessageId, original context & attempted disclosures) so
  // retries across 429, consecutive timeouts, disclosure visibility shifts, or AI disabling
  // NEVER silently rotate Idempotency-Key or falsely claim another tab's message as delivered.
  const pendingUnknownSendRef = useRef<PendingUnknownSend | null>(null)
  const loadReqRef = useRef(0)
  const visitGenRef = useRef(0)
  const lastReadSentRef = useRef(0)
  const activeConvNoRef = useRef<string | null>(conversationNo)
  const detailRef = useRef<PreSalesBuyerDetail | null>(null)
  const sendingRef = useRef(false)
  const detailCommitSeqRef = useRef(0)
  // P1-R7-01 + P1-R7-02: separate push realtime invalidation generation (`cs.buyer` / `all.visible`)
  // from periodic degraded polling, and suppress periodic polling synchronously while reconciling.
  const invalidationGenRef = useRef(0)
  const reconcilingRef = useRef(false)
  // P1-R6-03 + P1-R6-04: unified strictly monotonic fetch-start sequence shared across
  // loadDetail, reconcilePendingSend, and write mutations so late earlier-started responses
  // still monotonically merge messages & terminal `closed` without ever overwriting newer
  // header state (such as restored `aiEnabled: true` with an identical timestamp).
  const fetchSeqRef = useRef(0)
  const lastCommittedFetchSeqRef = useRef(0)
  const candidateDisclosureRef = useRef<string | undefined>(undefined)
  // P1-R5-01: coalesce background polls & invalidations while a load for the same
  // conversation/session/visit is already in flight so 10s degraded polling NEVER starves
  // 12s-15s slow GET responses and traps the workspace on loading skeletons.
  const inFlightLoadRef = useRef<{
    conversationNo: string
    sessionKey: string | null
    visitGen: number
    reqId: number
  } | null>(null)
  const pendingBgSyncReasonRef = useRef<'none' | 'poll' | 'realtime'>('none')
  const mountedRef = useRef(true)

  if (activeConvNoRef.current !== conversationNo) {
    activeConvNoRef.current = conversationNo
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastReadSentRef.current = 0
    lastCommittedFetchSeqRef.current = 0
    inFlightLoadRef.current = null
    pendingBgSyncReasonRef.current = 'none'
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
      inFlightLoadRef.current = null
      pendingBgSyncReasonRef.current = 'none'
      reconcilingRef.current = false
      sendingRef.current = false
    }
  }, [])

  // P0-15: synchronous full wipe on account / session switch OR conversation switch.
  useEffect(() => {
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastReadSentRef.current = 0
    lastCommittedFetchSeqRef.current = 0
    inFlightLoadRef.current = null
    pendingBgSyncReasonRef.current = 'none'
    reconcilingRef.current = false
    detailCommitSeqRef.current += 1
    sendIntent.current.reset()
    switchIntent.current.reset()
    pendingUnknownSendRef.current = null
    lastAppliedPromptRef.current = null
    setDraft('')
    sendingRef.current = false
    setSending(false)
    setSwitchingProduct(false)
    setHandoffBusy(false)
    setCloseOpen(false)
    setCloseBusy(false)
    setMenuOpen(false)
    setServiceInfoOpen(false)
    setDetailState(null)
    setErrorState(null)
  }, [currentSessionKey, conversationNo])

  const isInitialLoading = Boolean(conversationNo && !detail && !activeError)

  // Notify desktop right rail whenever authoritative detail, loading, or switching state updates (`P2-R3-03`).
  useEffect(() => {
    onSyncSnapshotChange?.({
      detail,
      loading: isInitialLoading,
      switchingProduct,
      fatalError: Boolean(activeError?.fatal),
    })
  }, [detail, isInitialLoading, switchingProduct, activeError?.fatal, onSyncSnapshotChange])

  // Close mobile overflow menu on outside pointerdown or Escape (with focus restore).
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        menuTriggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  // Auto-grow plain-text textarea smoothly within viewport-safe bounds.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const minH = mobileImmersive ? 44 : 68
    const maxH = mobileImmersive ? 110 : 132
    el.style.height = 'auto'
    const nextH = Math.min(maxH, Math.max(minH, el.scrollHeight))
    el.style.height = `${nextH}px`
  }, [draft, mobileImmersive])

  const evictFatal = useCallback((targetNo: string | null, sessionKey: string | null, message: string) => {
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastCommittedFetchSeqRef.current = 0
    inFlightLoadRef.current = null
    pendingBgSyncReasonRef.current = 'none'
    reconcilingRef.current = false
    detailCommitSeqRef.current += 1
    sendIntent.current.reset()
    switchIntent.current.reset()
    pendingUnknownSendRef.current = null
    sendingRef.current = false
    setSending(false)
    setSwitchingProduct(false)
    setHandoffBusy(false)
    setCloseOpen(false)
    setCloseBusy(false)
    setMenuOpen(false)
    setServiceInfoOpen(false)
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

    if (scrollRect.width <= 0 || scrollRect.height <= 0 || typeof window === 'undefined') return false
    if (!hasPositive2DViewportIntersection(el, scrollRect)) return false
    if (sentinel && sentinelRect) {
      // P2-02 + P1-R2-03: require strict positive 2D overlap (both X and Y) with visualViewport
      // and all clipping ancestors so offscreen or horizontally panned-away threads never advance /read.
      return hasPositive2DViewportIntersection(sentinel, sentinelRect)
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
    opts?: { incremental?: boolean; fetchStartSeq?: number },
  ): boolean => {
    // P2-R2-05 + P1-R6-03/04: compute staleness against `detailRef.current` and unified
    // `fetchStartSeq` synchronously OUTSIDE React's functional updater so the updater stays
    // 100% pure while preventing earlier-started responses from overwriting newer headers.
    const fetchStartSeq = opts?.fetchStartSeq
    const headerSupersededByOrder =
      fetchStartSeq !== undefined && fetchStartSeq < lastCommittedFetchSeqRef.current
    if (fetchStartSeq !== undefined && fetchStartSeq > lastCommittedFetchSeqRef.current) {
      lastCommittedFetchSeqRef.current = fetchStartSeq
    }
    const mergeOpts = {
      incremental: opts?.incremental,
      headerSupersededByOrder,
    }
    const refPrev = detailRef.current && detailRef.current.conversationNo === targetNo
      ? detailRef.current
      : null
    const { merged: nextForRef, hadNewerLocalState } = mergePreSalesDetail(refPrev, incoming, mergeOpts)
    detailRef.current = nextForRef
    detailCommitSeqRef.current += 1

    setDetailState((prevState) => {
      const prevDetail =
        prevState && prevState.conversationNo === targetNo && prevState.sessionKey === reqSessionKey
          ? prevState.detail
          : null
      const { merged } = mergePreSalesDetail(prevDetail, incoming, mergeOpts)
      return { conversationNo: targetNo, sessionKey: reqSessionKey, detail: merged }
    })
    return hadNewerLocalState
  }, [])

  const loadDetail = useCallback(async (opts?: {
    background?: boolean
    incremental?: boolean
    source?: 'poll' | 'realtime'
  }) => {
    if (!conversationNo) return
    const targetNo = conversationNo
    const background = opts?.background === true
    const source = opts?.source ?? 'realtime'
    const reqVisitGen = visitGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const currentDetail = detailRef.current
    const hasActiveDetail = Boolean(currentDetail && currentDetail.conversationNo === targetNo)

    const activeLoad = inFlightLoadRef.current
    const hasMatchingLoadInFlight = Boolean(
      activeLoad
      && activeLoad.conversationNo === targetNo
      && activeLoad.sessionKey === reqSessionKey
      && activeLoad.visitGen === reqVisitGen,
    )
    if (background && hasMatchingLoadInFlight) {
      if (source === 'realtime' || pendingBgSyncReasonRef.current === 'none') {
        pendingBgSyncReasonRef.current = source
      }
      return
    }

    const reqId = ++loadReqRef.current
    const fetchStartSeq = ++fetchSeqRef.current
    inFlightLoadRef.current = {
      conversationNo: targetNo,
      sessionKey: reqSessionKey,
      visitGen: reqVisitGen,
      reqId,
    }
    if (!background) {
      pendingBgSyncReasonRef.current = 'none'
    }

    const afterMessageId = opts?.incremental && hasActiveDetail
      ? maxMessageIdOf(currentDetail!.messages)
      : undefined
    const isIncremental = Boolean(afterMessageId && afterMessageId > 0)

    const owns = () =>
      mountedRef.current
      && reqId === loadReqRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    const clearIfOwnedLoad = () => {
      if (inFlightLoadRef.current?.reqId === reqId) {
        inFlightLoadRef.current = null
      }
    }

    if (!background) {
      setErrorState((prev) => (prev?.conversationNo === targetNo && prev.sessionKey === reqSessionKey ? null : prev))
    }

    try {
      const fetched = await getBuyerPreSales(targetNo, isIncremental ? { afterMessageId } : undefined)
      clearIfOwnedLoad()
      if (!owns()) return
      commitDetailSnapshot(targetNo, reqSessionKey, fetched, { incremental: isIncremental, fetchStartSeq })
      setErrorState(null)
      const bufferedReason = pendingBgSyncReasonRef.current
      if (bufferedReason !== 'none') {
        pendingBgSyncReasonRef.current = 'none'
        // P2-R8-02: drop stale pre-queued periodic polls while reconciling so they never bump
        // fetchSeqRef and force a spurious retry; always honor buffered realtime invalidations.
        if (bufferedReason === 'realtime' || !reconcilingRef.current) {
          void loadDetail({ background: true, incremental: true, source: bufferedReason })
        }
      }
    } catch (err) {
      clearIfOwnedLoad()
      if (!owns()) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        pendingBgSyncReasonRef.current = 'none'
        evictFatal(targetNo, reqSessionKey, getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'))
        return
      }
      const stillMissingDetail = !detailRef.current || detailRef.current.conversationNo !== targetNo
      if (!background || stillMissingDetail) {
        pendingBgSyncReasonRef.current = 'none'
        setErrorState((prev) => {
          if (background && prev?.conversationNo === targetNo && prev.sessionKey === reqSessionKey && prev.fatal) {
            return prev
          }
          return {
            conversationNo: targetNo,
            sessionKey: reqSessionKey,
            message: getApiErrorMessage(err, '售前会话加载失败'),
            fatal: false,
          }
        })
      } else {
        const bufferedReason = pendingBgSyncReasonRef.current
        if (bufferedReason !== 'none') {
          pendingBgSyncReasonRef.current = 'none'
          // P1-R6-02 + P2-R8-02: consume buffered realtime invalidations even after a failed
          // background refresh; drop pre-queued periodic polls while reconciling.
          if (bufferedReason === 'realtime' || !reconcilingRef.current) {
            void loadDetail({ background: true, incremental: true, source: bufferedReason })
          }
        }
      }
    }
  }, [conversationNo, commitDetailSnapshot, evictFatal])

  useEffect(() => {
    if (!conversationNo) return
    void loadDetail()
  }, [conversationNo, currentSessionKey, loadDetail])

  const triggerIncrementalSync = useCallback(() => {
    if (!activeConvNoRef.current) return
    void loadDetail({ background: true, incremental: true, source: 'realtime' })
  }, [loadDetail])

  const triggerRealtimeInvalidation = useCallback(() => {
    if (!activeConvNoRef.current) return
    invalidationGenRef.current += 1
    void loadDetail({ background: true, incremental: true, source: 'realtime' })
  }, [loadDetail])

  const triggerDegradedPoll = useCallback(() => {
    if (!activeConvNoRef.current || reconcilingRef.current) return
    void loadDetail({ background: true, incremental: true, source: 'poll' })
  }, [loadDetail])

  useNotificationInvalidation('cs.buyer', triggerRealtimeInvalidation)
  useNotificationInvalidation('all.visible', triggerRealtimeInvalidation)
  useCsDegradedPolling({
    enabled: Boolean(conversationNo && !activeError?.fatal && !sending),
    onPoll: triggerDegradedPoll,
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

  const effectiveMerchantId = detail?.merchantId ?? merchantId
  const effectiveMerchantName = detail?.merchantName ?? merchantName ?? '店铺售前咨询'
  const shopInitial = effectiveMerchantName.trim().charAt(0) || '店'
  const effectiveAiEnabled = detail ? detail.aiEnabled : initialAiEnabled
  const effectiveDisclosureVersion = detail ? (detail.aiDisclosureVersion ?? null) : initialAiDisclosureVersion
  const effectiveServiceHoursText = detail ? detail.serviceHoursText : initialServiceHoursText
  const candidateDisclosureVersion = resolveSubmittedAiDisclosureVersion(
    effectiveAiEnabled,
    effectiveDisclosureVersion,
  )
  candidateDisclosureRef.current = candidateDisclosureVersion

  const disclosureContextMode: AiDisclosureContextMode = !detail
    ? 'new'
    : detail.receptionStatus === 'waiting_human'
      ? 'waiting_human'
      : detail.receptionStatus === 'human_active'
        ? 'human_active'
        : 'default'

  const isClosed = detail?.status === 'closed'
  const isGrace = detail?.status === 'grace'
  // P1-06: unconditionally require explicit same-merchant ownership before showing the switch card.
  const candidateBelongsToShop = Boolean(
    candidateProduct
    && detail
    && candidateProduct.merchantId != null
    && candidateProduct.merchantId === detail.merchantId,
  )
  const showSwitchProductCard = Boolean(
    detail
    && detail.status === 'open'
    && candidateProduct
    && candidateBelongsToShop
    && detail.sourceProduct?.id !== candidateProduct.id,
  )
  const displayProduct = detail ? detail.sourceProduct : candidateProduct
  const canRequestHuman = Boolean(
    detail
    && detail.status === 'open'
    && detail.aiEnabled
    && detail.receptionStatus !== 'waiting_human'
    && detail.receptionStatus !== 'human_active',
  )

  const handleApplyQuickPrompt = useCallback((prompt: string) => {
    if (sending || sendingRef.current) return
    setDraft((prev) => {
      let next: string
      if (!prev.trim() || prev === lastAppliedPromptRef.current) {
        next = prompt
        lastAppliedPromptRef.current = prompt
      } else {
        const appended = `${prev.trimEnd()}\n${prompt}`
        if (appended.length > PRE_SALES_BODY_MAX) {
          showToast(`消息长度已接近 ${PRE_SALES_BODY_MAX} 字上限，请精简后再添加`, 'info')
          return prev
        }
        next = appended
        lastAppliedPromptRef.current = null
      }
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el || sendingRef.current) return
        el.focus({ preventScroll: true })
        const end = next.length
        try {
          el.setSelectionRange(end, end)
        } catch {
          // ignore on unsupported inputs
        }
      })
      return next
    })
  }, [sending, showToast])

  async function handleSend() {
    const body = draft.trim()
    if (!body || sending || sendingRef.current) return
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const targetNo = conversationNo
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    // R3 + P1-R2-02 + P1-R3-01..03 + P2-R3-01: verify AI disclosure banner 2D visibility AND
    // guard unknown-outcome retries against silent Idempotency-Key rotation, false delivery
    // attribution, or AI-disabled deadlocks.
    const currentVisibleDisclosure =
      candidateDisclosureVersion && isDisclosureBannerActuallyVisible(disclosureBannerRef.current)
        ? candidateDisclosureVersion
        : undefined

    const effectiveCreateProductId = targetProductId ?? candidateProduct?.id
    const createSourceType: 'product' | 'shop' = effectiveCreateProductId != null ? 'product' : 'shop'
    const currentProductId = targetNo ? null : (createSourceType === 'product' ? (effectiveCreateProductId ?? null) : null)
    const currentContextProductId = targetNo ? (detailRef.current?.sourceProduct?.id ?? null) : currentProductId

    const pending = pendingUnknownSendRef.current
    const matchingPending =
      pending
      && pending.op === (targetNo ? 'message' : 'create')
      && pending.conversationNo === targetNo
      && pending.body === body
      && (targetNo
        ? true
        : (pending.sourceType === createSourceType
          && pending.productId === currentProductId
          && (createSourceType === 'shop' ? pending.merchantId === merchantId : true)))
        ? pending
        : null

    const reconcilePendingSend = async (
      pendingSend: PendingUnknownSend,
    ): Promise<
      | { outcome: 'committed' }
      | { outcome: 'closed' }
      | { outcome: 'unavailable' }
      | { outcome: 'existing_mismatch' }
      | { outcome: 'stale' }
      | { outcome: 'ai_status'; aiDisclosureActive: boolean; commitSeq: number; invalidationGen: number; fetchSeq: number }
      | { outcome: 'failed' }
    > => {
      try {
        if (pendingSend.op === 'message' && pendingSend.conversationNo) {
          const reconcileFetchSeq = ++fetchSeqRef.current
          const invalidationGenBefore = invalidationGenRef.current
          const latest = await getBuyerPreSales(pendingSend.conversationNo)
          if (!owns()) return { outcome: 'failed' }

          // P1-R5-02 + P1-R6-03/04 + P1-R7-02: ALWAYS monotonically commit messages and terminal `closed`
          // via unified `fetchStartSeq` (preserving newer headers if a later-started sync already
          // committed), then evaluate every gate against the merged authoritative snapshot and
          // realtime invalidation generation.
          const hadNewerLocalState = commitDetailSnapshot(pendingSend.conversationNo, reqSessionKey, latest, {
            fetchStartSeq: reconcileFetchSeq,
          })
          const authoritative = detailRef.current ?? latest
          const commitSeqAfterReconcile = detailCommitSeqRef.current
          const newerFetchOrInvalidation =
            fetchSeqRef.current > reconcileFetchSeq
            || invalidationGenRef.current !== invalidationGenBefore

          if (authoritative.messages.some((m) => matchesPendingBuyerMessage(m, pendingSend))) {
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            lastAppliedPromptRef.current = null
            setDraft('')
            showToast('上一条消息已送达', 'info')
            void refreshSupportUnread()
            return { outcome: 'committed' }
          }
          if (authoritative.status === 'closed') {
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            showToast('该售前会话已关闭，无法继续发送消息', 'error')
            return { outcome: 'closed' }
          }
          const authoritativeDisclosure = resolveSubmittedAiDisclosureVersion(
            authoritative.aiEnabled,
            authoritative.aiDisclosureVersion ?? null,
          )
          if (authoritativeDisclosure) {
            return {
              outcome: 'ai_status',
              aiDisclosureActive: true,
              commitSeq: commitSeqAfterReconcile,
              invalidationGen: invalidationGenBefore,
              fetchSeq: reconcileFetchSeq,
            }
          }
          if (hadNewerLocalState || newerFetchOrInvalidation) {
            return { outcome: 'stale' }
          }
          return {
            outcome: 'ai_status',
            aiDisclosureActive: false,
            commitSeq: commitSeqAfterReconcile,
            invalidationGen: invalidationGenBefore,
            fetchSeq: reconcileFetchSeq,
          }
        }

        const disclosurePropBeforeEntry = candidateDisclosureRef.current
        const entryRes = await getPreSalesEntry({
          ...(pendingSend.productId != null ? { productId: pendingSend.productId } : {}),
          ...(merchantId != null ? { merchantId } : {}),
        })
        if (!owns()) return { outcome: 'failed' }
        if (!entryRes.available) {
          pendingSend.requiresReconcileBeforeReplay = true
          return { outcome: 'unavailable' }
        }
        if (entryRes.existingConversationNo) {
          // P1-R9-02: persist re-verification requirement BEFORE awaiting existing detail fetch
          // so even a 503 on detail fetch cannot be bypassed by scrolling the banner back in.
          pendingSend.requiresReconcileBeforeReplay = true
          const existing = await getBuyerPreSales(entryRes.existingConversationNo)
          if (!owns()) return { outcome: 'failed' }
          if (matchesPendingCreatedConversation(existing, pendingSend)) {
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            lastAppliedPromptRef.current = null
            setDraft('')
            setDetailState({ conversationNo: existing.conversationNo, sessionKey: reqSessionKey, detail: existing })
            onConversationCreated?.(existing)
            showToast('上一条咨询已送达', 'info')
            void refreshSupportUnread()
            return { outcome: 'committed' }
          }
          // P1-R7-03: an open same-shop conversation already exists and does NOT match this
          // pending create intent; keep draft & K1 and never issue another create POST.
          return { outcome: 'existing_mismatch' }
        }
        if (!entryRes.canStart) {
          pendingSend.requiresReconcileBeforeReplay = true
          return { outcome: 'unavailable' }
        }
        const latestDisclosure = resolveSubmittedAiDisclosureVersion(
          entryRes.aiEnabled,
          entryRes.aiDisclosureVersion ?? null,
        )
        // P1-R6-01: only treat props as re-enabling AI if props actually transitioned from
        // disabled -> enabled while awaiting getPreSalesEntry; never let stale initial props
        // veto a freshly fetched `aiEnabled: false` entry qualification.
        const propReEnabledDuringAwait = Boolean(candidateDisclosureRef.current && !disclosurePropBeforeEntry)
        return {
          outcome: 'ai_status',
          aiDisclosureActive: Boolean(latestDisclosure || propReEnabledDuringAwait),
          commitSeq: detailCommitSeqRef.current,
          invalidationGen: invalidationGenRef.current,
          fetchSeq: fetchSeqRef.current,
        }
      } catch {
        // P1-R10-01: any failed reconciliation (e.g. 503 on entry or detail GET) MUST persist
        // `requiresReconcileBeforeReplay` so scrolling the disclosure banner back into view
        // never bypasses re-verification with a direct POST.
        pendingSend.requiresReconcileBeforeReplay = true
        return { outcome: 'failed' }
      }
    }

    let effectiveDisclosureForSend = currentVisibleDisclosure
    let replayIdempotencyKey: string | null = null

    if (matchingPending) {
      if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === currentVisibleDisclosure) {
        effectiveDisclosureForSend = matchingPending.aiDisclosureVersion
        replayIdempotencyKey = matchingPending.idempotencyKey
      } else if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === undefined) {
        // Original unknown-outcome send omitted aiDisclosureVersion (human-only path); replaying
        // the exact same key + omitted version prevents duplicates while keeping R3 intact.
        effectiveDisclosureForSend = undefined
        replayIdempotencyKey = matchingPending.idempotencyKey
      } else {
        // Original unknown-outcome send either had disclosure visibility change / AI disable OR
        // previously observed mismatch/unavailable (`requiresReconcileBeforeReplay`): reconcile first.
        reconcilingRef.current = true
        sendingRef.current = true
        setSending(true)
        let rec: Awaited<ReturnType<typeof reconcilePendingSend>>
        try {
          rec = await reconcilePendingSend(matchingPending)
        } finally {
          if (owns()) reconcilingRef.current = false
        }
        if (!owns()) {
          return
        }
        if (rec.outcome === 'committed' || rec.outcome === 'closed') {
          sendingRef.current = false
          setSending(false)
          return
        }
        if (rec.outcome === 'failed') {
          // P2-R4-01 + P1-R10-01: keep draft, K1, and re-probe gate without POSTing when reconciliation failed.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          showToast('暂无法核对上一条发送结果，请稍后重试', 'error')
          return
        }
        if (rec.outcome === 'unavailable') {
          // P2-R4-01 + P1-R8-01: keep draft & K1 and require re-verification even if banner becomes visible.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          showToast('当前售前咨询资格不可用，请刷新页面重新确认后再试', 'error')
          return
        }
        if (rec.outcome === 'existing_mismatch') {
          // P1-R7-03 + P1-R8-01: keep draft & K1 and require re-verification even if banner becomes visible.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          showToast('当前店铺已有进行中的售前会话，请先处理该会话或刷新页面确认', 'info')
          return
        }
        if (rec.outcome === 'stale') {
          // P1-R5-02 + P1-R6-04 + P1-R7-02: reconciliation snapshot was superseded by a newer
          // realtime invalidation/update; keep draft & K1 intact rather than POSTing on stale data.
          sendingRef.current = false
          setSending(false)
          showToast('会话状态已更新，请再次点击发送以确认', 'info')
          return
        }

        if (rec.aiDisclosureActive) {
          // P1-R8-01: ONLY when the user clicked while the banner was ALREADY visible (we only
          // reconciled because `requiresReconcileBeforeReplay` was set) AND the banner is STILL
          // visible after eligibility re-verified cleanly, clear the gate and replay with K1.
          // If the banner was NOT visible on click (offscreen or AI just re-enabled mid-flight),
          // NEVER auto-submit — prompt the buyer to view the disclosure and retry (`P1-R5-02`).
          const visibleAfterReconcile =
            candidateDisclosureRef.current && isDisclosureBannerActuallyVisible(disclosureBannerRef.current)
              ? candidateDisclosureRef.current
              : undefined
          if (targetNo) {
            const liveDetail = detailRef.current
            if (liveDetail && liveDetail.conversationNo === targetNo && liveDetail.status === 'closed') {
              pendingUnknownSendRef.current = null
              sendIntent.current.reset()
              sendingRef.current = false
              setSending(false)
              showToast('该售前会话已关闭，无法继续发送消息', 'error')
              return
            }
            if (
              detailCommitSeqRef.current !== rec.commitSeq
              || invalidationGenRef.current !== rec.invalidationGen
              || fetchSeqRef.current !== rec.fetchSeq
            ) {
              sendingRef.current = false
              setSending(false)
              showToast('会话状态已更新，请再次点击发送以确认', 'info')
              return
            }
          }
          if (
            matchingPending.requiresReconcileBeforeReplay
            && matchingPending.aiDisclosureVersion !== undefined
            && currentVisibleDisclosure === matchingPending.aiDisclosureVersion
            && visibleAfterReconcile === matchingPending.aiDisclosureVersion
          ) {
            effectiveDisclosureForSend = matchingPending.aiDisclosureVersion
            replayIdempotencyKey = matchingPending.idempotencyKey
          } else if (
            matchingPending.requiresReconcileBeforeReplay
            && matchingPending.aiDisclosureVersion === undefined
          ) {
            effectiveDisclosureForSend = undefined
            replayIdempotencyKey = matchingPending.idempotencyKey
          } else {
            sendingRef.current = false
            setSending(false)
            disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
            showToast('上一条发送结果尚未确认，请先查看顶部 AI 告知后再重试，以避免重复发送', 'info')
            return
          }
        } else {
          // P1-R6-04 + P1-R7-02: synchronously re-verify authoritative snapshot, commit sequence,
          // realtime invalidation generation, and fetch sequence right before issuing the human-only
          // POST so no concurrent invalidation or same-tick sync can slip past reconciliation.
          if (targetNo) {
            const liveDetail = detailRef.current
            if (liveDetail && liveDetail.conversationNo === targetNo) {
              if (liveDetail.status === 'closed') {
                pendingUnknownSendRef.current = null
                sendIntent.current.reset()
                sendingRef.current = false
                setSending(false)
                showToast('该售前会话已关闭，无法继续发送消息', 'error')
                return
              }
              if (resolveSubmittedAiDisclosureVersion(liveDetail.aiEnabled, liveDetail.aiDisclosureVersion ?? null)) {
                sendingRef.current = false
                setSending(false)
                disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
                showToast('上一条发送结果尚未确认，请先查看顶部 AI 告知后再重试，以避免重复发送', 'info')
                return
              }
            }
            if (
              detailCommitSeqRef.current !== rec.commitSeq
              || invalidationGenRef.current !== rec.invalidationGen
              || fetchSeqRef.current !== rec.fetchSeq
            ) {
              sendingRef.current = false
              setSending(false)
              showToast('会话状态已更新，请再次点击发送以确认', 'info')
              return
            }
          }

          // P1-R3-03 + P2-R4-01: ONLY after reconciliation affirmatively succeeded and confirmed
          // the conversation/entry is open & AI is disabled/in grace (no disclosure banner exists),
          // retry human-only reusing the EXACT SAME Idempotency-Key (`K1`).
          effectiveDisclosureForSend = undefined
          replayIdempotencyKey = matchingPending.idempotencyKey
        }
      }
    } else if (pending) {
      pendingUnknownSendRef.current = null
    }

    const priorMaxMessageId = matchingPending
      ? matchingPending.priorMaxMessageId
      : (detailRef.current ? maxMessageIdOf(detailRef.current.messages) : 0)
    let activeKey = replayIdempotencyKey ?? ''

    sendingRef.current = true
    setSending(true)
    try {
      if (!targetNo) {
        if (!merchantId && !effectiveCreateProductId) {
          showToast('缺少店铺或商品信息，无法发起咨询', 'error')
          return
        }
        const key = replayIdempotencyKey ?? sendIntent.current.for({
          visitGen: reqVisitGen,
          op: 'create',
          sourceType: createSourceType,
          merchantId: createSourceType === 'shop' ? merchantId : undefined,
          productId: createSourceType === 'product' ? effectiveCreateProductId : undefined,
          body,
          aiDisclosureVersion: effectiveDisclosureForSend,
        })
        activeKey = key
        const created = await createPreSalesConversation(
          {
            sourceType: createSourceType,
            ...(createSourceType === 'shop' ? { merchantId } : { productId: effectiveCreateProductId }),
            body,
            ...(effectiveDisclosureForSend !== undefined ? { aiDisclosureVersion: effectiveDisclosureForSend } : {}),
          },
          key,
        )
        if (!owns()) return
        pendingUnknownSendRef.current = null
        sendIntent.current.reset()
        lastAppliedPromptRef.current = null
        setDraft('')
        setDetailState({ conversationNo: created.conversationNo, sessionKey: reqSessionKey, detail: created })
        onConversationCreated?.(created)
        void refreshSupportUnread()
      } else {
        const key = replayIdempotencyKey ?? sendIntent.current.for({
          visitGen: reqVisitGen,
          op: 'message',
          conversationNo: targetNo,
          body,
          aiDisclosureVersion: effectiveDisclosureForSend,
        })
        activeKey = key
        const sendFetchSeq = ++fetchSeqRef.current
        const updated = await sendBuyerPreSalesMessage(
          targetNo,
          {
            body,
            ...(effectiveDisclosureForSend !== undefined ? { aiDisclosureVersion: effectiveDisclosureForSend } : {}),
          },
          key,
        )
        if (!owns()) return
        pendingUnknownSendRef.current = null
        sendIntent.current.reset()
        lastAppliedPromptRef.current = null
        setDraft('')
        const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, { fetchStartSeq: sendFetchSeq })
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

      const isUnknownOutcome = status === undefined || status >= 500
      // P1-R4-01: keep K1 and matchingPending across non-fatal retries, but ONLY add
      // `effectiveDisclosureForSend` to `attemptedDisclosureVersions` when THIS attempt's
      // outcome is itself unknown (network/timeout/5xx). Definitive 4xx rejections (429/409)
      // never wrote a record with that disclosure version and MUST NOT pollute reconciliation.
      const nextPending: PendingUnknownSend | null = matchingPending
        ? {
            ...matchingPending,
            attemptedDisclosureVersions: isUnknownOutcome
              ? addAttemptedDisclosure(
                  matchingPending.attemptedDisclosureVersions,
                  effectiveDisclosureForSend,
                )
              : matchingPending.attemptedDisclosureVersions,
          }
        : isUnknownOutcome && activeKey
          ? {
              op: targetNo ? 'message' : 'create',
              conversationNo: targetNo,
              body,
              sourceType: targetNo ? null : createSourceType,
              merchantId: targetNo ? undefined : (createSourceType === 'shop' ? merchantId : undefined),
              productId: currentProductId,
              contextProductIdSnapshot: currentContextProductId,
              aiDisclosureVersion: effectiveDisclosureForSend,
              attemptedDisclosureVersions: [effectiveDisclosureForSend],
              idempotencyKey: activeKey,
              priorMaxMessageId,
            }
          : null

      if (code === 'IDEMPOTENCY_KEY_REUSED' && nextPending) {
        // P1-R9-01: persist re-verification gate across 409 conflict reconciliation so any
        // unavailable / existing_mismatch / failed outcome cannot be bypassed by scrolling the
        // disclosure banner back into view.
        nextPending.requiresReconcileBeforeReplay = true
        pendingUnknownSendRef.current = nextPending
        reconcilingRef.current = true
        let rec: Awaited<ReturnType<typeof reconcilePendingSend>>
        try {
          rec = await reconcilePendingSend(nextPending)
        } finally {
          if (owns()) reconcilingRef.current = false
        }
        if (!owns()) return
        if (rec.outcome === 'committed' || rec.outcome === 'closed') return
        if (rec.outcome === 'unavailable') {
          showToast('当前售前咨询资格不可用，请刷新页面重新确认后再试', 'error')
          return
        }
        if (rec.outcome === 'existing_mismatch') {
          showToast('当前店铺已有进行中的售前会话，请先处理该会话或刷新页面确认', 'info')
          return
        }
        showToast('上一条发送结果存在冲突（可能已送达），请核对上方消息记录后再操作', 'info')
        return
      }

      if (nextPending) {
        // P1-R3-01 + P2-R3-01: keep original pending intent (key & priorMaxMessageId) across
        // 429 / 408 / 5xx / network retries so no subsequent retry can silently rotate the key.
        pendingUnknownSendRef.current = nextPending
      } else if (status !== undefined && status >= 400 && status < 500) {
        pendingUnknownSendRef.current = null
      }
      showToast(getApiErrorMessage(err, '发送失败，请稍后重试'), 'error')
    } finally {
      if (owns()) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }

  const handleSwitchProduct = useCallback(async () => {
    const current = detailRef.current
    if (!current || !candidateProduct || switchingProduct) return
    const targetNo = current.conversationNo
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
      const switchFetchSeq = ++fetchSeqRef.current
      const updated = await switchPreSalesContextProduct(targetNo, targetProductId, key)
      if (!owns()) return
      switchIntent.current.reset()
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, { fetchStartSeq: switchFetchSeq })
      if (hadNewer) triggerIncrementalSync()
      showToast('已切换当前咨询商品', 'success')
    } catch (err) {
      if (!owns()) return
      showToast(getApiErrorMessage(err, '切换商品失败，请稍后重试'), 'error')
    } finally {
      if (owns()) setSwitchingProduct(false)
    }
  }, [candidateProduct, switchingProduct, commitDetailSnapshot, triggerIncrementalSync, showToast])

  useEffect(() => {
    if (!switchProductActionRef) return
    switchProductActionRef.current = () => {
      void handleSwitchProduct()
    }
    return () => {
      switchProductActionRef.current = null
    }
  }, [switchProductActionRef, handleSwitchProduct])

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
      const handoffFetchSeq = ++fetchSeqRef.current
      const updated = await handoffBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, { fetchStartSeq: handoffFetchSeq })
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
      const closeFetchSeq = ++fetchSeqRef.current
      const updated = await closeBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, { fetchStartSeq: closeFetchSeq })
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
      <div className="flex flex-col flex-1 h-full min-h-min bg-[var(--color-surface)]" data-testid="presales-chat-error">
        {mobileImmersive && (
          <header
            className="shrink-0 flex items-center gap-2 px-2.5 py-2.5 min-h-[56px] border-b border-[var(--color-border)] bg-[var(--color-surface)]"
            style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
          >
            <Link
              to={returnTo}
              aria-label={returnLabel}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2 rounded-lg text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{returnLabel}</span>
            </Link>
          </header>
        )}
        <div className="p-5 flex-1 flex flex-col items-center justify-center gap-3">
          <ErrorState
            title="无法打开售前咨询"
            description={activeError.message}
            onRetry={activeError.fatal ? undefined : () => void loadDetail()}
          />
          {activeError.fatal && mobileImmersive && (
            <Link to="/support?tab=pre-sales" className="btn-secondary btn-sm">
              返回客服消息
            </Link>
          )}
        </div>
      </div>
    )
  }

  if (conversationNo && !detail) {
    return (
      <div className="flex flex-col flex-1 h-full min-h-min bg-[var(--color-surface)]" role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
        {mobileImmersive && (
          <header
            className="shrink-0 flex items-center gap-2 px-2.5 py-2.5 min-h-[56px] border-b border-[var(--color-border)] bg-[var(--color-surface)]"
            style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
          >
            <Link
              to={returnTo}
              aria-label={returnLabel}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2 rounded-lg text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{returnLabel}</span>
            </Link>
          </header>
        )}
        <div className="space-y-3 p-5 flex-1">
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-20 w-4/5 rounded-xl" />
          <Skeleton className="h-16 w-3/5 rounded-xl ml-auto" />
        </div>
      </div>
    )
  }

  const showQuickPrompts = !detail && canStart && !requiresEmailVerification
  const serviceHoursDisplay = effectiveServiceHoursText || '店铺暂未填写营业时间'

  return (
    <div
      className="flex flex-col flex-1 h-full min-h-min bg-[var(--color-surface)]"
      data-testid="presales-chat-panel"
    >
      {/* Header: Mobile immersive AppBar (<768px) vs Desktop/Tablet card header */}
      {mobileImmersive ? (
        <header
          className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-2.5 min-h-[72px] bg-[var(--color-surface)]"
          style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
          data-testid="presales-mobile-appbar"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Link
              to={returnTo}
              aria-label={returnLabel}
              className="w-10 h-10 shrink-0 rounded-lg inline-flex items-center justify-center text-[var(--color-text)] hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </Link>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h1 className="text-base font-bold leading-snug text-[var(--color-text)] truncate">
                  {effectiveMerchantName}
                </h1>
                {detail && detail.status === 'open' && (
                  <>
                    <span className="sr-only" data-testid="presales-status-badge">
                      {PRE_SALES_STATUS_LABELS[detail.status]}
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-tight ${RECEPTION_STATUS_TONE[detail.receptionStatus]}`}
                      data-testid="presales-reception-badge"
                    >
                      {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                    </span>
                  </>
                )}
                {detail && detail.status !== 'open' && (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-tight ${PRE_SALES_STATUS_TONE[detail.status]}`}
                    data-testid="presales-status-badge"
                  >
                    {PRE_SALES_STATUS_LABELS[detail.status]}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setServiceInfoOpen(true)}
                className="mt-0.5 max-w-full inline-flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] truncate cursor-pointer text-left"
                data-testid="cs-service-hours"
                title={serviceHoursDisplay}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{serviceHoursDisplay}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canRequestHuman && (
              <button
                type="button"
                className="btn-tonal min-h-[40px] !px-2.5 !py-2 text-xs shrink-0"
                disabled={handoffBusy}
                onClick={() => void handleHandoff()}
                data-testid="presales-handoff-button"
              >
                {handoffBusy ? '转接中…' : '转人工客服'}
              </button>
            )}
            <div className="relative" ref={menuWrapRef}>
              <button
                ref={menuTriggerRef}
                type="button"
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((prev) => !prev)}
                className="w-10 h-10 rounded-lg inline-flex items-center justify-center text-[var(--color-text)] hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
                data-testid="presales-more-menu-trigger"
              >
                <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  aria-label="售前咨询更多操作"
                  className="absolute right-0 top-11 z-40 w-44 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 shadow-lg"
                  data-testid="presales-more-menu"
                >
                  <Link
                    role="menuitem"
                    to="/support?tab=pre-sales"
                    onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
                  >
                    <MessageSquare className="w-4 h-4 text-[var(--color-text-muted)]" aria-hidden="true" />
                    全部客服消息
                  </Link>
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      setServiceInfoOpen(true)
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-background)] cursor-pointer text-left"
                  >
                    <Store className="w-4 h-4 text-[var(--color-text-muted)]" aria-hidden="true" />
                    店铺服务说明
                  </button>
                  {detail && !isClosed && (
                    <button
                      role="menuitem"
                      type="button"
                      disabled={closeBusy}
                      onClick={() => {
                        setMenuOpen(false)
                        setCloseOpen(true)
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] cursor-pointer text-left disabled:opacity-50"
                      data-testid="presales-close-button"
                    >
                      <XCircle className="w-4 h-4" aria-hidden="true" />
                      结束咨询
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>
      ) : (
        <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 py-[18px] min-h-[78px] lg:min-h-[82px]">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div
              className="w-11 h-11 rounded-lg bg-[var(--color-primary-tint)] border border-[var(--color-primary-border-subtle)] text-[var(--color-primary)] font-bold text-base flex items-center justify-center shrink-0 select-none"
              aria-hidden="true"
            >
              {shopInitial}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h1 className="font-bold text-[17px] leading-6 text-[var(--color-text)] truncate">
                  {effectiveMerchantName}
                </h1>
                {detail && (
                  <>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold leading-[18px] ${PRE_SALES_STATUS_TONE[detail.status]}`}
                      data-testid="presales-status-badge"
                    >
                      {PRE_SALES_STATUS_LABELS[detail.status]}
                    </span>
                    {detail.status === 'open' && (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold leading-[18px] ${RECEPTION_STATUS_TONE[detail.receptionStatus]}`}
                        data-testid="presales-reception-badge"
                      >
                        {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                      </span>
                    )}
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setServiceInfoOpen(true)}
                className="mt-1 max-w-full inline-flex items-center gap-1 text-xs leading-[18px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer text-left"
                data-testid="cs-service-hours"
                title={serviceHoursDisplay}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {effectiveServiceHoursText ? `营业时间：${effectiveServiceHoursText}` : serviceHoursDisplay}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {canRequestHuman && (
              <button
                type="button"
                className="btn-tonal h-8 lg:h-8 max-lg:min-h-[40px] !px-3 text-xs inline-flex items-center gap-1.5"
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
                className="text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-danger)] inline-flex items-center gap-1 cursor-pointer max-lg:min-h-[40px] px-1"
                disabled={closeBusy}
                onClick={() => setCloseOpen(true)}
                data-testid="presales-close-button"
              >
                <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                结束咨询
              </button>
            )}
          </div>
        </header>
      )}

      {/* Always-visible AI Disclosure Banner (main column, non-collapsible) OR Grace Notice */}
      {candidateDisclosureVersion ? (
        <div className={`shrink-0 ${mobileImmersive ? 'px-3 pb-2.5' : 'px-5 pb-4'}`}>
          <AiDisclosureBanner
            aiEnabled={effectiveAiEnabled}
            aiDisclosureVersion={effectiveDisclosureVersion}
            serviceHoursText={effectiveServiceHoursText}
            hideServiceHours
            compact={mobileImmersive}
            contextMode={disclosureContextMode}
            bannerRef={disclosureBannerRef}
          />
        </div>
      ) : isGrace ? (
        <div className={`shrink-0 ${mobileImmersive ? 'px-3 pb-2.5' : 'px-5 pb-4'}`}>
          <div
            role="note"
            className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--color-warning-text)] flex items-start gap-2 leading-relaxed"
            data-testid="presales-grace-notice"
          >
            <Clock className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-warning-accent)]" aria-hidden="true" />
            <span>
              服务已进入收尾期，仅支持人工继续沟通。
              {detail?.graceCloseAt ? `预计于 ${formatTime(detail.graceCloseAt)} 自动关闭。` : '即将自动关闭。'}
            </span>
          </div>
        </div>
      ) : null}

      {/* Inline single-row Product Context / Switch Card (Mobile, Tablet, or standalone panel without desktop rail) */}
      {!hideInlineProductContext && (showSwitchProductCard && candidateProduct ? (
        <div
          className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 sm:px-5 py-2.5 min-h-[64px] flex items-center justify-between gap-2.5"
          data-testid="presales-switch-product-card"
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="max-[339px]:hidden shrink-0">
              {candidateProduct.imageUrl ? (
                <img
                  src={candidateProduct.imageUrl}
                  alt={candidateProduct.name}
                  className="w-[42px] h-[42px] rounded-lg object-cover border border-[var(--color-border)] bg-[var(--color-image-placeholder)]"
                />
              ) : (
                <div className="w-[42px] h-[42px] rounded-lg border border-[var(--color-border)] bg-[var(--color-image-placeholder)] flex items-center justify-center text-[var(--color-primary)]">
                  <Package className="w-4 h-4" aria-hidden="true" />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] leading-tight">
                <span className="text-[var(--color-text-muted)] truncate">正在浏览同店另一款商品</span>
                <span className="text-[var(--color-points)] font-bold tabular-nums shrink-0">
                  {candidateProduct.price.toLocaleString('zh-CN')} 积分
                </span>
              </div>
              <div className="text-[13px] font-semibold text-[var(--color-text)] truncate mt-0.5" title={candidateProduct.name}>
                {candidateProduct.name}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-primary !py-2 !px-3 text-xs min-h-[40px] shrink-0"
            disabled={switchingProduct}
            onClick={() => void handleSwitchProduct()}
            data-testid="presales-switch-product-confirm"
          >
            {switchingProduct ? '发送中…' : '发送此商品'}
          </button>
        </div>
      ) : displayProduct ? (
        <div
          className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 sm:px-5 py-2 min-h-[60px] flex items-center justify-between gap-2.5"
          data-testid="presales-inline-product-bar"
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="max-[339px]:hidden shrink-0">
              {displayProduct.imageUrl ? (
                <img
                  src={displayProduct.imageUrl}
                  alt={displayProduct.name}
                  className="w-[42px] h-[42px] rounded-lg object-cover border border-[var(--color-border)] bg-[var(--color-image-placeholder)]"
                />
              ) : (
                <div className="w-[42px] h-[42px] rounded-lg border border-[var(--color-border)] bg-[var(--color-image-placeholder)] flex items-center justify-center text-[var(--color-text-muted)]">
                  <Package className="w-4 h-4" aria-hidden="true" />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] leading-tight">
                <span className="text-[var(--color-text-muted)] shrink-0">
                  {detail ? '当前咨询商品' : '拟咨询商品'}
                </span>
                <span className="text-[var(--color-points)] font-bold tabular-nums shrink-0">
                  {displayProduct.price.toLocaleString('zh-CN')} 积分
                </span>
              </div>
              <div className="text-[13px] font-semibold text-[var(--color-text)] truncate mt-0.5" title={displayProduct.name}>
                {displayProduct.name}
              </div>
            </div>
          </div>
          <Link
            to={`/product/${displayProduct.id}`}
            className="inline-flex items-center gap-0.5 text-xs font-semibold text-[var(--color-primary)] hover:underline min-h-[40px] px-1.5 shrink-0"
          >
            <span>查看商品</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : null)}

      {/* Message Stream (sole vertical scroll region on normal viewports) */}
      <div
        ref={scrollRef}
        className={`flex-1 basis-0 min-h-[225px] overflow-y-auto border-t border-[var(--color-border)] bg-[var(--color-background)] ${
          mobileImmersive ? 'px-3.5 py-4' : 'px-5 py-5'
        }`}
        onScroll={() => {
          checkReadVisibilityRef.current()
        }}
        data-testid="presales-message-list"
      >
        {!detail || detail.messages.length === 0 ? (
          <div className="h-full min-h-[190px] flex flex-col items-center justify-center text-center px-3 py-4">
            {!detail && requiresEmailVerification ? (
              <div className="max-w-xs space-y-1.5" data-testid="presales-email-gate-empty">
                <p className="text-base font-bold text-[var(--color-text)]">验证邮箱后即可咨询</p>
                <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                  完成邮箱验证后，即可向 {effectiveMerchantName} 发送售前咨询。
                </p>
              </div>
            ) : !detail && !canStart ? (
              <div className="max-w-xs space-y-1.5" data-testid="presales-ineligible-empty">
                <p className="text-base font-bold text-[var(--color-text)]">暂不可发起买家售前咨询</p>
                <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
                  当前账号身份不可作为买家向该店铺发起售前咨询。
                </p>
              </div>
            ) : (
              <div className="max-w-md w-full flex flex-col items-center">
                <div
                  className={`${
                    mobileImmersive ? 'w-14 h-14' : 'w-16 h-16'
                  } rounded-[20px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center text-[var(--color-primary)] shadow-sm mb-3.5`}
                  aria-hidden="true"
                >
                  <MessageSquareMore className="w-7 h-7" />
                </div>
                <h2 className={`${mobileImmersive ? 'text-lg' : 'text-xl'} font-bold text-[var(--color-text)]`}>
                  你好，想了解什么？
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-[var(--color-text-muted)] leading-relaxed">
                  向 {effectiveMerchantName} 发送第一条消息后，咨询才会开始。
                </p>
                {showQuickPrompts && (
                  <div className="mt-5 w-full max-w-[380px] space-y-2.5" data-testid="presales-quick-prompts">
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      试试这样问 · 点击填入，可编辑后发送
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
                      {PRE_SALES_QUICK_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={sending}
                          onClick={() => handleApplyQuickPrompt(prompt)}
                          className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 min-h-[38px] text-xs font-medium text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] hover:bg-[var(--color-primary-tint)] hover:text-[var(--color-primary)] transition-colors cursor-pointer truncate disabled:opacity-50 disabled:cursor-not-allowed"
                          title={prompt}
                          data-testid="presales-quick-prompt-chip"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <ol className="flex flex-col gap-4" aria-label="售前对话记录">
            {detail.messages.map((m) => {
              if (m.kind === 'event') {
                return (
                  <li
                    key={m.id}
                    className="self-center text-xs text-[var(--color-text-muted)] text-center px-3 py-0.5"
                    data-testid="presales-event"
                  >
                    {m.body} · {formatTime(m.createdAt)}
                  </li>
                )
              }
              if (m.kind === 'product_card') {
                return (
                  <li
                    key={m.id}
                    className="self-center w-full max-w-sm rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs shadow-sm"
                    data-testid="presales-product-card-message"
                  >
                    <div className="text-[11px] text-[var(--color-text-muted)] mb-2">
                      切换咨询商品 · {formatTime(m.createdAt)}
                    </div>
                    <div className="flex items-center gap-2.5 min-w-0">
                      {m.contextProduct?.imageUrl ? (
                        <img
                          src={m.contextProduct.imageUrl}
                          alt={m.contextProduct.name}
                          className="w-11 h-11 rounded-lg object-cover border border-[var(--color-border)] bg-[var(--color-image-placeholder)] shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-lg border border-[var(--color-border)] bg-[var(--color-image-placeholder)] flex items-center justify-center text-[var(--color-text-muted)] shrink-0">
                          <Package className="w-4 h-4" aria-hidden="true" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-[var(--color-text)] truncate">
                          {m.contextProduct?.name ?? m.body}
                        </div>
                        {m.contextProduct && (
                          <div className="mt-1 flex items-center justify-between gap-2">
                            <span className="text-[var(--color-points)] font-bold tabular-nums">
                              {m.contextProduct.price.toLocaleString('zh-CN')} 积分
                            </span>
                            <Link
                              to={`/product/${m.contextProduct.id}`}
                              className="inline-flex items-center gap-0.5 text-[var(--color-primary)] font-semibold hover:underline shrink-0"
                            >
                              查看商品
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </Link>
                          </div>
                        )}
                      </div>
                    </div>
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
                  className={`flex flex-col gap-1.5 ${
                    mobileImmersive ? 'max-w-[88%]' : 'max-w-[82%]'
                  } ${mine ? 'self-end items-end' : 'self-start items-start'}`}
                  data-testid="presales-message"
                >
                  <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
                    {isAi && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-full bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]"
                        data-testid="ai-sender-badge"
                      >
                        <Bot className="w-3 h-3" aria-hidden="true" />AI
                      </span>
                    )}
                    <span>{label} · {formatTime(m.createdAt)}</span>
                  </span>
                  <div
                    className={`rounded-2xl border px-3.5 py-2.5 ${
                      mobileImmersive ? 'text-[15px] leading-[22px]' : 'text-sm leading-relaxed'
                    } text-[var(--color-text)] whitespace-pre-wrap break-words ${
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
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer disabled:opacity-50 max-md:min-h-[40px]"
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

      {/* Bottom Zone: Closed / Email Verification Gate / Ineligible Gate / Plain-text Composer (normal flex flow) */}
      {isClosed ? (
        <div
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5 flex items-center justify-center gap-1.5 text-xs text-[var(--color-text-muted)] ${
            mobileImmersive ? 'pb-[calc(0.875rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-closed-footer"
        >
          <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{closeReasonCopy(detail?.closeReason)}</span>
        </div>
      ) : !detail && requiresEmailVerification ? (
        <div
          className={`shrink-0 border-t border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-xs text-[var(--color-warning-text)] flex items-center justify-center gap-2 ${
            mobileImmersive ? 'pb-[calc(0.75rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-email-gate"
        >
          <MailWarning className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>发起售前咨询前请先验证邮箱。</span>
          <Link to="/profile" className="font-bold text-[var(--color-primary)] underline underline-offset-2 shrink-0">
            前往验证
          </Link>
        </div>
      ) : !detail && !canStart ? (
        <div
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5 text-xs text-center text-[var(--color-text-muted)] flex items-center justify-center gap-1.5 ${
            mobileImmersive ? 'pb-[calc(0.875rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-ineligible-footer"
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>当前账号身份不可向该店铺发起买家售前咨询。</span>
        </div>
      ) : (
        <div
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col gap-1.5 ${
            mobileImmersive ? 'px-3 pt-3 pb-[calc(0.625rem+var(--safe-bottom))]' : 'px-5 pt-4 pb-3.5'
          }`}
        >
          <div className="flex items-end gap-2 sm:gap-3">
            <textarea
              ref={textareaRef}
              rows={mobileImmersive ? 1 : 2}
              className={`input flex-1 resize-none ${
                mobileImmersive ? 'min-h-[44px] max-h-[110px] py-2.5 text-base leading-[22px]' : 'min-h-[68px] max-h-[132px] text-sm'
              }`}
              value={draft}
              maxLength={PRE_SALES_BODY_MAX}
              placeholder="输入你想咨询的问题…"
              aria-label="售前咨询消息"
              disabled={sending}
              onChange={(e) => {
                if (e.target.value !== lastAppliedPromptRef.current) {
                  lastAppliedPromptRef.current = null
                }
                setDraft(e.target.value)
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleSend()
                }
              }}
              data-testid="presales-composer-input"
            />
            <button
              type="button"
              className={`btn-primary min-h-[44px] !py-2.5 text-sm inline-flex items-center gap-1.5 shrink-0 ${
                mobileImmersive ? '!px-3.5 min-w-[76px]' : '!px-4 min-w-[88px]'
              }`}
              disabled={!draft.trim() || sending}
              onClick={() => void handleSend()}
              data-testid="presales-composer-send"
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
              发送
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs text-[var(--color-text-muted)]">
            <span className="truncate">仅支持纯文本，请勿发送密码或卡密</span>
            <span
              className={`tabular-nums shrink-0 ${
                draft.length >= PRE_SALES_BODY_MAX - 200 ? 'text-[var(--color-warning-text)] font-semibold' : ''
              }`}
            >
              {draft.length} / {PRE_SALES_BODY_MAX}
            </span>
          </div>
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

      <PreSalesServiceInfoDialog
        open={serviceInfoOpen}
        onOpenChange={setServiceInfoOpen}
        merchantId={effectiveMerchantId}
        merchantName={effectiveMerchantName}
        serviceHoursText={effectiveServiceHoursText}
        aiEnabled={effectiveAiEnabled}
        status={detail?.status ?? null}
        receptionStatus={detail?.receptionStatus ?? null}
        currentProduct={displayProduct}
        isNewConversation={!detail}
      />
    </div>
  )
}
