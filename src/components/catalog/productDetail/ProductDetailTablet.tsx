import { forwardRef, type ReactNode, type Ref } from 'react'
import { ArrowLeft, Check, FileText, MessageCircle } from 'lucide-react'
import { EMPTY_PRODUCT_DETAILS } from '../../../types/catalog'
import ProductSellerByline from './ProductSellerByline'
import ProductSupportButton, { type OpenSupport } from './ProductSupportButton'
import type { SharedPreSalesEntryController } from '../../../hooks/usePreSalesEntry'
import { publicSeller, ratingText } from './publicSeller'
import PointCoin from '../../ui/PointCoin'
import ShopCsPresenceBadge from '../../support/ShopCsPresenceBadge'
import { Skeleton } from '../../ui/Skeleton'
import type { ProductDetail as Product } from '../../../types/product'
import type { ProductTemplateDefinition } from '../../../types/catalog'
import { offerPeriodDetailNote } from '../../../utils/offerPeriodDisplay'
import { formatFileSize } from '../../../utils/formatFileSize'
import RichTextHtml, { sanitizeRichTextHtml } from '../RichTextHtml'
import ProductSpecSections, { listVisibleSpecSections, mergeProductOfferAttributes, titlesFromTemplate } from '../ProductSpecSections'
import ProductOfferSelector from '../ProductOfferSelector'
import FavoriteHeartButton from '../FavoriteHeartButton'
import { ProductShareButton } from '../ProductSharePanel'
import { AUTOMATION_NOTE, deliveryKind, POLICY_NOTE, productAssurances, resolveDisplayFaqs, shortfallText } from './productDetailContent'

const SECTION_SCROLL_MARGIN = 'scroll-mt-[calc(var(--navbar-h)+var(--safe-top)+5.25rem)]'

interface ProductDetailTabletProps {
  product: Product
  gallery: ReactNode
  reviews: ReactNode
  related?: ReactNode
  shareRef: Ref<HTMLButtonElement>

  template: ProductTemplateDefinition | null
  activeOffer?: NonNullable<Product['offers']>[number]
  offers: NonNullable<Product['offers']>
  isMultiSku: boolean
  selectedOfferId: number | null
  onSelectOffer: (id: number) => void
  onRedeem: () => void
  redeemLabel: string
  purchaseDisabled: boolean
  isSoldOut: boolean
  isInsufficient: boolean

  displayPrice: number
  displayOriginalPrice?: number
  stockLabel: string
  stockTitle: string
  shortfall: number

  isLoggedIn: boolean
  userPoints: number
  favorite: boolean

  fileDeliverySize?: number | null
  deliveryTemplate: NonNullable<NonNullable<Product['offers']>[number]['deliveryFields']>

  highlights: string[]

  onBack: () => void
  onGoEarnPoints: () => void
  onToggleFavorite: () => void
  onOpenShare: () => void
  onOpenSupport: OpenSupport
  preSalesEntry?: SharedPreSalesEntryController
}

/**
 * 768px – 1023px mid-screen product detail layout.
 *
 * The purchase CTA measurement target is the real `inflow-buy-card` element:
 * the parent's ref is attached via forwardRef so its scroll/ResizeObserver
 * logic keeps measuring the same node without an extra wrapper.
 */
const ProductDetailTablet = forwardRef<HTMLDivElement, ProductDetailTabletProps>(
  function ProductDetailTablet(
    {
      product,
      gallery,
      reviews,
      related,
      shareRef,
      template,
      activeOffer,
      offers,
      isMultiSku,
      selectedOfferId,
      onSelectOffer,
      onRedeem,
      redeemLabel,
      purchaseDisabled,
      isSoldOut,
      isInsufficient,
      displayPrice,
      displayOriginalPrice,
      stockLabel,
      stockTitle,
      shortfall,
      isLoggedIn,
      userPoints,
      favorite,
      fileDeliverySize,
      deliveryTemplate,
      highlights,
      onBack,
      onGoEarnPoints,
      onToggleFavorite,
      onOpenShare,
      onOpenSupport,
      preSalesEntry,
    },
    inflowCardRef,
  ) {
    const seller = publicSeller(product)
    const rating = ratingText('商品', product)
    const faq = resolveDisplayFaqs(product.details?.faq, activeOffer, seller)
    const details = { ...EMPTY_PRODUCT_DETAILS, ...product.details, faq: faq.items }
    const specRows = mergeProductOfferAttributes(product.attributes, activeOffer?.attributes, {
      productOrder: template?.ui.productOrder,
      offerOrder: template?.ui.offerOrder,
      titles: titlesFromTemplate(template),
      enumLabels: template?.ui.enumLabels,
    })

    const specNav = listVisibleSpecSections({
      specRows,
      details,
      assurance: product.assurance,
    })

    const hasIntro = Boolean(sanitizeRichTextHtml(product.richDescription))
    const navSections = [
      ...(hasIntro ? [{ id: 'product-section-intro', label: '介绍' }] : []),
      ...specNav,
      { id: 'product-section-reviews', label: '评价' },
    ]
    const showSectionNav = hasIntro || specNav.length > 0

    const assurances = productAssurances(activeOffer, product.details?.afterSalesInstructions, seller)
    return (
      <>
        {/* Top Bar: Back, Favorite & Share */}
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 text-xs sm:text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors font-medium cursor-pointer min-h-[44px]"
          >
            <ArrowLeft className="w-4 h-4" /> 返回商店
          </button>

          <div className="flex items-center gap-2">
            <FavoriteHeartButton
              type="button"
              favorite={favorite}
              onClick={onToggleFavorite}
              size={16}
              ariaLabel={favorite ? '已收藏' : '收藏'}
              className={`w-9 h-9 rounded-lg border transition-colors ${
                favorite
                  ? 'border-rose-200 bg-rose-50 text-rose-500 dark:bg-rose-950/30 dark:border-rose-900/40 dark:text-rose-400'
                  : 'border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface)]'
              }`}
            />

            <ProductShareButton ref={shareRef} variant="page" onClick={onOpenShare} />
          </div>
        </div>

        {/* Header-First SPU Hierarchy: Placed ABOVE gallery and checkout sidebar on all viewports */}
        <header className="mb-5 sm:mb-6 space-y-2 border-b border-[var(--color-border)] pb-4">
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="font-bold px-2.5 py-0.5 rounded-full bg-[var(--color-primary-tint)] text-[var(--color-primary)]">
              {product.type}
            </span>
            {rating && <span className="text-[var(--color-text-muted)] font-medium" data-testid="rating-summary">{rating}</span>}
          </div>

          <h1 className="product-text-readable text-[22px] sm:text-3xl lg:text-3xl font-bold text-[var(--color-text)] tracking-tight leading-snug min-w-0">
            {product.name}
          </h1>
          <ProductSellerByline product={product} layout="tablet" />

          <p className="product-text-readable text-xs sm:text-sm text-[var(--color-text-muted)] leading-relaxed max-w-3xl">
            {product.description?.trim() || '请先核对套餐和交付说明。'}
          </p>
        </header>

        {/* Main Dual-Column Content Grid */}
        <div className="flex flex-col lg:flex-row gap-8 items-start">
          {/* Left Column: Gallery & Rich Content Area */}
          <div className="flex-1 min-w-0 w-full space-y-8">
            {/* Gallery with Balanced Aspect Ratio and Single Clean Border Card */}
            {gallery}

            {/* Mobile / Mid-screen In-Flow Offer Selector & Disclosures (< 1024px) */}
            <div className="lg:hidden space-y-4">
              {isMultiSku && (
                <ProductOfferSelector
                  offers={offers}
                  selectedOfferId={selectedOfferId}
                  onSelectOffer={onSelectOffer}
                />
              )}

              {/* In-flow Quick Spec Note on Mobile */}
              {activeOffer && offerPeriodDetailNote(activeOffer) && (
                <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="validity-days-preview">
                  <span className="text-[var(--color-text-muted)] font-bold">规格说明：</span>
                  <span className="px-2 py-0.5 rounded border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text)] font-medium">
                    {offerPeriodDetailNote(activeOffer)!.title}
                  </span>
                  <span className="text-[var(--color-text-muted)]">
                    {offerPeriodDetailNote(activeOffer)!.hint}
                  </span>
                </div>
              )}

              {/* Delivery Disclosures (< 1024px) */}
              <>
                {fileDeliverySize !== undefined && (
                  <div
                    className="text-xs text-[var(--color-text-muted)] flex items-center gap-1.5"
                    data-testid="file-delivery-preview"
                  >
                    <span className="font-bold text-[var(--color-text)]">交付形态：</span>
                    <span>
                      文件交付
                      {fileDeliverySize != null ? ` · 约 ${formatFileSize(fileDeliverySize)}` : ''}
                    </span>
                  </div>
                )}
                {deliveryTemplate.length > 0 && (
                  <div
                    className="text-xs text-[var(--color-text-muted)] space-y-1.5"
                    data-testid="delivery-template-preview"
                  >
                    <span className="font-bold text-[var(--color-text)] block">包含交付字段：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {deliveryTemplate.map((field) => (
                        <span
                          key={field.key}
                          className="px-2 py-0.5 rounded border border-[var(--color-border)] bg-[var(--color-background)] text-[11px] text-[var(--color-text)] font-medium"
                        >
                          {field.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {deliveryKind(activeOffer) === 'provision' && (
                  <p className="text-xs text-[var(--color-text-muted)] leading-relaxed" data-testid="auto-provision-disclosure">
                    {AUTOMATION_NOTE}
                  </p>
                )}
              </>

              {/* In-flow Purchase Module for Mid-screen (768px – 1023px) */}
              <div
                ref={inflowCardRef}
                className="hidden md:block p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)] shadow-sm space-y-3"
                data-testid="inflow-buy-card"
              >
                <div className="flex items-baseline justify-between">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] block">
                      兑换需要
                    </span>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span className="product-text-readable text-2xl sm:text-3xl font-bold text-[var(--color-points)] flex items-center gap-1.5 tabular-nums">
                        <PointCoin className="w-6 h-6 shrink-0" />
                        <span>{displayPrice.toLocaleString('zh-CN')}</span>
                        <span className="text-sm font-normal text-[var(--color-text-muted)]">积分</span>
                      </span>
                      {displayOriginalPrice && displayOriginalPrice > displayPrice && (
                        <span className="text-xs text-[var(--color-text-muted)] line-through ml-1">
                          {displayOriginalPrice.toLocaleString('zh-CN')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs text-[var(--color-text-muted)]">
                  <span>
                    {stockTitle}: <strong className="text-[var(--color-text)]">{stockLabel}</strong>
                  </span>
                  <span>
                    已售: <strong className="text-[var(--color-text)]">{product.sales}</strong>
                  </span>
                  {isLoggedIn && (
                    <span>
                      余额: <strong className="text-[var(--color-text)]">{userPoints.toLocaleString('zh-CN')}</strong>
                    </span>
                  )}
                </div>

                {isLoggedIn && isInsufficient && !isSoldOut && (
                  <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-xs flex items-center justify-between">
                    <span role="status" data-testid="product-points-shortfall">积分余额不足，{shortfallText(shortfall)}</span>
                    <button
                      type="button"
                      onClick={onGoEarnPoints}
                      className="font-bold underline hover:opacity-80 cursor-pointer"
                    >
                      去赚积分
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-2.5">
                  {preSalesEntry?.loading ? (
                    <div
                      role="status"
                      aria-label="正在加载客服入口"
                      aria-busy="true"
                      data-testid="presales-entry-skeleton"
                      className="h-[44px] w-[112px] shrink-0"
                    >
                      <Skeleton className="w-full h-full rounded-xl" />
                    </div>
                  ) : preSalesEntry?.available ? (
                    <button
                      type="button"
                      onClick={preSalesEntry.openPreSales}
                      data-testid="presales-entry-button"
                      aria-label={preSalesEntry.resolvedConvNo ? '客服，继续售前咨询' : '客服，售前咨询'}
                      className="btn-secondary min-w-[112px] w-auto min-h-[44px] px-2.5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 text-[var(--color-primary)] border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] hover:bg-[var(--color-primary-tint-strong)]"
                    >
                      <MessageCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>客服</span>
                      {preSalesEntry.aiEnabled && (
                        <span className="rounded-full bg-[var(--color-surface)] border border-[var(--color-primary-border-subtle)] px-1.5 py-0.5 text-[10px] font-bold leading-none text-[var(--color-primary)]" aria-hidden="true">
                          AI
                        </span>
                      )}
                      <ShopCsPresenceBadge
                        shopCsStatus={preSalesEntry.shopCsStatus}
                        aiEnabled={preSalesEntry.aiEnabled}
                        variant="compact"
                      />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onRedeem}
                    disabled={purchaseDisabled}
                    data-testid="inflow-buy-cta"
                    className={
                      isLoggedIn && isSoldOut
                        ? 'flex-1 py-3 px-4 rounded-xl text-sm font-bold opacity-60 cursor-not-allowed bg-[var(--color-border)] text-[var(--color-text-muted)]'
                        : isLoggedIn && isInsufficient
                          ? 'flex-1 btn-secondary py-3 px-4 rounded-xl text-sm font-bold'
                          : 'flex-1 btn-cta py-3 px-4 rounded-xl text-sm font-bold shadow'
                    }
                  >
                    {redeemLabel}
                  </button>
                </div>
              </div>
            </div>

            <section aria-label="服务保障" className="p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)] space-y-3 text-xs text-[var(--color-text-muted)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-[var(--color-text)]">服务保障</h2>
                <ProductSupportButton onClick={onOpenSupport} />
              </div>
              <ul className="space-y-2" data-testid="product-assurances">
                {assurances.map(({ icon: Icon, title, note }) => (
                  <li key={title} className="flex items-start gap-2 leading-relaxed">
                    <Icon className="w-4 h-4 mt-0.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
                    <span>
                      <strong className="text-[var(--color-text)]">{title}</strong> · {note}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="pt-2 border-t border-[var(--color-border)] text-[11px]">{POLICY_NOTE}</div>
            </section>

            {/* Section Navigation Tabs */}
            {showSectionNav && (
              <nav
                aria-label="商品章节"
                data-testid="product-section-nav"
                className="sticky top-[var(--navbar-current-h)] z-20 -mx-4 md:-mx-8 border-y border-[var(--color-border)] bg-[var(--color-surface)] backdrop-blur-md"
              >
                <div className="flex max-md:gap-3 md:gap-6 px-4 md:px-8 max-md:py-2 md:py-3 overflow-x-auto hide-scrollbar whitespace-nowrap">
                  {navSections.map((section) => (
                    <a
                      key={section.id}
                      href={`#${section.id}`}
                      className="shrink-0 text-xs md:text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-primary)] min-h-[40px] inline-flex items-center"
                    >
                      {section.label}
                    </a>
                  ))}
                </div>
              </nav>
            )}

            {/* Highlights List */}
            {highlights.length > 0 && (
              <ul
                className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)]"
                data-testid="product-highlights"
              >
                {highlights.map((item, index) => (
                  <li
                    key={`${item}-${index}`}
                    className="flex items-start gap-2 text-xs sm:text-sm text-[var(--color-text)]"
                  >
                    <Check
                      className="w-4 h-4 mt-0.5 shrink-0 text-[var(--color-primary)]"
                      aria-hidden="true"
                    />
                    <span className="break-words font-medium">{item}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Rich Intro Description */}
            {hasIntro ? (
              <section
                id="product-section-intro"
                className={SECTION_SCROLL_MARGIN}
                data-testid="product-section-intro"
              >
                <h3 className="font-heading text-base sm:text-lg font-bold mb-4 flex items-center gap-2 text-[var(--color-text)] uppercase tracking-wider">
                  <FileText className="w-5 h-5 text-[var(--color-primary)]" /> 介绍
                </h3>
                <RichTextHtml
                  html={product.richDescription}
                  className="rich-text text-[var(--color-text)] leading-loose space-y-4 text-sm md:text-base bg-[var(--color-surface)] p-4 sm:p-6 md:p-8 rounded-2xl border border-[var(--color-border)] shadow-sm"
                />
              </section>
            ) : null}

            {/* Specifications Table */}
            <ProductSpecSections
              productAttributes={product.attributes}
              offerAttributes={activeOffer?.attributes}
              details={details}
              platformFaq={faq.source === 'platform'}
              assurance={product.assurance}
              productOrder={template?.ui.productOrder}
              offerOrder={template?.ui.offerOrder}
              titles={titlesFromTemplate(template)}
              enumLabels={template?.ui.enumLabels}
            />

            {related}

            {/* Customer Reviews Section */}
            {reviews}
          </div>
        </div>
      </>
    )
  },
)

export default ProductDetailTablet
