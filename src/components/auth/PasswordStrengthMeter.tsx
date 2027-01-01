import { Check, Circle } from 'lucide-react'
import { evaluatePasswordStrength, PASSWORD_MIN_LENGTH } from '../../lib/passwordPolicy'

export interface PasswordStrengthMeterProps {
  password: string
  email?: string
  nickname?: string
  minLength?: number
  id?: string
}

const LEVEL_BAR_COLORS: Record<number, string> = {
  1: 'bg-[var(--color-danger)]',
  2: 'bg-[var(--color-warning)]',
  3: 'bg-[var(--color-info)]',
  4: 'bg-[var(--color-cta)]',
}

const LEVEL_TEXT_COLORS: Record<number, string> = {
  0: 'text-[var(--color-text-muted)]',
  1: 'text-[var(--color-danger-text)]',
  2: 'text-[var(--color-warning-text)]',
  3: 'text-[var(--color-info)]',
  4: 'text-[var(--color-points)]',
}

/**
 * Zero-dependency advisory password strength meter (#14).
 * Server-side zxcvbn remains the authoritative check on submission.
 */
export default function PasswordStrengthMeter({
  password,
  email,
  nickname,
  minLength = PASSWORD_MIN_LENGTH,
  id,
}: PasswordStrengthMeterProps) {
  const result = evaluatePasswordStrength(password, { email, nickname, minLength })

  if (!password) {
    return null
  }

  return (
    <div id={id} className="space-y-1.5 pt-1 text-left" data-testid="password-strength-meter">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-[var(--color-text-muted)]">密码强度（建议）</span>
        <span className={`font-semibold ${LEVEL_TEXT_COLORS[result.level]}`}>{result.label}</span>
      </div>

      <div
        role="meter"
        aria-label="密码强度"
        aria-valuemin={0}
        aria-valuemax={4}
        aria-valuenow={result.level}
        aria-valuetext={result.label}
        className="grid grid-cols-4 gap-1.5"
      >
        {[1, 2, 3, 4].map((segment) => {
          const filled = result.level >= segment
          return (
            <span
              key={segment}
              className={`h-1.5 rounded-full transition-colors ${
                filled ? LEVEL_BAR_COLORS[result.level] : 'bg-[var(--color-border)]'
              }`}
            />
          )
        })}
      </div>

      <ul className="grid grid-cols-1 gap-0.5 pt-0.5 sm:grid-cols-2">
        {result.checks.map((check) => (
          <li
            key={check.key}
            className={`flex items-center gap-1.5 text-[11px] leading-snug ${
              check.met ? 'text-[var(--color-points)]' : 'text-[var(--color-text-muted)]'
            }`}
          >
            {check.met
              ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
              : <Circle className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />}
            <span>{check.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
