import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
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
const FLICK_MIN_DISTANCE_PX = 12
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
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')

  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const presentedIdsRef = useRef<Set<number>>(new Set())

  const hoverRef = useRef(false)
  const focusRef = useRef(false)
  const pressRef = useRef(false)
  const lastInteractingRef = useRef(false)
  const pressCleanupRef = useRef<(() => void) | null>(null)

  const open = Boolean(notice) && !suppressed

  const emitInteracting = useCallback(() => {
    const next = hoverRef.current || focusRef.current || pressRef.current
    if (next !== lastInteractingRef.current) {
      lastInteractingRef.current = next
      onInteractingChange?.(next)
    }
  }, [onInteractingChange])

  const clearPressListeners = useCallback(() => {
    pressCleanupRef.current?.()
    pressCleanupRef.current = null
  }, [])

  const resetInteraction = useCallback(() => {
    clearPressListeners()
    dragRef.current = null
    hoverRef.current = false
    focusRef.current = false
    pressRef.current = false
    emitInteracting()
  }, [clearPressListeners, emitInteracting])

  const clearInlineTransform = useCallback((animateBack: boolean) => {
    const panel = panelRef.current
    if (!panel) return
    if (animateBack && !reducedMotion) {
      panel.style.transition = 'transform 220ms var(--ease-enter, cubic-bezier(0.22, 1, 0.36, 1))'
    } else {
      panel.style.transition = ''
    }
    panel.style.transform = ''
  }, [reducedMotion])

  useLayoutEffect(() => {
    if (suppressed) {
      resetInteraction()
      setContent(null)
      setEntered(false)
      setDragExitY(0)
      onVisibleChange(false)
      return
    }
    if (notice) {
      setContent((prev) => {
        if (!prev || prev.id !== notice.id) {
          clearInlineTransform(false)
          setEntered(reducedMotion)
          setDragExitY(0)
        }
        return notice
      })
      onVisibleChange(true)
      return
    }
    const timer = window.setTimeout(() => {
      resetInteraction()
      setContent(null)
      setEntered(false)
      setDragExitY(0)
      onVisibleChange(false)
    }, reducedMotion ? 0 : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [notice, suppressed, reducedMotion, onVisibleChange, resetInteraction, clearInlineTransform])

  // Keep --feedback-island-bottom synchronized with the rendered panel height
  // in navbar mode so any sibling chrome can reference the live bottom edge.
  useLayoutEffect(() => {
    if (placement !== 'navbar') return
    const panel = panelRef.current
    if (!panel || !content || suppressed) return
    const measure = () => {
      document.documentElement.style.setProperty(
        '--feedback-island-bottom',
        `calc(var(--safe-top, 0px) + ${12 + panel.offsetHeight}px)`,
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        document.documentElement.style.removeProperty('--feedback-island-bottom')
      }
    }
    const observer = new ResizeObserver(measure)
    try {
      observer.observe(panel, { box: 'border-box' })
    } catch {
      observer.observe(panel)
    }
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--feedback-island-bottom')
    }
  }, [placement, content, suppressed])

  useEffect(() => {
    if (!notice || !open || presentedIdsRef.current.has(notice.id)) return
    presentedIdsRef.current.add(notice.id)
    onPresented?.(notice.id)
  }, [notice, open, onPresented])

  useEffect(() => () => {
    clearPressListeners()
    if (lastInteractingRef.current) {
      lastInteractingRef.current = false
      onInteractingChange?.(false)
    }
  }, [clearPressListeners, onInteractingChange])

  const handleDismiss = useCallback(() => {
    if (!content || !open) return
    onDismiss(content.id)
  }, [content, open, onDismiss])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      handleDismiss()
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!open || !content) return
    if (event.isPrimary === false) return
    if (event.pointerType === 'mouse' && event.button !== 0) return

    const pointerId = event.pointerId ?? 0

    // Always pause expiry while the user is touching/reading the panel.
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

    panelRef.current.style.transition = 'none'
    panelRef.current.style.transform = `translate3d(0, ${dy}px, 0)`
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

    if (cancelled) {
      clearInlineTransform(true)
      return
    }

    const recentFlick =
      performance.now() - d.lastTime <= FLICK_RECENCY_MS &&
      d.velocity <= FLICK_VELOCITY_PX_MS &&
      d.dy <= -FLICK_MIN_DISTANCE_PX

    if (d.dy <= -SWIPE_DISMISS_PX || recentFlick) {
      setDragExitY(Math.round(d.dy))
      clearInlineTransform(false)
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

  const activeTone: FeedbackIslandTone = notice?.tone ?? content?.tone ?? 'info'
  const activeAnnouncement = open && announcement ? announcement : ''
  const isErrorAnnouncement = activeTone === 'error'

  const renderTone = content?.tone ?? 'info'
  const { token, label } = FEEDBACK_TONES[renderTone]
  const assertive = renderTone === 'error' || renderTone === 'warning'

  return (
    <>
      <span role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {isErrorAnnouncement ? activeAnnouncement : ''}
      </span>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {!isErrorAnnouncement ? activeAnnouncement : ''}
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
              if (event.target === panelRef.current && event.animationName === 'feedbackIslandIn') {
                setEntered(true)
              }
            }}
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
                onPointerDown={(event) => event.stopPropagation()}
                onClick={handleDismiss}
                className="feedback-island-dismiss"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {placement === 'navbar' && (
              <div
                data-testid="feedback-island-grabber"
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
