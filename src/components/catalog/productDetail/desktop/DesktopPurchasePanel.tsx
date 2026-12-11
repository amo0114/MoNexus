import type { Ref } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronDown, ChevronUp, Headphones, ShieldCheck, ShoppingBag, Zap } from 'lucide-react'
import type { ProductDetail as Product } from '../../../../types/product'
import { offerPeriodSubtitle, offerPeriodDetailNote } from '../../../../utils/offerPeriodDisplay'
import { formatFileSize } from '../../../../utils/formatFileSize'
import StarRating from '../../../ui/StarRating'
import AnimatedCounter from '../../../ui/AnimatedCounter'
import MerchantHoverCard from '../../MerchantHoverCard'
import FavoriteHeartButton from '../../FavoriteHeartButton'
import { isOfferSoldOut } from '../../ProductOfferSelector'
import { readAvailabilityStatus } from '../../../../utils/publicAvailability'
import { POLICY_NOTE, productAssurances, shortfallText, stockText } from '../productDetailContent'

type Offer = NonNullable<Product['offers']>[number]

interface DesktopPurchasePanelProps {
  product: Product
  merchant: string

  offers: Offer[]
  visibleOffers: Offer[]
  offersExpanded: boolean
  collapseThreshold: number
  selectedOfferId: number | null
  activeOffer?: Offer
  onSelectOffer: (id: number) => void
  onToggleOffersExpanded: () => void
  onOpenCompare: () => void
  onOpenSupport: () => void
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
  merchant,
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
  sectionRef,
}: DesktopPurchasePanelProps) {
  const period = activeOffer ? offerPeriodDetailNote(activeOffer) : null
  // Platform products have no shop.
  const shopHref = product.merchant ? `/shops/${product.merchant.id}` : undefined
  const shortfallHint = shortfallText(shortfall)

  return (
    <section className="pd-purchase" aria-label="商品与购买" ref={sectionRef}>
      <div className="pd-purchase-scroll" tabIndex={0} aria-label="套餐与交付信息">
        <div className="pd-badges">
          <span>{product.type}</span>
        </div>
        <h1>{product.name}</h1>

        {/* Merchant Byline (Steam / Vercel Pattern) */}
        <div className="pd-merchant-byline" role="region" aria-label="商家信息">
          <MerchantHoverCard
            merchant={
              product.merchant ?? {
                id: 0,
                name: merchant,
              }
            }
            isPlatformOwned={Boolean(product.merchandising?.platformOwned || !product.merchant)}
            merchantPartner={product.merchandising?.merchantPartner ?? null}
            onContactSupport={onOpenSupport}
            shopHref={shopHref}
          />
          <div className="pd-byline-actions">
            <button
              type="button"
              className="pd-byline-contact-btn"
              onClick={onOpenSupport}
              aria-label="联系客服"
            >
              <Headphones size={13} />
              <span>联系客服</span>
            </button>
            {shopHref && (
              <Link to={shopHref} className="pd-byline-shop-btn" aria-label="进入店铺" data-testid="desktop-shop-link">
                <ShoppingBag size={13} />
                <span>进店</span>
              </Link>
            )}
          </div>
        </div>

        <p className="pd-description">
          {product.description?.trim() || '按需选择套餐，交付后在订单中查看凭据。'}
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
          {(product.ratingCount ?? 0) > 0 && (
            <>
              <StarRating value={product.ratingAvg ?? 0} />
              <strong>{(product.ratingAvg ?? 0).toFixed(1)}</strong>
              <button onClick={onScrollToReviews}>
                （{product.ratingCount?.toLocaleString()} 条评价）
              </button>
              <i />
            </>
          )}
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
        <div className="pd-features" data-testid="product-assurances">
          {productAssurances(activeOffer, product.details?.afterSalesInstructions).map(({ icon: Icon, title, note }) => (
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
          {activeOffer?.autoProvision && (
            <p data-testid="auto-provision-disclosure">
              交付方式：商家自动开通。下单后将自动发起开通，自动开通中请稍候…如有疑问可咨询客服。
            </p>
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
        <div className="pd-actions">
          <button
            className="pd-buy"
            data-testid="desktop-buy-cta"
            disabled={purchaseDisabled}
            onClick={onBuy}
          >
            <Zap size={20} />
            {redeemLabel}
          </button>
          <FavoriteHeartButton
            favorite={favorite}
            onClick={onToggleFavorite}
            showLabel
            size={19}
            className={favorite ? 'pd-favorited' : ''}
          />
        </div>
      </div>
    </section>
  )
}
