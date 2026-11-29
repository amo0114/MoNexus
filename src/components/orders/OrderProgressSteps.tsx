import { Check } from 'lucide-react'
import type { StepState } from './orderStage'

const DOT: Record<StepState, string> = {
  done: 'bg-[var(--color-success)] text-[var(--color-on-primary)]',
  current: 'bg-[var(--color-primary-tint)] border-2 border-[var(--color-primary)] text-[var(--color-primary)] shadow-[0_0_0_5px_var(--color-primary-tint)]',
  issue: 'bg-[var(--color-warning-bg)] border-2 border-[var(--color-warning-accent)] text-[var(--color-warning-accent)] shadow-[0_0_0_5px_var(--color-warning-bg)]',
  todo: 'bg-[var(--color-surface)] border-2 border-[var(--color-border)] text-[var(--color-text-muted)]',
}

const LABEL: Record<StepState, string> = {
  done: 'font-semibold text-[var(--color-text)]',
  current: 'font-bold text-[var(--color-text)]',
  issue: 'font-bold text-[var(--color-warning-text)]',
  todo: 'font-medium text-[var(--color-text-muted)]',
}

/** Horizontal step bar shared by the buyer and merchant order views. */
export default function OrderProgressSteps({ labels, states }: { labels: readonly string[]; states: StepState[] }) {
  return (
    <ol aria-label="订单进度" className="grid gap-0 pt-1" style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}>
      {labels.map((label, i) => {
        const state = states[i] ?? 'todo'
        const next = states[i + 1]
        return (
          <li key={label} className="relative flex flex-col items-center gap-1.5" aria-current={state === 'current' || state === 'issue' ? 'step' : undefined}>
            {i < labels.length - 1 && (
              // 连线只占两个圆点之间的空隙（两端各让出半径 16px + 光圈 5px + 留白），
              // 不压在圆点下面，半透明的当前态圆点也不会被线穿过。
              <span
                aria-hidden="true"
                className={`absolute top-[15px] left-[calc(50%+24px)] w-[calc(100%-48px)] h-0.5 rounded-full ${next && next !== 'todo' ? 'bg-[var(--color-success)]' : 'bg-[var(--color-border)]'}`}
              />
            )}
            <span className={`relative box-border w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold ${DOT[state]}`}>
              {state === 'done' ? <Check className="w-4 h-4" strokeWidth={3} aria-hidden="true" /> : state === 'issue' ? '!' : i + 1}
            </span>
            <span className={`text-xs text-center leading-tight ${LABEL[state]}`}>
              {label}{state === 'issue' ? ' · 争议中' : ''}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
