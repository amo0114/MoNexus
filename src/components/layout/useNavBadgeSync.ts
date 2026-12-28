import { useEffect } from 'react'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import { hasMerchantSupportEntry } from '../../auth/merchantAccess'
import { useNotificationInvalidation } from '../../hooks/useNotificationInvalidation'
import { getInvalidationScheduler } from '../../realtime/runtime'
import { subscribeReadInvalidation } from '../../realtime/readSyncBroadcast'
import type { AnnouncementsState } from '../../hooks/useAnnouncements'

/** Keeps the order, notification, buyer support, and merchant workbench badges in sync with auth and realtime events. */
export function useNavBadgeSync(announcements: AnnouncementsState) {
  const user = useAuthStore((s) => s.user)
  const canEnterMerchantSupport = hasMerchantSupportEntry(user)
  const merchantEntryKey = canEnterMerchantSupport
    ? `${user?.id ?? ''}:${user?.merchant?.id ?? ''}:${user?.merchantStaff?.merchantId ?? ''}`
    : ''
  const refreshOrderAttention = useAppStore((s) => s.refreshOrderAttention)
  const refreshOrderAttentionIfStale = useAppStore((s) => s.refreshOrderAttentionIfStale)
  const refreshNotificationUnread = useAppStore((s) => s.refreshNotificationUnread)
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const refreshMerchantSupportSummary = useAppStore((s) => s.refreshMerchantSupportSummary)

  // PR-3：全局角标唯一初始化/清零点（顶栏与底栏共用 store 状态）。
  // 用户变化即初始化角标；登出立即归零（store 内作废在途响应）。
  useEffect(() => {
    if (!user) return
    void refreshOrderAttention()
    void refreshNotificationUnread()
    void refreshSupportUnread()
  }, [user?.id, refreshOrderAttention, refreshNotificationUnread, refreshSupportUnread])

  useEffect(() => {
    if (!canEnterMerchantSupport) return
    void refreshMerchantSupportSummary()
  }, [canEnterMerchantSupport, merchantEntryKey, refreshMerchantSupportSummary])

  // SPEC-NOTIFY-RT-001：实时失效驱动未读刷新。
  useNotificationInvalidation('notifications', () => {
    if (user) void refreshNotificationUnread()
  })
  // Multi-CS P1 (P1-05): preserve notifications.cs_access forced notification unread refresh unchanged.
  useNotificationInvalidation('notifications.cs_access', () => {
    if (user) void refreshNotificationUnread({ force: true })
  })
  useNotificationInvalidation('buyer.orders', () => {
    if (user) void refreshOrderAttention()
  })
  useNotificationInvalidation('cs.buyer', () => {
    if (user) void refreshSupportUnread()
  })
  useNotificationInvalidation('cs.merchant', () => {
    if (!canEnterMerchantSupport) return
    const dispatchSeq = getInvalidationScheduler().getTopicDispatchSeq('cs.merchant')
    void refreshMerchantSupportSummary({ dispatchSeq })
  })
  useNotificationInvalidation('all.visible', () => {
    if (!user) return
    void refreshNotificationUnread({ force: true })
    void refreshSupportUnread()
    if (canEnterMerchantSupport) {
      const dispatchSeq = getInvalidationScheduler().getTopicDispatchSeq('all.visible')
      void refreshMerchantSupportSummary({ dispatchSeq })
    }
    void announcements.reload().catch(() => {})
    void refreshOrderAttentionIfStale()
  })

  // PR-5：实时关闭/降级时同浏览器多 Tab 的已读同步（BroadcastChannel 同源广播）。
  useEffect(() => {
    return subscribeReadInvalidation(() => {
      if (user) void refreshNotificationUnread()
    })
  }, [user, refreshNotificationUnread])
}
