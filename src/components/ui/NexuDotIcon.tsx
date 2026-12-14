import { Sparkles } from 'lucide-react'
import UiSpotIcon, { type UiSpotIconMotion } from './UiSpotIcon'

export interface NexuDotIconProps {
  /** Display box size in CSS pixels (fixed to prevent layout shift). */
  size?: number
  motion?: UiSpotIconMotion
  className?: string
}

/**
 * NexuDot (纽粒) official 3D brand currency icon.
 * Renders the versioned transparent WebP from uiIcons.json (`nexudot`, v6+)
 * with a clean Sparkles fallback while loading or on network failure.
 */
export default function NexuDotIcon({
  size = 16,
  motion = 'none',
  className = '',
}: NexuDotIconProps) {
  return (
    <UiSpotIcon
      name="nexudot"
      size={size}
      motion={motion}
      fallbackIcon={Sparkles}
      fallbackClassName="text-[var(--color-primary)]"
      className={`align-middle ${className}`.trim()}
    />
  )
}
