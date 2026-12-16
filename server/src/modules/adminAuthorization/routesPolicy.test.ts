import { describe, expect, it } from 'vitest'
import { permissionForAdminRoute } from './routesPolicy.js'

const existing = [
  ['GET', '/api/admin/recharge/orders', 'payments.read'],
  ['GET', '/api/admin/recharge/refunds/fixture', 'payments.read'],
  ['POST', '/api/admin/recharge/refunds/fixture/review', 'payments.refunds.review'],
  ['POST', '/api/admin/recharge/orders/fixture/refunds', 'payments.refunds.review'],
  ['POST', '/api/admin/recharge/orders/fixture/reconcile/resolve', 'settings.manage'],
  ['POST', '/api/admin/recharge/sandbox/orders/fixture/confirm', 'settings.manage'],
  ['PATCH', '/api/admin/recharge/price-policies/fixture', 'settings.manage'],
  ['POST', '/api/admin/payments/events/fixture/retry', 'settings.manage'],
  ['POST', '/api/admin/payments/reconciliation-items/fixture/review', 'settings.manage'],
  ['POST', '/api/admin/payments/disputes/fixture/resolve', 'payments.disputes.resolve'],
  ['POST', '/api/admin/payments/recovery-cases/fixture/close', 'payments.disputes.resolve'],
  ['PUT', '/api/admin/integrations/payments/vmqfox/config', 'settings.manage'],
  ['POST', '/api/admin/integrations/payments/stripe/config/activate', 'settings.manage'],
  ['GET', '/api/admin/integrations/payments/vmqfox/maintenance', 'settings.manage'],
  ['POST', '/api/admin/portable-backups/export', 'backups.manage'],
  ['GET', '/api/admin/portable-backups/11111111-1111-4111-8111-111111111111/download', 'backups.manage'],
  ['POST', '/api/admin/portable-backups/import', 'backups.manage'],
  ['PUT', '/api/admin/merchants/1/commission', 'settings.manage'],
] as const
describe('existing administrator operation contracts', () => {
  it.each(existing)('%s %s preserves %s', (verb, route, grant) => {
    expect(permissionForAdminRoute(verb, route)).toBe(grant)
  })
  it('does not inherit a high-impact grant for a new route-registration placeholder', () => {
    for (const prefix of ['payments', 'recharge', 'portable-backups', 'merchants/1', 'integrations/payments/stripe/config']) {
      expect(permissionForAdminRoute('POST', '/api/admin/' + prefix + '/unclassified-new-action')).toBeNull()
    }
  })
})
