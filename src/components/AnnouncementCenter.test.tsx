import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserRouter } from 'react-router-dom'
import AnnouncementCenter from './AnnouncementCenter'
import type { PublicAnnouncement } from '../types/admin'
import { useAppStore } from '../stores/appStore'
import { getInvalidationScheduler } from '../realtime/runtime'

const { getNotifications, markNotificationRead } = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
}))

vi.mock('../api/notifications', () => ({
  getNotifications,
  markNotificationRead,
}))

const sampleAnnouncement: PublicAnnouncement = {
  id: 101,
  title: '普通更新公告',
  content: '这是普通公告内容',
  audience: 'all',
  priority: 100,
  presentation: 'notice',
  maxImpressions: 1,
  startsAt: new Date(Date.now() - 3600_000).toISOString(),
  endsAt: null,
  updatedAt: new Date(Date.now() - 3600_000).toISOString(),
  version: 1,
  readAt: null,
  acknowledgedAt: null,
}

describe('AnnouncementCenter Tab Prioritization (NTF-11)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getNotifications.mockResolvedValue({
      notifications: [
        {
          id: 501,
          userId: 1,
          type: 'order_delivered',
          title: '订单已发货',
          body: '您购买的卡密已发货',
          status: 'unread',
          createdAt: new Date().toISOString(),
          readAt: null,
          data: {},
        },
      ],
      total: 1,
      unreadCount: 1,
      page: 1,
      limit: 5,
    })
  })

  it('NTF-11: defaults to messages tab when unread messages exist, even if normal unread announcements exist', async () => {
    useAppStore.setState({ notificationUnreadCount: 3 })

    render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[sampleAnnouncement]}
          unreadCount={1}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
          forceAnnouncementTab={false}
        />
      </BrowserRouter>
    )

    // NTF-11: 待确认公告优先打开公告 Tab，其他情况有未读消息时默认消息 Tab
    const messagesTab = screen.getByRole('tab', { name: /消息/ })
    expect(messagesTab).toHaveAttribute('aria-selected', 'true')
    const announcementsTab = screen.getByRole('tab', { name: /公告/ })
    expect(announcementsTab).toHaveAttribute('aria-selected', 'false')

    await waitFor(() => {
      expect(screen.getByText('订单已发货')).toBeInTheDocument()
    })
  })

  it('NTF-11: defaults to announcements tab when forceAnnouncementTab is true, even if unread messages exist', async () => {
    useAppStore.setState({ notificationUnreadCount: 5 })

    render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[sampleAnnouncement]}
          unreadCount={1}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
          forceAnnouncementTab={true}
        />
      </BrowserRouter>
    )

    // forceAnnouncementTab triggers on acknowledgement_required or clicking announcement banner
    const announcementsTab = screen.getByRole('tab', { name: /公告/ })
    expect(announcementsTab).toHaveAttribute('aria-selected', 'true')
    const messagesTab = screen.getByRole('tab', { name: /消息/ })
    expect(messagesTab).toHaveAttribute('aria-selected', 'false')

    expect(screen.getByText('普通更新公告')).toBeInTheDocument()
  })

  it('defaults to announcements tab when there are no unread messages', async () => {
    useAppStore.setState({ notificationUnreadCount: 0 })

    render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[sampleAnnouncement]}
          unreadCount={1}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
          forceAnnouncementTab={false}
        />
      </BrowserRouter>
    )

    const announcementsTab = screen.getByRole('tab', { name: /公告/ })
    expect(announcementsTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('普通更新公告')).toBeInTheDocument()
  })

  it('shows the empty-state illustrations and preserves the announcement and message copy', async () => {
    useAppStore.setState({ notificationUnreadCount: 0 })
    getNotifications.mockResolvedValue({ notifications: [], total: 0, unreadCount: 0 })

    render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[]}
          unreadCount={0}
          onMarkRead={vi.fn()}
          onAcknowledge={vi.fn()}
        />
      </BrowserRouter>,
    )

    expect(screen.getByText('目前没有生效中的公告')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-empty-announcements')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '消息' }))
    const emptyMessages = await screen.findByTestId('notification-center-messages-empty')
    expect(within(emptyMessages).getByText('暂无消息')).toBeInTheDocument()
    expect(within(emptyMessages).getByTestId('ui-spot-icon-empty-notifications')).toBeInTheDocument()
  })

  it('Multi-CS P1 (R2-P1-02): purges cached support rows on notifications.cs_access and ignores out-of-order stale preview responses', async () => {
    useAppStore.setState({ notificationUnreadCount: 2 })
    let resolveStalePreview!: (v: unknown) => void
    getNotifications
      .mockResolvedValueOnce({
        notifications: [
          {
            id: 601,
            category: 'support',
            eventType: 'support.conversation_created_merchant',
            title: '失权客服工单通知',
            body: '工单 #T-REVOKED',
            deeplink: '/merchant-support?ticket=T-REVOKED',
            status: 'unread',
            createdAt: new Date().toISOString(),
            readAt: null,
          },
          {
            id: 602,
            category: 'order',
            eventType: 'order.delivered_buyer',
            title: '普通订单通知',
            body: '订单已交付',
            deeplink: '/orders',
            status: 'unread',
            createdAt: new Date().toISOString(),
            readAt: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
      })
      // Ordinary notifications fetch starts, hangs
      .mockReturnValueOnce(new Promise((resolve) => { resolveStalePreview = resolve }))
      // Authoritative CS access reload resolves cleanly without #601
      .mockResolvedValueOnce({
        notifications: [
          {
            id: 602,
            category: 'order',
            eventType: 'order.delivered_buyer',
            title: '普通订单通知',
            body: '订单已交付',
            deeplink: '/orders',
            status: 'unread',
            createdAt: new Date().toISOString(),
            readAt: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
      })

    render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[sampleAnnouncement]}
          unreadCount={0}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
        />
      </BrowserRouter>,
    )

    expect(await screen.findByText('失权客服工单通知')).toBeInTheDocument()
    expect(screen.getByText('普通订单通知')).toBeInTheDocument()

    // Start an ordinary reload that stalls
    await act(async () => {
      getInvalidationScheduler().publishNow('notifications')
    })
    // Now CS access revocation fires and resolves authoritatively
    await act(async () => {
      getInvalidationScheduler().publishNow('notifications.cs_access')
    })

    await waitFor(() => {
      expect(screen.queryByText('失权客服工单通知')).not.toBeInTheDocument()
    })
    expect(screen.getByText('普通订单通知')).toBeInTheDocument()

    // Late stale preview resolving with the old revoked support item MUST be ignored
    await act(async () => {
      resolveStalePreview({
        notifications: [
          {
            id: 601,
            category: 'support',
            eventType: 'support.conversation_created_merchant',
            title: '失权客服工单通知',
            body: '工单 #T-REVOKED',
            deeplink: '/merchant-support?ticket=T-REVOKED',
            status: 'unread',
            createdAt: new Date().toISOString(),
            readAt: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
      })
    })
    expect(screen.queryByText('失权客服工单通知')).not.toBeInTheDocument()
  })

  it('P0-03 + P2-01: consecutive real-scheduler notifications.cs_access immediately purges bell even while another subscriber hangs and terminates loading cleanly', async () => {
    const scheduler = getInvalidationScheduler()
    let resolveSlowSibling!: () => void
    const unsubSlowSibling = scheduler.subscribe(
      'notifications.cs_access',
      () => new Promise<void>((r) => { resolveSlowSibling = r }),
    )

    try {
      useAppStore.setState({ notificationUnreadCount: 3 })
      let resolveInitialPreview!: (v: unknown) => void
      getNotifications
        .mockReturnValueOnce(new Promise((r) => { resolveInitialPreview = r }))
        .mockResolvedValueOnce({
          notifications: [
            {
              id: 701,
              category: 'support',
              eventType: 'support.conversation_created_merchant',
              title: '第一次授权期间客服通知',
              body: '工单 #T-701',
              deeplink: '/merchant-support?ticket=T-701',
              status: 'unread',
              createdAt: new Date().toISOString(),
              readAt: null,
            },
          ],
          nextCursor: null,
          hasMore: false,
        })
        .mockResolvedValueOnce({
          notifications: [],
          nextCursor: null,
          hasMore: false,
        })

      render(
        <BrowserRouter>
          <AnnouncementCenter
            open={true}
            onOpenChange={vi.fn()}
            items={[]}
            unreadCount={0}
            onMarkRead={vi.fn().mockResolvedValue(undefined)}
            onAcknowledge={vi.fn().mockResolvedValue(undefined)}
          />
        </BrowserRouter>,
      )

      // 1st cs_access runs through REAL scheduler (superseding initial showLoading=true request)
      await act(async () => {
        scheduler.publishNow('notifications.cs_access')
      })
      // P2-01: loading terminates cleanly even though initial showLoading=true never settled!
      expect(await screen.findByText('第一次授权期间客服通知')).toBeInTheDocument()
      expect(screen.queryByText('加载中…')).not.toBeInTheDocument()

      // 2nd cs_access arrives WHILE sibling subscriber's 1st Promise is STILL hanging!
      await act(async () => {
        scheduler.publishNow('notifications.cs_access')
      })

      // P0-03: bell MUST purge #701 and finish its 2nd refresh IMMEDIATELY without waiting for slow sibling!
      await waitFor(() => {
        expect(screen.queryByText('第一次授权期间客服通知')).not.toBeInTheDocument()
      })
      expect(getNotifications).toHaveBeenCalledTimes(3)

      await act(async () => {
        resolveInitialPreview({ notifications: [], nextCursor: null, hasMore: false })
        resolveSlowSibling()
      })
    } finally {
      unsubSlowSibling()
    }
  })

  it('AC-RT-026: switches from announcements to messages when the last acknowledgement-required announcement is acknowledged while unread messages exist', async () => {
    useAppStore.setState({ notificationUnreadCount: 1 })
    getNotifications.mockResolvedValue({ notifications: [], nextCursor: null, hasMore: false })
    const unacked: PublicAnnouncement = {
      ...sampleAnnouncement,
      requireAck: true,
      acknowledgedAt: null,
    }
    const acked: PublicAnnouncement = {
      ...unacked,
      acknowledgedAt: new Date().toISOString(),
      readAt: new Date().toISOString(),
    }

    const { rerender } = render(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[unacked]}
          unreadCount={1}
          forceAnnouncementTab={true}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
        />
      </BrowserRouter>,
    )

    expect(screen.getByTestId('notification-center-tab-announcements')).toHaveAttribute('aria-selected', 'true')

    rerender(
      <BrowserRouter>
        <AnnouncementCenter
          open={true}
          onOpenChange={vi.fn()}
          items={[acked]}
          unreadCount={0}
          forceAnnouncementTab={false}
          onMarkRead={vi.fn().mockResolvedValue(undefined)}
          onAcknowledge={vi.fn().mockResolvedValue(undefined)}
        />
      </BrowserRouter>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('notification-center-tab-messages')).toHaveAttribute('aria-selected', 'true')
    })
  })
})
