import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import type { AuthUser } from '../types/merchant'
import {
  clearHistoryContextCache,
  recordDisplayedProduct,
  rememberHistoryContext,
  warmHistoryContext,
} from './browsingHistory'

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))

vi.mock('./client', () => ({
  default: {
    get: apiGet,
    post: apiPost,
    delete: vi.fn(),
  },
}))

function setAccount(id: number | null) {
  useAuthStore.setState({
    isLoggedIn: id !== null,
    user: id === null ? null : ({ id, role: 'user' } as AuthUser),
    accessToken: id === null ? null : 'test-token-' + id,
    sessionId: id === null ? null : 'session-' + id,
    authEpoch: id ?? 999,
  })
  return getAuthSessionScopeKey(useAuthStore.getState())
}

describe('browsingHistory API context monotonicity & isolation', () => {
  beforeEach(() => {
    apiGet.mockReset()
    apiPost.mockReset().mockResolvedValue({ status: 202 })
    clearHistoryContextCache()
  })

  afterEach(() => {
    clearHistoryContextCache()
    setAccount(null)
  })

  it('preserves newer generation from list/delete when initial warmup resolves out of order (P1-03)', async () => {
    const key = setAccount(1)!
    let resolveWarmup!: (response: { data: { context: string; generation: string; writesEnabled: boolean } }) => void
    apiGet.mockImplementationOnce(
      () => new Promise(resolve => { resolveWarmup = resolve }),
    )

    // 1. Initial /context warmup is in flight (slow).
    const warming = warmHistoryContext(key)

    // 2. List returns generation 0; delete advances to generation 1 before warmup lands.
    rememberHistoryContext(key, { context: 'ctx-gen-0', generation: '0' })
    rememberHistoryContext(key, { context: 'ctx-gen-1', generation: '1' })

    // Writes remain gated until /context confirms writesEnabled.
    recordDisplayedProduct(key, 42)
    expect(apiPost).not.toHaveBeenCalled()

    // 3. Stale warmup response (generation 0) arrives late with writesEnabled: true.
    resolveWarmup({ data: { context: 'ctx-gen-0', generation: '0', writesEnabled: true } })
    await expect(warming).resolves.toBe(true)

    // 4. Subsequent view must send the newer generation 1 context, never downgraded to 0.
    recordDisplayedProduct(key, 42)
    expect(apiPost).toHaveBeenCalledTimes(1)
    expect(apiPost).toHaveBeenCalledWith(
      '/me/browsing-history',
      { productId: 42, context: 'ctx-gen-1' },
      expect.objectContaining({
        skipAuthRefresh: true,
        headers: { Authorization: 'Bearer test-token-1' },
      }),
    )
  })

  it('clears cached context on 404/403 and drops warmup results after account switch', async () => {
    const key1 = setAccount(1)!
    apiGet.mockResolvedValueOnce({ data: { context: 'ctx-1', generation: '0', writesEnabled: true } })
    await expect(warmHistoryContext(key1)).resolves.toBe(true)

    // Force warmup receiving 404 clears cached capability and blocks writes.
    apiGet.mockRejectedValueOnce({ response: { status: 404 } })
    await expect(warmHistoryContext(key1, true)).resolves.toBe(false)
    recordDisplayedProduct(key1, 7)
    expect(apiPost).not.toHaveBeenCalled()

    // Switching account aborts pending warmup and ignores late resolution.
    let resolveLate!: (response: { data: { context: string; generation: string; writesEnabled: boolean } }) => void
    apiGet.mockImplementationOnce((_url: string, opts: { signal: AbortSignal }) => {
      return new Promise((resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(new Error('aborted')))
        resolveLate = resolve
      })
    })
    const pending1 = warmHistoryContext(key1, true)
    const key2 = setAccount(2)!
    resolveLate({ data: { context: 'ctx-old-1', generation: '5', writesEnabled: true } })
    await expect(pending1).resolves.toBe(false)
    recordDisplayedProduct(key2, 9)
    expect(apiPost).not.toHaveBeenCalled()
  })
})
