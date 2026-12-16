import { expect, test } from '@playwright/test'
import { createMockAccessToken } from './auth-fixtures'

const orderId = '12345678-1234-4234-8234-123456789abc'
const profile = {
  id: 761, email: 'audit-fixture@example.test', role: 'user', nickname: '移动验收',
  status: 'active', merchant: null, points: 100,
}
const registry = { productTypes: [], productCategories: [], orderStatuses: [], capabilities: {}, memberTiers: [] }

for (const width of [320, 390, 1280]) {
  test('uses the same recharge order after returning or reopening at ' + width + 'px', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width, height: 844 }, hasTouch: width < 768, serviceWorkers: 'block' })
    try {
      let status = 'pending_payment'
      let unexpectedWrites = 0
      let transientRead = false
      const paths = new Set<string>()
      await context.addInitScript(({ mock, token }) => {
        localStorage.setItem('monexus-auth', JSON.stringify({ state: { user: mock, accessToken: token, isLoggedIn: true }, version: 0 }))
      }, { mock: profile, token: createMockAccessToken(profile) })
      await context.route(url => url.pathname.startsWith('/api/'), route => {
        const path = new URL(route.request().url()).pathname
        if (route.request().method() !== 'GET') {
          if (path.startsWith('/api/recharge/')) unexpectedWrites++
          return route.fulfill({ status: 404, json: { error: { message: 'not required by this fixture' } } })
        }
        if (path === '/api/recharge/orders/' + orderId) {
          paths.add(path)
          if (transientRead) return route.fulfill({ status: 503, json: { error: { code: 'UPSTREAM_TIMEOUT', message: '暂不能查询' } } })
          return route.fulfill({ json: {
            orderId, status, currency: 'CNY', amountMinor: '1000', payableAmountMinor: '1000',
            basePoints: '1000', totalPoints: '1000', bonusPoints: '0',
            provider: 'stripe', paymentMethod: 'card', adminSandbox: false,
            resumeContext: { productId: 42, offerId: 7 },
            createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
          } })
        }
        if (path === '/api/auth/me') return route.fulfill({ json: { ...profile, points: status === 'credited' ? 1100 : 100 } })
        if (path === '/api/config/registry') return route.fulfill({ json: registry })
        if (path === '/api/announcements' || path === '/api/orders') return route.fulfill({ json: [] })
        if (path.includes('unread-count') || path.includes('attention-count')) return route.fulfill({ json: { count: 0 } })
        return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'fixture' } } })
      })
      const page = await context.newPage()
      await page.goto('/recharge?order=' + orderId + '&redirect_status=failed')
      await expect(page.getByTestId('recharge-result-status')).toHaveText('等待支付')
      await expect(page.getByRole('button', { name: '查询原订单' })).toBeEnabled()
      await expect(page.getByRole('button', { name: /继续充值|重新充值/ })).toHaveCount(0)
      transientRead = true
      await page.getByRole('button', { name: '查询原订单' }).click()
      await expect(page.getByTestId('recharge-refresh-error')).toContainText('暂不能查询')
      await expect(page.getByRole('button', { name: /继续充值|重新充值/ })).toHaveCount(0)

      transientRead = false
      status = 'credited'
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(page.getByTestId('recharge-result-status')).toHaveText('已到账')
      const newTab = await context.newPage()
      await newTab.goto('/recharge?order=' + orderId)
      await newTab.reload()
      await expect(newTab.getByTestId('recharge-result-status')).toHaveText('已到账')
      await newTab.getByRole('button', { name: '返回商品继续兑换' }).click()
      await expect(newTab).toHaveURL(/\/product\/42\?offerId=7$/)
      expect(paths.size).toBe(1)
      expect(unexpectedWrites).toBe(0)
    } finally {
      await context.close()
    }
  })
}
