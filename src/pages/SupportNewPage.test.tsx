import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SupportNewPage from './SupportNewPage'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

const supportApi = vi.hoisted(() => ({
  createConversation: vi.fn(),
  createTicket: vi.fn(),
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
})
