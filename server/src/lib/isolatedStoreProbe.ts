export const storeProbeScopeHeader = 'x-monexus-isolated-smoke-scope'
export type ProbeStage = 'configuration' | 'isolation' | 'session' | 'product' | 'existing-order'
type Failure = 'invalid_fixture' | 'scope_missing' | 'wrong_fixture' | 'invalid_response' | 'network_or_timeout' | 'http_error'
export type IsolatedStoreProbeReport =
  | { ok: true; checks: ReadonlyArray<ProbeStage> }
  | { ok: false; stage: ProbeStage; failure: Failure; status?: number }

const localHosts = new Set(['127.0.0.1', '[::1]'])
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const scopePattern = /^[a-f\d]{32,64}$/i
const tokenPattern = /^[a-z\d._~-]{16,4096}$/i
const statuses = new Set(['created', 'pending_payment', 'paid', 'credited', 'cancelled', 'expired', 'failed', 'refunded', 'refund_pending', 'reconcile_required', 'closure_pending'])

function positiveSafeInteger(value: number) {
  return Number.isSafeInteger(value) && value > 0
}

export interface IsolatedStoreProbeFixtures {
  origin: string
  scope: string
  accessToken: string
  userId: number
  productId: number
  rechargeOrderId: string
}

function validateOrigin(value: string): URL | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' || !localHosts.has(url.hostname) || !url.port ||
        Number(url.port) < 1024 || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null
    return url
  } catch {
    return null
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Only an explicitly marked disposable loopback service can receive the fixture session. */
export async function probeIsolatedStore(input: IsolatedStoreProbeFixtures): Promise<IsolatedStoreProbeReport> {
  const origin = validateOrigin(input.origin)
  if (!origin || !scopePattern.test(input.scope) || !tokenPattern.test(input.accessToken) ||
      !positiveSafeInteger(input.userId) || !positiveSafeInteger(input.productId) || !uuid.test(input.rechargeOrderId)) {
    return { ok: false, stage: 'configuration', failure: 'invalid_fixture' }
  }

  const checks: ProbeStage[] = []
  const steps = [
    ['isolation', '/api/health/live', undefined, (body: Record<string, unknown>) => body.status === 'live'],
    ['session', '/api/auth/me', input.accessToken, (body: Record<string, unknown>) => body.id === input.userId &&
      body.role === 'user' && typeof body.email === 'string' && body.email.endsWith('@monexus-smoke.invalid')],
    ['product', `/api/products/${input.productId}`, undefined, (body: Record<string, unknown>) =>
      body.id === input.productId && typeof body.name === 'string' && body.name.length > 0],
    ['existing-order', `/api/recharge/orders/${input.rechargeOrderId}`, input.accessToken,
      (body: Record<string, unknown>) => body.orderId === input.rechargeOrderId && typeof body.status === 'string' &&
        statuses.has(body.status) && body.adminSandbox === false && body.action === null],
  ] as const

  for (const [stage, path, token, matches] of steps) {
    let response
    try {
      response = await fetch(new URL(path, origin), {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(3500),
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
    } catch {
      return { ok: false, stage, failure: 'network_or_timeout' }
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, stage, failure: 'http_error', status: response.status }
    }
    if (response.headers.get(storeProbeScopeHeader) !== input.scope) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, stage, failure: 'scope_missing' }
    }
    let body: unknown
    try {
      if (!response.headers.get('content-type')?.startsWith('application/json')) {
        await response.body?.cancel().catch(() => undefined)
        return { ok: false, stage, failure: 'invalid_response' }
      }
      body = await response.json()
    } catch {
      return { ok: false, stage, failure: 'invalid_response' }
    }
    if (!isRecord(body) || !matches(body)) return { ok: false, stage, failure: 'wrong_fixture' }
    checks.push(stage)
  }
  return { ok: true, checks }
}
