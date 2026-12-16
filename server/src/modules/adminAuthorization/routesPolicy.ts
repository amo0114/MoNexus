import type { Request } from 'express'
import { HttpError } from '../../lib/httpError.js'
import { assertPermission, type AdminPermission } from './service.js'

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
const backupRead = /^portable-backups\/[a-f0-9-]+(?:\/download)?$/i

/** Every independently mounted MFA admin surface delegates here. Unknown routes deny. */
export function permissionForAdminRoute(
  method: string,
  originalUrl: string,
): AdminPermission | 'admin' | null {
  const path = originalUrl.split('?')[0].replace(/\/$/, '')
  const read = method === 'GET' || method === 'HEAD'
  if (path === '/api/admin/capabilities') return 'admin'
  if (/^\/api\/(orders\/\d+\/(files?|delivery)|delivery-files\/)/.test(path))
    return 'orders.delivery.read'
  if (/^\/api\/uploads\/(delivery-file|image)$/.test(path)) return 'files.manage'
  if (path === '/api/uploads/product-video') return 'videos.manage'
  if (!path.startsWith('/api/admin/')) return null
  const p = path.slice('/api/admin/'.length)
  if (/^authorizations(\/|$)/.test(p)) return 'admin.permissions.manage'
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
    if (p === 'integrations/payments/vmqfox/maintenance') return read || method === 'PUT' ? 'settings.manage' : null
    const adapter = /^integrations\/payments\/(stripe|paypal|wechat_pay|alipay|vmqfox)\/config(?:\/(test|activate|rollback|rewrap|enabled))?$/.exec(p)
    if (!adapter) return null
    return (adapter[2] ? method === 'POST' : read || method === 'PUT') ? 'settings.manage' : null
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
  if (/^(settlements|settlement-batches|merchant-recovery-cases)(\/|$)/.test(p))
    return read ? 'settlements.read' : 'settlements.execute'
  if (/^announcements(\/|$)/.test(p)) return read ? 'announcements.read' : 'announcements.write'
  if (
    /^(promotions|campaigns|editorial|editorial-features|entitlements|merchant-entitlements|merchandising|placements|featured|promotion-campaigns|promotion-packages)(\/|$)/.test(
      p,
    )
  )
    return read ? 'marketing.read' : 'marketing.write'
  if (/^reviews(\/|$)/.test(p)) return read ? 'catalog.read' : 'catalog.write'
  if (/^support-tickets(\/|$)/.test(p)) return read ? 'support.read' : 'support.handle'
  if (/^exports(\/|$)/.test(p)) return 'exports.create'
  if (p === 'wallet-integrity/expire-checkin' && !read) return 'settings.manage'
  if (/^wallet-integrity(\/|$)/.test(p)) return 'wallet.integrity.read'
  if (/^portable-backups(\/|$)/.test(p)) {
    const known = read ? backupRead.test(p) : method === 'POST' && /^portable-backups\/(export|import)$/.test(p)
    return known ? 'backups.manage' : null
  }
  if (/^ai(\/|-|$)/.test(p)) return 'ai.manage'
  if (/^(config|system|storage|mail|integrations|value-policies|abuse)(\/|$)/.test(p)) return 'settings.manage'
  if (p === 'stats' || /^reports\//.test(p)) return 'catalog.read'
  return null
}
export async function authorizeAdminRoute(req: Request) {
  const permission = permissionForAdminRoute(req.method, req.originalUrl)
  if (!permission) throw new HttpError(403, 'PERMISSION_DENIED', '该管理入口尚未配置权限')
  if (permission !== 'admin') await assertPermission(req.user!.userId, permission)
  else {
    // Capabilities may be read by a legitimate operator without any grants.
    const { authorization } = await import('./service.js')
    if (!(await authorization(req.user!.userId)))
      throw new HttpError(403, 'PERMISSION_DENIED', '尚未配置管理员授权')
  }
}
