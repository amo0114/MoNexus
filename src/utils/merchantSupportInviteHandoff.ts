const INVITE_TOKEN_RE = /^[0-9a-f]{64}$/
const HANDOFF_TTL_MS = 10 * 60 * 1000

interface StashedInviteHandoff {
  handoffId: string
  token: string
  sourceKey: string | null
  expiresAt: number
  boundSessionScope: string | null
}

let stashedInvite: StashedInviteHandoff | null = null
let handoffCounter = 0

function nextHandoffId(): string {
  handoffCounter += 1
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `invite-${Date.now()}-${handoffCounter}`
}

export function isMerchantSupportInviteToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && INVITE_TOKEN_RE.test(value)
}

/**
 * Holds a merchant-support staff invite token in process memory only while an
 * unauthenticated user completes login, bound to a correlation handoffId so
 * unrelated navigations cannot pick up an abandoned invite.
 */
export function stashMerchantSupportInviteToken(
  rawToken: string | null | undefined,
  options?: { sourceKey?: string; now?: number },
): string | null {
  const now = options?.now ?? Date.now()
  const sourceKey = options?.sourceKey ?? null
  if (!isMerchantSupportInviteToken(rawToken)) {
    stashedInvite = null
    return null
  }
  // Idempotent across React StrictMode double-renders of the same redirect entry.
  if (
    stashedInvite
    && sourceKey !== null
    && stashedInvite.sourceKey === sourceKey
    && stashedInvite.token === rawToken
    && now <= stashedInvite.expiresAt
  ) {
    return stashedInvite.handoffId
  }
  const handoffId = nextHandoffId()
  stashedInvite = {
    handoffId,
    token: rawToken,
    sourceKey,
    expiresAt: now + HANDOFF_TTL_MS,
    boundSessionScope: null,
  }
  return handoffId
}

/**
 * Binds an in-flight invite handoff to the exact authenticated session scope
 * established by LoginPage so a different later login cannot consume it.
 */
export function bindMerchantSupportInviteHandoffSession(
  handoffId: unknown,
  sessionScope: string | null,
  now = Date.now(),
): boolean {
  if (typeof handoffId !== 'string' || !handoffId || !sessionScope) return false
  if (!stashedInvite || stashedInvite.handoffId !== handoffId) return false
  if (now > stashedInvite.expiresAt) {
    stashedInvite = null
    return false
  }
  stashedInvite.boundSessionScope = sessionScope
  return true
}

export type InviteHandoffLookup =
  | { status: 'ready'; token: string }
  | { status: 'expired' }
  | { status: 'missing' }

export function readMerchantSupportInviteHandoff(
  handoffId: unknown,
  options?: { sessionScope?: string | null; now?: number },
): InviteHandoffLookup {
  if (typeof handoffId !== 'string' || !handoffId) return { status: 'missing' }
  if (!stashedInvite || stashedInvite.handoffId !== handoffId) return { status: 'missing' }
  const now = options?.now ?? Date.now()
  if (now > stashedInvite.expiresAt) {
    stashedInvite = null
    return { status: 'expired' }
  }
  if (
    stashedInvite.boundSessionScope !== null
    && options?.sessionScope !== undefined
    && stashedInvite.boundSessionScope !== options.sessionScope
  ) {
    return { status: 'missing' }
  }
  return { status: 'ready', token: stashedInvite.token }
}

export function peekMerchantSupportInviteToken(
  handoffId?: unknown,
  options?: { sessionScope?: string | null; now?: number },
): string | null {
  const result = readMerchantSupportInviteHandoff(handoffId, options)
  return result.status === 'ready' ? result.token : null
}

export function clearMerchantSupportInviteToken(handoffId?: string): void {
  if (!handoffId || stashedInvite?.handoffId === handoffId) {
    stashedInvite = null
  }
}
