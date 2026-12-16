/**
 * MerchantDashboardPage 商品上架/下架接线（CMI）——真实页面 + 真实 useAppStore，
 * 仅 mock ../api/merchant 与 ../api/catalog。被测的上架/下架按钮是页面真实渲染
 * 的 LinkAction（含真实 disabled），不替换成假组件。
 *
 * 覆盖：
 *  1. active 点「下架」→ catalogApi.unpublishProduct(product.id)，且不调用旧
 *     updateMerchantProduct status 路径；
 *  2. inactive 点「上架」→ catalogApi.publishProduct(product.id)；
 *  3. typed deferred promise 下同商品重复点击仅一个请求，按钮进行中真实 disabled，
 *     且不锁其他商品；
 *  4. 失败不伪造成功（只显示错误提示），按钮恢复后可 retry，retry 成功并刷新列表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import MerchantDashboardPage from './MerchantDashboardPage'
import type {
  CreateMerchantProductRequest,
  ListEnvelope,
  Merchant,
  MerchantOrder,
  MerchantProduct,
  MerchantProductListParams,
  MerchantStats,
  Settlement,
  UpdateMerchantProductRequest,
  UpdateMerchantRequest,
} from '../types/merchant'
import type { PublishActionResult } from '../types/catalog'

// ---------------------------------------------------------------------------
// Typed deferred harness — 禁止 any：promise 与 resolve/reject 全部具名类型。
// ---------------------------------------------------------------------------
interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// ---------------------------------------------------------------------------
// Module mocks：merchant + catalog。全部方法具名类型化，避免 any。
// ---------------------------------------------------------------------------
const { merchantApi, catalogApi } = vi.hoisted(() => {
  const merchantApi = {
    getMerchantStats: vi.fn<() => Promise<MerchantStats>>(),
    getMerchantProducts: vi.fn<(params?: MerchantProductListParams) => Promise<ListEnvelope<MerchantProduct>>>(),
    getMerchantOrders: vi.fn<
      (params?: { page?: number; pageSize?: number; status?: string; sort?: 'booking' }) => Promise<ListEnvelope<MerchantOrder>>
    >(),
    getMerchantSettlements: vi.fn<() => Promise<Settlement[]>>(),
    getMerchantMe: vi.fn<() => Promise<Merchant>>(),
    createMerchantProduct: vi.fn<(payload: CreateMerchantProductRequest) => Promise<MerchantProduct>>(),
    updateMerchantProduct: vi.fn<(id: number, payload: UpdateMerchantProductRequest) => Promise<MerchantProduct>>(),
    updateMerchantMe: vi.fn<(payload: UpdateMerchantRequest) => Promise<Merchant>>(),
    startFulfillment: vi.fn<(id: number, payload?: { publicNote?: string }) => Promise<void>>(),
    deliverOrder: vi.fn<(id: number, payload: Record<string, unknown>) => Promise<void>>(),
    respondDispute: vi.fn<
      (id: number, payload: { resolution: 'resume' | 'close'; publicNote?: string }) => Promise<MerchantOrder>
    >(),
    rejectOrder: vi.fn<(id: number, payload?: { publicNote?: string; internalNote?: string }) => Promise<void>>(),
    reportUnfulfillable: vi.fn<(id: number, payload?: { publicNote?: string }) => Promise<void>>(),
    postOrderProgress: vi.fn<(id: number, note: string) => Promise<{ ok: true }>>(),
    getMerchantOrderDetail: vi.fn<(id: number) => Promise<MerchantOrder>>(),
    getMerchantInventoryLogs: vi.fn<(id: number, params?: { page?: number; pageSize?: number }) => Promise<unknown>>(),
    getMerchantOffers: vi.fn<(productId: number) => Promise<unknown>>(),
    createMerchantOffer: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    updateMerchantOffer: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    deleteMerchantOffer: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    uploadDeliveryFile: vi.fn<(file: File) => Promise<{ id: number; fileName: string; size: number }>>(),
    getMyWebhookConfig: vi.fn<() => Promise<unknown>>(),
    saveMyWebhookConfig: vi.fn<(config: unknown) => Promise<unknown>>(),
    deleteMyWebhookConfig: vi.fn<() => Promise<unknown>>(),
    testMyWebhookConfig: vi.fn<() => Promise<unknown>>(),
    adjustMerchantOfferCapacity: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    adjustMerchantProductCapacity: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    importMerchantInventory: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    importMerchantOfferInventory: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    voidMerchantOfferInventory: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    previewMerchantOfferInventory: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  }
  const catalogApi = {
    listActiveCategories: vi.fn<() => Promise<unknown>>(),
    createDraftProduct: vi.fn<(payload: unknown) => Promise<unknown>>(),
    listProductOffers: vi.fn<(productId: number) => Promise<unknown>>(),
    getPublicationReadiness: vi.fn<(productId: number) => Promise<unknown>>(),
    publishProduct: vi.fn<(productId: number) => Promise<PublishActionResult>>(),
    unpublishProduct: vi.fn<(productId: number) => Promise<PublishActionResult>>(),
    adjustCapacity: vi.fn<(productId: number, request: unknown) => Promise<void>>(),
    voidInventory: vi.fn<(productId: number, request: unknown) => Promise<unknown>>(),
  }
  return { merchantApi, catalogApi }
})

vi.mock('../api/merchant', () => merchantApi)
vi.mock('../api/catalog', async () => ({
  ...await vi.importActual<typeof import('../api/catalog')>('../api/catalog'),
  catalogApi,
}))

vi.mock('../components/catalog/CategoryApplicationPanel', () => ({
  default: () => <div data-testid="category-application-panel-host-probe">分类申请面板</div>,
}))

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------
const STATS: MerchantStats = {
  productCount: 1,
  orderCount: 0,
  totalRevenue: 0,
  pendingSettlement: 0,
  todo: { pending: 0, processing: 0, slaExceeded: 0 },
}

function makeProduct(id: number, name: string, status: 'active' | 'inactive'): MerchantProduct {
  return {
    id,
    merchantId: 1,
    name,
    description: null,
    richDescription: null,
    type: 'default',
    icon: '',
    imageUrl: null,
    price: 100,
    originalPrice: null,
    stock: 0,
    sales: 0,
    status,
    createdAt: '2024-01-01T00:00:00.000Z',
    deliveryMode: 'instant_fixed',
    stockMode: 'unlimited',
  }
}

const PRODUCTS: MerchantProduct[] = [
  makeProduct(1, '商品A', 'active'),
  makeProduct(2, '商品B', 'inactive'),
]

function productsEnvelope(): ListEnvelope<MerchantProduct> {
  return { items: PRODUCTS, total: PRODUCTS.length, page: 1, pageSize: 20 }
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function renderPage() {
  return render(
    <MemoryRouter>
      <MerchantDashboardPage />
    </MemoryRouter>,
  )
}

async function openProductsTab() {
  fireEvent.click(screen.getByRole('button', { name: '商品管理' }))
  await screen.findByTestId('merchant-product-filters')
}

function hasToast(message: string, type: 'success' | 'error'): boolean {
  return useAppStore.getState().toasts.some((t) => t.message === message && t.type === type)
}

afterEach(() => vi.restoreAllMocks())
beforeEach(() => {
  vi.resetAllMocks()
  useAppStore.setState({ toasts: [], feedbackQueue: [], islandNotice: null, islandQueue: [], islandNoticeAvailable: false, modalDepth: 0 })
  merchantApi.getMerchantStats.mockResolvedValue(STATS)
  merchantApi.getMerchantProducts.mockResolvedValue(productsEnvelope())
})

describe('merchant resource completion feedback', () => {
  const kinds = ['capacity', 'separate-capacity', 'void'] as const
  type Kind = typeof kinds[number]
  const response = (kind: Kind) => kind === 'void'
    ? { offerId: 11, voided: 1, availableStock: 8, productAvailableStock: 19 }
    : { stock: 17 }
  const mutation = (kind: Kind) => kind === 'void' ? merchantApi.voidMerchantOfferInventory
    : kind === 'capacity' ? merchantApi.adjustMerchantOfferCapacity : merchantApi.adjustMerchantProductCapacity
  const title = (kind: Kind) => kind === 'void' ? '已作废 1 个，规格剩余 8 个' : '服务名额已调整，剩余 17 个'

  beforeEach(() => {
    enableMobileIsland()
    merchantApi.getMerchantProducts.mockResolvedValue({ items: [{
      ...PRODUCTS[0], deliveryMode: 'manual_service', stock: 999, stockMode: 'limited', availableStock: 5,
      offers: [
        { id: 11, name: '月卡', price: 100, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'limited', stock: 0, availableStock: 2 },
        { id: 12, name: '季卡', price: 200, status: 'active', deliveryMode: 'instant_fixed', stockMode: 'limited', stock: 5 },
        { id: 13, name: '代办服务', price: 300, status: 'inactive', deliveryMode: 'manual_service', stockMode: 'limited', stock: 4 },
      ],
    }], total: 1, page: 1, pageSize: 20 })
    merchantApi.getMerchantInventoryLogs.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 })
  })

  async function prepare(kind: Kind) {
    renderPage()
    await openProductsTab()
    fireEvent.click(screen.getByText(kind === 'separate-capacity' ? '调整服务名额' : '管理可售资源'))
    if (kind === 'void') {
      fireEvent.change(screen.getByTestId('availability-void-count'), { target: { value: '1' } })
      fireEvent.change(screen.getByTestId('availability-void-reason'), { target: { value: 'private-resource-reason' } })
      fireEvent.click(screen.getByTestId('availability-void-submit'))
      expect(mutation(kind)).not.toHaveBeenCalled()
      expect(screen.getByTestId('availability-void-confirmation')).toHaveTextContent('「月卡」的 1 个')
    } else {
      fireEvent.change(screen.getByTestId(kind === 'capacity' ? 'availability-offer-select' : 'merchant-capacity-offer'), { target: { value: '13' } })
      const prefix = kind === 'capacity' ? 'availability-capacity' : 'merchant-capacity'
      fireEvent.change(screen.getByTestId(`${prefix}-delta`), { target: { value: '2' } })
      fireEvent.change(screen.getByTestId(`${prefix}-reason`), { target: { value: 'private-resource-reason' } })
    }
    return screen.getByTestId(kind === 'void' ? 'availability-void-confirm' : kind === 'capacity' ? 'availability-capacity-submit' : 'merchant-capacity-adjust-submit')
  }

  it.each(kinds)('%s shows server totals and opens the exact resource history', async kind => {
    mutation(kind).mockResolvedValueOnce(response(kind))
    fireEvent.click(await prepare(kind))
    await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe(title(kind)))
    await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
    const notice = useAppStore.getState().islandNotice!
    expect(notice.subtitle).toContain(kind === 'void' ? '月卡' : '代办服务')
    expect(notice.groupKey).toBe(`merchant-inventory:1:${kind === 'void' ? 11 : 13}`)
    expect(notice.actionLabel).toBe('查看记录')
    if (kind === 'void') expect(notice.subtitle).toContain('商品库存共 19 个')
    expect(JSON.stringify(notice)).not.toContain('private-resource-reason')
    expect(useAppStore.getState().toasts).toHaveLength(0)
    if (kind === 'separate-capacity') expect(mutation(kind)).toHaveBeenCalledWith(1, { offerId: 13, delta: 2, reason: 'private-resource-reason' })
    else expect(mutation(kind)).toHaveBeenCalledWith(1, kind === 'void' ? 11 : 13, kind === 'void' ? { count: 1, reason: 'private-resource-reason' } : { delta: 2, reason: 'private-resource-reason' })
    act(() => notice.onAction?.())
    expect(await screen.findByTestId('inventory-log-modal')).toHaveTextContent('商品A')
    await waitFor(() => expect(merchantApi.getMerchantInventoryLogs).toHaveBeenCalledWith(1, { page: 1, pageSize: 10 }))
  })

  it.each(kinds)('%s blocks duplicate writes and retains failed input for retry', async kind => {
    const deferred = createDeferred<unknown>()
    mutation(kind).mockReturnValueOnce(deferred.promise).mockResolvedValueOnce(response(kind))
    const submit = await prepare(kind)
    act(() => { fireEvent.click(submit); fireEvent.click(submit) })
    expect(mutation(kind)).toHaveBeenCalledOnce()
    expect(submit).toBeDisabled()
    expect(useAppStore.getState().islandNotice).toBeNull()
    await act(async () => deferred.reject(new Error('offline')))
    const reasonId = kind === 'void' ? 'availability-void-reason' : kind === 'capacity' ? 'availability-capacity-reason' : 'merchant-capacity-reason'
    expect(screen.getByTestId(reasonId)).toHaveValue('private-resource-reason')
    expect(useAppStore.getState().islandNotice).toBeNull()
    expect(useAppStore.getState().toasts.some(t => t.type === 'error')).toBe(true)
    if (kind === 'void') {
      fireEvent.click(screen.getByTestId('availability-void-submit'))
      fireEvent.click(screen.getByTestId('availability-void-confirm'))
    } else fireEvent.click(submit)
    await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe(title(kind)))
    expect(mutation(kind)).toHaveBeenCalledTimes(2)
  })

  it.each(kinds)('%s suppresses late completion after a session change', async kind => {
    const deferred = createDeferred<unknown>()
    mutation(kind).mockReturnValueOnce(deferred.promise)
    fireEvent.click(await prepare(kind))
    const loads = merchantApi.getMerchantProducts.mock.calls.length
    act(() => useAuthStore.setState({ authEpoch: useAuthStore.getState().authEpoch + 1 }))
    await act(async () => deferred.resolve(response(kind)))
    expect(useAppStore.getState().islandNotice).toBeNull()
    expect(useAppStore.getState().toasts).toHaveLength(0)
    expect(merchantApi.getMerchantProducts).toHaveBeenCalledTimes(loads)
  })

  it.each(kinds)('%s keeps desktop success as a toast with actual counts', async kind => {
    vi.mocked(window.matchMedia).mockImplementation(media => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
    mutation(kind).mockResolvedValueOnce(response(kind))
    fireEvent.click(await prepare(kind))
    await waitFor(() => expect(hasToast(kind === 'void' ? '已作废 1 个交付单元；当前规格剩余 8，商品汇总 19' : title(kind), 'success')).toBe(true))
    expect(useAppStore.getState().islandNotice).toBeNull()
  })
})

describe('workbench availability deep link', () => {
  const offers = [
    { id: 11, name: '月卡', price: 100, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'limited', stock: 0, availableStock: 2 },
    { id: 12, name: '季卡', price: 200, status: 'active', deliveryMode: 'instant_fixed', stockMode: 'limited', stock: 5 },
  ]

  function LocationProbe() {
    const location = useLocation()
    return <output data-testid="location-search">{location.search}</output>
  }

  function renderAt(search: string, state?: unknown) {
    return render(
      <MemoryRouter initialEntries={[{ pathname: '/merchant', search, state }]}>
        <MerchantDashboardPage />
        <LocationProbe />
      </MemoryRouter>,
    )
  }

  function expectNoAvailabilityWrites() {
    expect(merchantApi.adjustMerchantOfferCapacity).not.toHaveBeenCalled()
    expect(merchantApi.importMerchantOfferInventory).not.toHaveBeenCalled()
    expect(merchantApi.voidMerchantOfferInventory).not.toHaveBeenCalled()
    expect(merchantApi.updateMerchantOffer).not.toHaveBeenCalled()
  }

  it('loads the product by id and opens the dialog on exactly that Offer; closing keeps other params', async () => {
    merchantApi.getMerchantOffers.mockResolvedValue(offers)
    renderAt('?availabilityProductId=88&offerId=12&tab=keep', { availabilityProductName: '工作台商品' })
    expect(await screen.findByTestId('availability-offer-select')).toHaveValue('12')
    expect(merchantApi.getMerchantOffers).toHaveBeenCalledWith(88)
    expect(screen.getByTestId('merchant-availability-modal')).toHaveTextContent('工作台商品')
    expect(screen.getByTestId('availability-capacity-form')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('?tab=keep'))
    expect(screen.queryByTestId('merchant-availability-modal')).not.toBeInTheDocument()
    expectNoAvailabilityWrites()
  })

  it('does not fall back to the default Offer when the target is not on the product', async () => {
    merchantApi.getMerchantOffers.mockResolvedValue(offers)
    renderAt('?availabilityProductId=88&offerId=99')
    expect(await screen.findByTestId('merchant-availability-target-missing')).toBeInTheDocument()
    expect(screen.queryByTestId('availability-offer-select')).not.toBeInTheDocument()
    expectNoAvailabilityWrites()
  })

  it('rejects malformed ids without any request and clears them', async () => {
    renderAt('?availabilityProductId=88&offerId=abc')
    await waitFor(() => expect(hasToast('链接中的商品或规格无效', 'error')).toBe(true))
    expect(merchantApi.getMerchantOffers).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement())
  })

  it('reports a product that is gone or not owned', async () => {
    merchantApi.getMerchantOffers.mockRejectedValue({ isAxiosError: true, response: { status: 404, data: {} } })
    renderAt('?availabilityProductId=88&offerId=12')
    await waitFor(() => expect(hasToast('商品不存在或无权管理', 'error')).toBe(true))
    expect(screen.queryByTestId('merchant-availability-modal')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement())
  })
})

it('opens the exact order from a notification route and returns to the order list', async () => {
  const order: MerchantOrder = {
    id: 77, userId: 1, productId: 1, merchantId: 1, price: 100,
    commissionRate: '0.1', commissionAmount: 10, settlementAmount: 90,
    status: 'pending', createdAt: '2026-10-06T00:00:00Z',
    product: { id: 1, name: '通知关联商品', type: 'default', icon: '' },
    availableActions: ['start_fulfillment'],
  }
  merchantApi.getMerchantOrderDetail.mockResolvedValue(order)
  merchantApi.getMerchantOrders.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  render(<MemoryRouter initialEntries={['/merchant/orders/77']}><MerchantDashboardPage /></MemoryRouter>)
  await screen.findByText('通知关联商品')
  expect(merchantApi.getMerchantOrderDetail).toHaveBeenCalledWith(77)
  expect(screen.getByTestId('merchant-focused-order')).toHaveTextContent('#77')
  expect(merchantApi.getMerchantOrders).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '全部订单' }))
  await waitFor(() => expect(merchantApi.getMerchantOrders).toHaveBeenCalled())
  expect(screen.queryByTestId('merchant-focused-order')).toBeNull()
})

describe('MerchantDashboardPage 商品上架/下架接线', () => {
  it('active 商品点「下架」调用 catalogApi.unpublishProduct(id)，不调用旧 updateMerchantProduct，成功提示并刷新', async () => {
    catalogApi.unpublishProduct.mockResolvedValue({ id: 1, status: 'inactive', publishedAt: '2024-01-01T00:00:00.000Z' })
    renderPage()
    await openProductsTab()

    const unpublishBtn = await screen.findByTestId('merchant-product-toggle-status-1')
    expect(unpublishBtn).toHaveTextContent('下架')

    const productsCallsBefore = merchantApi.getMerchantProducts.mock.calls.length
    fireEvent.click(unpublishBtn)

    await waitFor(() => {
      expect(catalogApi.unpublishProduct).toHaveBeenCalledWith(1)
    })
    expect(catalogApi.publishProduct).not.toHaveBeenCalled()
    // 不调用旧 updateMerchantProduct status 路径
    expect(merchantApi.updateMerchantProduct).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(hasToast('商品已下架', 'success')).toBe(true)
    })
    // 成功后刷新列表
    await waitFor(() => {
      expect(merchantApi.getMerchantProducts.mock.calls.length).toBeGreaterThan(productsCallsBefore)
    })
  })

  it('inactive 商品点「上架」调用 catalogApi.publishProduct(id)', async () => {
    catalogApi.publishProduct.mockResolvedValue({ id: 2, status: 'active', publishedAt: '2024-01-01T00:00:00.000Z' })
    renderPage()
    await openProductsTab()

    const publishBtn = await screen.findByTestId('merchant-product-toggle-status-2')
    expect(publishBtn).toHaveTextContent('上架')

    fireEvent.click(publishBtn)

    await waitFor(() => {
      expect(catalogApi.publishProduct).toHaveBeenCalledWith(2)
    })
    expect(catalogApi.unpublishProduct).not.toHaveBeenCalled()
    expect(merchantApi.updateMerchantProduct).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(hasToast('商品已上架', 'success')).toBe(true)
    })
  })

  it('typed deferred：disabled commit 前同步连续点击三次仅一个请求，真实按钮 disabled 且不锁其他商品', async () => {
    const deferred = createDeferred<PublishActionResult>()
    catalogApi.unpublishProduct.mockReturnValueOnce(deferred.promise)
    renderPage()
    await openProductsTab()

    const unpublishBtn = await screen.findByTestId('merchant-product-toggle-status-1')
    const otherBtn = screen.getByTestId('merchant-product-toggle-status-2')

    // 在等待 disabled re-render 之前，同一同步 act 内连续点击三次真实按钮：
    // 三次点击都发生在同一个 React commit 内（fireEvent 同步派发 + act 批量 flush），
    // 覆盖 state commit 前的快速重复触发；per-product guard 用 ref 原子拦截。
    act(() => {
      fireEvent.click(unpublishBtn)
      fireEvent.click(unpublishBtn)
      fireEvent.click(unpublishBtn)
    })

    // 紧接着断言：commit 前连续触发也仅发出一个请求。
    expect(catalogApi.unpublishProduct).toHaveBeenCalledTimes(1)
    expect(catalogApi.publishProduct).not.toHaveBeenCalled()

    // mutation 进行中：该商品按钮真实 disabled；其他商品按钮不受影响。
    await waitFor(() => expect(unpublishBtn).toBeDisabled())
    expect(otherBtn).not.toBeDisabled()

    await act(async () => {
      deferred.resolve({ id: 1, status: 'inactive', publishedAt: '2024-01-01T00:00:00.000Z' })
    })

    await waitFor(() => {
      expect(catalogApi.unpublishProduct).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(unpublishBtn).not.toBeDisabled()
    })
  })

  it('失败不伪造成功（只显示错误），按钮恢复可 retry，retry 成功并刷新', async () => {
    const failDeferred = createDeferred<PublishActionResult>()
    catalogApi.unpublishProduct.mockReturnValueOnce(failDeferred.promise)
    catalogApi.unpublishProduct.mockResolvedValueOnce({ id: 1, status: 'inactive', publishedAt: '2024-01-01T00:00:00.000Z' })
    renderPage()
    await openProductsTab()

    const unpublishBtn = await screen.findByTestId('merchant-product-toggle-status-1')

    // 第一次尝试：服务失败。
    fireEvent.click(unpublishBtn)
    await waitFor(() => expect(unpublishBtn).toBeDisabled())
    await act(async () => {
      failDeferred.reject({ response: { data: { error: { message: '服务不可用' } } } })
    })

    await waitFor(() => {
      expect(hasToast('服务不可用', 'error')).toBe(true)
    })
    // 不伪造成功提示。
    expect(hasToast('商品已下架', 'success')).toBe(false)
    // 失败后按钮恢复，允许 retry。
    await waitFor(() => expect(unpublishBtn).not.toBeDisabled())

    const productsCallsBefore = merchantApi.getMerchantProducts.mock.calls.length

    // retry：第二次成功。
    fireEvent.click(unpublishBtn)
    await waitFor(() => {
      expect(catalogApi.unpublishProduct).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(hasToast('商品已下架', 'success')).toBe(true)
    })
    // 成功后刷新列表。
    await waitFor(() => {
      expect(merchantApi.getMerchantProducts.mock.calls.length).toBeGreaterThan(productsCallsBefore)
    })
  })

  it('分类申请 tab：渲染 CategoryApplicationPanel 且不触发 merchant 列表 mock', async () => {
    renderPage()
    // 初始在 dashboard，probe 不应存在
    expect(screen.queryByTestId('category-application-panel-host-probe')).not.toBeInTheDocument()

    // 等初始 stats 完成后，记录各 merchant 列表 mock 的调用次数
    await waitFor(() => {
      expect(merchantApi.getMerchantStats).toHaveBeenCalled()
    })
    const productsCallsBefore = merchantApi.getMerchantProducts.mock.calls.length
    const ordersCallsBefore = merchantApi.getMerchantOrders.mock.calls.length
    const settlementsCallsBefore = merchantApi.getMerchantSettlements.mock.calls.length
    const profileCallsBefore = merchantApi.getMerchantMe.mock.calls.length

    // 点击「分类申请」后 probe 出现
    fireEvent.click(screen.getByRole('button', { name: '分类申请' }))
    expect(await screen.findByTestId('category-application-panel-host-probe')).toBeInTheDocument()

    // 切换仅展示面板，不新增任何 merchant 列表调用
    expect(merchantApi.getMerchantProducts.mock.calls.length).toBe(productsCallsBefore)
    expect(merchantApi.getMerchantOrders.mock.calls.length).toBe(ordersCallsBefore)
    expect(merchantApi.getMerchantSettlements.mock.calls.length).toBe(settlementsCallsBefore)
    expect(merchantApi.getMerchantMe.mock.calls.length).toBe(profileCallsBefore)
  })
})

function enableMobileIsland() {
  vi.spyOn(window, 'matchMedia').mockImplementation(media => ({ matches: media.includes('not all and (min-width: 768px)'), media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
  useAppStore.setState({ islandNoticeAvailable: true })
}

it('unpublish shows the actual result on mobile and retains the product name', async () => {
  enableMobileIsland()
  catalogApi.unpublishProduct.mockResolvedValue({ id: 1, status: 'inactive', publishedAt: null })
  renderPage()
  await openProductsTab()
  fireEvent.click(screen.getByTestId('merchant-product-toggle-status-1'))
  await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe('商品已下架'))
  expect(useAppStore.getState().islandNotice).toMatchObject({ subtitle: '商品A', actionLabel: '管理商品' })
  expect(useAppStore.getState().toasts).toHaveLength(0)
})

it('does not announce a mismatched unpublish response as success', async () => {
  enableMobileIsland()
  catalogApi.unpublishProduct.mockResolvedValue({ id: 99, status: 'inactive', publishedAt: null })
  renderPage()
  await openProductsTab()
  fireEvent.click(screen.getByTestId('merchant-product-toggle-status-1'))
  await waitFor(() => expect(useAppStore.getState().feedbackQueue.some(t => t.type === 'warning')).toBe(true))
  expect(useAppStore.getState().islandNotice).toBeNull()
})
function fulfillmentOrder(): MerchantOrder {
  return {
    id: 77, userId: 1, productId: 1, merchantId: 1, price: 100,
    commissionRate: '0.1', commissionAmount: 10, settlementAmount: 90,
    status: 'processing', createdAt: '2026-10-06T00:00:00Z',
    product: { id: 1, name: '履约测试商品', type: 'default', icon: '' },
    availableActions: ['deliver', 'post_progress'],
  }
}
async function openFulfillmentOrders() {
  const order = fulfillmentOrder()
  merchantApi.getMerchantOrders.mockResolvedValue({items:[order],total:1,page:1,pageSize:20})
  merchantApi.getMerchantOrderDetail.mockResolvedValue(order)
  render(<MemoryRouter initialEntries={['/merchant/orders']}><MerchantDashboardPage /></MemoryRouter>)
  await screen.findByTestId('merchant-post-progress-77')
}

it('renders orders while stats are pending and keeps them visible when stats fail', async () => {
  const statsRequest = createDeferred<MerchantStats>()
  merchantApi.getMerchantStats.mockReturnValueOnce(statsRequest.promise)
  await openFulfillmentOrders()
  expect(merchantApi.getMerchantStats).toHaveBeenCalledOnce()
  expect(merchantApi.getMerchantOrders).toHaveBeenCalledOnce()
  expect(screen.getByText('履约测试商品')).toBeInTheDocument()
  await act(async () => statsRequest.reject(new Error('stats temporarily unavailable')))
  expect(screen.getByText('履约测试商品')).toBeInTheDocument()
})

it.each(['deliver', 'progress'] as const)('mobile %s completion links the exact order without publishing submitted content', async (kind) => {
  enableMobileIsland()
  merchantApi.deliverOrder.mockResolvedValue(undefined)
  merchantApi.postOrderProgress.mockResolvedValue({ok:true})
  await openFulfillmentOrders()
  if (kind === 'deliver') {
    fireEvent.click(screen.getByRole('button', {name:'发货',exact:true}))
    fireEvent.change(await screen.findByTestId('merchant-deliver-content'), {target:{value:'private-delivery-secret'}})
    fireEvent.click(screen.getByTestId('merchant-deliver-submit'))
  } else {
    fireEvent.click(screen.getByTestId('merchant-post-progress-77'))
    fireEvent.change(await screen.findByTestId('merchant-progress-note'), {target:{value:'private-progress-note'}})
    fireEvent.click(screen.getByTestId('merchant-progress-submit'))
  }
  await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe(kind === 'deliver' ? '发货成功' : '进度已更新'))
  await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
  const notice = useAppStore.getState().islandNotice!
  expect(notice.subtitle).toContain('#77')
  expect(notice.groupKey).toBe('merchant:order:77')
  expect(JSON.stringify(notice)).not.toContain('private-')
  act(() => notice.onAction?.())
  await waitFor(() => expect(screen.getByTestId('merchant-focused-order')).toHaveTextContent('#77'))
})

it('failed progress retains the form and creates no success island', async () => {
  enableMobileIsland()
  merchantApi.postOrderProgress.mockRejectedValue(new Error('offline'))
  await openFulfillmentOrders()
  fireEvent.click(screen.getByTestId('merchant-post-progress-77'))
  fireEvent.change(await screen.findByTestId('merchant-progress-note'), {target:{value:'保留这条进度'}})
  fireEvent.click(screen.getByTestId('merchant-progress-submit'))
  await waitFor(() => expect(hasToast('进度更新失败','error')).toBe(true))
  expect(screen.getByTestId('merchant-progress-note')).toHaveValue('保留这条进度')
  expect(useAppStore.getState().islandNotice).toBeNull()
})

it('inventory completion uses the server count and opens records for the imported product', async () => {
  enableMobileIsland()
  merchantApi.getMerchantProducts.mockResolvedValue({items:[{...PRODUCTS[0],deliveryMode:'instant_inventory',offers:[{
    id:11,productId:1,name:'标准规格',price:100,status:'active',deliveryMode:'instant_inventory',stockMode:'limited',stock:0,
  }]}],total:1,page:1,pageSize:20})
  merchantApi.previewMerchantOfferInventory.mockResolvedValue({canImport:true,totalRows:2,validRows:2,emptyRows:0,duplicateRows:0,existingDuplicateRows:0})
  merchantApi.importMerchantInventory.mockResolvedValue({imported:1,totalRows:2,validRows:1,skippedEmptyRows:0,duplicateRows:0,existingDuplicateRows:0})
  merchantApi.getMerchantInventoryLogs.mockResolvedValue({items:[],total:0,page:1,pageSize:10})
  renderPage()
  await openProductsTab()
  fireEvent.click(screen.getByText('管理交付库存'))
  fireEvent.change(await screen.findByTestId('merchant-inventory-content'),{target:{value:'secret-one\nsecret-two'}})
  fireEvent.click(screen.getByRole('button',{name:'预览导入内容'}))
  fireEvent.click(await screen.findByRole('button',{name:'确认导入 2 个'}))
  await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe('成功导入 1 个交付单元'))
  await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
  const notice=useAppStore.getState().islandNotice!
  expect(JSON.stringify(notice)).not.toContain('secret-one')
  act(()=>notice.onAction?.())
  await screen.findByTestId('inventory-log-modal')
  await waitFor(()=>expect(merchantApi.getMerchantInventoryLogs).toHaveBeenCalledWith(1,{page:1,pageSize:10}))
})


it('opens category application history directly from the island destination', async () => {
  render(<MemoryRouter initialEntries={['/merchant/category-applications']}><MerchantDashboardPage /></MemoryRouter>)
  expect(await screen.findByTestId('category-application-panel-host-probe')).toBeInTheDocument()
  expect(merchantApi.getMerchantOrders).not.toHaveBeenCalled()
  expect(merchantApi.getMerchantProducts).not.toHaveBeenCalled()
})

describe('merchant profile public shop entry', () => {
  const profile = (status: Merchant['status']): Merchant => ({
    id: 9, userId: 1, name: '我的店', description: '简介', status, commissionRate: '0.1',
    contactEmail: null, contactPhone: null, createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z', approvedAt: null, approvedBy: null,
  } as Merchant)

  it.each([['active', true], ['suspended', false]] as const)('%s merchant shop link: %s', async (status, visible) => {
    merchantApi.getMerchantMe.mockResolvedValue(profile(status))
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: '商家资料' }))
    expect(await screen.findByDisplayValue('我的店')).toBeInTheDocument()
    expect(screen.getByLabelText('简介')).toHaveAccessibleDescription('将展示在公开店铺页，最多展示前 500 字')
    if (visible) expect(screen.getByTestId('merchant-view-shop')).toHaveAttribute('href', '/shops/9')
    else expect(screen.queryByTestId('merchant-view-shop')).toBeNull()
  })
})

describe('merchant order action completions', () => {
  const pendingOrder = (): MerchantOrder => ({ ...fulfillmentOrder(), status: 'pending', availableActions: ['start_fulfillment', 'reject'] })
  const disputedOrder = (): MerchantOrder => ({ ...fulfillmentOrder(), status: 'disputed', availableActions: ['respond_dispute'] })

  beforeEach(() => {
    enableMobileIsland()
    useAuthStore.setState({ user: { id: 1, email: 'merchant@test.local', role: 'merchant', status: 'active', points: 100, merchant: null }, isLoggedIn: true })
    merchantApi.startFulfillment.mockResolvedValue(undefined)
    merchantApi.rejectOrder.mockResolvedValue(undefined)
  })

  async function openOrders(order: MerchantOrder, extra: MerchantOrder[] = []) {
    merchantApi.getMerchantOrders.mockResolvedValue({ items: [order, ...extra], total: 1 + extra.length, page: 1, pageSize: 20 })
    merchantApi.getMerchantOrderDetail.mockResolvedValue(order)
    render(<MemoryRouter initialEntries={['/merchant/orders']}><MerchantDashboardPage /></MemoryRouter>)
    await screen.findByText(order.product!.name)
  }

  async function checkCompletion(title: string) {
    await waitFor(() => expect(useAppStore.getState().islandNotice?.title).toBe(title))
    await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
    const notice = useAppStore.getState().islandNotice!
    expect(notice).toMatchObject({ groupKey: 'merchant:order:77', actionLabel: '查看订单', priority: 'completion' })
    expect(notice.subtitle).toContain('#77')
    expect(JSON.stringify(notice)).not.toContain('private-reject-note')
    act(() => notice.onAction?.())
    await waitFor(() => expect(merchantApi.getMerchantOrderDetail).toHaveBeenCalledWith(77))
    expect(screen.getByTestId('merchant-focused-order')).toHaveTextContent('#77')
  }

  it('waits for start success, prevents duplicate/conflicting actions on that order and leaves other orders usable', async () => {
    const deferred = createDeferred<void>()
    merchantApi.startFulfillment.mockReturnValueOnce(deferred.promise)
    await openOrders(pendingOrder(), [{ ...pendingOrder(), id: 78, product: { ...pendingOrder().product!, name: '另一个订单' } }])
    const start = screen.getByTestId('merchant-start-order-77')
    act(() => { fireEvent.click(start); fireEvent.click(start) })
    expect(merchantApi.startFulfillment).toHaveBeenCalledExactlyOnceWith(77)
    expect(start).toBeDisabled()
    expect(screen.getByTestId('merchant-reject-order-77')).toBeDisabled()
    expect(screen.getByTestId('merchant-start-order-78')).toBeEnabled()
    expect(useAppStore.getState().islandNotice).toBeNull()
    await act(async () => deferred.resolve(undefined))
    await checkCompletion('已开始履约')
  })

  it('lets an accepted order be declared unfulfillable with a full refund', async () => {
    merchantApi.reportUnfulfillable.mockResolvedValue(undefined)
    await openOrders({ ...fulfillmentOrder(), status: 'processing', availableActions: ['deliver', 'post_progress', 'report_unfulfillable'] })
    fireEvent.click(screen.getByTestId('merchant-unfulfillable-77'))
    expect(screen.getByTestId('merchant-reject-dialog')).toHaveTextContent('确认无法履约')
    fireEvent.change(screen.getByTestId('merchant-reject-note'), { target: { value: '档期取消' } })
    fireEvent.click(screen.getByTestId('merchant-reject-confirm'))
    await checkCompletion('已取消订单，冻结积分已退还')
    expect(merchantApi.reportUnfulfillable).toHaveBeenCalledExactlyOnceWith(77, { publicNote: '档期取消' })
    expect(merchantApi.rejectOrder).not.toHaveBeenCalled()
  })

  it('requires reject confirmation and preserves the remark on failure for retry', async () => {
    merchantApi.rejectOrder.mockRejectedValueOnce({ response: { data: { error: { message: '暂时无法拒单' } } } })
    await openOrders(pendingOrder())
    fireEvent.click(screen.getByTestId('merchant-reject-order-77'))
    expect(merchantApi.rejectOrder).not.toHaveBeenCalled()
    expect(screen.getByTestId('merchant-reject-dialog')).toHaveTextContent('避免重复手动补充')
    fireEvent.change(screen.getByTestId('merchant-reject-note'), { target: { value: 'private-reject-note' } })
    fireEvent.click(screen.getByTestId('merchant-reject-confirm'))
    await waitFor(() => expect(hasToast('暂时无法拒单', 'error')).toBe(true))
    expect(screen.getByTestId('merchant-reject-note')).toHaveValue('private-reject-note')
    expect(useAppStore.getState().islandNotice).toBeNull()
    fireEvent.click(screen.getByTestId('merchant-reject-confirm'))
    await checkCompletion('已拒单，冻结积分已退还')
    expect(merchantApi.rejectOrder).toHaveBeenLastCalledWith(77, { publicNote: 'private-reject-note' })
  })

  const fillRemedy = (note = '明天补发') => fireEvent.change(screen.getByTestId('merchant-dispute-note'), { target: { value: note } })

  it('submits a remedy proposal with its note and keeps the dispute open', async () => {
    merchantApi.respondDispute.mockResolvedValue({ ...disputedOrder(), availableActions: [] })
    await openOrders(disputedOrder())
    fireEvent.click(screen.getByRole('button', { name: '处理争议', exact: true }))
    expect(screen.getByTestId('merchant-dispute-resume')).toBeDisabled()
    fillRemedy()
    fireEvent.click(screen.getByTestId('merchant-dispute-resume'))
    await checkCompletion('补救方案已提交，等待买家确认')
    expect(merchantApi.respondDispute).toHaveBeenCalledExactlyOnceWith(77, { resolution: 'resume', publicNote: '明天补发' })
  })

  it('blocks the dispute action while pending and permits retry after failure', async () => {
    const deferred = createDeferred<MerchantOrder>()
    merchantApi.respondDispute.mockReturnValueOnce(deferred.promise)
    merchantApi.respondDispute.mockResolvedValueOnce({ ...disputedOrder(), status: 'processing' })
    await openOrders(disputedOrder())
    fireEvent.click(screen.getByRole('button', { name: '处理争议', exact: true }))
    fillRemedy()
    const resume = screen.getByTestId('merchant-dispute-resume')
    act(() => { fireEvent.click(resume); fireEvent.click(resume) })
    expect(merchantApi.respondDispute).toHaveBeenCalledOnce()
    expect(resume).toBeDisabled()
    expect(screen.queryByTestId('merchant-dispute-close')).toBeNull()
    expect(useAppStore.getState().islandNotice).toBeNull()
    await act(async () => deferred.reject(new Error('offline')))
    expect(hasToast('争议处理失败', 'error')).toBe(true)
    expect(resume).toBeEnabled()
    fireEvent.click(resume)
    await checkCompletion('补救方案已提交，等待买家确认')
  })

  it.each(['start', 'reject', 'dispute'] as const)('drops %s responses after a session change', async kind => {
    const deferred = createDeferred<void>()
    const disputeDeferred = createDeferred<MerchantOrder>()
    merchantApi.startFulfillment.mockReturnValueOnce(deferred.promise)
    merchantApi.rejectOrder.mockReturnValueOnce(deferred.promise)
    merchantApi.respondDispute.mockReturnValueOnce(disputeDeferred.promise)
    await openOrders(kind === 'dispute' ? disputedOrder() : pendingOrder())
    if (kind === 'start') fireEvent.click(screen.getByTestId('merchant-start-order-77'))
    else if (kind === 'reject') {
      fireEvent.click(screen.getByTestId('merchant-reject-order-77'))
      fireEvent.click(screen.getByTestId('merchant-reject-confirm'))
    } else {
      fireEvent.click(screen.getByRole('button', { name: '处理争议', exact: true }))
      fillRemedy()
      fireEvent.click(screen.getByTestId('merchant-dispute-resume'))
    }
    const loads = merchantApi.getMerchantOrders.mock.calls.length
    act(() => useAuthStore.setState({ authEpoch: useAuthStore.getState().authEpoch + 1 }))
    await act(async () => {
      deferred.resolve(undefined)
      disputeDeferred.resolve({ ...disputedOrder(), status: 'processing' })
    })
    expect(useAppStore.getState().islandNotice).toBeNull()
    expect(useAppStore.getState().toasts).toHaveLength(0)
    expect(merchantApi.getMerchantOrders).toHaveBeenCalledTimes(loads)
  })

  it('keeps desktop dispute completion as a toast', async () => {
    vi.mocked(window.matchMedia).mockImplementation(media => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
    merchantApi.respondDispute.mockResolvedValue({ ...disputedOrder(), status: 'processing' })
    await openOrders(disputedOrder())
    fireEvent.click(screen.getByRole('button', { name: '处理争议', exact: true }))
    fillRemedy()
    fireEvent.click(screen.getByTestId('merchant-dispute-resume'))
    await waitFor(() => expect(hasToast('补救方案已提交', 'success')).toBe(true))
    expect(useAppStore.getState().islandNotice).toBeNull()
  })

  it('distinguishes 500 error (retryable) from 404/invalid ID on merchant order detail route', async () => {
    merchantApi.getMerchantOrderDetail
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 500, data: { error: { message: '订单服务超时' } } } })
      .mockResolvedValueOnce(pendingOrder())

    const { unmount } = render(
      <MemoryRouter initialEntries={['/merchant/orders/77']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('merchant-order-detail-error')).toBeInTheDocument()
    expect(screen.queryByText('订单不存在或已无权查看')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('merchant-start-order-77')).toBeInTheDocument()
    unmount()

    merchantApi.getMerchantOrderDetail.mockClear()
    render(
      <MemoryRouter initialEntries={['/merchant/orders/not-a-number']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('订单不存在或已无权查看')).toBeInTheDocument()
    expect(merchantApi.getMerchantOrderDetail).not.toHaveBeenCalled()
  })

  it('rejects out-of-range Int32 order IDs without fetching and discards late responses from previous valid order', async () => {
    const deferred = createDeferred<MerchantOrder>()
    merchantApi.getMerchantOrderDetail.mockReturnValueOnce(deferred.promise)

    function NavHarness() {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate('/merchant/orders/9007199254740993')}>go-overflow</button>
          <MerchantDashboardPage />
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={['/merchant/orders/77']}>
        <Routes>
          <Route path="/merchant/orders/:orderId" element={<NavHarness />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(merchantApi.getMerchantOrderDetail).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'go-overflow' }))
    expect(await screen.findByText('订单不存在或已无权查看')).toBeInTheDocument()
    expect(merchantApi.getMerchantOrderDetail).toHaveBeenCalledTimes(1)

    await act(async () => {
      deferred.resolve(pendingOrder())
    })
    expect(screen.getByText('订单不存在或已无权查看')).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-start-order-77')).not.toBeInTheDocument()
  })

  it('shows 403/404 empty state and keeps snapshot with in-place retry banner on background 500 refresh failure', async () => {
    merchantApi.getMerchantOrderDetail.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 404, data: { error: { message: '订单不存在' } } },
    })
    const first = render(
      <MemoryRouter initialEntries={['/merchant/orders/77']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('订单不存在或已无权查看')).toBeInTheDocument()
    first.unmount()

    const retryDeferred = createDeferred<MerchantOrder>()
    merchantApi.getMerchantOrderDetail
      .mockResolvedValueOnce(pendingOrder())
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 500, data: { error: { message: '刷新超时' } } },
      })
      .mockReturnValueOnce(retryDeferred.promise)

    render(
      <MemoryRouter initialEntries={['/merchant/orders/77']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-start-order-77')).toBeInTheDocument()

    // Trigger realtime background refresh failure
    const { getInvalidationScheduler } = await import('../realtime/runtime')
    act(() => {
      getInvalidationScheduler().publishNow('merchant.orders')
    })

    expect(await screen.findByTestId('merchant-order-refresh-error', {}, { timeout: 2000 })).toBeInTheDocument()
    expect(screen.getByTestId('merchant-start-order-77')).toBeInTheDocument()

    // Manual retry preserves the loaded snapshot while in flight
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(screen.getByTestId('merchant-start-order-77')).toBeInTheDocument()

    await act(async () => {
      retryDeferred.resolve(pendingOrder())
    })
    await waitFor(() => expect(screen.queryByTestId('merchant-order-refresh-error')).not.toBeInTheDocument())
    expect(screen.getByTestId('merchant-start-order-77')).toBeInTheDocument()
  })
})

describe('MerchantDashboardPage historical read-only and role boundaries', () => {
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState())
  })

  it.each(['merchant', 'user'] as const)('keeps profile tab read-only and never loads webhook config for %s+suspended', async (role) => {
    useAuthStore.setState({
      user: {
        id: 50,
        email: `${role}-suspended@example.test`,
        role,
        status: 'active',
        points: 0,
        merchant: { id: 9, name: '停用测试店', status: 'suspended', commissionRate: '0.1' },
        merchantStatus: 'suspended',
        merchantCapabilities: ['application.read', 'history.read', 'orders.existing.write'],
      },
      isLoggedIn: true,
    })
    merchantApi.getMerchantOrders.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    merchantApi.getMerchantMe.mockResolvedValue({
      id: 9,
      userId: 50,
      name: '停用测试店',
      description: '旧简介',
      contactEmail: 'old@example.test',
      contactPhone: '13800000000',
      commissionRate: '0.1',
      status: 'suspended',
      createdAt: '2026-01-01T00:00:00.000Z',
    } as Merchant)

    render(
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(merchantApi.getMerchantOrders).toHaveBeenCalledOnce())
    expect(merchantApi.getMerchantStats).not.toHaveBeenCalled()
    expect(screen.getByTestId('merchant-readonly-banner')).toHaveTextContent('商家经营已停用')
    expect(screen.getByRole('link', { name: '查看停用说明' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '商家资料' }))
    expect(await screen.findByTestId('merchant-profile-readonly-note')).toBeVisible()
    expect(merchantApi.getMerchantMe).toHaveBeenCalledOnce()
    expect(merchantApi.getMyWebhookConfig).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull()
    expect(screen.getByDisplayValue('停用测试店')).toBeDisabled()
    fireEvent.submit(screen.getByDisplayValue('停用测试店').closest('form')!)
    expect(merchantApi.updateMerchantMe).not.toHaveBeenCalled()
  })

  it.each([
    ['pending', '商家申请审核中，当前仅可查看历史资料', '查看申请进度'],
    ['rejected', '商家申请未通过，当前仅可查看历史资料', '查看申请结果'],
  ] as const)('does not label %s applicants as suspended in the read-only banner', async (status, heading, linkText) => {
    useAuthStore.setState({
      user: {
        id: 51,
        email: `${status}@example.test`,
        role: 'user',
        status: 'active',
        points: 0,
        merchant: { id: 10, name: '申请中店铺', status, commissionRate: '0.1' },
        merchantStatus: status,
        merchantCapabilities: status === 'rejected'
          ? ['application.read', 'application.resubmit', 'history.read']
          : ['application.read', 'history.read'],
      },
      isLoggedIn: true,
    })
    merchantApi.getMerchantOrders.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })

    render(
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )

    const banner = await screen.findByTestId('merchant-readonly-banner')
    expect(banner).toHaveTextContent(heading)
    expect(banner).not.toHaveTextContent('商家经营已停用')
    expect(banner).not.toHaveTextContent('查看停用说明')
    expect(screen.getByRole('link', { name: linkText })).toHaveAttribute('href', '/merchant/apply?view=status')
  })

  it('degrades anomalous user+active accounts away from overview/stats into historical orders', async () => {
    useAuthStore.setState({
      user: {
        id: 52,
        email: 'anomalous-user-active@example.test',
        role: 'user',
        status: 'active',
        points: 0,
        merchant: { id: 11, name: '异常历史店', status: 'active', commissionRate: '0.1' },
        merchantStatus: 'active',
        // Even if a stale payload carried catalog.write without merchant role, operations must stay blocked.
        merchantCapabilities: ['application.read', 'history.read', 'catalog.write'],
      },
      isLoggedIn: true,
    })
    merchantApi.getMerchantOrders.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })

    render(
      <MemoryRouter initialEntries={['/merchant']}>
        <MerchantDashboardPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(merchantApi.getMerchantOrders).toHaveBeenCalledOnce())
    expect(merchantApi.getMerchantStats).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '概览' })).toBeNull()
    expect(screen.queryByRole('button', { name: '商品管理' })).toBeNull()
    expect(screen.queryByRole('button', { name: '经营数据' })).toBeNull()
    expect(screen.getByTestId('merchant-readonly-banner')).not.toHaveTextContent('商家经营已停用')
  })
})
