import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { ArrowLeft, Headset, PanelRight, UserRoundCheck } from 'lucide-react'
import {
  confirmTicket,
  escalateTicket,
  getMyTicket,
  handoffTicket,
  markTicketRead,
  replyToTicket,
  withdrawTicket,
} from '../api/support'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import {
  maxMessageIdOf,
  mergeMessagesById,
  resolveSubmittedAiDisclosureVersion,
  useCsDegradedPolling,
} from '../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useChatBottomAnchor } from '../hooks/useChatBottomAnchor'
import { useIsMobileViewport } from '../hooks/useMediaQuery'
import { useMobileVisualViewportRaw } from '../hooks/useMobileVisualViewport'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { IntentKey } from '../utils/governance'
import { isDisclosureBannerActuallyVisible } from '../utils/viewportVisibility'
import {
  DEFAULT_TICKET_RETURN,
  buildForwardedSupportReturnState,
  resolveSupportReturnTarget,
} from '../utils/supportReturnNavigation'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import AiDisclosureBanner from '../components/support/AiDisclosureBanner'
import ConversationAvatar from '../components/support/ConversationAvatar'
import ReplyComposer from '../components/support/ReplyComposer'
import ShopCsPresenceBadge from '../components/support/ShopCsPresenceBadge'
import SupportBackLink from '../components/support/SupportBackLink'
import TicketThread, { requesterThread } from '../components/support/TicketThread'
import { CHAT_MUTED_TEXT_CLASS } from '../components/support/chatStyles'
import { findLatestReadWatermarkMessageId } from '../components/support/readReceipt'
import {
  SupportTicketContextDrawer,
  SupportTicketContextRail,
  TicketEscalationBar,
} from '../components/support/SupportTicketContextRail'
import {
  matchesWorkspaceRoutePath,
  useSupportWorkspace,
} from '../components/support/SupportWorkspaceContext'
import {
  formatOptimisticPreviewText,
  shouldVisuallyHideOptimisticMessage,
  type OptimisticOutgoingMessage,
} from '../components/support/optimisticOutgoing'
import {
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_LABELS,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from '../components/support/supportLabels'
import type { PeerReadReceipt, RequesterTicket, SupportLastMessagePreview } from '../types/support'

interface PendingUnknownTicketReply {
  visitGen: number
  ticketNo: string
  body: string
  filesSig: string
  attachmentCount: number
  aiDisclosureVersion: string | undefined
  idempotencyKey: string
  priorMaxMessageId: number
  requiresReconcileBeforeReplay?: boolean
}

function isUnknownSubmissionOutcome(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | undefined)?.response?.status
  return status === undefined || status === 408 || status >= 500
}

function buildTicketLastMessagePreview(ticket: RequesterTicket): SupportLastMessagePreview | null {
  if (!ticket.messages || ticket.messages.length === 0) return null
  const latest = ticket.messages[ticket.messages.length - 1]
  if (!latest) return null
  return {
    id: latest.id,
    kind: latest.kind,
    author: latest.author,
    senderType: latest.senderType ?? (latest.author === 'system' ? 'system' : 'human'),
    preview: formatOptimisticPreviewText(latest.body, latest.attachments.length),
    hasAttachments: latest.attachments.length > 0,
    createdAt: latest.createdAt,
  }
}

function deriveTicketReadByCounterparty(ticket: RequesterTicket): {
  value: boolean | null
  forMessageId: number | null
} | null {
  if (ticket.channel !== 'merchant') return null
  const latest = ticket.messages.length > 0 ? ticket.messages[ticket.messages.length - 1] : null
  if (ticket.peerReadReceipt === null) {
    return { value: null, forMessageId: latest?.id ?? null }
  }
  if (ticket.peerReadReceipt === undefined) return null
  const isEligibleBuyerMsg = Boolean(
    latest
    && latest.kind === 'message'
    && latest.author === 'requester'
    && latest.senderType !== 'ai'
    && latest.senderType !== 'system',
  )
  if (!isEligibleBuyerMsg || !latest) {
    return { value: null, forMessageId: latest?.id ?? null }
  }
  return {
    value: ticket.peerReadReceipt.lastReadMessageId >= latest.id ? true : false,
    forMessageId: latest.id,
  }
}

/**
 * Monotonically merges an incoming `RequesterTicket` snapshot into local state:
 * - Always union-merges `messages` by ID so late responses never drop newer messages.
 * - Evaluates snapshot freshness by actual business progress FIRST (message ID / visible activity
 *   timestamp) so a successful mutation returning a newer message/reopen/kill-switch state is never
 *   overridden by an earlier-committed empty incremental GET (`P1-03`).
 * - Breaks equal-progress ties using `headerSupersededByOrder` (`seq < lastCommittedFetchSeqRef`)
 *   and enforces non-null monotonic `peerReadReceipt` (`Math.max`) while honoring fresh non-stale
 *   `peerReadReceipt: null` when the admin kill-switch turns off.
 */
function mergeRequesterTicket(
  prev: RequesterTicket | null,
  incoming: RequesterTicket,
  opts: { incremental?: boolean; headerSupersededByOrder?: boolean } = {},
): { merged: RequesterTicket; authoritativeHeader: boolean } {
  if (!prev || prev.ticketNo !== incoming.ticketNo) {
    return { merged: incoming, authoritativeHeader: true }
  }
  const mergedMessages = mergeMessagesById(prev.messages, incoming.messages)
  const prevMaxId = maxMessageIdOf(prev.messages)
  const incomingMaxId = maxMessageIdOf(incoming.messages)
  const prevActivityMs = Date.parse(prev.lastVisibleActivityAt ?? prev.lastActivityAt) || 0
  const incomingActivityMs = Date.parse(incoming.lastVisibleActivityAt ?? incoming.lastActivityAt) || 0

  const incomingStrictlyNewer = incomingMaxId > prevMaxId || incomingActivityMs > prevActivityMs
  const incomingStrictlyOlder =
    (!opts.incremental && incoming.messages.length > 0 && incomingMaxId < prevMaxId)
    || incomingActivityMs < prevActivityMs

  const incomingIsStale =
    incomingStrictlyNewer && !incomingStrictlyOlder
      ? false
      : incomingStrictlyOlder
        ? true
        : Boolean(opts.headerSupersededByOrder)

  const mergeMonotonicReceipt = (
    cur: PeerReadReceipt | null | undefined,
    next: PeerReadReceipt | null | undefined,
  ): PeerReadReceipt | null | undefined => {
    if (next === undefined) return cur
    if (next === null) return null
    if (cur && cur.lastReadMessageId > next.lastReadMessageId) {
      return cur
    }
    return next
  }

  if (incomingIsStale) {
    const preserveClosed = incoming.status === 'closed' && prev.status !== 'closed'
    const nextReceipt =
      prev.peerReadReceipt === null
        ? null
        : incoming.peerReadReceipt && prev.peerReadReceipt
          ? { lastReadMessageId: Math.max(prev.peerReadReceipt.lastReadMessageId, incoming.peerReadReceipt.lastReadMessageId) }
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
              closedAt: incoming.closedAt,
              closeReason: incoming.closeReason,
              aiEnabled: false,
              aiDisclosureVersion: null,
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
      peerReadReceipt: mergeMonotonicReceipt(prev.peerReadReceipt, incoming.peerReadReceipt),
      shopCsStatus: incoming.shopCsStatus !== undefined ? incoming.shopCsStatus : prev.shopCsStatus,
      ...(keepPrevClosed
        ? {
            status: prev.status,
            closedAt: prev.closedAt,
            closeReason: prev.closeReason,
            aiEnabled: false,
            aiDisclosureVersion: null,
          }
        : {}),
      messages: mergedMessages,
    },
    authoritativeHeader: true,
  }
}

function SupportTicketSkeleton({ inDesktopWorkspace = false }: { inDesktopWorkspace?: boolean }) {
  return (
    <div
      className={
        inDesktopWorkspace
          ? 'card flex-1 min-h-0 flex flex-col gap-4 p-5'
          : 'max-w-3xl mx-auto flex flex-col gap-4'
      }
      role="status"
      aria-label="正在加载工单"
      data-testid="support-ticket-skeleton"
    >
      {!inDesktopWorkspace && <Skeleton className="h-5 w-24" />}
      <div className={inDesktopWorkspace ? 'space-y-3 pb-3 border-b border-[var(--color-border)]' : 'card p-4 sm:p-5 space-y-3'}>
        <div className="flex items-start justify-between gap-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-5 w-20 rounded-full shrink-0" />
        </div>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-28" />
        </div>
      </div>
      <div className={inDesktopWorkspace ? 'flex-1 space-y-3' : 'card p-4 sm:p-5 space-y-3'}>
        <Skeleton className="h-20 w-5/6 rounded-xl" />
        <Skeleton className="h-16 w-4/6 rounded-xl ml-auto" />
        <Skeleton className="h-20 w-5/6 rounded-xl" />
      </div>
      <div className={inDesktopWorkspace ? 'pt-3 border-t border-[var(--color-border)]' : 'card p-4 sm:p-5'}>
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  )
}

export default function SupportTicketPage() {
  const { ticketNo = '' } = useParams()
  const location = useLocation()
  const {
    inDesktopWorkspace,
    isWideDesktop,
    workspaceRevocation,
    inboxRecoverySeq,
    activeRowWatermark,
    allocateSyncSeq,
    publishThreadProjection,
    clearThreadProjection,
    isWorkspaceRevokedForSession,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
    notifyThreadAuthorized,
    retryWorkspaceInbox,
  } = useSupportWorkspace()
  const showToast = useAppStore((s) => s.showToast)
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const modalOpen = useAppStore((s) => s.modalDepth > 0)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const safeReturn = resolveSupportReturnTarget(
    location.state,
    currentSessionKey,
    DEFAULT_TICKET_RETURN,
  )
  const forwardedReturnState = buildForwardedSupportReturnState(
    location.state,
    currentSessionKey,
    DEFAULT_TICKET_RETURN,
  )
  const isTwoColumnWorkspace = inDesktopWorkspace && !isWideDesktop
  const isMobileViewport = useIsMobileViewport()
  const mobileTicketViewport = useMobileVisualViewportRaw(!inDesktopWorkspace, { includeTablet: true })
  const mobileTicketKeyboardOpen = !inDesktopWorkspace && mobileTicketViewport.keyboardOpen
  const mobileTicketUltraCompact =
    mobileTicketKeyboardOpen
    && mobileTicketViewport.height !== null
    && mobileTicketViewport.height < 280
  const ticketDisclosureTopPx = (() => {
    const navClearancePx = isMobileViewport ? 68 : 76
    if (!mobileTicketKeyboardOpen) return navClearancePx
    return Math.max(navClearancePx, mobileTicketViewport.offsetTop + 8)
  })()
  const drawerScopeKey = `${currentSessionKey ?? 'guest'}:${ticketNo}`
  const [contextDrawerState, setContextDrawerState] = useState<{
    scope: string
    open: boolean
  }>({ scope: drawerScopeKey, open: false })
  // P2-01: clear drawer open state whenever leaving 2-column workspace (both >=1280px AND <1024px)
  // so resizing down to tablet/mobile and back to 1100px never resurrects a closed drawer.
  useEffect(() => {
    if (!isTwoColumnWorkspace) {
      setContextDrawerState((prev) => (prev.open ? { scope: drawerScopeKey, open: false } : prev))
    }
  }, [isTwoColumnWorkspace, drawerScopeKey])
  const contextDrawerOpen =
    isTwoColumnWorkspace
    && contextDrawerState.scope === drawerScopeKey
    && contextDrawerState.open
  const setContextDrawerOpen = useCallback((open: boolean) => {
    setContextDrawerState({ scope: drawerScopeKey, open })
  }, [drawerScopeKey])
  const [ticketState, setTicketState] = useState<{
    ticketNo: string
    sessionKey: string | null
    ticket: RequesterTicket
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    ticketNo: string
    sessionKey: string | null
    kind: 'not_found' | 'error'
    message: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [optimisticState, setOptimisticState] = useState<{
    ticketNo: string
    sessionKey: string | null
    items: OptimisticOutgoingMessage[]
  }>({ ticketNo, sessionKey: currentSessionKey, items: [] })
  const intent = useRef(new IntentKey())
  const pendingUnknownReplyRef = useRef<PendingUnknownTicketReply | null>(null)
  const fgLoadGenRef = useRef(0)
  const bgInFlightRef = useRef<{
    reqId: number
    ticketNo: string
    sessionKey: string | null
    visitGen: number
  } | null>(null)
  const pendingBgSyncRef = useRef(false)
  const bgReqIdRef = useRef(0)
  const fetchSeqRef = useRef(0)
  const lastCommittedFetchSeqRef = useRef(0)
  const lastCommittedReceiptSyncSeqRef = useRef(0)
  const lastHandledRowSignatureRef = useRef<string | null>(null)
  const currentTicketNoRef = useRef(ticketNo)
  const visitGenRef = useRef(0)
  const lastReadSentRef = useRef(0)
  const ticketRef = useRef<RequesterTicket | null>(null)
  const disclosureBannerRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const handledRevocationIdRef = useRef(0)
  const workspaceRevocationRef = useRef(workspaceRevocation)
  workspaceRevocationRef.current = workspaceRevocation
  const isWorkspaceRevoked = useCallback((sessionKey: string | null) => {
    if (isWorkspaceRevokedForSession(sessionKey)) return true
    const rev = workspaceRevocationRef.current
    return Boolean(rev && rev.scope === 'workspace' && rev.sessionKey === sessionKey)
  }, [isWorkspaceRevokedForSession])
  currentTicketNoRef.current = ticketNo

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const ticket =
    ticketState && ticketState.ticketNo === ticketNo && ticketState.sessionKey === currentSessionKey
      ? ticketState.ticket
      : null
  const latestSnapshotRef = useRef<{
    ticketNo: string
    sessionKey: string | null
    ticket: RequesterTicket
  } | null>(null)
  // Keep synchronous snapshot ref aligned with current route/session so same-batch React updates
  // (`load` + `reply` / `act` inside one `act()` flush) merge monotonically without clobbering (`P1-04`).
  if (
    latestSnapshotRef.current
    && (latestSnapshotRef.current.ticketNo !== ticketNo || latestSnapshotRef.current.sessionKey !== currentSessionKey)
  ) {
    latestSnapshotRef.current = null
  }
  ticketRef.current =
    latestSnapshotRef.current && latestSnapshotRef.current.ticketNo === ticketNo && latestSnapshotRef.current.sessionKey === currentSessionKey
      ? latestSnapshotRef.current.ticket
      : ticket

  const commitTicketSnapshot = useCallback((
    reqTicketNo: string,
    reqSessionKey: string | null,
    incoming: RequesterTicket,
    opts: {
      seq: number
      incremental?: boolean
      workspaceSyncStartSeq?: number
      isMutationCommit?: boolean
    },
  ): RequesterTicket => {
    const headerSupersededByOrder = opts.seq < lastCommittedFetchSeqRef.current
    const syncBase =
      latestSnapshotRef.current
      && latestSnapshotRef.current.ticketNo === reqTicketNo
      && latestSnapshotRef.current.sessionKey === reqSessionKey
        ? latestSnapshotRef.current.ticket
        : null
    const syncResult = mergeRequesterTicket(syncBase, incoming, {
      incremental: opts.incremental,
      headerSupersededByOrder,
    })
    if (syncResult.authoritativeHeader && opts.seq > lastCommittedFetchSeqRef.current) {
      lastCommittedFetchSeqRef.current = opts.seq
    }
    latestSnapshotRef.current = {
      ticketNo: reqTicketNo,
      sessionKey: reqSessionKey,
      ticket: syncResult.merged,
    }
    ticketRef.current = syncResult.merged
    setTicketState((prev) => {
      const prevTicket =
        prev && prev.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey
          ? prev.ticket
          : null
      const { merged } = mergeRequesterTicket(prevTicket, incoming, {
        incremental: opts.incremental,
        headerSupersededByOrder,
      })
      return {
        ticketNo: reqTicketNo,
        sessionKey: reqSessionKey,
        ticket: merged,
      }
    })

    // Publish 3-domain display-only projection for the desktop rail (P1-02 / P1-03):
    // - messageLayer: authoritative latest message ID
    // - businessMetaLayer: commit-time seq for accepted mutations; requestStartSeq for GETs
    // - receiptMetaLayer: strictly requestStartSeq (never late mutation commitSeq)
    const requestStartSeq = opts.workspaceSyncStartSeq ?? allocateSyncSeq()
    const mergedTicket = syncResult.merged
    const latestPreview = buildTicketLastMessagePreview(mergedTicket)
    const businessSeq =
      syncResult.authoritativeHeader && opts.isMutationCommit
        ? allocateSyncSeq()
        : requestStartSeq
    const derivedReceipt = syncResult.authoritativeHeader
      ? deriveTicketReadByCounterparty(mergedTicket)
      : null
    if (derivedReceipt && requestStartSeq > lastCommittedReceiptSyncSeqRef.current) {
      lastCommittedReceiptSyncSeqRef.current = requestStartSeq
    }
    publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
      ...(latestPreview
        ? {
            authoritativeMessage: {
              messageId: latestPreview.id,
              lastMessage: latestPreview,
              activityAt: mergedTicket.lastVisibleActivityAt ?? mergedTicket.lastActivityAt,
              seq: businessSeq,
            },
          }
        : {}),
      ...(syncResult.authoritativeHeader
        ? {
            businessMeta: {
              seq: businessSeq,
              isMutationCommit: Boolean(opts.isMutationCommit),
              status: mergedTicket.status,
              receptionStatus: mergedTicket.receptionStatus,
              closedAt: mergedTicket.closedAt,
            },
          }
        : {}),
      ...(derivedReceipt
        ? {
            receiptMeta: {
              seq: requestStartSeq,
              readByCounterparty: derivedReceipt.value,
              forMessageId: derivedReceipt.forMessageId,
            },
          }
        : {}),
    })

    return syncResult.merged
  }, [allocateSyncSeq, publishThreadProjection])
  const activeError =
    errorState && errorState.ticketNo === ticketNo && errorState.sessionKey === currentSessionKey
      ? errorState
      : null

  const activeOptimisticItems = useMemo(
    () =>
      optimisticState.ticketNo === ticketNo && optimisticState.sessionKey === currentSessionKey
        ? optimisticState.items
        : [],
    [optimisticState, ticketNo, currentSessionKey],
  )
  const visibleOptimisticItems = useMemo(
    () =>
      ticket
        ? activeOptimisticItems.filter(
            (opt) =>
              !shouldVisuallyHideOptimisticMessage(
                opt,
                ticket.messages,
                (m) => m.author === 'requester' && m.kind === 'message',
              ),
          )
        : [],
    [activeOptimisticItems, ticket],
  )

  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor({
    scopeKey: ticket ? `${currentSessionKey ?? 'guest'}:${ticket.ticketNo}` : null,
    itemCount: (ticket?.messages.length ?? 0) + visibleOptimisticItems.length,
    lastItemKey: visibleOptimisticItems.length > 0
      ? visibleOptimisticItems[visibleOptimisticItems.length - 1].clientId
      : ticket ? maxMessageIdOf(ticket.messages) : null,
    enabled: Boolean(ticket),
  })

  // P1-02: Unified access-eviction helper cancels in-flight requests, clears cached ticket +
  // open context drawer / withdraw dialog / optimistic bubbles / projection, and propagates revocation.
  const evictTicketOnAccessError = useCallback((
    reqTicketNo: string,
    reqSessionKey: string | null,
    status: number | undefined,
    message: string,
    opts?: { notifyWorkspace?: boolean },
  ) => {
    visitGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    lastReadSentRef.current = 0
    lastCommittedFetchSeqRef.current = 0
    lastCommittedReceiptSyncSeqRef.current = 0
    lastHandledRowSignatureRef.current = null
    latestSnapshotRef.current = null
    ticketRef.current = null
    pendingUnknownReplyRef.current = null
    intent.current.reset()
    setBusy(false)
    setWithdrawOpen(false)
    setOptimisticState({ ticketNo: reqTicketNo, sessionKey: reqSessionKey, items: [] })
    setContextDrawerState({ scope: `${reqSessionKey ?? 'guest'}:${reqTicketNo}`, open: false })
    setTicketState(null)
    setErrorState({
      ticketNo: reqTicketNo,
      sessionKey: reqSessionKey,
      kind: status === 404 ? 'not_found' : 'error',
      message,
    })
    if (reqTicketNo) {
      clearThreadProjection(`/support/${reqTicketNo}`, reqSessionKey)
    }
    if (opts?.notifyWorkspace !== false && reqTicketNo) {
      notifyThreadAccessRevoked(`/support/${reqTicketNo}`, {
        sessionKey: reqSessionKey,
        status,
        message,
      })
    }
  }, [clearThreadProjection, notifyThreadAccessRevoked])

  // P1-04: when an in-flight request (reply / action / detail / read) settles with 401/403/404
  // AFTER switching away to another ticket in the same non-revoked session, still scrub the original
  // ticket's cached rail row & preview while preserving EMAIL_VERIFICATION_REQUIRED write guards.
  const notifyLateThreadRevocation = useCallback((
    reqTicketNo: string,
    reqSessionKey: string | null,
    err: unknown,
    opts?: { allowEmailVerification?: boolean },
  ) => {
    if (!reqTicketNo) return
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
    if (isWorkspaceRevoked(reqSessionKey)) return
    const status = (err as { response?: { status?: number } })?.response?.status
    const code = getApiErrorCode(err)
    if (
      status === 401
      || status === 404
      || (status === 403 && (!opts?.allowEmailVerification || code !== 'EMAIL_VERIFICATION_REQUIRED'))
    ) {
      clearThreadProjection(`/support/${reqTicketNo}`, reqSessionKey)
      notifyThreadAccessRevoked(`/support/${reqTicketNo}`, {
        sessionKey: reqSessionKey,
        status,
        message: getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
      })
    }
  }, [clearThreadProjection, isWorkspaceRevoked, notifyThreadAccessRevoked])

  // P1-02: If the desktop inbox itself received 401/403/404 for the current session, synchronously
  // evict the active ticket and close any open context drawer so no stale cache survives.
  useEffect(() => {
    if (!workspaceRevocation || workspaceRevocation.scope !== 'workspace') return
    if (workspaceRevocation.sessionKey !== currentSessionKey) return
    if (workspaceRevocation.id <= handledRevocationIdRef.current) return
    handledRevocationIdRef.current = workspaceRevocation.id
    evictTicketOnAccessError(
      ticketNo,
      currentSessionKey,
      workspaceRevocation.status,
      workspaceRevocation.message,
      { notifyWorkspace: false },
    )
  }, [workspaceRevocation, currentSessionKey, ticketNo, evictTicketOnAccessError])

  const advanceReadCursor = useCallback((targetNo: string, nextTicket: RequesterTicket, reqSessionKey: string | null, reqVisitGen: number) => {
    if (typeof markTicketRead !== 'function') return
    if (isWorkspaceRevoked(reqSessionKey)) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    // P1-03: Never advance /read while a modal or context drawer occludes the conversation.
    if (useAppStore.getState().modalDepth > 0) return
    const maxId = maxMessageIdOf(nextTicket.messages)
    if (maxId <= 0 || maxId <= lastReadSentRef.current) return
    lastReadSentRef.current = maxId
    void markTicketRead(targetNo, maxId)
      .then(() => {
        if (
          mountedRef.current
          && visitGenRef.current === reqVisitGen
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        ) {
          void refreshSupportUnread()
          notifyThreadMutated()
        }
      })
      .catch((err) => {
        if (lastReadSentRef.current === maxId) lastReadSentRef.current = Math.max(0, maxId - 1)
        const status = (err as { response?: { status?: number } })?.response?.status
        if (
          (status === 401 || status === 403 || status === 404)
          && mountedRef.current
          && visitGenRef.current === reqVisitGen
          && currentTicketNoRef.current === targetNo
          && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        ) {
          evictTicketOnAccessError(
            targetNo,
            reqSessionKey,
            status,
            getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
          )
        } else {
          notifyLateThreadRevocation(targetNo, reqSessionKey, err)
        }
      })
  }, [evictTicketOnAccessError, isWorkspaceRevoked, notifyLateThreadRevocation, notifyThreadMutated, refreshSupportUnread])

  // P1-03: Once an occluding drawer/modal closes, re-evaluate read advancement for the visible thread.
  const prevModalOpenRef = useRef(modalOpen)
  useEffect(() => {
    const wasOpen = prevModalOpenRef.current
    prevModalOpenRef.current = modalOpen
    if (wasOpen && !modalOpen && ticketRef.current && ticketRef.current.ticketNo === ticketNo) {
      advanceReadCursor(ticketNo, ticketRef.current, currentSessionKey, visitGenRef.current)
    }
  }, [modalOpen, ticketNo, currentSessionKey, advanceReadCursor])

  const loadRef = useRef<(opts?: { background?: boolean; incremental?: boolean }) => Promise<void>>(async () => {})
  const load = useCallback(async (opts?: { background?: boolean; incremental?: boolean }) => {
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    // P1-R2-01: While workspace-level inbox access is revoked for this session, never re-fetch
    // ticket details or advance `/read` until the inbox explicitly recovers.
    if (isWorkspaceRevoked(reqSessionKey)) return
    const background = opts?.background === true
    const reqVisitGen = visitGenRef.current

    // Single-flight background incremental sync with trailing coalescing (independent of
    // initial foreground GET so a stalled foreground GET never blocks realtime updates).
    if (background) {
      const activeBg = bgInFlightRef.current
      if (
        activeBg
        && activeBg.ticketNo === reqTicketNo
        && activeBg.sessionKey === reqSessionKey
        && activeBg.visitGen === reqVisitGen
      ) {
        pendingBgSyncRef.current = true
        return
      }
    }

    const fgGen = background ? fgLoadGenRef.current : ++fgLoadGenRef.current
    const bgReqId = background ? ++bgReqIdRef.current : 0
    if (background) {
      bgInFlightRef.current = {
        reqId: bgReqId,
        ticketNo: reqTicketNo,
        sessionKey: reqSessionKey,
        visitGen: reqVisitGen,
      }
    } else {
      pendingBgSyncRef.current = false
    }

    const seq = ++fetchSeqRef.current
    const workspaceSyncStartSeq = allocateSyncSeq()
    const current = ticketRef.current
    const afterMessageId = opts?.incremental && current && current.ticketNo === reqTicketNo
      ? maxMessageIdOf(current.messages)
      : undefined
    if (!background) {
      setErrorState((prev) => (prev?.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey ? null : prev))
    }

    const owns = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && currentTicketNoRef.current === reqTicketNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      && !isWorkspaceRevoked(reqSessionKey)
      && (background || fgGen === fgLoadGenRef.current)

    const releaseBgAndRunTrailing = () => {
      if (!background) return
      if (bgInFlightRef.current?.reqId === bgReqId) {
        bgInFlightRef.current = null
      }
      if (
        pendingBgSyncRef.current
        && mountedRef.current
        && visitGenRef.current === reqVisitGen
        && currentTicketNoRef.current === reqTicketNo
        && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        && !isWorkspaceRevoked(reqSessionKey)
      ) {
        pendingBgSyncRef.current = false
        void loadRef.current({ background: true, incremental: true })
      }
    }

    try {
      const fetched = await (
        afterMessageId && afterMessageId > 0
          ? getMyTicket(reqTicketNo, { afterMessageId })
          : getMyTicket(reqTicketNo)
      )
      if (!owns()) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        return
      }
      const merged = commitTicketSnapshot(reqTicketNo, reqSessionKey, fetched, {
        seq,
        incremental: Boolean(afterMessageId && afterMessageId > 0),
        workspaceSyncStartSeq,
      })
      setErrorState(null)
      notifyThreadAuthorized(`/support/${reqTicketNo}`, reqSessionKey)
      advanceReadCursor(reqTicketNo, merged, reqSessionKey, reqVisitGen)
      releaseBgAndRunTrailing()
    } catch (err) {
      if (
        !mountedRef.current
        || visitGenRef.current !== reqVisitGen
        || currentTicketNoRef.current !== reqTicketNo
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || (!background && fgGen !== fgLoadGenRef.current)
      ) {
        if (background && bgInFlightRef.current?.reqId === bgReqId) bgInFlightRef.current = null
        notifyLateThreadRevocation(reqTicketNo, reqSessionKey, err)
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        // E5 / P1-R2-01 / P1-02: evict cached ticket, drawer, and workspace rail row immediately.
        evictTicketOnAccessError(
          reqTicketNo,
          reqSessionKey,
          status,
          getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
        )
        return
      }
      if (!background) {
        setErrorState({
          ticketNo: reqTicketNo,
          sessionKey: reqSessionKey,
          kind: 'error',
          message: getApiErrorMessage(err, '工单加载失败'),
        })
      } else {
        releaseBgAndRunTrailing()
      }
    }
  }, [ticketNo, allocateSyncSeq, advanceReadCursor, commitTicketSnapshot, evictTicketOnAccessError, isWorkspaceRevoked, notifyLateThreadRevocation, notifyThreadAuthorized])
  loadRef.current = load

  const handleBuyerSync = useCallback(() => {
    if (isWorkspaceRevoked(getAuthSessionScopeKey(useAuthStore.getState()))) return
    void load({ background: true, incremental: true })
  }, [isWorkspaceRevoked, load])
  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)
  useCsDegradedPolling({
    enabled: Boolean(ticketNo && !activeError),
    onPoll: handleBuyerSync,
  })

  // List -> detail immediate sync trigger: whenever the left rail observes newer message/activity/
  // status/receipt for this active ticket (ignoring persistent unreadCount), pull incrementally at once.
  const hasLoadedTicket = Boolean(ticket && ticket.ticketNo === ticketNo)
  useEffect(() => {
    if (!activeRowWatermark || !ticketNo || !hasLoadedTicket) return
    if (activeRowWatermark.sessionKey !== currentSessionKey) return
    if (isWorkspaceRevoked(currentSessionKey)) return
    if (!matchesWorkspaceRoutePath(activeRowWatermark.routePath, `/support/${ticketNo}`)) return
    const current = ticketRef.current
    if (!current || current.ticketNo !== ticketNo) return

    const rowMsgId = activeRowWatermark.lastMessageId ?? 0
    const curMaxId = maxMessageIdOf(current.messages)
    const curLatest = current.messages.length > 0 ? current.messages[current.messages.length - 1] : null
    const curLatestIsEligibleBuyerMsg = Boolean(
      curLatest
      && curLatest.kind === 'message'
      && curLatest.author === 'requester'
      && curLatest.senderType !== 'ai'
      && curLatest.senderType !== 'system',
    )
    const rowActivityMs = Date.parse(activeRowWatermark.lastVisibleActivityAt) || 0
    const curActivityMs = Date.parse(current.lastVisibleActivityAt ?? current.lastActivityAt) || 0
    const curReceiptRead =
      current.channel === 'merchant' && curLatestIsEligibleBuyerMsg && current.peerReadReceipt
        ? current.peerReadReceipt.lastReadMessageId >= curMaxId
        : null
    const receiptDiff =
      current.channel === 'merchant'
      && activeRowWatermark.snapshotStartSeq > lastCommittedReceiptSyncSeqRef.current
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
      || (Boolean(activeRowWatermark.receptionStatus) && activeRowWatermark.receptionStatus !== (current.receptionStatus ?? ''))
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
    void load({ background: true, incremental: true })
  }, [activeRowWatermark, ticketNo, hasLoadedTicket, currentSessionKey, isWorkspaceRevoked, load])

  useEffect(() => {
    visitGenRef.current += 1
    fgLoadGenRef.current += 1
    bgInFlightRef.current = null
    pendingBgSyncRef.current = false
    lastReadSentRef.current = 0
    lastCommittedFetchSeqRef.current = 0
    lastCommittedReceiptSyncSeqRef.current = 0
    lastHandledRowSignatureRef.current = null
    latestSnapshotRef.current = null
    intent.current.reset()
    pendingUnknownReplyRef.current = null
    setWithdrawOpen(false)
    setBusy(false)
    setOptimisticState({ ticketNo, sessionKey: currentSessionKey, items: [] })
    setTicketState(null)
    setErrorState(null)
    if (isWorkspaceRevoked(currentSessionKey)) {
      const rev = workspaceRevocationRef.current
      evictTicketOnAccessError(
        ticketNo,
        currentSessionKey,
        rev?.status,
        rev?.message ?? '无权查看我的咨询列表',
        { notifyWorkspace: false },
      )
      return () => {
        visitGenRef.current += 1
        fgLoadGenRef.current += 1
        bgInFlightRef.current = null
        pendingBgSyncRef.current = false
      }
    }
    void load()
    return () => {
      visitGenRef.current += 1
      fgLoadGenRef.current += 1
      bgInFlightRef.current = null
      pendingBgSyncRef.current = false
    }
  }, [load, ticketNo, currentSessionKey, isWorkspaceRevoked, evictTicketOnAccessError])

  // P1-R2-01: Reload cleanly only after the workspace inbox explicitly recovers in the same session.
  const prevRecoveryRef = useRef<{ sessionKey: string | null; seq: number }>({
    sessionKey: currentSessionKey,
    seq: inboxRecoverySeq,
  })
  useEffect(() => {
    const prev = prevRecoveryRef.current
    prevRecoveryRef.current = { sessionKey: currentSessionKey, seq: inboxRecoverySeq }
    if (
      prev.sessionKey === currentSessionKey
      && inboxRecoverySeq > prev.seq
      && !isWorkspaceRevoked(currentSessionKey)
    ) {
      void load()
    }
  }, [inboxRecoverySeq, currentSessionKey, isWorkspaceRevoked, load])

  const isMerchantChannel = ticket?.channel === 'merchant'
  const readWatermarkMessageId = useMemo(
    () =>
      isMerchantChannel && ticket
        ? findLatestReadWatermarkMessageId(ticket.messages, ticket.peerReadReceipt, 'requester')
        : null,
    [isMerchantChannel, ticket],
  )
  async function reply(body: string, files: File[]) {
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const seq = ++fetchSeqRef.current
    const workspaceSyncStartSeq = allocateSyncSeq()
    const liveTicket = ticketRef.current
    const priorMaxMessageId = maxMessageIdOf(liveTicket?.messages)
    const ownsTicket = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && currentTicketNoRef.current === reqTicketNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      && !isWorkspaceRevoked(reqSessionKey)
    const filesKey = files.map((f) => [f.name, f.size, f.lastModified] as const)
    const filesSig = JSON.stringify(filesKey)
    const readVisibleDisclosure = (targetTicket: RequesterTicket | null | undefined) => {
      const candidate =
        targetTicket?.channel === 'merchant'
          ? resolveSubmittedAiDisclosureVersion(targetTicket.aiEnabled, targetTicket.aiDisclosureVersion)
          : undefined
      // Parity with PreSalesChatPanel (R3 / P1-01): submit aiDisclosureVersion ONLY when the
      // mandatory disclosure banner node is mounted, CSS-visible, unoccluded, and has a positive 2D
      // intersection with visualViewport and all clipping/scrollable ancestors at send time.
      return candidate
        && isDisclosureBannerActuallyVisible(disclosureBannerRef.current, {
          occludedByModal: useAppStore.getState().modalDepth > 0,
        })
        ? candidate
        : undefined
    }
    const currentVisibleDisclosure = readVisibleDisclosure(liveTicket)
    const pending = pendingUnknownReplyRef.current
    const matchingPending =
      pending
      && pending.visitGen === reqVisitGen
      && pending.ticketNo === reqTicketNo
      && pending.body === body
      && pending.filesSig === filesSig
        ? pending
        : null

    let submittedAiDisclosureVersion = currentVisibleDisclosure
    let key: string

    if (matchingPending) {
      if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === currentVisibleDisclosure) {
        submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
        key = matchingPending.idempotencyKey
      } else if (!matchingPending.requiresReconcileBeforeReplay && matchingPending.aiDisclosureVersion === undefined) {
        // Original unknown-outcome send omitted aiDisclosureVersion (human-only path); replaying the
        // exact same key + omitted version prevents duplicates while keeping R3 intact.
        submittedAiDisclosureVersion = undefined
        key = matchingPending.idempotencyKey
      } else {
        // Disclosure visibility/eligibility changed after an unknown outcome (or prior reconcile failed):
        // reconcile against authoritative server state BEFORE issuing any POST so we never rotate
        // Idempotency-Key blindly (duplicate risk) or submit a mismatched body under K1 (409).
        try {
          const reconcileSeq = ++fetchSeqRef.current
          const reconcileSyncStartSeq = allocateSyncSeq()
          const latest = await getMyTicket(reqTicketNo)
          if (!ownsTicket()) return false
          const authoritative = commitTicketSnapshot(reqTicketNo, reqSessionKey, latest, {
            seq: reconcileSeq,
            workspaceSyncStartSeq: reconcileSyncStartSeq,
          })
          // R3 P1-03: backend idempotency hashes attachment SHA-256, which GET does not return.
          // When attachments are present (`attachmentCount > 0`), never misattribute another client's
          // message via GET alone — preserve draft/attachments and rely on exact K1 replay to deduplicate.
          const alreadyCommitted =
            matchingPending.attachmentCount === 0
            && authoritative.messages.some(
              (m) =>
                m.id > matchingPending.priorMaxMessageId
                && m.kind === 'message'
                && m.author === 'requester'
                && m.senderType !== 'ai'
                && m.senderType !== 'system'
                && m.body.trim() === matchingPending.body.trim()
                && m.attachments.length === 0
                && (m.aiDisclosureVersion ?? undefined) === matchingPending.aiDisclosureVersion,
            )
          if (alreadyCommitted) {
            pendingUnknownReplyRef.current = null
            intent.current.reset()
            scrollThreadToBottom()
            advanceReadCursor(reqTicketNo, authoritative, reqSessionKey, reqVisitGen)
            notifyThreadMutated()
            showToast('上一条回复已发送', 'info')
            return true
          }
          if (authoritative.status === 'closed') {
            pendingUnknownReplyRef.current = null
            intent.current.reset()
            showToast('该工单已关闭，无法继续回复', 'error')
            return false
          }
          const authoritativeDisclosure =
            authoritative.channel === 'merchant'
              ? resolveSubmittedAiDisclosureVersion(authoritative.aiEnabled, authoritative.aiDisclosureVersion)
              : undefined
          if (authoritativeDisclosure) {
            const visibleAfterReconcile = readVisibleDisclosure(authoritative)
            if (
              matchingPending.requiresReconcileBeforeReplay
              && matchingPending.aiDisclosureVersion !== undefined
              && currentVisibleDisclosure === matchingPending.aiDisclosureVersion
              && visibleAfterReconcile === matchingPending.aiDisclosureVersion
            ) {
              submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
              key = matchingPending.idempotencyKey
            } else if (
              matchingPending.requiresReconcileBeforeReplay
              && matchingPending.aiDisclosureVersion === undefined
            ) {
              submittedAiDisclosureVersion = undefined
              key = matchingPending.idempotencyKey
            } else {
              disclosureBannerRef.current?.scrollIntoView?.({ block: 'nearest' })
              showToast('上一条发送结果尚未确认，请先查看顶部 AI 告知后再重试，以避免重复发送', 'info')
              return false
            }
          } else {
            // R2 P1-01: NEVER rotate Idempotency-Key when AI is disabled after an unknown-outcome send:
            // a plain GET miss does not prove the original K1 request is not still uploading attachments or
            // waiting on DB locks. Replaying the exact original K1 + original disclosure snapshot keeps
            // deduplication intact, avoids 409, and runs on the human path since server AI is off.
            submittedAiDisclosureVersion = matchingPending.aiDisclosureVersion
            key = matchingPending.idempotencyKey
          }
        } catch (err) {
          if (!ownsTicket()) {
            notifyLateThreadRevocation(reqTicketNo, reqSessionKey, err, { allowEmailVerification: true })
            return false
          }
          const status = (err as { response?: { status?: number } })?.response?.status
          const code = getApiErrorCode(err)
          if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
            pendingUnknownReplyRef.current = null
            evictTicketOnAccessError(
              reqTicketNo,
              reqSessionKey,
              status,
              getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
            )
            return false
          }
          matchingPending.requiresReconcileBeforeReplay = true
          showToast('暂无法核对上一条发送结果，请稍后重试', 'error')
          return false
        }
      }
    } else {
      pendingUnknownReplyRef.current = null
      key = intent.current.for({
        visitGen: reqVisitGen,
        ticketNo: reqTicketNo,
        body,
        aiDisclosureVersion: submittedAiDisclosureVersion,
        files: filesKey,
      })
    }
    const nowIso = new Date().toISOString()
    const clientId = `ticket-opt-${seq}-${Date.now()}`
    const optimisticItem: OptimisticOutgoingMessage = {
      clientId,
      idempotencyKey: key,
      body,
      createdAt: nowIso,
      status: 'sending',
      priorMaxMessageId,
      attachmentCount: files.length,
    }
    setOptimisticState((prev) => ({
      ticketNo: reqTicketNo,
      sessionKey: reqSessionKey,
      items:
        prev.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey
          ? [...prev.items, optimisticItem]
          : [optimisticItem],
    }))
    publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
      optimisticMessage: {
        clientId,
        lastMessage: {
          id: 0,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          preview: formatOptimisticPreviewText(body, files.length),
          hasAttachments: files.length > 0,
          createdAt: nowIso,
        },
        activityAt: nowIso,
        seq: workspaceSyncStartSeq,
      },
    })
    scrollThreadToBottom()
    try {
      const updated = submittedAiDisclosureVersion !== undefined
        ? await replyToTicket(reqTicketNo, body, files, key, { aiDisclosureVersion: submittedAiDisclosureVersion })
        : await replyToTicket(reqTicketNo, body, files, key)
      const stillSameSession =
        getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        && !isWorkspaceRevoked(reqSessionKey)
      if (!ownsTicket()) {
        // P1-02: even after switching away from ticket A, clear THIS send's optimistic preview
        // (and project the confirmed message) so newer messages on A are never permanently masked.
        if (stillSameSession) {
          const latestPreview = buildTicketLastMessagePreview(updated)
          const commitSeq = allocateSyncSeq()
          publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
            clearOptimisticClientId: clientId,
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
            },
          })
          notifyThreadMutated()
        }
        return false
      }
      setOptimisticState((prev) => ({
        ticketNo: reqTicketNo,
        sessionKey: reqSessionKey,
        items:
          prev.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey
            ? prev.items.filter((item) => item.clientId !== clientId)
            : [],
      }))
      publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
        clearOptimisticClientId: clientId,
      })
      const mergedForRead = commitTicketSnapshot(reqTicketNo, reqSessionKey, updated, {
        seq,
        workspaceSyncStartSeq,
        isMutationCommit: true,
      })
      pendingUnknownReplyRef.current = null
      intent.current.reset()
      scrollThreadToBottom()
      advanceReadCursor(reqTicketNo, mergedForRead, reqSessionKey, reqVisitGen)
      notifyThreadMutated()
      return true
    } catch (err) {
      const stillSameSession =
        getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
        && !isWorkspaceRevoked(reqSessionKey)
      if (ownsTicket()) {
        setOptimisticState((prev) => ({
          ticketNo: reqTicketNo,
          sessionKey: reqSessionKey,
          items:
            prev.ticketNo === reqTicketNo && prev.sessionKey === reqSessionKey
              ? prev.items.filter((item) => item.clientId !== clientId)
              : [],
        }))
        publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
          clearOptimisticClientId: clientId,
        })
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = getApiErrorCode(err)
        // P2-R3-01: EMAIL_VERIFICATION_REQUIRED is a write-only business guard; GET remains readable,
        // so keep ticket details & composer draft intact and show guidance instead of evicting.
        if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
          pendingUnknownReplyRef.current = null
          evictTicketOnAccessError(
            reqTicketNo,
            reqSessionKey,
            status,
            getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
          )
          return false
        }
        if (matchingPending || isUnknownSubmissionOutcome(err)) {
          // R2 P1-01: a non-fatal retry rejection (e.g. 429 rate-limit) only proves THIS retry was rejected,
          // NEVER that the prior unknown-outcome K1 failed to commit. Preserve K1, original disclosure snapshot,
          // and initial priorMaxMessageId across non-fatal retries and require reconciliation before next replay.
          pendingUnknownReplyRef.current = {
            visitGen: reqVisitGen,
            ticketNo: reqTicketNo,
            body,
            filesSig,
            attachmentCount: files.length,
            aiDisclosureVersion: matchingPending ? matchingPending.aiDisclosureVersion : submittedAiDisclosureVersion,
            idempotencyKey: matchingPending ? matchingPending.idempotencyKey : key,
            priorMaxMessageId: matchingPending ? matchingPending.priorMaxMessageId : priorMaxMessageId,
            requiresReconcileBeforeReplay: Boolean(matchingPending && !isUnknownSubmissionOutcome(err)),
          }
        } else {
          pendingUnknownReplyRef.current = null
        }
        showToast(getApiErrorMessage(err, '发送失败，请稍后重试'), 'error')
      } else if (stillSameSession) {
        publishThreadProjection(`/support/${reqTicketNo}`, reqSessionKey, {
          clearOptimisticClientId: clientId,
        })
        notifyLateThreadRevocation(reqTicketNo, reqSessionKey, err, { allowEmailVerification: true })
      }
      return false
    }
  }

  async function act(run: () => Promise<RequesterTicket>, failure: string, successMessage?: string) {
    const reqTicketNo = ticketNo
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqVisitGen = visitGenRef.current
    const seq = ++fetchSeqRef.current
    const workspaceSyncStartSeq = allocateSyncSeq()
    const ownsTicket = () =>
      mountedRef.current
      && visitGenRef.current === reqVisitGen
      && currentTicketNoRef.current === reqTicketNo
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey
      && !isWorkspaceRevoked(reqSessionKey)
    setBusy(true)
    try {
      const updated = await run()
      if (ownsTicket()) {
        commitTicketSnapshot(reqTicketNo, reqSessionKey, updated, {
          seq,
          workspaceSyncStartSeq,
          isMutationCommit: true,
        })
        notifyThreadMutated()
        if (successMessage) showToast(successMessage, 'info')
      }
    } catch (err) {
      if (ownsTicket()) {
        const status = (err as { response?: { status?: number } })?.response?.status
        const code = getApiErrorCode(err)
        if ((status === 403 && code !== 'EMAIL_VERIFICATION_REQUIRED') || status === 404 || status === 401) {
          evictTicketOnAccessError(
            reqTicketNo,
            reqSessionKey,
            status,
            getApiErrorMessage(err, status === 404 ? '该工单不存在或无权查看' : '无权查看该工单'),
          )
          return
        }
        showToast(getApiErrorMessage(err, failure), 'error')
        void load()
      } else {
        notifyLateThreadRevocation(reqTicketNo, reqSessionKey, err, { allowEmailVerification: true })
      }
    } finally {
      if (ownsTicket()) setBusy(false)
    }
  }

  if (activeError?.kind === 'not_found') {
    const notFoundBackLabel = safeReturn.isSupportList ? '返回我的咨询' : safeReturn.returnLabel
    return (
      <div
        className={
          inDesktopWorkspace
            ? 'card flex-1 min-h-0 flex flex-col items-center justify-center'
            : 'card max-w-3xl mx-auto'
        }
        data-testid="support-ticket-not-found"
      >
        <EmptyState
          icon={Headset}
          spotIcon="empty-support"
          title="工单不存在或无权查看"
          description={activeError.message}
          action={
            <SupportBackLink
              backTarget={safeReturn}
              className="btn-secondary btn-sm"
              data-testid="support-ticket-back-link"
            >
              {notFoundBackLabel}
            </SupportBackLink>
          }
        />
      </div>
    )
  }
  if (activeError) {
    const workspaceCurrentlyRevoked = Boolean(
      workspaceRevocation
      && workspaceRevocation.scope === 'workspace'
      && workspaceRevocation.sessionKey === currentSessionKey,
    )
    return (
      <div
        className={
          inDesktopWorkspace
            ? 'card flex-1 min-h-0 flex flex-col items-center justify-center'
            : 'max-w-3xl mx-auto flex flex-col gap-3'
        }
      >
        {!inDesktopWorkspace && (
          <SupportBackLink
            backTarget={safeReturn}
            className="inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] self-start"
            data-testid="support-ticket-back-link"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            {safeReturn.returnLabel}
          </SupportBackLink>
        )}
        <div className={inDesktopWorkspace ? undefined : 'card'}>
          <ErrorState
            title="无法打开工单"
            description={activeError.message}
            onRetry={
              workspaceCurrentlyRevoked
                ? (inDesktopWorkspace ? retryWorkspaceInbox : undefined)
                : () => void load()
            }
            testId="support-ticket-error"
          />
        </div>
      </div>
    )
  }
  if (!ticket) return <SupportTicketSkeleton inDesktopWorkspace={inDesktopWorkspace} />

  const closed = ticket.status === 'closed'
  const canRequestHuman = Boolean(
    isMerchantChannel
    && ticket.status === 'open'
    && !ticket.escalatedAt
    && ticket.aiEnabled
    && ticket.receptionStatus !== 'waiting_human'
    && ticket.receptionStatus !== 'human_active',
  )
  const triggerHandoff = () => {
    void act(() => handoffTicket(ticketNo), '转人工失败，请稍后重试', '已转人工客服接待，请稍候')
  }
  const triggerConfirmResolved = () => {
    void act(() => confirmTicket(ticketNo), '操作失败')
  }
  const triggerEscalate = () => {
    void act(() => escalateTicket(ticketNo), '申请失败')
  }

  return (
    <div
      className={
        inDesktopWorkspace
          ? 'fade-in flex-1 min-h-0 flex items-stretch gap-4 w-full'
          : 'fade-in max-w-3xl mx-auto flex flex-col gap-4'
      }
      data-testid="support-ticket-page"
    >
      {/* Unified center-column reconciliation slot so <TicketThread> & <ReplyComposer> never unmount across 1024px / 1280px resizes.
          Uses overflow-y-auto fallback inside workspace so short desktop heights with banners & long titles never clip latest messages or submit button (P1-01). */}
      <div
        className={
          inDesktopWorkspace
            ? 'card !p-0 flex-1 min-w-0 min-h-0 flex flex-col overflow-y-auto overscroll-contain'
            : 'flex flex-col gap-4'
        }
      >
        {!inDesktopWorkspace || !safeReturn.isSupportList ? (
          <div className={inDesktopWorkspace ? 'shrink-0 px-4 pt-2.5 pb-1 flex items-center' : undefined}>
            <SupportBackLink
              backTarget={safeReturn}
              className="inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              data-testid="support-ticket-back-link"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              {safeReturn.returnLabel}
            </SupportBackLink>
          </div>
        ) : null}

        <section
          className={
            inDesktopWorkspace
              ? `shrink-0 ${isMerchantChannel ? '' : 'border-b border-[var(--color-border)] '}bg-[var(--color-surface)] px-4 pt-2.5 ${isMerchantChannel ? 'pb-1.5' : 'pb-2.5'} flex flex-col gap-1.5`
              : 'card p-4 sm:p-5 flex flex-col gap-2.5'
          }
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <ConversationAvatar
                kind={isMerchantChannel ? 'merchant' : 'platform'}
                name={ticket.merchantName}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <h1
                  title={inDesktopWorkspace ? ticket.subject : undefined}
                  className={`font-heading font-bold text-[var(--color-text)] break-words ${
                    inDesktopWorkspace ? 'text-[15px] leading-5 line-clamp-2' : 'text-lg'
                  }`}
                >
                  {ticket.subject}
                </h1>
                <div className={`mt-0.5 text-xs ${CHAT_MUTED_TEXT_CLASS} flex flex-wrap gap-x-3 gap-y-0.5`}>
                  <span>{ticket.ticketNo}</span>
                  <span>{categoryLabel(ticket.category)}{ticket.requesterRole === 'merchant' ? ' · 以商家身份' : ''}</span>
                  {ticket.merchantName && <span>店铺 {ticket.merchantName}</span>}
                  {!inDesktopWorkspace && ticket.order && <span>关联订单 {ticket.order.orderNo ?? `#${ticket.order.id}`}</span>}
                  {!inDesktopWorkspace && <span>提交于 {formatTime(ticket.createdAt)}</span>}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap sm:justify-end">
              {isMerchantChannel && (
                <ShopCsPresenceBadge
                  shopCsStatus={ticket.shopCsStatus}
                  aiEnabled={Boolean(ticket.aiEnabled)}
                  variant="pill"
                />
              )}
              {isMerchantChannel && ticket.receptionStatus && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${RECEPTION_STATUS_TONE[ticket.receptionStatus]}`}
                  data-testid="support-reception-status"
                >
                  {RECEPTION_STATUS_LABELS[ticket.receptionStatus]}
                </span>
              )}
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[ticket.status]}`} data-testid="support-status">
                {STATUS_LABELS[ticket.status]}
              </span>
              {inDesktopWorkspace && canRequestHuman && (
                <button
                  type="button"
                  className="btn-secondary btn-sm inline-flex items-center gap-1 !py-1 !px-2.5 text-xs"
                  disabled={busy}
                  onClick={triggerHandoff}
                  data-testid="support-handoff"
                >
                  <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  转人工客服
                </button>
              )}
              {inDesktopWorkspace && !isWideDesktop && (
                <button
                  type="button"
                  onClick={() => setContextDrawerOpen(!contextDrawerOpen)}
                  aria-expanded={contextDrawerOpen}
                  data-testid="workspace-context-drawer-toggle"
                  className="btn-secondary btn-sm inline-flex items-center gap-1.5 !py-1 !px-2.5 text-xs"
                >
                  <PanelRight className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>工单详情</span>
                  {ticket.status === 'resolved' && (
                    <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--color-primary)]" />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Standalone <1024px handoff banner */}
          {!inDesktopWorkspace && canRequestHuman && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-xs">
              <span className="text-[var(--color-text-muted)]">需要店铺人工客服直接沟通？点击即可转人工（不影响工单状态与平台介入计时）。</span>
              <button
                type="button"
                className="btn-secondary btn-sm inline-flex items-center gap-1"
                disabled={busy}
                onClick={triggerHandoff}
                data-testid="support-handoff"
              >
                <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                转人工客服
              </button>
            </div>
          )}

          {!inDesktopWorkspace && ticket.status === 'resolved' && (
            <div className="mt-1 rounded-xl bg-[var(--color-success-bg)] px-3 py-2.5 text-sm text-[var(--color-success-text)] flex flex-wrap items-center justify-between gap-2">
              <span>{ticket.channel === 'merchant' && !ticket.escalatedAt ? '店铺' : '平台'}已标记为已解决{ticket.autoCloseAt ? `，${formatTime(ticket.autoCloseAt)} 后无回复将自动关闭` : ''}。仍有问题可继续回复。</span>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={triggerConfirmResolved}>
                问题已解决
              </button>
            </div>
          )}
          {!inDesktopWorkspace && ticket.channel === 'merchant' && !closed && (
            <TicketEscalationBar ticket={ticket} busy={busy} onEscalate={triggerEscalate} />
          )}
        </section>

        {/* Standalone <1024px sticky AI disclosure banner: preserves verbatim full v1.2 copy, stays visible
            below navbar / inside visualViewport (including 768-1023px tablet & non-zero offsetTop) when
            scrolling to ReplyComposer or opening soft keyboard, and auto-collapses optional details. */}
        {!inDesktopWorkspace && isMerchantChannel && (
          <div
            className="sticky z-20 rounded-xl bg-[var(--color-background)]"
            style={{ top: `calc(var(--safe-top) + ${ticketDisclosureTopPx}px)` }}
            data-testid="support-ticket-disclosure-sticky"
          >
            <AiDisclosureBanner
              aiEnabled={ticket.aiEnabled}
              aiDisclosureVersion={ticket.aiDisclosureVersion}
              serviceHoursText={ticket.serviceHoursText}
              hideServiceHours={mobileTicketKeyboardOpen}
              compact
              copyVariant="full"
              ultraCompact={mobileTicketUltraCompact}
              expandable={!mobileTicketKeyboardOpen}
              bannerRef={disclosureBannerRef}
            />
          </div>
        )}

        {/* Keep AI disclosure banner sticky & visible inside desktop workspace even when short screens scroll to the composer */}
        {inDesktopWorkspace && isMerchantChannel && (
          <div className="sticky top-0 z-10 shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 pb-2">
            <AiDisclosureBanner
              aiEnabled={ticket.aiEnabled}
              aiDisclosureVersion={ticket.aiDisclosureVersion}
              serviceHoursText={ticket.serviceHoursText}
              hideServiceHours={isWideDesktop}
              compact
              expandable
              bannerRef={disclosureBannerRef}
            />
          </div>
        )}

        <section
          className={
            inDesktopWorkspace
              ? 'flex-1 basis-0 min-h-[160px] flex flex-col bg-[var(--color-background)]'
              : 'card p-0 overflow-hidden'
          }
        >
          <div
            ref={threadScrollRef}
            onScroll={handleThreadScroll}
            className={
              inDesktopWorkspace
                ? 'relative flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 sm:p-4'
                : 'relative max-h-[min(52dvh,480px)] sm:max-h-[520px] overflow-y-auto p-4 sm:p-5'
            }
            data-testid="support-message-list"
          >
            <div ref={threadContentRef}>
              <TicketThread
                items={requesterThread(ticket.messages, ticket.merchantName)}
                scope="requester"
                ticketNo={ticket.ticketNo}
                showAiHandoff={canRequestHuman}
                handoffBusy={busy}
                onRequestHuman={triggerHandoff}
                readWatermarkMessageId={readWatermarkMessageId}
                optimisticItems={visibleOptimisticItems}
              />
            </div>
          </div>
        </section>

        {closed ? (
          <p
            className={
              inDesktopWorkspace
                ? 'shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3 text-center text-sm text-[var(--color-text-muted)]'
                : 'text-center text-sm text-[var(--color-text-muted)]'
            }
          >
            工单已关闭。如有新问题，请
            <Link
              to="/support/new"
              replace
              state={forwardedReturnState}
              className="text-[var(--color-primary)]"
            >
              新建工单
            </Link>
            。
          </p>
        ) : (
          <section
            className={
              inDesktopWorkspace
                ? 'shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 flex flex-col gap-2'
                : 'card p-4 sm:p-5 flex flex-col gap-3'
            }
          >
            {/* Keyed by session + ticketNo so account switch (P0-15) synchronously clears draft & attachments. */}
            <ReplyComposer
              key={`${currentSessionKey ?? 'guest'}:${ticket.ticketNo}`}
              onSubmit={reply}
              submitLabel="发送回复"
              compact={inDesktopWorkspace}
              clearWhileSending
            />
            {!inDesktopWorkspace && (
              <div className="flex justify-end">
                <button type="button" className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer" disabled={busy} onClick={() => setWithdrawOpen(true)}>
                  撤回工单
                </button>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Fixed 3rd-column context rail at >=1280px */}
      {inDesktopWorkspace && isWideDesktop ? (
        <SupportTicketContextRail
          ticket={ticket}
          busy={busy}
          onConfirmResolved={triggerConfirmResolved}
          onEscalate={triggerEscalate}
          onRequestWithdraw={() => setWithdrawOpen(true)}
        />
      ) : null}

      {/* Collapsible context drawer at 1024–1279px (keyed by session + ticketNo for P0-15). */}
      {inDesktopWorkspace && !isWideDesktop ? (
        <SupportTicketContextDrawer
          key={`support-ticket-context-drawer:${drawerScopeKey}`}
          open={contextDrawerOpen}
          onOpenChange={setContextDrawerOpen}
          ticket={ticket}
          busy={busy}
          onConfirmResolved={triggerConfirmResolved}
          onEscalate={triggerEscalate}
          onRequestWithdraw={() => setWithdrawOpen(true)}
        />
      ) : null}

      <ConfirmDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="撤回工单？"
        description="撤回后工单将关闭，不能再回复。"
        confirmLabel="撤回"
        tone="danger"
        onConfirm={() => { setWithdrawOpen(false); void act(() => withdrawTicket(ticketNo), '撤回失败') }}
      />
    </div>
  )
}
