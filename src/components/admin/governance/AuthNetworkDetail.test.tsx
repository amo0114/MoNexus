import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthNetworkDetail } from './AuthNetworkDetail'
import * as governanceApi from '../../../api/governance'
import {
  ADMIN_CAPABILITIES_BROADCAST_CHANNEL,
  ADMIN_CAPABILITIES_CHANGED_EVENT,
  useCapabilitiesStore,
} from '../../../stores/adminCapabilities'
import { useAppStore } from '../../../stores/appStore'
import { useAuthStore } from '../../../stores/authStore'
import { forbiddenError, fx, httpError } from '../../../test/governanceFixtures'
import type { GVSessionNetworkDetail } from '../../../types/governance'

vi.mock('../../../api/governance', () => ({
  getAdminCapabilities: vi.fn(),
  getAdminUserSessionNetwork: vi.fn(),
  getAdminUserSecurityEventNetwork: vi.fn(),
}))

const api = vi.mocked(governanceApi)

function signInAdmin(id = 1, sessionId = 'admin-s1', authEpoch = 1, accessToken = 'admin-tok-1') {
  useAuthStore.setState({
    user: { id, email: `admin${id}@example.invalid`, role: 'admin', status: '正常', points: 0, merchant: null },
    sessionId,
    authEpoch,
    accessToken,
    isLoggedIn: true,
  })
}

function capsWith(permissions: Array<'users.read' | 'audit.details.read' | 'users.network.read'>) {
  return { ...fx.capabilitiesOperator(), permissions }
}

function setDocumentVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
  useAppStore.setState({ toasts: [] })
  useCapabilitiesStore.setState({ identity: null, state: { status: 'idle' }, deferredRevalidate: null })
  api.getAdminCapabilities.mockResolvedValue(
    capsWith(['users.read', 'audit.details.read', 'users.network.read']),
  )
  signInAdmin()
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
  vi.restoreAllMocks()
})

describe('AuthNetworkDetail', () => {
  it('makes no network request when allowed=false and displays forbidden notice', () => {
    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId="11111111-1111-4111-8111-111111111111"
        allowed={false}
        onClose={() => {}}
      />,
    )
    expect(api.getAdminUserSessionNetwork).not.toHaveBeenCalled()
    expect(screen.getByTestId('governance-forbidden')).toBeInTheDocument()
  })

  it('renders full IPv4/IPv6, IPv6 /56, geo/ASN, truncated UA badge, and XSS strings safely as text', async () => {
    const xssUa = '<img src=x onerror="window.__xss=1"> SyntheticAgent/2.0'
    const detail = fx.sessionNetworkDetail()
    detail.latest!.userAgent = xssUa
    detail.latest!.userAgentTruncated = true
    api.getAdminUserSessionNetwork.mockResolvedValue(detail)

    const storageBefore = JSON.stringify({ ...localStorage })
    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        onClose={() => {}}
      />,
    )

    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
    expect(screen.getByTestId('network-geo-login')).toHaveTextContent('SG / Central Singapore / Singapore')
    expect(screen.getByTestId('network-asn-login')).toHaveTextContent('AS13335 · Example Transit Network')
    expect(screen.getByTestId('network-ip-latest')).toHaveTextContent('2001:db8:abcd:12::1')
    expect(screen.getByTestId('network-ipv6-prefix-latest')).toHaveTextContent('2001:db8:abcd::/56')
    expect(screen.getByTestId('network-geo-latest')).toHaveTextContent('未提供')
    expect(screen.getByTestId('network-asn-latest')).toHaveTextContent('未提供')
    expect(screen.getByTestId('network-ua-truncated-latest')).toHaveTextContent('已截断')
    expect(screen.getByTestId('network-ua-latest').textContent).toBe(xssUa)
    expect(screen.getByTestId('network-ua-latest').querySelector('img')).toBeNull()
    const storageAfter = JSON.stringify({ ...localStorage })
    expect(storageAfter).toBe(storageBefore)
    expect(storageAfter).not.toContain('203.0.113.42')
    expect(storageAfter).not.toContain('2001:db8:abcd:12::1')
    expect(storageAfter).not.toContain('SyntheticAgent/2.0')
    expect(sessionStorage.length).toBe(0)
  })

  it('copies IP, IPv6 /56, and UA on user click without echoing sensitive values in toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValue(detail)

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        onClose={() => {}}
      />,
    )

    await screen.findByTestId('network-ip-login')
    fireEvent.click(screen.getByRole('button', { name: '复制首次登录网络完整 IP' }))
    fireEvent.click(screen.getByRole('button', { name: '复制最近续签网络 IPv6 /56' }))
    fireEvent.click(screen.getByRole('button', { name: '复制首次登录网络完整 User-Agent' }))

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3))
    expect(writeText).toHaveBeenNthCalledWith(1, '203.0.113.42')
    expect(writeText).toHaveBeenNthCalledWith(2, '2001:db8:abcd::/56')
    expect(writeText).toHaveBeenNthCalledWith(3, detail.login!.userAgent)

    const toastMessages = useAppStore.getState().toasts.map((t) => t.message).join(' | ')
    expect(toastMessages).not.toContain('203.0.113.42')
    expect(toastMessages).not.toContain('2001:db8:abcd::/56')
    expect(toastMessages).not.toContain('Mozilla/5.0')
  })

  it('aborts and drops delayed responses when switching userId, losing permission, logging out, or closing', async () => {
    let resolveA!: (value: GVSessionNetworkDetail) => void
    const signals: Array<AbortSignal | undefined> = []
    api.getAdminUserSessionNetwork
      .mockImplementationOnce((_uid, _sid, signal) => {
        signals.push(signal as AbortSignal | undefined)
        return new Promise((r) => { resolveA = r })
      })
      .mockImplementationOnce((_uid, _sid, signal) => {
        signals.push(signal as AbortSignal | undefined)
        return Promise.resolve(fx.sessionNetworkUnavailable())
      })

    const onClose = vi.fn()
    const { rerender } = render(
      <AuthNetworkDetail
        kind="session"
        userId={10}
        sessionId="11111111-1111-4111-8111-111111111111"
        allowed={true}
        onClose={onClose}
      />,
    )

    rerender(
      <AuthNetworkDetail
        kind="session"
        userId={20}
        sessionId="22222222-2222-4222-8222-222222222222"
        allowed={true}
        onClose={onClose}
      />,
    )
    expect(signals[0]?.aborted).toBe(true)
    expect(await screen.findByTestId('network-unavailable-notice')).toBeInTheDocument()

    // Late resolution for user 10 must never paint user 10's IP into user 20's panel.
    await act(async () => {
      resolveA(fx.sessionNetworkDetail())
    })
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()

    // Load a populated response, then lose permission -> state wiped immediately.
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(fx.sessionNetworkDetail())
    rerender(
      <AuthNetworkDetail
        kind="session"
        userId={30}
        sessionId="11111111-1111-4111-8111-111111111111"
        allowed={true}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    rerender(
      <AuthNetworkDetail
        kind="session"
        userId={30}
        sessionId="11111111-1111-4111-8111-111111111111"
        allowed={false}
        onClose={onClose}
      />,
    )
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
    expect(screen.getByTestId('governance-forbidden')).toBeInTheDocument()

    // Reload, then logout -> sensitive info wiped immediately.
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(fx.sessionNetworkDetail())
    rerender(
      <AuthNetworkDetail
        kind="session"
        userId={30}
        sessionId="11111111-1111-4111-8111-111111111111"
        allowed={true}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    act(() => {
      useAuthStore.setState({ user: null, sessionId: null, isLoggedIn: false })
    })
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '收起完整网络信息' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('handles security event detail, 403 forbidden, and 404 not found distinctly', async () => {
    const eventDetail = fx.securityEventNetworkDetail()
    api.getAdminUserSecurityEventNetwork.mockResolvedValueOnce(eventDetail)

    const { rerender } = render(
      <AuthNetworkDetail
        kind="securityEvent"
        userId={42}
        eventId={901}
        allowed={true}
        onClose={() => {}}
      />,
    )

    expect(await screen.findByTestId('network-ip-event')).toHaveTextContent('198.51.100.77')
    expect(screen.getByTestId('network-ua-event')).toHaveTextContent('SyntheticReplayClient/1.0')

    api.getAdminUserSecurityEventNetwork.mockRejectedValueOnce(forbiddenError())
    rerender(
      <AuthNetworkDetail
        kind="securityEvent"
        userId={42}
        eventId={902}
        allowed={true}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByTestId('governance-forbidden')).toBeInTheDocument()

    api.getAdminUserSecurityEventNetwork.mockRejectedValueOnce(httpError(404, { error: { code: 'NOT_FOUND', message: '不存在' } }))
    rerender(
      <AuthNetworkDetail
        kind="securityEvent"
        userId={42}
        eventId={903}
        allowed={true}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText('记录不存在')).toBeInTheDocument()
  })

  it('revalidates on window focus and collapses immediately when remote admin revokes users.network.read', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    // Another super admin remotely revokes `users.network.read` while local identity & props stay unchanged.
    api.getAdminCapabilities.mockResolvedValueOnce(capsWith(['users.read']))
    fireEvent(window, new Event('focus'))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
    const capState = useCapabilitiesStore.getState().state
    expect(capState.status).toBe('ready')
    if (capState.status === 'ready') {
      expect(capState.capabilities.permissions).not.toContain('users.network.read')
    }
  })

  it('fails closed and collapses expanded plaintext when capability revalidation fails or permission-change signal fires', async () => {
    const detail = fx.securityEventNetworkDetail()
    api.getAdminUserSecurityEventNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="securityEvent"
        userId={42}
        eventId={detail.eventId}
        allowed={true}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-event')).toHaveTextContent('198.51.100.77')

    api.getAdminCapabilities.mockRejectedValueOnce(forbiddenError())
    fireEvent(window, new Event(ADMIN_CAPABILITIES_CHANGED_EVENT))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('198.51.100.77')).not.toBeInTheDocument()
  })

  it('auto-collapses and wipes visible plaintext once the bounded display TTL elapses', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        displayTtlMs={40}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 1000 })
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
  })

  it('stops periodic polling when snapshot is unavailable and performs zero capability requests while hidden', async () => {
    const channels: Array<{ onmessage: ((ev: MessageEvent) => void) | null; closed: boolean }> = []
    class MockBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null
      closed = false
      constructor(public readonly name: string) {
        channels.push(this)
      }
      postMessage() {}
      close() {
        this.closed = true
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)

    const unavailable = fx.sessionNetworkUnavailable()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(unavailable)

    const { unmount } = render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={unavailable.sessionId}
        allowed={true}
        revalidateIntervalMs={100}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByTestId('network-unavailable-notice')).toBeInTheDocument()

    vi.useFakeTimers()
    // Even while visible, `unavailable` has no sensitive plaintext and no in-flight detail fetch -> zero periodic polling.
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(api.getAdminCapabilities).not.toHaveBeenCalled()

    // While hidden, timers, focus, custom events, and BroadcastChannel must all produce ZERO requests.
    act(() => {
      setDocumentVisibility('hidden')
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
      fireEvent(window, new Event('focus'))
      fireEvent(window, new Event(ADMIN_CAPABILITIES_CHANGED_EVENT))
      for (const ch of channels) {
        if (ch.name === ADMIN_CAPABILITIES_BROADCAST_CHANNEL && !ch.closed) {
          ch.onmessage?.(new MessageEvent('message', { data: { at: Date.now() } }))
        }
      }
    })
    expect(api.getAdminCapabilities).not.toHaveBeenCalled()

    unmount()
    expect(channels.every((ch) => ch.closed)).toBe(true)
    vi.unstubAllGlobals()
  })

  it('wipes plaintext immediately on tab hide and revalidates in foreground before allowing re-view', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={100}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    // Hide the tab: plaintext must vanish immediately and zero background revalidations may occur.
    vi.useFakeTimers()
    act(() => {
      setDocumentVisibility('hidden')
    })
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
    expect(screen.getByTestId('network-hidden-paused-notice')).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(500)
      fireEvent(window, new Event(ADMIN_CAPABILITIES_CHANGED_EVENT))
    })
    expect(api.getAdminCapabilities).not.toHaveBeenCalled()
    vi.useRealTimers()

    // Return to foreground: hold capability revalidation pending first so button stays disabled until verified.
    let resolveCaps!: (value: ReturnType<typeof capsWith>) => void
    api.getAdminCapabilities.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCaps = resolve }),
    )
    act(() => {
      setDocumentVisibility('visible')
    })

    expect(api.getAdminCapabilities).toHaveBeenCalledTimes(1)
    const resumeBtn = screen.getByRole('button', { name: '正在校验权限…' })
    expect(resumeBtn).toBeDisabled()

    await act(async () => {
      resolveCaps(capsWith(['users.read', 'audit.details.read', 'users.network.read']))
    })

    const reloadBtn = await screen.findByRole('button', { name: '重新查看' })
    expect(reloadBtn).toBeEnabled()
    expect(onClose).not.toHaveBeenCalled()

    // Explicit click re-fetches plaintext cleanly.
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    fireEvent.click(reloadBtn)
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
  })

  it('collapses on foreground return when permission was revoked while hidden, and cleans up across repeat mounts', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    const first = render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    act(() => {
      setDocumentVisibility('hidden')
    })
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()

    api.getAdminCapabilities.mockResolvedValueOnce(capsWith(['users.read']))
    act(() => {
      setDocumentVisibility('visible')
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    first.unmount()

    // After unmount, events must not trigger stale revalidations.
    api.getAdminCapabilities.mockClear()
    fireEvent(window, new Event('focus'))
    fireEvent(window, new Event(ADMIN_CAPABILITIES_CHANGED_EVENT))
    expect(api.getAdminCapabilities).not.toHaveBeenCalled()

    // Remounting attaches exactly one fresh listener set (no duplicate calls).
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onCloseSecond = vi.fn()
    const second = render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onCloseSecond}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    api.getAdminCapabilities.mockResolvedValueOnce(
      capsWith(['users.read', 'audit.details.read', 'users.network.read']),
    )
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(api.getAdminCapabilities).toHaveBeenCalledTimes(1))
    expect(onCloseSecond).not.toHaveBeenCalled()
    second.unmount()
  })

  it('aborts pre-hide capability revalidation with skipAuthRefresh and requires a fresh generation on rapid resume (R3-P2-1 / R3-P2-2)', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    // Start a pre-hide capability revalidation via window focus and hold it pending.
    let resolvePreHide!: (value: ReturnType<typeof capsWith>) => void
    let capturedPreHideOpts: { signal?: AbortSignal; skipAuthRefresh?: boolean } | undefined
    api.getAdminCapabilities.mockImplementationOnce((opts) => {
      capturedPreHideOpts = opts as { signal?: AbortSignal; skipAuthRefresh?: boolean } | undefined
      return new Promise((resolve) => { resolvePreHide = resolve })
    })

    fireEvent(window, new Event('focus'))
    expect(api.getAdminCapabilities).toHaveBeenCalledTimes(1)
    expect(capturedPreHideOpts?.signal).toBeInstanceOf(AbortSignal)
    expect(capturedPreHideOpts?.signal?.aborted).toBe(false)
    expect(capturedPreHideOpts?.skipAuthRefresh).toBe(true)

    // Hide the tab while pre-hide revalidation is still in flight -> signal MUST abort immediately.
    act(() => {
      setDocumentVisibility('hidden')
    })
    expect(capturedPreHideOpts?.signal?.aborted).toBe(true)
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
    expect(screen.getByTestId('network-hidden-paused-notice')).toBeInTheDocument()

    // Rapidly return to foreground BEFORE the pre-hide promise settles -> MUST issue a brand-new 2nd request!
    let resolveResume!: (value: ReturnType<typeof capsWith>) => void
    let capturedResumeOpts: { signal?: AbortSignal; skipAuthRefresh?: boolean } | undefined
    api.getAdminCapabilities.mockImplementationOnce((opts) => {
      capturedResumeOpts = opts as { signal?: AbortSignal; skipAuthRefresh?: boolean } | undefined
      return new Promise((resolve) => { resolveResume = resolve })
    })

    act(() => {
      setDocumentVisibility('visible')
    })
    expect(api.getAdminCapabilities).toHaveBeenCalledTimes(2)
    expect(capturedResumeOpts?.signal).toBeInstanceOf(AbortSignal)
    expect(capturedResumeOpts?.signal?.aborted).toBe(false)
    expect(capturedResumeOpts?.skipAuthRefresh).toBe(true)
    expect(screen.getByRole('button', { name: '正在校验权限…' })).toBeDisabled()

    // Even if the stale pre-hide promise ignores abort and resolves with old full permissions,
    // it MUST NOT unlock the button or overwrite newer store state.
    await act(async () => {
      resolvePreHide(capsWith(['users.read', 'audit.details.read', 'users.network.read']))
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: '正在校验权限…' })).toBeDisabled()
    expect(onClose).not.toHaveBeenCalled()

    // Now the fresh foreground resume request resolves with revoked permission -> collapses immediately!
    await act(async () => {
      resolveResume(capsWith(['users.read']))
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const finalState = useCapabilitiesStore.getState().state
    expect(finalState.status).toBe('ready')
    if (finalState.status === 'ready') {
      expect(finalState.capabilities.permissions).toEqual(['users.read'])
    }
  })

  it('locks the re-view button even when hidden and visible events occur within the same React batch (R4-2)', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)

    let resolveResume!: (value: ReturnType<typeof capsWith>) => void
    api.getAdminCapabilities.mockImplementationOnce(
      () => new Promise((resolve) => { resolveResume = resolve }),
    )

    // Fire hidden AND visible inside the EXACT SAME React batch (no intermediate render).
    act(() => {
      setDocumentVisibility('hidden')
      setDocumentVisibility('visible')
    })

    expect(api.getAdminCapabilities).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('203.0.113.42')).not.toBeInTheDocument()
    const lockedBtn = screen.getByRole('button', { name: '正在校验权限…' })
    expect(lockedBtn).toBeDisabled()
    fireEvent.click(lockedBtn)
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveResume(capsWith(['users.read', 'audit.details.read', 'users.network.read']))
    })
    expect(await screen.findByRole('button', { name: '重新查看' })).toBeEnabled()
  })

  it('closes detail on expired-token 401 during resume without poisoning global capabilities store, and retries visible detail 401 once token refreshes (R4-1 / R4-4)', async () => {
    const detail = fx.sessionNetworkDetail()
    useCapabilitiesStore.setState({
      identity: '1:admin-s1:1',
      state: { status: 'ready', capabilities: capsWith(['users.read', 'audit.details.read', 'users.network.read']) },
      deferredRevalidate: null,
    })
    api.getAdminUserSessionNetwork.mockResolvedValueOnce(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')

    act(() => {
      setDocumentVisibility('hidden')
    })

    // Return to foreground while accessToken is expired -> skipAuthRefresh 401 closes detail
    // without flipping global useCapabilitiesStore to `error`.
    api.getAdminCapabilities.mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
    act(() => {
      setDocumentVisibility('visible')
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(useCapabilitiesStore.getState().state.status).toBe('ready')
    expect(useCapabilitiesStore.getState().deferredRevalidate).toEqual({
      identity: '1:admin-s1:1',
      staleToken: 'admin-tok-1',
    })

    // Separate mount: visible detail request hits 401 (with skipAuthRefresh in API layer),
    // shows retryable state, and retries cleanly once foreground token refresh updates store.
    api.getAdminUserSessionNetwork
      .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
      .mockResolvedValueOnce(detail)

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText(/登录凭证已过期或正在刷新/)).toBeInTheDocument()

    act(() => {
      useAuthStore.setState({ accessToken: 'admin-tok-2' })
    })
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
  })

  it('clears 401 waiting-for-refresh state on hide for both session and security-event details so foreground refresh never auto-reveals plaintext before revalidation and explicit click (R5-1)', async () => {
    const sessionDetail = fx.sessionNetworkDetail()
    const eventDetail = fx.securityEventNetworkDetail()

    for (const kind of ['session', 'securityEvent'] as const) {
      vi.clearAllMocks()
      useAuthStore.setState({ accessToken: 'admin-tok-r51-stale' })
      useCapabilitiesStore.setState({
        identity: '1:admin-s1:1',
        state: { status: 'ready', capabilities: capsWith(['users.read', 'audit.details.read', 'users.network.read']) },
        deferredRevalidate: null,
      })

      if (kind === 'session') {
        api.getAdminUserSessionNetwork
          .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
          .mockResolvedValueOnce(sessionDetail)
      } else {
        api.getAdminUserSecurityEventNetwork
          .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } }))
          .mockResolvedValueOnce(eventDetail)
      }

      const detailApi = kind === 'session'
        ? api.getAdminUserSessionNetwork
        : api.getAdminUserSecurityEventNetwork

      const { unmount } = render(
        kind === 'session' ? (
          <AuthNetworkDetail
            kind="session"
            userId={42}
            sessionId={sessionDetail.sessionId}
            allowed={true}
            revalidateIntervalMs={0}
            onClose={() => {}}
          />
        ) : (
          <AuthNetworkDetail
            kind="securityEvent"
            userId={42}
            eventId={eventDetail.eventId}
            allowed={true}
            revalidateIntervalMs={0}
            onClose={() => {}}
          />
        ),
      )

      // Initial 401 completes (loading=false, no plaintext, waitingTokenRefresh armed).
      expect(await screen.findByText(/登录凭证已过期或正在刷新/)).toBeInTheDocument()
      expect(detailApi).toHaveBeenCalledTimes(1)

      // Hide tab -> MUST clear 401 waiting state and transition to hiddenPaused.
      act(() => {
        setDocumentVisibility('hidden')
      })
      expect(screen.getByTestId('network-hidden-paused-notice')).toBeInTheDocument()

      // Return to foreground with capability revalidation held pending while Track 1 refreshes token.
      let resolveResume!: (value: ReturnType<typeof capsWith>) => void
      api.getAdminCapabilities.mockImplementationOnce(
        () => new Promise((resolve) => { resolveResume = resolve }),
      )
      act(() => {
        setDocumentVisibility('visible')
      })
      act(() => {
        useAuthStore.setState({ accessToken: 'admin-tok-r51-fresh' })
      })

      // Zero automatic detail GETs, no plaintext rendered while permission check is pending!
      expect(detailApi).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('network-ip-login')).not.toBeInTheDocument()
      expect(screen.queryByTestId('network-ip-event')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '正在校验权限…' })).toBeDisabled()

      // Even after permission revalidation finishes, plaintext still requires an explicit click.
      await act(async () => {
        resolveResume(capsWith(['users.read', 'audit.details.read', 'users.network.read']))
      })
      expect(detailApi).toHaveBeenCalledTimes(1)
      const reloadBtn = await screen.findByRole('button', { name: '重新查看' })
      expect(reloadBtn).toBeEnabled()

      fireEvent.click(reloadBtn)
      if (kind === 'session') {
        expect(await screen.findByTestId('network-ip-login')).toHaveTextContent(sessionDetail.login!.ip!)
      } else {
        expect(await screen.findByTestId('network-ip-event')).toHaveTextContent(eventDetail.network!.ip!)
      }
      expect(detailApi).toHaveBeenCalledTimes(2)
      unmount()
    }
  })

  it('caps automatic 401 retries to at most one per explicit view intent across both post-401 and in-flight token updates (R5-3)', async () => {
    const detail = fx.sessionNetworkDetail()

    // Case 1: Post-401 token changes -> initial GET (401) + 1 auto-retry (401) -> stops at 2 GETs across further token changes.
    api.getAdminUserSessionNetwork
      .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired-1' } }))
      .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired-2' } }))
      .mockResolvedValueOnce(detail)

    const { unmount } = render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText(/登录凭证已过期或正在刷新/)).toBeInTheDocument()
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)

    // First token change triggers the single automatic retry -> also returns 401.
    await act(async () => {
      useAuthStore.setState({ accessToken: 'admin-tok-r53-2' })
    })
    expect(await screen.findByText(/请重新登录后点击重试/)).toBeInTheDocument()
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(2)

    // Subsequent token changes MUST NOT trigger further automatic retries.
    await act(async () => {
      useAuthStore.setState({ accessToken: 'admin-tok-r53-3' })
    })
    await act(async () => {
      useAuthStore.setState({ accessToken: 'admin-tok-r53-4' })
    })
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(2)

    // Explicit manual retry starts a fresh view intent and succeeds.
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(3)
    unmount()

    // Case 2: In-flight token change recursive branch also consumes the single auto-retry budget.
    vi.clearAllMocks()
    useAuthStore.setState({ accessToken: 'admin-tok-inflight-1' })
    let rejectFirst!: (err: unknown) => void
    api.getAdminUserSessionNetwork
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectFirst = rej }))
      .mockRejectedValueOnce(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired-retry' } }))

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={() => {}}
      />,
    )
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)

    // Token rotates while first GET is still in flight, then first GET rejects with 401 ->
    // triggers 1 auto-retry which also rejects with 401.
    await act(async () => {
      useAuthStore.setState({ accessToken: 'admin-tok-inflight-2' })
      rejectFirst(httpError(401, { error: { code: 'UNAUTHENTICATED', message: 'expired-first' } }))
    })
    expect(await screen.findByText(/请重新登录后点击重试/)).toBeInTheDocument()
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(2)

    await act(async () => {
      useAuthStore.setState({ accessToken: 'admin-tok-inflight-3' })
    })
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(2)
  })

  it('blocks pre-commit clicks on an already-enabled re-view button during a second rapid hidden->visible cycle (R5-4)', async () => {
    const detail = fx.sessionNetworkDetail()
    api.getAdminUserSessionNetwork.mockResolvedValue(detail)
    const onClose = vi.fn()

    render(
      <AuthNetworkDetail
        kind="session"
        userId={42}
        sessionId={detail.sessionId}
        allowed={true}
        revalidateIntervalMs={0}
        onClose={onClose}
      />,
    )
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)

    // First hide->visible completes so an enabled "重新查看" button exists in the DOM.
    api.getAdminCapabilities.mockResolvedValueOnce(
      capsWith(['users.read', 'audit.details.read', 'users.network.read']),
    )
    act(() => {
      setDocumentVisibility('hidden')
      setDocumentVisibility('visible')
    })
    const existingReloadBtn = await screen.findByRole('button', { name: '重新查看' })
    expect(existingReloadBtn).toBeEnabled()

    // Second rapid hidden->visible + direct pre-commit click inside the SAME React batch
    // while the second capability revalidation promise is still pending!
    let resolveSecondResume!: (value: ReturnType<typeof capsWith>) => void
    api.getAdminCapabilities.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSecondResume = resolve }),
    )
    act(() => {
      setDocumentVisibility('hidden')
      setDocumentVisibility('visible')
      existingReloadBtn.click()
    })

    // Synchronous ref lock MUST block fetchDetail before React commits `disabled={true}`!
    expect(api.getAdminCapabilities).toHaveBeenCalledTimes(2)
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('network-ip-login')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '正在校验权限…' })).toBeDisabled()

    await act(async () => {
      resolveSecondResume(capsWith(['users.read', 'audit.details.read', 'users.network.read']))
    })
    const unlockedBtn = await screen.findByRole('button', { name: '重新查看' })
    expect(unlockedBtn).toBeEnabled()
    fireEvent.click(unlockedBtn)
    expect(await screen.findByTestId('network-ip-login')).toHaveTextContent('203.0.113.42')
    expect(api.getAdminUserSessionNetwork).toHaveBeenCalledTimes(2)
  })
})
