import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import {
  useMerchantReadReceiptDwell,
  type MerchantReceiptCandidate,
  type MerchantReceiptCommitResult,
} from './useMerchantReadReceiptDwell'

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect
}

function Harness({
  scopeKey,
  enabled = true,
  blocked = false,
  candidates,
  containerRect = makeRect(0, 0, 400, 300),
  bubbleRects,
  onCommitReceipt,
  onReceiptIgnored,
}: {
  scopeKey: string | null
  enabled?: boolean
  blocked?: boolean
  candidates: MerchantReceiptCandidate[]
  containerRect?: DOMRect
  bubbleRects: Record<number, DOMRect>
  onCommitReceipt: (id: number) => Promise<MerchantReceiptCommitResult> | MerchantReceiptCommitResult
  onReceiptIgnored?: (id: number) => void
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const { registerMessageElement } = useMerchantReadReceiptDwell({
    scopeKey,
    enabled,
    blocked,
    candidates,
    scrollContainerRef: scrollRef,
    onCommitReceipt,
    onReceiptIgnored,
  })

  return (
    <div
      ref={(el) => {
        scrollRef.current = el
        if (el) {
          el.getBoundingClientRect = () => containerRect
        }
      }}
      style={{ overflowY: 'auto' }}
      data-testid="scroll-container"
    >
      {candidates.map((c) => (
        <div
          key={c.id}
          data-testid={`bubble-${c.id}`}
          ref={(el) => {
            if (el) {
              el.getBoundingClientRect = () => bubbleRects[c.id] ?? makeRect(0, 0, 0, 0)
            }
            registerMessageElement(c.id, el)
          }}
        >
          msg-{c.id}
        </div>
      ))}
    </div>
  )
}

describe('useMerchantReadReceiptDwell (Phase 1 PR 3)', () => {
  const origInnerWidth = window.innerWidth
  const origInnerHeight = window.innerHeight
  const origVisibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  const origElementsFromPoint = document.elementsFromPoint

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true, writable: true })
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    delete (document as { elementsFromPoint?: typeof document.elementsFromPoint }).elementsFromPoint
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true, writable: true })
    Object.defineProperty(window, 'innerHeight', { value: origInnerHeight, configurable: true, writable: true })
    if (origVisibilityDesc) {
      Object.defineProperty(document, 'visibilityState', origVisibilityDesc)
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState
    }
    if (origElementsFromPoint) {
      document.elementsFromPoint = origElementsFromPoint
    } else {
      delete (document as { elementsFromPoint?: typeof document.elementsFromPoint }).elementsFromPoint
    }
  })

  it('commits strictly after >= 800ms continuous 2D visibility and never duplicates', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    render(
      <Harness
        scopeKey="u1:m1:presales:C1"
        candidates={[
          { id: 10, eligible: true },
          { id: 11, eligible: false },
          { id: 12, eligible: true },
        ]}
        bubbleRects={{
          10: makeRect(20, 40, 200, 40),
          11: makeRect(20, 90, 200, 40),
          12: makeRect(20, 140, 200, 40),
        }}
        onCommitReceipt={onCommit}
      />,
    )

    await act(async () => { vi.advanceTimersByTime(790) })
    expect(onCommit).not.toHaveBeenCalled()

    await act(async () => { vi.advanceTimersByTime(20) })
    // Single commit with highest visible eligible message ID (12)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(12)

    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('never commits offscreen, horizontally clipped, or 1px-sliver bubbles until scrolled into 2D view for 800ms', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    const bubbleRects: Record<number, DOMRect> = {
      10: makeRect(20, 320, 200, 40), // below container bottom (300)
      11: makeRect(420, 60, 200, 40), // horizontally outside container right (400)
      12: makeRect(20, 298, 200, 40), // only 2px vertical sliver visible
    }
    render(
      <Harness
        scopeKey="u1:m1:support:T1"
        candidates={[
          { id: 10, eligible: true },
          { id: 11, eligible: true },
          { id: 12, eligible: true },
        ]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )

    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(onCommit).not.toHaveBeenCalled()

    // Scroll bubble 12 cleanly into view
    bubbleRects[12] = makeRect(20, 180, 200, 40)
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(790)
    })
    expect(onCommit).not.toHaveBeenCalled()

    await act(async () => { vi.advanceTimersByTime(20) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(12)
  })

  it('cancels dwell on scroll-away, hidden tab, blocked dialog, or DOM elementsFromPoint occlusion and requires a fresh 800ms', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    const overlay = document.createElement('div')
    document.body.appendChild(overlay)
    let occluded = false
    const bubbleRects: Record<number, DOMRect> = {
      20: makeRect(20, 80, 200, 40),
    }

    const { rerender, getByTestId } = render(
      <Harness
        scopeKey="u1:m1:presales:C2"
        candidates={[{ id: 20, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )
    const bubbleEl = getByTestId('bubble-20')
    document.elementsFromPoint = () => (occluded ? [overlay] : [bubbleEl])

    // 1) Occlusion mid-dwell (at 400ms) resets dwell clock
    await act(async () => { vi.advanceTimersByTime(400) })
    occluded = true
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(onCommit).not.toHaveBeenCalled()

    // Unocclude and wait 500ms (< 800ms) -> then hide tab -> resets clock again
    occluded = false
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(500)
    })
    expect(onCommit).not.toHaveBeenCalled()

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(1000)
    })
    expect(onCommit).not.toHaveBeenCalled()

    // Return to visible tab -> wait 500ms -> open blocking dialog (`blocked=true`)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(500)
    })
    expect(onCommit).not.toHaveBeenCalled()

    rerender(
      <Harness
        scopeKey="u1:m1:presales:C2"
        blocked
        candidates={[{ id: 20, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(onCommit).not.toHaveBeenCalled()

    // Close dialog -> MUST require a full uninterrupted 800ms
    rerender(
      <Harness
        scopeKey="u1:m1:presales:C2"
        blocked={false}
        candidates={[{ id: 20, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(750) })
    expect(onCommit).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(60) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(20)

    overlay.remove()
  })

  it('cancels pending dwell when switching conversations or disabling kill-switch, and tracks staggered new arrivals independently', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    const bubbleRects: Record<number, DOMRect> = {
      10: makeRect(20, 40, 200, 40),
      11: makeRect(20, 100, 200, 40),
    }

    const { rerender } = render(
      <Harness
        scopeKey="u1:m1:presales:CONV-A"
        candidates={[{ id: 10, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )

    // Switch conversation at 600ms (< 800ms) -> CONV-A must NEVER commit
    await act(async () => { vi.advanceTimersByTime(600) })
    rerender(
      <Harness
        scopeKey="u1:m1:presales:CONV-B"
        candidates={[{ id: 10, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )

    // At 500ms into CONV-B, message #11 arrives via cs.sync
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(onCommit).not.toHaveBeenCalled()
    rerender(
      <Harness
        scopeKey="u1:m1:presales:CONV-B"
        candidates={[
          { id: 10, eligible: true },
          { id: 11, eligible: true },
        ]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )

    // At 800ms total for #10 (only 300ms for #11): #10 commits, #11 does not yet
    await act(async () => { vi.advanceTimersByTime(310) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith(10)

    // Turn kill-switch off (enabled=false) before #11 reaches 800ms -> #11 must NEVER commit
    rerender(
      <Harness
        scopeKey="u1:m1:presales:CONV-B"
        enabled={false}
        candidates={[
          { id: 10, eligible: true },
          { id: 11, eligible: true },
        ]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('backs off on transient retryable commit errors and stops on fatal errors', async () => {
    const onCommit = vi
      .fn()
      .mockResolvedValueOnce('retryable')
      .mockResolvedValueOnce('ok')

    render(
      <Harness
        scopeKey="u1:m1:support:T-RETRY"
        candidates={[{ id: 30, eligible: true }]}
        bubbleRects={{ 30: makeRect(20, 40, 200, 40) }}
        onCommitReceipt={onCommit}
      />,
    )

    // First attempt at 800ms fails with 'retryable'
    await act(async () => { vi.advanceTimersByTime(820) })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Does NOT spin tightly during 3000ms cooldown
    await act(async () => { vi.advanceTimersByTime(2500) })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Retries cleanly after cooldown + fresh dwell
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(onCommit).toHaveBeenCalledTimes(2)
    expect(onCommit).toHaveBeenLastCalledWith(30)
  })

  it('permanently halts commits for the current scopeKey after a fatal (404/403) result even across scroll, resize, and re-renders', async () => {
    const onCommit = vi.fn().mockResolvedValue('fatal')
    const bubbleRects = { 40: makeRect(20, 40, 200, 40) }
    const { rerender } = render(
      <Harness
        scopeKey="u1:m1:support:T-404"
        candidates={[{ id: 40, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )

    await act(async () => { vi.advanceTimersByTime(820) })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Subsequent scroll, resize, visibilitychange, and parent re-renders MUST NOT re-submit on halted scope!
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      window.dispatchEvent(new Event('resize'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    rerender(
      <Harness
        scopeKey="u1:m1:support:T-404"
        candidates={[{ id: 40, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Switching to a new scopeKey cleanly re-enables dwell tracking
    onCommit.mockResolvedValue('ok')
    rerender(
      <Harness
        scopeKey="u1:m1:support:T-NEW"
        candidates={[{ id: 41, eligible: true }]}
        bubbleRects={{ 41: makeRect(20, 40, 200, 40) }}
        onCommitReceipt={onCommit}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(820) })
    expect(onCommit).toHaveBeenCalledTimes(2)
    expect(onCommit).toHaveBeenLastCalledWith(41)
  })

  it('P2-02: automatically resumes dwell and commits after a plain DOM overlay is removed without any scroll or resize event', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    const overlay = document.createElement('div')
    document.body.appendChild(overlay)
    let occluded = true

    const { getByTestId } = render(
      <Harness
        scopeKey="u1:m1:support:T-OVERLAY-RECOVER"
        candidates={[{ id: 55, eligible: true }]}
        bubbleRects={{ 55: makeRect(20, 80, 200, 40) }}
        onCommitReceipt={onCommit}
      />,
    )
    const bubbleEl = getByTestId('bubble-55')
    document.elementsFromPoint = () => (occluded ? [overlay] : [bubbleEl])

    // Trigger initial evaluation while occluded -> wait 1200ms -> ZERO commits
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(1200)
    })
    expect(onCommit).not.toHaveBeenCalled()

    // Remove plain DOM overlay WITHOUT firing scroll, resize, or visibilitychange
    occluded = false
    // Must not commit immediately before full 800ms post-unocclusion dwell
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(onCommit).not.toHaveBeenCalled()

    // Within ~250ms poll + 800ms dwell, commits automatically
    await act(async () => { vi.advanceTimersByTime(700) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(55)

    overlay.remove()
  })

  it('R3-P1: blocks dwell under an opaque pointer-events:none overlay painted above the bubble (even when elementsFromPoint hits the bubble) and auto-recovers upon removal', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')
    const clickThroughCover = document.createElement('div')
    Object.assign(clickThroughCover.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      backgroundColor: 'rgb(0, 0, 0)',
      pointerEvents: 'none',
    })
    clickThroughCover.getBoundingClientRect = () => makeRect(0, 0, 1024, 768)

    const transparentWrapper = document.createElement('div')
    Object.assign(transparentWrapper.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483646',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      pointerEvents: 'none',
    })
    transparentWrapper.getBoundingClientRect = () => makeRect(0, 0, 1024, 768)

    const { getByTestId } = render(
      <Harness
        scopeKey="u1:m1:support:T-PTR-NONE-COVER"
        candidates={[{ id: 66, eligible: true }]}
        bubbleRects={{ 66: makeRect(20, 80, 200, 40) }}
        onCommitReceipt={onCommit}
      />,
    )
    const bubbleEl = getByTestId('bubble-66')
    // Simulate real browser CSSOM View: elementsFromPoint skips pointer-events:none elements and returns bubbleEl
    document.elementsFromPoint = () => [bubbleEl]
    document.body.appendChild(transparentWrapper)
    document.body.appendChild(clickThroughCover)

    // Opaque pointer-events:none overlay MUST block commits
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(1400)
    })
    expect(onCommit).not.toHaveBeenCalled()

    // Remove ONLY the opaque cover (transparent pointer-events:none wrapper remains!) WITHOUT scrolling ->
    // MUST NOT falsely block on the transparent wrapper and MUST auto-recover and commit after dwell
    clickThroughCover.remove()
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(onCommit).not.toHaveBeenCalled()

    await act(async () => { vi.advanceTimersByTime(700) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(66)

    transparentWrapper.remove()
  })

  it('R4-P1: blocks dwell under a position:fixed opaque pointer-events:none overlay nested in a 0-height overflow:hidden wrapper, while respecting transformed fixed-CB clipping', async () => {
    const onCommit = vi.fn().mockResolvedValue('ok')

    // 1) Non-transformed 0-height overflow:hidden wrapper does NOT clip a position:fixed descendant
    const plainWrapper = document.createElement('div')
    Object.assign(plainWrapper.style, { height: '0px', overflow: 'hidden' })
    plainWrapper.getBoundingClientRect = () => makeRect(0, 0, 1024, 0)

    const nestedFixedCover = document.createElement('div')
    Object.assign(nestedFixedCover.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      backgroundColor: 'rgb(0, 0, 0)',
      pointerEvents: 'none',
    })
    nestedFixedCover.getBoundingClientRect = () => makeRect(0, 0, 1024, 768)
    plainWrapper.appendChild(nestedFixedCover)

    const { getByTestId } = render(
      <Harness
        scopeKey="u1:m1:support:T-NESTED-FIXED-COVER"
        candidates={[{ id: 77, eligible: true }]}
        bubbleRects={{ 77: makeRect(20, 80, 200, 40) }}
        onCommitReceipt={onCommit}
      />,
    )
    const bubbleEl = getByTestId('bubble-77')
    document.elementsFromPoint = () => [bubbleEl]
    document.body.appendChild(plainWrapper)

    // Nested fixed black cover escapes the 0-height plain wrapper -> MUST block commits
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(1400)
    })
    expect(onCommit).not.toHaveBeenCalled()

    // R5-P1-01: `container-type: inline-size` and `size` do NOT establish a fixed containing block -> MUST still block!
    plainWrapper.style.setProperty('container-type', 'inline-size')
    await act(async () => { vi.advanceTimersByTime(1300) })
    expect(onCommit).not.toHaveBeenCalled()

    plainWrapper.style.setProperty('container-type', 'size')
    await act(async () => { vi.advanceTimersByTime(1300) })
    expect(onCommit).not.toHaveBeenCalled()

    // 2) Making the 0-height wrapper a fixed containing block (`transform: translateZ(0)`) genuinely
    // clips the fixed cover to 0px -> dwell MUST auto-recover and commit without scrolling!
    plainWrapper.style.transform = 'translateZ(0)'
    await act(async () => { vi.advanceTimersByTime(1300) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(77)

    plainWrapper.remove()
  })

  it('Multi-CS P1 (R2-P1-03): halts without looping on ignored outcome, invokes onReceiptIgnored once, and restarts a full 800ms dwell when scopeKey rotates to a new epoch', async () => {
    const onCommit = vi.fn()
      .mockResolvedValueOnce('ignored')
      .mockResolvedValueOnce('ok')
    const onIgnored = vi.fn()
    const bubbleRects: Record<number, DOMRect> = { 88: makeRect(20, 80, 200, 40) }

    const { rerender } = render(
      <Harness
        scopeKey="u1:m1:support:T-EPOCH:0:claim:7:1"
        candidates={[{ id: 88, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
        onReceiptIgnored={onIgnored}
      />,
    )

    await act(async () => { vi.advanceTimersByTime(820) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onIgnored).toHaveBeenCalledTimes(1)
    expect(onIgnored).toHaveBeenCalledWith(88)

    // Must NOT loop-retry while scopeKey stays on the stale epoch
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Server refresh delivers a new publicReceiptEpoch -> scopeKey rotates -> full fresh 800ms dwell!
    rerender(
      <Harness
        scopeKey="u1:m1:support:T-EPOCH:0:claim:7:2"
        candidates={[{ id: 88, eligible: true }]}
        bubbleRects={bubbleRects}
        onCommitReceipt={onCommit}
        onReceiptIgnored={onIgnored}
      />,
    )
    await act(async () => { vi.advanceTimersByTime(750) })
    expect(onCommit).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(80) })
    expect(onCommit).toHaveBeenCalledTimes(2)
    expect(onCommit).toHaveBeenLastCalledWith(88)
  })
})
