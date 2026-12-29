export const AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE =
  '当前浏览器不支持安全随机数（Web Crypto），无法完成登录或安全验证，请升级浏览器或在 HTTPS 安全上下文中重试'

export class AuthCorrelationIdUnavailableError extends Error {
  readonly code = 'AUTH_CORRELATION_ID_UNAVAILABLE'

  constructor(message = AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE) {
    super(message)
    this.name = 'AuthCorrelationIdUnavailableError'
  }
}

export function isAuthCorrelationIdUnavailableError(
  error: unknown,
): error is AuthCorrelationIdUnavailableError {
  return error instanceof AuthCorrelationIdUnavailableError
    || (
      typeof error === 'object'
      && error !== null
      && (error as { code?: unknown }).code === 'AUTH_CORRELATION_ID_UNAVAILABLE'
    )
}

/**
 * Generates a cryptographically strong, cross-tab-unique correlation identifier
 * via Web Crypto (`crypto.randomUUID` or RFC 4122 v4 `crypto.getRandomValues`).
 * Returns `null` when neither Web Crypto generator is available so callers can
 * take an explicit fail-closed path instead of fabricating colliding IDs.
 */
export function tryGenerateAuthCorrelationId(prefix?: string): string | null {
  let id: string
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    id = crypto.randomUUID()
  } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6]! & 0x0f) | 0x40
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  } else {
    return null
  }
  return prefix ? `${prefix}-${id}` : id
}

/**
 * Strict variant that throws `AuthCorrelationIdUnavailableError` when Web Crypto
 * is unavailable, guaranteeing callers never fabricate colliding cross-tab IDs.
 */
export function generateAuthCorrelationId(prefix?: string): string {
  const id = tryGenerateAuthCorrelationId(prefix)
  if (!id) throw new AuthCorrelationIdUnavailableError()
  return id
}
