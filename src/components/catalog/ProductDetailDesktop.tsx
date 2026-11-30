import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ChevronRight, Home } from 'lucide-react'
import type { ProductDetail as Product } from '../../types/product'
import type { ProductTemplateDefinition } from '../../types/catalog'
import { useAppStore } from '../../stores/appStore'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'
import MerchantSupportModal from './MerchantSupportModal'
import { isOfferSoldOut } from './ProductOfferSelector'
import { readAvailabilityStatus } from '../../utils/publicAvailability'
import { offerPeriodSubtitle } from '../../utils/offerPeriodDisplay'
import { useProductFavorite } from '../../hooks/useProductFavorite'
import DesktopDetailContent, {
  type DesktopDetailTab,
} from './productDetail/desktop/DesktopDetailContent'
import DesktopPurchasePanel from './productDetail/desktop/DesktopPurchasePanel'
import './ProductDetailDesktop.css'

const NO_OFFERS: NonNullable<Product['offers']> = []

interface Props {
  product: Product
  gallery: ReactNode
  share: ReactNode
  reviews: ReactNode
  /** Real related products; rendered at the end of the details panel. */
  related?: ReactNode
  template: ProductTemplateDefinition | null
  activeOffer?: NonNullable<Product['offers']>[number]
  selectedOfferId: number | null
  onSelectOffer: (id: number) => void
  onRedeem: () => void
  redeemLabel: string
  purchaseDisabled: boolean
  stockLabel: string
  stockTitle: string
  shortfall?: number
}

type DetailTab = DesktopDetailTab
export default function ProductDetailDesktop({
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
}: Props) {
  const navigate = useNavigate()

  const handleBack = () => {
    // If the user has prior in-app history, use native back to preserve scroll and filters
    if (window.history.state && typeof window.history.state.idx === 'number' && window.history.state.idx > 0) {
      navigate(-1)
    } else {
      // Direct external link / fresh tab entry fallback: navigate to category or store home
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
  const [compareOpen, setCompareOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [tab, setTab] = useState<DetailTab>('details')
  const [offersExpanded, setOffersExpanded] = useState(false)
  const contentRef = useRef<HTMLElement>(null)
  const purchaseRef = useRef<HTMLElement>(null)
  const tabNavRef = useRef<HTMLElement>(null)
  const tabIndicatorRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const nav = tabNavRef.current
    const indicator = tabIndicatorRef.current
    if (!nav || !indicator) return
    const activeEl = nav.querySelector<HTMLElement>('[aria-selected="true"], [aria-current="location"]')
    if (!activeEl) {
      indicator.style.opacity = '0'
      return
    }
    indicator.style.opacity = '1'
    indicator.style.transform = `translateX(${activeEl.offsetLeft}px)`
    indicator.style.width = `${activeEl.offsetWidth}px`
  }, [tab])

  useEffect(() => {
    const updateIndicatorNoAnim = () => {
      const nav = tabNavRef.current
      const indicator = tabIndicatorRef.current
      if (!nav || !indicator) return
      const activeEl = nav.querySelector<HTMLElement>('[aria-selected="true"], [aria-current="location"]')
      if (!activeEl) return
      const prevTransition = indicator.style.transition
      indicator.style.transition = 'none'
      indicator.style.transform = `translateX(${activeEl.offsetLeft}px)`
      indicator.style.width = `${activeEl.offsetWidth}px`
      indicator.style.opacity = '1'
      void indicator.offsetWidth
      indicator.style.transition = prevTransition
    }
    window.addEventListener('resize', updateIndicatorNoAnim)
    const timer = setTimeout(updateIndicatorNoAnim, 50)
    return () => {
      window.removeEventListener('resize', updateIndicatorNoAnim)
      clearTimeout(timer)
    }
  }, [])

  const offers = product.offers ?? NO_OFFERS
  const COLLAPSE_THRESHOLD = 4
  const visibleOffers = useMemo(() => {
    if (offers.length <= COLLAPSE_THRESHOLD || offersExpanded) {
      return offers
    }
    const currentSelectedId = selectedOfferId ?? activeOffer?.id
    const selectedIdx = offers.findIndex((o) => o.id === currentSelectedId)
    if (selectedIdx >= COLLAPSE_THRESHOLD) {
      return [...offers.slice(0, COLLAPSE_THRESHOLD - 1), offers[selectedIdx]]
    }
    return offers.slice(0, COLLAPSE_THRESHOLD)
  }, [offers, offersExpanded, selectedOfferId, activeOffer?.id])
  const price = activeOffer?.price ?? product.price
  const soldOut = !activeOffer || isOfferSoldOut(activeOffer)
  const merchant = product.merchant?.name || 'MoNexus 自营'

  function scrollToSection(section: DetailTab) {
    setTab(section)
    if (typeof contentRef.current?.scrollIntoView === 'function') {
      contentRef.current.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'start',
      })
    }
  }

  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const navbar =
        document.querySelector('[data-testid="app-navbar"]')?.getBoundingClientRect().height ?? 77
      const purchase = purchaseRef.current
      if (purchase) {
        const top = Math.max(navbar + 16, purchase.getBoundingClientRect().top)
        const bottom = Math.min(
          window.innerHeight - 16,
          purchase.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight - 16
        )
        purchase.style.setProperty('--pd-available-height', `${Math.max(280, bottom - top)}px`)
      }
    }
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    update()
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [product.id])

  return (
    <div className="pd-desktop" data-testid="product-desktop">
      <nav className="pd-breadcrumb" aria-label="面包屑导航">
        <button
          type="button"
          className="pd-back-btn"
          onClick={handleBack}
          aria-label="返回上一页"
          title="返回上一页"
        >
          <ArrowLeft size={13} className="pd-back-btn-icon" />
          <span>返回</span>
        </button>

        <span className="pd-breadcrumb-divider" aria-hidden="true" />

        <Link to="/" className="pd-breadcrumb-link">
          <Home size={13} />
          首页
        </Link>
        <ChevronRight size={12} className="pd-breadcrumb-chevron" />
        <Link
          to={`/?category=${encodeURIComponent(product.category?.code || product.type)}`}
          className="pd-breadcrumb-link"
          onClick={() => {
            useAppStore.getState().setStoreCategory(product.category?.code || product.type)
            useAppStore.getState().setStoreQuery('')
          }}
        >
          {product.category?.label || product.type}
        </Link>
        <ChevronRight size={12} className="pd-breadcrumb-chevron" />
        <span className="pd-breadcrumb-current" aria-current="page">
          {product.name}
        </span>
        <div className="pd-share">{share}</div>
      </nav>

      <div className="pd-layout">
        <div className="pd-primary">
          <div className="pd-gallery-slot">{gallery}</div>

          <section className="pd-details" ref={contentRef}>
            <nav className="pd-detail-tabs" aria-label="商品详情栏目" role="tablist" ref={tabNavRef}>
              <span className="pd-tab-indicator" ref={tabIndicatorRef} aria-hidden="true" />
              {(
                [
                  ['details', '商品详情'],
                  ['usage', '使用说明'],
                  ['faq', '常见问题'],
                  ['reviews', `用户评价 (${(product.ratingCount ?? 0).toLocaleString()})`],
                ] as const
              ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    id={`pd-tab-${key}`}
                    aria-controls={`pd-content-${key}`}
                    aria-selected={tab === key}
                    tabIndex={tab === key ? 0 : -1}
                    onKeyDown={(event) => {
                      const buttons = Array.from(tabNavRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
                      const index = buttons.indexOf(event.currentTarget)
                      let next = -1
                      if (event.key === 'ArrowRight') next = (index + 1) % buttons.length
                      else if (event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length
                      else if (event.key === 'Home') next = 0
                      else if (event.key === 'End') next = buttons.length - 1
                      if (next < 0 || !buttons[next]) return
                      event.preventDefault()
                      buttons[next].click()
                      buttons[next].focus({ preventScroll: true })
                    }}
                    aria-current={tab === key ? 'location' : undefined}
                    className={`pd-tab-btn ${tab === key ? 'pd-tab-btn-active' : ''}`}
                    onClick={() => {
                      scrollToSection(key)
                    }}
                  >
                    {label}
                  </button>
                ))}
            </nav>
            <DesktopDetailContent
              product={product}
              reviews={reviews}
              related={related}
              template={template}
              activeOffer={activeOffer}
              tab={tab}
              onOpenSupport={() => setSupportOpen(true)}
            />
          </section>
        </div>

        <DesktopPurchasePanel
          product={product}
          merchant={merchant}
          offers={offers}
          visibleOffers={visibleOffers}
          offersExpanded={offersExpanded}
          collapseThreshold={COLLAPSE_THRESHOLD}
          selectedOfferId={selectedOfferId}
          activeOffer={activeOffer}
          onSelectOffer={onSelectOffer}
          onToggleOffersExpanded={() => setOffersExpanded((v) => !v)}
          onOpenCompare={() => setCompareOpen(true)}
          onOpenSupport={() => setSupportOpen(true)}
          onScrollToReviews={() => scrollToSection('reviews')}
          price={price}
          soldOut={soldOut}
          favorite={favorite}
          onToggleFavorite={toggleFavorite}
          redeemLabel={redeemLabel}
          purchaseDisabled={purchaseDisabled}
          onBuy={onRedeem}
          shortfall={shortfall}
          stockLabel={stockLabel}
          stockTitle={stockTitle}
          sectionRef={purchaseRef}
        />
      </div>

      <MerchantSupportModal
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
        merchantName={merchant}
        productId={product.id}
        onNavigateToFaq={() => {
          scrollToSection('faq')
        }}
      />
      <Dialog open={compareOpen} onOpenChange={setCompareOpen}>
        <DialogContent className="pd-dialog">
          <DialogTitle>套餐对比</DialogTitle>
          <DialogDescription>比较价格与有效期，选择适合自己的套餐。</DialogDescription>
          <div className="pd-compare">
            <table>
              <thead>
                <tr>
                  <th>套餐</th>
                  <th>价格</th>
                  <th>有效期</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {offers.map((offer) => (
                  <tr key={offer.id}>
                    <td>{offer.name}</td>
                    <td>{offer.price} 积分</td>
                    <td>{offerPeriodSubtitle(offer) || '以套餐说明为准'}</td>
                    <td>
                      {isOfferSoldOut(offer)
                        ? '暂不可售'
                        : readAvailabilityStatus(offer) === 'unknown'
                          ? '待确认'
                          : '可选'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
