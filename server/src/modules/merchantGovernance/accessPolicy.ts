/** Current-account policy. Never use this projection as a replacement for locking and re-reading on write. */
export type MerchantApplicationAccess = {
  entry: 'start' | 'status' | 'none'
  allowedActions: ('submit' | 'resubmit')[]
  blockers: { code: string; message: string }[]
}

export const ACTIVE_MERCHANT_STAFF_BLOCKER = {
  code: 'MERCHANT_APPLICATION_STAFF_ACTIVE',
  message: '你仍是店铺在职客服，请先退出当前店铺的客服团队。',
} as const

const BANNED = { code: 'ACCOUNT_BANNED', message: '账号被封禁' } as const
const ADMIN = { code: 'MERCHANT_APPLICATION_ADMIN', message: '平台管理员不能申请成为商家。' } as const
const ROLE = { code: 'MERCHANT_APPLICATION_ROLE', message: '当前账号不具备商家申请资格。' } as const
const VERIFY_EMAIL = { code: 'EMAIL_VERIFICATION_REQUIRED', message: '请先完成邮箱验证后再继续操作' } as const

export function selfMerchantApplicationAccess(facts: {
  role: string | null
  banned: boolean
  merchantStatus: string | null
  activeStaff: boolean
  emailVerified: boolean
  emailRequired: boolean
}): MerchantApplicationAccess {
  const { role, banned, merchantStatus, activeStaff, emailVerified, emailRequired } = facts
  if (banned) return { entry: 'none', allowedActions: [], blockers: [BANNED] }
  if (role === 'admin') return { entry: 'none', allowedActions: [], blockers: [ADMIN] }
  if (role !== 'user' && (role !== 'merchant' || merchantStatus === null))
    return { entry: 'none', allowedActions: [], blockers: [ROLE] }
  if (merchantStatus && merchantStatus !== 'rejected') {
    return {
      entry: 'status',
      allowedActions: [],
      blockers: merchantStatus === 'pending' && activeStaff ? [ACTIVE_MERCHANT_STAFF_BLOCKER] : [],
    }
  }
  if (activeStaff) {
    return { entry: merchantStatus ? 'status' : 'none', allowedActions: [], blockers: [ACTIVE_MERCHANT_STAFF_BLOCKER] }
  }
  const entry = merchantStatus ? 'status' : 'start'
  if (emailRequired && !emailVerified) return { entry, allowedActions: [], blockers: [VERIFY_EMAIL] }
  return { entry, allowedActions: [merchantStatus ? 'resubmit' : 'submit'], blockers: [] }
}

export function isOperatingMerchant(role: string | null, status: string | null) {
  return role === 'merchant' && status === 'active'
}

export function merchantCapabilities(status: string | null, banned = false, role: string | null = 'merchant') {
  if (banned || role === 'admin' || !status) return [] as string[]
  if (status === 'active') {
    if (!isOperatingMerchant(role, status)) {
      return ['application.read', 'history.read']
    }
    return [
      'application.read',
      'history.read',
      'operations.read',
      'catalog.write',
      'inventory.write',
      'orders.accept',
      'orders.existing.write',
      'marketing.write',
    ]
  }
  if (status === 'suspended') return ['application.read', 'history.read', 'orders.existing.write']
  return status === 'rejected'
    ? ['application.read', 'application.resubmit', 'history.read']
    : ['application.read', 'history.read']
}

export function selfMerchantCapabilities(status: string | null, banned: boolean, role: string | null, access: MerchantApplicationAccess) {
  return merchantCapabilities(status, banned, role)
    .filter(capability => capability !== 'application.resubmit' || access.allowedActions.includes('resubmit'))
}
