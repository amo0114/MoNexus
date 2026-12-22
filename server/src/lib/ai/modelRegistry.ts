// add-ai-model-channel-registry (PR 1):
// Pure-infrastructure channel key derivation, 4-state 3-layer capability resolution,
// conservative context tiering, and per-feature capability eligibility predicates.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`, ZERO DB calls, ZERO network calls.
// - Model IDs preserve exact case and full namespace (ONLY leading/trailing whitespace trimmed).
// - Third-party channels NEVER inherit official direct built-in capabilities (R01–R03).
// - Explicit `disabled` registrations NEVER fall back to built-in official specs (R04).
// - Unverified / pending / blocked / unknown models ALWAYS fail closed (AI-R13 / P1-R4-01).

import { createHash } from 'node:crypto'
import { normalizeAiBaseUrl } from './endpoint.js'
import { BUILTIN_CATALOG_VERSION, lookupBuiltinOfficialModel } from './modelWindows.js'
import type { AiProtocol } from './protocol.js'

export const MODEL_CONTEXT_WINDOW_MIN = 4_096
export const MODEL_CONTEXT_WINDOW_MAX = 2_000_000
export const MODEL_MAX_INPUT_MIN = 1_024
export const MODEL_MAX_INPUT_MAX = 2_000_000
export const MODEL_MAX_OUTPUT_MIN = 256
export const MODEL_MAX_OUTPUT_MAX = 1_000_000

/** Minimum capabilities required by CS features (Astra R1/R2). */
export const CS_MIN_FULL_CONTEXT_WINDOW_TOKENS = 9_728 // 8,192 input + 1,024 output + 512 safety margin
export const CS_MIN_FULL_INPUT_TOKENS = 8_192
export const CS_MIN_REPLY_OUTPUT_TOKENS = 1_024
export const CS_MIN_PREVIEW_OUTPUT_TOKENS = 1_024
export const CS_MIN_DRAFT_OUTPUT_TOKENS = 2_048

/** Conservative integer context-window tiers (Astra R2 §3.2 — floors declared values cleanly). */
export const CONSERVATIVE_CONTEXT_TIERS = [
  4_096,
  8_192,
  9_728,
  12_288,
  16_384,
  24_576,
  32_768,
  49_152,
  65_536,
  98_304,
  131_072,
  196_608,
  262_144,
  524_288,
  1_000_000,
  2_000_000,
] as const

export const MODEL_REGISTRY_STATUSES = ['pending', 'enabled', 'disabled'] as const
export type ModelRegistryStatus = typeof MODEL_REGISTRY_STATUSES[number]

export const MODEL_PROBE_STATUSES = ['idle', 'running', 'passed', 'failed'] as const
export type ModelProbeStatus = typeof MODEL_PROBE_STATUSES[number]

export const MODEL_SOURCE_KINDS = ['channel_models', 'builtin_ref', 'manual'] as const
export type ModelSourceKind = typeof MODEL_SOURCE_KINDS[number]

export type ModelCapabilityDeficit =
  | 'context_window_below_cs_minimum'
  | 'max_input_below_cs_minimum'
  | 'max_output_unverified'
  | 'max_output_below_reply_minimum'
  | 'max_output_below_draft_minimum'

export const MODEL_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$/

export interface ChannelModelIdentity {
  protocol: AiProtocol
  baseUrlNormalized: string
  modelId: string
  channelKey: string
  channelKeyHash: string
}

export interface ModelRegistryRowLike {
  id: number
  channelKeyHash: string
  protocol: string
  baseUrlNormalized: string
  modelId: string
  status: string
  contextWindowTokens: number | null
  maxInputTokens: number | null
  maxOutputTokens: number | null
  sourceKind: string | null
  evidenceNote: string | null
  verifiedAt: Date | null
  pendingRevision: number
  pendingCapabilities?: unknown
  probeStatus: string
  probeRevision: number
  version: number
  capabilityRevision: number
}

export type ModelResolution =
  | {
      status: 'trusted'
      source: 'registry' | 'builtin'
      channelKey: string
      channelKeyHash: string
      protocol: AiProtocol
      baseUrlNormalized: string
      modelId: string
      registryId: number | null
      capabilityRevision: string
      catalogVersion: string
      contextWindowTokens: number
      maxInputTokens: number | null
      maxOutputTokens: number | null
      sourceKind: 'channel_models' | 'builtin' | 'builtin_ref' | 'manual'
      verifiedAt: Date | null
      hasPendingRevision: boolean
      replyEligible: boolean
      previewEligible: boolean
      draftEligible: boolean
      capabilityDeficits: ModelCapabilityDeficit[]
    }
  | {
      status: 'pending' | 'blocked' | 'unknown'
      source: 'pending_registration' | 'disabled' | 'unregistered'
      channelKey: string
      channelKeyHash: string
      protocol: AiProtocol
      baseUrlNormalized: string
      modelId: string
      registryId: number | null
      capabilityRevision: string
      catalogVersion: string
      contextWindowTokens: null
      maxInputTokens: null
      maxOutputTokens: null
      sourceKind: null
      verifiedAt: null
      hasPendingRevision: boolean
      replyEligible: false
      previewEligible: false
      draftEligible: false
      capabilityDeficits: ModelCapabilityDeficit[]
    }

/** Trim ONLY leading/trailing whitespace while preserving exact case and full namespace. */
export function normalizeRegistryModelId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 200) return null
  if (!MODEL_ID_REGEX.test(trimmed)) return null
  return trimmed
}

/** Safely normalize a base URL without throwing, returning `null` if invalid HTTPS/private. */
export function tryNormalizeAiBaseUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return normalizeAiBaseUrl(raw)
  } catch {
    return null
  }
}

/** Compute deterministic 64-char SHA-256 hash of canonical `[protocol, baseUrlNormalized, modelId]`. */
export function computeChannelKeyHash(
  protocol: AiProtocol,
  baseUrlNormalized: string,
  modelId: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([protocol, baseUrlNormalized, modelId]))
    .digest('hex')
}

export function buildChannelModelIdentity(
  protocol: AiProtocol,
  rawBaseUrl: string | null | undefined,
  rawModelId: string | null | undefined,
): ChannelModelIdentity | null {
  const baseUrlNormalized = tryNormalizeAiBaseUrl(rawBaseUrl)
  const modelId = normalizeRegistryModelId(rawModelId)
  if (!baseUrlNormalized || !modelId) return null
  return {
    protocol,
    baseUrlNormalized,
    modelId,
    channelKey: `${protocol}|${baseUrlNormalized}`,
    channelKeyHash: computeChannelKeyHash(protocol, baseUrlNormalized, modelId),
  }
}

/**
 * Floor a positive integer context window declared by the same channel to the largest
 * conservative integer tier <= `rawTokens` (caps at 2,000,000; returns `null` if < 4,096).
 */
export function computeConservativeContextWindow(rawTokens: unknown): number | null {
  if (typeof rawTokens !== 'number' || !Number.isSafeInteger(rawTokens) || rawTokens < MODEL_CONTEXT_WINDOW_MIN) {
    return null
  }
  const capped = Math.min(rawTokens, MODEL_CONTEXT_WINDOW_MAX)
  let chosen: number = CONSERVATIVE_CONTEXT_TIERS[0]
  for (const tier of CONSERVATIVE_CONTEXT_TIERS) {
    if (tier <= capped) chosen = tier
    else break
  }
  return chosen
}

/** Evaluate per-feature CS eligibility strictly from verified capabilities (NULL output != unlimited). */
export function evaluateCsFeatureCapabilities(cap: {
  contextWindowTokens: number
  maxInputTokens: number | null
  maxOutputTokens: number | null
}): {
  replyEligible: boolean
  previewEligible: boolean
  draftEligible: boolean
  capabilityDeficits: ModelCapabilityDeficit[]
} {
  const deficits: ModelCapabilityDeficit[] = []
  const windowOk = cap.contextWindowTokens >= CS_MIN_FULL_CONTEXT_WINDOW_TOKENS
  if (!windowOk) deficits.push('context_window_below_cs_minimum')

  const inputOk = cap.maxInputTokens === null || cap.maxInputTokens >= CS_MIN_FULL_INPUT_TOKENS
  if (!inputOk) deficits.push('max_input_below_cs_minimum')

  let replyOutOk = false
  let draftOutOk = false
  if (cap.maxOutputTokens === null) {
    deficits.push('max_output_unverified')
  } else {
    replyOutOk = cap.maxOutputTokens >= CS_MIN_REPLY_OUTPUT_TOKENS
    if (!replyOutOk) deficits.push('max_output_below_reply_minimum')
    draftOutOk = cap.maxOutputTokens >= CS_MIN_DRAFT_OUTPUT_TOKENS
    if (!draftOutOk) deficits.push('max_output_below_draft_minimum')
  }

  const replyEligible = windowOk && inputOk && replyOutOk
  const previewEligible = windowOk && inputOk && cap.maxOutputTokens !== null && cap.maxOutputTokens >= CS_MIN_PREVIEW_OUTPUT_TOKENS
  const draftEligible = windowOk && inputOk && draftOutOk
  return { replyEligible, previewEligible, draftEligible, capabilityDeficits: deficits }
}

/** Unified effective input token cap across runtime, preview, and draft assist (Astra R2 §5). */
export function computeEffectiveInputTokens(params: {
  featureMaxInputTokens: number
  contextWindowTokens: number | null | undefined
  maxInputTokens?: number | null
  reservedOutputTokens: number
  safetyMarginTokens: number
}): number {
  const rawWindow = params.contextWindowTokens
  if (typeof rawWindow !== 'number' || !Number.isFinite(rawWindow) || rawWindow <= 0) {
    return 0
  }
  const byWindow = rawWindow - params.reservedOutputTokens - params.safetyMarginTokens
  const byInput =
    typeof params.maxInputTokens === 'number' && Number.isFinite(params.maxInputTokens) && params.maxInputTokens > 0
      ? params.maxInputTokens
      : Number.POSITIVE_INFINITY
  return Math.max(0, Math.min(params.featureMaxInputTokens, byInput, byWindow))
}

const SECRET_LIKE_NOTE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/i,
  /\bx-api-key\s*:/i,
  /-----BEGIN\s+(?:[A-Z ]+\s+)?PRIVATE KEY-----/i,
]

export function evidenceNoteContainsPotentialSecret(note: string): boolean {
  return SECRET_LIKE_NOTE_PATTERNS.some((re) => re.test(note))
}

/**
 * Pure 4-state 3-layer channel model resolver:
 * 1. Explicit `disabled` DB row -> `blocked` (NEVER falls back to built-in; R04).
 * 2. Effective `enabled` DB row -> `trusted` (`source: 'registry'`), preserving active snapshot
 *    even while a `pendingRevision` edit awaits verification.
 * 3. Exact official direct triple `(protocol, baseUrlNormalized, modelId)` -> `trusted`
 *    (`source: 'builtin'`), keeping existing official capability alive while an unverified
 *    pending override is being drafted (Astra R2 §4.1).
 * 4. Pending unregistered DB row -> `pending` (NOT trusted).
 * 5. Otherwise -> `unknown` (NOT trusted).
 */
export function resolveChannelModelCapabilities(params: {
  protocol: AiProtocol
  baseUrl: string | null | undefined
  model: string | null | undefined
  registryRow?: ModelRegistryRowLike | null
  registryReadError?: boolean
}): ModelResolution {
  const identity = buildChannelModelIdentity(params.protocol, params.baseUrl, params.model)
  if (!identity || params.registryReadError) {
    const safeUrl = identity?.baseUrlNormalized ?? (typeof params.baseUrl === 'string' ? params.baseUrl.trim() : '')
    const safeModel = identity?.modelId ?? (typeof params.model === 'string' ? params.model.trim() : '')
    return {
      status: 'unknown',
      source: 'unregistered',
      channelKey: identity?.channelKey ?? `${params.protocol}|${safeUrl}`,
      channelKeyHash: identity?.channelKeyHash ?? '',
      protocol: params.protocol,
      baseUrlNormalized: safeUrl,
      modelId: safeModel,
      registryId: null,
      capabilityRevision: params.registryReadError ? 'registry_read_error' : 'unregistered',
      catalogVersion: BUILTIN_CATALOG_VERSION,
      contextWindowTokens: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      sourceKind: null,
      verifiedAt: null,
      hasPendingRevision: false,
      replyEligible: false,
      previewEligible: false,
      draftEligible: false,
      capabilityDeficits: [],
    }
  }

  // Exact plaintext triple match protects against any hash mismatch or caller mistake.
  const row =
    params.registryRow
    && params.registryRow.channelKeyHash === identity.channelKeyHash
    && params.registryRow.protocol === identity.protocol
    && params.registryRow.baseUrlNormalized === identity.baseUrlNormalized
    && params.registryRow.modelId === identity.modelId
      ? params.registryRow
      : null

  const hasPendingRevision = Boolean(row && row.pendingRevision > 0 && row.pendingCapabilities != null)

  // Layer 1a: Explicit disabled override strictly blocks (NO fallback to built-in!).
  if (row && row.status === 'disabled') {
    return {
      status: 'blocked',
      source: 'disabled',
      channelKey: identity.channelKey,
      channelKeyHash: identity.channelKeyHash,
      protocol: identity.protocol,
      baseUrlNormalized: identity.baseUrlNormalized,
      modelId: identity.modelId,
      registryId: row.id,
      capabilityRevision: `registry:${row.id}:v${row.capabilityRevision}:disabled`,
      catalogVersion: BUILTIN_CATALOG_VERSION,
      contextWindowTokens: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      sourceKind: null,
      verifiedAt: null,
      hasPendingRevision,
      replyEligible: false,
      previewEligible: false,
      draftEligible: false,
      capabilityDeficits: [],
    }
  }

  // Layer 1b: Enabled verified DB registration takes precedence over built-in.
  if (row && row.status === 'enabled' && row.contextWindowTokens !== null) {
    const elig = evaluateCsFeatureCapabilities({
      contextWindowTokens: row.contextWindowTokens,
      maxInputTokens: row.maxInputTokens,
      maxOutputTokens: row.maxOutputTokens,
    })
    const sourceKind =
      row.sourceKind === 'channel_models' || row.sourceKind === 'builtin_ref' || row.sourceKind === 'manual'
        ? row.sourceKind
        : 'manual'
    return {
      status: 'trusted',
      source: 'registry',
      channelKey: identity.channelKey,
      channelKeyHash: identity.channelKeyHash,
      protocol: identity.protocol,
      baseUrlNormalized: identity.baseUrlNormalized,
      modelId: identity.modelId,
      registryId: row.id,
      capabilityRevision: `registry:${row.id}:v${row.capabilityRevision}`,
      catalogVersion: BUILTIN_CATALOG_VERSION,
      contextWindowTokens: row.contextWindowTokens,
      maxInputTokens: row.maxInputTokens,
      maxOutputTokens: row.maxOutputTokens,
      sourceKind,
      verifiedAt: row.verifiedAt,
      hasPendingRevision,
      replyEligible: elig.replyEligible,
      previewEligible: elig.previewEligible,
      draftEligible: elig.draftEligible,
      capabilityDeficits: elig.capabilityDeficits,
    }
  }

  // Layer 2: Official direct triple built-in catalog (also remains live while an override is `pending`).
  const builtin = lookupBuiltinOfficialModel(identity.protocol, identity.baseUrlNormalized, identity.modelId)
  if (builtin) {
    const elig = evaluateCsFeatureCapabilities({
      contextWindowTokens: builtin.contextWindowTokens,
      maxInputTokens: builtin.maxInputTokens,
      maxOutputTokens: builtin.maxOutputTokens,
    })
    return {
      status: 'trusted',
      source: 'builtin',
      channelKey: identity.channelKey,
      channelKeyHash: identity.channelKeyHash,
      protocol: identity.protocol,
      baseUrlNormalized: identity.baseUrlNormalized,
      modelId: identity.modelId,
      registryId: row ? row.id : null,
      capabilityRevision: `builtin:${BUILTIN_CATALOG_VERSION}`,
      catalogVersion: BUILTIN_CATALOG_VERSION,
      contextWindowTokens: builtin.contextWindowTokens,
      maxInputTokens: builtin.maxInputTokens,
      maxOutputTokens: builtin.maxOutputTokens,
      sourceKind: 'builtin',
      verifiedAt: null,
      hasPendingRevision,
      replyEligible: elig.replyEligible,
      previewEligible: elig.previewEligible,
      draftEligible: elig.draftEligible,
      capabilityDeficits: elig.capabilityDeficits,
    }
  }

  // Layer 3a: Pending candidate registration on a non-builtin channel (NOT trusted until verified).
  if (row && row.status === 'pending') {
    return {
      status: 'pending',
      source: 'pending_registration',
      channelKey: identity.channelKey,
      channelKeyHash: identity.channelKeyHash,
      protocol: identity.protocol,
      baseUrlNormalized: identity.baseUrlNormalized,
      modelId: identity.modelId,
      registryId: row.id,
      capabilityRevision: `registry:${row.id}:pending:r${row.pendingRevision}`,
      catalogVersion: BUILTIN_CATALOG_VERSION,
      contextWindowTokens: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      sourceKind: null,
      verifiedAt: null,
      hasPendingRevision,
      replyEligible: false,
      previewEligible: false,
      draftEligible: false,
      capabilityDeficits: [],
    }
  }

  // Layer 3b: Completely unknown / unregistered channel model -> fail closed.
  return {
    status: 'unknown',
    source: 'unregistered',
    channelKey: identity.channelKey,
    channelKeyHash: identity.channelKeyHash,
    protocol: identity.protocol,
    baseUrlNormalized: identity.baseUrlNormalized,
    modelId: identity.modelId,
    registryId: null,
    capabilityRevision: 'unregistered',
    catalogVersion: BUILTIN_CATALOG_VERSION,
    contextWindowTokens: null,
    maxInputTokens: null,
    maxOutputTokens: null,
    sourceKind: null,
    verifiedAt: null,
    hasPendingRevision: false,
    replyEligible: false,
    previewEligible: false,
    draftEligible: false,
    capabilityDeficits: [],
  }
}
