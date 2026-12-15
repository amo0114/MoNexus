import { useRef, useState, type ComponentProps } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import type { CheckoutPointSplit } from '../../lib/pointBuckets'
import type ProductDetailDesktop from './ProductDetailDesktop'
import { useAppStore } from '../../stores/appStore'
import StarRating from '../ui/StarRating'
import MerchantSupportModal from './MerchantSupportModal'
import { isOfferSoldOut } from './ProductOfferSelector'
import { useProductFavorite } from '../../hooks/useProductFavorite'
import MobileOfferPanel from './productDetail/mobile/MobileOfferPanel'
import MobileMerchantSection from './productDetail/mobile/MobileMerchantSection'
import MobileDetailContent from './productDetail/mobile/MobileDetailContent'
import MobilePurchaseBar from './productDetail/mobile/MobilePurchaseBar'
import MobileSkuSheet from './productDetail/mobile/MobileSkuSheet'
import { stockText } from './productDetail/productDetailContent'
import { readAvailabilityStatus } from '../../utils/publicAvailability'
import './ProductDetailMobile.css'

type Props = ComponentProps<typeof ProductDetailDesktop> & {
  pointSplit?: Pick<CheckoutPointSplit, 'generalPointsUsed' | 'checkinPointsUsed'>
  onViewRecentOrder?: () => void
}
const sections = [
  ['details', '商品详情'],
  ['usage', '使用说明'],
  ['faq', '常见问题'],
  ['reviews', '用户评价'],
] as const
type Section = (typeof sections)[number][0]

export default function ProductDetailMobile({
  product,
  gallery,
  share,
  reviews,
  related,
  template,
  activeOffer,
  selectedOfferId,
  onSelectOffer,
  onRedeem,
  redeemLabel,
  purchaseDisabled,
  stockLabel,
  stockTitle,
  shortfall = 0,
  pointSplit,
  onViewRecentOrder,
}: Props) {
  const navigate = useNavigate()

  const handleBack = () => {
    if (window.history.state && typeof window.history.state.idx === 'number' && window.history.state.idx > 0) {
      navigate(-1)
    } else {
      const categoryCode = product.category?.code || product.type
      if (categoryCode) {
        useAppStore.getState().setStoreCategory(categoryCode)
        useAppStore.getState().setStoreQuery('')
        navigate(`/?category=${encodeURIComponent(categoryCode)}`)
      } else {
        navigate('/')
      }
    }
  }

  const { favorite, toggle: toggleFavorite } = useProductFavorite(product.id, true)
  const [skuDrawerOpen, setSkuDrawerOpen] = useState(false)
  const [skuInstantClose, setSkuInstantClose] = useState(false)
  const changeOfferBtnRef = useRef<HTMLButtonElement>(null)
  const skuConfirmingRef = useRef(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [section, setSection] = useState<Section>('details')
  const [slideDirection, setSlideDirection] = useState<'forward' | 'backward'>('forward')
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const activeSectionIdx = sections.findIndex(([k]) => k === section)
  const rootRef = useRef<HTMLDivElement>(null)
  const offers = product.offers ?? []
  const soldOut = !activeOffer || isOfferSoldOut(activeOffer)
  const price = activeOffer?.price ?? product.price
  const originalPrice = activeOffer?.originalPrice
  const merchantObj = product.merchant
  const merchantName = merchantObj?.name || 'MoNexus 自营'
  const avatarUrl = merchantObj?.logoUrl || merchantObj?.avatarUrl
  const initial = merchantName.trim().charAt(0) || '商'
  const primaryTitle = merchantObj?.title || (merchantObj ? '商家服务' : '平台自营')
  const merchant = merchantName
  const money = (value: number) => `${value.toLocaleString()} 积分`

  // Display the same estimate for the selected offer in both surfaces. The modal uses a fresh server quote.
  const pointSummary = pointSplit ? (
    <div className="pm-point-summary" role="status">
      <span>
        预计抵 {pointSplit.checkinPointsUsed.toLocaleString('zh-CN')} 纽粒，需 {pointSplit.generalPointsUsed.toLocaleString('zh-CN')} 通用积分
      </span>
      {shortfall > 0 && <strong>还差 {shortfall.toLocaleString('zh-CN')} 通用积分</strong>}
    </div>
  ) : null
  // After order success the bar switches to viewing the completed order; the SKU sheet still starts a new purchase.
  const barPointSummary = onViewRecentOrder ? null : pointSummary
  const barShortfall = onViewRecentOrder ? 0 : shortfall

  function goToSection(key: Section) {
    if (key === section) {
      const tabsEl = rootRef.current?.querySelector('.pm-tabs')
      if (tabsEl) {
        const rect = tabsEl.getBoundingClientRect()
        const navbarH = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--navbar-current-h') || '77'
        )
        if (rect.top < navbarH - 6) {
          const targetY = window.scrollY + rect.top - navbarH
          window.scrollTo({
            top: Math.max(0, targetY),
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          })
        }
      }
      return
    }

    const curIdx = sections.findIndex(([k]) => k === section)
    const newIdx = sections.findIndex(([k]) => k === key)
    setSlideDirection(newIdx >= curIdx ? 'forward' : 'backward')
    setSection(key)

    const tabsEl = rootRef.current?.querySelector('.pm-tabs')
    if (tabsEl) {
      const rect = tabsEl.getBoundingClientRect()
      const navbarH = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--navbar-current-h') || '77'
      )
      if (rect.top < navbarH - 6 || rect.top > window.innerHeight * 0.6) {
        const targetY = window.scrollY + rect.top - navbarH
        window.scrollTo({
          top: Math.max(0, targetY),
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        })
      }
    }
  }

  function handleTabKeyDown(e: React.KeyboardEvent, index: number) {
    let nextIndex = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % sections.length
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + sections.length) % sections.length
    } else if (e.key === 'Home') {
      nextIndex = 0
    } else if (e.key === 'End') {
      nextIndex = sections.length - 1
    }
    if (nextIndex >= 0) {
      e.preventDefault()
      const nextKey = sections[nextIndex][0]
      goToSection(nextKey)
      const nextTabEl = rootRef.current?.querySelector<HTMLButtonElement>(`#pm-tab-${nextKey}`)
      nextTabEl?.focus()
    }
  }

  function handleTouchStart(e: React.TouchEvent) {
    if (e.touches.length === 1) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
      }
    }
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (!touchStartRef.current || e.changedTouches.length === 0) return
    const touchEnd = e.changedTouches[0]
    const deltaX = touchEnd.clientX - touchStartRef.current.x
    const deltaY = touchEnd.clientY - touchStartRef.current.y
    touchStartRef.current = null

    if (Math.abs(deltaX) > 48 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3) {
      const curIdx = sections.findIndex(([k]) => k === section)
      if (deltaX < 0) {
        if (curIdx < sections.length - 1) {
          goToSection(sections[curIdx + 1][0])
        }
      } else {
        if (curIdx > 0) {
          goToSection(sections[curIdx - 1][0])
        }
      }
    }
  }

  return (
    <div className={barPointSummary ? 'pm-detail pm-with-point-summary' : 'pm-detail'} data-testid="product-mobile" ref={rootRef}>
      <section className="pm-opening">
        <div className="pm-gallery" data-has-video={product.promoVideo ? 'true' : undefined}>
          {gallery}
          <div className="pm-gallery-tools">
            <button
              type="button"
              className="pm-back-btn"
              onClick={handleBack}
              aria-label="返回上一页"
              title="返回上一页"
            >
              <ArrowLeft size={18} />
            </button>
            <div className="pm-gallery-actions">
              {share}
            </div>
          </div>
        </div>
        <div className="pm-overview">
          <h1>{product.name}</h1>
          <div className="pm-price-block">
            <div className="pm-price" data-testid="mobile-price">
              <strong>{money(price)}</strong>
              {originalPrice != null && originalPrice > price && <del>{money(originalPrice)}</del>}
              {offers.length > 1 && <span>{activeOffer?.name || '暂无可售套餐'}</span>}
            </div>
            <p className="pm-stock" data-testid="product-stock">
              <i
                data-soldout={soldOut}
                data-pending={!!activeOffer && readAvailabilityStatus(activeOffer) === 'unknown'}
              />
              {stockText(soldOut, stockTitle, stockLabel)}
            </p>
          </div>
          <div className="pm-meta-row">
            <div className="pm-badges">
              <span title={product.type}>{product.type}</span>
            </div>
            <button
              type="button"
              className="pm-rating"
              data-testid="rating-summary"
              onClick={() => goToSection('reviews')}
            >
              {(product.ratingCount ?? 0) > 0 && (
                <>
                  <StarRating value={product.ratingAvg ?? 0} />
                  <strong>{(product.ratingAvg ?? 0).toFixed(1)}</strong>
                  <span>({(product.ratingCount ?? 0).toLocaleString()} 条评价)</span>
                  <i />
                </>
              )}
              <span>已售 {(product.sales ?? 0).toLocaleString()}</span>
            </button>
          </div>
          {product.description ? <p className="pm-description">{product.description}</p> : null}
        </div>
      </section>

      <MobileOfferPanel
        product={product}
        offers={offers}
        activeOffer={activeOffer}
        selectedOfferId={selectedOfferId}
        onSelectOffer={onSelectOffer}
        money={money}
      />

      <MobileMerchantSection
        product={product}
        activeOffer={activeOffer}
        merchantName={merchantName}
        avatarUrl={avatarUrl}
        initial={initial}
        primaryTitle={primaryTitle}
        onOpenSupport={() => setSupportOpen(true)}
      />

      <div className="pm-content">
        <nav
          className="pm-tabs"
          aria-label="商品详情栏目"
          data-testid="product-section-nav"
          role="tablist"
        >
          {sections.map(([key, label], idx) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`pm-tab-${key}`}
              aria-controls={`pm-${key}`}
              aria-selected={section === key}
              aria-current={section === key ? 'location' : undefined}
              tabIndex={section === key ? 0 : -1}
              className={`pm-tab-btn ${section === key ? 'pm-tab-btn-active' : ''}`}
              onClick={() => goToSection(key)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {label}
            </button>
          ))}
          <span
            className="pm-tabs-indicator"
            aria-hidden="true"
            style={{ '--active-tab-idx': activeSectionIdx } as React.CSSProperties}
          />
        </nav>

        <div
          className="pm-tab-panels"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <div
            key={section}
            className={`pm-tab-panel pm-tab-panel-enter-${slideDirection}`}
            role="tabpanel"
            id={`pm-${section}`}
            aria-labelledby={`pm-tab-${section}`}
            tabIndex={-1}
          >
            <MobileDetailContent
              section={section}
              product={product}
              reviews={reviews}
              related={related}
              template={template}
              activeOffer={activeOffer}
              onOpenSupport={() => setSupportOpen(true)}
            />
          </div>
        </div>
      </div>

      <MobilePurchaseBar
        favorite={favorite}
        onToggleFavorite={toggleFavorite}
        offers={offers}
        activeOffer={activeOffer}
        shortfall={barShortfall}
        pointSummary={barPointSummary}
        price={price}
        money={money}
        redeemLabel={redeemLabel}
        purchaseDisabled={purchaseDisabled}
        onBuy={onRedeem}
        onViewRecentOrder={onViewRecentOrder}
        onOpenSupport={() => setSupportOpen(true)}
        onChangeOffer={() => {
          setSkuInstantClose(false)
          setSkuDrawerOpen(true)
        }}
        changeOfferRef={changeOfferBtnRef}
      />

      {/* Mobile SKU Drawer / Bottom Sheet */}
      <MobileSkuSheet
        open={skuDrawerOpen}
        instantClose={skuInstantClose}
        onOpenChange={(next) => {
          if (next) setSkuInstantClose(false)
          setSkuDrawerOpen(next)
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // A confirmation may open checkout; do not steal its focus.
          if (!skuConfirmingRef.current) changeOfferBtnRef.current?.focus({ preventScroll: true })
          skuConfirmingRef.current = false
        }}
        productName={product.name}
        stockLabel={stockLabel}
        stockTitle={stockTitle}
        offers={offers}
        activeOffer={activeOffer}
        selectedOfferId={selectedOfferId}
        onSelectOffer={onSelectOffer}
        price={price}
        money={money}
        shortfall={shortfall}
        pointSummary={pointSummary}
        redeemLabel={redeemLabel}
        purchaseDisabled={purchaseDisabled}
        onConfirm={() => {
          skuConfirmingRef.current = true
          setSkuInstantClose(true)
          setSkuDrawerOpen(false)
          onRedeem()
        }}
      />
      <MerchantSupportModal
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
        merchantName={merchant}
        productId={product.id}
        onNavigateToFaq={() => goToSection('faq')}
      />
    </div>
  )
}
