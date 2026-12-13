import type { PendingAuthRefresh } from '../auth/pendingAuthRefresh'

export type AuthCookieMutationKind = 'refresh' | 'session'

const AUTH_COOKIE_LOCK_NAME = 'monexus-auth-cookie-mutation'

let inTabMutationQueue: Promise<void> = Promise.resolve()
let pendingCookieMutationRequestCount = 0
let pendingRefreshMutationRequestCount = 0
let autoRefreshBlockedForReload = false
let activeLocalRefreshAttempt: PendingAuthRefresh | null = null
const mutationCompletionListeners = new Set<() => void>()
const refreshCompletionListeners = new Set<() => void>()

export function registerActiveLocalRefreshAttempt(attempt: PendingAuthRefresh): void {
  activeLocalRefreshAttempt = attempt
}

export function unregisterActiveLocalRefreshAttempt(attempt: PendingAuthRefresh): void {
  if (activeLocalRefreshAttempt?.attemptId === attempt.attemptId) {
    activeLocalRefreshAttempt = null
  }
}

export function getActiveLocalRefreshAttempt(): PendingAuthRefresh | null {
  return activeLocalRefreshAttempt
}

function trackCookieMutationRequest<T>(
  operation: () => Promise<T>,
  kind: AuthCookieMutationKind,
): Promise<T> {
  pendingCookieMutationRequestCount++
  if (kind === 'refresh') pendingRefreshMutationRequestCount++
  return Promise.resolve().then(operation).finally(() => {
    pendingCookieMutationRequestCount = Math.max(0, pendingCookieMutationRequestCount - 1)
    if (kind === 'refresh') {
      pendingRefreshMutationRequestCount = Math.max(0, pendingRefreshMutationRequestCount - 1)
      if (pendingRefreshMutationRequestCount === 0) {
        for (const listener of [...refreshCompletionListeners]) listener()
      }
    }
    if (pendingCookieMutationRequestCount === 0) {
      for (const listener of [...mutationCompletionListeners]) listener()
    }
  })
}

function serializeWithinTab<T>(operation: () => Promise<T>): Promise<T> {
  const previousOperation = inTabMutationQueue
  let releaseOperation!: () => void
  inTabMutationQueue = new Promise<void>((resolve) => {
    releaseOperation = resolve
  })

  return previousOperation
    .then(operation)
    .finally(releaseOperation)
}

/**
 * Serializes every request that can set, rotate, or clear the shared HttpOnly
 * refresh cookie. Web Locks extend this boundary across same-origin tabs;
 * the promise queue remains the per-tab fallback when Web Locks are absent.
 */
export function withAuthCookieMutationLock<T>(
  operation: () => Promise<T>,
  options?: { kind?: AuthCookieMutationKind },
): Promise<T> {
  const kind = options?.kind ?? 'session'
  return trackCookieMutationRequest(() => {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(
        AUTH_COOKIE_LOCK_NAME,
        { mode: 'exclusive' },
        () => serializeWithinTab(operation),
      )
    }

    return serializeWithinTab(operation)
  }, kind)
}

export function supportsCrossTabAuthLock(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.locks)
}

export function isAuthCookieMutationInProgress(): boolean {
  return pendingCookieMutationRequestCount > 0
}

export function isAuthRefreshMutationInProgress(): boolean {
  return pendingRefreshMutationRequestCount > 0
}

export function setAutoRefreshBlockedForReload(blocked: boolean): void {
  autoRefreshBlockedForReload = blocked
}

export function isAutoRefreshBlockedForReload(): boolean {
  return autoRefreshBlockedForReload
}

export function subscribeToAuthCookieMutationCompletion(listener: () => void): () => void {
  mutationCompletionListeners.add(listener)
  return () => mutationCompletionListeners.delete(listener)
}

export function waitForAuthCookieMutationIdle(
  timeoutMs: number,
  options?: { kind?: 'all' | 'refresh' },
): Promise<'idle' | 'timeout'> {
  const onlyRefresh = options?.kind === 'refresh'
  const isIdle = () => (onlyRefresh
    ? pendingRefreshMutationRequestCount === 0
    : pendingCookieMutationRequestCount === 0)
  if (isIdle()) return Promise.resolve('idle')

  const listenerSet = onlyRefresh ? refreshCompletionListeners : mutationCompletionListeners

  return new Promise<'idle' | 'timeout'>((resolve) => {
    let settled = false
    const onIdle = () => {
      if (settled || !isIdle()) return
      settled = true
      clearTimeout(timer)
      listenerSet.delete(onIdle)
      resolve('idle')
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      listenerSet.delete(onIdle)
      resolve('timeout')
    }, Math.max(0, timeoutMs))

    listenerSet.add(onIdle)
  })
}
