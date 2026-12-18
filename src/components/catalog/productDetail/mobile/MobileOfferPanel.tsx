import { Check, CircleCheck } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import { offerPeriodSubtitle, offerPeriodDetailNote } from '../../../../utils/offerPeriodDisplay'
import { formatFileSize } from '../../../../utils/formatFileSize'
import { isOfferSoldOut } from '../../ProductOfferSelector'
import { AUTOMATION_NOTE, deliveryKind } from '../productDetailContent'
import { readAvailabilityStatus } from '../../../../utils/publicAvailability'

type Offer = NonNullable<Product['offers']>[number]

interface MobileOfferPanelProps {
  product: Product
  offers: Offer[]
  activeOffer?: Offer
  selectedOfferId: number | null
  onSelectOffer: (id: number) => void
  money: (value: number) => string
}

/**
 * Mobile offer selection block (`pm-purchase`): SKU list, highlights and
 * delivery disclosures. Purchase itself lives in the fixed MobilePurchaseBar.
 * Renders nothing when there is nothing beyond the single default offer.
 */
export default function MobileOfferPanel({
  product,
  offers,
  activeOffer,
  selectedOfferId,
  onSelectOffer,
  money,
}: MobileOfferPanelProps) {
  const period = activeOffer ? offerPeriodDetailNote(activeOffer) : null
  const merchantAutomation = deliveryKind(activeOffer) === 'provision'
  const hasDisclosures =
    !!period ||
    activeOffer?.fixedContentType === 'file' ||
    !!activeOffer?.deliveryFields?.length ||
    merchantAutomation
  if (offers.length === 1 && !product.details?.highlights?.length && !hasDisclosures) return null

  return (
    <section className="pm-card pm-purchase" aria-label="套餐与购买">
      {offers.length > 1 && (
        <>
          <div className="pm-heading">
            <h2>套餐类型</h2>
            <span>已选：{activeOffer?.name || '暂无'}</span>
          </div>
          <div className="pm-offers" data-testid="sku-selector">
            {offers.map((offer) => {
              const selected = offer.id === (selectedOfferId ?? activeOffer?.id)
              const unavailable = isOfferSoldOut(offer)
              const discount =
                offer.originalPrice && offer.originalPrice > offer.price
                  ? Math.round((1 - offer.price / offer.originalPrice) * 100)
                  : 0
              return (
                <button
                  className="pm-offer"
                  key={offer.id}
                  data-testid={`sku-option-${offer.id}`}
                  aria-pressed={selected}
                  disabled={unavailable}
                  onClick={() => onSelectOffer(offer.id)}
                >
                  {discount > 0 && <span className="pm-offer-ribbon">-{discount}%</span>}
                  <strong title={offer.name}>{offer.name}</strong>
                  {selected && <Check className="pm-offer-check" size={14} />}
                  <b>{money(offer.price)}</b>
                  <small>
                    {unavailable
                      ? '暂不可售'
                      : readAvailabilityStatus(offer) === 'unknown'
                        ? '可售状态待确认'
                        : offerPeriodSubtitle(offer) || '按套餐说明交付'}
                  </small>
                </button>
              )
            })}
          </div>
        </>
      )}
      {!offers.length && <p className="pm-muted">暂无可售套餐</p>}
      {!!product.details?.highlights?.length && (
        <div className="pm-benefits">
          <h2>商品亮点</h2>
          <ul data-testid="product-highlights">
            {product.details.highlights.map((item, index) => (
              <li key={index}>
                <CircleCheck size={16} />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasDisclosures && (
        <div className="pm-disclosures">
          {period && (
            <p data-testid="validity-days-preview">
              <strong>{period.title}</strong> · {period.hint}
            </p>
          )}
          {activeOffer?.fixedContentType === 'file' && (
            <p data-testid="file-delivery-preview">
              文件交付
              {activeOffer.deliveryFileSize != null &&
                ` · 约 ${formatFileSize(activeOffer.deliveryFileSize)}`}
            </p>
          )}
          {!!activeOffer?.deliveryFields?.length && (
            <p data-testid="delivery-template-preview">
              包含交付字段：{activeOffer.deliveryFields.map((field) => field.label).join('、')}
            </p>
          )}
          {merchantAutomation && <p data-testid="auto-provision-disclosure">{AUTOMATION_NOTE}</p>}
        </div>
      )}
    </section>
  )
}
