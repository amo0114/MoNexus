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
})
