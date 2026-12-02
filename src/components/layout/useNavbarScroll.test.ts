import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNavbarScroll } from './useNavbarScroll'

let scrollY: number

beforeEach(() => {
  vi.useFakeTimers()
  scrollY = 0
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function scrollTo(value: number) {
  scrollY = value
  act(() => {
    window.dispatchEvent(new Event('scroll'))
    vi.advanceTimersToNextFrame()
  })
}

it.each([
  { mobile: true, enter: 44, exit: 20 },
  { mobile: false, enter: 36, exit: 16 },
])('uses strict hysteresis boundaries for mobile=$mobile', ({ mobile, enter, exit }) => {
  const { result } = renderHook(() => useNavbarScroll(mobile))
  const expectScrolled = (scrolled: boolean) => expect(result.current).toEqual({
    isScrolled: scrolled,
    navCompact: mobile && scrolled,
  })

  scrollTo(enter)
  expectScrolled(false)
  scrollTo(enter + 1)
  expectScrolled(true)
  scrollTo(exit)
  expectScrolled(true)
  scrollTo(exit - 1)
  expectScrolled(false)
})

it('samples the initial position and cancels the obsolete frame on resize and unmount', () => {
  scrollY = 40
  const view = renderHook(({ mobile }) => useNavbarScroll(mobile), { initialProps: { mobile: true } })
  view.rerender({ mobile: false })
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersToNextFrame())
  expect(view.result.current).toEqual({ isScrolled: true, navCompact: false })

  window.dispatchEvent(new Event('scroll'))
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
