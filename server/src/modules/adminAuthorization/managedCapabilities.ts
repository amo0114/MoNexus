import type { AdminPermission } from './service.js'

/**
 * Independent operation identifiers; they are not assignable grant codes.
 * Version 1 is compatibility-only: each existing operation is allowed by
 * exactly the same legacy permission as before. Never infer an inheritance
 * relationship between the fine capabilities.
 */
export const MANAGED_ADMIN_CAPABILITIES = {
  'settlements.preview': 'settlements.execute',
  'payments.providers.configure': 'settings.manage',
  'backups.status.read': 'backups.manage',
  'backups.archive.export': 'backups.manage',
  'backups.restore': 'backups.manage',
} as const satisfies Record<string, AdminPermission>

export type ManagedAdminCapability = keyof typeof MANAGED_ADMIN_CAPABILITIES
const capabilities = Object.keys(MANAGED_ADMIN_CAPABILITIES) as ManagedAdminCapability[]

export function isManagedAdminCapability(value: string): value is ManagedAdminCapability {
  return Object.hasOwn(MANAGED_ADMIN_CAPABILITIES, value)
}

export function hasManagedAdminCapability(grants: readonly AdminPermission[], capability: ManagedAdminCapability) {
  return isManagedAdminCapability(capability) && grants.includes(MANAGED_ADMIN_CAPABILITIES[capability])
}

export function managedAdminCapabilityProjection(grants: readonly AdminPermission[]) {
  return {
    version: 1,
    mode: 'legacy-equivalent',
    assignable: false,
    allowed: capabilities.filter(capability => hasManagedAdminCapability(grants, capability)),
  } as const
}
