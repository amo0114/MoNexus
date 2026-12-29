// The server (server/src/lib/passwordPolicy.ts) is the only authority on password
// strength. The client runs a zero-dependency heuristic for instant visual guidance
// and checks length; full zxcvbn & blocklist enforcement remains server-side.
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128
export const PASSWORD_RULE_HINT = `至少 ${PASSWORD_MIN_LENGTH} 位，避免常见密码，且不要包含邮箱或昵称`

/** Returns a user-facing reason when the length is out of range, otherwise null. */
export function passwordLengthIssue(password: string, minLength = PASSWORD_MIN_LENGTH): string | null {
  if (password.length < minLength) return `密码至少 ${minLength} 位`
  if (password.length > PASSWORD_MAX_LENGTH) return `密码不能超过 ${PASSWORD_MAX_LENGTH} 位`
  return null
}

const COMMON_WEAK_PASSWORDS = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890', '00000000', '11111111',
  '88888888', '66666666', 'password', 'password1', 'password123', 'p@ssw0rd', 'qwerty',
  'qwerty123', 'qwertyui', 'abc12345', 'abcd1234', 'iloveyou', 'admin123', 'admin1234',
  'welcome1', 'letmein1', 'monkey12', 'dragon12', 'football', 'baseball', 'sunshine',
  'princess', 'master12', 'trustno1', 'monexus1', 'monexus123', 'monexus2026', 'monexus2026!',
])

export type PasswordStrengthLevel = 0 | 1 | 2 | 3 | 4

export interface PasswordStrengthCheck {
  key: 'length' | 'variety' | 'notCommon' | 'notPersonal'
  label: string
  met: boolean
}

export interface PasswordStrengthEvaluation {
  level: PasswordStrengthLevel
  label: string
  checks: PasswordStrengthCheck[]
}

function containsPersonalToken(lowerPassword: string, value: string | undefined): boolean {
  if (!value) return false
  const cleaned = value.trim().toLowerCase()
  if (cleaned.length >= 3 && lowerPassword.includes(cleaned)) return true
  const local = cleaned.includes('@') ? cleaned.split('@')[0] : ''
  if (local.length >= 3 && lowerPassword.includes(local)) return true
  return false
}

/**
 * Advisory client-side strength indicator (~1 KiB, zero third-party deps).
 * Server-side zxcvbn remains the authoritative policy check on submission.
 */
export function evaluatePasswordStrength(
  password: string,
  context?: { email?: string; nickname?: string; minLength?: number },
): PasswordStrengthEvaluation {
  const minLength = context?.minLength ?? PASSWORD_MIN_LENGTH
  const lower = password.toLowerCase()
  const lengthMet = password.length >= minLength && password.length <= PASSWORD_MAX_LENGTH
  const hasLower = /[a-z]/.test(password)
  const hasUpper = /[A-Z]/.test(password)
  const hasDigit = /[0-9]/.test(password)
  const hasSymbol = /[^a-zA-Z0-9]/.test(password)
  const classCount = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol)
  const varietyMet = classCount >= 3 || (classCount >= 2 && password.length >= 12)
  const isRepeated = /^(.)\1+$/.test(password)
  const notCommonMet = password.length > 0 && !isRepeated && !COMMON_WEAK_PASSWORDS.has(lower) && !lower.includes('monexus')
  const notPersonalMet = password.length > 0
    && !containsPersonalToken(lower, context?.email)
    && !containsPersonalToken(lower, context?.nickname)

  const checks: PasswordStrengthCheck[] = [
    { key: 'length', label: `至少 ${minLength} 位字符`, met: lengthMet },
    { key: 'variety', label: '混合大小写字母、数字或符号', met: varietyMet },
    { key: 'notCommon', label: '避免常见弱密码或站点名', met: notCommonMet },
    { key: 'notPersonal', label: '不包含邮箱或昵称', met: notPersonalMet },
  ]

  if (!password) {
    return { level: 0, label: '未输入', checks }
  }

  if (!lengthMet || !notCommonMet || !notPersonalMet) {
    return { level: 1, label: '较弱', checks }
  }

  let score = 2
  if (varietyMet) score += 1
  if (password.length >= 12 && classCount >= 3) score += 1
  const level = Math.min(4, Math.max(1, score)) as PasswordStrengthLevel
  const labels: Record<PasswordStrengthLevel, string> = {
    0: '未输入',
    1: '较弱',
    2: '一般',
    3: '良好',
    4: '很强',
  }

  return { level, label: labels[level], checks }
}
