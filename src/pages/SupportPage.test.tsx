import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SupportPage from './SupportPage'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { PreSalesBuyerListItem, TicketSummary } from '../types/support'

const supportApi = vi.hoisted(() => ({
  listMyTickets: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const preSalesApi = vi.hoisted(() => ({
  listBuyerPreSales: vi.fn(),
}))
vi.mock('../api/preSales', () => preSalesApi)

const baseTicket: TicketSummary = {
  ticketNo: 'MNTK20261224-M001',
  channel: 'merchant',
  requesterRole: 'user',
  category: 'delivery',
  subject: '订单交付咨询',
  status: 'open',
  order: { id: 1, orderNo: 'MN-20261224-001' },
  merchantName: '星河小店',
  merchantAvatarUrl: null,
  createdAt: '2026-12-23T01:00:00.000Z',
  lastActivityAt: '2026-12-24T05:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T02:05:00.000Z',
  resolvedAt: null,
  autoCloseAt: null,
  closedAt: null,
  closeReason: null,
  appealOutcome: null,
  escalatedAt: null,
  firstResponseDueAt: '2026-12-25T01:00:00.000Z',
  firstRespondedAt: null,
  receptionStatus: 'waiting_human',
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

const basePreSales: PreSalesBuyerListItem = {
  conversationNo: 'MNPS20261224-P001',
  merchantId: 10,
  merchantName: '青云数科',
  merchantAvatarUrl: 'https://cdn.example.test/shop-avatar.png',
  merchantStatus: 'active',
  sourceType: 'product',
  initialProduct: { id: 9, name: '年度加速卡', imageUrl: null, price: 120 },
  sourceProduct: { id: 9, name: '年度加速卡', imageUrl: null, price: 120 },
  status: 'open',
  storedStatus: 'open',
  closeReason: null,
  closedAt: null,
  graceCloseAt: null,
  receptionStatus: 'ai_replied',
  serviceHoursText: '09:00-22:00',
  unreadCount: 120,
  lastActivityAt: '2026-12-24T03:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T03:00:00.000Z',
  createdAt: '2026-12-23T03:00:00.000Z',
  lastMessage: {
    id: 88,
    kind: 'message',
    author: 'merchant',
    senderType: 'ai',
    preview: '支持 macOS 与 Windows 客户端，下单后自动交付。',
    hasAttachments: false,
    createdAt: '2026-12-24T03:00:00.000Z',
  },
  readByCounterparty: true, // unreadCount > 0 must hide `已读` and show unread pill only
}

describe('SupportPage compact IM list (Phase 1 PR 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // 2026-12-24 14:30:00 Asia/Shanghai
    vi.setSystemTime(new Date('2026-12-24T06:30:00.000Z'))
    useAuthStore.setState(useAuthStore.getInitialState())
    useAppStore.setState({
      supportUnreadSummary: { preSalesUnread: 120, afterSalesUnread: 2, platformTicketUnread: 1, totalUnread: 123 },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults status filter to all and renders compact 2-line IM ticket rows with single status prefix, relative time, avatar, and mutually exclusive unread/read cues', async () => {
    const platformTicket: TicketSummary = {
      ...baseTicket,
      ticketNo: 'MNTK20261224-PLAT',
      channel: 'platform',
      merchantName: null,
      subject: '账号封禁申诉咨询',
      status: 'resolved',
      escalatedAt: null,
      receptionStatus: undefined,
      unreadCount: 0,
      lastVisibleActivityAt: '2026-12-23T08:00:00.000Z',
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
    const escalatedClosedTicket: TicketSummary = {
      ...baseTicket,
      ticketNo: 'MNTK20261224-ESC',
      merchantName: '极光铺子',
      subject: '申请介入单',
      status: 'open',
      escalatedAt: '2026-12-24T01:00:00.000Z',
      receptionStatus: 'waiting_human',
      unreadCount: 3,
      readByCounterparty: true,
    }

    supportApi.listMyTickets.mockResolvedValue({
      items: [baseTicket, platformTicket, escalatedClosedTicket],
      total: 3,
      page: 1,
      pageSize: 20,
    })

    render(
      <MemoryRouter initialEntries={['/support']}>
        <SupportPage />
      </MemoryRouter>,
    )

    // Default status filter is `all`
    await waitFor(() => {
      expect(supportApi.listMyTickets).toHaveBeenCalledWith({ status: 'all', page: 1, pageSize: 20 })
    })
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')

    const rows = await screen.findAllByTestId('support-ticket-row')
    expect(rows).toHaveLength(3)

    // Row 1: Merchant order ticket — deterministic shop-initial avatar, relative time from lastVisibleActivityAt (10:05 CST),
    // single priority status prefix [等待人工], single-line preview, subtle `已读` cue (unreadCount=0 && readByCounterparty=true).
    const row1 = within(rows[0])
    expect(row1.getByTestId('conversation-avatar-merchant')).toHaveTextContent('星')
    expect(row1.getByText('星河小店')).toBeInTheDocument()
    expect(row1.getByTestId('im-row-time')).toHaveTextContent('10:05')
    expect(row1.getAllByTestId('im-row-status-prefix')).toHaveLength(1)
    expect(row1.getByTestId('im-row-status-prefix')).toHaveTextContent('[等待人工]')
    expect(row1.getByTestId('im-row-preview')).toHaveTextContent('请问什么时候可以发货？')
    expect(row1.getByTestId('im-row-read-cue')).toHaveTextContent('已读')
    expect(row1.queryByTestId('im-row-unread')).toBeNull()

    // Row 2: Platform ticket — platform Headset icon, yesterday relative time, [待确认], NEVER shows `已读`!
    const row2 = within(rows[1])
    expect(row2.getByTestId('conversation-avatar-platform')).toBeInTheDocument()
    expect(row2.getByTestId('im-row-time')).toHaveTextContent('昨天')
    expect(row2.getByTestId('im-row-status-prefix')).toHaveTextContent('[待确认]')
    expect(row2.queryByTestId('im-row-read-cue')).toBeNull()
    expect(row2.queryByTestId('im-row-unread')).toBeNull()

    // Row 3: Escalated merchant ticket with unreadCount=3 — [已介入] wins over [等待人工] (max 1 prefix),
    // unread pill `3` wins over `已读` (mutually exclusive).
    const row3 = within(rows[2])
    expect(row3.getAllByTestId('im-row-status-prefix')).toHaveLength(1)
    expect(row3.getByTestId('im-row-status-prefix')).toHaveTextContent('[已介入]')
    expect(row3.getByTestId('im-row-unread')).toHaveTextContent('3')
    expect(row3.queryByTestId('im-row-read-cue')).toBeNull()

    // No `未读` or `✓✓` anywhere on page
    expect(screen.queryByText(/未读|✓✓/)).toBeNull()
  })

  it('renders pre-sales IM rows with merchantAvatarUrl slot (+ error fallback to initial), 99+ unread cap, and P0-15 account-switch wipe', async () => {
    const readPreSales: PreSalesBuyerListItem = {
      ...basePreSales,
      conversationNo: 'MNPS20261224-P002',
      merchantName: '极客工坊',
      merchantAvatarUrl: null,
      status: 'closed',
      unreadCount: 0,
      readByCounterparty: true,
      lastMessage: {
        id: 91,
        kind: 'product_card',
        author: 'buyer',
        senderType: 'human',
        preview: '[商品] 年度加速卡',
        hasAttachments: false,
        createdAt: '2026-12-24T04:00:00.000Z',
      },
    }

    preSalesApi.listBuyerPreSales.mockResolvedValue({
      items: [basePreSales, readPreSales],
      total: 2,
      page: 1,
      pageSize: 20,
    })

    useAuthStore.setState({
      user: { id: 1, email: 'a@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
      accessToken: 'tok-a',
      sessionId: 'sid-a',
      isLoggedIn: true,
      authEpoch: 1,
    })

    render(
      <MemoryRouter initialEntries={['/support?tab=pre-sales']}>
        <SupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(preSalesApi.listBuyerPreSales).toHaveBeenCalledWith({ status: 'all', page: 1, pageSize: 20 })
    })

    const rows = await screen.findAllByTestId('presales-conversation-row')
    expect(rows).toHaveLength(2)

    // Row 1 uses merchantAvatarUrl <img> slot and falls back cleanly to initial '青' on image error;
    // unreadCount 120 caps to `99+` and hides `已读`.
    const row1 = within(rows[0])
    const imgWrap = row1.getByTestId('conversation-avatar-merchant-img')
    const img = imgWrap.querySelector('img')!
    expect(img).toHaveAttribute('src', 'https://cdn.example.test/shop-avatar.png')
    fireEvent.error(img)
    expect(row1.getByTestId('conversation-avatar-merchant')).toHaveTextContent('青')
    expect(row1.getByTestId('im-row-unread')).toHaveTextContent('99+')
    expect(row1.queryByTestId('im-row-read-cue')).toBeNull()
    expect(row1.queryByTestId('im-row-status-prefix')).toBeNull()

    // Row 2: closed pre-sales with unreadCount=0 & readByCounterparty=true -> [已关闭] + subtle `已读`
    const row2 = within(rows[1])
    expect(row2.getByTestId('conversation-avatar-merchant')).toHaveTextContent('极')
    expect(row2.getByTestId('im-row-status-prefix')).toHaveTextContent('[已关闭]')
    expect(row2.getByTestId('im-row-preview')).toHaveTextContent('[商品] 年度加速卡')
    expect(row2.getByTestId('im-row-read-cue')).toHaveTextContent('已读')

    // P0-15: account switch synchronously clears old rows while new account loads
    preSalesApi.listBuyerPreSales.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => {
      useAuthStore.setState({
        user: { id: 2, email: 'b@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
        accessToken: 'tok-b',
        sessionId: 'sid-b',
        isLoggedIn: true,
        authEpoch: 2,
      })
    })
    expect(screen.queryByText('青云数科')).toBeNull()
    expect(screen.queryByText('极客工坊')).toBeNull()
  })

  it('P1-01: leaks zero prior-account titles or message previews even on the very first React commit during account switch', async () => {
    const accountATicket: TicketSummary = {
      ...baseTicket,
      ticketNo: 'MNTK-ACCTA-1',
      merchantName: '甲账号专属店铺',
      lastMessage: {
        id: 501,
        kind: 'message',
        author: 'requester',
        senderType: 'human',
        preview: 'SECRET_PREVIEW_ACCOUNT_A_TICKET',
        hasAttachments: false,
        createdAt: '2026-12-24T02:05:00.000Z',
      },
    }
    const accountAPreSales: PreSalesBuyerListItem = {
      ...basePreSales,
      conversationNo: 'MNPS-ACCTA-1',
      merchantName: '甲账号售前店铺',
      lastMessage: {
        id: 601,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        preview: 'SECRET_PREVIEW_ACCOUNT_A_PRESALES',
        hasAttachments: false,
        createdAt: '2026-12-24T03:00:00.000Z',
      },
    }

    supportApi.listMyTickets.mockResolvedValueOnce({
      items: [accountATicket],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    preSalesApi.listBuyerPreSales.mockResolvedValueOnce({
      items: [accountAPreSales],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    useAuthStore.setState({
      user: { id: 101, email: 'acct-a@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
      accessToken: 'tok-acct-a',
      sessionId: 'sid-acct-a',
      isLoggedIn: true,
      authEpoch: 1,
    })

    const commitsAfterSwitch: string[] = []
    let switched = false
    const containerRef: { current: HTMLElement | null } = { current: null }

    const { container } = render(
      <Profiler
        id="support-page-account-switch"
        onRender={() => {
          if (switched && containerRef.current) {
            commitsAfterSwitch.push(containerRef.current.textContent ?? '')
          }
        }}
      >
        <MemoryRouter initialEntries={['/support']}>
          <SupportPage />
        </MemoryRouter>
      </Profiler>,
    )
    containerRef.current = container

    // Load both tabs under Account A so both ticketState and preSalesState are populated
    expect(await screen.findByText('SECRET_PREVIEW_ACCOUNT_A_TICKET')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('support-channel-presales'))
    expect(await screen.findByText('SECRET_PREVIEW_ACCOUNT_A_PRESALES')).toBeInTheDocument()

    // Keep Account B fetches pending and switch account; capture EVERY React commit starting at Commit #1
    supportApi.listMyTickets.mockReturnValue(new Promise(() => {}))
    preSalesApi.listBuyerPreSales.mockReturnValue(new Promise(() => {}))
    switched = true

    await act(async () => {
      useAuthStore.setState({
        user: { id: 202, email: 'acct-b@test.local', role: 'user', status: 'active', points: 0, merchant: null, merchantStaff: null },
        accessToken: 'tok-acct-b',
        sessionId: 'sid-acct-b',
        isLoggedIn: true,
        authEpoch: 2,
      })
    })

    expect(commitsAfterSwitch.length).toBeGreaterThan(0)
    for (const domText of commitsAfterSwitch) {
      expect(domText).not.toContain('SECRET_PREVIEW_ACCOUNT_A_PRESALES')
      expect(domText).not.toContain('SECRET_PREVIEW_ACCOUNT_A_TICKET')
      expect(domText).not.toContain('甲账号售前店铺')
      expect(domText).not.toContain('甲账号专属店铺')
    }
  })
})
