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
