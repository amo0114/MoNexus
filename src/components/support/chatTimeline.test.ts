import { describe, expect, it } from 'vitest'
import {
  CHAT_TIME_GROUP_GAP_MS,
  computeChatTimeDividers,
  formatChatDividerTime,
  shouldShowChatTimeDivider,
} from './chatTimeline'
import { formatTime } from './supportLabels'

describe('chatTimeline (Asia/Shanghai centered dividers & 5-minute grouping)', () => {
  // Reference "now": 2026-12-23 14:00:00 Asia/Shanghai (06:00:00 UTC)
  const now = new Date('2026-12-23T06:00:00.000Z')

  it('formats same Shanghai day, yesterday, same year, and prior years strictly in Asia/Shanghai', () => {
    // 2026-12-23 10:05 Shanghai -> HH:mm
    expect(formatChatDividerTime('2026-12-23T02:05:00.000Z', now)).toBe('10:05')
    // 2026-12-22 16:15 UTC = 2026-12-23 00:15 Shanghai (still today in Shanghai, even though UTC date is yesterday!)
    expect(formatChatDividerTime('2026-12-22T16:15:00.000Z', now)).toBe('00:15')
    // 2026-12-22 15:55 UTC = 2026-12-22 23:55 Shanghai -> yesterday
    expect(formatChatDividerTime('2026-12-22T15:55:00.000Z', now)).toBe('昨天 23:55')
    // Earlier in 2026 -> M月D日 HH:mm
    expect(formatChatDividerTime('2026-11-05T03:30:00.000Z', now)).toBe('11月5日 11:30')
    // Previous year -> YYYY年M月D日 HH:mm
    expect(formatChatDividerTime('2025-12-31T15:59:00.000Z', now)).toBe('2025年12月31日 23:59')
  })

  it('merges messages within 5 minutes on the same Shanghai day and splits at >= 5 minutes', () => {
    expect(CHAT_TIME_GROUP_GAP_MS).toBe(5 * 60 * 1000)

    const items = [
      { id: 1, createdAt: '2026-12-23T02:00:00.000Z' }, // 10:00 -> divider
      { id: 2, createdAt: '2026-12-23T02:02:30.000Z' }, // 10:02 (+2.5m) -> merged
      { id: 3, createdAt: '2026-12-23T02:04:59.000Z' }, // 10:04 (+4m59s) -> merged
      { id: 4, createdAt: '2026-12-23T02:05:00.000Z' }, // 10:05 (+5m from 10:00 anchor) -> new divider
      { id: 5, createdAt: '2026-12-23T02:08:00.000Z' }, // 10:08 (+3m from 10:05 anchor) -> merged
    ]

    expect(computeChatTimeDividers(items, (item) => item.createdAt, now)).toEqual([
      '10:00',
      null,
      null,
      '10:05',
      null,
    ])
  })

  it('forces a new time divider across Asia/Shanghai midnight even when messages are < 5 minutes apart', () => {
    // 23:59 Shanghai -> 00:01 next day Shanghai (only 2 minutes apart)
    const beforeMidnight = '2026-12-22T15:59:00.000Z'
    const afterMidnight = '2026-12-22T16:01:00.000Z'

    expect(shouldShowChatTimeDivider(beforeMidnight, afterMidnight)).toBe(true)
    expect(
      computeChatTimeDividers(
        [{ createdAt: beforeMidnight }, { createdAt: afterMidnight }],
        (item) => item.createdAt,
        now,
      ),
    ).toEqual(['昨天 23:59', '00:01'])
  })

  it('does not alter global supportLabels.formatTime output', () => {
    expect(formatTime('2026-12-23T02:05:00.000Z')).toMatch(/2026\/12\/23\s+10:05/)
  })
})
