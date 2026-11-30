import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import BanAppealPage from './BanAppealPage'
import { banReasonLabel } from '../utils/banReasons'
import type { BanAppealOverview, RequesterTicket } from '../types/support'

const api = vi.hoisted(() => ({
  getBanAppeal: vi.fn(),
  submitBanAppeal: vi.fn(),
  supplementBanAppeal: vi.fn(),
  withdrawBanAppeal: vi.fn(),
  fetchBanAppealAttachment: vi.fn(),
}))
vi.mock('../api/banAppeal', () => api)

const ban: BanAppealOverview['ban'] = { id: 'b1', reasonCode: 'fraud', startsAt: '2026-11-30T01:00:00.000Z', expiresAt: null }

function appeal(overrides: Partial<RequesterTicket> = {}): RequesterTicket {
  return {
    ticketNo: 'MNTK20261201-ABCDEFGHJKMN',
    channel: 'platform',
    requesterRole: 'user',
    category: 'ban_appeal',
    subject: '封禁申诉',
    status: 'open',
    order: null,
    createdAt: '2026-12-01T01:00:00.000Z',
    lastActivityAt: '2026-12-01T01:00:00.000Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    closeReason: null,
    appealOutcome: null,
    messages: [{ id: 1, kind: 'message', author: 'requester', body: '我没有刷单', eventCode: null, createdAt: '2026-12-01T01:00:00.000Z', attachments: [] }],
    ...overrides,
  }
}

function renderAt(state?: unknown) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/ban-appeal', state }]}>
      <Routes><Route path="/ban-appeal" element={<BanAppealPage />} /></Routes>
    </MemoryRouter>,
  )
}

describe('BanAppealPage', () => {
  beforeEach(() => vi.clearAllMocks())

  it('asks for a login when opened without a token', () => {
    renderAt()
    expect(screen.getByTestId('ban-appeal-ended')).toHaveTextContent('请先登录')
    expect(api.getBanAppeal).not.toHaveBeenCalled()
  })

  it('shows only the reason category and the appeal form before an appeal exists', async () => {
    api.getBanAppeal.mockResolvedValue({ ban, appeal: null })
    renderAt({ token: 'tok' })
    expect(await screen.findByTestId('ban-appeal-reason')).toHaveTextContent('欺诈或盗刷')
    expect(screen.getByText('永久')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提交申诉' })).toBeInTheDocument()
    expect(api.getBanAppeal).toHaveBeenCalledWith('tok')
  })

  it('treats an upheld outcome as final: no composer and no withdraw', async () => {
    api.getBanAppeal.mockResolvedValue({ ban, appeal: appeal({ status: 'resolved', appealOutcome: 'upheld' }) })
    renderAt({ token: 'tok' })
    expect(await screen.findByTestId('ban-appeal-outcome')).toHaveTextContent('终审')
    expect(screen.queryByRole('button', { name: '补充说明' })).toBeNull()
    expect(screen.queryByRole('button', { name: '撤回申诉' })).toBeNull()
  })

  it('sends the user back to login once the ban is lifted', async () => {
    api.getBanAppeal.mockRejectedValue({ response: { data: { error: { code: 'BAN_NOT_EFFECTIVE', message: '账号已解封，请重新登录' } } } })
    renderAt({ token: 'tok' })
    expect(await screen.findByTestId('ban-appeal-ended')).toHaveTextContent('账号已解封')
  })

  it('labels unknown reason codes as 其他', () => {
    expect(banReasonLabel('something_new')).toBe('其他')
    expect(banReasonLabel('legacy_unknown')).toBe('历史封禁')
  })
})
