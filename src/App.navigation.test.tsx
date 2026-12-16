import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import api from './api/client'
import type { OrderPage } from './api/orders'
import { useAppStore } from './stores/appStore'
import { useAuthStore } from './stores/authStore'
import type { AuthUser } from './types/merchant'
import {
  clearMerchantSupportInviteToken,
  peekMerchantSupportInviteToken,
} from './utils/merchantSupportInviteHandoff'

// Keep the production router, auth guard, avatar logout and orders page mounted.
// Replace unrelated app chrome and hold the product module until the test releases it.
vi.mock('./components/Layout', async () => {
  const { default: UserAvatarHoverCard } = await import('./components/UserAvatarHoverCard')
  return {
    default: function NavigationLayout({ children }: { children: ReactNode }) {
      const user = useAuthStore((state) => state.user)
      return (
        <>
          <nav aria-label="应用导航">{user && <UserAvatarHoverCard user={user} />}</nav>
          <main>{children}</main>
        </>
      )
    },
  }
})

vi.mock('./pages/StorePage', () => ({
  default: () => <Link to="/product/42">查看商品</Link>,
}))

vi.mock('./pages/LoginPage', () => ({
  default: () => <h1>登录页面</h1>,
}))

let releaseProductChunk!: () => void
const productChunk = new Promise<void>((resolve) => { releaseProductChunk = resolve })
const adminPageImported = vi.fn()
const profilePageImported = vi.fn()
const merchantDashboardImported = vi.fn()

vi.mock('./pages/ProductDetailPage', async () => {
  await productChunk
  return { default: () => <h1>已加载商品</h1> }
})

vi.mock('./pages/AdminPage', () => {
  adminPageImported()
  return { default: () => <h1>管理后台</h1> }
})

vi.mock('./pages/ProfilePage', () => {
  profilePageImported()
  return { default: () => <h1>个人中心</h1> }
})

vi.mock('./pages/MerchantDashboardPage', () => {
  merchantDashboardImported()
  return { default: () => <h1>商家中心</h1> }
})

const user: AuthUser = {
  id: 101, email: 'buyer@synthetic.test', role: 'user', status: 'active',
  points: 500, merchant: null,
}
const orders: OrderPage = {
  items: [{
    id: 901, orderNo: 'ORD-901', price: 100, status: 'delivered',
    deliveryMode: 'instant_inventory', createdAt: '2026-09-01T00:00:00.000Z', merchant: null,
    product: { id: 42, name: '测试订单商品', type: '充值卡密', icon: 'box', imageUrl: null, deliveryMode: 'instant_inventory' },
  }],
  total: 12, counts: { all: 12, active: 0, delivered: 12, done: 0 }, page: 1, pageSize: 10,
}

function signIn(userProfile: AuthUser = user) {
  const sid = 'navigation-test-session'
  const payload = btoa(JSON.stringify({ userId: user.id, sid, role: userProfile.role, exp: 4102444800 })).replace(/=+$/, '')
  useAuthStore.setState({ user: userProfile, accessToken: `header.${payload}.sig`, sessionId: sid, isLoggedIn: true })
}

describe('App browser navigation', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/')
    useAuthStore.setState(useAuthStore.getInitialState())
    useAppStore.setState({ loadRegistry: vi.fn().mockResolvedValue(undefined) })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.spyOn(api, 'get').mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: user }
      if (url === '/orders/page') return { data: orders }
      if (url === '/orders/attention-count') return { data: { count: 0 } }
      if (url === '/points/tier') return { data: null }
      throw new Error(`Unexpected GET ${url}`)
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useAuthStore.setState(useAuthStore.getInitialState())
    useAppStore.setState(useAppStore.getInitialState())
    clearMerchantSupportInviteToken()
    localStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('shows the in-shell loading status immediately on a cold product navigation', async () => {
    render(<App />)
    const navigation = screen.getByRole('navigation', { name: '应用导航' })
    fireEvent.click(screen.getByRole('link', { name: '查看商品' }))

    expect(window.location.pathname).toBe('/product/42')
    expect(screen.getByRole('status', { name: '正在加载页面' })).toHaveAttribute('data-fallback-kind', 'product')
    expect(screen.queryByRole('link', { name: '查看商品' })).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '应用导航' })).toBe(navigation)

    await act(async () => { releaseProductChunk() })
    expect(await screen.findByRole('heading', { name: '已加载商品' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '正在加载页面' })).not.toBeInTheDocument()
  })

  it('refreshes merchant access on focus after suspension in another session', async () => {
    const merchant: AuthUser = { ...user, role: 'merchant', merchantStatus: 'active' }
    signIn(merchant)
    vi.mocked(api.get).mockResolvedValue({ data: merchant })
    await act(async () => { render(<App />) })
    vi.mocked(api.get).mockResolvedValue({ data: { ...merchant, merchantStatus: 'suspended' } })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(useAuthStore.getState().user?.merchantStatus).toBe('suspended')
  })

  it('keeps the focused merchant profile when a previous active snapshot arrives late', async () => {
    const merchant: AuthUser = { ...user, role: 'merchant', merchantStatus: 'active' }
    signIn(merchant)
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    vi.mocked(api.get).mockImplementationOnce(async () => {
      await pending
      return { data: merchant }
    }).mockResolvedValue({ data: { ...merchant, merchantStatus: 'suspended' } })
    render(<App />)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(useAuthStore.getState().user?.merchantStatus).toBe('suspended')
    await act(async () => { release() })
    expect(useAuthStore.getState().user?.merchantStatus).toBe('suspended')
  })

  it('writes /login to browser history once when logging out from a protected route', async () => {
    signIn()
    window.history.replaceState(null, '', '/orders')
    const pushState = vi.spyOn(window.history, 'pushState')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } })

    render(<App />)
    await screen.findByText('测试订单商品')
    fireEvent.focus(screen.getByRole('button', { name: '个人中心' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '退出登录' })) })

    expect(await screen.findByRole('heading', { name: '登录页面' })).toBeInTheDocument()
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
    expect(post).toHaveBeenCalledExactlyOnceWith('/auth/logout', { expectedSessionId: 'navigation-test-session' }, expect.anything())
    expect(window.location.pathname).toBe('/login')
    const writes = [...pushState.mock.calls, ...replaceState.mock.calls]
    expect(writes.filter(([, , url]) => url === '/login')).toHaveLength(1)
  })

  it('requests only the first page of the selected tab when switching from page two', async () => {
    signIn()
    window.history.replaceState(null, '', '/orders?tab=delivered')
    const orderRequests = () => vi.mocked(api.get).mock.calls
      .filter(([url]) => url === '/orders/page').map(([, config]) => config?.params)

    render(<App />)
    await screen.findByText('测试订单商品')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一页' })) })
    expect(screen.getByTestId('orders-page-number-2')).toHaveAttribute('aria-current', 'page')
    const previousRequests = orderRequests()
    expect(previousRequests.at(-1)).toMatchObject({ tab: 'delivered', page: 2 })

    await act(async () => { fireEvent.click(screen.getByTestId('orders-tab-all')) })

    expect(window.location.search).toBe('')
    expect(screen.getByTestId('orders-page-number-1')).toHaveAttribute('aria-current', 'page')
    expect(orderRequests().slice(previousRequests.length)).toEqual([{ tab: 'all', page: 1, pageSize: 10, q: '' }])
  })

  it('renders NotFoundPage inside the storefront shell for guests on unknown routes without redirecting to /login', async () => {
    window.history.replaceState(null, '', '/does-not-exist')
    render(<App />)

    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '页面不存在' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '应用导航' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/does-not-exist')
    expect(screen.queryByRole('heading', { name: '登录页面' })).not.toBeInTheDocument()
    expect(profilePageImported).not.toHaveBeenCalled()
  })

  it('redirects guests on protected routes to /login without importing the protected chunk', async () => {
    profilePageImported.mockClear()
    window.history.replaceState(null, '', '/profile')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '登录页面' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(profilePageImported).not.toHaveBeenCalled()
  })

  it('shows access denied for non-admins on /admin without importing AdminPage', async () => {
    adminPageImported.mockClear()
    signIn()
    window.history.replaceState(null, '', '/admin')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '访问被拒绝' })).toBeInTheDocument()
    expect(adminPageImported).not.toHaveBeenCalled()
  })

  it('renders NotFoundPage for unknown merchant sub-routes instead of falling into MerchantDashboardPage', async () => {
    merchantDashboardImported.mockClear()
    const merchantUser: AuthUser = {
      ...user,
      role: 'merchant',
      merchant: {
        id: 7,
        userId: user.id,
        shopName: '测试店铺',
        status: 'active',
        commissionRate: 0.05,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      merchantStatus: 'active',
      merchantCapabilities: ['history.read', 'catalog.write'],
    }
    const sid = 'merchant-nav-session'
    const payload = btoa(JSON.stringify({ userId: merchantUser.id, sid, role: merchantUser.role, exp: 4102444800 })).replace(/=+$/, '')
    useAuthStore.setState({ user: merchantUser, accessToken: `header.${payload}.sig`, sessionId: sid, isLoggedIn: true })
    vi.mocked(api.get).mockImplementation(async (url) => {
      if (url === '/auth/me') return { data: merchantUser }
      throw new Error(`Unexpected GET ${url}`)
    })

    window.history.replaceState(null, '', '/merchant/does-not-exist')
    render(<App />)

    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/merchant/does-not-exist')
    expect(merchantDashboardImported).not.toHaveBeenCalled()
  })

  it('keeps merchant-support invite token out of the /login URL and binds it to an explicit handoffId in router state', async () => {
    const inviteToken = 'c'.repeat(64)
    window.history.replaceState(null, '', `/merchant-support/join?token=${inviteToken}`)
    render(<App />)

    expect(await screen.findByRole('heading', { name: '登录页面' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.location.search).toBe('')
    expect(window.location.href).not.toContain(inviteToken)
    const state = (window.history.state as { usr?: { returnTo?: string; inviteHandoffId?: string } } | null)?.usr
    expect(state?.returnTo).toBe('/merchant-support/join')
    expect(state?.inviteHandoffId).toBeTruthy()
    expect(peekMerchantSupportInviteToken(undefined)).toBeNull()
    expect(peekMerchantSupportInviteToken(state?.inviteHandoffId)).toBe(inviteToken)
  })

  it('does not carry the outgoing user protected returnTo into /login when logging out from a protected route (even under StrictMode)', async () => {
    signIn()
    window.history.replaceState(null, '', '/profile?tab=settings')
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    )

    expect(await screen.findByRole('heading', { name: '个人中心' })).toBeInTheDocument()

    act(() => {
      useAuthStore.getState().logout()
    })

    expect(await screen.findByRole('heading', { name: '登录页面' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    const state = (window.history.state as { usr?: { returnTo?: string } } | null)?.usr
    expect(state?.returnTo).toBeUndefined()
  })
})
