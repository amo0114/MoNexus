import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MerchantSupportPage from './MerchantSupportPage'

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
})
