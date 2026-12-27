import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { hasMerchantSupportEntry } from '../../auth/merchantAccess'
import {
  BUYER_SUPPORT_ENTRY_LABEL,
  BuyerSupportEntryLink,
  MERCHANT_SUPPORT_ENTRY_LABEL,
  MerchantSupportEntryLink,
  getMerchantSupportBadgeInfo,
} from './SupportEntryLinks'
import {
  applyThreadPreviewOverlay,
  mergeThreadPreviewOverlay,
  type ThreadPreviewOverlay,
} from './threadPreviewOverlay'
import {
  formatOptimisticPreviewText,
  shouldVisuallyHideOptimisticMessage,
  type OptimisticOutgoingMessage,
} from './optimisticOutgoing'
import { EVENT_INVALIDATION_MATRIX, resolveInvalidation } from '../../realtime/notificationInvalidation'
import { CS_DEGRADED_POLL_INTERVAL_MS, useCsDegradedPolling } from '../../hooks/useCsConversationSync'
import { useNavBadgeSync } from '../layout/useNavBadgeSync'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import type { AuthUser } from '../../types/merchant'
import type {
  MemberTicket,
  MerchantMemberSelf,
  MerchantSupportLastMessagePreview,
  MerchantUnreadSummary,
  PreSalesLastMessagePreview,
  PreSalesMerchantDetail,
  SupportLastMessagePreview,
} from '../../types/support'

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

const notificationsApi = vi.hoisted(() => ({
  getUnreadCount: vi.fn().mockResolvedValue(0),
}))
vi.mock('../../api/notifications', () => notificationsApi)

const ordersApi = vi.hoisted(() => ({
  getOrderAttentionCount: vi.fn().mockResolvedValue(0),
}))
vi.mock('../../api/orders', () => ordersApi)

const supportApi = vi.hoisted(() => ({
  getSupportUnreadSummary: vi.fn().mockResolvedValue({
    preSalesUnread: 0,
    afterSalesUnread: 0,
    platformTicketUnread: 0,
    totalUnread: 0,
  }),
  listSupportInbox: vi.fn(),
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  markTicketRead: vi.fn().mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' }),
  handoffTicket: vi.fn(),
  confirmTicketResolved: vi.fn(),
  withdrawTicket: vi.fn(),
  escalateTicket: vi.fn(),
  fetchMyAttachment: vi.fn(),
}))
vi.mock('../../api/support', () => supportApi)

const authApi = vi.hoisted(() => ({
  fetchMeWithRoleHealing: vi.fn(),
}))
vi.mock('../../api/auth', () => authApi)

import MerchantSupportPage from '../../pages/MerchantSupportPage'
import PreSalesChatPanel from '../preSales/PreSalesChatPanel'
import SupportWorkspaceLayout from './SupportWorkspaceLayout'
import SupportTicketPage from '../../pages/SupportTicketPage'

function makeDeferred<T>() {
  let resolve!: (val: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 101,
    email: 'owner@test.local',
    nickname: '星河店主',
    role: 'merchant',
    accountStatus: 'active',
    points: 100,
    merchantStatus: 'active',
    merchantCapabilities: ['application.read', 'history.read', 'operations.read', 'catalog.write'],
    merchant: { id: 10, name: '星河小店', status: 'active' },
    merchantStaff: null,
    ...overrides,
  } as AuthUser
}

function installViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => {
      const minMatch = query.match(/min-width:\s*(\d+)px/)
      const maxMatch = query.match(/max-width:\s*(\d+)px/)
      let matches = false
      if (minMatch) matches = width >= Number(minMatch[1])
      else if (maxMatch) matches = width <= Number(maxMatch[1])
      return {
        matches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }
    }),
  })
}

function resetStores(user: AuthUser | null = null, sessionId = 'sess-1') {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    user,
    isLoggedIn: Boolean(user),
    accessToken: user ? `tok-${user.id}-${sessionId}` : null,
    sessionId: user ? sessionId : null,
    authEpoch: useAuthStore.getState().authEpoch + 1,
  })
  useAppStore.getState().invalidateMerchantSupportSummary({ clearSummary: true })
  useAppStore.setState({ notificationStreamState: 'degraded' })
}

describe('Support workbench entry RBAC, full-screen layout, auto-routing, and 3-domain sync', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    getInvalidationScheduler().clearAll()
    installViewport(1440)
    notificationsApi.getUnreadCount.mockResolvedValue(0)
    ordersApi.getOrderAttentionCount.mockResolvedValue(0)
    supportApi.getSupportUnreadSummary.mockResolvedValue({
      preSalesUnread: 0,
      afterSalesUnread: 0,
      platformTicketUnread: 0,
      totalUnread: 0,
    })
    supportApi.markTicketRead.mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' })
    merchantApi.listMemberTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    merchantApi.listAssignableMembers.mockResolvedValue([])
    merchantApi.getMerchantCsSummary.mockResolvedValue(null)
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:owner',
      preSalesUnread: 0,
      afterSalesUnread: 0,
      totalUnread: 0,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 0,
    })
    merchantApi.markMemberTicketRead.mockResolvedValue({ ticketNo: '', lastReadMessageId: 0, lastReadAt: '' })
    merchantApi.heartbeatMerchantPresence.mockResolvedValue({
      ok: false,
      presenceMode: 'disabled',
      leaseId: 'l1',
      dutyTenureKey: 'm:10:owner',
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
  })

  afterEach(() => {
    vi.useRealTimers()
    getInvalidationScheduler().clearAll()
  })

  it('enforces exact hasMerchantSupportEntry RBAC across active owner, suspended owner, staff, pending/rejected, buyer, admin, and banned accounts', () => {
    const activeOwner = makeUser()
    const suspendedOwner = makeUser({
      merchantStatus: 'suspended',
      merchant: { id: 10, name: '星河小店', status: 'suspended' },
      merchantCapabilities: ['history.read'],
    })
    const activeStaff = makeUser({
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: { merchantId: 22, merchantName: '木星铺子' },
    })
    const pendingApplicant = makeUser({
      role: 'user',
      merchantStatus: 'pending',
      merchant: { id: 30, name: '待审店铺', status: 'pending' },
      merchantCapabilities: ['history.read'],
      merchantStaff: null,
    })
    const rejectedApplicant = makeUser({
      role: 'user',
      merchantStatus: 'rejected',
      merchant: { id: 31, name: '驳回店铺', status: 'rejected' },
      merchantCapabilities: ['history.read'],
      merchantStaff: null,
    })
    const plainBuyer = makeUser({
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: null,
    })
    const adminUser = makeUser({
      role: 'admin',
      merchantStatus: 'active',
      merchant: { id: 10, name: '星河小店', status: 'active' },
    })
    const bannedOwner = makeUser({ accountStatus: 'banned' })

    expect(hasMerchantSupportEntry(activeOwner)).toBe(true)
    expect(hasMerchantSupportEntry(suspendedOwner)).toBe(true)
    expect(hasMerchantSupportEntry(activeStaff)).toBe(true)
    expect(hasMerchantSupportEntry(pendingApplicant)).toBe(false)
    expect(hasMerchantSupportEntry(rejectedApplicant)).toBe(false)
    expect(hasMerchantSupportEntry(plainBuyer)).toBe(false)
    expect(hasMerchantSupportEntry(adminUser)).toBe(false)
    expect(hasMerchantSupportEntry(bannedOwner)).toBe(false)

    // Render shared links and verify labels, routes, and waiting-human prioritized badges
    resetStores(activeOwner)
    useAppStore.setState({
      supportUnreadSummary: { preSalesUnread: 1, afterSalesUnread: 2, platformTicketUnread: 0, totalUnread: 3 },
      merchantSupportSummary: {
        merchantId: 10,
        dutyTenureKey: 'm:10:owner',
        preSalesUnread: 1,
        afterSalesUnread: 1,
        totalUnread: 2,
        preSalesWaitingHuman: 4,
        afterSalesWaitingHuman: 1,
        totalWaitingHuman: 5,
      },
    })
    const { rerender } = render(
      <MemoryRouter initialEntries={['/']}>
        <BuyerSupportEntryLink variant="navbar-pill" />
        <MerchantSupportEntryLink variant="navbar-pill" />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('nav-support')).toHaveTextContent(BUYER_SUPPORT_ENTRY_LABEL)
    expect(screen.getByTestId('nav-support-badge')).toHaveTextContent('3')
    expect(screen.getByTestId('nav-merchant-support')).toHaveTextContent(MERCHANT_SUPPORT_ENTRY_LABEL)
    expect(screen.getByTestId('nav-merchant-support-badge')).toHaveTextContent('5')
    expect(getMerchantSupportBadgeInfo(useAppStore.getState().merchantSupportSummary).isUrgentWaiting).toBe(true)

    // Pending applicant without staff tenure must NOT render MerchantSupportEntryLink
    resetStores(pendingApplicant)
    rerender(
      <MemoryRouter initialEntries={['/']}>
        <BuyerSupportEntryLink variant="navbar-pill" />
        <MerchantSupportEntryLink variant="navbar-pill" />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('nav-merchant-support')).toBeNull()
  })

  it('P2-02: PreSalesChatPanel mobile fatal error page renders 返回我的咨询 linking to /support?tab=pre-sales', async () => {
    resetStores(makeUser({ role: 'user', merchant: null, merchantStatus: null, merchantCapabilities: [] }))
    preSalesApi.getBuyerPreSales.mockRejectedValueOnce({
      response: { status: 404, data: { error: { message: '售前会话不存在' } } },
    })
    render(
      <MemoryRouter initialEntries={['/pre-sales/MNPS-404']}>
        <PreSalesChatPanel conversationNo="MNPS-404" mobileImmersive />
      </MemoryRouter>,
    )
    const link = await screen.findByRole('link', { name: '返回我的咨询' })
    expect(link).toHaveAttribute('href', '/support?tab=pre-sales')
  })

  it('maps all 15 support.* and 7 presales.* realtime events silently (toast: null) and routes merchant platform tickets to cs.buyer', () => {
    const supportEvents = Object.keys(EVENT_INVALIDATION_MATRIX).filter((k) => k.startsWith('support.'))
    const preSalesEvents = Object.keys(EVENT_INVALIDATION_MATRIX).filter((k) => k.startsWith('presales.'))
    expect(supportEvents).toHaveLength(15)
    expect(preSalesEvents).toHaveLength(7)

    for (const eventType of [...supportEvents, ...preSalesEvents]) {
      const resolved = resolveInvalidation({
        id: 1,
        eventType,
        category: 'support',
        title: '',
        body: '',
        level: 'info',
        deeplink: '/',
        relatedOrderId: null,
        createdAt: '2026-12-27T00:00:00Z',
      })
      expect(resolved.toast.level, `${eventType} must be silent`).toBeNull()
      expect(resolved.topics).toContain('notifications')
    }

    // Merchant-initiated platform tickets route to cs.buyer
    expect(EVENT_INVALIDATION_MATRIX['support.replied_requester'].topics).toContain('cs.buyer')
    expect(EVENT_INVALIDATION_MATRIX['support.resolved_requester'].topics).toContain('cs.buyer')
    expect(EVENT_INVALIDATION_MATRIX['presales.buyer_replied_merchant'].topics).toContain('cs.merchant')
    expect(EVENT_INVALIDATION_MATRIX['support.requester_replied_admin'].topics).toContain('cs.admin')
  })

  it('P1-05: deduplicates merchant unread-summary across global nav + workbench on the same cs.merchant event and blocks stale 403 after re-hire scope confirmation', async () => {
    const staffUser = makeUser({
      id: 202,
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(staffUser, 'sess-coord')

    const firstDeferred = makeDeferred<MerchantUnreadSummary>()
    merchantApi.getMerchantUnreadSummary.mockReturnValueOnce(firstDeferred.promise)

    function NavSyncHarness() {
      useNavBadgeSync({ reload: vi.fn().mockResolvedValue(undefined) } as never)
      return null
    }
    const staffSelf: MerchantMemberSelf = {
      merchantId: 10,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:10:staff:1',
    }
    merchantApi.getMemberSelf.mockResolvedValue(staffSelf)

    render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <NavSyncHarness />
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Mount triggers at most 1 summary GET (shared between useNavBadgeSync + confirmMerchantSupportScope)
    await waitFor(() => expect(merchantApi.getMerchantUnreadSummary).toHaveBeenCalledTimes(1))
    await act(async () => {
      firstDeferred.resolve({
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:1',
        preSalesUnread: 1,
        afterSalesUnread: 0,
        totalUnread: 1,
        preSalesWaitingHuman: 1,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 1,
      })
    })
    expect(await screen.findByTestId('merchant-support-page')).toBeInTheDocument()

    // Single cs.merchant dispatch hits BOTH useNavBadgeSync and MerchantSupportPage -> strictly 1 new GET!
    const eventDeferred = makeDeferred<MerchantUnreadSummary>()
    merchantApi.getMerchantUnreadSummary.mockReturnValueOnce(eventDeferred.promise)
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    expect(merchantApi.getMerchantUnreadSummary).toHaveBeenCalledTimes(2)
    await act(async () => {
      eventDeferred.resolve({
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:1',
        preSalesUnread: 2,
        afterSalesUnread: 0,
        totalUnread: 2,
        preSalesWaitingHuman: 2,
        afterSalesWaitingHuman: 0,
        totalWaitingHuman: 2,
      })
    })

    // Preserves notifications.cs_access forced notification unread refresh
    notificationsApi.getUnreadCount.mockClear()
    await act(async () => {
      getInvalidationScheduler().publishNow('notifications.cs_access')
    })
    expect(notificationsApi.getUnreadCount).toHaveBeenCalledTimes(1)

    // Re-hire scope confirmation: old tenure 403 arrives late -> MUST NOT clobber new tenure summary!
    // Server `/self` now reflects the re-hired tenure `m:10:staff:2`.
    merchantApi.getMemberSelf.mockResolvedValue({
      ...staffSelf,
      dutyTenureKey: 'm:10:staff:2',
    })
    const stale403 = makeDeferred<MerchantUnreadSummary>()
    const newTenureOk = makeDeferred<MerchantUnreadSummary>()
    merchantApi.getMerchantUnreadSummary
      .mockReturnValueOnce(stale403.promise)
      .mockReturnValueOnce(newTenureOk.promise)

    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())!
    const oldRefreshPromise = useAppStore.getState().refreshMerchantSupportSummary({ force: true })
    const confirmNewTenurePromise = useAppStore.getState().confirmMerchantSupportScope({
      sessionKey,
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:2',
    })

    await act(async () => {
      stale403.reject({ response: { status: 403 } })
      await oldRefreshPromise
    })
    expect(useAppStore.getState().merchantSupportSummaryStatus).not.toBe('forbidden')

    await act(async () => {
      newTenureOk.resolve({
        merchantId: 10,
        dutyTenureKey: 'm:10:staff:2',
        preSalesUnread: 0,
        afterSalesUnread: 3,
        totalUnread: 3,
        preSalesWaitingHuman: 0,
        afterSalesWaitingHuman: 2,
        totalWaitingHuman: 2,
      })
      await confirmNewTenurePromise
    })
    expect(useAppStore.getState().merchantSupportSummaryStatus).toBe('ready')
    expect(useAppStore.getState().merchantSupportSummary?.dutyTenureKey).toBe('m:10:staff:2')
    expect(useAppStore.getState().merchantSupportSummary?.afterSalesWaitingHuman).toBe(2)
  })

  it('auto-routes bare /merchant-support to pre_sales when preSalesWaitingHuman > 0 && afterSalesWaitingHuman === 0, renders 3/2/1-col layouts, and jumps via cross-channel alert', async () => {
    const owner = makeUser()
    resetStores(owner, 'sess-route')
    merchantApi.getMemberSelf.mockResolvedValue({
      merchantId: 10,
      merchantName: '星河小店',
      memberRole: 'owner',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:10:owner',
    } satisfies MerchantMemberSelf)
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:owner',
      preSalesUnread: 2,
      afterSalesUnread: 0,
      totalUnread: 2,
      preSalesWaitingHuman: 2,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 2,
    })

    installViewport(1440)
    const view1440 = render(
      <MemoryRouter initialEntries={['/merchant-support']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Auto-routes in memory to pre_sales (not empty after_sales!)
    await waitFor(() => {
      expect(screen.getByTestId('merchant-channel-pre-sales')).toHaveAttribute('aria-selected', 'true')
    })
    expect(screen.getByTestId('merchant-workbench-layout')).toHaveAttribute('data-workbench-columns', '3')
    expect(preSalesApi.listMerchantPreSales).toHaveBeenCalled()
    expect(merchantApi.listMemberTickets).not.toHaveBeenCalled()

    // Switch manually to after_sales -> cross-channel alert appears for pre_sales waiting_human!
    fireEvent.click(screen.getByTestId('merchant-channel-after-sales'))
    expect(await screen.findByTestId('merchant-cross-channel-waiting-alert')).toHaveTextContent('售前咨询有 2 条未认领待人工会话')

    // Jump button goes directly to pre_sales waiting_human page 1
    preSalesApi.listMerchantPreSales.mockClear()
    fireEvent.click(screen.getByTestId('merchant-cross-channel-jump'))
    await waitFor(() => {
      expect(preSalesApi.listMerchantPreSales).toHaveBeenCalledWith({
        view: 'waiting_human',
        page: 1,
        pageSize: 20,
      })
    })
    view1440.unmount()

    // 1024px renders 2-column layout; 375px renders 1-column layout
    installViewport(1024)
    const view1024 = render(
      <MemoryRouter initialEntries={['/merchant-support?channel=after_sales']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-workbench-layout')).toHaveAttribute('data-workbench-columns', '2')
    view1024.unmount()

    installViewport(375)
    render(
      <MemoryRouter initialEntries={['/merchant-support?channel=after_sales']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-workbench-layout')).toHaveAttribute('data-workbench-columns', '1')
  })

  it('P0-02 (R4): handles release 409 STATE_CONFLICT on BOTH channels — wipes A detail/list even when refresh fails, and late 409 for A never disturbs active B', async () => {
    const staffUser = makeUser({
      id: 303,
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(staffUser, 'sess-p002')
    const staffSelf: MerchantMemberSelf = {
      merchantId: 10,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:10:staff:3',
    }
    merchantApi.getMemberSelf.mockResolvedValue(staffSelf)
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:3',
      preSalesUnread: 0,
      afterSalesUnread: 0,
      totalUnread: 0,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 0,
    })

    const makeAfterSalesDetail = (ticketNo: string, body: string): MemberTicket => ({
      ticketNo,
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: `主题-${ticketNo}`,
      status: 'open',
      receptionStatus: 'human_active',
      claimedBy: { id: 303, nickname: '客服小李' },
      buyer: { email: 'b@test.local', nickname: '买家' },
      assignee: null,
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-28T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-27T00:00:00Z',
      lastActivityAt: '2026-12-27T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      viewerAccess: {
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
        canEscalate: false,
        canEmitPublicReceipt: true,
        publicReceiptEpoch: 'claim:303:1',
      },
      messages: [
        {
          id: 50,
          kind: 'message',
          visibility: 'public',
          author: 'buyer',
          senderType: 'human',
          authorName: null,
          body,
          eventCode: null,
          createdAt: '2026-12-27T01:00:00Z',
          attachments: [],
        },
      ],
    })

    // 1) After-sales: active A release -> 409 STATE_CONFLICT + subsequent list refresh fails -> A detail & list preview wiped!
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({
        items: [
          {
            ...makeAfterSalesDetail('T-A', '机密售后正文A'),
            lastMessage: {
              id: 50,
              kind: 'message',
              visibility: 'public',
              author: 'buyer',
              senderType: 'human',
              preview: '机密售后正文A',
              hasAttachments: false,
              createdAt: '2026-12-27T01:00:00Z',
            },
          },
          {
            ...makeAfterSalesDetail('T-B', '正常售后正文B'),
            lastMessage: {
              id: 60,
              kind: 'message',
              visibility: 'public',
              author: 'buyer',
              senderType: 'human',
              preview: '正常售后正文B',
              hasAttachments: false,
              createdAt: '2026-12-27T01:05:00Z',
            },
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('list refresh offline'))

    merchantApi.getMemberTicket.mockImplementation(async (no: string) => {
      if (no === 'T-A') return makeAfterSalesDetail('T-A', '机密售后正文A')
      return makeAfterSalesDetail('T-B', '正常售后正文B')
    })
    merchantApi.releaseMemberTicket.mockRejectedValueOnce({
      response: { status: 409, data: { error: { code: 'STATE_CONFLICT', message: '已在其他标签释放' } } },
    })

    const viewA = render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-A']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    const detailA = await screen.findByTestId('merchant-support-sheet')
    expect(await within(detailA).findByText('机密售后正文A')).toBeInTheDocument()

    // Re-auth GET after conflict returns 403 CLAIM_REQUIRED
    merchantApi.getMemberTicket.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
    })
    fireEvent.click(within(detailA).getByTestId('merchant-ticket-release'))

    await waitFor(() => {
      expect(screen.queryByText('机密售后正文A')).toBeNull()
    })
    viewA.unmount()

    // 2) Pre-sales: click release on A -> immediately switch to B -> A's 409 STATE_CONFLICT arrives late ->
    //    A's list preview is scrubbed while B stays open & completely undisturbed!
    const makePreSalesDetail = (conversationNo: string, body: string): PreSalesMerchantDetail => ({
      conversationNo,
      merchantId: 10,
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
      receptionStatus: 'human_active',
      claimedBy: { id: 303, nickname: '客服小李' },
      claimedAt: '2026-12-27T00:00:00Z',
      claimExpiresAt: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      serviceHoursText: null,
      unreadCount: 0,
      lastActivityAt: '2026-12-27T01:00:00Z',
      createdAt: '2026-12-27T00:00:00Z',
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
        publicReceiptEpoch: 'claim:303:1',
      },
      messages: [
        {
          id: 70,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          authorName: null,
          body,
          eventCode: null,
          contextProductIdSnapshot: null,
          contextProduct: null,
          aiDisclosureVersion: null,
          knowledgeVersionId: null,
          citedKnowledgeItemIds: [],
          createdAt: '2026-12-27T01:00:00Z',
        },
      ],
    })

    const releaseADeferred = makeDeferred<PreSalesMerchantDetail>()
    preSalesApi.listMerchantPreSales
      .mockResolvedValueOnce({
        items: [
          {
            ...makePreSalesDetail('PS-A', '机密售前正文A'),
            lastMessage: {
              id: 70,
              kind: 'message',
              author: 'buyer',
              senderType: 'human',
              preview: '机密售前正文A',
              hasAttachments: false,
              createdAt: '2026-12-27T01:00:00Z',
            },
          },
          {
            ...makePreSalesDetail('PS-B', '正常售前正文B'),
            lastMessage: {
              id: 80,
              kind: 'message',
              author: 'buyer',
              senderType: 'human',
              preview: '正常售前正文B',
              hasAttachments: false,
              createdAt: '2026-12-27T01:05:00Z',
            },
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('presales refresh offline'))
    preSalesApi.getMerchantPreSales.mockImplementation(async (no: string) => {
      if (no === 'PS-A') return makePreSalesDetail('PS-A', '机密售前正文A')
      return makePreSalesDetail('PS-B', '正常售前正文B')
    })
    preSalesApi.releaseMerchantPreSales.mockReturnValueOnce(releaseADeferred.promise)

    render(
      <MemoryRouter initialEntries={['/merchant-support?channel=pre_sales&preSales=PS-A']}>
        <Routes>
          <Route path="/merchant-support" element={<MerchantSupportPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const psPane = await screen.findByTestId('merchant-pre-sales-sheet')
    expect(await within(psPane).findByText('机密售前正文A')).toBeInTheDocument()

    // Click release on PS-A (in-flight), then immediately switch to PS-B
    fireEvent.click(within(psPane).getByTestId('merchant-pre-sales-release'))
    const rows = screen.getAllByTestId('merchant-pre-sales-row')
    fireEvent.click(rows[1])
    expect(await within(await screen.findByTestId('merchant-pre-sales-sheet')).findByText('正常售前正文B')).toBeInTheDocument()

    // Now PS-A's release rejects with 409 STATE_CONFLICT -> PS-A list preview vanishes while PS-B stays intact!
    await act(async () => {
      releaseADeferred.reject({
        response: { status: 409, data: { error: { code: 'STATE_CONFLICT', message: '已释放' } } },
      })
    })
    await waitFor(() => {
      expect(screen.queryByText('机密售前正文A')).toBeNull()
    })
    expect(within(screen.getByTestId('merchant-pre-sales-sheet')).getByText('正常售前正文B')).toBeInTheDocument()
  })

  it('P1-03 (R4): 3-domain overlay preserves late claim (commitSeq=12 > listSeq=11) without re-enabling a closed read-receipt (requestStartSeq=10 < listSeq=11)', () => {
    // 1. Late claim started at seq=10, list GET started at seq=11 (stale waiting_human + canReadFullText:false + readByCounterparty:null),
    //    claim committed at commitSeq=12 (human_active + canReadFullText:true), while claim's receipt metadata carried requestStartSeq=10 (true).
    const overlayAfterClaim: ThreadPreviewOverlay<SupportLastMessagePreview> = mergeThreadPreviewOverlay(
      undefined,
      'sess-1',
      {
        authoritativeMessage: {
          messageId: 50,
          lastMessage: {
            id: 50,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            preview: '买家同一条消息',
            hasAttachments: false,
            createdAt: '2026-12-27T01:00:00Z',
          },
          activityAt: '2026-12-27T01:00:00Z',
          seq: 12,
        },
        businessMeta: {
          seq: 12,
          isMutationCommit: true,
          status: 'open',
          receptionStatus: 'human_active',
          claimedBy: { id: 303, nickname: '客服小李' },
          canReadFullText: true,
        },
        receiptMeta: {
          seq: 10, // strictly request-start seq, NEVER commitSeq!
          readByCounterparty: true,
          forMessageId: 50,
        },
      },
    )

    const applied = applyThreadPreviewOverlay(
      {
        lastMessage: {
          id: 50,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          preview: '买家同一条消息',
          hasAttachments: false,
          createdAt: '2026-12-27T01:00:00Z',
        },
        activityAt: '2026-12-27T01:00:00Z',
        status: 'open',
        receptionStatus: 'waiting_human',
        claimedBy: null,
        readByCounterparty: null, // kill-switch turned off by seq=11 list GET!
      },
      overlayAfterClaim,
      11,
      'sess-1',
    )

    // Business state uses commitSeq (12 > 11) -> keeps human_active + claimedBy!
    expect(applied.receptionStatus).toBe('human_active')
    expect(applied.claimedBy).toEqual({ id: 303, nickname: '客服小李' })
    expect(applied.canReadFullText).toBe(true)
    // Receipt layer uses requestStartSeq (10 < 11) -> NEVER re-enables closed receipt!
    expect(applied.readByCounterparty).toBeNull()

    // 2. Newer explicit peerReadReceipt: null (seq=13) overrides stale list readByCounterparty: true (seq=11) on the EXACT same message ID!
    const overlayReceiptOff = mergeThreadPreviewOverlay<PreSalesLastMessagePreview>(undefined, 'sess-1', {
      receiptMeta: { seq: 13, readByCounterparty: null, forMessageId: 50 },
    })
    const appliedOff = applyThreadPreviewOverlay(
      {
        lastMessage: {
          id: 50,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          preview: '买家同一条消息',
          hasAttachments: false,
          createdAt: '2026-12-27T01:00:00Z',
        },
        activityAt: '2026-12-27T01:00:00Z',
        readByCounterparty: true,
      },
      overlayReceiptOff,
      11,
      'sess-1',
    )
    expect(appliedOff.readByCounterparty).toBeNull()

    // 3. Optimistic sending message takes visual priority and forces readByCounterparty: null
    const overlayOptimistic = mergeThreadPreviewOverlay<PreSalesLastMessagePreview>(undefined, 'sess-1', {
      optimisticMessage: {
        lastMessage: {
          id: 0,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          preview: formatOptimisticPreviewText('   ？？？  '),
          hasAttachments: false,
          createdAt: '2026-12-27T01:02:00Z',
        },
        activityAt: '2026-12-27T01:02:00Z',
        seq: 14,
      },
    })
    const appliedOpt = applyThreadPreviewOverlay(
      {
        lastMessage: {
          id: 50,
          kind: 'message',
          author: 'buyer',
          senderType: 'human',
          preview: '旧消息',
          hasAttachments: false,
          createdAt: '2026-12-27T01:00:00Z',
        },
        activityAt: '2026-12-27T01:00:00Z',
        readByCounterparty: true,
      },
      overlayOptimistic,
      11,
      'sess-1',
    )
    expect(appliedOpt.lastMessage?.preview).toBe('？？？')
    expect(appliedOpt.readByCounterparty).toBeNull()
  })

  it('P1-01: optimistic visual collapse ONLY hides status=sending echoes strictly after priorMaxMessageId and NEVER collapses uncertain items', () => {
    const sendingItem: OptimisticOutgoingMessage = {
      clientId: 'opt-1',
      idempotencyKey: 'K1',
      body: '？？？',
      createdAt: '2026-12-27T01:00:00Z',
      status: 'sending',
      priorMaxMessageId: 10,
    }
    const uncertainItem: OptimisticOutgoingMessage = {
      ...sendingItem,
      clientId: 'opt-2',
      status: 'uncertain',
    }
    const echoMessages = [
      { id: 10, body: '？？？', author: 'buyer' }, // older/equal to priorMaxMessageId -> MUST NOT match
      { id: 11, body: '？？？', author: 'buyer' }, // strictly newer echo
    ]

    expect(
      shouldVisuallyHideOptimisticMessage(sendingItem, [echoMessages[0]], (m) => m.author === 'buyer'),
    ).toBe(false)
    expect(
      shouldVisuallyHideOptimisticMessage(sendingItem, echoMessages, (m) => m.author === 'buyer'),
    ).toBe(true)
    expect(
      shouldVisuallyHideOptimisticMessage(uncertainItem, echoMessages, (m) => m.author === 'buyer'),
    ).toBe(false)
  })

  it('shares a single foreground degraded polling clock across co-mounted list and detail panes and stops cleanly on hidden / unmount', () => {
    vi.useFakeTimers()
    useAppStore.setState({ notificationStreamState: 'degraded' })
    const listPoll = vi.fn()
    const detailPoll = vi.fn()

    function DualSubscribers() {
      useCsDegradedPolling({ enabled: true, onPoll: listPoll })
      useCsDegradedPolling({ enabled: true, onPoll: detailPoll })
      return null
    }

    const view = render(<DualSubscribers />)
    act(() => {
      vi.advanceTimersByTime(CS_DEGRADED_POLL_INTERVAL_MS)
    })
    expect(listPoll).toHaveBeenCalledTimes(1)
    expect(detailPoll).toHaveBeenCalledTimes(1)

    // Document hidden -> stops ticking
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    act(() => {
      vi.advanceTimersByTime(CS_DEGRADED_POLL_INTERVAL_MS * 2)
    })
    expect(listPoll).toHaveBeenCalledTimes(1)
    expect(detailPoll).toHaveBeenCalledTimes(1)

    // Document visible -> restarts periodic interval WITHOUT immediate double-fire alongside all.visible
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(listPoll).toHaveBeenCalledTimes(1)
    act(() => {
      vi.advanceTimersByTime(CS_DEGRADED_POLL_INTERVAL_MS)
    })
    expect(listPoll).toHaveBeenCalledTimes(2)
    expect(detailPoll).toHaveBeenCalledTimes(2)

    view.unmount()
    act(() => {
      vi.advanceTimersByTime(CS_DEGRADED_POLL_INTERVAL_MS * 2)
    })
    expect(listPoll).toHaveBeenCalledTimes(2)
    expect(detailPoll).toHaveBeenCalledTimes(2)
  })

  it('P1-03 (R4 component): late claim commit (commitSeq > listStartSeq) stays human_active on both list & detail even when earlier list GET lands late and follow-up refresh fails', async () => {
    const staffUser = makeUser({
      id: 404,
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(staffUser, 'sess-claim-race')
    merchantApi.getMemberSelf.mockResolvedValue({
      merchantId: 10,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:10:staff:4',
    } satisfies MerchantMemberSelf)
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:4',
      preSalesUnread: 0,
      afterSalesUnread: 0,
      totalUnread: 0,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 0,
    })

    const staleListRow = {
      ticketNo: 'T-CLAIM-RACE',
      category: 'delivery',
      subject: '竞态认领售后',
      status: 'open' as const,
      receptionStatus: 'waiting_human' as const,
      claimedBy: null,
      buyer: { email: 'buyer@test.local', nickname: '买家甲' },
      assignee: null,
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-28T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-27T00:00:00Z',
      lastActivityAt: '2026-12-27T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      lastMessage: null,
      viewerAccess: {
        mode: 'claimable' as const,
        sharedReadEnabled: false,
        canReadFullText: false,
        canReplyPublic: false,
        canPostInternalNote: false,
        canClaim: true,
        canTakeover: false,
        canRelease: false,
        canAssign: false,
        canResolve: false,
        canClose: false,
        canEscalate: false,
        canEmitPublicReceipt: false,
        publicReceiptEpoch: null,
      },
    }
    const claimedDetail: MemberTicket = {
      ...staleListRow,
      channel: 'merchant',
      requesterRole: 'user',
      receptionStatus: 'human_active',
      claimedBy: { id: 404, nickname: '客服小周' },
      closeReason: null,
      appealOutcome: null,
      viewerAccess: {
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
        canEscalate: false,
        canEmitPublicReceipt: true,
        publicReceiptEpoch: 'claim:404:1',
      },
      messages: [
        {
          id: 50,
          kind: 'message',
          visibility: 'public',
          author: 'buyer',
          senderType: 'human',
          authorName: null,
          body: '买家同一条消息',
          eventCode: null,
          createdAt: '2026-12-27T01:00:00Z',
          attachments: [],
        },
      ],
    }

    const staleListAfterClaimStart = makeDeferred<{ items: typeof staleListRow[]; total: number; page: number; pageSize: number }>()
    const claimDeferred = makeDeferred<MemberTicket>()
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({ items: [staleListRow], total: 1, page: 1, pageSize: 20 })
      .mockReturnValueOnce(staleListAfterClaimStart.promise)
      .mockRejectedValue(new Error('follow-up list refresh failed'))
    merchantApi.getMemberTicket.mockRejectedValueOnce({
      response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
    })
    merchantApi.claimMemberTicket.mockReturnValueOnce(claimDeferred.promise)

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-CLAIM-RACE']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )

    // Strict mode initially shows claim-required card
    const claimBtn = await screen.findByTestId('merchant-ticket-claim-required-submit')
    // 1. Staff starts Claim POST (seq=10)
    fireEvent.click(claimBtn)
    await waitFor(() => expect(merchantApi.claimMemberTicket).toHaveBeenCalledTimes(1))

    // 2. Background list GET starts (seq=11) BEFORE claim commits on server
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })
    await waitFor(() => expect(merchantApi.listMemberTickets).toHaveBeenCalledTimes(2))

    // 3. Claim commits (commitSeq=12 > 11) -> detail shows full text & triggers follow-up list refresh (which fails!)
    await act(async () => {
      claimDeferred.resolve(claimedDetail)
    })
    expect(await within(screen.getByTestId('merchant-support-sheet')).findByText('买家同一条消息')).toBeInTheDocument()

    // 4. Earlier stale list GET (seq=11) resolves AFTER claim commit -> MUST NOT revert row back to waiting_human or wipe preview!
    await act(async () => {
      staleListAfterClaimStart.resolve({ items: [staleListRow], total: 1, page: 1, pageSize: 20 })
    })
    const row = screen.getByTestId('merchant-support-row')
    expect(row).toHaveTextContent('人工客服接待中')
    expect(row).toHaveTextContent('客服小周')
    expect(within(row).getByTestId('merchant-support-row-preview')).toHaveTextContent('买家同一条消息')
    expect(within(screen.getByTestId('merchant-support-sheet')).getByText('买家同一条消息')).toBeInTheDocument()
  })

  it('P0-02 (component): bulk_release via duty offline synchronously clears open detail cache & left-rail preview and discards stale in-flight detail GET', async () => {
    const staffUser = makeUser({
      id: 405,
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: { merchantId: 10, merchantName: '星河小店' },
    })
    resetStores(staffUser, 'sess-bulk')
    merchantApi.getMemberSelf.mockResolvedValue({
      merchantId: 10,
      merchantName: '星河小店',
      memberRole: 'staff',
      canWrite: true,
      sharedReadEnabled: false,
      dutyStatus: 'active',
      dutyStatusVersion: 1,
      dutyTenureKey: 'm:10:staff:5',
    } satisfies MerchantMemberSelf)
    merchantApi.getMerchantUnreadSummary.mockResolvedValue({
      merchantId: 10,
      dutyTenureKey: 'm:10:staff:5',
      preSalesUnread: 0,
      afterSalesUnread: 0,
      totalUnread: 0,
      preSalesWaitingHuman: 0,
      afterSalesWaitingHuman: 0,
      totalWaitingHuman: 0,
    })

    const ticketFull: MemberTicket = {
      ticketNo: 'T-BULK-1',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'delivery',
      subject: '批量释放售后',
      status: 'open',
      receptionStatus: 'human_active',
      claimedBy: { id: 405, nickname: '客服小吴' },
      buyer: { email: 'b@test.local', nickname: '买家' },
      assignee: null,
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-28T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-27T00:00:00Z',
      lastActivityAt: '2026-12-27T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      viewerAccess: {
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
        canEscalate: false,
        canEmitPublicReceipt: true,
        publicReceiptEpoch: 'claim:405:1',
      },
      messages: [
        {
          id: 90,
          kind: 'message',
          visibility: 'public',
          author: 'buyer',
          senderType: 'human',
          authorName: null,
          body: '批量释放前机密正文',
          eventCode: null,
          createdAt: '2026-12-27T01:00:00Z',
          attachments: [],
        },
      ],
    }

    const lateDetailBeforeBulk = makeDeferred<MemberTicket>()
    merchantApi.listMemberTickets
      .mockResolvedValueOnce({
        items: [{
          ...ticketFull,
          lastMessage: {
            id: 90,
            kind: 'message',
            visibility: 'public',
            author: 'buyer',
            senderType: 'human',
            preview: '批量释放前机密正文',
            hasAttachments: false,
            createdAt: '2026-12-27T01:00:00Z',
          },
        }],
        total: 1,
        page: 1,
        pageSize: 20,
      })
      .mockRejectedValue(new Error('offline after bulk release'))
    merchantApi.getMemberTicket
      .mockResolvedValueOnce(ticketFull)
      .mockReturnValueOnce(lateDetailBeforeBulk.promise)
      .mockRejectedValue({
        response: { status: 403, data: { error: { code: 'CONVERSATION_CLAIM_REQUIRED', message: '请先认领' } } },
      })
    merchantApi.updateDutyStatus.mockResolvedValueOnce({
      dutyStatus: 'offline',
      statusUpdatedAt: '2026-12-27T01:05:00Z',
      version: 2,
      dutyTenureKey: 'm:10:staff:5',
      releasedAfterSalesCount: 1,
      releasedPreSalesCount: 0,
    })

    render(
      <MemoryRouter initialEntries={['/merchant-support?ticket=T-BULK-1']}>
        <MerchantSupportPage />
      </MemoryRouter>,
    )
    expect(await within(await screen.findByTestId('merchant-support-sheet')).findByText('批量释放前机密正文')).toBeInTheDocument()

    // Start an in-flight background detail GET before bulk_release
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.merchant')
    })

    // Click duty offline & confirm bulk release
    fireEvent.click(screen.getByTestId('merchant-duty-offline'))
    const offlineConfirm = await screen.findByTestId('merchant-duty-offline-confirm')
    fireEvent.click(offlineConfirm)

    await waitFor(() => {
      expect(screen.queryByText('批量释放前机密正文')).toBeNull()
    })

    // Late in-flight detail GET from before bulk_release resolves -> MUST be discarded!
    await act(async () => {
      lateDetailBeforeBulk.resolve(ticketFull)
    })
    expect(screen.queryByText('批量释放前机密正文')).toBeNull()
  })

  it('buyer desktop workspace: left rail observing newer message drives immediate detail sync, and sending reply shows optimistic bubble + rail preview simultaneously', async () => {
    const buyer = makeUser({
      id: 505,
      role: 'user',
      merchantStatus: null,
      merchant: null,
      merchantCapabilities: [],
      merchantStaff: null,
    })
    resetStores(buyer, 'sess-buyer-sync')
    installViewport(1280)

    const initialTicket = {
      ticketNo: 'MNTK-SYNC-1',
      channel: 'merchant' as const,
      merchantName: '星河小店',
      requesterRole: 'user' as const,
      category: 'delivery',
      subject: '发货同步测试',
      status: 'open' as const,
      receptionStatus: 'human_active' as const,
      order: null,
      escalatedAt: null,
      overdue: false,
      firstResponseDueAt: '2026-12-28T00:00:00Z',
      firstRespondedAt: null,
      createdAt: '2026-12-27T00:00:00Z',
      lastActivityAt: '2026-12-27T01:00:00Z',
      lastVisibleActivityAt: '2026-12-27T01:00:00Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      peerReadReceipt: { lastReadMessageId: 10 },
      messages: [
        {
          id: 10,
          kind: 'message' as const,
          author: 'requester' as const,
          senderType: 'human' as const,
          body: '初始消息',
          eventCode: null,
          createdAt: '2026-12-27T01:00:00Z',
          attachments: [],
        },
      ],
    }

    const baseRow = {
      key: 'support:1',
      channel: 'after_sales' as const,
      id: 1,
      refNo: 'MNTK-SYNC-1',
      routePath: '/support/MNTK-SYNC-1',
      title: '星河小店',
      subtitle: '发货同步测试',
      merchantName: '星河小店',
      merchantAvatarUrl: null,
      status: 'open' as const,
      receptionStatus: 'human_active' as const,
      unreadCount: 0,
      lastVisibleActivityAt: '2026-12-27T01:00:00Z',
      closedAt: null,
      graceCloseAt: null,
      readByCounterparty: true,
      lastMessage: {
        id: 10,
        kind: 'message' as const,
        author: 'requester' as const,
        senderType: 'human' as const,
        preview: '初始消息',
        hasAttachments: false,
        createdAt: '2026-12-27T01:00:00Z',
      },
    }

    const replyDeferred = makeDeferred<typeof initialTicket>()
    // Initial mount + markTicketRead post-mount refresh both observe msg #10 cleanly.
    supportApi.listSupportInbox.mockResolvedValue({
      items: [baseRow],
      hasMore: false,
      nextCursor: null,
      unreadSummary: { preSalesUnread: 0, afterSalesUnread: 0, platformTicketUnread: 0, totalUnread: 0 },
    })

    // First background detail GET returns stale snapshot (still only initial message #10),
    // while list GET returns msg #11 ("？？？") -> proves activeRowWatermark itself triggers
    // an EXTRA incremental pull (3rd getMyTicket call) that brings in "？？？" (non-false-positive!).
    supportApi.getMyTicket
      .mockResolvedValueOnce(initialTicket)
      .mockResolvedValueOnce(initialTicket)
      .mockResolvedValueOnce({
        ...initialTicket,
        lastActivityAt: '2026-12-27T01:05:00Z',
        lastVisibleActivityAt: '2026-12-27T01:05:00Z',
        messages: [
          {
            id: 11,
            kind: 'message',
            author: 'merchant',
            senderType: 'human',
            body: '？？？',
            eventCode: null,
            createdAt: '2026-12-27T01:05:00Z',
            attachments: [],
          },
        ],
      })
    supportApi.replyToTicket.mockReturnValueOnce(replyDeferred.promise)

    render(
      <MemoryRouter initialEntries={['/support/MNTK-SYNC-1']}>
        <Routes>
          <Route element={<SupportWorkspaceLayout />}>
            <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(await within(await screen.findByTestId('support-ticket-page')).findByText('初始消息')).toBeInTheDocument()
    expect(supportApi.getMyTicket).toHaveBeenCalledTimes(1)

    // Now simulate merchant sending msg #11 ("？？？"): inbox list sees #11 while cs.buyer's
    // direct detail GET (#2) returns stale #10; activeRowWatermark MUST trigger GET #3!
    supportApi.listSupportInbox.mockResolvedValue({
      items: [
        {
          ...baseRow,
          lastVisibleActivityAt: '2026-12-27T01:05:00Z',
          lastMessage: {
            id: 11,
            kind: 'message',
            author: 'merchant',
            senderType: 'human',
            preview: '？？？',
            hasAttachments: false,
            createdAt: '2026-12-27T01:05:00Z',
          },
          readByCounterparty: null,
        },
      ],
      hasMore: false,
      nextCursor: null,
      unreadSummary: { preSalesUnread: 0, afterSalesUnread: 1, platformTicketUnread: 0, totalUnread: 1 },
    })
    await act(async () => {
      getInvalidationScheduler().publishNow('cs.buyer')
    })
    expect(await within(screen.getByTestId('support-im-list')).findByText('？？？')).toBeInTheDocument()
    expect(await within(screen.getByTestId('support-ticket-page')).findByText('？？？')).toBeInTheDocument()
    expect(supportApi.getMyTicket).toHaveBeenCalledTimes(3)

    // Buyer sends new message -> optimistic bubble appears in detail AND rail preview immediately updates while POST is in-flight!
    fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '乐观新消息测试' } })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    expect(await screen.findByTestId('support-optimistic-message')).toHaveTextContent('乐观新消息测试')
    expect(await within(screen.getByTestId('support-im-list')).findByText('乐观新消息测试')).toBeInTheDocument()

    // Authoritative POST 2xx clears optimistic bubble cleanly
    await act(async () => {
      replyDeferred.resolve({
        ...initialTicket,
        lastActivityAt: '2026-12-27T01:06:00Z',
        lastVisibleActivityAt: '2026-12-27T01:06:00Z',
        messages: [
          ...initialTicket.messages,
          {
            id: 11,
            kind: 'message',
            author: 'merchant',
            senderType: 'human',
            body: '？？？',
            eventCode: null,
            createdAt: '2026-12-27T01:05:00Z',
            attachments: [],
          },
          {
            id: 12,
            kind: 'message',
            author: 'requester',
            senderType: 'human',
            body: '乐观新消息测试',
            eventCode: null,
            createdAt: '2026-12-27T01:06:00Z',
            attachments: [],
          },
        ],
      })
    })
    await waitFor(() => expect(screen.queryByTestId('support-optimistic-message')).toBeNull())
    expect(within(screen.getByTestId('support-ticket-page')).getByText('乐观新消息测试')).toBeInTheDocument()
  })
})
