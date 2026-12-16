// Storefront product card, extracted from StorePage (R10).
//
// Presentation only: it renders one blended-feed item — product media,
// merchandising badges, copy, price and stock/faka availability — and reports
// the open intent through `onOpen`. Listing, category/URL sync, feed blending,
// audience caching, pagination and scroll restore stay in the page.

import { Link } from 'react-router-dom'
import { Bookmark, Building2, Layers, Star, Store, Tag, Zap } from 'lucide-react'
import PointCoin from '../ui/PointCoin'
import ProductMediaFrame from '../ui/ProductMediaFrame'
import BadgeMark from '../merchandising/BadgeMark'
import MerchantPartnerMark from '../merchandising/MerchantPartnerMark'
import { usePartnerEntitlementActive } from '../../hooks/usePartnerEntitlementActive'
import { badgeSpecsFromProjection } from '../merchandising/badges'
import { truncateEditorialReason } from '../merchandising/storeFeed'
import { readAvailabilityStatus } from '../../utils/publicAvailability'
import type { FeedDisclosure, Product } from './types'

export interface StoreProductCardProps {
  product: Product
  /** Storefront click handler; ignored when `href` renders a real link instead. */
  onOpen?: (product: Product) => void
  /**
   * Renders the title as a router link stretched over the card, so the card is
   * keyboard/new-tab navigable without nesting the partner-mark button in a link.
   */
  href?: string
  onNavigate?: (product: Product) => void
  /** Replaces the seller chip text and keeps it visible on phones. */
  sellerLabel?: string
  /** Optional sponsored/editorial disclosure (SPEC-CMI-UX-001 §4.3). */
  disclosure?: FeedDisclosure
  /**
   * Denser card for single-seller pages: content height, smaller media, no seller
   * chip, description or rating. Price, sales and availability text stay unchanged.
   */
  compact?: boolean
  imageLoading?: 'eager' | 'lazy'
  imageFetchPriority?: 'high' | 'auto'
  preferPresetThumbnail?: boolean
}

interface AttributeItem {
  key: string
  label: string
  icon: 'bookmark' | 'zap' | 'layers' | 'tag'
  fixedWidth?: boolean
  testId?: string
}

export default function StoreProductCard({
  product,
  onOpen,
  href,
  onNavigate,
  sellerLabel,
  disclosure,
  compact = false,
  imageLoading = 'lazy',
  imageFetchPriority = 'auto',
  preferPresetThumbnail = false,
}: StoreProductCardProps) {
  const badges = badgeSpecsFromProjection(product.merchandising)
  const isPlatformOwned = badges.some((b) => b.code === 'platform_owned')
  const coverBadges = compact ? badges : badges.filter((b) => b.code !== 'platform_owned')
  const hasPartnerMark = usePartnerEntitlementActive(product.merchandising?.merchantPartner)
  const sellerTier = isPlatformOwned ? 'platform' : hasPartnerMark ? 'partner' : 'merchant'

  const availability = readAvailabilityStatus(product)
  const isSoldOut = availability === 'unavailable'
  const isLowStock =
    !compact
    && availability === 'available'
    && product.stockMode !== 'unlimited'
    && !product.fakaCapacity
    && product.stock >= 1
    && product.stock <= 5

  const isCriticalStock = isLowStock && product.stock <= 2

  // One representative plan's x/y misleads for multi-plan/mixed products, so Faka cards
  // defer exact quota to the selected offer on the detail page.
  const stockText =
    availability === 'unavailable'
      ? '暂不可售'
      : availability === 'unknown'
        ? '状态待确认'
        : product.fakaCapacity
          ? '查看套餐'
          : compact
            ? `库存 ${product.stockMode === 'unlimited' ? '不限' : product.stock}`
            : product.stockMode === 'unlimited'
              ? '库存不限'
              : isLowStock
                ? `仅剩 ${product.stock} 件`
                : `库存 ${product.stock}`

  const hasRating = !compact && (product.ratingCount ?? 0) > 0 && product.ratingAvg != null
  const hasOriginalPrice = Boolean(product.originalPrice && product.originalPrice > product.price)
  const categoryLabel = (product.category?.label ?? product.type ?? '').trim()
  const trimmedHighlights = (product.highlights ?? [])
    .map((item) => item.trim())
    .filter(Boolean)

  // Editorial publicReason (SPEC-CMI-UX-001 §4.3) takes the single quiet attribute slot on editorial cards.
  const editorialReason =
    disclosure?.kind === 'editorial' && disclosure.publicReason
      ? (truncateEditorialReason(disclosure.publicReason) ?? '').trim()
      : ''

  // Digital Boutique attribute row (single calm line below title):
  // - Editorial cards display editorial publicReason.
  // - Organic/sponsored cards show one crisp primary attribute (or instant + multi-offer pair
  //   when both apply). Never infer "人工交付" from instantDelivery === false.
  const attributeItems: AttributeItem[] = []
  if (!compact) {
    const offerCount = typeof product.offerCount === 'number' && product.offerCount > 1 ? product.offerCount : 0
    if (editorialReason) {
      attributeItems.push({
        key: 'editorial',
        label: editorialReason,
        icon: 'bookmark',
        testId: `store-product-description-${product.id}`,
      })
    } else {
      if (product.instantDelivery === true) {
        attributeItems.push({
          key: 'instant',
          label: '自动秒发',
          icon: 'zap',
          fixedWidth: true,
          testId: `store-instant-badge-${product.id}`,
        })
      }
      if (offerCount > 1) {
        attributeItems.push({
          key: 'offers',
          label: `${offerCount} 款规格`,
          icon: 'layers',
          fixedWidth: true,
        })
      }
      if (attributeItems.length === 0) {
        if (categoryLabel) {
          attributeItems.push({
            key: 'category',
            label: categoryLabel,
            icon: 'tag',
          })
        } else if (trimmedHighlights.length > 0) {
          attributeItems.push({
            key: 'highlight',
            label: trimmedHighlights[0],
            icon: 'tag',
          })
        } else if (product.fakaCapacity && availability !== 'unavailable') {
          attributeItems.push({
            key: 'faka',
            label: '按套餐交付',
            icon: 'layers',
          })
        }
      }
    }
  }

  const merchantName = (sellerLabel ?? product.merchant?.name ?? '').trim()
  const extraPlatformSellerLabel =
    isPlatformOwned && sellerLabel && sellerLabel.trim() !== '' && sellerLabel.trim() !== '平台自营'
      ? sellerLabel.trim()
      : ''
  const showSellerRow = !compact && (isPlatformOwned || hasPartnerMark || Boolean(merchantName))
  const hasAttributeRow = attributeItems.length > 0
  const cardAccessibleName = disclosure ? `${disclosure.label}，${product.name}` : product.name
  const formattedPrice = product.price.toLocaleString('zh-CN')
  const formattedOriginalPrice = hasOriginalPrice ? product.originalPrice!.toLocaleString('zh-CN') : ''
  const isVeryLongPrice = formattedPrice.length >= 10
  const isLongPrice = !isVeryLongPrice && formattedPrice.length >= 7
  const hideOriginalOnMobile =
    formattedOriginalPrice.length >= 5
    || formattedPrice.length >= 6
    || (Boolean(product.hasPriceRange) && formattedPrice.length >= 4)
  const priceNumberClass = isVeryLongPrice
    ? 'text-[12.5px] max-[359px]:text-[10.5px] leading-[18px] md:text-[15.5px] md:leading-[22px]'
    : isLongPrice
      ? 'text-[15px] max-[359px]:text-[13px] leading-[20px] md:text-[18.5px] md:leading-[24px]'
      : 'text-[19px] leading-[22px] md:text-[22px] md:leading-[26px]'
  const priceUnitClass = isVeryLongPrice
    ? 'text-[10px] max-[359px]:text-[9px] md:text-[11.5px]'
    : 'text-[11.5px] md:text-[13px]'

  return (
    <div
      key={product.id}
      onClick={href ? undefined : () => onOpen?.(product)}
      data-testid={`store-product-card-${product.id}`}
      data-seller-tier={sellerTier}
      data-sold-out={isSoldOut ? 'true' : undefined}
      aria-label={cardAccessibleName}
      className={`relative overflow-hidden group cursor-pointer flex flex-col min-w-0 ${compact ? 'h-full' : 'h-[316px] md:h-[396px]'}
        rounded-[16px] bg-[var(--color-surface)] border border-[var(--color-border)]
        shadow-[var(--shadow-sm)] hover:shadow-[var(--shadow-md)] hover:border-[color-mix(in_srgb,var(--color-primary)_30%,var(--color-border))]
        md:hover:-translate-y-0.5 transition-[transform,box-shadow,border-color] duration-200 ease-out
        max-md:active:scale-[0.99]`}
    >
      {/* 1st visual hierarchy — Hero cover showcase */}
      <ProductMediaFrame
        src={product.images?.[0] || product.imageUrl}
        mobileCoverPreviewUrl={product.mobileCoverPreviewUrl}
        alt={product.name}
        frameClassName={`${compact ? 'h-28 md:h-36' : 'h-[156px] md:h-[214px]'} overflow-hidden`}
        className="shrink-0 border-b border-[color-mix(in_srgb,var(--color-border)_50%,transparent)]"
        imageClassName={`transition-transform duration-300 ease-out md:group-hover:scale-[1.03] ${isSoldOut ? 'opacity-60 grayscale' : ''}`.trim()}
        fit="cover"
        imageProps={{
          loading: imageLoading,
          fetchPriority: imageFetchPriority,
          preferPresetThumbnail,
          decoding: 'async',
          'data-testid': `store-product-image-${product.id}`,
          sizes: compact
            ? '(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw'
            : '(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, 50vw',
        }}
      >
        {(disclosure || coverBadges.length > 0) && (
          <div className="absolute top-2 inset-x-2 z-10 flex items-start justify-between gap-1.5 pointer-events-none">
            {disclosure ? (
              <span
                data-testid={`store-disclosure-${product.id}`}
                data-kind={disclosure.kind}
                className="store-disclosure-pill shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] md:text-[11px] font-semibold shadow-sm"
              >
                {disclosure.label}
              </span>
            ) : (
              <span aria-hidden="true" />
            )}
            {coverBadges.length > 0 && (
              <BadgeMark
                badges={coverBadges}
                className={`${compact ? '' : 'merch-badge-list--cover'} min-w-0 flex-1 justify-end`.trim()}
              />
            )}
          </div>
        )}
        {compact && categoryLabel && (
          <div className="absolute bottom-2 left-2 right-2 md:bottom-2.5 md:left-2.5 md:right-2.5 z-10 flex gap-1.5 md:gap-2 min-w-0">
            <span className="store-card-chip text-[10px] md:text-xs font-bold px-1.5 py-0.5 md:px-2.5 md:py-1 rounded-lg text-[var(--color-text)] shadow-sm flex items-center gap-1.5 max-w-[85%] truncate">
              {categoryLabel}
            </span>
          </div>
        )}
        {!compact && extraPlatformSellerLabel && (
          <div className="absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)]">
            <span className="store-card-chip inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] md:text-[11px] font-medium leading-tight text-[var(--color-text)] shadow-sm truncate max-w-full">
              {extraPlatformSellerLabel}
            </span>
          </div>
        )}
      </ProductMediaFrame>

      {compact ? (
        <div className="p-2.5 md:p-4 flex flex-col flex-grow min-h-0 bg-[var(--color-surface)]">
          <h3 className="product-text-readable store-card-title text-[13px] md:text-[15px] font-semibold leading-snug transition-colors text-[var(--color-text)] mb-1 line-clamp-2">
            {href ? (
              <Link
                to={href}
                onClick={() => onNavigate?.(product)}
                aria-label={disclosure ? cardAccessibleName : undefined}
                data-testid={`store-product-link-${product.id}`}
                className="store-card-link after:absolute after:inset-0 after:z-20 after:rounded-[16px] focus-visible:outline-none"
              >
                {product.name}
              </Link>
            ) : (
              product.name
            )}
          </h3>
          {hasPartnerMark && (
            <div
              className="mb-1.5 flex items-center min-w-0"
              data-testid={`store-seller-identity-${product.id}`}
            >
              <MerchantPartnerMark
                merchantPartner={product.merchandising?.merchantPartner}
                active={hasPartnerMark}
                className={`merch-partner--boutique shrink-0 ${href ? 'relative z-30' : ''}`.trim()}
              />
            </div>
          )}
          <div className="flex flex-nowrap items-end justify-between mt-auto gap-x-1.5 md:gap-x-3">
            <div className="flex flex-col min-w-0">
              {hasOriginalPrice && (
                <span className="product-text-readable text-[11px] md:text-xs leading-tight text-[var(--color-text-muted)] line-through mb-0.5 tabular-nums">
                  {product.originalPrice!.toLocaleString('zh-CN')}
                </span>
              )}
              <div className="flex items-baseline gap-0.5 md:gap-1 text-[var(--color-points)] font-bold text-base md:text-xl leading-tight tracking-tight flex-wrap">
                <PointCoin className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0 self-center" />
                <span className="tabular-nums font-semibold" style={{ fontFeatureSettings: '"tnum" 1' }}>
                  {product.price.toLocaleString('zh-CN')}
                </span>
                <span className="product-text-readable text-[11px] md:text-xs font-normal text-[var(--color-text-muted)] ml-0.5">
                  积分{product.hasPriceRange ? '起' : ''}
                </span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-0.5 text-[10px] md:text-xs leading-tight text-[var(--color-text-muted)] ml-auto shrink-0 whitespace-nowrap tabular-nums">
              <span className="flex flex-col items-end gap-0.5 md:flex-row md:items-center md:gap-0">
                <span>已售 {product.sales}</span>
                <span aria-hidden="true" className="hidden md:inline mx-1 opacity-50">·</span>
                <span data-testid={`store-stock-${product.id}`}>{stockText}</span>
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="px-2.5 pt-2.5 pb-2.5 md:px-4 md:pt-3 md:pb-3 flex flex-col flex-grow min-h-0 bg-[var(--color-surface)]">
          {/* Title */}
          <h3 className="product-text-readable store-card-title shrink-0 text-[14px] leading-[19px] md:text-[16px] md:leading-[22px] font-semibold tracking-[-0.01em] text-[var(--color-text)] transition-colors truncate">
            {href ? (
              <Link
                to={href}
                onClick={() => onNavigate?.(product)}
                aria-label={disclosure ? cardAccessibleName : undefined}
                data-testid={`store-product-link-${product.id}`}
                className="store-card-link after:absolute after:inset-0 after:z-20 after:rounded-[16px] focus-visible:outline-none"
              >
                {product.name}
              </Link>
            ) : (
              product.name
            )}
          </h3>

          {/* 3rd visual hierarchy — Quiet structured attributes, seller identity & social proof */}
          {hasAttributeRow && (
            <div
              data-testid={`store-product-meta-chips-${product.id}`}
              className={`mt-1.5 shrink-0 h-[16px] md:h-[18px] flex flex-nowrap items-center ${
                attributeItems.length > 1 ? 'gap-0.5 md:gap-1.5' : 'gap-1 md:gap-1.5'
              } min-w-0 overflow-hidden`}
            >
              {attributeItems.map((item, index) => {
                const isSecondary = index > 0
                const isDual = attributeItems.length > 1
                const sizingClass = item.fixedWidth ? 'shrink-0 whitespace-nowrap' : 'min-w-0 truncate'
                return (
                  <span
                    key={item.key}
                    data-testid={item.testId}
                    className={`inline-flex items-center ${
                      isDual
                        ? 'gap-0.5 md:gap-1 text-[10.5px] max-[359px]:text-[10px]'
                        : 'gap-1 max-[359px]:gap-0.5 text-[11.5px] max-[359px]:text-[10.5px]'
                    } leading-[16px] md:text-[12.5px] md:leading-[18px] font-normal store-card-muted ${sizingClass}`}
                  >
                    {isSecondary && (
                      <span aria-hidden="true" className="mr-0 md:mr-0.5 opacity-45 select-none shrink-0">
                        ·
                      </span>
                    )}
                    {item.icon === 'zap' && <Zap className="w-3 h-3 max-[359px]:w-2.5 max-[359px]:h-2.5 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted" aria-hidden="true" />}
                    {item.icon === 'layers' && <Layers className={`${isSecondary ? 'max-md:hidden ' : ''}w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted`} aria-hidden="true" />}
                    {item.icon === 'tag' && <Tag className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted" aria-hidden="true" />}
                    {item.icon === 'bookmark' && <Bookmark className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted" aria-hidden="true" />}
                    <span className={item.fixedWidth ? undefined : 'truncate'}>{item.label}</span>
                  </span>
                )
              })}
            </div>
          )}

          {/* Lightweight seller identity row (only the interactive partner trigger sits above the card link) */}
          {showSellerRow && (
            <div
              className="mt-1 md:mt-1.5 shrink-0 h-[17px] md:h-[19px] flex flex-nowrap items-center gap-1 md:gap-1.5 min-w-0"
              data-testid={`store-seller-identity-${product.id}`}
            >
              {isPlatformOwned ? (
                <>
                  <span
                    data-badge="platform_owned"
                    className="inline-flex items-center gap-1 min-w-0 text-[11.5px] md:text-[13px] leading-[17px] md:leading-[19px] font-medium store-card-seller shrink-0 whitespace-nowrap"
                  >
                    <Building2 className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted" aria-hidden="true" />
                    <span>平台自营</span>
                  </span>
                  {hasPartnerMark && (
                    <MerchantPartnerMark
                      merchantPartner={product.merchandising?.merchantPartner}
                      active={hasPartnerMark}
                      className={`merch-partner--boutique shrink-0 ${href ? 'relative z-30' : ''}`.trim()}
                    />
                  )}
                </>
              ) : hasPartnerMark ? (
                <>
                  {merchantName && (
                    <span className="text-[11.5px] max-[359px]:text-[10.5px] md:text-[13px] leading-[17px] md:leading-[19px] font-medium store-card-seller truncate min-w-[2.25rem]">
                      {merchantName}
                    </span>
                  )}
                  {merchantName && (
                    <span aria-hidden="true" className="h-2.5 w-px bg-[var(--color-border)] shrink-0" />
                  )}
                  <MerchantPartnerMark
                    merchantPartner={product.merchandising?.merchantPartner}
                    active={hasPartnerMark}
                    className={`merch-partner--boutique shrink-0 ${href ? 'relative z-30' : ''}`.trim()}
                  />
                </>
              ) : (
                <span className="inline-flex items-center gap-1 min-w-0 text-[11.5px] md:text-[13px] leading-[17px] md:leading-[19px] font-medium store-card-seller">
                  <Store className="w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 store-card-icon-muted" aria-hidden="true" />
                  <span className="truncate">{merchantName}</span>
                </span>
              )}
            </div>
          )}

          {/* Subdued left-aligned rating | sales row */}
          <div className="mt-1.5 shrink-0 h-[16px] md:h-[18px] flex flex-nowrap items-center gap-1.5 md:gap-2 text-[11px] md:text-[12.5px] leading-none min-w-0">
            {hasRating ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-text)] tabular-nums whitespace-nowrap shrink-0">
                <Star className="w-3 h-3 md:w-3.5 md:h-3.5 star-filled shrink-0" aria-hidden="true" />
                {product.ratingAvg!.toFixed(1)}
              </span>
            ) : (
              <span className="store-card-muted whitespace-nowrap shrink-0">
                暂无评价
              </span>
            )}
            <span aria-hidden="true" className="h-2.5 w-px bg-[var(--color-border)] shrink-0" />
            <span className="store-card-muted tabular-nums shrink-0 whitespace-nowrap">
              已售 {product.sales}
            </span>
          </div>

          {/* 2nd visual hierarchy — Deep green price anchor + restrained urgency pill (strictly <= 2 rows, never truncates price digits) */}
          <div className="mt-3 md:mt-3.5 shrink-0 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 min-w-0">
            <div className="flex flex-nowrap items-baseline gap-x-1.5 min-w-0 max-w-full">
              <div
                data-testid={`store-price-${product.id}`}
                className="inline-flex items-baseline gap-0.5 md:gap-1 shrink-0 whitespace-nowrap text-[var(--color-points)]"
              >
                <span
                  className={`${priceNumberClass} font-bold tracking-tight tabular-nums`}
                  style={{ fontFeatureSettings: '"tnum" 1' }}
                >
                  {formattedPrice}
                </span>
                <span className={`shrink-0 product-text-readable ${priceUnitClass} font-medium`}>
                  积分{product.hasPriceRange ? '起' : ''}
                </span>
              </div>
              {hasOriginalPrice && (
                <span
                  data-testid={`store-original-price-${product.id}`}
                  className={`${
                    hideOriginalOnMobile ? 'hidden md:inline ' : 'max-[359px]:hidden '
                  }text-[10.5px] md:text-[11.5px] leading-tight store-card-muted line-through tabular-nums shrink-0 whitespace-nowrap`}
                >
                  {formattedOriginalPrice}
                </span>
              )}
            </div>
            <span
              data-testid={`store-stock-${product.id}`}
              data-stock-urgency={isCriticalStock ? 'critical' : isLowStock ? 'low' : 'normal'}
              className={
                isLowStock
                  ? `ml-auto inline-flex items-center gap-1 rounded-full px-2 py-[2px] md:px-2.5 md:py-[2px] text-[10.5px] md:text-[11.5px] leading-tight font-semibold shrink-0 whitespace-nowrap tabular-nums store-stock-pill ${
                      isCriticalStock ? 'store-stock-pill--critical' : ''
                    }`
                  : 'ml-auto text-[11px] md:text-[12px] leading-tight shrink-0 whitespace-nowrap tabular-nums store-card-muted'
              }
            >
              {isLowStock && (
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full bg-[var(--color-danger)] shrink-0"
                />
              )}
              {stockText}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
