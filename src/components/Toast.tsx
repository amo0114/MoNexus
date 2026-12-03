import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import FeedbackIcon, { FEEDBACK_TONES } from './ui/FeedbackIcon'
import { isUrgentFeedback, useAppStore, type Toast as ToastItem } from '../stores/appStore'
import { isMobileViewport } from '../hooks/mobileViewport'
import { FEEDBACK_DURATION, useFeedbackAnnouncement, useFeedbackFocus, useFeedbackTimeout } from '../hooks/useFeedbackPresentation'

/**
 * A card-level pointer capture is needed for the swipe-to-dismiss gesture,
 * but it must never capture a press that started on an interactive child.
 * Capturing a close-button press retargets its subsequent pointer/click events
 * to the card, so the button's onClick would not fire.
 */
function isInteractiveTarget(target: EventTarget | null) {
  return target instanceof Element
    && target.closest('button, a, input, textarea, select, [role="button"]') !== null
}

function ToastCard({ toast, modal }: { toast: ToastItem; modal: boolean }) {
  const removeToast = useAppStore((s) => s.removeToast)
  const [leaving, setLeaving] = useState(false)
  const [entered, setEntered] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [pressed, setPressed] = useState(false)
  const focus = useFeedbackFocus()
  const cardRef = focus.regionRef
  const drag = useRef<{ startY: number; dy: number; dismissDir: 1 | -1 } | null>(null)
  const duration = FEEDBACK_DURATION[toast.type]
  const assertive = isUrgentFeedback(toast.type)
  const { token, label } = FEEDBACK_TONES[toast.type]
  const announcement = useFeedbackAnnouncement(toast, `${label}：${toast.message}`, !leaving)
  const interacting = hovered || focused || pressed

  const dismiss = () => {
    const dialog = cardRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null
    focus.restoreFocus(() => [dialog])
    setLeaving(true)
  }
  useFeedbackTimeout(toast, duration, leaving || interacting, dismiss)

  useEffect(() => {
    if (!pressed) return
    const release = () => setPressed(false)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [pressed])

  // Keep the exit animation even when a host change removes this card.
  useLayoutEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => removeToast(toast.id), 180)
    return () => {
      window.clearTimeout(timer)
      removeToast(toast.id)
    }
  }, [leaving, toast.id, removeToast])

  // 滑走关闭（iOS 横幅手势）：移动端向上甩、桌面端向下拽；
  // 跟随手指，过 48px 阈值或快速甩动即解散，否则回弹。
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (leaving || e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return
    setPressed(true)
    if (modal || isInteractiveTarget(e.target)) return
    const dismissDir = isMobileViewport() ? -1 : 1
    drag.current = { startY: e.clientY, dy: 0, dismissDir }
    cardRef.current?.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || !cardRef.current) return
    const raw = e.clientY - d.startY
    // 只跟随关闭方向的位移，反方向给 1/4 阻尼
    const dy = raw * d.dismissDir > 0 ? raw : raw * 0.25
    d.dy = dy
    cardRef.current.style.transition = 'none'
    cardRef.current.style.transform = `translateY(${dy}px)`
  }
  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (!d || !cardRef.current) return
    const dismissDistance = d.dy * d.dismissDir
    if (dismissDistance > 48) {
      dismiss()
      return
    }
    resetDragTransform()
  }
  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    resetDragTransform()
  }
  function resetDragTransform() {
    const card = cardRef.current
    if (!card) return
    card.style.transition = 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)'
    card.style.transform = ''
  }

  return (
    <>
      <span role={toast.type === 'error' ? 'alert' : 'status'} aria-atomic="true" className="sr-only">{announcement}</span>
      <div
        ref={cardRef}
        data-toast-card
        aria-hidden={leaving || undefined}
        onClick={modal ? (event) => event.stopPropagation() : undefined}
        onFocusCapture={(event) => {
          focus.rememberFocus(event)
          setFocused(true)
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
        }}
        onPointerEnter={(event) => {
          if (entered && event.pointerType === 'mouse') setHovered(true)
        }}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onAnimationEnd={(e) => {
          if (e.target === cardRef.current && e.animationName.startsWith('toastIn')) setEntered(true)
        }}
        className={`${leaving ? 'toast-exit' : entered ? '' : assertive ? 'toast-enter-assertive' : 'toast-enter'}
          pointer-events-auto relative overflow-hidden ${modal ? '' : 'touch-pan-x'}
          w-fit max-w-full md:w-full rounded-[22px] border shadow-[var(--shadow-xl)]
          backdrop-blur-md backdrop-saturate-150`}
        style={
          assertive
            ? {
                background: `color-mix(in srgb, ${token} 10%, color-mix(in srgb, var(--color-surface) 84%, transparent))`,
                borderColor: `color-mix(in srgb, ${token} 38%, var(--color-border))`,
              }
            : {
                background: 'color-mix(in srgb, var(--color-surface) 84%, transparent)',
                borderColor: 'var(--color-border)',
              }
        }
      >
        <div className="flex items-center gap-2.5 pl-3 pr-2 py-2">
          <span
            aria-hidden="true"
            className="inline-flex w-7 h-7 shrink-0 items-center justify-center rounded-full"
            style={{ color: token, background: `color-mix(in srgb, ${token} 12%, transparent)` }}
          >
            <FeedbackIcon tone={toast.type} />
          </span>
          <span
            title={toast.message}
            className={`min-w-0 text-sm font-medium leading-snug text-[var(--color-text)] [overflow-wrap:anywhere]
              ${modal ? 'max-h-[12dvh] overflow-y-auto overscroll-contain' : 'line-clamp-2'}`}
          >
            <span className="sr-only">{label}：</span>
            {toast.message}
          </span>
          <button
            type="button"
            disabled={leaving}
            onClick={dismiss}
            aria-label="关闭提示"
            className="icon-btn -my-1 -mr-0.5 ml-0.5 p-1 rounded-full shrink-0 text-[var(--color-text-muted)]
              hover:text-[var(--color-text)] hover:bg-[var(--color-primary-tint)] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        {/* 倒计时进度条：传达自动消失时机；纯装饰，不动态播报 */}
        <span
          aria-hidden="true"
          className="toast-progress absolute bottom-0 left-0 h-[2px] w-full origin-left"
          style={{
            background: token,
            animationDuration: `${duration}ms`,
            animationPlayState: interacting ? 'paused' : 'running',
          }}
        />
      </div>
    </>
  )
}

export default function Toast({ modal = false }: { modal?: boolean }) {
  const toasts = useAppStore((s) => s.toasts)
  const modalOpen = useAppStore((s) => s.modalDepth > 0)
  const urgentFeedback = useAppStore((s) => s.feedbackQueue.find((toast) => isUrgentFeedback(toast.type)))
  if (!modal && modalOpen) return null
  const visibleToasts = modal && urgentFeedback ? [urgentFeedback, ...toasts].slice(-3) : toasts

  if (modal) {
    if (!visibleToasts.length) return null
    // Zero-height sticky anchor stays above the scrolling body without reflow.
    return (
      <div data-toast-region="dialog" className="sticky top-0 z-10 h-0 w-full shrink-0 pointer-events-none">
        <div className="absolute top-2 inset-x-4 flex flex-col items-center gap-2">
          {visibleToasts.map((toast) => <ToastCard key={toast.id} toast={toast} modal />)}
        </div>
      </div>
    )
  }

  return (
    <div
      data-toast-region="root"
      className="fixed z-[80] flex pointer-events-none
        top-[calc(var(--safe-top,0px)+0.5rem)] left-1/2 -translate-x-1/2
        w-[calc(100vw-2rem)] max-w-[26rem] flex-col-reverse items-center gap-2
        md:top-auto md:bottom-6 md:right-6 md:left-auto md:translate-x-0
        md:w-[22rem] md:max-w-none md:flex-col md:items-end"
    >
      {visibleToasts.map((toast) => <ToastCard key={toast.id} toast={toast} modal={false} />)}
    </div>
  )
}
