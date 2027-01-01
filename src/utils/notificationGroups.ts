import type { Notification } from '../types/notification'

export interface NotificationGroup {
  key: string
  /** Newest notification; the card shows it and opens its deeplink. */
  latest: Notification
  /** Older updates of the same order or support thread, newest first. */
  earlier: Notification[]
  unreadIds: number[]
}

export type NotificationVisualKind = 'benefit' | 'order' | 'support' | 'system'

/** Events whose recipient has to act; highlighted while still unread. */
const ACTION_REQUIRED_EVENTS = new Set([
  'order.created_merchant',
  'order.disputed_merchant',
  'order.remedy_proposed_buyer',
])

export function isActionRequired(group: NotificationGroup): boolean {
  return group.unreadIds.length > 0 && ACTION_REQUIRED_EVENTS.has(group.latest.eventType)
}

export function isBenefitNotification(item: Pick<Notification, 'eventType'>): boolean {
  return typeof item.eventType === 'string' && item.eventType.startsWith('benefit.')
}

export function getNotificationVisualKind(item: Pick<Notification, 'eventType' | 'category' | 'relatedOrderId'>): NotificationVisualKind {
  if (isBenefitNotification(item)) return 'benefit'
  if (item.category === 'support') return 'support'
  if (item.category === 'order' || item.relatedOrderId != null) return 'order'
  return 'system'
}

/**
 * Extract a stable conversation / ticket thread key for support notifications
 * so multiple replies from the same thread collapse cleanly into one row.
 */
export function extractSupportThreadKey(item: Pick<Notification, 'category' | 'deeplink' | 'payload'>): string | null {
  if (item.category !== 'support') return null
  const payload = item.payload
  if (payload && typeof payload === 'object') {
    const conv = payload.conversationNo
    if (typeof conv === 'string' && conv.trim()) return `presales:${conv.trim()}`
    const ticket = payload.ticketNo
    if (typeof ticket === 'string' && ticket.trim()) return `ticket:${ticket.trim()}`
  }
  const link = typeof item.deeplink === 'string' ? item.deeplink.trim() : ''
  if (!link) return null
  const preSalesPath = link.match(/^\/pre-sales\/([^/?#]+)/i)
  if (preSalesPath && preSalesPath[1].toLowerCase() !== 'new') {
    return `presales:${decodeURIComponent(preSalesPath[1])}`
  }
  const ticketPath = link.match(/^\/support\/([^/?#]+)/i)
  if (ticketPath && ticketPath[1].toLowerCase() !== 'new') {
    return `ticket:${decodeURIComponent(ticketPath[1])}`
  }
  const queryIdx = link.indexOf('?')
  if (queryIdx >= 0) {
    const params = new URLSearchParams(link.slice(queryIdx + 1))
    const preSalesParam = params.get('preSales')?.trim()
    if (preSalesParam) return `presales:${preSalesParam}`
    const ticketParam = params.get('ticket')?.trim()
    if (ticketParam) return `ticket:${ticketParam}`
  }
  return null
}

/**
 * Collapse a newest-first list so each order or support conversation occupies
 * one row at the position of its latest update; standalone rows stay single.
 */
export function groupNotificationsByOrder(items: Notification[]): NotificationGroup[] {
  const groups: NotificationGroup[] = []
  const byKey = new Map<string, NotificationGroup>()
  for (const item of items) {
    const supportThreadKey = item.relatedOrderId == null ? extractSupportThreadKey(item) : null
    const groupKey = item.relatedOrderId != null
      ? `order:${item.relatedOrderId}`
      : supportThreadKey
        ? `conv:${supportThreadKey}`
        : null
    const existing = groupKey ? byKey.get(groupKey) : undefined
    if (existing) {
      existing.earlier.push(item)
      if (item.status === 'unread') existing.unreadIds.push(item.id)
      continue
    }
    const group: NotificationGroup = {
      key: groupKey ?? `n:${item.id}`,
      latest: item,
      earlier: [],
      unreadIds: item.status === 'unread' ? [item.id] : [],
    }
    groups.push(group)
    if (groupKey) byKey.set(groupKey, group)
  }
  return groups
}

export function markGroupRead(items: Notification[], ids: number[]): Notification[] {
  if (ids.length === 0) return items
  const target = new Set(ids)
  const readAt = new Date().toISOString()
  return items.map((item) => (target.has(item.id) ? { ...item, status: 'read', readAt } : item))
}

export function partitionGroupsByTime(
  groups: NotificationGroup[],
  nowMs: number = Date.now(),
): Array<{ id: 'today' | 'earlier'; label: string; groups: NotificationGroup[] }> {
  const now = new Date(nowMs)
  const startOfTodayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const today: NotificationGroup[] = []
  const earlier: NotificationGroup[] = []
  for (const group of groups) {
    const ts = Date.parse(group.latest.createdAt)
    if (!Number.isNaN(ts) && ts >= startOfTodayMs) {
      today.push(group)
    } else {
      earlier.push(group)
    }
  }
  const sections: Array<{ id: 'today' | 'earlier'; label: string; groups: NotificationGroup[] }> = []
  if (today.length > 0) sections.push({ id: 'today', label: '今天', groups: today })
  if (earlier.length > 0) sections.push({ id: 'earlier', label: '更早', groups: earlier })
  return sections
}

export function formatRelativeNotificationTime(value: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(value)
  if (Number.isNaN(ts)) return ''
  const diffSec = Math.floor((nowMs - ts) / 1000)
  if (diffSec >= 0 && diffSec < 60) return '刚刚'
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  const dt = new Date(ts)
  const now = new Date(nowMs)
  const sameDay = dt.getFullYear() === now.getFullYear()
    && dt.getMonth() === now.getMonth()
    && dt.getDate() === now.getDate()
  if (sameDay) {
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
  }
  return `${dt.getMonth() + 1}月${dt.getDate()}日`
}
