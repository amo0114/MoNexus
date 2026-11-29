import type { Prisma } from '@prisma/client'
import { HTTP_CONFIG_PREFIX, HTTP_PROVIDER_PREFIX, HTTP_SLUG_PATTERN } from '../../lib/httpFulfillment.js'
import { prisma } from '../../lib/prisma.js'
import { listFulfillmentProviders } from '../fulfillment/registry.js'

/** Read-only operator queue; uncertain external work never implies permission to refund. */
export async function fulfillmentReviewWhere(): Promise<Prisma.OrderWhereInput> {
  const providers = listFulfillmentProviders()
  const httpConfigs = await prisma.integrationConfig.findMany({
    where: { key: { startsWith: HTTP_CONFIG_PREFIX } }, select: { key: true },
  })
  const dynamic = httpConfigs.map(({ key }) => key.slice(HTTP_CONFIG_PREFIX.length))
    .filter(slug => HTTP_SLUG_PATTERN.test(slug))
    .map(slug => HTTP_PROVIDER_PREFIX + slug)
  return {
  status: { in: ['pending', 'processing'] },
  OR: [
    { cancelRequestedAt: { not: null } },
    { fulfillmentJob: { OR: [{ status: 'needs_reconcile' }, { lastError: 'CONFIG_UNAVAILABLE' }] } },
    ...providers.flatMap(provider => provider.operatorReviewWhere ? [provider.operatorReviewWhere] : []),
    { externalFulfillmentProvider: { not: null, notIn: [...providers.map(provider => provider.id), ...dynamic] } },
    { status: 'processing', provisionTask: { attempts: { gt: 0 }, status: { not: 'succeeded' } } },
  ],
  }
}
