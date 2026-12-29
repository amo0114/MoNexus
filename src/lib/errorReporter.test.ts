import * as Sentry from '@sentry/react'
import { createTransport } from '@sentry/core'
import { AxiosError, type AxiosAdapter } from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import api from '../api/client'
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
    expect(sanitizeSensitiveUrl('/reset-password#token=abc')).not.toContain('abc')
    expect(sanitizeSensitiveUrl('/reset-password#token=abc')).toContain('REDACTED')
    expect(sanitizeSensitiveUrl('/register/complete#token=short-tok')).not.toContain('short-tok')
    expect(sanitizeSensitiveUrl('/i/ABCD2345')).toBe('/i/[REDACTED]')
    expect(sanitizeSensitiveUrl('/register?invite=ABCD2345&returnTo=/orders')).not.toContain('ABCD2345')
    expect(sanitizeSensitiveUrl('/verify-email?token=verify-secret&email=a@b.c')).not.toContain('verify-secret')
    expect(sanitizeSensitiveUrl('/verify-email#token=abc')).not.toContain('abc')
    expect(sanitizeSensitiveUrl('/recharge?order=RCH-1&PayerID=PAYERSECRET')).not.toContain('PAYERSECRET')
  })

  it('redacts sensitive auth request bodies wholesale and strips expanded credential keys', () => {
    const scrubbed = scrubSentryEvent({
      request: {
        url: 'https://shop.example/api/auth/register/complete',
        data: JSON.stringify({
          token: 'secret-pending-tok',
          password: 'My#Secret-Password',
          inviteCode: 'ABCD2345',
          email: 'user@example.test',
        }),
      },
      extra: {
        inviteCode: 'ABCD2345',
        humanVerification: { provider: 'turnstile', payload: 'cf-proof-canary' },
        turnstileToken: 'cf-token-canary',
        recoveryCodes: ['REC-1111-2222'],
        challengeId: 'mfa-chal-999',
        email: 'pii@example.test',
      },
      breadcrumbs: [
        scrubSentryBreadcrumb({
          category: 'xhr',
          data: {
            url: '/api/portable-restore/bootstrap',
            body: { token: 'boot-secret', password: 'Admin#Password-12' },
          },
        }),
        scrubSentryBreadcrumb({
          category: 'navigation',
          data: { from: '/i/ABCD2345', to: '/register?invite=ABCD2345' },
        }),
      ],
    } as never)

    const serialized = JSON.stringify(scrubbed)
    expect(serialized).not.toContain('secret-pending-tok')
    expect(serialized).not.toContain('My#Secret-Password')
    expect(serialized).not.toContain('ABCD2345')
    expect(serialized).not.toContain('cf-proof-canary')
    expect(serialized).not.toContain('cf-token-canary')
    expect(serialized).not.toContain('REC-1111-2222')
    expect(serialized).not.toContain('mfa-chal-999')
    expect(serialized).not.toContain('pii@example.test')
    expect(serialized).not.toContain('boot-secret')
    expect(serialized).not.toContain('Admin#Password-12')
    expect((scrubbed as { request?: { data?: unknown } }).request?.data).toBe('[REDACTED]')
  })

  it('unconditionally redacts Axios relative-URL config.data for auth, portable-restore, and ban-appeal endpoints (P1-02)', async () => {
    const endpoints = [
      '/auth/register/complete',
      '/portable-restore/bootstrap',
      '/ban-appeal/submit',
    ]

    for (const url of endpoints) {
      const canary = `arbitrary-unlisted-secret-${url.replace(/\W+/g, '')}`
      const adapter: AxiosAdapter = async (config) => {
        throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config)
      }
      let caught: AxiosError | null = null
      try {
        await api.post(url, { unlistedField: canary }, { adapter, skipAuthRefresh: true })
      } catch (err) {
        caught = err as AxiosError
      }
      expect(caught).not.toBeNull()
      expect(caught!.config?.baseURL).toBe('/api')
      expect(caught!.config?.url).toBe(url)

      const scrubbed = scrubSentryEvent({
        extra: {
          axiosConfig: {
            baseURL: caught!.config?.baseURL,
            url: caught!.config?.url,
            data: caught!.config?.data,
          },
          relativeOnlyConfig: {
            url: caught!.config?.url,
            data: caught!.config?.data,
          },
        },
      } as never)

      const extra = (scrubbed as { extra?: Record<string, { data?: unknown }> }).extra
      expect(extra?.axiosConfig?.data, `baseURL+url ${url}`).toBe('[REDACTED]')
      expect(extra?.relativeOnlyConfig?.data, `relative url ${url}`).toBe('[REDACTED]')
      expect(JSON.stringify(scrubbed)).not.toContain(canary)
    }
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
