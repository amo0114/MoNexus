import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ProfilePage from './ProfilePage'
import { getOrders } from '../api/orders'
import { getMemberTier } from '../api/points'
import { getConfigRegistry } from '../api/registry'
import { useCheckin } from '../hooks/useCheckin'
import { logoutCurrentSession } from '../api/auth'
import api from '../api/client'
import type { PointsHistoryItem } from '../components/PointsHistorySheet'
import { disablePush, isPushSupported } from '../lib/webPush'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'

const mockNavigate = vi.fn()

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  }
})

vi.mock('../api/auth', () => ({
  logoutCurrentSession: vi.fn(),
  getActiveSessions: vi.fn().mockResolvedValue([]),
  revokeSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
  updateMe: vi.fn(),
  changePassword: vi.fn(),
  sendVerificationEmail: vi.fn(),
}))

vi.mock('../api/orders', () => ({
  getOrders: vi.fn().mockResolvedValue([]),
  getOrderDetail: vi.fn(),
}))

vi.mock('../api/points', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/points')>(),
  getMemberTier: vi.fn().mockResolvedValue({
    tier: 'bronze',
    label: '青铜',
    tone: 'neutral',
    lifetimeEarnedPoints: 0,
    bonusBps: 0,
    thresholds: { silver: 1000, gold: 5000, platinum: 10000 },
    nextTier: 'silver',
    pointsToNextTier: 1000,
  }),
}))

vi.mock('../api/registry', () => ({
  getConfigRegistry: vi.fn().mockResolvedValue({}),
}))

vi.mock('../hooks/useCheckin', () => ({
  useCheckin: vi.fn(() => ({ status: { hasCheckedIn: false }, busy: null, checkin: vi.fn() })),
}))

vi.mock('../lib/webPush', () => ({
  isPushSupported: vi.fn(() => false),
  disablePush: vi.fn(() => Promise.resolve()),
}))

vi.mock('../components/ChatBindCard', () => ({ default: () => <div data-testid="chat-bind-stub" /> }))
vi.mock('../components/PushToggle', () => ({ default: () => <div data-testid="push-toggle-stub" /> }))
vi.mock('../components/checkin/CheckinCard', () => ({ default: () => <div data-testid="checkin-stub" /> }))
vi.mock('../components/profile/ProfileIdentityCard', () => ({ default: () => <div data-testid="identity-stub" /> }))
vi.mock('../components/auth/SessionManager', () => ({ default: () => <div data-testid="sessions-stub" /> }))

function createToken(userId: number, sessionId: string) {
  const payload = btoa(JSON.stringify({
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + 300,
  }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${payload}.signature`
}

function setLoggedIn(userId: number, sessionId: string, authEpoch: number) {
  useAuthStore.setState({
    user: {
      id: userId,
      email: `profile-${userId}@test.local`,
      nickname: `用户${userId}`,
      role: 'user',
      status: '正常',
      points: 100,
      merchant: null,
    },
    accessToken: createToken(userId, sessionId),
    sessionId,
    isLoggedIn: true,
    authEpoch,
  })
}

function renderProfileSettings() {
  return render(
    <MemoryRouter initialEntries={['/profile?tab=settings']}>
      <ProfilePage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useAppStore.setState({ toasts: [], orderAttentionCount: 0, pointsHistoryOpen: false })
  setLoggedIn(101, 'profile-session-1', 1)
  vi.mocked(isPushSupported).mockReturnValue(false)
})

describe('ProfilePage logout error handling', () => {

  it('stays logged in on /profile and shows an error toast when logoutCurrentSession fails', async () => {
    vi.mocked(logoutCurrentSession).mockRejectedValueOnce(new Error('network failure'))

    renderProfileSettings()
    const logoutButton = await screen.findByTestId('profile-logout')
    fireEvent.click(logoutButton)

    await waitFor(() => expect(logoutCurrentSession).toHaveBeenCalledOnce())
    await waitFor(() => expect(useAppStore.getState().toasts).toHaveLength(1))
    expect(useAppStore.getState().toasts[0]?.type).toBe('error')
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
    expect(useAuthStore.getState().sessionId).toBe('profile-session-1')
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(logoutButton).toBeEnabled()
  })

  it('clears local auth and navigates to /login when logoutCurrentSession succeeds', async () => {
    vi.mocked(logoutCurrentSession).mockResolvedValueOnce(undefined)

    renderProfileSettings()
    fireEvent.click(await screen.findByTestId('profile-logout'))

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/login'))
    expect(useAuthStore.getState().isLoggedIn).toBe(false)
    expect(logoutCurrentSession).toHaveBeenCalledWith({
      userId: 101,
      sessionId: 'profile-session-1',
      authEpoch: 1,
    })
  })

  it('aborts logout without touching a newer account if the session changes during disablePush', async () => {
    let finishPush!: () => void
    vi.mocked(isPushSupported).mockReturnValue(true)
    vi.mocked(disablePush).mockReturnValueOnce(new Promise<void>((resolve) => { finishPush = resolve }))

    renderProfileSettings()
    fireEvent.click(await screen.findByTestId('profile-logout'))
    await waitFor(() => expect(disablePush).toHaveBeenCalledOnce())

    act(() => {
      setLoggedIn(202, 'profile-session-new', 2)
    })
    await act(async () => finishPush())

    expect(logoutCurrentSession).not.toHaveBeenCalled()
    expect(useAuthStore.getState().isLoggedIn).toBe(true)
    expect(useAuthStore.getState().sessionId).toBe('profile-session-new')
    expect(mockNavigate).not.toHaveBeenCalled()
  })
})

describe('ProfilePage points history request ownership', () => {
  function row(id: number, reason: string): PointsHistoryItem {
    return { id, reason, type: 'in', amount: 10, createdAt: '2026-12-01T00:00:00Z' }
  }

  function pendingHistory() {
    let resolve!: (data: PointsHistoryItem[]) => void
    const promise = new Promise<{ data: PointsHistoryItem[] }>(done => {
      resolve = data => done({ data })
    })
    return { promise, resolve }
  }

  const openSheet = () => act(() => useAppStore.getState().setPointsHistoryOpen(true))

  it.each(['old first', 'new first'])('discards stale history across close and reopen when %s completes', async (order) => {
    const oldRequest = pendingHistory()
    const newRequest = pendingHistory()
    const historyGet = vi.spyOn(api, 'get')
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise)
    try {
      renderProfileSettings()
      openSheet()
      const sheet = await screen.findByTestId('points-history-sheet')
      fireEvent.click(within(sheet).getByRole('button', { name: '关闭' }))
      expect(screen.queryByTestId('points-history-sheet')).toBeNull()
      openSheet()
      expect(historyGet.mock.calls).toEqual([['/points/history'], ['/points/history']])

      if (order === 'old first') {
        await act(async () => oldRequest.resolve([row(1, '旧流水')]))
        expect(screen.getByRole('status', { name: '加载中' })).toBeInTheDocument()
        expect(screen.queryByText('旧流水')).toBeNull()
        await act(async () => newRequest.resolve([row(2, '新流水')]))
      } else {
        await act(async () => newRequest.resolve([row(2, '新流水')]))
        await act(async () => oldRequest.resolve([row(1, '旧流水')]))
      }
      expect(screen.getByText('新流水')).toBeInTheDocument()
      expect(screen.queryByText('旧流水')).toBeNull()
    } finally {
      historyGet.mockRestore()
    }
  })

  it('shows a request error and loads the history when retried', async () => {
    const historyGet = vi.spyOn(api, 'get')
      .mockRejectedValueOnce(new Error('network failure'))
      .mockResolvedValueOnce({ data: [row(3, '重试后的流水')] })
    try {
      renderProfileSettings()
      openSheet()
      const sheet = await screen.findByTestId('points-history-sheet')
      expect(await within(sheet).findByRole('alert')).toHaveTextContent('无法加载积分流水，请重试')
      expect(within(sheet).queryByText('暂无积分变动')).toBeNull()
      fireEvent.click(within(sheet).getByRole('button', { name: '重试' }))
      expect(await within(sheet).findByText('重试后的流水')).toBeInTheDocument()
      expect(within(sheet).queryByRole('alert')).toBeNull()
      expect(historyGet.mock.calls).toEqual([['/points/history'], ['/points/history']])
    } finally {
      historyGet.mockRestore()
    }
  })

  it('ignores history responses from the previous auth session', async () => {
    const oldRequest = pendingHistory()
    const historyGet = vi.spyOn(api, 'get')
      .mockReturnValueOnce(oldRequest.promise)
      .mockResolvedValueOnce({ data: [row(2, '新会话流水')] })
    try {
      renderProfileSettings()
      openSheet()
      expect(await screen.findByRole('status', { name: '加载中' })).toBeInTheDocument()
      act(() => setLoggedIn(202, 'profile-session-new', 2))
      expect(await screen.findByText('新会话流水')).toBeInTheDocument()
      await act(async () => oldRequest.resolve([row(1, '旧会话流水')]))
      expect(screen.queryByText('旧会话流水')).toBeNull()
      expect(screen.getByText('新会话流水')).toBeInTheDocument()
    } finally {
      historyGet.mockRestore()
    }
  })
})

describe('ProfilePage section-level error recovery', () => {
  it('shows retryable ErrorState in orders tab when getOrders fails and recovers without affecting tier', async () => {
    vi.mocked(getOrders)
      .mockRejectedValueOnce(new Error('orders down'))
      .mockResolvedValueOnce([])

    render(
      <MemoryRouter initialEntries={['/profile?tab=orders']}>
        <ProfilePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('profile-orders-error')).toBeInTheDocument()
    expect(screen.queryByText('还没兑换过商品')).toBeNull()

    fireEvent.click(within(screen.getByTestId('profile-orders-error')).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('还没兑换过商品')).toBeInTheDocument()
  })

  it('shows retryable ErrorState in MemberTierCard when getMemberTier fails and recovers on retry', async () => {
    vi.mocked(getMemberTier)
      .mockRejectedValueOnce(new Error('tier down'))
      .mockResolvedValueOnce({
        tier: 'gold',
        label: '黄金',
        tone: 'gold',
        lifetimeEarnedPoints: 6000,
        bonusBps: 500,
        thresholds: { silver: 1000, gold: 5000, platinum: 10000 },
        nextTier: 'platinum',
        pointsToNextTier: 4000,
      })

    render(
      <MemoryRouter initialEntries={['/profile?tab=assets']}>
        <ProfilePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('profile-tier-error')).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('profile-tier-error')).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('累计 6000 积分')).toBeInTheDocument()
  })

  it('uses flex layout on the hero avatar ring so inline-flex descender space cannot stretch the outer border', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/profile?tab=assets']}>
        <ProfilePage />
      </MemoryRouter>,
    )

    const avatarRing = container.querySelector('.profile-hero-avatar-ring')
    expect(avatarRing).toBeInTheDocument()
    expect(avatarRing).toHaveClass('flex', 'items-center', 'justify-center', 'rounded-full')
  })
})

describe('ProfilePage loading slots and truthful fallback labels', () => {
  it('renders membership without waiting for a registry fetch or moving badge/experience elements', async () => {
    const registryNeverSettles = new Promise<never>(() => {})
    vi.mocked(getConfigRegistry).mockReturnValueOnce(registryNeverSettles)
    const result = {
      tier: 'silver' as const, tone: 'neutral' as const, label: '银卡', lifetimeEarnedPoints: 1025,
      bonusBps: 0, thresholds: { silver: 1000, gold: 5000, platinum: 10000 },
      nextTier: 'gold' as const, nextTierLabel: '金卡', pointsToNextTier: 3975,
    }
    let settleTier!: (value: typeof result) => void
    vi.mocked(getMemberTier).mockReturnValueOnce(new Promise(resolve => { settleTier = resolve }))
    try {
      renderProfileSettings()
      const badgeSlot = screen.getByTestId('profile-tier-badge-slot')
      expect(screen.getByTestId('profile-experience-placeholder')).toBeInTheDocument()
      expect(screen.getByTestId('profile-hero-card')).not.toHaveAttribute('data-tier', 'bronze')
      await act(async () => settleTier(result))
      expect(within(badgeSlot).getByText('银卡')).toBeInTheDocument()
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '不足 1% 成长进度')
      expect(getConfigRegistry).not.toHaveBeenCalled()
    } finally {
      vi.mocked(getConfigRegistry).mockReset().mockResolvedValue({} as Awaited<ReturnType<typeof getConfigRegistry>>)
    }
  })

  it('shows an unknown points bucket as a dash and retains a confirmed 0', async () => {
    renderProfileSettings()
    expect(within(screen.getByTestId('profile-bucket-breakdown')).getAllByText('—')).toHaveLength(2)
    act(() => useAuthStore.setState(state => ({
      user: { ...state.user!, generalPoints: 0, checkinPoints: 0 },
    })))
    expect(within(screen.getByTestId('profile-bucket-breakdown')).getAllByText('0')).toHaveLength(2)
    await waitFor(() => expect(screen.getByTestId('profile-hero-card')).toHaveAttribute('data-tier'))
  })

  it('retries a failed checkin read without performing a checkin write', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const checkin = vi.fn()
    vi.mocked(useCheckin).mockReturnValue({ status: null, loadFailed: true, busy: null, refresh, checkin } as ReturnType<typeof useCheckin>)
    try {
      renderProfileSettings()
      const main = within(screen.getByTestId('profile-hero-card'))
      expect(main.queryByText('打卡中…')).toBeNull()
      fireEvent.click(main.getByRole('button', { name: '重试签到状态' }))
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
      expect(checkin).not.toHaveBeenCalled()
    } finally {
      vi.mocked(useCheckin).mockReturnValue({
        status: { hasCheckedIn: false }, busy: null, checkin: vi.fn(),
      } as unknown as ReturnType<typeof useCheckin>)
    }
  })

  it('does not show a false order total and reserves the quick-filter row immediately', async () => {
    let finish!: () => void
    vi.mocked(getOrders).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([]) }))
    render(<MemoryRouter initialEntries={['/profile']}><ProfilePage /></MemoryRouter>)
    const panel = screen.getByTestId('profile-orders-entry')
    expect(within(panel).getByTestId('profile-orders-view-all')).toHaveTextContent('查看全部订单')
    expect(within(panel).queryByText('全部订单 (0)')).toBeNull()
    const filtersSlot = within(panel).getByTestId('profile-order-filters-slot')
    expect(filtersSlot).toBeVisible()
    await act(async () => finish())
    expect(within(panel).getByTestId('profile-order-filters-slot')).toBe(filtersSlot)
    expect(within(panel).getByText('还没兑换过商品')).toBeInTheDocument()
  })
})
