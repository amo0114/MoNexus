import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import OrderSuccessIsland from './OrderSuccessIsland'
import { type IslandNotice, useAppStore } from '../stores/appStore'

const motion = vi.hoisted(() => ({ reduced: false }))
vi.mock('../hooks/useMediaQuery', () => ({ useMediaQuery: () => motion.reduced }))
const success: IslandNotice = { id: 1, kind: 'order_success', type: 'success', title: '兑换成功', message: '兑换成功' }
const callbacks = { onOpenChange: vi.fn(), onHeightChange: vi.fn(), onPhaseChange: vi.fn() }
let confirmationClock: string

beforeEach(() => {
  vi.useFakeTimers()
  confirmationClock = '800ms'
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const original = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = original(element)
    const get = style.getPropertyValue.bind(style)
    const clocks: Record<string, string> = { '--order-island-spin': '800ms', '--order-island-confirm': confirmationClock, '--order-island-close': '350ms' }
    style.getPropertyValue = (name) => clocks[name] ?? get(name)
    return style
  })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); motion.reduced = false })

describe('order confirmation presentation', () => {
  it('pauses confirmation and details expiry while hidden or obscured', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const notice = { ...success, durationMs: 2400 }
    useAppStore.setState({ islandNotice: notice, islandQueue: [] })
    const view = render(<OrderSuccessIsland {...callbacks} notice={notice} obscured={false} />)
    const layer = view.container.firstChild
    act(() => vi.advanceTimersByTime(40))
    fireEvent.animationIteration(view.container.querySelector('.order-island-spinner')!)
    act(() => vi.advanceTimersByTime(200))

    const setVisibility = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state)
      act(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(60_000))
    expect(layer).toHaveAttribute('data-phase', 'confirmed')
    setVisibility('visible')
    act(() => vi.advanceTimersByTime(599))
    expect(layer).toHaveAttribute('data-phase', 'confirmed')
    act(() => vi.advanceTimersByTime(1))
    expect(layer).toHaveAttribute('data-phase', 'details')

    act(() => vi.advanceTimersByTime(600))
    view.rerender(<OrderSuccessIsland {...callbacks} notice={notice} obscured />)
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(60_000))
    view.rerender(<OrderSuccessIsland {...callbacks} notice={notice} obscured={false} />)
    act(() => vi.advanceTimersByTime(60_000))
    expect(useAppStore.getState().islandNotice).toBe(notice)

    setVisibility('visible')
    act(() => vi.advanceTimersByTime(1799))
    expect(useAppStore.getState().islandNotice).toBe(notice)
    act(() => vi.advanceTimersByTime(1))
    expect(useAppStore.getState().islandNotice).toBeNull()
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reaches details for an accepted order even if no animation event arrives', () => {
    const { container } = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    expect(container.firstChild).toHaveAttribute('data-phase', 'processing')
    act(() => vi.advanceTimersByTime(1600))
    expect(container.firstChild).toHaveAttribute('data-phase', 'confirmed')
    act(() => vi.advanceTimersByTime(800))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
  })

  it('uses the default confirmation duration when the CSS value is unavailable', () => {
    confirmationClock = ''
    const { container } = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    fireEvent.animationIteration(container.querySelector('.order-island-spinner')!)
    act(() => vi.advanceTimersByTime(799))
    expect(container.firstChild).toHaveAttribute('data-phase', 'confirmed')
    act(() => vi.advanceTimersByTime(1))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
  })

  it('never confirms an unresolved request, including after replacing a successful notice', () => {
    const { container, rerender } = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    rerender(<OrderSuccessIsland {...callbacks} notice={{ ...success, id: 2, kind: 'order_processing', type: 'info' }} obscured={false} />)
    act(() => vi.advanceTimersByTime(4000))
    fireEvent.animationIteration(container.querySelector('.order-island-spinner')!)
    expect(container.firstChild).toHaveAttribute('data-phase', 'processing')
  })

  it('still uses the normal animation boundary and cancels its fallback', () => {
    const { container } = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    fireEvent.animationIteration(container.querySelector('.order-island-spinner')!)
    expect(container.firstChild).toHaveAttribute('data-phase', 'confirmed')
    act(() => vi.advanceTimersByTime(800))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
    act(() => vi.advanceTimersByTime(1600))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
  })

  it('skips celebration in reduced motion but not the server confirmation requirement', () => {
    motion.reduced = true
    const { container, rerender } = render(<OrderSuccessIsland {...callbacks} notice={{ ...success, kind: 'order_processing' }} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    expect(container.firstChild).toHaveAttribute('data-phase', 'processing')
    rerender(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
  })

  it('keeps the shell active while outgoing details fade out and hides immediately when obscured', () => {
    const onOpenChange = vi.fn()
    const { container, rerender } = render(
      <OrderSuccessIsland {...callbacks} onOpenChange={onOpenChange} notice={success} obscured={false} />,
    )
    act(() => vi.advanceTimersByTime(40))
    fireEvent.animationIteration(container.querySelector('.order-island-spinner')!)
    act(() => vi.advanceTimersByTime(800))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
    expect(container.firstChild).toHaveAttribute('data-open', 'true')
    expect(onOpenChange).toHaveBeenLastCalledWith(true)

    // Obscured (e.g. urgent feedback interruption) releases the shell and hides
    // detail content immediately without waiting for the 120ms exit fade.
    onOpenChange.mockClear()
    rerender(<OrderSuccessIsland {...callbacks} onOpenChange={onOpenChange} notice={success} obscured />)
    expect(container.firstChild).toHaveAttribute('data-obscured', 'true')
    expect(container.firstChild).toHaveAttribute('data-open', 'false')
    expect(onOpenChange).toHaveBeenLastCalledWith(false)

    // Resume into details, then dismiss normally: shell stays open during 120ms fade.
    rerender(<OrderSuccessIsland {...callbacks} onOpenChange={onOpenChange} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
    expect(container.firstChild).toHaveAttribute('data-open', 'true')
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    onOpenChange.mockClear()

    rerender(<OrderSuccessIsland {...callbacks} onOpenChange={onOpenChange} notice={null} obscured={false} />)
    expect(container.firstChild).toHaveAttribute('data-open', 'false')
    expect(container.querySelector('.order-island-panel')).not.toBeNull()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)

    act(() => vi.advanceTimersByTime(119))
    expect(onOpenChange).not.toHaveBeenCalledWith(false)

    act(() => vi.advanceTimersByTime(1))
    expect(container.querySelector('.order-island-panel')).toBeNull()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('keeps detail buttons disabled until the shell finishes expanding, except under reduced motion', () => {
    const { container, unmount } = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    fireEvent.animationIteration(container.querySelector('.order-island-spinner')!)
    act(() => vi.advanceTimersByTime(800))
    expect(container.firstChild).toHaveAttribute('data-phase', 'details')
    expect(container.querySelector('.order-island-dismiss')).toBeDisabled()
    expect(container.querySelector('.order-island-action')).toBeDisabled()
    act(() => vi.advanceTimersByTime(349))
    expect(container.querySelector('.order-island-dismiss')).toBeDisabled()
    act(() => vi.advanceTimersByTime(1))
    expect(container.querySelector('.order-island-dismiss')).toBeEnabled()
    expect(container.querySelector('.order-island-action')).toBeEnabled()
    unmount()

    motion.reduced = true
    const reducedView = render(<OrderSuccessIsland {...callbacks} notice={success} obscured={false} />)
    act(() => vi.advanceTimersByTime(40))
    expect(reducedView.container.firstChild).toHaveAttribute('data-phase', 'details')
    expect(reducedView.container.querySelector('.order-island-dismiss')).toBeEnabled()
    expect(reducedView.container.querySelector('.order-island-action')).toBeEnabled()
    reducedView.unmount()
  })
})
