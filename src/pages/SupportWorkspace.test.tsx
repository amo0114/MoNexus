import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SupportWorkspaceLayout from '../components/support/SupportWorkspaceLayout'
import SupportPage from './SupportPage'
import SupportTicketPage from './SupportTicketPage'
import PreSalesPage from './PreSalesPage'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { getInvalidationScheduler } from '../realtime/runtime'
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
    vi.resetAllMocks()
    setSession(1, 'buyer1@test.local')
    useAppStore.setState({
      modalDepth: 0,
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

  it('P2-01 & P2-02: downward resize 1100->900->390->1100 clears open drawers while keeping drafts, and re-clicking active row preserves ?productId & draft', async () => {
    installViewportMock(1100)
    renderWorkspace('/pre-sales/MNPS-2001?productId=202')
    await screen.findByTestId('presales-chat-panel')
    await waitFor(() => expect(screen.getAllByTestId('presales-switch-product-confirm')).toHaveLength(1))

    // Type draft and re-click the already-active pre-sales row -> URL, switch card, and draft MUST stay intact (P2-02).
    const psInput = screen.getByTestId('presales-composer-input')
    fireEvent.change(psInput, { target: { value: '保留深链参数草稿' } })
    fireEvent.click(screen.getByTestId('presales-conversation-row'))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/pre-sales/MNPS-2001?productId=202')
    expect(screen.getByTestId('presales-composer-input')).toHaveValue('保留深链参数草稿')
    expect(screen.getAllByTestId('presales-switch-product-confirm')).toHaveLength(1)

    // Open drawer at 1100px, resize DOWN 900 -> 390 -> 900 -> 1100 -> drawer MUST NOT resurrect (P2-01).
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()

    setViewportWidth(900)
    await waitFor(() => expect(screen.queryByTestId('workspace-context-drawer')).toBeNull())
    setViewportWidth(390)
    setViewportWidth(900)
    setViewportWidth(1100)
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.getByTestId('presales-composer-input')).toHaveValue('保留深链参数草稿')

    // Same downward-resize check on SupportTicketPage drawer & draft.
    fireEvent.click(await screen.findByTestId('support-ticket-row'))
    await screen.findByTestId('support-ticket-page')
    fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '工单下缩保留草稿' } })
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()

    setViewportWidth(900)
    await waitFor(() => expect(screen.queryByTestId('workspace-context-drawer')).toBeNull())
    setViewportWidth(390)
    setViewportWidth(1100)
    await screen.findByTestId('support-im-list')
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.getByLabelText('回复内容')).toHaveValue('工单下缩保留草稿')
  })

  it('P1-02: propagates 401/403/404 access revocation across all panes while preserving EMAIL_VERIFICATION_REQUIRED & product-only 404', async () => {
    installViewportMock(1100)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')
    await screen.findByTestId('support-im-list')

    // 1) EMAIL_VERIFICATION_REQUIRED 403 must NOT evict ticket or rail row.
    supportApi.handoffTicket.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'EMAIL_VERIFICATION_REQUIRED', message: '请先验证邮箱' } } },
    })
    fireEvent.click(screen.getByTestId('support-handoff'))
    await waitFor(() => expect(supportApi.handoffTicket).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('support-ticket-page')).toBeInTheDocument()
    expect(screen.getByTestId('support-ticket-row')).toBeInTheDocument()

    // 2) Ticket handoff 404 MUST evict center pane, close open drawer, AND remove ticket row from left rail.
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()
    supportApi.handoffTicket.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单不存在' } } },
    })
    fireEvent.click(screen.getByTestId('support-handoff'))
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.queryByTestId('support-ticket-row')).toBeNull()

    // 3) Switch to pre-sales row with ?productId=202: product-only 404 keeps conversation & re-verifies detail,
    //    whereas conversation 404 evicts chat, drawer, and left rail row synchronously!
    act(() => {
      navigateFromTest?.('/pre-sales/MNPS-2001?productId=202')
    })
    await screen.findByTestId('presales-chat-panel')
    await waitFor(() => expect(screen.getByTestId('presales-switch-product-confirm')).toBeInTheDocument())
    const detailCallsBeforeProduct404 = preSalesApi.getBuyerPreSales.mock.calls.length
    preSalesApi.switchPreSalesContextProduct.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '商品不存在或不属于当前店铺' } } },
    })
    fireEvent.click(screen.getByTestId('presales-switch-product-confirm'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales.mock.calls.length).toBeGreaterThan(detailCallsBeforeProduct404))
    expect(screen.getByTestId('presales-chat-panel')).toBeInTheDocument()
    expect(screen.getByTestId('presales-conversation-row')).toBeInTheDocument()

    // Conversation 404 on switch product -> evicts chat + drawer + left rail row!
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()
    preSalesApi.switchPreSalesContextProduct.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    fireEvent.click(screen.getByTestId('presales-switch-product-confirm'))
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.queryByTestId('presales-conversation-row')).toBeNull()
  })

  it('P1-02 (inbox revocation & /read 404): inbox 404 evicts active thread + drawer, and /read 404 evicts all panes', async () => {
    installViewportMock(1100)
    renderWorkspace('/pre-sales/MNPS-2001')
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('support-im-list')

    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()

    // Inbox background refresh returns 404 -> MUST evict left rail, active pre-sales chat, AND open drawer!
    supportApi.listSupportInbox.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权访问会话列表' } } },
    })
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-context-drawer')).toBeNull()
    expect(screen.queryByTestId('support-im-list')).toBeNull()
  })

  it('P1-02 (/read 404): markTicketRead 404 and markBuyerPreSalesRead 404 evict center pane, drawer, and left rail row', async () => {
    installViewportMock(1100)
    supportApi.markTicketRead.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单不存在' } } },
    })
    renderWorkspace('/support/TK-1001')
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('support-ticket-row')).toBeNull())

    preSalesApi.markBuyerPreSalesRead.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    act(() => {
      navigateFromTest?.('/pre-sales/MNPS-2001')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('presales-conversation-row')).toBeNull())
  })

  it('P1-03: open context drawer blocks /read advancement on realtime arrival and commits once drawer closes', async () => {
    installViewportMock(1100)
    renderWorkspace('/pre-sales/MNPS-2001')
    await screen.findByTestId('presales-chat-panel')
    await waitFor(() => expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith('MNPS-2001', 12))
    preSalesApi.markBuyerPreSalesRead.mockClear()

    // Open context drawer (`DialogOverlay` increments `modalDepth > 0`).
    fireEvent.click(screen.getByTestId('workspace-context-drawer-toggle'))
    expect(await screen.findByTestId('workspace-context-drawer')).toBeInTheDocument()
    expect(useAppStore.getState().modalDepth).toBeGreaterThan(0)

    // Inject realtime message #13 while drawer occludes chat -> MUST NOT advance /read!
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce({
      ...preSalesDetailFixture,
      lastActivityAt: '2026-12-24T02:05:00.000Z',
      messages: [
        ...preSalesDetailFixture.messages,
        {
          id: 13,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          authorDisplayName: '星河严选 · 客服',
          body: '抽屉遮挡期间新消息 #13',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-24T02:05:00.000Z',
        },
      ],
    })
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await within(screen.getByTestId('presales-chat-panel')).findByText('抽屉遮挡期间新消息 #13')).toBeInTheDocument()
    expect(await within(screen.getByTestId('support-im-list')).findByText('抽屉遮挡期间新消息 #13')).toBeInTheDocument()
    expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

    // Close drawer -> modalDepth drops to 0 -> /read advances to #13 cleanly!
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByTestId('workspace-context-drawer')).toBeNull())
    await waitFor(() => expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith('MNPS-2001', 13))
  })

  it('P1-R2-01: active workspace inbox 404 blocks subsequent sync detail restore and /read until inbox explicitly recovers (ticket & pre-sales)', async () => {
    installViewportMock(1280)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')
    await screen.findByTestId('support-ticket-right-rail')
    await screen.findByTestId('support-im-list')
    await waitFor(() => expect(supportApi.markTicketRead).toHaveBeenCalledWith('TK-1001', 31))

    // 1. Trigger inbox 404 -> all 3 panes evict synchronously.
    supportApi.listSupportInbox.mockRejectedValue({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权访问会话列表' } } },
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()
    expect(screen.queryByTestId('support-im-list')).toBeNull()

    // 2. Keep inbox 404, inject new message #32 on ticket detail 200, fire sync events -> ZERO detail GET, ZERO restore, ZERO /read!
    supportApi.getMyTicket.mockClear()
    supportApi.markTicketRead.mockClear()
    supportApi.getMyTicket.mockResolvedValue({
      ...ticketDetailFixture,
      lastActivityAt: '2026-12-24T02:20:00.000Z',
      lastVisibleActivityAt: '2026-12-24T02:20:00.000Z',
      messages: [
        ...ticketDetailFixture.messages,
        {
          id: 32,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          body: '收件箱仍失效时到达的消息 #32',
          eventCode: null,
          createdAt: '2026-12-24T02:20:00.000Z',
          attachments: [],
        },
      ],
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(supportApi.getMyTicket).not.toHaveBeenCalled()
    expect(supportApi.markTicketRead).not.toHaveBeenCalled()
    expect(screen.getByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-page')).toBeNull()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()

    // Navigating to pre-sales while inbox is STILL revoked also stays evicted with zero detail GET / zero /read!
    preSalesApi.getBuyerPreSales.mockClear()
    preSalesApi.markBuyerPreSalesRead.mockClear()
    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...preSalesDetailFixture,
      lastActivityAt: '2026-12-24T02:25:00.000Z',
      messages: [
        ...preSalesDetailFixture.messages,
        {
          id: 13,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          authorDisplayName: '星河严选 · 客服',
          body: '售前消息 #13',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-24T02:25:00.000Z',
        },
      ],
    })
    act(() => {
      navigateFromTest?.('/pre-sales/MNPS-2001')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(preSalesApi.getBuyerPreSales).not.toHaveBeenCalled()
    expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()
    expect(screen.queryByTestId('presales-chat-panel')).toBeNull()
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()

    // 3. Explicit inbox recovery (200 on left rail Retry) restores left rail, pre-sales chat, right rail, and advances /read #13!
    supportApi.listSupportInbox.mockResolvedValue({
      items: [ticketInboxItem, preSalesInboxItem],
      nextCursor: null,
      hasMore: false,
      unreadSummary: { preSalesUnread: 1, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 3 },
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('support-im-list')).toBeInTheDocument()
    expect(await screen.findByTestId('presales-chat-panel')).toBeInTheDocument()
    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
    await waitFor(() => expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith('MNPS-2001', 13))
  })

  it('P1-R2-02: revoked thread path persists across 1280 -> 900 -> 1280 rail remount until explicit detail re-authorization', async () => {
    installViewportMock(1280)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')
    await screen.findByTestId('support-ticket-right-rail')
    expect(await screen.findByTestId('support-ticket-row')).toBeInTheDocument()
    expect(screen.getByTestId('presales-conversation-row')).toBeInTheDocument()

    // 1. Trigger detail 404 on TK-1001 while static inbox still returns [TK-1001, MNPS-2001].
    supportApi.getMyTicket.mockRejectedValue({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单已删除或无权查看' } } },
    })
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()
    await waitFor(() => expect(screen.queryByTestId('support-ticket-row')).toBeNull())
    expect(screen.getByTestId('presales-conversation-row')).toBeInTheDocument()

    // 2. Resize 1280 -> 900 (unmounts rail) -> 1280 (remounts rail with delayed static inbox still containing TK-1001).
    let resolveDelayedInbox: (() => void) | null = null
    supportApi.listSupportInbox.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveDelayedInbox = () => resolve({
          items: [ticketInboxItem, preSalesInboxItem],
          nextCursor: null,
          hasMore: false,
          unreadSummary: { preSalesUnread: 1, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 3 },
        })
      }),
    )
    setViewportWidth(900)
    expect(screen.queryByTestId('support-workspace-rail')).toBeNull()
    setViewportWidth(1280)
    expect(await screen.findByTestId('support-workspace-rail')).toBeInTheDocument()
    await waitFor(() => expect(resolveDelayedInbox).not.toBeNull())
    act(() => {
      resolveDelayedInbox?.()
    })

    // Left rail finishes loading MNPS-2001 while revoked TK-1001 MUST NOT resurrect!
    expect(await screen.findByTestId('presales-conversation-row')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-row')).toBeNull()
    expect(screen.getByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()

    // 3. Also verify 900px pre-sales detail 404 -> resize UP to 1280px keeps MNPS-2001 filtered out!
    setViewportWidth(900)
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    act(() => {
      navigateFromTest?.('/pre-sales/MNPS-2001')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    setViewportWidth(1280)
    await screen.findByTestId('support-workspace-rail')
    await waitFor(() => expect(supportApi.listSupportInbox).toHaveBeenCalled())
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.queryByTestId('presales-conversation-row')).toBeNull()
    expect(screen.queryByTestId('support-ticket-row')).toBeNull()
  })

  it('P1-R2-03: pre-sales pending-send reconciliation 404 (direct retry & 409 conflict path) evicts all panes while 503 preserves retry state', async () => {
    installViewportMock(1280)
    const { unmount } = renderWorkspace('/pre-sales/MNPS-2001')
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('presales-right-rail')
    expect(await screen.findByTestId('presales-conversation-row')).toBeInTheDocument()

    // Path A: 503 unknown-outcome send -> realtime aiEnabled:false -> retry reconcile GET 404 -> evicts all panes!
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE', message: '服务暂不可用' } } },
    })
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '核对404路径A' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(await screen.findByTestId('presales-local-send-retry')).toBeInTheDocument()

    preSalesApi.getBuyerPreSales.mockResolvedValueOnce({
      ...preSalesDetailFixture,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-24T02:16:00.000Z',
    })
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    // Negative control first: reconcile GET 503 preserves conversation & pending retry state.
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE', message: '仍不可用' } } },
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalled())
    expect(screen.getByTestId('presales-chat-panel')).toBeInTheDocument()
    expect(screen.getByTestId('presales-local-send-retry')).toBeInTheDocument()
    expect(screen.getByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.getByTestId('presales-conversation-row')).toBeInTheDocument()

    // Now reconcile GET returns 404 -> evicts chat, pending bubble, right rail, AND left rail row!
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-local-send-retry')).toBeNull()
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()
    expect(screen.queryByTestId('presales-conversation-row')).toBeNull()
    unmount()

    // Path B: 503 -> retry POST returns 409 IDEMPOTENCY_KEY_REUSED -> reconcile GET returns 404 -> evicts all panes!
    preSalesApi.getBuyerPreSales.mockResolvedValue(preSalesDetailFixture)
    renderWorkspace('/pre-sales/MNPS-2001')
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('presales-right-rail')
    expect(await screen.findByTestId('presales-conversation-row')).toBeInTheDocument()

    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE', message: '服务暂不可用' } } },
    })
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '核对404路径B' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(await screen.findByTestId('presales-local-send-retry')).toBeInTheDocument()

    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: '幂等键冲突' } } },
    })
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-local-send-retry')).toBeNull()
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()
    expect(screen.queryByTestId('presales-conversation-row')).toBeNull()
  })

  it('R3-01: detail 404 arriving before delayed inbox 404 does NOT swallow workspace revocation (ticket & pre-sales)', async () => {
    installViewportMock(1280)
    const { unmount } = renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')
    await screen.findByTestId('support-ticket-right-rail')
    await screen.findByTestId('support-ticket-row')
    await screen.findByTestId('presales-conversation-row')
    await waitFor(() => expect(supportApi.markTicketRead).toHaveBeenCalledWith('TK-1001', 31))

    // 1. Trigger sync where ticket detail rejects 404 immediately while inbox 404 is delayed.
    let rejectDelayedInbox: ((err: unknown) => void) | null = null
    supportApi.getMyTicket.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单不存在' } } },
    })
    supportApi.listSupportInbox.mockImplementationOnce(
      () => new Promise((_, reject) => {
        rejectDelayedInbox = reject
      }),
    )
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('support-ticket-row')).toBeNull())
    await waitFor(() => expect(rejectDelayedInbox).not.toBeNull())

    // Delayed inbox 404 now arrives -> MUST evict remaining rail rows AND activate sticky workspace revocation!
    act(() => {
      rejectDelayedInbox?.({
        response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权访问会话列表' } } },
      })
    })
    await waitFor(() => expect(screen.queryByTestId('support-im-list')).toBeNull())
    expect(screen.queryByTestId('presales-conversation-row')).toBeNull()

    // Keep inbox revoked; flip ticket detail back to 200 with #32 -> next sync MUST NOT fetch detail or /read!
    supportApi.getMyTicket.mockClear()
    supportApi.markTicketRead.mockClear()
    supportApi.getMyTicket.mockResolvedValue({
      ...ticketDetailFixture,
      messages: [
        ...ticketDetailFixture.messages,
        {
          id: 32,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          body: '延迟404后不应恢复 #32',
          eventCode: null,
          createdAt: '2026-12-24T02:25:00.000Z',
          attachments: [],
        },
      ],
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(supportApi.getMyTicket).not.toHaveBeenCalled()
    expect(supportApi.markTicketRead).not.toHaveBeenCalled()
    expect(screen.queryByTestId('support-ticket-page')).toBeNull()
    expect(screen.queryByTestId('support-ticket-right-rail')).toBeNull()
    unmount()

    // Same concurrent race on pre-sales!
    renderWorkspace('/pre-sales/MNPS-2001')
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('presales-right-rail')
    await waitFor(() => expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith('MNPS-2001', 12))

    let rejectPreSalesInbox: ((err: unknown) => void) | null = null
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前会话不存在' } } },
    })
    supportApi.listSupportInbox.mockImplementationOnce(
      () => new Promise((_, reject) => {
        rejectPreSalesInbox = reject
      }),
    )
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('presales-conversation-row')).toBeNull())
    await waitFor(() => expect(rejectPreSalesInbox).not.toBeNull())

    act(() => {
      rejectPreSalesInbox?.({
        response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权访问会话列表' } } },
      })
    })
    await waitFor(() => expect(screen.queryByTestId('support-im-list')).toBeNull())
    expect(screen.queryByTestId('support-ticket-row')).toBeNull()

    preSalesApi.getBuyerPreSales.mockClear()
    preSalesApi.markBuyerPreSalesRead.mockClear()
    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...preSalesDetailFixture,
      messages: [
        ...preSalesDetailFixture.messages,
        {
          id: 13,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          authorDisplayName: '星河严选 · 客服',
          body: '延迟404后不应恢复售前 #13',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-24T02:25:00.000Z',
        },
      ],
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(preSalesApi.getBuyerPreSales).not.toHaveBeenCalled()
    expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()
    expect(screen.queryByTestId('presales-chat-panel')).toBeNull()
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()
  })

  it('R3-02: detail 200 re-authorization restores the row on a continuously mounted desktop left rail (ticket & pre-sales)', async () => {
    installViewportMock(1280)
    renderWorkspace('/support/TK-1001')
    await screen.findByTestId('support-ticket-page')
    await screen.findByTestId('support-ticket-row')

    // 1. Ticket detail 404 evicts ticket & left rail row while rail stays mounted.
    supportApi.getMyTicket.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单暂不可见' } } },
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('support-ticket-row')).toBeNull())

    // 2. Ticket detail re-authorizes (200) -> continuously mounted left rail MUST restore support-ticket-row!
    supportApi.getMyTicket.mockResolvedValue({
      ...ticketDetailFixture,
      messages: [
        ...ticketDetailFixture.messages,
        {
          id: 32,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          body: '重授权工单消息 #32',
          eventCode: null,
          createdAt: '2026-12-24T02:25:00.000Z',
          attachments: [],
        },
      ],
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('support-ticket-page')).toBeInTheDocument()
    expect(await screen.findByTestId('support-ticket-row')).toBeInTheDocument()

    // 3. Same recovery on pre-sales without unmounting the rail!
    act(() => {
      navigateFromTest?.('/pre-sales/MNPS-2001')
    })
    await screen.findByTestId('presales-chat-panel')
    await screen.findByTestId('presales-conversation-row')

    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '售前暂不可见' } } },
    })
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('presales-conversation-row')).toBeNull())

    preSalesApi.getBuyerPreSales.mockResolvedValue(preSalesDetailFixture)
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    expect(await screen.findByTestId('presales-chat-panel')).toBeInTheDocument()
    expect(await screen.findByTestId('presales-conversation-row')).toBeInTheDocument()
  })
})
