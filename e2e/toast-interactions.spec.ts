import { expect, test, type Page } from '@playwright/test'

// Imports are served only by the Vite test server; no production hook is added.
async function emitToast(page: Page, message: string, type: 'error' | 'info' | 'success' = 'error') {
  await page.evaluate(async ({ message, type, modulePath }) => {
    const { useAppStore } = await import(modulePath)
    useAppStore.getState().showToast(message, type)
  }, { message, type, modulePath: '/src/stores/appStore.ts' })
}

/**
 * The swipe-to-dismiss gesture is mounted on the card. This regression test
 * uses a native touch-pointer click on the close button so card-level pointer
 * capture cannot silently retarget the click away from the button.
 */
test.describe('toast interactions', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })

  test('close control works with touch input', async ({ page }) => {
    await page.route('**/api/config/registry', (route) => route.fulfill({ json: {} }))
    await page.route('**/api/auth/registration-status', (route) => route.fulfill({
      json: { registrationEnabled: true, registrationAvailable: true, inviteRequired: false, challenge: null, legalRequirement: null },
    }))

    await page.goto('/login')
    await expect(page.getByRole('main')).toBeVisible()
    await emitToast(page, '操作失败，请稍后重试', 'error')

    const toast = page.locator('[data-toast-card]')
    await expect(toast).toContainText('操作失败，请稍后重试')
    await toast.getByRole('button', { name: '关闭提示' }).click()
    await expect(toast).toBeHidden()
  })
})

test.describe('desktop toast timing', () => {
  test.use({ viewport: { width: 1280, height: 720 } })

  test('auto-dismiss is not paused when a toast appears below a stationary mouse', async ({ page }) => {
    await page.route('**/api/config/registry', (route) => route.fulfill({ json: {} }))
    await page.route('**/api/auth/registration-status', (route) => route.fulfill({
      json: { registrationEnabled: true, registrationAvailable: true, inviteRequired: false, challenge: null, legalRequirement: null },
    }))

    await page.goto('/login')
    await expect(page.getByRole('main')).toBeVisible()

    // Keep the pointer inside the desktop toast lane before the toast mounts;
    // pointerenter fired as the card animates in must not freeze auto-dismissal.
    await page.mouse.move(1100, 680)
    await emitToast(page, '操作失败，请稍后重试', 'error')

    const toast = page.locator('[data-toast-card]')
    await expect(toast).toContainText('操作失败，请稍后重试')
    await expect(toast).toBeHidden({ timeout: 6_000 })
  })
})
