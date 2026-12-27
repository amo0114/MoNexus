import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DesktopPurchasePanel from '../catalog/productDetail/desktop/DesktopPurchasePanel'
import MobilePurchaseBar from '../catalog/productDetail/mobile/MobilePurchaseBar'
import ProductDetailTablet from '../catalog/productDetail/ProductDetailTablet'
import PreSalesChatPanel from '../preSales/PreSalesChatPanel'
import PreSalesEntryTrigger from '../preSales/PreSalesEntryTrigger'
import SupportTicketPage from '../../pages/SupportTicketPage'
import { getInvalidationScheduler } from '../../realtime/runtime'
import {
  PRESALES_ENTRY_PRESENCE_FRESH_MS,
  PRESALES_ENTRY_VISIBLE_REFRESH_MS,
  usePreSalesEntry,
  type SharedPreSalesEntryController,
} from '../../hooks/usePreSalesEntry'
import { useAuthStore } from '../../stores/authStore'
import type { BuyerShopCsStatus, PreSalesEntry } from '../../types/support'
import ShopCsPresenceBadge from './ShopCsPresenceBadge'

const preSalesMocks = vi.hoisted(() => ({
  getPreSalesEntry: vi.fn(),
  getMyPreSalesConversation: vi.fn(),
  createPreSalesConversation: vi.fn(),
  sendBuyerPreSalesMessage: vi.fn(),
  handoffPreSalesConversation: vi.fn(),
  closeBuyerPreSalesConversation: vi.fn(),
  switchPreSalesProduct: vi.fn(),
  markBuyerPreSalesRead: vi.fn(),
}))

const supportMocks = vi.hoisted(() => ({
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  handoffTicket: vi.fn(),
  confirmTicket: vi.fn(),
  escalateTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  markTicketRead: vi.fn(),
  fetchMyAttachment: vi.fn(),
}))

vi.mock('../../api/preSales', () => preSalesMocks)
vi.mock('../../api/support', () => supportMocks)

function makeController(
  shopCsStatus: BuyerShopCsStatus | null,
  overrides: Partial<SharedPreSalesEntryController> = {},
): SharedPreSalesEntryController {
  return {
    entry: {
      available: true,
      merchantId: 1,
      merchantName: '测试店铺',
      serviceHoursText: '09:00-22:00',
      aiEnabled: true,
      aiDisclosureVersion: 'v1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
      shopCsStatus: shopCsStatus ?? undefined,
    },
    status: 'ready',
    loading: false,
    available: true,
    aiEnabled: true,
    resolvedConvNo: null,
    shopCsStatus,
    openPreSales: vi.fn(),
    product: null,
    ...overrides,
  }
}

const SAMPLE_PRODUCT = {
  id: 10,
  name: '测试商品',
  description: '商品说明',
  price: 100,
  stock: 5,
  imageUrl: null,
  category: { id: 1, name: '分类', slug: 'cat' },
  merchant: { id: 1, name: '测试店铺', status: 'active' },
  offers: [
    {
      id: 100,
      name: '默认规格',
      price: 100,
      stock: 5,
      availableStock: 5,
      deliveryMode: 'manual_service',
      isDefault: true,
      status: 'active',
    },
  ],
} as never

describe('ShopCsPresenceBadge & buyer entry freshness (Multi-CS P2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({
      isLoggedIn: true,
      authEpoch: 1,
      accessToken: 'tok-buyer',
      sessionId: 'sid-buyer',
      user: { id: 99, email: 'buyer@test.local', role: 'user' } as never,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  it('renders only when presenceMode=redis and status!=unknown, keeping human vs AI clearly separated', () => {
    const { rerender, container } = render(
      <ShopCsPresenceBadge shopCsStatus={{ status: 'human_online', presenceMode: 'redis' }} aiEnabled />,
    )
    expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工客服在线')

    rerender(<ShopCsPresenceBadge shopCsStatus={{ status: 'human_away', presenceMode: 'redis' }} aiEnabled />)
    expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工暂离 · AI 协助中')

    rerender(<ShopCsPresenceBadge shopCsStatus={{ status: 'human_offline', presenceMode: 'redis' }} aiEnabled={false} />)
    expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工暂未在线')

    rerender(<ShopCsPresenceBadge shopCsStatus={{ status: 'unknown', presenceMode: 'redis' }} aiEnabled />)
    expect(container.firstChild).toBeNull()

    rerender(<ShopCsPresenceBadge shopCsStatus={{ status: 'human_online', presenceMode: 'disabled' }} aiEnabled />)
    expect(container.firstChild).toBeNull()

    rerender(<ShopCsPresenceBadge shopCsStatus={{ status: 'human_online', presenceMode: 'degraded' }} aiEnabled />)
    expect(container.firstChild).toBeNull()
  })

  it('renders compact presence badge consistently across PreSalesEntryTrigger, DesktopPurchasePanel, ProductDetailTablet, and MobilePurchaseBar', () => {
    const ctrl = makeController({ status: 'human_online', presenceMode: 'redis' })

    const r1 = render(
      <MemoryRouter>
        <PreSalesEntryTrigger variant="card" controller={ctrl} />
        <PreSalesEntryTrigger variant="button" controller={ctrl} />
      </MemoryRouter>,
    )
    expect(r1.getAllByTestId('shop-cs-presence-badge')).toHaveLength(2)
    r1.unmount()

    const r2 = render(
      <MemoryRouter>
        <DesktopPurchasePanel
          product={SAMPLE_PRODUCT}
          offers={(SAMPLE_PRODUCT as { offers: never[] }).offers}
          visibleOffers={(SAMPLE_PRODUCT as { offers: never[] }).offers}
          offersExpanded={false}
          collapseThreshold={4}
          onToggleOffersExpanded={vi.fn()}
          activeOffer={(SAMPLE_PRODUCT as { offers: never[] }).offers[0]}
          onSelectOffer={vi.fn()}
          money={(v) => `${v} 积分`}
          price={100}
          balance={500}
          shortfall={0}
          shortfallHint={null}
          soldOut={false}
          stockTitle="有货"
          stockLabel="充足"
          favorite={false}
          onToggleFavorite={vi.fn()}
          purchaseDisabled={false}
          redeemLabel="立即兑换"
          onBuy={vi.fn()}
          onOpenSupport={vi.fn()}
          preSalesEntry={ctrl}
          shareRef={{ current: null }}
          onShare={vi.fn()}
        />
      </MemoryRouter>,
    )
    expect(r2.getByTestId('shop-cs-presence-badge')).toHaveTextContent('在线')
    r2.unmount()

    const r3 = render(
      <MemoryRouter>
        <ProductDetailTablet
          product={SAMPLE_PRODUCT}
          gallery={<div />}
          reviews={<div />}
          shareRef={{ current: null }}
          template={null}
          offers={(SAMPLE_PRODUCT as { offers: never[] }).offers}
          activeOffer={(SAMPLE_PRODUCT as { offers: never[] }).offers[0]}
          isMultiSku={false}
          selectedOfferId={100}
          onSelectOffer={vi.fn()}
          displayPrice={100}
          stockLabel="充足"
          stockTitle="有货"
          isLoggedIn
          userPoints={500}
          isInsufficient={false}
          isSoldOut={false}
          shortfall={0}
          favorite={false}
          deliveryTemplate={[]}
          highlights={[]}
          onToggleFavorite={vi.fn()}
          onOpenShare={vi.fn()}
          purchaseDisabled={false}
          redeemLabel="立即兑换"
          onRedeem={vi.fn()}
          onGoEarnPoints={vi.fn()}
          onOpenSupport={vi.fn()}
          preSalesEntry={ctrl}
          onBack={vi.fn()}
        />
      </MemoryRouter>,
    )
    expect(r3.getByTestId('shop-cs-presence-badge')).toHaveTextContent('在线')
    r3.unmount()

    const r4 = render(
      <MobilePurchaseBar
        favorite={false}
        onToggleFavorite={vi.fn()}
        offers={[{ id: 100, name: '默认规格' }]}
        activeOffer={{ id: 100, name: '默认规格' }}
        shortfall={0}
        pointSummary={null}
        price={100}
        money={(v) => `${v} 积分`}
        redeemLabel="立即兑换"
        purchaseDisabled={false}
        onBuy={vi.fn()}
        onOpenSupport={vi.fn()}
        preSalesEntry={ctrl}
        onChangeOffer={vi.fn()}
        changeOfferRef={{ current: null }}
      />,
    )
    expect(r4.getByTestId('shop-cs-presence-badge')).toHaveTextContent('在线')
    r4.unmount()
  })

  it('R2-P2-01: hides stale entry shopCsStatus after 3 minutes and silently refreshes on foreground return >= 60s', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T12:00:00.000Z'))

    const entryOnline: PreSalesEntry = {
      available: true,
      merchantId: 1,
      merchantName: '测试店铺',
      serviceHoursText: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
      shopCsStatus: { status: 'human_online', presenceMode: 'redis' },
    }
    const entryAway: PreSalesEntry = {
      ...entryOnline,
      shopCsStatus: { status: 'human_away', presenceMode: 'redis' },
    }
    preSalesMocks.getPreSalesEntry
      .mockResolvedValueOnce(entryOnline)
      .mockResolvedValueOnce(entryAway)

    const wrapper = ({ children }: { children: React.ReactNode }) => <MemoryRouter>{children}</MemoryRouter>
    const { result } = renderHook(() => usePreSalesEntry({ merchantId: 1, productId: 10 }), { wrapper })

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.shopCsStatus).toEqual({ status: 'human_online', presenceMode: 'redis' })

    // Advance past 3 min freshness window -> stale online badge degrades to unknown
    await act(async () => {
      vi.advanceTimersByTime(PRESALES_ENTRY_PRESENCE_FRESH_MS + 100)
    })
    expect(result.current.shopCsStatus).toEqual({ status: 'unknown', presenceMode: 'redis' })

    // Return to foreground (>= 60s since last probe) -> silent refresh updates to human_away without loading flash
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(preSalesMocks.getPreSalesEntry).toHaveBeenCalledTimes(2)
    expect(result.current.loading).toBe(false)
    expect(result.current.shopCsStatus).toEqual({ status: 'human_away', presenceMode: 'redis' })

    // Visibility toggle within < 60s does NOT trigger redundant probe
    await act(async () => {
      vi.advanceTimersByTime(PRESALES_ENTRY_VISIBLE_REFRESH_MS - 1_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(preSalesMocks.getPreSalesEntry).toHaveBeenCalledTimes(2)
  })

  it('shows shopCsStatus on PreSalesChatPanel (new + live cs.buyer) and SupportTicketPage (merchant only, never platform)', async () => {
    getInvalidationScheduler().clearAll()

    // 1. PreSalesChatPanel /pre-sales/new renders initialShopCsStatus from entry
    const preNew = render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={1}
          merchantName="测试店铺"
          initialAiEnabled
          initialShopCsStatus={{ status: 'human_away', presenceMode: 'redis' }}
          canStart
        />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工暂离 · AI 协助中')
    preNew.unmount()

    // 2. SupportTicketPage merchant channel shows badge & updates on cs.buyer incremental refresh
    supportMocks.markTicketRead.mockResolvedValue({ ticketNo: 'T-M-1', lastReadMessageId: 1, lastReadAt: '2026-12-26T12:00:00.000Z' })
    supportMocks.getMyTicket
      .mockResolvedValueOnce({
        ticketNo: 'T-M-1',
        channel: 'merchant',
        requesterRole: 'user',
        category: 'order',
        subject: '商家售后工单',
        status: 'open',
        order: { id: 1, orderNo: 'ORD-1' },
        merchantName: '测试店铺',
        aiEnabled: true,
        aiDisclosureVersion: 'v1.2',
        receptionStatus: 'waiting_human',
        shopCsStatus: { status: 'human_online', presenceMode: 'redis' },
        createdAt: '2026-12-26T10:00:00.000Z',
        lastActivityAt: '2026-12-26T10:00:00.000Z',
        lastVisibleActivityAt: '2026-12-26T10:00:00.000Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        closeReason: null,
        appealOutcome: null,
        escalatedAt: null,
        firstResponseDueAt: '2026-12-27T10:00:00.000Z',
        firstRespondedAt: null,
        messages: [],
      })
      .mockResolvedValueOnce({
        ticketNo: 'T-M-1',
        channel: 'merchant',
        requesterRole: 'user',
        category: 'order',
        subject: '商家售后工单',
        status: 'open',
        order: { id: 1, orderNo: 'ORD-1' },
        merchantName: '测试店铺',
        aiEnabled: true,
        aiDisclosureVersion: 'v1.2',
        receptionStatus: 'waiting_human',
        shopCsStatus: { status: 'human_offline', presenceMode: 'redis' },
        createdAt: '2026-12-26T10:00:00.000Z',
        lastActivityAt: '2026-12-26T10:00:00.000Z',
        lastVisibleActivityAt: '2026-12-26T10:00:00.000Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        closeReason: null,
        appealOutcome: null,
        escalatedAt: null,
        firstResponseDueAt: '2026-12-27T10:00:00.000Z',
        firstRespondedAt: null,
        messages: [],
      })

    const merchantView = render(
      <MemoryRouter initialEntries={['/support/T-M-1']}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工客服在线')
    })

    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      expect(screen.getByTestId('shop-cs-presence-badge')).toHaveTextContent('人工离线 · AI 协助中')
    })
    merchantView.unmount()

    // 3. SupportTicketPage platform channel NEVER renders ShopCsPresenceBadge
    supportMocks.getMyTicket.mockResolvedValueOnce({
      ticketNo: 'T-P-1',
      channel: 'platform',
      requesterRole: 'user',
      category: 'account',
      subject: '平台工单',
      status: 'open',
      order: null,
      merchantName: null,
      shopCsStatus: { status: 'human_online', presenceMode: 'redis' },
      createdAt: '2026-12-26T10:00:00.000Z',
      lastActivityAt: '2026-12-26T10:00:00.000Z',
      lastVisibleActivityAt: '2026-12-26T10:00:00.000Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      escalatedAt: null,
      firstResponseDueAt: '2026-12-27T10:00:00.000Z',
      firstRespondedAt: null,
      messages: [],
    })
    const platformView = render(
      <MemoryRouter initialEntries={['/support/T-P-1']}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => {
      expect(screen.getByText('平台工单')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('shop-cs-presence-badge')).toBeNull()
    platformView.unmount()
  })
})
