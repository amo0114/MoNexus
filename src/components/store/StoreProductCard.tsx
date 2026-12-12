// Storefront product card, extracted from StorePage (R10).
//
// Presentation only: it renders one blended-feed item — product media,
// merchandising badges, copy, price and stock/faka availability — and reports
// the open intent through `onOpen`. Listing, category/URL sync, feed blending,
// audience caching, pagination and scroll restore stay in the page.

import { Link } from 'react-router-dom'
import { Building2, Star, Store, Zap } from 'lucide-react'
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
}

export default function StoreProductCard({ product, onOpen, href, onNavigate, sellerLabel, disclosure, compact = false, imageLoading = 'lazy', imageFetchPriority = 'auto' }: StoreProductCardProps) {
  const badges = badgeSpecsFromProjection(product.merchandising)
  const isPlatformOwned = badges.some((b) => b.code === 'platform_owned')
  const hasPartnerMark = usePartnerEntitlementActive(product.merchandising?.merchantPartner)
  const sellerTier = isPlatformOwned ? 'platform' : hasPartnerMark ? 'partner' : 'merchant'
  // Show a concise seller identity row below the title on both desktop and mobile
  // so 1P vs partner vs regular merchants are scannable without covering the 4:3 diorama.
  const showSellerRow = !compact && (Boolean(sellerLabel || product.merchant?.name) || !isPlatformOwned)
  const hasRating = !compact && (product.ratingCount ?? 0) > 0
  const availability = readAvailabilityStatus(product)
  const isSoldOut = availability === 'unavailable'
  // One representative plan's x/y misleads for multi-plan/mixed products, so Faka cards
  // defer exact quota to the selected offer on the detail page.
  const stockText =
    availability === 'unavailable'
      ? '暂不可售'
      : availability === 'unknown'
        ? '状态待确认' // short enough for the fixed-height phone card
        : product.fakaCapacity
          ? '查看套餐'
          : `库存 ${product.stockMode === 'unlimited' ? '不限' : product.stock}`

  const isInstantDelivery = !compact && product.instantDelivery === true

  const extraRows = Number(Boolean(disclosure?.kind === 'editorial' && disclosure.publicReason))
    + Number(hasPartnerMark || showSellerRow)
  const descriptionLines = Math.max(0, 2 - extraRows)

  return (
    <div
      key={product.id}
      onClick={href ? undefined : () => onOpen?.(product)}
      data-testid={`store-product-card-${product.id}`}
      data-seller-tier={sellerTier}
      aria-label={disclosure ? `${disclosure.label}，${product.name}` : product.name}
      className={`relative overflow-hidden group cursor-pointer flex flex-col min-w-0 ${compact ? 'h-full' : 'h-[296px] md:h-[388px]'}
        rounded-xl bg-[var(--color-surface)] border ${isPlatformOwned ? 'border-[color-mix(in_srgb,var(--color-primary)_26%,var(--color-border))]' : 'border-[var(--color-border)]'}
        shadow-sm hover:shadow-xl hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]
        shadow-[inset_0_1px_1px_0_rgba(255,255,255,0.75)] dark:shadow-[inset_0_1px_1px_0_rgba(255,255,255,0.12)]
        hover:-translate-y-1.5 transition duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]
        max-md:rounded-2xl max-md:shadow-sm max-md:hover:translate-y-0 max-md:active:scale-[0.98]
        ${isSoldOut ? 'opacity-60 grayscale' : ''}`}
    >
      {isPlatformOwned && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[2px] bg-[var(--color-primary)] z-20 pointer-events-none"
        />
      )}
      {/* 物理光泽反射扫光层：鼠标悬停时一道通透的高光掠过卡面，极具实体玻璃/金属卡片质感 */}
      <div aria-hidden="true" className="card-shine-glare" />

      {/* 电商惯例：固定槽位 + cover 铺满；完整原图在详情灯箱查看。 */}
      <ProductMediaFrame
        src={product.images?.[0] || product.imageUrl}
        alt={product.name}
        frameClassName={`${compact ? 'h-28 md:h-36' : 'h-32 md:h-44'} overflow-hidden`}
        className="shrink-0 border-b border-[var(--color-border)]"
        imageClassName="transition duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 group-hover:opacity-95"
        fit="cover"
        imageProps={{
          loading: imageLoading,
          fetchPriority: imageFetchPriority,
          decoding: 'async',
          'data-testid': `store-product-image-${product.id}`,
          sizes: compact
            ? '(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw'
            : '(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, 50vw',
        }}
      >
        {(disclosure || isInstantDelivery) && (
          <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5">
            {disclosure && (
              <span
                data-testid={`store-disclosure-${product.id}`}
                data-kind={disclosure.kind}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] md:text-xs font-bold text-[var(--color-background)] shadow-sm"
                style={{ background: disclosure.kind === 'sponsored' ? 'var(--color-primary)' : 'var(--color-cta)' }}
              >
                {disclosure.label}
              </span>
            )}
            {isInstantDelivery && (
              <span
                data-testid={`store-instant-badge-${product.id}`}
                className="store-card-chip inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] md:text-[11px] font-semibold text-[var(--color-cta)] shadow-sm whitespace-nowrap"
              >
                <Zap className="w-3 h-3 shrink-0" aria-hidden="true" />
                自动秒发
              </span>
            )}
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
        <BadgeMark
          badges={badges}
          className="absolute top-2 right-2 z-10 justify-end max-w-[calc(100%-1rem)]"
        />

        <div className="absolute bottom-2 left-2 right-2 md:bottom-2.5 md:left-2.5 md:right-2.5 z-10 flex gap-1.5 md:gap-2 min-w-0">
          <span
            className="store-card-chip text-[10px] md:text-xs font-bold px-1.5 py-0.5 md:px-2.5 md:py-1 rounded-lg text-[var(--color-text)] shadow-sm flex items-center gap-1.5 max-w-[85%] truncate"
          >
            {product.category?.label ?? product.type}
          </span>
        </div>
      </ProductMediaFrame>

      <div className={`${compact ? 'p-2.5 md:p-4' : 'p-2.5 md:p-5'} flex flex-col flex-grow min-h-0 bg-[var(--color-surface)]`}>
        <h3 className="product-text-readable text-[13px] md:text-base font-semibold leading-snug group-hover:text-[var(--color-primary)] transition-colors text-[var(--color-text)] mb-1 md:mb-1.5 line-clamp-2 min-h-[2.25rem] md:min-h-[2.5rem]">
          {href ? (
            <Link
              to={href}
              onClick={() => onNavigate?.(product)}
              data-testid={`store-product-link-${product.id}`}
              className="after:absolute after:inset-0 after:z-20 after:rounded-xl max-md:after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--color-primary)]"
            >
              {product.name}
            </Link>
          ) : (
            product.name
          )}
        </h3>
        {disclosure?.kind === 'editorial' && disclosure.publicReason && (
          <p className="product-text-readable text-xs text-[var(--color-text-muted)] mb-1 line-clamp-1">
            {truncateEditorialReason(disclosure.publicReason)}
          </p>
        )}
        {(showSellerRow || hasPartnerMark) && (
          <div
            className={`mb-1 md:mb-1.5 flex flex-nowrap items-center gap-1 md:gap-1.5 min-w-0 ${href ? 'relative z-30' : ''}`}
            data-testid={`store-seller-identity-${product.id}`}
          >
            {showSellerRow && (
              <span className="inline-flex items-center gap-1 min-w-0 flex-1 text-[11px] md:text-xs font-medium text-[var(--color-text-muted)]">
                {!sellerLabel && !product.merchant?.name ? (
                  <Building2 className="w-3 h-3 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
                ) : (
                  <Store className="w-3 h-3 shrink-0 opacity-80" aria-hidden="true" />
                )}
                <span className="truncate">{sellerLabel ?? (product.merchant?.name || '平台自营')}</span>
              </span>
            )}
            {hasPartnerMark && (
              <MerchantPartnerMark
                merchantPartner={product.merchandising?.merchantPartner}
                active={hasPartnerMark}
                className="shrink-0"
              />
            )}
          </div>
        )}
        {!compact && descriptionLines > 0 && (
          // The card height is fixed: each extra row above takes one description line,
          // otherwise the shrinking box cuts the clamped text through the middle of a line.
          // Keep line-clamp's -webkit-box display (md:block would disable the clamp) and
          // no flex-grow: a stretched box would expose the top of the third line.
          <p
            className={`product-text-readable max-md:hidden text-[var(--color-text-muted)] text-xs mb-4 leading-relaxed ${descriptionLines === 2 ? 'line-clamp-2' : 'line-clamp-1'}`}
            data-testid={`store-product-description-${product.id}`}
          >
            {product.description}
          </p>
        )}
        {/* Compact cards are narrow on phones: tighten price/meta typography so bottom facts never clip. */}
        <div className={`flex flex-nowrap items-end justify-between mt-auto gap-x-1.5 md:gap-x-3`}>
          <div className="flex flex-col min-w-0">
            {product.originalPrice && product.originalPrice > product.price && (
              <span className="product-text-readable text-[11px] md:text-xs leading-tight text-[var(--color-text-muted)] line-through mb-0.5 tabular-nums">
                {product.originalPrice.toLocaleString('zh-CN')}
              </span>
            )}
            <div className={`flex items-baseline gap-0.5 md:gap-1 text-[var(--color-points)] font-bold text-base md:text-xl leading-tight tracking-tight ${compact ? 'flex-wrap' : 'whitespace-nowrap'}`}>
              <PointCoin className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0 self-center" />
              <span className="tabular-nums font-semibold" style={{ fontFeatureSettings: '"tnum" 1' }}>
                {product.price.toLocaleString('zh-CN')}
              </span>
              <span className="product-text-readable text-[11px] md:text-xs font-normal text-[var(--color-text-muted)] ml-0.5">积分</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-0.5 text-[10px] md:text-xs leading-tight text-[var(--color-text-muted)] ml-auto shrink-0 whitespace-nowrap tabular-nums">
            {hasRating && (
              <span className="flex items-center gap-1">
                <Star className="w-3 h-3 star-filled" />
                {(product.ratingAvg ?? 0).toFixed(1)}
                <span className="opacity-70">({product.ratingCount})</span>
              </span>
            )}
            {/* Phones stack the two facts so the fixed-height card never wraps the price row. */}
            <span className="flex flex-col items-end gap-0.5 md:flex-row md:items-center md:gap-0">
              <span>已售 {product.sales}</span>
              <span aria-hidden="true" className="hidden md:inline mx-1 opacity-50">·</span>
              <span data-testid={`store-stock-${product.id}`}>{stockText}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
