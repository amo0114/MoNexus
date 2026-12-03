import { useRef } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, X, ZoomIn } from 'lucide-react'
import { Dialog, DialogClose, DialogFeedbackContent, DialogOverlay, DialogPortal } from './ui/Dialog'
import SafeImage from './ui/SafeImage'

type ProductImageLightboxProps = {
  open: boolean
  images: string[]
  index: number
  alt: string
  onClose: () => void
  onIndexChange: (index: number) => void
}

/**
 * Full-viewport product image viewer (Amazon / 淘宝 / Shopify style).
 * List/detail heroes use fixed-frame cover; lightbox uses object-contain
 * so the full source image is visible without crop (Amazon/Taobao zoom).
 */
export default function ProductImageLightbox({
  open,
  images,
  index,
  alt,
  onClose,
  onIndexChange,
}: ProductImageLightboxProps) {
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const count = images.length
  const hasMultiple = count > 1
  const safeIndex = count === 0 ? 0 : ((index % count) + count) % count
  const src = count > 0 ? images[safeIndex] : undefined

  function go(direction: -1 | 1) {
    if (!hasMultiple) return
    onIndexChange(((safeIndex + direction) % count + count) % count)
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }}>
      <DialogPortal minContentZ={100}>
        <DialogOverlay className="!z-[95] !bg-black/[0.98] !backdrop-blur-md" />
        <DialogFeedbackContent
          aria-modal="true"
          data-testid="product-image-lightbox"
          className="fixed inset-0 z-[100] flex flex-col fade-in select-none outline-none"
          onClick={onClose}
          onOpenAutoFocus={() => {
            const focused = document.activeElement
            previousFocusRef.current = focused instanceof HTMLElement ? focused : null
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            previousFocusRef.current?.focus({ preventScroll: true })
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              go(event.key === 'ArrowLeft' ? -1 : 1)
            }
          }}
        >
          <DialogPrimitive.Title className="sr-only">{alt} 全图预览</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {hasMultiple ? '使用左右方向键切换图片，按 Escape 关闭。' : '按 Escape 关闭。'}
          </DialogPrimitive.Description>
          <div className="flex items-center justify-between gap-3 px-6 pt-[max(0.875rem,env(safe-area-inset-top))] pb-3 shrink-0 pr-20 sm:pr-24 bg-black/80 border-b border-white/10 z-30">
            <p className="min-w-0 truncate text-sm font-semibold text-white/95">
              {alt}
              {hasMultiple ? (
                <span className="ml-2.5 font-mono text-xs text-white/60 bg-white/10 px-2 py-0.5 rounded-full">
                  {safeIndex + 1} / {count}
                </span>
              ) : null}
            </p>
          </div>

          {/* 明显关闭：右上角大圆形 X（不仅依赖 Esc） */}
          <DialogClose
            type="button"
            onClick={(event) => event.stopPropagation()}
            data-testid="product-image-lightbox-close"
            aria-label="关闭全图预览"
            className="absolute right-3 top-[max(0.625rem,env(safe-area-inset-top))] z-40 inline-flex h-10 sm:h-11 min-w-10 sm:min-w-11 items-center justify-center gap-1.5 rounded-full border border-white/40 bg-white/10 px-3 text-white shadow-xl backdrop-blur-md transition hover:bg-white/25 hover:border-white focus-visible:outline-none focus-visible:[box-shadow:0_0_0_3px_rgba(255,255,255,0.55)] sm:right-6"
          >
            <X className="h-5 w-5 shrink-0" aria-hidden="true" strokeWidth={2.5} />
            <span className="hidden sm:inline text-xs font-semibold pr-0.5">关闭</span>
          </DialogClose>

          <div
            className="relative flex min-h-0 flex-1 items-center justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-12"
            onClick={(event) => event.stopPropagation()}
          >
            {src ? (
              <SafeImage
                src={src}
                alt={`${alt} 全图${hasMultiple ? ` ${safeIndex + 1}` : ''}`}
                data-testid="product-image-lightbox-image"
                className="max-h-full max-w-full object-contain"
                draggable={false}
              />
            ) : null}

            {hasMultiple && (
              <>
                <button
                  type="button"
                  onClick={() => go(-1)}
                  data-testid="product-image-lightbox-prev"
                  aria-label="上一张"
                  className="absolute left-2 top-1/2 z-10 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:[box-shadow:0_0_0_3px_rgba(255,255,255,0.45)] sm:left-4"
                >
                  <ChevronLeft className="h-6 w-6" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => go(1)}
                  data-testid="product-image-lightbox-next"
                  aria-label="下一张"
                  className="absolute right-2 top-1/2 z-10 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:[box-shadow:0_0_0_3px_rgba(255,255,255,0.45)] sm:right-4"
                >
                  <ChevronRight className="h-6 w-6" aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          <p className="pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 hidden -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/40 px-3 py-1 text-xs text-white/70 sm:flex">
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            完整显示 · 点 ✕ / Esc / 背景 关闭
          </p>
        </DialogFeedbackContent>
      </DialogPortal>
    </Dialog>
  )
}
