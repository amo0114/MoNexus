import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type MutableRefObject,
} from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowUp,
  Headset,
  Inbox,
  MessageCircle,
  Plus,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { listSupportInbox } from '../../api/support'
import { getApiErrorMessage } from '../../api/error'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useCsDegradedPolling } from '../../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import {
  DEFAULT_TICKET_RETURN,
  buildDesktopRailSwitchReturnState,
  buildPassiveSupportReturnState,
  isBareSupportInboxPath,
} from '../../utils/supportReturnNavigation'
import EmptyState from '../ui/EmptyState'
import ErrorState from '../ui/ErrorState'
import { Skeleton } from '../ui/Skeleton'
import ImConversationRow from './ImConversationRow'
import InboxFilterSheet from './InboxFilterSheet'
import { matchesWorkspaceRoutePath, normalizeWorkspaceRouteKey, useSupportWorkspace } from './SupportWorkspaceContext'
import { applyThreadPreviewOverlay } from './threadPreviewOverlay'
import {
  formatUnreadBadge,
  getUnifiedInboxStatusPrefix,
  resolveUnifiedInboxPreview,
} from './imListFormatters'
import {
  appendInboxPage,
  buildInboxQueryKey,
  compareInboxItemsDesc,
  detectNewActivityAboveAnchor,
  isFreshRangeContinuousWithPrev,
  normalizeInboxSearchQuery,
  parseInboxChannelParam,
  parseInboxSearchParam,
  parseInboxStatusParam,
  parseInboxUnreadOnlyParam,
  pickSurvivingScrollAnchor,
  reconcileInboxRefresh,
  type PendingScrollAnchor,
  type ScrollAnchorCandidate,
} from './inboxReconciliation'
import type {
  InboxChannelFilter,
  InboxStatusFilter,
  SupportUnreadSummary,
  UnifiedInboxItem,
  UnifiedInboxResponse,
} from '../../types/support'

const PAGE_LIMIT = 20
const SEARCH_DEBOUNCE_MS = 250
const TOP_SCROLL_THRESHOLD_PX = 48
/**
 * Maximum extra pages beyond currently loaded pages fetched in a single background refresh
 * to bridge sudden >1-page arrival bursts (e.g. 1 loaded page -> up to 6 pages / 120 rows;
 * 7 loaded pages -> up to 12 pages so ordinary deep revalidation never truncates loaded pages, R2-04).
 */
const MAX_BURST_EXTRA_PAGES = 5
/** Maximum consecutive stale-batch background restarts before yielding to next invalidation (R3-01). */
const MAX_STALE_BG_RETRIES = 3
/** Maximum bounded foreground stale refetches when unread summary invalidates an in-flight initial load (R6-03). */
const MAX_STALE_FG_RETRIES = 2

function getStateSearchOwner(locationState: unknown): string | null {
  const fromState =
    locationState && typeof locationState === 'object'
      ? (locationState as { inboxSearchSessionKey?: unknown }).inboxSearchSessionKey
      : null
  return typeof fromState === 'string' && fromState.length > 0 ? fromState : null
}

function isForeignInboxSearchEntry(
  rawQ: string,
  locationState: unknown,
  currentSessionKey: string | null,
): boolean {
  if (!rawQ) return false
  const owner = getStateSearchOwner(locationState)
  return owner !== null && owner !== currentSessionKey
}

interface ScopedInboxState {
  sessionKey: string | null
  queryKey: string
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  loadedPages: number
  /** Authoritative unread baseline (peak), first-page unread count, request token & commit version (R8-02 / R9-01 / R17-01). */
  snapshotUnreadSummary: SupportUnreadSummary
  snapshotFirstPageUnreadSummary: SupportUnreadSummary
  snapshotUnreadToken: number
  snapshotCommitVersion: number
  snapshotRefreshEpoch: number
  /** Shared workspace sync sequence captured before fetching page 1 of this snapshot (P1-03). */
  snapshotStartSeq: number
  /** Per-row display freshness sequence captured before the specific page request that returned each row (P1-03). */
  rowSnapshotSeqByRoute: Readonly<Record<string, number>>
  /** True when a later page or external summary commit exceeded page 1's unread count (top-of-list arrival missed by page 1, R14-02 / R17-01). */
  snapshotHasUnfetchedTopArrival?: boolean
}

function stampRowSnapshotSeqs(
  base: Readonly<Record<string, number>>,
  items: readonly UnifiedInboxItem[],
  seq: number,
): Record<string, number> {
  const next: Record<string, number> = { ...base }
  for (const item of items) {
    const key = normalizeWorkspaceRouteKey(item.routePath)
    next[key] = Math.max(next[key] ?? 0, seq)
  }
  return next
}

interface ObservedSnapshotPeak {
  sessionKey: string | null
  queryKey: string
  refreshEpoch: number
  peak: SupportUnreadSummary
  peakToken: number
  peakCommitVersion: number
}

const CHANNEL_TABS: Array<{
  value: InboxChannelFilter
  label: string
  testId: string
  unreadTestId: string
  icon: typeof Inbox
}> = [
  { value: 'all', label: '全部', testId: 'support-channel-all', unreadTestId: 'support-all-unread', icon: Inbox },
  { value: 'pre_sales', label: '售前', testId: 'support-channel-presales', unreadTestId: 'support-presales-unread', icon: MessageCircle },
  { value: 'after_sales', label: '售后', testId: 'support-channel-aftersales', unreadTestId: 'support-aftersales-unread', icon: ShoppingBag },
  { value: 'platform', label: '平台', testId: 'support-channel-platform', unreadTestId: 'support-platform-unread', icon: Headset },
]

function getWindowScrollTop(): number {
  if (typeof window === 'undefined') return 0
  return Math.max(0, window.scrollY ?? window.pageYOffset ?? document.documentElement?.scrollTop ?? 0)
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function mergePeakUnreadSummary(
  prev: SupportUnreadSummary | null,
  next: SupportUnreadSummary,
): SupportUnreadSummary {
  if (!prev) return { ...next }
  return {
    preSalesUnread: Math.max(prev.preSalesUnread, next.preSalesUnread),
    afterSalesUnread: Math.max(prev.afterSalesUnread, next.afterSalesUnread),
    platformTicketUnread: Math.max(prev.platformTicketUnread, next.platformTicketUnread),
    totalUnread: Math.max(prev.totalUnread, next.totalUnread),
  }
}

function hasAnyUnreadDecrease(
  peak: SupportUnreadSummary,
  latest: SupportUnreadSummary,
): boolean {
  return (
    latest.totalUnread < peak.totalUnread
    || latest.preSalesUnread < peak.preSalesUnread
    || latest.afterSalesUnread < peak.afterSalesUnread
    || latest.platformTicketUnread < peak.platformTicketUnread
  )
}

function getChannelUnreadCount(
  channel: InboxChannelFilter,
  summary: SupportUnreadSummary,
): number {
  if (channel === 'pre_sales') return summary.preSalesUnread
  if (channel === 'after_sales') return summary.afterSalesUnread
  if (channel === 'platform') return summary.platformTicketUnread
  return summary.totalUnread
}

function hasChannelStrictUnreadIncrease(
  channel: InboxChannelFilter,
  baseline: SupportUnreadSummary,
  latest: SupportUnreadSummary,
): boolean {
  return getChannelUnreadCount(channel, latest) > getChannelUnreadCount(channel, baseline)
}

function matchesActiveRoutePath(activeRoutePath: string | null, itemRoutePath: string): boolean {
  return matchesWorkspaceRoutePath(activeRoutePath, itemRoutePath)
}

export interface SupportInboxPanelProps {
  /** 'page' for standalone <1024px single-column /support; 'rail' for >=1024px desktop left inbox column. */
  mode?: 'page' | 'rail'
  /** Normalized routePath of the currently opened conversation/ticket in desktop workspace rail mode. */
  activeRoutePath?: string | null
  /** Optional ref registered by SupportWorkspaceLayout so center-pane thread mutations refresh the rail. */
  externalRefreshRef?: MutableRefObject<(() => void) | null>
  /** Optional ref registered by SupportWorkspaceLayout to trigger foreground inbox recovery reload. */
  externalRetryRef?: MutableRefObject<(() => void) | null>
  /** Optional ref registered by SupportWorkspaceLayout to synchronously evict a revoked thread row (P1-02). */
  externalRevokeRowRef?: MutableRefObject<((routePath: string, sessionKey: string | null) => void) | null>
  /** Notifies workspace layout when `/api/support/inbox` itself returns 401/403/404 (P1-02). */
  onInboxAccessRevoked?: (opts: { sessionKey: string | null; status?: number; message: string }) => void
  /** Clears prior workspace revocation state after inbox subsequently loads cleanly. */
  onInboxRecovered?: (sessionKey: string | null) => void
}

export default function SupportInboxPanel({
  mode = 'page',
  activeRoutePath = null,
  externalRefreshRef,
  externalRetryRef,
  externalRevokeRowRef,
  onInboxAccessRevoked,
  onInboxRecovered,
}: SupportInboxPanelProps) {
  const isRail = mode === 'rail'
  const {
    isRoutePathRevoked: isWorkspaceRoutePathRevoked,
    notifyInboxAccessRevoked: workspaceNotifyInboxAccessRevoked,
    notifyInboxRecovered: workspaceNotifyInboxRecovered,
    allocateSyncSeq,
    notifyActiveRowObserved,
    previewOverlays,
  } = useSupportWorkspace()
  const reportInboxAccessRevoked = onInboxAccessRevoked ?? workspaceNotifyInboxAccessRevoked
  const reportInboxRecovered = onInboxRecovered ?? workspaceNotifyInboxRecovered
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const ownsInboxUrlParams = !isRail || isBareSupportInboxPath(location.pathname)
  const ownsInboxUrlParamsRef = useRef(ownsInboxUrlParams)
  ownsInboxUrlParamsRef.current = ownsInboxUrlParams
  const prevOwnsInboxUrlParamsRef = useRef(ownsInboxUrlParams)

  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const unreadSummary = useAppStore((s) => s.supportUnreadSummary)
  const supportUnreadRefreshSettledVersion = useAppStore((s) => s.supportUnreadRefreshSettledVersion)
  const beginSupportUnreadRequest = useAppStore((s) => s.beginSupportUnreadRequest)
  const isSupportUnreadRequestStale = useAppStore((s) => s.isSupportUnreadRequestStale)
  const hasSupportUnreadDecreasedSince = useAppStore((s) => s.hasSupportUnreadDecreasedSince)
  const hasSupportUnreadDecreasedSinceCommitVersion = useAppStore((s) => s.hasSupportUnreadDecreasedSinceCommitVersion)
  const hasSupportUnreadCommittedBelowSince = useAppStore((s) => s.hasSupportUnreadCommittedBelowSince)
  const hasSupportUnreadNonIncreasingSince = useAppStore((s) => s.hasSupportUnreadNonIncreasingSince)
  const getSupportUnreadCommitVersion = useAppStore((s) => s.getSupportUnreadCommitVersion)
  const isSupportUnreadRefreshInFlight = useAppStore((s) => s.isSupportUnreadRefreshInFlight)
  const syncSupportUnreadSummary = useAppStore((s) => s.syncSupportUnreadSummary)

  const initialRawUrlQ = ownsInboxUrlParams ? parseInboxSearchParam(searchParams) : ''
  const initialForeignUrlSearch = isForeignInboxSearchEntry(
    initialRawUrlQ,
    location.state,
    currentSessionKey,
  )
  const initialSafeUrlQ = initialForeignUrlSearch ? '' : initialRawUrlQ

  const [channel, setChannel] = useState<InboxChannelFilter>(() =>
    ownsInboxUrlParams ? parseInboxChannelParam(searchParams) : 'all',
  )
  const [status, setStatus] = useState<InboxStatusFilter>(() =>
    ownsInboxUrlParams ? parseInboxStatusParam(searchParams) : 'all',
  )
  const [unreadOnly, setUnreadOnly] = useState<boolean>(() =>
    ownsInboxUrlParams ? parseInboxUnreadOnlyParam(searchParams) : false,
  )
  const [searchInputState, setSearchInputState] = useState<{ sessionKey: string | null; value: string }>(() => ({
    sessionKey: currentSessionKey,
    value: initialSafeUrlQ,
  }))
  const [debouncedQueryState, setDebouncedQueryState] = useState<{ sessionKey: string | null; value: string }>(() => ({
    sessionKey: currentSessionKey,
    value: initialSafeUrlQ,
  }))
  const [filterSheetState, setFilterSheetState] = useState<{ sessionKey: string | null; open: boolean }>({
    sessionKey: currentSessionKey,
    open: false,
  })

  const [inboxState, setInboxState] = useState<ScopedInboxState | null>(null)
  const [errorState, setErrorState] = useState<{ sessionKey: string | null; message: string } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreErrorState, setLoadMoreErrorState] = useState<{
    sessionKey: string | null
    queryKey: string
    message: string
  } | null>(null)
  const [reconcileRetryState, setReconcileRetryState] = useState<{
    sessionKey: string | null
    queryKey: string
    minPages: number
  } | null>(null)
  const [newActivityState, setNewActivityState] = useState<{ sessionKey: string | null; visible: boolean }>({
    sessionKey: currentSessionKey,
    visible: false,
  })

  // Monotonic sequencing & ownership guards:
  // - `queryGenRef`: bumped on every foreground query change, account switch, or access eviction.
  // - `backgroundSeqRef` + `backgroundInFlightRef` / `trailingBackgroundRefreshRef`: single-flight
  //   background reconciliation per query/session with coalesced trailing refresh so periodic polling
  //   never starves multi-page refreshes (R3-03), while query/account/eviction changes abort immediately.
  // - `staleBackgroundRetriesRef`: bounds automatic fresh restarts when a newer unread snapshot commits
  //   mid-refresh (R3-01).
  // - `refreshEpochRef`: bumped whenever a refresh applies new state, so stale in-flight `loadMore` responses refetch instead of resurrecting filtered rows (P1-03).
  // - `loadMoreTokenRef` / `activeLoadMoreTokenRef`: ownership token preventing stale `finally` from unlocking a newer `loadMore` (P2-06).
  // - `foregroundLoadingRef` / `deferredBackgroundRefreshRef`: prevents background sync from colliding with an in-flight foreground query (P1-02).
  const queryGenRef = useRef(0)
  const backgroundSeqRef = useRef(0)
  const backgroundInFlightRef = useRef(false)
  const trailingBackgroundRefreshRef = useRef(false)
  const pendingBackgroundMinPagesRef = useRef(0)
  const pendingBackgroundReportLoadMoreErrorRef = useRef(false)
  const staleBackgroundRetriesRef = useRef(0)
  const refreshEpochRef = useRef(0)
  const observedSnapshotPeakRef = useRef<ObservedSnapshotPeak | null>(null)
  const snapshotInvalidationSeqRef = useRef(0)
  const reconciledInvalidationSeqRef = useRef(0)
  const loadMoreCommitSeqRef = useRef(0)
  const loadMoreTokenRef = useRef(0)
  const activeLoadMoreTokenRef = useRef<number | null>(null)
  const foregroundLoadingRef = useRef(false)
  const deferredBackgroundRefreshRef = useRef(false)

  const inboxStateRef = useRef<ScopedInboxState | null>(null)
  const reconcileRetryStateRef = useRef<{
    sessionKey: string | null
    queryKey: string
    minPages: number
  } | null>(null)
  const unresolvedManualReconcileRef = useRef<{
    sessionKey: string | null
    queryKey: string
    refreshEpoch: number
    minPages: number
    overlappingOnly: boolean
  } | null>(null)
  const lastExhaustedSummaryReconcileKeyRef = useRef<string | null>(null)
  const railScrollRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null)
  const bottomSpacerPxRef = useRef(0)
  const pendingAnchorRef = useRef<PendingScrollAnchor | null>(null)
  const prevSessionKeyRef = useRef<string | null>(currentSessionKey)
  const lastSyncedUrlQRef = useRef<string>(initialSafeUrlQ)

  // P0-15 / P1-01 / P2-08: render-time session gates guarantee even Commit #1 after an account
  // switch renders zero prior-account rows, previews, search text, filter drawer, or banners.
  const searchInput = searchInputState.sessionKey === currentSessionKey ? searchInputState.value : ''
  const debouncedQuery = debouncedQueryState.sessionKey === currentSessionKey ? debouncedQueryState.value : ''
  const currentQueryKey = buildInboxQueryKey({ channel, status, unreadOnly, q: debouncedQuery })
  const activeInbox =
    inboxState
    && inboxState.sessionKey === currentSessionKey
    && inboxState.queryKey === currentQueryKey
      ? inboxState
      : null
  const error = errorState && errorState.sessionKey === currentSessionKey ? errorState.message : null
  const loadMoreError =
    loadMoreErrorState
    && loadMoreErrorState.sessionKey === currentSessionKey
    && loadMoreErrorState.queryKey === currentQueryKey
      ? loadMoreErrorState.message
      : null
  const pendingReconcileRetryMinPages =
    reconcileRetryState
    && reconcileRetryState.sessionKey === currentSessionKey
    && reconcileRetryState.queryKey === currentQueryKey
      ? reconcileRetryState.minPages
      : null
  const filterSheetOpen = filterSheetState.sessionKey === currentSessionKey ? filterSheetState.open : false
  const hasNewActivity = newActivityState.sessionKey === currentSessionKey ? newActivityState.visible : false
  if (
    !activeInbox
    || !inboxStateRef.current
    || inboxStateRef.current.sessionKey !== currentSessionKey
    || inboxStateRef.current.queryKey !== currentQueryKey
    || activeInbox.snapshotRefreshEpoch > inboxStateRef.current.snapshotRefreshEpoch
    || (
      activeInbox.snapshotRefreshEpoch === inboxStateRef.current.snapshotRefreshEpoch
      && activeInbox.loadedPages >= inboxStateRef.current.loadedPages
    )
  ) {
    inboxStateRef.current = activeInbox
  }

  const getActiveScrollTop = useCallback((): number => {
    if (isRail) {
      return Math.max(0, railScrollRef.current?.scrollTop ?? 0)
    }
    return getWindowScrollTop()
  }, [isRail])

  const getScrollContainerMetrics = useCallback((): { viewportH: number; scrollHeight: number } => {
    if (isRail) {
      const container = railScrollRef.current
      if (!container) return { viewportH: 0, scrollHeight: 0 }
      return { viewportH: container.clientHeight, scrollHeight: container.scrollHeight }
    }
    if (typeof window === 'undefined') return { viewportH: 0, scrollHeight: 0 }
    return {
      viewportH: window.innerHeight || document.documentElement?.clientHeight || 0,
      scrollHeight: document.documentElement?.scrollHeight ?? 0,
    }
  }, [isRail])

  const scrollContainerTo = useCallback((top: number, behavior: ScrollBehavior) => {
    if (isRail) {
      const container = railScrollRef.current
      if (!container) return
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({ top, behavior })
      } else {
        container.scrollTop = top
      }
      return
    }
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top, behavior })
    }
  }, [isRail])

  const setBottomSpacerPx = useCallback((px: number) => {
    const clamped = Math.max(0, Math.ceil(px))
    bottomSpacerPxRef.current = clamped
    if (bottomSpacerRef.current) {
      bottomSpacerRef.current.style.height = clamped > 0 ? `${clamped}px` : '0px'
    }
  }, [])

  // P1-R2-02 / R3-02: Single source of truth for revoked thread paths lives on SupportWorkspaceLayout
  // so re-authorization (`notifyThreadAuthorized`) unfilters rows immediately on a mounted rail too.
  const filterOutRevokedItems = useCallback((
    items: readonly UnifiedInboxItem[],
    reqSessionKey: string | null,
  ): UnifiedInboxItem[] => {
    return items.filter((item) => !isWorkspaceRoutePathRevoked(item.routePath, reqSessionKey))
  }, [isWorkspaceRoutePathRevoked])

  const setSearchInput = useCallback((value: string) => {
    setSearchInputState({ sessionKey: getAuthSessionScopeKey(useAuthStore.getState()), value })
  }, [])
  const setDebouncedQuery = useCallback((value: string) => {
    setDebouncedQueryState({ sessionKey: getAuthSessionScopeKey(useAuthStore.getState()), value })
  }, [])
  const setFilterSheetOpen = useCallback((open: boolean) => {
    setFilterSheetState({ sessionKey: getAuthSessionScopeKey(useAuthStore.getState()), open })
  }, [])
  const setHasNewActivity = useCallback((visible: boolean) => {
    setNewActivityState({ sessionKey: getAuthSessionScopeKey(useAuthStore.getState()), visible })
  }, [])

  const updateUrlParams = useCallback((next: {
    channel?: InboxChannelFilter
    status?: InboxStatusFilter
    unreadOnly?: boolean
    q?: string
  }) => {
    // In desktop workspace rail mode on `/support/:ticketNo` or `/pre-sales/:conversationNo`,
    // never overwrite the active thread's query string (e.g. `?productId=...`).
    if (!ownsInboxUrlParamsRef.current) return
    const liveSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const resolvedQForState = normalizeInboxSearchQuery(next.q !== undefined ? next.q : debouncedQuery)
    const existingStateObj =
      location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : {}
    const nextState: Record<string, unknown> = { ...existingStateObj }
    if (resolvedQForState && liveSessionKey) {
      nextState.inboxSearchSessionKey = liveSessionKey
    } else {
      delete nextState.inboxSearchSessionKey
    }
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev)
      sp.delete('tab')
      const resolvedChannel = next.channel ?? channel
      const resolvedStatus = next.status ?? status
      const resolvedUnread = next.unreadOnly ?? unreadOnly
      const resolvedQ = resolvedQForState
      if (resolvedChannel === 'all') sp.delete('channel')
      else sp.set('channel', resolvedChannel)
      if (resolvedStatus === 'all') sp.delete('status')
      else sp.set('status', resolvedStatus)
      if (resolvedUnread) sp.set('unreadOnly', 'true')
      else sp.delete('unreadOnly')
      if (resolvedQ) sp.set('q', resolvedQ)
      else sp.delete('q')
      lastSyncedUrlQRef.current = resolvedQ
      return sp.toString() === prev.toString() ? prev : sp
    }, { replace: true, state: Object.keys(nextState).length > 0 ? nextState : undefined })
  }, [channel, status, unreadOnly, debouncedQuery, location.state, setSearchParams])

  // P0-01: Persist session ownership onto the active `/support?q=...` history entry (including the
  // initial `location.key === 'default'` direct-entry slot) before the user can leave the page,
  // so browser Back after an account switch or refresh always detects foreign-session `q`.
  const searchParamsString = searchParams.toString()
  useLayoutEffect(() => {
    if (!ownsInboxUrlParams) return
    const sp = new URLSearchParams(searchParamsString)
    const rawQ = parseInboxSearchParam(sp)
    if (!rawQ || !currentSessionKey) return
    const stateOwner = getStateSearchOwner(location.state)
    if (stateOwner !== null) return
    const existingStateObj =
      location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : {}
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: { ...existingStateObj, inboxSearchSessionKey: currentSessionKey },
    })
  }, [
    ownsInboxUrlParams,
    searchParamsString,
    currentSessionKey,
    location.pathname,
    location.search,
    location.hash,
    location.state,
    navigate,
  ])

  // P2-07 / P0-15: Synchronize channel, status, unreadOnly, AND `q` whenever the `/support` URL changes
  // via external links or browser Back/Forward history navigation. Rejects and strips prior-session `q`
  // when browser Back lands on a different account's `/support?q=...` entry.
  useEffect(() => {
    const wasOwning = prevOwnsInboxUrlParamsRef.current
    prevOwnsInboxUrlParamsRef.current = ownsInboxUrlParams
    if (!ownsInboxUrlParams) return
    const sp = new URLSearchParams(searchParamsString)
    const nextChannel = parseInboxChannelParam(sp)
    const nextStatus = parseInboxStatusParam(sp)
    const nextUnread = parseInboxUnreadOnlyParam(sp)
    const rawNextQ = parseInboxSearchParam(sp)
    const scope = getAuthSessionScopeKey(useAuthStore.getState())
    const foreignSearch = isForeignInboxSearchEntry(rawNextQ, location.state, scope)
    const nextQ = foreignSearch ? '' : rawNextQ
    setChannel((prev) => (prev === nextChannel ? prev : nextChannel))
    setStatus((prev) => (prev === nextStatus ? prev : nextStatus))
    setUnreadOnly((prev) => (prev === nextUnread ? prev : nextUnread))
    if (foreignSearch) {
      lastSyncedUrlQRef.current = ''
      setSearchInputState((prev) => (prev.sessionKey === scope && prev.value === '' ? prev : { sessionKey: scope, value: '' }))
      setDebouncedQueryState((prev) => (prev.sessionKey === scope && prev.value === '' ? prev : { sessionKey: scope, value: '' }))
      const existingStateObj =
        location.state && typeof location.state === 'object'
          ? (location.state as Record<string, unknown>)
          : {}
      const { inboxSearchSessionKey: _discardOwner, ...restState } = existingStateObj
      setSearchParams((prev) => {
        if (!prev.has('q')) return prev
        const cleaned = new URLSearchParams(prev)
        cleaned.delete('q')
        return cleaned
      }, { replace: true, state: Object.keys(restState).length > 0 ? restState : undefined })
      return
    }
    if (!wasOwning || nextQ !== lastSyncedUrlQRef.current) {
      lastSyncedUrlQRef.current = nextQ
      setSearchInputState((prev) => (prev.sessionKey === scope && prev.value === nextQ ? prev : { sessionKey: scope, value: nextQ }))
      setDebouncedQueryState((prev) => (prev.sessionKey === scope && prev.value === nextQ ? prev : { sessionKey: scope, value: nextQ }))
    }
  }, [searchParamsString, ownsInboxUrlParams, location.state, currentSessionKey, setSearchParams])

  // Debounce search input cleanly and keep URL `q` synchronized when committed.
  useEffect(() => {
    const normalized = normalizeInboxSearchQuery(searchInput)
    if (normalized === debouncedQuery) return
    const timer = window.setTimeout(() => {
      setDebouncedQuery(normalized)
      updateUrlParams({ q: normalized })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput, debouncedQuery, setDebouncedQuery, updateUrlParams])

  // P0-15 / P2-07 / P2-08: synchronous wipe on account switch (also strips prior user's `q` from `/support` URL).
  useEffect(() => {
    if (prevSessionKeyRef.current === currentSessionKey) return
    prevSessionKeyRef.current = currentSessionKey
    queryGenRef.current += 1
    backgroundSeqRef.current += 1
    backgroundInFlightRef.current = false
    trailingBackgroundRefreshRef.current = false
    pendingBackgroundMinPagesRef.current = 0
    pendingBackgroundReportLoadMoreErrorRef.current = false
    staleBackgroundRetriesRef.current = 0
    refreshEpochRef.current += 1
    observedSnapshotPeakRef.current = null
    reconciledInvalidationSeqRef.current = snapshotInvalidationSeqRef.current
    loadMoreTokenRef.current += 1
    activeLoadMoreTokenRef.current = null
    foregroundLoadingRef.current = false
    deferredBackgroundRefreshRef.current = false
    pendingAnchorRef.current = null
    setBottomSpacerPx(0)
    lastSyncedUrlQRef.current = ''
    inboxStateRef.current = null
    setInboxState(null)
    setErrorState(null)
    setLoadingMore(false)
    setLoadMoreErrorState(null)
    reconcileRetryStateRef.current = null
    setReconcileRetryState(null)
    unresolvedManualReconcileRef.current = null
    lastExhaustedSummaryReconcileKeyRef.current = null
    setNewActivityState({ sessionKey: currentSessionKey, visible: false })
    setFilterSheetState({ sessionKey: currentSessionKey, open: false })
    setSearchInputState({ sessionKey: currentSessionKey, value: '' })
    setDebouncedQueryState({ sessionKey: currentSessionKey, value: '' })
    if (ownsInboxUrlParamsRef.current) {
      setSearchParams((prev) => {
        if (!prev.has('q')) return prev
        const sp = new URLSearchParams(prev)
        sp.delete('q')
        return sp
      }, { replace: true })
    }
  }, [currentSessionKey, setBottomSpacerPx, setSearchParams])

  // P1-01 / P1-02: Unified access-eviction handler invalidates ALL outstanding foreground, background,
  // and pagination generations so no delayed response can ever restore evicted rows, and notifies
  // the desktop workspace layout so the active center pane + context drawer also evict synchronously.
  const evictOnAccessError = useCallback((reqSessionKey: string | null, message: string, status?: number) => {
    queryGenRef.current += 1
    backgroundSeqRef.current += 1
    backgroundInFlightRef.current = false
    trailingBackgroundRefreshRef.current = false
    pendingBackgroundMinPagesRef.current = 0
    pendingBackgroundReportLoadMoreErrorRef.current = false
    staleBackgroundRetriesRef.current = 0
    refreshEpochRef.current += 1
    observedSnapshotPeakRef.current = null
    reconciledInvalidationSeqRef.current = snapshotInvalidationSeqRef.current
    loadMoreTokenRef.current += 1
    activeLoadMoreTokenRef.current = null
    foregroundLoadingRef.current = false
    deferredBackgroundRefreshRef.current = false
    pendingAnchorRef.current = null
    setBottomSpacerPx(0)
    inboxStateRef.current = null
    setInboxState(null)
    setLoadingMore(false)
    setLoadMoreErrorState(null)
    reconcileRetryStateRef.current = null
    setReconcileRetryState(null)
    unresolvedManualReconcileRef.current = null
    lastExhaustedSummaryReconcileKeyRef.current = null
    setNewActivityState({ sessionKey: reqSessionKey, visible: false })
    setErrorState({ sessionKey: reqSessionKey, message })
    reportInboxAccessRevoked({ sessionKey: reqSessionKey, status, message })
  }, [reportInboxAccessRevoked, setBottomSpacerPx])

  // Capture ALL viewport-intersecting rows right before committing a background refresh while scrolled
  // down so displacing even 4+ top visible rows still anchors cleanly to a surviving visible row (R3-02).
  const captureVisibleAnchors = useCallback((currentItems: readonly UnifiedInboxItem[]): PendingScrollAnchor | null => {
    const scrollTop = getActiveScrollTop()
    if (scrollTop <= TOP_SCROLL_THRESHOLD_PX) return null
    const listEl = listRef.current
    if (!listEl || currentItems.length === 0) return null

    let visibleTop = 0
    let visibleBottom = Number.POSITIVE_INFINITY
    if (isRail) {
      const container = railScrollRef.current
      if (!container) return null
      const containerRect = container.getBoundingClientRect()
      visibleTop = containerRect.top
      visibleBottom = containerRect.bottom > containerRect.top ? containerRect.bottom : Number.POSITIVE_INFINITY
    } else {
      visibleBottom =
        typeof window !== 'undefined' && window.innerHeight > 0
          ? window.innerHeight
          : (document.documentElement?.clientHeight || Number.POSITIVE_INFINITY)
      // Exclude rows completely occluded behind the sticky top navigation bar so we always anchor
      // to a row the user can genuinely see (R3-02).
      const stickyNav = typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('nav.sticky')
        : null
      const navRect = stickyNav?.getBoundingClientRect()
      visibleTop =
        navRect && navRect.height > 0 && navRect.top <= 1 && navRect.bottom < visibleBottom / 2
          ? Math.max(0, navRect.bottom)
          : 0
    }

    const indexByKey = new Map<string, number>()
    currentItems.forEach((item, idx) => indexByKey.set(item.key, idx))

    const rowEls = listEl.querySelectorAll<HTMLElement>('[data-inbox-key]')
    const candidates: ScrollAnchorCandidate[] = []
    for (const el of rowEls) {
      const rect = el.getBoundingClientRect()
      if (rect.height <= 0) continue
      if (rect.top >= visibleBottom) {
        if (candidates.length > 0) break
        continue
      }
      if (rect.bottom > visibleTop) {
        const key = el.dataset.inboxKey
        if (!key) continue
        const oldIndex = indexByKey.get(key)
        if (oldIndex === undefined) continue
        // P1-04: Capture viewport Y coordinates in both modes so any header shift above the
        // scroll container is also compensated alongside row insertions/removals.
        candidates.push({ key, oldIndex, topOffset: rect.top })
      }
    }
    if (candidates.length === 0) return null
    return { candidates, prevItems: currentItems.slice(), prevScrollTop: scrollTop }
  }, [getActiveScrollTop, isRail])

  // R5-03: Disable native CSS Scroll Anchoring on the document scrollport in page mode while
  // SupportInboxPanel manages its own synchronous pixel-exact scroll anchoring & temporary bottom spacer.
  // In rail mode, `railScrollRef` applies `overflowAnchor: 'none'` directly without touching documentElement.
  useLayoutEffect(() => {
    if (isRail || typeof document === 'undefined') return
    const root = document.documentElement
    const prevOverflowAnchor = root.style.overflowAnchor
    root.style.overflowAnchor = 'none'
    return () => {
      root.style.overflowAnchor = prevOverflowAnchor
    }
  }, [isRail])

  // Restore exact pixel scroll position synchronously BEFORE browser paint whenever a background
  // refresh shifts rows above the user's reading viewport (handles BOTH insertions AND removals, P1-05).
  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current
    if (!pending) {
      // After loadMore appends fresh rows (or list grows), trim any temporary bottom spacer cleanly.
      if (bottomSpacerPxRef.current > 0) {
        const { viewportH, scrollHeight } = getScrollContainerMetrics()
        const baseScrollHeight = Math.max(0, scrollHeight - bottomSpacerPxRef.current)
        if (baseScrollHeight > 0 && viewportH > 0) {
          const baseMaxScroll = Math.max(0, baseScrollHeight - viewportH)
          const needed = Math.max(0, Math.ceil(getActiveScrollTop() - baseMaxScroll))
          if (needed < bottomSpacerPxRef.current) {
            setBottomSpacerPx(needed)
          }
        }
      }
      return
    }
    pendingAnchorRef.current = null

    const listEl = listRef.current
    const currentItems = activeInbox?.items
    if (!listEl || !currentItems || currentItems.length === 0) return

    const picked = pickSurvivingScrollAnchor(pending.candidates, pending.prevItems, currentItems)
    if (!picked) return

    const rowEls = listEl.querySelectorAll<HTMLElement>('[data-inbox-key]')
    let targetEl: HTMLElement | null = null
    for (const el of rowEls) {
      if (el.dataset.inboxKey === picked.candidate.key) {
        targetEl = el
        break
      }
    }
    if (!targetEl) return

    const newTopOffset = targetEl.getBoundingClientRect().top
    const delta = newTopOffset - picked.candidate.topOffset
    if (Math.abs(delta) >= 0.5) {
      const currentScroll = getActiveScrollTop()
      const desiredTop = Math.max(0, currentScroll + delta)
      // R4-01: When already near the bottom (including hasMore=false where no further pages exist),
      // synchronously allocate just enough temporary bottom spacer before paint so the browser can
      // scroll to `desiredTop` without clamping and shifting the reading anchor.
      const { viewportH, scrollHeight } = getScrollContainerMetrics()
      const baseScrollHeight = Math.max(0, scrollHeight - bottomSpacerPxRef.current)
      if (baseScrollHeight > 0 && viewportH > 0) {
        const baseMaxScroll = Math.max(0, baseScrollHeight - viewportH)
        setBottomSpacerPx(desiredTop > baseMaxScroll ? desiredTop - baseMaxScroll : 0)
      }
      scrollContainerTo(desiredTop, 'auto')
    }
  }, [activeInbox, getActiveScrollTop, getScrollContainerMetrics, isRail, scrollContainerTo, setBottomSpacerPx])

  // Auto-dismiss "有新消息" pill once the buyer scrolls back to the top, and collapse any
  // temporary bottom scroll-compensation spacer smoothly as the user scrolls upward (R4-01).
  useEffect(() => {
    const target: EventTarget | null = isRail
      ? railScrollRef.current
      : (typeof window !== 'undefined' ? window : null)
    if (!target) return
    const handleScroll = () => {
      const scrollTop = getActiveScrollTop()
      if (hasNewActivity && scrollTop <= TOP_SCROLL_THRESHOLD_PX) {
        setHasNewActivity(false)
      }
      if (bottomSpacerPxRef.current > 0) {
        const { viewportH, scrollHeight } = getScrollContainerMetrics()
        const baseScrollHeight = Math.max(0, scrollHeight - bottomSpacerPxRef.current)
        if (baseScrollHeight > 0 && viewportH > 0) {
          const baseMaxScroll = Math.max(0, baseScrollHeight - viewportH)
          const needed = Math.max(0, Math.ceil(scrollTop - baseMaxScroll))
          if (needed < bottomSpacerPxRef.current) {
            setBottomSpacerPx(needed)
          }
        }
      }
    }
    target.addEventListener('scroll', handleScroll, { passive: true })
    return () => target.removeEventListener('scroll', handleScroll)
  }, [getActiveScrollTop, getScrollContainerMetrics, hasNewActivity, isRail, setBottomSpacerPx, setHasNewActivity])

  const recordObservedPeakForSnapshot = useCallback((
    reqSessionKey: string | null,
    reqQueryKey: string,
    obs: SupportUnreadSummary,
    obsToken: number,
  ): boolean => {
    const rendered = inboxStateRef.current
    if (!rendered || rendered.sessionKey !== reqSessionKey || rendered.queryKey !== reqQueryKey) return false
    const epoch = refreshEpochRef.current
    const prev = observedSnapshotPeakRef.current
    const sameEpoch =
      prev !== null
      && prev.sessionKey === reqSessionKey
      && prev.queryKey === reqQueryKey
      && prev.refreshEpoch === epoch
    const basePeak = sameEpoch ? prev.peak : rendered.snapshotUnreadSummary
    const decreasedBelowPriorPeak = sameEpoch && hasAnyUnreadDecrease(prev.peak, obs)
    const merged = mergePeakUnreadSummary(basePeak, obs)
    const peakAdvanced = hasAnyUnreadDecrease(merged, basePeak)
    if (sameEpoch || peakAdvanced) {
      observedSnapshotPeakRef.current = {
        sessionKey: reqSessionKey,
        queryKey: reqQueryKey,
        refreshEpoch: epoch,
        peak: merged,
        peakToken: peakAdvanced || !sameEpoch ? obsToken : prev.peakToken,
        peakCommitVersion: peakAdvanced || !sameEpoch ? getSupportUnreadCommitVersion() : prev.peakCommitVersion,
      }
    }
    return decreasedBelowPriorPeak
  }, [getSupportUnreadCommitVersion])

  const getActiveObservedPeak = useCallback((snap: ScopedInboxState): ObservedSnapshotPeak | null => {
    const obs = observedSnapshotPeakRef.current
    if (
      !obs
      || obs.sessionKey !== snap.sessionKey
      || obs.queryKey !== snap.queryKey
      || obs.refreshEpoch !== refreshEpochRef.current
    ) {
      return null
    }
    return obs
  }, [])

  const getEffectivePeakForSnapshot = useCallback((snap: ScopedInboxState): SupportUnreadSummary => {
    const storePeak =
      isSupportUnreadRequestStale(snap.snapshotUnreadToken)
      || getSupportUnreadCommitVersion() !== snap.snapshotCommitVersion
        ? mergePeakUnreadSummary(snap.snapshotUnreadSummary, useAppStore.getState().supportUnreadSummary)
        : snap.snapshotUnreadSummary
    const activeObserved = getActiveObservedPeak(snap)?.peak ?? null
    return activeObserved ? mergePeakUnreadSummary(storePeak, activeObserved) : storePeak
  }, [getActiveObservedPeak, getSupportUnreadCommitVersion, isSupportUnreadRequestStale])

  // R8-02 / R9-02 / R10-02 / R14-01: True whenever a demonstrated unread decrease invalidated the
  // currently rendered snapshot — tracked via monotonic `snapshotInvalidationSeqRef > reconciledInvalidationSeqRef`,
  // store decrease commits after `snap.snapshotUnreadToken` / `snap.snapshotCommitVersion`, OR any higher
  // authoritative unread peak observed by an in-flight/failed background page (`observedSnapshotPeakRef`)
  // followed by a lower store commit. Intentionally does NOT treat unchanged tab-focus commits (e.g. 46 -> 46)
  // as invalidating manual pagination while a background refresh is in flight.
  const isSnapshotInvalidatedByUnread = useCallback((snap: ScopedInboxState): boolean => {
    if (snapshotInvalidationSeqRef.current > reconciledInvalidationSeqRef.current) return true
    if (hasSupportUnreadDecreasedSince(snap.snapshotUnreadToken)) return true
    if (hasSupportUnreadDecreasedSinceCommitVersion(snap.snapshotCommitVersion)) return true
    const latestStore = useAppStore.getState().supportUnreadSummary
    if (
      isSupportUnreadRequestStale(snap.snapshotUnreadToken)
      && hasAnyUnreadDecrease(snap.snapshotUnreadSummary, latestStore)
    ) {
      return true
    }
    const obs = getActiveObservedPeak(snap)
    if (
      obs
      && (
        isSupportUnreadRequestStale(obs.peakToken)
        || getSupportUnreadCommitVersion() !== obs.peakCommitVersion
      )
      && (
        hasAnyUnreadDecrease(obs.peak, latestStore)
        || hasSupportUnreadCommittedBelowSince(obs.peakToken, obs.peak)
      )
    ) {
      return true
    }
    return false
  }, [
    getActiveObservedPeak,
    getSupportUnreadCommitVersion,
    hasSupportUnreadCommittedBelowSince,
    hasSupportUnreadDecreasedSince,
    hasSupportUnreadDecreasedSinceCommitVersion,
    isSupportUnreadRequestStale,
  ])

  // R20-02 / R21-01: Single authoritative predicate for whether `snap` still requires top reconciliation
  // — unifies unread invalidation, recorded unfetched top arrivals, store summary peaks, AND higher peaks
  // observed on earlier pages of an in-flight/failed background batch (`observedSnapshotPeakRef`).
  const doesSnapshotNeedTopReconcile = useCallback((snap: ScopedInboxState): boolean => (
    isSnapshotInvalidatedByUnread(snap)
    || Boolean(snap.snapshotHasUnfetchedTopArrival)
    || hasAnyUnreadDecrease(getEffectivePeakForSnapshot(snap), snap.snapshotFirstPageUnreadSummary)
  ), [getEffectivePeakForSnapshot, isSnapshotInvalidatedByUnread])

  const recordUnresolvedManualIntent = useCallback((
    reqSessionKey: string | null,
    reqQueryKey: string,
    minPages: number,
    overlappingOnly = false,
  ) => {
    const epoch = refreshEpochRef.current
    const prev = unresolvedManualReconcileRef.current
    const sameEpoch =
      prev !== null
      && prev.sessionKey === reqSessionKey
      && prev.queryKey === reqQueryKey
      && prev.refreshEpoch === epoch
    const prevMinPages = sameEpoch ? prev.minPages : 0
    unresolvedManualReconcileRef.current = {
      sessionKey: reqSessionKey,
      queryKey: reqQueryKey,
      refreshEpoch: epoch,
      minPages: Math.max(prevMinPages, minPages),
      overlappingOnly: sameEpoch ? (prev.overlappingOnly && overlappingOnly) : overlappingOnly,
    }
  }, [])

  const loadInboxRef = useRef<
    (opts?: { background?: boolean; minPages?: number; reportLoadMoreError?: boolean }) => Promise<void>
  >(async () => {})

  const loadInbox = useCallback(async (opts?: {
    background?: boolean
    minPages?: number
    reportLoadMoreError?: boolean
  }) => {
    const background = opts?.background === true
    const requestedMinPages = opts?.minPages ?? 0
    const requestedReportLoadMoreError = opts?.reportLoadMoreError === true
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const reqQueryKey = buildInboxQueryKey({ channel, status, unreadOnly, q: debouncedQuery })

    if (background) {
      // P1-02: Never allow a background refresh to race or invalidate an in-flight foreground query.
      if (foregroundLoadingRef.current) {
        deferredBackgroundRefreshRef.current = true
        pendingBackgroundMinPagesRef.current = Math.max(pendingBackgroundMinPagesRef.current, requestedMinPages)
        if (requestedReportLoadMoreError) pendingBackgroundReportLoadMoreErrorRef.current = true
        return
      }
      // Never reconcile a background refresh against a missing or mismatched query snapshot.
      const snap = inboxStateRef.current
      if (!snap || snap.sessionKey !== reqSessionKey || snap.queryKey !== reqQueryKey) {
        return
      }
      // R3-03 / R4-02: Single-flight background reconciliation per query/session — coalesce
      // overlapping polling or SSE invalidations into one trailing refresh without resetting
      // stale-retry bounds so continuous event streams never starve multi-page refreshes.
      if (backgroundInFlightRef.current) {
        trailingBackgroundRefreshRef.current = true
        pendingBackgroundMinPagesRef.current = Math.max(pendingBackgroundMinPagesRef.current, requestedMinPages)
        if (requestedReportLoadMoreError) pendingBackgroundReportLoadMoreErrorRef.current = true
        return
      }
    }

    let reqGen: number
    let bgSeq: number
    let effectiveMinPages = 0
    let effectiveReportLoadMoreError = false
    if (background) {
      reqGen = queryGenRef.current
      bgSeq = ++backgroundSeqRef.current
      backgroundInFlightRef.current = true
      trailingBackgroundRefreshRef.current = false
      const startUnresolved = unresolvedManualReconcileRef.current
      const matchingStartUnresolvedMinPages =
        startUnresolved
        && startUnresolved.sessionKey === reqSessionKey
        && startUnresolved.queryKey === reqQueryKey
        && startUnresolved.refreshEpoch === refreshEpochRef.current
          ? startUnresolved.minPages
          : 0
      const startRetry = reconcileRetryStateRef.current
      const matchingStartRetryMinPages =
        startRetry
        && startRetry.sessionKey === reqSessionKey
        && startRetry.queryKey === reqQueryKey
          ? startRetry.minPages
          : 0
      effectiveMinPages = Math.max(
        requestedMinPages,
        pendingBackgroundMinPagesRef.current,
        matchingStartUnresolvedMinPages,
        matchingStartRetryMinPages,
      )
      pendingBackgroundMinPagesRef.current = 0
      effectiveReportLoadMoreError = requestedReportLoadMoreError || pendingBackgroundReportLoadMoreErrorRef.current
      pendingBackgroundReportLoadMoreErrorRef.current = false
    } else {
      reqGen = ++queryGenRef.current
      bgSeq = ++backgroundSeqRef.current
      backgroundInFlightRef.current = false
      trailingBackgroundRefreshRef.current = false
      pendingBackgroundMinPagesRef.current = 0
      pendingBackgroundReportLoadMoreErrorRef.current = false
      staleBackgroundRetriesRef.current = 0
      observedSnapshotPeakRef.current = null
      reconciledInvalidationSeqRef.current = snapshotInvalidationSeqRef.current
      foregroundLoadingRef.current = true
      deferredBackgroundRefreshRef.current = false
      loadMoreTokenRef.current += 1
      activeLoadMoreTokenRef.current = null
      pendingAnchorRef.current = null
      setBottomSpacerPx(0)
      setLoadingMore(false)
      setLoadMoreErrorState(null)
      reconcileRetryStateRef.current = null
      setReconcileRetryState(null)
      unresolvedManualReconcileRef.current = null
      lastExhaustedSummaryReconcileKeyRef.current = null
      setHasNewActivity(false)
      setErrorState((prev) => (prev?.sessionKey === reqSessionKey ? null : prev))
    }

    let startCommitVersion = getSupportUnreadCommitVersion()
    if (background) {
      const snap = inboxStateRef.current
      if (snap && !snap.hasMore && snap.sessionKey === reqSessionKey && snap.queryKey === reqQueryKey) {
        lastExhaustedSummaryReconcileKeyRef.current =
          `${snap.sessionKey ?? ''}|${snap.queryKey}|${snap.snapshotCommitVersion}|${startCommitVersion}`
      }
    }
    let startStoreSummary = useAppStore.getState().supportUnreadSummary
    let startInvalidationSeq = snapshotInvalidationSeqRef.current
    let selfLatchedInvalidation = false
    let batchStartUnreadToken = 0
    let pageStartUnreadToken = 0
    let unreadToken = 0
    let batchStartSummary: SupportUnreadSummary | null = null
    let batchPeakUnread: SupportUnreadSummary | null = null
    let pagePeakBeforeRequest: SupportUnreadSummary | null = null
    let intraBatchUnreadDecreased = false
    let crossBatchPeakDecreased = false
    const startLoadMoreCommitSeq = loadMoreCommitSeqRef.current
    const isStillValid = () => {
      if (reqGen !== queryGenRef.current) return false
      if (getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return false
      if (background && bgSeq !== backgroundSeqRef.current) return false
      return true
    }
    const isUnreadSnapshotStale = (): boolean => {
      // R7-02 / R8-01 / R9-01: Direct intra-batch evidence that a later page observed fewer unread
      // conversations than an earlier page or committed peak in the same batch.
      if (intraBatchUnreadDecreased) return true
      const latest = useAppStore.getState().supportUnreadSummary
      const commitAdvanced = getSupportUnreadCommitVersion() !== startCommitVersion
      const tokenStale = isSupportUnreadRequestStale(batchStartUnreadToken)

      // R11-01: Any authoritative decrease committed during this batch (even from an earlier-requested
      // summary with `seq < batchStartUnreadToken`, or a `21 -> 20 -> 21` drop-then-rebound) invalidates
      // a batch whose first page did NOT itself reflect that decrease.
      if (
        hasSupportUnreadDecreasedSinceCommitVersion(startCommitVersion)
        && (
          tokenStale
          || (batchStartSummary !== null && hasAnyUnreadDecrease(batchStartSummary, latest))
          || (batchStartSummary !== null && !hasAnyUnreadDecrease(startStoreSummary, batchStartSummary))
        )
      ) {
        return true
      }

      // R11-01 (same-dispatch peak): If an earlier-requested summary (`seq < batchStartUnreadToken`)
      // committed a strictly higher count (`latest = 22`) during this batch while `firstPage` returned
      // an older lower count (`21`), reject this stale batch so a single-page refresh never overwrites
      // `22 -> 21` or loses the peak needed by subsequent manual pagination.
      if (
        commitAdvanced
        && !tokenStale
        && batchStartSummary !== null
        && hasAnyUnreadDecrease(latest, batchStartSummary)
      ) {
        return true
      }

      if (!tokenStale) return false
      // R6-02 / R6-03: Any summary commit strictly after this batch started that decreased ANY
      // channel's unread count (seq > batchStartUnreadToken, so same-tick concurrent triggers
      // with seq < batchStartUnreadToken never self-poison).
      if (hasSupportUnreadDecreasedSince(batchStartUnreadToken)) return true
      if (
        batchStartSummary !== null
        && (
          hasAnyUnreadDecrease(batchStartSummary, latest)
          || hasSupportUnreadCommittedBelowSince(batchStartUnreadToken, batchStartSummary)
        )
      ) {
        return true
      }
      if (
        pageStartUnreadToken > 0
        && isSupportUnreadRequestStale(pageStartUnreadToken)
        && batchPeakUnread !== null
        && (
          hasAnyUnreadDecrease(batchPeakUnread, latest)
          || hasSupportUnreadCommittedBelowSince(pageStartUnreadToken, batchPeakUnread)
        )
      ) {
        return true
      }
      if (unreadOnly) {
        // R7-01: Any intervening non-increasing summary commit on this channel strictly after this
        // batch started (e.g. 46 -> 47 -> 47, or 46 -> 47 -> 47 -> 48) detects a same-total +1/-1
        // cancellation even after an earlier arrival, while pure strictly-increasing arrival
        // streams keep `lastNonIncreasingSeq[channel] <= batchStartUnreadToken` (R6-01).
        if (hasSupportUnreadNonIncreasingSince(batchStartUnreadToken, channel)) return true
        if (!batchStartSummary) return true
        // R5-02: Require strict channel unread increase relative to the batch start snapshot.
        if (!hasChannelStrictUnreadIncrease(channel, batchStartSummary, latest)) return true
        // R7-01 (page-level): If a summary commit occurred strictly after a subsequent page
        // started (`pageStartUnreadToken`), also require strict increase relative to the peak
        // already observed by earlier pages in this batch (`pagePeakBeforeRequest`).
        if (
          pageStartUnreadToken > 0
          && pagePeakBeforeRequest !== null
          && isSupportUnreadRequestStale(pageStartUnreadToken)
          && !hasChannelStrictUnreadIncrease(channel, pagePeakBeforeRequest, latest)
        ) {
          return true
        }
      }
      return false
    }
    const hasDemonstratedBatchUnreadDecrease = (): boolean => {
      if (intraBatchUnreadDecreased || crossBatchPeakDecreased) return true
      if (batchStartUnreadToken > 0 && hasSupportUnreadDecreasedSince(batchStartUnreadToken)) return true
      if (hasSupportUnreadDecreasedSinceCommitVersion(startCommitVersion)) return true
      const latestSummary = useAppStore.getState().supportUnreadSummary
      const commitAdvanced = getSupportUnreadCommitVersion() !== startCommitVersion
      const tokenStale = batchStartUnreadToken > 0 && isSupportUnreadRequestStale(batchStartUnreadToken)
      if (
        batchStartSummary !== null
        && (
          hasAnyUnreadDecrease(startStoreSummary, batchStartSummary)
          || (
            tokenStale
            && (
              hasAnyUnreadDecrease(batchStartSummary, latestSummary)
              || hasSupportUnreadCommittedBelowSince(batchStartUnreadToken, batchStartSummary)
            )
          )
          || (commitAdvanced && !tokenStale && hasAnyUnreadDecrease(latestSummary, batchStartSummary))
        )
      ) {
        return true
      }
      if (
        batchPeakUnread !== null
        && (
          (tokenStale && hasAnyUnreadDecrease(batchPeakUnread, latestSummary))
          || (
            pageStartUnreadToken > 0
            && isSupportUnreadRequestStale(pageStartUnreadToken)
            && (
              hasAnyUnreadDecrease(batchPeakUnread, latestSummary)
              || hasSupportUnreadCommittedBelowSince(pageStartUnreadToken, batchPeakUnread)
            )
          )
        )
      ) {
        return true
      }
      const renderedSnap = inboxStateRef.current
      if (
        renderedSnap
        && renderedSnap.sessionKey === reqSessionKey
        && renderedSnap.queryKey === reqQueryKey
        && batchStartSummary !== null
        && hasAnyUnreadDecrease(renderedSnap.snapshotUnreadSummary, batchStartSummary)
      ) {
        return true
      }
      return false
    }
    const getMatchingUnresolvedForFailure = (): { minPages: number } | null => {
      if (!background) return null
      const unresolved = unresolvedManualReconcileRef.current
      const snapNow = inboxStateRef.current
      if (
        !unresolved
        || !snapNow
        || snapNow.sessionKey !== reqSessionKey
        || snapNow.queryKey !== reqQueryKey
        || (snapNow.hasMore && Boolean(snapNow.nextCursor))
        || unresolved.sessionKey !== reqSessionKey
        || unresolved.queryKey !== reqQueryKey
        || unresolved.refreshEpoch !== refreshEpochRef.current
      ) {
        return null
      }
      return doesSnapshotNeedTopReconcile(snapNow) ? { minPages: unresolved.minPages } : null
    }
    const exposeReconcileRetryOnFailure = (errorMessage: string): void => {
      const unresolvedFailure = getMatchingUnresolvedForFailure()
      if (!effectiveReportLoadMoreError && !unresolvedFailure) {
        const currentUnresolved = unresolvedManualReconcileRef.current
        if (
          currentUnresolved?.overlappingOnly
          && currentUnresolved.sessionKey === reqSessionKey
          && currentUnresolved.queryKey === reqQueryKey
          && currentUnresolved.refreshEpoch === refreshEpochRef.current
          && !trailingBackgroundRefreshRef.current
          && !isSupportUnreadRefreshInFlight(reqSessionKey)
        ) {
          unresolvedManualReconcileRef.current = null
        }
        return
      }
      const currentUnresolved = unresolvedManualReconcileRef.current
      const matchingUnresolvedMinPages =
        currentUnresolved
        && currentUnresolved.sessionKey === reqSessionKey
        && currentUnresolved.queryKey === reqQueryKey
        && currentUnresolved.refreshEpoch === refreshEpochRef.current
          ? currentUnresolved.minPages
          : 0
      if (matchingUnresolvedMinPages > 0) {
        unresolvedManualReconcileRef.current = null
      }
      const currentRetry = reconcileRetryStateRef.current
      const matchingRetryMinPages =
        currentRetry
        && currentRetry.sessionKey === reqSessionKey
        && currentRetry.queryKey === reqQueryKey
          ? currentRetry.minPages
          : 0
      const retryMinPages = Math.max(
        effectiveMinPages,
        unresolvedFailure?.minPages ?? 0,
        matchingUnresolvedMinPages,
        matchingRetryMinPages,
        inboxStateRef.current?.sessionKey === reqSessionKey && inboxStateRef.current?.queryKey === reqQueryKey
          ? inboxStateRef.current.loadedPages
          : 1,
      )
      const nextRetryState = { sessionKey: reqSessionKey, queryKey: reqQueryKey, minPages: retryMinPages }
      reconcileRetryStateRef.current = nextRetryState
      setReconcileRetryState(nextRetryState)
      setLoadMoreErrorState({
        sessionKey: reqSessionKey,
        queryKey: reqQueryKey,
        message: errorMessage,
      })
    }
    const abortIfStaleBatch = (): boolean => {
      if (!background) return false
      const loadMoreAdvanced = loadMoreCommitSeqRef.current !== startLoadMoreCommitSeq
      const invalidationAdvanced = snapshotInvalidationSeqRef.current !== startInvalidationSeq
      const unreadStale = !loadMoreAdvanced && !invalidationAdvanced && isUnreadSnapshotStale()
      if (!loadMoreAdvanced && !invalidationAdvanced && !unreadStale) {
        return false
      }
      if (!invalidationAdvanced && (unreadStale || hasDemonstratedBatchUnreadDecrease())) {
        snapshotInvalidationSeqRef.current += 1
      }
      if (invalidationAdvanced || staleBackgroundRetriesRef.current < MAX_STALE_BG_RETRIES) {
        if (!invalidationAdvanced) {
          staleBackgroundRetriesRef.current += 1
        }
        trailingBackgroundRefreshRef.current = true
        pendingBackgroundMinPagesRef.current = Math.max(pendingBackgroundMinPagesRef.current, effectiveMinPages)
        if (effectiveReportLoadMoreError) pendingBackgroundReportLoadMoreErrorRef.current = true
      } else {
        exposeReconcileRetryOnFailure('会话状态已更新，请点击重试同步列表')
      }
      return true
    }

    try {
      // Yield one microtask before reserving `batchStartUnreadToken` so any parent
      // `useNavBadgeSync` `refreshSupportUnread()` triggered in the SAME synchronous mount or
      // `cs.buyer` / `all.visible` dispatch reserves its token first and never self-poisons.
      await Promise.resolve()
      if (!isStillValid()) return

      if (!background) {
        // R6-03: Bounded foreground stale check — never commit a foreground page whose unread
        // snapshot was already invalidated by a newer unread summary (e.g. switching to unreadOnly
        // while the last unread item was read elsewhere and summary dropped 1 -> 0).
        let fgFirstPage: UnifiedInboxResponse | null = null
        let fgSnapshotStartSeq = 0
        for (let fgAttempt = 0; fgAttempt <= MAX_STALE_FG_RETRIES; fgAttempt += 1) {
          if (fgAttempt > 0) {
            startCommitVersion = getSupportUnreadCommitVersion()
            startStoreSummary = useAppStore.getState().supportUnreadSummary
          }
          batchStartUnreadToken = beginSupportUnreadRequest()
          fgSnapshotStartSeq = allocateSyncSeq()
          pageStartUnreadToken = 0
          unreadToken = batchStartUnreadToken
          batchStartSummary = null
          batchPeakUnread = null
          pagePeakBeforeRequest = null
          intraBatchUnreadDecreased = false

          const candidatePage = await listSupportInbox({
            channel,
            status,
            unreadOnly,
            q: debouncedQuery || undefined,
            limit: PAGE_LIMIT,
          })
          if (!isStillValid()) return
          batchStartSummary = { ...candidatePage.unreadSummary }
          batchPeakUnread = mergePeakUnreadSummary(batchPeakUnread, candidatePage.unreadSummary)

          if (!isUnreadSnapshotStale()) {
            fgFirstPage = candidatePage
            break
          }
          // We are about to refetch foreground page 1 directly; clear any coalesced deferred trigger.
          deferredBackgroundRefreshRef.current = false
        }

        foregroundLoadingRef.current = false
        if (!fgFirstPage) {
          deferredBackgroundRefreshRef.current = false
          setErrorState({ sessionKey: reqSessionKey, message: '会话状态已更新，请点击重试刷新列表' })
          return
        }

        refreshEpochRef.current += 1
        observedSnapshotPeakRef.current = null
        reconciledInvalidationSeqRef.current = snapshotInvalidationSeqRef.current
        const committedFgPeak =
          isSupportUnreadRequestStale(unreadToken) || getSupportUnreadCommitVersion() !== startCommitVersion
            ? mergePeakUnreadSummary(fgFirstPage.unreadSummary, useAppStore.getState().supportUnreadSummary)
            : { ...fgFirstPage.unreadSummary }
        const fgHasUnfetchedTopArrival = hasAnyUnreadDecrease(committedFgPeak, fgFirstPage.unreadSummary)
        syncSupportUnreadSummary(fgFirstPage.unreadSummary, reqSessionKey, unreadToken)
        setErrorState(null)
        reportInboxRecovered(reqSessionKey)
        const fgVisibleItems = filterOutRevokedItems(fgFirstPage.items, reqSessionKey)
        const nextInboxState: ScopedInboxState = {
          sessionKey: reqSessionKey,
          queryKey: reqQueryKey,
          items: fgVisibleItems,
          nextCursor: fgFirstPage.nextCursor,
          hasMore: fgFirstPage.hasMore,
          loadedPages: 1,
          snapshotUnreadSummary: committedFgPeak,
          snapshotFirstPageUnreadSummary: { ...fgFirstPage.unreadSummary },
          snapshotUnreadToken: unreadToken,
          snapshotCommitVersion: getSupportUnreadCommitVersion(),
          snapshotRefreshEpoch: refreshEpochRef.current,
          snapshotStartSeq: fgSnapshotStartSeq,
          rowSnapshotSeqByRoute: stampRowSnapshotSeqs({}, fgVisibleItems, fgSnapshotStartSeq),
          snapshotHasUnfetchedTopArrival: fgHasUnfetchedTopArrival,
        }
        inboxStateRef.current = nextInboxState
        setInboxState(nextInboxState)
        if (deferredBackgroundRefreshRef.current || (!fgFirstPage.hasMore && fgHasUnfetchedTopArrival)) {
          deferredBackgroundRefreshRef.current = false
          void loadInboxRef.current({ background: true })
        }
        return
      }

      batchStartUnreadToken = beginSupportUnreadRequest()
      const bgSnapshotStartSeq = allocateSyncSeq()
      pageStartUnreadToken = 0
      unreadToken = batchStartUnreadToken

      const firstPage = await listSupportInbox({
        channel,
        status,
        unreadOnly,
        q: debouncedQuery || undefined,
        limit: PAGE_LIMIT,
      })
      if (!isStillValid()) return

      batchStartSummary = { ...firstPage.unreadSummary }
      batchPeakUnread = mergePeakUnreadSummary(batchPeakUnread, firstPage.unreadSummary)
      if (recordObservedPeakForSnapshot(reqSessionKey, reqQueryKey, firstPage.unreadSummary, batchStartUnreadToken)) {
        crossBatchPeakDecreased = true
      }
      if (abortIfStaleBatch()) return
      if (
        !selfLatchedInvalidation
        && snapshotInvalidationSeqRef.current === startInvalidationSeq
        && hasDemonstratedBatchUnreadDecrease()
      ) {
        snapshotInvalidationSeqRef.current += 1
        startInvalidationSeq = snapshotInvalidationSeqRef.current
        selfLatchedInvalidation = true
      }

      // Background reconciliation (R1-03, R1-04, R2-02..05, R3-01..03, R4-01..02):
      let combinedItems = firstPage.items.slice()
      let combinedRowSnapshotSeqs = stampRowSnapshotSeqs({}, firstPage.items, bgSnapshotStartSeq)
      let combinedNextCursor = firstPage.nextCursor
      let combinedHasMore = firstPage.hasMore
      let combinedSummary = firstPage.unreadSummary
      let fetchedPages = 1

      while (combinedHasMore && combinedNextCursor) {
        const prevNow = inboxStateRef.current
        if (!prevNow || prevNow.sessionKey !== reqSessionKey || prevNow.queryKey !== reqQueryKey) {
          return
        }
        const currentScrollTop = getActiveScrollTop()
        const liveUnresolved = unresolvedManualReconcileRef.current
        const liveUnresolvedMinPages =
          liveUnresolved
          && liveUnresolved.sessionKey === reqSessionKey
          && liveUnresolved.queryKey === reqQueryKey
          && liveUnresolved.refreshEpoch === refreshEpochRef.current
            ? liveUnresolved.minPages
            : 0
        const liveRetry = reconcileRetryStateRef.current
        const liveRetryMinPages =
          liveRetry
          && liveRetry.sessionKey === reqSessionKey
          && liveRetry.queryKey === reqQueryKey
            ? liveRetry.minPages
            : 0
        const targetMinPages = Math.max(effectiveMinPages, liveUnresolvedMinPages, liveRetryMinPages)
        const needsMinPages = targetMinPages > 1 && fetchedPages < targetMinPages
        const needsPrevTailCoverage =
          needsMinPages
          || prevNow.loadedPages > 1
          || currentScrollTop > TOP_SCROLL_THRESHOLD_PX
          || activeLoadMoreTokenRef.current !== null
        if (!needsPrevTailCoverage) {
          break
        }
        const maxPages = Math.max(prevNow.loadedPages, targetMinPages) + MAX_BURST_EXTRA_PAGES
        if (fetchedPages >= maxPages) {
          break
        }
        const prevTail = prevNow.items.length > 0 ? prevNow.items[prevNow.items.length - 1] : null
        const isContinuous = isFreshRangeContinuousWithPrev(combinedItems, combinedHasMore, prevNow.items)
        const reachedPrevTail =
          !prevTail
          || combinedItems.length === 0
          || compareInboxItemsDesc(combinedItems[combinedItems.length - 1], prevTail) >= 0

        // R4-01: When scrolled near the bottom and an existing row below the anchor was promoted
        // above it, `reachedPrevTail` can hold with the same item count while the scroll container
        // lacks room below to apply downward compensation. Fetch 1 more page while `hasMore` is
        // true so the list grows naturally with real rows instead of jumping.
        let needsBottomScrollRoom = false
        if (isContinuous && reachedPrevTail && currentScrollTop > TOP_SCROLL_THRESHOLD_PX) {
          const liveAnchor = captureVisibleAnchors(prevNow.items)
          const pickedNow = liveAnchor
            ? pickSurvivingScrollAnchor(liveAnchor.candidates, prevNow.items, combinedItems)
            : null
          if (pickedNow && pickedNow.newIndex > pickedNow.candidate.oldIndex) {
            const prevRowsBelow = prevNow.items.length - 1 - pickedNow.candidate.oldIndex
            const nextRowsBelow = combinedItems.length - 1 - pickedNow.newIndex
            if (nextRowsBelow < prevRowsBelow) {
              const sampleRow = listRef.current?.querySelector<HTMLElement>('[data-inbox-key]')
              const rowHeight = sampleRow?.getBoundingClientRect().height || 70
              const neededDeltaPx = (pickedNow.newIndex - pickedNow.candidate.oldIndex) * rowHeight
              const { viewportH, scrollHeight } = getScrollContainerMetrics()
              const baseScrollHeight = Math.max(0, scrollHeight - bottomSpacerPxRef.current)
              const remainingRoom = baseScrollHeight > 0 && viewportH > 0
                ? Math.max(0, baseScrollHeight - viewportH - currentScrollTop)
                : 0
              if (neededDeltaPx > remainingRoom) {
                needsBottomScrollRoom = true
              }
            }
          }
        }
        if (isContinuous && reachedPrevTail && !needsBottomScrollRoom && !needsMinPages) {
          break
        }

        const prevCursor = combinedNextCursor
        if (
          isSupportUnreadRequestStale(batchStartUnreadToken)
          || getSupportUnreadCommitVersion() !== startCommitVersion
        ) {
          batchPeakUnread = mergePeakUnreadSummary(
            batchPeakUnread,
            useAppStore.getState().supportUnreadSummary,
          )
        }
        pagePeakBeforeRequest = batchPeakUnread
        pageStartUnreadToken = beginSupportUnreadRequest()
        unreadToken = pageStartUnreadToken
        const pageSnapshotStartSeq = allocateSyncSeq()
        const nextPage: UnifiedInboxResponse = await listSupportInbox({
          channel,
          status,
          unreadOnly,
          q: debouncedQuery || undefined,
          limit: PAGE_LIMIT,
          cursor: prevCursor,
        })
        if (!isStillValid()) return
        if (
          getSupportUnreadCommitVersion() !== startCommitVersion
          && !isSupportUnreadRequestStale(pageStartUnreadToken)
        ) {
          batchPeakUnread = mergePeakUnreadSummary(
            batchPeakUnread,
            useAppStore.getState().supportUnreadSummary,
          )
        }
        if (batchPeakUnread !== null && hasAnyUnreadDecrease(batchPeakUnread, nextPage.unreadSummary)) {
          intraBatchUnreadDecreased = true
        }
        batchPeakUnread = mergePeakUnreadSummary(batchPeakUnread, nextPage.unreadSummary)
        if (recordObservedPeakForSnapshot(reqSessionKey, reqQueryKey, nextPage.unreadSummary, pageStartUnreadToken)) {
          crossBatchPeakDecreased = true
        }
        if (abortIfStaleBatch()) return

        const beforeLen = combinedItems.length
        combinedItems = appendInboxPage(combinedItems, nextPage.items)
        combinedRowSnapshotSeqs = stampRowSnapshotSeqs(combinedRowSnapshotSeqs, nextPage.items, pageSnapshotStartSeq)
        combinedNextCursor = nextPage.nextCursor
        combinedHasMore = nextPage.hasMore
        combinedSummary = nextPage.unreadSummary
        fetchedPages += 1

        if (
          nextPage.items.length === 0
          || combinedItems.length === beforeLen
          || (combinedHasMore && combinedNextCursor === prevCursor)
        ) {
          break
        }
      }

      if (!isStillValid()) return
      if (abortIfStaleBatch()) return

      const prevLatest = inboxStateRef.current
      if (!prevLatest || prevLatest.sessionKey !== reqSessionKey || prevLatest.queryKey !== reqQueryKey) {
        return
      }

      const prevUnresolved = unresolvedManualReconcileRef.current
      const hadMatchingUnresolved =
        prevUnresolved !== null
        && prevUnresolved.sessionKey === reqSessionKey
        && prevUnresolved.queryKey === reqQueryKey
        && prevUnresolved.refreshEpoch === refreshEpochRef.current
      const inheritedUnresolvedMinPages = hadMatchingUnresolved ? prevUnresolved.minPages : 0

      const prevRetry = reconcileRetryStateRef.current
      const hadMatchingRetry =
        prevRetry !== null
        && prevRetry.sessionKey === reqSessionKey
        && prevRetry.queryKey === reqQueryKey
      const inheritedRetryMinPages = hadMatchingRetry ? prevRetry.minPages : 0

      staleBackgroundRetriesRef.current = 0
      refreshEpochRef.current += 1
      observedSnapshotPeakRef.current = null
      unresolvedManualReconcileRef.current = null
      reconciledInvalidationSeqRef.current = Math.max(reconciledInvalidationSeqRef.current, startInvalidationSeq)
      const committedSnapshotPeak =
        isSupportUnreadRequestStale(unreadToken) || getSupportUnreadCommitVersion() !== startCommitVersion
          ? mergePeakUnreadSummary(
            mergePeakUnreadSummary(batchPeakUnread, combinedSummary),
            useAppStore.getState().supportUnreadSummary,
          )
          : mergePeakUnreadSummary(batchPeakUnread, combinedSummary)
      const hasUnfetchedTopArrival = hasAnyUnreadDecrease(committedSnapshotPeak, firstPage.unreadSummary)
      syncSupportUnreadSummary(combinedSummary, reqSessionKey, unreadToken)
      setErrorState(null)
      setLoadMoreErrorState(null)
      reconcileRetryStateRef.current = null
      setReconcileRetryState(null)
      const hasManualOrRetryOwner =
        activeLoadMoreTokenRef.current !== null
        || effectiveReportLoadMoreError
        || hadMatchingUnresolved
        || hadMatchingRetry
      if (!combinedHasMore && hasUnfetchedTopArrival) {
        trailingBackgroundRefreshRef.current = true
        if (hasManualOrRetryOwner) {
          pendingBackgroundMinPagesRef.current = Math.max(
            pendingBackgroundMinPagesRef.current,
            effectiveMinPages,
            inheritedUnresolvedMinPages,
            inheritedRetryMinPages,
            activeLoadMoreTokenRef.current !== null ? prevLatest.loadedPages + 1 : fetchedPages,
          )
          pendingBackgroundReportLoadMoreErrorRef.current = true
        }
      } else if (!combinedHasMore && trailingBackgroundRefreshRef.current && hasManualOrRetryOwner) {
        recordUnresolvedManualIntent(
          reqSessionKey,
          reqQueryKey,
          Math.max(
            effectiveMinPages,
            inheritedUnresolvedMinPages,
            inheritedRetryMinPages,
            fetchedPages,
          ),
          true,
        )
      }

      const anchorSnapshot = captureVisibleAnchors(prevLatest.items)
      const reconciled = reconcileInboxRefresh({
        prevItems: prevLatest.items,
        freshPageCount: fetchedPages,
        fresh: {
          items: combinedItems,
          nextCursor: combinedNextCursor,
          hasMore: combinedHasMore,
        },
      })
      const visibleReconciledItems = filterOutRevokedItems(reconciled.items, reqSessionKey)

      if (anchorSnapshot) {
        if (reconciled.discontinuousReset) {
          setHasNewActivity(true)
        } else {
          const picked = pickSurvivingScrollAnchor(anchorSnapshot.candidates, prevLatest.items, visibleReconciledItems)
          const fallbackCutoffItem = prevLatest.items[anchorSnapshot.candidates[0].oldIndex] ?? null
          if (
            detectNewActivityAboveAnchor(
              prevLatest.items,
              visibleReconciledItems,
              picked?.candidate.key ?? null,
              fallbackCutoffItem,
            )
          ) {
            setHasNewActivity(true)
          }
          pendingAnchorRef.current = anchorSnapshot
        }
      }

      const nextInboxState: ScopedInboxState = {
        sessionKey: reqSessionKey,
        queryKey: reqQueryKey,
        items: visibleReconciledItems,
        nextCursor: reconciled.nextCursor,
        hasMore: reconciled.hasMore,
        loadedPages: reconciled.loadedPages,
        snapshotUnreadSummary: committedSnapshotPeak,
        snapshotFirstPageUnreadSummary: { ...firstPage.unreadSummary },
        snapshotUnreadToken: unreadToken,
        snapshotCommitVersion: getSupportUnreadCommitVersion(),
        snapshotRefreshEpoch: refreshEpochRef.current,
        snapshotStartSeq: bgSnapshotStartSeq,
        rowSnapshotSeqByRoute: { ...prevLatest.rowSnapshotSeqByRoute, ...combinedRowSnapshotSeqs },
        snapshotHasUnfetchedTopArrival: hasUnfetchedTopArrival,
      }
      inboxStateRef.current = nextInboxState
      setInboxState(nextInboxState)
    } catch (err) {
      if (!isStillValid()) return
      if (!background) {
        foregroundLoadingRef.current = false
        deferredBackgroundRefreshRef.current = false
      } else if (
        !selfLatchedInvalidation
        && snapshotInvalidationSeqRef.current === startInvalidationSeq
        && hasDemonstratedBatchUnreadDecrease()
      ) {
        snapshotInvalidationSeqRef.current += 1
      }
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
        evictOnAccessError(reqSessionKey, getApiErrorMessage(err, '无权查看我的咨询列表'), httpStatus)
        return
      }
      if (!background) {
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '列表加载失败') })
      } else {
        exposeReconcileRetryOnFailure(getApiErrorMessage(err, '加载更多失败，请重试'))
      }
    } finally {
      if (background && reqGen === queryGenRef.current && bgSeq === backgroundSeqRef.current) {
        backgroundInFlightRef.current = false
        if (trailingBackgroundRefreshRef.current && !foregroundLoadingRef.current) {
          trailingBackgroundRefreshRef.current = false
          void loadInboxRef.current({ background: true })
        }
      }
    }
  }, [
    channel,
    status,
    unreadOnly,
    debouncedQuery,
    beginSupportUnreadRequest,
    captureVisibleAnchors,
    doesSnapshotNeedTopReconcile,
    evictOnAccessError,
    filterOutRevokedItems,
    getActiveScrollTop,
    getScrollContainerMetrics,
    getSupportUnreadCommitVersion,
    hasSupportUnreadCommittedBelowSince,
    hasSupportUnreadDecreasedSince,
    hasSupportUnreadDecreasedSinceCommitVersion,
    hasSupportUnreadNonIncreasingSince,
    isSupportUnreadRefreshInFlight,
    isSupportUnreadRequestStale,
    allocateSyncSeq,
    reportInboxRecovered,
    recordObservedPeakForSnapshot,
    recordUnresolvedManualIntent,
    setBottomSpacerPx,
    setHasNewActivity,
    syncSupportUnreadSummary,
  ])
  loadInboxRef.current = loadInbox

  const loadMoreInternal = useCallback(async (retryDepth: number) => {
    const current = inboxStateRef.current
    const reqQueryKey = buildInboxQueryKey({ channel, status, unreadOnly, q: debouncedQuery })
    if (
      !current
      || current.queryKey !== reqQueryKey
      || !current.hasMore
      || !current.nextCursor
      || activeLoadMoreTokenRef.current !== null
      || foregroundLoadingRef.current
    ) {
      return
    }
    const reqGen = queryGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (current.sessionKey !== reqSessionKey) return

    const token = ++loadMoreTokenRef.current
    activeLoadMoreTokenRef.current = token
    setLoadingMore(true)
    setLoadMoreErrorState(null)

    const invalidatedBeforeRequest = isSnapshotInvalidatedByUnread(current)
    const pendingRetryMinPages =
      reconcileRetryStateRef.current
      && reconcileRetryStateRef.current.sessionKey === reqSessionKey
      && reconcileRetryStateRef.current.queryKey === reqQueryKey
        ? reconcileRetryStateRef.current.minPages
        : 0
    if (invalidatedBeforeRequest || current.snapshotHasUnfetchedTopArrival || pendingRetryMinPages > 0) {
      reconcileRetryStateRef.current = null
      setReconcileRetryState(null)
      if (
        invalidatedBeforeRequest
        && snapshotInvalidationSeqRef.current === reconciledInvalidationSeqRef.current
      ) {
        snapshotInvalidationSeqRef.current += 1
      }
      try {
        await loadInboxRef.current({
          background: true,
          minPages: Math.max(current.loadedPages + 1, pendingRetryMinPages),
          reportLoadMoreError: true,
        })
      } finally {
        if (activeLoadMoreTokenRef.current === token) {
          activeLoadMoreTokenRef.current = null
          setLoadingMore(false)
        }
      }
      return
    }

    const startRefreshEpoch = refreshEpochRef.current
    const startInvalidationSeq = snapshotInvalidationSeqRef.current
    const startLoadedPages = current.loadedPages
    const startCommitVersion = getSupportUnreadCommitVersion()
    const observedPeakBeforePage = getActiveObservedPeak(current)?.peak ?? null
    const storeBaselineBeforePage =
      isSupportUnreadRequestStale(current.snapshotUnreadToken)
      || startCommitVersion !== current.snapshotCommitVersion
        ? mergePeakUnreadSummary(current.snapshotUnreadSummary, useAppStore.getState().supportUnreadSummary)
        : current.snapshotUnreadSummary
    const baselinePeakBeforePage = observedPeakBeforePage
      ? mergePeakUnreadSummary(storeBaselineBeforePage, observedPeakBeforePage)
      : storeBaselineBeforePage
    const unreadToken = beginSupportUnreadRequest()
    const loadMoreSnapshotStartSeq = allocateSyncSeq()

    let shouldRefetchFresh = false
    let reconcileMinPages = 0
    try {
      const next = await listSupportInbox({
        channel,
        status,
        unreadOnly,
        q: debouncedQuery || undefined,
        limit: PAGE_LIMIT,
        cursor: current.nextCursor,
      })
      if (
        token !== loadMoreTokenRef.current
        || reqGen !== queryGenRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }

      const latest = inboxStateRef.current
      if (!latest || latest.sessionKey !== reqSessionKey || latest.queryKey !== reqQueryKey) {
        return
      }
      const sameRenderedSnapshot = refreshEpochRef.current === startRefreshEpoch
      const activeObservedPeakOnResolve = getActiveObservedPeak(latest)?.peak ?? null
      const storeResolvedBaselinePeak =
        getSupportUnreadCommitVersion() !== startCommitVersion
        && !isSupportUnreadRequestStale(unreadToken)
          ? mergePeakUnreadSummary(baselinePeakBeforePage, useAppStore.getState().supportUnreadSummary)
          : baselinePeakBeforePage
      const resolvedBaselinePeak = activeObservedPeakOnResolve
        ? mergePeakUnreadSummary(storeResolvedBaselinePeak, activeObservedPeakOnResolve)
        : storeResolvedBaselinePeak
      const latestEffectivePeak = getEffectivePeakForSnapshot(latest)
      const renderedInvalidated =
        isSnapshotInvalidatedByUnread(latest)
        || hasAnyUnreadDecrease(latestEffectivePeak, next.unreadSummary)
        || (
          sameRenderedSnapshot
          && (
            hasAnyUnreadDecrease(resolvedBaselinePeak, next.unreadSummary)
            || (
              isSupportUnreadRequestStale(unreadToken)
              && (
                hasAnyUnreadDecrease(next.unreadSummary, useAppStore.getState().supportUnreadSummary)
                || hasSupportUnreadCommittedBelowSince(unreadToken, next.unreadSummary)
              )
            )
          )
        )

      if (renderedInvalidated) {
        snapshotInvalidationSeqRef.current += 1
        if (!isSupportUnreadRequestStale(unreadToken)) {
          syncSupportUnreadSummary(next.unreadSummary, reqSessionKey, unreadToken)
        }
        reconcileMinPages = Math.max(latest.loadedPages + 1, startLoadedPages + 1)
      } else if (!sameRenderedSnapshot || isSupportUnreadRequestStale(unreadToken)) {
        const manualRevealsNewerArrival =
          hasAnyUnreadDecrease(next.unreadSummary, latest.snapshotFirstPageUnreadSummary)
          && (
            !isSupportUnreadRequestStale(unreadToken)
            || sameRenderedSnapshot
            || hasAnyUnreadDecrease(next.unreadSummary, resolvedBaselinePeak)
          )
        const latestHasUnfetchedTopArrival =
          Boolean(latest.snapshotHasUnfetchedTopArrival)
          || hasAnyUnreadDecrease(latestEffectivePeak, latest.snapshotFirstPageUnreadSummary)
        if (manualRevealsNewerArrival) {
          recordObservedPeakForSnapshot(reqSessionKey, reqQueryKey, next.unreadSummary, unreadToken)
          if (!isSupportUnreadRequestStale(unreadToken)) {
            syncSupportUnreadSummary(next.unreadSummary, reqSessionKey, unreadToken)
          }
          reconcileMinPages = Math.max(latest.loadedPages, startLoadedPages + 1)
        } else if (latestHasUnfetchedTopArrival) {
          reconcileMinPages = Math.max(latest.loadedPages, startLoadedPages + 1)
        } else if (retryDepth < 2 && latest.hasMore && latest.nextCursor) {
          shouldRefetchFresh = true
        } else if (
          !latest.hasMore
          && latest.loadedPages < startLoadedPages + 1
          && (
            snapshotInvalidationSeqRef.current !== startInvalidationSeq
            || (
              unreadOnly
              && status === 'all'
              && !debouncedQuery
              && getChannelUnreadCount(channel, latest.snapshotUnreadSummary) > latest.items.length
            )
          )
        ) {
          reconcileMinPages = Math.max(latest.loadedPages, startLoadedPages + 1)
        } else if (!latest.hasMore) {
          const hasOverlappingRefresh =
            backgroundInFlightRef.current
            || trailingBackgroundRefreshRef.current
            || isSupportUnreadRefreshInFlight(reqSessionKey)
          const manualSawHigherUnread = hasAnyUnreadDecrease(
            next.unreadSummary,
            latest.snapshotFirstPageUnreadSummary,
          )
          if (hasOverlappingRefresh || manualSawHigherUnread) {
            recordUnresolvedManualIntent(
              reqSessionKey,
              reqQueryKey,
              Math.max(latest.loadedPages, startLoadedPages + 1),
              !manualSawHigherUnread,
            )
          }
        }
      } else {
        const manualHasUnfetchedTopArrival = hasAnyUnreadDecrease(
          next.unreadSummary,
          latest.snapshotFirstPageUnreadSummary,
        )
        if (!next.hasMore && manualHasUnfetchedTopArrival) {
          syncSupportUnreadSummary(next.unreadSummary, reqSessionKey, unreadToken)
          reconcileMinPages = Math.max(latest.loadedPages + 1, startLoadedPages + 1)
        } else {
          loadMoreCommitSeqRef.current += 1
          syncSupportUnreadSummary(next.unreadSummary, reqSessionKey, unreadToken)
          const nextCommitVersion = getSupportUnreadCommitVersion()
          setInboxState((prev) => {
            if (!prev || prev.sessionKey !== reqSessionKey || prev.queryKey !== reqQueryKey || !prev.hasMore) {
              return prev
            }
            const nextState: ScopedInboxState = {
              sessionKey: reqSessionKey,
              queryKey: reqQueryKey,
              items: filterOutRevokedItems(appendInboxPage(prev.items, next.items), reqSessionKey),
              nextCursor: next.nextCursor,
              hasMore: next.hasMore,
              loadedPages: prev.loadedPages + 1,
              snapshotUnreadSummary: mergePeakUnreadSummary(prev.snapshotUnreadSummary, next.unreadSummary),
              snapshotFirstPageUnreadSummary: prev.snapshotFirstPageUnreadSummary,
              snapshotUnreadToken: unreadToken,
              snapshotCommitVersion: nextCommitVersion,
              snapshotRefreshEpoch: prev.snapshotRefreshEpoch,
              snapshotStartSeq: prev.snapshotStartSeq,
              rowSnapshotSeqByRoute: stampRowSnapshotSeqs(prev.rowSnapshotSeqByRoute, next.items, loadMoreSnapshotStartSeq),
              snapshotHasUnfetchedTopArrival: prev.snapshotHasUnfetchedTopArrival || manualHasUnfetchedTopArrival,
            }
            inboxStateRef.current = nextState
            return nextState
          })
        }
      }
    } catch (err) {
      if (
        token !== loadMoreTokenRef.current
        || reqGen !== queryGenRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
        evictOnAccessError(reqSessionKey, getApiErrorMessage(err, '无权查看我的咨询列表'), httpStatus)
        return
      }
      const latest = inboxStateRef.current
      if (
        latest
        && latest.sessionKey === reqSessionKey
        && latest.queryKey === reqQueryKey
        && (!latest.hasMore || !latest.nextCursor)
      ) {
        if (doesSnapshotNeedTopReconcile(latest)) {
          const existingRetryMinPages =
            reconcileRetryStateRef.current
            && reconcileRetryStateRef.current.sessionKey === reqSessionKey
            && reconcileRetryStateRef.current.queryKey === reqQueryKey
              ? reconcileRetryStateRef.current.minPages
              : 0
          const currentUnresolved = unresolvedManualReconcileRef.current
          if (
            currentUnresolved
            && currentUnresolved.sessionKey === reqSessionKey
            && currentUnresolved.queryKey === reqQueryKey
            && currentUnresolved.refreshEpoch === refreshEpochRef.current
          ) {
            unresolvedManualReconcileRef.current = null
          }
          const retryMinPages = Math.max(latest.loadedPages, startLoadedPages + 1, existingRetryMinPages)
          const nextRetryState = { sessionKey: reqSessionKey, queryKey: reqQueryKey, minPages: retryMinPages }
          reconcileRetryStateRef.current = nextRetryState
          setReconcileRetryState(nextRetryState)
          setLoadMoreErrorState({
            sessionKey: reqSessionKey,
            queryKey: reqQueryKey,
            message: getApiErrorMessage(err, '加载更多失败，请重试'),
          })
        } else if (refreshEpochRef.current === startRefreshEpoch) {
          setLoadMoreErrorState({
            sessionKey: reqSessionKey,
            queryKey: reqQueryKey,
            message: getApiErrorMessage(err, '加载更多失败，请重试'),
          })
        } else {
          const hasOverlappingRefresh =
            backgroundInFlightRef.current
            || trailingBackgroundRefreshRef.current
            || isSupportUnreadRefreshInFlight(reqSessionKey)
          if (hasOverlappingRefresh) {
            recordUnresolvedManualIntent(
              reqSessionKey,
              reqQueryKey,
              Math.max(latest.loadedPages, startLoadedPages + 1),
              true,
            )
          }
        }
      } else {
        setLoadMoreErrorState({
          sessionKey: reqSessionKey,
          queryKey: reqQueryKey,
          message: getApiErrorMessage(err, '加载更多失败，请重试'),
        })
      }
    } finally {
      // P2-06: Only the owning pagination token may release the loading lock.
      if (activeLoadMoreTokenRef.current === token) {
        activeLoadMoreTokenRef.current = null
        setLoadingMore(false)
      }
    }

    if (shouldRefetchFresh) {
      await loadMoreInternal(retryDepth + 1)
    } else if (reconcileMinPages > 0) {
      await loadInboxRef.current({
        background: true,
        minPages: reconcileMinPages,
        reportLoadMoreError: true,
      })
    }
  }, [
    channel,
    status,
    unreadOnly,
    debouncedQuery,
    allocateSyncSeq,
    beginSupportUnreadRequest,
    doesSnapshotNeedTopReconcile,
    evictOnAccessError,
    filterOutRevokedItems,
    getActiveObservedPeak,
    getEffectivePeakForSnapshot,
    getSupportUnreadCommitVersion,
    hasSupportUnreadCommittedBelowSince,
    isSnapshotInvalidatedByUnread,
    isSupportUnreadRefreshInFlight,
    isSupportUnreadRequestStale,
    recordObservedPeakForSnapshot,
    recordUnresolvedManualIntent,
    syncSupportUnreadSummary,
  ])

  const loadMore = useCallback(() => loadMoreInternal(0), [loadMoreInternal])

  const retryFailedReconciliation = useCallback(async () => {
    const current = inboxStateRef.current
    const reqQueryKey = buildInboxQueryKey({ channel, status, unreadOnly, q: debouncedQuery })
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const retryState = reconcileRetryStateRef.current
    if (
      !current
      || current.sessionKey !== reqSessionKey
      || current.queryKey !== reqQueryKey
      || !retryState
      || retryState.sessionKey !== reqSessionKey
      || retryState.queryKey !== reqQueryKey
      || activeLoadMoreTokenRef.current !== null
      || foregroundLoadingRef.current
    ) {
      return
    }
    const token = ++loadMoreTokenRef.current
    activeLoadMoreTokenRef.current = token
    if (!backgroundInFlightRef.current) {
      staleBackgroundRetriesRef.current = 0
    }
    setLoadingMore(true)
    setLoadMoreErrorState(null)
    reconcileRetryStateRef.current = null
    setReconcileRetryState(null)
    try {
      await loadInboxRef.current({
        background: true,
        minPages: Math.max(retryState.minPages, current.loadedPages),
        reportLoadMoreError: true,
      })
    } finally {
      if (activeLoadMoreTokenRef.current === token) {
        activeLoadMoreTokenRef.current = null
        setLoadingMore(false)
      }
    }
  }, [channel, status, unreadOnly, debouncedQuery])

  const handleBuyerSync = useCallback(() => {
    if (!backgroundInFlightRef.current) {
      staleBackgroundRetriesRef.current = 0
    }
    void loadInbox({ background: true })
  }, [loadInbox])

  const revokeThreadRow = useCallback((routePath: string, reqSessionKey: string | null) => {
    const liveSession = getAuthSessionScopeKey(useAuthStore.getState())
    if (liveSession !== reqSessionKey) return
    // R3-01: Do NOT bump `backgroundSeqRef` or clear `backgroundInFlightRef` here — an in-flight
    // inbox request for the same session/query must still be allowed to surface a delayed 401/403/404
    // workspace revocation, while any 200 response already excludes `routePath` via `filterOutRevokedItems`.
    refreshEpochRef.current += 1
    observedSnapshotPeakRef.current = null
    setInboxState((prev) => {
      if (!prev || prev.sessionKey !== reqSessionKey) return prev
      const filtered = prev.items.filter((item) => !matchesActiveRoutePath(routePath, item.routePath))
      if (filtered.length === prev.items.length) return prev
      const next: ScopedInboxState = {
        ...prev,
        items: filtered,
        snapshotRefreshEpoch: refreshEpochRef.current,
      }
      inboxStateRef.current = next
      return next
    })
    if (inboxStateRef.current && inboxStateRef.current.sessionKey === reqSessionKey) {
      const filtered = inboxStateRef.current.items.filter((item) => !matchesActiveRoutePath(routePath, item.routePath))
      if (filtered.length !== inboxStateRef.current.items.length) {
        inboxStateRef.current = {
          ...inboxStateRef.current,
          items: filtered,
          snapshotRefreshEpoch: refreshEpochRef.current,
        }
      }
    }
    void useAppStore.getState().refreshSupportUnread()
  }, [])

  const handleForegroundRetry = useCallback(() => {
    void loadInbox()
  }, [loadInbox])

  useEffect(() => {
    if (!externalRefreshRef) return
    externalRefreshRef.current = handleBuyerSync
    return () => {
      if (externalRefreshRef.current === handleBuyerSync) {
        externalRefreshRef.current = null
      }
    }
  }, [externalRefreshRef, handleBuyerSync])

  useEffect(() => {
    if (!externalRetryRef) return
    externalRetryRef.current = handleForegroundRetry
    return () => {
      if (externalRetryRef.current === handleForegroundRetry) {
        externalRetryRef.current = null
      }
    }
  }, [externalRetryRef, handleForegroundRetry])

  useEffect(() => {
    if (!externalRevokeRowRef) return
    externalRevokeRowRef.current = revokeThreadRow
    return () => {
      if (externalRevokeRowRef.current === revokeThreadRow) {
        externalRevokeRowRef.current = null
      }
    }
  }, [externalRevokeRowRef, revokeThreadRow])

  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)
  useCsDegradedPolling({ enabled: true, onPoll: handleBuyerSync })

  useEffect(() => {
    if (
      !activeInbox
      || (activeInbox.hasMore && Boolean(activeInbox.nextCursor))
      || activeInbox.snapshotRefreshEpoch !== refreshEpochRef.current
      || foregroundLoadingRef.current
      || backgroundInFlightRef.current
    ) {
      return
    }
    const clearSettledOverlappingIntentIfIdle = () => {
      const unresolvedNow = unresolvedManualReconcileRef.current
      if (
        unresolvedNow?.overlappingOnly
        && unresolvedNow.sessionKey === activeInbox.sessionKey
        && unresolvedNow.queryKey === activeInbox.queryKey
        && unresolvedNow.refreshEpoch === refreshEpochRef.current
        && !trailingBackgroundRefreshRef.current
        && !isSupportUnreadRefreshInFlight(activeInbox.sessionKey)
        && !doesSnapshotNeedTopReconcile(activeInbox)
      ) {
        unresolvedManualReconcileRef.current = null
      }
    }
    const commitVersion = getSupportUnreadCommitVersion()
    if (commitVersion === activeInbox.snapshotCommitVersion) {
      clearSettledOverlappingIntentIfIdle()
      return
    }
    const unresolved = unresolvedManualReconcileRef.current
    const matchesUnresolved =
      unresolved !== null
      && unresolved.sessionKey === activeInbox.sessionKey
      && unresolved.queryKey === activeInbox.queryKey
      && unresolved.refreshEpoch === refreshEpochRef.current
    const existingRetry = reconcileRetryStateRef.current
    const matchesRetry =
      existingRetry !== null
      && existingRetry.sessionKey === activeInbox.sessionKey
      && existingRetry.queryKey === activeInbox.queryKey
    const hasSummaryIncrease = hasAnyUnreadDecrease(unreadSummary, activeInbox.snapshotFirstPageUnreadSummary)
    const hasSummaryDecrease = hasAnyUnreadDecrease(activeInbox.snapshotFirstPageUnreadSummary, unreadSummary)
    const shouldReconcileDecrease =
      hasSummaryDecrease && (activeLoadMoreTokenRef.current !== null || matchesUnresolved || matchesRetry)
    if (!hasSummaryIncrease && !shouldReconcileDecrease) {
      clearSettledOverlappingIntentIfIdle()
      return
    }
    const reconcileKey = `${activeInbox.sessionKey ?? ''}|${activeInbox.queryKey}|${activeInbox.snapshotCommitVersion}|${commitVersion}`
    if (lastExhaustedSummaryReconcileKeyRef.current === reconcileKey) {
      clearSettledOverlappingIntentIfIdle()
      return
    }
    lastExhaustedSummaryReconcileKeyRef.current = reconcileKey
    if (matchesUnresolved) {
      unresolvedManualReconcileRef.current = null
    }
    const preserveErrorReport = activeLoadMoreTokenRef.current !== null || matchesUnresolved || matchesRetry
    const minPages = Math.max(
      activeInbox.loadedPages,
      matchesUnresolved ? unresolved.minPages : 0,
      matchesRetry ? existingRetry.minPages : 0,
    )
    void loadInboxRef.current({
      background: true,
      minPages,
      reportLoadMoreError: preserveErrorReport,
    })
  }, [
    activeInbox,
    unreadSummary,
    supportUnreadRefreshSettledVersion,
    doesSnapshotNeedTopReconcile,
    getSupportUnreadCommitVersion,
    isSupportUnreadRefreshInFlight,
  ])

  useEffect(() => {
    void loadInbox()
    return () => {
      queryGenRef.current += 1
      backgroundSeqRef.current += 1
      backgroundInFlightRef.current = false
      trailingBackgroundRefreshRef.current = false
      pendingBackgroundMinPagesRef.current = 0
      pendingBackgroundReportLoadMoreErrorRef.current = false
      staleBackgroundRetriesRef.current = 0
      observedSnapshotPeakRef.current = null
      reconciledInvalidationSeqRef.current = snapshotInvalidationSeqRef.current
      loadMoreTokenRef.current += 1
      activeLoadMoreTokenRef.current = null
      reconcileRetryStateRef.current = null
      unresolvedManualReconcileRef.current = null
      lastExhaustedSummaryReconcileKeyRef.current = null
      foregroundLoadingRef.current = false
      deferredBackgroundRefreshRef.current = false
    }
  }, [loadInbox, currentSessionKey])

  const switchChannel = (nextChannel: InboxChannelFilter) => {
    if (nextChannel === channel) return
    setChannel(nextChannel)
    inboxStateRef.current = null
    setInboxState(null)
    setErrorState(null)
    setHasNewActivity(false)
    updateUrlParams({ channel: nextChannel })
  }

  const applyFilters = (next: { status: InboxStatusFilter; unreadOnly: boolean }) => {
    const changed = next.status !== status || next.unreadOnly !== unreadOnly
    setStatus(next.status)
    setUnreadOnly(next.unreadOnly)
    if (changed) {
      inboxStateRef.current = null
      setInboxState(null)
      setErrorState(null)
      setHasNewActivity(false)
    }
    updateUrlParams({ status: next.status, unreadOnly: next.unreadOnly })
  }

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const normalized = normalizeInboxSearchQuery(searchInput)
    setDebouncedQuery(normalized)
    updateUrlParams({ q: normalized })
  }

  const handleClearSearch = () => {
    setSearchInput('')
    setDebouncedQuery('')
    updateUrlParams({ q: '' })
  }

  const handleScrollToTopNewActivity = () => {
    setHasNewActivity(false)
    setBottomSpacerPx(0)
    scrollContainerTo(0, prefersReducedMotion() ? 'auto' : 'smooth')
  }

  const activeFilterCount = (status !== 'all' ? 1 : 0) + (unreadOnly ? 1 : 0)
  const hasSearchOrFilter = activeFilterCount > 0 || debouncedQuery.length > 0
  const isOnBareSupport = isBareSupportInboxPath(location.pathname)
  const replaceThreadInRail = isRail && !isOnBareSupport
  const threadNavigationState = isOnBareSupport
    ? buildPassiveSupportReturnState({
        location: { pathname: location.pathname, search: location.search },
        currentSessionKey,
        allowHistoryBack: true,
        defaultSupportLabel: DEFAULT_TICKET_RETURN.returnLabel,
      })
    : replaceThreadInRail
      ? buildDesktopRailSwitchReturnState(location.state, currentSessionKey, DEFAULT_TICKET_RETURN)
      : undefined

  const channelUnreadCount = (value: InboxChannelFilter): number => {
    if (value === 'all') return unreadSummary.totalUnread
    if (value === 'pre_sales') return unreadSummary.preSalesUnread
    if (value === 'after_sales') return unreadSummary.afterSalesUnread
    return unreadSummary.platformTicketUnread
  }

  // Publish verified server row watermark for the active thread so the center detail pane
  // can immediately pull incremental updates whenever the left rail observes newer activity first.
  useEffect(() => {
    if (!isRail || !activeRoutePath || !activeInbox) return
    const matched = activeInbox.items.find((item) => matchesActiveRoutePath(activeRoutePath, item.routePath))
    if (!matched) return
    const matchedRouteKey = normalizeWorkspaceRouteKey(matched.routePath)
    notifyActiveRowObserved({
      sessionKey: activeInbox.sessionKey,
      routePath: matched.routePath,
      lastMessageId: matched.lastMessage?.id ?? null,
      lastVisibleActivityAt: matched.lastVisibleActivityAt,
      status: matched.status,
      receptionStatus: matched.receptionStatus,
      readByCounterparty: matched.readByCounterparty,
      snapshotStartSeq: activeInbox.rowSnapshotSeqByRoute[matchedRouteKey] ?? activeInbox.snapshotStartSeq,
    })
  }, [isRail, activeRoutePath, activeInbox, notifyActiveRowObserved])

  const headerControls = (
    <>
      <div className={`flex items-center justify-between gap-2 ${isRail ? 'mb-2.5' : 'mb-4'}`}>
        <h1 className={`font-heading font-bold text-[var(--color-text)] flex items-center gap-2 ${isRail ? 'text-base' : 'text-xl'}`}>
          <Headset className={`${isRail ? 'w-4 h-4' : 'w-5 h-5'} text-[var(--color-primary)]`} aria-hidden="true" />我的咨询
        </h1>
        <Link
          to="/support/new"
          replace={replaceThreadInRail}
          state={threadNavigationState}
          className={`btn-primary inline-flex items-center gap-1 shrink-0 ${
            isRail ? '!px-2.5 !py-1.5 text-xs' : 'px-4 py-2 text-sm gap-1.5'
          }`}
        >
          <Plus className={isRail ? 'w-3.5 h-3.5' : 'w-4 h-4'} aria-hidden="true" />联系平台
        </Link>
      </div>

      {/* Unified channel pills: 全部 / 售前 / 售后 / 平台.
          In rail mode, lock to a single non-wrapping 4-column row (`h-8 grid-cols-4`) so unread badges
          appearing or clearing NEVER change rail header height or shift scrolled anchor rows (P1-04). */}
      <div
        className={isRail ? 'grid grid-cols-4 gap-1 mb-2.5' : 'flex flex-wrap gap-2 mb-3'}
        role="tablist"
        aria-label="我的咨询频道"
      >
        {CHANNEL_TABS.map((tab) => {
          const selected = channel === tab.value
          const Icon = tab.icon
          const badge = formatUnreadBadge(channelUnreadCount(tab.value))
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => switchChannel(tab.value)}
              data-testid={tab.testId}
              className={`${
                selected ? 'btn-primary' : 'btn-secondary'
              } btn-sm inline-flex items-center justify-center whitespace-nowrap ${
                isRail ? 'h-8 min-w-0 gap-0.5 !px-1 !py-0 !text-xs' : 'gap-1.5'
              }`}
            >
              {!isRail && <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />}
              <span className="truncate">{tab.label}</span>
              {badge && (
                <span
                  className={`rounded-full bg-[var(--color-danger)] font-bold text-white tabular-nums leading-none shrink-0 ${
                    isRail ? 'px-1 py-0.5 text-[10px]' : 'px-1.5 py-0.5 text-[10px]'
                  }`}
                  data-testid={tab.unreadTestId}
                >
                  {badge}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* Business-field search bar + compact filter sheet trigger */}
      <div className={`flex items-center gap-2 ${activeFilterCount > 0 ? 'mb-2' : isRail ? '' : 'mb-3'}`}>
        <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-0" role="search">
          <Search
            className="w-4 h-4 text-[var(--color-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            maxLength={100}
            placeholder={isRail ? '搜索店铺、商品、订单/工单号' : '搜索店铺、商品、订单号、工单号或主题'}
            aria-label="搜索我的咨询"
            data-testid="support-inbox-search"
            className={`input w-full pl-9 pr-8 ${isRail ? '!py-1.5 text-xs' : 'text-sm'}`}
          />
          {searchInput.length > 0 && (
            <button
              type="button"
              onClick={handleClearSearch}
              aria-label="清除搜索"
              data-testid="support-inbox-search-clear"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-border)] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </form>
        <button
          type="button"
          onClick={() => setFilterSheetOpen(true)}
          data-testid="support-inbox-filter-btn"
          aria-expanded={filterSheetOpen}
          className={`btn-sm inline-flex items-center gap-1 shrink-0 ${
            activeFilterCount > 0 ? 'btn-primary' : 'btn-secondary'
          } ${isRail ? '!px-2.5 !py-1.5 !text-xs' : 'gap-1.5'}`}
        >
          <SlidersHorizontal className={isRail ? 'w-3.5 h-3.5' : 'w-4 h-4'} aria-hidden="true" />
          筛选
          {activeFilterCount > 0 && (
            <span
              data-testid="support-inbox-filter-badge"
              className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] leading-none font-bold tabular-nums"
            >
              {activeFilterCount}
            </span>
          )}
        </button>
      </div>

      {/* Active filter chips for clear visibility and 1-tap reset */}
      {activeFilterCount > 0 && (
        <div className={`flex flex-wrap items-center gap-1.5 text-xs ${isRail ? '' : 'mb-3 gap-2'}`} data-testid="support-inbox-active-filters">
          {status !== 'all' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-0.5 text-[var(--color-text)]">
              状态：{status === 'active' ? '进行中' : '已关闭'}
              <button
                type="button"
                aria-label="清除状态筛选"
                onClick={() => applyFilters({ status: 'all', unreadOnly })}
                className="ml-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            </span>
          )}
          {unreadOnly && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-0.5 text-[var(--color-text)]">
              只看未读
              <button
                type="button"
                aria-label="取消只看未读"
                onClick={() => applyFilters({ status, unreadOnly: false })}
                className="ml-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            </span>
          )}
          <button
            type="button"
            onClick={() => applyFilters({ status: 'all', unreadOnly: false })}
            data-testid="support-inbox-clear-filters"
            className="text-[var(--color-primary)] hover:underline cursor-pointer"
          >
            重置筛选
          </button>
        </div>
      )}
    </>
  )

  const listBody = (
    <>
      {/* Zero-flow-height sticky "有新消息" pill so toggling it never shifts the anchored list */}
      {hasNewActivity && (
        <div className={`sticky ${isRail ? 'top-2' : 'top-16'} z-20 h-0 overflow-visible flex justify-center pointer-events-none`}>
          <button
            type="button"
            onClick={handleScrollToTopNewActivity}
            data-testid="support-inbox-new-pill"
            className="pointer-events-auto mt-1 h-8 inline-flex items-center gap-1.5 rounded-full bg-[var(--color-primary)] text-white shadow-lg px-3.5 text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
            有新消息
          </button>
        </div>
      )}

      {error ? (
        <div className={isRail ? 'p-4' : 'card'}>
          <ErrorState title="加载失败" description={error} onRetry={() => void loadInbox()} />
        </div>
      ) : !activeInbox ? (
        <div
          className={
            isRail
              ? 'divide-y divide-[var(--color-border)]'
              : 'card divide-y divide-[var(--color-border)] p-0 overflow-hidden'
          }
          role="status"
          aria-label="正在加载"
        >
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 px-3.5 py-3 sm:px-4">
              <Skeleton className="w-11 h-11 rounded-xl shrink-0" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-3 w-12" />
                </div>
                <Skeleton className="h-3.5 w-4/5" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <>
          {activeInbox.items.length === 0 ? (
            <div className={isRail ? 'p-4' : 'card'}>
              <EmptyState
                icon={channel === 'pre_sales' ? MessageCircle : Headset}
                spotIcon="empty-support"
                title={hasSearchOrFilter ? '未找到匹配的会话' : channel === 'pre_sales' ? '暂无售前咨询' : '暂无咨询记录'}
                description={
                  hasSearchOrFilter
                    ? '可以尝试更换关键词或清除筛选条件。'
                    : channel === 'pre_sales'
                      ? '在支持售前咨询的商品详情页或店铺页点击「售前咨询」，对话将保存在这里。'
                      : '售前咨询、订单售后与平台工单都会统一汇总在这里。'
                }
              />
            </div>
          ) : (
            <ul
              ref={listRef}
              className={
                isRail
                  ? 'divide-y divide-[var(--color-border)]'
                  : 'card divide-y divide-[var(--color-border)] p-0 overflow-hidden'
              }
              data-testid="support-im-list"
            >
              {activeInbox.items.map((item) => {
                const isMerchantChannel = item.channel === 'pre_sales' || item.channel === 'after_sales'
                const routeKey = normalizeWorkspaceRouteKey(item.routePath)
                const overlay = previewOverlays[routeKey]
                const rowSnapshotStartSeq = activeInbox.rowSnapshotSeqByRoute[routeKey] ?? activeInbox.snapshotStartSeq
                const applied = applyThreadPreviewOverlay(
                  {
                    lastMessage: item.lastMessage,
                    activityAt: item.lastVisibleActivityAt,
                    status: item.status,
                    receptionStatus: item.receptionStatus,
                    closedAt: item.closedAt,
                    graceCloseAt: item.graceCloseAt,
                    readByCounterparty: item.readByCounterparty,
                  },
                  overlay,
                  rowSnapshotStartSeq,
                  currentSessionKey,
                )
                const displayItem: UnifiedInboxItem = applied.hasActiveOverlay
                  ? {
                      ...item,
                      lastMessage: applied.lastMessage,
                      lastVisibleActivityAt: applied.activityAt,
                      status: (applied.status as UnifiedInboxItem['status']) ?? item.status,
                      receptionStatus: applied.receptionStatus ?? item.receptionStatus,
                      closedAt: applied.closedAt !== undefined ? applied.closedAt : item.closedAt,
                      graceCloseAt: applied.graceCloseAt !== undefined ? applied.graceCloseAt : item.graceCloseAt,
                      readByCounterparty: applied.readByCounterparty,
                    }
                  : item
                return (
                  <li key={item.key} data-inbox-key={item.key}>
                    <ImConversationRow
                      to={displayItem.routePath}
                      testId={displayItem.channel === 'pre_sales' ? 'presales-conversation-row' : 'support-ticket-row'}
                      avatarKind={isMerchantChannel ? 'merchant' : 'platform'}
                      avatarName={isMerchantChannel ? (displayItem.merchantName || displayItem.title) : '平台客服'}
                      merchantAvatarUrl={isMerchantChannel ? displayItem.merchantAvatarUrl : null}
                      title={displayItem.title}
                      subtitle={displayItem.subtitle}
                      activityAt={displayItem.lastVisibleActivityAt}
                      statusPrefix={getUnifiedInboxStatusPrefix(displayItem)}
                      preview={resolveUnifiedInboxPreview(displayItem)}
                      unreadCount={displayItem.unreadCount}
                      showReadCue={isMerchantChannel && displayItem.readByCounterparty === true}
                      active={isRail && matchesActiveRoutePath(activeRoutePath, displayItem.routePath)}
                      replace={replaceThreadInRail}
                      linkState={threadNavigationState}
                    />
                  </li>
                )
              })}
            </ul>
          )}

          {loadMoreError && (
            <p className={`mt-3 text-center text-xs text-[var(--color-danger)] ${isRail ? 'px-3' : ''}`} role="alert">
              {loadMoreError}
            </p>
          )}

          {activeInbox.hasMore && activeInbox.nextCursor ? (
            <div className={`flex justify-center ${isRail ? 'py-3' : 'mt-4'}`}>
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadMore()}
                data-testid="support-inbox-load-more"
                className="btn-secondary btn-sm"
              >
                {loadingMore ? '正在加载…' : '加载更多'}
              </button>
            </div>
          ) : pendingReconcileRetryMinPages !== null ? (
            <div className={`flex justify-center ${isRail ? 'py-3' : 'mt-4'}`}>
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void retryFailedReconciliation()}
                data-testid="support-inbox-retry-reconcile"
                className="btn-secondary btn-sm"
              >
                {loadingMore ? '正在重试…' : '重试同步'}
              </button>
            </div>
          ) : null}

          {/* Temporary bottom scroll-compensation spacer allocated only when scrolled to maxScroll and a bottom row jumps above the reading anchor with no further pages to fetch (R4-01). */}
          <div
            ref={bottomSpacerRef}
            aria-hidden="true"
            data-testid="support-inbox-scroll-spacer"
          />
        </>
      )}
    </>
  )

  return (
    <div
      className={
        isRail
          ? 'card !p-0 h-full min-h-0 flex flex-col overflow-hidden'
          : 'fade-in max-w-3xl mx-auto'
      }
      style={isRail ? undefined : { overflowAnchor: 'none' }}
      data-testid="support-page"
    >
      {isRail ? (
        <>
          <div className="shrink-0 px-3 py-3 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
            {headerControls}
          </div>
          <div
            ref={railScrollRef}
            className="relative flex-1 min-h-0 overflow-y-auto overscroll-contain"
            style={{ overflowAnchor: 'none' }}
            data-testid="support-workspace-rail-scroll"
          >
            {listBody}
          </div>
        </>
      ) : (
        <>
          {headerControls}
          {listBody}
        </>
      )}

      {/* P2-08: Keyed by sessionKey so account switches synchronously unmount the previous Radix portal & draft without 190ms exit leakage. */}
      <InboxFilterSheet
        key={`inbox-filter-sheet:${currentSessionKey ?? 'anon'}`}
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        status={status}
        unreadOnly={unreadOnly}
        onApply={applyFilters}
      />
    </div>
  )
}
