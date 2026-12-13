import { createElement } from 'react'
import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  handleAuthExpiring,
  handleRealtimeNotification,
  NotificationRealtimeBridge,
} from '../../components/NotificationRealtimeBridge.js'
import { getInvalidationScheduler, resetRealtimeRuntime } from '../runtime.js'
import type { RealtimeNotificationData } from '../notificationInvalidation.js'
import { useAuthStore } from '../../stores/authStore'
import { useAppStore } from '../../stores/appStore'
import { beginPendingAuthSessionCommit } from '../../auth/pendingAuthSession'
import { getAuthSessionContext } from '../../auth/sessionContext'

const { mockRefreshAccessToken, mockLoadRegistry } = vi.hoisted(() => ({
  mockRefreshAccessToken: vi.fn(),
  mockLoadRegistry: vi.fn(async () => {}),
}))

vi.mock('../../api/authRefresh', () => ({
  refreshAccessToken: (...args: unknown[]) => mockRefreshAccessToken(...args),
}))

function createToken(userId: number, sessionId: string, expiresInSeconds = 60): string {
  const payload = btoa(JSON.stringify({
    userId,
    sid: sessionId,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  return `header.${payload}.signature`
}

function notification(id: number): RealtimeNotificationData {
  return {
    id,
    eventType: 'order.created_merchant',
    category: 'order',
    title: '新单',
    body: '已创建',
    level: 'info',
    deeplink: `/merchant/orders/${id}`,
    relatedOrderId: id,
    createdAt: '2026-08-09T00:00:00.000Z',
  }
}

let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  localStorage.clear()
  resetRealtimeRuntime()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  useAuthStore.setState({
    user: null,
    accessToken: null,
    sessionId: null,
    lastCompletedRefreshAttemptId: null,
    isLoggedIn: false,
    authEpoch: 0,
  })
  useAppStore.setState({
    loadRegistry: mockLoadRegistry,
    registry: { capabilities: { notificationRealtime: false } } as never,
    toasts: [],
  })
})

afterEach(() => {
  resetRealtimeRuntime()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('NotificationRealtimeBridge exact-ID boundary & foreground resume', () => {
  it('publishes invalidation topics only for the first exact ID', async () => {
    const scheduler = getInvalidationScheduler()
    const calls = {
      notifications: 0,
      orders: 0,
      stats: 0,
    }
    const off = [
      scheduler.subscribe('notifications', () => { calls.notifications += 1 }),
      scheduler.subscribe('merchant.orders', () => { calls.orders += 1 }),
      scheduler.subscribe('merchant.stats', () => { calls.stats += 1 }),
    ]
    const showToast = vi.fn()

    handleRealtimeNotification(notification(42), showToast)
    await vi.advanceTimersByTimeAsync(300)
    expect(calls).toEqual({ notifications: 1, orders: 1, stats: 1 })

    handleRealtimeNotification(notification(42), showToast)
    await vi.advanceTimersByTimeAsync(300)
    expect(calls).toEqual({ notifications: 1, orders: 1, stats: 1 })

    off.forEach((unsubscribe) => unsubscribe())
  })

  it('skips proactive auth.expiring refresh while the tab is hidden', async () => {
    const token = createToken(101, 'session-hidden', 60)
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 101, email: 'bridge@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      token,
      epoch,
      beginPendingAuthSessionCommit(token),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!
    const streamRef = { current: { onAccessTokenChanged: vi.fn() } as never }
    const lastTokenRef = { current: token }

    visibility = 'hidden'
    await handleAuthExpiring(streamRef, lastTokenRef, ctx, token)
    expect(mockRefreshAccessToken).not.toHaveBeenCalled()
  })

  it('coalesces visibilitychange and pageshow into one single-flight refresh before publishing all.visible without toasts', async () => {
    const expiredToken = createToken(101, 'session-wake', -10)
    const refreshedToken = createToken(101, 'session-wake', 300)
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 101, email: 'bridge@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      expiredToken,
      epoch,
      beginPendingAuthSessionCommit(expiredToken),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    let resolveRefresh!: (token: string) => void
    mockRefreshAccessToken.mockImplementation(() => new Promise<string>((resolve) => {
      resolveRefresh = resolve
    }))

    let allVisibleCount = 0
    const unsub = getInvalidationScheduler().subscribe('all.visible', () => {
      allVisibleCount += 1
    })

    const { unmount } = render(
      createElement(MemoryRouter, null, createElement(NotificationRealtimeBridge)),
    )

    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pageshow'))
      await Promise.resolve()
    })

    // Both signals merged into one refresh; all.visible waits until refresh completes.
    expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
    expect(allVisibleCount).toBe(0)

    await act(async () => {
      useAuthStore.getState().setAccessTokenForSession(refreshedToken, ctx, 'attempt-wake-1')
      resolveRefresh(refreshedToken)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(allVisibleCount).toBe(1)
    expect(useAppStore.getState().toasts).toHaveLength(0)

    unsub()
    unmount()
  })
})
