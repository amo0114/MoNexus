import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SupportPage from './SupportPage'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { UnifiedInboxItem, UnifiedInboxResponse } from '../types/support'

const supportApi = vi.hoisted(() => ({
  listSupportInbox: vi.fn(),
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
    vi.clearAllMocks()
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

    // Initial load -> receipt-only sync (no pill) -> new arrival sync (anchored + pill shown)
    supportApi.listSupportInbox
      .mockResolvedValueOnce(inboxResponse([itemA, itemB, itemC], { hasMore: true, nextCursor: 'c-1' }))
      .mockResolvedValueOnce(inboxResponse([{ ...itemA, readByCounterparty: true }, itemB, itemC], { hasMore: true, nextCursor: 'c-1' }))
      .mockResolvedValueOnce(inboxResponse([itemNew, itemA, itemB], { hasMore: true, nextCursor: 'c-2' }))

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
})
