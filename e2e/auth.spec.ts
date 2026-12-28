import { expect, test } from '@playwright/test'
import { registerUserTwoPhaseViaUi } from './support/authRegistration'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('register a new user, login, see profile', async ({ page, request }) => {
  const email = `e2e+${Date.now()}@test.local`
  const password = 'TestPass123!'

  await registerUserTwoPhaseViaUi(page, request, { email, password })

  await page.goto('/profile')
  await expect(page.getByText('我的可用积分')).toBeVisible({ timeout: 10_000 })

  const persistedUser = await page.evaluate(() => {
    const raw = localStorage.getItem('monexus-auth')
    return raw ? JSON.parse(raw).state?.user : undefined
  })
  expect(persistedUser.email).toBe(email)
  expect(persistedUser.nickname).toMatch(/^[\u4e00-\u9fff]+$/)
  await expect(page.getByText(persistedUser.nickname, { exact: true }).first()).toBeVisible()

  await page.getByRole('tab', { name: '账号设置' }).click()
  await page.getByTestId('profile-logout').click()
  await expect(page).toHaveURL(/\/login$/)

  await page.getByPlaceholder('邮箱地址').fill(email)
  await page.getByPlaceholder('密码').fill(password)
  await page.getByRole('button', { name: '登录' }).click()

  await expect(page).toHaveURL(/\/$/)
  await page.goto('/profile')
  await expect(page.getByText('我的可用积分')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText(persistedUser.nickname, { exact: true }).first()).toBeVisible()
  await page.reload()
  await expect(page.getByText(persistedUser.nickname, { exact: true }).first()).toBeVisible()
})
