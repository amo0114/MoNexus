import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { forwardRef, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { assignRef, DialogOverlay, useDialogPortalPresence } from './Dialog'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import {
  captureSheetEntranceInterruptOffset,
  useSheetSwipeDismiss,
} from '../../hooks/useSheetSwipeDismiss'

interface SideSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  /** Right-aligned header slot (status chip, refresh…). */
  meta?: ReactNode
  /** Sticky footer for the primary decision of the sheet. */
  footer?: ReactNode
  children: ReactNode
  /** Width tier on ≥md. */
  size?: 'md' | 'lg'
  testId?: string
  /** Block dismissal while a command is in flight. */
  locked?: boolean
}

interface SideSheetSurfaceProps {
  open: boolean
  onRequestClose: () => void
  title: ReactNode
  description?: ReactNode
  meta?: ReactNode
  footer?: ReactNode
  children: ReactNode
  size: 'md' | 'lg'
  testId?: string
  locked: boolean
  contentZIndex: number
  onPresenceMount: () => () => void
}

const SideSheetSurface = forwardRef<HTMLDivElement, SideSheetSurfaceProps>(
  (
    {
      open,
      onRequestClose,
      title,
      description,
      meta,
      footer,
      children,
      size,
      testId,
      locked,
      contentZIndex,
      onPresenceMount,
      ...rest
    },
    forwardedRef,
  ) => {
    useLayoutEffect(() => onPresenceMount(), [onPresenceMount])

    const isMobile = useIsMobileViewport()
    const contentRef = useRef<HTMLDivElement | null>(null)
    const slideUpStartedAtRef = useRef<number | null>(
      isMobile && typeof performance !== 'undefined' ? performance.now() : null,
    )
    const prevOpenRef = useRef(open)
    const prevIsMobileRef = useRef(isMobile)
    // Mounted strictly inside Radix Portal, so keyboard viewport metrics stay frozen
    // through the entire 190ms exit animation (no jump on close) and clean up on unmount.
    const visualViewport = useMobileVisualViewport(true)
    const swipe = useSheetSwipeDismiss({
      onDismiss: onRequestClose,
      surfaceRef: contentRef,
      open,
      disabled: !isMobile || locked,
    })

    const [exitMode, setExitMode] = useState<'sheet' | 'drawer'>(() => (isMobile ? 'sheet' : 'drawer'))
    const exitModeRef = useRef(exitMode)
    exitModeRef.current = exitMode

    useLayoutEffect(() => {
      const wasOpen = prevOpenRef.current
      const wasMobile = prevIsMobileRef.current
      prevOpenRef.current = open
      prevIsMobileRef.current = isMobile

      if (open) {
        if ((!wasOpen && isMobile) || (!wasMobile && isMobile)) {
          slideUpStartedAtRef.current = typeof performance !== 'undefined' ? performance.now() : null
        } else if (!isMobile) {
          slideUpStartedAtRef.current = null
        }
        contentRef.current?.style.removeProperty('--sheet-drag-y')
        setExitMode(isMobile ? 'sheet' : 'drawer')
      } else if (wasOpen && exitModeRef.current === 'sheet') {
        captureSheetEntranceInterruptOffset(contentRef.current, slideUpStartedAtRef.current)
        slideUpStartedAtRef.current = null
      }
    }, [isMobile, open])

    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node
        assignRef(forwardedRef, node)
      },
      [forwardedRef],
    )

    const mobileKeyboardStyle: React.CSSProperties | undefined =
      isMobile && visualViewport.keyboardOpen && visualViewport.maxHeightPx != null
        ? {
            maxHeight: `${visualViewport.maxHeightPx}px`,
            bottom: `${visualViewport.bottomOffsetPx}px`,
          }
        : undefined

    const contentStyle: React.CSSProperties | undefined =
      contentZIndex > 50 || mobileKeyboardStyle || swipe.surfaceStyle
        ? {
            ...(contentZIndex > 50 ? { zIndex: contentZIndex } : undefined),
            ...mobileKeyboardStyle,
            ...swipe.surfaceStyle,
          }
        : undefined

    return (
      <DialogPrimitive.Content
        ref={setRefs}
        data-testid={testId}
        data-sheet-surface="true"
        data-exit-mode={exitMode}
        style={contentStyle}
        onEscapeKeyDown={(e) => { if (locked) e.preventDefault() }}
        onPointerDownOutside={(e) => { if (locked) e.preventDefault() }}
        onAnimationStart={(e) => {
          if (e.target === e.currentTarget && e.animationName === 'slideUp' && typeof performance !== 'undefined') {
            slideUpStartedAtRef.current = performance.now()
          }
        }}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && e.animationName === 'slideUp') {
            slideUpStartedAtRef.current = null
          }
        }}
        className={`fixed z-50 flex flex-col bg-[var(--color-surface)] shadow-2xl focus-visible:outline-none
          inset-x-0 bottom-0 max-h-[92dvh] rounded-t-2xl border-t border-[var(--color-border)] max-md:sheet-enter
          md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:h-dvh md:rounded-none md:border-t-0 md:border-l
          md:data-[state=open]:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_backwards]
          ${size === 'lg' ? 'md:w-[min(46rem,100vw)]' : 'md:w-[min(32rem,100vw)]'}`}
        {...rest}
      >
        <div
          aria-hidden="true"
          data-testid="sheet-grab-handle"
          {...swipe.handleProps}
          className={`md:hidden flex items-center justify-center pt-2.5 pb-1 touch-none select-none shrink-0 ${
            locked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
          }`}
        >
          <span className="h-1 w-10 rounded-full bg-[var(--color-border)]" />
        </div>
        <header className="flex items-start gap-3 px-5 md:px-6 pt-3 md:pt-5 pb-4 border-b border-[var(--color-border)] shrink-0">
          <div className="min-w-0 flex-1">
            <DialogPrimitive.Title className="font-heading text-lg font-bold text-[var(--color-text)] truncate">
              {title}
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-1 text-xs text-[var(--color-text-muted)]">
                {description}
              </DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only">详情</DialogPrimitive.Description>
            )}
          </div>
          {meta && <div className="flex items-center gap-2 shrink-0">{meta}</div>}
          <DialogPrimitive.Close
            disabled={locked}
            aria-label="关闭"
            className="icon-btn -mr-1.5 rounded-md p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
          >
            <X className="w-4 h-4" />
          </DialogPrimitive.Close>
        </header>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 md:px-6 py-5">{children}</div>
        {footer && (
          <footer className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-5 md:px-6 py-4 pb-[calc(1rem+var(--safe-bottom))] md:pb-4">
            {footer}
          </footer>
        )}
      </DialogPrimitive.Content>
    )
  },
)
SideSheetSurface.displayName = 'SideSheetSurface'

/**
 * Detail drawer for back-office records: slides in/out from the right on ≥md
 * (keeps the list visible for context), becomes a swipe-dismissible bottom sheet
 * with visualViewport keyboard awareness on phones. Header and footer stay pinned.
 */
export default function SideSheet({
  open,
  onOpenChange,
  title,
  description,
  meta,
  footer,
  children,
  size = 'lg',
  testId,
  locked = false,
}: SideSheetProps) {
  const { overlayZIndex, contentZIndex, register } = useDialogPortalPresence(50)
  const requestClose = useCallback(() => {
    if (!locked) onOpenChange(false)
  }, [locked, onOpenChange])

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (locked && !next) return
        onOpenChange(next)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogOverlay
          onPresenceMount={register}
          style={overlayZIndex > 45 ? { zIndex: overlayZIndex } : undefined}
        />
        <SideSheetSurface
          open={open}
          onRequestClose={requestClose}
          title={title}
          description={description}
          meta={meta}
          footer={footer}
          size={size}
          testId={testId}
          locked={locked}
          contentZIndex={contentZIndex}
          onPresenceMount={register}
        >
          {children}
        </SideSheetSurface>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
