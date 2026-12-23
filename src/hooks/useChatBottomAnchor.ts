import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Tight bottom re-entry tolerance (absorbs DPR subpixel rounding up to 2px)
 * so even a small manual upward scroll (8px / 16px / 36px) immediately disengages
 * auto-follow instead of yanking the user back to the bottom on new messages (R1-01).
 */
export const AUTO_FOLLOW_BOTTOM_TOLERANCE_PX = 2

export interface ScrollMetrics {
  el: HTMLElement | null
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export const EMPTY_SCROLL_METRICS: ScrollMetrics = {
  el: null,
  scrollTop: 0,
  scrollHeight: 0,
  clientHeight: 0,
}

export function isDocumentScrollElement(el: HTMLElement): boolean {
  if (typeof document === 'undefined') return false
  return (
    el === document.scrollingElement
    || el === document.documentElement
    || el === document.body
  )
}

export function findScrollableOuterAncestor(el: HTMLElement): HTMLElement | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  let cur = el.parentElement
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const oy = window.getComputedStyle(cur).overflowY
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
      return cur
    }
    cur = cur.parentElement
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

export function measureObservedBox(target: Element, entry?: ResizeObserverEntry): { width: number; height: number } {
  const rect = target.getBoundingClientRect()
  if (rect.width > 0 || rect.height > 0) {
    return { width: rect.width, height: rect.height }
  }
  if (entry?.contentRect) {
    return { width: entry.contentRect.width, height: entry.contentRect.height }
  }
  return {
    width: (target as HTMLElement).clientWidth ?? 0,
    height: (target as HTMLElement).clientHeight ?? 0,
  }
}

export function getExpectedMinScrollTop(
  prev: ScrollMetrics,
  currScrollHeight: number,
  currClientHeight: number,
): number {
  // Exact browser clamping lower bound:
  // - Final clamp: `currScrollHeight - currClientHeight`
  // - Intermediate layout clamp when viewport height grows before width-reflow increases scrollHeight:
  //   `prev.scrollHeight - currClientHeight`
  // When `prev.scrollTop` is strictly below both (e.g. R3-02 below-fold shrink), zero clamp budget is granted.
  return Math.min(
    prev.scrollTop,
    Math.max(0, currScrollHeight - currClientHeight),
    Math.max(0, prev.scrollHeight - currClientHeight),
  )
}

export function readOuterScrollMetrics(outerEl: HTMLElement, isDocScroll: boolean): ScrollMetrics {
  const scrollTop = isDocScroll
    ? (typeof window !== 'undefined' ? window.scrollY : outerEl.scrollTop)
    : outerEl.scrollTop
  const clientHeight = isDocScroll
    ? (typeof window !== 'undefined' ? window.innerHeight : outerEl.clientHeight)
    : outerEl.clientHeight
  return {
    el: outerEl,
    scrollTop,
    scrollHeight: outerEl.scrollHeight,
    clientHeight,
  }
}

function isTransformingAncestor(el: HTMLElement): boolean {
  if (typeof window === 'undefined') return false
  let cur: HTMLElement | null = el
  while (cur && cur !== document.documentElement) {
    const tf = window.getComputedStyle(cur).transform
    if (tf && tf !== 'none') return true
    cur = cur.parentElement
  }
  return false
}

function getLastMessageElement(contentEl: HTMLElement | null): HTMLElement | null {
  if (!contentEl) return null
  const items = contentEl.querySelectorAll('li')
  if (items.length > 0) {
    return items[items.length - 1] as HTMLElement
  }
  return contentEl.lastElementChild as HTMLElement | null
}

function getLatestMessageVerticalBounds(
  innerEl: HTMLElement,
  contentEl: HTMLElement | null,
): { targetTop: number; targetBottom: number } | null {
  const innerRect = innerEl.getBoundingClientRect()
  if (innerRect.width <= 0 || innerRect.height <= 0) return null
  const lastItem = getLastMessageElement(contentEl)
  const lastRect = lastItem?.getBoundingClientRect()
  const targetBottom =
    lastRect && lastRect.height > 0 ? Math.min(innerRect.bottom, lastRect.bottom) : innerRect.bottom
  const targetTop =
    lastRect && lastRect.height > 0 ? Math.max(innerRect.top, lastRect.top) : innerRect.top
  return { targetTop, targetBottom }
}

function getOuterVisibleBounds(
  outerEl: HTMLElement,
  isDocScroll: boolean,
): { visibleTop: number; visibleBottom: number } | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  const vv = window.visualViewport
  const vvTop = vv && typeof vv.height === 'number' && vv.height > 0 && typeof vv.offsetTop === 'number'
    ? vv.offsetTop
    : 0
  const vvBottom = vvTop + (vv && typeof vv.height === 'number' && vv.height > 0 ? vv.height : window.innerHeight)

  let visibleTop = vvTop
  let visibleBottom = vvBottom

  if (!isDocScroll) {
    const outerRect = outerEl.getBoundingClientRect()
    if (outerRect.height <= 0) return null
    if (isTransformingAncestor(outerEl)) {
      // During mobile SideSheet translateY entrance animation, outerRect and innerRect
      // share the same transform offset, so comparing directly against outerRect cancels it out.
      visibleTop = outerRect.top
      visibleBottom = outerRect.bottom
    } else {
      visibleTop = Math.max(vvTop, outerRect.top)
      visibleBottom = Math.min(vvBottom, outerRect.bottom)
    }
  } else {
    const nav = document.querySelector('nav') as HTMLElement | null
    if (nav) {
      const navStyle = window.getComputedStyle(nav)
      const navRect = nav.getBoundingClientRect()
      if (
        (navStyle.position === 'sticky' || navStyle.position === 'fixed')
        && navRect.height > 0
        && navRect.top <= visibleTop + 1
        && navRect.bottom > visibleTop
        && navRect.bottom < visibleBottom - 40
      ) {
        visibleTop = Math.max(visibleTop, navRect.bottom)
      }
    }
    const tabBar = document.querySelector('[data-testid="bottom-tab-bar"]') as HTMLElement | null
    if (tabBar) {
      const tabStyle = window.getComputedStyle(tabBar)
      const tabRect = tabBar.getBoundingClientRect()
      if (
        tabStyle.position === 'fixed'
        && tabRect.height > 0
        && tabRect.top < visibleBottom
        && tabRect.bottom > visibleTop
      ) {
        visibleBottom = Math.min(visibleBottom, tabRect.top)
      }
    }
  }

  if (visibleBottom <= visibleTop) return null
  return { visibleTop, visibleBottom }
}

function scrollOuterTo(outerEl: HTMLElement, isDocScroll: boolean, nextTop: number): void {
  if (isDocScroll && typeof window !== 'undefined') {
    if (typeof window.scrollTo === 'function') {
      try {
        window.scrollTo({ top: nextTop, left: window.scrollX, behavior: 'instant' as ScrollBehavior })
        return
      } catch {
        // Fallback for environments without ScrollToOptions support
      }
    }
    outerEl.scrollTop = nextTop
  } else {
    outerEl.scrollTop = nextTop
  }
}

/**
 * Reconcile user scroll intent on the outer scrollable container (`window` or `SideSheet` body),
 * cleanly separating programmatic alignment & browser viewport-growth clamping from manual user
 * scrolling (R2-01).
 * - Any manual upward scroll immediately yields outer anchoring (`outerAnchoredRef = false`).
 * - Manual downward scrolling re-engages outer anchoring ONLY when the latest message sits inside
 *   the visible outer viewport (never fighting users scrolled past the thread to the reply box).
 */
export function reconcileOuterScrollIntent(
  outerEl: HTMLElement,
  isDocScroll: boolean,
  innerEl: HTMLElement,
  contentEl: HTMLElement | null,
  outerAnchoredRef: { current: boolean },
  lastOuterMetricsRef: { current: ScrollMetrics },
): void {
  const curr = readOuterScrollMetrics(outerEl, isDocScroll)
  const prev = lastOuterMetricsRef.current

  if (prev.el !== outerEl) {
    lastOuterMetricsRef.current = curr
    return
  }

  const expectedMinScrollTop = getExpectedMinScrollTop(prev, curr.scrollHeight, curr.clientHeight)
  const movedUp = curr.scrollTop < expectedMinScrollTop - 1
  const movedDown = curr.scrollTop > prev.scrollTop + 1

  if (movedUp) {
    outerAnchoredRef.current = false
  } else if (movedDown) {
    const bounds = getOuterVisibleBounds(outerEl, isDocScroll)
    const msgBounds = getLatestMessageVerticalBounds(innerEl, contentEl)
    if (bounds && msgBounds) {
      outerAnchoredRef.current =
        msgBounds.targetBottom <= bounds.visibleBottom + AUTO_FOLLOW_BOTTOM_TOLERANCE_PX
        && msgBounds.targetTop >= bounds.visibleTop - AUTO_FOLLOW_BOTTOM_TOLERANCE_PX
    }
  }

  lastOuterMetricsRef.current = curr
}

/**
 * Minimally adjust the nearest outer scrollable container (`SideSheet` body or document)
 * so the bottom of the inner thread (latest message) sits genuinely inside the visible
 * clipping box and `visualViewport` without obscuring fixed chrome like `BottomTabBar` (R1-03 / R2-02 / R2-03).
 * Always syncs `lastOuterMetricsRef` afterwards so subsequent scroll events do not misclassify
 * programmatic alignment as user scrolling.
 */
export function alignOuterViewportToLatest(
  innerEl: HTMLElement,
  contentEl: HTMLElement | null,
  mode: 'initial' | 'anchored' | 'explicit_send',
  lastOuterMetricsRef?: { current: ScrollMetrics },
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  const outerEl = findScrollableOuterAncestor(innerEl)
  if (!outerEl) return false
  const isDocScroll = isDocumentScrollElement(outerEl)

  const syncOuter = () => {
    if (lastOuterMetricsRef) {
      lastOuterMetricsRef.current = readOuterScrollMetrics(outerEl, isDocScroll)
    }
  }

  const vv = window.visualViewport
  if (vv && typeof vv.scale === 'number' && vv.scale > 1.05) {
    syncOuter()
    return false
  }

  const msgBounds = getLatestMessageVerticalBounds(innerEl, contentEl)
  if (!msgBounds) {
    syncOuter()
    return false
  }
  const bounds = getOuterVisibleBounds(outerEl, isDocScroll)
  if (!bounds) {
    syncOuter()
    return false
  }

  const outerClientHeight = isDocScroll ? window.innerHeight : outerEl.clientHeight
  const maxOuterScroll = Math.max(0, outerEl.scrollHeight - outerClientHeight)
  if (maxOuterScroll <= 0) {
    syncOuter()
    return false
  }

  const margin = 8
  const desiredBottom = bounds.visibleBottom - margin
  const desiredTop = bounds.visibleTop + margin
  let delta = 0

  if (msgBounds.targetBottom > desiredBottom) {
    delta = Math.ceil(msgBounds.targetBottom - desiredBottom)
  } else if (mode === 'explicit_send' && msgBounds.targetTop < desiredTop) {
    delta = Math.floor(msgBounds.targetTop - desiredTop)
  }

  if (delta === 0) {
    syncOuter()
    return false
  }

  const beforeTop = isDocScroll ? window.scrollY : outerEl.scrollTop
  const nextTop = Math.min(maxOuterScroll, Math.max(0, beforeTop + delta))
  if (Math.abs(nextTop - beforeTop) < 0.5) {
    syncOuter()
    return false
  }

  scrollOuterTo(outerEl, isDocScroll, nextTop)
  syncOuter()
  const afterTop = isDocScroll ? window.scrollY : outerEl.scrollTop
  return Math.abs(afterTop - beforeTop) > 0.5
}

export interface UseChatBottomAnchorOptions {
  /** Stable per-(session, conversation/ticket) scope key; null disables anchoring. */
  scopeKey: string | null
  /** Number of rendered items in the thread; initial landing triggers once > 0. */
  itemCount: number
  /** Monotonic key of the latest rendered item (e.g. max message ID). */
  lastItemKey: string | number | null
  /** Whether the scrollable container is currently mounted & active. */
  enabled?: boolean
}

export interface UseChatBottomAnchorResult<
  TScroll extends HTMLElement = HTMLDivElement,
  TContent extends HTMLElement = HTMLDivElement,
> {
  scrollRef: RefObject<TScroll>
  contentRef: RefObject<TContent>
  onScroll: () => void
  scrollToBottom: () => void
}

/**
 * Anchors a single scrollable chat/ticket thread synchronously to the latest
 * message (bottom) before first paint (zero top-then-bottom flash), minimally
 * aligns its outer scroll container (`window` or `SideSheet` body) so the latest
 * message is genuinely visible on-screen, keeps it pinned across async content,
 * short-list growth, or keyboard height changes while anchored, and immediately
 * disengages on ANY manual upward scroll of either inner or outer scroll container.
 */
export function useChatBottomAnchor<
  TScroll extends HTMLElement = HTMLDivElement,
  TContent extends HTMLElement = HTMLDivElement,
>({
  scopeKey,
  itemCount,
  lastItemKey,
  enabled = true,
}: UseChatBottomAnchorOptions): UseChatBottomAnchorResult<TScroll, TContent> {
  const scrollRef = useRef<TScroll>(null)
  const contentRef = useRef<TContent>(null)
  const activeScopeRef = useRef<string | null>(scopeKey)
  const initialAnchoredScopeRef = useRef<string | null>(null)
  const wasAtBottomRef = useRef(true)
  const outerAnchoredRef = useRef(true)
  const lastMetricsRef = useRef<ScrollMetrics>(EMPTY_SCROLL_METRICS)
  const lastOuterMetricsRef = useRef<ScrollMetrics>(EMPTY_SCROLL_METRICS)
  const rafIdRef = useRef<number | null>(null)
  const roRef = useRef<ResizeObserver | null>(null)
  const observedTargetsRef = useRef<WeakSet<Element>>(new WeakSet())
  const observedSizesRef = useRef<WeakMap<Element, { width: number; height: number }>>(new WeakMap())

  if (activeScopeRef.current !== scopeKey) {
    activeScopeRef.current = scopeKey
    initialAnchoredScopeRef.current = null
    wasAtBottomRef.current = true
    outerAnchoredRef.current = true
    lastMetricsRef.current = EMPTY_SCROLL_METRICS
    lastOuterMetricsRef.current = EMPTY_SCROLL_METRICS
  }

  const syncMetrics = useCallback((el: HTMLElement) => {
    lastMetricsRef.current = {
      el,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
  }, [])

  const detectUserScrolledUp = useCallback((el: HTMLElement): boolean => {
    const prev = lastMetricsRef.current
    if (prev.el !== el) return false
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const expectedMinScrollTop = getExpectedMinScrollTop(prev, el.scrollHeight, el.clientHeight)
    return (
      el.scrollTop < expectedMinScrollTop - 1
      && maxScroll - el.scrollTop > AUTO_FOLLOW_BOTTOM_TOLERANCE_PX
    )
  }, [])

  const pinIfAnchored = useCallback((mode: 'anchored' | 'explicit_send' = 'anchored') => {
    const el = scrollRef.current
    if (!el) return
    if (detectUserScrolledUp(el)) {
      wasAtBottomRef.current = false
      syncMetrics(el)
      return
    }
    if (!wasAtBottomRef.current) return
    el.scrollTop = el.scrollHeight
    syncMetrics(el)

    const outerEl = findScrollableOuterAncestor(el)
    if (!outerEl) return
    const isDocScroll = isDocumentScrollElement(outerEl)
    if (mode === 'explicit_send') {
      outerAnchoredRef.current = true
    } else {
      reconcileOuterScrollIntent(
        outerEl,
        isDocScroll,
        el,
        contentRef.current,
        outerAnchoredRef,
        lastOuterMetricsRef,
      )
    }
    if (outerAnchoredRef.current) {
      alignOuterViewportToLatest(el, contentRef.current, mode, lastOuterMetricsRef)
    }
  }, [detectUserScrolledUp, syncMetrics])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const distanceFromBottom = maxScroll - el.scrollTop
    const prev = lastMetricsRef.current
    const expectedMinScrollTop = prev.el === el
      ? getExpectedMinScrollTop(prev, el.scrollHeight, el.clientHeight)
      : el.scrollTop
    const movedUp = prev.el === el && el.scrollTop < expectedMinScrollTop - 1

    if (distanceFromBottom <= AUTO_FOLLOW_BOTTOM_TOLERANCE_PX) {
      wasAtBottomRef.current = true
    } else if (movedUp) {
      wasAtBottomRef.current = false
    } else {
      const layoutChanged =
        prev.el === el
        && (
          Math.abs(el.scrollHeight - prev.scrollHeight) > 1
          || Math.abs(el.clientHeight - prev.clientHeight) > 1
        )
      if (!wasAtBottomRef.current || !layoutChanged) {
        wasAtBottomRef.current = false
      }
    }
    syncMetrics(el)
  }, [syncMetrics])

  const scrollToBottom = useCallback(() => {
    const capturedScope = activeScopeRef.current
    wasAtBottomRef.current = true
    outerAnchoredRef.current = true
    const el = scrollRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
      syncMetrics(el)
      alignOuterViewportToLatest(el, contentRef.current, 'explicit_send', lastOuterMetricsRef)
    }
    if (typeof requestAnimationFrame !== 'undefined') {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null
        if (activeScopeRef.current !== capturedScope) return
        const liveEl = scrollRef.current
        if (!liveEl || !wasAtBottomRef.current) return
        if (detectUserScrolledUp(liveEl)) {
          wasAtBottomRef.current = false
          syncMetrics(liveEl)
          return
        }
        liveEl.scrollTop = liveEl.scrollHeight
        syncMetrics(liveEl)
        const outerEl = findScrollableOuterAncestor(liveEl)
        if (outerEl) {
          reconcileOuterScrollIntent(
            outerEl,
            isDocumentScrollElement(outerEl),
            liveEl,
            contentRef.current,
            outerAnchoredRef,
            lastOuterMetricsRef,
          )
          if (outerAnchoredRef.current) {
            alignOuterViewportToLatest(liveEl, contentRef.current, 'explicit_send', lastOuterMetricsRef)
          }
        }
      })
    }
  }, [detectUserScrolledUp, syncMetrics])

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
    }
  }, [])

  // Effect A: zero-flash initial landing + re-pinning on new items (including short-list natural growth, R2-02)
  // while strictly honoring both inner and outer manual scroll-up yielding (R1-01 / R2-01).
  useLayoutEffect(() => {
    if (!enabled || !scopeKey) return
    const el = scrollRef.current
    if (!el) return

    if (roRef.current) {
      for (const target of [el, contentRef.current]) {
        if (target && !observedTargetsRef.current.has(target)) {
          observedTargetsRef.current.add(target)
          observedSizesRef.current.set(target, measureObservedBox(target))
          roRef.current.observe(target)
        }
      }
    }

    if (itemCount > 0 && initialAnchoredScopeRef.current !== scopeKey) {
      initialAnchoredScopeRef.current = scopeKey
      wasAtBottomRef.current = true
      outerAnchoredRef.current = true
      el.scrollTop = el.scrollHeight
      syncMetrics(el)
      alignOuterViewportToLatest(el, contentRef.current, 'initial', lastOuterMetricsRef)
    } else if (wasAtBottomRef.current) {
      pinIfAnchored('anchored')
    }
  }, [enabled, scopeKey, itemCount, lastItemKey, pinIfAnchored, syncMetrics])

  // Effect B: persistent outer scroll intent listener, viewport resize listener, and ResizeObserver
  // scoped strictly to `(enabled, scopeKey)` so new items never tear down & replay initial ResizeObserver callbacks (R2-01).
  useLayoutEffect(() => {
    if (!enabled || !scopeKey) return
    const el = scrollRef.current
    if (!el) return

    const outerEl = findScrollableOuterAncestor(el)
    const isDocScroll = outerEl ? isDocumentScrollElement(outerEl) : true
    const isElementOuter = Boolean(outerEl && !isDocScroll)

    // R4-01: disable native CSS scroll anchoring on the managed outer scroll container while
    // anchored by this hook so viewport rotation (e.g. 320x568 -> 568x320) cannot trigger a
    // browser-initiated scrollTop drop that masquerades as manual user upward scrolling.
    const prevOuterOverflowAnchor = outerEl ? outerEl.style.overflowAnchor : ''
    if (outerEl) {
      outerEl.style.overflowAnchor = 'none'
    }

    if (outerEl && lastOuterMetricsRef.current.el !== outerEl) {
      lastOuterMetricsRef.current = readOuterScrollMetrics(outerEl, isDocScroll)
    }

    const onOuterScroll = () => {
      if (!outerEl || !scrollRef.current) return
      reconcileOuterScrollIntent(
        outerEl,
        isDocScroll,
        scrollRef.current,
        contentRef.current,
        outerAnchoredRef,
        lastOuterMetricsRef,
      )
    }

    const outerScrollTarget: Window | HTMLElement | null = isDocScroll
      ? (typeof window !== 'undefined' ? window : null)
      : outerEl
    outerScrollTarget?.addEventListener('scroll', onOuterScroll, { passive: true })

    const sheetSurface = isElementOuter ? outerEl?.closest('[data-sheet-surface="true"]') ?? null : null
    const onSheetAnimationEnd = () => {
      pinIfAnchored('anchored')
    }
    sheetSurface?.addEventListener('animationend', onSheetAnimationEnd)

    let resizeRaf: number | null = null
    const capturedScope = scopeKey
    const onViewportResize = () => {
      pinIfAnchored('anchored')
      if (typeof requestAnimationFrame !== 'undefined') {
        if (resizeRaf !== null) cancelAnimationFrame(resizeRaf)
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null
          if (activeScopeRef.current !== capturedScope) return
          pinIfAnchored('anchored')
        })
      }
    }
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onViewportResize, { passive: true })
      vv?.addEventListener('resize', onViewportResize)
    }

    let ro: ResizeObserver | null = null
    const observedSizes = new WeakMap<Element, { width: number; height: number }>()
    const observedTargets = new WeakSet<Element>()
    observedSizesRef.current = observedSizes
    observedTargetsRef.current = observedTargets
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        if (!Array.isArray(entries)) {
          pinIfAnchored('anchored')
          return
        }
        let anyChanged = false
        for (const entry of entries) {
          const target = entry.target
          const nextSize = measureObservedBox(target, entry)
          const prevSize = observedSizes.get(target)
          observedSizes.set(target, nextSize)
          if (!prevSize) continue
          if (Math.abs(nextSize.width - prevSize.width) > 0.1 || Math.abs(nextSize.height - prevSize.height) > 0.1) {
            anyChanged = true
          }
        }
        // R3-04: also catch inner scroll-geometry growth that occurred before the first RO delivery.
        const liveEl = scrollRef.current
        const prevInner = lastMetricsRef.current
        if (
          !anyChanged
          && liveEl
          && prevInner.el === liveEl
          && (
            Math.abs(liveEl.scrollHeight - prevInner.scrollHeight) > 0.5
            || Math.abs(liveEl.clientHeight - prevInner.clientHeight) > 0.5
          )
        ) {
          anyChanged = true
        }
        if (anyChanged) {
          pinIfAnchored('anchored')
        }
      })
      roRef.current = ro
      // R3-03 + R3-04: seed baseline sizes synchronously before .observe() and include
      // outer layout flow container (document.body / #root or SideSheet content wrapper)
      // so delayed banners or above-thread header shifts also trigger re-alignment while anchored.
      const layoutFlowTargets: Array<Element | null> = isDocScroll
        ? [
            typeof document !== 'undefined' ? document.body : null,
            typeof document !== 'undefined' ? document.getElementById('root') : null,
          ]
        : [outerEl, outerEl?.firstElementChild ?? null]
      for (const target of [el, contentRef.current, ...layoutFlowTargets]) {
        if (target && !observedTargets.has(target)) {
          observedTargets.add(target)
          observedSizes.set(target, measureObservedBox(target))
          ro.observe(target)
        }
      }
    }

    return () => {
      if (resizeRaf !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(resizeRaf)
      }
      if (outerEl) {
        outerEl.style.overflowAnchor = prevOuterOverflowAnchor
      }
      outerScrollTarget?.removeEventListener('scroll', onOuterScroll)
      sheetSurface?.removeEventListener('animationend', onSheetAnimationEnd)
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onViewportResize)
        vv?.removeEventListener('resize', onViewportResize)
      }
      ro?.disconnect()
      if (roRef.current === ro) {
        roRef.current = null
      }
    }
  }, [enabled, scopeKey, pinIfAnchored])

  return { scrollRef, contentRef, onScroll, scrollToBottom }
}
