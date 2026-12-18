import { Building2, ChevronRight, Star } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { ProductDetail } from '../../../types/product'
import { usePartnerEntitlementActive } from '../../../hooks/usePartnerEntitlementActive'
import MerchantPartnerMark from '../../merchandising/MerchantPartnerMark'
import { publicSeller, ratingText } from './publicSeller'

interface Props {
  product: ProductDetail
  layout: 'desktop' | 'tablet' | 'mobile'
}

export default function ProductSellerByline({ product, layout }: Props) {
  const seller = publicSeller(product)
  const partner = seller.kind === 'merchant' ? product.merchandising?.merchantPartner : null
  const partnerActive = usePartnerEntitlementActive(partner)
  if (seller.kind === 'unknown') return null
  if (seller.kind === 'platform') {
    return (
      <section aria-label="商家信息" className="my-2">
        <span className="merch-badge" data-badge="platform_owned">
          <Building2 className="merch-badge-icon" aria-hidden="true" />
          <span className="merch-badge-text">平台自营</span>
        </span>
      </section>
    )
  }

  const reputation = product.merchant?.reputation
  const rating = ratingText('店铺', reputation)
  return (
    <section aria-label="商家信息" className="my-2 grid min-w-0 grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-2.5 [overflow-wrap:anywhere]">
      <span aria-hidden="true" className="row-span-2 flex size-[36px] max-[359px]:row-span-1 items-center justify-center rounded-xl bg-[var(--color-primary-tint)] text-base font-bold text-[var(--color-primary)]">
        {Array.from(seller.name)[0]}
      </span>
      <div className={`col-start-2 row-start-1 flex min-w-0 flex-wrap items-center gap-x-1.5 ${rating ? '' : 'row-span-2 max-[359px]:row-span-1'}`}>
        <bdi title={seller.name} className="line-clamp-2 min-w-0 text-sm font-semibold text-[var(--color-text)]">{seller.name}</bdi>
        {partnerActive && <MerchantPartnerMark merchantPartner={partner} active={partnerActive} />}
      </div>
      {rating && (
        <div
          data-testid={`${layout}-merchant-reputation`}
          className="col-start-2 row-start-2 flex items-center gap-1 text-xs tabular-nums text-[var(--color-text-muted)] max-[359px]:col-span-3"
        >
          {!!reputation?.ratingCount && <Star aria-hidden="true" size={13} className="shrink-0 fill-current text-[var(--color-warning)]" />}
          <span>{rating}</span>
        </div>
      )}
      <Link
        to={`/shops/${seller.id}`}
        data-testid={`${layout}-shop-link`}
        aria-label={`进入店铺：${seller.name}`}
        className="col-start-3 row-span-2 row-start-1 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl px-1 text-sm font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-tint)] max-[359px]:row-span-1"
      >
        进店<ChevronRight size={15} aria-hidden="true" />
      </Link>
    </section>
  )
}
