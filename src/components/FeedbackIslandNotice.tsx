import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { X } from 'lucide-react'
import { useMediaQuery } from '../hooks/useMediaQuery'
import FeedbackIcon, { FEEDBACK_TONES } from './ui/FeedbackIcon'
import './FeedbackIslandNotice.css'

export type FeedbackIslandTone = keyof typeof FEEDBACK_TONES

export interface FeedbackIslandItem {
  id: number
  tone: FeedbackIslandTone
  message: string
}

export type FeedbackIslandPlacement = 'navbar' | 'search'

export interface FeedbackIslandNoticeProps {
  /** Currently active feedback item, or null when idle/closing. */
  notice: FeedbackIslandItem | null
  /** Suppresses immediate rendering (e.g. obscured by modal or non-mobile). */
  suppressed: boolean
  /**
   * 'navbar': anchored inside navbar-shell with zero document lane shift.
   * 'search': rendered in-flow inside MobileSearchIsland without moving input focus.
   */
  placement: FeedbackIslandPlacement
  /**
   * Pre-computed announcement owned by the host (deduped per event ID,
   * empty while obscured/background/already announced).
   */
  announcement: string
  /** Reports active rendered presence so Layout can coordinate navbar chrome. */
  onVisibleChange: (visible: boolean) => void
  /** Invoked at most once per notice ID when first visibly presented. */
  onPresented?: (id: number) => void
  /** Invoked when dismissed via close button, Escape, or swipe-up gesture. */
  onDismiss: (id: number) => void
  /** Invoked when hover, focus, or active touch/press pauses or resumes expiry. */
  onInteractingChange?: (interacting: boolean) => void
}

const EXIT_MS = 220
const SWIPE_DISMISS_PX = 36
const FLICK_VELOCITY_PX_MS = -0.45
const FLICK_RECENCY_MS = 80

function isInteractiveTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    target.closest('button, a, input, textarea, select, [role="button"]') !== null
  )
}

interface DragState {
  pointerId: number
  startY: number
  dy: number
  lastY: number
  lastTime: number
  velocity: number
}

interface LiveAnnouncementState {
  id: number
  region: 'alert' | 'status'
  text: string
}

/**
 * Expanded Dynamic Island feedback surface for errors, warnings, and long
 * success/info notices. Host owns routing, expiry clocks, and announcement
 * deduplication; this component owns presentation, wrapping/scrolling, and
 * non-competing swipe-up dismissal.
 */
export default function FeedbackIslandNotice({
  notice,
  suppressed,
  placement,
  announcement,
  onVisibleChange,
  onPresented,
  onDismiss,
  onInteractingChange,
}: FeedbackIslandNoticeProps) {
  const [content, setContent] = useState<FeedbackIslandItem | null>(null)
  const [entered, setEntered] = useState(false)
  const [dragExitY, setDragExitY] = useState(0)
  const [bodyScrollable, setBodyScrollable] = useState(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState<LiveAnnouncementState | null>(null)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')

  const sentinelRef = useRef<HTMLSpanElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const presentedIdsRef = useRef<Set<number>>(new Set())
  const announcedKeysRef = useRef<Set<string>>(new Set())

  const hoverRef = useRef(false)
  const focusRef = useRef(false)
  const pressRef = useRef(false)
  const touchActiveRef = useRef(false)
  const activeTouchIdsRef = useRef<Set<number>>(new Set())
  const lastInteractingRef = useRef(false)
  const lastVisibleRef = useRef(false)
  const wasOpenRef = useRef(false)
  const lastContentIdRef = useRef<number | null>(null)
  const pressCleanupRef = useRef<(() => void) | null>(null)
  const touchCleanupRef = useRef<(() => void) | null>(null)

  const onVisibleChangeRef = useRef(onVisibleChange)
  const onPresentedRef = useRef(onPresented)
  const onDismissRef = useRef(onDismiss)
  const onInteractingChangeRef = useRef(onInteractingChange)

  onVisibleChangeRef.current = onVisibleChange
  onPresentedRef.current = onPresented
  onDismissRef.current = onDismiss
  onInteractingChangeRef.current = onInteractingChange

  const open = Boolean(notice) && !suppressed

  const reportVisible = useCallback((next: boolean) => {
    if (next !== lastVisibleRef.current) {
      lastVisibleRef.current = next
      onVisibleChangeRef.current(next)
    }
  }, [])

  const emitInteracting = useCallback(() => {
    const next = hoverRef.current || focusRef.current || pressRef.current || touchActiveRef.current
    if (next !== lastInteractingRef.current) {
      lastInteractingRef.current = next
      onInteractingChangeRef.current?.(next)
    }
  }, [])

  const clearPressListeners = useCallback(() => {
    pressCleanupRef.current?.()
    pressCleanupRef.current = null
  }, [])

  const clearTouchListeners = useCallback(() => {
    touchCleanupRef.current?.()
    touchCleanupRef.current = null
  }, [])

  const clearInlineTransform = useCallback(
    (animateBack: boolean) => {
      const panel = panelRef.current
      if (!panel) return
      const anchor = placement === 'navbar' ? panel.closest<HTMLElement>('.navbar-shell') : null
      if (anchor) {
        anchor.style.setProperty('--feedback-drag-duration', animateBack && !reducedMotion ? '220ms' : '0ms')
        anchor.style.removeProperty('transform')
        return
      }
      if (animateBack && !reducedMotion) {
        panel.style.transition = 'transform 220ms var(--ease-enter, cubic-bezier(0.22, 1, 0.36, 1))'
      } else {
        panel.style.transition = ''
      }
      panel.style.transform = ''
    },
    [placement, reducedMotion],
  )

  const abortDrag = useCallback(
    (animateBack: boolean) => {
      const d = dragRef.current
      dragRef.current = null
      if (d && panelRef.current) {
        try {
          if (panelRef.current.hasPointerCapture?.(d.pointerId)) {
            panelRef.current.releasePointerCapture(d.pointerId)
          }
        } catch {
          // Capture may already be released.
        }
      }
      clearInlineTransform(animateBack)
    },
    [clearInlineTransform],
  )

  const resetInteraction = useCallback(() => {
    clearPressListeners()
    clearTouchListeners()
    abortDrag(false)
    hoverRef.current = false
    focusRef.current = false
    pressRef.current = false
    touchActiveRef.current = false
    activeTouchIdsRef.current.clear()
    emitInteracting()
  }, [clearPressListeners, clearTouchListeners, abortDrag, emitInteracting])

  // Presence & exit lifecycle (callback refs keep timers stable across callback identity changes).
  useLayoutEffect(() => {
    if (suppressed) {
      wasOpenRef.current = false
      lastContentIdRef.current = null
      resetInteraction()
      setContent(null)
      setEntered(false)
      setDragExitY(0)
      reportVisible(false)
      return
    }
    if (notice) {
      const reopening = !wasOpenRef.current
      const idChanged = lastContentIdRef.current !== notice.id
      wasOpenRef.current = true
      lastContentIdRef.current = notice.id
      if (reopening || idChanged) {
        abortDrag(false)
        setEntered(reducedMotion)
        setDragExitY(0)
      }
      setContent(notice)
      reportVisible(true)
      return
    }
    wasOpenRef.current = false
    const timer = window.setTimeout(() => {
      lastContentIdRef.current = null
      resetInteraction()
      setContent(null)
      setEntered(false)
      setDragExitY(0)
      reportVisible(false)
    }, reducedMotion ? 0 : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [notice, suppressed, reducedMotion, reportVisible, resetInteraction, abortDrag])

  // Changing placement (e.g., navbar -> search) aborts any active navbar drag.
  useLayoutEffect(() => {
    if (placement !== 'navbar') {
      abortDrag(false)
      setDragExitY(0)
    }
  }, [placement, abortDrag])

  // Measure whether the text body overflows vertically so touch-action switches
  // cleanly between pan-y scrolling (overflowing text) and swipe-up dismiss.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || !content || suppressed) {
      setBodyScrollable(false)
      return
    }
    const checkOverflow = () => {
      setBodyScrollable(body.scrollHeight > body.clientHeight + 1)
    }
    checkOverflow()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(checkOverflow)
    observer.observe(body)
    return () => observer.disconnect()
  }, [content, suppressed, placement])

  // Keep --feedback-island-bottom synchronized with the rendered panel height
  // in navbar mode so any sibling chrome can reference the live bottom edge.
  useLayoutEffect(() => {
    if (placement !== 'navbar') return
    const panel = panelRef.current
    if (!panel || !content || suppressed) return
    const anchor = panel.closest<HTMLElement>('.navbar-shell')
    const measure = () => {
      // The content lays out at its final intrinsic size while the shell animates.
      const { width, height } = panel.getBoundingClientRect()
      anchor?.style.setProperty('--feedback-island-width', `${width}px`)
      anchor?.style.setProperty('--feedback-island-height', `${height}px`)
      document.documentElement.style.setProperty(
        '--feedback-island-bottom',
        `calc(var(--safe-top, 0px) + ${12 + panel.offsetHeight}px)`,
      )
    }
    const clearMeasurement = () => {
      anchor?.style.removeProperty('--feedback-island-width')
      anchor?.style.removeProperty('--feedback-island-height')
      document.documentElement.style.removeProperty('--feedback-island-bottom')
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return clearMeasurement
    const observer = new ResizeObserver(measure)
    try {
      observer.observe(panel, { box: 'border-box' })
    } catch {
      observer.observe(panel)
    }
    return () => {
      observer.disconnect()
      clearMeasurement()
    }
  }, [placement, content, suppressed])

  // Fire onPresented strictly after the matching notice panel is committed to the DOM.
  useEffect(() => {
    if (
      !notice ||
      !open ||
      !content ||
      content.id !== notice.id ||
      !panelRef.current ||
      presentedIdsRef.current.has(notice.id)
    ) {
      return
    }
    presentedIdsRef.current.add(notice.id)
    onPresentedRef.current?.(notice.id)
  }, [notice, open, content])

  // Mount both live regions empty on first commit, then populate the matching
  // region in an effect once per (id, announcement) so switching tone on the
  // same ID never double-announces the same text.
  useEffect(() => {
    if (!open || !notice || !announcement || !content || content.id !== notice.id) {
      setLiveAnnouncement(null)
      return
    }
    const key = `${notice.id}:${announcement}`
    if (announcedKeysRef.current.has(key)) return
    announcedKeysRef.current.add(key)
    setLiveAnnouncement({
      id: notice.id,
      region: notice.tone === 'error' ? 'alert' : 'status',
      text: announcement,
    })
  }, [open, notice, announcement, content])

  // True unmount cleanup only (skips StrictMode's synthetic mount cleanup while
  // the host DOM node stays connected, handles ancestor-element unmounts via
  // isConnected, and never triggers on callback identity changes).
  useEffect(() => {
    const sentinel = sentinelRef.current
    const anchor = placement === 'navbar' ? sentinel?.closest<HTMLElement>('.navbar-shell') : null
    const activeTouchIds = activeTouchIdsRef.current
    const wasConnected = Boolean(sentinel?.isConnected)
    return () => {
      if (sentinel && (wasConnected ? sentinel.isConnected : sentinel.parentNode !== null)) return
      clearPressListeners()
      clearTouchListeners()
      if (dragRef.current) {
        anchor?.style.removeProperty('transform')
        anchor?.style.removeProperty('--feedback-drag-duration')
      }
      dragRef.current = null
      hoverRef.current = false
      focusRef.current = false
      pressRef.current = false
      touchActiveRef.current = false
      activeTouchIds.clear()
      if (lastInteractingRef.current) {
        lastInteractingRef.current = false
        onInteractingChangeRef.current?.(false)
      }
      if (lastVisibleRef.current) {
        lastVisibleRef.current = false
        onVisibleChangeRef.current(false)
      }
    }
  }, [placement, clearPressListeners, clearTouchListeners])

  const handleDismiss = useCallback(() => {
    if (!content || !open) return
    onDismissRef.current(content.id)
  }, [content, open])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      handleDismiss()
    }
  }

  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (!open || !content) return
    const activeIds = activeTouchIdsRef.current
    const started = event.changedTouches?.length ? event.changedTouches : event.touches
    if (started) {
      for (let i = 0; i < started.length; i += 1) {
        activeIds.add(started[i].identifier)
      }
    }
    if (activeIds.size === 0) return
    touchActiveRef.current = true
    emitInteracting()

    if (!touchCleanupRef.current) {
      const handleTouchRelease = (ev: TouchEvent) => {
        if (ev.changedTouches) {
          for (let i = 0; i < ev.changedTouches.length; i += 1) {
            activeIds.delete(ev.changedTouches[i].identifier)
          }
        }
        if (activeIds.size > 0 && ev.touches) {
          const remaining = new Set<number>()
          for (let i = 0; i < ev.touches.length; i += 1) {
            remaining.add(ev.touches[i].identifier)
          }
          for (const id of activeIds) {
            if (!remaining.has(id)) activeIds.delete(id)
          }
        }
        if (activeIds.size > 0) return
        clearTouchListeners()
        touchActiveRef.current = false
        emitInteracting()
      }
      window.addEventListener('touchend', handleTouchRelease, { passive: true })
      window.addEventListener('touchcancel', handleTouchRelease, { passive: true })
      touchCleanupRef.current = () => {
        window.removeEventListener('touchend', handleTouchRelease)
        window.removeEventListener('touchcancel', handleTouchRelease)
      }
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!open || !content) return
    if (event.isPrimary === false) return
    if (event.pointerType === 'mouse' && event.button !== 0) return

    const pointerId = event.pointerId ?? 0

    // Always pause expiry while the user is touching/holding anywhere on the panel,
    // including the close button or a scrollable text body.
    pressRef.current = true
    emitInteracting()

    const endPress = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return
      clearPressListeners()
      pressRef.current = false
      emitInteracting()
    }
    clearPressListeners()
    window.addEventListener('pointerup', endPress)
    window.addEventListener('pointercancel', endPress)
    pressCleanupRef.current = () => {
      window.removeEventListener('pointerup', endPress)
      window.removeEventListener('pointercancel', endPress)
    }

    if (placement !== 'navbar') return
    if (isInteractiveTarget(event.target)) return

    // If the message body overflows vertically, let touches inside the text
    // scroll naturally instead of fighting swipe-up; the grabber handle and
    // non-scrollable chrome remain swipeable.
    const body = bodyRef.current
    const targetNode = event.target instanceof Node ? event.target : null
    if (body && targetNode && body.contains(targetNode) && body.scrollHeight > body.clientHeight + 1) {
      return
    }

    setEntered(true)
    const now = performance.now()
    dragRef.current = {
      pointerId,
      startY: event.clientY,
      dy: 0,
      lastY: event.clientY,
      lastTime: now,
      velocity: 0,
    }
    try {
      event.currentTarget.setPointerCapture(pointerId)
    } catch {
      // Synthetic events or unsupported environments.
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (placement !== 'navbar') return
    const d = dragRef.current
    const pointerId = event.pointerId ?? 0
    if (!d || d.pointerId !== pointerId || !panelRef.current) return

    const raw = event.clientY - d.startY
    const dy = raw < 0 ? raw : raw * 0.25
    const now = performance.now()
    const dt = now - d.lastTime
    if (dt > 0) {
      d.velocity = (event.clientY - d.lastY) / dt
    }
    d.lastY = event.clientY
    d.lastTime = now
    d.dy = dy

    const anchor = panelRef.current.closest<HTMLElement>('.navbar-shell')
    if (anchor) anchor.style.setProperty('--feedback-drag-duration', '0ms')
    else panelRef.current.style.transition = 'none'
    const surface = anchor ?? panelRef.current
    surface.style.transform = `translate3d(0, ${dy}px, 0)`
  }

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = dragRef.current
    const pointerId = event.pointerId ?? 0
    if (!d || d.pointerId !== pointerId) return

    dragRef.current = null
    clearPressListeners()
    pressRef.current = false
    emitInteracting()

    try {
      if (event.currentTarget.hasPointerCapture?.(pointerId)) {
        event.currentTarget.releasePointerCapture(pointerId)
      }
    } catch {
      // Capture may already be released.
    }

    if (cancelled || placement !== 'navbar') {
      clearInlineTransform(true)
      return
    }

    const recentFlick =
      d.dy < 0 &&
      performance.now() - d.lastTime <= FLICK_RECENCY_MS &&
      d.velocity <= FLICK_VELOCITY_PX_MS

    if (d.dy <= -SWIPE_DISMISS_PX || recentFlick) {
      setDragExitY(Math.round(d.dy))
      clearInlineTransform(Boolean(panelRef.current?.closest('.navbar-shell')))
      handleDismiss()
      return
    }

    clearInlineTransform(true)
  }

  const handleLostPointerCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    const pointerId = event.pointerId ?? 0
    if (!d || d.pointerId !== pointerId) return
    dragRef.current = null
    clearPressListeners()
    pressRef.current = false
    emitInteracting()
    clearInlineTransform(true)
  }

  const renderTone = content?.tone ?? 'info'
  const { token, label } = FEEDBACK_TONES[renderTone]
  const assertive = renderTone === 'error' || renderTone === 'warning'

  return (
    <>
      <span ref={sentinelRef} role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {liveAnnouncement?.region === 'alert' ? (
          <span key={liveAnnouncement.id}>{liveAnnouncement.text}</span>
        ) : null}
      </span>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement?.region === 'status' ? (
          <span key={liveAnnouncement.id}>{liveAnnouncement.text}</span>
        ) : null}
      </span>

      {content && !suppressed && (
        <div
          className={`feedback-island-layer feedback-island-layer--${placement}`}
          data-open={open}
          data-placement={placement}
          data-tone={content.tone}
          aria-hidden={!open}
          style={
            {
              '--feedback-island-close': `${reducedMotion ? 0 : EXIT_MS}ms`,
            } as CSSProperties
          }
          onFocusCapture={() => {
            focusRef.current = true
            emitInteracting()
          }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              focusRef.current = false
              emitInteracting()
            }
          }}
          onKeyDown={handleKeyDown}
        >
          <div
            ref={panelRef}
            data-testid="feedback-island-notice"
            data-tone={content.tone}
            data-placement={placement}
            className={`feedback-island-panel${assertive ? ' feedback-island-panel--assertive' : ''}${
              open && !entered && !reducedMotion ? ' feedback-island-panel--entering' : ''
            }`}
            style={
              {
                '--feedback-tone': token,
                '--feedback-drag-y': `${dragExitY}px`,
              } as CSSProperties
            }
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') {
                hoverRef.current = true
                emitInteracting()
              }
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === 'mouse') {
                hoverRef.current = false
                emitInteracting()
              }
            }}
            onAnimationEnd={(event) => {
              if (event.target === panelRef.current
                && (event.animationName === 'feedbackIslandIn' || event.animationName === 'feedbackIslandContentIn')) {
                setEntered(true)
              }
            }}
            onTouchStart={handleTouchStart}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => finishDrag(event, false)}
            onPointerCancel={(event) => finishDrag(event, true)}
            onLostPointerCapture={handleLostPointerCapture}
          >
            <div className="feedback-island-row">
              <span className="feedback-island-icon" aria-hidden="true">
                <FeedbackIcon tone={content.tone} className="w-[18px] h-[18px] shrink-0" />
              </span>
              <div
                ref={bodyRef}
                data-testid="feedback-island-body"
                data-scrollable={bodyScrollable ? 'true' : 'false'}
                className="feedback-island-body"
              >
                <span className="sr-only">{label}：</span>
                {content.message}
              </div>
              <button
                type="button"
                data-testid="feedback-island-dismiss"
                aria-label="关闭提示"
                disabled={!open}
                tabIndex={open ? 0 : -1}
                onClick={handleDismiss}
                className="feedback-island-dismiss"
              >
                <span className="feedback-island-dismiss-chip" aria-hidden="true">
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
              </button>
            </div>
            {placement === 'navbar' && (
              <div
                data-testid="feedback-island-grabber"
                data-scrollable={bodyScrollable ? 'true' : 'false'}
                className="feedback-island-grabber"
                aria-hidden="true"
              >
                <span className="feedback-island-grabber-bar" />
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
