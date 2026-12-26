import { useEffect, useRef, useState } from 'react'
import { MOBILE_MEDIA_QUERY } from './mobileViewport'
import { useMediaQuery } from './useMediaQuery'

const TABLET_OR_MOBILE_MEDIA_QUERY = '(max-width: 1023px)'

export const KEYBOARD_SHRINK_THRESHOLD_PX = 80
export const PINCH_ZOOM_SCALE_THRESHOLD = 1.01
export const SHORT_MOBILE_VIEWPORT_HEIGHT_PX = 500

const SHEET_TOP_GUTTER_PX = 24
const SHORT_VIEWPORT_GUTTER_RATIO = 0.08

export interface RawMobileVisualViewport {
  /** True when mobile viewport tracking is active and `window.visualViewport` is available. */
  supported: boolean
  /** Current visual viewport height in CSS px (`null` when unsupported or inactive). */
  height: number | null
  /** Vertical offset of visual viewport from layout viewport top in CSS px. */
  offsetTop: number
  /** Horizontal offset of visual viewport from layout viewport left in CSS px. */
  offsetLeft: number
  /** Current visual viewport scale (`1` when unzoomed or unavailable). */
  scale: number
  /** True when the user has pinch-zoomed (`scale > 1.01`). */
  pinchZoomed: boolean
  /** Distance in CSS px between layout viewport bottom and visual viewport bottom. */
  bottomOffsetPx: number
  /** Genuine soft-keyboard occlusion (excludes pure pinch-zoom shrink). */
  keyboardOpen: boolean
  /** Layout viewport height (`window.innerHeight` / `documentElement.clientHeight`). */
  layoutHeight: number
  /** True on non-keyboard short mobile screens (e.g. `667×375` landscape) that degrade to outer scroll. */
  isShortViewport: boolean
}

export interface MobileVisualViewportMetrics {
  /** Soft keyboard (or shrunk visual viewport) is actively reducing available height. */
  keyboardOpen: boolean
  /** Available sheet max-height in pixels when visualViewport is shrunk; null when default CSS dvh applies. */
  maxHeightPx: number | null
  /** Distance in pixels between layout viewport bottom and visual viewport bottom (iOS Safari keyboard offset). */
  bottomOffsetPx: number
}

const DEFAULT_RAW: RawMobileVisualViewport = {
  supported: false,
  height: null,
  offsetTop: 0,
  offsetLeft: 0,
  scale: 1,
  pinchZoomed: false,
  bottomOffsetPx: 0,
  keyboardOpen: false,
  layoutHeight: 0,
  isShortViewport: false,
}

const DEFAULT_METRICS: MobileVisualViewportMetrics = {
  keyboardOpen: false,
  maxHeightPx: null,
  bottomOffsetPx: 0,
}

interface VisualViewportLike {
  height: number
  width?: number
  offsetTop?: number
  offsetLeft?: number
  scale?: number
}

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement
    if (input.readOnly || input.disabled) return false
    const nonTextTypes = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])
    return !nonTextTypes.has(input.type)
  }
  return false
}

/**
 * Pure visual-viewport measurement helper shared by immersive chat shells and mobile sheets.
 * Distinguishes genuine soft-keyboard occlusion from pinch-zoom (`scale > 1.01`) and
 * orientation/short-screen layouts (`height < 500px`).
 */
export function measureMobileVisualViewport({
  vv,
  layoutHeight,
  baselineHeight = 0,
  hasFocusedEditable = false,
}: {
  vv: VisualViewportLike | null | undefined
  layoutHeight: number
  baselineHeight?: number
  hasFocusedEditable?: boolean
}): RawMobileVisualViewport {
  const safeLayoutHeight = Number.isFinite(layoutHeight) && layoutHeight > 0 ? Math.round(layoutHeight) : 0
  if (!vv || !Number.isFinite(vv.height) || vv.height <= 0) {
    return {
      ...DEFAULT_RAW,
      layoutHeight: safeLayoutHeight,
      isShortViewport: safeLayoutHeight > 0 && safeLayoutHeight < SHORT_MOBILE_VIEWPORT_HEIGHT_PX,
    }
  }

  const scale = typeof vv.scale === 'number' && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1
  const pinchZoomed = scale > PINCH_ZOOM_SCALE_THRESHOLD
  const height = Math.max(0, Math.round(vv.height))
  const offsetTop = typeof vv.offsetTop === 'number' && Number.isFinite(vv.offsetTop)
    ? Math.max(0, Math.round(vv.offsetTop))
    : 0
  const offsetLeft = typeof vv.offsetLeft === 'number' && Number.isFinite(vv.offsetLeft)
    ? Math.max(0, Math.round(vv.offsetLeft))
    : 0

  const unscaledHeight = vv.height * scale
  const bottomOffsetPx = pinchZoomed
    ? 0
    : Math.max(0, Math.round(safeLayoutHeight - (vv.height + (vv.offsetTop || 0))))
  const layoutShrink = safeLayoutHeight > 0 ? safeLayoutHeight - unscaledHeight : 0
  // Support Android WebViews using `resizes-content` where `window.innerHeight` shrinks alongside `vv.height`.
  const baselineShrink = hasFocusedEditable && baselineHeight > 0 ? baselineHeight - unscaledHeight : 0

  const keyboardOpen =
    !pinchZoomed
    && (
      bottomOffsetPx > KEYBOARD_SHRINK_THRESHOLD_PX
      || layoutShrink > KEYBOARD_SHRINK_THRESHOLD_PX
      || baselineShrink > KEYBOARD_SHRINK_THRESHOLD_PX
    )

  const isShortViewport = !keyboardOpen && height > 0 && height < SHORT_MOBILE_VIEWPORT_HEIGHT_PX

  return {
    supported: true,
    height,
    offsetTop,
    offsetLeft,
    scale,
    pinchZoomed,
    bottomOffsetPx,
    keyboardOpen,
    layoutHeight: safeLayoutHeight,
    isShortViewport,
  }
}

function sameRaw(a: RawMobileVisualViewport, b: RawMobileVisualViewport): boolean {
  return (
    a.supported === b.supported
    && a.height === b.height
    && a.offsetTop === b.offsetTop
    && a.offsetLeft === b.offsetLeft
    && a.scale === b.scale
    && a.pinchZoomed === b.pinchZoomed
    && a.bottomOffsetPx === b.bottomOffsetPx
    && a.keyboardOpen === b.keyboardOpen
    && a.layoutHeight === b.layoutHeight
    && a.isShortViewport === b.isShortViewport
  )
}

function readCurrentRaw(baselineRef: { width: number; height: number }): RawMobileVisualViewport {
  if (typeof window === 'undefined') return DEFAULT_RAW
  const layoutHeight = window.innerHeight || document.documentElement?.clientHeight || 0
  const layoutWidth = window.innerWidth || document.documentElement?.clientWidth || 0
  const hasFocusedEditable = typeof document !== 'undefined' && isEditableElement(document.activeElement)
  if (Math.abs(layoutWidth - baselineRef.width) > 10 || baselineRef.height <= 0) {
    baselineRef.width = layoutWidth
    baselineRef.height = layoutHeight
  } else if (!hasFocusedEditable || layoutHeight > baselineRef.height) {
    baselineRef.height = Math.max(baselineRef.height, layoutHeight)
  }
  return measureMobileVisualViewport({
    vv: window.visualViewport,
    layoutHeight,
    baselineHeight: baselineRef.height,
    hasFocusedEditable,
  })
}

/**
 * Low-level mobile `visualViewport` measurement hook.
 * By default attaches no listeners at `>=768px` or when disabled.
 * Pass `{ includeTablet: true }` for standalone `<1024px` layouts (e.g. `SupportTicketPage`)
 * that also receive virtual keyboards on tablet viewports (`768–1023px`).
 */
export function useMobileVisualViewportRaw(
  enabled: boolean,
  options?: { includeTablet?: boolean },
): RawMobileVisualViewport {
  const withinBreakpoint = useMediaQuery(
    options?.includeTablet ? TABLET_OR_MOBILE_MEDIA_QUERY : MOBILE_MEDIA_QUERY,
  )
  const active = enabled && withinBreakpoint
  const baselineRef = useRef({ width: 0, height: 0 })
  const [raw, setRaw] = useState<RawMobileVisualViewport>(() => (active ? readCurrentRaw(baselineRef.current) : DEFAULT_RAW))

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      baselineRef.current = { width: 0, height: 0 }
      setRaw(DEFAULT_RAW)
      return
    }

    const vv = window.visualViewport
    let rafId = 0
    let scheduled = false

    const measure = () => {
      const next = readCurrentRaw(baselineRef.current)
      setRaw((prev) => (sameRaw(prev, next) ? prev : next))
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
    vv?.addEventListener('resize', schedule)
    vv?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('orientationchange', schedule)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)

    return () => {
      scheduled = false
      if (rafId) window.cancelAnimationFrame(rafId)
      vv?.removeEventListener('resize', schedule)
      vv?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('orientationchange', schedule)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
    }
  }, [active])

  return active ? raw : DEFAULT_RAW
}

/**
 * Sheet/dialog-level mobile visual viewport helper (`Dialog`, `SideSheet`, `PanelNav`).
 * Built on `useMobileVisualViewportRaw`, returning null/zero defaults when inactive,
 * on desktop, pinch-zoomed, or when `visualViewport` is unavailable.
 */
export function useMobileVisualViewport(enabled: boolean): MobileVisualViewportMetrics {
  const raw = useMobileVisualViewportRaw(enabled)

  if (!raw.supported || !raw.keyboardOpen || raw.height === null) {
    return DEFAULT_METRICS
  }

  const availableHeight = Math.max(0, Math.floor(raw.height))
  const topGutter =
    availableHeight > SHEET_TOP_GUTTER_PX * 4
      ? SHEET_TOP_GUTTER_PX
      : Math.floor(availableHeight * SHORT_VIEWPORT_GUTTER_RATIO)
  const maxHeightPx = Math.max(0, availableHeight - topGutter)

  return {
    keyboardOpen: true,
    maxHeightPx,
    bottomOffsetPx: raw.bottomOffsetPx,
  }
}
