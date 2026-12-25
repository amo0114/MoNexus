import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useChatBottomAnchor } from './useChatBottomAnchor'

let resizeCallbacks: Array<() => void> = []

class MockResizeObserver {
  private readonly cb: () => void
  constructor(cb: () => void) {
    this.cb = cb
    resizeCallbacks.push(cb)
  }
  observe() {}
  unobserve() {}
  disconnect() {
    resizeCallbacks = resizeCallbacks.filter((fn) => fn !== this.cb)
  }
}

function Harness({
  scopeKey,
  items,
  enabled = true,
}: {
  scopeKey: string | null
  items: number[]
  enabled?: boolean
}) {
  const { scrollRef, contentRef, onScroll, scrollToBottom } = useChatBottomAnchor({
    scopeKey,
    itemCount: items.length,
    lastItemKey: items.length > 0 ? items[items.length - 1] : null,
    enabled,
  })
  return (
    <div>
      <div ref={scrollRef} onScroll={onScroll} data-testid="thread-scroll">
        <div ref={contentRef} data-testid="thread-content">
          {items.map((id) => (
            <div key={id}>msg-{id}</div>
          ))}
        </div>
      </div>
      <button type="button" onClick={scrollToBottom} data-testid="force-bottom">
        bottom
      </button>
    </div>
  )
}

describe('useChatBottomAnchor', () => {
  const origRO = globalThis.ResizeObserver
  const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
  const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  const origVv = Object.getOwnPropertyDescriptor(window, 'visualViewport')

  let mockScrollHeight = 1200
  let mockClientHeight = 360

  beforeEach(() => {
    resizeCallbacks = []
    mockScrollHeight = 1200
    mockClientHeight = 360
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => mockScrollHeight,
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => mockClientHeight,
    })
  })

  afterEach(() => {
    globalThis.ResizeObserver = origRO
    if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight)
    else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
    if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight)
    else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    if (origVv) Object.defineProperty(window, 'visualViewport', origVv)
    else delete (window as { visualViewport?: VisualViewport }).visualViewport
  })

  it('lands synchronously at bottom on initial non-empty render (StrictMode safe) and stays pinned across resize/content growth', () => {
    const fakeVv = new EventTarget() as EventTarget & { height: number }
    fakeVv.height = 844
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const { rerender } = render(
      <StrictMode>
        <Harness scopeKey="u1:T-1" items={[1, 2, 3, 4]} />
      </StrictMode>,
    )

    const el = screen.getByTestId('thread-scroll')
    expect(el.scrollTop).toBe(1200)

    // Content grows (e.g. image/attachment loads) while anchored -> stays pinned to new bottom.
    mockScrollHeight = 1480
    act(() => {
      resizeCallbacks.forEach((cb) => cb())
    })
    expect(el.scrollTop).toBe(1480)

    // Keyboard shrinks viewport (visualViewport resize) -> stays pinned to bottom.
    mockClientHeight = 200
    fakeVv.height = 460
    act(() => {
      fakeVv.dispatchEvent(new Event('resize'))
    })
    expect(el.scrollTop).toBe(1480)

    // New message arrives -> stays pinned.
    mockScrollHeight = 1620
    rerender(
      <StrictMode>
        <Harness scopeKey="u1:T-1" items={[1, 2, 3, 4, 5]} />
      </StrictMode>,
    )
    expect(el.scrollTop).toBe(1620)
  })

  it('yields immediately when user scrolls up (both via scroll event and before scroll event) and re-engages when scrolled back or switching scope', () => {
    function StatefulWrapper() {
      const [scope, setScope] = useState('u1:T-1')
      const [items, setItems] = useState([1, 2, 3])
      return (
        <>
          <Harness scopeKey={scope} items={items} />
          <button type="button" onClick={() => setItems((prev) => [...prev, prev.length + 1])} data-testid="add-item">add</button>
          <button type="button" onClick={() => setScope('u1:T-2')} data-testid="switch-scope">switch</button>
        </>
      )
    }

    render(<StatefulWrapper />)
    const el = screen.getByTestId('thread-scroll')
    expect(el.scrollTop).toBe(1200)

    // User scrolls up slightly (8px, 16px, 36px — even inside legacy 24px/48px thresholds)
    // -> MUST disengage auto-follow immediately and NEVER yank back on content growth or new messages (R1-01).
    for (const deltaUp of [8, 16, 36]) {
      fireEvent.click(screen.getByTestId('force-bottom'))
      expect(el.scrollTop).toBe(mockScrollHeight)
      const targetTop = mockScrollHeight - mockClientHeight - deltaUp
      el.scrollTop = targetTop
      fireEvent.scroll(el)
      mockScrollHeight += 120
      act(() => {
        resizeCallbacks.forEach((cb) => cb())
      })
      expect(el.scrollTop).toBe(targetTop)
    }

    // Re-anchoring only resumes when user scrolls all the way back to exact bottom (<= 2px).
    el.scrollTop = mockScrollHeight - mockClientHeight
    fireEvent.scroll(el)
    mockScrollHeight += 100
    act(() => {
      resizeCallbacks.forEach((cb) => cb())
    })
    expect(el.scrollTop).toBe(mockScrollHeight)

    // Large manual scroll up also stays put on resize and new items.
    el.scrollTop = 120
    fireEvent.scroll(el)
    mockScrollHeight += 140
    act(() => {
      resizeCallbacks.forEach((cb) => cb())
    })
    expect(el.scrollTop).toBe(120)

    fireEvent.click(screen.getByTestId('add-item'))
    expect(el.scrollTop).toBe(120)

    // Imperative scrollToBottom (e.g. after sending a reply) re-anchors to bottom.
    fireEvent.click(screen.getByTestId('force-bottom'))
    expect(el.scrollTop).toBe(mockScrollHeight)

    // Silent scroll-up before onScroll fires still yields instead of yanking back on resize.
    el.scrollTop = 80
    mockScrollHeight += 120
    act(() => {
      resizeCallbacks.forEach((cb) => cb())
    })
    expect(el.scrollTop).toBe(80)

    // Switching scope to a different ticket/conversation anchors fresh at bottom.
    fireEvent.click(screen.getByTestId('switch-scope'))
    expect(el.scrollTop).toBe(mockScrollHeight)
  })

  it('R2-01: outer manual scroll-up yields across viewport resize, new items, and initial ResizeObserver callback; re-engages only when scrolled back into view or explicit send', () => {
    type EntryCb = (entries: ResizeObserverEntry[]) => void
    const roObservers: Array<{ cb: EntryCb; targets: Element[] }> = []
    class SpecMockResizeObserver {
      private readonly cb: EntryCb
      private readonly targets: Element[] = []
      constructor(cb: EntryCb) {
        this.cb = cb
        roObservers.push({ cb, targets: this.targets })
      }
      observe(target: Element) {
        this.targets.push(target)
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = SpecMockResizeObserver as unknown as typeof ResizeObserver

    const fakeVv = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number }
    fakeVv.height = 375
    fakeVv.offsetTop = 0
    fakeVv.scale = 1
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    let outerScrollTop = 0
    const outerClientHeight = 320
    const outerScrollHeight = 900
    const innerBaseTopInOuter = 260
    const innerBoxHeight = 200

    function OuterHarness() {
      const [items, setItems] = useState([1, 2, 3])
      const { scrollRef, contentRef, onScroll, scrollToBottom } = useChatBottomAnchor({
        scopeKey: 'u1:SHEET-1',
        itemCount: items.length,
        lastItemKey: items[items.length - 1],
      })
      return (
        <div
          data-testid="outer-sheet"
          style={{ overflowY: 'auto' }}
        >
          <div style={{ height: 260 }}>header</div>
          <div ref={scrollRef} onScroll={onScroll} data-testid="thread-scroll">
            <ul ref={contentRef as unknown as React.RefObject<HTMLUListElement>} data-testid="thread-content">
              {items.map((id) => (
                <li key={id} data-testid={`msg-${id}`}>msg-{id}</li>
              ))}
            </ul>
          </div>
          <button type="button" onClick={() => setItems((p) => [...p, p.length + 1])} data-testid="add-item">add</button>
          <button type="button" onClick={scrollToBottom} data-testid="force-bottom">send</button>
        </div>
      )
    }

    const origRect = HTMLElement.prototype.getBoundingClientRect
    const origScrollTopDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')
    const scrollTopStore = new WeakMap<HTMLElement, number>()

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const tid = this.getAttribute?.('data-testid')
      if (tid === 'outer-sheet') {
        return { x: 0, y: 20, top: 20, left: 0, right: 390, bottom: 20 + outerClientHeight, width: 390, height: outerClientHeight, toJSON: () => ({}) } as DOMRect
      }
      if (tid === 'thread-scroll') {
        const top = 20 + innerBaseTopInOuter - outerScrollTop
        return { x: 0, y: top, top, left: 0, right: 390, bottom: top + innerBoxHeight, width: 390, height: innerBoxHeight, toJSON: () => ({}) } as DOMRect
      }
      if (tid && tid.startsWith('msg-')) {
        const listBottom = 20 + innerBaseTopInOuter - outerScrollTop + innerBoxHeight
        return { x: 0, y: listBottom - 50, top: listBottom - 50, left: 0, right: 390, bottom: listBottom, width: 390, height: 50, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute?.('data-testid') === 'outer-sheet') return outerScrollTop
        return scrollTopStore.get(this) ?? 0
      },
      set(this: HTMLElement, value: number) {
        if (this.getAttribute?.('data-testid') === 'outer-sheet') {
          outerScrollTop = Math.max(0, Math.min(outerScrollHeight - outerClientHeight, value))
        } else {
          scrollTopStore.set(this, value)
        }
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute?.('data-testid') === 'outer-sheet') return outerScrollHeight
        return mockScrollHeight
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute?.('data-testid') === 'outer-sheet') return outerClientHeight
        return mockClientHeight
      },
    })

    try {
      const { unmount } = render(<OuterHarness />)
      const outer = screen.getByTestId('outer-sheet')
      // R4-01: disables native CSS scroll anchoring on managed outer scroll container while mounted.
      expect(outer.style.overflowAnchor).toBe('none')
      // Initial mount aligns outer sheet so latest message sits inside outer [20..340] (-8px margin = 332).
      // Before scroll: listBottom = 480 -> delta = 480 - 332 = 148.
      expect(outerScrollTop).toBe(148)
      const observerCountAfterMount = roObservers.length

      // User scrolls outer UP to 0 to inspect header -> yields outer anchoring immediately.
      outerScrollTop = 0
      fireEvent.scroll(outer)

      // Initial ResizeObserver callback delivered by browser on .observe() MUST NOT pull outer back down.
      act(() => {
        for (const obs of roObservers) {
          obs.cb(obs.targets.map((target) => ({
            target,
            contentRect: { width: 390, height: target === outer ? outerClientHeight : innerBoxHeight } as DOMRectReadOnly,
          } as ResizeObserverEntry)))
        }
      })
      expect(outerScrollTop).toBe(0)

      // Viewport height shrinks (375 -> 355) -> outer stays at 0!
      fakeVv.height = 355
      act(() => {
        fakeVv.dispatchEvent(new Event('resize'))
      })
      expect(outerScrollTop).toBe(0)

      // New item arrives -> ResizeObserver is NOT rebuilt, and outer stays at 0!
      mockScrollHeight = 1360
      fireEvent.click(screen.getByTestId('add-item'))
      expect(roObservers.length).toBe(observerCountAfterMount)
      expect(outerScrollTop).toBe(0)

      // Real size change on content while outer is yielded -> outer still stays at 0!
      act(() => {
        for (const obs of roObservers) {
          obs.cb(obs.targets.map((target) => ({
            target,
            contentRect: { width: 390, height: target === outer ? outerClientHeight : innerBoxHeight + 60 } as DOMRectReadOnly,
          } as ResizeObserverEntry)))
        }
      })
      expect(outerScrollTop).toBe(0)

      // User scrolls outer DOWN past the thread (to reply box below; listBottom < visibleTop) -> stays yielded!
      outerScrollTop = 480
      fireEvent.scroll(outer)
      fakeVv.height = 340
      act(() => {
        fakeVv.dispatchEvent(new Event('resize'))
      })
      expect(outerScrollTop).toBe(480)

      // Explicit send (scrollToBottom) DOES re-engage outer and bring latest message back into view.
      fireEvent.click(screen.getByTestId('force-bottom'))
      expect(outerScrollTop).toBeLessThan(480)
      expect(outerScrollTop).toBeGreaterThan(0)

      // R4-01 cleanup: restores original overflowAnchor on unmount.
      unmount()
      expect(outer.style.overflowAnchor).toBe('')
    } finally {
      rectSpy.mockRestore()
      if (origScrollTopDesc) Object.defineProperty(HTMLElement.prototype, 'scrollTop', origScrollTopDesc)
      else delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop
    }
  })

  it('R2-02: short document-scroll list natural growth (1 -> 2 items) re-aligns outer window while anchored', () => {
    const fakeVv = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number }
    fakeVv.height = 568
    fakeVv.offsetTop = 0
    fakeVv.scale = 1
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const origInnerHeight = window.innerHeight
    const origScrollYDesc = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const origScrollTo = window.scrollTo
    const origRect = HTMLElement.prototype.getBoundingClientRect

    let currentScrollY = 0
    let listHeight = 120
    const listDocTop = 636 // 1st msg bottom = 756 -> initial scrollY = 756 - 560 = 196
    const docScrollHeight = 1200

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 })
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    window.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
      const next = typeof opts === 'object' && opts !== null ? (opts.top ?? currentScrollY) : (typeof y === 'number' ? y : currentScrollY)
      currentScrollY = Math.max(0, Math.min(docScrollHeight - 568, next))
    }) as typeof window.scrollTo

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const tid = this.getAttribute?.('data-testid')
      if (tid === 'thread-scroll') {
        const top = listDocTop - currentScrollY
        return { x: 0, y: top, top, left: 0, right: 320, bottom: top + listHeight, width: 320, height: listHeight, toJSON: () => ({}) } as DOMRect
      }
      if (tid && tid.startsWith('short-msg-')) {
        const bottom = listDocTop - currentScrollY + listHeight
        return { x: 0, y: bottom - 90, top: bottom - 90, left: 0, right: 320, bottom, width: 320, height: 90, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return docScrollHeight
        return listHeight
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return 568
        return listHeight
      },
    })

    function ShortTicketHarness() {
      const [items, setItems] = useState([1])
      const { scrollRef, contentRef, onScroll } = useChatBottomAnchor({
        scopeKey: 'u1:SHORT-1',
        itemCount: items.length,
        lastItemKey: items[items.length - 1],
      })
      return (
        <div>
          <div ref={scrollRef} onScroll={onScroll} data-testid="thread-scroll">
            <ul ref={contentRef as unknown as React.RefObject<HTMLUListElement>}>
              {items.map((id) => (
                <li key={id} data-testid={`short-msg-${id}`}>msg-{id}</li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            data-testid="append-msg"
            onClick={() => {
              listHeight = 232 // +112px growth pushes msg #2 bottom from 560 to 672 > 568
              setItems((prev) => [...prev, prev.length + 1])
            }}
          >
            append
          </button>
        </div>
      )
    }

    try {
      render(<ShortTicketHarness />)
      expect(currentScrollY).toBe(196)
      // New message arrives while user has NOT scrolled -> outer window advances so msg #2 sits <= 560!
      fireEvent.click(screen.getByTestId('append-msg'))
      expect(currentScrollY).toBe(308)
      const msg2Bottom = listDocTop - currentScrollY + listHeight
      expect(msg2Bottom).toBeLessThanOrEqual(560)
    } finally {
      rectSpy.mockRestore()
      window.scrollTo = origScrollTo
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (origScrollYDesc) Object.defineProperty(window, 'scrollY', origScrollYDesc)
      else delete (window as { scrollY?: number }).scrollY
    }
  })

  it('R3-02: shrinking outer height below current viewport when prev.scrollTop <= newMaxScroll never swallows a small user scroll-up', () => {
    const fakeVv = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number }
    fakeVv.height = 568
    fakeVv.offsetTop = 0
    fakeVv.scale = 1
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const origInnerHeight = window.innerHeight
    const origScrollYDesc = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const origScrollTo = window.scrollTo
    const origRect = HTMLElement.prototype.getBoundingClientRect

    let currentScrollY = 0
    let docScrollHeight = 1543 // maxScroll = 975
    const listDocTop = 748 // initial bottom = 948 -> initial scrollY = 948 - 560 = 388
    const listHeight = 200

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 })
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    window.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
      const next = typeof opts === 'object' && opts !== null ? (opts.top ?? currentScrollY) : (typeof y === 'number' ? y : currentScrollY)
      currentScrollY = Math.max(0, Math.min(docScrollHeight - window.innerHeight, next))
    }) as typeof window.scrollTo

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const tid = this.getAttribute?.('data-testid')
      if (tid === 'thread-scroll') {
        const top = listDocTop - currentScrollY
        return { x: 0, y: top, top, left: 0, right: 320, bottom: top + listHeight, width: 320, height: listHeight, toJSON: () => ({}) } as DOMRect
      }
      if (tid === 'r302-msg') {
        const bottom = listDocTop - currentScrollY + listHeight
        return { x: 0, y: bottom - 80, top: bottom - 80, left: 0, right: 320, bottom, width: 320, height: 80, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return docScrollHeight
        return listHeight
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return window.innerHeight
        return listHeight
      },
    })

    function ClampHarness() {
      const { scrollRef, contentRef, onScroll } = useChatBottomAnchor({
        scopeKey: 'u1:R302',
        itemCount: 1,
        lastItemKey: 1,
      })
      return (
        <div ref={scrollRef} onScroll={onScroll} data-testid="thread-scroll">
          <ul ref={contentRef as unknown as React.RefObject<HTMLUListElement>}>
            <li data-testid="r302-msg">msg-1</li>
          </ul>
        </div>
      )
    }

    try {
      render(<ClampHarness />)
      expect(currentScrollY).toBe(388)

      // Reply box below thread shrinks by 100px (maxScroll 975 -> 875), still far above scrollY=388.
      docScrollHeight = 1443
      // User wheels UP 16px (388 -> 372).
      currentScrollY = 372
      fireEvent.scroll(window)

      // Viewport height shrinks 568 -> 530 -> MUST NOT snap back down!
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 530 })
      fakeVv.height = 530
      act(() => {
        fakeVv.dispatchEvent(new Event('resize'))
      })
      expect(currentScrollY).toBe(372)
    } finally {
      rectSpy.mockRestore()
      window.scrollTo = origScrollTo
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (origScrollYDesc) Object.defineProperty(window, 'scrollY', origScrollYDesc)
      else delete (window as { scrollY?: number }).scrollY
    }
  })

  it('R3-04: real growth occurring before the VERY FIRST ResizeObserver delivery is detected and re-pinned', () => {
    type EntryCb = (entries: ResizeObserverEntry[]) => void
    const roObservers: Array<{ cb: EntryCb; targets: Element[] }> = []
    class FirstCallbackGrowthRO {
      private readonly cb: EntryCb
      private readonly targets: Element[] = []
      constructor(cb: EntryCb) {
        this.cb = cb
        roObservers.push({ cb, targets: this.targets })
      }
      observe(target: Element) {
        this.targets.push(target)
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FirstCallbackGrowthRO as unknown as typeof ResizeObserver

    const fakeVv = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number }
    fakeVv.height = 568
    fakeVv.offsetTop = 0
    fakeVv.scale = 1
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })

    const origInnerHeight = window.innerHeight
    const origScrollYDesc = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const origScrollTo = window.scrollTo
    const origRect = HTMLElement.prototype.getBoundingClientRect

    let currentScrollY = 0
    let contentHeight = 180
    let innerScrollH = 180
    const listDocTop = 580 // initial bottom = 760 -> scrollY = 200
    const docScrollHeight = 1400

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 })
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentScrollY })
    window.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
      const next = typeof opts === 'object' && opts !== null ? (opts.top ?? currentScrollY) : (typeof y === 'number' ? y : currentScrollY)
      currentScrollY = Math.max(0, Math.min(docScrollHeight - 568, next))
    }) as typeof window.scrollTo

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const tid = this.getAttribute?.('data-testid')
      if (tid === 'thread-scroll' || tid === 'thread-content') {
        const top = listDocTop - currentScrollY
        return { x: 0, y: top, top, left: 0, right: 320, bottom: top + contentHeight, width: 320, height: contentHeight, toJSON: () => ({}) } as DOMRect
      }
      if (tid === 'r304-msg') {
        const bottom = listDocTop - currentScrollY + contentHeight
        return { x: 0, y: bottom - 80, top: bottom - 80, left: 0, right: 320, bottom, width: 320, height: 80, toJSON: () => ({}) } as DOMRect
      }
      return origRect.call(this)
    })

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return docScrollHeight
        return innerScrollH
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this === document.documentElement || this === document.body) return 568
        return 180
      },
    })

    function EarlyGrowthHarness() {
      const { scrollRef, contentRef, onScroll } = useChatBottomAnchor({
        scopeKey: 'u1:R304',
        itemCount: 1,
        lastItemKey: 1,
      })
      return (
        <div ref={scrollRef} onScroll={onScroll} data-testid="thread-scroll">
          <ul ref={contentRef as unknown as React.RefObject<HTMLUListElement>} data-testid="thread-content">
            <li data-testid="r304-msg">msg-1</li>
          </ul>
        </div>
      )
    }

    try {
      render(<EarlyGrowthHarness />)
      const scrollEl = screen.getByTestId('thread-scroll')
      expect(scrollEl.scrollTop).toBe(180)
      expect(currentScrollY).toBe(200)

      // Content grows by +64px BEFORE the very first ResizeObserver callback fires!
      contentHeight = 244
      innerScrollH = 244
      act(() => {
        for (const obs of roObservers) {
          obs.cb(obs.targets.map((target) => ({
            target,
            contentRect: { width: 320, height: contentHeight } as DOMRectReadOnly,
          } as ResizeObserverEntry)))
        }
      })
      // MUST NOT skip the first RO callback when real size/scrollHeight changed!
      expect(scrollEl.scrollTop).toBe(244)
      expect(currentScrollY).toBe(264)
    } finally {
      rectSpy.mockRestore()
      window.scrollTo = origScrollTo
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      if (origScrollYDesc) Object.defineProperty(window, 'scrollY', origScrollYDesc)
      else delete (window as { scrollY?: number }).scrollY
    }
  })
})
