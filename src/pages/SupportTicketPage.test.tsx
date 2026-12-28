import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import SupportTicketPage from './SupportTicketPage'
import { SupportWorkspaceContext, type SupportWorkspaceContextValue } from '../components/support/SupportWorkspaceContext'
import { pickImages } from '../components/support/ReplyComposer'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAppStore } from '../stores/appStore'
import type { RequesterTicket } from '../types/support'

const api = vi.hoisted(() => ({
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  escalateTicket: vi.fn(),
  fetchAttachment: vi.fn(),
  handoffTicket: vi.fn(),
  markTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
}))
vi.mock('../api/support', () => api)

function ticket(overrides: Partial<RequesterTicket> = {}): RequesterTicket {
  return {
    ticketNo: 'MNTK20261130-ABCDEFGHJKMN',
    channel: 'platform',
    requesterRole: 'user',
    category: 'account',
    subject: '无法修改昵称',
    status: 'waiting_requester',
    order: null,
    createdAt: '2026-11-30T01:00:00.000Z',
    lastActivityAt: '2026-11-30T02:00:00.000Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    closeReason: null,
    appealOutcome: null,
    escalatedAt: null,
    firstResponseDueAt: '2026-12-01T01:00:00.000Z',
    firstRespondedAt: null,
    merchantName: null,
    messages: [
      { id: 1, kind: 'message', author: 'requester', body: '保存失败', eventCode: null, createdAt: '2026-11-30T01:00:00.000Z', attachments: [] },
      { id: 2, kind: 'message', author: 'platform', body: '请提供截图', eventCode: null, createdAt: '2026-11-30T02:00:00.000Z', attachments: [] },
    ],
    ...overrides,
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/support/MNTK20261130-ABCDEFGHJKMN']}>
      <Routes><Route path="/support/:ticketNo" element={<SupportTicketPage />} /></Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => vi.clearAllMocks())

describe('SupportTicketPage', () => {
  it('labels staff as 平台客服 and reuses the idempotency key when a reply is retried', async () => {
    api.getMyTicket.mockResolvedValue(ticket())
    api.replyToTicket.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(ticket({ status: 'open' }))
    renderPage()
    expect(await screen.findByText('请提供截图')).toBeInTheDocument()
    expect(screen.getByText(/平台客服/)).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('回复内容'), '截图如下')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
    const [first, second] = api.replyToTicket.mock.calls
    expect(second[3]).toBe(first[3])
    await waitFor(() => expect(screen.getByTestId('support-status')).toHaveTextContent('等待平台处理'))
  })

  it('offers confirmation for a resolved ticket and hides the composer once closed', async () => {
    api.getMyTicket.mockResolvedValue(ticket({ status: 'resolved', resolvedAt: '2026-11-30T03:00:00.000Z', autoCloseAt: '2026-12-03T03:00:00.000Z' }))
    api.confirmTicket.mockResolvedValue(ticket({ status: 'closed', closeReason: 'requester_confirmed' }))
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: '问题已解决' }))
    expect(api.confirmTicket).toHaveBeenCalledWith('MNTK20261130-ABCDEFGHJKMN')
    expect(await screen.findByText(/工单已关闭/)).toBeInTheDocument()
    expect(screen.queryByLabelText('回复内容')).not.toBeInTheDocument()
  })
})

describe('SupportTicketPage: order conversations', () => {
  const future = new Date(Date.now() + 3600_000).toISOString()

  it('keeps platform involvement locked until the shop replies or its 24 hours pass', async () => {
    api.getMyTicket.mockResolvedValue(ticket({ channel: 'merchant', merchantName: '星河小店', status: 'open', firstResponseDueAt: future, messages: [] }))
    renderPage()
    expect(await screen.findByTestId('support-escalate')).toBeDisabled()
    expect(screen.getByText(/店铺尚未回复/)).toBeInTheDocument()
  })

  it('names the shop on its replies and lets the buyer escalate after a reply', async () => {
    api.getMyTicket.mockResolvedValue(ticket({
      channel: 'merchant',
      merchantName: '星河小店',
      firstResponseDueAt: future,
      firstRespondedAt: '2026-11-30T02:00:00.000Z',
      messages: [{ id: 3, kind: 'message', author: 'merchant', body: '已补发', eventCode: null, createdAt: '2026-11-30T02:00:00.000Z', attachments: [] }],
    }))
    api.escalateTicket.mockResolvedValue(ticket({ channel: 'merchant', merchantName: '星河小店', escalatedAt: '2026-11-30T03:00:00.000Z', messages: [] }))
    renderPage()
    expect(await screen.findByText(/星河小店 · 客服/)).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('support-escalate'))
    expect(api.escalateTicket).toHaveBeenCalledWith('MNTK20261130-ABCDEFGHJKMN')
    expect(await screen.findByTestId('support-escalated')).toBeInTheDocument()
  })

  it('renders 404 as non-retryable missing state and retries transient errors', async () => {
    api.getMyTicket.mockRejectedValueOnce({ response: { status: 404, data: { error: { message: '找不到该工单' } } } })
    const view = renderPage()
    expect(await screen.findByTestId('support-ticket-not-found')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-empty-support')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回我的咨询' })).toHaveAttribute('href', '/support')
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    view.unmount()

    api.getMyTicket
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(ticket({ subject: '恢复后的工单' }))
    renderPage()
    expect(await screen.findByTestId('support-ticket-error')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('恢复后的工单')).toBeInTheDocument()
  })

  it('ignores a late reply response from ticket A after navigating to ticket B without blanking B to skeleton', async () => {
    let resolveReplyA!: (value: RequesterTicket) => void
    api.getMyTicket.mockImplementation(async (no: string) =>
      no === 'T-A'
        ? ticket({ ticketNo: 'T-A', subject: '工单A标题' })
        : ticket({ ticketNo: 'T-B', subject: '工单B标题' }),
    )
    api.replyToTicket.mockReturnValueOnce(new Promise<RequesterTicket>((resolve) => { resolveReplyA = resolve }))

    render(
      <MemoryRouter initialEntries={['/support/T-A']}>
        <Link to="/support/T-B">切换到B</Link>
        <Routes><Route path="/support/:ticketNo" element={<SupportTicketPage />} /></Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('工单A标题')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('回复内容'), '给A的回复')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByRole('link', { name: '切换到B' }))
    expect(await screen.findByText('工单B标题')).toBeInTheDocument()

    await act(async () => {
      resolveReplyA(ticket({ ticketNo: 'T-A', subject: '工单A标题' }))
    })
    expect(screen.getByText('工单B标题')).toBeInTheDocument()
    expect(screen.queryByTestId('support-ticket-skeleton')).toBeNull()
  })

  it('ignores an earlier visit reply on A->B->A without overwriting reopened A or resetting A2 idempotency key', async () => {
    let resolveOldReplyA!: (value: RequesterTicket) => void
    let aLoads = 0
    api.getMyTicket.mockImplementation(async (no: string) => {
      if (no === 'T-A') {
        aLoads += 1
        return ticket({
          ticketNo: 'T-A',
          subject: aLoads === 1 ? '旧工单A快照' : '重开后的新A快照',
        })
      }
      return ticket({ ticketNo: 'T-B', subject: '工单B标题' })
    })
    api.replyToTicket
      .mockReturnValueOnce(new Promise<RequesterTicket>((resolve) => { resolveOldReplyA = resolve }))
      .mockRejectedValueOnce(new Error('unknown network error'))
      .mockResolvedValueOnce(ticket({ ticketNo: 'T-A', subject: '新回复已送达' }))

    render(
      <MemoryRouter initialEntries={['/support/T-A']}>
        <Link to="/support/T-A">回到A</Link>
        <Link to="/support/T-B">切换到B</Link>
        <Routes><Route path="/support/:ticketNo" element={<SupportTicketPage />} /></Routes>
      </MemoryRouter>,
    )

    // Visit 1 on A: send reply 1 (pending)
    expect(await screen.findByText('旧工单A快照')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('回复内容'), '旧回复')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

    // Navigate A -> B -> A
    await userEvent.click(screen.getByRole('link', { name: '切换到B' }))
    expect(await screen.findByText('工单B标题')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: '回到A' }))
    expect(await screen.findByText('重开后的新A快照')).toBeInTheDocument()

    // Visit 2 on A: send new reply 2 which fails transiently
    await userEvent.type(screen.getByLabelText('回复内容'), '新回复内容')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
    const visit2FirstKey = api.replyToTicket.mock.calls[1][3]

    // Now the stale Visit 1 reply settles -> must NOT clobber Visit 2 snapshot or reset Visit 2 intent key
    await act(async () => {
      resolveOldReplyA(ticket({ ticketNo: 'T-A', subject: '旧工单A快照' }))
    })
    expect(screen.getByText('重开后的新A快照')).toBeInTheDocument()

    // Retry Visit 2 reply -> MUST reuse the exact same idempotency key
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(3))
    expect(api.replyToTicket.mock.calls[2][3]).toBe(visit2FirstKey)
    expect(await screen.findByText('新回复已送达')).toBeInTheDocument()
  })

  it('lands synchronously at bottom of the ticket thread on open and yields when user scrolls up', async () => {
    const scrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    let mockScrollHeight = 1200
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => mockScrollHeight })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 400 })
    try {
      const longMessages = Array.from({ length: 12 }, (_, idx) => ({
        id: idx + 1,
        kind: 'message' as const,
        author: idx % 2 === 0 ? ('requester' as const) : ('merchant' as const),
        body: `工单历史消息-${idx + 1}`,
        eventCode: null,
        createdAt: `2026-11-30T01:${String(idx).padStart(2, '0')}:00.000Z`,
        attachments: [],
      }))
      api.getMyTicket.mockResolvedValue(ticket({ channel: 'merchant', merchantName: '星河小店', messages: longMessages }))
      renderPage()

      const listEl = await screen.findByTestId('support-message-list')
      expect(listEl.scrollTop).toBe(1200)

      // User scrolls up to inspect older messages -> sending a reply re-anchors to bottom.
      listEl.scrollTop = 40
      listEl.dispatchEvent(new Event('scroll'))
      expect(listEl.scrollTop).toBe(40)

      mockScrollHeight = 1400
      api.replyToTicket.mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          messages: [
            ...longMessages,
            {
              id: 13,
              kind: 'message',
              author: 'requester',
              body: '最新补充回复',
              eventCode: null,
              createdAt: '2026-11-30T01:30:00.000Z',
              attachments: [],
            },
          ],
        }),
      )
      await userEvent.type(screen.getByLabelText('回复内容'), '最新补充回复')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(listEl.scrollTop).toBe(1400))
    } finally {
      if (scrollHeightDesc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDesc)
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDesc)
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })

  it('renders strictly ONE 商家已读 watermark on merchant order tickets, advances via cs.buyer incremental sync, and never shows it on platform tickets or unread labels', async () => {
    const baseMsgs: RequesterTicket['messages'] = [
      { id: 10, kind: 'message', author: 'requester', senderType: 'human', body: '第一条买家消息', eventCode: null, createdAt: '2026-12-24T01:00:00.000Z', attachments: [] },
      { id: 11, kind: 'message', author: 'requester', senderType: 'human', body: '第二条买家消息', eventCode: null, createdAt: '2026-12-24T01:01:00.000Z', attachments: [] },
      { id: 12, kind: 'message', author: 'requester', senderType: 'human', body: '第三条最新买家消息', eventCode: null, createdAt: '2026-12-24T01:02:00.000Z', attachments: [] },
    ]
    api.getMyTicket
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          peerReadReceipt: { lastReadMessageId: 10 },
          messages: baseMsgs,
        }),
      )
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          peerReadReceipt: { lastReadMessageId: 11 },
          messages: [], // incremental ?afterMessageId=12 response with 0 new messages
        }),
      )
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          peerReadReceipt: null, // kill-switch turned off
          messages: [],
        }),
      )

    const view = renderPage()
    await screen.findByText('第三条最新买家消息')

    // Initially watermark is strictly on message #10 (never #11 or #12, never 未读 / ✓✓)
    const msgItems1 = screen.getAllByTestId('support-message')
    expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
    expect(within(msgItems1[0]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
    expect(within(msgItems1[1]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
    expect(within(msgItems1[2]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
    expect(screen.queryByText(/未读|✓✓/)).toBeNull()

    // cs.buyer incremental sync advances watermark from #10 -> #11 without new messages
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      const msgItems2 = screen.getAllByTestId('support-message')
      expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
      expect(within(msgItems2[0]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
      expect(within(msgItems2[1]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
      expect(within(msgItems2[2]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
    })

    // Kill-switch off (`peerReadReceipt: null`) immediately hides watermark
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      expect(screen.queryByTestId('cs-read-receipt-watermark')).toBeNull()
    })
    view.unmount()

    // Platform ticket NEVER renders 商家已读 even if response unexpectedly carried peerReadReceipt
    api.getMyTicket.mockResolvedValueOnce(
      ticket({
        channel: 'platform',
        merchantName: null,
        peerReadReceipt: { lastReadMessageId: 10 },
        messages: [baseMsgs[0]],
      }),
    )
    renderPage()
    await screen.findByText('第一条买家消息')
    expect(screen.queryByTestId('cs-read-receipt-watermark')).toBeNull()
  })

  it('never rolls back 商家已读 watermark (#202 -> #201) when a late earlier-started reply resolves after a newer cs.buyer receipt sync', async () => {
    const msg201: RequesterTicket['messages'][number] = {
      id: 201,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '首条售后消息201',
      eventCode: null,
      createdAt: '2026-12-24T01:00:00.000Z',
      attachments: [],
    }
    const msg202: RequesterTicket['messages'][number] = {
      id: 202,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '买家追问202',
      eventCode: null,
      createdAt: '2026-12-24T01:02:00.000Z',
      attachments: [],
    }

    let resolveLateReply!: (value: RequesterTicket) => void
    api.getMyTicket
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:00:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [msg201],
        }),
      )
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:02:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:02:00.000Z',
          peerReadReceipt: { lastReadMessageId: 202 },
          messages: [msg202],
        }),
      )
    api.replyToTicket.mockReturnValueOnce(
      new Promise<RequesterTicket>((resolve) => { resolveLateReply = resolve }),
    )

    renderPage()
    await screen.findByText('首条售后消息201')

    // Start buyer reply (in flight); before it settles, cs.buyer sync delivers #202 + watermark #202.
    await userEvent.type(screen.getByLabelText('回复内容'), '买家追问202')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await within(screen.getByTestId('support-message-list')).findByText('买家追问202')
    await waitFor(() => {
      const items = screen.getAllByTestId('support-message')
      expect(within(items[0]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
      expect(within(items[1]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
    })

    // Now the earlier-started POST reply settles with stale peerReadReceipt #201 -> MUST keep watermark at #202!
    await act(async () => {
      resolveLateReply(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:02:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:02:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [msg201, msg202],
        }),
      )
    })
    const finalItems = screen.getAllByTestId('support-message')
    expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
    expect(within(finalItems[0]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
    expect(within(finalItems[1]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
  })

  it('P1-03: applies a fresher reply snapshot (reopened status, new message, kill-switch off) even when a later-started stale incremental GET resolved first', async () => {
    const msg201: RequesterTicket['messages'][number] = {
      id: 201,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '原始售后提问201',
      eventCode: null,
      createdAt: '2026-12-24T01:00:00.000Z',
      attachments: [],
    }
    const msg202: RequesterTicket['messages'][number] = {
      id: 202,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '重开工单的新回复202',
      eventCode: null,
      createdAt: '2026-12-24T01:05:00.000Z',
      attachments: [],
    }

    let resolveReply!: (value: RequesterTicket) => void
    api.getMyTicket
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          status: 'resolved',
          resolvedAt: '2026-12-24T01:00:00.000Z',
          lastActivityAt: '2026-12-24T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:00:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [msg201],
        }),
      )
      .mockResolvedValueOnce(
        // Incremental GET starts AFTER reply(), resolves BEFORE reply() with pre-reply resolved state + old receipt
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          status: 'resolved',
          resolvedAt: '2026-12-24T01:00:00.000Z',
          lastActivityAt: '2026-12-24T01:00:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:00:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [],
        }),
      )
    api.replyToTicket.mockReturnValueOnce(
      new Promise<RequesterTicket>((resolve) => { resolveReply = resolve }),
    )

    renderPage()
    await screen.findByText('原始售后提问201')
    expect(screen.getByRole('button', { name: '问题已解决' })).toBeInTheDocument()
    expect(screen.getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')

    // 1. Start buyer reply on resolved ticket
    await userEvent.type(screen.getByLabelText('回复内容'), '重开工单的新回复202')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

    // 2. Later-started incremental GET returns first with stale pre-reply `resolved` + watermark #201
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))

    // 3. Reply resolves with strictly newer message #202, newer activity time, status='open', peerReadReceipt=null
    await act(async () => {
      resolveReply(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          status: 'open',
          resolvedAt: null,
          lastActivityAt: '2026-12-24T01:05:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:05:00.000Z',
          peerReadReceipt: null,
          messages: [msg201, msg202],
        }),
      )
    })

    // Fresh reply state MUST win: #202 visible, resolved button gone, kill-switch-off watermark hidden
    expect(within(screen.getByTestId('support-message-list')).getByText('重开工单的新回复202')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '问题已解决' })).toBeNull()
    expect(screen.queryByTestId('cs-read-receipt-watermark')).toBeNull()
  })

  it('P1-04: preserves reply message #203 and watermark #202 when reply and an earlier empty incremental GET settle in the same React batch', async () => {
    const msg201: RequesterTicket['messages'][number] = {
      id: 201,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '批次消息201',
      eventCode: null,
      createdAt: '2026-12-24T01:00:00.000Z',
      attachments: [],
    }
    const msg202: RequesterTicket['messages'][number] = {
      id: 202,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '批次消息202',
      eventCode: null,
      createdAt: '2026-12-24T01:01:00.000Z',
      attachments: [],
    }
    const msg203: RequesterTicket['messages'][number] = {
      id: 203,
      kind: 'message',
      author: 'requester',
      senderType: 'human',
      body: '同批次新回复203',
      eventCode: null,
      createdAt: '2026-12-24T01:02:00.000Z',
      attachments: [],
    }

    let resolveIncrementalGet!: (value: RequesterTicket) => void
    let resolveReply!: (value: RequesterTicket) => void

    api.getMyTicket
      .mockResolvedValueOnce(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:01:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:01:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [msg201, msg202],
        }),
      )
      .mockReturnValueOnce(
        new Promise<RequesterTicket>((resolve) => { resolveIncrementalGet = resolve }),
      )
    api.replyToTicket.mockReturnValueOnce(
      new Promise<RequesterTicket>((resolve) => { resolveReply = resolve }),
    )

    renderPage()
    await screen.findByText('批次消息202')

    // 1. Start incremental GET first (stays pending)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))

    // 2. Start reply second (stays pending)
    await userEvent.type(screen.getByLabelText('回复内容'), '同批次新回复203')
    await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

    // 3. Resolve reply (#203 + watermark #202) AND earlier empty incremental GET (watermark #201) in ONE React batch!
    await act(async () => {
      resolveReply(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:02:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:02:00.000Z',
          peerReadReceipt: { lastReadMessageId: 202 },
          messages: [msg201, msg202, msg203],
        }),
      )
      resolveIncrementalGet(
        ticket({
          channel: 'merchant',
          merchantName: '星河小店',
          lastActivityAt: '2026-12-24T01:01:00.000Z',
          lastVisibleActivityAt: '2026-12-24T01:01:00.000Z',
          peerReadReceipt: { lastReadMessageId: 201 },
          messages: [],
        }),
      )
    })

    // All 3 messages MUST survive and watermark MUST stay at #202 (index 1), never reverting to #201 (index 0)
    const finalItems = screen.getAllByTestId('support-message')
    expect(finalItems).toHaveLength(3)
    expect(within(finalItems[2]).getByText('同批次新回复203')).toBeInTheDocument()
    expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
    expect(within(finalItems[0]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
    expect(within(finalItems[1]).getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
    expect(within(finalItems[2]).queryByTestId('cs-read-receipt-watermark')).toBeNull()
  })
})

describe('pickImages', () => {
  const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'image/png' })
  const list = (...files: File[]) => files as unknown as FileList

  it('accepts up to three small images and rejects other types, oversize files and a fourth image', () => {
    expect(pickImages([], list(png('a.png'), png('b.png'))).error).toBeNull()
    expect(pickImages([], list(new File(['x'], 'a.gif', { type: 'image/gif' }))).error).toMatch(/仅支持/)
    expect(pickImages([], list(png('big.png', 5 * 1024 * 1024 + 1))).error).toMatch(/5MB/)
    expect(pickImages([png('1'), png('2'), png('3')], list(png('4'))).error).toMatch(/最多 3 张/)
  })
})

describe('SupportTicketPage AI disclosure 2D viewport gate', () => {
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

  function aiMerchantTicket(overrides: Partial<RequesterTicket> = {}): RequesterTicket {
    return ticket({
      channel: 'merchant',
      merchantName: '星河小店',
      status: 'open',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-21:00',
      ...overrides,
    })
  }

  function makeDesktopWorkspaceValue(): SupportWorkspaceContextValue {
    let seq = 0
    return {
      inDesktopWorkspace: true,
      isWideDesktop: true,
      activeRoutePath: '/support/MNTK20261130-ABCDEFGHJKMN',
      workspaceRevocation: null,
      inboxRecoverySeq: 0,
      activeRowWatermark: null,
      previewOverlays: {},
      allocateSyncSeq: () => ++seq,
      notifyActiveRowObserved: () => {},
      publishThreadProjection: () => {},
      clearThreadProjection: () => {},
      isWorkspaceRevokedForSession: () => false,
      notifyThreadMutated: () => {},
      notifyThreadAccessRevoked: () => {},
      notifyThreadAuthorized: () => {},
      isRoutePathRevoked: () => false,
      notifyInboxAccessRevoked: () => {},
      notifyInboxRecovered: () => {},
      retryWorkspaceInbox: () => {},
    }
  }

  it('submits aiDisclosureVersion="1.2" when the disclosure banner visibly intersects visualViewport', async () => {
    const t = aiMerchantTicket()
    api.getMyTicket.mockResolvedValue(t)
    api.replyToTicket.mockResolvedValue(t)

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return makeRect(12, 76, 366, 56)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')
      await userEvent.type(screen.getByLabelText('回复内容'), '告知条可见时发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))

      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket).toHaveBeenCalledWith(
        t.ticketNo,
        '告知条可见时发送',
        [],
        expect.any(String),
        { aiDisclosureVersion: '1.2' },
      )
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('omits aiDisclosureVersion when the disclosure banner is scrolled vertically offscreen or horizontally outside visualViewport', async () => {
    const t = aiMerchantTicket()
    api.getMyTicket.mockResolvedValue(t)
    api.replyToTicket.mockResolvedValue(t)

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const vvDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })

    let bannerRect = makeRect(12, -100, 366, 60)
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerRect
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      // 1. Vertically offscreen above viewport -> omit aiDisclosureVersion
      await userEvent.type(screen.getByLabelText('回复内容'), '垂直离屏发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket.mock.calls[0]).toHaveLength(4)

      // 2. Vertically inside [76, 136], but visualViewport panned horizontally past banner right edge -> omit aiDisclosureVersion
      bannerRect = makeRect(12, 76, 366, 60)
      const fakeVv = new EventTarget() as EventTarget & {
        offsetLeft: number
        offsetTop: number
        width: number
        height: number
        scale: number
      }
      fakeVv.offsetLeft = 400
      fakeVv.offsetTop = 0
      fakeVv.width = 200
      fakeVv.height = 400
      fakeVv.scale = 2
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

      await userEvent.type(screen.getByLabelText('回复内容'), '水平平移离屏发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1]).toHaveLength(4)

      // 3. Zero-dimension banner under real layout -> omit aiDisclosureVersion
      if (vvDesc) Object.defineProperty(window, 'visualViewport', vvDesc)
      else delete (window as { visualViewport?: VisualViewport }).visualViewport
      bannerRect = makeRect(12, 76, 366, 0)

      await userEvent.type(screen.getByLabelText('回复内容'), '零高度裁剪发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(3))
      expect(api.replyToTicket.mock.calls[2]).toHaveLength(4)

      // 4. Banner becomes visible again -> live send-time check re-enables aiDisclosureVersion="1.2"
      bannerRect = makeRect(12, 76, 366, 60)
      await userEvent.type(screen.getByLabelText('回复内容'), '恢复可见后发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(4))
      expect(api.replyToTicket.mock.calls[3][4]).toEqual({ aiDisclosureVersion: '1.2' })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      if (vvDesc) Object.defineProperty(window, 'visualViewport', vvDesc)
      else delete (window as { visualViewport?: VisualViewport }).visualViewport
    }
  })

  it('enforces ancestor clipping and CSS-visibility gates inside desktop workspace mode (inDesktopWorkspace=true)', async () => {
    const t = aiMerchantTicket()
    api.getMyTicket.mockResolvedValue(t)
    api.replyToTicket.mockResolvedValue(t)

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })

    let clipBannerOutsideColumn = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === document.documentElement) {
        return makeRect(0, 0, 1280, 800)
      }
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        // Banner lies above the clipped center-column top when clipBannerOutsideColumn=true
        return clipBannerOutsideColumn ? makeRect(320, 40, 640, 48) : makeRect(320, 160, 640, 48)
      }
      if (this.className && typeof this.className === 'string' && this.className.includes('overflow-y-auto')) {
        return makeRect(300, 120, 680, 640)
      }
      return makeRect(0, 0, 1280, 800)
    })

    const origGetComputedStyle = window.getComputedStyle
    const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      if (pseudo) {
        return { content: 'none' } as unknown as CSSStyleDeclaration
      }
      const base = origGetComputedStyle.call(window, el)
      if (el instanceof HTMLElement && el.className.includes('overflow-y-auto')) {
        return new Proxy(base, {
          get(target, prop, receiver) {
            if (prop === 'overflowY') return 'auto'
            return Reflect.get(target, prop, receiver)
          },
        })
      }
      return base
    })

    try {
      render(
        <SupportWorkspaceContext.Provider value={makeDesktopWorkspaceValue()}>
          <MemoryRouter initialEntries={['/support/MNTK20261130-ABCDEFGHJKMN']}>
            <Routes><Route path="/support/:ticketNo" element={<SupportTicketPage />} /></Routes>
          </MemoryRouter>
        </SupportWorkspaceContext.Provider>,
      )

      const banner = await screen.findByTestId('cs-ai-disclosure-banner')

      // 1. Clipped outside the scrollable desktop workspace center column -> omit aiDisclosureVersion
      await userEvent.type(screen.getByLabelText('回复内容'), '桌面工作区裁剪离屏')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket.mock.calls[0]).toHaveLength(4)

      // 2. Inside column bounds but CSS-hidden (`display: none`) -> omit aiDisclosureVersion
      clipBannerOutsideColumn = false
      banner.style.display = 'none'
      await userEvent.type(screen.getByLabelText('回复内容'), '桌面工作区CSS隐藏')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1]).toHaveLength(4)

      // 3. Restored visible inside column bounds -> submits aiDisclosureVersion="1.2"
      banner.style.display = ''
      await userEvent.type(screen.getByLabelText('回复内容'), '桌面工作区真实可见')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(3))
      expect(api.replyToTicket.mock.calls[2][4]).toEqual({ aiDisclosureVersion: '1.2' })
    } finally {
      styleSpy.mockRestore()
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('omits aiDisclosureVersion when the tab visibilityState is hidden', async () => {
    const t = aiMerchantTicket()
    api.getMyTicket.mockResolvedValue(t)
    api.replyToTicket.mockResolvedValue(t)
    const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')

    try {
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')
      await userEvent.type(screen.getByLabelText('回复内容'), '后台标签页发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket.mock.calls[0]).toHaveLength(4)
    } finally {
      visSpy.mockRestore()
    }
  })

  it('omits aiDisclosureVersion when banner is occluded by a top-layer element or active modal (R1 P1)', async () => {
    const t = aiMerchantTicket()
    api.getMyTicket.mockResolvedValue(t)
    api.replyToTicket.mockResolvedValue(t)

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    const origElementsFromPoint = (document as { elementsFromPoint?: unknown }).elementsFromPoint
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return makeRect(12, 16, 366, 48)
      }
      return makeRect(0, 0, 390, 844)
    })
    const occluder = document.createElement('header')
    document.body.appendChild(occluder)

    try {
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      // 1. Covered by top-layer fixed header -> omit aiDisclosureVersion
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: vi.fn(() => [occluder]),
      })
      await userEvent.type(screen.getByLabelText('回复内容'), '顶栏遮挡发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket.mock.calls[0]).toHaveLength(4)

      // 2. Unoccluded by elementsFromPoint, but modalDepth > 0 -> omit aiDisclosureVersion
      const banner = screen.getByTestId('cs-ai-disclosure-banner')
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: vi.fn(() => [banner]),
      })
      act(() => {
        useAppStore.setState({ modalDepth: 1 })
      })
      await userEvent.type(screen.getByLabelText('回复内容'), '弹窗遮挡发送')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1]).toHaveLength(4)
    } finally {
      act(() => {
        useAppStore.setState({ modalDepth: 0 })
      })
      occluder.remove()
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

  it('reconciles unknown-outcome timeout instead of rotating Idempotency-Key when disclosure visibility flips (R1 P1)', async () => {
    const t = aiMerchantTicket({
      messages: [
        { id: 10, kind: 'message', author: 'requester', senderType: 'human', body: '初始消息', eventCode: null, createdAt: '2026-12-24T01:00:00.000Z', attachments: [] },
      ],
    })
    const committedTicket = aiMerchantTicket({
      messages: [
        ...t.messages,
        { id: 11, kind: 'message', author: 'requester', senderType: 'human', body: '超时重试正文', eventCode: null, aiDisclosureVersion: '1.2', createdAt: '2026-12-24T01:01:00.000Z', attachments: [] },
      ],
    })

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(12, 76, 366, 56) : makeRect(12, -100, 366, 56)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      // Subcase A: Timeout after server already committed with 1.2 -> scroll offscreen -> retry MUST reconcile & emit ZERO duplicate POST!
      api.getMyTicket.mockResolvedValueOnce(t).mockResolvedValueOnce(committedTicket)
      api.replyToTicket.mockRejectedValueOnce(new Error('network timeout'))
      const viewA = renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      await userEvent.type(screen.getByLabelText('回复内容'), '超时重试正文')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      expect(api.replyToTicket.mock.calls[0][4]).toEqual({ aiDisclosureVersion: '1.2' })

      // Banner scrolls offscreen before retry
      bannerVisible = false
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket).toHaveBeenCalledTimes(1) // ZERO duplicate POST!
      expect(screen.getByLabelText('回复内容')).toHaveValue('')
      viewA.unmount()

      // Subcase B: Timeout before server commit -> scroll offscreen -> reconcile blocks duplicate POST; scroll banner back in -> replays EXACT K1 + 1.2!
      vi.clearAllMocks()
      bannerVisible = true
      api.getMyTicket.mockResolvedValue(t)
      api.replyToTicket.mockRejectedValueOnce(new Error('network timeout')).mockResolvedValueOnce(committedTicket)
      const viewB = renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      await userEvent.type(screen.getByLabelText('回复内容'), '超时未落库正文')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      const k1 = api.replyToTicket.mock.calls[0][3]

      bannerVisible = false
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket).toHaveBeenCalledTimes(1) // Blocked while banner offscreen

      bannerVisible = true
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1][3]).toBe(k1)
      expect(api.replyToTicket.mock.calls[1][4]).toEqual({ aiDisclosureVersion: '1.2' })
      viewB.unmount()

      // Subcase C: Timeout when originally offscreen (human-only, omitted) -> scroll banner in -> replays EXACT K1 with omitted version!
      vi.clearAllMocks()
      bannerVisible = false
      api.getMyTicket.mockResolvedValue(t)
      api.replyToTicket.mockRejectedValueOnce(new Error('network timeout')).mockResolvedValueOnce(t)
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      await userEvent.type(screen.getByLabelText('回复内容'), '人工路径超时重试')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      const humanK1 = api.replyToTicket.mock.calls[0][3]
      expect(api.replyToTicket.mock.calls[0]).toHaveLength(4)

      bannerVisible = true
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1][3]).toBe(humanK1)
      expect(api.replyToTicket.mock.calls[1]).toHaveLength(4)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('preserves K1 across non-fatal 429 retry and when AI turns off during reconciliation (R2 P1-01)', async () => {
    const t = aiMerchantTicket({
      messages: [
        { id: 10, kind: 'message', author: 'requester', senderType: 'human', body: '初始消息', eventCode: null, createdAt: '2026-12-24T01:00:00.000Z', attachments: [] },
      ],
    })
    const aiOffTicket = aiMerchantTicket({
      aiEnabled: false,
      aiDisclosureVersion: null,
      messages: t.messages,
    })
    const committedTicket = aiMerchantTicket({
      aiEnabled: false,
      aiDisclosureVersion: null,
      messages: [
        ...t.messages,
        { id: 11, kind: 'message', author: 'requester', senderType: 'human', body: '防换键正文', eventCode: null, aiDisclosureVersion: '1.2', createdAt: '2026-12-24T01:01:00.000Z', attachments: [] },
      ],
    })

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(12, 76, 366, 56) : makeRect(12, -100, 366, 56)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      // Case 1: Timeout (K1, 1.2) -> Retry 429 (K1, 1.2) -> Banner scrolls offscreen -> MUST NOT rotate to K2;
      // scrolling banner back in reconciles then replays exact K1 + 1.2.
      api.getMyTicket.mockResolvedValue(t)
      api.replyToTicket
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockRejectedValueOnce({ response: { status: 429, data: { error: { message: '请求过于频繁' } } } })
        .mockResolvedValueOnce(committedTicket)

      const view1 = renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')
      await userEvent.type(screen.getByLabelText('回复内容'), '防换键正文')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      const k1 = api.replyToTicket.mock.calls[0][3]
      expect(api.replyToTicket.mock.calls[0][4]).toEqual({ aiDisclosureVersion: '1.2' })

      // Retry #2 while visible -> server rejects with 429 using same K1 + 1.2
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1][3]).toBe(k1)
      expect(api.replyToTicket.mock.calls[1][4]).toEqual({ aiDisclosureVersion: '1.2' })

      // Banner scrolls offscreen -> MUST NOT drop K1 or issue a new K2 POST!
      bannerVisible = false
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket).toHaveBeenCalledTimes(2)

      // Banner back in view -> reconciles then replays exact K1 + 1.2
      bannerVisible = true
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(3))
      expect(api.replyToTicket.mock.calls[2][3]).toBe(k1)
      expect(api.replyToTicket.mock.calls[2][4]).toEqual({ aiDisclosureVersion: '1.2' })
      view1.unmount()

      // Case 2: Timeout (K1, 1.2) -> Reconcile finds AI disabled while original K1 is still in-flight (not in GET yet)
      // -> MUST replay exact K1 + 1.2 (NEVER rotate to K2!) so delayed commit deduplicates cleanly.
      vi.clearAllMocks()
      bannerVisible = true
      api.getMyTicket.mockResolvedValueOnce(t).mockResolvedValueOnce(aiOffTicket)
      api.replyToTicket
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockResolvedValueOnce(committedTicket)

      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')
      await userEvent.type(screen.getByLabelText('回复内容'), 'AI关闭保键重试')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))
      const aiOffK1 = api.replyToTicket.mock.calls[0][3]

      bannerVisible = false
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket.mock.calls[1][3]).toBe(aiOffK1)
      expect(api.replyToTicket.mock.calls[1][4]).toEqual({ aiDisclosureVersion: '1.2' })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })

  it('never misattributes another client attachment upload as sent during offscreen reconcile (R3 P1-03)', async () => {
    const t = aiMerchantTicket({
      messages: [
        { id: 10, kind: 'message', author: 'requester', senderType: 'human', body: '初始消息', eventCode: null, createdAt: '2026-12-24T01:00:00.000Z', attachments: [] },
      ],
    })
    const otherDeviceAttachTicket = aiMerchantTicket({
      messages: [
        ...t.messages,
        {
          id: 11,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '相同正文附件测试',
          eventCode: null,
          aiDisclosureVersion: '1.2',
          createdAt: '2026-12-24T01:01:00.000Z',
          attachments: [{ id: 122, mimeType: 'image/png', size: 101 }],
        },
      ],
    })

    const origInnerHeight = window.innerHeight
    const origInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    let bannerVisible = true
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'cs-ai-disclosure-banner') {
        return bannerVisible ? makeRect(12, 76, 366, 56) : makeRect(12, -100, 366, 56)
      }
      return makeRect(0, 0, 390, 844)
    })

    try {
      useAppStore.setState({ toasts: [] })
      api.fetchAttachment.mockReturnValue(new Promise(() => {}))
      api.getMyTicket.mockResolvedValueOnce(t).mockResolvedValueOnce(otherDeviceAttachTicket)
      api.replyToTicket.mockRejectedValueOnce(new Error('network timeout'))
      renderPage()
      await screen.findByTestId('cs-ai-disclosure-banner')

      await userEvent.upload(
        screen.getByTestId('support-file-input'),
        new File(['my screenshot'], 'mine.png', { type: 'image/png' }),
      )
      await userEvent.type(screen.getByLabelText('回复内容'), '相同正文附件测试')
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(1))

      // Scroll offscreen -> reconcile sees another message with identical text + 1 attachment -> MUST NOT claim sent or drop draft!
      bannerVisible = false
      await userEvent.click(screen.getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(api.getMyTicket).toHaveBeenCalledTimes(2))
      expect(api.replyToTicket).toHaveBeenCalledTimes(1)
      expect(screen.getByLabelText('回复内容')).toHaveValue('相同正文附件测试')
      expect(screen.getByText('mine.png')).toBeInTheDocument()
      expect(useAppStore.getState().toasts.some((toast) => toast.message === '上一条回复已发送')).toBe(false)
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
    }
  })
})
