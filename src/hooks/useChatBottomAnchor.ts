import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Tight bottom re-entry tolerance (absorbs DPR subpixel rounding up to 2px)
 * so even a small manual upward scroll (8px / 16px / 36px) immediately disengages
 * auto-follow instead of yanking the user back to the bottom on new messages (R1-01).
 */
const AUTO_FOLLOW_BOTTOM_TOLERANCE_PX = 2

interface ScrollMetrics {
  el: HTMLElement | null
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

const EMPTY_METRICS: ScrollMetrics = {
  el: null,
  scrollTop: 0,
  scrollHeight: 0,
  clientHeight: 0,
}

function findScrollableOuterAncestor(el: HTMLElement): HTMLElement | null {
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

/**
 * Minimally adjust the nearest outer scrollable container (`SideSheet` body or document)
 * so the bottom of the inner thread (latest message) sits genuinely inside the visible
 * clipping box and `visualViewport` without obscuring fixed chrome like `BottomTabBar` (R1-03).
 */
function alignOuterViewportToLatest(
  innerEl: HTMLElement,
  contentEl: HTMLElement | null,
  mode: 'initial' | 'keyboard_or_send',
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const innerRect = innerEl.getBoundingClientRect()
  if (innerRect.width <= 0 || innerRect.height <= 0) return

  const outerEl = findScrollableOuterAncestor(innerEl)
  if (!outerEl) return

  const isDocScroll =
    outerEl === document.scrollingElement
    || outerEl === document.documentElement
    || outerEl === document.body

  const vv = window.visualViewport
  const vvTop = vv && typeof vv.height === 'number' && vv.height > 0 && typeof vv.offsetTop === 'number'
    ? vv.offsetTop
    : 0
  const vvBottom = vvTop + (vv && typeof vv.height === 'number' && vv.height > 0 ? vv.height : window.innerHeight)

  let visibleTop = vvTop
  let visibleBottom = vvBottom

  if (!isDocScroll) {
    const outerRect = outerEl.getBoundingClientRect()
    if (outerRect.height <= 0) return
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

  if (visibleBottom <= visibleTop) return

  const lastItem = getLastMessageElement(contentEl)
  const lastRect = lastItem?.getBoundingClientRect()
  const targetBottom =
    lastRect && lastRect.height > 0 ? Math.min(innerRect.bottom, lastRect.bottom) : innerRect.bottom
  const targetTop =
    lastRect && lastRect.height > 0 ? Math.max(innerRect.top, lastRect.top) : innerRect.top

  const margin = 8
  const desiredBottom = visibleBottom - margin
  const desiredTop = visibleTop + margin

  if (mode === 'keyboard_or_send') {
    // Only adjust outer scroll on resize/send when the latest message is actually clipped below/above.
    if (targetBottom > desiredBottom) {
      const delta = Math.ceil(targetBottom - desiredBottom)
      if (isDocScroll) window.scrollBy(0, delta)
      else outerEl.scrollTop += delta
    } else if (targetTop < desiredTop) {
      const delta = Math.floor(targetTop - desiredTop)
      if (isDocScroll) window.scrollBy(0, delta)
      else outerEl.scrollTop += delta
    }
    return
  }

  if (targetBottom > desiredBottom) {
    const delta = Math.ceil(targetBottom - desiredBottom)
    if (isDocScroll) window.scrollBy(0, delta)
    else outerEl.scrollTop += delta
  }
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
 * message is genuinely visible on-screen, keeps it pinned across async content
 * or keyboard height changes while anchored, and immediately disengages on ANY
 * manual upward scroll (even 8–36px).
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
  const lastMetricsRef = useRef<ScrollMetrics>(EMPTY_METRICS)
  const rafIdRef = useRef<number | null>(null)

  if (activeScopeRef.current !== scopeKey) {
    activeScopeRef.current = scopeKey
    initialAnchoredScopeRef.current = null
    wasAtBottomRef.current = true
    lastMetricsRef.current = EMPTY_METRICS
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
    const maxBrowserClampDrop =
      Math.max(0, el.clientHeight - prev.clientHeight) + Math.max(0, prev.scrollHeight - el.scrollHeight)
    return (
      el.scrollTop < prev.scrollTop - maxBrowserClampDrop - 1
      && maxScroll - el.scrollTop > AUTO_FOLLOW_BOTTOM_TOLERANCE_PX
    )
  }, [])

  const pinIfAnchored = useCallback((alignOuter = false) => {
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
    if (alignOuter) {
      alignOuterViewportToLatest(el, contentRef.current, 'keyboard_or_send')
    }
  }, [detectUserScrolledUp, syncMetrics])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const distanceFromBottom = maxScroll - el.scrollTop
    const prev = lastMetricsRef.current
    const maxBrowserClampDrop =
      prev.el === el
        ? Math.max(0, el.clientHeight - prev.clientHeight) + Math.max(0, prev.scrollHeight - el.scrollHeight)
        : 0
    const movedUp = prev.el === el && el.scrollTop < prev.scrollTop - maxBrowserClampDrop - 1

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
    const el = scrollRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
      syncMetrics(el)
      alignOuterViewportToLatest(el, contentRef.current, 'keyboard_or_send')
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
        alignOuterViewportToLatest(liveEl, contentRef.current, 'keyboard_or_send')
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

  useLayoutEffect(() => {
    if (!enabled || !scopeKey) return
    const el = scrollRef.current
    if (!el) return

    if (itemCount > 0 && initialAnchoredScopeRef.current !== scopeKey) {
      initialAnchoredScopeRef.current = scopeKey
      wasAtBottomRef.current = true
      el.scrollTop = el.scrollHeight
      syncMetrics(el)
      alignOuterViewportToLatest(el, contentRef.current, 'initial')
    } else if (wasAtBottomRef.current) {
      pinIfAnchored(false)
    }

    const outerEl = findScrollableOuterAncestor(el)
    const isElementOuter = Boolean(
      outerEl
      && outerEl !== document.scrollingElement
      && outerEl !== document.documentElement
      && outerEl !== document.body,
    )

    let resizeRaf: number | null = null
    const capturedScope = scopeKey
    const onViewportResize = () => {
      pinIfAnchored(true)
      if (typeof requestAnimationFrame !== 'undefined') {
        if (resizeRaf !== null) cancelAnimationFrame(resizeRaf)
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null
          if (activeScopeRef.current !== capturedScope) return
          pinIfAnchored(true)
        })
      }
    }
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onViewportResize, { passive: true })
      vv?.addEventListener('resize', onViewportResize)
    }

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const outerResized = Boolean(
          isElementOuter && Array.isArray(entries) && entries.some((entry) => entry.target === outerEl),
        )
        pinIfAnchored(outerResized)
      })
      ro.observe(el)
      if (contentRef.current) ro.observe(contentRef.current)
      if (isElementOuter && outerEl) ro.observe(outerEl)
    }

    return () => {
      if (resizeRaf !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(resizeRaf)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onViewportResize)
        vv?.removeEventListener('resize', onViewportResize)
      }
      ro?.disconnect()
    }
  }, [enabled, scopeKey, itemCount, lastItemKey, pinIfAnchored, syncMetrics])

  return { scrollRef, contentRef, onScroll, scrollToBottom }
}
