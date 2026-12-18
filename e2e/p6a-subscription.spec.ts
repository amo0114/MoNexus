import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs, publishMerchantProduct } from './helpers'

/**
 * P6a 订阅到期冒烟：购前「有效期 N 天」徽标 → UI 购买 → 订单详情有效期
 * 展示 → 「续费」全链路（预检 → 标准结算 → 顺延断言）。
 * 过期遮蔽/文件 403 无法在 e2e 快进时间，由 subscription-expiry vitest
 * 矩阵锁定。
 */

const STAMP = Date.now()
const PRODUCT_NAME = `E2E订阅-${STAMP}`
const OFFER_NAME = `月卡-${STAMP}`
const VALIDITY_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

const state = { productId: 0, offerId: 0, orderId: 0, expiresAt: '' }

async function tokenOf(request: APIRequestContext, account: { email: string; password: string }) {
  const login = await request.post(`${API_BASE}/api/auth/login`, { data: account })
  expect(login.ok(), await login.text()).toBeTruthy()
  return (await login.json()).accessToken as string
}

async function confirmOrder(page: Page, productId: number, renewalOfOrderId?: number): Promise<number> {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/orders' && r.request().method() === 'POST'),
    page.getByRole('button', { name: '确认支付', exact: true }).click(),
  ])
  expect(response.status()).toBe(201)
  const submitted = response.request().postDataJSON() as { productId: number; renewalOfOrderId?: number }
  expect(submitted.productId).toBe(productId)
  expect(submitted.renewalOfOrderId).toBe(renewalOfOrderId)

  const result = (await response.json()) as { orderId: number }
  expect(Number.isSafeInteger(result.orderId) && result.orderId > 0).toBe(true)
  return result.orderId
}

test.describe.serial('P6a subscription', () => {
  test('merchant publishes a 30-day subscription offer', async ({ request }) => {
    const token = await tokenOf(request, SEED_ACCOUNTS.merchant)
    // 复审 P2-2：创建 API 直接给默认规格设 validityDays——不再绕路
    // "建附加规格再下架默认规格"。
    const created = await request.post(`${API_BASE}/api/merchant/products`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: PRODUCT_NAME,
        type: '网络节点',
        price: 2,
        deliveryMode: 'instant_fixed',
        stockMode: 'unlimited',
        fixedContentType: 'text',
        fixedContent: `NODE-${STAMP}`,
        primaryOfferName: OFFER_NAME,
        validityDays: VALIDITY_DAYS,
      },
    })
    expect(created.ok(), await created.text()).toBeTruthy()
    state.productId = (await created.json()).id

    const offers = await request.get(`${API_BASE}/api/merchant/products/${state.productId}/offers`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const defaultOffer = ((await offers.json()) as { id: number; isDefault: boolean; validityDays: number | null }[])
      .find(o => o.isDefault)!
    expect(defaultOffer.validityDays).toBe(VALIDITY_DAYS)
    state.offerId = defaultOffer.id
    await publishMerchantProduct(request, token, state.productId)
  })

  test('buyer sees the validity badge and purchases; detail shows the expiry line', async ({ page, request }) => {
    await loginAs(page, SEED_ACCOUNTS.user)
    await page.goto(`/product/${state.productId}`)

    await expect(page.getByTestId('validity-days-preview')).toContainText(`有效期 ${VALIDITY_DAYS} 天`, { timeout: 10_000 })

    await page.getByRole('button', { name: '立即兑换' }).click()
    await expect(page.getByTestId('preview-validity-days')).toContainText(`有效期 ${VALIDITY_DAYS} 天`, { timeout: 10_000 })
    // 商品说明也包含「兑换成功」，不能拿页面文案作为交易已提交的信号。
    const success = page.getByRole('dialog', { name: '兑换成功', exact: true })
    await expect(success).toHaveCount(0)
    state.orderId = await confirmOrder(page, state.productId)
    await expect(success).toBeVisible({ timeout: 10_000 })

    // 用本次真实创建响应的 ID 查原单，不从最近订单列表猜。
    const buyerToken = await tokenOf(request, SEED_ACCOUNTS.user)
    const detail = await request.get(`${API_BASE}/api/orders/${state.orderId}`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    })
    expect(detail.status()).toBe(200)
    const delivery = (await detail.json()).delivery as { expiresAt: string; expired: boolean }
    expect(delivery.expired).toBe(false)
    expect(Date.parse(delivery.expiresAt)).toBeGreaterThan(0)
    state.expiresAt = delivery.expiresAt

    // 订单详情：有效期行 + 续费按钮。
    await page.goto('/profile')
    const orderCard = page.getByTestId(`profile-order-card-${state.orderId}`)
    await expect(orderCard.getByRole('heading', { name: PRODUCT_NAME, exact: true })).toBeVisible()
    await orderCard.getByRole('button', { name: '查看发货内容' }).click()
    await expect(page.getByText('订阅有效期至')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('order-renew-button')).toBeVisible()
  })

  test('renewal creates a linked order and extends expiry from the old deadline', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, SEED_ACCOUNTS.user)
    await page.goto('/profile')
    const orderCard = page.getByTestId(`profile-order-card-${state.orderId}`)
    await expect(orderCard.getByRole('heading', { name: PRODUCT_NAME, exact: true })).toBeVisible()
    await orderCard.getByRole('button', { name: '查看发货内容' }).click()

    await page.getByTestId('order-renew-button').click()
    await expect(page.getByTestId('preview-validity-days')).toContainText(`有效期 ${VALIDITY_DAYS} 天`, { timeout: 10_000 })
    // 续费结算前明示当前到期（P6a + 续费反馈）
    await expect(page.getByTestId('renew-current-expiry')).toBeVisible({ timeout: 10_000 })
    const renewalId = await confirmOrder(page, state.productId, state.orderId)
    expect(renewalId).not.toBe(state.orderId)
    // Mobile confirmation closes before the accepted order becomes actionable.
    await expect(page.getByTestId('order-success-island')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('续费订单已交付', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // 顺延断言：新单 renewalOfOrderId 指向原单，expiresAt = 原到期 + 30 天。
    const buyerToken = await tokenOf(request, SEED_ACCOUNTS.user)
    await page.getByTestId('order-success-island').click()
    await expect(page).toHaveURL(new RegExp(`/orders\\?focus=${renewalId}$`))
    await expect(page.getByTestId('order-detail-status')).toHaveAttribute('data-order-status', 'delivered')

    const detail = await request.get(`${API_BASE}/api/orders/${renewalId}`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    })
    expect(detail.status()).toBe(200)
    const body = (await detail.json()) as { renewalOfOrderId: number; delivery: { expiresAt: string } }
    expect(body.renewalOfOrderId).toBe(state.orderId)
    expect(new Date(body.delivery.expiresAt).getTime()).toBe(
      new Date(state.expiresAt).getTime() + VALIDITY_DAYS * DAY_MS
    )
  })
})
