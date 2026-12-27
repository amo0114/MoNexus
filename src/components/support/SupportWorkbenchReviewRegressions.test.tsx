import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { AuthUser } from '../../types/merchant'
import type {
  MemberTicket,
  MerchantMemberSelf,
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
import MerchantCustomerServicePage from '../../pages/merchant/MerchantCustomerServicePage'
import MerchantApplyPage from '../../pages/MerchantApplyPage'
import MerchantSupportJoinPage from '../../pages/MerchantSupportJoinPage'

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

describe('Astra R1 Code Review Regressions (P0-01..P0-03, P1-02..P1-08)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
    merchantApi.heartbeatMerchantPresence.mockResolvedValue({
      ok: false,
      presenceMode: 'disabled',
      leaseId: 'l1',
      dutyTenureKey: 'm:10:staff:19',
      activeLeaseCount: null,
      leaseExpiresAt: null,
      leaseTtlMs: 120000,
      heartbeatIntervalMs: 45000,
      shopPresence: null,
    })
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
  })

  afterEach(() => {
    getInvalidationScheduler().clearAll()
  })

  it('P0-01: late detail GET, personal /read, and reply POST 403/404 after switching A->B immediately scrub A preview without disturbing B (both channels)', async () => {
    // 1) After-sales: late detail GET 404 + late personal /read 403 CLAIM_REQUIRED + late reply POST 404
    const bgGetA = makeDeferred<MemberTicket>()
    const readA = makeDeferred<{ ticketNo: string; lastReadMessageId: number; lastReadAt: string }>()
    const replyA = makeDeferred<MemberTicket>()

    merchantApi.listMemberTickets
      .mockResolvedValueOnce({
        items: [
          makeAfterSalesRow('T-A', '机密售后A正文', 101, true),
          makeAfterSalesRow('T-B', '正常售后B正文', 102, true),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('list refresh offline'))

    let detailACalls = 0
    merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
      if (no === 'T-A') {
        detailACalls += 1
        if (detailACalls === 1) return makeAfterSalesTicket('T-A', '机密售后A正文', 101)
        return bgGetA.promise
      }
      return makeAfterSalesTicket('T-B', '正常售后B正文', 102)
    })
    merchantApi.markMemberTicketRead.mockImplementation((no: string) => {
      if (no === 'T-A') return readA.promise
      return Promise.resolve({ ticketNo: no, lastReadMessageId: 102, lastReadAt: '' })
    })
    merchantApi.memberReply.mockReturnValueOnce(replyA.promise)

    const view1 = render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-A']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('机密售后A正文')).toBeInTheDocument()
    // Trigger background detail GET + send reply on A (stays pending)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    fireEvent.change(within(screen.getByTestId('merchant-support-sheet')).getByLabelText('回复内容'), {
      target: { value: 'A在途回复' },
    })
    fireEvent.click(within(screen.getByTestId('merchant-support-sheet')).getByRole('button', { name: '回复买家' }))

    // Switch to B while A's detail GET, personal /read, and reply POST are all pending
    const rows = screen.getAllByTestId('merchant-support-row')
    fireEvent.click(rows[1])
    expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('正常售后B正文')).toBeInTheDocument()

    // Reject A's late detail GET with 404 (while list refresh stays offline!) -> A's preview MUST vanish immediately!
    await act(async () => {
      bgGetA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
    })
    await waitFor(() => {
      expect(screen.queryByText('机密售后A正文')).toBeNull()
      expect(screen.queryByText('A在途回复')).toBeNull()
    })
    // B remains untouched!
    expect(within(screen.getByTestId('merchant-support-sheet')).getByText('正常售后B正文')).toBeInTheDocument()

    // Also settle late personal /read 403 CLAIM_REQUIRED & reply 404 safely without disturbing B
    await act(async () => {
      readA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
      replyA.reject({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '无权查看' } } } })
    })
    expect(within(screen.getByTestId('merchant-support-sheet')).getByText('正常售后B正文')).toBeInTheDocument()
    view1.unmount()

    // 2) Pre-sales: late personal /read 403 CLAIM_REQUIRED after switching A->B scrubs A preview immediately
    const psReadA = makeDeferred<{ conversationNo: string; lastReadMessageId: number; lastReadAt: string }>()
    preSalesApi.listMerchantPreSales
      .mockResolvedValueOnce({
        items: [
          makePreSalesRow('PS-A', '机密售前A正文', 201, true),
          makePreSalesRow('PS-B', '正常售前B正文', 202, true),
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('pre-sales list offline'))
    preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) =>
      no === 'PS-A' ? makePreSalesDetail('PS-A', '机密售前A正文', 201) : makePreSalesDetail('PS-B', '正常售前B正文', 202),
    )
    preSalesApi.markMerchantPreSalesRead.mockImplementation((no: string) => {
      if (no === 'PS-A') return psReadA.promise
      return Promise.resolve({ conversationNo: no, lastReadMessageId: 202, lastReadAt: '' })
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-A']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('机密售前A正文')).toBeInTheDocument()
    const psRows = screen.getAllByTestId('merchant-pre-sales-row')
    fireEvent.click(psRows[1])
    expect(await within(screen.getByTestId('merchant-pre-sales-sheet')).findByText('正常售前B正文')).toBeInTheDocument()

    await act(async () => {
      psReadA.reject({ response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } } })
    })
    await waitFor(() => expect(screen.queryByText('机密售前A正文')).toBeNull())
    expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('正常售前B正文')).toBeInTheDocument()
  })

  it('P0-02: ordinary detail GET NEVER overrides an authoritative list downgrade (canReadFullText: false) in after-sales or pre-sales', async () => {
    const listDeferred = makeDeferred<{ items: ReturnType<typeof makeAfterSalesRow>[]; total: number; page: number; pageSize: number }>()
    merchantApi.listMemberTickets.mockReturnValueOnce(listDeferred.promise)
    merchantApi.getMemberTicket
      .mockResolvedValueOnce(makeAfterSalesTicket('T-DOWN', '降权前保密正文', 101))
      .mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-DOWN']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Detail GET resolves BEFORE the earlier-started list GET resolves
    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('降权前保密正文')).toBeInTheDocument()

    // Now the list GET resolves with post-release `canReadFullText: false, lastMessage: null`
    await act(async () => {
      listDeferred.resolve({
        items: [makeAfterSalesRow('T-DOWN', null, 101, false)],
        total: 1,
        page: 1,
        pageSize: 20,
      })
    })

    // BOTH list AND detail MUST immediately purge the protected text (0 occurrences)!
    await waitFor(() => {
      expect(screen.queryAllByText('降权前保密正文')).toHaveLength(0)
    })
    expect(await screen.findByTestId('merchant-ticket-claim-required')).toBeInTheDocument()
  })

  it('P0-03: current-scope summary 403 immediately evicts open workbench even when /self, list, and detail fail with network errors; historical forbidden recovers cleanly on re-hire', async () => {
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({
        items: [makeAfterSalesRow('T-EVICT', '将被摘要403清除的正文', 101, true)],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('network down'))
    merchantApi.getMemberTicket
      .mockResolvedValueOnce(makeAfterSalesTicket('T-EVICT', '将被摘要403清除的正文', 101))
      .mockRejectedValue(new Error('network down'))
    merchantApi.getMemberSelf
      .mockResolvedValueOnce(makeStaffSelf())
      .mockRejectedValue(new Error('network down'))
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
      .mockRejectedValueOnce({
        response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '你已不是该店铺客服' } } },
      })

    const view = render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-EVICT']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('将被摘要403清除的正文')).toBeInTheDocument()

    // Trigger sync: summary returns 403 while /self, list, and detail all fail with transient network errors
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    await waitFor(() => {
      expect(screen.queryAllByText('将被摘要403清除的正文')).toHaveLength(0)
      expect(screen.getByTestId('merchant-support-fatal')).toBeInTheDocument()
    })
    view.unmount()

    // Re-hire recovery: stale historical `forbidden` in store MUST NOT falsely evict a freshly confirmed new tenure!
    useAppStore.setState({
      merchantSupportSummary: null,
      merchantSupportSummaryStatus: 'forbidden',
      merchantSupportSummaryScope: null,
      merchantSupportSummaryForbiddenScope: { sessionKey: 'sess-19', merchantId: 10, dutyTenureKey: 'm:10:staff:19' },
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

  it('P1-02: post-switch optimistic reply 2xx clears its own clientId so newer server messages on A are never masked (and never clears a newer send clientId)', async () => {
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

    // Component E2E: send on A -> switch to B -> A POST resolves -> list returns newer buyer msg #88 -> MUST render msg #88!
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

    render(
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

    // Switch to B while A's reply POST is still pending
    fireEvent.click(screen.getAllByTestId('merchant-support-row')[1])
    expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('B初始消息')).toBeInTheDocument()

    // Resolve A's POST (msg #11) -> triggers list refresh returning buyer msg #88 -> msg #88 MUST win!
    await act(async () => {
      replyADeferred.resolve(makeAfterSalesTicket('T-A', 'A旧乐观消息', 11))
    })
    expect(await screen.findByText('买家更新消息88')).toBeInTheDocument()
    expect(screen.queryByText('A旧乐观消息')).toBeNull()
  })

  it('P1-03: buyer inbox Page 2 carries Page 2 snapshotStartSeq so explicit readByCounterparty:null overrides older detail readByCounterparty:true', async () => {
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
    // Detail for MNTK-P2 loaded BEFORE Page 2 with peerReadReceipt read=true on msg #50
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

    render(
      <MemoryRouter initialEntries={['/support/MNTK-P2']}>
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    // Wait for Page 1 AND detail (which publishes receiptMeta readByCounterparty=true at seq > Page 1)
    expect(await screen.findByText('第一页消息')).toBeInTheDocument()
    expect(await screen.findByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')

    // Now manually load Page 2 (seq > detail seq) returning explicit `readByCounterparty: null` for msg #50!
    fireEvent.click(screen.getByTestId('support-inbox-load-more'))
    expect(await within(screen.getByTestId('support-im-list')).findByText('第二页买家消息')).toBeInTheDocument()

    // Page 2's explicit `null` MUST win -> NO stale `已读` cue on Page 2 row!
    expect(screen.queryByTestId('im-row-read-cue')).toBeNull()
  })

  it('P1-04: pending initial foreground GET + failing background GET still drains coalesced trailing refresh', async () => {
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
      .mockResolvedValueOnce(makeAfterSalesTicket('T-TRAIL', 'trailing成功拉回的正文', 11))

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-TRAIL']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(1))

    // While foreground GET is pending, cs.merchant starts bgGet1 and all.visible coalesces trailing
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(2))
    await act(async () => {
      getInvalidationScheduler().publishNow('all.visible')
    })

    // bgGet1 fails with transient network error -> coalesced trailing GET (#3) MUST still fire!
    await act(async () => {
      bgGet1.reject(new Error('transient network failure'))
    })

    await waitFor(() => expect(merchantApi.getMemberTicket).toHaveBeenCalledTimes(3))
    const sheet = await screen.findByTestId('merchant-support-sheet')
    expect(await within(sheet).findByText('trailing成功拉回的正文')).toBeInTheDocument()
    expect(await within(screen.getAllByTestId('merchant-support-row')[0]).findByText('trailing成功拉回的正文')).toBeInTheDocument()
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
