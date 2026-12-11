import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { getUiSpotIconAsset, type UiSpotIconKey } from '../../data/uiIcons'

export type UiSpotIconMotion = 'none' | 'pop' | 'float' | 'pulse' | 'nudge'

const MOTION_CLASS: Record<UiSpotIconMotion, string> = {
  none: '',
  pop: 'spot-motion-pop',
  float: 'spot-motion-float',
  pulse: 'spot-motion-pulse',
  nudge: 'spot-motion-nudge',
}

export interface UiSpotIconProps {
  name: UiSpotIconKey
  /** Display box size in CSS pixels (fixed to prevent layout shift). */
  size?: number
  /** Restrained micro-motion for key emotional/state anchors (respects prefers-reduced-motion). */
  motion?: UiSpotIconMotion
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
  motion = 'none',
  fallbackIcon: FallbackIcon,
  fallbackClassName = 'rounded-full bg-[var(--color-primary-tint)] text-[var(--color-primary)]',
  className = '',
}: UiSpotIconProps) {
  const asset = getUiSpotIconAsset(name)
  const staticSrc = asset ? (size >= 48 ? asset.src192 : asset.src96) : null
  const staticSrcSet = asset ? `${asset.src96} 96w, ${asset.src192} 192w` : undefined
  const hasAnimated = Boolean(asset?.animatedSrc192 && asset?.animatedSrc96)
  const src = hasAnimated
    ? (size >= 48 ? asset!.animatedSrc192! : asset!.animatedSrc96!)
    : staticSrc
  const srcSet = hasAnimated
    ? `${asset!.animatedSrc96!} 96w, ${asset!.animatedSrc192!} 192w`
    : staticSrcSet
  const motionClass = MOTION_CLASS[motion]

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

  if (src && !imageFailed) {
    const imgEl = (
      <img
        ref={imgRef}
        src={src}
        srcSet={srcSet}
        sizes={`${size}px`}
        alt=""
        width={size}
        height={size}
        decoding="async"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        onError={() => setFailedSrc(src)}
        className={`relative z-[1] h-full w-full object-contain select-none transition-opacity duration-200 motion-reduce:transition-none ${
          imageLoaded ? 'opacity-100' : 'opacity-0'
        }`}
        data-testid={`ui-spot-icon-${name}`}
      />
    )
    return (
      <span
        aria-hidden="true"
        className={`relative inline-flex shrink-0 items-center justify-center ${motionClass} ${className}`.trim()}
        style={{ width: size, height: size }}
      >
        {!imageLoaded && (
          <span
            className={`absolute inset-0 inline-flex items-center justify-center ${fallbackClassName}`}
            data-testid={`ui-spot-icon-loading-${name}`}
          >
            {FallbackIcon && (
              <FallbackIcon style={{ width: Math.round(size * 0.48), height: Math.round(size * 0.48) }} />
            )}
          </span>
        )}
        {hasAnimated && staticSrcSet ? (
          <picture className="contents">
            <source media="(prefers-reduced-motion: reduce)" srcSet={staticSrcSet} sizes={`${size}px`} />
            {imgEl}
          </picture>
        ) : (
          imgEl
        )}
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
