import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from '../stores/appStore'

export function isIslandForeground() {
  return document.visibilityState === 'visible'
}

function subscribeToVisibility(update: () => void) {
  document.addEventListener('visibilitychange', update)
  return () => document.removeEventListener('visibilitychange', update)
}

export function useIslandForeground() {
  return useSyncExternalStore(subscribeToVisibility, isIslandForeground)
}

/** Only time with usable navigation counts toward queued feedback expiry. */
export function useIslandQueuePause(obscured: boolean, enabled = true) {
  useLayoutEffect(() => {
    const update = () => useAppStore.getState().setIslandQueuePaused(enabled && (obscured || !isIslandForeground()))
    update()
    if (enabled) return subscribeToVisibility(update)
  }, [obscured, enabled])

  useLayoutEffect(() => () => useAppStore.getState().setIslandQueuePaused(false), [])
}

/** A notice keeps its remaining time across visibility and interaction changes. */
export function useIslandTimeout(
  noticeId: number | undefined,
  duration: number | (() => number),
  paused: boolean,
  onElapsed: () => void,
  sharedClock?: { remaining: number | null },
) {
  const clockRef = useRef<{ noticeId: number; duration: typeof duration; remaining: number | null } | null>(null)
  const onElapsedRef = useRef(onElapsed)
  useLayoutEffect(() => {
    onElapsedRef.current = onElapsed
  }, [onElapsed])

  useLayoutEffect(() => {
    if (noticeId === undefined) {
      clockRef.current = null
      return
    }
    if (clockRef.current?.noticeId !== noticeId || clockRef.current.duration !== duration) {
      clockRef.current = { noticeId, duration, remaining: typeof duration === 'number' ? duration : duration() }
    }
    const clock = sharedClock ?? clockRef.current
    if (paused || clock.remaining === null) return
    let timer: number | undefined
    let startedAt = 0

    const stop = () => {
      if (timer === undefined) return
      window.clearTimeout(timer)
      timer = undefined
      if (clock.remaining !== null) {
        clock.remaining = Math.max(0, clock.remaining - Math.max(0, Date.now() - startedAt))
      }
    }

    const update = () => {
      if (!isIslandForeground()) {
        stop()
        return
      }
      if (timer !== undefined || clock.remaining === null) return
      startedAt = Date.now()
      timer = window.setTimeout(() => {
        if (!isIslandForeground()) {
          stop()
          return
        }
        timer = undefined
        clock.remaining = null
        onElapsedRef.current()
      }, clock.remaining)
    }

    update()
    const unsubscribe = subscribeToVisibility(update)
    return () => {
      unsubscribe()
      stop()
    }
  }, [noticeId, duration, paused, sharedClock])
}

export function useIslandExpiry(noticeId: number | undefined, duration: number, paused: boolean) {
  useIslandTimeout(noticeId, duration, paused, () => useAppStore.getState().clearIslandNotice(noticeId))
}
