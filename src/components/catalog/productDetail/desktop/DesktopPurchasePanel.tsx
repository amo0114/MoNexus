import type { Ref } from 'react'
import { Check, ChevronDown, ChevronUp, MessageCircle, ShieldCheck, Zap } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import type { SharedPreSalesEntryController } from '../../../../hooks/usePreSalesEntry'
import { offerPeriodSubtitle, offerPeriodDetailNote } from '../../../../utils/offerPeriodDisplay'
import { formatFileSize } from '../../../../utils/formatFileSize'
import AnimatedCounter from '../../../ui/AnimatedCounter'
import ShopCsPresenceBadge from '../../../support/ShopCsPresenceBadge'
import { Skeleton } from '../../../ui/Skeleton'
import ProductSellerByline from '../ProductSellerByline'
import ProductSupportButton, { type OpenSupport } from '../ProductSupportButton'
import { publicSeller, ratingText } from '../publicSeller'
import FavoriteHeartButton from '../../FavoriteHeartButton'
import { isOfferSoldOut } from '../../ProductOfferSelector'
import { readAvailabilityStatus } from '../../../../utils/publicAvailability'
import { AUTOMATION_NOTE, deliveryKind, POLICY_NOTE, productAssurances, shortfallText, stockText } from '../productDetailContent'

type Offer = NonNullable<Product['offers']>[number]

interface DesktopPurchasePanelProps {
  product: Product

  offers: Offer[]
  visibleOffers: Offer[]
  offersExpanded: boolean
  collapseThreshold: number
  selectedOfferId: number | null
  activeOffer?: Offer
  onSelectOffer: (id: number) => void
  onToggleOffersExpanded: () => void
  onOpenCompare: () => void
  onOpenSupport: OpenSupport
  onScrollToReviews: () => void

  price: number
  soldOut: boolean

  favorite: boolean
  onToggleFavorite: () => void

  redeemLabel: string
  purchaseDisabled: boolean
  onBuy: () => void

  shortfall: number
  stockLabel: string
  stockTitle: string
  preSalesEntry?: SharedPreSalesEntryController
  /** Scroll/measurement anchor for the whole purchase column. */
  sectionRef: Ref<HTMLElement>
}

/**
 * Purchase sidebar: merchant byline, price summary, offer list with collapse
 * behavior, assurances, disclosures and the purchase CTA. Transaction intent is
 * delegated to the parent via onBuy; there is no local checkout controller here.
 */
export default function DesktopPurchasePanel({
  product,
  offers,
  visibleOffers,
  offersExpanded,
  collapseThreshold,
  selectedOfferId,
  activeOffer,
  onSelectOffer,
  onToggleOffersExpanded,
  onOpenCompare,
  onOpenSupport,
  onScrollToReviews,
  price,
  soldOut,
  favorite,
  onToggleFavorite,
  redeemLabel,
  purchaseDisabled,
  onBuy,
  shortfall,
  stockLabel,
  stockTitle,
  preSalesEntry,
  sectionRef,
}: DesktopPurchasePanelProps) {
  const period = activeOffer ? offerPeriodDetailNote(activeOffer) : null
  const rating = ratingText('商品', product)
  const shortfallHint = shortfallText(shortfall)

  return (
    <section className="pd-purchase" aria-label="商品与购买" ref={sectionRef}>
      <div className="pd-purchase-scroll" tabIndex={0} aria-label="套餐与交付信息">
        <div className="pd-badges">
          <span>{product.type}</span>
        </div>
        <h1>{product.name}</h1>

        <ProductSellerByline product={product} layout="desktop" />

        <p className="pd-description">
          {product.description?.trim() || '请先核对套餐和交付说明。'}
        </p>
        <div className="pd-price-summary" aria-live="polite">
          <span>兑换需要</span>
          <div>
            <strong data-testid="desktop-selected-price">
              <AnimatedCounter value={price} formatFn={(val) => val.toLocaleString()} />
            </strong>
            <span className="pd-price-unit"> 积分</span>
            {activeOffer?.originalPrice != null && activeOffer.originalPrice > price && (
              <del>{`${activeOffer.originalPrice.toLocaleString()} 积分`}</del>
            )}
          </div>
          {offers.length > 1 && (
            <span className="pd-selected-offer">已选：{activeOffer?.name || '暂无可售套餐'}</span>
          )}
        </div>
        <div className="pd-rating" data-testid="rating-summary">
          {rating && <button type="button" onClick={onScrollToReviews}>{rating}</button>}
          <span>已售 {(product.sales ?? 0).toLocaleString()}</span>
        </div>

        {offers.length > 1 && (
          <>
            <div className="pd-offer-heading">
              <h2>套餐类型</h2>
              <button onClick={onOpenCompare} disabled={!offers.length}>
                <ShieldCheck size={14} />
                套餐对比
              </button>
            </div>
            <div className="pd-offers" data-testid="sku-selector" data-dense={offers.length > 6}>
              {visibleOffers.map((offer, index) => {
                const selected = offer.id === (selectedOfferId ?? activeOffer?.id)
                const unavailable = isOfferSoldOut(offer)
                const discount =
                  offer.originalPrice && offer.originalPrice > offer.price
                    ? Math.round((1 - offer.price / offer.originalPrice) * 100)
                    : 0
                return (
                  <button
                    key={offer.id}
                    className="pd-offer"
                    aria-pressed={selected}
                    disabled={unavailable}
                    data-testid={`sku-option-${offer.id}`}
                    onClick={() => onSelectOffer(offer.id)}
                  >
                    {discount > 0 && (
                      <span className={`pd-offer-ribbon ${index === 1 ? 'pd-ribbon-green' : ''}`}>
                        -{discount}%
                      </span>
                    )}
                    <strong title={offer.name}>{offer.name}</strong>
                    {selected && <Check className="pd-offer-check" size={15} />}
                    <b>
                      {offer.price.toLocaleString()}
                      <small> 积分</small>
                    </b>
                    <span>
                      {unavailable
                        ? '暂不可售'
                        : readAvailabilityStatus(offer) === 'unknown'
                          ? '可售状态待确认'
                          : offerPeriodSubtitle(offer) || '按套餐说明交付'}
                    </span>
                  </button>
                )
              })}
            </div>
            {offers.length > collapseThreshold && (
              <button
                type="button"
                onClick={onToggleOffersExpanded}
                className="pd-offers-toggle"
                aria-expanded={offersExpanded}
                data-testid="desktop-offers-toggle"
              >
                <span>
                  {offersExpanded ? '收起部分套餐' : `展开更多套餐 (共 ${offers.length} 种可选)`}
                </span>
                {offersExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            )}
          </>
        )}
        {!offers.length && <p className="pd-muted">暂无可售套餐</p>}

        {/* Reassurance comes after the package choice so the decision stays above the fold. */}
        <div className="mt-4 mb-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-2">
          <h2 className="text-sm font-semibold">交付与售后</h2>
          <ProductSupportButton onClick={onOpenSupport} />
        </div>
        <div className="pd-features" data-testid="product-assurances">
          {productAssurances(activeOffer, product.details?.afterSalesInstructions, publicSeller(product)).map(({ icon: Icon, title, note }) => (
            <div key={title}>
              <Icon size={24} strokeWidth={1.8} />
              <strong>{title}</strong>
              <span>{note}</span>
            </div>
          ))}
        </div>

        <div className="pd-disclosures">
          {period && (
            <p data-testid="validity-days-preview">
              <strong>{period.title}</strong> · {period.hint}
            </p>
          )}
          {activeOffer?.fixedContentType === 'file' && (
            <p data-testid="file-delivery-preview">
              文件交付
              {activeOffer.deliveryFileSize != null
                ? ` · 约 ${formatFileSize(activeOffer.deliveryFileSize)}`
                : ''}
            </p>
          )}
          {!!activeOffer?.deliveryFields?.length && (
            <p data-testid="delivery-template-preview">
              包含交付字段：{activeOffer.deliveryFields.map((field) => field.label).join('、')}
            </p>
          )}
          {deliveryKind(activeOffer) === 'provision' && (
            <p data-testid="auto-provision-disclosure">{AUTOMATION_NOTE}</p>
          )}
          <p>{POLICY_NOTE}</p>
        </div>
      </div>
      <div className="pd-purchase-footer">
        <div className="pd-quantity-row">
          <span
            className={`pd-stock ${soldOut ? 'pd-stock-empty' : ''} ${
              activeOffer && readAvailabilityStatus(activeOffer) === 'unknown' ? 'pd-stock-pending' : ''
            }`}
            data-testid="product-stock"
          >
            <i />
            {stockText(soldOut, stockTitle, stockLabel)}
          </span>
          {shortfallHint && (
            <span className="pd-shortfall" role="status" data-testid="product-points-shortfall">
              {shortfallHint}
            </span>
          )}
        </div>
        <div className="pd-actions" data-has-cs={(preSalesEntry?.available || preSalesEntry?.loading) ? 'true' : undefined}>
          {preSalesEntry?.loading ? (
            <div
              role="status"
              aria-label="正在加载客服入口"
              aria-busy="true"
              data-testid="presales-entry-skeleton"
              className="pd-cs-skeleton"
            >
              <Skeleton className="w-full h-full rounded-[8px]" />
            </div>
          ) : preSalesEntry?.available ? (
            <button
              type="button"
              className="pd-cs-btn"
              data-testid="presales-entry-button"
              aria-label={preSalesEntry.resolvedConvNo ? '客服，继续售前咨询' : '客服，售前咨询'}
              onClick={preSalesEntry.openPreSales}
            >
              <MessageCircle size={18} aria-hidden="true" />
              <span>客服</span>
              {preSalesEntry.aiEnabled && (
                <span className="pd-cs-ai-badge" aria-hidden="true">AI</span>
              )}
              <ShopCsPresenceBadge
                shopCsStatus={preSalesEntry.shopCsStatus}
                aiEnabled={preSalesEntry.aiEnabled}
                variant="compact"
              />
            </button>
          ) : null}
          <FavoriteHeartButton
            favorite={favorite}
            onClick={onToggleFavorite}
            showLabel
            size={19}
            className={favorite ? 'pd-favorited' : ''}
          />
          <button
            className="pd-buy"
            data-testid="desktop-buy-cta"
            disabled={purchaseDisabled}
            onClick={onBuy}
          >
            <Zap size={20} />
            {redeemLabel}
          </button>
        </div>
      </div>
    </section>
  )
}
