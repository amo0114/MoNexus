import { EyeOff } from 'lucide-react'
import { useTheme } from '../../lib/ThemeProvider'
import type { Festival2027Phase } from '../../types/config'
import type { FestivalDesktopMode } from '../../hooks/useFestival2027'
import { FESTIVAL_PHASE_COPY, resolveFestivalAssetUrl } from './festivalAssets'

interface FestivalSideArtProps {
  phase: Exclude<Festival2027Phase, 'off'>
  mode: Extract<FestivalDesktopMode, 'full' | 'compact'>
  sideMarginPx: number
  modalOpen?: boolean
  onHideDecor: () => void
}

/**
 * Wide-screen bilateral album artwork ("岁时结").
 * - Enforces a >=28px breathing gap from the centered `<main>` content column.
 * - Feathers the inner 22% edge via CSS mask-image so illustrations never collide with cards.
 * - Uses transparent AVIF sprites (with dedicated luminous silk-lantern sprite on `dark`).
 * - Completely non-interactive (`pointer-events-none`) except the tiny opt-out toggle.
 */
export default function FestivalSideArt({
  phase,
  mode,
  sideMarginPx,
  modalOpen = false,
  onHideDecor,
}: FestivalSideArtProps) {
  const { theme } = useTheme()
  const copy = FESTIVAL_PHASE_COPY[phase]
  const assetUrl = resolveFestivalAssetUrl(phase, theme, 'desktop')
  const isDark = theme === 'dark'

  // Reserve a strict 28px safety breathing gap from `<main>`.
  const panelWidth = Math.max(72, Math.min(mode === 'full' ? 256 : 168, sideMarginPx - 28))
  const leftOpacity = isDark ? 0.94 : phase === 'yuandan' ? 0.84 : 0.76
  const rightOpacity = isDark ? 0.92 : phase === 'yuandan' ? 0.82 : 0.74
  const titleColor = isDark ? '#F2ECE1' : 'var(--color-text)'
  const subColor = isDark ? '#B9B3C7' : 'var(--color-text-muted)'
  const sealBg = isDark ? '#B8333A' : '#A62B38'

  return (
    <div
      data-testid="festival-side-art"
      data-festival-phase={phase}
      data-festival-mode={mode}
      className="hidden md:block"
    >
      {/* Left album panel: vertical seasonal calligraphy + dawn/ram illustration */}
      <aside
        aria-hidden="true"
        className="pointer-events-none select-none fixed left-0 top-16 bottom-6 overflow-hidden motion-safe:transition-opacity motion-safe:duration-300"
        style={{
          width: `${panelWidth}px`,
          maskImage: 'linear-gradient(to right, #000 0%, #000 78%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to right, #000 0%, #000 78%, transparent 100%)',
        }}
      >
        {mode === 'full' && (
          <div className="absolute top-6 right-5 flex flex-row-reverse items-start gap-2">
            <span
              className="font-serif text-[26px] font-semibold leading-none tracking-[0.22em]"
              style={{ writingMode: 'vertical-rl', color: titleColor }}
            >
              {copy.mainTitle}
            </span>
            <div className="flex flex-col items-center gap-2 pt-1">
              <span
                className="text-[11px] tracking-[0.24em]"
                style={{ writingMode: 'vertical-rl', color: subColor }}
              >
                {copy.subTitle}
              </span>
              <span
                className="inline-flex items-center justify-center rounded-[3px] px-1 py-1 text-[10px] font-bold leading-tight text-[#FDF6EC]"
                style={{ writingMode: 'vertical-rl', backgroundColor: sealBg }}
              >
                {copy.sealText}
              </span>
              <span className="text-[10px] font-medium tracking-[0.16em]" style={{ color: subColor }}>
                {copy.yearLabel}
              </span>
            </div>
          </div>
        )}

        <div
          className="absolute inset-x-0 bottom-0 h-[72%] bg-no-repeat"
          style={{
            backgroundImage: `url("${assetUrl}")`,
            backgroundSize: '200% auto',
            backgroundPosition: 'left bottom',
            opacity: leftOpacity,
          }}
        />
      </aside>

      {/* Right album panel: cranes / double lambs + endless knot plum branch */}
      <aside
        aria-hidden="true"
        className="pointer-events-none select-none fixed right-0 top-16 bottom-6 overflow-hidden motion-safe:transition-opacity motion-safe:duration-300"
        style={{
          width: `${panelWidth}px`,
          maskImage: 'linear-gradient(to left, #000 0%, #000 78%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to left, #000 0%, #000 78%, transparent 100%)',
        }}
      >
        <div
          className="absolute inset-0 bg-no-repeat"
          style={{
            backgroundImage: `url("${assetUrl}")`,
            backgroundSize: '200% auto',
            backgroundPosition: 'right center',
            opacity: rightOpacity,
          }}
        />
      </aside>

      {/* Quiet one-click opt-out control (never hides personal benefit entries) */}
      {!modalOpen && (
        <button
          type="button"
          onClick={onHideDecor}
          title="关闭节日装饰（不影响新年福利领取与使用）"
          aria-label="关闭节日装饰"
          data-testid="festival-hide-decor-btn"
          className="fixed bottom-4 right-4 z-20 inline-flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-glass-bg)] backdrop-blur-md px-2.5 py-1 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] transition-colors cursor-pointer"
        >
          <EyeOff className="w-3 h-3" aria-hidden="true" />
          <span>隐藏装饰</span>
        </button>
      )}
    </div>
  )
}
