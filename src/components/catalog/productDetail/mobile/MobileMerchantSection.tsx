import { Link } from 'react-router-dom'
import { Headphones } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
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
  const shopHref = product.merchant ? `/shops/${product.merchant.id}` : undefined

  return (
    <>
      <section className="pm-card pm-merchant" aria-label="商家信息">
        <div className="pm-merchant-head">
          <div className="pm-merchant-avatar-wrap">
            {avatarUrl ? (
              <img src={avatarUrl} alt="" className="pm-merchant-avatar-img" />
            ) : (
              <div className="pm-merchant-avatar-fallback">
                <span>{initial}</span>
              </div>
            )}
          </div>
          <div className="pm-merchant-meta">
            <div className="pm-merchant-title-row">
              <h2>{merchantName}</h2>
            </div>
            <p className="pm-merchant-sub">{primaryTitle}</p>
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
