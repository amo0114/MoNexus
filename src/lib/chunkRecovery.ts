const RECOVERY_STATE_KEY = 'monexus:chunk-reload-state'
// Persists across reloads until markChunkLoadSucceeded() clears it (or this ceiling expires),
// preventing slow-network loops that take longer than a few seconds.
const MAX_RECOVERY_HOLD_MS = 10 * 60 * 1000

const CHUNK_LOAD_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /loading (?:css )?chunk .* failed/i,
  /chunkloaderror/i,
]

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

export function classifyPreloadError(event: Event, online: boolean = isBrowserOnline()): PreloadErrorKind {
  if (!online) return 'offline'
  const payload =
    (event as Event & { payload?: unknown; detail?: unknown }).payload
    ?? (event as Event & { detail?: unknown }).detail
  // Bare synthetic Event('vite:preloadError') without payload defaults to asset_missing.
  if (payload === undefined) return 'asset_missing'
  return isChunkLoadError(payload) ? 'asset_missing' : 'evaluation_error'
}

interface StoredRecoveryMarker {
  path: string
  at: number
}

function readRecoveryMarker(): StoredRecoveryMarker | null {
  const raw = window.sessionStorage.getItem(RECOVERY_STATE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRecoveryMarker>
    if (typeof parsed.path === 'string' && typeof parsed.at === 'number' && Number.isFinite(parsed.at)) {
      return { path: parsed.path, at: parsed.at }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Clears the persisted recovery marker after a route module settles cleanly,
 * allowing a future release in the same tab to auto-recover once again.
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
 * After a release the old hashed chunks are gone, so lazy routes in an open tab
 * fail to import. Reload at most once when online and the failure is confirmed
 * to be a missing static asset (never on offline or module evaluation errors).
 */
export function recoverFromPreloadError(
  event: Event,
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
  options?: { online?: boolean; pathname?: string },
): boolean {
  const kind = classifyPreloadError(event, options?.online)
  if (kind !== 'asset_missing') return false

  const pathname = options?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')
  try {
    const existing = readRecoveryMarker()
    if (existing && now - existing.at < MAX_RECOVERY_HOLD_MS) {
      return false
    }
    window.sessionStorage.setItem(RECOVERY_STATE_KEY, JSON.stringify({ path: pathname, at: now }))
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
