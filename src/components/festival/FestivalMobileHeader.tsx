import { Gift, ChevronRight } from 'lucide-react'
import { useTheme } from '../../lib/ThemeProvider'
import type { Festival2027Phase } from '../../types/config'
import type { NewYear2027ResetStatusResponse } from '../../api/festivalReset'
import { FESTIVAL_PHASE_COPY, resolveFestivalAssetUrl } from './festivalAssets'

interface FestivalMobileHeaderProps {
  phase: Exclude<Festival2027Phase, 'off'>
  resetStatus: NewYear2027ResetStatusResponse | null
  showBenefitEntry: boolean
  onOpenBenefit: () => void
}

/**
 * Compact 58px seamless mobile festive header ("岁时结").
 * - Scrolls naturally in document flow above the search bar (never sticky, never blocks BottomTabBar).
 * - Non-recipients see only public seasonal greeting; ONLY eligible recipients see the personal benefit CTA.
 */
export default function FestivalMobileHeader({
  phase,
  resetStatus,
  showBenefitEntry,
  onOpenBenefit,
}: FestivalMobileHeaderProps) {
  const { theme } = useTheme()
  const copy = FESTIVAL_PHASE_COPY[phase]
  const assetUrl = resolveFestivalAssetUrl(phase, theme, 'mobile')
  const isDark = theme === 'dark'

  const benefitCtaLabel = resetStatus?.state === 'consumed'
    ? '新年免费重置已使用'
    : resetStatus?.state === 'expired'
      ? '新年免费重置已截止'
      : resetStatus?.state === 'in_progress'
        ? '免费流量重置处理中'
        : '免费重置 1 次已到账'

  return (
    <div
      data-testid="festival-mobile-header"
      data-festival-phase={phase}
      className="md:hidden relative h-[58px] -mx-4 px-4 overflow-hidden flex items-center justify-center"
    >
      {/* Left miniature artwork */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute left-0 inset-y-0 w-[96px] bg-no-repeat"
        style={{
          backgroundImage: `url("${assetUrl}")`,
          backgroundSize: '200% auto',
          backgroundPosition: 'left center',
          opacity: isDark ? 0.92 : 0.88,
          maskImage: 'linear-gradient(to right, #000 62%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to right, #000 62%, transparent 100%)',
        }}
      />

      {/* Right miniature artwork */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute right-0 inset-y-0 w-[96px] bg-no-repeat"
        style={{
          backgroundImage: `url("${assetUrl}")`,
          backgroundSize: '200% auto',
          backgroundPosition: 'right center',
          opacity: isDark ? 0.92 : 0.88,
          maskImage: 'linear-gradient(to left, #000 62%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to left, #000 62%, transparent 100%)',
        }}
      />

      {/* Centered seasonal title + optional personal benefit CTA */}
      <div className="relative z-10 flex flex-col items-center justify-center text-center">
        <div className="flex items-center gap-1.5">
          <span
            className="inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none"
            style={{
              borderColor: isDark ? 'rgba(242, 184, 128, 0.55)' : '#A9262E',
              color: isDark ? '#F5D3A0' : '#A9262E',
              backgroundColor: isDark ? 'rgba(169, 38, 46, 0.24)' : 'rgba(169, 38, 46, 0.06)',
            }}
          >
            {copy.mobileBadge}
          </span>
          <span className="font-serif text-[16px] font-bold tracking-[0.08em] text-[var(--color-text)] leading-tight">
            {copy.mobileTitle}
          </span>
        </div>

        {showBenefitEntry ? (
          <button
            type="button"
            onClick={onOpenBenefit}
            data-testid="festival-mobile-benefit-cta"
            className="mt-1 inline-flex items-center gap-1 text-xs font-medium hover:underline cursor-pointer min-h-[24px] px-1"
            style={{ color: theme === 'soft' ? '#9A3412' : 'var(--color-primary)' }}
          >
            <Gift className="w-3.5 h-3.5 shrink-0" style={{ color: isDark ? '#F5B895' : '#A9262E' }} aria-hidden="true" />
            <span>{benefitCtaLabel}</span>
            <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </button>
        ) : (
          <span className="mt-0.5 text-[11px] text-[var(--color-text-muted)] tracking-wider">
            {copy.publicGreeting}
          </span>
        )}
      </div>
    </div>
  )
}
