import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import {
  getActiveLocalRefreshAttempt,
  isAuthCookieMutationInProgress,
  setAutoRefreshBlockedForReload,
  waitForAuthCookieMutationIdle,
} from '../api/authCookieLock'
import { AUTH_REFRESH_TIMEOUT_MS } from '../api/authRefresh'
import { markAuthRefreshUncertain } from '../auth/pendingAuthRefresh'

const RECOVERY_STATE_KEY = 'monexus:chunk-reload-state'
export const SAFE_RELOAD_WAIT_TIMEOUT_MS = AUTH_REFRESH_TIMEOUT_MS + 2_000
export const SAFE_RELOAD_TIMEOUT_MESSAGE =
  '登录状态正在同步，已暂缓自动刷新以保护其他设备。请稍后再试，或完成当前登录操作后手动刷新页面。'

const CHUNK_LOAD_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /loading (?:css )?chunk .* failed/i,
  /chunkloaderror/i,
]

export type SafeReloadStatus = 'idle' | 'waiting' | 'timed_out'

const LAZY_IMPORT_ERRORS = new WeakSet<object>()
let reloadTriggeredInThisDocument = false
let reloadWaitingInThisDocument = false
let pendingSafeReloadPromise: Promise<boolean> | null = null
let currentSafeReloadStatus: SafeReloadStatus = 'idle'
const safeReloadStatusListeners = new Set<(status: SafeReloadStatus) => void>()

function setSafeReloadStatus(next: SafeReloadStatus): void {
  if (currentSafeReloadStatus === next) return
  currentSafeReloadStatus = next
  for (const listener of safeReloadStatusListeners) {
    listener(next)
  }
}

export function getSafeReloadStatus(): SafeReloadStatus {
  return currentSafeReloadStatus
}

export function subscribeSafeReloadStatus(
  listener: (status: SafeReloadStatus) => void,
): () => void {
  safeReloadStatusListeners.add(listener)
  return () => {
    safeReloadStatusListeners.delete(listener)
  }
}

export class LazyImportError extends Error {
  readonly cause: unknown

  constructor(cause: unknown) {
    super(
      typeof cause === 'string' && cause
        ? cause
        : '页面模块初始化失败',
    )
    this.name = 'LazyImportError'
    this.cause = cause
  }
}

export type PreloadErrorKind = 'offline' | 'asset_missing' | 'evaluation_error'

export function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') return true
  return navigator.onLine
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false
  const name = typeof (error as { name?: unknown }).name === 'string' ? (error as { name: string }).name : ''
  const message =
    typeof error === 'string'
      ? error
      : typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : ''
  const combined = `${name} ${message}`.trim()
  if (!combined) return false
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(combined))
}

/**
 * Tags an error as originating from a rejected React.lazy dynamic import.
 * Wraps primitive rejections (e.g. `throw undefined` or `throw "boom"`) into a
 * real Error instance so RouteErrorBoundary can always identify them reliably.
 */
export function tagLazyImportError(error: unknown): Error | object {
  if (error && (typeof error === 'object' || typeof error === 'function')) {
    LAZY_IMPORT_ERRORS.add(error as object)
    return error as object
  }
  const wrapped = new LazyImportError(error)
  LAZY_IMPORT_ERRORS.add(wrapped)
  return wrapped
}

export function markAsLazyImportError(error: unknown): void {
  tagLazyImportError(error)
}

export function isLazyImportError(error: unknown): boolean {
  if (isChunkLoadError(error)) return true
  if (error instanceof LazyImportError) return true
  if (error && (typeof error === 'object' || typeof error === 'function') && LAZY_IMPORT_ERRORS.has(error as object)) {
    return true
  }
  return false
}

export function classifyPreloadError(event: Event, online: boolean = isBrowserOnline()): PreloadErrorKind {
  if (!online) return 'offline'
  const payload =
    (event as Event & { payload?: unknown; detail?: unknown }).payload
    ?? (event as Event & { detail?: unknown }).detail
  // Require positive evidence of a static asset/CSS download failure;
  // missing payload (e.g. `throw undefined`) or runtime evaluation errors never auto-reload.
  if (payload === undefined) return 'evaluation_error'
  return isChunkLoadError(payload) ? 'asset_missing' : 'evaluation_error'
}

interface StoredRecoveryMarker {
  pending: true
  at: number
}

function readRecoveryMarker(): StoredRecoveryMarker | null {
  const raw = window.sessionStorage.getItem(RECOVERY_STATE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRecoveryMarker>
    if (parsed.pending === true && typeof parsed.at === 'number' && Number.isFinite(parsed.at)) {
      return { pending: true, at: parsed.at }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Clears the persisted recovery marker ONLY after an actual lazy route module
 * resolves cleanly in a document that has NOT already triggered a reload.
 */
export function markChunkLoadSucceeded(): void {
  if (typeof window === 'undefined' || reloadTriggeredInThisDocument) return
  try {
    window.sessionStorage.removeItem(RECOVERY_STATE_KEY)
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Wraps React.lazy so:
 * 1) A resolved dynamic route with an actual default export clears any active
 *    reload-recovery marker (unless a reload has already been triggered in this document).
 * 2) A rejected dynamic import (including primitive rejections like `throw undefined`)
 *    is tagged/wrapped so RouteErrorBoundary offers a page reload rather than a
 *    futile subtree remount against React.lazy's cached rejection.
 */
export function lazyRoute<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    importer()
      .then((mod) => {
        if (!reloadTriggeredInThisDocument && mod && typeof mod.default !== 'undefined') {
          markChunkLoadSucceeded()
        }
        return mod
      })
      .catch((error) => {
        throw tagLazyImportError(error)
      }),
  )
}

/**
 * Safely reloads the page without interrupting an in-flight auth cookie
 * mutation (e.g. POST /api/auth/refresh). When no cookie mutation is running,
 * invokes `reload` synchronously. When a mutation is running, blocks any new
 * automatic refresh from entering, waits up to `timeoutMs` for the mutation to
 * finish, and reloads only after completion. If waiting times out, persists
 * uncertain-refresh protection and skips forced reload so manual UI takes over.
 */
export function safeReloadPage(
  reload: () => void = () => window.location.reload(),
  options?: { timeoutMs?: number; onTimeout?: () => void },
): Promise<boolean> {
  if (!isAuthCookieMutationInProgress()) {
    setSafeReloadStatus('idle')
    reload()
    return Promise.resolve(true)
  }

  if (pendingSafeReloadPromise) {
    if (options?.onTimeout) {
      return pendingSafeReloadPromise.then((reloaded) => {
        if (!reloaded) options.onTimeout?.()
        return reloaded
      })
    }
    return pendingSafeReloadPromise
  }

  const timeoutMs = options?.timeoutMs ?? SAFE_RELOAD_WAIT_TIMEOUT_MS
  setSafeReloadStatus('waiting')
  setAutoRefreshBlockedForReload(true)
  const waitPromise = waitForAuthCookieMutationIdle(timeoutMs)
    .then((outcome) => {
      if (outcome === 'idle') {
        setSafeReloadStatus('idle')
        reload()
        return true
      }

      // Only promote THIS tab's own in-flight refresh attempt (if any).
      // Never mutate another tab's pending marker or mark a refresh uncertain
      // when this tab was only waiting on a session-kind mutation (login/MFA).
      const localRefreshAttempt = getActiveLocalRefreshAttempt()
      if (localRefreshAttempt) {
        markAuthRefreshUncertain(localRefreshAttempt)
      }
      setAutoRefreshBlockedForReload(false)
      setSafeReloadStatus('timed_out')
      options?.onTimeout?.()
      return false
    })
    .finally(() => {
      if (pendingSafeReloadPromise === waitPromise) {
        pendingSafeReloadPromise = null
      }
    })

  pendingSafeReloadPromise = waitPromise
  return waitPromise
}

/**
 * After a release the old hashed chunks are gone, so lazy routes in an open tab
 * fail to import. Reload at most once per recovery chain when online and the
 * failure is confirmed to be a missing static asset (never on offline or module
 * evaluation errors). No URL or pathname is persisted to sessionStorage.
 *
 * Importantly, we do NOT call `event.preventDefault()` — keeping Vite's rejection
 * chain intact guarantees `lazyRoute` never enters `.then()` and clears the marker
 * before the browser finishes reloading (both for JS 404 and CSS preload 404).
 */
export function recoverFromPreloadError(
  event: Event,
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
  options?: { online?: boolean; timeoutMs?: number; onTimeout?: () => void },
): boolean {
  const kind = classifyPreloadError(event, options?.online)
  if (kind !== 'asset_missing') return false
  if (reloadTriggeredInThisDocument || reloadWaitingInThisDocument) return false

  try {
    const existing = readRecoveryMarker()
    if (existing?.pending) {
      return false
    }
    const marker: StoredRecoveryMarker = { pending: true, at: now }
    window.sessionStorage.setItem(RECOVERY_STATE_KEY, JSON.stringify(marker))
  } catch {
    // Without storage there is no loop guard; fall back to manual recovery UI.
    return false
  }
  reloadTriggeredInThisDocument = true
  if (!isAuthCookieMutationInProgress()) {
    reload()
    return true
  }

  reloadWaitingInThisDocument = true
  void safeReloadPage(reload, {
    timeoutMs: options?.timeoutMs,
    onTimeout: options?.onTimeout,
  }).finally(() => {
    reloadWaitingInThisDocument = false
  })
  return true
}

export function installChunkRecovery(
  options?: { reload?: () => void; timeoutMs?: number },
): () => void {
  const onPreloadError = (event: Event) => {
    recoverFromPreloadError(event, options?.reload, Date.now(), {
      timeoutMs: options?.timeoutMs,
    })
  }
  window.addEventListener('vite:preloadError', onPreloadError)
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError)
  }
}

export function _resetChunkRecoveryTestState(): void {
  reloadTriggeredInThisDocument = false
  reloadWaitingInThisDocument = false
  pendingSafeReloadPromise = null
  currentSafeReloadStatus = 'idle'
  safeReloadStatusListeners.clear()
  setAutoRefreshBlockedForReload(false)
}
