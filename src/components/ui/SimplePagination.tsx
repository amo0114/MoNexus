interface SimplePaginationProps {
  page: number
  pageSize: number
  total: number
  disabled?: boolean
  onPageChange: (nextPage: number) => void
  testIdPrefix?: string
}

/** Compact previous/next pagination bar for billing, audit, and pilot merchant lists. */
export default function SimplePagination({
  page,
  pageSize,
  total,
  disabled = false,
  onPageChange,
  testIdPrefix,
}: SimplePaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  if (total <= pageSize && page <= 1) return null

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-border)] text-xs text-[var(--color-text-muted)]"
      data-testid={testIdPrefix ? `${testIdPrefix}-pagination` : undefined}
    >
      <span className="tabular-nums">
        第 {page} / {totalPages} 页（共 {total} 条）
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={disabled || page <= 1}
          data-testid={testIdPrefix ? `${testIdPrefix}-prev-page` : undefined}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          上一页
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={disabled || page >= totalPages}
          data-testid={testIdPrefix ? `${testIdPrefix}-next-page` : undefined}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          下一页
        </button>
      </div>
    </div>
  )
}
