import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SupportWorkspaceLayout from '../components/support/SupportWorkspaceLayout'
import SupportPage from './SupportPage'
import SupportTicketPage from './SupportTicketPage'
import PreSalesPage from './PreSalesPage'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { PreSalesBuyerDetail, RequesterTicket, UnifiedInboxItem } from '../types/support'

const supportApi = vi.hoisted(() => ({
  listSupportInbox: vi.fn(),
  getSupportUnreadSummary: vi.fn(),
  getMyTicket: vi.fn(),
  markTicketRead: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  escalateTicket: vi.fn(),
  handoffTicket: vi.fn(),
  withdrawTicket: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const preSalesApi = vi.hoisted(() => ({
  getPreSalesEntry: vi.fn(),
  getBuyerPreSales: vi.fn(),
  createPreSalesConversation: vi.fn(),
  sendBuyerPreSalesMessage: vi.fn(),
  switchPreSalesContextProduct: vi.fn(),
  handoffBuyerPreSales: vi.fn(),
  closeBuyerPreSales: vi.fn(),
  markBuyerPreSalesRead: vi.fn(),
}))
vi.mock('../api/preSales', () => preSalesApi)

const catalogApi = vi.hoisted(() => ({
  getPublicProductDetail: vi.fn(),
}))
vi.mock('../api/catalog', () => catalogApi)

let viewportWidth = 1280
const viewportListeners = new Set<() => void>()

function installViewportMock(initialWidth: number) {
  viewportWidth = initialWidth
  viewportListeners.clear()
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const getMatches = () => {
      if (query === MOBILE_MEDIA_QUERY) return viewportWidth < 768
      const minMatch = query.match(/min-width:\s*(\d+)px/)
      if (minMatch) return viewportWidth >= Number(minMatch[1])
      const maxMatch = query.match(/max-width:\s*(\d+)px/)
      if (maxMatch) return viewportWidth <= Number(maxMatch[1])
      return false
    }
    const mql = {
      get matches() { return getMatches() },
      media: query,
      onchange: null,
      addEventListener: (_: string, cb: () => void) => { viewportListeners.add(cb) },
      removeEventListener: (_: string, cb: () => void) => { viewportListeners.delete(cb) },
      addListener: (cb: () => void) => { viewportListeners.add(cb) },
      removeListener: (cb: () => void) => { viewportListeners.delete(cb) },
      dispatchEvent: () => true,
    }
    return mql as unknown as MediaQueryList
  })
}

function setViewportWidth(nextWidth: number) {
  viewportWidth = nextWidth
  act(() => {
    viewportListeners.forEach((cb) => cb())
  })
}

function setSession(id: number, email: string) {
  useAuthStore.setState({
    user: { id, email, nickname: `买家${id}`, role: 'user', points: 200 } as never,
    accessToken: `tok-${id}`,
    isLoggedIn: true,
    sessionId: `sess-${id}`,
    authEpoch: id,
  })
}

const ticketInboxItem: UnifiedInboxItem = {
  key: 'support:101',
  sourceType: 'support',
  sourceId: 101,
  channel: 'after_sales',
  businessNo: 'TK-1001',
  routePath: '/support/TK-1001',
  title: '星河严选',
  subtitle: '订单交付异常咨询',
  merchantId: 10,
  merchantName: '星河严选',
  merchantAvatarUrl: null,
  requesterRole: 'user',
  category: 'delivery',
  subject: '订单交付异常咨询',
  order: { id: 501, orderNo: 'MN-2026-ORDER-501', productName: '高速节点月卡' },
  sourceProduct: null,
  status: 'open',
  receptionStatus: 'waiting_human',
  escalatedAt: null,
  closedAt: null,
  graceCloseAt: null,
  createdAt: '2026-12-24T01:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T02:10:00.000Z',
  unreadCount: 2,
  lastMessage: {
    id: 31,
    kind: 'message',
    author: 'merchant',
    senderType: 'human',
    preview: '请问订单号方便核对一下吗？',
    hasAttachments: false,
    createdAt: '2026-12-24T02:10:00.000Z',
  },
  readByCounterparty: null,
}

const preSalesInboxItem: UnifiedInboxItem = {
  key: 'pre_sales:201',
  sourceType: 'pre_sales',
  sourceId: 201,
  channel: 'pre_sales',
  businessNo: 'MNPS-2001',
  routePath: '/pre-sales/MNPS-2001',
  title: '星河严选',
  subtitle: '商家自营高速节点包',
  merchantId: 10,
  merchantName: '星河严选',
  merchantAvatarUrl: null,
  requesterRole: null,
  category: null,
  subject: null,
  order: null,
  sourceProduct: { id: 100, name: '商家自营高速节点包', imageUrl: null, price: 600 },
  status: 'open',
  receptionStatus: 'ai_replied',
  escalatedAt: null,
  closedAt: null,
  graceCloseAt: null,
  createdAt: '2026-12-24T01:00:00.000Z',
  lastVisibleActivityAt: '2026-12-24T02:00:00.000Z',
  unreadCount: 1,
  lastMessage: {
    id: 12,
    kind: 'message',
    author: 'merchant',
    senderType: 'ai',
    preview: '支持 macOS 与 Windows 客户端',
    hasAttachments: false,
    createdAt: '2026-12-24T02:00:00.000Z',
  },
  readByCounterparty: null,
}

const ticketDetailFixture: RequesterTicket = {
  ticketNo: 'TK-1001',
  channel: 'merchant',
  requesterRole: 'user',
  category: 'delivery',
  subject: '订单交付异常咨询',
  status: 'open',
  order: { id: 501, orderNo: 'MN-2026-ORDER-501' },
  merchantName: '星河严选',
  createdAt: '2026-12-24T01:00:00.000Z',
  lastActivityAt: '2026-12-24T02:10:00.000Z',
  lastVisibleActivityAt: '2026-12-24T02:10:00.000Z',
  resolvedAt: null,
  autoCloseAt: null,
  closedAt: null,
  closeReason: null,
  appealOutcome: null,
  escalatedAt: null,
  firstResponseDueAt: '2026-12-23T01:00:00.000Z',
  firstRespondedAt: '2026-12-24T01:15:00.000Z',
  receptionStatus: 'ai_replied',
  aiEnabled: true,
  aiDisclosureVersion: '1.2',
  serviceHoursText: '每日 09:00-22:00',
  peerReadReceipt: { lastReadMessageId: 30 },
  messages: [
    {
      id: 30,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '你好，订单交付凭证打不开',
      eventCode: null,
      createdAt: '2026-12-24T01:00:00.000Z',
      attachments: [],
    },
    {
      id: 31,
      kind: 'message',
      author: 'merchant',
      senderType: 'human',
      body: '请问订单号方便核对一下吗？',
      eventCode: null,
      createdAt: '2026-12-24T02:10:00.000Z',
      attachments: [],
    },
  ],
}

const preSalesDetailFixture: PreSalesBuyerDetail = {
  conversationNo: 'MNPS-2001',
  merchantId: 10,
  merchantName: '星河严选',
  merchantStatus: 'active',
  sourceType: 'product',
  initialProduct: { id: 100, name: '商家自营高速节点包', imageUrl: null, price: 600 },
  sourceProduct: { id: 100, name: '商家自营高速节点包', imageUrl: null, price: 600 },
  status: 'open',
  storedStatus: 'open',
  closeReason: null,
  closedAt: null,
  graceCloseAt: null,
  receptionStatus: 'ai_replied',
  serviceHoursText: '每日 09:00-23:00',
  unreadCount: 1,
  lastActivityAt: '2026-12-24T02:00:00.000Z',
  createdAt: '2026-12-24T01:00:00.000Z',
  aiEnabled: true,
  aiDisclosureVersion: '1.2',
  buyerMessageEpoch: 1,
  peerReadReceipt: { lastReadMessageId: 11 },
  messages: [
    {
      id: 11,
      kind: 'message',
      author: 'buyer',
      senderType: 'human',
      authorDisplayName: '买家1',
      body: '支持 macOS 吗？',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: '2026-12-24T01:00:00.000Z',
    },
    {
      id: 12,
      kind: 'message',
      author: 'merchant',
      senderType: 'ai',
      authorDisplayName: '星河严选 · AI 客服',
      body: '支持 macOS 与 Windows 客户端',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: null,
      createdAt: '2026-12-24T02:00:00.000Z',
    },
  ],
}

let navigateFromTest: ReturnType<typeof useNavigate> | null = null

function LocationProbe() {
  const loc = useLocation()
  navigateFromTest = useNavigate()
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>
}

function renderWorkspace(initialEntry = '/support') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LocationProbe />
      <Routes>
        <Route element={<SupportWorkspaceLayout />}>
          <Route path="/support" element={<SupportPage />} />
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

describe('Desktop multi-column SupportWorkspaceLayout (Phase 2 PR 6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setSession(1, 'buyer1@test.local')
    useAppStore.setState({
      supportUnreadSummary: { preSalesUnread: 1, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 3 },
    })
    supportApi.listSupportInbox.mockResolvedValue({
      items: [ticketInboxItem, preSalesInboxItem],
      nextCursor: null,
      hasMore: false,
      unreadSummary: { preSalesUnread: 1, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 3 },
    })
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 1,
      afterSalesUnread: 2,
      platformTicketUnread: 0,
      totalUnread: 3,
    })
    supportApi.getMyTicket.mockResolvedValue(ticketDetailFixture)
    supportApi.markTicketRead.mockResolvedValue({ ticketNo: 'TK-1001', lastReadMessageId: 31, lastReadAt: '2026-12-24T02:11:00.000Z' })
    preSalesApi.getBuyerPreSales.mockResolvedValue(preSalesDetailFixture)
    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({ conversationNo: 'MNPS-2001', lastReadMessageId: 12, lastReadAt: '2026-12-24T02:11:00.000Z' })
    catalogApi.getPublicProductDetail.mockResolvedValue({
      id: 202,
      name: '同店旗舰全年套餐',
      imageUrl: null,
      price: 1200,
      merchant: { id: 10, name: '星河严选' },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('bare desktop /support (1280px & 1100px) renders neutral empty placeholder with ZERO detail or /read requests', async () => {
    installViewportMock(1280)
    renderWorkspace('/support')

    expect(await screen.findByTestId('support-workspace-layout')).toHaveAttribute('data-workspace-columns', '3')
    expect(screen.getByTestId('support-workspace-rail')).toBeInTheDocument()
    expect(screen.getByTestId('support-workspace-empty')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('support-im-list')).toBeInTheDocument())

    expect(supportApi.getMyTicket).not.toHaveBeenCalled()
    expect(supportApi.markTicketRead).not.toHaveBeenCalled()
    expect(preSalesApi.getBuyerPreSales).not.toHaveBeenCalled()
    expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

    // Resize to 1100px (2-column): still neutral placeholder and still ZERO detail/read requests.
    setViewportWidth(1100)
    expect(screen.getByTestId('support-workspace-layout')).toHaveAttribute('data-workspace-columns', '2')
    expect(screen.getByTestId('support-workspace-empty')).toBeInTheDocument()
    expect(supportApi.getMyTicket).not.toHaveBeenCalled()
    expect(supportApi.markTicketRead).not.toHaveBeenCalled()
    expect(preSalesApi.getBuyerPreSales).not.toHaveBeenCalled()
    expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()
  })

  it('3-column desktop switches between ticket and pre-sales while keeping left rail state & highlighting active row', async () => {
    installViewportMock(1280)
    renderWorkspace('/support')
    await screen.findByTestId('support-im-list')

    // Apply a search in the left rail before clicking a thread.
    const searchInput = screen.getByTestId('support-inbox-search')
    fireEvent.change(searchInput, { target: { value: '星河' } })
    fireEvent.submit(searchInput.closest('form')!)
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(expect.objectContaining({ q: '星河' })))

    // Explicitly click the ticket row -> enters 3-column ticket view, fires /read ONLY now, and refreshes rail.
    const callsBeforeTicketClick = supportApi.listSupportInbox.mock.calls.length
    fireEvent.click(screen.getByTestId('support-ticket-row'))

    expect(await screen.findByTestId('support-ticket-page')).toBeInTheDocument()
    expect(screen.getByTestId('support-ticket-right-rail')).toBeInTheDocument()
    expect(screen.getByTestId('support-ticket-order-card')).toHaveTextContent('MN-2026-ORDER-501')
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()
    expect(screen.getByTestId('support-ticket-row')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('support-ticket-row')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('presales-conversation-row')).not.toHaveAttribute('aria-current')
    // Left rail search input stays intact across navigation.
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('星河')
    await waitFor(() => expect(supportApi.markTicketRead).toHaveBeenCalledWith('TK-1001', 31))
    await waitFor(() => expect(supportApi.listSupportInbox.mock.calls.length).toBeGreaterThan(callsBeforeTicketClick))

    // Switch directly to the pre-sales thread -> renders 3-column pre-sales workspace with fixed right rail.
    fireEvent.click(screen.getByTestId('presales-conversation-row'))
    expect(await screen.findByTestId('presales-page')).toBeInTheDocument()
    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.getByTestId('presales-conversation-row')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('support-ticket-row')).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('星河')
    expect(screen.queryByTestId('presales-inline-product-bar')).toBeNull()
  })

  it('1024–1279px 2-column workspace toggles collapsible context drawer without duplicating switch cards or mutating thread URL query', async () => {
    installViewportMock(1100)
    renderWorkspace('/pre-sales/MNPS-2001?productId=202')

    expect(await screen.findByTestId('support-workspace-layout')).toHaveAttribute('data-workspace-columns', '2')
    expect(await screen.findByTestId('presales-chat-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()

    // Drawer closed: inline switch card is visible once.
    await waitFor(() => expect(screen.getAllByTestId('presales-switch-product-confirm')).toHaveLength(1))

    // Searching in left rail while on `/pre-sales/MNPS-2001?productId=202` MUST NOT strip `?productId=202`!
    const searchInput = screen.getByTestId('support-inbox-search')
    fireEvent.change(searchInput, { target: { value: '星河' } })
    fireEvent.submit(searchInput.closest('form')!)
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(expect.objectContaining({ q: '星河' })))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/pre-sales/MNPS-2001?productId=202')

    // Open collapsible context drawer: switch card moves into drawer with zero duplicates.
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()
    expect(screen.getAllByTestId('presales-switch-product-confirm')).toHaveLength(1)

    // Switch to ticket at 1100px: drawer auto-closes cleanly, ticket toggle opens ticket drawer.
    fireEvent.click(screen.getByTestId('support-ticket-row'))
    expect(await screen.findByTestId('support-ticket-page')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()

    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    const ticketDrawer = await screen.findByTestId('workspace-context-drawer')
    expect(ticketDrawer).toHaveTextContent('MN-2026-ORDER-501')
    expect(ticketDrawer).toHaveTextContent('撤回工单')

    // Clicking "撤回工单" closes drawer first and opens ConfirmDialog without stacked focus conflicts.
    fireEvent.click(screen.getByRole('button', { name: '撤回工单' }))
    await waitFor(() => expect(screen.queryByTestId('workspace-context-drawer')).toBeNull())
    expect(await screen.findByText('撤回工单？')).toBeInTheDocument()
  })

  it('preserves unsent ticket and pre-sales drafts across 1280px <-> 1100px <-> 900px resizes and auto-closes drawer at 1280px', async () => {
    installViewportMock(1280)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')

    const ticketTextarea = screen.getByLabelText('回复内容')
    fireEvent.change(ticketTextarea, { target: { value: '我的未发送售后草稿' } })
    expect(ticketTextarea).toHaveValue('我的未发送售后草稿')

    // Resize 1280 -> 1100 -> 900 -> 1280: ReplyComposer stays mounted with exact draft intact.
    setViewportWidth(1100)
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()
    expect(screen.getByTestId('workspace-context-drawer-toggle')).toBeInTheDocument()
    expect(screen.getByLabelText('回复内容')).toHaveValue('我的未发送售后草稿')

    setViewportWidth(900)
    expect(screen.queryByTestId('support-workspace-layout')).toBeNull()
    expect(screen.getByLabelText('回复内容')).toHaveValue('我的未发送售后草稿')

    setViewportWidth(1280)
    expect(screen.getByTestId('support-ticket-right-rail')).toBeInTheDocument()
    expect(screen.getByLabelText('回复内容')).toHaveValue('我的未发送售后草稿')

    // Switch to pre-sales at 1100px, type draft, open drawer, resize to 1280px -> drawer auto-closes, draft intact!
    setViewportWidth(1100)
    fireEvent.click(await screen.findByTestId('presales-conversation-row'))
    await screen.findByTestId('presales-chat-panel')
    const psInput = screen.getByTestId('presales-composer-input')
    fireEvent.change(psInput, { target: { value: '售前未发送草稿' } })
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()

    setViewportWidth(1280)
    await waitFor(() => expect(screen.queryByTestId('workspace-context-drawer')).toBeNull())
    expect(screen.getByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.getByTestId('presales-composer-input')).toHaveValue('售前未发送草稿')

    // Resizing back to 1100px keeps drawer closed (never unexpectedly reopens).
    setViewportWidth(1100)
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.getByTestId('presales-composer-input')).toHaveValue('售前未发送草稿')
  })

  it('<1024px viewport renders single-column /support page inbox without desktop workspace chrome', async () => {
    installViewportMock(900)
    renderWorkspace('/support')

    await screen.findByTestId('support-im-list')
    expect(screen.queryByTestId('support-workspace-layout')).toBeNull()
    expect(screen.queryByTestId('support-workspace-rail')).toBeNull()
    expect(screen.queryByTestId('support-workspace-empty')).toBeNull()
    expect(screen.getByTestId('support-ticket-row')).toBeInTheDocument()
  })

  it('P0-15: in-place account switch immediately unmounts open workspace context drawer and clears prior-account state', async () => {
    installViewportMock(1100)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')

    // Open context drawer & enter a search term in Account 1.
    const searchInput = screen.getByTestId('support-inbox-search')
    fireEvent.change(searchInput, { target: { value: '敏感订单号' } })
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toHaveTextContent('MN-2026-ORDER-501')

    // Account 2 has an empty inbox and cannot see TK-1001 (404).
    supportApi.listSupportInbox.mockResolvedValue({
      items: [],
      nextCursor: null,
      hasMore: false,
      unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    })
    supportApi.getMyTicket.mockRejectedValue({ response: { status: 404, data: { error: { message: '工单不存在' } } } })

    act(() => {
      setSession(2, 'buyer2@test.local')
    })

    // Synchronous Render #1 teardown: drawer and Account 1 data vanish immediately.
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('')
    expect(screen.queryByText('MN-2026-ORDER-501')).toBeNull()
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
  })

  it('syncs URL filters when explicitly navigating back to /support?... while never altering thread URLs', async () => {
    installViewportMock(1280)
    renderWorkspace('/pre-sales/MNPS-2001?productId=202')
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('support-im-list')

    // Change channel & search in rail while on thread route -> thread URL stays untouched.
    fireEvent.click(screen.getByTestId('support-channel-presales'))
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(expect.objectContaining({ channel: 'pre_sales' })))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/pre-sales/MNPS-2001?productId=202')

    // Explicitly navigate back to `/support?channel=after_sales&q=退款` -> rail syncs to the /support URL and shows empty state.
    act(() => {
      navigateFromTest?.('/support?channel=after_sales&q=%E9%80%80%E6%AC%BE')
    })
    expect(await screen.findByTestId('support-workspace-empty')).toBeInTheDocument()
    expect(screen.getByTestId('support-channel-aftersales')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('support-inbox-search')).toHaveValue('退款')
    await waitFor(() =>
      expect(supportApi.listSupportInbox).toHaveBeenLastCalledWith(
        expect.objectContaining({ channel: 'after_sales', q: '退款' }),
      ),
    )
  })
})
