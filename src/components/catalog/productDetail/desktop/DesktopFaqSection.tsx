import type { PublicSeller } from '../publicSeller'
import { ListOrdered } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import ProductFaqAccordion from '../../ProductFaqAccordion'
import { productFlowSteps, resolveDisplayFaqs, type FaqItem } from '../productDetailContent'

interface DesktopFaqSectionProps {
  faq?: FaqItem[] | null
  offer?: NonNullable<Product['offers']>[number]
  seller: PublicSeller
}

export default function DesktopFaqSection({ faq, offer, seller }: DesktopFaqSectionProps) {
  const { items, source } = resolveDisplayFaqs(faq, offer, seller)
  return (
    <div className="pd-faq-hub" id="product-section-faq">
      <div className="pd-faq-hub-header">
        <div>
          <h2 tabIndex={-1} data-pdp-faq-title="">常见问题</h2>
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
            {productFlowSteps(offer, seller).map((step, i) => (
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
    </div>
  )
}
