import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '../../stores/appStore'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogPortal = DialogPrimitive.Portal
export const DialogClose = DialogPrimitive.Close

const activeDialogLayers = new Set<number>()

function claimDialogLayer(): number {
  const next = activeDialogLayers.size === 0 ? 0 : Math.max(...activeDialogLayers) + 1
  activeDialogLayers.add(next)
  return next
}

function releaseDialogLayer(layer: number): void {
  activeDialogLayers.delete(layer)
}

/**
 * Allocates a monotonically higher stacking slot for nested dialogs/sheets so
 * child overlays (`z: 45 + layer * 10`) properly dim parent panels (`z: 50 + (layer - 1) * 10`).
 */
export function useDialogStackLayer(enabled = true) {
  const [layer, setLayer] = useState(0)
  useLayoutEffect(() => {
    if (!enabled) return
    const assigned = claimDialogLayer()
    setLayer(assigned)
    return () => releaseDialogLayer(assigned)
  }, [enabled])
  return {
    layer,
    overlayZIndex: 45 + layer * 10,
    contentZIndex: 50 + layer * 10,
  }
}

type OverlayProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & {
  instantClose?: boolean
}
export const DialogOverlay = forwardRef<HTMLDivElement, OverlayProps>(
  ({ className = '', instantClose = false, ...props }, ref) => {
    // 全局模态计数：overlay 挂载即 +1、卸载 -1（嵌套弹窗自然正确）。
    // Overlay 退场动画（200ms）>= Content 退场（190ms），确保退场完成后才释放 modalDepth。
    const modalOpened = useAppStore((s) => s.modalOpened)
    const modalClosed = useAppStore((s) => s.modalClosed)
    useEffect(() => {
      modalOpened()
      return () => modalClosed()
    }, [modalOpened, modalClosed])
    return (
      <DialogPrimitive.Overlay
        ref={ref}
        data-instant-close={instantClose ? 'true' : undefined}
        className={`modal-overlay ${className}`}
        {...props}
      />
    )
  },
)
DialogOverlay.displayName = 'DialogOverlay'

type ContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  /** Hide the default top-right X (e.g. nested crop dialog provides its own). */
  hideClose?: boolean
  /** Disable mobile grab-handle swipe-to-dismiss (e.g. while an in-flight command locks dismissal). */
  disableSwipeDismiss?: boolean
  /** Skip exit animation for seamless sheet-to-sheet handoff (e.g. SKU confirm -> PurchaseModal). */
  instantClose?: boolean
}
/**
 * Dual-form dialog content (spec M3 / Wave 2B):
 * - ≥md: centered card (original behavior, visually unchanged).
 * - <md: bottom sheet — full-bleed, top-rounded, slides up/down symmetrically,
 *   visualViewport keyboard-safe max-height, dedicated swipe-down grab handle,
 *   and depth-paired overlay z-index for nested dialogs.
 */
export const DialogContent = forwardRef<HTMLDivElement, ContentProps>(
  ({ className = '', children, hideClose = false, disableSwipeDismiss = false, instantClose = false, style, ...props }, ref) => {
    const isMobile = useIsMobileViewport()
    const { overlayZIndex, contentZIndex } = useDialogStackLayer(true)
    const visualViewport = useMobileVisualViewport(true)
    const swipeCloseRef = useRef<HTMLButtonElement>(null)
    const triggerSwipeClose = useCallback(() => {
      swipeCloseRef.current?.click()
    }, [])
    const swipe = useSheetSwipeDismiss({
      onDismiss: triggerSwipeClose,
      disabled: !isMobile || disableSwipeDismiss,
    })

    const hasExplicitZClass = /\bz-/.test(className)
    const mobileKeyboardStyle: React.CSSProperties | undefined =
      isMobile && visualViewport.keyboardOpen && visualViewport.maxHeightPx != null
        ? {
            maxHeight: `${visualViewport.maxHeightPx}px`,
            bottom: `${visualViewport.bottomOffsetPx}px`,
          }
        : undefined

    const mergedStyle: React.CSSProperties = {
      ...(!hasExplicitZClass && contentZIndex > 50 ? { zIndex: contentZIndex } : undefined),
      ...mobileKeyboardStyle,
      ...swipe.surfaceStyle,
      ...style,
    }

    return (
      <DialogPortal>
        <DialogOverlay
          instantClose={instantClose}
          style={!hasExplicitZClass && overlayZIndex > 45 ? { zIndex: overlayZIndex } : undefined}
        />
        <DialogPrimitive.Content
          ref={ref}
          data-sheet-surface="true"
          data-instant-close={instantClose ? 'true' : undefined}
          style={Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined}
          className={`modal fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 focus-visible:outline-none
            max-md:sheet-enter max-md:inset-x-0 max-md:bottom-0 max-md:top-auto
            max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0
            max-md:rounded-b-none max-md:rounded-t-2xl max-md:max-h-[92dvh]
            max-md:p-5 max-md:pb-[calc(1.25rem+var(--safe-bottom))] ${className}`}
          {...props}
        >
          <div
            aria-hidden="true"
            data-testid="sheet-grab-handle"
            {...swipe.handleProps}
            className="md:hidden -mt-3 mb-1 flex items-center justify-center py-2.5 touch-none select-none shrink-0 cursor-grab active:cursor-grabbing"
          >
            <span className="h-1 w-10 rounded-full bg-[var(--color-border)]" />
          </div>
          <DialogPrimitive.Close
            ref={swipeCloseRef}
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only pointer-events-none"
          />
          {children}
          {!hideClose && (
            <DialogPrimitive.Close
              className="icon-btn absolute right-4 top-4 rounded-md p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)] transition-colors focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    )
  },
)
DialogContent.displayName = 'DialogContent'

type TitleProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
export const DialogTitle = forwardRef<HTMLHeadingElement, TitleProps>(({ className = '', ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={`font-heading text-lg font-semibold text-[var(--color-text)] ${className}`}
    {...props}
  />
))
DialogTitle.displayName = 'DialogTitle'

type DescriptionProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
export const DialogDescription = forwardRef<HTMLParagraphElement, DescriptionProps>(({ className = '', ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={`text-sm text-[var(--color-text-muted)] mt-2 ${className}`}
    {...props}
  />
))
DialogDescription.displayName = 'DialogDescription'
