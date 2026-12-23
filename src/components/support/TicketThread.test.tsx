import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import AiDisclosureBanner from './AiDisclosureBanner'
import TicketThread, { adminThread, memberThread, requesterThread } from './TicketThread'

describe('TicketThread & AiDisclosureBanner shared chat UX', () => {
  it('renders requester buyer messages with primary tokens, sr-only self attribution, and 5-min/cross-day dividers', () => {
    const onRequestHuman = vi.fn()
    const items = requesterThread(
      [
        {
          id: 1,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '跨日前一条',
          eventCode: null,
          createdAt: '2026-12-22T15:59:00.000Z',
          attachments: [],
        },
        {
          id: 2,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '跨日后两分钟',
          eventCode: null,
          createdAt: '2026-12-22T16:01:00.000Z',
          attachments: [],
        },
        {
          id: 3,
          kind: 'message',
          author: 'merchant',
          senderType: 'ai',
          body: 'AI 自动回复内容',
          eventCode: null,
          createdAt: '2026-12-22T16:03:00.000Z',
          attachments: [],
        },
      ],
      '星河小店',
    )

    render(
      <TicketThread
        items={items}
        scope="requester"
        ticketNo="MNTK-1"
        showAiHandoff
        onRequestHuman={onRequestHuman}
      />,
    )

    // Cross-day messages get two dividers; 3rd message within 2 min of 2nd merges into 2nd divider.
    const dividers = screen.getAllByTestId('chat-time-divider')
    expect(dividers).toHaveLength(2)

    const messages = screen.getAllByTestId('support-message')
    expect(messages).toHaveLength(3)

    // Buyer bubble uses AA-verified chat primary tokens and hides visual "我 ·".
    const buyerBubble = screen.getByText('跨日前一条')
    expect(buyerBubble.className).toContain('bg-[var(--color-chat-mine-bg)]')
    expect(buyerBubble.className).toContain('text-[var(--color-chat-mine-text)]')
    expect(messages[0].querySelector('.sr-only')?.textContent).toContain('我发送于')
    expect(messages[0].textContent).not.toContain('我 ·')

    // Merchant AI reply retains AI badge, author label, and handoff button.
    expect(screen.getByTestId('ai-sender-badge')).toBeInTheDocument()
    expect(screen.getByText('星河小店 · AI 客服')).toBeInTheDocument()
    expect(screen.getByTestId('ai-reply-handoff-button')).toBeInTheDocument()
  })

  it('preserves colleague/AI/internal-note author labels in memberThread and adminThread', () => {
    const memberItems = memberThread([
      {
        id: 10,
        kind: 'message',
        author: 'merchant',
        authorName: '客服小李',
        senderType: 'human',
        visibility: 'public',
        body: '已处理完成',
        eventCode: null,
        createdAt: '2026-12-23T02:00:00.000Z',
        attachments: [],
      },
      {
        id: 11,
        kind: 'message',
        author: 'merchant',
        authorName: '客服小李',
        senderType: 'human',
        visibility: 'merchant_internal',
        body: '店内内部交接备注',
        eventCode: null,
        createdAt: '2026-12-23T02:01:00.000Z',
        attachments: [],
      },
    ])

    const { rerender } = render(
      <TicketThread items={memberItems} scope="requester" ticketNo="MNTK-2" />,
    )

    expect(screen.getAllByText('客服小李')).toHaveLength(2)
    expect(screen.getByText(/店内备注/)).toBeInTheDocument()
    expect(screen.getByText('已处理完成').className).toContain('bg-[var(--color-chat-mine-bg)]')

    const adminItems = adminThread([
      {
        id: 20,
        kind: 'message',
        authorRole: 'admin',
        author: { id: 1, email: 'admin@test.local', nickname: '值班管理' },
        senderType: 'human',
        visibility: 'internal',
        body: '平台核查记录',
        eventCode: null,
        createdAt: '2026-12-23T03:00:00.000Z',
        attachments: [],
      },
    ])

    rerender(<TicketThread items={adminItems} scope="admin" ticketNo="MNTK-2" />)
    expect(screen.getByText(/平台内部备注/)).toBeInTheDocument()
    expect(screen.getByText('管理员 · 值班管理')).toBeInTheDocument()
  })

  it('keeps privacy policy link whitespace-nowrap and removes redundant handoff text in AiDisclosureBanner', () => {
    const { rerender } = render(
      <MemoryRouter>
        <AiDisclosureBanner aiEnabled aiDisclosureVersion="1.2" compact />
      </MemoryRouter>,
    )

    const compactBanner = screen.getByTestId('cs-ai-disclosure-banner')
    const compactLink = screen.getByRole('link', { name: /隐私政策/ })
    expect(compactLink.className).toContain('whitespace-nowrap')
    expect(compactLink.className).toContain('text-[var(--color-chat-action)]')
    expect(compactLink.className).not.toContain('hover:opacity-')
    expect(compactLink).toHaveTextContent('《隐私政策》v1.2')
    expect(compactLink).toHaveAttribute('href', '/privacy?version=1.2')
    expect(compactBanner.textContent).not.toContain('转人工')

    rerender(
      <MemoryRouter>
        <AiDisclosureBanner aiEnabled aiDisclosureVersion="1.2" />
      </MemoryRouter>,
    )
    const defaultLink = screen.getByRole('link', { name: /隐私政策/ })
    expect(defaultLink.className).toContain('whitespace-nowrap')
    expect(defaultLink.className).toContain('text-[var(--color-chat-action)]')
    expect(defaultLink.className).not.toContain('hover:opacity-')
    expect(defaultLink).toHaveAttribute('href', '/privacy?version=1.2')
    expect(screen.getByTestId('cs-ai-disclosure-banner').textContent).not.toContain('转人工')
  })
})
