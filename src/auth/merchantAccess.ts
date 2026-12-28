import type { AuthUser } from '../types/merchant'
import type { MerchantApplicationAccess, MerchantCapability } from '../types/governance'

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
  return hasMerchantCapability(user, 'history.read')
    && (!hasMerchantCapability(user, 'catalog.write') || !canReadMerchantOperations(user))
}

/**
 * Merchant reviews workbench requires `history.read` AND an operating active or
 * suspended merchant (`pending`/`rejected` applicants and anomalous `user+active`
 * rows only keep historical profile/order access).
 */
export function canReadMerchantReviews(user: AuthUser | null | undefined): boolean {
  if (!user || !hasMerchantCapability(user, 'history.read')) return false
  const status = user.merchantStatus ?? user.merchant?.status ?? null
  return status === 'suspended' || (status === 'active' && user.role === 'merchant')
}


export function merchantStatus(user: AuthUser | null | undefined) {
  return user?.merchantStatus ?? user?.merchant?.status ?? null
}

/** /auth/me is the navigation projection. Never use it to authorize a submission. */
export function merchantApplicationEntry(user: AuthUser | null | undefined): MerchantApplicationAccess['entry'] {
  if (!user || user.role === 'admin' || user.accountStatus === 'banned') return 'none'
  if (user.merchantApplicationAccess) return user.merchantApplicationAccess.entry
  if (merchantStatus(user)) return 'status'
  // The previous server already returned merchantStaff from /me. A login summary
  // with governance capabilities but no staff field has not loaded that fact yet.
  return user.role === 'user' && !user.merchantStaff
    && (!Array.isArray(user.merchantCapabilities) || user.merchantStaff === null) ? 'start' : 'none'
}

export function canReadMerchantOperations(user: AuthUser | null | undefined): boolean {
  if (!user || user.role !== 'merchant' || user.accountStatus === 'banned' || merchantStatus(user) !== 'active') return false
  if (user.merchantApplicationAccess) return hasMerchantCapability(user, 'operations.read')
  // Existing active users from the previous /me contract (or login payload)
  // need not wait for an unrelated read while upgrading from a compatible backend.
  return hasMerchantCapability(user, 'operations.read') || hasMerchantCapability(user, 'catalog.write')
}

/**
 * Whether the current user has a live merchant support workbench entry (`/merchant-support`).
 * Aligns with server `resolveMerchantMember`:
 * - active shop owner (`role === 'merchant'` + `status === 'active'` + operating/history capability)
 * - suspended shop owner with `history.read`
 * - active customer-service staff (`Boolean(user.merchantStaff)`)
 * Excludes admins, banned accounts, and `pending`/`rejected` applicants without active staff tenure.
 */
export function hasMerchantSupportEntry(user: AuthUser | null | undefined): boolean {
  if (!user || user.role === 'admin' || user.accountStatus === 'banned') return false
  if (user.merchantStaff) return true
  const status = merchantStatus(user)
  if (status === 'active' && user.role === 'merchant') {
    return canReadMerchantOperations(user) || hasMerchantCapability(user, 'history.read')
  }
  if (status === 'suspended') {
    return hasMerchantCapability(user, 'history.read')
  }
  return false
}

export function merchantStaffJoinBlocker(user: AuthUser | null | undefined): string | null {
  if (!user) return null
  if (user.role === 'admin') return '平台管理员不能加入店铺客服团队。'
  if (merchantStatus(user)) return '已有商家记录的账号不能加入其他店铺的客服团队。'
  if (user.merchantStaff) return '你已经在一个店铺的客服团队，可从商家接待台查看。'
  return null
}
