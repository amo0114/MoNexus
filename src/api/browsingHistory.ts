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
  recent: Capability | null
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
  active ??= { key, shutdown: new AbortController(), recent: null, updatedAt: 0, pending: null }
  return active
}

function receiveContext(scope: ScopedContext, data: HistoryContext, writesEnabled: boolean) {
  const base = scope.recent
  if (!base || BigInt(data.generation) >= BigInt(base.generation)) {
    scope.recent = { ...data, writesEnabled }
    scope.updatedAt = Date.now()
  }
}

export function rememberHistoryContext(key: string, data: HistoryContext) {
  const scope = currentScope(key)
  if (scope?.recent) receiveContext(scope, data, scope.recent.writesEnabled)
}

/** No localStorage and no guest-to-user carryover. Reuse the same in-flight warmup. */
export function warmHistoryContext(key: string, force = false): Promise<boolean> {
  const scope = currentScope(key)
  if (!scope) return Promise.resolve(false)
  if (scope.pending) return scope.pending
  if (!force && Date.now() - scope.updatedAt < refreshAfterMs) return Promise.resolve(Boolean(scope.recent))
  // Bind to the token at dispatch so this request cannot inherit a newly
  // logged-in account between render and the Axios interceptor.
  const token = useAuthStore.getState().accessToken
  scope.pending = api.get<Capability>(path + '/context', {
    signal: scope.shutdown.signal, timeout: 3500, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer ' + token },
  }).then(response => {
    if (!sameScope(scope)) return false
    const data = response.data
    if (typeof data.context !== 'string' || !/^\d+$/.test(data.generation)) return false
    receiveContext(scope, data, data.writesEnabled === true)
    return true
  }).catch(error => {
    if (!sameScope(scope)) return false
    if ((error as { response?: { status?: number } }).response?.status === 404) {
      scope.recent = null
      scope.updatedAt = Date.now()
    }
    return Boolean(scope.recent)
  }).finally(() => { scope.pending = null })
  return scope.pending
}

/** Do not wait for fresh context or replay an older event with a new generation. */
export function recordDisplayedProduct(key: string, productId: number) {
  const scope = currentScope(key)
  const captured = scope?.recent
  const token = useAuthStore.getState().accessToken
  if (!scope || !captured?.writesEnabled || !token) return
  void api.post(path, { productId, context: captured.context }, {
    signal: scope.shutdown.signal, timeout: 2200, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer ' + token },
  }).catch(error => {
    if (sameScope(scope) && getApiErrorCode(error) === 'HISTORY_CONTEXT_CHANGED') {
      void warmHistoryContext(key, true)
    }
    // No toast, checkout dependency, offline retry or new login on background failure.
  })
}
