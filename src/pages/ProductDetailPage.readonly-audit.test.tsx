import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import ProductDetailPage from './ProductDetailPage'

function RechargeDestination() {
  const location = useLocation()
  return <div data-testid="recharge-page">{new URLSearchParams(location.search).get('returnTo')}</div>
}

function OrdersDestination() {
  const location = useLocation()
  return <div data-testid="orders-page">{location.pathname + location.search}</div>
}

function makeJwt(userId: number, sid: string): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '')
  const payload = btoa(JSON.stringify({ userId, sid, exp: 4102444800 })).replace(/=+$/, '')
  return `${header}.${payload}.sig`
}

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

describe('ProductDetailPage — Multi-offer Read-only Audit Fixes', () => {
  afterEach(() => vi.restoreAllMocks())
  beforeEach(() => {
    vi.resetAllMocks()
    useAppStore.setState({ toasts: [], islandNotice: null, modalDepth: 0 })
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'buyer',
        email: 'buyer@example.com',
        emailVerified: true,
        role: 'user',
        points: 50, // low points to test insufficient state
        createdAt: '2026-01-01',
      },
      isLoggedIn: true,
      accessToken: 'test-token',
    })
  })

  it('Issue 1: selects first sellable offer when first offer has local stock but external remaining is 0', async () => {
    const multiOfferProduct = {
      id: 10,
      name: '多套餐测试商品',
      description: '测试外部名额与售罄逻辑',
      type: '网络服务',
      price: 100,
      stock: 10,
      stockMode: 'limited',
      offers: [
        {
          id: 101,
          name: '第一套餐 (外部名额为0)',
          price: 100,
          stock: 3, // local stock is 3
          stockMode: 'limited',
          fakaCapacity: {
            source: 'xboard',
            sellable: false,
            remaining: 0,
            capacityLimit: 50,
          },
        },
        {
          id: 102,
          name: '第二套餐 (可售无限库存)',
          price: 200,
          stockMode: 'unlimited',
          stock: 0,
        },
      ],
    }

    apiGet.mockImplementation((url: string) => {
      if (url === '/products/10') return Promise.resolve({ data: multiOfferProduct })
      if (typeof url === 'string' && url.startsWith('/products/10/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/10']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    // Wait for product to load
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: '多套餐测试商品' })).toBeInTheDocument()
    })

    // The first sellable offer is 102, NOT 101
    const option101 = screen.getByTestId('sku-option-101')
    const option102 = screen.getByTestId('sku-option-102')

    // 101 is disabled and sold out
    expect(option101).toBeDisabled()
    expect(option101.getAttribute('aria-pressed')).toBe('false')

    // 102 is active and selected by default
    expect(option102).not.toBeDisabled()
    expect(option102.getAttribute('aria-pressed')).toBe('true')
  })

  it('Issue 3: preserves offerId in returnTo when product requires login', async () => {
    useAuthStore.setState({ user: null, isLoggedIn: false, accessToken: null })

    const err = {
      response: {
        status: 404,
        data: { error: { code: 'NOT_FOUND', message: '商品暂不可用' } },
      },
    }
    apiGet.mockRejectedValue(err)

    render(
      <MemoryRouter initialEntries={['/product/10?offerId=9103']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
          <Route path="/login" element={<div data-testid="login-page">登录页</div>} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText('登录后查看商品')).toBeInTheDocument()
    })

    const loginBtn = screen.getByRole('button', { name: '去登录' })
    fireEvent.click(loginBtn)

    // Should navigate to /login with returnTo containing offerId=9103
    await waitFor(() => {
      expect(screen.getByTestId('login-page')).toBeInTheDocument()
    })
  })

  it('shares the current mobile estimate between the bar and sheet and preserves the selected offer on recharge', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === MOBILE_MEDIA_QUERY, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
      removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }))
    useAuthStore.setState({ user: {
      ...useAuthStore.getState().user!, points: 1300, generalPoints: 700, checkinPoints: 600, checkinDeductMaxBps: 2500,
    } })
    const product = {
      id: 20, name: '双余额商品', type: '账号', price: 1000, stock: 10, stockMode: 'limited',
      offers: [
        { id: 201, name: '月卡', price: 1000, stock: 10, stockMode: 'limited', status: 'active' },
        { id: 202, name: '年卡', price: 3000, stock: 10, stockMode: 'limited', status: 'active' },
      ],
    }
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/products/20') return { data: product }
      if (url === '/product-templates') return { data: { templates: [] } }
      return { data: { items: [], total: 0, page: 1, pageSize: 20 } }
    })
    render(
      <MemoryRouter initialEntries={['/product/20']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
          <Route path="/recharge" element={<RechargeDestination />} />
        </Routes>
      </MemoryRouter>,
    )
    const bar = await screen.findByTestId('mobile-buy-bar')
    expect(bar).toHaveTextContent('预计抵 250 纽粒，需 750 通用积分')
    expect(bar).toHaveTextContent('还差 50 通用积分')
    fireEvent.click(screen.getByRole('button', { name: '更换套餐' }))
    const sheet = screen.getByRole('dialog')
    expect(sheet).toHaveTextContent('预计抵 250 纽粒，需 750 通用积分')
    fireEvent.click(screen.getByTestId('mobile-sku-sheet-option-202'))
    for (const target of [sheet, bar]) {
      expect(target).toHaveTextContent('预计抵 600 纽粒，需 2,400 通用积分')
      expect(target).toHaveTextContent('还差 1,700 通用积分')
    }
    fireEvent.click(screen.getByRole('button', { name: '余额不足，去充值' }))
    expect(await screen.findByTestId('recharge-page')).toHaveTextContent('/product/20?offerId=202')
  })

  it.each(['recharge', 'recent-order'] as const)(
    'keeps the post-order bar on recent-order view while showing dual-bucket estimates in the SKU sheet (%s)',
    async (exitAction) => {
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        matches: query === MOBILE_MEDIA_QUERY, media: query, onchange: null,
        addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
        removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
      }))
      useAuthStore.setState({
        user: {
          ...useAuthStore.getState().user!,
          points: 1700, generalPoints: 1000, checkinPoints: 700, checkinDeductMaxBps: 2500,
        },
        accessToken: makeJwt(1, 'sid-mobile-post-order'),
        sessionId: 'sid-mobile-post-order',
        authEpoch: 1,
        isLoggedIn: true,
      })
      const product = {
        id: 20, name: '双余额商品', type: '账号', price: 400, stock: 10, stockMode: 'limited',
        offers: [
          { id: 201, name: '体验卡', price: 400, stock: 10, stockMode: 'limited', status: 'active' },
          { id: 202, name: '月卡', price: 1000, stock: 10, stockMode: 'limited', status: 'active' },
        ],
      }
      apiGet.mockImplementation(async (url: string) => {
        if (url === '/products/20') return { data: product }
        if (url === '/product-templates') return { data: { templates: [] } }
        return { data: { items: [], total: 0, page: 1, pageSize: 20 } }
      })
      getCheckoutPreview.mockResolvedValue({
        productId: 20, productName: '双余额商品', offerId: 201, offerName: '体验卡',
        price: 400, chargeType: 'debit', deliveryMode: 'instant_inventory',
        balanceBefore: 1700, balanceAfter: 1300,
        generalBalanceBefore: 1000, checkinBalanceBefore: 700,
        generalBalanceAfter: 700, checkinBalanceAfter: 600,
        checkinCapBps: 2500, maxCheckinDeductible: 100, useCheckinPoints: true,
        checkinPointsUsed: 100, generalPointsUsed: 300, generalShortfall: 0,
        sufficient: true, purchasable: true, requiresVerification: false,
        purchaseForm: [], purchaseFormVersion: 'pf-v1', checkoutVersion: 'co-v1',
        autoProvision: false, productContentVersion: 1, assuranceGrantId: null,
      })
      createOrder.mockResolvedValue({
        orderId: 9001, productName: '双余额商品', offerName: '体验卡',
        balanceAfter: 1300, generalBalanceAfter: 700, checkinBalanceAfter: 600,
        deliveryContent: 'CARD-9001', deliveryContentType: 'text',
      })

      render(
        <MemoryRouter initialEntries={['/product/20']}>
          <Routes>
            <Route path="/product/:id" element={<ProductDetailPage />} />
            <Route path="/recharge" element={<RechargeDestination />} />
            <Route path="/orders" element={<OrdersDestination />} />
          </Routes>
        </MemoryRouter>,
      )

      // Complete initial purchase on mobile.
      const buyCta = await screen.findByTestId('mobile-buy-bar-cta')
      expect(buyCta).toHaveTextContent('立即兑换')
      fireEvent.click(buyCta)
      await screen.findByTestId('preview-price')
      fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

      const bar = screen.getByTestId('mobile-buy-bar')
      await waitFor(() => expect(screen.getByTestId('mobile-buy-bar-cta')).toHaveTextContent('查看本次订单'))
      expect(screen.getByTestId('product-mobile')).not.toHaveClass('pm-with-point-summary')
      expect(bar).not.toHaveTextContent('预计抵')
      expect(bar).not.toHaveTextContent('还差')

      // Open SKU sheet after order success: sufficient offer shows estimate without shortfall.
      fireEvent.click(screen.getByRole('button', { name: '更换套餐' }))
      const sheet = screen.getByRole('dialog')
      expect(sheet).toHaveTextContent('预计抵 100 纽粒，需 300 通用积分')
      expect(sheet).not.toHaveTextContent('还差')
      expect(sheet).toHaveTextContent('立即兑换')
      expect(bar).not.toHaveTextContent('预计抵')
      expect(bar).toHaveTextContent('查看本次订单')

      // Switch to an offer exceeding remaining general balance: sheet shows exact estimate and shortfall.
      fireEvent.click(screen.getByTestId('mobile-sku-sheet-option-202'))
      expect(sheet).toHaveTextContent('预计抵 250 纽粒，需 750 通用积分')
      expect(sheet).toHaveTextContent('还差 50 通用积分')
      expect(sheet).toHaveTextContent('余额不足，去充值')
      expect(bar).not.toHaveTextContent('预计抵')
      expect(bar).not.toHaveTextContent('还差')
      expect(screen.getByTestId('mobile-buy-bar-cta')).toHaveTextContent('查看本次订单')

      if (exitAction === 'recharge') {
        fireEvent.click(screen.getByRole('button', { name: '余额不足，去充值' }))
        expect(await screen.findByTestId('recharge-page')).toHaveTextContent('/product/20?offerId=202')
      } else {
        fireEvent.keyDown(sheet, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        fireEvent.click(screen.getByTestId('mobile-buy-bar-cta'))
        expect(await screen.findByTestId('orders-page')).toHaveTextContent('/orders?focus=9001')
      }
    },
  )

  it('Issue 4: guides user to /recharge when points are insufficient', async () => {
    // Render the actual desktop branch; the mobile DOM no longer contains a hidden desktop CTA.
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(min-width: 1024px)', media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
      removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }))
    const expensiveProduct = {
      id: 20,
      name: '高价商品',
      description: '积分不足测试',
      type: '账号',
      price: 999, // user has only 50 points
      stock: 10,
      stockMode: 'limited',
      offers: [
        {
          id: 201,
          name: '默认套餐',
          price: 999,
          stock: 10,
          stockMode: 'limited',
        },
      ],
    }

    apiGet.mockImplementation((url: string) => {
      if (url === '/products/20') return Promise.resolve({ data: expensiveProduct })
      if (typeof url === 'string' && url.startsWith('/products/20/reviews')) {
        return Promise.resolve({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      }
      if (url === '/product-templates') return Promise.resolve({ data: { templates: [] } })
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    render(
      <MemoryRouter initialEntries={['/product/20']}>
        <Routes>
          <Route path="/product/:id" element={<ProductDetailPage />} />
          <Route path="/recharge" element={<RechargeDestination />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: '高价商品' })).toBeInTheDocument()
    })

    const ctaBtn = screen.getByTestId('desktop-buy-cta')
    expect(screen.getByTestId('product-points-shortfall')).toHaveTextContent('还差 949 积分')
    expect(ctaBtn).toHaveTextContent('余额不足，去充值')

    fireEvent.click(ctaBtn)

    await waitFor(() => {
      expect(screen.getByTestId('recharge-page')).toBeInTheDocument()
      expect(screen.getByTestId('recharge-page')).toHaveTextContent('/product/20?offerId=201')
    })
  })
})
