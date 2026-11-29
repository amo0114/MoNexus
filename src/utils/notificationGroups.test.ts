import { describe, expect, it } from 'vitest'
import type { Notification } from '../types/notification'
import { groupNotificationsByOrder, isActionRequired, markGroupRead } from './notificationGroups'

const n = (id: number, relatedOrderId: number | null, eventType = 'order.processing_buyer', status = 'unread'): Notification => ({
  id, relatedOrderId, eventType, status, category: 'order', title: `t${id}`, body: '', level: 'info', deeplink: '/orders', readAt: null, createdAt: '2026-11-29T00:00:00Z',
})

describe('groupNotificationsByOrder', () => {
  it('collapses one order into a card at its latest update and keeps order-less rows single', () => {
    const groups = groupNotificationsByOrder([
      n(6, 1, 'order.closed_buyer', 'unread'),
      n(5, 2),
      n(4, null),
      n(3, 1, 'order.delivered_buyer', 'read'),
      n(2, 1, 'order.processing_buyer', 'unread'),
    ])
    expect(groups.map((g) => g.key)).toEqual(['order:1', 'order:2', 'n:4'])
    expect(groups[0]).toMatchObject({ latest: { id: 6 }, unreadIds: [6, 2] })
    expect(groups[0].earlier.map((item) => item.id)).toEqual([3, 2])
  })

  it('flags action-required only while the latest event is unread', () => {
    const [pending] = groupNotificationsByOrder([n(1, 9, 'order.remedy_proposed_buyer')])
    expect(isActionRequired(pending)).toBe(true)
    const [read] = groupNotificationsByOrder(markGroupRead([n(1, 9, 'order.remedy_proposed_buyer')], [1]))
    expect(isActionRequired(read)).toBe(false)
  })
})
