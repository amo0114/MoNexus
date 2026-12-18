import { useLayoutEffect } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import type { CheckoutPreview } from '../api/orders'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'

const { apiGet, createOrder, getCheckoutPreview } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  createOrder: vi.fn(),
  getCheckoutPreview: vi.fn(),
}))

vi.mock('../components/purchaseConfirmArm', () => ({ CONFIRM_ARM_MS: 0 }))
vi.mock('../api/client', () => ({
  default: { get: apiGet, post: vi.fn(), patch: vi.fn() },
}))

vi.mock('../api/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/orders')>()
  return {
    ...actual,
    createOrder,
    getCheckoutPreview,
    getOrderAttentionCount: vi.fn().mockResolvedValue(0),
    getOrderDetail: vi.fn(),
  }
})

import ProductDetailPage from './ProductDetailPage'

const PRODUCT = {
  id: 42,
  name: '条款商品',
  description: 'desc',
  type: '充值卡密',
  icon: 'box',
  imageUrl: '',
  price: 100,
  stock: 10,
  stockMode: 'limited',
  sales: 0,
  merchant: null,
  offers: [{ id: 7, name: '默认规格', price: 100, originalPrice: null, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'limited', stock: 10, sales: 0 }],
}

const SUCCESS_ORDER = {
  orderId: 99,
  productName: '条款商品',
  price: 100,
  status: 'delivered',
  deliveryMode: 'instant_inventory',
  balanceAfter: 400,
  merchantId: null,
  merchantName: null,
}

function preview(overrides: Partial<CheckoutPreview> = {}): CheckoutPreview {
  return {
    productId: 42,
    productName: '条款商品',
    offerId: 7,
    offerName: '默认规格',
    price: 100,
    deliveryMode: 'instant_inventory',
    chargeType: 'debit',
    balanceBefore: 500,
    balanceAfter: 400,
    sufficient: true,
    purchasable: true,
    purchaseForm: [],
    purchaseFormVersion: 'pf-v1',
    checkoutVersion: 'co-v1',
    requiresVerification: false,
    autoProvision: false,
    productContentVersion: 3,
    assuranceGrantId: null,
    ...overrides,
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/product/42']}>
      <Routes>
        <Route path="/product/:id" element={<ProductDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('ProductDetailPage createOrder term fields', () => {
  it('retains the chosen account when a member-only product sends a guest to login', async () => {
    useAuthStore.setState({ user: null, accessToken: null, isLoggedIn: false })
    apiGet.mockRejectedValue({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '商品暂不可用' } } } })
    function LoginTarget() { return <div data-testid="login-return">{new URLSearchParams(useLocation().search).get('returnTo')}</div> }
    render(<MemoryRouter initialEntries={['/product/42?offerId=7&xboardAccountLinkId=chosen']}>
      <Routes><Route path="/product/:id" element={<ProductDetailPage />} /><Route path="/login" element={<LoginTarget />} /></Routes>
    </MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: '去登录' }))
    expect(await screen.findByTestId('login-return')).toHaveTextContent('/product/42?offerId=7&xboardAccountLinkId=chosen')
  })
  it('stays on the product route with resource 404 for a logged-in user (SEC-05 guide is guest-only)', async () => {
    useAuthStore.setState({ user: null, accessToken: 'token', isLoggedIn: true })
    apiGet.mockRejectedValue({ response: { status: 404, data: { error: { code: 'NOT_FOUND', message: '商品暂不可用' } } } })
    function Home() { return <div data-testid="home" /> }
    render(<MemoryRouter initialEntries={['/product/42']}>
      <Routes><Route path="/product/:id" element={<ProductDetailPage />} /><Route path="/" element={<Home />} /></Routes>
    </MemoryRouter>)
    expect(await screen.findByTestId('product-not-found')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
    expect(screen.queryByTestId('home')).toBeNull()
    expect(screen.queryByRole('button', { name: '去登录' })).toBeNull()
  })

  it.each([
    ['guest', { user: null, accessToken: null, isLoggedIn: false }],
    ['signed-in user', { user: null, accessToken: 'token', isLoggedIn: true }],
  ])('shows retryable ErrorState instead of redirecting home on transient 500 for a %s', async (_who, auth) => {
    useAuthStore.setState(auth)
    let productCalls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/42') {
        productCalls += 1
        if (productCalls === 1) {
          return Promise.reject({ response: { status: 500, data: { error: { message: '服务暂不可用' } } } })
        }
        return Promise.resolve({ data: PRODUCT })
      }
      if (typeof url === 'string' && url.startsWith('/products/42/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    function Home() { return <div data-testid="home" /> }
    render(<MemoryRouter initialEntries={['/product/42']}>
      <Routes><Route path="/product/:id" element={<ProductDetailPage />} /><Route path="/" element={<Home />} /></Routes>
    </MemoryRouter>)

    expect(await screen.findByTestId('product-load-error')).toBeInTheDocument()
    expect(screen.queryByTestId('home')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: '条款商品' })).toBeInTheDocument()
  })
  beforeEach(() => {
    vi.resetAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, modalDepth: 0 })
    useAuthStore.setState({
      user: {
        id: 1,
        email: 'buyer@test.local',
        role: 'user',
        status: 'active',
        points: 500,
        merchant: null,
      },
      accessToken: 'token',
      isLoggedIn: true,
      authEpoch: useAuthStore.getState().authEpoch + 1,
    })
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/42') return Promise.resolve({ data: PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/42/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    getCheckoutPreview.mockResolvedValue(preview())
    createOrder.mockResolvedValue(SUCCESS_ORDER)
  })

  it.each([
    ['guest', { user: null, accessToken: null, isLoggedIn: false }],
    ['signed-in user', null],
  ])('shows the shared layout skeleton without product data while loading for a %s', async (_who, auth) => {
    if (auth) useAuthStore.setState(auth)
    let resolveProduct!: (value: { data: typeof PRODUCT }) => void
    const fallback = apiGet.getMockImplementation()!
    apiGet.mockImplementation((url: string) => (url === '/products/42'
      ? new Promise((resolve) => { resolveProduct = resolve })
      : fallback(url)))
    renderPage()

    const loading = screen.getByTestId('product-detail-loading')
    expect(loading).toHaveAttribute('role', 'status')
    expect(loading.querySelector('[data-testid="product-detail-skeleton"]')).not.toBeNull()
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.queryByText('条款商品')).toBeNull()
    expect(screen.queryByText('默认规格')).toBeNull()
    expect(screen.queryByText(/积分/)).toBeNull()
    expect(loading.querySelectorAll('img, video, button, a')).toHaveLength(0)

    await act(async () => { resolveProduct({ data: PRODUCT }) })
    expect(screen.queryByTestId('product-detail-loading')).toBeNull()
    expect((await screen.findAllByText('条款商品')).length).toBeGreaterThan(0)
  })

  it('sends expectedProductContentVersion and expectedAssuranceGrantId from the confirmed preview, including null grant id', async () => {
    renderPage()
    expect(await screen.findByTestId('product-gallery')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: '立即兑换' })[0])
    await screen.findByTestId('purchase-modal')
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1))
    expect(createOrder).toHaveBeenCalledWith(42, expect.objectContaining({
      expectedPrice: 100,
      expectedPurchaseFormVersion: 'pf-v1',
      expectedCheckoutVersion: 'co-v1',
      expectedProductContentVersion: 3,
      expectedAssuranceGrantId: null,
    }))
    const options = createOrder.mock.calls[0][1]
    expect(Object.prototype.hasOwnProperty.call(options, 'expectedAssuranceGrantId')).toBe(true)
  })

  it('refreshes availability after buying the last unit without requesting reviews again', async () => {
    const lastUnit = {
      ...PRODUCT,
      offers: [{ ...PRODUCT.offers[0], stock: 1, availability: { status: 'available' } }],
      availability: { status: 'available' },
    }
    const afterPurchase = {
      ...PRODUCT,
      offers: [{ ...PRODUCT.offers[0], stock: 0, availability: { status: 'unavailable' } }],
      availability: { status: 'unavailable' },
    }
    let detailCalls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/42') {
        detailCalls += 1
        return Promise.resolve({ data: detailCalls === 1 ? lastUnit : afterPurchase })
      }
      if (typeof url === 'string' && url.startsWith('/products/42/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    renderPage()
    expect(await screen.findByTestId('inflow-buy-cta')).toHaveTextContent('立即兑换')

    fireEvent.click(screen.getAllByRole('button', { name: '立即兑换' })[0])
    await screen.findByTestId('purchase-modal')
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1))

    await waitFor(() => expect(screen.getByTestId('inflow-buy-cta')).toHaveTextContent('该套餐暂不可售'))
    expect(screen.getByTestId('inflow-buy-cta')).toBeDisabled()
    expect(detailCalls).toBe(2)
    expect(apiGet.mock.calls.filter(([url]) => url === '/products/42/reviews')).toHaveLength(1)
  })

  it('renders only the skeleton and removes the previous checkout in the first A-to-B commit', async () => {
    const fallback = apiGet.getMockImplementation()!
    let resolveProductB!: (value: { data: typeof PRODUCT }) => void
    apiGet.mockImplementation((url: string) => url === '/products/43'
      ? new Promise(resolve => { resolveProductB = resolve })
      : fallback(url))
    const firstCommit = vi.fn()
    function RouteProbe() {
      const location = useLocation()
      const navigate = useNavigate()
      useLayoutEffect(() => {
        if (location.pathname === '/product/43') {
          firstCommit({
            loading: Boolean(document.querySelector('[data-testid="product-detail-loading"]')),
            previousProduct: document.body.textContent?.includes(PRODUCT.name),
            gallery: Boolean(document.querySelector('[data-testid="product-gallery"]')),
            buyCta: Boolean(document.querySelector('[data-testid="inflow-buy-cta"]')),
            checkout: Boolean(document.querySelector('[data-testid="purchase-modal"]')),
          })
        }
      }, [location.pathname])
      return <button type="button" onClick={() => navigate('/product/43')}>前往商品 B</button>
    }
    render(
      <MemoryRouter initialEntries={['/product/42']}>
        <Routes><Route path="/product/:id" element={<ProductDetailPage />} /></Routes>
        <RouteProbe />
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByTestId('inflow-buy-cta'))
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '前往商品 B', hidden: true }))
    expect(firstCommit).toHaveBeenNthCalledWith(1, {
      loading: true, previousProduct: false, gallery: false, buyCta: false, checkout: false,
    })
    await act(async () => resolveProductB({ data: { ...PRODUCT, id: 43, name: '商品 B' } }))
    expect(await screen.findByRole('heading', { level: 1, name: '商品 B' })).toBeInTheDocument()
  })

  async function submitCheckout() {
    fireEvent.click(await screen.findByTestId('inflow-buy-cta'))
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
  }

  it('rotates the checkout key after a definite 4xx business rejection', async () => {
    createOrder.mockRejectedValueOnce({
      response: { status: 400, data: { error: { code: 'POINT_INSUFFICIENT', message: '积分不足' } } },
    })
    renderPage()
    await submitCheckout()
    await waitFor(() => expect(useAppStore.getState().toasts).toContainEqual(expect.objectContaining({ message: '积分不足' })))
    expect(screen.queryByText('兑换结果待确认')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    expect(createOrder.mock.calls[0][1].idempotencyKey).not.toBe(createOrder.mock.calls[1][1].idempotencyKey)
  })

  it.each([
    ['timeout', Object.assign(new Error('timed out'), { code: 'ECONNABORTED' })],
    ['503', { response: { status: 503, data: { error: { code: 'BAD_REQUEST' } } } }],
    ['still processing', { response: { status: 409, data: { error: { code: 'CONFLICT' } } } }],
  ])('replays the same request after %s and reopening checkout', async (_type, error) => {
    getCheckoutPreview.mockResolvedValue(preview({
      purchaseForm: [{ key: 'cluster', label: '节点', type: 'text', required: true }],
    }))
    createOrder.mockRejectedValueOnce(error)
    createOrder.mockResolvedValueOnce({ ...SUCCESS_ORDER, idempotentReplay: true })
    renderPage()
    fireEvent.click(await screen.findByTestId('inflow-buy-cta'))
    fireEvent.change(await screen.findByTestId('purchase-field-cluster'), { target: { value: 'ap-east-1' } })
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    const recovery = await screen.findByRole('dialog', { name: '兑换结果待确认' })
    expect(recovery).toHaveTextContent('系统已保留原请求凭证防止重复扣款')
    fireEvent.click(within(recovery).getByRole('button', { name: '关闭' }))
    expect(screen.getByTestId('inflow-buy-cta')).toHaveTextContent('确认上次兑换结果')
    fireEvent.click(screen.getByTestId('inflow-buy-cta'))
    fireEvent.click(await screen.findByRole('button', { name: '用原单安全重试' }))
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    expect(createOrder.mock.calls[1]).toEqual(createOrder.mock.calls[0])
    expect(createOrder.mock.calls[1][1].formAnswers).toEqual({ cluster: 'ap-east-1' })
    expect(getCheckoutPreview).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('success-modal-title')).toBeInTheDocument()
    expect(screen.queryByTestId('purchase-modal')).toBeNull()
  })

  it('keeps all checkout recovery actions at least 44px tall', async () => {
    createOrder.mockRejectedValueOnce(new Error('connection lost'))
    renderPage()
    await submitCheckout()
    const recovery = await screen.findByRole('dialog', { name: '兑换结果待确认' })
    for (const name of ['用原单安全重试', '查看我的订单', '已核对订单，放弃原请求']) {
      expect(within(recovery).getByRole('button', { name })).toHaveClass('min-h-11')
    }
  })

  it('keeps the original key when a replay is rejected before the idempotency lookup', async () => {
    createOrder
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockRejectedValueOnce({ response: { status: 403, data: { error: { code: 'FORBIDDEN' } } } })
    renderPage()
    await submitCheckout()
    fireEvent.click(await screen.findByRole('button', { name: '用原单安全重试' }))
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: '用原单安全重试' }))
    expect(await screen.findByTestId('success-modal-title')).toBeInTheDocument()
    expect(createOrder.mock.calls[1]).toEqual(createOrder.mock.calls[0])
    expect(createOrder.mock.calls[2]).toEqual(createOrder.mock.calls[0])
  })

  it('keeps the pending request across route unmounts and can replay with an unavailable offer', async () => {
    let rejectCheckout!: (reason: Error) => void
    createOrder.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectCheckout = reject }))
    function OrdersTarget() {
      const navigate = useNavigate()
      return <button type="button" onClick={() => navigate('/product/42')}>返回商品</button>
    }
    function LeaveProduct() {
      const navigate = useNavigate()
      return <button type="button" onClick={() => navigate('/orders')}>离开商品</button>
    }
    const fallback = apiGet.getMockImplementation()!
    const available = { ...PRODUCT, offers: [{ ...PRODUCT.offers[0], stock: 1, availability: { status: 'available' } }] }
    const soldOut = { ...PRODUCT, offers: [{ ...PRODUCT.offers[0], stock: 0, availability: { status: 'unavailable' } }] }
    apiGet.mockImplementation(url => url === '/products/42' ? Promise.resolve({ data: available }) : fallback(url))
    render(
      <MemoryRouter initialEntries={['/product/42']}>
        <LeaveProduct />
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
          <Route path="/orders" element={<OrdersTarget />} />
        </Routes>
      </MemoryRouter>,
    )
    await submitCheckout()
    expect(createOrder).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '离开商品', hidden: true }))
    await screen.findByRole('button', { name: '返回商品' })
    await act(async () => rejectCheckout(new Error('connection interrupted')))
    apiGet.mockImplementation(url => url === '/products/42' ? Promise.resolve({ data: soldOut }) : fallback(url))
    fireEvent.click(screen.getByRole('button', { name: '返回商品' }))
    expect(await screen.findByTestId('inflow-buy-cta')).toHaveTextContent('确认上次兑换结果')
    fireEvent.click(screen.getByTestId('inflow-buy-cta'))
    fireEvent.click(await screen.findByRole('button', { name: '查看我的订单' }))
    fireEvent.click(await screen.findByRole('button', { name: '返回商品' }))
    expect(await screen.findByTestId('inflow-buy-cta')).toHaveTextContent('确认上次兑换结果')
    fireEvent.click(screen.getByTestId('inflow-buy-cta'))
    fireEvent.click(await screen.findByRole('button', { name: '用原单安全重试' }))
    expect(await screen.findByTestId('success-modal-title')).toBeInTheDocument()
    expect(createOrder.mock.calls[1]).toEqual(createOrder.mock.calls[0])
  })

  it('clears unknown requests on an auth epoch change', async () => {
    createOrder.mockRejectedValueOnce(new Error('network failure'))
    renderPage()
    await submitCheckout()
    await screen.findByRole('dialog', { name: '兑换结果待确认' })

    const epoch = useAuthStore.getState().authEpoch
    act(() => useAuthStore.setState({ authEpoch: epoch + 1 }))
    expect(screen.queryByTestId('purchase-modal')).toBeNull()
    act(() => useAuthStore.setState({ authEpoch: epoch }))
    await submitCheckout()
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    expect(createOrder.mock.calls[1][1].idempotencyKey).not.toBe(createOrder.mock.calls[0][1].idempotencyKey)
  })

  it('requires explicit abandonment when the server replay window has expired', async () => {
    createOrder.mockRejectedValueOnce({
      response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_EXPIRED' } } },
    })
    renderPage()
    await submitCheckout()
    expect(await screen.findByText(/原请求凭证已过期/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '用原单安全重试' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '已核对订单，放弃原请求' }))
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    expect(createOrder.mock.calls[1][1].idempotencyKey).not.toBe(createOrder.mock.calls[0][1].idempotencyKey)
  })

  it('drops a post-purchase refresh that lands after leaving and returning to the same product', async () => {
    const withStatus = (status: string, stock: number) => ({
      ...PRODUCT,
      offers: [{ ...PRODUCT.offers[0], stock, availability: { status } }],
      availability: { status },
    })
    let resolveStaleRefresh!: (value: unknown) => void
    let detailCalls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/42') {
        detailCalls += 1
        if (detailCalls === 1) return Promise.resolve({ data: withStatus('available', 1) })
        // 2nd call = post-purchase refresh, held until after the user came back.
        if (detailCalls === 2) return new Promise(resolve => { resolveStaleRefresh = resolve })
        return Promise.resolve({ data: withStatus('unavailable', 0) })
      }
      if (url === '/products/43') return Promise.resolve({ data: { ...PRODUCT, id: 43, name: '另一件商品' } })
      if (typeof url === 'string' && /^\/products\/4[23]\/reviews/.test(url)) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    function Nav() {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate('/product/43')}>go B</button>
          <button type="button" onClick={() => navigate('/product/42')}>go A</button>
        </>
      )
    }
    render(
      <MemoryRouter initialEntries={['/product/42']}>
        <Nav />
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('inflow-buy-cta')).toHaveTextContent('立即兑换')
    fireEvent.click(screen.getAllByRole('button', { name: '立即兑换' })[0])
    await screen.findByTestId('purchase-modal')
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(detailCalls).toBe(2))

    fireEvent.click(screen.getByRole('button', { name: 'go B', hidden: true }))
    expect(await screen.findByRole('heading', { level: 1, name: '另一件商品' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'go A', hidden: true }))
    await waitFor(() => expect(screen.getByTestId('inflow-buy-cta')).toHaveTextContent('该套餐暂不可售'))

    await act(async () => {
      resolveStaleRefresh({ data: withStatus('available', 1) })
    })
    expect(screen.getByTestId('inflow-buy-cta')).toHaveTextContent('该套餐暂不可售')
    expect(screen.getByTestId('inflow-buy-cta')).toBeDisabled()
  })

  it('links the fallback platform FAQ from tablet chapter navigation', async () => {
    renderPage()
    const faq = await screen.findByTestId('product-section-faq')
    expect(faq).toHaveTextContent('兑换后可以退款吗？')
    const nav = screen.getByRole('navigation', { name: '商品章节' })
    expect(within(nav).getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', '#' + faq.id)
  })

  it('renders Header-First SPU hierarchy and pure component 4:3 gallery with pagination', async () => {
    const MULTI_OFFER_PRODUCT = {
      id: 43,
      name: '开发者 API 额度包',
      description: '按需选择额度，交付后在订单中查看凭据。',
      type: 'AI 算力',
      icon: 'zap',
      imageUrl: 'https://example.com/cover1.png',
      images: ['https://example.com/cover1.png', 'https://example.com/cover2.png'],
      price: 199,
      originalPrice: 299,
      stock: 50,
      stockMode: 'standard',
      sales: 12,
      merchant: { id: 1, name: 'OpenPlatform' },
      offers: [
        { id: 11, name: '标准包 · 50M', price: 199, originalPrice: 299, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'standard', stock: 50, sales: 10, validityDays: 90 },
        { id: 12, name: '高通量包 · 200M', price: 699, originalPrice: 999, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'standard', stock: 20, sales: 2, validityDays: 180 },
      ],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/43') return Promise.resolve({ data: MULTI_OFFER_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/43/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/43']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    // 1. Header-First: Title & Description are at top
    expect(await screen.findByRole('heading', { level: 1, name: '开发者 API 额度包' })).toBeInTheDocument()
    expect(screen.getByText('按需选择额度，交付后在订单中查看凭据。')).toBeInTheDocument()

    // 2. 4:3 Gallery with component-rendered 1 / 2 indicator
    expect(screen.getByTestId('product-gallery')).toBeInTheDocument()
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(screen.getByTestId('product-gallery-prev')).toBeInTheDocument()
    expect(screen.getByTestId('product-gallery-next')).toBeInTheDocument()

    // 3. Platform policy text check
    expect(screen.getAllByText('平台协助售后与争议处理，不另作先行垫付承诺。').length).toBeGreaterThan(0)
  })

  it('decouples offer selection from checkout modal: clicking offer updates price but does NOT open modal', async () => {
    const MULTI_OFFER_PRODUCT = {
      id: 43,
      name: '开发者 API 额度包',
      description: '按需选择额度，交付后在订单中查看凭据。',
      type: 'AI 算力',
      icon: 'zap',
      imageUrl: 'https://example.com/cover1.png',
      images: ['https://example.com/cover1.png'],
      price: 199,
      originalPrice: 299,
      stock: 50,
      stockMode: 'standard',
      sales: 12,
      merchant: { id: 1, name: 'OpenPlatform' },
      offers: [
        { id: 11, name: '标准包 · 50M', price: 199, originalPrice: 299, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'standard', stock: 50, sales: 10, validityDays: 90 },
        { id: 12, name: '高通量包 · 200M', price: 699, originalPrice: 999, status: 'active', deliveryMode: 'instant_inventory', stockMode: 'standard', stock: 20, sales: 2, validityDays: 180 },
      ],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/43') return Promise.resolve({ data: MULTI_OFFER_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/43/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    getCheckoutPreview.mockResolvedValue(preview({ productId: 43, offerId: 12, price: 699 }))
    useAuthStore.setState({
      user: {
        id: 1,
        email: 'buyer@test.local',
        role: 'user',
        status: 'active',
        points: 1000,
        merchant: null,
      },
      accessToken: 'token',
      isLoggedIn: true,
    })

    render(
      <MemoryRouter initialEntries={['/product/43']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    await screen.findByRole('heading', { level: 1, name: '开发者 API 额度包' })

    // Find offer 12 option (inside desktop sidebar or mobile flow)
    const offer12Buttons = screen.getAllByTestId('sku-option-12')
    expect(offer12Buttons.length).toBeGreaterThan(0)

    // Click the offer to select it
    fireEvent.click(offer12Buttons[0])

    // Verify modal is NOT opened by selecting an offer
    expect(screen.queryByTestId('purchase-modal')).toBeNull()

    // Now click the CTA button "立即兑换"
    const redeemButtons = screen.getAllByRole('button', { name: '立即兑换' })
    fireEvent.click(redeemButtons[0])

    // Verify PurchaseModal is now opened
    await screen.findByTestId('purchase-modal')
  })

  it('handles empty offers without crashing and displays safe non-purchasable state', async () => {
    const NO_OFFERS_PRODUCT = {
      id: 44,
      name: '无套餐商品',
      description: '测试无套餐情况',
      type: '虚拟商品',
      icon: 'box',
      imageUrl: '',
      price: 99,
      stock: 0,
      stockMode: 'limited',
      sales: 0,
      offers: [],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/44') return Promise.resolve({ data: NO_OFFERS_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/44/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/44']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    // Verify header and page load safely without crashing
    expect(await screen.findByRole('heading', { level: 1, name: '无套餐商品' })).toBeInTheDocument()
    // Verify disabled CTA button
    const buttons = screen.getAllByRole('button', { name: /该套餐暂不可售|暂无可售套餐/ })
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons[0]).toBeDisabled()
  })

  it('gates purchase on the selected offer, not the product summary, and never borrows the representative Faka quota', async () => {
    const faka = (remaining: number | null, source: 'xboard' | 'unavailable') => ({
      remaining, capacityLimit: 10, sellable: source === 'xboard', source,
    })
    const AVAILABILITY_PRODUCT = {
      ...PRODUCT,
      id: 45,
      name: '多套餐可售状态',
      availability: { status: 'available' },
      fakaCapacity: faka(7, 'xboard'), // representative snapshot of another plan
      offers: [
        { id: 51, name: '外部满额', price: 100, originalPrice: null, status: 'active', deliveryMode: 'manual_service', stockMode: 'unlimited', stock: 0, sales: 0, fakaCapacity: faka(4, 'xboard'), availability: { status: 'unavailable' } },
        { id: 52, name: '外部待确认', price: 100, originalPrice: null, status: 'active', deliveryMode: 'manual_service', stockMode: 'unlimited', stock: 0, sales: 0, fakaCapacity: faka(null, 'unavailable'), availability: { status: 'unknown' } },
        { id: 53, name: '本地套餐', price: 100, originalPrice: null, status: 'active', deliveryMode: 'manual_service', stockMode: 'limited', stock: 2, sales: 0, availability: { status: 'available' } },
      ],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/45') return Promise.resolve({ data: AVAILABILITY_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/45/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    render(
      <MemoryRouter initialEntries={['/product/45?offerId=51']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // Explicitly selected unavailable offer: blocked although the product is available.
    const cta = await screen.findByTestId('inflow-buy-cta')
    expect(cta).toHaveTextContent('该套餐暂不可售')
    expect(cta).toBeDisabled()

    // Unknown offer: selectable, original purchase entry, no number/"不限" from any snapshot.
    fireEvent.click(screen.getByTestId('sku-option-52'))
    expect(screen.getByTestId('inflow-buy-cta')).toHaveTextContent('立即兑换')
    expect(screen.getByTestId('inflow-buy-cta')).not.toBeDisabled()
    expect(screen.getByText('待确认', { selector: 'strong' })).toBeInTheDocument()

    // Local offer: its own stock, not the product's representative Xboard quota (7).
    fireEvent.click(screen.getByTestId('sku-option-53'))
    expect(screen.getByText('库存:', { exact: false }).querySelector('strong')).toHaveTextContent('2')
  })

  it('preselects the first available offer, then the first unknown one', async () => {
    const offer = (id: number, status: string) => ({
      id, name: `套餐${id}`, price: 100, originalPrice: null, status: 'active', deliveryMode: 'manual_service',
      stockMode: 'unlimited', stock: 0, sales: 0, availability: { status },
    })
    const respond = (offers: unknown[]) => apiGet.mockImplementation((url: string) => {
      if (url === '/products/46') return Promise.resolve({ data: { ...PRODUCT, id: 46, name: '初始套餐', offers } })
      if (typeof url === 'string' && url.startsWith('/products/46/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })
    const renderAt = () => render(
      <MemoryRouter initialEntries={['/product/46']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    respond([offer(61, 'unavailable'), offer(62, 'unknown'), offer(63, 'available')])
    const first = renderAt()
    expect(await screen.findByTestId('sku-option-63')).toHaveAttribute('aria-pressed', 'true')
    first.unmount()

    respond([offer(61, 'unavailable'), offer(62, 'unknown')])
    renderAt()
    expect(await screen.findByTestId('sku-option-62')).toHaveAttribute('aria-pressed', 'true')
  })

  it('renders rating-summary with score and count when ratingCount > 0', async () => {
    const RATED_PRODUCT = {
      id: 45,
      name: '高分商品',
      description: '测试评价概览',
      type: '虚拟商品',
      icon: 'box',
      imageUrl: '',
      price: 100,
      stock: 10,
      sales: 5,
      ratingAvg: 4.8,
      ratingCount: 12,
      offers: [{ id: 1, name: '默认', price: 100, stock: 10 }],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/45') return Promise.resolve({ data: RATED_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/45/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/45']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    const summary = await screen.findByTestId('rating-summary')
    expect(summary).toBeInTheDocument()
    expect(summary).toHaveTextContent('4.8')
    expect(summary).toHaveTextContent('12')
  })

  it('does NOT display 现货即发 for manual service products and renders delivery disclosures', async () => {
    const MANUAL_PRODUCT = {
      id: 46,
      name: '人工商品',
      description: '人工处理',
      type: '人工服务',
      icon: 'user',
      imageUrl: '',
      price: 100,
      stock: 10,
      sales: 1,
      offers: [{
        id: 1,
        name: '标准版',
        price: 100,
        stock: 10,
        deliveryMode: 'manual_service',
        fixedContentType: 'file',
        deliveryFileSize: 1048576,
        deliveryFields: [{ key: 'email', label: '开通邮箱', type: 'text' }],
        autoProvision: true,
      }],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/46') return Promise.resolve({ data: MANUAL_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/46/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/46']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    await screen.findByRole('heading', { level: 1, name: '人工商品' })

    // "现货即发" should NOT be present
    expect(screen.queryByText('现货即发')).toBeNull()

    // Pre-purchase disclosures should be rendered
    expect(screen.getAllByTestId('file-delivery-preview').length).toBeGreaterThan(0)
    expect(screen.getAllByTestId('delivery-template-preview').length).toBeGreaterThan(0)
    expect(screen.getAllByTestId('auto-provision-disclosure').length).toBeGreaterThan(0)
  })

  it('updates mid-screen floating purchase bar dynamically on resize event without duplicating CTA', async () => {
    const RESIZE_PRODUCT = {
      id: 47,
      name: '中屏缩放测试商品',
      description: '测试同一中屏断点缩放时购买栏的响应状态',
      type: '人工服务',
      icon: 'box',
      imageUrl: '',
      price: 199,
      stock: 10,
      stockMode: 'limited',
      sales: 1,
      offers: [
        { id: 1, name: '套餐 1', price: 199, originalPrice: null, status: 'active', deliveryMode: 'manual_service', stockMode: 'limited', stock: 10, sales: 0 },
        { id: 2, name: '套餐 2', price: 299, originalPrice: null, status: 'active', deliveryMode: 'manual_service', stockMode: 'limited', stock: 5, sales: 0 },
      ],
    }
    apiGet.mockImplementation((url: string) => {
      if (url === '/products/47') return Promise.resolve({ data: RESIZE_PRODUCT })
      if (typeof url === 'string' && url.startsWith('/products/47/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/47']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    await screen.findByRole('heading', { level: 1, name: '中屏缩放测试商品' })
    const inflowCard = screen.getByTestId('inflow-buy-card')
    expect(inflowCard).toBeInTheDocument()

    // 1. When in-flow card is scrolled past navbar (rect.bottom <= navbar height), bottom bar appears
    vi.spyOn(inflowCard, 'getBoundingClientRect').mockReturnValue({
      bottom: 30, // scrolled past 64/73px navbar
      top: -200,
      height: 230,
      width: 700,
      left: 0,
      right: 700,
      x: 0,
      y: -200,
      toJSON: () => {},
    })
    fireEvent(window, new Event('scroll'))
    expect(screen.getByTestId('mobile-buy-bar')).toBeInTheDocument()

    // 2. When window resizes within mid-screen breakpoint (e.g. 768 -> 1023) and in-flow card re-enters view:
    vi.spyOn(inflowCard, 'getBoundingClientRect').mockReturnValue({
      bottom: 180, // re-entered viewport (> navbar height)
      top: 20,
      height: 160,
      width: 950,
      left: 0,
      right: 950,
      x: 0,
      y: 20,
      toJSON: () => {},
    })
    fireEvent(window, new Event('resize'))
    // Floating bottom bar must yield and disappear to maintain strict Single-CTA
    expect(screen.queryByTestId('mobile-buy-bar')).toBeNull()

    // 3. A long tablet layout pushes the in-flow CTA below the first screen: the bar stands in for it
    vi.spyOn(inflowCard, 'getBoundingClientRect').mockReturnValue({
      bottom: window.innerHeight + 180,
      top: window.innerHeight + 20,
      height: 160,
      width: 700,
      left: 0,
      right: 700,
      x: 0,
      y: window.innerHeight + 20,
      toJSON: () => {},
    })
    fireEvent(window, new Event('scroll'))
    expect(screen.getByTestId('mobile-buy-bar')).toBeInTheDocument()
  })

  it('recovers from HTTP 409 CHECKOUT_CHANGED: catches error, shows notice, preserves input, and confirms with new checkoutVersion and rotated idempotencyKey', async () => {
    let callCount = 0
    const keysPassed: string[] = []
    createOrder.mockImplementation(async (_productId, options) => {
      callCount++
      keysPassed.push(options.idempotencyKey)
      if (callCount === 1) {
        const error: any = new Error('结算版本已更新')
        error.response = {
          status: 409,
          data: {
            error: {
              code: 'CHECKOUT_CHANGED',
              message: '商品结算版本已更新，请重新确认',
            },
          },
        }
        throw error
      }
      return {
        orderId: 1002,
        productName: '条款商品',
        price: options.expectedPrice,
        status: 'delivered',
        deliveryMode: 'instant_inventory',
        balanceAfter: 400,
        merchantId: null,
        merchantName: null,
      }
    })

    getCheckoutPreview
      .mockResolvedValueOnce(preview({
        price: 100,
        checkoutVersion: 'co-v1',
        purchaseForm: [{ key: 'cluster', label: '节点', type: 'text', required: true }],
      }))
      .mockResolvedValueOnce(preview({
        price: 100,
        checkoutVersion: 'co-v2',
        purchaseForm: [{ key: 'cluster', label: '节点', type: 'text', required: true }],
      }))

    renderPage()
    expect(await screen.findByTestId('product-gallery')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: '立即兑换' })[0])
    await screen.findByTestId('purchase-modal')
    await screen.findByTestId('preview-price')

    const input = screen.getByTestId('purchase-field-cluster')
    fireEvent.change(input, { target: { value: 'ap-east-1' } })

    // First submit attempt -> fails with 409 CHECKOUT_CHANGED
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    // Intercepted and notice shown, preview refreshed, input preserved
    await screen.findByTestId('price-changed-notice')
    expect(screen.getByTestId('purchase-field-cluster')).toHaveValue('ap-east-1')

    // Second submit attempt -> re-confirms with co-v2 and rotated idempotencyKey
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2))
    expect(createOrder.mock.calls[0][1].expectedCheckoutVersion).toBe('co-v1')
    expect(createOrder.mock.calls[1][1].expectedCheckoutVersion).toBe('co-v2')
    expect(createOrder.mock.calls[1][1].formAnswers).toEqual({ cluster: 'ap-east-1' })

    // Rotated idempotency key
    expect(keysPassed.length).toBe(2)
    expect(keysPassed[0]).not.toBe(keysPassed[1])
  })
})

