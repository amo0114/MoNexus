import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '../../stores/appStore'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport'
import {
  useSheetEntranceInterrupt,
  useSheetSwipeDismiss,
} from '../../hooks/useSheetSwipeDismiss'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogPortal = DialogPrimitive.Portal
export const DialogClose = DialogPrimitive.Close

const BASE_CONTENT_Z = 50
const LAYER_STEP_Z = 10
const OVERLAY_OFFSET_Z = 5

/** Active portal-mounted dialog layers mapped from instance symbol -> assigned content z-index. */
const activeDialogLayers = new Map<symbol, number>()

function claimDialogZ(token: symbol, minContentZ: number): number {
  let maxActive = 0
  for (const z of activeDialogLayers.values()) {
    if (z > maxActive) maxActive = z
  }
  const nextZ = maxActive === 0 ? Math.max(BASE_CONTENT_Z, minContentZ) : Math.max(minContentZ, maxActive + LAYER_STEP_Z)
  activeDialogLayers.set(token, nextZ)
  return nextZ
}

function releaseDialogZ(token: symbol): void {
  activeDialogLayers.delete(token)
}

export function parseExplicitZIndex(className: string): number | null {
  const bracketMatch = className.match(/(?:^|\s)!?z-\[(\d+)\](?:\s|$)/)
  if (bracketMatch) return Number(bracketMatch[1])
  const scaleMatch = className.match(/(?:^|\s)!?z-(\d+)(?:\s|$)/)
  if (scaleMatch) return Number(scaleMatch[1])
  return null
}

function stripZIndexClasses(className: string): string {
  return className.replace(/(?:^|\s)!?z-(?:\[\d+\]|\d+)(?=\s|$)/g, ' ').trim()
}

export function assignRef<T>(ref: React.ForwardedRef<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
  } else {
    ref.current = value
  }
}

/**
 * Portal-scoped stacking coordinator for Radix Dialogs/Drawers/SideSheets.
 *
 * Unlike outer `open`-prop hooks, `register()` is invoked inside `DialogPortal`
 * children (`DialogOverlay` and the surface `DialogPrimitive.Content`), so:
 * - Closed `<Dialog open={false}><DialogContent>` instances claim ZERO slots.
 * - Exiting surfaces KEEP their slot for the entire Radix Presence exit animation
 *   (overlay 200ms >= content 190ms), so a newly opened dialog always stacks ABOVE
 *   an exiting drawer/sheet (e.g. MobileNavDrawer -> CheckinModal).
 * - Explicit `z-*` callers (e.g. `!z-[120]`) get paired overlays (`z - 5`) and reserve
 *   their ceiling so subsequent child dialogs stack above them.
 */
export function useDialogPortalPresence(minContentZ = BASE_CONTENT_Z) {
  const [claimedZ, setClaimedZ] = useState<number | null>(null)
  const tokenRef = useRef<symbol | null>(null)
  const mountCountRef = useRef(0)
  const minZRef = useRef(minContentZ)
  minZRef.current = minContentZ

  const register = useCallback(() => {
    mountCountRef.current += 1
    if (mountCountRef.current === 1) {
      const token = Symbol('dialog-layer')
      tokenRef.current = token
      const assigned = claimDialogZ(token, minZRef.current)
      setClaimedZ(assigned)
    }
    return () => {
      mountCountRef.current = Math.max(0, mountCountRef.current - 1)
      if (mountCountRef.current === 0 && tokenRef.current) {
        releaseDialogZ(tokenRef.current)
        tokenRef.current = null
        setClaimedZ(null)
      }
    }
  }, [])

  const contentZIndex = claimedZ ?? Math.max(BASE_CONTENT_Z, minContentZ)
  const overlayZIndex = contentZIndex - OVERLAY_OFFSET_Z
  return {
    overlayZIndex,
    contentZIndex,
    register,
  }
}

type OverlayProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & {
  instantClose?: boolean
  /** Internal portal presence lifecycle callback from useDialogPortalPresence. */
  onPresenceMount?: () => () => void
}
export const DialogOverlay = forwardRef<HTMLDivElement, OverlayProps>(
  ({ className = '', instantClose = false, onPresenceMount, ...props }, ref) => {
    useLayoutEffect(() => {
      if (!onPresenceMount) return
      return onPresenceMount()
    }, [onPresenceMount])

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

type ContentSurfaceProps = ContentProps & {
  explicitZ: number | null
  contentZIndex: number
  onPresenceMount: () => () => void
}

const DialogContentSurface = forwardRef<HTMLDivElement, ContentSurfaceProps>(
  (
    {
      className = '',
      children,
      hideClose = false,
      disableSwipeDismiss = false,
      instantClose = false,
      explicitZ,
      contentZIndex,
      onPresenceMount,
      style,
      ...props
    },
    forwardedRef,
  ) => {
    useLayoutEffect(() => onPresenceMount(), [onPresenceMount])

    const isMobile = useIsMobileViewport()
    const isMobileRef = useRef(isMobile)
    isMobileRef.current = isMobile
    const contentRef = useRef<HTMLDivElement | null>(null)
    const entranceInterrupt = useSheetEntranceInterrupt(contentRef)
    // Sample live compositor translateY in memory during render (before React commits
    // data-state="closed") so controlled closes inside an earlier rAF never lag by 1 frame.
    if (isMobile && !instantClose) {
      entranceInterrupt.sampleBeforeDismiss()
    }
    const visualViewport = useMobileVisualViewport(true)
    const swipeCloseRef = useRef<HTMLButtonElement>(null)
    const triggerSwipeClose = useCallback(() => {
      swipeCloseRef.current?.click()
    }, [])
    const swipe = useSheetSwipeDismiss({
      onDismiss: triggerSwipeClose,
      surfaceRef: contentRef,
      disabled: !isMobile || disableSwipeDismiss,
    })

    // Freeze exit animation axis once closing begins so resizing across `md` mid-exit
    // never restarts Content's animation past Overlay's 200ms fade-out. If reopened
    // before unmount, MutationObserver immediately re-syncs exitMode to the live viewport.
    const [exitMode, setExitMode] = useState<'sheet' | 'modal'>(() => (isMobile ? 'sheet' : 'modal'))
    const exitModeRef = useRef(exitMode)
    exitModeRef.current = exitMode

    useLayoutEffect(() => {
      if (contentRef.current?.getAttribute('data-state') === 'closed') return
      if (isMobile) {
        entranceInterrupt.startTracking()
      } else {
        entranceInterrupt.resetInterruptOffset()
      }
      setExitMode(isMobile ? 'sheet' : 'modal')
    }, [isMobile, entranceInterrupt])

    useEffect(() => {
      const el = contentRef.current
      if (!el || typeof MutationObserver === 'undefined') return
      const observer = new MutationObserver(() => {
        const state = el.getAttribute('data-state')
        if (state === 'open') {
          entranceInterrupt.resetInterruptOffset()
          if (isMobileRef.current) entranceInterrupt.startTracking()
          setExitMode(isMobileRef.current ? 'sheet' : 'modal')
        } else if (state === 'closed' && exitModeRef.current === 'sheet' && !instantClose) {
          entranceInterrupt.commitInterruptOffset()
        }
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-state'] })
      return () => observer.disconnect()
    }, [instantClose, entranceInterrupt])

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

    const needsInlineZ = explicitZ === null ? contentZIndex > BASE_CONTENT_Z : contentZIndex > explicitZ
    const resolvedClassName =
      explicitZ !== null && contentZIndex > explicitZ ? stripZIndexClasses(className) : className

    const mergedStyle: React.CSSProperties = {
      ...(needsInlineZ ? { zIndex: contentZIndex } : undefined),
      ...mobileKeyboardStyle,
      ...swipe.surfaceStyle,
      ...style,
    }

    const { onAnimationStart, onAnimationEnd, onEscapeKeyDown, onPointerDownOutside, ...restContentProps } = props

    return (
      <DialogPrimitive.Content
        ref={setRefs}
        data-sheet-surface="true"
        data-exit-mode={exitMode}
        data-instant-close={instantClose ? 'true' : undefined}
        style={Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined}
        onEscapeKeyDown={(e) => {
          onEscapeKeyDown?.(e)
          if (!e.defaultPrevented && exitModeRef.current === 'sheet' && !instantClose) {
            entranceInterrupt.sampleBeforeDismiss()
          }
        }}
        onPointerDownOutside={(e) => {
          onPointerDownOutside?.(e)
          if (!e.defaultPrevented && exitModeRef.current === 'sheet' && !instantClose) {
            entranceInterrupt.sampleBeforeDismiss()
          }
        }}
        onAnimationStart={(e) => {
          onAnimationStart?.(e)
          entranceInterrupt.handleAnimationStart(e)
        }}
        onAnimationEnd={(e) => {
          onAnimationEnd?.(e)
          entranceInterrupt.handleAnimationEnd(e)
        }}
        className={`modal fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 focus-visible:outline-none
          max-md:sheet-enter max-md:inset-x-0 max-md:bottom-0 max-md:top-auto
          max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0
          max-md:rounded-b-none max-md:rounded-t-2xl max-md:max-h-[92dvh]
          max-md:p-5 max-md:pb-[calc(1.25rem+var(--safe-bottom))] ${resolvedClassName}`}
        {...restContentProps}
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
            onClick={() => {
              if (exitModeRef.current === 'sheet' && !instantClose) entranceInterrupt.sampleBeforeDismiss()
            }}
            className="icon-btn absolute right-4 top-4 rounded-md p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)] transition-colors focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    )
  },
)
DialogContentSurface.displayName = 'DialogContentSurface'

/**
 * Dual-form dialog content (spec M3 / Wave 2B):
 * - ≥md: centered card (original behavior, visually unchanged).
 * - <md: bottom sheet — full-bleed, top-rounded, slides up/down symmetrically,
 *   visualViewport keyboard-safe max-height, dedicated swipe-down grab handle,
 *   and portal-scoped depth-paired overlay z-index for nested dialogs.
 */
export const DialogContent = forwardRef<HTMLDivElement, ContentProps>(
  ({ className = '', children, hideClose = false, disableSwipeDismiss = false, instantClose = false, style, ...props }, ref) => {
    const explicitZ = parseExplicitZIndex(className)
    const { overlayZIndex, contentZIndex, register } = useDialogPortalPresence(explicitZ ?? BASE_CONTENT_Z)

    return (
      <DialogPortal>
        <DialogOverlay
          instantClose={instantClose}
          onPresenceMount={register}
          style={overlayZIndex > BASE_CONTENT_Z - OVERLAY_OFFSET_Z ? { zIndex: overlayZIndex } : undefined}
        />
        <DialogContentSurface
          ref={ref}
          className={className}
          hideClose={hideClose}
          disableSwipeDismiss={disableSwipeDismiss}
          instantClose={instantClose}
          explicitZ={explicitZ}
          contentZIndex={contentZIndex}
          onPresenceMount={register}
          style={style}
          {...props}
        >
          {children}
        </DialogContentSurface>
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
