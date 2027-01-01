import { businessDayStartUtc } from './businessTime.js'

export type Festival2027Phase = 'off' | 'yuandan' | 'spring_prelude' | 'spring_festival'

export interface Festival2027State {
  enabled: boolean
  campaignId: 'suisijie_2027'
  serverNow: string
  phase: Festival2027Phase
  nextTransitionAt: string | null
}

// Asia/Shanghai left-closed right-open schedule:
// - 2027-01-01 00:00 ~ 2027-01-04 00:00: 元旦迎新 (Jan 1 - Jan 3 inclusive)
// - 2027-01-04 00:00 ~ 2027-02-06 00:00: 喜迎丁未 · 三羊开泰 (Jan 4 - Feb 5 inclusive)
// - 2027-02-06 00:00 ~ 2027-02-21 00:00: 丁未新春 · 三羊开泰 (Feb 6 - Feb 20 Lantern Festival inclusive)
// - >= 2027-02-21 00:00: off
export const FESTIVAL_2027_BOUNDARIES = {
  yuandanStart: businessDayStartUtc('2027-01-01'),
  springPreludeStart: businessDayStartUtc('2027-01-04'),
  springFestivalStart: businessDayStartUtc('2027-02-06'),
  endExclusive: businessDayStartUtc('2027-02-21'),
} as const

export function resolveFestival2027Phase(now: Date = new Date()): {
  phase: Festival2027Phase
  nextTransitionAt: string | null
} {
  const ms = now.getTime()
  if (ms < FESTIVAL_2027_BOUNDARIES.yuandanStart.getTime()) {
    return { phase: 'off', nextTransitionAt: FESTIVAL_2027_BOUNDARIES.yuandanStart.toISOString() }
  }
  if (ms < FESTIVAL_2027_BOUNDARIES.springPreludeStart.getTime()) {
    return { phase: 'yuandan', nextTransitionAt: FESTIVAL_2027_BOUNDARIES.springPreludeStart.toISOString() }
  }
  if (ms < FESTIVAL_2027_BOUNDARIES.springFestivalStart.getTime()) {
    return { phase: 'spring_prelude', nextTransitionAt: FESTIVAL_2027_BOUNDARIES.springFestivalStart.toISOString() }
  }
  if (ms < FESTIVAL_2027_BOUNDARIES.endExclusive.getTime()) {
    return { phase: 'spring_festival', nextTransitionAt: FESTIVAL_2027_BOUNDARIES.endExclusive.toISOString() }
  }
  return { phase: 'off', nextTransitionAt: null }
}

export function getFestival2027State(enabled: boolean, now: Date = new Date()): Festival2027State {
  if (!enabled) {
    return {
      enabled: false,
      campaignId: 'suisijie_2027',
      serverNow: now.toISOString(),
      phase: 'off',
      nextTransitionAt: null,
    }
  }
  const resolved = resolveFestival2027Phase(now)
  return {
    enabled: true,
    campaignId: 'suisijie_2027',
    serverNow: now.toISOString(),
    phase: resolved.phase,
    nextTransitionAt: resolved.nextTransitionAt,
  }
}
