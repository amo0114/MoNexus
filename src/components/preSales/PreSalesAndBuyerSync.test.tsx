import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PreSalesChatPanel from './PreSalesChatPanel'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { PreSalesBuyerDetail } from '../../types/support'

const preSalesApi = vi.hoisted(() => ({
  getBuyerPreSales: vi.fn(),
  createPreSalesConversation: vi.fn(),
  sendBuyerPreSalesMessage: vi.fn(),
  switchPreSalesContextProduct: vi.fn(),
  handoffBuyerPreSales: vi.fn(),
  closeBuyerPreSales: vi.fn(),
  markBuyerPreSalesRead: vi.fn(),
}))
vi.mock('../../api/preSales', () => preSalesApi)

const supportApi = vi.hoisted(() => ({
  getSupportUnreadSummary: vi.fn(),
}))
vi.mock('../../api/support', () => supportApi)

const baseConv: PreSalesBuyerDetail = {
  conversationNo: 'MNPS20261221-TEST00000001',
  merchantId: 10,
  merchantName: '极光小店',
  merchantStatus: 'active',
  sourceType: 'product',
  initialProduct: { id: 100, name: '商品 A', imageUrl: null, price: 50 },
  sourceProduct: { id: 100, name: '商品 A', imageUrl: null, price: 50 },
  status: 'open',
  storedStatus: 'open',
  closeReason: null,
  closedAt: null,
  graceCloseAt: null,
  receptionStatus: 'ai_replied',
  serviceHoursText: '每日 09:00-21:00',
  unreadCount: 0,
  lastActivityAt: '2026-12-21T08:00:00Z',
  createdAt: '2026-12-21T08:00:00Z',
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
      body: '你好，支持 macOS 吗？',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: '2026-12-21T08:00:00Z',
    },
    {
      id: 2,
      kind: 'message',
      author: 'merchant',
      senderType: 'ai',
      authorDisplayName: '极光小店 · AI 客服',
      body: '支持 macOS 与 Windows。',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: 7,
      createdAt: '2026-12-21T08:00:05Z',
    },
  ],
}

function setUserSession(id: number, email: string) {
  useAuthStore.setState({
    user: { id, email, nickname: `用户${id}`, role: 'user', points: 100 } as never,
    accessToken: `tok-${id}`,
    isLoggedIn: true,
    sessionId: `sess-${id}`,
    authEpoch: id,
  })
}

describe('PreSalesChatPanel & buyer sync guarantees', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({
      supportUnreadSummary: null,
      notificationStreamState: 'healthy',
    })
    setUserSession(1, 'buyer-a@test.local')
    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({
      conversationNo: baseConv.conversationNo,
      lastReadMessageId: 2,
      lastReadAt: '2026-12-21T08:00:06Z',
    })
  })

  it('never auto-switches product context on open, sends pure text with v1.2 disclosure, and keeps no file input', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    preSalesApi.switchPreSalesContextProduct.mockResolvedValue({
      ...baseConv,
      sourceProduct: { id: 200, name: '商品 B', imageUrl: null, price: 88 },
    })
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue({
      ...baseConv,
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '发货快吗？',
          eventCode: null,
          contextProductIdSnapshot: 200,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:01:00Z',
        },
      ],
    })

    const { container } = render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={baseConv.conversationNo}
          candidateProduct={{ id: 200, name: '商品 B', imageUrl: null, price: 88 }}
        />
      </MemoryRouter>,
    )

    expect(await screen.findByText('支持 macOS 与 Windows。')).toBeInTheDocument()
    // Pure text only: zero file inputs!
    expect(container.querySelector('input[type="file"]')).toBeNull()
    // Disclosure v1.2 & anti-paste reminder visible.
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toHaveTextContent('AI')
    expect(screen.getByTestId('cs-service-hours')).toHaveTextContent('每日 09:00-21:00')
    // Product switch card shown WITHOUT auto-switching!
    expect(preSalesApi.switchPreSalesContextProduct).not.toHaveBeenCalled()
    expect(screen.getByTestId('presales-switch-product-card')).toHaveTextContent('商品 B')

    fireEvent.click(screen.getByTestId('presales-switch-product-confirm'))
    await waitFor(() => expect(preSalesApi.switchPreSalesContextProduct).toHaveBeenCalledWith(
      baseConv.conversationNo,
      200,
      expect.any(String),
    ))

    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '发货快吗？' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
      baseConv.conversationNo,
      { body: '发货快吗？', aiDisclosureVersion: '1.2' },
      expect.any(String),
    ))
  })

  it('never default-injects aiDisclosureVersion when AI is disabled or version is unsupported, while preserving historical AI badges', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
    })
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue({
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
    })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    expect(await screen.findByText('支持 macOS 与 Windows。')).toBeInTheDocument()
    // Historical AI message badge remains visible even after AI is turned off.
    expect(screen.getByTestId('ai-sender-badge')).toHaveTextContent('AI')
    // Sending message MUST NOT inject aiDisclosureVersion!
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '请问人工在吗' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
      baseConv.conversationNo,
      { body: '请问人工在吗' },
      expect.any(String),
    ))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).not.toHaveProperty('aiDisclosureVersion')
  })

  it('P0-15: synchronously wipes messages/draft and ignores delayed Buyer A response after switching to Buyer B', async () => {
    let resolveBuyerA!: (val: PreSalesBuyerDetail) => void
    const buyerAPromise = new Promise<PreSalesBuyerDetail>((r) => { resolveBuyerA = r })
    preSalesApi.getBuyerPreSales.mockImplementation((no: string) => {
      if (no === baseConv.conversationNo) return buyerAPromise
      return Promise.resolve({
        ...baseConv,
        conversationNo: 'MNPS20261221-BUYERB000001',
        messages: [
          {
            id: 99,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorDisplayName: '买家B',
            body: 'BUYER-B-ONLY-MSG',
            eventCode: null,
            contextProductIdSnapshot: 100,
            contextProduct: null,
            aiDisclosureVersion: null,
            knowledgeVersionId: null,
            createdAt: '2026-12-21T08:05:00Z',
          },
        ],
      })
    })

    useAppStore.setState({
      supportUnreadSummary: { preSalesUnread: 3, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 4 },
    })

    const { rerender } = render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    // Switch account synchronously from Buyer A -> Buyer B while Buyer A's GET is still in flight.
    act(() => {
      setUserSession(2, 'buyer-b@test.local')
    })
    // Global unread summary MUST be cleared synchronously on account switch!
    expect(useAppStore.getState().supportUnreadSummary).toEqual({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })

    rerender(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo="MNPS20261221-BUYERB000001" />
      </MemoryRouter>,
    )
    expect(await screen.findByText('BUYER-B-ONLY-MSG')).toBeInTheDocument()

    // Now Buyer A's delayed response arrives -> MUST NOT leak into Buyer B's UI!
    await act(async () => {
      resolveBuyerA({
        ...baseConv,
        messages: [
          {
            ...baseConv.messages[0],
            body: 'BUYER-A-SECRET-LEAK',
          },
        ],
      })
    })
    expect(screen.queryByText('BUYER-A-SECRET-LEAK')).toBeNull()
    expect(screen.getByText('BUYER-B-ONLY-MSG')).toBeInTheDocument()
  })
})
