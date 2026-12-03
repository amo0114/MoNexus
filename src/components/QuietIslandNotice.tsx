import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check } from 'lucide-react'
import { useFeedbackAnnouncement, useFeedbackFocus } from '../hooks/useFeedbackPresentation'
import { useMediaQuery } from '../hooks/useMediaQuery'
import type { IslandNotice } from '../stores/appStore'
import FeedbackIcon from './ui/FeedbackIcon'
import './QuietIslandNotice.css'

const EXIT_MS = 250
const ENTER_MS = 350
const REDUCED_ENTER_MS = 80

interface Props {
  notice: IslandNotice | null
  suppressed: boolean
  onDismiss: () => void
  onVisibleChange: (visible: boolean) => void
  onInteractingChange?: (interacting: boolean) => void
}

/** Retain only presentation during exit; ownership and expiry stay in Layout. */
export default function QuietIslandNotice({ notice, suppressed, onDismiss, onVisibleChange, onInteractingChange }: Props) {
  const [content, setContent] = useState<IslandNotice | null>(null)
  const [entered, setEntered] = useState(false)
  const hovered = useRef(false)
  const onInteractingChangeRef = useRef(onInteractingChange)
  const focus = useFeedbackFocus()
  const open = Boolean(notice) && !suppressed
  const announcement = useFeedbackAnnouncement(notice, notice?.kind === 'copy'
    ? notice.title || '已复制到剪贴板' : notice?.message ?? '', open)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const contentId = content?.id

  useLayoutEffect(() => {
    setEntered(false)
    if (!open || contentId === undefined) return
    const timer = window.setTimeout(() => setEntered(true), reducedMotion ? REDUCED_ENTER_MS : ENTER_MS)
    return () => window.clearTimeout(timer)
  }, [open, contentId, reducedMotion])

  useLayoutEffect(() => {
    onInteractingChangeRef.current = onInteractingChange
  }, [onInteractingChange])

  const resetInteraction = useCallback(() => {
    hovered.current = false
    onInteractingChangeRef.current?.(false)
  }, [])
  useLayoutEffect(() => resetInteraction, [resetInteraction])

  useLayoutEffect(() => {
    if (suppressed) {
      setContent(null)
      resetInteraction()
      onVisibleChange(false)
      return
    }
    if (notice) {
      setContent(notice)
      onVisibleChange(true)
      return
    }
    const timer = window.setTimeout(() => {
      setContent(null)
      resetInteraction()
      onVisibleChange(false)
    }, reducedMotion ? 0 : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [notice, suppressed, reducedMotion, onVisibleChange, resetInteraction])

  if (!content || suppressed) return null
  const copy = content.kind === 'copy'
  const message = copy ? content.title || '已复制到剪贴板' : content.message

  const dismiss = () => {
    const navbar = focus.regionRef.current?.closest<HTMLElement>('.navbar-shell')
    focus.restoreFocus(() => [navbar?.querySelector<HTMLElement>('button[aria-label="MoNexus 首页"]'), navbar])
    onDismiss()
  }

  return (
    <div
      ref={focus.regionRef}
      onFocusCapture={(event) => {
        focus.rememberFocus(event)
        onInteractingChange?.(true)
      }}
      onBlurCapture={() => onInteractingChange?.(hovered.current)}
      className="quiet-island-layer absolute inset-0 flex items-center justify-center"
      data-open={open}
      aria-hidden={!open}
      style={{ '--quiet-island-close': `${EXIT_MS}ms` } as CSSProperties}
    >
      <span role="status" aria-atomic="true" className="sr-only">{announcement}</span>
      <button
        type="button"
        data-testid="quiet-island-notice"
        disabled={!open}
        tabIndex={open ? 0 : -1}
        aria-label={`${message}，关闭提示`}
        onClick={dismiss}
        onKeyDown={(event) => { if (event.key === 'Escape') dismiss() }}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.animationName === 'quietIslandIn') {
            setEntered(true)
          }
        }}
        onPointerEnter={(event) => {
          if (entered && event.pointerType === 'mouse') {
            hovered.current = true
            onInteractingChange?.(true)
          }
        }}
        onPointerLeave={(event) => {
          hovered.current = false
          onInteractingChange?.(event.currentTarget.contains(document.activeElement))
        }}
        className="apple-island-stadium quiet-island-surface flex items-center justify-center cursor-pointer select-none focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
      >
        <span key={content.id} className="quiet-island-copy flex min-w-0 items-center justify-center gap-2" aria-hidden="true">
          {copy ? (
            <span className="quiet-island-copy-badge flex items-center justify-center shrink-0 w-6 h-6 rounded-full">
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            </span>
          ) : (
            <span className="quiet-island-tone-badge flex items-center justify-center shrink-0 w-6 h-6 rounded-full">
              <FeedbackIcon tone={content.type} className="w-3.5 h-3.5 shrink-0" />
            </span>
          )}
          <span className={`min-w-0 truncate quiet-island-text ${copy ? 'text-xs font-semibold' : 'text-[13px] font-medium'}`}>
            {message}
          </span>
        </span>
      </button>
    </div>
  )
}
