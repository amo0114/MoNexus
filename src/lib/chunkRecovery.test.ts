import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  classifyPreloadError,
  isChunkLoadError,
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

it('reloads once on a confirmed missing chunk and suppresses the import error', () => {
  const reload = vi.fn()
  const event = preloadEvent(new TypeError('Failed to fetch dynamically imported module: /assets/Orders-abc.js'))

  expect(recoverFromPreloadError(event, reload, 1_000_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(true)
})

it('falls back to manual recovery even on slow networks (>10s) until markChunkLoadSucceeded clears the marker', () => {
  const reload = vi.fn()
  expect(recoverFromPreloadError(preloadEvent(), reload, 1_000_000, { online: true })).toBe(true)

  // 45 seconds later on a slow connection: must still NOT loop reload
  const slowRepeat = preloadEvent(new Error('Unable to preload CSS for /assets/Orders-abc.css'))
  expect(recoverFromPreloadError(slowRepeat, reload, 1_045_000, { online: true })).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(slowRepeat.defaultPrevented).toBe(false)

  // Once a route loads successfully, the marker clears so a later release can recover again
  markChunkLoadSucceeded()
  const laterRelease = preloadEvent(new TypeError('Failed to fetch dynamically imported module: /assets/Orders-def.js'))
  expect(recoverFromPreloadError(laterRelease, reload, 1_060_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('recovers again for a much later release in the same tab even without explicit clear', () => {
  const reload = vi.fn()
  recoverFromPreloadError(preloadEvent(), reload, 1_000_000, { online: true })

  expect(recoverFromPreloadError(preloadEvent(), reload, 2_000_000, { online: true })).toBe(true)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('does not reload when offline or when payload is a module evaluation error', () => {
  const reload = vi.fn()
  const offlineEvent = preloadEvent(new TypeError('Failed to fetch dynamically imported module'))
  expect(classifyPreloadError(offlineEvent, false)).toBe('offline')
  expect(recoverFromPreloadError(offlineEvent, reload, 1_000_000, { online: false })).toBe(false)
  expect(reload).not.toHaveBeenCalled()

  const evalError = preloadEvent(new ReferenceError('window is not initialized'))
  expect(classifyPreloadError(evalError, true)).toBe('evaluation_error')
  expect(recoverFromPreloadError(evalError, reload, 1_000_000, { online: true })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
})

it('does not reload without session storage, avoiding an unguarded loop', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  const reload = vi.fn()
  const event = preloadEvent()

  expect(recoverFromPreloadError(event, reload, 1_000_000, { online: true })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(false)
})

it('classifies CSS preload and browser dynamic import errors accurately', () => {
  expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true)
  expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
  expect(isChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false)
})
