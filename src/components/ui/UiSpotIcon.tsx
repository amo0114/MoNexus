import { useEffect, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { getUiSpotIconAsset, type UiSpotIconKey } from '../../data/uiIcons'

export interface UiSpotIconProps {
  name: UiSpotIconKey
  /** Display box size in CSS pixels (fixed to prevent layout shift). */
  size?: number
  fallbackIcon?: LucideIcon
  fallbackClassName?: string
  className?: string
}

/**
 * Renders a transparent 3D spot icon from uiIcons.json at a fixed pixel box,
 * choosing src96 for compact slots and src192 for prominent hero/empty slots,
 * with automatic fallback to a Lucide icon if loading fails.
 */
export default function UiSpotIcon({
  name,
  size = 48,
  fallbackIcon: FallbackIcon,
  fallbackClassName = 'rounded-full bg-[var(--color-primary-tint)] text-[var(--color-primary)]',
  className = '',
}: UiSpotIconProps) {
  const asset = getUiSpotIconAsset(name)
  const src = asset ? (size >= 48 ? asset.src192 : asset.src96) : null
  const srcSet = asset ? `${asset.src96} 96w, ${asset.src192} 192w` : undefined

  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  useEffect(() => {
    setFailedSrc(null)
  }, [src])

  const imageFailed = Boolean(src && failedSrc === src)

  if (src && !imageFailed) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center ${className}`.trim()}
        style={{ width: size, height: size }}
      >
        <img
          src={src}
          srcSet={srcSet}
          sizes={`${size}px`}
          alt=""
          width={size}
          height={size}
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className="h-full w-full object-contain select-none"
          data-testid={`ui-spot-icon-${name}`}
        />
      </span>
    )
  }

  if (!FallbackIcon) return null

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${fallbackClassName} ${className}`.trim()}
      style={{ width: size, height: size }}
      data-testid={`ui-spot-icon-fallback-${name}`}
    >
      <FallbackIcon style={{ width: Math.round(size * 0.48), height: Math.round(size * 0.48) }} />
    </span>
  )
}
