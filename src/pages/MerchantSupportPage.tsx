import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AlertCircle, ArrowRight, Bot, Headset, MessageCircle, RefreshCw, Sparkles, Users } from 'lucide-react'
import { fetchMeWithRoleHealing } from '../api/auth'
import {
  createStaffInvite,
  getMemberSelf,
  getMerchantCsSummary,
  getStaffOverview,
  leaveShop,
  listMemberTickets,
  removeStaff,
  revokeStaffInvite,
  type MemberView,
} from '../api/merchantSupport'
import { listMerchantPreSales, type MerchantPreSalesView } from '../api/preSales'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { hasMerchantCapability } from '../auth/merchantAccess'
import { getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from '../auth/sessionContext'
import { useCsDegradedPolling } from '../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useMerchantCsPresence } from '../hooks/useMerchantCsPresence'
import { useIsDesktopViewport, useIsWideDesktopViewport } from '../hooks/useMediaQuery'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { copyToClipboard } from '../utils/clipboard'
import { formatBadgeCount } from '../utils/orderAttention'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import SideSheet from '../components/ui/SideSheet'
import { Skeleton, TableSkeleton } from '../components/ui/Skeleton'
import { MERCHANT_SUPPORT_ENTRY_LABEL } from '../components/support/SupportEntryLinks'
import {
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
} from '../components/support/chatStyles'
import {
  applyThreadPreviewOverlay,
  mergeThreadPreviewOverlay,
  type ThreadPreviewOverlay,
  type ThreadPreviewProjectionUpdate,
} from '../components/support/threadPreviewOverlay'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from '../components/support/supportLabels'
import MerchantShell from '../components/merchant/MerchantShell'
import MerchantAfterSalesPane from '../components/merchant/MerchantAfterSalesPane'
import MerchantPreSalesSheet from '../components/merchant/MerchantPreSalesSheet'
import MerchantCsDutyBar from '../components/merchant/MerchantCsDutyBar'
import MerchantCsTeamPresenceStrip, {
  MerchantMemberPresenceBadge,
} from '../components/merchant/MerchantCsTeamPresenceStrip'
import MerchantCsSharedReadControl from '../components/merchant/MerchantCsSharedReadControl'
import type {
  MerchantProjectionAuthGuard,
  MerchantRowWatermark,
  MerchantThreadRevocationReason,
  MerchantThreadScopeSnapshot,
  MerchantThreadUnreadableWatermark,
} from '../components/merchant/merchantWorkbenchTypes'
import type {
  DutyStatusUpdateResult,
  MemberTicketSummary,
  MerchantMemberSelf,
  MerchantShopPresenceView,
  MerchantStaffCsSummary,
  MerchantSupportLastMessagePreview,
  Page,
  PreSalesLastMessagePreview,
  PreSalesMerchantListItem,
  StaffOverview,
  TicketStatus,
} from '../types/support'

const PAGE_SIZE = 20
type WorkbenchChannel = 'after_sales' | 'pre_sales'

const VIEWS: Array<[MemberView, string]> = [
  ['active', '未关闭'],
  ['waiting_human', '待人工'],
  ['claimed_by_me', '我接待的'],
  ['mine', '分派给我'],
  ['unassigned', '未分派'],
  ['escalated', '平台已介入'],
  ['closed', '已关闭'],
]
const PRE_SALES_VIEWS: Array<[MerchantPreSalesView, string]> = [
  ['active', '进行中'],
  ['waiting_human', '待人工'],
  ['mine', '我接待的'],
  ['closed', '已关闭'],
  ['all', '全部'],
]
const MEMBER_STATUS: Record<TicketStatus, string> = {
  open: '待回复',
  waiting_requester: '等待买家',
  resolved: '已解决',
  closed: '已关闭',
}

/**
 * Full-screen responsive dual-channel customer service workbench (order after-sales + pre-sales)
 * shared by the shop owner and its staff.
 * - `>=1280px`: 3-column (left list rail + center chat + right order/product context rail)
 * - `1024–1279px`: 2-column (left list rail + center chat + collapsible context drawer)
 * - `<1024px`: single-column list/chat drill-down + collapsible context drawer
 */
export default function MerchantSupportPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const paramsRef = useRef(params)
  paramsRef.current = params

  const showToast = useAppStore((s) => s.showToast)
  const merchantSupportSummary = useAppStore((s) => s.merchantSupportSummary)
  const merchantSupportSummaryStatus = useAppStore((s) => s.merchantSupportSummaryStatus)
  const merchantSupportSummaryScope = useAppStore((s) => s.merchantSupportSummaryScope)
  const merchantSupportSummaryForbiddenScope = useAppStore((s) => s.merchantSupportSummaryForbiddenScope)
  const merchantSupportSummaryForbiddenReason = useAppStore((s) => s.merchantSupportSummaryForbiddenReason)
  const confirmMerchantSupportScope = useAppStore((s) => s.confirmMerchantSupportScope)
  const getMerchantSupportForbiddenGen = useAppStore((s) => s.getMerchantSupportForbiddenGen)
  const refreshMerchantSupportSummary = useAppStore((s) => s.refreshMerchantSupportSummary)
  const invalidateMerchantSupportSummary = useAppStore((s) => s.invalidateMerchantSupportSummary)

  const user = useAuthStore((s) => s.user)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const effectiveSessionKey = currentSessionKey ?? (user ? `user:${user.id}` : null)

  const isDesktopWorkbench = useIsDesktopViewport()
  const isWideDesktop = useIsWideDesktopViewport()
  const isWideWorkbench = isDesktopWorkbench && isWideDesktop
  const workbenchColumns = !isDesktopWorkbench ? '1' : isWideWorkbench ? '3' : '2'

  const [selfState, setSelfState] = useState<{ sessionKey: string | null; self: MerchantMemberSelf } | null>(null)
  const [fatalState, setFatalState] = useState<{ sessionKey: string | null; message: string; retryable: boolean } | null>(null)
  const [csSummaryState, setCsSummaryState] = useState<{ sessionKey: string | null; merchantId: number; data: MerchantStaffCsSummary } | null>(null)

  const self = selfState && selfState.sessionKey === currentSessionKey ? selfState.self : null
  const fatal = fatalState && fatalState.sessionKey === currentSessionKey ? fatalState : null
  const csSummary =
    csSummaryState && self && csSummaryState.sessionKey === currentSessionKey && csSummaryState.merchantId === self.merchantId
      ? csSummaryState.data
      : null

  // Verified summary scope matching (P1-05): never reuse a different shop's or different tenure's summary.
  const summaryMatchesSelf = Boolean(
    self
    && effectiveSessionKey
    && merchantSupportSummaryScope
    && merchantSupportSummaryScope.sessionKey === effectiveSessionKey
    && (merchantSupportSummaryScope.merchantId === null || merchantSupportSummaryScope.merchantId === self.merchantId)
    && (
      !self.dutyTenureKey
      || merchantSupportSummaryScope.dutyTenureKey === null
      || merchantSupportSummaryScope.dutyTenureKey === self.dutyTenureKey
    ),
  )
  const unread = summaryMatchesSelf ? merchantSupportSummary : null
  // P0-02: detect authoritative summary 200 confirming a DIFFERENT shop or duty tenure in the same session.
  // Even when `/self`, list, and detail refreshes are transiently offline, old shop protected content MUST be evicted immediately.
  const summaryConfirmedDifferentScope = Boolean(
    self
    && effectiveSessionKey
    && merchantSupportSummaryStatus === 'ready'
    && merchantSupportSummaryScope
    && merchantSupportSummaryScope.sessionKey === effectiveSessionKey
    && (
      (merchantSupportSummaryScope.merchantId !== null && merchantSupportSummaryScope.merchantId !== self.merchantId)
      || (
        Boolean(self.dutyTenureKey)
        && merchantSupportSummaryScope.dutyTenureKey !== null
        && merchantSupportSummaryScope.dutyTenureKey !== self.dutyTenureKey
      )
    ),
  )
  const confirmedSummaryScopeKey =
    merchantSupportSummaryStatus === 'ready' && merchantSupportSummaryScope
      ? `${merchantSupportSummaryScope.sessionKey}:${merchantSupportSummaryScope.merchantId ?? ''}:${merchantSupportSummaryScope.dutyTenureKey ?? ''}`
      : null
  const scopeTransitionAttemptRef = useRef<{ targetSummaryScopeKey: string; count: number } | null>(null)
  // P0-03: detect current-scope authoritative 403/404 summary revocation strictly matching active (session, merchantId, dutyTenureKey).
  const currentScopeSummaryForbidden = Boolean(
    self
    && effectiveSessionKey
    && merchantSupportSummaryStatus === 'forbidden'
    && merchantSupportSummaryForbiddenScope
    && merchantSupportSummaryForbiddenScope.sessionKey === effectiveSessionKey
    && (merchantSupportSummaryForbiddenScope.merchantId === null || merchantSupportSummaryForbiddenScope.merchantId === self.merchantId)
    && (
      !self.dutyTenureKey
      || merchantSupportSummaryForbiddenScope.dutyTenureKey === null
      || merchantSupportSummaryForbiddenScope.dutyTenureKey === self.dutyTenureKey
    ),
  )
  const summarySettledForSelf = Boolean(
    self
    && (
      (merchantSupportSummaryStatus === 'ready' && summaryMatchesSelf)
      || merchantSupportSummaryStatus === 'error'
      || merchantSupportSummaryStatus === 'forbidden'
    ),
  )

  // Centralized URL & Channel Controller (P1-04):
  // - Single active detail pane strictly enforced (if both ?ticket and ?preSales appear, normalize atomically).
  // - Explicit URL params always take precedence over bare-entry auto-routing.
  const rawChannelParam = params.get('channel')
  const rawTicketParam = params.get('ticket')
  const rawPreSalesParam = params.get('preSales')
  const hasBothThreadParams = Boolean(rawTicketParam && rawPreSalesParam)

  const resolvedUrlTicketNo = hasBothThreadParams
    ? (rawChannelParam === 'pre_sales' ? null : rawTicketParam)
    : rawTicketParam
  const resolvedUrlPreSalesNo = hasBothThreadParams
    ? (rawChannelParam === 'pre_sales' ? rawPreSalesParam : null)
    : rawPreSalesParam

  // Normalize conflicting dual URL parameters in one atomic replace so two detail panes can never coexist.
  useEffect(() => {
    if (!hasBothThreadParams) return
    setParams((prev) => {
      if (!prev.has('ticket') || !prev.has('preSales')) return prev
      const next = new URLSearchParams(prev)
      if (next.get('channel') === 'pre_sales') {
        next.delete('ticket')
      } else {
        next.delete('preSales')
        if (next.get('channel') === 'pre_sales') next.delete('channel')
      }
      return next
    }, { replace: true })
  }, [hasBothThreadParams, setParams])

  const explicitChannelFromUrl: WorkbenchChannel | null = resolvedUrlPreSalesNo
    ? 'pre_sales'
    : resolvedUrlTicketNo
      ? 'after_sales'
      : rawChannelParam === 'pre_sales'
        ? 'pre_sales'
        : rawChannelParam === 'after_sales'
          ? 'after_sales'
          : null
  const hasExplicitUrlTarget = explicitChannelFromUrl !== null

  const [memoryChannel, setMemoryChannel] = useState<WorkbenchChannel>(() => explicitChannelFromUrl ?? 'after_sales')
  const channel: WorkbenchChannel = explicitChannelFromUrl ?? memoryChannel

  const autoRouteScopeKey = self
    ? `${effectiveSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? self.memberRole}`
    : null
  const userNavGenRef = useRef(0)
  const lastAutoRouteScopeRef = useRef<string | null>(autoRouteScopeKey)
  const [autoRouteDoneScope, setAutoRouteDoneScope] = useState<string | null>(null)

  if (lastAutoRouteScopeRef.current !== autoRouteScopeKey) {
    lastAutoRouteScopeRef.current = autoRouteScopeKey
    userNavGenRef.current = 0
  }

  // Reset memory channel & auto-route completion cleanly on shop / tenure / account switch.
  useEffect(() => {
    setAutoRouteDoneScope(null)
    if (!hasExplicitUrlTarget) {
      setMemoryChannel('after_sales')
    }
  }, [autoRouteScopeKey]) // eslint-disable-line react-hooks/exhaustive-deps -- intentionally scoped to shop/tenure identity changes

  const awaitingAutoRoute = Boolean(
    self
    && effectiveSessionKey
    && autoRouteScopeKey
    && !hasExplicitUrlTarget
    && userNavGenRef.current === 0
    && autoRouteDoneScope !== autoRouteScopeKey,
  )

  // Bare-entry auto-route gate (P1-04): wait for scoped summary to settle, re-check live URL and
  // userNavGenRef, and switch channel in memory (never polluting URL with `?channel=`).
  useEffect(() => {
    if (!awaitingAutoRoute || !autoRouteScopeKey || !summarySettledForSelf) return
    const liveParams = paramsRef.current
    const stillBare =
      !liveParams.get('channel')
      && !liveParams.get('ticket')
      && !liveParams.get('preSales')
      && userNavGenRef.current === 0
    if (stillBare) {
      const preWaiting = unread?.preSalesWaitingHuman ?? 0
      const afterWaiting = unread?.afterSalesWaitingHuman ?? 0
      if (preWaiting > 0 && afterWaiting === 0) {
        setMemoryChannel('pre_sales')
      } else {
        setMemoryChannel('after_sales')
      }
    }
    setAutoRouteDoneScope(autoRouteScopeKey)
  }, [awaitingAutoRoute, autoRouteScopeKey, summarySettledForSelf, unread])

  // After-sales list state (includes `snapshotStartSeq` for P1-03 3-domain overlay arbitration)
  const [view, setView] = useState<MemberView>('active')
  const [page, setPage] = useState(1)
  const [dataState, setDataState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MemberView
    page: number
    snapshotStartSeq: number
    exemptedTargetNos: ReadonlySet<string>
    data: Page<MemberTicketSummary>
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MemberView
    page: number
    message: string
  } | null>(null)

  // Pre-sales list state (includes `snapshotStartSeq` for P1-03 3-domain overlay arbitration)
  const [preSalesView, setPreSalesView] = useState<MerchantPreSalesView>('active')
  const [preSalesPage, setPreSalesPage] = useState(1)
  const [preSalesDataState, setPreSalesDataState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MerchantPreSalesView
    page: number
    snapshotStartSeq: number
    exemptedTargetNos: ReadonlySet<string>
    data: Page<PreSalesMerchantListItem>
  } | null>(null)
  const [preSalesErrorState, setPreSalesErrorState] = useState<{
    sessionKey: string | null
    merchantId: number
    view: MerchantPreSalesView
    page: number
    message: string
  } | null>(null)

  // Parent-owned Conversation Auth & Sync Controller state (P0-02 + P1-03)
  const workbenchSyncSeqRef = useRef(0)
  const allocateSyncSeq = useCallback(() => {
    workbenchSyncSeqRef.current += 1
    return workbenchSyncSeqRef.current
  }, [])
  const bulkAuthGenRef = useRef(0)
  const [bulkAuthGen, setBulkAuthGen] = useState(0)
  const [revokedThreadGens, setRevokedThreadGens] = useState<Record<string, number>>({})
  /**
   * Independent reactive per-thread list downgrade generation (`R7 P0-01`/`P1-01`).
   * Bumped whenever a list response confirms a real downgrade for `(channel, targetNo)` so the open
   * detail pane synchronously gates out revoked full-text and triggers re-auth even if a same-batch
   * follow-up list omits the row (making `observedRowWatermark` become `null`).
   */
  const [listDowngradeGens, setListDowngradeGens] = useState<Record<string, number>>({})
  const [afterSalesOverlays, setAfterSalesOverlays] = useState<
    Record<string, ThreadPreviewOverlay<MerchantSupportLastMessagePreview>>
  >({})
  const [preSalesOverlays, setPreSalesOverlays] = useState<
    Record<string, ThreadPreviewOverlay<PreSalesLastMessagePreview>>
  >({})
  const afterSalesOverlaysRef = useRef(afterSalesOverlays)
  afterSalesOverlaysRef.current = afterSalesOverlays
  const preSalesOverlaysRef = useRef(preSalesOverlays)
  preSalesOverlaysRef.current = preSalesOverlays
  const dataStateRef = useRef(dataState)
  dataStateRef.current = dataState
  const preSalesDataStateRef = useRef(preSalesDataState)
  preSalesDataStateRef.current = preSalesDataState
  const targetRevocationGensRef = useRef<Record<string, number>>({})
  /**
   * Tracks per-thread `(channel, targetNo)` readability & unreadable activity watermark in the current scope
   * (`R4 P1-01`/`P1-02` + `R5 P0-01`).
   * - Identical repeated `canReadFullText: false` snapshots with unchanged activity & fields do NOT bump
   *   `targetRevocationGensRef` (preventing re-auth loops and spurious claim invalidation).
   * - Transitions `true -> false`, wiping an active overlay, or ANY strictly newer unreadable activity /
   *   changed unreadable snapshot state MUST advance the watermark and bump `targetRevocationGensRef` so
   *   delayed claim/detail 200 responses from before the revocation can NEVER resurrect protected text.
   */
  const threadListAuthStateRef = useRef<Record<string, {
    canReadFullText: boolean
    unreadableActivityMs: number
    unreadableSnapshotStartSeq: number
    unreadableSignature: string | null
  }>>({})
  /**
   * Per-thread list request watermark for target-level revocations (`R5 P1-01`).
   * Instead of discarding an entire channel's initial/in-flight list (which drops all other threads
   * and stalls deep-link cold starts on `<TableSkeleton />`), any list response with `reqId <= entry.reqId`
   * scrubs/redacts ONLY the revoked thread in-place while preserving all other threads.
   */
  const threadRevokedAtListReqIdRef = useRef<Record<string, {
    reqId: number
    revokedAtSyncSeq: number
    reason: MerchantThreadRevocationReason
  }>>({})
  const getTargetRevocationGen = useCallback((targetChannel: WorkbenchChannel, targetNo: string): number => (
    targetRevocationGensRef.current[`${targetChannel}:${targetNo}`] ?? 0
  ), [])
  const bumpTargetRevocationGen = useCallback((targetChannel: WorkbenchChannel, targetNo: string): number => {
    const key = `${targetChannel}:${targetNo}`
    const next = (targetRevocationGensRef.current[key] ?? 0) + 1
    targetRevocationGensRef.current[key] = next
    return next
  }, [])
  const getTargetUnreadableWatermark = useCallback((
    targetChannel: WorkbenchChannel,
    targetNo: string,
  ): MerchantThreadUnreadableWatermark | undefined => {
    const entry = threadListAuthStateRef.current[`${targetChannel}:${targetNo}`]
    if (!entry || (entry.unreadableActivityMs <= 0 && entry.unreadableSnapshotStartSeq <= 0)) return undefined
    return {
      activityMs: entry.unreadableActivityMs,
      snapshotStartSeq: entry.unreadableSnapshotStartSeq,
    }
  }, [])
  const getAfterSalesTargetRevocationGen = useCallback((targetNo: string) => (
    getTargetRevocationGen('after_sales', targetNo)
  ), [getTargetRevocationGen])
  const getPreSalesTargetRevocationGen = useCallback((targetNo: string) => (
    getTargetRevocationGen('pre_sales', targetNo)
  ), [getTargetRevocationGen])
  const getAfterSalesUnreadableWatermark = useCallback((targetNo: string) => (
    getTargetUnreadableWatermark('after_sales', targetNo)
  ), [getTargetUnreadableWatermark])
  const getPreSalesUnreadableWatermark = useCallback((targetNo: string) => (
    getTargetUnreadableWatermark('pre_sales', targetNo)
  ), [getTargetUnreadableWatermark])

  const [staffOpen, setStaffOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [staleSheetGuard, setStaleSheetGuard] = useState<{
    merchantId: number
    ticketNo: string | null
    preSalesNo: string | null
  } | null>(null)

  const openNo = resolvedUrlTicketNo
  const openPreSalesNo = resolvedUrlPreSalesNo
  const openNoRef = useRef<string | null>(openNo)
  openNoRef.current = openNo
  const openPreSalesNoRef = useRef<string | null>(openPreSalesNo)
  openPreSalesNoRef.current = openPreSalesNo

  const effectiveOpenNo =
    staleSheetGuard && self && staleSheetGuard.merchantId === self.merchantId && staleSheetGuard.ticketNo === openNo
      ? null
      : openNo
  const effectiveOpenPreSalesNo =
    staleSheetGuard && self && staleSheetGuard.merchantId === self.merchantId && staleSheetGuard.preSalesNo === openPreSalesNo
      ? null
      : openPreSalesNo

  // Single active detail pane invariant
  const activeThread:
    | { channel: 'after_sales'; targetNo: string }
    | { channel: 'pre_sales'; targetNo: string }
    | null = effectiveOpenNo
    ? { channel: 'after_sales', targetNo: effectiveOpenNo }
    : effectiveOpenPreSalesNo
      ? { channel: 'pre_sales', targetNo: effectiveOpenPreSalesNo }
      : null

  useEffect(() => {
    if (staleSheetGuard && openNo === null && openPreSalesNo === null) {
      setStaleSheetGuard(null)
    }
  }, [staleSheetGuard, openNo, openPreSalesNo])

  const accessGenRef = useRef(0)
  const selfRequestRef = useRef(0)
  const listRequestRef = useRef(0)
  const listFilterGenRef = useRef(0)
  const foregroundListRequestRef = useRef(0)
  const committedListSeqRef = useRef(0)
  const activeListRequestsRef = useRef<Set<number>>(new Set())
  const dataHasSharedReadonlyRef = useRef(false)
  const activeFilterRef = useRef({ view, page })
  activeFilterRef.current = { view, page }

  const preSalesReqRef = useRef(0)
  const preSalesFilterGenRef = useRef(0)
  const preSalesForegroundReqRef = useRef(0)
  const preSalesCommittedSeqRef = useRef(0)
  const activePreSalesRequestsRef = useRef<Set<number>>(new Set())
  const preSalesHasSharedReadonlyRef = useRef(false)
  const activePreSalesFilterRef = useRef({ view: preSalesView, page: preSalesPage })
  activePreSalesFilterRef.current = { view: preSalesView, page: preSalesPage }

  const channelRef = useRef<WorkbenchChannel>(channel)
  channelRef.current = channel
  const strictPolicyConfirmGenRef = useRef(0)
  const [strictPolicyConfirmGen, setStrictPolicyConfirmGen] = useState(0)
  const selfRef = useRef<MerchantMemberSelf | null>(self)
  selfRef.current = self
  const prevSessionKeyRef = useRef<string | null>(currentSessionKey)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accessGenRef.current += 1
      selfRequestRef.current += 1
      listFilterGenRef.current += 1
      listRequestRef.current += 1
      preSalesFilterGenRef.current += 1
      preSalesReqRef.current += 1
    }
  }, [])

  // Render-time filter/page/session/merchant gate (`P0-01`)
  const dataEntry =
    dataState && self && dataState.sessionKey === currentSessionKey && dataState.merchantId === self.merchantId && dataState.view === view && dataState.page === page
      ? dataState
      : null
  const data = dataEntry?.data ?? null
  const error =
    errorState && self && errorState.sessionKey === currentSessionKey && errorState.merchantId === self.merchantId && errorState.view === view && errorState.page === page
      ? errorState.message
      : null
  const preSalesEntry =
    preSalesDataState && self && preSalesDataState.sessionKey === currentSessionKey && preSalesDataState.merchantId === self.merchantId && preSalesDataState.view === preSalesView && preSalesDataState.page === preSalesPage
      ? preSalesDataState
      : null
  const preSalesData = preSalesEntry?.data ?? null
  const preSalesError =
    preSalesErrorState && self && preSalesErrorState.sessionKey === currentSessionKey && preSalesErrorState.merchantId === self.merchantId && preSalesErrorState.view === preSalesView && preSalesErrorState.page === preSalesPage
      ? preSalesErrorState.message
      : null

  const setOpenNo = useCallback((ticketNo: string | null) => {
    if (ticketNo) {
      userNavGenRef.current += 1
      setMemoryChannel('after_sales')
    }
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (ticketNo) {
        next.set('ticket', ticketNo)
        next.delete('preSales')
        next.delete('channel')
      } else {
        if (!prev.has('ticket')) return prev
        next.delete('ticket')
      }
      return next
    }, { replace: true })
  }, [setParams])

  const setOpenPreSalesNo = useCallback((conversationNo: string | null) => {
    if (conversationNo) {
      userNavGenRef.current += 1
      setMemoryChannel('pre_sales')
    }
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (conversationNo) {
        next.set('preSales', conversationNo)
        next.set('channel', 'pre_sales')
        next.delete('ticket')
      } else {
        if (!prev.has('preSales')) return prev
        next.delete('preSales')
      }
      return next
    }, { replace: true })
  }, [setParams])

  const clearOpenSheets = useCallback(() => {
    setParams((prev) => {
      if (!prev.has('ticket') && !prev.has('preSales')) return prev
      const next = new URLSearchParams(prev)
      next.delete('ticket')
      next.delete('preSales')
      return next
    }, { replace: true })
  }, [setParams])
  const clearOpenSheetsRef = useRef(clearOpenSheets)
  clearOpenSheetsRef.current = clearOpenSheets

  const selectChannel = useCallback((nextChannel: WorkbenchChannel) => {
    userNavGenRef.current += 1
    if (autoRouteScopeKey) setAutoRouteDoneScope(autoRouteScopeKey)
    setMemoryChannel(nextChannel)
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (nextChannel === 'pre_sales') {
        next.set('channel', 'pre_sales')
        next.delete('ticket')
      } else {
        next.delete('channel')
        next.delete('preSales')
      }
      return next
    }, { replace: true })
  }, [autoRouteScopeKey, setParams])

  const jumpToWaitingHuman = useCallback((targetChannel: WorkbenchChannel) => {
    userNavGenRef.current += 1
    if (autoRouteScopeKey) setAutoRouteDoneScope(autoRouteScopeKey)
    setMemoryChannel(targetChannel)
    if (targetChannel === 'pre_sales') {
      setPreSalesView('waiting_human')
      setPreSalesPage(1)
    } else {
      setView('waiting_human')
      setPage(1)
    }
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('ticket')
      next.delete('preSales')
      if (targetChannel === 'pre_sales') next.set('channel', 'pre_sales')
      else next.delete('channel')
      return next
    }, { replace: true })
  }, [autoRouteScopeKey, setParams])

  const isCurrentScope = useCallback((scope: MerchantThreadScopeSnapshot): boolean => {
    const liveSelf = selfRef.current
    if (!liveSelf) return false
    if (getAuthSessionScopeKey(useAuthStore.getState()) !== scope.sessionKey) return false
    if (liveSelf.merchantId !== scope.merchantId) return false
    if (scope.dutyTenureKey !== null && (liveSelf.dutyTenureKey ?? null) !== scope.dutyTenureKey) return false
    return true
  }, [])

  const filterGuardedProjection = useCallback(<TMessage,>(
    targetChannel: WorkbenchChannel,
    targetNo: string,
    update: ThreadPreviewProjectionUpdate<TMessage>,
    authGuard?: MerchantProjectionAuthGuard,
  ): ThreadPreviewProjectionUpdate<TMessage> | null => {
    const unreadableWm = threadListAuthStateRef.current[`${targetChannel}:${targetNo}`]
    const incomingActivityMs = Math.max(
      update.authoritativeMessage?.activityAt ? (Date.parse(update.authoritativeMessage.activityAt) || 0) : 0,
      update.businessMeta?.activityAt ? (Date.parse(update.businessMeta.activityAt) || 0) : 0,
    )
    const supersededByUnreadable = Boolean(
      unreadableWm
      && unreadableWm.unreadableActivityMs > 0
      && incomingActivityMs > 0
      && incomingActivityMs < unreadableWm.unreadableActivityMs
      && (Boolean(update.authoritativeMessage) || update.businessMeta?.canReadFullText === true),
    )
    const bulkStale = Boolean(
      authGuard && authGuard.bulkAuthGen !== undefined && authGuard.bulkAuthGen !== bulkAuthGenRef.current,
    )
    const targetStale = Boolean(
      authGuard
      && authGuard.targetRevocationGen !== undefined
      && authGuard.targetRevocationGen !== getTargetRevocationGen(targetChannel, targetNo),
    )
    if (!bulkStale && !targetStale && !supersededByUnreadable) return update
    // F1 + R5 P0-01: stale generation or watermark-superseded responses may ONLY clear their own
    // optimistic clientId, NEVER restore protected message previews or grant `canReadFullText: true`.
    if (update.clearOptimisticClientId) {
      return { clearOptimisticClientId: update.clearOptimisticClientId }
    }
    return null
  }, [getTargetRevocationGen])

  const handleAfterSalesProjection = useCallback((
    ticketNo: string,
    scope: MerchantThreadScopeSnapshot,
    update: ThreadPreviewProjectionUpdate<MerchantSupportLastMessagePreview>,
    authGuard?: MerchantProjectionAuthGuard,
  ) => {
    if (!isCurrentScope(scope)) return
    const effectiveUpdate = filterGuardedProjection('after_sales', ticketNo, update, authGuard)
    if (!effectiveUpdate) return
    const key = `after_sales:${ticketNo}`
    const prevEntry = threadListAuthStateRef.current[key]
    if (effectiveUpdate.businessMeta?.canReadFullText === true) {
      threadListAuthStateRef.current[key] = {
        canReadFullText: true,
        unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
        unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
        unreadableSignature: prevEntry?.unreadableSignature ?? null,
      }
    } else if (effectiveUpdate.businessMeta?.canReadFullText === false) {
      threadListAuthStateRef.current[key] = {
        canReadFullText: false,
        unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
        unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
        unreadableSignature: prevEntry?.unreadableSignature ?? null,
      }
    }
    const nextOverlay = mergeThreadPreviewOverlay(afterSalesOverlaysRef.current[ticketNo], scope.sessionKey, effectiveUpdate)
    afterSalesOverlaysRef.current = { ...afterSalesOverlaysRef.current, [ticketNo]: nextOverlay }
    setAfterSalesOverlays((prev) => ({
      ...prev,
      [ticketNo]: mergeThreadPreviewOverlay(prev[ticketNo], scope.sessionKey, effectiveUpdate),
    }))
  }, [filterGuardedProjection, isCurrentScope])

  const handlePreSalesProjection = useCallback((
    conversationNo: string,
    scope: MerchantThreadScopeSnapshot,
    update: ThreadPreviewProjectionUpdate<PreSalesLastMessagePreview>,
    authGuard?: MerchantProjectionAuthGuard,
  ) => {
    if (!isCurrentScope(scope)) return
    const effectiveUpdate = filterGuardedProjection('pre_sales', conversationNo, update, authGuard)
    if (!effectiveUpdate) return
    const key = `pre_sales:${conversationNo}`
    const prevEntry = threadListAuthStateRef.current[key]
    if (effectiveUpdate.businessMeta?.canReadFullText === true) {
      threadListAuthStateRef.current[key] = {
        canReadFullText: true,
        unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
        unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
        unreadableSignature: prevEntry?.unreadableSignature ?? null,
      }
    } else if (effectiveUpdate.businessMeta?.canReadFullText === false) {
      threadListAuthStateRef.current[key] = {
        canReadFullText: false,
        unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
        unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
        unreadableSignature: prevEntry?.unreadableSignature ?? null,
      }
    }
    const nextOverlay = mergeThreadPreviewOverlay(preSalesOverlaysRef.current[conversationNo], scope.sessionKey, effectiveUpdate)
    preSalesOverlaysRef.current = { ...preSalesOverlaysRef.current, [conversationNo]: nextOverlay }
    setPreSalesOverlays((prev) => ({
      ...prev,
      [conversationNo]: mergeThreadPreviewOverlay(prev[conversationNo], scope.sessionKey, effectiveUpdate),
    }))
  }, [filterGuardedProjection, isCurrentScope])

  // P0-02 + F1 + R5 P1-01: target-scoped revocation cleanup — synchronously bumps per-target revocation gen,
  // scrubs target A's overlay & cached list preview, advances the list watermark to reject earlier in-flight
  // list GETs, and schedules ONE replacement initial list load if an unpopulated cold-start list was invalidated.
  const handleTargetThreadRevoked = useCallback((
    targetChannel: WorkbenchChannel,
    targetNo: string,
    scope: MerchantThreadScopeSnapshot,
    opts: { reason: MerchantThreadRevocationReason; closeIfActive: boolean; handledByActivePane?: boolean },
  ) => {
    if (!isCurrentScope(scope)) return
    const key = `${targetChannel}:${targetNo}`
    const prevEntry = threadListAuthStateRef.current[key]
    threadListAuthStateRef.current[key] = {
      canReadFullText: false,
      unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
      unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
      unreadableSignature: prevEntry?.unreadableSignature ?? null,
    }
    bumpTargetRevocationGen(targetChannel, targetNo)
    const revokedAtSyncSeq = allocateSyncSeq()

    if (targetChannel === 'after_sales') {
      const prevRevoked = threadRevokedAtListReqIdRef.current[key]
      threadRevokedAtListReqIdRef.current[key] = {
        reqId: Math.max(prevRevoked?.reqId ?? 0, listRequestRef.current),
        revokedAtSyncSeq: Math.max(prevRevoked?.revokedAtSyncSeq ?? 0, revokedAtSyncSeq),
        reason: opts.reason,
      }
      setAfterSalesOverlays((prev) => {
        if (!(targetNo in prev)) return prev
        const next = { ...prev }
        delete next[targetNo]
        afterSalesOverlaysRef.current = next
        return next
      })
      setDataState((prev) => {
        if (!prev || prev.sessionKey !== scope.sessionKey || prev.merchantId !== scope.merchantId) return prev
        let changed = false
        const items = opts.reason === 'not_found'
          ? prev.data.items.filter((item) => {
              if (item.ticketNo !== targetNo) return true
              changed = true
              return false
            })
          : prev.data.items.map((item) => {
              if (item.ticketNo !== targetNo) return item
              changed = true
              return {
                ...item,
                lastMessage: null,
                viewerAccess: item.viewerAccess
                  ? { ...item.viewerAccess, canReadFullText: false, mode: 'claimable' as const }
                  : item.viewerAccess,
              }
            })
        if (!changed && !prev.exemptedTargetNos.has(targetNo)) return prev
        const nextExempted = prev.exemptedTargetNos.has(targetNo)
          ? new Set([...prev.exemptedTargetNos].filter((no) => no !== targetNo))
          : prev.exemptedTargetNos
        const nextEntry = {
          ...prev,
          exemptedTargetNos: nextExempted,
          data: {
            ...prev.data,
            items,
            total: opts.reason === 'not_found' ? Math.max(0, prev.data.total - 1) : prev.data.total,
          },
        }
        dataStateRef.current = nextEntry
        return nextEntry
      })
      if (openNoRef.current === targetNo) {
        if (!opts.handledByActivePane) {
          setRevokedThreadGens((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }))
        }
        if (opts.closeIfActive) {
          setOpenNo(null)
        }
      }
    } else {
      const prevRevoked = threadRevokedAtListReqIdRef.current[key]
      threadRevokedAtListReqIdRef.current[key] = {
        reqId: Math.max(prevRevoked?.reqId ?? 0, preSalesReqRef.current),
        revokedAtSyncSeq: Math.max(prevRevoked?.revokedAtSyncSeq ?? 0, revokedAtSyncSeq),
        reason: opts.reason,
      }
      setPreSalesOverlays((prev) => {
        if (!(targetNo in prev)) return prev
        const next = { ...prev }
        delete next[targetNo]
        preSalesOverlaysRef.current = next
        return next
      })
      setPreSalesDataState((prev) => {
        if (!prev || prev.sessionKey !== scope.sessionKey || prev.merchantId !== scope.merchantId) return prev
        let changed = false
        const items = opts.reason === 'not_found'
          ? prev.data.items.filter((item) => {
              if (item.conversationNo !== targetNo) return true
              changed = true
              return false
            })
          : prev.data.items.map((item) => {
              if (item.conversationNo !== targetNo) return item
              changed = true
              return {
                ...item,
                lastMessage: null,
                viewerAccess: item.viewerAccess
                  ? { ...item.viewerAccess, canReadFullText: false, mode: 'claimable' as const }
                  : item.viewerAccess,
              }
            })
        if (!changed && !prev.exemptedTargetNos.has(targetNo)) return prev
        const nextExempted = prev.exemptedTargetNos.has(targetNo)
          ? new Set([...prev.exemptedTargetNos].filter((no) => no !== targetNo))
          : prev.exemptedTargetNos
        const nextEntry = {
          ...prev,
          exemptedTargetNos: nextExempted,
          data: {
            ...prev.data,
            items,
            total: opts.reason === 'not_found' ? Math.max(0, prev.data.total - 1) : prev.data.total,
          },
        }
        preSalesDataStateRef.current = nextEntry
        return nextEntry
      })
      if (openPreSalesNoRef.current === targetNo) {
        if (!opts.handledByActivePane) {
          setRevokedThreadGens((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }))
        }
        if (opts.closeIfActive) {
          setOpenPreSalesNo(null)
        }
      }
    }
  }, [allocateSyncSeq, bumpTargetRevocationGen, isCurrentScope, setOpenNo, setOpenPreSalesNo])

  const resetChannelFiltersAndAutoRoute = useCallback(() => {
    activeFilterRef.current = { view: 'active', page: 1 }
    activePreSalesFilterRef.current = { view: 'active', page: 1 }
    setView('active')
    setPage(1)
    setPreSalesView('active')
    setPreSalesPage(1)
    userNavGenRef.current = 0
    setAutoRouteDoneScope(null)
    const liveParams = paramsRef.current
    const hasExplicitUrl =
      Boolean(liveParams.get('channel'))
      || Boolean(liveParams.get('ticket'))
      || Boolean(liveParams.get('preSales'))
    if (!hasExplicitUrl) {
      setMemoryChannel('after_sales')
    }
  }, [])

  // E5 / P1-R2-01: immediately clear all cached list/detail/member/overlay data on 403/404 revocation.
  const evictRevokedView = useCallback((message: string) => {
    const activeSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    accessGenRef.current += 1
    bulkAuthGenRef.current += 1
    targetRevocationGensRef.current = {}
    threadListAuthStateRef.current = {}
    threadRevokedAtListReqIdRef.current = {}
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    activeListRequestsRef.current.clear()
    dataHasSharedReadonlyRef.current = false
    preSalesFilterGenRef.current += 1
    preSalesReqRef.current += 1
    preSalesForegroundReqRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequestsRef.current.clear()
    preSalesHasSharedReadonlyRef.current = false
    selfRef.current = null
    scopeTransitionAttemptRef.current = null
    afterSalesOverlaysRef.current = {}
    preSalesOverlaysRef.current = {}
    setBulkAuthGen(bulkAuthGenRef.current)
    dataStateRef.current = null
    preSalesDataStateRef.current = null
    setSelfState(null)
    setCsSummaryState(null)
    setDataState(null)
    setErrorState(null)
    setPreSalesDataState(null)
    setPreSalesErrorState(null)
    setAfterSalesOverlays({})
    setPreSalesOverlays({})
    setRevokedThreadGens({})
    setListDowngradeGens({})
    setStaffOpen(false)
    setLeaveOpen(false)
    resetChannelFiltersAndAutoRoute()
    invalidateMerchantSupportSummary({ clearSummary: true })
    clearOpenSheetsRef.current()
    setFatalState({ sessionKey: activeSessionKey, message, retryable: false })
  }, [invalidateMerchantSupportSummary, resetChannelFiltersAndAutoRoute])

  const loadCsSummary = useCallback(() => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const stillValid = () =>
      mountedRef.current
      && accessGenRef.current === reqAccessGen
      && selfRef.current?.merchantId === reqMerchantId
      && getAuthSessionScopeKey(useAuthStore.getState()) === reqSessionKey

    if (typeof getMerchantCsSummary === 'function') {
      void getMerchantCsSummary()
        .then((next) => {
          if (stillValid()) setCsSummaryState({ sessionKey: reqSessionKey, merchantId: reqMerchantId, data: next })
        })
        .catch(() => undefined)
    }
  }, [])

  const loadSelf = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++selfRequestRef.current
    const reqAccessGen = accessGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    // P1-01: snapshot whether `forbidden` was ALREADY observed when `/self` started, plus its exact gen.
    // A foreground `/self` started BEFORE summary 403 commits captures `null` and can never swallow that 403.
    const reqStartedWithForbiddenGen =
      useAppStore.getState().merchantSupportSummaryStatus === 'forbidden'
        ? getMerchantSupportForbiddenGen()
        : null
    const background = opts?.background === true
    if (!background) setFatalState((prev) => (prev?.sessionKey === reqSessionKey ? null : prev))
    try {
      const next = await getMemberSelf()
      if (
        !mountedRef.current
        || reqId !== selfRequestRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const prevSelf = selfRef.current
      const prevMerchantId = prevSelf?.merchantId ?? null
      const merchantChanged = prevMerchantId !== null && prevMerchantId !== next.merchantId
      const tenureChanged = prevSelf !== null && (prevSelf.dutyTenureKey ?? null) !== (next.dutyTenureKey ?? null)
      const sharedReadRevoked =
        prevSelf !== null
        && prevSelf.memberRole !== 'owner'
        && prevSelf.sharedReadEnabled === true
        && next.sharedReadEnabled === false
      const strictPolicyConfirmed =
        prevSelf !== null
        && next.memberRole !== 'owner'
        && next.sharedReadEnabled === false
      let purgedStaleSharedAfterList = false
      let purgedStaleSharedPreList = false
      if (merchantChanged || tenureChanged || sharedReadRevoked) {
        accessGenRef.current += 1
        listFilterGenRef.current += 1
        listRequestRef.current += 1
        foregroundListRequestRef.current += 1
        committedListSeqRef.current = 0
        activeListRequestsRef.current.clear()
        dataHasSharedReadonlyRef.current = false
        preSalesFilterGenRef.current += 1
        preSalesReqRef.current += 1
        preSalesForegroundReqRef.current += 1
        preSalesCommittedSeqRef.current = 0
        activePreSalesRequestsRef.current.clear()
        preSalesHasSharedReadonlyRef.current = false
        dataStateRef.current = null
        preSalesDataStateRef.current = null
        setDataState(null)
        setErrorState(null)
        setPreSalesDataState(null)
        setPreSalesErrorState(null)
        afterSalesOverlaysRef.current = {}
        preSalesOverlaysRef.current = {}
        setAfterSalesOverlays({})
        setPreSalesOverlays({})
        if (merchantChanged || tenureChanged) {
          targetRevocationGensRef.current = {}
          threadListAuthStateRef.current = {}
    threadRevokedAtListReqIdRef.current = {}
          setCsSummaryState(null)
          setRevokedThreadGens({})
    setListDowngradeGens({})
          setStaffOpen(false)
          setLeaveOpen(false)
          resetChannelFiltersAndAutoRoute()
          if (openNoRef.current || openPreSalesNoRef.current) {
            setStaleSheetGuard({
              merchantId: next.merchantId,
              ticketNo: openNoRef.current,
              preSalesNo: openPreSalesNoRef.current,
            })
          }
          clearOpenSheetsRef.current()
        }
      } else if (strictPolicyConfirmed) {
        if (dataHasSharedReadonlyRef.current) {
          purgedStaleSharedAfterList = true
          committedListSeqRef.current = 0
          dataHasSharedReadonlyRef.current = false
          dataStateRef.current = null
          setDataState(null)
          setErrorState(null)
          setAfterSalesOverlays({})
        } else {
          setDataState((prev) => (
            prev?.data.items.some((item) => item.viewerAccess?.mode === 'shared_readonly') ? null : prev
          ))
        }
        if (preSalesHasSharedReadonlyRef.current) {
          purgedStaleSharedPreList = true
          preSalesCommittedSeqRef.current = 0
          preSalesHasSharedReadonlyRef.current = false
          preSalesDataStateRef.current = null
          setPreSalesDataState(null)
          setPreSalesErrorState(null)
          setPreSalesOverlays({})
        } else {
          setPreSalesDataState((prev) => (
            prev?.data.items.some((item) => item.viewerAccess?.mode === 'shared_readonly') ? null : prev
          ))
        }
      }
      if (strictPolicyConfirmed) {
        strictPolicyConfirmGenRef.current += 1
        setStrictPolicyConfirmGen(strictPolicyConfirmGenRef.current)
      }
      selfRef.current = next
      const nextSelfSummaryKey = `${reqSessionKey ?? (useAuthStore.getState().user ? `user:${useAuthStore.getState().user!.id}` : '')}:${next.merchantId}:${next.dutyTenureKey ?? ''}`
      if (
        scopeTransitionAttemptRef.current
        && scopeTransitionAttemptRef.current.targetSummaryScopeKey === nextSelfSummaryKey
      ) {
        scopeTransitionAttemptRef.current = null
      }
      // P0-03 + F2: synchronously confirm scope BEFORE `setSelfState`:
      // - Different tenure / re-hire clears historical `forbidden` and triggers fresh summary fetch.
      // - Same-tenure background `/self` NEVER bumps `confirmedSeq` and NEVER swallows an active summary 403.
      const selfSessionKey = reqSessionKey ?? (useAuthStore.getState().user ? `user:${useAuthStore.getState().user!.id}` : null)
      if (selfSessionKey) {
        void confirmMerchantSupportScope(
          {
            sessionKey: selfSessionKey,
            merchantId: next.merchantId,
            dutyTenureKey: next.dutyTenureKey ?? null,
          },
          {
            startedWithForbiddenGen: reqStartedWithForbiddenGen,
            allowSameScopeRecovery: !background,
          },
        )
        const postConfirm = useAppStore.getState()
        const stillForbiddenSameScope =
          postConfirm.merchantSupportSummaryStatus === 'forbidden'
          && postConfirm.merchantSupportSummaryForbiddenScope
          && postConfirm.merchantSupportSummaryForbiddenScope.sessionKey === selfSessionKey
          && (postConfirm.merchantSupportSummaryForbiddenScope.merchantId === null
            || postConfirm.merchantSupportSummaryForbiddenScope.merchantId === next.merchantId)
          && (!next.dutyTenureKey
            || postConfirm.merchantSupportSummaryForbiddenScope.dutyTenureKey === null
            || postConfirm.merchantSupportSummaryForbiddenScope.dutyTenureKey === next.dutyTenureKey)
        if (stillForbiddenSameScope) {
          evictRevokedView(postConfirm.merchantSupportSummaryForbiddenReason ?? '无法进入店铺工作台')
          return
        }
      }
      if (purgedStaleSharedAfterList && channelRef.current === 'after_sales' && activeListRequestsRef.current.size === 0) {
        void loadRef.current({ background: false })
      }
      if (purgedStaleSharedPreList && channelRef.current === 'pre_sales' && activePreSalesRequestsRef.current.size === 0) {
        void loadPreSalesRef.current({ background: false })
      }
      setSelfState((prev) => (
        prev
        && prev.sessionKey === reqSessionKey
        && prev.self.merchantId === next.merchantId
        && prev.self.merchantName === next.merchantName
        && prev.self.memberRole === next.memberRole
        && prev.self.canWrite === next.canWrite
        && prev.self.canManageTeamPolicy === next.canManageTeamPolicy
        && prev.self.sharedReadEnabled === next.sharedReadEnabled
        && prev.self.dutyStatus === next.dutyStatus
        && prev.self.dutyStatusVersion === next.dutyStatusVersion
        && prev.self.dutyTenureKey === next.dutyTenureKey
        && prev.self.dutyStatusUpdatedAt === next.dutyStatusUpdatedAt
          ? prev
          : { sessionKey: reqSessionKey, self: next }
      ))
      setFatalState(null)
    } catch (err) {
      if (
        !mountedRef.current
        || reqId !== selfRequestRef.current
        || accessGenRef.current !== reqAccessGen
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      const denied = status === 403 || status === 404 || code === 'FORBIDDEN'
      if (denied) {
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      if (!background) {
        setFatalState({
          sessionKey: reqSessionKey,
          message: getApiErrorMessage(err, '无法进入店铺工作台'),
          retryable: true,
        })
      }
    }
  }, [evictRevokedView, confirmMerchantSupportScope, getMerchantSupportForbiddenGen, resetChannelFiltersAndAutoRoute])

  // P0-02: when the summary coordinator confirms a DIFFERENT shop or duty tenure in the same session,
  // synchronously purge all old-shop requests, cached lists, open chat/attachments/dwell, overlays,
  // and dual-channel filters/pages (while preserving the valid new-scope summary) and force fresh `/self` verification.
  const evictForScopeTransition = useCallback((targetSummaryScopeKey: string | null) => {
    const activeSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    accessGenRef.current += 1
    bulkAuthGenRef.current += 1
    targetRevocationGensRef.current = {}
    threadListAuthStateRef.current = {}
    threadRevokedAtListReqIdRef.current = {}
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    activeListRequestsRef.current.clear()
    dataHasSharedReadonlyRef.current = false
    preSalesFilterGenRef.current += 1
    preSalesReqRef.current += 1
    preSalesForegroundReqRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequestsRef.current.clear()
    preSalesHasSharedReadonlyRef.current = false
    selfRef.current = null
    afterSalesOverlaysRef.current = {}
    preSalesOverlaysRef.current = {}
    setBulkAuthGen(bulkAuthGenRef.current)
    dataStateRef.current = null
    preSalesDataStateRef.current = null
    setSelfState(null)
    setCsSummaryState(null)
    setDataState(null)
    setErrorState(null)
    setPreSalesDataState(null)
    setPreSalesErrorState(null)
    setAfterSalesOverlays({})
    setPreSalesOverlays({})
    setRevokedThreadGens({})
    setListDowngradeGens({})
    setStaffOpen(false)
    setLeaveOpen(false)
    resetChannelFiltersAndAutoRoute()
    clearOpenSheetsRef.current()
    if (
      targetSummaryScopeKey
      && scopeTransitionAttemptRef.current?.targetSummaryScopeKey === targetSummaryScopeKey
      && scopeTransitionAttemptRef.current.count >= 1
    ) {
      setFatalState({
        sessionKey: activeSessionKey,
        message: '店铺任职状态已变更，请点击重试重新核验身份',
        retryable: true,
      })
      return
    }
    if (targetSummaryScopeKey) {
      scopeTransitionAttemptRef.current = { targetSummaryScopeKey, count: 1 }
    }
    void loadSelf({ background: false })
  }, [loadSelf, resetChannelFiltersAndAutoRoute])

  useEffect(() => {
    const sessionChanged = prevSessionKeyRef.current !== currentSessionKey
    prevSessionKeyRef.current = currentSessionKey
    accessGenRef.current += 1
    bulkAuthGenRef.current += 1
    targetRevocationGensRef.current = {}
    threadListAuthStateRef.current = {}
    threadRevokedAtListReqIdRef.current = {}
    selfRequestRef.current += 1
    listFilterGenRef.current += 1
    listRequestRef.current += 1
    foregroundListRequestRef.current += 1
    committedListSeqRef.current = 0
    activeListRequestsRef.current.clear()
    dataHasSharedReadonlyRef.current = false
    preSalesFilterGenRef.current += 1
    preSalesReqRef.current += 1
    preSalesForegroundReqRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequestsRef.current.clear()
    preSalesHasSharedReadonlyRef.current = false
    selfRef.current = null
    scopeTransitionAttemptRef.current = null
    afterSalesOverlaysRef.current = {}
    preSalesOverlaysRef.current = {}
    setBulkAuthGen(bulkAuthGenRef.current)
    dataStateRef.current = null
    preSalesDataStateRef.current = null
    setSelfState(null)
    setFatalState(null)
    setCsSummaryState(null)
    setDataState(null)
    setErrorState(null)
    setPreSalesDataState(null)
    setPreSalesErrorState(null)
    setAfterSalesOverlays({})
    setPreSalesOverlays({})
    setRevokedThreadGens({})
    setListDowngradeGens({})
    setStaffOpen(false)
    setLeaveOpen(false)
    resetChannelFiltersAndAutoRoute()
    if (sessionChanged) {
      clearOpenSheetsRef.current()
    }
    void loadSelf()
    return () => {
      accessGenRef.current += 1
      selfRequestRef.current += 1
    }
  }, [loadSelf, currentSessionKey, resetChannelFiltersAndAutoRoute])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqId = ++listRequestRef.current
    const reqFilterGen = listFilterGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = bulkAuthGenRef.current
    const reqStrictConfirmGen = strictPolicyConfirmGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const snapshotStartSeq = allocateSyncSeq()
    const background = opts?.background === true
    activeListRequestsRef.current.add(reqId)
    if (!background) foregroundListRequestRef.current = reqId
    const reqView = view
    const reqPage = page
    if (!background) {
      setErrorState((prev) => (prev?.merchantId === reqMerchantId && prev.view === reqView && prev.page === reqPage ? null : prev))
    }
    try {
      const next = await listMemberTickets({ view: reqView, page: reqPage, pageSize: PAGE_SIZE })
      activeListRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || bulkAuthGenRef.current !== reqBulkAuthGen
        || selfRef.current?.merchantId !== reqMerchantId
        || listFilterGenRef.current !== reqFilterGen
        || activeFilterRef.current.view !== reqView
        || activeFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= committedListSeqRef.current
      ) {
        return
      }
      // R4-P0: reject any in-flight `shared_readonly` list response started before a newer `/self` strict confirmation.
      const hasCommittedAfterData = Boolean(
        dataStateRef.current
        && dataStateRef.current.sessionKey === reqSessionKey
        && dataStateRef.current.merchantId === reqMerchantId
        && dataStateRef.current.view === reqView
        && dataStateRef.current.page === reqPage,
      )
      if (
        selfRef.current
        && selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== strictPolicyConfirmGenRef.current
        && next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      ) {
        if (reqId === listRequestRef.current || (!hasCommittedAfterData && activeListRequestsRef.current.size === 0)) {
          void loadRef.current({ background: hasCommittedAfterData })
        }
        return
      }

      // R4 P0-01/P1-01/P1-02 + R5 P0-01/P1-01:
      // 1. Per-thread revocation scrubbing: if a list response predates a confirmed target revocation
      //    (`reqId <= revokedEntry.reqId`), scrub/omit ONLY that revoked thread in-place (preserving all
      //    other threads so cold-start deep links never stall on skeleton) and schedule a background refresh
      //    only if stale full-text/removed data was actually scrubbed.
      // 2. ONLY explicit claim/takeover acquisitions (`grantsClaimAuthority === true`) whose server
      //    activity is not strictly older than the downgraded row may exempt a pre-commit list snapshot.
      // 3. Bump `targetRevocationGen` on `true -> false`, wiping an active overlay, OR newer/changed
      //    unreadable evidence, while deduplicating identical repeated `claimable` polls.
      const downgradedTickets: string[] = []
      const ticketsNeedingRevocationBump = new Set<string>()
      const exemptedByClaimTickets = new Set<string>()
      const sanitizedItems: MemberTicketSummary[] = []
      let removedCount = 0
      let scrubbedStaleRevokedItem = false
      for (const rawItem of next.items) {
        const key = `after_sales:${rawItem.ticketNo}`
        const revokedEntry = threadRevokedAtListReqIdRef.current[key]
        if (revokedEntry && reqId > revokedEntry.reqId) {
          delete threadRevokedAtListReqIdRef.current[key]
        }
        let item = rawItem
        let scrubbedThisItem = false
        if (revokedEntry && reqId <= revokedEntry.reqId) {
          if (revokedEntry.reason === 'not_found') {
            removedCount += 1
            scrubbedStaleRevokedItem = true
            downgradedTickets.push(rawItem.ticketNo)
            continue
          }
          if (rawItem.viewerAccess?.canReadFullText !== false || rawItem.lastMessage !== null) {
            scrubbedThisItem = true
            scrubbedStaleRevokedItem = true
            item = {
              ...rawItem,
              lastMessage: null,
              viewerAccess: rawItem.viewerAccess
                ? { ...rawItem.viewerAccess, canReadFullText: false, mode: 'claimable' as const }
                : rawItem.viewerAccess,
            }
          }
        }
        sanitizedItems.push(item)

        const prevEntry = threadListAuthStateRef.current[key]
        if (item.viewerAccess?.canReadFullText !== false) {
          threadListAuthStateRef.current[key] = {
            canReadFullText: true,
            unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
            unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
            unreadableSignature: prevEntry?.unreadableSignature ?? null,
          }
          continue
        }
        const ov = afterSalesOverlaysRef.current[item.ticketNo]
        const claimAuth = ov?.claimAuthorityLayer
        const itemActivityMs = Date.parse(item.lastActivityAt) || 0
        const claimActivityMs = claimAuth?.activityAt ? (Date.parse(claimAuth.activityAt) || 0) : 0
        const liveTargetGen = getTargetRevocationGen('after_sales', item.ticketNo)
        // R6 P1-03 + R7 P1-02: while stale pre-revocation list text is ALWAYS scrubbed from `item` itself,
        // preserve an explicit claim/takeover overlay (`claimAuthorityLayer`, never overwritten by ordinary
        // detail GETs) committed STRICTLY AFTER both `snapshotStartSeq` and the revocation (`revokedAtSyncSeq`)
        // under the current target revocation gen, and not superseded by newer unreadable evidence.
        const minAuthorizingSeq = scrubbedThisItem
          ? Math.max(snapshotStartSeq, revokedEntry?.revokedAtSyncSeq ?? 0)
          : snapshotStartSeq
        const exemptByRecentClaim =
          Boolean(claimAuth)
          && claimAuth!.seq > minAuthorizingSeq
          && (claimAuth!.targetRevocationGen === undefined || claimAuth!.targetRevocationGen === liveTargetGen)
          && (scrubbedThisItem || !(itemActivityMs > 0 && claimActivityMs > 0 && itemActivityMs > claimActivityMs))
          && !(
            prevEntry
            && prevEntry.unreadableActivityMs > 0
            && claimActivityMs > 0
            && claimActivityMs < prevEntry.unreadableActivityMs
          )
        if (exemptByRecentClaim) {
          exemptedByClaimTickets.add(item.ticketNo)
          continue
        }

        downgradedTickets.push(item.ticketNo)
        if (scrubbedThisItem) {
          // Pre-revocation stale item scrubbed in-place: keep existing unreadable watermark intact
          // without overwriting it with the stale pre-revocation timestamp.
          continue
        }
        const hasOverlay = item.ticketNo in afterSalesOverlaysRef.current
        const prevUnreadableMs = prevEntry?.unreadableActivityMs ?? 0
        const nextSignature = `${item.status}|${item.receptionStatus ?? ''}|${item.claimedBy?.id ?? ''}|${item.assignee?.id ?? ''}|${item.closedAt ?? ''}|${item.viewerAccess?.mode ?? ''}`
        const hasNewerUnreadableEvidence =
          (itemActivityMs > 0 && itemActivityMs > prevUnreadableMs)
          || (prevEntry?.canReadFullText === false && prevEntry.unreadableSignature !== null && prevEntry.unreadableSignature !== nextSignature)
        const shouldBump = prevEntry?.canReadFullText !== false || hasOverlay || hasNewerUnreadableEvidence
        threadListAuthStateRef.current[key] = {
          canReadFullText: false,
          unreadableActivityMs: Math.max(prevUnreadableMs, itemActivityMs),
          unreadableSnapshotStartSeq: shouldBump
            ? snapshotStartSeq
            : (prevEntry?.unreadableSnapshotStartSeq ?? snapshotStartSeq),
          unreadableSignature: nextSignature,
        }
        if (shouldBump) {
          ticketsNeedingRevocationBump.add(item.ticketNo)
        }
      }
      if (ticketsNeedingRevocationBump.size > 0) {
        const bumpedEntries: Array<[string, number]> = []
        for (const no of ticketsNeedingRevocationBump) {
          const nextGen = bumpTargetRevocationGen('after_sales', no)
          bumpedEntries.push([`after_sales:${no}`, nextGen])
        }
        setListDowngradeGens((prev) => {
          const nextMap = { ...prev }
          for (const [k, gen] of bumpedEntries) {
            nextMap[k] = Math.max(nextMap[k] ?? 0, gen)
          }
          return nextMap
        })
      }
      if (downgradedTickets.length > 0) {
        const downgradedSet = new Set(downgradedTickets)
        setAfterSalesOverlays((prev) => {
          let changed = false
          const copy = { ...prev }
          for (const no of downgradedSet) {
            if (no in copy) {
              delete copy[no]
              changed = true
            }
          }
          if (changed) afterSalesOverlaysRef.current = copy
          return changed ? copy : prev
        })
      }

      const effectiveNext = scrubbedStaleRevokedItem
        ? { ...next, items: sanitizedItems, total: Math.max(0, next.total - removedCount) }
        : next
      committedListSeqRef.current = reqId
      dataHasSharedReadonlyRef.current = effectiveNext.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      const nextDataEntry = {
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        view: reqView,
        page: reqPage,
        snapshotStartSeq,
        exemptedTargetNos: exemptedByClaimTickets,
        data: effectiveNext,
      }
      dataStateRef.current = nextDataEntry
      setDataState(nextDataEntry)
      setErrorState(null)
      if (scrubbedStaleRevokedItem && activeListRequestsRef.current.size === 0 && reqId === listRequestRef.current) {
        void loadRef.current({ background: true })
      }
    } catch (err) {
      activeListRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || bulkAuthGenRef.current !== reqBulkAuthGen
        || selfRef.current?.merchantId !== reqMerchantId
        || listFilterGenRef.current !== reqFilterGen
        || activeFilterRef.current.view !== reqView
        || activeFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= committedListSeqRef.current
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
      if (status === 403 || status === 404 || code === 'FORBIDDEN') {
        if (reqId !== listRequestRef.current) return
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      const hasCommittedAfterData = Boolean(
        dataStateRef.current
        && dataStateRef.current.sessionKey === reqSessionKey
        && dataStateRef.current.merchantId === reqMerchantId
        && dataStateRef.current.view === reqView
        && dataStateRef.current.page === reqPage,
      )
      const noOtherInFlightWithoutSnapshot =
        !hasCommittedAfterData && activeListRequestsRef.current.size === 0
      if (
        hasCommittedAfterData
        || (!noOtherInFlightWithoutSnapshot && (background || reqId !== foregroundListRequestRef.current))
      ) {
        return
      }
      setErrorState({
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        view: reqView,
        page: reqPage,
        message: getApiErrorMessage(err, '会话加载失败'),
      })
    }
  }, [view, page, allocateSyncSeq, bumpTargetRevocationGen, evictRevokedView, getTargetRevocationGen])

  const loadPreSales = useCallback(async (opts?: { background?: boolean }) => {
    const reqMerchantId = selfRef.current?.merchantId ?? null
    if (reqMerchantId === null) return
    const reqId = ++preSalesReqRef.current
    const reqFilterGen = preSalesFilterGenRef.current
    const reqAccessGen = accessGenRef.current
    const reqBulkAuthGen = bulkAuthGenRef.current
    const reqStrictConfirmGen = strictPolicyConfirmGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const snapshotStartSeq = allocateSyncSeq()
    const background = opts?.background === true
    activePreSalesRequestsRef.current.add(reqId)
    if (!background) preSalesForegroundReqRef.current = reqId
    const reqView = preSalesView
    const reqPage = preSalesPage
    if (!background) {
      setPreSalesErrorState((prev) => (prev?.merchantId === reqMerchantId && prev.view === reqView && prev.page === reqPage ? null : prev))
    }
    try {
      const next = await listMerchantPreSales({ view: reqView, page: reqPage, pageSize: PAGE_SIZE })
      activePreSalesRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || bulkAuthGenRef.current !== reqBulkAuthGen
        || selfRef.current?.merchantId !== reqMerchantId
        || preSalesFilterGenRef.current !== reqFilterGen
        || activePreSalesFilterRef.current.view !== reqView
        || activePreSalesFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= preSalesCommittedSeqRef.current
      ) {
        return
      }
      const hasCommittedPreData = Boolean(
        preSalesDataStateRef.current
        && preSalesDataStateRef.current.sessionKey === reqSessionKey
        && preSalesDataStateRef.current.merchantId === reqMerchantId
        && preSalesDataStateRef.current.view === reqView
        && preSalesDataStateRef.current.page === reqPage,
      )
      if (
        selfRef.current
        && selfRef.current.memberRole !== 'owner'
        && !selfRef.current.sharedReadEnabled
        && reqStrictConfirmGen !== strictPolicyConfirmGenRef.current
        && next.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      ) {
        if (reqId === preSalesReqRef.current || (!hasCommittedPreData && activePreSalesRequestsRef.current.size === 0)) {
          void loadPreSalesRef.current({ background: hasCommittedPreData })
        }
        return
      }

      // R4 P0-01/P1-01/P1-02 + R5 P0-01/P1-01: exact symmetric rule for pre-sales merchant list.
      const downgradedConvs: string[] = []
      const convsNeedingRevocationBump = new Set<string>()
      const exemptedByClaimConvs = new Set<string>()
      const sanitizedItems: PreSalesMerchantListItem[] = []
      let removedCount = 0
      let scrubbedStaleRevokedItem = false
      for (const rawItem of next.items) {
        const key = `pre_sales:${rawItem.conversationNo}`
        const revokedEntry = threadRevokedAtListReqIdRef.current[key]
        if (revokedEntry && reqId > revokedEntry.reqId) {
          delete threadRevokedAtListReqIdRef.current[key]
        }
        let item = rawItem
        let scrubbedThisItem = false
        if (revokedEntry && reqId <= revokedEntry.reqId) {
          if (revokedEntry.reason === 'not_found') {
            removedCount += 1
            scrubbedStaleRevokedItem = true
            downgradedConvs.push(rawItem.conversationNo)
            continue
          }
          if (rawItem.viewerAccess?.canReadFullText !== false || rawItem.lastMessage !== null) {
            scrubbedThisItem = true
            scrubbedStaleRevokedItem = true
            item = {
              ...rawItem,
              lastMessage: null,
              viewerAccess: rawItem.viewerAccess
                ? { ...rawItem.viewerAccess, canReadFullText: false, mode: 'claimable' as const }
                : rawItem.viewerAccess,
            }
          }
        }
        sanitizedItems.push(item)

        const prevEntry = threadListAuthStateRef.current[key]
        if (item.viewerAccess?.canReadFullText !== false) {
          threadListAuthStateRef.current[key] = {
            canReadFullText: true,
            unreadableActivityMs: prevEntry?.unreadableActivityMs ?? 0,
            unreadableSnapshotStartSeq: prevEntry?.unreadableSnapshotStartSeq ?? 0,
            unreadableSignature: prevEntry?.unreadableSignature ?? null,
          }
          continue
        }
        const ov = preSalesOverlaysRef.current[item.conversationNo]
        const claimAuth = ov?.claimAuthorityLayer
        const itemActivityMs = Date.parse(item.lastActivityAt) || 0
        const claimActivityMs = claimAuth?.activityAt ? (Date.parse(claimAuth.activityAt) || 0) : 0
        const liveTargetGen = getTargetRevocationGen('pre_sales', item.conversationNo)
        // R6 P1-03 + R7 P1-02: preserve post-revocation explicit claim/takeover overlay (`claimAuthorityLayer`)
        // across ordinary detail GETs while scrubbing stale pre-revocation row text.
        const minAuthorizingSeq = scrubbedThisItem
          ? Math.max(snapshotStartSeq, revokedEntry?.revokedAtSyncSeq ?? 0)
          : snapshotStartSeq
        const exemptByRecentClaim =
          Boolean(claimAuth)
          && claimAuth!.seq > minAuthorizingSeq
          && (claimAuth!.targetRevocationGen === undefined || claimAuth!.targetRevocationGen === liveTargetGen)
          && (scrubbedThisItem || !(itemActivityMs > 0 && claimActivityMs > 0 && itemActivityMs > claimActivityMs))
          && !(
            prevEntry
            && prevEntry.unreadableActivityMs > 0
            && claimActivityMs > 0
            && claimActivityMs < prevEntry.unreadableActivityMs
          )
        if (exemptByRecentClaim) {
          exemptedByClaimConvs.add(item.conversationNo)
          continue
        }

        downgradedConvs.push(item.conversationNo)
        if (scrubbedThisItem) {
          continue
        }
        const hasOverlay = item.conversationNo in preSalesOverlaysRef.current
        const prevUnreadableMs = prevEntry?.unreadableActivityMs ?? 0
        const nextSignature = `${item.status}|${item.receptionStatus}|${item.claimedBy?.id ?? ''}|${item.closedAt ?? ''}|${item.viewerAccess?.mode ?? ''}`
        const hasNewerUnreadableEvidence =
          (itemActivityMs > 0 && itemActivityMs > prevUnreadableMs)
          || (prevEntry?.canReadFullText === false && prevEntry.unreadableSignature !== null && prevEntry.unreadableSignature !== nextSignature)
        const shouldBump = prevEntry?.canReadFullText !== false || hasOverlay || hasNewerUnreadableEvidence
        threadListAuthStateRef.current[key] = {
          canReadFullText: false,
          unreadableActivityMs: Math.max(prevUnreadableMs, itemActivityMs),
          unreadableSnapshotStartSeq: shouldBump
            ? snapshotStartSeq
            : (prevEntry?.unreadableSnapshotStartSeq ?? snapshotStartSeq),
          unreadableSignature: nextSignature,
        }
        if (shouldBump) {
          convsNeedingRevocationBump.add(item.conversationNo)
        }
      }
      if (convsNeedingRevocationBump.size > 0) {
        const bumpedEntries: Array<[string, number]> = []
        for (const no of convsNeedingRevocationBump) {
          const nextGen = bumpTargetRevocationGen('pre_sales', no)
          bumpedEntries.push([`pre_sales:${no}`, nextGen])
        }
        setListDowngradeGens((prev) => {
          const nextMap = { ...prev }
          for (const [k, gen] of bumpedEntries) {
            nextMap[k] = Math.max(nextMap[k] ?? 0, gen)
          }
          return nextMap
        })
      }
      if (downgradedConvs.length > 0) {
        const downgradedSet = new Set(downgradedConvs)
        setPreSalesOverlays((prev) => {
          let changed = false
          const copy = { ...prev }
          for (const no of downgradedSet) {
            if (no in copy) {
              delete copy[no]
              changed = true
            }
          }
          if (changed) preSalesOverlaysRef.current = copy
          return changed ? copy : prev
        })
      }

      const effectiveNext = scrubbedStaleRevokedItem
        ? { ...next, items: sanitizedItems, total: Math.max(0, next.total - removedCount) }
        : next
      preSalesCommittedSeqRef.current = reqId
      preSalesHasSharedReadonlyRef.current = effectiveNext.items.some((item) => item.viewerAccess?.mode === 'shared_readonly')
      const nextPreSalesEntry = {
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        view: reqView,
        page: reqPage,
        snapshotStartSeq,
        exemptedTargetNos: exemptedByClaimConvs,
        data: effectiveNext,
      }
      preSalesDataStateRef.current = nextPreSalesEntry
      setPreSalesDataState(nextPreSalesEntry)
      setPreSalesErrorState(null)
      if (scrubbedStaleRevokedItem && activePreSalesRequestsRef.current.size === 0 && reqId === preSalesReqRef.current) {
        void loadPreSalesRef.current({ background: true })
      }
    } catch (err) {
      activePreSalesRequestsRef.current.delete(reqId)
      if (
        !mountedRef.current
        || accessGenRef.current !== reqAccessGen
        || bulkAuthGenRef.current !== reqBulkAuthGen
        || selfRef.current?.merchantId !== reqMerchantId
        || preSalesFilterGenRef.current !== reqFilterGen
        || activePreSalesFilterRef.current.view !== reqView
        || activePreSalesFilterRef.current.page !== reqPage
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
        || reqId <= preSalesCommittedSeqRef.current
      ) {
        return
      }
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if (status === 403 || status === 404 || code === 'FORBIDDEN') {
        if (reqId !== preSalesReqRef.current) return
        evictRevokedView(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      const hasCommittedPreData = Boolean(
        preSalesDataStateRef.current
        && preSalesDataStateRef.current.sessionKey === reqSessionKey
        && preSalesDataStateRef.current.merchantId === reqMerchantId
        && preSalesDataStateRef.current.view === reqView
        && preSalesDataStateRef.current.page === reqPage,
      )
      const noOtherInFlightWithoutSnapshot =
        !hasCommittedPreData && activePreSalesRequestsRef.current.size === 0
      if (
        hasCommittedPreData
        || (!noOtherInFlightWithoutSnapshot && (background || reqId !== preSalesForegroundReqRef.current))
      ) {
        return
      }
      setPreSalesErrorState({
        sessionKey: reqSessionKey,
        merchantId: reqMerchantId,
        view: reqView,
        page: reqPage,
        message: getApiErrorMessage(err, '售前咨询加载失败'),
      })
    }
  }, [preSalesView, preSalesPage, allocateSyncSeq, bumpTargetRevocationGen, evictRevokedView, getTargetRevocationGen])

  const loadRef = useRef(load)
  loadRef.current = load
  const loadPreSalesRef = useRef(loadPreSales)
  loadPreSalesRef.current = loadPreSales

  const refreshActiveListOnly = useCallback((opts?: { background?: boolean }) => {
    const background = opts?.background ?? true
    if (channelRef.current === 'pre_sales') {
      void loadPreSalesRef.current({ background })
    } else {
      void loadRef.current({ background })
    }
  }, [])

  const refreshCurrentList = useCallback(() => {
    if (selfRef.current && effectiveSessionKey) {
      void refreshMerchantSupportSummary({
        force: true,
        expectedScope: {
          sessionKey: effectiveSessionKey,
          merchantId: selfRef.current.merchantId,
          dutyTenureKey: selfRef.current.dutyTenureKey ?? null,
        },
      })
    }
    loadCsSummary()
    refreshActiveListOnly({ background: true })
  }, [effectiveSessionKey, loadCsSummary, refreshActiveListOnly, refreshMerchantSupportSummary])

  // P0-02: bulk_release synchronously bumps parent `bulkAuthGen`, invalidates all in-flight detail
  // and list requests, wipes cached overlays & list previews, and triggers clean re-auth.
  const handleDutyUpdated = useCallback((result?: DutyStatusUpdateResult) => {
    const releasedCount =
      (result?.releasedAfterSalesCount ?? 0) + (result?.releasedPreSalesCount ?? 0)
    if (releasedCount > 0) {
      bulkAuthGenRef.current += 1
      threadListAuthStateRef.current = {}
    threadRevokedAtListReqIdRef.current = {}
      setBulkAuthGen(bulkAuthGenRef.current)
      listRequestRef.current += 1
      foregroundListRequestRef.current += 1
      committedListSeqRef.current = 0
      activeListRequestsRef.current.clear()
      preSalesReqRef.current += 1
      preSalesForegroundReqRef.current += 1
      preSalesCommittedSeqRef.current = 0
      activePreSalesRequestsRef.current.clear()
      afterSalesOverlaysRef.current = {}
      preSalesOverlaysRef.current = {}
      setAfterSalesOverlays({})
      setPreSalesOverlays({})
      dataStateRef.current = null
      preSalesDataStateRef.current = null
      setDataState(null)
      setPreSalesDataState(null)
      invalidateMerchantSupportSummary({ clearSummary: false })
    }
    void loadSelf({ background: true })
    if (selfRef.current && effectiveSessionKey) {
      void refreshMerchantSupportSummary({
        force: true,
        expectedScope: {
          sessionKey: effectiveSessionKey,
          merchantId: selfRef.current.merchantId,
          dutyTenureKey: selfRef.current.dutyTenureKey ?? null,
        },
      })
    }
    loadCsSummary()
    refreshActiveListOnly({ background: releasedCount === 0 })
  }, [
    effectiveSessionKey,
    invalidateMerchantSupportSummary,
    loadCsSummary,
    loadSelf,
    refreshActiveListOnly,
    refreshMerchantSupportSummary,
  ])

  // P1-05: coordinate realtime invalidations with global nav via shared scheduler dispatchSeq
  // so `cs.merchant` / `all.visible` produces AT MOST ONE unread-summary GET!
  const handleMerchantSyncForTopic = useCallback((topic: 'cs.merchant' | 'all.visible' | 'poll') => {
    void loadSelf({ background: true })
    if (selfRef.current) {
      const dispatchSeq = topic === 'poll' ? 0 : getInvalidationScheduler().getTopicDispatchSeq(topic)
      void refreshMerchantSupportSummary({
        dispatchSeq,
        expectedScope: effectiveSessionKey
          ? {
              sessionKey: effectiveSessionKey,
              merchantId: selfRef.current.merchantId,
              dutyTenureKey: selfRef.current.dutyTenureKey ?? null,
            }
          : undefined,
      })
      loadCsSummary()
      refreshActiveListOnly({ background: true })
    }
  }, [effectiveSessionKey, loadCsSummary, loadSelf, refreshActiveListOnly, refreshMerchantSupportSummary])

  const handleCsMerchantInvalidation = useCallback(() => handleMerchantSyncForTopic('cs.merchant'), [handleMerchantSyncForTopic])
  const handleAllVisibleInvalidation = useCallback(() => handleMerchantSyncForTopic('all.visible'), [handleMerchantSyncForTopic])
  const handleDegradedPoll = useCallback(() => handleMerchantSyncForTopic('poll'), [handleMerchantSyncForTopic])

  useNotificationInvalidation('cs.merchant', handleCsMerchantInvalidation)
  useNotificationInvalidation('all.visible', handleAllVisibleInvalidation)
  useCsDegradedPolling({
    enabled: Boolean(self) && !fatal,
    onPoll: handleDegradedPoll,
  })

  const {
    shopPresence,
    rateLimited: presenceRateLimited,
    networkError: presenceNetworkError,
    triggerHeartbeat: triggerPresenceHeartbeat,
  } = useMerchantCsPresence({
    self,
    enabled: Boolean(self) && !fatal && !summaryConfirmedDifferentScope && !currentScopeSummaryForbidden,
    onAccessDenied: evictRevokedView,
    onTenureConflict: () => {
      void loadSelf({ background: true })
    },
  })

  // P0-03: immediately evict all protected workbench data when current-scope summary confirms 403/404 revocation
  // (even if `/self`, list, and detail refreshes are transiently offline).
  useEffect(() => {
    if (!currentScopeSummaryForbidden) return
    evictRevokedView(merchantSupportSummaryForbiddenReason ?? '无法进入店铺工作台')
  }, [currentScopeSummaryForbidden, merchantSupportSummaryForbiddenReason, evictRevokedView])

  // P0-02: immediately evict old shop/tenure workbench data when summary 200 confirms a new shop or tenure
  // (even when `/self`, list, and detail refreshes fail transiently).
  useEffect(() => {
    if (!summaryConfirmedDifferentScope) return
    evictForScopeTransition(confirmedSummaryScopeKey)
  }, [summaryConfirmedDifferentScope, confirmedSummaryScopeKey, evictForScopeTransition])

  // Confirm authoritative `(sessionKey, merchantId, dutyTenureKey)` with the appStore summary coordinator
  // whenever `/self` identifies a shop/tenure (never fires a duplicate GET if already ready or in-flight).
  const selfMerchantId = self?.merchantId ?? null
  const selfDutyTenureKey = self?.dutyTenureKey ?? null
  useEffect(() => {
    if (selfMerchantId === null || !effectiveSessionKey) return
    void confirmMerchantSupportScope({
      sessionKey: effectiveSessionKey,
      merchantId: selfMerchantId,
      dutyTenureKey: selfDutyTenureKey,
    })
    loadCsSummary()
  }, [selfMerchantId, selfDutyTenureKey, effectiveSessionKey, confirmMerchantSupportScope, loadCsSummary])

  useEffect(() => {
    if (!self || channel !== 'after_sales' || awaitingAutoRoute) return
    const activeListRequests = activeListRequestsRef.current
    listFilterGenRef.current += 1
    committedListSeqRef.current = 0
    activeListRequests.clear()
    dataHasSharedReadonlyRef.current = false
    void load()
    return () => {
      listFilterGenRef.current += 1
      listRequestRef.current += 1
      foregroundListRequestRef.current += 1
      activeListRequests.clear()
    }
  }, [self, channel, awaitingAutoRoute, load])

  useEffect(() => {
    if (!self || channel !== 'pre_sales' || awaitingAutoRoute) return
    const activePreSalesRequests = activePreSalesRequestsRef.current
    preSalesFilterGenRef.current += 1
    preSalesCommittedSeqRef.current = 0
    activePreSalesRequests.clear()
    preSalesHasSharedReadonlyRef.current = false
    void loadPreSales()
    return () => {
      preSalesFilterGenRef.current += 1
      preSalesReqRef.current += 1
      preSalesForegroundReqRef.current += 1
      activePreSalesRequests.clear()
    }
  }, [self, channel, awaitingAutoRoute, loadPreSales])

  // Derive verified server row watermark for the active thread (list -> detail immediate sync bridge).
  const openAfterSalesHasClaimAuth = Boolean(effectiveOpenNo && afterSalesOverlays[effectiveOpenNo]?.claimAuthorityLayer)
  const observedAfterSalesWatermark = useMemo<MerchantRowWatermark | null>(() => {
    if (!effectiveOpenNo || !dataEntry) return null
    const row = dataEntry.data.items.find((t) => t.ticketNo === effectiveOpenNo)
    if (!row) return null
    const canReadFullText = row.viewerAccess?.canReadFullText !== false
    return {
      targetNo: row.ticketNo,
      lastMessageId: row.lastMessage?.id ?? null,
      lastActivityAt: row.lastActivityAt,
      status: row.status,
      receptionStatus: row.receptionStatus ?? '',
      canReadFullText,
      downgradeExemptedByClaim: Boolean(
        !canReadFullText && dataEntry.exemptedTargetNos.has(row.ticketNo) && openAfterSalesHasClaimAuth,
      ),
      snapshotStartSeq: dataEntry.snapshotStartSeq,
    }
  }, [effectiveOpenNo, dataEntry, openAfterSalesHasClaimAuth])

  const openPreSalesHasClaimAuth = Boolean(effectiveOpenPreSalesNo && preSalesOverlays[effectiveOpenPreSalesNo]?.claimAuthorityLayer)
  const observedPreSalesWatermark = useMemo<MerchantRowWatermark | null>(() => {
    if (!effectiveOpenPreSalesNo || !preSalesEntry) return null
    const row = preSalesEntry.data.items.find((c) => c.conversationNo === effectiveOpenPreSalesNo)
    if (!row) return null
    const canReadFullText = row.viewerAccess?.canReadFullText !== false
    return {
      targetNo: row.conversationNo,
      lastMessageId: row.lastMessage?.id ?? null,
      lastActivityAt: row.lastActivityAt,
      status: row.status,
      receptionStatus: row.receptionStatus,
      canReadFullText,
      downgradeExemptedByClaim: Boolean(
        !canReadFullText && preSalesEntry.exemptedTargetNos.has(row.conversationNo) && openPreSalesHasClaimAuth,
      ),
      snapshotStartSeq: preSalesEntry.snapshotStartSeq,
    }
  }, [effectiveOpenPreSalesNo, preSalesEntry, openPreSalesHasClaimAuth])

  const handleAfterSalesTargetRevoked = useCallback(
    (
      targetNo: string,
      scope: MerchantThreadScopeSnapshot,
      opts: { reason: MerchantThreadRevocationReason; closeIfActive: boolean; handledByActivePane?: boolean },
    ) => handleTargetThreadRevoked('after_sales', targetNo, scope, opts),
    [handleTargetThreadRevoked],
  )
  const handlePreSalesTargetRevoked = useCallback(
    (
      targetNo: string,
      scope: MerchantThreadScopeSnapshot,
      opts: { reason: MerchantThreadRevocationReason; closeIfActive: boolean; handledByActivePane?: boolean },
    ) => handleTargetThreadRevoked('pre_sales', targetNo, scope, opts),
    [handleTargetThreadRevoked],
  )
  const handleCloseAfterSales = useCallback(() => setOpenNo(null), [setOpenNo])
  const handleClosePreSales = useCallback(() => setOpenPreSalesNo(null), [setOpenPreSalesNo])
  const handleDutyChangedBg = useCallback(() => { void loadSelf({ background: true }) }, [loadSelf])

  const leaveDialog = (
    <ConfirmDialog
      open={leaveOpen}
      onOpenChange={setLeaveOpen}
      title="退出店铺？"
      description="退出后你将无法再查看和处理这家店铺的会话，分派给你的会话会变为未分派。"
      confirmLabel="退出"
      tone="danger"
      onConfirm={async () => {
        if (leaving) return
        setLeaveOpen(false)
        setLeaving(true)
        const context = getAuthSessionContext(useAuthStore.getState())
        try {
          await leaveShop()
          if (context) {
            await fetchMeWithRoleHealing()
              .then((me) => {
                if (matchesAuthSessionContext(context, getAuthSessionContext(useAuthStore.getState()))) {
                  useAuthStore.getState().setUser(me, context)
                }
              })
              .catch(() => undefined)
          }
          showToast('已退出店铺', 'success')
          navigate('/', { replace: true })
        } catch (err) {
          showToast(getApiErrorMessage(err, '退出失败'), 'error')
        } finally {
          setLeaving(false)
        }
      }}
    />
  )

  // Shop owners navigate /merchant-support inside MerchantShell in drawer presentation (P1-06 + P2-01):
  // zero fixed 240px desktop sidebar, single PanelNav owner, full-height workspace column.
  const showMerchantShell = !fatal
    && hasMerchantCapability(user, 'history.read')
    && self?.memberRole === 'owner'
  const wrapContent = (content: ReactNode) => (
    showMerchantShell
      ? <MerchantShell active="conversations" navPresentation="drawer">{content}</MerchantShell>
      : content
  )

  if (fatal) {
    const canLeaveRestrictedShop = !fatal.retryable && Boolean(user?.merchantStaff)
    return wrapContent(
      <div className={showMerchantShell ? 'card space-y-4' : 'card max-w-3xl mx-auto space-y-4'}>
        <ErrorState
          title="无法进入店铺工作台"
          description={fatal.message}
          onRetry={fatal.retryable ? () => void loadSelf() : undefined}
          testId="merchant-support-fatal"
        />
        {canLeaveRestrictedShop && (
          <div className="flex flex-col items-center gap-2 border-t border-[var(--color-border)] pt-4 text-center">
            <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
              当前无法查看「{user!.merchantStaff!.merchantName}」的订单会话；如不再担任该店客服，可主动退出团队。
            </p>
            <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`} disabled={leaving} onClick={() => setLeaveOpen(true)}>
              {leaving ? '退出中…' : '退出店铺'}
            </button>
          </div>
        )}
        {leaveDialog}
      </div>,
    )
  }
  if (!self || summaryConfirmedDifferentScope || currentScopeSummaryForbidden) {
    return wrapContent(<div className={showMerchantShell ? undefined : 'max-w-5xl mx-auto w-full'}><TableSkeleton /></div>)
  }

  const canOpenTeamSettings = self.memberRole === 'owner' && (self.canManageTeamPolicy ?? self.canWrite)
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  const preSalesPages = preSalesData ? Math.max(1, Math.ceil(preSalesData.total / preSalesData.pageSize)) : 1
  const afterSalesWaitingHuman = unread?.afterSalesWaitingHuman ?? 0
  const preSalesWaitingHuman = unread?.preSalesWaitingHuman ?? 0
  const otherChannel: WorkbenchChannel = channel === 'after_sales' ? 'pre_sales' : 'after_sales'
  const otherChannelWaitingHuman = channel === 'after_sales' ? preSalesWaitingHuman : afterSalesWaitingHuman
  const otherChannelLabel = otherChannel === 'pre_sales' ? '售前咨询' : '订单售后'
  const activeChannelWaitingHuman = channel === 'after_sales' ? afterSalesWaitingHuman : preSalesWaitingHuman

  const showPresenceStrip = Boolean(shopPresence || presenceRateLimited || presenceNetworkError)
  const mobileThreadCoversPage = !isDesktopWorkbench && activeThread !== null
  const crossChannelWaitingAlertInfo = otherChannelWaitingHuman > 0
    ? {
        targetChannel: otherChannel,
        targetLabel: otherChannelLabel,
        count: otherChannelWaitingHuman,
        onJump: () => jumpToWaitingHuman(otherChannel),
      }
    : null

  return wrapContent(
    <div
      className={`flex flex-col gap-1.5 w-full ${
        isDesktopWorkbench ? 'flex-1 min-h-0 overflow-hidden' : ''
      }`}
      data-testid="merchant-support-page"
    >
      {/* Top Workbench Header & Compact Duty / Presence / Cross-Channel Alert Strips */}
      <div
        ref={(el) => {
          if (!el) return
          if (mobileThreadCoversPage) el.setAttribute('inert', '')
          else el.removeAttribute('inert')
        }}
        aria-hidden={mobileThreadCoversPage ? true : undefined}
        className="shrink-0 flex flex-col gap-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <h1
            className="font-heading text-base sm:text-lg font-bold text-[var(--color-text)] flex items-center gap-2 min-w-0 flex-1"
            title={`${MERCHANT_SUPPORT_ENTRY_LABEL} · ${self.merchantName}`}
          >
            <Headset className="w-5 h-5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
            <span className="truncate">{MERCHANT_SUPPORT_ENTRY_LABEL} · {self.merchantName}</span>
          </h1>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {self.memberRole === 'owner' && (
              <Link
                to="/merchant/customer-service"
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1`}
                data-testid="merchant-support-cs-console-link"
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>付费客服设置</span>
              </Link>
            )}
            {canOpenTeamSettings && (
              <button
                type="button"
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer`}
                onClick={() => setStaffOpen(true)}
                data-testid="merchant-support-staff"
              >
                <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>客服管理</span>
              </button>
            )}
            {self.memberRole === 'staff' && (
              <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer`} onClick={() => setLeaveOpen(true)}>
                退出店铺
              </button>
            )}
            <button
              type="button"
              className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer`}
              onClick={() => {
                void loadSelf({ background: true })
                if (effectiveSessionKey) {
                  void refreshMerchantSupportSummary({
                    force: true,
                    expectedScope: {
                      sessionKey: effectiveSessionKey,
                      merchantId: self.merchantId,
                      dutyTenureKey: self.dutyTenureKey ?? null,
                    },
                  })
                }
                loadCsSummary()
                triggerPresenceHeartbeat()
                if (channel === 'pre_sales') void loadPreSales()
                else void load()
              }}
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {!self.canWrite && (
          <p className="rounded-xl bg-[var(--color-warning-bg)] px-3 py-1 text-xs sm:text-sm text-[var(--color-warning-text)]">
            店铺当前状态只允许查看会话。
          </p>
        )}

        <div className={showPresenceStrip ? 'grid grid-cols-1 lg:grid-cols-2 gap-1.5 items-stretch' : 'flex flex-col'}>
          <MerchantCsDutyBar
            self={self}
            onDutyUpdated={handleDutyUpdated}
            onAccessDenied={evictRevokedView}
          />

          <MerchantCsTeamPresenceStrip
            shopPresence={shopPresence}
            rateLimited={presenceRateLimited}
            networkError={presenceNetworkError}
          />
        </div>

        {csSummary && (
          <div
            className={`rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-xs flex items-center gap-x-3 gap-y-0.5 flex-wrap lg:flex-nowrap lg:overflow-x-auto lg:whitespace-nowrap ${CHAT_MUTED_TEXT_CLASS}`}
            data-testid="merchant-cs-status-strip"
          >
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)]">
              <Bot className="w-3.5 h-3.5 text-[var(--color-chat-action)] shrink-0" aria-hidden="true" />
              客服服务状态：
              {csSummary.servicePeriod.logicalStatus === 'active'
                ? `生效中（剩余 ${csSummary.servicePeriod.remainingReplies} 次 AI 回复）`
                : csSummary.servicePeriod.logicalStatus === 'grace'
                  ? '收尾期（已有会话可继续）'
                  : '未开通付费服务'}
            </span>
            <span>
              知识库：{csSummary.publishedKnowledge ? `v${csSummary.publishedKnowledge.versionNo}（${csSummary.publishedKnowledge.faqCount} 条 FAQ）` : '未发布'}
            </span>
            <span>
              AI：{csSummary.switches.aiPaused ? '已暂停' : `${csSummary.switches.preSalesAiEnabled ? '售前开' : '售前关'} / ${csSummary.switches.afterSalesAiEnabled ? '售后开' : '售后关'}`}
            </span>
            {csSummary.publishedKnowledge?.serviceHoursText && (
              <span>服务时间：{csSummary.publishedKnowledge.serviceHoursText}</span>
            )}
          </div>
        )}

        {/* Cross-channel unclaimed waiting-human strong alert banner (rendered inside mobile thread layer when active on <1024px) */}
        {otherChannelWaitingHuman > 0 && !mobileThreadCoversPage && (
          <div
            role="status"
            aria-live="polite"
            data-testid="merchant-cross-channel-waiting-alert"
            className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning-text)_30%,transparent)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] px-3 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {otherChannelLabel}有 {formatBadgeCount(otherChannelWaitingHuman)} 条未认领待人工会话，请及时接待
              </span>
            </span>
            <button
              type="button"
              onClick={() => jumpToWaitingHuman(otherChannel)}
              data-testid="merchant-cross-channel-jump"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg inline-flex items-center gap-1 shrink-0 py-1 px-2.5 text-xs font-semibold cursor-pointer`}
            >
              <span>立即前往{otherChannelLabel}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Main Responsive Workbench: 3-col (>=1280), 2-col (1024-1279), 1-col (<1024) */}
      <div
        className={
          isDesktopWorkbench
            ? 'flex-1 min-h-0 flex items-stretch gap-3 w-full overflow-hidden'
            : 'flex flex-col gap-3 w-full'
        }
        data-testid="merchant-workbench-layout"
        data-workbench-columns={workbenchColumns}
      >
        {/* Left Column: Channels, Filters & Scrollable Conversation List */}
        <aside
          aria-label="商家会话列表"
          data-testid="merchant-workbench-list-pane"
          className={
            isDesktopWorkbench
              ? 'w-[300px] xl:w-[328px] shrink-0 min-h-0 card !p-0 flex flex-col overflow-hidden'
              : activeThread
                ? 'hidden'
                : 'card !p-0 flex flex-col overflow-hidden w-full'
          }
        >
          {/* Channel Switcher */}
          <div className="shrink-0 p-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-1.5" role="tablist" aria-label="接待频道">
              <button
                type="button"
                role="tab"
                aria-selected={channel === 'after_sales'}
                className={`${
                  channel === 'after_sales' ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS
                } rounded-lg py-1.5 px-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-w-0 cursor-pointer transition-colors`}
                onClick={() => selectChannel('after_sales')}
                data-testid="merchant-channel-after-sales"
              >
                <Headset className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">订单售后</span>
                {afterSalesWaitingHuman > 0 && (
                  <span
                    data-testid="merchant-channel-after-sales-waiting"
                    className="rounded-full bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[color-mix(in_srgb,var(--color-warning-text)_30%,transparent)] px-1.5 py-0.5 text-[10px] font-bold leading-none shrink-0"
                  >
                    待人工 {formatBadgeCount(afterSalesWaitingHuman)}
                  </span>
                )}
                {unread && unread.afterSalesUnread > 0 && (
                  <span className="rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none shrink-0">
                    {formatBadgeCount(unread.afterSalesUnread)}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={channel === 'pre_sales'}
                className={`${
                  channel === 'pre_sales' ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS
                } rounded-lg py-1.5 px-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-w-0 cursor-pointer transition-colors`}
                onClick={() => selectChannel('pre_sales')}
                data-testid="merchant-channel-pre-sales"
              >
                <MessageCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">售前咨询</span>
                {preSalesWaitingHuman > 0 && (
                  <span
                    data-testid="merchant-channel-pre-sales-waiting"
                    className="rounded-full bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[color-mix(in_srgb,var(--color-warning-text)_30%,transparent)] px-1.5 py-0.5 text-[10px] font-bold leading-none shrink-0"
                  >
                    待人工 {formatBadgeCount(preSalesWaitingHuman)}
                  </span>
                )}
                {unread && unread.preSalesUnread > 0 && (
                  <span className="rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none shrink-0">
                    {formatBadgeCount(unread.preSalesUnread)}
                  </span>
                )}
              </button>
            </div>

            {/* Channel-specific View Filters */}
            {channel === 'after_sales' ? (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="会话筛选">
                {VIEWS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={view === key}
                    className={`${
                      view === key ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS
                    } rounded-lg py-1 px-2 text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors`}
                    onClick={() => {
                      userNavGenRef.current += 1
                      setView(key)
                      setPage(1)
                    }}
                  >
                    <span>{label}</span>
                    {key === 'waiting_human' && activeChannelWaitingHuman > 0 && (
                      <span className="rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none">
                        {formatBadgeCount(activeChannelWaitingHuman)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="售前咨询筛选">
                {PRE_SALES_VIEWS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={preSalesView === key}
                    className={`${
                      preSalesView === key ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS
                    } rounded-lg py-1 px-2 text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors`}
                    onClick={() => {
                      userNavGenRef.current += 1
                      setPreSalesView(key)
                      setPreSalesPage(1)
                    }}
                  >
                    <span>{label}</span>
                    {key === 'waiting_human' && activeChannelWaitingHuman > 0 && (
                      <span className="rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none">
                        {formatBadgeCount(activeChannelWaitingHuman)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Scrollable List Body */}
          <div className={isDesktopWorkbench ? 'flex-1 min-h-0 overflow-y-auto overscroll-contain' : ''}>
            {awaitingAutoRoute ? (
              <div className="p-3" role="status" aria-label="正在定位默认接待频道">
                <TableSkeleton />
              </div>
            ) : channel === 'after_sales' ? (
              error ? (
                <div className="p-4">
                  <ErrorState title="会话加载失败" description={error} onRetry={load} />
                </div>
              ) : !data ? (
                <div className="p-3">
                  <TableSkeleton />
                </div>
              ) : data.items.length === 0 ? (
                <div className="p-4">
                  <EmptyState icon={Headset} spotIcon="empty-support" title="没有符合条件的会话" compact />
                </div>
              ) : (
                <ul className="divide-y divide-[var(--color-border)]">
                  {data.items.map((t) => {
                    const overlay = afterSalesOverlays[t.ticketNo]
                    const listSeq = dataEntry?.snapshotStartSeq ?? 0
                    const itemActivityMs = Date.parse(t.lastActivityAt) || 0
                    const claimAuth = overlay?.claimAuthorityLayer
                    const claimActivityMs = claimAuth?.activityAt ? (Date.parse(claimAuth.activityAt) || 0) : 0
                    const overlayGrantsFullText = Boolean(
                      claimAuth
                      && claimAuth.seq > listSeq
                      && !(itemActivityMs > 0 && claimActivityMs > 0 && itemActivityMs > claimActivityMs),
                    )
                    const canRead = t.viewerAccess?.canReadFullText !== false || overlayGrantsFullText
                    const applied = canRead
                      ? applyThreadPreviewOverlay(
                          {
                            lastMessage: t.lastMessage ?? null,
                            activityAt: t.lastActivityAt,
                            status: t.status,
                            receptionStatus: t.receptionStatus,
                            claimedBy: t.claimedBy ?? null,
                            assignee: t.assignee,
                            closedAt: t.closedAt,
                          },
                          overlay,
                          listSeq,
                          currentSessionKey,
                        )
                      : null
                    const displayStatus = ((applied?.status ?? t.status) as TicketStatus)
                    const displayReception = (applied?.receptionStatus ?? t.receptionStatus) as MemberTicketSummary['receptionStatus']
                    const displayClaimedBy = applied?.claimedBy !== undefined ? applied.claimedBy : t.claimedBy
                    const displayAssignee = applied?.assignee !== undefined ? applied.assignee : t.assignee
                    const displayLastMessage = canRead ? (applied?.lastMessage ?? t.lastMessage ?? null) : null
                    const isSelected = activeThread?.channel === 'after_sales' && activeThread.targetNo === t.ticketNo
                    return (
                      <li key={t.ticketNo}>
                        <button
                          type="button"
                          aria-current={isSelected ? 'true' : undefined}
                          className={`w-full text-left px-3.5 py-2.5 flex flex-col gap-1 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--color-primary-tint)] border-l-2 border-l-[var(--color-primary)]'
                              : 'hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]'
                          }`}
                          onClick={() => setOpenNo(t.ticketNo)}
                          data-testid="merchant-support-row"
                        >
                          <span className="flex items-center justify-between gap-2 min-w-0">
                            <span className="font-semibold text-sm text-[var(--color-text)] truncate inline-flex items-center gap-1.5 min-w-0">
                              <span className="truncate">{t.order?.productNameSnapshot ?? t.subject}</span>
                              {(t.unreadCount ?? 0) > 0 && (
                                <span className="shrink-0 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none">
                                  {formatBadgeCount(t.unreadCount!)}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 inline-flex items-center gap-1">
                              {displayReception && (
                                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${RECEPTION_STATUS_TONE[displayReception]}`}>
                                  {RECEPTION_STATUS_LABELS[displayReception]}
                                </span>
                              )}
                              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${STATUS_TONE[displayStatus]}`}>
                                {MEMBER_STATUS[displayStatus]}
                              </span>
                            </span>
                          </span>
                          {displayLastMessage?.preview ? (
                            <span
                              className={`text-xs ${CHAT_MUTED_TEXT_CLASS} truncate`}
                              data-testid="merchant-support-row-preview"
                            >
                              {displayLastMessage.preview}
                            </span>
                          ) : t.viewerAccess?.mode === 'claimable' ? (
                            <span className="text-xs text-[var(--color-chat-action)] font-medium">
                              认领后可看全文
                            </span>
                          ) : null}
                          <span className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS} flex flex-wrap gap-x-2.5 gap-y-0.5`}>
                            <span>{categoryLabel(t.category)}</span>
                            <span>{t.order?.orderNo ?? t.ticketNo}</span>
                            <span className="truncate max-w-[140px]">{t.buyer.nickname ?? t.buyer.email}</span>
                            <span>处理人 {displayAssignee?.nickname ?? '未分派'}</span>
                            {displayClaimedBy && <span>接待中 {displayClaimedBy.nickname ?? `#${displayClaimedBy.id}`}</span>}
                            {t.viewerAccess?.mode === 'shared_readonly' && <span>旁观只读</span>}
                            {t.escalatedAt && <span className="text-[var(--color-warning-text)]">平台已介入</span>}
                            {t.overdue && <span className="text-[var(--color-danger-text)] font-semibold">超过 24 小时未回复</span>}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : preSalesError ? (
              <div className="p-4">
                <ErrorState title="售前咨询加载失败" description={preSalesError} onRetry={() => void loadPreSales()} />
              </div>
            ) : !preSalesData ? (
              <div className="p-3">
                <TableSkeleton />
              </div>
            ) : preSalesData.items.length === 0 ? (
              <div className="p-4">
                <EmptyState icon={MessageCircle} spotIcon="empty-support" title="没有符合条件的售前咨询" compact />
              </div>
            ) : (
              <ul className="divide-y divide-[var(--color-border)]">
                {preSalesData.items.map((item) => {
                  const overlay = preSalesOverlays[item.conversationNo]
                  const listSeq = preSalesEntry?.snapshotStartSeq ?? 0
                  const itemActivityMs = Date.parse(item.lastActivityAt) || 0
                  const claimAuth = overlay?.claimAuthorityLayer
                  const claimActivityMs = claimAuth?.activityAt ? (Date.parse(claimAuth.activityAt) || 0) : 0
                  const overlayGrantsFullText = Boolean(
                    claimAuth
                    && claimAuth.seq > listSeq
                    && !(itemActivityMs > 0 && claimActivityMs > 0 && itemActivityMs > claimActivityMs),
                  )
                  const canRead = item.viewerAccess?.canReadFullText !== false || overlayGrantsFullText
                  const applied = canRead
                    ? applyThreadPreviewOverlay(
                        {
                          lastMessage: item.lastMessage ?? null,
                          activityAt: item.lastActivityAt,
                          status: item.status,
                          receptionStatus: item.receptionStatus,
                          claimedBy: item.claimedBy,
                          closedAt: item.closedAt,
                          graceCloseAt: item.graceCloseAt,
                        },
                        overlay,
                        listSeq,
                        currentSessionKey,
                      )
                    : null
                  const displayStatus = (applied?.status ?? item.status) as PreSalesMerchantListItem['status']
                  const displayReception = (applied?.receptionStatus ?? item.receptionStatus) as PreSalesMerchantListItem['receptionStatus']
                  const displayClaimedBy = applied?.claimedBy !== undefined ? applied.claimedBy : item.claimedBy
                  const displayLastMessage = canRead ? (applied?.lastMessage ?? item.lastMessage ?? null) : null
                  const displayActivityAt = applied?.activityAt ?? item.lastActivityAt
                  const isSelected = activeThread?.channel === 'pre_sales' && activeThread.targetNo === item.conversationNo
                  return (
                    <li key={item.conversationNo}>
                      <button
                        type="button"
                        aria-current={isSelected ? 'true' : undefined}
                        className={`w-full text-left px-3.5 py-2.5 flex flex-col gap-1 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--color-primary-tint)] border-l-2 border-l-[var(--color-primary)]'
                            : 'hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]'
                        }`}
                        onClick={() => setOpenPreSalesNo(item.conversationNo)}
                        data-testid="merchant-pre-sales-row"
                      >
                        <span className="flex items-center justify-between gap-2 min-w-0">
                          <span className="font-semibold text-sm text-[var(--color-text)] truncate inline-flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{item.sourceProduct?.name ?? '店铺主页通用咨询'}</span>
                            {item.unreadCount > 0 && (
                              <span className="shrink-0 rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[10px] font-bold leading-none">
                                {formatBadgeCount(item.unreadCount)}
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 inline-flex items-center gap-1">
                            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${RECEPTION_STATUS_TONE[displayReception]}`}>
                              {RECEPTION_STATUS_LABELS[displayReception]}
                            </span>
                            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${PRE_SALES_STATUS_TONE[displayStatus]}`}>
                              {PRE_SALES_STATUS_LABELS[displayStatus]}
                            </span>
                          </span>
                        </span>
                        {displayLastMessage?.preview ? (
                          <span
                            className={`text-xs ${CHAT_MUTED_TEXT_CLASS} truncate`}
                            data-testid="merchant-pre-sales-row-preview"
                          >
                            {displayLastMessage.preview}
                          </span>
                        ) : item.viewerAccess?.mode === 'claimable' ? (
                          <span className="text-xs text-[var(--color-chat-action)] font-medium">
                            认领后可看全文
                          </span>
                        ) : null}
                        <span className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS} flex flex-wrap gap-x-2.5 gap-y-0.5`}>
                          <span>{item.conversationNo}</span>
                          <span className="truncate max-w-[140px]">买家 {item.buyer.nickname ?? item.buyer.email}</span>
                          <span>接待人 {displayClaimedBy?.nickname ?? '未认领'}</span>
                          {item.viewerAccess?.mode === 'shared_readonly' && <span>旁观只读</span>}
                          <span>最近活跃 {formatTime(displayActivityAt)}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* Pagination Footer */}
          {channel === 'after_sales' && data && pages > 1 && (
            <div className="shrink-0 px-3 py-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex justify-center items-center gap-3 text-xs">
              <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`} disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
              <span className={`tabular-nums ${CHAT_MUTED_TEXT_CLASS}`}>{page} / {pages}</span>
              <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`} disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          )}
          {channel === 'pre_sales' && preSalesData && preSalesPages > 1 && (
            <div className="shrink-0 px-3 py-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex justify-center items-center gap-3 text-xs">
              <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`} disabled={preSalesPage <= 1} onClick={() => setPreSalesPage(preSalesPage - 1)}>上一页</button>
              <span className={`tabular-nums ${CHAT_MUTED_TEXT_CLASS}`}>{preSalesPage} / {preSalesPages}</span>
              <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`} disabled={preSalesPage >= preSalesPages} onClick={() => setPreSalesPage(preSalesPage + 1)}>下一页</button>
            </div>
          )}
        </aside>

        {/* Center Chat + Right Context Area (strictly single active detail pane) */}
        <div
          className={
            isDesktopWorkbench
              ? 'flex-1 min-w-0 min-h-0 flex items-stretch overflow-hidden'
              : activeThread
                ? 'flex-1 min-w-0 flex flex-col w-full'
                : 'hidden'
          }
        >
          {activeThread?.channel === 'after_sales' ? (
            <MerchantAfterSalesPane
              key={`conv:${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? self.memberRole}`}
              self={self}
              shopPresence={shopPresence}
              ticketNo={activeThread.targetNo}
              accessGenRef={accessGenRef}
              strictPolicyConfirmGen={strictPolicyConfirmGen}
              strictPolicyConfirmGenRef={strictPolicyConfirmGenRef}
              bulkAuthGen={bulkAuthGen}
              bulkAuthGenRef={bulkAuthGenRef}
              threadRevocationGen={revokedThreadGens[`after_sales:${activeThread.targetNo}`] ?? 0}
              listDowngradeGen={listDowngradeGens[`after_sales:${activeThread.targetNo}`] ?? 0}
              occluded={staffOpen || leaveOpen}
              isDesktopWorkbench={isDesktopWorkbench}
              isWideWorkbench={isWideWorkbench}
              crossChannelWaitingAlert={crossChannelWaitingAlertInfo}
              allocateSyncSeq={allocateSyncSeq}
              getTargetRevocationGen={getAfterSalesTargetRevocationGen}
              getTargetUnreadableWatermark={getAfterSalesUnreadableWatermark}
              observedRowWatermark={observedAfterSalesWatermark}
              onThreadProjection={handleAfterSalesProjection}
              onTargetThreadRevoked={handleAfterSalesTargetRevoked}
              onClose={handleCloseAfterSales}
              onChanged={refreshCurrentList}
              onDutyChanged={handleDutyChangedBg}
              onAccessDenied={evictRevokedView}
            />
          ) : activeThread?.channel === 'pre_sales' ? (
            <MerchantPreSalesSheet
              key={`presales:${currentSessionKey ?? 'guest'}:${self.merchantId}:${self.dutyTenureKey ?? self.memberRole}`}
              self={self}
              conversationNo={activeThread.targetNo}
              accessGenRef={accessGenRef}
              strictPolicyConfirmGen={strictPolicyConfirmGen}
              strictPolicyConfirmGenRef={strictPolicyConfirmGenRef}
              bulkAuthGen={bulkAuthGen}
              bulkAuthGenRef={bulkAuthGenRef}
              threadRevocationGen={revokedThreadGens[`pre_sales:${activeThread.targetNo}`] ?? 0}
              listDowngradeGen={listDowngradeGens[`pre_sales:${activeThread.targetNo}`] ?? 0}
              occluded={staffOpen || leaveOpen}
              isDesktopWorkbench={isDesktopWorkbench}
              isWideWorkbench={isWideWorkbench}
              crossChannelWaitingAlert={crossChannelWaitingAlertInfo}
              allocateSyncSeq={allocateSyncSeq}
              getTargetRevocationGen={getPreSalesTargetRevocationGen}
              getTargetUnreadableWatermark={getPreSalesUnreadableWatermark}
              observedRowWatermark={observedPreSalesWatermark}
              onThreadProjection={handlePreSalesProjection}
              onTargetThreadRevoked={handlePreSalesTargetRevoked}
              onClose={handleClosePreSales}
              onChanged={refreshCurrentList}
              onDutyChanged={handleDutyChangedBg}
              onAccessDenied={evictRevokedView}
            />
          ) : (
            <section
              className="card flex-1 min-h-0 flex flex-col items-center justify-center text-center p-8"
              aria-label="商家接待台空状态"
              data-testid="merchant-workbench-empty"
            >
              <div className="w-14 h-14 rounded-2xl bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)] flex items-center justify-center mb-4">
                <Headset className="w-7 h-7" aria-hidden="true" />
              </div>
              <h2 className="font-heading text-lg font-bold text-[var(--color-text)]">
                选择一个会话开始接待
              </h2>
              <p className={`mt-2 max-w-sm text-sm ${CHAT_MUTED_TEXT_CLASS} leading-relaxed`}>
                从左侧列表选择任意订单售后或售前咨询即可查看对话、商品/订单上下文并及时回复。未打开会话前不会自动标记已读。
              </p>
              {(afterSalesWaitingHuman > 0 || preSalesWaitingHuman > 0) && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {afterSalesWaitingHuman > 0 && (
                    <button
                      type="button"
                      className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer`}
                      onClick={() => jumpToWaitingHuman('after_sales')}
                    >
                      查看订单售后待人工（{formatBadgeCount(afterSalesWaitingHuman)}）
                    </button>
                  )}
                  {preSalesWaitingHuman > 0 && (
                    <button
                      type="button"
                      className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer`}
                      onClick={() => jumpToWaitingHuman('pre_sales')}
                    >
                      查看售前咨询待人工（{formatBadgeCount(preSalesWaitingHuman)}）
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {canOpenTeamSettings && (
        <StaffSheet
          key={`staff:${currentSessionKey ?? 'guest'}:${self.merchantId}`}
          open={staffOpen}
          canManageStaff={self.canWrite}
          shopPresence={shopPresence}
          onOpenChange={setStaffOpen}
          onPolicyChanged={() => {
            void loadSelf({ background: true })
            refreshCurrentList()
          }}
        />
      )}
      {leaveDialog}
    </div>,
  )
}

function StaffSheet({
  open,
  canManageStaff,
  shopPresence = null,
  onOpenChange,
  onPolicyChanged,
}: {
  open: boolean
  canManageStaff: boolean
  shopPresence?: MerchantShopPresenceView | null
  onOpenChange: (open: boolean) => void
  onPolicyChanged?: () => void
}) {
  const merchantStatus = useAuthStore((s) => s.user?.merchant?.status)
  const showToast = useAppStore((s) => s.showToast)
  const [data, setData] = useState<StaffOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    if (!canManageStaff) return
    const reqId = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const next = await getStaffOverview()
      if (reqId !== requestRef.current) return
      if (next.canInviteStaff === false) setLink(null)
      setData(next)
      setError(null)
    } catch (err) {
      if (reqId !== requestRef.current) return
      const message = getApiErrorMessage(err, '客服列表加载失败')
      setError(message)
      showToast(message, 'error')
    } finally {
      if (reqId === requestRef.current) setLoading(false)
    }
  }, [canManageStaff, showToast])

  useEffect(() => {
    if (!open) return
    setLink(null)
    if (canManageStaff) {
      void load()
    }
    return () => { requestRef.current += 1 }
  }, [open, canManageStaff, load])

  async function run(action: () => Promise<unknown>, failure: string) {
    setBusy(true)
    try {
      await action()
      void load()
    } catch (err) {
      showToast(getApiErrorMessage(err, failure), 'error')
      if (getApiErrorCode(err) === 'FORBIDDEN') {
        setLink(null)
        void load()
      }
    } finally {
      setBusy(false)
    }
  }

  const canInvite = canManageStaff && merchantStatus !== 'suspended' && (data?.canInviteStaff ?? merchantStatus === 'active')
  return (
    <SideSheet open={open} onOpenChange={onOpenChange} title="客服管理与协作设置" description="管理本店客服成员及同店会话共享查看权限；客服看不到商品、结算和交付内容。" testId="merchant-staff-sheet">
      <div className="flex flex-col gap-5 text-sm">
        <MerchantCsSharedReadControl open={open} onPolicyChanged={onPolicyChanged} />

        {!canManageStaff ? (
          <p className={`rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
            店铺当前为只读状态，不可管理客服成员或发送邀请；你仍可在上方查看历史审计或关闭同店共享只读模式。
          </p>
        ) : loading && !data ? (
          <div className="space-y-3 py-2" role="status" aria-label="正在加载客服列表" data-testid="merchant-staff-skeleton">
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-8 w-24 rounded-lg" />
            </div>
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </div>
        ) : error && !data ? (
          <ErrorState title="客服列表加载失败" description={error} onRetry={() => void load()} testId="merchant-staff-error" />
        ) : !data ? (
          <div className="space-y-3 py-2" role="status" aria-label="正在加载客服列表">
            <Skeleton className="h-12 w-full rounded-lg" />
          </div>
        ) : (
          <>
            {error && (
              <div
                role="alert"
                data-testid="merchant-staff-refresh-error"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]"
              >
                <span>刷新失败：{error}（当前显示上次加载结果）</span>
                <button
                  type="button"
                  className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer disabled:opacity-50`}
                  disabled={loading}
                  onClick={() => void load()}
                >
                  {loading ? '刷新中…' : '重试'}
                </button>
              </div>
            )}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-[var(--color-text)]">在职客服（{data.staff.length}/{data.limit}）</h3>
                <button
                  type="button"
                  className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`}
                  disabled={!canInvite || busy || data.staff.length >= data.limit}
                  onClick={() => void run(async () => {
                    const invite = await createStaffInvite()
                    setLink(`${window.location.origin}/merchant-support/join?token=${invite.token}`)
                  }, '生成邀请失败')}
                >
                  生成邀请链接
                </button>
              </div>
              {!canInvite && <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>店铺当前不能发送邀请。恢复营业后需重新发送，在职客服可继续处理已有会话。</p>}
              {link && canInvite && (
                <div className="rounded-xl border border-[var(--color-border)] p-3 flex flex-col gap-2" data-testid="merchant-staff-invite-link">
                  <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>链接 24 小时内有效、只能使用一次，只会显示这一次。</p>
                  <code className="break-all text-xs">{link}</code>
                  <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs self-start cursor-pointer`} onClick={async () => showToast((await copyToClipboard(link)) ? '已复制' : '复制失败，请手动复制', 'info')}>
                    复制链接
                  </button>
                </div>
              )}
              {data.staff.length === 0 ? (
                <p className={CHAT_MUTED_TEXT_CLASS}>还没有客服。</p>
              ) : (
                <ul className="divide-y divide-[var(--color-border)]">
                  {data.staff.map((s) => {
                    const livePresence = shopPresence?.members.find((m) => m.userId === s.user.id)
                    return (
                      <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="break-all">
                            {s.user.nickname ?? s.user.email}
                            <span className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}> · {s.user.email} · {formatTime(s.createdAt)} 加入</span>
                          </span>
                          {livePresence && (
                            <MerchantMemberPresenceBadge
                              presenceState={livePresence.presenceState}
                              activeLeaseCount={livePresence.activeLeaseCount}
                              showLeaseCount={shopPresence?.presenceMode === 'redis'}
                              testId={`staff-presence-badge-${s.user.id}`}
                            />
                          )}
                        </div>
                        <button type="button" className="btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => void run(() => removeStaff(s.id), '移除失败')}>移除</button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
            {data.invites.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="font-semibold text-[var(--color-text)]">未使用的邀请</h3>
                <ul className="divide-y divide-[var(--color-border)]">
                  {data.invites.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                      <span>{formatTime(i.createdAt)} 生成 · {formatTime(i.expiresAt)} 失效</span>
                      <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => revokeStaffInvite(i.id), '撤销失败')}>撤销</button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </SideSheet>
  )
}
