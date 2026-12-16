import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import { useTheme } from '../../lib/ThemeProvider'
import { resolveThemedPresetImageUrl } from '../../data/productPresets'
import { resolveStorePresetThumbnail } from '../../data/storePresetThumbnails'

interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** Use only on mobile storefront cards, never for details or merchant uploads. */
  preferPresetThumbnail?: boolean
}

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
  onError,
  sizes,
  srcSet,
  ...rest
}: SafeImageProps) {
  const { theme } = useTheme()
  const resolvedSrc = resolveThemedPresetImageUrl(src, theme)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [failedThumbnail, setFailedThumbnail] = useState<string | null>(null)
  const candidate = preferPresetThumbnail && !srcSet
    ? resolveStorePresetThumbnail(src, resolvedSrc)
    : undefined
  const thumbnail = candidate && candidate.url !== failedThumbnail ? candidate : undefined
  const error = resolvedSrc != null && failedSrc === resolvedSrc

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

  return (
    <img
      // Setting src first starts a redundant original fetch in WebKit.
      // The width list already includes the original for high-density screens.
      key={thumbnail?.url}
      src={thumbnail ? undefined : resolvedSrc}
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
        } else {
          setFailedSrc(resolvedSrc)
        }
        onError?.(event)
      }}
      {...rest}
    />
  )
}
