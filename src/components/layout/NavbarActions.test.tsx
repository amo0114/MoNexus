import { createRef } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import NavbarActions from './NavbarActions'

vi.mock('../AnnouncementCenter', () => ({ AnnouncementBellButton: () => null }))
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
