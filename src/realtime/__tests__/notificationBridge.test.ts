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
import { AuthRefreshUncertainError, notifyAuthRefreshReleased } from '../../auth/pendingAuthRefresh'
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

  it('unpauses stream visibility after a transient 429 on foreground resume so a subsequent token update reconnects', async () => {
    const expiredToken = createToken(101, 'session-429-wake', -10)
    const recoveredToken = createToken(101, 'session-429-wake', 300)
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 101, email: 'bridge429@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      expiredToken,
      epoch,
      beginPendingAuthSessionCommit(expiredToken),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    useAppStore.setState({
      registry: {
        capabilities: { notificationRealtime: true },
      } as never,
    })

    let fetchCount = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      fetchCount += 1
      if (fetchCount === 1) return new Response(null, { status: 401 })
      const headers = (init?.headers as Record<string, string>) ?? {}
      expect(headers.Authorization).toBe(`Bearer ${recoveredToken}`)
      return new Response('event: stream.ready\ndata: {}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const rateLimited = Object.assign(new Error('429'), { isAxiosError: true, response: { status: 429 } })
    mockRefreshAccessToken.mockRejectedValueOnce(rateLimited)

    visibility = 'hidden'
    const { unmount } = render(
      createElement(MemoryRouter, null, createElement(NotificationRealtimeBridge)),
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Return to foreground: refresh hits transient 429 -> bridge unpauses stream without blind reconnect.
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Later REST request succeeds and updates authStore token -> stream reconnects immediately!
    await act(async () => {
      useAuthStore.getState().setAccessTokenForSession(recoveredToken, ctx, 'attempt-after-429')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('unpauses stream when foreground resume hits sibling AuthRefreshUncertainError so sibling token completion reconnects immediately', async () => {
    const expiredToken = createToken(101, 'session-uncertain-wake', -10)
    const siblingToken = createToken(101, 'session-uncertain-wake', 300)
    const epoch = useAuthStore.getState().beginIdentityTransition()
    useAuthStore.getState().login(
      { id: 101, email: 'bridge-uncertain@test.local', role: 'user', status: '正常', points: 0, merchant: null },
      expiredToken,
      epoch,
      beginPendingAuthSessionCommit(expiredToken),
    )
    const ctx = getAuthSessionContext(useAuthStore.getState())!

    useAppStore.setState({
      registry: {
        capabilities: { notificationRealtime: true },
      } as never,
    })

    let fetchCount = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      fetchCount += 1
      if (fetchCount === 1) return new Response(null, { status: 401 })
      const headers = (init?.headers as Record<string, string>) ?? {}
      expect(headers.Authorization).toBe(`Bearer ${siblingToken}`)
      return new Response('event: stream.ready\ndata: {}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    mockRefreshAccessToken.mockRejectedValueOnce(
      new AuthRefreshUncertainError({ userId: 101, sessionId: 'session-uncertain-wake' }, undefined, 'att-sibling'),
    )

    visibility = 'hidden'
    const { unmount } = render(
      createElement(MemoryRouter, null, createElement(NotificationRealtimeBridge)),
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Tab hides explicitly then returns to foreground while sibling tab owns the refresh claim.
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Sibling tab finishes and syncs fresh token into authStore -> stream MUST reconnect without staying stuck!
    await act(async () => {
      useAuthStore.getState().syncAccessTokenFromStorage(siblingToken, ctx, 'att-sibling')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('does not publish all.visible or trigger REST refreshes before backoff when 429 release unblocks stream in visible or hidden tabs (R5-05)', async () => {
    for (const tabVisibility of ['visible', 'hidden'] as const) {
      vi.clearAllMocks()
      localStorage.clear()
      resetRealtimeRuntime()

      const expiredToken = createToken(101, `session-r505-${tabVisibility}`, -10)
      const epoch = useAuthStore.getState().beginIdentityTransition()
      useAuthStore.getState().login(
        { id: 101, email: 'r505@test.local', role: 'user', status: '正常', points: 0, merchant: null },
        expiredToken,
        epoch,
        beginPendingAuthSessionCommit(expiredToken),
      )

      useAppStore.setState({
        registry: {
          capabilities: { notificationRealtime: true },
        } as never,
      })

      const identity = { userId: 101, sessionId: `session-r505-${tabVisibility}` }
      const attemptId = `att-r505-${tabVisibility}`

      const fetchMock = vi.fn(async () => new Response(null, { status: 401 }))
      vi.stubGlobal('fetch', fetchMock)
      mockRefreshAccessToken.mockRejectedValueOnce(
        new AuthRefreshUncertainError(identity, undefined, attemptId),
      )

      // Simulate NotificationsPage subscribing to `all.visible` and invoking a protected REST call that refreshes on 401.
      let allVisiblePublishes = 0
      const unsub = getInvalidationScheduler().subscribe('all.visible', () => {
        allVisiblePublishes += 1
        void mockRefreshAccessToken(expiredToken)
      })

      visibility = 'visible'
      const { unmount } = render(
        createElement(MemoryRouter, null, createElement(NotificationRealtimeBridge)),
      )
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(useAppStore.getState().notificationStreamState).toBe('auth_blocked')
      expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
      expect(allVisiblePublishes).toBe(0)

      if (tabVisibility === 'hidden') {
        visibility = 'hidden'
        act(() => {
          document.dispatchEvent(new Event('visibilitychange'))
        })
      }

      // Sibling tab receives HTTP 429 and releases the competing attempt.
      await act(async () => {
        notifyAuthRefreshReleased(identity, attemptId)
        await Promise.resolve()
        await Promise.resolve()
      })

      // Stream transitions to `degraded` (backoff + visible-only fallback), but MUST NOT
      // synchronously publish `all.visible` or trigger protected REST refreshes before backoff!
      expect(useAppStore.getState().notificationStreamState).toBe('degraded')
      expect(allVisiblePublishes).toBe(0)
      expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      if (tabVisibility === 'hidden') {
        // Even after backoff elapses while hidden, hidden tab MUST NOT fetch or refresh!
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_000)
        })
        expect(allVisiblePublishes).toBe(0)
        expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1)
        expect(fetchMock).toHaveBeenCalledTimes(1)
      }

      unsub()
      unmount()
    }
  })
})
