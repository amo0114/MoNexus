import api from './client'
import { getApiErrorCode } from './error'
import { AuthSessionChangedError, getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import type { PublicAvailability } from '../types/productAvailability'

const path = '/me/browsing-history'
type HistoryContext = { context: string; generation: string }
type Capability = HistoryContext & { writesEnabled: boolean }
export type HistoryItem = {
  product: { id: number; name: string; price: number; imageUrl: string | null; hasPriceRange: boolean; availability: PublicAvailability }
  lastViewedAt: string
}
export type HistoryPage = HistoryContext & { items: HistoryItem[]; nextCursor: string | null }

function sessionHeader(key: string) {
  const state = useAuthStore.getState()
  if (getAuthSessionScopeKey(state) !== key || !state.accessToken) throw new AuthSessionChangedError()
  return { Authorization: 'Bearer ' + state.accessToken }
}

export async function listBrowsingHistory(key: string, cursor: string | null, signal: AbortSignal) {
  return (await api.get<HistoryPage>(path, { signal, headers: sessionHeader(key), params: { cursor: cursor ?? undefined } })).data
}

export async function deleteBrowsingHistory(key: string, context: string, productId: number | undefined, signal: AbortSignal) {
  return (await api.delete<HistoryContext>(path, { signal, headers: sessionHeader(key), data: { context, productId } })).data
}

const refreshAfterMs = 60_000
type ScopedContext = {
  key: string
  shutdown: AbortController
  latest: HistoryContext | null
  writesEnabled: boolean | null
  updatedAt: number
  pending: Promise<boolean> | null
}
let active: ScopedContext | null = null

useAuthStore.subscribe(state => {
  if (active && active.key !== getAuthSessionScopeKey(state)) {
    active.shutdown.abort()
    active = null
  }
})

function sameScope(scope: ScopedContext) {
  return active === scope && getAuthSessionScopeKey(useAuthStore.getState()) === scope.key
}

function currentScope(key: string) {
  const state = useAuthStore.getState()
  if (getAuthSessionScopeKey(state) !== key || !state.accessToken || state.user?.role === 'admin') return null
  if (active && active.key !== key) {
    active.shutdown.abort()
    active = null
  }
  active ??= { key, shutdown: new AbortController(), latest: null, writesEnabled: null, updatedAt: 0, pending: null }
  return active
}

function mergeHistoryContext(scope: ScopedContext, data: HistoryContext) {
  if (typeof data.context !== 'string' || !/^\d+$/.test(data.generation)) return false
  const base = scope.latest
  if (!base || BigInt(data.generation) >= BigInt(base.generation)) {
    scope.latest = { context: data.context, generation: data.generation }
  }
  return true
}

export function clearHistoryContextCache(key?: string) {
  if (!active || (key !== undefined && active.key !== key)) return
  active.shutdown.abort()
  active = null
}

/**
 * Monotonically retain newer contexts from list/delete even before initial
 * warmup resolves, without enabling writes before /context confirms capability.
 */
export function rememberHistoryContext(key: string, data: HistoryContext) {
  const scope = currentScope(key)
  if (scope) mergeHistoryContext(scope, data)
}

/** No localStorage and no guest-to-user carryover. Reuse the same in-flight warmup. */
export function warmHistoryContext(key: string, force = false): Promise<boolean> {
  const scope = currentScope(key)
  if (!scope) return Promise.resolve(false)
  if (scope.pending) return scope.pending
  if (!force && scope.updatedAt > 0 && Date.now() - scope.updatedAt < refreshAfterMs) {
    return Promise.resolve(Boolean(scope.latest && scope.writesEnabled !== null))
  }
  // Bind to the token at dispatch so this request cannot inherit a newly
  // logged-in account between render and the Axios interceptor.
  const token = useAuthStore.getState().accessToken
  scope.pending = api.get<Capability>(path + '/context', {
    signal: scope.shutdown.signal, timeout: 3500, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer ' + token },
  }).then(response => {
    if (!sameScope(scope)) return false
    const data = response.data
    if (!mergeHistoryContext(scope, data)) return false
    scope.writesEnabled = data.writesEnabled === true
    scope.updatedAt = Date.now()
    return Boolean(scope.latest)
  }).catch(error => {
    if (!sameScope(scope)) return false
    const status = (error as { response?: { status?: number } }).response?.status
    if (status === 401 || status === 403 || status === 404) {
      scope.latest = null
      scope.writesEnabled = null
      scope.updatedAt = Date.now()
    }
    return Boolean(scope.latest && scope.writesEnabled !== null)
  }).finally(() => { scope.pending = null })
  return scope.pending
}

/** Do not wait for fresh context or replay an older event with a new generation. */
export function recordDisplayedProduct(key: string, productId: number) {
  const scope = currentScope(key)
  const captured = scope?.latest
  const token = useAuthStore.getState().accessToken
  if (!scope || scope.writesEnabled !== true || !captured || !token) return
  void api.post(path, { productId, context: captured.context }, {
    signal: scope.shutdown.signal, timeout: 2200, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer ' + token },
  }).catch(error => {
    if (!sameScope(scope)) return
    const status = (error as { response?: { status?: number } }).response?.status
    if (status === 401 || status === 403 || status === 404) {
      scope.latest = null
      scope.writesEnabled = null
      scope.updatedAt = Date.now()
      return
    }
    if (getApiErrorCode(error) === 'HISTORY_CONTEXT_CHANGED') {
      void warmHistoryContext(key, true)
    }
    // No toast, checkout dependency, offline retry or new login on background failure.
  })
}
