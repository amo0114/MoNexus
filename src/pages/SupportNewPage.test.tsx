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
