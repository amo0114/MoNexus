import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import NotificationsPage from './NotificationsPage'
import { getInvalidationScheduler } from '../realtime/runtime'
import type { Notification } from '../types'

const mocks = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markAsRead: vi.fn().mockResolvedValue({ id: 1, status: 'read' }),
  markAllAsRead: vi.fn().mockResolvedValue({ updated: 0 }),
  showToast: vi.fn(),
  refreshNotificationUnread: vi.fn().mockResolvedValue(undefined),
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

describe('NotificationsPage real-InvalidationScheduler CS access races', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('terminates loading and surfaces retryable error through real scheduler when ordinary notifications fails after cs_access supersedes initial load', async () => {
    const scheduler = getInvalidationScheduler()
    const pending: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = []
    mocks.getNotifications.mockImplementation(
      () => new Promise((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    )

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    await act(async () => {
      scheduler.publishNow('notifications.cs_access')
    })
    await act(async () => {
      scheduler.publishNow('notifications')
    })
    expect(pending).toHaveLength(3)

    await act(async () => {
      pending[0].resolve({ notifications: [], nextCursor: null, hasMore: false })
      pending[1].resolve({ notifications: [makeNotification(200, 'current')], nextCursor: null, hasMore: false })
      pending[2].reject(new Error('network down'))
    })

    expect(screen.queryByRole('status', { name: '加载中' })).not.toBeInTheDocument()
    expect(await screen.findByTestId('notifications-error')).toBeInTheDocument()
  })

  it('prevents stale pre-revocation support rows from returning through real scheduler when all.visible fires before initial load settles on filter=all', async () => {
    const scheduler = getInvalidationScheduler()
    const pending: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = []
    mocks.getNotifications.mockImplementation(
      () => new Promise((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    )

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    await act(async () => {
      scheduler.publishNow('all.visible')
    })
    expect(pending).toHaveLength(2)

    await act(async () => {
      pending[1].resolve({ notifications: [], nextCursor: null, hasMore: false })
    })
    await act(async () => {
      pending[0].resolve({
        notifications: [{
          ...makeNotification(555, 'lost-authorization'),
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

  it('preserves non-support page-2 history and cursor on all.visible foreground resume while still pruning revoked support rows', async () => {
    const scheduler = getInvalidationScheduler()
    const firstPage = {
      notifications: [
        {
          ...makeNotification(301, '已失权客服消息'),
          category: 'support' as const,
          eventType: 'support.conversation_created_merchant',
        },
        makeNotification(201, 'first'),
      ],
      nextCursor: 201,
      hasMore: true,
    }
    const secondPage = {
      notifications: [makeNotification(200, 'older-system')],
      nextCursor: 200,
      hasMore: true,
    }
    const resumedFirstPage = {
      notifications: [makeNotification(201, 'first')],
      nextCursor: 201,
      hasMore: true,
    }
    const thirdPage = {
      notifications: [makeNotification(199, 'page-3-system')],
      nextCursor: null,
      hasMore: false,
    }
    mocks.getNotifications
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage)
      .mockResolvedValueOnce(resumedFirstPage)
      .mockResolvedValueOnce(thirdPage)

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    expect(await screen.findByTestId('notification-item-301')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('notifications-load-more'))
    expect(await screen.findByTestId('notification-item-200')).toBeInTheDocument()

    await act(async () => {
      scheduler.publishNow('all.visible')
    })

    // Revoked support row 301 is pruned, while non-support page-2 item 200 and cursor=200 stay intact!
    expect(screen.queryByTestId('notification-item-301')).not.toBeInTheDocument()
    expect(screen.getByTestId('notification-item-201')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-200')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('notifications-load-more'))
    expect(await screen.findByTestId('notification-item-199')).toBeInTheDocument()
    expect(mocks.getNotifications).toHaveBeenLastCalledWith({
      limit: 20,
      cursor: 200,
      category: undefined,
    })
  })

  it('R4: keeps still-authorized page-2 support notification reachable via 加载更多 after all.visible resume while preserving non-support history and deduplicating by id', async () => {
    const scheduler = getInvalidationScheduler()
    const first = {
      notifications: Array.from({ length: 20 }, (_, i) => makeNotification(120 - i, `first-${i}`)),
      nextCursor: 101,
      hasMore: true,
    }
    const second = {
      notifications: [
        {
          ...makeNotification(100, 'still-authorized-requester-reply'),
          category: 'support' as const,
          eventType: 'support.replied_requester',
        },
        makeNotification(99, 'other-system'),
      ],
      nextCursor: null,
      hasMore: false,
    }
    mocks.getNotifications.mockImplementation(async ({ cursor }: { cursor?: number } = {}) => (
      cursor === 101 ? second : first
    ))

    render(<MemoryRouter><NotificationsPage /></MemoryRouter>)
    fireEvent.click(await screen.findByTestId('notifications-load-more'))
    expect(await screen.findByTestId('notification-item-100')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-99')).toBeInTheDocument()

    await act(async () => {
      scheduler.publishNow('all.visible')
    })

    // Non-support page-2 item 99 stays visible AND 加载更多 is restored to fresh page-1 cursor 101
    expect(screen.getByTestId('notification-item-99')).toBeInTheDocument()
    const more = screen.getByTestId('notifications-load-more')
    fireEvent.click(more)
    expect(await screen.findByTestId('notification-item-100')).toBeInTheDocument()
    expect(screen.getAllByTestId('notification-item-99')).toHaveLength(1)
  })

  it('R5-P1: preserves descending id order for same-order cross-category notifications after cursor rewind so latest support reply remains primary card and navigates to /support/T88', async () => {
    const scheduler = getInvalidationScheduler()
    const first = {
      notifications: Array.from({ length: 20 }, (_, i) => makeNotification(120 - i, `first-${i}`)),
      nextCursor: 101,
      hasMore: true,
    }
    const second = {
      notifications: [
        {
          ...makeNotification(100, 'support reply'),
          category: 'support' as const,
          eventType: 'support.merchant_replied_requester',
          relatedOrderId: 88,
          deeplink: '/support/T88',
        },
        {
          ...makeNotification(99, 'order delivered'),
          category: 'order' as const,
          eventType: 'order.delivered_buyer',
          relatedOrderId: 88,
          deeplink: '/orders?focus=88',
        },
      ],
      nextCursor: null,
      hasMore: false,
    }
    mocks.getNotifications.mockImplementation(async ({ cursor }: { cursor?: number } = {}) => (
      cursor === 101 ? second : first
    ))
    mocks.markAsRead.mockResolvedValue({ id: 100, status: 'read' })

    function LocationProbe() {
      const loc = useLocation()
      return <div data-testid="route-probe">{loc.pathname}{loc.search}</div>
    }

    render(
      <MemoryRouter>
        <NotificationsPage />
        <LocationProbe />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('notifications-load-more'))
    expect(await screen.findByTestId('notification-item-100')).toHaveTextContent('order delivered')

    await act(async () => {
      scheduler.publishNow('all.visible')
    })
    expect(screen.getByTestId('notification-item-99')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByTestId('notifications-load-more'))
    })
    expect(await screen.findByTestId('notification-item-100')).toBeInTheDocument()

    const primaryCard = screen.getByTestId('notification-earlier').closest('button')!
    await act(async () => {
      fireEvent.click(primaryCard)
    })
    expect(mocks.markAsRead).toHaveBeenCalledWith(100)
    expect(mocks.markAsRead).toHaveBeenCalledWith(99)
    expect(screen.getByTestId('route-probe').textContent).toBe('/support/T88')
  })

  it('R6-P2: does not revert confirmed read status to unread when an overlapping cursor-rewound load-more response resolves after markAllAsRead', async () => {
    const scheduler = getInvalidationScheduler()
    const first = {
      notifications: Array.from({ length: 20 }, (_, i) => makeNotification(120 - i, `first-${i}`)),
      nextCursor: 101,
      hasMore: true,
    }
    const secondInitial = {
      notifications: [
        {
          ...makeNotification(100, 'support reply'),
          category: 'support' as const,
          eventType: 'support.merchant_replied_requester',
        },
        {
          ...makeNotification(99, 'order delivered'),
          category: 'order' as const,
          eventType: 'order.delivered_buyer',
          deeplink: '/orders?focus=99',
        },
      ],
      nextCursor: null,
      hasMore: false,
    }
    let secondPageCalls = 0
    let resolveDelayedSecond!: (value: typeof secondInitial) => void
    mocks.getNotifications.mockImplementation(({ cursor }: { cursor?: number } = {}) => {
      if (cursor !== 101) return Promise.resolve(first)
      secondPageCalls += 1
      if (secondPageCalls === 1) return Promise.resolve(secondInitial)
      return new Promise((resolve) => {
        resolveDelayedSecond = resolve
      })
    })
    mocks.markAllAsRead.mockResolvedValue({ updated: 21 })

    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('notifications-load-more'))
    expect(await screen.findByTestId('notification-item-100')).toBeInTheDocument()
    expect(screen.getByTestId('notification-item-99')).toBeInTheDocument()

    // Foreground resume prunes page-2 support item and rewinds cursor to 101 while keeping item 99
    await act(async () => {
      scheduler.publishNow('all.visible')
    })
    expect(screen.queryByTestId('notification-item-100')).not.toBeInTheDocument()
    expect(screen.getByTestId('notification-item-99')).toBeInTheDocument()

    // Start overlapping load-more (remains in flight)
    fireEvent.click(screen.getByTestId('notifications-load-more'))
    await waitFor(() => expect(secondPageCalls).toBe(2))

    // Mark all read succeeds before the overlapping page-2 response resolves
    const markAllBtn = screen.getByTestId('notifications-mark-all')
    await act(async () => {
      fireEvent.click(markAllBtn)
    })
    expect(mocks.markAllAsRead).toHaveBeenCalledTimes(1)
    expect(markAllBtn).toBeDisabled()

    // Late overlapping page returns stale unread item 99 alongside already-read item 100
    await act(async () => {
      resolveDelayedSecond({
        notifications: [
          { ...secondInitial.notifications[0], status: 'read', readAt: '2026-12-26T00:05:00.000Z' },
          { ...secondInitial.notifications[1], status: 'unread', readAt: null },
        ],
        nextCursor: null,
        hasMore: false,
      })
    })

    // Descending order restored AND confirmed read status on item 99 is preserved (not reverted to unread)
    expect(await screen.findByTestId('notification-item-100')).toBeInTheDocument()
    expect(markAllBtn).toBeDisabled()
    await act(async () => {
      fireEvent.click(screen.getByTestId('notification-item-99'))
    })
    expect(mocks.markAsRead).not.toHaveBeenCalled()
  })
})
