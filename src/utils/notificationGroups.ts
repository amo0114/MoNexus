import type { Notification } from '../types/notification'

export interface NotificationGroup {
  key: string
  /** Newest notification; the card shows it and opens its deeplink. */
  latest: Notification
  /** Older updates of the same order, newest first. */
  earlier: Notification[]
  unreadIds: number[]
}

/** Events whose recipient has to act; highlighted while still unread. */
const ACTION_REQUIRED_EVENTS = new Set([
  'order.created_merchant',
  'order.disputed_merchant',
  'order.remedy_proposed_buyer',
])

export function isActionRequired(group: NotificationGroup): boolean {
  return group.unreadIds.length > 0 && ACTION_REQUIRED_EVENTS.has(group.latest.eventType)
}

/**
 * Collapse a newest-first list so each order occupies one card at the
 * position of its latest update; notifications without an order stay single.
 */
export function groupNotificationsByOrder(items: Notification[]): NotificationGroup[] {
  const groups: NotificationGroup[] = []
  const byOrder = new Map<number, NotificationGroup>()
  for (const item of items) {
    const existing = item.relatedOrderId == null ? undefined : byOrder.get(item.relatedOrderId)
    if (existing) {
      existing.earlier.push(item)
      if (item.status === 'unread') existing.unreadIds.push(item.id)
      continue
    }
    const group: NotificationGroup = {
      key: item.relatedOrderId == null ? `n:${item.id}` : `order:${item.relatedOrderId}`,
      latest: item,
      earlier: [],
      unreadIds: item.status === 'unread' ? [item.id] : [],
    }
    groups.push(group)
    if (item.relatedOrderId != null) byOrder.set(item.relatedOrderId, group)
  }
  return groups
}

export function markGroupRead(items: Notification[], ids: number[]): Notification[] {
  if (ids.length === 0) return items
  const target = new Set(ids)
  const readAt = new Date().toISOString()
  return items.map((item) => (target.has(item.id) ? { ...item, status: 'read', readAt } : item))
}
