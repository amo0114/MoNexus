import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnnouncementCenter from '../components/AnnouncementCenter'
import OrderDetailModal from '../components/OrderDetailModal'
import MerchantShell from '../components/merchant/MerchantShell'
import ProductDetailDesktop from '../components/catalog/ProductDetailDesktop'
import ProductDetailMobile from '../components/catalog/ProductDetailMobile'
import ProductDetailTablet from '../components/catalog/productDetail/ProductDetailTablet'
import SupportWorkspaceLayout from '../components/support/SupportWorkspaceLayout'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { usePreSalesEntry } from '../hooks/usePreSalesEntry'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { UserOrderDetail } from '../types/order'
import type { ProductDetail } from '../types/product'
import type { PreSalesBuyerDetail, RequesterTicket } from '../types/support'
import { navigateBackFromProduct } from '../utils/supportReturnNavigation'
import NotificationsPage from './NotificationsPage'
import PreSalesPage from './PreSalesPage'
import RechargePage from './RechargePage'
import SupportNewPage from './SupportNewPage'
import SupportPage from './SupportPage'
import SupportTicketPage from './SupportTicketPage'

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

const supportApi = vi.hoisted(() => ({
  listSupportInbox: vi.fn(),
  getSupportUnreadSummary: vi.fn(),
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  escalateTicket: vi.fn(),
  handoffTicket: vi.fn(),
  markTicketRead: vi.fn(),
  getOpenConversation: vi.fn(),
  getOpenConversationContext: vi.fn(),
  createConversation: vi.fn(),
  createTicket: vi.fn(),
  fetchAttachment: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const catalogApi = vi.hoisted(() => ({
  getPublicProductDetail: vi.fn(),
}))
vi.mock('../api/catalog', () => catalogApi)

const notificationsApi = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markAsRead: vi.fn(),
  markAllAsRead: vi.fn(),
}))
vi.mock('../api/notifications', () => notificationsApi)

vi.mock('../realtime/readSyncBroadcast', () => ({
  broadcastReadInvalidation: vi.fn(),
}))

vi.mock('../hooks/useProductFavorite', () => ({
  useProductFavorite: () => ({ favorite: false, toggle: vi.fn() }),
}))

const VALID_GUID = '11111111-2222-4333-8444-555555555555'

function makeJwt(userId: number, sid: string): string {
  const payload = btoa(JSON.stringify({ userId, sid, exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`
}

function setBuyerSession(id: number, sid = `sess-${id}`, authEpoch = id, role: 'user' | 'merchant' = 'user') {
  useAuthStore.setState({
    user: {
      id,
      email: `buyer${id}@test.local`,
      nickname: `买家${id}`,
      role,
      points: 500,
      emailVerified: '2026-12-01T00:00:00.000Z',
      merchant: role === 'merchant' ? { id: 10, name: '星河严选', status: 'active' } : null,
    } as never,
    accessToken: makeJwt(id, sid),
    isLoggedIn: true,
    sessionId: sid,
    authEpoch,
  })
}

let viewportState = { mobile: true, desktop: false, wide: false }
const viewportListeners = new Set<() => void>()

function installViewport(mode: 'mobile' | 'tablet' | 'desktop2' | 'desktop3') {
  viewportState = {
    mobile: mode === 'mobile',
    desktop: mode === 'desktop2' || mode === 'desktop3',
    wide: mode === 'desktop3',
  }
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const matches = () => {
      if (query === MOBILE_MEDIA_QUERY) return viewportState.mobile
      if (query.includes('1280px')) return viewportState.wide
      if (query.includes('1024px')) return viewportState.desktop
      return false
    }
    return {
      get matches() { return matches() },
      media: query,
      onchange: null,
      addEventListener: (_t: string, cb: () => void) => viewportListeners.add(cb),
      removeEventListener: (_t: string, cb: () => void) => viewportListeners.delete(cb),
      addListener: (cb: () => void) => viewportListeners.add(cb),
      removeListener: (cb: () => void) => viewportListeners.delete(cb),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList
  })
}

function switchViewport(mode: 'mobile' | 'tablet' | 'desktop2' | 'desktop3') {
  viewportState = {
    mobile: mode === 'mobile',
    desktop: mode === 'desktop2' || mode === 'desktop3',
    wide: mode === 'desktop3',
  }
  for (const cb of viewportListeners) cb()
}

const sampleProduct: ProductDetail = {
  id: 42,
  name: '高速节点月卡',
  type: 'vpn',
  price: 200,
  stock: 10,
  description: '测试描述',
  richDescription: null,
  imageUrl: null,
  category: { id: 1, code: 'vpn', label: '网络节点' },
  merchant: { id: 10, name: '星河严选', status: 'active' },
  offers: [
    {
      id: 7,
      name: '默认规格',
      price: 200,
      stock: 10,
      deliveryMode: 'instant_inventory',
      status: 'active',
    } as never,
  ],
  details: {} as never,
} as unknown as ProductDetail

const samplePreSalesDetail: PreSalesBuyerDetail = {
  conversationNo: 'MNPS-42',
  merchantId: 10,
  merchantName: '星河严选',
  merchantStatus: 'active',
  sourceType: 'product',
  initialProduct: { id: 42, name: '高速节点月卡', imageUrl: null, price: 200 },
  sourceProduct: { id: 42, name: '高速节点月卡', imageUrl: null, price: 200 },
  status: 'open',
  storedStatus: 'open',
  closeReason: null,
  closedAt: null,
  graceCloseAt: null,
  receptionStatus: 'ai_replied',
  serviceHoursText: '每日 09:00-23:00',
  unreadCount: 0,
  lastActivityAt: '2026-12-25T10:00:05Z',
  createdAt: '2026-12-25T10:00:00Z',
  aiEnabled: true,
  aiDisclosureVersion: '1.2',
  buyerMessageEpoch: 1,
  messages: [
    {
      id: 1,
      kind: 'message',
      author: 'buyer',
      senderType: 'human',
      authorDisplayName: '买家1',
      body: '请问支持 macOS 吗？',
      eventCode: null,
      contextProductIdSnapshot: 42,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: '2026-12-25T10:00:00Z',
    },
  ],
}

function makeTicket(overrides: Partial<RequesterTicket> = {}): RequesterTicket {
  return {
    ticketNo: 'MNTK-50',
    channel: 'merchant',
    requesterRole: 'user',
    category: 'delivery',
    subject: '订单交付咨询',
    status: 'open',
    order: { id: 50, orderNo: 'ORD-50' },
    createdAt: '2026-12-25T09:00:00Z',
    lastActivityAt: '2026-12-25T09:10:00Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    closeReason: null,
    appealOutcome: null,
    escalatedAt: null,
    firstResponseDueAt: '2026-12-26T09:00:00Z',
    firstRespondedAt: null,
    merchantName: '星河严选',
    aiEnabled: false,
    aiDisclosureVersion: null,
    messages: [
      { id: 1, kind: 'message', author: 'requester', body: '请核对订单', eventCode: null, createdAt: '2026-12-25T09:00:00Z', attachments: [] },
    ],
    ...overrides,
  }
}

const sampleOrder: UserOrderDetail = {
  id: 50,
  price: 200,
  status: 'delivered',
  deliveryMode: 'instant_inventory',
  createdAt: '2026-12-25T08:00:00.000Z',
  merchant: { id: 10, name: '星河严选', status: 'active' } as never,
  product: {
    id: 42,
    name: '高速节点月卡',
    type: 'vpn',
    icon: 'box',
    imageUrl: null,
    deliveryMode: 'instant_inventory',
  },
  delivery: { status: 'delivered', content: 'code-123', expiresAt: null, expired: false },
  timeline: [],
}

function UrlProbe() {
  const loc = useLocation()
  return (
    <div data-testid="url-probe">
      {decodeURIComponent(`${loc.pathname}${loc.search}`)}
    </div>
  )
}

function ProductEntryHarness({ layout }: { layout: 'mobile' | 'tablet' | 'desktop' }) {
  const navigate = useNavigate()
  const preSalesEntry = usePreSalesEntry({
    merchantId: 10,
    productId: 42,
    product: { id: 42, name: sampleProduct.name, imageUrl: null, price: 200 },
  })
  const activeOffer = sampleProduct.offers![0]
  if (layout === 'mobile') {
    return (
      <ProductDetailMobile
        product={sampleProduct}
        gallery={<div />}
        share={<div />}
        reviews={<div />}
        template={null}
        activeOffer={activeOffer}
        selectedOfferId={7}
        onSelectOffer={vi.fn()}
        onRedeem={vi.fn()}
        onOpenSupport={vi.fn()}
        redeemLabel="兑换"
        purchaseDisabled={false}
        stockLabel="有货"
        stockTitle="库存充足"
        preSalesEntry={preSalesEntry}
      />
    )
  }
  if (layout === 'desktop') {
    return (
      <ProductDetailDesktop
        product={sampleProduct}
        gallery={<div />}
        share={<div />}
        reviews={<div />}
        template={null}
        activeOffer={activeOffer}
        selectedOfferId={7}
        onSelectOffer={vi.fn()}
        onRedeem={vi.fn()}
        onOpenSupport={vi.fn()}
        redeemLabel="兑换"
        purchaseDisabled={false}
        stockLabel="有货"
        stockTitle="库存充足"
        preSalesEntry={preSalesEntry}
      />
    )
  }
  return (
    <ProductDetailTablet
      product={sampleProduct}
      gallery={<div />}
      reviews={<div />}
      shareRef={{ current: null }}
      template={null}
      activeOffer={activeOffer}
      offers={sampleProduct.offers!}
      isMultiSku={false}
      selectedOfferId={7}
      onSelectOffer={vi.fn()}
      onRedeem={vi.fn()}
      redeemLabel="兑换"
      purchaseDisabled={false}
      isSoldOut={false}
      isInsufficient={false}
      displayPrice={200}
      stockLabel="有货"
      stockTitle="库存充足"
      shortfall={0}
      isLoggedIn
      userPoints={500}
      favorite={false}
      deliveryTemplate={[]}
      highlights={[]}
      onBack={() => navigateBackFromProduct(navigate, sampleProduct)}
      onGoEarnPoints={() => navigate('/')}
      onToggleFavorite={vi.fn()}
      onOpenShare={vi.fn()}
      onOpenSupport={vi.fn()}
      preSalesEntry={preSalesEntry}
    />
  )
}

function ShopEntryHarness() {
  const preSalesEntry = usePreSalesEntry({ merchantId: 10 })
  return (
    <div data-testid="shop-harness">
      <button type="button" onClick={preSalesEntry.openPreSales} disabled={!preSalesEntry.available}>
        店铺售前咨询
      </button>
    </div>
  )
}

function OrdersWithModalHarness() {
  const location = useLocation()
  const focus = new URLSearchParams(location.search).get('focus')
  const [open, setOpen] = [Boolean(focus) || true, vi.fn()]
  return (
    <div data-testid="orders-harness" data-focus={focus ?? ''}>
      {open && <OrderDetailModal order={sampleOrder} onClose={setOpen} />}
    </div>
  )
}

function expectUrl(expected: string) {
  expect(screen.getByTestId('url-probe').textContent).toBe(expected)
}

function resetBrowserHistoryAt(initialUrl: string) {
  window.history.replaceState({ usr: null, key: 'init-0', idx: 0 }, '', initialUrl)
}

describe('Support return navigation (real BrowserRouter history stack)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    viewportListeners.clear()
    resetBrowserHistoryAt('/')
    setBuyerSession(1, 'sid-a', 1)
    useAppStore.setState({
      notificationStreamState: 'healthy',
      supportUnreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
      toast: null,
      modalDepth: 0,
      storeCategory: 'all',
      storeQuery: '',
    })
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '星河严选',
      serviceHoursText: '每日 09:00-23:00',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: 'MNPS-42',
    })
    preSalesApi.getBuyerPreSales.mockResolvedValue(samplePreSalesDetail)
    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({ conversationNo: 'MNPS-42', lastReadMessageId: 1, lastReadAt: '2026-12-25T10:00:06Z' })
    catalogApi.getPublicProductDetail.mockResolvedValue({
      id: 42,
      name: '高速节点月卡',
      imageUrl: null,
      price: 200,
      merchant: { id: 10, name: '星河严选' },
    })
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })
    supportApi.listSupportInbox.mockResolvedValue({
      items: [
        {
          key: 'pre_sales:1',
          sourceType: 'pre_sales',
          sourceId: 1,
          channel: 'pre_sales',
          businessNo: 'MNPS-42',
          routePath: '/pre-sales/MNPS-42',
          title: '星河严选',
          subtitle: '高速节点月卡',
          merchantId: 10,
          merchantName: '星河严选',
          merchantAvatarUrl: null,
          status: 'open',
          receptionStatus: 'ai_replied',
          unreadCount: 0,
          readByCounterparty: false,
          lastVisibleActivityAt: '2026-12-25T10:00:05Z',
          lastVisibleMessagePreview: '请问支持 macOS 吗？',
        },
        {
          key: 'support:50',
          sourceType: 'support',
          sourceId: 50,
          channel: 'after_sales',
          businessNo: 'MNTK-50',
          routePath: '/support/MNTK-50',
          title: '星河严选',
          subtitle: '订单交付咨询',
          merchantId: 10,
          merchantName: '星河严选',
          merchantAvatarUrl: null,
          status: 'open',
          receptionStatus: null,
          unreadCount: 0,
          readByCounterparty: false,
          lastVisibleActivityAt: '2026-12-25T09:10:00Z',
          lastVisibleMessagePreview: '请核对订单',
        },
      ],
      nextCursor: null,
      hasMore: false,
      unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    })
    supportApi.getMyTicket.mockResolvedValue(makeTicket())
    supportApi.markTicketRead.mockResolvedValue({ ticketNo: 'MNTK-50', lastReadMessageId: 1, lastReadAt: '2026-12-25T09:11:00Z' })
    supportApi.getOpenConversation.mockResolvedValue('MNTK-50')
    supportApi.getOpenConversationContext.mockResolvedValue({
      ticketNo: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      serviceHoursText: null,
    })
    supportApi.createConversation.mockResolvedValue(makeTicket({ ticketNo: 'MNTK-NEW-50' }))
    supportApi.createTicket.mockResolvedValue(makeTicket({ ticketNo: 'MNTK-NEW-99', channel: 'platform' }))
    notificationsApi.getNotifications.mockResolvedValue({ notifications: [], nextCursor: null, hasMore: false })
    notificationsApi.markAsRead.mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it.each([
    ['mobile', '返回上一页'],
    ['tablet', '返回商店'],
    ['desktop', '返回上一页'],
  ] as const)('eliminates PDP -> PreSales -> Back -> PDP Back loop on %s and supports browser forward/back', async (layout, pdpBackName) => {
    installViewport(layout === 'desktop' ? 'desktop3' : layout)
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/product/42">进入商品42</Link>} />
          <Route path="/product/:id" element={<ProductEntryHarness layout={layout} />} />
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    expectUrl('/')
    fireEvent.click(screen.getByRole('link', { name: '进入商品42' }))
    await waitFor(() => expectUrl('/product/42'))

    const csBtn = await screen.findByTestId('presales-entry-button')
    fireEvent.click(csBtn)
    await waitFor(() => expectUrl('/pre-sales/MNPS-42?productId=42'))
    await screen.findByTestId('presales-chat-panel')

    // Click in-app chat back -> returns to /product/42 (POP, no duplicate entry).
    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/product/42'))

    // Browser forward -> back to chat, then in-app back again -> /product/42.
    act(() => { window.history.forward() })
    await waitFor(() => expectUrl('/pre-sales/MNPS-42?productId=42'))
    await screen.findByTestId('presales-chat-panel')
    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/product/42'))

    // Click PDP back -> returns to / (NOT looping back to /pre-sales/MNPS-42!).
    fireEvent.click(screen.getByRole('button', { name: pdpBackName }))
    await waitFor(() => expectUrl('/'))
  })

  it('preserves return stack across /pre-sales/new -> existing redirect (replace) -> Back -> PDP Back -> /', async () => {
    installViewport('mobile')
    preSalesApi.getPreSalesEntry
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '星河严选',
        serviceHoursText: '每日 09:00-23:00',
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: null,
      })
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '星河严选',
        serviceHoursText: '每日 09:00-23:00',
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: 'MNPS-42',
      })

    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/product/42">进入商品42</Link>} />
          <Route path="/product/:id" element={<ProductEntryHarness layout="mobile" />} />
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '进入商品42' }))
    fireEvent.click(await screen.findByTestId('presales-entry-button'))
    await waitFor(() => expectUrl('/pre-sales/MNPS-42?productId=42'))
    await screen.findByTestId('presales-chat-panel')

    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/product/42'))

    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }))
    await waitFor(() => expectUrl('/'))
  })

  it('P1-02: strips xboardAccountLinkId from PDP history slot before PUSH so POP never restores it', async () => {
    installViewport('mobile')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route
            path="/"
            element={<Link to={`/product/42?offerId=7&xboardAccountLinkId=${VALID_GUID}`}>带账号参商品</Link>}
          />
          <Route path="/product/:id" element={<ProductEntryHarness layout="mobile" />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '带账号参商品' }))
    await waitFor(() => expect(screen.getByTestId('url-probe').textContent).toContain('xboardAccountLinkId'))

    fireEvent.click(await screen.findByTestId('presales-entry-button'))
    await waitFor(() => expectUrl('/pre-sales/MNPS-42?productId=42'))
    await screen.findByTestId('presales-chat-panel')

    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/product/42?offerId=7'))
    expect(window.location.search).not.toContain('xboardAccountLinkId')

    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }))
    await waitFor(() => expectUrl('/'))
  })

  it.each([
    ['mobile', '返回上一页'],
    ['tablet', '返回商店'],
    ['desktop', '返回上一页'],
  ] as const)('direct-entry /product/42 (idx=0) -> PreSales -> Back -> PDP Back falls back to category without exiting (%s)', async (layout, pdpBackName) => {
    installViewport(layout === 'desktop' ? 'desktop3' : layout)
    resetBrowserHistoryAt('/product/42')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<div data-testid="store-home">STORE</div>} />
          <Route path="/product/:id" element={<ProductEntryHarness layout={layout} />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(await screen.findByTestId('presales-entry-button'))
    await waitFor(() => expectUrl('/pre-sales/MNPS-42?productId=42'))
    await screen.findByTestId('presales-chat-panel')

    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/product/42'))

    fireEvent.click(screen.getByRole('button', { name: pdpBackName }))
    await waitFor(() => expectUrl('/?category=vpn'))
    expect(useAppStore.getState().storeCategory).toBe('vpn')
  })

  it('ShopPage -> PreSales -> Back returns to /shops/10 and next browser back reaches /', async () => {
    installViewport('mobile')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/shops/10">进店</Link>} />
          <Route path="/shops/:merchantId" element={<ShopEntryHarness />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '进店' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/shops/10'))

    const btn = screen.getByRole('button', { name: '店铺售前咨询' })
    await waitFor(() => expect(btn).not.toBeDisabled())
    fireEvent.click(btn)
    await waitFor(() => expectUrl('/pre-sales/MNPS-42'))
    await screen.findByTestId('presales-chat-panel')

    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/shops/10'))

    act(() => { window.history.back() })
    await waitFor(() => expectUrl('/'))
  })

  it('P1-03: desktop rail switch A -> B uses REPLACE, preserves /support?q=... on mobile shrink Back, and next Back reaches /', async () => {
    installViewport('desktop3')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/support?channel=pre_sales&q=星河">打开收件箱</Link>} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '打开收件箱' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support?channel=pre_sales&q=星河'))

    // Open thread A (PUSH)
    fireEvent.click(await screen.findByTestId('presales-conversation-row'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/pre-sales/MNPS-42'))
    await screen.findByTestId('presales-chat-panel')

    // Switch to thread B in desktop rail (REPLACE — must NOT leave A in history stack!)
    fireEvent.click(await screen.findByTestId('support-ticket-row'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/MNTK-50'))
    await screen.findByTestId('support-ticket-page')

    // Shrink viewport to mobile and click Back -> returns straight to /support?channel=pre_sales&q=星河 (NOT A!).
    act(() => { switchViewport('mobile') })
    fireEvent.click(await screen.findByTestId('support-ticket-back-link'))
    await waitFor(() => expectUrl('/support?channel=pre_sales&q=星河'))

    // Next browser back goes straight to / (zero stranded A!).
    act(() => { window.history.back() })
    await waitFor(() => expectUrl('/'))
  })

  it('P1-03: entering thread A from /product/42 on desktop then switching to B drops product origin instead of mislabeling B', async () => {
    installViewport('desktop3')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/product/42">去商品</Link>} />
          <Route path="/product/:id" element={<ProductEntryHarness layout="desktop" />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '去商品' }))
    fireEvent.click(await screen.findByTestId('presales-entry-button'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/pre-sales/MNPS-42?productId=42'))
    expect(await screen.findByTestId('presales-back-link')).toHaveTextContent('返回商品详情')

    // Switch to unrelated ticket B in left rail -> replaces A and drops product origin.
    fireEvent.click(await screen.findByTestId('support-ticket-row'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/MNTK-50'))
    await screen.findByTestId('support-ticket-page')
    expect(screen.queryByTestId('support-ticket-back-link')).toBeNull()

    // Shrink to mobile -> Back link is 我的工单 (/support) and replaces cleanly without returning to A.
    act(() => { switchViewport('mobile') })
    const back = await screen.findByTestId('support-ticket-back-link')
    expect(back).toHaveTextContent('我的工单')
    fireEvent.click(back)
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support'))
    act(() => { window.history.back() })
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/product/42'))
  })

  it('P1-02: Orders /orders?tab=active&focus=50 -> contactMerchant cleans focus param before PUSH and returns to /orders?tab=active', async () => {
    installViewport('mobile')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/orders?tab=active&focus=50">打开聚焦订单</Link>} />
          <Route path="/orders" element={<OrdersWithModalHarness />} />
          <Route path="/support/new" element={<SupportNewPage />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '打开聚焦订单' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/orders?tab=active&focus=50'))

    fireEvent.click(await screen.findByTestId('order-contact-merchant'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/MNTK-50'))

    const back = await screen.findByTestId('support-ticket-back-link')
    expect(back).toHaveTextContent('返回我的订单')
    fireEvent.click(back)
    await waitFor(() => expectUrl('/orders?tab=active'))
    expect(screen.getByTestId('orders-harness')).toHaveAttribute('data-focus', '')

    act(() => { window.history.back() })
    await waitFor(() => expectUrl('/'))
  })

  it('Orders -> SupportNewPage -> submit (replace) -> SupportTicketPage -> Back -> /orders -> Back -> / AND direct /support/new Cancel replaces safely', async () => {
    installViewport('mobile')
    supportApi.getOpenConversation.mockResolvedValue(null)
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/orders">订单页</Link>} />
          <Route path="/orders" element={<OrdersWithModalHarness />} />
          <Route path="/support/new" element={<SupportNewPage />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '订单页' }))
    fireEvent.click(await screen.findByTestId('order-contact-merchant'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/new?to=merchant&orderId=50'))

    fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '需要核对发货内容' } })
    fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/MNTK-NEW-50'))

    const back = await screen.findByTestId('support-ticket-back-link')
    expect(back).toHaveTextContent('返回我的订单')
    fireEvent.click(back)
    await waitFor(() => expectUrl('/orders'))

    act(() => { window.history.back() })
    await waitFor(() => expectUrl('/'))
    cleanup()

    // Direct open /support/new (idx=0) -> Cancel replaces to /support (never exits app).
    resetBrowserHistoryAt('/support/new')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/support/new" element={<SupportNewPage />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support'))
    expect((window.history.state as { idx?: number } | null)?.idx).toBe(0)
  })

  it('P1-04: late async responses in OrderDetailModal, NotificationsPage, and AnnouncementCenter abort navigation after close/unmount/account switch', async () => {
    installViewport('mobile')

    // 1. OrderDetailModal: unmount while getOpenConversation is pending -> late resolve MUST NOT navigate.
    let resolveConv!: (v: string | null) => void
    supportApi.getOpenConversation.mockImplementationOnce(() => new Promise((r) => { resolveConv = r }))
    const modalView = render(
      <BrowserRouter>
        <UrlProbe />
        <OrderDetailModal order={sampleOrder} onClose={vi.fn()} />
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByTestId('order-contact-merchant'))
    modalView.unmount()
    await act(async () => { resolveConv('MNTK-LATE') })
    expect(window.location.pathname).toBe('/')

    // 2. NotificationsPage: switch account while markAsRead is pending -> late resolve MUST NOT navigate.
    resetBrowserHistoryAt('/notifications')
    let resolveRead!: () => void
    notificationsApi.getNotifications.mockResolvedValueOnce({
      notifications: [{
        id: 11,
        category: 'support',
        eventType: 'support.reply',
        title: '客服回复',
        body: '有新消息',
        deeplink: '/support/MNTK-50',
        status: 'unread',
        createdAt: '2026-12-25T10:00:00Z',
        readAt: null,
        meta: {},
      }],
      nextCursor: null,
      hasMore: false,
    })
    notificationsApi.markAsRead.mockImplementationOnce(() => new Promise<void>((r) => { resolveRead = r }))
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/support/:ticketNo" element={<div data-testid="arrived-ticket">TICKET</div>} />
        </Routes>
      </BrowserRouter>,
    )
    fireEvent.click(await screen.findByTestId('notification-item-11'))
    act(() => { setBuyerSession(2, 'sid-b', 2) })
    await act(async () => { resolveRead() })
    expect(screen.getByTestId('url-probe')).toHaveTextContent('/notifications')
    expect(screen.queryByTestId('arrived-ticket')).toBeNull()
    cleanup()

    // 3. AnnouncementCenter: close dialog while markAsRead is pending -> late resolve MUST NOT navigate.
    resetBrowserHistoryAt('/orders')
    setBuyerSession(1, 'sid-a', 1)
    let resolveCenterRead!: () => void
    notificationsApi.getNotifications.mockResolvedValue({
      notifications: [{
        id: 22,
        category: 'support',
        eventType: 'support.reply',
        title: '新售前回复',
        body: '点击查看',
        deeplink: '/pre-sales/MNPS-42',
        status: 'unread',
        createdAt: '2026-12-25T10:00:00Z',
        readAt: null,
        meta: {},
      }],
      nextCursor: null,
      hasMore: false,
    })
    notificationsApi.markAsRead.mockImplementationOnce(() => new Promise<void>((r) => { resolveCenterRead = r }))
    useAppStore.setState({ notificationUnreadCount: 1 })
    const centerView = render(
      <BrowserRouter>
        <UrlProbe />
        <AnnouncementCenter
          open
          onOpenChange={vi.fn()}
          items={[]}
          unreadCount={0}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
        />
      </BrowserRouter>,
    )
    fireEvent.click(await screen.findByText('新售前回复'))
    centerView.rerender(
      <BrowserRouter>
        <UrlProbe />
        <AnnouncementCenter
          open={false}
          onOpenChange={vi.fn()}
          items={[]}
          unreadCount={0}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
        />
      </BrowserRouter>,
    )
    await act(async () => { resolveCenterRead() })
    expect(window.location.pathname).toBe('/orders')
  })

  it('direct-open /pre-sales/MNPS-42 (idx=0) replaces with /support?tab=pre-sales AND fatal 404 explicit list link replaces to list instead of product', async () => {
    installViewport('mobile')
    resetBrowserHistoryAt('/pre-sales/MNPS-42')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )
    await screen.findByTestId('presales-chat-panel')
    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/support?tab=pre-sales'))
    expect((window.history.state as { idx?: number } | null)?.idx).toBe(0)
    cleanup()

    // Clicking back DURING loading skeleton also replaces safely without leaving chat entry.
    resetBrowserHistoryAt('/pre-sales/MNPS-LOADING')
    preSalesApi.getBuyerPreSales.mockImplementationOnce(() => new Promise(() => {}))
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )
    await screen.findByTestId('presales-chat-skeleton')
    fireEvent.click(screen.getByTestId('presales-back-link'))
    await waitFor(() => expectUrl('/support?tab=pre-sales'))
    expect((window.history.state as { idx?: number } | null)?.idx).toBe(0)
    cleanup()

    // Fatal 404 when entered from /product/42 -> explicit "返回客服消息" button goes to /support?tab=pre-sales (replace), NOT /product/42.
    resetBrowserHistoryAt('/')
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({ response: { status: 404, data: { error: { message: '会话不存在' } } } })
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/product/42">去商品</Link>} />
          <Route path="/product/:id" element={<ProductEntryHarness layout="mobile" />} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '去商品' }))
    fireEvent.click(await screen.findByTestId('presales-entry-button'))
    await screen.findByTestId('presales-chat-error')
    fireEvent.click(screen.getByRole('link', { name: '返回客服消息' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support?tab=pre-sales'))
    act(() => { window.history.back() })
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/product/42'))
  })

  it('account switch clears prior user /support?q=... on browser back without querying with old search term', async () => {
    installViewport('mobile')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/support?q=buyer-a-secret">去收件箱</Link>} />
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<SupportPage />} />
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: '去收件箱' }))
    await screen.findByTestId('presales-conversation-row')
    fireEvent.click(screen.getByTestId('presales-conversation-row'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/pre-sales/MNPS-42'))

    supportApi.listSupportInbox.mockClear()
    act(() => { setBuyerSession(2, 'sid-b', 2) })
    // Browser back lands on old /support?q=buyer-a-secret -> must synchronously wipe q before querying Buyer B.
    act(() => { window.history.back() })
    await waitFor(() => expect(screen.getByTestId('support-inbox-search')).toHaveValue(''))
    await waitFor(() => expect(window.location.search).not.toContain('buyer-a-secret'))
    // Ensure Buyer B NEVER fired an inbox request containing Buyer A's search term.
    for (const [query] of supportApi.listSupportInbox.mock.calls) {
      expect((query as { q?: string } | undefined)?.q ?? '').not.toContain('buyer-a-secret')
    }
  })

  it('RechargePage strips PayPal approval params on support entry and MerchantShell returns to exact merchant subpage on Cancel', async () => {
    installViewport('mobile')
    resetBrowserHistoryAt('/')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to={`/recharge?order=${VALID_GUID}&PayerID=PAYER1&token=TOK1`}>充值回调</Link>} />
          <Route path="/recharge" element={<RechargePage />} />
          <Route path="/support/new" element={<SupportNewPage />} />
        </Routes>
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '充值回调' }))
    fireEvent.click(await screen.findByTestId('recharge-contact-platform'))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/new?category=recharge'))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent(`/recharge?order=${VALID_GUID}`))
    expect(window.location.search).not.toContain('PayerID')
    expect(window.location.search).not.toContain('token')
    cleanup()

    // MerchantShell on /merchant/workbench -> 联系平台 -> Cancel pops straight back to /merchant/workbench.
    installViewport('desktop3')
    resetBrowserHistoryAt('/')
    setBuyerSession(1, 'sid-m', 1, 'merchant')
    render(
      <BrowserRouter>
        <UrlProbe />
        <Routes>
          <Route path="/" element={<Link to="/merchant/workbench">进待办</Link>} />
          <Route path="/merchant/workbench" element={<MerchantShell active="workbench"><div>WORKBENCH</div></MerchantShell>} />
          <Route path="/support/new" element={<SupportNewPage />} />
        </Routes>
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '进待办' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/merchant/workbench'))
    fireEvent.click(screen.getByRole('button', { name: '联系平台' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/support/new?as=merchant'))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.getByTestId('url-probe')).toHaveTextContent('/merchant/workbench'))
  })
})
