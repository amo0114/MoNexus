import type { ProductVideoSummary } from '../../../types/product'
import ProductVideoPlayer from '../ProductVideoPlayer'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { ChevronLeft, ChevronRight, Play, ZoomIn } from 'lucide-react'
import ProductMediaFrame from '../../ui/ProductMediaFrame'
import { useIsMobileViewport } from '../../../hooks/useMediaQuery'
import { useTheme } from '../../../lib/ThemeProvider'
import { resolveThemedPresetImageUrl } from '../../../data/productPresets'

interface ProductDetailGalleryProps {
  productId?: number
  promoVideo?: ProductVideoSummary | null
  productName: string
  images: string[]
  activeImage: number
  videoActive: boolean
  onVideoActiveChange: (active: boolean) => void
  onShowImage: (index: number) => void
  onMove: (direction: -1 | 1) => void
  onOpenLightbox: () => void
}

/**
 * Controlled product gallery: image list, active index, gestures and lightbox
 * intent all remain owned by the parent page. This component only renders the
 * rail/stage chrome and translates pointer + keyboard intent into callbacks.
 */
const AXIS_LOCK_PX = 8
const SWIPE_THRESHOLD_PX = 48
const SETTLE_DURATION_MS = 230

export default function ProductDetailGallery({
  productId, promoVideo,
  productName,
  images,
  activeImage,
  videoActive,
  onVideoActiveChange,
  onShowImage,
  onMove,
  onOpenLightbox,
}: ProductDetailGalleryProps) {
  const isMobile = useIsMobileViewport()
  const { theme } = useTheme()
  const displayImages = useMemo(
    () => images.map((url) => resolveThemedPresetImageUrl(url, theme) ?? url),
    [images, theme],
  )
  const coverImage = displayImages[0]
  const activeImageUrl = displayImages[activeImage] ?? coverImage
  const hasMultipleImages = images.length > 1
  const totalMediaCount = (promoVideo ? 1 : 0) + images.length
  const hasMultipleMedia = totalMediaCount > 1
  const isMobileMixed = isMobile && Boolean(promoVideo)
  const currentMediaIndex = promoVideo
    ? (videoActive ? 1 : Math.min(images.length, activeImage + 1) + 1)
    : activeImage + 1

  function moveMedia(direction: -1 | 1) {
    if (!hasMultipleMedia) return
    if (videoActive && promoVideo) {
      if (images.length === 0) return
      onVideoActiveChange(false)
      onShowImage(direction === 1 ? 0 : images.length - 1)
      return
    }
    if (promoVideo && ((activeImage === 0 && direction === -1) || (activeImage === images.length - 1 && direction === 1))) {
      onVideoActiveChange(true)
    } else {
      onMove(direction)
    }
  }

  const stageRef = useRef<HTMLDivElement | null>(null)
  const pointerStateRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    axis: 'pending' | 'x' | 'y'
    dx: number
  } | null>(null)
  const didSwipeRef = useRef(false)
  const settleTimerRef = useRef<number | null>(null)
  const windowGestureCleanupRef = useRef<(() => void) | null>(null)
  const [dragX, setDragX] = useState(0)
  const [dragPhase, setDragPhase] = useState<'idle' | 'dragging' | 'settling'>('idle')

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
  }, [])

  const clearWindowGestureListeners = useCallback(() => {
    windowGestureCleanupRef.current?.()
    windowGestureCleanupRef.current = null
  }, [])

  useEffect(
    () => () => {
      clearSettleTimer()
      clearWindowGestureListeners()
    },
    [clearSettleTimer, clearWindowGestureListeners],
  )

  useEffect(() => {
    clearSettleTimer()
    clearWindowGestureListeners()
    pointerStateRef.current = null
    setDragPhase('idle')
    setDragX(0)
  }, [activeImage, videoActive, isMobile, clearSettleTimer, clearWindowGestureListeners])

  const settleBack = useCallback(
    (hadOffset: boolean) => {
      clearSettleTimer()
      clearWindowGestureListeners()
      pointerStateRef.current = null
      if (!hadOffset) {
        setDragPhase('idle')
        setDragX(0)
        return
      }
      setDragPhase('settling')
      setDragX(0)
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        setDragPhase('idle')
      }, SETTLE_DURATION_MS)
    },
    [clearSettleTimer, clearWindowGestureListeners],
  )

  const processPointerMove = useCallback(
    (clientX: number, clientY: number, pointerId: number) => {
      const s = pointerStateRef.current
      if (!s || s.pointerId !== pointerId || !hasMultipleMedia) return

      const dx = clientX - s.startX
      const dy = clientY - s.startY

      if (!isMobile) {
        // Preserve desktop's release-displacement swipe semantics (no vertical
        // axis lock), while still recording horizontal drag intent so dragging
        // out (including across the stage boundary) and returning near the start
        // suppresses the trailing lightbox click.
        if (Math.abs(dx) >= AXIS_LOCK_PX && Math.abs(dx) >= Math.abs(dy)) {
          s.axis = 'x'
        }
        return
      }

      if (s.axis === 'pending') {
        if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) < AXIS_LOCK_PX) return
        if (Math.abs(dy) > Math.abs(dx)) {
          // Yield vertical gestures cleanly to native touch-pan-y page scroll.
          s.axis = 'y'
          return
        }
        s.axis = 'x'
        setDragPhase('dragging')
        try {
          stageRef.current?.setPointerCapture(pointerId)
        } catch {
          // Synthetic events in tests or browsers without pointer capture.
        }
      }

      if (s.axis !== 'x') return
      if (s.dx !== dx) {
        s.dx = dx
        setDragX(dx)
      }
    },
    [hasMultipleMedia, isMobile],
  )

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onOpenLightbox()
      return
    }
    if (!hasMultipleMedia) return
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveMedia(-1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveMedia(1)
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.isPrimary === false) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if ((event.target as HTMLElement).closest('button')) return
    clearSettleTimer()
    clearWindowGestureListeners()
    didSwipeRef.current = false
    const pointerId = event.pointerId ?? 0
    pointerStateRef.current = {
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: 'pending',
      dx: 0,
    }

    if (hasMultipleMedia) {
      const onWindowPointerMove = (ev: PointerEvent) => {
        processPointerMove(ev.clientX, ev.clientY, ev.pointerId ?? 0)
      }
      const onWindowPointerEnd = (ev: PointerEvent) => {
        const s = pointerStateRef.current
        const pid = ev.pointerId ?? 0
        if (!s || s.pointerId !== pid) return
        settleBack(isMobile && s.dx !== 0)
      }
      window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
      window.addEventListener('pointerup', onWindowPointerEnd)
      window.addEventListener('pointercancel', onWindowPointerEnd)
      windowGestureCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowPointerMove)
        window.removeEventListener('pointerup', onWindowPointerEnd)
        window.removeEventListener('pointercancel', onWindowPointerEnd)
      }
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    processPointerMove(event.clientX, event.clientY, event.pointerId ?? 0)
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const s = pointerStateRef.current
    const pointerId = event.pointerId ?? 0
    if (!s || s.pointerId !== pointerId) return

    clearWindowGestureListeners()

    try {
      if (event.currentTarget.hasPointerCapture?.(pointerId)) {
        event.currentTarget.releasePointerCapture(pointerId)
      }
    } catch {
      // Ignore if capture was already released.
    }

    const deltaX = event.clientX - s.startX
    const deltaY = event.clientY - s.startY
    const wasHorizontal = s.axis === 'x'
    const hadOffset = isMobile && s.dx !== 0

    if (hasMultipleMedia && s.axis !== 'y' && Math.abs(deltaX) >= SWIPE_THRESHOLD_PX && Math.abs(deltaX) > Math.abs(deltaY)) {
      clearSettleTimer()
      pointerStateRef.current = null
      didSwipeRef.current = true
      setDragPhase('idle')
      setDragX(0)
      moveMedia(deltaX > 0 ? -1 : 1)
      return
    }

    if (wasHorizontal) {
      // Once the gesture locked into a horizontal drag, suppress the trailing
      // click even if the pointer returned near its start before release.
      didSwipeRef.current = true
    }
    settleBack(hadOffset)
  }

  function handlePointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
    const s = pointerStateRef.current
    const pointerId = event.pointerId ?? 0
    if (!s || s.pointerId !== pointerId) return
    const hadOffset = isMobile && s.dx !== 0
    try {
      if (event.currentTarget.hasPointerCapture?.(pointerId)) {
        event.currentTarget.releasePointerCapture(pointerId)
      }
    } catch {
      // Ignore if capture was already released.
    }
    settleBack(hadOffset)
  }

  function handleLostPointerCapture(event: ReactPointerEvent<HTMLDivElement>) {
    const s = pointerStateRef.current
    const pointerId = event.pointerId ?? 0
    if (!s || s.pointerId !== pointerId) return
    settleBack(isMobile && s.dx !== 0)
  }

  function handleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (didSwipeRef.current) {
      didSwipeRef.current = false
      return
    }
    if ((event.target as HTMLElement).closest('button')) return
    onOpenLightbox()
  }

  let mainImageStyle: CSSProperties | undefined
  if (isMobile && dragPhase === 'dragging') {
    mainImageStyle = {
      transform: `translate3d(${dragX}px, 0, 0)`,
      transition: 'none',
    }
  } else if (isMobile && dragPhase === 'settling') {
    mainImageStyle = {
      transform: 'translate3d(0px, 0, 0)',
      transition: 'transform 220ms var(--ease-enter, cubic-bezier(0.22, 1, 0.36, 1))',
    }
  }

  function handleControlsKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!hasMultipleMedia) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      moveMedia(event.key === 'ArrowRight' ? 1 : -1)
    }
  }

  const mobileVideoThumbButton = promoVideo ? (
    <button
      type="button"
      data-testid="product-gallery-thumb-video"
      aria-label="查看商品视频"
      aria-pressed={videoActive}
      onClick={() => onVideoActiveChange(true)}
      className={`w-16 h-12 rounded-lg overflow-hidden shrink-0 cursor-pointer border-2 transition p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
        videoActive
          ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)] shadow-xs'
          : 'border-[var(--color-border)] opacity-75 hover:opacity-100 bg-[var(--color-surface)]'
      }`}
    >
      <span className="relative block w-full h-full rounded overflow-hidden bg-slate-900">
        {coverImage && (
          <img
            src={coverImage}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover"
            loading="lazy"
          />
        )}
        <span aria-hidden="true" className="absolute inset-0 bg-black/40" />
        <span aria-hidden="true" className="absolute inset-x-0 top-0 bottom-[13px] flex items-center justify-center">
          <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/45">
            <Play className="w-2.5 h-2.5 ml-0.5 fill-current" />
          </span>
        </span>
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 bg-black/65 text-center text-[9px] font-medium leading-[13px] text-white/95">
          视频
        </span>
      </span>
    </button>
  ) : null

  const defaultVideoThumbButton = promoVideo ? (
    <button
      type="button"
      data-testid="product-gallery-thumb-video"
      aria-label="查看商品视频"
      aria-pressed={videoActive}
      onClick={() => onVideoActiveChange(true)}
      className={`w-16 h-12 rounded-lg border-2 shrink-0 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
        videoActive ? 'border-[var(--color-primary)]' : 'border-[var(--color-border)] opacity-60 hover:opacity-100'
      }`}
    >
      ▶ 视频
    </button>
  ) : null

  const imageThumbButtons = images.map((img, i) => (
    <button
      key={`${img}-${i}`}
      type="button"
      onClick={() => { onVideoActiveChange(false); onShowImage(i) }}
      data-testid={`product-gallery-thumb-${i}`}
      aria-label={`查看第 ${i + 1} 张图片`}
      aria-pressed={!videoActive && i === activeImage}
      className={`w-16 h-12 rounded-lg overflow-hidden shrink-0 cursor-pointer border-2 transition p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
        !videoActive && i === activeImage
          ? 'border-[var(--color-primary)] ring-2 ring-[var(--color-primary)] shadow-xs'
          : 'border-[var(--color-border)] opacity-60 hover:opacity-100 bg-[var(--color-surface)]'
      }`}
    >
      <img
        src={displayImages[i] ?? img}
        alt={`${productName} 图 ${i + 1}`}
        className="w-full h-full object-cover rounded"
        loading="lazy"
      />
    </button>
  ))

  return (
    <div
      data-testid="product-gallery"
      data-media-kind={videoActive && promoVideo ? 'video' : 'image'}
      data-has-video={promoVideo ? 'true' : 'false'}
      data-mobile-mixed={isMobileMixed ? 'true' : undefined}
      className="rounded-2xl overflow-hidden border border-[var(--color-border)] bg-[var(--color-surface)] shadow-xs p-2.5 sm:p-4"
    >
      <div className="flex flex-col sm:flex-row gap-3">
        {/* Controls / Thumbnails rail when total media > 1 */}
        {hasMultipleMedia && (
          isMobileMixed ? (
            <div
              data-testid="product-gallery-mobile-controls"
              className="pm-gallery-mixed-bar flex items-center justify-between gap-2 min-w-0 order-2"
              onKeyDown={handleControlsKeyDown}
            >
              <div className="pm-gallery-mixed-thumbs flex items-center gap-1.5 flex-1 min-w-0 overflow-x-auto">
                {mobileVideoThumbButton}
                {imageThumbButtons}
              </div>
              <div
                role="group"
                aria-label="商品媒体切换"
                tabIndex={0}
                data-testid="product-gallery-media-pager"
                className="pm-gallery-media-pager shrink-0 inline-flex items-center gap-0.5 rounded-full border border-[var(--color-border)] bg-[var(--color-background)] px-1 py-0.5 text-xs text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              >
                <button
                  type="button"
                  aria-label="查看上一项商品媒体"
                  onClick={() => moveMedia(-1)}
                  className="inline-flex h-8 w-7 items-center justify-center rounded-full text-[var(--color-text)] hover:bg-[var(--color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <span
                  data-testid="product-gallery-media-counter"
                  className="px-1 font-mono text-[11px] tabular-nums text-[var(--color-text-muted)] select-none"
                >
                  {currentMediaIndex} / {totalMediaCount}
                </span>
                <button
                  type="button"
                  aria-label="查看下一项商品媒体"
                  onClick={() => moveMedia(1)}
                  className="inline-flex h-8 w-7 items-center justify-center rounded-full text-[var(--color-text)] hover:bg-[var(--color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                >
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex sm:flex-col gap-2 shrink-0 overflow-x-auto sm:overflow-y-auto max-sm:order-2">
              {defaultVideoThumbButton}
              {imageThumbButtons}
            </div>
          )
        )}

        {/* Balanced Aspect Container for Contain Frame */}
        <div
          className={
            isMobileMixed
              ? 'flex-1 aspect-[16/10] max-h-none rounded-none bg-[color-mix(in_srgb,var(--color-image-placeholder)_50%,transparent)] overflow-hidden relative select-none'
              : 'flex-1 aspect-[16/10] sm:aspect-[4/3] max-h-[280px] sm:max-h-[400px] rounded-xl bg-[color-mix(in_srgb,var(--color-image-placeholder)_50%,transparent)] overflow-hidden relative select-none'
          }
        >
          {videoActive && promoVideo && productId ? (
            isMobileMixed ? (
              <div className="h-full w-full">
                <ProductVideoPlayer autoPlay mobileFlat assetId={promoVideo.assetId} productId={productId} cover={coverImage} />
              </div>
            ) : (
              <div className="flex flex-col h-full">
                <div className="flex-1 min-h-0">
                  <ProductVideoPlayer autoPlay assetId={promoVideo.assetId} productId={productId} cover={coverImage} />
                </div>
                {hasMultipleMedia && (
                  <div
                    role="group"
                    aria-label="商品媒体切换"
                    tabIndex={0}
                    className="flex shrink-0 min-h-11 items-center justify-between text-xs px-3"
                    onKeyDown={handleControlsKeyDown}
                  >
                    <button type="button" aria-label="查看上一项商品媒体" onClick={() => moveMedia(-1)}>‹ 上一项</button>
                    <span>视频 · 1 / {totalMediaCount}</span>
                    <button type="button" aria-label="查看下一项商品媒体" onClick={() => moveMedia(1)}>下一项 ›</button>
                  </div>
                )}
              </div>
            )
          ) : <ProductMediaFrame
            src={displayImages.length > 0 ? activeImageUrl : undefined}
            alt={productName}
            frameClassName={isMobileMixed ? 'w-full h-full aspect-[16/10]' : 'w-full h-full aspect-[16/10] sm:aspect-[4/3]'}
            className="shrink-0 touch-pan-y select-none w-full h-full"
            fit="contain"
            imageProps={{
              'data-testid': 'product-gallery-main',
              draggable: false,
              style: mainImageStyle,
              className: 'w-full h-full object-contain z-[1]',
            }}
          >
            {/* Blurred fill instead of flat letterbox bands on ≥md viewports.
                Skipped on mobile (<md) to avoid decoding & compositing a duplicate
                full-size blur-2xl bitmap on constrained mobile GPUs. */}
            {!isMobile && activeImageUrl && (
              <img
                src={activeImageUrl}
                alt=""
                aria-hidden="true"
                data-testid="product-gallery-blur-bg"
                className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-50 pointer-events-none"
              />
            )}
            <div
              ref={stageRef}
              role="button"
              aria-label={
                hasMultipleImages
                  ? `商品图片，当前第 ${activeImage + 1} 张，共 ${images.length} 张。点击查看全图；可左右拖动或使用方向键切换。`
                  : hasMultipleMedia
                    ? '商品图片，点击查看全图；可左右拖动或使用方向键切换。'
                    : '商品图片，点击查看全图'
              }
              tabIndex={0}
              onKeyDown={handleKeyDown}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerCancel}
              onLostPointerCapture={handleLostPointerCapture}
              onClick={handleClick}
              data-testid="product-gallery-stage"
              className="absolute inset-0 z-[2] cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-inset"
            >
              {hasMultipleMedia && !isMobileMixed && (
                <>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      moveMedia(-1)
                    }}
                    data-testid="product-gallery-prev"
                    aria-label="查看上一张商品图片"
                    className="absolute left-3 top-1/2 -translate-y-1/2 z-20 inline-flex w-8 h-8 sm:w-9 sm:h-9 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] shadow-md transition-colors hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <ChevronLeft className="w-5 h-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      moveMedia(1)
                    }}
                    data-testid="product-gallery-next"
                    aria-label="查看下一张商品图片"
                    className="absolute right-3 top-1/2 -translate-y-1/2 z-20 inline-flex w-8 h-8 sm:w-9 sm:h-9 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] shadow-md transition-colors hover:bg-[var(--color-background)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                  >
                    <ChevronRight className="w-5 h-5" aria-hidden="true" />
                  </button>
                </>
              )}

              {/* Component-rendered Page Indicator & Lightbox Button */}
              {!isMobileMixed && (
                <div className="absolute bottom-3 right-3 z-20 px-2.5 py-1 rounded-lg bg-[var(--color-surface)] backdrop-blur border border-[var(--color-border)] text-xs text-[var(--color-text)] flex items-center gap-2 shadow-sm font-mono pointer-events-auto">
                  {hasMultipleImages && (
                    <span>
                      {activeImage + 1} / {images.length}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenLightbox()
                    }}
                    aria-label="全屏查看图片"
                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </ProductMediaFrame>}
        </div>
      </div>
    </div>
  )
}
