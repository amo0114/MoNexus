/**
 * Masks an email address for UI hints and console logs without leaking the
 * full local part (e.g., `alice@example.com` -> `al***@example.com`).
 */
export function maskEmailAddress(email: string): string {
  const trimmed = email.trim()
  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return '***'
  const local = trimmed.slice(0, atIndex)
  const domain = trimmed.slice(atIndex + 1).toLowerCase()
  if (local.length <= 1) return `***@${domain}`
  const visible = local.length >= 4 ? local.slice(0, 2) : local.slice(0, 1)
  return `${visible}***@${domain}`
}
