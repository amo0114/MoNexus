import { createHash } from 'node:crypto'
import { config } from '../../config/index.js'
import {
  bumpCacheVersion,
  bumpProductListVersionCoalesced,
  getCacheVersion,
  makeCacheKey,
} from '../cache.js'

type ProductListCacheParams = {
  query?: string
  categoryCode?: string
  category?: string
  cursor?: string
  page?: number
  pageSize?: number
  rankingRunId?: string | null
  audience?: 'guest' | 'member'
  merchantId?: number
  sort?: 'default' | 'sales' | 'price_asc' | 'price_desc' | 'rating_desc'
  sellerScope?: 'all' | 'platform' | 'partner' | 'merchant'
  inStock?: boolean
  instant?: boolean
  maxPrice?: number | null
}

type ProductPublicInvalidationScope = {
  detail?: boolean
  reviews?: boolean
  list?: boolean | 'coalesced'
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function hashParams(value: unknown) {
  return createHash('sha256').update(stableStringify(value)).digest('base64url').slice(0, 24)
}

function normalizeSearchQuery(query?: string) {
  const normalized = query?.trim().toLowerCase().normalize('NFKC')
  if (!normalized) return undefined
  return normalized
}

function normalizeCategory(category?: string) {
  const normalized = category?.trim()
  if (!normalized || normalized === '全部') return undefined
  return normalized
}

function normalizeCategoryCode(categoryCode?: string) {
  const normalized = categoryCode?.trim().toLowerCase()
  return normalized || undefined
}

/** 导出供测试：其输出直接参与缓存键哈希，audience 在输出里即等于进入键。 */
export function normalizeProductListParams(params: ProductListCacheParams) {
  const pageSize = Number(params.pageSize ?? 20)
  const query = normalizeSearchQuery(params.query)

  if (query && (query.length < 2 || query.length > 50)) {
    return null
  }

  const normalized: Record<string, unknown> = {
    status: 'active',
    audience: params.audience ?? 'guest',
    rankingRunId: params.rankingRunId ?? null,
    orderBy: params.rankingRunId
      ? ['snapshot.isHot:desc', 'snapshot.effectiveOrderCount:desc', 'id:desc']
      : ['id:desc'],
    pageSize,
  }

  if (query) normalized.q = query
  if (params.merchantId != null) normalized.merchantId = params.merchantId
  if (params.sort && params.sort !== 'default') normalized.orderBy = [`${params.sort}`, 'id']
  if (params.sort === 'rating_desc') normalized.ratingSortVersion = 1
  if (params.sellerScope && params.sellerScope !== 'all') normalized.sellerScope = params.sellerScope
  // The cached cursor is bound to inStock even though items are filtered after the cache.
  if (params.inStock) normalized.inStock = true
  if (params.instant) normalized.instant = true
  if (params.maxPrice != null) normalized.maxPrice = params.maxPrice

  const categoryCode = normalizeCategoryCode(params.categoryCode)
  if (categoryCode) {
    normalized.categoryCode = categoryCode
  } else {
    const category = normalizeCategory(params.category)
    if (category) normalized.category = category
  }

  if (params.cursor) {
    normalized.cursor = params.cursor
  } else {
    normalized.page = Number(params.page ?? 1)
  }

  return normalized
}

// Cache entries from older releases may carry review fields or legacy cursors.
const PUBLIC_PROJECTION_VERSION = 'public-availability-video-v7'
const projectionVersion = () => config.xboardAccounts.paidResetEnabled ? `${PUBLIC_PROJECTION_VERSION}-paid-reset` : PUBLIC_PROJECTION_VERSION

export async function buildProductListCacheKey(params: ProductListCacheParams) {
  const normalized = normalizeProductListParams(params)
  if (!normalized) return null

  const version = await getCacheVersion({ name: 'product-list' })
  if (version == null) return null
  return makeCacheKey('product-list', projectionVersion(), version, hashParams(normalized))
}

export async function buildProductDetailCacheKey(productId: number, audience: 'guest' | 'member' = 'guest') {
  const version = await getCacheVersion({ name: 'product-detail', productId })
  if (version == null) return null
  return makeCacheKey('product-detail', projectionVersion(), productId, version, audience)
}

export async function buildProductReviewsCacheKey(
  productId: number,
  page: number,
  pageSize: number,
  audience: 'guest' | 'member' = 'guest',
) {
  const version = await getCacheVersion({ name: 'product-reviews', productId })
  if (version == null) return null
  return makeCacheKey('product-reviews', productId, version, audience, 'p', page, 's', pageSize)
}

export async function invalidateProductPublicCache(
  productId: number,
  scopes: ProductPublicInvalidationScope
) {
  const tasks: Array<Promise<void>> = []

  if (scopes.detail) {
    tasks.push(bumpCacheVersion({ name: 'product-detail', productId }))
  }
  if (scopes.reviews) {
    tasks.push(bumpCacheVersion({ name: 'product-reviews', productId }))
  }
  if (scopes.list === 'coalesced') {
    tasks.push(bumpProductListVersionCoalesced())
  } else if (scopes.list) {
    tasks.push(bumpCacheVersion({ name: 'product-list' }))
  }

  await Promise.all(tasks)
}
