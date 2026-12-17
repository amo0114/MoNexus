import { useEffect, useRef, type MouseEvent } from 'react'
import type { RecommendationTracker } from '../../../lib/recommendationTracking'
import StoreProductCard from '../../store/StoreProductCard'
import type { ProductSummary } from '../../../types/product'
import { publicSeller, type PublicSeller } from './publicSeller'
import type { RecommendedProduct } from '../../../api/productRecommendations'
import type { ProductRecommendationsState } from '../../../hooks/useProductRecommendations'

const MAX_ITEMS = 6

interface Props {
  source: ProductSummary
  state: ProductRecommendationsState
  tracker?: RecommendationTracker
}

function sellerMatch(current: PublicSeller, candidate: PublicSeller): boolean | null {
  if (current.kind === 'unknown' || candidate.kind === 'unknown') return null
  return current.kind === 'merchant'
    ? candidate.kind === 'merchant' && current.id === candidate.id
    : candidate.kind === 'platform'
}

/** Cut a single boundary; never sort, re-query or fill gaps in a signed list. */
function groupRecommendations(source: ProductSummary, items: RecommendedProduct[]) {
  const current = publicSeller(source)
  const categoryId = source.category?.id
  const fallback = [{ title: null, items }]
  if (!categoryId || !Number.isSafeInteger(categoryId) || categoryId < 1 || current.kind === 'unknown') return fallback

  let sameCount = 0
  for (const [i, item] of items.entries()) {
    const same = sellerMatch(current, publicSeller(item))
    if (same === null || same !== item.recommendation?.sameSeller || item.category?.id !== categoryId) return fallback
    if (!same) continue
    if (i !== sameCount) return fallback
    sameCount++
  }

  return [
    { title: current.kind === 'merchant' ? '本店其他商品' : '更多平台自营商品', items: items.slice(0, sameCount) },
    { title: '同分类商品', items: items.slice(sameCount) },
  ].filter(group => group.items.length)
}

function sellerCard(source: ProductSummary, item: RecommendedProduct, grouped: boolean) {
  const seller = publicSeller(item)
  if (seller.kind === 'unknown') {
    // A contradictory projection must not reintroduce a platform / partner badge via the shared store card.
    const merchandising = item.merchandising && { ...item.merchandising, platformOwned: false, merchantPartner: null }
    return { product: { ...item, merchant: null, merchandising }, sellerLabel: '' }
  }
  const same = item.recommendation?.sameSeller === true && sellerMatch(publicSeller(source), seller)
  const sellerLabel = seller.kind === 'merchant'
    ? (same ? '同店' : seller.name)
    : (grouped && same ? '平台同类' : '平台自营')
  return { product: item, sellerLabel }
}

/**
 * Real related-products block shared by the desktop, tablet and mobile detail
 * layouts. Empty results and failures render nothing so the main detail and
 * redemption flow never depend on recommendations.
 */
export default function RelatedProductsSection({ source, state, tracker }: Props) {
  const root = useRef<HTMLElement>(null)
  const items = state.items.slice(0, MAX_ITEMS)
    .filter((item, index, list) => list.findIndex(other => other.id === item.id) === index)
  const groups = groupRecommendations(source, items)
  const grouped = !!groups[0]?.title
  useEffect(() => root.current ? tracker?.observe(root.current) : undefined, [tracker, state.items, grouped])
  const activate = (event: MouseEvent, id: number) => {
    if (event.type === 'auxclick' && event.button !== 1) return
    const link = (event.target as Element).closest('a')
    if (link?.getAttribute('href') === `/product/${id}`) tracker?.click(id)
  }

  if (state.status === 'loading') {
    return (
      <section
        aria-label="相关推荐"
        aria-busy="true"
        data-testid="related-products-loading"
        className="mt-6 pt-6 border-t border-[var(--color-border)]"
      >
        <div className="h-5 w-24 rounded bg-[var(--color-border)] animate-pulse" />
        <div className="mt-4 grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-3 gap-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-32 rounded-xl bg-[var(--color-border)] opacity-50 animate-pulse" />
          ))}
        </div>
      </section>
    )
  }
  if (state.status !== 'ready' || !items.length) return null

  const pair = groups.length === 2 && items.length === 2
  const heading = 'font-heading text-base sm:text-lg font-bold text-[var(--color-text)]'
  return (
    <section
      ref={root}
      aria-labelledby="related-products-title"
      data-testid="related-products"
      className="mt-6 pt-6 border-t border-[var(--color-border)]"
    >
      <h2 id="related-products-title" className={grouped ? 'sr-only' : heading}>相关推荐</h2>
      <div className={pair ? 'grid min-[360px]:grid-cols-2 gap-x-3 gap-y-6' : 'space-y-6'}>
        {groups.map(group => (
          <div key={group.title ?? 'fallback'} className="min-w-0">
            {group.title && <h3 className={heading}>{group.title}</h3>}
            <div className={pair ? 'mt-4' : 'mt-4 grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-3 gap-3'}>
              {group.items.map(item => (
                <div
                  key={item.id}
                  data-recommendation-id={item.id}
                  onClick={event => activate(event, item.id)}
                  onAuxClick={event => activate(event, item.id)}
                >
                  <StoreProductCard {...sellerCard(source, item, grouped)} href={`/product/${item.id}`} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
