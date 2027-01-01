import type { ReactNode } from 'react'

export interface AuthFieldProps {
  id: string
  label: string
  /** Optional sibling slot right-aligned on the label row (e.g. "忘记密码？"). Never nested inside `<label>`. */
  labelAction?: ReactNode
  /** Optional badge/suffix shown inside the label (e.g. "选填"). */
  optional?: boolean
  hint?: ReactNode
  hintId?: string
  error?: string | null
  errorId?: string
  children: ReactNode
}

/** Combines non-empty element IDs into a clean `aria-describedby` attribute value. */
export function combineDescribedBy(...ids: Array<string | null | undefined | false>): string | undefined {
  const active = ids.filter((value): value is string => typeof value === 'string' && value.length > 0)
  return active.length > 0 ? active.join(' ') : undefined
}

/**
 * Accessible auth form field with visible `<label htmlFor>`, sibling action slot,
 * optional hint, and inline `role="alert"` field error (#3, #4, #13).
 */
export default function AuthField({
  id,
  label,
  labelAction,
  optional,
  hint,
  hintId,
  error,
  errorId,
  children,
}: AuthFieldProps) {
  const resolvedHintId = hint ? (hintId ?? `${id}-hint`) : undefined
  const resolvedErrorId = error ? (errorId ?? `${id}-error`) : undefined

  return (
    <div className="space-y-1.5 text-left">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="block text-sm font-medium text-[var(--color-text)]"
        >
          {label}
          {optional && (
            <span className="ml-1 text-xs font-normal text-[var(--color-text-muted)]">（选填）</span>
          )}
        </label>
        {labelAction && <div className="shrink-0">{labelAction}</div>}
      </div>

      {children}

      {error && (
        <p
          id={resolvedErrorId}
          role="alert"
          className="px-0.5 text-xs font-medium leading-relaxed text-[var(--color-danger-text)]"
        >
          {error}
        </p>
      )}

      {hint && (
        <div
          id={resolvedHintId}
          className="px-0.5 text-xs leading-relaxed text-[var(--color-text-muted)]"
        >
          {hint}
        </div>
      )}
    </div>
  )
}
