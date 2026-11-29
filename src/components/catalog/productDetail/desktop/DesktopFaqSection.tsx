import { Headphones, ListOrdered } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import ProductFaqAccordion from '../../ProductFaqAccordion'
import { productFlowSteps, resolveDisplayFaqs, type FaqItem } from '../productDetailContent'

interface DesktopFaqSectionProps {
  faq?: FaqItem[] | null
  offer?: NonNullable<Product['offers']>[number]
  onOpenSupport: () => void
}

/**
 * FAQ tab content: order flow card, QA accordions and the support contact
 * card. The accordion itself stays in ProductFaqAccordion; this section only
 * owns the FAQ hub composition.
 */
export default function DesktopFaqSection({ faq, offer, onOpenSupport }: DesktopFaqSectionProps) {
  const { items, source } = resolveDisplayFaqs(faq, offer)
  return (
    <div className="pd-faq-hub" id="product-section-faq">
      <div className="pd-faq-hub-header">
        <div>
          <h2>常见问题</h2>
          {source === 'platform' && <p className="pd-faq-hub-subtitle">以下为平台交易规则</p>}
        </div>
      </div>

      <div className="pd-faq-hub-grid">
        <div className="pd-faq-pipeline-card">
          <div className="pd-pipeline-title">
            <ListOrdered size={15} />
            <span>交易流程</span>
          </div>
          <div className="pd-pipeline-stepper">
            {productFlowSteps(offer).map((step, i) => (
              <div className="pd-pipeline-step" key={step.title}>
                <div className="pd-step-marker">{i + 1}</div>
                <div className="pd-step-content">
                  <strong>{step.title}</strong>
                  <p>{step.note}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="pd-faq-accordion-column">
          <div className="pd-faq-list">
            {items.map((item, i) => (
              <ProductFaqAccordion
                key={i}
                question={item.question}
                answer={item.answer}
                defaultOpen={i === 0}
                prefix={<span className="pd-faq-num">0{i + 1}</span>}
                className="pd-faq-acc"
              />
            ))}
          </div>
        </div>
      </div>

      <div className="pd-faq-contact-card">
        <div className="pd-faq-contact-info">
          <div className="pd-faq-contact-icon">
            <Headphones size={22} />
          </div>
          <div>
            <div className="pd-faq-contact-title">仍有关于本商品的其他疑问？</div>
            <div className="pd-faq-contact-desc">
              售前咨询、交付核验及争议处理，如有关于本商品的问题，请联系商家客服。
            </div>
          </div>
        </div>
        <button type="button" className="pd-faq-contact-btn" onClick={onOpenSupport}>
          <Headphones size={15} />
          联系在线客服
        </button>
      </div>
    </div>
  )
}
