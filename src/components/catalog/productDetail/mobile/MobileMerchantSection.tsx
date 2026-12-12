import { Link } from 'react-router-dom'
import { Building2, Headphones, Star } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import { formatPositiveRate } from '../../../../domain/reviews'
import Logo from '../../../ui/Logo'
import MerchantPartnerMark from '../../../merchandising/MerchantPartnerMark'
import { usePartnerEntitlementActive } from '../../../../hooks/usePartnerEntitlementActive'
import { POLICY_NOTE, productAssurances } from '../productDetailContent'

type Offer = NonNullable<Product['offers']>[number]

interface MobileMerchantSectionProps {
  product: Product
  activeOffer?: Offer
  merchantName: string
  avatarUrl?: string | null
  initial: string
  primaryTitle: string
  onOpenSupport: () => void
}

/**
 * Mobile merchant card (`pm-merchant`) plus the service assurance card
 * (`pm-services`). Both are static presentation derived from product/merchant
 * data; only dialog intent is delegated upward.
 */
export default function MobileMerchantSection({
  product,
  activeOffer,
  merchantName,
  avatarUrl,
  initial,
  primaryTitle,
  onOpenSupport,
}: MobileMerchantSectionProps) {
  // Platform products have no shop.
  const isPlatformOwned = Boolean(product.merchandising?.platformOwned || !product.merchant)
  const partnerActive = usePartnerEntitlementActive(isPlatformOwned ? null : product.merchandising?.merchantPartner)
  const showPartnerMark = !isPlatformOwned && partnerActive
  const shopHref = product.merchant ? `/shops/${product.merchant.id}` : undefined

  return (
    <>
      <section className="pm-card pm-merchant" aria-label="商家信息">
        <div className="pm-merchant-head">
          <div className="pm-merchant-avatar-wrap">
            {isPlatformOwned ? (
              <div className="pm-merchant-avatar-fallback">
                <Logo className="w-7 h-7" />
              </div>
            ) : avatarUrl ? (
              <img src={avatarUrl} alt="" className="pm-merchant-avatar-img" />
            ) : (
              <div className="pm-merchant-avatar-fallback">
                <span>{initial}</span>
              </div>
            )}
          </div>
          <div className="pm-merchant-meta">
            <div className="pm-merchant-title-row flex flex-wrap items-center gap-1.5">
              <h2>{merchantName}</h2>
              {isPlatformOwned && (
                <span className="merch-badge" data-badge="platform_owned">
                  <Building2 className="merch-badge-icon" aria-hidden="true" />
                  <span className="merch-badge-text">平台自营</span>
                </span>
              )}
              {showPartnerMark && (
                <MerchantPartnerMark
                  merchantPartner={product.merchandising?.merchantPartner}
                  active={partnerActive}
                />
              )}
            </div>
            <p className="pm-merchant-sub">{primaryTitle}</p>
            {product.merchant?.reputation && product.merchant.reputation.ratingCount > 0 && (
              <p
                className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[var(--color-text-muted)] tabular-nums"
                data-testid="mobile-merchant-reputation"
              >
                <Star className="w-3 h-3 star-filled shrink-0" aria-hidden="true" />
                <strong className="text-[var(--color-text)]">{product.merchant.reputation.ratingAvg.toFixed(1)}</strong>
                {product.merchant.reputation.positiveRate != null && (
                  <span>· 好评率 {formatPositiveRate(product.merchant.reputation.positiveRate)}</span>
                )}
                <span>({product.merchant.reputation.ratingCount} 条评价)</span>
              </p>
            )}
          </div>
          {shopHref && (
            <Link to={shopHref} className="pm-merchant-shop-link" data-testid="mobile-shop-link">
              进入店铺
            </Link>
          )}
        </div>

        <div className="pm-merchant-actions">
          <button onClick={onOpenSupport}>
            <Headphones size={16} />
            联系客服
          </button>
        </div>
      </section>
      <section className="pm-card pm-services" aria-label="服务保障" data-testid="product-assurances">
        <h2>服务保障</h2>
        {productAssurances(activeOffer, product.details?.afterSalesInstructions).map(({ icon: Icon, title, note }) => (
          <div className="pm-service" key={title}>
            <span>
              <Icon size={24} />
            </span>
            <div>
              <h3>{title}</h3>
              <p>{note}</p>
            </div>
          </div>
        ))}
        <p className="pm-policy">{POLICY_NOTE}</p>
      </section>
    </>
  )
}
