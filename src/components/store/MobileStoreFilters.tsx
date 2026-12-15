import type { ReactNode } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../ui/Dialog'

interface Props {
  count: number
  canReset: boolean
  onReset: () => void
  children: ReactNode
}

/** Share the live seller and delivery controls with the wide toolbar, not a second set of filter state. */
export default function MobileStoreFilters({ count, canReset, onReset, children }: Props) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={count ? `筛选，已选 ${count} 项` : '筛选'}
          data-testid="store-filter-more"
          className={`inline-flex min-h-11 items-center justify-center gap-1 rounded-full border px-1 text-xs font-medium transition-colors ${count
            ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
            : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]'}`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          筛选{count > 0 && <span className="font-semibold tabular-nums">{count}</span>}
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>筛选商品</DialogTitle>
        <DialogDescription>选中即生效。重置会清除卖家、快捷筛选和排序，保留搜索和分类。</DialogDescription>
        <div className="my-5 space-y-3">
          {children}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <DialogClose asChild>
            <button
              type="button"
              disabled={!canReset}
              aria-label="重置工具栏筛选"
              onClick={onReset}
              className="min-h-11 rounded-xl border border-[var(--color-border)] text-sm font-semibold disabled:opacity-50"
            >
              重置
            </button>
          </DialogClose>
          <DialogClose asChild>
            <button type="button" className="min-h-11 rounded-xl bg-[var(--color-cta)] text-sm font-semibold text-[var(--color-on-cta)]">
              完成
            </button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  )
}
