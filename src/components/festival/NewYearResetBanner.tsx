import { ArrowRight, Gift, X } from 'lucide-react'
import type { NewYear2027ResetStatusResponse } from '../../api/festivalReset'

interface NewYearResetBannerProps {
  status: NewYear2027ResetStatusResponse
  collapsed: boolean
  decorHidden: boolean
  festivalPhaseOff: boolean
  onOpen: () => void
  onCollapse: () => void
}

/**
 * Personal New Year 2027 traffic reset benefit strip — rendered ONLY for the
 * eligible granted users (never for non-recipients or guests).
 * - Desktop: 52px restrained rice-paper card above the centered search bar (keeps search centered).
 * - When collapsed: shrinks into a subtle reopen pill so the user never loses access.
 * - Mobile: if festival mobile header is hidden/off, renders a compact mobile benefit entry.
 */
export default function NewYearResetBanner({
  status,
  collapsed,
  decorHidden,
  festivalPhaseOff,
  onOpen,
  onCollapse,
}: NewYearResetBannerProps) {
  const isConsumed = status.state === 'consumed'
  const isExpired = status.state === 'expired'
  const isInProgress = status.state === 'in_progress'

  const headline = isConsumed
    ? '新年礼遇 · 「战斗老母鸡套餐」1 次免费流量重置已使用'
    : isExpired
      ? '新年礼遇 · 「战斗老母鸡套餐」免费流量重置活动已截止'
      : isInProgress
        ? '新年礼遇 · 正在为你执行免费流量重置，点击查看进度'
        : '新年礼遇 · 「战斗老母鸡套餐」1 次免费流量重置已到账'

  const subline = isConsumed
    ? '本次新年赠送次数已核销完成，可随时查看执行记录'
    : isExpired
      ? '活动已于 2027-02-20 23:59（北京时间）结束'
      : '有效期至 2027-02-20（含当天）· 仅限站内 Web · 中途过期续费仍保留'

  const ctaLabel = isConsumed || isExpired ? '查看详情' : isInProgress ? '查看进度' : '查看权益'

  const showMobileFallback = decorHidden || festivalPhaseOff

  return (
    <>
      {/* Desktop: 52px card above centered search bar, or collapsed compact chip */}
      <div className="hidden md:block">
        {collapsed ? (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onOpen}
              data-testid="newyear-reset-collapsed-pill"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] hover:text-[var(--color-primary)] transition-colors cursor-pointer shadow-xs"
            >
              <Gift className="w-3.5 h-3.5" style={{ color: '#A9262E' }} aria-hidden="true" />
              <span>{isConsumed ? '新年免费重置（已使用）' : '新年礼遇 · 免费流量重置 1 次'}</span>
              <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div
            data-testid="newyear-reset-desktop-banner"
            className="mx-auto flex min-h-[52px] w-full max-w-5xl items-center justify-between gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2 shadow-xs"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)]"
                style={{ backgroundColor: 'color-mix(in srgb, #A9262E 8%, var(--color-surface))' }}
                aria-hidden="true"
              >
                <Gift className="w-4 h-4" style={{ color: '#A9262E' }} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-[var(--color-text)] leading-snug">
                  {headline}
                </p>
                <p className="truncate text-[11.5px] text-[var(--color-text-muted)] leading-snug">
                  {subline}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onOpen}
                data-testid="newyear-reset-open-btn"
                className="inline-flex items-center gap-1 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] px-3.5 py-1.5 text-xs font-semibold text-[var(--color-on-primary)] transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>{ctaLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onCollapse}
                aria-label="收起新年礼遇提示"
                data-testid="newyear-reset-collapse-btn"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-primary-tint)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Mobile fallback: keeps personal benefit reachable even if user disabled festive decor */}
      {showMobileFallback && (
        <div className="md:hidden">
          <button
            type="button"
            onClick={onOpen}
            data-testid="newyear-reset-mobile-fallback-btn"
            className="w-full flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5 text-left shadow-xs cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Gift className="w-4 h-4 shrink-0" style={{ color: '#A9262E' }} aria-hidden="true" />
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--color-text)]">
                  {isConsumed ? '新年免费流量重置已使用' : '新年礼遇 · 免费流量重置 1 次已到账'}
                </div>
                <div className="truncate text-[11px] text-[var(--color-text-muted)]">
                  仅限站内 Web · 有效至 2027-02-20（含当天）
                </div>
              </div>
            </div>
            <span className="shrink-0 text-xs font-semibold text-[var(--color-primary)]">
              {ctaLabel} →
            </span>
          </button>
        </div>
      )}
    </>
  )
}
