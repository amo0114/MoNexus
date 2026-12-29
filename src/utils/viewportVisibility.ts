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

function hasAnyCssTransform(style: CSSStyleDeclaration): boolean {
  if (style.transform && style.transform !== 'none') return true
  const rawScale = ((style as unknown as { scale?: string }).scale || style.getPropertyValue?.('scale') || '').trim().toLowerCase()
  if (rawScale && rawScale !== 'none') return true
  const rawRotate = ((style as unknown as { rotate?: string }).rotate || style.getPropertyValue?.('rotate') || '').trim().toLowerCase()
  if (rawRotate && rawRotate !== 'none') return true
  const rawTranslate = ((style as unknown as { translate?: string }).translate || style.getPropertyValue?.('translate') || '').trim().toLowerCase()
  if (rawTranslate && rawTranslate !== 'none') return true
  return false
}

// Only disclosure follows the composed tree and native top layer. Keep the default
// containing-block, stacking and hit-test behavior of merchant receipt dwell.
function isActiveTopLayer(node: Element): boolean {
  try {
    if (node.hasAttribute('popover') && node.matches(':popover-open')) return true
  } catch { /* Unsupported selector. */ }
  try {
    return node.tagName === 'DIALOG' && node.matches(':modal')
  } catch {
    return false
  }
}

function topLayerAncestor(node: Element): Element | null {
  for (let cur: Element | null = node; cur; cur = visibilityParent(cur, true)) {
    if (isActiveTopLayer(cur)) return cur
  }
  return null
}

function visibilityParent(node: Element, disclosureMode: boolean): HTMLElement | null {
  if (!disclosureMode) return node.parentElement
  if (isActiveTopLayer(node)) return null
  if (node.assignedSlot) return node.assignedSlot
  if (node.parentElement) return node.parentElement
  const root = node.getRootNode()
  return root instanceof ShadowRoot ? root.host as HTMLElement : null
}

// A contents element stays in the composed tree for inheritance, hidden and DOM
// ordering, but contributes no box to positioning, stacking or paint.
function boxParent(node: Element, disclosureMode: boolean): HTMLElement | null {
  let parent = visibilityParent(node, disclosureMode)
  while (disclosureMode && parent && window.getComputedStyle(parent).display === 'contents') {
    parent = visibilityParent(parent, true)
  }
  return parent
}

function disclosureContains(parent: Element, node: Element): boolean {
  for (let cur: Element | null = node; cur; cur = visibilityParent(cur, true)) {
    if (cur === parent) return true
  }
  return false
}

// Compare siblings in the nearest shared tree. A shadow subtree occupies its host's
// position in the outer document even when the host isn't itself a stacking context.
function followsInComposedTree(target: Element, candidate: Element): boolean {
  const path = (node: Element) => {
    const ancestors: Element[] = []
    for (let cur: Element | null = node; cur; cur = visibilityParent(cur, true)) ancestors.push(cur)
    return ancestors.reverse()
  }
  const a = path(target)
  const b = path(candidate)
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (i === a.length || i === b.length) return i < b.length
  return Boolean(a[i].compareDocumentPosition(b[i]) & Node.DOCUMENT_POSITION_FOLLOWING)
}

function establishesFixedContainingBlock(style: CSSStyleDeclaration, disclosureMode = false): boolean {
  if (disclosureMode ? hasAnyCssTransform(style) : style.transform && style.transform !== 'none') return true
  if (style.perspective && style.perspective !== 'none') return true
  if (style.filter && style.filter !== 'none') return true
  if (style.backdropFilter && style.backdropFilter !== 'none') return true
  if (style.contain && /(layout|paint|strict|content)/.test(style.contain)) return true
  if (style.willChange && /(transform|perspective|filter|backdrop-filter)/.test(style.willChange)) return true
  if (disclosureMode && /\b(?:scale|rotate|translate|contain)\b/.test(style.willChange)) return true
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
function getContainingBlockAncestor(el: Element, disclosureMode = false): HTMLElement | null {
  const pos = window.getComputedStyle(el).position
  let cur = boxParent(el, disclosureMode)
  if (pos === 'fixed') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (establishesFixedContainingBlock(window.getComputedStyle(cur), disclosureMode)) {
        return cur
      }
      cur = boxParent(cur, disclosureMode)
    }
    return null
  }
  if (pos === 'absolute') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur)
      if (style.position !== 'static' || establishesFixedContainingBlock(style, disclosureMode)) {
        return cur
      }
      cur = boxParent(cur, disclosureMode)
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
  disclosureMode = false,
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
    const parent = getContainingBlockAncestor(current, disclosureMode)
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
 * Disclosure-only helpers (R5 P1-02 & R6 P1-01) kept strictly separate from `isElementCssVisible`
 * and `getElement2DVisibilityState` so merchant read-receipt dwell stays strictly at baseline.
 */
function parseDisclosureColorAlpha(color: string | null | undefined): number {
  if (!color) return 1
  const trimmed = color.trim().toLowerCase()
  if (!trimmed) return 1
  if (trimmed === 'transparent' || trimmed === 'none') return 0
  // Hex `#RGBA` / `#RRGGBBAA`
  if (/^#[0-9a-f]{4}$/.test(trimmed)) {
    return Number.parseInt(trimmed[4] + trimmed[4], 16) / 255
  }
  if (/^#[0-9a-f]{8}$/.test(trimmed)) {
    return Number.parseInt(trimmed.slice(7, 9), 16) / 255
  }
  const slashMatch = trimmed.match(/\/\s*([0-9.]+%?)\s*\)$/)
  if (slashMatch) {
    const raw = slashMatch[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isNaN(val) ? 1 : Math.max(0, Math.min(1, val))
  }
  const commaAlphaMatch = trimmed.match(/^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+%?)\s*\)$/)
  if (commaAlphaMatch) {
    const raw = commaAlphaMatch[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isNaN(val) ? 1 : Math.max(0, Math.min(1, val))
  }
  return 1
}

function parseMaskStopVisibility(color: string, luminanceMode: boolean): number | null {
  const trimmed = color.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed === 'transparent') return 0
  if (trimmed === 'black') return luminanceMode ? 0 : 1
  if (trimmed === 'white') return 1

  const hex3 = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/)
  if (hex3) {
    const r = Number.parseInt(hex3[1] + hex3[1], 16) / 255
    const g = Number.parseInt(hex3[2] + hex3[2], 16) / 255
    const b = Number.parseInt(hex3[3] + hex3[3], 16) / 255
    return luminanceMode ? 0.2126 * r + 0.7152 * g + 0.0722 * b : 1
  }
  const hex4 = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/)
  if (hex4) {
    const r = Number.parseInt(hex4[1] + hex4[1], 16) / 255
    const g = Number.parseInt(hex4[2] + hex4[2], 16) / 255
    const b = Number.parseInt(hex4[3] + hex4[3], 16) / 255
    const a = Number.parseInt(hex4[4] + hex4[4], 16) / 255
    return luminanceMode ? (0.2126 * r + 0.7152 * g + 0.0722 * b) * a : a
  }
  const hex6 = trimmed.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/)
  if (hex6) {
    const r = Number.parseInt(hex6[1], 16) / 255
    const g = Number.parseInt(hex6[2], 16) / 255
    const b = Number.parseInt(hex6[3], 16) / 255
    return luminanceMode ? 0.2126 * r + 0.7152 * g + 0.0722 * b : 1
  }
  const hex8 = trimmed.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/)
  if (hex8) {
    const r = Number.parseInt(hex8[1], 16) / 255
    const g = Number.parseInt(hex8[2], 16) / 255
    const b = Number.parseInt(hex8[3], 16) / 255
    const a = Number.parseInt(hex8[4], 16) / 255
    return luminanceMode ? (0.2126 * r + 0.7152 * g + 0.0722 * b) * a : a
  }

  const rgbMatch = trimmed.match(
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*(?:,|\/)\s*([0-9.]+%?))?\s*\)$/,
  )
  if (rgbMatch) {
    const toUnit = (tok: string) =>
      tok.endsWith('%') ? Number.parseFloat(tok) / 100 : Number.parseFloat(tok) / 255
    const r = toUnit(rgbMatch[1])
    const g = toUnit(rgbMatch[2])
    const b = toUnit(rgbMatch[3])
    const a = rgbMatch[4] !== undefined
      ? (rgbMatch[4].endsWith('%') ? Number.parseFloat(rgbMatch[4]) / 100 : Number.parseFloat(rgbMatch[4]))
      : 1
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null
    const clampedA = Math.max(0, Math.min(1, a))
    if (!luminanceMode) return clampedA
    const cr = Math.max(0, Math.min(1, r))
    const cg = Math.max(0, Math.min(1, g))
    const cb = Math.max(0, Math.min(1, b))
    return (0.2126 * cr + 0.7152 * cg + 0.0722 * cb) * clampedA
  }

  const hslMatch = trimmed.match(
    /^hsla?\(\s*([+-]?[0-9.]+(?:deg|rad|grad|turn)?)\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*(?:,|\/)\s*([0-9.]+%?))?\s*\)$/,
  )
  if (hslMatch) {
    const l = Number.parseFloat(hslMatch[3]) / 100
    const a = hslMatch[4] !== undefined
      ? (hslMatch[4].endsWith('%') ? Number.parseFloat(hslMatch[4]) / 100 : Number.parseFloat(hslMatch[4]))
      : 1
    if (Number.isNaN(l) || Number.isNaN(a)) return null
    const clampedA = Math.max(0, Math.min(1, a))
    if (!luminanceMode) return clampedA
    return l <= 0.01 ? 0 : Math.max(0, Math.min(1, l)) * clampedA
  }

  // Unknown/exotic color syntax in a CSS mask cannot be proven visible -> fail closed (R13 P1-02).
  return null
}

function splitTopLevelCsv(value: string): string[] {
  return splitCssList(value, ',')
}

function splitCssList(value: string, delimiter: ',' | '/'): string[] {
  const parts: string[] = []
  let depth = 0
  let inQuote: string | null = null
  let start = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (inQuote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
    } else if (ch === '(') {
      depth += 1
    } else if (ch === ')' && depth > 0) {
      depth -= 1
    } else if (ch === delimiter && depth === 0) {
      parts.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = value.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function hasNonTranslationTransformInChain(node: HTMLElement): boolean {
  let cur: HTMLElement | null = node
  while (cur) {
    const s = window.getComputedStyle(cur)
    if (s.display === 'contents') {
      cur = visibilityParent(cur, true)
      continue
    }
    const rawZoom = ((s as unknown as { zoom?: string }).zoom || s.getPropertyValue?.('zoom') || '').trim().toLowerCase()
    if (rawZoom && rawZoom !== 'normal' && rawZoom !== '1') {
      const z = rawZoom.endsWith('%') ? Number.parseFloat(rawZoom) / 100 : Number.parseFloat(rawZoom)
      if (!Number.isFinite(z) || Math.abs(z - 1) > 1e-3) return true
    }
    const rawScale = ((s as unknown as { scale?: string }).scale || s.getPropertyValue?.('scale') || '').trim().toLowerCase()
    if (rawScale && rawScale !== 'none') {
      const nums = splitTopLevelWhitespace(rawScale).map((t) =>
        t.endsWith('%') ? Number.parseFloat(t) / 100 : Number.parseFloat(t),
      )
      if (nums.length === 0 || nums.some((n) => !Number.isFinite(n) || Math.abs(n - 1) > 1e-3)) return true
    }
    const rawRotate = ((s as unknown as { rotate?: string }).rotate || s.getPropertyValue?.('rotate') || '').trim().toLowerCase()
    if (rawRotate && rawRotate !== 'none') {
      const angleMatch = rawRotate.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|grad|turn)$/)
      if (!angleMatch || Math.abs(Number.parseFloat(angleMatch[1])) > 1e-3) return true
    }
    const rawTransform = (s.transform || '').trim().toLowerCase()
    if (rawTransform && rawTransform !== 'none') {
      const m2 = rawTransform.match(
        /^matrix\(\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*,\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*,\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*,\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*,/,
      )
      if (m2) {
        const a = Number.parseFloat(m2[1])
        const b = Number.parseFloat(m2[2])
        const c = Number.parseFloat(m2[3])
        const d = Number.parseFloat(m2[4])
        if (
          Math.abs(a - 1) > 1e-3
          || Math.abs(b) > 1e-3
          || Math.abs(c) > 1e-3
          || Math.abs(d - 1) > 1e-3
        ) {
          return true
        }
      } else if (!/^(?:translate[xy]?\([^)]*\)\s*)+$/.test(rawTransform)) {
        return true
      }
    }
    if (cur === document.documentElement) break
    cur = visibilityParent(cur, true)
  }
  return false
}

function parseCssAngleDeg(raw: string): number | null {
  const m = raw.trim().toLowerCase().match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|grad|turn)$/)
  if (!m) return null
  const val = Number.parseFloat(m[1])
  if (!Number.isFinite(val)) return null
  switch (m[2]) {
    case 'deg':
      return val
    case 'rad':
      return (val * 180) / Math.PI
    case 'grad':
      return val * 0.9
    case 'turn':
      return val * 360
    default:
      return null
  }
}

type MaskLinearDirection =
  | { kind: 'x'; dir: 1 | -1; gradLen: number }
  | { kind: 'y'; dir: 1 | -1; gradLen: number }
  | { kind: 'diagonal'; gradLen: number }

function parseLinearGradientDirection(
  prelude: string,
  tileW: number,
  tileH: number,
): { consumed: boolean; direction: MaskLinearDirection } | null {
  const lower = prelude.trim().toLowerCase()
  // Reject non-srgb interpolation syntax we cannot prove equivalent in alpha/luminance space.
  if (/\bin\s+[a-z0-9-]+/i.test(lower)) return null

  if (lower === 'to bottom') return { consumed: true, direction: { kind: 'y', dir: 1, gradLen: tileH } }
  if (lower === 'to top') return { consumed: true, direction: { kind: 'y', dir: -1, gradLen: tileH } }
  if (lower === 'to right') return { consumed: true, direction: { kind: 'x', dir: 1, gradLen: tileW } }
  if (lower === 'to left') return { consumed: true, direction: { kind: 'x', dir: -1, gradLen: tileW } }
  if (/^to\s+(?:(?:top|bottom)\s+(?:left|right)|(?:left|right)\s+(?:top|bottom))$/.test(lower)) {
    return { consumed: true, direction: { kind: 'diagonal', gradLen: Math.hypot(tileW, tileH) } }
  }
  if (lower.startsWith('to ')) return null

  const deg = parseCssAngleDeg(lower)
  if (deg !== null) {
    const norm = ((deg % 360) + 360) % 360
    if (Math.abs(norm - 0) < 1e-2 || Math.abs(norm - 360) < 1e-2) {
      return { consumed: true, direction: { kind: 'y', dir: -1, gradLen: tileH } }
    }
    if (Math.abs(norm - 180) < 1e-2) {
      return { consumed: true, direction: { kind: 'y', dir: 1, gradLen: tileH } }
    }
    if (Math.abs(norm - 90) < 1e-2) {
      return { consumed: true, direction: { kind: 'x', dir: 1, gradLen: tileW } }
    }
    if (Math.abs(norm - 270) < 1e-2) {
      return { consumed: true, direction: { kind: 'x', dir: -1, gradLen: tileW } }
    }
    const rad = (norm * Math.PI) / 180
    const gradLen = Math.abs(tileW * Math.sin(rad)) + Math.abs(tileH * Math.cos(rad))
    return { consumed: true, direction: { kind: 'diagonal', gradLen } }
  }

  return { consumed: false, direction: { kind: 'y', dir: 1, gradLen: tileH } }
}

function resolveMaskPositionCoord(
  rawToken: string,
  axis: 'x' | 'y',
  boxLen: number,
  tileLen: number,
  style: CSSStyleDeclaration,
): number {
  const tok = rawToken.trim().toLowerCase()
  const freeSpace = boxLen - tileLen
  if (tok === 'center') return freeSpace * 0.5
  if (axis === 'x' && tok === 'left') return 0
  if (axis === 'x' && tok === 'right') return freeSpace
  if (axis === 'y' && tok === 'top') return 0
  if (axis === 'y' && tok === 'bottom') return freeSpace
  const res = evalClipMathValue(tok, freeSpace, style, 12, true)
  if (!res || !res.isLength || !Number.isFinite(res.value)) return Number.NaN
  return res.value
}

function resolveMaskPositionPair(
  rawPos: string,
  boxW: number,
  boxH: number,
  tileW: number,
  tileH: number,
  style: CSSStyleDeclaration,
): { x: number; y: number } | null {
  const tokens = splitTopLevelWhitespace(rawPos.trim().toLowerCase())
  if (tokens.length === 0) return { x: 0, y: 0 }
  if (tokens.length === 1) {
    const t0 = tokens[0]
    if (t0 === 'top' || t0 === 'bottom') {
      const y = resolveMaskPositionCoord(t0, 'y', boxH, tileH, style)
      return Number.isNaN(y) ? null : { x: (boxW - tileW) * 0.5, y }
    }
    const x = resolveMaskPositionCoord(t0, 'x', boxW, tileW, style)
    return Number.isNaN(x) ? null : { x, y: (boxH - tileH) * 0.5 }
  }
  if (tokens.length === 2) {
    let tx = tokens[0]
    let ty = tokens[1]
    if ((tx === 'top' || tx === 'bottom') && (ty === 'left' || ty === 'right' || ty === 'center')) {
      const tmp = tx
      tx = ty
      ty = tmp
    }
    const x = resolveMaskPositionCoord(tx, 'x', boxW, tileW, style)
    const y = resolveMaskPositionCoord(ty, 'y', boxH, tileH, style)
    if (Number.isNaN(x) || Number.isNaN(y)) return null
    return { x, y }
  }
  // 3/4-value edge-offset syntax not provably simple -> fail closed (Chromium serializes 2 tokens).
  return null
}

const MAX_MASK_VISIBLE_RECTS = 32

function normalizeDisjointIntervals(
  raw: Array<[number, number]>,
  clipMin: number,
  clipMax: number,
): Array<[number, number]> | null {
  if (!(clipMax > clipMin)) return null
  const clipped: Array<[number, number]> = []
  for (const [start, end] of raw) {
    const l = Math.max(clipMin, start)
    const r = Math.min(clipMax, end)
    if (r > l) clipped.push([l, r])
  }
  if (clipped.length === 0) return null
  clipped.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = [clipped[0]]
  for (let i = 1; i < clipped.length; i += 1) {
    const prev = merged[merged.length - 1]
    const cur = clipped[i]
    // Merge ONLY overlapping or touching intervals — NEVER bridge transparent gaps (R14 P1-02).
    if (cur[0] <= prev[1]) {
      if (cur[1] > prev[1]) prev[1] = cur[1]
    } else {
      merged.push([cur[0], cur[1]])
      if (merged.length > MAX_MASK_VISIBLE_RECTS) return null
    }
  }
  return merged
}

function coversFullTile(localIntervals: Array<[number, number]>, tileLen: number): boolean {
  const normalized = normalizeDisjointIntervals(localIntervals, 0, tileLen)
  return Boolean(normalized && normalized.length === 1 && normalized[0][0] === 0 && normalized[0][1] === tileLen)
}

/**
 * Projects a mask tile's exact visible local intervals along one axis (in `mask-origin` local
 * coordinates) and clips them to `[clipMin, clipMax]` (derived from `mask-clip`, R15 P1-02)
 * under CSS `mask-repeat` (`no-repeat`, `repeat`, `space`, `round`) WITHOUT merging disjoint
 * visible strips across transparent gaps (R14 P1-01/P1-02, R15 P1-01).
 *
 * - `space`: degenerates to a single tile at `pos` when `tileLen * 2 > originLen`; otherwise spaces tiles across `[0, originLen]`.
 * - `round`: scales tile to `scaledTile = originLen / Math.max(1, Math.round(originLen / tileLen))` AND still honors `pos` offset (R15 P1-01)!
 */
function projectAxisTileIntervals(
  localIntervals: Array<[number, number]>,
  tileLen: number,
  originLen: number,
  clipMin: number,
  clipMax: number,
  pos: number,
  rep: string,
): Array<[number, number]> | null {
  if (!(tileLen > 0) || !(originLen > 0) || !(clipMax > clipMin) || localIntervals.length === 0) {
    return null
  }
  const out: Array<[number, number]> = []

  // CSS spec: `space` with fewer than 2 fitting tiles places a single tile at `mask-position` (same as `no-repeat`).
  const effectiveRep = rep === 'space' && tileLen * 2 > originLen ? 'no-repeat' : rep

  if (effectiveRep === 'no-repeat') {
    for (const [a, b] of localIntervals) out.push([pos + a, pos + b])
    return normalizeDisjointIntervals(out, clipMin, clipMax)
  }

  if (effectiveRep === 'space') {
    const count = Math.floor(originLen / tileLen)
    if (count < 2) {
      for (const [a, b] of localIntervals) out.push([pos + a, pos + b])
      return normalizeDisjointIntervals(out, clipMin, clipMax)
    }
    const gap = (originLen - count * tileLen) / (count - 1)
    if (count > MAX_MASK_VISIBLE_RECTS) {
      return coversFullTile(localIntervals, tileLen) && gap <= 0
        ? normalizeDisjointIntervals([[0, originLen]], clipMin, clipMax)
        : null
    }
    for (let k = 0; k < count; k += 1) {
      const offset = k * (tileLen + gap)
      for (const [a, b] of localIntervals) out.push([offset + a, offset + b])
    }
    return normalizeDisjointIntervals(out, clipMin, clipMax)
  }

  // A round tile is already sized before resolving absolute color stops.
  if (effectiveRep === 'repeat' || effectiveRep === 'round') {
    if (coversFullTile(localIntervals, tileLen)) return [[clipMin, clipMax]]
    const kStart = Math.floor((clipMin - pos) / tileLen) - 1
    const kEnd = Math.ceil((clipMax - pos) / tileLen) + 1
    if (!Number.isSafeInteger(kStart) || !Number.isSafeInteger(kEnd) || kEnd - kStart > MAX_MASK_VISIBLE_RECTS) return null
    for (let k = kStart; k <= kEnd; k += 1) {
      const offset = pos + k * tileLen
      for (const [a, b] of localIntervals) out.push([offset + a, offset + b])
    }
    return normalizeDisjointIntervals(out, clipMin, clipMax)
  }

  return null
}

function computeElementCssBox(
  borderBox: VisibleRect2D,
  style: CSSStyleDeclaration,
  boxKind: 'border-box' | 'padding-box' | 'content-box',
): VisibleRect2D | null {
  if (boxKind === 'border-box') return borderBox
  const bL = pxOrZero(style.borderLeftWidth)
  const bR = pxOrZero(style.borderRightWidth)
  const bT = pxOrZero(style.borderTopWidth)
  const bB = pxOrZero(style.borderBottomWidth)
  if (boxKind === 'padding-box') {
    const l = borderBox.left + bL
    const r = borderBox.right - bR
    const t = borderBox.top + bT
    const b = borderBox.bottom - bB
    return r > l + 0.5 && b > t + 0.5 ? { left: l, top: t, right: r, bottom: b } : null
  }
  const pL = pxOrZero(style.paddingLeft)
  const pR = pxOrZero(style.paddingRight)
  const pT = pxOrZero(style.paddingTop)
  const pB = pxOrZero(style.paddingBottom)
  const l = borderBox.left + bL + pL
  const r = borderBox.right - bR - pR
  const t = borderBox.top + bT + pT
  const b = borderBox.bottom - bB - pB
  return r > l + 0.5 && b > t + 0.5 ? { left: l, top: t, right: r, bottom: b } : null
}

// Blink lays out repeated images in 1/64 CSS px before rasterizing at device scale.
// Resolve absolute and mixed stops against that same length, while retaining
// the original positioning coordinates for projection and non-repeating images.
function paintTileLength(tile: number, repeat: string, area: number): number | undefined {
  if (repeat === 'no-repeat' || (repeat === 'space' && area < 2 * tile)) return undefined
  return Math.max(1, Math.floor(tile * 64)) / 64
}

function linearGradientIntervals(
  gradInner: string,
  effTileW: number,
  effTileH: number,
  style: CSSStyleDeclaration,
  mode: 'paint' | 'alpha' | 'luminance',
  opacity = 1,
  rasterized = false,
) {
  // Parse linear-gradient direction and exact color stops against the FINAL concrete tile size
  // `(effTileW, effTileH)` so `mask-repeat: round` never rescales absolute `px` stops (R16 P1-01).
  const args = splitTopLevelCsv(gradInner)
  if (args.length < 2) return null
  const dirParsed = parseLinearGradientDirection(args[0], effTileW, effTileH)
  if (!dirParsed) return null
  const stopArgs = dirParsed.consumed ? args.slice(1) : args
  if (stopArgs.length < 2) return null
  const gradLen = dirParsed.direction.gradLen
  if (!(gradLen > 0)) return null

  const stops: Array<{ vis: number; pos: number | null }> = []
  for (const stopArg of stopArgs) {
    const tokens = splitTopLevelWhitespace(stopArg)
    if (!tokens.length || tokens.length > 3) return null
    const color = mode === 'paint' && tokens[0].toLowerCase() === 'currentcolor' ? style.color : tokens[0]
    const vis = parseMaskStopVisibility(color, mode === 'luminance')
    if (vis === null) return null
    if (tokens.length === 1) stops.push({ vis, pos: null })
    for (const token of tokens.slice(1)) {
      const px = resolveClipLengthPx(token, gradLen, style)
      if (!Number.isFinite(px)) return null
      const length = rasterized && !token.endsWith('%') ? Math.fround(px) : px
      stops.push({ vis, pos: length / gradLen })
    }
  }

  // CSS Color Stop Fixup:
  if (stops[0].pos === null) stops[0].pos = 0
  if (stops[stops.length - 1].pos === null) stops[stops.length - 1].pos = 1
  let maxSoFar = -Infinity
  for (const s of stops) {
    if (s.pos !== null) {
      if (s.pos < maxSoFar) s.pos = maxSoFar
      else maxSoFar = s.pos
    }
  }
  let i = 0
  while (i < stops.length) {
    if (stops[i].pos === null) {
      const prevIdx = i - 1
      let nextIdx = i + 1
      while (nextIdx < stops.length && stops[nextIdx].pos === null) nextIdx += 1
      const startPos = stops[prevIdx].pos as number
      const endPos = stops[nextIdx].pos as number
      const span = nextIdx - prevIdx
      for (let j = i; j < nextIdx; j += 1) {
        stops[j].pos = startPos + ((endPos - startPos) * (j - prevIdx)) / span
      }
      i = nextIdx
    } else {
      i += 1
    }
  }

  // Masks must prove visible content. Paint occludes at the same effective
  // alpha threshold as a solid background, including exactly 0.2.
  const threshold = mode === 'paint' ? 0.2 / opacity : 0.01
  const visible = (value: number) => mode === 'paint' ? value >= threshold : value > threshold
  const visIntervals: Array<[number, number]> = []
  const firstPos = stops[0].pos as number
  if (visible(stops[0].vis) && firstPos > 0) {
    visIntervals.push([0, Math.min(1, firstPos)])
  }
  for (let sIdx = 0; sIdx < stops.length - 1; sIdx += 1) {
    const s0 = stops[sIdx]
    const s1 = stops[sIdx + 1]
    const p0 = s0.pos as number
    const p1 = s1.pos as number
    if (p1 <= p0) continue
    const segA = Math.max(0, p0)
    const segB = Math.min(1, p1)
    if (segB <= segA) continue
    const vA = s0.vis + ((segA - p0) / (p1 - p0)) * (s1.vis - s0.vis)
    const vB = s0.vis + ((segB - p0) / (p1 - p0)) * (s1.vis - s0.vis)
    if (visible(vA) && visible(vB)) {
      visIntervals.push([segA, segB])
    } else if (visible(vA) && !visible(vB)) {
      const tCross = (vA - threshold) / (vA - vB)
      visIntervals.push([segA, segA + tCross * (segB - segA)])
    } else if (!visible(vA) && visible(vB)) {
      const tCross = (threshold - vA) / (vB - vA)
      visIntervals.push([segA + tCross * (segB - segA), segB])
    }
  }
  const lastStop = stops[stops.length - 1]
  const lastPos = lastStop.pos as number
  if (visible(lastStop.vis) && lastPos < 1) {
    visIntervals.push([Math.max(0, lastPos), 1])
  }

  return { direction: dirParsed.direction, visIntervals, allVisible: stops.every((stop) => visible(stop.vis)) }
}

type DisclosureMaskResult = DisclosureVisualOccluder[] | 'unmasked' | 'invisible'

/**
 * Conservative, allowlist-based CSS mask geometry & color-stop verifier for disclosure gates (R13/R14 P1-01/02).
 * Returns `'unmasked'` when no mask is active, the EXACT list of provably visible `VisibleRect2D[]` strips
 * (NEVER merging disjoint strips across transparent gaps!), or `'invisible'` (fail-closed) whenever the mask
 * hides content or cannot be proven visible (e.g. off-box `mask-position` with `no-repeat` or single-tile
 * `mask-repeat: space`, zero-width opaque stop `transparent 100%, black 100%`, luminance-mode black,
 * `exclude`/`subtract`/`intersect` compositing, `radial-gradient`/`conic-gradient`/`url(...)`, or transforms).
 */
function getDisclosureMaskVisibleRects(
  node: HTMLElement,
  style: CSSStyleDeclaration,
  paintBox?: DOMRect,
): DisclosureMaskResult {
  if (style.display === 'contents') return 'unmasked'
  const rawMask = (
    style.maskImage
    || (style as unknown as { webkitMaskImage?: string }).webkitMaskImage
    || style.getPropertyValue?.('mask-image')
    || style.getPropertyValue?.('-webkit-mask-image')
    || ''
  ).trim()
  if (!rawMask || rawMask.toLowerCase() === 'none') return 'unmasked'

  // The banner must prove visibility. An overlay must prove absence of paint.
  // Unsupported masks must not turn a potentially opaque cover into a transparent one.
  const unknown = paintBox ? 'unmasked' : 'invisible'
  if (paintBox && !hasDisclosureImagePaint(rawMask, style.color)) return 'invisible'
  const rawMaskSize = (
    style.maskSize
    || (style as unknown as { webkitMaskSize?: string }).webkitMaskSize
    || style.getPropertyValue?.('mask-size')
    || style.getPropertyValue?.('-webkit-mask-size')
    || ''
  ).trim()
  const maskSizes = rawMaskSize ? splitTopLevelCsv(rawMaskSize) : []

  const layers = splitTopLevelCsv(rawMask)
  // Explicit zero remains zero under transforms and for image types whose
  // contents cannot be inspected. An additive sibling can still paint.
  if (maskSizes.length && layers.every((_, i) =>
    splitTopLevelWhitespace(maskSizes[i % maskSizes.length]).some((v) => /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:px|%|em|rem|vh|vw)?$/i.test(v)),
  )) return 'invisible'
  if (hasNonTranslationTransformInChain(node)) return unknown

  const rawMaskOrigin = (
    style.maskOrigin
    || (style as unknown as { webkitMaskOrigin?: string }).webkitMaskOrigin
    || style.getPropertyValue?.('mask-origin')
    || style.getPropertyValue?.('-webkit-mask-origin')
    || ''
  ).trim().toLowerCase()
  const maskOrigins = rawMaskOrigin ? splitTopLevelCsv(rawMaskOrigin) : []
  if (maskOrigins.some((o) => !/^(?:border-box|padding-box|content-box)$/.test(o))) {
    return unknown
  }

  const rawMaskClip = (
    style.maskClip
    || (style as unknown as { webkitMaskClip?: string }).webkitMaskClip
    || style.getPropertyValue?.('mask-clip')
    || style.getPropertyValue?.('-webkit-mask-clip')
    || ''
  ).trim().toLowerCase()
  const maskClips = rawMaskClip ? splitTopLevelCsv(rawMaskClip) : []
  if (maskClips.some((c) => !/^(?:border-box|padding-box|content-box|no-clip)$/.test(c))) {
    return unknown
  }

  if (paintBox && layers.length !== 1) return 'unmasked'
  let resolvedLayer = false
  if (layers.length === 0) return unknown

  const rawComposite = (
    style.maskComposite
    || (style as unknown as { webkitMaskComposite?: string }).webkitMaskComposite
    || style.getPropertyValue?.('mask-composite')
    || style.getPropertyValue?.('-webkit-mask-composite')
    || ''
  ).trim().toLowerCase()
  if (layers.length > 1 && rawComposite) {
    const comps = splitTopLevelCsv(rawComposite)
    if (comps.some((c) => c !== 'add' && c !== 'source-over')) return unknown
  }

  const rawMaskMode = (
    style.maskMode
    || style.getPropertyValue?.('mask-mode')
    || ''
  ).trim().toLowerCase()
  const maskModes = rawMaskMode ? splitTopLevelCsv(rawMaskMode) : []

  const posXProp = (
    style.getPropertyValue?.('mask-position-x')
    || style.getPropertyValue?.('-webkit-mask-position-x')
    || ''
  ).trim()
  const posYProp = (
    style.getPropertyValue?.('mask-position-y')
    || style.getPropertyValue?.('-webkit-mask-position-y')
    || ''
  ).trim()
  const rawMaskPosition = (
    style.maskPosition
    || (style as unknown as { webkitMaskPosition?: string }).webkitMaskPosition
    || style.getPropertyValue?.('mask-position')
    || style.getPropertyValue?.('-webkit-mask-position')
    || (posXProp || posYProp ? `${posXProp || '0%'} ${posYProp || '0%'}` : '')
  ).trim()
  const maskPositions = rawMaskPosition ? splitTopLevelCsv(rawMaskPosition) : []

  const rawMaskRepeat = (
    style.maskRepeat
    || (style as unknown as { webkitMaskRepeat?: string }).webkitMaskRepeat
    || style.getPropertyValue?.('mask-repeat')
    || style.getPropertyValue?.('-webkit-mask-repeat')
    || ''
  ).trim().toLowerCase()
  const maskRepeats = rawMaskRepeat ? splitTopLevelCsv(rawMaskRepeat) : []

  const rect = paintBox ?? node.getBoundingClientRect()
  const hasBox = rect.width > 0 && rect.height > 0
  const borderBox: VisibleRect2D = hasBox
    ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    : { left: 0, top: 0, right: 100, bottom: 100 }

  const visibleRects: DisclosureVisualOccluder[] = []

  for (let idx = 0; idx < layers.length; idx += 1) {
    const layer = layers[idx]
    const lower = layer.toLowerCase()
    if (!lower.startsWith('linear-gradient(') || !lower.endsWith(')')) continue
    const gradInner = extractCssFunctionArgs(layer, 'linear-gradient')
    if (!gradInner) continue

    const mode = (maskModes[idx] ?? maskModes[0] ?? 'match-source').toLowerCase()
    if (mode !== 'alpha' && mode !== 'match-source' && mode !== 'luminance') continue
    const luminanceMode = mode === 'luminance'

    // R15 P1-02: compute exact `mask-origin` positioning box and `mask-clip` clipping box.
    const originKind = (maskOrigins[idx] ?? maskOrigins[0] ?? 'border-box') as 'border-box' | 'padding-box' | 'content-box'
    const clipKind = (maskClips[idx] ?? maskClips[0] ?? 'border-box') as 'border-box' | 'padding-box' | 'content-box' | 'no-clip'
    const originBox = hasBox ? computeElementCssBox(borderBox, style, originKind) : borderBox
    if (!originBox) continue
    const clipBox =
      clipKind === 'no-clip'
        ? borderBox
        : (hasBox ? computeElementCssBox(borderBox, style, clipKind) : borderBox)
    if (!clipBox) continue

    const originW = originBox.right - originBox.left
    const originH = originBox.bottom - originBox.top
    const clipMinX = clipBox.left - originBox.left
    const clipMaxX = clipBox.right - originBox.left
    const clipMinY = clipBox.top - originBox.top
    const clipMaxY = clipBox.bottom - originBox.top

    // Parse mask-size against `originBox` (R15 P1-02).
    const sizeRaw = (maskSizes[idx % maskSizes.length] ?? 'auto').trim().toLowerCase()
    const sizeTokens = splitTopLevelWhitespace(sizeRaw)
    if (sizeTokens.length === 0 || sizeTokens.length > 2) continue
    let tileW: number
    let tileH: number
    if (sizeTokens.length === 1) {
      const t0 = sizeTokens[0]
      if (t0 === 'auto' || t0 === 'cover' || t0 === 'contain') {
        tileW = originW
        tileH = originH
      } else {
        tileW = resolveClipLengthPx(t0, originW, style)
        tileH = originH
      }
    } else {
      tileW = sizeTokens[0] === 'auto' ? originW : resolveClipLengthPx(sizeTokens[0], originW, style)
      tileH = sizeTokens[1] === 'auto' ? originH : resolveClipLengthPx(sizeTokens[1], originH, style)
    }
    if (tileW <= 0 || tileH <= 0) {
      resolvedLayer = true
      continue
    }
    if (!Number.isFinite(tileW) || !Number.isFinite(tileH)) continue

    // Parse mask-repeat BEFORE mask-position so `round` resolves percentage positions against scaled tile size (R15 P1-01).
    const repRaw = (maskRepeats[idx] ?? maskRepeats[0] ?? 'repeat').trim().toLowerCase()
    const repTokens = splitTopLevelWhitespace(repRaw)
    let repX: string
    let repY: string
    if (repTokens.length === 1) {
      if (repTokens[0] === 'repeat-x') {
        repX = 'repeat'
        repY = 'no-repeat'
      } else if (repTokens[0] === 'repeat-y') {
        repX = 'no-repeat'
        repY = 'repeat'
      } else {
        repX = repTokens[0]
        repY = repTokens[0]
      }
    } else if (repTokens.length === 2) {
      repX = repTokens[0]
      repY = repTokens[1]
    } else {
      continue
    }
    const validRepeat = (r: string) => r === 'repeat' || r === 'no-repeat' || r === 'space' || r === 'round'
    if (!validRepeat(repX) || !validRepeat(repY)) continue

    const effTileW = repX === 'round' ? originW / Math.max(1, Math.round(originW / tileW)) : tileW
    const effTileH = repY === 'round' ? originH / Math.max(1, Math.round(originH / tileH)) : tileH

    // Parse mask-position relative to `originBox` (R15 P1-01 & P1-02).
    const posRaw = maskPositions[idx] ?? maskPositions[0] ?? '0% 0%'
    const posPair = resolveMaskPositionPair(posRaw, originW, originH, effTileW, effTileH, style)
    if (!posPair) continue

    const tile = paintBox ? {
      w: paintTileLength(effTileW, repX, originW), h: paintTileLength(effTileH, repY, originH),
    } : undefined
    const parsed = linearGradientIntervals(
      gradInner, tile?.w ?? effTileW, tile?.h ?? effTileH, style,
      luminanceMode ? 'luminance' : 'alpha', 1, Boolean(tile),
    )
    if (!parsed) continue
    const { direction, visIntervals, allVisible } = parsed
    const intervals = visIntervals.filter(([a, b]) => b > a)
    if (!intervals.length) {
      resolvedLayer = true
      continue
    }
    if (direction.kind === 'diagonal' && !allVisible) continue
    if (paintBox) {
      resolvedLayer = true
      for (const strip of gradientPaintStrips(parsed, effTileW, effTileH, tile)) {
        const region = projectTileStrip(strip, originBox, clipBox, effTileW, effTileH, posPair, repX, repY)
        if (region) visibleRects.push(region)
      }
      continue
    }
    const bands = (axis: 'x' | 'y', length: number): Array<[number, number]> => {
      if (direction.kind !== axis || allVisible) return [[0, length]]
      return intervals.map(([a, b]) => direction.dir === 1
        ? [a * length, b * length] : [(1 - b) * length, (1 - a) * length])
    }
    const localX = bands('x', effTileW)
    const localY = bands('y', effTileH)
    const xIntervals = projectAxisTileIntervals(localX, effTileW, originW, clipMinX, clipMaxX, posPair.x, repX)
    const yIntervals = projectAxisTileIntervals(localY, effTileH, originH, clipMinY, clipMaxY, posPair.y, repY)
    if (!xIntervals || !yIntervals) continue
    resolvedLayer = true
    for (const [x0, x1] of xIntervals) {
      for (const [y0, y1] of yIntervals) {
        // Apply the banner readability floor only after merging adjacent tiles.
        if (hasBox && (x1 - x0 < 1 || y1 - y0 < 1)) continue
        if (visibleRects.length >= MAX_MASK_VISIBLE_RECTS) return unknown
        visibleRects.push({
          left: originBox.left + x0,
          top: originBox.top + y0,
          right: originBox.left + x1,
          bottom: originBox.top + y1,
        })
      }
    }
  }

  return visibleRects.length > 0 ? visibleRects : resolvedLayer ? 'invisible' : unknown
}

function intersectRectListWithRect(rects: VisibleRect2D[], clip: VisibleRect2D): VisibleRect2D[] {
  const out: VisibleRect2D[] = []
  for (const r of rects) {
    const l = Math.max(r.left, clip.left)
    const t = Math.max(r.top, clip.top)
    const ri = Math.min(r.right, clip.right)
    const b = Math.min(r.bottom, clip.bottom)
    if (ri > l + 0.01 && b > t + 0.01) {
      out.push({ left: l, top: t, right: ri, bottom: b })
    }
  }
  return out
}

function intersectRectLists(a: VisibleRect2D[], b: VisibleRect2D[]): VisibleRect2D[] {
  const out: VisibleRect2D[] = []
  for (const r1 of a) {
    for (const r2 of b) {
      const l = Math.max(r1.left, r2.left)
      const t = Math.max(r1.top, r2.top)
      const ri = Math.min(r1.right, r2.right)
      const bo = Math.min(r1.bottom, r2.bottom)
      if (ri > l + 0.01 && bo > t + 0.01) {
        if (out.length >= MAX_MASK_VISIBLE_RECTS) return []
        out.push({ left: l, top: t, right: ri, bottom: bo })
      }
    }
  }
  return out
}

function extractCssFunctionArgs(raw: string, fnName: string): string | null {
  const re = new RegExp(`(?:^|[\\s,(])${fnName}\\(`, 'i')
  const match = re.exec(raw)
  if (!match) return null
  const openIdx = match.index + match[0].length - 1
  let depth = 0
  let inQuote: string | null = null
  for (let i = openIdx; i < raw.length; i += 1) {
    const ch = raw[i]
    if (inQuote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
    } else if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      depth -= 1
      if (depth === 0) {
        return raw.slice(openIdx + 1, i).trim()
      }
    }
  }
  return null
}

function splitTopLevelWhitespace(value: string): string[] {
  const tokens: string[] = []
  let depth = 0
  let inQuote: string | null = null
  let start = -1
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (inQuote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      if (start < 0) start = i
      inQuote = ch
    } else if (ch === '(') {
      if (start < 0) start = i
      depth += 1
    } else if (ch === ')' && depth > 0) {
      depth -= 1
    } else if (/\s/.test(ch) && depth === 0) {
      if (start >= 0) {
        tokens.push(value.slice(start, i))
        start = -1
      }
    } else if (start < 0) {
      start = i
    }
  }
  if (start >= 0) tokens.push(value.slice(start))
  return tokens
}

function stripBalancedOuterParens(expr: string): string {
  let out = expr.trim()
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0
    let wrapsAll = true
    for (let i = 0; i < out.length; i += 1) {
      const ch = out[i]
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0 && i < out.length - 1) {
          wrapsAll = false
          break
        }
      }
    }
    if (!wrapsAll || depth !== 0) break
    out = out.slice(1, -1).trim()
  }
  return out
}

function splitTopLevelAdditiveTerms(expr: string): Array<{ sign: number; expr: string }> | null {
  const terms: Array<{ sign: number; expr: string }> = []
  let depth = 0
  let sign = 1
  let segStart = 0
  let foundOp = false
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return null
    } else if (
      depth === 0
      && (ch === '+' || ch === '-')
      && i > segStart
      && /\s/.test(expr[i - 1])
      && i + 1 < expr.length
      && /\s/.test(expr[i + 1])
    ) {
      const seg = expr.slice(segStart, i).trim()
      if (!seg) return null
      terms.push({ sign, expr: seg })
      sign = ch === '-' ? -1 : 1
      segStart = i + 1
      foundOp = true
    }
  }
  if (depth !== 0 || !foundOp) return null
  const lastSeg = expr.slice(segStart).trim()
  if (!lastSeg) return null
  terms.push({ sign, expr: lastSeg })
  return terms
}

function splitTopLevelMultiplicativeTerms(expr: string): Array<{ op: '*' | '/'; expr: string }> | null {
  const factors: Array<{ op: '*' | '/'; expr: string }> = []
  let depth = 0
  let op: '*' | '/' = '*'
  let segStart = 0
  let foundOp = false
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return null
    } else if (depth === 0 && (ch === '*' || ch === '/') && i > segStart) {
      const seg = expr.slice(segStart, i).trim()
      if (!seg) return null
      factors.push({ op, expr: seg })
      op = ch
      segStart = i + 1
      foundOp = true
    }
  }
  if (depth !== 0 || !foundOp) return null
  const lastSeg = expr.slice(segStart).trim()
  if (!lastSeg) return null
  factors.push({ op, expr: lastSeg })
  return factors
}

interface ClipMathValue {
  value: number
  isLength: boolean
}

function evalClipMathValue(
  rawExpr: string | undefined,
  axisPx: number,
  style: CSSStyleDeclaration,
  depthLimit = 12,
  allowAnyPercentAxis = false,
): ClipMathValue | null {
  if (!rawExpr || depthLimit <= 0) return null
  const token = stripBalancedOuterParens(rawExpr.trim().toLowerCase())
  if (!token) return null

  if (token.startsWith('calc(') && token.endsWith(')') && extractCssFunctionArgs(token, 'calc') === token.slice(5, -1).trim()) {
    return evalClipMathValue(token.slice(5, -1), axisPx, style, depthLimit - 1, allowAnyPercentAxis)
  }
  if (token.startsWith('min(') && token.endsWith(')') && extractCssFunctionArgs(token, 'min') === token.slice(4, -1).trim()) {
    const args = splitTopLevelCsv(token.slice(4, -1))
    if (args.length === 0) return null
    let best = Infinity
    let isLength: boolean | null = null
    for (const arg of args) {
      const res = evalClipMathValue(arg, axisPx, style, depthLimit - 1, allowAnyPercentAxis)
      if (!res || Number.isNaN(res.value)) return null
      if (isLength === null) isLength = res.isLength
      else if (isLength !== res.isLength && res.value !== 0) return null
      if (res.value < best) best = res.value
    }
    return { value: best, isLength: isLength ?? true }
  }
  if (token.startsWith('max(') && token.endsWith(')') && extractCssFunctionArgs(token, 'max') === token.slice(4, -1).trim()) {
    const args = splitTopLevelCsv(token.slice(4, -1))
    if (args.length === 0) return null
    let best = -Infinity
    let isLength: boolean | null = null
    for (const arg of args) {
      const res = evalClipMathValue(arg, axisPx, style, depthLimit - 1, allowAnyPercentAxis)
      if (!res || Number.isNaN(res.value)) return null
      if (isLength === null) isLength = res.isLength
      else if (isLength !== res.isLength && res.value !== 0) return null
      if (res.value > best) best = res.value
    }
    return { value: best, isLength: isLength ?? true }
  }
  if (token.startsWith('clamp(') && token.endsWith(')') && extractCssFunctionArgs(token, 'clamp') === token.slice(6, -1).trim()) {
    const args = splitTopLevelCsv(token.slice(6, -1))
    if (args.length !== 3) return null
    const lo = evalClipMathValue(args[0], axisPx, style, depthLimit - 1, allowAnyPercentAxis)
    const mid = evalClipMathValue(args[1], axisPx, style, depthLimit - 1, allowAnyPercentAxis)
    const hi = evalClipMathValue(args[2], axisPx, style, depthLimit - 1, allowAnyPercentAxis)
    if (!lo || !mid || !hi) return null
    return { value: Math.max(lo.value, Math.min(mid.value, hi.value)), isLength: lo.isLength || mid.isLength || hi.isLength }
  }

  // Additive arithmetic (`100% + 1px`, `50% - 10px`) inside calc/min/max/clamp (R12 P1-01).
  const additiveTerms = splitTopLevelAdditiveTerms(token)
  if (additiveTerms) {
    let total = 0
    let isLength: boolean | null = null
    for (const term of additiveTerms) {
      const res = evalClipMathValue(term.expr, axisPx, style, depthLimit - 1, allowAnyPercentAxis)
      if (!res || Number.isNaN(res.value)) return null
      if (isLength === null) isLength = res.isLength
      else if (isLength !== res.isLength && res.value !== 0) return null
      total += term.sign * res.value
    }
    return { value: total, isLength: isLength ?? true }
  }

  // Multiplicative arithmetic (`50% * 2`, `200% / 2`).
  const multFactors = splitTopLevelMultiplicativeTerms(token)
  if (multFactors) {
    let acc: ClipMathValue | null = null
    for (const factor of multFactors) {
      const res = evalClipMathValue(factor.expr, axisPx, style, depthLimit - 1, allowAnyPercentAxis)
      if (!res || Number.isNaN(res.value)) return null
      if (acc === null) {
        acc = res
        continue
      }
      if (factor.op === '*') {
        if (acc.isLength && res.isLength) return null
        acc = { value: acc.value * res.value, isLength: acc.isLength || res.isLength }
      } else {
        if (res.isLength || res.value === 0) return null
        acc = { value: acc.value / res.value, isLength: acc.isLength }
      }
    }
    return acc
  }

  // Strict whole-string length / number match (R12 P1-01: NEVER use loose `parseFloat` + `endsWith`).
  const simpleMatch = token.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(px|%|vw|vh|rem|em)?$/)
  if (!simpleMatch) return null
  const num = Number.parseFloat(simpleMatch[1])
  const unit = simpleMatch[2] ?? ''
  if (!Number.isFinite(num)) return null
  if (!unit) {
    return { value: num, isLength: num === 0 }
  }
  if (num === 0) return { value: 0, isLength: true }
  if (unit === '%') {
    return allowAnyPercentAxis || axisPx > 0 ? { value: (num / 100) * axisPx, isLength: true } : null
  }
  if (unit === 'px') return { value: num, isLength: true }
  if (unit === 'vw') {
    return typeof window !== 'undefined' && window.innerWidth > 0
      ? { value: (num / 100) * window.innerWidth, isLength: true }
      : null
  }
  if (unit === 'vh') {
    return typeof window !== 'undefined' && window.innerHeight > 0
      ? { value: (num / 100) * window.innerHeight, isLength: true }
      : null
  }
  if (unit === 'rem' || unit === 'em') {
    const fontPx = Number.parseFloat(style.fontSize || '') || 16
    return { value: num * fontPx, isLength: true }
  }
  return null
}

function resolveClipLengthPx(
  rawToken: string | undefined,
  axisPx: number,
  style: CSSStyleDeclaration,
): number {
  const res = evalClipMathValue(rawToken, axisPx, style)
  if (!res || !res.isLength || !Number.isFinite(res.value)) return Number.NaN
  return res.value
}

function resolveClipPercentOrZero(rawToken: string | undefined): number {
  if (!rawToken) return Number.NaN
  const token = rawToken.trim().toLowerCase()
  const simpleZero = token.match(/^([+-]?0(?:\.0+)?)(?:px|%|em|rem|vw|vh)?$/)
  if (simpleZero) return 0
  const simplePct = token.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/)
  if (simplePct) return Number.parseFloat(simplePct[1])
  if (
    (token.startsWith('calc(') || token.startsWith('min(') || token.startsWith('max(') || token.startsWith('clamp('))
    && token.endsWith(')')
  ) {
    // Reference 100px axis so `calc(100% + 1px)` / `max(100% + 1px, 0px)` / `clamp(0px, 100% + 1px, 1000px)` resolve in 0x0 jsdom fallback.
    return resolveClipLengthPx(token, 100, { fontSize: '16px' } as CSSStyleDeclaration)
  }
  return Number.NaN
}

function resolveClipPositionCoord(
  rawToken: string | undefined,
  axis: 'x' | 'y',
  axisPx: number,
  style: CSSStyleDeclaration,
): number {
  if (!rawToken) return axisPx * 0.5
  const tok = rawToken.trim().toLowerCase()
  if (tok === 'center') return axisPx * 0.5
  if (axis === 'x' && tok === 'left') return 0
  if (axis === 'x' && tok === 'right') return axisPx
  if (axis === 'y' && tok === 'top') return 0
  if (axis === 'y' && tok === 'bottom') return axisPx
  return resolveClipLengthPx(tok, axisPx, style)
}

function resolveShapeRadiusPx(
  rawToken: string | undefined,
  refLen: number,
  centerOffset: number,
  axisPx: number,
  style: CSSStyleDeclaration,
): number {
  if (!rawToken || rawToken === 'farthest-side') {
    return Math.max(Math.abs(centerOffset), Math.abs(axisPx - centerOffset))
  }
  if (rawToken === 'closest-side') {
    return Math.min(Math.abs(centerOffset), Math.abs(axisPx - centerOffset))
  }
  return resolveClipLengthPx(rawToken, refLen, style)
}

type DisclosureClipPathResult =
  | { rect: VisibleRect2D; exact: boolean }
  | 'collapsed'
  | 'unverified'
  | null

function getDisclosureClipPathRect(
  node: HTMLElement,
  style: CSSStyleDeclaration,
  paintBox?: DOMRect,
): DisclosureClipPathResult {
  const rawClipPath = (
    style.clipPath
    || (style as unknown as { webkitClipPath?: string }).webkitClipPath
    || style.getPropertyValue?.('clip-path')
    || style.getPropertyValue?.('-webkit-clip-path')
    || ''
  ).trim().toLowerCase()

  const rect = paintBox ?? node.getBoundingClientRect()
  const hasBox = rect.width > 0 && rect.height > 0

  if (rawClipPath && rawClipPath !== 'none') {
    const paintTransform = paintBox && hasAnyCssTransform(style) ? parseTransform2DMatrix(style) : null
    const transformedChain = hasNonTranslationTransformInChain(node)
      || (paintTransform && (paintTransform.kind === 'unverified' || !isIdentity2DLinear(paintTransform)))
    const hasCustomRefBox = /\b(?:content-box|padding-box|margin-box|fill-box|stroke-box|view-box)\b/.test(rawClipPath)
    if (paintBox && hasCustomRefBox) return 'unverified'
    // R13 P1-01: `clip-path` is evaluated in the element's pre-transform local coordinate space (`offsetWidth`/`offsetHeight`),
    // NOT post-transform `getBoundingClientRect()`. Under any non-translation transform (e.g. `scaleX(2)`, `rotate`, `skew`,
    // `matrix3d`, `zoom` on self or ancestor), detect local collapse when possible and NEVER mark a viewport box `exact: true`.
    if (transformedChain) {
      const localW = paintBox ? 0 : node.offsetWidth
      const localH = paintBox ? 0 : node.offsetHeight
      const hasLocalBox = localW > 0 && localH > 0
      const insetArgsTransformed = extractCssFunctionArgs(rawClipPath, 'inset')
      if (insetArgsTransformed !== null) {
        const beforeRound = insetArgsTransformed.split(/\s+round\b/)[0].trim()
        const vals = splitTopLevelWhitespace(beforeRound)
        if (vals.length > 0) {
          const vTop = vals[0]
          const vRight = vals[1] ?? vTop
          const vBottom = vals[2] ?? vTop
          const vLeft = vals[3] ?? vRight
          if (hasLocalBox) {
            const topPx = resolveClipLengthPx(vTop, localH, style)
            const rightPx = resolveClipLengthPx(vRight, localW, style)
            const bottomPx = resolveClipLengthPx(vBottom, localH, style)
            const leftPx = resolveClipLengthPx(vLeft, localW, style)
            if (
              (!Number.isNaN(topPx) && !Number.isNaN(bottomPx) && Math.max(0, topPx) + Math.max(0, bottomPx) >= localH - 0.01)
              || (!Number.isNaN(leftPx) && !Number.isNaN(rightPx) && Math.max(0, leftPx) + Math.max(0, rightPx) >= localW - 0.01)
            ) {
              return 'collapsed'
            }
          }
          const topPct = resolveClipPercentOrZero(vTop)
          const rightPct = resolveClipPercentOrZero(vRight)
          const bottomPct = resolveClipPercentOrZero(vBottom)
          const leftPct = resolveClipPercentOrZero(vLeft)
          if (
            (!Number.isNaN(topPct) && topPct >= 99.9)
            || (!Number.isNaN(bottomPct) && bottomPct >= 99.9)
            || (!Number.isNaN(leftPct) && leftPct >= 99.9)
            || (!Number.isNaN(rightPct) && rightPct >= 99.9)
            || (!Number.isNaN(topPct) && !Number.isNaN(bottomPct) && topPct + bottomPct >= 99.9)
            || (!Number.isNaN(leftPct) && !Number.isNaN(rightPct) && leftPct + rightPct >= 99.9)
          ) {
            return 'collapsed'
          }
        }
      }
      if (/path\(\s*["']\s*["']\s*\)/.test(rawClipPath)) return 'collapsed'
      return 'unverified'
    }

    // 1. `inset(top right bottom left [round ...])` — balanced-paren args support nested math functions and mixed units (R7/R8/R10/R11 P1-01).
    const insetArgs = extractCssFunctionArgs(rawClipPath, 'inset')
    if (insetArgs !== null) {
      const hasRound = /\s+round\b/.test(insetArgs)
      const beforeRound = insetArgs.split(/\s+round\b/)[0].trim()
      const vals = splitTopLevelWhitespace(beforeRound)
      if (vals.length === 0) return 'unverified'
      const vTop = vals[0]
      const vRight = vals[1] ?? vTop
      const vBottom = vals[2] ?? vTop
      const vLeft = vals[3] ?? vRight
      if (hasBox) {
        const topPx = resolveClipLengthPx(vTop, rect.height, style)
        const rightPx = resolveClipLengthPx(vRight, rect.width, style)
        const bottomPx = resolveClipLengthPx(vBottom, rect.height, style)
        const leftPx = resolveClipLengthPx(vLeft, rect.width, style)
        // R11 P1-01: NEVER silently coerce an unparsed length (`NaN`) to `0` — mark `'unverified'` so
        // `pointer-events: none` fails closed when any CSS math/unit expression cannot be proven safe.
        if (Number.isNaN(topPx) || Number.isNaN(rightPx) || Number.isNaN(bottomPx) || Number.isNaN(leftPx)) {
          return 'unverified'
        }
        const effTop = paintBox ? topPx : Math.max(0, topPx)
        const effBottom = paintBox ? bottomPx : Math.max(0, bottomPx)
        const effLeft = paintBox ? leftPx : Math.max(0, leftPx)
        const effRight = paintBox ? rightPx : Math.max(0, rightPx)
        const clippedTop = rect.top + effTop
        const clippedBottom = rect.bottom - effBottom
        const clippedLeft = rect.left + effLeft
        const clippedRight = rect.right - effRight
        if (clippedBottom <= clippedTop + 0.01 || clippedRight <= clippedLeft + 0.01) {
          return 'collapsed'
        }
        return {
          rect: { left: clippedLeft, top: clippedTop, right: clippedRight, bottom: clippedBottom },
          exact: !hasRound && !hasCustomRefBox,
        }
      }
      const topPct = resolveClipPercentOrZero(vTop)
      const rightPct = resolveClipPercentOrZero(vRight)
      const bottomPct = resolveClipPercentOrZero(vBottom)
      const leftPct = resolveClipPercentOrZero(vLeft)
      if (
        (!Number.isNaN(topPct) && topPct >= 99.9)
        || (!Number.isNaN(bottomPct) && bottomPct >= 99.9)
        || (!Number.isNaN(leftPct) && leftPct >= 99.9)
        || (!Number.isNaN(rightPct) && rightPct >= 99.9)
        || (!Number.isNaN(topPct) && !Number.isNaN(bottomPct) && topPct + bottomPct >= 99.9)
        || (!Number.isNaN(leftPct) && !Number.isNaN(rightPct) && leftPct + rightPct >= 99.9)
      ) {
        return 'collapsed'
      }
      if (Number.isNaN(topPct) || Number.isNaN(rightPct) || Number.isNaN(bottomPct) || Number.isNaN(leftPct)) {
        return 'unverified'
      }
      return null
    }

    // A clip can extend beyond the border box. Limit banner content to the
    // element itself, but retain the full clip for outsets, outlines and shadows.
    const shapeBounds = (x1: number, y1: number, x2: number, y2: number, exact: boolean): DisclosureClipPathResult => {
      const left = rect.left + (paintBox ? x1 : Math.max(0, x1))
      const top = rect.top + (paintBox ? y1 : Math.max(0, y1))
      const right = rect.left + (paintBox ? x2 : Math.min(rect.width, x2))
      const bottom = rect.top + (paintBox ? y2 : Math.min(rect.height, y2))
      if (right <= left + 0.01 || bottom <= top + 0.01) return 'collapsed'
      return { rect: { left, top, right, bottom }, exact }
    }

    // 2. `xywh(x y w h [round ...])`
    const xywhArgs = extractCssFunctionArgs(rawClipPath, 'xywh')
    if (xywhArgs !== null) {
      const hasRound = /\s+round\b/.test(xywhArgs)
      const vals = splitTopLevelWhitespace(xywhArgs.split(/\s+round\b/)[0].trim())
      if (vals.length >= 4) {
        const wZero = /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(vals[2])
        const hZero = /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(vals[3])
        if (wZero || hZero) return 'collapsed'
        if (hasBox) {
          const x = resolveClipLengthPx(vals[0], rect.width, style)
          const y = resolveClipLengthPx(vals[1], rect.height, style)
          const w = resolveClipLengthPx(vals[2], rect.width, style)
          const h = resolveClipLengthPx(vals[3], rect.height, style)
          if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(w) || Number.isNaN(h)) return 'unverified'
          return shapeBounds(x, y, x + w, y + h, !hasRound)
        }
      }
      return 'unverified'
    }

    // 3. `rect(top right bottom left [round ...])`
    const cssRectArgs = extractCssFunctionArgs(rawClipPath, 'rect')
    if (cssRectArgs !== null) {
      if (hasBox) {
        const hasRound = /\s+round\b/.test(cssRectArgs)
        const vals = splitTopLevelWhitespace(cssRectArgs.split(/\s+round\b/)[0].replace(/,/g, ' ').trim())
        if (vals.length >= 4) {
          const top = vals[0] === 'auto' ? 0 : resolveClipLengthPx(vals[0], rect.height, style)
          const right = vals[1] === 'auto' ? rect.width : resolveClipLengthPx(vals[1], rect.width, style)
          const bottom = vals[2] === 'auto' ? rect.height : resolveClipLengthPx(vals[2], rect.height, style)
          const left = vals[3] === 'auto' ? 0 : resolveClipLengthPx(vals[3], rect.width, style)
          if (Number.isNaN(top) || Number.isNaN(right) || Number.isNaN(bottom) || Number.isNaN(left)) return 'unverified'
          return shapeBounds(left, top, right, bottom, !hasRound)
        }
      }
      return 'unverified'
    }

    // 4. `circle([r] [at cx cy])` — non-rectangular (`exact: false`); fails closed under `pointer-events:none` (R8/R10 P1-01).
    const circleArgs = extractCssFunctionArgs(rawClipPath, 'circle')
    if (circleArgs !== null) {
      const tokens = splitTopLevelWhitespace(circleArgs)
      const atIdx = tokens.indexOf('at')
      const rTok = atIdx === 0 ? undefined : tokens[0]
      const posToks = atIdx >= 0 ? tokens.slice(atIdx + 1) : []
      if (rTok && /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(rTok)) return 'collapsed'
      if (hasBox) {
        const cx = resolveClipPositionCoord(posToks[0], 'x', rect.width, style)
        const cy = resolveClipPositionCoord(posToks[1] ?? (posToks[0] === 'top' || posToks[0] === 'bottom' ? posToks[0] : undefined), 'y', rect.height, style)
        const diagRef = Math.hypot(rect.width, rect.height) / Math.SQRT2
        let r = Number.NaN
        if (!rTok || rTok === 'closest-side') {
          r = Math.min(Math.abs(cx), Math.abs(rect.width - cx), Math.abs(cy), Math.abs(rect.height - cy))
        } else if (rTok === 'farthest-side') {
          r = Math.max(Math.abs(cx), Math.abs(rect.width - cx), Math.abs(cy), Math.abs(rect.height - cy))
        } else {
          r = resolveClipLengthPx(rTok, diagRef, style)
        }
        if (!Number.isNaN(cx) && !Number.isNaN(cy) && !Number.isNaN(r)) {
          if (r <= 0.01) return 'collapsed'
          return shapeBounds(cx - r, cy - r, cx + r, cy + r, false)
        }
      }
      return 'unverified'
    }

    // 5. `ellipse([rx ry] [at cx cy])` — non-rectangular (`exact: false`); fails closed under `pointer-events:none` (R8/R10 P1-01).
    const ellipseArgs = extractCssFunctionArgs(rawClipPath, 'ellipse')
    if (ellipseArgs !== null) {
      const tokens = splitTopLevelWhitespace(ellipseArgs)
      const atIdx = tokens.indexOf('at')
      const rToks = atIdx >= 0 ? tokens.slice(0, atIdx) : tokens
      const posToks = atIdx >= 0 ? tokens.slice(atIdx + 1) : []
      if (
        (rToks[0] && /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(rToks[0]))
        || (rToks[1] && /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(rToks[1]))
      ) {
        return 'collapsed'
      }
      if (hasBox) {
        const cx = resolveClipPositionCoord(posToks[0], 'x', rect.width, style)
        const cy = resolveClipPositionCoord(posToks[1], 'y', rect.height, style)
        const rx = resolveShapeRadiusPx(rToks[0], rect.width, cx, rect.width, style)
        const ry = resolveShapeRadiusPx(rToks[1] ?? rToks[0], rect.height, cy, rect.height, style)
        if (!Number.isNaN(cx) && !Number.isNaN(cy) && !Number.isNaN(rx) && !Number.isNaN(ry)) {
          if (rx <= 0.01 || ry <= 0.01) return 'collapsed'
          return shapeBounds(cx - rx, cy - ry, cx + rx, cy + ry, false)
        }
      }
      return 'unverified'
    }

    // 6. `polygon(...)` — non-rectangular (`exact: false`); fails closed under `pointer-events:none` (R10 P1-01).
    const polyArgs = extractCssFunctionArgs(rawClipPath, 'polygon')
    if (polyArgs !== null) {
      const items = splitTopLevelCsv(polyArgs).filter(
        (part) => part && part !== 'nonzero' && part !== 'evenodd',
      )
      if (items.length < 3) return 'collapsed'
      const refW = hasBox ? rect.width : 100
      const refH = hasBox ? rect.height : 100
      const pts: Array<[number, number]> = []
      let allResolved = true
      for (const item of items) {
        const coords = splitTopLevelWhitespace(item.trim())
        if (coords.length < 2) {
          allResolved = false
          break
        }
        const x = resolveClipLengthPx(coords[0], refW, style)
        const y = resolveClipLengthPx(coords[1], refH, style)
        if (Number.isNaN(x) || Number.isNaN(y)) {
          allResolved = false
          break
        }
        pts.push([x, y])
      }
      if (allResolved && pts.length >= 3) {
        let twiceArea = 0
        let minX = Infinity
        let maxX = -Infinity
        let minY = Infinity
        let maxY = -Infinity
        for (let i = 0; i < pts.length; i += 1) {
          const [x1, y1] = pts[i]
          const [x2, y2] = pts[(i + 1) % pts.length]
          twiceArea += x1 * y2 - x2 * y1
          if (x1 < minX) minX = x1
          if (x1 > maxX) maxX = x1
          if (y1 < minY) minY = y1
          if (y1 > maxY) maxY = y1
        }
        if (Math.abs(twiceArea) * 0.5 <= 0.1) return 'collapsed'
        if (hasBox) {
          return shapeBounds(minX, minY, maxX, maxY, false)
        }
      }
      return 'unverified'
    }

    // 7. Empty `path("")`
    if (/path\(\s*["']\s*["']\s*\)/.test(rawClipPath)) return 'collapsed'

    // 8. Any other active non-`none` `clip-path` (`path(...)`, `shape(...)`, `url(#...)`, etc.):
    // mark `'unverified'` so under `pointer-events: none` we conservatively omit `aiDisclosureVersion` (R9/R10 P1-01).
    return 'unverified'
  }

  // Legacy CSS `clip: rect(top, right, bottom, left)`
  const rawClip = (style.clip || '').trim().toLowerCase()
  const legacyRectMatch = rawClip.match(
    /^rect\(\s*([+-]?[0-9.]+)px[,\s]+([+-]?[0-9.]+)px[,\s]+([+-]?[0-9.]+)px[,\s]+([+-]?[0-9.]+)px\s*\)$/,
  )
  if (legacyRectMatch) {
    const top = Number.parseFloat(legacyRectMatch[1])
    const right = Number.parseFloat(legacyRectMatch[2])
    const bottom = Number.parseFloat(legacyRectMatch[3])
    const left = Number.parseFloat(legacyRectMatch[4])
    if (top >= bottom || left >= right) return 'collapsed'
    if (hasNonTranslationTransformInChain(node)) {
      const localW = paintBox ? 0 : node.offsetWidth
      const localH = paintBox ? 0 : node.offsetHeight
      if (localW > 0 && localH > 0 && (top >= localH || left >= localW || bottom <= 0 || right <= 0)) {
        return 'collapsed'
      }
      return 'unverified'
    }
    if (hasBox) {
      return {
        rect: {
          left: rect.left + left,
          top: rect.top + top,
          right: rect.left + right,
          bottom: rect.top + bottom,
        },
        exact: true,
      }
    }
  }
  return null
}

function getFilterVisibilityFactor(style: CSSStyleDeclaration): number {
  const rawFilter =
    style.filter
    || (style as unknown as { webkitFilter?: string }).webkitFilter
    || ''
  if (!rawFilter || rawFilter === 'none') return 1
  let factor = 1
  const re = /(opacity|contrast|brightness)\(\s*([0-9.]+)(%?)\s*\)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(rawFilter)) !== null) {
    const fn = match[1].toLowerCase()
    const rawNum = Number.parseFloat(match[2])
    if (!Number.isNaN(rawNum)) {
      const val = match[3] === '%' ? rawNum / 100 : rawNum
      if (fn === 'brightness') {
        if (val <= 0.01 || val >= 20) return 0
      } else {
        factor *= Math.max(0, Math.min(1, val))
        if (factor <= 0.01) return 0
      }
    }
  }
  return factor
}

function isDisclosureChainRenderable(node: HTMLElement): boolean {
  let effectiveOpacity = 1
  let effectiveFilter = 1
  const nodePointerNone = window.getComputedStyle(node).pointerEvents === 'none'
  let cur: HTMLElement | null = node
  while (cur) {
    if (cur.hasAttribute('hidden')) return false
    const style = window.getComputedStyle(cur)
    if (style.display === 'none') return false
    if (cur !== node && style.display === 'contents') {
      cur = visibilityParent(cur, true)
      continue
    }
    const contentVis = (
      (style as unknown as { contentVisibility?: string }).contentVisibility
      || style.getPropertyValue?.('content-visibility')
      || ''
    ).trim().toLowerCase()
    if (contentVis === 'hidden') return false
    if (cur === node && (style.visibility === 'hidden' || style.visibility === 'collapse')) {
      return false
    }
    if (style.opacity !== '') {
      const op = Number.parseFloat(style.opacity)
      if (!Number.isNaN(op)) {
        effectiveOpacity *= Math.max(0, Math.min(1, op))
        if (effectiveOpacity <= 0.01) return false
      }
    }
    effectiveFilter *= getFilterVisibilityFactor(style)
    if (effectiveFilter <= 0.01) return false
    const maskRes = getDisclosureMaskVisibleRects(cur, style)
    if (maskRes === 'invisible') return false
    const clipRes = getDisclosureClipPathRect(cur, style)
    if (clipRes === 'collapsed') return false
    const pointerNone = nodePointerNone || style.pointerEvents === 'none'
    if (pointerNone && (clipRes === 'unverified' || (clipRes !== null && !clipRes.exact))) {
      return false
    }
    // R14/R15 P1-02: if both a mask and a clip-path apply on the same element (or `node` has a mocked
    // rect that sits outside an ancestor's `mask-origin: content-box` visible strips), verify exact
    // pairwise intersection without bridging transparent gaps.
    if (maskRes !== 'unmasked') {
      if (clipRes !== null && clipRes !== 'unverified') {
        if (intersectRectListWithRect(maskRes, clipRes.rect).length === 0) return false
      }
      if (cur !== node) {
        const nr = node.getBoundingClientRect()
        const cr = cur.getBoundingClientRect()
        if (nr.width > 0 && nr.height > 0 && cr.width > 0 && cr.height > 0) {
          if (
            intersectRectListWithRect(maskRes, {
              left: nr.left,
              top: nr.top,
              right: nr.right,
              bottom: nr.bottom,
            }).length === 0
          ) {
            return false
          }
        }
      }
    }
    if (cur === document.documentElement) break
    cur = visibilityParent(cur, true)
  }
  return true
}

function isDisclosureTextStyleReadable(node: HTMLElement): boolean {
  const style = window.getComputedStyle(node)
  if (style.color && parseDisclosureColorAlpha(style.color) <= 0.01) return false
  const textFill = (
    (style as unknown as { webkitTextFillColor?: string }).webkitTextFillColor
    || style.getPropertyValue?.('-webkit-text-fill-color')
    || ''
  ).trim()
  if (textFill && parseDisclosureColorAlpha(textFill) <= 0.01) return false
  if (style.fontSize) {
    const px = Number.parseFloat(style.fontSize)
    if (Number.isFinite(px) && px <= 0.5) return false
  }
  return true
}

function hasDirectNonWhitespaceText(el: HTMLElement): boolean {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0) {
      return true
    }
  }
  return false
}

function hasPositiveClippedBoxWithinHost(node: HTMLElement, host: HTMLElement): boolean {
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  let left = rect.left
  let top = rect.top
  let right = rect.right
  let bottom = rect.bottom

  // Intersect with `host` and every overflow/paint-clipping ancestor between `node` and `host`.
  let cur: HTMLElement | null = boxParent(node, true)
  while (cur) {
    const style = window.getComputedStyle(cur)
    const paintContained = Boolean(style.contain && /(paint|strict|content)/.test(style.contain))
    const clipsBoth =
      paintContained
      || style.overflow === 'hidden'
      || style.overflow === 'clip'
      || style.overflow === 'auto'
      || style.overflow === 'scroll'
      || style.overflowX === 'hidden'
      || style.overflowX === 'auto'
      || style.overflowX === 'scroll'
      || style.overflowY === 'hidden'
      || style.overflowY === 'auto'
      || style.overflowY === 'scroll'
    const clipsX = cur === host || clipsBoth || style.overflowX === 'clip'
    const clipsY = cur === host || clipsBoth || style.overflowY === 'clip'
    if (clipsX || clipsY) {
      const cr = cur.getBoundingClientRect()
      if (clipsX) {
        if (cr.width <= 0) return false
        left = Math.max(left, cr.left)
        right = Math.min(right, cr.right)
      }
      if (clipsY) {
        if (cr.height <= 0) return false
        top = Math.max(top, cr.top)
        bottom = Math.min(bottom, cr.bottom)
      }
      if (right <= left || bottom <= top) return false
    }
    if (cur === host) break
    cur = boxParent(cur, true)
  }
  return right > left && bottom > top
}

/**
 * Computes the EXACT list of disjoint 2D visible rectangles of a disclosure node in real browser layout
 * by intersecting its own layout rect with:
 * - `viewportBounds` (full 2D visualViewport + outer overflow/paint-clipping ancestors),
 * - `getClipped2DVisibleBounds(node, undefined, true)` (every internal & external overflow/paint-clipping ancestor),
 * - every CSS `mask-image` provably visible strip list (preserving transparent gaps, R14 P1-02), AND
 * - every CSS `clip-path` (`inset`/`xywh`/`rect`/`polygon`) or legacy `clip` box along `node`'s ancestor chain (R7 P1-01).
 */
function getDisclosureEffectiveVisibleRects(
  node: HTMLElement,
  viewportBounds: VisibleRect2D,
  failClosedOnUnverifiedClip = false,
): VisibleRect2D[] {
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return []

  const nodeClippedBounds = getClipped2DVisibleBounds(node, undefined, true)
  if (!nodeClippedBounds) return []

  const initLeft = Math.max(rect.left, viewportBounds.left, nodeClippedBounds.left)
  const initTop = Math.max(rect.top, viewportBounds.top, nodeClippedBounds.top)
  const initRight = Math.min(rect.right, viewportBounds.right, nodeClippedBounds.right)
  const initBottom = Math.min(rect.bottom, viewportBounds.bottom, nodeClippedBounds.bottom)
  if (initRight <= initLeft || initBottom <= initTop) return []

  let rects: VisibleRect2D[] = [{ left: initLeft, top: initTop, right: initRight, bottom: initBottom }]

  let cur: HTMLElement | null = node
  while (cur) {
    const style = window.getComputedStyle(cur)
    const maskRes = getDisclosureMaskVisibleRects(cur, style)
    if (maskRes === 'invisible') return []
    if (maskRes !== 'unmasked') {
      rects = intersectRectLists(rects, maskRes)
      if (rects.length === 0) return []
    }
    const clipRes = getDisclosureClipPathRect(cur, style)
    if (clipRes === 'collapsed') return []
    if (clipRes === 'unverified') {
      if (failClosedOnUnverifiedClip) return []
    } else if (clipRes !== null) {
      if (failClosedOnUnverifiedClip && !clipRes.exact) return []
      rects = intersectRectListWithRect(rects, clipRes.rect)
      if (rects.length === 0) return []
    }
    if (cur === document.documentElement) break
    cur = boxParent(cur, true)
  }

  return rects
}

function getDisclosureMandatoryNodes(el: HTMLElement): HTMLElement[] {
  return Array.from(
    el.querySelectorAll<HTMLElement>(
      '[data-testid="cs-ai-disclosure-notice"], [data-testid="cs-ai-disclosure-sensitive"], a[href*="/privacy"]',
    ),
  )
}

function isDisclosureContentVisiblyRendered(
  el: HTMLElement,
  isRealBrowserLayout: boolean,
  mandatoryNodes: HTMLElement[],
): boolean {
  if (!isDisclosureChainRenderable(el)) return false

  // Verify mandatory v1.2 disclosure nodes inside `AiDisclosureBanner` (R6/R7 P1-01):
  // if a wrapper or mandatory text node is hidden via `filter: opacity(0)`, `content-visibility: hidden`,
  // transparent `mask-image`, zero/mixed-unit `clip-path`, `opacity: 0`, `color: transparent`, `font-size: 0`,
  // or collapsed geometry (`transform: scale(0)` / `width: 0; overflow: hidden`), block submission.
  if (mandatoryNodes.length > 0) {
    for (const node of mandatoryNodes) {
      if (!isDisclosureChainRenderable(node)) return false
      if (!isDisclosureTextStyleReadable(node)) return false
      if (isRealBrowserLayout) {
        const nStyle = window.getComputedStyle(node)
        if (nStyle.display !== 'contents' && !hasPositiveClippedBoxWithinHost(node, el)) {
          return false
        }
      }
      // Also check every text-bearing element inside the mandatory node (e.g. inner `<span>` / `<a>`).
      const descendants = Array.from(node.querySelectorAll<HTMLElement>('*'))
      for (const desc of descendants) {
        if (!hasDirectNonWhitespaceText(desc)) continue
        if (!isDisclosureChainRenderable(desc)) return false
        if (!isDisclosureTextStyleReadable(desc)) return false
        if (isRealBrowserLayout) {
          const dStyle = window.getComputedStyle(desc)
          if (dStyle.display !== 'contents' && !hasPositiveClippedBoxWithinHost(desc, el)) {
            return false
          }
        }
      }
    }
    return true
  }

  // Fallback for generic non-`AiDisclosureBanner` elements in unit tests: if direct content children exist,
  // require at least one direct child to remain renderable.
  const directChildren = Array.from(el.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && !SKIP_OCCLUSION_SUBTREE_TAGS.has(child.tagName.toUpperCase()),
  )
  if (directChildren.length > 0) {
    return directChildren.some((child) => isDisclosureChainRenderable(child))
  }
  return true
}

function getDisclosureSamplePointsForRect(r: VisibleRect2D): Array<[number, number]> {
  const w = r.right - r.left
  const h = r.bottom - r.top
  // Quarter points can all land on the same row/column of a two-pixel
  // pattern. Include the adjacent device pixel when it is inside the text box.
  const step = 1 / (window.devicePixelRatio || 1)
  const neighbor: Array<[number, number]> = []
  if (w > 2 * step) neighbor.push([r.left + w * 0.5 + step, r.top + h * 0.5])
  if (h > 2 * step) neighbor.push([r.left + w * 0.5, r.top + h * 0.5 + step])
  return [
    [r.left + w * 0.5, r.top + h * 0.5],
    [r.left + w * 0.25, r.top + h * 0.5],
    [r.left + w * 0.75, r.top + h * 0.5],
    [r.left + w * 0.5, r.top + h * 0.25],
    [r.left + w * 0.5, r.top + h * 0.75],
    [r.left + w * 0.25, r.top + h * 0.25],
    [r.left + w * 0.75, r.top + h * 0.25],
    [r.left + w * 0.25, r.top + h * 0.75],
    [r.left + w * 0.75, r.top + h * 0.75],
    ...neighbor,
  ]
}

// Fixed fractions of a line can all hit the same few phases of a short
// repeat. Probe consecutive device-pixel centers, starting near the middle
// of the clipped text. Never sample beyond the line to complete a period.
function disclosurePhaseCenters(lo: number, hi: number, period: number): number[] {
  if (!period) return [(lo + hi) / 2]
  const ratio = window.devicePixelRatio || 1
  const first = Math.ceil(lo * ratio - 0.5)
  const last = Math.ceil(hi * ratio - 0.5)
  // Bound work on unusually large or transformed images. Long patterns
  // retain the original quarter points in addition to these central samples.
  const count = Math.min(last - first, Math.ceil(period * ratio) + 1, 64)
  const start = first + Math.floor((last - first - count) / 2)
  return Array.from({ length: count }, (_, i) => (start + i + 0.5) / ratio)
}

/**
 * Verify that the rendered AI disclosure banner DOM node is genuinely mounted,
 * not blocked by an active modal/drawer, in a visible tab, not CSS-hidden,
 * content-visibility-hidden, mask-transparent, clip-collapsed, or filter-transparent
 * (including its mandatory disclosure content subtree), visibly intersects `visualViewport`
 * as well as every clipping/scrollable ancestor in 2D, AND has at least one unoccluded point
 * on its actual visible disclosure content (not merely empty banner padding when clipped, and
 * not completely covered by a fixed header, drawer, modal, or visually opaque
 * `pointer-events: none` element / descendant / pseudo-element painted above it).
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
  if (!el?.isConnected) return false
  if (typeof window === 'undefined') return true
  const rootRect = document.documentElement.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  const hasRealLayout =
    rootRect.width > 0 || rootRect.height > 0 || rect.width > 0 || rect.height > 0
  const isRealBrowserLayout =
    rootRect.width > 0
    && rootRect.height > 0
    && !(typeof navigator !== 'undefined' && /\bjsdom\b/i.test(navigator.userAgent))
  const mandatoryNodes = getDisclosureMandatoryNodes(el)
  if (!isDisclosureContentVisiblyRendered(el, isRealBrowserLayout, mandatoryNodes)) return false
  if (!hasRealLayout) return true
  if (rect.width <= 0 || rect.height <= 0) return false

  const bounds = getClipped2DVisibleBounds(el, undefined, true)
  if (!bounds) return false

  let ixLeft = Math.max(rect.left, bounds.left)
  let ixRight = Math.min(rect.right, bounds.right)
  let ixTop = Math.max(rect.top, bounds.top)
  let ixBottom = Math.min(rect.bottom, bounds.bottom)
  if (ixRight <= ixLeft || ixBottom <= ixTop) return false

  // Intersect banner rect with any ancestor/self `clip-path` & `mask-image` regions in real browser layout.
  if (isRealBrowserLayout) {
    const bannerEffRects = getDisclosureEffectiveVisibleRects(el, bounds)
    if (bannerEffRects.length === 0) return false
    ixLeft = Math.min(...bannerEffRects.map((r) => r.left))
    ixRight = Math.max(...bannerEffRects.map((r) => r.right))
    ixTop = Math.min(...bannerEffRects.map((r) => r.top))
    ixBottom = Math.max(...bannerEffRects.map((r) => r.bottom))
  }

  // R7/R8/R14 P1-01/02: in real browser layout with mandatory disclosure nodes, intersect EVERY mandatory
  // text-bearing node (and its actual client line boxes) with the exact disjoint effective clip/mask regions
  // AND bind hit-test sampling directly to that mandatory target (`top === target || target.contains(top)`) so
  // Blink's native hit-tester rejects ANY CSS clip-path (`circle`, `ellipse`, `inset(calc(...))`, `path`,
  // SVG `<clipPath>`) or disjoint mask gap that hides disclosure text while leaving host background exposed.
  const sampleBoxes: Array<{ rect: VisibleRect2D; target: HTMLElement | null }> = []
  let occluderRegion: VisibleRect2D = { left: ixLeft, top: ixTop, right: ixRight, bottom: ixBottom }
  if (isRealBrowserLayout && mandatoryNodes.length > 0) {
    const contentTargets: HTMLElement[] = []
    for (const node of mandatoryNodes) {
      const textLeaves = Array.from(node.querySelectorAll<HTMLElement>('*')).filter(
        (desc) => hasDirectNonWhitespaceText(desc),
      )
      if (textLeaves.length > 0) {
        contentTargets.push(...textLeaves)
      } else {
        contentTargets.push(node)
      }
    }
    for (const target of contentTargets) {
      const targetPointerNone = window.getComputedStyle(target).pointerEvents === 'none'
      const effRects = getDisclosureEffectiveVisibleRects(target, bounds, targetPointerNone)
      if (effRects.length === 0) continue
      const lineBoxes: VisibleRect2D[] = []
      if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
        const range = document.createRange()
        for (let child = target.firstChild; child; child = child.nextSibling) {
          if (child.nodeType === 3 && child.textContent && child.textContent.trim().length > 0) {
            range.selectNodeContents(child)
            for (const cr of Array.from(range.getClientRects())) {
              if (cr.width > 0.5 && cr.height > 0.5) {
                lineBoxes.push({ left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom })
              }
            }
          }
        }
      }
      if (lineBoxes.length === 0 && typeof target.getClientRects === 'function') {
        for (const cr of Array.from(target.getClientRects())) {
          if (cr.width > 0 && cr.height > 0) {
            lineBoxes.push({ left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom })
          }
        }
      }
      if (lineBoxes.length > 0) {
        for (const lineRect of lineBoxes) {
          const clippedLines = intersectRectListWithRect(effRects, lineRect)
          for (const cl of clippedLines) {
            sampleBoxes.push({ target, rect: cl })
          }
        }
      } else {
        for (const eff of effRects) {
          sampleBoxes.push({ target, rect: eff })
        }
      }
    }
    if (sampleBoxes.length === 0) return false
    occluderRegion = {
      left: Math.min(...sampleBoxes.map((entry) => entry.rect.left)),
      top: Math.min(...sampleBoxes.map((entry) => entry.rect.top)),
      right: Math.max(...sampleBoxes.map((entry) => entry.rect.right)),
      bottom: Math.max(...sampleBoxes.map((entry) => entry.rect.bottom)),
    }
  } else {
    sampleBoxes.push({ rect: occluderRegion, target: null })
  }

  const hasElementsFromPoint =
    typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
  const hasElementFromPoint =
    typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'

  const occluders = getPointerNoneVisualOccluders(
    el, occluderRegion.left, occluderRegion.top, occluderRegion.right, occluderRegion.bottom, true,
  )
  let bannerStackChain: Element[] | null = null
  const hostPointerNone = window.getComputedStyle(el).pointerEvents === 'none'

  const pointIsUnoccluded = (x: number, y: number, target: HTMLElement | null): boolean => {
    if (occluders.some((occ) => x >= occ.left && x <= occ.right && y >= occ.top && y <= occ.bottom
      && (!occ.containsPoint || occ.containsPoint(x, y)))) return false
    const matchesExpectedHit = (top: Element | null | undefined): boolean => {
      if (!top) return false
      if (target && window.getComputedStyle(target).pointerEvents !== 'none') {
        return top === target || target.contains(top)
      }
      if (top === el || el.contains(top)) return true
      // R11 P2-01: when the disclosure host `el` itself has `pointer-events: none` (with no unverified clip-path),
      // `elementsFromPoint` passes through `el` to an ancestor or lower layer painted behind `el`.
      // Accept `top` ONLY when `top` is behind `el` (any interactive overlay painted above `el` is still rejected!).
      if (hostPointerNone) {
        if (top.contains(el)) return true
        if (!bannerStackChain) bannerStackChain = getStackingChain(el, true)
        return !isPaintedAbove(top, el, bannerStackChain, true)
      }
      return false
    }
    if (hasElementsFromPoint) {
      if (!matchesExpectedHit(document.elementsFromPoint(x, y)[0])) return false
    } else if (hasElementFromPoint) {
      if (!matchesExpectedHit(document.elementFromPoint(x, y))) return false
    }
    return true
  }

  if (sampleBoxes.some(({ target, rect }) =>
    getDisclosureSamplePointsForRect(rect).some(([x, y]) => pointIsUnoccluded(x, y, target)))) return true

  // A second pass is needed only for periodic paint. Cross the phases when
  // a background and a mask (or separate covers) repeat on different axes.
  let periodX = 0
  let periodY = 0
  for (const occ of occluders) {
    periodX = Math.max(periodX, occ.periodX ?? 0)
    periodY = Math.max(periodY, occ.periodY ?? 0)
  }
  if (!periodX && !periodY) return false
  return sampleBoxes.some(({ target, rect }) => {
    const xs = disclosurePhaseCenters(rect.left, rect.right, periodX)
    const ys = disclosurePhaseCenters(rect.top, rect.bottom, periodY)
    return xs.some((x) => ys.some((y) => pointIsUnoccluded(x, y, target)))
  })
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

function createsStackingContext(node: Element, style: CSSStyleDeclaration, disclosureMode = false): boolean {
  if (node === document.documentElement) return true
  if (disclosureMode && style.display === 'contents') return false
  const pos = style.position
  if (pos === 'fixed' || pos === 'sticky') return true
  const z = style.zIndex
  const hasIntegerZ = z !== '' && z !== 'auto' && !Number.isNaN(Number.parseInt(z, 10))
  if (pos !== 'static' && hasIntegerZ) return true
  const opacity = Number.parseFloat(style.opacity || '1')
  if (!Number.isNaN(opacity) && opacity < 1) return true
  if (disclosureMode ? hasAnyCssTransform(style) : style.transform && style.transform !== 'none') return true
  if (style.filter && style.filter !== 'none') return true
  if (style.backdropFilter && style.backdropFilter !== 'none') return true
  if (style.isolation === 'isolate') return true
  if (style.mixBlendMode && style.mixBlendMode !== 'normal') return true
  if (style.clipPath && style.clipPath !== 'none') return true
  if (style.contain && /(layout|paint|strict|content)/.test(style.contain)) return true
  if (style.willChange && /(transform|opacity|filter|backdrop-filter|z-index|clip-path)/.test(style.willChange)) {
    return true
  }
  const parent = boxParent(node, disclosureMode)
  if (hasIntegerZ && parent) {
    const pDisplay = window.getComputedStyle(parent).display
    if (pDisplay.includes('flex') || pDisplay.includes('grid')) return true
  }
  return false
}

function getStackingChain(node: Element, disclosureMode = false): Element[] {
  const chain: Element[] = [node]
  let cur: Element | null = boxParent(node, disclosureMode)
  while (cur) {
    if (cur === document.documentElement || createsStackingContext(cur, window.getComputedStyle(cur), disclosureMode)) {
      chain.push(cur)
    }
    cur = boxParent(cur, disclosureMode)
  }
  chain.reverse()
  return chain
}

function getLayerRankInCommonContext(
  entry: Element,
  leaf: Element,
  commonContext: Element | null,
  disclosureMode = false,
): { layer: number; z: number; domRef: Element } {
  const style = window.getComputedStyle(entry)
  const isPositioned = style.position !== 'static'
  const parent = boxParent(entry, disclosureMode)
  const isFlexOrGridChild = Boolean(
    parent && /(flex|grid)/.test(window.getComputedStyle(parent).display),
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

  if (isPositioned || createsStackingContext(entry, style, disclosureMode)) {
    return { layer: 2, z: 0, domRef: entry }
  }

  if (entry === leaf) {
    let outermostPos: Element | null = null
    let cur = boxParent(leaf, disclosureMode)
    while (cur && cur !== commonContext) {
      if (window.getComputedStyle(cur).position !== 'static') {
        outermostPos = cur
      }
      cur = boxParent(cur, disclosureMode)
    }
    if (outermostPos) {
      return { layer: 2, z: 0, domRef: outermostPos }
    }
  }

  return { layer: 1, z: 0, domRef: entry }
}

function isPaintedAbove(candidate: Element, target: Element, targetChain: Element[], disclosureMode = false): boolean {
  if (disclosureMode) {
    const top = topLayerAncestor(candidate)
    if (top !== topLayerAncestor(target)) return top !== null
  }
  const candidateChain = getStackingChain(candidate, disclosureMode)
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
  const targetRank = getLayerRankInCommonContext(targetEntry, target, commonContext, disclosureMode)
  const candidateRank = getLayerRankInCommonContext(candidateEntry, candidate, commonContext, disclosureMode)
  if (candidateRank.layer !== targetRank.layer) {
    return candidateRank.layer > targetRank.layer
  }
  if (candidateRank.z !== targetRank.z) {
    return candidateRank.z > targetRank.z
  }
  if (disclosureMode) return followsInComposedTree(targetRank.domRef, candidateRank.domRef)
  return Boolean(
    targetRank.domRef.compareDocumentPosition(candidateRank.domRef) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
}

function parsePx(value: string | null | undefined): number | null {
  if (!value || value === 'auto' || value === 'none') return null
  if (!value.endsWith('px')) return null
  const num = Number.parseFloat(value)
  return Number.isFinite(num) ? num : null
}

function pxOrZero(value: string | null | undefined): number {
  return parsePx(value) ?? 0
}

function parseSingleOpacity(value: string | null | undefined): number {
  if (!value) return 1
  const num = Number.parseFloat(value)
  return Number.isNaN(num) ? 1 : Math.max(0, Math.min(1, num))
}

function hasGeneratedPseudoContent(style: CSSStyleDeclaration): boolean {
  const content = style.content
  return Boolean(content && content !== 'none' && content !== 'normal')
}

// Disclosure only. Treat unknown images (including URLs) as potential paint. Ignore a
// gradient only when every color stop is transparent, allowing directions and stop positions.
function hasDisclosureImagePaint(image: string, color: string): boolean {
  if (!image || image === 'none') return false
  return splitTopLevelCsv(image).some((layer) => {
    if (layer === 'none') return false
    const gradient = layer.match(/^(?:-(?:webkit|moz|ms|o)-)?(?:repeating-)?(?:linear|radial|conic)-gradient\((.*)\)$/i)
    if (!gradient) return true
    const stops = splitTopLevelCsv(gradient[1])
    if (/^(?:to\s|from\s|at\s|in\s|circle\b|ellipse\b|(?:closest|farthest)-(?:side|corner)|[+-]?[\d.]+(?:deg|grad|rad|turn|px|%))/i.test(stops[0])) {
      stops.shift()
    }
    return stops.some((stop) => {
      const first = splitTopLevelWhitespace(stop)[0]
      if (/^[+-]?[\d.]+(?:%|px|deg|turn)$/.test(first)) return false // interpolation hint
      return parseDisclosureOccluderAlpha(first, color) > 0
    })
  })
}

type PaintTile = { w: number | undefined; h: number | undefined }

// Count source samples before each stop in the ORIGINAL gradient direction.
// Reflecting a continuous [a,b) first would turn it into (1-b,1-a] and
// incorrectly exchange the colors at a hard stop on a pixel center.
function rasterGradientIntervals(
  intervals: Array<[number, number]>, length: number, reverse?: 'x' | 'y',
): Array<[number, number]> {
  const extent = length * (window.devicePixelRatio || 1)
  const samples = Math.max(1, Math.ceil(extent))
  // Preserve the float32 rounding of normalization, rotation and inverse
  // image scale. Vertical rotation also scales the translated origin.
  const f = Math.fround
  const unit = f(1 / extent)
  const direction = f(extent * unit)
  const scale = f(f(direction * unit) * f(1 / f(samples / extent)))
  const translation = reverse === 'y' ? f(f(direction * extent) * unit) : direction
  const edge = (value: number) => {
    const stop = f(value)
    const nearest = Math.floor(stop * samples)
    const center = reverse ? f(translation - (samples - nearest - 0.5) * scale) : f((nearest + 0.5) * scale)
    return Math.min(samples, nearest + (center < stop ? 1 : 0)) / samples
  }
  const bands: Array<[number, number]> = []
  for (const [a, b] of intervals) {
    const start = edge(a)
    const end = edge(b)
    if (end <= start) continue
    const previous = bands[bands.length - 1]
    if (previous && previous[1] === start) previous[1] = end
    else bands.push([start, end])
  }
  // When two samples are filtered into one pixel, either transparent half
  // leaves content visible. Combine all strips before deciding coverage.
  if (samples === 2 && extent < 1.5 && (bands[0]?.[0] !== 0 || bands[0]?.[1] !== 1)) return []
  return bands
}

function gradientPaintStrips(
  parsed: NonNullable<ReturnType<typeof linearGradientIntervals>>, w: number, h: number, tile?: PaintTile,
): VisibleRect2D[] {
  const { direction, visIntervals, allVisible } = parsed
  if (direction.kind === 'diagonal' || allVisible) return [{ left: 0, top: 0, right: w, bottom: h }]
  const rasterLength = direction.kind === 'x' ? tile?.w : tile?.h
  const intervals = rasterLength === undefined ? visIntervals
    : rasterGradientIntervals(visIntervals, rasterLength, direction.dir === -1 ? direction.kind : undefined)
  const length = direction.kind === 'x' ? w : h
  const strips: VisibleRect2D[] = []
  for (const [a, b] of intervals) {
    if (b <= a) continue
    const start = (direction.dir === 1 ? a : 1 - b) * length
    const end = (direction.dir === 1 ? b : 1 - a) * length
    strips.push(direction.kind === 'x'
      ? { left: start, right: end, top: 0, bottom: h }
      : { left: 0, right: w, top: start, bottom: end })
  }
  return strips
}

// Preserve possible paint for unsupported images, angles, hints and color syntax.
function disclosureImageStrips(
  image: string, w: number, h: number, style: CSSStyleDeclaration, opacity: number,
  tile?: PaintTile,
): VisibleRect2D[] {
  if (!hasDisclosureImagePaint(image, style.color)) return []
  const inner = image.match(/^linear-gradient\((.*)\)$/i)?.[1]
  const parsed = inner && linearGradientIntervals(inner, tile?.w ?? w, tile?.h ?? h, style, 'paint', opacity, Boolean(tile))
  return parsed ? gradientPaintStrips(parsed, w, h, tile) : [{ left: 0, top: 0, right: w, bottom: h }]
}

function disclosurePaintOpacity(host: Element, pseudoStyle?: CSSStyleDeclaration, backdrop = false): number {
  // brightness(0) and contrast(0) can still paint solid pixels. Only opacity removes alpha.
  const alpha = (style: CSSStyleDeclaration) => {
    let value = parseSingleOpacity(style.opacity)
    for (const arg of extractAllCssFunctionArgs(style.filter || '', 'opacity')) {
      const n = Number.parseFloat(arg)
      if (Number.isFinite(n)) value *= Math.min(1, arg.endsWith('%') ? n / 100 : n)
    }
    return value
  }
  let value = pseudoStyle ? alpha(pseudoStyle) : 1
  if (backdrop) return value
  for (let cur: Element | null = host; cur && value > 0.05; cur = visibilityParent(cur, true)) {
    const style = window.getComputedStyle(cur)
    if (style.display !== 'contents') value *= alpha(style)
  }
  return value
}

// Identity filters still establish a stacking context and a fixed containing
// block. Only the disclosure paint check can ignore their visual effect.
function hasEffectiveDisclosureBackdropFilter(raw: string): boolean {
  const value = raw.trim().toLowerCase()
  if (!value || value === 'none') return false
  return splitTopLevelWhitespace(value).some((item) => {
    const match = item.match(/^([a-z-]+)\(\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))([a-z%]*)\s*\)$/)
    if (!match) return true
    const [, name, amount, unit] = match
    const n = Number(amount)
    if (name === 'blur') return n !== 0 || (unit !== 'px' && unit !== '')
    if (name === 'hue-rotate') return n !== 0 || !['', 'deg', 'rad', 'grad', 'turn'].includes(unit)
    if (unit !== '' && unit !== '%') return true
    if (['brightness', 'contrast', 'saturate', 'opacity'].includes(name)) return n !== (unit === '%' ? 100 : 1)
    if (['grayscale', 'sepia', 'invert'].includes(name)) return n !== 0
    return true
  })
}

// Ordinary elements are replaced only by a single image. The optional
// accessibility text after "/" is not painted. Pseudos also allow mixed lists.
function disclosureContentItems(style: CSSStyleDeclaration): string[] {
  const content = style.content
  if (!content || content === 'none' || content === 'normal') return []
  return splitTopLevelWhitespace(splitCssList(content, '/')[0] || '')
}

const CONTENT_IMAGE_RE = /^(?:-(?:webkit|moz|ms|o)-)?(?:(?:repeating-)?(?:linear|radial|conic)-gradient|gradient|url|image-set|image|cross-fade|paint|element)\(/i

function hasDisclosureBoxPaint(host: Element, style: CSSStyleDeclaration, pseudo = false, backdrop = false): boolean {
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  const opacity = disclosurePaintOpacity(host, pseudo ? style : undefined, backdrop)
  if (opacity <= 0.05) return false
  if (hasEffectiveDisclosureBackdropFilter(style.backdropFilter || style.getPropertyValue?.('-webkit-backdrop-filter') || '')) return true
  if (opacity < 0.2) return false
  // Preserve the full-box fallback for unverified pseudo transforms.
  const clip = style.backgroundClip || style.getPropertyValue?.('-webkit-background-clip') || 'border-box'
  if (clip === 'border-box' && parseDisclosureOccluderAlpha(style.backgroundColor, style.color) * opacity >= 0.2) return true
  const items = disclosureContentItems(style)
  // Project single images in the content box below. Mixed generated content
  // has no queryable layout, so retain the conservative pseudo fallback.
  if (items.length === 1 && CONTENT_IMAGE_RE.test(items[0])) {
    return pseudo && !/^linear-gradient\(/i.test(items[0]) && hasDisclosureImagePaint(items[0], style.color)
  }
  if (!pseudo) return OPAQUE_MEDIA_TAGS.has(host.tagName.toUpperCase())
  return items.some((item) => CONTENT_IMAGE_RE.test(item) && hasDisclosureImagePaint(item, style.color))
}

function getViewportBoundsRect(): VisibleRect2D {
  const vv = window.visualViewport
  const hasValidVvX = Boolean(vv && typeof vv.width === 'number' && vv.width > 0)
  const hasValidVvY = Boolean(vv && typeof vv.height === 'number' && vv.height > 0)
  const left = hasValidVvX && typeof vv!.offsetLeft === 'number' ? vv!.offsetLeft : 0
  const top = hasValidVvY && typeof vv!.offsetTop === 'number' ? vv!.offsetTop : 0
  return {
    left,
    top,
    right: left + (hasValidVvX ? vv!.width : window.innerWidth),
    bottom: top + (hasValidVvY ? vv!.height : window.innerHeight),
  }
}

function clipRectByElementOverflow(rect: VisibleRect2D, el: Element): VisibleRect2D | null {
  const style = window.getComputedStyle(el)
  const paintContained = Boolean(style.contain && /(paint|strict|content)/.test(style.contain))
  const scrollsBoth =
    paintContained
    || style.overflow === 'auto'
    || style.overflow === 'scroll'
    || style.overflow === 'hidden'
    || style.overflowX === 'auto'
    || style.overflowX === 'scroll'
    || style.overflowX === 'hidden'
    || style.overflowY === 'auto'
    || style.overflowY === 'scroll'
    || style.overflowY === 'hidden'
  const clipsX = scrollsBoth || style.overflow === 'clip' || style.overflowX === 'clip'
  const clipsY = scrollsBoth || style.overflow === 'clip' || style.overflowY === 'clip'
  if (!clipsX && !clipsY) return rect
  const r = el.getBoundingClientRect()
  const left = clipsX ? Math.max(rect.left, r.left) : rect.left
  const right = clipsX ? Math.min(rect.right, r.right) : rect.right
  const top = clipsY ? Math.max(rect.top, r.top) : rect.top
  const bottom = clipsY ? Math.min(rect.bottom, r.bottom) : rect.bottom
  if (right <= left || bottom <= top) return null
  return { left, top, right, bottom }
}

function parseTransform2DMatrix(
  style: CSSStyleDeclaration,
): { kind: 'affine'; a: number; b: number; c: number; d: number; tx: number; ty: number } | { kind: 'unverified' } {
  // Compose CSS Transforms Level 2 linear + translation parts: zoom * translate * rotate * scale * transform.
  let a = 1
  let b = 0
  let c = 0
  let d = 1
  let tx = 0
  let ty = 0

  const mul = (na: number, nb: number, nc: number, nd: number, ntx = 0, nty = 0) => {
    const ra = a * na + c * nb
    const rb = b * na + d * nb
    const rc = a * nc + c * nd
    const rd = b * nc + d * nd
    const rtx = a * ntx + c * nty + tx
    const rty = b * ntx + d * nty + ty
    a = ra
    b = rb
    c = rc
    d = rd
    tx = rtx
    ty = rty
  }

  const rawZoom = ((style as unknown as { zoom?: string }).zoom || style.getPropertyValue?.('zoom') || '').trim().toLowerCase()
  if (rawZoom && rawZoom !== 'normal' && rawZoom !== '1') {
    const z = rawZoom.endsWith('%') ? Number.parseFloat(rawZoom) / 100 : Number.parseFloat(rawZoom)
    if (!Number.isFinite(z) || z <= 0) return { kind: 'unverified' }
    mul(z, 0, 0, z)
  }

  const rawTranslate = ((style as unknown as { translate?: string }).translate || style.getPropertyValue?.('translate') || '').trim().toLowerCase()
  if (rawTranslate && rawTranslate !== 'none') {
    const parts = splitTopLevelWhitespace(rawTranslate)
    if (parts.length > 2) return { kind: 'unverified' }
    const xPx = parsePx(parts[0])
    const yPx = parts[1] ? parsePx(parts[1]) : 0
    if (xPx === null || yPx === null) return { kind: 'unverified' }
    mul(1, 0, 0, 1, xPx, yPx)
  }

  const rawRotate = ((style as unknown as { rotate?: string }).rotate || style.getPropertyValue?.('rotate') || '').trim().toLowerCase()
  if (rawRotate && rawRotate !== 'none') {
    const deg = parseCssAngleDeg(rawRotate)
    if (deg === null) return { kind: 'unverified' }
    const rad = (deg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    mul(cos, sin, -sin, cos)
  }

  const rawScale = ((style as unknown as { scale?: string }).scale || style.getPropertyValue?.('scale') || '').trim().toLowerCase()
  if (rawScale && rawScale !== 'none') {
    const parts = splitTopLevelWhitespace(rawScale)
    if (parts.length === 0 || parts.length > 2) return { kind: 'unverified' }
    const sx = parts[0].endsWith('%') ? Number.parseFloat(parts[0]) / 100 : Number.parseFloat(parts[0])
    const sy = parts[1] ? (parts[1].endsWith('%') ? Number.parseFloat(parts[1]) / 100 : Number.parseFloat(parts[1])) : sx
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return { kind: 'unverified' }
    mul(sx, 0, 0, sy)
  }

  const transform = (style.transform || '').trim()
  if (transform && transform !== 'none') {
    const m2d = transform.match(/^matrix\(([^)]+)\)$/)
    const m3d = transform.match(/^matrix3d\(([^)]+)\)$/)
    if (m2d) {
      const nums = m2d[1].split(',').map((s) => Number.parseFloat(s.trim()))
      if (nums.length !== 6 || !nums.every(Number.isFinite)) return { kind: 'unverified' }
      mul(nums[0], nums[1], nums[2], nums[3], nums[4], nums[5])
    } else if (m3d) {
      const nums = m3d[1].split(',').map((s) => Number.parseFloat(s.trim()))
      if (nums.length !== 16 || !nums.every(Number.isFinite)) return { kind: 'unverified' }
      const is2dProjectable =
        Math.abs(nums[3]) < 1e-4
        && Math.abs(nums[7]) < 1e-4
        && Math.abs(nums[11]) < 1e-4
        && Math.abs(nums[15] - 1) < 1e-4
        && style.transformStyle !== 'preserve-3d'
      if (!is2dProjectable) return { kind: 'unverified' }
      mul(nums[0], nums[1], nums[4], nums[5], nums[12], nums[13])
    } else {
      // Support uncomputed CSS transform function lists (e.g. jsdom `scaleY(10)`, `scale(2, 3)`, `rotate(90deg)`, `translateX(5px)`).
      const fnTokens = splitTopLevelWhitespace(transform)
      if (fnTokens.length === 0) return { kind: 'unverified' }
      for (const tok of fnTokens) {
        const lower = tok.toLowerCase()
        if (/^translatez\(\s*0(?:px)?\s*\)$/.test(lower)) continue
        const scaleMatch = lower.match(/^scale\(\s*([^)]+)\s*\)$/)
        const scaleXMatch = lower.match(/^scalex\(\s*([^)]+)\s*\)$/)
        const scaleYMatch = lower.match(/^scaley\(\s*([^)]+)\s*\)$/)
        const rotMatch = lower.match(/^rotate\(\s*([^)]+)\s*\)$/)
        const trMatch = lower.match(/^translate\(\s*([^)]+)\s*\)$/)
        const trXMatch = lower.match(/^translatex\(\s*([^)]+)\s*\)$/)
        const trYMatch = lower.match(/^translatey\(\s*([^)]+)\s*\)$/)
        if (scaleMatch) {
          const args = splitTopLevelCsv(scaleMatch[1]).map((s) =>
            s.endsWith('%') ? Number.parseFloat(s) / 100 : Number.parseFloat(s),
          )
          if (args.length < 1 || args.length > 2 || !args.every(Number.isFinite)) return { kind: 'unverified' }
          mul(args[0], 0, 0, args[1] ?? args[0])
        } else if (scaleXMatch) {
          const sx = scaleXMatch[1].endsWith('%')
            ? Number.parseFloat(scaleXMatch[1]) / 100
            : Number.parseFloat(scaleXMatch[1])
          if (!Number.isFinite(sx)) return { kind: 'unverified' }
          mul(sx, 0, 0, 1)
        } else if (scaleYMatch) {
          const sy = scaleYMatch[1].endsWith('%')
            ? Number.parseFloat(scaleYMatch[1]) / 100
            : Number.parseFloat(scaleYMatch[1])
          if (!Number.isFinite(sy)) return { kind: 'unverified' }
          mul(1, 0, 0, sy)
        } else if (rotMatch) {
          const deg = parseCssAngleDeg(rotMatch[1])
          if (deg === null) return { kind: 'unverified' }
          const rad = (deg * Math.PI) / 180
          const cos = Math.cos(rad)
          const sin = Math.sin(rad)
          mul(cos, sin, -sin, cos)
        } else if (trMatch) {
          const args = splitTopLevelCsv(trMatch[1])
          const xPx = parsePx(args[0]) ?? (args[0] === '0' ? 0 : null)
          const yPx = args[1] ? (parsePx(args[1]) ?? (args[1] === '0' ? 0 : null)) : 0
          if (xPx === null || yPx === null) return { kind: 'unverified' }
          mul(1, 0, 0, 1, xPx, yPx)
        } else if (trXMatch) {
          const xPx = parsePx(trXMatch[1]) ?? (trXMatch[1] === '0' ? 0 : null)
          if (xPx === null) return { kind: 'unverified' }
          mul(1, 0, 0, 1, xPx, 0)
        } else if (trYMatch) {
          const yPx = parsePx(trYMatch[1]) ?? (trYMatch[1] === '0' ? 0 : null)
          if (yPx === null) return { kind: 'unverified' }
          mul(1, 0, 0, 1, 0, yPx)
        } else {
          return { kind: 'unverified' }
        }
      }
    }
  }

  return { kind: 'affine', a, b, c, d, tx, ty }
}

function getCumulative2DLinearTransform(
  node: Element,
  pseudoStyle?: CSSStyleDeclaration,
): { kind: 'affine'; a: number; b: number; c: number; d: number } | { kind: 'unverified' } {
  const stylesToCompose: CSSStyleDeclaration[] = []
  if (pseudoStyle) {
    stylesToCompose.push(pseudoStyle)
    const pPos = pseudoStyle.position || 'static'
    const startHost = pPos === 'fixed' ? findPseudoContainingBlock(node, 'fixed') : node
    let cur: Element | null = startHost
    while (cur) {
      stylesToCompose.push(window.getComputedStyle(cur))
      if (cur === document.documentElement) break
      cur = visibilityParent(cur, true)
    }
    if (!startHost && document.documentElement) {
      stylesToCompose.push(window.getComputedStyle(document.documentElement))
    }
  } else {
    let cur: Element | null = node
    while (cur) {
      stylesToCompose.push(window.getComputedStyle(cur))
      if (cur === document.documentElement) break
      cur = visibilityParent(cur, true)
    }
  }

  // Compose from outermost ancestor down to the element (`parent * child`).
  let a = 1
  let b = 0
  let c = 0
  let d = 1
  for (let i = stylesToCompose.length - 1; i >= 0; i -= 1) {
    if (stylesToCompose[i].display === 'contents') continue
    const m = parseTransform2DMatrix(stylesToCompose[i])
    if (m.kind === 'unverified') return { kind: 'unverified' }
    const ra = a * m.a + c * m.b
    const rb = b * m.a + d * m.b
    const rc = a * m.c + c * m.d
    const rd = b * m.c + d * m.d
    a = ra
    b = rb
    c = rc
    d = rd
  }
  return { kind: 'affine', a, b, c, d }
}

function applyCssTransformToRect(
  rect: VisibleRect2D,
  style: CSSStyleDeclaration,
  allowZeroArea = false,
): VisibleRect2D | null {
  const parsed = parseTransform2DMatrix(style)
  if (parsed.kind === 'unverified') return rect
  const { a, b, c, d, tx, ty } = parsed
  if (
    Math.abs(a - 1) < 1e-6
    && Math.abs(b) < 1e-6
    && Math.abs(c) < 1e-6
    && Math.abs(d - 1) < 1e-6
    && Math.abs(tx) < 1e-6
    && Math.abs(ty) < 1e-6
  ) {
    return rect
  }

  const originParts = (style.transformOrigin || '').split(/\s+/)
  const ox = parsePx(originParts[0]) ?? (rect.right - rect.left) / 2
  const oy = parsePx(originParts[1]) ?? (rect.bottom - rect.top) / 2
  const originX = rect.left + ox
  const originY = rect.top + oy

  const corners: Array<[number, number]> = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.left, rect.bottom],
    [rect.right, rect.bottom],
  ]
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const [x, y] of corners) {
    const dx = x - originX
    const dy = y - originY
    const nx = originX + a * dx + c * dy + tx
    const ny = originY + b * dx + d * dy + ty
    if (nx < minX) minX = nx
    if (nx > maxX) maxX = nx
    if (ny < minY) minY = ny
    if (ny > maxY) maxY = ny
  }
  if (!allowZeroArea && (maxX <= minX || maxY <= minY)) return null
  return { left: minX, top: minY, right: maxX, bottom: maxY }
}

function parseOutlineProps(style: CSSStyleDeclaration): { width: number; style: string; color: string } {
  let width = pxOrZero(style.outlineWidth)
  let outlineStyle = (style.outlineStyle || '').trim().toLowerCase()
  let color = (style.outlineColor || '').trim()
  if ((!outlineStyle || width <= 0.5) && style.outline && style.outline !== 'none') {
    const tokens = splitTopLevelWhitespace(style.outline.trim())
    for (const tok of tokens) {
      const low = tok.toLowerCase()
      const px = parsePx(low)
      if (px !== null) {
        if (width <= 0.5) width = px
      } else if (/^(?:none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset|auto)$/.test(low)) {
        if (!outlineStyle) outlineStyle = low
      } else if (!color) {
        color = tok
      }
    }
  }
  return { width, style: outlineStyle, color: color || style.color || '' }
}

function disclosureBorderImage(style: CSSStyleDeclaration) {
  // Chromium exposes computed longhands. jsdom may keep only the original shorthand,
  // including slashes inside url(), color functions and calc().
  let source = style.borderImageSource
  let slice = style.borderImageSlice
  let width = style.borderImageWidth
  let outset = style.borderImageOutset
  if (!source && style.borderImage) {
    const parts = splitCssList(style.borderImage, '/').map((part) =>
      splitTopLevelWhitespace(part).filter((word) => {
        if (/^(?:stretch|repeat|round|space)$/i.test(word)) return false
        if (/^(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient|image(?:-set)?|cross-fade)\(/i.test(word)) {
          source = word
          return false
        }
        return true
      }).join(' '),
    )
    slice ||= parts[0]
    width ||= parts[1]
    outset ||= parts[2]
  }
  if (!source || source === 'none') return null
  return { source, slice: slice || '100%', width: width || '1', outset: outset || '0' }
}

function borderImageSides(value: string): string[] {
  const [top, right = top, bottom = top, left = right] = splitTopLevelWhitespace(value)
  return [top, right, bottom, left]
}

function getDisclosureBorderImageRects(
  style: CSSStyleDeclaration, localW: number, localH: number, borders: number[], opacity: number,
): VisibleRect2D[] {
  const image = disclosureBorderImage(style)
  if (!image) return []
  const resolve = (token: string, side: number, axis: number) => {
    const result = evalClipMathValue(token, axis, style, 12, true)
    if (!result || !Number.isFinite(result.value)) return borders[side]
    return Math.max(0, result.value * (result.isLength ? 1 : borders[side]))
  }
  const [ot, or, ob, ol] = borderImageSides(image.outset).map((token, side) => resolve(token, side, 0))
  const area = { left: -ol, top: -ot, right: localW + or, bottom: localH + ob }
  const w = area.right - area.left
  const h = area.bottom - area.top
  if (w <= 0 || h <= 0) return []
  const strips = disclosureImageStrips(image.source, w, h, style, opacity)
  if (!strips.length) return []
  // Resolve source and destination grids separately. A zero-sized source slice
  // cannot paint, but its destination width still reserves space in the grid.
  const fill = /\bfill\b/i.test(image.slice)
  const slices = borderImageSides(image.slice.replace(/\bfill\b/i, '').trim() || '100%')
  const source = slices.map((token, side) => {
    const axis = side % 2 === 0 ? h : w
    const slice = evalClipMathValue(token, axis, style, 12, true)
    return slice ? Math.max(0, Math.min(axis, slice.value)) : borders[side]
  })
  const [top, right, bottom, left] = borderImageSides(image.width).map((token, side) => {
    const axis = side % 2 === 0 ? h : w
    return token === 'auto' ? source[side] : resolve(token, side, axis)
  })
  const factor = Math.min(1, w / (left + right), h / (top + bottom))
  const xs = [area.left, area.left + left * factor, area.right - right * factor, area.right]
  const ys = [area.top, area.top + top * factor, area.bottom - bottom * factor, area.bottom]
  const [st, sr, sb, sl] = source
  // A URL's intrinsic dimensions aren't available synchronously. With absolute
  // slices retain a possible middle section unless percentages prove it empty.
  const middle = (axis: number, i: number, j: number) =>
    /^url\(/i.test(image.source) && (!slices[i].endsWith('%') || !slices[j].endsWith('%'))
      ? axis : axis - source[i] - source[j]
  const sourceW = [sl, middle(w, 3, 1), sr]
  const sourceH = [st, middle(h, 0, 2), sb]
  const painted: VisibleRect2D[] = []
  const stretch = !/\b(?:repeat|round|space)\b/i.test(style.borderImageRepeat || style.borderImage || '')
  const sourceLeft = [0, sl, w - sr]
  const sourceTop = [0, st, h - sb]
  for (let row = 0; row < 3; row++) {
    if (sourceH[row] <= 0 || ys[row + 1] - ys[row] <= 0.5) continue
    for (let col = 0; col < 3; col++) {
      if (sourceW[col] <= 0 || xs[col + 1] - xs[col] <= 0.5) continue
      if (row === 1 && col === 1 && (!fill || sourceW[col] <= 0.5 || sourceH[row] <= 0.5)) continue
      const x = sourceLeft[col]
      const y = sourceTop[row]
      const dx = (xs[col + 1] - xs[col]) / sourceW[col]
      const dy = (ys[row + 1] - ys[row]) / sourceH[row]
      for (const strip of strips) {
        const l = Math.max(0, strip.left - x)
        const r = Math.min(sourceW[col], strip.right - x)
        const t = Math.max(0, strip.top - y)
        const b = Math.min(sourceH[row], strip.bottom - y)
        if (l >= r || t >= b) continue
        if (!stretch) {
          painted.push({ left: xs[col], top: ys[row], right: xs[col + 1], bottom: ys[row + 1] })
          break
        }
        painted.push({ left: xs[col] + l * dx, top: ys[row] + t * dy, right: xs[col] + r * dx, bottom: ys[row] + b * dy })
      }
    }
  }
  return painted
}

function hasOverflowingVisualPaint(style: CSSStyleDeclaration): boolean {
  const image = disclosureBorderImage(style)
  if (image && !/^0(?:px)?(?:\s+0(?:px)?){0,3}$/.test(image.outset)) return true
  if (style.boxShadow && style.boxShadow !== 'none') return true
  const outline = parseOutlineProps(style)
  if (outline.style && outline.style !== 'none' && outline.width > 0.5) return true
  if (style.filter && /drop-shadow/i.test(style.filter)) return true
  return false
}

function findPseudoContainingBlock(host: Element, pos: string): Element | null {
  let cur: Element | null = window.getComputedStyle(host).display === 'contents' ? boxParent(host, true) : host
  if (pos === 'fixed') {
    while (cur && cur !== document.documentElement) {
      if (establishesFixedContainingBlock(window.getComputedStyle(cur), true)) return cur
      cur = boxParent(cur, true)
    }
    return null
  }
  if (pos === 'absolute') {
    while (cur && cur !== document.documentElement) {
      const s = window.getComputedStyle(cur)
      if (s.position !== 'static' || establishesFixedContainingBlock(s, true)) return cur
      cur = boxParent(cur, true)
    }
    return null
  }
  return cur
}

interface PseudoElementGeometry {
  box: VisibleRect2D
  localW: number
  localH: number
  clipBounds: VisibleRect2D
  clippedBox: VisibleRect2D | null
  unverifiedTransform?: boolean
}

function getElementPreTransformSize(
  el: Element,
  rect: VisibleRect2D,
  linear: { kind: 'affine'; a: number; b: number; c: number; d: number } | { kind: 'unverified' },
): { w: number; h: number } {
  const boxW = Math.max(0, rect.right - rect.left)
  const boxH = Math.max(0, rect.bottom - rect.top)
  if (linear.kind === 'affine' && Math.abs(linear.b) < 1e-4 && Math.abs(linear.c) < 1e-4 && Math.abs(linear.a) > 1e-4 && Math.abs(linear.d) > 1e-4) {
    return { w: boxW / Math.abs(linear.a), h: boxH / Math.abs(linear.d) }
  }
  if (linear.kind === 'affine' && Math.abs(linear.a) < 1e-4 && Math.abs(linear.d) < 1e-4 && Math.abs(linear.b) > 1e-4 && Math.abs(linear.c) > 1e-4) {
    return { w: boxH / Math.abs(linear.b), h: boxW / Math.abs(linear.c) }
  }
  const htmlEl = el as HTMLElement
  return {
    w: typeof htmlEl.offsetWidth === 'number' && htmlEl.offsetWidth > 0 ? htmlEl.offsetWidth : boxW,
    h: typeof htmlEl.offsetHeight === 'number' && htmlEl.offsetHeight > 0 ? htmlEl.offsetHeight : boxH,
  }
}

function isIdentity2DLinear(m: { a: number; b: number; c: number; d: number }): boolean {
  return (
    Math.abs(m.a - 1) < 1e-4
    && Math.abs(m.b) < 1e-4
    && Math.abs(m.c) < 1e-4
    && Math.abs(m.d - 1) < 1e-4
  )
}

function getPseudoElementGeometry(
  host: Element,
  pStyle: CSSStyleDeclaration,
  allowZeroArea = false,
  backdrop = false,
): PseudoElementGeometry | null {
  const pos = backdrop ? 'fixed' : pStyle.position || 'static'
  const rawW = parsePx(pStyle.width)
  const rawH = parsePx(pStyle.height)
  const isBorderBox = pStyle.boxSizing === 'border-box'
  const padBorderX =
    pxOrZero(pStyle.paddingLeft)
    + pxOrZero(pStyle.paddingRight)
    + pxOrZero(pStyle.borderLeftWidth)
    + pxOrZero(pStyle.borderRightWidth)
  const padBorderY =
    pxOrZero(pStyle.paddingTop)
    + pxOrZero(pStyle.paddingBottom)
    + pxOrZero(pStyle.borderTopWidth)
    + pxOrZero(pStyle.borderBottomWidth)
  const outerW = rawW !== null ? (isBorderBox ? rawW : rawW + padBorderX) : null
  const outerH = rawH !== null ? (isBorderBox ? rawH : rawH + padBorderY) : null

  const cbEl = backdrop ? null : findPseudoContainingBlock(host, pos)
  const cbLinear = cbEl ? getCumulative2DLinearTransform(cbEl) : { kind: 'affine' as const, a: 1, b: 0, c: 0, d: 1 }
  const selfParsed = parseTransform2DMatrix(pStyle)
  const isUnverifiedTransform = cbLinear.kind === 'unverified' || selfParsed.kind === 'unverified'

  let clipBounds =
    pos === 'fixed' && !cbEl
      ? getViewportBoundsRect()
      : cbEl
        ? getClipped2DVisibleBounds(cbEl, undefined, true)
        : getViewportBoundsRect()
  if (!clipBounds) return null
  if (cbEl) {
    clipBounds = clipRectByElementOverflow(clipBounds, cbEl)
    if (!clipBounds) return null
  }

  const hostRect = host.getBoundingClientRect()
  const cbHasNonIdentityTransform = Boolean(cbEl && cbLinear.kind === 'affine' && !isIdentity2DLinear(cbLinear))

  let boxLeft: number
  let boxRight: number
  let boxTop: number
  let boxBottom: number
  let cbLocalW = 0
  let cbLocalH = 0
  let cbCenterX = 0
  let cbCenterY = 0

  if (cbHasNonIdentityTransform && cbEl && cbLinear.kind === 'affine') {
    // Compute pseudo-element rect in `cbEl`'s PRE-transform local coordinate space so `top`/`left`/`width`/`height`
    // are NOT mixed with `cbEl`'s post-transform viewport rect (R17 P1-01).
    const cbRect = cbEl.getBoundingClientRect()
    const cbLocal = getElementPreTransformSize(cbEl, cbRect, cbLinear)
    cbLocalW = cbLocal.w
    cbLocalH = cbLocal.h
    cbCenterX = (cbRect.left + cbRect.right) * 0.5
    cbCenterY = (cbRect.top + cbRect.bottom) * 0.5
    if (pos === 'fixed' || pos === 'absolute') {
      const s = window.getComputedStyle(cbEl)
      const cb: VisibleRect2D = {
        left: pxOrZero(s.borderLeftWidth),
        top: pxOrZero(s.borderTopWidth),
        right: cbLocalW - pxOrZero(s.borderRightWidth),
        bottom: cbLocalH - pxOrZero(s.borderBottomWidth),
      }
      const l = parsePx(pStyle.left)
      const r = parsePx(pStyle.right)
      const t = parsePx(pStyle.top)
      const b = parsePx(pStyle.bottom)

      if (l !== null && r !== null) {
        boxLeft = cb.left + l
        boxRight = outerW !== null ? Math.min(cb.right - r, boxLeft + outerW) : cb.right - r
      } else if (l !== null) {
        boxLeft = cb.left + l
        boxRight = boxLeft + (outerW ?? 0)
      } else if (r !== null) {
        boxRight = cb.right - r
        boxLeft = boxRight - (outerW ?? 0)
      } else {
        boxLeft = cb.left
        boxRight = boxLeft + (outerW ?? 0)
      }

      if (t !== null && b !== null) {
        boxTop = cb.top + t
        boxBottom = outerH !== null ? Math.min(cb.bottom - b, boxTop + outerH) : cb.bottom - b
      } else if (t !== null) {
        boxTop = cb.top + t
        boxBottom = boxTop + (outerH ?? 0)
      } else if (b !== null) {
        boxBottom = cb.bottom - b
        boxTop = boxBottom - (outerH ?? 0)
      } else {
        boxTop = cb.top
        boxBottom = boxTop + (outerH ?? 0)
      }
    } else {
      const dx = pos === 'relative' ? (parsePx(pStyle.left) ?? -(parsePx(pStyle.right) ?? 0)) : 0
      const dy = pos === 'relative' ? (parsePx(pStyle.top) ?? -(parsePx(pStyle.bottom) ?? 0)) : 0
      boxLeft = dx
      boxTop = dy
      boxRight = outerW !== null ? boxLeft + outerW : cbLocalW + dx
      boxBottom = outerH !== null ? boxTop + outerH : cbLocalH + dy
    }
  } else if (pos === 'fixed' || pos === 'absolute') {
    let cb: VisibleRect2D
    if (cbEl) {
      const r = cbEl.getBoundingClientRect()
      const s = window.getComputedStyle(cbEl)
      cb = {
        left: r.left + pxOrZero(s.borderLeftWidth),
        top: r.top + pxOrZero(s.borderTopWidth),
        right: r.right - pxOrZero(s.borderRightWidth),
        bottom: r.bottom - pxOrZero(s.borderBottomWidth),
      }
    } else {
      cb = backdrop ? getViewportBoundsRect() : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    }

    const l = parsePx(pStyle.left) ?? (backdrop && parsePx(pStyle.right) === null ? 0 : null)
    const r = parsePx(pStyle.right) ?? (backdrop && outerW === null ? 0 : null)
    const t = parsePx(pStyle.top) ?? (backdrop && parsePx(pStyle.bottom) === null ? 0 : null)
    const b = parsePx(pStyle.bottom) ?? (backdrop && outerH === null ? 0 : null)

    if (l !== null && r !== null) {
      boxLeft = cb.left + l
      boxRight = outerW !== null ? Math.min(cb.right - r, boxLeft + outerW) : cb.right - r
    } else if (l !== null) {
      boxLeft = cb.left + l
      boxRight = boxLeft + (outerW ?? 0)
    } else if (r !== null) {
      boxRight = cb.right - r
      boxLeft = boxRight - (outerW ?? 0)
    } else {
      boxLeft = hostRect.left
      boxRight = boxLeft + (outerW ?? 0)
    }

    if (t !== null && b !== null) {
      boxTop = cb.top + t
      boxBottom = outerH !== null ? Math.min(cb.bottom - b, boxTop + outerH) : cb.bottom - b
    } else if (t !== null) {
      boxTop = cb.top + t
      boxBottom = boxTop + (outerH ?? 0)
    } else if (b !== null) {
      boxBottom = cb.bottom - b
      boxTop = boxBottom - (outerH ?? 0)
    } else {
      boxTop = hostRect.top
      boxBottom = boxTop + (outerH ?? 0)
    }
  } else {
    const dx = pos === 'relative' ? (parsePx(pStyle.left) ?? -(parsePx(pStyle.right) ?? 0)) : 0
    const dy = pos === 'relative' ? (parsePx(pStyle.top) ?? -(parsePx(pStyle.bottom) ?? 0)) : 0
    boxLeft = hostRect.left + dx
    boxTop = hostRect.top + dy
    boxRight = outerW !== null ? boxLeft + outerW : hostRect.right + dx
    boxBottom = outerH !== null ? boxTop + outerH : hostRect.bottom + dy
  }

  if (!allowZeroArea && !isUnverifiedTransform && (boxRight <= boxLeft || boxBottom <= boxTop)) return null
  if (boxRight < boxLeft || boxBottom < boxTop) return null
  const localW = Math.max(0, boxRight - boxLeft)
  const localH = Math.max(0, boxBottom - boxTop)

  let transformed: VisibleRect2D | null
  if (cbHasNonIdentityTransform && cbLinear.kind === 'affine') {
    const localAfterSelf = applyCssTransformToRect(
      { left: boxLeft, top: boxTop, right: boxRight, bottom: boxBottom },
      pStyle,
      allowZeroArea || isUnverifiedTransform,
    )
    if (!localAfterSelf) return null
    const halfCbW = cbLocalW * 0.5
    const halfCbH = cbLocalH * 0.5
    const corners: Array<[number, number]> = [
      [localAfterSelf.left - halfCbW, localAfterSelf.top - halfCbH],
      [localAfterSelf.right - halfCbW, localAfterSelf.top - halfCbH],
      [localAfterSelf.left - halfCbW, localAfterSelf.bottom - halfCbH],
      [localAfterSelf.right - halfCbW, localAfterSelf.bottom - halfCbH],
    ]
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const [dx, dy] of corners) {
      const vx = cbCenterX + cbLinear.a * dx + cbLinear.c * dy
      const vy = cbCenterY + cbLinear.b * dx + cbLinear.d * dy
      if (vx < minX) minX = vx
      if (vx > maxX) maxX = vx
      if (vy < minY) minY = vy
      if (vy > maxY) maxY = vy
    }
    if (!allowZeroArea && !isUnverifiedTransform && (maxX <= minX || maxY <= minY)) return null
    transformed = { left: minX, top: minY, right: maxX, bottom: maxY }
  } else {
    transformed = applyCssTransformToRect(
      { left: boxLeft, top: boxTop, right: boxRight, bottom: boxBottom },
      pStyle,
      allowZeroArea || isUnverifiedTransform,
    )
  }
  if (!transformed) return null

  const cl = Math.max(transformed.left, clipBounds.left)
  const ct = Math.max(transformed.top, clipBounds.top)
  const cr = Math.min(transformed.right, clipBounds.right)
  const cbRight = Math.min(transformed.bottom, clipBounds.bottom)
  const clippedBox = cr > cl && cbRight > ct ? { left: cl, top: ct, right: cr, bottom: cbRight } : null
  if (!allowZeroArea && !isUnverifiedTransform && !clippedBox) return null
  return { box: transformed, localW, localH, clipBounds, clippedBox, unverifiedTransform: isUnverifiedTransform }
}

function getPseudoLayerRank(
  host: Element,
  pStyle: CSSStyleDeclaration,
): { layer: number; z: number } {
  const pos = pStyle.position || 'static'
  const isPositioned = pos !== 'static'
  const parent = findPseudoContainingBlock(host, 'static')
  const hostDisplay = parent ? window.getComputedStyle(parent).display : ''
  const isFlexOrGridChild = hostDisplay.includes('flex') || hostDisplay.includes('grid')
  const zAllowed = isPositioned || isFlexOrGridChild
  const parsedZ =
    zAllowed && pStyle.zIndex !== '' && pStyle.zIndex !== 'auto'
      ? Number.parseInt(pStyle.zIndex, 10)
      : Number.NaN

  if (!Number.isNaN(parsedZ)) {
    if (parsedZ < 0) return { layer: 0, z: parsedZ }
    if (parsedZ > 0) return { layer: 3, z: parsedZ }
    return { layer: 2, z: 0 }
  }
  if (isPositioned) return { layer: 2, z: 0 }
  const opacity = parseSingleOpacity(pStyle.opacity)
  if (
    opacity < 1
    || hasAnyCssTransform(pStyle)
    || (pStyle.filter && pStyle.filter !== 'none')
    || (pStyle.backdropFilter && pStyle.backdropFilter !== 'none')
    || pStyle.isolation === 'isolate'
  ) {
    return { layer: 2, z: 0 }
  }
  return { layer: 1, z: 0 }
}

function isPseudoPaintedAbove(
  host: Element,
  pseudo: '::before' | '::after',
  pStyle: CSSStyleDeclaration,
  target: Element,
  targetChain: Element[],
): boolean {
  const top = topLayerAncestor(host)
  if (top !== topLayerAncestor(target)) return top !== null
  const pseudoRank = getPseudoLayerRank(host, pStyle)
  if (host === target) {
    if (pseudoRank.layer === 0) return false
    return pseudoRank.layer >= 2 || pseudo === '::after'
  }
  if (disclosureContains(target, host)) {
    // R3 P1-02: pseudo-element generated by a descendant of `target` (e.g. `cs-ai-disclosure-notice::before`
    // with `position: fixed; inset: 0; background: white; pointer-events: none`).
    if (pseudoRank.layer === 0) return false
    // If any ancestor between `host` and `target` creates a stacking context with negative z-index, it sits behind target's text.
    let cur: Element | null = host
    while (cur && cur !== target) {
      const curStyle = window.getComputedStyle(cur)
      if (createsStackingContext(cur, curStyle, true)) {
        const curZ = Number.parseInt(curStyle.zIndex || '', 10)
        if (!Number.isNaN(curZ) && curZ < 0) return false
      }
      cur = visibilityParent(cur, true)
    }
    const pos = pStyle.position || 'static'
    return pos !== 'static' || hasAnyCssTransform(pStyle)
  }

  const hostStyle = window.getComputedStyle(host)
  const hostCreatesContext = createsStackingContext(host, hostStyle, true)
  if (hostCreatesContext && !disclosureContains(host, target)) {
    return isPaintedAbove(host, target, targetChain, true)
  }

  // Enclosing stacking-context chain for the pseudo-element:
  // - If `host` creates a stacking context (and contains `target`), the pseudo participates inside `host`.
  // - Otherwise, the pseudo participates in `host`'s nearest stacking-context ancestor.
  const hostAncestors = getStackingChain(host, true)
  const pseudoContextChain = hostCreatesContext ? hostAncestors : hostAncestors.slice(0, -1)

  const minLen = Math.min(targetChain.length, pseudoContextChain.length)
  let divergeIdx = 0
  while (divergeIdx < minLen && targetChain[divergeIdx] === pseudoContextChain[divergeIdx]) {
    divergeIdx += 1
  }

  // Diverged at a stacking ancestor above the pseudo's context -> host's outer stacking context decides.
  if (divergeIdx < pseudoContextChain.length && divergeIdx < targetChain.length) {
    const commonContext = divergeIdx > 0 ? targetChain[divergeIdx - 1] : null
    const targetRank = getLayerRankInCommonContext(targetChain[divergeIdx], target, commonContext, true)
    const hostEntryRank = getLayerRankInCommonContext(pseudoContextChain[divergeIdx], host, commonContext, true)
    if (hostEntryRank.layer !== targetRank.layer) return hostEntryRank.layer > targetRank.layer
    if (hostEntryRank.z !== targetRank.z) return hostEntryRank.z > targetRank.z
    return followsInComposedTree(targetRank.domRef, hostEntryRank.domRef)
  }

  // Same enclosing stacking context: compare pseudoRank directly against target's entry in that context.
  const commonContext = divergeIdx > 0 ? targetChain[divergeIdx - 1] : null
  const targetEntry = targetChain[divergeIdx] ?? target
  const targetRank = getLayerRankInCommonContext(targetEntry, target, commonContext, true)
  if (pseudoRank.layer !== targetRank.layer) return pseudoRank.layer > targetRank.layer
  if (pseudoRank.z !== targetRank.z) return pseudoRank.z > targetRank.z

  if (disclosureContains(host, target)) {
    return pseudo === '::after'
  }
  return followsInComposedTree(targetRank.domRef, host)
}

/**
 * Finds visually opaque `pointer-events: none` elements (and optionally `::before` / `::after`
 * pseudo-elements for disclosure gates) painted ABOVE `target` that overlap the candidate's
 * clipped visible rect. `document.elementsFromPoint()` intentionally skips `pointer-events: none`
 * nodes per CSSOM View, so this catches full-screen or partial click-through opaque overlays
 * without falsely flagging transparent layout/toast containers or lower backdrops.
 */
function supportsPseudoComputedStyle(): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false
  if (
    typeof navigator !== 'undefined'
    && /\bjsdom\b/i.test(navigator.userAgent)
    && !('mock' in window.getComputedStyle)
  ) {
    return false
  }
  return true
}

function isDescendantPaintedAboveTargetContent(node: Element, target: Element): boolean {
  let cur: Element | null = node
  while (cur && cur !== target) {
    const curStyle = window.getComputedStyle(cur)
    if (createsStackingContext(cur, curStyle, true)) {
      const curZ = Number.parseInt(curStyle.zIndex || '', 10)
      if (!Number.isNaN(curZ) && curZ < 0) return false
    }
    cur = visibilityParent(cur, true)
  }
  return true
}

interface DisclosureVisualOccluder {
  left: number
  top: number
  right: number
  bottom: number
  periodX?: number
  periodY?: number
  containsPoint?: (x: number, y: number) => boolean
}

function parseDisclosureOccluderAlpha(color: string | null | undefined, fallbackColor?: string | null): number {
  if (!color) return 0
  const trimmed = color.trim().toLowerCase()
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return 0
  if (trimmed === 'currentcolor') {
    return fallbackColor ? parseDisclosureOccluderAlpha(fallbackColor) : 1
  }
  if (/^#[0-9a-f]{4}$/.test(trimmed)) {
    return Number.parseInt(trimmed[4] + trimmed[4], 16) / 255
  }
  if (/^#[0-9a-f]{8}$/.test(trimmed)) {
    return Number.parseInt(trimmed.slice(7, 9), 16) / 255
  }
  return parseColorAlpha(trimmed)
}

function subtractRectStrips(outer: VisibleRect2D, inner: VisibleRect2D, epsilon = 0.5): VisibleRect2D[] {
  if (outer.right <= outer.left + epsilon || outer.bottom <= outer.top + epsilon) return []
  if (
    inner.right <= inner.left
    || inner.bottom <= inner.top
    || inner.right <= outer.left
    || inner.left >= outer.right
    || inner.bottom <= outer.top
    || inner.top >= outer.bottom
  ) {
    return [outer]
  }
  const strips: VisibleRect2D[] = []
  const topB = Math.min(outer.bottom, inner.top)
  if (topB > outer.top + epsilon) {
    strips.push({ left: outer.left, top: outer.top, right: outer.right, bottom: topB })
  }
  const botT = Math.max(outer.top, inner.bottom)
  if (outer.bottom > botT + epsilon) {
    strips.push({ left: outer.left, top: botT, right: outer.right, bottom: outer.bottom })
  }
  const midT = Math.max(outer.top, inner.top)
  const midB = Math.min(outer.bottom, inner.bottom)
  if (midB > midT + epsilon) {
    const leftR = Math.min(outer.right, inner.left)
    if (leftR > outer.left + epsilon) {
      strips.push({ left: outer.left, top: midT, right: leftR, bottom: midB })
    }
    const rightL = Math.max(outer.left, inner.right)
    if (outer.right > rightL + epsilon) {
      strips.push({ left: rightL, top: midT, right: outer.right, bottom: midB })
    }
  }
  return strips
}

function extractAllCssFunctionArgs(raw: string, fnName: string): string[] {
  const results: string[] = []
  const lower = raw.toLowerCase()
  const needle = `${fnName.toLowerCase()}(`
  let searchFrom = 0
  while (searchFrom < raw.length) {
    const idx = lower.indexOf(needle, searchFrom)
    if (idx < 0) break
    if (idx > 0 && /[a-z0-9_-]/i.test(lower[idx - 1])) {
      searchFrom = idx + needle.length
      continue
    }
    const openIdx = idx + needle.length - 1
    let depth = 0
    let inQuote: string | null = null
    let endIdx = -1
    for (let i = openIdx; i < raw.length; i += 1) {
      const ch = raw[i]
      if (inQuote) {
        if (ch === '\\') {
          i += 1
          continue
        }
        if (ch === inQuote) inQuote = null
        continue
      }
      if (ch === '"' || ch === "'") inQuote = ch
      else if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) {
          endIdx = i
          break
        }
      }
    }
    if (endIdx < 0) break
    results.push(raw.slice(openIdx + 1, endIdx).trim())
    searchFrom = endIdx + 1
  }
  return results
}

// Periodic paint is rasterized at device-pixel centers. Snap in viewport
// coordinates before converting the sample to a transformed tile's local space.
function pixelCenter(point: number): number {
  const ratio = window.devicePixelRatio || 1
  return (Math.floor(point * ratio) + 0.5) / ratio
}

function projectLocalRectToDisclosureOccluder(
  localRect: DisclosureVisualOccluder,
  localW: number,
  localH: number,
  box: VisibleRect2D,
  linear: { a: number; b: number; c: number; d: number },
  clipBounds: VisibleRect2D,
): DisclosureVisualOccluder | null {
  if (localRect.right <= localRect.left || localRect.bottom <= localRect.top) {
    return null
  }
  const { a, b, c, d } = linear
  const cx = (box.left + box.right) * 0.5
  const cy = (box.top + box.bottom) * 0.5
  const halfW = localW * 0.5
  const halfH = localH * 0.5
  const corners: Array<[number, number]> = [
    [localRect.left - halfW, localRect.top - halfH],
    [localRect.right - halfW, localRect.top - halfH],
    [localRect.left - halfW, localRect.bottom - halfH],
    [localRect.right - halfW, localRect.bottom - halfH],
  ]
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const [dx, dy] of corners) {
    const vx = cx + a * dx + c * dy
    const vy = cy + b * dx + d * dy
    if (vx < minX) minX = vx
    if (vx > maxX) maxX = vx
    if (vy < minY) minY = vy
    if (vy > maxY) maxY = vy
  }
  const ol = Math.max(minX, clipBounds.left)
  const or = Math.min(maxX, clipBounds.right)
  const ot = Math.max(minY, clipBounds.top)
  const ob = Math.min(maxY, clipBounds.bottom)
  if (or <= ol + 0.01 || ob <= ot + 0.01) return null

  const isAxisAligned =
    (Math.abs(b) < 1e-4 && Math.abs(c) < 1e-4)
    || (Math.abs(a) < 1e-4 && Math.abs(d) < 1e-4)
  if (isAxisAligned && !localRect.containsPoint) {
    return { left: ol, top: ot, right: or, bottom: ob }
  }
  const det = a * d - b * c
  if (Math.abs(det) < 1e-6) {
    return { left: ol, top: ot, right: or, bottom: ob }
  }
  const lx1 = localRect.left
  const ly1 = localRect.top
  const lx2 = localRect.right
  const ly2 = localRect.bottom
  return {
    left: ol,
    top: ot,
    right: or,
    bottom: ob,
    periodX: Math.abs(a) * (localRect.periodX ?? 0) + Math.abs(c) * (localRect.periodY ?? 0),
    periodY: Math.abs(b) * (localRect.periodX ?? 0) + Math.abs(d) * (localRect.periodY ?? 0),
    containsPoint: (x: number, y: number) => {
      const rx = (localRect.containsPoint ? pixelCenter(x) : x) - cx
      const ry = (localRect.containsPoint ? pixelCenter(y) : y) - cy
      const lx = (d * rx - c * ry) / det + halfW
      const ly = (-b * rx + a * ry) / det + halfH
      return lx >= lx1 - 0.01 && lx <= lx2 + 0.01 && ly >= ly1 - 0.01 && ly <= ly2 + 0.01
        && (!localRect.containsPoint || localRect.containsPoint(lx, ly))
    },
  }
}

// Range rectangles are already in viewport coordinates. Apply them after projecting
// the background, independently of borders, outlines and shadows.
function disclosureTextRects(node: Element, pseudo?: CSSStyleDeclaration): VisibleRect2D[] | null {
  if (pseudo) {
    // Generated text has no DOM Range. Retain a conservative bound for nonempty content.
    return /^(?:none|normal|"\s*"|'\s*'|)$/.test(pseudo.content || '') ? [] : null
  }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const rects: VisibleRect2D[] = []
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent?.trim()) continue
    if (typeof range.getClientRects !== 'function') return null
    if (text.parentElement && window.getComputedStyle(text.parentElement).visibility === 'hidden') continue
    range.selectNodeContents(text)
    for (const r of range.getClientRects()) {
      if (r.width > 0 && r.height > 0) rects.push(r)
    }
  }
  return rects
}

// Project a single painted interval of a background tile. Keep the periodic
// test in local coordinates so subpixel tiles never require enumerating copies.
function projectPaintBand(
  rep: string, tile: number, origin: number, length: number, offset: number,
  start: number, end: number, min: number, max: number,
) {
  const count = Math.floor(length / tile)
  const spaced = rep === 'space' && count >= 2
  const base = origin + (spaced ? 0 : offset)
  if (rep === 'no-repeat' || (rep === 'space' && !spaced)) {
    return { lo: Math.max(min, base + start), hi: Math.min(max, base + end) }
  }
  const ratio = window.devicePixelRatio || 1
  const extent = (paintTileLength(tile, rep, length) ?? tile) * ratio
  const pixels = Math.max(1, Math.round(extent))
  const period = spaced ? (length - tile) / (count - 1) : pixels / ratio
  // Source samples have already been resolved in gradient coordinates.
  if (!spaced) {
    start = start / tile * period
    end = end / tile * period
  }
  if (end <= start) return { lo: min, hi: min }
  if (start === 0 && end >= period) return { lo: min, hi: max }
  const first = Math.floor((min - base - end) / period) + 1
  const last = Math.ceil((max - base - start) / period) - 1
  const lo = Math.max(min, base + first * period + start)
  const hi = Math.min(max, base + last * period + end)
  // For very small tiles a sample near either edge of a strip can still
  // belong to a painted pixel. Clip to the layer and let the center decide.
  const fine = period <= 2
  if (!fine && first >= last) return { lo, hi }
  return {
    lo: fine ? min : lo, hi: fine ? max : hi, period,
    contains: (point: number) => {
      // Reduce in device pixels. CSS periods such as 8/3 drift across a
      // line when reduced in CSS pixels, losing a phase at half-pixel offsets.
      const span = spaced ? period * ratio : pixels
      // Discard double-precision noise from the inverse transform before
      // taking the remainder (391.9999999999999 is device phase 392).
      const phase = Math.fround((point - base) * ratio)
      const local = ((phase % span) + span) % span
      return local >= Math.fround(start * ratio) && local < Math.fround(end * ratio)
    },
  }
}

function projectTileStrip(
  strip: VisibleRect2D, area: VisibleRect2D, bounds: VisibleRect2D, tw: number, th: number,
  pos: { x: number; y: number }, rx: string, ry: string,
): DisclosureVisualOccluder | null {
  const x = projectPaintBand(rx, tw, area.left, area.right - area.left, pos.x, strip.left, strip.right, bounds.left, bounds.right)
  const y = projectPaintBand(ry, th, area.top, area.bottom - area.top, pos.y, strip.top, strip.bottom, bounds.top, bounds.bottom)
  if (x.hi <= x.lo || y.hi <= y.lo) return null
  const rect: DisclosureVisualOccluder = { left: x.lo, right: x.hi, top: y.lo, bottom: y.hi }
  if (x.contains || y.contains) {
    rect.periodX = x.period
    rect.periodY = y.period
    rect.containsPoint = (px, py) => (!x.contains || x.contains(px)) && (!y.contains || y.contains(py))
  }
  return rect
}

// Fixed backgrounds use the element's own scroll origin if it or an ancestor
// is transformed. Other fixed-position containing blocks (filters, containment,
// perspective) affect descendants' layout but leave the image viewport-fixed.
function transformsFixedBackground(style: CSSStyleDeclaration): boolean {
  if (style.display === 'contents') return false
  if (hasAnyCssTransform(style)) return true
  const path = style.offsetPath || style.getPropertyValue?.('offset-path')
  const position = style.offsetPosition || style.getPropertyValue?.('offset-position')
  if (path && path !== 'none') return true
  if (position && position !== 'normal' && position !== 'auto') return true
  // Blink treats these hints as transform-related even before a transform
  // is applied. Perspective itself only affects the layout of descendants.
  return (style.willChange || '').split(',').some((hint) =>
    /^(?:(?:-webkit-)?(?:transform|transform-style|perspective)|translate|rotate|scale|offset(?:-path|-position)?)$/i.test(hint.trim()),
  )
}

function fixedBackgroundArea(
  node: Element, pseudo: boolean, box: VisibleRect2D, linear: ReturnType<typeof getCumulative2DLinearTransform>,
  ownStyle: CSSStyleDeclaration, ownOrigin: VisibleRect2D | null,
): VisibleRect2D | null {
  if (transformsFixedBackground(ownStyle)) return ownOrigin
  for (let cur = pseudo ? node : boxParent(node, true); cur; cur = boxParent(cur, true)) {
    if (transformsFixedBackground(window.getComputedStyle(cur))) return ownOrigin
  }
  if (linear.kind !== 'affine' || linear.b !== 0 || linear.c !== 0 || linear.a <= 0 || linear.d <= 0) return null
  return {
    left: -box.left / linear.a, right: (window.innerWidth - box.left) / linear.a,
    top: -box.top / linear.d, bottom: (window.innerHeight - box.top) / linear.d,
  }
}

function localBackgroundArea(node: Element, origin: VisibleRect2D): VisibleRect2D {
  // The scrollable padding box grows by the overflow extent. The clip stays
  // attached to the element while its positioning area moves with the content.
  const dx = node.scrollLeft || 0
  const dy = node.scrollTop || 0
  const extraW = node.clientWidth ? Math.max(0, node.scrollWidth - node.clientWidth) : 0
  const extraH = node.clientHeight ? Math.max(0, node.scrollHeight - node.clientHeight) : 0
  return {
    left: origin.left - dx, top: origin.top - dy,
    right: origin.right + extraW - dx, bottom: origin.bottom + extraH - dy,
  }
}

function disclosureBackgroundRects(
  node: Element, style: CSSStyleDeclaration, borderBox: VisibleRect2D, opacity: number,
  box: VisibleRect2D, linear: ReturnType<typeof getCumulative2DLinearTransform>, pseudo: boolean,
): { rect: DisclosureVisualOccluder; text: boolean }[] {
  const images = splitTopLevelCsv(style.backgroundImage || 'none')
  const solid = parseDisclosureOccluderAlpha(style.backgroundColor, style.color) * opacity >= 0.2
  if (!solid && images.every((image) => image === 'none')) return []
  const layers = (raw: string | undefined, fallback: string) => {
    const list = splitTopLevelCsv(raw || fallback)
    return (i: number) => list[i % list.length] ?? fallback
  }
  const clip = layers(style.backgroundClip || style.getPropertyValue?.('-webkit-background-clip'), 'border-box')
  const origin = layers(style.backgroundOrigin, 'padding-box')
  const size = layers(style.backgroundSize, 'auto')
  const position = layers(style.backgroundPosition, '0% 0%')
  const repeat = layers(style.backgroundRepeat, 'repeat')
  const attachment = layers(style.backgroundAttachment, 'scroll')
  const cssBox = (kind: string) => computeElementCssBox(borderBox, style,
    kind === 'padding-box' || kind === 'content-box' ? kind : 'border-box')
  const paint: { rect: DisclosureVisualOccluder; text: boolean }[] = []
  for (const [i, image] of images.entries()) {
    const text = clip(i) === 'text'
    const bounds = cssBox(clip(i))
    if (!bounds) continue
    // The background color uses the bottom layer's clip, independently of tile size.
    if (solid && i === images.length - 1) {
      paint.push({ rect: bounds, text })
      continue
    }
    if (image === 'none') continue
    const attach = attachment(i)
    let area = cssBox(origin(i))
    if (attach === 'fixed') area = fixedBackgroundArea(node, pseudo, box, linear, style, area)
    if (area && attach === 'local' && !pseudo) area = localBackgroundArea(node, area)
    const fallback = () => {
      if (hasDisclosureImagePaint(image, style.color)) paint.push({ rect: bounds, text })
    }
    if (!area || !['scroll', 'fixed', 'local'].includes(attach)) {
      fallback()
      continue
    }
    const w = area.right - area.left
    const h = area.bottom - area.top
    const [sx, sy = 'auto'] = splitTopLevelWhitespace(size(i))
    // Gradients have no intrinsic aspect ratio, so cover and contain both
    // resolve to the positioning area.
    const gradient = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(image)
    const fit = gradient && (sx === 'cover' || sx === 'contain')
    let tw = sx === 'auto' || fit ? w : resolveClipLengthPx(sx, w, style)
    let th = sy === 'auto' ? h : resolveClipLengthPx(sy, h, style)
    if (tw <= 0 || th <= 0) continue
    // An external image may have intrinsic dimensions/aspect ratio. Unknown
    // sizing or positioning must not move potentially opaque paint off-screen.
    if (!Number.isFinite(tw) || !Number.isFinite(th)
      || ((sx === 'auto' || sy === 'auto') && !gradient)) {
      fallback()
      continue
    }
    const mode = repeat(i)
    const [rx, ry = rx] = mode === 'repeat-x' ? ['repeat', 'no-repeat']
      : mode === 'repeat-y' ? ['no-repeat', 'repeat'] : splitTopLevelWhitespace(mode)
    if (rx === 'round') tw = w / Math.max(1, Math.round(w / tw))
    if (ry === 'round') th = h / Math.max(1, Math.round(h / th))
    const strips = disclosureImageStrips(image, tw, th, style, opacity, {
      w: paintTileLength(tw, rx, w), h: paintTileLength(th, ry, h),
    })
    if (!strips.length) continue
    const pos = resolveMaskPositionPair(position(i), w, h, tw, th, style)
    if (!pos) {
      fallback()
      continue
    }
    for (const strip of strips) {
      const rect = projectTileStrip(strip, area, bounds, tw, th, pos, rx, ry)
      if (rect) paint.push({ rect, text })
    }
  }
  return paint
}

function getDisclosureBorderAndShadowOccluders(
  node: Element,
  style: CSSStyleDeclaration,
  box: VisibleRect2D,
  clipBounds: VisibleRect2D,
  options: {
    includeInterior: boolean
    includeExterior: boolean
    fullOpaque: boolean
    pseudoStyle?: CSSStyleDeclaration
    backdrop?: boolean
    localSize?: { w: number; h: number }
    inwardOutlineOnly?: boolean
  },
): DisclosureVisualOccluder[] {
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
    return []
  }
  const effectiveOpacity = disclosurePaintOpacity(node, options.pseudoStyle, options.backdrop)
  if (effectiveOpacity <= 0.05) return []

  const linear = options.backdrop
    ? parseTransform2DMatrix(style)
    : getCumulative2DLinearTransform(node, options.pseudoStyle)
  const boxW = Math.max(0, box.right - box.left)
  const boxH = Math.max(0, box.bottom - box.top)
  let localW: number
  let localH: number
  if (options.localSize) {
    localW = options.localSize.w
    localH = options.localSize.h
  } else if (linear.kind === 'affine' && Math.abs(linear.b) < 1e-4 && Math.abs(linear.c) < 1e-4 && Math.abs(linear.a) > 1e-4 && Math.abs(linear.d) > 1e-4) {
    localW = boxW / Math.abs(linear.a)
    localH = boxH / Math.abs(linear.d)
  } else if (linear.kind === 'affine' && Math.abs(linear.a) < 1e-4 && Math.abs(linear.d) < 1e-4 && Math.abs(linear.b) > 1e-4 && Math.abs(linear.c) > 1e-4) {
    localW = boxH / Math.abs(linear.b)
    localH = boxW / Math.abs(linear.c)
  } else {
    const htmlEl = node as HTMLElement
    localW = typeof htmlEl.offsetWidth === 'number' && htmlEl.offsetWidth > 0 ? htmlEl.offsetWidth : boxW
    localH = typeof htmlEl.offsetHeight === 'number' && htmlEl.offsetHeight > 0 ? htmlEl.offsetHeight : boxH
  }

  const isSolidBorderStyle = (bs: string | undefined) => {
    const s = (bs || '').trim().toLowerCase()
    return s === 'solid' || s === 'double' || s === 'groove' || s === 'ridge' || s === 'inset' || s === 'outset'
  }
  const localInteriorRects: DisclosureVisualOccluder[] = []
  const localExteriorRects: VisibleRect2D[] = []

  const bTop = pxOrZero(style.borderTopWidth)
  const bRight = pxOrZero(style.borderRightWidth)
  const bBottom = pxOrZero(style.borderBottomWidth)
  const bLeft = pxOrZero(style.borderLeftWidth)

  // Image borders paint independently of border-style and can extend outside the hit-test box.
  const borderBox = { left: 0, top: 0, right: localW, bottom: localH }
  const textClips = new Map<VisibleRect2D, VisibleRect2D[]>()
  if (!options.inwardOutlineOnly && effectiveOpacity >= 0.2) {
    if (!options.fullOpaque) {
      const items = disclosureContentItems(style)
      if (items.length === 1 && CONTENT_IMAGE_RE.test(items[0])) {
        const area = computeElementCssBox(borderBox, style, 'content-box')
        if (area) {
          const strips = disclosureImageStrips(items[0], area.right - area.left, area.bottom - area.top, style, effectiveOpacity)
          for (const strip of strips) localInteriorRects.push({
            left: area.left + strip.left, right: area.left + strip.right,
            top: area.top + strip.top, bottom: area.top + strip.bottom,
          })
        }
      }
      let glyphs: VisibleRect2D[] | null | undefined
      for (const { rect, text } of disclosureBackgroundRects(node, style, borderBox, effectiveOpacity, box, linear, Boolean(options.pseudoStyle))) {
        if (text) {
          if (glyphs === undefined) glyphs = disclosureTextRects(node, options.pseudoStyle)
          if (glyphs?.length === 0) continue
          if (glyphs) textClips.set(rect, glyphs)
        }
        localInteriorRects.push(rect)
      }
    }
    const imageRects = getDisclosureBorderImageRects(style, localW, localH, [bTop, bRight, bBottom, bLeft], effectiveOpacity)
    localInteriorRects.push(...intersectRectListWithRect(imageRects, borderBox))
    if (options.includeExterior) {
      for (const rect of imageRects) localExteriorRects.push(...subtractRectStrips(rect, borderBox, 0))
    }
  }

  // 1. Opaque solid border strips in local coordinates (R16/R17 P1-01: supports CSS scale/rotate/flip!).
  if (!options.inwardOutlineOnly && localW > 0.5 && localH > 0.5) {
    if (
      bTop > 0.5
      && isSolidBorderStyle(style.borderTopStyle)
      && parseDisclosureOccluderAlpha(style.borderTopColor) * effectiveOpacity >= 0.2
    ) {
      localInteriorRects.push({ left: 0, top: 0, right: localW, bottom: Math.min(localH, bTop) })
    }
    if (
      bBottom > 0.5
      && isSolidBorderStyle(style.borderBottomStyle)
      && parseDisclosureOccluderAlpha(style.borderBottomColor) * effectiveOpacity >= 0.2
    ) {
      localInteriorRects.push({ left: 0, top: Math.max(0, localH - bBottom), right: localW, bottom: localH })
    }
    if (
      bLeft > 0.5
      && isSolidBorderStyle(style.borderLeftStyle)
      && parseDisclosureOccluderAlpha(style.borderLeftColor) * effectiveOpacity >= 0.2
    ) {
      localInteriorRects.push({ left: 0, top: 0, right: Math.min(localW, bLeft), bottom: localH })
    }
    if (
      bRight > 0.5
      && isSolidBorderStyle(style.borderRightStyle)
      && parseDisclosureOccluderAlpha(style.borderRightColor) * effectiveOpacity >= 0.2
    ) {
      localInteriorRects.push({ left: Math.max(0, localW - bRight), top: 0, right: localW, bottom: localH })
    }
  }

  // 2. Opaque `box-shadow` (BOTH `inset` inside padding-box AND `outset` outside border-box, R16/R17 P1-01).
  const rawShadow = (style.boxShadow || '').trim()
  if (!options.inwardOutlineOnly && rawShadow && rawShadow !== 'none') {
    const pbLeft = bLeft
    const pbRight = localW - bRight
    const pbTop = bTop
    const pbBottom = localH - bBottom

    for (const layer of splitTopLevelCsv(rawShadow)) {
      const tokens = splitTopLevelWhitespace(layer)
      const isInset = tokens.some((t) => t.toLowerCase() === 'inset')
      let colorToken: string | null = null
      const lengthPx: number[] = []
      for (const tok of tokens) {
        const low = tok.toLowerCase()
        if (low === 'inset') continue
        const pxMatch = low.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:px)?$/)
        if (pxMatch) {
          lengthPx.push(Number.parseFloat(pxMatch[1]))
        } else if (!colorToken) {
          colorToken = tok
        }
      }
      if (lengthPx.length < 2) continue
      const alpha = colorToken
        ? parseDisclosureOccluderAlpha(colorToken, style.color)
        : parseDisclosureOccluderAlpha(style.color)
      if (alpha * effectiveOpacity < 0.2) continue
      const offX = lengthPx[0]
      const offY = lengthPx[1]
      const blur = Math.max(0, lengthPx[2] ?? 0)
      const spread = lengthPx[3] ?? 0
      const solidSpread = spread - blur * 0.5

      if (isInset) {
        if (pbRight > pbLeft + 0.5 && pbBottom > pbTop + 0.5) {
          const topReach = solidSpread + offY
          if (topReach > 0.5) {
            localInteriorRects.push({ left: pbLeft, top: pbTop, right: pbRight, bottom: Math.min(pbBottom, pbTop + topReach) })
          }
          const bottomReach = solidSpread - offY
          if (bottomReach > 0.5) {
            localInteriorRects.push({ left: pbLeft, top: Math.max(pbTop, pbBottom - bottomReach), right: pbRight, bottom: pbBottom })
          }
          const leftReach = solidSpread + offX
          if (leftReach > 0.5) {
            localInteriorRects.push({ left: pbLeft, top: pbTop, right: Math.min(pbRight, pbLeft + leftReach), bottom: pbBottom })
          }
          const rightReach = solidSpread - offX
          if (rightReach > 0.5) {
            localInteriorRects.push({ left: Math.max(pbLeft, pbRight - rightReach), top: pbTop, right: pbRight, bottom: pbBottom })
          }
        }
      } else if (options.includeExterior) {
        // Outset `box-shadow`: paints in `shadowRect \ borderBox` (even for `1x1` or `0x0` elements).
        const sL = offX - solidSpread
        const sR = localW + offX + solidSpread
        const sT = offY - solidSpread
        const sB = localH + offY + solidSpread
        if (sR > sL + 0.5 && sB > sT + 0.5) {
          for (const strip of subtractRectStrips({ left: sL, top: sT, right: sR, bottom: sB }, borderBox)) {
            localExteriorRects.push(strip)
          }
        }
      }
    }
  }

  // 3. Opaque solid `outline` (R17 P1-01: paints outside `borderBox + outlineOffset`, or inward when negative offset).
  if (options.includeExterior || options.inwardOutlineOnly) {
    const outline = parseOutlineProps(style)
    const outW = outline.width
    if (
      outW > 0.5
      && isSolidBorderStyle(outline.style)
      && parseDisclosureOccluderAlpha(outline.color, style.color) * effectiveOpacity >= 0.2
    ) {
      const outOff = parsePx(style.outlineOffset) ?? 0
      if (!options.inwardOutlineOnly || outOff < -0.5) {
        const midX = localW * 0.5
        const midY = localH * 0.5
        const inL = Math.min(midX, -outOff)
        const inR = Math.max(midX, localW + outOff)
        const inT = Math.min(midY, -outOff)
        const inB = Math.max(midY, localH + outOff)
        const outer: VisibleRect2D = {
          left: inL - outW,
          top: inT - outW,
          right: inR + outW,
          bottom: inB + outW,
        }
        const inner: VisibleRect2D = { left: inL, top: inT, right: inR, bottom: inB }
        for (const strip of subtractRectStrips(outer, inner)) {
          if (options.inwardOutlineOnly) {
            const cl = Math.max(0, strip.left)
            const ct = Math.max(0, strip.top)
            const cr = Math.min(localW, strip.right)
            const cb = Math.min(localH, strip.bottom)
            if (cr > cl + 0.5 && cb > ct + 0.5) {
              localExteriorRects.push({ left: cl, top: ct, right: cr, bottom: cb })
            }
          } else {
            localExteriorRects.push(strip)
          }
        }
      }
    }
  }

  // 4. Opaque `filter: drop-shadow(...)` projecting an opaque element/border onto the disclosure region.
  if (!options.inwardOutlineOnly && options.includeExterior && style.filter && /drop-shadow/i.test(style.filter)) {
    // Include exterior image/shadow paint in the source alpha, even with a solid background.
    const sourceLocalRects = [
      ...(options.fullOpaque ? [borderBox] : localInteriorRects),
      ...localExteriorRects,
    ]
    if (sourceLocalRects.length > 0) {
      for (const dsArgs of extractAllCssFunctionArgs(style.filter, 'drop-shadow')) {
        const tokens = splitTopLevelWhitespace(dsArgs)
        let colorToken: string | null = null
        const lengthPx: number[] = []
        for (const tok of tokens) {
          const pxMatch = tok.toLowerCase().match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:px)?$/)
          if (pxMatch) lengthPx.push(Number.parseFloat(pxMatch[1]))
          else if (!colorToken) colorToken = tok
        }
        if (lengthPx.length < 2) continue
        const alpha = colorToken
          ? parseDisclosureOccluderAlpha(colorToken)
          : parseDisclosureOccluderAlpha(style.color)
        if (alpha * effectiveOpacity < 0.2) continue
        const offX = lengthPx[0]
        const offY = lengthPx[1]
        const blur = Math.max(0, lengthPx[2] ?? 0)
        const shrink = blur * 0.5
        for (const src of sourceLocalRects) {
          const sl = src.left + offX + shrink
          const sr = src.right + offX - shrink
          const st = src.top + offY + shrink
          const sb = src.bottom + offY - shrink
          if (sr > sl + 0.5 && sb > st + 0.5) {
            localExteriorRects.push({ left: sl, top: st, right: sr, bottom: sb })
          }
        }
      }
    }
  }

  const targetLocalRects: DisclosureVisualOccluder[] = []
  if (options.includeInterior) {
    for (const r of localInteriorRects) targetLocalRects.push(r)
  }
  if (options.includeExterior || options.inwardOutlineOnly) {
    for (const r of localExteriorRects) targetLocalRects.push(r)
  }
  if (targetLocalRects.length === 0) return []

  const results: DisclosureVisualOccluder[] = []
  if (linear.kind === 'unverified') {
    // Conservative fallback for non-affine 3D/perspective transforms when opaque borders/shadows/outlines exist (R17 P1-01).
    const scaleEst = Math.max(
      1,
      localW > 0.5 ? boxW / localW : 1,
      localH > 0.5 ? boxH / localH : 1,
    )
    if (options.includeInterior && localInteriorRects.length > 0 && boxW > 0.5 && boxH > 0.5) {
      const ol = Math.max(box.left, clipBounds.left)
      const or = Math.min(box.right, clipBounds.right)
      const ot = Math.max(box.top, clipBounds.top)
      const ob = Math.min(box.bottom, clipBounds.bottom)
      if (or > ol + 0.01 && ob > ot + 0.01) {
        results.push({ left: ol, top: ot, right: or, bottom: ob })
      }
    }
    if ((options.includeExterior || options.inwardOutlineOnly) && localExteriorRects.length > 0) {
      let minL = 0
      let minT = 0
      let maxR = localW
      let maxB = localH
      for (const r of localExteriorRects) {
        if (r.left < minL) minL = r.left
        if (r.top < minT) minT = r.top
        if (r.right > maxR) maxR = r.right
        if (r.bottom > maxB) maxB = r.bottom
      }
      const ol = Math.max(box.left + minL * scaleEst, clipBounds.left)
      const ot = Math.max(box.top + minT * scaleEst, clipBounds.top)
      const or = Math.min(box.right + (maxR - localW) * scaleEst, clipBounds.right)
      const ob = Math.min(box.bottom + (maxB - localH) * scaleEst, clipBounds.bottom)
      if (or > ol + 0.01 && ob > ot + 0.01) {
        results.push({ left: ol, top: ot, right: or, bottom: ob })
      }
    }
    return results
  }

  for (const lr of targetLocalRects) {
    const projected = projectLocalRectToDisclosureOccluder(lr, localW, localH, box, linear, clipBounds)
    if (!projected) continue
    const glyphs = textClips.get(lr)
    if (glyphs) {
      for (const r of intersectRectListWithRect(glyphs, projected)) results.push({ ...projected, ...r })
    } else results.push(projected)
  }
  return results
}

function getReceiptOccluders(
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

// Clip actual paint, not the element box. Without an explicit clip, exterior paint
// (outsets, shadows, outlines) must survive even when the element itself is offscreen.
function clipDisclosurePaint(
  host: Element,
  candidates: DisclosureVisualOccluder[],
  pseudoStyle?: CSSStyleDeclaration,
  pseudoBox?: VisibleRect2D,
  backdrop = false,
): DisclosureVisualOccluder[] {
  let result = candidates
  const apply = (node: Element, style: CSSStyleDeclaration, box?: VisibleRect2D) => {
    if (style.display === 'contents') return
    const hasClip = (style.clipPath && style.clipPath !== 'none') || (style.clip && style.clip !== 'auto')
    const mask = style.maskImage || style.getPropertyValue?.('-webkit-mask-image')
    if (!hasClip && (!mask || mask === 'none')) return
    const rect = box
      ? new DOMRect(box.left, box.top, box.right - box.left, box.bottom - box.top)
      : node.getBoundingClientRect()
    const clip = getDisclosureClipPathRect(node as HTMLElement, style, rect)
    if (clip === 'collapsed') {
      result = []
      return
    }
    const constrain = (regions: DisclosureVisualOccluder[]) => {
      result = result.flatMap((paint) => regions.flatMap((region) => {
        const [intersection] = intersectRectListWithRect([region], paint)
        if (!intersection) return []
        const withinMask = region.containsPoint
        if (!withinMask) return [{ ...paint, ...intersection }]
        return [{
          ...intersection,
          periodX: Math.max(paint.periodX ?? 0, region.periodX ?? 0),
          periodY: Math.max(paint.periodY ?? 0, region.periodY ?? 0),
          containsPoint: (x: number, y: number) => withinMask(pixelCenter(x), pixelCenter(y)) && (!paint.containsPoint || paint.containsPoint(x, y)),
        }]
      }))
    }
    // The bounding rectangle is an upper bound even for circles, ellipses and polygons.
    if (clip && clip !== 'unverified') constrain([clip.rect])
    if (mask && mask !== 'none') {
      const masked = getDisclosureMaskVisibleRects(node as HTMLElement, style, rect)
      if (masked === 'invisible') result = []
      else if (Array.isArray(masked)) constrain(masked)
    }
  }
  if (pseudoStyle) apply(host, pseudoStyle, pseudoBox)
  if (!backdrop) {
    for (let cur: Element | null = host; cur && result.length; cur = visibilityParent(cur, true)) {
      apply(cur, window.getComputedStyle(cur))
    }
  }
  return result
}

function getPointerNoneVisualOccluders(
  target: HTMLElement,
  ixLeft: number,
  ixTop: number,
  ixRight: number,
  ixBottom: number,
  includePseudoElements = false,
): DisclosureVisualOccluder[] {
  if (typeof document === 'undefined' || !document.body) return []
  if (!includePseudoElements) return getReceiptOccluders(target, ixLeft, ixTop, ixRight, ixBottom)
  const occluders: DisclosureVisualOccluder[] = []
  const checkPseudos = supportsPseudoComputedStyle()
  let targetChain: Element[] | null = null

  const overlapsTargetRegion = (cand: DisclosureVisualOccluder) =>
    cand.right > ixLeft && cand.left < ixRight && cand.bottom > ixTop && cand.top < ixBottom

  // Shared disclosure-only pseudo-element occluder collector (R12 P1-03, R16 P1-02, R17 P1-01):
  // invoked identically for BOTH `document.documentElement` (`html::before`/`html::after`) AND every
  // DOM element in the tree, supporting opaque fill, borders, inset/outset shadows, outlines, drop-shadows,
  // and CSS transforms. Merchant read-receipt `getElement2DVisibilityState` keeps `checkPseudos = false`.
  const collectPseudoElementOccluders = (host: Element) => {
    for (const pseudo of ['::before', '::after', '::backdrop'] as const) {
      const backdrop = pseudo === '::backdrop'
      if (backdrop && (!isActiveTopLayer(host) || disclosureContains(host, target))) continue
      const pStyle = window.getComputedStyle(host, pseudo)
      if (!pStyle || pStyle.display === 'contents' || (!backdrop && !hasGeneratedPseudoContent(pStyle))) continue
      const hasOverflowPaint = hasOverflowingVisualPaint(pStyle)
      const geom = getPseudoElementGeometry(host, pStyle, hasOverflowPaint, backdrop)
      if (!geom) continue
      const fullOpaque = hasDisclosureBoxPaint(host, pStyle, true, backdrop)
      const candidates: DisclosureVisualOccluder[] = []
      if (fullOpaque) {
        if (geom.unverifiedTransform && overlapsTargetRegion(geom.clipBounds)) {
          candidates.push(geom.clipBounds)
        } else if (geom.clippedBox && overlapsTargetRegion(geom.clippedBox)) {
          candidates.push(geom.clippedBox)
        }
      }
      if (!fullOpaque || hasOverflowPaint) {
        const extra = getDisclosureBorderAndShadowOccluders(host, pStyle, geom.box, geom.clipBounds, {
          includeInterior: !fullOpaque,
          includeExterior: hasOverflowPaint,
          fullOpaque,
          pseudoStyle: pStyle,
          backdrop,
          localSize: { w: geom.localW, h: geom.localH },
        })
        for (const cand of extra) {
          if (overlapsTargetRegion(cand)) candidates.push(cand)
        }
      }
      if (candidates.length === 0) continue
      if (!targetChain) targetChain = getStackingChain(target, true)
      if (backdrop || isPseudoPaintedAbove(host, pseudo, pStyle, target, targetChain)) {
        occluders.push(...clipDisclosurePaint(host, candidates, pStyle, geom.box, backdrop))
      }
    }
  }

  const visit = (node: Element, insideTarget = false) => {
    if (SKIP_OCCLUSION_SUBTREE_TAGS.has(node.tagName.toUpperCase())) return

    const isTarget = node === target

    const style = window.getComputedStyle(node)
    // Author CSS can override the UA display:none rule for a hidden overlay.
    // Only prune its subtree if the computed display actually suppresses layout.
    if (style.display === 'none') return

    const isAncestorOfTarget = !isTarget && !insideTarget && disclosureContains(node, target)

    const hasBox = style.display !== 'contents'
    if (hasBox && !isTarget && !insideTarget && !isAncestorOfTarget) {
      const r = node.getBoundingClientRect()
      const hasPositiveBox = r.width > 0 && r.height > 0
      const boxOverlaps =
        hasPositiveBox
        && r.right > ixLeft
        && r.left < ixRight
        && r.bottom > ixTop
        && r.top < ixBottom

      // Disclosure-only path (R16/R17 P1-01):
      // - `pointer-events: none` nodes: check full opaque box, transformed borders, inset/outset shadows, outlines, drop-shadows.
      // - `pointer-events: auto` nodes: `elementsFromPoint` hits interior border-box, but NEVER hits outset `box-shadow`,
      //   `outline`, or `filter: drop-shadow(...)`, so check exterior-only paint when `hasOverflowingVisualPaint(style)`.
      const isPointerNone = style.pointerEvents === 'none'
      const hasOverflowPaint = hasOverflowingVisualPaint(style)
      if ((isPointerNone && (boxOverlaps || hasOverflowPaint)) || (!isPointerNone && hasOverflowPaint)) {
        const clipped = getClipped2DVisibleBounds(node, undefined, true)
        if (clipped) {
          const fullOpaque = hasPositiveBox && hasDisclosureBoxPaint(node, style)
          const candidates: DisclosureVisualOccluder[] = []
          if (isPointerNone && fullOpaque && boxOverlaps) {
            const ol = Math.max(r.left, clipped.left)
            const or = Math.min(r.right, clipped.right)
            const ot = Math.max(r.top, clipped.top)
            const ob = Math.min(r.bottom, clipped.bottom)
            if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
              candidates.push({ left: ol, top: ot, right: or, bottom: ob })
            }
          }
          const extra = getDisclosureBorderAndShadowOccluders(
            node,
            style,
            { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
            clipped,
            {
              includeInterior: isPointerNone && !fullOpaque && boxOverlaps,
              includeExterior: hasOverflowPaint,
              fullOpaque,
            },
          )
          for (const cand of extra) {
            if (overlapsTargetRegion(cand)) candidates.push(cand)
          }
          if (candidates.length > 0) {
            if (!targetChain) targetChain = getStackingChain(target, true)
            if (isPaintedAbove(node, target, targetChain, true)) {
              occluders.push(...clipDisclosurePaint(node, candidates))
            }
          }
        }
      }
    } else if (hasBox && isAncestorOfTarget) {
      // Inward-pulled negative `outline-offset` on an ancestor paints over non-stacking descendants per CSS 2.2 Appendix E.
      const ancOutline = parseOutlineProps(style)
      if (
        ancOutline.style
        && ancOutline.style !== 'none'
        && ancOutline.width > 0.5
        && (parsePx(style.outlineOffset) ?? 0) < -0.5
      ) {
        const r = node.getBoundingClientRect()
        const clipped = getClipped2DVisibleBounds(node, undefined, true)
        if (clipped && r.width > 0 && r.height > 0) {
          const extra = getDisclosureBorderAndShadowOccluders(
            node,
            style,
            { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
            clipped,
            { includeInterior: false, includeExterior: false, fullOpaque: false, inwardOutlineOnly: true },
          )
          for (const cand of extra) {
            if (overlapsTargetRegion(cand)) occluders.push(...clipDisclosurePaint(node, [cand]))
          }
        }
      }
    } else if (hasBox && insideTarget) {
      // R5/R16/R17 P1-01 (disclosure-only): detect a positioned opaque solid descendant inside `target`
      // (including transformed borders, inset/outset box-shadow, outline, and drop-shadow overlays)
      // that paints over the disclosure text while leaving legitimate static icons/text untouched.
      const pos = style.position || 'static'
      const isOverlayPositioned =
        pos === 'fixed'
        || pos === 'absolute'
        || (style.pointerEvents === 'none' && (pos !== 'static' || Boolean(style.transform && style.transform !== 'none')))
      if (isOverlayPositioned && isDescendantPaintedAboveTargetContent(node, target)) {
        const r = node.getBoundingClientRect()
        const hasPositiveBox = r.width > 0 && r.height > 0
        const boxOverlaps =
          hasPositiveBox
          && r.right > ixLeft
          && r.left < ixRight
          && r.bottom > ixTop
          && r.top < ixBottom
        const hasOverflowPaint = hasOverflowingVisualPaint(style)
        if (boxOverlaps || hasOverflowPaint) {
          const clipped = getClipped2DVisibleBounds(node, undefined, true)
          if (clipped) {
            const fullOpaque = hasPositiveBox && hasDisclosureBoxPaint(node, style)
            if (fullOpaque && boxOverlaps) {
              const ol = Math.max(r.left, clipped.left)
              const or = Math.min(r.right, clipped.right)
              const ot = Math.max(r.top, clipped.top)
              const ob = Math.min(r.bottom, clipped.bottom)
              if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
                occluders.push(...clipDisclosurePaint(node, [{ left: ol, top: ot, right: or, bottom: ob }]))
              }
            }
            const extra = getDisclosureBorderAndShadowOccluders(
              node,
              style,
              { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
              clipped,
              {
                includeInterior: !fullOpaque && boxOverlaps,
                includeExterior: hasOverflowPaint,
                fullOpaque,
              },
            )
            for (const cand of extra) {
              if (overlapsTargetRegion(cand)) occluders.push(...clipDisclosurePaint(node, [cand]))
            }
          }
        }
      }
    }

    if (checkPseudos) {
      collectPseudoElementOccluders(node)
    }

    const childInsideTarget = insideTarget || isTarget
    if (node.shadowRoot) {
      for (const child of node.shadowRoot.children) visit(child, childInsideTarget)
    }
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      visit(child, childInsideTarget)
    }
  }

  if (checkPseudos && document.documentElement) {
    collectPseudoElementOccluders(document.documentElement)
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
