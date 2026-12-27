import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantSupportPage from '../../pages/MerchantSupportPage'
import MerchantPreSalesSheet from './MerchantPreSalesSheet'
import type { MemberTicket, MerchantMemberSelf, PreSalesMerchantDetail, ViewerAccess } from '../../types/support'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import { getInvalidationScheduler } from '../../realtime/runtime'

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
  markMemberTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '', publicReceiptMessageId: null }),
  updateDutyStatus: vi.fn(),
  getMerchantTeamSettings: vi.fn(),
  updateMerchantSharedRead: vi.fn(),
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
      self: { userId: 7, dutyStatus: 'active', dutyTenureKey: input.expectedTenureKey, isConnected: null, activeLeaseCount: null, presenceState: 'unknown' },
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
    self: { userId: 7, dutyStatus: 'active', dutyTenureKey: 'm:1:owner', isConnected: null, activeLeaseCount: null, presenceState: 'unknown' },
    members: [],
  }),
}))
vi.mock('../../api/merchantSupport', () => api)

const preSalesApi = vi.hoisted(() => ({
  listMerchantPreSales: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 }),
  getMerchantPreSales: vi.fn(),
  claimMerchantPreSales: vi.fn(),
  releaseMerchantPreSales: vi.fn(),
  replyMerchantPreSales: vi.fn(),
  closeMerchantPreSales: vi.fn(),
  markMerchantPreSalesRead: vi.fn().mockResolvedValue({ conversationNo: '', lastReadMessageId: 0, lastReadAt: '', publicReceiptMessageId: null }),
}))
vi.mock('../../api/preSales', () => preSalesApi)
vi.mock('../../api/auth', () => ({ fetchMeWithRoleHealing: vi.fn() }))

function makeViewerAccess(overrides: Partial<ViewerAccess> = {}): ViewerAccess {
  return {
    mode: 'handler',
    sharedReadEnabled: false,
    canReadFullText: true,
    canReplyPublic: true,
    canPostInternalNote: true,
    canClaim: false,
    canTakeover: false,
    canRelease: true,
    canAssign: true,
    canResolve: true,
    canClose: true,
    canEscalate: true,
    canEmitPublicReceipt: true,
    publicReceiptEpoch: 'claim:7:1',
    ...overrides,
  }
}

function makeTicket(overrides: Partial<MemberTicket> = {}): MemberTicket {
  return {
    accessState: 'full',
    ticketNo: 'MNTK-P1-1',
    category: 'order',
    subject: 'P1 测试工单',
    status: 'open',
    buyer: { email: 'b***@test.local', nickname: '测试买家' },
    assignee: null,
    claimedBy: { id: 7, nickname: '客服A' },
    receptionStatus: 'human_active',
    order: {
      id: 1,
      orderNo: 'ORD-P1-1',
      productNameSnapshot: 'P1 测试商品',
      offerNameSnapshot: '默认规格',
      price: 100,
      status: 'delivered',
      deliveryModeSnapshot: 'manual_service',
      createdAt: '2026-12-26T01:00:00.000Z',
    },
    escalatedAt: null,
    firstResponseDueAt: '2026-12-27T01:00:00.000Z',
    firstRespondedAt: null,
    overdue: false,
    createdAt: '2026-12-26T01:00:00.000Z',
    lastActivityAt: '2026-12-26T02:00:00.000Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    receiptEffectiveAt: '2026-12-23T00:00:00.000Z',
    viewerAccess: makeViewerAccess(),
    messages: [
      {
        id: 101,
        kind: 'message',
        visibility: 'public',
        author: 'buyer',
        senderType: 'human',
        authorName: null,
        body: '敏感历史正文-PRIVATE-101',
        eventCode: null,
        createdAt: '2026-12-26T02:00:00.000Z',
        attachments: [{ id: 501, mimeType: 'image/png', size: 128 }],
      },
    ],
    ...overrides,
  }
}

function makePreSalesDetail(overrides: Partial<PreSalesMerchantDetail> = {}): PreSalesMerchantDetail {
  return {
    accessState: 'full',
    conversationNo: 'MNPS-P1-1',
    merchantId: 1,
    merchantName: '星河小店',
    buyer: { email: 'b***@test.local', nickname: '测试买家' },
    sourceType: 'shop',
    initialProduct: null,
    sourceProduct: null,
    status: 'open',
    storedStatus: 'open',
    closeReason: null,
    closedAt: null,
    graceCloseAt: null,
    receptionStatus: 'human_active',
    claimedBy: { id: 8, nickname: '客服B' },
    claimedAt: '2026-12-26T01:00:00.000Z',
    claimExpiresAt: '2026-12-26T02:00:00.000Z',
    serviceHoursText: null,
    unreadCount: 1,
    lastActivityAt: '2026-12-26T02:00:00.000Z',
    createdAt: '2026-12-26T01:00:00.000Z',
    buyerMessageEpoch: 1,
    receiptEffectiveAt: '2026-12-23T00:00:00.000Z',
    viewerAccess: makeViewerAccess({
      mode: 'shared_readonly',
      sharedReadEnabled: true,
      canReplyPublic: false,
      canPostInternalNote: false,
      canRelease: false,
      canAssign: false,
      canResolve: false,
      canClose: false,
      canEscalate: false,
      canEmitPublicReceipt: false,
      publicReceiptEpoch: null,
    }),
    messages: [
      {
        id: 201,
        kind: 'message',
        author: 'buyer',
        senderType: 'human',
        authorName: null,
        body: '售前敏感消息-201',
        eventCode: null,
        contextProductIdSnapshot: null,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        citedKnowledgeItemIds: null,
        createdAt: '2026-12-26T02:00:00.000Z',
      },
    ],
    ...overrides,
  }
}

describe('Multi-CS P1 frontend controls, cache purge and bystander suppression', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      user: {
        id: 7,
        email: 'staff7@test.local',
        role: 'user',
        status: 'active',
        points: 0,
        merchant: null,
        merchantStaff: { merchantId: 1, merchantName: '星河小店' },
      },
      accessToken: 'tok-p1',
      sessionId: 'sid-p1',
      isLoggedIn: true,
      authEpoch: 1,
    })
    useAppStore.setState(useAppStore.getInitialState())
    api.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    api.listAssignableMembers.mockResolvedValue([])
    api.getMerchantTeamSettings.mockResolvedValue({
      sharedReadEnabled: false,
      updatedAt: null,
      updatedBy: null,
      canEnableSharedRead: true,
      recentAudits: [],
    })
    api.fetchMemberAttachment.mockResolvedValue(new Blob(['img'], { type: 'image/png' }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows read-only history.read owner to open StaffSheet and disable shared-read without calling getStaffOverview', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '只读老店',
      memberRole: 'owner',
      canWrite: false,
      canManageTeamPolicy: true,
      sharedReadEnabled: true,
      dutyStatus: 'offline',
      dutyStatusVersion: 0,
      dutyTenureKey: 'm:1:owner',
      dutyStatusUpdatedAt: null,
    })
    api.getMerchantTeamSettings.mockResolvedValue({
      sharedReadEnabled: true,
      updatedAt: '2026-12-26T01:00:00.000Z',
      updatedBy: { id: 7, nickname: '店主' },
      canEnableSharedRead: false,
      recentAudits: [
        {
          id: 1,
          action: 'shared_read_toggled',
          previousMode: 'strict',
          nextMode: 'shared_read',
          targetRef: null,
          previousClaimant: null,
          nextClaimant: null,
          reasonCode: 'owner_enable_collaboration',
          actor: { id: 7, nickname: '店主' },
          createdAt: '2026-12-26T01:00:00.000Z',
        },
      ],
    })
    api.updateMerchantSharedRead.mockResolvedValue({
      sharedReadEnabled: false,
      updatedAt: '2026-12-26T02:00:00.000Z',
      updatedBy: { id: 7, nickname: '店主' },
      canEnableSharedRead: false,
      recentAudits: [],
      changed: true,
    })

    render(<MemoryRouter initialEntries={['/merchant-support']}><MerchantSupportPage /></MemoryRouter>)

    const staffBtn = await screen.findByTestId('merchant-support-staff')
    fireEvent.click(staffBtn)
    expect(await screen.findByTestId('merchant-shared-read-control')).toBeInTheDocument()
    expect(api.getStaffOverview).not.toHaveBeenCalled()
    expect(screen.getByTestId('merchant-shared-read-audits')).toHaveTextContent('开启同店共享只读')

    fireEvent.click(screen.getByTestId('merchant-shared-read-disable'))
    fireEvent.click(await screen.findByRole('button', { name: '确认关闭' }))
    await waitFor(() => {
      expect(api.updateMerchantSharedRead).toHaveBeenCalledWith({
        enabled: false,
        reasonCode: 'owner_disable_strict_default',
      })
    })
  })

  it('sends dual CAS expectedVersion + expectedTenureKey when going offline with releaseActiveClaims=true', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      canManageTeamPolicy: false,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 3,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
    })
    api.updateDutyStatus.mockResolvedValue({
      dutyStatus: 'offline',
      statusUpdatedAt: '2026-12-26T02:00:00.000Z',
      version: 4,
      dutyTenureKey: 'm:1:staff:19',
      releasedPreSalesCount: 1,
      releasedAfterSalesCount: 2,
    })

    render(<MemoryRouter initialEntries={['/merchant-support']}><MerchantSupportPage /></MemoryRouter>)
    expect(await screen.findByTestId('merchant-cs-duty-badge')).toHaveTextContent('接待中')

    fireEvent.click(screen.getByTestId('merchant-duty-offline'))
    expect(await screen.findByTestId('merchant-duty-offline-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('merchant-duty-offline-confirm'))

    await waitFor(() => {
      expect(api.updateDutyStatus).toHaveBeenCalledWith({
        dutyStatus: 'offline',
        releaseActiveClaims: true,
        expectedVersion: 3,
        expectedTenureKey: 'm:1:staff:19',
      })
    })
  })

  it('shows StrictModeClaimRequiredCard on 403 CONVERSATION_CLAIM_REQUIRED without evicting shop workbench and supports one-click activate+claim', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'offline',
      dutyStatusVersion: 0,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: null,
    })
    api.getMemberTicket.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '严格模式下请先认领该售后会话后再查看全文' } },
      },
    })
    api.updateDutyStatus.mockResolvedValueOnce({
      dutyStatus: 'active',
      statusUpdatedAt: '2026-12-26T02:00:00.000Z',
      version: 1,
      dutyTenureKey: 'm:1:staff:19',
      releasedPreSalesCount: 0,
      releasedAfterSalesCount: 0,
    })
    api.claimMemberTicket.mockResolvedValueOnce(makeTicket())

    render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

    // Must NOT evict workbench into fatal error
    expect(await screen.findByTestId('merchant-ticket-claim-required')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-support-fatal')).toBeNull()

    fireEvent.click(screen.getByTestId('merchant-ticket-claim-required-activate'))
    await waitFor(() => {
      expect(api.updateDutyStatus).toHaveBeenCalledWith({
        dutyStatus: 'active',
        expectedVersion: 0,
        expectedTenureKey: 'm:1:staff:19',
      })
      expect(api.claimMemberTicket).toHaveBeenCalledWith('MNTK-P1-1')
    })
    expect(await screen.findByText('敏感历史正文-PRIVATE-101')).toBeInTheDocument()
  })

  it('P0-03: purges full-text DOM and revokes Blob URLs immediately when release returns redacted_after_action', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-p1-att')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      api.getMemberSelf.mockResolvedValue({
        merchantId: 1,
        merchantName: '星河小店',
        memberRole: 'staff',
        canWrite: true,
        sharedReadEnabled: false,
        dutyStatus: 'active',
        dutyStatusVersion: 1,
        dutyTenureKey: 'm:1:staff:19',
        dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
      })
      api.getMemberTicket.mockResolvedValueOnce(makeTicket())
      api.releaseMemberTicket.mockResolvedValueOnce({
        accessState: 'redacted_after_action',
        action: 'released',
        ticketNo: 'MNTK-P1-1',
        status: 'open',
        receptionStatus: 'waiting_human',
        viewerAccess: makeViewerAccess({
          mode: 'claimable',
          canReadFullText: false,
          canReplyPublic: false,
          canPostInternalNote: false,
          canClaim: true,
          canRelease: false,
          canEmitPublicReceipt: false,
          publicReceiptEpoch: null,
        }),
      })

      render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

      expect(await screen.findByText('敏感历史正文-PRIVATE-101')).toBeInTheDocument()
      await waitFor(() => expect(createObjectURL).toHaveBeenCalled())

      fireEvent.click(screen.getByTestId('merchant-ticket-release'))

      await waitFor(() => {
        expect(screen.queryByText('敏感历史正文-PRIVATE-101')).not.toBeInTheDocument()
        expect(screen.queryByTestId('merchant-support-sheet')).toBeNull()
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-p1-att')
      })
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('opens owner takeover dialog on canonical ALREADY_CLAIMED and does NOT evict shop on single-conversation 403 subcodes', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'owner',
      canWrite: true,
      canManageTeamPolicy: true,
      sharedReadEnabled: true,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:owner',
      dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
    })
    api.getMemberTicket.mockResolvedValue(
      makeTicket({
        claimedBy: { id: 9, nickname: '客服乙' },
        viewerAccess: makeViewerAccess({
          mode: 'owner_supervision',
          sharedReadEnabled: true,
          canClaim: true,
          canTakeover: true,
          canReplyPublic: false,
          canEmitPublicReceipt: false,
          publicReceiptEpoch: null,
        }),
      }),
    )
    api.claimMemberTicket
      .mockRejectedValueOnce({
        response: { status: 409, data: { error: { code: 'ALREADY_CLAIMED', message: '该会话当前由其他客服接待中' } } },
      })
      .mockResolvedValueOnce(makeTicket({ claimedBy: { id: 7, nickname: '店主' } }))

    render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(within(sheet).getByTestId('merchant-ticket-bystander-banner')).toHaveTextContent('不会触发买家侧「商家已读」')
    fireEvent.click(within(sheet).getByTestId('merchant-ticket-claim'))

    expect(await screen.findByText('确认接管当前会话？')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    await waitFor(() => {
      expect(api.claimMemberTicket).toHaveBeenCalledWith('MNTK-P1-1', { takeover: true })
    })
    expect(screen.queryByTestId('merchant-support-fatal')).toBeNull()
  })

  it('suppresses public read receipts completely in shared_readonly bystander mode on pre-sales sheet', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: true,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
    })
    preSalesApi.getMerchantPreSales.mockResolvedValue(makePreSalesDetail())

    render(<MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=MNPS-P1-1']}><MerchantSupportPage /></MemoryRouter>)

    const sheet = await screen.findByTestId('merchant-pre-sales-sheet')
    expect(within(sheet).getByTestId('merchant-pre-sales-bystander-banner')).toHaveTextContent('旁观浏览仅用于查看全文')
    expect(within(sheet).queryByTestId('merchant-pre-sales-reply-form')).toBeNull()
    expect(within(sheet).queryByTestId('merchant-pre-sales-close')).toBeNull()

    await act(async () => {
      await new Promise((r) => setTimeout(r, 950))
    })

    // Personal /read may fire WITHOUT publicReceiptMessageId; NEVER with publicReceiptMessageId!
    const publicReceiptCalls = preSalesApi.markMerchantPreSalesRead.mock.calls.filter(
      (call) => Boolean((call[2] as { publicReceiptMessageId?: number } | undefined)?.publicReceiptMessageId),
    )
    expect(publicReceiptCalls).toHaveLength(0)
  })

  it('P0-01: synchronously purges open MerchantPreSalesSheet full-text on sharedReadEnabled true->false and dutyTenureKey change even when refresh fails or old GET returns late', async () => {
    let resolveLatePreRevoke!: (value: PreSalesMerchantDetail) => void
    const sharedSelf: MerchantMemberSelf = {
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: true,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
    }
    const strictSelf: MerchantMemberSelf = {
      ...sharedSelf,
      sharedReadEnabled: false,
    }
    const rehiredSelf: MerchantMemberSelf = {
      ...sharedSelf,
      dutyTenureKey: 'm:1:staff:42',
    }

    const sharedDetail = makePreSalesDetail({
      messages: [
        {
          id: 301,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorName: null,
          body: 'sample-shared-message',
          eventCode: null,
          contextProduct: null,
          createdAt: '2026-12-26T02:00:00.000Z',
        },
      ],
    })

    preSalesApi.getMerchantPreSales
      .mockResolvedValueOnce(sharedDetail)
      // Background sync started BEFORE revocation that resolves LATE
      .mockReturnValueOnce(new Promise<PreSalesMerchantDetail>((r) => { resolveLatePreRevoke = r }))
      // Fresh reload AFTER sharedReadEnabled flips false FAILS with network timeout
      .mockRejectedValueOnce(new Error('network timeout'))
      // After re-hire (tenure change) reload succeeds cleanly, then fails on next tenure change
      .mockResolvedValueOnce(sharedDetail)
      .mockRejectedValueOnce(new Error('network timeout'))

    const accessGenRef = { current: 1 }
    const { rerender } = render(
      <MerchantPreSalesSheet
        self={sharedSelf}
        conversationNo="MNPS-P1-1"
        accessGenRef={accessGenRef}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onAccessDenied={vi.fn()}
      />,
    )

    expect(await screen.findByText('sample-shared-message')).toBeInTheDocument()

    // Trigger a background sync while still shared (hangs in flight)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    // Owner disables shared-read -> `self.sharedReadEnabled` transitions true -> false
    rerender(
      <MerchantPreSalesSheet
        self={strictSelf}
        conversationNo="MNPS-P1-1"
        accessGenRef={accessGenRef}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onAccessDenied={vi.fn()}
      />,
    )

    // Synchronously purged on the very render — NEVER waits for background GET!
    expect(screen.queryByText('sample-shared-message')).not.toBeInTheDocument()

    // Even after fresh reload fails AND pre-revocation GET resolves late, message MUST stay gone
    await waitFor(() => {
      expect(screen.getByTestId('admin-error-state')).toBeInTheDocument()
    })
    await act(async () => {
      resolveLatePreRevoke(sharedDetail)
    })
    expect(screen.queryByText('sample-shared-message')).not.toBeInTheDocument()

    // Same-shop re-hire (`dutyTenureKey` change) also synchronously purges cached full text
    rerender(
      <MerchantPreSalesSheet
        self={rehiredSelf}
        conversationNo="MNPS-P1-1"
        accessGenRef={accessGenRef}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onAccessDenied={vi.fn()}
      />,
    )
    expect(await screen.findByText('sample-shared-message')).toBeInTheDocument()
    rerender(
      <MerchantPreSalesSheet
        self={{ ...rehiredSelf, dutyTenureKey: 'm:1:staff:99' }}
        conversationNo="MNPS-P1-1"
        accessGenRef={accessGenRef}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onAccessDenied={vi.fn()}
      />,
    )
    expect(screen.queryByText('sample-shared-message')).not.toBeInTheDocument()
  })

  it('P0-01: after-sales open bystander sheet unmounts attachments & revokes Blob URLs immediately when /self reports sharedReadEnabled=false even if detail refresh fails', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bystander-att-revoke')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const sharedSelf: MerchantMemberSelf = {
        merchantId: 1,
        merchantName: '星河小店',
        memberRole: 'staff',
        canWrite: true,
        sharedReadEnabled: true,
        dutyStatus: 'active',
        dutyStatusVersion: 1,
        dutyTenureKey: 'm:1:staff:19',
        dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
      }
      api.getMemberSelf
        .mockResolvedValueOnce(sharedSelf)
        .mockResolvedValueOnce({ ...sharedSelf, sharedReadEnabled: false })
      api.getMemberTicket
        .mockResolvedValueOnce(
          makeTicket({
            claimedBy: { id: 9, nickname: '客服乙' },
            viewerAccess: makeViewerAccess({
              mode: 'shared_readonly',
              sharedReadEnabled: true,
              canReplyPublic: false,
              canPostInternalNote: false,
              canRelease: false,
              canEmitPublicReceipt: false,
              publicReceiptEpoch: null,
            }),
          }),
        )
        .mockRejectedValue(new Error('temporary 503 after disable'))

      render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

      expect(await screen.findByText('敏感历史正文-PRIVATE-101')).toBeInTheDocument()
      await waitFor(() => expect(createObjectURL).toHaveBeenCalled())

      // cs.sync arrives -> loadSelf returns sharedReadEnabled=false, while detail refresh fails
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })

      await waitFor(() => {
        expect(screen.queryByText('敏感历史正文-PRIVATE-101')).not.toBeInTheDocument()
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:bystander-att-revoke')
      })
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('P0-01 (false->false stale /self): purges open shared_readonly sheet & revokes Blob URLs when /self reconfirms strict mode after stale initial /self=false even if detail refresh fails', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stale-self-bystander-att')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const staleStrictSelf: MerchantMemberSelf = {
        merchantId: 1,
        merchantName: '星河小店',
        memberRole: 'staff',
        canWrite: true,
        sharedReadEnabled: false,
        dutyStatus: 'active',
        dutyStatusVersion: 1,
        dutyTenureKey: 'm:1:staff:19',
        dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
      }
      api.getMemberSelf
        .mockResolvedValueOnce(staleStrictSelf)
        .mockResolvedValueOnce({ ...staleStrictSelf, sharedReadEnabled: false })
      api.getMemberTicket
        .mockResolvedValueOnce(
          makeTicket({
            claimedBy: { id: 9, nickname: '客服乙' },
            viewerAccess: makeViewerAccess({
              mode: 'shared_readonly',
              sharedReadEnabled: true,
              canReplyPublic: false,
              canPostInternalNote: false,
              canRelease: false,
              canEmitPublicReceipt: false,
              publicReceiptEpoch: null,
            }),
          }),
        )
        .mockRejectedValue(new Error('temporary 503 after disable'))

      render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

      expect(await screen.findByText('敏感历史正文-PRIVATE-101')).toBeInTheDocument()
      await waitFor(() => expect(createObjectURL).toHaveBeenCalled())

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })

      await waitFor(() => {
        expect(screen.queryByText('敏感历史正文-PRIVATE-101')).not.toBeInTheDocument()
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:stale-self-bystander-att')
      })
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it.each(['after', 'pre'] as const)('R4-P0: rejects late in-flight shared_readonly detail after /self strict confirmation (%s) while preserving own handler detail', async (channel) => {
    const isAfter = channel === 'after'
    const initialUrl = isAfter
      ? '/merchant-support?ticket=MNTK-P1-1'
      : '/merchant-support?channel=pre_sales&preSales=MNPS-P1-1'
    const body = isAfter ? '敏感历史正文-PRIVATE-101' : '售前敏感消息-201'
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: null,
    })
    const getDetail = isAfter ? api.getMemberTicket : preSalesApi.getMerchantPreSales
    const pending: Array<(d: unknown) => void> = []
    getDetail.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    const shared = makePreSalesDetail()
    const detail = isAfter ? makeTicket({ claimedBy: shared.claimedBy, viewerAccess: shared.viewerAccess }) : shared

    render(<MemoryRouter initialEntries={[initialUrl]}><MerchantSupportPage /></MemoryRouter>)
    await waitFor(() => expect(pending.length).toBe(1))

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(pending.length).toBe(2)
    expect(api.getMemberSelf).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(body)).not.toBeInTheDocument()

    // Late in-flight shared_readonly response started before 2nd /self=false MUST be rejected!
    await act(async () => {
      pending[1](detail)
    })
    expect(screen.queryByText(body)).not.toBeInTheDocument()
    await act(async () => {
      pending[0](detail)
    })
    expect(screen.queryByText(body)).not.toBeInTheDocument()

    // Re-fetched own handler detail at current strict generation MUST still render normally!
    expect(pending.length).toBe(3)
    const ownHandlerAccess = makeViewerAccess({
      mode: 'handler',
      sharedReadEnabled: false,
      canReplyPublic: true,
      canPostInternalNote: true,
      canRelease: true,
      canEmitPublicReceipt: true,
      publicReceiptEpoch: 'claim:7:1',
    })
    const ownDetail = isAfter
      ? makeTicket({ claimedBy: { id: 7, nickname: '自己' }, viewerAccess: ownHandlerAccess })
      : makePreSalesDetail({ claimedBy: { id: 7, nickname: '自己' }, viewerAccess: ownHandlerAccess })
    await act(async () => {
      pending[2](ownDetail)
    })
    expect(screen.getByText(body)).toBeInTheDocument()
  })

  it.each(['after', 'pre'] as const)('R4-P0: rejects late in-flight shared_readonly list after /self strict confirmation (%s)', async (channel) => {
    const isAfter = channel === 'after'
    const initialUrl = isAfter ? '/merchant-support' : '/merchant-support?channel=pre_sales'
    const row = isAfter ? 'merchant-support-row' : 'merchant-pre-sales-row'
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: null,
    })
    const getList = isAfter ? api.listMemberTickets : preSalesApi.listMerchantPreSales
    const pending: Array<(d: unknown) => void> = []
    getList.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    const shared = makePreSalesDetail()
    const item = isAfter ? makeTicket({ claimedBy: shared.claimedBy, viewerAccess: shared.viewerAccess }) : shared

    render(<MemoryRouter initialEntries={[initialUrl]}><MerchantSupportPage /></MemoryRouter>)
    await waitFor(() => expect(pending.length).toBe(1))

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(pending.length).toBe(2)
    expect(api.getMemberSelf).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId(row)).not.toBeInTheDocument()

    await act(async () => {
      pending[1]({ items: [item], total: 1, page: 1, pageSize: 20 })
    })
    expect(screen.queryByTestId(row)).toBeNull()
  })

  it.each(['after', 'pre', 'after-list', 'pre-list'] as const)('R5-P2: surfaces retryable error instead of permanent skeleton when fresh retry fails after rejecting stale shared_readonly (%s)', async (channel) => {
    const isAfter = channel.startsWith('after')
    const isList = channel.endsWith('-list')
    const initialUrl = isAfter
      ? `/merchant-support${isList ? '' : '?ticket=MNTK-P1-1'}`
      : `/merchant-support?channel=pre_sales${isList ? '' : '&preSales=MNPS-P1-1'}`
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: null,
    })
    const getFn = isList
      ? (isAfter ? api.listMemberTickets : preSalesApi.listMerchantPreSales)
      : (isAfter ? api.getMemberTicket : preSalesApi.getMerchantPreSales)
    const pending: Array<{ resolve: (d: unknown) => void; reject: (e: Error) => void }> = []
    getFn.mockImplementation(() => new Promise((resolve, reject) => pending.push({ resolve, reject })))
    const shared = makePreSalesDetail()
    const detail = isAfter ? makeTicket({ claimedBy: shared.claimedBy, viewerAccess: shared.viewerAccess }) : shared

    render(<MemoryRouter initialEntries={[initialUrl]}><MerchantSupportPage /></MemoryRouter>)
    await waitFor(() => expect(pending.length).toBe(1))

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(pending.length).toBe(2)
    expect(api.getMemberSelf).toHaveBeenCalledTimes(2)

    const resp = isList ? { items: [detail], total: 1, page: 1, pageSize: 20 } : detail
    await act(async () => {
      pending[1].resolve(resp)
      pending[0].resolve(resp)
    })
    expect(pending.length).toBe(3)

    await act(async () => {
      pending[2].reject(new Error('503'))
    })
    expect(
      screen.queryByRole('status', { name: isList ? '加载中' : (isAfter ? '正在加载会话' : '正在加载售前咨询') }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
  })

  it.each(['after-list', 'pre-list'] as const)('R5-P2: surfaces retryable error when a previously committed shared_readonly list is purged by strict /self reconfirmation and reload fails (%s)', async (channel) => {
    const isAfter = channel === 'after-list'
    const initialUrl = isAfter ? '/merchant-support' : '/merchant-support?channel=pre_sales'
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:staff:19',
      dutyStatusUpdatedAt: null,
    })
    const shared = makePreSalesDetail()
    const item = isAfter ? makeTicket({ claimedBy: shared.claimedBy, viewerAccess: shared.viewerAccess }) : shared
    const getFn = isAfter ? api.listMemberTickets : preSalesApi.listMerchantPreSales
    getFn.mockResolvedValueOnce({ items: [item], total: 1, page: 1, pageSize: 20 })
    getFn.mockRejectedValue(new Error('503'))

    render(<MemoryRouter initialEntries={[initialUrl]}><MerchantSupportPage /></MemoryRouter>)
    expect(await screen.findByTestId(isAfter ? 'merchant-support-row' : 'merchant-pre-sales-row')).toBeInTheDocument()

    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: '加载中' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    })
  })

  it('P1-03: owner confirming takeover reply after background detail switched to owner_supervision STILL sends internal=false, takeover=true', async () => {
    api.getMemberSelf.mockResolvedValue({
      merchantId: 1,
      merchantName: '星河小店',
      memberRole: 'owner',
      canWrite: true,
      canManageTeamPolicy: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:1:owner',
      dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
    })
    // Initial load: unclaimed so owner sees public reply composer (`canReplyPublic: true`)
    const initialUnclaimed = makeTicket({
      claimedBy: null,
      receptionStatus: 'waiting_human',
      viewerAccess: makeViewerAccess({
        mode: 'owner_handler',
        canClaim: true,
        canRelease: false,
        canTakeover: false,
        canReplyPublic: true,
        canPostInternalNote: true,
        publicReceiptEpoch: 'unclaimed:owner:7:0:a0',
      }),
    })
    // Background refresh lands BEFORE owner confirms takeover -> `owner_supervision` (`canReplyPublic: false, canPostInternalNote: true`)
    const afterColleagueClaimed = makeTicket({
      claimedBy: { id: 9, nickname: '客服乙' },
      receptionStatus: 'human_active',
      viewerAccess: makeViewerAccess({
        mode: 'owner_supervision',
        canClaim: false,
        canRelease: true,
        canTakeover: true,
        canReplyPublic: false,
        canPostInternalNote: true,
        canEmitPublicReceipt: false,
        publicReceiptEpoch: null,
      }),
    })
    const afterTakeoverReply = makeTicket({
      claimedBy: { id: 7, nickname: '店主' },
      receptionStatus: 'human_active',
      viewerAccess: makeViewerAccess({
        mode: 'owner_handler',
        canReplyPublic: true,
        canPostInternalNote: true,
        publicReceiptEpoch: 'claim:7:2',
      }),
    })

    api.getMemberTicket
      .mockResolvedValueOnce(initialUnclaimed)
      .mockResolvedValueOnce(afterColleagueClaimed)
    api.memberReply
      .mockRejectedValueOnce({
        response: { status: 409, data: { error: { code: 'ALREADY_CLAIMED', message: '该售后会话已由其他客服认领' } } },
      })
      .mockResolvedValueOnce(afterTakeoverReply)

    render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)

    const sheet = await screen.findByTestId('merchant-support-sheet')
    fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '店主接管后公开回复' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))

    // Wait for BOTH takeover dialog AND background refresh into `owner_supervision`
    expect(await screen.findByText('确认接管当前会话？')).toBeInTheDocument()
    await waitFor(() => {
      expect(within(sheet).getByTestId('merchant-ticket-bystander-banner')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '确认接管' }))
    await waitFor(() => {
      expect(api.memberReply).toHaveBeenCalledTimes(2)
    })
    expect(api.memberReply.mock.calls[1][1]).toEqual({
      body: '店主接管后公开回复',
      internal: false,
      takeover: true,
    })
  })

  it('P1-02: never starts public read-receipt dwell when detail lacks a server publicReceiptEpoch', async () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect)
    HTMLElement.prototype.getBoundingClientRect = function mockRect() {
      return makeRect(0, 0, 400, 400)
    }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.getMemberSelf.mockResolvedValue({
        merchantId: 1,
        merchantName: '星河小店',
        memberRole: 'owner',
        canWrite: true,
        sharedReadEnabled: false,
        dutyStatus: 'active',
        dutyStatusVersion: 1,
        dutyTenureKey: 'm:1:owner',
        dutyStatusUpdatedAt: '2026-12-26T01:00:00.000Z',
      })
      const legacyTicketNoAccess = makeTicket({
        viewerAccess: undefined,
      })
      api.getMemberTicket.mockResolvedValueOnce(legacyTicketNoAccess)

      render(<MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P1-1']}><MerchantSupportPage /></MemoryRouter>)
      expect(await screen.findByText('敏感历史正文-PRIVATE-101')).toBeInTheDocument()

      await act(async () => {
        vi.advanceTimersByTime(1200)
      })
      const publicReceiptCalls = api.markMemberTicketRead.mock.calls.filter(
        (call) => Boolean((call[2] as { publicReceiptMessageId?: number } | undefined)?.publicReceiptMessageId),
      )
      expect(publicReceiptCalls).toHaveLength(0)
    } finally {
      vi.useRealTimers()
      HTMLElement.prototype.getBoundingClientRect = origGetRect
    }
  })
})
