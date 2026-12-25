import { BUSINESS_TIME_ZONE } from '../../utils/datetime'
import { categoryLabel } from './supportLabels'
import type { PreSalesBuyerListItem, TicketSummary, UnifiedInboxItem } from '../../types/support'

export interface ImStatusPrefix {
  label: '已介入' | '等待人工' | '待确认' | '已关闭'
  tone: 'warning' | 'success' | 'muted'
}

interface ShanghaiParts {
  year: number
  month: number
  day: number
  hour: string
  minute: string
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

const shanghaiFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function toShanghaiParts(value: string | Date): ShanghaiParts | null {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = shanghaiFormatter.formatToParts(date)
  let year = 0
  let month = 0
  let day = 0
  let hour = '00'
  let minute = '00'
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
    else if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value
    else if (part.type === 'minute') minute = part.value
  }
  return { year, month, day, hour, minute }
}

/**
 * Compact IM-list relative timestamp strictly in `Asia/Shanghai` business time,
 * keeping global `formatTime` / `formatDateTime` completely untouched:
 * - Same Shanghai day: `HH:mm`
 * - Yesterday in Shanghai: `昨天`
 * - 2–6 days ago in Shanghai: `周X`
 * - Earlier in the same Shanghai year (or minor future skew same year): `M月D日`
 * - Different Shanghai year: `YYYY/M/D`
 */
export function formatImRelativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return ''
  const msg = toShanghaiParts(iso)
  if (!msg) return ''
  const ref = toShanghaiParts(now)
  if (!ref) return `${msg.year}/${msg.month}/${msg.day}`

  const refUtcDay = Date.UTC(ref.year, ref.month - 1, ref.day)
  const msgUtcDay = Date.UTC(msg.year, msg.month - 1, msg.day)
  const dayDiff = Math.round((refUtcDay - msgUtcDay) / 86_400_000)

  if (dayDiff === 0) return `${msg.hour}:${msg.minute}`
  if (dayDiff === 1) return '昨天'
  if (dayDiff >= 2 && dayDiff <= 6) {
    const weekday = new Date(msgUtcDay).getUTCDay()
    return WEEKDAY_LABELS[weekday] ?? `${msg.month}月${msg.day}日`
  }
  if (msg.year === ref.year) return `${msg.month}月${msg.day}日`
  return `${msg.year}/${msg.month}/${msg.day}`
}

/** Formats unread counts for compact IM badges (`1`–`99`, `99+`, or `null` when <= 0). */
export function formatUnreadBadge(count: number | null | undefined): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return null
  return count > 99 ? '99+' : String(Math.floor(count))
}

/**
 * Returns at most ONE priority status prefix for a support ticket row (`已介入`/`等待人工`/`待确认`/`已关闭`).
 */
export function getTicketStatusPrefix(
  ticket: Pick<TicketSummary, 'channel' | 'status' | 'escalatedAt' | 'receptionStatus'>,
): ImStatusPrefix | null {
  if (ticket.status === 'closed') return { label: '已关闭', tone: 'muted' }
  if (ticket.escalatedAt) return { label: '已介入', tone: 'warning' }
  if (ticket.status === 'resolved') return { label: '待确认', tone: 'success' }
  if (ticket.channel === 'merchant' && ticket.receptionStatus === 'waiting_human') {
    return { label: '等待人工', tone: 'warning' }
  }
  return null
}

/**
 * Returns at most ONE priority status prefix for a pre-sales conversation row (`等待人工`/`已关闭`).
 */
export function getPreSalesStatusPrefix(
  conv: Pick<PreSalesBuyerListItem, 'status' | 'receptionStatus'>,
): ImStatusPrefix | null {
  if (conv.status === 'closed') return { label: '已关闭', tone: 'muted' }
  if (conv.receptionStatus === 'waiting_human') return { label: '等待人工', tone: 'warning' }
  return null
}

/**
 * Returns at most ONE priority status prefix for a unified inbox row across pre-sales, after-sales, and platform.
 */
export function getUnifiedInboxStatusPrefix(
  item: Pick<UnifiedInboxItem, 'channel' | 'status' | 'escalatedAt' | 'receptionStatus'>,
): ImStatusPrefix | null {
  if (item.channel === 'pre_sales') {
    if (item.status === 'closed') return { label: '已关闭', tone: 'muted' }
    if (item.receptionStatus === 'waiting_human') return { label: '等待人工', tone: 'warning' }
    return null
  }
  if (item.status === 'closed') return { label: '已关闭', tone: 'muted' }
  if (item.escalatedAt) return { label: '已介入', tone: 'warning' }
  if (item.status === 'resolved') return { label: '待确认', tone: 'success' }
  if (item.channel === 'after_sales' && item.receptionStatus === 'waiting_human') {
    return { label: '等待人工', tone: 'warning' }
  }
  return null
}

/** Resolve single-line public preview fallback for a unified inbox row. */
export function resolveUnifiedInboxPreview(item: UnifiedInboxItem): string {
  const raw = item.lastMessage?.preview?.trim()
  if (raw) return raw
  if (item.lastMessage?.hasAttachments) return '[图片]'
  if (item.lastMessage) return '[消息]'
  if (item.channel === 'pre_sales') {
    return item.sourceProduct ? `商品：${item.sourceProduct.name}` : '店铺售前咨询'
  }
  return `${categoryLabel(item.category ?? 'other')} · ${item.businessNo}`
}
