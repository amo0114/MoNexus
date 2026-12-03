import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QuietIslandNotice from './QuietIslandNotice'
import { useLayoutIslands } from './layout/useLayoutIslands'
import { useAppStore, type IslandNotice } from '../stores/appStore'

const notice: IslandNotice = { id: 1, type: 'success', message: '打卡成功' }
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function QuietIslandInLayout() {
  const islands = useLayoutIslands({ isMobileViewport: true, searchBusy: false, modalOpen: false, pathname: '/' })
  return (
    <QuietIslandNotice notice={islands.quietNotice} suppressed={islands.obscured}
      onVisibleChange={islands.setQuietIslandOpen} onInteractingChange={islands.setQuietInteracting}
      onDismiss={islands.dismissQuiet} />
  )
}

describe('QuietIslandNotice presence', () => {
  it('retains a non-interactive exit surface until the navbar can return', () => {
    vi.useFakeTimers()
    const onVisibleChange = vi.fn()
    const props = { onVisibleChange, onDismiss: vi.fn(), suppressed: false }
    const { rerender } = render(<QuietIslandNotice {...props} notice={notice} />)
    expect(onVisibleChange).toHaveBeenLastCalledWith(true)
    rerender(<QuietIslandNotice {...props} notice={null} />)
    expect(screen.getByTestId('quiet-island-notice')).toBeDisabled()
    expect(onVisibleChange).toHaveBeenLastCalledWith(true)
    act(() => { vi.advanceTimersByTime(250) })
    expect(screen.queryByTestId('quiet-island-notice')).toBeNull()
    expect(onVisibleChange).toHaveBeenLastCalledWith(false)
  })

  it('does not let an old exit timer remove a replacement notice', () => {
    vi.useFakeTimers()
    const props = { onVisibleChange: vi.fn(), onDismiss: vi.fn(), suppressed: false }
    const { rerender } = render(<QuietIslandNotice {...props} notice={notice} />)
    rerender(<QuietIslandNotice {...props} notice={null} />)
    act(() => { vi.advanceTimersByTime(100) })
    rerender(<QuietIslandNotice {...props} notice={{ ...notice, id: 2, message: '复制成功' }} />)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('button', { name: '复制成功，关闭提示' })).toBeEnabled()
    expect(props.onVisibleChange).toHaveBeenLastCalledWith(true)
  })

  it('ignores stationary mouse pointerenter during entrance and expires the next quiet notice after dismissing a hovered notice', () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const second = { ...notice, id: 2, message: '复制成功' }
    useAppStore.setState({ islandNotice: notice, islandQueue: [], feedbackQueue: [], toasts: [] })
    render(<QuietIslandInLayout />)
    const button = screen.getByRole('button', { name: '打卡成功，关闭提示' })
    const earlyPointerOver = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(earlyPointerOver, 'pointerType', { value: 'mouse' })
    fireEvent(button, earlyPointerOver)
    act(() => vi.advanceTimersByTime(350))
    expect(useAppStore.getState().islandNotice).toBe(notice)

    const hoverPointerOver = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(hoverPointerOver, 'pointerType', { value: 'mouse' })
    fireEvent(button, hoverPointerOver)
    act(() => vi.advanceTimersByTime(2400))
    expect(button).toBeEnabled()

    fireEvent.click(button)
    act(() => vi.advanceTimersByTime(250))
    expect(screen.queryByTestId('quiet-island-notice')).toBeNull()
    act(() => useAppStore.setState({ islandNotice: second }))
    const stationaryOnSecond = new MouseEvent('pointerover', { bubbles: true })
    Object.defineProperty(stationaryOnSecond, 'pointerType', { value: 'mouse' })
    fireEvent(screen.getByRole('button', { name: '复制成功，关闭提示' }), stationaryOnSecond)
    act(() => vi.advanceTimersByTime(2399))
    expect(useAppStore.getState().islandNotice).toBe(second)
    act(() => vi.advanceTimersByTime(1))
    expect(useAppStore.getState().islandNotice).toBeNull()
  })

  it('resets the latest interaction listener on exit and unmount without rescheduling exit', () => {
    vi.useFakeTimers()
    const firstListener = vi.fn()
    const nextListener = vi.fn()
    const props = { onVisibleChange: vi.fn(), onDismiss: vi.fn(), suppressed: false }
    const view = render(<QuietIslandNotice {...props} notice={notice} onInteractingChange={firstListener} />)
    view.rerender(<QuietIslandNotice {...props} notice={null} onInteractingChange={firstListener} />)
    act(() => vi.advanceTimersByTime(100))
    view.rerender(<QuietIslandNotice {...props} notice={null} onInteractingChange={nextListener} />)
    act(() => vi.advanceTimersByTime(150))
    expect(screen.queryByTestId('quiet-island-notice')).toBeNull()
    expect(firstListener).not.toHaveBeenCalled()
    expect(nextListener).toHaveBeenCalledExactlyOnceWith(false)
    nextListener.mockClear()
    view.unmount()
    expect(nextListener).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('immediately yields the surface to another activity or a modal', () => {
    const props = { onVisibleChange: vi.fn(), onDismiss: vi.fn() }
    const { rerender } = render(<QuietIslandNotice {...props} notice={notice} suppressed={false} />)
    rerender(<QuietIslandNotice {...props} notice={notice} suppressed />)
    expect(screen.queryByTestId('quiet-island-notice')).toBeNull()
    expect(props.onVisibleChange).toHaveBeenLastCalledWith(false)
  })

  it('makes copy feedback dismissible by keyboard', () => {
    const onDismiss = vi.fn()
    render(<QuietIslandNotice notice={{ ...notice, kind: 'copy', title: '已复制' }} suppressed={false} onDismiss={onDismiss} onVisibleChange={vi.fn()} />)
    const button = screen.getByRole('button', { name: '已复制，关闭提示' })
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})
