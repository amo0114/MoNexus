import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  getMerchantUnreadSummary: vi.fn().mockResolvedValue({ preSalesUnread: 0, afterSalesUnread: 0, totalUnread: 0 }),
  getMerchantCsSummary: vi.fn().mockResolvedValue(null),
  claimMemberTicket: vi.fn(),
  releaseMemberTicket: vi.fn(),
  markMemberTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
  heartbeatMerchantPresence: vi.fn().mockImplementation(async (input: { leaseId: string; expectedTenureKey: string }) => ({
    ok: false,
    presenceMode: 'disabled',
    leaseId: input.leaseId,
    dutyTenureKey: input.expectedTenureKey,
    activeLeaseCount: null,
    leaseExpiresAt: null,
    leaseTtlMs: 120000,
    heartbeatIntervalMs: 45000,
    shopPresence: {
      presenceMode: 'disabled',
      asOf: '2026-12-26T00:00:00Z',
      leaseTtlMs: 120000,
      heartbeatIntervalMs: 45000,
      shopStatus: 'unknown',
      summary: { totalMembers: 0, onlineActiveCount: null, onlinePausedCount: null, disconnectedActiveCount: null, connectedCount: null },
      self: { userId: 1, dutyStatus: 'active', dutyTenureKey: input.expectedTenureKey, isConnected: null, activeLeaseCount: null, presenceState: 'unknown' },
      members: [],
    },
  })),
  releaseMerchantPresence: vi.fn().mockResolvedValue({ ok: true, presenceMode: 'disabled', released: false }),
  releaseMerchantPresenceKeepalive: vi.fn().mockReturnValue(false),
  getMerchantPresence: vi.fn().mockResolvedValue({
    presenceMode: 'disabled',
    asOf: '2026-12-26T00:00:00Z',
    leaseTtlMs: 120000,
    heartbeatIntervalMs: 45000,
    shopStatus: 'unknown',
    summary: { totalMembers: 0, onlineActiveCount: null, onlinePausedCount: null, disconnectedActiveCount: null, connectedCount: null },
    self: { userId: 1, dutyStatus: 'active', dutyTenureKey: 'm:1:owner', isConnected: null, activeLeaseCount: null, presenceState: 'unknown' },
    members: [],
  }),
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
  handoffTicket: vi.fn(),
  markTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
  markAdminTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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

    // Initial load shows open ticket message body in detail pane (and projects preview onto the left rail).
    const detailPane = await screen.findByTestId('merchant-support-sheet')
    expect(await within(detailPane).findByText('SENSITIVE-MERCHANT-THREAD-BODY')).toBeInTheDocument()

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
    expect(await within(detailPane).findByText('SUSPENDED-MANUAL-FOLLOWUP')).toBeInTheDocument()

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

  it('P1-R2-01: discards in-flight AdminSupportPanel command after revocation and discards late Ticket A reply after switching A -> B', async () => {
    const ticketA: AdminTicket = {
      ...sampleAdminTicket,
      id: 31,
      ticketNo: 'MNTK20261219-ADMA00000001',
      subject: '管理工单A',
      messages: [
        { ...sampleAdminTicket.messages[0], id: 311, body: 'ADMIN-A-BODY' },
      ],
    }
    const ticketB: AdminTicket = {
      ...sampleAdminTicket,
      id: 32,
      ticketNo: 'MNTK20261219-ADMB00000002',
      subject: '管理工单B',
      messages: [
        { ...sampleAdminTicket.messages[0], id: 321, body: 'ADMIN-B-BODY' },
      ],
    }

    // Order 1: A -> B while Ticket A's reply is in-flight -> late reply A must NEVER overwrite Ticket B.
    supportApi.listAdminTickets.mockResolvedValue({
      items: [ticketA, ticketB],
      total: 2,
      page: 1,
      pageSize: 20,
    })
    supportApi.getAdminTicket.mockImplementation(async (no: string) => (no === ticketA.ticketNo ? ticketA : ticketB))
    supportApi.listSupportAssignees.mockResolvedValue([])

    const replyADeferred = deferred<AdminTicket>()
    supportApi.adminReply.mockReturnValueOnce(replyADeferred.promise)

    const { unmount } = render(
      <MemoryRouter>
        <AdminSupportPanel />
      </MemoryRouter>,
    )

    const rows = await screen.findAllByTestId('admin-support-row')
    fireEvent.click(rows[0])
    const sheet = await screen.findByTestId('admin-support-sheet')
    expect(await within(sheet).findByText('ADMIN-A-BODY')).toBeInTheDocument()

    // Start reply on Ticket A (stays pending).
    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '迟到回复A' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复用户' }))
    await waitFor(() => expect(supportApi.adminReply).toHaveBeenCalledTimes(1))

    // Switch to Ticket B while A's reply is still in-flight.
    fireEvent.click(rows[1])
    expect(await within(sheet).findByText('ADMIN-B-BODY')).toBeInTheDocument()

    // Late reply A resolves -> Ticket B MUST remain intact and A's reply body MUST NOT appear.
    await act(async () => {
      replyADeferred.resolve({
        ...ticketA,
        messages: [
          ...ticketA.messages,
          { ...ticketA.messages[0], id: 312, body: 'LATE-ADMIN-A-REPLY-BODY' },
        ],
      })
    })
    expect(within(sheet).getByText('ADMIN-B-BODY')).toBeInTheDocument()
    expect(within(sheet).queryByText('LATE-ADMIN-A-REPLY-BODY')).not.toBeInTheDocument()
    expect(within(sheet).queryByText('ADMIN-A-BODY')).not.toBeInTheDocument()

    unmount()

    // Order 2: Revocation while admin command (setPriority) is in-flight -> late command resolution MUST NOT restore evicted ticket.
    vi.clearAllMocks()
    supportApi.listAdminTickets.mockResolvedValueOnce({
      items: [ticketA],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    supportApi.getAdminTicket.mockResolvedValueOnce(ticketA)
    supportApi.listSupportAssignees.mockResolvedValue([])
    const priorityDeferred = deferred<AdminTicket>()
    supportApi.adminSetPriority.mockReturnValueOnce(priorityDeferred.promise)

    render(
      <MemoryRouter>
        <AdminSupportPanel initialTicketNo={ticketA.ticketNo} />
      </MemoryRouter>,
    )

    const sheet2 = await screen.findByTestId('admin-support-sheet')
    expect(await within(sheet2).findByText('ADMIN-A-BODY')).toBeInTheDocument()

    // Start in-flight command on Ticket A.
    fireEvent.click(within(sheet2).getByRole('button', { name: '标记加急' }))
    await waitFor(() => expect(supportApi.adminSetPriority).toHaveBeenCalledTimes(1))

    // Revocation arrives via cs.admin -> 403 immediately evicts list & closes sheet.
    const adminDenied = { response: { status: 403, data: { error: { message: '管理员客服权限已撤销' } } } }
    supportApi.listAdminTickets.mockRejectedValue(adminDenied)
    supportApi.getAdminTicket.mockRejectedValue(adminDenied)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.admin')
    })
    await waitFor(() => {
      expect(screen.getByText('管理员客服权限已撤销')).toBeInTheDocument()
    })
    expect(screen.queryByText('ADMIN-A-BODY')).not.toBeInTheDocument()

    // Now the stale in-flight command resolves -> MUST be discarded, evicted state stays intact.
    await act(async () => {
      priorityDeferred.resolve({ ...ticketA, priority: 'high' })
    })
    expect(screen.getByText('管理员客服权限已撤销')).toBeInTheDocument()
    expect(screen.queryByText('ADMIN-A-BODY')).not.toBeInTheDocument()
  })

  it('P1-R2-01: discards in-flight SupportTicketPage reply after 403 revocation evicts the ticket', async () => {
    supportApi.getMyTicket.mockResolvedValueOnce(sampleRequesterTicket)
    const replyDeferred = deferred<RequesterTicket>()
    supportApi.replyToTicket.mockReturnValueOnce(replyDeferred.promise)

    render(
      <MemoryRouter initialEntries={[`/support/${sampleRequesterTicket.ticketNo}`]}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('BUYER-OPEN-THREAD-BODY')).toBeInTheDocument()

    // Start buyer reply (stays pending).
    fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '买家在途回复' } })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(supportApi.replyToTicket).toHaveBeenCalledTimes(1))

    // Revocation arrives while reply is still in flight -> 403 evicts ticket & bumps visitGenRef.
    supportApi.getMyTicket.mockRejectedValueOnce({
      response: { status: 403, data: { error: { message: '账号已被封禁无法访问' } } },
    })
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => {
      expect(screen.getByText('账号已被封禁无法访问')).toBeInTheDocument()
    })
    expect(screen.queryByText('BUYER-OPEN-THREAD-BODY')).not.toBeInTheDocument()

    // Late reply resolves -> MUST be discarded so evicted ticket content never reappears.
    await act(async () => {
      replyDeferred.resolve({
        ...sampleRequesterTicket,
        messages: [
          ...sampleRequesterTicket.messages,
          {
            id: 299,
            kind: 'message',
            author: 'requester',
            body: 'LATE-BUYER-REPLY-RESURRECTED',
            eventCode: null,
            createdAt: '2026-12-19T01:12:00Z',
            attachments: [],
          },
        ],
      })
    })
    expect(screen.getByText('账号已被封禁无法访问')).toBeInTheDocument()
    expect(screen.queryByText('BUYER-OPEN-THREAD-BODY')).not.toBeInTheDocument()
    expect(screen.queryByText('LATE-BUYER-REPLY-RESURRECTED')).not.toBeInTheDocument()
  })

  it('P1-R2-01: discards late getMemberSelf after revocation AND ignores stale list 403 arriving after a newer 200', async () => {
    // Part A: Stale list 403 arrives AFTER a newer list 200 -> newer valid view MUST NOT be wiped.
    const selfOk = { merchantId: 1, merchantName: '星河小店', memberRole: 'staff' as const, canWrite: true }
    const staleList1 = deferred<{ items: MemberTicket[]; total: number; page: number; pageSize: number }>()
    const freshTicket: MemberTicket = {
      ...sampleMemberTicket,
      ticketNo: 'MNTK20261219-FRESH000001',
      order: { ...sampleMemberTicket.order!, productNameSnapshot: 'NEW-VALID-LIST-ITEM' },
    }
    merchantApi.getMemberSelf.mockResolvedValue(selfOk)
    merchantApi.listMemberTickets
      .mockReturnValueOnce(staleList1.promise)
      .mockResolvedValueOnce({ items: [freshTicket], total: 1, page: 1, pageSize: 20 })

    const { unmount } = render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1))

    // Newer cs.merchant refresh resolves 200 FIRST.
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(await screen.findByText('NEW-VALID-LIST-ITEM')).toBeInTheDocument()

    // Now the older list request #1 rejects with 403 -> MUST be discarded, valid view remains intact!
    await act(async () => {
      staleList1.reject({
        response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '过期的403拒绝' } } },
      })
    })
    expect(screen.getByText('NEW-VALID-LIST-ITEM')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-support-fatal')).not.toBeInTheDocument()

    unmount()

    // Part B: Revocation via list 403 while background getMemberSelf is in-flight -> late getMemberSelf 200 MUST NOT resurrect workbench.
    vi.clearAllMocks()
    const lateSelfDeferred = deferred<typeof selfOk>()
    merchantApi.getMemberSelf
      .mockResolvedValueOnce(selfOk)
      .mockReturnValueOnce(lateSelfDeferred.promise)
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({ items: [sampleMemberTicket], total: 1, page: 1, pageSize: 20 })
      .mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '客服资格已被撤销' } } },
      })

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('商品A')).toBeInTheDocument()

    // cs.merchant triggers both getMemberSelf (pending) and listMemberTickets (rejects 403 immediately).
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() => {
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    })
    expect(screen.queryByText('商品A')).not.toBeInTheDocument()

    // Late stale getMemberSelf resolves 200 -> MUST be discarded (evictRevokedView bumped selfRequestRef & accessGenRef).
    await act(async () => {
      lateSelfDeferred.resolve(selfOk)
    })
    expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    expect(screen.queryByText('商品A')).not.toBeInTheDocument()
  })

  it('P2-R3-01: keeps readable SupportTicketPage detail & composer draft on 403 EMAIL_VERIFICATION_REQUIRED while still evicting on real 403 revocation', async () => {
    supportApi.getMyTicket.mockResolvedValue(sampleRequesterTicket)
    supportApi.replyToTicket
      .mockRejectedValueOnce({
        response: {
          status: 403,
          data: { error: { code: 'EMAIL_VERIFICATION_REQUIRED', message: '请先验证邮箱后再回复工单' } },
        },
      })
      .mockRejectedValueOnce({
        response: {
          status: 403,
          data: { error: { code: 'FORBIDDEN', message: '账号已被封禁' } },
        },
      })

    render(
      <MemoryRouter initialEntries={[`/support/${sampleRequesterTicket.ticketNo}`]}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('BUYER-OPEN-THREAD-BODY')).toBeInTheDocument()

    // Business 403 EMAIL_VERIFICATION_REQUIRED on POST reply MUST keep ticket & draft intact.
    const textarea = screen.getByLabelText('回复内容') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '未验邮保留草稿内容' } })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))

    await waitFor(() => expect(supportApi.replyToTicket).toHaveBeenCalledTimes(1))
    expect(screen.getByText('BUYER-OPEN-THREAD-BODY')).toBeInTheDocument()
    expect((screen.getByLabelText('回复内容') as HTMLTextAreaElement).value).toBe('未验邮保留草稿内容')

    // Real 403 revocation (non-EMAIL_VERIFICATION_REQUIRED) MUST still evict ticket immediately.
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => {
      expect(screen.getByText('账号已被封禁')).toBeInTheDocument()
    })
    expect(screen.queryByText('BUYER-OPEN-THREAD-BODY')).not.toBeInTheDocument()
  })
})
