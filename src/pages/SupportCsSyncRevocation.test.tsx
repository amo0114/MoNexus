import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import MerchantSupportPage from './MerchantSupportPage'
import SupportTicketPage from './SupportTicketPage'
import AdminSupportPanel from '../components/admin/AdminSupportPanel'
import { getInvalidationScheduler } from '../realtime/runtime'
import { useAuthStore } from '../stores/authStore'
import type { AdminTicket, MemberTicket, RequesterTicket } from '../types/support'

const merchantApi = vi.hoisted(() => ({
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
vi.mock('../api/merchantSupport', () => merchantApi)

const supportApi = vi.hoisted(() => ({
  getMyTicket: vi.fn(),
  listMyTickets: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  escalateTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  listAdminTickets: vi.fn(),
  getAdminTicket: vi.fn(),
  listSupportAssignees: vi.fn(),
  adminReply: vi.fn(),
  adminAssign: vi.fn(),
  adminResolve: vi.fn(),
  adminClose: vi.fn(),
  adminSetPriority: vi.fn(),
}))
vi.mock('../api/support', () => supportApi)

const authApi = vi.hoisted(() => ({ fetchMeWithRoleHealing: vi.fn() }))
vi.mock('../api/auth', () => authApi)

vi.mock('../auth/adminAccess', () => ({
  useTabActions: () => () => true,
}))

const sampleMemberTicket: MemberTicket = {
  ticketNo: 'MNTK20261219-REV000000001',
  category: 'delivery',
  subject: '订单 MN-REV-1',
  status: 'open',
  order: {
    id: 10,
    orderNo: 'MN-REV-1',
    productNameSnapshot: '商品A',
    offerNameSnapshot: null,
    status: 'delivered',
    deliveryModeSnapshot: 'manual_service',
    createdAt: '2026-12-19T01:00:00Z',
    price: 100,
  },
  buyer: { email: 'bu***@test.local', nickname: '买家' },
  assignee: null,
  escalatedAt: null,
  firstResponseDueAt: '2026-12-20T01:00:00Z',
  firstRespondedAt: null,
  overdue: false,
  createdAt: '2026-12-19T01:00:00Z',
  lastActivityAt: '2026-12-19T01:05:00Z',
  resolvedAt: null,
  autoCloseAt: null,
  closedAt: null,
  messages: [
    {
      id: 101,
      kind: 'message',
      visibility: 'public',
      author: 'buyer',
      authorName: null,
      body: 'SENSITIVE-MERCHANT-THREAD-BODY',
      eventCode: null,
      createdAt: '2026-12-19T01:00:00Z',
      attachments: [],
    },
  ],
}

const sampleRequesterTicket: RequesterTicket = {
  ticketNo: 'MNTK20261219-BUY000000001',
  channel: 'merchant',
  requesterRole: 'user',
  merchantName: '星河小店',
  category: 'delivery',
  subject: '订单 MN-BUY-1',
  status: 'open',
  order: { id: 11, orderNo: 'MN-BUY-1' },
  createdAt: '2026-12-19T01:00:00Z',
  lastActivityAt: '2026-12-19T01:05:00Z',
  resolvedAt: null,
  autoCloseAt: null,
  closedAt: null,
  closeReason: null,
  appealOutcome: null,
  escalatedAt: null,
  firstResponseDueAt: '2026-12-20T01:00:00Z',
  firstRespondedAt: null,
  messages: [
    {
      id: 201,
      kind: 'message',
      author: 'requester',
      body: 'BUYER-OPEN-THREAD-BODY',
      eventCode: null,
      createdAt: '2026-12-19T01:00:00Z',
      attachments: [],
    },
  ],
}

const sampleAdminTicket: AdminTicket = {
  id: 30,
  ticketNo: 'MNTK20261219-ADM000000001',
  channel: 'platform',
  requesterRole: 'user',
  category: 'order',
  subject: '管理端工单主体',
  status: 'open',
  priority: 'normal',
  order: null,
  requester: { id: 9, email: 'u@test.local', nickname: '用户' },
  merchant: null,
  assignee: null,
  firstResponseDueAt: '2026-12-20T01:00:00Z',
  firstRespondedAt: null,
  platformRespondedAt: null,
  overdue: false,
  version: 1,
  createdAt: '2026-12-19T01:00:00Z',
  lastActivityAt: '2026-12-19T01:05:00Z',
  resolvedAt: null,
  autoCloseAt: null,
  closedAt: null,
  closeReason: null,
  appealOutcome: null,
  escalatedAt: null,
  ban: null,
  messages: [
    {
      id: 301,
      kind: 'message',
      visibility: 'public',
      authorRole: 'user',
      author: { id: 9, email: 'u@test.local', nickname: '用户' },
      body: 'ADMIN-SENSITIVE-BODY',
      eventCode: null,
      createdAt: '2026-12-19T01:00:00Z',
      attachments: [],
    },
  ],
}

describe('P1-05 / E5 cs.sync live consumers & immediate revocation eviction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getInvalidationScheduler().clearAll()
    useAuthStore.setState(useAuthStore.getInitialState())
  })

  afterEach(() => {
    getInvalidationScheduler().clearAll()
  })

  it('evicts open MerchantSupportPage ticket & list immediately on cs.merchant 403 revocation, while keeping suspended manual access intact', async () => {
    merchantApi.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
    })
    merchantApi.listMemberTickets.mockResolvedValue({
      items: [sampleMemberTicket],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    merchantApi.getMemberTicket.mockResolvedValue(sampleMemberTicket)
    merchantApi.listAssignableMembers.mockResolvedValue([])

    render(
      <MemoryRouter initialEntries={[`/merchant-support?ticket=${sampleMemberTicket.ticketNo}`]}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Initial load shows open ticket message body in sheet.
    expect(await screen.findByText('SENSITIVE-MERCHANT-THREAD-BODY')).toBeInTheDocument()

    // Positive suspended shop cs.sync: shop suspended (owner unbanned) keeps canWrite=true & refreshes messages.
    const updatedAfterSuspended: MemberTicket = {
      ...sampleMemberTicket,
      messages: [
        ...sampleMemberTicket.messages,
        {
          id: 102,
          kind: 'message',
          visibility: 'public',
          author: 'buyer',
          authorName: null,
          body: 'SUSPENDED-MANUAL-FOLLOWUP',
          eventCode: null,
          createdAt: '2026-12-19T01:10:00Z',
          attachments: [],
        },
      ],
    }
    merchantApi.getMemberTicket.mockResolvedValueOnce(updatedAfterSuspended)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(await screen.findByText('SUSPENDED-MANUAL-FOLLOWUP')).toBeInTheDocument()

    // Revocation cs.sync (NO new bell notification): staff removed -> 403 immediately clears list & detail from DOM!
    const forbiddenErr = { response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '你不是任何店铺的成员' } } } }
    merchantApi.getMemberSelf.mockRejectedValue(forbiddenErr)
    merchantApi.listMemberTickets.mockRejectedValue(forbiddenErr)
    merchantApi.getMemberTicket.mockRejectedValue(forbiddenErr)

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    await waitFor(() => {
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    })
    expect(screen.queryByText('SENSITIVE-MERCHANT-THREAD-BODY')).not.toBeInTheDocument()
    expect(screen.queryByText('SUSPENDED-MANUAL-FOLLOWUP')).not.toBeInTheDocument()
  })

  it('refreshes SupportTicketPage on cs.buyer and evicts cached content immediately on 403/404', async () => {
    supportApi.getMyTicket.mockResolvedValueOnce(sampleRequesterTicket)

    render(
      <MemoryRouter initialEntries={[`/support/${sampleRequesterTicket.ticketNo}`]}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('BUYER-OPEN-THREAD-BODY')).toBeInTheDocument()

    // Live cs.buyer refresh brings new message without page reload.
    supportApi.getMyTicket.mockResolvedValueOnce({
      ...sampleRequesterTicket,
      messages: [
        ...sampleRequesterTicket.messages,
        {
          id: 202,
          kind: 'message',
          author: 'merchant',
          body: 'LIVE-MERCHANT-REPLY',
          eventCode: null,
          createdAt: '2026-12-19T01:06:00Z',
          attachments: [],
        },
      ],
    })
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await screen.findByText('LIVE-MERCHANT-REPLY')).toBeInTheDocument()

    // Revocation / ban -> 403 immediately evicts old ticket messages from DOM.
    supportApi.getMyTicket.mockRejectedValueOnce({
      response: { status: 403, data: { error: { message: '账号已被封禁' } } },
    })
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      expect(screen.getByText('账号已被封禁')).toBeInTheDocument()
    })
    expect(screen.queryByText('BUYER-OPEN-THREAD-BODY')).not.toBeInTheDocument()
    expect(screen.queryByText('LIVE-MERCHANT-REPLY')).not.toBeInTheDocument()
  })

  it('evicts AdminSupportPanel list and open sheet immediately on cs.admin 403 permission revocation', async () => {
    supportApi.listAdminTickets.mockResolvedValueOnce({
      items: [sampleAdminTicket],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    supportApi.getAdminTicket.mockResolvedValueOnce(sampleAdminTicket)
    supportApi.listSupportAssignees.mockResolvedValue([])

    render(
      <MemoryRouter>
        <AdminSupportPanel initialTicketNo={sampleAdminTicket.ticketNo} />
      </MemoryRouter>,
    )

    expect(await screen.findByText('ADMIN-SENSITIVE-BODY')).toBeInTheDocument()

    const adminDenied = { response: { status: 403, data: { error: { message: '缺少工单查看权限' } } } }
    supportApi.listAdminTickets.mockRejectedValue(adminDenied)
    supportApi.getAdminTicket.mockRejectedValue(adminDenied)

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.admin')
    })

    await waitFor(() => {
      expect(screen.getByText('缺少工单查看权限')).toBeInTheDocument()
    })
    expect(screen.queryByText('ADMIN-SENSITIVE-BODY')).not.toBeInTheDocument()
    expect(screen.queryByText('管理端工单主体')).not.toBeInTheDocument()
  })
})
