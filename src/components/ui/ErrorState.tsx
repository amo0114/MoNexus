import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react'

export interface ErrorStateProps {
  icon?: LucideIcon
  title?: string
  description?: string
  onRetry?: () => void
  retryText?: string
  retryPending?: boolean
  action?: ReactNode
  compact?: boolean
  testId?: string
}

/**
 * Designed error state: icon + title + optional description / retry action.
 * Standard error fallback UI for tables, panels, and page-level request errors.
 */
export default function ErrorState({
  icon: Icon = AlertTriangle,
  title = '加载失败',
  description,
  onRetry,
  retryText = '重试',
  retryPending = false,
  action,
  compact = false,
  testId = 'admin-error-state',
}: ErrorStateProps) {
  return (
    <div
      data-testid={testId}
      role="alert"
      className={`flex flex-col items-center justify-center text-center ${
        compact ? 'py-8 px-4' : 'py-12 px-6'
      }`}
    >
      <div
        aria-hidden="true"
        className={`rounded-full bg-[var(--color-danger-bg)] text-[var(--color-danger)] flex items-center justify-center ${
          compact ? 'w-10 h-10 mb-3' : 'w-14 h-14 mb-4'
        }`}
      >
        <Icon className={compact ? 'w-5 h-5' : 'w-7 h-7'} />
      </div>
      <div className="font-bold text-[var(--color-text)]">{title}</div>
      {description && (
        <div className="text-sm text-[var(--color-text-muted)] mt-1 max-w-sm">
          {description}
        </div>
      )}
      {(onRetry || action) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <button
              type="button"
              disabled={retryPending}
              aria-busy={retryPending || undefined}
              onClick={onRetry}
              data-testid="admin-error-retry"
              className="btn-secondary btn-sm text-xs px-3 py-1.5 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {retryPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{retryPending ? '重试中…' : retryText}</span>
            </button>
          )}
          {action}
        </div>
      )}
    </div>
  )
}
