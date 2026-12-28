import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SupportNewPage from './SupportNewPage'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

const supportApi = vi.hoisted(() => ({
  createConversation: vi.fn(),
  createTicket: vi.fn(),
  getMyTicket: vi.fn(),
  getOpenConversationContext: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

function setUser(id: number) {
  useAuthStore.setState({
    user: { id, email: `u${id}@test.local`, nickname: `用户${id}`, role: 'user', points: 100 } as never,
    accessToken: `tok-${id}`,
    isLoggedIn: true,
    sessionId: `sess-${id}`,
    authEpoch: id,
  })
}

describe('SupportNewPage submit generation guards (P2-05)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setUser(1)
    useAppStore.setState({ toast: null })
    supportApi.getOpenConversationContext.mockResolvedValue({
      ticketNo: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-21:00',
    })
  })

  it('ignores delayed submit success & 409 conflict redirect after account switch', async () => {
    let resolveSubmit!: (val: { ticketNo: string }) => void
    supportApi.createConversation.mockImplementation(
      () => new Promise<{ ticketNo: string }>((resolve) => { resolveSubmit = resolve }),
    )

    render(
      <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
        <Routes>
          <Route path="/support/new" element={<SupportNewPage />} />
          <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '请核对订单交付状态' } })
    fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
    await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

    // Switch account while submission is still in flight -> form wipes & submitting resets synchronously.
    act(() => {
      setUser(2)
    })
    expect(screen.getByPlaceholderText(/发生了什么/)).toHaveValue('')

    // Delayed response from account 1 resolves -> MUST NOT navigate or toast inside account 2's session!
    await act(async () => {
      resolveSubmit({ ticketNo: 'TK-LEAKED-1' })
    })
    expect(screen.queryByTestId('ticket-detail-route')).toBeNull()
    expect(screen.getByTestId('support-new-page')).toBeInTheDocument()
    expect(useAppStore.getState().toast).toBeNull()
  })

  it('ignores delayed 409 conflict redirect after unmounting or switching session', async () => {
    let rejectSubmit!: (err: unknown) => void
    supportApi.createConversation.mockImplementation(
      () => new Promise((_, reject) => { rejectSubmit = reject }),
    )

    render(
      <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=99']}>
        <Routes>
          <Route path="/support/new" element={<SupportNewPage />} />
          <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '测试重复提交' } })
    fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
    await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

    act(() => {
      setUser(3)
    })

    await act(async () => {
      rejectSubmit({
        response: {
          status: 409,
          data: { error: { details: [{ field: 'ticketNo', message: 'TK-CONFLICT-1' }] } },
        },
      })
    })
    expect(screen.queryByTestId('ticket-detail-route')).toBeNull()
    expect(screen.getByTestId('support-new-page')).toBeInTheDocument()
  })
})

describe('SupportNewPage AI disclosure 2D viewport gate', () => {
  const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({}),
    }) as DOMRect

  beforeEach(() => {
    vi.clearAllMocks()
    setUser(1)
    useAppStore.setState({ toast: null })
    supportApi.getOpenConversationContext.mockResolvedValue({
      ticketNo: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-21:00',
    })
    supportApi.createConversation.mockResolvedValue({ ticketNo: 'TK-NEW-1' })
  })

  it('submits aiDisclosureVersion="1.2" when the disclosure banner visibly intersects visualViewport', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return makeRect(16, 120, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '可见时新建售后' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))

      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      expect(supportApi.createConversation.mock.calls[0][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '可见时新建售后',
        aiDisclosureVersion: '1.2',
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('omits aiDisclosureVersion when the disclosure banner is scrolled offscreen on /support/new', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '离屏新建售后' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))

      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      expect(supportApi.createConversation.mock.calls[0][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '离屏新建售后',
      })
      expect(supportApi.createConversation.mock.calls[0][0]).not.toHaveProperty('aiDisclosureVersion')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('omits aiDisclosureVersion when banner is occluded by a top-layer element on /support/new (R1 P1)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const origElementsFromPoint = (document as { elementsFromPoint?: unknown }).elementsFromPoint
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return makeRect(16, 12, 358, 48)
      }
      return makeRect(0, 0, 390, 844)
    })
    const headerOverlay = document.createElement('header')
    document.body.appendChild(headerOverlay)
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [headerOverlay]),
    })

    try {
      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '顶栏遮挡新建' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))

      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      expect(supportApi.createConversation.mock.calls[0][0]).not.toHaveProperty('aiDisclosureVersion')
    } finally {
      headerOverlay.remove()
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      if (origElementsFromPoint !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: origElementsFromPoint })
      } else {
        delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
      }
    }
  })

  it('reconciles unknown-outcome create timeout instead of rotating Idempotency-Key when banner scrolls offscreen (R1 P1)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(16, 120, 358, 64) : makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    supportApi.getOpenConversationContext
      .mockResolvedValueOnce({
        ticketNo: null,
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        serviceHoursText: '每日 09:00-21:00',
      })
      .mockResolvedValueOnce({
        ticketNo: null,
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        serviceHoursText: '每日 09:00-21:00',
      })
    supportApi.createConversation
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({ ticketNo: 'TK-REPLAY-1' })

    try {
      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '新建超时后滚动重试' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      const k1 = supportApi.createConversation.mock.calls[0][2]

      // Scroll offscreen -> reconcile confirms no ticket yet, prompts to view disclosure without rotating key
      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.getOpenConversationContext).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation).toHaveBeenCalledTimes(1)

      // Scroll banner back into view -> replays EXACT original Idempotency-Key K1 + 1.2
      bannerVisible = true
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation.mock.calls[1][2]).toBe(k1)
      expect(supportApi.createConversation.mock.calls[1][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '新建超时后滚动重试',
        aiDisclosureVersion: '1.2',
      })
      expect(await screen.findByTestId('ticket-detail-route')).toBeInTheDocument()
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('preserves K1 across 429 retry and AI-disabled reconcile on /support/new (R2 P1-01)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(16, 120, 358, 64) : makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      // Subcase A: Timeout -> 429 -> offscreen retry must NOT rotate to K2; visible retry replays exact K1 + 1.2
      supportApi.getOpenConversationContext.mockResolvedValue({
        ticketNo: null,
        aiEnabled: true,
        aiDisclosureVersion: '1.2',
        serviceHoursText: '每日 09:00-21:00',
      })
      supportApi.createConversation
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockRejectedValueOnce({ response: { status: 429, data: { error: { message: '请稍后再试' } } } })
        .mockResolvedValueOnce({ ticketNo: 'TK-REPLAY-429' })

      const viewA = render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '新建超时429重试' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      const k1 = supportApi.createConversation.mock.calls[0][2]

      // Retry #2 -> 429 with same K1
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation.mock.calls[1][2]).toBe(k1)

      // Banner offscreen -> MUST reconcile and block, NEVER issue K2!
      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.getOpenConversationContext).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation).toHaveBeenCalledTimes(2)

      // Banner back visible -> reconciles and replays exact K1 + 1.2
      bannerVisible = true
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(3))
      expect(supportApi.createConversation.mock.calls[2][2]).toBe(k1)
      expect(supportApi.createConversation.mock.calls[2][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '新建超时429重试',
        aiDisclosureVersion: '1.2',
      })
      viewA.unmount()

      // Subcase B: Timeout -> Reconcile finds AI disabled -> MUST replay exact K1 + 1.2 (never K2!)
      vi.clearAllMocks()
      bannerVisible = true
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: false,
          aiDisclosureVersion: null,
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.createConversation
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockResolvedValueOnce({ ticketNo: 'TK-AI-OFF-REPLAY' })

      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '新建AI关闭保键' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      const aiOffK1 = supportApi.createConversation.mock.calls[0][2]

      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation.mock.calls[1][2]).toBe(aiOffK1)
      expect(supportApi.createConversation.mock.calls[1][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '新建AI关闭保键',
        aiDisclosureVersion: '1.2',
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('retains draft and refuses to claim delivery when another client created a different conversation (R2 P1-02)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(16, 120, 358, 64) : makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      // Subcase A: Another device opened TK-OTHER with different body -> MUST keep draft, NOT navigate, NOT claim sent!
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-OTHER-DEVICE',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.getMyTicket.mockResolvedValueOnce({
        ticketNo: 'TK-OTHER-DEVICE',
        category: 'delivery',
        messages: [
          {
            id: 501,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '另一台设备发送的不同内容',
            aiDisclosureVersion: '1.2',
            attachments: [],
          },
        ],
      })
      supportApi.createConversation.mockRejectedValueOnce(new Error('network timeout'))

      const viewA = render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '本页未送达的真实草稿' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.getMyTicket).toHaveBeenCalledWith('TK-OTHER-DEVICE'))

      expect(screen.queryByTestId('ticket-detail-route')).toBeNull()
      expect(screen.getByPlaceholderText(/发生了什么/)).toHaveValue('本页未送达的真实草稿')
      expect(screen.getByTestId('support-existing-conversation-notice')).toHaveTextContent('TK-OTHER-DEVICE')
      const toastMessagesA = useAppStore.getState().toasts.map((t) => t.message)
      expect(toastMessagesA.some((m) => m.includes('已有其他进行中的售后会话'))).toBe(true)
      expect(toastMessagesA.some((m) => m.includes('上一条消息已发送'))).toBe(false)
      expect(supportApi.createConversation).toHaveBeenCalledTimes(1)
      viewA.unmount()

      // Subcase B: Server genuinely committed OUR draft in TK-MINE -> verifies via getMyTicket and navigates cleanly!
      vi.clearAllMocks()
      useAppStore.setState({ toasts: [] })
      bannerVisible = true
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-MINE-COMMITTED',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.getMyTicket.mockResolvedValueOnce({
        ticketNo: 'TK-MINE-COMMITTED',
        category: 'delivery',
        messages: [
          {
            id: 601,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '本页已送达的草稿',
            aiDisclosureVersion: '1.2',
            attachments: [],
          },
        ],
      })
      supportApi.createConversation.mockRejectedValueOnce(new Error('network timeout'))

      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '本页已送达的草稿' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      expect(await screen.findByTestId('ticket-detail-route')).toBeInTheDocument()
      expect(useAppStore.getState().toasts.some((t) => t.message === '上一条消息已发送')).toBe(true)
      expect(supportApi.createConversation).toHaveBeenCalledTimes(1)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('never misattributes another client attachment upload or latched 409 conflict as sent on /support/new (R3 P1-03)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(16, 120, 358, 64) : makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      useAppStore.setState({ toasts: [] })
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-OTHER-ATTACH',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.getMyTicket.mockResolvedValueOnce({
        ticketNo: 'TK-OTHER-ATTACH',
        category: 'delivery',
        messages: [
          {
            id: 501,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '相同正文但不同附件',
            aiDisclosureVersion: '1.2',
            attachments: [{ id: 12, mimeType: 'image/png', size: 101 }],
          },
        ],
      })
      supportApi.createConversation
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockRejectedValueOnce({
          response: { status: 409, data: { error: { details: [{ field: 'ticketNo', message: 'TK-OTHER-ATTACH' }] } } },
        })

      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '相同正文但不同附件' } })
      fireEvent.change(screen.getByTestId('support-file-input'), {
        target: { files: [new File(['local screenshot'], 'mine.png', { type: 'image/png' })] },
      })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

      // Retry #2 with same K1 hits 409 referencing TK-OTHER-ATTACH -> retains draft & latches conflict
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await screen.findByTestId('support-existing-conversation-notice')
      expect(supportApi.createConversation.mock.calls[1][2]).toBe(supportApi.createConversation.mock.calls[0][2])

      // Retry #3 offscreen -> MUST NOT claim sent or navigate even if GET would show matching body + 1 attachment
      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.getOpenConversationContext).toHaveBeenCalledTimes(2))

      expect(screen.queryByTestId('ticket-detail-route')).toBeNull()
      expect(screen.getByPlaceholderText(/发生了什么/)).toHaveValue('相同正文但不同附件')
      expect(screen.getByText('mine.png')).toBeInTheDocument()
      expect(screen.getByTestId('support-existing-conversation-notice')).toHaveTextContent('TK-OTHER-ATTACH')
      expect(useAppStore.getState().toasts.some((t) => t.message === '上一条消息已发送')).toBe(false)
      expect(supportApi.createConversation).toHaveBeenCalledTimes(2)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('checks only opening message on text-only reconcile and allows K1 replay for attachment draft discovered only via GET (R4 P1-02 / P2-01)', async () => {
    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(16, 120, 358, 64) : makeRect(16, -96, 358, 64)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      // Subcase A (R4 P1-02): Another client opened TK-OTHER with DIFFERENT first message and a LATER reply
      // matching our draft body -> MUST NOT claim sent or navigate!
      useAppStore.setState({ toasts: [] })
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-OTHER-FOLLOWUP',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.getMyTicket.mockResolvedValueOnce({
        ticketNo: 'TK-OTHER-FOLLOWUP',
        category: 'delivery',
        messages: [
          {
            id: 701,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '另一台设备的不同开场消息',
            aiDisclosureVersion: '1.2',
            attachments: [],
          },
          {
            id: 702,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '本页无附件草稿',
            aiDisclosureVersion: '1.2',
            attachments: [],
          },
        ],
      })
      supportApi.createConversation.mockRejectedValueOnce(new Error('network timeout'))

      const viewA = render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '本页无附件草稿' } })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))

      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.getMyTicket).toHaveBeenCalledWith('TK-OTHER-FOLLOWUP'))

      expect(screen.queryByTestId('ticket-detail-route')).toBeNull()
      expect(screen.getByPlaceholderText(/发生了什么/)).toHaveValue('本页无附件草稿')
      expect(screen.getByTestId('support-existing-conversation-notice')).toHaveTextContent('TK-OTHER-FOLLOWUP')
      expect(useAppStore.getState().toasts.some((t) => t.message === '上一条消息已发送')).toBe(false)
      viewA.unmount()

      // Subcase B (R4 P2-01): Attachment create actually SUCCEEDED on server (response lost) -> offscreen retry
      // discovers ticket via GET (not 409) and preserves draft -> scrolling banner back into view replays EXACT K1
      // and completes navigation cleanly!
      vi.clearAllMocks()
      useAppStore.setState({ toasts: [] })
      bannerVisible = true
      supportApi.getOpenConversationContext
        .mockResolvedValueOnce({
          ticketNo: null,
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-MINE-ATTACH',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
        .mockResolvedValueOnce({
          ticketNo: 'TK-MINE-ATTACH',
          aiEnabled: true,
          aiDisclosureVersion: '1.2',
          serviceHoursText: '每日 09:00-21:00',
        })
      supportApi.createConversation
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockResolvedValueOnce({ ticketNo: 'TK-MINE-ATTACH' })

      render(
        <MemoryRouter initialEntries={['/support/new?to=merchant&orderId=88']}>
          <Routes>
            <Route path="/support/new" element={<SupportNewPage />} />
            <Route path="/support/:ticketNo" element={<div data-testid="ticket-detail-route">DETAIL</div>} />
          </Routes>
        </MemoryRouter>,
      )

      await screen.findByTestId('cs-ai-disclosure-banner')
      fireEvent.change(screen.getByPlaceholderText(/发生了什么/), { target: { value: '带附件成功但丢响应' } })
      fireEvent.change(screen.getByTestId('support-file-input'), {
        target: { files: [new File(['png bytes'], 'proof.png', { type: 'image/png' })] },
      })
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(1))
      const k1 = supportApi.createConversation.mock.calls[0][2]

      // Offscreen retry: sees TK-MINE-ATTACH via GET -> retains draft without POSTing
      bannerVisible = false
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await screen.findByTestId('support-existing-conversation-notice')
      expect(supportApi.createConversation).toHaveBeenCalledTimes(1)
      expect(screen.getByPlaceholderText(/发生了什么/)).toHaveValue('带附件成功但丢响应')
      expect(screen.getByText('proof.png')).toBeInTheDocument()

      // Banner back visible -> replays EXACT K1 + proof.png + 1.2 against server -> 200 -> navigates cleanly!
      bannerVisible = true
      fireEvent.click(screen.getByRole('button', { name: '发送给店铺' }))
      await waitFor(() => expect(supportApi.createConversation).toHaveBeenCalledTimes(2))
      expect(supportApi.createConversation.mock.calls[1][2]).toBe(k1)
      expect(supportApi.createConversation.mock.calls[1][0]).toEqual({
        orderId: 88,
        category: 'delivery',
        body: '带附件成功但丢响应',
        aiDisclosureVersion: '1.2',
      })
      expect(await screen.findByTestId('ticket-detail-route')).toBeInTheDocument()
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })
})
