import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAdminCapabilities, useCapabilitiesStore } from './adminCapabilities'
import { useAuthStore } from './authStore'
import { getAdminCapabilities } from '../api/governance'
import { fx, httpError } from '../test/governanceFixtures'
import RoleGuard from '../components/RoleGuard'
import { MerchantNav } from '../components/merchant/MerchantShell'
import type { AuthUser, MerchantStatus } from '../types/merchant'

vi.mock('../api/governance', () => ({ getAdminCapabilities: vi.fn() }))

const admin: AuthUser = { id: 1, email: 'a@example.invalid', role: 'admin', status: '正常', points: 0, merchant: null }

function Probe() {
  const caps = useAdminCapabilities()
  return (
    <output data-testid="caps">
      {caps.state.status}|{String(caps.governed)}|{String(caps.can('users.read'))}|{String(caps.can('users.ban'))}
    </output>
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  useCapabilitiesStore.setState({ identity: null, state: { status: 'idle' }, deferredRevalidate: null })
  useAuthStore.setState({ user: admin, sessionId: 's', authEpoch: 1, accessToken: 'tok-initial' })
})

describe('admin capabilities', () => {
  it('grants exactly the listed permissions', async () => {
    vi.mocked(getAdminCapabilities).mockResolvedValue(fx.capabilitiesOperator())
    render(<Probe />)
    await waitFor(() => expect(screen.getByTestId('caps')).toHaveTextContent('ready|true|true|false'))
  })

  it('treats a backend without the endpoint as unavailable — never as super', async () => {
    vi.mocked(getAdminCapabilities).mockRejectedValue(httpError(404, { error: { code: 'NOT_FOUND', message: 'x' } }))
    render(<Probe />)
    await waitFor(() => expect(screen.getByTestId('caps')).toHaveTextContent('unavailable|false|false|false'))
  })

  it('ignores another contract version', async () => {
    vi.mocked(getAdminCapabilities).mockResolvedValue({ ...fx.capabilitiesOperator(), contractVersion: 'governance-v2' } as never)
    render(<Probe />)
    await waitFor(() => expect(screen.getByTestId('caps')).toHaveTextContent('unavailable|false'))
  })

  it('drops stale responses when a forced reload settles before an earlier request for the same identity', async () => {
    let resolveFirst!: (val: ReturnType<typeof fx.capabilitiesOperator>) => void
    let resolveSecond!: (val: ReturnType<typeof fx.capabilitiesOperator>) => void
    vi.mocked(getAdminCapabilities)
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
      .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r }))

    const store = useCapabilitiesStore.getState()
    const firstLoad = store.load('1:s:1')
    const forcedLoad = store.load('1:s:1', true)

    const newerCaps = { ...fx.capabilitiesOperator(), permissions: ['users.read', 'users.ban'] as const }
    resolveSecond(newerCaps as ReturnType<typeof fx.capabilitiesOperator>)
    await forcedLoad
    expect(useCapabilitiesStore.getState().state).toMatchObject({
      status: 'ready',
      capabilities: { permissions: ['users.read', 'users.ban'] },
    })

    resolveFirst(fx.capabilitiesOperator())
    await firstLoad
    expect(useCapabilitiesStore.getState().state).toMatchObject({
      status: 'ready',
      capabilities: { permissions: ['users.read', 'users.ban'] },
    })
  })

  it('keeps global capabilities ready on skipAuthRefresh 401 and automatically revalidates once a newer token commits in foreground (R4-1)', async () => {
    vi.mocked(getAdminCapabilities).mockResolvedValueOnce(fx.capabilitiesOperator())
    render(<Probe />)
    await waitFor(() => expect(screen.getByTestId('caps')).toHaveTextContent('ready|true|true|false'))

    // Simulate foreground resume with an expired token: a skipAuthRefresh guard hits 401.
    vi.mocked(getAdminCapabilities).mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
    let failed!: Awaited<ReturnType<ReturnType<typeof useCapabilitiesStore.getState>['revalidate']>>
    await act(async () => {
      failed = await useCapabilitiesStore.getState().revalidate('1:s:1', {
        fresh: true,
        skipAuthRefresh: true,
      })
    })
    expect(failed.status).toBe('error')
    // Global AdminPage capabilities store MUST NOT flip to `error`!
    expect(screen.getByTestId('caps')).toHaveTextContent('ready|true|true|false')
    expect(useCapabilitiesStore.getState().deferredRevalidate).toEqual({
      identity: '1:s:1',
      staleToken: 'tok-initial',
    })

    // Once foreground token refresh commits a fresh accessToken, useAdminCapabilities
    // automatically triggers one fresh visibility-guarded revalidation.
    const updatedCaps = { ...fx.capabilitiesOperator(), permissions: ['users.read', 'users.ban'] as const }
    vi.mocked(getAdminCapabilities).mockResolvedValueOnce(updatedCaps as ReturnType<typeof fx.capabilitiesOperator>)
    act(() => {
      useAuthStore.setState({ accessToken: 'tok-refreshed' })
    })

    await waitFor(() => expect(screen.getByTestId('caps')).toHaveTextContent('ready|true|true|true'))
    expect(useCapabilitiesStore.getState().deferredRevalidate).toBeNull()
  })

  it('deduplicates deferred revalidation across multiple useAdminCapabilities subscribers and never lets a trailing 429 drop a valid revocation (R5-2)', async () => {
    const initialWithNetwork = {
      ...fx.capabilitiesOperator(),
      permissions: ['users.read', 'users.network.read'] as const,
    }
    const revokedCaps = {
      ...fx.capabilitiesOperator(),
      permissions: ['users.read'] as const,
    }
    vi.mocked(getAdminCapabilities).mockResolvedValueOnce(initialWithNetwork as ReturnType<typeof fx.capabilitiesOperator>)

    function MultiSubscriberProbe() {
      const first = useAdminCapabilities()
      const second = useAdminCapabilities()
      return (
        <output data-testid="multi-caps">
          {first.state.status}|{String(first.can('users.network.read'))}|{String(second.can('users.network.read'))}
        </output>
      )
    }

    render(<MultiSubscriberProbe />)
    await waitFor(() => expect(screen.getByTestId('multi-caps')).toHaveTextContent('ready|true|true'))
    expect(getAdminCapabilities).toHaveBeenCalledTimes(1)

    // 1) A skipAuthRefresh 401 arms deferredRevalidate.
    vi.mocked(getAdminCapabilities).mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
    await act(async () => {
      await useCapabilitiesStore.getState().revalidate('1:s:1', { fresh: true, skipAuthRefresh: true })
    })
    expect(getAdminCapabilities).toHaveBeenCalledTimes(2)
    expect(useCapabilitiesStore.getState().deferredRevalidate).toEqual({
      identity: '1:s:1',
      staleToken: 'tok-initial',
    })

    // 2) Token updates with TWO subscribers mounted -> MUST issue strictly ONE deferred request.
    let resolveDeferred!: (val: ReturnType<typeof fx.capabilitiesOperator>) => void
    vi.mocked(getAdminCapabilities).mockImplementationOnce(
      () => new Promise((resolve) => { resolveDeferred = resolve }),
    )
    act(() => {
      useAuthStore.setState({ accessToken: 'tok-refreshed-multi' })
    })
    expect(getAdminCapabilities).toHaveBeenCalledTimes(3)

    // 3) Even if a concurrent fresh revalidation starts and fails with 429 while
    //    the first valid revocation is still settling, the revocation MUST commit!
    let rejectConcurrent429!: (err: unknown) => void
    vi.mocked(getAdminCapabilities).mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectConcurrent429 = reject }),
    )
    const concurrent429 = useCapabilitiesStore.getState().revalidate('1:s:1', {
      fresh: true,
      skipAuthRefresh: true,
    })
    expect(getAdminCapabilities).toHaveBeenCalledTimes(4)

    await act(async () => {
      resolveDeferred(revokedCaps as ReturnType<typeof fx.capabilitiesOperator>)
      rejectConcurrent429(httpError(429, { error: { code: 'RATE_LIMITED', message: 'too many requests' } }))
      await concurrent429
    })

    await waitFor(() => expect(screen.getByTestId('multi-caps')).toHaveTextContent('ready|false|false'))
    expect(useCapabilitiesStore.getState().deferredRevalidate).toBeNull()
  })
})

describe('RoleGuard merchant capability', () => {
  const merchant = (patch: Partial<AuthUser>): AuthUser => ({
    id: 5, email: 'm@example.invalid', role: 'merchant', status: '正常', points: 0,
    merchant: { id: 8, name: '示例商家', status: 'suspended', commissionRate: '0.1' }, ...patch,
  })
  const guarded = (cap: 'history.read' | 'catalog.write', allowedMerchantStatuses?: MerchantStatus[]) => (
    <MemoryRouter>
      <RoleGuard
        allowedRoles={['merchant']}
        requireActiveMerchant
        merchantCapability={cap}
        allowedMerchantStatuses={allowedMerchantStatuses}
      >
        <div>merchant-area</div>
      </RoleGuard>
    </MemoryRouter>
  )

  it('lets a suspended merchant read history but not publish', () => {
    useAuthStore.setState({ user: merchant({ merchantStatus: 'suspended', merchantCapabilities: ['application.read', 'history.read'] }) })
    const { unmount } = render(guarded('history.read'))
    expect(screen.getByText('merchant-area')).toBeInTheDocument()
    unmount()
    render(guarded('catalog.write'))
    expect(screen.queryByText('merchant-area')).not.toBeInTheDocument()
    expect(screen.getByText(/商家经营已停用/)).toBeInTheDocument()
  })

  it('limits merchant reviews route and nav entry to active or suspended merchants only', () => {
    for (const status of ['active', 'suspended'] as const) {
      useAuthStore.setState({
        user: merchant({
          merchantStatus: status,
          merchant: { id: 8, name: '示例商家', status, commissionRate: '0.1' },
          merchantCapabilities: status === 'active'
            ? ['application.read', 'history.read', 'catalog.write']
            : ['application.read', 'history.read'],
        }),
      })
      const { unmount } = render(guarded('history.read', ['active', 'suspended']))
      expect(screen.getByText('merchant-area')).toBeInTheDocument()
      unmount()
      const nav = render(<MerchantNav activeKey="dashboard" onSelect={() => {}} />)
      expect(screen.getByRole('button', { name: '评价管理' })).toBeInTheDocument()
      nav.unmount()
    }

    for (const status of ['pending', 'rejected'] as const) {
      useAuthStore.setState({
        user: merchant({
          merchantStatus: status,
          merchant: { id: 8, name: '示例商家', status, commissionRate: '0.1' },
          merchantCapabilities: ['application.read', 'history.read'],
        }),
      })
      // Historical routes still work for pending/rejected
      const hist = render(guarded('history.read'))
      expect(screen.getByText('merchant-area')).toBeInTheDocument()
      hist.unmount()
      // Reviews route and nav entry are blocked/hidden for pending/rejected
      const reviews = render(guarded('history.read', ['active', 'suspended']))
      expect(screen.queryByText('merchant-area')).not.toBeInTheDocument()
      expect(screen.getByText(/当前商家状态不支持此功能/)).toBeInTheDocument()
      reviews.unmount()
      const nav = render(<MerchantNav activeKey="dashboard" onSelect={() => {}} />)
      expect(screen.queryByRole('button', { name: '评价管理' })).not.toBeInTheDocument()
      nav.unmount()
    }
  })

  it('an account ban (empty capabilities) blocks even read-only history', () => {
    useAuthStore.setState({ user: merchant({ accountStatus: 'banned', merchantCapabilities: [] }) })
    render(guarded('history.read'))
    expect(screen.getByText(/账号已被封禁/)).toBeInTheDocument()
  })

  it('keeps the legacy active-merchant rule on backends without capabilities', () => {
    useAuthStore.setState({ user: merchant({}) })
    render(guarded('history.read'))
    expect(screen.getByText('你的商家账号已被停用')).toBeInTheDocument()
  })
})
