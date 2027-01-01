import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { resolveFestivalPhaseAt, useFestival2027 } from '../../hooks/useFestival2027'
import { useNewYear2027Reset } from '../../hooks/useNewYear2027Reset'
import * as festivalResetApi from '../../api/festivalReset'
import * as registryApi from '../../api/registry'
import { useAuthStore } from '../../stores/authStore'
import { resolveFestivalAssetUrl } from './festivalAssets'
import FestivalMobileHeader from './FestivalMobileHeader'
import NewYearResetBanner from './NewYearResetBanner'
import NewYearResetDrawer from './NewYearResetDrawer'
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

describe('2027 Festival schedule and asset resolution', () => {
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

    // Advance 5 hours across multiple 1h bounded timer ticks past 2027-01-04 00:00 CST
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

    // Switch directly from account A to account B while B's status request fails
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

describe('FestivalMobileHeader & NewYearResetBanner', () => {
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
