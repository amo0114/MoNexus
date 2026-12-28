let fallbackSequence = 0

/**
 * Generates a unique, unpredictable correlation identifier for cross-tab auth
 * coordination using Web Crypto (`crypto.randomUUID` / `crypto.getRandomValues`).
 * Falls back to a monotonic sequence if Web Crypto is unavailable, avoiding
 * `Math.random()` in security-sensitive auth state flows.
 */
export function generateAuthCorrelationId(prefix?: string): string {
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
    fallbackSequence += 1
    id = `${Date.now().toString(36)}-${fallbackSequence.toString(36)}`
  }
  return prefix ? `${prefix}-${id}` : id
}
