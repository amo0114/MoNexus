import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PreSalesPage from './PreSalesPage'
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

function mockViewport(desktop: boolean, mobile: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches:
      query.includes('1024px') ? desktop :
      query.includes('767px') ? mobile :
      false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}

describe('PreSalesPage Desktop Option B & safe returnTo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ notificationStreamState: 'healthy', supportUnreadSummary: null })
    useAuthStore.setState({
      user: { id: 1, email: 'buyer@test.local', nickname: '买家A', role: 'user', points: 100 } as never,
      accessToken: 'tok-1',
      isLoggedIn: true,
      sessionId: 'sess-1',
      authEpoch: 1,
    })
    preSalesApi.getBuyerPreSales.mockResolvedValue(detailFixture)
    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({
      conversationNo: detailFixture.conversationNo,
      lastReadMessageId: 1,
      lastReadAt: '2026-12-22T10:00:06Z',
    })
    catalogApi.getPublicProductDetail.mockResolvedValue({
      id: 202,
      name: '高速节点季度企业包 (90天)',
      imageUrl: null,
      price: 1500,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders Desktop Option B right rail with distinct switch card & current product card and ZERO duplicate switch controls', async () => {
    mockViewport(true, false)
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
            state: { returnTo: '/product/202', returnLabel: '返回商品详情' },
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

    // Exactly ONE switch product card & confirm button (in the right rail, never duplicated inline).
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

  it('rejects unsafe external returnTo values and falls back to /support?tab=pre-sales', async () => {
    mockViewport(true, false)
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: `/pre-sales/${detailFixture.conversationNo}`,
            state: { returnTo: '//evil.example/phish', returnLabel: '返回' },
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
})
