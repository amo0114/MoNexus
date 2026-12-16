import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import { MOBILE_MEDIA_QUERY } from '../../hooks/mobileViewport'
import { useTheme } from '../../lib/ThemeProvider'
import { resolveThemedPresetImageUrl } from '../../data/productPresets'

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
  mobileCoverPreviewUrl,
  onError,
  ...rest
}: React.ImgHTMLAttributes<HTMLImageElement> & { mobileCoverPreviewUrl?: string }) {
  const { theme } = useTheme()
  const resolvedSrc = resolveThemedPresetImageUrl(src, theme)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [failedPreview, setFailedPreview] = useState<string | null>(null)
  const candidate = safePreviewCandidate(mobileCoverPreviewUrl)
  const preview = candidate && candidate !== failedPreview && candidate !== resolvedSrc ? candidate : null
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

  const image = (
    <img
      key={preview || resolvedSrc}
      src={resolvedSrc}
      alt={alt}
      className={className}
      onError={(event) => {
        if (preview && event.currentTarget.currentSrc === preview) setFailedPreview(preview)
        else setFailedSrc(resolvedSrc)
        onError?.(event)
      }}
      {...rest}
    />
  )
  // A browser selects a single source; an unneeded desktop original need
  // not start downloading on mobile. If the preview 404s, mount the original.
  return preview
    ? <picture className="contents"><source media={MOBILE_MEDIA_QUERY} srcSet={preview} />{image}</picture>
    : image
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
