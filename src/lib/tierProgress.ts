import type { TierResponse } from '../api/points'

export interface TierProgressMetrics {
  currentThreshold: number
  nextThreshold: number | null
  progressPct: number
  progressLabel: string
  spokenProgress: string
  isMaxTier: boolean
}

/**
 * Shared tier progression math (used by ProfilePage/MemberTierCard via
 * ExperienceProgressBar and desktop UserAvatarHoverCard) so both surfaces
 * always report the exact same 0–100% progress within the active tier span.
 */
export function computeTierProgress(tierData: TierResponse | null): TierProgressMetrics {
  if (!tierData) {
    return {
      currentThreshold: 0,
      nextThreshold: null,
      progressPct: 0,
      progressLabel: '0%',
      spokenProgress: '0%',
      isMaxTier: false,
    }
  }

  const { tier, lifetimeEarnedPoints, thresholds, nextTier } = tierData

  let currentThreshold = 0
  if (tier === 'silver') currentThreshold = thresholds.silver
  else if (tier === 'gold') currentThreshold = thresholds.gold
  else if (tier === 'platinum') currentThreshold = thresholds.platinum

  let nextThreshold: number | null = null
  if (nextTier === 'silver') nextThreshold = thresholds.silver
  else if (nextTier === 'gold') nextThreshold = thresholds.gold
  else if (nextTier === 'platinum') nextThreshold = thresholds.platinum

  const isMaxTier = !nextTier || nextThreshold === null
  let progressPct = 100
  if (!isMaxTier && nextThreshold !== null) {
    const span = nextThreshold - currentThreshold
    if (span > 0) {
      progressPct = Math.max(0, Math.min(100, (lifetimeEarnedPoints - currentThreshold) * 100 / span))
    } else {
      progressPct = 0
    }
  }

  // Scale before division so an exact integer such as 29% never floors to 28%.
  const progressLabel = progressPct > 0 && progressPct < 1 ? '<1%' : Math.floor(progressPct) + '%'
  return {
    currentThreshold,
    nextThreshold,
    progressPct,
    progressLabel,
    spokenProgress: progressLabel === '<1%' ? '不足 1%' : progressLabel,
    isMaxTier,
  }
}
