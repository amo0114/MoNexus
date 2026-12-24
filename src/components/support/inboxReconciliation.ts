import type {
  InboxChannelFilter,
  InboxStatusFilter,
  UnifiedInboxItem,
  UnifiedInboxResponse,
} from '../../types/support'

export interface ScrollAnchorCandidate {
  key: string
  oldIndex: number
  topOffset: number
}

export interface PendingScrollAnchor {
  candidates: ScrollAnchorCandidate[]
  prevScrollTop: number
}

export function parseInboxChannelParam(searchParams: URLSearchParams): InboxChannelFilter {
  const ch = searchParams.get('channel')
  if (ch === 'all' || ch === 'pre_sales' || ch === 'after_sales' || ch === 'platform') {
    return ch
  }
  // Backwards compatibility with legacy `/support?tab=pre-sales` and `/support?tab=tickets` return links.
  if (searchParams.get('tab') === 'pre-sales') return 'pre_sales'
  return 'all'
}

export function parseInboxStatusParam(searchParams: URLSearchParams): InboxStatusFilter {
  const st = searchParams.get('status')
  if (st === 'all' || st === 'active' || st === 'closed') return st
  return 'all'
}

export function parseInboxUnreadOnlyParam(searchParams: URLSearchParams): boolean {
  return searchParams.get('unreadOnly') === 'true'
}

/**
 * Exact client-side mirror of server sort order `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`.
 * Returns negative if `a` sorts BEFORE (newer/higher than) `b`.
 */
export function compareInboxItemsDesc(
  a: Pick<UnifiedInboxItem, 'lastVisibleActivityAt' | 'sourceType' | 'sourceId'>,
  b: Pick<UnifiedInboxItem, 'lastVisibleActivityAt' | 'sourceType' | 'sourceId'>,
): number {
  const aMs = Date.parse(a.lastVisibleActivityAt)
  const bMs = Date.parse(b.lastVisibleActivityAt)
  if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
    return bMs - aMs
  }
  if (a.sourceType !== b.sourceType) {
    return a.sourceType === 'support' ? -1 : 1
  }
  return b.sourceId - a.sourceId
}

/** Append a cursor-paginated next page with key deduplication while preserving server order. */
export function appendInboxPage(
  prevItems: readonly UnifiedInboxItem[],
  nextPageItems: readonly UnifiedInboxItem[],
): UnifiedInboxItem[] {
  if (nextPageItems.length === 0) return prevItems.slice()
  const seen = new Set(prevItems.map((i) => i.key))
  const out = prevItems.slice()
  for (const item of nextPageItems) {
    if (!seen.has(item.key)) {
      seen.add(item.key)
      out.push(item)
    }
  }
  return out
}

/**
 * Reconcile a fresh page-1 response from a realtime `cs.sync` / background refresh into
 * currently displayed items (including multi-page scroll state):
 * - When only 1 page was loaded (or `fresh.hasMore === false`), `fresh.items` is authoritative.
 * - When multiple pages were loaded AND `fresh.hasMore === true`, keep `fresh.items` at the top,
 *   deduplicate any item that moved into page 1, drop stale page-1 items that disappeared above
 *   `fresh.items`'s tail (e.g. read under `unreadOnly=true` or closed under `status=active`),
 *   and preserve older already-loaded tail items strictly after `fresh.items`'s last item.
 */
export function reconcileInboxRefresh(params: {
  prevItems: readonly UnifiedInboxItem[]
  prevNextCursor: string | null
  prevHasMore: boolean
  prevLoadedPages: number
  /** Preserve already-rendered tail items strictly older than `fresh.items` tail (e.g. multi-page, scrolled-down viewport, or loadMore in flight). */
  preserveTail?: boolean
  fresh: Pick<UnifiedInboxResponse, 'items' | 'nextCursor' | 'hasMore'>
}): {
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  loadedPages: number
} {
  const { prevItems, prevNextCursor, prevHasMore, prevLoadedPages, preserveTail = false, fresh } = params
  if ((!preserveTail && prevLoadedPages <= 1) || !fresh.hasMore || fresh.items.length === 0) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: 1,
    }
  }

  const freshKeys = new Set(fresh.items.map((item) => item.key))
  const freshTail = fresh.items[fresh.items.length - 1]
  const preservedTail: UnifiedInboxItem[] = []
  for (const prev of prevItems) {
    if (freshKeys.has(prev.key)) continue
    // Keep only older rows strictly after the fresh page-1 tail in total order.
    if (compareInboxItemsDesc(prev, freshTail) > 0) {
      preservedTail.push(prev)
    }
  }

  if (preservedTail.length === 0) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: 1,
    }
  }

  return {
    items: [...fresh.items, ...preservedTail],
    nextCursor: prevNextCursor,
    hasMore: prevHasMore,
    loadedPages: prevLoadedPages,
  }
}

/**
 * Pick the best surviving scroll anchor candidate after reconciliation:
 * skips any anchor row that itself jumped upward (e.g. received a new reply and moved to index 0)
 * so the user's reading viewport stays locked to surrounding rows rather than jumping to the top.
 */
export function pickSurvivingScrollAnchor(
  candidates: readonly ScrollAnchorCandidate[],
  nextItems: readonly UnifiedInboxItem[],
): { candidate: ScrollAnchorCandidate; newIndex: number } | null {
  if (candidates.length === 0 || nextItems.length === 0) return null
  const indexByKey = new Map<string, number>()
  nextItems.forEach((item, idx) => indexByKey.set(item.key, idx))

  for (const candidate of candidates) {
    const newIndex = indexByKey.get(candidate.key)
    if (newIndex !== undefined && newIndex >= candidate.oldIndex) {
      return { candidate, newIndex }
    }
  }
  return null
}

/**
 * Determine whether a background refresh surfaced newly arrived or newly active conversations
 * strictly above the user's surviving viewport anchor (avoiding false positives on read-receipt
 * updates, mark-read updates, or unchanged reconnect polls).
 */
export function detectNewActivityAboveAnchor(
  prevItems: readonly UnifiedInboxItem[],
  nextItems: readonly UnifiedInboxItem[],
  survivingAnchorKey: string | null,
): boolean {
  if (nextItems.length === 0) return false
  const prevByKey = new Map<string, { item: UnifiedInboxItem; index: number }>()
  prevItems.forEach((item, index) => prevByKey.set(item.key, { item, index }))

  const stopIndex = survivingAnchorKey !== null
    ? nextItems.findIndex((item) => item.key === survivingAnchorKey)
    : nextItems.length
  const upperBound = stopIndex === -1 ? nextItems.length : stopIndex

  for (let i = 0; i < upperBound; i += 1) {
    const next = nextItems[i]
    const prevEntry = prevByKey.get(next.key)
    if (!prevEntry) {
      // Brand-new conversation appeared above the viewport anchor.
      return true
    }
    const prev = prevEntry.item
    const nextTs = Date.parse(next.lastVisibleActivityAt)
    const prevTs = Date.parse(prev.lastVisibleActivityAt)
    if (!Number.isNaN(nextTs) && !Number.isNaN(prevTs) && nextTs > prevTs) {
      return true
    }
    const nextMsgId = next.lastMessage?.id ?? 0
    const prevMsgId = prev.lastMessage?.id ?? 0
    if (nextMsgId > prevMsgId) {
      return true
    }
    if (next.unreadCount > prev.unreadCount) {
      return true
    }
    // An existing row from at/below the old viewport moved strictly above the anchor.
    if (prevEntry.index > i) {
      return true
    }
  }

  return false
}
