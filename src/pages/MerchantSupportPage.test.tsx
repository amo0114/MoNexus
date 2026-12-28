import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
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
  getMerchantUnreadSummary: vi.fn().mockResolvedValue({ preSalesUnread: 0, afterSalesUnread: 0, totalUnread: 0 }),
  getMerchantCsSummary: vi.fn().mockResolvedValue(null),
  claimMemberTicket: vi.fn(),
  releaseMemberTicket: vi.fn(),
  markMemberTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
  updateDutyStatus: vi.fn().mockResolvedValue({ dutyStatus: 'active', statusUpdatedAt: '2026-12-26T00:00:00Z', version: 1, dutyTenureKey: 'm:1:owner', releasedPreSalesCount: 0, releasedAfterSalesCount: 0 }),
  getMerchantTeamSettings: vi.fn().mockResolvedValue({ sharedReadEnabled: false, updatedAt: null, updatedBy: null, canEnableSharedRead: true, recentAudits: [] }),
  updateMerchantSharedRead: vi.fn().mockResolvedValue({ sharedReadEnabled: true, updatedAt: '2026-12-26T00:00:00Z', updatedBy: { id: 1, nickname: '店主' }, canEnableSharedRead: true, recentAudits: [], changed: true }),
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
vi.mock('../api/merchantSupport', () => api)
const preSalesApi = vi.hoisted(() => ({
  listMerchantPreSales: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 }),
  getMerchantPreSales: vi.fn(),
  claimMerchantPreSales: vi.fn(),
  releaseMerchantPreSales: vi.fn(),
  replyMerchantPreSales: vi.fn(),
  closeMerchantPreSales: vi.fn(),
  markMerchantPreSalesRead: vi.fn().mockResolvedValue({ conversationNo: '', lastReadMessageId: 0, lastReadAt: '' }),
}))
vi.mock('../api/preSales', () => preSalesApi)
const authApi = vi.hoisted(() => ({ fetchMeWithRoleHealing: vi.fn() }))
vi.mock('../api/auth', () => authApi)
import { useAuthStore } from '../stores/authStore'
import { getInvalidationScheduler } from '../realtime/runtime'

const renderPage = () => render(<MemoryRouter initialEntries={['/merchant-support']}><MerchantSupportPage /></MemoryRouter>)

describe('MerchantSupportPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState(useAuthStore.getInitialState())
    api.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  })

  it('gives the owner staff management', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    renderPage()
    expect(await screen.findByTestId('merchant-support-staff')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退出店铺' })).toBeNull()
  })

  it('disables new invitations without hiding incumbent staff management', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.getStaffOverview.mockResolvedValue({
      staff: [{ id: 7, createdAt: '2026-12-16T05:00:00Z', user: { id: 8, email: 'staff@test.local', nickname: '已有客服' } }],
      invites: [], limit: 10, canInviteStaff: false,
    })
    renderPage()
    fireEvent.click(await screen.findByTestId('merchant-support-staff'))
    const invite = await screen.findByRole('button', { name: '生成邀请链接' })
    expect(invite).toBeDisabled()
    expect(screen.getByText(/恢复营业后需重新发送/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '移除' })).toBeEnabled()
    fireEvent.click(invite)
    expect(api.createStaffInvite).not.toHaveBeenCalled()
  })

  it('does not offer staff mutations or leave to a read-only owner', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '历史店铺', memberRole: 'owner', canWrite: false })
    renderPage()
    await screen.findByText('店铺当前状态只允许查看会话。')
    expect(screen.queryByTestId('merchant-support-staff')).toBeNull()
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
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5, canInviteStaff: true })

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
    expect(screen.getByTestId('ui-spot-icon-empty-support')).toBeInTheDocument()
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
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5, canInviteStaff: true })
      .mockRejectedValueOnce(new Error('refresh 500'))
      .mockResolvedValueOnce({ staff: [], invites: [], limit: 5, canInviteStaff: true })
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

  it('ignores an old reply from a closed drawer after reopening the same ticket A', async () => {
    const makeTicket = (msg: string): MemberTicket => ({
      ticketNo: 'T-A',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'order',
      subject: '工单A',
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      order: { id: 1, orderNo: 'ORD-A', productNameSnapshot: '商品A', offerNameSnapshot: '默认规格', price: 10, status: 'paid', createdAt: '2026-12-01T00:00:00.000Z' },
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
      messages: [{ id: 1, kind: 'message', author: 'requester', body: msg, eventCode: null, createdAt: '2026-12-01T00:00:00.000Z', attachments: [] }],
    })

    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.listAssignableMembers.mockResolvedValue([])
    api.listMemberTickets.mockResolvedValue({
      items: [{ ticketNo: 'T-A', subject: '工单A', category: 'order', status: 'open', buyer: { id: 1, nickname: '甲', email: 'a@test.local' }, assignee: null, order: { productNameSnapshot: '商品A', orderNo: 'ORD-A' }, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    api.getMemberTicket
      .mockResolvedValueOnce(makeTicket('首次打开旧消息'))
      .mockResolvedValueOnce(makeTicket('重新打开的新消息'))
    let resolveOldReply!: (v: MemberTicket) => void
    api.memberReply.mockReturnValueOnce(new Promise<MemberTicket>((resolve) => { resolveOldReply = resolve }))

    renderPage()
    fireEvent.click(await screen.findByTestId('merchant-support-row'))
    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('首次打开旧消息')).toBeInTheDocument()

    // Start reply, close sheet, reopen same ticket A
    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '迟到回复' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
    await waitFor(() => expect(api.memberReply).toHaveBeenCalledTimes(1))

    fireEvent.click(within(sheet).getByRole('button', { name: '关闭', exact: true }))
    fireEvent.click(await screen.findByTestId('merchant-support-row'))
    const reopenedSheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(reopenedSheet).findByText('重新打开的新消息')).toBeInTheDocument()

    // Old reply resolves -> MUST NOT replace reopened snapshot
    await act(async () => {
      resolveOldReply(makeTicket('首次打开旧消息'))
    })
    expect(within(reopenedSheet).getByText('重新打开的新消息')).toBeInTheDocument()
    expect(within(reopenedSheet).queryByText('首次打开旧消息')).toBeNull()
  })

  it('does not leave a newly selected filter stuck on skeleton when a prior reply resolves while switching tabs', async () => {
    const makeTicket = (): MemberTicket => ({
      ticketNo: 'T-A',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'order',
      subject: '工单A',
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      order: { id: 1, orderNo: 'ORD-A', productNameSnapshot: '商品A', offerNameSnapshot: '默认规格', price: 10, status: 'paid', createdAt: '2026-12-01T00:00:00.000Z' },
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
    api.getMemberTicket.mockResolvedValue(makeTicket())

    let resolveOldReply!: (v: MemberTicket) => void
    api.memberReply.mockReturnValueOnce(new Promise<MemberTicket>((resolve) => { resolveOldReply = resolve }))

    let resolveClosedFirst!: (v: unknown) => void
    api.listMemberTickets.mockImplementation(({ view }: { view: string }) => {
      if (view === 'active') {
        return Promise.resolve({
          items: [{ ticketNo: 'T-A', subject: '活跃工单', category: 'order', status: 'open', buyer: { id: 1, nickname: '甲', email: 'a@test.local' }, assignee: null, order: null, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      }
      if (!resolveClosedFirst) {
        return new Promise((resolve) => { resolveClosedFirst = resolve })
      }
      return Promise.resolve({
        items: [{ ticketNo: 'T-CLOSED', subject: '已关闭会话', category: 'order', status: 'closed', buyer: { id: 2, nickname: '乙', email: 'b@test.local' }, assignee: null, order: null, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
    })

    renderPage()
    fireEvent.click(await screen.findByTestId('merchant-support-row'))
    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('商品A')).toBeInTheDocument()

    // Start reply while on active tab, close drawer, switch to closed tab
    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '回复后切标签' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
    await waitFor(() => expect(api.memberReply).toHaveBeenCalledTimes(1))

    fireEvent.click(within(sheet).getByRole('button', { name: '关闭', exact: true }))
    fireEvent.click(screen.getByRole('tab', { name: '已关闭' }))

    // Old reply resolves BEFORE the first 'closed' fetch resolves; onChanged refreshes CURRENT 'closed' view
    await act(async () => {
      resolveOldReply(makeTicket())
    })
    await act(async () => {
      resolveClosedFirst({ items: [], total: 0, page: 1, pageSize: 20 })
    })

    // Closed tab must render its loaded items rather than staying stuck on skeleton
    expect(await screen.findByText('已关闭会话')).toBeInTheDocument()
  })

  it('keeps the succeeded closed-tab fetch when a background refresh triggered by a late reply returns 503', async () => {
    const makeTicket = (): MemberTicket => ({
      ticketNo: 'T-A',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'order',
      subject: '工单A',
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      order: { id: 1, orderNo: 'ORD-A', productNameSnapshot: '商品A', offerNameSnapshot: '默认规格', price: 10, status: 'paid', createdAt: '2026-12-01T00:00:00.000Z' },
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
    api.getMemberTicket.mockResolvedValue(makeTicket())

    let resolveOldReply!: (v: MemberTicket) => void
    api.memberReply.mockReturnValueOnce(new Promise<MemberTicket>((resolve) => { resolveOldReply = resolve }))

    let resolveClosedFirst!: (v: unknown) => void
    let closedCalls = 0
    api.listMemberTickets.mockImplementation(({ view }: { view: string }) => {
      if (view === 'active') {
        return Promise.resolve({
          items: [{ ticketNo: 'T-A', subject: '活跃工单', category: 'order', status: 'open', buyer: { id: 1, nickname: '甲', email: 'a@test.local' }, assignee: null, order: null, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      }
      closedCalls += 1
      if (closedCalls === 1) {
        return new Promise((resolve) => { resolveClosedFirst = resolve })
      }
      return Promise.reject({ response: { status: 503, data: { error: { message: '服务暂不可用' } } } })
    })

    renderPage()
    fireEvent.click(await screen.findByTestId('merchant-support-row'))
    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('商品A')).toBeInTheDocument()

    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '回复后切标签' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
    await waitFor(() => expect(api.memberReply).toHaveBeenCalledTimes(1))

    fireEvent.click(within(sheet).getByRole('button', { name: '关闭', exact: true }))
    fireEvent.click(screen.getByRole('tab', { name: '已关闭' }))

    // Late reply resolves first and triggers a second 'closed' fetch that fails with 503
    await act(async () => {
      resolveOldReply(makeTicket())
    })

    // First foreground 'closed' fetch succeeds -> must render closed session instead of error state
    await act(async () => {
      resolveClosedFirst({
        items: [{ ticketNo: 'T-CLOSED-1', subject: '成功返回的已关闭会话', category: 'order', status: 'closed', buyer: { id: 2, nickname: '乙', email: 'b@test.local' }, assignee: null, order: null, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
    })

    expect(await screen.findByText('成功返回的已关闭会话')).toBeInTheDocument()
    expect(screen.queryByText('会话加载失败')).toBeNull()
  })

  it('discards an older visit response after switching active->closed->active when the newer active fetch fails', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    let resolveFirstActive!: (v: unknown) => void
    let activeCalls = 0
    api.listMemberTickets.mockImplementation(({ view }: { view: string }) => {
      if (view === 'active') {
        activeCalls += 1
        if (activeCalls === 1) {
          return new Promise((resolve) => { resolveFirstActive = resolve })
        }
        return Promise.reject({ response: { status: 503, data: { error: { message: '二次加载失败' } } } })
      }
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 20 })
    })

    renderPage()
    // Wait until initial active fetch is issued, then switch active -> closed -> active
    await waitFor(() => expect(activeCalls).toBe(1))
    fireEvent.click(screen.getByRole('tab', { name: '已关闭' }))
    expect(await screen.findByText('没有符合条件的会话')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '未关闭' }))
    expect(await screen.findByText('二次加载失败')).toBeInTheDocument()

    // Now the stale first active fetch resolves -> must be discarded so the error + retry remain visible
    await act(async () => {
      resolveFirstActive({
        items: [{ ticketNo: 'T-STALE', subject: '首次访问过期会话A', category: 'order', status: 'open', buyer: { id: 1, nickname: '甲', email: 'a@test.local' }, assignee: null, order: null, escalatedAt: null, overdue: false, lastActivityAt: '2026-12-01T00:00:00.000Z' }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
    })

    expect(screen.queryByText('首次访问过期会话A')).toBeNull()
    expect(screen.getByText('二次加载失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
  })

  it('offers a confirmed leave button without reading conversations when the shop owner is banned', async () => {
    const payload = btoa(JSON.stringify({ userId: 21, sid: 'sid-banned-shop', role: 'user', exp: 4102444800 })).replace(/=+$/, '')
    const staffUser = {
      id: 21,
      email: 'staff@example.test',
      role: 'user' as const,
      status: 'active',
      points: 0,
      merchant: null,
      merchantStaff: { merchantId: 9, merchantName: '被封店铺' },
    }
    useAuthStore.setState({ user: staffUser, accessToken: `h.${payload}.s`, sessionId: 'sid-banned-shop', isLoggedIn: true, authEpoch: 1 })
    api.getMemberSelf.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '店铺当前不可处理订单会话' } } },
    })
    api.leaveShop.mockResolvedValueOnce(undefined)
    authApi.fetchMeWithRoleHealing.mockResolvedValueOnce({ ...staffUser, merchantStaff: null })

    renderPage()
    expect(await screen.findByTestId('merchant-support-fatal')).toBeInTheDocument()
    expect(api.listMemberTickets).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '退出店铺' }))
    fireEvent.click(await screen.findByRole('button', { name: '退出' }))

    await waitFor(() => expect(api.leaveShop).toHaveBeenCalledOnce())
    await waitFor(() => expect(useAuthStore.getState().user?.merchantStaff).toBeNull())
    expect(api.listMemberTickets).not.toHaveBeenCalled()
  })

  it('wires 800ms 2D dwell gate for merchant after-sales & pre-sales read receipts while keeping personal /read decoupled and evicting on 403', async () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origInnerW = window.innerWidth
    const origInnerH = window.innerHeight
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect)

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.getAttribute('data-testid') === 'merchant-support-message-list' || this.getAttribute('data-testid') === 'merchant-presales-message-list') {
        return makeRect(600, 120, 560, 420)
      }
      if (this.textContent?.includes('历史截止前买家消息')) {
        return makeRect(620, 160, 300, 44)
      }
      if (this.textContent?.includes('截点后买家公开消息')) {
        return makeRect(620, 220, 300, 44)
      }
      if (this.textContent?.includes('店内内部备注')) {
        return makeRect(620, 280, 300, 44)
      }
      if (this.textContent?.includes('售前买家截点后消息')) {
        return makeRect(620, 200, 300, 44)
      }
      return makeRect(600, 0, 680, 800)
    }

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
      api.listAssignableMembers.mockResolvedValue([])
      api.listMemberTickets.mockResolvedValue({
        items: [{
          ticketNo: 'T-RCPT-1',
          subject: '回执工单',
          category: 'delivery',
          status: 'open',
          buyer: { nickname: '买家甲', email: 'buyer@test.local' },
          assignee: null,
          order: null,
          escalatedAt: null,
          overdue: false,
          firstResponseDueAt: '2026-12-25T00:00:00Z',
          firstRespondedAt: null,
          createdAt: '2026-12-22T00:00:00Z',
          lastActivityAt: '2026-12-24T01:00:00Z',
          resolvedAt: null,
          autoCloseAt: null,
          closedAt: null,
        }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      api.getMemberTicket.mockResolvedValue({
        ticketNo: 'T-RCPT-1',
        category: 'delivery',
        subject: '回执工单',
        status: 'open',
        buyer: { nickname: '买家甲', email: 'buyer@test.local' },
        assignee: null,
        order: null,
        escalatedAt: null,
        overdue: false,
        firstResponseDueAt: '2026-12-25T00:00:00Z',
        firstRespondedAt: null,
        createdAt: '2026-12-22T00:00:00Z',
        lastActivityAt: '2026-12-24T01:00:00Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: true,
          canAssign: true,
          canResolve: true,
          canClose: true,
          canEscalate: true,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:1:0:a0',
        },
        messages: [
          { id: 10, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: '历史截止前买家消息', eventCode: null, createdAt: '2026-12-22T15:00:00Z', attachments: [] },
          { id: 11, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: '截点后买家公开消息', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
          { id: 12, kind: 'message', visibility: 'merchant_internal', author: 'merchant', senderType: 'human', authorName: '客服A', body: '店内内部备注', eventCode: null, createdAt: '2026-12-24T01:01:00Z', attachments: [] },
        ],
      })

      const view = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-RCPT-1']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await screen.findByText('截点后买家公开消息')
      // Immediately sends personal /read with lastReadMessageId=12 ONLY (no publicReceiptMessageId)
      expect(api.markMemberTicketRead).toHaveBeenCalledTimes(1)
      expect(api.markMemberTicketRead).toHaveBeenCalledWith('T-RCPT-1', 12)

      // Before 800ms: still no publicReceiptMessageId
      await act(async () => { vi.advanceTimersByTime(600) })
      expect(api.markMemberTicketRead).toHaveBeenCalledTimes(1)

      // At >=800ms: commits exact eligible post-cutoff public buyer message id=11 (never internal #12, never pre-cutoff #10)
      await act(async () => { vi.advanceTimersByTime(300) })
      await waitFor(() => expect(api.markMemberTicketRead).toHaveBeenCalledTimes(2))
      expect(api.markMemberTicketRead).toHaveBeenLastCalledWith('T-RCPT-1', 12, {
        publicReceiptMessageId: 11,
        publicReceiptEpoch: 'unclaimed:owner:1:0:a0',
      })
      view.unmount()

      // Pre-sales sheet: immediate personal read omits publicReceiptMessageId; after >=800ms commits eligible buyer message;
      // 403 revocation on receipt commit immediately evicts workbench.
      preSalesApi.listMerchantPreSales.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales.mockResolvedValue({
        conversationNo: 'MNPS20261224-RCPT',
        merchantId: 1,
        merchantName: '星河小店',
        buyer: { nickname: '售前买家', email: 'ps@test.local' },
        sourceType: 'shop',
        initialProduct: null,
        sourceProduct: null,
        status: 'open',
        storedStatus: 'open',
        closeReason: null,
        closedAt: null,
        graceCloseAt: null,
        receptionStatus: 'unclaimed',
        claimedBy: null,
        claimedAt: null,
        claimExpiresAt: null,
        serviceHoursText: null,
        unreadCount: 1,
        lastActivityAt: '2026-12-24T02:00:00Z',
        createdAt: '2026-12-24T02:00:00Z',
        buyerMessageEpoch: 1,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: false,
          canAssign: false,
          canResolve: false,
          canClose: true,
          canEscalate: false,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:1:0',
        },
        messages: [
          {
            id: 21,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorName: '售前买家',
            body: '售前买家截点后消息',
            eventCode: null,
            contextProductIdSnapshot: null,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            citedKnowledgeItemIds: null,
            createdAt: '2026-12-24T02:00:00Z',
          },
          {
            id: 22,
            kind: 'message',
            author: 'merchant',
            senderType: 'ai',
            authorName: 'AI 客服',
            body: 'AI 自动回复',
            eventCode: null,
            contextProductIdSnapshot: null,
            contextProduct: null,
            aiDisclosureVersion: null,
            knowledgeVersionId: 1,
            citedKnowledgeItemIds: null,
            createdAt: '2026-12-24T02:00:05Z',
          },
        ],
      })
      preSalesApi.markMerchantPreSalesRead
        .mockResolvedValueOnce({ conversationNo: 'MNPS20261224-RCPT', lastReadMessageId: 22, lastReadAt: '2026-12-24T02:00:06Z' })
        .mockRejectedValueOnce({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '客服资格已被撤销' } } } })

      render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=MNPS20261224-RCPT']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await screen.findByText('售前买家截点后消息')
      expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(1)
      expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledWith('MNPS20261224-RCPT', 22)

      await act(async () => { vi.advanceTimersByTime(900) })
      await waitFor(() => expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(2))
      expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenLastCalledWith('MNPS20261224-RCPT', 22, {
        publicReceiptMessageId: 21,
        publicReceiptEpoch: 'unclaimed:owner:1:0',
      })
      await waitFor(() => expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument())
    } finally {
      vi.useRealTimers()
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true, writable: true })
    }
  })

  it('evicts Shop A ticket immediately on same-page account switch to Shop B (zero Shop A receipt sent as Shop B) and halts cleanly on 404', async () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origInnerW = window.innerWidth
    const origInnerH = window.innerHeight
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect)

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.getAttribute('data-testid') === 'merchant-support-message-list') {
        return makeRect(600, 120, 560, 420)
      }
      if (this.textContent?.includes('SHOP-A-SECRET-MSG')) {
        return makeRect(620, 200, 300, 44)
      }
      if (this.textContent?.includes('TICKET-404-MSG')) {
        return makeRect(620, 200, 300, 44)
      }
      return makeRect(600, 0, 680, 800)
    }

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const makeUser = (id: number, merchantId: number, merchantName: string) => ({
        id,
        email: `shop-${merchantId}@test.local`,
        role: 'user' as const,
        status: 'active',
        points: 0,
        merchant: { id: merchantId, name: merchantName, status: 'active' },
        merchantStaff: null,
      })

      useAuthStore.setState({
        user: makeUser(101, 1, '甲店'),
        accessToken: 'tok-a',
        sessionId: 'sid-shop-a',
        isLoggedIn: true,
        authEpoch: 1,
      })

      api.getMemberSelf
        .mockResolvedValueOnce({ merchantId: 1, merchantName: '甲店', memberRole: 'owner', canWrite: true })
        .mockReturnValueOnce(new Promise(() => {})) // Shop B self loading
      api.listAssignableMembers.mockResolvedValue([])
      api.getMemberTicket.mockResolvedValueOnce({
        ticketNo: 'T-SHOP-A',
        category: 'delivery',
        subject: '甲店机密工单',
        status: 'open',
        buyer: { nickname: '甲店买家', email: 'ba@test.local' },
        assignee: null,
        order: null,
        escalatedAt: null,
        overdue: false,
        firstResponseDueAt: '2026-12-25T00:00:00Z',
        firstRespondedAt: null,
        createdAt: '2026-12-24T00:00:00Z',
        lastActivityAt: '2026-12-24T01:00:00Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: true,
          canAssign: true,
          canResolve: true,
          canClose: true,
          canEscalate: true,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:101:0:a0',
        },
        messages: [
          { id: 501, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: 'SHOP-A-SECRET-MSG', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
        ],
      })

      const view = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-SHOP-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await screen.findByText('SHOP-A-SECRET-MSG')
      const callsBeforeSwitch = api.markMemberTicketRead.mock.calls.length

      // Before 800ms elapses, switch auth session directly to Shop B on the same page
      await act(async () => { vi.advanceTimersByTime(400) })
      await act(async () => {
        useAuthStore.setState({
          user: makeUser(202, 2, '乙店'),
          accessToken: 'tok-b',
          sessionId: 'sid-shop-b',
          isLoggedIn: true,
          authEpoch: 2,
        })
      })

      // Shop A ticket MUST vanish synchronously and Shop B MUST NEVER send any receipt for T-SHOP-A
      expect(screen.queryByText('SHOP-A-SECRET-MSG')).toBeNull()
      await act(async () => { vi.advanceTimersByTime(1500) })
      expect(api.markMemberTicketRead).toHaveBeenCalledTimes(callsBeforeSwitch)
      view.unmount()

      // Part 2: 404 on receipt commit evicts sheet and halts any further submissions on scroll/typing
      vi.clearAllMocks()
      api.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
      api.listAssignableMembers.mockResolvedValue([])
      api.getMemberSelf.mockResolvedValue({ merchantId: 2, merchantName: '乙店', memberRole: 'owner', canWrite: true })
      api.getMemberTicket.mockResolvedValue({
        ticketNo: 'T-GONE-404',
        category: 'delivery',
        subject: '将删除工单',
        status: 'open',
        buyer: { nickname: '买家', email: 'b@test.local' },
        assignee: null,
        order: null,
        escalatedAt: null,
        overdue: false,
        firstResponseDueAt: '2026-12-25T00:00:00Z',
        firstRespondedAt: null,
        createdAt: '2026-12-24T00:00:00Z',
        lastActivityAt: '2026-12-24T01:00:00Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: true,
          canAssign: true,
          canResolve: true,
          canClose: true,
          canEscalate: true,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:202:0:a0',
        },
        messages: [
          { id: 601, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: 'TICKET-404-MSG', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
        ],
      })
      api.markMemberTicketRead
        .mockResolvedValueOnce({ ticketNo: 'T-GONE-404', lastReadMessageId: 601, lastReadAt: '2026-12-24T01:01:00Z' })
        .mockRejectedValueOnce({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '会话不存在' } } } })

      render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-GONE-404']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await screen.findByText('TICKET-404-MSG')
      await act(async () => { vi.advanceTimersByTime(900) })
      await waitFor(() => expect(api.markMemberTicketRead).toHaveBeenCalledTimes(2))
      expect(await screen.findByText('会话不存在或无权查看')).toBeInTheDocument()

      // Scrolling/resizing after 404 MUST NOT re-send /read
      await act(async () => {
        window.dispatchEvent(new Event('scroll'))
        vi.advanceTimersByTime(2000)
      })
      expect(api.markMemberTicketRead).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true, writable: true })
    }
  })

  it('P0-01: immediately closes open after-sales drawer, clears Shop 1 list/unread/CS summary/assignable members on same-session shop switch to Shop 2', async () => {
    useAuthStore.setState({
      user: {
        id: 55,
        email: 'staff55@test.local',
        role: 'user',
        status: 'active',
        points: 0,
        merchant: null,
        merchantStaff: { merchantId: 1, merchantName: 'SHOP-1' },
      },
      accessToken: 'tok-same-session',
      sessionId: 'sid-same-session',
      isLoggedIn: true,
      authEpoch: 1,
    })

    const makeShopTicket = (ticketNo: string, merchantName: string, body: string): MemberTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: `${merchantName}工单`,
      status: 'open',
      buyer: { id: 91, nickname: `${merchantName}-BUYER`, email: 'buyer@test.local' },
      assignee: null,
      claimedBy: { id: 55, nickname: 'Staff 55' },
      receptionStatus: 'human_active',
      order: { id: 1, orderNo: `ORD-${ticketNo}`, productNameSnapshot: `${merchantName}-PRODUCT`, offerNameSnapshot: '默认', price: 10, status: 'paid', createdAt: '2026-12-24T00:00:00Z' },
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-25T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-24T00:00:00Z',
      lastActivityAt: '2026-12-24T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      merchantName,
      receiptEffectiveAt: null,
      messages: [
        { id: 701, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body, eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
      ],
    })

    let resolveLateShop1List!: (v: unknown) => void
    let listCallCount = 0
    api.getMemberSelf
      .mockResolvedValueOnce({ merchantId: 1, merchantName: 'SHOP-1', memberRole: 'staff', canWrite: true })
      .mockResolvedValueOnce({ merchantId: 2, merchantName: 'SHOP-2', memberRole: 'staff', canWrite: true })
    api.getMerchantUnreadSummary
      .mockResolvedValueOnce({ preSalesUnread: 7, afterSalesUnread: 5, totalUnread: 12 })
      .mockReturnValue(new Promise(() => {}))
    api.getMerchantCsSummary
      .mockResolvedValueOnce({
        servicePeriod: { logicalStatus: 'active', remainingReplies: 88, endsAt: null },
        publishedKnowledge: { versionNo: 3, faqCount: 12, serviceHoursText: 'SHOP1-HOURS-ONLY' },
        switches: { aiPaused: false, preSalesAiEnabled: true, afterSalesAiEnabled: true },
      })
      .mockReturnValue(new Promise(() => {}))
    api.listAssignableMembers
      .mockResolvedValueOnce([{ id: 10, nickname: 'SHOP1-MEMBER', email: 'm1@test.local', role: 'staff' }])
      .mockReturnValue(new Promise(() => {})) // Shop 2 assignable members stays pending
    api.getMemberTicket.mockImplementation(async (ticketNo: string) => {
      if (ticketNo === 'T-SHOP1-1') return makeShopTicket('T-SHOP1-1', 'SHOP-1', 'SHOP1-TICKET-BODY')
      return makeShopTicket('T-SHOP2-1', 'SHOP-2', 'SHOP2-TICKET-BODY')
    })
    api.listMemberTickets.mockImplementation(() => {
      listCallCount += 1
      if (listCallCount === 1) {
        return Promise.resolve({
          items: [{
            ticketNo: 'T-SHOP1-1',
            subject: 'SHOP1-SECRET-TICKET',
            category: 'order',
            status: 'open',
            buyer: { id: 91, nickname: 'SHOP1-SECRET-BUYER', email: 'secret1@test.local' },
            assignee: null,
            order: { productNameSnapshot: 'SHOP1-SECRET-PRODUCT', orderNo: 'ORD-S1' },
            escalatedAt: null,
            overdue: false,
            lastActivityAt: '2026-12-24T01:00:00.000Z',
          }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      }
      if (listCallCount === 2) {
        return new Promise((resolve) => { resolveLateShop1List = resolve })
      }
      // Shop 2 list stays pending initially, then resolves when we open Shop 2's ticket
      if (listCallCount === 3) {
        return new Promise(() => {})
      }
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 20 })
    })

    let latestSearch = ''
    let navigateFn!: ReturnType<typeof useNavigate>
    function LocationProbe() {
      latestSearch = useLocation().search
      navigateFn = useNavigate()
      return null
    }

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-SHOP1-1']}>
        <LocationProbe />
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('SHOP1-SECRET-BUYER')).toBeInTheDocument()
    const shop1Sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(shop1Sheet).findByText('SHOP1-TICKET-BODY')).toBeInTheDocument()
    expect(await screen.findByRole('option', { name: 'SHOP1-MEMBER' })).toBeInTheDocument()
    expect(within(screen.getByTestId('merchant-channel-after-sales')).getByText('5')).toBeInTheDocument()
    expect(within(screen.getByTestId('merchant-channel-pre-sales')).getByText('7')).toBeInTheDocument()
    expect(screen.getByText(/SHOP1-HOURS-ONLY/)).toBeInTheDocument()

    // Trigger cs.merchant with the EXACT SAME login session; /self switches from SHOP-1 -> SHOP-2
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    expect(await screen.findByText(/SHOP-2/)).toBeInTheDocument()
    // 1) After-sales drawer MUST close and URL `ticket` param MUST be removed atomically
    expect(latestSearch).not.toContain('ticket=')
    expect(screen.queryByTestId('merchant-support-sheet')).toBeNull()
    expect(screen.queryByText('SHOP1-TICKET-BODY')).toBeNull()
    // 2) Shop 1 list rows, unread badges, and CS summary MUST vanish immediately while Shop 2 fetches are pending
    expect(screen.queryByText('SHOP1-SECRET-BUYER')).toBeNull()
    expect(screen.queryByText('SHOP1-SECRET-PRODUCT')).toBeNull()
    expect(within(screen.getByTestId('merchant-channel-after-sales')).queryByText('5')).toBeNull()
    expect(within(screen.getByTestId('merchant-channel-pre-sales')).queryByText('7')).toBeNull()
    expect(screen.queryByText(/SHOP1-HOURS-ONLY/)).toBeNull()
    expect(screen.queryByTestId('merchant-cs-status-strip')).toBeNull()

    // 3) No extra getMemberTicket('T-SHOP1-1') call may fire under Shop 2
    const shop1TicketCallsAfterSwitch = api.getMemberTicket.mock.calls.filter((args) => args[0] === 'T-SHOP1-1' && !args[1])
    expect(shop1TicketCallsAfterSwitch).toHaveLength(1)

    // 4) Late Shop 1 list response MUST be discarded
    await act(async () => {
      resolveLateShop1List({
        items: [{
          ticketNo: 'T-SHOP1-LATE',
          subject: 'SHOP1-LATE-LEAK',
          category: 'order',
          status: 'open',
          buyer: { id: 92, nickname: 'SHOP1-LATE-BUYER', email: 'late1@test.local' },
          assignee: null,
          order: null,
          escalatedAt: null,
          overdue: false,
          lastActivityAt: '2026-12-24T01:05:00.000Z',
        }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
    })
    expect(screen.queryByText('SHOP1-LATE-BUYER')).toBeNull()
    expect(screen.queryByText('SHOP1-LATE-LEAK')).toBeNull()

    // 5) In-place history navigation to a Shop 2 ticket on the SAME mounted workbench while Shop 2's
    // assignable members request is still pending MUST NOT leak SHOP1-MEMBER into Shop 2's select!
    await act(async () => {
      navigateFn('/merchant-support?ticket=T-SHOP2-1')
    })
    const sheet2 = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet2).findByText('SHOP2-TICKET-BODY')).toBeInTheDocument()
    const assigneeSelect = within(sheet2).getByLabelText('处理人')
    expect(assigneeSelect.textContent).toBe('未分派')
    expect(assigneeSelect.textContent).not.toContain('SHOP1-MEMBER')
  })

  it('P1-02: personal /read 404 immediately evicts both after-sales and pre-sales sheets and never sends publicReceiptMessageId', async () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origInnerW = window.innerWidth
    const origInnerH = window.innerHeight
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect)

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.getAttribute('data-testid') === 'merchant-support-message-list' || this.getAttribute('data-testid') === 'merchant-presales-message-list') {
        return makeRect(600, 120, 560, 420)
      }
      if (this.textContent?.includes('READ-404-BUYER-MSG')) {
        return makeRect(620, 200, 300, 44)
      }
      return makeRect(600, 0, 680, 800)
    }

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
      api.listAssignableMembers.mockResolvedValue([])
      api.getMemberTicket.mockResolvedValueOnce({
        ticketNo: 'T-PERSONAL-404',
        category: 'delivery',
        subject: '个人已读404工单',
        status: 'open',
        buyer: { nickname: '买家', email: 'b@test.local' },
        assignee: null,
        order: null,
        escalatedAt: null,
        overdue: false,
        firstResponseDueAt: '2026-12-25T00:00:00Z',
        firstRespondedAt: null,
        createdAt: '2026-12-24T00:00:00Z',
        lastActivityAt: '2026-12-24T01:00:00Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        messages: [
          { id: 601, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: 'READ-404-BUYER-MSG', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
        ],
      })
      api.markMemberTicketRead.mockRejectedValueOnce({
        response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '会话已不存在' } } },
      })

      const view1 = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-PERSONAL-404']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      expect(await screen.findByText('会话不存在或无权查看')).toBeInTheDocument()
      await act(async () => { vi.advanceTimersByTime(1200) })
      // Strictly 1 personal /read call; ZERO publicReceiptMessageId calls
      expect(api.markMemberTicketRead).toHaveBeenCalledTimes(1)
      expect(api.markMemberTicketRead).toHaveBeenCalledWith('T-PERSONAL-404', 601)
      view1.unmount()

      // Same check for MerchantPreSalesSheet
      preSalesApi.listMerchantPreSales.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales.mockResolvedValueOnce({
        conversationNo: 'MNPS-PERSONAL-404',
        merchantId: 1,
        merchantName: '星河小店',
        buyer: { nickname: '买家', email: 'ps@test.local' },
        sourceType: 'shop',
        initialProduct: null,
        sourceProduct: null,
        status: 'open',
        storedStatus: 'open',
        closeReason: null,
        closedAt: null,
        graceCloseAt: null,
        receptionStatus: 'unclaimed',
        claimedBy: null,
        claimedAt: null,
        claimExpiresAt: null,
        serviceHoursText: null,
        unreadCount: 1,
        lastActivityAt: '2026-12-24T01:00:00Z',
        createdAt: '2026-12-24T01:00:00Z',
        buyerMessageEpoch: 1,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: false,
          canAssign: false,
          canResolve: false,
          canClose: true,
          canEscalate: false,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:1:0',
        },
        messages: [
          {
            id: 601,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            authorName: '买家',
            body: 'READ-404-BUYER-MSG',
            eventCode: null,
            contextProductIdSnapshot: null,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            citedKnowledgeItemIds: null,
            createdAt: '2026-12-24T01:00:00Z',
          },
        ],
      })
      preSalesApi.markMerchantPreSalesRead.mockRejectedValueOnce({
        response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '咨询已不存在' } } },
      })

      render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=MNPS-PERSONAL-404']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      expect(await screen.findByText('售前咨询不存在或无权查看')).toBeInTheDocument()
      await act(async () => { vi.advanceTimersByTime(1200) })
      expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(1)
      expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledWith('MNPS-PERSONAL-404', 601)
    } finally {
      vi.useRealTimers()
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true, writable: true })
    }
  })

  it('P2-01: a delayed claim response with stale receiptEffectiveAt never re-enables dwell after a newer cs.merchant sync observed receiptEffectiveAt=null', async () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const origInnerW = window.innerWidth
    const origInnerH = window.innerHeight
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect)

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.getAttribute('data-testid') === 'merchant-support-message-list' || this.getAttribute('data-testid') === 'merchant-presales-message-list') {
        return makeRect(600, 120, 560, 420)
      }
      if (this.textContent?.includes('KILLSWITCH-RACE-MSG')) {
        return makeRect(620, 200, 300, 44)
      }
      return makeRect(600, 0, 680, 800)
    }

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
      api.listAssignableMembers.mockResolvedValue([])

      // 1) After-sales ConversationSheet
      const baseTicket: MemberTicket = {
        ticketNo: 'T-KILL-RACE',
        channel: 'merchant',
        requesterRole: 'user',
        category: 'delivery',
        subject: '开关竞态工单',
        status: 'open',
        buyer: { id: 10, nickname: '买家', email: 'b@test.local' },
        assignee: null,
        claimedBy: null,
        receptionStatus: 'unclaimed',
        order: null,
        escalatedAt: null,
        overdue: false,
        firstResponseDueAt: '2026-12-25T00:00:00Z',
        firstRespondedAt: null,
        createdAt: '2026-12-24T00:00:00Z',
        lastActivityAt: '2026-12-24T01:00:00Z',
        resolvedAt: null,
        autoCloseAt: null,
        closedAt: null,
        merchantName: '星河小店',
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        messages: [
          { id: 601, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: 'KILLSWITCH-RACE-MSG', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
        ],
      }
      let resolveSupportClaim!: (v: MemberTicket) => void
      api.getMemberTicket
        .mockResolvedValueOnce(baseTicket)
        .mockResolvedValueOnce({ ...baseTicket, receiptEffectiveAt: null, messages: [] })
      api.claimMemberTicket.mockReturnValueOnce(new Promise<MemberTicket>((r) => { resolveSupportClaim = r }))

      const view1 = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-KILL-RACE']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await screen.findByText('KILLSWITCH-RACE-MSG')
      await act(async () => { vi.advanceTimersByTime(300) })

      // Click Claim (starts before sync, stays pending with stale non-null receiptEffectiveAt)
      fireEvent.click(screen.getByTestId('merchant-ticket-claim'))
      await waitFor(() => expect(api.claimMemberTicket).toHaveBeenCalledTimes(1))

      // cs.merchant sync observes admin kill-switch OFF (`receiptEffectiveAt: null`)
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(api.getMemberTicket).toHaveBeenCalledTimes(2))

      // Wait >800ms -> zero publicReceiptMessageId
      await act(async () => { vi.advanceTimersByTime(1000) })
      expect(api.markMemberTicketRead.mock.calls.some((args) => args[2]?.publicReceiptMessageId !== undefined)).toBe(false)

      // Delayed earlier claim resolves with stale non-null receiptEffectiveAt -> MUST NOT re-enable dwell,
      // while STILL applying the successful claim's receptionStatus & claimedBy!
      await act(async () => {
        resolveSupportClaim({
          ...baseTicket,
          claimedBy: { id: 1, nickname: '店主' },
          receptionStatus: 'human_active',
          lastActivityAt: '2026-12-24T01:02:00Z',
          receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        })
      })
      expect(screen.getByTestId('merchant-ticket-reception')).toHaveTextContent('人工客服接待中 · 店主')
      await act(async () => { vi.advanceTimersByTime(1200) })
      expect(api.markMemberTicketRead.mock.calls.some((args) => args[2]?.publicReceiptMessageId !== undefined)).toBe(false)
      view1.unmount()

      // 2) Pre-sales MerchantPreSalesSheet
      const basePreSales = {
        conversationNo: 'MNPS-KILL-RACE',
        merchantId: 1,
        merchantName: '星河小店',
        buyer: { nickname: '买家', email: 'ps@test.local' },
        sourceType: 'shop' as const,
        initialProduct: null,
        sourceProduct: null,
        status: 'open' as const,
        storedStatus: 'open' as const,
        closeReason: null,
        closedAt: null,
        graceCloseAt: null,
        receptionStatus: 'unclaimed' as const,
        claimedBy: null,
        claimedAt: null,
        claimExpiresAt: null,
        serviceHoursText: null,
        unreadCount: 1,
        lastActivityAt: '2026-12-24T01:00:00Z',
        createdAt: '2026-12-24T01:00:00Z',
        buyerMessageEpoch: 1,
        receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        viewerAccess: {
          mode: 'owner_handler',
          sharedReadEnabled: false,
          canReadFullText: true,
          canClaim: true,
          canRelease: false,
          canTakeover: false,
          canReplyPublic: true,
          canPostInternalNote: false,
          canAssign: false,
          canResolve: false,
          canClose: true,
          canEscalate: false,
          canEmitPublicReceipt: true,
          publicReceiptEpoch: 'unclaimed:owner:1:0',
        },
        messages: [
          {
            id: 601,
            kind: 'message' as const,
            author: 'buyer' as const,
            senderType: 'human' as const,
            authorName: '买家',
            body: 'KILLSWITCH-RACE-MSG',
            eventCode: null,
            contextProductIdSnapshot: null,
            contextProduct: null,
            aiDisclosureVersion: '1.2',
            knowledgeVersionId: null,
            citedKnowledgeItemIds: null,
            createdAt: '2026-12-24T01:00:00Z',
          },
        ],
      }
      let resolvePreSalesClaim!: (v: typeof basePreSales) => void
      preSalesApi.listMerchantPreSales.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales
        .mockResolvedValueOnce(basePreSales)
        .mockResolvedValueOnce({ ...basePreSales, receiptEffectiveAt: null, messages: [] })
      preSalesApi.claimMerchantPreSales.mockReturnValueOnce(new Promise((r) => { resolvePreSalesClaim = r }))

      render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=MNPS-KILL-RACE']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await screen.findByText('KILLSWITCH-RACE-MSG')
      await act(async () => { vi.advanceTimersByTime(300) })

      fireEvent.click(screen.getByTestId('merchant-pre-sales-claim'))
      await waitFor(() => expect(preSalesApi.claimMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))

      await act(async () => { vi.advanceTimersByTime(1000) })
      expect(preSalesApi.markMerchantPreSalesRead.mock.calls.some((args) => args[2]?.publicReceiptMessageId !== undefined)).toBe(false)

      // Delayed earlier pre-sales claim (keeps lastActivityAt unchanged per D5/P2-01!) MUST keep dwell off
      // while STILL updating receptionStatus & claimedBy!
      await act(async () => {
        resolvePreSalesClaim({
          ...basePreSales,
          claimedBy: { id: 1, nickname: '店主' },
          receptionStatus: 'human_active',
          receiptEffectiveAt: '2026-12-23T00:00:00+08:00',
        })
      })
      expect(screen.getByTestId('merchant-pre-sales-reception')).toHaveTextContent('人工客服接待中 · 店主')
      await act(async () => { vi.advanceTimersByTime(1200) })
      expect(preSalesApi.markMerchantPreSalesRead.mock.calls.some((args) => args[2]?.publicReceiptMessageId !== undefined)).toBe(false)
    } finally {
      vi.useRealTimers()
      HTMLElement.prototype.getBoundingClientRect = origGetRect
      Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true, writable: true })
    }
  })

  it('R4-P2: preserves in-flight assignable members response when a cs.merchant background incremental sync runs during same-shop ticket switch', async () => {
    const makeTicket = (ticketNo: string, msgId: number, body: string): MemberTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: `工单 ${ticketNo}`,
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      claimedBy: null,
      receptionStatus: 'unclaimed',
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-25T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-24T00:00:00Z',
      lastActivityAt: '2026-12-24T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      merchantName: '星河小店',
      receiptEffectiveAt: null,
      messages: [
        { id: msgId, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body, eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
      ],
    })

    let resolveMembersB!: (v: Array<{ id: number; nickname: string; email: string; role: 'owner' | 'staff' }>) => void
    let navigateFn!: ReturnType<typeof useNavigate>
    function NavProbe() {
      navigateFn = useNavigate()
      return null
    }

    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.listAssignableMembers
      .mockResolvedValueOnce([{ id: 10, nickname: 'SHOP1-MEMBER', email: 'm1@test.local', role: 'staff' }])
      .mockReturnValueOnce(new Promise((resolve) => { resolveMembersB = resolve }))
    api.getMemberTicket.mockImplementation(async (ticketNo: string, opts?: { afterMessageId?: number }) => {
      if (ticketNo === 'T-SAME-A') return makeTicket('T-SAME-A', 701, '工单A消息')
      if (opts?.afterMessageId) return { ...makeTicket('T-SAME-B', 702, '工单B消息'), messages: [] }
      return makeTicket('T-SAME-B', 702, '工单B消息')
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-SAME-A']}>
        <NavProbe />
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('工单A消息')).toBeInTheDocument()
    expect(await within(sheet).findByRole('option', { name: 'SHOP1-MEMBER' })).toBeInTheDocument()

    // Switch to same-shop Ticket B while its listAssignableMembers request stays pending
    await act(async () => {
      navigateFn('/merchant-support?ticket=T-SAME-B')
    })
    expect(await within(sheet).findByText('工单B消息')).toBeInTheDocument()
    expect(api.listAssignableMembers).toHaveBeenCalledTimes(2)

    // Background cs.merchant incremental sync runs BEFORE Ticket B's members request resolves
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() =>
      expect(api.getMemberTicket).toHaveBeenCalledWith('T-SAME-B', { afterMessageId: 702 }),
    )

    // Now Ticket B's members response resolves -> MUST populate assignee select rather than being discarded!
    await act(async () => {
      resolveMembersB([{ id: 10, nickname: 'SHOP1-MEMBER', email: 'm1@test.local', role: 'staff' }])
    })
    expect(await within(sheet).findByRole('option', { name: 'SHOP1-MEMBER' })).toBeInTheDocument()
  })

  it('R5-P2: loads assignable members once when a cs.merchant background detail GET resolves before the initial foreground detail GET', async () => {
    const makeTicket = (ticketNo: string, msgId: number, body: string): MemberTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: `工单 ${ticketNo}`,
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'buyer@test.local' },
      assignee: null,
      claimedBy: null,
      receptionStatus: 'unclaimed',
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-25T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-24T00:00:00Z',
      lastActivityAt: '2026-12-24T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      merchantName: '星河小店',
      receiptEffectiveAt: null,
      messages: [
        { id: msgId, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body, eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
      ],
    })

    let resolveInitialB!: (v: MemberTicket) => void
    let bGetCount = 0
    let navigateFn!: ReturnType<typeof useNavigate>
    function NavProbe() {
      navigateFn = useNavigate()
      return null
    }

    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.listAssignableMembers.mockResolvedValue([{ id: 10, nickname: 'VALID-A', email: 'a@test.local', role: 'staff' }])
    api.getMemberTicket.mockImplementation(async (ticketNo: string, opts?: { afterMessageId?: number }) => {
      if (ticketNo === 'T-EARLY-A') return makeTicket('T-EARLY-A', 701, '工单A首消息')
      bGetCount += 1
      if (bGetCount === 1) {
        return new Promise<MemberTicket>((resolve) => { resolveInitialB = resolve })
      }
      if (opts?.afterMessageId) {
        return { ...makeTicket('T-EARLY-B', 702, '工单B首消息'), messages: [] }
      }
      return makeTicket('T-EARLY-B', 702, '工单B首消息')
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-EARLY-A']}>
        <NavProbe />
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('工单A首消息')).toBeInTheDocument()
    expect(await within(sheet).findByRole('option', { name: 'VALID-A' })).toBeInTheDocument()
    expect(api.listAssignableMembers).toHaveBeenCalledTimes(1)

    // Switch to Ticket B — its initial foreground GET stays suspended
    await act(async () => {
      navigateFn('/merchant-support?ticket=T-EARLY-B')
    })
    await waitFor(() => expect(bGetCount).toBe(1))

    // cs.merchant background GET fires and resolves BEFORE initial foreground GET
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(await within(sheet).findByText('工单B首消息')).toBeInTheDocument()
    expect(await within(sheet).findByRole('option', { name: 'VALID-A' })).toBeInTheDocument()
    expect(api.listAssignableMembers).toHaveBeenCalledTimes(2)

    // Release stale initial foreground GET + run another incremental sync -> members remain populated without duplicate fetches
    await act(async () => {
      resolveInitialB(makeTicket('T-EARLY-B', 702, '工单B首消息'))
    })
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() =>
      expect(api.getMemberTicket).toHaveBeenCalledWith('T-EARLY-B', { afterMessageId: 702 }),
    )
    expect(within(sheet).getByRole('option', { name: 'VALID-A' })).toBeInTheDocument()
    expect(api.listAssignableMembers).toHaveBeenCalledTimes(2)
  })

  it('R6-P2: resets personal read cursor on 404 so re-authorization with the same message ID resumes personal /read once without duplicating on later syncs', async () => {
    api.getMemberSelf.mockResolvedValue({ merchantId: 1, merchantName: '星河小店', memberRole: 'owner', canWrite: true })
    api.listAssignableMembers.mockResolvedValue([])

    // 1) After-sales ConversationSheet
    const ticket601: MemberTicket = {
      ticketNo: 'T-REAUTH-601',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: '404重授权售后工单',
      status: 'open',
      buyer: { id: 10, nickname: '买家', email: 'b@test.local' },
      assignee: null,
      claimedBy: null,
      receptionStatus: 'unclaimed',
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-25T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-24T00:00:00Z',
      lastActivityAt: '2026-12-24T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      merchantName: '星河小店',
      receiptEffectiveAt: null,
      messages: [
        { id: 601, kind: 'message', visibility: 'public', author: 'buyer', senderType: 'human', authorName: null, body: 'REAUTH-SUPPORT-601', eventCode: null, createdAt: '2026-12-24T01:00:00Z', attachments: [] },
      ],
    }
    api.getMemberTicket
      .mockResolvedValueOnce(ticket601)
      .mockResolvedValueOnce(ticket601)
      .mockResolvedValueOnce({ ...ticket601, messages: [] })
    api.markMemberTicketRead
      .mockRejectedValueOnce({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '暂无权限' } } } })
      .mockResolvedValue({ ticketNo: 'T-REAUTH-601', lastReadMessageId: 601, lastReadAt: '2026-12-24T01:05:00Z' })

    const view1 = render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-REAUTH-601']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Personal /read(601) returns 404 -> evicted to notFound; visibilitychange while evicted does NOT retry
    expect(await screen.findByText('会话不存在或无权查看')).toBeInTheDocument()
    expect(api.markMemberTicketRead).toHaveBeenCalledTimes(1)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(api.markMemberTicketRead).toHaveBeenCalledTimes(1)

    // Re-authorization via cs.merchant background GET 200 with same #601 -> MUST submit personal /read(601) again!
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(await screen.findByText('REAUTH-SUPPORT-601')).toBeInTheDocument()
    await waitFor(() => expect(api.markMemberTicketRead).toHaveBeenCalledTimes(2))
    expect(api.markMemberTicketRead).toHaveBeenLastCalledWith('T-REAUTH-601', 601)

    // Subsequent incremental sync + visibilitychange with same #601 MUST NOT duplicate personal /read!
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(api.getMemberTicket).toHaveBeenCalledTimes(3))
    expect(api.markMemberTicketRead).toHaveBeenCalledTimes(2)
    view1.unmount()

    // 2) Pre-sales MerchantPreSalesSheet
    const preSales601 = {
      conversationNo: 'MNPS-REAUTH-601',
      merchantId: 1,
      merchantName: '星河小店',
      buyer: { nickname: '买家', email: 'ps@test.local' },
      sourceType: 'shop' as const,
      initialProduct: null,
      sourceProduct: null,
      status: 'open' as const,
      storedStatus: 'open' as const,
      closeReason: null,
      closedAt: null,
      graceCloseAt: null,
      receptionStatus: 'unclaimed' as const,
      claimedBy: null,
      claimedAt: null,
      claimExpiresAt: null,
      serviceHoursText: null,
      unreadCount: 1,
      lastActivityAt: '2026-12-24T01:00:00Z',
      createdAt: '2026-12-24T01:00:00Z',
      buyerMessageEpoch: 1,
      receiptEffectiveAt: null,
      messages: [
        {
          id: 601,
          kind: 'message' as const,
          author: 'buyer' as const,
          senderType: 'human' as const,
          authorName: '买家',
          body: 'REAUTH-PRESALES-601',
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: '1.2',
          knowledgeVersionId: null,
          citedKnowledgeItemIds: null,
          createdAt: '2026-12-24T01:00:00Z',
        },
      ],
    }
    preSalesApi.listMerchantPreSales.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    preSalesApi.getMerchantPreSales
      .mockResolvedValueOnce(preSales601)
      .mockResolvedValueOnce(preSales601)
      .mockResolvedValueOnce({ ...preSales601, messages: [] })
    preSalesApi.markMerchantPreSalesRead
      .mockRejectedValueOnce({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '暂无权限' } } } })
      .mockResolvedValue({ conversationNo: 'MNPS-REAUTH-601', lastReadMessageId: 601, lastReadAt: '2026-12-24T01:05:00Z' })

    render(
      <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=MNPS-REAUTH-601']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('售前咨询不存在或无权查看')).toBeInTheDocument()
    expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(1)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(1)

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(await screen.findByText('REAUTH-PRESALES-601')).toBeInTheDocument()
    await waitFor(() => expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(2))
    expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenLastCalledWith('MNPS-REAUTH-601', 601)

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3))
    expect(preSalesApi.markMerchantPreSalesRead).toHaveBeenCalledTimes(2)
  })
})
