import type { ProductDetail } from '../../../../types/product'
import { POLICY_NOTE, productAssurances } from '../productDetailContent'
import ProductSupportButton, { type OpenSupport } from '../ProductSupportButton'
import PreSalesEntryTrigger from '../../../preSales/PreSalesEntryTrigger'
import { publicSeller } from '../publicSeller'

interface MobileMerchantSectionProps {
  product: ProductDetail
  activeOffer?: NonNullable<ProductDetail['offers']>[number]
  onOpenSupport: OpenSupport
}

export default function MobileMerchantSection({ product, activeOffer, onOpenSupport }: MobileMerchantSectionProps) {
  const assurances = productAssurances(activeOffer, product.details?.afterSalesInstructions, publicSeller(product))
  return (
    <section className="pm-card pm-services" aria-label="服务保障" data-testid="product-assurances">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>服务保障</h2>
        <div className="flex flex-wrap items-center gap-2">
          {product.merchant?.id != null && (
            <PreSalesEntryTrigger
              merchantId={product.merchant.id}
              product={{
                id: product.id,
                name: product.name,
                imageUrl: product.imageUrl ?? null,
                price: activeOffer?.price ?? product.price,
              }}
            />
          )}
          <ProductSupportButton onClick={onOpenSupport} />
        </div>
      </div>
      {assurances.map(({ icon: Icon, title, note }) => (
        <div className="pm-service" key={title}>
          <span><Icon size={24} aria-hidden="true" /></span>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h3>{title}</h3>
            <p>{note}</p>
          </div>
        </div>
      ))}
      <p className="pm-policy">{POLICY_NOTE}</p>
    </section>
  )
}
