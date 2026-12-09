import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  classifyPreloadError,
  isChunkLoadError,
  isLazyImportError,
  lazyRoute,
  markAsLazyImportError,
  markChunkLoadSucceeded,
  recoverFromPreloadError,
} from './chunkRecovery'

beforeEach(() => { window.sessionStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

function preloadEvent(payload?: unknown): Event {
  const event = new Event('vite:preloadError', { cancelable: true })
  if (payload !== undefined) {
    Object.defineProperty(event, 'payload', { value: payload })
  }
  return event
}

const MISSING_CHUNK = () => new TypeError('Failed to fetch dynamically imported module: /assets/Orders-abc.js')

it('reloads once on a confirmed missing chunk and stores no URL/token path in sessionStorage', () => {
  const secretToken = 'reset-secret-token-xyz'
  window.history.replaceState(null, '', `/reset-password/${secretToken}`)
  const reload = vi.fn()
  const event = preloadEvent(MISSING_CHUNK())

  expect(recoverFromPreloadError(event, reload, 1_000_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(true)
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(secretToken)
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('reset-password')
  window.history.replaceState(null, '', '/')
})

it('does not loop reload even after 11+ minutes until a real lazy module resolves cleanly', () => {
  const reload = vi.fn()
  expect(recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_000, { online: true })).toBe(true)

  // Even 15 minutes later without a successful module load, never auto-reload again
  const lateRepeat = preloadEvent(new Error('Unable to preload CSS for /assets/Orders-abc.css'))
  expect(recoverFromPreloadError(lateRepeat, reload, 1_900_000, { online: true })).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(lateRepeat.defaultPrevented).toBe(false)

  // Once a lazy route actually resolves, the marker clears so a later release can recover again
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
  expect(event.defaultPrevented).toBe(false)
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

it('lazyRoute clears recovery marker on resolved import and tags rejected imports', async () => {
  const reload = vi.fn()
  recoverFromPreloadError(preloadEvent(MISSING_CHUNK()), reload, 1_000_000, { online: true })
  expect(window.sessionStorage.getItem('monexus:chunk-reload-state')).toBeTruthy()

  // React.lazy's _init throws the Suspense promise synchronously on first call
  const Ok = lazyRoute(() => Promise.resolve({ default: () => null }))
  const initOk = Ok as unknown as { _init: (p: unknown) => unknown; _payload: unknown }
  try {
    initOk._init(initOk._payload)
  } catch (thrown) {
    await thrown
  }
  expect(window.sessionStorage.getItem('monexus:chunk-reload-state')).toBeNull()

  const evalErr = new ReferenceError('module top-level throw')
  const Broken = lazyRoute(() => Promise.reject(evalErr))
  const initBroken = Broken as unknown as { _init: (p: unknown) => unknown; _payload: unknown }
  try {
    initBroken._init(initBroken._payload)
  } catch (thrown) {
    await Promise.resolve(thrown).catch(() => undefined)
  }
  expect(isLazyImportError(evalErr)).toBe(true)
})
