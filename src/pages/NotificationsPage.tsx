import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Bell, BellOff, CheckCheck, Inbox } from 'lucide-react'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import {
  getNotifications,
  markAllAsRead,
  markAsRead,
} from '../api/notifications'
import { getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { broadcastReadInvalidation } from '../realtime/readSyncBroadcast'
import type { Notification, NotificationCategory } from '../types/notification'
import {
  appendUniqueNotifications,
  mergeNotificationFirstPage,
  pruneSupportNotifications,
} from '../utils/notificationMerge'
import {
  groupNotificationsByOrder,
  isBenefitNotification,
  markGroupRead,
  type NotificationGroup,
} from '../utils/notificationGroups'
import {
  DEFAULT_PRESALES_RETURN,
  DEFAULT_TICKET_RETURN,
  isBuyerSupportEntryRoute,
  prepareSupportReturnStateForPush,
  readBrowserHistoryIdx,
} from '../utils/supportReturnNavigation'
import NotificationCard from '../components/NotificationCard'

type FilterTab = 'all' | 'order' | 'support' | 'system'

export default function NotificationsPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const showToast = useAppStore((s) => s.showToast)
  const refreshNotificationUnread = useAppStore((s) => s.refreshNotificationUnread)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const [filter, setFilter] = useState<FilterTab>('all')
  const [items, setItems] = useState<Notification[]>([])
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [workingId, setWorkingId] = useState<number | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  // 'disabled': the deployment has notifications switched off (API 404), which
  // is a product state, not an error worth a red toast.
  const [loadError, setLoadError] = useState<null | 'disabled' | 'failed'>(null)
  const [appendError, setAppendError] = useState<string | null>(null)
  const filterRef = useRef<FilterTab>(filter)
  const itemsFilterRef = useRef<FilterTab>(filter)
  const itemsRef = useRef<Notification[]>(items)
  const loadRequestRef = useRef(0)
  const activeForegroundLoadRef = useRef(0)
  const authoritativeRefreshPendingRef = useRef(false)
  const authoritativePreserveHistoryRef = useRef(false)
  const prunedSupportIdsRef = useRef<Set<number>>(new Set())
  const backgroundRequestRef = useRef(0)
  const backgroundLandedSeqRef = useRef(0)
  const hasPaginationBoundaryRef = useRef(false)
  const mountedRef = useRef(true)
  const navSeqRef = useRef(0)
  const latestLocationKeyRef = useRef(location.key)
  const latestSessionKeyRef = useRef(currentSessionKey)
  itemsRef.current = items
  if (latestLocationKeyRef.current !== location.key || latestSessionKeyRef.current !== currentSessionKey) {
    navSeqRef.current += 1
    latestLocationKeyRef.current = location.key
    latestSessionKeyRef.current = currentSessionKey
  }
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      navSeqRef.current += 1
    }
  }, [])
  useEffect(() => {
    setWorkingId(null)
  }, [location.key, currentSessionKey])
  filterRef.current = filter

  const load = useCallback(async (opts?: { append?: boolean; cursor?: number | null }) => {
    const request = ++loadRequestRef.current
    const requestedFilter = filter
    const append = opts?.append === true
    const bgSeqAtStart = backgroundLandedSeqRef.current
    if (append) {
      setLoadingMore(true)
      setAppendError(null)
    } else {
      activeForegroundLoadRef.current = request
      setLoading(true)
      setAppendError(null)
    }
    try {
      const category: NotificationCategory | undefined =
        filter === 'all' ? undefined : filter
      const data = await getNotifications({
        limit: 20,
        cursor: opts?.cursor ?? undefined,
        category,
      })
      if (request !== loadRequestRef.current || filterRef.current !== requestedFilter) return
      if (append && itemsFilterRef.current !== requestedFilter) return
      if (!append) {
        itemsFilterRef.current = requestedFilter
        authoritativeRefreshPendingRef.current = false
      }
      const realtimeLandedFirst = !append && backgroundLandedSeqRef.current > bgSeqAtStart
      setItems((prev) => {
        if (append) return appendUniqueNotifications(prev, data.notifications)
        // If a realtime first-page refresh already landed after this foreground
        // fetch started, preserve those newer realtime notifications at the top
        // instead of overwriting them with an older first-page snapshot.
        if (realtimeLandedFirst) {
          return mergeNotificationFirstPage(prev, data.notifications)
        }
        return data.notifications
      })
      if (!realtimeLandedFirst || !hasPaginationBoundaryRef.current) {
        setNextCursor(data.nextCursor)
        setHasMore(data.hasMore)
        hasPaginationBoundaryRef.current = true
      }
      setLoadError(null)
    } catch (err) {
      if (request === loadRequestRef.current && filterRef.current === requestedFilter) {
        const disabled = (err as { response?: { status?: number } })?.response?.status === 404
        if (append) {
          const message = getApiErrorMessage(err, '加载更多消息失败，请重试')
          setAppendError(message)
          showToast(message, 'error')
        } else if (backgroundLandedSeqRef.current === bgSeqAtStart) {
          // Only show a full-list error if a newer realtime first-page refresh has
          // not already succeeded for this filter.
          setLoadError(disabled ? 'disabled' : 'failed')
        }
      }
    } finally {
      if (activeForegroundLoadRef.current === request) activeForegroundLoadRef.current = 0
      if (request === loadRequestRef.current) { setLoading(false); setLoadingMore(false) }
    }
  }, [filter, showToast])

  useEffect(() => {
    void load()
  }, [load])

  // Multi-CS P1 (R2-P1-02): authority/claim/policy changes must synchronously drop cached
  // support rows, invalidate all earlier in-flight list/append requests, and never union-merge
  // revoked support rows back into state. On `all.visible` with `filter === 'all'`, preserve
  // already-paginated non-support history & cursor (SPEC-NOTIFY-RT-001 T-FE-003) while still
  // pruning all cached support rows and discarding stale in-flight initial/append loads.
  const reloadAuthoritativeSupportAccess = useCallback(async (opts?: { preserveNonSupportHistory?: boolean }) => {
    const requestedFilter = filterRef.current
    const preserveNonSupportHistory = opts?.preserveNonSupportHistory === true && requestedFilter === 'all'
    void refreshNotificationUnread({ force: true })
    if (requestedFilter !== 'all' && requestedFilter !== 'support') {
      return
    }
    // Invalidate both foreground (including load-more append) and earlier background requests.
    loadRequestRef.current += 1
    activeForegroundLoadRef.current = 0
    authoritativeRefreshPendingRef.current = true
    authoritativePreserveHistoryRef.current = preserveNonSupportHistory
    const request = ++backgroundRequestRef.current
    backgroundLandedSeqRef.current += 1
    setLoadingMore(false)
    for (const item of itemsRef.current) {
      if (item.category === 'support') {
        prunedSupportIdsRef.current.add(item.id)
      }
    }
    setItems((prev) => pruneSupportNotifications(prev))
    try {
      const category: NotificationCategory | undefined = requestedFilter === 'all' ? undefined : requestedFilter
      const data = await getNotifications({ limit: 20, category })
      if (
        !mountedRef.current
        || request !== backgroundRequestRef.current
        || filterRef.current !== requestedFilter
        || itemsFilterRef.current !== requestedFilter
      ) {
        return
      }
      authoritativeRefreshPendingRef.current = false
      authoritativePreserveHistoryRef.current = false
      const minFirstPageId = data.notifications.reduce(
        (min, n) => (n.id < min ? n.id : min),
        Number.POSITIVE_INFINITY,
      )
      const firstPageCutoff = data.nextCursor ?? minFirstPageId
      const prunedSupportBeyondFirstPage = [...prunedSupportIdsRef.current].some((id) => id < firstPageCutoff)
      prunedSupportIdsRef.current.clear()
      backgroundLandedSeqRef.current += 1
      if (preserveNonSupportHistory) {
        setItems((prev) => mergeNotificationFirstPage(data.notifications, pruneSupportNotifications(prev)))
        // Preserve non-support pagination boundary when no support rows were pruned beyond page 1;
        // if a page-2+ support notification was pruned, rewind cursor to fresh page 1's boundary so
        // still-authorized historical support notifications remain reachable via "加载更多" (deduped by id).
        if (!hasPaginationBoundaryRef.current || prunedSupportBeyondFirstPage) {
          setNextCursor(data.nextCursor)
          setHasMore(data.hasMore)
          hasPaginationBoundaryRef.current = true
        }
      } else {
        setItems(data.notifications)
        setNextCursor(data.nextCursor)
        setHasMore(data.hasMore)
        hasPaginationBoundaryRef.current = true
      }
      setLoadError(null)
      setLoading(false)
    } catch (err) {
      // Cached support rows stay pruned so revoked items never linger; always end loading
      // and surface retryable failure state if the latest authoritative refresh fails (P2-01).
      if (
        mountedRef.current
        && request === backgroundRequestRef.current
        && filterRef.current === requestedFilter
        && itemsFilterRef.current === requestedFilter
      ) {
        const disabled = (err as { response?: { status?: number } })?.response?.status === 404
        setLoading(false)
        if (!hasPaginationBoundaryRef.current) {
          setLoadError(disabled ? 'disabled' : 'failed')
        } else {
          showToast(getApiErrorMessage(err, '同步最新消息失败，请稍后重试'), 'error')
        }
      }
    }
  }, [refreshNotificationUnread, showToast])

  // SPEC-NOTIFY-RT-001 (T-FE-003): realtime notifications reload the current
  // filter's first page in the background — keep existing content, no skeleton,
  // and never corrupt pagination (dedupe by id, no append to history).
  // If an authoritative support-access refresh is still pending on 'all'/'support',
  // preserve authoritative replacement semantics & error/loading termination.
  const reloadFirstPageBackground = useCallback(async () => {
    const requestedFilter = filterRef.current
    if (
      authoritativeRefreshPendingRef.current
      && (requestedFilter === 'all' || requestedFilter === 'support')
    ) {
      await reloadAuthoritativeSupportAccess({
        preserveNonSupportHistory: authoritativePreserveHistoryRef.current,
      })
      return
    }
    const request = ++backgroundRequestRef.current
    try {
      const category: NotificationCategory | undefined = requestedFilter === 'all' ? undefined : requestedFilter
      const data = await getNotifications({ limit: 20, category })
      if (request !== backgroundRequestRef.current
        || filterRef.current !== requestedFilter
        || itemsFilterRef.current !== requestedFilter) return
      backgroundLandedSeqRef.current += 1
      setItems((prev) => mergeNotificationFirstPage(data.notifications, prev))
      // If realtime landed the initial page for this filter before any foreground
      // fetch settled, adopt its pagination cursor so "加载更多" remains reachable;
      // once a boundary exists, never move the user's pagination cursor.
      if (!hasPaginationBoundaryRef.current) {
        setNextCursor(data.nextCursor)
        setHasMore(data.hasMore)
        hasPaginationBoundaryRef.current = true
      }
      setLoadError(null)
      setLoading(false)
      void refreshNotificationUnread()
    } catch (err) {
      // If no live foreground load remains to terminate loading (e.g. superseded earlier),
      // end loading and surface retryable failure state rather than leaving a permanent skeleton.
      if (
        mountedRef.current
        && request === backgroundRequestRef.current
        && filterRef.current === requestedFilter
        && itemsFilterRef.current === requestedFilter
        && activeForegroundLoadRef.current !== loadRequestRef.current
      ) {
        setLoading(false)
        if (!hasPaginationBoundaryRef.current) {
          const disabled = (err as { response?: { status?: number } })?.response?.status === 404
          setLoadError(disabled ? 'disabled' : 'failed')
        }
      }
    }
  }, [refreshNotificationUnread, reloadAuthoritativeSupportAccess])

  const handleAllVisibleInvalidation = useCallback(() => {
    const activeFilter = filterRef.current
    // Always run authoritative support pruning on 'all'/'support' even when initial load is still in flight
    // with empty items (so a late pre-revocation initial load can never merge revoked support rows back in),
    // while preserving non-support paginated history & cursor on 'all' (SPEC-NOTIFY-RT-001 T-FE-003).
    if (activeFilter === 'all' || activeFilter === 'support') {
      void reloadAuthoritativeSupportAccess({ preserveNonSupportHistory: activeFilter === 'all' })
      return
    }
    void reloadFirstPageBackground()
  }, [reloadAuthoritativeSupportAccess, reloadFirstPageBackground])

  useNotificationInvalidation('notifications', reloadFirstPageBackground)
  useNotificationInvalidation('notifications.cs_access', reloadAuthoritativeSupportAccess)
  useNotificationInvalidation('all.visible', handleAllVisibleInvalidation)

  function changeFilter(next: FilterTab) {
    if (next === filter) return
    // Invalidate both request classes before React commits the new render, so
    // an old response cannot briefly write under the new tab. The empty list is
    // also the new filter's merge base if a realtime refresh wins the race with
    // the ordinary first-page load.
    loadRequestRef.current += 1
    activeForegroundLoadRef.current = 0
    authoritativeRefreshPendingRef.current = false
    authoritativePreserveHistoryRef.current = false
    prunedSupportIdsRef.current.clear()
    backgroundRequestRef.current += 1
    backgroundLandedSeqRef.current += 1
    hasPaginationBoundaryRef.current = false
    filterRef.current = next
    itemsFilterRef.current = next
    setItems([])
    setNextCursor(null)
    setHasMore(false)
    setLoading(true)
    setLoadingMore(false)
    setAppendError(null)
    setFilter(next)
  }

  function navigateToNotificationDeeplink(
    deeplink: string,
    origin: { pathname: string; search: string; sessionKey: string | null; idx: number | null },
  ) {
    if (isBuyerSupportEntryRoute(deeplink)) {
      const returnState = prepareSupportReturnStateForPush({
        location: { pathname: origin.pathname, search: origin.search },
        currentSessionKey: origin.sessionKey,
        allowHistoryBack: true,
        defaultSupportLabel: deeplink.startsWith('/pre-sales')
          ? DEFAULT_PRESALES_RETURN.returnLabel
          : DEFAULT_TICKET_RETURN.returnLabel,
        capturedOriginIdx: origin.idx,
      })
      navigate(deeplink, returnState ? { state: returnState } : undefined)
      return
    }
    navigate(deeplink)
  }

  async function handleMarkRead(group: NotificationGroup) {
    const item = group.latest
    const reqSeq = ++navSeqRef.current
    const originSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const originLocationKey = location.key
    const originPathname = location.pathname
    const originSearch = location.search
    const originIdx = readBrowserHistoryIdx()
    const stillOwnsReadSync = () =>
      getAuthSessionScopeKey(useAuthStore.getState()) === originSessionKey
    const stillOwnsNavigation = () =>
      mountedRef.current
      && navSeqRef.current === reqSeq
      && latestLocationKeyRef.current === originLocationKey
      && stillOwnsReadSync()
      && readBrowserHistoryIdx() === originIdx

    if (group.unreadIds.length === 0) {
      navigateToNotificationDeeplink(item.deeplink, {
        pathname: originPathname,
        search: originSearch,
        sessionKey: originSessionKey,
        idx: originIdx,
      })
      return
    }
    setWorkingId(item.id)
    try {
      // Opening the order card reads every update of that order it summarises.
      await Promise.all(group.unreadIds.map((id) => markAsRead(id)))
      // P1-03: Always sync unread count & cross-tab broadcast within the same auth session
      // once the server confirms markAsRead, even if navigation was superseded or unmounted.
      if (!stillOwnsReadSync()) return
      if (mountedRef.current) {
        setItems((prev) => markGroupRead(prev, group.unreadIds))
      }
      void refreshNotificationUnread()
      // PR-5：提示同浏览器其他 Tab 刷新未读数（实时关闭时的兜底通道）。
      broadcastReadInvalidation()
      if (!stillOwnsNavigation()) return
      navigateToNotificationDeeplink(item.deeplink, {
        pathname: originPathname,
        search: originSearch,
        sessionKey: originSessionKey,
        idx: originIdx,
      })
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 404 && item.category === 'support') {
        void reloadAuthoritativeSupportAccess()
      }
      if (stillOwnsNavigation()) {
        showToast(getApiErrorMessage(err, '标记已读失败'), 'error')
      }
    } finally {
      if (mountedRef.current) {
        setWorkingId((current) => (current === item.id && navSeqRef.current === reqSeq ? null : current))
      }
    }
  }

  async function handleQuickMarkRead(group: NotificationGroup) {
    if (group.unreadIds.length === 0) return
    const item = group.latest
    const originSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    setWorkingId(item.id)
    try {
      await Promise.all(group.unreadIds.map((id) => markAsRead(id)))
      if (getAuthSessionScopeKey(useAuthStore.getState()) !== originSessionKey) return
      if (mountedRef.current) {
        setItems((prev) => markGroupRead(prev, group.unreadIds))
      }
      void refreshNotificationUnread()
      broadcastReadInvalidation()
    } catch (err) {
      if (getAuthSessionScopeKey(useAuthStore.getState()) === originSessionKey && mountedRef.current) {
        showToast(getApiErrorMessage(err, '标记已读失败'), 'error')
      }
    } finally {
      if (mountedRef.current) {
        setWorkingId((current) => (current === item.id ? null : current))
      }
    }
  }

  async function handleMarkAll() {
    setMarkingAll(true)
    try {
      await markAllAsRead()
      setItems((prev) => prev.map((n) => (
        n.status === 'unread'
          ? { ...n, status: 'read', readAt: new Date().toISOString() }
          : n
      )))
      void refreshNotificationUnread()
      // PR-5：提示同浏览器其他 Tab 刷新未读数（实时关闭时的兜底通道）。
      broadcastReadInvalidation()
      showToast('已全部标为已读')
    } catch (err) {
      showToast(getApiErrorMessage(err, '操作失败'), 'error')
    } finally {
      setMarkingAll(false)
    }
  }

  const tabs: { id: FilterTab; label: string }[] = [
    { id: 'all', label: '全部' },
    { id: 'order', label: '订单' },
    { id: 'support', label: '客服与工单' },
    { id: 'system', label: '系统' },
  ]

  return (
    <div className="fade-in max-w-3xl mx-auto" data-testid="notifications-page">
      <div className="flex items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-2">
          <Bell className="w-5 h-5 text-[var(--color-primary)]" />
          <h1 className="text-lg font-semibold text-[var(--color-text)]">消息中心</h1>
        </div>
        <button
          type="button"
          onClick={() => void handleMarkAll()}
          disabled={markingAll || items.every((n) => n.status !== 'unread')}
          className="btn-secondary btn-sm text-xs inline-flex items-center gap-1 disabled:opacity-50"
          data-testid="notifications-mark-all"
        >
          <CheckCheck className="w-3.5 h-3.5" />
          {markingAll ? '处理中…' : '全部已读'}
        </button>
      </div>

      <div className="flex gap-2 mb-4" role="tablist" aria-label="消息分类">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            onClick={() => changeFilter(tab.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
              filter === tab.id
                ? 'bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]'
                : 'bg-[var(--color-surface)] text-[var(--color-text-muted)] border-[var(--color-border)]'
            }`}
            data-testid={`notifications-tab-${tab.id}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <ul className="space-y-3" role="status" aria-label="加载中">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="rounded-xl border border-[var(--color-border)] p-4 space-y-2.5">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-3 w-24" />
            </li>
          ))}
        </ul>
      ) : loadError === 'disabled' ? (
        <EmptyState icon={BellOff} spotIcon="empty-notifications" title="消息通知暂未开启" description="平台开启后，订单与系统消息会出现在这里" />
      ) : loadError === 'failed' ? (
        <ErrorState title="消息加载失败" description="请检查网络后重试" onRetry={() => void load()} testId="notifications-error" />
      ) : items.length === 0 ? (
        <div data-testid="notifications-empty">
          <EmptyState icon={Inbox} spotIcon="empty-notifications" title="暂无消息" description="订单进度与系统通知会第一时间出现在这里" />
        </div>
      ) : (
        <ul
          className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden divide-y divide-[var(--color-border)]"
          data-testid="notifications-list"
        >
          {groupNotificationsByOrder(items).map((group) => (
            <li key={group.key} className={isBenefitNotification(group.latest) ? 'p-3' : undefined}>
              <NotificationCard
                group={group}
                variant={isBenefitNotification(group.latest) ? 'pinned-benefit' : 'stream'}
                onOpen={(selected) => void handleMarkRead(selected)}
                onQuickMarkRead={(selected) => void handleQuickMarkRead(selected)}
                disabled={workingId === group.latest.id}
                testId={`notification-item-${group.latest.id}`}
              />
            </li>
          ))}
        </ul>
      )}

      {hasMore && (
        <div className="mt-4 flex flex-col items-center gap-2">
          {appendError && (
            <p role="alert" data-testid="notifications-append-error" className="text-xs text-[var(--color-danger)]">
              {appendError}
            </p>
          )}
          <button
            type="button"
            onClick={() => void load({ append: true, cursor: nextCursor })}
            disabled={loadingMore}
            className="btn-secondary btn-sm"
            data-testid="notifications-load-more"
          >
            {loadingMore ? '加载中…' : appendError ? '重试加载更多' : '加载更多'}
          </button>
        </div>
      )}
    </div>
  )
}
