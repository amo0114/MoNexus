import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import NavbarActions from './NavbarActions'
import { useAppStore } from '../../stores/appStore'

vi.mock('../AnnouncementBellButton', () => ({ AnnouncementBellButton: () => null }))
vi.mock('../MobileNavDrawer', () => ({ default: () => null }))
vi.mock('../ThemeToggle', () => ({ ThemeMenu: () => null }))

const onOpenSearch = vi.fn()
const props = {
  isAdminPage: false,
  totalBellUnread: 0,
  onOpenAnnouncements: vi.fn(),
  showCheckinEntry: false,
  checkinState: {
    status: null, loadFailed: false, busy: null,
    refresh: vi.fn(), checkin: vi.fn(), makeup: vi.fn(), claim: vi.fn(),
  },
  searchTriggerRef: createRef<HTMLButtonElement>(),
  searchOpen: false,
  onOpenSearch,
}

it('only mounts the search trigger in the mobile compact Store navbar', () => {
  const navbar = (isMobileViewport: boolean, navCompact: boolean) => (
    <MemoryRouter>
      <NavbarActions {...props} isMobileViewport={isMobileViewport} navCompact={navCompact} />
    </MemoryRouter>
  )
  const trigger = () => screen.queryByRole('button', { name: '搜索', exact: true })
  const view = render(navbar(true, false))
  expect(trigger()).toBeNull()

  view.rerender(navbar(true, true))
  expect(trigger()).toBeVisible()
  fireEvent.click(trigger()!)
  expect(onOpenSearch).toHaveBeenCalledOnce()

  view.rerender(navbar(true, false))
  expect(trigger()).toBeNull()
  view.rerender(navbar(false, true))
  expect(trigger()).toBeNull()

  view.unmount()
  render(
    <MemoryRouter initialEntries={['/profile']}>
      <NavbarActions {...props} isMobileViewport navCompact />
    </MemoryRouter>,
  )
  expect(trigger()).toBeNull()
})

afterEach(() => {
  useAppStore.setState({
    panelNavScope: null,
    panelNavOwnerId: null,
    panelNavAvailable: false,
    panelNavDrawerOpen: false,
    panelNavDrawerSource: 'inline',
    panelNavHasPending: false,
    panelNavLabel: '',
    adminNavAvailable: false,
    adminNavDrawerOpen: false,
    adminNavDrawerSource: 'inline',
    adminNavHasPending: false,
  })
})

it('only mounts the admin island nav trigger on compact mobile /admin console routes when AdminNav is available and tracks pending dot', () => {
  const renderAt = (path: string, isMobileViewport: boolean, navCompact: boolean) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <NavbarActions {...props} isAdminPage={path.startsWith('/admin')} isMobileViewport={isMobileViewport} navCompact={navCompact} />
      </MemoryRouter>,
    )

  const queryTrigger = () => screen.queryByTestId('admin-island-nav-trigger')

  // Compact mobile /admin while AdminNav is not mounted (loading / error / no-access): hidden
  let view = renderAt('/admin', true, true)
  expect(queryTrigger()).toBeNull()
  view.unmount()

  act(() => {
    useAppStore.getState().setAdminNavAvailable(true)
  })

  // Expanded mobile /admin: hidden
  view = renderAt('/admin', true, false)
  expect(queryTrigger()).toBeNull()
  view.unmount()

  // Desktop compact /admin: hidden
  view = renderAt('/admin', false, true)
  expect(queryTrigger()).toBeNull()
  view.unmount()

  // Non-console admin routes: hidden
  for (const excluded of ['/admin/products/new', '/admin/products/42/edit', '/']) {
    view = renderAt(excluded, true, true)
    expect(queryTrigger()).toBeNull()
    view.unmount()
  }

  // Trailing slash /admin/ works too
  view = renderAt('/admin/', true, true)
  expect(queryTrigger()).toBeVisible()
  view.unmount()

  // Compact mobile /admin: visible, reflects pending badge, opens drawer with island source
  view = renderAt('/admin', true, true)
  const trigger = queryTrigger()!
  expect(trigger).toBeVisible()
  expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveAttribute('aria-label', '切换后台面板')
  expect(screen.queryByTestId('admin-island-nav-pending-dot')).toBeNull()

  act(() => {
    useAppStore.getState().setAdminNavHasPending(true)
  })
  expect(trigger).toHaveAttribute('aria-label', '切换后台面板（有待处理事项）')
  expect(screen.getByTestId('admin-island-nav-pending-dot')).toBeVisible()

  fireEvent.click(trigger)
  expect(useAppStore.getState().adminNavDrawerOpen).toBe(true)
  expect(useAppStore.getState().adminNavDrawerSource).toBe('island')
  expect(trigger).toHaveAttribute('aria-expanded', 'true')

  // Revoking AdminNav availability hides trigger and resets drawer open state
  act(() => {
    useAppStore.getState().setAdminNavAvailable(false)
  })
  expect(queryTrigger()).toBeNull()
  expect(useAppStore.getState().adminNavDrawerOpen).toBe(false)
})

it('only mounts the merchant island nav trigger on compact mobile merchant panel routes when MerchantNav is registered', () => {
  const renderAt = (path: string, isMobileViewport: boolean, navCompact: boolean) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <NavbarActions {...props} isAdminPage={path.startsWith('/admin')} isMobileViewport={isMobileViewport} navCompact={navCompact} />
      </MemoryRouter>,
    )

  const queryTrigger = () => screen.queryByTestId('merchant-island-nav-trigger')

  // Hidden before merchant nav registers
  let view = renderAt('/merchant/dashboard', true, true)
  expect(queryTrigger()).toBeNull()
  view.unmount()

  act(() => {
    useAppStore.getState().registerPanelNav('merchant', 901, '切换商家面板')
  })

  // Hidden when expanded or desktop
  view = renderAt('/merchant/dashboard', true, false)
  expect(queryTrigger()).toBeNull()
  view.unmount()
  view = renderAt('/merchant/dashboard', false, true)
  expect(queryTrigger()).toBeNull()
  view.unmount()

  // Hidden on excluded merchant wizard/editor/apply/join & buyer routes
  for (const excluded of [
    '/merchant/products/new',
    '/merchant/products/42/edit',
    '/merchant/apply',
    '/merchant-support/join',
    '/support/new',
    '/support/new?as=merchant&to=merchant&orderId=1',
    '/admin',
    '/',
  ]) {
    view = renderAt(excluded, true, true)
    expect(queryTrigger()).toBeNull()
    view.unmount()
  }

  // Visible on all merchant panel routes
  for (const included of [
    '/merchant',
    '/merchant/orders',
    '/merchant/orders/42',
    '/merchant/category-applications',
    '/merchant/dashboard',
    '/merchant/workbench',
    '/merchant/reviews',
    '/merchant/customer-service',
    '/merchant/promotions',
    '/merchant-support',
    '/support/new?as=merchant',
  ]) {
    view = renderAt(included, true, true)
    const trigger = queryTrigger()!
    expect(trigger).toBeVisible()
    expect(trigger).toHaveAttribute('aria-label', '切换商家面板')
    expect(trigger).toHaveAttribute('data-panel-island-trigger', 'true')
    view.unmount()
  }

  // Clicking opens panelNav drawer with island source without polluting adminNavDrawerOpen
  view = renderAt('/merchant/dashboard', true, true)
  fireEvent.click(queryTrigger()!)
  expect(useAppStore.getState().panelNavDrawerOpen).toBe(true)
  expect(useAppStore.getState().panelNavDrawerSource).toBe('island')
  expect(useAppStore.getState().adminNavDrawerOpen).toBe(false)

  // Unregistering hides trigger and closes drawer
  act(() => {
    useAppStore.getState().unregisterPanelNav(901)
  })
  expect(queryTrigger()).toBeNull()
  expect(useAppStore.getState().panelNavDrawerOpen).toBe(false)
})
