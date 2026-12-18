import type { ProductDetail as Product } from '../../types/product'
import type { PublicSeller } from './productDetail/publicSeller'
import { productFlowSteps } from './productDetail/productDetailContent'

interface ProductFulfillmentTrackProps {
  seller: PublicSeller
  offer?: NonNullable<Product['offers']>[number]
}

const GRID_COLS: Record<number, string> = { 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4' }

export default function ProductFulfillmentTrack({ offer, seller }: ProductFulfillmentTrackProps) {
  const steps = productFlowSteps(offer, seller)

  return (
    <div className="product-fulfillment-track my-5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5 shadow-sm">
      <h4 className="mb-4 pb-2 border-b border-[var(--color-border)] text-sm font-semibold text-[var(--color-text)]">
        交易流程
      </h4>

      <ol className={`grid grid-cols-1 sm:grid-cols-2 ${GRID_COLS[steps.length] ?? ''} gap-3`}>
        {steps.map((step, idx) => (
          <li
            key={step.title}
            className="relative flex flex-col gap-2 p-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)]"
          >
            <span className="self-start text-xs font-bold text-[var(--color-primary)] px-1.5 py-0.5 rounded bg-[var(--color-primary-tint)] tabular-nums">
              {idx + 1}
            </span>
            <div>
              <p className="text-sm font-semibold text-[var(--color-text)]">{step.title}</p>
              <p className="text-xs text-[var(--color-text-muted)] mt-1 leading-relaxed">{step.note}</p>
            </div>
            {idx < steps.length - 1 && (
              <div
                className="hidden lg:block absolute -right-2 top-1/2 -translate-y-1/2 z-10 text-[var(--color-border)]"
                aria-hidden="true"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
