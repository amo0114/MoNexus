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
    } else if (ch === ',' && depth === 0) {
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
    cur = cur.parentElement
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
  if (!(clipMax > clipMin + 0.5)) return null
  const clipped: Array<[number, number]> = []
  for (const [start, end] of raw) {
    const l = Math.max(clipMin, start)
    const r = Math.min(clipMax, end)
    if (r > l + 0.5) clipped.push([l, r])
  }
  if (clipped.length === 0) return null
  clipped.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = [clipped[0]]
  for (let i = 1; i < clipped.length; i += 1) {
    const prev = merged[merged.length - 1]
    const cur = clipped[i]
    // Merge ONLY overlapping or touching intervals — NEVER bridge transparent gaps (R14 P1-02).
    if (cur[0] <= prev[1] + 0.5) {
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
  return Boolean(normalized && normalized.length === 1 && normalized[0][0] <= 0.5 && normalized[0][1] >= tileLen - 0.5)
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
  if (!(tileLen > 0.5) || !(originLen > 0.5) || !(clipMax > clipMin + 0.5) || localIntervals.length === 0) {
    return null
  }
  const out: Array<[number, number]> = []

  // CSS spec: `space` with fewer than 2 fitting tiles places a single tile at `mask-position` (same as `no-repeat`).
  const effectiveRep = rep === 'space' && tileLen * 2 > originLen + 0.01 ? 'no-repeat' : rep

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
      return coversFullTile(localIntervals, tileLen) && gap <= 0.5
        ? normalizeDisjointIntervals([[0, originLen]], clipMin, clipMax)
        : null
    }
    for (let k = 0; k < count; k += 1) {
      const offset = k * (tileLen + gap)
      for (const [a, b] of localIntervals) out.push([offset + a, offset + b])
    }
    return normalizeDisjointIntervals(out, clipMin, clipMax)
  }

  if (effectiveRep === 'round') {
    // R15/R16 P1-01: `tileLen` is ALREADY the final rounded tile length (`effTileW`/`effTileH`) on which
    // gradient color stops (including absolute `px` stops!) were resolved; tile periodically from `pos`
    // WITHOUT re-scaling `localIntervals`.
    const kStart = Math.floor((clipMin - pos) / tileLen) - 1
    const kEnd = Math.ceil((clipMax - pos) / tileLen) + 1
    if (kEnd - kStart > MAX_MASK_VISIBLE_RECTS) {
      return coversFullTile(localIntervals, tileLen) ? [[clipMin, clipMax]] : null
    }
    for (let k = kStart; k <= kEnd; k += 1) {
      const offset = pos + k * tileLen
      for (const [a, b] of localIntervals) out.push([offset + a, offset + b])
    }
    return normalizeDisjointIntervals(out, clipMin, clipMax)
  }

  if (effectiveRep === 'repeat') {
    const kStart = Math.floor((clipMin - pos) / tileLen) - 1
    const kEnd = Math.ceil((clipMax - pos) / tileLen) + 1
    if (kEnd - kStart > MAX_MASK_VISIBLE_RECTS) {
      return coversFullTile(localIntervals, tileLen) ? [[clipMin, clipMax]] : null
    }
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

type DisclosureMaskResult = VisibleRect2D[] | 'unmasked' | 'invisible'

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

  if (hasNonTranslationTransformInChain(node)) return 'invisible'

  const rawMaskOrigin = (
    style.maskOrigin
    || (style as unknown as { webkitMaskOrigin?: string }).webkitMaskOrigin
    || style.getPropertyValue?.('mask-origin')
    || style.getPropertyValue?.('-webkit-mask-origin')
    || ''
  ).trim().toLowerCase()
  const maskOrigins = rawMaskOrigin ? splitTopLevelCsv(rawMaskOrigin) : []
  if (maskOrigins.some((o) => !/^(?:border-box|padding-box|content-box)$/.test(o))) {
    return 'invisible'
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
    return 'invisible'
  }

  const layers = splitTopLevelCsv(rawMask)
  if (layers.length === 0) return 'invisible'

  const rawComposite = (
    style.maskComposite
    || (style as unknown as { webkitMaskComposite?: string }).webkitMaskComposite
    || style.getPropertyValue?.('mask-composite')
    || style.getPropertyValue?.('-webkit-mask-composite')
    || ''
  ).trim().toLowerCase()
  if (layers.length > 1 && rawComposite) {
    const comps = splitTopLevelCsv(rawComposite)
    if (comps.some((c) => c !== 'add' && c !== 'source-over')) return 'invisible'
  }

  const rawMaskMode = (
    style.maskMode
    || style.getPropertyValue?.('mask-mode')
    || ''
  ).trim().toLowerCase()
  const maskModes = rawMaskMode ? splitTopLevelCsv(rawMaskMode) : []

  const rawMaskSize = (
    style.maskSize
    || (style as unknown as { webkitMaskSize?: string }).webkitMaskSize
    || style.getPropertyValue?.('mask-size')
    || style.getPropertyValue?.('-webkit-mask-size')
    || ''
  ).trim()
  const maskSizes = rawMaskSize ? splitTopLevelCsv(rawMaskSize) : []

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

  const rect = node.getBoundingClientRect()
  const hasBox = rect.width > 0 && rect.height > 0
  const borderBox: VisibleRect2D = hasBox
    ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    : { left: 0, top: 0, right: 100, bottom: 100 }

  const visibleRects: VisibleRect2D[] = []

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
    const sizeRaw = (maskSizes[idx] ?? maskSizes[0] ?? 'auto').trim().toLowerCase()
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
    if (Number.isNaN(tileW) || Number.isNaN(tileH) || tileW <= 0.5 || tileH <= 0.5) continue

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

    // Parse linear-gradient direction and exact color stops against the FINAL concrete tile size
    // `(effTileW, effTileH)` so `mask-repeat: round` never rescales absolute `px` stops (R16 P1-01).
    const args = splitTopLevelCsv(gradInner)
    if (args.length < 2) continue
    const dirParsed = parseLinearGradientDirection(args[0], effTileW, effTileH)
    if (!dirParsed) continue
    const stopArgs = dirParsed.consumed ? args.slice(1) : args
    if (stopArgs.length < 2) continue
    const gradLen = dirParsed.direction.gradLen
    if (!(gradLen > 0.5)) continue

    const stops: Array<{ vis: number; pos: number | null }> = []
    let stopsValid = true
    for (const stopArg of stopArgs) {
      const tokens = splitTopLevelWhitespace(stopArg.trim())
      if (tokens.length === 0 || tokens.length > 3) {
        stopsValid = false
        break
      }
      const vis = parseMaskStopVisibility(tokens[0], luminanceMode)
      if (vis === null) {
        stopsValid = false
        break
      }
      if (tokens.length === 1) {
        stops.push({ vis, pos: null })
      } else {
        for (let k = 1; k < tokens.length; k += 1) {
          const px = resolveClipLengthPx(tokens[k], gradLen, style)
          if (Number.isNaN(px)) {
            stopsValid = false
            break
          }
          stops.push({ vis, pos: px / gradLen })
        }
        if (!stopsValid) break
      }
    }
    if (!stopsValid || stops.length < 2) continue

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

    // Collect intervals in [0, 1] along the gradient line where visibility > 0.01.
    const visIntervals: Array<[number, number]> = []
    const firstPos = stops[0].pos as number
    if (stops[0].vis > 0.01 && firstPos > 0) {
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
      if (vA > 0.01 && vB > 0.01) {
        visIntervals.push([segA, segB])
      } else if (vA > 0.01 && vB <= 0.01) {
        const tCross = (vA - 0.01) / (vA - vB)
        visIntervals.push([segA, segA + tCross * (segB - segA)])
      } else if (vA <= 0.01 && vB > 0.01) {
        const tCross = (0.01 - vA) / (vB - vA)
        visIntervals.push([segA + tCross * (segB - segA), segB])
      }
    }
    const lastStop = stops[stops.length - 1]
    const lastPos = lastStop.pos as number
    if (lastStop.vis > 0.01 && lastPos < 1) {
      visIntervals.push([Math.max(0, lastPos), 1])
    }

    const minSpanPx = hasBox ? 1 : 0.01 * gradLen
    const meaningfulIntervals = visIntervals.filter(([a, b]) => (b - a) * gradLen >= minSpanPx)
    if (meaningfulIntervals.length === 0) continue

    let xIntervals: Array<[number, number]> | null
    let yIntervals: Array<[number, number]> | null

    if (dirParsed.direction.kind === 'diagonal') {
      // Only accept diagonal gradient masks when EVERY stop is visibly opaque (entire tile opaque).
      if (!stops.every((s) => s.vis > 0.01)) continue
      xIntervals = projectAxisTileIntervals([[0, effTileW]], effTileW, originW, clipMinX, clipMaxX, posPair.x, repX)
      yIntervals = projectAxisTileIntervals([[0, effTileH]], effTileH, originH, clipMinY, clipMaxY, posPair.y, repY)
    } else if (dirParsed.direction.kind === 'x') {
      const localX: Array<[number, number]> = meaningfulIntervals.map(([a, b]) =>
        dirParsed.direction.kind === 'x' && dirParsed.direction.dir === 1
          ? [a * effTileW, b * effTileW]
          : [(1 - b) * effTileW, (1 - a) * effTileW],
      )
      xIntervals = projectAxisTileIntervals(localX, effTileW, originW, clipMinX, clipMaxX, posPair.x, repX)
      yIntervals = projectAxisTileIntervals([[0, effTileH]], effTileH, originH, clipMinY, clipMaxY, posPair.y, repY)
    } else {
      const localY: Array<[number, number]> = meaningfulIntervals.map(([a, b]) =>
        dirParsed.direction.kind === 'y' && dirParsed.direction.dir === 1
          ? [a * effTileH, b * effTileH]
          : [(1 - b) * effTileH, (1 - a) * effTileH],
      )
      xIntervals = projectAxisTileIntervals([[0, effTileW]], effTileW, originW, clipMinX, clipMaxX, posPair.x, repX)
      yIntervals = projectAxisTileIntervals(localY, effTileH, originH, clipMinY, clipMaxY, posPair.y, repY)
    }

    if (!xIntervals || !yIntervals) continue
    for (const [x0, x1] of xIntervals) {
      for (const [y0, y1] of yIntervals) {
        if (visibleRects.length >= MAX_MASK_VISIBLE_RECTS) return 'invisible'
        visibleRects.push({
          left: originBox.left + x0,
          top: originBox.top + y0,
          right: originBox.left + x1,
          bottom: originBox.top + y1,
        })
      }
    }
  }

  return visibleRects.length > 0 ? visibleRects : 'invisible'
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
): DisclosureClipPathResult {
  const rawClipPath = (
    style.clipPath
    || (style as unknown as { webkitClipPath?: string }).webkitClipPath
    || style.getPropertyValue?.('clip-path')
    || style.getPropertyValue?.('-webkit-clip-path')
    || ''
  ).trim().toLowerCase()

  const rect = node.getBoundingClientRect()
  const hasBox = rect.width > 0 && rect.height > 0

  if (rawClipPath && rawClipPath !== 'none') {
    const transformedChain = hasNonTranslationTransformInChain(node)
    const hasCustomRefBox = /\b(?:content-box|padding-box|margin-box|fill-box|stroke-box|view-box)\b/.test(rawClipPath)
    // R13 P1-01: `clip-path` is evaluated in the element's pre-transform local coordinate space (`offsetWidth`/`offsetHeight`),
    // NOT post-transform `getBoundingClientRect()`. Under any non-translation transform (e.g. `scaleX(2)`, `rotate`, `skew`,
    // `matrix3d`, `zoom` on self or ancestor), detect local collapse when possible and NEVER mark a viewport box `exact: true`.
    if (transformedChain) {
      const localW = node.offsetWidth
      const localH = node.offsetHeight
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
        const effTop = Math.max(0, topPx)
        const effBottom = Math.max(0, bottomPx)
        const effLeft = Math.max(0, leftPx)
        const effRight = Math.max(0, rightPx)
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
          const left = Math.max(rect.left, rect.left + x)
          const top = Math.max(rect.top, rect.top + y)
          const right = Math.min(rect.right, rect.left + x + w)
          const bottom = Math.min(rect.bottom, rect.top + y + h)
          if (w <= 0.01 || h <= 0.01 || right <= left + 0.01 || bottom <= top + 0.01) return 'collapsed'
          return { rect: { left, top, right, bottom }, exact: !hasRound }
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
          const cl = Math.max(rect.left, rect.left + left)
          const ct = Math.max(rect.top, rect.top + top)
          const cr = Math.min(rect.right, rect.left + right)
          const cb = Math.min(rect.bottom, rect.top + bottom)
          if (cb <= ct + 0.01 || cr <= cl + 0.01) return 'collapsed'
          return { rect: { left: cl, top: ct, right: cr, bottom: cb }, exact: !hasRound }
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
          const cl = Math.max(rect.left, rect.left + cx - r)
          const ct = Math.max(rect.top, rect.top + cy - r)
          const cr = Math.min(rect.right, rect.left + cx + r)
          const cb = Math.min(rect.bottom, rect.top + cy + r)
          if (cr <= cl + 0.01 || cb <= ct + 0.01) return 'collapsed'
          return { rect: { left: cl, top: ct, right: cr, bottom: cb }, exact: false }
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
          const cl = Math.max(rect.left, rect.left + cx - rx)
          const ct = Math.max(rect.top, rect.top + cy - ry)
          const cr = Math.min(rect.right, rect.left + cx + rx)
          const cb = Math.min(rect.bottom, rect.top + cy + ry)
          if (cr <= cl + 0.01 || cb <= ct + 0.01) return 'collapsed'
          return { rect: { left: cl, top: ct, right: cr, bottom: cb }, exact: false }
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
          const cl = Math.max(rect.left, rect.left + minX)
          const ct = Math.max(rect.top, rect.top + minY)
          const cr = Math.min(rect.right, rect.left + maxX)
          const cb = Math.min(rect.bottom, rect.top + maxY)
          if (cr <= cl + 0.01 || cb <= ct + 0.01) return 'collapsed'
          return { rect: { left: cl, top: ct, right: cr, bottom: cb }, exact: false }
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
      const localW = node.offsetWidth
      const localH = node.offsetHeight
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
  const re = /(opacity|contrast)\(\s*([0-9.]+)(%?)\s*\)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(rawFilter)) !== null) {
    const rawNum = Number.parseFloat(match[2])
    if (!Number.isNaN(rawNum)) {
      const val = match[3] === '%' ? rawNum / 100 : rawNum
      factor *= Math.max(0, Math.min(1, val))
      if (factor <= 0.01) return 0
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
    cur = cur.parentElement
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
  let cur: HTMLElement | null = node.parentElement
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
    cur = cur.parentElement
  }
  return right > left && bottom > top
}

/**
 * Computes the EXACT list of disjoint 2D visible rectangles of a disclosure node in real browser layout
 * by intersecting its own layout rect with:
 * - `viewportBounds` (full 2D visualViewport + outer overflow/paint-clipping ancestors),
 * - `getClipped2DVisibleBounds(node)` (every internal & external overflow/paint-clipping ancestor),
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

  const nodeClippedBounds = getClipped2DVisibleBounds(node)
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
    cur = cur.parentElement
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
  ]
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
  if (!isElementCssVisible(el)) return false
  if (typeof window === 'undefined' || !el) return true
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

  const bounds = getClipped2DVisibleBounds(el)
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
  let sampleEntries: Array<{ x: number; y: number; target: HTMLElement | null }>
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
    const visibleTargetBoxes: Array<{ target: HTMLElement; rect: VisibleRect2D }> = []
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
            visibleTargetBoxes.push({ target, rect: cl })
          }
        }
      } else {
        for (const eff of effRects) {
          visibleTargetBoxes.push({ target, rect: eff })
        }
      }
    }
    if (visibleTargetBoxes.length === 0) return false
    sampleEntries = visibleTargetBoxes.flatMap(({ target, rect: r }) =>
      getDisclosureSamplePointsForRect(r).map(([x, y]) => ({ x, y, target })),
    )
    occluderRegion = {
      left: Math.min(...visibleTargetBoxes.map((entry) => entry.rect.left)),
      top: Math.min(...visibleTargetBoxes.map((entry) => entry.rect.top)),
      right: Math.max(...visibleTargetBoxes.map((entry) => entry.rect.right)),
      bottom: Math.max(...visibleTargetBoxes.map((entry) => entry.rect.bottom)),
    }
  } else {
    sampleEntries = getDisclosureSamplePointsForRect(occluderRegion).map(([x, y]) => ({
      x,
      y,
      target: null,
    }))
  }

  const hasElementsFromPoint =
    typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
  const hasElementFromPoint =
    typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'

  let pointerNoneOccluders: Array<{ left: number; top: number; right: number; bottom: number }> | null = null
  let bannerStackChain: Element[] | null = null
  const hostPointerNone = window.getComputedStyle(el).pointerEvents === 'none'

  const pointIsUnoccluded = (x: number, y: number, target: HTMLElement | null): boolean => {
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
        if (!bannerStackChain) bannerStackChain = getStackingChain(el)
        return !isPaintedAbove(top, el, bannerStackChain)
      }
      return false
    }
    if (hasElementsFromPoint) {
      if (!matchesExpectedHit(document.elementsFromPoint(x, y)[0])) return false
    } else if (hasElementFromPoint) {
      if (!matchesExpectedHit(document.elementFromPoint(x, y))) return false
    }
    if (pointerNoneOccluders === null) {
      pointerNoneOccluders = getPointerNoneVisualOccluders(
        el,
        occluderRegion.left,
        occluderRegion.top,
        occluderRegion.right,
        occluderRegion.bottom,
        true,
      )
    }
    return !pointerNoneOccluders.some(
      (occ) => x >= occ.left && x <= occ.right && y >= occ.top && y <= occ.bottom,
    )
  }

  return sampleEntries.some(({ x, y, target }) => pointIsUnoccluded(x, y, target))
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

function isPseudoVisuallyOpaque(host: Element, pseudoStyle: CSSStyleDeclaration): boolean {
  if (
    pseudoStyle.display === 'none'
    || pseudoStyle.visibility === 'hidden'
    || pseudoStyle.visibility === 'collapse'
  ) {
    return false
  }
  const effectiveOpacity = getEffectiveOpacity(host) * parseSingleOpacity(pseudoStyle.opacity)
  if (effectiveOpacity <= 0.05) return false

  const bgAlpha = parseColorAlpha(pseudoStyle.backgroundColor)
  if (bgAlpha * effectiveOpacity >= 0.2) return true
  if (pseudoStyle.backgroundImage && pseudoStyle.backgroundImage !== 'none' && effectiveOpacity >= 0.2) {
    return true
  }
  if (pseudoStyle.backdropFilter && pseudoStyle.backdropFilter !== 'none') return true
  return false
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

function applyCssTransformToRect(rect: VisibleRect2D, style: CSSStyleDeclaration): VisibleRect2D | null {
  const transform = style.transform
  if (!transform || transform === 'none') return rect
  let a = 1
  let b = 0
  let c = 0
  let d = 1
  let tx = 0
  let ty = 0
  const m2d = transform.match(/^matrix\(([^)]+)\)$/)
  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/)
  if (m2d) {
    const nums = m2d[1].split(',').map((s) => Number.parseFloat(s.trim()))
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      ;[a, b, c, d, tx, ty] = nums
    } else {
      return rect
    }
  } else if (m3d) {
    const nums = m3d[1].split(',').map((s) => Number.parseFloat(s.trim()))
    if (nums.length === 16 && nums.every(Number.isFinite)) {
      a = nums[0]
      b = nums[1]
      c = nums[4]
      d = nums[5]
      tx = nums[12]
      ty = nums[13]
    } else {
      return rect
    }
  } else {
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
  if (maxX <= minX || maxY <= minY) return null
  return { left: minX, top: minY, right: maxX, bottom: maxY }
}

function findPseudoContainingBlock(host: Element, pos: string): Element | null {
  let cur: Element | null = host
  if (pos === 'fixed') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (establishesFixedContainingBlock(window.getComputedStyle(cur))) return cur
      cur = cur.parentElement
    }
    return null
  }
  if (pos === 'absolute') {
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const s = window.getComputedStyle(cur)
      if (s.position !== 'static' || establishesFixedContainingBlock(s)) return cur
      cur = cur.parentElement
    }
    return null
  }
  return host
}

function getPseudoElementClippedRect(host: Element, pStyle: CSSStyleDeclaration): VisibleRect2D | null {
  const pos = pStyle.position || 'static'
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

  const hostRect = host.getBoundingClientRect()
  let boxLeft: number
  let boxRight: number
  let boxTop: number
  let boxBottom: number
  let cbEl: Element | null = null

  if (pos === 'fixed' || pos === 'absolute') {
    cbEl = findPseudoContainingBlock(host, pos)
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
      cb = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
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
    cbEl = host
  }

  if (boxRight <= boxLeft || boxBottom <= boxTop) return null
  const transformed = applyCssTransformToRect(
    { left: boxLeft, top: boxTop, right: boxRight, bottom: boxBottom },
    pStyle,
  )
  if (!transformed) return null

  const clipBounds =
    pos === 'fixed' && !cbEl
      ? getViewportBoundsRect()
      : cbEl
        ? getClipped2DVisibleBounds(cbEl)
        : getViewportBoundsRect()
  if (!clipBounds) return null

  let clipped: VisibleRect2D | null = {
    left: Math.max(transformed.left, clipBounds.left),
    top: Math.max(transformed.top, clipBounds.top),
    right: Math.min(transformed.right, clipBounds.right),
    bottom: Math.min(transformed.bottom, clipBounds.bottom),
  }
  if (clipped.right <= clipped.left || clipped.bottom <= clipped.top) return null
  if (cbEl) {
    clipped = clipRectByElementOverflow(clipped, cbEl)
  }
  return clipped
}

function getPseudoLayerRank(
  host: Element,
  pStyle: CSSStyleDeclaration,
): { layer: number; z: number } {
  const pos = pStyle.position || 'static'
  const isPositioned = pos !== 'static'
  const hostDisplay = window.getComputedStyle(host).display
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
    || (pStyle.transform && pStyle.transform !== 'none')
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
  const pseudoRank = getPseudoLayerRank(host, pStyle)
  if (host === target) {
    if (pseudoRank.layer === 0) return false
    return pseudoRank.layer >= 2 || pseudo === '::after'
  }
  if (target.contains(host)) {
    // R3 P1-02: pseudo-element generated by a descendant of `target` (e.g. `cs-ai-disclosure-notice::before`
    // with `position: fixed; inset: 0; background: white; pointer-events: none`).
    if (pseudoRank.layer === 0) return false
    // If any ancestor between `host` and `target` creates a stacking context with negative z-index, it sits behind target's text.
    let cur: Element | null = host
    while (cur && cur !== target) {
      const curStyle = window.getComputedStyle(cur)
      if (createsStackingContext(cur, curStyle)) {
        const curZ = Number.parseInt(curStyle.zIndex || '', 10)
        if (!Number.isNaN(curZ) && curZ < 0) return false
      }
      cur = cur.parentElement
    }
    const pos = pStyle.position || 'static'
    return pos !== 'static' || Boolean(pStyle.transform && pStyle.transform !== 'none')
  }

  const hostStyle = window.getComputedStyle(host)
  const hostCreatesContext = createsStackingContext(host, hostStyle)
  if (hostCreatesContext && !host.contains(target)) {
    return isPaintedAbove(host, target, targetChain)
  }

  // Enclosing stacking-context chain for the pseudo-element:
  // - If `host` creates a stacking context (and contains `target`), the pseudo participates inside `host`.
  // - Otherwise, the pseudo participates in `host`'s nearest stacking-context ancestor.
  const hostAncestors = getStackingChain(host)
  const pseudoContextChain = hostCreatesContext ? hostAncestors : hostAncestors.slice(0, -1)

  const minLen = Math.min(targetChain.length, pseudoContextChain.length)
  let divergeIdx = 0
  while (divergeIdx < minLen && targetChain[divergeIdx] === pseudoContextChain[divergeIdx]) {
    divergeIdx += 1
  }

  // Diverged at a stacking ancestor above the pseudo's context -> host's outer stacking context decides.
  if (divergeIdx < pseudoContextChain.length && divergeIdx < targetChain.length) {
    const commonContext = divergeIdx > 0 ? targetChain[divergeIdx - 1] : null
    const targetRank = getLayerRankInCommonContext(targetChain[divergeIdx], target, commonContext)
    const hostEntryRank = getLayerRankInCommonContext(pseudoContextChain[divergeIdx], host, commonContext)
    if (hostEntryRank.layer !== targetRank.layer) return hostEntryRank.layer > targetRank.layer
    if (hostEntryRank.z !== targetRank.z) return hostEntryRank.z > targetRank.z
    return Boolean(
      targetRank.domRef.compareDocumentPosition(hostEntryRank.domRef) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
  }

  // Same enclosing stacking context: compare pseudoRank directly against target's entry in that context.
  const commonContext = divergeIdx > 0 ? targetChain[divergeIdx - 1] : null
  const targetEntry = targetChain[divergeIdx] ?? target
  const targetRank = getLayerRankInCommonContext(targetEntry, target, commonContext)
  if (pseudoRank.layer !== targetRank.layer) return pseudoRank.layer > targetRank.layer
  if (pseudoRank.z !== targetRank.z) return pseudoRank.z > targetRank.z

  if (host.contains(target)) {
    return pseudo === '::after'
  }
  return Boolean(
    targetRank.domRef.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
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
    if (createsStackingContext(cur, curStyle)) {
      const curZ = Number.parseInt(curStyle.zIndex || '', 10)
      if (!Number.isNaN(curZ) && curZ < 0) return false
    }
    cur = cur.parentElement
  }
  return true
}

function getDisclosureBorderAndInsetShadowRects(
  node: Element,
  style: CSSStyleDeclaration,
  r: VisibleRect2D,
  extraOpacityMultiplier = 1,
): VisibleRect2D[] {
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
    return []
  }
  const effectiveOpacity = getEffectiveOpacity(node) * extraOpacityMultiplier
  if (effectiveOpacity <= 0.05) return []

  const rects: VisibleRect2D[] = []
  const isSolidBorderStyle = (bs: string | undefined) => {
    const s = (bs || '').trim().toLowerCase()
    return s === 'solid' || s === 'double' || s === 'groove' || s === 'ridge' || s === 'inset' || s === 'outset'
  }

  // 1. Opaque solid border strips (R16 P1-02: e.g. transparent-background overlay with thick `border-top`).
  const bTop = pxOrZero(style.borderTopWidth)
  const bRight = pxOrZero(style.borderRightWidth)
  const bBottom = pxOrZero(style.borderBottomWidth)
  const bLeft = pxOrZero(style.borderLeftWidth)
  if (bTop > 0.5 && isSolidBorderStyle(style.borderTopStyle) && parseColorAlpha(style.borderTopColor) * effectiveOpacity >= 0.2) {
    rects.push({ left: r.left, top: r.top, right: r.right, bottom: Math.min(r.bottom, r.top + bTop) })
  }
  if (bBottom > 0.5 && isSolidBorderStyle(style.borderBottomStyle) && parseColorAlpha(style.borderBottomColor) * effectiveOpacity >= 0.2) {
    rects.push({ left: r.left, top: Math.max(r.top, r.bottom - bBottom), right: r.right, bottom: r.bottom })
  }
  if (bLeft > 0.5 && isSolidBorderStyle(style.borderLeftStyle) && parseColorAlpha(style.borderLeftColor) * effectiveOpacity >= 0.2) {
    rects.push({ left: r.left, top: r.top, right: Math.min(r.right, r.left + bLeft), bottom: r.bottom })
  }
  if (bRight > 0.5 && isSolidBorderStyle(style.borderRightStyle) && parseColorAlpha(style.borderRightColor) * effectiveOpacity >= 0.2) {
    rects.push({ left: Math.max(r.left, r.right - bRight), top: r.top, right: r.right, bottom: r.bottom })
  }

  // 2. Opaque `box-shadow: inset ...` coverage inside padding box (R16 P1-02: e.g. `inset 0 0 0 100px white`).
  const rawShadow = (style.boxShadow || '').trim()
  if (rawShadow && rawShadow !== 'none' && /\binset\b/i.test(rawShadow)) {
    const pbLeft = r.left + bLeft
    const pbRight = r.right - bRight
    const pbTop = r.top + bTop
    const pbBottom = r.bottom - bBottom
    if (pbRight > pbLeft + 0.5 && pbBottom > pbTop + 0.5) {
      for (const layer of splitTopLevelCsv(rawShadow)) {
        const tokens = splitTopLevelWhitespace(layer)
        if (!tokens.some((t) => t.toLowerCase() === 'inset')) continue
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
        const alpha = colorToken ? parseColorAlpha(colorToken) : parseColorAlpha(style.color)
        if (alpha * effectiveOpacity < 0.2) continue
        const offX = lengthPx[0]
        const offY = lengthPx[1]
        const blur = Math.max(0, lengthPx[2] ?? 0)
        const spread = lengthPx[3] ?? 0
        const solidSpread = spread - blur * 0.5
        // Top, bottom, left, right solid inset shadow strips inside padding box:
        const topReach = solidSpread + offY
        if (topReach > 0.5) {
          rects.push({ left: pbLeft, top: pbTop, right: pbRight, bottom: Math.min(pbBottom, pbTop + topReach) })
        }
        const bottomReach = solidSpread - offY
        if (bottomReach > 0.5) {
          rects.push({ left: pbLeft, top: Math.max(pbTop, pbBottom - bottomReach), right: pbRight, bottom: pbBottom })
        }
        const leftReach = solidSpread + offX
        if (leftReach > 0.5) {
          rects.push({ left: pbLeft, top: pbTop, right: Math.min(pbRight, pbLeft + leftReach), bottom: pbBottom })
        }
        const rightReach = solidSpread - offX
        if (rightReach > 0.5) {
          rects.push({ left: Math.max(pbLeft, pbRight - rightReach), top: pbTop, right: pbRight, bottom: pbBottom })
        }
      }
    }
  }

  return rects
}

function getPointerNoneVisualOccluders(
  target: HTMLElement,
  ixLeft: number,
  ixTop: number,
  ixRight: number,
  ixBottom: number,
  includePseudoElements = false,
): Array<{ left: number; top: number; right: number; bottom: number }> {
  if (typeof document === 'undefined' || !document.body) return []
  const occluders: Array<{ left: number; top: number; right: number; bottom: number }> = []
  const checkPseudos = includePseudoElements && supportsPseudoComputedStyle()
  let targetChain: Element[] | null = null

  const visit = (node: Element, insideTarget = false) => {
    if (SKIP_OCCLUSION_SUBTREE_TAGS.has(node.tagName.toUpperCase())) return

    const isTarget = node === target
    if (isTarget && !includePseudoElements) return

    const style = window.getComputedStyle(node)
    if (style.display === 'none') return

    const isAncestorOfTarget = !isTarget && !insideTarget && node.contains(target)

    if (!isTarget && !insideTarget && !isAncestorOfTarget) {
      const r = node.getBoundingClientRect()
      if (
        r.width > 0
        && r.height > 0
        && r.right > ixLeft
        && r.left < ixRight
        && r.bottom > ixTop
        && r.top < ixBottom
      ) {
        if (style.pointerEvents === 'none') {
          const fullOpaque = isVisuallyOpaqueOccluder(node, style)
          const extraRects =
            !fullOpaque && includePseudoElements
              ? getDisclosureBorderAndInsetShadowRects(node, style, r)
              : []
          if (fullOpaque || extraRects.length > 0) {
            const clipped = getClipped2DVisibleBounds(node)
            if (clipped) {
              const candidateRects = fullOpaque
                ? [{ left: r.left, top: r.top, right: r.right, bottom: r.bottom }]
                : extraRects
              let paintedAbove: boolean | null = null
              for (const cand of candidateRects) {
                const ol = Math.max(cand.left, clipped.left)
                const or = Math.min(cand.right, clipped.right)
                const ot = Math.max(cand.top, clipped.top)
                const ob = Math.min(cand.bottom, clipped.bottom)
                if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
                  if (paintedAbove === null) {
                    if (!targetChain) targetChain = getStackingChain(target)
                    paintedAbove = isPaintedAbove(node, target, targetChain)
                  }
                  if (paintedAbove) {
                    occluders.push({ left: ol, top: ot, right: or, bottom: ob })
                  }
                }
              }
            }
          }
        }
      }
    } else if (includePseudoElements && insideTarget) {
      // R5/R16 P1-02 (disclosure-only): detect a positioned opaque solid descendant inside `target`
      // (including opaque border / inset box-shadow overlays) that paints over the disclosure text
      // while leaving legitimate static icons/text untouched.
      const pos = style.position || 'static'
      const isOverlayPositioned =
        pos === 'fixed'
        || pos === 'absolute'
        || (style.pointerEvents === 'none' && (pos !== 'static' || Boolean(style.transform && style.transform !== 'none')))
      if (isOverlayPositioned && isDescendantPaintedAboveTargetContent(node, target)) {
        const r = node.getBoundingClientRect()
        if (
          r.width > 0
          && r.height > 0
          && r.right > ixLeft
          && r.left < ixRight
          && r.bottom > ixTop
          && r.top < ixBottom
        ) {
          const fullOpaque = isVisuallyOpaqueOccluder(node, style)
          const extraRects = !fullOpaque ? getDisclosureBorderAndInsetShadowRects(node, style, r) : []
          if (fullOpaque || extraRects.length > 0) {
            const clipped = getClipped2DVisibleBounds(node)
            if (clipped) {
              const candidateRects = fullOpaque
                ? [{ left: r.left, top: r.top, right: r.right, bottom: r.bottom }]
                : extraRects
              for (const cand of candidateRects) {
                const ol = Math.max(cand.left, clipped.left)
                const or = Math.min(cand.right, clipped.right)
                const ot = Math.max(cand.top, clipped.top)
                const ob = Math.min(cand.bottom, clipped.bottom)
                if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
                  occluders.push({ left: ol, top: ot, right: or, bottom: ob })
                }
              }
            }
          }
        }
      }
    }

    if (checkPseudos) {
      // R12 P1-03 & R16 P1-02: check ALL visually opaque `::before`/`::after` pseudo-elements painted ABOVE
      // `target` (including opaque solid border / inset box-shadow pseudo-elements) regardless of `pointer-events`.
      // Merchant read-receipt `getElement2DVisibilityState` keeps `includePseudoElements = false` (`checkPseudos = false`).
      for (const pseudo of ['::before', '::after'] as const) {
        const pStyle = window.getComputedStyle(node, pseudo)
        if (!pStyle || !hasGeneratedPseudoContent(pStyle)) continue
        const pRect = getPseudoElementClippedRect(node, pStyle)
        if (!pRect) continue
        if (pRect.right <= ixLeft || pRect.left >= ixRight || pRect.bottom <= ixTop || pRect.top >= ixBottom) continue
        const fullOpaque = isPseudoVisuallyOpaque(node, pStyle)
        const extraRects = !fullOpaque
          ? getDisclosureBorderAndInsetShadowRects(node, pStyle, pRect, parseSingleOpacity(pStyle.opacity))
          : []
        if (!fullOpaque && extraRects.length === 0) continue
        if (!targetChain) targetChain = getStackingChain(target)
        if (isPseudoPaintedAbove(node, pseudo, pStyle, target, targetChain)) {
          if (fullOpaque) {
            occluders.push(pRect)
          } else {
            for (const cand of extraRects) {
              const ol = Math.max(cand.left, pRect.left)
              const or = Math.min(cand.right, pRect.right)
              const ot = Math.max(cand.top, pRect.top)
              const ob = Math.min(cand.bottom, pRect.bottom)
              if (or > ixLeft && ol < ixRight && ob > ixTop && ot < ixBottom) {
                occluders.push({ left: ol, top: ot, right: or, bottom: ob })
              }
            }
          }
        }
      }
    }

    const childInsideTarget = insideTarget || isTarget
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      visit(child, childInsideTarget)
    }
  }

  if (checkPseudos && document.documentElement) {
    for (const pseudo of ['::before', '::after'] as const) {
      const pStyle = window.getComputedStyle(document.documentElement, pseudo)
      if (!pStyle || !hasGeneratedPseudoContent(pStyle)) continue
      if (!isPseudoVisuallyOpaque(document.documentElement, pStyle)) continue
      const pRect = getPseudoElementClippedRect(document.documentElement, pStyle)
      if (!pRect) continue
      if (pRect.right > ixLeft && pRect.left < ixRight && pRect.bottom > ixTop && pRect.top < ixBottom) {
        if (!targetChain) targetChain = getStackingChain(target)
        if (isPseudoPaintedAbove(document.documentElement, pseudo, pStyle, target, targetChain)) {
          occluders.push(pRect)
        }
      }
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
      // Red line (R3 P1-01): keep merchant read-receipt 2D visibility strictly at baseline (no pseudo-element changes).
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
