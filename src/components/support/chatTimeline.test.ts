import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CHAT_TIME_GROUP_GAP_MS,
  computeChatTimeDividers,
  formatChatDividerTime,
  shouldShowChatTimeDivider,
} from './chatTimeline'
import { formatTime } from './supportLabels'

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  }
  const [l1, l2] = [lum(hexA), lum(hexB)].sort((a, b) => b - a)
  return (l1 + 0.05) / (l2 + 0.05)
}

function readBlockTokens(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`Missing CSS selector block: ${selector}`)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  const block = css.slice(open + 1, close)
  const out: Record<string, string> = {}
  for (const match of block.matchAll(/(--color-[a-z-]+)\s*:\s*(#[0-9A-Fa-f]{6})\b/g)) {
    out[match[1]] = match[2]
  }
  return out
}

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

  it('P2-02: guarantees WCAG AA (>= 4.5:1) normal-text contrast for chat mine bubble and action links across all 4 themes', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'src/styles/10-tokens.css'), 'utf8')
    const themesCss = readFileSync(resolve(process.cwd(), 'src/styles/80-themes.css'), 'utf8')
    const themes = [
      { name: 'light', tokens: readBlockTokens(tokensCss, ':root {') },
      { name: 'dark', tokens: readBlockTokens(tokensCss, ':root[data-theme="dark"] {') },
      { name: 'soft', tokens: readBlockTokens(themesCss, ':root[data-theme="soft"] {') },
      { name: 'ink', tokens: readBlockTokens(themesCss, ':root[data-theme="ink"] {') },
    ]
    for (const { name, tokens } of themes) {
      const bubbleRatio = contrastRatio(tokens['--color-chat-mine-bg'], tokens['--color-chat-mine-text'])
      const actionBgRatio = contrastRatio(tokens['--color-chat-action'], tokens['--color-background'])
      const actionSurfaceRatio = contrastRatio(tokens['--color-chat-action'], tokens['--color-surface'])
      expect(bubbleRatio, `${name}: chat-mine-bg vs chat-mine-text`).toBeGreaterThanOrEqual(4.5)
      expect(actionBgRatio, `${name}: chat-action vs background`).toBeGreaterThanOrEqual(4.5)
      expect(actionSurfaceRatio, `${name}: chat-action vs surface`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
