import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'

export interface UseSheetSwipeDismissOptions {
  /** Called when the user crosses the swipe-down distance or velocity threshold. */
  onDismiss: () => void
  /**
   * Optional ref to the sheet surface element so dragging is ignored while the
   * entrance animation (`slideUp`) still controls transform or while closing (`data-state="closed"`).
   */
  surfaceRef?: React.RefObject<HTMLElement | null>
  /**
   * Whether the hosting sheet is currently open (default true for portal-mounted
   * surfaces; pass `open` when available to prevent starting a drag during exit).
   */
  open?: boolean
  /** Disable swipe dismissal (e.g. desktop viewport, SideSheet.locked, or in-flight submission). */
  disabled?: boolean
  /** Minimum downward drag distance in px to dismiss (default 80). */
  distanceThreshold?: number
  /** Minimum downward velocity in px/ms to dismiss on quick flick (default 0.55). */
  velocityThreshold?: number
}

export interface SheetSwipeDismissBinding {
  /** Current drag offset in px (0 when idle). */
  dragY: number
  /** True while actively dragging; disables spring transition for 1:1 tracking. */
  dragging: boolean
  /** Bind ONLY to the dedicated grab-handle zone (`touch-action: none`). */
  handleProps: {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => void
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => void
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => void
    onLostPointerCapture: (e: React.PointerEvent<HTMLElement>) => void
  }
  /** Apply to the sheet surface element. Undefined when idle so CSS rules stay untouched. */
  surfaceStyle: React.CSSProperties | undefined
}

type SwipePhase = 'idle' | 'dragging' | 'settling' | 'dismissing'

const SETTLE_DURATION_MS = 230
const DISMISS_FALLBACK_RESET_MS = 260
/** Maximum idle pause before pointerup that still counts as an active flick. */
const FLICK_RECENCY_MS = 80
const SHEET_ENTER_DURATION_MS = 340

function isEntranceAnimationRunning(el: HTMLElement | null | undefined): boolean {
  if (!el || typeof el.getAnimations !== 'function') return false
  return el.getAnimations().some(
    (anim) =>
      anim.playState === 'running' &&
      'animationName' in anim &&
      (anim as CSSAnimation).animationName === 'slideUp',
  )
}

function readLiveTranslateY(el: HTMLElement): number {
  if (typeof window === 'undefined') return 0
  const tf = window.getComputedStyle(el).transform
  if (!tf || tf === 'none') return 0
  const m3d = tf.match(/^matrix3d\((.+)\)$/)
  if (m3d) {
    const parts = m3d[1].split(',').map(Number)
    return Number.isFinite(parts[13]) ? parts[13] : 0
  }
  const m2d = tf.match(/^matrix\((.+)\)$/)
  if (m2d) {
    const parts = m2d[1].split(',').map(Number)
    return Number.isFinite(parts[5]) ? parts[5] : 0
  }
  return 0
}

/** Evaluates `--ease-standard` = cubic-bezier(0.32, 0.72, 0, 1) at normalized time `t`. */
function evaluateStandardEase(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) * 0.5
    const inv = 1 - mid
    const x = 3 * inv * inv * mid * 0.32 + mid * mid * mid
    if (x < t) lo = mid
    else hi = mid
  }
  const u = (lo + hi) * 0.5
  const inv = 1 - u
  return 3 * inv * inv * u * 0.72 + 3 * inv * u * u + u * u * u
}

/**
 * If a mobile bottom sheet is dismissed mid-`slideUp` entrance, records its current
 * vertical offset in `--sheet-drag-y` so `slideDown` starts from the live visual
 * position instead of jumping upward to `translateY(0)` on the first exit frame.
 *
 * Call ONLY once dismissal is actually committed (`data-state="closed"`), passing
 * `slideUpStartedAtMs` tracked from `slideUp` activation/animationstart (or `null`
 * once `slideUp` finishes), so cancelled interactions like backdrop right-clicks
 * can never leave a stale offset.
 */
export function captureSheetEntranceInterruptOffset(
  el: HTMLElement | null | undefined,
  slideUpStartedAtMs: number | null,
): void {
  if (!el || slideUpStartedAtMs === null || typeof window === 'undefined') return
  if (el.style.getPropertyValue('--sheet-drag-y')) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

  let y = 0
  if (isEntranceAnimationRunning(el)) {
    y = Math.round(readLiveTranslateY(el))
  }
  if (y <= 0) {
    const elapsed = performance.now() - slideUpStartedAtMs
    if (elapsed >= 0 && elapsed < SHEET_ENTER_DURATION_MS && el.offsetHeight > 0) {
      const progress = evaluateStandardEase(elapsed / SHEET_ENTER_DURATION_MS)
      y = Math.round(el.offsetHeight * (1 - progress))
    }
  }
  if (y > 0) {
    el.style.setProperty('--sheet-drag-y', `${y}px`)
  }
}

/**
 * Mobile bottom-sheet swipe-down-to-dismiss gesture bound strictly to a dedicated
 * grab-handle zone so internal `.overflow-y-auto` scrolling stays 100% native and conflict-free.
 * Resets cleanly without dismissing on `pointercancel`, `lostpointercapture`, resize, or `disabled`.
 */
export function useSheetSwipeDismiss({
  onDismiss,
  surfaceRef,
  open = true,
  disabled = false,
  distanceThreshold = 80,
  velocityThreshold = 0.55,
}: UseSheetSwipeDismissOptions): SheetSwipeDismissBinding {
  const [dragY, setDragY] = useState(0)
  const [phase, setPhase] = useState<SwipePhase>('idle')
  const timerRef = useRef<number | null>(null)
  const sessionRef = useRef<{
    pointerId: number
    startY: number
    lastY: number
    lastTime: number
    velocity: number
    dy: number
  } | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const reset = useCallback(() => {
    clearTimer()
    sessionRef.current = null
    setPhase('idle')
    setDragY(0)
  }, [clearTimer])

  const settleBack = useCallback(
    (hadOffset: boolean) => {
      clearTimer()
      sessionRef.current = null
      if (!hadOffset) {
        setPhase('idle')
        setDragY(0)
        return
      }
      setPhase('settling')
      setDragY(0)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setPhase('idle')
      }, SETTLE_DURATION_MS)
    },
    [clearTimer],
  )

  useEffect(() => () => clearTimer(), [clearTimer])

  useEffect(() => {
    if (disabled) reset()
  }, [disabled, reset])

  useEffect(() => {
    if (open) reset()
  }, [open, reset])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => {
      if (sessionRef.current) reset()
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
    }
  }, [reset])

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (disabled || !open) return
      if (e.isPrimary === false) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const surfaceEl = surfaceRef?.current
      if (surfaceEl?.getAttribute('data-state') === 'closed') return
      if (isEntranceAnimationRunning(surfaceEl)) return

      clearTimer()
      const pointerId = e.pointerId ?? 0
      const now = e.timeStamp || performance.now()
      sessionRef.current = {
        pointerId,
        startY: e.clientY,
        lastY: e.clientY,
        lastTime: now,
        velocity: 0,
        dy: 0,
      }
      setPhase('dragging')
      setDragY(0)
      try {
        e.currentTarget.setPointerCapture(pointerId)
      } catch {
        // Synthetic events in tests or browsers without pointer capture support.
      }
    },
    [disabled, open, surfaceRef, clearTimer],
  )

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const s = sessionRef.current
    const pointerId = e.pointerId ?? 0
    if (!s || s.pointerId !== pointerId) return

    const now = e.timeStamp || performance.now()
    const rawDy = e.clientY - s.startY
    const dt = Math.max(1, now - s.lastTime)
    s.velocity = (e.clientY - s.lastY) / dt
    s.lastY = e.clientY
    s.lastTime = now

    // Downward: 1:1 follow; upward: subtle rubber-band capped at -12px.
    const nextDy = rawDy >= 0 ? rawDy : Math.max(-12, Math.round(rawDy * 0.2))
    s.dy = nextDy
    setDragY(nextDy)
  }, [])

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const s = sessionRef.current
      const pointerId = e.pointerId ?? 0
      if (!s || s.pointerId !== pointerId) return
      sessionRef.current = null
      try {
        if (e.currentTarget.hasPointerCapture?.(pointerId)) {
          e.currentTarget.releasePointerCapture(pointerId)
        }
      } catch {
        // Ignore if capture was already released.
      }

      const now = e.timeStamp || performance.now()
      const pauseMs = Math.max(0, now - s.lastTime)
      const recentVelocity = pauseMs <= FLICK_RECENCY_MS ? s.velocity : 0

      const shouldDismiss =
        !disabled &&
        open &&
        (s.dy >= distanceThreshold || (s.dy >= 28 && recentVelocity >= velocityThreshold))

      if (shouldDismiss) {
        // Keep the current drag offset so the CSS exit keyframe (`slideDown`)
        // continues seamlessly from `var(--sheet-drag-y)` without snapping back to 0.
        // Fallback timer ensures we recover cleanly if a parent rejects dismissal.
        clearTimer()
        setPhase('dismissing')
        setDragY(s.dy)
        onDismiss()
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          setPhase('idle')
          setDragY(0)
        }, DISMISS_FALLBACK_RESET_MS)
        return
      }

      settleBack(s.dy !== 0)
    },
    [disabled, open, distanceThreshold, velocityThreshold, onDismiss, clearTimer, settleBack],
  )

  const onPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const s = sessionRef.current
      const pointerId = e.pointerId ?? 0
      if (!s || s.pointerId !== pointerId) return
      const hadOffset = s.dy !== 0
      try {
        if (e.currentTarget.hasPointerCapture?.(pointerId)) {
          e.currentTarget.releasePointerCapture(pointerId)
        }
      } catch {
        // Ignore if capture was already released.
      }
      settleBack(hadOffset)
    },
    [settleBack],
  )

  const onLostPointerCapture = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const s = sessionRef.current
      const pointerId = e.pointerId ?? 0
      if (!s || s.pointerId !== pointerId) return
      settleBack(s.dy !== 0)
    },
    [settleBack],
  )

  const dragging = phase === 'dragging'

  let surfaceStyle: React.CSSProperties | undefined
  if (phase === 'dragging' || phase === 'dismissing') {
    surfaceStyle = {
      '--sheet-drag-y': `${dragY}px`,
      transform: `translate3d(0, ${dragY}px, 0)`,
      transition: 'none',
    } as React.CSSProperties
  } else if (phase === 'settling') {
    surfaceStyle = {
      '--sheet-drag-y': '0px',
      transform: 'translate3d(0, 0px, 0)',
      transition: 'transform 220ms var(--ease-enter, cubic-bezier(0.22, 1, 0.36, 1))',
    } as React.CSSProperties
  }

  return {
    dragY,
    dragging,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
    },
    surfaceStyle,
  }
}
