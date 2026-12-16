import { useState, useSyncExternalStore } from 'react'
import { ImageOff } from 'lucide-react'
import { DESKTOP_MEDIA_QUERY } from '../../hooks/mobileViewport'
import { useTheme } from '../../lib/ThemeProvider'
import { resolveThemedPresetImageUrl } from '../../data/productPresets'
import { resolveStorePresetThumbnail } from '../../data/storePresetThumbnails'

interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** Use only on mobile storefront cards, never for details or merchant uploads. */
  preferPresetThumbnail?: boolean
  mobileCoverPreviewUrl?: string
}

// Match the Tailwind desktop rule, then use its complement. WebKit may
// eagerly load img.src before an inserted picture/source is reconciled.
const listeners = new Set<() => void>()
let media: MediaQueryList | undefined
function coverMedia() {
  if (typeof window === 'undefined' || !window.matchMedia) return undefined
  return media ??= window.matchMedia(DESKTOP_MEDIA_QUERY)
}
const notifyViewport = () => { for (const listener of listeners) listener() }
function subscribeToCoverViewport(listener: () => void) {
  const query = coverMedia()
  if (!query) return skipSubscription()
  if (!listeners.size) query.addEventListener('change', notifyViewport)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      query.removeEventListener('change', notifyViewport)
      media = undefined
    }
  }
}
function readPhoneCover() {
  const query = coverMedia()
  return query !== undefined && !query.matches
}
const neverUsePhoneCover = () => false
const skipSubscription = () => () => undefined

/**
 * <img> with an onError fallback: broken/missing src renders the design
 * system's image placeholder instead of the browser's broken-image icon.
 *
 * Preset cover URLs automatically resolve to their Dark Mode diorama variant
 * when the dark theme is active; custom uploaded images are passed through
 * unchanged.
 *
 * The failure is tracked per-src (`failedSrc`): when the parent swaps in
 * a different src the component retries instead of staying on the
 * fallback forever. Extra attributes (data-testid, loading, sizes...)
 * are forwarded to the fallback so selectors keep working either way.
 */
export default function SafeImage({
  src,
  alt,
  className = '',
  preferPresetThumbnail = false,
  mobileCoverPreviewUrl,
  onError,
  sizes,
  srcSet,
  ...rest
}: SafeImageProps) {
  const { theme } = useTheme()
  const resolvedSrc = resolveThemedPresetImageUrl(src, theme)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [failedThumbnail, setFailedThumbnail] = useState<string | null>(null)
  const [failedPreview, setFailedPreview] = useState<string | null>(null)
  const preset = preferPresetThumbnail && !srcSet
    ? resolveStorePresetThumbnail(src, resolvedSrc)
    : undefined
  const thumbnail = preset && preset.url !== failedThumbnail ? preset : undefined
  // A failed preset must retry its themed original, even if a stale upload preview was supplied.
  const candidate = preset || srcSet ? null : safePreviewCandidate(mobileCoverPreviewUrl)
  const viewportRequestsPreview = useSyncExternalStore(
    candidate ? subscribeToCoverViewport : skipSubscription,
    candidate ? readPhoneCover : neverUsePhoneCover,
    neverUsePhoneCover,
  )
  const preview = viewportRequestsPreview && candidate !== failedPreview && candidate !== resolvedSrc ? candidate : null
  const displaySrc = preview ?? resolvedSrc
  const error = displaySrc != null && failedSrc === displaySrc

  if (!resolvedSrc || error) {
    return (
      <div
        className={`bg-[var(--color-image-placeholder)] flex items-center justify-center ${className}`}
        role="img"
        aria-label={alt}
        {...(rest as React.HTMLAttributes<HTMLDivElement>)}
      >
        <ImageOff className="w-6 h-6 text-[var(--color-text-muted)]" />
      </div>
    )
  }

  // WebKit starts fetching src before srcSet. Presets include the original in
  // srcSet, while uploaded covers display a single preview or original URL.
  return (
    <img
      key={thumbnail?.url ?? displaySrc}
      src={thumbnail ? undefined : displaySrc}
      alt={alt}
      className={className}
      // Uniform 4:3 presets use object-cover in a 155px-tall frame. Leave
      // enough pixels for height cropping as well as the two-column width.
      sizes={thumbnail ? 'max(208px, 50vw)' : sizes}
      srcSet={thumbnail ? `${thumbnail.url} 640w, ${resolvedSrc} ${thumbnail.originalWidth}w` : srcSet}
      onError={(event) => {
        const image = event.currentTarget
        if (thumbnail && (!image.currentSrc || image.currentSrc === new URL(thumbnail.url, image.baseURI).href)) {
          // Drop the responsive candidate so the browser retries the themed original.
          setFailedThumbnail(thumbnail.url)
        } else if (preview) {
          setFailedPreview(preview)
        } else {
          setFailedSrc(resolvedSrc)
        }
        onError?.(event)
      }}
      {...rest}
    />
  )
}

function safePreviewCandidate(value?: string) {
  if (!value || /[\s,]/.test(value)) return null
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password && !url.hash ? url.href : null
  } catch {
    return null
  }
}
