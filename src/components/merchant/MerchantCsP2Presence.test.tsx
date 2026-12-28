import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantSupportPage from '../../pages/MerchantSupportPage'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { useAuthStore } from '../../stores/authStore'
import type {
  MemberTicket,
  MerchantMemberSelf,
  MerchantPresenceHeartbeatResponse,
  MerchantShopPresenceView,
} from '../../types/support'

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
  getMerchantTeamSettings: vi.fn().mockResolvedValue({
    sharedReadEnabled: false,
    updatedAt: null,
    updatedBy: null,
    canEnableSharedRead: true,
    recentAudits: [],
  }),
  updateMerchantSharedRead: vi.fn(),
  heartbeatMerchantPresence: vi.fn(),
  releaseMerchantPresence: vi.fn().mockResolvedValue({ ok: true, presenceMode: 'redis', released: true }),
  releaseMerchantPresenceKeepalive: vi.fn().mockReturnValue(true),
  getMerchantPresence: vi.fn(),
}))

vi.mock('../../api/merchantSupport', () => api)
vi.mock('../../api/preSales', () => ({
  listMerchantPreSales: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 }),
  getMerchantPreSales: vi.fn(),
  claimMerchantPreSales: vi.fn(),
  releaseMerchantPreSales: vi.fn(),
  replyMerchantPreSales: vi.fn(),
  closeMerchantPreSales: vi.fn(),
  markMerchantPreSalesRead: vi.fn().mockResolvedValue({ conversationNo: '', lastReadMessageId: 0, lastReadAt: '', publicReceiptMessageId: null }),
}))
vi.mock('../../api/auth', () => ({ fetchMeWithRoleHealing: vi.fn() }))

function makeSelf(): MerchantMemberSelf {
  return {
    merchantId: 1,
    merchantName: '多客服旗舰店',
    memberRole: 'owner',
    canWrite: true,
    canManageTeamPolicy: true,
    sharedReadEnabled: false,
    dutyStatus: 'active',
    dutyStatusVersion: 1,
    dutyTenureKey: 'm:1:owner',
  }
}

function makePresenceView(staffState: 'online' | 'paused' | 'offline' = 'online'): MerchantShopPresenceView {
  return {
    presenceMode: 'redis',
    asOf: '2026-12-26T12:00:00.000Z',
    leaseTtlMs: 120_000,
    heartbeatIntervalMs: 45_000,
    shopStatus: 'human_online',
    summary: {
      totalMembers: 2,
      onlineActiveCount: staffState === 'online' ? 2 : 1,
      onlinePausedCount: staffState === 'paused' ? 1 : 0,
      disconnectedActiveCount: 0,
      connectedCount: staffState === 'offline' ? 1 : 2,
    },
    self: {
      userId: 1,
      dutyStatus: 'active',
      dutyTenureKey: 'm:1:owner',
      isConnected: true,
      activeLeaseCount: 2,
      presenceState: 'online',
    },
    members: [
      {
        userId: 1,
        nickname: '店主',
        email: 'owner@test.local',
        role: 'owner',
        dutyStatus: 'active',
        dutyStatusUpdatedAt: '2026-12-26T12:00:00.000Z',
        isConnected: true,
        activeLeaseCount: 2,
        presenceState: 'online',
      },
      {
        userId: 2,
        nickname: '客服小李',
        email: 'staff@test.local',
        role: 'staff',
        dutyStatus: staffState === 'online' ? 'active' : staffState === 'paused' ? 'paused' : 'offline',
        dutyStatusUpdatedAt: staffState === 'offline' ? null : '2026-12-26T12:00:00.000Z',
        isConnected: staffState !== 'offline',
        activeLeaseCount: null,
        presenceState: staffState,
      },
    ],
  }
}

function makeTicket(): MemberTicket {
  return {
    accessState: 'full',
    ticketNo: 'MNTK-P2-1',
    category: 'order',
    subject: 'P2 实时在线测试工单',
    status: 'open',
    buyer: { email: 'b***@test.local', nickname: '测试买家' },
    assignee: null,
    claimedBy: { id: 1, nickname: '店主' },
    receptionStatus: 'human_active',
    order: {
      id: 1,
      orderNo: 'ORD-P2-1',
      productNameSnapshot: '商品A',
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
    viewerAccess: {
      mode: 'owner_handler',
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
      publicReceiptEpoch: 'claim:1:1',
    },
    messages: [],
  }
}

describe('MerchantSupportPage P2 presence integration', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    getInvalidationScheduler().clearAll()
    useAuthStore.setState({
      isLoggedIn: true,
      authEpoch: 1,
      accessToken: 'tok-owner',
      sessionId: 'sid-owner',
      user: { id: 1, email: 'owner@test.local', role: 'merchant', merchant: { id: 1, name: '多客服旗舰店', status: 'active' } } as never,
    })
    const initialView = makePresenceView('online')
    api.getMerchantUnreadSummary.mockResolvedValue({ preSalesUnread: 0, afterSalesUnread: 0, totalUnread: 0 })
    api.getMerchantCsSummary.mockResolvedValue(null)
    api.markMemberTicketRead.mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '', publicReceiptMessageId: null })
    api.getMerchantTeamSettings.mockResolvedValue({
      sharedReadEnabled: false,
      updatedAt: null,
      updatedBy: null,
      canEnableSharedRead: true,
      recentAudits: [],
    })
    api.releaseMerchantPresence.mockResolvedValue({ ok: true, presenceMode: 'redis', released: true })
    api.releaseMerchantPresenceKeepalive.mockReturnValue(true)
    api.getMemberSelf.mockResolvedValue(makeSelf())
    api.listMemberTickets.mockResolvedValue({ items: [makeTicket()], total: 1, page: 1, pageSize: 20 })
    api.getMemberTicket.mockResolvedValue(makeTicket())
    api.listAssignableMembers.mockResolvedValue([
      { id: 1, nickname: '店主', email: 'owner@test.local', role: 'owner', dutyStatus: 'active', isConnected: true, presenceState: 'online' },
      { id: 2, nickname: '客服小李', email: 'staff@test.local', role: 'staff', dutyStatus: 'active', isConnected: true, presenceState: 'online' },
    ])
    api.getStaffOverview.mockResolvedValue({
      staff: [{ id: 19, createdAt: '2026-12-20T00:00:00.000Z', user: { id: 2, email: 'staff@test.local', nickname: '客服小李' } }],
      invites: [],
      limit: 5,
      canInviteStaff: true,
    })
    api.heartbeatMerchantPresence.mockImplementation(async (input: { leaseId: string }) => ({
      ok: true,
      presenceMode: 'redis',
      leaseId: input.leaseId,
      dutyTenureKey: 'm:1:owner',
      activeLeaseCount: 2,
      leaseExpiresAt: '2026-12-26T12:02:00.000Z',
      leaseTtlMs: 120_000,
      heartbeatIntervalMs: 45_000,
      shopPresence: initialView,
    } satisfies MerchantPresenceHeartbeatResponse))
    api.getMerchantPresence.mockResolvedValue(makePresenceView('paused'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders top team presence strip, StaffSheet live badges, and live-merges open ConversationSheet assignee selector on cs.merchant', async () => {
    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=MNTK-P2-1']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Top presence strip loads from heartbeat response without calling GET /presence
    await waitFor(() => {
      expect(screen.getByTestId('merchant-cs-team-presence-strip')).toBeInTheDocument()
    })
    expect(screen.getByTestId('merchant-cs-shop-status-badge')).toHaveTextContent('人工在线')
    expect(screen.getByTestId('merchant-cs-self-lease-count')).toHaveTextContent('2 端')
    expect(api.getMerchantPresence).not.toHaveBeenCalled()

    // Open ConversationSheet assignee <select> shows initial online presence
    const select = await screen.findByLabelText('处理人')
    expect(within(select).getByRole('option', { name: /客服小李.*在线接待/ })).toBeInTheDocument()

    // Simulate cs.merchant after >= 2s gap -> GET /presence updates staff #2 to paused
    const realNow = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 5_000)
    try {
      act(() => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => {
        expect(api.getMerchantPresence).toHaveBeenCalledTimes(1)
      })
      // Already-open ConversationSheet <select> immediately reflects live presence without refetching /members
      await waitFor(() => {
        expect(within(select).getByRole('option', { name: /客服小李.*暂离挂起（在线）/ })).toBeInTheDocument()
      })

      // P2-05: Staff #2 revoked and new Staff #3 joined while ConversationSheet stays open -> roster updates live!
      const updatedRosterView: MerchantShopPresenceView = {
        ...makePresenceView('online'),
        members: [
          makePresenceView('online').members[0],
          {
            userId: 3,
            nickname: '新客服小王',
            email: 'newstaff@test.local',
            role: 'staff',
            dutyStatus: 'active',
            dutyStatusUpdatedAt: '2026-12-26T12:05:00.000Z',
            isConnected: true,
            activeLeaseCount: null,
            presenceState: 'online',
          },
        ],
      }
      api.getMerchantPresence.mockResolvedValueOnce(updatedRosterView)
      act(() => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => {
        expect(within(select).queryByRole('option', { name: /客服小李/ })).toBeNull()
        expect(within(select).getByRole('option', { name: /新客服小王.*在线接待/ })).toBeInTheDocument()
      })
    } finally {
      nowSpy.mockRestore()
    }

    // Open StaffSheet and verify live presence badge when staff #2 is back in roster
    api.getMerchantPresence.mockResolvedValueOnce(makePresenceView('paused'))
    const realNow2 = Date.now()
    const nowSpy2 = vi.spyOn(Date, 'now').mockReturnValue(realNow2 + 10_000)
    try {
      act(() => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => {
        expect(api.getMerchantPresence).toHaveBeenCalledTimes(3)
      })
    } finally {
      nowSpy2.mockRestore()
    }
    fireEvent.click(screen.getByTestId('merchant-support-staff'))
    await waitFor(() => {
      expect(screen.getByTestId('staff-presence-badge-2')).toHaveTextContent('暂离挂起（在线）')
    })
  })

  it('shows honest degraded notice without blocking duty bar when Redis presence is degraded', async () => {
    const degradedView: MerchantShopPresenceView = {
      presenceMode: 'degraded',
      asOf: '2026-12-26T12:00:00.000Z',
      leaseTtlMs: 120_000,
      heartbeatIntervalMs: 45_000,
      shopStatus: 'unknown',
      summary: {
        totalMembers: 1,
        onlineActiveCount: null,
        onlinePausedCount: null,
        disconnectedActiveCount: null,
        connectedCount: null,
      },
      self: {
        userId: 1,
        dutyStatus: 'active',
        dutyTenureKey: 'm:1:owner',
        isConnected: null,
        activeLeaseCount: null,
        presenceState: 'unknown',
      },
      members: [
        {
          userId: 1,
          nickname: '店主',
          email: 'owner@test.local',
          role: 'owner',
          dutyStatus: 'active',
          dutyStatusUpdatedAt: null,
          isConnected: null,
          activeLeaseCount: null,
          presenceState: 'unknown',
        },
      ],
    }
    api.heartbeatMerchantPresence.mockImplementation(async (input: { leaseId: string }) => ({
      ok: false,
      presenceMode: 'degraded',
      leaseId: input.leaseId,
      dutyTenureKey: 'm:1:owner',
      activeLeaseCount: null,
      leaseExpiresAt: null,
      leaseTtlMs: 120_000,
      heartbeatIntervalMs: 45_000,
      shopPresence: degradedView,
    }))

    render(
      <MemoryRouter>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('merchant-cs-presence-degraded-notice')).toBeInTheDocument()
    })
    expect(screen.getByTestId('merchant-cs-duty-bar')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-cs-shop-status-badge')).toHaveTextContent('在线状态暂不可用')
  })
})
