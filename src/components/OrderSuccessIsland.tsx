import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Clock, X } from 'lucide-react'
import { type IslandNotice, useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useFeedbackAnnouncement } from '../hooks/useFeedbackPresentation'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { isIslandForeground, useIslandExpiry, useIslandForeground, useIslandTimeout } from '../hooks/useIslandQueuePause'
import HeartBurst from './ui/HeartBurst'
import './OrderSuccessIsland.css'

export type OrderIslandPhase = 'processing' | 'confirmed' | 'details'

const EXIT_FADE_MS = 120
// Enable detail buttons only after both the panel/footer opacity fades complete (280ms)
// and the resizing shell has expanded past both controls' hit areas.
const DETAILS_INTERACTIVE_DELAY_MS = 380

interface Props {
  notice: IslandNotice | null
  obscured: boolean
  onOpenChange: (open: boolean) => void
  onHeightChange: (height: number) => void
  onPhaseChange: (phase: OrderIslandPhase) => void
}

/** Keep the outgoing content mounted while the navbar returns to its resting size. */
export default function OrderSuccessIsland({ notice, obscured, onOpenChange, onHeightChange, onPhaseChange }: Props) {
  const clearNotice = useAppStore((s) => s.clearIslandNotice)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const [content, setContent] = useState<IslandNotice | null>(null)
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [phase, setPhase] = useState<OrderIslandPhase>('processing')
  const [detailsInteractive, setDetailsInteractive] = useState(false)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const foreground = useIslandForeground()
  const layerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const isOwnedByCurrentSession = (item: IslandNotice | null) =>
    !item || !item.sessionKey || item.sessionKey === currentSessionKey
  const activeNotice = isOwnedByCurrentSession(notice) ? notice : null
  const renderedContent = isOwnedByCurrentSession(content) ? content : null

  useLayoutEffect(() => {
    if (activeNotice) setPhase('processing')
  }, [activeNotice?.id])

  useLayoutEffect(() => onPhaseChange(phase), [phase, onPhaseChange])

  useLayoutEffect(() => {
    if (phase !== 'details') {
      onHeightChange(112)
      return
    }
    const panel = panelRef.current
    if (!panel) return
    // Measure the natural content, never the animated shell. Long names and
    // larger text can grow vertically without moving the document beneath it.
    const measure = () => onHeightChange(Math.ceil(panel.getBoundingClientRect().height) + 2)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [renderedContent, phase, onHeightChange])

  useLayoutEffect(() => {
    if (activeNotice) {
      setContent(activeNotice)
    } else if (content && !isOwnedByCurrentSession(content)) {
      // Session changed: purge immediately without waiting for the close transition.
      setContent(null)
    }
    if (obscured) {
      setOpen(false)
      onOpenChange(false)
      return
    }
    if (!activeNotice) {
      setOpen(false)
      if (!content || !isOwnedByCurrentSession(content)) onOpenChange(false)
      return
    }
    // Commit the resting geometry first, then transition the same shell.
    let secondFrame = 0
    const frame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        setOpen(true)
        onOpenChange(true)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(secondFrame)
    }
  }, [activeNotice, content, currentSessionKey, obscured, onOpenChange])

  const spinFallback = useCallback(() => {
    const spinMs = parseFloat(getComputedStyle(layerRef.current!).getPropertyValue('--order-island-spin'))
    return (Number.isFinite(spinMs) && spinMs > 0 ? spinMs : 800) * 2
  }, [])
  const confirmDuration = useCallback(() => {
    const confirmMs = parseFloat(getComputedStyle(layerRef.current!).getPropertyValue('--order-island-confirm'))
    return Number.isFinite(confirmMs) && confirmMs > 0 ? confirmMs : 800
  }, [])
  const presentationPaused = !open || obscured
  const acceptedId = activeNotice?.kind === 'order_success' ? activeNotice.id : undefined
  // The animation iteration normally advances the spinner. The fallback
  // guarantees details for an already accepted order when that event is absent.
  useIslandTimeout(!reducedMotion && phase === 'processing' ? acceptedId : undefined, spinFallback,
    presentationPaused, () => setPhase('confirmed'))
  useIslandTimeout(!reducedMotion && phase === 'confirmed' ? acceptedId : undefined, confirmDuration,
    presentationPaused, () => setPhase('details'))
  useEffect(() => {
    if (!presentationPaused && foreground && reducedMotion && acceptedId !== undefined) {
      setPhase('details')
    }
  }, [acceptedId, presentationPaused, foreground, reducedMotion])

  useLayoutEffect(() => {
    setHovered(false)
    setFocused(false)
  }, [activeNotice?.id, obscured])

  useIslandExpiry(activeNotice?.id, activeNotice?.durationMs ?? 7000,
    phase !== 'details' || presentationPaused || hovered || focused)

  useEffect(() => {
    if (activeNotice || !content) return
    const finishExit = () => {
      setContent(null)
      onOpenChange(false)
    }
    if (reducedMotion || obscured) {
      finishExit()
      return
    }
    // Keep the obsidian shell and hidden navbar until outgoing content reaches
    // opacity 0 so returning navbar controls never overlap outgoing order copy.
    const timer = window.setTimeout(finishExit, EXIT_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [activeNotice, content, obscured, reducedMotion, onOpenChange])

  const effectiveOpen = open && !obscured && renderedContent !== null
  const pending = renderedContent?.type === 'info'
  const detailsVisible = effectiveOpen && phase === 'details'

  useLayoutEffect(() => {
    if (!detailsVisible) {
      setDetailsInteractive(false)
      return
    }
    if (reducedMotion) {
      setDetailsInteractive(true)
      return
    }
    setDetailsInteractive(false)
    const timer = window.setTimeout(() => setDetailsInteractive(true), DETAILS_INTERACTIVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [detailsVisible, reducedMotion, renderedContent?.id])
  const announcement = useFeedbackAnnouncement(activeNotice,
    acceptedId !== undefined
      ? [activeNotice?.title, activeNotice?.subtitle].filter(Boolean).join('，')
      : activeNotice?.payload?.renewal ? '正在提交续费' : '正在确认支付',
    effectiveOpen && (acceptedId === undefined || phase !== 'processing'))

  return (
    <div
      ref={layerRef}
      className="order-island-layer"
      data-open={effectiveOpen}
      data-phase={phase}
      data-obscured={obscured || undefined}
      aria-hidden={!effectiveOpen}
      style={obscured ? { visibility: 'hidden' } : undefined}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && detailsVisible && renderedContent) clearNotice(renderedContent.id)
      }}
    >
      <span className="sr-only" role="status" aria-atomic="true">
        {announcement}
      </span>
      {renderedContent && (
        <>
          <div className="order-island-payment" aria-hidden="true">
            <span className="order-island-payment-halo" />
            <span className="order-island-payment-mark">
              <svg className="order-island-payment-symbol" viewBox="0 0 64 64" fill="none">
                <circle className="order-island-ring-track" cx="32" cy="32" r="24" />
                <g className="order-island-spinner" onAnimationIteration={() => {
                  // Finish the current revolution only after the server accepts the order.
                  if (acceptedId !== undefined && phase === 'processing' && !presentationPaused && isIslandForeground()) {
                    setPhase('confirmed')
                  }
                }}>
                  <circle className="order-island-ring" cx="32" cy="32" r="24" pathLength="1" />
                </g>
                <path className="order-island-payment-check" d="m21 32 8 8 15-16" pathLength="1" />
              </svg>
            </span>
            <HeartBurst distance={40} delay={160} color="currentColor" />
          </div>
          <div className="order-island-panel" ref={panelRef} aria-hidden={!detailsVisible}>
            <div className="order-island-header">
              <span className="order-island-icon" data-pending={pending} data-animate={detailsVisible} aria-hidden="true" key={renderedContent.id}>
                <span className="order-island-icon-halo" />
                <span className="order-island-icon-face">
                  {pending ? <Clock size={19} /> : (
                    <svg className="order-island-check" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m20 6-11 11-5-5" pathLength="1" />
                    </svg>
                  )}
                </span>
                {pending ? (
                  <span className="order-island-orbit">
                    <svg viewBox="0 0 44 44" fill="none">
                      <circle cx="22" cy="22" r="20" pathLength="1" />
                    </svg>
                  </span>
                ) : <HeartBurst distance={29} delay={340} color="currentColor" />}
              </span>
              <span className="order-island-copy">
                <strong>{renderedContent.title || '兑换成功'}</strong>
                <span title={renderedContent.subtitle}>{renderedContent.subtitle}</span>
              </span>
              <button
                type="button"
                className="order-island-dismiss"
                aria-label={renderedContent.payload?.renewal ? '收起续费提示' : '收起兑换提示'}
                tabIndex={detailsInteractive ? 0 : -1}
                disabled={!detailsInteractive}
                onClick={() => clearNotice(renderedContent.id)}
              >
                <span className="order-island-dismiss-chip" aria-hidden="true">
                  <X size={14} aria-hidden="true" />
                </span>
              </button>
            </div>
            <div className="order-island-footer">
              <span>{pending ? '可在订单中查看进度' : '内容已保存至订单'}</span>
              <button
                type="button"
                className="order-island-action"
                data-testid="order-success-island"
                tabIndex={detailsInteractive ? 0 : -1}
                disabled={!detailsInteractive}
                onClick={() => {
                  if (useAppStore.getState().islandNotice?.id !== renderedContent.id) return
                  if (
                    renderedContent.sessionKey
                    && getAuthSessionScopeKey(useAuthStore.getState()) !== renderedContent.sessionKey
                  ) {
                    clearNotice(renderedContent.id)
                    return
                  }
                  clearNotice(renderedContent.id)
                  renderedContent.onAction?.()
                }}
              >
                {renderedContent.actionLabel || '查看订单'}<ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
