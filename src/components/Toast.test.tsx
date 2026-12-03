import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Toast from './Toast'
import { useAppStore } from '../stores/appStore'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useAppStore.setState({ toasts: [] })
})

it('springs back after a canceled swipe beyond the dismiss threshold', () => {
  vi.useFakeTimers()
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: media.startsWith('not all'), media }) as MediaQueryList)
  const toast = { id: 1, message: '测试通知', type: 'info' } as const
  useAppStore.setState({ toasts: [toast], islandNotice: null })
  render(<Toast />)
  expect(screen.getByRole('status')).toHaveTextContent(toast.message)
  const card = document.querySelector<HTMLElement>('[data-toast-card]')!
  const setPointerCapture = vi.fn()
  const releasePointerCapture = vi.fn()
  Object.assign(card, {
    setPointerCapture,
    hasPointerCapture: (pointerId: number) => setPointerCapture.mock.lastCall?.[0] === pointerId,
    releasePointerCapture,
  })
  const dispatchPointer = (type: string, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientY })
    fireEvent(card, Object.assign(event, { pointerId: 7, pointerType: 'touch' }))
  }

  dispatchPointer('pointerdown', 100)
  dispatchPointer('pointermove', 20)
  expect(card.style.transform).toBe('translateY(-80px)')
  dispatchPointer('pointercancel', 20)
  expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7)
  expect(card.style.transform).toBe('')
  expect(card.style.transition).toContain('transform 0.22s')
  expect(card).not.toHaveClass('toast-exit')
  dispatchPointer('pointermove', 0)
  expect(card.style.transform).toBe('')

  act(() => vi.advanceTimersByTime(200))
  expect(card).toBeInTheDocument()
  expect(useAppStore.getState().toasts).toEqual([toast])
})
