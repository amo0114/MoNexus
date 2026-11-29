import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/** Flat, divider-separated section of an order view; secondary details stay folded. */
export default function CollapsibleSection({
  title, hint, defaultOpen = false, actions, children, testId,
}: {
  title: ReactNode
  hint?: ReactNode
  defaultOpen?: boolean
  /** Controls beside the header (e.g. copy, renew); kept outside the toggle button. */
  actions?: ReactNode
  children: ReactNode
  testId?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  const panelId = useId()
  return (
    <div className="border-b border-[var(--color-border)]" data-testid={testId}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex-1 min-h-[48px] flex items-center justify-between gap-3 px-1 text-left text-[var(--color-text)] cursor-pointer"
        >
          <span className="flex items-center gap-2 text-sm font-bold">
            {title}
            {hint && <span className="text-xs font-medium text-[var(--color-text-muted)]">{hint}</span>}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`w-4 h-4 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {open && <div id={panelId} className="px-1 pb-4">{children}</div>}
    </div>
  )
}
