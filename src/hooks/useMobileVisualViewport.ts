import { useEffect, useState } from 'react'
import { useIsMobileViewport } from './useMediaQuery'

export interface MobileVisualViewportMetrics {
  /** Soft keyboard (or shrunk visual viewport) is actively reducing available height. */
  keyboardOpen: boolean
  /** Available sheet max-height in pixels when visualViewport is shrunk; null when default CSS dvh applies. */
  maxHeightPx: number | null
  /** Distance in pixels between layout viewport bottom and visual viewport bottom (iOS Safari keyboard offset). */
  bottomOffsetPx: number
}

const DEFAULT_METRICS: MobileVisualViewportMetrics = {
  keyboardOpen: false,
  maxHeightPx: null,
  bottomOffsetPx: 0,
}

const KEYBOARD_SHRINK_THRESHOLD_PX = 80
const SHEET_TOP_GUTTER_PX = 24
const SHORT_VIEWPORT_GUTTER_RATIO = 0.08

/**
 * Tracks `window.visualViewport` on mobile (<768px) while a sheet/modal is open so
 * soft keyboards on iOS Safari and Android WebView do not occlude form actions.
 * Returns null/zero defaults when inactive, on desktop, or when `visualViewport` is unavailable.
 */
export function useMobileVisualViewport(enabled: boolean): MobileVisualViewportMetrics {
  const isMobile = useIsMobileViewport()
  const active = enabled && isMobile
  const [metrics, setMetrics] = useState<MobileVisualViewportMetrics>(DEFAULT_METRICS)

  useEffect(() => {
    if (!active || typeof window === 'undefined' || !window.visualViewport) {
      setMetrics(DEFAULT_METRICS)
      return
    }

    const vv = window.visualViewport
    let rafId = 0
    let scheduled = false

    const measure = () => {
      const layoutHeight = window.innerHeight || document.documentElement?.clientHeight || 0
      const visibleHeight = vv.height
      const offsetTop = vv.offsetTop || 0
      const bottomGap = Math.max(0, Math.round(layoutHeight - (visibleHeight + offsetTop)))
      const shrinkDelta = layoutHeight - visibleHeight
      const keyboardOpen = bottomGap > KEYBOARD_SHRINK_THRESHOLD_PX || shrinkDelta > KEYBOARD_SHRINK_THRESHOLD_PX

      if (!keyboardOpen) {
        setMetrics((prev) => (prev.keyboardOpen ? DEFAULT_METRICS : prev))
        return
      }

      const availableHeight = Math.max(0, Math.floor(visibleHeight))
      const topGutter =
        availableHeight > SHEET_TOP_GUTTER_PX * 4
          ? SHEET_TOP_GUTTER_PX
          : Math.floor(availableHeight * SHORT_VIEWPORT_GUTTER_RATIO)
      const maxHeightPx = Math.max(0, availableHeight - topGutter)
      setMetrics((prev) =>
        prev.keyboardOpen && prev.maxHeightPx === maxHeightPx && prev.bottomOffsetPx === bottomGap
          ? prev
          : { keyboardOpen: true, maxHeightPx, bottomOffsetPx: bottomGap },
      )
    }

    const schedule = () => {
      if (scheduled) return
      scheduled = true
      rafId = window.requestAnimationFrame(() => {
        scheduled = false
        rafId = 0
        measure()
      })
    }

    measure()
    vv.addEventListener('resize', schedule)
    vv.addEventListener('scroll', schedule)
    window.addEventListener('orientationchange', schedule)

    return () => {
      scheduled = false
      if (rafId) window.cancelAnimationFrame(rafId)
      vv.removeEventListener('resize', schedule)
      vv.removeEventListener('scroll', schedule)
      window.removeEventListener('orientationchange', schedule)
    }
  }, [active])

  return active ? metrics : DEFAULT_METRICS
}
