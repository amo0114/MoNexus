import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page, type Response } from '@playwright/test'
import { API_BASE, E2E_PRODUCT_COVER, SEED_ACCOUNTS, fillWizardPublicationDetails, loginAs, selectAdminTab } from './helpers'
import { EMPTY_PRODUCT_DETAILS } from '../src/types/catalog'

const providerId = 'http_browser'
const providerLabel = '浏览器测试履约供应商'
const providerUrl = process.env.HTTP_E2E_PROVIDER_URL!
const providerSecret = process.env.HTTP_E2E_PROVIDER_SECRET!
const faultFile = process.env.HTTP_E2E_PROVIDER_FAULT!
const databaseUrl = process.env.HTTP_E2E_DATABASE_URL!
const PgClient = createRequire(new URL('../server/package.json', import.meta.url))('pg').Client

function responseFor(page: Page, method: string, path: string) {
  return page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === path)
}

async function clickCommand(page: Page, label: string, method: string, path: string, status = 200): Promise<Response> {
  const area = path.startsWith('/api/admin/integrations/http-fulfillment')
    ? page.getByRole('region', { name: 'HTTP 履约供应商' })
    : page
  const [result] = await Promise.all([
    responseFor(page, method, path),
    area.getByRole('button', { name: label, exact: true }).click(),
  ])
  expect(result.status(), `${method} ${path}`).toBe(status)
  return result
}

async function checkout(page: Page, productId: number) {
  await page.goto(`/product/${productId}`)
  await page.getByRole('button', { name: '立即兑换', exact: true }).first().click()
  const modal = page.getByTestId('purchase-modal')
  await expect(modal.getByTestId('http-fulfillment-disclosure')).toContainText(providerLabel)
  return modal
}

test.describe.serial('HTTP fulfillment with separate API, worker and Python provider', () => {
  let adminContext: BrowserContext
  let admin: Page
  let adminToken: string
  let db: InstanceType<typeof PgClient>
  let productId: number
  const integration = '/api/admin/integrations/http-fulfillment'

  async function settings() {
    await admin.goto('/admin')
    await selectAdminTab(admin, 'config')
    await admin.getByRole('tab', { name: '高级运维' }).click()
    await expect(admin.getByRole('region', { name: 'HTTP 履约供应商' })).toBeVisible()
  }

  async function publish(id: number) {
    const response = await admin.request.post(`${API_BASE}/api/admin/products/${id}/publish`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    expect(response.status(), response.ok() ? 'Product published' : await response.text()).toBe(200)
  }

  async function job(id: number) {
    const { rows } = await db.query(
      'SELECT status, "remoteAcceptedAt" IS NOT NULL AS accepted, "lastError" FROM "FulfillmentJob" WHERE "orderId" = $1', [id],
    )
    return rows[0]
  }

  test.beforeAll(async ({ browser }) => {
    // The dedicated config verifies a loopback database with the seed guard's exact name.
    db = new PgClient({ connectionString: databaseUrl })
    await db.connect()
    adminContext = await browser.newContext()
    admin = await adminContext.newPage()
    await loginAs(admin, SEED_ACCOUNTS.admin)
    adminToken = await admin.evaluate(() => JSON.parse(localStorage.getItem('monexus-auth') ?? '{}').state.accessToken)
  })

  test.afterAll(async () => {
    await adminContext?.close()
    await db?.end()
  })

  test('publish an instance, bind it in the wizard and deliver a purchase', async ({ page }) => {
    await settings()
    await admin.getByRole('button', { name: '新建供应商', exact: true }).click()
    await admin.getByLabel('实例标识', { exact: true }).fill('browser')
    await admin.getByLabel('供应商名称', { exact: true }).fill(providerLabel)
    await admin.getByLabel('履约服务地址', { exact: true }).fill(providerUrl)
    await admin.getByLabel('密钥标识', { exact: true }).fill('browser-key')
    const secret = admin.getByLabel('履约密钥', { exact: true })
    await expect(secret).toBeVisible()
    await secret.fill(providerSecret)
    await admin.getByLabel('允许外发的字段键（每行一个）', { exact: true }).fill('field_1')
    await admin.getByLabel('支持远端取消', { exact: true }).check()
    await clickCommand(admin, '创建实例', 'POST', integration, 201)
    await expect(admin.getByLabel('履约密钥（留空则沿用）')).toHaveValue('')
    await clickCommand(admin, '探测已保存草稿', 'POST', `${integration}/${providerId}/probe`)
    await clickCommand(admin, '发布已探测草稿', 'POST', `${integration}/${providerId}/activate`)
    await clickCommand(admin, '启用接单', 'PUT', `${integration}/${providerId}/intake`)

    await admin.goto('/admin/products/new')
    await admin.getByTestId('admin-platform-template').selectOption('subscription')
    await admin.getByTestId('admin-platform-name').fill('HTTP 履约端到端订阅')
    await admin.getByLabel('一句话简介').fill('购后由测试履约供应商开通。')
    await admin.getByTestId('product-category-select').selectOption({ index: 1 })
    await admin.getByTestId('product-image-url-input').fill(E2E_PRODUCT_COVER)
    await admin.getByTestId('product-image-url-hotlink').click()
    await expect(admin.getByTestId('product-images-list').locator('img')).toHaveCount(1)
    await fillWizardPublicationDetails(admin)
    await admin.getByTestId('admin-platform-price').fill('20')
    await admin.getByTestId('admin-platform-delivery').selectOption('manual_service')
    await admin.getByLabel('可售量模式 *').selectOption('unlimited')
    await admin.getByLabel('有效期（天）', { exact: true }).fill('30')
    const form = admin.getByTestId('admin-platform-purchase-form')
    await form.getByTestId('add-form-field').click()
    await form.getByTestId('form-field-label-0').fill('游戏账号')
    await form.getByTestId('add-form-field').click()
    await form.getByTestId('form-field-label-1').fill('平台备注')
    await admin.getByLabel('外部开通', { exact: true }).selectOption(providerId)
    await admin.getByLabel('供应商 SKU *', { exact: true }).fill('browser-subscription')
    const forwardedFields = admin.getByRole('group', { name: '外发购买表单字段' })
    await expect(forwardedFields.getByLabel('平台备注')).toHaveCount(0)
    await forwardedFields.getByLabel('游戏账号', { exact: true }).check()
    const created = await clickCommand(admin, '创建平台商品草稿', 'POST', '/api/admin/products', 201)
    productId = (await created.json()).id
    await publish(productId)

    await loginAs(page, SEED_ACCOUNTS.user)
    const modal = await checkout(page, productId)
    const disclosure = modal.getByTestId('http-fulfillment-disclosure')
    await expect(disclosure.getByRole('listitem')).toHaveText(['游戏账号'])
    await modal.getByTestId('purchase-field-field_1').fill('玩家浏览器')
    await modal.getByTestId('purchase-field-field_2').fill('仅商城内部')
    const placed = await clickCommand(page, '确认支付', 'POST', '/api/orders', 201)
    expect(placed.request().headers()['idempotency-key']).toBeTruthy()
    expect(placed.request().postDataJSON().expectedHttpFulfillmentRevisionId).toBeTruthy()
    const { orderId } = await placed.json()
    await expect.poll(() => job(orderId), { timeout: 55_000 }).toMatchObject({ status: 'succeeded', lastError: null })
    await page.goto(`/orders?focus=${orderId}`)
    await expect(page.getByRole('dialog').getByText(/^已开通 · /)).toBeVisible()
  })

  test('a published whitelist change invalidates a held quote without placing an order', async ({ page }) => {
    await loginAs(page, SEED_ACCOUNTS.user)
    const modal = await checkout(page, productId)
    await expect(modal.getByTestId('http-fulfillment-disclosure')).toContainText('游戏账号')

    await settings()
    const instanceLoaded = responseFor(admin, 'GET', `${integration}/${providerId}`)
    await admin.getByRole('button', { name: `${providerLabel} · ${providerId}`, exact: true }).click()
    expect((await instanceLoaded).status()).toBe(200)
    await admin.getByRole('textbox', { name: /允许外发的字段键/ }).fill('')
    await clickCommand(admin, '保存草稿', 'PUT', `${integration}/${providerId}/draft`)
    await clickCommand(admin, '探测已保存草稿', 'POST', `${integration}/${providerId}/probe`)
    await clickCommand(admin, '发布已探测草稿', 'POST', `${integration}/${providerId}/activate`)
    await expect(admin.getByText(/1 个规格需要检查外发字段/)).toBeVisible()

    const refreshed = responseFor(page, 'GET', '/api/checkout/preview')
    const rejected = await clickCommand(page, '确认支付', 'POST', '/api/orders', 409)
    expect((await rejected.json()).error.code).toBe('CHECKOUT_CHANGED')
    expect((await (await refreshed).json()).purchasable).toBe(false)
    await expect(modal.getByTestId('fulfillment-changed-notice')).toBeVisible()
    await expect(modal.getByTestId('unpurchasable-notice')).toBeVisible()
    await expect(modal.getByRole('button', { name: '确认支付', exact: true })).toBeDisabled()
  })

  test('record a verified delivery for a query-uncertain job and capture once', async ({ page }) => {
    // Set up a structured template through the public admin contract. The
    // browser still owns checkout and the review command end to end.
    const { rows: [published] } = await db.query(`
      SELECT p."categoryId", p.attributes AS "productAttributes", f.attributes AS "offerAttributes"
      FROM "Product" p JOIN "Offer" f ON f."productId" = p.id AND f."isDefault" WHERE p.id = $1
    `, [productId])
    const response = await admin.request.post(`${API_BASE}/api/admin/products`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        editorVersion: 2, templateKey: 'subscription', templateVersion: 1, name: 'HTTP 核对交付端到端订阅',
        categoryId: published.categoryId, description: '用于验证按冻结模板补录交付。', richDescription: null,
        descriptionImages: [], images: [{ kind: 'static', path: E2E_PRODUCT_COVER }], visibility: 'members_only',
        attributes: published.productAttributes, details: { ...EMPTY_PRODUCT_DETAILS,
          purchaseNotes: '购买须知：测试订阅。', afterSalesInstructions: '售后说明：联系平台。' },
        purchaseForm: [],
        offers: [{ name: '核对月卡', price: 20, originalPrice: null, attributes: published.offerAttributes, deliveryMode: 'manual_service',
          stockMode: 'unlimited', validityDays: 30, fixedContentType: 'text', fixedContent: null, fixedFileId: null,
          deliveryFields: [{ key: 'account', label: '开通账号', sensitive: false }],
          autoProvision: false, externalIntegration: providerId, externalSku: 'browser-review', externalInputKeys: [] }],
      },
    })
    expect(response.status(), response.ok() ? 'Review product created' : await response.text()).toBe(201)
    const { id } = await response.json()
    await publish(id)

    await writeFile(faultFile, 'defer')
    await loginAs(page, SEED_ACCOUNTS.user)
    const modal = await checkout(page, id)
    await expect(modal.getByTestId('http-fulfillment-disclosure')).toContainText('本次开通不会向外部履约商发送任何购买表单答案')
    const placed = await clickCommand(page, '确认支付', 'POST', '/api/orders', 201)
    const { orderId } = await placed.json()
    await expect.poll(async () => (await job(orderId))?.accepted, { timeout: 40_000 }).toBe(true)
    await writeFile(faultFile, 'unauthorized')
    await expect.poll(async () => (await job(orderId))?.status, { timeout: 40_000 }).toBe('needs_reconcile')
    const before = await job(orderId)
    expect(before.lastError).toBe('REMOTE_AUTH')

    await admin.goto('/admin')
    await selectAdminTab(admin, 'orders')
    await admin.getByTestId(`admin-order-detail-${orderId}`).click()
    const review = admin.getByTestId('admin-fulfillment-review')
    await expect(review.getByText('人工补录交付', { exact: true })).toBeVisible()
    await review.getByLabel(/已完成履约的证据/).fill('已核实测试供应商工单对应本订单且账号已经开通。')
    await review.getByLabel('开通账号', { exact: true }).fill('浏览器补录账号')
    await review.getByLabel('我已核实交付，并确认扣除本单冻结积分', { exact: true }).check()
    const confirmed = await clickCommand(admin, '确认交付并扣除积分', 'POST', `/api/admin/orders/${orderId}/fulfillment-review`)
    expect(confirmed.request().headers()['idempotency-key']).toBeTruthy()
    expect(confirmed.request().postDataJSON()).toMatchObject({ action: 'confirm_delivered',
      structuredContent: { values: { account: '浏览器补录账号' } } })
    expect((await confirmed.json()).outcome).toBe('delivered')
    await expect(review.getByRole('button', { name: '确认交付并扣除积分' })).toHaveCount(0)

    await page.goto(`/orders?focus=${orderId}`)
    await expect(page.getByRole('dialog').getByText('浏览器补录账号', { exact: true })).toBeVisible()
    const money = await db.query(`
      SELECT o."cancelRequestedAt" IS NULL AS "noCancellation",
             count(*) FILTER (WHERE p.type = 'out')::int AS captures,
             count(*) FILTER (WHERE p.type IN ('release', 'refund'))::int AS refunds
      FROM "Order" o JOIN "PointLog" p ON p."orderId" = o.id WHERE o.id = $1 GROUP BY o.id
    `, [orderId])
    expect(money.rows).toEqual([{ noCancellation: true, captures: 1, refunds: 0 }])
  })
})
