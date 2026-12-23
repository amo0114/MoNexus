import { BUSINESS_TIME_ZONE } from '../../utils/datetime'

/** Messages within 5 minutes on the same Asia/Shanghai calendar day merge under one divider. */
export const CHAT_TIME_GROUP_GAP_MS = 5 * 60 * 1000

interface ShanghaiDateParts {
  year: number
  month: number
  day: number
  hour: string
  minute: string
  ms: number
}

const shanghaiPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function toShanghaiParts(value: string | Date): ShanghaiDateParts | null {
  const date = value instanceof Date ? value : new Date(value)
  const ms = date.getTime()
  if (Number.isNaN(ms)) return null
  const parts = shanghaiPartsFormatter.formatToParts(date)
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
  return { year, month, day, hour, minute, ms }
}

function isSameShanghaiDay(a: ShanghaiDateParts, b: ShanghaiDateParts): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day
}

/**
 * Formats a centered chat time divider strictly in `Asia/Shanghai` business time
 * without altering global `formatTime` / `formatDateTime`.
 * - Same Shanghai day: `HH:mm`
 * - Yesterday in Shanghai: `昨天 HH:mm`
 * - Earlier this year: `M月D日 HH:mm`
 * - Previous years: `YYYY年M月D日 HH:mm`
 */
export function formatChatDividerTime(iso: string, now: Date = new Date()): string {
  const msg = toShanghaiParts(iso)
  if (!msg) return iso
  const ref = toShanghaiParts(now)
  if (!ref) return `${msg.year}年${msg.month}月${msg.day}日 ${msg.hour}:${msg.minute}`

  const refUtcDay = Date.UTC(ref.year, ref.month - 1, ref.day)
  const msgUtcDay = Date.UTC(msg.year, msg.month - 1, msg.day)
  const dayDiff = Math.round((refUtcDay - msgUtcDay) / 86_400_000)

  if (dayDiff === 0) return `${msg.hour}:${msg.minute}`
  if (dayDiff === 1) return `昨天 ${msg.hour}:${msg.minute}`
  if (msg.year === ref.year) return `${msg.month}月${msg.day}日 ${msg.hour}:${msg.minute}`
  return `${msg.year}年${msg.month}月${msg.day}日 ${msg.hour}:${msg.minute}`
}

/**
 * Returns true when a new centered time divider must appear before `currentIso`:
 * - Always true for the first item (`anchorIso` missing) or unparseable timestamps.
 * - Always true when crossing an `Asia/Shanghai` calendar day (even if `< 5 min` apart).
 * - True when `currentIso - anchorIso >= 5 min` or timestamps move backwards.
 */
export function shouldShowChatTimeDivider(
  anchorIso: string | null | undefined,
  currentIso: string,
): boolean {
  if (!anchorIso) return true
  const anchor = toShanghaiParts(anchorIso)
  const current = toShanghaiParts(currentIso)
  if (!anchor || !current) return true
  if (!isSameShanghaiDay(anchor, current)) return true
  const delta = current.ms - anchor.ms
  return delta < 0 || delta >= CHAT_TIME_GROUP_GAP_MS
}

/**
 * Computes optional centered time divider labels for an ordered chat list.
 * Groups consecutive messages within 5 minutes of the active divider on the same
 * `Asia/Shanghai` calendar day, forcing a new divider across calendar days.
 */
export function computeChatTimeDividers<T>(
  items: readonly T[],
  getIso: (item: T) => string,
  now: Date = new Date(),
): Array<string | null> {
  const dividers: Array<string | null> = []
  let activeAnchorIso: string | null = null
  for (const item of items) {
    const iso = getIso(item)
    if (shouldShowChatTimeDivider(activeAnchorIso, iso)) {
      dividers.push(formatChatDividerTime(iso, now))
      activeAnchorIso = iso
    } else {
      dividers.push(null)
    }
  }
  return dividers
}
