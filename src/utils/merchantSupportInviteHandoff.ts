const INVITE_TOKEN_RE = /^[0-9a-f]{64}$/
const HANDOFF_TTL_MS = 10 * 60 * 1000

let stashedInvite: { token: string; expiresAt: number } | null = null

export function isMerchantSupportInviteToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && INVITE_TOKEN_RE.test(value)
}

/**
 * Holds a merchant-support staff invite token in process memory only while an
 * unauthenticated user completes login, keeping credentials out of URLs and storage.
 */
export function stashMerchantSupportInviteToken(rawToken: string | null | undefined, now = Date.now()): boolean {
  if (!isMerchantSupportInviteToken(rawToken)) {
    stashedInvite = null
    return false
  }
  stashedInvite = { token: rawToken, expiresAt: now + HANDOFF_TTL_MS }
  return true
}

export function peekMerchantSupportInviteToken(now = Date.now()): string | null {
  if (!stashedInvite) return null
  if (now > stashedInvite.expiresAt) {
    stashedInvite = null
    return null
  }
  return stashedInvite.token
}

export function clearMerchantSupportInviteToken(): void {
  stashedInvite = null
}
