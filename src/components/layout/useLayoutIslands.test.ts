import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLayoutIslands } from './useLayoutIslands'
import { islandQueueNow, type IslandNotice, useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { MOBILE_MEDIA_QUERY } from '../../hooks/mobileViewport'

const initial = { isMobileViewport: true, searchBusy: false, modalOpen: false, pathname: '/' }

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: media === MOBILE_MEDIA_QUERY, media }) as MediaQueryList)
  useAppStore.setState({
    islandNotice: null, islandQueue: [], islandNoticeAvailable: false,
    islandQueuePausedAt: null, islandQueuePausedMs: 0, toasts: [], feedbackQueue: [], modalDepth: 0,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))

it.each(['general', 'favorite'] as const)('keeps the remaining time for a %s notice across hidden and obscured intervals', (kind) => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const view = renderHook(useLayoutIslands, { initialProps: initial })
  const notice: IslandNotice = { id: 1, kind, type: 'success', message: '已完成' }
  const show = () => {
    const islands = view.result.current
    if (kind === 'favorite') islands.setFavoriteIslandOpen(true)
    else islands.setQuietIslandOpen(true)
  }
  act(() => useAppStore.setState({ islandNotice: notice }))
  expect(vi.getTimerCount()).toBe(0)
  act(show)
  advance(600)

  visibility.mockReturnValue('hidden')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(vi.getTimerCount()).toBe(0)
  advance(60_000)
  view.rerender({ ...initial, searchBusy: true })
  visibility.mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  advance(60_000)
  view.rerender({ ...initial, modalOpen: true })
  act(() => {
    useAppStore.getState().modalOpened()
    useAppStore.getState().showToast('弹窗内反馈')
    useAppStore.getState().modalClosed()
  })
  advance(60_000)
  expect(useAppStore.getState().islandNotice).toBe(notice)
  expect(useAppStore.getState().feedbackQueue.map((toast) => toast.message)).toEqual(['弹窗内反馈'])

  view.rerender(initial)
  advance(1799)
  expect(useAppStore.getState().islandNotice).toBe(notice)
  advance(1)
  expect(useAppStore.getState().islandNotice).toBeNull()
  expect(view.result.current.quietNotice?.message).toBe('弹窗内反馈')
})

it('expires a desktop favorite after its remaining foreground time without changing desktop chrome', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const desktop = { ...initial, isMobileViewport: false }
  const view = renderHook(useLayoutIslands, { initialProps: desktop })
  const notice: IslandNotice = { id: 1, kind: 'favorite', type: 'success', message: '已收藏' }
  act(() => useAppStore.setState({ islandNotice: notice }))
  expect(vi.getTimerCount()).toBe(0)

  act(() => view.result.current.setFavoriteIslandOpen(true))
  expect(view.result.current.favoriteIslandVisible).toBe(false)
  advance(600)

  visibility.mockReturnValue('hidden')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(vi.getTimerCount()).toBe(0)
  advance(60_000)
  view.rerender({ ...desktop, modalOpen: true })
  visibility.mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  advance(60_000)
  expect(useAppStore.getState().islandNotice).toBe(notice)

  view.rerender(desktop)
  advance(1799)
  expect(useAppStore.getState().islandNotice).toBe(notice)
  advance(1)
  expect(useAppStore.getState().islandNotice).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels brief expiry on dismissal, route or session change, and unmount', () => {
  const view = renderHook(useLayoutIslands, { initialProps: initial })
  const show = (id: number) => act(() => {
    useAppStore.setState({ islandNotice: { id, type: 'success', message: '已完成' } })
    view.result.current.setQuietIslandOpen(true)
  })

  show(1)
  expect(vi.getTimerCount()).toBe(1)
  act(() => view.result.current.clearIslandNotice(1))
  expect(vi.getTimerCount()).toBe(0)

  show(2)
  view.rerender({ ...initial, pathname: '/profile' })
  expect(useAppStore.getState().islandNotice).toBeNull()
  expect(vi.getTimerCount()).toBe(0)

  show(4)
  expect(vi.getTimerCount()).toBe(1)
  act(() => useAuthStore.setState((state) => ({ authEpoch: state.authEpoch + 1 })))
  expect(useAppStore.getState().islandNotice).toBeNull()
  advance(0)
  expect(vi.getTimerCount()).toBe(0)

  show(5)
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(useAppStore.getState().islandNotice).toBeNull()
})

it('preserves actionable feedback and its queue across a navigation into a modal', () => {
  const view = renderHook(useLayoutIslands, { initialProps: initial })
  const active: IslandNotice = { id: 1, kind: 'notification', type: 'info', message: '已完成' }
  const queued: IslandNotice = { ...active, id: 2, expiresAt: islandQueueNow(useAppStore.getState()) + 30_000 }
  act(() => useAppStore.setState({ islandNotice: active, islandQueue: [queued] }))
  view.rerender({ ...initial, pathname: '/profile', modalOpen: true })
  advance(60_000)
  expect(useAppStore.getState().islandNotice).toBe(active)
  act(() => useAppStore.getState().clearIslandNotice(active.id))
  expect(useAppStore.getState().islandNotice).toBe(queued)
})

it('selects the same urgent event for search and navbar and pauses queued deadlines until it is gone', () => {
  const view = renderHook(useLayoutIslands, { initialProps: initial })
  const store = useAppStore.getState()
  act(() => {
    store.triggerIslandActivity({ kind: 'notification', title: '邮箱提醒', priority: 'reminder' })
    store.triggerIslandActivity({ kind: 'notification', title: '排队通知', priority: 'reminder' })
  })
  const deadline = useAppStore.getState().islandQueue[0].expiresAt
  const beforeError = islandQueueNow(useAppStore.getState())
  act(() => store.showToast('警告', 'warning'))
  const warning = view.result.current.navbarFeedback
  expect(warning?.message).toBe('警告')
  expect(view.result.current.obscured).toBe(true)
  expect(view.result.current.actionNotice?.title).toBe('邮箱提醒')
  advance(60_000)
  view.rerender({ ...initial, searchBusy: true })
  expect(view.result.current.searchFeedback).toBe(warning)
  act(() => store.removeToast(warning!.id))
  expect(view.result.current.obscured).toBe(true)
  expect(islandQueueNow(useAppStore.getState())).toBe(beforeError)
  view.rerender(initial)
  advance(500)
  expect(islandQueueNow(useAppStore.getState())).toBe(beforeError + 500)
  expect(useAppStore.getState().islandQueue[0].expiresAt).toBe(deadline)
})

it('disables Dynamic Island hosting when islandHostingDisabled is true so banners and fallback toasts stay visible', () => {
  const view = renderHook(useLayoutIslands, {
    initialProps: { ...initial, pathname: '/pre-sales/new', islandHostingDisabled: true },
  })
  expect(useAppStore.getState().islandNoticeAvailable).toBe(false)

  // Leaving the immersive route re-enables mobile Dynamic Island hosting.
  view.rerender({ ...initial, pathname: '/', islandHostingDisabled: false })
  expect(useAppStore.getState().islandNoticeAvailable).toBe(true)
})
