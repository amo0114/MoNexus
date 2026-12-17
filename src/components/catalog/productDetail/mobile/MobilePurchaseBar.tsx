import type { OpenSupport } from '../ProductSupportButton'
import type { ReactNode, Ref } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Headphones } from 'lucide-react'
import AnimatedCounter from '../../../ui/AnimatedCounter'
import FavoriteHeartButton from '../../FavoriteHeartButton'
import { shortfallText } from '../productDetailContent'

type Offer = {
  id: number
  name: string
}

interface MobilePurchaseBarProps {
  favorite: boolean
  onToggleFavorite: () => void

  offers: Offer[]
  activeOffer?: Offer
  shortfall: number
  pointSummary: ReactNode
  price: number
  money: (value: number) => string

  redeemLabel: string
  purchaseDisabled: boolean
  onBuy: () => void

  onViewRecentOrder?: () => void
  onOpenSupport: OpenSupport
  onChangeOffer: () => void
  /** Attached to the real "更换" button so focus can return after the sheet closes. */
  changeOfferRef: Ref<HTMLButtonElement>
}

/**
 * Fixed mobile purchase bar, portaled to document.body exactly as before.
 *
 * The bar is presentational: price, labels and the disabled state come from the
 * parent, and every action delegates upward. No local checkout controller.
 */
export default function MobilePurchaseBar({
  favorite,
  onToggleFavorite,
  offers,
  activeOffer,
  shortfall,
  pointSummary,
  price,
  money,
  redeemLabel,
  purchaseDisabled,
  onBuy,
  onViewRecentOrder,
  onOpenSupport,
  onChangeOffer,
  changeOfferRef,
}: MobilePurchaseBarProps) {
  const actionLabel = onViewRecentOrder ? '查看本次订单' : redeemLabel
  const showTopUp = !onViewRecentOrder && pointSummary != null && shortfall > 0
  return createPortal(
    <div className="pm-bottom-bar pm-bottom-bar-flow" data-testid="mobile-buy-bar" data-has-estimate={pointSummary ? true : undefined}>
      {pointSummary && (
        <div className="pm-bottom-estimate" data-testid={shortfall > 0 ? 'product-points-shortfall' : undefined}>
          {pointSummary}
        </div>
      )}
      <div className="pm-bottom-actions">
        <button
          type="button"
          onClick={onOpenSupport}
          aria-label="客服与售后指引"
          data-pdp-support=""
          className="pm-bottom-icon-btn"
        >
          <Headphones size={18} />
          <span>售后<span className="max-[360px]:hidden">指引</span></span>
        </button>
        <FavoriteHeartButton
          type="button"
          favorite={favorite}
          onClick={onToggleFavorite}
          showLabel
          size={18}
          ariaLabel={favorite ? '已收藏' : '收藏'}
          className="pm-bottom-icon-btn"
        />
      </div>

      <div className="pm-bottom-summary">
        {offers.length > 1 && (
          <div className="pm-bottom-offer-row">
            <span className="pm-bottom-offer-name" title={activeOffer?.name}>
              {activeOffer?.name}
            </span>
            <button
              ref={changeOfferRef}
              type="button"
              onClick={onChangeOffer}
              className="pm-bottom-change-btn"
              aria-label="更换套餐"
            >
              <span>更换</span>
              <ChevronRight size={12} />
            </button>
          </div>
        )}
        <div className="pm-bottom-price-row">
          <span className="pm-bottom-price">
            <AnimatedCounter value={price} formatFn={(val) => money(val)} />
          </span>
          {!pointSummary && shortfall > 0 && (
            <span className="pm-bottom-shortfall" role="status" data-testid="product-points-shortfall">
              {shortfallText(shortfall)}
            </span>
          )}
        </div>
      </div>

      <button
        className="pm-bottom-buy"
        disabled={!onViewRecentOrder && purchaseDisabled}
        data-testid="mobile-buy-bar-cta"
        aria-label={showTopUp ? actionLabel : undefined}
        onClick={onViewRecentOrder ?? onBuy}
      >
        {showTopUp ? '去充值' : actionLabel}
      </button>
    </div>,
    document.body,
  )
}
