// Storefront product card, extracted from StorePage (R10).
//
// Presentation only: it renders one blended-feed item — product media,
// merchandising badges, copy, price and stock/faka availability — and reports
// the open intent through `onOpen`. Listing, category/URL sync, feed blending,
// audience caching, pagination and scroll restore stay in the page.

import { Link } from 'react-router-dom'
import { Layers, Star, Store, Zap } from 'lucide-react'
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

interface DecisionTag {
  key: string
  label: string
  icon?: 'zap' | 'layers'
  tone: 'instant' | 'neutral'
  fixedWidth?: boolean
  testId?: string
}

const MAX_DECISION_TAGS = 2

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
}: StoreProductCardProps) {
  const badges = badgeSpecsFromProjection(product.merchandising)
  const isPlatformOwned = badges.some((b) => b.code === 'platform_owned')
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
  const trimmedDescription = product.description?.trim() ?? ''
  const trimmedHighlights = (product.highlights ?? [])
    .map((item) => item.trim())
    .filter(Boolean)

  // Selling point priority (1 line below title; deduplicated against decision tags below):
  // 1) editorial publicReason, 2) concise product description, 3) first highlight, 4) category label.
  const editorialReason =
    disclosure?.kind === 'editorial' && disclosure.publicReason
      ? (truncateEditorialReason(disclosure.publicReason) ?? '').trim()
      : ''
  let sellingPoint = ''
  let sellingPointSource: 'editorial' | 'description' | 'highlight' | 'category' | null = null
  if (!compact) {
    if (editorialReason) {
      sellingPoint = editorialReason
      sellingPointSource = 'editorial'
    } else if (trimmedDescription) {
      sellingPoint = trimmedDescription
      sellingPointSource = 'description'
    } else if (trimmedHighlights.length > 0) {
      sellingPoint = trimmedHighlights[0]
      sellingPointSource = 'highlight'
    } else if (categoryLabel) {
      sellingPoint = categoryLabel
      sellingPointSource = 'category'
    }
  }

  // Decision micro-tags (max 2, never infer "人工交付" from instantDelivery === false
  // because mixed-delivery products also serialize instantDelivery as false).
  const decisionTags: DecisionTag[] = []
  if (!compact) {
    const seen = new Set<string>()
    if (sellingPoint) seen.add(sellingPoint.toLowerCase())

    const pushTag = (tag: DecisionTag) => {
      if (decisionTags.length >= MAX_DECISION_TAGS) return
      const normalized = tag.label.trim().toLowerCase()
      if (!normalized || seen.has(normalized)) return
      seen.add(normalized)
      decisionTags.push(tag)
    }

    if (product.instantDelivery === true) {
      pushTag({
        key: 'instant',
        label: '自动秒发',
        icon: 'zap',
        tone: 'instant',
        fixedWidth: true,
        testId: `store-instant-badge-${product.id}`,
      })
    }

    const offerCount = typeof product.offerCount === 'number' && product.offerCount > 1 ? product.offerCount : 0
    if (offerCount > 1) {
      pushTag({
        key: 'offers',
        label: `${offerCount} 款规格`,
        icon: 'layers',
        tone: 'neutral',
        fixedWidth: true,
      })
    }

    const remainingHighlights = sellingPointSource === 'highlight' ? trimmedHighlights.slice(1) : trimmedHighlights
    for (let i = 0; i < remainingHighlights.length; i += 1) {
      pushTag({
        key: `hl-${i}`,
        label: remainingHighlights[i],
        tone: 'neutral',
      })
    }

    if (product.fakaCapacity && availability !== 'unavailable') {
      pushTag({
        key: 'faka',
        label: '按套餐交付',
        tone: 'neutral',
      })
    }

    if (categoryLabel) {
      pushTag({
        key: 'category',
        label: categoryLabel,
        tone: 'neutral',
      })
    }
  }

  const merchantName = (sellerLabel ?? product.merchant?.name ?? '').trim()
  const extraPlatformSellerLabel =
    isPlatformOwned && sellerLabel && sellerLabel.trim() !== '' && sellerLabel.trim() !== '平台自营'
      ? sellerLabel.trim()
      : ''
  const showSellerRow = !compact && (isPlatformOwned || hasPartnerMark || Boolean(merchantName))

  // On normal storefront cards:
  // - Platform-owned products move their entire BadgeMark strip into the body seller identity row
  //   so the cover stays clean, 平台自营 appears once, and D-MERCH-20 list order stays intact.
  // - Non-platform products keep optional hot / platform_pick badges in the cover top-right.
  const showCoverBadgeMark = compact || !isPlatformOwned
  const hasDecisionTags = decisionTags.length > 0

  return (
    <div
      key={product.id}
      onClick={href ? undefined : () => onOpen?.(product)}
      data-testid={`store-product-card-${product.id}`}
      data-seller-tier={sellerTier}
      aria-label={disclosure ? `${disclosure.label}，${product.name}` : product.name}
      className={`relative overflow-hidden group cursor-pointer flex flex-col min-w-0 ${compact ? 'h-full' : 'h-[296px] md:h-[388px]'}
        rounded-[14px] max-md:rounded-2xl bg-[var(--color-surface)] border border-[var(--color-border)]
        shadow-[var(--shadow-sm)] hover:shadow-[var(--shadow-md)] hover:border-[color-mix(in_srgb,var(--color-primary)_35%,var(--color-border))]
        md:hover:-translate-y-0.5 transition-[transform,box-shadow,border-color] duration-200 ease-out
        max-md:active:scale-[0.99]
        ${isSoldOut ? 'opacity-60 grayscale' : ''}`}
    >
      {/* Clean showcase cover: fixed slot + cover crop; full artwork lives in detail/lightbox. */}
      <ProductMediaFrame
        src={product.images?.[0] || product.imageUrl}
        alt={product.name}
        frameClassName={`${compact ? 'h-28 md:h-36' : 'h-[118px] md:h-[184px]'} overflow-hidden`}
        className="shrink-0 border-b border-[color-mix(in_srgb,var(--color-border)_75%,transparent)]"
        imageClassName="transition-transform duration-200 ease-out md:group-hover:scale-[1.025]"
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
        {disclosure && (
          <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5">
            <span
              data-testid={`store-disclosure-${product.id}`}
              data-kind={disclosure.kind}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] md:text-xs font-bold text-[var(--color-background)] shadow-sm"
              style={{ background: disclosure.kind === 'sponsored' ? 'var(--color-primary)' : 'var(--color-cta)' }}
            >
              {disclosure.label}
            </span>
          </div>
        )}
        {showCoverBadgeMark && (
          <BadgeMark
            badges={badges}
            className="absolute top-2 right-2 z-10 justify-end max-w-[calc(100%-1rem)]"
          />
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
            <span className="store-card-chip inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] md:text-[11px] font-semibold leading-tight text-[var(--color-text)] shadow-sm truncate max-w-full">
              {extraPlatformSellerLabel}
            </span>
          </div>
        )}
      </ProductMediaFrame>

      {compact ? (
        <div className="p-2.5 md:p-4 flex flex-col flex-grow min-h-0 bg-[var(--color-surface)]">
          <h3 className="product-text-readable text-[13px] md:text-[15px] font-semibold leading-snug group-hover:text-[var(--color-primary)] transition-colors text-[var(--color-text)] mb-1 line-clamp-2">
            {href ? (
              <Link
                to={href}
                onClick={() => onNavigate?.(product)}
                data-testid={`store-product-link-${product.id}`}
                className="after:absolute after:inset-0 after:z-20 after:rounded-[14px] max-md:after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--color-primary)]"
              >
                {product.name}
              </Link>
            ) : (
              product.name
            )}
          </h3>
          {hasPartnerMark && (
            <div
              className={`mb-1.5 flex items-center min-w-0 ${href ? 'relative z-30' : ''}`}
              data-testid={`store-seller-identity-${product.id}`}
            >
              <MerchantPartnerMark
                merchantPartner={product.merchandising?.merchantPartner}
                active={hasPartnerMark}
                className="shrink-0"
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
        <div className="px-2.5 py-1.5 md:px-4 md:py-2 flex flex-col flex-grow min-h-0 bg-[var(--color-surface)]">
          {/* 1. Title + strict 1-line selling point */}
          <h3
            className={`product-text-readable shrink-0 text-[13.5px] leading-[18px] md:text-[16px] md:leading-[22px] font-semibold tracking-[-0.01em] text-[var(--color-text)] group-hover:text-[var(--color-primary)] transition-colors ${
              sellingPoint ? 'truncate' : 'line-clamp-2'
            }`}
          >
            {href ? (
              <Link
                to={href}
                onClick={() => onNavigate?.(product)}
                data-testid={`store-product-link-${product.id}`}
                className="after:absolute after:inset-0 after:z-20 after:rounded-[14px] max-md:after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--color-primary)]"
              >
                {product.name}
              </Link>
            ) : (
              product.name
            )}
          </h3>
          {sellingPoint && (
            <p
              className="product-text-readable shrink-0 mt-[2px] text-[11.5px] leading-[15px] md:text-[13px] md:leading-[18px] store-card-muted truncate"
              data-testid={`store-product-description-${product.id}`}
            >
              {sellingPoint}
            </p>
          )}

          {/* 2. Decision metadata line (max 2 items, airy dot-separated typography; non-fixed tags truncate so item 2 stays visible) */}
          {hasDecisionTags && (
            <div
              data-testid={`store-product-meta-chips-${product.id}`}
              className="mt-[4px] md:mt-[5px] shrink-0 h-[16px] md:h-[18px] flex flex-nowrap items-center gap-1 max-[359px]:gap-0.5 md:gap-1.5 min-w-0 overflow-hidden"
            >
              {decisionTags.map((tag, index) => {
                const isSecondary = index > 0
                const bothFixed = decisionTags.length === 2 && Boolean(decisionTags[0]?.fixedWidth) && Boolean(decisionTags[1]?.fixedWidth)
                const canReserveFixed = Boolean(tag.fixedWidth) && (!isSecondary || bothFixed)
                const sizingClass = canReserveFixed
                  ? 'shrink-0 whitespace-nowrap'
                  : isSecondary
                    ? 'min-w-0 shrink-0 max-w-[50%] truncate'
                    : decisionTags.length > 1
                      ? 'min-w-0 flex-initial truncate'
                      : 'min-w-0 truncate'
                return (
                  <span
                    key={tag.key}
                    data-testid={tag.testId}
                    className={`inline-flex items-center gap-0.5 text-[11px] max-[359px]:text-[10px] leading-[16px] md:text-[12px] md:leading-[18px] font-medium ${sizingClass} ${
                      tag.tone === 'instant'
                        ? 'text-[var(--color-points)]'
                        : 'store-card-muted'
                    }`}
                  >
                    {isSecondary && (
                      <span aria-hidden="true" className="mr-0.5 max-[359px]:mr-0 md:mr-1 opacity-40 select-none shrink-0">
                        ·
                      </span>
                    )}
                    {tag.icon === 'zap' && <Zap className="w-3 h-3 max-[359px]:w-2.5 max-[359px]:h-2.5 shrink-0" aria-hidden="true" />}
                    {tag.icon === 'layers' && <Layers className="w-3 h-3 max-[359px]:w-2.5 max-[359px]:h-2.5 shrink-0 opacity-75" aria-hidden="true" />}
                    <span className={canReserveFixed ? undefined : 'truncate'}>{tag.label}</span>
                  </span>
                )
              })}
            </div>
          )}

          {/* 3. Unified 3-tier seller identity row (wraps cleanly on narrow phone cards or narrow 3-col desktop related cards) */}
          {showSellerRow && (
            <div
              className={`mt-[5px] shrink-0 min-h-[18px] md:min-h-[20px] flex flex-wrap items-center gap-1 md:gap-1.5 min-w-0 ${href ? 'relative z-30' : ''}`}
              data-testid={`store-seller-identity-${product.id}`}
            >
              {isPlatformOwned ? (
                <>
                  <BadgeMark badges={badges} className="merch-badge-list--inline" />
                  {hasPartnerMark && (
                    <MerchantPartnerMark
                      merchantPartner={product.merchandising?.merchantPartner}
                      active={hasPartnerMark}
                      className="shrink-0"
                    />
                  )}
                </>
              ) : hasPartnerMark ? (
                <>
                  {merchantName && (
                    <span className="text-[12px] md:text-[13px] font-medium text-[var(--color-text)] truncate min-w-0">
                      {merchantName}
                    </span>
                  )}
                  {merchantName && (
                    <span aria-hidden="true" className="hidden md:inline-block h-3 w-px bg-[var(--color-border)] shrink-0" />
                  )}
                  <MerchantPartnerMark
                    merchantPartner={product.merchandising?.merchantPartner}
                    active={hasPartnerMark}
                    className="shrink-0"
                  />
                </>
              ) : (
                <span className="inline-flex items-center gap-1 min-w-0 text-[12px] md:text-[13px] font-medium text-[var(--color-text)]">
                  <Store className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />
                  <span className="truncate">{merchantName}</span>
                </span>
              )}
            </div>
          )}

          {/* 4. Dedicated rating & sales social-proof row (strictly 2 items so 320px never overlaps even with 4-digit sales) */}
          <div className="mt-[5px] shrink-0 h-[15px] md:h-[17px] flex flex-nowrap items-center justify-between gap-1 md:gap-2 text-[10.5px] md:text-[12.5px] leading-none min-w-0">
            {hasRating ? (
              <span className="inline-flex items-center gap-0.5 md:gap-1 font-semibold text-[var(--color-text)] tabular-nums whitespace-nowrap shrink-0">
                <Star className="w-3 h-3 md:w-3.5 md:h-3.5 star-filled shrink-0" aria-hidden="true" />
                {product.ratingAvg!.toFixed(1)}
              </span>
            ) : (
              <span className="text-[10.5px] md:text-xs store-card-muted whitespace-nowrap shrink-0">
                暂无评价
              </span>
            )}
            <span className="text-[10.5px] md:text-xs store-card-muted tabular-nums shrink-0 whitespace-nowrap">
              已售 {product.sales}
            </span>
          </div>

          {/* 5. Hairline divider + price, optional originalPrice & stock anchor footer (wraps cleanly on narrow mobile or narrow desktop related cards) */}
          <div className="mt-auto pt-[5px] md:pt-[6px] shrink-0 border-t border-[color-mix(in_srgb,var(--color-border)_65%,transparent)] flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 md:gap-x-2 min-w-0">
            <div className="flex items-baseline gap-0.5 md:gap-1 shrink-0 whitespace-nowrap text-[var(--color-points)]">
              <span
                className="text-[18px] leading-[21px] md:text-[22px] md:leading-[24px] font-bold tracking-tight tabular-nums"
                style={{ fontFeatureSettings: '"tnum" 1' }}
              >
                {product.price.toLocaleString('zh-CN')}
              </span>
              <span className="product-text-readable text-[11px] md:text-[13px] font-medium">
                积分{product.hasPriceRange ? '起' : ''}
              </span>
            </div>
            {hasOriginalPrice && (
              <span className="text-[10px] md:text-[11.5px] leading-tight store-card-muted line-through tabular-nums whitespace-nowrap shrink-0">
                {product.originalPrice!.toLocaleString('zh-CN')}
              </span>
            )}
            <span
              data-testid={`store-stock-${product.id}`}
              data-stock-urgency={isCriticalStock ? 'critical' : isLowStock ? 'low' : 'normal'}
              className={
                isLowStock
                  ? `ml-auto inline-flex items-center gap-1 rounded-full px-1.5 py-[1px] md:px-2 md:py-[2px] text-[10.5px] md:text-[11.5px] leading-tight font-semibold shrink-0 whitespace-nowrap tabular-nums store-stock-pill ${
                      isCriticalStock ? 'store-stock-pill--critical' : ''
                    }`
                  : 'ml-auto text-[11px] md:text-[12.5px] leading-tight shrink-0 whitespace-nowrap tabular-nums store-card-muted'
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
