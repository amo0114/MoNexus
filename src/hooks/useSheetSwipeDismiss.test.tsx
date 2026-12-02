import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSheetSwipeDismiss, type UseSheetSwipeDismissOptions } from './useSheetSwipeDismiss'

function SwipeHarness(props: UseSheetSwipeDismissOptions) {
  const { dragY, dragging, handleProps, surfaceStyle } = useSheetSwipeDismiss(props)
  return (
    <div data-testid="surface" data-dragy={String(dragY)} data-dragging={String(dragging)} style={surfaceStyle}>
      <div data-testid="handle" {...handleProps} />
    </div>
  )
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  clientY: number,
  options: { pointerId?: number; isPrimary?: boolean; pointerType?: string; timeStamp?: number } = {},
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    isPrimary: { value: options.isPrimary ?? true },
    pointerType: { value: options.pointerType ?? 'touch' },
    ...(options.timeStamp !== undefined ? { timeStamp: { value: options.timeStamp } } : {}),
  })
  fireEvent(target, event)
}

describe('useSheetSwipeDismiss', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('dismisses when dragged down >= 80px, preserves --sheet-drag-y during exit, and resets if close is rejected', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 210)
    expect(surface.dataset.dragy).toBe('110')
    expect(surface.dataset.dragging).toBe('true')
    expect(surface.style.getPropertyValue('--sheet-drag-y')).toBe('110px')

    dispatchPointer(handle, 'pointerup', 210)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(surface.dataset.dragging).toBe('false')
    // Preserved immediately for slideDown keyframe continuity
    expect(surface.style.getPropertyValue('--sheet-drag-y')).toBe('110px')

    // Fallback reset recovers cleanly if parent blocks dismissal
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(surface.dataset.dragy).toBe('0')
    expect(surface.style.cssText).toBe('')
  })

  it('dismisses on a fast downward flick (>= 28px and >= 0.55 px/ms)', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')

    dispatchPointer(handle, 'pointerdown', 100, { timeStamp: 1000 })
    dispatchPointer(handle, 'pointermove', 140, { timeStamp: 1030 }) // 40px / 30ms = 1.33 px/ms
    dispatchPointer(handle, 'pointerup', 140, { timeStamp: 1035 })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('snaps back smoothly via settling phase when slow drag is below threshold', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100, { timeStamp: 1000 })
    dispatchPointer(handle, 'pointermove', 140, { timeStamp: 1300 }) // 40px / 300ms = 0.13 px/ms
    expect(surface.dataset.dragy).toBe('40')

    dispatchPointer(handle, 'pointerup', 140, { timeStamp: 1320 })
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragy).toBe('0')
    expect(surface.style.transition).toContain('transform 220ms')

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(surface.style.cssText).toBe('')
  })

  it('caps upward rubber-band drag at -12px and never dismisses', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 200)
    dispatchPointer(handle, 'pointermove', 50)
    expect(surface.dataset.dragy).toBe('-12')

    dispatchPointer(handle, 'pointerup', 50)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('resets without dismissing on pointercancel and window resize', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 230)
    dispatchPointer(handle, 'pointercancel', 230)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragy).toBe('0')

    act(() => {
      vi.advanceTimersByTime(250)
    })

    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 220)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    dispatchPointer(handle, 'pointerup', 220)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragy).toBe('0')
  })

  it('ignores gestures when disabled and resets when reopened', () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<SwipeHarness onDismiss={onDismiss} disabled />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 240)
    dispatchPointer(handle, 'pointerup', 240)
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragy).toBe('0')

    rerender(<SwipeHarness onDismiss={onDismiss} open disabled={false} />)
    dispatchPointer(handle, 'pointerdown', 100)
    dispatchPointer(handle, 'pointermove', 210)
    dispatchPointer(handle, 'pointerup', 210)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(surface.style.getPropertyValue('--sheet-drag-y')).toBe('110px')

    // Closing preserves drag offset during slideDown; reopening resets to 0
    rerender(<SwipeHarness onDismiss={onDismiss} open={false} disabled={false} />)
    expect(surface.style.getPropertyValue('--sheet-drag-y')).toBe('110px')

    rerender(<SwipeHarness onDismiss={onDismiss} open disabled={false} />)
    expect(surface.dataset.dragy).toBe('0')
    expect(surface.style.cssText).toBe('')
  })
})
