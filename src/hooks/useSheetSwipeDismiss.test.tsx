import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSheetSwipeDismiss, type UseSheetSwipeDismissOptions } from './useSheetSwipeDismiss'

function SwipeHarness(props: UseSheetSwipeDismissOptions & { entranceRunning?: boolean }) {
  const { entranceRunning, ...hookProps } = props
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const { dragY, dragging, handleProps, surfaceStyle } = useSheetSwipeDismiss({
    ...hookProps,
    surfaceRef,
  })
  return (
    <div
      ref={(node) => {
        surfaceRef.current = node
        if (node && entranceRunning !== undefined) {
          node.getAnimations = () =>
            entranceRunning
              ? ([{ playState: 'running', animationName: 'slideUp' }] as unknown as Animation[])
              : ([{ playState: 'finished', animationName: 'slideUp' }] as unknown as Animation[])
        }
      }}
      data-testid="surface"
      data-dragy={String(dragY)}
      data-dragging={String(dragging)}
      style={surfaceStyle}
    >
      <div data-testid="handle" {...handleProps} />
    </div>
  )
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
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

  it('does not dismiss when a fast drag pauses motionless before pointerup', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100, { timeStamp: 1000 })
    dispatchPointer(handle, 'pointermove', 141, { timeStamp: 1020 }) // fast move: 2.05 px/ms
    // Hold motionless for 310ms before releasing
    dispatchPointer(handle, 'pointerup', 141, { timeStamp: 1330 })
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragy).toBe('0')
    expect(surface.style.transition).toContain('transform 220ms')
  })

  it('ignores lostpointercapture from a secondary finger and preserves primary drag', () => {
    const onDismiss = vi.fn()
    render(<SwipeHarness onDismiss={onDismiss} />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100, { pointerId: 1, isPrimary: true, timeStamp: 1000 })
    dispatchPointer(handle, 'pointermove', 140, { pointerId: 1, isPrimary: true, timeStamp: 1050 })
    // Second finger touches & lifts, emitting lostpointercapture for pointerId 2
    dispatchPointer(handle, 'pointerdown', 110, { pointerId: 2, isPrimary: false, timeStamp: 1060 })
    dispatchPointer(handle, 'lostpointercapture', 110, { pointerId: 2, isPrimary: false, timeStamp: 1080 })
    expect(surface.dataset.dragging).toBe('true')
    expect(surface.dataset.dragy).toBe('40')

    // Primary finger continues dragging past threshold and dismisses
    dispatchPointer(handle, 'pointermove', 210, { pointerId: 1, isPrimary: true, timeStamp: 1120 })
    dispatchPointer(handle, 'pointerup', 210, { pointerId: 1, isPrimary: true, timeStamp: 1130 })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('ignores grab-handle pointerdown while slideUp entrance animation is still running', () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<SwipeHarness onDismiss={onDismiss} entranceRunning />)
    const handle = screen.getByTestId('handle')
    const surface = screen.getByTestId('surface')

    dispatchPointer(handle, 'pointerdown', 100, { timeStamp: 1000 })
    dispatchPointer(handle, 'pointermove', 220, { timeStamp: 1040 })
    dispatchPointer(handle, 'pointerup', 220, { timeStamp: 1050 })
    expect(onDismiss).not.toHaveBeenCalled()
    expect(surface.dataset.dragging).toBe('false')
    expect(surface.dataset.dragy).toBe('0')
    expect(surface.style.getPropertyValue('--sheet-drag-y')).toBe('')

    rerender(<SwipeHarness onDismiss={onDismiss} entranceRunning={false} />)
    dispatchPointer(handle, 'pointerdown', 100, { timeStamp: 2000 })
    dispatchPointer(handle, 'pointermove', 220, { timeStamp: 2040 })
    dispatchPointer(handle, 'pointerup', 220, { timeStamp: 2050 })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
