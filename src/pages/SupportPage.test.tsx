import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import SupportPage from './SupportPage'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { UnifiedInboxItem, UnifiedInboxResponse } from '../types/support'

const supportApi = vi.hoisted(() => ({
  listSupportInbox: vi.fn(),
  getSupportUnreadSummary: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const baseAfterSales: UnifiedInboxItem = {
  key: 'support:101',
  sourceType: 'support',
  sourceId: 101,
  channel: 'after_sales',
  businessNo: 'MNTK20261224-M001',
  routePath: '/support/MNTK20261224-M001',
  title: '星河小店',
  subtitle: '订单交付咨询',
  merchantId: 1,
  merchantName: '星河小店',
  merchantAvatarUrl: null,
  requesterRole: 'user',
  category: 'delivery',
  subject: '订单交付咨询',
  order: { id: 1, orderNo: 'MN-20261224-001', productName: '云主机月卡' },
  sourceProduct: null,
  status: 'open',
  receptionStatus: 'waiting_human',
  escalatedAt: null,
  closedAt: null,
  graceCloseAt: null,
  createdAt: '2026-12-23T01:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T02:05:00.000Z',
  unreadCount: 0,
  lastMessage: {
    id: 50,
    kind: 'message',
    author: 'requester',
    senderType: 'human',
    preview: '请问什么时候可以发货？',
    hasAttachments: false,
    createdAt: '2026-12-24T02:05:00.000Z',
  },
  readByCounterparty: true,
}

const basePreSales: UnifiedInboxItem = {
  key: 'pre_sales:201',
  sourceType: 'pre_sales',
  sourceId: 201,
  channel: 'pre_sales',
  businessNo: 'MNPS20261224-P001',
  routePath: '/pre-sales/MNPS20261224-P001',
  title: '青云数科',
  subtitle: '年度加速卡',
  merchantId: 10,
  merchantName: '青云数科',
  merchantAvatarUrl: 'https://cdn.example.test/shop-avatar.png',
  requesterRole: null,
  category: null,
  subject: null,
  order: null,
  sourceProduct: { id: 9, name: '年度加速卡', imageUrl: null, price: 120 },
  status: 'open',
  receptionStatus: 'ai_replied',
  escalatedAt: null,
  closedAt: null,
  graceCloseAt: null,
  createdAt: '2026-12-23T03:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T03:00:00.000Z',
  unreadCount: 120,
  lastMessage: {
    id: 88,
    kind: 'message',
    author: 'merchant',
    senderType: 'ai',
    preview: '支持 macOS 与 Windows 客户端，下单后自动交付。',
    hasAttachments: false,
    createdAt: '2026-12-24T03:00:00.000Z',
  },
  readByCounterparty: true,
}

const basePlatform: UnifiedInboxItem = {
  key: 'support:102',
  sourceType: 'support',
  sourceId: 102,
  channel: 'platform',
  businessNo: 'MNTK20261224-PLAT',
  routePath: '/support/MNTK20261224-PLAT',
  title: '账号异常工单',
  subtitle: '平台客服',
  merchantId: null,
  merchantName: null,
  merchantAvatarUrl: null,
  requesterRole: 'user',
  category: 'account',
  subject: '账号异常工单',
  order: null,
  sourceProduct: null,
  status: 'resolved',
  receptionStatus: 'unclaimed',
  escalatedAt: null,
  closedAt: null,
  graceCloseAt: null,
  createdAt: '2026-12-23T01:00:00.000Z',
  lastVisibleActivityAt: '2026-12-23T08:00:00.000Z',
  unreadCount: 0,
  lastMessage: {
    id: 61,
    kind: 'message',
    author: 'platform',
    senderType: 'human',
    preview: '请核实处理结果后点击确认。',
    hasAttachments: false,
    createdAt: '2026-12-23T08:00:00.000Z',
  },
  // Even if a rogue payload passed true on platform channel, UI MUST never show `已读`.
  readByCounterparty: true,
}

function makeRow(idx: number, overrides: Partial<UnifiedInboxItem> = {}): UnifiedInboxItem {
  const ts = new Date(Date.UTC(2026, 11, 24, 6, 0, 0) - idx * 60_000).toISOString()
  return {
    ...baseAfterSales,
    key: `support:${1000 + idx}`,
    sourceId: 1000 + idx,
    businessNo: `MNTK20261224-R${String(idx).padStart(3, '0')}`,
    routePath: `/support/MNTK20261224-R${String(idx).padStart(3, '0')}`,
    title: `会话店铺 ${idx}`,
    merchantName: `会话店铺 ${idx}`,
    lastVisibleActivityAt: ts,
    unreadCount: 1,
    lastMessage: {
      id: 2000 - idx,
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      preview: `预览消息 ${idx}`,
      hasAttachments: false,
      createdAt: ts,
    },
    readByCounterparty: null,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (val: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function inboxResponse(
  items: UnifiedInboxItem[],
  overrides: Partial<UnifiedInboxResponse> = {},
): UnifiedInboxResponse {
  return {
    items,
    nextCursor: null,
    hasMore: false,
    unreadSummary: {
      preSalesUnread: 120,
      afterSalesUnread: 2,
      platformTicketUnread: 1,
      totalUnread: 123,
    },
    ...overrides,
  }
}

describe('SupportPage unified multi-channel inbox (Phase 2 PR 5)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // 2026-12-24 14:30:00 Asia/Shanghai
    vi.setSystemTime(new Date('2026-12-24T06:30:00.000Z'))
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      user: { id: 1, email: 'a@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
      accessToken: 'tok-a',
      sessionId: 'sid-a',
      isLoggedIn: true,
      authEpoch: 1,
    })
    useAppStore.setState({
      supportUnreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('loads unified /api/support/inbox by default, syncs channel unread pills, renders merged IM rows with avatars/prefixes/cues, and honors legacy ?tab=pre-sales', async () => {
    const escalatedAfterSales: UnifiedInboxItem = {
      ...baseAfterSales,
      key: 'support:103',
      sourceId: 103,
      businessNo: 'MNTK20261224-ESC',
      routePath: '/support/MNTK20261224-ESC',
      title: '极光铺子',
      merchantName: '极光铺子',
      escalatedAt: '2026-12-24T01:00:00.000Z',
      unreadCount: 3,
      readByCounterparty: true,
    }

    supportApi.listSupportInbox.mockResolvedValueOnce(
      inboxResponse([basePreSales, baseAfterSales, basePlatform, escalatedAfterSales]),
    )

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenCalledWith({
        channel: 'all',
        status: 'all',
        unreadOnly: false,
        q: undefined,
        limit: 20,
      })
    })

    expect(screen.getByTestId('support-channel-all')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('99+')
    expect(screen.getByTestId('support-presales-unread')).toHaveTextContent('99+')
    expect(screen.getByTestId('support-aftersales-unread')).toHaveTextContent('2')
    expect(screen.getByTestId('support-platform-unread')).toHaveTextContent('1')

    const list = await screen.findByTestId('support-im-list')
    const rows = within(list).getAllByRole('link')
    expect(rows).toHaveLength(4)

    // Row 1: Pre-sales — image avatar + error fallback to '青', 99+ unread hides 已读
    const row1 = within(rows[0])
    const img = row1.getByTestId('conversation-avatar-merchant-img').querySelector('img')!
    expect(img).toHaveAttribute('src', 'https://cdn.example.test/shop-avatar.png')
    fireEvent.error(img)
    expect(row1.getByTestId('conversation-avatar-merchant')).toHaveTextContent('青')
    expect(row1.getByTestId('im-row-unread')).toHaveTextContent('99+')
    expect(row1.queryByTestId('im-row-read-cue')).toBeNull()

    // Row 2: After-sales — deterministic initial '星', 10:05 CST, [等待人工], subtle 已读
    const row2 = within(rows[1])
    expect(row2.getByTestId('conversation-avatar-merchant')).toHaveTextContent('星')
    expect(row2.getByTestId('im-row-time')).toHaveTextContent('10:05')
    expect(row2.getByTestId('im-row-status-prefix')).toHaveTextContent('[等待人工]')
    expect(row2.getByTestId('im-row-read-cue')).toHaveTextContent('已读')

    // Row 3: Platform — Headset icon, 昨天, [待确认], NEVER shows 已读 even with rogue readByCounterparty=true
    const row3 = within(rows[2])
    expect(row3.getByTestId('conversation-avatar-platform')).toBeInTheDocument()
    expect(row3.getByTestId('im-row-time')).toHaveTextContent('昨天')
    expect(row3.getByTestId('im-row-status-prefix')).toHaveTextContent('[待确认]')
    expect(row3.queryByTestId('im-row-read-cue')).toBeNull()

    // Row 4: Escalated after-sales — [已介入] wins over [等待人工], unread 3 wins over 已读
    const row4 = within(rows[3])
    expect(row4.getByTestId('im-row-status-prefix')).toHaveTextContent('[已介入]')
    expect(row4.getByTestId('im-row-unread')).toHaveTextContent('3')
    expect(row4.queryByTestId('im-row-read-cue')).toBeNull()
    expect(screen.queryByText(/未读|✓✓/)).toBeNull()
  })

  it('supports channel tabs, legacy ?tab=pre-sales, debounced search q, compact filter sheet, and cursor load-more', async () => {
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse([basePreSales], { hasMore: true, nextCursor: 'cursor-page-1' }))
      .mockResolvedValueOnce(inboxResponse([baseAfterSales], { hasMore: false, nextCursor: null }))
      .mockResolvedValueOnce(inboxResponse([baseAfterSales]))
      .mockResolvedValueOnce(inboxResponse([baseAfterSales]))
      .mockResolvedValueOnce(inboxResponse([basePlatform]))

    render(
      <MemoryRouter initialEntries={['/support?tab=pre-sales']}>
        <SupportPage />
      </MemoryRouter>,
    )

    // Legacy ?tab=pre-sales maps cleanly to channel=pre_sales
    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenCalledWith({
        channel: 'pre_sales',
        status: 'all',
        unreadOnly: false,
        q: undefined,
        limit: 20,
      })
    })
    expect(screen.getByTestId('support-channel-presales')).toHaveAttribute('aria-selected', 'true')

    // Click "加载更多" -> fetches with cursor-page-1 and appends cleanly
    const loadMoreBtn = await screen.findByTestId('support-inbox-load-more')
    fireEvent.click(loadMoreBtn)
    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith({
        channel: 'pre_sales',
        status: 'all',
        unreadOnly: false,
        q: undefined,
        limit: 20,
        cursor: 'cursor-page-1',
      })
    })
    expect(await screen.findByText('星河小店')).toBeInTheDocument()
    expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()

    // Search bar debounced query (strips NUL and trims)
    const searchInput = screen.getByTestId('support-inbox-search')
    fireEvent.change(searchInput, { target: { value: '  星河\u0000  ' } })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith({
        channel: 'pre_sales',
        status: 'all',
        unreadOnly: false,
        q: '星河',
        limit: 20,
      })
    })

    // Clear search immediately
    fireEvent.click(screen.getByTestId('support-inbox-search-clear'))
    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith({
        channel: 'pre_sales',
        status: 'all',
        unreadOnly: false,
        q: undefined,
        limit: 20,
      })
    })

    // Open compact filter sheet -> pick 进行中 + 只看未读 -> apply in ONE request
    fireEvent.click(screen.getByTestId('support-inbox-filter-btn'))
    expect(await screen.findByTestId('support-inbox-filter-sheet')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('inbox-filter-status-active'))
    fireEvent.click(screen.getByTestId('inbox-filter-unread-only'))
    fireEvent.click(screen.getByTestId('inbox-filter-apply'))

    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith({
        channel: 'pre_sales',
        status: 'active',
        unreadOnly: true,
        q: undefined,
        limit: 20,
      })
    })
    expect(screen.getByTestId('support-inbox-filter-badge')).toHaveTextContent('2')
    expect(screen.getByTestId('support-inbox-active-filters')).toHaveTextContent('状态：进行中')
    expect(screen.getByTestId('support-inbox-active-filters')).toHaveTextContent('只看未读')
  })

  it('preserves scroll anchor on cs.sync arrival while scrolled down, shows clickable "有新消息" pill, and avoids false positives on read-receipt updates', async () => {
    const itemA: UnifiedInboxItem = { ...baseAfterSales, key: 'support:10', sourceId: 10, title: '会话A', lastVisibleActivityAt: '2026-12-24T05:00:00.000Z' }
    const itemB: UnifiedInboxItem = { ...baseAfterSales, key: 'support:9', sourceId: 9, title: '会话B', lastVisibleActivityAt: '2026-12-24T04:00:00.000Z' }
    const itemC: UnifiedInboxItem = { ...baseAfterSales, key: 'support:8', sourceId: 8, title: '会话C', lastVisibleActivityAt: '2026-12-24T03:00:00.000Z' }
    const itemNew: UnifiedInboxItem = { ...basePreSales, key: 'pre_sales:999', sourceId: 999, title: '新到实时会话', lastVisibleActivityAt: '2026-12-24T06:00:00.000Z', unreadCount: 1 }

    // Initial load -> receipt-only sync (no pill) -> new arrival sync (page 1 + fresh page 2 revalidation, anchored + pill shown)
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse([itemA, itemB, itemC], { hasMore: true, nextCursor: 'c-1' }))
      .mockResolvedValueOnce(inboxResponse([{ ...itemA, readByCounterparty: true }, itemB, itemC], { hasMore: true, nextCursor: 'c-1' }))
      .mockResolvedValueOnce(inboxResponse([itemNew, itemA, itemB], { hasMore: true, nextCursor: 'c-2' }))
      .mockResolvedValueOnce(inboxResponse([itemC], { hasMore: false, nextCursor: null }))

    let currentScrollY = 240
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    })
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number, y?: number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') {
        currentScrollY = opts.top
      } else if (typeof y === 'number') {
        currentScrollY = y
      }
    })

    // Simulate deterministic row geometry: row i sits at top = (i * 70 - currentScrollY).
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const key = this.dataset?.inboxKey
      if (key && this.parentElement) {
        const siblings = Array.from(this.parentElement.children)
        const idx = siblings.indexOf(this)
        const top = idx * 70 - currentScrollY + 200
        return {
          x: 0,
          y: top,
          top,
          bottom: top + 70,
          left: 0,
          right: 600,
          width: 600,
          height: 70,
          toJSON: () => ({}),
        } as DOMRect
      }
      return origRect.call(this)
    })

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    await screen.findByText('会话B')

    // 1) Read-receipt-only cs.buyer refresh while scrolled down -> MUST NOT show "有新消息" pill
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('support-inbox-new-pill')).toBeNull()

    // 2) Brand-new conversation arrives at index 0 while scrolled down -> scroll adjusts by +70px to keep anchor stable,
    //    bottom item C is preserved (not vanished), and clickable "有新消息" pill appears!
    const beforeScrollY = currentScrollY
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await screen.findByTestId('support-inbox-new-pill')
    expect(screen.getByText('会话C')).toBeInTheDocument()
    expect(currentScrollY).toBe(beforeScrollY + 70)

    // 3) Clicking "有新消息" scrolls back to top (0) and dismisses the pill
    fireEvent.click(screen.getByTestId('support-inbox-new-pill'))
    expect(scrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }))
    expect(currentScrollY).toBe(0)
    expect(screen.queryByTestId('support-inbox-new-pill')).toBeNull()
  })

  it('P0-15 / P1-01: wipes prior-account titles, previews, search text, filter drawer, and errors on Commit #1 during account switch', async () => {
    const acctAItem: UnifiedInboxItem = {
      ...baseAfterSales,
      title: '甲账号机密店铺',
      lastMessage: {
        id: 501,
        kind: 'message',
        author: 'requester',
        senderType: 'human',
        preview: 'SECRET_UNIFIED_PREVIEW_A',
        hasAttachments: false,
        createdAt: '2026-12-24T02:05:00.000Z',
      },
    }
    supportApi.listSupportInbox.mockResolvedValueOnce(inboxResponse([acctAItem]))

    const commitsAfterSwitch: string[] = []
    const searchValuesAfterSwitch: string[] = []
    let switched = false
    const containerRef: { current: HTMLElement | null } = { current: null }

    const { container } = render(
      <Profiler
        id="unified-support-account-switch"
        onRender={() => {
          if (switched && containerRef.current) {
            commitsAfterSwitch.push(containerRef.current.textContent ?? '')
            const input = containerRef.current.querySelector<HTMLInputElement>('[data-testid="support-inbox-search"]')
            searchValuesAfterSwitch.push(input?.value ?? '')
          }
        }}
      >
        <MemoryRouter initialEntries={['/support']}>
          <SupportPage />
        </MemoryRouter>
      </Profiler>,
    )
    containerRef.current = container

    expect(await screen.findByText('SECRET_UNIFIED_PREVIEW_A')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('support-inbox-search'), { target: { value: 'SECRET_SEARCH_A' } })

    // Keep Account B fetch pending and switch account; capture EVERY commit starting at Commit #1
    supportApi.listSupportInbox.mockReturnValue(new Promise(() => {}))
    switched = true

    await act(async () => {
      useAuthStore.setState({
        user: { id: 202, email: 'b@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
        accessToken: 'tok-b',
        sessionId: 'sid-b',
        isLoggedIn: true,
        authEpoch: 2,
      })
    })

    expect(commitsAfterSwitch.length).toBeGreaterThan(0)
    for (const domText of commitsAfterSwitch) {
      expect(domText).not.toContain('SECRET_UNIFIED_PREVIEW_A')
      expect(domText).not.toContain('甲账号机密店铺')
    }
    for (const val of searchValuesAfterSwitch) {
      expect(val).not.toContain('SECRET_SEARCH_A')
    }
  })

  it('evicts stale rows cleanly on 403/401/404 responses', async () => {
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse([baseAfterSales]))
      .mockRejectedValueOnce({ response: { status: 403, data: { error: { message: '账号受限' } } } })

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('星河小店')).toBeInTheDocument()
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByText('账号受限')).toBeInTheDocument()
    expect(screen.queryByText('星河小店')).toBeNull()
  })

  it('R2 P1-01: delayed background refresh resolving 200 AFTER loadMore 403 cannot restore evicted rows', async () => {
    const initialRows = Array.from({ length: 20 }, (_, i) => makeRow(i))
    const bgDeferred = deferred<UnifiedInboxResponse>()
    const page2Deferred = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(initialRows, { hasMore: true, nextCursor: 'c-p1' }))
      .mockImplementationOnce(() => bgDeferred.promise)
      .mockImplementationOnce(() => page2Deferred.promise)

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('会话店铺 0')).toBeInTheDocument()

    // Start background refresh (held) and click loadMore (will fail with 403)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    await act(async () => {
      page2Deferred.reject({ response: { status: 403, data: { error: { message: '访问已失效' } } } })
    })
    expect(await screen.findByText('访问已失效')).toBeInTheDocument()
    expect(screen.queryByText('会话店铺 0')).toBeNull()

    // Now release the earlier background refresh -> MUST stay evicted!
    await act(async () => {
      bgDeferred.resolve(inboxResponse(initialRows, { hasMore: true, nextCursor: 'c-p1' }))
    })
    expect(screen.getByText('访问已失效')).toBeInTheDocument()
    expect(screen.queryByText('会话店铺 0')).toBeNull()
  })

  it('R2 P1-02: defers background sync during foreground search/channel switch and never mixes mismatched snapshots or leaves stuck skeleton', async () => {
    const unfilteredP1 = Array.from({ length: 20 }, (_, i) => makeRow(i))
    const unfilteredP2 = Array.from({ length: 20 }, (_, i) => makeRow(20 + i, { channel: 'platform', title: `平台工单 ${20 + i}`, merchantId: null, merchantName: null }))
    const matchingSearch = Array.from({ length: 5 }, (_, i) => makeRow(i, { title: `目标店铺 ${i}`, merchantName: `目标店铺 ${i}` }))
    const searchForeground = deferred<UnifiedInboxResponse>()
    const platformForeground = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(unfilteredP1, { hasMore: true, nextCursor: 'c-1' }))
      .mockResolvedValueOnce(inboxResponse(unfilteredP2, { hasMore: false, nextCursor: null }))
      .mockImplementationOnce(() => searchForeground.promise)
      .mockResolvedValueOnce(inboxResponse(matchingSearch, { hasMore: false, nextCursor: null }))
      .mockImplementationOnce(() => platformForeground.promise)
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '临时异常' } } } })

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('会话店铺 0')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('平台工单 20')).toBeInTheDocument()

    // Submit search while holding foreground response, then fire cs.buyer -> MUST defer, NOT mix unfiltered rows!
    fireEvent.change(screen.getByTestId('support-inbox-search'), { target: { value: '目标店铺' } })
    fireEvent.submit(screen.getByTestId('support-inbox-search').closest('form')!)
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    // Background refresh is deferred until foreground completes (still 3 calls!)
    expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3)

    await act(async () => {
      searchForeground.resolve(inboxResponse(matchingSearch, { hasMore: false, nextCursor: null }))
    })
    // Deferred background refresh now executes cleanly against the applied search query (4 calls total)
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))
    expect(await screen.findByText('目标店铺 0')).toBeInTheDocument()
    expect(screen.queryByText('平台工单 20')).toBeNull()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(5)

    // Sub-case B: Switch channel to platform, delay foreground, fire cs.buyer (returns 500 once deferred),
    // release foreground 200 -> MUST render platform rows cleanly (NEVER stuck skeleton)!
    fireEvent.click(screen.getByTestId('support-channel-platform'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await act(async () => {
      platformForeground.resolve(inboxResponse([basePlatform]))
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))
    expect(await screen.findByText('账号异常工单')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '正在加载' })).toBeNull()
  })

  it('R2 P1-03: stale page-2 response cannot regress unreadSummary or resurrect read rows under unreadOnly, and multi-page refresh revalidates page 2', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => makeRow(i))
    const staleReadRow = makeRow(25, { title: '已被他端读完的工单25' })
    const stalePage2 = [makeRow(20), staleReadRow, makeRow(26)]
    const freshPage2 = [makeRow(20), makeRow(26)]
    const freshPage2AfterRead26 = [makeRow(20)]

    const page2Deferred = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(page1, {
        hasMore: true,
        nextCursor: 'c-1',
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
      }))
      // Delayed stale page 2
      .mockImplementationOnce(() => page2Deferred.promise)
      // Background refresh returns 45 unread BEFORE stale page 2 settles
      .mockResolvedValueOnce(inboxResponse(page1, {
        hasMore: true,
        nextCursor: 'c-1-fresh',
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
      }))
      // Transparent fresh refetch of page 2 (without row 25, unread=45)
      .mockResolvedValueOnce(inboxResponse(freshPage2, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
      }))
      // Subsequent background refresh on 2 loaded pages under unreadOnly=true revalidates BOTH pages -> drops row 26!
      .mockResolvedValueOnce(inboxResponse(page1, {
        hasMore: true,
        nextCursor: 'c-1-v2',
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 44, platformTicketUnread: 0, totalUnread: 44 },
      }))
      .mockResolvedValueOnce(inboxResponse(freshPage2AfterRead26, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 44, platformTicketUnread: 0, totalUnread: 44 },
      }))

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('support-all-unread')).toHaveTextContent('46')

    // Start page 2 (held)
    fireEvent.click(await screen.findByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // Complete background refresh with totalUnread=45
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.getByTestId('support-all-unread')).toHaveTextContent('45'))

    // Release stale page 2 (unread=46, contains staleReadRow) -> MUST NOT regress 45->46 or render staleReadRow!
    await act(async () => {
      page2Deferred.resolve(inboxResponse(stalePage2, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
      }))
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('45')
    expect(screen.queryByText('已被他端读完的工单25')).toBeNull()
    expect(screen.getByText('会话店铺 26')).toBeInTheDocument()

    // Next background refresh revalidates both loaded filtered pages and removes newly read row 26!
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.getByTestId('support-all-unread')).toHaveTextContent('44'))
    expect(screen.queryByText('会话店铺 26')).toBeNull()
    expect(screen.getByText('会话店铺 20')).toBeInTheDocument()
  })

  it('R2 P1-04: bridges >1 full page (21+) of brand-new arrivals via fresh cursor so all 67 conversations stay reachable with zero gap', async () => {
    const oldRows = Array.from({ length: 46 }, (_, i) => makeRow(100 + i, { title: `旧会话 ${i}` }))
    const newArrivals = Array.from({ length: 21 }, (_, i) => makeRow(i, {
      title: `新到达 ${i}`,
      lastVisibleActivityAt: new Date(Date.UTC(2026, 11, 24, 9, 0, 0) - i * 1000).toISOString(),
    }))
    const all67 = [...newArrivals, ...oldRows]

    let currentScrollY = 300
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    supportApi.listSupportInbox
      // Initial page 1 of old 46
      .mockResolvedValueOnce(inboxResponse(oldRows.slice(0, 20), { hasMore: true, nextCursor: 'old-c1' }))
      // Background refresh page 1: 20 brand-new arrivals (discontinuous with oldRows[0]!)
      .mockResolvedValueOnce(inboxResponse(all67.slice(0, 20), { hasMore: true, nextCursor: 'fresh-c1' }))
      // Auto gap-bridge page 2 via fresh-c1: [newArrivals[20], oldRows[0..18]]
      .mockResolvedValueOnce(inboxResponse(all67.slice(20, 40), { hasMore: true, nextCursor: 'fresh-c2' }))
      // Auto prevTail revalidation page 3 via fresh-c2: [oldRows[19..38]] -> covers prevTail (oldRows[19])!
      .mockResolvedValueOnce(inboxResponse(all67.slice(40, 60), { hasMore: true, nextCursor: 'fresh-c3' }))
      // Final loadMore via fresh-c3 -> oldRows[39..45]
      .mockResolvedValueOnce(inboxResponse(all67.slice(60, 67), { hasMore: false, nextCursor: null }))

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('旧会话 0')).toBeInTheDocument()

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })

    await screen.findByTestId('support-inbox-new-pill')
    // 21st new arrival AND old bottom row MUST both be freshly bridged immediately (zero gap!)
    expect(screen.getByText('新到达 20')).toBeInTheDocument()
    expect(screen.getByText('旧会话 19')).toBeInTheDocument()

    // Continue loading until hasMore=false -> ALL 67 rows present!
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await screen.findByText('旧会话 45')
    expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(67)
  })

  it('R2 P1-05: marking row 0 read under unreadOnly while scrolled down compensates scroll cleanly with ZERO false new-message pill', async () => {
    const rows = Array.from({ length: 22 }, (_, i) => makeRow(i, { title: `未读会话 ${i}` }))
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(rows.slice(0, 20), { hasMore: true, nextCursor: 'c-1' }))
      // Row 0 marked read elsewhere -> [1..20]
      .mockResolvedValueOnce(inboxResponse(rows.slice(1, 21), { hasMore: true, nextCursor: 'c-1-after' }))

    let currentScrollY = 560
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('未读会话 10')).toBeInTheDocument()
    const beforeScrollY = currentScrollY

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByText('未读会话 0')).toBeNull())

    // Scroll compensated by -70px so reading anchor stays at exact same pixel AND zero false pill!
    expect(currentScrollY).toBe(beforeScrollY - 70)
    expect(screen.queryByTestId('support-inbox-new-pill')).toBeNull()
  })

  it('R2 P2-06: stale loadMore completion from previous filter cannot unlock newer in-flight loadMore button', async () => {
    const oldLoadMore = deferred<UnifiedInboxResponse>()
    const newLoadMore = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse([makeRow(0)], { hasMore: true, nextCursor: 'c-all-1' }))
      .mockImplementationOnce(() => oldLoadMore.promise)
      .mockResolvedValueOnce(inboxResponse([makeRow(1)], { hasMore: true, nextCursor: 'c-active-1' }))
      .mockImplementationOnce(() => newLoadMore.promise)

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    // Start loadMore under status=all (held)
    fireEvent.click(await screen.findByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // Switch filter to status=active via filter sheet
    fireEvent.click(screen.getByTestId('support-inbox-filter-btn'))
    fireEvent.click(await screen.findByTestId('inbox-filter-status-active'))
    fireEvent.click(screen.getByTestId('inbox-filter-apply'))
    expect(await screen.findByText('会话店铺 1')).toBeInTheDocument()

    // Start new loadMore under status=active (held) -> button disabled
    const activeBtn = screen.getByTestId('support-inbox-load-more')
    fireEvent.click(activeBtn)
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))
    expect(screen.getByTestId('support-inbox-load-more')).toBeDisabled()

    // Release OLD loadMore -> button MUST REMAIN DISABLED!
    await act(async () => {
      oldLoadMore.resolve(inboxResponse([makeRow(99)], { hasMore: false, nextCursor: null }))
    })
    expect(screen.getByTestId('support-inbox-load-more')).toBeDisabled()

    // Clicking disabled button must NOT fire a 5th request
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4)

    // Release NEW loadMore -> appends cleanly
    await act(async () => {
      newLoadMore.resolve(inboxResponse([makeRow(2)], { hasMore: false, nextCursor: null }))
    })
    expect(await screen.findByText('会话店铺 2')).toBeInTheDocument()
  })

  it('R2 P2-07: synchronizes q bidirectionally with URL on clear and history navigation', async () => {
    supportApi.listSupportInbox.mockResolvedValue(inboxResponse([baseAfterSales]))

    let navFn!: ReturnType<typeof useNavigate>
    let currentSearch = ''
    function RouterSpy() {
      navFn = useNavigate()
      currentSearch = useLocation().search
      return null
    }

    render(
      <MemoryRouter initialEntries={['/support?q=%E5%BA%97%E9%93%BA+1']}>
        <RouterSpy />
        <SupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(supportApi.listSupportInbox).toHaveBeenCalledWith(expect.objectContaining({ q: '店铺 1' }))
    })
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('店铺 1')

    // Clear search -> removes `q` from browser URL immediately
    fireEvent.click(screen.getByTestId('support-inbox-search-clear'))
    await waitFor(() => {
      expect(new URLSearchParams(currentSearch).has('q')).toBe(false)
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(expect.objectContaining({ q: undefined }))
    })

    // History navigation to `/support?q=店铺+4&channel=after_sales` -> updates BOTH input AND API query!
    await act(async () => {
      navFn('/support?q=%E5%BA%97%E9%93%BA+4&channel=after_sales')
    })
    await waitFor(() => {
      expect(screen.getByTestId('support-inbox-search')).toHaveValue('店铺 4')
      expect(screen.getByTestId('support-channel-aftersales')).toHaveAttribute('aria-selected', 'true')
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(
        expect.objectContaining({ channel: 'after_sales', q: '店铺 4' }),
      )
    })
  })

  it('R2 P2-08: synchronously removes open filter drawer portal and unsaved draft from document.body on Commit #1 during account switch', async () => {
    supportApi.listSupportInbox.mockResolvedValueOnce(inboxResponse([baseAfterSales]))

    const bodySnapshotsAfterSwitch: Array<{ hasDrawer: boolean; closedChecked: string | null }> = []
    let switched = false

    render(
      <Profiler
        id="unified-support-drawer-switch"
        onRender={() => {
          if (switched) {
            const drawer = document.body.querySelector('[data-testid="support-inbox-filter-sheet"]')
            const closedRadio = document.body.querySelector('[data-testid="inbox-filter-status-closed"]')
            bodySnapshotsAfterSwitch.push({
              hasDrawer: drawer !== null,
              closedChecked: closedRadio?.getAttribute('aria-checked') ?? null,
            })
          }
        }}
      >
        <MemoryRouter initialEntries={['/support?q=SECRET_URL_Q']}>
          <SupportPage />
        </MemoryRouter>
      </Profiler>,
    )

    expect(await screen.findByText('星河小店')).toBeInTheDocument()

    // Open filter drawer and pick unsaved draft `已关闭` (without applying)
    fireEvent.click(screen.getByTestId('support-inbox-filter-btn'))
    const closedBtn = await screen.findByTestId('inbox-filter-status-closed')
    fireEvent.click(closedBtn)
    expect(closedBtn).toHaveAttribute('aria-checked', 'true')
    expect(document.body.querySelector('[data-testid="support-inbox-filter-sheet"]')).not.toBeNull()

    // Switch accounts in same SPA runtime while keeping Account B fetch pending
    supportApi.listSupportInbox.mockReturnValue(new Promise(() => {}))
    switched = true

    await act(async () => {
      useAuthStore.setState({
        user: { id: 303, email: 'c@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
        accessToken: 'tok-c',
        sessionId: 'sid-c',
        isLoggedIn: true,
        authEpoch: 3,
      })
    })

    expect(bodySnapshotsAfterSwitch.length).toBeGreaterThan(0)
    for (const snap of bodySnapshotsAfterSwitch) {
      expect(snap.hasDrawer).toBe(false)
      expect(snap.closedChecked).toBeNull()
    }
    expect(document.body.querySelector('[data-testid="support-inbox-filter-sheet"]')).toBeNull()
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('')
    // Account B's request MUST NOT carry Account A's `?q=SECRET_URL_Q`
    expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(expect.objectContaining({ q: undefined }))
  })

  it('R3 R2-01: independent refreshSupportUnread() (even when background inbox 500s) invalidates held page-2 pagination and reconciles freshly from top', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => makeRow(i))
    const staleReadRow = makeRow(25, { title: '独立汇总刷新前已读工单25' })
    const stalePage2 = [makeRow(20), staleReadRow, makeRow(26)]
    const freshPage2 = [makeRow(20), makeRow(26)]
    const page2Deferred = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(page1, {
        hasMore: true,
        nextCursor: 'c-1',
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
      }))
      // Held stale page 2
      .mockImplementationOnce(() => page2Deferred.promise)
      // Accompanying background inbox refresh fails with 500
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '临时失败' } } } })
      // Automatic top reconciliation (R8-02): fresh page 1 + fresh page 2
      .mockResolvedValueOnce(inboxResponse(page1, {
        hasMore: true,
        nextCursor: 'c-1-fresh',
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
      }))
      .mockResolvedValueOnce(inboxResponse(freshPage2, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
      }))

    supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 45,
      platformTicketUnread: 0,
      totalUnread: 45,
    })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('support-all-unread')).toHaveTextContent('46')

    // Start page 2 (held)
    fireEvent.click(await screen.findByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // Independent refreshSupportUnread succeeds (45) while background inbox refresh returns 500
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('45')

    // Release stale page 2 (46 unread, contains read row 25) -> MUST NOT render row 25, MUST reconcile from top!
    await act(async () => {
      page2Deferred.resolve(inboxResponse(stalePage2, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
      }))
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('45')
    expect(screen.queryByText('独立汇总刷新前已读工单25')).toBeNull()
    expect(screen.getByText('会话店铺 26')).toBeInTheDocument()
  })

  it('R3 R2-03: background refresh restarts cleanly against live state instead of discarding a newer page 3 loaded while background page 2 was delayed', async () => {
    const all60 = Array.from({ length: 60 }, (_, i) => makeRow(i, { title: `会话 ${i}` }))
    const bgPage2Deferred = deferred<UnifiedInboxResponse>()

    supportApi.listSupportInbox
      // Initial page 1 + user loadMore page 2 (40 rows)
      .mockResolvedValueOnce(inboxResponse(all60.slice(0, 20), { hasMore: true, nextCursor: 'after:19' }))
      .mockResolvedValueOnce(inboxResponse(all60.slice(20, 40), { hasMore: true, nextCursor: 'after:39' }))
      // Background refresh page 1 succeeds, background page 2 is held!
      .mockResolvedValueOnce(inboxResponse(all60.slice(0, 20), { hasMore: true, nextCursor: 'after:19' }))
      .mockImplementationOnce(() => bgPage2Deferred.promise)
      // While bg page 2 is held, user clicks loadMore -> page 3 succeeds (60 rows, including 会话 55)!
      .mockResolvedValueOnce(inboxResponse(all60.slice(40, 60), { hasMore: false, nextCursor: null }))
      // After bg page 2 resolves, stale bg1 restarts cleanly as fresh bg2 covering all 3 loaded pages!
      .mockResolvedValueOnce(inboxResponse(all60.slice(0, 20), { hasMore: true, nextCursor: 'after:19' }))
      .mockResolvedValueOnce(inboxResponse(all60.slice(20, 40), { hasMore: true, nextCursor: 'after:39' }))
      .mockResolvedValueOnce(inboxResponse(all60.slice(40, 60), { hasMore: false, nextCursor: null }))

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('会话 0')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('会话 39')).toBeInTheDocument()

    // Trigger background refresh (page 1 resolves, page 2 is held)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

    // User loads page 3 while bg page 2 is still in flight -> 60 rows displayed
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('会话 55')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(60)

    // Release delayed bg page 2 -> MUST NOT shrink to 40; fresh trailing bg2 keeps all 60 rows (会话 55 stays present)!
    await act(async () => {
      bgPage2Deferred.resolve(inboxResponse(all60.slice(20, 40), { hasMore: true, nextCursor: 'after:39' }))
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(8))
    expect(screen.getByText('会话 55')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(60)
  })

  it('R3 R2-04: ordinary refresh preserves all 7 loaded pages (140 rows) under status=active without truncating to 6 pages', async () => {
    const all160 = Array.from({ length: 160 }, (_, i) => makeRow(i, { title: `进行中会话 ${i}` }))
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string; limit?: number }) => {
      const limit = params?.limit ?? 20
      let start = 0
      if (params?.cursor) {
        const m = /^after:(\d+)$/.exec(params.cursor)
        start = m ? Number(m[1]) + 1 : all160.length
      }
      const slice = all160.slice(start, start + limit)
      const hasMore = start + limit < all160.length
      const nextCursor = hasMore && slice.length > 0 ? `after:${start + slice.length - 1}` : null
      return inboxResponse(slice, { hasMore, nextCursor })
    })

    render(
      <MemoryRouter initialEntries={['/support?status=active']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('进行中会话 0')).toBeInTheDocument()
    for (let page = 2; page <= 7; page += 1) {
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText(`进行中会话 ${page * 20 - 1}`)).toBeInTheDocument()
    }
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(140)

    const callsBefore = supportApi.listSupportInbox.mock.calls.length
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBe(callsBefore + 7))
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(140)
    expect(screen.getByText('进行中会话 139')).toBeInTheDocument()
  })

  it('R3 R2-05: unfiltered multi-page refresh revalidates page-2 unread badges and readByCounterparty cues', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => makeRow(i, {
      title: `全量会话 ${i}`,
      unreadCount: i === 25 ? 2 : 0,
      readByCounterparty: false,
    }))
    let updatedRow25 = false

    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string; limit?: number }) => {
      const limit = params?.limit ?? 20
      const start = params?.cursor === 'after:19' ? 20 : 0
      const dataset = rows.map((row, idx) =>
        idx === 25 && updatedRow25
          ? { ...row, unreadCount: 0, readByCounterparty: true }
          : row,
      )
      const slice = dataset.slice(start, start + limit)
      const hasMore = start + limit < dataset.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore ? 'after:19' : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: updatedRow25 ? 0 : 2, platformTicketUnread: 0, totalUnread: updatedRow25 ? 0 : 2 },
      })
    })

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('全量会话 0')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('全量会话 25')).toBeInTheDocument()

    const row25Before = screen.getByText('全量会话 25').closest('li')!
    expect(within(row25Before).getByTestId('im-row-unread')).toHaveTextContent('2')
    expect(within(row25Before).queryByTestId('im-row-read-cue')).toBeNull()

    // Mark row 25 read & counterparty-read without changing its timestamp/order -> cs.buyer must update page 2!
    updatedRow25 = true
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })

    await waitFor(() => {
      const row25After = screen.getByText('全量会话 25').closest('li')!
      expect(within(row25After).queryByTestId('im-row-unread')).toBeNull()
      expect(within(row25After).getByTestId('im-row-read-cue')).toHaveTextContent('已读')
    })
  })

  it('R4 R3-01: stale held background page 2 cannot resurrect read row 25 after newer manual loadMore OR independent refreshSupportUnread', async () => {
    const base46 = Array.from({ length: 46 }, (_, i) => makeRow(i, { title: `未读项 ${i}` }))
    const arrival47 = makeRow(47, {
      key: 'support:4700',
      sourceId: 4700,
      title: '新到未读 47',
      lastVisibleActivityAt: '2026-12-24T09:00:00.000Z',
    })
    const staleDataset47 = [arrival47, ...base46]
    const freshDataset46 = staleDataset47.filter((r) => r.title !== '未读项 25')

    const sliceDataset = (dataset: UnifiedInboxItem[], cursor?: string) => {
      let start = 0
      if (cursor) {
        const idx = dataset.findIndex((r) => r.key === cursor)
        start = idx >= 0 ? idx + 1 : dataset.length
      }
      const slice = dataset.slice(start, start + 20)
      const hasMore = start + 20 < dataset.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore && slice.length > 0 ? slice[slice.length - 1].key : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: dataset.length, platformTicketUnread: 0, totalUnread: dataset.length },
      })
    }

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    // Variant A: manual loadMore commits without row 25 while bg page 2 (containing row 25) is held
    const heldBgPage2A = deferred<UnifiedInboxResponse>()
    let phaseA: 'initial' | 'bg_hold' | 'fresh' = 'initial'
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (phaseA === 'initial') return sliceDataset(base46, params?.cursor)
      if (phaseA === 'bg_hold') {
        if (!params?.cursor) return sliceDataset(staleDataset47)
        if (params.cursor === staleDataset47[19].key) {
          phaseA = 'fresh'
          return heldBgPage2A.promise
        }
        return sliceDataset(freshDataset46, params?.cursor)
      }
      return sliceDataset(freshDataset46, params?.cursor)
    })

    const firstRender = render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('未读项 0')).toBeInTheDocument()

    // Trigger bg refresh (holds page 2 with stale row 25)
    phaseA = 'bg_hold'
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    // Manual loadMore finishes with fresh dataset (no row 25, badge=46)
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(screen.getByTestId('support-all-unread')).toHaveTextContent('46'))
    expect(screen.queryByText('未读项 25')).toBeNull()

    // Release stale held bg page 2 containing row 25 -> MUST be discarded & revalidated freshly!
    await act(async () => {
      heldBgPage2A.resolve(sliceDataset(staleDataset47, staleDataset47[19].key))
    })
    expect(await screen.findByText('新到未读 47')).toBeInTheDocument()
    expect(screen.queryByText('未读项 25')).toBeNull()
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('46')

    firstRender.unmount()

    // Variant B: independent refreshSupportUnread commits (46) while bg page 2 (containing row 25) is held
    vi.resetAllMocks()
    const heldBgPage2B = deferred<UnifiedInboxResponse>()
    let phaseB: 'initial' | 'bg_hold' | 'fresh' = 'initial'
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (phaseB === 'initial') return sliceDataset(base46, params?.cursor)
      if (phaseB === 'bg_hold') {
        if (!params?.cursor) return sliceDataset(staleDataset47)
        if (params.cursor === staleDataset47[19].key) {
          phaseB = 'fresh'
          return heldBgPage2B.promise
        }
      }
      return sliceDataset(freshDataset46, params?.cursor)
    })
    supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 46,
      platformTicketUnread: 0,
      totalUnread: 46,
    })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('未读项 0')).toBeInTheDocument()

    phaseB = 'bg_hold'
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })

    await act(async () => {
      heldBgPage2B.resolve(sliceDataset(staleDataset47, staleDataset47[19].key))
    })
    expect(await screen.findByText('新到未读 47')).toBeInTheDocument()
    expect(screen.queryByText('未读项 25')).toBeNull()
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('46')
    currentScrollY = 0
  })

  it('R4 R3-02: displacing 4+ top visible candidates still anchors surviving visible rows cleanly and surfaces new-message pill', async () => {
    const rows = Array.from({ length: 24 }, (_, i) => makeRow(i, { title: `可见行 ${i}` }))
    let currentScrollY = 630
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    const arrival = makeRow(99, {
      key: 'support:9999',
      sourceId: 9999,
      title: '顶插新会话',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    // Case 1: rows 9..12 (4 top visible rows!) marked read + 1 arrival at index 0 -> net -3 rows above row 13 (-210px)!
    const afterFourRemoved = [
      arrival,
      ...rows.slice(0, 9),
      ...rows.slice(13, 24),
    ]
    // Case 2: next 4 top visible rows (13..16) promoted to indices 0..3 ALONE -> net 0 rows above row 17, pill MUST appear!
    const promoted13to16 = rows.slice(13, 17).map((r, i) => ({
      ...r,
      lastVisibleActivityAt: new Date(Date.UTC(2026, 11, 24, 11, 0, 0) - i * 1000).toISOString(),
      unreadCount: r.unreadCount + 1,
    }))
    const afterFourPromotedAlone = [
      ...promoted13to16,
      arrival,
      ...rows.slice(0, 9),
      ...rows.slice(17, 24),
    ]

    // Case 1 returns 20 items whose tail (row 22) is already older than prevTail (row 19) -> 1 call!
    // Case 2 promotes rows 13..16 alone -> tail is still row 22 (=== prevTail) -> 1 call!
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(rows.slice(0, 20), { hasMore: true, nextCursor: 'after:19' }))
      .mockResolvedValueOnce(inboxResponse(afterFourRemoved.slice(0, 20), { hasMore: true, nextCursor: 'after:22' }))
      .mockResolvedValueOnce(inboxResponse(afterFourPromotedAlone.slice(0, 20), { hasMore: true, nextCursor: 'after:22' }))

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('可见行 14')).toBeInTheDocument()

    // 1) Mark rows 9..12 read + insert 1 arrival -> row 13 survives (moves 13->10, delta -210px)
    const beforeY1 = currentScrollY
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await screen.findByTestId('support-inbox-new-pill')
    expect(currentScrollY).toBe(beforeY1 - 210)

    // Dismiss pill via manual top click then scroll back down to rows 13..22
    fireEvent.click(screen.getByTestId('support-inbox-new-pill'))
    expect(screen.queryByTestId('support-inbox-new-pill')).toBeNull()
    currentScrollY = 700 // rows 10..19 (i.e. rows 13..22) visible

    // 2) Promote rows 13..16 alone (zero new arrivals) -> row 17 survives at exact same index (delta 0px) AND pill MUST show!
    const beforeY2 = currentScrollY
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await screen.findByTestId('support-inbox-new-pill')
    expect(currentScrollY).toBe(beforeY2)
  })

  it('R4 R3-03: single-flight background reconciliation coalesces overlapping polls so slow 7-page refresh commits without starving', async () => {
    const all160 = Array.from({ length: 160 }, (_, i) => makeRow(i, { title: `慢速活跃会话 ${i}` }))
    let updatedFirst = false
    const slowGates: Array<ReturnType<typeof deferred<void>>> = []
    let gateSlowSync = false

    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string; limit?: number }) => {
      if (gateSlowSync) {
        const g = deferred<void>()
        slowGates.push(g)
        await g.promise
      }
      const limit = params?.limit ?? 20
      let start = 0
      if (params?.cursor) {
        const m = /^after:(\d+)$/.exec(params.cursor)
        start = m ? Number(m[1]) + 1 : all160.length
      }
      const dataset = updatedFirst
        ? [{ ...all160[0], title: '已更新首条会话', lastVisibleActivityAt: '2026-12-24T12:00:00.000Z' }, ...all160.slice(1)]
        : all160
      const slice = dataset.slice(start, start + limit)
      const hasMore = start + limit < dataset.length
      const nextCursor = hasMore && slice.length > 0 ? `after:${start + slice.length - 1}` : null
      return inboxResponse(slice, { hasMore, nextCursor })
    })

    render(
      <MemoryRouter initialEntries={['/support?status=active']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('慢速活跃会话 0')).toBeInTheDocument()
    for (let page = 2; page <= 7; page += 1) {
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText(`慢速活跃会话 ${page * 20 - 1}`)).toBeInTheDocument()
    }

    // Start slow 7-page background refresh and fire multiple overlapping polls mid-flight
    updatedFirst = true
    gateSlowSync = true
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })

    for (let p = 0; p < 7; p += 1) {
      await waitFor(() => expect(slowGates.length).toBe(p + 1))
      if (p === 2 || p === 5) {
        // Overlapping periodic polls MUST coalesce into a single trailing refresh instead of aborting this run!
        await act(async () => {
          getInvalidationScheduler().publishNow('cs.buyer')
        })
      }
      await act(async () => {
        slowGates[p].resolve()
      })
    }

    // First 7-page refresh MUST commit without starving!
    expect(await screen.findByText('已更新首条会话')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(140)

    // Unblock trailing refresh cleanly so no dangling promises remain
    gateSlowSync = false
    await act(async () => {
      slowGates.forEach((g) => g.resolve())
    })
  })

  it('R5 R4-02: continuous cs.buyer arrivals accompanied by navbar refreshSupportUnread() commit forward progress without starving', async () => {
    const base160 = Array.from({ length: 160 }, (_, i) => makeRow(i, { title: `持续事件会话 ${i}` }))
    let arrivalsCount = 0
    const slowGates: Array<ReturnType<typeof deferred<void>>> = []
    let gateSlowSync = false

    const buildDataset = () => {
      const arrivals = Array.from({ length: arrivalsCount }, (_, idx) => {
        const n = arrivalsCount - idx
        return makeRow(5000 + n, {
          key: `support:${5000 + n}`,
          sourceId: 5000 + n,
          title: `持续新到 #${n}`,
          lastVisibleActivityAt: new Date(Date.UTC(2026, 11, 24, 12, 0, 0) + n * 1000).toISOString(),
        })
      })
      return [...arrivals, ...base160]
    }

    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string; limit?: number }) => {
      if (gateSlowSync) {
        const g = deferred<void>()
        slowGates.push(g)
        await g.promise
      }
      const dataset = buildDataset()
      const limit = params?.limit ?? 20
      let start = 0
      if (params?.cursor) {
        const found = dataset.findIndex((r) => r.key === params.cursor)
        start = found >= 0 ? found + 1 : dataset.length
      }
      const slice = dataset.slice(start, start + limit)
      const hasMore = start + limit < dataset.length
      const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1].key : null
      return inboxResponse(slice, {
        hasMore,
        nextCursor,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: dataset.length, platformTicketUnread: 0, totalUnread: dataset.length },
      })
    })
    supportApi.getSupportUnreadSummary.mockImplementation(async () => {
      const total = 160 + arrivalsCount
      return { preSalesUnread: 0, afterSalesUnread: total, platformTicketUnread: 0, totalUnread: total }
    })

    render(
      <MemoryRouter initialEntries={['/support?status=active']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('持续事件会话 0')).toBeInTheDocument()
    for (let p = 2; p <= 7; p += 1) {
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText(`持续事件会话 ${p * 20 - 1}`)).toBeInTheDocument()
    }

    // Begin slow 7-page refresh on arrival #1; on EVERY page completion, simulate a new arrival + navbar refreshSupportUnread() + cs.buyer!
    arrivalsCount = 1
    gateSlowSync = true
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
      await useAppStore.getState().refreshSupportUnread()
    })

    // 7 loaded pages + 1 new arrival at top -> 8 pages needed to cover prevTail (base160[139]).
    for (let p = 0; p < 8; p += 1) {
      await waitFor(() => expect(slowGates.length).toBe(p + 1))
      if (p === 1 || p === 3 || p === 5) {
        arrivalsCount += 1
        await act(async () => {
          getInvalidationScheduler().publishNow('cs.buyer')
          await useAppStore.getState().refreshSupportUnread()
        })
      }
      await act(async () => {
        slowGates[p].resolve()
      })
    }

    // Batch 1 MUST commit forward progress (持续新到 #1 appears immediately after 7 pages, NEVER starved!)
    // AND nav badge MUST NOT regress below the latest 164 total!
    expect(await screen.findByText('持续新到 #1')).toBeInTheDocument()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(164)

    // Unblock coalesced trailing refresh -> surfaces latest 持续新到 #4 cleanly!
    gateSlowSync = false
    await act(async () => {
      slowGates.forEach((g) => g.resolve())
    })
    expect(await screen.findByText('持续新到 #4')).toBeInTheDocument()
  })

  it('R6 R5-01 & R5-02: never commits known-stale unreadOnly batch even after retry budget exhaustion OR when +1 arrival and -1 read cancel out (47 -> 47)', async () => {
    const base46 = Array.from({ length: 46 }, (_, i) => makeRow(i, { title: `未读条目 ${i}` }))
    const arrival47 = makeRow(47, {
      key: 'support:4700',
      sourceId: 4700,
      title: '新到47',
      lastVisibleActivityAt: '2026-12-24T09:00:00.000Z',
    })
    const arrival48 = makeRow(48, {
      key: 'support:4800',
      sourceId: 4800,
      title: '抵消新到48',
      lastVisibleActivityAt: '2026-12-24T09:01:00.000Z',
    })

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    const sliceOf = (ds: UnifiedInboxItem[], cursor?: string) => {
      let start = 0
      if (cursor) {
        const idx = ds.findIndex((r) => r.key === cursor)
        start = idx >= 0 ? idx + 1 : ds.length
      }
      const slice = ds.slice(start, start + 20)
      const hasMore = start + 20 < ds.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore && slice.length > 0 ? slice[slice.length - 1].key : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: ds.length, platformTicketUnread: 0, totalUnread: ds.length },
      })
    }

    // --- Part A (R5-02): +1 arrival and -1 read cancel out to identical 47 -> 47 total ---
    const stale47 = [arrival47, ...base46]
    const mixed47 = [arrival48, arrival47, ...base46.filter((r) => r.title !== '未读条目 25')]
    const heldMixedPage2 = deferred<UnifiedInboxResponse>()
    let phase: 'init' | 'hold_mixed' | 'fail_after' = 'init'

    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (phase === 'init') return sliceOf(base46, params?.cursor)
      if (phase === 'hold_mixed') {
        if (!params?.cursor) return sliceOf(stale47)
        if (params.cursor === stale47[19].key) {
          phase = 'fail_after'
          return heldMixedPage2.promise
        }
      }
      throw { response: { status: 500, data: { error: { message: '后续刷新失败' } } } }
    })
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 47,
      platformTicketUnread: 0,
      totalUnread: 47,
    })

    const r = render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('未读条目 0')).toBeInTheDocument()
    // R5-03: document root disables native scroll anchoring while SupportPage is mounted
    expect(document.documentElement.style.overflowAnchor).toBe('none')

    phase = 'hold_mixed'
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    // Mark row 25 read AND insert arrival48 so aggregate stays 47 -> 47, commit summary via refreshSupportUnread
    expect(mixed47.length).toBe(47)
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })
    // Release stale held page 2 containing row 25 -> MUST be rejected even though total stayed 47 -> 47 (and trailing 500s)!
    await act(async () => {
      heldMixedPage2.resolve(sliceOf(stale47, stale47[19].key))
    })
    await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(4))
    expect(screen.queryByText('未读条目 25')).toBeNull()

    r.unmount()
    expect(document.documentElement.style.overflowAnchor).toBe('')

    // --- Part B (R5-01): 4 consecutive paused stale batches (exhausting MAX_STALE_BG_RETRIES=3) NEVER commit row 25 ---
    vi.resetAllMocks()
    const datasets = [
      [arrival47, ...base46], // 47 (batch 1)
      [arrival47, ...base46.filter((x) => x.title !== '未读条目 45')], // 46 (batch 2)
      [arrival47, ...base46.filter((x) => !['未读条目 45', '未读条目 44'].includes(x.title))], // 45 (batch 3)
      [arrival47, ...base46.filter((x) => !['未读条目 45', '未读条目 44', '未读条目 43'].includes(x.title))], // 44 (batch 4, still has row 25!)
    ]
    const heldGates = [
      deferred<UnifiedInboxResponse>(),
      deferred<UnifiedInboxResponse>(),
      deferred<UnifiedInboxResponse>(),
      deferred<UnifiedInboxResponse>(),
    ]
    let batchIdx = -1
    let initDone = false
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (!initDone) {
        initDone = true
        return sliceOf(base46)
      }
      if (!params?.cursor) {
        batchIdx += 1
        if (batchIdx >= datasets.length) {
          throw { response: { status: 500, data: { error: { message: 'trailing 500' } } } }
        }
        return sliceOf(datasets[batchIdx])
      }
      const idx = Math.min(batchIdx, heldGates.length - 1)
      return heldGates[idx].promise
    })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('未读条目 0')).toBeInTheDocument()

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })

    const summariesAfterRead = [46, 45, 44, 43]
    for (let i = 0; i < 4; i += 1) {
      await waitFor(() => expect(batchIdx).toBe(i))
      await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(1 + (i + 1) * 2))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: summariesAfterRead[i],
        platformTicketUnread: 0,
        totalUnread: summariesAfterRead[i],
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      await act(async () => {
        heldGates[i].resolve(sliceOf(datasets[i], datasets[i][19].key))
      })
    }

    // Badge is 43 and row 25 MUST NEVER have been admitted into the DOM even on the 4th stale batch!
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
    expect(screen.queryByText('未读条目 25')).toBeNull()
    currentScrollY = 0
  })

  it('R7 R6-01, R6-02 & R6-03: unreadOnly arrival stream progresses mid-stream, status=active rejects 1->0 stale bg batch, and foreground unreadOnly switch rejects 1->0 stale response', async () => {
    // --- R6-01: unreadOnly=true 7-page list under continuous pure arrival stream commits forward progress ---
    const base160 = Array.from({ length: 160 }, (_, i) => makeRow(i, { title: `未读流 ${i}` }))
    let arrivals = 0
    const slowGates: Array<ReturnType<typeof deferred<void>>> = []
    let gateSlow = false

    const buildStreamDataset = () => {
      const incoming = Array.from({ length: arrivals }, (_, idx) => {
        const n = arrivals - idx
        return makeRow(6000 + n, {
          key: `support:${6000 + n}`,
          sourceId: 6000 + n,
          title: `未读新到 #${n}`,
          lastVisibleActivityAt: new Date(Date.UTC(2026, 11, 24, 12, 0, 0) + n * 1000).toISOString(),
        })
      })
      return [...incoming, ...base160]
    }

    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string; limit?: number }) => {
      if (gateSlow) {
        const g = deferred<void>()
        slowGates.push(g)
        await g.promise
      }
      const ds = buildStreamDataset()
      const limit = params?.limit ?? 20
      let start = 0
      if (params?.cursor) {
        const found = ds.findIndex((r) => r.key === params.cursor)
        start = found >= 0 ? found + 1 : ds.length
      }
      const slice = ds.slice(start, start + limit)
      const hasMore = start + limit < ds.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore && slice.length > 0 ? slice[slice.length - 1].key : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: ds.length, platformTicketUnread: 0, totalUnread: ds.length },
      })
    })
    supportApi.getSupportUnreadSummary.mockImplementation(async () => ({
      preSalesUnread: 0,
      afterSalesUnread: 160 + arrivals,
      platformTicketUnread: 0,
      totalUnread: 160 + arrivals,
    }))

    const r1 = render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('未读流 0')).toBeInTheDocument()
    for (let p = 2; p <= 7; p += 1) {
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText(`未读流 ${p * 20 - 1}`)).toBeInTheDocument()
    }

    arrivals = 1
    gateSlow = true
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
      await useAppStore.getState().refreshSupportUnread()
    })

    for (let p = 0; p < 8; p += 1) {
      await waitFor(() => expect(slowGates.length).toBe(p + 1))
      if (p === 1 || p === 3 || p === 5) {
        arrivals += 1
        await act(async () => {
          getInvalidationScheduler().publishNow('cs.buyer')
          await useAppStore.getState().refreshSupportUnread()
        })
      }
      await act(async () => {
        slowGates[p].resolve()
      })
    }
    expect(await screen.findByText('未读新到 #1')).toBeInTheDocument()
    gateSlow = false
    await act(async () => {
      slowGates.forEach((g) => g.resolve())
    })
    r1.unmount()

    // --- R6-02: status=active rejects stale bg page 2 after 1 -> 0 unread summary decrease ---
    vi.resetAllMocks()
    const active46 = Array.from({ length: 46 }, (_, i) => makeRow(i, {
      title: `活跃项 ${i}`,
      unreadCount: i === 25 ? 1 : 0,
    }))
    let scrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') scrollY = opts.top
    })
    const heldR602Page2 = deferred<UnifiedInboxResponse>()
    let r602Stage: 'init' | 'hold' | 'fail' = 'init'
    const sliceActive = (ds: UnifiedInboxItem[], cursor?: string, unreadTotal = 1) => {
      let start = 0
      if (cursor) {
        const idx = ds.findIndex((r) => r.key === cursor)
        start = idx >= 0 ? idx + 1 : ds.length
      }
      const slice = ds.slice(start, start + 20)
      const hasMore = start + 20 < ds.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore && slice.length > 0 ? slice[slice.length - 1].key : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: unreadTotal, platformTicketUnread: 0, totalUnread: unreadTotal },
      })
    }
    const newActiveTop = makeRow(900, {
      key: 'support:9900',
      sourceId: 9900,
      title: '新活跃',
      unreadCount: 0,
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const activeWithTop = [newActiveTop, ...active46]
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (r602Stage === 'init') return sliceActive(active46, params?.cursor, 1)
      if (r602Stage === 'hold') {
        if (!params?.cursor) return sliceActive(activeWithTop, undefined, 1)
        if (params.cursor === activeWithTop[19].key) {
          r602Stage = 'fail'
          return heldR602Page2.promise
        }
      }
      throw { response: { status: 500, data: { error: { message: 'trailing 500' } } } }
    })
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })

    const r2 = render(
      <MemoryRouter initialEntries={['/support?status=active']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('活跃项 0')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

    r602Stage = 'hold'
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(0)

    await act(async () => {
      heldR602Page2.resolve(sliceActive(activeWithTop, activeWithTop[19].key, 1))
    })
    await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(4))
    // Stale batch MUST be rejected: stays at 20 rows, row 25 unread badge `1` NEVER appears!
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
    expect(screen.queryByText('活跃项 25')).toBeNull()
    r2.unmount()

    // --- R6-03: foreground filter toggle to unreadOnly=true rejects stale 1 -> 0 page 1 and refetches ---
    vi.resetAllMocks()
    scrollY = 0
    const heldFgUnread = deferred<UnifiedInboxResponse>()
    supportApi.listSupportInbox
      // Initial status=active load
      .mockResolvedValueOnce(inboxResponse(active46.slice(0, 20), {
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
      }))
      // Held foreground unreadOnly=true response (stale: contains row 25, summary=1)
      .mockImplementationOnce(() => heldFgUnread.promise)
      // Automatic fresh foreground retry returns empty list (summary=0)
      .mockResolvedValueOnce(inboxResponse([], {
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
      }))
    supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })

    render(
      <MemoryRouter initialEntries={['/support?status=active']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('活跃项 0')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('support-inbox-filter-btn'))
    fireEvent.click(await screen.findByTestId('inbox-filter-unread-only'))
    fireEvent.click(screen.getByTestId('inbox-filter-apply'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // Mark row 25 read elsewhere -> summary drops 1 -> 0 while foreground unreadOnly page 1 is held!
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
      getInvalidationScheduler().publishNow('cs.buyer')
    })

    await act(async () => {
      heldFgUnread.resolve(inboxResponse([active46[25]], {
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
      }))
    })

    // Fresh foreground refetch executes automatically -> EmptyState shown, row 25 NEVER admitted!
    expect(await screen.findByText('未找到匹配的会话')).toBeInTheDocument()
    expect(screen.queryByText('活跃项 25')).toBeNull()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(0)
  })

  it('R8 R7-01: earlier arrival (45->46->47) never masks subsequent same-total +1/-1 cancellation (47->47 or 47->47->48) via cs.buyer or independent refreshSupportUnread', async () => {
    const base45 = Array.from({ length: 45 }, (_, i) => makeRow(i, { title: `混合测试项 ${i}` }))
    const arrival46 = makeRow(460, {
      key: 'support:4600',
      sourceId: 4600,
      title: '首到 46',
      lastVisibleActivityAt: '2026-12-24T09:00:00.000Z',
    })
    const arrival47 = makeRow(470, {
      key: 'support:4700',
      sourceId: 4700,
      title: '二到 47',
      lastVisibleActivityAt: '2026-12-24T09:01:00.000Z',
    })
    const ds46 = [arrival46, ...base45]
    const ds47Stale = [arrival47, arrival46, ...base45]

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    const sliceOf = (ds: UnifiedInboxItem[], cursor?: string) => {
      let start = 0
      if (cursor) {
        const idx = ds.findIndex((r) => r.key === cursor)
        start = idx >= 0 ? idx + 1 : ds.length
      }
      const slice = ds.slice(start, start + 20)
      const hasMore = start + 20 < ds.length
      return inboxResponse(slice, {
        hasMore,
        nextCursor: hasMore && slice.length > 0 ? slice[slice.length - 1].key : null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: ds.length, platformTicketUnread: 0, totalUnread: ds.length },
      })
    }

    const runVariant = async (variant: 'cs_buyer' | 'independent_refresh' | 'cancel_then_48') => {
      vi.resetAllMocks()
      const heldP1 = deferred<UnifiedInboxResponse>()
      const heldP2 = deferred<UnifiedInboxResponse>()
      let phase: 'init' | 'hold_p1' | 'hold_p2' | 'fail' = 'init'

      supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
        if (phase === 'init') return sliceOf(base45, params?.cursor)
        if (phase === 'hold_p1' && !params?.cursor) {
          phase = 'hold_p2'
          return heldP1.promise
        }
        if (phase === 'hold_p2' && params?.cursor === ds46[19].key) {
          phase = 'fail'
          return heldP2.promise
        }
        throw { response: { status: 500, data: { error: { message: 'trailing 500' } } } }
      })

      let sawRow25 = false
      const observer = new MutationObserver(() => {
        if (document.body.textContent?.includes('混合测试项 25')) {
          sawRow25 = true
        }
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })

      const rendered = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('混合测试项 0')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

      // 1) Arrival #1 (45->46) starts bg page 1 (held at summary 46)
      phase = 'hold_p1'
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 46,
        platformTicketUnread: 0,
        totalUnread: 46,
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // 2) Arrival #2 commits summary 47 (46->47) before page 1 releases
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 47,
        platformTicketUnread: 0,
        totalUnread: 47,
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })

      // 3) Release page 1 (summary 46) -> proceeds to held page 2 (contains stale unread #25, summary 47)
      await act(async () => {
        heldP1.resolve(sliceOf(ds46))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // 4) Mark #25 read + insert arrival #3 (total stays 47 -> 47 cancellation!)
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 47,
        platformTicketUnread: 0,
        totalUnread: 47,
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        if (variant === 'cs_buyer') {
          getInvalidationScheduler().publishNow('cs.buyer')
        }
      })

      if (variant === 'cancel_then_48') {
        // Even a subsequent 47 -> 48 arrival before page 2 resolves MUST NOT mask the intervening 47 -> 47!
        supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
          preSalesUnread: 0,
          afterSalesUnread: 48,
          platformTicketUnread: 0,
          totalUnread: 48,
        })
        await act(async () => {
          await useAppStore.getState().refreshSupportUnread()
        })
      }

      // 5) Release held stale page 2 (containing #25) while trailing refresh returns 500 -> MUST reject!
      await act(async () => {
        heldP2.resolve(sliceOf(ds47Stale, ds46[19].key))
      })
      await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(4))

      observer.disconnect()
      expect(sawRow25, `R7-01 (${variant}): stale row #25 must NEVER enter DOM`).toBe(false)
      expect(screen.queryByText('混合测试项 25')).toBeNull()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
      rendered.unmount()
    }

    await runVariant('cs_buyer')
    await runVariant('independent_refresh')
    await runVariant('cancel_then_48')
    currentScrollY = 0
  })

  it('R8 R7-02: rejects intra-batch unread decrease (21 -> 20 on page 2 without external summary commits) in both background refresh and manual loadMore with zero transient stale admission', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `旧未读 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: '瞬时已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const ds21 = [row101, ...base20]

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    // --- Variant A: Background multi-page reconciliation (no external refreshSupportUnread commit) ---
    const heldBgP2 = deferred<UnifiedInboxResponse>()
    let bgPhase: 'init' | 'bg_p1' | 'bg_p2' | 'fresh' = 'init'
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
      if (bgPhase === 'init') {
        return inboxResponse(base20, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        })
      }
      if (bgPhase === 'bg_p1' && !params?.cursor) {
        bgPhase = 'bg_p2'
        return inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        })
      }
      if (bgPhase === 'bg_p2' && params?.cursor === ds21[19].key) {
        bgPhase = 'fresh'
        return heldBgP2.promise
      }
      return inboxResponse(base20, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      })
    })

    let sawRow101InBg = false
    let maxRowsObservedInBg = 0
    const bgObserver = new MutationObserver(() => {
      if (document.body.textContent?.includes('瞬时已读 #101')) {
        sawRow101InBg = true
      }
      maxRowsObservedInBg = Math.max(
        maxRowsObservedInBg,
        document.querySelectorAll('[data-testid="support-ticket-row"]').length,
      )
    })
    bgObserver.observe(document.body, { childList: true, subtree: true, characterData: true })

    const rBg = render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('旧未读 0')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

    // Arrival #101 triggers background page 1 (21 unread) -> holds page 2
    bgPhase = 'bg_p1'
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    // #101 marked read BEFORE page 2 resolves (NO external refreshSupportUnread commit!)
    // Page 2 returns remaining older row [base20[19]] with summary=20 -> MUST reject batch!
    await act(async () => {
      heldBgP2.resolve(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      }))
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

    bgObserver.disconnect()
    expect(sawRow101InBg, 'R7-02 bg: already-read #101 must NEVER transiently enter DOM').toBe(false)
    expect(maxRowsObservedInBg, 'R7-02 bg: must NEVER display 21 unread rows alongside summary 20').toBeLessThanOrEqual(20)
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(20)
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
    rBg.unmount()

    // --- Variant B: Manual loadMore intra-batch decrease (page 1 = 21 with #101, page 2 returns summary 20) ---
    vi.resetAllMocks()
    currentScrollY = 0
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      // Manual loadMore page 2 returns remaining older row with summary 20 (proving #101 was read!)
      .mockResolvedValueOnce(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      }))
      // Automatic top reconciliation fetches fresh page 1 without #101
      .mockResolvedValueOnce(inboxResponse(base20, {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      }))

    let maxRowsObservedInLoadMore = 0
    const lmObserver = new MutationObserver(() => {
      maxRowsObservedInLoadMore = Math.max(
        maxRowsObservedInLoadMore,
        document.querySelectorAll('[data-testid="support-ticket-row"]').length,
      )
    })
    lmObserver.observe(document.body, { childList: true, subtree: true })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('瞬时已读 #101')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.queryByText('瞬时已读 #101')).toBeNull())

    lmObserver.disconnect()
    expect(maxRowsObservedInLoadMore, 'R7-02 loadMore: must NEVER render 21 unread rows alongside summary 20').toBeLessThanOrEqual(20)
    expect(screen.getByText('旧未读 19')).toBeInTheDocument()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(20)
  })

  it('R9 R8-01: background reconciliation includes intervening external unread peak (21 -> ext 22 -> page2 21) and rejects stale #101 across cs.buyer and independent refresh', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `基线未读 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: '外部峰值过期 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const ds21 = [row101, ...base20]

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    const runPeakVariant = async (variant: 'cs_buyer' | 'independent_refresh') => {
      vi.resetAllMocks()
      const heldP1 = deferred<UnifiedInboxResponse>()
      let phase: 'init' | 'hold_p1' | 'p2' | 'fail' = 'init'

      supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
        if (phase === 'init') {
          return inboxResponse(base20, {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
          })
        }
        if (phase === 'hold_p1' && !params?.cursor) {
          phase = 'p2'
          return heldP1.promise
        }
        if (phase === 'p2' && params?.cursor === ds21[19].key) {
          phase = 'fail'
          // After #101 is marked read while #102 exists -> server summary dropped 22 -> 21!
          return inboxResponse([base20[19]], {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
          })
        }
        throw { response: { status: 500, data: { error: { message: 'trailing 500' } } } }
      })

      let sawRow101 = false
      const observer = new MutationObserver(() => {
        if (document.body.textContent?.includes('外部峰值过期 #101')) {
          sawRow101 = true
        }
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })

      const rendered = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('基线未读 0')).toBeInTheDocument()

      // 1) Arrival #101 -> summary 21, hold bg page 1
      phase = 'hold_p1'
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 21,
        platformTicketUnread: 0,
        totalUnread: 21,
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // 2) Arrival #102 -> external summary commits 22 while page 1 is still held
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 22,
        platformTicketUnread: 0,
        totalUnread: 22,
      })
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        if (variant === 'cs_buyer') {
          getInvalidationScheduler().publishNow('cs.buyer')
        }
      })

      // 3) #101 marked read; release page 1 (21) -> page 2 returns 21 (< external peak 22) + trailing 500!
      await act(async () => {
        heldP1.resolve(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(4))

      observer.disconnect()
      expect(sawRow101, `R8-01 (${variant}): stale #101 must NEVER enter DOM`).toBe(false)
      expect(screen.queryByText('外部峰值过期 #101')).toBeNull()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
      rendered.unmount()
    }

    await runPeakVariant('cs_buyer')
    await runPeakVariant('independent_refresh')
    currentScrollY = 0
  })

  it('R9 R8-02: manual pagination retains rendered unread baseline across retries and requires top reconciliation on all 4 invalidation variants plus external-peak crossover', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `手动分页旧项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: '首屏已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const ds21 = [row101, ...base20]

    // Variant 1: Independent refreshSupportUnread (21 -> 20) while page 2 is held -> top reconciles cleanly!
    {
      vi.resetAllMocks()
      const heldP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldP2.promise)
        // Top reconciliation after #101 read returns clean 20 rows (hasMore: false)
        .mockResolvedValueOnce(inboxResponse(base20, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 20,
        platformTicketUnread: 0,
        totalUnread: 20,
      })

      let maxRows = 0
      const obs = new MutationObserver(() => {
        maxRows = Math.max(maxRows, document.querySelectorAll('[data-testid="support-ticket-row"]').length)
      })
      obs.observe(document.body, { childList: true, subtree: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('首屏已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      await act(async () => {
        heldP2.resolve(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })
      await waitFor(() => expect(screen.queryByText('首屏已读 #101')).toBeNull())
      obs.disconnect()
      expect(maxRows, 'R8-02 V1: must never show 21 unread rows alongside summary 20').toBeLessThanOrEqual(20)
      expect(screen.getByText('手动分页旧项 19')).toBeInTheDocument()
      r.unmount()
    }

    // Variants 2 & 4: cs.buyer background 500 + reconciliation 500 + 2nd loadMore click 500 + recovery 200
    {
      vi.resetAllMocks()
      const heldP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldP2.promise)
        // Call 3: cs.buyer background refresh -> 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后台失败' } } } })
        // Call 4: top reconciliation triggered by held page 2 -> 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '初次对账失败' } } } })
        // Call 5: 2nd manual loadMore click MUST STILL require top reconciliation (no cursor!) -> 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '再次对账失败' } } } })
        // Call 6: 3rd manual loadMore click -> top reconciliation succeeds cleanly with 20 rows!
        .mockResolvedValueOnce(inboxResponse(base20, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 20,
        platformTicketUnread: 0,
        totalUnread: 20,
      })

      let maxRows = 0
      const obs = new MutationObserver(() => {
        maxRows = Math.max(maxRows, document.querySelectorAll('[data-testid="support-ticket-row"]').length)
      })
      obs.observe(document.body, { childList: true, subtree: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('首屏已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        heldP2.resolve(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })
      expect(await screen.findByText('初次对账失败')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

      // Variant 4: Click load-more AGAIN -> MUST attempt top reconciliation (no cursor!), NOT cursor append!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('再次对账失败')).toBeInTheDocument()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        5,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

      // Recovery: 3rd click reconciles from top -> removes #101, reveals #19, clears error!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(screen.queryByText('首屏已读 #101')).toBeNull())
      obs.disconnect()
      expect(maxRows, 'R8-02 V2/V4: must never admit 21 rows alongside summary 20').toBeLessThanOrEqual(20)
      expect(screen.getByText('手动分页旧项 19')).toBeInTheDocument()
      expect(screen.queryByText('再次对账失败')).toBeNull()
      r.unmount()
    }

    // Variant 3: Successful but delayed background refresh while held page 2 resolves -> ZERO transient 21/20!
    {
      vi.resetAllMocks()
      const heldP2 = deferred<UnifiedInboxResponse>()
      const delayedBg = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldP2.promise)
        .mockImplementationOnce(() => delayedBg.promise)
        .mockResolvedValue(inboxResponse(base20, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 20,
        platformTicketUnread: 0,
        totalUnread: 20,
      })

      let maxRows = 0
      const obs = new MutationObserver(() => {
        maxRows = Math.max(maxRows, document.querySelectorAll('[data-testid="support-ticket-row"]').length)
      })
      obs.observe(document.body, { childList: true, subtree: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('首屏已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // Page 2 resolves BEFORE delayed background refresh completes -> MUST NOT transiently append row 21!
      await act(async () => {
        heldP2.resolve(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

      // Complete delayed background refresh -> clean jump directly to 20 fresh rows without #101!
      await act(async () => {
        delayedBg.resolve(inboxResponse(base20, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })
      await waitFor(() => expect(screen.queryByText('首屏已读 #101')).toBeNull())
      obs.disconnect()
      expect(maxRows, 'R8-02 V3: zero transient 21/20 mismatch while delayed bg is in flight').toBeLessThanOrEqual(20)
      expect(screen.getByText('手动分页旧项 19')).toBeInTheDocument()
      r.unmount()
    }

    // Variant 5 (external-peak crossover): page 1 = 21 (#101), external refresh commits 22 (#102),
    // #101 marked read before manual loadMore page 2 returns 21 (< external peak 22) -> top reconciles!
    {
      vi.resetAllMocks()
      const row102 = makeRow(9102, {
        key: 'support:9102',
        sourceId: 9102,
        title: '跨峰新到 #102',
        lastVisibleActivityAt: '2026-12-24T10:01:00.000Z',
      })
      const fresh21 = [row102, ...base20]
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Manual page 2 returns 21 (< external peak 22!)
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Required top reconciliation (2 pages): [row102, base20[0..18]] + [base20[19]]
        .mockResolvedValueOnce(inboxResponse(fresh21.slice(0, 20), {
          hasMore: true,
          nextCursor: fresh21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 22,
        platformTicketUnread: 0,
        totalUnread: 22,
      })

      let sawStale101With19 = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('首屏已读 #101') && text.includes('手动分页旧项 19')) {
          sawStale101With19 = true
        }
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('首屏已读 #101')).toBeInTheDocument()
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('22')

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('跨峰新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('首屏已读 #101')).toBeNull())
      obs.disconnect()
      expect(sawStale101With19, 'R8-02 crossover: stale #101 must never coexist with appended #19').toBe(false)
      expect(screen.getByText('手动分页旧项 19')).toBeInTheDocument()
      r.unmount()
    }
  })

  it('R10 R9-01: same-dispatch refreshSupportUnread (seq < batchStartUnreadToken) committing 22 during held page 1 (or held page 2) rejects page 2 returning 21', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `同派发基线 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: '同派发已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const ds21 = [row101, ...base20]

    let currentScrollY = 500
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    vi.spyOn(window, 'scrollTo').mockImplementation((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') currentScrollY = opts.top
    })
    const origRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.inboxKey && this.parentElement) {
        const idx = Array.from(this.parentElement.children).indexOf(this)
        const top = idx * 70 - currentScrollY + 100
        return { x: 0, y: top, top, bottom: top + 70, left: 0, right: 600, width: 600, height: 70, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    const runSameDispatchPeak = async (resolveTiming: 'during_page1' | 'during_page2') => {
      vi.resetAllMocks()
      const heldSummary = deferred<{
        preSalesUnread: number
        afterSalesUnread: number
        platformTicketUnread: number
        totalUnread: number
      }>()
      const heldP1 = deferred<UnifiedInboxResponse>()
      const heldP2 = deferred<UnifiedInboxResponse>()
      let phase: 'init' | 'hold_p1' | 'hold_p2' | 'fail' = 'init'

      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldSummary.promise)
      supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) => {
        if (phase === 'init') {
          return inboxResponse(base20, {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
          })
        }
        if (phase === 'hold_p1' && !params?.cursor) {
          phase = 'hold_p2'
          return heldP1.promise
        }
        if (phase === 'hold_p2' && params?.cursor === ds21[19].key) {
          phase = 'fail'
          return heldP2.promise
        }
        throw { response: { status: 500, data: { error: { message: 'trailing 500' } } } }
      })

      let sawRow101 = false
      const observer = new MutationObserver(() => {
        if (document.body.textContent?.includes('同派发已读 #101')) sawRow101 = true
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })

      const rendered = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('同派发基线 0')).toBeInTheDocument()

      // Same-dispatch: navbar refreshSupportUnread reserves seq BEFORE SupportPage's microtask batch token!
      phase = 'hold_p1'
      let pendingNavSummary!: Promise<void>
      await act(async () => {
        pendingNavSummary = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      if (resolveTiming === 'during_page1') {
        await act(async () => {
          heldSummary.resolve({ preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 })
          await pendingNavSummary
        })
      }

      await act(async () => {
        heldP1.resolve(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      if (resolveTiming === 'during_page2') {
        await act(async () => {
          heldSummary.resolve({ preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 })
          await pendingNavSummary
        })

        await act(async () => {
          heldP2.resolve(inboxResponse([base20[19]], {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
          }))
        })
        await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThanOrEqual(4))
      } else {
        // R11-01: during_page1 rejects stale page 1 immediately (Call 3 is the trailing 500 refresh,
        // without even issuing a wasted stale page-2 request!).
        expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(
          expect.not.objectContaining({ cursor: expect.anything() }),
        )
      }

      observer.disconnect()
      expect(sawRow101, `R9-01 (${resolveTiming}): stale #101 must NEVER enter DOM`).toBe(false)
      expect(screen.queryByText('同派发已读 #101')).toBeNull()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
      rendered.unmount()
    }

    await runSameDispatchPeak('during_page1')
    await runSameDispatchPeak('during_page2')
    currentScrollY = 0
  })

  it('R10 R9-02: failed reconciliation persists demonstrated manual-page decrease across stale-token skip and rebound arrival (21 -> 20 -> 500 -> rebound 21)', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `反弹基线 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: '反弹已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: '反弹新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds21Rebound = [row102, ...base20]

    const heldP2 = deferred<UnifiedInboxResponse>()
    supportApi.listSupportInbox
      // Call 1: Initial page 1 with #101 (summary 21)
      .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Old[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      // Call 2: Held manual page 2 (resolves with summary 20 after #101 read!)
      .mockImplementationOnce(() => heldP2.promise)
      // Call 3: Required top reconciliation fails with 500
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '对账失败500' } } } })
      // Call 4 & 5: 2nd Load More click after rebound arrival #102 (total 21!) MUST start from top (no cursor!)
      .mockResolvedValueOnce(inboxResponse(ds21Rebound.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Rebound[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      .mockResolvedValueOnce(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
    // Independent unchanged 21 summary advances supportUnreadAppliedSeq past held page 2's unreadToken!
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 21,
      platformTicketUnread: 0,
      totalUnread: 21,
    })

    let sawStale101With19 = false
    const obs = new MutationObserver(() => {
      const text = document.body.textContent ?? ''
      if (text.includes('反弹已读 #101') && text.includes('反弹基线 19')) {
        sawStale101With19 = true
      }
    })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('反弹已读 #101')).toBeInTheDocument()

    // 1) Start manual Load More (held)
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // 2) Independently commit unchanged 21 -> marks held page 2's unreadToken stale!
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })

    // 3) Release held page 2 with summary 20 -> detects decrease, skips stale summary sync,
    //    latches invalidation on rendered epoch, and top reconciliation returns 500!
    await act(async () => {
      heldP2.resolve(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      }))
    })
    expect(await screen.findByText('对账失败500')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

    // 4) Rebound arrival #102 restores authoritative total back to 21!
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })

    // 5) Click Load More again -> MUST start top reconciliation (NO cursor!), drop #101, show #102 + #19!
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('反弹新到 #102')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('反弹已读 #101')).toBeNull())

    obs.disconnect()
    expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
      4,
      expect.not.objectContaining({ cursor: expect.anything() }),
    )
    expect(sawStale101With19, 'R9-02: stale #101 must NEVER coexist with appended #19').toBe(false)
    expect(screen.getByText('反弹基线 19')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
  })

  it('R11 R10-01: manual pagination folds earlier-requested unread peak (22) committed while page 2 is held and reconciles from top when page 2 reports 21', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `R10手动项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R10旧首条 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R10新首条 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds21Fresh = [row102, ...base20]

    const heldNavSummary = deferred<{
      preSalesUnread: number
      afterSalesUnread: number
      platformTicketUnread: number
      totalUnread: number
    }>()
    const heldManualP2 = deferred<UnifiedInboxResponse>()

    supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldNavSummary.promise)
    supportApi.listSupportInbox
      // Call 1: initial page 1 (21 unread incl. #101)
      .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Old[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      // Call 2: all.visible background inbox refresh -> 500
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后台500' } } } })
      // Call 3: held manual page 2 (resolves with summary 21 after #101 marked read while #102 exists!)
      .mockImplementationOnce(() => heldManualP2.promise)
      // Call 4 & 5: required top reconciliation fetches fresh page 1 + page 2 ([row102, base20[0..18]], [base20[19]])
      .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Fresh[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      .mockResolvedValueOnce(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))

    let sawStale101With19 = false
    const obs = new MutationObserver(() => {
      const text = document.body.textContent ?? ''
      if (text.includes('R10旧首条 #101') && text.includes('R10手动项 19')) {
        sawStale101With19 = true
      }
    })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('R10旧首条 #101')).toBeInTheDocument()

    // 1) Trigger all.visible: navbar summary held (seq precedes Load More!), bg inbox returns 500
    let pendingNav!: Promise<void>
    await act(async () => {
      pendingNav = useAppStore.getState().refreshSupportUnread()
      getInvalidationScheduler().publishNow('all.visible')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // 2) Click Load More -> holds manual page 2 (unreadToken > navbar seq!)
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    // 3) Earlier navbar request resolves with 22 while manual page 2 is still held!
    await act(async () => {
      heldNavSummary.resolve({ preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 })
      await pendingNav
    })
    expect(screen.getByTestId('support-all-unread')).toHaveTextContent('22')

    // 4) Mark #101 read & release manual page 2 reporting 21 (< 22!) -> MUST reconcile from top!
    await act(async () => {
      heldManualP2.resolve(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
    })
    expect(await screen.findByText('R10新首条 #102')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('R10旧首条 #101')).toBeNull())

    obs.disconnect()
    expect(sawStale101With19, 'R10-01: stale #101 must NEVER coexist with appended #19').toBe(false)
    expect(screen.getByText('R10手动项 19')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
  })

  it('R11 R10-02: already-running background refresh started before manual invalidation aborts without committing or clearing invalidation across 500 and rebound arrival', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `R10重叠项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R10重叠已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R10重叠新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds21Rebound = [row102, ...base20]

    const heldManualP2 = deferred<UnifiedInboxResponse>()
    const heldOldBgP1 = deferred<UnifiedInboxResponse>()
    supportApi.listSupportInbox
      // Call 1: initial page 1 (21 unread incl. #101)
      .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Old[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      // Call 2: held manual page 2
      .mockImplementationOnce(() => heldManualP2.promise)
      // Call 3: held already-running background page 1 (captured old #101 snapshot, summary 21)
      .mockImplementationOnce(() => heldOldBgP1.promise)
      // Call 4: queued top reconciliation after bg1 aborts -> returns 500!
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '重叠对账500' } } } })
      // Call 5 & 6: 2nd Load More click after rebound #102 (total 21) MUST start from top (NO cursor!)
      .mockResolvedValueOnce(inboxResponse(ds21Rebound.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Rebound[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
      .mockResolvedValueOnce(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 21,
      platformTicketUnread: 0,
      totalUnread: 21,
    })

    let sawStale101With19 = false
    const obs = new MutationObserver(() => {
      const text = document.body.textContent ?? ''
      if (text.includes('R10重叠已读 #101') && text.includes('R10重叠项 19')) {
        sawStale101With19 = true
      }
    })
    obs.observe(document.body, { childList: true, subtree: true, characterData: true })

    render(
      <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
        <SupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('R10重叠已读 #101')).toBeInTheDocument()

    // 1) Hold manual page 2
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

    // 2) Trigger all.visible: unchanged 21 commits (making manual page 2 token stale) + holds old bg page 1
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
      getInvalidationScheduler().publishNow('all.visible')
    })
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

    // 3) Release manual page 2 with summary 20 -> bumps snapshotInvalidationSeqRef & queues top reconciliation
    await act(async () => {
      heldManualP2.resolve(inboxResponse([base20[19]], {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
      }))
    })

    // 4) Release old held bg1 (summary 21, #101) -> MUST abort without committing or clearing invalidation!
    //    Queued replacement runs and fails with 500 -> surfaces error cleanly!
    await act(async () => {
      heldOldBgP1.resolve(inboxResponse(ds21Old.slice(0, 20), {
        hasMore: true,
        nextCursor: ds21Old[19].key,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
      }))
    })
    expect(await screen.findByText('重叠对账500')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)

    // 5) Rebound arrival #102 restores total to 21; 2nd Load More MUST start from top (NO cursor)!
    await act(async () => {
      await useAppStore.getState().refreshSupportUnread()
    })
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await screen.findByText('R10重叠新到 #102')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('R10重叠已读 #101')).toBeNull())

    obs.disconnect()
    expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
      5,
      expect.not.objectContaining({ cursor: expect.anything() }),
    )
    expect(sawStale101With19, 'R10-02: stale #101 must NEVER coexist with appended #19').toBe(false)
    expect(screen.getByText('R10重叠项 19')).toBeInTheDocument()
    expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
  })

  it('R12 R11-01: single-page top background refresh rejects stale 21 after intervening same-dispatch peak 22 or independent 21->20->21 drop so subsequent Load More reconciles cleanly', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `R11单页项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R11单页已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R11单页新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds21Fresh = [row102, ...base20]

    // Variant A: same-dispatch navbar peak 22 commits during held single-page bg1 (21, at scrollY=0) ->
    // bg1 MUST abort (never overwrite store 22 -> 21!), trailing 500 leaves 22 intact, and next Load More
    // returning 21 (< 22) reconciles from top!
    {
      vi.resetAllMocks()
      const heldNav22 = deferred<{
        preSalesUnread: number
        afterSalesUnread: number
        platformTicketUnread: number
        totalUnread: number
      }>()
      const heldBgP1 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldNav22.promise)
      supportApi.listSupportInbox
        // Call 1: initial page 1 (21 unread incl. #101, at scrollY=0)
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Call 2: held single-page bg1 (old #101 snapshot, summary 21)
        .mockImplementationOnce(() => heldBgP1.promise)
        // Call 3: trailing bg2 fails 500 so invalidation + store peak 22 MUST still guard next Load More!
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后续500' } } } })
        // Call 4 & 5: Load More reconciles directly from top (no cursor!) returning fresh [row102, base20[0..18]] + [base20[19]]
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R11单页已读 #101') && text.includes('R11单页项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R11单页已读 #101')).toBeInTheDocument()

      let pendingNav!: Promise<void>
      await act(async () => {
        pendingNav = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // Earlier-requested navbar summary commits 22 while bg1 is held
      await act(async () => {
        heldNav22.resolve({ preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 })
        await pendingNav
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('22')

      // Release held bg1 (summary 21) -> MUST reject & NEVER overwrite badge 22 -> 21!
      await act(async () => {
        heldBgP1.resolve(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('22')

      // Click Load More after #101 read & #102 arrived -> starts directly from top (no cursor)!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R11单页新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R11单页已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        4,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R11-01A: stale #101 must NEVER coexist with appended #19').toBe(false)
      expect(screen.getByText('R11单页项 19')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
      r.unmount()
    }

    // Variant B: independent 21 -> 20 -> 21 drop-then-rebound during held single-page bg1 ->
    // bg1 MUST reject & latch snapshotInvalidationSeqRef so even after trailing 500, next Load More
    // starts from top (NO cursor)!
    {
      vi.resetAllMocks()
      const heldBgP1 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldBgP1.promise)
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后续500' } } } })
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      supportApi.getSupportUnreadSummary
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 })
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 })

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R11单页已读 #101') && text.includes('R11单页项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R11单页已读 #101')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // Independent 21 -> 20 -> 21 while single-page bg1 is held
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        await useAppStore.getState().refreshSupportUnread()
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('21')

      await act(async () => {
        heldBgP1.resolve(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R11单页新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R11单页已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        4,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R11-01B: stale #101 must NEVER coexist with appended #19').toBe(false)
      expect(screen.getByText('R11单页项 19')).toBeInTheDocument()
      r.unmount()
    }
  })

  it('R12 R11-02: overlapping background commit before manual page 2 resolves still latches decrease invalidation for both immediate reconciliation and post-500 2nd click', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `R11反序项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R11反序已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R11反序新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds21Fresh = [row102, ...base20]

    const runReversedVariant = async (failFirstReconcile: boolean) => {
      vi.resetAllMocks()
      const heldManualP2 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockResolvedValue({
        preSalesUnread: 0,
        afterSalesUnread: 21,
        platformTicketUnread: 0,
        totalUnread: 21,
      })

      const chain = supportApi.listSupportInbox
        // Call 1: initial page 1 (21 unread incl. #101)
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Call 2: held manual page 2 (resolves AFTER overlapping bg1 commits!)
        .mockImplementationOnce(() => heldManualP2.promise)
        // Call 3: overlapping bg1 commits old #101 (summary 21) BEFORE manual page 2 resolves!
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      if (failFirstReconcile) {
        // Call 4: top reconciliation triggered by manual page 2 returns 500
        chain.mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '反序对账500' } } } })
      }
      // Fresh top reconciliation (Call 4 or Call 5): page 1 + page 2 from ds21Fresh
      chain
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R11反序已读 #101') && text.includes('R11反序项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R11反序已读 #101')).toBeInTheDocument()

      // 1) Hold manual page 2
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // 2) Overlapping all.visible commits unchanged 21 AND commits bg1 (#101, 21) BEFORE manual page 2 releases!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // 3) Release manual page 2 with summary 20 -> MUST detect 20 < latest(21), latch invalidation & reconcile from top!
      await act(async () => {
        heldManualP2.resolve(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })

      if (failFirstReconcile) {
        expect(await screen.findByText('反序对账500')).toBeInTheDocument()
        expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(20)
        // Rebound #102 restores total to 21; 2nd click MUST start from top (zero cursor)!
        await act(async () => {
          await useAppStore.getState().refreshSupportUnread()
        })
        fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      }

      expect(await screen.findByText('R11反序新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R11反序已读 #101')).toBeNull())
      obs.disconnect()
      const reconcileCallIndex = failFirstReconcile ? 5 : 4
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        reconcileCallIndex,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, `R11-02 (failFirst=${failFirstReconcile}): stale #101 must NEVER coexist with #19`).toBe(false)
      expect(screen.getByText('R11反序项 19')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
      r.unmount()
    }

    await runReversedVariant(false)
    await runReversedVariant(true)
  })

  it('R13 R12-01: rejected background page preserves first-page vs authoritative-summary decrease evidence across failed retry (Variants A & B), failed multi-page bg, and manual-page 22->21 drop', async () => {
    const base20 = Array.from({ length: 20 }, (_, i) => makeRow(i, { title: `R12证据项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R12证据已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R12证据新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds21Old = [row101, ...base20]
    const ds20AfterRead = [...base20]
    const ds22Both = [row102, row101, ...base20]
    const ds21Fresh = [row102, ...base20]

    // Variant A: earlier navbar commits unchanged 21 while held bg page 1 returns 20 (excluding read #101).
    // Automatic retry fails 500; #102 arrives restoring 21. Clicking Load More MUST start from top (no cursor)!
    {
      vi.resetAllMocks()
      const heldNav21 = deferred<{
        preSalesUnread: number
        afterSalesUnread: number
        platformTicketUnread: number
        totalUnread: number
      }>()
      const heldBgP1 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldNav21.promise)
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldBgP1.promise)
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '变体A重试500' } } } })
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R12证据已读 #101') && text.includes('R12证据项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R12证据已读 #101')).toBeInTheDocument()

      let pendingNav!: Promise<void>
      await act(async () => {
        pendingNav = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // Earlier navbar commits unchanged 21 while bg page 1 is held
      await act(async () => {
        heldNav21.resolve({ preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 })
        await pendingNav
      })

      // Release bg page 1 returning 20 (excluding read #101) -> rejected, trailing retry returns 500
      await act(async () => {
        heldBgP1.resolve(inboxResponse(ds20AfterRead, {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 20, platformTicketUnread: 0, totalUnread: 20 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // #102 arrives restoring 21; Load More MUST start from top (no cursor)!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R12证据新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R12证据已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        4,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R12-01A: stale #101 must NEVER coexist with appended #19').toBe(false)
      expect(screen.getByText('R12证据项 19')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
      r.unmount()
    }

    // Variant B: bg page 1 captures 22 (#102 + #101), subsequent visibility commits 21 after #101 read
    // (store stays 21 -> 21), release bg page 1 -> rejected, automatic retry returns 500 -> Load More
    // MUST start from top (no cursor)!
    {
      vi.resetAllMocks()
      const heldBgP1 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 21,
        platformTicketUnread: 0,
        totalUnread: 21,
      })
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldBgP1.promise)
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '变体B重试500' } } } })
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R12证据已读 #101') && text.includes('R12证据项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R12证据已读 #101')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // Subsequent visibility event commits 21 after #101 read (store stays 21 -> 21, tokenStale=true)
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })

      // Release bg page 1 returning 22 -> rejected (22 > latest 21), trailing retry returns 500
      await act(async () => {
        heldBgP1.resolve(inboxResponse(ds22Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds22Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
        }))
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R12证据新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R12证据已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        4,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R12-01B: stale #101 must NEVER coexist with appended #19').toBe(false)
      expect(screen.getByText('R12证据项 19')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
      r.unmount()
    }

    // Variant C (manual twin): manual page 2 captures 22, subsequent summary commits 21 (store 21 -> 21)
    // and even rebounds to 22 -> manual page 2 MUST trigger top reconciliation (no cursor), NOT cursor retry!
    {
      vi.resetAllMocks()
      const heldManualP2 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 })
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 })
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds21Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockImplementationOnce(() => heldManualP2.promise)
        .mockResolvedValueOnce(inboxResponse(ds21Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        .mockResolvedValueOnce(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R12证据已读 #101') && text.includes('R12证据项 19')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R12证据已读 #101')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      // Intervening summary commits 21 (store 21->21) then rebounds to 22 while manual page 2 (22) is held
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        await useAppStore.getState().refreshSupportUnread()
      })

      await act(async () => {
        heldManualP2.resolve(inboxResponse([base20[19]], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
        }))
      })
      expect(await screen.findByText('R12证据新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R12证据已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        3,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R12-01C: stale #101 must NEVER coexist with appended #19').toBe(false)
      expect(screen.getByText('R12证据项 19')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(21)
      r.unmount()
    }
  })

  it('R14 R13-01: background page-1 decrease latches invalidation BEFORE awaiting page 2 so concurrent manual Load More (before or after page 1, whether page 2 fails 500 or succeeds) never appends onto stale snapshot', async () => {
    const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, { title: `R13多页项 ${i}` }))
    const row101 = makeRow(9101, {
      key: 'support:9101',
      sourceId: 9101,
      title: 'R13多页已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(9102, {
      key: 'support:9102',
      sourceId: 9102,
      title: 'R13多页新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds41Old = [row101, ...base40]
    const ds40AfterRead = [...base40]
    const ds41Fresh = [row102, ...base40]

    // Sub-case A (exact R13-01): 2 loaded pages (40/41 incl. #101); bg page 1 returns 40 (#101 gone),
    // bg page 2 is held; #102 arrives (41) and user clicks Load More BEFORE bg page 2 fails 500 ->
    // MUST NOT send old #738 cursor! Coalesced top reconciliation runs after bg page 2 fails -> 41 rows headed by #102!
    {
      vi.resetAllMocks()
      const heldNav40 = deferred<{
        preSalesUnread: number
        afterSalesUnread: number
        platformTicketUnread: number
        totalUnread: number
      }>()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldNav40.promise)
      supportApi.listSupportInbox
        // Call 1: initial page 1 (ds41Old[0..19], 41)
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 2: manual page 2 (ds41Old[20..39], 41) -> 40 rendered rows ending at #738
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: bg page 1 returns 40 (excluding #101!) -> MUST synchronously latch invalidation!
        .mockResolvedValueOnce(inboxResponse(ds40AfterRead.slice(0, 20), {
          hasMore: true,
          nextCursor: ds40AfterRead[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))
        // Call 4: bg page 2 (held, later rejects 500)
        .mockImplementationOnce(() => heldBgP2.promise)
        // Calls 5, 6, 7: coalesced 3-page top reconciliation (NO #738 cursor!) -> ds41Fresh (41 rows headed by #102)
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Fresh[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R13多页已读 #101') && text.includes('R13多页项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R13多页已读 #101')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R13多页项 38')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(40)

      // Trigger visibility refresh: navbar summary held, bg page 1 returns 40, bg page 2 held
      let pendingNav!: Promise<void>
      await act(async () => {
        pendingNav = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      // #102 arrives (41); click Load More WHILE bg page 2 is still held -> MUST NOT call API with old cursor!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await act(async () => {
        await Promise.resolve()
      })
      expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4)
      expect(screen.queryByText('R13多页项 39')).toBeNull()

      // Release navbar (40), then fail held bg page 2 (500) -> coalesced top reconciliation runs (Calls 5..7)
      await act(async () => {
        heldNav40.resolve({ preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 })
        await pendingNav
      })
      await act(async () => {
        heldBgP2.reject({ response: { status: 500, data: { error: { message: '后台页2失败500' } } } })
      })

      expect(await screen.findByText('R13多页新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R13多页已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        5,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R13-01A: stale #101 must NEVER coexist with appended #739').toBe(false)
      expect(screen.getByText('R13多页项 39')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41)
      r.unmount()
    }

    // Sub-case B (pre-click sibling): user clicks Load More FIRST (held manual page 3), THEN bg page 1 returns 40
    // while bg page 2 is held, THEN manual page 3 resolves with 41 -> MUST NOT append #739 onto stale #101!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds40AfterRead.slice(0, 20), {
          hasMore: true,
          nextCursor: ds40AfterRead[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))
        .mockImplementationOnce(() => heldBgP2.promise)
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Fresh[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R13多页已读 #101') && text.includes('R13多页项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R13多页已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R13多页项 38')).toBeInTheDocument()

      // Hold manual page 3 BEFORE bg page 1 arrives
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // Trigger bg refresh -> bg page 1 returns 40 & latches invalidation, bg page 2 is held
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      // Resolve held manual page 3 with rebound summary 41 -> MUST see latched invalidation & NOT append #739!
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
      })
      expect(screen.queryByText('R13多页项 39')).toBeNull()

      // Release held bg page 2 (200) -> aborts cleanly due to newer invalidation & runs 3-page top reconciliation!
      await act(async () => {
        heldBgP2.resolve(inboxResponse(ds40AfterRead.slice(20, 40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))
      })

      expect(await screen.findByText('R13多页新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R13多页已读 #101')).toBeNull())
      obs.disconnect()
      expect(sawStaleMix, 'R13-01B: pre-clicked manual page 3 must NEVER coexist with stale #101').toBe(false)
      expect(screen.getByText('R13多页项 39')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41)
      r.unmount()
    }

    // Sub-case C (bg page 2 succeeds 200 without self-aborting): bg page 1 returns 40 (latches),
    // bg page 2 succeeds 200 -> commits 40 rows without #101 cleanly and reconciles invalidation!
    {
      vi.resetAllMocks()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds40AfterRead.slice(0, 20), {
          hasMore: true,
          nextCursor: ds40AfterRead[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds40AfterRead.slice(20, 40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R13多页已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R13多页项 38')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.queryByText('R13多页已读 #101')).toBeNull())
      expect(screen.getByText('R13多页项 39')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(40)
      expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4)
      r.unmount()
    }
  })

  it('R15 R14-01 & R14-02: in-flight/failed background peak (42) guards concurrent manual pagination (with or without navbar 41), and pre-clicked manual pagination preserves top reconciliation when background commits hasMore=false', async () => {
    const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, { title: `R14并发项 ${i}` }))
    const row101 = makeRow(101, {
      key: 'support:101',
      sourceId: 101,
      title: 'R14并发已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(102, {
      key: 'support:102',
      sourceId: 102,
      title: 'R14并发新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const ds41Old = [row101, ...base40]
    const ds42Both = [row102, row101, ...base40]
    const ds40AfterRead = [...base40]
    const ds41Fresh = [row102, ...base40]

    // 1) R14-01A: bg page 1 observes 42, bg page 2 held, 2nd visibility commits navbar 41,
    //    click Load More while bg page 2 held -> MUST NOT send stale #738 cursor!
    //    Even when bg page 2 + trailing fail 500, ZERO #101 + #739 coexistence; next click recovers from top!
    {
      vi.resetAllMocks()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockResolvedValue({
        preSalesUnread: 0,
        afterSalesUnread: 41,
        platformTicketUnread: 0,
        totalUnread: 41,
      })
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: bg page 1 observes peak 42 (#102 + #101)
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 4: bg page 2 held (later rejects 500)
        .mockImplementationOnce(() => heldBgP2.promise)
        // Call 5: coalesced trailing reconciliation also fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '峰值对账500' } } } })
        // Calls 6..8: user retries Load More -> top reconciliation succeeds with 41 rows headed by #102
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Fresh[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R14并发已读 #101') && text.includes('R14并发项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R14并发已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R14并发项 38')).toBeInTheDocument()

      // Bg page 1 returns 42, bg page 2 held
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      // #101 read -> 2nd visibility commits navbar 41 (store stays 41 -> 41, commitVersion advances)
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })

      // Click Load More while bg page 2 is held -> MUST NOT send stale #738 cursor!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await act(async () => {
        await Promise.resolve()
      })
      expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4)

      // Fail bg page 2 (500) -> coalesced trailing reconciliation fails 500 -> error surfaced, ZERO #739!
      await act(async () => {
        heldBgP2.reject({ response: { status: 500, data: { error: { message: '页2失败' } } } })
      })
      expect(await screen.findByText('峰值对账500')).toBeInTheDocument()
      expect(screen.queryByText('R14并发项 39')).toBeNull()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(40)

      // Retry Load More -> starts from top (no cursor), renders 41 rows headed by #102!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R14并发新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R14并发已读 #101')).toBeNull())
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        6,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R14-01A: stale #101 must NEVER coexist with #739').toBe(false)
      expect(screen.getByText('R14并发项 39')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41)
      r.unmount()
    }

    // 2) R14-01B: NO 2nd navbar refresh — bg page 1 observes 42, bg page 2 held (or fails 500),
    //    manual page 3 returns 41 -> observed peak 42 catches 42 -> 41 drop & prevents stale append!
    {
      vi.resetAllMocks()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: bg page 1 observes peak 42
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 4: bg page 2 held (later succeeds 200 with old 42 -> must abort due to manual invalidation!)
        .mockImplementationOnce(() => heldBgP2.promise)
        // Call 5: manual page 3 returns 41 (< observed peak 42!)
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Calls 6..8: top reconciliation returns ds41Fresh (41 rows headed by #102)
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Fresh[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R14并发已读 #101') && text.includes('R14并发项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R14并发已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R14并发项 38')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      // Click Load More with NO 2nd navbar refresh -> manual page 3 returns 41 (< 42) -> rejected!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))
      expect(screen.queryByText('R14并发项 39')).toBeNull()

      // Release held bg page 2 (42) -> aborts on newer invalidation -> coalesced top reconciliation runs!
      await act(async () => {
        heldBgP2.resolve(inboxResponse(ds42Both.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Both[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })

      expect(await screen.findByText('R14并发新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R14并发已读 #101')).toBeNull())
      obs.disconnect()
      expect(sawStaleMix, 'R14-01B: stale #101 must NEVER coexist with #739 without 2nd navbar refresh').toBe(false)
      expect(screen.getByText('R14并发项 39')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41)
      r.unmount()
    }

    // 3) R14-02: pre-clicked manual page 3 held; bg page 1 returns 40, bg page 2 commits 40 rows with
    //    hasMore=false (both summary=41 top-arrival variant AND summary=40 late-arrival variant),
    //    then held manual page 3 resolves -> top reconciliation MUST deliver 41 rows headed by #102!
    for (const bgPage2Summary of [41, 40] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: pre-clicked manual page 3 (held until AFTER bg page 2 commits!)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Call 4: bg page 1 returns 40 (#101 gone)
        .mockResolvedValueOnce(inboxResponse(ds40AfterRead.slice(0, 20), {
          hasMore: true,
          nextCursor: ds40AfterRead[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 40, platformTicketUnread: 0, totalUnread: 40 },
        }))
        // Call 5: bg page 2 held (later commits #720..#739 with hasMore=false)
        .mockImplementationOnce(() => heldBgP2.promise)
        // Calls 6..8: top reconciliation returns ds41Fresh (41 rows headed by #102)
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Fresh[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Fresh[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R14并发已读 #101') && text.includes('R14并发项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R14并发已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R14并发项 38')).toBeInTheDocument()

      // Pre-click manual page 3 (held)
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // Trigger bg refresh: bg page 1 returns 40, bg page 2 held
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      // Commit bg page 2 with hasMore=false BEFORE manual page 3 resolves!
      await act(async () => {
        heldBgP2.resolve(inboxResponse(ds40AfterRead.slice(20, 40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: {
            preSalesUnread: 0,
            afterSalesUnread: bgPage2Summary,
            platformTicketUnread: 0,
            totalUnread: bgPage2Summary,
          },
        }))
      })

      // Release held manual page 3 last -> MUST ensure 41 rows headed by #102!
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds41Fresh.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
      })

      expect(await screen.findByText('R14并发新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R14并发已读 #101')).toBeNull())
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41))
      obs.disconnect()
      expect(sawStaleMix, `R14-02 (bgP2Summary=${bgPage2Summary}): ZERO #101 + #739 coexistence`).toBe(false)
      expect(screen.getByText('R14并发项 39')).toBeInTheDocument()
      r.unmount()
    }
  })

  it('R16 R15-01 & R15-02: cross-batch peak drop (42 -> 500 -> 41 -> rebound 42) latches invalidation across both navbar variants, and post-commit Load More reconciles confirmed unfetched top arrivals when hasMore=true', async () => {
    const base41 = Array.from({ length: 41 }, (_, i) => makeRow(700 + i, { title: `R15跨批项 ${i}` }))
    const base40 = base41.slice(0, 40)
    const row101 = makeRow(101, {
      key: 'support:101',
      sourceId: 101,
      title: 'R15跨批已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(102, {
      key: 'support:102',
      sourceId: 102,
      title: 'R15跨批新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const row103 = makeRow(103, {
      key: 'support:103',
      sourceId: 103,
      title: 'R15跨批反弹 #103',
      lastVisibleActivityAt: '2026-12-24T10:10:00.000Z',
    })
    const ds41Old = [row101, ...base40]
    const ds42BatchA = [row102, row101, ...base40]
    const ds41BatchB = [row102, ...base40]
    const ds42Rebound = [row103, row102, ...base40]

    // 1) R15-01: Batch A page 1 sees 42 then page 2 fails 500; #101 read -> Batch B page 1 sees 41
    //    (MUST latch cross-batch 42 -> 41 drop immediately!), page 2 held; #103 arrives rebounding to 42;
    //    test BOTH Batch B navbar=500 AND Batch B navbar=42 -> Load More MUST NOT issue #738 cursor!
    for (const batchBNavbarMode of ['fail500', 'return42'] as const) {
      vi.resetAllMocks()
      const heldBatchBP2 = deferred<UnifiedInboxResponse>()
      const heldBatchBNav = deferred<{
        preSalesUnread: number
        afterSalesUnread: number
        platformTicketUnread: number
        totalUnread: number
      }>()
      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldBatchBNav.promise)
      supportApi.listSupportInbox
        // Calls 1 & 2: initial 2 pages (40/41 incl. #101, ending at #738)
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: Batch A page 1 observes peak 42 (#102 + #101)
        .mockResolvedValueOnce(inboxResponse(ds42BatchA.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42BatchA[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 4: Batch A page 2 fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '批次A页2失败' } } } })
        // Call 5: Batch B page 1 returns 41 (#102, excluding #101) -> MUST latch cross-batch 42 -> 41 drop!
        .mockResolvedValueOnce(inboxResponse(ds41BatchB.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41BatchB[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 6: Batch B page 2 held (later rejects 500)
        .mockImplementationOnce(() => heldBatchBP2.promise)
        // Calls 7..9: coalesced 3-page top reconciliation returns ds42Rebound (42 rows headed by #103)
        .mockResolvedValueOnce(inboxResponse(ds42Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R15跨批已读 #101') && text.includes('R15跨批项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R15跨批已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R15跨批项 38')).toBeInTheDocument()

      // Batch A: page 1 sees 42, page 2 fails 500
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      // Batch B: page 1 sees 41 (cross-batch 42 -> 41 drop!), page 2 held
      let pendingNav!: Promise<void>
      await act(async () => {
        pendingNav = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))

      // #103 arrives rebounding total to 42; settle Batch B navbar
      await act(async () => {
        if (batchBNavbarMode === 'fail500') {
          heldBatchBNav.reject({ response: { status: 500 } })
        } else {
          heldBatchBNav.resolve({ preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 })
        }
        await pendingNav
      })

      // Click Load More while Batch B page 2 is held -> MUST NOT send stale #738 cursor!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await act(async () => {
        await Promise.resolve()
      })
      expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6)
      expect(screen.queryByText('R15跨批项 39')).toBeNull()

      // Fail Batch B page 2 (500) -> coalesced top reconciliation fetches 42 rows headed by #103!
      await act(async () => {
        heldBatchBP2.reject({ response: { status: 500, data: { error: { message: '批次B页2失败' } } } })
      })

      expect(await screen.findByText('R15跨批反弹 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R15跨批已读 #101')).toBeNull())
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        7,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, `R15-01 (${batchBNavbarMode}): ZERO #101 + #739 coexistence`).toBe(false)
      expect(screen.getByText('R15跨批新到 #102')).toBeInTheDocument()
      expect(screen.getByText('R15跨批项 39')).toBeInTheDocument()
      r.unmount()
    }

    // 2) R15-02: bg commits 2 pages with hasMore=true and confirmed unfetched top arrival (p1=41, p2=42);
    //    user clicks Load More AFTER bg commits -> MUST top-reconcile from page 1 (NO #739 cursor!) ->
    //    42 rows headed by #102 ending at #740!
    {
      vi.resetAllMocks()
      const ds42Init = [row101, ...base41]
      const ds41Mid = [...base41]
      const ds42Top = [row102, ...base41]
      supportApi.listSupportInbox
        // Calls 1 & 2: initial 2 pages (40/42 incl. #101)
        .mockResolvedValueOnce(inboxResponse(ds42Init.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Init[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Init.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Init[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 3: bg page 1 returns 41 (#700..#719, #101 gone)
        .mockResolvedValueOnce(inboxResponse(ds41Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 4: bg page 2 returns #720..#739 with summary 42 & hasMore=true (top arrival #102!)
        .mockResolvedValueOnce(inboxResponse(ds41Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Calls 5..7: post-commit Load More starts from top (NO #739 cursor!) -> 42 rows headed by #102!
        .mockResolvedValueOnce(inboxResponse(ds42Top.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Top[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Top.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Top[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Top.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R15跨批已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R15跨批项 38')).toBeInTheDocument()

      // Wait for bg commit (40 rows #700..#739, hasMore=true, snapshotHasUnfetchedTopArrival=true)
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.queryByText('R15跨批已读 #101')).toBeNull())
      expect(screen.getByTestId('support-inbox-load-more')).toBeInTheDocument()

      // Click Load More AFTER bg commits -> MUST top-reconcile (Call 5 has NO cursor!) and include #102 + #740!
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R15跨批新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        5,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(screen.getByText('R15跨批项 40')).toBeInTheDocument()
      r.unmount()
    }
  })

  it('R17 R16-01 & R16-02: cross-epoch manual response revealing higher unread count (42 > 41 or 43 > 42 even when bg already reached loadedPages=3 & hasMore=false) preserves peak and top-reconciles', async () => {
    const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, { title: `R16跨代项 ${i}` }))
    const row101 = makeRow(101, {
      key: 'support:101',
      sourceId: 101,
      title: 'R16跨代已读 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(102, {
      key: 'support:102',
      sourceId: 102,
      title: 'R16跨代新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const row103 = makeRow(103, {
      key: 'support:103',
      sourceId: 103,
      title: 'R16跨代再新到 #103',
      lastVisibleActivityAt: '2026-12-24T10:10:00.000Z',
    })
    const ds41Old = [row101, ...base40]
    const ds42Both = [row102, row101, ...base40]
    const ds41AfterRead = [row102, ...base40]
    const ds43All = [row103, row102, row101, ...base40]

    // 1) R16-01: bg page 1 returns 41, bg page 2 held; user clicks Load More (#738, held);
    //    #102 arrives (42); bg page 2 commits 41 first -> manual page 3 resolves with 42 (> 41!) ->
    //    #101 read (41) -> MUST top-reconcile (NO stale #738 cursor retry!), ending with 41 rows headed by #102!
    {
      vi.resetAllMocks()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1 & 2: initial 2 pages (40/41 incl. #101)
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: bg page 1 returns 41
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 4: bg page 2 held (commits 41 BEFORE manual page 3 resolves)
        .mockImplementationOnce(() => heldBgP2.promise)
        // Call 5: manual page 3 held (later resolves with 42, hasMore=false)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 6..8: required top reconciliation (NO cursor on Call 6!) returns ds41AfterRead (#102 + base40)
        .mockResolvedValueOnce(inboxResponse(ds41AfterRead.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41AfterRead[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41AfterRead.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41AfterRead[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41AfterRead.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      let sawStaleMix = false
      const obs = new MutationObserver(() => {
        const text = document.body.textContent ?? ''
        if (text.includes('R16跨代已读 #101') && text.includes('R16跨代项 39')) sawStaleMix = true
      })
      obs.observe(document.body, { childList: true, subtree: true, characterData: true })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R16跨代已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R16跨代项 38')).toBeInTheDocument()

      // Start bg refresh: p1=41, p2 held
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      // Click Load More while bg p2 is held
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      // Commit bg p2 (41) FIRST -> sameRenderedSnapshot becomes false for held manual p3!
      await act(async () => {
        heldBgP2.resolve(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
      })

      // Now release manual p3 returning 42 (> latest 41) -> MUST top-reconcile (Call 6 has NO cursor!)
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds42Both.slice(41), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })

      expect(await screen.findByText('R16跨代新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('R16跨代已读 #101')).toBeNull())
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41))
      obs.disconnect()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        6,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(sawStaleMix, 'R16-01: stale #101 must NEVER coexist with #739').toBe(false)
      expect(screen.getByText('R16跨代项 39')).toBeInTheDocument()
      r.unmount()
    }

    // 2) R16-02: bg fetches 3 pages (42 rows, loadedPages=3, hasMore=false) while manual #738 is held;
    //    #103 arrives (43); bg commits 42 rows (loadedPages=3, hasMore=false) FIRST; then manual resolves
    //    with 43 (> 42!) -> MUST top-reconcile even though latest.loadedPages === 3 (not < 3)!
    {
      vi.resetAllMocks()
      const heldBgP3 = deferred<UnifiedInboxResponse>()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1 & 2: initial 2 pages (40/41)
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Calls 3 & 4: bg p1 & p2 of ds42Both (42), then Call 5: held bg p3 (ds42Both[40..41], hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Both[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockImplementationOnce(() => heldBgP3.promise)
        // Call 6: held manual p3 (later resolves with 43, hasMore=false)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 7..9: top reconciliation delivers all 43 rows headed by #103!
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43All[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43All[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R16跨代已读 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R16跨代项 38')).toBeInTheDocument()

      // Start bg refresh covering 3 pages of ds42Both (p3 held)
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      // Click Load More while bg p3 is held
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))

      // Commit bg p3 FIRST -> 42 rows, loadedPages=3, hasMore=false!
      await act(async () => {
        heldBgP3.resolve(inboxResponse(ds42Both.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })
      expect(await screen.findByText('R16跨代新到 #102')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)

      // Release manual p3 returning 43 (> 42) -> MUST top-reconcile to 43 rows headed by #103!
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43All.slice(42), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      expect(await screen.findByText('R16跨代再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        7,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      r.unmount()
    }
  })

  it('R18 R17-01: external unread peak committed during background refresh marks snapshotHasUnfetchedTopArrival across all 4 variants (43>42 hasMore=false & 42>41 hasMore=true, independent refresh & all.visible + trailing 500)', async () => {
    const base40 = Array.from({ length: 40 }, (_, i) => makeRow(700 + i, { title: `R17外峰项 ${i}` }))
    const row101 = makeRow(101, {
      key: 'support:101',
      sourceId: 101,
      title: 'R17外峰首条 #101',
      lastVisibleActivityAt: '2026-12-24T10:00:00.000Z',
    })
    const row102 = makeRow(102, {
      key: 'support:102',
      sourceId: 102,
      title: 'R17外峰新到 #102',
      lastVisibleActivityAt: '2026-12-24T10:05:00.000Z',
    })
    const row103 = makeRow(103, {
      key: 'support:103',
      sourceId: 103,
      title: 'R17外峰再新到 #103',
      lastVisibleActivityAt: '2026-12-24T10:10:00.000Z',
    })
    const ds41Old = [row101, ...base40]
    const ds42Both = [row102, row101, ...base40]
    const ds43All = [row103, row102, row101, ...base40]

    // Variants 1 & 2: bg submits 42 rows (loadedPages=3, hasMore=false) while external badge already committed 43
    // (1: independent refreshSupportUnread, 2: all.visible + trailing refresh 500) -> manual returning 43 MUST top-reconcile to 43 rows headed by #103!
    for (const trailingFails500 of [false, true] as const) {
      vi.resetAllMocks()
      const heldBgP3 = deferred<UnifiedInboxResponse>()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const chain = supportApi.listSupportInbox
        // Calls 1 & 2: initial 40/41 rows
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Calls 3 & 4: bg p1 & p2 of ds42Both (42), Call 5: held bg p3 (42, hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Both[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockImplementationOnce(() => heldBgP3.promise)
        // Call 6: held manual p3 returning 43
        .mockImplementationOnce(() => heldManualP3.promise)

      if (trailingFails500) {
        // Call 7: trailing refresh fails 500 -> manual response MUST still recover to 43 rows!
        chain.mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '尾随500' } } } })
      }
      // Top reconciliation (3 pages of ds43All)
      chain
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43All[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43All[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43All.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R17外峰首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R17外峰项 38')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))

      // External badge commits 43 BEFORE bg p3 commits 42!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        if (trailingFails500) {
          getInvalidationScheduler().publishNow('all.visible')
        }
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')

      await act(async () => {
        heldBgP3.resolve(inboxResponse(ds42Both.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })

      if (trailingFails500) {
        await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
      }

      // Release manual p3 returning 43 -> MUST deliver all 43 rows headed by #103!
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43All.slice(42), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      expect(await screen.findByText('R17外峰再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      r.unmount()
    }

    // Variants 3 & 4: bg submits 40/41 rows (loadedPages=2, hasMore=true) while external badge committed 42
    // (3: independent refreshSupportUnread, 4: all.visible + trailing 500) -> manual returning 42 MUST NOT retry #738;
    // MUST top-reconcile to 42 rows headed by #102!
    for (const trailingFails500 of [false, true] as const) {
      vi.resetAllMocks()
      const heldBgP2 = deferred<UnifiedInboxResponse>()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 42,
        platformTicketUnread: 0,
        totalUnread: 42,
      })

      const chain = supportApi.listSupportInbox
        // Calls 1 & 2: initial 40/41 rows
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Call 3: bg p1 of ds41Old (41), Call 4: held bg p2 of ds41Old (41, hasMore=true)
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockImplementationOnce(() => heldBgP2.promise)
        // Call 5: held manual p3 returning 42
        .mockImplementationOnce(() => heldManualP3.promise)

      if (trailingFails500) {
        // Call 6: trailing bg fails 500
        chain.mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '41行尾随500' } } } })
      }
      // Top reconciliation (3 pages of ds42Both, NO cursor on first call!)
      chain
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Both[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Both[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Both.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R17外峰首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R17外峰项 38')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        if (trailingFails500) {
          getInvalidationScheduler().publishNow('all.visible')
        }
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('42')

      await act(async () => {
        heldBgP2.resolve(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
      })
      if (trailingFails500) {
        await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))
      }

      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds42Both.slice(41), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })

      expect(await screen.findByText('R17外峰新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))
      const topReconcileCall = trailingFails500 ? 7 : 6
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        topReconcileCall,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      r.unmount()
    }
  })

  it('R19 R18-01 & R18-02: post-commit unread rebound (43 -> 42 -> 43) reconciles from top across independent & trailing-500 variants, and reversed response order keeps an explicit retry action after coalesced refresh fails', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9700 + i, { title: `R19项 ${i}` }))
    const row101 = makeRow(99101, { key: 'support:99101', sourceId: 99101, title: 'R19首条 #101' })
    const row102 = makeRow(99102, { key: 'support:99102', sourceId: 99102, title: 'R19新到 #102' })
    const row103 = makeRow(99103, { key: 'support:99103', sourceId: 99103, title: 'R19再新到 #103' })

    // Initial 43: [row101, base42[0..41]] (tail base42[40..41] read later)
    const ds43Initial = [row101, ...base42]
    // After 2 tail read + #102 arrival -> 42: [row102, row101, base42[0..39]]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    // After post-commit #103 arrival -> 43: [row103, row102, row101, base42[0..39]]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // Part 1 (R18-01): 43 -> bg commits 42 (hasMore=false) -> post-commit external 43 -> old manual (43) MUST reconcile!
    for (const variant of ['independent_refresh', 'all_visible_trailing_500'] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const mockInbox = supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held old manual page 3 (#738, returns 43)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 across 3 pages (hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      if (variant === 'all_visible_trailing_500') {
        mockInbox.mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '反弹尾随500' } } } })
      }
      // Post-manual top reconciliation (3 pages -> 43 rows headed by #103)
      mockInbox
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R19首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R19项 38')).toBeInTheDocument()

      // Hold old manual page 3
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      // Bg commits 42 across 3 pages (hasMore=false)
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R19新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))
      expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()

      // Post-commit #103 arrives -> external summary commits 43
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        if (variant === 'all_visible_trailing_500') {
          getInvalidationScheduler().publishNow('all.visible')
        }
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      if (variant === 'all_visible_trailing_500') {
        await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
        expect(screen.queryByText('R19再新到 #103')).toBeNull()
      } else {
        // R19-01: Independent summary commit on exhausted snapshot (`hasMore=false`) reconciles immediately!
        expect(await screen.findByText('R19再新到 #103')).toBeInTheDocument()
      }

      // Release old manual page 3 (43):
      // - trailing-500 variant: MUST trigger top reconciliation (no cursor) to 43 rows headed by #103!
      // - independent variant: already reconciled cleanly; old manual causes zero regression/duplication!
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      expect(await screen.findByText('R19再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      const topReconcileCall = variant === 'all_visible_trailing_500' ? 8 : 7
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        topReconcileCall,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      r.unmount()
    }

    // Part 2 (R18-02): Reversed response order (manual 43 resolves BEFORE bg p3 commits 42 hasMore=false),
    // coalesced trailing reconciliation returns 500 -> explicit retry button MUST render even with hasMore=false,
    // survive a 2nd 500, and recover all 43 rows headed by #103 on click!
    {
      vi.resetAllMocks()
      const base40 = base42.slice(0, 40)
      const ds41Old = [row101, ...base40]
      const heldBgP3 = deferred<UnifiedInboxResponse>()
      const heldManualP3 = deferred<UnifiedInboxResponse>()

      supportApi.listSupportInbox
        // Calls 1-2: initial 40/41
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Old[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Old.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Old[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        // Calls 3-5: bg refreshes 42, holding page 3
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockImplementationOnce(() => heldBgP3.promise)
        // Call 6: held manual page 3 (returns 43 BEFORE bg p3 resolves!)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Call 7: coalesced trailing reconciliation fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '尾随刷新500' } } } })
        // Call 8: first click on retry button also fails 500 -> retry button MUST stay visible
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '二次重试500' } } } })
        // Calls 9-11: second click on retry button recovers all 3 pages (43 rows headed by #103)
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R19首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R19项 38')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(5))

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(6))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')

      // Release manual FIRST (coalesces into in-flight bg!)
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Rebound.slice(42), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      // Release bg p3 -> commits 42 (hasMore=false) -> coalesced trailing refresh fails 500!
      await act(async () => {
        heldBgP3.resolve(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      })

      expect(await screen.findByText('尾随刷新500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      // First retry also fails 500 -> retry button stays available
      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('二次重试500')).toBeInTheDocument()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeEnabled()

      // Second retry succeeds -> all 43 rows headed by #103, error & retry button cleared!
      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R19再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      expect(screen.queryByText('二次重试500')).toBeNull()
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        9,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      r.unmount()
    }
  })

  it('R20 R19-01..R19-04: late independent summary after stale manual reconciles (incl. 500 retry), direct manual 500 retains retry button, empty list shows retry action, and chained top reconciliation preserves error-retry state', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9800 + i, { title: `R20项 ${i}` }))
    const row101 = makeRow(99201, { key: 'support:99201', sourceId: 99201, title: 'R20首条 #101' })
    const row102 = makeRow(99202, { key: 'support:99202', sourceId: 99202, title: 'R20新到 #102' })
    const row103 = makeRow(99203, { key: 'support:99203', sourceId: 99203, title: 'R20再新到 #103' })

    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // 1) R19-01: Old manual page 3 settles FIRST (43), THEN late independent summary commits 43 ->
    //    auto-reconciles from top (and when first reconciliation returns 500, renders explicit retry button!)
    for (const firstReconcileFails of [false, true] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const mockInbox = supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
      if (firstReconcileFails) {
        mockInbox.mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '晚到摘要对账500' } } } })
      }
      mockInbox
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R20首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R20项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R20新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Old manual resolves FIRST (while store is still 42)
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.queryByText('R20再新到 #103')).toBeNull()

      // Late independent summary commits 43 -> triggers top reconciliation automatically!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })

      if (firstReconcileFails) {
        expect(await screen.findByText('晚到摘要对账500')).toBeInTheDocument()
        expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()
        fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      }

      expect(await screen.findByText('R20再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(supportApi.listSupportInbox).toHaveBeenNthCalledWith(
        7,
        expect.not.objectContaining({ cursor: expect.anything() }),
      )
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 2) R19-02: Direct manual pagination HTTP 500 after bg committed 42 (hasMore=false) + badge 43 ->
    //    MUST render explicit retry button alongside error alert and recover all 43 rows!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // all.visible trailing 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后台500' } } } })
        // Retry button recovers all 3 pages -> 43 rows
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R20首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R20项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R20新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')

      // Direct manual pagination returns HTTP 500!
      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '手动分页直接500' } } } })
      })

      expect(await screen.findByText('手动分页直接500')).toBeInTheDocument()
      expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R20再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 3) R19-03: Empty-list branch MUST surface loadMoreError & retry button and recover on click!
    {
      vi.resetAllMocks()
      const ds21 = [row101, ...base42.slice(0, 20)]
      const heldManualP2 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Call 1: initial 20/21
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Call 2: held manual page 2
        .mockImplementationOnce(() => heldManualP2.promise)
        // Call 3: bg commits empty list (0 unread, hasMore=false)
        .mockResolvedValueOnce(inboxResponse([], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
        }))
        // Call 4: all.visible trailing 500 when badge rebounds to 1
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '空态同步500' } } } })
        // Call 5: post-manual top reconciliation ALSO returns 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '空态对账失败500' } } } })
        // Call 6: clicking retry button recovers the 1 unread row!
        .mockResolvedValueOnce(inboxResponse([row103], {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 1,
        platformTicketUnread: 0,
        totalUnread: 1,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R20首条 #101')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(2))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('未找到匹配的会话')).toBeInTheDocument()

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(4))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('1')

      // Old manual resolves -> triggers top reconciliation (Call 5) which fails 500!
      await act(async () => {
        heldManualP2.resolve(inboxResponse(ds21.slice(20), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
      })

      expect(await screen.findByText('空态对账失败500')).toBeInTheDocument()
      expect(screen.getByText('未找到匹配的会话')).toBeInTheDocument()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R20再新到 #103')).toBeInTheDocument()
      expect(screen.queryByText('空态对账失败500')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 4) R19-04: Chained user-triggered top reconciliation (p1=22, p2=23 hasMore=false -> chained refresh 500)
    //    MUST inherit reportLoadMoreError & requested depth so explicit retry button recovers all 23 rows!
    {
      vi.resetAllMocks()
      const base20 = base42.slice(0, 20)
      const ds21 = [row101, ...base20]
      const ds22 = [row102, row101, ...base20]
      const ds23 = [row103, row102, row101, ...base20]

      supportApi.listSupportInbox
        // Call 1: initial 20/21
        .mockResolvedValueOnce(inboxResponse(ds21.slice(0, 20), {
          hasMore: true,
          nextCursor: ds21[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 21, platformTicketUnread: 0, totalUnread: 21 },
        }))
        // Call 2: manual page 2 returns 22 (hasMore=false) -> triggers top reconciliation #1 (minPages=2, reportLoadMoreError=true)
        .mockResolvedValueOnce(inboxResponse(ds22.slice(21), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
        }))
        // Calls 3-4: top reconciliation #1 sees p1=22, p2=23 (hasMore=false) -> chains top reconciliation #2!
        .mockResolvedValueOnce(inboxResponse(ds22.slice(0, 20), {
          hasMore: true,
          nextCursor: ds22[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 22, platformTicketUnread: 0, totalUnread: 22 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds22.slice(20), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 23, platformTicketUnread: 0, totalUnread: 23 },
        }))
        // Call 5: chained trailing reconciliation #2 returns 500!
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '链式对账500' } } } })
        // Calls 6-7: clicking retry recovers all 23 rows across 2 pages!
        .mockResolvedValueOnce(inboxResponse(ds23.slice(0, 20), {
          hasMore: true,
          nextCursor: ds23[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 23, platformTicketUnread: 0, totalUnread: 23 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds23.slice(20), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 23, platformTicketUnread: 0, totalUnread: 23 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R20首条 #101')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('链式对账500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(22)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('23')
      expect(screen.queryByTestId('support-inbox-load-more')).toBeNull()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R20再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(23))
      expect(screen.queryByText('链式对账500')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })

  it('R21 R20-01 & R20-02: concurrent all.visible 500 preserves retry ownership for unresolved manual intent, and obsolete manual 500 after clean reconciliation never resurrects a stale error', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9900 + i, { title: `R21项 ${i}` }))
    const row101 = makeRow(99301, { key: 'support:99301', sourceId: 99301, title: 'R21首条 #101' })
    const row102 = makeRow(99302, { key: 'support:99302', sourceId: 99302, title: 'R21新到 #102' })
    const row103 = makeRow(99303, { key: 'support:99303', sourceId: 99303, title: 'R21再新到 #103' })

    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // 1) R20-01: Stale manual settles on exhausted 42-row snapshot -> all.visible starts concurrent bg
    //    inbox request (held) while summary commits 43 -> bg inbox fails 500 -> MUST render error +
    //    explicit retry button preserving depth 3, and click recovers all 43 rows headed by #103!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldConcurrentBg = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held old manual page 3
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 (hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: all.visible concurrent bg inbox (held while summary commits 43, then fails 500)
        .mockImplementationOnce(() => heldConcurrentBg.promise)
        // Calls 8-10: clicking retry button recovers all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R21首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R21项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R21新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Stale manual settles FIRST -> records unresolved manual intent
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      // Dispatch all.visible: concurrent bg inbox is held while summary commits 43!
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')

      // Concurrent bg inbox fails 500 -> MUST expose error + retry button (NOT drop recovery)!
      await act(async () => {
        heldConcurrentBg.reject({ response: { status: 500, data: { error: { message: '并发后台500' } } } })
      })
      expect(await screen.findByText('并发后台500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R21再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByText('并发后台500')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 2) R20-02: Hold manual page 3 -> bg commits 42 after unread decrease -> subsequent refresh commits
    //    all 43 rows headed by #103 -> obsolete manual returns HTTP 500 -> MUST suppress error & retry button!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held obsolete manual page 3 (will reject 500 AFTER full 43-row recovery!)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 after unread decrease (bumping snapshotInvalidationSeqRef & reconciledInvalidationSeqRef)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Calls 7-9: subsequent refresh cleanly reconciles all 43 rows headed by #103 (hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R21首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R21项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R21新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Subsequent clean refresh commits all 43 rows headed by #103
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R21再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))

      // Obsolete manual request rejects 500 -> MUST NOT resurrect a stale error or retry button!
      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '过期手动500' } } } })
      })
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })

  it('R22 R21-01, R21-02 & R21-03: observed bg page-1 peak failure, manual 500 before held summary, and automatic intermediate chain preserve explicit retry recovery', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9950 + i, { title: `R22项 ${i}` }))
    const row101 = makeRow(99401, { key: 'support:99401', sourceId: 99401, title: 'R22首条 #101' })
    const row102 = makeRow(99402, { key: 'support:99402', sourceId: 99402, title: 'R22新到 #102' })
    const row103 = makeRow(99403, { key: 'support:99403', sourceId: 99403, title: 'R22再新到 #103' })
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // 1) R21-01: Unresolved manual intent on exhausted 42-row snapshot -> navbar stays 42, bg page 1
    //    observes 43 (including #103), bg page 2 returns HTTP 500 -> MUST expose retry & recover 43 rows!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held manual page 3
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 (hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Calls 7-8: bg page 1 observes 43 (#103), bg page 2 rejects 500 while navbar stays 42!
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后台分页500' } } } })
        // Calls 9-11: clicking retry recovers all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R22首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R22项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R22新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Stale manual settles -> records unresolved manual intent
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      // Navbar remains at 42; bg page 1 observes 43, page 2 fails 500 -> MUST expose retry!
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('后台分页500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('42')
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R22再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 2) R21-02: Background commits 42 exhausted rows -> all.visible starts and holds BOTH summary (43)
    //    and concurrent bg inbox -> old manual rejects 500 FIRST (no alert yet!) -> summary commits 43 ->
    //    concurrent bg inbox rejects 500 -> MUST expose retry & recover all 43 rows!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldConcurrentBg = deferred<UnifiedInboxResponse>()
      const heldSummary43 = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held old manual page 3 (will reject 500 while all.visible is in flight!)
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 exhausted rows
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: held concurrent bg inbox from all.visible (will reject 500 after summary commits 43)
        .mockImplementationOnce(() => heldConcurrentBg.promise)
        // Calls 8-10: clicking retry recovers all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldSummary43.promise)

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R22首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R22项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R22新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Start overlapping all.visible refresh & hold BOTH summary and concurrent inbox!
      let summaryPromise: Promise<void> | null = null
      await act(async () => {
        summaryPromise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))

      // Release old manual request as HTTP 500 FIRST -> error stays suppressed while latent intent is recorded!
      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '旧手动500' } } } })
      })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()

      // Commit held summary 43 while bg inbox is still active
      await act(async () => {
        heldSummary43.resolve({ preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 })
        await summaryPromise
      })
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')

      // Fail concurrent bg inbox with 500 -> MUST surface explicit retry action!
      await act(async () => {
        heldConcurrentBg.reject({ response: { status: 500, data: { error: { message: '后续并发500' } } } })
      })
      expect(await screen.findByText('后续并发500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R22再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 3) R21-03: Existing retry button visible (rows=42, badge=43) -> subsequent automatic refresh
    //    commits incomplete intermediate snapshot (page 1 = 42, pages 2-3 = 43, hasMore=false) and
    //    automatically chained top refresh fails 500 -> MUST keep retry action & recover 43 rows!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldConcurrentBg = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        // Calls 1-2: initial 40/43
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 3: held old manual page 3
        .mockImplementationOnce(() => heldManualP3.promise)
        // Calls 4-6: bg commits 42 (hasMore=false)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: R20-01 concurrent bg fails 500 -> exposes retry button!
        .mockImplementationOnce(() => heldConcurrentBg.promise)
        // Calls 8-10: subsequent automatic refresh sees page 1=42, pages 2-3=43 (hasMore=false -> chains top refresh)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Call 11: automatically chained top refresh fails HTTP 500 -> MUST preserve retry ownership!
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '链式对账500' } } } })
        // Calls 12-14: clicking retry button recovers all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R22首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R22项 38')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R22新到 #102')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      await act(async () => {
        heldConcurrentBg.reject({ response: { status: 500, data: { error: { message: '首次并发500' } } } })
      })
      expect(await screen.findByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      // Before clicking retry, dispatch automatic refresh that commits intermediate 42 rows (p1=42, p2-3=43)
      // and chains a top refresh which fails HTTP 500 -> MUST keep retry button & error alert!
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('链式对账500')).toBeInTheDocument()
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R22再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 4) R21-03 clean control: When the automatically chained top refresh succeeds with all 43 rows,
    //    existing retry ownership and alert MUST clear cleanly without user interaction.
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldConcurrentBg = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockImplementationOnce(() => heldConcurrentBg.promise)
        // Intermediate commit (p1=42, p2-3=43, hasMore=false) -> chained top refresh succeeds cleanly!
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 43,
        platformTicketUnread: 0,
        totalUnread: 43,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R22首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R22项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))
      await act(async () => {
        heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
      })
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      await act(async () => {
        heldConcurrentBg.reject({ response: { status: 500, data: { error: { message: '并发失败500' } } } })
      })
      expect(await screen.findByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      // Automatic refresh commits intermediate 42 rows then chains clean 43-row recovery -> retry clears!
      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R22再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })

  it('R23 R22-01: obsolete manual 500 or 200 after clean recovery never recreates retry ownership for later passive failures, while transient overlapping intent cleans up cleanly', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9960 + i, { title: `R23项 ${i}` }))
    const row101 = makeRow(99501, { key: 'support:99501', sourceId: 99501, title: 'R23首条 #101' })
    const row102 = makeRow(99502, { key: 'support:99502', sourceId: 99502, title: 'R23新到 #102' })
    const row103 = makeRow(99503, { key: 'support:99503', sourceId: 99503, title: 'R23再新到 #103' })
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // 1) R22-01 exact (catch 500) + 2) R22-01 twin (try 200 OK):
    //    Clean 43-row recovery -> obsolete manual rejects 500 (or resolves 200) -> later independent
    //    all.visible commits summary 44 & inbox fails 500 -> MUST stay silent (0 alerts, 0 retry)!
    for (const obsoleteOutcome of ['reject_500', 'resolve_200'] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        // bg #1 commits 42 exhausted rows
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // bg #2 cleanly commits all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Later passive all.visible inbox fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '无关被动500' } } } })

      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 44,
        platformTicketUnread: 0,
        totalUnread: 44,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R23首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R23项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R23再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))

      // Obsolete manual request settles after clean 43-row recovery with NO overlapping refresh
      await act(async () => {
        if (obsoleteOutcome === 'reject_500') {
          heldManualP3.reject({ response: { status: 500, data: { error: { message: '过期手动500' } } } })
        } else {
          heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          }))
        }
      })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()

      // Later independent passive all.visible commits summary 44 & bg fails 500 -> MUST stay silent!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(10))
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('44')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 3) Transient overlappingOnly cleanup: overlapping all.visible finishes with unchanged summary 42
    //    + bg 500 after manual 500 -> cleans up transient intent so a later passive 42->43 + bg 500
    //    stays silent too!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldOverlapBg = deferred<UnifiedInboxResponse>()
      const heldSummary42 = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: overlapping bg that fails 500 while summary stays 42
        .mockImplementationOnce(() => heldOverlapBg.promise)
        // Call 8: later unrelated passive bg that fails 500 after summary commits 43
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '稍后被动500' } } } })

      supportApi.getSupportUnreadSummary
        .mockImplementationOnce(() => heldSummary42.promise)
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R23首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R23项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      let sum42Promise: Promise<void> | null = null
      await act(async () => {
        sum42Promise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))

      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '旧手动500' } } } })
      })
      await act(async () => {
        heldSummary42.resolve({ preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 })
        await sum42Promise
      })
      await act(async () => {
        heldOverlapBg.reject({ response: { status: 500, data: { error: { message: '重叠500无新到' } } } })
      })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()

      // Later unrelated passive refresh (42 -> 43 + bg 500) MUST remain silent because transient intent cleared!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(8))
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 4) R21-02 reversed order control: overlapping bg fails 500 FIRST while summary 43 is STILL
    //    in flight -> transient overlapping intent MUST survive until summary 43 commits, and if
    //    the follow-up effect reconciliation fails 500, retry button MUST appear!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldOverlapBg = deferred<UnifiedInboxResponse>()
      const heldSummary43 = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: overlapping bg fails 500 BEFORE summary 43 resolves
        .mockImplementationOnce(() => heldOverlapBg.promise)
        // Call 8: exhausted-snapshot effect follow-up reconciliation fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '摘要触发500' } } } })
        // Calls 9-11: clicking retry recovers all 43 rows headed by #103
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))

      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldSummary43.promise)

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R23首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R23项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      let sum43Promise: Promise<void> | null = null
      await act(async () => {
        sum43Promise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))

      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '旧手动500' } } } })
      })
      // Overlapping bg fails 500 FIRST while summary 43 is STILL in flight
      await act(async () => {
        heldOverlapBg.reject({ response: { status: 500, data: { error: { message: '先失败500' } } } })
      })
      expect(screen.queryByRole('alert')).toBeNull()

      // Now summary 43 commits -> exhausted-snapshot effect reconciles & fails 500 -> exposes retry!
      await act(async () => {
        heldSummary43.resolve({ preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 })
        await sum43Promise
      })
      expect(await screen.findByText('摘要触发500')).toBeInTheDocument()
      expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      expect(await screen.findByText('R23再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })

  it('R24 R23-01: discarded superseded summary and failed late summary clear transient overlapping intent so later passive failures stay silent', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9970 + i, { title: `R24项 ${i}` }))
    const row101 = makeRow(99601, { key: 'support:99601', sourceId: 99601, title: 'R24首条 #101' })
    const row102 = makeRow(99602, { key: 'support:99602', sourceId: 99602, title: 'R24新到 #102' })
    const row103 = makeRow(99603, { key: 'support:99603', sourceId: 99603, title: 'R24再新到 #103' })
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds43Rebound = [row103, row102, row101, ...base42.slice(0, 40)]

    // 1) R23-01 Repro #1 (manual 500 AND manual 200): all.visible holds companion summary while inbox
    //    commits all 43 rows cleanly -> obsolete manual settles -> held summary resolves (discarded
    //    because seq < appliedSeq) -> later passive all.visible (44 + bg 500) MUST stay silent!
    for (const obsoleteOutcome of ['reject_500', 'resolve_200'] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldCompanionSummary = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        // bg #1 commits 42
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // bg #2 cleanly commits all 43 rows while companion summary #2 is STILL held
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Rebound[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Rebound[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Rebound.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        // Later passive all.visible inbox fails 500
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '无关被动500' } } } })

      supportApi.getSupportUnreadSummary
        .mockImplementationOnce(() => heldCompanionSummary.promise)
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 44, platformTicketUnread: 0, totalUnread: 44 })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R24首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R24项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      // Start all.visible with companion summary HELD; inbox commits all 43 rows cleanly first!
      let companionSumPromise: Promise<void> | null = null
      await act(async () => {
        companionSumPromise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      expect(await screen.findByText('R24再新到 #103')).toBeInTheDocument()
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43))

      // Release obsolete manual request BEFORE releasing the superseded companion summary!
      await act(async () => {
        if (obsoleteOutcome === 'reject_500') {
          heldManualP3.reject({ response: { status: 500, data: { error: { message: '过期手动500' } } } })
        } else {
          heldManualP3.resolve(inboxResponse(ds43Initial.slice(40), {
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
          }))
        }
      })

      // Release held companion summary (43) -> discarded by store due to older seq!
      await act(async () => {
        heldCompanionSummary.resolve({ preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 })
        await companionSumPromise
      })

      // Later independent passive all.visible commits 44 & inbox fails 500 -> MUST stay silent (0/0)!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(10))
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(43)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('44')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 2) R23-01 Repro #2: Overlapping inbox fails 500 FIRST, then held summary ALSO fails 500 ->
    //    supportUnreadRefreshSettledVersion triggers cleanup of transient intent so a subsequent
    //    independent passive refresh (42 -> 43 + bg 500) MUST stay silent (42/43/0/0)!
    {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldOverlapBg = deferred<UnifiedInboxResponse>()
      const heldSummaryFail = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: overlapping bg inbox rejects 500 FIRST
        .mockImplementationOnce(() => heldOverlapBg.promise)
        // Call 8: later independent passive bg inbox rejects 500 after summary commits 43
        .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '后续被动500' } } } })

      supportApi.getSupportUnreadSummary
        .mockImplementationOnce(() => heldSummaryFail.promise)
        .mockResolvedValueOnce({ preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R24首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R24项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      let failedSumPromise: Promise<void> | null = null
      await act(async () => {
        failedSumPromise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))

      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '旧手动500' } } } })
      })
      // Overlapping inbox fails 500 FIRST while summary is still held
      await act(async () => {
        heldOverlapBg.reject({ response: { status: 500, data: { error: { message: '重叠后台500' } } } })
      })
      // Held summary ALSO fails 500 -> reactive settle counter clears transient intent!
      await act(async () => {
        heldSummaryFail.reject({ response: { status: 500 } })
        await failedSumPromise
      })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()

      // Subsequent independent passive refresh (42 -> 43 + bg 500) MUST remain silent (42/43/0/0)!
      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(8))
      expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('43')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })

  it('R25 R24-01: late authoritative unread decrease (42 -> 41) after overlapping inbox 500 reconciles and preserves retry recovery while passive decreases stay silent', async () => {
    const base42 = Array.from({ length: 42 }, (_, i) => makeRow(9980 + i, { title: `R25项 ${i}` }))
    const row101 = makeRow(99701, { key: 'support:99701', sourceId: 99701, title: 'R25首条 #101' })
    const row102 = makeRow(99702, { key: 'support:99702', sourceId: 99702, title: 'R25新到 #102' })
    const ds43Initial = [row101, ...base42]
    const ds42Mid = [row102, row101, ...base42.slice(0, 40)]
    const ds41Drop = [row102, ...base42.slice(0, 40)]

    // 1) R24-01 (follow-up 500 -> explicit retry recovers 41 rows) AND 2) direct follow-up success (41/41/0/0)
    for (const followUpFailsFirst of [true, false] as const) {
      vi.resetAllMocks()
      const heldManualP3 = deferred<UnifiedInboxResponse>()
      const heldOverlapBg = deferred<UnifiedInboxResponse>()
      const heldSummary41 = deferred<SupportUnreadSummary>()
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(0, 20), {
          hasMore: true,
          nextCursor: ds43Initial[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds43Initial.slice(20, 40), {
          hasMore: true,
          nextCursor: ds43Initial[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 43, platformTicketUnread: 0, totalUnread: 43 },
        }))
        .mockImplementationOnce(() => heldManualP3.promise)
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 20), {
          hasMore: true,
          nextCursor: ds42Mid[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(20, 40), {
          hasMore: true,
          nextCursor: ds42Mid[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds42Mid.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 42, platformTicketUnread: 0, totalUnread: 42 },
        }))
        // Call 7: overlapping bg rejects 500 BEFORE held summary 41 resolves
        .mockImplementationOnce(() => heldOverlapBg.promise)
      if (followUpFailsFirst) {
        supportApi.listSupportInbox
          .mockRejectedValueOnce({ response: { status: 500, data: { error: { message: '减量对账500' } } } })
      }
      supportApi.listSupportInbox
        .mockResolvedValueOnce(inboxResponse(ds41Drop.slice(0, 20), {
          hasMore: true,
          nextCursor: ds41Drop[19].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Drop.slice(20, 40), {
          hasMore: true,
          nextCursor: ds41Drop[39].key,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))
        .mockResolvedValueOnce(inboxResponse(ds41Drop.slice(40), {
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 },
        }))

      supportApi.getSupportUnreadSummary.mockImplementationOnce(() => heldSummary41.promise)

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByText('R25首条 #101')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      expect(await screen.findByText('R25项 38')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('support-inbox-load-more'))
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(3))

      await act(async () => {
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42))

      let sum41Promise: Promise<void> | null = null
      await act(async () => {
        sum41Promise = useAppStore.getState().refreshSupportUnread()
        getInvalidationScheduler().publishNow('all.visible')
      })
      await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(7))

      await act(async () => {
        heldManualP3.reject({ response: { status: 500, data: { error: { message: '旧手动500' } } } })
      })
      await act(async () => {
        heldOverlapBg.reject({ response: { status: 500, data: { error: { message: '重叠后台500' } } } })
      })
      expect(screen.queryByRole('alert')).toBeNull()

      // Release held summary with DECREASED 41 unread -> MUST trigger deduplicated reconciliation!
      await act(async () => {
        heldSummary41.resolve({ preSalesUnread: 0, afterSalesUnread: 41, platformTicketUnread: 0, totalUnread: 41 })
        await sum41Promise
      })

      if (followUpFailsFirst) {
        expect(await screen.findByText('减量对账500')).toBeInTheDocument()
        expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(42)
        expect(screen.getByTestId('support-all-unread')).toHaveTextContent('41')
        expect(screen.getByTestId('support-inbox-retry-reconcile')).toBeInTheDocument()

        fireEvent.click(screen.getByTestId('support-inbox-retry-reconcile'))
      }

      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(41))
      expect(screen.queryByText('R25首条 #101')).toBeNull()
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('41')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }

    // 3) Passive control: without unresolved manual intent, an independent unread decrease does NOT
    //    fire an unsolicited reconciliation or show any alert/retry.
    {
      vi.resetAllMocks()
      supportApi.listSupportInbox.mockResolvedValueOnce(inboxResponse(ds42Mid.slice(0, 5), {
        hasMore: false,
        nextCursor: null,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 5, platformTicketUnread: 0, totalUnread: 5 },
      }))
      supportApi.getSupportUnreadSummary.mockResolvedValueOnce({
        preSalesUnread: 0,
        afterSalesUnread: 4,
        platformTicketUnread: 0,
        totalUnread: 4,
      })

      const r = render(
        <MemoryRouter initialEntries={['/support?unreadOnly=true']}>
          <SupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => expect(screen.getAllByTestId('support-ticket-row')).toHaveLength(5))

      await act(async () => {
        await useAppStore.getState().refreshSupportUnread()
      })
      expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('support-all-unread')).toHaveTextContent('4')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByTestId('support-inbox-retry-reconcile')).toBeNull()
      r.unmount()
    }
  })
})
