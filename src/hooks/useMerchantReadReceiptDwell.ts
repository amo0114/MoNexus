import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { getElement2DVisibilityState, isElementActuallyVisibleIn2D } from '../utils/viewportVisibility'

export const MERCHANT_READ_RECEIPT_DWELL_MS = 800
const OCCLUSION_REVERIFY_INTERVAL_MS = 200
const OCCLUDED_RECOVERY_POLL_MS = 250
const RETRY_COOLDOWN_MS = 3000
const SHEET_ENTRANCE_RECHECK_MS = 350

export interface MerchantReceiptCandidate {
  id: number
  eligible: boolean
}

export type MerchantReceiptCommitResult = 'ok' | 'ignored' | 'retryable' | 'fatal' | void

export interface UseMerchantReadReceiptDwellOptions {
  /** Unique scope for the active open conversation/session (null when closed or unloaded). */
  scopeKey: string | null
  /** Must be true only when conversation is loaded, `receiptEffectiveAt` is non-null, and viewer holds public-receipt authority. */
  enabled: boolean
  /** Pause and reset continuous dwell clocks while a modal/confirm dialog occludes the panel. */
  blocked?: boolean
  /** Candidate messages in the active conversation (`eligible` already mirrors server eligibility & cutoff). */
  candidates: readonly MerchantReceiptCandidate[]
  /** Primary inner scrollable thread container (used as explicit clipping ancestor + scroll/resize source). */
  scrollContainerRef: RefObject<HTMLElement | null>
  /** Minimum continuous unoccluded 2D visibility dwell before committing `publicReceiptMessageId`. */
  dwellMs?: number
  /** Commits `publicReceiptMessageId` via merchant `/read` API. */
  onCommitReceipt: (publicReceiptMessageId: number) => Promise<MerchantReceiptCommitResult> | MerchantReceiptCommitResult
  /** Optional callback invoked once when server returns `'ignored'` (stale epoch / bystander); dwell stays halted until `scopeKey` changes. */
  onReceiptIgnored?: (publicReceiptMessageId: number) => void
}

/**
 * Shared ~800ms continuous 2D real-visibility + occlusion dwell gate for merchant pre-sales
 * and after-sales chat panels (`tasks.md` 3.1 / `specs/cs-read-receipts/spec.md`).
 *
 * Guarantees:
 * - Never submits `publicReceiptMessageId` when tab is hidden, `enabled` is false (e.g. kill-switch
 *   off / `receiptEffectiveAt === null`), `blocked` is true (dialog open), or target bubble is
 *   clipped/offscreen/occluded in 2D.
 * - Tracks continuous visibility per eligible message ID; hiding tab, scrolling out of view,
 *   opening an occluding dialog/overlay, or switching/closing conversation immediately cancels
 *   in-progress dwell clocks.
 * - Commits monotonically (highest dwelled ID in a single call) and suppresses duplicate commits.
 */
export function useMerchantReadReceiptDwell({
  scopeKey,
  enabled,
  blocked = false,
  candidates,
  scrollContainerRef,
  dwellMs = MERCHANT_READ_RECEIPT_DWELL_MS,
  onCommitReceipt,
  onReceiptIgnored,
}: UseMerchantReadReceiptDwellOptions) {
  const elementsRef = useRef<Map<number, HTMLElement>>(new Map())
  const visibleSinceRef = useRef<Map<number, number>>(new Map())
  const committedIdRef = useRef(0)
  const inFlightIdRef = useRef(0)
  const retryAfterMsRef = useRef(0)
  const haltedRef = useRef(false)
  const scopeGenRef = useRef(0)
  const prevScopeKeyRef = useRef<string | null>(scopeKey)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const entranceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const observerRef = useRef<IntersectionObserver | null>(null)
  const evaluateRef = useRef<() => void>(() => {})

  const onCommitRef = useRef(onCommitReceipt)
  onCommitRef.current = onCommitReceipt
  const onReceiptIgnoredRef = useRef(onReceiptIgnored)
  onReceiptIgnoredRef.current = onReceiptIgnored
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const dwellMsRef = useRef(dwellMs)
  dwellMsRef.current = dwellMs

  const eligibleIds = useMemo(() => {
    const ids: number[] = []
    for (const c of candidates) {
      if (c.eligible && Number.isSafeInteger(c.id) && c.id > 0) {
        ids.push(c.id)
      }
    }
    return ids
  }, [candidates])
  const eligibleIdsKey = eligibleIds.join(',')
  const eligibleIdsRef = useRef<number[]>(eligibleIds)
  eligibleIdsRef.current = eligibleIds

  const clearTimers = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (entranceTimerRef.current !== null) {
      clearTimeout(entranceTimerRef.current)
      entranceTimerRef.current = null
    }
  }, [])

  // Synchronous full reset whenever conversation/session scope changes (including sheet close).
  // Do NOT wipe `elementsRef` here: React detaches/reattaches inline refs during commit, and
  // `evaluate()` already ignores disconnected elements and IDs outside the current scope.
  if (prevScopeKeyRef.current !== scopeKey) {
    prevScopeKeyRef.current = scopeKey
    scopeGenRef.current += 1
    committedIdRef.current = 0
    inFlightIdRef.current = 0
    retryAfterMsRef.current = 0
    haltedRef.current = false
    visibleSinceRef.current.clear()
    clearTimers()
  }

  const registerMessageElement = useCallback((messageId: number, el: HTMLElement | null) => {
    const prev = elementsRef.current.get(messageId)
    if (prev === el) return
    if (prev && observerRef.current) {
      observerRef.current.unobserve(prev)
    }
    if (el) {
      elementsRef.current.set(messageId, el)
      if (observerRef.current) {
        observerRef.current.observe(el)
      }
    } else {
      elementsRef.current.delete(messageId)
      // Do NOT clear `visibleSinceRef` here: React calls `ref(null)` followed immediately by
      // `ref(el)` on every parent re-render with inline ref callbacks; genuine unmounts are
      // pruned by `evaluate()` when `elementsRef.get(id)` is missing or disconnected.
    }
  }, [])

  const evaluate = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }

    const activeScope = prevScopeKeyRef.current
    const isDocHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
    if (!activeScope || !enabledRef.current || blockedRef.current || isDocHidden || haltedRef.current) {
      visibleSinceRef.current.clear()
      return
    }

    const now = Date.now()
    const floorId = Math.max(committedIdRef.current, inFlightIdRef.current)
    const eligibleSet = new Set<number>()
    for (const id of eligibleIdsRef.current) {
      if (id > floorId) eligibleSet.add(id)
    }

    // Prune messages no longer eligible or already committed/in-flight.
    for (const trackedId of [...visibleSinceRef.current.keys()]) {
      if (!eligibleSet.has(trackedId)) {
        visibleSinceRef.current.delete(trackedId)
      }
    }

    if (eligibleSet.size === 0) return

    const extraClip = [scrollContainerRef.current]
    const requiredDwell = dwellMsRef.current
    let readyHighestId = 0
    let soonestNextCheckMs: number | null = null
    let hasGeometricallyVisibleOccluded = false

    for (const id of eligibleSet) {
      const el = elementsRef.current.get(id) ?? null
      const visState = getElement2DVisibilityState(el, { extraClipAncestors: extraClip })
      if (visState !== 'visible') {
        visibleSinceRef.current.delete(id)
        if (visState === 'occluded') {
          hasGeometricallyVisibleOccluded = true
        }
        continue
      }
      let since = visibleSinceRef.current.get(id)
      if (since === undefined) {
        since = now
        visibleSinceRef.current.set(id, since)
      }
      const elapsed = now - since
      if (elapsed >= requiredDwell) {
        if (id > readyHighestId) readyHighestId = id
      } else {
        const remaining = requiredDwell - elapsed
        // Periodic re-verify during dwell catches DOM overlays/modals that mount without scroll/resize.
        const stepDelay = Math.min(remaining, OCCLUSION_REVERIFY_INTERVAL_MS)
        if (soonestNextCheckMs === null || stepDelay < soonestNextCheckMs) {
          soonestNextCheckMs = stepDelay
        }
      }
    }

    if (readyHighestId > 0) {
      if (now < retryAfterMsRef.current) {
        const waitRetry = retryAfterMsRef.current - now
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          evaluateRef.current()
        }, Math.min(waitRetry, OCCLUSION_REVERIFY_INTERVAL_MS))
        return
      }

      // Final synchronous re-verification of the target right before network dispatch.
      const targetEl = elementsRef.current.get(readyHighestId) ?? null
      if (!isElementActuallyVisibleIn2D(targetEl, { extraClipAncestors: extraClip })) {
        visibleSinceRef.current.delete(readyHighestId)
        evaluateRef.current()
        return
      }

      const reqScopeGen = scopeGenRef.current
      const commitId = readyHighestId
      inFlightIdRef.current = commitId
      for (const trackedId of [...visibleSinceRef.current.keys()]) {
        if (trackedId <= commitId) visibleSinceRef.current.delete(trackedId)
      }

      void Promise.resolve(onCommitRef.current(commitId))
        .then((outcome) => {
          if (scopeGenRef.current !== reqScopeGen) return
          if (inFlightIdRef.current === commitId) inFlightIdRef.current = 0
          if (outcome === 'fatal') {
            haltedRef.current = true
            visibleSinceRef.current.clear()
            clearTimers()
            return
          }
          if (outcome === 'ignored') {
            haltedRef.current = true
            visibleSinceRef.current.clear()
            clearTimers()
            onReceiptIgnoredRef.current?.(commitId)
            return
          }
          if (outcome === 'retryable') {
            retryAfterMsRef.current = Date.now() + RETRY_COOLDOWN_MS
            evaluateRef.current()
            return
          }
          if (commitId > committedIdRef.current) {
            committedIdRef.current = commitId
          }
          retryAfterMsRef.current = 0
          evaluateRef.current()
        })
        .catch(() => {
          if (scopeGenRef.current !== reqScopeGen) return
          if (inFlightIdRef.current === commitId) inFlightIdRef.current = 0
          retryAfterMsRef.current = Date.now() + RETRY_COOLDOWN_MS
          evaluateRef.current()
        })
    }

    const nextCheckDelay =
      soonestNextCheckMs !== null
        ? soonestNextCheckMs
        : hasGeometricallyVisibleOccluded
          ? OCCLUDED_RECOVERY_POLL_MS
          : null

    if (nextCheckDelay !== null) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        evaluateRef.current()
      }, Math.max(10, nextCheckDelay))
    }
  }, [scrollContainerRef, clearTimers])

  evaluateRef.current = evaluate

  useEffect(() => {
    if (!scopeKey || !enabled || blocked || haltedRef.current) {
      visibleSinceRef.current.clear()
      clearTimers()
      return
    }

    const triggerEvaluate = () => {
      evaluateRef.current()
    }

    // Observe registered eligible bubbles so CSS slide-in animations (SideSheet) or layout shifts
    // entering the viewport immediately trigger dwell evaluation.
    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(
        () => {
          triggerEvaluate()
        },
        { root: null, threshold: [0, 0.25, 0.5, 1] },
      )
      observerRef.current = io
      for (const el of elementsRef.current.values()) {
        io.observe(el)
      }
    }

    let ro: ResizeObserver | null = null
    const scrollEl = scrollContainerRef.current
    if (typeof ResizeObserver === 'function' && scrollEl) {
      ro = new ResizeObserver(() => {
        triggerEvaluate()
      })
      ro.observe(scrollEl)
    }

    const sheetSurface = scrollEl?.closest('[data-sheet-surface]') ?? null
    const vv = typeof window !== 'undefined' ? window.visualViewport : null

    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', triggerEvaluate, { capture: true, passive: true })
      window.addEventListener('resize', triggerEvaluate, { passive: true })
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', triggerEvaluate)
    }
    if (vv) {
      vv.addEventListener('resize', triggerEvaluate)
      vv.addEventListener('scroll', triggerEvaluate)
    }
    if (sheetSurface) {
      sheetSurface.addEventListener('animationend', triggerEvaluate)
      sheetSurface.addEventListener('transitionend', triggerEvaluate)
    }

    // Initial evaluation + one post-entrance-animation fallback check for SideSheet slide-in.
    triggerEvaluate()
    if (visibleSinceRef.current.size === 0 && eligibleIdsRef.current.length > 0) {
      entranceTimerRef.current = setTimeout(() => {
        entranceTimerRef.current = null
        triggerEvaluate()
      }, SHEET_ENTRANCE_RECHECK_MS)
    }

    return () => {
      clearTimers()
      if (io) {
        io.disconnect()
        if (observerRef.current === io) observerRef.current = null
      }
      if (ro) ro.disconnect()
      if (typeof window !== 'undefined') {
        window.removeEventListener('scroll', triggerEvaluate, { capture: true })
        window.removeEventListener('resize', triggerEvaluate)
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', triggerEvaluate)
      }
      if (vv) {
        vv.removeEventListener('resize', triggerEvaluate)
        vv.removeEventListener('scroll', triggerEvaluate)
      }
      if (sheetSurface) {
        sheetSurface.removeEventListener('animationend', triggerEvaluate)
        sheetSurface.removeEventListener('transitionend', triggerEvaluate)
      }
    }
  }, [scopeKey, enabled, blocked, eligibleIdsKey, scrollContainerRef, clearTimers])

  useEffect(() => {
    const visibleSince = visibleSinceRef.current
    const elements = elementsRef.current
    return () => {
      scopeGenRef.current += 1
      visibleSince.clear()
      elements.clear()
      clearTimers()
    }
  }, [clearTimers])

  return {
    registerMessageElement,
    recheckVisibility: evaluate,
  }
}
