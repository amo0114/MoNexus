import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NotificationsPage from './NotificationsPage'
import type { Notification } from '../types/notification'

const mocks = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markAsRead: vi.fn(),
  markAllAsRead: vi.fn(),
  showToast: vi.fn(),
  refreshNotificationUnread: vi.fn(),
  invalidationHandlers: new Map<string, () => void>(),
}))

vi.mock('../api/notifications', () => ({
  getNotifications: (...args: unknown[]) => mocks.getNotifications(...args),
  markAsRead: (...args: unknown[]) => mocks.markAsRead(...args),
  markAllAsRead: (...args: unknown[]) => mocks.markAllAsRead(...args),
}))

vi.mock('../stores/appStore', () => ({
  useAppStore: (selector: (s: {
    showToast: typeof mocks.showToast
    refreshNotificationUnread: typeof mocks.refreshNotificationUnread
  }) => unknown) => selector({
    showToast: mocks.showToast,
    refreshNotificationUnread: mocks.refreshNotificationUnread,
  }),
}))

vi.mock('../hooks/useNotificationInvalidation', () => ({
  useNotificationInvalidation: (channel: string, cb: () => void) => {
    mocks.invalidationHandlers.set(channel, cb)
  },
}))

vi.mock('../realtime/readSyncBroadcast', () => ({
  broadcastReadInvalidation: vi.fn(),
}))

function makeNotification(id: number, title: string): Notification {
  return {
    id,
    category: 'system',
    eventType: 'system.announcement',
    title,
    body: `${title} 详情`,
    deeplink: '/orders',
    status: 'unread',
    createdAt: '2026-06-01T01:00:00.000Z',
    readAt: null,
    meta: {},
  } as Notification
}

describe('NotificationsPage loading, error and append recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.invalidationHandlers.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it('shows retryable ErrorState when initial fetch fails and recovers on retry', async () => {
    mocks.getNotifications
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        notifications: [makeNotification(1, '系统通知 1')],
        nextCursor: null,
        hasMore: false,
      })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByTestId('notifications-error')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await screen.findByTestId('notification-item-1')
    expect(screen.queryByTestId('notifications-error')).not.toBeInTheDocument()
  })

  it('preserves existing notifications and renders inline retry when loading more fails', async () => {
    mocks.getNotifications
      .mockResolvedValueOnce({
        notifications: [makeNotification(1, '第一页通知')],
        nextCursor: 1,
        hasMore: true,
      })
      .mockRejectedValueOnce(new Error('502'))
      .mockResolvedValueOnce({
        notifications: [makeNotification(2, '第二页通知')],
        nextCursor: null,
        hasMore: false,
      })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByTestId('notification-item-1')
    fireEvent.click(screen.getByTestId('notifications-load-more'))

    await screen.findByTestId('notifications-append-error')
    expect(screen.getByTestId('notification-item-1')).toBeInTheDocument()
    expect(screen.getByTestId('notifications-load-more')).toHaveTextContent('重试加载更多')

    fireEvent.click(screen.getByTestId('notifications-load-more'))
    await screen.findByTestId('notification-item-2')
    expect(screen.getByTestId('notification-item-1')).toBeInTheDocument()
    expect(screen.queryByTestId('notifications-append-error')).not.toBeInTheDocument()
  })

  it('renders disabled product state instead of error when notifications endpoint returns 404', async () => {
    mocks.getNotifications.mockRejectedValueOnce({ response: { status: 404 } })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByText('消息通知暂未开启')
    expect(screen.getByTestId('ui-spot-icon-empty-notifications')).toBeInTheDocument()
    expect(screen.queryByTestId('notifications-error')).not.toBeInTheDocument()
  })

  it('preserves newer realtime notifications when an earlier foreground page-1 fetch settles after filter switch', async () => {
    let resolveOrderFirstPage!: (value: unknown) => void
    mocks.getNotifications
      // Initial 'all' fetch
      .mockResolvedValueOnce({ notifications: [makeNotification(10, '初始消息')], nextCursor: null, hasMore: false })
      // Foreground 'order' fetch (slow)
      .mockReturnValueOnce(new Promise((resolve) => { resolveOrderFirstPage = resolve }))
      // Realtime background refresh for 'order' (fast, has newer notification 2)
      .mockResolvedValueOnce({ notifications: [makeNotification(2, '实时新消息')], nextCursor: null, hasMore: false })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByTestId('notification-item-10')
    fireEvent.click(screen.getByTestId('notifications-tab-order'))

    // Realtime invalidation fires and resolves before the earlier foreground request
    await act(async () => {
      await mocks.invalidationHandlers.get('notifications')?.()
    })

    // Now the older foreground page-1 response arrives with only notification 1
    await act(async () => {
      resolveOrderFirstPage({ notifications: [makeNotification(1, '较旧首屏消息')], nextCursor: null, hasMore: false })
    })

    expect(await screen.findByTestId('notification-item-2')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-1')).toBeInTheDocument()
  })

  it('keeps newer realtime notifications visible when an earlier foreground page-1 fetch fails', async () => {
    let rejectOrderFirstPage!: (reason?: unknown) => void
    mocks.getNotifications
      .mockResolvedValueOnce({ notifications: [makeNotification(10, '初始消息')], nextCursor: null, hasMore: false })
      .mockReturnValueOnce(new Promise((_, reject) => { rejectOrderFirstPage = reject }))
      .mockResolvedValueOnce({ notifications: [makeNotification(2, '实时新消息')], nextCursor: null, hasMore: false })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByTestId('notification-item-10')
    fireEvent.click(screen.getByTestId('notifications-tab-order'))

    await act(async () => {
      await mocks.invalidationHandlers.get('notifications')?.()
    })
    expect(await screen.findByTestId('notification-item-2')).toBeInTheDocument()

    await act(async () => {
      rejectOrderFirstPage(new Error('500'))
    })

    expect(screen.getByTestId('notification-item-2')).toBeInTheDocument()
    expect(screen.queryByTestId('notifications-error')).not.toBeInTheDocument()
  })

  it('adopts realtime pagination cursor when realtime wins after filter switch so 加载更多 still loads history', async () => {
    let rejectOrderFirstPage!: (reason?: unknown) => void
    mocks.getNotifications
      .mockResolvedValueOnce({ notifications: [makeNotification(10, '初始消息')], nextCursor: null, hasMore: false })
      .mockReturnValueOnce(new Promise((_, reject) => { rejectOrderFirstPage = reject }))
      .mockResolvedValueOnce({
        notifications: [makeNotification(20, '实时第一页消息')],
        nextCursor: 21,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        notifications: [makeNotification(21, '历史第二页消息')],
        nextCursor: null,
        hasMore: false,
      })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    await screen.findByTestId('notification-item-10')
    fireEvent.click(screen.getByTestId('notifications-tab-order'))

    await act(async () => {
      await mocks.invalidationHandlers.get('notifications')?.()
    })
    expect(await screen.findByTestId('notification-item-20')).toBeInTheDocument()

    await act(async () => {
      rejectOrderFirstPage({ response: { status: 503 } })
    })

    // Realtime pagination boundary is preserved -> "加载更多" is visible and loads cursor=21
    const loadMoreBtn = screen.getByTestId('notifications-load-more')
    expect(loadMoreBtn).toBeInTheDocument()
    fireEvent.click(loadMoreBtn)

    expect(await screen.findByTestId('notification-item-21')).toBeInTheDocument()
    expect(mocks.getNotifications).toHaveBeenLastCalledWith({
      limit: 20,
      cursor: 21,
      category: 'order',
    })
  })

  it('Multi-CS P1 (R2-P1-02): purges cached support notifications immediately on notifications.cs_access, discards late append/background responses, and preserves merge for ordinary notifications', async () => {
    const makeSupportNotif = (id: number, title: string): Notification => ({
      ...makeNotification(id, title),
      category: 'support',
      eventType: 'support.conversation_created_merchant',
      deeplink: '/merchant-support?ticket=T-REVOKED-1',
    })
    let resolveLateAppend!: (v: unknown) => void
    mocks.getNotifications
      .mockResolvedValueOnce({
        notifications: [makeSupportNotif(1, '待认领售后通知'), makeNotification(2, '普通系统通知')],
        nextCursor: 2,
        hasMore: true,
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolveLateAppend = resolve }))
      .mockResolvedValueOnce({
        notifications: [makeNotification(2, '普通系统通知')],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        notifications: [makeNotification(3, '新订单通知')],
        nextCursor: null,
        hasMore: false,
      })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('notification-item-1')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-2')).toBeInTheDocument()

    // Start a load-more request that will arrive AFTER CS access revocation
    fireEvent.click(screen.getByTestId('notifications-load-more'))

    // Colleague claims conversation / owner disables shared-read -> notifications.cs_access fires
    await act(async () => {
      await mocks.invalidationHandlers.get('notifications.cs_access')?.()
    })

    // Revoked support notification #1 MUST NOT survive via mergeNotificationFirstPage
    expect(screen.queryByTestId('notification-item-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('notification-item-2')).toBeInTheDocument()
    expect(mocks.refreshNotificationUnread).toHaveBeenCalled()

    // Late page-2 append resolving with another revoked support notification MUST be discarded
    await act(async () => {
      resolveLateAppend({
        notifications: [makeSupportNotif(99, '迟到第二页失权通知')],
        nextCursor: null,
        hasMore: false,
      })
    })
    expect(screen.queryByTestId('notification-item-99')).not.toBeInTheDocument()

    // Ordinary `notifications` event still uses mergeNotificationFirstPage preserving existing item #2
    await act(async () => {
      await mocks.invalidationHandlers.get('notifications')?.()
    })
    expect(await screen.findByTestId('notification-item-3')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-2')).toBeInTheDocument()
  })

  it('P2-01: terminates loading and surfaces retryable error state when authoritative cs_access refresh supersedes initial load and fails', async () => {
    let resolveInitial!: (value: unknown) => void
    mocks.getNotifications
      .mockReturnValueOnce(new Promise((r) => { resolveInitial = r }))
      .mockRejectedValueOnce(new Error('upstream unavailable'))

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)

    await act(async () => {
      await mocks.invalidationHandlers.get('notifications.cs_access')?.()
    })

    // Must NOT stay in permanent loading skeleton; retryable failure state must appear
    expect(await screen.findByText('消息加载失败')).toBeInTheDocument()
    expect(screen.getByTestId('admin-error-retry')).toBeInTheDocument()
    expect(mocks.refreshNotificationUnread).toHaveBeenCalledWith({ force: true })

    // Late resolution of superseded initial load MUST be ignored
    await act(async () => {
      resolveInitial({
        notifications: [{
          ...makeNotification(555, '迟到首次加载失权通知'),
          category: 'support',
          eventType: 'support.conversation_created_merchant',
        }],
        nextCursor: null,
        hasMore: false,
      })
    })
    expect(screen.queryByTestId('notification-item-555')).not.toBeInTheDocument()
  })

  it('R2-Race1: terminates loading and surfaces retryable error when ordinary notifications refresh fails after cs_access superseded initial load', async () => {
    const pending: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = []
    mocks.getNotifications.mockImplementation(
      () => new Promise((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    )

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    await act(async () => {
      void mocks.invalidationHandlers.get('notifications.cs_access')?.()
    })
    await act(async () => {
      void mocks.invalidationHandlers.get('notifications')?.()
    })
    expect(pending).toHaveLength(3)

    await act(async () => {
      pending[0].resolve({ notifications: [], nextCursor: null, hasMore: false })
      pending[1].resolve({ notifications: [makeNotification(200, '中间通知')], nextCursor: null, hasMore: false })
      pending[2].reject(new Error('network down'))
    })

    expect(screen.queryByRole('status', { name: '加载中' })).not.toBeInTheDocument()
    expect(await screen.findByTestId('notifications-error')).toBeInTheDocument()
  })

  it('R2-Race2: discards late pre-revocation initial load with support notifications when all.visible fires while initial load is still in flight on filter=all', async () => {
    const pending: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = []
    mocks.getNotifications.mockImplementation(
      () => new Promise((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    )

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    await act(async () => {
      void mocks.invalidationHandlers.get('all.visible')?.()
    })
    expect(pending).toHaveLength(2)

    await act(async () => {
      pending[1].resolve({ notifications: [], nextCursor: null, hasMore: false })
    })
    await act(async () => {
      pending[0].resolve({
        notifications: [{
          ...makeNotification(555, '迟到失权客服通知'),
          category: 'support',
          eventType: 'support.conversation_created_merchant',
        }],
        nextCursor: null,
        hasMore: false,
      })
    })

    expect(screen.queryByTestId('notification-item-555')).not.toBeInTheDocument()
    expect(mocks.refreshNotificationUnread).toHaveBeenCalledWith({ force: true })
  })
})
