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
  prevItems: readonly UnifiedInboxItem[]
  prevScrollTop: number
}

export function normalizeInboxSearchQuery(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw.replace(/\u0000/g, '').trim()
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

export function parseInboxSearchParam(searchParams: URLSearchParams): string {
  return normalizeInboxSearchQuery(searchParams.get('q'))
}

export function buildInboxQueryKey(params: {
  channel: InboxChannelFilter
  status: InboxStatusFilter
  unreadOnly: boolean
  q: string
}): string {
  return JSON.stringify({
    channel: params.channel,
    status: params.status,
    unreadOnly: params.unreadOnly,
    q: normalizeInboxSearchQuery(params.q),
  })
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
 * Returns `true` when `freshItems` is continuous with `prevItems` (zero unreachable gap between
 * the tail of `freshItems` and the head of `prevItems`).
 *
 * Discontinuity occurs when more than one full page of brand-new/newly-bumped conversations
 * arrived above `prevItems[0]` so `freshItems[last]` is still strictly newer than `prevItems[0]`
 * with zero key overlap — stitching `prevItems` directly after `freshItems` in that case would
 * permanently skip every conversation sitting in the gap.
 */
export function isFreshRangeContinuousWithPrev(
  freshItems: readonly UnifiedInboxItem[],
  freshHasMore: boolean,
  prevItems: readonly UnifiedInboxItem[],
): boolean {
  if (!freshHasMore || freshItems.length === 0 || prevItems.length === 0) {
    return true
  }
  const prevByKey = new Map<string, UnifiedInboxItem>()
  for (const item of prevItems) prevByKey.set(item.key, item)

  // Continuity holds if `freshItems` reaches at or past any unmoved row from `prevItems`
  // (excluding rows that were themselves bumped upward to a newer activity timestamp, which
  // can appear at the top of page 1 even when >1 page of new arrivals sits above `prevItems[0]`),
  // OR if `freshTail` has already reached at or past `prevItems[0]` in total DESC order.
  for (const item of freshItems) {
    const prev = prevByKey.get(item.key)
    if (prev && compareInboxItemsDesc(item, prev) >= 0) {
      return true
    }
  }
  const freshTail = freshItems[freshItems.length - 1]
  const prevHead = prevItems[0]
  return compareInboxItemsDesc(freshTail, prevHead) >= 0
}

/**
 * Reconcile a fresh (optionally gap-bridged / multi-page revalidated) snapshot from a realtime
 * `cs.sync` / background refresh into currently displayed items:
 * - If `fresh` is NOT continuous with `prevItems` (e.g. massive burst exceeding bridge cap),
 *   never stitch a discontinuous tail — return `fresh` directly with `fresh.nextCursor` so zero
 *   conversations ever become permanently unreachable (P1-04).
 * - If `!preserveTail && prevLoadedPages <= 1`, or `!fresh.hasMore`, or `fresh.items.length === 0`,
 *   `fresh.items` is authoritative.
 * - Otherwise keep `fresh.items` at the top, deduplicate any item that moved into `fresh`, drop
 *   stale items that disappeared above `fresh`'s tail, and preserve strictly older tail rows.
 */
export function reconcileInboxRefresh(params: {
  prevItems: readonly UnifiedInboxItem[]
  prevNextCursor: string | null
  prevHasMore: boolean
  prevLoadedPages: number
  /** Preserve already-rendered tail items strictly older than `fresh.items` tail (e.g. scrolled-down viewport or multi-page). */
  preserveTail?: boolean
  /** Number of pages actually fetched to produce `fresh`. */
  freshPageCount?: number
  fresh: Pick<UnifiedInboxResponse, 'items' | 'nextCursor' | 'hasMore'>
}): {
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  loadedPages: number
  discontinuousReset: boolean
} {
  const {
    prevItems,
    prevNextCursor,
    prevHasMore,
    prevLoadedPages,
    preserveTail = prevLoadedPages > 1,
    freshPageCount = 1,
    fresh,
  } = params

  if (!fresh.hasMore || fresh.items.length === 0) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: Math.max(1, freshPageCount),
      discontinuousReset: false,
    }
  }

  if (!preserveTail) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: Math.max(1, freshPageCount),
      discontinuousReset: !isFreshRangeContinuousWithPrev(fresh.items, fresh.hasMore, prevItems),
    }
  }

  // P1-04: Never stitch a discontinuous tail (would create a permanent pagination gap).
  if (!isFreshRangeContinuousWithPrev(fresh.items, fresh.hasMore, prevItems)) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: Math.max(1, freshPageCount),
      discontinuousReset: true,
    }
  }

  const freshKeys = new Set(fresh.items.map((item) => item.key))
  const freshTail = fresh.items[fresh.items.length - 1]
  const preservedTail: UnifiedInboxItem[] = []
  for (const prev of prevItems) {
    if (freshKeys.has(prev.key)) continue
    // Keep only older rows strictly after the fresh tail in total order.
    if (compareInboxItemsDesc(prev, freshTail) > 0) {
      preservedTail.push(prev)
    }
  }

  if (preservedTail.length === 0) {
    return {
      items: fresh.items.slice(),
      nextCursor: fresh.nextCursor,
      hasMore: fresh.hasMore,
      loadedPages: Math.max(1, freshPageCount),
      discontinuousReset: false,
    }
  }

  return {
    items: [...fresh.items, ...preservedTail],
    nextCursor: prevNextCursor,
    hasMore: prevHasMore,
    loadedPages: Math.max(prevLoadedPages, freshPageCount),
    discontinuousReset: false,
  }
}

/**
 * True strictly when an existing conversation genuinely received new visible activity
 * (never triggered by unrelated sibling removals shifting indices upward, P1-05).
 */
export function isRowPromotedByActivity(prev: UnifiedInboxItem, next: UnifiedInboxItem): boolean {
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
  return false
}

/**
 * Pick the best surviving scroll anchor candidate after reconciliation:
 * - Skips any candidate row that disappeared OR that was itself promoted upward by genuine new
 *   activity (e.g. received a new reply and jumped to index 0), so the viewport stays anchored on
 *   surrounding reading rows instead of jumping to the top.
 * - Allows unchanged surviving rows to anchor even when their index decreased due to removals
 *   above the viewport (e.g. marking a row read under `unreadOnly=true`, P1-05).
 */
export function pickSurvivingScrollAnchor(
  candidates: readonly ScrollAnchorCandidate[],
  prevItems: readonly UnifiedInboxItem[],
  nextItems: readonly UnifiedInboxItem[],
): { candidate: ScrollAnchorCandidate; newIndex: number } | null {
  if (candidates.length === 0 || nextItems.length === 0) return null
  const prevByKey = new Map<string, UnifiedInboxItem>()
  for (const item of prevItems) prevByKey.set(item.key, item)

  const nextByKey = new Map<string, { item: UnifiedInboxItem; index: number }>()
  nextItems.forEach((item, index) => nextByKey.set(item.key, { item, index }))

  for (const candidate of candidates) {
    const nextEntry = nextByKey.get(candidate.key)
    if (!nextEntry) continue
    const prevItem = prevByKey.get(candidate.key)
    const promotedUpward =
      nextEntry.index < candidate.oldIndex
      && prevItem !== undefined
      && isRowPromotedByActivity(prevItem, nextEntry.item)
    if (promotedUpward) continue
    return { candidate, newIndex: nextEntry.index }
  }
  return null
}

/**
 * Determine whether a background refresh surfaced newly arrived or newly active conversations
 * strictly above the user's surviving viewport anchor (zero false positives on mark-read removals,
 * read-receipt-only updates, or unchanged reconnect polls, P1-05).
 */
export function detectNewActivityAboveAnchor(
  prevItems: readonly UnifiedInboxItem[],
  nextItems: readonly UnifiedInboxItem[],
  survivingAnchorKey: string | null,
): boolean {
  if (nextItems.length === 0) return false
  const prevByKey = new Map<string, UnifiedInboxItem>()
  for (const item of prevItems) prevByKey.set(item.key, item)

  const stopIndex = survivingAnchorKey !== null
    ? nextItems.findIndex((item) => item.key === survivingAnchorKey)
    : nextItems.length
  const upperBound = stopIndex === -1 ? nextItems.length : stopIndex
  const anchorPrevItem = survivingAnchorKey !== null ? (prevByKey.get(survivingAnchorKey) ?? null) : null
  const prevTail = prevItems.length > 0 ? prevItems[prevItems.length - 1] : null

  for (let i = 0; i < upperBound; i += 1) {
    const next = nextItems[i]
    // If all anchor candidates were removed (e.g. marked read under unreadOnly), ignore rows that
    // sit at or below the previous anchor's timestamp (older page-2 rows sliding up into page 1).
    if (stopIndex === -1 && anchorPrevItem && compareInboxItemsDesc(next, anchorPrevItem) >= 0) {
      break
    }
    const prev = prevByKey.get(next.key)
    if (!prev) {
      // Ignore rows strictly older than the previously loaded tail that merely slid up after removals.
      if (prevTail && compareInboxItemsDesc(next, prevTail) > 0) {
        continue
      }
      // Brand-new or newly-bumped conversation appeared above the viewport anchor.
      return true
    }
    if (isRowPromotedByActivity(prev, next)) {
      return true
    }
  }

  return false
}
