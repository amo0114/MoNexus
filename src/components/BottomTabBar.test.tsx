import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import BottomTabBar from './BottomTabBar'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState())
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
  expect(screen.queryByRole('tab', { selected: true })).not.toBeInTheDocument()
  expect(screen.getByTestId('bottom-tab-bar').querySelector('.liquid-droplet-indicator')).toBeNull()
})
