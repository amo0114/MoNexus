import type { ComponentProps, ReactNode } from 'react'
import type { ProductDetail as Product } from '../../../../types/product'
import { offerPeriodSubtitle } from '../../../../utils/offerPeriodDisplay'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../../ui/Dialog'
import { isOfferSoldOut } from '../../ProductOfferSelector'
import { readAvailabilityStatus } from '../../../../utils/publicAvailability'
import { deliveryLabel } from '../productDetailContent'

type Offer = NonNullable<Product['offers']>[number]

interface MobileSkuSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: ComponentProps<typeof DialogContent>['onCloseAutoFocus']
  productName: string
  stockLabel: string
  stockTitle: string

  offers: Offer[]
  activeOffer?: Offer
  selectedOfferId: number | null
  onSelectOffer: (id: number) => void

  price: number
  money: (value: number) => string
  shortfall: number
  pointSummary: ReactNode

  redeemLabel: string
  purchaseDisabled: boolean
  /** Skip exit animation when handing off straight into PurchaseModal. */
  instantClose?: boolean
  /** Closes the sheet and then delegates the purchase to the parent. */
  onConfirm: () => void
}

/**
 * Mobile SKU bottom sheet. Responsibility is limited to choosing an offer:
 * selecting a row calls onSelectOffer and nothing else. The footer confirm
 * closes the sheet and delegates to the parent's existing purchase path, so the
 * sheet never becomes a checkout surface of its own.
 */
export default function MobileSkuSheet({
  open,
  onOpenChange,
  onCloseAutoFocus,
  productName,
  stockLabel,
  stockTitle,
  offers,
  activeOffer,
  selectedOfferId,
  onSelectOffer,
  price,
  money,
  shortfall,
  pointSummary,
  redeemLabel,
  purchaseDisabled,
  instantClose = false,
  onConfirm,
}: MobileSkuSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="pm-dialog pm-sku-drawer"
        onCloseAutoFocus={onCloseAutoFocus}
        instantClose={instantClose}
      >
        <DialogTitle>选择套餐</DialogTitle>
        <DialogDescription>
          {productName}
          {stockLabel ? ` · ${stockTitle}：${stockLabel}` : ''}
        </DialogDescription>

        <div className="pm-sku-sheet-list" data-testid="mobile-sku-sheet-list">
          {offers.map((offer) => {
            const selected = offer.id === (selectedOfferId ?? activeOffer?.id)
            const unavailable = isOfferSoldOut(offer)
            const subtitle = offerPeriodSubtitle(offer)
            return (
              <button
                key={offer.id}
                type="button"
                disabled={unavailable}
                aria-pressed={selected}
                data-testid={`mobile-sku-sheet-option-${offer.id}`}
                onClick={() => onSelectOffer(offer.id)}
                className={`pm-sku-sheet-item ${selected ? 'pm-sku-sheet-item-selected' : ''} ${
                  unavailable ? 'pm-sku-sheet-item-disabled' : ''
                }`}
              >
                <div className="pm-sku-sheet-item-info">
                  <div className="pm-sku-sheet-item-title-row">
                    <strong className="truncate">{offer.name}</strong>
                    {subtitle && <small>({subtitle})</small>}
                  </div>
                  {offer.deliveryMode && (
                    <span className="pm-sku-sheet-item-mode">
                      {deliveryLabel(offer)}
                    </span>
                  )}
                </div>
                <div className="pm-sku-sheet-item-price-col">
                  <b>{money(offer.price)}</b>
                  <small>
                    {unavailable
                      ? '暂不可售'
                      : selected
                        ? '已选中'
                        : readAvailabilityStatus(offer) === 'unknown'
                          ? '待确认'
                          : '选择'}
                  </small>
                </div>
              </button>
            )
          })}
        </div>

        {pointSummary}
        <div className="pm-sku-sheet-footer">
          <div className="pm-sku-sheet-footer-price">
            <span>兑换需要</span>
            <strong>{money(price)}</strong>
            {!pointSummary && shortfall > 0 && (
              <small className="pm-sku-sheet-shortfall">还差 {shortfall} 积分</small>
            )}
          </div>
          <button
            type="button"
            className="pm-sku-sheet-confirm-btn"
            disabled={purchaseDisabled}
            onClick={onConfirm}
          >
            {redeemLabel}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
