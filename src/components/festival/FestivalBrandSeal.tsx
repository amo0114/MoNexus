import { useTheme } from '../../lib/ThemeProvider'
import type { Festival2027Phase } from '../../types/config'
import { FESTIVAL_PHASE_COPY } from './festivalAssets'

interface FestivalBrandSealProps {
  phase: Exclude<Festival2027Phase, 'off'>
  compact?: boolean
}

/**
 * Refined vermilion seal stamp placed cleanly beside KineticBrand on narrow
 * viewports (<100px side margin) where bilateral album art automatically collapses.
 */
export function FestivalBrandSeal({ phase, compact = false }: FestivalBrandSealProps) {
  const { theme } = useTheme()
  const copy = FESTIVAL_PHASE_COPY[phase]
  const isYuandan = phase === 'yuandan'
  const isDark = theme === 'dark'

  if (isYuandan) {
    return (
      <span
        data-testid="festival-brand-seal"
        aria-label={copy.navSealText}
        className={`inline-flex items-center justify-center rounded border px-1.5 py-0.5 font-semibold tracking-wider select-none shrink-0 ${
          compact ? 'text-[9px] leading-none' : 'text-[10px] leading-none'
        }`}
        style={isDark ? {
          borderColor: 'rgba(245, 200, 152, 0.55)',
          color: '#FDE6C4',
          backgroundColor: 'rgba(181, 49, 58, 0.34)',
        } : {
          borderColor: '#A62B38',
          color: '#9F2330',
          backgroundColor: 'rgba(166, 43, 56, 0.08)',
        }}
      >
        {copy.navSealText}
      </span>
    )
  }

  return (
    <span
      data-testid="festival-brand-seal"
      aria-label={copy.navSealText}
      className="inline-flex items-center justify-center rounded-[4px] px-1 py-0.5 text-[10px] font-bold leading-none text-[#FDF5E6] select-none shrink-0"
      style={{
        backgroundColor: '#A9262E',
        boxShadow: 'inset 0 0 0 1px rgba(240, 200, 120, 0.45)',
      }}
    >
      {copy.navSealText}
    </span>
  )
}

/**
 * Delicate 1px hairline crimson-diamond divider overlaid at the bottom edge of
 * `<nav>` on narrow desktop fallback. Strictly `position: absolute` so it adds
 * ZERO pixels to document flow (zero shift for non-recipients).
 */
export function FestivalHairlineDivider({ phase }: { phase: Exclude<Festival2027Phase, 'off'> }) {
  return (
    <div
      aria-hidden="true"
      data-testid="festival-hairline-divider"
      data-festival-phase={phase}
      className="hidden md:flex items-center justify-center absolute inset-x-0 bottom-0 translate-y-1/2 pointer-events-none select-none z-20"
    >
      <div
        className="h-px flex-1"
        style={{
          background: 'linear-gradient(to right, transparent, rgba(169, 38, 46, 0.28) 45%, rgba(169, 38, 46, 0.42) 100%)',
        }}
      />
      <span
        className="mx-1.5 inline-block h-1.5 w-1.5 rotate-45 border"
        style={{ borderColor: 'rgba(169, 38, 46, 0.65)', backgroundColor: 'rgba(169, 38, 46, 0.14)' }}
      />
      <div
        className="h-px flex-1"
        style={{
          background: 'linear-gradient(to left, transparent, rgba(169, 38, 46, 0.28) 45%, rgba(169, 38, 46, 0.42) 100%)',
        }}
      />
    </div>
  )
}
