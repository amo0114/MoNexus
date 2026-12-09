import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

const RECOVERY_STATE_KEY = 'monexus:chunk-reload-state'

const CHUNK_LOAD_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /loading (?:css )?chunk .* failed/i,
  /chunkloaderror/i,
]

const LAZY_IMPORT_ERRORS = new WeakSet<object>()
let lastLazyImportRejectionAt = 0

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

export function markAsLazyImportError(error: unknown): void {
  lastLazyImportRejectionAt = Date.now()
  if (error && (typeof error === 'object' || typeof error === 'function')) {
    LAZY_IMPORT_ERRORS.add(error as object)
  }
}

export function isLazyImportError(error: unknown): boolean {
  if (isChunkLoadError(error)) return true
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
 * resolves cleanly (never on auth/permission pending placeholders). Stores no
 * URL path or token in sessionStorage.
 */
export function markChunkLoadSucceeded(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(RECOVERY_STATE_KEY)
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Wraps React.lazy so:
 * 1) A resolved dynamic route clears any active reload-recovery marker.
 * 2) A rejected dynamic import (whether network 404 or top-level module evaluation
 *    error) is tagged so RouteErrorBoundary offers a page reload rather than a
 *    futile subtree remount against React.lazy's cached rejection.
 */
export function lazyRoute<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    importer()
      .then((mod) => {
        markChunkLoadSucceeded()
        return mod
      })
      .catch((error) => {
        markAsLazyImportError(error)
        throw error
      }),
  )
}

/**
 * After a release the old hashed chunks are gone, so lazy routes in an open tab
 * fail to import. Reload at most once per recovery chain when online and the
 * failure is confirmed to be a missing static asset (never on offline or module
 * evaluation errors). No URL or pathname is persisted to sessionStorage.
 */
export function recoverFromPreloadError(
  event: Event,
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
  options?: { online?: boolean },
): boolean {
  const kind = classifyPreloadError(event, options?.online)
  if (kind !== 'asset_missing') return false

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
  event.preventDefault()
  reload()
  return true
}

export function installChunkRecovery() {
  window.addEventListener('vite:preloadError', (event) => {
    recoverFromPreloadError(event)
  })
}

export function _getLastLazyImportRejectionAt(): number {
  return lastLazyImportRejectionAt
}
