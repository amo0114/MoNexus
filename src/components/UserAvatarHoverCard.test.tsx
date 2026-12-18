import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import UserAvatarHoverCard from './UserAvatarHoverCard'
import { ThemeMenu } from './ThemeToggle'
import { ThemeProvider } from '../lib/ThemeProvider'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { useCheckin } from '../hooks/useCheckin'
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

  it.each([
    [1024, '不足 1%'],
    [2160, '29%'],
    [4999, '99%'],
  ] as const)('announces the same tier progress as the profile at %i points', async (points, label) => {
    apiGet.mockImplementation(async url => ({ data: url === '/points/tier' ? mockTier('silver', points) : [] }))
    renderCard()
    await flushMicrotasks()
    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    const bar = screen.getByRole('progressbar', { name: '会员等级成长进度' })
    expect(bar).toHaveAttribute('aria-valuetext', label + ' 成长进度')
    expect(bar).toHaveAttribute('aria-valuenow', String((points - 1000) / 40))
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
    expect(screen.getByTestId('avatar-vip-pass')).toHaveAttribute('data-tier', 'platinum')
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
    expect(screen.getByTestId('location-probe')).toHaveTextContent(/^\/$/)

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
    expect(expectedProgress.progressPct).toBe(0)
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

    // Pending hover-open timer cancelled by Escape during 100ms delay must NOT open afterward
    fireEvent.mouseEnter(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(40)
    })
    fireEvent.keyDown(document, { key: 'Escape' })
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
  })

  it('clears touch state on pointercancel so subsequent mouse hover still opens the card', async () => {
    renderCard()
    await flushMicrotasks()

    const trigger = screen.getByTestId('navbar-avatar-trigger')
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true })
    Object.defineProperty(pointerDown, 'pointerType', { value: 'touch' })
    fireEvent(trigger, pointerDown)

    const pointerCancel = new Event('pointercancel', { bubbles: true, cancelable: true })
    Object.defineProperty(pointerCancel, 'pointerType', { value: 'touch' })
    fireEvent(trigger, pointerCancel)

    fireEvent.mouseEnter(trigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(110)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()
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

  it('closes both avatar card and ThemeMenu when viewport shrinks below md and stays closed upon returning to desktop', async () => {
    renderCard(MERCHANT_USER, true)
    await flushMicrotasks()

    const avatarTrigger = screen.getByTestId('navbar-avatar-trigger')
    fireEvent.focus(avatarTrigger)
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()

    act(() => {
      setMockMobileViewport(true)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    act(() => {
      setMockMobileViewport(false)
    })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()

    // ThemeMenu must also clear activeNavbarPopover on <md shrink so it does not re-appear or block avatar hover
    const themeTrigger = screen.getByRole('button', { name: /主题：/ })
    fireEvent.click(themeTrigger)
    expect(screen.getByRole('radiogroup', { name: '主题切换' })).toBeInTheDocument()

    act(() => {
      setMockMobileViewport(true)
    })
    expect(useAppStore.getState().activeNavbarPopover).toBeNull()

    act(() => {
      setMockMobileViewport(false)
    })
    expect(screen.queryByRole('radiogroup', { name: '主题切换' })).not.toBeInTheDocument()

    fireEvent.mouseEnter(avatarTrigger.parentElement!)
    act(() => {
      vi.advanceTimersByTime(110)
    })
    expect(screen.getByTestId('avatar-hover-card')).toBeInTheDocument()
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

  it('preserves in-flight invalidations for both expanded and collapsed previews, shows inline retry on cached refresh failures, and isolates delayed same-user session swaps', async () => {
    type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
    const defer = <T,>(): Deferred<T> => {
      let resolve!: (v: T) => void
      let reject!: (e: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }

    const makeOrder = (id: number, name: string) => ({
      id,
      price: 100,
      status: 'processing',
      deliveryMode: 'manual',
      createdAt: '2026-11-24T08:00:00.000Z',
      merchant: null,
      product: { id, name, type: '卡密', icon: '', imageUrl: null, deliveryMode: 'manual' },
      delivery: null,
    })

    const firstExpandedReq = defer<{ data: ReturnType<typeof makeOrder>[] }>()
    const thirdCollapsedReq = defer<{ data: ReturnType<typeof makeOrder>[] }>()
    const oldSessionReq = defer<{ data: ReturnType<typeof makeOrder>[] }>()
    let ordersCall = 0
    let tierCall = 0

    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') {
        tierCall += 1
        if (tierCall === 2) return Promise.reject(new Error('tier refresh failed'))
        return Promise.resolve({ data: mockTier('gold') })
      }
      if (url === '/orders') {
        ordersCall += 1
        if (ordersCall === 1) return firstExpandedReq.promise
        if (ordersCall === 2) return Promise.resolve({ data: [makeOrder(2, '展开态补拉订单')] })
        if (ordersCall === 3) return Promise.reject(new Error('cached orders refresh failed'))
        if (ordersCall === 4) return Promise.resolve({ data: [makeOrder(4, '原位重试成功订单')] })
        if (ordersCall === 5) return thirdCollapsedReq.promise
        if (ordersCall === 6) return Promise.resolve({ data: [makeOrder(6, '折叠态补拉订单')] })
        if (ordersCall === 7) return oldSessionReq.promise
        return Promise.resolve({ data: [makeOrder(8, '新会话订单')] })
      }
      if (url === '/points/history') {
        return Promise.resolve({ data: [] })
      }
      return Promise.resolve({ data: [] })
    })

    renderCard()
    await flushMicrotasks()

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    expect(ordersCall).toBe(1)

    // Invalidation arrives while first request is still in-flight (expanded): must follow up once after settle
    act(() => {
      getInvalidationScheduler().publishNow('buyer.orders')
    })
    firstExpandedReq.resolve({ data: [makeOrder(1, '旧快照订单')] })
    await flushMicrotasks(5)
    expect(ordersCall).toBe(2)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('展开态补拉订单')

    // Cached refresh failure (orders & tier): keep cached data visible AND expose inline retry buttons
    act(() => {
      getInvalidationScheduler().publishNow('all.visible')
    })
    await flushMicrotasks(5)
    expect(ordersCall).toBe(3)
    expect(screen.getByTestId('hover-card-orders-refresh-error')).toHaveTextContent('订单刷新失败')
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('展开态补拉订单')
    expect(screen.getByTestId('hover-card-tier-refresh-error')).toHaveTextContent('等级刷新失败')

    fireEvent.click(screen.getByTestId('hover-card-orders-retry'))
    fireEvent.click(screen.getByTestId('hover-card-tier-retry'))
    await flushMicrotasks(5)
    expect(ordersCall).toBe(4)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('原位重试成功订单')
    expect(screen.queryByTestId('hover-card-orders-refresh-error')).not.toBeInTheDocument()
    expect(screen.queryByTestId('hover-card-tier-refresh-error')).not.toBeInTheDocument()

    // In-flight invalidation while collapsed: mark dirty on settle and fetch on next expand
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    act(() => {
      getInvalidationScheduler().publishNow('buyer.orders')
    })
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    expect(ordersCall).toBe(5)
    fireEvent.click(screen.getByTestId('hover-card-stat-orders')) // collapse while req #5 is in-flight
    act(() => {
      getInvalidationScheduler().publishNow('buyer.orders')
    })
    thirdCollapsedReq.resolve({ data: [makeOrder(5, '折叠期间旧响应')] })
    await flushMicrotasks(4)
    expect(ordersCall).toBe(5) // still deferred while collapsed
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    await flushMicrotasks(4)
    expect(ordersCall).toBe(6)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('折叠态补拉订单')

    // Delayed in-flight request across same-user session swap (sid-a -> sid-b): old resolve & finally are ignored
    act(() => {
      getInvalidationScheduler().publishNow('buyer.orders')
    })
    expect(ordersCall).toBe(7)
    act(() => {
      useAuthStore.setState({
        accessToken: makeTestJwt(MERCHANT_USER.id, 'sid-b'),
        sessionId: 'sid-b',
      })
    })
    await flushMicrotasks(4)
    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    await flushMicrotasks(4)
    expect(ordersCall).toBe(8)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('新会话订单')

    // Old session promise resolves late -> must NOT overwrite new session data
    oldSessionReq.resolve({ data: [makeOrder(7, '旧会话迟到订单')] })
    await flushMicrotasks(4)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('新会话订单')
    expect(screen.getByTestId('hover-card-preview-orders')).not.toHaveTextContent('旧会话迟到订单')
  })

  it('refetches orders on reopen when the previous in-flight request settled after the card closed', async () => {
    let resolveFirst!: (v: { data: unknown[] }) => void
    let ordersCalls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') return Promise.resolve({ data: mockTier('bronze') })
      if (url === '/orders') {
        ordersCalls += 1
        if (ordersCalls === 1) {
          return new Promise((res) => {
            resolveFirst = res
          })
        }
        return Promise.resolve({
          data: [
            {
              id: 99,
              price: 200,
              status: 'processing',
              deliveryMode: 'manual',
              createdAt: '2026-12-08T00:00:00.000Z',
              merchant: null,
              product: { id: 9, name: '重开后新订单', type: '卡密', icon: '', imageUrl: null, deliveryMode: 'manual' },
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
    expect(ordersCalls).toBe(1)

    // Close entire card while GET #1 is still in-flight, then let GET #1 settle
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('avatar-hover-card')).not.toBeInTheDocument()
    resolveFirst({ data: [] })
    await flushMicrotasks(4)
    expect(ordersCalls).toBe(1)

    // Reopen card and expand orders -> must issue GET #2 instead of reusing closed-turn snapshot
    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    fireEvent.click(screen.getByTestId('hover-card-stat-orders'))
    await flushMicrotasks(4)
    expect(ordersCalls).toBe(2)
    expect(screen.getByTestId('hover-card-preview-orders')).toHaveTextContent('重开后新订单')
  })

  it('refuses to submit POST /points/checkin when cached check-in status failed to refresh and retries status instead', async () => {
    let statusCalls = 0
    apiGet.mockImplementation((url: string) => {
      if (url === '/points/tier') return Promise.resolve({ data: mockTier('bronze') })
      if (url === '/points/checkin/status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return Promise.resolve({
            data: {
              hasCheckedIn: false,
              streak: 2,
              baseReward: 20,
              bonusReward: 0,
              totalReward: 20,
              claimable: [],
              month: { checked: [] },
              makeup: { available: false, price: 30, missingDates: [] },
              recentDays: [],
            },
          })
        }
        if (statusCalls === 2) return Promise.reject(new Error('checkin refresh failed'))
        return Promise.resolve({
          data: {
            hasCheckedIn: true,
            streak: 3,
            baseReward: 20,
            bonusReward: 0,
            totalReward: 20,
            claimable: [],
            month: { checked: [] },
            makeup: { available: false, price: 30, missingDates: [] },
            recentDays: [],
          },
        })
      }
      return Promise.resolve({ data: [] })
    })

    function CheckinDriver() {
      const state = useCheckin({ enabled: true })
      return (
        <button type="button" data-testid="trigger-checkin-refresh" onClick={() => void state.refresh()}>
          refresh
        </button>
      )
    }

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/']}>
          <CheckinDriver />
          <UserAvatarHoverCard user={MERCHANT_USER} />
        </MemoryRouter>
      </ThemeProvider>,
    )
    await flushMicrotasks(4)
    expect(statusCalls).toBe(1)

    // Trigger refresh that fails while cached status { hasCheckedIn: false } remains in store
    fireEvent.click(screen.getByTestId('trigger-checkin-refresh'))
    await flushMicrotasks(4)
    expect(statusCalls).toBe(2)

    fireEvent.focus(screen.getByTestId('navbar-avatar-trigger'))
    const checkinTile = screen.getByTestId('hover-card-stat-checkin')
    expect(checkinTile).toHaveTextContent('重试')
    expect(checkinTile).toHaveTextContent('状态同步失败')

    // Clicking tile must refresh status instead of firing POST /points/checkin
    fireEvent.click(checkinTile)
    await flushMicrotasks(4)
    expect(apiPost).not.toHaveBeenCalled()
    expect(statusCalls).toBe(3)
    expect(checkinTile).toHaveTextContent('3天')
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
