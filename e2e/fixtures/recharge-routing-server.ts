/** Local test process. Only the provider I/O is replaced. */
async function main() {
  if (!process.send || process.env.NODE_ENV !== 'test') throw new Error('Expected the Playwright test harness')
  const db = new URL(process.env.DATABASE_URL ?? '')
  if (!['localhost', '127.0.0.1'].includes(db.hostname)
    || !decodeURIComponent(db.pathname).includes('monexus_test')) throw new Error('Expected a local disposable test database')

  const { randomUUID } = await import('node:crypto')
  const { app } = await import('../../server/src/app.js')
  const { config } = await import('../../server/src/config/index.js')
  const { prisma } = await import('../../server/src/lib/prisma.js')
  const { api, authHeader, createTestUser, loginAs } = await import('../../server/src/__tests__/helpers.js')
  const { stripeProvider } = await import('../../server/src/modules/payment/providers/stripe/index.js')
  const { vmqfoxProvider } = await import('../../server/src/modules/payment/providers/vmqfox/index.js')

  Object.assign(config.recharge, {
    mode: 'live', acceptNewOrders: true, enabledCurrencies: ['CNY'],
    enabledProviders: ['vmqfox', 'stripe'], registeredProviders: ['vmqfox', 'stripe'],
  })
  vmqfoxProvider.selectAccount = async () => ({ providerAccountKey: 'vmqfox-e2e' })
  vmqfoxProvider.getCapabilities = async () => ({
    capabilityVersion: 'fixture', capabilityDigest: 'vmqfox-e2e', supportedCurrencies: ['CNY'],
    paymentMethods: ['wechat', 'alipay'], actionTypes: ['qr_code'], minimumAmountMinor: 100n,
    maximumAmountMinor: 100_000n, supportsRefunds: false, supportsPartialRefund: false, supportsBuyerApprovalCapture: false,
    supportsDisputes: false, supportsReconciliation: false,
  })
  vmqfoxProvider.createPayment = async () => { throw new Error('VMQFox must not be called during maintenance') }
  stripeProvider.selectAccount = async () => ({ providerAccountKey: 'stripe-e2e' })
  stripeProvider.getCapabilities = async () => ({
    capabilityVersion: 'fixture', capabilityDigest: 'stripe-e2e', supportedCurrencies: ['CNY'],
    paymentMethods: ['wechat_pay'], actionTypes: ['redirect'], minimumAmountMinor: 5000n,
    maximumAmountMinor: 100_000n, supportsRefunds: true, supportsPartialRefund: false, supportsBuyerApprovalCapture: false,
    supportsDisputes: false, supportsReconciliation: false,
  })
  stripeProvider.createPayment = async input => {
    if (input.paymentMethod !== 'wechat_pay' || input.amountMinor !== 5000n) throw new Error('Unexpected Stripe route')
    const id = `cs_fixture_${input.paymentAttemptId}`
    return {
      status: 'requires_action', providerPaymentId: id, providerOrderId: id,
      requestIdempotencyKey: input.requestIdempotencyKey, amountMinor: input.amountMinor,
      action: { type: 'redirect', url: 'https://checkout.stripe.com/c/pay/monexus-routing-fixture', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    }
  }

  const activePolicy = await prisma.rechargePricePolicy.findFirst({ where: { status: 'active', currency: 'CNY', adminSandbox: false } })
  if (!activePolicy) await prisma.rechargePricePolicy.create({ data: {
    code: `fixture-recharge-routing-${randomUUID()}`, version: Date.now() % 1_000_000, currency: 'CNY',
    currencyScale: 2, pointsNumerator: 1n, pointsDenominator: 1n, status: 'active', effectiveAt: new Date(),
    minAmountMinor: 100n, maxAmountMinor: 100_000n, amountStepMinor: 100n,
    dailyLimitMinor: 100_000n, monthlyLimitMinor: 100_000n, limitTimeZone: 'Asia/Shanghai',
  } })

  const maintenance = await prisma.rechargeProviderMaintenance.findUnique({ where: { provider: 'vmqfox' } })
  if (maintenance?.enabled) throw new Error('Start the recharge fixture with maintenance disabled')

  async function session(role: 'admin' | 'user') {
    const account = await createTestUser(`routing-e2e-${randomUUID()}@test.local`, randomUUID(), role)
    const { accessToken } = await loginAs(account.user.email, account.password)
    const me = await api.get('/api/auth/me').set(authHeader(accessToken)).expect(200)
    return { user: me.body, accessToken, isLoggedIn: true }
  }
  const admin = await session('admin')
  const buyer = await session('user')
  const server = app.listen(Number(process.env.RECHARGE_E2E_API_PORT ?? '0'), '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    process.send?.({ port: address.port, admin, buyer })
  })
  let closing = false
  async function close() {
    if (closing) return
    closing = true
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    if (maintenance) await prisma.rechargeProviderMaintenance.update({
      where: { provider: 'vmqfox' }, data: { enabled: maintenance.enabled, endsAt: maintenance.endsAt },
    })
    else await prisma.rechargeProviderMaintenance.deleteMany({ where: { provider: 'vmqfox' } })
    await prisma.$disconnect()
    if (process.connected) process.disconnect?.()
  }
  process.once('disconnect', () => void close())
  process.once('SIGTERM', () => void close())
  process.on('message', message => { if (message === 'close') void close() })
}

void main().catch(error => {
  // Report startup context without configuration, credentials or session material.
  console.error('Recharge fixture startup failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
  process.disconnect?.()
})
