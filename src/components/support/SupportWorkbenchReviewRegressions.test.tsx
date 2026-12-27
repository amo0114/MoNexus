import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { AuthUser } from '../../types/merchant'
import type {
  MemberTicket,
  MerchantMemberSelf,
  PreSalesBuyerDetail,
  PreSalesMerchantDetail,
  UnifiedInboxItem,
} from '../../types/support'
import { applyThreadPreviewOverlay, mergeThreadPreviewOverlay } from './threadPreviewOverlay'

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
  getMerchantUnreadSummary: vi.fn(),
  getMerchantCsSummary: vi.fn(),
  claimMemberTicket: vi.fn(),
  releaseMemberTicket: vi.fn(),
  markMemberTicketRead: vi.fn(),
  updateDutyStatus: vi.fn(),
  getMerchantTeamSettings: vi.fn(),
  updateMerchantSharedRead: vi.fn(),
  heartbeatMerchantPresence: vi.fn(),
  releaseMerchantPresence: vi.fn(),
  releaseMerchantPresenceKeepalive: vi.fn(),
  getMerchantPresence: vi.fn(),
  joinShop: vi.fn(),
}))
vi.mock('../../api/merchantSupport', () => merchantApi)

const preSalesApi = vi.hoisted(() => ({
  listMerchantPreSales: vi.fn(),
  getMerchantPreSales: vi.fn(),
  claimMerchantPreSales: vi.fn(),
  releaseMerchantPreSales: vi.fn(),
  replyMerchantPreSales: vi.fn(),
  closeMerchantPreSales: vi.fn(),
  markMerchantPreSalesRead: vi.fn(),
  getBuyerPreSales: vi.fn(),
  getPreSalesEntry: vi.fn(),
  createPreSalesConversation: vi.fn(),
  sendBuyerPreSalesMessage: vi.fn(),
  handoffBuyerPreSales: vi.fn(),
  closeBuyerPreSales: vi.fn(),
  switchPreSalesContextProduct: vi.fn(),
  markBuyerPreSalesRead: vi.fn(),
}))
vi.mock('../../api/preSales', () => preSalesApi)

const supportApi = vi.hoisted(() => ({
  listSupportInbox: vi.fn(),
  getSupportUnreadSummary: vi.fn(),
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  escalateTicket: vi.fn(),
  handoffTicket: vi.fn(),
  markTicketRead: vi.fn(),
  fetchRequesterAttachment: vi.fn(),
}))
vi.mock('../../api/support', () => supportApi)

const merchantApplyApi = vi.hoisted(() => ({
  getMyMerchantApplication: vi.fn(),
  applyMerchant: vi.fn(),
  getMe: vi.fn(),
  fetchMeWithRoleHealing: vi.fn(),
}))
vi.mock('../../api/merchant', () => ({
  applyMerchant: merchantApplyApi.applyMerchant,
}))
vi.mock('../../api/governance', () => ({
  getMyMerchantApplication: merchantApplyApi.getMyMerchantApplication,
}))
vi.mock('../../api/auth', () => ({
  getMe: merchantApplyApi.getMe,
  fetchMeWithRoleHealing: merchantApplyApi.fetchMeWithRoleHealing,
}))
vi.mock('../../components/merchant/MerchantCsBillingTab', () => ({
  default: () => <div data-testid="mock-billing-tab">billing</div>,
}))
vi.mock('../../components/merchant/MerchantCsKnowledgeTab', () => ({
  default: () => <div data-testid="mock-knowledge-tab">knowledge</div>,
}))

const mediaState = vi.hoisted(() => ({ desktop: true, wide: true }))
vi.mock('../../hooks/useMediaQuery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useMediaQuery')>()
  return {
    ...actual,
    useIsDesktopViewport: () => mediaState.desktop,
    useIsWideDesktopViewport: () => mediaState.wide,
    useIsMobileViewport: () => !mediaState.desktop,
  }
})

import MerchantSupportPage from '../../pages/MerchantSupportPage'
import SupportWorkspaceLayout from './SupportWorkspaceLayout'
import SupportTicketPage from '../../pages/SupportTicketPage'
import PreSalesPage from '../../pages/PreSalesPage'
import MerchantCustomerServicePage from '../../pages/merchant/MerchantCustomerServicePage'
import MerchantApplyPage from '../../pages/MerchantApplyPage'
import MerchantSupportJoinPage from '../../pages/MerchantSupportJoinPage'

function NavTrigger({ to, label, testId }: { to: string; label: string; testId: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" data-testid={testId} onClick={() => navigate(to)}>
      {label}
    </button>
  )
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeStaffUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 19,
    email: 'staff@test.local',
    nickname: '小客服',
    role: 'user',
    points: 0,
    credits: 0,
    emailVerified: true,
    accountStatus: 'active',
    merchantStatus: null,
    merchant: null,
    merchantCapabilities: [],
    merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    ...overrides,
  }
}

function makeStaffSelf(overrides: Partial<MerchantMemberSelf> = {}): MerchantMemberSelf {
  return {
    merchantId: 10,
    merchantName: '星河小店',
    memberRole: 'staff',
    canWrite: true,
    canManageTeamPolicy: false,
    sharedReadEnabled: false,
    dutyStatus: 'active',
    dutyStatusVersion: 1,
    dutyTenureKey: 'm:10:staff:19',
    ...overrides,
  }
}

function makeAfterSalesTicket(ticketNo: string, body: string, msgId = 101): MemberTicket {
  return {
    ticketNo,
    category: 'delivery',
    subject: `售后-${ticketNo}`,
    status: 'open',
    buyer: { email: 'b***@test.local', nickname: '测试买家' },
    order: {
      id: 500 + msgId,
      orderNo: `MN-${ticketNo}`,
      productNameSnapshot: `商品-${ticketNo}`,
      offerNameSnapshot: '标准版',
      status: 'delivered',
      deliveryModeSnapshot: 'instant',
      createdAt: '2026-12-27T00:00:00Z',
      price: 99,
    },
    assignee: null,
    receptionStatus: 'human_active',
    claimedBy: { id: 19, nickname: '小客服' },
    claimedAt: '2026-12-27T00:05:00Z',
    claimExpiresAt: null,
    viewerAccess: {
      mode: 'handler',
      sharedReadEnabled: false,
      canReadFullText: true,
      canReplyPublic: true,
      canPostInternalNote: true,
      canClaim: false,
      canTakeover: false,
      canRelease: true,
      canAssign: false,
      canResolve: true,
      canClose: false,
      canEscalate: false,
      canEmitPublicReceipt: true,
      publicReceiptEpoch: `claimed:19:1`,
    },
    escalatedAt: null,
    firstResponseDueAt: '2026-12-28T00:00:00Z',
    firstRespondedAt: null,
    overdue: false,
    unreadCount: 1,
    createdAt: '2026-12-27T00:00:00Z',
    lastActivityAt: '2026-12-27T00:10:00Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    messages: [
      {
        id: msgId,
        kind: 'message',
        visibility: 'public',
        author: 'buyer',
        senderType: 'human',
        authorName: '测试买家',
        body,
        eventCode: null,
        createdAt: '2026-12-27T00:10:00Z',
        attachments: [],
      },
    ],
  }
}

function makeAfterSalesRow(ticketNo: string, preview: string | null, msgId = 101, canRead = true) {
  return {
    ticketNo,
    category: 'delivery' as const,
    subject: `售后-${ticketNo}`,
    status: 'open' as const,
    buyer: { email: 'b***@test.local', nickname: '测试买家' },
    order: {
      id: 500 + msgId,
      orderNo: `MN-${ticketNo}`,
      productNameSnapshot: `商品-${ticketNo}`,
      offerNameSnapshot: '标准版',
      status: 'delivered',
      deliveryModeSnapshot: 'instant',
      createdAt: '2026-12-27T00:00:00Z',
      price: 99,
    },
    assignee: null,
    receptionStatus: canRead ? ('human_active' as const) : ('waiting_human' as const),
    claimedBy: canRead ? { id: 19, nickname: '小客服' } : null,
    claimedAt: canRead ? '2026-12-27T00:05:00Z' : null,
    claimExpiresAt: null,
    viewerAccess: {
      mode: canRead ? ('handler' as const) : ('claimable' as const),
      sharedReadEnabled: false,
      canReadFullText: canRead,
      canReplyPublic: canRead,
      canPostInternalNote: canRead,
      canClaim: !canRead,
      canTakeover: false,
      canRelease: canRead,
      canAssign: false,
      canResolve: canRead,
      canClose: false,
      canEscalate: false,
      canEmitPublicReceipt: canRead,
      publicReceiptEpoch: canRead ? 'claimed:19:1' : null,
    },
    escalatedAt: null,
    firstResponseDueAt: '2026-12-28T00:00:00Z',
    firstRespondedAt: null,
    overdue: false,
    unreadCount: 1,
    createdAt: '2026-12-27T00:00:00Z',
    lastActivityAt: '2026-12-27T00:10:00Z',
    resolvedAt: null,
    autoCloseAt: null,
    closedAt: null,
    lastMessage: preview
      ? {
          id: msgId,
          kind: 'message' as const,
          visibility: 'public' as const,
          author: 'buyer' as const,
          senderType: 'human' as const,
          preview,
          hasAttachments: false,
          createdAt: '2026-12-27T00:10:00Z',
        }
      : null,
  }
}

function makePreSalesDetail(conversationNo: string, body: string, msgId = 201): PreSalesMerchantDetail {
  return {
    accessState: 'full',
    conversationNo,
    merchantId: 10,
    merchantName: '星河小店',
    buyer: { email: 'b***@test.local', nickname: '售前买家' },
    sourceType: 'shop',
    initialProduct: null,
    sourceProduct: { id: 1, name: `售前商品-${conversationNo}`, price: 66, imageUrl: null },
    status: 'open',
    storedStatus: 'open',
    closeReason: null,
    closedAt: null,
    graceCloseAt: null,
    receptionStatus: 'human_active',
    claimedBy: { id: 19, nickname: '小客服' },
    claimedAt: '2026-12-27T00:05:00Z',
    claimExpiresAt: null,
    viewerAccess: {
      mode: 'handler',
      sharedReadEnabled: false,
      canReadFullText: true,
      canReplyPublic: true,
      canPostInternalNote: false,
      canClaim: false,
      canTakeover: false,
      canRelease: true,
      canAssign: false,
      canResolve: false,
      canClose: true,
      canEscalate: false,
      canEmitPublicReceipt: true,
      publicReceiptEpoch: 'claimed:19:1',
    },
    serviceHoursText: null,
    unreadCount: 1,
    lastActivityAt: '2026-12-27T00:10:00Z',
    createdAt: '2026-12-27T00:00:00Z',
    buyerMessageEpoch: 1,
    messages: [
      {
        id: msgId,
        kind: 'message',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: '售前买家',
        authorName: '售前买家',
        body,
        eventCode: null,
        contextProductIdSnapshot: null,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        citedKnowledgeItemIds: null,
        createdAt: '2026-12-27T00:10:00Z',
      },
    ],
  }
}

function makePreSalesRow(conversationNo: string, preview: string | null, msgId = 201, canRead = true) {
  return {
    conversationNo,
    merchantId: 10,
    merchantName: '星河小店',
    buyer: { email: 'b***@test.local', nickname: '售前买家' },
    sourceType: 'shop' as const,
    initialProduct: null,
    sourceProduct: { id: 1, name: `售前商品-${conversationNo}`, price: 66, imageUrl: null },
    status: 'open' as const,
    storedStatus: 'open' as const,
    closeReason: null,
    closedAt: null,
    graceCloseAt: null,
    receptionStatus: canRead ? ('human_active' as const) : ('waiting_human' as const),
    claimedBy: canRead ? { id: 19, nickname: '小客服' } : null,
    claimedAt: canRead ? '2026-12-27T00:05:00Z' : null,
    claimExpiresAt: null,
    viewerAccess: {
      mode: canRead ? ('handler' as const) : ('claimable' as const),
      sharedReadEnabled: false,
      canReadFullText: canRead,
      canReplyPublic: canRead,
      canPostInternalNote: false,
      canClaim: !canRead,
      canTakeover: false,
      canRelease: canRead,
      canAssign: false,
      canResolve: false,
      canClose: canRead,
      canEscalate: false,
      canEmitPublicReceipt: canRead,
      publicReceiptEpoch: canRead ? 'claimed:19:1' : null,
    },
    serviceHoursText: null,
    unreadCount: 1,
    lastActivityAt: '2026-12-27T00:10:00Z',
    createdAt: '2026-12-27T00:00:00Z',
    lastMessage: preview
      ? {
          id: msgId,
          kind: 'message' as const,
          author: 'buyer' as const,
          senderType: 'human' as const,
          preview,
          hasAttachments: false as const,
          createdAt: '2026-12-27T00:10:00Z',
        }
      : null,
  }
}

function makeTestJwt(userId: number, sid: string): string {
  const b64 = (obj: object) => btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ userId, sid, exp: 4102444800 })}.sig`
}

function resetStores(user: AuthUser | null) {
  const sid = user ? `sess-${user.id}` : null
  useAuthStore.setState({
    user,
    isLoggedIn: Boolean(user),
    accessToken: user && sid ? makeTestJwt(user.id, sid) : null,
    sessionId: sid,
    authEpoch: useAuthStore.getState().authEpoch + 1,
    initialized: true,
    loading: false,
    authRefreshUncertain: false,
  })
  useAppStore.getState().invalidateMerchantSupportSummary({ clearSummary: true })
  useAppStore.setState({
    supportUnreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    merchantSupportSummary: null,
    merchantSupportSummaryStatus: 'idle',
    merchantSupportSummaryScope: null,
    merchantSupportSummaryForbiddenScope: null,
    merchantSupportSummaryForbiddenReason: null,
    modalDepth: 0,
  })
}

function setupDefaultMocks() {
  vi.resetAllMocks()
  mediaState.desktop = true
  mediaState.wide = true
  resetStores(makeStaffUser())
  merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
  merchantApi.listAssignableMembers.mockResolvedValue([])
  merchantApi.getMerchantCsSummary.mockResolvedValue(null)
  merchantApi.getMerchantUnreadSummary.mockResolvedValue({
    merchantId: 10,
    dutyTenureKey: 'm:10:staff:19',
    preSalesUnread: 0,
    afterSalesUnread: 1,
    totalUnread: 1,
    preSalesWaitingHuman: 0,
    afterSalesWaitingHuman: 0,
    totalWaitingHuman: 0,
  })
  merchantApi.markMemberTicketRead.mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' })
  const defaultShopPresence = {
    merchantId: 10,
    presenceMode: 'disabled' as const,
    shopStatus: 'online_active' as const,
    summary: {
      totalMembers: 1,
      connectedCount: null,
      onlineActiveCount: null,
      onlinePausedCount: null,
      disconnectedActiveCount: null,
    },
    self: {
      userId: 19,
      dutyStatus: 'active' as const,
      dutyTenureKey: 'm:10:staff:19',
      presenceState: 'unknown' as const,
      activeLeaseCount: null,
    },
    members: [],
  }
  merchantApi.heartbeatMerchantPresence.mockImplementation(async (payload?: { leaseId?: string; expectedTenureKey?: string }) => ({
    ok: true,
    presenceMode: 'disabled',
    leaseId: payload?.leaseId ?? 'l1',
    dutyTenureKey: payload?.expectedTenureKey ?? 'm:10:staff:19',
    activeLeaseCount: null,
    leaseExpiresAt: null,
    leaseTtlMs: 120000,
    heartbeatIntervalMs: 45000,
    shopPresence: {
      ...defaultShopPresence,
      self: {
        ...defaultShopPresence.self,
        dutyTenureKey: payload?.expectedTenureKey ?? 'm:10:staff:19',
      },
    },
  }))
  merchantApi.getMerchantPresence.mockResolvedValue(defaultShopPresence)
  merchantApi.releaseMerchantPresence.mockResolvedValue({ ok: true, presenceMode: 'disabled', released: false })
  merchantApi.releaseMerchantPresenceKeepalive.mockReturnValue(false)
  preSalesApi.listMerchantPreSales.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: '', lastReadMessageId: 0, lastReadAt: '' })
  supportApi.markTicketRead.mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' })
  supportApi.getSupportUnreadSummary.mockResolvedValue({
    preSalesUnread: 0,
    afterSalesUnread: 0,
    platformTicketUnread: 0,
    totalUnread: 0,
  })
}

describe('Astra R1 Code Review Regressions (P0-01..P0-03, P1-02..P1-08)', () => {
  beforeEach(() => {
    setupDefaultMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    getInvalidationScheduler().clearAll()
  })

  it('P0-01 + F8-1: each of the 5 late error paths (detail GET, personal /read, public receipt, reply POST, action POST) independently scrubs A preview after A->B switch on BOTH channels', async () => {
    // --- 1a. After-sales: late detail GET 404 (isolated) ---
    {
      const bgGetA = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-A1', '独立售后GET保密正文', 101, true),
            makeAfterSalesRow('T-B1', '独立售后B1正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      let aCalls = 0
      merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
        if (no === 'T-A1') {
          aCalls += 1
          return aCalls === 1 ? makeAfterSalesTicket('T-A1', '独立售后GET保密正文', 101) : bgGetA.promise
        }
        return makeAfterSalesTicket('T-B1', '独立售后B1正文', 102)
      })
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-A1']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('独立售后GET保密正文')).toBeInTheDocument()
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('独立售后B1正文')).toBeInTheDocument()
      expect(screen.getByText('独立售后GET保密正文')).toBeInTheDocument()
      await act(async () => {
        bgGetA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
      })
      await waitFor(() => expect(screen.queryByText('独立售后GET保密正文')).toBeNull())
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('独立售后B1正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // --- 1b. After-sales: late personal /read 403 CLAIM_REQUIRED (isolated) ---
    {
      const readA = makeDeferred<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0, afterSalesUnread: 1, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      merchantApi.listAssignableMembers.mockResolvedValue([])
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-A2', '独立售后READ保密正文', 101, true),
            makeAfterSalesRow('T-B2', '独立售后B2正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket.mockImplementation(async (no: string) =>
        no === 'T-A2' ? makeAfterSalesTicket('T-A2', '独立售后READ保密正文', 101) : makeAfterSalesTicket('T-B2', '独立售后B2正文', 102),
      )
      merchantApi.markMemberTicketRead.mockImplementation((no: string) =>
        no === 'T-A2' ? readA.promise : Promise.resolve({ ticketNo: no, lastReadMessageId: 102, lastReadAt: '' }),
      )
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-A2']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('独立售后READ保密正文')).toBeInTheDocument()
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('独立售后B2正文')).toBeInTheDocument()
      expect(screen.getByText('独立售后READ保密正文')).toBeInTheDocument()
      await act(async () => {
        readA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
      })
      await waitFor(() => expect(screen.queryByText('独立售后READ保密正文')).toBeNull())
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('独立售后B2正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // --- 1c. After-sales: late reply POST 404 (isolated) ---
    {
      const replyA = makeDeferred<MemberTicket>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0, afterSalesUnread: 1, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      merchantApi.listAssignableMembers.mockResolvedValue([])
      merchantApi.markMemberTicketRead.mockResolvedValue({ ticketNo: 'ok', lastReadMessageId: 1, lastReadAt: '' })
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-A3', '独立售后REPLY保密正文', 101, true),
            makeAfterSalesRow('T-B3', '独立售后B3正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket.mockImplementation(async (no: string) =>
        no === 'T-A3' ? makeAfterSalesTicket('T-A3', '独立售后REPLY保密正文', 101) : makeAfterSalesTicket('T-B3', '独立售后B3正文', 102),
      )
      merchantApi.memberReply.mockReturnValueOnce(replyA.promise)
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-A3']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('独立售后REPLY保密正文')).toBeInTheDocument()
      fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '独立回复乐观内容' } })
      fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('独立售后B3正文')).toBeInTheDocument()
      expect(screen.getByText('独立回复乐观内容')).toBeInTheDocument()
      await act(async () => {
        replyA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
      })
      await waitFor(() => {
        expect(screen.queryByText('独立回复乐观内容')).toBeNull()
        expect(screen.queryByText('独立售后REPLY保密正文')).toBeNull()
      })
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('独立售后B3正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // --- 1d. After-sales: late action POST (resolve) 403 CLAIM_REQUIRED (isolated) ---
    {
      const resolveA = makeDeferred<MemberTicket>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0, afterSalesUnread: 1, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      merchantApi.listAssignableMembers.mockResolvedValue([])
      merchantApi.markMemberTicketRead.mockResolvedValue({ ticketNo: 'ok', lastReadMessageId: 1, lastReadAt: '' })
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-A4', '独立售后ACTION保密正文', 101, true),
            makeAfterSalesRow('T-B4', '独立售后B4正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket.mockImplementation(async (no: string) =>
        no === 'T-A4' ? makeAfterSalesTicket('T-A4', '独立售后ACTION保密正文', 101) : makeAfterSalesTicket('T-B4', '独立售后B4正文', 102),
      )
      merchantApi.memberResolve.mockReturnValueOnce(resolveA.promise)
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-A4']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('独立售后ACTION保密正文')).toBeInTheDocument()
      fireEvent.click(within(sheet).getByRole('button', { name: '标记已解决' }))
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('独立售后B4正文')).toBeInTheDocument()
      expect(screen.getByText('独立售后ACTION保密正文')).toBeInTheDocument()
      await act(async () => {
        resolveA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
      })
      await waitFor(() => expect(screen.queryByText('独立售后ACTION保密正文')).toBeNull())
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('独立售后B4正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // --- 1e. After-sales: late public receipt POST 403 CLAIM_REQUIRED (isolated) ---
    {
      const origGetRect = HTMLElement.prototype.getBoundingClientRect
      const origInnerW = window.innerWidth
      const origInnerH = window.innerHeight
      HTMLElement.prototype.getBoundingClientRect = () =>
        ({
          x: 20, y: 100, left: 20, top: 100, right: 300, bottom: 160,
          width: 280, height: 60, toJSON: () => ({}),
        }) as DOMRect
      Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true })
      Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const receiptA = makeDeferred<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string; publicReceiptMessageId: number | null }>()
        merchantApi.listMemberTickets
          .mockResolvedValueOnce({
            items: [
              makeAfterSalesRow('T-A5', '独立售后RECEIPT保密正文', 101, true),
              makeAfterSalesRow('T-B5', '独立售后B5正文', 102, true),
            ],
            total: 2,
            page: 1,
            pageSize: 20,
          })
          .mockRejectedValue(new Error('list offline'))
        merchantApi.getMemberTicket.mockImplementation(async (no: string) =>
          no === 'T-A5'
            ? { ...makeAfterSalesTicket('T-A5', '独立售后RECEIPT保密正文', 101), receiptEffectiveAt: '2026-12-26T00:00:00Z' }
            : makeAfterSalesTicket('T-B5', '独立售后B5正文', 102),
        )
        merchantApi.markMemberTicketRead.mockImplementation((no: string, _msgId: number, opts?: { publicReceiptMessageId?: number }) => {
          if (no === 'T-A5' && opts?.publicReceiptMessageId) return receiptA.promise
          return Promise.resolve({ ticketNo: no, lastReadMessageId: 102, lastReadAt: '' })
        })
        const v = render(
          <MemoryRouter initialEntries={['/merchant-support?ticket=T-A5']}>
            <MerchantSupportPage />
          </MemoryRouter>,
        )
        expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('独立售后RECEIPT保密正文')).toBeInTheDocument()
        await act(async () => { vi.advanceTimersByTime(950) })
        await waitFor(() =>
          expect(merchantApi.markMemberTicketRead).toHaveBeenCalledWith(
            'T-A5',
            101,
            expect.objectContaining({ publicReceiptMessageId: 101 }),
          ),
        )
        fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
        expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('独立售后B5正文')).toBeInTheDocument()
        expect(screen.getByText('独立售后RECEIPT保密正文')).toBeInTheDocument()
        await act(async () => {
          receiptA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
        })
        await waitFor(() => expect(screen.queryByText('独立售后RECEIPT保密正文')).toBeNull())
        expect(within(screen.getByTestId('merchant-support-sheet')).getByText('独立售后B5正文')).toBeInTheDocument()
        v.unmount()
      } finally {
        vi.useRealTimers()
        HTMLElement.prototype.getBoundingClientRect = origGetRect
        Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true, writable: true })
        Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true, writable: true })
        setupDefaultMocks()
      }
    }

    // --- 2. Pre-sales: independent late detail GET 404 + personal /read 403 + reply POST 404 ---
    {
      const psGetA = makeDeferred<PreSalesMerchantDetail>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 1, afterSalesUnread: 0, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [
            makePreSalesRow('PS-A1', '独立售前GET保密正文', 201, true),
            makePreSalesRow('PS-B1', '独立售前B1正文', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('pre-sales list offline'))
      let psCalls = 0
      preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) => {
        if (no === 'PS-A1') {
          psCalls += 1
          return psCalls === 1 ? makePreSalesDetail('PS-A1', '独立售前GET保密正文', 201) : psGetA.promise
        }
        return makePreSalesDetail('PS-B1', '独立售前B1正文', 202)
      })
      preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: 'ok', lastReadMessageId: 202, lastReadAt: '' })
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-A1']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('独立售前GET保密正文')).toBeInTheDocument()
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      fireEvent.click(screen.getAllByTestId('merchant-pre-sales-row')[1])
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('独立售前B1正文')).toBeInTheDocument()
      expect(screen.getByText('独立售前GET保密正文')).toBeInTheDocument()
      await act(async () => {
        psGetA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
      })
      await waitFor(() => expect(screen.queryByText('独立售前GET保密正文')).toBeNull())
      expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('独立售前B1正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    {
      const psReplyA = makeDeferred<PreSalesMerchantDetail>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 1, afterSalesUnread: 0, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [
            makePreSalesRow('PS-A2', '独立售前REPLY保密正文', 201, true),
            makePreSalesRow('PS-B2', '独立售前B2正文', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('pre-sales list offline'))
      preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) =>
        no === 'PS-A2' ? makePreSalesDetail('PS-A2', '独立售前REPLY保密正文', 201) : makePreSalesDetail('PS-B2', '独立售前B2正文', 202),
      )
      preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: 'ok', lastReadMessageId: 202, lastReadAt: '' })
      preSalesApi.replyMerchantPreSales.mockReturnValueOnce(psReplyA.promise)
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-A2']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-pre-sales-sheet')
      expect(await within(sheet).findByText('独立售前REPLY保密正文')).toBeInTheDocument()
      fireEvent.change(within(sheet).getByLabelText('回复买家内容'), { target: { value: '售前独立回复乐观内容' } })
      fireEvent.click(within(sheet).getByTestId('merchant-pre-sales-send'))
      fireEvent.click(screen.getAllByTestId('merchant-pre-sales-row')[1])
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('独立售前B2正文')).toBeInTheDocument()
      await act(async () => {
        psReplyA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
      })
      await waitFor(() => {
        expect(screen.queryByText('售前独立回复乐观内容')).toBeNull()
        expect(screen.queryByText('独立售前REPLY保密正文')).toBeNull()
      })
      expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('独立售前B2正文')).toBeInTheDocument()
      v.unmount()
    }
  })

  it('F1 [P0]: late reply 2xx arriving AFTER 404, CLAIM_REQUIRED, list downgrade, or bulk_release NEVER resurrects revoked preview on either channel', async () => {
    // 1) After-sales: reply POST started on A -> switch to B -> A background GET 404 scrubs A ->
    //    late reply 2xx arrives while list refresh is offline -> MUST NOT re-expose A text!
    {
      const bgGetA = makeDeferred<MemberTicket>()
      const replyA = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-F1A', 'F1售后初始正文', 101, true),
            makeAfterSalesRow('T-F1B', 'F1售后B正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      let aCalls = 0
      merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
        if (no === 'T-F1A') {
          aCalls += 1
          return aCalls === 1 ? makeAfterSalesTicket('T-F1A', 'F1售后初始正文', 101) : bgGetA.promise
        }
        return makeAfterSalesTicket('T-F1B', 'F1售后B正文', 102)
      })
      merchantApi.memberReply.mockReturnValueOnce(replyA.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-F1A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('F1售后初始正文')).toBeInTheDocument()
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: 'F1售后迟到回复正文' } })
      fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('F1售后B正文')).toBeInTheDocument()

      await act(async () => {
        bgGetA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
      })
      await waitFor(() => {
        expect(screen.queryByText('F1售后初始正文')).toBeNull()
        expect(screen.queryByText('F1售后迟到回复正文')).toBeNull()
      })

      // Late 2xx arrives AFTER revocation -> MUST NOT resurrect protected text!
      await act(async () => {
        replyA.resolve(makeAfterSalesTicket('T-F1A', 'F1售后迟到回复正文', 105))
      })
      expect(screen.queryByText('F1售后迟到回复正文')).toBeNull()
      expect(screen.queryByText('F1售后初始正文')).toBeNull()
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('F1售后B正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: reply POST started on PS-A -> switch to PS-B -> list downgrade (`canReadFullText: false`) ->
    //    late reply 2xx arrives while next list refresh fails -> MUST NOT resurrect protected text!
    {
      const psReplyA = makeDeferred<PreSalesMerchantDetail>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 1, afterSalesUnread: 0, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [
            makePreSalesRow('PS-F1A', 'F1售前初始正文', 201, true),
            makePreSalesRow('PS-F1B', 'F1售前B正文', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockResolvedValueOnce({
          items: [
            makePreSalesRow('PS-F1A', null, 201, false),
            makePreSalesRow('PS-F1B', 'F1售前B正文', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) =>
        no === 'PS-F1A' ? makePreSalesDetail('PS-F1A', 'F1售前初始正文', 201) : makePreSalesDetail('PS-F1B', 'F1售前B正文', 202),
      )
      preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: 'ok', lastReadMessageId: 202, lastReadAt: '' })
      preSalesApi.replyMerchantPreSales.mockReturnValueOnce(psReplyA.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-F1A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-pre-sales-sheet')
      expect(await within(sheet).findByText('F1售前初始正文')).toBeInTheDocument()
      fireEvent.change(within(sheet).getByLabelText('回复买家内容'), { target: { value: 'F1售前迟到回复正文' } })
      fireEvent.click(within(sheet).getByTestId('merchant-pre-sales-send'))
      fireEvent.click(screen.getAllByTestId('merchant-pre-sales-row')[1])
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('F1售前B正文')).toBeInTheDocument()

      // List returns downgrade (`canReadFullText: false`) for PS-F1A
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      await waitFor(() => {
        expect(screen.queryByText('F1售前初始正文')).toBeNull()
        expect(screen.queryByText('F1售前迟到回复正文')).toBeNull()
      })

      // Late 2xx arrives AFTER list downgrade -> MUST NOT resurrect protected text!
      await act(async () => {
        psReplyA.resolve(makePreSalesDetail('PS-F1A', 'F1售前迟到回复正文', 205))
      })
      expect(screen.queryByText('F1售前迟到回复正文')).toBeNull()
      expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('F1售前B正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // 3) P1-06 (mutation-proof): reply POST started on T-BULKA BEFORE `bulk_release` -> switch to T-BULKB ->
    //    trigger `bulk_release` while post-bulk list & detail refreshes STAY SUSPENDED (so `targetRevocationGen`
    //    for T-BULKA remains 0!) -> resolve late replyA 2xx BEFORE post-bulk list resolves -> THEN resolve
    //    post-bulk list with `canReadFullText: false, lastMessage: null`.
    //    Because `targetRevocationGen` is unchanged (0), ONLY `bulkAuthGen` blocks replyA's `isMutationCommit`
    //    projection from poisoning the overlay and surviving `postBulkList`!
    {
      const replyA = makeDeferred<MemberTicket>()
      const postBulkList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const postBulkDetail = makeDeferred<MemberTicket>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0, afterSalesUnread: 1, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      merchantApi.listAssignableMembers.mockResolvedValue([])
      merchantApi.markMemberTicketRead.mockResolvedValue({ ticketNo: 'ok', lastReadMessageId: 1, lastReadAt: '' })
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-BULKA', 'BULK前初始正文', 101, true),
            makeAfterSalesRow('T-BULKB', 'BULK前B正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(postBulkList.promise)
        .mockRejectedValue(new Error('list offline'))
      let bulkBTicketCalls = 0
      merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
        if (no === 'T-BULKA') return makeAfterSalesTicket('T-BULKA', 'BULK前初始正文', 101)
        bulkBTicketCalls += 1
        if (bulkBTicketCalls === 1) return makeAfterSalesTicket('T-BULKB', 'BULK前B正文', 102)
        return postBulkDetail.promise
      })
      merchantApi.memberReply.mockReturnValueOnce(replyA.promise)
      merchantApi.updateDutyStatus.mockResolvedValueOnce({
        dutyStatus: 'offline',
        dutyStatusVersion: 2,
        dutyTenureKey: 'm:10:staff:19',
        dutyStatusUpdatedAt: '2026-12-27T01:10:00Z',
        releasedPreSalesCount: 0,
        releasedAfterSalesCount: 2,
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-BULKA']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('BULK前初始正文')).toBeInTheDocument()
      fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: 'BULK迟到回复正文' } })
      fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))

      // Switch to T-BULKB so replyA will take the post-switch projection branch (where targetRevocationGen is STILL 0!)
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('BULK前B正文')).toBeInTheDocument()

      // Go offline with bulk release while replyA is still in flight; postBulkList & postBulkDetail stay SUSPENDED!
      fireEvent.click(screen.getByTestId('merchant-duty-offline'))
      const dialog = await screen.findByTestId('merchant-duty-offline-dialog')
      fireEvent.click(within(dialog).getByTestId('merchant-duty-offline-confirm'))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      expect(screen.queryByText('BULK迟到回复正文')).toBeNull()
      expect(screen.queryByText('BULK前B正文')).toBeNull()

      // Late 2xx for T-BULKA arrives BEFORE postBulkList resolves (targetRevocationGen === 0, ONLY bulkAuthGen bumped!).
      await act(async () => {
        replyA.resolve(makeAfterSalesTicket('T-BULKA', 'BULK迟到回复正文', 106))
      })
      // Now resolve postBulkList (`canReadFullText: false, lastMessage: null`). If `bulkStale` failed to block replyA,
      // replyA's poisoned `isMutationCommit` overlay would survive postBulkList and display `BULK迟到回复正文`!
      await act(async () => {
        postBulkList.resolve({
          items: [
            makeAfterSalesRow('T-BULKA', null, 101, false),
            makeAfterSalesRow('T-BULKB', null, 102, false),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      const rows = await screen.findAllByTestId('merchant-support-row')
      expect(rows[0]).toHaveTextContent('认领后可看全文')
      expect(screen.queryByText('BULK迟到回复正文')).toBeNull()
      expect(screen.queryByText('BULK前初始正文')).toBeNull()
      v.unmount()
    }
  })

  it('P0-02 + F3: downgrade purges protected text on BOTH channels and re-auth 200 converges in exactly 1 re-auth GET without looping', async () => {
    // 1) After-sales: list downgrade -> re-auth 403 purges; AND stale downgrade + re-auth 200 settles in 1 GET (no F3 loop!)
    {
      const listDeferred = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const reauthDeferred = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(listDeferred.promise)
        .mockRejectedValue(new Error('list refresh offline'))
      merchantApi.getMemberTicket
        .mockResolvedValueOnce(makeAfterSalesTicket('T-F3', '降权前售后正文', 101))
        .mockReturnValueOnce(reauthDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-F3']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('降权前售后正文')).toBeInTheDocument()

      // List resolves with `canReadFullText: false` -> immediately purges full text AND triggers 1 re-auth GET + list refresh
      await act(async () => {
        listDeferred.resolve({
          items: [makeAfterSalesRow('T-F3', null, 101, false)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      await waitFor(() => {
        expect(screen.queryAllByText('降权前售后正文')).toHaveLength(0)
        expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
        expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1)
      })

      // Re-auth GET returns 200 (user re-authorized on another device while list stays stale!) ->
      // MUST converge cleanly with ZERO repeat GET loop!
      await act(async () => {
        reauthDeferred.resolve(makeAfterSalesTicket('T-F3', '重新获权后的售后正文', 102))
      })
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('重新获权后的售后正文')).toBeInTheDocument()
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: same downgrade purge + F3 single-reauth convergence without loop!
    {
      const psListDeferred = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const psReauthDeferred = makeDeferred<PreSalesMerchantDetail>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 1, afterSalesUnread: 0, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(psListDeferred.promise)
        .mockRejectedValue(new Error('pre-sales list refresh offline'))
      preSalesApi.getMerchantPreSales
        .mockResolvedValueOnce(makePreSalesDetail('PS-F3', '降权前售前正文', 201))
        .mockReturnValueOnce(psReauthDeferred.promise)
      preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: 'PS-F3', lastReadMessageId: 201, lastReadAt: '' })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-F3']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('降权前售前正文')).toBeInTheDocument()

      await act(async () => {
        psListDeferred.resolve({
          items: [makePreSalesRow('PS-F3', null, 201, false)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      await waitFor(() => {
        expect(screen.queryAllByText('降权前售前正文')).toHaveLength(0)
        expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
        expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(1)
      })

      await act(async () => {
        psReauthDeferred.resolve(makePreSalesDetail('PS-F3', '重新获权后的售前正文', 202))
      })
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('重新获权后的售前正文')).toBeInTheDocument()
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      v.unmount()
    }
  })

  it('P0-03 + F2 [P0]: same-tenure /self 200 arriving BEFORE concurrent summary 403 NEVER swallows eviction; real-sessionKey historical forbidden recovers cleanly on re-hire', async () => {
    const summary2 = makeDeferred<never>()
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({
        items: [makeAfterSalesRow('T-F2', 'F2同任职并发必清正文', 101, true)],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('list network down'))
    merchantApi.getMemberTicket
      .mockResolvedValueOnce(makeAfterSalesTicket('T-F2', 'F2同任职并发必清正文', 101))
      .mockRejectedValue(new Error('detail network down'))
    merchantApi.getMemberSelf
      .mockResolvedValueOnce(makeStaffSelf())
      // F2: cs.merchant concurrent `/self` resolves FIRST with the EXACT SAME `(merchantId: 10, dutyTenureKey: 'm:10:staff:19')`!
      .mockResolvedValueOnce(makeStaffSelf())
      .mockRejectedValue(new Error('self network down'))
    merchantApi.getMerchantUnreadSummary
      .mockResolvedValueOnce({
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0,
        afterSalesUnread: 1,
        totalUnread: 1,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 0,
      })
      .mockReturnValueOnce(summary2.promise)
      .mockRejectedValue(new Error('retry summary network down'))

    const view = render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-F2']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('F2同任职并发必清正文')).toBeInTheDocument()

    // Trigger concurrent cs.merchant: /self resolves FIRST with identical tenure while summary2 is still pending!
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() => expect(merchantApi.getMemberSelf).toHaveBeenCalledTimes(2))

    // Now summary2 returns 403 for the SAME active tenure (and any retry/list/detail fails with network error)
    await act(async () => {
      summary2.reject({
        response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '你已不是该店铺客服' } } },
      })
    })

    // Workbench MUST immediately evict — ZERO protected text left!
    await waitFor(() => {
      expect(screen.queryAllByText('F2同任职并发必清正文')).toHaveLength(0)
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    })
    view.unmount()

    // Re-hire recovery using the REAL `getAuthSessionScopeKey` (F8-3): same login session, old tenure forbidden ->
    // new tenure `m:10:staff:20` recovers cleanly without false eviction!
    const realSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    expect(realSessionKey).toBeTruthy()
    useAppStore.setState({
      merchantSupportSummary: null,
      merchantSupportSummaryStatus: 'forbidden',
      merchantSupportSummaryScope: null,
      merchantSupportSummaryForbiddenScope: {
        sessionKey: realSessionKey!,
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
      },
      merchantSupportSummaryForbiddenReason: '旧任职已撤销',
    })
    merchantApi.getMemberSelf.mockResolvedValueOnce(makeStaffSelf({ dutyTenureKey: 'm:10:staff:20' }))
    merchantApi.getMerchantUnreadSummary.mockResolvedValueOnce({
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:20',
      preSalesUnread: 1,
      afterSalesUnread: 0,
      totalUnread: 1,
      preSalesWaitingHuman: 1,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 1,
    })
    preSalesApi.listMerchantPreSales.mockResolvedValueOnce({
      items: [makePreSalesRow('PS-REHIRE', '重新任职后自动定位消息', 301, true)],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-channel-pre-sales')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('merchant-support-fatal')).toBeNull()
  })

  it('P1-02 + F5: post-switch optimistic reply 2xx clears its own clientId on merchant workbench AND projects confirmed message onto buyer pre-sales inbox rail', async () => {
    // Unit guard: targeted clientId clearing
    let ov = mergeThreadPreviewOverlay(undefined, 's1', {
      optimisticMessage: {
        clientId: 'c1',
        lastMessage: { id: 0, preview: '旧发送' },
        activityAt: '2026-12-27T01:00:00Z',
        seq: 1,
      },
    })
    ov = mergeThreadPreviewOverlay(ov, 's1', {
      optimisticMessage: {
        clientId: 'c2',
        lastMessage: { id: 0, preview: '新发送' },
        activityAt: '2026-12-27T01:01:00Z',
        seq: 2,
      },
    })
    ov = mergeThreadPreviewOverlay(ov, 's1', { clearOptimisticClientId: 'c1' })
    expect(ov.optimisticMessageLayer?.clientId).toBe('c2')
    ov = mergeThreadPreviewOverlay(ov, 's1', { clearOptimisticClientId: 'c2' })
    expect(ov.optimisticMessageLayer).toBeNull()
    const appliedAfterClear = applyThreadPreviewOverlay(
      { lastMessage: { id: 88, preview: '服务端新消息88' }, activityAt: '2026-12-27T01:02:00Z' },
      ov,
      5,
      's1',
    )
    expect(appliedAfterClear.lastMessage?.preview).toBe('服务端新消息88')

    // 1) Merchant workbench: send on A -> switch to B -> A POST resolves -> list returns newer buyer msg #88 -> MUST render msg #88!
    {
      const replyADeferred = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-A', 'A初始消息', 10, true),
            makeAfterSalesRow('T-B', 'B初始消息', 20, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockResolvedValue({
          items: [
            makeAfterSalesRow('T-A', '买家更新消息88', 88, true),
            makeAfterSalesRow('T-B', 'B初始消息', 20, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      merchantApi.getMemberTicket.mockImplementation(async (no: string) =>
        no === 'T-A' ? makeAfterSalesTicket('T-A', 'A初始消息', 10) : makeAfterSalesTicket('T-B', 'B初始消息', 20),
      )
      merchantApi.memberReply.mockReturnValueOnce(replyADeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('A初始消息')).toBeInTheDocument()

      fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: 'A旧乐观消息' } })
      fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
      expect(await within(sheet).findByText('A旧乐观消息')).toBeInTheDocument()
      expect(await within(screen.getAllByTestId('merchant-support-row')[0]).findByText('A旧乐观消息')).toBeInTheDocument()

      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('B初始消息')).toBeInTheDocument()

      await act(async () => {
        replyADeferred.resolve(makeAfterSalesTicket('T-A', 'A旧乐观消息', 11))
      })
      expect(await screen.findByText('买家更新消息88')).toBeInTheDocument()
      expect(screen.queryByText('A旧乐观消息')).toBeNull()
      v.unmount()
    }

    // 2) F5: Buyer pre-sales send on PS-BUY-A -> switch to PS-BUY-B while POST pending ->
    //    list refresh offline -> A's POST returns 2xx -> A's inbox row MUST project confirmed message!
    {
      const sendADeferred = makeDeferred<PreSalesBuyerDetail>()
      const makeBuyerPreSalesDetail = (no: string, body: string, msgId: number): PreSalesBuyerDetail => ({
        conversationNo: no,
        merchantId: 10,
        merchantName: '星河小店',
        sourceType: 'shop',
        initialProduct: null,
        sourceProduct: null,
        status: 'open',
        storedStatus: 'open',
        closeReason: null,
        closedAt: null,
        graceCloseAt: null,
        receptionStatus: 'human_active',
        aiEnabled: false,
        aiDisclosureVersion: null,
        serviceHoursText: null,
        lastActivityAt: '2026-12-27T01:00:00Z',
        lastVisibleActivityAt: '2026-12-27T01:00:00Z',
        createdAt: '2026-12-27T00:00:00Z',
        peerReadReceipt: null,
        shopCsStatus: null,
        messages: [
          {
            id: msgId,
            kind: 'message',
            author: 'buyer',
            senderType: 'human',
            body,
            contextProduct: null,
            createdAt: '2026-12-27T01:00:00Z',
          },
        ],
      })
      const psRowA: UnifiedInboxItem = {
        key: 'pre_sales:PS-BUY-A',
        channel: 'pre_sales',
        conversationNo: 'PS-BUY-A',
        routePath: '/pre-sales/PS-BUY-A',
        title: '星河小店',
        subtitle: '售前A',
        merchantId: 10,
        merchantName: '星河小店',
        merchantAvatarUrl: null,
        status: 'open',
        receptionStatus: 'human_active',
        unreadCount: 0,
        lastVisibleActivityAt: '2026-12-27T01:00:00Z',
        createdAt: '2026-12-27T00:00:00Z',
        closedAt: null,
        graceCloseAt: null,
        lastMessage: {
          id: 50,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          preview: '售前A初始旧预览',
          hasAttachments: false,
          createdAt: '2026-12-27T01:00:00Z',
        },
        readByCounterparty: null,
      }
      const psRowB: UnifiedInboxItem = {
        ...psRowA,
        key: 'pre_sales:PS-BUY-B',
        conversationNo: 'PS-BUY-B',
        routePath: '/pre-sales/PS-BUY-B',
        subtitle: '售前B',
        lastMessage: {
          id: 60,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          preview: '售前B初始预览',
          hasAttachments: false,
          createdAt: '2026-12-27T00:50:00Z',
        },
      }
      supportApi.listSupportInbox
        .mockResolvedValueOnce({
          items: [psRowA, psRowB],
          hasMore: false,
          nextCursor: null,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
        })
        .mockRejectedValue(new Error('inbox refresh offline'))
      preSalesApi.getBuyerPreSales.mockImplementation(async (no: string) =>
        no === 'PS-BUY-A'
          ? makeBuyerPreSalesDetail('PS-BUY-A', '售前A初始旧预览', 50)
          : makeBuyerPreSalesDetail('PS-BUY-B', '售前B初始预览', 60),
      )
      preSalesApi.sendBuyerPreSalesMessage.mockReturnValueOnce(sendADeferred.promise)
      preSalesApi.markBuyerPreSalesRead.mockResolvedValue({ conversationNo: 'ok', lastReadMessageId: 60, lastReadAt: '' })

      const v = render(
        <MemoryRouter initialEntries={['/pre-sales/PS-BUY-A']}>
          <Routes>
            <Route element={<SupportWorkspaceLayout />}>
              <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      const listRail = await screen.findByTestId('support-im-list')
      expect(await within(listRail).findByText('售前A初始旧预览')).toBeInTheDocument()
      expect(await screen.findByTestId('presales-chat-panel')).toBeInTheDocument()

      fireEvent.change(screen.getByTestId('presales-composer-input'), { target: { value: '售前A切走后确认的新消息' } })
      fireEvent.click(screen.getByTestId('presales-composer-send'))
      expect(await within(listRail).findByText('售前A切走后确认的新消息')).toBeInTheDocument()

      // Switch to PS-BUY-B while PS-BUY-A's POST is still in-flight -> cleanup removes optimistic preview temporarily
      fireEvent.click(within(listRail).getByText('售前B初始预览'))
      expect(await within(await screen.findByTestId('presales-chat-panel')).findByText('售前B初始预览')).toBeInTheDocument()

      // Resolve PS-BUY-A POST 2xx while list refresh stays offline -> A's inbox row MUST show confirmed message!
      await act(async () => {
        sendADeferred.resolve({
          ...makeBuyerPreSalesDetail('PS-BUY-A', '售前A切走后确认的新消息', 55),
          lastActivityAt: '2026-12-27T01:05:00Z',
          lastVisibleActivityAt: '2026-12-27T01:05:00Z',
        })
      })
      expect(await within(listRail).findByText('售前A切走后确认的新消息')).toBeInTheDocument()
      expect(within(screen.getByTestId('presales-chat-panel')).getByText('售前B初始预览')).toBeInTheDocument()
      v.unmount()
    }
  })

  it('P1-03 + F8-4 (non-false-positive): enforces strict page1Seq < detailSeq < page2Seq ordering so Page 2 explicit readByCounterparty:null overrides newer-than-Page-1 detail readByCounterparty:true', async () => {
    const page1Row: UnifiedInboxItem = {
      key: 'after_sales:MNTK-P1',
      channel: 'after_sales',
      conversationNo: 'MNTK-P1',
      routePath: '/support/MNTK-P1',
      title: '店铺1 · 订单1',
      subtitle: '第一页会话',
      merchantId: 10,
      merchantName: '店铺1',
      merchantAvatarUrl: null,
      status: 'open',
      receptionStatus: 'human_active',
      unreadCount: 0,
      lastVisibleActivityAt: '2026-12-27T01:00:00Z',
      createdAt: '2026-12-27T00:00:00Z',
      closedAt: null,
      graceCloseAt: null,
      lastMessage: {
        id: 1,
        kind: 'message',
        author: 'requester',
        senderType: 'human',
        preview: '第一页消息',
        hasAttachments: false,
        createdAt: '2026-12-27T01:00:00Z',
      },
      readByCounterparty: null,
    }
    const page2Row: UnifiedInboxItem = {
      ...page1Row,
      key: 'after_sales:MNTK-P2',
      conversationNo: 'MNTK-P2',
      routePath: '/support/MNTK-P2',
      title: '店铺1 · 订单2',
      subtitle: '第二页会话',
      lastMessage: {
        id: 50,
        kind: 'message',
        author: 'requester',
        senderType: 'human',
        preview: '第二页买家消息',
        hasAttachments: false,
        createdAt: '2026-12-27T00:50:00Z',
      },
      readByCounterparty: null, // kill-switch turned OFF before Page 2 fetch!
    }

    // Keep markTicketRead pending so it never triggers an extra Page 1 reload that would bump Page 1's seq past Detail!
    supportApi.markTicketRead.mockReturnValue(new Promise(() => {}))
    supportApi.listSupportInbox.mockImplementation(async (params?: { cursor?: string }) =>
      params?.cursor === 'cur-p2'
        ? {
            items: [page2Row],
            hasMore: false,
            nextCursor: null,
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
          }
        : {
            items: [page1Row],
            hasMore: true,
            nextCursor: 'cur-p2',
            unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
          },
    )
    supportApi.getMyTicket.mockResolvedValueOnce({
      ticketNo: 'MNTK-P2',
      channel: 'merchant',
      merchantName: '店铺1',
      category: 'delivery',
      subject: '第二页会话',
      status: 'open',
      receptionStatus: 'human_active',
      orderId: 2,
      orderNo: 'MN-2',
      escalatedAt: null,
      firstResponseDueAt: '2026-12-28T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-27T00:00:00Z',
      lastActivityAt: '2026-12-27T00:50:00Z',
      lastVisibleActivityAt: '2026-12-27T00:50:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      peerReadReceipt: { lastReadMessageId: 50 },
      messages: [
        {
          id: 50,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '第二页买家消息',
          eventCode: null,
          createdAt: '2026-12-27T00:50:00Z',
          attachments: [],
        },
      ],
    })

    // Start on `/support` (NO detail mounted yet) -> Page 1 gets seq=1 FIRST!
    render(
      <MemoryRouter initialEntries={['/support']}>
        <NavTrigger to="/support/MNTK-P2" label="打开第二页详情" testId="nav-open-p2-detail" />
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support" element={<div data-testid="blank-support-pane" />} />
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    // Step 1: Page 1 MUST finish loading BEFORE Detail even starts (`page1Seq = 1`)
    const inboxList = await screen.findByTestId('support-im-list')
    expect(await within(inboxList).findByText('第一页消息')).toBeInTheDocument()
    expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(1)
    expect(supportApi.getMyTicket).toHaveBeenCalledTimes(0)

    // Step 2: Navigate to `/support/MNTK-P2` -> Detail allocates `detailSeq = 2 > page1Seq = 1`
    // and publishes `receiptMeta { readByCounterparty: true, seq: 2 }`!
    fireEvent.click(screen.getByTestId('nav-open-p2-detail'))
    expect(await screen.findByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')
    expect(supportApi.listSupportInbox).toHaveBeenCalledTimes(1)

    // Step 3: Load Page 2 -> allocates `page2Seq = 3 > detailSeq = 2 > page1Seq = 1` with `readByCounterparty: null`.
    // (If Page 2 had used Page 1's snapshotStartSeq=1, detail's seq=2 `true` would override Page 2's `null`!)
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await within(screen.getByTestId('support-im-list')).findByText('第二页买家消息')).toBeInTheDocument()
    expect(screen.queryByTestId('im-row-read-cue')).toBeNull()
  })

  it('P1-04 + F8-2: pending initial foreground GET + failing background GET still drains coalesced trailing refresh on BOTH after-sales and pre-sales', async () => {
    // 1) After-sales
    {
      const fgGet = makeDeferred<MemberTicket>()
      const bgGet1 = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets.mockResolvedValue({
        items: [makeAfterSalesRow('T-TRAIL', '初始预览', 10, true)],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      merchantApi.getMemberTicket
        .mockReturnValueOnce(fgGet.promise)
        .mockReturnValueOnce(bgGet1.promise)
        .mockResolvedValueOnce(makeAfterSalesTicket('T-TRAIL', 'trailing成功拉回的售后正文', 11))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-TRAIL']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1))
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))
      await act(async () => { getInvalidationScheduler().publishNow('all.visible') })

      await act(async () => {
        bgGet1.reject(new Error('transient network failure'))
      })

      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3))
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('trailing成功拉回的售后正文')).toBeInTheDocument()
      expect(await within(screen.getAllByTestId('merchant-support-row')[0]).findByText('trailing成功拉回的售后正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const fgGet = makeDeferred<PreSalesMerchantDetail>()
      const bgGet1 = makeDeferred<PreSalesMerchantDetail>()
      merchantApi.getMemberSelf.mockResolvedValue(makeStaffSelf())
      merchantApi.getMerchantUnreadSummary.mockResolvedValue({
        merchantId: 10, dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 1, afterSalesUnread: 0, totalUnread: 1,
        preSalesWaitingHuman: 0, afterSalesWaitingHuman: 0, totalWaitingHuman: 0,
      })
      preSalesApi.listMerchantPreSales.mockResolvedValue({
        items: [makePreSalesRow('PS-TRAIL', '售前初始预览', 20, true)],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      preSalesApi.getMerchantPreSales
        .mockReturnValueOnce(fgGet.promise)
        .mockReturnValueOnce(bgGet1.promise)
        .mockResolvedValueOnce(makePreSalesDetail('PS-TRAIL', 'trailing成功拉回的售前正文', 21))
      preSalesApi.markMerchantPreSalesRead.mockResolvedValue({ conversationNo: 'PS-TRAIL', lastReadMessageId: 21, lastReadAt: '' })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-TRAIL']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )

      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1))
      await act(async () => { getInvalidationScheduler().publishNow('cs.merchant') })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))
      await act(async () => { getInvalidationScheduler().publishNow('all.visible') })

      await act(async () => {
        bgGet1.reject(new Error('transient pre-sales network failure'))
      })

      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3))
      const sheet = await screen.findByTestId('merchant-pre-sales-sheet')
      expect(await within(sheet).findByText('trailing成功拉回的售前正文')).toBeInTheDocument()
      expect(await within(screen.getAllByTestId('merchant-pre-sales-row')[0]).findByText('trailing成功拉回的售前正文')).toBeInTheDocument()
      v.unmount()
    }
  })

  it('P1-06: mobile (<1024px) open thread renders cross-channel waiting-human alert INSIDE the full-screen pane and jumps cleanly', async () => {
    mediaState.desktop = false
    mediaState.wide = false
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:19',
      preSalesUnread: 2,
      afterSalesUnread: 1,
      totalUnread: 3,
      preSalesWaitingHuman: 2,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 2,
    })
    merchantApi.listMemberTickets.mockResolvedValue({
      items: [makeAfterSalesRow('T-MOB', '移动端打开的售后消息', 101, true)],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    merchantApi.getMemberTicket.mockResolvedValue(makeAfterSalesTicket('T-MOB', '移动端打开的售后消息', 101))
    preSalesApi.listMerchantPreSales.mockResolvedValue({
      items: [makePreSalesRow('PS-MOB', '移动端售前待人工消息', 201, true)],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-MOB']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    const sheet = await screen.findByTestId('merchant-support-sheet')
    // Alert & jump button MUST live inside the mobile full-screen sheet (and only 1 copy exists in DOM!)
    expect(screen.getAllByTestId('merchant-cross-channel-jump')).toHaveLength(1)
    const jumpBtn = within(sheet).getByTestId('merchant-cross-channel-jump')
    expect(within(sheet).getByTestId('merchant-cross-channel-waiting-alert')).toHaveTextContent('售前咨询有 2 条未认领待人工会话')

    fireEvent.click(jumpBtn)
    expect(await screen.findByTestId('merchant-channel-pre-sales')).toHaveAttribute('aria-selected', 'true')
  })

  it('P1-08: MerchantCustomerServicePage, MerchantApplyPage, and MerchantSupportJoinPage use shared MerchantSupportEntryLink with live badges and reject admin/banned accounts', async () => {
    const ownerUser = makeStaffUser({
      id: 1,
      role: 'merchant',
      merchantStatus: 'active',
      merchant: { id: 10, name: '星河小店', status: 'active' },
      merchantCapabilities: ['operations.read', 'history.read'],
      merchantStaff: null,
    })
    resetStores(ownerUser)
    useAppStore.setState({
      merchantSupportSummary: {
        merchantId: 10,
        dutyTenureKey: 'm:10:owner',
        preSalesUnread: 1,
        afterSalesUnread: 2,
        totalUnread: 3,
        preSalesWaitingHuman: 4,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 4,
      },
    })

    // 1) MerchantCustomerServicePage shows live badge + accessible label for owner
    const csView = render(
      <MemoryRouter initialEntries={['/merchant/customer-service']}>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )
    const csLink = screen.getByTestId('card-merchant-support')
    expect(csLink).toHaveAttribute('href', '/merchant-support')
    expect(csLink).toHaveAttribute('aria-label', '前往商家接待台，有 4 个待人工，3 条未读')
    expect(screen.getByTestId('card-merchant-support-badge')).toHaveTextContent('4')
    csView.unmount()

    // 2) MerchantApplyPage shows live badge for active staff blocker
    const staffUser = makeStaffUser()
    resetStores(staffUser)
    useAppStore.setState({
      merchantSupportSummary: {
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0,
        afterSalesUnread: 2,
        totalUnread: 2,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 0,
      },
    })
    merchantApplyApi.getMyMerchantApplication.mockResolvedValueOnce({
      application: null,
      allowedActions: [],
      blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE', message: '你仍是店铺在职客服' }],
    })
    const applyView = render(
      <MemoryRouter initialEntries={['/merchant/apply']}>
        <MerchantApplyPage />
      </MemoryRouter>,
    )
    const applyLink = await screen.findByTestId('card-merchant-support')
    expect(applyLink).toHaveAttribute('href', '/merchant-support')
    expect(applyLink).toHaveAttribute('aria-label', '前往商家接待台，有 2 条未读')
    expect(screen.getByTestId('card-merchant-support-badge')).toHaveTextContent('2')
    applyView.unmount()

    // 3) MerchantSupportJoinPage rejects admin & banned accounts even if stale `merchantStaff` is attached!
    const adminWithStaleStaff = makeStaffUser({
      id: 99,
      role: 'admin',
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(adminWithStaleStaff)
    const joinAdminView = render(
      <MemoryRouter initialEntries={['/merchant-support/join?token=tok_valid_1234567890']}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('card-merchant-support')).toBeNull()
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/')
    joinAdminView.unmount()

    const bannedWithStaleStaff = makeStaffUser({
      id: 100,
      accountStatus: 'banned',
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(bannedWithStaleStaff)
    const joinBannedView = render(
      <MemoryRouter initialEntries={['/merchant-support/join?token=tok_valid_1234567890']}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('card-merchant-support')).toBeNull()
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/')
    joinBannedView.unmount()

    // Active staff on MerchantSupportJoinPage sees unified entry + badge
    resetStores(staffUser)
    useAppStore.setState({
      merchantSupportSummary: {
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0,
        afterSalesUnread: 1,
        totalUnread: 1,
        preSalesWaitingHuman: 3,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 3,
      },
    })
    render(
      <MemoryRouter initialEntries={['/merchant-support/join?token=tok_valid_1234567890']}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('card-merchant-support')).toHaveAttribute('aria-label', '前往商家接待台，有 3 个待人工，1 条未读')
    expect(screen.getByTestId('card-merchant-support-badge')).toHaveTextContent('3')
  })

  it('R3 P0-01: after list downgrade while foreground detail GET is still in flight, stale detail 200 NEVER restores full text or triggers /read on BOTH channels', async () => {
    // 1) After-sales: list has readable A -> start background list refresh -> click A (fg detail GET suspended) ->
    //    list resolves `canReadFullText: false` -> old fg detail GET resolves 200 with full text -> MUST be discarded!
    {
      const bgList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const staleDetailGet = makeDeferred<MemberTicket>()
      const reauthDetailGet = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R3-01', '旧列表预览', 101, true)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(bgList.promise)
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockReturnValueOnce(staleDetailGet.promise)
        .mockReturnValueOnce(reauthDetailGet.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const row = await screen.findByTestId('merchant-support-row')
      expect(row).toHaveTextContent('旧列表预览')

      // Start background list refresh BEFORE clicking A
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))

      // Click A -> starts fg detail GET AFTER bgList started (so fgPredatesDowngrade === false, currentLoaded === false!)
      fireEvent.click(row)
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1))

      // bgList resolves with `canReadFullText: false` -> bumps targetRevocationGen & triggers fresh re-auth GET #2!
      await act(async () => {
        bgList.resolve({ items: [makeAfterSalesRow('T-R3-01', null, 101, false)], total: 1, page: 1, pageSize: 20 })
      })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))

      // Stale detail GET #1 resolves with 200 full text -> MUST NOT render full text or trigger /read!
      await act(async () => {
        staleDetailGet.resolve(makeAfterSalesTicket('T-R3-01', '售后已撤权敏感正文', 101))
      })
      expect(screen.queryByText('售后已撤权敏感正文')).toBeNull()
      expect(merchantApi.markMemberTicketRead).not.toHaveBeenCalled()

      // Fresh re-auth GET #2 returns 403 CLAIM_REQUIRED -> clean claimable state
      await act(async () => {
        reauthDetailGet.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('售后已撤权敏感正文')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: identical ordering -> stale fg detail GET 200 MUST NOT render full text or call /read!
    {
      const bgList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const staleDetailGet = makeDeferred<PreSalesMerchantDetail>()
      const reauthDetailGet = makeDeferred<PreSalesMerchantDetail>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R3-01', '旧售前列表预览', 201, true)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(bgList.promise)
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales
        .mockReturnValueOnce(staleDetailGet.promise)
        .mockReturnValueOnce(reauthDetailGet.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const row = await screen.findByTestId('merchant-pre-sales-row')
      expect(row).toHaveTextContent('旧售前列表预览')

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))

      fireEvent.click(row)
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        bgList.resolve({ items: [makePreSalesRow('PS-R3-01', null, 201, false)], total: 1, page: 1, pageSize: 20 })
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))

      await act(async () => {
        staleDetailGet.resolve(makePreSalesDetail('PS-R3-01', '售前已撤权敏感正文', 201))
      })
      expect(screen.queryByText('售前已撤权敏感正文')).toBeNull()
      expect(preSalesApi.markMerchantPreSalesRead).not.toHaveBeenCalled()

      await act(async () => {
        reauthDetailGet.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('售前已撤权敏感正文')).toBeNull()
      v.unmount()
    }
  })

  it('R3 P0-02: when summary 200 confirms a new shop or tenure while /self, list, and detail fail offline, old shop full text is immediately evicted', async () => {
    merchantApi.getMemberSelf
      .mockResolvedValueOnce(makeStaffSelf({ merchantId: 10, merchantName: '旧店铺10', dutyTenureKey: 'm:10:staff:19' }))
      .mockRejectedValue(new Error('/self network offline'))
    merchantApi.getMerchantUnreadSummary
      .mockResolvedValueOnce({
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0,
        afterSalesUnread: 1,
        totalUnread: 1,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 0,
      })
      .mockResolvedValue({
        merchantId: 11,
        dutyTenureKey: 'm:11:staff:99',
        preSalesUnread: 0,
        afterSalesUnread: 1,
        totalUnread: 1,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 1,
        totalWaitingHuman: 1,
      })
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-SHOP10', '店铺10绝密会话正文', 101, true)], total: 1, page: 1, pageSize: 20 })
      .mockRejectedValue(new Error('list network offline'))
    merchantApi.getMemberTicket
      .mockResolvedValueOnce(makeAfterSalesTicket('T-SHOP10', '店铺10绝密会话正文', 101))
      .mockRejectedValue(new Error('detail network offline'))

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-SHOP10']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('店铺10绝密会话正文')).toBeInTheDocument()

    // Same login session switches to shop 11: summary 200 confirms shop 11 while /self, list, detail fail offline!
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    // Shop 10's protected text & sheet MUST be evicted immediately, showing retryable error until shop 11 /self recovers!
    await waitFor(() => {
      expect(screen.queryByText('店铺10绝密会话正文')).toBeNull()
      expect(screen.queryByTestId('merchant-support-sheet')).toBeNull()
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    })
  })

  it('R3 P1-01: reverse ordering — foreground /self started BEFORE summary 403 settles MUST NOT swallow forbidden on same tenure', async () => {
    // 1) True foreground `/self` reverse ordering:
    //    Store already confirmed same tenure -> summary S starts -> MerchantSupportPage mounts
    //    (foreground `loadSelf({ background: false })` starts BEFORE S rejects 403!) ->
    //    S rejects 403 -> in-flight foreground `/self` resolves 200 (same tenure) while follow-up
    //    summary fails offline -> forbidden MUST NOT be cleared and workbench MUST show fatal!
    {
      const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())!
      const initialOk: MerchantUnreadSummary = {
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:19',
        preSalesUnread: 0,
        afterSalesUnread: 1,
        totalUnread: 1,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 0,
      }
      const summary403 = makeDeferred<MerchantUnreadSummary>()
      const fgSelf200 = makeDeferred<MerchantMemberSelf>()
      merchantApi.getMerchantUnreadSummary
        .mockResolvedValueOnce(initialOk)
        .mockReturnValueOnce(summary403.promise)
        .mockRejectedValue(new Error('follow-up summary offline'))
      merchantApi.getMemberSelf.mockReturnValueOnce(fgSelf200.promise)

      // Establish confirmed scope for same tenure first
      await act(async () => {
        await useAppStore.getState().confirmMerchantSupportScope({
          sessionKey,
          merchantId: 10,
          dutyTenureKey: 'm:10:staff:19',
        })
      })
      expect(useAppStore.getState().merchantSupportSummaryStatus).toBe('ready')

      // Start summary request S (suspended)
      let summaryPromise!: Promise<void>
      await act(async () => {
        summaryPromise = useAppStore.getState().refreshMerchantSupportSummary({ force: true })
      })

      // Mount workbench -> triggers FOREGROUND `loadSelf({ background: false })` BEFORE S rejects 403!
      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-P101']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => expect(merchantApi.getMemberSelf).toHaveBeenCalledTimes(1))

      // S rejects 403 FIRST -> bumps `merchantSummaryForbiddenGen` and commits `forbidden`
      await act(async () => {
        summary403.reject({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '你已不是该店客服' } } } })
        await summaryPromise
      })
      expect(useAppStore.getState().merchantSupportSummaryStatus).toBe('forbidden')

      // Now the in-flight foreground `/self` (started BEFORE 403) resolves 200 with SAME tenure ->
      // MUST NOT swallow `forbidden` and MUST immediately evict to `merchant-support-fatal`!
      await act(async () => {
        fgSelf200.resolve(makeStaffSelf())
      })
      expect(await screen.findByTestId('merchant-support-fatal')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-support-sheet')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Active workbench + manual refresh trailing summary network failure MUST NOT overwrite `forbidden` with `error`!
    {
      const summary403 = makeDeferred<MerchantUnreadSummary>()
      const bgSelf200 = makeDeferred<MerchantMemberSelf>()
      merchantApi.getMemberSelf
        .mockResolvedValueOnce(makeStaffSelf())
        .mockReturnValueOnce(bgSelf200.promise)
      merchantApi.getMerchantUnreadSummary
        .mockResolvedValueOnce({
          merchantId: 10,
          dutyTenureKey: 'm:10:staff:19',
          preSalesUnread: 0,
          afterSalesUnread: 1,
          totalUnread: 1,
          preSalesWaitingHuman: 0,
          afterSalesWaitingHuman: 0,
          totalWaitingHuman: 0,
        })
        .mockReturnValueOnce(summary403.promise)
        .mockRejectedValue(new Error('trailing summary network offline'))
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-P101B', '同任期反转时序正文', 101, true)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockResolvedValueOnce(makeAfterSalesTicket('T-P101B', '同任期反转时序正文', 101))
        .mockRejectedValue(new Error('detail offline'))

      render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-P101B']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('同任期反转时序正文')).toBeInTheDocument()

      let summaryPromise!: Promise<void>
      await act(async () => {
        summaryPromise = useAppStore.getState().refreshMerchantSupportSummary({ force: true })
      })
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.getMemberSelf).toHaveBeenCalledTimes(2))

      await act(async () => {
        summary403.reject({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '你已不是该店客服' } } } })
        await summaryPromise
      })
      expect(await screen.findByTestId('merchant-support-fatal')).toBeInTheDocument()

      await act(async () => {
        bgSelf200.resolve(makeStaffSelf())
      })
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-support-sheet')).toBeNull()
      expect(screen.queryByText('同任期反转时序正文')).toBeNull()
    }
  })

  it('R3 P1-03: switching shop or tenure resets BOTH channels filters and page to 1 so shop B waiting-human item is visible', async () => {
    // Shop A has 25 items (2 pages); Shop B has 1 waiting-human item (1 page)
    const shopAPage1 = Array.from({ length: 20 }, (_, i) => makeAfterSalesRow(`T-A-${i + 1}`, `店铺A工单${i + 1}`, 100 + i, true))
    const shopAPage2 = Array.from({ length: 5 }, (_, i) => makeAfterSalesRow(`T-A-${21 + i}`, `店铺A第2页工单${i + 1}`, 200 + i, true))
    const shopBPage1 = [makeAfterSalesRow('T-B-1', '店铺B唯一待人工会话', 301, true)]

    let currentShop = 10
    let shopBSelfServed = false
    merchantApi.getMemberSelf.mockImplementation(async () => {
      if (currentShop === 10) {
        return makeStaffSelf({ merchantId: 10, merchantName: '店铺A', dutyTenureKey: 'm:10:staff:19' })
      }
      await Promise.resolve()
      shopBSelfServed = true
      return makeStaffSelf({ merchantId: 11, merchantName: '店铺B', dutyTenureKey: 'm:11:staff:88' })
    })
    merchantApi.getMerchantUnreadSummary.mockImplementation(async () => ({
      merchantId: currentShop,
      dutyTenureKey: currentShop === 10 ? 'm:10:staff:19' : 'm:11:staff:88',
      preSalesUnread: 0,
      afterSalesUnread: 1,
      totalUnread: 1,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 1,
      totalWaitingHuman: 1,
    }))
    const shopBRequests: Array<{ view: string; page?: number }> = []
    merchantApi.listMemberTickets.mockImplementation(async (params: { view: string; page?: number }) => {
      if (!shopBSelfServed) {
        return params.page === 2
          ? { items: shopAPage2, total: 25, page: 2, pageSize: 20 }
          : { items: shopAPage1, total: 25, page: 1, pageSize: 20 }
      }
      shopBRequests.push({ view: params.view, page: params.page })
      return params.page === 1
        ? { items: shopBPage1, total: 1, page: 1, pageSize: 20 }
        : { items: [], total: 1, page: params.page ?? 1, pageSize: 20 }
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('店铺A工单1')).toBeInTheDocument()

    // Navigate to Page 2 in Shop A
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('店铺A第2页工单1')).toBeInTheDocument()

    // Switch to Shop B within the SAME login session
    currentShop = 11
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    // Shop B MUST query page 1 (NEVER inherited page 2!) and render Shop B's waiting-human row!
    expect(await screen.findByText('店铺B唯一待人工会话')).toBeInTheDocument()
    expect(shopBRequests.length).toBeGreaterThanOrEqual(1)
    expect(shopBRequests[shopBRequests.length - 1]).toEqual({ view: 'active', page: 1 })
    expect(shopBRequests.every((r) => r.page === 1 && r.view === 'active')).toBe(true)
  })

  it('R3 P1-04: buyer after-sales post-switch late 404 scrubs revoked A preview from left rail while EMAIL_VERIFICATION_REQUIRED does not', async () => {
    const buyer = makeStaffUser({ id: 506, role: 'user', merchantStaff: null })
    resetStores(buyer, 'sess-r3-p104')

    const makeBuyerTicket = (ticketNo: string, msgId: number, body: string): RequesterTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: `工单-${ticketNo}`,
      status: 'open',
      order: null,
      merchantName: '测试店铺',
      merchantAvatarUrl: null,
      createdAt: '2026-12-27T01:00:00Z',
      lastActivityAt: '2026-12-27T01:00:00Z',
      lastVisibleActivityAt: '2026-12-27T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      escalatedAt: null,
      firstResponseDueAt: '2026-12-28T01:00:00Z',
      firstRespondedAt: null,
      receptionStatus: 'human_active',
      unreadCount: 0,
      messages: [
        {
          id: msgId,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          body,
          eventCode: null,
          createdAt: '2026-12-27T01:00:00Z',
          attachments: [],
        },
      ],
    })

    const replyA404 = makeDeferred<RequesterTicket>()
    const replyAEmailGuard = makeDeferred<RequesterTicket>()

    // 1) Post-switch late 404 while inbox refresh is offline -> MUST scrub A's original protected preview!
    {
      supportApi.listSupportInbox
        .mockResolvedValueOnce({
          items: [
            {
              key: 'after_sales:MNTK-A',
              channel: 'after_sales',
              conversationNo: 'MNTK-A',
              routePath: '/support/MNTK-A',
              title: '测试店铺 · 售后A',
              subtitle: '交付问题',
              merchantName: '测试店铺',
              merchantAvatarUrl: null,
              status: 'open',
              receptionStatus: 'human_active',
              unreadCount: 0,
              lastActivityAt: '2026-12-27T01:00:00Z',
              lastVisibleActivityAt: '2026-12-27T01:00:00Z',
              createdAt: '2026-12-27T00:50:00Z',
              closedAt: null,
              graceCloseAt: null,
              lastMessage: {
                id: 10,
                kind: 'message',
                author: 'merchant',
                senderType: 'human',
                preview: '售后A受保护旧预览',
                hasAttachments: false,
                createdAt: '2026-12-27T01:00:00Z',
              },
              readByCounterparty: null,
            },
            {
              key: 'after_sales:MNTK-B',
              channel: 'after_sales',
              conversationNo: 'MNTK-B',
              routePath: '/support/MNTK-B',
              title: '测试店铺 · 售后B',
              subtitle: '交付问题',
              merchantName: '测试店铺',
              merchantAvatarUrl: null,
              status: 'open',
              receptionStatus: 'human_active',
              unreadCount: 0,
              lastActivityAt: '2026-12-27T00:59:00Z',
              lastVisibleActivityAt: '2026-12-27T00:59:00Z',
              createdAt: '2026-12-27T00:40:00Z',
              closedAt: null,
              graceCloseAt: null,
              lastMessage: {
                id: 20,
                kind: 'message',
                author: 'merchant',
                senderType: 'human',
                preview: '售后B正常预览',
                hasAttachments: false,
                createdAt: '2026-12-27T00:59:00Z',
              },
              readByCounterparty: null,
            },
          ],
          nextCursor: null,
          hasMore: false,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
        })
        .mockRejectedValue(new Error('inbox refresh offline'))
      supportApi.getMyTicket.mockImplementation(async (no: string) =>
        no === 'MNTK-A'
          ? makeBuyerTicket('MNTK-A', 10, '售后A受保护旧预览')
          : makeBuyerTicket('MNTK-B', 20, '售后B正常预览'),
      )
      supportApi.replyToTicket.mockReturnValueOnce(replyA404.promise)

      const v = render(
        <MemoryRouter initialEntries={['/support/MNTK-A']}>
          <Routes>
            <Route element={<SupportWorkspaceLayout />}>
              <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      const page = await screen.findByTestId('support-ticket-page')
      expect(await within(page).findByText('售后A受保护旧预览')).toBeInTheDocument()
      expect(await screen.findByTestId('support-im-list')).toHaveTextContent('售后A受保护旧预览')

      // Send reply on MNTK-A (optimistic preview appears) -> switch to MNTK-B
      fireEvent.change(within(page).getByLabelText('回复内容'), { target: { value: '买家A迟到回复' } })
      fireEvent.click(within(page).getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(supportApi.replyToTicket).toHaveBeenCalledTimes(1))

      fireEvent.click(screen.getAllByTestId('support-ticket-row')[1])
      expect(await within(await screen.findByTestId('support-ticket-page')).findByText('售后B正常预览')).toBeInTheDocument()

      // MNTK-A reply returns 404 while inbox refresh is offline -> MUST scrub BOTH optimistic AND original preview!
      await act(async () => {
        replyA404.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '工单不存在' } } } })
      })
      await waitFor(() => {
        expect(screen.queryByText('买家A迟到回复')).toBeNull()
        expect(screen.queryByText('售后A受保护旧预览')).toBeNull()
      })
      expect(screen.getByTestId('support-im-list')).toHaveTextContent('售后B正常预览')
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Post-switch EMAIL_VERIFICATION_REQUIRED 403 MUST NOT scrub MNTK-A (write-only business guard)!
    {
      resetStores(buyer, 'sess-r3-p104-email')
      supportApi.listSupportInbox
        .mockResolvedValueOnce({
          items: [
            {
              key: 'after_sales:MNTK-A2',
              channel: 'after_sales',
              conversationNo: 'MNTK-A2',
              routePath: '/support/MNTK-A2',
              title: '测试店铺 · 售后A2',
              subtitle: '交付问题',
              merchantName: '测试店铺',
              merchantAvatarUrl: null,
              status: 'open',
              receptionStatus: 'human_active',
              unreadCount: 0,
              lastActivityAt: '2026-12-27T01:00:00Z',
              lastVisibleActivityAt: '2026-12-27T01:00:00Z',
              createdAt: '2026-12-27T00:50:00Z',
              closedAt: null,
              graceCloseAt: null,
              lastMessage: {
                id: 30,
                kind: 'message',
                author: 'merchant',
                senderType: 'human',
                preview: '售后A2可读保留预览',
                hasAttachments: false,
                createdAt: '2026-12-27T01:00:00Z',
              },
              readByCounterparty: null,
            },
            {
              key: 'after_sales:MNTK-B2',
              channel: 'after_sales',
              conversationNo: 'MNTK-B2',
              routePath: '/support/MNTK-B2',
              title: '测试店铺 · 售后B2',
              subtitle: '交付问题',
              merchantName: '测试店铺',
              merchantAvatarUrl: null,
              status: 'open',
              receptionStatus: 'human_active',
              unreadCount: 0,
              lastActivityAt: '2026-12-27T00:59:00Z',
              lastVisibleActivityAt: '2026-12-27T00:59:00Z',
              createdAt: '2026-12-27T00:40:00Z',
              closedAt: null,
              graceCloseAt: null,
              lastMessage: {
                id: 40,
                kind: 'message',
                author: 'merchant',
                senderType: 'human',
                preview: '售后B2预览',
                hasAttachments: false,
                createdAt: '2026-12-27T00:59:00Z',
              },
              readByCounterparty: null,
            },
          ],
          nextCursor: null,
          hasMore: false,
          unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
        })
        .mockRejectedValue(new Error('inbox refresh offline'))
      supportApi.getMyTicket.mockImplementation(async (no: string) =>
        no === 'MNTK-A2'
          ? makeBuyerTicket('MNTK-A2', 30, '售后A2可读保留预览')
          : makeBuyerTicket('MNTK-B2', 40, '售后B2预览'),
      )
      supportApi.replyToTicket.mockReturnValueOnce(replyAEmailGuard.promise)

      const v = render(
        <MemoryRouter initialEntries={['/support/MNTK-A2']}>
          <Routes>
            <Route element={<SupportWorkspaceLayout />}>
              <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      const page = await screen.findByTestId('support-ticket-page')
      expect(await within(page).findByText('售后A2可读保留预览')).toBeInTheDocument()
      fireEvent.change(within(page).getByLabelText('回复内容'), { target: { value: '未验证邮箱草稿' } })
      fireEvent.click(within(page).getByRole('button', { name: '发送回复' }))
      await waitFor(() => expect(supportApi.replyToTicket).toHaveBeenCalledTimes(1))

      fireEvent.click(screen.getAllByTestId('support-ticket-row')[1])
      expect(await within(await screen.findByTestId('support-ticket-page')).findByText('售后B2预览')).toBeInTheDocument()

      await act(async () => {
        replyAEmailGuard.reject({
          response: { status: 403, data: { error: { code: 'EMAIL_VERIFICATION_REQUIRED', message: '请先验证邮箱' } } },
        })
      })
      await waitFor(() => expect(screen.queryByText('未验证邮箱草稿')).toBeNull())
      // Original readable preview MUST remain intact!
      expect(screen.getByTestId('support-im-list')).toHaveTextContent('售后A2可读保留预览')
      v.unmount()
    }
  })

  it('R4 P0-01: ordinary reply 200 arriving AFTER release NEVER exempts subsequent downgraded list on BOTH channels', async () => {
    // 1) After-sales: staff replies -> release happens -> downgraded list starts -> reply 200 arrives first ->
    //    downgraded list arrives while follow-up list/detail fail offline -> BOTH buyer text & reply preview MUST vanish!
    {
      const replyDeferred = makeDeferred<MemberTicket>()
      const downgradedList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [makeAfterSalesRow('T-R4-P0', '售后买家原始绝密内容', 101, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(downgradedList.promise)
        .mockRejectedValue(new Error('list refresh offline'))
      merchantApi.getMemberTicket
        .mockResolvedValueOnce(makeAfterSalesTicket('T-R4-P0', '售后买家原始绝密内容', 101))
        .mockRejectedValue(new Error('detail refresh offline'))
      merchantApi.memberReply.mockReturnValueOnce(replyDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R4-P0']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-support-sheet')
      expect(await within(sheet).findByText('售后买家原始绝密内容')).toBeInTheDocument()

      // Step 1: Staff sends ordinary reply (takeover=false)
      fireEvent.change(within(sheet).getByLabelText('回复内容'), { target: { value: '普通回复预览不应压过撤权' } })
      fireEvent.click(within(sheet).getByRole('button', { name: '回复买家' }))
      await waitFor(() => expect(merchantApi.memberReply).toHaveBeenCalledTimes(1))

      // Step 2: Release happened on server -> downgraded list GET starts BEFORE reply 200 arrives on client
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))

      // Step 3: Delayed reply 200 arrives FIRST (lastActivityAt 00:11) -> gets newer client commitSeq
      const replyTicket = makeAfterSalesTicket('T-R4-P0', '售后买家原始绝密内容', 101)
      replyTicket.lastActivityAt = '2026-12-27T00:11:00Z'
      replyTicket.messages = [
        ...replyTicket.messages,
        {
          id: 102,
          kind: 'message',
          visibility: 'public',
          author: 'merchant',
          senderType: 'human',
          authorName: '小客服',
          body: '普通回复预览不应压过撤权',
          eventCode: null,
          createdAt: '2026-12-27T00:11:00Z',
          attachments: [],
        },
      ]
      await act(async () => {
        replyDeferred.resolve(replyTicket)
      })
      expect(within(sheet).getByText('普通回复预览不应压过撤权')).toBeInTheDocument()

      // Step 4: Downgraded list arrives (canReadFullText:false, lastActivityAt 00:12) while follow-up calls fail offline ->
      // MUST immediately purge BOTH buyer original text AND reply preview from detail & list!
      const downgradedRow = makeAfterSalesRow('T-R4-P0', null, 101, false)
      downgradedRow.lastActivityAt = '2026-12-27T00:12:00Z'
      await act(async () => {
        downgradedList.resolve({ items: [downgradedRow], total: 1, page: 1, pageSize: 20 })
      })
      await waitFor(() => {
        expect(screen.queryByText('售后买家原始绝密内容')).toBeNull()
        expect(screen.queryByText('普通回复预览不应压过撤权')).toBeNull()
      })
      expect(screen.getByTestId('merchant-support-row')).toHaveTextContent('认领后可看全文')
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: identical ordering -> BOTH buyer original text AND reply preview MUST vanish!
    {
      const replyDeferred = makeDeferred<PreSalesMerchantDetail>()
      const downgradedList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [makePreSalesRow('PS-R4-P0', '售前买家原始绝密内容', 201, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(downgradedList.promise)
        .mockRejectedValue(new Error('list refresh offline'))
      preSalesApi.getMerchantPreSales
        .mockResolvedValueOnce(makePreSalesDetail('PS-R4-P0', '售前买家原始绝密内容', 201))
        .mockRejectedValue(new Error('detail refresh offline'))
      preSalesApi.replyMerchantPreSales.mockReturnValueOnce(replyDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R4-P0']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const sheet = await screen.findByTestId('merchant-pre-sales-sheet')
      expect(await within(sheet).findByText('售前买家原始绝密内容')).toBeInTheDocument()

      fireEvent.change(within(sheet).getByLabelText('回复买家内容'), { target: { value: '售前普通回复不应压过撤权' } })
      fireEvent.click(within(sheet).getByTestId('merchant-pre-sales-send'))
      await waitFor(() => expect(preSalesApi.replyMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))

      const replyDetail = makePreSalesDetail('PS-R4-P0', '售前买家原始绝密内容', 201)
      replyDetail.lastActivityAt = '2026-12-27T00:11:00Z'
      replyDetail.messages = [
        ...replyDetail.messages,
        {
          id: 202,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          authorName: '小客服',
          body: '售前普通回复不应压过撤权',
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          citedKnowledgeItemIds: null,
          createdAt: '2026-12-27T00:11:00Z',
        },
      ]
      await act(async () => {
        replyDeferred.resolve(replyDetail)
      })
      expect(within(sheet).getByText('售前普通回复不应压过撤权')).toBeInTheDocument()

      const downgradedRow = makePreSalesRow('PS-R4-P0', null, 201, false)
      downgradedRow.lastActivityAt = '2026-12-27T00:12:00Z'
      await act(async () => {
        downgradedList.resolve({ items: [downgradedRow], total: 1, page: 1, pageSize: 20 })
      })
      await waitFor(() => {
        expect(screen.queryByText('售前买家原始绝密内容')).toBeNull()
        expect(screen.queryByText('售前普通回复不应压过撤权')).toBeNull()
      })
      expect(screen.getByTestId('merchant-pre-sales-row')).toHaveTextContent('认领后可看全文')
      v.unmount()
    }
  })

  it('R4 P1-01: repeated identical downgraded list snapshots while detail re-auth is slow NEVER cause a refresh loop on BOTH channels', async () => {
    // 1) After-sales
    {
      const reauthDetail = makeDeferred<MemberTicket>()
      let listCall = 0
      merchantApi.listMemberTickets.mockImplementation(async () => {
        listCall += 1
        if (listCall === 1) {
          return { items: [makeAfterSalesRow('T-R4-LOOP', '售后初始全文', 101, true)], total: 1, page: 1, pageSize: 20 }
        }
        return { items: [makeAfterSalesRow('T-R4-LOOP', null, 101, false)], total: 1, page: 1, pageSize: 20 }
      })
      merchantApi.getMemberTicket
        .mockResolvedValueOnce(makeAfterSalesTicket('T-R4-LOOP', '售后初始全文', 101))
        .mockReturnValueOnce(reauthDetail.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R4-LOOP']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('售后初始全文')).toBeInTheDocument()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1)
      expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1)

      // Trigger first downgrade via 刷新 -> detail re-auth #2 starts and stays slow;
      // list MUST NOT self-loop!
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))
      expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2)

      // Even if 3 more consecutive identical `canReadFullText:false` list refreshes arrive while re-auth #2 is pending,
      // detail GET count MUST remain strictly 2 (NO re-auth cancellation or loop)!
      for (let i = 0; i < 3; i += 1) {
        fireEvent.click(screen.getByRole('button', { name: '刷新' }))
        await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(3 + i))
      }
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)

      // Slow re-auth #2 finally rejects 403 CLAIM_REQUIRED -> cleanly settles on claim card without loop
      await act(async () => {
        reauthDetail.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(5)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const reauthDetail = makeDeferred<PreSalesMerchantDetail>()
      let listCall = 0
      preSalesApi.listMerchantPreSales.mockImplementation(async () => {
        listCall += 1
        if (listCall === 1) {
          return { items: [makePreSalesRow('PS-R4-LOOP', '售前初始全文', 201, true)], total: 1, page: 1, pageSize: 20 }
        }
        return { items: [makePreSalesRow('PS-R4-LOOP', null, 201, false)], total: 1, page: 1, pageSize: 20 }
      })
      preSalesApi.getMerchantPreSales
        .mockResolvedValueOnce(makePreSalesDetail('PS-R4-LOOP', '售前初始全文', 201))
        .mockReturnValueOnce(reauthDetail.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R4-LOOP']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('售前初始全文')).toBeInTheDocument()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1)
      expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))
      expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2)

      for (let i = 0; i < 3; i += 1) {
        fireEvent.click(screen.getByRole('button', { name: '刷新' }))
        await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(3 + i))
      }
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)

      await act(async () => {
        reauthDetail.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(5)
      v.unmount()
    }
  })

  it('R4 P1-02: claim succeeds even when background list returns repeated claimable snapshot mid-flight AND claim card recovers when list upgrades to readable on BOTH channels', async () => {
    // 1) After-sales
    {
      const claimDeferred = makeDeferred<MemberTicket>()
      const bgClaimableList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R4-CLAIM', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(bgClaimableList.promise)
        .mockResolvedValue({ items: [makeAfterSalesRow('T-R4-CLAIM', '认领后可读售后正文', 101, true)], total: 1, page: 1, pageSize: 20 })
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValueOnce(new Error('bg detail offline'))
        .mockResolvedValue(makeAfterSalesTicket('T-R4-CLAIM', '认领后可读售后正文', 101))
      merchantApi.claimMemberTicket.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R4-CLAIM']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-ticket-claim-required-submit')
      fireEvent.click(claimBtn)
      await waitFor(() => expect(merchantApi.claimMemberTicket).toHaveBeenCalledTimes(1))

      // Background list poll resolves with repeated `canReadFullText:false` BEFORE claim POST resolves
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      await act(async () => {
        bgClaimableList.resolve({ items: [makeAfterSalesRow('T-R4-CLAIM', null, 101, false)], total: 1, page: 1, pageSize: 20 })
      })

      // Claim POST resolves 200 -> MUST display full text and dismiss claim card (NEVER stay stuck on 请先认领)!
      await act(async () => {
        claimDeferred.resolve(makeAfterSalesTicket('T-R4-CLAIM', '认领后可读售后正文', 101))
      })
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('认领后可读售后正文')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-ticket-claim-required-submit')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales (also tests claim card recovering automatically when list upgrades to `canReadFullText:true`)
    {
      const claimDeferred = makeDeferred<PreSalesMerchantDetail>()
      const bgClaimableList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R4-CLAIM', null, 201, false)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(bgClaimableList.promise)
        .mockResolvedValue({ items: [makePreSalesRow('PS-R4-CLAIM', '认领后可读售前正文', 201, true)], total: 1, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValueOnce(new Error('bg detail offline'))
        .mockResolvedValue(makePreSalesDetail('PS-R4-CLAIM', '认领后可读售前正文', 201))
      preSalesApi.claimMerchantPreSales.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R4-CLAIM']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-pre-sales-claim-required-submit')
      fireEvent.click(claimBtn)
      await waitFor(() => expect(preSalesApi.claimMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))
      await act(async () => {
        bgClaimableList.resolve({ items: [makePreSalesRow('PS-R4-CLAIM', null, 201, false)], total: 1, page: 1, pageSize: 20 })
      })

      await act(async () => {
        claimDeferred.resolve(makePreSalesDetail('PS-R4-CLAIM', '认领后可读售前正文', 201))
      })
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('认领后可读售前正文')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-pre-sales-claim-required-submit')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 3) Claim card auto-recovery when a NEWER list snapshot upgrades `canReadFullText:true` (e.g., claimed in another tab)
    {
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R4-UPGRADE', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockResolvedValue({ items: [makeAfterSalesRow('T-R4-UPGRADE', '他标签页认领后自动恢复', 101, true)], total: 1, page: 1, pageSize: 20 })
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockResolvedValue(makeAfterSalesTicket('T-R4-UPGRADE', '他标签页认领后自动恢复', 101))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R4-UPGRADE']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('他标签页认领后自动恢复')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-ticket-claim-required-submit')).toBeNull()
      v.unmount()
    }
  })

  it('R4 P1-03: buyer pre-sales post-switch late detail GET 404 scrubs revoked A preview from left rail without disturbing active B', async () => {
    const buyer = makeStaffUser({ id: 507, role: 'user', merchantStaff: null })
    resetStores(buyer, 'sess-r4-p103')

    const makeBuyerPreSalesDetail = (no: string, msgId: number, body: string): PreSalesBuyerDetail => ({
      conversationNo: no,
      merchantId: 10,
      merchantName: '测试店铺',
      merchantAvatarUrl: null,
      merchantStatus: 'active',
      sourceType: 'shop',
      initialProduct: null,
      sourceProduct: null,
      status: 'open',
      storedStatus: 'open',
      closeReason: null,
      closedAt: null,
      graceCloseAt: null,
      receptionStatus: 'human_active',
      serviceHoursText: null,
      unreadCount: 0,
      lastActivityAt: '2026-12-27T01:00:00Z',
      lastVisibleActivityAt: '2026-12-27T01:00:00Z',
      createdAt: '2026-12-27T00:50:00Z',
      aiEnabled: false,
      aiDisclosureVersion: null,
      buyerMessageEpoch: 1,
      peerReadReceipt: null,
      messages: [
        {
          id: msgId,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          authorDisplayName: '测试店铺 · 客服',
          body,
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          createdAt: '2026-12-27T01:00:00Z',
        },
      ],
    })

    const bgDetailA404 = makeDeferred<PreSalesBuyerDetail>()
    let detailACalls = 0
    supportApi.listSupportInbox
      .mockResolvedValueOnce({
        items: [
          {
            key: 'pre_sales:PS-R4-A',
            channel: 'pre_sales',
            conversationNo: 'PS-R4-A',
            routePath: '/pre-sales/PS-R4-A',
            title: '测试店铺 · 售前A',
            subtitle: '售前咨询',
            merchantId: 10,
            merchantName: '测试店铺',
            merchantAvatarUrl: null,
            status: 'open',
            receptionStatus: 'human_active',
            unreadCount: 0,
            lastActivityAt: '2026-12-27T01:00:00Z',
            lastVisibleActivityAt: '2026-12-27T01:00:00Z',
            createdAt: '2026-12-27T00:50:00Z',
            closedAt: null,
            graceCloseAt: null,
            lastMessage: {
              id: 10,
              kind: 'message',
              author: 'merchant',
              senderType: 'human',
              preview: '买家售前A绝密预览',
              hasAttachments: false,
              createdAt: '2026-12-27T01:00:00Z',
            },
            readByCounterparty: null,
          },
          {
            key: 'pre_sales:PS-R4-B',
            channel: 'pre_sales',
            conversationNo: 'PS-R4-B',
            routePath: '/pre-sales/PS-R4-B',
            title: '测试店铺 · 售前B',
            subtitle: '售前咨询',
            merchantId: 10,
            merchantName: '测试店铺',
            merchantAvatarUrl: null,
            status: 'open',
            receptionStatus: 'human_active',
            unreadCount: 0,
            lastActivityAt: '2026-12-27T00:59:00Z',
            lastVisibleActivityAt: '2026-12-27T00:59:00Z',
            createdAt: '2026-12-27T00:40:00Z',
            closedAt: null,
            graceCloseAt: null,
            lastMessage: {
              id: 20,
              kind: 'message',
              author: 'merchant',
              senderType: 'human',
              preview: '买家售前B正常预览',
              hasAttachments: false,
              createdAt: '2026-12-27T00:59:00Z',
            },
            readByCounterparty: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
        unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
      })
      .mockRejectedValue(new Error('inbox refresh offline'))

    preSalesApi.markBuyerPreSalesRead.mockResolvedValue({ conversationNo: 'ok', lastReadMessageId: 20, lastReadAt: '' })
    preSalesApi.getBuyerPreSales.mockImplementation(async (no: string) => {
      if (no === 'PS-R4-A') {
        detailACalls += 1
        if (detailACalls === 1) return makeBuyerPreSalesDetail('PS-R4-A', 10, '买家售前A绝密预览')
        return bgDetailA404.promise
      }
      return makeBuyerPreSalesDetail('PS-R4-B', 20, '买家售前B正常预览')
    })

    const v = render(
      <MemoryRouter initialEntries={['/pre-sales/PS-R4-A']}>
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/pre-sales/:conversationNo" element={<PreSalesPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(await within(await screen.findByTestId('presales-chat-panel')).findByText('买家售前A绝密预览')).toBeInTheDocument()
    expect(await screen.findByTestId('support-im-list')).toHaveTextContent('买家售前A绝密预览')

    // Trigger incremental detail GET #2 on PS-R4-A via cs.buyer
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    await waitFor(() => expect(detailACalls).toBe(2))

    // Switch to PS-R4-B while PS-R4-A's detail GET #2 is still in flight (and inbox refresh is offline)
    fireEvent.click(screen.getAllByTestId('presales-conversation-row')[1])
    expect(await within(await screen.findByTestId('presales-chat-panel')).findByText('买家售前B正常预览')).toBeInTheDocument()

    // PS-R4-A's detail GET #2 rejects with 404 -> MUST immediately scrub PS-R4-A preview while keeping PS-R4-B!
    await act(async () => {
      bgDetailA404.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '会话不存在' } } } })
    })
    await waitFor(() => {
      expect(screen.queryByText('买家售前A绝密预览')).toBeNull()
    })
    expect(screen.getByTestId('support-im-list')).toHaveTextContent('买家售前B正常预览')
    expect(within(screen.getByTestId('presales-chat-panel')).getByText('买家售前B正常预览')).toBeInTheDocument()
    v.unmount()
  })

  it('R5 P0-01: newer unreadable list (00:12) landing BEFORE delayed claim 200 or detail GET 200 (00:11) blocks text, list preview, and /read on BOTH channels', async () => {
    // 1) After-sales: delayed claim POST 200 (00:11) vs newer unreadable list (00:12) delivered first
    {
      const claimDeferred = makeDeferred<MemberTicket>()
      const newerUnreadableList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [{ ...makeAfterSalesRow('T-R5-REV-CLAIM', null, 101, false), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(newerUnreadableList.promise)
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValue(new Error('detail offline'))
      merchantApi.claimMemberTicket.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-REV-CLAIM']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-ticket-claim-required-submit')
      fireEvent.click(claimBtn)
      await waitFor(() => expect(merchantApi.claimMemberTicket).toHaveBeenCalledTimes(1))

      // Trigger list refresh #2 and deliver newer unreadable snapshot (00:12) FIRST
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      await act(async () => {
        newerUnreadableList.resolve({
          items: [{ ...makeAfterSalesRow('T-R5-REV-CLAIM', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })

      // Delayed claim POST 200 (00:11) arrives AFTER newer unreadable list (00:12)
      await act(async () => {
        claimDeferred.resolve({
          ...makeAfterSalesTicket('T-R5-REV-CLAIM', '迟到认领绝密售后正文', 101),
          lastActivityAt: '2026-12-27T00:11:00Z',
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByText('迟到认领绝密售后正文')).toBeNull()
      expect(merchantApi.markMemberTicketRead).not.toHaveBeenCalled()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) After-sales: delayed detail GET 200 (00:11) vs newer unreadable list (00:12) delivered first
    {
      const detailDeferred = makeDeferred<MemberTicket>()
      const newerUnreadableList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [{ ...makeAfterSalesRow('T-R5-REV-GET', null, 101, false), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(newerUnreadableList.promise)
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockReturnValueOnce(detailDeferred.promise)
        .mockRejectedValue(new Error('reauth offline'))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-REV-GET']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1))
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      await act(async () => {
        newerUnreadableList.resolve({
          items: [{ ...makeAfterSalesRow('T-R5-REV-GET', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      await act(async () => {
        detailDeferred.resolve({
          ...makeAfterSalesTicket('T-R5-REV-GET', '迟到详情绝密售后正文', 101),
          lastActivityAt: '2026-12-27T00:11:00Z',
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByText('迟到详情绝密售后正文')).toBeNull()
      expect(merchantApi.markMemberTicketRead).not.toHaveBeenCalled()
      v.unmount()
      setupDefaultMocks()
    }

    // 3) Pre-sales: delayed claim POST 200 (00:11) vs newer unreadable list (00:12) delivered first
    {
      const claimDeferred = makeDeferred<PreSalesMerchantDetail>()
      const newerUnreadableList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [{ ...makePreSalesRow('PS-R5-REV-CLAIM', null, 201, false), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(newerUnreadableList.promise)
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValue(new Error('detail offline'))
      preSalesApi.claimMerchantPreSales.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-REV-CLAIM']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-pre-sales-claim-required-submit')
      fireEvent.click(claimBtn)
      await waitFor(() => expect(preSalesApi.claimMerchantPreSales).toHaveBeenCalledTimes(1))

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))
      await act(async () => {
        newerUnreadableList.resolve({
          items: [{ ...makePreSalesRow('PS-R5-REV-CLAIM', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      await act(async () => {
        claimDeferred.resolve({
          ...makePreSalesDetail('PS-R5-REV-CLAIM', '迟到认领绝密售前正文', 201),
          lastActivityAt: '2026-12-27T00:11:00Z',
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByText('迟到认领绝密售前正文')).toBeNull()
      expect(preSalesApi.markMerchantPreSalesRead).not.toHaveBeenCalled()
      v.unmount()
      setupDefaultMocks()
    }

    // 4) Pre-sales: delayed detail GET 200 (00:11) vs newer unreadable list (00:12) delivered first
    {
      const detailDeferred = makeDeferred<PreSalesMerchantDetail>()
      const newerUnreadableList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [{ ...makePreSalesRow('PS-R5-REV-GET', null, 201, false), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(newerUnreadableList.promise)
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales
        .mockReturnValueOnce(detailDeferred.promise)
        .mockRejectedValue(new Error('reauth offline'))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-REV-GET']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1))
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))
      await act(async () => {
        newerUnreadableList.resolve({
          items: [{ ...makePreSalesRow('PS-R5-REV-GET', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      await act(async () => {
        detailDeferred.resolve({
          ...makePreSalesDetail('PS-R5-REV-GET', '迟到详情绝密售前正文', 201),
          lastActivityAt: '2026-12-27T00:11:00Z',
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByText('迟到详情绝密售前正文')).toBeNull()
      expect(preSalesApi.markMerchantPreSalesRead).not.toHaveBeenCalled()
      v.unmount()
    }
  })

  it('R5 P1-01: cold-start deep link where detail 403 CLAIM_REQUIRED arrives BEFORE initial list preserves B, never stalls on skeleton, and scrubs stale A on BOTH channels', async () => {
    // 1) After-sales: initial list resolves with `[A (claimable), B (readable)]` after detail 403
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets.mockReturnValueOnce(firstList.promise)
      merchantApi.getMemberTicket.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-COLD-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      await act(async () => {
        firstList.resolve({
          items: [
            makeAfterSalesRow('T-R5-COLD-A', null, 101, false),
            makeAfterSalesRow('T-R5-COLD-B', '冷启动可读工单B', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(await screen.findByText('冷启动可读工单B')).toBeInTheDocument()
      expect(screen.getAllByTestId('merchant-support-row')).toHaveLength(2)
      expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1)
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) After-sales: stale initial list resolves with `[A (readable, stale preview), B (readable)]` after detail 403
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(firstList.promise)
        .mockResolvedValue({
          items: [
            makeAfterSalesRow('T-R5-COLD-STALE', null, 101, false),
            makeAfterSalesRow('T-R5-COLD-B2', '冷启动可读工单B2', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      merchantApi.getMemberTicket.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-COLD-STALE']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      await act(async () => {
        firstList.resolve({
          items: [
            makeAfterSalesRow('T-R5-COLD-STALE', '过期首屏绝密预览', 101, true),
            makeAfterSalesRow('T-R5-COLD-B2', '冷启动可读工单B2', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(await screen.findByText('冷启动可读工单B2')).toBeInTheDocument()
      expect(screen.getAllByTestId('merchant-support-row')).toHaveLength(2)
      expect(screen.queryByText('过期首屏绝密预览')).toBeNull()
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1)
      v.unmount()
      setupDefaultMocks()
    }

    // 3) Pre-sales: initial list resolves with `[A (claimable), B (readable)]` after detail 403
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales.mockReturnValueOnce(firstList.promise)
      preSalesApi.getMerchantPreSales.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-COLD-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      await act(async () => {
        firstList.resolve({
          items: [
            makePreSalesRow('PS-R5-COLD-A', null, 201, false),
            makePreSalesRow('PS-R5-COLD-B', '冷启动可读售前B', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(await screen.findByText('冷启动可读售前B')).toBeInTheDocument()
      expect(screen.getAllByTestId('merchant-pre-sales-row')).toHaveLength(2)
      expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(1)
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1)
      v.unmount()
      setupDefaultMocks()
    }

    // 4) Pre-sales: stale initial list resolves with `[A (readable, stale preview), B (readable)]` after detail 403
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(firstList.promise)
        .mockResolvedValue({
          items: [
            makePreSalesRow('PS-R5-COLD-STALE', null, 201, false),
            makePreSalesRow('PS-R5-COLD-B2', '冷启动可读售前B2', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      preSalesApi.getMerchantPreSales.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-COLD-STALE']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      await act(async () => {
        firstList.resolve({
          items: [
            makePreSalesRow('PS-R5-COLD-STALE', '过期售前首屏绝密预览', 201, true),
            makePreSalesRow('PS-R5-COLD-B2', '冷启动可读售前B2', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(await screen.findByText('冷启动可读售前B2')).toBeInTheDocument()
      expect(screen.getAllByTestId('merchant-pre-sales-row')).toHaveLength(2)
      expect(screen.queryByText('过期售前首屏绝密预览')).toBeNull()
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1)
      v.unmount()
    }
  })

  it('R5 P1-02: mid-claim late background 403 triggers a fresh foreground re-auth GET #3 after claim POST succeeds on BOTH channels', async () => {
    // 1) After-sales
    {
      const bgDetail403 = makeDeferred<MemberTicket>()
      const claimDeferred = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R5-MID403', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockReturnValueOnce(bgDetail403.promise)
        .mockResolvedValueOnce(makeAfterSalesTicket('T-R5-MID403', '重验第三枪恢复的售后正文', 101))
      merchantApi.claimMemberTicket.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-MID403']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()

      // Start background detail GET #2 while claim card is showing
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))

      // Click Claim (in-flight)
      fireEvent.click(screen.getByTestId('merchant-ticket-claim-required-submit'))
      await waitFor(() => expect(merchantApi.claimMemberTicket).toHaveBeenCalledTimes(1))

      // Background GET #2 rejects with 403 CLAIM_REQUIRED (bumps openGen & targetRevocationGen, NOT navGen!)
      await act(async () => {
        bgDetail403.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })

      // Claim POST resolves 200 -> MUST fire fresh foreground detail GET #3 and recover full text!
      await act(async () => {
        claimDeferred.resolve(makeAfterSalesTicket('T-R5-MID403', '认领响应正文', 101))
      })
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('重验第三枪恢复的售后正文')).toBeInTheDocument()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3)
      expect(screen.queryByTestId('merchant-ticket-claim-required-submit')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const bgDetail403 = makeDeferred<PreSalesMerchantDetail>()
      const claimDeferred = makeDeferred<PreSalesMerchantDetail>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R5-MID403', null, 201, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockReturnValueOnce(bgDetail403.promise)
        .mockResolvedValueOnce(makePreSalesDetail('PS-R5-MID403', '重验第三枪恢复的售前正文', 201))
      preSalesApi.claimMerchantPreSales.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-MID403']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))

      fireEvent.click(screen.getByTestId('merchant-pre-sales-claim-required-submit'))
      await waitFor(() => expect(preSalesApi.claimMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        bgDetail403.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })

      await act(async () => {
        claimDeferred.resolve(makePreSalesDetail('PS-R5-MID403', '认领响应售前正文', 201))
      })
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('重验第三枪恢复的售前正文')).toBeInTheDocument()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3)
      expect(screen.queryByTestId('merchant-pre-sales-claim-required-submit')).toBeNull()
      v.unmount()
    }
  })

  it('R5 P1-03: transient background network error does NOT overwrite claimRequired card and cross-tab claim list upgrade auto-recovers on BOTH channels', async () => {
    // 1) After-sales
    {
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R5-BGERR', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValueOnce(new Error('list blip'))
        .mockResolvedValue({ items: [makeAfterSalesRow('T-R5-BGERR', '跨标签认领恢复售后正文', 101, true)], total: 1, page: 1, pageSize: 20 })
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValueOnce(new Error('transient bg network error'))
        .mockResolvedValue(makeAfterSalesTicket('T-R5-BGERR', '跨标签认领恢复售后正文', 101))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R5-BGERR']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()

      // Background GET #2 fails transiently -> MUST keep claimRequired card intact!
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))
      expect(screen.getByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()

      // Another tab claims -> list refresh upgrades to readable -> pane auto-recovers full text!
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('跨标签认领恢复售后正文')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-ticket-claim-required-submit')).toBeNull()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R5-BGERR', null, 201, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValueOnce(new Error('list blip'))
        .mockResolvedValue({ items: [makePreSalesRow('PS-R5-BGERR', '跨标签认领恢复售前正文', 201, true)], total: 1, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockRejectedValueOnce(new Error('transient bg network error'))
        .mockResolvedValue(makePreSalesDetail('PS-R5-BGERR', '跨标签认领恢复售前正文', 201))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R5-BGERR']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))
      expect(screen.getByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('跨标签认领恢复售前正文')).toBeInTheDocument()
      expect(screen.queryByTestId('merchant-pre-sales-claim-required-submit')).toBeNull()
      v.unmount()
    }
  })

  it('R6 P1-01: same-batch unreadable list (00:12) + stale detail 200 (00:10) before React flush still triggers re-auth instead of stalling on skeleton on BOTH channels', async () => {
    // 1) After-sales
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const firstDetail = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(firstList.promise)
        .mockResolvedValue({
          items: [{ ...makeAfterSalesRow('T-R6-BATCH', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      merchantApi.getMemberTicket
        .mockReturnValueOnce(firstDetail.promise)
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R6-BATCH']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => {
        expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1)
        expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1)
      })

      // Resolve unreadable list AND stale detail 200 in the EXACT same React batch before flush
      await act(async () => {
        firstList.resolve({
          items: [{ ...makeAfterSalesRow('T-R6-BATCH', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        firstDetail.resolve({
          ...makeAfterSalesTicket('T-R6-BATCH', '同批过期售后绝密正文', 101),
          lastActivityAt: '2026-12-27T00:10:00Z',
        })
      })

      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('同批过期售后绝密正文')).toBeNull()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      expect(merchantApi.markMemberTicketRead).not.toHaveBeenCalled()

      // Clicking 刷新 with identical unreadable snapshot must NOT loop
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const firstList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const firstDetail = makeDeferred<PreSalesMerchantDetail>()
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(firstList.promise)
        .mockResolvedValue({
          items: [{ ...makePreSalesRow('PS-R6-BATCH', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      preSalesApi.getMerchantPreSales
        .mockReturnValueOnce(firstDetail.promise)
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R6-BATCH']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => {
        expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(1)
        expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1)
      })

      await act(async () => {
        firstList.resolve({
          items: [{ ...makePreSalesRow('PS-R6-BATCH', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        firstDetail.resolve({
          ...makePreSalesDetail('PS-R6-BATCH', '同批过期售前绝密正文', 201),
          lastActivityAt: '2026-12-27T00:10:00Z',
        })
      })

      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('同批过期售前绝密正文')).toBeNull()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      expect(preSalesApi.markMerchantPreSalesRead).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      v.unmount()
    }
  })

  it('R6 P1-02: claim re-auth GET coalesces with online readable list recovery AND repeated readable list refreshes never cancel in-flight recovery on BOTH channels', async () => {
    // 1) After-sales: claim re-auth GET #3 + online readable list (must NOT fire GET #4)
    {
      const bgDetail403 = makeDeferred<MemberTicket>()
      const claimDeferred = makeDeferred<MemberTicket>()
      const reauthDetail3 = makeDeferred<MemberTicket>()
      const postClaimReadableList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R6-REC', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValueOnce(new Error('bg list blip'))
        .mockReturnValueOnce(postClaimReadableList.promise)
        .mockResolvedValue({ items: [makeAfterSalesRow('T-R6-REC', '在线列表与重验合并售后正文', 101, true)], total: 1, page: 1, pageSize: 20 })
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockReturnValueOnce(bgDetail403.promise)
        .mockReturnValueOnce(reauthDetail3.promise)
        .mockRejectedValueOnce(new Error('unexpected duplicate GET #4'))
      merchantApi.claimMemberTicket.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R6-REC']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))

      fireEvent.click(screen.getByTestId('merchant-ticket-claim-required-submit'))
      await waitFor(() => expect(merchantApi.claimMemberTicket).toHaveBeenCalledTimes(1))

      await act(async () => {
        bgDetail403.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })

      await act(async () => {
        claimDeferred.resolve(makeAfterSalesTicket('T-R6-REC', '认领响应售后正文', 101))
      })
      await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(3))

      // Post-claim readable list arrives BEFORE re-auth GET #3 completes -> MUST coalesce (stay at 3 GETs)!
      await act(async () => {
        postClaimReadableList.resolve({
          items: [makeAfterSalesRow('T-R6-REC', '在线列表与重验合并售后正文', 101, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3)

      // GET #3 resolves 200 -> renders cleanly without being cancelled!
      await act(async () => {
        reauthDetail3.resolve(makeAfterSalesTicket('T-R6-REC', '在线列表与重验合并售后正文', 101))
      })
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('在线列表与重验合并售后正文')).toBeInTheDocument()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: claim re-auth GET #3 + online readable list (must NOT fire GET #4)
    {
      const bgDetail403 = makeDeferred<PreSalesMerchantDetail>()
      const claimDeferred = makeDeferred<PreSalesMerchantDetail>()
      const reauthDetail3 = makeDeferred<PreSalesMerchantDetail>()
      const postClaimReadableList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R6-REC', null, 201, false)], total: 1, page: 1, pageSize: 20 })
        .mockRejectedValueOnce(new Error('bg list blip'))
        .mockReturnValueOnce(postClaimReadableList.promise)
        .mockResolvedValue({ items: [makePreSalesRow('PS-R6-REC', '在线列表与重验合并售前正文', 201, true)], total: 1, page: 1, pageSize: 20 })
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockReturnValueOnce(bgDetail403.promise)
        .mockReturnValueOnce(reauthDetail3.promise)
        .mockRejectedValueOnce(new Error('unexpected duplicate GET #4'))
      preSalesApi.claimMerchantPreSales.mockReturnValueOnce(claimDeferred.promise)

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R6-REC']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()

      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2))

      fireEvent.click(screen.getByTestId('merchant-pre-sales-claim-required-submit'))
      await waitFor(() => expect(preSalesApi.claimMerchantPreSales).toHaveBeenCalledTimes(1))

      await act(async () => {
        bgDetail403.reject({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
      })

      await act(async () => {
        claimDeferred.resolve(makePreSalesDetail('PS-R6-REC', '认领响应售前正文', 201))
      })
      await waitFor(() => expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(3))

      await act(async () => {
        postClaimReadableList.resolve({
          items: [makePreSalesRow('PS-R6-REC', '在线列表与重验合并售前正文', 201, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3)

      await act(async () => {
        reauthDetail3.resolve(makePreSalesDetail('PS-R6-REC', '在线列表与重验合并售前正文', 201))
      })
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('在线列表与重验合并售前正文')).toBeInTheDocument()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(3)
      v.unmount()
      setupDefaultMocks()
    }

    // 3) Repeated 4x identical readable list refreshes while recovery GET #2 is in flight -> stays 2 GETs, AND retries cleanly if GET #2 fails!
    {
      const recovery2 = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R6-REPEAT', null, 101, false)], total: 1, page: 1, pageSize: 20 })
        .mockResolvedValue({ items: [makeAfterSalesRow('T-R6-REPEAT', '连刷四次可读售后正文', 101, true)], total: 1, page: 1, pageSize: 20 })
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockReturnValueOnce(recovery2.promise)
        .mockResolvedValueOnce(makeAfterSalesTicket('T-R6-REPEAT', '失败后重试恢复售后正文', 101))

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R6-REPEAT']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()

      for (let i = 2; i <= 5; i++) {
        fireEvent.click(screen.getByRole('button', { name: '刷新' }))
        await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(i))
      }
      // All 4 readable refreshes MUST coalesce onto single recovery GET #2!
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)

      // If GET #2 fails transiently, the next readable list refresh MUST be allowed to retry (GET #3)!
      await act(async () => {
        recovery2.reject(new Error('recovery #2 transient blip'))
      })
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(6))
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('失败后重试恢复售后正文')).toBeInTheDocument()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3)
      v.unmount()
    }
  })

  it('R6 P1-03: late pre-revocation list scrub preserves post-revocation claim overlay while scrubbing stale pre-revocation text on BOTH channels', async () => {
    // 1) After-sales
    {
      const staleFirstList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(staleFirstList.promise)
        .mockRejectedValue(new Error('post-claim list offline'))
      merchantApi.getMemberTicket.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })
      merchantApi.claimMemberTicket.mockResolvedValueOnce({
        ...makeAfterSalesTicket('T-R6-SCRUB-A', '认领后确认新售后正文', 105),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R6-SCRUB-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-ticket-claim-required-submit')
      fireEvent.click(claimBtn)
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('认领后确认新售后正文')).toBeInTheDocument()

      // Stale pre-revocation list #1 finally resolves with old readable A + normal B
      await act(async () => {
        staleFirstList.resolve({
          items: [
            { ...makeAfterSalesRow('T-R6-SCRUB-A', '撤权前旧售后文本', 101, true), lastActivityAt: '2026-12-27T00:10:00Z' },
            makeAfterSalesRow('T-R6-SCRUB-B', '正常工单B预览', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })

      const rows = await screen.findAllByTestId('merchant-support-row')
      expect(rows).toHaveLength(2)
      expect(rows[0]).toHaveTextContent('认领后确认新售后正文')
      expect(rows[0]).not.toHaveTextContent('撤权前旧售后文本')
      expect(rows[0]).not.toHaveTextContent('认领后可看全文')
      expect(rows[1]).toHaveTextContent('正常工单B预览')
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('认领后确认新售后正文')).toBeInTheDocument()
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const staleFirstList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(staleFirstList.promise)
        .mockRejectedValue(new Error('post-claim list offline'))
      preSalesApi.getMerchantPreSales.mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })
      preSalesApi.claimMerchantPreSales.mockResolvedValueOnce({
        ...makePreSalesDetail('PS-R6-SCRUB-A', '认领后确认新售前正文', 205),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R6-SCRUB-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      const claimBtn = await screen.findByTestId('merchant-pre-sales-claim-required-submit')
      fireEvent.click(claimBtn)
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('认领后确认新售前正文')).toBeInTheDocument()

      await act(async () => {
        staleFirstList.resolve({
          items: [
            { ...makePreSalesRow('PS-R6-SCRUB-A', '撤权前旧售前文本', 201, true), lastActivityAt: '2026-12-27T00:10:00Z' },
            makePreSalesRow('PS-R6-SCRUB-B', '正常售前B预览', 202, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })

      const rows = await screen.findAllByTestId('merchant-pre-sales-row')
      expect(rows).toHaveLength(2)
      expect(rows[0]).toHaveTextContent('认领后确认新售前正文')
      expect(rows[0]).not.toHaveTextContent('撤权前旧售前文本')
      expect(rows[0]).not.toHaveTextContent('认领后可看全文')
      expect(rows[1]).toHaveTextContent('正常售前B预览')
      expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('认领后确认新售前正文')).toBeInTheDocument()
      v.unmount()
    }
  })

  it('R7 P0-01: two same-batch list responses (list #1 downgrades A to claimable, list #2 returns only B) still immediately purge A full-text and re-auth on BOTH channels', async () => {
    // 1) After-sales
    {
      const list2 = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const list3 = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({ items: [makeAfterSalesRow('T-R7-A', '旧可读售后正文PriorContent', 101, true)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(list2.promise)
        .mockReturnValueOnce(list3.promise)
      merchantApi.getMemberTicket
        .mockResolvedValueOnce(makeAfterSalesTicket('T-R7-A', '旧可读售后正文PriorContent', 101))
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R7-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('旧可读售后正文PriorContent')).toBeInTheDocument()

      // Click 刷新 twice so two in-flight list requests exist simultaneously
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(3))

      // Resolve list #2 (A downgraded) and list #3 (only B — A disappeared!) in the SAME React batch
      await act(async () => {
        list2.resolve({
          items: [{ ...makeAfterSalesRow('T-R7-A', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        list3.resolve({
          items: [makeAfterSalesRow('T-R7-B', '只剩工单B', 202, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })

      expect(await screen.findByText('只剩工单B')).toBeInTheDocument()
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('旧可读售后正文PriorContent')).toBeNull()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const list2 = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const list3 = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({ items: [makePreSalesRow('PS-R7-A', '旧可读售前正文PriorContent', 201, true)], total: 1, page: 1, pageSize: 20 })
        .mockReturnValueOnce(list2.promise)
        .mockReturnValueOnce(list3.promise)
      preSalesApi.getMerchantPreSales
        .mockResolvedValueOnce(makePreSalesDetail('PS-R7-A', '旧可读售前正文PriorContent', 201))
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R7-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('旧可读售前正文PriorContent')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(3))

      await act(async () => {
        list2.resolve({
          items: [{ ...makePreSalesRow('PS-R7-A', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        list3.resolve({
          items: [makePreSalesRow('PS-R7-B', '只剩售前B', 302, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })

      expect(await screen.findByText('只剩售前B')).toBeInTheDocument()
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('旧可读售前正文PriorContent')).toBeNull()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      v.unmount()
    }
  })

  it('R7 P1-01: cold-start deep link with two same-batch lists (A claimable -> only B) + stale detail 200 still triggers re-auth instead of stalling on skeleton on BOTH channels', async () => {
    // 1) After-sales
    {
      const list1 = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const list2 = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const staleDetail = makeDeferred<MemberTicket>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(list1.promise)
        .mockReturnValueOnce(list2.promise)
      merchantApi.getMemberTicket
        .mockReturnValueOnce(staleDetail.promise)
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R7-COLD']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => {
        expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(1)
        expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1)
      })
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))

      await act(async () => {
        list1.resolve({
          items: [{ ...makeAfterSalesRow('T-R7-COLD', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        list2.resolve({
          items: [makeAfterSalesRow('T-R7-COLD-B', '冷启动只剩B', 102, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        staleDetail.resolve({
          ...makeAfterSalesTicket('T-R7-COLD', '冷启动同批旧售后正文', 101),
          lastActivityAt: '2026-12-27T00:10:00Z',
        })
      })

      expect(await screen.findByText('冷启动只剩B')).toBeInTheDocument()
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('冷启动同批旧售后正文')).toBeNull()
      expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales
    {
      const list1 = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const list2 = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const staleDetail = makeDeferred<PreSalesMerchantDetail>()
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(list1.promise)
        .mockReturnValueOnce(list2.promise)
      preSalesApi.getMerchantPreSales
        .mockReturnValueOnce(staleDetail.promise)
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R7-COLD']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      await waitFor(() => {
        expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(1)
        expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(1)
      })
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))

      await act(async () => {
        list1.resolve({
          items: [{ ...makePreSalesRow('PS-R7-COLD', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        list2.resolve({
          items: [makePreSalesRow('PS-R7-COLD-B', '冷启动只剩售前B', 202, true)],
          total: 1,
          page: 1,
          pageSize: 20,
        })
        await Promise.resolve()
        staleDetail.resolve({
          ...makePreSalesDetail('PS-R7-COLD', '冷启动同批旧售前正文', 201),
          lastActivityAt: '2026-12-27T00:10:00Z',
        })
      })

      expect(await screen.findByText('冷启动只剩售前B')).toBeInTheDocument()
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('冷启动同批旧售前正文')).toBeNull()
      expect(preSalesApi.getMerchantPreSales).toHaveBeenCalledTimes(2)
      v.unmount()
    }
  })

  it('R7 P1-02: ordinary detail GET after explicit claim preserves claimAuthorityLayer in BOTH orders (stale list first OR detail GET first) on BOTH channels', async () => {
    // 1) After-sales: stale list first, then ordinary detail GET (MoreRecent)
    {
      const staleFirstList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockReturnValueOnce(staleFirstList.promise)
        .mockRejectedValue(new Error('list offline'))
      merchantApi.getMemberTicket
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockResolvedValueOnce({
          ...makeAfterSalesTicket('T-R7-CLAIM-1', '普通GET更新后的售后最新消息MoreRecent', 108),
          lastActivityAt: '2026-12-27T00:12:00Z',
        })
      merchantApi.claimMemberTicket.mockResolvedValueOnce({
        ...makeAfterSalesTicket('T-R7-CLAIM-1', '认领确认售后Confirmed', 105),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R7-CLAIM-1']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      fireEvent.click(await screen.findByTestId('merchant-ticket-claim-required-submit'))
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('认领确认售后Confirmed')).toBeInTheDocument()

      await act(async () => {
        staleFirstList.resolve({
          items: [{ ...makeAfterSalesRow('T-R7-CLAIM-1', '旧过期售后文本', 101, true), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      expect(await screen.findByTestId('merchant-support-row')).toHaveTextContent('认领确认售后Confirmed')

      // Now cs.merchant triggers ordinary detail GET with MoreRecent -> list MUST upgrade to MoreRecent, NEVER fall back to 认领后可看全文!
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('普通GET更新后的售后最新消息MoreRecent')).toBeInTheDocument()
      const row = screen.getByTestId('merchant-support-row')
      expect(row).toHaveTextContent('普通GET更新后的售后最新消息MoreRecent')
      expect(row).not.toHaveTextContent('认领后可看全文')
      expect(row).not.toHaveTextContent('旧过期售后文本')
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: ordinary detail GET (MoreRecent) FIRST, then stale pre-revocation list lands late!
    {
      const staleFirstList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockReturnValueOnce(staleFirstList.promise)
        .mockRejectedValue(new Error('list offline'))
      preSalesApi.getMerchantPreSales
        .mockRejectedValueOnce({
          response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
        })
        .mockResolvedValueOnce({
          ...makePreSalesDetail('PS-R7-CLAIM-2', '普通GET更新后的售前最新消息MoreRecent', 208),
          lastActivityAt: '2026-12-27T00:12:00Z',
        })
      preSalesApi.claimMerchantPreSales.mockResolvedValueOnce({
        ...makePreSalesDetail('PS-R7-CLAIM-2', '认领确认售前Confirmed', 205),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R7-CLAIM-2']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      fireEvent.click(await screen.findByTestId('merchant-pre-sales-claim-required-submit'))
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('认领确认售前Confirmed')).toBeInTheDocument()

      // Ordinary detail GET runs BEFORE stale pre-revocation list lands
      await act(async () => {
        getInvalidationScheduler().publishNow('cs.merchant')
      })
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('普通GET更新后的售前最新消息MoreRecent')).toBeInTheDocument()

      // Stale pre-revocation list lands late -> MUST scrub old text AND preserve MoreRecent via claimAuthorityLayer!
      await act(async () => {
        staleFirstList.resolve({
          items: [{ ...makePreSalesRow('PS-R7-CLAIM-2', '旧过期售前文本', 201, true), lastActivityAt: '2026-12-27T00:10:00Z' }],
          total: 1,
          page: 1,
          pageSize: 20,
        })
      })
      const row = await screen.findByTestId('merchant-pre-sales-row')
      expect(row).toHaveTextContent('普通GET更新后的售前最新消息MoreRecent')
      expect(row).not.toHaveTextContent('认领后可看全文')
      expect(row).not.toHaveTextContent('旧过期售前文本')
      v.unmount()
    }
  })

  it('R8 P1-01: after claim + A->B->A return + unsent draft, late pre-claim list L preserves detail & draft with 0 extra GETs (even same msgId / offline re-auth), while newer real revocation still purges on BOTH channels', async () => {
    // 1) After-sales: A -> pending pre-claim list L -> claim A -> switch B -> return A (same msgId 101) -> type draft -> L lands late (follow-up GET would fail offline!) -> then newer 00:12 real revocation purges!
    {
      const preClaimListL = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      const postClaimList = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
      merchantApi.listMemberTickets
        .mockResolvedValueOnce({
          items: [
            { ...makeAfterSalesRow('T-R8-A', null, 101, false), lastActivityAt: '2026-12-27T00:10:00Z' },
            makeAfterSalesRow('T-R8-B', '正常售后B', 201, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(preClaimListL.promise)
        .mockReturnValueOnce(postClaimList.promise)
        .mockResolvedValueOnce({
          items: [
            { ...makeAfterSalesRow('T-R8-A', null, 101, false), lastActivityAt: '2026-12-27T00:12:00Z' },
            makeAfterSalesRow('T-R8-B', '正常售后B', 201, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })

      let aGetCount = 0
      merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
        if (no === 'T-R8-B') return makeAfterSalesTicket('T-R8-B', '正常售后B', 201)
        aGetCount += 1
        if (aGetCount === 1) {
          throw { response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } }
        }
        if (aGetCount === 2) {
          return {
            ...makeAfterSalesTicket('T-R8-A', '认领后返回A的售后正文', 101),
            lastActivityAt: '2026-12-27T00:11:00Z',
          }
        }
        throw { response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } }
      })
      merchantApi.claimMemberTicket.mockResolvedValueOnce({
        ...makeAfterSalesTicket('T-R8-A', '认领后返回A的售后正文', 101),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?ticket=T-R8-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(await screen.findAllByTestId('merchant-support-row')).toHaveLength(2)

      // Start pre-claim list refresh L (stays pending across claim & A->B->A!)
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))

      // Claim A -> post-claim list stays pending
      fireEvent.click(screen.getByTestId('merchant-ticket-claim-required-submit'))
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('认领后返回A的售后正文')).toBeInTheDocument()

      // Switch to B, then return to A (resets pane-local lastAuthorizingMutationCommitSeqRef!)
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('正常售后B')).toBeInTheDocument()
      fireEvent.click(screen.getAllByTestId('merchant-support-row')[0])
      expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('认领后返回A的售后正文')).toBeInTheDocument()
      expect(aGetCount).toBe(2)

      // Type unsent draft into A's composer
      const draftBox = within(screen.getByTestId('merchant-support-sheet')).getByPlaceholderText('买家会收到通知') as HTMLTextAreaElement
      fireEvent.change(draftBox, { target: { value: 'Unsent draft' } })
      expect(draftBox.value).toBe('Unsent draft')

      // Pre-claim list L lands late with stale claimable A (00:10) -> MUST NOT purge detail, MUST NOT fire extra GET, MUST keep draft!
      await act(async () => {
        preClaimListL.resolve({
          items: [
            { ...makeAfterSalesRow('T-R8-A', null, 101, false), lastActivityAt: '2026-12-27T00:10:00Z' },
            makeAfterSalesRow('T-R8-B', '正常售后B', 201, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(aGetCount).toBe(2)
      expect(within(screen.getByTestId('merchant-support-sheet')).getByText('认领后返回A的售后正文')).toBeInTheDocument()
      expect((within(screen.getByTestId('merchant-support-sheet')).getByPlaceholderText('买家会收到通知') as HTMLTextAreaElement).value).toBe('Unsent draft')
      expect(screen.getAllByTestId('merchant-support-row')[0]).toHaveTextContent('认领后返回A的售后正文')

      // Now a genuinely newer real revocation (00:12 > 00:11) arrives -> MUST immediately purge detail & trigger re-auth GET #3!
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(4))
      expect(await screen.findByTestId('merchant-ticket-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('认领后返回A的售后正文')).toBeNull()
      expect(aGetCount).toBe(3)
      v.unmount()
      setupDefaultMocks()
    }

    // 2) Pre-sales: exact symmetric A -> pending L -> claim A -> B -> A (same msgId 201) -> unsent draft -> late L preserves detail & draft -> newer 00:12 real revocation purges!
    {
      const preClaimListL = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      const postClaimList = makeDeferred<{ items: ReturnType<typeof makePreSalesRow>[]; total: number; page: number; pageSize: number }>()
      preSalesApi.listMerchantPreSales
        .mockResolvedValueOnce({
          items: [
            { ...makePreSalesRow('PS-R8-A', null, 201, false), lastActivityAt: '2026-12-27T00:10:00Z' },
            makePreSalesRow('PS-R8-B', '正常售前B', 301, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockReturnValueOnce(preClaimListL.promise)
        .mockReturnValueOnce(postClaimList.promise)
        .mockResolvedValueOnce({
          items: [
            { ...makePreSalesRow('PS-R8-A', null, 201, false), lastActivityAt: '2026-12-27T00:12:00Z' },
            makePreSalesRow('PS-R8-B', '正常售前B', 301, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })

      let aGetCount = 0
      preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) => {
        if (no === 'PS-R8-B') return makePreSalesDetail('PS-R8-B', '正常售前B', 301)
        aGetCount += 1
        if (aGetCount === 1) {
          throw { response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } }
        }
        if (aGetCount === 2) {
          return {
            ...makePreSalesDetail('PS-R8-A', '认领后返回A的售前正文', 201),
            lastActivityAt: '2026-12-27T00:11:00Z',
          }
        }
        throw { response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } }
      })
      preSalesApi.claimMerchantPreSales.mockResolvedValueOnce({
        ...makePreSalesDetail('PS-R8-A', '认领后返回A的售前正文', 201),
        lastActivityAt: '2026-12-27T00:11:00Z',
      })

      const v = render(
        <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-R8-A']}>
          <MerchantSupportPage />
        </MemoryRouter>,
      )
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(await screen.findAllByTestId('merchant-pre-sales-row')).toHaveLength(2)

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2))

      fireEvent.click(screen.getByTestId('merchant-pre-sales-claim-required-submit'))
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('认领后返回A的售前正文')).toBeInTheDocument()

      fireEvent.click(screen.getAllByTestId('merchant-pre-sales-row')[1])
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('正常售前B')).toBeInTheDocument()
      fireEvent.click(screen.getAllByTestId('merchant-pre-sales-row')[0])
      expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('认领后返回A的售前正文')).toBeInTheDocument()
      expect(aGetCount).toBe(2)

      const draftBox = within(screen.getByTestId('merchant-pre-sales-sheet')).getByLabelText('回复买家内容') as HTMLTextAreaElement
      fireEvent.change(draftBox, { target: { value: 'Unsent draft' } })
      expect(draftBox.value).toBe('Unsent draft')

      await act(async () => {
        preClaimListL.resolve({
          items: [
            { ...makePreSalesRow('PS-R8-A', null, 201, false), lastActivityAt: '2026-12-27T00:10:00Z' },
            makePreSalesRow('PS-R8-B', '正常售前B', 301, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
      })
      expect(aGetCount).toBe(2)
      expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('认领后返回A的售前正文')).toBeInTheDocument()
      expect((within(screen.getByTestId('merchant-pre-sales-sheet')).getByLabelText('回复买家内容') as HTMLTextAreaElement).value).toBe('Unsent draft')
      expect(screen.getAllByTestId('merchant-pre-sales-row')[0]).toHaveTextContent('认领后返回A的售前正文')

      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(4))
      expect(await screen.findByTestId('merchant-pre-sales-claim-required-submit')).toBeInTheDocument()
      expect(screen.queryByText('认领后返回A的售前正文')).toBeNull()
      expect(aGetCount).toBe(3)
      v.unmount()
    }
  })
})
