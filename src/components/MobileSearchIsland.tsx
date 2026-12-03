import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useMediaQuery } from '../hooks/useMediaQuery'
import StoreSearchPanel from './StoreSearchPanel'
import { useAppStore, type Toast } from '../stores/appStore'
import FeedbackIslandHost from './FeedbackIslandHost'
import './MobileSearchIsland.css'

interface Props {
  open: boolean
  feedback?: Toast | null
  feedbackSuppressed?: boolean
  feedbackSessionKey?: string
  anchorRef: RefObject<HTMLDivElement>
  backdropRootRef: RefObject<HTMLElement>
  triggerRef: RefObject<HTMLButtonElement>
  onClose: () => void
  onPresenceChange: (present: boolean) => void
}

function restoreSearchFocus(trigger: HTMLButtonElement | null, navbar: HTMLElement | null) {
  const inlineSearch = document.querySelector<HTMLInputElement>('main input[aria-label="搜索商品"]')
  const brand = navbar?.querySelector<HTMLButtonElement>('button[aria-label="MoNexus 首页"]')
  for (const target of [trigger, inlineSearch, brand]) {
    if (!target?.isConnected || target.disabled || target.closest('[hidden], [inert], [aria-hidden="true"]')) continue
    target.focus({ preventScroll: true })
    if (document.activeElement === target) return
  }
}

/** Morph only a decorative surface. Content keeps its final, unscaled layout. */
export default function MobileSearchIsland({ open, feedback = null, feedbackSuppressed = false, feedbackSessionKey, anchorRef, backdropRootRef, triggerRef, onClose, onPresenceChange }: Props) {
  const [present, setPresent] = useState(open)
  const [expanded, setExpanded] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const hasEntered = useRef(false)
  const focusFrame = useRef(0)
  const restoreFocusPending = useRef(false)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')

  useLayoutEffect(() => () => cancelAnimationFrame(focusFrame.current), [])

  useLayoutEffect(() => {
    if (open) setPresent(true)
  }, [open])

  useLayoutEffect(() => {
    onPresenceChange(present)
    return () => onPresenceChange(false)
  }, [present, onPresenceChange])

  // Runs in the commit that unmounts the surface. onPresenceChange(false) above makes
  // the parent remove inert from the navbar synchronously in this same commit.
  useLayoutEffect(() => {
    if (present || !restoreFocusPending.current) return
    restoreFocusPending.current = false
    focusFrame.current = requestAnimationFrame(() => {
      const focused = document.activeElement
      if (focused && focused !== document.body) return
      if (useAppStore.getState().modalDepth === 0) {
        restoreSearchFocus(triggerRef.current, backdropRootRef.current)
      }
    })
  }, [present, triggerRef, backdropRootRef])

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape' && useAppStore.getState().modalDepth === 0) {
        event.preventDefault()
        onClose()
      }
    }

    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target)) onClose()
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open, present, onClose])

  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = anchorRef.current
    if (!present || !panel || !anchor) return
    const measure = () => {
      const width = panel.offsetWidth
      const height = panel.offsetHeight
      if (!width || !height) return
      const sx = anchor.offsetWidth / width
      const sy = anchor.offsetHeight / height
      const radius = parseFloat(getComputedStyle(anchor).borderTopLeftRadius) || 0
      panel.style.setProperty('--search-scale-x', String(sx))
      panel.style.setProperty('--search-scale-y', String(sy))
      // Compensate the corner radius so the compressed surface matches the pill.
      panel.style.setProperty('--search-rest-radius', `${radius / sx}px / ${radius / sy}px`)
      const bottom = `calc(var(--safe-top) + ${12 + height}px)`
      const style = document.documentElement.style
      if (style.getPropertyValue('--search-island-bottom') !== bottom) style.setProperty('--search-island-bottom', bottom)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    observer.observe(anchor)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--search-island-bottom')
    }
  }, [present, anchorRef])

  useLayoutEffect(() => {
    if (!present) return
    if (open) {
      cancelAnimationFrame(focusFrame.current)
      if (reducedMotion || hasEntered.current) {
        setExpanded(true)
        return
      }
      // Give the resting surface one paint. Later reversals use the in-flight
      // CSS transform directly, without snapping back to either endpoint.
      let secondFrame = 0
      const frame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => {
          hasEntered.current = true
          setExpanded(true)
        })
      })
      return () => { cancelAnimationFrame(frame); cancelAnimationFrame(secondFrame) }
    }
    setExpanded(false)
    const finish = () => {
      // Focus is restored after this update commits (see above): a frame requested here
      // could run before React commits it, while the trigger is still inert.
      restoreFocusPending.current = true
      setPresent(false)
      hasEntered.current = false
    }
    if (reducedMotion) { finish(); return }
    const duration = parseFloat(getComputedStyle(panelRef.current!).getPropertyValue('--search-close-duration')) || 350
    const timer = window.setTimeout(finish, duration)
    return () => window.clearTimeout(timer)
  }, [open, present, reducedMotion])

  if (!present) return null
  return (
    <>
      {backdropRootRef.current && createPortal(
        <div className="mobile-search-backdrop" data-open={expanded} aria-hidden="true" onClick={onClose} />,
        backdropRootRef.current,
      )}
      <div
        ref={panelRef}
        className="mobile-search-island"
        data-open={expanded}
        data-closing={!open}
        data-testid="mobile-search-island"
        onKeyDown={(event) => {
          if (!open || event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
          const controls = event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled')
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault()
            const destination = event.shiftKey ? last : first
            destination.focus({ preventScroll: true })
          }
        }}
      >
        <div className="mobile-search-surface" aria-hidden="true" />
        <div className="mobile-search-content" aria-hidden={!open} ref={(element) => {
          if (!element) return
          if (open) element.removeAttribute('inert')
          else element.setAttribute('inert', '')
        }}>
          <StoreSearchPanel active={open} onClose={onClose} />
          <FeedbackIslandHost key={feedbackSessionKey} notice={feedback} placement="search" suppressed={!open || feedbackSuppressed} />
        </div>
      </div>
    </>
  )
}
