import { create } from 'zustand'
import { isMobileViewport } from '../hooks/mobileViewport'
import { ConfigRegistry } from '../types/config'
import { getConfigRegistry } from '../api/registry'
import { getOrderAttentionCount } from '../api/orders'
import { getUnreadCount as fetchNotificationUnreadCount } from '../api/notifications'
import { getSupportUnreadSummary } from '../api/support'
import { getMerchantUnreadSummary } from '../api/merchantSupport'
import type { MerchantUnreadSummary, SupportUnreadSummary } from '../types/support'
import { hasMerchantSupportEntry, merchantStatus } from '../auth/merchantAccess'
import { registerIdentityScopedMetadataCleanup, useAuthStore } from './authStore'
import { getAuthSessionScopeKey, readAccessTokenIdentity } from '../auth/sessionContext'
import { isAuthRefreshUncertainError } from '../auth/pendingAuthRefresh'

export type ToastType = 'success' | 'error' | 'info' | 'warning'
export type PanelNavScope = 'admin' | 'merchant'

export interface MerchantSupportSummaryScope {
  sessionKey: string
  merchantId: number | null
  dutyTenureKey: string | null
}

export type MerchantSupportSummaryStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error'

export interface PanelNavPendingFocus {
  scope: PanelNavScope
  sourceOwnerId: number
  expiresAt: number
}

const PANEL_NAV_PENDING_FOCUS_TTL_MS = 5_000

let nextPanelNavOwnerId = 0
export function allocatePanelNavOwnerId() {
  return ++nextPanelNavOwnerId
}

export interface Toast {
  id: number
  message: string
  type: ToastType
}

export type IslandActivityKind = 'order_processing' | 'order_success' | 'favorite' | 'copy' | 'points' | 'notification' | 'general'

export function isOrderActivity(kind?: IslandActivityKind) {
  return kind === 'order_processing' || kind === 'order_success'
}

export function isActionableActivity(kind?: IslandActivityKind) {
  return kind === 'notification' || kind === 'points'
}

function ownsIsland(kind?: IslandActivityKind) {
  return isOrderActivity(kind) || isActionableActivity(kind)
}

/** 灵动岛通知与 Live Activity 实时活动（iOS 灵动岛沉浸交互） */
export interface IslandNotice {
  id: number
  message: string
  type: 'success' | 'info' | 'warning' | 'error'
  kind?: IslandActivityKind
  title?: string
  subtitle?: string
  badge?: string
  actionLabel?: string
  onAction?: () => void
  /** Called once when the notice is actually visible, not when queued. */
  onPresented?: () => void
  /** Explicit close only; expiry and action are not a permanent dismissal. */
  onDismiss?: () => void
  payload?: Record<string, any>
  durationMs?: number
  groupKey?: string
  /** User completions may interrupt passive reminders; order activities still win. */
  priority?: 'completion' | 'reminder'
  /** Queue deadline on islandQueueNow's clock (hidden time is excluded). */
  expiresAt?: number
  /** Owning auth session scope key for session-bound activities (e.g. orders). */
  sessionKey?: string
}

export type IslandActivity = Omit<IslandNotice, 'id' | 'message' | 'type'> & {
  title: string
  message?: string
  type?: ToastType
}

/** Keep at most this many toasts on screen; oldest is dropped. */
const MAX_TOASTS = 3

export function isUrgentFeedback(type: ToastType) {
  return type === 'error' || type === 'warning'
}

export function isQuietFeedback(toast: Toast) {
  return !isUrgentFeedback(toast.type) && [...toast.message].length <= 14
}

function matchesOrderFeedback(toast: Toast, activity: IslandActivity) {
  return toast.type === 'success'
    && (toast.message === '兑换成功' || toast.message === activity.title || toast.message === activity.message)
}

function sameFeedback(a: Toast, b: Toast) {
  return a.type === b.type && a.message === b.message
}

function enqueueFeedback(queue: Toast[], item: Toast) {
  if (queue.some((other) => sameFeedback(other, item))) return queue
  const urgent = queue.filter((toast) => isUrgentFeedback(toast.type))
  const ordinary = queue.filter((toast) => !isUrgentFeedback(toast.type))
  if (!isUrgentFeedback(item.type)) {
    if (ordinary.length === 4) ordinary.splice(1, 1)
    return [...urgent, ...ordinary, item]
  }

  // Errors precede warnings. Preserve arrival order within each tone.
  const firstWarning = urgent.findIndex((toast) => toast.type === 'warning')
  if (item.type === 'error' && firstWarning !== -1) urgent.splice(firstWarning, 0, item)
  else urgent.push(item)
  if (urgent.length > 4) {
    const oldestWarning = urgent.findIndex((toast, index) => index > 0 && toast.type === 'warning')
    urgent.splice(oldestWarning === -1 ? 1 : oldestWarning, 1)
  }
  return [...urgent, ...ordinary]
}

function toToastStack(toasts: Toast[], feedback: Toast[]) {
  const urgent = feedback.filter((toast) => isUrgentFeedback(toast.type))
  const ordinary = feedback.filter((toast) => !isUrgentFeedback(toast.type))
  // The first pending urgent notice stays closest to the edge of the stack.
  return [...toasts, ...ordinary, ...urgent.reverse()].slice(-MAX_TOASTS)
}

const MAX_ISLAND_QUEUE = 4
const queuePriority = (notice: IslandNotice) => notice.priority === 'completion' ? 0 : notice.priority === 'reminder' ? 2 : 1

/** Keep recent results before passive reminders; display survivors FIFO per priority. */
function boundIslandQueue(items: IslandNotice[]): IslandNotice[] {
  const queue = [...items]
  while (queue.length > MAX_ISLAND_QUEUE) {
    const lowestPriority = Math.max(...queue.map(queuePriority))
    queue.splice(queue.findIndex(notice => queuePriority(notice) === lowestPriority), 1)
  }
  return queue.sort((a, b) => queuePriority(a) - queuePriority(b))
}

export function islandQueueNow(state: { islandQueuePausedAt: number | null; islandQueuePausedMs: number }) {
  return (state.islandQueuePausedAt ?? Date.now()) - state.islandQueuePausedMs
}

interface AppState {
  activeTab: 'store' | 'profile' | 'admin'
  toasts: Toast[]
  /** Mobile feedback keeps its event identity while it moves between hosts. */
  feedbackQueue: Toast[]
  flushMobileFeedback: () => void
  /** 同时一条；普通反馈可替换，业务通知合并排队，支付优先。 */
  islandNotice: IslandNotice | null
  /** Only actionable events queue; bounded and discarded on session/layout exit. */
  islandQueue: IslandNotice[]
  islandQueuePausedAt: number | null
  islandQueuePausedMs: number
  setIslandQueuePaused: (paused: boolean) => void
  /** The Layout is mounted. Standalone routes use the root Toast. */
  islandNoticeAvailable: boolean
  /** Portal overlays retain modal depth through their exit animations. */
  modalDepth: number
  registry: ConfigRegistry | null
  registryStatus: 'idle' | 'loading' | 'ready' | 'error'
  /** 商城搜索/分类（V3 灵动岛）：岛内交互与 StorePage 网格共享同一状态 */
  storeQuery: string
  storeSearchSubmission: number
  storeCategory: string
  /** 积分流水 Sheet（V3 角色化 Tab Bar）：Tab Bar「积分」与 Profile 按钮共用 */
  pointsHistoryOpen: boolean
  /** 全局签到弹窗：顶栏签到胶囊与移动抽屉入口共用 */
  checkinModalOpen: boolean
  /** 顶栏桌面浮层互斥状态（主题菜单与头像悬浮卡不同时叠盖） */
  activeNavbarPopover: 'avatar' | 'theme' | null
  /** 通用多面板导航抽屉：页内触发条与灵动岛入口共用（admin / merchant 等） */
  panelNavScope: PanelNavScope | null
  panelNavOwnerId: number | null
  panelNavAvailable: boolean
  panelNavDrawerOpen: boolean
  panelNavDrawerSource: 'inline' | 'island'
  panelNavHasPending: boolean
  panelNavLabel: string
  panelNavPendingFocus: PanelNavPendingFocus | null
  /** 管理后台移动端面板抽屉：与 panelNav* 双向同步，保持既有测试与调用方兼容 */
  adminNavAvailable: boolean
  adminNavDrawerOpen: boolean
  adminNavDrawerSource: 'inline' | 'island'
  adminNavHasPending: boolean
  /** BottomTabBar 下滑自动隐藏状态：吸底浮层（如排行榜 MyRankBar）随之联动 */
  tabbarHidden: boolean
  /**
   * 买家「进行中」订单数（pending/processing/disputed），顶栏/Tab 红点共用。
   * -1 = 尚未拉取。
   */
  orderAttentionCount: number
  setActiveTab: (tab: 'store' | 'profile' | 'admin') => void
  setStoreQuery: (q: string) => void
  submitStoreSearch: () => void
  setStoreCategory: (c: string) => void
  setPointsHistoryOpen: (open: boolean) => void
  setCheckinModalOpen: (open: boolean) => void
  setActiveNavbarPopover: (popover: 'avatar' | 'theme' | null) => void
  registerPanelNav: (scope: PanelNavScope, ownerId: number, label: string) => void
  unregisterPanelNav: (ownerId: number) => void
  setPanelNavDrawerOpen: (open: boolean, source?: 'inline' | 'island', ownerId?: number) => void
  setPanelNavHasPending: (hasPending: boolean, ownerId?: number) => void
  requestPanelNavFocusRestore: (scope: PanelNavScope, sourceOwnerId: number) => void
  consumePanelNavPendingFocus: (scope: PanelNavScope, consumerOwnerId: number) => boolean
  clearPanelNavFocusRestore: (sourceOwnerId?: number) => void
  setAdminNavAvailable: (available: boolean) => void
  setAdminNavDrawerOpen: (open: boolean, source?: 'inline' | 'island') => void
  setAdminNavHasPending: (hasPending: boolean) => void
  setTabbarHidden: (hidden: boolean) => void
  setOrderAttentionCount: (n: number) => void
  /**
   * 拉取「进行中」订单权威计数（PR-3：GET /orders/attention-count）。
   * 登录后 / 下单后 / 实时订单事件驱动。单飞 + 代际保护：
   * 在途请求合并，慢响应绝不覆盖新请求或另一个用户的角标。
   */
  refreshOrderAttention: () => Promise<void>
  /**
   * 补拉性质的角标刷新（回前台 / stream ready / 校准 tick）：距上次成功
   * 拉取不足 1s 时跳过——只为合并登录初始化与 stream 首次 ready 的双重
   * 触发；事件驱动的 refreshOrderAttention 不受此间隔限制。
   */
  refreshOrderAttentionIfStale: () => Promise<void>
  showToast: (message: string, type?: ToastType) => void
  removeToast: (id: number) => void
  clearIslandNotice: (id?: number) => void
  removeIslandActivity: (id: number) => void
  triggerIslandActivity: (activity: IslandActivity) => number | undefined
  setIslandNoticeAvailable: (available: boolean) => void
  /** Converts the current brief feedback to a banner. */
  demoteIslandNotice: () => void
  modalOpened: () => void
  modalClosed: () => void
  loadRegistry: () => Promise<void>
  /** SPEC-NOTIFY-001：事务消息未读数（与公告未读独立） */
  notificationUnreadCount: number
  notificationUnreadStatus: 'unknown' | 'known'
  refreshNotificationUnread: (opts?: { force?: boolean }) => Promise<void>
  /** SPEC-NOTIFY-RT-001：realtime stream 状态（observability / UI glue） */
  notificationStreamState: string
  setNotificationStreamState: (state: string) => void
  /** add-paid-customer-service-v1：全站客服消息未读汇总（售前 + 售后 + 平台工单，切号即清） */
  supportUnreadSummary: SupportUnreadSummary
  /** Reactive counter bumped whenever an in-flight `refreshSupportUnread()` settles without starting a trailing refresh (including discarded/failed responses, R23-01). */
  supportUnreadRefreshSettledVersion: number
  refreshSupportUnread: () => Promise<void>
  /** Reserve a monotonic request-start token so older in-flight inbox/summary responses cannot clobber newer ones. */
  beginSupportUnreadRequest: () => number
  /** True when a newer unread summary (from refreshSupportUnread or inbox sync) has already committed past `requestToken`. */
  isSupportUnreadRequestStale: (requestToken: number) => boolean
  /** True when a summary commit strictly after `requestToken` decreased any channel's unread count (R6-02 / R6-03). */
  hasSupportUnreadDecreasedSince: (requestToken: number) => boolean
  /** True when a summary commit strictly after `requestToken` did not strictly increase `channel`'s unread count (detects same-total +1/-1 cancellation, R7-01). */
  hasSupportUnreadNonIncreasingSince: (requestToken: number, channel: 'all' | 'pre_sales' | 'after_sales' | 'platform') => boolean
  /** Monotonic version incremented on every authoritative commit to `supportUnreadSummary` (R9-01). */
  getSupportUnreadCommitVersion: () => number
  /** True when an authoritative summary commit strictly after `commitVersion` decreased any unread count (R11-01). */
  hasSupportUnreadDecreasedSinceCommitVersion: (commitVersion: number) => boolean
  /** True when any authoritative summary commit with `seq > requestToken` reported a strictly lower count than `summary` on any channel (R12-01). */
  hasSupportUnreadCommittedBelowSince: (requestToken: number, summary: SupportUnreadSummary) => boolean
  /** True when `refreshSupportUnread()` currently has an in-flight or queued trailing request for the active session scope (R22-01). */
  isSupportUnreadRefreshInFlight: (expectedSessionKey?: string | null) => boolean
  /** Sync unread summary from an authoritative snapshot (e.g. GET /support/inbox) with session-scope & monotonic token gating. */
  syncSupportUnreadSummary: (summary: SupportUnreadSummary, expectedSessionKey: string | null, requestToken?: number) => void
  /** Unified merchant workbench summary (nav badges + workbench auto-routing + cross-channel waiting-human banner). */
  merchantSupportSummary: MerchantUnreadSummary | null
  merchantSupportSummaryStatus: MerchantSupportSummaryStatus
  merchantSupportSummaryScope: MerchantSupportSummaryScope | null
  merchantSupportSummaryForbiddenScope: MerchantSupportSummaryScope | null
  merchantSupportSummaryForbiddenReason: string | null
  merchantSupportSummaryEpoch: number
  /** Current monotonic forbidden verdict generation of the merchant summary coordinator (P1-01). */
  getMerchantSupportForbiddenGen: () => number
  /** Confirm authoritative `(sessionKey, merchantId, dutyTenureKey)` from `/merchant-support/self` and align summary state. */
  confirmMerchantSupportScope: (
    scope: {
      sessionKey: string
      merchantId: number
      dutyTenureKey: string | null
    },
    opts?: {
      /** Forbidden generation already observed when `/self` started (`null` if store was not `forbidden`). */
      startedWithForbiddenGen?: number | null
      allowSameScopeRecovery?: boolean
    },
  ) => Promise<void>
  /** Invalidate in-flight merchant summary requests (and optionally purge cached counts immediately). */
  invalidateMerchantSupportSummary: (opts?: { clearSummary?: boolean }) => void
  /** Single-flight merchant summary refresh with same-dispatch dedupe and tenure-epoch protection (P1-05). */
  refreshMerchantSupportSummary: (opts?: {
    dispatchSeq?: number
    force?: boolean
    expectedScope?: { sessionKey: string; merchantId: number; dutyTenureKey: string | null }
  }) => Promise<void>
}

let toastId = 0

// PR-3：角标刷新的单飞/代际状态（模块级，不进 store 快照）。
let orderAttentionInFlight = false
let orderAttentionTrailing = false
let orderAttentionRequestSeq = 0
let orderAttentionLastFetchAt = 0
/** 通知未读刷新的单飞/代际状态：按会话作用域单飞，A 的在途请求不阻塞 B。 */
let notificationUnreadRequestSeq = 0
let notificationUnreadInFlightScope: string | null = null
let notificationUnreadTrailingScope: string | null = null
/** 客服未读汇总刷新的单飞/代际状态（P0-15 切号立清 + 请求发起单调令牌防旧响应回写）。 */
let supportUnreadRequestSeq = 0
let supportUnreadAppliedSeq = 0
let supportUnreadCommitVersion = 0
let supportUnreadLastDecreaseSeq = 0
let supportUnreadLastDecreaseCommitVersion = 0
const MAX_SUPPORT_UNREAD_RECENT_COMMITS = 128
const supportUnreadRecentCommits: Array<{ seq: number; summary: SupportUnreadSummary }> = []
let supportUnreadRecentCommitsOverflowSeq = 0
const supportUnreadLastNonIncreasingSeq: Record<'all' | 'pre_sales' | 'after_sales' | 'platform', number> = {
  all: 0,
  pre_sales: 0,
  after_sales: 0,
  platform: 0,
}
let supportUnreadInFlightScope: string | null = null
let supportUnreadInFlightSeq = 0
let supportUnreadTrailingScope: string | null = null

/** 商家接待台摘要协调器状态（P1-05：权威任职作用域 + 同事件 dispatchSeq 去重 + 代次防迟到 403）。 */
let merchantSummaryAccessEpoch = 0
let merchantSummaryRequestSeq = 0
let merchantSummaryAppliedSeq = 0
let merchantSummaryForbiddenGen = 0
let merchantSummaryConfirmedScope: {
  sessionKey: string
  merchantId: number
  dutyTenureKey: string | null
  confirmedSeq: number
} | null = null
let merchantSummaryInFlight: {
  epoch: number
  sessionKey: string
  seq: number
  dispatchSeq: number
  promise: Promise<void>
} | null = null
let merchantSummaryTrailing: {
  epoch: number
  sessionKey: string
  dispatchSeq: number
  force: boolean
  expectedScope?: { sessionKey: string; merchantId: number; dutyTenureKey: string | null }
} | null = null

function buildMerchantEntrySignature(user: ReturnType<typeof useAuthStore.getState>['user']): string {
  if (!user) return 'none'
  return [
    hasMerchantSupportEntry(user) ? '1' : '0',
    user.role,
    user.accountStatus ?? '',
    merchantStatus(user) ?? '',
    user.merchant?.id ?? '',
    user.merchantStaff?.merchantId ?? '',
  ].join(':')
}

function resetMerchantSummaryModuleState(): number {
  merchantSummaryAccessEpoch += 1
  merchantSummaryRequestSeq += 1
  merchantSummaryAppliedSeq = merchantSummaryRequestSeq
  merchantSummaryForbiddenGen += 1
  merchantSummaryConfirmedScope = null
  merchantSummaryInFlight = null
  merchantSummaryTrailing = null
  return merchantSummaryAccessEpoch
}

function hasAnySupportUnreadDecrease(prev: SupportUnreadSummary, next: SupportUnreadSummary): boolean {
  return (
    next.totalUnread < prev.totalUnread
    || next.preSalesUnread < prev.preSalesUnread
    || next.afterSalesUnread < prev.afterSalesUnread
    || next.platformTicketUnread < prev.platformTicketUnread
  )
}

function recordSupportUnreadTransition(
  prev: SupportUnreadSummary,
  next: SupportUnreadSummary,
  commitSeq: number,
): void {
  supportUnreadCommitVersion += 1
  if (hasAnySupportUnreadDecrease(prev, next)) {
    supportUnreadLastDecreaseSeq = Math.max(supportUnreadLastDecreaseSeq, commitSeq)
    supportUnreadLastDecreaseCommitVersion = supportUnreadCommitVersion
  }
  supportUnreadRecentCommits.push({ seq: commitSeq, summary: { ...next } })
  if (supportUnreadRecentCommits.length > MAX_SUPPORT_UNREAD_RECENT_COMMITS) {
    const oldest = supportUnreadRecentCommits.shift()
    if (oldest) {
      supportUnreadRecentCommitsOverflowSeq = Math.max(supportUnreadRecentCommitsOverflowSeq, oldest.seq)
    }
  }
  if (next.totalUnread <= prev.totalUnread) {
    supportUnreadLastNonIncreasingSeq.all = Math.max(supportUnreadLastNonIncreasingSeq.all, commitSeq)
  }
  if (next.preSalesUnread <= prev.preSalesUnread) {
    supportUnreadLastNonIncreasingSeq.pre_sales = Math.max(supportUnreadLastNonIncreasingSeq.pre_sales, commitSeq)
  }
  if (next.afterSalesUnread <= prev.afterSalesUnread) {
    supportUnreadLastNonIncreasingSeq.after_sales = Math.max(supportUnreadLastNonIncreasingSeq.after_sales, commitSeq)
  }
  if (next.platformTicketUnread <= prev.platformTicketUnread) {
    supportUnreadLastNonIncreasingSeq.platform = Math.max(supportUnreadLastNonIncreasingSeq.platform, commitSeq)
  }
}

function markAllSupportUnreadTransitionsAt(commitSeq: number): void {
  supportUnreadCommitVersion += 1
  supportUnreadLastDecreaseSeq = Math.max(supportUnreadLastDecreaseSeq, commitSeq)
  supportUnreadLastDecreaseCommitVersion = supportUnreadCommitVersion
  supportUnreadRecentCommits.length = 0
  supportUnreadRecentCommitsOverflowSeq = 0
  supportUnreadLastNonIncreasingSeq.all = Math.max(supportUnreadLastNonIncreasingSeq.all, commitSeq)
  supportUnreadLastNonIncreasingSeq.pre_sales = Math.max(supportUnreadLastNonIncreasingSeq.pre_sales, commitSeq)
  supportUnreadLastNonIncreasingSeq.after_sales = Math.max(supportUnreadLastNonIncreasingSeq.after_sales, commitSeq)
  supportUnreadLastNonIncreasingSeq.platform = Math.max(supportUnreadLastNonIncreasingSeq.platform, commitSeq)
}

const EMPTY_SUPPORT_UNREAD: SupportUnreadSummary = {
  preSalesUnread: 0,
  afterSalesUnread: 0,
  platformTicketUnread: 0,
  totalUnread: 0,
}

/**
 * SPEC-CATALOG-VIS-001 §3.5（P1-B 复审阻塞项）：registry 请求的代数哨兵。
 *
 * 与 notificationUnreadRequestSeq 同思路——它保护的是**页面状态**而不是
 * 模块缓存。api/registry.ts 的 generation 只保证「旧响应不写入缓存」，
 * 但旧响应仍会 return 给调用方；若 loadRegistry 不加判断就 set，游客页面上
 * 会重新出现 members_only 分类名。
 *
 * 递增时机见 loadRegistry / invalidateIdentityScopedMetadata 注册处。
 */
let registryRequestSeq = 0
let previousAuthUserId = useAuthStore.getState().user?.id ?? null
let previousAuthSessionId = getCurrentSessionId(useAuthStore.getState())
let previousAuthEpoch = useAuthStore.getState().authEpoch
let previousAuthSessionScopeKey = getAuthSessionScopeKey(useAuthStore.getState())
let previousMerchantEntrySignature = buildMerchantEntrySignature(useAuthStore.getState().user)
/** 补拉性质刷新的最小间隔：合并首次挂载时「登录初始化」与「stream ready」
    的双重触发；事件驱动（buyer.orders / 下单成功）永不节流。 */
const ORDER_ATTENTION_IF_STALE_MIN_INTERVAL_MS = 1_000

function getCurrentSessionId(authState: ReturnType<typeof useAuthStore.getState>): string | null {
  return readAccessTokenIdentity(authState.accessToken)?.sessionId ?? authState.sessionId
}

export const useAppStore = create<AppState>()((set, get) => ({
  activeTab: 'store',
  toasts: [],
  islandNotice: null,
  islandQueue: [],
  islandQueuePausedAt: null,
  islandQueuePausedMs: 0,
  feedbackQueue: [],
  flushMobileFeedback: () => set((state) => state.feedbackQueue.length ? {
    toasts: toToastStack(state.toasts, state.feedbackQueue),
    feedbackQueue: [],
  } : {}),
  setIslandQueuePaused: (paused) => set((state) => {
    if (paused) return state.islandQueuePausedAt === null ? { islandQueuePausedAt: Date.now() } : {}
    if (state.islandQueuePausedAt === null) return {}
    return {
      islandQueuePausedMs: state.islandQueuePausedMs + Math.max(0, Date.now() - state.islandQueuePausedAt),
      islandQueuePausedAt: null,
    }
  }),
  islandNoticeAvailable: false,
  modalDepth: 0,
  registry: null,
  registryStatus: 'idle',
  storeQuery: '',
  storeSearchSubmission: 0,
  storeCategory: '全部',
  pointsHistoryOpen: false,
  checkinModalOpen: false,
  activeNavbarPopover: null,
  panelNavScope: null,
  panelNavOwnerId: null,
  panelNavAvailable: false,
  panelNavDrawerOpen: false,
  panelNavDrawerSource: 'inline',
  panelNavHasPending: false,
  panelNavLabel: '',
  panelNavPendingFocus: null,
  adminNavAvailable: false,
  adminNavDrawerOpen: false,
  adminNavDrawerSource: 'inline',
  adminNavHasPending: false,
  tabbarHidden: false,
  orderAttentionCount: -1,
  notificationUnreadCount: 0,
  notificationUnreadStatus: 'unknown',
  notificationStreamState: 'disabled',
  supportUnreadSummary: EMPTY_SUPPORT_UNREAD,
  supportUnreadRefreshSettledVersion: 0,
  merchantSupportSummary: null,
  merchantSupportSummaryStatus: 'idle',
  merchantSupportSummaryScope: null,
  merchantSupportSummaryForbiddenScope: null,
  merchantSupportSummaryForbiddenReason: null,
  merchantSupportSummaryEpoch: 0,
  setActiveTab: (tab) => set({ activeTab: tab }),
  setNotificationStreamState: (state) => set({ notificationStreamState: state }),
  setStoreQuery: (q) => set({ storeQuery: q }),
  submitStoreSearch: () => set((state) => ({ storeSearchSubmission: state.storeSearchSubmission + 1 })),
  setStoreCategory: (c) => set({ storeCategory: c }),
  setPointsHistoryOpen: (open) => set({ pointsHistoryOpen: open }),
  setCheckinModalOpen: (open) => set({ checkinModalOpen: open }),
  setActiveNavbarPopover: (popover) => set({ activeNavbarPopover: popover }),
  registerPanelNav: (scope, ownerId, label) => set({
    panelNavScope: scope,
    panelNavOwnerId: ownerId,
    panelNavAvailable: true,
    panelNavDrawerOpen: false,
    panelNavDrawerSource: 'inline',
    panelNavHasPending: false,
    panelNavLabel: label,
    adminNavAvailable: scope === 'admin',
    adminNavDrawerOpen: false,
    adminNavDrawerSource: 'inline',
    adminNavHasPending: false,
  }),
  unregisterPanelNav: (ownerId) => set((state) => {
    if (state.panelNavOwnerId !== ownerId) return {}
    return {
      panelNavScope: null,
      panelNavOwnerId: null,
      panelNavAvailable: false,
      panelNavDrawerOpen: false,
      panelNavDrawerSource: 'inline',
      panelNavHasPending: false,
      panelNavLabel: '',
      ...(state.panelNavScope === 'admin'
        ? {
            adminNavAvailable: false,
            adminNavDrawerOpen: false,
            adminNavDrawerSource: 'inline' as const,
            adminNavHasPending: false,
          }
        : {}),
    }
  }),
  setPanelNavDrawerOpen: (open, source, ownerId) => set((state) => {
    if (ownerId !== undefined && state.panelNavOwnerId !== ownerId) return {}
    const nextSource = open ? (source ?? 'inline') : (source ?? state.panelNavDrawerSource)
    return {
      panelNavDrawerOpen: open,
      panelNavDrawerSource: nextSource,
      ...(state.panelNavScope === 'admin'
        ? { adminNavDrawerOpen: open, adminNavDrawerSource: nextSource }
        : {}),
    }
  }),
  setPanelNavHasPending: (hasPending, ownerId) => set((state) => {
    if (ownerId !== undefined && state.panelNavOwnerId !== ownerId) return {}
    return {
      panelNavHasPending: hasPending,
      ...(state.panelNavScope === 'admin' ? { adminNavHasPending: hasPending } : {}),
    }
  }),
  requestPanelNavFocusRestore: (scope, sourceOwnerId) => set({
    panelNavPendingFocus: { scope, sourceOwnerId, expiresAt: Date.now() + PANEL_NAV_PENDING_FOCUS_TTL_MS },
  }),
  consumePanelNavPendingFocus: (scope, consumerOwnerId) => {
    const pending = get().panelNavPendingFocus
    if (!pending) return false
    if (pending.expiresAt < Date.now()) {
      set({ panelNavPendingFocus: null })
      return false
    }
    if (pending.scope !== scope || pending.sourceOwnerId === consumerOwnerId) return false
    set({ panelNavPendingFocus: null })
    return true
  },
  clearPanelNavFocusRestore: (sourceOwnerId) => set((state) => {
    if (!state.panelNavPendingFocus) return {}
    if (sourceOwnerId !== undefined && state.panelNavPendingFocus.sourceOwnerId !== sourceOwnerId) return {}
    return { panelNavPendingFocus: null }
  }),
  setAdminNavAvailable: (available) => set((state) => (
    available
      ? state.panelNavScope === 'admin'
        ? {
            panelNavAvailable: true,
            panelNavLabel: state.panelNavLabel || '切换后台面板',
            adminNavAvailable: true,
          }
        : {
            panelNavScope: 'admin',
            panelNavOwnerId: null,
            panelNavAvailable: true,
            panelNavDrawerOpen: false,
            panelNavDrawerSource: 'inline' as const,
            panelNavHasPending: false,
            panelNavLabel: '切换后台面板',
            adminNavAvailable: true,
            adminNavDrawerOpen: false,
            adminNavDrawerSource: 'inline' as const,
            adminNavHasPending: false,
          }
      : {
          ...(state.panelNavScope === 'admin'
            ? {
                panelNavScope: null,
                panelNavOwnerId: null,
                panelNavAvailable: false,
                panelNavDrawerOpen: false,
                panelNavDrawerSource: 'inline' as const,
                panelNavHasPending: false,
                panelNavLabel: '',
              }
            : {}),
          adminNavAvailable: false,
          adminNavDrawerOpen: false,
          adminNavDrawerSource: 'inline',
          adminNavHasPending: false,
        }
  )),
  setAdminNavDrawerOpen: (open, source) => set((state) => {
    const nextSource = open ? (source ?? 'inline') : (source ?? state.adminNavDrawerSource)
    return {
      adminNavDrawerOpen: open,
      adminNavDrawerSource: nextSource,
      ...(state.panelNavScope === 'admin'
        ? { panelNavDrawerOpen: open, panelNavDrawerSource: nextSource }
        : {}),
    }
  }),
  setAdminNavHasPending: (hasPending) => set((state) => ({
    adminNavHasPending: hasPending,
    ...(state.panelNavScope === 'admin' ? { panelNavHasPending: hasPending } : {}),
  })),
  setTabbarHidden: (hidden) => set({ tabbarHidden: hidden }),
  setOrderAttentionCount: (n) => set({ orderAttentionCount: Math.max(0, n) }),
  refreshOrderAttention: async () => {
    // 登出/无用户：立即归零、作废在途响应（seq 前移使其被丢弃）、取消已
    // 登记的补跑——上一个账号的角标绝不能带进登出后的界面。
    if (!useAuthStore.getState().user) {
      orderAttentionRequestSeq++
      orderAttentionTrailing = false
      set({ orderAttentionCount: 0 })
      return
    }
    // 单飞：在途时只登记一次补跑（trailing），合并突发触发。
    if (orderAttentionInFlight) {
      orderAttentionTrailing = true
      return
    }
    orderAttentionInFlight = true
    const seq = ++orderAttentionRequestSeq
    const userId = useAuthStore.getState().user!.id
    let skipTrailingForAuthFailure = false
    try {
      const count = await getOrderAttentionCount()
      orderAttentionLastFetchAt = Date.now()
      // 代际保护：响应期间用户已切换（A→B）或已有更新请求发出 → 本响应
      // 作废，A 的慢响应绝不能写进 B 的角标。
      if (seq === orderAttentionRequestSeq && useAuthStore.getState().user?.id === userId) {
        set({ orderAttentionCount: Math.max(0, count) })
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (
        (status === 401 || isAuthRefreshUncertainError(err))
        && useAuthStore.getState().user?.id === userId
      ) {
        skipTrailingForAuthFailure = true
      }
      // 静默：角标失败不打扰主流程
    } finally {
      orderAttentionInFlight = false
      if (skipTrailingForAuthFailure && useAuthStore.getState().user?.id === userId) {
        orderAttentionTrailing = false
      }
      if (orderAttentionTrailing) {
        orderAttentionTrailing = false
        // 在途期间的失效事件合并成一次补拉，保证不漏最新状态。
        void get().refreshOrderAttention()
      }
    }
  },
  refreshOrderAttentionIfStale: async () => {
    if (Date.now() - orderAttentionLastFetchAt < ORDER_ATTENTION_IF_STALE_MIN_INTERVAL_MS) return
    await get().refreshOrderAttention()
  },

  showToast: (message, type = 'success') => {
    set((state) => {
      const item = { id: ++toastId, message, type }
      if (state.islandNoticeAvailable && isMobileViewport()) {
        if (state.modalDepth === 0) {
          return { feedbackQueue: enqueueFeedback(state.feedbackQueue, item) }
        }
        if (state.feedbackQueue.some((toast) => isUrgentFeedback(toast.type) && sameFeedback(toast, item))
          || state.toasts.some((toast) => sameFeedback(toast, item))) return {}
      }
      return {
        toasts: [...state.toasts.filter((toast) => !sameFeedback(toast, item)).slice(-(MAX_TOASTS - 1)), item],
      }
    })
  },

  removeToast: (id) => set((state) => ({
    toasts: state.toasts.filter((toast) => toast.id !== id),
    feedbackQueue: state.feedbackQueue.filter((toast) => toast.id !== id),
  })),

  clearIslandNotice: (id) => set((state) => {
    if (id !== undefined && state.islandNotice?.id !== id) return {}
    const queue = state.islandQueue.filter((n) => (n.expiresAt ?? 0) > islandQueueNow(state))
    return { islandNotice: queue[0] ?? null, islandQueue: queue.slice(1) }
  }),

  removeIslandActivity: (id) => {
    set((state) => ({ islandQueue: state.islandQueue.filter((notice) => notice.id !== id) }))
    get().clearIslandNotice(id)
  },

  triggerIslandActivity: (activity) => {
    if (
      activity.sessionKey !== undefined
      && getAuthSessionScopeKey(useAuthStore.getState()) !== activity.sessionKey
    ) {
      return undefined
    }
    if (isActionableActivity(activity.kind)) {
      if (!isMobileViewport() || !get().islandNoticeAvailable || activity.type === 'error' || activity.type === 'warning') {
        get().showToast(activity.message || activity.title, activity.type)
        return
      }
      const notice: IslandNotice = {
        ...activity,
        id: ++toastId,
        message: activity.message || activity.title,
        type: activity.type ?? 'info',
        durationMs: activity.durationMs ?? 8000,
        expiresAt: islandQueueNow(get()) + 30_000,
      }
      set((state) => {
        const current = state.islandNotice
        const queue = state.islandQueue.filter((n) => (n.expiresAt ?? 0) > islandQueueNow(state))
        if (!current || !ownsIsland(current.kind) || (notice.groupKey && notice.groupKey === current.groupKey)) {
          return { islandNotice: notice, islandQueue: queue.filter(n => !notice.groupKey || n.groupKey !== notice.groupKey) }
        }
        if (notice.priority === 'completion' && current.priority === 'reminder' && !isOrderActivity(current.kind)) {
          const remaining = notice.groupKey ? queue.filter((n) => n.groupKey !== notice.groupKey) : queue
          return { islandNotice: notice, islandQueue: boundIslandQueue([current, ...remaining]) }
        }
        const index = notice.groupKey ? queue.findIndex((n) => n.groupKey === notice.groupKey) : -1
        if (index >= 0) queue[index] = notice
        else queue.push(notice)
        return { islandQueue: boundIslandQueue(queue) }
      })
      return notice.id
    }
    if (ownsIsland(get().islandNotice?.kind) && !isOrderActivity(activity.kind)) {
      get().showToast(activity.message || activity.title, activity.type)
      return
    }
    const id = ++toastId
    set((state) => ({
      islandQueue: isActionableActivity(state.islandNotice?.kind)
        ? boundIslandQueue([state.islandNotice!, ...state.islandQueue])
        : state.islandQueue,
      toasts: isOrderActivity(activity.kind)
        ? state.toasts.filter((toast) => !matchesOrderFeedback(toast, activity))
        : state.toasts,
      feedbackQueue: isOrderActivity(activity.kind)
        ? state.feedbackQueue.filter((toast) => !matchesOrderFeedback(toast, activity))
        : state.feedbackQueue,
      islandNotice: {
        id,
        message: activity.message || activity.title,
        type: activity.type ?? 'success',
        kind: activity.kind ?? 'general',
        title: activity.title,
        subtitle: activity.subtitle,
        badge: activity.badge,
        actionLabel: activity.actionLabel,
        onAction: activity.onAction,
        payload: activity.payload,
        durationMs: activity.durationMs ?? (activity.kind === 'order_success' ? 7000 : 3000),
        sessionKey: activity.sessionKey,
      },
    }))
    return id
  },

  setIslandNoticeAvailable: (available) => {
    if (available) {
      set((state) => state.modalDepth === 0 && isMobileViewport()
        ? { islandNoticeAvailable: true, toasts: [], feedbackQueue: state.toasts.reduce(enqueueFeedback, state.feedbackQueue) }
        : { islandNoticeAvailable: true })
      return
    }
    set((state) => {
      const notice = state.islandNotice
      return {
        islandNoticeAvailable: false,
        islandNotice: null,
        islandQueue: [],
        feedbackQueue: [],
        islandQueuePausedAt: null,
        islandQueuePausedMs: 0,
        toasts: toToastStack(
          state.toasts,
          notice && !ownsIsland(notice.kind) ? [...state.feedbackQueue, notice] : state.feedbackQueue,
        ),
      }
    })
  },

  modalOpened: () => set((state) => ({ modalDepth: state.modalDepth + 1 })),
  modalClosed: () => set((state) => {
    if (state.modalDepth === 0) return {}
    const modalDepth = state.modalDepth - 1
    if (modalDepth || !state.islandNoticeAvailable || !isMobileViewport()) return { modalDepth }
    return { modalDepth, toasts: [], feedbackQueue: state.toasts.reduce(enqueueFeedback, state.feedbackQueue) }
  }),

  demoteIslandNotice: () =>
    set((state) => {
      const n = state.islandNotice
      // Live Activities (like order_success) are hero island interactions and must NEVER demote to a banner toast.
      if (!n || ownsIsland(n.kind)) return {}
      return {
        islandNotice: null,
        toasts: [...state.toasts.slice(-(MAX_TOASTS - 1)), { id: n.id, message: n.message, type: n.type }],
      }
    }),

  loadRegistry: async () => {
    // SPEC-CATALOG-VIS-001 §3.5：registry 按视角返回不同分类集合。
    // 身份由 api/registry 在读取时自行从 authStore 解析——这里不做注入，
    // 也不在身份订阅回调里做任何额外 setState（那会打乱登录/登出时序，
    // 见 api/registry.ts 顶部注释）。
    //
    // 代际保护（照 refreshNotificationUnread 的先例）：请求发出前记下序号
    // 与身份，返回后只有二者都没变才写入。否则「member 请求在途 → 退出 →
    // guest 请求发出 → member 响应后到」会让游客页面重新出现受限分类名。
    const seq = ++registryRequestSeq
    const epochAtStart = useAuthStore.getState().authEpoch
    const isCurrentRequest = () =>
      seq === registryRequestSeq && useAuthStore.getState().authEpoch === epochAtStart

    set({ registryStatus: 'loading' })
    try {
      const data = await getConfigRegistry()
      if (isCurrentRequest()) {
        set({ registry: data, registryStatus: 'ready' })
      }
    } catch (err) {
      // 旧请求的失败同样不得改写新请求的状态（否则新请求成功后被旧错误
      // 覆盖成 error，页面停在错误态）。
      if (isCurrentRequest()) {
        set({ registryStatus: 'error' })
      }
      const message = err instanceof Error ? err.message : 'unknown error'
      console.error('Failed to load config registry:', message)
    }
  },

  refreshNotificationUnread: async (opts?: { force?: boolean }) => {
    // PR-3 复审 + 会话作用域单飞：同一会话并发合并为单飞+最多一次 trailing，
    // 切换用户时允许新用户立即发出请求，A 的慢响应绝不写入 B 的界面。
    // Multi-CS P1 (P2-02): `force: true`（客服权限/认领撤权事件）立即递增请求代次作废在途旧计数并重拉。
    const authState = useAuthStore.getState()
    if (!authState.user) {
      notificationUnreadRequestSeq++
      notificationUnreadInFlightScope = null
      notificationUnreadTrailingScope = null
      set({ notificationUnreadCount: 0, notificationUnreadStatus: 'unknown' })
      return
    }
    const scope = getAuthSessionScopeKey(authState) ?? `user:${authState.user.id}`
    const force = opts?.force === true
    if (!force && notificationUnreadInFlightScope === scope) {
      notificationUnreadTrailingScope = scope
      return
    }

    notificationUnreadInFlightScope = scope
    const seq = ++notificationUnreadRequestSeq
    const userId = authState.user.id
    let skipTrailingForAuthFailure = false
    try {
      const count = await fetchNotificationUnreadCount()
      if (seq === notificationUnreadRequestSeq && useAuthStore.getState().user?.id === userId) {
        set({ notificationUnreadCount: Math.max(0, count), notificationUnreadStatus: 'known' })
      }
    } catch (err) {
      // Feature flag off (404) or network: keep last known count quietly; forced revocation already invalidated stale in-flight responses.
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || isAuthRefreshUncertainError(err)) {
        skipTrailingForAuthFailure = true
      }
      if (
        (status === 404 || status === 401)
        && seq === notificationUnreadRequestSeq
        && useAuthStore.getState().user?.id === userId
      ) {
        set({ notificationUnreadCount: 0, notificationUnreadStatus: 'known' })
      }
    } finally {
      if (notificationUnreadInFlightScope === scope && seq === notificationUnreadRequestSeq) {
        notificationUnreadInFlightScope = null
      }
      if (skipTrailingForAuthFailure && notificationUnreadTrailingScope === scope) {
        notificationUnreadTrailingScope = null
      }
      if (notificationUnreadTrailingScope === scope && seq === notificationUnreadRequestSeq) {
        notificationUnreadTrailingScope = null
        const latestAuth = useAuthStore.getState()
        const latestScope = latestAuth.user
          ? (getAuthSessionScopeKey(latestAuth) ?? `user:${latestAuth.user.id}`)
          : null
        if (latestScope === scope) {
          void get().refreshNotificationUnread()
        }
      }
    }
  },

  beginSupportUnreadRequest: () => {
    supportUnreadRequestSeq += 1
    return supportUnreadRequestSeq
  },

  isSupportUnreadRequestStale: (requestToken) => requestToken < supportUnreadAppliedSeq,

  hasSupportUnreadDecreasedSince: (requestToken) => supportUnreadLastDecreaseSeq > requestToken,

  hasSupportUnreadNonIncreasingSince: (requestToken, channel) =>
    supportUnreadLastNonIncreasingSeq[channel] > requestToken,

  getSupportUnreadCommitVersion: () => supportUnreadCommitVersion,

  hasSupportUnreadDecreasedSinceCommitVersion: (commitVersion) =>
    supportUnreadLastDecreaseCommitVersion > commitVersion,

  hasSupportUnreadCommittedBelowSince: (requestToken, summary) => {
    if (requestToken < supportUnreadRecentCommitsOverflowSeq) return true
    return supportUnreadRecentCommits.some(
      (entry) => entry.seq > requestToken && hasAnySupportUnreadDecrease(summary, entry.summary),
    )
  },

  isSupportUnreadRefreshInFlight: (expectedSessionKey) => {
    const authState = useAuthStore.getState()
    if (!authState.user) return false
    const scope = getAuthSessionScopeKey(authState) ?? `user:${authState.user.id}`
    if (expectedSessionKey !== undefined && getAuthSessionScopeKey(authState) !== expectedSessionKey) {
      return false
    }
    const hasEffectiveInFlight =
      supportUnreadInFlightScope === scope && supportUnreadInFlightSeq >= supportUnreadAppliedSeq
    return hasEffectiveInFlight || supportUnreadTrailingScope === scope
  },

  syncSupportUnreadSummary: (summary, expectedSessionKey, requestToken) => {
    const authState = useAuthStore.getState()
    if (!authState.user) return
    if (getAuthSessionScopeKey(authState) !== expectedSessionKey) return
    if (requestToken !== undefined) {
      if (requestToken < supportUnreadAppliedSeq) return
      supportUnreadAppliedSeq = requestToken
    } else {
      supportUnreadRequestSeq += 1
      supportUnreadAppliedSeq = supportUnreadRequestSeq
    }
    const preSalesUnread = Math.max(0, summary.preSalesUnread ?? 0)
    const afterSalesUnread = Math.max(0, summary.afterSalesUnread ?? 0)
    const platformTicketUnread = Math.max(0, summary.platformTicketUnread ?? 0)
    const nextSummary: SupportUnreadSummary = {
      preSalesUnread,
      afterSalesUnread,
      platformTicketUnread,
      totalUnread: Math.max(0, summary.totalUnread ?? (preSalesUnread + afterSalesUnread + platformTicketUnread)),
    }
    recordSupportUnreadTransition(get().supportUnreadSummary, nextSummary, supportUnreadAppliedSeq)
    set({ supportUnreadSummary: nextSummary })
  },

  refreshSupportUnread: async () => {
    const authState = useAuthStore.getState()
    if (!authState.user) {
      supportUnreadRequestSeq++
      supportUnreadAppliedSeq = supportUnreadRequestSeq
      markAllSupportUnreadTransitionsAt(supportUnreadAppliedSeq)
      supportUnreadInFlightScope = null
      supportUnreadInFlightSeq = 0
      supportUnreadTrailingScope = null
      set((state) => ({
        supportUnreadSummary: EMPTY_SUPPORT_UNREAD,
        supportUnreadRefreshSettledVersion: state.supportUnreadRefreshSettledVersion + 1,
      }))
      return
    }
    const scope = getAuthSessionScopeKey(authState) ?? `user:${authState.user.id}`
    if (supportUnreadInFlightScope === scope) {
      supportUnreadTrailingScope = scope
      return
    }

    supportUnreadInFlightScope = scope
    const seq = ++supportUnreadRequestSeq
    supportUnreadInFlightSeq = seq
    const userId = authState.user.id
    let skipTrailingForAuthFailure = false
    try {
      const summary = await getSupportUnreadSummary()
      if (
        seq >= supportUnreadAppliedSeq
        && useAuthStore.getState().user?.id === userId
        && (getAuthSessionScopeKey(useAuthStore.getState()) ?? `user:${userId}`) === scope
      ) {
        supportUnreadAppliedSeq = seq
        const preSalesUnread = Math.max(0, summary.preSalesUnread ?? 0)
        const afterSalesUnread = Math.max(0, summary.afterSalesUnread ?? 0)
        const platformTicketUnread = Math.max(0, summary.platformTicketUnread ?? 0)
        const nextSummary: SupportUnreadSummary = {
          preSalesUnread,
          afterSalesUnread,
          platformTicketUnread,
          totalUnread: Math.max(0, summary.totalUnread ?? (preSalesUnread + afterSalesUnread + platformTicketUnread)),
        }
        recordSupportUnreadTransition(get().supportUnreadSummary, nextSummary, seq)
        set({ supportUnreadSummary: nextSummary })
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || isAuthRefreshUncertainError(err)) {
        skipTrailingForAuthFailure = true
      }
      if (
        (status === 401 || status === 403 || status === 404)
        && seq >= supportUnreadAppliedSeq
        && useAuthStore.getState().user?.id === userId
      ) {
        supportUnreadAppliedSeq = seq
        markAllSupportUnreadTransitionsAt(seq)
        set({ supportUnreadSummary: EMPTY_SUPPORT_UNREAD })
      }
    } finally {
      const shouldStartTrailing = !skipTrailingForAuthFailure && supportUnreadTrailingScope === scope
      if (supportUnreadInFlightScope === scope) {
        supportUnreadInFlightScope = null
        supportUnreadInFlightSeq = 0
      }
      if (skipTrailingForAuthFailure && supportUnreadTrailingScope === scope) {
        supportUnreadTrailingScope = null
      }
      if (shouldStartTrailing) {
        supportUnreadTrailingScope = null
        const latestAuth = useAuthStore.getState()
        const latestScope = latestAuth.user
          ? (getAuthSessionScopeKey(latestAuth) ?? `user:${latestAuth.user.id}`)
          : null
        if (latestScope === scope) {
          void get().refreshSupportUnread()
        } else {
          set((state) => ({
            supportUnreadRefreshSettledVersion: state.supportUnreadRefreshSettledVersion + 1,
          }))
        }
      } else {
        set((state) => ({
          supportUnreadRefreshSettledVersion: state.supportUnreadRefreshSettledVersion + 1,
        }))
      }
    }
  },

  invalidateMerchantSupportSummary: (opts) => {
    const clearSummary = opts?.clearSummary === true
    merchantSummaryAccessEpoch += 1
    merchantSummaryRequestSeq += 1
    merchantSummaryAppliedSeq = merchantSummaryRequestSeq
    merchantSummaryInFlight = null
    merchantSummaryTrailing = null
    if (clearSummary) {
      merchantSummaryConfirmedScope = null
      set({
        merchantSupportSummary: null,
        merchantSupportSummaryStatus: 'idle',
        merchantSupportSummaryScope: null,
        merchantSupportSummaryForbiddenScope: null,
        merchantSupportSummaryForbiddenReason: null,
        merchantSupportSummaryEpoch: merchantSummaryAccessEpoch,
      })
    } else {
      set({ merchantSupportSummaryEpoch: merchantSummaryAccessEpoch })
    }
  },

  getMerchantSupportForbiddenGen: () => merchantSummaryForbiddenGen,

  confirmMerchantSupportScope: async (scope, opts) => {
    const authState = useAuthStore.getState()
    if (!authState.user) return
    const currentSessionKey = getAuthSessionScopeKey(authState) ?? `user:${authState.user.id}`
    if (currentSessionKey !== scope.sessionKey) return

    const nextTenure = scope.dutyTenureKey ?? null
    const prevConfirmed = merchantSummaryConfirmedScope
    const storeScope = get().merchantSupportSummaryScope
    const storeStatus = get().merchantSupportSummaryStatus
    const forbiddenScope = get().merchantSupportSummaryForbiddenScope

    const isSameConfirmedScope = prevConfirmed !== null
      && prevConfirmed.sessionKey === scope.sessionKey
      && prevConfirmed.merchantId === scope.merchantId
      && (
        (nextTenure === null && prevConfirmed.dutyTenureKey === null)
        || (nextTenure !== null && prevConfirmed.dutyTenureKey === nextTenure)
      )
    const confirmedChanged = prevConfirmed !== null && !isSameConfirmedScope
    const cachedMismatched = storeScope !== null && (
      storeScope.sessionKey !== scope.sessionKey
      || (storeScope.merchantId !== null && storeScope.merchantId !== scope.merchantId)
      || (nextTenure !== null && storeScope.dutyTenureKey !== null && storeScope.dutyTenureKey !== nextTenure)
    )
    const forbiddenBelongsToDifferentScope = storeStatus === 'forbidden' && (
      forbiddenScope === null
      || forbiddenScope.sessionKey !== scope.sessionKey
      || (forbiddenScope.merchantId !== null && forbiddenScope.merchantId !== scope.merchantId)
      || (nextTenure !== null && forbiddenScope.dutyTenureKey !== null && forbiddenScope.dutyTenureKey !== nextTenure)
    )
    // P1-01: same-scope recovery requires BOTH a foreground `/self` AND that `/self` started
    // AFTER the exact current `forbidden` verdict was already observed (`startedWithForbiddenGen === merchantSummaryForbiddenGen`).
    // A foreground `/self` started BEFORE summary 403 committed has `startedWithForbiddenGen = null`
    // (or an older gen) and MUST NOT swallow the newly confirmed 403!
    const canRecoverSameScopeForbidden = storeStatus === 'forbidden'
      && !forbiddenBelongsToDifferentScope
      && opts?.allowSameScopeRecovery === true
      && opts.startedWithForbiddenGen !== undefined
      && opts.startedWithForbiddenGen !== null
      && opts.startedWithForbiddenGen === merchantSummaryForbiddenGen

    if (confirmedChanged || cachedMismatched || forbiddenBelongsToDifferentScope || canRecoverSameScopeForbidden) {
      merchantSummaryAccessEpoch += 1
      merchantSummaryRequestSeq += 1
      merchantSummaryAppliedSeq = merchantSummaryRequestSeq
      merchantSummaryInFlight = null
      merchantSummaryTrailing = null
      merchantSummaryConfirmedScope = {
        sessionKey: scope.sessionKey,
        merchantId: scope.merchantId,
        dutyTenureKey: nextTenure,
        confirmedSeq: merchantSummaryRequestSeq,
      }
      set({
        merchantSupportSummary: null,
        merchantSupportSummaryStatus: 'loading',
        merchantSupportSummaryScope: null,
        merchantSupportSummaryForbiddenScope: null,
        merchantSupportSummaryForbiddenReason: null,
        merchantSupportSummaryEpoch: merchantSummaryAccessEpoch,
      })
      await get().refreshMerchantSupportSummary({
        force: true,
        expectedScope: {
          sessionKey: scope.sessionKey,
          merchantId: scope.merchantId,
          dutyTenureKey: nextTenure,
        },
      })
      return
    }

    // F2: if current exact scope is already confirmed forbidden (and this is not a newer
    // foreground recovery or a tenure transition), never clear forbidden or bump confirmedSeq.
    if (storeStatus === 'forbidden') {
      return
    }

    // F2: Do NOT bump `confirmedSeq` when `/self` confirms the EXACT SAME `(sessionKey, merchantId, dutyTenureKey)`.
    // Only an actual scope transition (handled above) invalidates older in-flight summary 403s;
    // a concurrent same-tenure `/self` success MUST NOT swallow a live 403 for the active tenure!
    if (!isSameConfirmedScope) {
      merchantSummaryConfirmedScope = {
        sessionKey: scope.sessionKey,
        merchantId: scope.merchantId,
        dutyTenureKey: nextTenure,
        confirmedSeq: 0,
      }
    }

    if (
      storeStatus === 'ready'
      && storeScope?.sessionKey === scope.sessionKey
      && (storeScope.merchantId === null || storeScope.merchantId === scope.merchantId)
      && (nextTenure === null || storeScope.dutyTenureKey === null || storeScope.dutyTenureKey === nextTenure)
    ) {
      if (storeScope.merchantId !== scope.merchantId || storeScope.dutyTenureKey !== nextTenure) {
        const currentSummary = get().merchantSupportSummary
        set({
          merchantSupportSummaryScope: {
            sessionKey: scope.sessionKey,
            merchantId: scope.merchantId,
            dutyTenureKey: nextTenure,
          },
          merchantSupportSummary: currentSummary
            ? {
                ...currentSummary,
                merchantId: scope.merchantId,
                ...(nextTenure !== null ? { dutyTenureKey: nextTenure } : {}),
              }
            : null,
        })
      }
      return
    }

    if (
      merchantSummaryInFlight
      && merchantSummaryInFlight.epoch === merchantSummaryAccessEpoch
      && merchantSummaryInFlight.sessionKey === scope.sessionKey
    ) {
      await merchantSummaryInFlight.promise
      return
    }

    await get().refreshMerchantSupportSummary({
      expectedScope: {
        sessionKey: scope.sessionKey,
        merchantId: scope.merchantId,
        dutyTenureKey: nextTenure,
      },
    })
  },

  refreshMerchantSupportSummary: async (opts) => {
    const authState = useAuthStore.getState()
    if (!authState.user || (!hasMerchantSupportEntry(authState.user) && !opts?.expectedScope)) {
      const nextEpoch = resetMerchantSummaryModuleState()
      set({
        merchantSupportSummary: null,
        merchantSupportSummaryStatus: 'idle',
        merchantSupportSummaryScope: null,
        merchantSupportSummaryForbiddenScope: null,
        merchantSupportSummaryForbiddenReason: null,
        merchantSupportSummaryEpoch: nextEpoch,
      })
      return
    }

    const scope = getAuthSessionScopeKey(authState) ?? `user:${authState.user.id}`
    if (opts?.expectedScope && opts.expectedScope.sessionKey !== scope) return

    const force = opts?.force === true
    const dispatchSeq = opts?.dispatchSeq ?? 0
    const currentEpoch = merchantSummaryAccessEpoch

    if (
      merchantSummaryInFlight
      && merchantSummaryInFlight.epoch === currentEpoch
      && merchantSummaryInFlight.sessionKey === scope
    ) {
      if (force || (dispatchSeq > 0 && dispatchSeq > merchantSummaryInFlight.dispatchSeq)) {
        const prevTrailing = merchantSummaryTrailing
        const nextDispatchSeq = Math.max(
          dispatchSeq,
          prevTrailing && prevTrailing.epoch === currentEpoch && prevTrailing.sessionKey === scope
            ? prevTrailing.dispatchSeq
            : 0,
        )
        merchantSummaryTrailing = {
          epoch: currentEpoch,
          sessionKey: scope,
          dispatchSeq: nextDispatchSeq,
          force: force || Boolean(prevTrailing?.force),
          expectedScope: opts?.expectedScope ?? prevTrailing?.expectedScope,
        }
      }
      await merchantSummaryInFlight.promise
      return
    }

    const seq = ++merchantSummaryRequestSeq
    const userId = authState.user.id
    if (get().merchantSupportSummaryStatus === 'idle') {
      set({ merchantSupportSummaryStatus: 'loading', merchantSupportSummaryEpoch: currentEpoch })
    }

    let skipTrailingForAuthFailure = false
    let mismatchNeedsRefresh = false

    const inFlightPromise = (async () => {
      try {
        const raw = await getMerchantUnreadSummary()
        const latestAuth = useAuthStore.getState()
        const latestScope = latestAuth.user
          ? (getAuthSessionScopeKey(latestAuth) ?? `user:${latestAuth.user.id}`)
          : null
        if (
          currentEpoch !== merchantSummaryAccessEpoch
          || seq < merchantSummaryAppliedSeq
          || latestAuth.user?.id !== userId
          || latestScope !== scope
        ) {
          return
        }

        const serverMerchantId = typeof raw.merchantId === 'number' ? raw.merchantId : null
        const serverTenureKey = typeof raw.dutyTenureKey === 'string' && raw.dutyTenureKey.length > 0
          ? raw.dutyTenureKey
          : null
        const confirmed = merchantSummaryConfirmedScope && merchantSummaryConfirmedScope.sessionKey === scope
          ? merchantSummaryConfirmedScope
          : null

        if (confirmed && seq < confirmed.confirmedSeq) {
          const shopMismatch = serverMerchantId !== null && serverMerchantId !== confirmed.merchantId
          const tenureMismatch = serverTenureKey !== null
            && confirmed.dutyTenureKey !== null
            && serverTenureKey !== confirmed.dutyTenureKey
          if (shopMismatch || tenureMismatch) {
            mismatchNeedsRefresh = true
            return
          }
        }

        const effectiveMerchantId = serverMerchantId ?? confirmed?.merchantId ?? opts?.expectedScope?.merchantId ?? null
        const effectiveTenureKey = serverTenureKey ?? confirmed?.dutyTenureKey ?? opts?.expectedScope?.dutyTenureKey ?? null

        if (serverMerchantId !== null && serverTenureKey !== null) {
          if (
            !confirmed
            || (seq > confirmed.confirmedSeq
              && (confirmed.merchantId !== serverMerchantId || confirmed.dutyTenureKey !== serverTenureKey))
          ) {
            merchantSummaryConfirmedScope = {
              sessionKey: scope,
              merchantId: serverMerchantId,
              dutyTenureKey: serverTenureKey,
              confirmedSeq: seq,
            }
          }
        }

        const preSalesUnread = Math.max(0, raw.preSalesUnread ?? 0)
        const afterSalesUnread = Math.max(0, raw.afterSalesUnread ?? 0)
        const totalUnread = Math.max(0, raw.totalUnread ?? (preSalesUnread + afterSalesUnread))
        const preSalesWaitingHuman = Math.max(0, raw.preSalesWaitingHuman ?? 0)
        const afterSalesWaitingHuman = Math.max(0, raw.afterSalesWaitingHuman ?? 0)
        const totalWaitingHuman = Math.max(
          0,
          raw.totalWaitingHuman ?? (preSalesWaitingHuman + afterSalesWaitingHuman),
        )

        merchantSummaryAppliedSeq = seq
        set({
          merchantSupportSummary: {
            ...(effectiveMerchantId !== null ? { merchantId: effectiveMerchantId } : {}),
            ...(effectiveTenureKey !== null ? { dutyTenureKey: effectiveTenureKey } : {}),
            preSalesUnread,
            afterSalesUnread,
            totalUnread,
            preSalesWaitingHuman,
            afterSalesWaitingHuman,
            totalWaitingHuman,
          },
          merchantSupportSummaryStatus: 'ready',
          merchantSupportSummaryScope: {
            sessionKey: scope,
            merchantId: effectiveMerchantId,
            dutyTenureKey: effectiveTenureKey,
          },
          merchantSupportSummaryForbiddenScope: null,
          merchantSupportSummaryForbiddenReason: null,
          merchantSupportSummaryEpoch: currentEpoch,
        })
      } catch (err) {
        const status = (err as { response?: { status?: number } })?.response?.status
        if (status === 401 || isAuthRefreshUncertainError(err)) {
          skipTrailingForAuthFailure = true
        }
        const latestAuth = useAuthStore.getState()
        const latestScope = latestAuth.user
          ? (getAuthSessionScopeKey(latestAuth) ?? `user:${latestAuth.user.id}`)
          : null
        if (
          currentEpoch !== merchantSummaryAccessEpoch
          || seq < merchantSummaryAppliedSeq
          || latestAuth.user?.id !== userId
          || latestScope !== scope
        ) {
          return
        }
        if (status === 401 || status === 403 || status === 404) {
          const confirmed = merchantSummaryConfirmedScope && merchantSummaryConfirmedScope.sessionKey === scope
            ? merchantSummaryConfirmedScope
            : null
          if (status !== 401 && confirmed && seq < confirmed.confirmedSeq) {
            // Stale 403/404 started before `/self` confirmed live membership (e.g. re-hire race):
            // never clobber the newly confirmed scope; re-fetch under the confirmed tenure instead.
            mismatchNeedsRefresh = true
            return
          }
          const rawErrMessage = (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message
          const forbiddenReason = typeof rawErrMessage === 'string' && rawErrMessage.trim()
            ? rawErrMessage.trim()
            : '无法进入店铺工作台'
          merchantSummaryAppliedSeq = seq
          merchantSummaryForbiddenGen += 1
          set({
            merchantSupportSummary: null,
            merchantSupportSummaryStatus: 'forbidden',
            merchantSupportSummaryScope: null,
            merchantSupportSummaryForbiddenScope: {
              sessionKey: scope,
              merchantId: confirmed?.merchantId ?? opts?.expectedScope?.merchantId ?? null,
              dutyTenureKey: confirmed?.dutyTenureKey ?? opts?.expectedScope?.dutyTenureKey ?? null,
            },
            merchantSupportSummaryForbiddenReason: forbiddenReason,
            merchantSupportSummaryEpoch: currentEpoch,
          })
        } else if (
          get().merchantSupportSummaryStatus !== 'ready'
          && get().merchantSupportSummaryStatus !== 'forbidden'
        ) {
          set({
            merchantSupportSummaryStatus: 'error',
            merchantSupportSummaryEpoch: currentEpoch,
          })
        }
      } finally {
        if (merchantSummaryInFlight?.seq === seq) {
          merchantSummaryInFlight = null
        }
        const trailing = merchantSummaryTrailing
        const shouldRunTrailing = !skipTrailingForAuthFailure && (
          mismatchNeedsRefresh
          || (trailing !== null && trailing.epoch === currentEpoch && trailing.sessionKey === scope)
        )
        if (trailing && trailing.epoch === currentEpoch && trailing.sessionKey === scope) {
          merchantSummaryTrailing = null
        }
        if (shouldRunTrailing && currentEpoch === merchantSummaryAccessEpoch) {
          const latestAuth = useAuthStore.getState()
          const latestScope = latestAuth.user
            ? (getAuthSessionScopeKey(latestAuth) ?? `user:${latestAuth.user.id}`)
            : null
          if (latestScope === scope) {
            void get().refreshMerchantSupportSummary({
              dispatchSeq: trailing?.dispatchSeq,
              force: mismatchNeedsRefresh ? true : trailing?.force,
              expectedScope: trailing?.expectedScope ?? opts?.expectedScope,
            })
          }
        }
      }
    })()

    merchantSummaryInFlight = {
      epoch: currentEpoch,
      sessionKey: scope,
      seq,
      dispatchSeq,
      promise: inFlightPromise,
    }
    await inFlightPromise
  },
}))

useAuthStore.subscribe((authState) => {
  const nextAuthUserId = authState.user?.id ?? null
  const nextAuthSessionId = getCurrentSessionId(authState)
  const nextAuthSessionScopeKey = getAuthSessionScopeKey(authState)
  const nextMerchantEntrySignature = buildMerchantEntrySignature(authState.user)
  const sameIdentity = previousAuthEpoch === authState.authEpoch
    && previousAuthUserId === nextAuthUserId
    && previousAuthSessionId === nextAuthSessionId
    && previousAuthSessionScopeKey === nextAuthSessionScopeKey

  if (sameIdentity) {
    if (previousMerchantEntrySignature !== nextMerchantEntrySignature) {
      previousMerchantEntrySignature = nextMerchantEntrySignature
      const nextEpoch = resetMerchantSummaryModuleState()
      useAppStore.setState({
        merchantSupportSummary: null,
        merchantSupportSummaryStatus: 'idle',
        merchantSupportSummaryScope: null,
        merchantSupportSummaryForbiddenScope: null,
        merchantSupportSummaryForbiddenReason: null,
        merchantSupportSummaryEpoch: nextEpoch,
      })
    }
    return
  }

  previousAuthUserId = nextAuthUserId
  previousAuthSessionId = nextAuthSessionId
  previousAuthEpoch = authState.authEpoch
  previousAuthSessionScopeKey = nextAuthSessionScopeKey
  previousMerchantEntrySignature = nextMerchantEntrySignature
  orderAttentionRequestSeq++
  orderAttentionTrailing = false
  orderAttentionLastFetchAt = 0
  notificationUnreadRequestSeq++
  notificationUnreadInFlightScope = null
  notificationUnreadTrailingScope = null
  supportUnreadRequestSeq++
  supportUnreadAppliedSeq = supportUnreadRequestSeq
  markAllSupportUnreadTransitionsAt(supportUnreadAppliedSeq)
  supportUnreadInFlightScope = null
  supportUnreadInFlightSeq = 0
  supportUnreadTrailingScope = null
  const nextMerchantSummaryEpoch = resetMerchantSummaryModuleState()
  useAppStore.setState((state) => ({
    orderAttentionCount: authState.user ? -1 : 0,
    notificationUnreadCount: 0,
    notificationUnreadStatus: 'unknown',
    notificationStreamState: 'disabled',
    supportUnreadSummary: EMPTY_SUPPORT_UNREAD,
    supportUnreadRefreshSettledVersion: state.supportUnreadRefreshSettledVersion + 1,
    merchantSupportSummary: null,
    merchantSupportSummaryStatus: 'idle',
    merchantSupportSummaryScope: null,
    merchantSupportSummaryForbiddenScope: null,
    merchantSupportSummaryForbiddenReason: null,
    merchantSupportSummaryEpoch: nextMerchantSummaryEpoch,
    pointsHistoryOpen: authState.user ? state.pointsHistoryOpen : false,
    checkinModalOpen: false,
    activeNavbarPopover: null,
    panelNavScope: null,
    panelNavOwnerId: null,
    panelNavAvailable: false,
    panelNavDrawerOpen: false,
    panelNavDrawerSource: 'inline',
    panelNavHasPending: false,
    panelNavLabel: '',
    panelNavPendingFocus: null,
    adminNavAvailable: false,
    adminNavDrawerOpen: false,
    adminNavDrawerSource: 'inline',
    adminNavHasPending: false,
    toasts: [],
    feedbackQueue: [],
    islandNotice: null,
    islandQueue: [],
  }))
})

/**
 * SPEC-CATALOG-VIS-001 §3.5：把「清空 registry 快照」注册给 authStore。
 *
 * 身份切换（登录前重置、退出、跨标签失效）发生在 authStore 内部；它不能
 * 静态 import 本模块（本模块已静态依赖它），动态 import 又来不及在同步流程里
 * 生效。注册式回调让清理在切换入口里**同步**执行。
 *
 * 注册在模块末尾，此时 useAppStore 已定义。
 */
registerIdentityScopedMetadataCleanup(() => {
  // 递增序号以作废所有在途 registry 与未读汇总请求：它们返回时代际不匹配，
  // 不会被写回页面状态（P0-15 / SPEC-CATALOG-VIS-001 §3.5）。
  registryRequestSeq += 1
  supportUnreadRequestSeq += 1
  supportUnreadAppliedSeq = supportUnreadRequestSeq
  supportUnreadRecentCommits.length = 0
  supportUnreadRecentCommitsOverflowSeq = 0
  supportUnreadInFlightScope = null
  supportUnreadInFlightSeq = 0
  supportUnreadTrailingScope = null
  const nextMerchantSummaryEpoch = resetMerchantSummaryModuleState()
  useAppStore.setState((state) => ({
    registry: null,
    registryStatus: 'idle',
    supportUnreadSummary: EMPTY_SUPPORT_UNREAD,
    supportUnreadRefreshSettledVersion: state.supportUnreadRefreshSettledVersion + 1,
    merchantSupportSummary: null,
    merchantSupportSummaryStatus: 'idle',
    merchantSupportSummaryScope: null,
    merchantSupportSummaryForbiddenScope: null,
    merchantSupportSummaryForbiddenReason: null,
    merchantSupportSummaryEpoch: nextMerchantSummaryEpoch,
  }))
})
