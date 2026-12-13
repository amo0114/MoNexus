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
 *   New features stay off; legacy panels keep their old behavior. Never assume super.
 */
export type CapabilitiesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; capabilities: GVCapabilities }
  | { status: 'unavailable' }
  | { status: 'error'; message: string }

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

interface CapabilitiesStore {
  identity: string | null
  state: CapabilitiesState
  load: (identity: string, force?: boolean) => Promise<void>
  revalidate: (identity: string, options?: RevalidateCapabilitiesOptions) => Promise<CapabilitiesState>
}

let inflight: { identity: string; seq: number; promise: Promise<void> } | null = null
let revalidating: { identity: string; seq: number; promise: Promise<CapabilitiesState> } | null = null
let activeSeq = 0

export const useCapabilitiesStore = create<CapabilitiesStore>((set, get) => ({
  identity: null,
  state: { status: 'idle' },
  load: async (identity, force = false) => {
    const current = get()
    if (!force && current.identity === identity && current.state.status !== 'idle' && current.state.status !== 'error') return
    if (!force && inflight?.identity === identity) return inflight.promise
    const seq = ++activeSeq
    set({ identity, state: { status: 'loading' } })
    const promise = (async () => {
      let next: CapabilitiesState
      try {
        const capabilities = await getAdminCapabilities()
        next = capabilities?.contractVersion === GOVERNANCE_CONTRACT_VERSION
          ? { status: 'ready', capabilities }
          : { status: 'unavailable' }
      } catch (error) {
        next = isNotFoundError(error)
          ? { status: 'unavailable' }
          : { status: 'error', message: getApiErrorMessage(error, '无法读取后台权限') }
      }
      // Drop responses belonging to a previous identity or superseded by a newer forced reload.
      if (get().identity === identity && activeSeq === seq) set({ state: next })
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
    const seq = ++activeSeq
    const requestOptions = options && (options.signal || options.skipAuthRefresh)
      ? {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.skipAuthRefresh ? { skipAuthRefresh: options.skipAuthRefresh } : {}),
        }
      : undefined
    const promise = (async (): Promise<CapabilitiesState> => {
      let next: CapabilitiesState
      let updateOnError = false
      let canceled = false
      try {
        const capabilities = requestOptions
          ? await getAdminCapabilities(requestOptions)
          : await getAdminCapabilities()
        if (options?.signal?.aborted) {
          canceled = true
          next = { status: 'error', message: '请求已取消' }
        } else {
          next = capabilities?.contractVersion === GOVERNANCE_CONTRACT_VERSION
            ? { status: 'ready', capabilities }
            : { status: 'unavailable' }
        }
      } catch (error) {
        if (options?.signal?.aborted || isCanceledRequestError(error)) {
          canceled = true
          next = { status: 'error', message: '请求已取消' }
        } else if (isNotFoundError(error)) {
          next = { status: 'unavailable' }
        } else {
          const status = (error as { response?: { status?: number } })?.response?.status
          updateOnError = isForbiddenError(error) || status === 401
          next = { status: 'error', message: getApiErrorMessage(error, '无法验证后台权限') }
        }
      }
      const currentIdentity = get().identity
      if (
        !canceled
        && (currentIdentity === identity || currentIdentity === null)
        && activeSeq === seq
        && (next.status !== 'error' || updateOnError)
      ) {
        set({ identity, state: next })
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

function useIdentityKey(): string | null {
  return useAuthStore((s) => (s.user?.role === 'admin' ? `${s.user.id}:${s.sessionId ?? ''}:${s.authEpoch}` : null))
}

export interface AdminCapabilities {
  state: CapabilitiesState
  /** True only when the governance-v1 backend is present. */
  governed: boolean
  optionalFulfillment?: GVCapabilities['optionalFulfillment']
  can: (permission: AdminPermission) => boolean
  feature: (feature: GovernanceFeature) => boolean
  /** Feature deployed and the admin holds every listed permission. */
  allows: (feature: GovernanceFeature, ...permissions: AdminPermission[]) => boolean
  limits: GVCapabilities['limits'] | null
  reload: () => void
}

export function useAdminCapabilities(): AdminCapabilities {
  const identity = useIdentityKey()
  const storeIdentity = useCapabilitiesStore((s) => s.identity)
  const rawState = useCapabilitiesStore((s) => s.state)
  const load = useCapabilitiesStore((s) => s.load)

  useEffect(() => {
    if (identity) void load(identity)
  }, [identity, load])

  const state: CapabilitiesState = identity && storeIdentity === identity ? rawState : { status: 'idle' }
  const capabilities = state.status === 'ready' ? state.capabilities : null
  const can = (permission: AdminPermission) => Boolean(capabilities?.permissions.includes(permission))
  const feature = (name: GovernanceFeature) => Boolean(capabilities?.features[name])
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
