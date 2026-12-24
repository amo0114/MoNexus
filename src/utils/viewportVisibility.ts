/**
 * Shared 2D real-visibility & occlusion-aware geometry helpers used by:
 * - Buyer pre-sales disclosure / bottom-sentinel read gates (`PreSalesChatPanel`)
 * - Merchant read-receipt ~800ms dwell gates (`useMerchantReadReceiptDwell`)
 */

export interface VisibleRect2D {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Returns false if `el` is detached or hidden by CSS (`hidden` attr, `display: none`,
 * `visibility: hidden`, or `opacity: 0`) on itself or any ancestor up to `<html>`.
 */
export function isElementCssVisible(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false
  if (typeof window === 'undefined') return true
  let cur: HTMLElement | null = el
  while (cur && cur !== document.documentElement) {
    if (cur.hasAttribute('hidden')) return false
    const style = window.getComputedStyle(cur)
    if (
      style.display === 'none'
      || style.visibility === 'hidden'
      || (style.opacity !== '' && Number(style.opacity) === 0)
    ) {
      return false
    }
    cur = cur.parentElement
  }
  return true
}

/**
 * Computes the clipped 2D visible bounds of `anchorEl`'s coordinate space by intersecting
 * `visualViewport` (both X and Y, including pinch-zoom `offsetLeft`/`offsetTop` and `width`/`height`)
 * with every scrolling/clipping ancestor container (plus any explicitly provided clipping containers).
 */
export function getClipped2DVisibleBounds(
  anchorEl: HTMLElement,
  extraClipAncestors?: ReadonlyArray<HTMLElement | null | undefined>,
): VisibleRect2D | null {
  if (typeof window === 'undefined') return null
  const vv = window.visualViewport
  const hasValidVvX = Boolean(vv && typeof vv.width === 'number' && vv.width > 0)
  const hasValidVvY = Boolean(vv && typeof vv.height === 'number' && vv.height > 0)
  let visibleLeft = hasValidVvX && typeof vv!.offsetLeft === 'number' ? vv!.offsetLeft : 0
  let visibleTop = hasValidVvY && typeof vv!.offsetTop === 'number' ? vv!.offsetTop : 0
  let visibleRight = visibleLeft + (hasValidVvX ? vv!.width : window.innerWidth)
  let visibleBottom = visibleTop + (hasValidVvY ? vv!.height : window.innerHeight)

  const clipByBox = (container: HTMLElement, clipsX: boolean, clipsY: boolean): boolean => {
    const pRect = container.getBoundingClientRect()
    if (clipsX) {
      if (pRect.width <= 0) return false
      visibleLeft = Math.max(visibleLeft, pRect.left)
      visibleRight = Math.min(visibleRight, pRect.right)
    }
    if (clipsY) {
      if (pRect.height <= 0) return false
      visibleTop = Math.max(visibleTop, pRect.top)
      visibleBottom = Math.min(visibleBottom, pRect.bottom)
    }
    return true
  }

  let parent = anchorEl.parentElement
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const pStyle = window.getComputedStyle(parent)
    // Per CSS Overflow Module Level 3, setting `auto`, `scroll`, or `hidden` on either axis
    // makes the box a scroll/clip container along BOTH axes (only `clip` is independent per axis).
    const scrollsBoth =
      pStyle.overflowX === 'auto'
      || pStyle.overflowX === 'scroll'
      || pStyle.overflowX === 'hidden'
      || pStyle.overflowY === 'auto'
      || pStyle.overflowY === 'scroll'
      || pStyle.overflowY === 'hidden'
    const clipsX = scrollsBoth || pStyle.overflowX === 'clip'
    const clipsY = scrollsBoth || pStyle.overflowY === 'clip'
    if (clipsX || clipsY) {
      if (!clipByBox(parent, clipsX, clipsY)) return null
    }
    parent = parent.parentElement
  }

  if (extraClipAncestors) {
    for (const extra of extraClipAncestors) {
      if (!extra || extra === anchorEl) continue
      if (!clipByBox(extra, true, true)) return null
    }
  }

  if (visibleRight <= visibleLeft || visibleBottom <= visibleTop) return null
  return { left: visibleLeft, top: visibleTop, right: visibleRight, bottom: visibleBottom }
}

/**
 * Shared 2D visible-viewport intersection check (`P1-01` & `P1-R2-03`).
 * Intersects `targetRect` against `visualViewport` and every clipping/scrollable ancestor along both axes.
 */
export function hasPositive2DViewportIntersection(
  anchorEl: HTMLElement,
  targetRect: DOMRect,
  extraClipAncestors?: ReadonlyArray<HTMLElement | null | undefined>,
): boolean {
  if (targetRect.width <= 0 || targetRect.height <= 0 || typeof window === 'undefined') {
    return false
  }
  const bounds = getClipped2DVisibleBounds(anchorEl, extraClipAncestors)
  if (!bounds) return false
  const intersectW = Math.min(targetRect.right, bounds.right) - Math.max(targetRect.left, bounds.left)
  const intersectH = Math.min(targetRect.bottom, bounds.bottom) - Math.max(targetRect.top, bounds.top)
  return intersectW > 0 && intersectH > 0
}

export type Element2DVisibilityState = 'visible' | 'occluded' | 'outside'

/**
 * Classifies a DOM element's real 2D visibility:
 * - `'outside'`: hidden tab, detached/CSS-hidden, zero rect, or outside clipped 2D bounds / min size
 * - `'occluded'`: geometrically inside clipped 2D bounds, but covered by a top-layer DOM element
 *   (`document.elementsFromPoint` / `document.elementFromPoint`)
 * - `'visible'`: geometrically inside clipped 2D bounds AND unoccluded
 */
export function getElement2DVisibilityState(
  el: HTMLElement | null,
  options?: {
    extraClipAncestors?: ReadonlyArray<HTMLElement | null | undefined>
    minVisiblePx?: number
    minVisibleRatio?: number
  },
): Element2DVisibilityState {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'outside'
  if (!el || !isElementCssVisible(el)) return 'outside'
  if (typeof window === 'undefined') return 'outside'

  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return 'outside'

  const bounds = getClipped2DVisibleBounds(el, options?.extraClipAncestors)
  if (!bounds) return 'outside'

  const ixLeft = Math.max(rect.left, bounds.left)
  const ixRight = Math.min(rect.right, bounds.right)
  const ixTop = Math.max(rect.top, bounds.top)
  const ixBottom = Math.min(rect.bottom, bounds.bottom)
  const ixW = ixRight - ixLeft
  const ixH = ixBottom - ixTop
  if (ixW <= 0 || ixH <= 0) return 'outside'

  const minPx = options?.minVisiblePx ?? 16
  const minRatio = options?.minVisibleRatio ?? 0.35
  const reqW = Math.min(rect.width * minRatio, minPx)
  const reqH = Math.min(rect.height * minRatio, minPx)
  if (ixW < reqW || ixH < reqH) return 'outside'

  // Top-layer occlusion check in real browsers (and jsdom tests that mock elementsFromPoint/elementFromPoint).
  const hasElementsFromPoint = typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
  const hasElementFromPoint = typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
  if (hasElementsFromPoint || hasElementFromPoint) {
    const cx = ixLeft + ixW / 2
    const samplePoints: Array<[number, number]> = [
      [cx, ixTop + ixH * 0.5],
      [cx, ixTop + ixH * 0.25],
      [cx, ixTop + ixH * 0.75],
    ]
    const pointHitsTarget = (x: number, y: number): boolean => {
      if (hasElementsFromPoint) {
        const stack = document.elementsFromPoint(x, y)
        const top = stack[0]
        return Boolean(top && (top === el || el.contains(top)))
      }
      const top = document.elementFromPoint(x, y)
      return Boolean(top && (top === el || el.contains(top)))
    }
    if (!samplePoints.some(([x, y]) => pointHitsTarget(x, y))) {
      return 'occluded'
    }
  }

  return 'visible'
}

/**
 * Convenience predicate returning true strictly when `getElement2DVisibilityState(el) === 'visible'`.
 */
export function isElementActuallyVisibleIn2D(
  el: HTMLElement | null,
  options?: {
    extraClipAncestors?: ReadonlyArray<HTMLElement | null | undefined>
    minVisiblePx?: number
    minVisibleRatio?: number
  },
): boolean {
  return getElement2DVisibilityState(el, options) === 'visible'
}
