import * as Sentry from '@sentry/react'
import { createTransport } from '@sentry/core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSentryInitOptions,
  sanitizeSensitiveUrl,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from './errorReporter'

afterEach(async () => {
  await Sentry.close(0)
  window.history.replaceState(null, '', '/')
})

describe('errorReporter credential scrubbing', () => {
  it('redacts invite, verify, appeal, and reset-password tokens from URLs', () => {
    const inviteToken = 'a'.repeat(64)
    expect(sanitizeSensitiveUrl(`/merchant-support/join?token=${inviteToken}`)).not.toContain(inviteToken)
    expect(sanitizeSensitiveUrl(`https://shop.example/merchant-support/join?token=${inviteToken}`)).not.toContain(inviteToken)
    expect(sanitizeSensitiveUrl('/reset-password/super-secret-reset-token')).toBe('/reset-password/[REDACTED]')
    expect(sanitizeSensitiveUrl('/reset-pass%77ord/super-secret-reset-token')).toBe('/reset-password/[REDACTED]')
    expect(sanitizeSensitiveUrl('/verify-email?token=verify-secret&email=a@b.c')).not.toContain('verify-secret')
    expect(sanitizeSensitiveUrl('/recharge?order=RCH-1&PayerID=PAYERSECRET')).not.toContain('PAYERSECRET')
  })

  it('scrubs percent-encoded reset-password route tokens in actual Sentry payloads', async () => {
    const resetToken = 'reset-secret-99887766'
    const sentPayloads: string[] = []
    const memoryTransport = () =>
      createTransport({ recordDroppedEvent: () => {} }, async (request) => {
        sentPayloads.push(typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body))
        return { statusCode: 200 }
      })

    Sentry.init({
      ...createSentryInitOptions('https://public@sentry.invalid/1'),
      integrations: [Sentry.httpContextIntegration(), Sentry.breadcrumbsIntegration()],
      transport: memoryTransport,
    })

    window.history.replaceState(null, '', `/reset-pass%77ord/${resetToken}//`)
    Sentry.captureException(new Error('encoded reset crash'))
    await Sentry.flush(2000)

    expect(sentPayloads.length).toBeGreaterThanOrEqual(1)
    for (const payload of sentPayloads) {
      expect(payload).not.toContain(resetToken)
    }
  })

  it('scrubs invite tokens from Sentry request URL, Referer, and navigation breadcrumbs before and after redirect', async () => {
    const inviteToken = 'f'.repeat(64)
    const sentPayloads: string[] = []

    const memoryTransport = () =>
      createTransport({ recordDroppedEvent: () => {} }, async (request) => {
        sentPayloads.push(typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body))
        return { statusCode: 200 }
      })

    Sentry.init({
      ...createSentryInitOptions('https://public@sentry.invalid/1'),
      integrations: [Sentry.httpContextIntegration(), Sentry.breadcrumbsIntegration()],
      transport: memoryTransport,
    })

    // 1. Capture while still on the invite URL (pre-redirect)
    window.history.replaceState(null, '', `/merchant-support/join?token=${inviteToken}`)
    Sentry.captureException(new Error('pre-redirect crash'))
    await Sentry.flush(2000)

    // 2. Simulate redirect from invite URL to /login and capture another exception (post-redirect)
    Sentry.addBreadcrumb({
      category: 'navigation',
      data: {
        from: `/merchant-support/join?token=${inviteToken}`,
        to: '/login',
      },
    })
    window.history.replaceState(null, '', '/login')
    Sentry.captureException(new Error('post-redirect crash'), {
      extra: {
        sourceUrl: `https://shop.example/merchant-support/join?token=${inviteToken}`,
        token: inviteToken,
      },
    })
    await Sentry.flush(2000)

    expect(sentPayloads.length).toBeGreaterThanOrEqual(2)
    for (const payload of sentPayloads) {
      expect(payload).not.toContain(inviteToken)
    }

    // Also verify Referer header scrubbing directly
    const scrubbed = scrubSentryEvent({
      request: {
        url: `https://shop.example/merchant-support/join?token=${inviteToken}`,
        headers: { Referer: `https://shop.example/merchant-support/join?token=${inviteToken}` },
      },
      breadcrumbs: [
        scrubSentryBreadcrumb({
          category: 'navigation',
          data: { from: `/merchant-support/join?token=${inviteToken}`, to: '/login' },
        }),
      ],
    } as never)
    expect(JSON.stringify(scrubbed)).not.toContain(inviteToken)
  })
})
