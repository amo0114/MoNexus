import type { Ref } from 'react'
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
  price: number
  money: (value: number) => string

  redeemLabel: string
  purchaseDisabled: boolean
  onBuy: () => void

  onViewRecentOrder?: () => void
  onOpenSupport: () => void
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
  return createPortal(
    <div className="pm-bottom-bar pm-bottom-bar-flow" data-testid="mobile-buy-bar">
      <div className="pm-bottom-actions">
        <button
          type="button"
          onClick={onOpenSupport}
          aria-label="联系客服"
          className="pm-bottom-icon-btn"
        >
          <Headphones size={18} />
          <span>客服</span>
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
          {shortfall > 0 && (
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
        onClick={onViewRecentOrder ?? onBuy}
      >
        {onViewRecentOrder ? '查看本次订单' : redeemLabel}
      </button>
    </div>,
    document.body,
  )
}
