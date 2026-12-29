import type { ReactNode } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react'

export type AuthFormAlertTone = 'error' | 'warning' | 'info' | 'success'

export interface AuthFormAlertProps {
  tone?: AuthFormAlertTone
  children: ReactNode
  id?: string
  className?: string
  testId?: string
}

const TONE_CLASSES: Record<AuthFormAlertTone, string> = {
  error: 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
  warning: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  info: 'border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text)]',
  success: 'border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)]',
}

function ToneIcon({ tone }: { tone: AuthFormAlertTone }) {
  switch (tone) {
    case 'error':
      return <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    case 'warning':
      return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning-accent)]" aria-hidden="true" />
    case 'success':
      return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    default:
      return <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-info)]" aria-hidden="true" />
  }
}

/**
 * Shared inline alert banner for form-level errors, warnings, and notices (#3).
 * Uses `role="alert"` for error/warning and `role="status"` for info/success.
 */
export default function AuthFormAlert({
  tone = 'error',
  children,
  id,
  className = '',
  testId,
}: AuthFormAlertProps) {
  const role = tone === 'error' || tone === 'warning' ? 'alert' : 'status'
  return (
    <div
      id={id}
      role={role}
      data-testid={testId}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-left text-xs leading-relaxed sm:text-sm ${TONE_CLASSES[tone]} ${className}`}
    >
      <ToneIcon tone={tone} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
