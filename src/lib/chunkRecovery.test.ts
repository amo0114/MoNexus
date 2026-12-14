import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetChunkRecoveryTestState,
  classifyPreloadError,
  isChunkLoadError,
  isLazyImportError,
  LazyImportError,
  lazyRoute,
  markAsLazyImportError,
  markChunkLoadSucceeded,
  recoverFromPreloadError,
  safeReloadPage,
} from './chunkRecovery'
import {
  isAutoRefreshBlockedForReload,
  registerActiveLocalRefreshAttempt,
  unregisterActiveLocalRefreshAttempt,
  withAuthCookieMutationLock,
} from '../api/authCookieLock'
import {
  beginPendingAuthRefresh,
  readPendingAuthRefresh,
} from '../auth/pendingAuthRefresh'

beforeEach(() => {
  window.sessionStorage.clear()
  window.localStorage.clear()
  _resetChunkRecoveryTestState()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  _resetChunkRecoveryTestState()
})

function preloadEvent(payload?: unknown): Event {
  const event = new Event('vite:preloadError', { cancelable: true })
  if (payload !== undefined) {
    Object.defineProperty(event, 'payload', { value: payload })
  }
  return event
}

const MISSING_CHUNK = () => new TypeError('Failed to fetch dynamically imported module: /assets/Orders-abc.js')

it('reloads once without calling preventDefault so Vite keeps rejection chain, and stores no URL/token path', () => {
  const secretToken = 'reset-secret-token-xyz'
  window.history.replaceState(null, '', `/reset-password/${secretToken}`)
  const reload = vi.fn()
  const event = preloadEvent(MISSING_CHUNK())

  expect(recoverFromPreloadError(event, reload, 1_000_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(false)
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(secretToken)
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('reset-password')

  // Even if another module resolves in the dying document before unload, marker MUST NOT be cleared
  markChunkLoadSucceeded()
  expect(window.sessionStorage.getItem('monexus:chunk-reload-state')).toBeTruthy()
  window.history.replaceState(null, '', '/')
})

it('does not loop reload after a reload document loads until a real lazy module resolves cleanly', () => {
  const reload = vi.fn()
  expect(recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_000, { online: true })).toBe(true)

  // Simulate fresh reloaded document (in-memory flag resets, sessionStorage marker persists)
  _resetChunkRecoveryTestState()

  // Even 15 minutes later without a successful module load, never auto-reload again
  const lateRepeat = preloadEvent(new Error('Unable to preload CSS for /assets/Orders-abc.css'))
  expect(recoverFromPreloadError(lateRepeat, reload, 1_900_000, { online: true })).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)

  // Once a lazy route actually resolves in the new document, the marker clears so a later release can recover again
  markChunkLoadSucceeded()
  const laterRelease = preloadEvent(MISSING_CHUNK())
  expect(recoverFromPreloadError(laterRelease, reload, 1_950_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('does not reload when offline, when payload is missing/undefined, or on module evaluation errors', () => {
  const reload = vi.fn()
  const offlineEvent = preloadEvent(MISSING_CHUNK())
  expect(classifyPreloadError(offlineEvent, false)).toBe('offline')
  expect(recoverFromPreloadError(offlineEvent, reload, 1_000_000, { online: false })).toBe(false)

  const missingPayload = preloadEvent()
  expect(classifyPreloadError(missingPayload, true)).toBe('evaluation_error')
  expect(recoverFromPreloadError(missingPayload, reload, 1_000_000, { online: true })).toBe(false)

  const evalError = preloadEvent(new ReferenceError('window is not initialized'))
  expect(classifyPreloadError(evalError, true)).toBe('evaluation_error')
  expect(recoverFromPreloadError(evalError, reload, 1_000_000, { online: true })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
})

it('does not reload without session storage, avoiding an unguarded loop', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  const reload = vi.fn()
  const event = preloadEvent(MISSING_CHUNK())

  expect(recoverFromPreloadError(event, reload, 1_000_000, { online: true })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
})

it('classifies CSS preload, browser dynamic import errors, and tagged lazy import evaluation errors', () => {
  expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true)
  expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
  const runtimeErr = new ReferenceError('top-level module init crash')
  expect(isChunkLoadError(runtimeErr)).toBe(false)
  expect(isLazyImportError(runtimeErr)).toBe(false)
  markAsLazyImportError(runtimeErr)
  expect(isLazyImportError(runtimeErr)).toBe(true)
})

it('lazyRoute clears recovery marker on valid resolved module and wraps primitive rejections like throw undefined', async () => {
  const reload = vi.fn()
  recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_000, { online: true })
  // Simulate reloaded document
  _resetChunkRecoveryTestState()
  expect(window.sessionStorage.getItem('monexus:chunk-reload-state')).toBeTruthy()

  // Resolved module clears recovery marker
  const Ok = lazyRoute(() => Promise.resolve({ default: () => null }))
  const initOk = Ok as unknown as { _init: (p: unknown) => unknown; _payload: unknown }
  try {
    initOk._init(initOk._payload)
  } catch (thrown) {
    await thrown
  }
  expect(window.sessionStorage.getItem('monexus:chunk-reload-state')).toBeNull()

  // Primitive rejection (`throw undefined`) is wrapped into LazyImportError so RouteErrorBoundary detects it
  const PrimitiveBroken = lazyRoute(() => Promise.reject(undefined))
  const initBroken = PrimitiveBroken as unknown as { _init: (p: unknown) => unknown; _payload: unknown }
  let captured: unknown = null
  try {
    initBroken._init(initBroken._payload)
  } catch (thrown) {
    await Promise.resolve(thrown).catch((e) => { captured = e })
  }
  // Access the settled payload rejection via a second _init call
  try {
    initBroken._init(initBroken._payload)
  } catch (thrown) {
    captured = thrown
  }
  expect(captured).toBeInstanceOf(LazyImportError)
  expect(isLazyImportError(captured)).toBe(true)
})

it('delays reload while an auth cookie mutation is in flight, blocks new auto-refresh, and deduplicates repeat preload errors', async () => {
  let finishRefresh!: () => void
  const refreshGate = new Promise<void>((resolve) => { finishRefresh = resolve })
  const inFlightRefresh = withAuthCookieMutationLock(
    () => refreshGate,
    { kind: 'refresh' },
  )

  const reload = vi.fn()
  expect(recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_000, { online: true })).toBe(true)
  // Duplicate preload error while waiting must be ignored.
  expect(recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_050, { online: true })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
  expect(isAutoRefreshBlockedForReload()).toBe(true)

  finishRefresh()
  await inFlightRefresh
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
})

it('persists uncertain protection only for this tab active refresh attempt on timeout and never mutates another tab marker during session waits', async () => {
  vi.useFakeTimers()

  // Case 1: waiting on a `session` mutation while another tab holds a pending refresh marker
  // must NOT mark the other tab's refresh as uncertain on timeout.
  let finishSession!: () => void
  const sessionGate = new Promise<void>((resolve) => { finishSession = resolve })
  const inFlightSession = withAuthCookieMutationLock(
    () => sessionGate,
    { kind: 'session' },
  )
  const otherTabMarker = beginPendingAuthRefresh({ userId: 702, sessionId: 'session-other-tab' })!
  const reload1 = vi.fn()
  const onTimeout1 = vi.fn()

  const waitSession = safeReloadPage(reload1, { timeoutMs: 1_000, onTimeout: onTimeout1 })
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(waitSession).resolves.toBe(false)
  expect(reload1).not.toHaveBeenCalled()
  expect(onTimeout1).toHaveBeenCalledTimes(1)
  expect(readPendingAuthRefresh()?.attemptId).toBe(otherTabMarker.attemptId)
  expect(readPendingAuthRefresh()?.phase).toBe('pending')

  finishSession()
  await inFlightSession
  window.localStorage.clear()

  // Case 2: waiting on THIS tab's active local refresh attempt promotes ONLY that attempt to uncertain.
  let finishRefresh!: () => void
  const refreshGate = new Promise<void>((resolve) => { finishRefresh = resolve })
  const localAttempt = beginPendingAuthRefresh({ userId: 701, sessionId: 'session-stuck-reload' })!
  const inFlightRefresh = withAuthCookieMutationLock(
    async () => {
      registerActiveLocalRefreshAttempt(localAttempt)
      try {
        await refreshGate
      } finally {
        unregisterActiveLocalRefreshAttempt(localAttempt)
      }
    },
    { kind: 'refresh' },
  )
  await Promise.resolve()

  const reload = vi.fn()
  const onTimeout = vi.fn()

  const waitResult = safeReloadPage(reload, { timeoutMs: 2_000, onTimeout })
  await vi.advanceTimersByTimeAsync(2_000)
  await expect(waitResult).resolves.toBe(false)

  expect(reload).not.toHaveBeenCalled()
  expect(onTimeout).toHaveBeenCalledTimes(1)
  expect(readPendingAuthRefresh()?.phase).toBe('uncertain')
  expect(isAutoRefreshBlockedForReload()).toBe(false)

  finishRefresh()
  await inFlightRefresh
})
