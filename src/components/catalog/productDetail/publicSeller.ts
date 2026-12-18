import type { ProductSummary } from '../../../types/product'

export type PublicSeller =
  | { kind: 'merchant'; id: number; name: string }
  | { kind: 'platform' }
  | { kind: 'unknown' }

/** Explicit merchant: null means platform unless contradicted. An omitted merchant stays unknown, regardless of display name. */
export function publicSeller({ merchant, merchandising }: Pick<ProductSummary, 'merchant' | 'merchandising'>): PublicSeller {
  const flag = merchandising?.platformOwned
  if (merchant === null && (flag === true || flag === undefined)) return { kind: 'platform' }
  if (merchant && (flag === false || flag === undefined) &&
      Number.isSafeInteger(merchant.id) && merchant.id > 0 &&
      typeof merchant.name === 'string' && merchant.name.trim()) {
    return { kind: 'merchant', id: merchant.id, name: merchant.name.trim() }
  }
  return { kind: 'unknown' }
}

export function ratingText(
  label: '店铺' | '商品',
  stats?: Pick<ProductSummary, 'ratingCount' | 'ratingAvg'> | null,
  compact = false,
): string | null {
  const { ratingAvg, ratingCount } = stats ?? {}
  if (ratingCount === 0 && ratingAvg === 0) return `暂无${label}评价`
  if (ratingCount == null || !Number.isSafeInteger(ratingCount) || ratingCount <= 0 ||
      ratingAvg == null || !Number.isFinite(ratingAvg) || ratingAvg < 1 || ratingAvg > 5) return null
  const count = ratingCount.toLocaleString('zh-CN') + ' 条评价'
  return `${label}评分 ${ratingAvg.toFixed(1)}${compact ? ' (' + count + ')' : '（' + count + '）'}`
}
