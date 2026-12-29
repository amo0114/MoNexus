import { expect, test } from '@playwright/test'
import { registerUserTwoPhaseViaUi } from './support/authRegistration'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('logged-in user can claim daily check-in', async ({ page, request }) => {
  const email = `checkin+${Date.now()}@test.local`
  const password = 'TestPass123!'

  await registerUserTwoPhaseViaUi(page, request, { email, password })

  await page.goto('/profile')

  const checkinButton = page.getByRole('button', { name: '签到打卡' })
  await expect(checkinButton).toBeVisible({ timeout: 10_000 })
  await checkinButton.click()

  await expect(page.getByRole('button', { name: '今日已打卡' })).toBeVisible({ timeout: 10_000 })

  // SPEC-ENGAGE-001：签到卡显示连签与近几天签到条，首页今日面板同步为已签到。
  const card = page.getByTestId('checkin-card')
  await expect(card).toContainText('已连续签到 1 天')
  await expect(card.getByTestId('checkin-recent').locator('[data-checked]')).toHaveCount(1)

  await page.goto('/')
  const navCheckin = page.getByTestId('nav-checkin')
  await expect(navCheckin).toBeVisible({ timeout: 10_000 })
  await expect(navCheckin).toHaveAttribute('data-checkin-state', 'done', { timeout: 10_000 })
  await navCheckin.click()
  const modal = page.getByTestId('checkin-modal')
  await expect(modal).toBeVisible({ timeout: 10_000 })
  await expect(modal.getByRole('button', { name: '今日已签到' })).toBeDisabled({ timeout: 10_000 })
})
