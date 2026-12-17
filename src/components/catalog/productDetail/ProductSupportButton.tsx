import type { MouseEventHandler } from 'react'
import { Headphones } from 'lucide-react'

export type OpenSupport = MouseEventHandler<HTMLButtonElement>

export default function ProductSupportButton({ onClick, compact = false }: {
  onClick: OpenSupport
  compact?: boolean
}) {
  return (
    <button
      type="button"
      aria-label="客服与售后指引"
      data-pdp-support=""
      onClick={onClick}
      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-semibold text-[var(--color-primary)] hover:underline"
    >
      <Headphones size={15} aria-hidden="true" />
      {compact ? '售后指引' : '客服与售后指引'}
    </button>
  )
}
