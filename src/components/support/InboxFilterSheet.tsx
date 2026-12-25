import { useEffect, useState } from 'react'
import SideSheet from '../ui/SideSheet'
import type { InboxStatusFilter } from '../../types/support'

export interface InboxFilterSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: InboxStatusFilter
  unreadOnly: boolean
  onApply: (next: { status: InboxStatusFilter; unreadOnly: boolean }) => void
}

const STATUS_OPTIONS: Array<{ value: InboxStatusFilter; label: string; hint: string }> = [
  { value: 'all', label: '全部', hint: '显示进行中与已关闭的全部会话' },
  { value: 'active', label: '进行中', hint: '仅显示待处理、沟通中或宽限期内的会话' },
  { value: 'closed', label: '已关闭', hint: '仅显示已完结或已关闭的历史会话' },
]

export default function InboxFilterSheet({
  open,
  onOpenChange,
  status,
  unreadOnly,
  onApply,
}: InboxFilterSheetProps) {
  const [draftStatus, setDraftStatus] = useState<InboxStatusFilter>(status)
  const [draftUnreadOnly, setDraftUnreadOnly] = useState<boolean>(unreadOnly)

  useEffect(() => {
    if (open) {
      setDraftStatus(status)
      setDraftUnreadOnly(unreadOnly)
    }
  }, [open, status, unreadOnly])

  const handleReset = () => {
    setDraftStatus('all')
    setDraftUnreadOnly(false)
    onApply({ status: 'all', unreadOnly: false })
    onOpenChange(false)
  }

  const handleApply = () => {
    onApply({ status: draftStatus, unreadOnly: draftUnreadOnly })
    onOpenChange(false)
  }

  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="筛选会话"
      description="按会话状态与未读情况缩小收件箱范围"
      testId="support-inbox-filter-sheet"
      footer={
        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            className="btn-secondary btn-sm"
            data-testid="inbox-filter-reset"
            onClick={handleReset}
          >
            重置
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            data-testid="inbox-filter-apply"
            onClick={handleApply}
          >
            应用筛选
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <section>
          <h3 className="text-sm font-semibold text-[var(--color-text)] mb-2.5">会话状态</h3>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="会话状态">
            {STATUS_OPTIONS.map((opt) => {
              const selected = draftStatus === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`inbox-filter-status-${opt.value}`}
                  onClick={() => setDraftStatus(opt.value)}
                  className={`rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                    selected
                      ? 'border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] hover:border-[var(--color-text-muted)]'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <p className="mt-2 text-xs text-[var(--color-text-muted)]">
            {STATUS_OPTIONS.find((o) => o.value === draftStatus)?.hint}
          </p>
        </section>

        <section className="flex items-center justify-between gap-4 rounded-xl border border-[var(--color-border)] px-4 py-3.5">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[var(--color-text)]">只看未读</div>
            <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">
              仅展示存在未读回复的会话，按最新公开动态排序
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draftUnreadOnly}
            aria-label="只看未读"
            data-testid="inbox-filter-unread-only"
            onClick={() => setDraftUnreadOnly((v) => !v)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] ${
              draftUnreadOnly ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-border)]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                draftUnreadOnly ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </section>
      </div>
    </SideSheet>
  )
}
