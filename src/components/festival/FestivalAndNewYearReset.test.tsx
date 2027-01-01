import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { resolveFestivalPhaseAt, useFestival2027 } from '../../hooks/useFestival2027'
import { useNewYear2027Reset } from '../../hooks/useNewYear2027Reset'
import * as festivalResetApi from '../../api/festivalReset'
import * as registryApi from '../../api/registry'
import * as legalApi from '../../api/legal'
import { useAuthStore } from '../../stores/authStore'
import { isNewYear2027BenefitAllowedRoute } from '../../utils/routeMatch'
import { resolveFestivalAssetUrl } from './festivalAssets'
import { FestivalContext } from './FestivalContext'
import FestivalMobileHeader from './FestivalMobileHeader'
import NewYearResetBanner from './NewYearResetBanner'
import NewYearResetDrawer from './NewYearResetDrawer'
import NewYearResetCompactCard from './NewYearResetCompactCard'
import LayoutFooter from '../layout/LayoutFooter'
import { ThemeProvider } from '../../lib/ThemeProvider'
import type { NewYear2027ResetStatusResponse } from '../../api/festivalReset'

const baseStatus: NewYear2027ResetStatusResponse = {
  enabled: true,
  eligible: true,
  campaignCode: 'newyear_2027_web_reset_v1',
  state: 'ready',
  grant: {
    benefitCode: 'newyear_2027_web_reset_v1',
    granted: 1,
    reserved: 0,
    consumed: 0,
    available: 1,
    status: 'active',
    expiresAt: '2027-02-20T16:00:00.000Z',
    expired: false,
  },
  account: { id: '00000000-0000-4000-8000-000000000001', maskedEmail: 'ab***@example.com', status: 'active' },
  subscription: {
    planId: '4',
    planName: '🐔 战斗老母鸡套餐',
    active: true,
    usedBytes: String(Math.round(42.6 * 1024 * 1024 * 1024)),
    totalBytes: String(100 * 1024 * 1024 * 1024),
    uploadBytes: '0',
    downloadBytes: String(Math.round(42.6 * 1024 * 1024 * 1024)),
    expiresAtUnix: Math.floor(Date.parse('2027-02-03T09:04:07+08:00') / 1000),
    nextResetAtUnix: Math.floor(Date.parse('2027-02-01T00:00:00+08:00') / 1000),
    blockReason: null,
  },
  latestOperation: null,
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  useAuthStore.setState({ user: null, isLoggedIn: false, authEpoch: 1, sessionId: null })
})

describe('2027 Festival schedule, route guards, and asset resolution', () => {
  it('resolves exact Asia/Shanghai phase transitions', () => {
    expect(resolveFestivalPhaseAt(Date.parse('2026-12-31T23:59:59+08:00')).phase).toBe('off')
    expect(resolveFestivalPhaseAt(Date.parse('2027-01-01T00:00:00+08:00')).phase).toBe('yuandan')
    expect(resolveFestivalPhaseAt(Date.parse('2027-01-03T23:59:59+08:00')).phase).toBe('yuandan')
    expect(resolveFestivalPhaseAt(Date.parse('2027-01-04T00:00:00+08:00')).phase).toBe('spring_prelude')
    expect(resolveFestivalPhaseAt(Date.parse('2027-02-06T00:00:00+08:00')).phase).toBe('spring_festival')
    expect(resolveFestivalPhaseAt(Date.parse('2027-02-20T23:59:59+08:00')).phase).toBe('spring_festival')
    expect(resolveFestivalPhaseAt(Date.parse('2027-02-21T00:00:00+08:00')).phase).toBe('off')
  })

  it('uses dedicated transparent luminous night sprite for dark spring theme', () => {
    expect(resolveFestivalAssetUrl('yuandan', 'ink', 'desktop')).toBe('/festival/suisijie-2027/dawn-896.avif')
    expect(resolveFestivalAssetUrl('spring_prelude', 'ink', 'desktop')).toBe('/festival/suisijie-2027/spring-896.avif')
    expect(resolveFestivalAssetUrl('spring_festival', 'dark', 'desktop')).toBe('/festival/suisijie-2027/spring-night-896.avif')
    expect(resolveFestivalAssetUrl('spring_festival', 'dark', 'mobile')).toBe('/festival/suisijie-2027/spring-night-320.avif')
  })

  it('blocks ALL support, pre-sales, merchant, merchant-support, and admin routes on both mobile and desktop', () => {
    for (const blocked of [
      '/support',
      '/SUPPORT',
      '/s%75pport',
      '/support/new',
      '/support/T-100',
      '/pre-sales/new',
      '/PRE-SALES/new',
      '/pre-sales/C-100',
      '/merchant-support',
      '/merchant-support/join',
      '/Merchant-Support/join',
      '/merchant-%73upport/join',
      '/merchant',
      '/merchant/orders',
      '/merchant/dashboard',
      '/admin',
      '/ADMIN',
      '/admin/products/new',
    ]) {
      expect(isNewYear2027BenefitAllowedRoute(blocked), blocked).toBe(false)
    }
    for (const allowed of ['/', '/product/3', '/orders', '/profile', '/leaderboard']) {
      expect(isNewYear2027BenefitAllowedRoute(allowed), allowed).toBe(true)
    }
  })

  it('re-arms bounded 1h timers across multiple hours and transitions automatically at 2027-01-04 00:00 CST', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-03T20:00:00+08:00'))
    vi.spyOn(registryApi, 'getConfigRegistry').mockResolvedValue({
      productTypes: [],
      memberTiers: [],
      festival2027: {
        enabled: true,
        phase: 'yuandan',
        campaignId: 'suisijie_2027',
        serverNow: '2027-01-03T12:00:00.000Z',
        nextTransitionAt: '2027-01-03T16:00:00.000Z',
      },
    } as never)

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    )
    const { result } = renderHook(() => useFestival2027(), { wrapper })
    await act(async () => { await Promise.resolve() })
    expect(result.current.phase).toBe('yuandan')

    for (let h = 0; h < 5; h += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
      })
    }
    expect(result.current.phase).toBe('spring_prelude')
  })
})

describe('useNewYear2027Reset identity & route isolation', () => {
  it('synchronously clears status and closes drawer when switching accounts even if next fetch fails', async () => {
    useAuthStore.setState({
      user: { id: 101, role: 'user' } as never,
      isLoggedIn: true,
      authEpoch: 1,
      sessionId: 'sess-a',
    })
    const statusSpy = vi.spyOn(festivalResetApi, 'getNewYear2027ResetStatus')
      .mockResolvedValueOnce(baseStatus)
      .mockRejectedValueOnce(new Error('network_fail'))

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    )
    const { result, rerender } = renderHook(
      ({ identityKey }: { identityKey: string | null }) => useNewYear2027Reset({ enabled: true, identityKey }),
      { wrapper, initialProps: { identityKey: '1:101:sess-a' as string | null } },
    )

    await waitFor(() => expect(result.current.showEntry).toBe(true))
    act(() => { result.current.setDrawerOpen(true) })
    expect(result.current.drawerOpen).toBe(true)

    act(() => {
      useAuthStore.setState({
        user: { id: 202, role: 'user' } as never,
        isLoggedIn: true,
        authEpoch: 2,
        sessionId: 'sess-b',
      })
    })
    rerender({ identityKey: '2:202:sess-b' })

    expect(result.current.showEntry).toBe(false)
    expect(result.current.drawerOpen).toBe(false)
    expect(result.current.status).toBeNull()
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(2))
    expect(result.current.showEntry).toBe(false)
    expect(result.current.drawerOpen).toBe(false)
    expect(result.current.status).toBeNull()
  })

  it('aborts recovery retry cleanly without calling confirm if account switches while intent-status rejects', async () => {
    useAuthStore.setState({
      user: { id: 101, role: 'user' } as never,
      isLoggedIn: true,
      authEpoch: 1,
      sessionId: 'sess-a',
    })
    vi.spyOn(festivalResetApi, 'getNewYear2027ResetStatus').mockResolvedValue(baseStatus)
    vi.spyOn(festivalResetApi, 'createNewYear2027ResetIntent').mockResolvedValue({
      intentId: '00000000-0000-4000-8000-0000000000aa',
      accountLinkId: '00000000-0000-4000-8000-000000000001',
      confirmationToken: 'a'.repeat(32),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      expired: false,
      consumes: 1,
    })
    const confirmSpy = vi.spyOn(festivalResetApi, 'confirmNewYear2027Reset')
      .mockRejectedValueOnce(new Error('network_timeout'))

    let rejectIntentStatus!: (err: Error) => void
    vi.spyOn(festivalResetApi, 'getNewYear2027ResetIntentStatus').mockImplementation(
      () => new Promise((_, reject) => { rejectIntentStatus = reject }),
    )

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    )
    const { result, rerender } = renderHook(
      ({ identityKey }: { identityKey: string | null }) => useNewYear2027Reset({ enabled: true, identityKey }),
      { wrapper, initialProps: { identityKey: '1:101:sess-a' as string | null } },
    )
    await waitFor(() => expect(result.current.showEntry).toBe(true))

    // First attempt: intent created, confirm fails -> pending attempt kept for recovery
    await act(async () => { await result.current.executeReset() })
    expect(confirmSpy).toHaveBeenCalledTimes(1)

    // Second attempt: recovery calls intent-status; before it rejects, user switches A -> B
    let retryPromise!: Promise<void>
    act(() => { retryPromise = result.current.executeReset() })

    act(() => {
      useAuthStore.setState({
        user: { id: 202, role: 'user' } as never,
        isLoggedIn: true,
        authEpoch: 2,
        sessionId: 'sess-b',
      })
    })
    rerender({ identityKey: '2:202:sess-b' })

    await act(async () => {
      rejectIntentStatus(new Error('transient_err'))
      await retryPromise
    })
    // MUST NOT have submitted user A's confirmation token under user B's session!
    expect(confirmSpy).toHaveBeenCalledTimes(1)
  })

  it('aborts recovery retry cleanly if hook unmounts and authStore switches accounts while intent-status rejects', async () => {
    useAuthStore.setState({
      user: { id: 101, role: 'user' } as never,
      isLoggedIn: true,
      authEpoch: 1,
      sessionId: 'sess-a',
    })
    vi.spyOn(festivalResetApi, 'getNewYear2027ResetStatus').mockResolvedValue(baseStatus)
    vi.spyOn(festivalResetApi, 'createNewYear2027ResetIntent').mockResolvedValue({
      intentId: '00000000-0000-4000-8000-0000000000bb',
      accountLinkId: '00000000-0000-4000-8000-000000000001',
      confirmationToken: 'b'.repeat(32),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      expired: false,
      consumes: 1,
    })
    const confirmSpy = vi.spyOn(festivalResetApi, 'confirmNewYear2027Reset')
      .mockRejectedValueOnce(new Error('network_timeout'))

    let rejectIntentStatus!: (err: Error) => void
    vi.spyOn(festivalResetApi, 'getNewYear2027ResetIntentStatus').mockImplementation(
      () => new Promise((_, reject) => { rejectIntentStatus = reject }),
    )

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter>
    )
    const { result, unmount } = renderHook(
      () => useNewYear2027Reset({ enabled: true, identityKey: '1:101:sess-a' }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.showEntry).toBe(true))

    await act(async () => { await result.current.executeReset() })
    expect(confirmSpy).toHaveBeenCalledTimes(1)

    let retryPromise!: Promise<void>
    act(() => { retryPromise = result.current.executeReset() })

    // Unmount hook AND switch account in authStore while intent-status is still pending
    unmount()
    act(() => {
      useAuthStore.setState({
        user: { id: 202, role: 'user' } as never,
        isLoggedIn: true,
        authEpoch: 2,
        sessionId: 'sess-b',
      })
    })

    await act(async () => {
      rejectIntentStatus(new Error('transient_err'))
      await retryPromise
    })
    expect(confirmSpy).toHaveBeenCalledTimes(1)
  })

  it('never fetches or opens deep-link drawer on blocked CS / admin routes', async () => {
    useAuthStore.setState({
      user: { id: 101, role: 'user' } as never,
      isLoggedIn: true,
      authEpoch: 1,
      sessionId: 'sess-a',
    })
    const statusSpy = vi.spyOn(festivalResetApi, 'getNewYear2027ResetStatus').mockResolvedValue(baseStatus)

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/pre-sales/new?newyearReset=1']}>{children}</MemoryRouter>
    )
    const { result } = renderHook(
      () => useNewYear2027Reset({ enabled: false, identityKey: '1:101:sess-a' }),
      { wrapper },
    )

    await act(async () => { await Promise.resolve() })
    expect(statusSpy).not.toHaveBeenCalled()
    expect(result.current.drawerOpen).toBe(false)
    expect(result.current.showEntry).toBe(false)
  })
})

describe('FestivalMobileHeader, NewYearResetBanner & Footer Decor Restore', () => {
  it('hides personal benefit CTA for non-recipients and shows it for eligible users', () => {
    const onOpen = vi.fn()
    const { rerender } = render(
      <ThemeProvider>
        <FestivalMobileHeader
          phase="yuandan"
          resetStatus={null}
          showBenefitEntry={false}
          onOpenBenefit={onOpen}
        />
      </ThemeProvider>,
    )
    expect(screen.queryByTestId('festival-mobile-benefit-cta')).toBeNull()
    expect(screen.getByText('元旦迎新')).toBeInTheDocument()

    rerender(
      <ThemeProvider>
        <FestivalMobileHeader
          phase="spring_prelude"
          resetStatus={baseStatus}
          showBenefitEntry
          onOpenBenefit={onOpen}
        />
      </ThemeProvider>,
    )
    const cta = screen.getByTestId('festival-mobile-benefit-cta')
    fireEvent.click(cta)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('renders collapsible 52px desktop banner and keeps mobile fallback reachable when decor is hidden', () => {
    const onOpen = vi.fn()
    const onCollapse = vi.fn()
    const { rerender } = render(
      <NewYearResetBanner
        status={baseStatus}
        collapsed={false}
        decorHidden
        festivalPhaseOff={false}
        onOpen={onOpen}
        onCollapse={onCollapse}
      />,
    )
    expect(screen.getByTestId('newyear-reset-desktop-banner')).toBeInTheDocument()
    expect(screen.getByTestId('newyear-reset-mobile-fallback-btn')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('newyear-reset-collapse-btn'))
    expect(onCollapse).toHaveBeenCalledTimes(1)

    rerender(
      <NewYearResetBanner
        status={baseStatus}
        collapsed
        decorHidden={false}
        festivalPhaseOff={false}
        onOpen={onOpen}
        onCollapse={onCollapse}
      />,
    )
    expect(screen.getByTestId('newyear-reset-collapsed-pill')).toBeInTheDocument()
  })

  it('exposes footer festival decor restore button inside FestivalContext.Provider', async () => {
    vi.spyOn(legalApi, 'getLegalDocumentSummaries').mockResolvedValue(null)
    const toggleDecorHidden = vi.fn()
    render(
      <MemoryRouter>
        <FestivalContext.Provider
          value={{
            phase: 'off',
            rawPhase: 'yuandan',
            featureActive: true,
            decorHidden: true,
            toggleDecorHidden,
            desktopMode: 'hidden',
            newYearReset: {
              status: null,
              showEntry: false,
              bannerCollapsed: false,
              openDrawer: () => {},
              collapseBanner: () => {},
            },
          }}
        >
          <LayoutFooter />
        </FestivalContext.Provider>
      </MemoryRouter>,
    )
    const btn = screen.getByTestId('footer-festival-decor-toggle')
    expect(btn).toHaveTextContent('恢复节日装饰')
    fireEvent.click(btn)
    expect(toggleDecorHidden).toHaveBeenCalledTimes(1)
  })
})

describe('NewYearResetDrawer states', () => {
  it('renders zero-usage disabled state clearly', () => {
    const zeroStatus: NewYear2027ResetStatusResponse = {
      ...baseStatus,
      state: 'zero_usage',
      subscription: { ...baseStatus.subscription!, usedBytes: '0', downloadBytes: '0' },
    }
    render(
      <NewYearResetDrawer
        open
        onOpenChange={() => {}}
        status={zeroStatus}
        loading={false}
        submitting={false}
        polling={false}
        errorMessage={null}
        onRefresh={() => {}}
        onExecuteReset={async () => {}}
      />,
    )
    expect(screen.getByTestId('newyear-reset-disabled-btn')).toBeDisabled()
    expect(screen.getByTestId('newyear-reset-zero-note')).toHaveTextContent('0 GB')
    expect(screen.getByText('仅限站内 Web')).toBeInTheDocument()
  })

  it('shows renew-retains-unused guidance when subscription is temporarily expired', () => {
    const subExpired: NewYear2027ResetStatusResponse = {
      ...baseStatus,
      state: 'subscription_expired',
      subscription: { ...baseStatus.subscription!, active: false },
    }
    render(
      <NewYearResetDrawer
        open
        onOpenChange={() => {}}
        status={subExpired}
        loading={false}
        submitting={false}
        polling={false}
        errorMessage={null}
        onRefresh={() => {}}
        onExecuteReset={async () => {}}
      />,
    )
    expect(screen.getByTestId('newyear-reset-sub-expired-note')).toHaveTextContent('2027 年 2 月 20 日')
    expect(screen.queryByTestId('newyear-reset-arm-btn')).toBeNull()
  })

  it('shows accurate non-misleading badges for subscription_changed and service_unavailable', () => {
    const { rerender } = render(
      <NewYearResetDrawer
        open
        onOpenChange={() => {}}
        status={{ ...baseStatus, state: 'subscription_changed' }}
        loading={false}
        submitting={false}
        polling={false}
        errorMessage={null}
        onRefresh={() => {}}
        onExecuteReset={async () => {}}
      />,
    )
    expect(screen.getByText('状态同步中')).toBeInTheDocument()
    expect(screen.getByTestId('newyear-reset-sub-changed-note')).toBeInTheDocument()

    rerender(
      <NewYearResetDrawer
        open
        onOpenChange={() => {}}
        status={{ ...baseStatus, state: 'service_unavailable', subscription: null }}
        loading={false}
        submitting={false}
        polling={false}
        errorMessage={null}
        onRefresh={() => {}}
        onExecuteReset={async () => {}}
      />,
    )
    expect(screen.getByText('状态待刷新')).toBeInTheDocument()
    expect(screen.queryByText('有效期内')).toBeNull()
  })

  it('requires explicit two-step confirmation before calling onExecuteReset in ready state', () => {
    const onExecute = vi.fn().mockResolvedValue(undefined)
    render(
      <NewYearResetDrawer
        open
        onOpenChange={() => {}}
        status={baseStatus}
        loading={false}
        submitting={false}
        polling={false}
        errorMessage={null}
        onRefresh={() => {}}
        onExecuteReset={onExecute}
      />,
    )
    expect(screen.getByTestId('newyear-reset-usage-text')).toHaveTextContent('42.6 GB / 100 GB')
    fireEvent.click(screen.getByTestId('newyear-reset-arm-btn'))
    expect(onExecute).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('newyear-reset-confirm-final-btn'))
    expect(onExecute).toHaveBeenCalledTimes(1)
  })
})

describe('NewYearResetCompactCard persistent entries', () => {
  it('renders strip and tile entries for eligible holders and opens the reset drawer', () => {
    const openDrawer = vi.fn()
    const ctxValue = {
      phase: 'yuandan' as const,
      rawPhase: 'yuandan' as const,
      featureActive: true,
      decorHidden: false,
      toggleDecorHidden: vi.fn(),
      desktopMode: 'full' as const,
      newYearReset: {
        status: baseStatus,
        showEntry: true,
        bannerCollapsed: false,
        openDrawer,
        collapseBanner: vi.fn(),
      },
    }

    const { rerender } = render(
      <FestivalContext.Provider value={ctxValue}>
        <NewYearResetCompactCard variant="strip" />
      </FestivalContext.Provider>,
    )
    expect(screen.getByTestId('orders-newyear-reset-entry')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /查看权益/ }))
    expect(openDrawer).toHaveBeenCalledTimes(1)

    rerender(
      <FestivalContext.Provider value={ctxValue}>
        <NewYearResetCompactCard variant="tile" />
      </FestivalContext.Provider>,
    )
    fireEvent.click(screen.getByTestId('profile-newyear-reset-entry'))
    expect(openDrawer).toHaveBeenCalledTimes(2)
  })

  it('renders nothing for non-recipients', () => {
    const { container } = render(
      <FestivalContext.Provider
        value={{
          phase: 'yuandan',
          rawPhase: 'yuandan',
          featureActive: true,
          decorHidden: false,
          toggleDecorHidden: vi.fn(),
          sideMarginPx: 220,
          desktopMode: 'full',
          isPreview: false,
          newYearReset: {
            status: null,
            showEntry: false,
            bannerCollapsed: false,
            openDrawer: vi.fn(),
            collapseBanner: vi.fn(),
          },
        }}
      >
        <NewYearResetCompactCard variant="strip" />
        <NewYearResetCompactCard variant="tile" />
      </FestivalContext.Provider>,
    )
    expect(container.firstChild).toBeNull()
  })
})
