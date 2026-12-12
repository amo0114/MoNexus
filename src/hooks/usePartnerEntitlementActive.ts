import { useEffect, useReducer } from 'react'
import type { MerchantPartnerProjection } from '../types/merchandising'

/**
 * Maximum safe 32-bit signed delay for browser `setTimeout` (~24.85 days).
 * Delays beyond this value overflow to 1ms in browsers, so longer partner
 * entitlements (e.g. 30d / 365d) are scheduled in bounded chunks.
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/**
 * Parse a partner entitlement's `validUntil` timestamp.
 * Returns `null` when missing or unparseable (fail-closed).
 */
export function parsePartnerExpiry(
  merchantPartner: MerchantPartnerProjection | null | undefined,
): number | null {
  if (!merchantPartner || typeof merchantPartner.validUntil !== 'string') return null
  const expiry = Date.parse(merchantPartner.validUntil)
  return Number.isFinite(expiry) ? expiry : null
}

/**
 * Deterministic, fail-closed entitlement check (AC-MERCH-021).
 *
 * Active only when a partner projection exists AND `validUntil` parses to a
 * finite timestamp strictly after `now`. Missing projection, unparseable /
 * invalid date, already expired, or exactly-at-`now` are all inactive. `now`
 * is injectable so tests are exact and never depend on wall-clock drift.
 */
export function isPartnerEntitlementActive(
  merchantPartner: MerchantPartnerProjection | null | undefined,
  now: number = Date.now(),
): boolean {
  const expiry = parsePartnerExpiry(merchantPartner)
  if (expiry === null) return false
  return expiry > now
}

/**
 * Subscribe to a single future expiry instant using bounded `setTimeout` chunks
 * plus `visibilitychange` / `pageshow` recovery for backgrounded tabs and BFCache.
 *
 * Never schedules a timer for non-finite or already-elapsed timestamps.
 */
export function subscribeExpiry(expiryMs: number | null, onExpire: () => void): () => void {
  if (expiryMs === null || !Number.isFinite(expiryMs) || typeof window === 'undefined') {
    return () => {}
  }
  if (expiryMs <= Date.now()) {
    return () => {}
  }

  let timer: number | null = null
  let disposed = false
  let fired = false

  const clearTimer = () => {
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
  }

  const triggerExpire = () => {
    if (disposed || fired) return
    fired = true
    clearTimer()
    onExpire()
  }

  const schedule = () => {
    clearTimer()
    if (disposed || fired) return
    const remaining = expiryMs - Date.now()
    if (!Number.isFinite(remaining) || remaining <= 0) {
      triggerExpire()
      return
    }
    timer = window.setTimeout(schedule, Math.min(remaining, MAX_TIMER_DELAY_MS))
  }

  const handleWake = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    schedule()
  }

  schedule()

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleWake)
  }
  window.addEventListener('pageshow', handleWake)

  return () => {
    disposed = true
    clearTimer()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleWake)
    }
    window.removeEventListener('pageshow', handleWake)
  }
}

/**
 * Reactive partner entitlement check (AC-MERCH-021).
 *
 * Evaluates strictly against current time on render and re-renders automatically
 * once `validUntil` elapses (including across >24.85d durations and tab sleep).
 */
export function usePartnerEntitlementActive(
  merchantPartner: MerchantPartnerProjection | null | undefined,
): boolean {
  const [, refresh] = useReducer((value: number) => value + 1, 0)
  const validUntil = merchantPartner?.validUntil ?? null
  const renderedActive = isPartnerEntitlementActive(merchantPartner)

  useEffect(() => {
    if (!renderedActive) return
    const expiry = validUntil ? Date.parse(validUntil) : Number.NaN
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      // Entitlement expired between render and passive effect commit: force an
      // immediate re-render so the rendered active state never lingers stale.
      refresh()
      return
    }
    return subscribeExpiry(expiry, refresh)
  }, [renderedActive, validUntil])

  return renderedActive
}
