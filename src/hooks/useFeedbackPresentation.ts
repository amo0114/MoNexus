import { useEffect, useRef, useState, type FocusEvent } from 'react'
import type { Toast, ToastType } from '../stores/appStore'
import { useIslandForeground, useIslandTimeout } from './useIslandQueuePause'

export const FEEDBACK_DURATION: Record<ToastType, number> = {
  success: 3000,
  info: 3000,
  warning: 4000,
  error: 4500,
}

// The same event object can travel through search, navbar, and modal hosts.
const clocks = new WeakMap<Toast, { remaining: number | null }>()
const announced = new WeakSet<Toast>()

export function useFeedbackTimeout(event: Toast | null, duration: number, paused: boolean, onElapsed: () => void) {
  let clock = event ? clocks.get(event) : undefined
  if (event && !clock && !paused) {
    clock = { remaining: duration }
    clocks.set(event, clock)
  }
  useIslandTimeout(event?.id, duration, paused, onElapsed, clock)
}

export function useFeedbackAnnouncement(event: Toast | null, message: string, visible: boolean) {
  const foreground = useIslandForeground()
  const [announcement, setAnnouncement] = useState<{ event: Toast; message: string } | null>(null)

  useEffect(() => {
    if (!event || !visible || !foreground) {
      setAnnouncement(null)
      return
    }
    if (!message || announced.has(event)) return
    announced.add(event)
    setAnnouncement({ event, message })
  }, [event, message, visible, foreground])

  return visible && foreground && announcement?.event === event ? announcement.message : ''
}

/**
 * Claims the single live-region announcement when the visible card itself owns
 * role="status"/"alert" (e.g. ToastCard). Later hosts for the same event keep
 * their semantic role and single text node, with aria-live="off" so screen
 * readers do not announce the event twice across host handoffs.
 */
export function useFeedbackLiveClaim(event: Toast, visible: boolean) {
  const foreground = useIslandForeground()
  const [owner] = useState(() => !announced.has(event))

  useEffect(() => {
    if (!visible || !foreground || !owner) return
    announced.add(event)
  }, [event, visible, foreground, owner])

  return visible && foreground && owner
}

function focusIfUsable(target: HTMLElement | null) {
  if (!target?.isConnected || target.closest('[hidden], [inert], [aria-hidden="true"], :disabled')) return false
  target.focus({ preventScroll: true })
  return document.activeElement === target
}

/** Return focus only when dismissal removes the control that currently owns it. */
export function useFeedbackFocus() {
  const regionRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  const rememberFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
      previousFocus.current = event.relatedTarget
    }
  }

  const restoreFocus = (fallback: () => Array<HTMLElement | null | undefined>) => {
    const region = regionRef.current
    const focused = document.activeElement
    if (!region?.contains(focused)) return
    const previous = previousFocus.current
    if (focusIfUsable(previous)) return
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (active !== focused && active !== document.body) return
      if (!focusIfUsable(previous)) fallback().some((target) => focusIfUsable(target ?? null))
    })
  }

  return { regionRef, rememberFocus, restoreFocus }
}
