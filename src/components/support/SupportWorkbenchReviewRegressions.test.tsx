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

    // 3) After-sales: reply POST started BEFORE `bulk_release` (duty offline with releaseActiveClaims=true) ->
    //    late reply 2xx arrives AFTER bulk_release -> MUST NOT resurrect protected text (`reqBulkAuthGen` mismatch)!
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
            makeAfterSalesRow('T-BULKA', 'BULK前初始正文', 101, true),
            makeAfterSalesRow('T-BULKB', 'BULK前B正文', 102, true),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockResolvedValueOnce({
          items: [
            makeAfterSalesRow('T-BULKA', null, 101, false),
            makeAfterSalesRow('T-BULKB', null, 102, false),
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        })
        .mockRejectedValue(new Error('list offline'))
      let bulkATicketCalls = 0
      merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
        if (no === 'T-BULKA') {
          bulkATicketCalls += 1
          if (bulkATicketCalls === 1) return makeAfterSalesTicket('T-BULKA', 'BULK前初始正文', 101)
          throw { response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } }
        }
        return makeAfterSalesTicket('T-BULKB', 'BULK前B正文', 102)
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

      // Go offline with bulk release while replyA is still in flight
      fireEvent.click(screen.getByTestId('merchant-duty-offline'))
      const dialog = await screen.findByTestId('merchant-duty-offline-dialog')
      fireEvent.click(within(dialog).getByTestId('merchant-duty-offline-confirm'))
      await waitFor(() => expect(screen.queryByText('BULK迟到回复正文')).toBeNull())

      // Late 2xx arrives AFTER bulk_release -> reqBulkAuthGen mismatch MUST reject projection!
      await act(async () => {
        replyA.resolve(makeAfterSalesTicket('T-BULKA', 'BULK迟到回复正文', 106))
      })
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
        expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2)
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
        expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledTimes(2)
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
})
