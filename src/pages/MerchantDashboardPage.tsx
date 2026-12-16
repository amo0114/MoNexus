import { useState, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { formatBookingDay } from '../utils/formatLocalDate'
import { formatDateTime } from '../utils/datetime'
import { blockReasonToUserMessage, PROCESSING_TIMEOUT_LABEL, SETTLEMENT_TERM } from '../utils/settlementCopy'
import { Link, matchRoutes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { captureFeedbackOwner, showCompletionActivity } from '../lib/completionFeedback'
import { showProductPublished, showProductUnpublished } from '../lib/productPublicationFeedback'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import {
  getMerchantStats,
  getMerchantProducts,
  getMerchantOrders,
  getMerchantOrderDetail,
  getMerchantSettlements,
  getMerchantMe,
  updateMerchantMe,
  startFulfillment,
  deliverOrder,
  respondDispute,
  rejectOrder,
  reportUnfulfillable,
  postOrderProgress,
  importMerchantInventory,
  getMerchantOffers,
  type InventoryImportResult,
  type CapacityAdjustResult,
  type InventoryVoidResult,
} from '../api/merchant'
import { catalogApi } from '../api/catalog'
import { getApiErrorMessage } from '../api/error'
import {
  MerchantStats,
  MerchantProduct,
  MerchantOrder,
  Settlement,
  Merchant
} from '../types/merchant'
import { AlertTriangle, DollarSign, Loader2, RotateCcw, ShoppingBag, Store } from 'lucide-react'
import { MerchantNav, MERCHANT_TAB_STATE, isHistoricalMerchantTab, type MerchantTabKey } from '../components/merchant/MerchantShell'
import MerchantReadOnlyBanner from '../components/merchant/MerchantReadOnlyBanner'
import ProductTraceSheet, { type TraceProduct } from '../components/admin/governance/ProductTraceSheet'
import { canReadMerchantOperations, hasMerchantCapability, isMerchantReadOnly } from '../auth/merchantAccess'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import MerchantWebhookConfigSection from '../components/merchant/MerchantWebhookConfigSection'
import ProvisionBadge from '../components/ProvisionBadge'
import MerchantInventoryLogModal, { type InventoryLogProduct } from '../components/merchant/MerchantInventoryLogModal'
import MerchantAvailabilityModal from '../components/merchant/MerchantAvailabilityModal'
import MerchantInventoryImportModal from '../components/merchant/MerchantInventoryImportModal'
import MerchantCapacityAdjustModal from '../components/merchant/MerchantCapacityAdjustModal'
import MerchantOfferManagerModal from '../components/merchant/MerchantOfferManagerModal'
import MerchantDeliverDialog from '../components/merchant/MerchantDeliverDialog'
import MerchantDisputeDialog from '../components/merchant/MerchantDisputeDialog'
import MerchantProgressDialog from '../components/merchant/MerchantProgressDialog'
import CategoryApplicationPanel from '../components/catalog/CategoryApplicationPanel'
import MerchantProductsPanel from '../components/merchant/dashboard/MerchantProductsPanel'
import MerchantOrdersPanel, { type MerchantOrderAction } from '../components/merchant/dashboard/MerchantOrdersPanel'
import MerchantOrderDetail from '../components/merchant/dashboard/MerchantOrderDetail'
import { Th } from '../components/merchant/dashboard/MerchantPanelPrimitives'
import RegistryPill from '../components/ui/RegistryPill'
import { Dialog, DialogContent, DialogTitle } from '../components/ui/Dialog'
import { TableSkeleton, StatCardSkeleton } from '../components/ui/Skeleton'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { createLatestRequestCoordinator } from '../realtime/latestRequestCoordinator'
import WorkbenchSummary from '../components/merchant/workbench/WorkbenchSummary'
import MerchantFinanceSummary from '../components/merchant/dashboard/MerchantFinanceSummary'
import { parsePositiveId } from '../components/merchant/workbench/navigation'
import { useMerchantWorkbenchStore } from '../stores/merchantWorkbench'

type TabKey = MerchantTabKey
type MerchantOrderSetter = Dispatch<SetStateAction<MerchantOrder | null>>
type AvailabilityTarget = Pick<MerchantProduct, 'id' | 'name' | 'offers' | 'availableStock'>
type ProductRef = Pick<MerchantProduct, 'id' | 'name' | 'offers'>


function isGoneOrForbidden(error: any) {
  const status = error?.response?.status
  return status === 403 || status === 404
}

export default function MerchantDashboardPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams<{ orderId?: string }>()
  const ordersListMatch = Boolean(matchRoutes([{ path: '/merchant/orders' }], { pathname: location.pathname }))
  const orderDetailMatches = matchRoutes([{ path: '/merchant/orders/:orderId' }], { pathname: location.pathname })
  const rawOrderId = params.orderId ?? (orderDetailMatches?.[0]?.params.orderId as string | undefined) ?? null
  const isOrdersPath = ordersListMatch || Boolean(orderDetailMatches)
  const focusedOrderId = parsePositiveId(rawOrderId)
  const invalidOrderId = Boolean(rawOrderId) && focusedOrderId === null
  const categoryApplicationRoute = Boolean(matchRoutes([{ path: '/merchant/category-applications' }], { pathname: location.pathname }))
  const showToast = useAppStore((s) => s.showToast)
  const registry = useAppStore((s) => s.registry)
  const [requestedActiveTab, setActiveTab] = useState<TabKey>(() => {
    // A suspended or non-operating merchant's backend read scope is orders/settlements, not the live overview.
    const initialUser = useAuthStore.getState().user
    const restricted = isMerchantReadOnly(initialUser) || (initialUser != null && !canReadMerchantOperations(initialUser))
    return isOrdersPath || restricted ? 'orders' : categoryApplicationRoute ? 'categoryApplications' : 'dashboard'
  })
  const readOnlyAccess = useAuthStore(s => isMerchantReadOnly(s.user))
  const canReadOperations = useAuthStore(s => !s.user || canReadMerchantOperations(s.user))
  const activeTab = (readOnlyAccess && !isHistoricalMerchantTab(requestedActiveTab))
    || (requestedActiveTab === 'dashboard' && !canReadOperations)
    ? 'orders'
    : requestedActiveTab
  const requestedTab = (location.state as Record<string, unknown> | null)?.[MERCHANT_TAB_STATE] as TabKey | undefined
  useEffect(() => {
    if (isOrdersPath) setActiveTab('orders')
    else if (categoryApplicationRoute) setActiveTab('categoryApplications')
    else if (requestedTab) setActiveTab(requestedTab)
  }, [isOrdersPath, location.key, categoryApplicationRoute, requestedTab])
  const [stats, setStats] = useState<MerchantStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [focusedOrderError, setFocusedOrderError] = useState<{ kind: 'not_found' | 'error'; message: string } | null>(null)
  const [focusedOrderUpdatedAt, setFocusedOrderUpdatedAt] = useState<Date | null>(null)
  const loadCoordinatorRef = useRef(createLatestRequestCoordinator(true))

  const [products, setProducts] = useState<MerchantProduct[]>([])
  const [productPage, setProductPage] = useState(1)
  const [productTotal, setProductTotal] = useState(0)
  // 上架/下架进行中的商品 id。per-product guard：只锁同商品，不影响其他商品/其他页。
  // 同步原子 guard 用 ref（同一 React commit 内连续触发也能拦截）；state 仅驱动 disabled UI。
  const [publishingProductIds, setPublishingProductIds] = useState<ReadonlySet<number>>(new Set())
  const publishingInFlightRef = useRef<Set<number>>(new Set())

  // --- 商品列表筛选（任一筛选变化时重置页码到 1）---
  const [productSearch, setProductSearch] = useState('')
  const [productSearchDebounced, setProductSearchDebounced] = useState('')
  const [productStatusFilter, setProductStatusFilter] = useState('')
  const [productTypeFilter, setProductTypeFilter] = useState('')
  const [productModeFilter, setProductModeFilter] = useState('')
  const [productLowStockOnly, setProductLowStockOnly] = useState(false)

  // 搜索 300ms 防抖
  useEffect(() => {
    const timer = setTimeout(() => {
      setProductSearchDebounced(productSearch.trim())
      setProductPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [productSearch])

  const [orders, setOrders] = useState<MerchantOrder[]>([])
  const [orderPage, setOrderPage] = useState(1)
  const [orderTotal, setOrderTotal] = useState(0)
  const [orderStatusFilter, setOrderStatusFilter] = useState('')
  // P6c：按预约日期排序（bookingDate 升序，无预约的排最后）。
  const [orderSortBooking, setOrderSortBooking] = useState(false)
  const startingOrderIdsRef = useRef(new Set<number>())
  const [startingOrderIds, setStartingOrderIds] = useState<ReadonlySet<number>>(new Set())
  const rejectingRef = useRef(false)

  const [settlements, setSettlements] = useState<Settlement[]>([])
  const [merchant, setMerchant] = useState<Merchant | null>(null)

  useEffect(() => {
    setFocusedOrderError(null)
    if (activeTab === 'orders' && invalidOrderId) {
      // Invalidate any in-flight detail fetch from a previously valid order ID.
      const generation = loadCoordinatorRef.current.begin('foreground')
      loadCoordinatorRef.current.finish(generation)
      setOrders([])
      setOrderTotal(0)
      setLoading(false)
      return
    }
    loadData()
  }, [activeTab, focusedOrderId, invalidOrderId, readOnlyAccess, canReadOperations, productPage, orderPage, orderStatusFilter, orderSortBooking, productSearchDebounced, productStatusFilter, productTypeFilter, productModeFilter, productLowStockOnly])

  async function loadData(opts?: { background?: boolean; preserveSnapshot?: boolean }) {
    const coordinator = loadCoordinatorRef.current
    const generation = coordinator.begin(opts?.background ? 'background' : 'foreground')
    const snapshot = {
      tab: activeTab,
      focusedOrderId,
      productPage,
      orderPage,
      orderStatusFilter,
      orderSortBooking,
      readOnlyAccess,
      canReadOperations,
      productSearchDebounced,
      productStatusFilter,
      productTypeFilter,
      productModeFilter,
      productLowStockOnly,
    }
    const isCurrent = () => coordinator.isLatest(generation)
    if (!opts?.background || coordinator.ownsLoading(generation)) setLoading(true)
    if (!opts?.background && !opts?.preserveSnapshot && snapshot.focusedOrderId) { setOrders([]); setOrderTotal(0) }
    try {
      if (snapshot.tab === 'dashboard' && snapshot.canReadOperations && !snapshot.readOnlyAccess) {
        const data = await getMerchantStats()
        if (!isCurrent()) return
        setStats(data)
      }
      if (snapshot.tab === 'products') {
        const data = await getMerchantProducts({
          page: snapshot.productPage,
          pageSize: 20,
          q: snapshot.productSearchDebounced || undefined,
          status: snapshot.productStatusFilter || undefined,
          type: snapshot.productTypeFilter || undefined,
          deliveryMode: snapshot.productModeFilter || undefined,
          lowStock: snapshot.productLowStockOnly ? true : undefined,
        })
        if (!isCurrent()) return
        setProducts(data.items)
        setProductTotal(data.total)
      } else if (snapshot.tab === 'orders') {
        // Restricted historical views use the order list only, not operating KPIs.
        if (snapshot.canReadOperations && !snapshot.readOnlyAccess) {
          void getMerchantStats()
            .then(data => { if (isCurrent()) setStats(data) })
            .catch(() => { if (isCurrent()) setStats(null) })
        }
        const data = snapshot.focusedOrderId ? { items: [await getMerchantOrderDetail(snapshot.focusedOrderId)], total: 1 } : await getMerchantOrders({
          page: snapshot.orderPage,
          pageSize: 20,
          status: snapshot.orderStatusFilter || undefined,
          sort: snapshot.orderSortBooking ? 'booking' : undefined,
        })
        if (!isCurrent()) return
        setOrders(data.items)
        setOrderTotal(data.total)
        if (snapshot.focusedOrderId) {
          setFocusedOrderError(null)
          setFocusedOrderUpdatedAt(new Date())
        }
      } else if (snapshot.tab === 'settlements') {
        const data = await getMerchantSettlements()
        if (!isCurrent()) return
        setSettlements(data)
      } else if (snapshot.tab === 'profile') {
        const data = await getMerchantMe()
        if (!isCurrent()) return
        setMerchant(data)
      }
    } catch (e: any) {
      if (isCurrent() && snapshot.focusedOrderId) {
        if (isGoneOrForbidden(e)) {
          setOrders([])
          setOrderTotal(0)
          setFocusedOrderError({ kind: 'not_found', message: getApiErrorMessage(e, '订单不存在或已无权查看') })
        } else {
          setFocusedOrderError({ kind: 'error', message: getApiErrorMessage(e, '加载订单详情失败，请稍后重试') })
        }
      }
      if (isCurrent() && !opts?.background) showToast(e.response?.data?.error?.message || '加载失败', 'error')
    } finally {
      if (coordinator.finish(generation)) {
        setLoading(false)
      }
    }
    if (opts?.background && isCurrent()) await refreshOpenOrderDialogs()
  }

  async function refreshOpenOrderDialogs() {
    const dialogs: Array<{ order: MerchantOrder | null; action: string; update: MerchantOrderSetter }> = [
      { order: deliveringOrderRef.current, action: 'deliver', update: setDeliveringOrder },
      { order: disputeOrderRef.current, action: 'respond_dispute', update: setDisputeOrder },
      { order: progressOrderRef.current, action: 'post_progress', update: setProgressOrder },
      { order: rejectingOrderRef.current, action: 'reject', update: setRejectingOrder },
    ]
    const open = dialogs.filter((entry) => entry.order !== null)
    const requests = new Map<number, Promise<MerchantOrder>>()
    for (const entry of open) {
      const id = entry.order!.id
      if (!requests.has(id)) requests.set(id, getMerchantOrderDetail(id))
    }
    const settled = new Map<number, PromiseSettledResult<MerchantOrder>>()
    await Promise.all([...requests].map(async ([id, request]) => {
      const [result] = await Promise.allSettled([request])
      settled.set(id, result!)
    }))
    for (const entry of open) {
      const result = settled.get(entry.order!.id)
      if (!result) continue
      if (result.status === 'rejected') {
        if (isGoneOrForbidden(result.reason)) {
          const requestedId = entry.order!.id
          entry.update((current) => current?.id === requestedId ? null : current)
        }
        continue
      }
      const requestedId = entry.order!.id
      if (!result.value.availableActions?.includes(entry.action)) {
        entry.update((current) => current?.id === requestedId ? null : current)
        continue
      }
      entry.update((current) => current?.id === requestedId ? result.value : current)
    }
  }

  // SPEC-NOTIFY-RT-001 (T-FE-005): realtime reload of stats (dashboard/orders
  // tabs) and the orders list (current page / status / sort) in the background.
  useNotificationInvalidation('merchant.stats', () => (
    canReadOperations && !readOnlyAccess && (activeTab === 'dashboard' || activeTab === 'orders') ? loadData({ background: true }) : undefined
  ))
  useNotificationInvalidation('merchant.orders', () => (
    activeTab === 'orders' ? loadData({ background: true }) : undefined
  ))
  useNotificationInvalidation('all.visible', () => (
    activeTab === 'dashboard' || activeTab === 'orders' ? loadData({ background: true }) : undefined
  ))

  // --- Profile Tab ---
  const [profileForm, setProfileForm] = useState({ name: '', description: '', contactEmail: '', contactPhone: '' })
  useEffect(() => {
    if (merchant) {
      setProfileForm({
        name: merchant.name,
        description: merchant.description || '',
        contactEmail: merchant.contactEmail || '',
        contactPhone: merchant.contactPhone || ''
      })
    }
  }, [merchant])

  async function handleProfileSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (readOnlyAccess) return
    try {
      await updateMerchantMe(profileForm)
      showToast('资料更新成功')
      loadData()
    } catch (e: any) {
      showToast(e.response?.data?.error?.message || '更新失败', 'error')
    }
  }

  // --- Product Modals State ---
  const [isAvailabilityOpen, setIsAvailabilityOpen] = useState(false)
  const [availabilityProduct, setAvailabilityProduct] = useState<AvailabilityTarget | null>(null)
  // Workbench deep link (Spec §8): /merchant?availabilityProductId=…&offerId=…
  // loads the product by id — it need not be on the current list page — and
  // opens the original dialog on exactly that Offer.
  const [availabilityTargetOfferId, setAvailabilityTargetOfferId] = useState<number | null>(null)
  const searchParams = new URLSearchParams(location.search)
  const deepLinkProductId = parsePositiveId(searchParams.get('availabilityProductId'))
  const deepLinkOfferIdRaw = searchParams.get('offerId')
  const deepLinkOfferId = parsePositiveId(deepLinkOfferIdRaw)
  const deepLinkActive = searchParams.has('availabilityProductId')

  function clearAvailabilityDeepLink() {
    const params = new URLSearchParams(location.search)
    if (!params.has('availabilityProductId') && !params.has('offerId')) return
    params.delete('availabilityProductId')
    params.delete('offerId')
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true, state: null })
  }

  useEffect(() => {
    if (!deepLinkActive) return
    if (deepLinkProductId == null || deepLinkOfferId == null) {
      showToast('链接中的商品或规格无效', 'error')
      clearAvailabilityDeepLink()
      return
    }
    let active = true
    const name = location.state?.availabilityProductName
    getMerchantOffers(deepLinkProductId)
      .then((offers) => {
        if (!active) return
        setAvailabilityProduct({
          id: deepLinkProductId,
          name: typeof name === 'string' && name ? name : `商品 #${deepLinkProductId}`,
          offers,
        })
        setAvailabilityTargetOfferId(deepLinkOfferId)
        setIsAvailabilityOpen(true)
      })
      .catch((error) => {
        if (!active) return
        showToast(isGoneOrForbidden(error) ? '商品不存在或无权管理' : getApiErrorMessage(error, '加载商品规格失败'), 'error')
        clearAvailabilityDeepLink()
      })
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkActive, deepLinkProductId, deepLinkOfferIdRaw, location.key])

  function closeAvailability() {
    setIsAvailabilityOpen(false)
    setAvailabilityTargetOfferId(null)
    clearAvailabilityDeepLink()
  }

  const [isInventoryModalOpen, setIsInventoryModalOpen] = useState(false)
  const [importingProduct, setImportingProduct] = useState<{ id: number, name: string, offers?: MerchantProduct['offers'] } | null>(null)

  const [isCapacityAdjustOpen, setIsCapacityAdjustOpen] = useState(false)
  const [capacityProduct, setCapacityProduct] = useState<MerchantProduct | null>(null)

  const [traceProduct, setTraceProduct] = useState<TraceProduct | null>(null)
  const authUser = useAuthStore((s) => s.user)
  // Only governance-v1 backends send merchantCapabilities and serve batch/revision history.
  const canTrace = Array.isArray(authUser?.merchantCapabilities) && hasMerchantCapability(authUser, 'history.read')
  const [isInventoryLogOpen, setIsInventoryLogOpen] = useState(false)
  const [logProduct, setLogProduct] = useState<InventoryLogProduct | null>(null)
  const inventoryLogId = parsePositiveId(new URLSearchParams(location.search).get('inventoryLog'))
  const previousInventoryLogId = useRef<number | null>(null)

  useEffect(() => {
    const previous = previousInventoryLogId.current
    previousInventoryLogId.current = inventoryLogId
    if (!inventoryLogId) {
      if (previous) setIsInventoryLogOpen(false)
      return
    }
    const name = location.state?.inventoryLogName
    setActiveTab('products')
    setLogProduct({ id: inventoryLogId, name: typeof name === 'string' ? name : `商品 #${inventoryLogId}` })
    setIsInventoryLogOpen(true)
  }, [inventoryLogId, location.key, location.state])

  const [isOfferManagerOpen, setIsOfferManagerOpen] = useState(false)
  const [offerProduct, setOfferProduct] = useState<MerchantProduct | null>(null)

  // --- Order Dialogs State ---
  const [deliveringOrder, setDeliveringOrder] = useState<MerchantOrder | null>(null)
  const [disputeOrder, setDisputeOrder] = useState<MerchantOrder | null>(null)
  // P6b：进度更新对话框（processing 人工服务订单）。
  const [progressOrder, setProgressOrder] = useState<MerchantOrder | null>(null)
  const [rejectingOrder, setRejectingOrder] = useState<MerchantOrder | null>(null)
  const deliveringOrderRef = useRef<MerchantOrder | null>(null)
  const disputeOrderRef = useRef<MerchantOrder | null>(null)
  const progressOrderRef = useRef<MerchantOrder | null>(null)
  const rejectingOrderRef = useRef<MerchantOrder | null>(null)
  deliveringOrderRef.current = deliveringOrder
  disputeOrderRef.current = disputeOrder
  progressOrderRef.current = progressOrder
  rejectingOrderRef.current = rejectingOrder
  const [rejectNote, setRejectNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  // The reject dialog also serves an accepted order that cannot be fulfilled; both refund in full.
  const [rejectMode, setRejectMode] = useState<'reject' | 'unfulfillable'>('reject')

  async function handleToggleProductStatus(product: MerchantProduct) {
    if (publishingInFlightRef.current.has(product.id)) return
    const isCurrent = captureFeedbackOwner()
    const isPublishing = product.status !== 'active' // active → 下架；inactive/draft → 上架
    publishingInFlightRef.current.add(product.id)
    setPublishingProductIds((prev) => new Set(prev).add(product.id))
    try {
      if (isPublishing) {
        const result = await catalogApi.publishProduct(product.id)
        if (!isCurrent()) return
        showProductPublished(product, result, navigate, '商品已上架')
      } else {
        const result = await catalogApi.unpublishProduct(product.id)
        if (!isCurrent()) return
        showProductUnpublished(product, result, navigate)
      }
      loadData()
    } catch (e: unknown) {
      if (isCurrent()) showToast(getApiErrorMessage(e, '操作失败'), 'error')
    } finally {
      publishingInFlightRef.current.delete(product.id)
      setPublishingProductIds((prev) => {
        const next = new Set(prev)
        next.delete(product.id)
        return next
      })
    }
  }

  function handleAvailabilityChanged() {
    closeAvailability()
    setAvailabilityProduct(null)
    // A successful availability write refreshes urgent and stock facts only.
    void useMerchantWorkbenchStore.getState().afterAvailabilityChange()
    return loadData()
  }

  async function handleInventorySubmit(items: string[], offerId?: number) {
    if (!importingProduct) return
    const product = importingProduct
    const isCurrent = captureFeedbackOwner()
    const result = await importMerchantInventory(product.id, { items, ...(offerId != null ? { offerId } : {}) })
    if (!isCurrent()) return
    notifyInventoryImported(product, result, offerId)
    loadData()
  }

  function notifyInventoryImported(product: NonNullable<typeof importingProduct>, result: InventoryImportResult, offerId?: number) {
    const offerName = product.offers?.find((offer) => offer.id === offerId)?.name
    showCompletionActivity({
      title: `成功导入 ${result.imported} 个交付单元`,
      subtitle: [product.name, offerName].filter(Boolean).join(' · '),
      groupKey: `merchant-inventory:${product.id}:${offerId ?? 'default'}`,
      actionLabel: '查看库存记录',
      onAction: () => navigate(`/merchant?inventoryLog=${product.id}`, { state: { inventoryLogName: product.name } }),
    })
  }

  function notifyCapacityAdjusted(product: ProductRef, result: CapacityAdjustResult, offerId: number) {
    const offer = product.offers?.find((item) => item.id === offerId)
    const label = offer?.deliveryMode === 'manual_service' ? '服务名额' : '可售名额'
    showCompletionActivity({
      title: `${label}已调整，剩余 ${result.stock} 个`,
      subtitle: [product.name, offer?.name].filter(Boolean).join(' · '),
      groupKey: `merchant-inventory:${product.id}:${offerId}`,
      actionLabel: '查看记录',
      onAction: () => navigate(`/merchant?inventoryLog=${product.id}`, { state: { inventoryLogName: product.name } }),
    })
  }

  function notifyInventoryVoided(product: ProductRef, result: InventoryVoidResult) {
    const offer = product.offers?.find((item) => item.id === result.offerId)
    showCompletionActivity({
      title: `已作废 ${result.voided} 个，规格剩余 ${result.availableStock} 个`,
      subtitle: `${[product.name, offer?.name].filter(Boolean).join(' · ')} · 商品库存共 ${result.productAvailableStock} 个`,
      message: `已作废 ${result.voided} 个交付单元；当前规格剩余 ${result.availableStock}，商品汇总 ${result.productAvailableStock}`,
      groupKey: `merchant-inventory:${product.id}:${result.offerId}`,
      actionLabel: '查看记录',
      onAction: () => navigate(`/merchant?inventoryLog=${product.id}`, { state: { inventoryLogName: product.name } }),
    })
  }

  async function handleOrderAction(
    action: MerchantOrderAction,
    order: MerchantOrder,
  ) {
    if (startingOrderIdsRef.current.has(order.id)) return
    if (action === 'deliver') {
      setDeliveringOrder(order)
      return
    }
    if (action === 'respond_dispute') {
      setDisputeOrder(order)
      return
    }
    if (action === 'post_progress') {
      setProgressOrder(order)
      return
    }
    if (action === 'reject' || action === 'report_unfulfillable') {
      setRejectMode(action === 'reject' ? 'reject' : 'unfulfillable')
      setRejectingOrder(order)
      setRejectNote('')
      return
    }
    const isCurrent = captureFeedbackOwner()
    startingOrderIdsRef.current.add(order.id)
    setStartingOrderIds(new Set(startingOrderIdsRef.current))
    try {
      await startFulfillment(order.id)
      if (!isCurrent()) return
      showCompletionActivity({
        title: '已开始履约',
        subtitle: `订单 #${order.id} · ${order.product?.name ?? ''}`,
        groupKey: `merchant:order:${order.id}`, actionLabel: '查看订单',
        onAction: () => navigate(`/merchant/orders/${order.id}`),
      })
      await loadData()
    } catch (e: any) {
      if (isCurrent()) showToast(e.response?.data?.error?.message || '操作失败', 'error')
    } finally {
      startingOrderIdsRef.current.delete(order.id)
      setStartingOrderIds(new Set(startingOrderIdsRef.current))
    }
  }

  async function handleRejectConfirm() {
    if (!rejectingOrder || rejectingRef.current) return
    rejectingRef.current = true
    const order = rejectingOrder
    const isCurrent = captureFeedbackOwner()
    setRejecting(true)
    try {
      const submit = rejectMode === 'reject' ? rejectOrder : reportUnfulfillable
      await submit(order.id, {
        publicNote: rejectNote.trim() || undefined,
      })
      if (!isCurrent()) return
      setRejectingOrder(null)
      setRejectNote('')
      showCompletionActivity({
        title: rejectMode === 'reject' ? '已拒单，冻结积分已退还' : '已取消订单，冻结积分已退还',
        message: '已拒单，冻结积分已退还；服务名额请先核对库存记录，避免重复补充',
        subtitle: `订单 #${order.id} · 服务名额请先核对库存记录，避免重复补充`,
        groupKey: `merchant:order:${order.id}`, actionLabel: '查看订单',
        onAction: () => navigate(`/merchant/orders/${order.id}`),
      })
      loadData()
    } catch (e: any) {
      if (!isCurrent()) return
      if (isGoneOrForbidden(e)) {
        setRejectingOrder(null)
        setRejectNote('')
      }
      showToast(e.response?.data?.error?.message || (rejectMode === 'reject' ? '拒单失败' : '操作失败'), 'error')
    } finally {
      rejectingRef.current = false
      setRejecting(false)
    }
  }

  async function handleDeliverSubmit(payload: { deliveryContent?: string; structuredValues?: Record<string, string>; attachmentFileId?: number; publicNote?: string }) {
    if (!deliveringOrder) return
    const isCurrent = captureFeedbackOwner()
    try {
      await deliverOrder(deliveringOrder.id, payload)
      if (!isCurrent()) return
      setDeliveringOrder(null)
      showCompletionActivity({
        title: '发货成功', subtitle: `订单 #${deliveringOrder.id} · ${deliveringOrder.product?.name ?? ''}`,
        groupKey: `merchant:order:${deliveringOrder.id}`, actionLabel: '查看订单',
        onAction: () => navigate(`/merchant/orders/${deliveringOrder.id}`),
      })
      await loadData()
    } catch (e: any) {
      if (isGoneOrForbidden(e)) setDeliveringOrder(null)
      throw e
    }
  }

  async function handleProgressSubmit(note: string) {
    if (!progressOrder) return
    const isCurrent = captureFeedbackOwner()
    try {
      await postOrderProgress(progressOrder.id, note)
      if (!isCurrent()) return
      setProgressOrder(null)
      showCompletionActivity({
        title: '进度已更新', subtitle: `订单 #${progressOrder.id} · 买家可在订单动态中查看`,
        groupKey: `merchant:order:${progressOrder.id}`, actionLabel: '查看订单',
        onAction: () => navigate(`/merchant/orders/${progressOrder.id}`),
      })
      await loadData()
    } catch (e: any) {
      if (isGoneOrForbidden(e)) setProgressOrder(null)
      throw e
    }
  }

  async function handleDisputeSubmit(resolution: 'resume', note: string) {
    if (!disputeOrder) return
    const isCurrent = captureFeedbackOwner()
    try {
      await respondDispute(disputeOrder.id, { resolution, publicNote: note })
      if (!isCurrent()) return
      setDisputeOrder(null)
      showCompletionActivity({
        title: '补救方案已提交，等待买家确认',
        message: '补救方案已提交',
        subtitle: `订单 #${disputeOrder.id} · ${disputeOrder.product?.name ?? ''}`,
        groupKey: `merchant:order:${disputeOrder.id}`, actionLabel: '查看订单',
        onAction: () => navigate(`/merchant/orders/${disputeOrder.id}`),
      })
      await loadData()
    } catch (e: any) {
      if (!isCurrent()) return
      if (isGoneOrForbidden(e)) setDisputeOrder(null)
      throw e
    }
  }

  return (
    <div className="flex flex-col lg:flex-row gap-5 lg:gap-6">
      {/* Sidebar — <lg: sticky horizontal pill strip; ≥lg: card rail */}
      <MerchantNav
        activeKey={activeTab}
        onSelect={({ key, path }) => { if (path) { navigate(path) } else { setActiveTab(key) } }}
      />

      {/* Main Content */}
      <div className="flex-1 min-w-0">
        <MerchantReadOnlyBanner />
        <div className="card max-md:p-4 max-md:min-h-0 min-h-[500px]">
          {activeTab === 'dashboard' && (
            <div className="fade-in">
              <WorkbenchSummary />
              <h2 className="font-heading text-xl font-bold max-md:mb-4 mb-6 text-[var(--color-text)]">数据概览</h2>
              <div
                className="grid grid-cols-2 lg:grid-cols-4 gap-4"
                role={!stats ? 'status' : undefined}
                aria-label={!stats ? '正在加载数据概览' : undefined}
              >
                {!stats ? (
                  <>
                    <StatCardSkeleton decorative />
                    <StatCardSkeleton decorative />
                    <StatCardSkeleton decorative />
                    <StatCardSkeleton decorative />
                  </>
                ) : (
                  <>
                    <StatCard label="商品数" value={stats.productCount} />
                    <StatCard label="订单数" value={stats.orderCount} />
                    <StatCard label="净收益（积分）" value={stats.totalRevenue} tone="cta" />
                    <StatCard label="待入账（积分）" value={stats.pendingSettlement} tone="warning" />
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === 'products' && (
            <MerchantProductsPanel
              products={products}
              loading={loading}
              productPage={productPage}
              productTotal={productTotal}
              setProductPage={setProductPage}
              productSearch={productSearch}
              setProductSearch={setProductSearch}
              productStatusFilter={productStatusFilter}
              setProductStatusFilter={setProductStatusFilter}
              productTypeFilter={productTypeFilter}
              setProductTypeFilter={setProductTypeFilter}
              productModeFilter={productModeFilter}
              setProductModeFilter={setProductModeFilter}
              productLowStockOnly={productLowStockOnly}
              setProductLowStockOnly={setProductLowStockOnly}
              registry={registry}
              publishingProductIds={publishingProductIds}
              onToggleProductStatus={handleToggleProductStatus}
              onCreateProduct={() => navigate('/merchant/products/new')}
              onEditProduct={(productId) => navigate(`/merchant/products/${productId}/edit`)}
              onManageAvailability={(product) => { setAvailabilityTargetOfferId(null); setAvailabilityProduct(product); setIsAvailabilityOpen(true) }}
              onManageInventory={(product) => { setImportingProduct({ id: product.id, name: product.name, offers: product.offers }); setIsInventoryModalOpen(true) }}
              onAdjustCapacity={(product) => { setCapacityProduct(product); setIsCapacityAdjustOpen(true) }}
              onViewInventoryLog={(product) => { setLogProduct(product); setIsInventoryLogOpen(true) }}
              onOpenTrace={canTrace
                ? (product) => setTraceProduct({ id: product.id, name: product.name, offers: (product.offers ?? []).map((o) => ({ id: o.id, name: o.name })) })
                : undefined}
              onManageOffers={(product) => { setOfferProduct(product); setIsOfferManagerOpen(true) }}
            />
          )}

          {activeTab === 'orders' && (
            <>
            {invalidOrderId ? (
              <EmptyState
                icon={ShoppingBag}
                spotIcon="empty-box"
                title="订单不存在或已无权查看"
                action={<button type="button" className="btn-secondary btn-sm" onClick={() => navigate('/merchant/orders')}>全部订单</button>}
              />
            ) : focusedOrderId ? (
              // 从列表跳入时，上一页列表要到加载生效后才清空；按 id 匹配，避免闪现别的订单。
              orders[0]?.id === focusedOrderId ? (
                <div className="space-y-3">
                  {focusedOrderError?.kind === 'error' && (
                    <div
                      role="alert"
                      data-testid="merchant-order-refresh-error"
                      className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-2 text-sm text-[var(--color-danger-text)] min-w-0">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <div>
                          <p className="font-medium">刷新订单状态失败：{focusedOrderError.message}</p>
                          {focusedOrderUpdatedAt && (
                            <p className="text-xs opacity-85">
                              当前展示上次成功加载的快照（更新于 {formatDateTime(focusedOrderUpdatedAt)}）
                            </p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-secondary btn-sm text-xs inline-flex items-center gap-1.5 shrink-0"
                        onClick={() => {
                          setFocusedOrderError(null)
                          void loadData({ preserveSnapshot: true })
                        }}
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        重新加载
                      </button>
                    </div>
                  )}
                  <MerchantOrderDetail
                    order={orders[0]}
                    onOrderAction={handleOrderAction}
                    pending={startingOrderIds.has(orders[0].id)}
                    onBack={() => navigate('/merchant/orders')}
                  />
                </div>
              ) : loading ? (
                <TableSkeleton />
              ) : focusedOrderError?.kind === 'error' ? (
                <div className="space-y-4">
                  <ErrorState
                    title="加载订单详情失败"
                    description={focusedOrderError.message}
                    onRetry={() => {
                      setFocusedOrderError(null)
                      void loadData()
                    }}
                    testId="merchant-order-detail-error"
                  />
                  <div className="flex justify-center">
                    <button type="button" className="btn-secondary btn-sm" onClick={() => navigate('/merchant/orders')}>
                      全部订单
                    </button>
                  </div>
                </div>
              ) : (
                <EmptyState
                  icon={ShoppingBag}
                  spotIcon="empty-box"
                  title="订单不存在或已无权查看"
                  action={<button type="button" className="btn-secondary btn-sm" onClick={() => navigate('/merchant/orders')}>全部订单</button>}
                />
              )
            ) : (
            <MerchantOrdersPanel
              orders={orders}
              loading={loading}
              orderPage={orderPage}
              orderTotal={orderTotal}
              setOrderPage={setOrderPage}
              orderStatusFilter={orderStatusFilter}
              setOrderStatusFilter={setOrderStatusFilter}
              orderSortBooking={orderSortBooking}
              setOrderSortBooking={setOrderSortBooking}
              todo={readOnlyAccess || !canReadOperations ? undefined : stats?.todo}
              registry={registry}
              onOrderAction={handleOrderAction}
              onOpenOrder={(order) => navigate(`/merchant/orders/${order.id}`)}
              pendingOrderIds={startingOrderIds}
            />
            )}
            </>
          )}

          {activeTab === 'settlements' && (
            <div className="fade-in">
              <h2 className="font-heading text-xl font-bold mb-6 text-[var(--color-text)]">结算管理</h2>
              <MerchantFinanceSummary />
              <div className="overflow-x-auto">
                {loading && settlements.length === 0 ? (
                  <TableSkeleton />
                ) : (
                <table className="table-cards w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--color-border)]">
                      <Th>ID</Th>
                      <Th>订单号</Th>
                      <Th>订单金额</Th>
                      <Th>{SETTLEMENT_TERM.PLATFORM_FEE}</Th>
                      <Th>结算金额</Th>
                      <Th>状态</Th>
                      <Th>入账与调整</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {!loading && settlements.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <EmptyState compact icon={DollarSign} spotIcon="empty-wallet" title="暂无结算记录" description="订单完成后将生成待结算记录" />
                        </td>
                      </tr>
                    ) : (
                      settlements.map((s) => (
                        <tr key={s.id} className="border-b border-[var(--color-border)] hover:bg-[var(--color-background)] transition-colors">
                          <td className="py-3 px-2.5 text-sm text-[var(--color-text-muted)] tabular-nums whitespace-nowrap" data-label="ID">{s.id}</td>
                          <td className="py-3 px-2.5 text-sm text-[var(--color-text)] tabular-nums whitespace-nowrap" data-label="订单号">{s.orderId}</td>
                          <td className="py-3 px-2.5 text-sm text-[var(--color-text)] tabular-nums whitespace-nowrap" data-label="订单金额">{s.orderAmount}</td>
                          <td className="py-3 px-2.5 text-sm text-[var(--color-text-muted)] tabular-nums whitespace-nowrap" data-label={SETTLEMENT_TERM.PLATFORM_FEE}>{s.commissionAmount}积分 ({(Number(s.commissionRate) * 100).toFixed(0)}%)</td>
                          <td className="py-3 px-2.5 text-sm font-bold text-[var(--color-cta)] tabular-nums whitespace-nowrap" data-label="结算金额">{s.settlementAmount}积分</td>
                          <td className="py-3 px-2.5 text-sm" data-label="状态">
                            <div className="flex flex-col max-md:items-end gap-1">
                              <RegistryPill value={s.status} category="settlementStatuses" />
                              {!s.payable && s.blockReason && (
                                <div className="text-xs text-[var(--color-danger)]">{blockReasonToUserMessage(s.blockReason)}</div>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-2.5 text-xs text-[var(--color-text-muted)] min-w-[140px]" data-label="入账与调整">
                            <SettlementCreditNote settlement={s} />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
                )}
              </div>
            </div>
          )}

          {activeTab === 'profile' && (
            <div className="fade-in max-w-lg">
              <div className="flex items-center justify-between gap-3 mb-6">
                <h2 className="font-heading text-xl font-bold text-[var(--color-text)]">商家资料</h2>
                {merchant?.status === 'active' && (
                  <Link to={`/shops/${merchant.id}`} className="btn-secondary btn-sm shrink-0" data-testid="merchant-view-shop">
                    <Store className="w-3.5 h-3.5" />
                    查看店铺
                  </Link>
                )}
              </div>
              <form onSubmit={handleProfileSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">商家名称</label>
                  <input
                    type="text"
                    required
                    className="input"
                    value={profileForm.name}
                    disabled={readOnlyAccess}
                    readOnly={readOnlyAccess}
                    onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="merchant-profile-description" className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">简介</label>
                  <textarea
                    id="merchant-profile-description"
                    className="input min-h-[100px] resize-y"
                    value={profileForm.description}
                    disabled={readOnlyAccess}
                    readOnly={readOnlyAccess}
                    onChange={(e) => setProfileForm({ ...profileForm, description: e.target.value })}
                    aria-describedby="merchant-profile-description-hint"
                  />
                  <p id="merchant-profile-description-hint" className="mt-1 text-xs text-[var(--color-text-muted)]">将展示在公开店铺页，最多展示前 500 字</p>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">联系邮箱</label>
                  <input
                    type="email"
                    className="input"
                    value={profileForm.contactEmail}
                    disabled={readOnlyAccess}
                    readOnly={readOnlyAccess}
                    onChange={(e) => setProfileForm({ ...profileForm, contactEmail: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">联系电话</label>
                  <input
                    type="text"
                    className="input"
                    value={profileForm.contactPhone}
                    disabled={readOnlyAccess}
                    readOnly={readOnlyAccess}
                    onChange={(e) => setProfileForm({ ...profileForm, contactPhone: e.target.value })}
                  />
                </div>
                {readOnlyAccess ? (
                  <p className="text-xs text-[var(--color-text-muted)]" data-testid="merchant-profile-readonly-note">
                    当前为历史只读模式，仅可查看商家资料，不能修改或配置自动履约 Webhook。
                  </p>
                ) : (
                  <div className="pt-2">
                    <button type="submit" className="btn-primary">保存修改</button>
                  </div>
                )}
              </form>
              {!readOnlyAccess && <MerchantWebhookConfigSection />}
            </div>
          )}

          {activeTab === 'categoryApplications' && (
            <div className="fade-in">
              <CategoryApplicationPanel
                key={categoryApplicationRoute ? location.key : 'category-applications'}
                onViewApplications={() => navigate('/merchant/category-applications')}
              />
            </div>
          )}

        </div>
      </div>

      <MerchantAvailabilityModal
        isOpen={isAvailabilityOpen}
        onClose={closeAvailability}
        product={availabilityProduct}
        initialOfferId={availabilityTargetOfferId}
        onChanged={handleAvailabilityChanged}
        onImported={(result, offerId) => {
          if (availabilityProduct) notifyInventoryImported(availabilityProduct, result, offerId)
        }}
        onCapacityAdjusted={(result, offerId) => {
          if (availabilityProduct) notifyCapacityAdjusted(availabilityProduct, result, offerId)
        }}
        onInventoryVoided={(result) => {
          if (availabilityProduct) notifyInventoryVoided(availabilityProduct, result)
        }}
      />

      {canTrace && (
        <ProductTraceSheet
          scope="merchant"
          product={traceProduct}
          canReadBatches
          canVoid={hasMerchantCapability(authUser, 'inventory.write')}
          canReadRevisions
          onOpenChange={(open) => { if (!open) setTraceProduct(null) }}
          onInventoryChanged={() => void loadData({ background: true })}
        />
      )}
      <MerchantInventoryLogModal
        isOpen={isInventoryLogOpen}
        onClose={() => {
          setIsInventoryLogOpen(false)
          if (inventoryLogId) {
            const params = new URLSearchParams(location.search)
            params.delete('inventoryLog')
            navigate({ pathname: location.pathname, search: params.toString() }, { replace: true, state: null })
          }
        }}
        product={logProduct}
      />

      <MerchantInventoryImportModal
        isOpen={isInventoryModalOpen}
        onClose={() => setIsInventoryModalOpen(false)}
        onSubmit={handleInventorySubmit}
        productName={importingProduct?.name || ''}
        productId={importingProduct?.id}
        // 含已下架规格：商家常在重新上架前先备货，过滤掉会让入口可点但无处可导。
        offers={(importingProduct?.offers ?? []).filter(o => o.deliveryMode === 'instant_inventory')}
      />

      <MerchantCapacityAdjustModal
        isOpen={isCapacityAdjustOpen}
        onClose={() => setIsCapacityAdjustOpen(false)}
        product={capacityProduct}
        onAdjusted={loadData}
        onCompleted={(result, offerId) => {
          if (capacityProduct) notifyCapacityAdjusted(capacityProduct, result, offerId)
        }}
      />

      <MerchantOfferManagerModal
        isOpen={isOfferManagerOpen}
        onClose={() => setIsOfferManagerOpen(false)}
        product={offerProduct}
        onChanged={loadData}
      />

      <MerchantDeliverDialog
        isOpen={deliveringOrder !== null}
        onClose={() => setDeliveringOrder(null)}
        order={deliveringOrder}
        onSubmit={handleDeliverSubmit}
      />

      <MerchantDisputeDialog
        isOpen={disputeOrder !== null}
        onClose={() => setDisputeOrder(null)}
        order={disputeOrder}
        onSubmit={handleDisputeSubmit}
      />

      <MerchantProgressDialog
        isOpen={progressOrder !== null}
        onClose={() => setProgressOrder(null)}
        order={progressOrder}
        onSubmit={handleProgressSubmit}
      />

      <Dialog open={!!rejectingOrder} onOpenChange={(o) => { if (!o && !rejecting) setRejectingOrder(null) }}>
        <DialogContent className="max-w-md" data-testid="merchant-reject-dialog">
          <DialogTitle className="mb-2">{rejectMode === 'reject' ? '确认拒单' : '确认无法履约'}</DialogTitle>
          <p className="text-sm text-[var(--color-text-muted)] mb-4">
            {rejectMode === 'reject' ? '拒单后' : '确认无法履约后，'}订单将标记为已退款，冻结积分全额退还用户，结算作废。订单 #{rejectingOrder?.id}（{rejectingOrder?.product?.name}）
          </p>
          <p className="text-xs text-[var(--color-text-muted)] mb-4">
            未交付的限量服务名额按退款规则回补。请先核对库存记录，避免重复手动补充。
          </p>
          <label className="block text-xs font-medium text-[var(--color-text)] mb-1">公开备注（可选）</label>
          <textarea
            className="input min-h-[80px] resize-y mb-4"
            value={rejectNote}
            onChange={(e) => setRejectNote(e.target.value)}
            maxLength={1000}
            disabled={rejecting}
            placeholder="例如：暂无服务档期"
            data-testid="merchant-reject-note"
          />
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-secondary px-4 py-2 text-sm" disabled={rejecting} onClick={() => setRejectingOrder(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn-secondary px-4 py-2 text-sm border-[var(--color-danger)] text-[var(--color-danger)]"
              disabled={rejecting}
              onClick={handleRejectConfirm}
              data-testid="merchant-reject-confirm"
            >
              {rejecting ? <Loader2 className="w-4 h-4 animate-spin" /> : rejectMode === 'reject' ? '确认拒单' : '确认无法履约并退款'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ---------- 概览统计卡片 ----------

function SettlementCreditNote({ settlement }: { settlement: Settlement }) {
  const credit = settlement.credit
  const adjustments = settlement.adjustments ?? []
  if (!credit && adjustments.length === 0) return <>—</>
  return (
    <div className="space-y-0.5">
      {credit?.kind === 'batch' && <div>结算批次 #{credit.batchId}</div>}
      {credit?.kind === 'legacy_incomplete' && <div>历史入账（凭证不完整）</div>}
      {adjustments.map(a => (
        <div key={a.id} className="text-[var(--color-danger)]">
          售后冲正 {a.settlementDelta} 积分，已扣回 {a.clawbackPoints}
          {a.recovery && a.recovery.outstanding > 0 ? `，待追偿 ${a.recovery.outstanding}` : ''}
        </div>
      ))}
    </div>
  )
}

function StatCard({ label, value, tone }: { label: string; value: number | string; tone?: 'cta' | 'warning' }) {
  const valueColor =
    tone === 'cta'
      ? 'text-[var(--color-cta)]'
      : tone === 'warning'
      ? 'text-[var(--color-warning-accent)]'
      : 'text-[var(--color-text)]'
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] max-md:p-3 p-4 transition-colors hover:border-[var(--color-primary-border-subtle)]">
      <div className="text-[var(--color-text-muted)] max-md:text-xs text-sm mb-1">{label}</div>
      <div className={`font-heading max-md:text-xl text-2xl font-bold tabular-nums ${valueColor}`}>{typeof value === 'number' ? value.toLocaleString('zh-CN') : value}</div>
    </div>
  )
}
