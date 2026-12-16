import { useEffect } from 'react'
import { create } from 'zustand'
import { getAdminCapabilities } from '../api/governance'
import { getApiErrorMessage } from '../api/error'
import { useAuthStore } from './authStore'
import { isForbiddenError, isNotFoundError } from '../utils/governance'
import {
  GOVERNANCE_CONTRACT_VERSION,
  type AdminPermission,
  type GVCapabilities,
  type GovernanceFeature,
} from '../types/governance'

export const ADMIN_CAPABILITIES_CHANGED_EVENT = 'monexus:admin-capabilities-changed'
export const ADMIN_CAPABILITIES_BROADCAST_CHANNEL = 'monexus-admin-capabilities'

export const MANAGED_ADMIN_LEGACY_GRANTS = {
  'settlements.preview': 'settlements.execute',
  'payments.providers.configure': 'settings.manage',
  'backups.status.read': 'backups.manage',
  'backups.archive.export': 'backups.manage',
  'backups.restore': 'backups.manage',
} as const satisfies Record<import('../types/governance').ManagedAdminCapability, AdminPermission>

type ManagedAdminCapability = import('../types/governance').ManagedAdminCapability
export type AdminActionPermission = AdminPermission | ManagedAdminCapability

/** An older governance-v1 payload is exact-equivalent. A present but
 * malformed capability extension never falls back to a wider grant. */
export function canAdminCapability(snapshot: GVCapabilities | null, permission: AdminActionPermission): boolean {
  if (snapshot?.contractVersion !== GOVERNANCE_CONTRACT_VERSION || !Array.isArray(snapshot.permissions)) return false
  if (!Object.prototype.hasOwnProperty.call(MANAGED_ADMIN_LEGACY_GRANTS, permission)) {
    return snapshot.permissions.includes(permission as AdminPermission)
  }
  const managed = permission as ManagedAdminCapability
  if (!snapshot.permissions.includes(MANAGED_ADMIN_LEGACY_GRANTS[managed])) return false
  const contract = snapshot.managedCapabilities
  if (contract === undefined) return true
  return contract?.version === 1 && contract.mode === 'legacy-equivalent' && contract.assignable === false &&
    Array.isArray(contract.allowed) &&
    contract.allowed.every((entry) => typeof entry === 'string' && Object.prototype.hasOwnProperty.call(MANAGED_ADMIN_LEGACY_GRANTS, entry)) &&
    contract.allowed.includes(managed)
}

export function notifyAdminCapabilitiesChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ADMIN_CAPABILITIES_CHANGED_EVENT))
  }
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(ADMIN_CAPABILITIES_BROADCAST_CHANNEL)
      channel.postMessage({ type: 'capabilities_changed' })
      channel.close()
    } catch {
      // BroadcastChannel may be unavailable in restricted contexts.
    }
  }
}

/**
 * - unavailable: the backend predates governance-v1 (no endpoint / other contract).
 *   Only explicitly permitted compatibility reads remain; writes never assume super.
 */
export type CapabilitiesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; capabilities: GVCapabilities }
  | { status: 'unavailable' }
  | { status: 'error'; message: string }

function projectionOf(capabilities: GVCapabilities | null | undefined): CapabilitiesState {
  if (capabilities?.contractVersion !== GOVERNANCE_CONTRACT_VERSION
    || !Array.isArray(capabilities.permissions)
    || !capabilities.features || typeof capabilities.features !== 'object'
    || !capabilities.limits || typeof capabilities.limits !== 'object') return { status: 'unavailable' }
  return { status: 'ready', capabilities }
}

export interface RevalidateCapabilitiesOptions {
  /**
   * Require a brand-new capability fetch rather than coalescing onto an older
   * in-flight revalidation promise (e.g. after returning from hidden or after
   * an explicit permission-change signal).
   */
  fresh?: boolean
  /**
   * Caller-owned cancellation signal (e.g. aborted on tab hide or panel unmount).
   * Runs as an isolated request so cancelling one panel never aborts unrelated callers.
   */
  signal?: AbortSignal
  /**
   * Opt out of Axios automatic 401 refresh/retry so background-sensitive guards
   * never trigger a hidden-tab token refresh.
   */
  skipAuthRefresh?: boolean
}

function isCanceledRequestError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; name?: unknown }
  return candidate.code === 'ERR_CANCELED' || candidate.name === 'CanceledError' || candidate.name === 'AbortError'
}

interface DeferredTokenRevalidate {
  identity: string
  staleToken: string | null
}

interface CapabilitiesStore {
  identity: string | null
  state: CapabilitiesState
  deferredRevalidate: DeferredTokenRevalidate | null
  load: (identity: string, force?: boolean) => Promise<void>
  revalidate: (identity: string, options?: RevalidateCapabilitiesOptions) => Promise<CapabilitiesState>
}

let inflight: { identity: string; seq: number; promise: Promise<void> } | null = null
let revalidating: { identity: string; seq: number; promise: Promise<CapabilitiesState> } | null = null
let seqCounter = 0
let latestCommittedSeq = 0
let minCommitSeq = 0

function readCurrentAdminIdentityAndToken(): { identity: string | null; accessToken: string | null } {
  const s = useAuthStore.getState()
  return {
    identity: s.user?.role === 'admin' ? `${s.user.id}:${s.sessionId ?? ''}:${s.authEpoch}` : null,
    accessToken: s.accessToken,
  }
}

export const useCapabilitiesStore = create<CapabilitiesStore>((set, get) => ({
  identity: null,
  state: { status: 'idle' },
  deferredRevalidate: null,
  load: async (identity, force = false) => {
    const current = get()
    if (!force && current.identity === identity && current.state.status !== 'idle' && current.state.status !== 'error') return
    if (!force && inflight?.identity === identity) return inflight.promise
    const seq = ++seqCounter
    if (force || current.identity !== identity) {
      minCommitSeq = seq
    }
    set({ identity, state: { status: 'loading' }, deferredRevalidate: null })
    const promise = (async () => {
      let next: CapabilitiesState
      try {
        const capabilities = await getAdminCapabilities()
        next = projectionOf(capabilities)
      } catch (error) {
        next = isNotFoundError(error)
          ? { status: 'unavailable' }
          : { status: 'error', message: getApiErrorMessage(error, '无法读取后台权限') }
      }
      // Drop responses belonging to a previous identity or superseded by a newer forced reload / committed response.
      if (get().identity === identity && seq >= minCommitSeq && seq > latestCommittedSeq) {
        latestCommittedSeq = seq
        set({ state: next, deferredRevalidate: null })
      }
    })()
    inflight = { identity, seq, promise }
    try {
      await promise
    } finally {
      if (inflight?.promise === promise) inflight = null
    }
  },
  revalidate: async (identity, options) => {
    const isolated = Boolean(options?.fresh || options?.signal || options?.skipAuthRefresh)
    if (!isolated && revalidating?.identity === identity) return revalidating.promise
    if (options?.fresh && revalidating?.identity === identity) {
      revalidating = null
    }
    const seq = ++seqCounter
    const tokenBeforeRequest = useAuthStore.getState().accessToken
    const requestOptions = options && (options.signal || options.skipAuthRefresh)
      ? {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.skipAuthRefresh ? { skipAuthRefresh: options.skipAuthRefresh } : {}),
        }
      : undefined
    const promise = (async (): Promise<CapabilitiesState> => {
      let next: CapabilitiesState
      let updateOnError = false
      let deferAfterTokenRefresh = false
      let canceled = false
      try {
        const capabilities = requestOptions
          ? await getAdminCapabilities(requestOptions)
          : await getAdminCapabilities()
        if (options?.signal?.aborted) {
          canceled = true
          next = { status: 'error', message: '请求已取消' }
        } else {
          next = projectionOf(capabilities)
        }
      } catch (error) {
        if (options?.signal?.aborted || isCanceledRequestError(error)) {
          canceled = true
          next = { status: 'error', message: '请求已取消' }
        } else if (isNotFoundError(error)) {
          next = { status: 'unavailable' }
        } else {
          const status = (error as { response?: { status?: number } })?.response?.status
          if (status === 401 && options?.skipAuthRefresh) {
            // An expired access token on a `skipAuthRefresh` guard must NOT
            // poison the global AdminPage capabilities store with `error`; the
            // calling detail panel still fails closed via the returned error,
            // while the store-level coordinator automatically revalidates once
            // a newer access token commits for the same session.
            updateOnError = false
            deferAfterTokenRefresh = true
          } else {
            updateOnError = isForbiddenError(error) || status === 401
          }
          next = { status: 'error', message: getApiErrorMessage(error, '无法验证后台权限') }
        }
      }
      const currentIdentity = get().identity
      // Track the latest *committed* sequence rather than latest *issued* sequence
      // so a trailing transient 429/network error or canceled request can never
      // suppress an earlier valid revocation/capability response (R5-2).
      if (
        !canceled
        && (currentIdentity === identity || currentIdentity === null)
        && seq >= minCommitSeq
        && seq > latestCommittedSeq
      ) {
        if (deferAfterTokenRefresh) {
          set({ deferredRevalidate: { identity, staleToken: tokenBeforeRequest } })
        } else if (next.status !== 'error' || updateOnError) {
          latestCommittedSeq = seq
          set({ identity, state: next, deferredRevalidate: null })
        }
      }
      return next
    })()
    if (!isolated) {
      revalidating = { identity, seq, promise }
    }
    try {
      return await promise
    } finally {
      if (revalidating?.promise === promise) revalidating = null
    }
  },
}))

// Store-level single-flight coordinator for deferred foreground revalidation
// after a `skipAuthRefresh` 401 (R5-2). Deduplicates across any number of
// mounted `useAdminCapabilities()` hooks so AdminPage and child components
// never issue competing `fresh: true` requests for the same (identity, token).
const deferredSubscribers = new Set<symbol>()
let deferredRun: {
  key: string
  controller: AbortController
  promise: Promise<CapabilitiesState>
} | null = null
let lastAttemptedDeferredKey: string | null = null
let detachDeferredVisibility: (() => void) | null = null

function abortDeferredRun(resetAttempted: boolean): void {
  if (deferredRun) {
    const controller = deferredRun.controller
    deferredRun = null
    controller.abort()
  }
  if (resetAttempted) {
    lastAttemptedDeferredKey = null
  }
}

function ensureDeferredVisibilityListener(): void {
  if (detachDeferredVisibility || typeof document === 'undefined') return
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      abortDeferredRun(true)
      return
    }
    reconcileDeferredRevalidate()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  detachDeferredVisibility = () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    detachDeferredVisibility = null
  }
}

function reconcileDeferredRevalidate(): void {
  if (deferredSubscribers.size === 0) {
    abortDeferredRun(true)
    detachDeferredVisibility?.()
    return
  }

  ensureDeferredVisibilityListener()

  const { deferredRevalidate } = useCapabilitiesStore.getState()
  const { identity, accessToken } = readCurrentAdminIdentityAndToken()
  if (
    !deferredRevalidate
    || !identity
    || deferredRevalidate.identity !== identity
    || !accessToken
    || accessToken === deferredRevalidate.staleToken
  ) {
    abortDeferredRun(true)
    return
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    abortDeferredRun(true)
    return
  }

  const key = `${identity}|${accessToken}`
  if (deferredRun?.key === key) {
    return
  }
  if (deferredRun) {
    abortDeferredRun(false)
  }
  if (lastAttemptedDeferredKey === key) {
    return
  }

  const controller = new AbortController()
  lastAttemptedDeferredKey = key
  const promise = useCapabilitiesStore
    .getState()
    .revalidate(identity, {
      fresh: true,
      signal: controller.signal,
      skipAuthRefresh: true,
    })
    .finally(() => {
      if (deferredRun?.promise === promise) {
        deferredRun = null
      }
    })
  deferredRun = { key, controller, promise }
}

useCapabilitiesStore.subscribe((state, prev) => {
  if (state.identity !== prev.identity) {
    minCommitSeq = seqCounter
    abortDeferredRun(true)
    reconcileDeferredRevalidate()
    return
  }
  if (state.deferredRevalidate !== prev.deferredRevalidate) {
    lastAttemptedDeferredKey = null
    if (!state.deferredRevalidate) {
      abortDeferredRun(true)
    } else {
      reconcileDeferredRevalidate()
    }
  }
})

function useIdentityKey(): string | null {
  return useAuthStore((s) => (s.user?.role === 'admin' ? `${s.user.id}:${s.sessionId ?? ''}:${s.authEpoch}` : null))
}

export interface AdminCapabilities {
  state: CapabilitiesState
  /** True only when the governance-v1 backend is present. */
  governed: boolean
  optionalFulfillment?: GVCapabilities['optionalFulfillment']
  can: (permission: AdminActionPermission) => boolean
  feature: (feature: GovernanceFeature) => boolean
  /** Feature deployed and the admin holds every listed permission. */
  allows: (feature: GovernanceFeature, ...permissions: AdminPermission[]) => boolean
  limits: GVCapabilities['limits'] | null
  reload: () => void
}

export function useAdminCapabilities(): AdminCapabilities {
  const identity = useIdentityKey()
  const accessToken = useAuthStore((s) => s.accessToken)
  const storeIdentity = useCapabilitiesStore((s) => s.identity)
  const rawState = useCapabilitiesStore((s) => s.state)
  const deferredRevalidate = useCapabilitiesStore((s) => s.deferredRevalidate)
  const load = useCapabilitiesStore((s) => s.load)

  useEffect(() => {
    if (identity) void load(identity)
  }, [identity, load])

  // Register this hook with the store-level deferred revalidation coordinator
  // so multiple subscribers share a single foreground revalidation per token.
  useEffect(() => {
    const subscriberId = Symbol('admin-capabilities-subscriber')
    deferredSubscribers.add(subscriberId)
    reconcileDeferredRevalidate()
    return () => {
      deferredSubscribers.delete(subscriberId)
      reconcileDeferredRevalidate()
    }
  }, [])

  useEffect(() => {
    reconcileDeferredRevalidate()
  }, [accessToken, deferredRevalidate, identity])

  const state: CapabilitiesState = identity && storeIdentity === identity ? rawState : { status: 'idle' }
  const capabilities = state.status === 'ready' ? state.capabilities : null
  const can = (permission: AdminActionPermission) => canAdminCapability(capabilities, permission)
  const feature = (name: GovernanceFeature) => capabilities?.features[name] === true
  return {
    state,
    governed: capabilities !== null,
    optionalFulfillment: capabilities?.optionalFulfillment,
    can,
    feature,
    allows: (name, ...permissions) => feature(name) && permissions.every(can),
    limits: capabilities?.limits ?? null,
    reload: () => {
      if (identity) void load(identity, true)
    },
  }
}
