// add-paid-customer-service-v1 (M3b / S1a / P1-04 / P1-05):
// System-actor outbound-permit linearized AI execution container (`runSystemAiTask`).
//
// Red lines:
// - Pure infrastructure: ZERO imports from `server/src/modules/*`.
// - Global monotonic lock order inside permit tx:
//     Slot -1: AI_CS_PLATFORM_BUDGET_LOCK(20261223, 1) -> AI_CS_MERCHANT_BUDGET_LOCK(merchantId) EX
//     -> Caller domain locks: [Slot 1 Order SH] -> 2..7 SH -> Slot 8 CustomerServiceAiTask EX
//     -> Slot 9: fixed 3-scope order `merchant:<id>` -> `merchant_burn:<id>` -> `platform`
//       (pre-read picks SH vs EX; NEVER upgrades SH -> EX in-place; rolls back and retries
//        at most ONCE from Slot -1 if cooldown expired while waiting).
// - Single authoritative `dbNow = clock_timestamp()` read strictly AFTER Slot 9.
// - Writes `AiGeneration(feature='customer_service_reply', actorRole='system', actorUserId=NULL,
//   status='pending', createdAt=dbNow)` with `stepCount/toolCallCount/stopReason` ALL NULL
//   (satisfying `AiGeneration_run_fields_check`) and atomically binds `task.aiGenerationId`.
// - Releases ALL DB locks BEFORE making a single HTTPS call (`maxRetries: 0`).
// - Once `aiGenerationId` is committed, NEVER retries the outbound call.
// - `recordCsCircuitOutcome` receives ONLY `[merchant:<id>, platform]`, NEVER `merchant_burn:<id>`.

import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { businessDayRange } from '../businessTime.js'
import { readDbClockTimestamp } from '../csLocks.js'
import { logger } from '../logger.js'
import { prisma } from '../prisma.js'
import { getSystemConfigValues } from '../systemConfig.js'
import { checkBuyerChannelDailyLimit, type CsBuyerChannel } from './csBuyerDailyLimit.js'
import {
  CS_CIRCUIT_DEFAULTS,
  evaluateLockedCsCircuitInTx,
  lockCsCircuitScopesInTx,
  merchantBurnCircuitScope,
  merchantCircuitScope,
  PLATFORM_CIRCUIT_SCOPE,
  recordCsCircuitOutcome,
  type CsCircuitScope,
  type CsCircuitScopeLockRequest,
  type LockedCsCircuitRow,
} from './csCircuitBreaker.js'
import {
  aiGenerationDuration,
  aiGenerationTotal,
  aiOutputCompatTotal,
  aiTokensTotal,
  csAiUsageMissingTotal,
} from './metrics.js'
import { resolveTrustedModelContextWindowTokens } from './modelWindows.js'
import { getLlmProvider, LlmError } from './provider.js'
import {
  aiCustomerServiceEnabled,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
  type AiRuntimeSettings,
} from './runtimeConfig.js'
import type { AiTaskGenerateRequest } from './task.js'

const CS_SYSTEM_BUDGET_PLATFORM_LOCK_CLASS = 20261223
const CS_SYSTEM_BUDGET_PLATFORM_LOCK_KEY = 1

export type SystemAiPermitValidationResult =
  | { ok: true }
  | { ok: false; reason: string; details?: Record<string, unknown> }

export interface RunSystemAiTaskArgs {
  channel: CsBuyerChannel
  conversationId: number
  merchantId: number
  buyerUserId: number
  taskId: number
  leaseToken: string
  promptVersion: string
  validatorVersion: string
  inputHash: string
  request: AiTaskGenerateRequest
  callTimeoutMs?: number
  signal?: AbortSignal
  /** Optional clock override for deterministic Shanghai midnight & boundary tests. */
  nowOverride?: Date
  /**
   * Caller acquires strictly monotonic domain locks BEFORE Slot 9:
   * `[Slot 1 Order SH] -> 2 SH -> 3 SH -> 4 SH -> 5 SH -> 6 SH -> 7 SH -> 8 AiTask EX`.
   */
  acquireDomainLocksInTx: (tx: Prisma.TransactionClient) => Promise<void>
  /**
   * Caller validates lease, 8-tuple (S3), authEpoch, versions, order digest, entitlement,
   * and single-snapshot burnObserved INSIDE the permit tx after Slot 9 + `dbNow`.
   */
  validateInTx: (
    tx: Prisma.TransactionClient,
    ctx: {
      dbNow: Date
      runtime: AiRuntimeSettings
      burnCircuitRow: LockedCsCircuitRow | null
    },
  ) => Promise<SystemAiPermitValidationResult>
}

export type RunSystemAiTaskResult =
  | {
      status: 'permit_rejected'
      reason: string
      details?: Record<string, unknown>
    }
  | {
      status: 'succeeded'
      generationId: number
      output: unknown
      model: string
      dbNow: Date
      runtime: AiRuntimeSettings
      usage: { inputTokens: number | null; outputTokens: number | null }
      /** Non-null ONLY when THIS call won the single-probe `merchant_burn` half_open lease. */
      burnProbeVersion: number | null
    }
  | {
      status: 'call_failed'
      generationId: number
      errorCode: 'AI_TIMEOUT' | 'AI_PROVIDER_ERROR' | 'AI_OUTPUT_INVALID' | 'CANCELLED'
      dbNow: Date
      runtime: AiRuntimeSettings
      burnProbeVersion: number | null
    }

class PermitNeedsExRetryError extends Error {
  constructor(readonly upgradeScopes: CsCircuitScope[]) {
    super('permit_needs_ex_retry')
  }
}

class PermitRejectedError extends Error {
  constructor(
    readonly reason: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(reason)
  }
}

interface CommittedSystemPermit {
  generationId: number
  dbNow: Date
  runtime: AiRuntimeSettings
  scopeVersions: Record<string, number>
  halfOpenProbeScopes: CsCircuitScope[]
  burnProbeVersion: number | null
}

function classifyProviderFailure(err: unknown): {
  code: 'AI_TIMEOUT' | 'AI_PROVIDER_ERROR' | 'AI_OUTPUT_INVALID'
  countsAsUpstreamFailure: boolean
} {
  if (err instanceof LlmError) {
    if (err.code === 'timeout') {
      return { code: 'AI_TIMEOUT', countsAsUpstreamFailure: true }
    }
    if (err.code === 'output_unparseable') {
      return { code: 'AI_OUTPUT_INVALID', countsAsUpstreamFailure: false }
    }
    return {
      code: 'AI_PROVIDER_ERROR',
      countsAsUpstreamFailure: err.code === 'unavailable' || err.code === 'rate_limited',
    }
  }
  return { code: 'AI_PROVIDER_ERROR', countsAsUpstreamFailure: true }
}

/**
 * Execute one background customer-service AI auto-reply call with full S1a
 * outbound-permit linearization, 3-scope Slot 9 deadlock-free locking, and
 * post-lock single-clock Shanghai budget accounting.
 */
export async function runSystemAiTask(args: RunSystemAiTaskArgs): Promise<RunSystemAiTaskResult> {
  if (isAiOutboundHardDisabled()) {
    return { status: 'permit_rejected', reason: 'hard_disabled' }
  }
  if (args.signal?.aborted) {
    return { status: 'permit_rejected', reason: 'worker_shutdown' }
  }

  const merchantScope = merchantCircuitScope(args.merchantId)
  const burnScope = merchantBurnCircuitScope(args.merchantId)
  const allThreeScopes: CsCircuitScope[] = [merchantScope, burnScope, PLATFORM_CIRCUIT_SCOPE]
  const upstreamScopes: CsCircuitScope[] = [merchantScope, PLATFORM_CIRCUIT_SCOPE]
  const targetType = args.channel === 'pre_sales' ? 'cs_pre_sales' : 'cs_after_sales'
  const callTimeoutMs = Math.min(args.callTimeoutMs ?? config.ai.timeoutMs, 50_000)
  const probeLeaseMs = Math.max(CS_CIRCUIT_DEFAULTS.halfOpenProbeLeaseMs, callTimeoutMs + 10_000)

  // Step 1: Unlocked pre-read ONLY chooses initial Slot 9 lock modes (Astra #4.1).
  // Authorization is ALWAYS decided strictly from locked rows after Slot 9.
  const preReadRows = await prisma.customerServiceAiCircuitState.findMany({
    where: { scope: { in: allThreeScopes } },
    select: { scope: true, state: true },
  })
  const preReadState = new Map(preReadRows.map((r) => [r.scope as CsCircuitScope, r.state]))
  const desiredModes = new Map<CsCircuitScope, 'share' | 'update'>(
    allThreeScopes.map((scope) => {
      const st = preReadState.get(scope)
      return [scope, st === 'open' || st === 'half_open' ? 'update' : 'share']
    }),
  )

  // Step 2: Outbound-permit linearization tx (initial + at most 1 full retry from Slot -1).
  let permit: CommittedSystemPermit | null = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lockRequests: CsCircuitScopeLockRequest[] = allThreeScopes.map((scope) => ({
      scope,
      mode: desiredModes.get(scope) ?? 'share',
    }))

    try {
      permit = await prisma.$transaction(async (tx) => {
        // Slot -1: Platform -> Merchant upstream budget advisory exclusive locks.
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(${CS_SYSTEM_BUDGET_PLATFORM_LOCK_CLASS}::int4, ${CS_SYSTEM_BUDGET_PLATFORM_LOCK_KEY}::int4)
        `
        const merchantBudgetLockName = `cs-ai-upstream-budget:${args.merchantId}`
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtextextended(${merchantBudgetLockName}, 0))
        `

        if (isAiOutboundHardDisabled()) {
          throw new PermitRejectedError('hard_disabled')
        }
        if (args.signal?.aborted) {
          throw new PermitRejectedError('worker_shutdown')
        }

        // Slots [1] -> 2..7 -> 8 (caller strictly monotonic domain locks).
        await args.acquireDomainLocksInTx(tx)

        // Slot 9: fixed 3-scope order `merchant:<id> -> merchant_burn:<id> -> platform` (ensures row existence on SH & EX).
        const lockedModes = await lockCsCircuitScopesInTx(tx, lockRequests)

        // Single authoritative DB clock strictly AFTER acquiring Slot 9 (P1-04).
        const dbNow = args.nowOverride ?? (await readDbClockTimestamp(tx))

        const runtime = await getAiRuntimeConfig(tx)
        if (!aiCustomerServiceEnabled(runtime)) {
          const unknownModelOnly =
            !isAiOutboundHardDisabled()
            && !runtime.outboundHardDisabled
            && runtime.enabled
            && runtime.customerServiceAiEnabled
            && Boolean(runtime.apiKey)
            && !runtime.credentialError
            && resolveTrustedModelContextWindowTokens(runtime.model) === null
          throw new PermitRejectedError(
            unknownModelOnly ? 'model_context_window_unknown' : 'runtime_disabled_or_missing_key',
          )
        }

        // Evaluate already-locked Slot 9 rows (NEVER upgrades SH -> EX in-place).
        const circuitEval = await evaluateLockedCsCircuitInTx(tx, allThreeScopes, lockedModes, dbNow, {
          probeLeaseMs,
        })
        if (circuitEval.status === 'needs_ex_retry') {
          throw new PermitNeedsExRetryError(circuitEval.upgradeScopes)
        }
        if (circuitEval.status === 'blocked') {
          throw new PermitRejectedError('circuit_open', {
            blockedScope: circuitEval.blockedScope,
            blockedState: circuitEval.blockedState,
          })
        }

        const burnCircuitRow = circuitEval.rowsByScope.get(burnScope) ?? null

        // Domain validation inside locked snapshot (lease, S3 8-tuple, authEpoch, order digest, entitlement, burnObserved).
        const validation = await args.validateInTx(tx, {
          dbNow,
          runtime,
          burnCircuitRow,
        })
        if (!validation.ok) {
          throw new PermitRejectedError(validation.reason, validation.details)
        }

        // Cross-shop per-channel buyer daily limit (Asia/Shanghai day derived from post-lock dbNow).
        const dailyLimit = await checkBuyerChannelDailyLimit(tx, {
          channel: args.channel,
          buyerUserId: args.buyerUserId,
          dbNow,
        })
        if (!dailyLimit.allowed) {
          throw new PermitRejectedError('buyer_daily_limit_exceeded', {
            used: dailyLimit.used,
            limit: dailyLimit.limit,
          })
        }

        // Platform & per-merchant daily upstream attempt budgets (counts ALL rows incl. legacy pending).
        const { gte: dayStart, lt: nextDayStart } = businessDayRange(dbNow)
        const [budgetCfg, platformUsed, merchantUsed] = await Promise.all([
          getSystemConfigValues(
            ['csAiUpstreamDailyBudgetPlatform', 'csAiUpstreamDailyBudgetMerchant'],
            tx,
          ),
          tx.aiGeneration.count({
            where: {
              feature: 'customer_service_reply',
              createdAt: { gte: dayStart, lt: nextDayStart },
            },
          }),
          tx.aiGeneration.count({
            where: {
              merchantId: args.merchantId,
              feature: 'customer_service_reply',
              createdAt: { gte: dayStart, lt: nextDayStart },
            },
          }),
        ])

        if (
          budgetCfg.csAiUpstreamDailyBudgetPlatform <= 0
          || platformUsed >= budgetCfg.csAiUpstreamDailyBudgetPlatform
        ) {
          throw new PermitRejectedError('platform_upstream_budget_exceeded')
        }
        if (
          budgetCfg.csAiUpstreamDailyBudgetMerchant <= 0
          || merchantUsed >= budgetCfg.csAiUpstreamDailyBudgetMerchant
        ) {
          throw new PermitRejectedError('merchant_upstream_budget_exceeded')
        }

        if (args.signal?.aborted) {
          throw new PermitRejectedError('worker_shutdown')
        }

        // Atomic permit persistence: AiGeneration(pending, createdAt=dbNow, actorRole='system', actorUserId=NULL)
        // with stepCount/toolCallCount/stopReason strictly NULL to satisfy AiGeneration_run_fields_check.
        const gen = await tx.aiGeneration.create({
          data: {
            feature: 'customer_service_reply',
            actorUserId: null,
            merchantId: args.merchantId,
            actorRole: 'system',
            targetType,
            targetId: args.conversationId,
            provider: runtime.protocol,
            model: runtime.model,
            promptVersion: args.promptVersion,
            validatorVersion: args.validatorVersion,
            inputHash: args.inputHash,
            status: 'pending',
            createdAt: dbNow,
          },
          select: { id: true },
        })

        // Atomic lease-conditioned CAS binding `task.aiGenerationId` (S1a / P1-04).
        // Compare against live `clock_timestamp()` when no deterministic test clock override is active.
        const bound = args.nowOverride
          ? await tx.$executeRaw`
              UPDATE "CustomerServiceAiTask"
              SET "aiGenerationId" = ${gen.id}, "updatedAt" = ${dbNow}
              WHERE "id" = ${args.taskId}
                AND "status" = 'leased'
                AND "leaseToken" = ${args.leaseToken}
                AND "leaseUntil" > ${dbNow}
                AND "aiGenerationId" IS NULL
            `
          : await tx.$executeRaw`
              UPDATE "CustomerServiceAiTask"
              SET "aiGenerationId" = ${gen.id}, "updatedAt" = ${dbNow}
              WHERE "id" = ${args.taskId}
                AND "status" = 'leased'
                AND "leaseToken" = ${args.leaseToken}
                AND "leaseUntil" > ${dbNow}
                AND "leaseUntil" > clock_timestamp()
                AND "aiGenerationId" IS NULL
            `
        if (Number(bound) !== 1) {
          throw new PermitRejectedError('lease_lost')
        }

        const burnProbeVersion = circuitEval.halfOpenProbeScopes.includes(burnScope)
          ? (circuitEval.scopeVersions[burnScope] ?? null)
          : null

        return {
          generationId: gen.id,
          dbNow,
          runtime,
          scopeVersions: circuitEval.scopeVersions,
          halfOpenProbeScopes: circuitEval.halfOpenProbeScopes,
          burnProbeVersion,
        }
      })
      break
    } catch (err) {
      if (err instanceof PermitNeedsExRetryError) {
        if (attempt === 0) {
          for (const scope of err.upgradeScopes) {
            desiredModes.set(scope, 'update')
          }
          continue
        }
        return { status: 'permit_rejected', reason: 'circuit_lock_retry_exhausted' }
      }
      if (err instanceof PermitRejectedError) {
        return { status: 'permit_rejected', reason: err.reason, details: err.details }
      }
      throw err
    }
  }

  if (!permit) {
    return { status: 'permit_rejected', reason: 'permit_not_acquired' }
  }

  // Step 3: Outside ALL DB locks — execute at most ONE upstream HTTPS call (maxRetries: 0).
  // Once `permit.generationId` is committed, NEVER retry the outbound call.
  const startedAt = Date.now()
  const upstreamProbeScopes = permit.halfOpenProbeScopes.filter((s) => !s.startsWith('merchant_burn:'))

  // Write-once completion guard (`P1-06`): only transitions `pending -> succeeded | failed` ONCE.
  // Prevents any downstream governance/circuit write failure from clobbering a confirmed generation or double-counting metrics.
  let generationFinalized = false
  const finishGeneration = async (data: {
    status: 'succeeded' | 'failed'
    errorCode: string | null
    provider: string
    model: string
    inputTokens: number | null
    outputTokens: number | null
  }) => {
    if (generationFinalized) return
    const latencyMs = Date.now() - startedAt
    const updated = await prisma.aiGeneration.updateMany({
      where: { id: permit.generationId, status: 'pending' },
      data: {
        status: data.status,
        errorCode: data.errorCode,
        provider: data.provider,
        model: data.model,
        inputTokens: data.inputTokens,
        outputTokens: data.outputTokens,
        latencyMs,
        completedAt: new Date(),
      },
    })
    generationFinalized = true
    if (updated.count === 0) return
    aiGenerationTotal.inc({
      feature: 'customer_service_reply',
      status: data.status,
      error_code: data.errorCode ?? 'none',
    })
    aiGenerationDuration.observe({ feature: 'customer_service_reply' }, latencyMs / 1000)
    if (data.inputTokens != null) {
      aiTokensTotal.inc({ feature: 'customer_service_reply', direction: 'input' }, data.inputTokens)
    }
    if (data.outputTokens != null) {
      aiTokensTotal.inc({ feature: 'customer_service_reply', direction: 'output' }, data.outputTokens)
    }
    if (data.status === 'succeeded' && (data.inputTokens == null || data.outputTokens == null)) {
      csAiUsageMissingTotal.inc({ feature: 'customer_service_reply' })
    }
  }

  const recordCircuitSafe = async (params: Parameters<typeof recordCsCircuitOutcome>[0]) => {
    try {
      await recordCsCircuitOutcome(params)
    } catch (circuitErr) {
      // P1-06: Governance/circuit persistence failure MUST NEVER overwrite a confirmed model result or usage!
      logger.error(
        { err: circuitErr, generationId: permit.generationId, scopes: params.scopes, succeeded: params.succeeded },
        'failed to record CS circuit outcome; preserving confirmed generation result',
      )
    }
  }

  if (isAiOutboundHardDisabled() || args.signal?.aborted) {
    const cancelled = Boolean(args.signal?.aborted) && !isAiOutboundHardDisabled()
    await finishGeneration({
      status: 'failed',
      errorCode: cancelled ? null : 'AI_PROVIDER_ERROR',
      provider: permit.runtime.protocol,
      model: permit.runtime.model,
      inputTokens: null,
      outputTokens: null,
    })
    return {
      status: 'call_failed',
      generationId: permit.generationId,
      errorCode: cancelled ? 'CANCELLED' : 'AI_PROVIDER_ERROR',
      dbNow: permit.dbNow,
      runtime: permit.runtime,
      burnProbeVersion: permit.burnProbeVersion,
    }
  }

  const callController = new AbortController()
  const timer = setTimeout(() => callController.abort('timeout'), callTimeoutMs)
  const onExternalAbort = () => callController.abort('worker_shutdown')
  args.signal?.addEventListener('abort', onExternalAbort, { once: true })
  if (args.signal?.aborted) {
    callController.abort('worker_shutdown')
  }

  let providerName: string = permit.runtime.protocol
  let providerOutcome:
    | { ok: true; result: Awaited<ReturnType<Awaited<ReturnType<typeof getLlmProvider>>['generateStructured']>> }
    | { ok: false; err: unknown }

  try {
    const provider = await getLlmProvider({
      ...permit.runtime,
      reasoningMode: permit.runtime.customerServiceAiReasoningMode,
    })
    providerName = provider.name

    const result = await provider.generateStructured({
      model: permit.runtime.model,
      reasoningEffort: 'none',
      schemaName: args.request.schemaName,
      system: args.request.system,
      input: args.request.input,
      outputSchema: args.request.outputSchema,
      maxOutputTokens: args.request.maxOutputTokens,
      signal: callController.signal,
    })
    providerOutcome = { ok: true, result }
  } catch (err) {
    providerOutcome = { ok: false, err }
  } finally {
    clearTimeout(timer)
    args.signal?.removeEventListener('abort', onExternalAbort)
  }

  // Strictly separated from provider try/catch (P1-06):
  // Local DB/circuit write failures NEVER mutate a confirmed model outcome or token usage.
  if (providerOutcome.ok) {
    const { result } = providerOutcome
    if (result.outputCompat) {
      aiOutputCompatTotal.inc({ feature: 'customer_service_reply', kind: result.outputCompat })
    }

    await finishGeneration({
      status: 'succeeded',
      errorCode: null,
      provider: providerName,
      model: result.model || permit.runtime.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    })

    // Record ONLY upstream provider scopes (`merchant:<id>`, `platform`), NEVER `merchant_burn:<id>`.
    await recordCircuitSafe({
      scopes: upstreamScopes,
      succeeded: true,
      scopeVersions: permit.scopeVersions,
      halfOpenProbeScopes: upstreamProbeScopes,
      callStartedAt: permit.dbNow,
    })

    return {
      status: 'succeeded',
      generationId: permit.generationId,
      output: result.output,
      model: result.model || permit.runtime.model,
      dbNow: permit.dbNow,
      runtime: permit.runtime,
      usage: result.usage,
      burnProbeVersion: permit.burnProbeVersion,
    }
  }

  const abortedByShutdown = Boolean(args.signal?.aborted) || callController.signal.reason === 'worker_shutdown'
  if (abortedByShutdown) {
    await finishGeneration({
      status: 'failed',
      errorCode: null,
      provider: providerName,
      model: permit.runtime.model,
      inputTokens: null,
      outputTokens: null,
    })
    return {
      status: 'call_failed',
      generationId: permit.generationId,
      errorCode: 'CANCELLED',
      dbNow: permit.dbNow,
      runtime: permit.runtime,
      burnProbeVersion: permit.burnProbeVersion,
    }
  }

  const mapped = callController.signal.aborted
    ? { code: 'AI_TIMEOUT' as const, countsAsUpstreamFailure: true }
    : classifyProviderFailure(providerOutcome.err)

  await finishGeneration({
    status: 'failed',
    errorCode: mapped.code,
    provider: providerName,
    model: permit.runtime.model,
    inputTokens: null,
    outputTokens: null,
  })

  if (mapped.countsAsUpstreamFailure) {
    await recordCircuitSafe({
      scopes: upstreamScopes,
      succeeded: false,
      errorCode: mapped.code,
      scopeVersions: permit.scopeVersions,
      halfOpenProbeScopes: upstreamProbeScopes,
      callStartedAt: permit.dbNow,
    })
  }

  return {
    status: 'call_failed',
    generationId: permit.generationId,
    errorCode: mapped.code,
    dbNow: permit.dbNow,
    runtime: permit.runtime,
    burnProbeVersion: permit.burnProbeVersion,
  }
}
