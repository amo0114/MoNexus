// add-paid-customer-service-v1 (M2b): Platform -> merchant two-tier advisory-lock
// daily quota & controlled run container for free CS features:
//   - `customer_service_draft`
//   - `customer_service_preview`
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Never deducts paid merchant reply quota.
// - Monotonic global lock order inside permit tx (`P1-06`):
//     Slot -1 (platform -> merchant quota advisory lock)
//     -> Slot 2 SH (`pg_advisory_xact_lock_shared(20261008, 1)` platform AI config)
//     -> Slot 3 SH (`pg_advisory_xact_lock_shared(20260727, actorUserId)` account governance)
//     -> Slot 4 SH (`Merchant FOR SHARE`)
//     -> [caller `authorizeInTx(tx, runtime)` re-verifying merchant/ban/pilot/draftHash]
//     -> Slot 9 EX (`merchant:<id>` -> `platform` circuit breaker, NEVER `merchant_burn:<id>`)
// - Re-reads authoritative `AiRuntimeConfig` AFTER acquiring Slot 2 SH and constructs
//   `LlmProvider` AFTER permit commit using the locked snapshot (zero stale pre-lock provider).
// - Checks `AbortSignal` before lock, inside permit tx after acquiring locks, after permit tx,
//   and before every upstream model call (`P2-04`).
// - Honors `AI_OUTBOUND_HARD_DISABLED` BEFORE claiming quota, inside permit tx, and before each call.
// - Counts ALL today's `AiGeneration` rows (including legacy `pending`) using a single
//   post-lock `clock_timestamp()` converted to Asia/Shanghai day boundaries.
// - Deduplicates active in-flight `pending` rows per `(merchantId, feature, targetType, targetId)`
//   bounded by `deadlineMs + IN_FLIGHT_GRACE_MS` (`409 AI_GENERATION_IN_PROGRESS`).

import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { businessDayRange } from '../businessTime.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
  readDbClockTimestamp,
} from '../csLocks.js'
import { csAiHardDisabled, csCircuitOpen, HttpError } from '../httpError.js'
import { prisma } from '../prisma.js'
import { getSystemConfigValue, type SystemConfigKey } from '../systemConfig.js'
import {
  checkAndReserveCsCircuitInTx,
  CS_CIRCUIT_DEFAULTS,
  merchantCircuitScope,
  PLATFORM_CIRCUIT_SCOPE,
  recordCsCircuitOutcome,
  type CsCircuitScope,
} from './csCircuitBreaker.js'
import {
  aiGenerationDuration,
  aiGenerationTotal,
  aiOutputCompatTotal,
  aiTokensTotal,
  csAiUsageMissingTotal,
} from './metrics.js'
import { getLlmProvider, LlmError } from './provider.js'
import {
  aiCustomerServiceDraftReady,
  aiCustomerServicePreviewReady,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
  type AiRuntimeSettings,
} from './runtimeConfig.js'
import { AiTaskBudgetError, AiTaskCancelledError, type AiTaskGenerateRequest } from './task.js'

export type CsFreeAiFeature = 'customer_service_draft' | 'customer_service_preview'

const CS_FREE_QUOTA_PLATFORM_LOCK_CLASS = 20261221
const IN_FLIGHT_GRACE_MS = 5_000

const FEATURE_LOCK_KEY: Record<CsFreeAiFeature, number> = {
  customer_service_draft: 1,
  customer_service_preview: 2,
}

const FEATURE_QUOTA_KEYS: Record<CsFreeAiFeature, { platform: SystemConfigKey; merchant: SystemConfigKey }> = {
  customer_service_draft: {
    platform: 'csAiDraftDailyQuotaPlatform',
    merchant: 'csAiDraftDailyQuotaMerchant',
  },
  customer_service_preview: {
    platform: 'csAiPreviewDailyQuotaPlatform',
    merchant: 'csAiPreviewDailyQuotaMerchant',
  },
}

type CsFailureCode = 'AI_TIMEOUT' | 'AI_PROVIDER_ERROR' | 'AI_OUTPUT_INVALID'

function failureForCsFree(err: unknown): { code: CsFailureCode; httpError: HttpError; countsAsUpstreamFailure: boolean } {
  if (err instanceof LlmError) {
    if (err.code === 'timeout') {
      return {
        code: 'AI_TIMEOUT',
        httpError: new HttpError(504, 'AI_TIMEOUT', 'AI 响应超时，请稍后重试或继续手动编辑'),
        countsAsUpstreamFailure: true,
      }
    }
    if (err.code === 'output_unparseable') {
      return {
        code: 'AI_OUTPUT_INVALID',
        httpError: new HttpError(502, 'AI_OUTPUT_INVALID', 'AI 返回内容格式无效，请稍后重试'),
        countsAsUpstreamFailure: false,
      }
    }
    return {
      code: 'AI_PROVIDER_ERROR',
      httpError: new HttpError(502, 'AI_PROVIDER_ERROR', 'AI 服务暂时不可用，请稍后重试或继续手动编辑'),
      countsAsUpstreamFailure: err.code === 'unavailable' || err.code === 'rate_limited',
    }
  }
  return {
    code: 'AI_OUTPUT_INVALID',
    httpError: new HttpError(502, 'AI_OUTPUT_INVALID', 'AI 返回内容未能通过校验，请稍后重试'),
    countsAsUpstreamFailure: false,
  }
}

export interface CsFreeAiTask {
  readonly generationId: number
  readonly signal: AbortSignal
  remainingMs(): number
  generate(req: AiTaskGenerateRequest): Promise<unknown>
}

export interface RunCsFreeAiTaskArgs<T> {
  feature: CsFreeAiFeature
  merchantId: number
  actorUserId: number
  targetType: 'cs_config'
  targetId: number
  promptVersion: string
  validatorVersion: string
  inputHash: string
  /** Whole-run deadline shared by all model calls in this generation (e.g. 1 call for draft, 3 for preview). */
  deadlineMs: number
  /** Single-call timeout cap inside the shared deadline. */
  callTimeoutMs?: number
  signal?: AbortSignal
  /** Optional clock override for deterministic Shanghai midnight tests. */
  nowOverride?: Date
  /**
   * Caller-supplied authorization check executed INSIDE the permit transaction
   * AFTER acquiring Slot -1 -> Slot 2 SH -> Slot 3 SH -> Slot 4 SH and re-reading
   * authoritative `AiRuntimeConfig`. Must throw HttpError on revocation.
   */
  authorizeInTx?: (tx: Prisma.TransactionClient, runtime: AiRuntimeSettings) => Promise<void>
  /**
   * Optional lightweight pre-call re-verification invoked before each subsequent
   * model call (e.g. calls 2 & 3 of preview) to abort immediately on mid-suite revocation.
   */
  reverifyBeforeCall?: (lockedRuntimeVersion: number) => Promise<void>
  run: (task: CsFreeAiTask) => Promise<{ value: T; stopReason?: string }>
}

interface ClaimedSlot {
  generationId: number
  dbNow: Date
  runtime: AiRuntimeSettings
  scopeVersions: Record<string, number>
  halfOpenProbeScopes: CsCircuitScope[]
}

async function claimCsFreeQuotaSlot(
  args: Pick<
    RunCsFreeAiTaskArgs<unknown>,
    | 'feature'
    | 'merchantId'
    | 'actorUserId'
    | 'targetType'
    | 'targetId'
    | 'promptVersion'
    | 'validatorVersion'
    | 'inputHash'
    | 'deadlineMs'
    | 'signal'
    | 'nowOverride'
    | 'authorizeInTx'
  >,
): Promise<ClaimedSlot> {
  const keys = FEATURE_QUOTA_KEYS[args.feature]
  const merchantLockName = `cs-free-quota:${args.feature}:${args.merchantId}`
  const circuitScopes: CsCircuitScope[] = [merchantCircuitScope(args.merchantId), PLATFORM_CIRCUIT_SCOPE]

  return prisma.$transaction(async (tx) => {
    // 1. Slot -1: Platform-level -> Merchant-level quota advisory lock.
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(${CS_FREE_QUOTA_PLATFORM_LOCK_CLASS}::int4, ${FEATURE_LOCK_KEY[args.feature]}::int4)
    `
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${merchantLockName}, 0))
    `

    // Re-check disconnect & hard kill-switch immediately after acquiring quota locks (`P2-04`).
    if (args.signal?.aborted) {
      throw new AiTaskCancelledError()
    }
    if (isAiOutboundHardDisabled()) {
      throw csAiHardDisabled('AI 客服已由进程级硬熔断暂停，暂不可使用免费起草或预览')
    }

    // 2. Monotonic governance & config locks: Slot 2 SH -> Slot 3 SH -> Slot 4 SH (`P1-06`).
    await lockPlatformAiConfigShared(tx)
    await lockAccountGovernanceSharedAsc(tx, [args.actorUserId])
    await lockMerchantRowShared(tx, args.merchantId)

    // Re-read authoritative runtime inside Slot 2 SH.
    const runtime = await getAiRuntimeConfig(tx)
    if (!runtime.enabled || !runtime.customerServiceAiEnabled || !runtime.apiKey || runtime.credentialError) {
      throw new HttpError(404, 'CS_FEATURE_DISABLED', '当前店铺暂未开放客服 AI 起草或预览功能')
    }
    const capabilityReady =
      args.feature === 'customer_service_draft'
        ? aiCustomerServiceDraftReady(runtime)
        : aiCustomerServicePreviewReady(runtime)
    if (!capabilityReady) {
      throw new HttpError(
        409,
        'MODEL_CAPABILITY_UNAVAILABLE',
        args.feature === 'customer_service_draft'
          ? '当前 AI 模型渠道尚未通过受信任登记验证，或输出能力不足 2,048 tokens，暂不可使用免费 AI 起草'
          : '当前 AI 模型渠道尚未通过受信任登记验证或能力不足，暂不可执行客服 AI 预览测试',
      )
    }

    // Caller re-verifies shop ownership, active status, owner ban, pilot coverage, and (for preview) draftHash.
    if (args.authorizeInTx) {
      await args.authorizeInTx(tx, runtime)
    }

    // Re-check cancellation after governance locks & caller re-authorization (`P2-R2-03`).
    if (args.signal?.aborted) {
      throw new AiTaskCancelledError()
    }

    // Single authoritative post-lock DB clock -> Asia/Shanghai day boundaries.
    const dbNow = args.nowOverride ?? (await readDbClockTimestamp(tx))
    const { gte: dayStart, lt: nextDayStart } = businessDayRange(dbNow)
    const inFlightSince = new Date(dbNow.getTime() - args.deadlineMs - IN_FLIGHT_GRACE_MS)

    // In-flight deduplication per (merchantId, feature, targetType, targetId).
    const inFlight = await tx.aiGeneration.count({
      where: {
        merchantId: args.merchantId,
        feature: args.feature,
        targetType: args.targetType,
        targetId: args.targetId,
        status: 'pending',
        createdAt: { gt: inFlightSince },
      },
    })
    if (inFlight > 0) {
      throw new HttpError(409, 'AI_GENERATION_IN_PROGRESS', '上一次客服 AI 生成或预览仍在进行中，请稍后重试')
    }

    // Two-tier daily quota check (platform -> merchant); intentionally counts legacy `pending` rows too.
    const [platformQuota, merchantQuota, platformUsed, merchantUsed] = await Promise.all([
      getSystemConfigValue(keys.platform, tx),
      getSystemConfigValue(keys.merchant, tx),
      tx.aiGeneration.count({
        where: {
          feature: args.feature,
          createdAt: { gte: dayStart, lt: nextDayStart },
        },
      }),
      tx.aiGeneration.count({
        where: {
          merchantId: args.merchantId,
          feature: args.feature,
          createdAt: { gte: dayStart, lt: nextDayStart },
        },
      }),
    ])

    if (platformQuota <= 0 || platformUsed >= platformQuota) {
      throw new HttpError(429, 'AI_QUOTA_EXCEEDED', '平台今日免费客服 AI 配额已用完，请明天再试')
    }
    if (merchantQuota <= 0 || merchantUsed >= merchantQuota) {
      throw new HttpError(429, 'AI_QUOTA_EXCEEDED', '店铺今日免费客服 AI 配额已用完，请明天再试')
    }

    // 3. Slot 9 circuit check & atomic single-probe half_open reservation (`merchant:<id>` -> `platform`).
    //    Probe lease covers the full task deadline + grace so 90s previews never lose their lease mid-run (`P1-05`).
    const probeLeaseMs = Math.max(CS_CIRCUIT_DEFAULTS.halfOpenProbeLeaseMs, args.deadlineMs + IN_FLIGHT_GRACE_MS)
    const circuit = await checkAndReserveCsCircuitInTx(tx, circuitScopes, dbNow, { probeLeaseMs })
    if (!circuit.allowed) {
      throw csCircuitOpen('AI 服务当前处于熔断保护状态，请稍后再试或继续手动编辑')
    }

    // Final cancellation check AFTER Slot 9 lock wait and BEFORE inserting AiGeneration (`P2-R2-03`):
    // throwing here cleanly rolls back the entire permit tx (0 AiGeneration rows, 0 half_open promotion).
    if (args.signal?.aborted) {
      throw new AiTaskCancelledError()
    }

    const row = await tx.aiGeneration.create({
      data: {
        feature: args.feature,
        actorUserId: args.actorUserId,
        merchantId: args.merchantId,
        actorRole: 'merchant',
        targetType: args.targetType,
        targetId: args.targetId,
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

    return {
      generationId: row.id,
      dbNow,
      runtime,
      scopeVersions: circuit.scopeVersions,
      halfOpenProbeScopes: circuit.halfOpenProbeScopes,
    }
  })
}

/**
 * Controlled run container for free CS features (`customer_service_draft` & `customer_service_preview`).
 * Supports 1 call (draft) or 3 independent calls (preview suite) billed as 1 `AiGeneration` + 1 daily slot.
 */
export async function runCsFreeAiTask<T>(args: RunCsFreeAiTaskArgs<T>): Promise<{ generationId: number; value: T }> {
  // Fast pre-lock guards before touching any advisory locks or AiGeneration.
  if (isAiOutboundHardDisabled()) {
    throw csAiHardDisabled('AI 客服已由进程级硬熔断暂停，暂不可使用免费起草或预览')
  }
  if (args.signal?.aborted) throw new AiTaskCancelledError()

  // Permit tx acquires Slot -1 -> 2 SH -> 3 SH -> 4 SH -> authorizeInTx -> Slot 9 EX.
  const claimed = await claimCsFreeQuotaSlot(args)
  const circuitScopes: CsCircuitScope[] = [merchantCircuitScope(args.merchantId), PLATFORM_CIRCUIT_SCOPE]

  const controller = new AbortController()
  const startedAt = Date.now()
  const deadline = startedAt + args.deadlineMs
  const deadlineTimer = setTimeout(() => controller.abort('timeout'), args.deadlineMs)
  const onExternalAbort = () => controller.abort('client_disconnected')
  args.signal?.addEventListener('abort', onExternalAbort, { once: true })
  if (args.signal?.aborted) {
    controller.abort('client_disconnected')
  }

  let steps = 0
  let inputTokens: number | null = 0
  let outputTokens: number | null = 0
  let reportedModel = claimed.runtime.model
  let reportedProvider: string = claimed.runtime.protocol

  type Outcome = { status: 'succeeded' | 'failed'; errorCode: CsFailureCode | null; stopReason: string | null }

  const finish = async (data: Outcome) => {
    const latencyMs = Date.now() - startedAt
    await prisma.aiGeneration.update({
      where: { id: claimed.generationId },
      data: {
        status: data.status,
        errorCode: data.errorCode,
        provider: reportedProvider,
        model: reportedModel,
        inputTokens: steps === 0 ? null : inputTokens,
        outputTokens: steps === 0 ? null : outputTokens,
        latencyMs,
        completedAt: new Date(),
      },
    })
    aiGenerationTotal.inc({ feature: args.feature, status: data.status, error_code: data.errorCode ?? 'none' })
    aiGenerationDuration.observe({ feature: args.feature }, latencyMs / 1000)
    if (steps > 0 && inputTokens != null) aiTokensTotal.inc({ feature: args.feature, direction: 'input' }, inputTokens)
    if (steps > 0 && outputTokens != null) aiTokensTotal.inc({ feature: args.feature, direction: 'output' }, outputTokens)
    if (steps > 0 && data.status === 'succeeded' && (inputTokens == null || outputTokens == null)) {
      csAiUsageMissingTotal.inc({ feature: args.feature })
    }
  }

  const remainingMs = () => deadline - Date.now()

  try {
    if (controller.signal.aborted) {
      throw controller.signal.reason === 'client_disconnected' ? new AiTaskCancelledError() : new AiTaskBudgetError()
    }

    // Construct provider ONLY AFTER permit commit using the locked authoritative runtime snapshot (`P1-06`).
    const provider = await getLlmProvider({
      ...claimed.runtime,
      reasoningMode: claimed.runtime.customerServiceAiReasoningMode,
    })
    reportedProvider = provider.name

    const task: CsFreeAiTask = {
      generationId: claimed.generationId,
      signal: controller.signal,
      remainingMs,
      async generate(req) {
        if (isAiOutboundHardDisabled()) throw new LlmError('unavailable')
        if (args.signal?.aborted || controller.signal.aborted) {
          throw args.signal?.aborted || controller.signal.reason === 'client_disconnected'
            ? new AiTaskCancelledError()
            : new LlmError('timeout')
        }
        // On subsequent calls inside a multi-call suite (preview calls 2 & 3), re-verify no revocation occurred.
        if (steps > 0 && args.reverifyBeforeCall) {
          await args.reverifyBeforeCall(claimed.runtime.version)
          // Re-check cancellation immediately AFTER async reverifyBeforeCall (`P2-R2-03`).
          if (args.signal?.aborted || controller.signal.aborted) {
            throw args.signal?.aborted || controller.signal.reason === 'client_disconnected'
              ? new AiTaskCancelledError()
              : new LlmError('timeout')
          }
        }
        const callBudget = Math.min(args.callTimeoutMs ?? config.ai.timeoutMs, remainingMs())
        if (callBudget <= 0) throw new AiTaskBudgetError()

        steps += 1
        const call = new AbortController()
        const callTimer = setTimeout(() => call.abort(), callBudget)
        const onRunAbort = () => call.abort()
        controller.signal.addEventListener('abort', onRunAbort, { once: true })
        // Sync abort state after listener registration so an abort racing right before registration is never missed (`P2-R2-03`).
        if (args.signal?.aborted || controller.signal.aborted) {
          call.abort()
          clearTimeout(callTimer)
          controller.signal.removeEventListener('abort', onRunAbort)
          throw args.signal?.aborted || controller.signal.reason === 'client_disconnected'
            ? new AiTaskCancelledError()
            : new LlmError('timeout')
        }
        try {
          const result = await provider.generateStructured({
            model: claimed.runtime.model,
            reasoningEffort: 'none',
            schemaName: req.schemaName,
            system: req.system,
            input: req.input,
            outputSchema: req.outputSchema,
            maxOutputTokens: req.maxOutputTokens,
            signal: call.signal,
          })
          inputTokens = inputTokens == null || result.usage.inputTokens == null ? null : inputTokens + result.usage.inputTokens
          outputTokens = outputTokens == null || result.usage.outputTokens == null ? null : outputTokens + result.usage.outputTokens
          reportedModel = result.model || claimed.runtime.model
          if (result.outputCompat) aiOutputCompatTotal.inc({ feature: args.feature, kind: result.outputCompat })
          if (args.signal?.aborted || controller.signal.reason === 'client_disconnected') throw new AiTaskCancelledError()
          return result.output
        } catch (err) {
          inputTokens = null
          outputTokens = null
          if (args.signal?.aborted || controller.signal.reason === 'client_disconnected') throw new AiTaskCancelledError()
          if (call.signal.aborted) throw new LlmError('timeout')
          throw err
        } finally {
          clearTimeout(callTimer)
          controller.signal.removeEventListener('abort', onRunAbort)
        }
      },
    }

    const out = await args.run(task)
    await finish({ status: 'succeeded', errorCode: null, stopReason: out.stopReason ?? 'completed' })
    if (steps > 0) {
      await recordCsCircuitOutcome({
        scopes: circuitScopes,
        succeeded: true,
        scopeVersions: claimed.scopeVersions,
        halfOpenProbeScopes: claimed.halfOpenProbeScopes,
        callStartedAt: claimed.dbNow,
      })
    }
    return { generationId: claimed.generationId, value: out.value }
  } catch (err) {
    if (err instanceof AiTaskCancelledError) {
      await finish({ status: 'failed', errorCode: null, stopReason: 'cancelled' })
      throw err
    }
    if (err instanceof AiTaskBudgetError) {
      await finish({ status: 'failed', errorCode: 'AI_TIMEOUT', stopReason: 'timeout' })
      await recordCsCircuitOutcome({
        scopes: circuitScopes,
        succeeded: false,
        errorCode: 'AI_TIMEOUT',
        scopeVersions: claimed.scopeVersions,
        halfOpenProbeScopes: claimed.halfOpenProbeScopes,
        callStartedAt: claimed.dbNow,
      })
      throw new HttpError(504, 'AI_TIMEOUT', 'AI 处理超出总耗时限制，请稍后重试')
    }
    if (err instanceof HttpError) {
      await finish({
        status: 'failed',
        errorCode: err.code === 'AI_OUTPUT_INVALID' ? 'AI_OUTPUT_INVALID' : null,
        stopReason: 'rejected',
      })
      throw err
    }
    const mapped = failureForCsFree(err)
    await finish({ status: 'failed', errorCode: mapped.code, stopReason: mapped.code.toLowerCase() })
    if (mapped.countsAsUpstreamFailure) {
      await recordCsCircuitOutcome({
        scopes: circuitScopes,
        succeeded: false,
        errorCode: mapped.code,
        scopeVersions: claimed.scopeVersions,
        halfOpenProbeScopes: claimed.halfOpenProbeScopes,
        callStartedAt: claimed.dbNow,
      })
    }
    throw mapped.httpError
  } finally {
    clearTimeout(deadlineTimer)
    args.signal?.removeEventListener('abort', onExternalAbort)
  }
}
