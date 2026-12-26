import type { ProductDetail as Product } from '../types/product'
import { useRecommendationTracking } from '../hooks/useRecommendationTracking'
import { useProductCheckout } from './productDetail/useProductCheckout'
import { checkoutIntentExpired } from './productDetail/checkoutIntent'
import { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { Heart, ShieldCheck, Info, Zap, SearchX, MessageCircle } from 'lucide-react'
import PointCoin from '../components/ui/PointCoin'
import { Skeleton } from '../components/ui/Skeleton'
import ErrorState from '../components/ui/ErrorState'
import StatusPage from '../components/ui/StatusPage'
import { catalogApi, getPublicProductDetail } from '../api/catalog'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { captureException } from '../lib/errorReporter'
import { productCheckoutReturn } from '../utils/productCheckoutReturn'
import { navigateBackFromProduct } from '../utils/supportReturnNavigation'
import { parsePositiveId } from '../components/merchant/workbench/navigation'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { computeCheckoutPointSplit } from '../lib/pointBuckets'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useRecordBrowsingHistory } from '../hooks/useBrowsingHistory'
import { usePageView } from '../hooks/usePageView'
import { useProductFavorite } from '../hooks/useProductFavorite'
import { usePreSalesEntry } from '../hooks/usePreSalesEntry'
import { useProductRecommendations } from '../hooks/useProductRecommendations'
import ProductSupportButton, { type OpenSupport } from '../components/catalog/productDetail/ProductSupportButton'
import { publicSeller } from '../components/catalog/productDetail/publicSeller'
import MerchantSupportModal from '../components/catalog/MerchantSupportModal'
import ShopCsPresenceBadge from '../components/support/ShopCsPresenceBadge'
import PurchaseModal from '../components/PurchaseModal'
import SuccessModal from '../components/SuccessModal'
import ProductImageLightbox from '../components/ProductImageLightbox'
import {
  getProductReviews,
  markReviewHelpful,
  unmarkReviewHelpful,
  type ReviewItem,
} from '../api/reviews'
import {
  getReviewErrorMessage,
  type ProductReviewSummary,
} from '../domain/reviews'
import { useIsMobileViewport, useIsDesktopViewport } from '../hooks/useMediaQuery'
import ProductDetailGallery from '../components/catalog/productDetail/ProductDetailGallery'
import ProductReviewList, { type ReviewReportRequest } from '../components/catalog/productDetail/ProductReviewList'
import ProductReviewSummaryCard, {
  DEFAULT_REVIEW_FILTERS,
  hasActiveReviewFilters,
  type ProductReviewFilterState,
} from '../components/catalog/productDetail/ProductReviewSummaryCard'
import ReportReviewDialog from '../components/reviews/ReportReviewDialog'
import ProductSharePanel, { ProductShareButton } from '../components/catalog/ProductSharePanel'
import { isOfferSoldOut } from '../components/catalog/ProductOfferSelector'
import { readAvailabilityStatus } from '../utils/publicAvailability'
import type { Offer } from '../types/merchant'
import type { ProductTemplateDefinition } from '../types/catalog'
import ProductDetailDesktop from '../components/catalog/ProductDetailDesktop'
import ProductDetailMobile from '../components/catalog/ProductDetailMobile'
import ProductDetailTablet from '../components/catalog/productDetail/ProductDetailTablet'
import { ProductDetailSkeleton } from '../components/catalog/ProductDetailSkeleton'
import RelatedProductsSection from '../components/catalog/productDetail/RelatedProductsSection'

const SECTION_SCROLL_MARGIN = 'scroll-mt-[calc(var(--navbar-h)+var(--safe-top)+5.25rem)]'

function getNavbarHeight(): number {
  if (typeof window === 'undefined') return 64
  const navVal = getComputedStyle(document.documentElement).getPropertyValue('--navbar-current-h')
  const parsed = parseFloat(navVal)
  if (!isNaN(parsed) && parsed > 0) return parsed
  const header = document.querySelector('header')
  if (header) {
    const h = header.getBoundingClientRect().height
    if (h > 0) return h
  }
  return 64
}

export default function ProductDetailPage() {
  const { id } = useParams<{ id: string }>()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const currentOrderSessionKey = useAuthStore(getAuthSessionScopeKey)

  return <ProductDetailVisit
    key={JSON.stringify([id, isLoggedIn, authEpoch, currentOrderSessionKey])}
    id={id}
    isLoggedIn={isLoggedIn}
    currentOrderSessionKey={currentOrderSessionKey}
  />
}

function ProductDetailVisit({ id, isLoggedIn, currentOrderSessionKey }: {
  id: string | undefined
  isLoggedIn: boolean
  currentOrderSessionKey: string | null
}) {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const showToast = useAppStore((s) => s.showToast)
  const user = useAuthStore((s) => s.user)
  const historyEnabled = useAppStore(s => s.registry?.capabilities?.browsingHistory === true)
  const userPoints = user?.points ?? 0
  const isMobileViewport = useIsMobileViewport()
  const isDesktopViewport = useIsDesktopViewport()

  const routeProductId = parsePositiveId(id ?? null)
  const [loadedProduct, setProduct] = useState<Product | null>(null)
  const product = loadedProduct?.id === routeProductId ? loadedProduct : null
  const productId = product?.id
  const [loading, setLoading] = useState(true)
  const [loginRequired, setLoginRequired] = useState(false)
  const [loadOutcome, setLoadOutcome] = useState<'ready' | 'not_found' | 'error'>('ready')
  const [loadErrorMessage, setLoadErrorMessage] = useState('')
  const [retryNonce, setRetryNonce] = useState(0)
  const [selectedOfferId, setSelectedOfferId] = useState<number | null>(null)
  const [paidAccountLinkId, setPaidAccountLinkId] = useState(searchParams.get('xboardAccountLinkId') ?? '')
  useEffect(() => { setPaidAccountLinkId(searchParams.get('xboardAccountLinkId') ?? '') }, [id, searchParams])
  // Keeps the selected paid-reset account in checkout return links (login redirect).
  const handlePreviewQueryChange = useCallback(
    (query: Record<string, string>) => setPaidAccountLinkId(query.xboardAccountLinkId ?? ''),
    [],
  )

  usePageView(`/product/${id}`, !loading && !loginRequired && product?.id === Number(id))
  useRecordBrowsingHistory(!loading && !loginRequired && loadOutcome === 'ready' ? productId : undefined,
    currentOrderSessionKey, historyEnabled && isLoggedIn && user?.role !== 'admin')

  // Bumped on every detail load (route change, return to the same product, reload), so async
  // work started during one page visit (post-purchase refresh) never overwrites a later visit.
  const detailVisitRef = useRef(0)
  useLayoutEffect(() => () => { detailVisitRef.current += 1 }, [])
  const recommendations = useProductRecommendations(routeProductId, true)
  const recommendationTracker = useRecommendationTracking(recommendations.status === 'ready' ? recommendations.tracking?.listToken : undefined)

  const checkout = useProductCheckout({
    routeId: id,
    product,
    selectedOfferId,
    isMobileViewport,
    detailVisitRef,
    onProductRefreshed: setProduct,
  })
  const { activeOrderSuccess, pendingIntent } = checkout
  const [activeImage, setActiveImage] = useState(0)
  // Layout branches remount the gallery on rotation / breakpoint changes.
  // Keep media selection here so choosing an image cannot restart the video.
  const [videoActive, setVideoActive] = useState(true)
  useEffect(() => { setVideoActive(true) }, [product?.id, product?.promoVideo?.assetId])
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const supportTrigger = useRef<HTMLButtonElement | null>(null)
  const openSupport: OpenSupport = event => {
    supportTrigger.current = event.currentTarget
    setSupportOpen(true)
  }
  const { favorite, toggle: toggleFavorite } = useProductFavorite(product?.id ?? 0, true)
  const desktopShareRef = useRef<HTMLButtonElement>(null)
  const mobileShareRef = useRef<HTMLButtonElement>(null)

  const preSalesPrice = useMemo(() => {
    if (!product) return 0
    const list = product.offers ?? []
    const chosen = list.length > 1
      ? (list.find((o) => o.id === selectedOfferId) ?? list[0])
      : list[0]
    return chosen?.price ?? product.price
  }, [product, selectedOfferId])

  const preSalesProduct = useMemo(
    () => (product?.merchant?.id != null
      ? {
          id: product.id,
          name: product.name,
          imageUrl: product.imageUrl ?? null,
          price: preSalesPrice,
        }
      : null),
    [product?.id, product?.name, product?.imageUrl, product?.merchant?.id, preSalesPrice],
  )

  const preSalesEntry = usePreSalesEntry({
    productId: routeProductId ?? undefined,
    product: preSalesProduct,
    retryKey: retryNonce,
    enabled:
      routeProductId != null
      && !loginRequired
      && loadOutcome === 'ready'
      && (product == null || product.merchant?.id != null),
  })

  const [reviews, setReviews] = useState<ReviewItem[]>([])
  const [reviewTotal, setReviewTotal] = useState(0)
  const [reviewSummary, setReviewSummary] = useState<ProductReviewSummary | null>(null)
  const [reviewFilters, setReviewFilters] = useState<ProductReviewFilterState>(DEFAULT_REVIEW_FILTERS)
  const [reviewPage, setReviewPage] = useState(1)
  const [reviewError, setReviewError] = useState(false)
  const [reviewLoading, setReviewLoading] = useState(false)
  const [reviewAttempt, setReviewAttempt] = useState(0)
  const [votingReviewIds, setVotingReviewIds] = useState<Set<number>>(() => new Set())
  const [reportTarget, setReportTarget] = useState<ReviewReportRequest | null>(null)
  const [templates, setTemplates] = useState<ProductTemplateDefinition[]>([])
  const inflowCardRef = useRef<HTMLDivElement>(null)
  const [midScreenScrolledPast, setMidScreenScrolledPast] = useState(false)

  useEffect(() => {
    if (isMobileViewport || isDesktopViewport) {
      setMidScreenScrolledPast(false)
      return
    }

    const checkPosition = () => {
      const el = inflowCardRef.current
      if (!el) return
      const navHeight = getNavbarHeight()
      const cardRect = el.getBoundingClientRect()
      const cta = el.querySelector('[data-testid="inflow-buy-cta"]') as HTMLElement | null
      const ctaRect = cta && cta.getBoundingClientRect().height > 0 ? cta.getBoundingClientRect() : cardRect

      // Show the bar whenever the in-flow CTA is not fully on screen: scrolled past
      // the sticky navbar, or (partly) below the first screen on long tablet layouts.
      setMidScreenScrolledPast(ctaRect.bottom <= navHeight || ctaRect.bottom > window.innerHeight)
    }

    window.addEventListener('scroll', checkPosition, { passive: true })
    window.addEventListener('resize', checkPosition, { passive: true })

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        checkPosition()
      })
      if (inflowCardRef.current) {
        observer.observe(inflowCardRef.current)
      }
      if (typeof document !== 'undefined' && document.body) {
        observer.observe(document.body)
      }
    }

    checkPosition()
    return () => {
      window.removeEventListener('scroll', checkPosition)
      window.removeEventListener('resize', checkPosition)
      observer?.disconnect()
    }
  }, [isMobileViewport, isDesktopViewport, product])

  useEffect(() => {
    if (productId === undefined) return
    let cancelled = false
    setReviewError(false)
    setReviewLoading(true)
    const requestParams = {
      page: reviewPage,
      ...reviewFilters,
    }
    getProductReviews(productId, requestParams)
      .then((data) => {
        if (cancelled) return
        setReviewTotal(data.total)
        if (data.summary) setReviewSummary(data.summary)
        setReviews((prev) => (reviewPage === 1 ? data.items : [...prev, ...data.items]))
      })
      .catch(() => {
        if (!cancelled) setReviewError(true)
      })
      .finally(() => { if (!cancelled) setReviewLoading(false) })
    return () => {
      cancelled = true
    }
  }, [productId, reviewPage, reviewAttempt, reviewFilters])

  const handleReviewFilterChange = useCallback((next: ProductReviewFilterState) => {
    setReviewFilters(next)
    setReviews([])
    setReviewPage(1)
    setReviewError(false)
  }, [])

  const handleToggleHelpful = useCallback(async (review: ReviewItem) => {
    if (!isLoggedIn) {
      showToast('请先登录后再标记评价是否有用', 'info')
      return
    }
    if (votingReviewIds.has(review.id)) return
    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    setVotingReviewIds((prev) => new Set(prev).add(review.id))
    try {
      const next = review.helpfulByMe
        ? await unmarkReviewHelpful(review.id)
        : await markReviewHelpful(review.id)
      if (getAuthSessionScopeKey(useAuthStore.getState()) !== sessionKey) return
      setReviews((prev) =>
        prev.map((item) =>
          item.id === review.id
            ? { ...item, helpfulByMe: next.helpfulByMe, helpfulCount: next.helpfulCount }
            : item,
        ),
      )
    } catch (err) {
      if (getAuthSessionScopeKey(useAuthStore.getState()) === sessionKey) {
        showToast(getReviewErrorMessage(err, '操作失败'), 'error')
      }
    } finally {
      setVotingReviewIds((prev) => {
        const next = new Set(prev)
        next.delete(review.id)
        return next
      })
    }
  }, [isLoggedIn, votingReviewIds, showToast])

  const handleOpenReport = useCallback((request: ReviewReportRequest) => {
    if (!isLoggedIn) {
      showToast('请先登录后再提交举报', 'info')
      return
    }
    setReportTarget(request)
  }, [isLoggedIn, showToast])

  useEffect(() => {
    let cancelled = false
    catalogApi
      .listProductTemplates()
      .then((data) => {
        if (!cancelled) setTemplates(data.templates)
      })
      .catch(error => captureException(error, { operation: 'product-templates' }))
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    // Detail-to-detail navigation (related products) can overlap requests; only
    // the latest effect run may update state, toast or redirect.
    let cancelled = false
    const visit = ++detailVisitRef.current
    const ownsVisit = () => !cancelled && detailVisitRef.current === visit
    async function load() {
      if (!id) return
      setLoginRequired(false)
      setLoadOutcome('ready')
      setLoadErrorMessage('')
      setProduct(null)
      if (routeProductId === null) {
        if (!isLoggedIn) {
          setLoginRequired(true)
        } else {
          setLoadOutcome('not_found')
        }
        setLoading(false)
        return
      }
      setLoading(true)
      try {
        const data = await getPublicProductDetail(id)
        if (!ownsVisit()) return
        setProduct(data)
        setActiveImage(0)
        const offers: Offer[] = data.offers ?? []
        const requestedOfferId = Number(searchParams.get('offerId'))
        if (offers.length > 1) {
          const requested =
            Number.isInteger(requestedOfferId) && requestedOfferId > 0
              ? offers.find((o) => o.id === requestedOfferId)
              : undefined
          if (requested) {
            setSelectedOfferId(requested.id)
          } else {
            if (Number.isInteger(requestedOfferId) && requestedOfferId > 0) {
              showToast('套餐已失效，请重新选择', 'info')
            }
            const firstSelectable =
              offers.find((o) => readAvailabilityStatus(o) === 'available') ??
              offers.find((o) => readAvailabilityStatus(o) === 'unknown')
            setSelectedOfferId((firstSelectable ?? offers[0]).id)
          }
        } else {
          setSelectedOfferId(null)
        }
      } catch (err) {
        if (!ownsVisit()) return
        const status = (err as { response?: { status?: number } })?.response?.status
        const isNotFound = getApiErrorCode(err) === 'NOT_FOUND' || status === 404
        // SEC-05: for guests the API answers "members only" and "missing" with
        // the same 404, so every guest 404 offers the login path.
        if (isNotFound) {
          if (!isLoggedIn) {
            setLoginRequired(true)
          } else {
            setLoadOutcome('not_found')
          }
          return
        }
        setLoadOutcome('error')
        setLoadErrorMessage(getApiErrorMessage(err, '获取商品详情失败，请稍后重试'))
      } finally {
        if (ownsVisit()) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [id, routeProductId, showToast, searchParams, isLoggedIn, retryNonce])

  const galleryImages = useMemo(() => {
    if (!product) return []
    if (product.images && product.images.length > 0) return product.images
    return product.imageUrl ? [product.imageUrl] : []
  }, [product])

  const hasMultipleImages = galleryImages.length > 1

  function showGalleryImage(index: number) {
    const count = galleryImages.length
    if (count === 0) return
    setActiveImage(((index % count) + count) % count)
  }

  function moveGallery(direction: -1 | 1) {
    if (!hasMultipleImages) return
    setActiveImage(
      (current) =>
        (((current + direction) % galleryImages.length) + galleryImages.length) % galleryImages.length
    )
  }

  function openLightbox() {
    if (galleryImages.length === 0) return
    setLightboxOpen(true)
  }

  if (loading || (loadedProduct && !product)) {
    // Same structure as the route fallback for every visitor: the skeleton
    // carries no product data, so guests learn nothing before access is known.
    return (
      <div role="status" aria-label="正在加载商品" data-testid="product-detail-loading">
        <ProductDetailSkeleton />
      </div>
    )
  }

  if (loginRequired) {
    const rawOffer = searchParams.get('offerId')
    const validOffer = rawOffer && /^[1-9]\d*$/.test(rawOffer) ? rawOffer : null
    const returnTo = productCheckoutReturn(id!, validOffer ? Number(validOffer) : undefined, paidAccountLinkId || undefined)
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center fade-in" data-testid="product-login-required">
        <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">登录后查看商品</h1>
        <p className="mt-3 text-sm text-[var(--color-text-muted)]">
          该商品可能已下架，或仅登录用户可浏览。登录后即可查看详情与套餐。
        </p>
        <button
          type="button"
          className="btn-primary mt-6 min-h-[44px] px-6"
          onClick={() => navigate(`/login?returnTo=${encodeURIComponent(returnTo)}`)}
        >
          去登录
        </button>
      </div>
    )
  }

  if (loadOutcome === 'not_found') {
    return (
      <StatusPage
        testId="product-not-found"
        presentation="page"
        tone="neutral"
        icon={SearchX}
        spotIcon="empty-search"
        codeLabel="404"
        title="商品不存在或暂不可用"
        description="该商品可能已下架、已被移除，或当前账号暂无法查看。"
        primaryAction={
          <Link to="/" className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6">
            返回商城
          </Link>
        }
      />
    )
  }

  if (loadOutcome === 'error') {
    return (
      <div className="max-w-md mx-auto py-12" data-testid="product-load-error">
        <ErrorState
          title="获取商品详情失败"
          description={loadErrorMessage}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testId="product-error-state"
        />
      </div>
    )
  }

  if (!product) return null

  const offers = product.offers ?? []
  const hasNoOffers = offers.length === 0
  const isMultiSku = offers.length > 1
  const selectedOffer = isMultiSku
    ? (offers.find((o) => o.id === selectedOfferId) ?? offers[0])
    : (offers[0] ?? undefined)
  const displayPrice = selectedOffer?.price ?? product.price
  const displayOriginalPrice = selectedOffer
    ? (selectedOffer.originalPrice ?? undefined)
    : product.originalPrice
  const activeOffer = selectedOffer ?? offers[0]
  // A selected local offer must not inherit the product's representative Faka snapshot.
  const fakaCapacity = activeOffer ? (activeOffer.fakaCapacity ?? null) : (product.fakaCapacity ?? null)
  const displayStockMode = activeOffer?.stockMode ?? product.stockMode
  const displayStock = activeOffer?.stock ?? product.stock
  const activeAvailability = activeOffer ? readAvailabilityStatus(activeOffer) : 'unavailable'

  const stockLabel =
    activeAvailability === 'unknown'
      ? '待确认'
      : activeAvailability === 'unavailable'
        ? '暂不可售'
        : fakaCapacity?.source === 'xboard'
          ? fakaCapacity.remaining == null
            ? '不限'
            : String(fakaCapacity.remaining)
          : displayStockMode === 'unlimited'
            ? '不限'
            : String(displayStock)

  const stockTitle =
    activeAvailability !== 'available' ? '可售状态' : fakaCapacity?.source === 'xboard' ? '剩余名额' : '库存'

  const pointSplit = computeCheckoutPointSplit({
    price: displayPrice,
    generalBalance: user?.generalPoints ?? userPoints,
    checkinBalance: user?.checkinPoints ?? 0,
    checkinCapBps: user?.checkinDeductMaxBps ?? 2000,
    useCheckinPoints: true,
  })
  const isInsufficient = isLoggedIn ? !pointSplit.sufficient : false
  const shortfall = isLoggedIn ? pointSplit.generalShortfall : 0
  const isSoldOut = hasNoOffers || (activeOffer ? isOfferSoldOut(activeOffer) : true)
  const deliveryTemplate = activeOffer?.deliveryFields ?? []
  const fileDeliverySize =
    activeOffer?.fixedContentType === 'file' ? (activeOffer?.deliveryFileSize ?? null) : undefined

  const loginReturnTo = productCheckoutReturn(id!, selectedOfferId ?? undefined, paidAccountLinkId || undefined)
  const selectOffer = (offerId: number) => { setSelectedOfferId(offerId); setPaidAccountLinkId('') }
  const handleRedeemClick = () => {
    if (!isLoggedIn) {
      navigate(`/login?returnTo=${encodeURIComponent(loginReturnTo)}`)
      return
    }
    if (pendingIntent) {
      checkout.openPurchase(pendingIntent.sessionKey)
      return
    }
    if (isSoldOut || hasNoOffers) {
      return
    }
    if (isInsufficient) {
      const returnTo = productCheckoutReturn(id!, activeOffer?.id, paidAccountLinkId || undefined)
      navigate(`/recharge?returnTo=${encodeURIComponent(returnTo)}`)
      return
    }
    const sessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    if (!sessionKey) {
      navigate(`/login?returnTo=${encodeURIComponent(loginReturnTo)}`)
      return
    }
    checkout.openPurchase(sessionKey)
  }

  const showMobileEstimate = isLoggedIn && !pendingIntent && !isSoldOut
  const purchaseDisabled = isLoggedIn && isSoldOut && !pendingIntent
  const redeemLabel = pendingIntent ? '确认上次兑换结果' : !isLoggedIn
    ? '登录后兑换'
    : hasNoOffers
      ? '暂无可售套餐'
      : isSoldOut
        ? '该套餐暂不可售'
        : isInsufficient
          ? '余额不足，去充值'
          : '立即兑换'

  const showBottomBar = !isDesktopViewport && !isMobileViewport && midScreenScrolledPast

  const template =
    templates.find(
      (item) => item.key === product.templateKey && item.version === (product.templateVersion ?? 1)
    ) ?? null

  const highlights = (product.details?.highlights ?? []).filter((item) => item.trim().length > 0).slice(0, 4)

  const gallery = (
    <ProductDetailGallery
      productId={product.id}
      promoVideo={product.promoVideo}
      productName={product.name}
      images={galleryImages}
      activeImage={activeImage}
      videoActive={Boolean(product.promoVideo) && videoActive}
      onVideoActiveChange={setVideoActive}
      onShowImage={showGalleryImage}
      onMove={moveGallery}
      onOpenLightbox={openLightbox}
    />
  )

  const relatedContent =
    product.id === routeProductId ? <RelatedProductsSection source={product} state={recommendations} tracker={recommendationTracker} /> : null

  const reviewFiltered = hasActiveReviewFilters(reviewFilters)
  const displayReviewTotal = reviewSummary ? reviewSummary.ratingCount : reviewTotal

  const reviewsContent = (
    <div
      id="product-section-reviews"
      className={`${SECTION_SCROLL_MARGIN} space-y-4`}
      data-testid="review-list"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-base sm:text-lg font-bold text-[var(--color-text)]">
          用户评价（{displayReviewTotal}）
        </h2>
        {reviewFiltered && (
          <span className="text-xs text-[var(--color-text-muted)] tabular-nums" data-testid="review-filtered-count">
            已筛选 {reviewTotal} 条
          </span>
        )}
      </div>
      {reviewSummary && (
        <ProductReviewSummaryCard
          summary={reviewSummary}
          filters={reviewFilters}
          offers={offers.map((o) => ({ id: o.id, name: o.name }))}
          onChange={handleReviewFilterChange}
        />
      )}
      <ProductReviewList
        reviews={reviews}
        reviewTotal={reviewTotal}
        error={reviewError}
        loading={reviewLoading}
        hasActiveFilters={reviewFiltered}
        onResetFilters={() => handleReviewFilterChange({ sort: reviewFilters.sort })}
        onToggleHelpful={handleToggleHelpful}
        votingIds={votingReviewIds}
        onReport={handleOpenReport}
        onRetry={() => setReviewAttempt(attempt => attempt + 1)}
        onLoadMore={() => { if (!reviewLoading) setReviewPage((p) => p + 1) }}
      />
      {reportTarget && (
        <ReportReviewDialog
          open={Boolean(reportTarget)}
          reviewId={reportTarget.reviewId}
          target={reportTarget.target}
          contentVersion={reportTarget.contentVersion}
          onClose={() => setReportTarget(null)}
        />
      )}
    </div>
  )

  return (
    <div
      ref={pageRef}
      data-pdp-layout={isDesktopViewport ? 'desktop' : isMobileViewport ? 'mobile' : 'tablet'}
      className={
        isDesktopViewport
          ? 'product-desktop-root'
          : isMobileViewport
            ? 'product-mobile-root'
            : 'max-w-6xl mx-auto max-sm:px-0 px-2 sm:px-4 lg:px-8 py-2 sm:py-4 max-lg:pb-[calc(5rem+var(--safe-bottom))] lg:pb-12 fade-in relative'
      }
    >
      {isDesktopViewport ? (
        <ProductDetailDesktop
          key={product.id}
          onOpenSupport={openSupport}
          product={product}
          gallery={gallery}
          share={
            <ProductShareButton ref={desktopShareRef} variant="page" onClick={() => setShareOpen(true)} />
          }
          reviews={reviewsContent}
          related={relatedContent}
          template={template}
          activeOffer={activeOffer}
          selectedOfferId={selectedOfferId}
          onSelectOffer={selectOffer}
          onRedeem={handleRedeemClick}
          redeemLabel={redeemLabel}
          purchaseDisabled={purchaseDisabled}
          stockLabel={stockLabel}
          stockTitle={stockTitle}
          shortfall={shortfall}
          preSalesEntry={preSalesEntry}
        />
      ) : isMobileViewport ? (
        <ProductDetailMobile
          key={product.id}
          onOpenSupport={openSupport}
          supportModalOpen={supportOpen}
          preSalesEntry={preSalesEntry}
          onViewRecentOrder={activeOrderSuccess && !pendingIntent ? checkout.viewRecentOrder : undefined}
          product={product}
          gallery={gallery}
          share={
            <ProductShareButton
              ref={mobileShareRef}
              variant="overlay"
              onClick={() => setShareOpen(true)}
            />
          }
          reviews={reviewsContent}
          related={relatedContent}
          template={template}
          activeOffer={activeOffer}
          selectedOfferId={selectedOfferId}
          onSelectOffer={selectOffer}
          onRedeem={handleRedeemClick}
          redeemLabel={redeemLabel}
          purchaseDisabled={purchaseDisabled}
          stockLabel={stockLabel}
          stockTitle={stockTitle}
          shortfall={showMobileEstimate ? shortfall : 0}
          pointSplit={showMobileEstimate
            && user?.generalPoints != null && user.checkinPoints != null && user.checkinDeductMaxBps != null
            ? pointSplit : undefined}
        />
      ) : (
        <ProductDetailTablet
          ref={inflowCardRef}
          product={product}
          gallery={gallery}
          reviews={reviewsContent}
          related={relatedContent}
          shareRef={isMobileViewport ? mobileShareRef : desktopShareRef}
          template={template}
          activeOffer={activeOffer}
          offers={offers}
          isMultiSku={isMultiSku}
          selectedOfferId={selectedOfferId}
          onSelectOffer={selectOffer}
          onRedeem={handleRedeemClick}
          redeemLabel={redeemLabel}
          purchaseDisabled={purchaseDisabled}
          isSoldOut={isSoldOut}
          isInsufficient={isInsufficient}
          displayPrice={displayPrice}
          displayOriginalPrice={displayOriginalPrice}
          stockLabel={stockLabel}
          stockTitle={stockTitle}
          shortfall={shortfall}
          isLoggedIn={isLoggedIn}
          userPoints={userPoints}
          favorite={favorite}
          fileDeliverySize={fileDeliverySize}
          deliveryTemplate={deliveryTemplate}
          highlights={highlights}
          onBack={() => navigateBackFromProduct(navigate, product)}
          onGoEarnPoints={() => navigate('/')}
          onToggleFavorite={toggleFavorite}
          onOpenShare={() => setShareOpen(true)}
          onOpenSupport={openSupport}
          preSalesEntry={preSalesEntry}
        />
      )}

      <ProductImageLightbox
        open={lightboxOpen}
        images={galleryImages}
        index={activeImage}
        alt={product.name}
        onClose={() => setLightboxOpen(false)}
        onIndexChange={setActiveImage}
      />

      {/* Mobile Fixed Bottom Purchase Bar (< 1024px) */}
      {showBottomBar &&
        createPortal(
          <div
            className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--color-border)] bg-[var(--color-surface)] backdrop-blur-md"
            style={{ paddingBottom: 'var(--safe-bottom)' }}
            data-testid="mobile-buy-bar"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 h-14">
              <div className="flex flex-col min-w-0 shrink-0 pr-2">
                {activeOffer?.name &&
                  ((product.offers && product.offers.length > 1) || activeOffer.name !== '默认规格') && (
                    <span className="text-[11px] leading-tight text-[var(--color-text-muted)] truncate max-w-[150px]">
                      已选：{activeOffer.name}
                    </span>
                  )}
                <div className="flex items-center gap-1 text-[var(--color-points)] font-bold text-lg">
                  <PointCoin className="w-5 h-5 shrink-0" />
                  <span className="product-text-readable tabular-nums">{displayPrice.toLocaleString('zh-CN')}</span>
                  <span className="text-xs font-normal text-[var(--color-text-muted)] ml-0.5">积分</span>
                </div>
              </div>

              {preSalesEntry.loading ? (
                <div
                  role="status"
                  aria-label="正在加载客服入口"
                  aria-busy="true"
                  data-testid="presales-entry-skeleton"
                  className="h-[44px] w-[96px] shrink-0"
                >
                  <Skeleton className="w-full h-full rounded-xl" />
                </div>
              ) : preSalesEntry.available ? (
                <button
                  type="button"
                  onClick={preSalesEntry.openPreSales}
                  data-testid="presales-entry-button"
                  aria-label={preSalesEntry.resolvedConvNo ? '客服，继续售前咨询' : '客服，售前咨询'}
                  className="btn-secondary min-w-[96px] w-auto min-h-[44px] px-2.5 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
                >
                  <MessageCircle className="w-4 h-4 text-[var(--color-primary)] shrink-0" aria-hidden="true" />
                  <span>客服</span>
                  {preSalesEntry.aiEnabled && (
                    <span className="rounded-full bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-bold leading-none text-[var(--color-primary)]" aria-hidden="true">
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
              <ProductSupportButton onClick={openSupport} compact />
              <button
                type="button"
                onClick={handleRedeemClick}
                disabled={purchaseDisabled}
                data-testid="mobile-buy-bar-cta"
                className={
                  purchaseDisabled
                    ? 'flex-1 py-2.5 px-4 rounded-xl text-sm font-bold opacity-60 cursor-not-allowed bg-[var(--color-border)] text-[var(--color-text-muted)]'
                    : isLoggedIn && isInsufficient
                      ? 'flex-1 btn-secondary py-2.5 px-4 rounded-xl text-sm font-bold'
                      : 'flex-1 btn-cta py-2.5 px-4 rounded-xl text-sm font-bold shadow'
                }
              >
                {redeemLabel}
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* Share Modal */}
      <ProductSharePanel
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        productId={product.id}
        copyMode={product.visibility === 'members_only' ? 'members_only' : 'public'}
        productName={product.name}
        offerName={selectedOffer?.name ?? (offers.length === 1 ? (offers[0]?.name ?? null) : null)}
        points={selectedOffer != null || offers.length === 1 ? displayPrice : null}
        anchorRef={isMobileViewport ? mobileShareRef : desktopShareRef}
      />

      {/* Sole Purchase Modal / Drawer */}
      {checkout.showPurchase && (
        <PurchaseModal
          key={`${currentOrderSessionKey}:${product.id}`}
          productId={product.id}
          offerId={selectedOfferId ?? undefined}
          initialPreviewQuery={paidAccountLinkId ? { xboardAccountLinkId: paidAccountLinkId } : undefined}
          onPreviewQueryChange={handlePreviewQueryChange}
          validityDays={activeOffer?.validityDays ?? null}
          submitting={checkout.purchasing}
          hideWhileSubmitting={isMobileViewport}
          recovery={pendingIntent && {
            status: pendingIntent.status === 'unknown' && checkoutIntentExpired(pendingIntent)
              ? 'expired' : pendingIntent.status,
            offerName: pendingIntent.offerName,
            expectedPrice: pendingIntent.request.expectedPrice,
            requiresVerification: pendingIntent.requiresVerification,
            onRetry: checkout.retryPurchase,
            onViewOrders: checkout.viewOrdersFromRecovery,
            onAbandon: checkout.abandonPurchase,
          }}
          onClose={checkout.closePurchase}
          onConfirm={checkout.submitPurchase}
        />
      )}

      {/* Success Modal */}
      {activeOrderSuccess && activeOrderSuccess.modalOpen && (
        <SuccessModal
          key={`${activeOrderSuccess.sessionKey}:${activeOrderSuccess.orderId}`}
          ownerSessionKey={activeOrderSuccess.sessionKey}
          structuredContent={activeOrderSuccess.deliveryStructured}
          deliveryContent={activeOrderSuccess.deliveryContent}
          deliveryContentType={activeOrderSuccess.deliveryContentType}
          deliveryFile={activeOrderSuccess.deliveryFile}
          orderId={activeOrderSuccess.orderId}
          merchantName={activeOrderSuccess.merchantName}
          provisionPending={activeOrderSuccess.provisionPending}
          onClose={checkout.dismissOrderSuccess}
          onViewOrders={checkout.viewOrdersFromSuccess}
        />
      )}

      <MerchantSupportModal
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
        seller={publicSeller(product)}
        offer={activeOffer}
        product={product.merchant?.id != null ? { id: product.id, name: product.name, imageUrl: product.imageUrl ?? null, price: displayPrice } : null}
        preSalesEntry={preSalesEntry}
        isLoggedIn={isLoggedIn}
        triggerRef={supportTrigger}
        pageRef={pageRef}
      />
    </div>
  )
}
