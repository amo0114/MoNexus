import api from './client'
import type { ProductSummary } from '../types/product'
export { loadStoreCandidates } from './storeCandidates'

export type StoreSellerScope = 'all' | 'platform' | 'partner' | 'merchant'

export interface StoreProductQuery {
  pageSize: number
  cursor?: string
  q?: string
  categoryCode?: string
  category?: string
  sort?: 'sales' | 'price_asc' | 'price_desc' | 'rating_desc'
  sellerScope?: Exclude<StoreSellerScope, 'all'>
  inStock?: boolean
  instant?: boolean
  /** The server applies the caller's own balance; no points value is sent. */
  affordable?: boolean
}

interface ProductListResponse {
  items: ProductSummary[]
  nextCursor: string | null
  hasMore: boolean
}

export async function listStoreProducts(params: StoreProductQuery, signal?: AbortSignal): Promise<ProductListResponse> {
  const { data } = await api.get<ProductListResponse>('/products', { params, signal })
  return data
}

export async function isStoreProductUnavailable(id: number, signal: AbortSignal): Promise<boolean> {
  const { data } = await api.get<{ items: { id: number }[] }>('/products/summaries', {
    params: { ids: String(id) }, signal,
  })
  // Only an explicit empty result invalidates the cached card.
  return Array.isArray(data.items) && data.items.length === 0
}
