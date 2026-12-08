import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import UserAvatarHoverCard from './UserAvatarHoverCard'
import { ThemeMenu } from './ThemeToggle'
import { ThemeProvider } from '../lib/ThemeProvider'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { computeTierProgress } from '../lib/tierProgress'
import { getInvalidationScheduler } from '../realtime/runtime'
import { MOBILE_MEDIA_QUERY } from '../hooks/mobileViewport'
import type { AuthUser } from '../types/merchant'

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../api/client', () => ({
  default: { get: (...args: unknown[]) => apiGet(...args), post: (...args: unknown[]) => apiPost(...args) },
}))

const mockMatchMediaListeners = new Set<(e: MediaQueryListEvent) => void>()
let mockIsMobile = false

function setMockMobileViewport(mobile: boolean) {
  mockIsMobile = mobile
  const event = { matches: mobile, media: MOBILE_MEDIA_QUERY } as MediaQueryListEvent
  for (const listener of mockMatchMediaListeners) listener(event)
}

function installMatchMediaMock() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      get matches() {
        return query === MOBILE_MEDIA_QUERY ? mockIsMobile : false
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        if (query === MOBILE_MEDIA_QUERY) mockMatchMediaListeners.add(cb)
      },
      removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        mockMatchMediaListeners.delete(cb)
      },
      addListener: (cb: (e: MediaQueryListEvent) => void) => {
        if (query === MOBILE_MEDIA_QUERY) mockMatchMediaListeners.add(cb)
      },
      removeListener: (cb: (e: MediaQueryListEvent) => void) => {
        mockMatchMediaListeners.delete(cb)
      },
      dispatchEvent: () => false,
    })),
  })
}

function makeTestJwt(userId: number, sid: string, role = 'merchant') {
  const encode = (obj: object) => btoa(JSON.stringify(obj)).replace(/=+$/, '')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ userId, sid, role, exp: 4102444800 })}.sig`
}

const MERCHANT_USER: AuthUser = {
  id: 3,
  email: 'merchant@moyuan.net',
  nickname: '墨缘掌柜',
  role: 'merchant',
  status: '正常',
  points: 5000,
  avatarUrl: '/assets/avatars/three-kingdoms/v2.3/shu-zhuge-liang.webp',
  merchant: { id: 1, name: '墨缘精选商家', status: 'active', commissionRate: '0.1' },
  merchantCapabilities: ['history.read', 'catalog.write'],
}

function mockTier(tier: 'bronze' | 'silver' | 'gold' | 'platinum', lifetimeOverride?: number) {
  const map = {
    bronze: { tier: 'bronze', label: '青铜', tone: 'neutral', lifetimeEarnedPoints: 100, bonusBps: 0, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: 'silver', nextTierLabel: '银卡', pointsToNextTier: 900 },
    silver: { tier: 'silver', label: '银卡', tone: 'info', lifetimeEarnedPoints: 1000, bonusBps: 500, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: 'gold', nextTierLabel: '金卡', pointsToNextTier: 4000 },
    gold: { tier: 'gold', label: '金卡', tone: 'warning', lifetimeEarnedPoints: 5055, bonusBps: 1000, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: 'platinum', nextTierLabel: '铂金', pointsToNextTier: 14945 },
    platinum: { tier: 'platinum', label: '铂金', tone: 'success', lifetimeEarnedPoints: 25000, bonusBps: 2000, thresholds: { silver: 1000, gold: 5000, platinum: 20000 }, nextTier: null, nextTierLabel: null, pointsToNextTier: 0 },
  } as const
  const base = map[tier]
  return lifetimeOverride !== undefined ? { ...base, lifetimeEarnedPoints: lifetimeOverride } : base
}

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>
}

function renderCard(user: AuthUser = MERCHANT_USER, withThemeMenu = false) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/']}>
        <LocationProbe />
        {withThemeMenu && <ThemeMenu />}
        <UserAvatarHoverCard user={user} />
        <Routes>
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  )
}

async function flushMicrotasks(turns = 3) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('UserAvatarHoverCard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    mockIsMobile = false
    mockMatchMediaListeners.clear()
    installMatchMediaMock()
    apiGet.mockReset()
    apiPost.mockReset()
    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') return Promise.resolve({ data: mockTier('platinum') })
      return Promise.resolve({ data: [] })
    })
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      user: MERCHANT_USER,
      isLoggedIn: true,
      accessToken: makeTestJwt(MERCHANT_USER.id, 'sid-a'),
      sessionId: 'sid-a',
      authEpoch: 1,
    })
    useAppStore.setState({
      orderAttentionCount: 2,
      pointsHistoryOpen: false,
      checkinModalOpen: false,
      activeNavbarPopover: null,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps navbar trigger stationary, preserves sole 个人中心 button contract, and navigates on mouse click while open', async () => {
    renderCard()
    await flushMicrotasks()

    const trigger = screen.getByTestId('navbar-avatar-trigger')
    expect(trigger).toHaveAttribute('data-tier', 'platinum')
    expect(trigger.className).not.toContain('-translate-x-')
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    // Hover open after OPEN_DELAY_MS
    fireEvent.mouseEnter(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(110)
    })

    const card = screen.getByTestId('avatar-hover-card')
    expect(card).toBeInTheDocument()
    expect(card).toHaveAttribute('data-tier', 'platinum')
    expect(card).toHaveTextContent('玉')
    expect(card).toHaveTextContent('签到 +20%')
    expect(screen.getByTestId('hover-card-tier-progress')).toHaveTextContent('已达最高阶')
    expect(screen.getByTestId('hover-card-stat-points')).toHaveTextContent('5,000')
    expect(screen.getByTestId('hover-card-stat-orders')).toHaveTextContent('2')

    // No duplicated navbar entries and no cheesy buzzwords
    expect(card).not.toHaveTextContent('商家后台')
    expect(card).not.toHaveTextContent('主题外观')
    expect(card).not.toHaveTextContent('消息通知')
    expect(card).not.toHaveTextContent('黑金尊享')

    // E2E strict-mode selector contract: even while card is OPEN, only 1 button named 个人中心 exists
    const profileButtons = screen.getAllByRole('button', { name: '个人中心' })
    expect(profileButtons).toHaveLength(1)
    expect(profileButtons[0]).toBe(trigger)
    expect(screen.getByRole('link', { name: '个人中心' })).toHaveAttribute('href', '/profile')

    // Mouse click on stationary trigger while open navigates straight to /profile and closes card
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' })
    fireEvent.click(trigger)
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/profile')
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    // Re-open and verify hover leave delay
    fireEvent.mouseEnter(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(110)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    fireEvent.mouseLeave(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('opens on first touch tap without navigating, and navigates on second touch tap', async () => {
    renderCard()
    await flushMicrotasks()

    const trigger = screen.getByTestId('navbar-avatar-trigger')

    // First touch tap: browser may fire focus between touchStart/pointerDown and click
    fireEvent.touchStart(trigger)
    fireEvent.focus(trigger)
    fireEvent.click(trigger)

    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/')

    // Mouse leave after touch open does not auto-close
    fireEvent.mouseLeave(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    // Second touch tap navigates to /profile
    fireEvent.touchStart(trigger)
    fireEvent.click(trigger)
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/profile')
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('supports in-card click-toggled previews with deep-link focus, inline retry, and clean Tab order', async () => {
    let failOrdersOnce = true
    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') return Promise.resolve({ data: mockTier('silver', 1000) })
      if (url === '/orders') {
        if (failOrdersOnce) {
          failOrdersOnce = false
          return Promise.reject(new Error('network'))
        }
        return Promise.resolve({
          data: [
            {
              id: 88,
              price: 300,
              status: 'completed',
              deliveryMode: 'instant_inventory',
              createdAt: '2026-11-24T08:00:00.000Z',
              merchant: null,
              product: { id: 4, name: 'Apple ID 美区空白号', type: '充值卡密', icon: '', imageUrl: null, deliveryMode: 'instant_inventory' },
              delivery: null,
            },
          ],
        })
      }
      if (url === '/points/history') {
        return Promise.resolve({
          data: [
            { id: 1, type: 'in', amount: 20, reason: '每日签到奖励', createdAt: '2026-11-24T08:00:00.000Z' },
          ],
        })
      }
      return Promise.resolve({ data: [] })
    })

    renderCard()
    await flushMicrotasks()

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))

    // Silver tier at threshold 1000 (next 5000) matches ExperienceProgressBar: 0%
    const expectedProgress = computeTierProgress(mockTier('silver', 1000))
    expect(expectedProgress.roundedPct).toBe(0)
    const progressbar = screen.getByRole('progressbar', { name: '会员等级成长进度' })
    expect(progressbar).toHaveAttribute('aria-valuenow', '0')
    expect(progressbar).toHaveAttribute('aria-valuemin', '0')
    expect(progressbar).toHaveAttribute('aria-valuemax', '100')

    // Click orders stat -> initial failure shows inline retry button
    const ordersBtn = screen.getByTestId('hover-card-stat-orders')
    const pointsBtn = screen.getByTestId('hover-card-stat-points')
    expect(ordersBtn).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(ordersBtn)
    await flushMicrotasks()
    expect(ordersBtn).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('订单预览加载失败')

    // Click inline retry -> loads order item
    fireEvent.click(screen.getByTestId('hover-card-orders-retry'))
    await flushMicrotasks()
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('Apple ID 美区空白号')

    // Switch to points preview -> orders preview unmounts, row-points is not double-highlighted
    fireEvent.click(pointsBtn)
    await flushMicrotasks()
    expect(ordersBtn).toHaveAttribute('aria-expanded', 'false')
    expect(pointsBtn).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByTestId('hover-card-preview-orders')).not.toBeInTheDocument()
    expect(screen.getByTestId('hover-card-preview-points')).toHaveTextContent('每日签到奖励')
    expect(screen.getByTestId('hover-card-row-points')).not.toHaveAttribute('data-active')

    // Collapse active preview by clicking points again -> preview unmounts out of Tab order
    fireEvent.click(pointsBtn)
    expect(pointsBtn).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('hover-card-preview-points')).not.toBeInTheDocument()

    // Click specific order item -> navigates to /orders?focus=88
    fireEvent.click(ordersBtn)
    await flushMicrotasks()
    fireEvent.click(screen.getByTestId('hover-card-order-item-88'))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/orders?focus=88')
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('restores focus on Escape without re-opening and cancels pending hover open timers', async () => {
    renderCard()
    await flushMicrotasks()

    const trigger = screen.getByTestId('navbar-avatar-trigger')
    fireEvent.focus(trigger)
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    const ordersBtn = screen.getByTestId('hover-card-stat-orders')
    ordersBtn.focus()
    expect(document.activeElement).toBe(ordersBtn)

    // Mouse leave while focus is inside the card must NOT close it
    fireEvent.mouseLeave(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    // Escape closes card, restores focus to trigger, and suppresses re-opening
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)

    // Pending open timer after Escape/close cannot re-open
    fireEvent.mouseEnter(trigger.parentElement!)
    fireEvent.mouseLeave(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('coordinates mutually with ThemeMenu and protects ThemeMenu from passive avatar hover', async () => {
    renderCard(MERCHANT_USER, true)
    await flushMicrotasks()

    const themeTrigger = screen.getByRole('button', { name: /主题：/ })
    const avatarTrigger = screen.getByTestId('navbar-avatar-trigger')

    // Explicitly open ThemeMenu
    fireEvent.click(themeTrigger)
    expect(screen.getByRole('radiogroup', { name: '主题切换' })).toBeInTheDocument()

    // Passive hover over avatar must keep ThemeMenu open and NOT open avatar card
    fireEvent.mouseEnter(avatarTrigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.getByRole('radiogroup', { name: '主题切换' })).toBeInTheDocument()
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    // Explicitly focusing avatar opens avatar card and closes ThemeMenu
    fireEvent.focus(avatarTrigger)
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: '主题切换' })).not.toBeInTheDocument()

    // Clicking ThemeMenu closes avatar card
    fireEvent.click(themeTrigger)
    expect(screen.getByRole('radiogroup', { name: '主题切换' })).toBeInTheDocument()
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('closes cleanly when viewport shrinks below md and stays closed upon returning to desktop', async () => {
    renderCard()
    await flushMicrotasks()

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    act(() => {
      setMockMobileViewport(true)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    act(() => {
      setMockMobileViewport(false)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('defers refresh on buyer.orders / all.visible when collapsed, isolates same-user session swaps, and resets pointsHistoryOpen on identity change', async () => {
    let ordersFetchCount = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') return Promise.resolve({ data: mockTier('gold') })
      if (url === '/orders') {
        ordersFetchCount += 1
        return Promise.resolve({
          data: [
            {
              id: ordersFetchCount,
              price: 100 * ordersFetchCount,
              status: 'processing',
              deliveryMode: 'manual',
              createdAt: '2026-11-24T08:00:00.000Z',
              merchant: null,
              product: { id: 1, name: `订单批次-${ordersFetchCount}`, type: '卡密', icon: '', imageUrl: null, deliveryMode: 'manual' },
              delivery: null,
            },
          ],
        })
      }
      return Promise.resolve({ data: [] })
    })

    renderCard()
    await flushMicrotasks()

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    await flushMicrotasks()
    expect(ordersFetchCount).toBe(1)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('订单批次-1')

    // Collapse preview, then fire multiple invalidations: must NOT fetch while collapsed
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    act(() => {
      getInvalidationScheduler().publishNow('buyer.orders')
      getInvalidationScheduler().publishNow('all.visible')
    })
    await flushMicrotasks()
    expect(ordersFetchCount).toBe(1)

    // Re-expand orders -> performs single coalesced refresh
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    await flushMicrotasks()
    expect(ordersFetchCount).toBe(2)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('订单批次-2')

    // Same user swaps session (sid-a -> sid-b): avatar popover closes and cached preview resets
    act(() => {
      useAppStore.setState({ pointsHistoryOpen: true })
      useAuthStore.setState({
        accessToken: makeTestJwt(MERCHANT_USER.id, 'sid-b'),
        sessionId: 'sid-b',
      })
    })
    await flushMicrotasks()
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    // Session invalidation / logout resets pointsHistoryOpen so re-login never auto-opens sheet
    act(() => {
      useAuthStore.setState({
        user: null,
        isLoggedIn: false,
        accessToken: null,
        sessionId: null,
      })
    })
    await flushMicrotasks()
    expect(useAppStore.getState().pointsHistoryOpen).toBe(false)
  })

  it('shows accurate check-in loading state instead of misleading pending text and opens check-in modal on click', async () => {
    renderCard()
    await flushMicrotasks()

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    const checkinTile = screen.getByTestId('hover-card-stat-checkin')
    expect(checkinTile).toHaveTextContent('同步中')

    fireEvent.click(checkinTile)
    expect(useAppStore.getState().checkinModalOpen).toBe(true)
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })
})
