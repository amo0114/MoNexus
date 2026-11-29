import type { ReactNode } from 'react'
import { Headphones } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import { EMPTY_PRODUCT_DETAILS, type ProductTemplateDefinition } from '../../../../types/catalog'
import StarRating from '../../../ui/StarRating'
import RichTextHtml from '../../RichTextHtml'
import ProductSpecSections, { titlesFromTemplate } from '../../ProductSpecSections'
import ProductFaqAccordion from '../../ProductFaqAccordion'
import ProductFulfillmentTrack from '../../ProductFulfillmentTrack'
import { resolveDisplayFaqs } from '../productDetailContent'

export type MobileSection = 'details' | 'usage' | 'faq' | 'reviews'

interface MobileDetailContentProps {
  section: MobileSection
  product: Product
  reviews: ReactNode
  related?: ReactNode
  template: ProductTemplateDefinition | null
  activeOffer?: NonNullable<Product['offers']>[number]
  onOpenSupport: () => void
}

/**
 * Body of the active mobile tab panel (details / usage / faq / reviews).
 *
 * Tab state, slide direction and touch handlers stay in the parent, which owns
 * the animated panel wrapper. This component renders only the selected
 * section's markup, so it never restarts the tab transition by itself.
 */
export default function MobileDetailContent({
  section,
  product,
  reviews,
  related,
  template,
  activeOffer,
  onOpenSupport,
}: MobileDetailContentProps) {
  if (section === 'details') {
    return (
      <section className="pm-section" aria-label="商品详情">
        {product.richDescription ? (
          <RichTextHtml html={product.richDescription} className="rich-text pm-rich-description" />
        ) : (
          <>
            <p className="pm-eyebrow">关于 {product.name}</p>
            <h2>商品介绍</h2>
            <p className="pm-intro-copy">{product.description || '请查看商品套餐与交付说明。'}</p>
          </>
        )}
        <ProductSpecSections
          productAttributes={product.attributes}
          offerAttributes={activeOffer?.attributes}
          details={{
            ...EMPTY_PRODUCT_DETAILS,
            ...product.details,
            usageInstructions: '',
            purchaseNotes: '',
            faq: [],
            afterSalesInstructions: '',
          }}
          assurance={product.assurance}
          productOrder={template?.ui.productOrder}
          offerOrder={template?.ui.offerOrder}
          titles={titlesFromTemplate(template)}
          enumLabels={template?.ui.enumLabels}
        />
        {related}
      </section>
    )
  }

  if (section === 'usage') {
    return (
      <section className="pm-section" aria-label="使用说明">
        <h2>使用流程</h2>
        <ProductFulfillmentTrack offer={activeOffer} />
        <p className="pm-prose">
          {product.details?.usageInstructions || '兑换后请在订单详情中查看交付内容与使用指引。'}
        </p>
        {product.details?.purchaseNotes && (
          <div className="pm-notes">
            <h3>购买须知</h3>
            <p className="pm-prose">{product.details.purchaseNotes}</p>
          </div>
        )}
      </section>
    )
  }

  if (section === 'faq') {
    const faqs = resolveDisplayFaqs(product.details?.faq, activeOffer)
    return (
      <section className="pm-section" aria-label="常见问题">
        <h2>常见问题</h2>
        {faqs.source === 'platform' && <p className="pm-muted">以下为平台交易规则</p>}
        <div className="pm-faq-list">
          {faqs.items.map((item, i) => (
            <ProductFaqAccordion
              key={i}
              question={item.question}
              answer={item.answer}
              defaultOpen={i === 0}
              prefix={<span className="pm-faq-num">{i + 1}</span>}
              className="pm-faq-acc"
            />
          ))}
        </div>
        <button className="pm-help" onClick={onOpenSupport}>
          <Headphones size={16} />
          还有疑问？联系客服
        </button>
      </section>
    )
  }

  return (
    <section className="pm-section pm-reviews" aria-label="用户评价">
      <div className="pm-review-summary">
        <div>
          <strong>{product.ratingCount ? (product.ratingAvg ?? 0).toFixed(1) : '—'}</strong>
          <span> / 5</span>
          <StarRating value={product.ratingAvg ?? 0} />
        </div>
        <p>
          {(product.ratingCount ?? 0).toLocaleString()} 条用户评价
          <br />
          <span>来自用户的使用反馈</span>
        </p>
      </div>
      {reviews}
    </section>
  )
}
