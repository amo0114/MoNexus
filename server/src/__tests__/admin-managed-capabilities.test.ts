import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { api, authHeader, createTestUser, loginAs } from './helpers.js'
import { prisma } from '../lib/prisma.js'
import { PERMISSIONS, type AdminPermission } from '../modules/adminAuthorization/service.js'
import { MANAGED_ADMIN_CAPABILITIES } from '../modules/adminAuthorization/managedCapabilities.js'

async function operator(name: string, permissions: AdminPermission[]) {
  const { user } = await createTestUser(name + '@monexus-smoke.invalid', 'Test-Only-Admin-123', 'admin')
  await prisma.adminAuthorization.update({ where: { userId: user.id }, data: { tier: 'operator' } })
  if (permissions.length) await prisma.adminPermissionGrant.createMany({
    data: permissions.map(permissionCode => ({ userId: user.id, permissionCode, grantedBy: user.id, reason: '仅限隔离岗位验收' })),
  })
  return authHeader((await loginAs(user.email, 'Test-Only-Admin-123')).accessToken)
}

describe('managed admin capability contract', () => {
  it('reports legacy-equivalent roles and preserves the difference between seeing settlement lists and previewing them', async () => {
    const reader = await operator('read-settlements', ['settlements.read'])
    const actor = await operator('execute-settlements', ['settlements.read', 'settlements.execute'])
    const unknown = await operator('no-admin-grants', [])
    const body = { settlementIds: [1] } // normal stale/empty selection in this isolated database
    const expected = await api.get('/api/admin/capabilities').set(actor).expect(200)
    expect(expected.headers['cache-control']).toContain('no-store')
    expect([...expected.body.permissions].sort()).toEqual(['settlements.execute', 'settlements.read'])
    expect(expected.body.managedCapabilities)
      .toEqual({ version: 1, mode: 'legacy-equivalent', assignable: false, allowed: ['settlements.preview'] })
    await api.get('/api/admin/settlements').set(reader).expect(200)
    await api.post('/api/admin/settlements/preview').set(reader).send(body).expect(403)
    await api.post('/api/admin/settlements/preview').set(unknown).send(body).expect(403)
    await api.post('/api/admin/settlements/preview').set(actor).send(body).expect(200)
    expect(await prisma.settlementBatch.count()).toBe(0)
    expect(await prisma.adminPermissionGrant.count()).toBe(3)
  })

  it('keeps payment providers and backup status scoped to their previously authorized operators without doing writes', async () => {
    const settings = await operator('configuration-operator', ['settings.manage'])
    const audit = await operator('payment-auditor', ['payments.read'])
    const backup = await operator('backup-operator', ['backups.manage'])
    const cap = (header: Record<string, string>) => api.get('/api/admin/capabilities').set(header).expect(200)
    expect((await cap(settings)).body.managedCapabilities.allowed).toEqual(['payments.providers.configure'])
    expect((await cap(audit)).body.managedCapabilities.allowed).toEqual([])
    expect((await cap(backup)).body.managedCapabilities.allowed)
      .toEqual(['backups.status.read', 'backups.archive.export', 'backups.restore'])
    await api.get('/api/admin/integrations/payments/paypal/config').set(audit).expect(403)
    await api.get('/api/admin/integrations/payments/paypal/config').set(settings).expect(200)
    const existingStatusLink = '/api/admin/portable-backups/' + randomUUID()
    await api.get(existingStatusLink).set(settings).expect(403)
    // Authorized lookup for a missing own job receives normal NOT_FOUND.
    await api.get(existingStatusLink).set(backup).expect(404)
    expect(Object.keys(MANAGED_ADMIN_CAPABILITIES).every(id => !(PERMISSIONS as readonly string[]).includes(id))).toBe(true)
    expect(await prisma.adminPermissionGrant.count()).toBe(3)
  })
})
