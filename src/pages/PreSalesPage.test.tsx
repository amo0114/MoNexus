import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PreSalesPage from './PreSalesPage'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import type { PreSalesBuyerDetail } from '../types/support'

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

const supportApi = vi.hoisted(() => ({
  getSupportUnreadSummary: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const detailFixture: PreSalesBuyerDetail = {
  conversationNo: 'MNPS20261222-OPTB0001',
  merchantId: 10,
  merchantName: '墨缘精选商家',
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
  serviceHoursText: '每日 09:00-23:00（北京时间）',
  unreadCount: 0,
  lastActivityAt: '2026-12-22T10:00:05Z',
  createdAt: '2026-12-22T10:00:00Z',
  aiEnabled: true,
  aiDisclosureVersion: '1.2',
  buyerMessageEpoch: 1,
  messages: [
    {
      id: 1,
      kind: 'message',
      author: 'buyer',
      senderType: 'human',
      authorDisplayName: '买家A',
      body: '支持 macOS 吗？',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: '2026-12-22T10:00:00Z',
    },
  ],
}

function setSession(id: number, email: string): string {
  useAuthStore.setState({
    user: { id, email, nickname: `买家${id}`, role: 'user', points: 100 } as never,
    accessToken: `tok-${id}`,
    isLoggedIn: true,
    sessionId: `sess-${id}`,
    authEpoch: id,
  })
  return getAuthSessionScopeKey(useAuthStore.getState())!
}

let viewportState = { desktop: true, mobile: false }
const viewportListeners = new Set<() => void>()

function installViewportMock(desktop: boolean, mobile: boolean) {
  viewportState = { desktop, mobile }
  viewportListeners.clear()
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const getMatches = () =>
      query === MOBILE_MEDIA_QUERY
        ? viewportState.mobile
        : query.includes('1024px')
          ? viewportState.desktop
          : false
    const mql = {
      get matches() { return getMatches() },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => { viewportListeners.add(cb) },
      removeEventListener: (_type: string, cb: () => void) => { viewportListeners.delete(cb) },
      addListener: (cb: () => void) => { viewportListeners.add(cb) },
      removeListener: (cb: () => void) => { viewportListeners.delete(cb) },
      dispatchEvent: vi.fn(),
    }
    return mql as unknown as MediaQueryList
  })
}

function setViewport(desktop: boolean, mobile: boolean) {
  viewportState = { desktop, mobile }
  for (const cb of viewportListeners) cb()
}

function LoginProbe() {
  const loc = useLocation()
  return (
    <div data-testid="login-probe">
      {loc.pathname}{loc.search}|state={JSON.stringify(loc.state)}
    </div>
  )
}

describe('PreSalesPage Desktop Option B, P0-01 isolation, P1/P2 invariants', () => {
  let sessionA = ''

  beforeEach(() => {
    vi.resetAllMocks()
    useAppStore.setState({ notificationStreamState: 'healthy', supportUnreadSummary: null })
    sessionA = setSession(1, 'buyer-a@test.local')
    preSalesApi.getBuyerPreSales.mockResolvedValue(detailFixture)
    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({
      conversationNo: detailFixture.conversationNo,
      lastReadMessageId: 1,
      lastReadAt: '2026-12-22T10:00:06Z',
    })
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })
    catalogApi.getPublicProductDetail.mockResolvedValue({
      id: 202,
      name: '高速节点季度企业包 (90天)',
      imageUrl: null,
      price: 1500,
      merchant: { id: 10, name: '墨缘精选商家' },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders Desktop Option B right rail with distinct switch card & current product card and ZERO duplicate switch controls', async () => {
    installViewportMock(true, false)
    preSalesApi.switchPreSalesContextProduct.mockResolvedValue({
      ...detailFixture,
      sourceProduct: { id: 202, name: '高速节点季度企业包 (90天)', imageUrl: null, price: 1500 },
      lastActivityAt: '2026-12-22T10:01:00Z',
    })

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/pre-sales/${detailFixture.conversationNo}`,
            search: '?productId=202',
            state: {
              entrySessionKey: sessionA,
              returnTo: '/product/202',
              returnLabel: '返回商品详情',
            },
          },
        ]}
      >
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/product/202')
    expect(screen.getByTestId('presales-all-messages-link')).toHaveAttribute('href', '/support?tab=pre-sales')

    expect(screen.getAllByTestId('presales-switch-product-card')).toHaveLength(1)
    expect(screen.getByTestId('presales-switch-product-card')).toHaveTextContent('高速节点季度企业包 (90天)')
    expect(screen.getByTestId('presales-current-product-card')).toHaveTextContent('商家自营高速节点包')

    fireEvent.click(screen.getByTestId('presales-switch-product-confirm'))
    await waitFor(() => expect(preSalesApi.switchPreSalesContextProduct).toHaveBeenCalledWith(
      detailFixture.conversationNo,
      202,
      expect.any(String),
    ))
  })

  it('rejects unsafe external returnTo and strips account-bound query params on product return links', async () => {
    installViewportMock(true, false)
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/pre-sales/${detailFixture.conversationNo}`,
            state: {
              entrySessionKey: sessionA,
              returnTo: '//evil.example/phish',
              returnLabel: '返回',
            },
          },
        ]}
      >
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('presales-right-rail')
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/support?tab=pre-sales')
    expect(screen.queryByTestId('presales-all-messages-link')).toBeNull()
  })

  it('P0-01: switching Buyer A -> Buyer B discards A router candidateProduct & returnTo and re-fetches allowed product for B', async () => {
    installViewportMock(true, false)
    preSalesApi.getPreSalesEntry
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '墨缘精选商家',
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
        merchantName: '墨缘精选商家',
        serviceHoursText: '每日 09:00-23:00',
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: 'CONV-BUYER-B',
      })

    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...detailFixture,
      conversationNo: 'CONV-BUYER-B',
      sourceProduct: { id: 100, name: 'B的当前商品', imageUrl: null, price: 300 },
    })

    // Buyer B is NOT allowed to see A's private product 202 (returns 404).
    catalogApi.getPublicProductDetail.mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }))

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/pre-sales/new',
            search: '?merchantId=10&productId=202',
            state: {
              entrySessionKey: sessionA,
              merchantName: '墨缘精选商家',
              candidateProduct: { id: 202, name: 'A专属隐藏商品', imageUrl: null, price: 777, merchantId: 10 },
              returnTo: '/product/202?xboardAccountLinkId=11111111-2222-4333-8444-555555555555',
              returnLabel: '返回商品详情',
            },
          },
        ]}
      >
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('A专属隐藏商品')).toBeInTheDocument()
    // Even for same session A, account-bound query param is stripped from returnTo.
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/product/202')

    // Switch live SPA session from Buyer A to Buyer B.
    act(() => {
      setSession(2, 'buyer-b@test.local')
    })

    expect(await screen.findByText('B的当前商品')).toBeInTheDocument()
    expect(catalogApi.getPublicProductDetail).toHaveBeenCalledWith(202)
    expect(screen.queryByText('A专属隐藏商品')).toBeNull()
    expect(screen.queryByText('777')).toBeNull()
    expect(screen.queryByTestId('presales-switch-product-card')).toBeNull()
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/support?tab=pre-sales')
  })

  it('P1-02 (part 1): async product detail resolution never re-probes entry and preserves unsent draft', async () => {
    installViewportMock(true, false)
    let resolveProduct!: (val: unknown) => void
    catalogApi.getPublicProductDetail.mockImplementation(
      () => new Promise((r) => { resolveProduct = r }),
    )
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: '每日 09:00-23:00',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={['/pre-sales/new?merchantId=10&productId=202']}>
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const input = await screen.findByTestId('presales-composer-input') as HTMLTextAreaElement
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { value: 'unsent draft' } })
    expect(input.value).toBe('unsent draft')

    // Product detail resolves asynchronously AFTER user started typing.
    await act(async () => {
      resolveProduct({
        id: 202,
        name: '高速节点季度企业包 (90天)',
        imageUrl: null,
        price: 1500,
        merchant: { id: 10, name: '墨缘精选商家' },
      })
    })

    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1)
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('unsent draft')
  })

  it('P1-02 (part 2): sending BEFORE product detail resolves still creates conversation with sourceType="product" and URL productId', async () => {
    installViewportMock(true, false)
    // Product detail stays permanently pending throughout the send.
    catalogApi.getPublicProductDetail.mockImplementation(() => new Promise(() => {}))
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: '每日 09:00-23:00',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    })
    preSalesApi.createPreSalesConversation.mockResolvedValue({
      ...detailFixture,
      conversationNo: 'MNPS-CREATED-202',
    })

    render(
      <MemoryRouter initialEntries={['/pre-sales/new?merchantId=10&productId=202']}>
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const input = await screen.findByTestId('presales-composer-input') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '首条商品咨询' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))

    await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'product',
        productId: 202,
        body: '首条商品咨询',
      }),
      expect.any(String),
    ))
  })

  it('P1-03: live entry probe failure blocks creation even when same-session router state had canStart=true, and supports retry', async () => {
    installViewportMock(true, false)
    preSalesApi.getPreSalesEntry
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '墨缘精选商家',
        serviceHoursText: '每日 09:00-23:00',
        aiEnabled: false,
        aiDisclosureVersion: null,
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: null,
      })

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/pre-sales/new',
            search: '?merchantId=10&productId=202',
            state: {
              entrySessionKey: sessionA,
              merchantName: '墨缘精选商家',
              canStart: true,
            },
          },
        ]}
      >
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-entry-error')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-composer-input')).toBeNull()
    expect(screen.queryByTestId('presales-quick-prompts')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('presales-composer-input')).toBeInTheDocument()
  })

  it('P1-06: never shows switch-product card when URL productId belongs to a different merchant', async () => {
    installViewportMock(true, false)
    catalogApi.getPublicProductDetail.mockResolvedValue({
      id: 999,
      name: '别家店铺商品',
      imageUrl: null,
      price: 888,
      merchant: { id: 99, name: '其他店铺' },
    })

    render(
      <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}?productId=999`]}>
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-switch-product-card')).toBeNull()
    expect(screen.queryByText('别家店铺商品')).toBeNull()
  })

  it('P1-04: unauthenticated /pre-sales/new redirects to /login with canonical returnTo accepted by LoginPage', async () => {
    installViewportMock(true, false)
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={['/pre-sales/new?merchantId=10&productId=202&junk=1']}>
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    const probe = await screen.findByTestId('login-probe')
    expect(probe).toHaveTextContent('/login|state={"returnTo":"/pre-sales/new?merchantId=10&productId=202"}')
  })

  it('P2-01: resizing across the 768px breakpoint keeps PreSalesChatPanel mounted and preserves unsent draft', async () => {
    installViewportMock(true, false)
    render(
      <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}`]}>
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const input = await screen.findByTestId('presales-composer-input') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'rotate draft' } })
    expect(input.value).toBe('rotate draft')

    act(() => {
      setViewport(false, true)
    })

    expect(screen.getByTestId('presales-mobile-appbar')).toBeInTheDocument()
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('rotate draft')
  })

  it('P2-03: mobile immersive fatal 404 keeps an in-app back navigation link', async () => {
    installViewportMock(false, true)
    preSalesApi.getBuyerPreSales.mockRejectedValue(
      Object.assign(new Error('Not Found'), { response: { status: 404, data: { error: { message: '会话不存在' } } } }),
    )

    render(
      <MemoryRouter initialEntries={['/pre-sales/NO-SUCH-CONV']}>
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/support?tab=pre-sales')
  })

  it('P2-R2-01: mobile immersive loading skeleton for existing conversation preserves in-app back navigation', async () => {
    installViewportMock(false, true)
    preSalesApi.getBuyerPreSales.mockImplementation(() => new Promise(() => {}))

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/pre-sales/${detailFixture.conversationNo}`,
            state: {
              entrySessionKey: sessionA,
              returnTo: '/product/100',
              returnLabel: '返回商品详情',
            },
          },
        ]}
      >
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-chat-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/product/100')
  })

  it('P2-R3-03: desktop right-rail loading skeleton clears on non-fatal initial GET failure and recovers on retry', async () => {
    installViewportMock(true, false)
    preSalesApi.getBuyerPreSales
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(detailFixture)

    render(
      <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}`]}>
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull())
    expect(screen.queryByTestId('presales-right-rail')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull()
  })

  it('P2-R4-02: concurrent cs.buyer invalidation during failing initial GET still exits skeleton with Retry UI on desktop', async () => {
    installViewportMock(true, false)
    let rejectFirst!: (err: Error) => void
    preSalesApi.getBuyerPreSales
      .mockImplementationOnce(() => new Promise((_, rej) => { rejectFirst = rej }))
      .mockResolvedValueOnce(detailFixture)

    render(
      <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}`]}>
        <Routes>
          <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-chat-skeleton')).toBeInTheDocument()
    expect(screen.getByTestId('presales-right-rail-skeleton')).toBeInTheDocument()

    // Trigger concurrent cs.buyer background invalidation while initial GET is still in flight:
    // coalesced without preempting the in-flight initial load.
    const { getInvalidationScheduler } = await import('../realtime/runtime')
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(1)

    // Initial GET fails -> skeleton MUST exit into Retry error UI!
    act(() => {
      rejectFirst(new Error('initial network fail'))
    })

    expect(await screen.findByTestId('presales-chat-error')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull())
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()

    // Clicking Retry recovers cleanly into the live desktop workspace.
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('presales-right-rail')).toBeInTheDocument()
  })

  it('P1-R5-01: slow 12s success & 15s failure under 10s degraded polling never preempt initial load or trap skeletons', async () => {
    installViewportMock(true, false)
    const { useAppStore } = await import('../stores/appStore')
    useAppStore.setState({ notificationStreamState: 'degraded' })
    vi.useFakeTimers()

    try {
      // Subcase 1: 12s slow GET succeeds despite 10s degraded polling over 55s.
      preSalesApi.getBuyerPreSales.mockImplementation(
        () => new Promise((resolve) => {
          setTimeout(() => resolve(detailFixture), 12_000)
        }),
      )

      const first = render(
        <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}`]}>
          <Routes>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Routes>
        </MemoryRouter>,
      )

      expect(screen.getByTestId('presales-chat-skeleton')).toBeInTheDocument()
      expect(screen.getByTestId('presales-right-rail-skeleton')).toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_500)
      })
      expect(screen.queryByTestId('presales-chat-skeleton')).toBeNull()
      expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull()
      expect(screen.getByTestId('presales-right-rail')).toBeInTheDocument()
      first.unmount()

      // Subcase 2: 15s slow GET fails despite 10s degraded polling over 55s -> exits skeletons with Retry, then recovers.
      let attempt = 0
      preSalesApi.getBuyerPreSales.mockImplementation(
        () => new Promise((resolve, reject) => {
          attempt += 1
          if (attempt <= 4) {
            setTimeout(() => reject(new Error('slow timeout')), 15_000)
          } else {
            setTimeout(() => resolve(detailFixture), 500)
          }
        }),
      )

      render(
        <MemoryRouter initialEntries={[`/pre-sales/${detailFixture.conversationNo}`]}>
          <Routes>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Routes>
        </MemoryRouter>,
      )

      expect(screen.getByTestId('presales-chat-skeleton')).toBeInTheDocument()
      expect(screen.getByTestId('presales-right-rail-skeleton')).toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(55_000)
      })
      expect(screen.queryByTestId('presales-chat-skeleton')).toBeNull()
      expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull()
      expect(screen.getByTestId('presales-chat-error')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()

      // Explicit Retry recovers cleanly.
      attempt = 10
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '重试' }))
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(screen.getByTestId('presales-right-rail')).toBeInTheDocument()
      expect(screen.queryByTestId('presales-right-rail-skeleton')).toBeNull()
    } finally {
      vi.useRealTimers()
      useAppStore.setState({ notificationStreamState: 'idle' })
    }
  })

  it('P1-R6-01: /new offscreen retry after live getPreSalesEntry confirms AI disabled reuses K1 without aiDisclosureVersion', async () => {
    installViewportMock(true, false)
    const entry = {
      available: true as const,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
      serviceHoursText: null,
    }
    preSalesApi.getPreSalesEntry
      .mockResolvedValueOnce(entry)
      .mockResolvedValue({ ...entry, aiEnabled: false, aiDisclosureVersion: null })
    preSalesApi.createPreSalesConversation.mockRejectedValue(new Error('timeout'))

    render(
      <MemoryRouter initialEntries={['/pre-sales/new?merchantId=10']}>
        <Routes>
          <Route path="/pre-sales/new" element={<PreSalesPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const banner = await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'new retry' } })
    const send = screen.getByTestId('presales-composer-send')

    await act(async () => { fireEvent.click(send) })
    const firstKey = preSalesApi.createPreSalesConversation.mock.calls[0][1]
    expect(preSalesApi.createPreSalesConversation.mock.calls[0][0].aiDisclosureVersion).toBe('1.2')

    // Scroll disclosure banner offscreen; live entry reconciliation now reports aiEnabled: false.
    vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: -200, top: -200, left: 0, right: 320, bottom: -128, width: 320, height: 72, toJSON: () => ({}),
    } as DOMRect)

    await act(async () => { fireEvent.click(send) })
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
    expect(preSalesApi.createPreSalesConversation.mock.calls[1]).toEqual([
      { sourceType: 'shop', merchantId: 10, body: 'new retry' },
      firstKey,
    ])
  })

  it('R2-01 + R3-01 + R3-03: preserves draft B under React StrictMode across /new -> /:convNo and never refills it on browser Back after sending', async () => {
    const createdConv: PreSalesBuyerDetail = {
      conversationNo: 'MNPS-CREATED-DRAFT-1',
      merchantId: 10,
      merchantName: '极光小店',
      merchantStatus: 'active',
      sourceType: 'shop',
      initialProduct: null,
      sourceProduct: null,
      status: 'open',
      storedStatus: 'open',
      closeReason: null,
      closedAt: null,
      graceCloseAt: null,
      receptionStatus: 'ai_replied',
      serviceHoursText: null,
      unreadCount: 0,
      lastActivityAt: '2026-12-23T06:00:00Z',
      createdAt: '2026-12-23T06:00:00Z',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      buyerMessageEpoch: 1,
      messages: [
        {
          id: 1,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: null,
          body: '首条消息A',
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-23T06:00:00Z',
        },
      ],
    }
    const afterDraftBSentConv: PreSalesBuyerDetail = {
      ...createdConv,
      buyerMessageEpoch: 2,
      lastActivityAt: '2026-12-23T06:01:00Z',
      messages: [
        ...createdConv.messages,
        {
          id: 2,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: null,
          body: 'draft B',
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-23T06:01:00Z',
        },
      ],
    }

    function NavControls() {
      const nav = useNavigate()
      return (
        <div>
          <button type="button" onClick={() => nav('/support')}>离开去列表</button>
          <button type="button" onClick={() => nav(-1)}>浏览器后退</button>
        </div>
      )
    }

    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '极光小店',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    })
    preSalesApi.createPreSalesConversation
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(createdConv)
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValueOnce(afterDraftBSentConv)
    preSalesApi.getBuyerPreSales.mockResolvedValue(createdConv)

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 20, top: 20, left: 0, right: 320, bottom: 72, width: 320, height: 52, toJSON: () => ({}),
    } as DOMRect)

    try {
      render(
        <StrictMode>
          <MemoryRouter initialEntries={['/pre-sales/new?merchantId=10']}>
            <NavControls />
            <Routes>
              <Route path="/pre-sales/new" element={<PreSalesPage />} />
              <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
              <Route path="/support" element={<div data-testid="support-hub">客服列表</div>} />
            </Routes>
          </MemoryRouter>
        </StrictMode>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      const input = screen.getByTestId('presales-composer-input') as HTMLTextAreaElement
      fireEvent.change(input, { target: { value: '首条消息A' } })
      await act(async () => {
        fireEvent.click(screen.getByTestId('presales-composer-send'))
      })
      expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('待确认·重试核对')
      const firstKey = preSalesApi.createPreSalesConversation.mock.calls[0][1]

      // User edits composer to draft B before clicking 重试核对 on message A.
      fireEvent.change(input, { target: { value: 'draft B' } })
      await act(async () => {
        fireEvent.click(screen.getByTestId('presales-local-send-retry'))
      })

      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
      expect(preSalesApi.createPreSalesConversation.mock.calls[1]).toEqual([
        { sourceType: 'shop', merchantId: 10, body: '首条消息A', aiDisclosureVersion: '1.2' },
        firstKey,
      ])

      // R3-01: under React StrictMode, draft B MUST survive mount + effect replay after /new -> /:convNo!
      await screen.findByText('首条消息A')
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('draft B')

      // Send draft B, navigate away, then navigate back via browser history -> R3-03 MUST NOT refill draft B!
      preSalesApi.getBuyerPreSales.mockResolvedValue(afterDraftBSentConv)
      await act(async () => {
        fireEvent.click(screen.getByTestId('presales-composer-send'))
      })
      await waitFor(() =>
        expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe(''),
      )

      fireEvent.click(screen.getByRole('button', { name: '离开去列表' }))
      expect(await screen.findByTestId('support-hub')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '浏览器后退' }))
      await screen.findByText('draft B')
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('')
    } finally {
      rectSpy.mockRestore()
    }
  })
})
