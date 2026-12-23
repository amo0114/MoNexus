import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const BOTTOM_THRESHOLD_PX = 24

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
 * message (bottom) before first paint (zero top-then-bottom flash), keeps it
 * pinned across async image/attachment/font/message/keyboard height changes
 * while the user remains at the bottom, and immediately disengages whenever
 * the user scrolls up to read older history.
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
    return el.scrollTop < prev.scrollTop - 2 && maxScroll - el.scrollTop > BOTTOM_THRESHOLD_PX
  }, [])

  const pinIfAnchored = useCallback(() => {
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
  }, [detectUserScrolledUp, syncMetrics])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const nearBottom = maxScroll - el.scrollTop <= BOTTOM_THRESHOLD_PX
    if (nearBottom) {
      wasAtBottomRef.current = true
    } else {
      const prev = lastMetricsRef.current
      const layoutGrewOrShrank =
        prev.el === el
        && (el.scrollHeight > prev.scrollHeight + 1 || el.clientHeight < prev.clientHeight - 1)
      const movedUp = prev.el === el && el.scrollTop < prev.scrollTop - 1
      if (!wasAtBottomRef.current || movedUp || !layoutGrewOrShrank) {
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
    }
    if (typeof requestAnimationFrame !== 'undefined') {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null
        if (activeScopeRef.current !== capturedScope) return
        const liveEl = scrollRef.current
        if (!liveEl || !wasAtBottomRef.current) return
        liveEl.scrollTop = liveEl.scrollHeight
        syncMetrics(liveEl)
      })
    }
  }, [syncMetrics])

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
    } else if (wasAtBottomRef.current) {
      pinIfAnchored()
    }

    const onViewportResize = () => {
      pinIfAnchored()
    }
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onViewportResize, { passive: true })
      vv?.addEventListener('resize', onViewportResize)
    }

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        pinIfAnchored()
      })
      ro.observe(el)
      if (contentRef.current) ro.observe(contentRef.current)
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onViewportResize)
        vv?.removeEventListener('resize', onViewportResize)
      }
      ro?.disconnect()
    }
  }, [enabled, scopeKey, itemCount, lastItemKey, pinIfAnchored, syncMetrics])

  return { scrollRef, contentRef, onScroll, scrollToBottom }
}
