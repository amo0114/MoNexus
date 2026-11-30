import { expect, test, type Page } from '@playwright/test'
import { API_BASE, SEED_ACCOUNTS, loginAs, loginAsApi, selectAdminTab } from './helpers'

const NO_MOTION = '*, *::before, *::after { animation: none !important; transition: none !important; }'

async function submitLogin(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.addStyleTag({ content: NO_MOTION })
  await page.getByPlaceholder('邮箱地址').fill(email)
  await page.getByPlaceholder('密码').fill(password)
  await page.getByRole('button', { name: '登录' }).click()
}

/**
 * add-support-ban-appeals: banned user logs in → appeal page → submits →
 * admin upholds in the queue → user logs in again and sees the final result.
 */
test('ban appeal: banned login, appeal, admin upholds, user sees the final result', async ({ browser, request }) => {
  const email = `e2e-appeal+${Date.now()}@test.local`
  const password = 'TestPass123!'

  const signup = await browser.newContext()
  const registering = await signup.newPage()
  await registering.goto('/login')
  await registering.addStyleTag({ content: NO_MOTION })
  await registering.getByRole('button', { name: '没有账号？立即注册' }).click()
  await registering.getByPlaceholder('邮箱地址').fill(email)
  await registering.getByPlaceholder('密码').fill(password)
  await registering.getByRole('button', { name: '创建账号' }).click()
  await expect(registering).toHaveURL(/\/$/)
  const userId = await registering.evaluate(() => JSON.parse(localStorage.getItem('monexus-auth') ?? '{}').state?.user?.id as number)
  await signup.close()

  const admin = await loginAsApi(request, SEED_ACCOUNTS.admin)
  const banned = await request.post(`${API_BASE}/api/admin/users/${userId}/bans`, {
    headers: { Authorization: `Bearer ${admin.accessToken}`, 'Idempotency-Key': `e2e-ban-${userId}` },
    data: { reasonCode: 'fraud', reason: 'E2E 内部理由', expiresAt: null },
  })
  expect(banned.status()).toBe(201)

  const userContext = await browser.newContext()
  const user = await userContext.newPage()
  await submitLogin(user, email, password)
  await expect(user).toHaveURL(/\/ban-appeal$/)
  await expect(user.getByTestId('ban-appeal-reason')).toHaveText('欺诈或盗刷')
  await expect(user.getByText('E2E 内部理由')).toHaveCount(0)
  await user.getByLabel('回复内容').fill('E2E：我没有刷单，请复核')
  await user.getByRole('button', { name: '提交申诉' }).click()
  await expect(user.getByTestId('ban-appeal-status')).toHaveText('等待平台处理')

  const adminContext = await browser.newContext()
  const adminPage = await adminContext.newPage()
  await loginAs(adminPage, SEED_ACCOUNTS.admin)
  await adminPage.goto('/admin')
  await selectAdminTab(adminPage, 'support')
  await adminPage.getByTestId('admin-support-row').filter({ hasText: email }).click()
  const sheet = adminPage.getByTestId('admin-support-sheet')
  await expect(sheet.getByTestId('support-ban-summary')).toContainText('E2E 内部理由')
  await expect(sheet.getByRole('button', { name: '已解封并结案' })).toBeDisabled()
  await sheet.getByRole('button', { name: '维持封禁并结案' }).click()
  await expect(sheet.getByText('已解决', { exact: true })).toBeVisible()

  await submitLogin(user, email, password)
  await expect(user).toHaveURL(/\/ban-appeal$/)
  await expect(user.getByTestId('ban-appeal-outcome')).toContainText('终审')
  await expect(user.getByRole('button', { name: '补充说明' })).toHaveCount(0)

  await userContext.close()
  await adminContext.close()
})
