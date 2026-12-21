import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PreSalesChatPanel from './PreSalesChatPanel'
import { getInvalidationScheduler } from '../../realtime/runtime'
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
  lastActivityAt: '2026-12-21T08:00:05Z',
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
      lastActivityAt: '2026-12-21T08:00:30Z',
    })
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue({
      ...baseConv,
      lastActivityAt: '2026-12-21T08:01:00Z',
      buyerMessageEpoch: 2,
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
    expect(container.querySelector('input[type="file"]')).toBeNull()
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toHaveTextContent('AI')
    expect(screen.getByTestId('cs-service-hours')).toHaveTextContent('每日 09:00-21:00')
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
    expect(screen.getByTestId('ai-sender-badge')).toHaveTextContent('AI')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '请问人工在吗' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
      baseConv.conversationNo,
      { body: '请问人工在吗' },
      expect.any(String),
    ))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).not.toHaveProperty('aiDisclosureVersion')
  })

  it('P1-06: delayed POST /messages response NEVER wipes newer merchant reply or receptionStatus synced via cs.sync', async () => {
    let resolveDelayedSend!: (val: PreSalesBuyerDetail) => void
    const newerMerchantMsg = {
      id: 4,
      kind: 'message' as const,
      author: 'merchant' as const,
      senderType: 'human' as const,
      authorDisplayName: '极光小店 · 人工客服',
      body: 'MERCHANT-SYNCED-NEWER-REPLY',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: null,
      knowledgeVersionId: null,
      createdAt: '2026-12-21T08:01:10Z',
    }
    const buyerSentMsg = {
      id: 3,
      kind: 'message' as const,
      author: 'buyer' as const,
      senderType: 'human' as const,
      authorDisplayName: '买家A',
      body: 'BUYER-DELAYED-POST-MSG',
      eventCode: null,
      contextProductIdSnapshot: 100,
      contextProduct: null,
      aiDisclosureVersion: '1.2',
      knowledgeVersionId: null,
      createdAt: '2026-12-21T08:01:02Z',
    }

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce({
        ...baseConv,
        receptionStatus: 'human_active',
        lastActivityAt: '2026-12-21T08:01:10Z',
        buyerMessageEpoch: 2,
        messages: [newerMerchantMsg],
      })
      .mockResolvedValue({
        ...baseConv,
        receptionStatus: 'human_active',
        lastActivityAt: '2026-12-21T08:01:10Z',
        buyerMessageEpoch: 2,
        messages: [],
      })

    preSalesApi.sendBuyerPreSalesMessage.mockImplementation(
      () => new Promise<PreSalesBuyerDetail>((resolve) => { resolveDelayedSend = resolve }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('支持 macOS 与 Windows。')).toBeInTheDocument()

    // Buyer sends message (POST held in flight).
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'BUYER-DELAYED-POST-MSG' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))

    // While POST is still in flight, cs.sync triggers incremental GET delivering merchant's newer reply #4 & human_active!
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByText('MERCHANT-SYNCED-NEWER-REPLY')).toBeInTheDocument()
    expect(screen.getByTestId('presales-reception-badge')).toHaveTextContent('人工客服接待中')

    // Now the older POST snapshot resolves (only contains messages 1, 2, 3 and older receptionStatus 'ai_replied').
    await act(async () => {
      resolveDelayedSend({
        ...baseConv,
        receptionStatus: 'ai_replied',
        lastActivityAt: '2026-12-21T08:01:02Z',
        buyerMessageEpoch: 2,
        messages: [...baseConv.messages, buyerSentMsg],
      })
    })

    // BOTH messages #3 and #4 MUST be present, newer receptionStatus '人工客服接待中' MUST NOT revert,
    // AND compensatory 3rd incremental GET MUST be reliably triggered (P2-R2-05)!
    expect(screen.getByText('BUYER-DELAYED-POST-MSG')).toBeInTheDocument()
    expect(screen.getByText('MERCHANT-SYNCED-NEWER-REPLY')).toBeInTheDocument()
    expect(screen.getByTestId('presales-reception-badge')).toHaveTextContent('人工客服接待中')
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3))
  })

  it('P2-01: does NOT mark messages read before scroll container is scrolled to bottom on long threads', async () => {
    // Mock tall un-scrolled message container geometry before render.
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1000 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 300 })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      const listEl = await screen.findByTestId('presales-message-list')
      // scrollTop defaults to 0 -> 1000 - 0 - 300 = 700 > 48 -> MUST NOT advance /read yet!
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // User scrolls to bottom -> 1000 - 700 - 300 = 0 <= 48 -> advances /read to maxMessageId=2!
      Object.defineProperty(listEl, 'scrollTop', { configurable: true, writable: true, value: 700 })
      fireEvent.scroll(listEl)
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2),
      )
    } finally {
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('P2-R2-01: does NOT mark short thread read while message list / bottom sentinel sits below the browser viewport', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const origInnerHeight = window.innerHeight
    let currentListTop = 475
    let currentSentinelTop = 640
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 192 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 192 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute?.('data-testid')
      if (testId === 'presales-message-list') {
        return {
          x: 16, y: currentListTop, top: currentListTop, left: 16,
          right: 304, bottom: currentListTop + 192, width: 288, height: 192, toJSON: () => ({}),
        } as DOMRect
      }
      if (testId === 'presales-bottom-sentinel') {
        return {
          x: 16, y: currentSentinelTop, top: currentSentinelTop, left: 16,
          right: 304, bottom: currentSentinelTop + 1, width: 288, height: 1, toJSON: () => ({}),
        } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('presales-message-list')
      // Even though scrollHeight === clientHeight === 192 (nearInnerBottom is true),
      // the bottom sentinel is at y=640 > innerHeight=568, so /read MUST NOT fire.
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // Simulate outer page scrolling down so the message list & bottom sentinel enter viewport.
      currentListTop = 260
      currentSentinelTop = 425
      fireEvent.scroll(window)
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2),
      )
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('P2-R3-01: uses visualViewport.offsetTop + height so pinched-and-panned mobile viewports advance /read accurately', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const vvDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    const origInnerHeight = window.innerHeight
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 192 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 192 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })

    const fakeVv = new EventTarget() as EventTarget & { offsetTop: number; height: number }
    fakeVv.offsetTop = 0
    fakeVv.height = 422
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute?.('data-testid')
      if (testId === 'presales-message-list') {
        return {
          x: 16, y: 380, top: 380, left: 16,
          right: 374, bottom: 572, width: 358, height: 192, toJSON: () => ({}),
        } as DOMRect
      }
      if (testId === 'presales-bottom-sentinel') {
        return {
          x: 16, y: 547, top: 547, left: 16,
          right: 374, bottom: 548, width: 358, height: 1, toJSON: () => ({}),
        } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('presales-message-list')
      // Zoomed 2x at top (visible Y = 0..422), sentinel at Y = 547 -> MUST NOT mark read yet.
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // Pan past the sentinel (visible Y = 600..1022), sentinel at Y = 547 is above visibleTop -> still MUST NOT mark read.
      fakeVv.offsetTop = 600
      act(() => {
        fakeVv.dispatchEvent(new Event('scroll'))
      })
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // Pan so visual viewport covers Y = 218..640 (containing sentinel at Y = 547) -> MUST mark read!
      fakeVv.offsetTop = 218
      act(() => {
        fakeVv.dispatchEvent(new Event('scroll'))
      })
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2),
      )
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (vvDesc) Object.defineProperty(window, 'visualViewport', vvDesc)
      else delete (window as { visualViewport?: VisualViewport }).visualViewport
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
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

    act(() => {
      setUserSession(2, 'buyer-b@test.local')
    })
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
