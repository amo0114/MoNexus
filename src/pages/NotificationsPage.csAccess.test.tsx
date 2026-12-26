import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import NotificationsPage from './NotificationsPage'
import { getInvalidationScheduler } from '../realtime/runtime'
import type { Notification } from '../types'

const mocks = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  archiveNotification: vi.fn(),
  showToast: vi.fn(),
  refreshNotificationUnread: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../api/notifications', () => ({
  getNotifications: (...args: unknown[]) => mocks.getNotifications(...args),
  markNotificationRead: (...args: unknown[]) => mocks.markNotificationRead(...args),
  markAllNotificationsRead: (...args: unknown[]) => mocks.markAllNotificationsRead(...args),
  archiveNotification: (...args: unknown[]) => mocks.archiveNotification(...args),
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
})
