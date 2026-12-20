// add-paid-customer-service-v1 (M2b): Pure-infrastructure multi-replica circuit
// breaker backed by `CustomerServiceAiCircuitState`.
//
// Red lines:
// - ZERO imports from `server/src/modules/*` (enforced by architecture-rules.mjs).
// - Strict fixed 3-scope lock order at Slot 9 (independent of DB locale sorting):
//   `merchant:<id>` -> `merchant_burn:<id>` -> `platform`.
// - Single-probe `half_open` via bounded probe lease window (`openedUntil`) + version CAS.
// - Admin reset holds ONLY Slot 9 EX and advances `windowStartedAt = dbNow` so old
//   ledger/error rows never immediately re-trip the breaker.

import type { Prisma } from '@prisma/client'
import { badRequest } from '../httpError.js'
import { readDbClockTimestamp } from '../csLocks.js'
import { prisma } from '../prisma.js'

const PG_INT32_MAX = 2_147_483_647

export const PLATFORM_CIRCUIT_SCOPE = 'platform' as const
export type CsCircuitScope =
  | typeof PLATFORM_CIRCUIT_SCOPE
  | `merchant:${number}`
  | `merchant_burn:${number}`

export type CsCircuitStateValue = 'closed' | 'open' | 'half_open'

export const CS_CIRCUIT_DEFAULTS = {
  windowMs: 5 * 60 * 1000,
  consecutiveFailureThreshold: 5,
  minWindowTotalForRate: 10,
  failureRatePercentThreshold: 50,
  platformCooldownMs: 60 * 1000,
  merchantCooldownMs: 120 * 1000,
  halfOpenProbeLeaseMs: 60 * 1000,
} as const

type DbClient = Prisma.TransactionClient | typeof prisma

export function merchantCircuitScope(merchantId: number): CsCircuitScope {
  if (!Number.isSafeInteger(merchantId) || merchantId < 1 || merchantId > PG_INT32_MAX) {
    throw badRequest('无效的商家 ID')
  }
  return `merchant:${merchantId}`
}

export function merchantBurnCircuitScope(merchantId: number): CsCircuitScope {
  if (!Number.isSafeInteger(merchantId) || merchantId < 1 || merchantId > PG_INT32_MAX) {
    throw badRequest('无效的商家 ID')
  }
  return `merchant_burn:${merchantId}`
}

export function validateCsCircuitScope(raw: string): CsCircuitScope {
  if (raw === PLATFORM_CIRCUIT_SCOPE) return PLATFORM_CIRCUIT_SCOPE
  const m = /^(merchant|merchant_burn):([1-9]\d{0,9})$/.exec(raw)
  if (!m) throw badRequest('熔断作用域格式不正确，仅支持 platform / merchant:<id> / merchant_burn:<id>')
  const id = Number(m[2])
  if (!Number.isSafeInteger(id) || id < 1 || id > PG_INT32_MAX) {
    throw badRequest('熔断作用域中的商家 ID 超出范围')
  }
  return `${m[1]}:${id}` as CsCircuitScope
}

function scopeSortKey(scope: CsCircuitScope): [number, number] {
  if (scope === PLATFORM_CIRCUIT_SCOPE) return [3, 0]
  if (scope.startsWith('merchant_burn:')) return [2, Number(scope.slice('merchant_burn:'.length))]
  return [1, Number(scope.slice('merchant:'.length))]
}

/**
 * Deterministic fixed 3-scope lock order (`merchant:<id>` -> `merchant_burn:<id>` -> `platform`),
 * completely independent of PostgreSQL collation / locale.
 */
export function sortCsCircuitScopes(scopes: readonly CsCircuitScope[]): CsCircuitScope[] {
  const unique = [...new Set(scopes)]
  return unique.sort((a, b) => {
    const [ra, ia] = scopeSortKey(a)
    const [rb, ib] = scopeSortKey(b)
    if (ra !== rb) return ra - rb
    return ia - ib
  })
}

export interface CsCircuitScopeLockRequest {
  scope: CsCircuitScope
  mode: 'share' | 'update'
}

export async function lockCsCircuitScopesInTx(
  tx: Prisma.TransactionClient,
  requests: readonly CsCircuitScopeLockRequest[],
): Promise<void> {
  const byScope = new Map<CsCircuitScope, 'share' | 'update'>()
  for (const req of requests) {
    const prev = byScope.get(req.scope)
    byScope.set(req.scope, prev === 'update' || req.mode === 'update' ? 'update' : 'share')
  }
  const ordered = sortCsCircuitScopes([...byScope.keys()])
  for (const scope of ordered) {
    const mode = byScope.get(scope)!
    if (mode === 'update') {
      await tx.$executeRaw`
        INSERT INTO "CustomerServiceAiCircuitState" ("scope", "updatedAt")
        VALUES (${scope}, clock_timestamp())
        ON CONFLICT ("scope") DO NOTHING
      `
      await tx.$queryRaw`
        SELECT "scope" FROM "CustomerServiceAiCircuitState"
        WHERE "scope" = ${scope}
        FOR UPDATE
      `
    } else {
      await tx.$queryRaw`
        SELECT "scope" FROM "CustomerServiceAiCircuitState"
        WHERE "scope" = ${scope}
        FOR SHARE
      `
    }
  }
}

export interface CsCircuitPermitResult {
  allowed: boolean
  blockedScope?: CsCircuitScope
  blockedState?: CsCircuitStateValue
  openedUntil?: Date | null
  /** Snapshot of row versions at permit time (for version-guarded writeback). */
  scopeVersions: Record<string, number>
  /** Scopes where THIS call won the single-probe half_open lease. */
  halfOpenProbeScopes: CsCircuitScope[]
}

/**
 * Fast read-only pre-check outside any quota lock. Never mutates state.
 */
export async function checkCsCircuitReadOnly(
  scopes: readonly CsCircuitScope[],
  db: DbClient = prisma,
  nowOverride?: Date,
): Promise<{ open: boolean; blockedScope?: CsCircuitScope; openedUntil?: Date | null }> {
  const ordered = sortCsCircuitScopes(scopes)
  if (ordered.length === 0) return { open: false }
  const dbNow = nowOverride ?? (await readDbClockTimestamp(db))
  const rows = await db.customerServiceAiCircuitState.findMany({
    where: { scope: { in: ordered } },
  })
  const byScope = new Map(rows.map((r) => [r.scope as CsCircuitScope, r]))
  for (const scope of ordered) {
    const row = byScope.get(scope)
    if (!row) continue
    if (
      (row.state === 'open' || row.state === 'half_open')
      && row.openedUntil !== null
      && row.openedUntil.getTime() > dbNow.getTime()
    ) {
      return { open: true, blockedScope: scope, openedUntil: row.openedUntil }
    }
  }
  return { open: false }
}

/**
 * Authoritative in-transaction circuit check & atomic single-probe `half_open` CAS.
 * Locks target scopes strictly in fixed order (`merchant:<id> -> merchant_burn:<id> -> platform`).
 *
 * For free draft & preview calls, pass ONLY `[merchantCircuitScope(merchantId), PLATFORM_CIRCUIT_SCOPE]`
 * so `merchant_burn:<id>` is untouched.
 */
export async function checkAndReserveCsCircuitInTx(
  tx: Prisma.TransactionClient,
  scopes: readonly CsCircuitScope[],
  dbNow: Date,
  options: { probeLeaseMs?: number } = {},
): Promise<CsCircuitPermitResult> {
  const probeLeaseMs = Math.min(
    120_000,
    Math.max(CS_CIRCUIT_DEFAULTS.halfOpenProbeLeaseMs, options.probeLeaseMs ?? CS_CIRCUIT_DEFAULTS.halfOpenProbeLeaseMs),
  )
  const ordered = sortCsCircuitScopes(scopes)
  await lockCsCircuitScopesInTx(
    tx,
    ordered.map((scope) => ({ scope, mode: 'update' as const })),
  )

  const rows = await tx.customerServiceAiCircuitState.findMany({
    where: { scope: { in: ordered } },
  })
  const byScope = new Map(rows.map((r) => [r.scope as CsCircuitScope, r]))

  // First pass: fail-fast if ANY scope is blocked so we do not promote another scope to half_open needlessly.
  for (const scope of ordered) {
    const row = byScope.get(scope)
    if (!row) continue
    if (
      (row.state === 'open' || row.state === 'half_open')
      && row.openedUntil !== null
      && row.openedUntil.getTime() > dbNow.getTime()
    ) {
      return {
        allowed: false,
        blockedScope: scope,
        blockedState: row.state as CsCircuitStateValue,
        openedUntil: row.openedUntil,
        scopeVersions: {},
        halfOpenProbeScopes: [],
      }
    }
  }

  // Second pass: capture versions and atomically claim single-probe lease for any expired open/half_open scope.
  const scopeVersions: Record<string, number> = {}
  const halfOpenProbeScopes: CsCircuitScope[] = []

  for (const scope of ordered) {
    const row = byScope.get(scope)
    if (!row) continue
    if (row.state === 'open' || row.state === 'half_open') {
      // Cooldown (or stale probe lease) elapsed -> transition to half_open with a single-probe lease window.
      const probeUntil = new Date(dbNow.getTime() + probeLeaseMs)
      const updated = await tx.customerServiceAiCircuitState.update({
        where: { scope },
        data: {
          state: 'half_open',
          openedUntil: probeUntil,
          version: { increment: 1 },
        },
        select: { version: true },
      })
      scopeVersions[scope] = updated.version
      halfOpenProbeScopes.push(scope)
    } else {
      scopeVersions[scope] = row.version
    }
  }

  return {
    allowed: true,
    scopeVersions,
    halfOpenProbeScopes,
  }
}

/**
 * Version-guarded writeback after an upstream LLM call finishes (outside the permit tx).
 * - Late successes NEVER close a circuit that was reset or re-opened since `scopeVersions`
 *   or `callStartedAt`.
 * - A `half_open` probe failure immediately re-opens the circuit (if version matches).
 * - Consecutive failures or window failure rate reaching threshold opens the circuit.
 */
export async function recordCsCircuitOutcome(params: {
  scopes: readonly CsCircuitScope[]
  succeeded: boolean
  errorCode?: string | null
  scopeVersions?: Record<string, number>
  halfOpenProbeScopes?: readonly CsCircuitScope[]
  callStartedAt: Date
  nowOverride?: Date
}): Promise<void> {
  const ordered = sortCsCircuitScopes(params.scopes)
  if (ordered.length === 0) return
  const probeSet = new Set(params.halfOpenProbeScopes ?? [])

  await prisma.$transaction(async (tx) => {
    await lockCsCircuitScopesInTx(
      tx,
      ordered.map((scope) => ({ scope, mode: 'update' as const })),
    )
    const dbNow = params.nowOverride ?? (await readDbClockTimestamp(tx))
    const rows = await tx.customerServiceAiCircuitState.findMany({
      where: { scope: { in: ordered } },
    })
    const byScope = new Map(rows.map((r) => [r.scope as CsCircuitScope, r]))

    for (const scope of ordered) {
      const row = byScope.get(scope)
      if (!row) continue
      const expectedVersion = params.scopeVersions?.[scope]
      const isProbe = probeSet.has(scope)

      const cooldownMs =
        scope === PLATFORM_CIRCUIT_SCOPE
          ? CS_CIRCUIT_DEFAULTS.platformCooldownMs
          : CS_CIRCUIT_DEFAULTS.merchantCooldownMs

      // Strict generation guard for `half_open` probes (`P1-05`):
      // A probe may ONLY mutate the row if it STILL matches `half_open`, its exact claimed
      // `version`, and its active probe lease (`openedUntil > dbNow`). If an admin reset or
      // a newer probe already moved the breaker to `closed` or `open` (or bumped `version`),
      // the stale probe result MUST be dropped completely (never fall through to `closed`!).
      if (isProbe) {
        // P2-R2-02: Require non-null `openedUntil` strictly after `dbNow` (null lease is NEVER valid).
        const leaseStillHeld = row.openedUntil !== null && row.openedUntil.getTime() > dbNow.getTime()
        if (
          row.state !== 'half_open'
          || expectedVersion === undefined
          || row.version !== expectedVersion
          || !leaseStillHeld
        ) {
          continue
        }

        if (params.succeeded) {
          await tx.customerServiceAiCircuitState.update({
            where: { scope },
            data: {
              state: 'closed',
              windowStartedAt: dbNow,
              windowTotal: 1,
              windowFailures: 0,
              consecutiveFailures: 0,
              openedUntil: null,
              lastErrorCode: null,
              version: { increment: 1 },
            },
          })
        } else {
          await tx.customerServiceAiCircuitState.update({
            where: { scope },
            data: {
              state: 'open',
              windowTotal: row.windowTotal + 1,
              windowFailures: row.windowFailures + 1,
              consecutiveFailures: row.consecutiveFailures + 1,
              openedUntil: new Date(dbNow.getTime() + cooldownMs),
              lastErrorCode: params.errorCode ?? 'AI_PROVIDER_ERROR',
              version: { increment: 1 },
            },
          })
        }
        continue
      }

      // Non-probe call started in `closed` state: drop stale results if an admin reset
      // advanced `windowStartedAt` or bumped `version`, or if breaker is no longer `closed`.
      if (row.state !== 'closed') continue
      if (expectedVersion !== undefined && row.version !== expectedVersion) continue
      if (row.windowStartedAt.getTime() > params.callStartedAt.getTime()) continue

      if (params.succeeded) {
        const windowExpired = dbNow.getTime() - row.windowStartedAt.getTime() >= CS_CIRCUIT_DEFAULTS.windowMs
        await tx.customerServiceAiCircuitState.update({
          where: { scope },
          data: {
            windowStartedAt: windowExpired ? dbNow : row.windowStartedAt,
            windowTotal: windowExpired ? 1 : row.windowTotal + 1,
            windowFailures: windowExpired ? 0 : row.windowFailures,
            consecutiveFailures: 0,
          },
        })
        continue
      }

      // Closed state failure accounting:
      const windowExpired = dbNow.getTime() - row.windowStartedAt.getTime() >= CS_CIRCUIT_DEFAULTS.windowMs
      const nextWindowStartedAt = windowExpired ? dbNow : row.windowStartedAt
      const nextWindowTotal = windowExpired ? 1 : row.windowTotal + 1
      const nextWindowFailures = windowExpired ? 1 : row.windowFailures + 1
      const nextConsecutive = row.consecutiveFailures + 1

      const rateTripped =
        nextWindowTotal >= CS_CIRCUIT_DEFAULTS.minWindowTotalForRate
        && nextWindowFailures * 100 >= nextWindowTotal * CS_CIRCUIT_DEFAULTS.failureRatePercentThreshold
      const shouldOpen =
        nextConsecutive >= CS_CIRCUIT_DEFAULTS.consecutiveFailureThreshold || rateTripped

      await tx.customerServiceAiCircuitState.update({
        where: { scope },
        data: {
          state: shouldOpen ? 'open' : 'closed',
          windowStartedAt: nextWindowStartedAt,
          windowTotal: nextWindowTotal,
          windowFailures: nextWindowFailures,
          consecutiveFailures: nextConsecutive,
          openedUntil: shouldOpen ? new Date(dbNow.getTime() + cooldownMs) : null,
          lastErrorCode: params.errorCode ?? 'AI_PROVIDER_ERROR',
          ...(shouldOpen ? { version: { increment: 1 } } : {}),
        },
      })
    }
  })
}

export async function listCsCircuitStates() {
  const rows = await prisma.customerServiceAiCircuitState.findMany()
  return rows.sort((a, b) => {
    const sa = a.scope === PLATFORM_CIRCUIT_SCOPE ? -1 : a.scope.startsWith('merchant:') ? 0 : 1
    const sb = b.scope === PLATFORM_CIRCUIT_SCOPE ? -1 : b.scope.startsWith('merchant:') ? 0 : 1
    if (sa !== sb) return sa - sb
    return a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0
  })
}

/**
 * Admin MFA circuit reset (Slot 9 EX ONLY; never acquires Slots 0..8).
 * Advances `windowStartedAt = dbNow` so pre-reset failures/ledger rows never
 * immediately re-trip the breaker.
 */
export async function resetCsCircuitState(adminUserId: number, rawScope: string, reason: string) {
  const scope = validateCsCircuitScope(rawScope)
  return prisma.$transaction(async (tx) => {
    await lockCsCircuitScopesInTx(tx, [{ scope, mode: 'update' }])
    const dbNow = await readDbClockTimestamp(tx)
    const previous = await tx.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope } })

    const updated = await tx.customerServiceAiCircuitState.update({
      where: { scope },
      data: {
        state: 'closed',
        windowStartedAt: dbNow,
        windowTotal: 0,
        windowFailures: 0,
        consecutiveFailures: 0,
        openedUntil: null,
        lastErrorCode: null,
        version: { increment: 1 },
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '复位客服 AI 熔断状态',
        targetType: 'csAiCircuitState',
        detail: JSON.stringify({
          scope,
          previousState: previous.state,
          previousVersion: previous.version,
          newVersion: updated.version,
          reason: reason.trim(),
        }),
      },
    })

    return updated
  })
}
