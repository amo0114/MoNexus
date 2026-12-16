import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes, useLocation } from 'react-router-dom'
import type { RechargeConfig, RechargeOrder, RechargeQuote } from '../api/recharge'
import { useAuthStore } from '../stores/authStore'
import { rememberPendingOrder } from './recharge/session'

const {
  getRechargeConfig,
  createRechargeQuote,
  createRechargeOrder,
  getRechargeOrder,
  completeRechargeOrder,
  listRechargeOrders,
  fetchMeWithRoleHealing,
  submitFormPost,
  goToRedirect,
  confirmAdminSandboxOrder,
} = vi.hoisted(() => ({
  getRechargeConfig: vi.fn(),
  createRechargeQuote: vi.fn(),
  createRechargeOrder: vi.fn(),
  getRechargeOrder: vi.fn(),
  completeRechargeOrder: vi.fn(),
  listRechargeOrders: vi.fn(),
  fetchMeWithRoleHealing: vi.fn(),
  submitFormPost: vi.fn(),
  goToRedirect: vi.fn(),
  confirmAdminSandboxOrder: vi.fn(),
}))

vi.mock('../api/recharge', () => ({
  getRechargeConfig,
  createRechargeQuote,
  createRechargeOrder,
  getRechargeOrder,
  completeRechargeOrder,
  listRechargeOrders,
  cancelRechargeOrder: vi.fn(),
  requestRechargeRefund: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  fetchMeWithRoleHealing,
}))

vi.mock('../api/adminRecharge', () => ({
  confirmAdminSandboxOrder,
}))

vi.mock('../domain/recharge/paymentActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/recharge/paymentActions')>()
  return { ...actual, submitFormPost, goToRedirect }
})

import RechargePage from './RechargePage'
import { peekPendingOrder, readRechargeReturnTo, rememberRechargeReturnTo } from './recharge/session'

const ORDER_ID = '11111111-1111-4111-8111-111111111111'

function createAccessToken(userId: number, sessionId: string) {
  const payload = btoa(JSON.stringify({
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + 60,
  }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `header.${payload}.signature`
}

function apiError(code: string, message = code, status = 409) {
  return Object.assign(new Error(message), {
    response: { status, data: { error: { code, message } } },
  })
}

function method(paymentMethod: string, extra?: Partial<RechargeConfig['providers'][0]['paymentMethods'][0]>) {
  return {
    paymentMethod,
    actionTypes: [paymentMethod === 'card' ? 'none' : paymentMethod],
    supportsBuyerApprovalCapture: paymentMethod === 'redirect',
    minimumAmountMinor: '100',
    maximumAmountMinor: null,
    ...extra,
  }
}

function configFor(currency: 'CNY' | 'USD', overrides: Partial<RechargeConfig> = {}): RechargeConfig {
  return {
    currency,
    mode: 'sandbox',
    pricePolicyId: 'policy-1',
    pricePolicyCode: `rp-${currency.toLowerCase()}-recharge-v1`,
    minAmountMinor: '100',
    maxAmountMinor: currency === 'CNY' ? '100000' : '50000',
    amountStepMinor: '100',
    dailyLimitMinor: '200000',
    monthlyLimitMinor: '1000000',
    dailyRemainingMinor: '200000',
    monthlyRemainingMinor: '1000000',
    suggestedAmounts: [
      { amountMinor: '1000', sortOrder: 1 },
      { amountMinor: '100000', sortOrder: 2 },
    ],
    providers: [
      {
        provider: 'simulator',
        paymentMethods: [method('card'), method('redirect'), method('form_post')],
      },
      {
        provider: 'paypal',
        paymentMethods: [method('redirect', { supportsBuyerApprovalCapture: true })],
      },
      {
        provider: 'alipay',
        paymentMethods: [method('form_post')],
      },
    ],
    ...overrides,
  }
}

function quote(amountMinor: string, currency: string): RechargeQuote {
  return {
    quoteId: 'quote-1',
    currency,
    amountMinor,
    basePoints: amountMinor,
    bonusPoints: '0',
    totalPoints: amountMinor,
    pricePolicyId: 'policy-1',
    pricePolicyCode: 'rp',
    provider: 'simulator',
    paymentMethod: 'card',
    effectiveMinAmountMinor: '100',
    effectiveMaxAmountMinor: '100000',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }
}

function order(status: string, extra: Partial<RechargeOrder> = {}): RechargeOrder {
  return {
    orderId: ORDER_ID,
    status,
    currency: 'CNY',
    amountMinor: '1000',
    payableAmountMinor: '1000',
    basePoints: '1000',
    bonusPoints: '0',
    totalPoints: '1000',
    provider: 'paypal',
    paymentMethod: 'redirect',
    adminSandbox: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    paidAt: status === 'credited' || status === 'paid' ? new Date().toISOString() : null,
    creditedAt: status === 'credited' ? new Date().toISOString() : null,
    cancelledAt: null,
    createdAt: new Date().toISOString(),
    action: { type: 'none' },
    paymentIntent: { id: 'pi', status: 'processing' },
    activeAttempt: { id: 'att', status: 'requires_action', providerPaymentId: 'pp-1' },
    ...extra,
  }
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/recharge" element={<RechargePage />} />
        <Route path="/product/:id" element={<ReturnDestination />} />
      </Routes>
    </MemoryRouter>,
  )
}

function ReturnDestination() {
  const location = useLocation()
  return <div data-testid="returned-product">{location.pathname}{location.search}</div>
}

async function readyCheckout() {
  expect(await screen.findByTestId('recharge-checkout')).toBeInTheDocument()
}

describe('RechargePage', () => {
  it.each(['created', 'pending_payment', 'paid', 'closure_pending', 'refund_pending', 'reconcile_required'])(
    'uses the original order and does not offer new payment in %s', async (phase) => {
      getRechargeOrder.mockResolvedValue(order(phase))
      renderAt('/recharge?order=' + ORDER_ID)
      await screen.findByTestId('recharge-result')
      expect(screen.getByRole('button', { name: '查询原订单' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: /继续充值|重新充值/ })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: '查询原订单' }))
      await waitFor(() => expect(getRechargeOrder.mock.calls.length).toBeGreaterThan(1))
      expect(createRechargeOrder).not.toHaveBeenCalled()
    },
  )

  it('does not suggest another payment after an administrator’s existing order is credited', async () => {
    const admin = { ...useAuthStore.getState().user!, role: 'admin' as const }
    useAuthStore.setState({ user: admin })
    fetchMeWithRoleHealing.mockResolvedValue(admin)
    getRechargeOrder.mockResolvedValue(order('credited'))
    render(<MemoryRouter initialEntries={[`/recharge?order=${ORDER_ID}`]}><RechargePage /></MemoryRouter>)
    expect(await screen.findByTestId('recharge-credited-hero')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '再次充值' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看充值记录' })).toBeEnabled()
  })

  it('explains the administrator restriction without blocking the recharge history', async () => {
    getRechargeConfig.mockRejectedValue(apiError('RECHARGE_ADMIN_NOT_ELIGIBLE', '平台管理员不能发起新的充值', 403))
    render(<MemoryRouter initialEntries={['/recharge']}><RechargePage /></MemoryRouter>)
    expect(await screen.findByTestId('recharge-admin-restricted')).toHaveTextContent('已有订单仍可通过充值记录查询和结清')
    expect(screen.getByTestId('recharge-history-link')).toHaveAttribute('href', '/recharge?history=1')
    expect(createRechargeOrder).not.toHaveBeenCalled()
  })

  it('returns to a server-validated offer from a new browser tab with no stored URL', async () => {
    sessionStorage.clear()
    getRechargeOrder.mockResolvedValue(order('credited', { resumeContext: { productId: 42, offerId: 7 } }))
    renderAt('/recharge?order=' + ORDER_ID)
    await userEvent.click(await screen.findByRole('button', { name: '返回商品继续兑换' }))
    expect(await screen.findByTestId('returned-product')).toHaveTextContent('/product/42?offerId=7')
    expect(createRechargeOrder).not.toHaveBeenCalled()
  })

  it('does not show a previous target if the server revokes its availability', async () => {
    rememberRechargeReturnTo(ORDER_ID, '/product/42?offerId=7')
    getRechargeOrder.mockResolvedValue(order('credited', { resumeContext: null }))
    renderAt('/recharge?order=' + ORDER_ID)
    await screen.findByTestId('recharge-result')
    expect(screen.queryByRole('button', { name: '返回商品继续兑换' })).toBeNull()
  })

  it.each(['redirect', 'form_post', 'none'] as const)('preserves product and offer through %s payment and an order-only return', async (type) => {
    const target = '/product/42?offerId=7'
    const action = type === 'redirect' ? { type, url: 'https://payment.example/approve' }
      : type === 'form_post' ? { type, url: 'https://payment.example/pay', fields: { token: 'mock' } }
      : { type }
    createRechargeOrder.mockResolvedValue(order('pending_payment', { action }))
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    const mounted = renderAt(`/recharge?returnTo=${encodeURIComponent(target)}`)
    await readyCheckout()
    await userEvent.click(screen.getByTestId('recharge-suggested-1000'))
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).toBeEnabled())
    await userEvent.click(screen.getByTestId('recharge-pay'))
    await waitFor(() => expect(readRechargeReturnTo(ORDER_ID)).toBe(target))
    if (type === 'redirect') expect(goToRedirect).toHaveBeenCalled()
    if (type === 'form_post') expect(submitFormPost).toHaveBeenCalled()
    mounted.unmount()
    getRechargeOrder.mockResolvedValue(order('credited'))
    renderAt(`/recharge?order=${ORDER_ID}`)
    await userEvent.click(await screen.findByRole('button', {name: '返回商品继续兑换'}))
    expect(await screen.findByTestId('returned-product')).toHaveTextContent(target)
    expect(useAuthStore.getState().user?.points).toBe(1500)
  })

  it.each(['redirect', 'form_post', 'none', 'unknown'] as const)(
    'ignores a late %s payment result after leaving checkout',
    async (type) => {
      let resolvePayment!: (value: RechargeOrder) => void
      let rejectPayment!: (reason: unknown) => void
      createRechargeOrder.mockReturnValueOnce(new Promise((resolve, reject) => {
        resolvePayment = resolve
        rejectPayment = reject
      }))
      const router = createMemoryRouter([
        { path: '/recharge', element: <RechargePage /> },
        { path: '/product/:id', element: <ReturnDestination /> },
      ], { initialEntries: ['/recharge?returnTo=%2Fproduct%2F42'] })
      const navigate = vi.spyOn(router, 'navigate')
      render(<RouterProvider router={router} />)
      await readyCheckout()
      await userEvent.click(screen.getByTestId('recharge-suggested-1000'))
      await waitFor(() => expect(screen.getByTestId('recharge-pay')).toBeEnabled())
      await userEvent.click(screen.getByTestId('recharge-pay'))
      expect(createRechargeOrder).toHaveBeenCalledOnce()

      await act(async () => { await router.navigate('/product/42') })
      expect(screen.getByTestId('returned-product')).toBeInTheDocument()
      navigate.mockClear()
      await act(async () => {
        if (type === 'unknown') {
          rejectPayment({
            response: { status: 409, data: { error: {
              code: 'PAYMENT_STATE_UNKNOWN',
              details: [{ field: 'orderId', message: ORDER_ID }],
            } } },
          })
        } else {
          const action = type === 'redirect' ? { type, url: 'https://payment.example/approve' }
            : type === 'form_post' ? { type, url: 'https://payment.example/pay', fields: { order: 'fixture' } }
            : { type }
          resolvePayment(order('pending_payment', { action }))
        }
      })
      expect(navigate).not.toHaveBeenCalled()
      expect(goToRedirect).not.toHaveBeenCalled()
      expect(submitFormPost).not.toHaveBeenCalled()
      expect(peekPendingOrder()).toBeNull()
      expect(readRechargeReturnTo(ORDER_ID)).toBeNull()
      expect(screen.getByTestId('returned-product')).toHaveTextContent('/product/42')
      navigate.mockRestore()
    },
  )

  it('suppresses a previous session payment redirect while recharge stays open', async () => {
    let resolvePayment!: (order: RechargeOrder) => void
    createRechargeOrder.mockReturnValueOnce(new Promise(resolve => { resolvePayment = resolve }))
    renderAt('/recharge')
    await readyCheckout()
    await userEvent.click(screen.getByTestId('recharge-suggested-1000'))
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).toBeEnabled())
    await userEvent.click(screen.getByTestId('recharge-pay'))
    expect(createRechargeOrder).toHaveBeenCalledOnce()

    await act(async () => {
      useAuthStore.setState({ authEpoch: 2, accessToken: createAccessToken(1, 'replacement-session'), sessionId: 'replacement-session' })
      resolvePayment(order('pending_payment', { action: { type: 'redirect', url: 'https://payment.example/approve' } }))
    })
    expect(await screen.findByTestId('recharge-checkout')).toBeInTheDocument()
    expect(goToRedirect).not.toHaveBeenCalled()
    expect(submitFormPost).not.toHaveBeenCalled()
    expect(peekPendingOrder()).toBeNull()
  })

  it('does not offer a product return for uncredited or sandbox orders, or unsafe targets', async () => {
    rememberRechargeReturnTo(ORDER_ID, '/product/42?offerId=7')
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    completeRechargeOrder.mockResolvedValue(order('pending_payment'))
    let mounted = renderAt(`/recharge?order=${ORDER_ID}&success=1`)
    await screen.findByTestId('recharge-result')
    expect(screen.queryByRole('button', {name: '返回商品继续兑换'})).toBeNull()
    mounted.unmount()
    sessionStorage.clear()
    getRechargeOrder.mockResolvedValue(order('credited'))
    mounted = renderAt(`/recharge?order=${ORDER_ID}&returnTo=https%3A%2F%2Fevil.example%2Fproduct%2F42`)
    await screen.findByTestId('recharge-result')
    expect(screen.queryByRole('button', {name: '返回商品继续兑换'})).toBeNull()
    mounted.unmount()
    getRechargeOrder.mockResolvedValue(order('credited', {adminSandbox: true}))
    renderAt(`/recharge?order=${ORDER_ID}&returnTo=%2Fproduct%2F42`)
    await screen.findByTestId('recharge-result')
    expect(screen.queryByRole('button', {name: '返回商品继续兑换'})).toBeNull()
  })
  beforeEach(() => {
    sessionStorage.clear()
    useAuthStore.setState({
      user: {
        id: 1,
        email: 'user@test.local',
        role: 'user',
        status: 'active',
        points: 500,
        merchant: null,
      },
      accessToken: createAccessToken(1, 'recharge-test-session'),
      sessionId: 'recharge-test-session',
      isLoggedIn: true,
      authEpoch: 1,
    })
    getRechargeConfig.mockImplementation(async (currency: string) => configFor(currency as 'CNY' | 'USD'))
    createRechargeQuote.mockImplementation(async (body: { amountMinor: string; currency: string; provider: string; paymentMethod: string }) =>
      ({ ...quote(body.amountMinor, body.currency), provider: body.provider, paymentMethod: body.paymentMethod }),
    )
    createRechargeOrder.mockReset()
    getRechargeOrder.mockReset()
    completeRechargeOrder.mockReset()
    listRechargeOrders.mockResolvedValue({ page: 1, pageSize: 50, total: 0, items: [] })
    fetchMeWithRoleHealing.mockResolvedValue({
      id: 1,
      email: 'user@test.local',
      role: 'user',
      status: 'active',
      points: 1500,
      merchant: null,
    })
    submitFormPost.mockReset()
    goToRedirect.mockReset()
    confirmAdminSandboxOrder.mockReset()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('rejects CNY 0.01 and 0.10, and submits 1.00 when the server min is ¥1.00', async () => {
    const user = userEvent.setup()
    renderAt('/recharge')
    await readyCheckout()
    const input = screen.getByTestId('recharge-amount-custom')

    await user.clear(input)
    await user.type(input, '0.01')
    expect(await screen.findByTestId('recharge-amount-error')).toHaveTextContent('最低金额')
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()

    await user.clear(input)
    await user.type(input, '0.10')
    expect(await screen.findByTestId('recharge-amount-error')).toHaveTextContent('最低金额')
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()

    await user.clear(input)
    await user.type(input, '1.00')
    await waitFor(() => expect(createRechargeQuote).toHaveBeenCalledWith(expect.objectContaining({
      currency: 'CNY',
      amountMinor: '100',
      amountSource: 'custom',
    })))
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).not.toBeDisabled())
  })

  it('applies the same custom-amount rules to USD on a narrow and wide layout', async () => {
    const user = userEvent.setup()
    renderAt('/recharge')
    await readyCheckout()
    await user.click(screen.getByRole('button', { name: 'USD' }))
    const input = screen.getByTestId('recharge-amount-custom')
    expect(input.className).toMatch(/w-full/)
    expect(input.className).toMatch(/min-w-0/)

    await user.type(input, '0.01')
    expect(await screen.findByTestId('recharge-amount-error')).toHaveTextContent('最低金额')
    await user.clear(input)
    await user.type(input, '0.10')
    expect(await screen.findByTestId('recharge-amount-error')).toHaveTextContent('最低金额')
    await user.clear(input)
    await user.type(input, '1.00')
    await waitFor(() => expect(createRechargeQuote).toHaveBeenCalledWith(expect.objectContaining({
      currency: 'USD',
      amountMinor: '100',
    })))
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).not.toBeDisabled())
  })

  it('shows quote loading, expired, and changed states', async () => {
    const user = userEvent.setup()
    let finishQuote: ((value: RechargeQuote) => void) | undefined
    createRechargeQuote.mockImplementation(
      () => new Promise<RechargeQuote>((resolve) => {
        finishQuote = resolve
      }),
    )
    renderAt('/recharge')
    await readyCheckout()
    await user.type(screen.getByTestId('recharge-amount-custom'), '1.00')
    expect(await screen.findByText('正在报价…')).toBeInTheDocument()
    await waitFor(() => expect(createRechargeQuote).toHaveBeenCalled())
    finishQuote?.(quote('100', 'CNY'))
    await waitFor(() => expect(screen.queryByText('正在报价…')).not.toBeInTheDocument())

    createRechargeQuote.mockResolvedValue({
      ...quote('100', 'CNY'),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    })
    await user.clear(screen.getByTestId('recharge-amount-custom'))
    await user.type(screen.getByTestId('recharge-amount-custom'), '10.00')
    expect(await screen.findByTestId('recharge-quote-expired')).toHaveTextContent('报价已过期')

    createRechargeQuote.mockResolvedValue({ ...quote('1000', 'CNY'), quoteId: 'quote-refreshed' })
    await user.click(screen.getByRole('button', { name: '重新报价' }))
    expect(screen.getByTestId('recharge-amount-custom')).toHaveValue('10.00')
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).not.toBeDisabled())
    expect(createRechargeOrder).not.toHaveBeenCalled()
    createRechargeOrder.mockRejectedValue(apiError('RECHARGE_QUOTE_CHANGED', '报价已变化'))
    await user.click(screen.getByTestId('recharge-pay'))
    expect(await screen.findByTestId('recharge-quote-changed')).toBeInTheDocument()
  })

  it('shows Stripe minimum rejection and does not reuse the consumed quote', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: string) =>
      configFor(currency as 'CNY' | 'USD', {
        providers: [{ provider: 'stripe', paymentMethods: [method('wechat_pay')] }],
      }),
    )
    createRechargeOrder.mockRejectedValue(apiError(
      'RECHARGE_AMOUNT_BELOW_MINIMUM', '金额低于 Stripe 当前最低收款额，请提高充值金额', 400,
    ))
    renderAt('/recharge')
    await readyCheckout()
    await user.type(screen.getByTestId('recharge-amount-custom'), '1')
    const pay = screen.getByTestId('recharge-pay')
    await waitFor(() => expect(pay).toBeEnabled())
    await user.click(pay)
    expect(await screen.findByText(/低于 Stripe 当前最低收款额/)).toBeInTheDocument()
    expect(pay).toBeDisabled()
    expect(screen.queryByTestId('recharge-quote-expired')).not.toBeInTheDocument()
    expect(createRechargeOrder).toHaveBeenCalledTimes(1)
  })

  it('uses the same idempotency key when retrying an uncertain order creation', async () => {
    const user = userEvent.setup()
    createRechargeOrder.mockRejectedValue(apiError('PAYMENT_STATE_UNKNOWN', '支付状态待确认', 503))
    renderAt('/recharge')
    await readyCheckout()
    await user.click(screen.getByTestId('recharge-suggested-1000'))
    const pay = screen.getByTestId('recharge-pay')
    await waitFor(() => expect(pay).toBeEnabled())
    await user.click(pay)
    await waitFor(() => expect(pay).toBeEnabled())
    await user.click(pay)
    expect(createRechargeOrder).toHaveBeenCalledTimes(2)
    expect(createRechargeOrder.mock.calls[1]).toEqual(createRechargeOrder.mock.calls[0])
  })

  it('keeps administrator sandbox payments in the direct CNY checkout', async () => {
    getRechargeConfig.mockImplementation(async (currency: string) => {
      if (currency !== 'CNY') throw apiError('RECHARGE_CURRENCY_DISABLED')
      return configFor('CNY', { mode: 'admin_sandbox', sandboxBalance: 0 })
    })
    renderAt('/recharge')
    expect(await screen.findByTestId('recharge-checkout')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-admin-sandbox-banner')).toHaveTextContent('不会产生真实扣款')
    expect(screen.getByRole('button', { name: '模拟支付 · 银行卡' })).toBeInTheDocument()
    expect(getRechargeConfig).toHaveBeenCalledTimes(1)
  })

  it('confirms an administrator sandbox order directly through the MFA-protected endpoint', async () => {
    const user = userEvent.setup()
    const pending = order('pending_payment', {
      provider: 'simulator',
      paymentMethod: 'card',
      adminSandbox: true,
    })
    getRechargeOrder
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(order('credited', { ...pending, status: 'credited', creditedAt: new Date().toISOString() }))
    confirmAdminSandboxOrder.mockResolvedValue({
      orderId: ORDER_ID,
      observationId: 'observation-1',
      result: 'credited',
      sandboxBalance: 1000,
    })
    renderAt(`/recharge?order=${ORDER_ID}&success=1`)
    expect(await screen.findByTestId('recharge-admin-sandbox-pending')).toHaveTextContent('不会产生真实扣款')
    expect(completeRechargeOrder).not.toHaveBeenCalled()
    expect(screen.queryByTestId('recharge-confirming')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('recharge-admin-sandbox-confirm'))
    await waitFor(() => expect(confirmAdminSandboxOrder).toHaveBeenCalledWith(ORDER_ID))
    expect(await screen.findByTestId('recharge-admin-sandbox-credited')).toHaveTextContent('独立沙箱余额')
    expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('已到账')
  })

  it('keeps a redirect return in 确认中 until the local order is credited', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    completeRechargeOrder.mockResolvedValue(order('pending_payment'))
    renderAt(`/recharge?order=${ORDER_ID}&success=1`)
    expect(await screen.findByTestId('recharge-result-status')).toHaveTextContent('确认中')
    expect(screen.queryByTestId('recharge-credited-hero')).not.toBeInTheDocument()
    expect(screen.queryByText('已到账')).not.toBeInTheDocument()
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalled())

    getRechargeOrder.mockResolvedValue(order('credited'))
    await waitFor(() => expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('已到账'), { timeout: 4000 })
    expect(screen.getByTestId('recharge-credited-hero')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-recharge-success')).toHaveAttribute('width', '72')
    await waitFor(() => expect(fetchMeWithRoleHealing).toHaveBeenCalled())
  })

  it('calls complete after PayPal approval return but does not treat the URL as payment evidence', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment', { provider: 'paypal', paymentMethod: 'redirect' }))
    completeRechargeOrder.mockResolvedValue(order('pending_payment', { provider: 'paypal' }))
    renderAt(`/recharge?order=${ORDER_ID}&success=true&PayerID=PAYER123&token=EC-1`)
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledWith(ORDER_ID, expect.any(String)))
    expect(await screen.findByTestId('recharge-result-status')).toHaveTextContent('确认中')
    expect(screen.queryByText('已到账')).not.toBeInTheDocument()
  })

  it('retries complete after a transient failure with the same Idempotency-Key', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    completeRechargeOrder
      .mockRejectedValueOnce(apiError('PAYMENT_STATE_UNKNOWN', 'temporarily unknown', 409))
      .mockResolvedValueOnce(order('pending_payment'))
    renderAt(`/recharge?order=${ORDER_ID}&success=1`)
    expect(await screen.findByTestId('recharge-result-status')).toHaveTextContent('确认中')
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledTimes(1))
    const firstKey = completeRechargeOrder.mock.calls[0][1]
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(completeRechargeOrder.mock.calls[1][0]).toBe(ORDER_ID)
    expect(completeRechargeOrder.mock.calls[1][1]).toBe(firstKey)
    expect(screen.queryByText('已到账')).not.toBeInTheDocument()
  })

  it('keeps the recovered order addressable after the first successful lookup and reload', async () => {
    rememberPendingOrder(ORDER_ID)
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    const router = createMemoryRouter([{ path: '/recharge', element: <RechargePage /> }], {
      initialEntries: ['/recharge?success=false'],
    })
    const view = render(<RouterProvider router={router} />)
    await screen.findByTestId('recharge-result')
    const url = router.state.location.pathname + router.state.location.search
    view.unmount()
    renderAt(url)
    await screen.findByTestId('recharge-result')
    expect(getRechargeOrder).toHaveBeenCalledTimes(2)
    expect(completeRechargeOrder).not.toHaveBeenCalled()
    expect(createRechargeOrder).not.toHaveBeenCalled()
  })

  it.each(['/recharge?success=true', '/recharge?order=invalid&success=true'])(
    'opens history when a payment return has no usable order reference (%s)', async path => {
      if (path.includes('invalid')) rememberPendingOrder(ORDER_ID)
      renderAt(path)
      await screen.findByTestId('recharge-history')
      expect(getRechargeOrder).not.toHaveBeenCalled()
      expect(getRechargeConfig).not.toHaveBeenCalled()
      expect(createRechargeOrder).not.toHaveBeenCalled()
    },
  )

  it('queries an explicit order and completes with a stable key when storage is unavailable', async () => {
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      getRechargeOrder.mockResolvedValue(order('pending_payment'))
      completeRechargeOrder.mockRejectedValue(new Error('offline'))
      renderAt('/recharge?success=1&order=' + ORDER_ID)
      await screen.findByTestId('recharge-result')
      await userEvent.click(screen.getByRole('button', { name: '查询原订单' }))
      await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledTimes(2))
      expect(completeRechargeOrder.mock.calls[0]).toEqual(completeRechargeOrder.mock.calls[1])
    } finally {
      storage.mockRestore()
    }
  })

  it('keeps stale payment actions hidden until a retry actually succeeds', async () => {
    getRechargeOrder.mockResolvedValueOnce(order('pending_payment', {
      provider: 'stripe', action: { type: 'redirect', url: 'https://checkout.stripe.com/c/pay/test' },
    })).mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise(() => {}))
    renderAt('/recharge?order=' + ORDER_ID)
    await screen.findByRole('button', { name: '继续 Stripe 付款' })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await userEvent.click(await screen.findByRole('button', { name: '重新查询' }))
    expect(screen.queryByRole('button', { name: '继续 Stripe 付款' })).toBeNull()
  })

  it('does not restore expired legacy links after the server purges a navigation hint', async () => {
    getRechargeOrder.mockResolvedValue(order('credited', { createdAt: new Date(Date.now() - 86_401_000).toISOString() }))
    renderAt('/recharge?order=' + ORDER_ID + '&returnTo=%2Fproduct%2F42')
    await screen.findByTestId('recharge-result')
    expect(screen.queryByRole('button', { name: '返回商品继续兑换' })).toBeNull()
  })

  it('resumes complete from a stored pending order when the return URL omits order', async () => {
    sessionStorage.setItem('monexus:recharge:pendingOrderId', ORDER_ID)
    getRechargeOrder.mockResolvedValue(order('pending_payment'))
    completeRechargeOrder.mockResolvedValue(order('pending_payment'))
    renderAt('/recharge?token=EC-1&PayerID=PAYER123')
    expect(await screen.findByTestId('recharge-result')).toBeInTheDocument()
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledWith(ORDER_ID, expect.any(String)))
    expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('确认中')
    expect(screen.queryByTestId('recharge-checkout')).not.toBeInTheDocument()
  })

  it('shows the selected Stripe account minimum before requesting a quote', async () => {
    getRechargeConfig.mockImplementation(async (currency: string) =>
      configFor(currency as 'CNY' | 'USD', {
        providers: [{ provider: 'stripe', paymentMethods: [method('card', { minimumAmountMinor: '2000' })] }],
      }),
    )
    renderAt('/recharge')
    expect(await screen.findByText(/最低 ¥20\.00/)).toBeInTheDocument()
    expect(screen.getByTestId('recharge-suggested-1000')).toBeDisabled()
    await userEvent.type(screen.getByTestId('recharge-amount-custom'), '10.00')
    expect(screen.getByTestId('recharge-amount-error')).toHaveTextContent('低于最低金额 ¥20.00')
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
    expect(createRechargeQuote).not.toHaveBeenCalled()
  })

  it('quotes Stripe WeChat separately from Stripe card and VMQFox WeChat', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: string) =>
      configFor(currency as 'CNY' | 'USD', {
        providers: [
          { provider: 'stripe', paymentMethods: [method('card'), method('wechat_pay')] },
          { provider: 'vmqfox', paymentMethods: [method('wechat'), method('alipay')] },
        ],
      }),
    )
    renderAt('/recharge')
    await readyCheckout()
    expect(screen.getByRole('button', { name: '银行卡' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '微信支付', exact: true })).toBeInTheDocument()
    await user.click(screen.getByTestId('recharge-suggested-1000'))
    await waitFor(() => expect(createRechargeQuote).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'vmqfox', paymentMethod: 'wechat', amountMinor: '1000' }),
    ))
    await user.click(screen.getByText('更多支付选项'))
    await user.click(screen.getByRole('button', { name: /Stripe · 微信支付/ }))
    await waitFor(() => expect(createRechargeQuote).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'stripe', paymentMethod: 'wechat_pay', amountMinor: '1000' }),
    ))
    const amount = screen.getByTestId('recharge-amount-custom')
    await user.clear(amount)
    await user.type(amount, '20')
    await waitFor(() => expect(createRechargeQuote).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'stripe', paymentMethod: 'wechat_pay', amountMinor: '2000' }),
    ))
  })

  it('routes a full amount to Stripe WeChat during maintenance and requests explicit confirmation after a top-up', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      effectiveMinAmountMinor: '5000',
      vmqfoxMaintenance: { active: true, endsAt: null },
      providers: [{ provider: 'stripe', paymentMethods: [method('card', { minimumAmountMinor: '5000' }), method('wechat_pay', { minimumAmountMinor: '5000' })] }],
    }))
    renderAt('/recharge')
    await readyCheckout()
    const input = screen.getByTestId('recharge-amount-custom')
    await user.type(input, '5')
    expect(screen.getByTestId('recharge-maintenance')).toBeVisible()
    await user.click(screen.getByRole('button', { name: /调整至 ¥50.00，改用 Stripe/ }))
    expect(input).toHaveValue('50.00')
    expect(createRechargeOrder).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).toBeEnabled())
  })

  it('does not suggest a higher card top-up once Stripe WeChat can use the current amount', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      vmqfoxMaintenance: { active: true, endsAt: null },
      providers: [{ provider: 'stripe', paymentMethods: [
        method('wechat_pay', { minimumAmountMinor: '5000' }), method('card', { minimumAmountMinor: '10000' }),
      ] }],
    }))
    renderAt('/recharge')
    await readyCheckout()
    await user.type(screen.getByTestId('recharge-amount-custom'), '50')
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).toBeEnabled())
    expect(createRechargeQuote).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'stripe', paymentMethod: 'wechat_pay', amountMinor: '5000' }))
    expect(screen.queryByRole('button', { name: /调整至/ })).not.toBeInTheDocument()
  })

  it('does not request a quote in a gap between eligible payment ranges', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      providers: [
        { provider: 'vmqfox', paymentMethods: [method('wechat', { maximumAmountMinor: '2000' })] },
        { provider: 'stripe', paymentMethods: [method('wechat_pay', { minimumAmountMinor: '5000' })] },
      ],
    }))
    renderAt('/recharge')
    await readyCheckout()
    await user.type(screen.getByTestId('recharge-amount-custom'), '30')
    expect(screen.getByText(/当前金额没有可用的付款路径/)).toBeVisible()
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
    expect(createRechargeQuote).not.toHaveBeenCalled()
  })

  it.each(['dailyRemainingMinor', 'monthlyRemainingMinor'] as const)('hides maintenance top-up limited by %s', async limit => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      [limit]: '4900', vmqfoxMaintenance: { active: true, endsAt: null },
      providers: [{ provider: 'stripe', paymentMethods: [method('wechat_pay', { minimumAmountMinor: '5000' })] }],
    }))
    renderAt('/recharge')
    await readyCheckout()
    await user.type(screen.getByTestId('recharge-amount-custom'), '5')
    expect(screen.getByTestId('recharge-maintenance')).toBeVisible()
    expect(screen.queryByRole('button', { name: /调整至/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
  })

  it('ignores the previous quote when responses arrive out of order', async () => {
    const user = userEvent.setup()
    let finishOld!: (value: RechargeQuote) => void
    createRechargeQuote.mockImplementationOnce(() => new Promise<RechargeQuote>(resolve => { finishOld = resolve }))
    renderAt('/recharge')
    await readyCheckout()
    await user.click(screen.getByTestId('recharge-suggested-1000'))
    await waitFor(() => expect(createRechargeQuote).toHaveBeenCalledTimes(1))
    const amount = screen.getByTestId('recharge-amount-custom')
    await user.clear(amount)
    await user.type(amount, '20')
    const quoteStatus = within(screen.getByTestId('recharge-quote-status'))
    expect(await quoteStatus.findByText('¥20.00')).toBeVisible()
    await act(async () => { finishOld(quote('1000', 'CNY')) })
    expect(quoteStatus.getByText('¥20.00')).toBeVisible()
    expect(quoteStatus.queryByText('¥10.00')).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-pay')).toBeEnabled()
  })

  it('shows maintenance instead of the general empty state when VMQ was the only path', async () => {
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      providers: [], effectiveMinAmountMinor: null, vmqfoxMaintenance: { active: true, endsAt: null },
    }))
    renderAt('/recharge')
    await readyCheckout()
    expect(screen.getByTestId('recharge-maintenance')).toBeVisible()
    expect(screen.queryByTestId('recharge-no-provider')).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
  })

  it('offers a fresh small-amount retry after an offline rejection', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      providers: [
        { provider: 'vmqfox', paymentMethods: [method('wechat')] },
        { provider: 'stripe', paymentMethods: [method('wechat_pay', { minimumAmountMinor: '5000' })] },
      ],
    }))
    createRechargeQuote.mockImplementation(async body => ({
      ...quote(body.amountMinor, body.currency), provider: body.provider, paymentMethod: body.paymentMethod,
      quoteId: `quote-${createRechargeQuote.mock.calls.length}`,
    }))
    const failure = apiError('PAYMENT_PROVIDER_UNAVAILABLE')
    Object.assign(failure.response.data.error, { details: [
      { field: 'reason', message: 'monitor_offline' }, { field: 'orderId', message: ORDER_ID },
    ] })
    createRechargeOrder.mockRejectedValue(failure)
    renderAt('/recharge')
    await readyCheckout()
    const input = screen.getByTestId('recharge-amount-custom')
    await user.type(input, '5')
    const pay = screen.getByTestId('recharge-pay')
    await waitFor(() => expect(pay).toBeEnabled())
    await user.click(pay)
    expect(input).toHaveValue('5')
    expect(screen.getByRole('button', { name: /调整至 ¥50.00/ })).toBeVisible()
    await user.click(await screen.findByRole('button', { name: '重新发起' }))
    await waitFor(() => expect(pay).toBeEnabled())
    await user.click(pay)
    expect(createRechargeOrder.mock.calls[1][0]).not.toBe(createRechargeOrder.mock.calls[0][0])
    expect(createRechargeOrder.mock.calls[1][1]).not.toBe(createRechargeOrder.mock.calls[0][1])
  })

  it('refreshes a disabled path once and keeps the selected brand when no same-brand option remains', async () => {
    const user = userEvent.setup()
    const stripe = { provider: 'stripe', paymentMethods: [method('card')] }
    const vmq = { provider: 'vmqfox', paymentMethods: [method('wechat')] }
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, { providers: [vmq, stripe] }))
    const failed = apiError('PAYMENT_PROVIDER_UNAVAILABLE')
    Object.assign(failed.response.data.error, { details: [{ field: 'reason', message: 'provider_disabled' }] })
    createRechargeQuote.mockRejectedValueOnce(failed)
    renderAt('/recharge')
    await readyCheckout()
    await user.click(screen.getByRole('button', { name: '微信支付', exact: true }))
    await user.type(screen.getByTestId('recharge-amount-custom'), '50')
    await waitFor(() => expect(getRechargeConfig.mock.calls.filter(([currency]) => currency === 'CNY')).toHaveLength(2))
    expect(createRechargeQuote).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '银行卡', exact: true }))
    await waitFor(() => expect(createRechargeQuote).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'stripe', paymentMethod: 'card' })))
  })

  it('opens a bound Stripe quote from an eligible payment result and preserves its return target', async () => {
    const user = userEvent.setup()
    getRechargeConfig.mockImplementation(async (currency: 'CNY' | 'USD') => configFor(currency, {
      providers: [{ provider: 'stripe', paymentMethods: [method('wechat_pay')] }],
    }))
    getRechargeOrder.mockResolvedValue(order('failed', {
      provider: 'vmqfox', paymentMethod: 'wechat', totalPoints: '501',
      stripeSwitch: { eligible: true, paymentMethod: 'wechat_pay', successorOrderId: null },
    }))
    renderAt(`/recharge?order=${ORDER_ID}&returnTo=%2Fproduct%2F42`)
    await user.click(await screen.findByRole('button', { name: '改用 Stripe' }))
    await waitFor(() => expect(createRechargeQuote).toHaveBeenCalledWith(expect.objectContaining({
      switchFromOrderId: ORDER_ID, provider: 'stripe', paymentMethod: 'wechat_pay',
    })))
    expect(await screen.findByText('获得积分已变化，请核对新报价后确认。')).toBeVisible()
    expect(createRechargeOrder).not.toHaveBeenCalled()
  })

  it('lets a buyer return to an unpaid Stripe Checkout Session', async () => {
    const user = userEvent.setup()
    const url = 'https://checkout.stripe.com/c/pay/cs_test_return'
    sessionStorage.setItem('monexus:recharge:pendingOrderId', ORDER_ID)
    getRechargeOrder.mockResolvedValue(order('pending_payment', {
      provider: 'stripe',
      paymentMethod: 'card',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      action: { type: 'redirect', url },
    }))
    renderAt(`/recharge?order=${ORDER_ID}`)
    await user.click(await screen.findByRole('button', { name: '继续 Stripe 付款' }))
    expect(goToRedirect).toHaveBeenCalledWith(url)
    expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('等待支付')
    expect(completeRechargeOrder).not.toHaveBeenCalled()
  })

  it('submits Alipay form_post from structured actionUrl/method/fields', async () => {
    const user = userEvent.setup()
    createRechargeOrder.mockResolvedValue(order('pending_payment', {
      provider: 'alipay',
      paymentMethod: 'form_post',
      action: {
        type: 'form_post',
        actionUrl: 'https://openapi.alipay.com/gateway.do',
        method: 'POST',
        fields: { out_trade_no: 'ord-1', sign: 'abc' },
      },
    }))
    renderAt('/recharge')
    await readyCheckout()
    await user.click(screen.getByRole('button', { name: '支付宝' }))
    await user.type(screen.getByTestId('recharge-amount-custom'), '10.00')
    await waitFor(() => expect(screen.getByTestId('recharge-pay')).not.toBeDisabled())
    await user.click(screen.getByTestId('recharge-pay'))
    await waitFor(() => expect(submitFormPost).toHaveBeenCalledWith({
      type: 'form_post',
      actionUrl: 'https://openapi.alipay.com/gateway.do',
      method: 'POST',
      fields: { out_trade_no: 'ord-1', sign: 'abc' },
    }))
    expect(goToRedirect).not.toHaveBeenCalled()
  })

  it('renders a disabled recharge state', async () => {
    getRechargeConfig.mockRejectedValue(apiError('RECHARGE_DISABLED', 'disabled', 404))
    renderAt('/recharge')
    expect(await screen.findByTestId('recharge-disabled')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-empty-wallet')).toBeInTheDocument()
  })

  it('renders no-provider, failed, and refund states', async () => {
    getRechargeConfig.mockImplementation(async (currency: string) =>
      configFor(currency as 'CNY' | 'USD', { providers: [] }),
    )
    renderAt('/recharge')
    expect(await screen.findByTestId('recharge-no-provider')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-empty-wallet')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-pay')).toBeDisabled()
    cleanup()

    getRechargeOrder.mockResolvedValue(order('failed'))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-failed')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('失败')
    cleanup()

    getRechargeOrder.mockResolvedValue(order('refund_pending'))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-refund-pending')).toBeInTheDocument()
    cleanup()

    getRechargeOrder.mockResolvedValue(order('refunded'))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-refunded')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-result-status')).toHaveTextContent('已退款')
  })

  it('shows payable recognition copy when payableAmountMinor differs', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment', {
      amountMinor: '1000',
      payableAmountMinor: '1001',
      totalPoints: '1000',
      action: { type: 'qr_code', content: 'weixin://pay', display: 'text' },
    }))
    renderAt(`/recharge?order=${ORDER_ID}`)
    const notice = await screen.findByTestId('recharge-payable-notice')
    expect(notice).toHaveTextContent('应付 ¥10.01，到账后获得 1000 积分')
    expect(notice).toHaveTextContent('基础充值金额 ¥10.00')
    expect(notice).toHaveTextContent('¥0.01 为订单识别金额，不增加积分')
    expect(screen.getByTestId('recharge-qr')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-qr-amount')).toHaveTextContent('¥10.01')
    expect(screen.queryByText('请使用对应 App 扫码完成支付')).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-confirming')).toHaveTextContent('正在同步订单状态')
    expect(completeRechargeOrder).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '退款' })).not.toBeInTheDocument()
  })

  it('shows payable recognition detail in history when amounts differ', async () => {
    listRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 50,
      total: 1,
      items: [order('credited', {
        amountMinor: '1000',
        payableAmountMinor: '1001',
        totalPoints: '1000',
      })],
    })
    renderAt('/recharge?history=1')
    const notice = await screen.findByTestId(`recharge-history-payable-${ORDER_ID}`)
    expect(notice).toHaveTextContent('应付 ¥10.01，到账后获得 1000 积分')
    expect(notice).toHaveTextContent('基础充值金额 ¥10.00')
    expect(notice).toHaveTextContent('¥0.01 为订单识别金额，不增加积分')
  })

  it('does not show extra payable copy when amounts match', async () => {
    getRechargeOrder.mockResolvedValue(order('credited'))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-result')).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-payable-notice')).not.toBeInTheDocument()
    expect(screen.queryByText(/订单识别金额/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退款' })).not.toBeInTheDocument()
  })

  it('labels VMQFox WeChat and Alipay as payment brands for buyers', async () => {
    getRechargeConfig.mockImplementation(async (currency: string) =>
      configFor(currency as 'CNY' | 'USD', {
        providers: [
          {
            provider: 'vmqfox',
            paymentMethods: [method('wechat'), method('alipay')],
          },
        ],
      }),
    )
    renderAt('/recharge')
    await readyCheckout()
    expect(screen.getByRole('button', { name: '微信支付', exact: true })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '支付宝' })).toBeInTheDocument()
    expect(screen.queryByText(/VMQFox/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/\bwechat\b/i)).not.toBeInTheDocument()
  })

  it('renders a WeChat branded QR and hides it after expiry without channel chrome', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment', {
      provider: 'vmqfox',
      paymentMethod: 'wechat',
      amountMinor: '1000',
      payableAmountMinor: '1001',
      action: {
        type: 'qr_code',
        content: 'wxp://pay/example-token',
        display: 'text',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-qr')).toBeInTheDocument()
    expect(screen.getByTestId('recharge-qr-amount')).toHaveTextContent('¥10.01')
    expect(screen.getByRole('img', { name: '微信支付二维码' })).toBeInTheDocument()
    expect(screen.getByText('微信支付')).toBeInTheDocument()
    expect(screen.queryByText('VMQFox')).not.toBeInTheDocument()
    expect(screen.queryByText('请使用对应 App 扫码完成支付')).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-confirming')).toBeInTheDocument()
    cleanup()

    getRechargeOrder.mockResolvedValue(order('pending_payment', {
      provider: 'vmqfox',
      paymentMethod: 'wechat',
      action: {
        type: 'qr_code',
        content: 'wxp://pay/example-token',
        display: 'text',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
    }))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-result')).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-qr')).not.toBeInTheDocument()
  })

  it('renders an Alipay QR with the official circular center mark and labels history without VMQFox', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment', {
      provider: 'vmqfox',
      paymentMethod: 'alipay',
      payableAmountMinor: '1001',
      action: {
        type: 'qr_code',
        content: 'https://qr.alipay.com/fkx0123456789abcdef',
        display: 'text',
      },
    }))
    const { container } = renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByRole('img', { name: '支付宝支付二维码' })).toBeInTheDocument()
    expect(container.querySelector('[data-testid="recharge-qr"] image')).toBeTruthy()
    expect(container.querySelector('[data-testid="recharge-qr"] image')?.getAttribute('href') ?? '').toMatch(/alipay-logo-circular/)
    cleanup()

    listRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 50,
      total: 2,
      items: [
        order('credited', { provider: 'vmqfox', paymentMethod: 'wechat' }),
        order('credited', { orderId: '22222222-2222-4222-8222-222222222222', provider: 'vmqfox', paymentMethod: 'alipay' }),
      ],
    })
    renderAt('/recharge?history=1')
    expect(await screen.findByTestId('recharge-history')).toBeInTheDocument()
    expect(screen.getByText('微信支付')).toBeInTheDocument()
    expect(screen.getByText('支付宝支付')).toBeInTheDocument()
    expect(screen.queryByText(/VMQFox/i)).not.toBeInTheDocument()
  })

  it('does not clip suggested amount buttons', async () => {
    renderAt('/recharge')
    await readyCheckout()
    const button = screen.getByTestId('recharge-suggested-100000')
    expect(button).toHaveTextContent('¥1,000.00')
    expect(button.className).toMatch(/whitespace-nowrap/)
    expect(button.className).toMatch(/overflow-visible/)
    expect(button.className).not.toMatch(/truncate/)
    expect(button.className).toMatch(/min-w-0/)
  })

  it('shows retryable ErrorState on 500 and only shows 订单不存在 on genuine 404 in RechargeResult', async () => {
    getRechargeOrder
      .mockRejectedValueOnce(apiError('INTERNAL_ERROR', '支付查询暂时不可用', 500))
      .mockResolvedValueOnce(order('credited'))

    const view = renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-result-error')).toBeInTheDocument()
    expect(screen.getByText('查询支付结果失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看充值记录' })).toBeEnabled()
    expect(screen.queryByText('订单不存在')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '重新查询' }))
    expect(await screen.findByTestId('recharge-result')).toBeInTheDocument()
    view.unmount()

    getRechargeOrder.mockRejectedValueOnce(apiError('NOT_FOUND', '找不到该充值订单', 404))
    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-result-not-found')).toBeInTheDocument()
    expect(screen.getByText('订单不存在')).toBeInTheDocument()
  })

  it('clears the stale pending order and opens own history, not a new quote, after 404', async () => {
    rememberPendingOrder(ORDER_ID)
    getRechargeOrder.mockRejectedValueOnce(apiError('NOT_FOUND', '找不到该充值订单', 404))

    renderAt('/recharge')
    expect(await screen.findByTestId('recharge-result-not-found')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '查看充值记录' }))

    expect(await screen.findByTestId('recharge-history')).toBeInTheDocument()
    expect(createRechargeOrder).not.toHaveBeenCalled()
  })

  it('resumes PayPal completion from router state resumeRechargeOrderId and retries with the same Idempotency-Key', async () => {
    getRechargeOrder.mockResolvedValue(order('pending_payment', { provider: 'paypal', paymentMethod: 'redirect' }))
    completeRechargeOrder
      .mockRejectedValueOnce(apiError('UPSTREAM_TIMEOUT', '暂时超时', 503))
      .mockResolvedValueOnce(order('credited', { provider: 'paypal', paymentMethod: 'redirect' }))

    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/recharge', search: `?order=${ORDER_ID}`, state: { resumeRechargeOrderId: ORDER_ID } }]}
      >
        <Routes>
          <Route path="/recharge" element={<RechargePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledTimes(1))
    const firstKey = completeRechargeOrder.mock.calls[0][1]
    expect(firstKey).toBeTruthy()
    await waitFor(() => expect(completeRechargeOrder).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(completeRechargeOrder.mock.calls[1][1]).toBe(firstKey)
    expect(await screen.findByText('已到账')).toBeInTheDocument()
  })

  it('keeps last confirmed snapshot and offers in-place retry when a subsequent poll returns 404', async () => {
    getRechargeOrder
      .mockResolvedValueOnce(order('pending_payment'))
      .mockRejectedValueOnce(apiError('NOT_FOUND', '订单已不可访问', 404))
      .mockResolvedValueOnce(order('credited'))

    renderAt(`/recharge?order=${ORDER_ID}`)
    expect(await screen.findByTestId('recharge-result')).toBeInTheDocument()

    // Wait for the next poll (~2s) to hit 404
    expect(await screen.findByTestId('recharge-refresh-error', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-confirming')).not.toBeInTheDocument()
    expect(screen.getByTestId('recharge-result')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '重新查询' }))
    expect(await screen.findByText('已到账')).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-refresh-error')).not.toBeInTheDocument()
  })

  it('shows retryable ErrorState when RechargeCheckout config fails and recovers on retry', async () => {
    let fail = true
    getRechargeConfig.mockImplementation(async (currency: string) => {
      if (fail) throw apiError('INTERNAL_ERROR', '配置暂时不可用', 500)
      return configFor(currency === 'USD' ? 'USD' : 'CNY')
    })

    renderAt('/recharge')
    expect(await screen.findByTestId('recharge-boot-error')).toBeInTheDocument()

    fail = false
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('recharge-checkout')).toBeInTheDocument()
  })

  it('shows the wallet illustration when recharge history is empty', async () => {
    listRechargeOrders.mockResolvedValueOnce({ items: [], total: 0 })

    renderAt('/recharge?history=1')
    expect(await screen.findByText('还没有充值记录')).toBeInTheDocument()
    expect(screen.getByTestId('ui-spot-icon-empty-wallet')).toBeInTheDocument()
  })

  it('shows retryable ErrorState instead of empty state when RechargeHistory fails', async () => {
    listRechargeOrders
      .mockRejectedValueOnce(apiError('INTERNAL_ERROR', '历史接口异常', 500))
      .mockResolvedValueOnce({ items: [order('credited')], total: 1 })

    renderAt('/recharge?history=1')
    expect(await screen.findByTestId('recharge-history-error')).toBeInTheDocument()
    expect(screen.queryByText('还没有充值记录')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('已到账')).toBeInTheDocument()
    expect(screen.queryByTestId('recharge-history-error')).not.toBeInTheDocument()
  })
})
