import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { API_BASE } from '../helpers'

export interface CapturedEmail {
  id: number
  from: string
  to: string[]
  subject: string
  text: string
  html: string
  receivedAt: number
}

const NO_MOTION = '*, *::before, *::after { animation: none !important; transition: none !important; }'

export function getSmtpCaptureBase(): string {
  return process.env.E2E_SMTP_CAPTURE_URL || 'http://127.0.0.1:3109'
}

export async function clearCapturedEmails(request: APIRequestContext): Promise<void> {
  const res = await request.delete(`${getSmtpCaptureBase()}/messages`)
  expect(res.ok(), `failed to clear loopback SMTP messages: ${res.status()}`).toBeTruthy()
}

export async function listCapturedEmails(
  request: APIRequestContext,
  to: string,
  sinceMs = 0,
): Promise<CapturedEmail[]> {
  const params = new URLSearchParams({ to: to.trim().toLowerCase() })
  if (sinceMs > 0) params.set('since', String(sinceMs))
  const res = await request.get(`${getSmtpCaptureBase()}/messages?${params.toString()}`)
  expect(res.ok(), `loopback SMTP capture query failed: ${res.status()}`).toBeTruthy()
  const body = (await res.json()) as { messages: CapturedEmail[] }
  return body.messages
}

/**
 * Strips query parameters and URL fragments so Playwright assertion messages
 * and logs never leak real registration/reset tokens or invite codes (P1-R2-02).
 */
export function formatRouteLabel(urlOrPath: string): string {
  const withoutHash = urlOrPath.split('#')[0] ?? urlOrPath
  const withoutQuery = withoutHash.split('?')[0] ?? withoutHash
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(withoutQuery)) {
      return new URL(withoutQuery).pathname
    }
  } catch {
    // Fall through to trimmed path.
  }
  return withoutQuery || '/'
}

export async function waitForCapturedEmail(
  request: APIRequestContext,
  to: string,
  options: { sinceMs?: number; subjectIncludes?: string; timeoutMs?: number } = {},
): Promise<CapturedEmail> {
  const sinceMs = options.sinceMs ?? 0
  const timeoutMs = options.timeoutMs ?? 15_000
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const items = await listCapturedEmails(request, to, sinceMs)
    const matching = options.subjectIncludes
      ? items.filter((msg) => msg.subject.includes(options.subjectIncludes!))
      : items
    if (matching.length > 0) {
      return matching[matching.length - 1]!
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }

  throw new Error(`Timed out waiting for captured email (capture=${getSmtpCaptureBase()})`)
}

export function extractRegisterCompletePathAndToken(mail: CapturedEmail): {
  relativePath: string
  token: string
} {
  const match = mail.text.match(/\/register\/complete#token=([^\s"'<>]+)/)
  if (!match?.[1]) {
    throw new Error('Registration confirmation email did not contain /register/complete#token= link')
  }
  return {
    relativePath: `/register/complete#token=${match[1]}`,
    token: match[1],
  }
}

export function extractResetPasswordPathAndToken(mail: CapturedEmail): {
  relativePath: string
  token: string
} {
  const match = mail.text.match(/\/reset-password#token=([^\s"'<>]+)/)
  if (!match?.[1]) {
    throw new Error('Password reset email did not contain /reset-password#token= link')
  }
  return {
    relativePath: `/reset-password#token=${match[1]}`,
    token: match[1],
  }
}

export async function registerUserTwoPhaseViaUi(
  page: Page,
  request: APIRequestContext,
  input: {
    email: string
    password: string
    nickname?: string
    inviteCode?: string
    acceptLegal?: boolean
  },
): Promise<void> {
  const startedAt = Date.now() - 1_000

  await page.goto('/register')
  await page.addStyleTag({ content: NO_MOTION })
  await expect(page.getByRole('heading', { name: '创建账号' })).toBeVisible({ timeout: 10_000 })

  await page.getByLabel('邮箱地址').fill(input.email)
  if (input.inviteCode) {
    const expandButton = page.getByRole('button', { name: /我有邀请码/ })
    if (await expandButton.isVisible()) {
      await expandButton.click()
    }
    await page.getByLabel(/邀请码/).fill(input.inviteCode)
  }

  const startResponse = page.waitForResponse(
    (res) => res.url().includes('/api/auth/register/start') && res.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '发送注册确认邮件' }).click()
  const startRes = await startResponse
  expect(startRes.status(), `register/start status`).toBe(202)
  await expect(page.getByTestId('register-start-submitted')).toBeVisible({ timeout: 10_000 })

  const mail = await waitForCapturedEmail(request, input.email, { sinceMs: startedAt })
  const { relativePath } = extractRegisterCompletePathAndToken(mail)

  await page.goto(relativePath)
  await page.addStyleTag({ content: NO_MOTION })
  await expect(page.getByRole('heading', { name: '完成账号注册' })).toBeVisible({ timeout: 10_000 })
  await expect(page).toHaveURL(/\/register\/complete$/)

  await page.getByLabel('设置密码', { exact: true }).fill(input.password)
  await page.getByLabel('确认密码', { exact: true }).fill(input.password)
  if (input.nickname) {
    await page.getByLabel(/昵称/).fill(input.nickname)
  }
  if (input.acceptLegal) {
    await page.getByTestId('register-agreement').getByRole('checkbox').check()
  }

  const completeResponse = page.waitForResponse(
    (res) => res.url().includes('/api/auth/register/complete') && res.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '完成注册' }).click()
  const completeRes = await completeResponse
  expect(completeRes.status(), `register/complete status`).toBe(201)
  await expect(page).toHaveURL(/\/$/, { timeout: 15_000 })
}

export async function registerUserTwoPhaseViaApi(
  request: APIRequestContext,
  input: {
    email: string
    password: string
    nickname?: string
    inviteCode?: string | null
    agreements?: Record<string, string>
  },
): Promise<{ user: Record<string, unknown>; accessToken: string }> {
  const startedAt = Date.now() - 1_000
  const start = await request.post(`${API_BASE}/api/auth/register/start`, {
    data: {
      email: input.email,
      ...(typeof input.inviteCode === 'string' && input.inviteCode ? { inviteCode: input.inviteCode } : {}),
    },
  })
  expect(start.status(), 'register/start status').toBe(202)

  const mail = await waitForCapturedEmail(request, input.email, { sinceMs: startedAt })
  const { token } = extractRegisterCompletePathAndToken(mail)

  const completed = await request.post(`${API_BASE}/api/auth/register/complete`, {
    data: {
      token,
      password: input.password,
      ...(input.nickname ? { nickname: input.nickname } : {}),
      ...(input.inviteCode !== undefined ? { inviteCode: input.inviteCode } : {}),
      ...(input.agreements ? { agreements: input.agreements } : {}),
    },
  })
  expect(completed.status(), 'register/complete status').toBe(201)
  return (await completed.json()) as { user: Record<string, unknown>; accessToken: string }
}
