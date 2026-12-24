import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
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
import { listSupportInbox } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useCsDegradedPolling } from '../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import ImConversationRow from '../components/support/ImConversationRow'
import InboxFilterSheet from '../components/support/InboxFilterSheet'
import {
  formatUnreadBadge,
  getUnifiedInboxStatusPrefix,
  resolveUnifiedInboxPreview,
} from '../components/support/imListFormatters'
import {
  appendInboxPage,
  detectNewActivityAboveAnchor,
  parseInboxChannelParam,
  parseInboxStatusParam,
  parseInboxUnreadOnlyParam,
  pickSurvivingScrollAnchor,
  reconcileInboxRefresh,
  type PendingScrollAnchor,
  type ScrollAnchorCandidate,
} from '../components/support/inboxReconciliation'
import type {
  InboxChannelFilter,
  InboxStatusFilter,
  UnifiedInboxItem,
} from '../types/support'

const PAGE_LIMIT = 20
const SEARCH_DEBOUNCE_MS = 250
const TOP_SCROLL_THRESHOLD_PX = 48

interface ScopedInboxState {
  sessionKey: string | null
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  loadedPages: number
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

export default function SupportPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [channel, setChannel] = useState<InboxChannelFilter>(() => parseInboxChannelParam(searchParams))
  const [status, setStatus] = useState<InboxStatusFilter>(() => parseInboxStatusParam(searchParams))
  const [unreadOnly, setUnreadOnly] = useState<boolean>(() => parseInboxUnreadOnlyParam(searchParams))
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const unreadSummary = useAppStore((s) => s.supportUnreadSummary)
  const syncSupportUnreadSummary = useAppStore((s) => s.syncSupportUnreadSummary)

  const [searchInputState, setSearchInputState] = useState<{ sessionKey: string | null; value: string }>(() => ({
    sessionKey: currentSessionKey,
    value: searchParams.get('q') ?? '',
  }))
  const [debouncedQueryState, setDebouncedQueryState] = useState<{ sessionKey: string | null; value: string }>(() => ({
    sessionKey: currentSessionKey,
    value: (searchParams.get('q') ?? '').trim(),
  }))
  const [filterSheetState, setFilterSheetState] = useState<{ sessionKey: string | null; open: boolean }>({
    sessionKey: currentSessionKey,
    open: false,
  })

  const [inboxState, setInboxState] = useState<ScopedInboxState | null>(null)
  const [errorState, setErrorState] = useState<{ sessionKey: string | null; message: string } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [newActivityState, setNewActivityState] = useState<{ sessionKey: string | null; visible: boolean }>({
    sessionKey: currentSessionKey,
    visible: false,
  })

  // Monotonic query generation invalidated on filter/channel/search/account change;
  // background refresh carries its own sub-generation so foreground loads win cleanly.
  const queryGenRef = useRef(0)
  const refreshSeqRef = useRef(0)
  const loadMoreInFlightRef = useRef(false)
  const inboxStateRef = useRef<ScopedInboxState | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const pendingAnchorRef = useRef<PendingScrollAnchor | null>(null)
  const prevSessionKeyRef = useRef<string | null>(currentSessionKey)

  // P0-15 / P1-01: render-time session gates ensure even the very first React commit
  // after an account switch renders zero prior-account titles, previews, search input, filter drawer, or banners.
  const activeInbox = inboxState && inboxState.sessionKey === currentSessionKey ? inboxState : null
  const error = errorState && errorState.sessionKey === currentSessionKey ? errorState.message : null
  const searchInput = searchInputState.sessionKey === currentSessionKey ? searchInputState.value : ''
  const debouncedQuery = debouncedQueryState.sessionKey === currentSessionKey ? debouncedQueryState.value : ''
  const filterSheetOpen = filterSheetState.sessionKey === currentSessionKey ? filterSheetState.open : false
  const hasNewActivity = newActivityState.sessionKey === currentSessionKey ? newActivityState.visible : false
  inboxStateRef.current = activeInbox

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

  // Keep channel/status/unreadOnly synchronized when user navigates via external links or Back/Forward.
  const searchParamsString = searchParams.toString()
  useEffect(() => {
    const sp = new URLSearchParams(searchParamsString)
    const nextChannel = parseInboxChannelParam(sp)
    const nextStatus = parseInboxStatusParam(sp)
    const nextUnread = parseInboxUnreadOnlyParam(sp)
    setChannel((prev) => (prev === nextChannel ? prev : nextChannel))
    setStatus((prev) => (prev === nextStatus ? prev : nextStatus))
    setUnreadOnly((prev) => (prev === nextUnread ? prev : nextUnread))
  }, [searchParamsString])

  // Debounce search input cleanly; stripping NUL prevents invalid backend queries.
  useEffect(() => {
    const normalized = searchInput.replace(/\u0000/g, '').trim()
    if (normalized === debouncedQuery) return
    const timer = window.setTimeout(() => {
      setDebouncedQuery(normalized)
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput, debouncedQuery, setDebouncedQuery])

  // P0-15: synchronous wipe on account switch.
  useEffect(() => {
    if (prevSessionKeyRef.current === currentSessionKey) return
    prevSessionKeyRef.current = currentSessionKey
    queryGenRef.current += 1
    refreshSeqRef.current += 1
    loadMoreInFlightRef.current = false
    pendingAnchorRef.current = null
    setInboxState(null)
    setErrorState(null)
    setLoadingMore(false)
    setLoadMoreError(null)
    setNewActivityState({ sessionKey: currentSessionKey, visible: false })
    setFilterSheetState({ sessionKey: currentSessionKey, open: false })
    setSearchInputState({ sessionKey: currentSessionKey, value: '' })
    setDebouncedQueryState({ sessionKey: currentSessionKey, value: '' })
  }, [currentSessionKey])

  // Capture visible rows right before committing a background refresh while scrolled down.
  const captureVisibleAnchors = useCallback((currentItems: readonly UnifiedInboxItem[]): PendingScrollAnchor | null => {
    const scrollTop = getWindowScrollTop()
    if (scrollTop <= TOP_SCROLL_THRESHOLD_PX) return null
    const listEl = listRef.current
    if (!listEl || currentItems.length === 0) return null

    const indexByKey = new Map<string, number>()
    currentItems.forEach((item, idx) => indexByKey.set(item.key, idx))

    const rowEls = listEl.querySelectorAll<HTMLElement>('[data-inbox-key]')
    const candidates: ScrollAnchorCandidate[] = []
    for (const el of rowEls) {
      const rect = el.getBoundingClientRect()
      if (rect.bottom > 0 && rect.height > 0) {
        const key = el.dataset.inboxKey
        if (!key) continue
        const oldIndex = indexByKey.get(key)
        if (oldIndex === undefined) continue
        candidates.push({ key, oldIndex, topOffset: rect.top })
        if (candidates.length >= 4) break
      }
    }
    if (candidates.length === 0) return null
    return { candidates, prevScrollTop: scrollTop }
  }, [])

  // Restore exact pixel scroll position synchronously BEFORE browser paint whenever a background
  // refresh shifts rows above the user's reading viewport.
  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current
    if (!pending) return
    pendingAnchorRef.current = null

    const listEl = listRef.current
    const currentItems = activeInbox?.items
    if (!listEl || !currentItems || currentItems.length === 0) return

    const picked = pickSurvivingScrollAnchor(pending.candidates, currentItems)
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
    if (Math.abs(delta) >= 0.5 && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      const nextTop = Math.max(0, getWindowScrollTop() + delta)
      window.scrollTo({ top: nextTop, behavior: 'auto' })
    }
  }, [activeInbox])

  // Auto-dismiss "有新消息" pill once the buyer scrolls back to the top.
  useEffect(() => {
    if (!hasNewActivity || typeof window === 'undefined') return
    const handleScroll = () => {
      if (getWindowScrollTop() <= TOP_SCROLL_THRESHOLD_PX) {
        setHasNewActivity(false)
      }
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [hasNewActivity, setHasNewActivity])

  const loadInbox = useCallback(async (opts?: { background?: boolean }) => {
    const background = opts?.background === true
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    let reqGen: number
    if (background) {
      reqGen = queryGenRef.current
    } else {
      reqGen = ++queryGenRef.current
      loadMoreInFlightRef.current = false
      pendingAnchorRef.current = null
      setLoadingMore(false)
      setLoadMoreError(null)
      setHasNewActivity(false)
      setErrorState((prev) => (prev?.sessionKey === reqSessionKey ? null : prev))
    }
    const reqSeq = ++refreshSeqRef.current

    try {
      const next = await listSupportInbox({
        channel,
        status,
        unreadOnly,
        q: debouncedQuery || undefined,
        limit: PAGE_LIMIT,
      })
      if (
        reqGen !== queryGenRef.current
        || reqSeq !== refreshSeqRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }

      syncSupportUnreadSummary(next.unreadSummary, reqSessionKey)
      setErrorState(null)

      if (background && inboxStateRef.current && inboxStateRef.current.sessionKey === reqSessionKey) {
        const prev = inboxStateRef.current
        const anchorSnapshot = captureVisibleAnchors(prev.items)
        const reconciled = reconcileInboxRefresh({
          prevItems: prev.items,
          prevNextCursor: prev.nextCursor,
          prevHasMore: prev.hasMore,
          prevLoadedPages: prev.loadedPages,
          preserveTail: prev.loadedPages > 1 || loadMoreInFlightRef.current || anchorSnapshot !== null,
          fresh: next,
        })

        if (anchorSnapshot) {
          const picked = pickSurvivingScrollAnchor(anchorSnapshot.candidates, reconciled.items)
          const anchorKey = picked?.candidate.key ?? anchorSnapshot.candidates[0]?.key ?? null
          if (detectNewActivityAboveAnchor(prev.items, reconciled.items, anchorKey)) {
            setHasNewActivity(true)
          }
          pendingAnchorRef.current = anchorSnapshot
        }

        setInboxState({
          sessionKey: reqSessionKey,
          items: reconciled.items,
          nextCursor: reconciled.nextCursor,
          hasMore: reconciled.hasMore,
          loadedPages: reconciled.loadedPages,
        })
      } else {
        setInboxState({
          sessionKey: reqSessionKey,
          items: next.items,
          nextCursor: next.nextCursor,
          hasMore: next.hasMore,
          loadedPages: 1,
        })
      }
    } catch (err) {
      if (
        reqGen !== queryGenRef.current
        || reqSeq !== refreshSeqRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
        pendingAnchorRef.current = null
        setInboxState(null)
        setHasNewActivity(false)
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '无权查看客服消息列表') })
        return
      }
      if (!background) {
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '列表加载失败') })
      }
    }
  }, [channel, status, unreadOnly, debouncedQuery, captureVisibleAnchors, setHasNewActivity, syncSupportUnreadSummary])

  const loadMore = useCallback(async () => {
    const current = inboxStateRef.current
    if (!current || !current.hasMore || !current.nextCursor || loadMoreInFlightRef.current) return
    const reqGen = queryGenRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (current.sessionKey !== reqSessionKey) return

    loadMoreInFlightRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)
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
        reqGen !== queryGenRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      syncSupportUnreadSummary(next.unreadSummary, reqSessionKey)
      setInboxState((prev) => {
        if (!prev || prev.sessionKey !== reqSessionKey || !prev.hasMore) return prev
        return {
          sessionKey: reqSessionKey,
          items: appendInboxPage(prev.items, next.items),
          nextCursor: next.nextCursor,
          hasMore: next.hasMore,
          loadedPages: prev.loadedPages + 1,
        }
      })
    } catch (err) {
      if (
        reqGen !== queryGenRef.current
        || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey
      ) {
        return
      }
      const httpStatus = (err as { response?: { status?: number } })?.response?.status
      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
        setInboxState(null)
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '无权查看客服消息列表') })
        return
      }
      setLoadMoreError(getApiErrorMessage(err, '加载更多失败，请重试'))
    } finally {
      loadMoreInFlightRef.current = false
      setLoadingMore(false)
    }
  }, [channel, status, unreadOnly, debouncedQuery, syncSupportUnreadSummary])

  const handleBuyerSync = useCallback(() => {
    void loadInbox({ background: true })
  }, [loadInbox])

  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)
  useCsDegradedPolling({ enabled: true, onPoll: handleBuyerSync })

  useEffect(() => {
    void loadInbox()
    return () => {
      queryGenRef.current += 1
      refreshSeqRef.current += 1
    }
  }, [loadInbox, currentSessionKey])

  const updateUrlParams = useCallback((next: {
    channel?: InboxChannelFilter
    status?: InboxStatusFilter
    unreadOnly?: boolean
  }) => {
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev)
      sp.delete('tab')
      const resolvedChannel = next.channel ?? channel
      const resolvedStatus = next.status ?? status
      const resolvedUnread = next.unreadOnly ?? unreadOnly
      if (resolvedChannel === 'all') sp.delete('channel')
      else sp.set('channel', resolvedChannel)
      if (resolvedStatus === 'all') sp.delete('status')
      else sp.set('status', resolvedStatus)
      if (resolvedUnread) sp.set('unreadOnly', 'true')
      else sp.delete('unreadOnly')
      return sp
    }, { replace: true })
  }, [channel, status, unreadOnly, setSearchParams])

  const switchChannel = (nextChannel: InboxChannelFilter) => {
    if (nextChannel === channel) return
    setChannel(nextChannel)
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
      setInboxState(null)
      setErrorState(null)
      setHasNewActivity(false)
    }
    updateUrlParams({ status: next.status, unreadOnly: next.unreadOnly })
  }

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const normalized = searchInput.replace(/\u0000/g, '').trim()
    setDebouncedQuery(normalized)
  }

  const handleClearSearch = () => {
    setSearchInput('')
    setDebouncedQuery('')
  }

  const handleScrollToTopNewActivity = () => {
    setHasNewActivity(false)
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    }
  }

  const activeFilterCount = (status !== 'all' ? 1 : 0) + (unreadOnly ? 1 : 0)
  const hasSearchOrFilter = activeFilterCount > 0 || debouncedQuery.length > 0

  const channelUnreadCount = (value: InboxChannelFilter): number => {
    if (value === 'all') return unreadSummary.totalUnread
    if (value === 'pre_sales') return unreadSummary.preSalesUnread
    if (value === 'after_sales') return unreadSummary.afterSalesUnread
    return unreadSummary.platformTicketUnread
  }

  return (
    <div className="fade-in max-w-3xl mx-auto" data-testid="support-page">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />客服消息
        </h1>
        <Link to="/support/new" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5">
          <Plus className="w-4 h-4" aria-hidden="true" />联系平台
        </Link>
      </div>

      {/* Unified channel pills: 全部 / 售前 / 售后 / 平台 */}
      <div className="flex flex-wrap gap-2 mb-3" role="tablist" aria-label="客服消息频道">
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
              className={
                selected
                  ? 'btn-primary btn-sm inline-flex items-center gap-1.5'
                  : 'btn-secondary btn-sm inline-flex items-center gap-1.5'
              }
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              {tab.label}
              {badge && (
                <span
                  className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white tabular-nums"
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
      <div className="flex items-center gap-2 mb-3">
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
            placeholder="搜索店铺、商品、订单号、工单号或主题"
            aria-label="搜索客服消息"
            data-testid="support-inbox-search"
            className="input w-full pl-9 pr-9 text-sm"
          />
          {searchInput.length > 0 && (
            <button
              type="button"
              onClick={handleClearSearch}
              aria-label="清除搜索"
              data-testid="support-inbox-search-clear"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-border)] transition-colors cursor-pointer"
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
          className={`btn-sm inline-flex items-center gap-1.5 shrink-0 ${
            activeFilterCount > 0 ? 'btn-primary' : 'btn-secondary'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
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
        <div className="flex flex-wrap items-center gap-2 mb-3 text-xs" data-testid="support-inbox-active-filters">
          {status !== 'all' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[var(--color-text)]">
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
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[var(--color-text)]">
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

      {/* Zero-flow-height sticky "有新消息" pill so toggling it never shifts the anchored list */}
      {hasNewActivity && (
        <div className="sticky top-16 z-20 h-0 overflow-visible flex justify-center pointer-events-none">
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
        <div className="card">
          <ErrorState title="加载失败" description={error} onRetry={() => void loadInbox()} />
        </div>
      ) : !activeInbox ? (
        <div className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden" role="status" aria-label="正在加载">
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
      ) : activeInbox.items.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={channel === 'pre_sales' ? MessageCircle : Headset}
            spotIcon="empty-support"
            title={hasSearchOrFilter ? '未找到匹配的会话' : channel === 'pre_sales' ? '暂无售前咨询' : '暂无客服消息'}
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
        <>
          <ul
            ref={listRef}
            className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden"
            data-testid="support-im-list"
          >
            {activeInbox.items.map((item) => {
              const isMerchantChannel = item.channel === 'pre_sales' || item.channel === 'after_sales'
              return (
                <li key={item.key} data-inbox-key={item.key}>
                  <ImConversationRow
                    to={item.routePath}
                    testId={item.channel === 'pre_sales' ? 'presales-conversation-row' : 'support-ticket-row'}
                    avatarKind={isMerchantChannel ? 'merchant' : 'platform'}
                    avatarName={isMerchantChannel ? (item.merchantName || item.title) : '平台客服'}
                    merchantAvatarUrl={isMerchantChannel ? item.merchantAvatarUrl : null}
                    title={item.title}
                    subtitle={item.subtitle}
                    activityAt={item.lastVisibleActivityAt}
                    statusPrefix={getUnifiedInboxStatusPrefix(item)}
                    preview={resolveUnifiedInboxPreview(item)}
                    unreadCount={item.unreadCount}
                    showReadCue={isMerchantChannel && item.readByCounterparty === true}
                  />
                </li>
              )
            })}
          </ul>

          {loadMoreError && (
            <p className="mt-3 text-center text-xs text-[var(--color-danger)]" role="alert">
              {loadMoreError}
            </p>
          )}

          {activeInbox.hasMore && activeInbox.nextCursor && (
            <div className="mt-4 flex justify-center">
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
          )}
        </>
      )}

      <InboxFilterSheet
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        status={status}
        unreadOnly={unreadOnly}
        onApply={applyFilters}
      />
    </div>
  )
}
