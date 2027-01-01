import { describe, expect, it } from 'vitest'
import type { Notification } from '../types/notification'
import {
  extractSupportThreadKey,
  formatRelativeNotificationTime,
  getNotificationVisualKind,
  groupNotificationsByOrder,
  isActionRequired,
  isBenefitNotification,
  markGroupRead,
  partitionGroupsByTime,
} from './notificationGroups'

const n = (
  id: number,
  relatedOrderId: number | null,
  eventType = 'order.processing_buyer',
  status = 'unread',
  overrides: Partial<Notification> = {},
): Notification => ({
  id,
  relatedOrderId,
  eventType,
  status,
  category: 'order',
  title: `t${id}`,
  body: '',
  level: 'info',
  deeplink: '/orders',
  readAt: null,
  createdAt: '2026-11-29T00:00:00Z',
  ...overrides,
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

  it('collapses repeated pre-sales and support ticket replies from the same conversation', () => {
    const groups = groupNotificationsByOrder([
      n(30, null, 'presales.merchant_replied_buyer', 'unread', {
        category: 'support',
        deeplink: '/pre-sales/MNPS20261222-62THJM5TY8XD',
      }),
      n(29, null, 'presales.merchant_replied_buyer', 'unread', {
        category: 'support',
        deeplink: '/pre-sales/MNPS20261222-62THJM5TY8XD',
      }),
      n(28, null, 'presales.merchant_replied_buyer', 'read', {
        category: 'support',
        deeplink: '/pre-sales/MNPS20261222-62THJM5TY8XD',
      }),
      n(27, null, 'support.ticket_replied', 'unread', {
        category: 'support',
        deeplink: '/support/MNTK-99',
      }),
      n(26, null, 'support.ticket_replied', 'unread', {
        category: 'support',
        deeplink: '/support/MNTK-99',
      }),
      n(25, null, 'support.other', 'unread', {
        category: 'support',
        deeplink: '/pre-sales/new',
      }),
    ])
    expect(groups.map((g) => g.key)).toEqual([
      'conv:presales:MNPS20261222-62THJM5TY8XD',
      'conv:ticket:MNTK-99',
      'n:25',
    ])
    expect(groups[0]).toMatchObject({ latest: { id: 30 }, unreadIds: [30, 29] })
    expect(groups[0].earlier.map((item) => item.id)).toEqual([29, 28])
    expect(groups[1]).toMatchObject({ latest: { id: 27 }, unreadIds: [27, 26] })
  })

  it('extracts support thread keys from payload and merchant workbench query params', () => {
    expect(extractSupportThreadKey({
      category: 'support',
      deeplink: '/merchant-support?preSales=CONV-7',
      payload: null,
    })).toBe('presales:CONV-7')
    expect(extractSupportThreadKey({
      category: 'support',
      deeplink: '/merchant-support?ticket=TK-42',
      payload: null,
    })).toBe('ticket:TK-42')
    expect(extractSupportThreadKey({
      category: 'support',
      deeplink: '/orders',
      payload: { conversationNo: 'CONV-99' },
    })).toBe('presales:CONV-99')
    expect(extractSupportThreadKey({
      category: 'system',
      deeplink: '/pre-sales/CONV-7',
      payload: null,
    })).toBeNull()
  })

  it('classifies benefit, order, support, and system notifications cleanly', () => {
    const benefit = n(1, null, 'benefit.newyear_2027_traffic_reset_granted', 'unread', { category: 'system' })
    expect(isBenefitNotification(benefit)).toBe(true)
    expect(getNotificationVisualKind(benefit)).toBe('benefit')
    expect(getNotificationVisualKind(n(2, 10, 'order.delivered_buyer', 'unread', { category: 'order' }))).toBe('order')
    expect(getNotificationVisualKind(n(3, null, 'presales.replied', 'unread', { category: 'support' }))).toBe('support')
    expect(getNotificationVisualKind(n(4, null, 'recharge.credited', 'read', { category: 'system' }))).toBe('system')
  })

  it('partitions groups into today and earlier sections and formats relative timestamps', () => {
    const now = new Date(2027, 0, 1, 16, 30, 0).getTime()
    const justNowIso = new Date(now - 20_000).toISOString()
    const tenMinAgoIso = new Date(now - 10 * 60_000).toISOString()
    const earlierTodayIso = new Date(2027, 0, 1, 9, 5, 0).toISOString()
    const lastYearIso = new Date(2026, 11, 28, 11, 31, 0).toISOString()

    expect(formatRelativeNotificationTime(justNowIso, now)).toBe('刚刚')
    expect(formatRelativeNotificationTime(tenMinAgoIso, now)).toBe('10 分钟前')
    expect(formatRelativeNotificationTime(earlierTodayIso, now)).toBe('09:05')
    expect(formatRelativeNotificationTime(lastYearIso, now)).toBe('12月28日')

    const groups = groupNotificationsByOrder([
      n(1, null, 'benefit.newyear_2027_traffic_reset_granted', 'unread', { createdAt: justNowIso }),
      n(2, null, 'recharge.credited', 'read', { createdAt: lastYearIso }),
    ])
    const sections = partitionGroupsByTime(groups, now)
    expect(sections.map((s) => ({ id: s.id, label: s.label, ids: s.groups.map((g) => g.latest.id) }))).toEqual([
      { id: 'today', label: '今天', ids: [1] },
      { id: 'earlier', label: '更早', ids: [2] },
    ])
  })

  it('flags action-required only while the latest event is unread', () => {
    const [pending] = groupNotificationsByOrder([n(1, 9, 'order.remedy_proposed_buyer')])
    expect(isActionRequired(pending)).toBe(true)
    const [read] = groupNotificationsByOrder(markGroupRead([n(1, 9, 'order.remedy_proposed_buyer')], [1]))
    expect(isActionRequired(read)).toBe(false)
  })
})
