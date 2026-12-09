import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MerchantSupportPage from './MerchantSupportPage'
import type { MemberTicket } from '../types/support'

const api = vi.hoisted(() => ({
  getMemberSelf: vi.fn(),
  listMemberTickets: vi.fn(),
  getMemberTicket: vi.fn(),
  listAssignableMembers: vi.fn(),
  getStaffOverview: vi.fn(),
  createStaffInvite: vi.fn(),
  revokeStaffInvite: vi.fn(),
  removeStaff: vi.fn(),
  leaveShop: vi.fn(),
  memberReply: vi.fn(),
  memberAssign: vi.fn(),
  memberResolve: vi.fn(),
  memberClose: vi.fn(),
  memberEscalate: vi.fn(),
  fetchMemberAttachment: vi.fn(),
}))
vi.mock('../api/merchantSupport', () => api)

const renderPage = () => render(<MemoryRouter initialEntries={['/merchant-support']}><MerchantSupportPage /></MemoryRouter>)

describe('MerchantSupportPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  })

  it('gives the owner staff management', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    renderPage()
    expect(await screen.findByTestId('merchant-support-staff')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退出店铺' })).toBeNull()
  })

  it('gives staff a way out instead, and says when the shop is read-only', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'staff', canWrite: false })
    renderPage()
    expect(await screen.findByRole('button', { name: '退出店铺' })).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-support-staff')).toBeNull()
    expect(screen.getByText('店铺当前状态只允许查看会话。')).toBeInTheDocument()
  })

  it('explains why a non-member cannot enter', async () => {
    api.getMemberSelf.mockRejectedValue({ response: { data: { error: { code: 'FORBIDDEN', message: '你不是任何店铺的成员' } } } })
    renderPage()
    expect(await screen.findByText('你不是任何店铺的成员')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('offers retry on transient self-check errors and shows StaffSheet error instead of an endless spinner', async () => {
    api.getMemberSelf
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.getStaffOverview
      .mockRejectedValueOnce(new Error('staff api 500'))
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5 })

    renderPage()
    expect(await screen.findByTestId('merchant-support-fatal')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    const staffBtn = await screen.findByTestId('merchant-support-staff')
    fireEvent.click(staffBtn)
    expect(await screen.findByTestId('merchant-staff-error')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-staff-skeleton')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('还没有客服。')).toBeInTheDocument()
  })

  it('hides previous filter rows immediately while loading a newly selected view', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    let resolveClosed!: (v: unknown) => void
    api.listMemberTickets
      .mockResolvedValueOnce({
        items: [{
          ticketNo: 'T-ACTIVE-1',
          subject: '未关闭会话A',
          category: 'order',
          status: 'open',
          buyer: { id: 10, nickname: '买家A', email: 'a@test.local' },
          assignee: null,
          order: null,
          escalatedAt: null,
          overdue: false,
          lastActivityAt: '2026-12-01T00:00:00.000Z',
        }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolveClosed = resolve }))

    renderPage()
    expect(await screen.findByText('未关闭会话A')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '已关闭' }))
    expect(screen.queryByText('未关闭会话A')).toBeNull()
    expect(screen.getByRole('status')).toBeInTheDocument()

    await act(async () => {
      resolveClosed({ items: [], total: 0, page: 1, pageSize: 20 })
    })
    expect(await screen.findByText('没有符合条件的会话')).toBeInTheDocument()
  })

  it('ignores a late reply response from ticket A after switching to ticket B so actions still target B', async () => {
    const makeTicket = (ticketNo: string, productName: string): MemberTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'order',
      subject: productName,
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      order: { id: 1, orderNo: `ORD-${ticketNo}`, productNameSnapshot: productName, offerNameSnapshot: '默认规格', price: 10, status: 'paid', createdAt: '2026-12-01T00:00:00.000Z' },
      createdAt: '2026-12-01T00:00:00.000Z',
      lastActivityAt: '2026-12-01T00:00:00.000Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      escalatedAt: null,
      firstResponseDueAt: '2026-12-02T00:00:00.000Z',
      firstRespondedAt: null,
      merchantName: '星河小店',
      messages: [],
    })

    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.listAssignableMembers.mockResolvedValue([])
    api.listMemberTickets.mockResolvedValue({
      items: [
        { ticketNo: 'T-A', subject: '工单A', category: 'order', status: 'open', buyer: { id: 1, nickname: '甲', email: 'a@test.local' }, assignee: null, order: { productNameSnapshot: '商品A', orderNo: 'ORD-A' }, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' },
        { ticketNo: 'T-B', subject: '工单B', category: 'order', status: 'open', buyer: { id: 2, nickname: '乙', email: 'b@test.local' }, assignee: null, order: { productNameSnapshot: '商品B', orderNo: 'ORD-B' }, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    })
    api.getMemberTicket.mockImplementation(async (no: string) =>
      no === 'T-A' ? makeTicket('T-A', '商品A') : makeTicket('T-B', '商品B'),
    )
    let resolveReplyA!: (v: MemberTicket) => void
    api.memberReply.mockReturnValueOnce(new Promise<MemberTicket>((resolve) => { resolveReplyA = resolve }))
    api.memberResolve.mockResolvedValueOnce(makeTicket('T-B', '商品B'))

    renderPage()
    const rows = await screen.findAllByTestId('merchant-support-row')
    fireEvent.click(rows[0])
    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('商品A')).toBeInTheDocument()

    // Start sending reply on ticket A (stays pending)
    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '回复A' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
    await waitFor(() => expect(api.memberReply).toHaveBeenCalledTimes(1))

    // Switch to ticket B while A's reply is still in flight
    fireEvent.click(rows[1])
    expect(await within(sheet).findByText('商品B')).toBeInTheDocument()

    // Now let A's late reply resolve -> sheet MUST remain on T-B
    await act(async () => {
      resolveReplyA(makeTicket('T-A', '商品A'))
    })
    expect(within(sheet).getByText('商品B')).toBeInTheDocument()
    expect(within(sheet).queryByText('商品A')).toBeNull()

    fireEvent.click(within(sheet).getByRole('button', { name: '标记已解决' }))
    await waitFor(() => expect(api.memberResolve).toHaveBeenCalledWith('T-B'))
  })

  it('shows an in-place retry banner inside StaffSheet when refresh fails with an existing snapshot', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.getStaffOverview
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5 })
      .mockRejectedValueOnce(new Error('refresh 500'))
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5 })
    api.createStaffInvite.mockResolvedValueOnce({ token: 'tok-123' })

    renderPage()
    fireEvent.click(await screen.findByTestId('merchant-support-staff'))
    const sheet = await screen.findByTestId('merchant-staff-sheet')
    expect(await within(sheet).findByText('还没有客服。')).toBeInTheDocument()

    fireEvent.click(within(sheet).getByRole('button', { name: '生成邀请链接' }))
    const banner = await within(sheet).findByTestId('merchant-staff-refresh-error')
    expect(within(sheet).getByText('还没有客服。')).toBeInTheDocument()

    fireEvent.click(within(banner).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(within(sheet).queryByTestId('merchant-staff-refresh-error')).toBeNull())
  })
})
