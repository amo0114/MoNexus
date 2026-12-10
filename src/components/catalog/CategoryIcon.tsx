import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { resolveCategoryIcon } from '../../data/categoryIcons'

export type CategoryIconSize = 'xs' | 'sm' | 'md' | 'lg' | 'responsive'

const SIZE_PX: Record<Exclude<CategoryIconSize, 'responsive'>, number> = {
  xs: 18,
  sm: 22,
  md: 24,
  lg: 44,
}

const LUCIDE_ICON_PX: Record<CategoryIconSize, string> = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-4 h-4',
  lg: 'w-5 h-5',
  responsive: 'w-5 h-5 md:w-3.5 md:h-3.5',
}

export interface CategoryIconProps {
  code?: string | null
  iconKey?: string | null
  /** Reserved extension hook for a future admin-uploaded custom icon URL. */
  iconUrl?: string | null
  isAll?: boolean
  size?: CategoryIconSize
  className?: string
}

/**
 * Renders a category's resolved 3D WebP icon (or neutral Lucide fallback)
 * inside a fixed-dimension box so layout height never shifts while loading
 * or falling back on error.
 */
export default function CategoryIcon({
  code,
  iconKey,
  iconUrl,
  isAll = false,
  size = 'md',
  className = '',
}: CategoryIconProps) {
  const resolved = resolveCategoryIcon({ code, iconKey, iconUrl, isAll })
  const isResponsive = size === 'responsive'
  const px = isResponsive ? 44 : SIZE_PX[size]
  const src =
    resolved.kind === 'url'
      ? resolved.url
      : resolved.kind === 'asset'
        ? (isResponsive || px >= 40 ? resolved.asset.src144 : resolved.asset.src64)
        : null
  const srcSet =
    isResponsive && resolved.kind === 'asset'
      ? `${resolved.asset.src64} 64w, ${resolved.asset.src144} 144w`
      : undefined
  const sizesAttr = srcSet ? '(max-width: 767px) 44px, 22px' : undefined

  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    setFailedSrc(null)
  }, [src])

  useLayoutEffect(() => {
    const img = imgRef.current
    if (src && img && img.complete && img.naturalWidth > 0) {
      setLoadedSrc(src)
    }
  }, [src])

  const imageFailed = Boolean(src && failedSrc === src)
  const imageLoaded = Boolean(src && loadedSrc === src)
  const boxClass = isResponsive ? 'w-11 h-11 md:w-[22px] md:h-[22px]' : ''
  const boxStyle = isResponsive ? undefined : { width: px, height: px }
  const FallbackIcon = resolved.kind === 'lucide' ? resolved.Icon : resolved.fallbackIcon
  const badgeClasses =
    size === 'lg'
      ? 'rounded-full bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
      : isResponsive
        ? 'rounded-full bg-[var(--color-primary-tint)] text-[var(--color-primary)] md:bg-[color-mix(in_srgb,var(--color-text)_8%,transparent)] md:text-current'
        : 'rounded-full bg-[color-mix(in_srgb,var(--color-text)_8%,transparent)] text-current'

  if (src && !imageFailed) {
    return (
      <span
        aria-hidden="true"
        className={`relative inline-flex shrink-0 items-center justify-center ${boxClass} ${className}`.trim()}
        style={boxStyle}
      >
        {!imageLoaded && (
          <span
            className={`absolute inset-0 inline-flex items-center justify-center ${badgeClasses}`}
            data-testid="category-icon-loading-placeholder"
          >
            <FallbackIcon className={LUCIDE_ICON_PX[size]} />
          </span>
        )}
        <img
          ref={imgRef}
          src={src}
          srcSet={srcSet}
          sizes={sizesAttr}
          alt=""
          width={px}
          height={px}
          decoding="async"
          draggable={false}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
          className={`relative z-[1] h-full w-full object-contain select-none transition-opacity duration-200 motion-reduce:transition-none ${
            imageLoaded ? 'opacity-100' : 'opacity-0'
          }`}
          data-testid={`category-icon-img-${resolved.kind === 'asset' ? resolved.asset.key : 'custom'}`}
        />
      </span>
    )
  }

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${boxClass} ${badgeClasses} ${className}`.trim()}
      style={boxStyle}
      data-testid="category-icon-fallback"
    >
      <FallbackIcon className={LUCIDE_ICON_PX[size]} />
    </span>
  )
}
