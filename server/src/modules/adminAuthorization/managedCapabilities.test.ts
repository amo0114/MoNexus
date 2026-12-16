import { describe, expect, it } from 'vitest'
import { hasManagedAdminCapability, managedAdminCapabilityProjection } from './managedCapabilities.js'
import type { AdminPermission } from './service.js'

describe('high-impact scope in compatibility mode', () => {
  const cases: Array<{ username: string; legacy: AdminPermission[]; allowed: string[] }> = [
    { username: 'buyer support', legacy: ['support.handle'], allowed: [] },
    { username: 'settlement viewer', legacy: ['settlements.read'], allowed: [] },
    { username: 'settlement operator', legacy: ['settlements.read', 'settlements.execute'], allowed: ['settlements.preview'] },
    { username: 'payment auditor', legacy: ['payments.read'], allowed: [] },
    { username: 'configuration operator', legacy: ['settings.manage'], allowed: ['payments.providers.configure'] },
    { username: 'backup operator', legacy: ['backups.manage'], allowed: ['backups.status.read', 'backups.archive.export', 'backups.restore'] },
  ]
  it.each(cases)('keeps existing access equivalent for $username', ({ legacy, allowed }) => {
    expect(managedAdminCapabilityProjection(legacy)).toEqual({ version: 1, mode: 'legacy-equivalent', assignable: false, allowed })
  })
  it('does not equate an unrelated role or a fine identifier with the existing grant', () => {
    expect(hasManagedAdminCapability(['payments.read'], 'payments.providers.configure')).toBe(false)
    expect(hasManagedAdminCapability(['settlements.read'], 'settlements.preview')).toBe(false)
    expect(hasManagedAdminCapability(['backups.manage'], 'payments.providers.configure')).toBe(false)
  })
})
