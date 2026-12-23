import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePreSalesEntry } from './usePreSalesEntry'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import { parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'

const preSalesApi = vi.hoisted(() => ({
  getPreSalesEntry: vi.fn(),
}))
vi.mock('../api/preSales', () => preSalesApi)

function Harness({ merchantId, productId }: { merchantId?: number; productId?: number }) {
  const ctrl = usePreSalesEntry({
    merchantId,
    product: productId ? { id: productId, name: '测试商品', imageUrl: null, price: 100 } : null,
  })
  if (!ctrl.available) return null
  return <button type="button" onClick={ctrl.openPreSales}>打开客服</button>
}

function LoginCatcher() {
  const loc = useLocation()
  const params = new URLSearchParams(loc.search)
  const queryTarget = parseSafeProductReturnTo(params.get('returnTo'))
  const stateTarget = parseSafeProtectedReturnTo((loc.state as { returnTo?: unknown } | null)?.returnTo)
  return (
    <div data-testid="login-target">
      {queryTarget ?? stateTarget ?? '/'}
    </div>
  )
}

function PreSalesStateCatcher() {
  const loc = useLocation()
  return (
    <div data-testid="presales-state">
      {loc.pathname}{loc.search}|{JSON.stringify(loc.state)}
    </div>
  )
}

describe('usePreSalesEntry P1-04 login returnTo & P0-01 session tagging', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useAuthStore.setState({
      user: null,
      accessToken: null,
      isLoggedIn: false,
      sessionId: null,
      authEpoch: 0,
    })
  })

  it('redirects unauthenticated PDP click via LoginPage-accepted query returnTo', async () => {
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={['/product/202?offerId=7']}>
        <Routes>
          <Route path="/product/:id" element={<Harness merchantId={10} productId={202} />} />
          <Route path="/login" element={<LoginCatcher />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '打开客服' }))
    expect(await screen.findByTestId('login-target')).toHaveTextContent('/product/202?offerId=7')
  })

  it('P1-R5-03: strips account-bound xboardAccountLinkId while preserving valid offerId on guest PDP login returnTo', async () => {
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={['/product/202?offerId=7&xboardAccountLinkId=11111111-2222-4333-8444-555555555555']}>
        <Routes>
          <Route path="/product/:id" element={<Harness merchantId={10} productId={202} />} />
          <Route path="/login" element={<LoginCatcher />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '打开客服' }))
    const target = await screen.findByTestId('login-target')
    expect(target).toHaveTextContent('/product/202?offerId=7')
    expect(target.textContent).not.toContain('xboardAccountLinkId')
  })

  it.each([
    ['offerId=4&offerId=5', ''],
    ['offerId=0', ''],
    ['offerId=7%26xboardAccountLinkId%3Dfake', ''],
    ['offerId=2147483648', ''],
    ['offerId=8&other=xyz', '?offerId=8'],
  ])('P1-R5-03: sanitizes PDP login returnTo allowlist strictly for query %s', async (query, expected) => {
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={[`/product/202?${query}&xboardAccountLinkId=11111111-2222-4333-8444-555555555555`]}>
        <Routes>
          <Route path="/product/:id" element={<Harness merchantId={10} productId={202} />} />
          <Route path="/login" element={<LoginCatcher />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '打开客服' }))
    expect((await screen.findByTestId('login-target')).textContent).toBe(`/product/202${expected}`)
  })

  it('redirects unauthenticated ShopPage click via LoginPage-accepted state returnTo', async () => {
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
    })

    render(
      <MemoryRouter initialEntries={['/shops/10']}>
        <Routes>
          <Route path="/shops/:merchantId" element={<Harness merchantId={10} />} />
          <Route path="/login" element={<LoginCatcher />} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '打开客服' }))
    expect(await screen.findByTestId('login-target')).toHaveTextContent('/shops/10')
  })

  it('tags existing-conversation navigation with entrySessionKey, merchantId, and sanitized returnTo', async () => {
    useAuthStore.setState({
      user: { id: 1, email: 'a@test.local', nickname: 'A', role: 'user', points: 100 } as never,
      accessToken: 'tok-1',
      isLoggedIn: true,
      sessionId: 'sess-1',
      authEpoch: 1,
    })
    preSalesApi.getPreSalesEntry.mockResolvedValue({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: 'MNPS-EXIST-1',
    })

    render(
      <MemoryRouter initialEntries={['/product/202?xboardAccountLinkId=11111111-2222-4333-8444-555555555555']}>
        <Routes>
          <Route path="/product/:id" element={<Harness merchantId={10} productId={202} />} />
          <Route path="/pre-sales/:conversationNo" element={<PreSalesStateCatcher />} />
        </Routes>
      </MemoryRouter>,
    )

    const expectedSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    fireEvent.click(await screen.findByRole('button', { name: '打开客服' }))
    const out = await screen.findByTestId('presales-state')
    expect(out.textContent).toContain(`"entrySessionKey":"${expectedSessionKey}"`)
    expect(out.textContent).toContain('"merchantId":10')
    expect(out.textContent).toContain('"returnTo":"/product/202"')
    expect(out.textContent).not.toContain('xboardAccountLinkId')
  })

  it('exposes explicit loading/ready/error/idle states and avoids duplicate probes when PDP product hydrates after productId mount', async () => {
    let resolveProbe!: (v: unknown) => void
    preSalesApi.getPreSalesEntry.mockReturnValueOnce(new Promise((res) => { resolveProbe = res }))

    function StatusHarness({
      productId,
      product,
      enabled = true,
    }: {
      productId?: number
      product?: { id: number; name: string; imageUrl: string | null; price: number } | null
      enabled?: boolean
    }) {
      const ctrl = usePreSalesEntry({ productId, product, enabled })
      return (
        <div data-testid="entry-status">
          {ctrl.status}|{String(ctrl.loading)}|{String(ctrl.available)}
        </div>
      )
    }

    const { rerender } = render(
      <MemoryRouter initialEntries={['/product/202']}>
        <Routes>
          <Route path="/product/:id" element={<StatusHarness productId={202} product={null} enabled />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('entry-status')).toHaveTextContent('loading|true|false')
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1)
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledWith({ productId: 202 })

    // Product detail arrives while entry probe is still in flight: MUST keep same single probe!
    rerender(
      <MemoryRouter initialEntries={['/product/202']}>
        <Routes>
          <Route
            path="/product/:id"
            element={
              <StatusHarness
                productId={202}
                product={{ id: 202, name: '商品202', imageUrl: null, price: 100 }}
                enabled
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    )
    expect(preSalesApi.getPreSalesEntry).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('entry-status')).toHaveTextContent('loading|true|false')

    resolveProbe({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    })

    expect(await screen.findByText('ready|false|true')).toBeInTheDocument()

    // Self-operated product disables probe -> synchronously idle without loading skeleton.
    rerender(
      <MemoryRouter initialEntries={['/product/202']}>
        <Routes>
          <Route path="/product/:id" element={<StatusHarness productId={202} product={null} enabled={false} />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('entry-status')).toHaveTextContent('idle|false|false')

    // Rejected probe transitions cleanly to error (not stuck loading).
    preSalesApi.getPreSalesEntry.mockRejectedValueOnce(new Error('network'))
    rerender(
      <MemoryRouter initialEntries={['/product/202']}>
        <Routes>
          <Route path="/product/:id" element={<StatusHarness productId={303} product={null} enabled />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('entry-status')).toHaveTextContent('loading|true|false')
    expect(await screen.findByText('error|false|false')).toBeInTheDocument()

    // P1-04: re-enabling after error (e.g. failed product load -> retry on same productId) MUST synchronously
    // re-enter `loading` without leaking stale `error` (so MobilePurchaseBar never flashes 售后指引 -> 客服 AI).
    let resolveRetry!: (v: unknown) => void
    preSalesApi.getPreSalesEntry.mockReturnValueOnce(new Promise((res) => { resolveRetry = res }))
    rerender(
      <MemoryRouter initialEntries={['/product/303']}>
        <Routes>
          <Route path="/product/:id" element={<StatusHarness productId={303} product={null} enabled={false} />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('entry-status')).toHaveTextContent('idle|false|false')

    rerender(
      <MemoryRouter initialEntries={['/product/303']}>
        <Routes>
          <Route path="/product/:id" element={<StatusHarness productId={303} product={null} enabled />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('entry-status')).toHaveTextContent('loading|true|false')

    resolveRetry({
      available: true,
      merchantId: 10,
      merchantName: '墨缘精选商家',
      serviceHoursText: null,
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    })
    expect(await screen.findByText('ready|false|true')).toBeInTheDocument()
  })
})
