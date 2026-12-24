import { describe, expect, it } from 'vitest'
import {
  appendInboxPage,
  buildInboxQueryKey,
  compareInboxItemsDesc,
  detectNewActivityAboveAnchor,
  isFreshRangeContinuousWithPrev,
  isRowPromotedByActivity,
  normalizeInboxSearchQuery,
  parseInboxChannelParam,
  parseInboxSearchParam,
  parseInboxStatusParam,
  parseInboxUnreadOnlyParam,
  pickSurvivingScrollAnchor,
  reconcileInboxRefresh,
} from './inboxReconciliation'
import type { UnifiedInboxItem } from '../../types/support'

function makeItem(overrides: Partial<UnifiedInboxItem> & { key: string; sourceId: number }): UnifiedInboxItem {
  const sourceType = overrides.sourceType ?? (overrides.key.startsWith('pre_sales:') ? 'pre_sales' : 'support')
  const channel = overrides.channel ?? (sourceType === 'pre_sales' ? 'pre_sales' : 'after_sales')
  return {
    sourceType,
    channel,
    businessNo: sourceType === 'pre_sales' ? `MNPS-${overrides.sourceId}` : `MNTK-${overrides.sourceId}`,
    routePath: sourceType === 'pre_sales' ? `/pre-sales/MNPS-${overrides.sourceId}` : `/support/MNTK-${overrides.sourceId}`,
    title: `会话 ${overrides.sourceId}`,
    subtitle: null,
    merchantId: channel === 'platform' ? null : 1,
    merchantName: channel === 'platform' ? null : `店铺 ${overrides.sourceId}`,
    merchantAvatarUrl: null,
    requesterRole: sourceType === 'support' ? 'user' : null,
    category: sourceType === 'support' ? 'delivery' : null,
    subject: sourceType === 'support' ? `主题 ${overrides.sourceId}` : null,
    order: null,
    sourceProduct: null,
    status: 'open',
    receptionStatus: 'unclaimed',
    escalatedAt: null,
    closedAt: null,
    graceCloseAt: null,
    createdAt: '2026-12-24T00:00:00.000Z',
    lastVisibleActivityAt: '2026-12-24T01:00:00.000Z',
    unreadCount: 0,
    lastMessage: null,
    readByCounterparty: null,
    ...overrides,
  }
}

describe('inboxReconciliation helpers (Phase 2 PR 5)', () => {
  it('parses channel, status, and unreadOnly URL params including legacy ?tab=pre-sales', () => {
    expect(parseInboxChannelParam(new URLSearchParams(''))).toBe('all')
    expect(parseInboxChannelParam(new URLSearchParams('channel=pre_sales'))).toBe('pre_sales')
    expect(parseInboxChannelParam(new URLSearchParams('channel=after_sales'))).toBe('after_sales')
    expect(parseInboxChannelParam(new URLSearchParams('channel=platform'))).toBe('platform')
    expect(parseInboxChannelParam(new URLSearchParams('tab=pre-sales'))).toBe('pre_sales')
    expect(parseInboxChannelParam(new URLSearchParams('tab=tickets'))).toBe('all')
    expect(parseInboxChannelParam(new URLSearchParams('channel=invalid'))).toBe('all')

    expect(parseInboxStatusParam(new URLSearchParams(''))).toBe('all')
    expect(parseInboxStatusParam(new URLSearchParams('status=active'))).toBe('active')
    expect(parseInboxStatusParam(new URLSearchParams('status=closed'))).toBe('closed')
    expect(parseInboxStatusParam(new URLSearchParams('status=bogus'))).toBe('all')

    expect(parseInboxUnreadOnlyParam(new URLSearchParams(''))).toBe(false)
    expect(parseInboxUnreadOnlyParam(new URLSearchParams('unreadOnly=true'))).toBe(true)
    expect(parseInboxUnreadOnlyParam(new URLSearchParams('unreadOnly=false'))).toBe(false)

    expect(parseInboxSearchParam(new URLSearchParams('q=+%E5%BA%97%E9%93%BA+1+'))).toBe('店铺 1')
    expect(parseInboxSearchParam(new URLSearchParams('q=abc%00def'))).toBe('abcdef')
    expect(normalizeInboxSearchQuery('  \u0000  ')).toBe('')
    expect(buildInboxQueryKey({ channel: 'all', status: 'all', unreadOnly: false, q: '  foo  ' })).toBe(
      buildInboxQueryKey({ channel: 'all', status: 'all', unreadOnly: false, q: 'foo' }),
    )
  })

  it('orders items identically to backend (lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)', () => {
    const t = '2026-12-24T05:00:00.000Z'
    const items = [
      makeItem({ key: 'pre_sales:10', sourceType: 'pre_sales', sourceId: 10, lastVisibleActivityAt: t }),
      makeItem({ key: 'support:5', sourceType: 'support', sourceId: 5, lastVisibleActivityAt: t }),
      makeItem({ key: 'pre_sales:20', sourceType: 'pre_sales', sourceId: 20, lastVisibleActivityAt: t }),
      makeItem({ key: 'support:9', sourceType: 'support', sourceId: 9, lastVisibleActivityAt: t }),
    ]
    const sorted = items.slice().sort(compareInboxItemsDesc)
    expect(sorted.map((i) => i.key)).toEqual(['support:9', 'support:5', 'pre_sales:20', 'pre_sales:10'])
  })

  it('deduplicates appended cursor pages without disrupting server ordering', () => {
    const a = makeItem({ key: 'support:3', sourceId: 3 })
    const b = makeItem({ key: 'support:2', sourceId: 2 })
    const c = makeItem({ key: 'support:1', sourceId: 1 })
    expect(appendInboxPage([a, b], [b, c]).map((i) => i.key)).toEqual(['support:3', 'support:2', 'support:1'])
  })

  it('reconciles multi-page & scrolled-down refreshes: dedupes moved-to-top rows, drops filtered-out top rows, and preserves older tail rows', () => {
    const a = makeItem({ key: 'support:4', sourceId: 4, lastVisibleActivityAt: '2026-12-24T10:00:00.000Z' })
    const b = makeItem({ key: 'support:3', sourceId: 3, lastVisibleActivityAt: '2026-12-24T09:00:00.000Z' })
    const c = makeItem({ key: 'support:2', sourceId: 2, lastVisibleActivityAt: '2026-12-24T08:00:00.000Z' })
    const d = makeItem({ key: 'support:1', sourceId: 1, lastVisibleActivityAt: '2026-12-24T07:00:00.000Z' })

    // 1) Row C receives a new message at 11:00 and moves to top of page 1 -> zero duplicate C, B & D preserved!
    const cUpdated = { ...c, lastVisibleActivityAt: '2026-12-24T11:00:00.000Z', unreadCount: 1 }
    const moved = reconcileInboxRefresh({
      prevItems: [a, b, c, d],
      prevNextCursor: 'cursor-d',
      prevHasMore: true,
      prevLoadedPages: 2,
      fresh: { items: [cUpdated, a], nextCursor: 'cursor-a', hasMore: true },
    })
    expect(moved.items.map((i) => i.key)).toEqual(['support:2', 'support:4', 'support:3', 'support:1'])
    expect(moved.nextCursor).toBe('cursor-d')
    expect(moved.hasMore).toBe(true)

    // 2) Row A disappears from page 1 (e.g. marked read under unreadOnly=true) -> A is dropped (newer than freshTail C), D preserved!
    const filteredOut = reconcileInboxRefresh({
      prevItems: [a, b, c, d],
      prevNextCursor: 'cursor-d',
      prevHasMore: true,
      prevLoadedPages: 2,
      fresh: { items: [b, c], nextCursor: 'cursor-c', hasMore: true },
    })
    expect(filteredOut.items.map((i) => i.key)).toEqual(['support:3', 'support:2', 'support:1'])

    // 3) Single-page scrolled-down with preserveTail=true keeps bottom item from vanishing on new arrival!
    const zNew = makeItem({ key: 'support:99', sourceId: 99, lastVisibleActivityAt: '2026-12-24T12:00:00.000Z' })
    const scrolled = reconcileInboxRefresh({
      prevItems: [a, b],
      prevNextCursor: 'cursor-b',
      prevHasMore: true,
      prevLoadedPages: 1,
      preserveTail: true,
      fresh: { items: [zNew, a], nextCursor: 'cursor-a', hasMore: true },
    })
    expect(scrolled.items.map((i) => i.key)).toEqual(['support:99', 'support:4', 'support:3'])
    expect(scrolled.nextCursor).toBe('cursor-b')

    // 4) When fresh.hasMore is false, entire server result fits in page 1 -> drops stale tail!
    const shrunk = reconcileInboxRefresh({
      prevItems: [a, b, c, d],
      prevNextCursor: 'cursor-d',
      prevHasMore: true,
      prevLoadedPages: 2,
      fresh: { items: [a], nextCursor: null, hasMore: false },
    })
    expect(shrunk.items.map((i) => i.key)).toEqual(['support:4'])
    expect(shrunk.hasMore).toBe(false)
    expect(shrunk.nextCursor).toBeNull()

    // 5) P1-04: Discontinuous fresh page (>1 full page of arrivals above prev[0], even if an old row jumped upward)
    //    MUST NOT stitch prevItems with prevNextCursor (would create permanent pagination gap)!
    const n1 = makeItem({ key: 'support:101', sourceId: 101, lastVisibleActivityAt: '2026-12-24T13:00:00.000Z' })
    const n2 = makeItem({ key: 'support:100', sourceId: 100, lastVisibleActivityAt: '2026-12-24T12:00:00.000Z' })
    const aBumped = { ...a, lastVisibleActivityAt: '2026-12-24T14:00:00.000Z', unreadCount: 1 }
    expect(isFreshRangeContinuousWithPrev([n1, n2], true, [a, b, c, d])).toBe(false)
    expect(isFreshRangeContinuousWithPrev([aBumped, n2], true, [a, b, c, d])).toBe(false)

    const discont = reconcileInboxRefresh({
      prevItems: [a, b, c, d],
      prevNextCursor: 'cursor-d',
      prevHasMore: true,
      prevLoadedPages: 2,
      preserveTail: true,
      fresh: { items: [aBumped, n2], nextCursor: 'cursor-n2', hasMore: true },
    })
    expect(discont.discontinuousReset).toBe(true)
    expect(discont.items.map((i) => i.key)).toEqual(['support:4', 'support:100'])
    expect(discont.nextCursor).toBe('cursor-n2')
    expect(discont.hasMore).toBe(true)

    // 6) P1-03: Explicit preserveTail=false on multi-page filtered revalidation drops un-revalidated stale tail!
    const revalidated = reconcileInboxRefresh({
      prevItems: [a, b, c, d],
      prevNextCursor: 'cursor-d',
      prevHasMore: true,
      prevLoadedPages: 2,
      preserveTail: false,
      freshPageCount: 2,
      fresh: { items: [a, b, d], nextCursor: 'cursor-d-fresh', hasMore: true },
    })
    expect(revalidated.items.map((i) => i.key)).toEqual(['support:4', 'support:3', 'support:1'])
    expect(revalidated.nextCursor).toBe('cursor-d-fresh')
    expect(revalidated.discontinuousReset).toBe(false)
  })

  it('picks surviving scroll anchor skipping genuinely promoted rows, anchors cleanly after removals, and never fires false-positive pills', () => {
    const rows = [
      makeItem({ key: 'support:5', sourceId: 5, lastVisibleActivityAt: '2026-12-24T05:00:00.000Z', unreadCount: 1 }),
      makeItem({ key: 'support:4', sourceId: 4, lastVisibleActivityAt: '2026-12-24T04:00:00.000Z', unreadCount: 1 }),
      makeItem({ key: 'support:3', sourceId: 3, lastVisibleActivityAt: '2026-12-24T03:00:00.000Z', unreadCount: 1 }),
      makeItem({ key: 'support:2', sourceId: 2, lastVisibleActivityAt: '2026-12-24T02:00:00.000Z', unreadCount: 1 }),
    ]

    // User was scrolled looking at index 2 (support:3) and index 3 (support:2).
    // Now support:3 receives a new message and jumps to index 0!
    const jumped = { ...rows[2], lastVisibleActivityAt: '2026-12-24T06:00:00.000Z', unreadCount: 2 }
    expect(isRowPromotedByActivity(rows[2], jumped)).toBe(true)
    expect(isRowPromotedByActivity(rows[2], rows[2])).toBe(false)
    const nextAfterJump = [jumped, rows[0], rows[1], rows[3]]
    const candidates = [
      { key: 'support:3', oldIndex: 2, topOffset: 10 },
      { key: 'support:2', oldIndex: 3, topOffset: 78 },
    ]
    const picked = pickSurvivingScrollAnchor(candidates, rows, nextAfterJump)
    expect(picked?.candidate.key).toBe('support:2')
    expect(detectNewActivityAboveAnchor(rows, nextAfterJump, picked!.candidate.key)).toBe(true)

    // P1-05: Row 0 (support:5) is marked read and removed under unreadOnly=true -> every surviving row shifts
    // index by -1 (2 -> 1, 3 -> 2). Anchor MUST still pick unchanged support:3 (for -height scroll compensation)
    // and detectNewActivityAboveAnchor MUST return false (zero false "有新消息" pill)!
    const olderPage2Row = makeItem({ key: 'support:1', sourceId: 1, lastVisibleActivityAt: '2026-12-24T01:00:00.000Z', unreadCount: 1 })
    const afterMarkReadRemoval = [rows[1], rows[2], rows[3], olderPage2Row]
    const pickedAfterRemoval = pickSurvivingScrollAnchor(candidates, rows, afterMarkReadRemoval)
    expect(pickedAfterRemoval?.candidate.key).toBe('support:3')
    expect(pickedAfterRemoval?.newIndex).toBe(1)
    expect(detectNewActivityAboveAnchor(rows, afterMarkReadRemoval, pickedAfterRemoval!.candidate.key)).toBe(false)

    // Even if ALL anchor candidates were removed and older page-2 rows slid up, older rows must NOT trigger false pill!
    const allMarkedRead = [olderPage2Row]
    expect(pickSurvivingScrollAnchor(candidates, rows, allMarkedRead)).toBeNull()
    expect(detectNewActivityAboveAnchor(rows, allMarkedRead, 'support:3')).toBe(false)

    // Read-receipt-only update above anchor MUST NOT trigger false-positive "有新消息" pill!
    const receiptOnly = [
      { ...rows[0], readByCounterparty: true },
      rows[1],
      rows[2],
      rows[3],
    ]
    expect(detectNewActivityAboveAnchor(rows, receiptOnly, 'support:3')).toBe(false)
  })
})
