import { Prisma } from '@prisma/client'
import { httpFulfillmentConfigKey } from '../../lib/httpFulfillment.js'
import { prisma } from '../../lib/prisma.js'
import type { PublicProductAccessRow } from '../../lib/productCatalog/visibility.js'
import type { HttpFulfillmentState } from '../fulfillment/http/runtime.js'
import type { PublicVideoSource } from '../productVideos/service.js'

type LiveProduct = PublicProductAccessRow & { id: number; contentVersion: number; promoVideoAsset?: PublicVideoSource | null }
export type HttpDependencies = Record<string, HttpFulfillmentState | null>
export type PublicProductDependencies = { contentVersion: number; http: HttpDependencies }

const liveSelect = {
  id: true, status: true, archivedAt: true, visibility: true, merchantId: true, contentVersion: true,
  publicContentRevision: true,
  merchant: { select: { status: true } },
  category: { select: { guestVisibility: true } },
  guestEligibility: { select: { decision: true, reviewedRevision: true } },
} as const
const videoSelect = { id: true, status: true, moderation: true, durationMs: true, width: true, height: true, hasAudio: true } as const

async function liveProducts(ids: number[], includeVideo: boolean): Promise<LiveProduct[]> {
  if (!includeVideo) return prisma.product.findMany({ where: { id: { in: ids } }, select: liveSelect })
  const product = await prisma.product.findUnique({
    where: { id: ids[0] }, select: { ...liveSelect, promoVideoAsset: { select: videoSelect } },
  })
  return product ? [product] : []
}

export async function readLivePublicState(ids: number[], dependencyIds: string[], includeVideo = false): Promise<{
  products: LiveProduct[]
  http: HttpDependencies | undefined
}> {
  const keys = [...new Set(dependencyIds)].map(httpFulfillmentConfigKey)
  if (keys.length === 0) return { products: await liveProducts(ids, includeVideo), http: {} }

  // One statement uses the same visibility facts and reads each integration
  // once. The immutable revision id is sufficient to detect policy changes.
  const video = includeVideo ? Prisma.sql`
    , CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', v.id, 'status', v.status, 'moderation', v.moderation,
      'durationMs', v."durationMs", 'width', v.width, 'height', v.height, 'hasAudio', v."hasAudio"
    ) END AS "promoVideoAsset"` : Prisma.empty
  const videoJoin = includeVideo
    ? Prisma.sql`LEFT JOIN "ProductVideoAsset" v ON v.id = p."promoVideoAssetId"` : Prisma.empty
  type JsonProduct = Omit<LiveProduct, 'archivedAt'> & { archivedAt: string | null }
  try {
    const [row] = await prisma.$queryRaw<Array<{ products: JsonProduct[]; states: Record<string, HttpFulfillmentState> }>>`
      WITH integration_state AS (
        SELECT "key", "enabled", "activeRevisionId" FROM "IntegrationConfig" WHERE "key" = ANY(${keys}::text[])
      ), product_state AS (
        SELECT p.id, p.status, p."archivedAt", p.visibility, p."merchantId", p."contentVersion", p."publicContentRevision",
          CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object('status', m.status) END AS merchant,
          CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('guestVisibility', c."guestVisibility") END AS category,
          CASE WHEN e."productId" IS NULL THEN NULL ELSE jsonb_build_object(
            'decision', e.decision, 'reviewedRevision', e."reviewedRevision"
          ) END AS "guestEligibility"
          ${video}
        FROM "Product" p
        LEFT JOIN "Merchant" m ON m.id = p."merchantId"
        LEFT JOIN "ProductCategory" c ON c.id = p."categoryId"
        LEFT JOIN "ProductGuestEligibility" e ON e."productId" = p.id
        ${videoJoin}
        WHERE p.id = ANY(${ids}::int[])
      )
      SELECT COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM product_state p), '[]'::jsonb) AS products,
        COALESCE((SELECT jsonb_object_agg("key", jsonb_build_object(
          'enabled', "enabled", 'activeRevisionId', "activeRevisionId"
        )) FROM integration_state), '{}'::jsonb) AS states`
    return {
      products: row.products.map(product => ({ ...product, archivedAt: product.archivedAt ? new Date(product.archivedAt) : null })),
      http: Object.fromEntries(dependencyIds.map(id => [id, row.states[httpFulfillmentConfigKey(id)] ?? null])),
    }
  } catch {
    return { products: await liveProducts(ids, includeVideo), http: undefined }
  }
}

export function publicDependenciesChanged(
  cached: PublicProductDependencies | undefined, live: LiveProduct, http: HttpDependencies | undefined,
) {
  return !cached || live.contentVersion !== cached.contentVersion || Object.entries(cached.http).some(([id, previous]) => {
    if (!http) return true
    const current = http[id] ?? null
    return current?.enabled !== previous?.enabled || current?.activeRevisionId !== previous?.activeRevisionId
  })
}
