// add-ai-model-channel-registry (PR 1 / Astra R1+R2 R01–R30):
// Admin model channel registry management, constrained metadata discovery, and
// two-phase structured generation probe (`pending -> verify -> enabled`).
//
// Red lines:
// - Mounted strictly under `/api/admin/ai` (authenticate -> active -> admin -> MFA -> ai.manage -> no-store).
// - NEVER holds PostgreSQL advisory locks (`Slot 2 EX`) across external HTTP calls.
// - Discovery and probe ONLY ever send the currently saved `AiRuntimeConfig` API key to the
//   currently saved `(protocol, baseUrlNormalized, modelId)` triple — NEVER to arbitrary client URLs (R20).
// - Probe failure on a new `pending` row keeps `status='pending'` and NEVER grants commercial eligibility (R22).
// - Late probe completions check `probeRevision`, `row.version`, `runtime.version`, exact channel triple,
//   `apiKeyCiphertext`, admin active status, and `AI_OUTBOUND_HARD_DISABLED` under Slot 2 EX (R23–R25).
// - All writes that alter effective capabilities for the active channel bump `AiRuntimeConfig.version`
//   (ONLY when an existing `AiRuntimeConfig` row exists; never fabricates partial rows!) and atomically
//   downgrade `csPaidPurchaseMode`/`csTrialMode` (preserving `csPreSalesMode`, never auto-upgrading).

import { Prisma, type AiModelChannelRegistry } from '@prisma/client'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { config } from '../../config/index.js'
import { downgradeCsCommercialRolloutIfNeededInTx } from '../../lib/ai/csRolloutSafety.js'
import { normalizeAiBaseUrl } from '../../lib/ai/endpoint.js'
import { discoverChannelModelMetadata, type ModelDiscoveryReport } from '../../lib/ai/modelDiscovery.js'
import {
  buildChannelModelIdentity,
  computeChannelKeyHash,
  evaluateCsFeatureCapabilities,
  evidenceNoteContainsPotentialSecret,
  MODEL_CONTEXT_WINDOW_MAX,
  MODEL_CONTEXT_WINDOW_MIN,
  MODEL_ID_REGEX,
  MODEL_MAX_INPUT_MAX,
  MODEL_MAX_INPUT_MIN,
  MODEL_MAX_OUTPUT_MAX,
  MODEL_MAX_OUTPUT_MIN,
  MODEL_SOURCE_KINDS,
  type ModelResolution,
  type ModelSourceKind,
} from '../../lib/ai/modelRegistry.js'
import { lookupBuiltinOfficialModel } from '../../lib/ai/modelWindows.js'
import { AI_PROTOCOLS, type AiProtocol } from '../../lib/ai/protocol.js'
import {
  classifyProbeError,
  makeStructuredProbeError,
  sanitizeAuditUpstreamCode,
  type ModelProbeErrorCode,
  type StructuredProbeError,
} from '../../lib/ai/probeError.js'
import { getLlmProvider } from '../../lib/ai/provider.js'
import {
  aiCustomerServiceConfigReady,
  aiCustomerServiceDraftReady,
  aiCustomerServicePreviewReady,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
  resolveAiRuntimeConfig,
} from '../../lib/ai/runtimeConfig.js'
import { lockPlatformAiConfigExclusive, readDbClockTimestamp } from '../../lib/csLocks.js'
import { badRequest, conflict, csAiHardDisabled, notFound, tooManyRequests } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { idParamSchema, validate } from '../../middlewares/validate.js'
import { authorization } from '../adminAuthorization/service.js'
import {
  buildModelProbeAiContext,
  isValidStrictProbeOutput,
  MODEL_PROBE_OUTPUT_SCHEMA,
  MODEL_PROBE_SYSTEM_PROMPT,
} from './aiModelProbeAiContext.js'

const PROBE_TIMEOUT_MS = 15_000
const PROBE_LEASE_MS = 30_000
const PROBE_MAX_OUTPUT_TOKENS_CAP = 1_024

export type { ModelProbeErrorCode, StructuredProbeError }

interface StoredPendingCapabilities {
  contextWindowTokens: number
  maxInputTokens: number | null
  maxOutputTokens: number | null
}

interface StoredPendingEvidence {
  sourceKind: ModelSourceKind
  evidenceNote: string
  discoveredAt: string | null
  declaredMinContextTokens: number | null
  truncationRule: 'conservative_tier_floor' | null
  discoveredRuntimeVersion: number | null
}

const pendingCapabilitiesSchema = z.object({
  contextWindowTokens: z.number().int().min(MODEL_CONTEXT_WINDOW_MIN).max(MODEL_CONTEXT_WINDOW_MAX),
  maxInputTokens: z.number().int().min(MODEL_MAX_INPUT_MIN).max(MODEL_MAX_INPUT_MAX).nullable(),
  maxOutputTokens: z.number().int().min(MODEL_MAX_OUTPUT_MIN).max(MODEL_MAX_OUTPUT_MAX).nullable(),
}).strict()

const pendingEvidenceSchema = z.object({
  sourceKind: z.enum(MODEL_SOURCE_KINDS),
  evidenceNote: z.string().trim().min(4).max(500),
  discoveredAt: z.string().max(64).nullable(),
  declaredMinContextTokens: z.number().int().positive().max(100_000_000).nullable(),
  truncationRule: z.enum(['conservative_tier_floor']).nullable(),
  discoveredRuntimeVersion: z.number().int().min(1).max(2_147_483_646).nullable().optional(),
}).strict()

// P1-R3-02: Only statuses where the upstream channel actually answered with the matched model entry
// are authoritative; transient failures (429/timeout/unavailable/etc.) MUST NEVER erase prior evidence.
const AUTHORITATIVE_DISCOVERY_STATUSES = new Set(['matched', 'metadata_missing'])

const versionSchema = z.number().int().min(0).max(2_147_483_646)
const positiveVersionSchema = z.number().int().min(1).max(2_147_483_646)

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['pending', 'enabled', 'disabled']).optional(),
  protocol: z.enum(AI_PROTOCOLS).optional(),
  q: z.string().trim().max(100).optional(),
}).strict()

const discoverBodySchema = z.object({
  expectedRuntimeVersion: versionSchema,
}).strict()

const createRegistryBodySchema = z.object({
  expectedRuntimeVersion: versionSchema.optional(),
  protocol: z.enum(AI_PROTOCOLS),
  baseUrl: z.string().trim().min(8).max(2048),
  modelId: z.string().trim().min(1).max(200).regex(MODEL_ID_REGEX, '模型名称格式不正确'),
  contextWindowTokens: z.number().int().min(MODEL_CONTEXT_WINDOW_MIN).max(MODEL_CONTEXT_WINDOW_MAX),
  maxInputTokens: z.number().int().min(MODEL_MAX_INPUT_MIN).max(MODEL_MAX_INPUT_MAX).nullable().optional(),
  maxOutputTokens: z.number().int().min(MODEL_MAX_OUTPUT_MIN).max(MODEL_MAX_OUTPUT_MAX).nullable().optional(),
  sourceKind: z.enum(MODEL_SOURCE_KINDS),
  evidenceNote: z.string().trim().min(4, '来源说明至少需要 4 个字符').max(500, '来源说明不能超过 500 个字符'),
  manualConfirmed: z.boolean().optional(),
  discoveredAt: z.string().trim().max(64).nullable().optional(),
  declaredMinContextTokens: z.number().int().positive().max(100_000_000).nullable().optional(),
  truncationRule: z.enum(['conservative_tier_floor']).nullable().optional(),
}).strict()

const updateRegistryBodySchema = z.object({
  expectedVersion: positiveVersionSchema,
  expectedRuntimeVersion: versionSchema.optional(),
  contextWindowTokens: z.number().int().min(MODEL_CONTEXT_WINDOW_MIN).max(MODEL_CONTEXT_WINDOW_MAX),
  maxInputTokens: z.number().int().min(MODEL_MAX_INPUT_MIN).max(MODEL_MAX_INPUT_MAX).nullable().optional(),
  maxOutputTokens: z.number().int().min(MODEL_MAX_OUTPUT_MIN).max(MODEL_MAX_OUTPUT_MAX).nullable().optional(),
  sourceKind: z.enum(MODEL_SOURCE_KINDS),
  evidenceNote: z.string().trim().min(4, '来源说明至少需要 4 个字符').max(500, '来源说明不能超过 500 个字符'),
  manualConfirmed: z.boolean().optional(),
  discoveredAt: z.string().trim().max(64).nullable().optional(),
  declaredMinContextTokens: z.number().int().positive().max(100_000_000).nullable().optional(),
  truncationRule: z.enum(['conservative_tier_floor']).nullable().optional(),
}).strict()

const verifyRegistryBodySchema = z.object({
  expectedVersion: positiveVersionSchema,
  expectedRuntimeVersion: versionSchema,
}).strict()

const disableRegistryBodySchema = z.object({
  expectedVersion: positiveVersionSchema,
  expectedRuntimeVersion: versionSchema.optional(),
}).strict()

const restoreBuiltinBodySchema = z.object({
  expectedVersion: positiveVersionSchema,
  expectedRuntimeVersion: versionSchema.optional(),
  confirmRestoreBuiltin: z.literal(true),
}).strict()

// Singleflight per-runtime-config guard for metadata discovery (max 1 concurrent discover per saved config).
const inflightDiscoveryKeys = new Set<string>()

// Optional test-only fetcher override for deterministic metadata discovery integration tests.
let discoveryFetcherOverride: typeof globalThis.fetch | null = null
export function setModelDiscoveryFetcherForTests(fetcher: typeof globalThis.fetch | null): void {
  discoveryFetcherOverride = fetcher
}

function validateCapabilityRelations(input: {
  contextWindowTokens: number
  maxInputTokens?: number | null
  maxOutputTokens?: number | null
  sourceKind: ModelSourceKind
  evidenceNote: string
  manualConfirmed?: boolean
}) {
  if (input.maxInputTokens != null && input.maxInputTokens > input.contextWindowTokens) {
    throw badRequest('最大输入 Token 不能大于总上下文窗口')
  }
  if (input.maxOutputTokens != null && input.maxOutputTokens > input.contextWindowTokens) {
    throw badRequest('最大输出 Token 不能大于总上下文窗口')
  }
  if (evidenceNoteContainsPotentialSecret(input.evidenceNote)) {
    throw badRequest('来源说明不能包含 API Key、Authorization 头或私钥等敏感信息')
  }
  if (input.sourceKind === 'manual' && input.manualConfirmed !== true) {
    throw badRequest('手工补录渠道能力必须勾选二次确认')
  }
}

export function serializeModelResolution(res: ModelResolution) {
  return {
    status: res.status,
    source: res.source,
    channelKey: res.channelKey,
    protocol: res.protocol,
    baseUrlNormalized: res.baseUrlNormalized,
    modelId: res.modelId,
    registryId: res.registryId,
    capabilityRevision: res.capabilityRevision,
    catalogVersion: res.catalogVersion,
    contextWindowTokens: res.contextWindowTokens,
    maxInputTokens: res.maxInputTokens,
    maxOutputTokens: res.maxOutputTokens,
    sourceKind: res.sourceKind,
    verifiedAt: res.verifiedAt ? res.verifiedAt.toISOString() : null,
    hasPendingRevision: res.hasPendingRevision,
    replyEligible: res.replyEligible,
    previewEligible: res.previewEligible,
    draftEligible: res.draftEligible,
    capabilityDeficits: res.capabilityDeficits,
  }
}

function serializeRegistryRow(row: AiModelChannelRegistry) {
  const parsedPendingCap = row.pendingCapabilities ? pendingCapabilitiesSchema.safeParse(row.pendingCapabilities) : null
  const parsedPendingEv = row.pendingEvidence ? pendingEvidenceSchema.safeParse(row.pendingEvidence) : null
  const effectiveElig =
    row.status === 'enabled' && row.contextWindowTokens !== null
      ? evaluateCsFeatureCapabilities({
          contextWindowTokens: row.contextWindowTokens,
          maxInputTokens: row.maxInputTokens,
          maxOutputTokens: row.maxOutputTokens,
        })
      : { replyEligible: false, previewEligible: false, draftEligible: false, capabilityDeficits: [] }

  const builtinMatch = lookupBuiltinOfficialModel(
    row.protocol as AiProtocol,
    row.baseUrlNormalized,
    row.modelId,
  )

  return {
    id: row.id,
    protocol: row.protocol as AiProtocol,
    baseUrlNormalized: row.baseUrlNormalized,
    modelId: row.modelId,
    status: row.status as 'pending' | 'enabled' | 'disabled',
    contextWindowTokens: row.contextWindowTokens,
    maxInputTokens: row.maxInputTokens,
    maxOutputTokens: row.maxOutputTokens,
    sourceKind: row.sourceKind,
    evidenceNote: row.evidenceNote,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    pendingRevision: row.pendingRevision,
    pendingCapabilities: parsedPendingCap?.success ? parsedPendingCap.data : null,
    pendingEvidence: parsedPendingEv?.success
      ? {
          sourceKind: parsedPendingEv.data.sourceKind,
          evidenceNote: parsedPendingEv.data.evidenceNote,
          discoveredAt: parsedPendingEv.data.discoveredAt,
          declaredMinContextTokens: parsedPendingEv.data.declaredMinContextTokens,
          truncationRule: parsedPendingEv.data.truncationRule,
          discoveredRuntimeVersion: parsedPendingEv.data.discoveredRuntimeVersion ?? null,
        }
      : null,
    probeStatus: row.probeStatus as 'idle' | 'running' | 'passed' | 'failed',
    probeRevision: row.probeRevision,
    probeStartedAt: row.probeStartedAt ? row.probeStartedAt.toISOString() : null,
    probeFinishedAt: row.probeFinishedAt ? row.probeFinishedAt.toISOString() : null,
    probeErrorCode: row.probeErrorCode,
    probeInputTokens: row.probeInputTokens,
    probeOutputTokens: row.probeOutputTokens,
    version: row.version,
    capabilityRevision: row.capabilityRevision,
    hasBuiltinDefault: builtinMatch !== null,
    builtinDefaultCapabilities: builtinMatch
      ? {
          vendor: builtinMatch.vendor,
          contextWindowTokens: builtinMatch.contextWindowTokens,
          maxInputTokens: builtinMatch.maxInputTokens,
          maxOutputTokens: builtinMatch.maxOutputTokens,
        }
      : null,
    replyEligible: effectiveElig.replyEligible,
    previewEligible: effectiveElig.previewEligible,
    draftEligible: effectiveElig.draftEligible,
    capabilityDeficits: effectiveElig.capabilityDeficits,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function countActiveSubscriptions(client: Pick<Prisma.TransactionClient, 'customerServiceEntitlement'> | typeof prisma, dbNow: Date): Promise<number> {
  return client.customerServiceEntitlement.count({
    where: {
      status: 'active',
      startsAt: { lte: dbNow },
      endsAt: { gt: dbNow },
    },
  })
}

function matchesActiveRuntime(
  runtime: { protocol: AiProtocol; baseUrl: string; model: string },
  row: { protocol: string; baseUrlNormalized: string; modelId: string },
): boolean {
  const id = buildChannelModelIdentity(runtime.protocol, runtime.baseUrl, runtime.model)
  if (!id) return false
  return (
    id.protocol === row.protocol
    && id.baseUrlNormalized === row.baseUrlNormalized
    && id.modelId === row.modelId
  )
}

const DISCOVERY_AUTH_ACTION = '自动识别 AI 模型能力'
const DISCOVERY_FAILURE_ACTION = '自动识别 AI 模型能力失败'
const DISCOVERY_LOG_PAGE_SIZE = 200
const DISCOVERY_LOG_MAX_PAGES = 25

function discoveryLogMatchesCapabilities(
  parsed: Record<string, unknown>,
  params: {
    contextWindowTokens: number
    maxInputTokens: number | null
    maxOutputTokens: number | null
    declaredMinContextTokens?: number | null
  },
): boolean {
  return (
    parsed.status === 'matched'
    && parsed.hasBelowMinimumDeclaration !== true
    && parsed.declaredMinContextTokens === params.declaredMinContextTokens
    && parsed.suggestedContextWindowTokens === params.contextWindowTokens
    && (parsed.suggestedMaxInputTokens ?? null) === params.maxInputTokens
    && (parsed.suggestedMaxOutputTokens ?? null) === params.maxOutputTokens
  )
}

async function scanAuthoritativeDiscoveryLogsInTx(
  tx: Prisma.TransactionClient,
  params: {
    runtimeVersion: number
    protocol: AiProtocol
    baseUrlNormalized: string
    modelId: string
    matchExactDiscovery?: {
      discoveredAt: string
      declaredMinContextTokens: number
      contextWindowTokens: number
      maxInputTokens: number | null
      maxOutputTokens: number | null
    }
  },
): Promise<{
  latest: Record<string, unknown> | null
  matchedEarlierEquivalent: boolean
  truncated: boolean
}> {
  let cursorId: number | undefined
  let latest: Record<string, unknown> | null = null
  let matchedEarlierEquivalent = false

  for (let page = 0; page < DISCOVERY_LOG_MAX_PAGES; page += 1) {
    const batch = await tx.adminLog.findMany({
      where: {
        action: DISCOVERY_AUTH_ACTION,
        targetType: 'aiRuntimeConfig',
        targetId: 1,
        ...(cursorId !== undefined ? { id: { lt: cursorId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: DISCOVERY_LOG_PAGE_SIZE,
      select: { id: true, detail: true },
    })

    for (const log of batch) {
      if (!log.detail) continue
      try {
        const parsed = JSON.parse(log.detail) as Record<string, unknown>
        if (
          parsed.runtimeVersion === params.runtimeVersion
          && parsed.protocol === params.protocol
          && parsed.baseUrlNormalized === params.baseUrlNormalized
          && parsed.modelId === params.modelId
          && typeof parsed.status === 'string'
          && AUTHORITATIVE_DISCOVERY_STATUSES.has(parsed.status)
        ) {
          if (latest === null) {
            latest = parsed
            if (!params.matchExactDiscovery) {
              return { latest, matchedEarlierEquivalent: false, truncated: false }
            }
            if (!discoveryLogMatchesCapabilities(latest, params.matchExactDiscovery)) {
              // Latest authoritative observation differs or reports lower/below-min limits -> reject immediately!
              return { latest, matchedEarlierEquivalent: false, truncated: false }
            }
            if (latest.discoveredAt === params.matchExactDiscovery.discoveredAt) {
              return { latest, matchedEarlierEquivalent: true, truncated: false }
            }
          } else if (
            params.matchExactDiscovery
            && parsed.discoveredAt === params.matchExactDiscovery.discoveredAt
            && discoveryLogMatchesCapabilities(parsed, params.matchExactDiscovery)
          ) {
            matchedEarlierEquivalent = true
            return { latest, matchedEarlierEquivalent, truncated: false }
          }
        }
      } catch {
        // Ignore malformed audit entries
      }
    }

    if (batch.length < DISCOVERY_LOG_PAGE_SIZE) {
      return { latest, matchedEarlierEquivalent, truncated: false }
    }

    const lastId = batch[batch.length - 1]?.id
    if (typeof lastId !== 'number' || (cursorId !== undefined && lastId >= cursorId)) {
      // Underlying store did not advance cursor across a full page -> treat as truncated (fail closed!).
      return { latest, matchedEarlierEquivalent, truncated: true }
    }
    cursorId = lastId
  }

  return { latest, matchedEarlierEquivalent, truncated: true }
}

async function assertSourceProvenanceInTx(
  tx: Prisma.TransactionClient,
  runtime: Awaited<ReturnType<typeof getAiRuntimeConfig>>,
  params: {
    protocol: AiProtocol
    baseUrlNormalized: string
    modelId: string
    contextWindowTokens: number
    maxInputTokens: number | null
    maxOutputTokens: number | null
    sourceKind: ModelSourceKind
    discoveredAt?: string | null
    declaredMinContextTokens?: number | null
    truncationRule?: 'conservative_tier_floor' | null
    discoveredRuntimeVersion?: number | null
    requireBoundRuntimeVersion?: boolean
    onFailureStatus?: 'bad_request' | 'conflict'
  },
) {
  if (params.sourceKind === 'manual') return

  const fail = (message: string) =>
    params.onFailureStatus === 'conflict' ? conflict(message) : badRequest(message)

  if (params.sourceKind === 'builtin_ref') {
    const builtin = lookupBuiltinOfficialModel(params.protocol, params.baseUrlNormalized, params.modelId)
    if (
      !builtin
      || params.contextWindowTokens !== builtin.contextWindowTokens
      || params.maxInputTokens !== builtin.maxInputTokens
      || params.maxOutputTokens !== builtin.maxOutputTokens
    ) {
      throw fail(
        '官方直连规格参考来源仅适用于与官方直连内置规格完全一致的三元组；若需自定义或修改数值，请选择「管理员手动填写」并勾选人工确认',
      )
    }

    // P2-R4-02: Non-manual automatic sources require a persisted DB runtime config (`version >= 1`),
    // never unpersisted environment fallback (`version === 0`), and during verify MUST carry a
    // non-null `discoveredRuntimeVersion === runtime.version`.
    if (runtime.source !== 'database' || runtime.version < 1) {
      throw fail(
        '请先在管理后台保存持久化 AI 运行时配置后再使用官方直连自动来源，或选择「管理员手动填写」并勾选人工确认',
      )
    }

    if (
      params.requireBoundRuntimeVersion
        ? params.discoveredRuntimeVersion !== runtime.version
        : params.discoveredRuntimeVersion != null && params.discoveredRuntimeVersion !== runtime.version
    ) {
      throw fail(
        '当前待验证候选的官方内置规格依据缺少有效运行时版本或已过期，凭据或配置变更后须重新识别或改为人工核实确认',
      )
    }

    // P1-R2-03, P1-R3-02, P1-R4-01: Scan ONLY authoritative discovery logs (`DISCOVERY_AUTH_ACTION`,
    // isolated from failure logs and cursor-paginated without silent window truncation; fail closed
    // if scan is truncated!).
    if (
      runtime.protocol === params.protocol
      && normalizeAiBaseUrl(runtime.baseUrl) === params.baseUrlNormalized
      && runtime.model === params.modelId
    ) {
      const scan = await scanAuthoritativeDiscoveryLogsInTx(tx, {
        runtimeVersion: runtime.version,
        protocol: params.protocol,
        baseUrlNormalized: params.baseUrlNormalized,
        modelId: params.modelId,
      })
      if (scan.latest && (scan.latest.hasBelowMinimumDeclaration === true || scan.latest.hasChannelLimitEvidence === true)) {
        throw fail(
          '当前官方渠道 /models 已返回独立能力限制声明，禁止用官方内置规格覆盖；请核实后选择「管理员手动填写」并勾选人工确认',
        )
      }
      if (!scan.latest && scan.truncated) {
        throw fail(
          '渠道历史识别日志超出安全扫描范围，无法排除存在更低能力声明；请重新执行自动识别或选择「管理员手动填写」并勾选人工确认',
        )
      }
    }
    return
  }

  // `channel_models`: MUST match the LATEST AUTHORITATIVE server-side `/discover` audit record bound
  // to the CURRENT database runtime version & exact `(protocol, baseUrlNormalized, modelId)` with
  // unmodified conservative suggestions (P2-01, P1-R2-02, P1-R3-01, P1-R3-02, P1-R4-01, P2-R4-01).
  if (
    runtime.source !== 'database'
    || runtime.version < 1
    || runtime.protocol !== params.protocol
    || normalizeAiBaseUrl(runtime.baseUrl) !== params.baseUrlNormalized
    || runtime.model !== params.modelId
  ) {
    throw fail(
      '渠道 /models 自动识别来源仅适用于当前已保存运行时渠道与版本；请重新执行自动识别，或选择「管理员手动填写」并勾选人工确认',
    )
  }

  if (
    params.requireBoundRuntimeVersion
      ? params.discoveredRuntimeVersion !== runtime.version
      : params.discoveredRuntimeVersion != null && params.discoveredRuntimeVersion !== runtime.version
  ) {
    throw fail(
      '当前待验证候选的自动识别依据缺少有效运行时版本或已过期，凭据或配置变更后不得直接晋升，请重新执行自动识别或改为人工核实确认',
    )
  }

  if (
    !params.discoveredAt
    || params.truncationRule !== 'conservative_tier_floor'
    || typeof params.declaredMinContextTokens !== 'number'
  ) {
    throw fail(
      '渠道 /models 自动识别来源缺少有效服务端识别依据；若手动填写或修改能力数值，请选择「管理员手动填写」并勾选人工确认',
    )
  }

  const scan = await scanAuthoritativeDiscoveryLogsInTx(tx, {
    runtimeVersion: runtime.version,
    protocol: params.protocol,
    baseUrlNormalized: params.baseUrlNormalized,
    modelId: params.modelId,
    matchExactDiscovery: {
      discoveredAt: params.discoveredAt,
      declaredMinContextTokens: params.declaredMinContextTokens,
      contextWindowTokens: params.contextWindowTokens,
      maxInputTokens: params.maxInputTokens,
      maxOutputTokens: params.maxOutputTokens,
    },
  })

  if (!scan.latest || !scan.matchedEarlierEquivalent) {
    throw fail(
      '提交或待验证的能力参数与当前运行时版本最新的服务端自动识别记录不一致（或运行时版本已变更/渠道声明已更新）；请重新识别或选择「管理员手动填写」并勾选人工确认',
    )
  }
}

export async function listAiModelRegistry(query: z.infer<typeof listQuerySchema>) {
  const dbNow = await readDbClockTimestamp(prisma)
  const where: Prisma.AiModelChannelRegistryWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.protocol ? { protocol: query.protocol } : {}),
    ...(query.q
      ? {
          OR: [
            { modelId: { contains: query.q, mode: 'insensitive' } },
            { baseUrlNormalized: { contains: query.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  }

  const [runtime, total, rows, activeSubscriptionCount] = await Promise.all([
    getAiRuntimeConfig(),
    prisma.aiModelChannelRegistry.count({ where }),
    prisma.aiModelChannelRegistry.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    countActiveSubscriptions(prisma, dbNow),
  ])

  // P2-03: Independently fetch the active runtime channel's registry row regardless of filters or pagination.
  const currentRow = runtime.modelResolution.channelKeyHash
    ? await prisma.aiModelChannelRegistry.findUnique({
        where: { channelKeyHash: runtime.modelResolution.channelKeyHash },
      })
    : null

  return {
    currentRuntime: {
      version: runtime.version,
      source: runtime.source,
      enabled: runtime.enabled,
      customerServiceAiEnabled: runtime.customerServiceAiEnabled,
      protocol: runtime.protocol,
      baseUrl: runtime.baseUrl,
      model: runtime.model,
      apiKeyConfigured: runtime.apiKeyConfigured,
      credentialError: runtime.credentialError,
      aiOutboundHardDisabled: isAiOutboundHardDisabled(),
      csConfigReady: aiCustomerServiceConfigReady(runtime),
      csPreviewReady: aiCustomerServicePreviewReady(runtime),
      csDraftReady: aiCustomerServiceDraftReady(runtime),
    },
    currentResolution: serializeModelResolution(runtime.modelResolution),
    currentRegistryItem: currentRow ? serializeRegistryRow(currentRow) : null,
    activeSubscriptionCount,
    items: rows.map(serializeRegistryRow),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
    },
  }
}

export async function discoverCurrentAiModelMetadata(
  adminUserId: number,
  expectedRuntimeVersion: number,
): Promise<{
  runtimeVersion: number
  report: ModelDiscoveryReport
}> {
  if (isAiOutboundHardDisabled()) {
    throw csAiHardDisabled('AI 外呼已由进程级硬熔断开关（AI_OUTBOUND_HARD_DISABLED）禁用，暂不发起渠道元数据识别')
  }

  const runtime = await getAiRuntimeConfig()
  // P1-07: Only allow discovery against persisted DB runtime config (never unpersisted env fallback).
  if (runtime.source !== 'database' || runtime.version < 1) {
    throw badRequest('请先在管理后台保存 AI 配置与密钥后，再执行渠道自动识别')
  }
  if (runtime.version !== expectedRuntimeVersion) {
    throw conflict('AI 配置已被其他管理员更新，请重新加载后再执行自动识别')
  }
  if (!runtime.apiKey || runtime.credentialError) {
    throw badRequest('请先保存可用的 API Key 后再执行渠道自动识别')
  }

  const baseUrlNormalized = normalizeAiBaseUrl(runtime.baseUrl)
  const singleflightKey = `${runtime.protocol}|${baseUrlNormalized}|${runtime.model}|v${runtime.version}`
  if (inflightDiscoveryKeys.has(singleflightKey)) {
    throw conflict('当前模型渠道的自动识别正在进行中，请稍候')
  }

  inflightDiscoveryKeys.add(singleflightKey)
  let report: ModelDiscoveryReport
  try {
    report = await discoverChannelModelMetadata({
      protocol: runtime.protocol,
      baseUrl: baseUrlNormalized,
      modelId: runtime.model,
      apiKey: runtime.apiKey,
      fetcher: discoveryFetcherOverride ?? undefined,
    })
  } finally {
    inflightDiscoveryKeys.delete(singleflightKey)
  }

  // P1-R4-01: Keep authoritative discovery observations in a separate audit action stream from
  // non-authoritative failures (`rate_limited`/`timeout`/`unavailable`/etc.) so unlimited failure
  // retries can NEVER evict prior lower-limit observations!
  const discoveryAction = AUTHORITATIVE_DISCOVERY_STATUSES.has(report.status)
    ? DISCOVERY_AUTH_ACTION
    : DISCOVERY_FAILURE_ACTION

  await prisma.adminLog.create({
    data: {
      adminUserId,
      action: discoveryAction,
      targetType: 'aiRuntimeConfig',
      targetId: 1,
      detail: JSON.stringify({
        runtimeVersion: runtime.version,
        protocol: runtime.protocol,
        baseUrlNormalized,
        modelId: runtime.model,
        discoveredAt: report.discoveredAt,
        status: report.status,
        scannedCount: report.scannedCount,
        matchedEntryCount: report.matchedEntryCount,
        hasConflict: report.hasConflict,
        hasBelowMinimumDeclaration: report.hasBelowMinimumDeclaration,
        hasChannelLimitEvidence: report.evidences.some((ev) => ev.semantic !== 'ambiguous_max_tokens'),
        declaredMinContextTokens: report.declaredMinContextTokens,
        suggestedContextWindowTokens: report.suggestedContextWindowTokens,
        suggestedMaxInputTokens: report.suggestedMaxInputTokens,
        suggestedMaxOutputTokens: report.suggestedMaxOutputTokens,
      }),
    },
  })

  return {
    runtimeVersion: runtime.version,
    report,
  }
}

export async function createAiModelRegistryEntry(
  adminUserId: number,
  input: z.infer<typeof createRegistryBodySchema>,
) {
  validateCapabilityRelations(input)
  const baseUrlNormalized = normalizeAiBaseUrl(input.baseUrl)
  const modelId = input.modelId.trim()
  const channelKeyHash = computeChannelKeyHash(input.protocol, baseUrlNormalized, modelId)

  const pendingCapabilities: StoredPendingCapabilities = {
    contextWindowTokens: input.contextWindowTokens,
    maxInputTokens: input.maxInputTokens ?? null,
    maxOutputTokens: input.maxOutputTokens ?? null,
  }
  const created = await prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    const runtime = await getAiRuntimeConfig(tx)
    if (input.expectedRuntimeVersion !== undefined && runtime.version !== input.expectedRuntimeVersion) {
      throw conflict('AI 配置版本已变更，请刷新后重新登记当前模型')
    }

    const existing = await tx.aiModelChannelRegistry.findUnique({
      where: { channelKeyHash },
    })
    if (existing) {
      throw conflict('该渠道与模型已存在登记记录，请在列表中编辑修订')
    }

    await assertSourceProvenanceInTx(tx, runtime, {
      protocol: input.protocol,
      baseUrlNormalized,
      modelId,
      contextWindowTokens: pendingCapabilities.contextWindowTokens,
      maxInputTokens: pendingCapabilities.maxInputTokens,
      maxOutputTokens: pendingCapabilities.maxOutputTokens,
      sourceKind: input.sourceKind,
      discoveredAt: input.discoveredAt,
      declaredMinContextTokens: input.declaredMinContextTokens,
      truncationRule: input.truncationRule,
    })

    const pendingEvidence: StoredPendingEvidence = {
      sourceKind: input.sourceKind,
      evidenceNote: input.evidenceNote,
      discoveredAt: input.discoveredAt ?? null,
      declaredMinContextTokens: input.declaredMinContextTokens ?? null,
      truncationRule: input.truncationRule ?? null,
      discoveredRuntimeVersion:
        input.sourceKind === 'manual' ? null : runtime.source === 'database' && runtime.version >= 1 ? runtime.version : null,
    }

    const row = await tx.aiModelChannelRegistry.create({
      data: {
        channelKeyHash,
        protocol: input.protocol,
        baseUrlNormalized,
        modelId,
        status: 'pending',
        contextWindowTokens: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        sourceKind: null,
        evidenceNote: null,
        verifiedAt: null,
        pendingRevision: 1,
        pendingCapabilities: pendingCapabilities as unknown as Prisma.InputJsonValue,
        pendingEvidence: pendingEvidence as unknown as Prisma.InputJsonValue,
        probeStatus: 'idle',
        probeRevision: 0,
        version: 1,
        capabilityRevision: 0,
        createdBy: adminUserId,
        updatedBy: adminUserId,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '创建 AI 模型渠道候选登记',
        targetType: 'aiModelChannelRegistry',
        targetId: row.id,
        detail: JSON.stringify({
          protocol: row.protocol,
          baseUrlNormalized: row.baseUrlNormalized,
          modelId: row.modelId,
          status: row.status,
          pendingRevision: row.pendingRevision,
          pendingCapabilities,
          sourceKind: input.sourceKind,
          manualConfirmed: Boolean(input.manualConfirmed),
        }),
      },
    })

    return row
  })

  return { item: serializeRegistryRow(created) }
}

export async function updateAiModelRegistryEntry(
  adminUserId: number,
  registryId: number,
  input: z.infer<typeof updateRegistryBodySchema>,
) {
  validateCapabilityRelations(input)

  const pendingCapabilities: StoredPendingCapabilities = {
    contextWindowTokens: input.contextWindowTokens,
    maxInputTokens: input.maxInputTokens ?? null,
    maxOutputTokens: input.maxOutputTokens ?? null,
  }

  const updated = await prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    const runtime = await getAiRuntimeConfig(tx)
    if (input.expectedRuntimeVersion !== undefined && runtime.version !== input.expectedRuntimeVersion) {
      throw conflict('AI 配置版本已变更，请刷新后重试')
    }

    const row = await tx.aiModelChannelRegistry.findUnique({ where: { id: registryId } })
    if (!row) throw notFound('模型渠道登记记录不存在')
    if (row.version !== input.expectedVersion) {
      throw conflict('该模型渠道登记已被其他管理员修改，请刷新后重试')
    }

    // P2-04 & P2-R2-02: Reject ALL PUT edits (including note-only edits) while an active probe lease
    // is running so `row.version` cannot collide with an in-flight probe (emergency disable remains allowed).
    const dbNow = await readDbClockTimestamp(tx)
    if (row.probeStatus === 'running' && row.probeLeaseUntil && row.probeLeaseUntil > dbNow) {
      throw conflict('该模型渠道当前有正在执行的验证探针，请等待本轮完成后再编辑（如需紧急中断请直接停用）')
    }

    // R11 / R29: Editing only `evidenceNote` on an already-enabled entry with identical capabilities
    // updates the note & row.version WITHOUT disturbing capabilityRevision, AiRuntimeConfig.version,
    // or requiring re-verification.
    const isNoteOnlyEdit =
      row.status === 'enabled'
      && row.pendingCapabilities === null
      && row.contextWindowTokens === pendingCapabilities.contextWindowTokens
      && row.maxInputTokens === pendingCapabilities.maxInputTokens
      && row.maxOutputTokens === pendingCapabilities.maxOutputTokens
      && row.sourceKind === input.sourceKind

    if (isNoteOnlyEdit) {
      const saved = await tx.aiModelChannelRegistry.update({
        where: { id: row.id },
        data: {
          evidenceNote: input.evidenceNote,
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '更新 AI 模型渠道来源备注',
          targetType: 'aiModelChannelRegistry',
          targetId: saved.id,
          detail: JSON.stringify({
            protocol: saved.protocol,
            baseUrlNormalized: saved.baseUrlNormalized,
            modelId: saved.modelId,
            version: saved.version,
            noteOnly: true,
          }),
        },
      })
      return saved
    }

    await assertSourceProvenanceInTx(tx, runtime, {
      protocol: row.protocol as AiProtocol,
      baseUrlNormalized: row.baseUrlNormalized,
      modelId: row.modelId,
      contextWindowTokens: pendingCapabilities.contextWindowTokens,
      maxInputTokens: pendingCapabilities.maxInputTokens,
      maxOutputTokens: pendingCapabilities.maxOutputTokens,
      sourceKind: input.sourceKind,
      discoveredAt: input.discoveredAt,
      declaredMinContextTokens: input.declaredMinContextTokens,
      truncationRule: input.truncationRule,
    })

    const pendingEvidence: StoredPendingEvidence = {
      sourceKind: input.sourceKind,
      evidenceNote: input.evidenceNote,
      discoveredAt: input.discoveredAt ?? null,
      declaredMinContextTokens: input.declaredMinContextTokens ?? null,
      truncationRule: input.truncationRule ?? null,
      discoveredRuntimeVersion:
        input.sourceKind === 'manual' ? null : runtime.source === 'database' && runtime.version >= 1 ? runtime.version : null,
    }

    // Any capability change or re-activation request stages a pending revision without altering
    // the current effective status/snapshot until `verify` succeeds (Astra R2 §4.1).
    const nextPendingRevision = row.pendingRevision + 1
    const saved = await tx.aiModelChannelRegistry.update({
      where: { id: row.id },
      data: {
        pendingRevision: nextPendingRevision,
        pendingCapabilities: pendingCapabilities as unknown as Prisma.InputJsonValue,
        pendingEvidence: pendingEvidence as unknown as Prisma.InputJsonValue,
        probeStatus: 'idle',
        probeErrorCode: null,
        probeLeaseUntil: null,
        version: { increment: 1 },
        updatedBy: adminUserId,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '提交 AI 模型渠道待验证修订',
        targetType: 'aiModelChannelRegistry',
        targetId: saved.id,
        detail: JSON.stringify({
          protocol: saved.protocol,
          baseUrlNormalized: saved.baseUrlNormalized,
          modelId: saved.modelId,
          status: saved.status,
          version: saved.version,
          pendingRevision: nextPendingRevision,
          pendingCapabilities,
          sourceKind: input.sourceKind,
        }),
      },
    })

    return saved
  })

  return { item: serializeRegistryRow(updated) }
}

/**
 * Two-phase structured generation probe (Astra R2 §4 & §6.2):
 * - Transaction A (Slot 2 EX): verify runtime/row versions, exact channel match with currently
 *   saved AiRuntimeConfig, single-claim lease (`probeLeaseUntil`), increment `probeRevision` + `version`.
 * - Outside TX: re-check hard kill-switch, send ONE minimal synthetic `generateStructured` call
 *   (`maxRetries: 0`, 15s timeout, `maxOutputTokens <= 1024`, closed `{"ok": true}` schema).
 * - Transaction B (Slot 2 EX): verify actor active admin, hard kill-switch off, exact `probeRevision`,
 *   `row.version`, `runtime.version`, exact `(protocol, baseUrl, model, apiKeyCiphertext)` unchanged;
 *   promote `pendingCapabilities` -> `enabled` ONLY on pass, bump `AiRuntimeConfig.version` (if row exists),
 *   atomically downgrade commercial switches if needed, and write `AdminLog`.
 */
export async function verifyAiModelRegistryEntry(
  adminUserId: number,
  registryId: number,
  input: z.infer<typeof verifyRegistryBodySchema>,
) {
  // R21: Process-level hard kill-switch blocks before taking any claim or network socket.
  if (isAiOutboundHardDisabled()) {
    throw csAiHardDisabled('AI 外呼已由进程级硬熔断开关（AI_OUTBOUND_HARD_DISABLED）禁用，暂不执行模型验证探针')
  }

  // Transaction A: claim probe under Slot 2 EX.
  const claim = await prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    if (isAiOutboundHardDisabled()) {
      throw csAiHardDisabled('AI 外呼已由进程级硬熔断开关（AI_OUTBOUND_HARD_DISABLED）禁用，暂不执行模型验证探针')
    }

    const dbNow = await readDbClockTimestamp(tx)
    const [runtimeRow, runtime, row] = await Promise.all([
      tx.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
      getAiRuntimeConfig(tx),
      tx.aiModelChannelRegistry.findUnique({ where: { id: registryId } }),
    ])

    if (!row) throw notFound('模型渠道登记记录不存在')
    // P1-07: Only allow probe against persisted DB runtime config (never env fallback).
    if (!runtimeRow || runtime.source !== 'database' || runtime.version < 1) {
      throw badRequest('请先在管理后台保存 AI 配置与密钥后，再执行模型验证探针')
    }
    if (runtime.version !== input.expectedRuntimeVersion) {
      throw conflict('AI 运行时配置已变更，请刷新后再执行模型验证')
    }
    if (row.version !== input.expectedVersion) {
      throw conflict('该模型渠道登记已被其他管理员修改，请刷新后再试')
    }
    if (!runtime.apiKey || runtime.credentialError) {
      throw badRequest('请先保存可用的 API Key 后再执行模型验证')
    }

    // R20: Strictly require exact triple match with currently saved AiRuntimeConfig so saved keys
    // can NEVER be sent to another baseUrl / protocol / model!
    if (!matchesActiveRuntime(runtime, row)) {
      throw conflict('仅允许对当前已保存运行时渠道与模型执行在线验证探针，请先切换并保存 AI 配置后再验证')
    }

    const parsedPendingCap = row.pendingCapabilities
      ? pendingCapabilitiesSchema.safeParse(row.pendingCapabilities)
      : null
    const parsedPendingEv = row.pendingEvidence
      ? pendingEvidenceSchema.safeParse(row.pendingEvidence)
      : null

    const hasValidPending = Boolean(parsedPendingCap?.success && parsedPendingEv?.success)
    if (!hasValidPending && row.status !== 'enabled') {
      throw badRequest('当前登记缺少待验证的能力参数，请先编辑保存后再验证')
    }

    // P1-R3-01: Re-validate non-manual pending candidate provenance against the CURRENT runtime version
    // and latest authoritative discovery BEFORE claiming a probe lease or calling upstream!
    // (Preserves normal health checks on already-enabled entries where `hasValidPending === false`.)
    if (hasValidPending && parsedPendingCap?.success && parsedPendingEv?.success) {
      await assertSourceProvenanceInTx(tx, runtime, {
        protocol: row.protocol as AiProtocol,
        baseUrlNormalized: row.baseUrlNormalized,
        modelId: row.modelId,
        contextWindowTokens: parsedPendingCap.data.contextWindowTokens,
        maxInputTokens: parsedPendingCap.data.maxInputTokens,
        maxOutputTokens: parsedPendingCap.data.maxOutputTokens,
        sourceKind: parsedPendingEv.data.sourceKind,
        discoveredAt: parsedPendingEv.data.discoveredAt,
        declaredMinContextTokens: parsedPendingEv.data.declaredMinContextTokens,
        truncationRule: parsedPendingEv.data.truncationRule,
        discoveredRuntimeVersion: parsedPendingEv.data.discoveredRuntimeVersion ?? null,
        requireBoundRuntimeVersion: true,
        onFailureStatus: 'conflict',
      })
    }

    // R25: Multi-replica concurrency guard — only one active running claim per row until lease expires.
    if (row.probeStatus === 'running' && row.probeLeaseUntil && row.probeLeaseUntil > dbNow) {
      throw conflict('该模型渠道的验证探针正在执行中，请等待本轮完成后再试')
    }

    const nextProbeRevision = row.probeRevision + 1
    const leaseUntil = new Date(dbNow.getTime() + PROBE_LEASE_MS)
    const claimedRow = await tx.aiModelChannelRegistry.update({
      where: { id: row.id },
      data: {
        probeStatus: 'running',
        probeRevision: nextProbeRevision,
        probeRuntimeVersion: runtime.version,
        probeLeaseUntil: leaseUntil,
        probeStartedAt: dbNow,
        probeFinishedAt: null,
        probeErrorCode: null,
        version: { increment: 1 },
        updatedBy: adminUserId,
      },
    })

    const targetMaxOutput = hasValidPending && parsedPendingCap?.success
      ? parsedPendingCap.data.maxOutputTokens
      : row.maxOutputTokens

    return {
      claimedRowId: claimedRow.id,
      claimedRowVersion: claimedRow.version,
      claimedProbeRevision: nextProbeRevision,
      claimedRuntimeVersion: runtime.version,
      claimedApiKeyCiphertext: runtimeRow?.apiKeyCiphertext ?? null,
      protocol: runtime.protocol,
      baseUrl: runtime.baseUrl,
      model: runtime.model,
      apiKey: runtime.apiKey,
      outputMode: runtime.outputMode,
      reasoningMode: runtime.customerServiceAiReasoningMode,
      chatTokenParameter: runtime.chatTokenParameter,
      chatSendStoreFalse: runtime.chatSendStoreFalse,
      isHealthCheckOnly: !hasValidPending && row.status === 'enabled',
      probeMaxOutputTokens: Math.min(
        PROBE_MAX_OUTPUT_TOKENS_CAP,
        targetMaxOutput != null ? Math.max(256, targetMaxOutput) : PROBE_MAX_OUTPUT_TOKENS_CAP,
      ),
    }
  })

  // Outside transaction: perform ONE controlled minimal structured generation (no retries, no business data).
  let probeOk = false
  let probeError: StructuredProbeError | null = null
  let probeInputTokens: number | null = null
  let probeOutputTokens: number | null = null
  const startedMs = Date.now()

  if (isAiOutboundHardDisabled()) {
    probeOk = false
    probeError = makeStructuredProbeError('hard_disabled')
  } else {
    const controller = new AbortController()
    const deadlineMs = startedMs + PROBE_TIMEOUT_MS
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const provider = await getLlmProvider({
        apiKey: claim.apiKey,
        baseUrl: claim.baseUrl,
        protocol: claim.protocol,
        outputMode: claim.outputMode,
        reasoningMode: claim.reasoningMode,
        chatTokenParameter: claim.chatTokenParameter,
        chatSendStoreFalse: claim.chatSendStoreFalse,
        captureUpstreamError: true,
      })
      const result = await provider.generateStructured({
        model: claim.model,
        reasoningEffort: 'none',
        schemaName: 'ai_model_channel_probe',
        system: MODEL_PROBE_SYSTEM_PROMPT,
        input: buildModelProbeAiContext(),
        outputSchema: MODEL_PROBE_OUTPUT_SCHEMA,
        maxOutputTokens: claim.probeMaxOutputTokens,
        signal: controller.signal,
      })
      probeInputTokens = result.usage.inputTokens
      probeOutputTokens = result.usage.outputTokens
      // P1-05: Reject any late/aborted completion even if the provider resolved after abort or deadline!
      if (controller.signal.aborted || Date.now() >= deadlineMs) {
        probeOk = false
        probeError = makeStructuredProbeError('timeout')
      } else if (result.outputCompat !== undefined || !isValidStrictProbeOutput(result.output)) {
        // P1-04 & R16 P2-03: Reject non-strict outputs and report the actual upstream HTTP status
        // returned by the probe (e.g. 200 or 201) rather than hardcoding 200.
        probeOk = false
        probeError = makeStructuredProbeError(
          'output_unparseable',
          typeof result.probeHttpStatus === 'number' ? result.probeHttpStatus : null,
        )
      } else {
        probeOk = true
      }
    } catch (err) {
      probeOk = false
      probeError =
        controller.signal.aborted || Date.now() >= deadlineMs
          ? makeStructuredProbeError('timeout')
          : classifyProbeError(err, { apiKey: claim.apiKey })
    } finally {
      clearTimeout(timer)
    }
  }

  const probeErrorCode: ModelProbeErrorCode | null = probeError?.code ?? null
  const latencyMs = Date.now() - startedMs

  // Transaction B: re-verify invariants under Slot 2 EX -> admin-authorizations SH before committing probe result.
  const committed = await prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    // P1-06: Linearize against concurrent `setAuthorization` (`admin-authorizations` EX never locks Slot 2 -> DAG safe).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('admin-authorizations', 0))`
    const dbNow = await readDbClockTimestamp(tx)

    const [actorAuth, runtimeRow, runtime, row] = await Promise.all([
      authorization(adminUserId, tx),
      tx.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
      getAiRuntimeConfig(tx),
      tx.aiModelChannelRegistry.findUnique({ where: { id: claim.claimedRowId } }),
    ])

    // R23 / R24 / P1-05 / P1-06 / P1-07: Stale/concurrent drift, live `ai.manage`, and DB-clock lease expiry checks!
    const actorValid = Boolean(actorAuth?.permissions.includes('ai.manage'))
    const runtimeUnchanged =
      Boolean(runtimeRow)
      && runtime.source === 'database'
      && runtime.version === claim.claimedRuntimeVersion
      && runtime.protocol === claim.protocol
      && runtime.baseUrl === claim.baseUrl
      && runtime.model === claim.model
      && (runtimeRow?.apiKeyCiphertext ?? null) === claim.claimedApiKeyCiphertext
    // P2-R2-02: Separate probe lease ownership (`probeRevision` + `probeStatus === 'running'`)
    // from snapshot version (`row.version`) so even if a row's business version changed mid-probe
    // without another probe taking over, discarding ALWAYS releases this probe's own lease cleanly.
    const ownsLease =
      Boolean(row)
      && row!.probeStatus === 'running'
      && row!.probeRevision === claim.claimedProbeRevision
    const rowUnchanged = ownsLease && row!.version === claim.claimedRowVersion
    const leaseStillValid = Boolean(row?.probeLeaseUntil && row.probeLeaseUntil > dbNow)

    // P1-R3-01 defense-in-depth: Re-check pending auto-provenance in Transaction B in case a concurrent
    // `/discover` on the same runtime version observed lower limits while the probe was in flight.
    let pendingProvenanceStillValid = true
    if (row && actorValid && runtimeUnchanged && rowUnchanged && leaseStillValid && !isAiOutboundHardDisabled() && probeOk) {
      const parsedCapB = row.pendingCapabilities ? pendingCapabilitiesSchema.safeParse(row.pendingCapabilities) : null
      const parsedEvB = row.pendingEvidence ? pendingEvidenceSchema.safeParse(row.pendingEvidence) : null
      if (parsedCapB?.success && parsedEvB?.success && parsedEvB.data.sourceKind !== 'manual') {
        try {
          await assertSourceProvenanceInTx(tx, runtime, {
            protocol: row.protocol as AiProtocol,
            baseUrlNormalized: row.baseUrlNormalized,
            modelId: row.modelId,
            contextWindowTokens: parsedCapB.data.contextWindowTokens,
            maxInputTokens: parsedCapB.data.maxInputTokens,
            maxOutputTokens: parsedCapB.data.maxOutputTokens,
            sourceKind: parsedEvB.data.sourceKind,
            discoveredAt: parsedEvB.data.discoveredAt,
            declaredMinContextTokens: parsedEvB.data.declaredMinContextTokens,
            truncationRule: parsedEvB.data.truncationRule,
            discoveredRuntimeVersion: parsedEvB.data.discoveredRuntimeVersion ?? null,
            requireBoundRuntimeVersion: true,
            onFailureStatus: 'conflict',
          })
        } catch {
          pendingProvenanceStillValid = false
        }
      }
    }

    if (
      !actorValid
      || !runtimeUnchanged
      || !rowUnchanged
      || !leaseStillValid
      || !pendingProvenanceStillValid
      || isAiOutboundHardDisabled()
    ) {
      if (ownsLease && row) {
        await tx.aiModelChannelRegistry.update({
          where: { id: row.id },
          data: {
            probeStatus: 'idle',
            probeLeaseUntil: null,
            probeFinishedAt: dbNow,
          },
        })
      }
      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '丢弃过期的 AI 模型渠道验证结果',
          targetType: 'aiModelChannelRegistry',
          targetId: claim.claimedRowId,
          detail: JSON.stringify({
            claimedProbeRevision: claim.claimedProbeRevision,
            probeOk,
            probeErrorCode,
            probeErrorCategory: probeError?.category ?? null,
            probeHttpStatus: probeError?.httpStatus ?? null,
            probeUpstreamCode: sanitizeAuditUpstreamCode(probeError?.upstreamCode),
            actorValid,
            runtimeUnchanged,
            rowUnchanged,
            leaseStillValid,
            pendingProvenanceStillValid,
            hardDisabled: isAiOutboundHardDisabled(),
            latencyMs,
          }),
        },
      })
      return { discarded: true as const }
    }

    const activeRow = row!

    // Probe FAILED: keep `pending` (never open commercial eligibility!) or preserve existing status on edit/health check (R22).
    if (!probeOk) {
      const effectiveProbeError = probeError ?? makeStructuredProbeError('unavailable')
      const failedRow = await tx.aiModelChannelRegistry.update({
        where: { id: activeRow.id },
        data: {
          probeStatus: 'failed',
          probeLeaseUntil: null,
          probeFinishedAt: dbNow,
          probeErrorCode: effectiveProbeError.code,
          probeInputTokens,
          probeOutputTokens,
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '验证 AI 模型渠道失败',
          targetType: 'aiModelChannelRegistry',
          targetId: failedRow.id,
          detail: JSON.stringify({
            protocol: failedRow.protocol,
            baseUrlNormalized: failedRow.baseUrlNormalized,
            modelId: failedRow.modelId,
            status: failedRow.status,
            probeRevision: claim.claimedProbeRevision,
            probeErrorCode: failedRow.probeErrorCode,
            probeErrorCategory: effectiveProbeError.category,
            probeHttpStatus: effectiveProbeError.httpStatus,
            probeUpstreamCode: sanitizeAuditUpstreamCode(effectiveProbeError.upstreamCode),
            probeInputTokens,
            probeOutputTokens,
            latencyMs,
          }),
        },
      })
      const refreshedRuntime = await getAiRuntimeConfig(tx)
      return {
        discarded: false as const,
        result: {
          ok: false,
          promoted: false,
          probeErrorCode: failedRow.probeErrorCode,
          probeError: effectiveProbeError,
          latencyMs,
          item: serializeRegistryRow(failedRow),
          currentResolution: serializeModelResolution(refreshedRuntime.modelResolution),
          downgradedCsPaidPurchaseMode: null,
          downgradedCsTrialMode: null,
        },
      }
    }

    // Probe PASSED: promote pending revision (if any) to `enabled` snapshot, or record health check pass.
    const parsedPendingCap = activeRow.pendingCapabilities
      ? pendingCapabilitiesSchema.safeParse(activeRow.pendingCapabilities)
      : null
    const parsedPendingEv = activeRow.pendingEvidence
      ? pendingEvidenceSchema.safeParse(activeRow.pendingEvidence)
      : null

    let savedRow: AiModelChannelRegistry
    let effectiveCapabilityChanged = false

    if (parsedPendingCap?.success && parsedPendingEv?.success) {
      effectiveCapabilityChanged = true
      savedRow = await tx.aiModelChannelRegistry.update({
        where: { id: activeRow.id },
        data: {
          status: 'enabled',
          contextWindowTokens: parsedPendingCap.data.contextWindowTokens,
          maxInputTokens: parsedPendingCap.data.maxInputTokens,
          maxOutputTokens: parsedPendingCap.data.maxOutputTokens,
          sourceKind: parsedPendingEv.data.sourceKind,
          evidenceNote: parsedPendingEv.data.evidenceNote,
          verifiedAt: dbNow,
          pendingCapabilities: Prisma.DbNull,
          pendingEvidence: Prisma.DbNull,
          probeStatus: 'passed',
          probeLeaseUntil: null,
          probeFinishedAt: dbNow,
          probeErrorCode: null,
          probeInputTokens,
          probeOutputTokens,
          capabilityRevision: { increment: 1 },
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
    } else {
      // Health check on already-enabled entry: no capability mutation, no runtime version bump.
      savedRow = await tx.aiModelChannelRegistry.update({
        where: { id: activeRow.id },
        data: {
          probeStatus: 'passed',
          probeLeaseUntil: null,
          probeFinishedAt: dbNow,
          probeErrorCode: null,
          probeInputTokens,
          probeOutputTokens,
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
    }

    // Bump `AiRuntimeConfig.version` ONLY when an existing DB row exists AND effective capability changed
    // (never fabricate a partial AiRuntimeConfig row when running on env defaults; prevents ABA reuse!).
    let nextRuntimeRow = runtimeRow
    if (effectiveCapabilityChanged && runtimeRow) {
      nextRuntimeRow = await tx.aiRuntimeConfig.update({
        where: { id: 1 },
        data: {
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
    }

    const nextRuntime = resolveAiRuntimeConfig(nextRuntimeRow, runtime.chatSendStoreFalse, savedRow)
    const downgrade = effectiveCapabilityChanged
      ? await downgradeCsCommercialRolloutIfNeededInTx(tx, adminUserId, nextRuntime)
      : { downgradedCsPaidPurchaseMode: null, downgradedCsTrialMode: null }

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: effectiveCapabilityChanged ? '验证并启用 AI 模型渠道' : '健康检查 AI 模型渠道通过',
        targetType: 'aiModelChannelRegistry',
        targetId: savedRow.id,
        detail: JSON.stringify({
          protocol: savedRow.protocol,
          baseUrlNormalized: savedRow.baseUrlNormalized,
          modelId: savedRow.modelId,
          status: savedRow.status,
          capabilityRevision: savedRow.capabilityRevision,
          contextWindowTokens: savedRow.contextWindowTokens,
          maxInputTokens: savedRow.maxInputTokens,
          maxOutputTokens: savedRow.maxOutputTokens,
          probeRevision: claim.claimedProbeRevision,
          probeInputTokens,
          probeOutputTokens,
          latencyMs,
          runtimeVersion: nextRuntime.version,
          ...(downgrade.downgradedCsPaidPurchaseMode ? { downgradedCsPaidPurchaseMode: downgrade.downgradedCsPaidPurchaseMode } : {}),
          ...(downgrade.downgradedCsTrialMode ? { downgradedCsTrialMode: downgrade.downgradedCsTrialMode } : {}),
        }),
      },
    })

    return {
      discarded: false as const,
      result: {
        ok: true,
        promoted: effectiveCapabilityChanged,
        probeErrorCode: null,
        probeError: null,
        latencyMs,
        item: serializeRegistryRow(savedRow),
        currentResolution: serializeModelResolution(nextRuntime.modelResolution),
        ...downgrade,
      },
    }
  })

  if (committed.discarded) {
    throw conflict('验证探针执行期间模型配置、登记状态或权限已发生变更，本轮结果已作废，请刷新后重试')
  }

  return committed.result
}

export async function disableAiModelRegistryEntry(
  adminUserId: number,
  registryId: number,
  input: z.infer<typeof disableRegistryBodySchema>,
) {
  return prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    const [runtimeRow, runtime, row] = await Promise.all([
      tx.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
      getAiRuntimeConfig(tx),
      tx.aiModelChannelRegistry.findUnique({ where: { id: registryId } }),
    ])

    if (!row) throw notFound('模型渠道登记记录不存在')
    if (row.version !== input.expectedVersion) {
      throw conflict('该模型渠道登记已被其他管理员修改，请刷新后重试')
    }
    if (input.expectedRuntimeVersion !== undefined && runtime.version !== input.expectedRuntimeVersion) {
      throw conflict('AI 运行时配置已变更，请刷新后重试')
    }

    const wasAlreadyDisabled = row.status === 'disabled'
    const affectsActiveRuntime = matchesActiveRuntime(runtime, row)
    const disabledRow = await tx.aiModelChannelRegistry.update({
      where: { id: row.id },
      data: {
        status: 'disabled',
        probeLeaseUntil: null,
        ...(row.probeStatus === 'running' ? { probeStatus: 'idle' } : {}),
        ...(!wasAlreadyDisabled ? { capabilityRevision: { increment: 1 } } : {}),
        version: { increment: 1 },
        updatedBy: adminUserId,
      },
    })

    let nextRuntimeRow = runtimeRow
    if (affectsActiveRuntime && !wasAlreadyDisabled && runtimeRow) {
      nextRuntimeRow = await tx.aiRuntimeConfig.update({
        where: { id: 1 },
        data: {
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
    }

    const nextRuntime = affectsActiveRuntime
      ? resolveAiRuntimeConfig(nextRuntimeRow, runtime.chatSendStoreFalse, disabledRow)
      : runtime
    const downgrade = affectsActiveRuntime
      ? await downgradeCsCommercialRolloutIfNeededInTx(tx, adminUserId, nextRuntime)
      : { downgradedCsPaidPurchaseMode: null, downgradedCsTrialMode: null }

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '显式停用 AI 模型渠道',
        targetType: 'aiModelChannelRegistry',
        targetId: disabledRow.id,
        detail: JSON.stringify({
          protocol: disabledRow.protocol,
          baseUrlNormalized: disabledRow.baseUrlNormalized,
          modelId: disabledRow.modelId,
          version: disabledRow.version,
          capabilityRevision: disabledRow.capabilityRevision,
          affectsActiveRuntime,
          runtimeVersion: nextRuntime.version,
          ...(downgrade.downgradedCsPaidPurchaseMode ? { downgradedCsPaidPurchaseMode: downgrade.downgradedCsPaidPurchaseMode } : {}),
          ...(downgrade.downgradedCsTrialMode ? { downgradedCsTrialMode: downgrade.downgradedCsTrialMode } : {}),
        }),
      },
    })

    return {
      item: serializeRegistryRow(disabledRow),
      currentResolution: serializeModelResolution(nextRuntime.modelResolution),
      ...downgrade,
    }
  })
}

export async function restoreBuiltinAiModelRegistryEntry(
  adminUserId: number,
  registryId: number,
  input: z.infer<typeof restoreBuiltinBodySchema>,
) {
  return prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    const [runtimeRow, runtime, row] = await Promise.all([
      tx.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
      getAiRuntimeConfig(tx),
      tx.aiModelChannelRegistry.findUnique({ where: { id: registryId } }),
    ])

    if (!row) throw notFound('模型渠道登记记录不存在')
    if (row.version !== input.expectedVersion) {
      throw conflict('该模型渠道登记已被其他管理员修改，请刷新后重试')
    }
    if (input.expectedRuntimeVersion !== undefined && runtime.version !== input.expectedRuntimeVersion) {
      throw conflict('AI 运行时配置已变更，请刷新后重试')
    }

    const builtin = lookupBuiltinOfficialModel(
      row.protocol as AiProtocol,
      row.baseUrlNormalized,
      row.modelId,
    )
    if (!builtin) {
      throw badRequest('该渠道与模型不属于官方直连内置白名单，无法恢复内置规则')
    }

    const affectsActiveRuntime = matchesActiveRuntime(runtime, row)
    await tx.aiModelChannelRegistry.delete({ where: { id: row.id } })

    let nextRuntimeRow = runtimeRow
    if (affectsActiveRuntime && runtimeRow) {
      nextRuntimeRow = await tx.aiRuntimeConfig.update({
        where: { id: 1 },
        data: {
          version: { increment: 1 },
          updatedBy: adminUserId,
        },
      })
    }

    const nextRuntime = affectsActiveRuntime
      ? resolveAiRuntimeConfig(nextRuntimeRow, runtime.chatSendStoreFalse, null)
      : runtime
    // Never auto-upgrade commercial switches when restoring built-in (R15); still guard downgrade.
    const downgrade = affectsActiveRuntime
      ? await downgradeCsCommercialRolloutIfNeededInTx(tx, adminUserId, nextRuntime)
      : { downgradedCsPaidPurchaseMode: null, downgradedCsTrialMode: null }

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '恢复 AI 模型官方内置规则',
        targetType: 'aiModelChannelRegistry',
        targetId: row.id,
        detail: JSON.stringify({
          protocol: row.protocol,
          baseUrlNormalized: row.baseUrlNormalized,
          modelId: row.modelId,
          restoredBuiltinContextWindowTokens: builtin.contextWindowTokens,
          restoredBuiltinMaxOutputTokens: builtin.maxOutputTokens,
          affectsActiveRuntime,
          runtimeVersion: nextRuntime.version,
          ...(downgrade.downgradedCsPaidPurchaseMode ? { downgradedCsPaidPurchaseMode: downgrade.downgradedCsPaidPurchaseMode } : {}),
          ...(downgrade.downgradedCsTrialMode ? { downgradedCsTrialMode: downgrade.downgradedCsTrialMode } : {}),
        }),
      },
    })

    return {
      restoredId: row.id,
      currentResolution: serializeModelResolution(nextRuntime.modelResolution),
      ...downgrade,
    }
  })
}

export function createAiRegistryOutboundLimiter(skipInTests = true) {
  return rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => skipInTests && config.nodeEnv === 'test',
    keyGenerator: (req) => `admin:${req.user!.userId}`,
    handler: (_req, _res, next) => next(tooManyRequests('模型渠道识别或验证过于频繁，请稍后重试')),
  })
}

/** Mounted under `aiSettingsRoutes` (`/api/admin/ai/*`) so it inherits auth/MFA/`ai.manage`/`no-store`. */
export const aiModelRegistryRoutes = Router()
const outboundLimiter = createAiRegistryOutboundLimiter()

aiModelRegistryRoutes.get(
  '/ai/model-registry',
  validate({ query: listQuerySchema }),
  async (req, res, next) => {
    try {
      res.json(await listAiModelRegistry(req.query as unknown as z.infer<typeof listQuerySchema>))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.post(
  '/ai/model-registry/discover',
  outboundLimiter,
  validate(discoverBodySchema),
  async (req, res, next) => {
    try {
      res.json(await discoverCurrentAiModelMetadata(req.user!.userId, req.body.expectedRuntimeVersion))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.post(
  '/ai/model-registry',
  validate(createRegistryBodySchema),
  async (req, res, next) => {
    try {
      res.status(201).json(await createAiModelRegistryEntry(req.user!.userId, req.body))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.put(
  '/ai/model-registry/:id',
  validate({ params: idParamSchema, body: updateRegistryBodySchema }),
  async (req, res, next) => {
    try {
      res.json(await updateAiModelRegistryEntry(req.user!.userId, Number(req.params.id), req.body))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.post(
  '/ai/model-registry/:id/verify',
  outboundLimiter,
  validate({ params: idParamSchema, body: verifyRegistryBodySchema }),
  async (req, res, next) => {
    try {
      res.json(await verifyAiModelRegistryEntry(req.user!.userId, Number(req.params.id), req.body))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.post(
  '/ai/model-registry/:id/disable',
  validate({ params: idParamSchema, body: disableRegistryBodySchema }),
  async (req, res, next) => {
    try {
      res.json(await disableAiModelRegistryEntry(req.user!.userId, Number(req.params.id), req.body))
    } catch (err) {
      next(err)
    }
  },
)

aiModelRegistryRoutes.post(
  '/ai/model-registry/:id/restore-builtin',
  validate({ params: idParamSchema, body: restoreBuiltinBodySchema }),
  async (req, res, next) => {
    try {
      res.json(await restoreBuiltinAiModelRegistryEntry(req.user!.userId, Number(req.params.id), req.body))
    } catch (err) {
      next(err)
    }
  },
)
