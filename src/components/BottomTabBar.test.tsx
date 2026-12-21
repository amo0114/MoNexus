import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import BottomTabBar from './BottomTabBar'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState())
  useAppStore.setState(useAppStore.getInitialState())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reveals the hidden dock on child focus and requires a fresh scroll to hide again', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.stubGlobal('scrollY', 0)
  render(<MemoryRouter><BottomTabBar /></MemoryRouter>)
  const bar = screen.getByTestId('bottom-tab-bar')

  vi.stubGlobal('scrollY', 100)
  fireEvent.scroll(window)
  act(() => vi.advanceTimersByTime(16))
  expect(bar).toHaveAttribute('data-hidden', 'true')
  expect(useAppStore.getState().tabbarHidden).toBe(true)

  const tab = screen.getByRole('tab', { name: '登录' })
  act(() => tab.focus())
  expect(tab).toHaveFocus()
  expect(bar).not.toHaveAttribute('data-hidden')
  expect(bar).toHaveStyle({ transform: 'translateY(0)' })
  expect(useAppStore.getState().tabbarHidden).toBe(false)

  vi.stubGlobal('scrollY', 101)
  fireEvent.scroll(window)
  act(() => vi.advanceTimersByTime(16))
  expect(bar).not.toHaveAttribute('data-hidden')

  vi.stubGlobal('scrollY', 150)
  fireEvent.scroll(window)
  act(() => vi.advanceTimersByTime(16))
  expect(bar).toHaveAttribute('data-hidden', 'true')
})

it('hides only on exact /product/:id routes and stays visible on unknown /product/42/extra paths', () => {
  const { unmount } = render(
    <MemoryRouter initialEntries={['/product/42']}>
      <BottomTabBar />
    </MemoryRouter>,
  )
  expect(screen.queryByTestId('bottom-tab-bar')).not.toBeInTheDocument()
  unmount()

  render(
    <MemoryRouter initialEntries={['/product/42/extra']}>
      <BottomTabBar />
    </MemoryRouter>,
  )
  expect(screen.getByTestId('bottom-tab-bar')).toBeInTheDocument()
})

it.each([
  ['/notifications', '首页', '/'],
  ['/recharge?returnTo=%2Fproduct%2F42', '首页', '/'],
  ['/orders?tab=active', '我的', '/profile'],
])('navigates from %s via %s, without pushing the current destination twice', async (from, label, to) => {
  useAuthStore.setState({
    user: { id: 1, role: 'user', email: 'buyer@example.test', status: '正常', points: 0, merchant: null },
    isLoggedIn: true,
  })
  const router = createMemoryRouter([{ path: '*', element: <BottomTabBar /> }], { initialEntries: [from] })
  render(<RouterProvider router={router} />)
  const tab = screen.getByRole('tab', { name: label })

  fireEvent.click(tab)
  expect(router.state.location.pathname).toBe(to)
  expect(tab).toHaveAttribute('aria-selected', 'true')
  const destinationKey = router.state.location.key
  fireEvent.click(tab)
  expect(router.state.location.key).toBe(destinationKey)

  await act(async () => { await router.navigate(-1) })
  expect(router.state.location.pathname + router.state.location.search).toBe(from)
  if (from.startsWith('/orders')) {
    expect(screen.getByRole('tab', { selected: true })).toHaveAccessibleName('订单')
    return
  }
  expect(screen.queryByRole('tab', { selected: true })).not.toBeInTheDocument()
  expect(screen.getByTestId('bottom-tab-bar').querySelector('.liquid-droplet-indicator')).toBeNull()
})

const buyer = { id: 1, role: 'user', email: 'buyer@example.test', status: '正常', points: 0, merchant: null } as const

it('places order attention on the buyer order tab, preserves the points sheet and leaves ranking off-tab', () => {
  useAuthStore.setState({ user: buyer, isLoggedIn: true })
  useAppStore.setState({ orderAttentionCount: 120 })
  const router = createMemoryRouter([{ path: '*', element: <BottomTabBar /> }], { initialEntries: ['/leaderboard'] })
  render(<RouterProvider router={router} />)
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map(tab => tab.textContent?.replace('99+', ''))).toEqual(['首页', '订单', '积分', '我的'])
  expect(screen.queryByRole('tab', { selected: true })).not.toBeInTheDocument()
  expect(screen.queryByTestId('tab-bar-leaderboard')).not.toBeInTheDocument()
  const orderTab = screen.getByTestId('tab-bar-orders')
  expect(orderTab).toHaveAccessibleName('订单，有 99+ 个进行中的订单')
  expect(orderTab).toHaveTextContent('99+')
  expect(screen.getByTestId('tab-bar-profile')).toHaveAccessibleName('我的')
  expect(screen.queryByTestId('tab-profile-order-badge')).not.toBeInTheDocument()
  fireEvent.click(orderTab)
  expect(router.state.location.pathname).toBe('/orders')
  expect(orderTab).toHaveAttribute('aria-selected', 'true')
  act(() => useAppStore.setState({ orderAttentionCount: 0 }))
  expect(orderTab).toHaveAccessibleName('订单')
  expect(screen.queryByTestId('tab-orders-badge')).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('tab-bar-points'))
  expect(router.state.location.pathname).toBe('/profile')
  expect(useAppStore.getState().pointsHistoryOpen).toBe(true)
})

it('leaves an order deep link intact on repeat tap and does not highlight unknown subroutes', async () => {
  useAuthStore.setState({ user: buyer, isLoggedIn: true })
  const router = createMemoryRouter([{ path: '*', element: <BottomTabBar /> }], { initialEntries: ['/orders/?focus=42'] })
  render(<RouterProvider router={router} />)
  const tab = screen.getByTestId('tab-bar-orders')
  expect(tab).toHaveAttribute('aria-selected', 'true')
  const before = router.state.location
  fireEvent.click(tab)
  expect(router.state.location).toEqual(before)
  await act(async () => { await router.navigate('/orders/unknown') })
  expect(screen.queryByRole('tab', { selected: true })).not.toBeInTheDocument()
})

it.each(['merchant', 'admin'] as const)('retains the %s dock and profile attention badge', (role) => {
  useAuthStore.setState({
    user: {
      ...buyer, role,
      merchantStatus: role === 'merchant' ? 'active' : null,
      merchantCapabilities: role === 'merchant' ? ['history.read', 'operations.read'] : [],
    },
    isLoggedIn: true,
  })
  useAppStore.setState({ orderAttentionCount: 3 })
  render(<MemoryRouter><BottomTabBar /></MemoryRouter>)
  expect(screen.queryByTestId('tab-bar-orders')).not.toBeInTheDocument()
  expect(screen.getByTestId('tab-profile-order-badge')).toHaveTextContent('3')
  const labels = screen.getAllByRole('tab').map(tab => tab.textContent?.replace('3', ''))
  expect(labels).toEqual(role === 'merchant' ? ['首页', '商家', '数据', '我的'] : ['首页', '管理', '排行', '我的'])
})

it('keeps the guest dock limited to Home and Login', () => {
  render(<MemoryRouter><BottomTabBar /></MemoryRouter>)
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['首页', '登录'])
})


it('keeps suspended merchant history in the dock without operating data', () => {
  useAuthStore.setState({
    user: { ...buyer, role: 'merchant', merchantStatus: 'suspended', merchantCapabilities: ['history.read', 'orders.existing.write'] },
    isLoggedIn: true,
  })
  render(<MemoryRouter><BottomTabBar /></MemoryRouter>)
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['首页', '商家', '我的'])
})

it('hides on full-screen conversation and ticket composer routes while staying visible on inbox list and unknown subroutes', () => {
  for (const hiddenPath of ['/pre-sales/new', '/pre-sales/MNPS20261221-1', '/support/new', '/support/T-20261221-1']) {
    const { unmount } = render(
      <MemoryRouter initialEntries={[hiddenPath]}>
        <BottomTabBar />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('bottom-tab-bar'), `hidden on ${hiddenPath}`).not.toBeInTheDocument()
    unmount()
  }

  for (const visiblePath of ['/support', '/support?tab=pre-sales', '/merchant-support', '/pre-sales/MNPS-1/extra', '/support/T-1/extra']) {
    const { unmount } = render(
      <MemoryRouter initialEntries={[visiblePath]}>
        <BottomTabBar />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('bottom-tab-bar'), `visible on ${visiblePath}`).toBeInTheDocument()
    unmount()
  }
})

it('highlights the merchant dock tab on /merchant/customer-service', () => {
  useAuthStore.setState({
    user: {
      ...buyer,
      role: 'merchant',
      merchantStatus: 'active',
      merchantCapabilities: ['history.read', 'operations.read'],
    },
    isLoggedIn: true,
  })
  render(
    <MemoryRouter initialEntries={['/merchant/customer-service']}>
      <BottomTabBar />
    </MemoryRouter>,
  )
  expect(screen.getByRole('tab', { name: '商家' })).toHaveAttribute('aria-selected', 'true')
})
