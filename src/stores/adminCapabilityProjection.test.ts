import { describe, expect, it } from 'vitest'
import { canAdminCapability } from './adminCapabilities'
import { fx } from '../test/governanceFixtures'
import type { GVCapabilities } from '../types/governance'

const operator = fx.capabilitiesOperator()
const legacy = (permissions: GVCapabilities['permissions']): GVCapabilities => ({ ...operator, permissions })
const projection = (allowed: NonNullable<GVCapabilities['managedCapabilities']>['allowed']) => ({
  version: 1, mode: 'legacy-equivalent', assignable: false, allowed,
} as const)

describe('fine management action compatibility and defaults', () => {
  it('uses exact legacy equivalence for a known backend with the older response', () => {
    expect(canAdminCapability(legacy(['settlements.read']), 'settlements.read')).toBe(true)
    expect(canAdminCapability(legacy(['settlements.read']), 'settlements.preview')).toBe(false)
    expect(canAdminCapability(legacy(['settlements.execute']), 'settlements.preview')).toBe(true)
    expect(canAdminCapability(legacy(['settings.manage']), 'payments.providers.configure')).toBe(true)
    expect(canAdminCapability(legacy(['settings.manage']), 'backups.restore')).toBe(false)
    expect(canAdminCapability(legacy(['backups.manage']), 'backups.restore')).toBe(true)
  })
  it('checks each live action and does not treat it as a grant command', () => {
    const snapshot = { ...legacy(['backups.manage']), managedCapabilities: projection(['backups.status.read']) }
    expect(canAdminCapability(snapshot, 'backups.status.read')).toBe(true)
    expect(canAdminCapability(snapshot, 'backups.archive.export')).toBe(false)
    expect(canAdminCapability(snapshot, 'backups.restore')).toBe(false)
    expect(canAdminCapability({ ...snapshot, permissions: [] }, 'backups.status.read')).toBe(false)
  })
  it('defaults to deny for privilege details without a valid live or legacy contract', () => {
    expect(canAdminCapability(null, 'backups.restore')).toBe(false)
    const snapshot = { ...legacy(['backups.manage']), managedCapabilities: { version: 2, allowed: ['backups.restore'] } }
    expect(canAdminCapability(snapshot as unknown as GVCapabilities, 'backups.restore')).toBe(false)
    const malformed = { ...legacy(['backups.manage']), managedCapabilities: {
      ...projection([]), allowed: ['backups.restore', ['backups.status.read']],
    } }
    expect(canAdminCapability(malformed as unknown as GVCapabilities, 'backups.restore')).toBe(false)
    const unknownVersion = { ...legacy(['backups.manage']), contractVersion: 'unknown' }
    expect(canAdminCapability(unknownVersion as unknown as GVCapabilities, 'backups.restore')).toBe(false)
    const pending = { ...legacy(['backups.manage']), managedCapabilities: null } as unknown as GVCapabilities
    expect(canAdminCapability(pending, 'backups.restore')).toBe(false)
  })
})
