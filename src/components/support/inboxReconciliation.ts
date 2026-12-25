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
 * Reconcile a freshly revalidated server snapshot from a background refresh into the next inbox state.
 *
 * `SupportPage` always revalidates fresh server pages directly (covering loaded pages and scrolled
 * viewports through `prevTail` up to `loadedPages + MAX_BURST_EXTRA_PAGES`) rather than stitching
 * un-revalidated client tail rows, ensuring page-2 unread badges, read receipts, and filtered
 * removals stay accurate. `discontinuousReset` reports when an extreme arrival burst exceeded the
 * bridge budget before reaching `prevItems` so callers can show the new-activity pill without
 * attempting to anchor to dropped rows.
 */
export function reconcileInboxRefresh(params: {
  prevItems: readonly UnifiedInboxItem[]
  /** Number of pages fetched to produce `fresh`. */
  freshPageCount?: number
  fresh: Pick<UnifiedInboxResponse, 'items' | 'nextCursor' | 'hasMore'>
}): {
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  loadedPages: number
  discontinuousReset: boolean
} {
  const { prevItems, freshPageCount = 1, fresh } = params
  const discontinuousReset =
    fresh.hasMore
    && fresh.items.length > 0
    && !isFreshRangeContinuousWithPrev(fresh.items, fresh.hasMore, prevItems)
  return {
    items: fresh.items.slice(),
    nextCursor: fresh.nextCursor,
    hasMore: fresh.hasMore,
    loadedPages: Math.max(1, freshPageCount),
    discontinuousReset,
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
 * read-receipt-only updates, or unchanged reconnect polls, P1-05 / R3-02).
 *
 * When `survivingAnchorKey` is `null` (e.g., every visible candidate was simultaneously promoted
 * upward or marked read), `fallbackCutoffItem` (the previous top-of-viewport row before refresh)
 * bounds inspection to rows at or newer than the prior reading position, still surfacing promoted
 * rows while ignoring older page-2 rows that merely slid up after removals.
 */
export function detectNewActivityAboveAnchor(
  prevItems: readonly UnifiedInboxItem[],
  nextItems: readonly UnifiedInboxItem[],
  survivingAnchorKey: string | null,
  fallbackCutoffItem: UnifiedInboxItem | null = null,
): boolean {
  if (nextItems.length === 0) return false
  const prevByKey = new Map<string, UnifiedInboxItem>()
  for (const item of prevItems) prevByKey.set(item.key, item)

  const stopIndex = survivingAnchorKey !== null
    ? nextItems.findIndex((item) => item.key === survivingAnchorKey)
    : -1
  const hasSurvivingStop = stopIndex >= 0
  const upperBound = hasSurvivingStop ? stopIndex : nextItems.length
  const cutoffItem =
    fallbackCutoffItem
    ?? (survivingAnchorKey !== null ? (prevByKey.get(survivingAnchorKey) ?? null) : null)
  const prevTail = prevItems.length > 0 ? prevItems[prevItems.length - 1] : null

  for (let i = 0; i < upperBound; i += 1) {
    const next = nextItems[i]
    // If no surviving anchor exists, ignore rows strictly older than the prior top-of-viewport
    // cutoff item (e.g. older page-2 rows sliding up into page 1 after mark-read removals).
    if (!hasSurvivingStop && cutoffItem && compareInboxItemsDesc(next, cutoffItem) > 0) {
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
