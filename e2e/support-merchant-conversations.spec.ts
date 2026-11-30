import { expect, test } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs, publishMerchantProduct, selectAdminTab } from './helpers'

/**
 * add-support-merchant-conversations: buyer contacts the shop from the order →
 * the shop replies → buyer asks the platform in → admin replies and resolves.
 * Membership, invites and order-event sync are covered by server integration tests.
 */
test('order conversation: contact merchant, shop replies, buyer escalates, admin resolves', async ({ browser, request }) => {
  const token = async (account: { email: string; password: string }) => {
    const res = await request.post(`${API_BASE}/api/auth/login`, { data: account })
    expect(res.ok(), await res.text()).toBeTruthy()
    return (await res.json()).accessToken as string
  }
  const merchantToken = await token(SEED_ACCOUNTS.merchant)
  const product = await request.post(`${API_BASE}/api/merchant/products`, {
    headers: { Authorization: `Bearer ${merchantToken}` },
    data: { name: `E2E会话服务-${Date.now()}`, type: '网络节点', price: 10, deliveryMode: 'manual_service', stockMode: 'unlimited' },
  })
  expect(product.ok(), await product.text()).toBeTruthy()
  const productId = (await product.json()).id as number
  await publishMerchantProduct(request, merchantToken, productId)
  const order = await request.post(`${API_BASE}/api/orders`, {
    headers: { Authorization: `Bearer ${await token(SEED_ACCOUNTS.user)}` },
    data: { productId },
  })
  expect(order.ok(), await order.text()).toBeTruthy()
  const orderId = (await order.json()).orderId as number

  const buyerContext = await browser.newContext()
  const buyer = await buyerContext.newPage()
  await loginAs(buyer, SEED_ACCOUNTS.user)
  await buyer.goto(`/orders?focus=${orderId}`)
  await buyer.getByRole('dialog').getByTestId('order-contact-merchant').click()
  await expect(buyer.getByRole('heading', { name: '联系商家' })).toBeVisible()
  await buyer.getByPlaceholder('发生了什么、何时发生、你期望的结果').fill('E2E：什么时候能开通？')
  await buyer.getByRole('button', { name: '发送给店铺' }).click()
  await expect(buyer.getByTestId('support-ticket-page')).toBeVisible()
  await expect(buyer.getByTestId('support-escalate')).toBeDisabled()
  const ticketUrl = buyer.url()
  const ticketNo = decodeURIComponent(ticketUrl.split('/support/')[1])

  const merchantContext = await browser.newContext()
  const merchant = await merchantContext.newPage()
  await loginAs(merchant, SEED_ACCOUNTS.merchant)
  await merchant.goto(`/merchant-support?ticket=${ticketNo}`)
  const sheet = merchant.getByTestId('merchant-support-sheet')
  await sheet.getByLabel('回复内容').fill('E2E：今天内开通')
  await sheet.getByRole('button', { name: '回复买家' }).click()
  await expect(sheet.getByText('E2E：今天内开通')).toBeVisible()

  await buyer.goto(ticketUrl)
  await expect(buyer.getByText(/· 客服/).first()).toBeVisible()
  await buyer.getByTestId('support-escalate').click()
  await expect(buyer.getByTestId('support-escalated')).toBeVisible()

  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  await loginAs(admin, SEED_ACCOUNTS.admin)
  await admin.goto('/admin')
  await selectAdminTab(admin, 'support')
  await admin.getByLabel('通道').selectOption('escalated')
  await admin.getByTestId('admin-support-row').filter({ hasText: ticketNo }).click()
  const adminSheet = admin.getByTestId('admin-support-sheet')
  await expect(adminSheet.getByText('E2E：什么时候能开通？')).toBeVisible()
  await adminSheet.getByLabel('回复内容').fill('E2E：平台已确认，店铺今天开通')
  await adminSheet.getByRole('button', { name: '回复用户' }).click()
  await expect(adminSheet.getByText('E2E：平台已确认，店铺今天开通')).toBeVisible()
  await adminSheet.getByRole('button', { name: '标记已解决' }).click()
  await expect(adminSheet.getByText('已解决', { exact: true })).toBeVisible()

  await buyer.goto(ticketUrl)
  await expect(buyer.getByText('E2E：平台已确认，店铺今天开通')).toBeVisible()
  await expect(buyer.getByTestId('support-status')).toHaveText('已解决')

  await buyerContext.close()
  await merchantContext.close()
  await adminContext.close()
})
