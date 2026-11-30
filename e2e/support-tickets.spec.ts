import { expect, test } from '@playwright/test'
import { SEED_ACCOUNTS, loginAs, selectAdminTab } from './helpers'

/**
 * add-support-tickets-platform: user submits → admin replies and resolves in the
 * back office → user confirms. One happy path; rules live in server integration tests.
 */
test('support ticket: submit, admin reply and resolve, requester confirms', async ({ browser }) => {
  const subject = `E2E工单-${Date.now()}`

  const userContext = await browser.newContext()
  const user = await userContext.newPage()
  await loginAs(user, SEED_ACCOUNTS.user)
  await user.goto('/support/new?category=account')
  await user.getByLabel('标题').fill(subject)
  await user.getByLabel('详细描述').fill('E2E：保存昵称时一直提示失败')
  await user.getByRole('button', { name: '提交工单' }).click()
  await expect(user.getByTestId('support-ticket-page')).toBeVisible()
  await expect(user.getByTestId('support-status')).toHaveText('等待平台处理')
  const ticketUrl = user.url()

  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  await loginAs(admin, SEED_ACCOUNTS.admin)
  await admin.goto('/admin')
  await selectAdminTab(admin, 'support')
  await admin.getByRole('row').filter({ hasText: subject }).click()
  const sheet = admin.getByTestId('admin-support-sheet')
  await sheet.getByLabel('回复内容').fill('E2E：已为你重置昵称缓存')
  await sheet.getByRole('button', { name: '回复用户' }).click()
  await expect(sheet.getByText('E2E：已为你重置昵称缓存')).toBeVisible()
  await sheet.getByRole('button', { name: '标记已解决' }).click()
  await expect(sheet.getByText('已解决', { exact: true })).toBeVisible()

  await user.goto(ticketUrl)
  await expect(user.getByText('E2E：已为你重置昵称缓存')).toBeVisible()
  await expect(user.getByText('平台客服', { exact: false }).first()).toBeVisible()
  await user.getByRole('button', { name: '问题已解决' }).click()
  await expect(user.getByTestId('support-status')).toHaveText('已关闭')

  await userContext.close()
  await adminContext.close()
})
