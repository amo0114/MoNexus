import type { TierResponse } from '../api/points'

export interface TierProgressMetrics {
  currentThreshold: number
  nextThreshold: number | null
  progressPct: number
  roundedPct: number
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
      roundedPct: 0,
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
      progressPct = Math.max(0, Math.min(100, ((lifetimeEarnedPoints - currentThreshold) / span) * 100))
    } else {
      progressPct = 0
    }
  }

  return {
    currentThreshold,
    nextThreshold,
    progressPct,
    roundedPct: Math.round(progressPct),
    isMaxTier,
  }
}
