import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  ChevronDown,
  Clock,
  Loader2,
  Lock,
  MailWarning,
  MessageSquare,
  MessageSquareMore,
  MoreHorizontal,
  Package,
  RotateCcw,
  Send,
  Settings2,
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
  alignOuterViewportToLatest,
  AUTO_FOLLOW_BOTTOM_TOLERANCE_PX,
  EMPTY_SCROLL_METRICS,
  findScrollableOuterAncestor,
  getExpectedMinScrollTop,
  isDocumentScrollElement,
  measureObservedBox,
  readOuterScrollMetrics,
  reconcileOuterScrollIntent,
  type ScrollMetrics,
} from '../../hooks/useChatBottomAnchor'
import {
  maxMessageIdOf,
  mergeMessagesById,
  resolveSubmittedAiDisclosureVersion,
  useCsDegradedPolling,
} from '../../hooks/useCsConversationSync'
import { useMobileVisualViewportRaw } from '../../hooks/useMobileVisualViewport'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { IntentKey } from '../../utils/governance'
import { hasPositive2DViewportIntersection, isElementCssVisible } from '../../utils/viewportVisibility'
import AiDisclosureBanner, { type AiDisclosureContextMode } from '../support/AiDisclosureBanner'
import ConversationAvatar from '../support/ConversationAvatar'
import ProductContextCard, { ProductSwitchTimelineEvent } from '../support/ProductContextCard'
import QuickPromptChipsBar from '../support/QuickPromptChipsBar'
import ShopCsPresenceBadge from '../support/ShopCsPresenceBadge'
import SupportBackLink from '../support/SupportBackLink'
import { matchesWorkspaceRoutePath, useSupportWorkspace } from '../support/SupportWorkspaceContext'
import { formatOptimisticPreviewText } from '../support/optimisticOutgoing'
import type { SupportReturnTarget } from '../../utils/supportReturnNavigation'
import {
  CHAT_ACTION_LINK_CLASS,
  CHAT_BUBBLE_BASE_CLASS,
  CHAT_BUBBLE_MINE_CLASS,
  CHAT_BUBBLE_THEIRS_AI_CLASS,
  CHAT_BUBBLE_THEIRS_CLASS,
  CHAT_EVENT_ROW_CLASS,
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
  CHAT_TIME_DIVIDER_CLASS,
  CHAT_TONAL_ACTION_BUTTON_CLASS,
} from '../support/chatStyles'
import {
  computeChatTimeDividers,
  formatChatDividerTime,
  shouldShowChatTimeDivider,
} from '../support/chatTimeline'
import { findLatestReadWatermarkMessageId } from '../support/readReceipt'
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
import type { WorkspaceAccessRevocation } from '../support/SupportWorkspaceContext'
import type { BuyerShopCsStatus, PreSalesBuyerDetail, PreSalesBuyerMessage } from '../../types/support'

const PRE_SALES_BODY_MAX = 2000
const PRE_SALES_MOBILE_COUNTER_THRESHOLD = 1500

type LocalSendStatus = 'sending' | 'uncertain' | 'failed'

interface LocalOutgoingMessage {
  clientId: string
  body: string
  createdAt: string
  status: LocalSendStatus
  errorMessage?: string
  priorMaxMessageId: number
  contextProductIdSnapshot: number | null
  attemptedDisclosureVersions: Array<string | undefined>
}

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
 * Verify that the rendered AI disclosure banner DOM node is genuinely mounted,
 * not CSS-hidden, and visibly intersects `visualViewport` as well as every
 * clipping/scrollable ancestor in 2D before submitting `aiDisclosureVersion` (`R3` / P1-01).
 */
function isDisclosureBannerActuallyVisible(el: HTMLDivElement | null): boolean {
  if (!isElementCssVisible(el)) return false
  if (typeof window === 'undefined' || !el) return true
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
    const nextReceipt =
      prev.peerReadReceipt === null
        ? null
        : incoming.peerReadReceipt && prev.peerReadReceipt
          ? {
              lastReadMessageId: Math.max(
                prev.peerReadReceipt.lastReadMessageId,
                incoming.peerReadReceipt.lastReadMessageId,
              ),
            }
          : prev.peerReadReceipt !== undefined
            ? prev.peerReadReceipt
            : incoming.peerReadReceipt
    return {
      merged: {
        ...prev,
        peerReadReceipt: nextReceipt,
        shopCsStatus: prev.shopCsStatus !== undefined ? prev.shopCsStatus : incoming.shopCsStatus,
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
  const peerReadReceipt =
    incoming.peerReadReceipt === undefined
      ? prev.peerReadReceipt
      : incoming.peerReadReceipt === null
        ? null
        : prev.peerReadReceipt && prev.peerReadReceipt.lastReadMessageId > incoming.peerReadReceipt.lastReadMessageId
          ? prev.peerReadReceipt
          : incoming.peerReadReceipt
  return {
    merged: {
      ...incoming,
      peerReadReceipt,
      shopCsStatus: incoming.shopCsStatus !== undefined ? incoming.shopCsStatus : prev.shopCsStatus,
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

function matchesLocalOutgoingMessage(
  m: PreSalesBuyerMessage,
  local: LocalOutgoingMessage,
): boolean {
  if (m.id <= local.priorMaxMessageId) return false
  if (m.kind !== 'message' || m.author !== 'buyer') return false
  if (m.body !== local.body) return false
  if ((m.contextProductIdSnapshot ?? null) !== local.contextProductIdSnapshot) return false
  const msgDisclosure = m.aiDisclosureVersion ?? undefined
  return local.attemptedDisclosureVersions.includes(msgDisclosure)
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
  initialShopCsStatus?: BuyerShopCsStatus | null
  requiresEmailVerification?: boolean
  canStart?: boolean
  /** Mobile `<768px` full-screen immersive presentation (AppBar absorbs back + overflow menu). */
  mobileImmersive?: boolean
  /** Safe internal return path used by mobile immersive AppBar back button. */
  returnTo?: string
  returnLabel?: string
  /** Structured return navigation target resolved by PreSalesPage (pop vs replace). */
  backTarget?: SupportReturnTarget
  /** Optional same-session draft carried across `/pre-sales/new -> /pre-sales/:convNo` creation (R2-01). */
  initialDraft?: string
  /** Hide inline product/switch bar on desktop `≥1024px` where `PreSalesRightRail` hosts the sole product cards. */
  hideInlineProductContext?: boolean
  onConversationCreated?: (detail: PreSalesBuyerDetail, preservedDraft?: string) => void
  onSyncSnapshotChange?: (snapshot: PreSalesPanelSyncSnapshot) => void
  /** Exposes the panel's single idempotent switch handler to the desktop right rail. */
  switchProductActionRef?: React.MutableRefObject<(() => void) | null>
  /** Lock panel and message list to flex parent height inside desktop multi-column workspace. */
  fillWorkspaceHeight?: boolean
  /** Notifies mounted desktop workspace rail after read/send/status/switch mutations. */
  onThreadActivity?: () => void
  /** Notifies desktop workspace layout when this thread encounters 401/403/404 access revocation (P1-02). */
  onThreadAccessRevoked?: (opts: { sessionKey: string | null; status?: number; message: string }) => void
  /** Notifies workspace layout when detail load succeeds so any prior path-level revocation can clear. */
  onThreadAuthorized?: (sessionKey: string | null) => void
  /** Workspace-level access revocation (e.g. inbox 401/403/404) forcing synchronous cache eviction (P1-02). */
  externalAccessRevocation?: WorkspaceAccessRevocation | null
  /** Synchronous check for active workspace-level revocation (P1-R2-01). */
  isExternalWorkspaceRevoked?: (sessionKey: string | null) => boolean
  /** Monotonic counter incremented when a previously active workspace revocation explicitly recovers. */
  externalRecoverySeq?: number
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
  initialShopCsStatus = null,
  requiresEmailVerification = false,
  canStart = true,
  mobileImmersive = false,
  returnTo = '/support?tab=pre-sales',
  returnLabel = '返回我的咨询',
  backTarget,
  initialDraft = '',
  hideInlineProductContext = false,
  onConversationCreated,
  onSyncSnapshotChange,
  switchProductActionRef,
  fillWorkspaceHeight = false,
  onThreadActivity,
  onThreadAccessRevoked,
  onThreadAuthorized,
  externalAccessRevocation = null,
  isExternalWorkspaceRevoked,
  externalRecoverySeq = 0,
}: PreSalesChatPanelProps) {
  const showToast = useAppStore((s) => s.showToast)
  const resolvedBackTarget: Pick<SupportReturnTarget, 'returnTo' | 'returnLabel' | 'canPopBack'> =
    backTarget ?? {
      returnTo,
      returnLabel,
      canPopBack: false,
    }
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const modalOpen = useAppStore((s) => s.modalDepth > 0)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const {
    activeRowWatermark,
    allocateSyncSeq,
    publishThreadProjection,
    clearThreadProjection,
    notifyThreadAccessRevoked,
  } = useSupportWorkspace()
  const lastCommittedReceiptSyncSeqRef = useRef(0)
  const lastHandledRowSignatureRef = useRef<string | null>(null)
  const lastPublishedOptRef = useRef<{
    routePath: string
    sessionKey: string | null
    clientId: string
  } | null>(null)
  const onThreadActivityRef = useRef(onThreadActivity)
  onThreadActivityRef.current = onThreadActivity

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
  const [draft, setDraft] = useState(() => initialDraft)
  const [sending, setSending] = useState(false)
  const [localOutgoing, setLocalOutgoing] = useState<LocalOutgoingMessage | null>(null)
  const [manualProductCollapsed, setManualProductCollapsed] = useState(false)
  const [expandedProductInKeyboard, setExpandedProductInKeyboard] = useState(false)
  const [switchingProduct, setSwitchingProduct] = useState(false)
  const [handoffBusy, setHandoffBusy] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const [closeBusy, setCloseBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [serviceInfoOpen, setServiceInfoOpen] = useState(false)

  const mobileViewport = useMobileVisualViewportRaw(mobileImmersive)
  const keyboardOpen = mobileImmersive && mobileViewport.keyboardOpen
  const isViewportLocked =
    mobileImmersive
    && !mobileViewport.pinchZoomed
    && (mobileViewport.keyboardOpen || !mobileViewport.isShortViewport)
  // Ultra-short or vertically overflowing soft-keyboard viewports (e.g. 667x375 landscape 170-190px,
  // or 280-320px portrait with safe-top, expanded product card, and 1500+ char counter) keep the
  // shell pinned to visualViewport while enabling recoverable internal scrolling with sticky
  // AppBar + disclosure at top and sticky composer at bottom (P1-06 / R4-01 / R4-02).
  const [compactKeyboardFallback, setCompactKeyboardFallback] = useState<{
    triggerHeight: number
    triggerProductExpanded: boolean
    triggerHasHelperRow: boolean
    triggerDraftLen: number
  } | null>(null)
  const [ultraStickyMode, setUltraStickyMode] = useState<'full' | 'disclosure-only' | 'none'>('full')
  const baseUltraCompactKeyboard =
    mobileImmersive
    && keyboardOpen
    && mobileViewport.supported
    && mobileViewport.height !== null
    && mobileViewport.height < 280
  const isUltraCompactKeyboard =
    baseUltraCompactKeyboard
    || (mobileImmersive && keyboardOpen && compactKeyboardFallback !== null)
  const effectiveUltraStickyMode: 'full' | 'disclosure-only' | 'none' = isUltraCompactKeyboard
    ? ultraStickyMode
    : 'none'
  const isWorkspaceHeightLocked = fillWorkspaceHeight && !mobileImmersive
  const panelMinHeightClass = isUltraCompactKeyboard || isWorkspaceHeightLocked
    ? 'min-h-0 overflow-y-auto overscroll-contain'
    : isViewportLocked
      ? 'min-h-0 overflow-hidden'
      : 'min-h-min'
  const prevKeyboardOpenRef = useRef(keyboardOpen)
  const prevUltraCompactRef = useRef(isUltraCompactKeyboard)
  const isUltraCompactKeyboardRef = useRef(isUltraCompactKeyboard)
  isUltraCompactKeyboardRef.current = isUltraCompactKeyboard
  const ultraStickyModeStateRef = useRef(ultraStickyMode)
  ultraStickyModeStateRef.current = ultraStickyMode
  const ultraStickyModeRef = useRef(effectiveUltraStickyMode)
  ultraStickyModeRef.current = effectiveUltraStickyMode
  const pendingScrollToBottomRef = useRef(false)
  const wasAtBottomRef = useRef(false)
  const outerAnchoredRef = useRef(true)
  const savedScrollRatioRef = useRef<number | null>(null)
  // R4-02: separate outer scroll-intent tracking (`!isViewportLocked`, active even while pinched)
  // from programmatic outer alignment (`!isViewportLocked && !pinchZoomed`, paused during zoom)
  // so scrolling outer UP during pinch-zoom is recorded and never snapped back on zoom exit.
  const canTrackOuterScroll = !isViewportLocked
  const canAlignOuter = !isViewportLocked && !mobileViewport.pinchZoomed
  const canAlignOuterRef = useRef(canAlignOuter)
  canAlignOuterRef.current = canAlignOuter
  const prevViewportLockedRef = useRef(isViewportLocked)
  const localSendSeqRef = useRef(0)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const mountedDraftScopeRef = useRef<string | null>(null)

  const panelRef = useRef<HTMLDivElement>(null)
  const stickyTopRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const disclosureWrapRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const messageListContentRef = useRef<HTMLOListElement>(null)
  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const disclosureBannerRef = useRef<HTMLDivElement>(null)
  const composerShellRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const lastAppliedPromptRef = useRef<string | null>(null)
  const initialScrolledScopeRef = useRef<string | null>(null)
  const lastScrollMetricsRef = useRef<{
    el: HTMLDivElement | null
    scrollTop: number
    scrollHeight: number
    clientHeight: number
  }>({ el: null, scrollTop: 0, scrollHeight: 0, clientHeight: 0 })
  const lastOuterMetricsRef = useRef<ScrollMetrics>(EMPTY_SCROLL_METRICS)
  const threadRoRef = useRef<ResizeObserver | null>(null)
  const threadObservedTargetsRef = useRef<WeakSet<Element>>(new WeakSet())
  const threadObservedSizesRef = useRef<WeakMap<Element, { width: number; height: number }>>(new WeakMap())
  const pendingHandoffSnapshotRef = useRef<{
    el: HTMLDivElement
    scrollTop: number
    scrollHeight: number
    clientHeight: number
  } | null>(null)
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
    initialScrolledScopeRef.current = null
    lastScrollMetricsRef.current = { el: null, scrollTop: 0, scrollHeight: 0, clientHeight: 0 }
    outerAnchoredRef.current = true
    lastOuterMetricsRef.current = EMPTY_SCROLL_METRICS
    pendingHandoffSnapshotRef.current = null
  }

  const detail =
    conversationNo && detailState?.conversationNo === conversationNo && detailState.sessionKey === currentSessionKey
      ? detailState.detail
      : null
  detailRef.current = detail

  const readWatermarkMessageId = useMemo(
    () => (detail ? findLatestReadWatermarkMessageId(detail.messages, detail.peerReadReceipt, 'buyer') : null),
    [detail],
  )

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
      pendingScrollToBottomRef.current = false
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
    const draftScopeKey = `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}`
    // R3-01: preserve mount-initialized draft across React StrictMode effect replays for the
    // exact same (session, conversation) scope; wipe draft whenever session or conversation changes.
    if (mountedDraftScopeRef.current === null || mountedDraftScopeRef.current === draftScopeKey) {
      mountedDraftScopeRef.current = draftScopeKey
    } else {
      mountedDraftScopeRef.current = draftScopeKey
      setDraft('')
    }
    sendingRef.current = false
    setSending(false)
    setLocalOutgoing(null)
    setManualProductCollapsed(false)
    setExpandedProductInKeyboard(false)
    setCompactKeyboardFallback(null)
    setUltraStickyMode('full')
    pendingScrollToBottomRef.current = false
    wasAtBottomRef.current = false
    outerAnchoredRef.current = true
    savedScrollRatioRef.current = null
    initialScrolledScopeRef.current = null
    lastScrollMetricsRef.current = { el: null, scrollTop: 0, scrollHeight: 0, clientHeight: 0 }
    lastOuterMetricsRef.current = EMPTY_SCROLL_METRICS
    pendingHandoffSnapshotRef.current = null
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

  // Auto-collapse inline product bar each time the soft keyboard transitions closed -> open
  // so message area and AI disclosure stay roomy; preserve manual restore while keyboard stays open.
  useEffect(() => {
    if (keyboardOpen && !prevKeyboardOpenRef.current) {
      setExpandedProductInKeyboard(false)
      checkReadVisibilityRef.current()
    }
    prevKeyboardOpenRef.current = keyboardOpen
  }, [keyboardOpen])

  // Auto-grow plain-text textarea smoothly within viewport-safe bounds.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const minH = isUltraCompactKeyboard
      ? 30
      : mobileImmersive
        ? (keyboardOpen ? 40 : 44)
        : isWorkspaceHeightLocked
          ? 48
          : 64
    const maxH = isUltraCompactKeyboard
      ? 34
      : mobileImmersive
        ? (keyboardOpen ? 88 : 110)
        : isWorkspaceHeightLocked
          ? 104
          : 132
    if (draft.length === 0) {
      el.style.height = `${minH}px`
      return
    }
    el.style.height = 'auto'
    const nextH = Math.min(maxH, Math.max(minH, el.scrollHeight))
    el.style.height = `${nextH}px`
  }, [draft, mobileImmersive, keyboardOpen, isUltraCompactKeyboard, isWorkspaceHeightLocked, isInitialLoading])

  const evictFatal = useCallback((
    targetNo: string | null,
    sessionKey: string | null,
    message: string,
    opts?: { notifyWorkspace?: boolean; status?: number },
  ) => {
    visitGenRef.current += 1
    loadReqRef.current += 1
    lastReadSentRef.current = 0
    lastCommittedFetchSeqRef.current = 0
    inFlightLoadRef.current = null
    pendingBgSyncReasonRef.current = 'none'
    reconcilingRef.current = false
    detailRef.current = null
    detailCommitSeqRef.current += 1
    sendIntent.current.reset()
    switchIntent.current.reset()
    pendingUnknownSendRef.current = null
    sendingRef.current = false
    setSending(false)
    setLocalOutgoing(null)
    setSwitchingProduct(false)
    setHandoffBusy(false)
    setCloseOpen(false)
    setCloseBusy(false)
    setMenuOpen(false)
    setServiceInfoOpen(false)
    setDetailState(null)
    setErrorState({ conversationNo: targetNo, sessionKey, message, fatal: true })
    if (targetNo) {
      clearThreadProjection(`/pre-sales/${targetNo}`, sessionKey)
    }
    if (opts?.notifyWorkspace !== false && targetNo) {
      onThreadAccessRevoked?.({ sessionKey, status: opts?.status, message })
    }
  }, [clearThreadProjection, onThreadAccessRevoked])

  // P1-02 / P1-R2-01: Track active workspace-level revocation synchronously so subsequent
  // realtime/visibility syncs and in-flight detail loads never restore chat or advance `/read`
  // until the workspace inbox explicitly recovers for the same session.
  const externalAccessRevocationRef = useRef(externalAccessRevocation)
  externalAccessRevocationRef.current = externalAccessRevocation
  const isWorkspaceRevoked = useCallback((sessionKey: string | null) => {
    if (isExternalWorkspaceRevoked?.(sessionKey)) return true
    const rev = externalAccessRevocationRef.current
    return Boolean(rev && rev.scope === 'workspace' && rev.sessionKey === sessionKey)
  }, [isExternalWorkspaceRevoked])

  // R4 P1-03: when an in-flight buyer pre-sales request (detail GET / read / reconcile / send /
  // switch product / handoff / close) settles with 401/403/404 AFTER switching away in the same
  // non-revoked session, still scrub the original conversation's left-rail preview while preserving
  // `EMAIL_VERIFICATION_REQUIRED` and target-product `PRODUCT_NOT_FOUND` business exceptions.
  const notifyLatePreSalesRevocation = useCallback((
    targetNo: string | null | undefined,
    reqSessionKey: string | null,
    err: unknown,
    opts?: { allowEmailVerification?: boolean; allowProductNotFound?: boolean; fallbackMessage?: string },
  ) => {
    if (!targetNo) return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
    if (isWorkspaceRevoked(reqSessionKey)) return
    const status = (err as { response?: { status?: number } })?.response?.status
    const code = getApiErrorCode(err)
    const message = getApiErrorMessage(
      err,
      opts?.fallbackMessage ?? (status === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'),
    )
    const isProductNotFound = Boolean(
      opts?.allowProductNotFound && status === 404 && (code === 'PRODUCT_NOT_FOUND' || /商品/.test(message)),
    )
    if (
      status === 401
      || (status === 404 && !isProductNotFound)
      || (status === 403 && (!opts?.allowEmailVerification || code !== 'EMAIL_VERIFICATION_REQUIRED'))
    ) {
      clearThreadProjection(`/pre-sales/${targetNo}`, reqSessionKey)
      notifyThreadAccessRevoked(`/pre-sales/${targetNo}`, {
        sessionKey: reqSessionKey,
        status,
        message,
      })
    }
  }, [clearThreadProjection, isWorkspaceRevoked, notifyThreadAccessRevoked])

  // P1-02: Propagate workspace-level inbox access revocation (401/403/404) synchronously to this panel.
  const handledExternalRevocationIdRef = useRef(0)
  useEffect(() => {
    if (!externalAccessRevocation || externalAccessRevocation.scope !== 'workspace') return
    if (externalAccessRevocation.sessionKey !== currentSessionKey) return
    if (externalAccessRevocation.id <= handledExternalRevocationIdRef.current) return
    handledExternalRevocationIdRef.current = externalAccessRevocation.id
    evictFatal(conversationNo, currentSessionKey, externalAccessRevocation.message, {
      notifyWorkspace: false,
      status: externalAccessRevocation.status,
    })
  }, [externalAccessRevocation, currentSessionKey, conversationNo, evictFatal])

  const isThreadBottomActuallyVisible = useCallback((el: HTMLDivElement): boolean => {
    // P1-03: Never advance /read while an open modal, context drawer, or aria-hidden/inert overlay occludes the chat.
    if (useAppStore.getState().modalDepth > 0) return false
    if (typeof document !== 'undefined' && el.closest('[aria-hidden="true"], [inert]')) return false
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
      if (!hasPositive2DViewportIntersection(sentinel, sentinelRect)) return false
      if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
        const sampleX = (Math.max(scrollRect.left, 0) + Math.min(scrollRect.right, window.innerWidth)) / 2
        const sampleY = Math.min(scrollRect.bottom - 4, Math.max(scrollRect.top + 4, sentinelRect.top - 4))
        if (Number.isFinite(sampleX) && Number.isFinite(sampleY) && sampleX >= 0 && sampleY >= 0) {
          const hit = document.elementsFromPoint(sampleX, sampleY)[0]
          if (hit && (hit.classList.contains('modal-overlay') || hit.closest('[role="dialog"], [role="alertdialog"]'))) {
            return false
          }
        }
      }
      const activeStickyMode = ultraStickyModeRef.current
      if (activeStickyMode !== 'none') {
        // R3-02 + R4-01 + R6-01: when ultra-compact sticky top & bottom bars are active, exclude regions
        // occluded by the active top sticky chrome (`stickyTopRef` in full mode, `disclosureWrapRef` in
        // disclosure-only mode) and sticky bottom composer so an occluded sentinel NEVER advances /read.
        const vv = window.visualViewport
        const vvTop = vv && typeof vv.height === 'number' && vv.height > 0 && typeof vv.offsetTop === 'number' ? vv.offsetTop : 0
        const vvBottom = vvTop + (vv && typeof vv.height === 'number' && vv.height > 0 ? vv.height : window.innerHeight)
        let unobstructedTop = Math.max(scrollRect.top, vvTop)
        let unobstructedBottom = Math.min(scrollRect.bottom, vvBottom)
        const topOverlayEl = activeStickyMode === 'full' ? stickyTopRef.current : disclosureWrapRef.current
        const topOverlayRect = topOverlayEl?.getBoundingClientRect()
        if (topOverlayRect && topOverlayRect.height > 0 && topOverlayRect.bottom > unobstructedTop && topOverlayRect.top < unobstructedBottom) {
          unobstructedTop = Math.max(unobstructedTop, topOverlayRect.bottom)
        }
        const bottomOverlayRect = composerShellRef.current?.getBoundingClientRect()
        if (bottomOverlayRect && bottomOverlayRect.height > 0 && bottomOverlayRect.top < unobstructedBottom && bottomOverlayRect.bottom > unobstructedTop) {
          unobstructedBottom = Math.min(unobstructedBottom, bottomOverlayRect.top)
        }
        if (unobstructedBottom <= unobstructedTop) return false
        if (sentinelRect.bottom <= unobstructedTop || sentinelRect.top >= unobstructedBottom) return false
      }
      return true
    }
    return true
  }, [])

  const getActiveScrollContainer = useCallback((): HTMLDivElement | null => {
    return isUltraCompactKeyboardRef.current ? panelRef.current : scrollRef.current
  }, [])

  const advanceReadCursorIfVisible = useCallback((targetNo: string, nextDetail: PreSalesBuyerDetail, reqSessionKey: string | null, reqVisitGen: number) => {
    if (isWorkspaceRevoked(reqSessionKey)) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const maxId = maxMessageIdOf(nextDetail.messages)
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    const el = getActiveScrollContainer()
    // P2-01 + P2-R2-01 + R2-03: NEVER advance /read before the active scroll container is mounted,
    // scrolled near bottom, AND the bottom of the thread actually intersects the visible viewport.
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
          onThreadActivity?.()
        }
      })
      .catch((err) => {
        // Keep monotonic cursor conservative on transient failure; allow retry next sync.
        if (lastReadSentRef.current === maxId) lastReadSentRef.current = Math.max(0, maxId - 1)
        const status = (err as { response?: { status?: number } })?.response?.status
        if (
          (status === 401 || status === 403 || status === 404)
          && mountedRef.current
          && visitGenRef.current === reqVisitGen
          && activeConvNoRef.current === targetNo
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        ) {
          evictFatal(
            targetNo,
            reqSessionKey,
            getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'),
            { status },
          )
        } else {
          notifyLatePreSalesRevocation(targetNo, reqSessionKey, err)
        }
      })
  }, [evictFatal, getActiveScrollContainer, isThreadBottomActuallyVisible, isWorkspaceRevoked, notifyLatePreSalesRevocation, onThreadActivity, refreshSupportUnread])

  // P1-03: Re-check real 2D read visibility as soon as an occluding drawer/modal unmounts.
  const prevModalOpenRef = useRef(modalOpen)
  useEffect(() => {
    const wasModalOpen = prevModalOpenRef.current
    prevModalOpenRef.current = modalOpen
    if (wasModalOpen && !modalOpen) {
      checkReadVisibilityRef.current()
      if (typeof requestAnimationFrame !== 'undefined') {
        const rafId = requestAnimationFrame(() => checkReadVisibilityRef.current())
        return () => cancelAnimationFrame(rafId)
      }
    }
  }, [modalOpen])

  const commitDetailSnapshot = useCallback((
    targetNo: string,
    reqSessionKey: string | null,
    incoming: PreSalesBuyerDetail,
    opts?: {
      incremental?: boolean
      fetchStartSeq?: number
      workspaceSyncStartSeq?: number
      isMutationCommit?: boolean
    },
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
    if (nextForRef.status === 'closed') {
      pendingUnknownSendRef.current = null
      sendIntent.current.reset()
      setLocalOutgoing(null)
    }

    setDetailState((prevState) => {
      const prevDetail =
        prevState && prevState.conversationNo === targetNo && prevState.sessionKey === reqSessionKey
          ? prevState.detail
          : null
      const { merged } = mergePreSalesDetail(prevDetail, incoming, mergeOpts)
      return { conversationNo: targetNo, sessionKey: reqSessionKey, detail: merged }
    })

    // Publish 3-domain display-only projection for the desktop rail (P1-02 / P1-03).
    const requestStartSeq = opts?.workspaceSyncStartSeq ?? allocateSyncSeq()
    const businessAccepted = !hadNewerLocalState
    const businessSeq = businessAccepted && opts?.isMutationCommit ? allocateSyncSeq() : requestStartSeq
    const latestMsg = nextForRef.messages.length > 0 ? nextForRef.messages[nextForRef.messages.length - 1] : null
    const latestPreview = latestMsg
      ? {
          id: latestMsg.id,
          kind: latestMsg.kind,
          author: latestMsg.author,
          senderType: latestMsg.senderType,
          preview: latestMsg.kind === 'product_card'
            ? `[商品] ${latestMsg.contextProduct?.name ?? latestMsg.body}`
            : formatOptimisticPreviewText(latestMsg.body, 0),
          hasAttachments: false as const,
          createdAt: latestMsg.createdAt,
        }
      : null
    let receiptMeta: { seq: number; readByCounterparty: boolean | null; forMessageId: number | null } | undefined
    if (businessAccepted) {
      if (nextForRef.peerReadReceipt === null) {
        receiptMeta = { seq: requestStartSeq, readByCounterparty: null, forMessageId: latestMsg?.id ?? null }
      } else if (nextForRef.peerReadReceipt !== undefined) {
        const isEligibleBuyerMsg = Boolean(
          latestMsg
          && latestMsg.kind === 'message'
          && latestMsg.author === 'buyer'
          && latestMsg.senderType !== 'ai'
          && latestMsg.senderType !== 'system',
        )
        receiptMeta = {
          seq: requestStartSeq,
          readByCounterparty:
            isEligibleBuyerMsg && latestMsg
              ? (nextForRef.peerReadReceipt.lastReadMessageId >= latestMsg.id ? true : false)
              : null,
          forMessageId: latestMsg?.id ?? null,
        }
      }
      if (receiptMeta && requestStartSeq > lastCommittedReceiptSyncSeqRef.current) {
        lastCommittedReceiptSyncSeqRef.current = requestStartSeq
      }
    }
    publishThreadProjection(`/pre-sales/${targetNo}`, reqSessionKey, {
      ...(latestPreview
        ? {
            authoritativeMessage: {
              messageId: latestPreview.id,
              lastMessage: latestPreview,
              activityAt: nextForRef.lastVisibleActivityAt ?? nextForRef.lastActivityAt,
              seq: businessSeq,
            },
          }
        : {}),
      ...(businessAccepted
        ? {
            businessMeta: {
              seq: businessSeq,
              isMutationCommit: Boolean(opts?.isMutationCommit),
              status: nextForRef.status,
              receptionStatus: nextForRef.receptionStatus,
              closedAt: nextForRef.closedAt,
              graceCloseAt: nextForRef.graceCloseAt,
            },
          }
        : {}),
      ...(receiptMeta ? { receiptMeta } : {}),
    })

    return hadNewerLocalState
  }, [allocateSyncSeq, publishThreadProjection])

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
    // P1-R2-01: While workspace-level inbox access is revoked for this session, never re-fetch
    // conversation details or advance `/read` until the inbox explicitly recovers.
    if (isWorkspaceRevoked(reqSessionKey)) return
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
    const workspaceSyncStartSeq = allocateSyncSeq()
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
      && !isWorkspaceRevoked(reqSessionKey)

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
      commitDetailSnapshot(targetNo, reqSessionKey, fetched, {
        incremental: isIncremental,
        fetchStartSeq,
        workspaceSyncStartSeq,
      })
      setErrorState(null)
      onThreadAuthorized?.(reqSessionKey)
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
      if (!owns()) {
        notifyLatePreSalesRevocation(targetNo, reqSessionKey, err)
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        pendingBgSyncReasonRef.current = 'none'
        evictFatal(
          targetNo,
          reqSessionKey,
          getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'),
          { status },
        )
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
  }, [conversationNo, allocateSyncSeq, commitDetailSnapshot, evictFatal, isWorkspaceRevoked, notifyLatePreSalesRevocation, onThreadAuthorized])

  useEffect(() => {
    lastCommittedReceiptSyncSeqRef.current = 0
    lastHandledRowSignatureRef.current = null
    if (!conversationNo) return
    if (isWorkspaceRevoked(currentSessionKey)) {
      const rev = externalAccessRevocationRef.current
      evictFatal(conversationNo, currentSessionKey, rev?.message ?? '无权查看我的咨询列表', {
        notifyWorkspace: false,
        status: rev?.status,
      })
      return
    }
    void loadDetail()
  }, [conversationNo, currentSessionKey, loadDetail, isWorkspaceRevoked, evictFatal])

  // P1-R2-01: Reload cleanly only after the workspace inbox explicitly recovers in the same session.
  const prevRecoveryRef = useRef<{ sessionKey: string | null; conversationNo: string | null; seq: number }>({
    sessionKey: currentSessionKey,
    conversationNo,
    seq: externalRecoverySeq,
  })
  useEffect(() => {
    const prev = prevRecoveryRef.current
    prevRecoveryRef.current = { sessionKey: currentSessionKey, conversationNo, seq: externalRecoverySeq }
    if (
      conversationNo
      && prev.sessionKey === currentSessionKey
      && prev.conversationNo === conversationNo
      && externalRecoverySeq > prev.seq
      && !isWorkspaceRevoked(currentSessionKey)
    ) {
      void loadDetail()
    }
  }, [externalRecoverySeq, currentSessionKey, conversationNo, isWorkspaceRevoked, loadDetail])

  const triggerIncrementalSync = useCallback(() => {
    if (!activeConvNoRef.current || isWorkspaceRevoked(getAuthSessionScopeKey(useAuthStore.getState()))) return
    void loadDetail({ background: true, incremental: true, source: 'realtime' })
  }, [isWorkspaceRevoked, loadDetail])

  const triggerRealtimeInvalidation = useCallback(() => {
    if (!activeConvNoRef.current || isWorkspaceRevoked(getAuthSessionScopeKey(useAuthStore.getState()))) return
    invalidationGenRef.current += 1
    void loadDetail({ background: true, incremental: true, source: 'realtime' })
  }, [isWorkspaceRevoked, loadDetail])

  const triggerDegradedPoll = useCallback(() => {
    if (!activeConvNoRef.current || reconcilingRef.current || isWorkspaceRevoked(getAuthSessionScopeKey(useAuthStore.getState()))) return
    void loadDetail({ background: true, incremental: true, source: 'poll' })
  }, [isWorkspaceRevoked, loadDetail])

  useNotificationInvalidation('cs.buyer', triggerRealtimeInvalidation)
  useNotificationInvalidation('all.visible', triggerRealtimeInvalidation)
  useCsDegradedPolling({
    enabled: Boolean(conversationNo && !activeError?.fatal && !sending),
    onPoll: triggerDegradedPoll,
  })

  // List -> detail immediate sync bridge: pull incrementally whenever the left inbox rail
  // observes newer activity/message/status/receipt on this conversation (ignores unreadCount).
  const hasLoadedDetail = Boolean(detail && detail.conversationNo === conversationNo)
  useEffect(() => {
    if (!activeRowWatermark || !conversationNo || !hasLoadedDetail) return
    if (activeRowWatermark.sessionKey !== currentSessionKey) return
    if (isWorkspaceRevoked(currentSessionKey)) return
    if (!matchesWorkspaceRoutePath(activeRowWatermark.routePath, `/pre-sales/${conversationNo}`)) return
    const current = detailRef.current
    if (!current || current.conversationNo !== conversationNo) return

    const rowMsgId = activeRowWatermark.lastMessageId ?? 0
    const curMaxId = maxMessageIdOf(current.messages)
    const curLatest = current.messages.length > 0 ? current.messages[current.messages.length - 1] : null
    const curLatestIsEligibleBuyerMsg = Boolean(
      curLatest
      && curLatest.kind === 'message'
      && curLatest.author === 'buyer'
      && curLatest.senderType !== 'ai'
      && curLatest.senderType !== 'system',
    )
    const rowActivityMs = Date.parse(activeRowWatermark.lastVisibleActivityAt) || 0
    const curActivityMs = Date.parse(current.lastVisibleActivityAt ?? current.lastActivityAt) || 0
    const curReceiptRead =
      curLatestIsEligibleBuyerMsg && current.peerReadReceipt
        ? current.peerReadReceipt.lastReadMessageId >= curMaxId
        : null
    const receiptDiff =
      activeRowWatermark.snapshotStartSeq > lastCommittedReceiptSyncSeqRef.current
      && (
        (activeRowWatermark.readByCounterparty === true && curReceiptRead !== true)
        || (
          curLatestIsEligibleBuyerMsg
          && curReceiptRead === true
          && rowMsgId === curMaxId
          && activeRowWatermark.readByCounterparty === null
        )
      )
    const rowAhead =
      rowMsgId > curMaxId
      || rowActivityMs > curActivityMs
      || activeRowWatermark.status !== current.status
      || (Boolean(activeRowWatermark.receptionStatus) && activeRowWatermark.receptionStatus !== current.receptionStatus)
      || receiptDiff
    if (!rowAhead) return

    const signature = [
      activeRowWatermark.routePath,
      activeRowWatermark.lastMessageId ?? '',
      activeRowWatermark.lastVisibleActivityAt,
      activeRowWatermark.status,
      activeRowWatermark.receptionStatus,
      String(activeRowWatermark.readByCounterparty),
    ].join('|')
    if (lastHandledRowSignatureRef.current === signature) return
    lastHandledRowSignatureRef.current = signature
    void loadDetail({ background: true, incremental: true, source: 'realtime' })
  }, [activeRowWatermark, conversationNo, hasLoadedDetail, currentSessionKey, isWorkspaceRevoked, loadDetail])

  // Mirror in-flight optimistic bubble into the desktop inbox rail preview (display-only overlay).
  // F5: ALWAYS clear strictly via `clearOptimisticClientId` (never unconditional `optimisticMessage: null`).
  useEffect(() => {
    if (!conversationNo) return
    const routePath = `/pre-sales/${conversationNo}`
    if (localOutgoing && localOutgoing.status === 'sending') {
      const optClientId = `presales-local:${conversationNo}:${localOutgoing.clientId}:${localOutgoing.createdAt}`
      lastPublishedOptRef.current = { routePath, sessionKey: currentSessionKey, clientId: optClientId }
      publishThreadProjection(routePath, currentSessionKey, {
        optimisticMessage: {
          clientId: optClientId,
          lastMessage: {
            id: 0,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            preview: formatOptimisticPreviewText(localOutgoing.body, 0),
            hasAttachments: false,
            createdAt: localOutgoing.createdAt,
          },
          activityAt: localOutgoing.createdAt,
          seq: allocateSyncSeq(),
        },
      })
      return () => {
        if (lastPublishedOptRef.current?.clientId === optClientId) {
          lastPublishedOptRef.current = null
        }
        publishThreadProjection(routePath, currentSessionKey, {
          clearOptimisticClientId: optClientId,
        })
      }
    }
    const prevPublished = lastPublishedOptRef.current
    if (prevPublished && prevPublished.routePath === routePath && prevPublished.sessionKey === currentSessionKey) {
      lastPublishedOptRef.current = null
      publishThreadProjection(routePath, currentSessionKey, {
        clearOptimisticClientId: prevPublished.clientId,
      })
    }
  }, [conversationNo, currentSessionKey, localOutgoing, allocateSyncSeq, publishThreadProjection])

  // P2-01 + P2-R2-01: advance /read ONLY after message list DOM is mounted, near inner bottom,
  // AND the bottom sentinel actually enters the visible browser viewport (outer scroll, inner scroll, resize, or layout shift).
  useEffect(() => {
    if (!detail || !conversationNo) {
      checkReadVisibilityRef.current = () => {}
      return
    }
    const checkAndAdvance = () => {
      const el = getActiveScrollContainer()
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
  }, [detail, conversationNo, currentSessionKey, isUltraCompactKeyboard, advanceReadCursorIfVisible, getActiveScrollContainer, isThreadBottomActuallyVisible])

  const effectiveMerchantId = detail?.merchantId ?? merchantId
  const effectiveMerchantName = detail?.merchantName ?? merchantName ?? '店铺售前咨询'
  const effectiveAiEnabled = detail ? detail.aiEnabled : initialAiEnabled
  const effectiveShopCsStatus = detail?.shopCsStatus ?? initialShopCsStatus ?? null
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
  // First arrival on a new candidate product ALWAYS shows the full "发送此商品" bar first.
  const switchCandidateId = showSwitchProductCard && candidateProduct ? candidateProduct.id : null
  useEffect(() => {
    if (switchCandidateId != null) {
      setManualProductCollapsed(false)
    }
  }, [switchCandidateId])

  useEffect(() => {
    if (isClosed) {
      setLocalOutgoing(null)
    }
  }, [isClosed])

  const displayProduct = detail ? detail.sourceProduct : candidateProduct
  const isProductBarCollapsed = mobileImmersive && (
    keyboardOpen ? !expandedProductInKeyboard : manualProductCollapsed
  )
  const hasInlineProductBar = Boolean(
    !hideInlineProductContext && ((showSwitchProductCard && candidateProduct) || displayProduct),
  )
  const isProductExpanded = hasInlineProductBar && !isProductBarCollapsed
  const showCharCounter = !mobileImmersive || draft.length >= PRE_SALES_MOBILE_COUNTER_THRESHOLD
  const showHumanSensitiveHint = !candidateDisclosureVersion && !(mobileImmersive && keyboardOpen)
  const showComposerHelperRow = showHumanSensitiveHint || showCharCounter

  // R4-02: dynamically switch to compact recoverable-scroll keyboard layout whenever normal
  // locked keyboard mode clips the composer/counter or starves the message list (<28px), e.g.
  // at 280-320px keyboard height with safe-top, expanded product card, and 1500+ char counter.
  // Monotonic release prevents oscillation until keyboard closes or vertical budget improves.
  useLayoutEffect(() => {
    if (!mobileImmersive || !keyboardOpen) {
      if (compactKeyboardFallback !== null) setCompactKeyboardFallback(null)
      return
    }
    if (compactKeyboardFallback !== null) {
      const currentH = mobileViewport.height
      const heightGrew = currentH !== null && currentH >= compactKeyboardFallback.triggerHeight + 48
      const productCollapsed = compactKeyboardFallback.triggerProductExpanded && !isProductExpanded
      const helperHidden = compactKeyboardFallback.triggerHasHelperRow && !showComposerHelperRow
      const draftCleared = compactKeyboardFallback.triggerDraftLen > 0 && draft.length === 0
      if (heightGrew || productCollapsed || helperHidden || draftCleared) {
        setCompactKeyboardFallback(null)
      }
      return
    }
    if (baseUltraCompactKeyboard) return

    const checkOverflow = () => {
      const panel = panelRef.current
      if (!panel || panel.clientHeight <= 0) return
      const list = scrollRef.current
      const clipped = panel.scrollHeight > panel.clientHeight + 1
      const messageStarved = Boolean(list && list.clientHeight < 28)
      if (clipped || messageStarved) {
        setCompactKeyboardFallback({
          triggerHeight: mobileViewport.height ?? panel.clientHeight,
          triggerProductExpanded: isProductExpanded,
          triggerHasHelperRow: showComposerHelperRow,
          triggerDraftLen: draft.length,
        })
      }
    }

    checkOverflow()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(checkOverflow)
    if (panelRef.current) ro.observe(panelRef.current)
    if (stickyTopRef.current) ro.observe(stickyTopRef.current)
    if (composerShellRef.current) ro.observe(composerShellRef.current)
    return () => ro.disconnect()
  }, [
    mobileImmersive,
    keyboardOpen,
    baseUltraCompactKeyboard,
    compactKeyboardFallback,
    mobileViewport.height,
    isProductExpanded,
    showComposerHelperRow,
    draft.length,
    detail,
  ])
  const inlineUltraCharCounter = isUltraCompactKeyboard && showCharCounter && !showHumanSensitiveHint

  const syncScrollMetrics = useCallback((el: HTMLDivElement) => {
    lastScrollMetricsRef.current = {
      el,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
  }, [])

  const detectUserScrolledUp = useCallback((el: HTMLDivElement): boolean => {
    const prev = lastScrollMetricsRef.current
    if (prev.el !== el) return false
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const expectedMinScrollTop = getExpectedMinScrollTop(prev, el.scrollHeight, el.clientHeight)
    return (
      el.scrollTop < expectedMinScrollTop - 1
      && maxScroll - el.scrollTop > AUTO_FOLLOW_BOTTOM_TOLERANCE_PX
    )
  }, [])

  // R2-03 + R2-01: when the page uses outer document scrolling (short landscape degradation <500px
  // or >=768px desktop/tablet without viewport lock), minimally align outer scroll so the latest
  // message stays genuinely on-screen while yielding immediately whenever the buyer scrolls outer up.
  const alignPreSalesOuterIfAnchored = useCallback((mode: 'initial' | 'anchored' | 'explicit_send') => {
    if (!canAlignOuterRef.current) return
    const el = getActiveScrollContainer()
    if (!el) return
    const outerEl = findScrollableOuterAncestor(el)
    if (!outerEl) return
    const isDocScroll = isDocumentScrollElement(outerEl)
    if (mode === 'initial' || mode === 'explicit_send') {
      outerAnchoredRef.current = true
    } else {
      reconcileOuterScrollIntent(
        outerEl,
        isDocScroll,
        el,
        messageListContentRef.current,
        outerAnchoredRef,
        lastOuterMetricsRef,
      )
    }
    if (!outerAnchoredRef.current) return
    alignOuterViewportToLatest(el, messageListContentRef.current, mode, lastOuterMetricsRef)
  }, [getActiveScrollContainer])

  // R1-02: synchronously reconcile live scroll position from a pre-commit snapshot (before React
  // removes `overflow-y-auto` and zeros `scrollTop`) or live container so upward scrolls whose
  // native async `scroll` event has not fired yet are preserved faithfully across container handoffs.
  const reconcileLiveScrollState = useCallback((snapshot: {
    el: HTMLDivElement
    scrollTop: number
    scrollHeight: number
    clientHeight: number
  }) => {
    const prev = lastScrollMetricsRef.current
    const maxScroll = Math.max(0, snapshot.scrollHeight - snapshot.clientHeight)
    const distanceFromBottom = maxScroll - snapshot.scrollTop
    const sameEl = prev.el === snapshot.el
    const expectedMinScrollTop = sameEl
      ? getExpectedMinScrollTop(prev, snapshot.scrollHeight, snapshot.clientHeight)
      : snapshot.scrollTop
    const movedUp = sameEl && snapshot.scrollTop < expectedMinScrollTop - 1

    if (distanceFromBottom <= AUTO_FOLLOW_BOTTOM_TOLERANCE_PX) {
      wasAtBottomRef.current = true
      savedScrollRatioRef.current = 1
    } else if (movedUp) {
      wasAtBottomRef.current = false
      savedScrollRatioRef.current = maxScroll > 0 ? snapshot.scrollTop / maxScroll : 0
    } else if (sameEl) {
      const layoutChanged =
        Math.abs(snapshot.scrollHeight - prev.scrollHeight) > 1
        || Math.abs(snapshot.clientHeight - prev.clientHeight) > 1
      if (!wasAtBottomRef.current || !layoutChanged) {
        wasAtBottomRef.current = false
        savedScrollRatioRef.current = maxScroll > 0 ? snapshot.scrollTop / maxScroll : null
      }
    } else if (maxScroll > AUTO_FOLLOW_BOTTOM_TOLERANCE_PX) {
      wasAtBottomRef.current = false
      savedScrollRatioRef.current = snapshot.scrollTop / maxScroll
    }
    lastScrollMetricsRef.current = snapshot
  }, [])

  const pinActiveContainerIfAnchored = useCallback(() => {
    if (!mountedRef.current) return
    const el = getActiveScrollContainer()
    if (!el) return
    if (detectUserScrolledUp(el)) {
      reconcileLiveScrollState({
        el,
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      })
      return
    }
    if (!wasAtBottomRef.current) return
    el.scrollTop = el.scrollHeight
    savedScrollRatioRef.current = 1
    syncScrollMetrics(el)
    alignPreSalesOuterIfAnchored('anchored')
    checkReadVisibilityRef.current()
  }, [alignPreSalesOuterIfAnchored, detectUserScrolledUp, getActiveScrollContainer, reconcileLiveScrollState, syncScrollMetrics])

  // R1-02 + R6-02: read the outgoing container's live scroll metrics during render — BEFORE React
  // commits the className swap that removes `overflow-y-auto` and resets scrollTop to 0.
  // Strictly read-only into `pendingHandoffSnapshotRef` (idempotent under StrictMode double-render).
  if (prevUltraCompactRef.current !== isUltraCompactKeyboard) {
    const outgoingEl = isUltraCompactKeyboard ? scrollRef.current : panelRef.current
    if (outgoingEl) {
      pendingHandoffSnapshotRef.current = {
        el: outgoingEl,
        scrollTop: outgoingEl.scrollTop,
        scrollHeight: outgoingEl.scrollHeight,
        clientHeight: outgoingEl.clientHeight,
      }
    }
  }

  // R5-01 / R6-01 / R7-01 / R7-02 tiered sticky budget + R5-02 / R6-02 / R7-03 / R1-02 scroll handoff:
  // 1) Measure strictly invariant element heights (`headerRef`, `disclosureWrapRef`, `composerShellRef` —
  //    with identical padding/border box across all 3 modes so `ultraStickyMode` NEVER oscillates, R7-01)
  //    against `panelRef.clientHeight` to choose `'full'`, `'disclosure-only'` (reordering disclosure
  //    above AppBar so sticky disclosure and sticky composer never collide even at scrollTop=0, R7-02),
  //    or `'none'` (<~78px physical floor).
  // 2) Whenever the active scroll container switches (`panelRef` <-> `scrollRef`) OR viewport/keyboard/lock
  //    transitions occur (including stepped close passing through <500px short-screen degradation, R7-03),
  //    reconcile the pre-commit outgoing snapshot first (R1-02), reset `panelRef.scrollTop` to 0
  //    on exit, and preserve bottom-pin or history scroll position cleanly.
  useLayoutEffect(() => {
    const modeChanged = prevUltraCompactRef.current !== isUltraCompactKeyboard
    prevUltraCompactRef.current = isUltraCompactKeyboard
    const preCommitSnapshot = pendingHandoffSnapshotRef.current
    pendingHandoffSnapshotRef.current = null

    if (modeChanged && !pendingScrollToBottomRef.current && preCommitSnapshot) {
      reconcileLiveScrollState(preCommitSnapshot)
    }

    if (!isUltraCompactKeyboard) {
      if (ultraStickyModeStateRef.current !== 'full') {
        setUltraStickyMode('full')
      }
      if (panelRef.current && panelRef.current.scrollTop !== 0) {
        panelRef.current.scrollTop = 0
      }
      if (scrollRef.current) {
        if (pendingScrollToBottomRef.current || (modeChanged && wasAtBottomRef.current)) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight
          syncScrollMetrics(scrollRef.current)
          if (modeChanged && wasAtBottomRef.current) {
            requestAnimationFrame(() => {
              if (!mountedRef.current || isUltraCompactKeyboardRef.current || !wasAtBottomRef.current) return
              const liveList = scrollRef.current
              if (!liveList) return
              if (detectUserScrolledUp(liveList)) {
                reconcileLiveScrollState({
                  el: liveList,
                  scrollTop: liveList.scrollTop,
                  scrollHeight: liveList.scrollHeight,
                  clientHeight: liveList.clientHeight,
                })
                return
              }
              liveList.scrollTop = liveList.scrollHeight
              syncScrollMetrics(liveList)
            })
          }
        } else if (modeChanged && savedScrollRatioRef.current !== null) {
          const maxScroll = Math.max(0, scrollRef.current.scrollHeight - scrollRef.current.clientHeight)
          scrollRef.current.scrollTop = Math.round(maxScroll * savedScrollRatioRef.current)
          syncScrollMetrics(scrollRef.current)
        }
      }
      return
    }

    if (modeChanged && panelRef.current) {
      if (pendingScrollToBottomRef.current || wasAtBottomRef.current) {
        panelRef.current.scrollTop = panelRef.current.scrollHeight
        syncScrollMetrics(panelRef.current)
      } else if (savedScrollRatioRef.current !== null) {
        const maxScroll = Math.max(0, panelRef.current.scrollHeight - panelRef.current.clientHeight)
        panelRef.current.scrollTop = Math.round(maxScroll * savedScrollRatioRef.current)
        syncScrollMetrics(panelRef.current)
      }
    }

    const checkStickyMode = () => {
      const panel = panelRef.current
      if (!panel || panel.clientHeight <= 0) return
      const headerH = headerRef.current?.offsetHeight ?? 0
      const bannerH = disclosureWrapRef.current?.offsetHeight ?? 0
      const bottomH = composerShellRef.current?.offsetHeight ?? 0
      const nextMode: 'full' | 'disclosure-only' | 'none' =
        headerH + bannerH + bottomH <= panel.clientHeight - 4
          ? 'full'
          : bannerH > 0 && bannerH + bottomH <= panel.clientHeight - 2
            ? 'disclosure-only'
            : 'none'
      if (ultraStickyModeStateRef.current !== nextMode) {
        setUltraStickyMode(nextMode)
      }
    }
    checkStickyMode()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(checkStickyMode)
    if (panelRef.current) ro.observe(panelRef.current)
    if (headerRef.current) ro.observe(headerRef.current)
    if (disclosureWrapRef.current) ro.observe(disclosureWrapRef.current)
    if (composerShellRef.current) ro.observe(composerShellRef.current)
    return () => ro.disconnect()
  }, [
    isUltraCompactKeyboard,
    mobileViewport.height,
    showComposerHelperRow,
    draft.length,
    detail,
    detectUserScrolledUp,
    reconcileLiveScrollState,
    syncScrollMetrics,
  ])

  const detailMessageCount = detail?.messages.length ?? 0
  const latestDetailMessageId = detail ? maxMessageIdOf(detail.messages) : 0
  const initialScrollScopeKey =
    detail && conversationNo && detail.conversationNo === conversationNo
      ? `${currentSessionKey ?? 'guest'}:${conversationNo}`
      : null

  const hasRenderedMessageList = Boolean(detail && detail.messages.length > 0)

  // Zero-flash initial bottom positioning + continuous bottom-anchor stability across
  // incoming messages, image/product-card/banner height shifts, landscape/desktop outer scroll (R2-03),
  // and keyboard open/close (including R7-03 stepped close). Immediately yields on inner or outer scroll-up.
  useLayoutEffect(() => {
    if (prevViewportLockedRef.current !== isViewportLocked) {
      prevViewportLockedRef.current = isViewportLocked
      // R3-01 + R4-02: resample outer scroll metrics ONLY across actual `overflow: hidden`
      // viewport-lock transitions (never on pinch-zoom toggles where `window.scrollY` stays
      // continuous), and NEVER overwrite `outerAnchoredRef.current`.
      lastOuterMetricsRef.current = EMPTY_SCROLL_METRICS
    }

    const el = isUltraCompactKeyboard ? panelRef.current : scrollRef.current
    if (!el) return

    if (threadRoRef.current) {
      for (const target of [el, messageListContentRef.current, isUltraCompactKeyboard ? scrollRef.current : null]) {
        if (target && !threadObservedTargetsRef.current.has(target)) {
          threadObservedTargetsRef.current.add(target)
          threadObservedSizesRef.current.set(target, measureObservedBox(target))
          threadRoRef.current.observe(target)
        }
      }
    }

    if (initialScrollScopeKey && detailMessageCount > 0 && initialScrolledScopeRef.current !== initialScrollScopeKey) {
      initialScrolledScopeRef.current = initialScrollScopeKey
      wasAtBottomRef.current = true
      outerAnchoredRef.current = true
      savedScrollRatioRef.current = 1
      el.scrollTop = el.scrollHeight
      syncScrollMetrics(el)
      alignPreSalesOuterIfAnchored('initial')
      checkReadVisibilityRef.current()
    } else if (wasAtBottomRef.current) {
      pinActiveContainerIfAnchored()
    }
  }, [
    initialScrollScopeKey,
    detailMessageCount,
    latestDetailMessageId,
    localOutgoing?.clientId,
    localOutgoing?.status,
    mobileImmersive,
    keyboardOpen,
    isViewportLocked,
    canAlignOuter,
    isUltraCompactKeyboard,
    mobileViewport.height,
    isProductExpanded,
    hasInlineProductBar,
    showSwitchProductCard,
    ultraStickyMode,
    alignPreSalesOuterIfAnchored,
    pinActiveContainerIfAnchored,
    syncScrollMetrics,
  ])

  // Persistent ResizeObserver + outer scroll/resize intent listeners (not torn down on each new message,
  // and skips initial ResizeObserver `.observe()` replay so outer scroll-up is never overridden, R2-01).
  useLayoutEffect(() => {
    const el = isUltraCompactKeyboard ? panelRef.current : scrollRef.current
    if (!el) return

    let outerScrollTarget: Window | HTMLElement | null = null
    let managedOuterEl: HTMLElement | null = null
    let prevOuterOverflowAnchor = ''
    let onOuterScroll: (() => void) | null = null
    let onOuterResize: (() => void) | null = null
    let outerResizeRaf: number | null = null
    const vv = typeof window !== 'undefined' ? window.visualViewport : null

    if (canTrackOuterScroll) {
      const outerEl = findScrollableOuterAncestor(el)
      if (outerEl) {
        managedOuterEl = outerEl
        prevOuterOverflowAnchor = outerEl.style.overflowAnchor
        outerEl.style.overflowAnchor = 'none'
        const isDocScroll = isDocumentScrollElement(outerEl)
        if (lastOuterMetricsRef.current.el !== outerEl) {
          lastOuterMetricsRef.current = readOuterScrollMetrics(outerEl, isDocScroll)
        }
        onOuterScroll = () => {
          const liveInner = getActiveScrollContainer()
          if (!liveInner) return
          reconcileOuterScrollIntent(
            outerEl,
            isDocScroll,
            liveInner,
            messageListContentRef.current,
            outerAnchoredRef,
            lastOuterMetricsRef,
          )
        }
        outerScrollTarget = isDocScroll ? (typeof window !== 'undefined' ? window : null) : outerEl
        outerScrollTarget?.addEventListener('scroll', onOuterScroll, { passive: true })
      }
      onOuterResize = () => {
        pinActiveContainerIfAnchored()
        if (typeof requestAnimationFrame !== 'undefined') {
          if (outerResizeRaf !== null) cancelAnimationFrame(outerResizeRaf)
          outerResizeRaf = requestAnimationFrame(() => {
            outerResizeRaf = null
            if (!mountedRef.current) return
            pinActiveContainerIfAnchored()
          })
        }
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onOuterResize, { passive: true })
        vv?.addEventListener('resize', onOuterResize)
      }
    }

    let ro: ResizeObserver | null = null
    const observedSizes = new WeakMap<Element, { width: number; height: number }>()
    const observedTargets = new WeakSet<Element>()
    threadObservedSizesRef.current = observedSizes
    threadObservedTargetsRef.current = observedTargets
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        if (!Array.isArray(entries)) {
          pinActiveContainerIfAnchored()
          return
        }
        let anyChanged = false
        for (const entry of entries) {
          const target = entry.target
          const nextSize = measureObservedBox(target, entry)
          const prevSize = observedSizes.get(target)
          observedSizes.set(target, nextSize)
          if (!prevSize) continue
          if (Math.abs(nextSize.width - prevSize.width) > 0.1 || Math.abs(nextSize.height - prevSize.height) > 0.1) {
            anyChanged = true
          }
        }
        // R3-04: also detect inner scroll-geometry growth that happened before the first RO delivery.
        const liveEl = getActiveScrollContainer()
        const prevInner = lastScrollMetricsRef.current
        if (
          !anyChanged
          && liveEl
          && prevInner.el === liveEl
          && (
            Math.abs(liveEl.scrollHeight - prevInner.scrollHeight) > 0.5
            || Math.abs(liveEl.clientHeight - prevInner.clientHeight) > 0.5
          )
        ) {
          anyChanged = true
        }
        if (anyChanged) {
          pinActiveContainerIfAnchored()
        }
      })
      threadRoRef.current = ro
      // R3-03 + R3-04: seed baseline sizes synchronously before .observe() and, in unlocked
      // document-scroll layouts, also observe document.body / #root so delayed banners above
      // `<main>` (e.g. AnnouncementBanner) keep the latest message on-screen while anchored.
      const outerFlowTargets: Array<Element | null> = canTrackOuterScroll && typeof document !== 'undefined'
        ? [document.body, document.getElementById('root')]
        : []
      for (const target of [
        el,
        messageListContentRef.current,
        isUltraCompactKeyboard ? scrollRef.current : null,
        ...outerFlowTargets,
      ]) {
        if (target && !observedTargets.has(target)) {
          observedTargets.add(target)
          observedSizes.set(target, measureObservedBox(target))
          ro.observe(target)
        }
      }
    }

    return () => {
      if (outerResizeRaf !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(outerResizeRaf)
      }
      if (managedOuterEl) {
        managedOuterEl.style.overflowAnchor = prevOuterOverflowAnchor
      }
      if (outerScrollTarget && onOuterScroll) {
        outerScrollTarget.removeEventListener('scroll', onOuterScroll)
      }
      if (onOuterResize && typeof window !== 'undefined') {
        window.removeEventListener('resize', onOuterResize)
        vv?.removeEventListener('resize', onOuterResize)
      }
      ro?.disconnect()
      if (threadRoRef.current === ro) {
        threadRoRef.current = null
      }
    }
  }, [
    initialScrollScopeKey,
    hasRenderedMessageList,
    isUltraCompactKeyboard,
    canTrackOuterScroll,
    getActiveScrollContainer,
    pinActiveContainerIfAnchored,
  ])

  const recordActiveScrollPosition = useCallback(() => {
    const el = getActiveScrollContainer()
    if (!el) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const distanceFromBottom = maxScroll - el.scrollTop
    const prev = lastScrollMetricsRef.current
    const expectedMinScrollTop = prev.el === el
      ? getExpectedMinScrollTop(prev, el.scrollHeight, el.clientHeight)
      : el.scrollTop
    const movedUp = prev.el === el && el.scrollTop < expectedMinScrollTop - 1

    if (distanceFromBottom <= AUTO_FOLLOW_BOTTOM_TOLERANCE_PX) {
      wasAtBottomRef.current = true
    } else if (movedUp) {
      wasAtBottomRef.current = false
    } else {
      const layoutChanged =
        prev.el === el
        && (
          Math.abs(el.scrollHeight - prev.scrollHeight) > 1
          || Math.abs(el.clientHeight - prev.clientHeight) > 1
        )
      if (!wasAtBottomRef.current || !layoutChanged) {
        wasAtBottomRef.current = false
      }
    }
    savedScrollRatioRef.current = maxScroll > 0 ? el.scrollTop / maxScroll : null
    syncScrollMetrics(el)
  }, [getActiveScrollContainer, syncScrollMetrics])

  const flushScrollThreadToBottom = useCallback(() => {
    if (!mountedRef.current) return
    const el = getActiveScrollContainer()
    if (!el) return
    el.scrollTop = el.scrollHeight
    wasAtBottomRef.current = true
    outerAnchoredRef.current = true
    savedScrollRatioRef.current = 1
    syncScrollMetrics(el)
    alignPreSalesOuterIfAnchored('explicit_send')
    checkReadVisibilityRef.current()
  }, [alignPreSalesOuterIfAnchored, getActiveScrollContainer, syncScrollMetrics])

  const scrollThreadToBottom = useCallback(() => {
    pendingScrollToBottomRef.current = true
    wasAtBottomRef.current = true
    savedScrollRatioRef.current = 1
    requestAnimationFrame(() => {
      flushScrollThreadToBottom()
      // R5-02: sync one frame later using live getActiveScrollContainer() so layout mode
      // transitions triggered alongside send (e.g. draft cleared releasing compactKeyboardFallback)
      // scroll the new active container (scrollRef) instead of the stale panelRef.
      requestAnimationFrame(() => {
        if (!pendingScrollToBottomRef.current) return
        pendingScrollToBottomRef.current = false
        flushScrollThreadToBottom()
      })
    })
  }, [flushScrollThreadToBottom])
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

  async function handleSend(overrideBody?: string) {
    const sourceText = overrideBody !== undefined ? overrideBody : draft
    const body = sourceText.trim()
    if (!body || sending || sendingRef.current) return
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const targetNo = conversationNo
    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && activeConvNoRef.current === targetNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      && !isWorkspaceRevoked(reqSessionKey)
    const isAuthoritativelyClosed = () =>
      Boolean(targetNo && detailRef.current?.conversationNo === targetNo && detailRef.current.status === 'closed')
    const clearDraftIfMatching = (sentBody: string) => {
      if (draftRef.current.trim() === sentBody) {
        lastAppliedPromptRef.current = null
        setDraft('')
      }
    }

    if (isAuthoritativelyClosed()) {
      pendingUnknownSendRef.current = null
      sendIntent.current.reset()
      setLocalOutgoing(null)
      showToast('该售前会话已关闭，无法继续发送消息', 'error')
      return
    }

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

    const localPriorMaxMessageId = matchingPending
      ? matchingPending.priorMaxMessageId
      : (detailRef.current ? maxMessageIdOf(detailRef.current.messages) : 0)
    const localContextProductId = matchingPending
      ? matchingPending.contextProductIdSnapshot
      : currentContextProductId

    const mergeAttemptedVersions = (
      base: Array<string | undefined>,
      extra?: Array<string | undefined>,
    ): Array<string | undefined> => {
      let acc = [...base]
      if (extra) {
        for (const v of extra) acc = addAttemptedDisclosure(acc, v)
      }
      return acc
    }

    const beginLocalSending = (attemptedVersions: Array<string | undefined>): string | null => {
      if (isAuthoritativelyClosed()) {
        setLocalOutgoing(null)
        return null
      }
      const nextClientId = `local-${++localSendSeqRef.current}`
      const nextCreatedAt = new Date().toISOString()
      let resolvedClientId = nextClientId
      let resolvedCreatedAt = nextCreatedAt
      setLocalOutgoing((prev) => {
        if (prev && prev.body === body) {
          resolvedClientId = prev.clientId
          resolvedCreatedAt = prev.createdAt
        }
        return {
          clientId: resolvedClientId,
          body,
          createdAt: resolvedCreatedAt,
          status: 'sending',
          priorMaxMessageId: localPriorMaxMessageId,
          contextProductIdSnapshot: localContextProductId,
          attemptedDisclosureVersions: mergeAttemptedVersions(
            prev && prev.body === body ? prev.attemptedDisclosureVersions : [],
            attemptedVersions,
          ),
        }
      })
      scrollThreadToBottom()
      return targetNo ? `presales-local:${targetNo}:${resolvedClientId}:${resolvedCreatedAt}` : null
    }
    const markLocalUncertain = (
      errorMessage?: string,
      authoritativeAttemptedVersions?: Array<string | undefined>,
    ) => {
      if (isAuthoritativelyClosed()) {
        setLocalOutgoing(null)
        return
      }
      setLocalOutgoing((prev) => ({
        clientId: prev && prev.body === body ? prev.clientId : `local-${++localSendSeqRef.current}`,
        body,
        createdAt: prev && prev.body === body ? prev.createdAt : new Date().toISOString(),
        status: 'uncertain',
        errorMessage,
        priorMaxMessageId: localPriorMaxMessageId,
        contextProductIdSnapshot: localContextProductId,
        // R2-02: replace with authoritative attemptedDisclosureVersions from nextPending/matchingPending
        // instead of merging prior `sending` attempts so deterministic 429 rejections never pollute dedupe.
        attemptedDisclosureVersions: authoritativeAttemptedVersions
          ? [...authoritativeAttemptedVersions]
          : matchingPending
            ? [...matchingPending.attemptedDisclosureVersions]
            : prev && prev.body === body
              ? [...prev.attemptedDisclosureVersions]
              : [],
      }))
    }
    const markLocalFailed = (errorMessage?: string) => {
      if (isAuthoritativelyClosed()) {
        setLocalOutgoing(null)
        return
      }
      setLocalOutgoing((prev) => ({
        clientId: prev && prev.body === body ? prev.clientId : `local-${++localSendSeqRef.current}`,
        body,
        createdAt: prev && prev.body === body ? prev.createdAt : new Date().toISOString(),
        status: 'failed',
        errorMessage,
        priorMaxMessageId: localPriorMaxMessageId,
        contextProductIdSnapshot: localContextProductId,
        attemptedDisclosureVersions: prev && prev.body === body ? prev.attemptedDisclosureVersions : [],
      }))
    }

    const reconcilePendingSend = async (
      pendingSend: PendingUnknownSend,
    ): Promise<
      | { outcome: 'committed' }
      | { outcome: 'closed' }
      | { outcome: 'revoked' }
      | { outcome: 'unavailable' }
      | { outcome: 'existing_mismatch' }
      | { outcome: 'stale' }
      | { outcome: 'ai_status'; aiDisclosureActive: boolean; commitSeq: number; invalidationGen: number; fetchSeq: number }
      | { outcome: 'failed' }
    > => {
      try {
        if (pendingSend.op === 'message' && pendingSend.conversationNo) {
          const reconcileFetchSeq = ++fetchSeqRef.current
          const reconcileSyncStartSeq = allocateSyncSeq()
          const invalidationGenBefore = invalidationGenRef.current
          const latest = await getBuyerPreSales(pendingSend.conversationNo)
          if (!owns()) return { outcome: 'failed' }

          // P1-R5-02 + P1-R6-03/04 + P1-R7-02: ALWAYS monotonically commit messages and terminal `closed`
          // via unified `fetchStartSeq` (preserving newer headers if a later-started sync already
          // committed), then evaluate every gate against the merged authoritative snapshot and
          // realtime invalidation generation.
          const hadNewerLocalState = commitDetailSnapshot(pendingSend.conversationNo, reqSessionKey, latest, {
            fetchStartSeq: reconcileFetchSeq,
            workspaceSyncStartSeq: reconcileSyncStartSeq,
          })
          const authoritative = detailRef.current ?? latest
          const commitSeqAfterReconcile = detailCommitSeqRef.current
          const newerFetchOrInvalidation =
            fetchSeqRef.current > reconcileFetchSeq
            || invalidationGenRef.current !== invalidationGenBefore

          if (authoritative.messages.some((m) => matchesPendingBuyerMessage(m, pendingSend))) {
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            setLocalOutgoing(null)
            clearDraftIfMatching(body)
            showToast('上一条消息已发送', 'info')
            void refreshSupportUnread()
            return { outcome: 'committed' }
          }
          if (authoritative.status === 'closed') {
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            setLocalOutgoing(null)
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
            const preservedDraft = draftRef.current.trim() === body ? '' : draftRef.current
            pendingUnknownSendRef.current = null
            sendIntent.current.reset()
            setLocalOutgoing(null)
            clearDraftIfMatching(body)
            setDetailState({ conversationNo: existing.conversationNo, sessionKey: reqSessionKey, detail: existing })
            if (preservedDraft) {
              onConversationCreated?.(existing, preservedDraft)
            } else {
              onConversationCreated?.(existing)
            }
            showToast('上一条咨询已发送', 'info')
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
      } catch (err) {
        // P1-R2-03: For an existing conversation's reconciliation GET, route 401 / permission 403 / 404
        // into unified fatal eviction (clearing chat, drawer, local uncertain bubble, and left-rail row)
        // while keeping network / 5xx / EMAIL_VERIFICATION_REQUIRED on idempotent reconciliation retry.
        if (pendingSend.op === 'message' && pendingSend.conversationNo) {
          if (!owns()) {
            notifyLatePreSalesRevocation(pendingSend.conversationNo, reqSessionKey, err, {
              allowEmailVerification: true,
            })
            return { outcome: 'failed' }
          }
          const errStatus = (err as { response?: { status?: number } })?.response?.status
          const errCode = getApiErrorCode(err)
          if (
            errStatus === 401
            || errStatus === 404
            || (errStatus === 403 && errCode !== 'EMAIL_VERIFICATION_REQUIRED')
          ) {
            evictFatal(
              pendingSend.conversationNo,
              reqSessionKey,
              getApiErrorMessage(err, errStatus === 404 ? '售前会话不存在或无权查看' : '无权查看该售前会话'),
              { status: errStatus },
            )
            return { outcome: 'revoked' }
          }
        }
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
        beginLocalSending(matchingPending.attemptedDisclosureVersions)
        let rec: Awaited<ReturnType<typeof reconcilePendingSend>>
        try {
          rec = await reconcilePendingSend(matchingPending)
        } finally {
          if (owns()) reconcilingRef.current = false
        }
        if (!owns()) {
          return
        }
        if (isAuthoritativelyClosed()) {
          pendingUnknownSendRef.current = null
          sendIntent.current.reset()
          setLocalOutgoing(null)
          sendingRef.current = false
          setSending(false)
          return
        }
        if (rec.outcome === 'committed' || rec.outcome === 'closed' || rec.outcome === 'revoked') {
          sendingRef.current = false
          setSending(false)
          return
        }
        if (rec.outcome === 'failed') {
          // P2-R4-01 + P1-R10-01: keep draft, K1, and re-probe gate without POSTing when reconciliation failed.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          markLocalUncertain('暂无法核对发送结果')
          showToast('暂无法核对上一条发送结果，请稍后重试', 'error')
          return
        }
        if (rec.outcome === 'unavailable') {
          // P2-R4-01 + P1-R8-01: keep draft & K1 and require re-verification even if banner becomes visible.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          markLocalUncertain('当前售前咨询资格不可用')
          showToast('当前售前咨询资格不可用，请刷新页面重新确认后再试', 'error')
          return
        }
        if (rec.outcome === 'existing_mismatch') {
          // P1-R7-03 + P1-R8-01: keep draft & K1 and require re-verification even if banner becomes visible.
          matchingPending.requiresReconcileBeforeReplay = true
          sendingRef.current = false
          setSending(false)
          markLocalUncertain('当前店铺已有进行中的售前会话')
          showToast('当前店铺已有进行中的售前会话，请先处理该会话或刷新页面确认', 'info')
          return
        }
        if (rec.outcome === 'stale') {
          // P1-R5-02 + P1-R6-04 + P1-R7-02: reconciliation snapshot was superseded by a newer
          // realtime invalidation/update; keep draft & K1 intact rather than POSTing on stale data.
          sendingRef.current = false
          setSending(false)
          markLocalUncertain('会话状态已更新，请重试核对')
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
              setLocalOutgoing(null)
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
              markLocalUncertain('会话状态已更新，请重试核对')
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
            markLocalUncertain('请查看顶部 AI 告知后重试核对')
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
                setLocalOutgoing(null)
                sendingRef.current = false
                setSending(false)
                showToast('该售前会话已关闭，无法继续发送消息', 'error')
                return
              }
              if (resolveSubmittedAiDisclosureVersion(liveDetail.aiEnabled, liveDetail.aiDisclosureVersion ?? null)) {
                sendingRef.current = false
                setSending(false)
                markLocalUncertain('请查看顶部 AI 告知后重试核对')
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
              markLocalUncertain('会话状态已更新，请重试核对')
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

    const priorMaxMessageId = localPriorMaxMessageId
    let activeKey = replayIdempotencyKey ?? ''

    if (isAuthoritativelyClosed()) {
      pendingUnknownSendRef.current = null
      sendIntent.current.reset()
      setLocalOutgoing(null)
      sendingRef.current = false
      setSending(false)
      return
    }

    sendingRef.current = true
    setSending(true)
    const sendOptClientId = beginLocalSending(
      addAttemptedDisclosure(
        matchingPending?.attemptedDisclosureVersions ?? [],
        effectiveDisclosureForSend,
      ),
    )
    try {
      if (!targetNo) {
        if (!merchantId && !effectiveCreateProductId) {
          setLocalOutgoing(null)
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
        const preservedDraft = draftRef.current.trim() === body ? '' : draftRef.current
        pendingUnknownSendRef.current = null
        sendIntent.current.reset()
        setLocalOutgoing(null)
        clearDraftIfMatching(body)
        setDetailState({ conversationNo: created.conversationNo, sessionKey: reqSessionKey, detail: created })
        if (preservedDraft) {
          onConversationCreated?.(created, preservedDraft)
        } else {
          onConversationCreated?.(created)
        }
        void refreshSupportUnread()
        onThreadActivity?.()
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
        const sendSyncStartSeq = allocateSyncSeq()
        const updated = await sendBuyerPreSalesMessage(
          targetNo,
          {
            body,
            ...(effectiveDisclosureForSend !== undefined ? { aiDisclosureVersion: effectiveDisclosureForSend } : {}),
          },
          key,
        )
        const stillSameSession =
          getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
          && !isWorkspaceRevoked(reqSessionKey)
        if (!owns()) {
          // F5: after switching A -> B, a 2xx response for A in the same non-revoked login session
          // MUST still clear its own `sendOptClientId`, project the confirmed authoritative message
          // & business metadata onto A's inbox row (unless A was revoked in workspace), and notify
          // list/unread sync so A never stalls on pre-send text when SSE/list refresh is unavailable.
          if (stillSameSession) {
            const commitSeq = allocateSyncSeq()
            const latestMsg = updated.messages.length > 0 ? updated.messages[updated.messages.length - 1] : null
            const latestPreview = latestMsg
              ? {
                  id: latestMsg.id,
                  kind: latestMsg.kind,
                  author: latestMsg.author,
                  senderType: latestMsg.senderType,
                  preview: latestMsg.kind === 'product_card'
                    ? `[商品] ${latestMsg.contextProduct?.name ?? latestMsg.body}`
                    : formatOptimisticPreviewText(latestMsg.body, 0),
                  hasAttachments: false as const,
                  createdAt: latestMsg.createdAt,
                }
              : null
            publishThreadProjection(`/pre-sales/${targetNo}`, reqSessionKey, {
              ...(sendOptClientId ? { clearOptimisticClientId: sendOptClientId } : {}),
              ...(latestPreview
                ? {
                    authoritativeMessage: {
                      messageId: latestPreview.id,
                      lastMessage: latestPreview,
                      activityAt: updated.lastVisibleActivityAt ?? updated.lastActivityAt,
                      seq: commitSeq,
                    },
                  }
                : {}),
              businessMeta: {
                seq: commitSeq,
                isMutationCommit: true,
                status: updated.status,
                receptionStatus: updated.receptionStatus,
                closedAt: updated.closedAt,
                graceCloseAt: updated.graceCloseAt,
              },
            })
            void refreshSupportUnread()
            onThreadActivityRef.current?.()
          }
          return
        }
        pendingUnknownSendRef.current = null
        sendIntent.current.reset()
        setLocalOutgoing(null)
        if (sendOptClientId) {
          publishThreadProjection(`/pre-sales/${targetNo}`, reqSessionKey, {
            clearOptimisticClientId: sendOptClientId,
          })
        }
        clearDraftIfMatching(body)
        const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, {
          fetchStartSeq: sendFetchSeq,
          workspaceSyncStartSeq: sendSyncStartSeq,
          isMutationCommit: true,
        })
        if (hadNewer) triggerIncrementalSync()
        scrollThreadToBottom()
        void refreshSupportUnread()
        onThreadActivity?.()
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if (!owns()) {
        const stillSameSession =
          getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
          && !isWorkspaceRevoked(reqSessionKey)
        if (targetNo && stillSameSession) {
          if (sendOptClientId) {
            publishThreadProjection(`/pre-sales/${targetNo}`, reqSessionKey, {
              clearOptimisticClientId: sendOptClientId,
            })
          }
          notifyLatePreSalesRevocation(targetNo, reqSessionKey, err, {
            allowEmailVerification: true,
            fallbackMessage: '无法发送消息',
          })
        }
        return
      }
      // R2-04: always handle fatal auth/404 eviction BEFORE checking authoritative closed state
      // so a late 404/403/401 is never swallowed by a concurrent realtime `closed` transition.
      if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
        evictFatal(targetNo, reqSessionKey, getApiErrorMessage(err, '无法发送消息'), { status })
        return
      }
      if (isAuthoritativelyClosed()) {
        pendingUnknownSendRef.current = null
        sendIntent.current.reset()
        setLocalOutgoing(null)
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
        if (isAuthoritativelyClosed()) {
          pendingUnknownSendRef.current = null
          sendIntent.current.reset()
          setLocalOutgoing(null)
          return
        }
        if (rec.outcome === 'committed' || rec.outcome === 'closed' || rec.outcome === 'revoked') return
        if (rec.outcome === 'unavailable') {
          markLocalUncertain('当前售前咨询资格不可用', nextPending.attemptedDisclosureVersions)
          showToast('当前售前咨询资格不可用，请刷新页面重新确认后再试', 'error')
          return
        }
        if (rec.outcome === 'existing_mismatch') {
          markLocalUncertain('当前店铺已有进行中的售前会话', nextPending.attemptedDisclosureVersions)
          showToast('当前店铺已有进行中的售前会话，请先处理该会话或刷新页面确认', 'info')
          return
        }
        markLocalUncertain('发送结果存在冲突，请重试核对', nextPending.attemptedDisclosureVersions)
        showToast('上一条发送结果存在冲突（可能已发送），请核对上方消息记录后再操作', 'info')
        return
      }

      const errorMessage = getApiErrorMessage(err, '发送失败，请稍后重试')
      if (nextPending) {
        // P1-R3-01 + P2-R3-01: keep original pending intent (key & priorMaxMessageId) across
        // 429 / 408 / 5xx / network retries so no subsequent retry can silently rotate the key.
        pendingUnknownSendRef.current = nextPending
        markLocalUncertain(errorMessage, nextPending.attemptedDisclosureVersions)
      } else if (status !== undefined && status >= 400 && status < 500) {
        pendingUnknownSendRef.current = null
        markLocalFailed(errorMessage)
      } else {
        markLocalFailed(errorMessage)
      }
      showToast(errorMessage, 'error')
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
      && !isWorkspaceRevoked(reqSessionKey)

    setSwitchingProduct(true)
    try {
      const key = switchIntent.current.for({ visitGen: reqVisitGen, conversationNo: targetNo, productId: targetProductId })
      const switchFetchSeq = ++fetchSeqRef.current
      const switchSyncStartSeq = allocateSyncSeq()
      const updated = await switchPreSalesContextProduct(targetNo, targetProductId, key)
      if (!owns()) return
      switchIntent.current.reset()
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, {
        fetchStartSeq: switchFetchSeq,
        workspaceSyncStartSeq: switchSyncStartSeq,
        isMutationCommit: true,
      })
      if (hadNewer) triggerIncrementalSync()
      onThreadActivity?.()
      showToast('已切换当前咨询商品', 'success')
    } catch (err) {
      if (!owns()) {
        notifyLatePreSalesRevocation(targetNo, reqSessionKey, err, {
          allowEmailVerification: true,
          allowProductNotFound: true,
          fallbackMessage: '切换商品失败，请稍后重试',
        })
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      const message = getApiErrorMessage(err, '切换商品失败，请稍后重试')
      if (status === 401 || (status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED')) {
        evictFatal(targetNo, reqSessionKey, message, { status })
        return
      }
      if (status === 404) {
        // P1-02: Distinguish target-product 404 (keep conversation & re-verify live detail) from
        // conversation 404 (evict immediately across center pane, drawer, and left rail).
        if (code === 'PRODUCT_NOT_FOUND' || /商品/.test(message)) {
          showToast(message, 'error')
          void loadDetail({ background: true })
          return
        }
        evictFatal(targetNo, reqSessionKey, getApiErrorMessage(err, '售前会话不存在或无权查看'), { status })
        return
      }
      showToast(message, 'error')
    } finally {
      if (owns()) setSwitchingProduct(false)
    }
  }, [candidateProduct, switchingProduct, allocateSyncSeq, commitDetailSnapshot, evictFatal, isWorkspaceRevoked, loadDetail, notifyLatePreSalesRevocation, triggerIncrementalSync, onThreadActivity, showToast])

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
      && !isWorkspaceRevoked(reqSessionKey)

    setHandoffBusy(true)
    try {
      const handoffFetchSeq = ++fetchSeqRef.current
      const handoffSyncStartSeq = allocateSyncSeq()
      const updated = await handoffBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, {
        fetchStartSeq: handoffFetchSeq,
        workspaceSyncStartSeq: handoffSyncStartSeq,
        isMutationCommit: true,
      })
      if (hadNewer) triggerIncrementalSync()
      onThreadActivity?.()
      showToast(updated.handoffApplied === false ? '当前已由人工客服接待或排队中' : '已转人工客服，请稍候', 'info')
    } catch (err) {
      if (!owns()) {
        notifyLatePreSalesRevocation(targetNo, reqSessionKey, err, {
          allowEmailVerification: true,
        })
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
        evictFatal(
          targetNo,
          reqSessionKey,
          getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权操作该售前会话'),
          { status },
        )
        return
      }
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
      && !isWorkspaceRevoked(reqSessionKey)

    setCloseBusy(true)
    setCloseOpen(false)
    try {
      const closeFetchSeq = ++fetchSeqRef.current
      const closeSyncStartSeq = allocateSyncSeq()
      const updated = await closeBuyerPreSales(targetNo)
      if (!owns()) return
      const hadNewer = commitDetailSnapshot(targetNo, reqSessionKey, updated, {
        fetchStartSeq: closeFetchSeq,
        workspaceSyncStartSeq: closeSyncStartSeq,
        isMutationCommit: true,
      })
      if (hadNewer) triggerIncrementalSync()
      onThreadActivity?.()
      showToast('售前咨询已关闭', 'success')
    } catch (err) {
      if (!owns()) {
        notifyLatePreSalesRevocation(targetNo, reqSessionKey, err, {
          allowEmailVerification: true,
        })
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
        evictFatal(
          targetNo,
          reqSessionKey,
          getApiErrorMessage(err, status === 404 ? '售前会话不存在或无权查看' : '无权操作该售前会话'),
          { status },
        )
        return
      }
      showToast(getApiErrorMessage(err, '关闭失败'), 'error')
    } finally {
      if (owns()) setCloseBusy(false)
    }
  }

  const messageTimeDividers = useMemo(
    () => (detail ? computeChatTimeDividers(detail.messages, (m) => m.createdAt) : []),
    [detail],
  )

  if (activeError) {
    return (
      <div className={`flex flex-col flex-1 h-full ${panelMinHeightClass} bg-[var(--color-surface)]`} data-testid="presales-chat-error">
        {mobileImmersive && (
          <header
            className="shrink-0 flex items-center gap-2 px-2.5 py-2.5 min-h-[56px] border-b border-[var(--color-border)] bg-[var(--color-surface)]"
            style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
          >
            <SupportBackLink
              backTarget={resolvedBackTarget}
              aria-label={resolvedBackTarget.returnLabel}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2 rounded-lg text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{resolvedBackTarget.returnLabel}</span>
            </SupportBackLink>
          </header>
        )}
        <div className="p-5 flex-1 flex flex-col items-center justify-center gap-3">
          <ErrorState
            title="无法打开售前咨询"
            description={activeError.message}
            onRetry={activeError.fatal ? undefined : () => void loadDetail()}
          />
          {activeError.fatal && mobileImmersive && (
            <SupportBackLink
              backTarget={{ returnTo: '/support?tab=pre-sales', canPopBack: false }}
              forceReplace
              className="btn-secondary btn-sm"
            >
              返回我的咨询
            </SupportBackLink>
          )}
        </div>
      </div>
    )
  }

  if (conversationNo && !detail) {
    return (
      <div className={`flex flex-col flex-1 h-full ${panelMinHeightClass} bg-[var(--color-surface)]`} role="status" aria-label="正在加载售前咨询" data-testid="presales-chat-skeleton">
        {mobileImmersive && (
          <header
            className="shrink-0 flex items-center gap-2 px-2.5 py-2.5 min-h-[56px] border-b border-[var(--color-border)] bg-[var(--color-surface)]"
            style={{ paddingTop: 'calc(0.625rem + var(--safe-top))' }}
          >
            <SupportBackLink
              backTarget={resolvedBackTarget}
              aria-label={resolvedBackTarget.returnLabel}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2 rounded-lg text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]"
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{resolvedBackTarget.returnLabel}</span>
            </SupportBackLink>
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

  const showQuickPromptsBar = Boolean(
    !isClosed
    && (Boolean(detail) || (canStart && !requiresEmailVerification))
    && !(mobileImmersive && keyboardOpen),
  )
  const serviceHoursDisplay = effectiveServiceHoursText || '店铺暂未填写营业时间'
  const showLocalOutgoing = Boolean(
    !isClosed
    && localOutgoing
    && !(
      detail
      && localOutgoing.status === 'sending'
      && detail.messages.some((m) => matchesLocalOutgoingMessage(m, localOutgoing))
    ),
  )
  const lastServerDividerAnchorIso = (() => {
    if (!detail || detail.messages.length === 0) return null
    for (let i = messageTimeDividers.length - 1; i >= 0; i -= 1) {
      if (messageTimeDividers[i] !== null) return detail.messages[i].createdAt
    }
    return detail.messages[0].createdAt
  })()
  const showLocalOutgoingDivider = Boolean(
    showLocalOutgoing
    && localOutgoing
    && shouldShowChatTimeDivider(lastServerDividerAnchorIso, localOutgoing.createdAt),
  )

  const handleCollapseProductBar = () => {
    if (keyboardOpen) {
      setExpandedProductInKeyboard(false)
    } else {
      setManualProductCollapsed(true)
    }
  }
  const handleExpandProductBar = () => {
    setManualProductCollapsed(false)
    setExpandedProductInKeyboard(true)
  }

  const renderLocalOutgoingItem = (includeDivider: boolean) => {
    if (!showLocalOutgoing || !localOutgoing) return null
    const dividerLabel = includeDivider ? formatChatDividerTime(localOutgoing.createdAt) : null
    return (
      <Fragment key={localOutgoing.clientId}>
        {dividerLabel && (
          <li className={CHAT_TIME_DIVIDER_CLASS} data-testid="chat-time-divider">
            <time dateTime={localOutgoing.createdAt}>{dividerLabel}</time>
          </li>
        )}
        <li
          className={`flex flex-col gap-1 ${
            mobileImmersive ? 'max-w-[88%]' : 'max-w-[82%]'
          } self-end items-end`}
          data-testid="presales-local-outgoing-message"
          data-send-status={localOutgoing.status}
        >
          <span className="sr-only">我发送的消息</span>
          <div
            className={`${CHAT_BUBBLE_BASE_CLASS} ${CHAT_BUBBLE_MINE_CLASS} ${
              mobileImmersive ? 'text-[15px] leading-[22px]' : 'text-sm leading-relaxed'
            }`}
          >
            {localOutgoing.body}
          </div>
          <div className="inline-flex flex-wrap items-center justify-end gap-2 text-[11px] leading-4">
            {localOutgoing.status === 'sending' ? (
              <span
                className={`inline-flex items-center gap-1 ${CHAT_MUTED_TEXT_CLASS}`}
                role="status"
                data-testid="presales-local-send-status"
              >
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                发送中…
              </span>
            ) : localOutgoing.status === 'uncertain' ? (
              <>
                <span
                  className="inline-flex items-center gap-1 font-medium text-[var(--color-warning-text)]"
                  role="status"
                  data-testid="presales-local-send-status"
                >
                  <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  待确认·重试核对
                </span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(localOutgoing.body)}
                  className={`inline-flex items-center gap-0.5 font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline cursor-pointer disabled:opacity-50`}
                  data-testid="presales-local-send-retry"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  重试核对
                </button>
              </>
            ) : (
              <>
                <span
                  className="inline-flex items-center gap-1 font-medium text-[var(--color-danger-text)]"
                  role="alert"
                  data-testid="presales-local-send-status"
                >
                  <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  发送失败
                </span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(localOutgoing.body)}
                  className={`inline-flex items-center gap-0.5 font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline cursor-pointer disabled:opacity-50`}
                  data-testid="presales-local-send-retry"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  {draft.trim() && draft.trim() !== localOutgoing.body ? '重试原文' : '重试'}
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setLocalOutgoing(null)}
                  className="text-[var(--color-text)] hover:underline underline-offset-2 cursor-pointer disabled:opacity-50"
                  data-testid="presales-local-send-dismiss"
                >
                  取消
                </button>
              </>
            )}
          </div>
        </li>
      </Fragment>
    )
  }

  const renderSessionActionsMenu = (mode: 'mobile' | 'desktop') => (
    <div
      role="menu"
      aria-label="售前咨询设置与更多操作"
      className={`absolute right-0 ${
        mode === 'mobile' && isUltraCompactKeyboard ? 'top-8 p-1 overflow-y-auto' : 'top-10 p-1.5'
      } z-40 w-44 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg`}
      style={
        mode === 'mobile' && isUltraCompactKeyboard && mobileViewport.height !== null
          ? { maxHeight: `${Math.max(72, Math.floor(mobileViewport.height - 40))}px` }
          : undefined
      }
      data-testid="presales-more-menu"
    >
      {effectiveMerchantId != null && (
        <Link
          role="menuitem"
          to={`/shops/${effectiveMerchantId}`}
          onClick={() => setMenuOpen(false)}
          className={`flex items-center gap-2 rounded-lg px-3 ${
            mode === 'mobile' && isUltraCompactKeyboard ? 'py-1.5' : 'py-2.5'
          } text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]`}
          data-testid="presales-menu-enter-shop"
        >
          <Store className={`w-4 h-4 ${CHAT_MUTED_TEXT_CLASS}`} aria-hidden="true" />
          进入店铺
        </Link>
      )}
      <button
        role="menuitem"
        type="button"
        onClick={() => {
          setMenuOpen(false)
          setServiceInfoOpen(true)
        }}
        className={`w-full flex items-center gap-2 rounded-lg px-3 ${
          mode === 'mobile' && isUltraCompactKeyboard ? 'py-1.5' : 'py-2.5'
        } text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-background)] cursor-pointer text-left`}
        data-testid="presales-menu-service-info"
      >
        <Settings2 className={`w-4 h-4 ${CHAT_MUTED_TEXT_CLASS}`} aria-hidden="true" />
        店铺服务说明
      </button>
      <Link
        role="menuitem"
        to="/support?tab=pre-sales"
        onClick={() => setMenuOpen(false)}
        className={`flex items-center gap-2 rounded-lg px-3 ${
          mode === 'mobile' && isUltraCompactKeyboard ? 'py-1.5' : 'py-2.5'
        } text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-background)]`}
      >
        <MessageSquare className={`w-4 h-4 ${CHAT_MUTED_TEXT_CLASS}`} aria-hidden="true" />
        全部我的咨询
      </Link>
      {detail && !isClosed && (
        <button
          role="menuitem"
          type="button"
          disabled={closeBusy}
          onClick={() => {
            setMenuOpen(false)
            setCloseOpen(true)
          }}
          className={`w-full flex items-center gap-2 rounded-lg px-3 ${
            mode === 'mobile' && isUltraCompactKeyboard ? 'py-1.5' : 'py-2.5'
          } text-xs font-semibold text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer text-left disabled:opacity-50`}
          data-testid={mode === 'mobile' ? 'presales-close-button' : 'presales-menu-close-button'}
        >
          <XCircle className="w-4 h-4" aria-hidden="true" />
          结束咨询
        </button>
      )}
    </div>
  )

  return (
    <div
      ref={panelRef}
      className={`flex flex-col flex-1 h-full ${panelMinHeightClass} bg-[var(--color-surface)]`}
      onScroll={isUltraCompactKeyboard ? () => {
        recordActiveScrollPosition()
        checkReadVisibilityRef.current()
      } : isWorkspaceHeightLocked ? () => {
        checkReadVisibilityRef.current()
      } : undefined}
      data-testid="presales-chat-panel"
      data-keyboard-open={keyboardOpen ? 'true' : 'false'}
      data-ultra-compact-keyboard={isUltraCompactKeyboard ? 'true' : 'false'}
      data-ultra-sticky-mode={effectiveUltraStickyMode}
    >
      {/* Sticky Top Chrome: AppBar + AI Disclosure / Grace Notice stay pinned together in full ultra-compact mode,
          or split via `contents` + flex order in extreme <~115px height so sticky disclosure stays at y=0
          and NEVER overlaps sticky composer even at scrollTop=0 (R4-01 / R6-01 / R7-01 / R7-02). */}
      <div
        ref={stickyTopRef}
        className={
          effectiveUltraStickyMode === 'disclosure-only' || isWorkspaceHeightLocked
            ? 'contents'
            : `shrink-0 bg-[var(--color-surface)] ${
                effectiveUltraStickyMode === 'full'
                  ? `sticky top-0 z-30 ${!(candidateDisclosureVersion || isGrace) ? 'border-b border-[var(--color-border)]' : ''}`
                  : isUltraCompactKeyboard && !(candidateDisclosureVersion || isGrace)
                    ? 'border-b border-[var(--color-border)]'
                    : ''
              }`
        }
        data-testid="presales-sticky-top"
      >
        {/* Header: Mobile immersive AppBar (<768px) vs Desktop/Tablet card header */}
        {mobileImmersive ? (
          <header
            ref={headerRef}
            className={`shrink-0 flex items-center justify-between gap-1.5 px-2 bg-[var(--color-surface)] ${
              effectiveUltraStickyMode === 'disclosure-only' ? 'order-2 ' : ''
            }${
              isUltraCompactKeyboard
                ? 'py-0 min-h-[30px]'
                : keyboardOpen
                  ? 'py-1 min-h-[44px]'
                  : 'py-1.5 min-h-[52px]'
            }`}
            style={{
              paddingTop: isUltraCompactKeyboard
                ? 'var(--safe-top)'
                : keyboardOpen
                  ? 'calc(0.25rem + var(--safe-top))'
                  : 'calc(0.375rem + var(--safe-top))',
            }}
            data-testid="presales-mobile-appbar"
            data-keyboard-compact={keyboardOpen ? 'true' : 'false'}
          >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <SupportBackLink
              backTarget={resolvedBackTarget}
              aria-label={resolvedBackTarget.returnLabel}
              className={`${
                isUltraCompactKeyboard ? 'w-7 h-7' : keyboardOpen ? 'w-9 h-9' : 'w-9 h-9'
              } shrink-0 rounded-lg inline-flex items-center justify-center text-[var(--color-text)] hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]`}
              data-testid="presales-back-link"
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </SupportBackLink>
            {!keyboardOpen && !isUltraCompactKeyboard && (
              <ConversationAvatar
                kind="merchant"
                name={effectiveMerchantName}
                size="xs"
              />
            )}
            <div className="min-w-0 flex-1">
              {keyboardOpen ? (
                <div className="flex items-center gap-1.5 min-w-0">
                  <h1 className="text-sm font-bold leading-snug text-[var(--color-text)] truncate">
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
                  <ShopCsPresenceBadge
                    shopCsStatus={effectiveShopCsStatus}
                    aiEnabled={effectiveAiEnabled}
                    variant="compact"
                    className="shrink-0"
                  />
                </div>
              ) : (
                <>
                  <h1 className="text-[15px] font-bold leading-tight text-[var(--color-text)] truncate">
                    {effectiveMerchantName}
                  </h1>
                  <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                    {detail && detail.status === 'open' && (
                      <>
                        <span className="sr-only" data-testid="presales-status-badge">
                          {PRE_SALES_STATUS_LABELS[detail.status]}
                        </span>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${RECEPTION_STATUS_TONE[detail.receptionStatus]}`}
                          data-testid="presales-reception-badge"
                        >
                          {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                        </span>
                      </>
                    )}
                    {detail && detail.status !== 'open' && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${PRE_SALES_STATUS_TONE[detail.status]}`}
                        data-testid="presales-status-badge"
                      >
                        {PRE_SALES_STATUS_LABELS[detail.status]}
                      </span>
                    )}
                    <ShopCsPresenceBadge
                      shopCsStatus={effectiveShopCsStatus}
                      aiEnabled={effectiveAiEnabled}
                      variant="compact"
                      className="shrink-0"
                    />
                    <button
                      type="button"
                      onClick={() => setServiceInfoOpen(true)}
                      className={`min-w-0 flex-1 inline-flex items-center gap-1 text-[11px] leading-4 ${CHAT_MUTED_TEXT_CLASS} hover:text-[var(--color-text)] truncate cursor-pointer text-left`}
                      data-testid="cs-service-hours"
                      title={serviceHoursDisplay}
                    >
                      <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{serviceHoursDisplay}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {effectiveMerchantId != null && !keyboardOpen && !isUltraCompactKeyboard && (
              <Link
                to={`/shops/${effectiveMerchantId}`}
                aria-label="进入店铺"
                title="进入店铺"
                className={`hidden min-[390px]:inline-flex ${CHAT_SECONDARY_ACTION_BUTTON_CLASS} text-xs shrink-0 ${
                  canRequestHuman ? 'w-8 h-8' : 'h-8 px-2 min-[430px]:px-2.5'
                }`}
                data-testid="presales-enter-shop-link"
              >
                <Store className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!canRequestHuman && <span className="hidden min-[430px]:inline">进店</span>}
              </Link>
            )}
            {canRequestHuman && (
              <button
                type="button"
                aria-label="转人工客服"
                className={`${CHAT_TONAL_ACTION_BUTTON_CLASS} shrink-0 whitespace-nowrap ${
                  isUltraCompactKeyboard
                    ? 'min-h-[28px] px-2 py-0.5 text-[11px]'
                    : keyboardOpen
                      ? 'min-h-[32px] px-2 py-1 text-[11px]'
                      : 'min-h-[32px] px-2 min-[410px]:px-2.5 py-1 text-xs'
                }`}
                disabled={handoffBusy}
                onClick={() => void handleHandoff()}
                data-testid="presales-handoff-button"
              >
                {handoffBusy ? (
                  '转接中…'
                ) : keyboardOpen ? (
                  '转人工'
                ) : (
                  <>
                    <span className="min-[410px]:hidden">转人工</span>
                    <span className="hidden min-[410px]:inline">转人工客服</span>
                  </>
                )}
              </button>
            )}
            <div className="relative" ref={menuWrapRef}>
              <button
                ref={menuTriggerRef}
                type="button"
                aria-label="会话设置与更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((prev) => !prev)}
                className={`${
                  isUltraCompactKeyboard ? 'w-7 h-7' : keyboardOpen ? 'w-9 h-9' : 'w-9 h-9'
                } rounded-lg inline-flex items-center justify-center text-[var(--color-text)] hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer`}
                data-testid="presales-more-menu-trigger"
              >
                {keyboardOpen ? (
                  <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
                ) : (
                  <Settings2 className="w-[18px] h-[18px]" aria-hidden="true" />
                )}
              </button>
              {menuOpen && renderSessionActionsMenu('mobile')}
            </div>
          </div>
        </header>
      ) : (
        <header
          ref={headerRef}
          className={`shrink-0 flex flex-wrap items-center justify-between gap-2.5 ${
            isWorkspaceHeightLocked ? 'px-4 py-2 min-h-[56px]' : 'px-5 py-3.5 min-h-[70px]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <ConversationAvatar
              kind="merchant"
              name={effectiveMerchantName}
              size={isWorkspaceHeightLocked ? 'sm' : 'md'}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <h1 className="font-bold text-[16px] leading-6 text-[var(--color-text)] truncate">
                  {effectiveMerchantName}
                </h1>
                {detail && (
                  <>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold leading-[18px] ${PRE_SALES_STATUS_TONE[detail.status]}`}
                      data-testid="presales-status-badge"
                    >
                      {PRE_SALES_STATUS_LABELS[detail.status]}
                    </span>
                    {detail.status === 'open' && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold leading-[18px] ${RECEPTION_STATUS_TONE[detail.receptionStatus]}`}
                        data-testid="presales-reception-badge"
                      >
                        {RECEPTION_STATUS_LABELS[detail.receptionStatus]}
                      </span>
                    )}
                  </>
                )}
                <ShopCsPresenceBadge
                  shopCsStatus={effectiveShopCsStatus}
                  aiEnabled={effectiveAiEnabled}
                  variant="pill"
                />
              </div>
              <button
                type="button"
                onClick={() => setServiceInfoOpen(true)}
                className={`mt-0.5 max-w-full inline-flex items-center gap-1 text-xs leading-[18px] ${CHAT_MUTED_TEXT_CLASS} hover:text-[var(--color-text)] cursor-pointer text-left`}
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

          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            {effectiveMerchantId != null && (
              <Link
                to={`/shops/${effectiveMerchantId}`}
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} h-8 max-lg:min-h-[36px] px-2.5 text-xs whitespace-nowrap`}
                data-testid="presales-enter-shop-link"
              >
                <Store className="w-3.5 h-3.5" aria-hidden="true" />
                <span>进店</span>
              </Link>
            )}
            {canRequestHuman && (
              <button
                type="button"
                aria-label="转人工客服"
                className={`${CHAT_TONAL_ACTION_BUTTON_CLASS} h-8 max-lg:min-h-[36px] px-2.5 text-xs whitespace-nowrap`}
                disabled={handoffBusy}
                onClick={() => void handleHandoff()}
                data-testid="presales-handoff-button"
              >
                <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                {handoffBusy ? '转接中…' : isWorkspaceHeightLocked ? '转人工' : '转人工客服'}
              </button>
            )}
            <div className="relative" ref={menuWrapRef}>
              <button
                ref={menuTriggerRef}
                type="button"
                aria-label="会话设置与更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title="会话设置与更多操作"
                onClick={() => setMenuOpen((prev) => !prev)}
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} h-8 w-8 max-lg:min-h-[36px] max-lg:min-w-[36px] ${CHAT_MUTED_TEXT_CLASS}`}
                data-testid="presales-settings-trigger"
              >
                <Settings2 className="w-4 h-4" aria-hidden="true" />
              </button>
              {menuOpen && renderSessionActionsMenu('desktop')}
            </div>
            {detail && !isClosed && (
              <button
                type="button"
                className={`text-xs font-medium ${CHAT_MUTED_TEXT_CLASS} hover:text-[var(--color-danger-text)] inline-flex items-center gap-1 cursor-pointer max-lg:min-h-[36px] px-1 whitespace-nowrap`}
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

      {/* Always-visible AI Disclosure Banner (main column, non-collapsible mandatory v1.2 items, never hidden in keyboard mode) OR Grace Notice */}
      {/* R7-01: keep identical padding & border box (`px-2.5 py-0.5 border-b`) across all 3 ultra-compact sticky modes so height is 100% invariant and never oscillates! */}
      {candidateDisclosureVersion ? (
        <div
          ref={disclosureWrapRef}
          className={`shrink-0 ${
            effectiveUltraStickyMode === 'disclosure-only'
              ? 'order-1 sticky top-0 z-30 bg-[var(--color-surface)] px-2.5 py-0.5 border-b border-[var(--color-border)]'
              : isUltraCompactKeyboard
                ? 'bg-[var(--color-surface)] px-2.5 py-0.5 border-b border-[var(--color-border)]'
                : mobileImmersive
                  ? 'px-2.5 pb-1'
                  : isWorkspaceHeightLocked
                    ? 'sticky top-0 z-10 bg-[var(--color-surface)] px-4 pb-1.5'
                    : 'px-5 pb-2'
          }`}
          data-testid="presales-disclosure-wrap"
        >
          <AiDisclosureBanner
            aiEnabled={effectiveAiEnabled}
            aiDisclosureVersion={effectiveDisclosureVersion}
            serviceHoursText={effectiveServiceHoursText}
            hideServiceHours
            compact
            ultraCompact={isUltraCompactKeyboard}
            expandable={!keyboardOpen && !isUltraCompactKeyboard}
            contextMode={disclosureContextMode}
            bannerRef={disclosureBannerRef}
          />
        </div>
      ) : isGrace ? (
        <div
          ref={disclosureWrapRef}
          className={`shrink-0 ${
            effectiveUltraStickyMode === 'disclosure-only'
              ? 'order-1 sticky top-0 z-30 bg-[var(--color-surface)] px-2.5 py-0.5 border-b border-[var(--color-border)]'
              : isUltraCompactKeyboard
                ? 'bg-[var(--color-surface)] px-2.5 py-0.5 border-b border-[var(--color-border)]'
                : mobileImmersive
                  ? 'px-3 pb-1.5'
                  : isWorkspaceHeightLocked
                    ? 'px-4 pb-2'
                    : 'px-5 pb-3.5'
          }`}
          data-testid="presales-disclosure-wrap"
        >
          <div
            role="note"
            className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3.5 py-2 text-xs text-[var(--color-warning-text)] flex items-start gap-2 leading-relaxed"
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
      </div>

      {/* Inline single-row Product Context / Switch Card (Mobile, Tablet, or 2-col desktop with drawer closed) */}
      {!hideInlineProductContext && ((showSwitchProductCard && candidateProduct) || displayProduct) && (
        isProductBarCollapsed ? (
          <div
            className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2 ${
              effectiveUltraStickyMode === 'disclosure-only' ? 'order-3 ' : ''
            }${
              isUltraCompactKeyboard ? 'px-2.5 py-0.5 min-h-[26px]' : 'px-3 py-1 min-h-[32px]'
            }`}
            data-testid="presales-product-bar-restore"
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs">
              <Package className={`w-3.5 h-3.5 shrink-0 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />
              <span className={`${CHAT_MUTED_TEXT_CLASS} shrink-0`}>
                {showSwitchProductCard ? '切换商品：' : detail ? '当前商品：' : '拟咨询：'}
              </span>
              <span className="font-medium text-[var(--color-text)] truncate">
                {(showSwitchProductCard && candidateProduct ? candidateProduct : displayProduct)!.name}
              </span>
            </div>
            <button
              type="button"
              onClick={handleExpandProductBar}
              aria-expanded="false"
              className={`inline-flex items-center gap-0.5 text-xs font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline px-1.5 py-0.5 rounded shrink-0 cursor-pointer`}
              data-testid="presales-product-bar-expand"
            >
              <span>展开</span>
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : showSwitchProductCard && candidateProduct ? (
          <ProductContextCard
            product={candidateProduct}
            mode="switch"
            variant="inline"
            mobileCompact={mobileImmersive}
            workspaceCompact={isWorkspaceHeightLocked}
            extraClassName={effectiveUltraStickyMode === 'disclosure-only' ? 'order-3' : ''}
            switching={switchingProduct}
            onSwitch={() => void handleSwitchProduct()}
            onCollapse={mobileImmersive ? handleCollapseProductBar : undefined}
            testId="presales-switch-product-card"
          />
        ) : displayProduct ? (
          <ProductContextCard
            product={displayProduct}
            mode={detail ? 'current' : 'planned'}
            variant="inline"
            mobileCompact={mobileImmersive}
            workspaceCompact={isWorkspaceHeightLocked}
            extraClassName={effectiveUltraStickyMode === 'disclosure-only' ? 'order-3' : ''}
            onCollapse={mobileImmersive ? handleCollapseProductBar : undefined}
            testId="presales-inline-product-bar"
          />
        ) : null
      )}

      {/* Message Stream (sole vertical scroll region on normal/keyboard viewports; min-h-[225px] preserved on short-screen degradation; non-shrinking flow inside outer scroll on <280px landscape keyboard — R2-03) */}
      <div
        ref={scrollRef}
        className={
          isUltraCompactKeyboard
            ? `${effectiveUltraStickyMode === 'disclosure-only' ? 'order-3 ' : ''}relative grow shrink-0 basis-auto border-t border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5`
            : `relative flex-1 basis-0 ${
                isViewportLocked
                  ? 'min-h-0 overscroll-contain'
                  : isWorkspaceHeightLocked
                    ? 'min-h-[160px] overscroll-contain'
                    : 'min-h-[225px]'
              } overflow-y-auto border-t border-[var(--color-border)] bg-[var(--color-background)] ${
                mobileImmersive ? 'px-3.5 py-3.5' : isWorkspaceHeightLocked ? 'px-4 py-3.5' : 'px-5 py-5'
              }`
        }
        onScroll={() => {
          if (!isUltraCompactKeyboard) recordActiveScrollPosition()
          checkReadVisibilityRef.current()
        }}
        data-testid="presales-message-list"
      >
        {!detail || detail.messages.length === 0 ? (
          <div className={`min-h-full flex flex-col ${showLocalOutgoing ? 'justify-between gap-4' : 'items-center justify-center'} text-center px-3 py-3`}>
            <div className="flex-1 flex flex-col items-center justify-center w-full">
              {!detail && requiresEmailVerification ? (
                <div className="max-w-xs space-y-1.5" data-testid="presales-email-gate-empty">
                  <p className="text-base font-bold text-[var(--color-text)]">验证邮箱后即可咨询</p>
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS} leading-relaxed`}>
                    完成邮箱验证后，即可向 {effectiveMerchantName} 发送售前咨询。
                  </p>
                </div>
              ) : !detail && !canStart ? (
                <div className="max-w-xs space-y-1.5" data-testid="presales-ineligible-empty">
                  <p className="text-base font-bold text-[var(--color-text)]">暂不可发起买家售前咨询</p>
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS} leading-relaxed`}>
                    当前账号身份不可作为买家向该店铺发起售前咨询。
                  </p>
                </div>
              ) : (
                <div className="max-w-md w-full flex flex-col items-center">
                  {!keyboardOpen && (
                    <div
                      className={`${
                        mobileImmersive ? 'w-12 h-12 mb-2.5' : 'w-16 h-16 mb-3.5'
                      } rounded-[20px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center text-[var(--color-primary)] shadow-sm`}
                      aria-hidden="true"
                    >
                      <MessageSquareMore className={mobileImmersive ? 'w-6 h-6' : 'w-7 h-7'} />
                    </div>
                  )}
                  <h2 className={`${mobileImmersive ? 'text-base' : 'text-xl'} font-bold text-[var(--color-text)]`}>
                    你好，想了解什么？
                  </h2>
                  <p className={`mt-1 text-xs sm:text-sm ${CHAT_MUTED_TEXT_CLASS} leading-relaxed`}>
                    向 {effectiveMerchantName} 发送第一条消息后，咨询才会开始。
                  </p>
                </div>
              )}
            </div>
            {showLocalOutgoing && (
              <ol className="flex flex-col gap-3 w-full text-left" aria-label="发送中的消息">
                {renderLocalOutgoingItem(true)}
              </ol>
            )}
          </div>
        ) : (
          <ol ref={messageListContentRef} className="flex flex-col gap-3.5" aria-label="售前对话记录">
            {detail.messages.map((m, idx) => {
              const dividerLabel = messageTimeDividers[idx] ?? null
              const dividerNode = dividerLabel ? (
                <li className={CHAT_TIME_DIVIDER_CLASS} data-testid="chat-time-divider">
                  <time dateTime={m.createdAt}>{dividerLabel}</time>
                </li>
              ) : null

              if (m.kind === 'event') {
                return (
                  <Fragment key={m.id}>
                    {dividerNode}
                    <li
                      className={CHAT_EVENT_ROW_CLASS}
                      title={formatTime(m.createdAt)}
                      data-testid="presales-event"
                    >
                      <span>{m.body}</span>
                      <span className="sr-only">（{formatTime(m.createdAt)}）</span>
                    </li>
                  </Fragment>
                )
              }
              if (m.kind === 'product_card') {
                return (
                  <Fragment key={m.id}>
                    {dividerNode}
                    <ProductSwitchTimelineEvent
                      product={m.contextProduct}
                      fallbackBody={m.body}
                      formattedTime={formatTime(m.createdAt)}
                      showProductLink
                      testId="presales-product-card-message"
                    />
                  </Fragment>
                )
              }
              const mine = m.author === 'buyer'
              const isAi = m.senderType === 'ai'
              const peerLabel = m.authorDisplayName || (isAi ? `${detail.merchantName} · AI 客服` : `${detail.merchantName} · 客服`)
              return (
                <Fragment key={m.id}>
                  {dividerNode}
                  <li
                    className={`flex flex-col gap-1 ${
                      mobileImmersive ? 'max-w-[88%]' : 'max-w-[82%]'
                    } ${mine ? 'self-end items-end' : 'self-start items-start'}`}
                    data-testid="presales-message"
                    data-sender-side={mine ? 'mine' : 'theirs'}
                  >
                    {mine ? (
                      <span className="sr-only">我发送于 {formatTime(m.createdAt)}</span>
                    ) : (
                      <span className={`inline-flex items-center gap-1.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`} title={formatTime(m.createdAt)}>
                        {isAi && (
                          <span
                            className={`inline-flex items-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] px-1.5 py-0.5 text-[10px] font-semibold ${CHAT_ACTION_LINK_CLASS}`}
                            data-testid="ai-sender-badge"
                          >
                            <Bot className="w-3 h-3" aria-hidden="true" />AI
                          </span>
                        )}
                        <span>{peerLabel}</span>
                        <span className="sr-only">发送于 {formatTime(m.createdAt)}</span>
                      </span>
                    )}
                    <div
                      title={formatTime(m.createdAt)}
                      className={`${CHAT_BUBBLE_BASE_CLASS} ${
                        mobileImmersive ? 'text-[15px] leading-[22px]' : 'text-sm leading-relaxed'
                      } ${
                        mine
                          ? CHAT_BUBBLE_MINE_CLASS
                          : isAi
                            ? CHAT_BUBBLE_THEIRS_AI_CLASS
                            : CHAT_BUBBLE_THEIRS_CLASS
                      }`}
                    >
                      {m.body}
                    </div>
                    {mine && (
                      readWatermarkMessageId !== null && m.id === readWatermarkMessageId ? (
                        <span
                          className={`text-[11px] leading-4 font-medium ${CHAT_MUTED_TEXT_CLASS}`}
                          data-testid="cs-read-receipt-watermark"
                        >
                          商家已读
                        </span>
                      ) : (
                        <span
                          className={`text-[11px] leading-4 ${CHAT_MUTED_TEXT_CLASS}`}
                          data-testid="presales-message-status"
                        >
                          已发送
                        </span>
                      )
                    )}
                    {isAi && canRequestHuman && (
                      <button
                        type="button"
                        className={`inline-flex items-center gap-1 text-xs font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline cursor-pointer disabled:opacity-50 max-md:min-h-[40px]`}
                        disabled={handoffBusy}
                        onClick={() => void handleHandoff()}
                        data-testid="ai-reply-handoff-button"
                      >
                        <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        未解决？转人工客服
                      </button>
                    )}
                  </li>
                </Fragment>
              )
            })}
            {renderLocalOutgoingItem(showLocalOutgoingDivider)}
          </ol>
        )}
        <div ref={bottomSentinelRef} aria-hidden="true" className="h-px w-full shrink-0" data-testid="presales-bottom-sentinel" />
      </div>

      {/* Bottom Zone: Closed / Email Verification Gate / Ineligible Gate / Plain-text Composer (normal flex flow) */}
      {isClosed ? (
        <div
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5 flex items-center justify-center gap-1.5 text-xs ${CHAT_MUTED_TEXT_CLASS} ${
            mobileImmersive && !keyboardOpen ? 'pb-[calc(0.875rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-closed-footer"
        >
          <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{closeReasonCopy(detail?.closeReason)}</span>
        </div>
      ) : !detail && requiresEmailVerification ? (
        <div
          className={`shrink-0 border-t border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-4 py-3 text-xs text-[var(--color-warning-text)] flex items-center justify-center gap-2 ${
            mobileImmersive && !keyboardOpen ? 'pb-[calc(0.75rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-email-gate"
        >
          <MailWarning className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>发起售前咨询前请先验证邮箱。</span>
          <Link to="/profile" className={`font-bold ${CHAT_ACTION_LINK_CLASS} underline underline-offset-2 shrink-0`}>
            前往验证
          </Link>
        </div>
      ) : !detail && !canStart ? (
        <div
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3.5 text-xs text-center ${CHAT_MUTED_TEXT_CLASS} flex items-center justify-center gap-1.5 ${
            mobileImmersive && !keyboardOpen ? 'pb-[calc(0.875rem+var(--safe-bottom))]' : ''
          }`}
          data-testid="presales-ineligible-footer"
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>当前账号身份不可向该店铺发起买家售前咨询。</span>
        </div>
      ) : (
        <div
          ref={composerShellRef}
          className={`shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col ${
            effectiveUltraStickyMode === 'disclosure-only' ? 'order-4 ' : ''
          }${
            isUltraCompactKeyboard
              ? effectiveUltraStickyMode !== 'none'
                ? 'sticky bottom-0 z-20 gap-0.5 px-2 py-0.5'
                : 'gap-0.5 px-2 py-0.5'
              : mobileImmersive
                ? keyboardOpen
                  ? 'gap-1.5 px-3 pt-2 pb-2'
                  : 'gap-1.5 px-3 pt-2.5 pb-[calc(0.625rem+var(--safe-bottom))]'
                : isWorkspaceHeightLocked
                  ? 'gap-1 px-4 pt-2.5 pb-2.5'
                  : 'gap-1.5 px-5 pt-3.5 pb-3'
          }`}
          data-testid="presales-composer-shell"
        >
          {showQuickPromptsBar && (
            <QuickPromptChipsBar
              prompts={PRE_SALES_QUICK_PROMPTS}
              disabled={sending}
              compact={mobileImmersive || isWorkspaceHeightLocked}
              onSelect={handleApplyQuickPrompt}
            />
          )}
          <div className={`flex items-end ${isUltraCompactKeyboard ? 'gap-1.5' : 'gap-2 sm:gap-3'}`}>
            <textarea
              ref={textareaRef}
              rows={mobileImmersive ? 1 : 2}
              className={`input flex-1 resize-none ${
                mobileImmersive && draft.length === 0
                  ? 'whitespace-nowrap overflow-hidden text-ellipsis placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis'
                  : 'overflow-y-auto'
              } ${
                isUltraCompactKeyboard
                  ? 'min-h-[30px] max-h-[34px] py-1 text-sm leading-[18px]'
                  : mobileImmersive
                    ? keyboardOpen
                      ? 'min-h-[40px] max-h-[88px] py-2 text-base leading-[22px]'
                      : 'min-h-[44px] max-h-[110px] py-2.5 text-base leading-[22px]'
                    : isWorkspaceHeightLocked
                      ? 'min-h-[48px] max-h-[104px] py-2 text-sm'
                      : 'min-h-[64px] max-h-[132px] text-sm'
              }`}
              value={draft}
              maxLength={PRE_SALES_BODY_MAX}
              placeholder={mobileImmersive ? '提问（仅支持纯文本）' : '输入你想咨询的问题（仅支持纯文本）…'}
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
            {inlineUltraCharCounter && (
              <span
                className={`tabular-nums shrink-0 self-center text-[11px] leading-none whitespace-nowrap ${
                  draft.length >= PRE_SALES_BODY_MAX - 200 ? 'text-[var(--color-warning-text)] font-semibold' : CHAT_MUTED_TEXT_CLASS
                }`}
                data-testid="presales-char-counter"
              >
                {draft.length} / {PRE_SALES_BODY_MAX}
              </span>
            )}
            <button
              type="button"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} text-sm shrink-0 ${
                isUltraCompactKeyboard
                  ? 'min-h-[30px] py-0.5 px-2.5 min-w-[58px]'
                  : mobileImmersive
                    ? keyboardOpen
                      ? 'min-h-[40px] py-2 px-3 min-w-[70px]'
                      : 'min-h-[44px] py-2.5 px-3.5 min-w-[76px]'
                    : 'min-h-[44px] py-2.5 px-4 min-w-[88px]'
              }`}
              disabled={!draft.trim() || sending}
              onClick={() => void handleSend()}
              data-testid="presales-composer-send"
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
              发送
            </button>
          </div>
          {showComposerHelperRow && !inlineUltraCharCounter && (
            <div
              className={`flex items-center justify-between gap-2 text-[11px] sm:text-xs ${CHAT_MUTED_TEXT_CLASS}`}
              data-testid="presales-composer-helper"
            >
              {showHumanSensitiveHint && (
                <span className="truncate" data-testid="presales-human-sensitive-hint">
                  请勿发送密码或卡密
                </span>
              )}
              {showCharCounter && (
                <span
                  className={`tabular-nums shrink-0 ml-auto ${
                    draft.length >= PRE_SALES_BODY_MAX - 200 ? 'text-[var(--color-warning-text)] font-semibold' : ''
                  }`}
                  data-testid="presales-char-counter"
                >
                  {draft.length} / {PRE_SALES_BODY_MAX}
                </span>
              )}
            </div>
          )}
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
