import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useIslandQueuePause, useIslandTimeout } from './useIslandQueuePause'
import { islandQueueNow, useAppStore } from '../stores/appStore'

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({ islandQueuePausedAt: null, islandQueuePausedMs: 0 })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('keeps the queue paused across overlapping modal/search and background visibility, then resumes', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const clock = () => islandQueueNow(useAppStore.getState())
  const view = renderHook(({ obscured }) => useIslandQueuePause(obscured), { initialProps: { obscured: true } })
  const pausedAt = clock()
  act(() => vi.advanceTimersByTime(40_000))
  visibility.mockReturnValue('hidden')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  view.rerender({ obscured: false })
  act(() => vi.advanceTimersByTime(40_000))
  expect(clock()).toBe(pausedAt)
  visibility.mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  act(() => vi.advanceTimersByTime(1000))
  expect(clock()).toBe(pausedAt + 1000)
  view.unmount()
  expect(useAppStore.getState().islandQueuePausedAt).toBeNull()
})

it('keeps one timer, uses the latest callback and discards a replaced notice clock', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const first = vi.fn()
  const latest = vi.fn()
  const view = renderHook(({ id, onElapsed }) => useIslandTimeout(id, 1000, false, onElapsed), {
    initialProps: { id: 1, onElapsed: first },
  })
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(60_000))
  visibility.mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  act(() => vi.advanceTimersByTime(500))
  view.rerender({ id: 2, onElapsed: first })
  act(() => vi.advanceTimersByTime(950))
  view.rerender({ id: 2, onElapsed: latest })
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(49))
  expect(first).not.toHaveBeenCalled()
  expect(latest).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(latest).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)

  view.rerender({ id: 3, onElapsed: latest })
  view.unmount()
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(vi.getTimerCount()).toBe(0)
})
