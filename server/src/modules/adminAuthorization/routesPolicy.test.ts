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
  ['PUT', '/api/admin/integrations/payments/vmqfox/config', 'payments.providers.configure'],
  ['POST', '/api/admin/integrations/payments/stripe/config/activate', 'payments.providers.configure'],
  ['GET', '/api/admin/integrations/payments/vmqfox/maintenance', 'payments.providers.configure'],
  ['GET', '/api/admin/portable-backups/11111111-1111-4111-8111-111111111111', 'backups.status.read'],
  ['POST', '/api/admin/portable-backups/export', 'backups.archive.export'],
  ['GET', '/api/admin/portable-backups/11111111-1111-4111-8111-111111111111/download', 'backups.archive.export'],
  ['POST', '/api/admin/portable-backups/import', 'backups.restore'],
  ['PUT', '/api/admin/merchants/1/commission', 'settings.manage'],
  ['GET', '/api/admin/settlements?status=pending', 'settlements.read'],
  ['HEAD', '/api/admin/settlement-batches/42', 'settlements.read'],
  ['POST', '/api/admin/settlements/preview', 'settlements.preview'],
  ['POST', '/api/admin/settlements/batch-settle', 'settlements.execute'],
  ['GET', '/api/admin/merchant-recovery-cases', 'settlements.read'],
  ['POST', '/api/admin/merchant-recovery-cases/42/actions', 'settlements.execute'],
  ['GET', '/api/admin/exports', 'exports.create'],
  ['POST', '/api/admin/exports', 'exports.create'],
  ['POST', '/api/admin/exports/fixture/download', 'exports.create'],
  ['HEAD', '/api/admin/exports/fixture', 'exports.create'],
  ['GET', '/api/admin/wallet-integrity/runs', 'wallet.integrity.read'],
  ['POST', '/api/admin/wallet-integrity/issues/42/recheck', 'wallet.integrity.read'],
  ['POST', '/api/admin/wallet-integrity/expire-checkin', 'settings.manage'],
] as const
describe('existing administrator operation contracts', () => {
  it.each(existing)('%s %s preserves %s', (verb, route, grant) => {
    expect(permissionForAdminRoute(verb, route)).toBe(grant)
  })
  it.each([
    ['POST', '/api/admin/settlements/unclassified'],
    ['PUT', '/api/admin/settlement-batches/42'],
    ['GET', '/api/admin/settlements/unclassified'],
    ['GET', '/api/admin/merchant-recovery-cases/42/actions'],
    ['DELETE', '/api/admin/exports/fixture'],
    ['GET', '/api/admin/exports/fixture/unclassified'],
    ['POST', '/api/admin/wallet-integrity/issues/42/unclassified'],
    ['GET', '/api/admin/wallet-integrity/expire-checkin'],
    ['GET', '/api/admin/authorizations'],
    ['DELETE', '/api/admin/authorizations/42'],
  ])('requires an explicit contract for %s %s', (verb, route) => {
    expect(permissionForAdminRoute(verb, route)).toBeNull()
  })

  it('does not inherit a high-impact grant for a new route-registration placeholder', () => {
    for (const prefix of ['payments', 'recharge', 'portable-backups', 'merchants/1', 'integrations/payments/stripe/config', 'customer-service']) {
      expect(permissionForAdminRoute('POST', '/api/admin/' + prefix + '/unclassified-new-action')).toBeNull()
    }
  })

  it('maps customer-service and support-ticket read-cursor routes explicitly and denies unknown subpaths', () => {
    const allowed: ReadonlyArray<[string, string, string]> = [
      ['GET', '/api/admin/support-tickets', 'support.read'],
      ['POST', '/api/admin/support-tickets/MNTK20261219-ABC123/read', 'support.read'],
      ['POST', '/api/admin/support-tickets/MNTK20261219-ABC123/messages', 'support.handle'],
      ['GET', '/api/admin/customer-service/plans', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/plans/1', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/orders', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/orders/MNCS20261219-ABC123', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/entitlements', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/quota-ledger', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/merchants/1', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/rollout', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/circuit-states', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/observability', 'customer_service.read'],
      ['GET', '/api/admin/customer-service/observability?days=7', 'customer_service.read'],
      ['POST', '/api/admin/customer-service/plans', 'customer_service.manage'],
      ['PATCH', '/api/admin/customer-service/plans/1', 'customer_service.manage'],
      ['POST', '/api/admin/customer-service/plans/1/deactivate', 'customer_service.manage'],
      ['PUT', '/api/admin/customer-service/rollout', 'customer_service.manage'],
      ['PUT', '/api/admin/customer-service/merchants/1/pilot', 'customer_service.manage'],
      ['POST', '/api/admin/customer-service/circuit-states/platform/reset', 'customer_service.manage'],
      ['POST', '/api/admin/customer-service/orders/MNCS20261219-ABC123/refund-adjustment', 'customer_service.billing.adjust'],
      ['POST', '/api/admin/customer-service/orders/MNCS20261219-ABC123/outage-compensation', 'customer_service.billing.adjust'],
    ]
    for (const [verb, route, grant] of allowed) {
      expect(permissionForAdminRoute(verb, route), `${verb} ${route}`).toBe(grant)
    }
    const denied: ReadonlyArray<[string, string]> = [
      ['GET', '/api/admin/customer-service/unclassified'],
      ['POST', '/api/admin/customer-service/unclassified'],
      ['DELETE', '/api/admin/customer-service/plans/1'],
      ['PUT', '/api/admin/customer-service/orders/MNCS20261219-ABC123/refund-adjustment'],
      ['POST', '/api/admin/customer-service/observability'],
      ['DELETE', '/api/admin/customer-service/observability'],
    ]
    for (const [verb, route] of denied) {
      expect(permissionForAdminRoute(verb, route), `${verb} ${route}`).toBeNull()
    }
  })
})
