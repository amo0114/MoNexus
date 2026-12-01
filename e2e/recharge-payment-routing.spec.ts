import { randomBytes } from 'node:crypto'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

type Login = { user: object; accessToken: string; isLoggedIn: boolean }
type Server = { port: number; admin: Login; buyer: Login }

async function signIn(page: Page, state: Login, apiPort: number, baseURL: string) {
  const origin = new URL(baseURL).origin
  await page.route(url => url.origin === origin && url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url())
    url.protocol = 'http:'
    url.host = `127.0.0.1:${apiPort}`
    await route.fulfill({ response: await route.fetch({ url: url.toString() }) })
  })
  await page.addInitScript(auth => {
    localStorage.setItem('monexus-auth', JSON.stringify({ state: auth, version: 0 }))
  }, state)
}

test('VMQFox maintenance routes a full WeChat recharge to Stripe Checkout', async ({ page, browser, baseURL }) => {
  test.setTimeout(60_000)
  page.setDefaultTimeout(12_000)
  if (!baseURL) throw new Error('Recharge routing requires the Playwright frontend URL')
  const child = fork(fileURLToPath(new URL('../server/src/__tests__/rechargeRoutingE2eFixture.ts', import.meta.url)), {
    cwd: fileURLToPath(new URL('../server', import.meta.url)),
    execArgv: ['--import', new URL('../server/node_modules/tsx/dist/loader.mjs', import.meta.url).href],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      FRONTEND_ORIGIN: baseURL,
      JWT_SECRET: randomBytes(32).toString('hex'),
      MFA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      COOKIE_SECURE: 'false',
      REDIS_ENABLED: 'false',
      API_RATE_LIMIT_MAX: '3000',
      RECHARGE_MODE: 'disabled',
    },
  })
  const buyerContext = await browser.newContext({ baseURL })
  try {
    const fixture = await new Promise<Server>((resolve, reject) => {
      child.once('message', message => resolve(message as Server))
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Recharge routing fixture exited with code ${code}`)))
    })
    await signIn(page, fixture.admin, fixture.port, baseURL)
    const buyerPage = await buyerContext.newPage()
    buyerPage.setDefaultTimeout(12_000)
    await signIn(buyerPage, fixture.buyer, fixture.port, baseURL)

    await buyerPage.goto('/recharge')
    await buyerPage.getByTestId('recharge-amount-custom').fill('50')
    await expect(buyerPage.getByText('在本页扫码')).toBeVisible()

    await page.goto('/admin')
    await page.getByRole('button', { name: '系统配置' }).click()
    await page.getByRole('tab', { name: '高级运维' }).click()
    await page.getByLabel('支付渠道').selectOption('vmqfox')
    await page.getByRole('button', { name: '开启小额通道维护' }).click()
    await expect(page.getByText('维护中，等待手动结束')).toBeVisible()

    await buyerPage.reload()
    await buyerPage.route('https://checkout.stripe.com/c/pay/monexus-routing-fixture', route =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Stripe Checkout fixture</h1>' }))
    await buyerPage.getByTestId('recharge-amount-custom').fill('50')
    await expect(buyerPage.getByText('小额扫码支付维护中')).toBeVisible()
    await expect(buyerPage.getByRole('button', { name: '微信支付', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await buyerPage.getByTestId('recharge-pay').click()
    await expect(buyerPage.getByRole('heading', { name: 'Stripe Checkout fixture' })).toBeVisible()
  } finally {
    if (child.connected) {
      const stopped = new Promise<void>(resolve => child.once('exit', () => resolve()))
      child.send('close')
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(timeout)
    }
    await buyerContext.close().catch(() => undefined)
  }
})
