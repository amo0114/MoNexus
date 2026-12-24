import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PreSalesChatPanel from './PreSalesChatPanel'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { PreSalesBuyerDetail } from '../../types/support'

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
    vi.resetAllMocks()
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
          candidateProduct={{ id: 200, name: '商品 B', imageUrl: null, price: 88, merchantId: 10 }}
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

  it('P2-01: lands synchronously at bottom on initial load, yields when scrolled up, and does NOT mark newly arrived messages read until scrolled back to bottom', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    let currentScrollHeight = 1000
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => currentScrollHeight })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 300 })

    try {
      preSalesApi.getBuyerPreSales
        .mockResolvedValueOnce(baseConv)
        .mockResolvedValueOnce({
          ...baseConv,
          messages: [
            ...baseConv.messages,
            {
              id: 3,
              kind: 'message',
              author: 'merchant',
              senderType: 'human',
              authorDisplayName: '极光小店 · 客服',
              body: '补充一条新回复',
              eventCode: null,
              contextProductIdSnapshot: 100,
              contextProduct: null,
              aiDisclosureVersion: null,
              knowledgeVersionId: null,
              createdAt: '2026-12-21T08:02:00Z',
            },
          ],
        })
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      const listEl = await screen.findByTestId('presales-message-list')
      // Initial open lands synchronously at bottom (latest message #2 visible) -> marks #2 read.
      expect(listEl.scrollTop).toBe(1000)
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2),
      )

      // Buyer scrolls UP into older history -> stays at scrollTop=0 when new message #3 arrives,
      // and MUST NOT advance /read to #3 while 1200 - 0 - 300 = 900 > 48.
      preSalesApi.markBuyerPreSalesRead.mockClear()
      listEl.scrollTop = 0
      fireEvent.scroll(listEl)
      currentScrollHeight = 1200
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      expect(await screen.findByText('补充一条新回复')).toBeInTheDocument()
      expect(listEl.scrollTop).toBe(0)
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // Buyer scrolls back down to bottom -> 1200 - 900 - 300 = 0 <= 48 -> advances /read to #3!
      listEl.scrollTop = 900
      fireEvent.scroll(listEl)
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 3),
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

  it('quick-prompt chips on /pre-sales/new fill & focus composer without auto-sending, replacing untouched prompts and appending to custom drafts', () => {
    render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          initialAiEnabled
          initialAiDisclosureVersion="1.2"
          initialServiceHoursText="每日 09:00-21:00"
        />
      </MemoryRouter>,
    )

    const chips = screen.getAllByTestId('presales-quick-prompt-chip')
    expect(chips.map((c) => c.textContent)).toEqual([
      '购买后如何交付？',
      '支持哪些设备？',
      '有效期从何时算起？',
      '使用前需要准备什么？',
    ])

    const input = screen.getByTestId('presales-composer-input') as HTMLTextAreaElement
    fireEvent.click(chips[0])
    expect(input.value).toBe('购买后如何交付？')
    expect(preSalesApi.createPreSalesConversation).not.toHaveBeenCalled()

    // Clicking another chip replaces an unmodified prompt cleanly.
    fireEvent.click(chips[1])
    expect(input.value).toBe('支持哪些设备？')

    // Once buyer edits text manually, clicking a chip appends on a new line without auto-sending.
    fireEvent.change(input, { target: { value: '我的自定义问题' } })
    fireEvent.click(chips[2])
    expect(input.value).toBe('我的自定义问题\n有效期从何时算起？')
    expect(preSalesApi.createPreSalesConversation).not.toHaveBeenCalled()
  })

  it('R3: omits aiDisclosureVersion when the disclosure banner DOM node is hidden', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue(baseConv)

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    const banner = await screen.findByTestId('cs-ai-disclosure-banner')
    banner.style.display = 'none'

    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '兜底人工发送' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))

    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
      baseConv.conversationNo,
      { body: '兜底人工发送' },
      expect.any(String),
    ))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).not.toHaveProperty('aiDisclosureVersion')
  })

  it('P1-01: omits aiDisclosureVersion when disclosure banner is scrolled offscreen or clipped by visualViewport / ancestor', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue(baseConv)

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === document.documentElement) {
        return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
      }
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return { x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '离屏人工发送' } })
      fireEvent.click(screen.getByTestId('presales-composer-send'))

      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
        baseConv.conversationNo,
        { body: '离屏人工发送' },
        expect.any(String),
      ))
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).not.toHaveProperty('aiDisclosureVersion')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P2-02: requires strict positive viewport overlap so a sentinel 2px below visibleBottom does NOT advance /read', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const origInnerHeight = window.innerHeight
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute?.('data-testid')
      if (testId === 'presales-message-list') {
        return { x: 0, y: 200, top: 200, left: 0, right: 390, bottom: 400, width: 390, height: 200, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'presales-bottom-sentinel') {
        return { x: 0, y: 402, top: 402, left: 0, right: 390, bottom: 403, width: 390, height: 1, toJSON: () => ({}) } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 400, width: 390, height: 400, toJSON: () => ({}) } as DOMRect
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('presales-message-list')
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('P1-R2-03: checks horizontal visualViewport bounds so panning right onto the rail does NOT advance /read', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const vvDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 200 })

    const fakeVv = new EventTarget() as EventTarget & {
      offsetLeft: number
      offsetTop: number
      width: number
      height: number
    }
    // Zoomed & panned horizontally to x=800..1000 (right rail only); message column sits at x=24..664.
    fakeVv.offsetLeft = 800
    fakeVv.offsetTop = 0
    fakeVv.width = 200
    fakeVv.height = 600
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute?.('data-testid')
      if (testId === 'presales-message-list') {
        return { x: 24, y: 200, top: 200, left: 24, right: 664, bottom: 400, width: 640, height: 200, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'presales-bottom-sentinel') {
        return { x: 24, y: 390, top: 390, left: 24, right: 664, bottom: 391, width: 640, height: 1, toJSON: () => ({}) } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON: () => ({}) } as DOMRect
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('presales-message-list')
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

      // Pan horizontally back onto the message column (x=500..700 intersects x=24..664).
      fakeVv.offsetLeft = 500
      act(() => {
        fakeVv.dispatchEvent(new Event('scroll'))
      })
      await waitFor(() =>
        expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2),
      )
    } finally {
      rectSpy.mockRestore()
      if (vvDesc) Object.defineProperty(window, 'visualViewport', vvDesc)
      else delete (window as { visualViewport?: VisualViewport }).visualViewport
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('P1-R2-02: unknown-outcome send retry after disclosure scrolls offscreen reconciles server first and NEVER rotates Idempotency-Key', async () => {
    let disclosureVisible = true
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return disclosureVisible
          ? ({ x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
          : ({ x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      // Reconciliation GET when retrying while disclosure is offscreen returns no new message yet.
      .mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({
        ...baseConv,
        buyerMessageEpoch: 2,
        lastActivityAt: '2026-12-21T08:01:00Z',
        messages: [
          ...baseConv.messages,
          {
            id: 3,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorDisplayName: '买家A',
            body: '网络抖动消息',
            eventCode: null,
            contextProductIdSnapshot: 100,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            createdAt: '2026-12-21T08:01:00Z',
          },
        ],
      })

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '网络抖动消息' } })

      // Attempt 1: disclosure visible -> fails with unknown network error (key K1 recorded).
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
      const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).toEqual({
        body: '网络抖动消息',
        aiDisclosureVersion: '1.2',
      })

      // Attempt 2: disclosure scrolled offscreen -> reconciles via GET, refuses to rotate key silently!
      disclosureVisible = false
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2))
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)

      // Attempt 3: disclosure scrolled back into view -> replays EXACT SAME idempotency key K1!
      disclosureVisible = true
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).toEqual({
        body: '网络抖动消息',
        aiDisclosureVersion: '1.2',
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P1-06: standalone PreSalesChatPanel rejects candidateProduct when merchantId is missing or mismatched', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={baseConv.conversationNo}
          candidateProduct={{ id: 200, name: '未归属商品', imageUrl: null, price: 88 }}
        />
      </MemoryRouter>,
    )

    expect(await screen.findByText('支持 macOS 与 Windows。')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-switch-product-card')).toBeNull()
  })

  it('renders grace notice, differentiated closed reasons, email verification gate, and ineligible gate accurately', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...baseConv,
      status: 'grace',
      aiEnabled: false,
      aiDisclosureVersion: null,
      graceCloseAt: '2026-12-28T10:00:00Z',
    })

    const { rerender } = render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-grace-notice')).toHaveTextContent('服务已进入收尾期，仅支持人工继续沟通')
    expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()
    expect(screen.queryByTestId('presales-handoff-button')).toBeNull()

    preSalesApi.getBuyerPreSales.mockResolvedValue({
      ...baseConv,
      status: 'closed',
      closeReason: 'buyer_closed',
      aiEnabled: false,
      aiDisclosureVersion: null,
    })
    rerender(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo="MNPS-CLOSED-1" />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('presales-closed-footer')).toHaveTextContent('你已结束本次咨询，仅可查看记录。')
    expect(screen.queryByTestId('presales-composer-input')).toBeNull()

    rerender(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          requiresEmailVerification
          canStart={false}
        />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('presales-email-gate')).toHaveTextContent('发起售前咨询前请先验证邮箱')
    expect(screen.queryByTestId('presales-quick-prompts')).toBeNull()
    expect(screen.queryByTestId('presales-composer-input')).toBeNull()

    rerender(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          requiresEmailVerification={false}
          canStart={false}
        />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('presales-ineligible-footer')).toHaveTextContent('当前账号身份不可向该店铺发起买家售前咨询')
  })

  it('mobile immersive AppBar houses close action inside the overflow menu, restores focus on Escape, and opens confirmation', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    preSalesApi.closeBuyerPreSales.mockResolvedValue({
      ...baseConv,
      status: 'closed',
      closeReason: 'buyer_closed',
      aiEnabled: false,
      aiDisclosureVersion: null,
    })

    render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={baseConv.conversationNo}
          mobileImmersive
          returnTo="/product/100"
          returnLabel="返回商品详情"
        />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('presales-mobile-appbar')).toBeInTheDocument()
    expect(screen.getByTestId('presales-back-link')).toHaveAttribute('href', '/product/100')
    expect(screen.queryByTestId('presales-close-button')).toBeNull()

    const trigger = screen.getByTestId('presales-more-menu-trigger')
    fireEvent.click(trigger)
    expect(screen.getByTestId('presales-more-menu')).toBeInTheDocument()

    // Escape closes menu and returns focus to trigger button.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('presales-more-menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Reopen and trigger close -> ConfirmDialog -> close API call.
    fireEvent.click(trigger)
    fireEvent.click(screen.getByTestId('presales-close-button'))
    const confirmBtn = await screen.findByRole('button', { name: '结束咨询' })
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(preSalesApi.closeBuyerPreSales).toHaveBeenCalledWith(baseConv.conversationNo))
  })

  it('P1-R3-01: unknown-outcome retry hitting HTTP 429 preserves pending Idempotency-Key even after disclosure scrolls offscreen', async () => {
    let disclosureVisible = true
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return disclosureVisible
          ? ({ x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
          : ({ x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    const err429 = Object.assign(new Error('Too Many Requests'), {
      response: { status: 429, data: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } } },
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockRejectedValueOnce(err429)
      .mockResolvedValueOnce({
        ...baseConv,
        buyerMessageEpoch: 2,
        lastActivityAt: '2026-12-21T08:02:00Z',
        messages: [
          ...baseConv.messages,
          {
            id: 3,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorDisplayName: '买家A',
            body: '限流重放测试',
            eventCode: null,
            contextProductIdSnapshot: 100,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            createdAt: '2026-12-21T08:02:00Z',
          },
        ],
      })

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '限流重放测试' } })

      // 1. Timeout with key K1.
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
      const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

      // 2. Retry hits 429 -> MUST NOT clear pendingUnknownSendRef.
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)

      // 3. Disclosure scrolls offscreen -> reconciles via GET and refuses to POST with a rotated key.
      disclosureVisible = false
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2))
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)

      // 4. Disclosure returns onscreen -> replays EXACT SAME key K1.
      disclosureVisible = true
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(3))
      const distinctKeys = new Set(preSalesApi.sendBuyerPreSalesMessage.mock.calls.map((c) => c[2]))
      expect(distinctKeys.size).toBe(1)
      expect(distinctKeys.has(firstKey)).toBe(true)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P1-R3-02: /new reconciliation rejects same-body conversation created for a different product and preserves draft', async () => {
    let disclosureVisible = true
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return disclosureVisible
          ? ({ x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
          : ({ x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    const onCreated = vi.fn()
    preSalesApi.createPreSalesConversation.mockRejectedValueOnce(new Error('network timeout'))
    preSalesApi.getPreSalesEntry.mockResolvedValueOnce({
      available: true,
      merchantId: 10,
      merchantName: '极光小店',
      serviceHoursText: '每日 09:00-21:00',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: 'MNPS-OTHER-PRODUCT-100',
    })
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce({
      ...baseConv,
      conversationNo: 'MNPS-OTHER-PRODUCT-100',
      sourceType: 'product',
      initialProduct: { id: 100, name: '商品 A', imageUrl: null, price: 50 },
      sourceProduct: { id: 100, name: '商品 A', imageUrl: null, price: 50 },
      messages: [
        {
          id: 10,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '购买后如何交付？',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:05:00Z',
        },
      ],
    })

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            merchantName="极光小店"
            targetProductId={202}
            candidateProduct={{ id: 202, name: '商品 B', imageUrl: null, price: 99, merchantId: 10 }}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
            onConversationCreated={onCreated}
          />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      const input = screen.getByTestId('presales-composer-input') as HTMLTextAreaElement
      fireEvent.change(input, { target: { value: '购买后如何交付？' } })

      // 1. Timeout on product 202.
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1))

      // 2. Disclosure scrolls offscreen -> reconciliation finds another tab's product 100 conversation.
      // MUST NOT clear draft or navigate into product 100.
      disclosureVisible = false
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledWith('MNPS-OTHER-PRODUCT-100'))
      expect(onCreated).not.toHaveBeenCalled()
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('购买后如何交付？')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P1-R3-02: existing conversation reconciliation rejects same-body message with different context product or disclosure version', async () => {
    let disclosureVisible = true
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return disclosureVisible
          ? ({ x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
          : ({ x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce({
        ...baseConv,
        buyerMessageEpoch: 2,
        lastActivityAt: '2026-12-21T08:03:00Z',
        messages: [
          ...baseConv.messages,
          {
            id: 3,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorDisplayName: '买家A',
            body: '同文不同上下文',
            eventCode: null,
            contextProductIdSnapshot: 202, // differs from 100
            contextProduct: null,
            aiDisclosureVersion: null, // differs from '1.2'
            knowledgeVersionId: null,
            createdAt: '2026-12-21T08:03:00Z',
          },
        ],
      })
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce(new Error('network timeout'))

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '同文不同上下文' } })

      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))

      disclosureVisible = false
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2))

      // Draft must stay intact because message #3 does not match original contextProductIdSnapshot/aiDisclosureVersion.
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('同文不同上下文')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P1-R3-03: recovers human-only retry with the SAME Idempotency-Key when AI becomes disabled / enters grace after timeout', async () => {
    const aiDisabledConv: PreSalesBuyerDetail = {
      ...baseConv,
      status: 'grace',
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const deliveredHumanConv: PreSalesBuyerDetail = {
      ...aiDisabledConv,
      buyerMessageEpoch: 2,
      lastActivityAt: '2026-12-21T08:02:00Z',
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '停用后转人工重发',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:02:00Z',
        },
      ],
    }

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledConv) // cs.sync disables AI / enters grace
      .mockResolvedValueOnce(aiDisabledConv) // reconciliation GET confirms not committed & AI still disabled
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(deliveredHumanConv)

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '停用后转人工重发' } })

    // 1. Timeout with aiDisclosureVersion '1.2' and key K1.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).toEqual({
      body: '停用后转人工重发',
      aiDisclosureVersion: '1.2',
    })

    // 2. cs.sync updates conversation -> AI disabled / grace -> disclosure banner unmounts.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    // 3. Retry same draft -> reconciles, sees AI disabled, immediately sends human-only with SAME key K1.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).toEqual({
      body: '停用后转人工重发',
    })
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).not.toHaveProperty('aiDisclosureVersion')
    await waitFor(() =>
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe(''),
    )
  })

  it('P1-R3-03 + IDEMPOTENCY_KEY_REUSED: reconciles committed message and never rotates key on 409 conflict after AI disables', async () => {
    const aiDisabledStaleConv: PreSalesBuyerDetail = {
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const committedConv: PreSalesBuyerDetail = {
      ...aiDisabledStaleConv,
      buyerMessageEpoch: 2,
      lastActivityAt: '2026-12-21T08:02:00Z',
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '冲突核对消息',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:02:00Z',
        },
      ],
    }
    const errIdempReused = Object.assign(new Error('Conflict'), {
      response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: '幂等键冲突' } } },
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledStaleConv) // cs.sync
      .mockResolvedValueOnce(aiDisabledStaleConv) // pre-retry reconcile GET (misses race)
      .mockResolvedValueOnce(committedConv) // post-409 reconcile GET catches committed message #3
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockRejectedValueOnce(errIdempReused)

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '冲突核对消息' } })

    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
    await waitFor(() =>
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe(''),
    )
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)
  })

  it('P2-R3-01: consecutive timeouts preserve the initial priorMaxMessageId so synced delivery is still confirmed', async () => {
    let disclosureVisible = true
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return disclosureVisible
          ? ({ x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
          : ({ x: 12, y: -100, top: -100, left: 12, right: 378, bottom: -24, width: 366, height: 76, toJSON: () => ({}) } as DOMRect)
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    const syncedConvWithMsg3: PreSalesBuyerDetail = {
      ...baseConv,
      buyerMessageEpoch: 2,
      lastActivityAt: '2026-12-21T08:02:00Z',
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '连续超时消息',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:02:00Z',
        },
      ],
    }

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(syncedConvWithMsg3) // cs.sync brings msg #3 before 2nd attempt
      .mockResolvedValueOnce(syncedConvWithMsg3) // reconciliation GET on 3rd attempt
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('timeout 1'))
      .mockRejectedValueOnce(new Error('timeout 2'))

    try {
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '连续超时消息' } })

      // 1. Timeout 1 (priorMaxMessageId = 2).
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))

      // cs.sync delivers msg #3 into local state (local max id becomes 3).
      act(() => {
        getInvalidationScheduler().publishNow('cs.buyer')
      })
      await waitFor(() => expect(screen.getAllByTestId('presales-message')).toHaveLength(3))
      expect(screen.getAllByTestId('presales-message')[2]).toHaveTextContent('连续超时消息')

      // 2. Timeout 2 -> MUST preserve priorMaxMessageId = 2 (NOT overwrite with 3).
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))

      // 3. Disclosure scrolls offscreen -> reconciliation checks id > 2, finds msg #3, clears draft!
      disclosureVisible = false
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() =>
        expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe(''),
      )
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('P2-R3-02: zero-width overflow-x:hidden ancestor blocks /read and zero-height overflow-y:hidden ancestor omits aiDisclosureVersion', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute?.('data-testid')
      if (testId === 'zero-width-clip-ancestor') {
        return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 844, width: 0, height: 844, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'zero-height-clip-ancestor') {
        return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 0, width: 390, height: 0, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'cs-ai-disclosure-banner') {
        return { x: 12, y: 72, top: 72, left: 12, right: 378, bottom: 148, width: 366, height: 76, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'presales-message-list') {
        return { x: 0, y: 200, top: 200, left: 0, right: 390, bottom: 400, width: 390, height: 200, toJSON: () => ({}) } as DOMRect
      }
      if (testId === 'presales-bottom-sentinel') {
        return { x: 0, y: 390, top: 390, left: 0, right: 390, bottom: 391, width: 390, height: 1, toJSON: () => ({}) } as DOMRect
      }
      return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}) } as DOMRect
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      preSalesApi.sendBuyerPreSalesMessage.mockResolvedValue(baseConv)

      // 1. Zero-width overflow-x:hidden ancestor -> /read MUST NOT fire.
      const { unmount } = render(
        <MemoryRouter>
          <div data-testid="zero-width-clip-ancestor" style={{ overflowX: 'hidden' }}>
            <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
          </div>
        </MemoryRouter>,
      )
      await screen.findByTestId('presales-message-list')
      expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()
      unmount()

      // 2. Zero-height overflow-y:hidden ancestor -> aiDisclosureVersion MUST be omitted.
      render(
        <MemoryRouter>
          <div data-testid="zero-height-clip-ancestor" style={{ overflowY: 'hidden' }}>
            <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
          </div>
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '零高裁剪发送' } })
      fireEvent.click(screen.getByTestId('presales-composer-send'))

      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledWith(
        baseConv.conversationNo,
        { body: '零高裁剪发送' },
        expect.any(String),
      ))
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).not.toHaveProperty('aiDisclosureVersion')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('P1-R4-01 (existing): definitive 429 on human-only retry does NOT allow another tab human message to falsely match delivery', async () => {
    const aiDisabledConv: PreSalesBuyerDetail = {
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const otherTabHumanMsgConv: PreSalesBuyerDetail = {
      ...aiDisabledConv,
      buyerMessageEpoch: 2,
      lastActivityAt: '2026-12-21T08:02:00Z',
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '跨标签同文防误判',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: null,
          aiDisclosureVersion: null, // other tab human-only message (current tab's human retry was rejected 429)
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:02:00Z',
        },
      ],
    }
    const err429 = Object.assign(new Error('Too Many Requests'), {
      response: { status: 429, data: { error: { code: 'RATE_LIMITED', message: '请求过于频繁' } } },
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledConv) // cs.sync disables AI
      .mockResolvedValueOnce(aiDisabledConv) // attempt 2 reconcile GET
      .mockResolvedValueOnce(otherTabHumanMsgConv) // attempt 3 reconcile GET sees other tab's null-disclosure msg
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout')) // attempt 1: (K1, '1.2') unknown outcome
      .mockRejectedValueOnce(err429) // attempt 2: (K1, undefined) definitively rejected 429
      .mockRejectedValueOnce(err429) // attempt 3: MUST still POST (K1, undefined) instead of falsely claiming delivered

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '跨标签同文防误判' } })

    // 1. Timeout with ('1.2', K1).
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

    // 2. cs.sync disables AI.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    // 3. Human-only retry hits definitive 429 -> keeps K1, MUST NOT add undefined to attemptedDisclosureVersions.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)

    // 4. Another tab sent same-product same-body human message (aiDisclosureVersion: null).
    // Next retry MUST NOT misattribute it as delivered or clear draft, and MUST still reuse K1,
    // AND R2-02: the 待确认·重试核对 bubble & retry control MUST remain visible (not falsely deduped by rejected 429).
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(3))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[2][2]).toBe(firstKey)
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('待确认·重试核对')
    expect(screen.getByTestId('presales-local-send-retry')).toBeInTheDocument()
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('跨标签同文防误判')
  })

  it('P1-R4-01 (/new): definitive 409 on human-only create retry does NOT allow another tab human conversation to falsely trigger onConversationCreated', async () => {
    const onCreated = vi.fn()
    const err409 = Object.assign(new Error('Conflict'), {
      response: { status: 409, data: { error: { code: 'EXISTING_CONVERSATION', message: '当前已有进行中的售前会话' } } },
    })
    const otherTabHumanConv: PreSalesBuyerDetail = {
      ...baseConv,
      conversationNo: 'MNPS-OTHER-TAB-HUMAN',
      sourceType: 'product',
      initialProduct: { id: 202, name: '商品 B', imageUrl: null, price: 99 },
      sourceProduct: { id: 202, name: '商品 B', imageUrl: null, price: 99 },
      aiEnabled: false,
      aiDisclosureVersion: null,
      messages: [
        {
          id: 11,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: '买家A',
          body: '购买后如何交付？',
          eventCode: null,
          contextProductIdSnapshot: 202,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:05:00Z',
        },
      ],
    }

    preSalesApi.createPreSalesConversation
      .mockRejectedValueOnce(new Error('network timeout')) // attempt 1: ('1.2', K1)
      .mockRejectedValueOnce(err409) // attempt 2: (undefined, K1) definitively rejected 409
      .mockResolvedValueOnce({ ...otherTabHumanConv, conversationNo: 'MNPS-NEW-CREATED' }) // attempt 4 after other conv closes
    preSalesApi.getPreSalesEntry
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '极光小店',
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: null,
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: null,
      })
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '极光小店',
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: null,
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: 'MNPS-OTHER-TAB-HUMAN',
      })
      .mockResolvedValueOnce({
        available: true,
        merchantId: 10,
        merchantName: '极光小店',
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: null,
        requiresLogin: false,
        requiresEmailVerification: false,
        canStart: true,
        existingConversationNo: null,
      })
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(otherTabHumanConv)

    const { rerender } = render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          targetProductId={202}
          candidateProduct={{ id: 202, name: '商品 B', imageUrl: null, price: 99, merchantId: 10 }}
          initialAiEnabled
          initialAiDisclosureVersion="1.2"
          canStart
          onConversationCreated={onCreated}
        />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '购买后如何交付？' } })

    // 1. Timeout on ('1.2', K1).
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1))
    const firstKey = preSalesApi.createPreSalesConversation.mock.calls[0][1]

    // AI becomes disabled.
    rerender(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          targetProductId={202}
          candidateProduct={{ id: 202, name: '商品 B', imageUrl: null, price: 99, merchantId: 10 }}
          initialAiEnabled={false}
          initialAiDisclosureVersion={null}
          canStart
          onConversationCreated={onCreated}
        />
      </MemoryRouter>,
    )

    // 2. Human retry receives definitive 409 -> keeps K1 without polluting attemptedDisclosureVersions.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2))
    expect(preSalesApi.createPreSalesConversation.mock.calls[1][1]).toBe(firstKey)

    // 3. Another tab created a human-only conversation for product 202 with identical body.
    // Reconciliation MUST reject mismatch, NOT call onConversationCreated, NOT clear draft,
    // and NOT fire a doomed create POST while that conversation exists (`P1-R4-01` + `P1-R7-03`).
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledWith('MNPS-OTHER-TAB-HUMAN'))
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
    expect(onCreated).not.toHaveBeenCalled()
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('购买后如何交付？')

    // 4. Once the mismatched conversation closes (`existingConversationNo: null`), retry STILL reuses original K1.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(3))
    expect(preSalesApi.createPreSalesConversation.mock.calls[2][1]).toBe(firstKey)
  })

  it('P2-R4-01: does NOT fire human-only POST when reconciliation GET fails (503) or /new entry is unavailable', async () => {
    const aiDisabledConv: PreSalesBuyerDetail = {
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const err503 = Object.assign(new Error('Service Unavailable'), {
      response: { status: 503, data: { error: { message: '服务暂不可用' } } },
    })

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledConv) // cs.sync disables AI
      .mockRejectedValueOnce(err503) // reconciliation GET fails 503
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce(new Error('network timeout'))

    const { unmount } = render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '核对失败不重发' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))

    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3))
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('核对失败不重发')
    unmount()

    // Case 2: /new reconciliation returns available: false -> MUST NOT call createPreSalesConversation again.
    preSalesApi.createPreSalesConversation.mockRejectedValueOnce(new Error('network timeout'))
    preSalesApi.getPreSalesEntry.mockResolvedValueOnce({
      available: false,
      reason: 'product_unavailable',
    })

    const { rerender } = render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          targetProductId={202}
          candidateProduct={{ id: 202, name: '商品 B', imageUrl: null, price: 99, merchantId: 10 }}
          initialAiEnabled
          initialAiDisclosureVersion="1.2"
          canStart
        />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '商品下架不重发' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1))

    rerender(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          targetProductId={202}
          candidateProduct={{ id: 202, name: '商品 B', imageUrl: null, price: 99, merchantId: 10 }}
          initialAiEnabled={false}
          initialAiDisclosureVersion={null}
          canStart
        />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1))
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('商品下架不重发')
  })

  it('P1-R5-02 (closed): late open+aiDisabled reconciliation GET after concurrent cs.buyer close MUST NOT trigger human POST', async () => {
    const aiDisabledConv: PreSalesBuyerDetail = {
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const closedConv: PreSalesBuyerDetail = {
      ...aiDisabledConv,
      status: 'closed',
      storedStatus: 'closed',
      closeReason: 'merchant_closed',
      closedAt: '2026-12-21T08:02:00Z',
    }

    let resolveStaleReconcile!: (d: PreSalesBuyerDetail) => void
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledConv) // cs.sync 1 disables AI
      .mockImplementationOnce(() => new Promise<PreSalesBuyerDetail>((res) => { resolveStaleReconcile = res })) // slow reconcile GET
      .mockResolvedValueOnce(closedConv) // cs.sync 2 closes conversation while reconcile GET is in flight
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce(new Error('network timeout'))

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '并发关闭阻断' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))

    // AI disables -> banner unmounts.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    // Start retry -> enters slow reconcile GET.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3))

    // Concurrent cs.buyer closes the conversation before reconcile GET returns.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('presales-closed-footer')).toBeInTheDocument()

    // Release stale open+aiDisabled reconcile GET -> MUST NOT fire 2nd POST or revert closed footer!
    await act(async () => {
      resolveStaleReconcile(aiDisabledConv)
    })
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('presales-closed-footer')).toBeInTheDocument()
  })

  it('P1-R5-02 (AI re-enabled): late aiDisabled reconciliation GET after concurrent cs.buyer re-enables AI MUST NOT trigger human POST and keeps K1', async () => {
    const aiDisabledConv: PreSalesBuyerDetail = {
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      lastActivityAt: '2026-12-21T08:01:00Z',
    }
    const aiReEnabledSameTimestampConv: PreSalesBuyerDetail = {
      ...aiDisabledConv,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      // Deliberately keep identical lastActivityAt & buyerMessageEpoch to verify commit-seq guard.
      lastActivityAt: '2026-12-21T08:01:00Z',
    }

    let resolveStaleReconcile!: (d: PreSalesBuyerDetail) => void
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(aiDisabledConv) // cs.sync 1 disables AI
      .mockImplementationOnce(() => new Promise<PreSalesBuyerDetail>((res) => { resolveStaleReconcile = res })) // slow reconcile GET
      .mockResolvedValueOnce(aiReEnabledSameTimestampConv) // cs.sync 2 re-enables AI while reconcile GET is in flight
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({
        ...aiReEnabledSameTimestampConv,
        buyerMessageEpoch: 2,
        lastActivityAt: '2026-12-21T08:03:00Z',
      })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '并发恢复AI阻断' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

    // AI disables -> banner unmounts.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull())

    // Start retry -> enters slow reconcile GET.
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3))

    // Concurrent cs.buyer re-enables AI before reconcile GET returns.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()

    // Release stale aiDisabled reconcile GET -> MUST NOT fire human POST, MUST keep banner mounted & K1 preserved!
    await act(async () => {
      resolveStaleReconcile(aiDisabledConv)
    })
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()

    // User retries now that AI disclosure banner is visible again -> replays EXACT SAME K1 with '1.2'!
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).toEqual({
      body: '并发恢复AI阻断',
      aiDisclosureVersion: '1.2',
    })
  })

  it('P1-R6-02: buffered cs.buyer invalidation survives a failed background refresh on existing conversation', async () => {
    let rejectBg!: (reason: Error) => void
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectBg = reject }))
      .mockResolvedValueOnce({ ...baseConv, status: 'closed', storedStatus: 'closed', closeReason: 'merchant_closed' })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    await screen.findByTestId('cs-ai-disclosure-banner')

    // Trigger 1st background GET, then buffer a 2nd cs.buyer while 1st is in flight.
    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2)

    // 1st background GET fails non-fatally -> MUST consume buffered 2nd event and run 3rd GET.
    await act(async () => { rejectBg(new Error('503')) })
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3))
    expect(await screen.findByTestId('presales-closed-footer')).toBeInTheDocument()
  })

  it('P1-R6-02: burst cs.buyer invalidations during initial load coalesce into a single incremental pull', async () => {
    let resolveInit!: (detail: PreSalesBuyerDetail) => void
    preSalesApi.getBuyerPreSales
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInit = resolve }))
      .mockResolvedValue({ ...baseConv, messages: [] })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    for (let i = 0; i < 10; i++) {
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    }
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(1)

    await act(async () => { resolveInit(baseConv) })
    await waitFor(() => expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2))
    expect(preSalesApi.getBuyerPreSales.mock.calls[1]).toEqual([baseConv.conversationNo, { afterMessageId: 2 }])
  })

  it('P1-R6-03: newer reconciliation carrying both delivered message and terminal close merges both into UI', async () => {
    const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
    let resolveEarlierBg!: (detail: PreSalesBuyerDetail) => void
    let resolveLaterReconcile!: (detail: PreSalesBuyerDetail) => void
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(disabled)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveEarlierBg = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLaterReconcile = resolve }))
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValue(new Error('timeout'))

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'delivered' } })
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

    // Earlier background GET starts first, then reconciliation GET starts second.
    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    fireEvent.click(screen.getByTestId('presales-composer-send'))

    // Earlier GET commits stale snapshot first; later reconciliation brings newer epoch + delivered msg + terminal close.
    await act(async () => { resolveEarlierBg({ ...disabled, messages: [] }) })
    await act(async () => {
      resolveLaterReconcile({
        ...disabled,
        buyerMessageEpoch: 2,
        lastActivityAt: '2026-12-21T09:00:00Z',
        status: 'closed',
        storedStatus: 'closed',
        closeReason: 'merchant_closed',
        closedAt: '2026-12-21T09:00:00Z',
        messages: [
          ...baseConv.messages,
          { ...baseConv.messages[0], id: 3, body: 'delivered' },
        ],
      })
    })

    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    expect(screen.getByText('delivered')).toBeInTheDocument()
    expect(screen.getByTestId('presales-closed-footer')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-composer-input')).toBeNull()
  })

  it.each(['closed', 'ai'] as const)(
    'P1-R6-04: reconcile and background sync resolving in the same tick NEVER fires human POST (%s)',
    async (mode) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      let resolveReconcile!: (detail: PreSalesBuyerDetail) => void
      let resolveSync!: (detail: PreSalesBuyerDetail) => void
      preSalesApi.getBuyerPreSales
        .mockResolvedValueOnce(baseConv)
        .mockResolvedValueOnce(disabled)
        .mockImplementationOnce(() => new Promise((resolve) => { resolveReconcile = resolve }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveSync = resolve }))
      preSalesApi.sendBuyerPreSalesMessage.mockRejectedValue(new Error('timeout'))

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'same tick' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })

      await act(async () => {
        resolveReconcile(disabled)
        resolveSync(
          mode === 'ai'
            ? baseConv
            : { ...disabled, status: 'closed', storedStatus: 'closed', closeReason: 'merchant_closed' },
        )
      })

      expect(screen.getByTestId(mode === 'ai' ? 'cs-ai-disclosure-banner' : 'presales-closed-footer')).toBeInTheDocument()
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    },
  )

  it('P1-R6-04: slow earlier background poll arriving after newer reconciliation restored AI cannot unmount disclosure banner', async () => {
    const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
    let resolveOldPoll!: (detail: PreSalesBuyerDetail) => void
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(disabled)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOldPoll = resolve }))
      .mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValue(new Error('timeout'))

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'retry' } })
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

    // Old poll starts before reconciliation, then reconciliation restores AI first.
    await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()

    // Late old poll resolves with aiEnabled: false and identical timestamp -> MUST NOT unmount banner!
    await act(async () => { resolveOldPoll({ ...disabled, messages: [] }) })
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()
  })

  it.each(['failed', 'unchanged'] as const)(
    'P1-R7-01: slow 12s reconciliation under 10s degraded polling (%s incremental pulls) is NOT starved and reuses K1',
    async (mode) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv).mockResolvedValueOnce(disabled)
      preSalesApi.sendBuyerPreSalesMessage
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue(disabled)

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

      vi.useFakeTimers()
      try {
        preSalesApi.getBuyerPreSales.mockImplementation((_no, options) =>
          options
            ? (mode === 'failed'
              ? Promise.reject({ response: { status: 503 } })
              : Promise.resolve({ ...disabled, messages: [] }))
            : new Promise((res) => setTimeout(() => res(disabled), 12_000)),
        )
        await act(async () => { useAppStore.setState({ notificationStreamState: 'degraded' }) })
        await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
        await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })

        expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)
        expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(
          preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2],
        )
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each(['closed', 'ai'] as const)(
    'P1-R7-02 (queued invalidation): cs.buyer received during reconciliation behind earlier bg GET blocks human POST (%s)',
    async (mode) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      const closed: PreSalesBuyerDetail = {
        ...disabled,
        status: 'closed',
        storedStatus: 'closed',
        closeReason: 'merchant_closed',
      }
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv).mockResolvedValueOnce(disabled)
      preSalesApi.sendBuyerPreSalesMessage
        .mockRejectedValueOnce(new Error('timeout'))
        .mockImplementationOnce(() => new Promise(() => {}))

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

      let releaseBg!: (d: PreSalesBuyerDetail) => void
      let releaseRec!: (d: PreSalesBuyerDetail) => void
      preSalesApi.getBuyerPreSales
        .mockImplementationOnce(() => new Promise((r) => { releaseBg = r }))
        .mockImplementationOnce(() => new Promise((r) => { releaseRec = r }))
        .mockResolvedValue(mode === 'closed' ? closed : baseConv)

      // 1st cs.buyer starts bg GET; send starts reconcile GET; 2nd cs.buyer queues behind bg GET.
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(4)

      await act(async () => { releaseRec(disabled) })
      await act(async () => { releaseBg({ ...disabled, messages: [] }) })

      expect(screen.getByTestId(mode === 'closed' ? 'presales-closed-footer' : 'cs-ai-disclosure-banner')).toBeInTheDocument()
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['closed', 'ai'] as const)(
    'P1-R7-02 (microtask gap): cs.buyer queued right after reconciliation resolves blocks human POST (%s)',
    async (mode) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      const closed: PreSalesBuyerDetail = {
        ...disabled,
        status: 'closed',
        storedStatus: 'closed',
        closeReason: 'merchant_closed',
      }
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv).mockResolvedValueOnce(disabled)
      preSalesApi.sendBuyerPreSalesMessage
        .mockRejectedValueOnce(new Error('timeout'))
        .mockImplementationOnce(() => new Promise(() => {}))

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

      let releaseRec!: (d: PreSalesBuyerDetail) => void
      let releaseSync!: (d: PreSalesBuyerDetail) => void
      preSalesApi.getBuyerPreSales
        .mockImplementationOnce(() => new Promise((r) => { releaseRec = r }))
        .mockImplementationOnce(() => new Promise((r) => { releaseSync = r }))

      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => {
        releaseRec(disabled)
        queueMicrotask(() => getInvalidationScheduler().publishNow('cs.buyer'))
      })
      await act(async () => { releaseSync(mode === 'closed' ? closed : baseConv) })

      expect(screen.getByTestId(mode === 'closed' ? 'presales-closed-footer' : 'cs-ai-disclosure-banner')).toBeInTheDocument()
      expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    },
  )

  it.each([false, true])(
    'P1-R7-03: /new reconciliation with mismatched existingConversationNo (canStart=%s) NEVER fires second create POST',
    async (canStart) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      preSalesApi.createPreSalesConversation
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValue({ response: { status: canStart ? 409 : 403 } })
      preSalesApi.getPreSalesEntry.mockResolvedValueOnce({
        available: true,
        canStart,
        requiresLogin: false,
        requiresEmailVerification: !canStart,
        merchantId: 10,
        merchantName: baseConv.merchantName,
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: '1.2',
        existingConversationNo: baseConv.conversationNo,
      })
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(disabled)

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
          />
        </MemoryRouter>,
      )
      const banner = screen.getByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'new shop question' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

      vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: -100, top: -100, left: 0, right: 200, bottom: -50, width: 200, height: 50, toJSON: () => ({}),
      } as DOMRect)
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

      expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledWith(baseConv.conversationNo)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('new shop question')
    },
  )

  it.each([true, false])(
    'P1-R8-01: after mismatched existingConversationNo (canStart=%s), scrolling disclosure banner back into view still re-probes and blocks create POST',
    async (canStart) => {
      preSalesApi.createPreSalesConversation
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValue({
          response: {
            status: canStart ? 409 : 403,
            data: { error: { code: canStart ? 'CONFLICT' : 'FORBIDDEN' } },
          },
        })
      preSalesApi.getPreSalesEntry.mockResolvedValue({
        available: true,
        canStart,
        requiresLogin: false,
        requiresEmailVerification: false,
        merchantId: 10,
        merchantName: baseConv.merchantName,
        serviceHoursText: null,
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        existingConversationNo: baseConv.conversationNo,
      })
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
          />
        </MemoryRouter>,
      )
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

      const banner = screen.getByTestId('cs-ai-disclosure-banner')
      const spy = vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: -100, top: -100, left: 0, right: 200, bottom: -50, width: 200, height: 50, toJSON: () => ({}),
      } as DOMRect)
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(1)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)

      // Scroll banner back into view and retry same draft -> MUST still re-probe entry and block create!
      spy.mockRestore()
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('review')
    },
  )

  it.each(['unavailable', 'allowed', 'match'] as const)(
    'P1-R8-01: re-probe after blocked create handles result=%s cleanly while preserving K1',
    async (mode) => {
      const onCreated = vi.fn()
      preSalesApi.createPreSalesConversation
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValue({ response: { status: 409 } })
      const entry = {
        available: true as const,
        canStart: true,
        requiresLogin: false,
        requiresEmailVerification: false,
        merchantId: 10,
        merchantName: baseConv.merchantName,
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: '1.2',
        existingConversationNo: null,
      }
      const matching: PreSalesBuyerDetail = {
        ...baseConv,
        sourceType: 'shop',
        initialProduct: null,
        sourceProduct: null,
        messages: [{ ...baseConv.messages[0], body: 'review', contextProductIdSnapshot: null }],
      }
      preSalesApi.getPreSalesEntry
        .mockResolvedValueOnce({ ...entry, existingConversationNo: baseConv.conversationNo })
        .mockResolvedValue(mode === 'allowed' ? entry : { available: false, reason: 'service_unavailable' })
      preSalesApi.getBuyerPreSales.mockResolvedValue(mode === 'match' ? matching : baseConv)

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
            onConversationCreated={onCreated}
          />
        </MemoryRouter>,
      )
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })

      const banner = screen.getByTestId('cs-ai-disclosure-banner')
      const spy = vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: -100, top: -100, left: 0, right: 200, bottom: -50, width: 200, height: 50, toJSON: () => ({}),
      } as DOMRect)
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
      if (mode === 'match') {
        expect(onCreated).toHaveBeenCalledWith(matching)
        return
      }

      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      if (mode === 'allowed') {
        expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
        expect(preSalesApi.createPreSalesConversation.mock.calls[1][1]).toBe(
          preSalesApi.createPreSalesConversation.mock.calls[0][1],
        )
        return
      }
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
      spy.mockRestore()
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(3)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    [true, false],
    [true, true],
  ] as const)(
    'P2-R8-02: pre-queued degraded poll behind a slow 12s GET (buffered=%s, failed=%s) is dropped during reconciliation so first retry succeeds immediately',
    async (buffered, failed) => {
      const disabled: PreSalesBuyerDetail = { ...baseConv, aiEnabled: false, aiDisclosureVersion: null }
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv).mockResolvedValueOnce(disabled)
      preSalesApi.sendBuyerPreSalesMessage
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue(disabled)

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
        </MemoryRouter>,
      )
      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      await act(async () => { getInvalidationScheduler().publishNow('cs.buyer') })
      expect(screen.queryByTestId('cs-ai-disclosure-banner')).toBeNull()

      vi.useFakeTimers()
      try {
        preSalesApi.getBuyerPreSales.mockImplementation((_no, opts) =>
          new Promise((res, rej) =>
            setTimeout(
              () => (opts && failed ? rej({ response: { status: 503 } }) : res(opts ? { ...disabled, messages: [] } : disabled)),
              12_000,
            ),
          ),
        )
        await act(async () => { useAppStore.setState({ notificationStreamState: 'degraded' }) })
        if (buffered) {
          await act(async () => { await vi.advanceTimersByTimeAsync(21_000) })
        }
        await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
        await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })

        expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)
        expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(
          preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2],
        )
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each(['unavailable', 'existing_mismatch'] as const)(
    'P1-R9-01: 409 IDEMPOTENCY_KEY_REUSED reconcile outcome (%s) persists re-probe gate after disclosure scrolls back in',
    async (mode) => {
      const allowed = {
        available: true as const,
        requiresLogin: false,
        canStart: true,
        requiresEmailVerification: false,
        merchantId: 10,
        merchantName: baseConv.merchantName,
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: '1.2',
        existingConversationNo: null,
      }
      const unavailable = { available: false as const, reason: 'service_unavailable' as const }
      const mismatch = { ...allowed, existingConversationNo: baseConv.conversationNo }

      preSalesApi.createPreSalesConversation
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_REUSED' } } } })
        .mockRejectedValue(new Error('timeout'))
      preSalesApi.getPreSalesEntry
        .mockResolvedValueOnce(allowed)
        .mockResolvedValue(mode === 'unavailable' ? unavailable : mismatch)
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
          />
        </MemoryRouter>,
      )
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      let visible = true
      vi.spyOn(screen.getByTestId('cs-ai-disclosure-banner'), 'getBoundingClientRect').mockImplementation(
        () => ({ x: 20, y: visible ? 20 : -100, top: visible ? 20 : -100, left: 20, right: 240, bottom: visible ? 60 : -60, width: 220, height: 40, toJSON: () => ({}) } as DOMRect),
      )

      // 1. Timeout on ('1.2', K1).
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.createPreSalesConversation.mock.calls[0][0].aiDisclosureVersion).toBe('1.2')

      // 2. Banner offscreen -> reconciles allowed (AI disabled) -> retries human-only with K1 -> 409 IDEMPOTENCY_KEY_REUSED
      //    -> automatic 409 reconcile observes unavailable / existing_mismatch -> MUST persist gate!
      visible = false
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
      expect(preSalesApi.createPreSalesConversation.mock.calls[1][0].aiDisclosureVersion).toBeUndefined()
      expect(preSalesApi.createPreSalesConversation.mock.calls[1][1]).toBe(
        preSalesApi.createPreSalesConversation.mock.calls[0][1],
      )
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)

      // 3. Banner scrolls back into view -> MUST re-probe entry and NOT fire a 3rd create POST!
      visible = true
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(3)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
      expect(new Set(preSalesApi.createPreSalesConversation.mock.calls.map((c) => c[1])).size).toBe(1)
    },
  )

  it.each([true, false])(
    'P1-R9-02: entry returning existingConversationNo (canStart=%s) with 503 on detail fetch persists re-probe gate after banner scrolls back',
    async (canStart) => {
      preSalesApi.createPreSalesConversation
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValue({ response: { status: canStart ? 409 : 403 } })
      preSalesApi.getPreSalesEntry.mockResolvedValue({
        available: true,
        canStart,
        requiresLogin: false,
        requiresEmailVerification: false,
        merchantId: 10,
        merchantName: baseConv.merchantName,
        serviceHoursText: null,
        aiEnabled: false,
        aiDisclosureVersion: '1.2',
        existingConversationNo: baseConv.conversationNo,
      })
      preSalesApi.getBuyerPreSales
        .mockRejectedValueOnce({ response: { status: 503 } })
        .mockResolvedValue(baseConv)

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={null}
            merchantId={10}
            initialAiEnabled
            initialAiDisclosureVersion="1.2"
            canStart
          />
        </MemoryRouter>,
      )
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
      let visible = true
      vi.spyOn(screen.getByTestId('cs-ai-disclosure-banner'), 'getBoundingClientRect').mockImplementation(
        () => ({ x: 20, y: visible ? 20 : -100, top: visible ? 20 : -100, left: 20, right: 240, bottom: visible ? 60 : -60, width: 220, height: 40, toJSON: () => ({}) } as DOMRect),
      )

      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      visible = false
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(1)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)

      visible = true
      await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
      expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)
      expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
      expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('review')
    },
  )

  it('P1-R10-01 (/new): direct 503 on entry reconciliation persists re-probe gate after disclosure banner scrolls back into view and preserves K1 on recovery', async () => {
    preSalesApi.createPreSalesConversation
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(baseConv)
    preSalesApi.getPreSalesEntry
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({
        available: true,
        canStart: true,
        merchantId: 10,
        merchantName: '极光小店',
        existingConversationNo: null,
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        serviceHoursText: null,
        requiresEmailVerification: false,
      })

    render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          initialAiEnabled
          initialAiDisclosureVersion="1.2"
          canStart
        />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
    let visible = true
    vi.spyOn(screen.getByTestId('cs-ai-disclosure-banner'), 'getBoundingClientRect').mockImplementation(
      () => ({ x: 20, y: visible ? 20 : -100, top: visible ? 20 : -100, left: 20, right: 240, bottom: visible ? 60 : -60, width: 220, height: 40, toJSON: () => ({}) } as DOMRect),
    )

    // 1. Timeout on ('1.2', K1).
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)

    // 2. Banner offscreen -> entry reconciliation GET fails 503 -> MUST persist re-probe gate.
    visible = false
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1)
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)

    // 3. Banner scrolls back into view -> MUST re-probe entry (NOT bypass with direct POST).
    visible = true
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(2)
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('review')

    // 4. Once entry GET recovers, replays create POST with the EXACT SAME K1 and disclosure '1.2'.
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(3)
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(2)
    expect(preSalesApi.createPreSalesConversation.mock.calls[1][1]).toBe(
      preSalesApi.createPreSalesConversation.mock.calls[0][1],
    )
    expect(preSalesApi.createPreSalesConversation.mock.calls[1][0]).toMatchObject({ aiDisclosureVersion: '1.2' })
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('')
  })

  it('P1-R10-01 (existing): direct 503 on detail reconciliation persists re-probe gate after disclosure banner scrolls back into view and preserves K1 on recovery', async () => {
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        ...baseConv,
        messages: [
          ...baseConv.messages,
          { id: 99, author: 'buyer', senderType: 'buyer', kind: 'text', body: 'review', contextProduct: null, aiDisclosureVersion: '1.2', createdAt: new Date().toISOString() },
        ],
      })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    await screen.findByTestId('cs-ai-disclosure-banner')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'review' } })
    let visible = true
    vi.spyOn(screen.getByTestId('cs-ai-disclosure-banner'), 'getBoundingClientRect').mockImplementation(
      () => ({ x: 20, y: visible ? 20 : -100, top: visible ? 20 : -100, left: 20, right: 240, bottom: visible ? 60 : -60, width: 220, height: 40, toJSON: () => ({}) } as DOMRect),
    )

    // 1. Timeout on ('1.2', K1).
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)

    // 2. Banner offscreen -> detail reconciliation GET fails 503 -> MUST persist re-probe gate.
    visible = false
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(2)
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)

    // 3. Banner scrolls back into view -> MUST re-probe detail (NOT bypass with direct POST).
    visible = true
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(3)
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('review')

    // 4. Once detail GET recovers, replays message POST with the EXACT SAME K1 and disclosure '1.2'.
    await act(async () => { fireEvent.click(screen.getByTestId('presales-composer-send')) })
    expect(preSalesApi.getBuyerPreSales).toHaveBeenCalledTimes(4)
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2)
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(
      preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2],
    )
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).toMatchObject({ aiDisclosureVersion: '1.2' })
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).value).toBe('')
  })

  it('P2-R10-02: quick-prompt chips are disabled and ignore clicks while a create request is in flight, then re-enable after settlement', async () => {
    let rejectCreate!: (err: Error) => void
    preSalesApi.createPreSalesConversation.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((_res, rej) => { rejectCreate = rej }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel
          conversationNo={null}
          merchantId={10}
          merchantName="极光小店"
          initialAiEnabled
          initialAiDisclosureVersion="1.2"
          canStart
        />
      </MemoryRouter>,
    )

    const input = screen.getByTestId('presales-composer-input') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'review' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))

    const chips = screen.getAllByTestId('presales-quick-prompt-chip')
    for (const chip of chips) {
      expect(chip).toBeDisabled()
    }
    fireEvent.click(chips[0])
    expect(input.value).toBe('review')

    await act(async () => { rejectCreate(new Error('timeout')) })
    expect(preSalesApi.createPreSalesConversation).toHaveBeenCalledTimes(1)
    expect(input.value).toBe('review')
    for (const chip of screen.getAllByTestId('presales-quick-prompt-chip')) {
      expect(chip).not.toBeDisabled()
    }
  })

  it('keeps AI disclosure visible & submits aiDisclosureVersion in mobile keyboard mode, compresses AppBar, and auto-collapses/restores product bar without auto-switching', async () => {
    const originalMatchMedia = window.matchMedia
    const originalVisualViewport = window.visualViewport
    const originalInnerHeight = window.innerHeight
    const listeners = new Map<string, Set<() => void>>()
    const mockVv = {
      height: 844,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      }),
      dispatch(type: 'resize' | 'scroll') {
        listeners.get(type)?.forEach((fn) => fn())
      },
    }
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(16)
      return 1
    })
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: mockVv, configurable: true, writable: true })
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
      preSalesApi.sendBuyerPreSalesMessage.mockResolvedValueOnce({
        ...baseConv,
        messages: [
          ...baseConv.messages,
          {
            ...baseConv.messages[0],
            id: 3,
            body: '键盘态测试消息',
            createdAt: '2026-12-21T08:02:00Z',
          },
        ],
      })

      render(
        <MemoryRouter>
          <PreSalesChatPanel
            conversationNo={baseConv.conversationNo}
            mobileImmersive
            candidateProduct={{ id: 202, name: '候选商品 B', imageUrl: null, price: 88, merchantId: 10 }}
          />
        </MemoryRouter>,
      )

      // Initial idle arrival shows full product switch card and non-compressed AppBar.
      await screen.findByTestId('presales-switch-product-card')
      const appBar = screen.getByTestId('presales-mobile-appbar')
      expect(appBar).toHaveAttribute('data-keyboard-compact', 'false')
      expect(screen.getByTestId('presales-reception-badge')).toBeInTheDocument()
      expect(screen.getByTestId('presales-more-menu-trigger')).toBeInTheDocument()

      // Manual collapse & restore works in idle mode without auto-switching.
      fireEvent.click(screen.getByTestId('presales-product-bar-collapse'))
      expect(screen.getByTestId('presales-product-bar-restore')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('presales-product-bar-expand'))
      expect(screen.getByTestId('presales-switch-product-card')).toBeInTheDocument()
      expect(preSalesApi.switchPreSalesContextProduct).not.toHaveBeenCalled()

      // Simulate iOS soft keyboard opening + viewport offsetTop shift.
      act(() => {
        mockVv.height = 460
        mockVv.offsetTop = 80
        mockVv.dispatch('resize')
      })

      expect(appBar).toHaveAttribute('data-keyboard-compact', 'true')
      expect(screen.getByTestId('presales-chat-panel')).toHaveAttribute('data-keyboard-open', 'true')
      expect(screen.getByTestId('presales-reception-badge')).toBeInTheDocument()
      expect(screen.getByTestId('presales-more-menu-trigger')).toBeInTheDocument()
      expect(screen.getByTestId('presales-product-bar-restore')).toBeInTheDocument()
      expect(screen.queryByTestId('presales-switch-product-card')).toBeNull()

      // User can expand product card even in keyboard mode, still never auto-switching.
      fireEvent.click(screen.getByTestId('presales-product-bar-expand'))
      expect(screen.getByTestId('presales-switch-product-card')).toBeInTheDocument()
      expect(preSalesApi.switchPreSalesContextProduct).not.toHaveBeenCalled()

      // Disclosure banner stays visibly inside the shifted visualViewport [80, 540] so R3a gate passes.
      const banner = screen.getByTestId('cs-ai-disclosure-banner')
      vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
        top: 132,
        bottom: 184,
        left: 12,
        right: 378,
        width: 366,
        height: 52,
        x: 12,
        y: 132,
        toJSON: () => ({}),
      })

      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '键盘态测试消息' } })
      fireEvent.click(screen.getByTestId('presales-composer-send'))

      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
      expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][1]).toEqual({
        body: '键盘态测试消息',
        aiDisclosureVersion: '1.2',
      })
    } finally {
      Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true, writable: true })
      Object.defineProperty(window, 'visualViewport', { value: originalVisualViewport, configurable: true, writable: true })
      Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    }
  })

  it('renders truthful per-message send states (发送中… / 已发送 / 待确认·重试核对 with K1 / 发送失败) and never shows 已送达 or 已读', async () => {
    let rejectNetwork!: (err: Error) => void
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((_res, rej) => { rejectNetwork = rej }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    // Confirmed server buyer message renders 已发送 (never 已送达/已读), uses primary tokens, hides visual "我 ·".
    await screen.findByText('你好，支持 macOS 吗？')
    expect(screen.getByTestId('presales-message-status')).toHaveTextContent('已发送')
    expect(screen.queryByText(/已送达|已读/)).toBeNull()
    const buyerBubble = screen.getByText('你好，支持 macOS 吗？')
    expect(buyerBubble.className).toContain('bg-[var(--color-chat-mine-bg)]')
    expect(buyerBubble.className).toContain('text-[var(--color-chat-mine-text)]')
    expect(screen.getAllByTestId('chat-time-divider')).toHaveLength(1)

    // In-flight send shows 发送中… without dimming bubble contrast (P2-02).
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '弱网消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('发送中…')
    expect(screen.getByTestId('presales-local-outgoing-message').innerHTML).not.toContain('opacity-90')

    // Network timeout moves bubble to 待确认·重试核对 and preserves original Idempotency-Key K1.
    await act(async () => { rejectNetwork(new Error('network timeout')) })
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('待确认·重试核对')
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

    // Clicking 重试核对 reconciles via GET detail and replays with the exact original K1.
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValueOnce({
      ...baseConv,
      messages: [
        ...baseConv.messages,
        { ...baseConv.messages[0], id: 9, body: '弱网消息', createdAt: '2026-12-21T08:06:00Z' },
      ],
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
    expect(screen.queryByTestId('presales-local-outgoing-message')).toBeNull()
    expect(screen.getAllByTestId('presales-message-status')).toHaveLength(2)

    // Deterministic 4xx error transitions local bubble to 发送失败 with retry + cancel.
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '内容格式有误' } } },
    })
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '格式错误消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(await screen.findByTestId('presales-local-send-status')).toHaveTextContent('发送失败')
    expect(screen.getByTestId('presales-local-send-retry')).toBeInTheDocument()
    expect(screen.getByTestId('presales-local-send-dismiss')).toBeInTheDocument()
  })

  it('applies composer helper rules: human-only keeps short warning, AI mode deduplicates warning, mobile shows char count only at >= 1500 chars', async () => {
    // AI mode + mobileImmersive: no duplicate sensitive warning, char count hidden below 1500, shown at >= 1500.
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
    const { unmount } = render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
      </MemoryRouter>,
    )
    await screen.findByTestId('presales-composer-input')
    expect(screen.queryByTestId('presales-human-sensitive-hint')).toBeNull()
    expect(screen.queryByTestId('presales-char-counter')).toBeNull()

    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: 'a'.repeat(1500) } })
    expect(screen.getByTestId('presales-char-counter')).toHaveTextContent('1500 / 2000')
    unmount()

    // Human-only mode: retains short visible sensitive-info warning outside placeholder.
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce({
      ...baseConv,
      aiEnabled: false,
      aiDisclosureVersion: null,
      receptionStatus: 'human_active',
    })
    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )
    await screen.findByTestId('presales-composer-input')
    expect(screen.getByTestId('presales-human-sensitive-hint')).toHaveTextContent('请勿发送密码或卡密')
    expect(screen.getByTestId('presales-char-counter')).toHaveTextContent('0 / 2000')
  })

  it('P1-01: deduplicates local 发送中… bubble when cs.buyer sync arrives before first POST or during reconciliation retry', async () => {
    let resolveFirstPost!: (v: PreSalesBuyerDetail) => void
    const syncedConv: PreSalesBuyerDetail = {
      ...baseConv,
      messages: [
        ...baseConv.messages,
        {
          ...baseConv.messages[0],
          id: 3,
          body: '先同步后返回消息',
          aiDisclosureVersion: '1.2',
          contextProductIdSnapshot: 100,
          createdAt: '2026-12-21T08:02:00Z',
        },
      ],
    }

    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(syncedConv)
    preSalesApi.sendBuyerPreSalesMessage.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((res) => { resolveFirstPost = res }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('cs-ai-disclosure-banner')
    const banner = screen.getByTestId('cs-ai-disclosure-banner')
    vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
      top: 40, bottom: 92, left: 10, right: 380, width: 370, height: 52, x: 10, y: 40, toJSON: () => ({}),
    })

    // First send stays pending; passive cs.buyer sync delivers msg #3 first.
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '先同步后返回消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('发送中…')

    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(screen.getAllByTestId('presales-message')).toHaveLength(3))
    // Local 发送中… bubble MUST immediately hide so the DOM never shows both 已发送 and 发送中…!
    expect(screen.queryByTestId('presales-local-outgoing-message')).toBeNull()

    await act(async () => {
      resolveFirstPost(syncedConv)
    })
    expect(screen.queryByTestId('presales-local-outgoing-message')).toBeNull()
    expect(screen.getAllByTestId('presales-message')).toHaveLength(3)
  })

  it('P1-02: clicking retry on a previous failed/uncertain bubble preserves newly edited composer draft', async () => {
    let rejectFirst!: (err: Error) => void
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((_res, rej) => { rejectFirst = rej }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('presales-composer-input')
    const input = screen.getByTestId('presales-composer-input') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '消息A' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    await act(async () => { rejectFirst(new Error('timeout')) })
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('待确认·重试核对')
    const firstKey = preSalesApi.sendBuyerPreSalesMessage.mock.calls[0][2]

    // User edits composer to unfinished draft B, then clicks 重试核对 on bubble A.
    fireEvent.change(input, { target: { value: '未完成草稿B' } })
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
    preSalesApi.sendBuyerPreSalesMessage.mockResolvedValueOnce({
      ...baseConv,
      messages: [
        ...baseConv.messages,
        { ...baseConv.messages[0], id: 4, body: '消息A', createdAt: '2026-12-21T08:03:00Z' },
      ],
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(2))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][1]).toMatchObject({ body: '消息A' })
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[1][2]).toBe(firstKey)
    // Composer MUST retain unfinished draft B (never overwritten by A and never cleared!).
    expect(input.value).toBe('未完成草稿B')

    // Deterministic 400 branch: editing draft after failure shows 重试原文 and keeps edited draft intact.
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '格式错误' } } },
    })
    fireEvent.change(input, { target: { value: '坏消息C' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(await screen.findByTestId('presales-local-send-status')).toHaveTextContent('发送失败')
    fireEvent.change(input, { target: { value: '修正后的D' } })
    expect(screen.getByTestId('presales-local-send-retry')).toHaveTextContent('重试原文')

    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '仍然失败' } } },
    })
    fireEvent.click(screen.getByTestId('presales-local-send-retry'))
    await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(4))
    expect(preSalesApi.sendBuyerPreSalesMessage.mock.calls[3][1]).toMatchObject({ body: '坏消息C' })
    expect(input.value).toBe('修正后的D')
  })

  it('P1-03: never restores retry bubble or issues follow-up POST when a late rejection lands after conversation closes', async () => {
    let rejectTimeout!: (err: Error) => void
    const closedConv: PreSalesBuyerDetail = {
      ...baseConv,
      status: 'closed',
      storedStatus: 'closed',
      closeReason: 'merchant_closed',
      closedAt: '2026-12-21T08:05:00Z',
    }
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(closedConv)
    preSalesApi.sendBuyerPreSalesMessage.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((_res, rej) => { rejectTimeout = rej }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('presales-composer-input')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '关闭前在途消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    expect(screen.getByTestId('presales-local-send-status')).toHaveTextContent('发送中…')

    // Merchant closes conversation while POST is in flight -> realtime sync delivers terminal closed.
    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('presales-closed-footer')).toBeInTheDocument()
    expect(screen.queryByTestId('presales-local-outgoing-message')).toBeNull()

    // Late timeout rejection lands AFTER closed -> MUST NOT restore retry bubble or allow extra POST.
    await act(async () => { rejectTimeout(new Error('late timeout')) })
    expect(screen.queryByTestId('presales-local-outgoing-message')).toBeNull()
    expect(screen.queryByTestId('presales-local-send-retry')).toBeNull()
    expect(screen.getByTestId('presales-closed-footer')).toBeInTheDocument()
    expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1)
  })

  it('R2-04: late fatal 404 rejection after realtime close still triggers evictFatal instead of being swallowed', async () => {
    let rejectFatal!: (err: unknown) => void
    const closedConv: PreSalesBuyerDetail = {
      ...baseConv,
      status: 'closed',
      storedStatus: 'closed',
      closeReason: 'merchant_closed',
      closedAt: '2026-12-21T08:05:00Z',
    }
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce(baseConv)
      .mockResolvedValueOnce(closedConv)
    preSalesApi.sendBuyerPreSalesMessage.mockImplementationOnce(
      () => new Promise<PreSalesBuyerDetail>((_res, rej) => { rejectFatal = rej }),
    )

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('presales-composer-input')
    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '将被404的消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))

    act(() => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByTestId('presales-closed-footer')).toBeInTheDocument()

    await act(async () => {
      rejectFatal({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '会话不存在' } } } })
    })
    expect(screen.getByTestId('presales-chat-error')).toBeInTheDocument()
  })

  it('R2-03: advances /read using the outer panel scroll container when ultra-compact landscape keyboard (<280px) is active', async () => {
    const origMatchMedia = window.matchMedia
    const origVisualViewport = window.visualViewport
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const listeners = new Map<string, Set<() => void>>()
    const mockVv = {
      width: 667,
      height: 170,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      }),
    }
    Object.defineProperty(window, 'innerWidth', { value: 667, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 375, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: mockVv, configurable: true, writable: true })
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      let panelScrollTop = 0
      let sentinelY = 520
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const testId = this.getAttribute('data-testid')
        if (testId === 'presales-chat-panel') {
          return { top: 0, bottom: 170, left: 0, right: 667, width: 667, height: 170, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
        }
        if (testId === 'presales-composer-shell') {
          return { top: 123, bottom: 170, left: 0, right: 667, width: 667, height: 47, x: 0, y: 123, toJSON: () => ({}) } as DOMRect
        }
        if (testId === 'presales-sticky-top') {
          return { top: 0, bottom: 70, left: 0, right: 667, width: 667, height: 70, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
        }
        if (testId === 'presales-bottom-sentinel') {
          return { top: sentinelY, bottom: sentinelY + 1, left: 0, right: 667, width: 667, height: 1, x: 0, y: sentinelY, toJSON: () => ({}) } as DOMRect
        }
        return { top: 0, bottom: 170, left: 0, right: 667, width: 667, height: 170, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      })
      try {
        preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
        preSalesApi.markBuyerPreSalesRead.mockResolvedValue({ conversationNo: baseConv.conversationNo, lastReadMessageId: 2, lastReadAt: '' })

        render(
          <MemoryRouter>
            <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
          </MemoryRouter>,
        )

        const panel = await screen.findByTestId('presales-chat-panel')
        expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'true')
        // R4-01: sticky top chrome wraps BOTH compact mobile AppBar AND AI disclosure banner together.
        const stickyTop = screen.getByTestId('presales-sticky-top')
        expect(stickyTop.className).toContain('sticky')
        expect(stickyTop.className).toContain('top-0')
        expect(stickyTop.contains(screen.getByTestId('presales-mobile-appbar'))).toBe(true)
        expect(stickyTop.contains(screen.getByTestId('cs-ai-disclosure-banner'))).toBe(true)
        const msgList = screen.getByTestId('presales-message-list')

        // Before scrolling outer panel to bottom (sentinel offscreen at y=520 > 170), /read MUST NOT fire.
        expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

        // Simulate outer panel owning vertical scroll (scrollHeight=600, clientHeight=170) while scrollRef has un-scrolled metrics.
        Object.defineProperty(msgList, 'scrollHeight', { value: 500, configurable: true })
        Object.defineProperty(msgList, 'clientHeight', { value: 120, configurable: true })
        Object.defineProperty(msgList, 'scrollTop', { value: 0, configurable: true })

        Object.defineProperty(panel, 'scrollHeight', { value: 600, configurable: true })
        Object.defineProperty(panel, 'clientHeight', { value: 170, configurable: true })
        Object.defineProperty(panel, 'scrollTop', { get: () => panelScrollTop, set: (v) => { panelScrollTop = v }, configurable: true })

        // R3-02: outer panel is 40px from bottom (within 48px tolerance), BUT sentinel sits at y=156..157
        // BEHIND the sticky composer (y=123..170) -> /read MUST remain blocked!
        panelScrollTop = 390
        sentinelY = 156
        fireEvent.scroll(panel)
        expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

        // R4-01: sentinel occluded behind combined sticky top chrome (AppBar + disclosure, y=0..70) -> /read stays blocked!
        sentinelY = 55
        fireEvent.scroll(panel)
        expect(preSalesApi.markBuyerPreSalesRead).not.toHaveBeenCalled()

        // Scroll outer panel all the way to bottom so sentinel sits cleanly inside unobstructed [70, 123] -> /read advances!
        panelScrollTop = 430
        sentinelY = 100
        fireEvent.scroll(panel)
        await waitFor(() => expect(preSalesApi.markBuyerPreSalesRead).toHaveBeenCalledWith(baseConv.conversationNo, 2))
      } finally {
        rectSpy.mockRestore()
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerHeight, configurable: true, writable: true })
      Object.defineProperty(window, 'visualViewport', { value: origVisualViewport, configurable: true, writable: true })
      Object.defineProperty(window, 'matchMedia', { value: origMatchMedia, configurable: true, writable: true })
    }
  })

  it('R4-02: dynamically engages compact recoverable-scroll keyboard layout when 280px keyboard overflows on 1500-char counter, and releases cleanly', async () => {
    const origMatchMedia = window.matchMedia
    const origVisualViewport = window.visualViewport
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const listeners = new Map<string, Set<() => void>>()
    const mockVv = {
      width: 320,
      height: 280,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      }),
    }
    const emitVv = (h: number) => {
      mockVv.height = h
      listeners.get('resize')?.forEach((fn) => fn())
    }
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 568, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: mockVv, configurable: true, writable: true })
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
        </MemoryRouter>,
      )

      const panel = await screen.findByTestId('presales-chat-panel')
      const msgList = screen.getByTestId('presales-message-list')
      // Initially 280px >= 280px base threshold, not yet overflowing.
      expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'false')

      // Simulate 280px panel clipping when 1,500-char counter renders (scrollHeight 303 > clientHeight 280).
      let simulatedScrollHeight = 303
      let simulatedListHeight = 0
      Object.defineProperty(panel, 'clientHeight', { get: () => mockVv.height, configurable: true })
      Object.defineProperty(panel, 'scrollHeight', { get: () => simulatedScrollHeight, configurable: true })
      Object.defineProperty(msgList, 'clientHeight', { get: () => simulatedListHeight, configurable: true })

      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '测'.repeat(1500) } })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'true'))
      expect(screen.getByTestId('presales-char-counter')).toHaveTextContent('1500 / 2000')
      expect(screen.getByTestId('presales-sticky-top').className).toContain('sticky')

      // Deleting below 1,500 chars when panel now fits releases the fallback cleanly without oscillation.
      simulatedScrollHeight = 280
      simulatedListHeight = 40
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '短文本' } })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'false'))

      // Closing keyboard also resets any active fallback.
      simulatedScrollHeight = 303
      simulatedListHeight = 0
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '测'.repeat(1500) } })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'true'))
      act(() => emitVv(568))
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'false'))
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerHeight, configurable: true, writable: true })
      Object.defineProperty(window, 'visualViewport', { value: origVisualViewport, configurable: true, writable: true })
      Object.defineProperty(window, 'matchMedia', { value: origMatchMedia, configurable: true, writable: true })
    }
  })

  it('R5-01 + R5-02 + R6-01 + R6-02: keeps tiered sticky disclosure under tight heights, hands off scroll position after post-send layout release AND delayed keyboard close, and preserves history scroll', async () => {
    const origMatchMedia = window.matchMedia
    const origVisualViewport = window.visualViewport
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const origRaf = window.requestAnimationFrame
    const listeners = new Map<string, Set<() => void>>()
    const mockVv = {
      width: 320,
      height: 279,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      }),
    }
    const emitVv = (h: number) => {
      mockVv.height = h
      listeners.get('resize')?.forEach((fn) => fn())
    }
    const rafQueue: FrameRequestCallback[] = []
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 568, configurable: true, writable: true })
    Object.defineProperty(window, 'visualViewport', { value: mockVv, configurable: true, writable: true })
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: (cb: FrameRequestCallback) => {
        rafQueue.push(cb)
        return rafQueue.length
      },
    })
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    try {
      const longDraft = '测'.repeat(1500)
      const afterSendConv: PreSalesBuyerDetail = {
        ...baseConv,
        messages: [
          ...baseConv.messages,
          {
            id: 99,
            kind: 'text',
            author: 'buyer',
            senderType: 'human',
            authorDisplayName: null,
            body: longDraft,
            eventCode: null,
            contextProductIdSnapshot: 100,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            createdAt: '2026-12-21T08:05:00Z',
          },
        ],
      }
      preSalesApi.getBuyerPreSales.mockResolvedValueOnce(baseConv)
      preSalesApi.sendBuyerPreSalesMessage.mockResolvedValueOnce(afterSendConv)

      render(
        <MemoryRouter>
          <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
        </MemoryRouter>,
      )

      const panel = await screen.findByTestId('presales-chat-panel')
      const appbar = screen.getByTestId('presales-mobile-appbar')
      const disclosureWrap = screen.getByTestId('presales-disclosure-wrap')
      const composerShell = screen.getByTestId('presales-composer-shell')
      const msgList = screen.getByTestId('presales-message-list')

      // Part 1 (R6-01 tiered sticky budget):
      // At 145px (30 + 35 + 41 = 106 <= 141) -> 'full' (AppBar + disclosure + composer all sticky).
      // At 95px (106 > 91, 35 + 41 = 76 <= 93) -> 'disclosure-only' (AI disclosure + composer BOTH sticky!).
      // At 70px (76 > 68) -> 'none' (physical floor drops sticky so Send is never covered).
      let simulatedClientH = 95
      let simulatedPanelScrollH = 1200
      let panelScrollTop = 900
      let listScrollTop = 0
      Object.defineProperty(panel, 'clientHeight', { get: () => simulatedClientH, configurable: true })
      Object.defineProperty(panel, 'scrollHeight', { get: () => simulatedPanelScrollH, configurable: true })
      Object.defineProperty(panel, 'scrollTop', { get: () => panelScrollTop, set: (v) => { panelScrollTop = v }, configurable: true })
      Object.defineProperty(appbar, 'offsetHeight', { get: () => 30, configurable: true })
      Object.defineProperty(disclosureWrap, 'offsetHeight', { get: () => 35, configurable: true })
      Object.defineProperty(composerShell, 'offsetHeight', { get: () => 41, configurable: true })
      Object.defineProperty(msgList, 'clientHeight', { get: () => 320, configurable: true })
      Object.defineProperty(msgList, 'scrollHeight', { get: () => 2400, configurable: true })
      Object.defineProperty(msgList, 'scrollTop', { get: () => listScrollTop, set: (v) => { listScrollTop = v }, configurable: true })

      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: longDraft } })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-sticky-mode', 'disclosure-only'))
      expect(disclosureWrap.className).toContain('sticky')
      expect(disclosureWrap.className).toContain('order-1')
      expect(composerShell.className).toContain('sticky')
      expect(composerShell.className).toContain('order-4')

      // R7-01: at 70px (< 35 + 41 + 2 = 78px), cleanly settles into 'none' without oscillating,
      // and disclosureWrap keeps identical padding & border classes across all 3 sticky modes.
      simulatedClientH = 70
      act(() => {
        emitVv(70)
        while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
      })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-sticky-mode', 'none'))
      expect(disclosureWrap.className).toContain('py-0.5')
      expect(disclosureWrap.className).toContain('border-b')
      expect(composerShell.className).not.toContain('sticky')

      // At 145px full sticky mode holds both AppBar + disclosure AND composer, with identical disclosure padding/border.
      simulatedClientH = 145
      act(() => {
        emitVv(145)
        while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
      })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-sticky-mode', 'full'))
      expect(disclosureWrap.className).toContain('py-0.5')
      expect(disclosureWrap.className).toContain('border-b')

      // Part 2 (R6-02 delayed keyboard close after sending): send completes, drain all rAFs (simulating >2 frames elapsed),
      // THEN close keyboard -> panel.scrollTop resets to 0 AND msgList restores bottom position (2400)!
      simulatedClientH = 279
      act(() => {
        emitVv(279)
        while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
      })
      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: longDraft } })
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      await waitFor(() => expect(preSalesApi.sendBuyerPreSalesMessage).toHaveBeenCalledTimes(1))
      act(() => {
        while (rafQueue.length > 0) {
          const cb = rafQueue.shift()!
          cb(performance.now())
        }
      })
      // Still at 279px (<280) after rAFs drained; now close keyboard well after 2 frames!
      expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'true')
      act(() => emitVv(568))
      act(() => {
        while (rafQueue.length > 0) {
          const cb = rafQueue.shift()!
          cb(performance.now())
        }
      })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'false'))
      expect(panelScrollTop).toBe(0)
      expect(listScrollTop).toBe(2400)

      // Part 3 (R6-02 history preservation): reopen 279px keyboard, user scrolls UP to top of history (scrollTop=0),
      // then closes keyboard -> msgList MUST preserve top history position (0), NOT yank back to 2400!
      act(() => {
        emitVv(279)
        while (rafQueue.length > 0) {
          const cb = rafQueue.shift()!
          cb(performance.now())
        }
      })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'true'))
      panelScrollTop = 0
      fireEvent.scroll(panel)
      act(() => emitVv(568))
      act(() => {
        while (rafQueue.length > 0) {
          const cb = rafQueue.shift()!
          cb(performance.now())
        }
      })
      await waitFor(() => expect(panel).toHaveAttribute('data-ultra-compact-keyboard', 'false'))
      expect(listScrollTop).toBe(0)
    } finally {
      Object.defineProperty(window, 'requestAnimationFrame', { value: origRaf, configurable: true, writable: true })
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerHeight, configurable: true, writable: true })
      Object.defineProperty(window, 'visualViewport', { value: origVisualViewport, configurable: true, writable: true })
      Object.defineProperty(window, 'matchMedia', { value: origMatchMedia, configurable: true, writable: true })
    }
  })

  it('R2-07: applies AA-compliant action/text tokens on dismiss button, product links, and AI badge', async () => {
    const convWithProductCard: PreSalesBuyerDetail = {
      ...baseConv,
      messages: [
        ...baseConv.messages,
        {
          id: 3,
          kind: 'product_card',
          author: 'buyer',
          senderType: 'human',
          authorDisplayName: null,
          body: '切换咨询商品',
          eventCode: null,
          contextProductIdSnapshot: 100,
          contextProduct: { id: 100, name: '商品 A', imageUrl: null, price: 50 },
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-21T08:01:00Z',
        },
      ],
    }
    preSalesApi.getBuyerPreSales.mockResolvedValueOnce(convWithProductCard)
    preSalesApi.sendBuyerPreSalesMessage.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'BAD_REQUEST', message: '格式错误' } } },
    })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByTestId('presales-product-card-message')
    const viewLinks = screen.getAllByRole('link', { name: '查看商品' })
    expect(viewLinks.length).toBeGreaterThanOrEqual(2)
    for (const link of viewLinks) {
      expect(link.className).toContain('text-[var(--color-chat-action)]')
      expect(link.className).not.toContain('text-[var(--color-primary)]')
    }
    expect(screen.getByTestId('ai-sender-badge').className).toContain('text-[var(--color-chat-action)]')

    fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '坏消息' } })
    fireEvent.click(screen.getByTestId('presales-composer-send'))
    const dismissBtn = await screen.findByTestId('presales-local-send-dismiss')
    expect(dismissBtn.className).toContain('text-[var(--color-text)]')
    expect(dismissBtn.className).not.toContain('text-[var(--color-text-muted)]')
    expect((screen.getByTestId('presales-composer-input') as HTMLTextAreaElement).placeholder).toBe('输入你想咨询的问题（仅支持纯文本）…')
  })

  it('keeps mobile composer placeholder single-line without vertical clipping when empty, and restores multi-line wrapping once typing', async () => {
    preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
      </MemoryRouter>,
    )

    const input = (await screen.findByTestId('presales-composer-input')) as HTMLTextAreaElement
    expect(input.placeholder).toBe('提问（仅支持纯文本）')
    expect(input.className).toContain('whitespace-nowrap')
    expect(input.className).toContain('overflow-hidden')
    expect(input.className).toContain('text-ellipsis')
    expect(input.className).toContain('placeholder:whitespace-nowrap')
    expect(input.className).toContain('placeholder:text-ellipsis')
    expect(input.style.height).toBe('44px')

    // Typing text immediately releases single-line lock so multi-line drafts wrap and scroll naturally.
    fireEvent.change(input, { target: { value: '第一行内容\n第二行内容' } })
    expect(input.className).not.toContain('whitespace-nowrap')
    expect(input.className).toContain('overflow-y-auto')

    // Clearing draft restores single-line placeholder guard and 44px resting height.
    fireEvent.change(input, { target: { value: '' } })
    expect(input.className).toContain('whitespace-nowrap')
    expect(input.className).toContain('overflow-hidden')
    expect(input.style.height).toBe('44px')
  })

  it('keeps PreSalesChatPanel anchored to bottom across ResizeObserver height shifts while yielding on manual scroll-up (StrictMode safe)', async () => {
    const origRO = globalThis.ResizeObserver
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const roCallbacks: Array<() => void> = []
    let mockScrollHeight = 1100
    const mockClientHeight = 420
    globalThis.ResizeObserver = class {
      private readonly cb: () => void
      constructor(cb: () => void) {
        this.cb = cb
        roCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => mockScrollHeight })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => mockClientHeight })

    try {
      preSalesApi.getBuyerPreSales.mockResolvedValue(baseConv)
      render(
        <StrictMode>
          <MemoryRouter>
            <PreSalesChatPanel conversationNo={baseConv.conversationNo} mobileImmersive />
          </MemoryRouter>
        </StrictMode>,
      )

      const listEl = await screen.findByTestId('presales-message-list')
      expect(listEl.scrollTop).toBe(1100)

      // Late image/product-card load grows scrollHeight -> stays anchored at new bottom.
      mockScrollHeight = 1360
      act(() => {
        roCallbacks.forEach((cb) => cb())
      })
      expect(listEl.scrollTop).toBe(1360)

      // R1-01: even a small manual upward scroll (16px / 36px — well inside legacy 48px /read tolerance)
      // MUST immediately disengage auto-follow and NEVER yank back down on content growth.
      const smallUpTop = mockScrollHeight - mockClientHeight - 36
      listEl.scrollTop = smallUpTop
      fireEvent.scroll(listEl)
      mockScrollHeight = 1440
      act(() => {
        roCallbacks.forEach((cb) => cb())
      })
      expect(listEl.scrollTop).toBe(smallUpTop)

      // Manual scroll UP into history -> subsequent resize MUST NOT yank user back down.
      listEl.scrollTop = 60
      fireEvent.scroll(listEl)
      mockScrollHeight = 1520
      act(() => {
        roCallbacks.forEach((cb) => cb())
      })
      expect(listEl.scrollTop).toBe(60)
    } finally {
      globalThis.ResizeObserver = origRO
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('renders strictly ONE 商家已读 watermark on buyer pre-sales messages, advances via cs.buyer incremental sync, and never shows 未读 or ✓✓', async () => {
    const msgs: PreSalesBuyerDetail['messages'] = [
      { ...baseConv.messages[0], id: 1, body: '第一条售前咨询', createdAt: '2026-12-24T01:00:00Z' },
      { ...baseConv.messages[0], id: 2, body: '第二条售前咨询', createdAt: '2026-12-24T01:01:00Z' },
      { ...baseConv.messages[0], id: 3, body: '第三条最新咨询', createdAt: '2026-12-24T01:02:00Z' },
    ]
    preSalesApi.getBuyerPreSales
      .mockResolvedValueOnce({
        ...baseConv,
        lastActivityAt: '2026-12-24T01:02:00Z',
        peerReadReceipt: { lastReadMessageId: 1 },
        messages: msgs,
      })
      .mockResolvedValueOnce({
        ...baseConv,
        lastActivityAt: '2026-12-24T01:02:00Z',
        peerReadReceipt: { lastReadMessageId: 2 },
        messages: [], // incremental ?afterMessageId=3 with zero new messages
      })
      .mockResolvedValueOnce({
        ...baseConv,
        lastActivityAt: '2026-12-24T01:02:00Z',
        peerReadReceipt: null, // kill-switch off
        messages: [],
      })

    render(
      <MemoryRouter>
        <PreSalesChatPanel conversationNo={baseConv.conversationNo} />
      </MemoryRouter>,
    )

    await screen.findByText('第三条最新咨询')
    const items1 = screen.getAllByTestId('presales-message')
    expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
    expect(within(items1[0]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
    expect(within(items1[1]).getByTestId('presales-message-status')).toHaveTextContent('已发送')
    expect(within(items1[2]).getByTestId('presales-message-status')).toHaveTextContent('已发送')
    expect(screen.queryByText(/未读|✓✓/)).toBeNull()

    // cs.buyer incremental sync advances watermark #1 -> #2 without new messages
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      const items2 = screen.getAllByTestId('presales-message')
      expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
      expect(within(items2[0]).getByTestId('presales-message-status')).toHaveTextContent('已发送')
      expect(within(items2[1]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
      expect(within(items2[2]).getByTestId('presales-message-status')).toHaveTextContent('已发送')
    })

    // Kill-switch off removes watermark cleanly and reverts to 已发送
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      expect(screen.queryByTestId('cs-read-receipt-watermark')).toBeNull()
      expect(screen.getAllByTestId('presales-message-status')).toHaveLength(3)
    })
  })
})
