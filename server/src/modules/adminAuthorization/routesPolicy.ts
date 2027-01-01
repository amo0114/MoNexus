import type { Request } from 'express'
import { HttpError } from '../../lib/httpError.js'
import { assertManagedAdminCapability, assertPermission, type AdminPermission } from './service.js'
import { isManagedAdminCapability, type ManagedAdminCapability } from './managedCapabilities.js'

const ID = '[^/]+'

// Existing grants remain unchanged. High-impact mutations must be declared here;
// being under a payment or backup prefix does not make a new handler authorized.
const financialMutations: ReadonlyArray<[string, RegExp, AdminPermission]> = [
  ['POST', /^recharge\/refunds\/[^/]+\/review$/, 'payments.refunds.review'],
  ['POST', /^recharge\/orders\/[^/]+\/refunds$/, 'payments.refunds.review'],
  ['POST', /^payments\/(?:disputes\/[^/]+\/resolve|recovery-cases\/[^/]+\/close)$/, 'payments.disputes.resolve'],
  ['POST', /^recharge\/orders\/[^/]+\/reconcile(?:\/resolve)?$/, 'settings.manage'],
  ['POST', /^recharge\/sandbox\/orders\/[^/]+\/confirm$/, 'settings.manage'],
  ['POST', /^recharge\/price-policies(?:\/[^/]+\/activate)?$/, 'settings.manage'],
  ['PATCH', /^recharge\/price-policies\/[^/]+$/, 'settings.manage'],
  ['POST', /^payments\/(?:events\/[^/]+\/retry|reconciliation-runs(?:\/[^/]+\/rerun)?|reconciliation-imports(?:\/preview)?|reconciliation-items\/[^/]+\/review)$/, 'settings.manage'],
]
const knownPaymentRead = new RegExp('^(?:recharge(?:-refunds|/orders(?:/' + ID + ')?|/refunds(?:/' + ID + ')?)|recharge/price-policies|payments/(?:events|reconciliation-runs|reconciliation-items|disputes))$')
const backupStatus = /^portable-backups\/[a-f0-9-]+$/i
const backupDownload = /^portable-backups\/[a-f0-9-]+\/download$/i

/** Every independently mounted MFA admin surface delegates here. Unknown routes deny. */
export function permissionForAdminRoute(
  method: string,
  originalUrl: string,
): AdminPermission | ManagedAdminCapability | 'admin' | null {
  const path = originalUrl.split('?')[0].replace(/\/$/, '')
  const read = method === 'GET' || method === 'HEAD'
  if (path === '/api/admin/capabilities') return 'admin'
  if (/^\/api\/(orders\/\d+\/(files?|delivery)|delivery-files\/)/.test(path))
    return 'orders.delivery.read'
  if (/^\/api\/uploads\/(delivery-file|image)$/.test(path)) return 'files.manage'
  if (path === '/api/uploads/product-video') return 'videos.manage'
  if (method === 'POST' && /^\/api\/media\/admin\/(legacy-grant|reconcile)$/.test(path)) return 'settings.manage'
  if (method === 'POST' && path === '/api/media/admin/defer-purge') return 'orders.resolve'
  if (!path.startsWith('/api/admin/')) return null
  const p = path.slice('/api/admin/'.length)
  if (/^authorizations(\/|$)/.test(p)) {
    return (read || method === 'PUT') && /^authorizations\/\d+$/.test(p) ? 'admin.permissions.manage' : null
  }
  if (/^users\/\d+\/(ban|unban|bans)(\/|$)/.test(p)) return 'users.ban'
  if (/^users\/\d+\/adjust$/.test(p)) return 'points.adjust'
  if (/^(point-logs|logs)(\/|$)/.test(p) || /^users\/\d+\/(point-sources|point-logs)(\/|$)/.test(p))
    return 'points.read'
  if (/^users\/\d+\/orders$/.test(p)) return 'orders.read'
  if (/^users\/\d+\/sessions\/[^/]+\/network$/.test(p)) return 'users.network.read'
  if (/^users\/\d+\/security-events\/\d+\/network$/.test(p)) return 'users.network.read'
  if (/^users\/\d+\/security-events$/.test(p)) return 'audit.details.read'
  if (/^users\/\d+\/audit$/.test(p)) return 'audit.read'
  if (/^users(\/|$)/.test(p)) return 'users.read'
  if (/^audit\/\d+$/.test(p)) return 'audit.details.read'
  if (p === 'audit') return 'audit.read'
  if (/^merchants\/\d+\/(approve|reject)$/.test(p)) return 'merchants.review'
  if (/^merchants\/\d+\/(suspend|restore)$/.test(p)) return 'merchants.suspend'
  if (/^merchants(\/|$)/.test(p)) {
    if (read) return 'merchants.read'
    return method === 'PUT' && /^merchants\/\d+\/(commission|agent-pilot)$/.test(p) ? 'settings.manage' : null
  }
  if (/^(recharge|recharge-refunds|payments)(\/|$)/.test(p)) {
    if (read) return knownPaymentRead.test(p) ? 'payments.read' : null
    return financialMutations.find(([verb, pattern]) => verb === method && pattern.test(p))?.[2] ?? null
  }
  if (p.startsWith('integrations/payments/')) {
    if (p === 'integrations/payments/vmqfox/maintenance') return read || method === 'PUT' ? 'payments.providers.configure' : null
    const adapter = /^integrations\/payments\/(stripe|paypal|wechat_pay|alipay|vmqfox)\/config(?:\/(test|activate|rollback|rewrap|enabled))?$/.exec(p)
    if (!adapter) return null
    return (adapter[2] ? method === 'POST' : read || method === 'PUT') ? 'payments.providers.configure' : null
  }
  if (/^products\/fulfillment-providers$/i.test(p)) return 'catalog.write'
  if (/^products\/\d+\/(offers\/\d+\/)?(inventory|capacity|faka-capacity)(\/|$)/.test(p))
    return 'inventory.manage'
  if (/^products\/(draft-assistant|draft-suggestions)$/.test(p)) return 'ai.manage'
  if (/^products\/\d+\/content-suggestions(\/|$)/.test(p)) return 'ai.manage'
  if (
    /^(products|product-categories|category-applications|assurances|assurance-applications|assurance-grants|source-descriptions|source-description|faka\/catalog|faka\/import)(\/|$)/.test(
      p,
    )
  )
    return read ? 'catalog.read' : 'catalog.write'
  if (/^product-videos(\/|$)/.test(p)) return read ? 'videos.read' : 'videos.manage'
  if (/^orders\/\d+$/.test(p)) return 'orders.delivery.read' // existing detail includes delivery secrets
  if (/^(orders|after-sales)(\/|$)/.test(p))
    return read
      ? 'orders.read'
      : /^after-sales\/\d+\/execute$/.test(p)
        ? 'orders.after_sales.execute'
        : 'orders.resolve'
  if (/^(faka\/tasks|fulfillment)(\/|$)/.test(p)) return read ? 'orders.read' : 'orders.resolve'
  if (/^delivery-files(\/|$)/.test(p)) return read ? 'orders.delivery.read' : 'files.manage'
  if (/^(settlements|settlement-batches|merchant-recovery-cases)(\/|$)/.test(p)) {
    if (read) return /^(?:settlements|settlement-batches(?:\/\d+)?|merchant-recovery-cases)$/.test(p) ? 'settlements.read' : null
    if (method !== 'POST') return null
    if (p === 'settlements/preview') return 'settlements.preview'
    return /^(?:settlements\/batch-settle|merchant-recovery-cases\/\d+\/actions)$/.test(p) ? 'settlements.execute' : null
  }
  if (/^announcements(\/|$)/.test(p)) return read ? 'announcements.read' : 'announcements.write'
  if (
    /^(promotions|campaigns|editorial|editorial-features|entitlements|merchant-entitlements|merchandising|placements|featured|promotion-campaigns|promotion-packages)(\/|$)/.test(
      p,
    )
  )
    return read ? 'marketing.read' : 'marketing.write'
  if (/^reviews(\/|$)/.test(p)) return read ? 'catalog.read' : 'catalog.write'
  // Exact exception BEFORE generic support-tickets write rule: read-only admins can advance their own read cursor.
  if (method === 'POST' && /^support-tickets\/[^/]+\/read$/.test(p)) return 'support.read'
  if (/^support-tickets(\/|$)/.test(p)) return read ? 'support.read' : 'support.handle'
  if (/^customer-service(\/|$)/.test(p)) {
    if (read) {
      return /^customer-service\/(?:plans(?:\/\d+)?|orders(?:\/[^/]+)?|entitlements(?:\/\d+)?|quota-ledger|merchants(?:\/\d+)?|rollout|circuit-states|observability)$/.test(p)
        ? 'customer_service.read'
        : null
    }
    if (method === 'POST' && /^customer-service\/orders\/[^/]+\/(?:refund-adjustment|outage-compensation)$/.test(p)) {
      return 'customer_service.billing.adjust'
    }
    if (
      (method === 'POST' && /^customer-service\/(?:plans(?:\/\d+\/(?:activate|deactivate))?|circuit-states\/[^/]+\/reset)$/.test(p))
      || ((method === 'PUT' || method === 'PATCH') && /^customer-service\/plans\/\d+$/.test(p))
      || (method === 'PUT' && /^customer-service\/(?:rollout|merchants\/\d+\/pilot)$/.test(p))
    ) {
      return 'customer_service.manage'
    }
    return null
  }
  if (/^exports(\/|$)/.test(p)) {
    const known = read ? /^exports(?:\/[^/]+)?$/.test(p) : method === 'POST' && /^exports(?:\/[^/]+\/download)?$/.test(p)
    return known ? 'exports.create' : null
  }
  if (/^wallet-integrity(\/|$)/.test(p)) {
    if (read) return /^wallet-integrity\/(?:runs|issues)$/.test(p) ? 'wallet.integrity.read' : null
    if (method !== 'POST') return null
    if (p === 'wallet-integrity/expire-checkin') return 'settings.manage'
    return /^wallet-integrity\/issues\/[^/]+\/recheck$/.test(p) ? 'wallet.integrity.read' : null
  }
  if (/^portable-backups(\/|$)/.test(p)) {
    if (read && backupStatus.test(p)) return 'backups.status.read'
    if ((read && backupDownload.test(p)) || (method === 'POST' && p === 'portable-backups/export'))
      return 'backups.archive.export'
    if (method === 'POST' && p === 'portable-backups/import') return 'backups.restore'
    return null
  }
  if (/^ai(\/|-|$)/.test(p)) return 'ai.manage'
  if (/^(config|system|storage|mail|integrations|value-policies|abuse)(\/|$)/.test(p)) return 'settings.manage'
  if (p === 'stats' || /^reports\//.test(p)) return 'catalog.read'
  return null
}
export async function authorizeAdminRoute(req: Request) {
  const permission = permissionForAdminRoute(req.method, req.originalUrl)
  if (!permission) throw new HttpError(403, 'PERMISSION_DENIED', '该管理入口尚未配置权限')
  if (isManagedAdminCapability(permission)) await assertManagedAdminCapability(req.user!.userId, permission)
  else if (permission !== 'admin') await assertPermission(req.user!.userId, permission)
  else {
    // Capabilities may be read by a legitimate operator without any grants.
    const { authorization } = await import('./service.js')
    if (!(await authorization(req.user!.userId)))
      throw new HttpError(403, 'PERMISSION_DENIED', '尚未配置管理员授权')
  }
}
