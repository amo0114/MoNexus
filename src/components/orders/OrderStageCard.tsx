import type { ReactNode } from 'react'
import { remainingRatio, remainingText, type StageTone } from './orderStage'

const TONE: Record<StageTone, { border: string; text: string; bar: string }> = {
  info: { border: 'border-[var(--color-primary-border-subtle)]', text: 'text-[var(--color-primary)]', bar: 'bg-[var(--color-primary)]' },
  warning: { border: 'border-[var(--color-warning-border)]', text: 'text-[var(--color-warning-text)]', bar: 'bg-[var(--color-warning-accent)]' },
  success: { border: 'border-[var(--color-success-border)]', text: 'text-[var(--color-success-text)]', bar: 'bg-[var(--color-success)]' },
  neutral: { border: 'border-[var(--color-border)]', text: 'text-[var(--color-text-muted)]', bar: 'bg-[var(--color-text-muted)]' },
}

/**
 * The one emphasised block of an order view: where the order stands, how long
 * is left, and the actions that move it on. Everything else stays flat.
 */
export default function OrderStageCard({
  tone, title, deadline, windowStart, children, testId,
}: {
  tone: StageTone
  title: string
  deadline: string | null
  windowStart: string | null
  children?: ReactNode
  testId?: string
}) {
  const t = TONE[tone]
  const left = remainingText(deadline)
  const ratio = remainingRatio(windowStart, deadline)
  return (
    <section
      className={`rounded-2xl border bg-[var(--color-surface)] p-4 sm:p-[18px] flex flex-col gap-3 shadow-[var(--shadow-sm)] ${t.border}`}
      data-testid={testId}
      data-stage-tone={tone}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-heading text-base font-bold text-[var(--color-text)] leading-snug">{title}</h3>
        {left && <span className={`shrink-0 text-xs sm:text-sm font-bold tabular-nums whitespace-nowrap ${t.text}`}>{left}</span>}
      </div>
      {ratio !== null && (
        <div className="h-1.5 rounded-full bg-[var(--color-image-placeholder)] overflow-hidden" aria-hidden="true">
          <div className={`h-full rounded-full ml-auto ${t.bar}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
        </div>
      )}
      {children}
    </section>
  )
}
