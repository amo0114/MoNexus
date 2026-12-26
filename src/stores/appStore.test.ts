import { beforeEach, describe, expect, it, vi } from 'vitest'

// PR-3：订单红点权威计数刷新的单飞/代际保护。
// 网络层 mock 掉，store 的并发语义用受控 Promise 精确编排。
const getOrderAttentionCount = vi.fn()
vi.mock('../api/orders', () => ({
  getOrderAttentionCount: (...args: unknown[]) => getOrderAttentionCount(...args),
}))
const getUnreadCount = vi.fn()
vi.mock('../api/notifications', () => ({
  getUnreadCount: (...args: unknown[]) => getUnreadCount(...args),
}))
const getSupportUnreadSummary = vi.fn()
vi.mock('../api/support', () => ({
  getSupportUnreadSummary: (...args: unknown[]) => getSupportUnreadSummary(...args),
}))
vi.mock('../api/registry', () => ({
  getConfigRegistry: vi.fn(async () => ({ capabilities: {} })),
}))

import { isQuietFeedback, useAppStore } from './appStore'
import { useAuthStore } from './authStore'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { AuthRefreshUncertainError } from '../auth/pendingAuthRefresh'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'

const userA = { id: 101, email: 'a@test.local', nickname: 'A', role: 'user', points: 0 }
const userB = { id: 202, email: 'b@test.local', nickname: 'B', role: 'user', points: 0 }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

/** 排空微任务队列：trailing 补跑是 fire-and-forget 的 promise 链，
    宏任务边界后单飞/代际状态必然落定，避免跨用例泄漏。 */
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

beforeEach(async () => {
  vi.clearAllMocks()
  useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
  useAppStore.setState({ orderAttentionCount: -1, notificationUnreadCount: 0 })
  await flush()
})

describe('refreshOrderAttention — 权威计数与代际保护 (PR-3)', () => {
  it('登录用户拉取权威计数并写入 store', async () => {
    getOrderAttentionCount.mockResolvedValueOnce(3)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    await useAppStore.getState().refreshOrderAttention()
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().orderAttentionCount).toBe(3)
  })

  it('用户 A 的慢响应在切换到用户 B 后到达：作废；trailing 补跑取到 B 的计数', async () => {
    const slowA = deferred<number>()
    getOrderAttentionCount.mockImplementationOnce(() => slowA.promise)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    const first = useAppStore.getState().refreshOrderAttention()

    // A 的请求在途时切到 B：B 的刷新在单飞窗口内只会登记 trailing 补跑。
    useAuthStore.setState({ user: userB as never, isLoggedIn: true })
    const second = useAppStore.getState().refreshOrderAttention()
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(1)

    // 预注册 trailing 补跑（代表 B 发起）要取的计数，再放行 A 的慢响应。
    getOrderAttentionCount.mockResolvedValueOnce(7)
    slowA.resolve(5)
    await first
    // A 的慢响应（5）因 userId 不匹配被丢弃，此处不能出现 5。
    expect(useAppStore.getState().orderAttentionCount).not.toBe(5)

    await second
    await vi.waitFor(() => {
      expect(useAppStore.getState().orderAttentionCount).toBe(7)
    })
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(2)
    await flush()
  })

  it('登出立即归零：在途响应作废、trailing 补跑取消', async () => {
    const slow = deferred<number>()
    getOrderAttentionCount.mockImplementationOnce(() => slow.promise)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    const first = useAppStore.getState().refreshOrderAttention()
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(1)

    // 登出触发的刷新（Layout 的 user 变化 effect）：同步归零，不排队等待。
    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    await useAppStore.getState().refreshOrderAttention()
    expect(useAppStore.getState().orderAttentionCount).toBe(0)

    // 慢响应此后到达：seq 已前移 → 作废，角标保持 0。
    slow.resolve(5)
    await first
    expect(useAppStore.getState().orderAttentionCount).toBe(0)
    await flush()
  })

  it('重新登录后角标恢复该用户的权威计数', async () => {
    getOrderAttentionCount.mockResolvedValueOnce(4)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    await useAppStore.getState().refreshOrderAttention()
    expect(useAppStore.getState().orderAttentionCount).toBe(4)

    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    await useAppStore.getState().refreshOrderAttention()
    expect(useAppStore.getState().orderAttentionCount).toBe(0)
    await flush()
  })
})

describe('refreshOrderAttentionIfStale — 补拉去重 (PR-3)', () => {
  it('首次挂载场景：登录初始化拉取后 1s 内的 stream ready 补拉被跳过（只发一笔请求）', async () => {
    getOrderAttentionCount.mockResolvedValue(2)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    await useAppStore.getState().refreshOrderAttention()
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(1)

    await useAppStore.getState().refreshOrderAttentionIfStale()
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(1)
    await flush()
  })

  it('事件驱动的 refreshOrderAttention 不受 1s 间隔限制', async () => {
    getOrderAttentionCount.mockResolvedValue(1)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    await useAppStore.getState().refreshOrderAttention()
    await useAppStore.getState().refreshOrderAttention()
    // 第二次在单飞窗口外直接发起（无在途请求）→ 两次真实网络调用。
    expect(getOrderAttentionCount).toHaveBeenCalledTimes(2)
    await flush()
  })
})

describe('refreshNotificationUnread — 代际保护 (PR-3 复审)', () => {
  it('A 的慢响应在 B 登录后返回：作废；B 的响应正常落位', async () => {
    const slowA = deferred<number>()
    getUnreadCount.mockImplementationOnce(() => slowA.promise)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    const first = useAppStore.getState().refreshNotificationUnread()

    useAuthStore.setState({ user: userB as never, isLoggedIn: true })
    getUnreadCount.mockResolvedValueOnce(9)
    const second = useAppStore.getState().refreshNotificationUnread()

    slowA.resolve(5)
    await first
    // A 的 5 因 userId 不匹配被丢弃，不能写进 B 的界面。
    expect(useAppStore.getState().notificationUnreadCount).not.toBe(5)

    await second
    expect(useAppStore.getState().notificationUnreadCount).toBe(9)
    await flush()
  })

  it('登出时仍有请求在途：立即清零，慢响应作废后保持 0', async () => {
    const slow = deferred<number>()
    getUnreadCount.mockImplementationOnce(() => slow.promise)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    const first = useAppStore.getState().refreshNotificationUnread()

    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    await useAppStore.getState().refreshNotificationUnread()
    expect(useAppStore.getState().notificationUnreadCount).toBe(0)

    slow.resolve(5)
    await first
    expect(useAppStore.getState().notificationUnreadCount).toBe(0)
    await flush()
  })

  it('B 的新响应先完成、A 后完成：最终保持 B 的结果', async () => {
    const slowA = deferred<number>()
    getUnreadCount.mockImplementationOnce(() => slowA.promise)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    const first = useAppStore.getState().refreshNotificationUnread()

    useAuthStore.setState({ user: userB as never, isLoggedIn: true })
    getUnreadCount.mockResolvedValueOnce(7)
    await useAppStore.getState().refreshNotificationUnread()
    expect(useAppStore.getState().notificationUnreadCount).toBe(7)

    slowA.resolve(5)
    await first
    expect(useAppStore.getState().notificationUnreadCount).toBe(7)
    await flush()
  })

  it('同会话并发刷新未读数合并为单飞+最多一次 trailing，且认证不确定失败后不立即补跑', async () => {
    const firstDeferred = deferred<number>()
    getUnreadCount
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockResolvedValueOnce(11)
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })

    const p1 = useAppStore.getState().refreshNotificationUnread()
    const p2 = useAppStore.getState().refreshNotificationUnread()
    const p3 = useAppStore.getState().refreshNotificationUnread()
    expect(getUnreadCount).toHaveBeenCalledTimes(1)

    firstDeferred.resolve(4)
    await Promise.all([p1, p2, p3])
    await vi.waitFor(() => {
      expect(useAppStore.getState().notificationUnreadCount).toBe(11)
    })
    expect(getUnreadCount).toHaveBeenCalledTimes(2)

    // AuthRefreshUncertainError during in-flight unread fetch cancels trailing retry.
    getUnreadCount.mockClear()
    let rejectUncertain!: (err: unknown) => void
    getUnreadCount.mockImplementationOnce(() => new Promise<number>((_res, rej) => { rejectUncertain = rej }))
    const failed = useAppStore.getState().refreshNotificationUnread()
    const trailingDuringFail = useAppStore.getState().refreshNotificationUnread()
    rejectUncertain(new AuthRefreshUncertainError({ userId: userA.id, sessionId: 's-a' }))
    await Promise.all([failed, trailingDuringFail])
    await flush()
    expect(getUnreadCount).toHaveBeenCalledTimes(1)
  })

  it('P2-02: refreshNotificationUnread({ force: true }) invalidates stale in-flight unread count even if the forced refresh fails', async () => {
    useAuthStore.setState({ user: userA, token: 'tok-a', sessionId: 's-a' })
    useAppStore.setState({ notificationUnreadCount: 2, notificationUnreadStatus: 'known' })

    const staleInFlight = deferred<number>()
    getUnreadCount
      .mockImplementationOnce(() => staleInFlight.promise)
      .mockResolvedValueOnce(1)

    const pStale = useAppStore.getState().refreshNotificationUnread()
    const pForced = useAppStore.getState().refreshNotificationUnread({ force: true })
    await pForced
    expect(useAppStore.getState().notificationUnreadCount).toBe(1)

    // Pre-revocation in-flight response arriving late with higher stale count MUST be ignored
    staleInFlight.resolve(9)
    await pStale
    expect(useAppStore.getState().notificationUnreadCount).toBe(1)

    // Even when forced revocation refresh fails, stale pre-revocation response still MUST NOT write back!
    const staleInFlight2 = deferred<number>()
    getUnreadCount
      .mockImplementationOnce(() => staleInFlight2.promise)
      .mockRejectedValueOnce(new Error('network error'))

    const pStale2 = useAppStore.getState().refreshNotificationUnread()
    const pForcedFail = useAppStore.getState().refreshNotificationUnread({ force: true })
    await pForcedFail
    staleInFlight2.resolve(7)
    await pStale2
    expect(useAppStore.getState().notificationUnreadCount).toBe(1)
  })
})

describe('Dynamic Island Live Activity & Demotion Protection', () => {
  beforeEach(() => {
    useAppStore.setState({
      toasts: [],
      islandNotice: null,
      islandNoticeAvailable: true,
      modalDepth: 0,
    })
  })

  it('triggerIslandActivity activates island and prevents competing toast duplication', () => {
    useAppStore.setState({
      modalDepth: 1,
      toasts: [{ id: 99, message: '兑换成功', type: 'success' }],
    })

    useAppStore.getState().triggerIslandActivity({
      kind: 'order_success',
      title: '兑换成功',
      subtitle: '已扣除 3 积分 · 默认套餐',
      badge: '即时交付',
      actionLabel: '查看卡密',
    })

    const state = useAppStore.getState()
    expect(state.islandNotice).not.toBeNull()
    expect(state.islandNotice?.title).toBe('兑换成功')
    expect(state.islandNotice?.kind).toBe('order_success')
    expect(state.modalDepth).toBe(1)
    expect(state.toasts.some((t) => t.message === '兑换成功')).toBe(false)
  })

  it('demoteIslandNotice protects order_success from ever demoting to a detached toast', () => {
    useAppStore.getState().triggerIslandActivity({
      kind: 'order_success',
      title: '兑换成功',
      subtitle: '已扣除 3 积分',
    })

    useAppStore.getState().demoteIslandNotice()

    const state = useAppStore.getState()
    expect(state.islandNotice).not.toBeNull()
    expect(state.islandNotice?.kind).toBe('order_success')
    expect(state.toasts).toHaveLength(0)
  })

  it('leaving the layout clears the order activity instead of replaying a stale action', () => {
    useAppStore.getState().triggerIslandActivity({
      kind: 'order_success',
      title: '兑换成功',
      subtitle: '已扣除 3 积分',
    })

    useAppStore.getState().setIslandNoticeAvailable(false)

    const state = useAppStore.getState()
    expect(state.islandNotice).toBeNull()
    expect(state.toasts).toHaveLength(0)
  })

  it('preserves the order action when a favorite activity or error arrives', () => {
    const onAction = vi.fn()
    useAppStore.getState().triggerIslandActivity({ kind: 'order_success', title: '兑换成功', onAction })
    const order = useAppStore.getState().islandNotice

    useAppStore.getState().triggerIslandActivity({ kind: 'favorite', title: '已加入收藏' })
    useAppStore.getState().showToast('网络异常', 'error')

    expect(useAppStore.getState().islandNotice).toBe(order)
    expect(useAppStore.getState().toasts.map((toast) => toast.message)).toEqual(['已加入收藏', '网络异常'])
    useAppStore.getState().islandNotice?.onAction?.()
    expect(onAction).toHaveBeenCalledOnce()
  })
})

describe('mobile feedback routing', () => {
  beforeEach(() => {
    useAppStore.setState({ modalDepth: 0, islandNoticeAvailable: true, toasts: [], feedbackQueue: [] })
  })

  it('classifies Unicode code points and sends warnings and errors to expanded feedback', () => {
    const match = vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
      matches: media === MOBILE_MEDIA_QUERY, media,
    }) as MediaQueryList)
    const { showToast } = useAppStore.getState()
    showToast('😀'.repeat(14), 'success')
    showToast('😀'.repeat(15), 'info')
    showToast('注意', 'warning')
    showToast('失败', 'error')
    expect(useAppStore.getState().feedbackQueue.map(({ type }) => type)).toEqual(['error', 'warning', 'success', 'info'])
    expect(useAppStore.getState().feedbackQueue.map(isQuietFeedback)).toEqual([false, false, true, false])
    expect(useAppStore.getState().toasts).toEqual([])
    match.mockRestore()
  })

  it('keeps standalone and desktop feedback in the root queue', () => {
    const match = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    const { setIslandNoticeAvailable, showToast } = useAppStore.getState()
    setIslandNoticeAvailable(false)
    showToast('登录失败', 'error')
    match.mockReturnValue({ matches: false } as MediaQueryList)
    setIslandNoticeAvailable(true)
    showToast('桌面反馈', 'info')
    expect(useAppStore.getState().toasts.map(({ message }) => message)).toEqual(['登录失败', '桌面反馈'])
    expect(useAppStore.getState().feedbackQueue).toEqual([])
    match.mockRestore()
  })

  it('resets adminNavAvailable, adminNavDrawerOpen and adminNavHasPending on logout or revoke', () => {
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    useAppStore.getState().setAdminNavAvailable(true)
    useAppStore.getState().setAdminNavDrawerOpen(true, 'island')
    useAppStore.getState().setAdminNavHasPending(true)
    expect(useAppStore.getState().adminNavAvailable).toBe(true)
    expect(useAppStore.getState().adminNavDrawerOpen).toBe(true)
    expect(useAppStore.getState().adminNavDrawerSource).toBe('island')
    expect(useAppStore.getState().adminNavHasPending).toBe(true)

    // Revoking availability clears open/source/pending atomically
    useAppStore.getState().setAdminNavAvailable(false)
    expect(useAppStore.getState().adminNavAvailable).toBe(false)
    expect(useAppStore.getState().adminNavDrawerOpen).toBe(false)
    expect(useAppStore.getState().adminNavDrawerSource).toBe('inline')
    expect(useAppStore.getState().adminNavHasPending).toBe(false)

    // Logout also clears all admin nav flags
    useAppStore.getState().setAdminNavAvailable(true)
    useAppStore.getState().setAdminNavDrawerOpen(true, 'island')
    useAppStore.getState().setAdminNavHasPending(true)
    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    expect(useAppStore.getState().adminNavAvailable).toBe(false)
    expect(useAppStore.getState().adminNavDrawerOpen).toBe(false)
    expect(useAppStore.getState().adminNavDrawerSource).toBe('inline')
    expect(useAppStore.getState().adminNavHasPending).toBe(false)
  })

  it('guards generic panelNav ownership by ownerId and resets on logout', () => {
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    useAppStore.getState().registerPanelNav('merchant', 101, '切换商家面板')
    useAppStore.getState().setPanelNavDrawerOpen(true, 'island', 101)
    useAppStore.getState().setPanelNavHasPending(true, 101)
    expect(useAppStore.getState().panelNavScope).toBe('merchant')
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(true)
    expect(useAppStore.getState().panelNavHasPending).toBe(true)
    expect(useAppStore.getState().adminNavAvailable).toBe(false)

    // Registering a newer owner ignores stale unregister/setters from owner 101
    useAppStore.getState().registerPanelNav('merchant', 102, '切换商家面板')
    useAppStore.getState().unregisterPanelNav(101)
    useAppStore.getState().setPanelNavHasPending(true, 101)
    expect(useAppStore.getState().panelNavOwnerId).toBe(102)
    expect(useAppStore.getState().panelNavAvailable).toBe(true)
    expect(useAppStore.getState().panelNavHasPending).toBe(false)

    // Logout clears generic panelNav state and pending cross-route focus intent atomically
    useAppStore.getState().setPanelNavDrawerOpen(true, 'island', 102)
    useAppStore.getState().requestPanelNavFocusRestore('merchant', 102)
    // Clearing with an older sourceOwnerId must NOT wipe a newer owner's intent; same ownerId cannot self-consume
    useAppStore.getState().clearPanelNavFocusRestore(101)
    expect(useAppStore.getState().panelNavPendingFocus?.sourceOwnerId).toBe(102)
    expect(useAppStore.getState().consumePanelNavPendingFocus('merchant', 102)).toBe(false)
    expect(useAppStore.getState().panelNavPendingFocus?.sourceOwnerId).toBe(102)
    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    expect(useAppStore.getState().panelNavAvailable).toBe(false)
    expect(useAppStore.getState().panelNavScope).toBeNull()
    expect(useAppStore.getState().panelNavOwnerId).toBeNull()
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(false)
    expect(useAppStore.getState().panelNavPendingFocus).toBeNull()
  })

  it('P3-01: keeps panelNav and legacy adminNav state strictly coherent when legacy admin setters are called while merchant nav is active', () => {
    useAuthStore.setState({ user: userA as never, isLoggedIn: true })
    useAppStore.getState().registerPanelNav('merchant', 201, '切换商家面板')
    useAppStore.getState().setPanelNavDrawerOpen(true, 'island', 201)
    useAppStore.getState().setPanelNavHasPending(true, 201)

    // Legacy admin drawer/pending setters must NOT mutate an active merchant scope
    useAppStore.getState().setAdminNavDrawerOpen(false)
    useAppStore.getState().setAdminNavHasPending(false)
    expect(useAppStore.getState().panelNavScope).toBe('merchant')
    expect(useAppStore.getState().panelNavDrawerOpen).toBe(true)
    expect(useAppStore.getState().panelNavHasPending).toBe(true)

    // Switching to legacy admin availability resets ownerId and open/pending atomically (never mixed merchant+admin state)
    useAppStore.getState().setAdminNavAvailable(true)
    const state = useAppStore.getState()
    expect(state.panelNavScope).toBe('admin')
    expect(state.panelNavOwnerId).toBeNull()
    expect(state.panelNavAvailable).toBe(true)
    expect(state.adminNavAvailable).toBe(true)
    expect(state.panelNavDrawerOpen).toBe(false)
    expect(state.adminNavDrawerOpen).toBe(false)
    expect(state.panelNavHasPending).toBe(false)
    expect(state.adminNavHasPending).toBe(false)
  })
})

describe('supportUnreadSummary — monotonic request ordering (Phase 2 PR 5 R2 P1-03)', () => {
  it('prevents older inbox/pagination responses and older refreshSupportUnread responses from overwriting newer totals', async () => {
    useAuthStore.setState({ user: userA as never, sessionId: 'sid-a', isLoggedIn: true, authEpoch: 1 })
    const scopeA = getAuthSessionScopeKey(useAuthStore.getState())

    // 1) Page-2 pagination begins (token1), then newer background refresh begins (token2) and finishes with 45.
    const token1 = useAppStore.getState().beginSupportUnreadRequest()
    const token2 = useAppStore.getState().beginSupportUnreadRequest()
    expect(useAppStore.getState().isSupportUnreadRequestStale(token1)).toBe(false)
    useAppStore.getState().syncSupportUnreadSummary(
      { preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 },
      scopeA,
      token2,
    )
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(45)
    expect(useAppStore.getState().isSupportUnreadRequestStale(token1)).toBe(true)
    expect(useAppStore.getState().isSupportUnreadRequestStale(token2)).toBe(false)

    // Delayed token1 arrives with stale 46 -> MUST BE REJECTED!
    useAppStore.getState().syncSupportUnreadSummary(
      { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 },
      scopeA,
      token1,
    )
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(45)

    // 2) Independent refreshSupportUnread() marks an earlier pagination token stale and tracks
    // seq-scoped unread decreases & non-increasing commits (R2-01 / R5-02 / R6-02 / R7-01).
    const tokenBeforeRefresh = useAppStore.getState().beginSupportUnreadRequest()
    getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 46,
      platformTicketUnread: 0,
      totalUnread: 46,
    })
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(46)
    expect(useAppStore.getState().isSupportUnreadRequestStale(tokenBeforeRefresh)).toBe(true)
    expect(useAppStore.getState().hasSupportUnreadDecreasedSince(tokenBeforeRefresh)).toBe(false)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(tokenBeforeRefresh, 'all')).toBe(false)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(tokenBeforeRefresh, 'after_sales')).toBe(false)

    // Same-tick earlier refreshSupportUnread() (seq < batchToken) resolving LATER with a same-total
    // 46 -> 46 commit MUST NOT self-poison `batchToken`, while STILL advancing `supportUnreadCommitVersion` (R9-01)!
    const commitVersionBeforeEarlier = useAppStore.getState().getSupportUnreadCommitVersion()
    const earlierSameTickRefresh = deferred<{
      preSalesUnread: number
      afterSalesUnread: number
      platformTicketUnread: number
      totalUnread: number
    }>()
    getSupportUnreadSummary.mockImplementationOnce(() => earlierSameTickRefresh.promise)
    const earlierPending = useAppStore.getState().refreshSupportUnread()
    const batchToken = useAppStore.getState().beginSupportUnreadRequest()
    earlierSameTickRefresh.resolve({
      preSalesUnread: 0,
      afterSalesUnread: 46,
      platformTicketUnread: 0,
      totalUnread: 46,
    })
    await earlierPending
    expect(useAppStore.getState().isSupportUnreadRequestStale(batchToken)).toBe(false)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(batchToken, 'all')).toBe(false)
    expect(useAppStore.getState().getSupportUnreadCommitVersion()).toBe(commitVersionBeforeEarlier + 1)

    // Same-total 46 -> 46 commit strictly AFTER `batchToken` (e.g. +1 arrival & -1 read) MUST trip
    // `hasSupportUnreadNonIncreasingSince(batchToken, 'all')` even if followed by 46 -> 47 (R7-01).
    getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 46,
      platformTicketUnread: 0,
      totalUnread: 46,
    })
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().hasSupportUnreadDecreasedSince(batchToken)).toBe(false)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(batchToken, 'all')).toBe(true)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(batchToken, 'after_sales')).toBe(true)

    getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 47,
      platformTicketUnread: 0,
      totalUnread: 47,
    })
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(47)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(batchToken, 'all')).toBe(true)

    const commitVersionBeforeDrop = useAppStore.getState().getSupportUnreadCommitVersion()
    getSupportUnreadSummary.mockResolvedValueOnce({
      preSalesUnread: 0,
      afterSalesUnread: 43,
      platformTicketUnread: 0,
      totalUnread: 43,
    })
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(43)
    expect(useAppStore.getState().hasSupportUnreadDecreasedSince(batchToken)).toBe(true)
    expect(useAppStore.getState().hasSupportUnreadDecreasedSinceCommitVersion(commitVersionBeforeDrop)).toBe(true)
    expect(useAppStore.getState().hasSupportUnreadNonIncreasingSince(batchToken, 'all')).toBe(true)

    // 3) Concurrent refreshSupportUnread() starts before a newer inbox sync applies 44 -> delayed refresh (45) MUST BE REJECTED!
    const slowRefresh = deferred<{
      preSalesUnread: number
      afterSalesUnread: number
      platformTicketUnread: number
      totalUnread: number
    }>()
    getSupportUnreadSummary.mockImplementationOnce(() => slowRefresh.promise)
    const pendingRefresh = useAppStore.getState().refreshSupportUnread()

    const token3 = useAppStore.getState().beginSupportUnreadRequest()
    useAppStore.getState().syncSupportUnreadSummary(
      { preSalesUnread: 0, afterSalesUnread: 44, platformTicketUnread: 0, totalUnread: 44 },
      scopeA,
      token3,
    )
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(44)

    slowRefresh.resolve({ preSalesUnread: 0, afterSalesUnread: 45, platformTicketUnread: 0, totalUnread: 45 })
    await pendingRefresh
    expect(useAppStore.getState().supportUnreadSummary.totalUnread).toBe(44)

    // 4) R12-01: hasSupportUnreadCommittedBelowSince detects a post-token commit strictly below
    //    a candidate summary (even after a rebound restores the store count!), while never flagging
    //    unchanged 46 -> 46 calibration or strictly increasing arrival streams.
    const tAnchor = useAppStore.getState().beginSupportUnreadRequest()
    const summary46 = { preSalesUnread: 0, afterSalesUnread: 46, platformTicketUnread: 0, totalUnread: 46 }
    const summary47 = { preSalesUnread: 0, afterSalesUnread: 47, platformTicketUnread: 0, totalUnread: 47 }
    getSupportUnreadSummary.mockResolvedValueOnce(summary46)
    await useAppStore.getState().refreshSupportUnread()
    // Unchanged 46 vs 46 is NOT below 46
    expect(useAppStore.getState().hasSupportUnreadCommittedBelowSince(tAnchor, summary46)).toBe(false)
    // Pure arrival 46 -> 47 is NOT below 46
    getSupportUnreadSummary.mockResolvedValueOnce(summary47)
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().hasSupportUnreadCommittedBelowSince(tAnchor, summary46)).toBe(false)
    // Candidate 47 vs intervening commit 46 (followed by rebound 47) IS detected as strictly below!
    expect(useAppStore.getState().hasSupportUnreadCommittedBelowSince(tAnchor, summary47)).toBe(true)

    // 5) R22-01 / R23-01: isSupportUnreadRefreshInFlight reflects active effective (non-superseded)
    //    and queued trailing refreshes per session scope, and supportUnreadRefreshSettledVersion
    //    increments even when a summary response is discarded or fails with HTTP 500.
    expect(useAppStore.getState().isSupportUnreadRefreshInFlight(scopeA)).toBe(false)
    const heldSummary = deferred<{
      preSalesUnread: number
      afterSalesUnread: number
      platformTicketUnread: number
      totalUnread: number
    }>()
    getSupportUnreadSummary.mockImplementationOnce(() => heldSummary.promise)
    const settledBefore1 = useAppStore.getState().supportUnreadRefreshSettledVersion
    const pendingInFlight = useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().isSupportUnreadRefreshInFlight(scopeA)).toBe(true)
    expect(useAppStore.getState().isSupportUnreadRefreshInFlight('other-scope')).toBe(false)
    // A newer inbox sync supersedes the held summary -> already dead/non-effective before resolving!
    const newerToken = useAppStore.getState().beginSupportUnreadRequest()
    useAppStore.getState().syncSupportUnreadSummary(summary47, scopeA, newerToken)
    expect(useAppStore.getState().isSupportUnreadRefreshInFlight(scopeA)).toBe(false)
    heldSummary.resolve(summary46)
    await pendingInFlight
    expect(useAppStore.getState().supportUnreadRefreshSettledVersion).toBe(settledBefore1 + 1)

    // Failed summary (HTTP 500) also bumps supportUnreadRefreshSettledVersion on completion.
    const settledBefore2 = useAppStore.getState().supportUnreadRefreshSettledVersion
    getSupportUnreadSummary.mockRejectedValueOnce({ response: { status: 500 } })
    await useAppStore.getState().refreshSupportUnread()
    expect(useAppStore.getState().isSupportUnreadRefreshInFlight(scopeA)).toBe(false)
    expect(useAppStore.getState().supportUnreadRefreshSettledVersion).toBe(settledBefore2 + 1)

    await flush()
  })
})
