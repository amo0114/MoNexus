import type { AuthUser } from '../types/merchant'
import type { MerchantCapability } from '../types/governance'

/**
 * Merchant identity and operating status are separate under governance-v1: a
 * suspended merchant may still read its history. When the backend sends
 * `merchantCapabilities` that list is authoritative (an effective account ban
 * empties it); older backends only know "active merchant can do everything".
 */
export function hasMerchantCapability(user: AuthUser | null | undefined, capability: MerchantCapability): boolean {
  if (!user) return false
  if (Array.isArray(user.merchantCapabilities)) return user.merchantCapabilities.includes(capability)
  return user.role === 'merchant' && user.merchant?.status === 'active'
}

/** Operating restricted but history still readable — show the read-only notice. */
export function isMerchantReadOnly(user: AuthUser | null | undefined): boolean {
  if (!user || !Array.isArray(user.merchantCapabilities)) return false
  return hasMerchantCapability(user, 'history.read') && !hasMerchantCapability(user, 'catalog.write')
}

/**
 * Merchant reviews workbench requires `history.read` AND an active or suspended
 * merchant status (`pending`/`rejected` applicants only keep historical profile/order access).
 */
export function canReadMerchantReviews(user: AuthUser | null | undefined): boolean {
  if (!user || !hasMerchantCapability(user, 'history.read')) return false
  const status = user.merchantStatus ?? user.merchant?.status ?? null
  return status === 'active' || status === 'suspended'
}
