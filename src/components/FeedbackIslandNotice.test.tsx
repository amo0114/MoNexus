import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeedbackIslandNotice, { type FeedbackIslandItem } from './FeedbackIslandNotice'

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduced : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture' | 'pointerenter' | 'pointerleave',
  clientY: number,
  options: { pointerId?: number; isPrimary?: boolean; pointerType?: string } = {},
) {
  const domType = type === 'pointerenter' ? 'pointerover' : type === 'pointerleave' ? 'pointerout' : type
  const event = new MouseEvent(domType, { bubbles: true, cancelable: true, clientX: 180, clientY, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    isPrimary: { value: options.isPrimary ?? true },
    pointerType: { value: options.pointerType ?? 'touch' },
  })
  fireEvent(target, event)
}

const ERROR_NOTICE: FeedbackIslandItem = {
  id: 101,
  tone: 'error',
  message: '不能为自己的评价或本店评价投票',
}

describe('FeedbackIslandNotice', () => {
  const originalMatchMedia = window.matchMedia
  const originalResizeObserver = globalThis.ResizeObserver

  beforeEach(() => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
    globalThis.ResizeObserver = originalResizeObserver
    document.documentElement.style.removeProperty('--feedback-island-bottom')
    vi.restoreAllMocks()
  })

  it('renders full error text with alert announcement, calls onPresented once, and dismisses via button or Escape', () => {
    const onVisibleChange = vi.fn()
    const onPresented = vi.fn()
    const onDismiss = vi.fn()

    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={onVisibleChange}
        onPresented={onPresented}
        onDismiss={onDismiss}
      />,
    )

    const panel = screen.getByTestId('feedback-island-notice')
    expect(panel).toHaveAttribute('data-tone', 'error')
    expect(panel).toHaveAttribute('data-placement', 'navbar')
    expect(screen.getByTestId('feedback-island-body')).toHaveTextContent('不能为自己的评价或本店评价投票')
    expect(screen.getByRole('alert')).toHaveTextContent('错误：不能为自己的评价或本店评价投票')
    expect(screen.getByRole('status')).toHaveTextContent('')
    expect(onVisibleChange).toHaveBeenCalledWith(true)
    expect(onPresented).toHaveBeenCalledTimes(1)
    expect(onPresented).toHaveBeenCalledWith(101)

    // Rerendering same ID must not re-fire onPresented
    rerender(
      <FeedbackIslandNotice
        notice={{ ...ERROR_NOTICE }}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={onVisibleChange}
        onPresented={onPresented}
        onDismiss={onDismiss}
      />,
    )
    expect(onPresented).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('feedback-island-dismiss'))
    expect(onDismiss).toHaveBeenCalledWith(101)

    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('routes non-error tones through polite status region and renders in-flow in search placement without grabber', () => {
    render(
      <FeedbackIslandNotice
        notice={{ id: 202, tone: 'warning', message: '支付窗口可能被浏览器拦截，请允许弹窗后重试。' }}
        suppressed={false}
        placement="search"
        announcement="注意：支付窗口可能被浏览器拦截，请允许弹窗后重试。"
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('注意：支付窗口可能被浏览器拦截，请允许弹窗后重试。')
    expect(screen.getByRole('alert')).toHaveTextContent('')
    expect(screen.queryByTestId('feedback-island-grabber')).toBeNull()
    expect(document.documentElement.style.getPropertyValue('--feedback-island-bottom')).toBe('')
  })

  it('dismisses on upward swipe past threshold, snaps back on pointercancel, and yields to scrollable text body', () => {
    const onDismiss = vi.fn()
    render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={onDismiss}
      />,
    )

    const panel = screen.getByTestId('feedback-island-notice')
    const body = screen.getByTestId('feedback-island-body')
    const grabber = screen.getByTestId('feedback-island-grabber')

    // 1. pointercancel after crossing threshold must NOT dismiss and must clear transform
    dispatchPointer(panel, 'pointerdown', 120)
    dispatchPointer(panel, 'pointermove', 60)
    expect(panel.style.transform).toBe('translate3d(0, -60px, 0)')
    dispatchPointer(panel, 'pointercancel', 60)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(panel.style.transform).toBe('')

    // 2. When text body overflows vertically, touch inside body does not capture swipe
    Object.defineProperty(body, 'scrollHeight', { value: 320, configurable: true })
    Object.defineProperty(body, 'clientHeight', { value: 120, configurable: true })
    dispatchPointer(body, 'pointerdown', 120)
    dispatchPointer(body, 'pointermove', 50)
    expect(panel.style.transform).toBe('')
    dispatchPointer(body, 'pointerup', 50)
    expect(onDismiss).not.toHaveBeenCalled()

    // 3. Swiping up on grabber still dismisses even when body is scrollable
    dispatchPointer(grabber, 'pointerdown', 120)
    dispatchPointer(grabber, 'pointermove', 70)
    expect(panel.style.transform).toBe('translate3d(0, -50px, 0)')
    dispatchPointer(grabber, 'pointerup', 70)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledWith(101)
  })

  it('pauses and resumes interaction callback across mouse hover, focus, and touch press, and respects reduced motion exit', () => {
    const onInteractingChange = vi.fn()
    const onVisibleChange = vi.fn()
    mockReducedMotion(true)

    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange}
        onDismiss={vi.fn()}
        onInteractingChange={onInteractingChange}
      />,
    )

    const panel = screen.getByTestId('feedback-island-notice')
    const dismissBtn = screen.getByTestId('feedback-island-dismiss')

    // Mouse hover pauses & resumes
    dispatchPointer(panel, 'pointerenter', 100, { pointerType: 'mouse' })
    expect(onInteractingChange).toHaveBeenLastCalledWith(true)
    dispatchPointer(panel, 'pointerleave', 100, { pointerType: 'mouse' })
    expect(onInteractingChange).toHaveBeenLastCalledWith(false)

    // Focus pauses & blur resumes
    fireEvent.focus(dismissBtn)
    expect(onInteractingChange).toHaveBeenLastCalledWith(true)
    fireEvent.blur(dismissBtn)
    expect(onInteractingChange).toHaveBeenLastCalledWith(false)

    // Touch press pauses & pointerup resumes
    dispatchPointer(panel, 'pointerdown', 100, { pointerType: 'touch' })
    expect(onInteractingChange).toHaveBeenLastCalledWith(true)
    dispatchPointer(panel, 'pointerup', 100, { pointerType: 'touch' })
    expect(onInteractingChange).toHaveBeenLastCalledWith(false)

    // Reduced-motion close clears panel on 0ms timer
    rerender(
      <FeedbackIslandNotice
        notice={null}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange}
        onDismiss={vi.fn()}
        onInteractingChange={onInteractingChange}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(0)
    })
    expect(screen.queryByTestId('feedback-island-notice')).toBeNull()
    expect(onVisibleChange).toHaveBeenLastCalledWith(false)
  })

  it('tears down immediately when suppressed and resets interaction state', () => {
    const onInteractingChange = vi.fn()
    const onVisibleChange = vi.fn()

    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={onVisibleChange}
        onDismiss={vi.fn()}
        onInteractingChange={onInteractingChange}
      />,
    )

    dispatchPointer(screen.getByTestId('feedback-island-notice'), 'pointerdown', 100)
    expect(onInteractingChange).toHaveBeenLastCalledWith(true)

    rerender(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={onVisibleChange}
        onDismiss={vi.fn()}
        onInteractingChange={onInteractingChange}
      />,
    )

    expect(screen.queryByTestId('feedback-island-notice')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('')
    expect(onVisibleChange).toHaveBeenLastCalledWith(false)
    expect(onInteractingChange).toHaveBeenLastCalledWith(false)
  })

  it('fires onPresented only after panel exists in DOM, dedupes onVisibleChange on reopen/unmount, and preserves exit deadline across callback replacement', () => {
    let panelExistedAtPresent = false
    const onPresented = vi.fn(() => {
      panelExistedAtPresent = Boolean(document.querySelector('[data-testid="feedback-island-notice"]'))
    })
    const onVisibleChange1 = vi.fn()
    const onVisibleChange2 = vi.fn()

    const { rerender, unmount } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange1}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )

    expect(onPresented).toHaveBeenCalledTimes(1)
    expect(panelExistedAtPresent).toBe(true)
    expect(onVisibleChange1).toHaveBeenCalledTimes(1)
    expect(onVisibleChange1).toHaveBeenCalledWith(true)

    // Begin exit, reopen within 220ms -> no redundant true
    rerender(
      <FeedbackIslandNotice
        notice={null}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange1}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(100)
    })
    rerender(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange1}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )
    expect(onVisibleChange1).toHaveBeenCalledTimes(1)

    // Exit, then replace onVisibleChange 140ms into exit -> deadline stays 220ms total (80ms remaining)
    rerender(
      <FeedbackIslandNotice
        notice={null}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange1}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(140)
    })
    rerender(
      <FeedbackIslandNotice
        notice={null}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange2}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(80)
    })
    expect(screen.queryByTestId('feedback-island-notice')).toBeNull()
    expect(onVisibleChange2).toHaveBeenCalledWith(false)

    // Reopen and unmount while visible -> emits false on unmount
    rerender(
      <FeedbackIslandNotice
        notice={{ id: 102, tone: 'error', message: '新错误' }}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={onVisibleChange2}
        onPresented={onPresented}
        onDismiss={vi.fn()}
      />,
    )
    expect(onVisibleChange2).toHaveBeenLastCalledWith(true)
    unmount()
    expect(onVisibleChange2).toHaveBeenLastCalledWith(false)
  })

  it('never double-inserts same text when tone changes on same ID', () => {
    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('错误：不能为自己的评价或本店评价投票')
    expect(screen.getByRole('status')).toHaveTextContent('')

    rerender(
      <FeedbackIslandNotice
        notice={{ ...ERROR_NOTICE, tone: 'warning' }}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('pauses when holding close button on touch and preserves active press across onInteractingChange replacement', () => {
    const onInteracting1 = vi.fn()
    const onInteracting2 = vi.fn()

    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
        onInteractingChange={onInteracting1}
      />,
    )

    // Holding close button pauses expiry and releases cleanly
    const closeBtn = screen.getByTestId('feedback-island-dismiss')
    dispatchPointer(closeBtn, 'pointerdown', 100, { pointerId: 3, pointerType: 'touch' })
    expect(onInteracting1).toHaveBeenLastCalledWith(true)
    dispatchPointer(window as unknown as Element, 'pointerup', 100, { pointerId: 3, pointerType: 'touch' })
    expect(onInteracting1).toHaveBeenLastCalledWith(false)

    // Replacing onInteractingChange mid-press does not emit false early or drop release listener
    const panel = screen.getByTestId('feedback-island-notice')
    dispatchPointer(panel, 'pointerdown', 100, { pointerId: 4, pointerType: 'touch' })
    expect(onInteracting1).toHaveBeenLastCalledWith(true)

    rerender(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
        onInteractingChange={onInteracting2}
      />,
    )
    expect(onInteracting1).toHaveBeenLastCalledWith(true)
    expect(onInteracting2).not.toHaveBeenCalled()

    dispatchPointer(panel, 'pointerup', 100, { pointerId: 4, pointerType: 'touch' })
    expect(onInteracting2).toHaveBeenCalledWith(false)
  })

  it('supports 10px fast upward flick, aborts drag on navbar->search change, and resets swipe offset on rapid same-ID reopen', () => {
    const onDismiss = vi.fn()
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={onDismiss}
      />,
    )

    const panel = screen.getByTestId('feedback-island-notice')

    // 1. 10px upward flick in 10ms (-1.0 px/ms <= -0.45 px/ms) dismisses
    dispatchPointer(panel, 'pointerdown', 120, { pointerId: 5 })
    now = 1010
    dispatchPointer(panel, 'pointermove', 110, { pointerId: 5 })
    now = 1020
    dispatchPointer(panel, 'pointerup', 110, { pointerId: 5 })
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // 2. Swipe-dismiss at -45px, close, rapidly reopen same ID before 220ms -> --feedback-drag-y resets to 0px
    dispatchPointer(panel, 'pointerdown', 120, { pointerId: 6 })
    now = 1200
    dispatchPointer(panel, 'pointermove', 75, { pointerId: 6 })
    now = 1220
    dispatchPointer(panel, 'pointerup', 75, { pointerId: 6 })
    expect(panel.style.getPropertyValue('--feedback-drag-y')).toBe('-45px')

    rerender(
      <FeedbackIslandNotice
        notice={null}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={onDismiss}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(100)
    })
    rerender(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={onDismiss}
      />,
    )
    expect(screen.getByTestId('feedback-island-notice').style.getPropertyValue('--feedback-drag-y')).toBe('0px')

    // 3. Start 45px drag in navbar, switch placement to search, then release -> must NOT dismiss
    onDismiss.mockClear()
    const currentPanel = screen.getByTestId('feedback-island-notice')
    dispatchPointer(currentPanel, 'pointerdown', 120, { pointerId: 7 })
    now = 1300
    dispatchPointer(currentPanel, 'pointermove', 75, { pointerId: 7 })
    rerender(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="search"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={onDismiss}
      />,
    )
    dispatchPointer(screen.getByTestId('feedback-island-notice'), 'pointerup', 75, { pointerId: 7 })
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('emits only [true] when mounted open under React StrictMode and emits [false] on real unmount', () => {
    const onVisibleChange = vi.fn()
    const { unmount } = render(
      <StrictMode>
        <FeedbackIslandNotice
          notice={ERROR_NOTICE}
          suppressed={false}
          placement="navbar"
          announcement="错误：不能为自己的评价或本店评价投票"
          onVisibleChange={onVisibleChange}
          onDismiss={vi.fn()}
        />
      </StrictMode>,
    )

    expect(onVisibleChange.mock.calls).toEqual([[true]])
    expect(screen.getByTestId('feedback-island-body')).toHaveAttribute('data-scrollable', 'false')

    unmount()
    expect(onVisibleChange.mock.calls).toEqual([[true], [false]])
  })

  it('emits false for both visibility and interaction when an ancestor section unmounts', () => {
    const onVisibleChange = vi.fn()
    const onInteractingChange = vi.fn()

    const { rerender } = render(
      <StrictMode>
        <section>
          <FeedbackIslandNotice
            notice={ERROR_NOTICE}
            suppressed={false}
            placement="navbar"
            announcement="错误：不能为自己的评价或本店评价投票"
            onVisibleChange={onVisibleChange}
            onDismiss={vi.fn()}
            onInteractingChange={onInteractingChange}
          />
        </section>
      </StrictMode>,
    )

    fireEvent.focus(screen.getByTestId('feedback-island-dismiss'))
    expect(onVisibleChange.mock.calls).toEqual([[true]])
    expect(onInteractingChange.mock.calls).toEqual([[true]])

    // Remove enclosing <section> in one React update
    rerender(<StrictMode>{null}</StrictMode>)
    expect(onVisibleChange.mock.calls).toEqual([[true], [false]])
    expect(onInteractingChange.mock.calls).toEqual([[true], [false]])
  })

  it('mutates the alert live region when a new error ID arrives with identical announcement text', () => {
    const { rerender } = render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )

    const alertRegion = screen.getByRole('alert')
    const firstChild = alertRegion.firstElementChild
    expect(firstChild).not.toBeNull()
    expect(alertRegion).toHaveTextContent('错误：不能为自己的评价或本店评价投票')

    rerender(
      <FeedbackIslandNotice
        notice={{ ...ERROR_NOTICE, id: 102 }}
        suppressed={false}
        placement="navbar"
        announcement="错误：不能为自己的评价或本店评价投票"
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )

    expect(alertRegion.firstElementChild).not.toBe(firstChild)
    expect(alertRegion).toHaveTextContent('错误：不能为自己的评价或本店评价投票')
  })

  it('keeps interacting paused across pointercancel while a touch remains active until touchend', () => {
    const onInteractingChange = vi.fn()
    render(
      <FeedbackIslandNotice
        notice={ERROR_NOTICE}
        suppressed={false}
        placement="navbar"
        announcement=""
        onVisibleChange={vi.fn()}
        onDismiss={vi.fn()}
        onInteractingChange={onInteractingChange}
      />,
    )

    const body = screen.getByTestId('feedback-island-body')
    Object.defineProperty(body, 'scrollHeight', { value: 320, configurable: true })
    Object.defineProperty(body, 'clientHeight', { value: 120, configurable: true })

    fireEvent.touchStart(body, { touches: [{ identifier: 1 }] })
    dispatchPointer(body, 'pointerdown', 120, { pointerId: 9, pointerType: 'touch' })
    expect(onInteractingChange.mock.calls).toEqual([[true]])

    // Native scroll takeover emits pointercancel while finger is still down
    dispatchPointer(window as unknown as Element, 'pointercancel', 80, { pointerId: 9, pointerType: 'touch' })
    expect(onInteractingChange.mock.calls).toEqual([[true]])

    // Lifting the finger emits touchend with 0 remaining touches -> resumes expiry
    const touchEnd = new Event('touchend', { bubbles: true })
    Object.defineProperty(touchEnd, 'touches', { value: [] })
    window.dispatchEvent(touchEnd)
    expect(onInteractingChange.mock.calls).toEqual([[true], [false]])

    // Lifting the panel touch while a separate outside touch stays down resumes expiry immediately
    onInteractingChange.mockClear()
    fireEvent.touchStart(body, {
      changedTouches: [{ identifier: 10 }],
      touches: [{ identifier: 10 }],
    })
    expect(onInteractingChange.mock.calls).toEqual([[true]])
    const panelLiftWithOutsideActive = new Event('touchend', { bubbles: true })
    Object.defineProperty(panelLiftWithOutsideActive, 'changedTouches', { value: [{ identifier: 10 }] })
    Object.defineProperty(panelLiftWithOutsideActive, 'touches', { value: [{ identifier: 99 }] })
    window.dispatchEvent(panelLiftWithOutsideActive)
    expect(onInteractingChange.mock.calls).toEqual([[true], [false]])
  })
})
