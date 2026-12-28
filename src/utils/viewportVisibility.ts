/**
 * Shared 2D real-visibility & occlusion-aware geometry helpers used by:
 * - Buyer pre-sales & after-sales AI disclosure gates (`PreSalesChatPanel`, `SupportTicketPage`, `SupportNewPage`)
 * - Buyer bottom-sentinel read gates (`PreSalesChatPanel`)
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

function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  if (style.transform && style.transform !== 'none') return true
  if (style.perspective && style.perspective !== 'none') return true
  if (style.filter && style.filter !== 'none') return true
  if (style.backdropFilter && style.backdropFilter !== 'none') return true
  if (style.contain && /(layout|paint|strict|content)/.test(style.contain)) return true
  if (style.willChange && /(transform|perspective|filter|backdrop-filter)/.test(style.willChange)) return true
  return false
}

/**
 * Resolves the actual CSS containing-block ancestor of `el` (per CSS Positioned Layout Level 3)
 * up to — but excluding — `document.body` / `document.documentElement`:
 * - `position: fixed`: only clipped by an ancestor that establishes a fixed containing block
 *   (`transform`/`perspective`/`filter`/`backdrop-filter`/`contain: layout|paint|strict|content`/`will-change`);
 *   note that `container-type: inline-size | size` does NOT establish layout/paint containment or
 *   a fixed containing block. Otherwise its containing block is the viewport (returns `null`).
 * - `position: absolute`: only clipped by its nearest positioned (`position !== 'static'`) or
 *   fixed-CB ancestor; non-positioned intermediate `overflow: hidden` wrappers do NOT clip it.
 * - `static` / `relative` / `sticky`: direct `parentElement`.
 */
function getContainingBlockAncestor(el: Element): HTMLElement | null {
  const pos = window.getComputedStyle(el).position
  let cur = el.parentElement
  if (pos === 'fixed') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (establishesFixedContainingBlock(window.getComputedStyle(cur))) {
        return cur
      }
      cur = cur.parentElement
    }
    return null
  }
  if (pos === 'absolute') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur)
      if (style.position !== 'static' || establishesFixedContainingBlock(style)) {
        return cur
      }
      cur = cur.parentElement
    }
    return null
  }
  if (!cur || cur === document.body || cur === document.documentElement) return null
  return cur
}

/**
 * Computes the clipped 2D visible bounds of `anchorEl`'s coordinate space by intersecting
 * `visualViewport` (both X and Y, including pinch-zoom `offsetLeft`/`offsetTop` and `width`/`height`)
 * with every scrolling/clipping ancestor along its actual CSS containing-block chain (plus any
 * explicitly provided clipping containers).
 */
export function getClipped2DVisibleBounds(
  anchorEl: Element,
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

  let current: Element = anchorEl
  while (true) {
    const parent = getContainingBlockAncestor(current)
    if (!parent) break
    const pStyle = window.getComputedStyle(parent)
    // Per CSS Overflow Module Level 3, setting `auto`, `scroll`, or `hidden` on either axis
    // makes the box a scroll/clip container along BOTH axes (only `clip` is independent per axis);
    // `contain: paint/strict/content` also clips descendants to the padding/content box.
    const paintContained = Boolean(pStyle.contain && /(paint|strict|content)/.test(pStyle.contain))
    const scrollsBoth =
      paintContained
      || pStyle.overflow === 'auto'
      || pStyle.overflow === 'scroll'
      || pStyle.overflow === 'hidden'
      || pStyle.overflowX === 'auto'
      || pStyle.overflowX === 'scroll'
      || pStyle.overflowX === 'hidden'
      || pStyle.overflowY === 'auto'
      || pStyle.overflowY === 'scroll'
      || pStyle.overflowY === 'hidden'
    const clipsX = scrollsBoth || pStyle.overflow === 'clip' || pStyle.overflowX === 'clip'
    const clipsY = scrollsBoth || pStyle.overflow === 'clip' || pStyle.overflowY === 'clip'
    if (clipsX || clipsY) {
      if (!clipByBox(parent, clipsX, clipsY)) return null
    }
    current = parent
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

/**
 * Verify that the rendered AI disclosure banner DOM node is genuinely mounted,
 * not blocked by an active modal/drawer, in a visible tab, not CSS-hidden, visibly
 * intersects `visualViewport` as well as every clipping/scrollable ancestor in 2D,
 * AND has at least one unoccluded point (not completely covered by a fixed header,
 * drawer, modal, or visually opaque `pointer-events: none` layer painted above it).
 *
 * In non-layout test environments (e.g. jsdom with zero-sized `documentElement`
 * and target rects), falls back to CSS-visibility & modal/tab checks once mounted so
 * unit tests that do not mock layout geometry continue to work while any mocked or
 * real layout box enforces strict positive 2D intersection and occlusion checks.
 */
export function isDisclosureBannerActuallyVisible(
  el: HTMLElement | null,
  options?: { occludedByModal?: boolean },
): boolean {
  if (options?.occludedByModal) return false
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  if (!isElementCssVisible(el)) return false
  if (typeof window === 'undefined' || !el) return true
  const rootRect = document.documentElement.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  const hasRealLayout =
    rootRect.width > 0 || rootRect.height > 0 || rect.width > 0 || rect.height > 0
  if (!hasRealLayout) return true
  if (rect.width <= 0 || rect.height <= 0) return false

  const bounds = getClipped2DVisibleBounds(el)
  if (!bounds) return false

  const ixLeft = Math.max(rect.left, bounds.left)
  const ixRight = Math.min(rect.right, bounds.right)
  const ixTop = Math.max(rect.top, bounds.top)
  const ixBottom = Math.min(rect.bottom, bounds.bottom)
  const ixW = ixRight - ixLeft
  const ixH = ixBottom - ixTop
  if (ixW <= 0 || ixH <= 0) return false

  const hasElementsFromPoint =
    typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
  const hasElementFromPoint =
    typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
  const samplePoints: Array<[number, number]> = [
    [ixLeft + ixW * 0.5, ixTop + ixH * 0.5],
    [ixLeft + ixW * 0.25, ixTop + ixH * 0.5],
    [ixLeft + ixW * 0.75, ixTop + ixH * 0.5],
    [ixLeft + ixW * 0.5, ixTop + ixH * 0.25],
    [ixLeft + ixW * 0.5, ixTop + ixH * 0.75],
    [ixLeft + ixW * 0.25, ixTop + ixH * 0.25],
    [ixLeft + ixW * 0.75, ixTop + ixH * 0.25],
    [ixLeft + ixW * 0.25, ixTop + ixH * 0.75],
    [ixLeft + ixW * 0.75, ixTop + ixH * 0.75],
  ]

  let pointerNoneOccluders: Array<{ left: number; top: number; right: number; bottom: number }> | null = null

  const pointIsUnoccluded = (x: number, y: number): boolean => {
    if (hasElementsFromPoint) {
      const top = document.elementsFromPoint(x, y)[0]
      if (!top || (top !== el && !el.contains(top))) return false
    } else if (hasElementFromPoint) {
      const top = document.elementFromPoint(x, y)
      if (!top || (top !== el && !el.contains(top))) return false
    }
    if (pointerNoneOccluders === null) {
      pointerNoneOccluders = getPointerNoneVisualOccluders(el, ixLeft, ixTop, ixRight, ixBottom)
    }
    return !pointerNoneOccluders.some(
      (occ) => x >= occ.left && x <= occ.right && y >= occ.top && y <= occ.bottom,
    )
  }

  return samplePoints.some(([x, y]) => pointIsUnoccluded(x, y))
}

export type Element2DVisibilityState = 'visible' | 'occluded' | 'outside'

const SKIP_OCCLUSION_SUBTREE_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'NOSCRIPT',
  'TEMPLATE',
  'HEAD',
])

const OPAQUE_MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'SVG'])

function parseColorAlpha(color: string | null | undefined): number {
  if (!color) return 0
  const trimmed = color.trim().toLowerCase()
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return 0
  const slashMatch = trimmed.match(/\/\s*([0-9.]+%?)\s*\)$/)
  if (slashMatch) {
    const raw = slashMatch[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isNaN(val) ? 0 : Math.max(0, Math.min(1, val))
  }
  const commaAlphaMatch = trimmed.match(/^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+%?)\s*\)$/)
  if (commaAlphaMatch) {
    const raw = commaAlphaMatch[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isNaN(val) ? 0 : Math.max(0, Math.min(1, val))
  }
  return 1
}

function getEffectiveOpacity(el: Element): number {
  let opacity = 1
  let cur: Element | null = el
  while (cur) {
    const raw = window.getComputedStyle(cur).opacity
    if (raw !== '') {
      const val = Number.parseFloat(raw)
      if (!Number.isNaN(val)) opacity *= Math.max(0, Math.min(1, val))
      if (opacity <= 0.01) return 0
    }
    cur = cur.parentElement
  }
  return opacity
}

function isVisuallyOpaqueOccluder(node: Element, style: CSSStyleDeclaration): boolean {
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
    return false
  }
  const effectiveOpacity = getEffectiveOpacity(node)
  if (effectiveOpacity <= 0.05) return false

  const bgAlpha = parseColorAlpha(style.backgroundColor)
  if (bgAlpha * effectiveOpacity >= 0.2) return true
  if (style.backgroundImage && style.backgroundImage !== 'none' && effectiveOpacity >= 0.2) return true
  if (style.backdropFilter && style.backdropFilter !== 'none') return true
  if (OPAQUE_MEDIA_TAGS.has(node.tagName.toUpperCase()) && effectiveOpacity >= 0.2) return true
  return false
}

function createsStackingContext(node: Element, style: CSSStyleDeclaration): boolean {
  if (node === document.documentElement) return true
  const pos = style.position
  if (pos === 'fixed' || pos === 'sticky') return true
  const z = style.zIndex
  const hasIntegerZ = z !== '' && z !== 'auto' && !Number.isNaN(Number.parseInt(z, 10))
  if (pos !== 'static' && hasIntegerZ) return true
  const opacity = Number.parseFloat(style.opacity || '1')
  if (!Number.isNaN(opacity) && opacity < 1) return true
  if (style.transform && style.transform !== 'none') return true
  if (style.filter && style.filter !== 'none') return true
  if (style.backdropFilter && style.backdropFilter !== 'none') return true
  if (style.isolation === 'isolate') return true
  if (style.mixBlendMode && style.mixBlendMode !== 'normal') return true
  if (style.clipPath && style.clipPath !== 'none') return true
  if (style.contain && /(layout|paint|strict|content)/.test(style.contain)) return true
  if (style.willChange && /(transform|opacity|filter|backdrop-filter|z-index|clip-path)/.test(style.willChange)) {
    return true
  }
  if (hasIntegerZ && node.parentElement) {
    const pDisplay = window.getComputedStyle(node.parentElement).display
    if (pDisplay.includes('flex') || pDisplay.includes('grid')) return true
  }
  return false
}

function getStackingChain(node: Element): Element[] {
  const chain: Element[] = [node]
  let cur: Element | null = node.parentElement
  while (cur) {
    if (cur === document.documentElement || createsStackingContext(cur, window.getComputedStyle(cur))) {
      chain.push(cur)
    }
    cur = cur.parentElement
  }
  chain.reverse()
  return chain
}

function getLayerRankInCommonContext(
  entry: Element,
  leaf: Element,
  commonContext: Element | null,
): { layer: number; z: number; domRef: Element } {
  const style = window.getComputedStyle(entry)
  const isPositioned = style.position !== 'static'
  const isFlexOrGridChild = Boolean(
    entry.parentElement && /(flex|grid)/.test(window.getComputedStyle(entry.parentElement).display),
  )
  const zAllowed = isPositioned || isFlexOrGridChild
  const parsedZ =
    zAllowed && style.zIndex !== '' && style.zIndex !== 'auto'
      ? Number.parseInt(style.zIndex, 10)
      : Number.NaN

  if (!Number.isNaN(parsedZ)) {
    if (parsedZ < 0) return { layer: 0, z: parsedZ, domRef: entry }
    if (parsedZ > 0) return { layer: 3, z: parsedZ, domRef: entry }
    return { layer: 2, z: 0, domRef: entry }
  }

  if (isPositioned || createsStackingContext(entry, style)) {
    return { layer: 2, z: 0, domRef: entry }
  }

  if (entry === leaf) {
    let outermostPos: Element | null = null
    let cur = leaf.parentElement
    while (cur && cur !== commonContext) {
      if (window.getComputedStyle(cur).position !== 'static') {
        outermostPos = cur
      }
      cur = cur.parentElement
    }
    if (outermostPos) {
      return { layer: 2, z: 0, domRef: outermostPos }
    }
  }

  return { layer: 1, z: 0, domRef: entry }
}

function isPaintedAbove(candidate: Element, target: Element, targetChain: Element[]): boolean {
  const candidateChain = getStackingChain(candidate)
  const minLen = Math.min(targetChain.length, candidateChain.length)
  let divergeIdx = 0
  while (divergeIdx < minLen && targetChain[divergeIdx] === candidateChain[divergeIdx]) {
    divergeIdx += 1
  }
  if (divergeIdx >= minLen) {
    return candidateChain.length > targetChain.length
  }
  const commonContext = divergeIdx > 0 ? targetChain[divergeIdx - 1] : null
  const targetEntry = targetChain[divergeIdx]
  const candidateEntry = candidateChain[divergeIdx]
  const targetRank = getLayerRankInCommonContext(targetEntry, target, commonContext)
  const candidateRank = getLayerRankInCommonContext(candidateEntry, candidate, commonContext)
  if (candidateRank.layer !== targetRank.layer) {
    return candidateRank.layer > targetRank.layer
  }
  if (candidateRank.z !== targetRank.z) {
    return candidateRank.z > targetRank.z
  }
  return Boolean(
    targetRank.domRef.compareDocumentPosition(candidateRank.domRef) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
}

/**
 * Finds visually opaque `pointer-events: none` elements painted ABOVE `target` that overlap the
 * candidate's clipped visible rect. `document.elementsFromPoint()` intentionally skips
 * `pointer-events: none` nodes per CSSOM View, so this catches full-screen or partial click-through
 * opaque overlays without falsely flagging transparent layout/toast containers or lower backdrops.
 */
function getPointerNoneVisualOccluders(
  target: HTMLElement,
  ixLeft: number,
  ixTop: number,
  ixRight: number,
  ixBottom: number,
): Array<{ left: number; top: number; right: number; bottom: number }> {
  if (typeof document === 'undefined' || !document.body) return []
  const occluders: Array<{ left: number; top: number; right: number; bottom: number }> = []
  let targetChain: Element[] | null = null

  const visit = (node: Element) => {
    if (SKIP_OCCLUSION_SUBTREE_TAGS.has(node.tagName.toUpperCase())) return
    if (node === target) return

    const isAncestorOfTarget = node.contains(target)
    if (!isAncestorOfTarget) {
      const r = node.getBoundingClientRect()
      if (
        r.width > 0
        && r.height > 0
        && r.right > ixLeft
        && r.left < ixRight
        && r.bottom > ixTop
        && r.top < ixBottom
      ) {
        const style = window.getComputedStyle(node)
        if (style.display === 'none') return
        if (style.pointerEvents === 'none' && isVisuallyOpaqueOccluder(node, style)) {
          const clipped = getClipped2DVisibleBounds(node)
          if (clipped) {
            const ol = Math.max(r.left, clipped.left)
            const or = Math.min(r.right, clipped.right)
            const ot = Math.max(r.top, clipped.top)
            const ob = Math.min(r.bottom, clipped.bottom)
            if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
              if (!targetChain) targetChain = getStackingChain(target)
              if (isPaintedAbove(node, target, targetChain)) {
                occluders.push({ left: ol, top: ot, right: or, bottom: ob })
              }
            }
          }
        }
      }
    }

    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      visit(child)
    }
  }

  visit(document.body)
  return occluders
}

/**
 * Classifies a DOM element's real 2D visibility:
 * - `'outside'`: hidden tab, detached/CSS-hidden, zero rect, or outside clipped 2D bounds / min size
 * - `'occluded'`: geometrically inside clipped 2D bounds, but covered by a top-layer DOM element
 *   (`document.elementsFromPoint` / `document.elementFromPoint` OR a visually opaque
 *   `pointer-events: none` layer painted above the element)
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

  const cx = ixLeft + ixW / 2
  const samplePoints: Array<[number, number]> = [
    [cx, ixTop + ixH * 0.5],
    [cx, ixTop + ixH * 0.25],
    [cx, ixTop + ixH * 0.75],
  ]

  // Top-layer occlusion check:
  // 1) Interactive hit-test (`elementsFromPoint` / `elementFromPoint`) when available
  // 2) Visually opaque `pointer-events: none` layers painted above `el` (skipped by hit-testing)
  const hasElementsFromPoint = typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
  const hasElementFromPoint = typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
  let pointerNoneOccluders: Array<{ left: number; top: number; right: number; bottom: number }> | null = null

  const pointIsUnoccluded = (x: number, y: number): boolean => {
    if (hasElementsFromPoint) {
      const top = document.elementsFromPoint(x, y)[0]
      if (!top || (top !== el && !el.contains(top))) return false
    } else if (hasElementFromPoint) {
      const top = document.elementFromPoint(x, y)
      if (!top || (top !== el && !el.contains(top))) return false
    }
    if (pointerNoneOccluders === null) {
      pointerNoneOccluders = getPointerNoneVisualOccluders(el, ixLeft, ixTop, ixRight, ixBottom)
    }
    return !pointerNoneOccluders.some(
      (occ) => x >= occ.left && x <= occ.right && y >= occ.top && y <= occ.bottom,
    )
  }

  if (!samplePoints.some(([x, y]) => pointIsUnoccluded(x, y))) {
    return 'occluded'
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
