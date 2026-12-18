import type { ReactNode } from 'react'
import { CircleCheck } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import { EMPTY_PRODUCT_DETAILS, type ProductTemplateDefinition } from '../../../../types/catalog'
import RichTextHtml from '../../RichTextHtml'
import ProductSpecSections, { titlesFromTemplate } from '../../ProductSpecSections'
import { publicSeller } from '../publicSeller'
import ProductFulfillmentTrack from '../../ProductFulfillmentTrack'
import DesktopFaqSection from './DesktopFaqSection'

export type DesktopDetailTab = 'details' | 'usage' | 'faq' | 'reviews'

interface DesktopDetailContentProps {
  product: Product
  reviews: ReactNode
  related?: ReactNode
  template: ProductTemplateDefinition | null
  activeOffer?: NonNullable<Product['offers']>[number]
  tab: DesktopDetailTab
}

/**
 * Content branch of the desktop detail area. Tab state, scroll coordination and
 * the nav/tab indicator stay in ProductDetailDesktop; this component renders the
 * panel for the active tab only.
 */
export default function DesktopDetailContent({
  product,
  reviews,
  related,
  template,
  activeOffer,
  tab,
}: DesktopDetailContentProps) {
  return (
    <div className="pd-detail-body">
      {tab === 'details' && (
        <section
          id="pd-content-details"
          className="pd-content-section pd-tab-panel-enter"
          aria-label="商品详情"
          role="tabpanel"
          aria-labelledby="pd-tab-details"
          tabIndex={0}
        >
          <>
            {product.richDescription ? (
              <RichTextHtml html={product.richDescription} className="rich-text pd-rich-description" />
            ) : (
              <div className="pd-intro">
                <p>关于 {product.name}</p>
                <h2>商品介绍</h2>
                <div>
                  {product.description || '请在右侧选择套餐规格，交付与使用指引请参阅“使用说明”。'}
                </div>
              </div>
            )}
            {!!product.details?.highlights?.length && (
              <div className="pd-live-highlights">
                {product.details.highlights.map((text, i) => (
                  <span key={i}>
                    <CircleCheck size={18} />
                    {text}
                  </span>
                ))}
              </div>
            )}
            <div className="pd-specifications">
              <ProductSpecSections
                productAttributes={product.attributes}
                offerAttributes={activeOffer?.attributes}
                details={{
                  ...EMPTY_PRODUCT_DETAILS,
                  ...product.details,
                  usageInstructions: '',
                  purchaseNotes: '',
                  faq: [],
                }}
                assurance={product.assurance}
                productOrder={template?.ui.productOrder}
                offerOrder={template?.ui.offerOrder}
                titles={titlesFromTemplate(template)}
                enumLabels={template?.ui.enumLabels}
              />
            </div>
            {related}
          </>
        </section>
      )}

      {tab === 'usage' && (
        <section
          id="pd-content-usage"
          className="pd-content-section pd-tab-panel-enter"
          aria-label="使用说明"
          role="tabpanel"
          aria-labelledby="pd-tab-usage"
          tabIndex={0}
        >
          <div className="pd-text-panel">
            <h2>使用说明</h2>
            <ProductFulfillmentTrack offer={activeOffer} seller={publicSeller(product)} />
            <p>
              {product.details?.usageInstructions ||
                '兑换后请在订单详情中查看交付内容与使用指引。'}
            </p>
            {product.details?.purchaseNotes && (
              <>
                <h3>购买须知</h3>
                <p>{product.details.purchaseNotes}</p>
              </>
            )}
          </div>
        </section>
      )}

      {tab === 'faq' && (
        <section
          id="pd-content-faq"
          className="pd-content-section pd-tab-panel-enter"
          aria-label="常见问题"
          role="tabpanel"
          aria-labelledby="pd-tab-faq"
          tabIndex={0}
        >
          <DesktopFaqSection faq={product.details?.faq} offer={activeOffer} seller={publicSeller(product)} />
        </section>
      )}

      {tab === 'reviews' && (
        <section
          id="pd-content-reviews"
          className="pd-content-section pd-tab-panel-enter"
          aria-label="用户评价"
          role="tabpanel"
          aria-labelledby="pd-tab-reviews"
          tabIndex={0}
        >
          {reviews}
        </section>
      )}

    </div>
  )
}
