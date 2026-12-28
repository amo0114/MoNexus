import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Bell, CheckCheck, CircleAlert, Inbox, Megaphone, ShieldCheck } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/Dialog'
import type { PublicAnnouncement } from '../types/admin'
import type { Notification } from '../types/notification'
import { getApiErrorMessage } from '../api/error'
import { getNotifications, markAsRead } from '../api/notifications'
import { useAppStore } from '../stores/appStore'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { formatBadgeCount } from '../utils/orderAttention'
import { broadcastReadInvalidation } from '../realtime/readSyncBroadcast'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, getAuthSessionScopeKey } from '../auth/sessionContext'
import { formatDateTime } from '../utils/datetime'
import { groupNotificationsByOrder, markGroupRead, type NotificationGroup } from '../utils/notificationGroups'
import { pruneSupportNotifications } from '../utils/notificationMerge'
import {
  DEFAULT_PRESALES_RETURN,
  DEFAULT_TICKET_RETURN,
  isBuyerSupportEntryRoute,
  prepareSupportReturnStateForPush,
  readBrowserHistoryIdx,
} from '../utils/supportReturnNavigation'
import NotificationCard from './NotificationCard'
import EmptyState from './ui/EmptyState'

// Updates of one order collapse into one card, so fetch enough rows to fill a few cards.
const MESSAGE_PREVIEW_LIMIT = 10

export interface AnnouncementCenterProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  items: PublicAnnouncement[]
  unreadCount: number
  onMarkRead: (announcement: PublicAnnouncement) => Promise<unknown>
  onAcknowledge: (announcement: PublicAnnouncement) => Promise<unknown>
  /** When true (pending acknowledgement_required), force announcements tab (NTF-11). */
  forceAnnouncementTab?: boolean
}

const presentationMeta = {
  notice: {
    label: '普通通知',
    icon: Megaphone,
    badge: 'bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]',
  },
  important: {
    label: '重要通知',
    icon: CircleAlert,
    badge: 'bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] text-[var(--color-cta)] border-[color-mix(in_srgb,var(--color-cta)_25%,transparent)]',
  },
  acknowledgement_required: {
    label: '必须确认',
    icon: ShieldCheck,
    badge: 'bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_25%,transparent)]',
  },
} as const

function formatDate(value: string) {
  return formatDateTime(value, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

function receiptLabel(announcement: PublicAnnouncement) {
  if (announcement.presentation === 'acknowledgement_required') {
    return announcement.acknowledgedAt ? '已确认' : '待确认'
  }
  return announcement.readAt ? '已读' : '未读'
}

type CenterTab = 'announcements' | 'messages'

export default function AnnouncementCenter({
  open,
  onOpenChange,
  items,
  unreadCount,
  onMarkRead,
  onAcknowledge,
  forceAnnouncementTab = false,
}: AnnouncementCenterProps) {
  const showToast = useAppStore((state) => state.showToast)
  const notificationUnreadCount = useAppStore((state) => state.notificationUnreadCount)
  const refreshNotificationUnread = useAppStore((state) => state.refreshNotificationUnread)
  const userId = useAuthStore((state) => state.user?.id ?? null)
  const accessToken = useAuthStore((state) => state.accessToken)
  const authEpoch = useAuthStore((state) => state.authEpoch)
  const authContext = getAuthSessionContext({ userId, accessToken, authEpoch })
  const messageOwnerKey = authContext
    ? `${authContext.userId}:${authContext.sessionId}:${authContext.authEpoch}`
    : `${userId ?? 'visitor'}:unbound:${authEpoch}`
  const navigate = useNavigate()
  const location = useLocation()
  const [workingAction, setWorkingAction] = useState<
    | { kind: 'announcement'; ownerKey: string; id: number; seq: number }
    | { kind: 'message'; ownerKey: string; id: number; seq: number }
    | null
  >(null)
  const [tab, setTab] = useState<CenterTab>('announcements')
  const [messageSnapshot, setMessageSnapshot] = useState<{ ownerKey: string; items: Notification[] } | null>(null)
  const [messagesLoading, setMessagesLoading] = useState(false)
  const currentMessageOwnerKeyRef = useRef(messageOwnerKey)
  const previousMessageOwnerKeyRef = useRef(messageOwnerKey)
  const mountedRef = useRef(true)
  const openRef = useRef(open)
  const tabRef = useRef<CenterTab>(tab)
  const previewSeqRef = useRef(0)
  const openMessageSeqRef = useRef(0)
  const announcementActionSeqRef = useRef(0)
  const latestLocationKeyRef = useRef(location.key)
  currentMessageOwnerKeyRef.current = messageOwnerKey
  tabRef.current = tab
  if (openRef.current !== open || latestLocationKeyRef.current !== location.key) {
    if (!open || latestLocationKeyRef.current !== location.key) {
      openMessageSeqRef.current += 1
    }
    openRef.current = open
    latestLocationKeyRef.current = location.key
  }
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openMessageSeqRef.current += 1
    }
  }, [])
  const messages = messageSnapshot?.ownerKey === messageOwnerKey ? messageSnapshot.items : []

  const defaultTab = useMemo<CenterTab>(() => {
    if (forceAnnouncementTab) return 'announcements'
    if (notificationUnreadCount > 0) return 'messages'
    return 'announcements'
  }, [forceAnnouncementTab, notificationUnreadCount])

  const prevTabTriggerRef = useRef<{ open: boolean; forceAnnouncementTab: boolean }>({
    open: false,
    forceAnnouncementTab: false,
  })
  useEffect(() => {
    if (!open) {
      prevTabTriggerRef.current = { open: false, forceAnnouncementTab }
      // P2-01: Closing the dialog invalidates any pending message navigation, so release the
      // message button's disabled state instead of leaving it stuck on reopen.
      setWorkingAction((current) => (current?.kind === 'message' ? null : current))
      return
    }
    const prev = prevTabTriggerRef.current
    prevTabTriggerRef.current = { open: true, forceAnnouncementTab }
    if (!prev.open || prev.forceAnnouncementTab !== forceAnnouncementTab) {
      setTab(defaultTab)
    }
  }, [open, defaultTab, forceAnnouncementTab])

  useEffect(() => {
    setWorkingAction((current) => (current?.kind === 'message' ? null : current))
  }, [location.key])

  useEffect(() => {
    if (previousMessageOwnerKeyRef.current === messageOwnerKey) return
    previousMessageOwnerKeyRef.current = messageOwnerKey
    previewSeqRef.current += 1
    openMessageSeqRef.current += 1
    announcementActionSeqRef.current += 1
    setMessageSnapshot(null)
    setMessagesLoading(false)
    setWorkingAction(null)
    if (open) onOpenChange(false)
  }, [messageOwnerKey, onOpenChange, open])

  const loadMessagesPreview = useCallback((opts?: { showLoading?: boolean; purgeSupportFirst?: boolean }) => {
    const requestOwnerKey = currentMessageOwnerKeyRef.current
    const reqSeq = ++previewSeqRef.current
    if (opts?.purgeSupportFirst) {
      setMessageSnapshot((current) => (
        current?.ownerKey === requestOwnerKey
          ? { ...current, items: pruneSupportNotifications(current.items) }
          : current
      ))
    }
    if (!openRef.current || tabRef.current !== 'messages') {
      setMessagesLoading(false)
      return
    }
    if (opts?.showLoading) setMessagesLoading(true)
    void getNotifications({ limit: MESSAGE_PREVIEW_LIMIT })
      .then((data) => {
        if (
          mountedRef.current
          && reqSeq === previewSeqRef.current
          && currentMessageOwnerKeyRef.current === requestOwnerKey
        ) {
          setMessageSnapshot({ ownerKey: requestOwnerKey, items: data.notifications })
        }
      })
      .catch((err) => {
        if (
          mountedRef.current
          && reqSeq === previewSeqRef.current
          && currentMessageOwnerKeyRef.current === requestOwnerKey
        ) {
          const status = (err as { response?: { status?: number } })?.response?.status
          if (opts?.showLoading && status !== 404) {
            showToast(getApiErrorMessage(err, '加载消息失败'), 'error')
          }
          if (status !== 404 || opts?.showLoading) {
            setMessageSnapshot({ ownerKey: requestOwnerKey, items: [] })
          }
        }
      })
      .finally(() => {
        // Always terminate loading when the latest valid request settles (including background
        // invalidations that superseded an initial `showLoading: true` request, fixing P2-01).
        if (
          mountedRef.current
          && reqSeq === previewSeqRef.current
          && currentMessageOwnerKeyRef.current === requestOwnerKey
        ) {
          setMessagesLoading(false)
        }
      })
  }, [showToast])

  useEffect(() => {
    if (!open || tab !== 'messages') return
    loadMessagesPreview({ showLoading: true })
    return () => {
      previewSeqRef.current += 1
    }
  }, [messageOwnerKey, open, tab, loadMessagesPreview])

  // SPEC-NOTIFY-RT-001 (T-FE-003): reload the latest messages when the messages
  // tab is open and a notifications invalidation arrives (no skeleton swap).
  useNotificationInvalidation('notifications', () => {
    loadMessagesPreview()
  })
  // Multi-CS P1 (R2-P1-02): authority/claim/policy changes must purge cached support rows
  // immediately (even while closed) and monotonically replace the preview snapshot.
  useNotificationInvalidation('notifications.cs_access', () => {
    loadMessagesPreview({ purgeSupportFirst: true })
    void refreshNotificationUnread({ force: true })
  })
  useNotificationInvalidation('all.visible', () => {
    loadMessagesPreview({ purgeSupportFirst: true })
    void refreshNotificationUnread({ force: true })
  })

  async function markRead(announcement: PublicAnnouncement) {
    const requestOwnerKey = messageOwnerKey
    const reqSeq = ++announcementActionSeqRef.current
    setWorkingAction({ kind: 'announcement', ownerKey: requestOwnerKey, id: announcement.id, seq: reqSeq })
    try {
      await onMarkRead(announcement)
    } catch (err) {
      if (currentMessageOwnerKeyRef.current === requestOwnerKey) {
        showToast(getApiErrorMessage(err, '标记已读失败，请稍后重试'), 'error')
      }
    } finally {
      if (mountedRef.current) {
        setWorkingAction((current) =>
          current?.kind === 'announcement' && current.ownerKey === requestOwnerKey && current.seq === reqSeq
            ? null
            : current,
        )
      }
    }
  }

  async function acknowledge(announcement: PublicAnnouncement) {
    const requestOwnerKey = messageOwnerKey
    const reqSeq = ++announcementActionSeqRef.current
    setWorkingAction({ kind: 'announcement', ownerKey: requestOwnerKey, id: announcement.id, seq: reqSeq })
    try {
      await onAcknowledge(announcement)
      if (currentMessageOwnerKeyRef.current === requestOwnerKey) showToast('已确认公告')
    } catch (err) {
      if (currentMessageOwnerKeyRef.current === requestOwnerKey) {
        showToast(getApiErrorMessage(err, '确认失败，请稍后重试'), 'error')
      }
    } finally {
      if (mountedRef.current) {
        setWorkingAction((current) =>
          current?.kind === 'announcement' && current.ownerKey === requestOwnerKey && current.seq === reqSeq
            ? null
            : current,
        )
      }
    }
  }

  async function openMessage(group: NotificationGroup) {
    const item = group.latest
    const reqSeq = ++openMessageSeqRef.current
    const requestOwnerKey = messageOwnerKey
    const originSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const originLocationKey = location.key
    const originPathname = location.pathname
    const originSearch = location.search
    const originIdx = readBrowserHistoryIdx()
    const stillOwnsReadSync = () =>
      currentMessageOwnerKeyRef.current === requestOwnerKey
      && getAuthSessionScopeKey(useAuthStore.getState()) === originSessionKey
    const stillOwnsNavigation = () =>
      mountedRef.current
      && openRef.current
      && openMessageSeqRef.current === reqSeq
      && stillOwnsReadSync()
      && latestLocationKeyRef.current === originLocationKey
      && readBrowserHistoryIdx() === originIdx

    setWorkingAction({ kind: 'message', ownerKey: requestOwnerKey, id: item.id, seq: reqSeq })
    try {
      if (group.unreadIds.length > 0) {
        // Opening the order card reads every update of that order it summarises.
        await Promise.all(group.unreadIds.map((id) => markAsRead(id)))
        // P1-03: Once the server confirms markAsRead within the same auth session, always sync
        // unread count and cross-tab broadcast even if the dialog closed or navigation was cancelled.
        if (!stillOwnsReadSync()) return
        void refreshNotificationUnread()
        // PR-5：提示同浏览器其他 Tab 刷新未读数（实时关闭时的兜底通道）。
        broadcastReadInvalidation()
        if (mountedRef.current) {
          setMessageSnapshot((current) => current?.ownerKey === requestOwnerKey
            ? { ...current, items: markGroupRead(current.items, group.unreadIds) }
            : current)
        }
      }
      if (!stillOwnsNavigation()) return
      const returnState = isBuyerSupportEntryRoute(item.deeplink)
        ? prepareSupportReturnStateForPush({
            location: { pathname: originPathname, search: originSearch },
            locationKey: originLocationKey,
            currentSessionKey: originSessionKey,
            allowHistoryBack: true,
            defaultSupportLabel: item.deeplink.startsWith('/pre-sales')
              ? DEFAULT_PRESALES_RETURN.returnLabel
              : DEFAULT_TICKET_RETURN.returnLabel,
            capturedOriginIdx: originIdx,
          })
        : undefined
      onOpenChange(false)
      navigate(item.deeplink, returnState ? { state: returnState } : undefined)
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 404 && item.category === 'support') {
        loadMessagesPreview({ purgeSupportFirst: true })
        void refreshNotificationUnread()
      }
      if (stillOwnsNavigation()) {
        showToast(getApiErrorMessage(err, '打开消息失败'), 'error')
      }
    } finally {
      if (mountedRef.current) {
        setWorkingAction((current) =>
          current?.kind === 'message' && current.ownerKey === requestOwnerKey && current.seq === reqSeq
            ? null
            : current,
        )
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85dvh] flex flex-col" data-testid="announcement-center">
        <DialogTitle className="pr-10 flex items-center gap-2">
          <Bell className="w-5 h-5 text-[var(--color-primary)]" />
          通知中心
          {(unreadCount + notificationUnreadCount) > 0 && (
            <span className="text-xs font-medium text-[var(--color-danger)]" data-testid="notification-center-total-unread">
              {/* PR-5：数字角标统一 formatBadgeCount（1–99 / 99+）。 */}
              {formatBadgeCount(unreadCount + notificationUnreadCount)} 条待处理
            </span>
          )}
        </DialogTitle>
        <DialogDescription>
          公告为运营广播；消息为订单事务通知。待确认公告需确认后才停止提示。
        </DialogDescription>

        <div className="mt-3 flex gap-2" role="tablist" aria-label="通知分区">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'announcements'}
            onClick={() => setTab('announcements')}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
              tab === 'announcements'
                ? 'bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]'
                : 'bg-[var(--color-surface)] text-[var(--color-text-muted)] border-[var(--color-border)]'
            }`}
            data-testid="notification-center-tab-announcements"
          >
            公告{unreadCount > 0 ? ` ${formatBadgeCount(unreadCount)}` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'messages'}
            onClick={() => setTab('messages')}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
              tab === 'messages'
                ? 'bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]'
                : 'bg-[var(--color-surface)] text-[var(--color-text-muted)] border-[var(--color-border)]'
            }`}
            data-testid="notification-center-tab-messages"
          >
            消息{notificationUnreadCount > 0 ? ` ${formatBadgeCount(notificationUnreadCount)}` : ''}
          </button>
        </div>

        <div className="mt-4 -mr-2 pr-2 flex-1 min-h-0 overflow-y-auto space-y-3" aria-live="polite">
          {tab === 'announcements' && (
            <>
              {items.length === 0 && (
                <EmptyState compact icon={Megaphone} spotIcon="empty-announcements" title="目前没有生效中的公告" />
              )}
              {items.map((announcement) => {
                const meta = presentationMeta[announcement.presentation]
                const Icon = meta.icon
                const pendingAcknowledgement = announcement.presentation === 'acknowledgement_required' && !announcement.acknowledgedAt
                const unread = announcement.presentation === 'acknowledgement_required'
                  ? !announcement.acknowledgedAt
                  : !announcement.readAt

                return (
                  <article
                    key={`${announcement.id}:${announcement.version}`}
                    className={`rounded-xl border p-4 transition-colors ${unread ? 'border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_3.5%,transparent)]' : 'border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-surface)_50%,transparent)]'}`}
                    data-testid={`announcement-item-${announcement.id}`}
                  >
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] text-[var(--color-primary)] shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-sm text-[var(--color-text)] break-words">{announcement.title}</h3>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badge}`}>{meta.label}</span>
                          <span className={`text-[11px] font-medium ${unread ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]'}`}>{receiptLabel(announcement)}</span>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--color-text-muted)]">{announcement.content}</p>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-[var(--color-text-muted)]">生效于 {formatDate(announcement.startsAt)} · v{announcement.version}</span>
                          {pendingAcknowledgement ? (
                            <button
                              type="button"
                              onClick={() => acknowledge(announcement)}
                              disabled={
                                workingAction?.kind === 'announcement'
                                && workingAction.ownerKey === messageOwnerKey
                                && workingAction.id === announcement.id
                              }
                              className="btn-primary btn-sm px-3 text-xs disabled:opacity-60 disabled:cursor-not-allowed"
                              data-testid={`announcement-acknowledge-${announcement.id}`}
                            >
                              {workingAction?.kind === 'announcement'
                                && workingAction.ownerKey === messageOwnerKey
                                && workingAction.id === announcement.id
                                ? '确认中…'
                                : '我已阅读并确认'}
                            </button>
                          ) : unread ? (
                            <button
                              type="button"
                              onClick={() => markRead(announcement)}
                              disabled={
                                workingAction?.kind === 'announcement'
                                && workingAction.ownerKey === messageOwnerKey
                                && workingAction.id === announcement.id
                              }
                              className="btn-secondary btn-sm px-3 text-xs inline-flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
                              data-testid={`announcement-read-${announcement.id}`}
                            >
                              <CheckCheck className="w-3.5 h-3.5" />
                              {workingAction?.kind === 'announcement'
                                && workingAction.ownerKey === messageOwnerKey
                                && workingAction.id === announcement.id
                                ? '处理中…'
                                : '标记已读'}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </article>
                )
              })}
            </>
          )}

          {tab === 'messages' && (
            <>
              {messagesLoading && (
                <div className="py-12 text-center text-sm text-[var(--color-text-muted)]">加载中…</div>
              )}
              {!messagesLoading && messages.length === 0 && (
                <div data-testid="notification-center-messages-empty">
                  <EmptyState compact icon={Inbox} spotIcon="empty-notifications" title="暂无消息" />
                </div>
              )}
              {!messagesLoading && groupNotificationsByOrder(messages).map((group) => (
                <NotificationCard
                  key={group.key}
                  group={group}
                  onOpen={(selected) => void openMessage(selected)}
                  disabled={
                    workingAction?.kind === 'message'
                    && workingAction.ownerKey === messageOwnerKey
                    && workingAction.id === group.latest.id
                  }
                  testId={`notification-center-message-${group.latest.id}`}
                />
              ))}
              {!messagesLoading && (
                <div className="pt-1 pb-2 flex justify-center">
                  <button
                    type="button"
                    className="text-xs font-medium text-[var(--color-primary)] hover:underline"
                    data-testid="notification-center-view-all"
                    onClick={() => {
                      onOpenChange(false)
                      navigate('/notifications')
                    }}
                  >
                    查看全部
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
