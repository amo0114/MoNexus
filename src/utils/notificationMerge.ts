export function mergeNotificationFirstPage<T extends { id: number }>(first: T[], history: T[]): T[] {
  const incoming = new Map(first.map((item) => [item.id, item]))
  return [...first, ...history.filter((item) => !incoming.has(item.id))]
}

export function appendUniqueNotifications<T extends { id: number }>(history: T[], page: T[]): T[] {
  const seen = new Set(history.map((item) => item.id))
  return [...history, ...page.filter((item) => !seen.has(item.id))]
}

/**
 * Removes cached `support` notifications prior to an authoritative CS access refresh so
 * revoked merchant-side notifications can never survive via `mergeNotificationFirstPage`.
 */
export function pruneSupportNotifications<T extends { category?: string }>(items: T[]): T[] {
  return items.filter((item) => item.category !== 'support')
}
