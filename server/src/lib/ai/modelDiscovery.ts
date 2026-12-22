// add-ai-model-channel-registry (PR 1 / R16–R21):
// Bounded, SSRF-guarded channel metadata discovery for currently saved AI runtime channels.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - NEVER appends `/v1` unconditionally — uses exact `normalizeAiBaseUrl(baseUrl)`.
// - Enforces `AI_OUTBOUND_HARD_DISABLED`, 10s timeout, 2 MiB uncompressed streaming cap,
//   5,000-entry scan cap, 0 retries, `redirect: 'error'`, zero next-page URL following,
//   and ZERO raw upstream response / description / HTML persistence or echoing.
// - Top-level non-recursive allowlist field parser ONLY; `max_tokens` is strictly display-only
//   and NEVER enters trusted window or output suggestions (R18).
// - Official built-in cross-channel values are surfaced strictly as `referenceOnly` and NEVER
//   auto-filled into another channel's trusted capabilities (R19).

import { config } from '../../config/index.js'
import { createAiFetch, normalizeAiBaseUrl } from './endpoint.js'
import {
  buildChannelModelIdentity,
  computeConservativeContextWindow,
  MODEL_CONTEXT_WINDOW_MAX,
  MODEL_CONTEXT_WINDOW_MIN,
  MODEL_MAX_INPUT_MAX,
  MODEL_MAX_INPUT_MIN,
  MODEL_MAX_OUTPUT_MAX,
  MODEL_MAX_OUTPUT_MIN,
} from './modelRegistry.js'
import { lookupBuiltinModelReference, lookupBuiltinOfficialModel } from './modelWindows.js'
import type { AiProtocol } from './protocol.js'

export const MAX_DISCOVERY_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB uncompressed
export const MAX_DISCOVERY_MODEL_ITEMS = 5_000
export const DISCOVERY_TIMEOUT_MS = 10_000

export const MODEL_DISCOVERY_STATUSES = [
  'matched',
  'metadata_missing',
  'not_listed',
  'partial_catalog',
  'response_too_large',
  'unsupported',
  'rate_limited',
  'timeout',
  'unavailable',
  'hard_disabled',
] as const

export type ModelDiscoveryStatus = typeof MODEL_DISCOVERY_STATUSES[number]

export interface DiscoveredFieldEvidence {
  field: string
  semantic: 'context_window' | 'max_input' | 'max_output' | 'ambiguous_max_tokens'
  value: number
  source: 'channel_models'
  trustedForPrefill: boolean
}

export interface OfficialModelReferenceHint {
  vendor: string
  modelId: string
  contextWindowTokens: number
  maxInputTokens: number | null
  maxOutputTokens: number
  sameOfficialChannel: boolean
  referenceOnly: boolean
}

export interface ModelDiscoveryReport {
  status: ModelDiscoveryStatus
  protocol: AiProtocol
  baseUrlNormalized: string
  modelId: string
  discoveredAt: string
  scannedCount: number
  matchedEntryCount: number
  aliasResolvedId: string | null
  hasConflict: boolean
  hasBelowMinimumDeclaration: boolean
  evidences: DiscoveredFieldEvidence[]
  declaredMinContextTokens: number | null
  suggestedContextWindowTokens: number | null
  suggestedMaxInputTokens: number | null
  suggestedMaxOutputTokens: number | null
  truncationRule: 'conservative_tier_floor' | null
  officialReference: OfficialModelReferenceHint | null
}

const CONTEXT_WINDOW_FIELDS = ['context_length', 'context_window', 'max_context_tokens'] as const
const MAX_INPUT_FIELDS = ['max_input_tokens'] as const
const MAX_OUTPUT_FIELDS = ['max_output_tokens', 'max_completion_tokens'] as const
const AMBIGUOUS_FIELDS = ['max_tokens'] as const

function asSafePositiveInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number') return null
  if (!Number.isSafeInteger(value)) return null
  if (value < min || value > max) return null
  return value
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/**
 * Pure non-recursive top-level allowlist extractor for one or more matched upstream model objects.
 * Strictly ignores nested objects, non-integers, stringified numbers (e.g. "128k"), and unknown fields.
 *
 * P1-02: Collects ALL safe positive integer declarations (>= 1) BEFORE applying DB minimum checks
 * so a low real declaration (e.g. context_window=2048, max_input_tokens=512, max_output_tokens=128)
 * is NEVER silently dropped or coerced into `null` / inflated by a larger sibling field!
 */
export function extractChannelModelMetadata(entries: readonly Record<string, unknown>[]): {
  evidences: DiscoveredFieldEvidence[]
  hasConflict: boolean
  hasBelowMinimumDeclaration: boolean
  declaredMinContextTokens: number | null
  suggestedContextWindowTokens: number | null
  suggestedMaxInputTokens: number | null
  suggestedMaxOutputTokens: number | null
  truncationRule: 'conservative_tier_floor' | null
} {
  const evidences: DiscoveredFieldEvidence[] = []
  const contextValues: number[] = []
  const inputValues: number[] = []
  const outputValues: number[] = []

  for (const obj of entries) {
    for (const field of CONTEXT_WINDOW_FIELDS) {
      const num = asSafePositiveInt(obj[field], 1, 100_000_000)
      if (num !== null) {
        evidences.push({
          field,
          semantic: 'context_window',
          value: num,
          source: 'channel_models',
          trustedForPrefill: num >= MODEL_CONTEXT_WINDOW_MIN,
        })
        contextValues.push(num)
      }
    }
    for (const field of MAX_INPUT_FIELDS) {
      const num = asSafePositiveInt(obj[field], 1, 100_000_000)
      if (num !== null) {
        evidences.push({
          field,
          semantic: 'max_input',
          value: num,
          source: 'channel_models',
          trustedForPrefill: num >= MODEL_MAX_INPUT_MIN && num <= MODEL_MAX_INPUT_MAX,
        })
        inputValues.push(num)
      }
    }
    for (const field of MAX_OUTPUT_FIELDS) {
      const num = asSafePositiveInt(obj[field], 1, 100_000_000)
      if (num !== null) {
        evidences.push({
          field,
          semantic: 'max_output',
          value: num,
          source: 'channel_models',
          trustedForPrefill: num >= MODEL_MAX_OUTPUT_MIN && num <= MODEL_MAX_OUTPUT_MAX,
        })
        outputValues.push(num)
      }
    }
    for (const field of AMBIGUOUS_FIELDS) {
      // R18: `max_tokens` has ambiguous semantics across vendors (output vs total) — display ONLY!
      const num = asSafePositiveInt(obj[field], 1, 100_000_000)
      if (num !== null) {
        evidences.push({
          field,
          semantic: 'ambiguous_max_tokens',
          value: num,
          source: 'channel_models',
          trustedForPrefill: false,
        })
      }
    }
  }

  const distinctContext = new Set(contextValues)
  const distinctInput = new Set(inputValues)
  const distinctOutput = new Set(outputValues)
  const hasConflict =
    entries.length > 1
    || distinctContext.size > 1
    || distinctInput.size > 1
    || distinctOutput.size > 1

  const declaredMinContextTokens = contextValues.length > 0 ? Math.min(...contextValues) : null
  const rawMinInput = inputValues.length > 0 ? Math.min(...inputValues) : null
  const rawMinOutput = outputValues.length > 0 ? Math.min(...outputValues) : null

  const contextBelowMin = declaredMinContextTokens !== null && declaredMinContextTokens < MODEL_CONTEXT_WINDOW_MIN
  const inputBelowMin = rawMinInput !== null && rawMinInput < MODEL_MAX_INPUT_MIN
  const outputBelowMin = rawMinOutput !== null && rawMinOutput < MODEL_MAX_OUTPUT_MIN
  const hasBelowMinimumDeclaration = contextBelowMin || inputBelowMin || outputBelowMin

  // If ANY semantic channel declaration is below the minimum registrable floor, retain all evidences
  // for display and refuse auto-prefill completely (NEVER coerce a sub-minimum declaration into null
  // or allow a sibling field / official reference to inflate capability!).
  if (hasBelowMinimumDeclaration) {
    for (const ev of evidences) {
      ev.trustedForPrefill = false
    }
    return {
      evidences,
      hasConflict,
      hasBelowMinimumDeclaration: true,
      declaredMinContextTokens,
      suggestedContextWindowTokens: null,
      suggestedMaxInputTokens: null,
      suggestedMaxOutputTokens: null,
      truncationRule: null,
    }
  }

  const suggestedContextWindowTokens =
    declaredMinContextTokens !== null ? computeConservativeContextWindow(declaredMinContextTokens) : null
  const suggestedMaxInputTokens =
    rawMinInput !== null
      ? suggestedContextWindowTokens !== null
        ? Math.min(rawMinInput, suggestedContextWindowTokens, MODEL_MAX_INPUT_MAX)
        : Math.min(rawMinInput, MODEL_MAX_INPUT_MAX)
      : null
  const suggestedMaxOutputTokens =
    rawMinOutput !== null
      ? suggestedContextWindowTokens !== null
        ? Math.min(rawMinOutput, suggestedContextWindowTokens, MODEL_MAX_OUTPUT_MAX)
        : Math.min(rawMinOutput, MODEL_MAX_OUTPUT_MAX)
      : null

  return {
    evidences,
    hasConflict,
    hasBelowMinimumDeclaration: false,
    declaredMinContextTokens,
    suggestedContextWindowTokens,
    suggestedMaxInputTokens,
    suggestedMaxOutputTokens,
    truncationRule: suggestedContextWindowTokens !== null ? 'conservative_tier_floor' : null,
  }
}

async function readBoundedJson(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<
  | { ok: true; json: Record<string, unknown> }
  | { ok: false; reason: 'response_too_large' | 'unsupported' | 'timeout' | 'unavailable' }
> {
  if (signal.aborted) {
    await response.body?.cancel().catch(() => {})
    return { ok: false, reason: 'timeout' }
  }
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      return { ok: false, reason: 'response_too_large' }
    }
  }

  const reader = response.body?.getReader()
  if (!reader) {
    return { ok: false, reason: 'unsupported' }
  }

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        return { ok: false, reason: 'timeout' }
      }
      const { done, value } = await reader.read()
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        return { ok: false, reason: 'timeout' }
      }
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, reason: 'response_too_large' }
      }
      chunks.push(value)
    }
  } catch {
    return { ok: false, reason: signal.aborted ? 'timeout' : 'unavailable' }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }

  if (signal.aborted) {
    return { ok: false, reason: 'timeout' }
  }

  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const obj = asPlainObject(parsed)
    if (!obj) return { ok: false, reason: 'unsupported' }
    return { ok: true, json: obj }
  } catch {
    return { ok: false, reason: 'unsupported' }
  }
}

function buildOfficialReference(
  protocol: AiProtocol,
  baseUrlNormalized: string,
  modelId: string,
): OfficialModelReferenceHint | null {
  const direct = lookupBuiltinOfficialModel(protocol, baseUrlNormalized, modelId)
  if (direct) {
    // P1-R3-02: Default to `referenceOnly: true` for ALL statuses (including rate_limited/timeout/
    // unavailable/not_listed/partial_catalog/matched). Only an authoritative `metadata_missing`
    // response with zero semantic limit declarations may promote `referenceOnly` to `false`.
    return {
      vendor: direct.vendor,
      modelId: direct.modelId,
      contextWindowTokens: direct.contextWindowTokens,
      maxInputTokens: direct.maxInputTokens,
      maxOutputTokens: direct.maxOutputTokens,
      sameOfficialChannel: true,
      referenceOnly: true,
    }
  }
  const ref = lookupBuiltinModelReference(modelId)
  if (!ref) return null
  return {
    vendor: ref.vendor,
    modelId: ref.modelId,
    contextWindowTokens: ref.contextWindowTokens,
    maxInputTokens: ref.maxInputTokens,
    maxOutputTokens: ref.maxOutputTokens,
    sameOfficialChannel: false,
    referenceOnly: true,
  }
}

export async function discoverChannelModelMetadata(params: {
  protocol: AiProtocol
  baseUrl: string
  modelId: string
  apiKey: string
  fetcher?: typeof globalThis.fetch
  timeoutMs?: number
  maxBytes?: number
  maxItems?: number
}): Promise<ModelDiscoveryReport> {
  const discoveredAt = new Date().toISOString()
  const baseUrlNormalized = normalizeAiBaseUrl(params.baseUrl)
  const identity = buildChannelModelIdentity(params.protocol, baseUrlNormalized, params.modelId)
  const modelId = identity?.modelId ?? params.modelId.trim()
  const officialReference = buildOfficialReference(params.protocol, baseUrlNormalized, modelId)

  const makeReport = (
    status: ModelDiscoveryStatus,
    extra?: Partial<ModelDiscoveryReport>,
  ): ModelDiscoveryReport => ({
    status,
    protocol: params.protocol,
    baseUrlNormalized,
    modelId,
    discoveredAt,
    scannedCount: 0,
    matchedEntryCount: 0,
    aliasResolvedId: null,
    hasConflict: false,
    hasBelowMinimumDeclaration: false,
    evidences: [],
    declaredMinContextTokens: null,
    suggestedContextWindowTokens: null,
    suggestedMaxInputTokens: null,
    suggestedMaxOutputTokens: null,
    truncationRule: null,
    officialReference,
    ...extra,
  })

  // R21: Process-level hard kill-switch MUST block BEFORE any network socket is touched.
  if (config.ai.outboundHardDisabled) {
    return makeReport('hard_disabled')
  }

  const fetcher = params.fetcher ?? createAiFetch(baseUrlNormalized)
  const timeoutMs = params.timeoutMs ?? DISCOVERY_TIMEOUT_MS
  const maxBytes = params.maxBytes ?? MAX_DISCOVERY_RESPONSE_BYTES
  const maxItems = params.maxItems ?? MAX_DISCOVERY_MODEL_ITEMS

  const anthropic = params.protocol === 'anthropic_messages'
  const url = anthropic
    ? `${baseUrlNormalized}/models/${encodeURIComponent(modelId)}`
    : `${baseUrlNormalized}/models`

  const headers: Record<string, string> = anthropic
    ? { accept: 'application/json', 'x-api-key': params.apiKey, 'anthropic-version': '2023-06-01' }
    : { accept: 'application/json', authorization: `Bearer ${params.apiKey}` }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let response: Response
    try {
      response = await fetcher(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'error',
      })
    } catch {
      return makeReport(controller.signal.aborted ? 'timeout' : 'unavailable')
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (controller.signal.aborted) return makeReport('timeout')
      if (response.status === 429) return makeReport('rate_limited')
      if (response.status === 404 && anthropic) return makeReport('not_listed')
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return makeReport('unsupported')
      }
      return makeReport('unavailable')
    }

    const body = await readBoundedJson(response, maxBytes, controller.signal)
    if (!body.ok) {
      return makeReport(body.reason)
    }

    if (anthropic) {
      const returnedId = typeof body.json.id === 'string' ? body.json.id.trim() : ''
      if (!returnedId) {
        return makeReport('unsupported')
      }
      const aliasResolvedId = returnedId !== modelId ? returnedId : null
      const extracted = extractChannelModelMetadata([body.json])
      const hasChannelLimitEvidence = extracted.evidences.some(e => e.semantic !== 'ambiguous_max_tokens')
      const hasUsableSignal =
        !extracted.hasBelowMinimumDeclaration
        && (extracted.suggestedContextWindowTokens !== null
          || extracted.suggestedMaxInputTokens !== null
          || extracted.suggestedMaxOutputTokens !== null)
      const status: ModelDiscoveryStatus = hasUsableSignal ? 'matched' : 'metadata_missing'
      // P1-R2-03 & P1-R3-02: Only an authoritative `metadata_missing` response with ZERO semantic
      // limit declarations on the exact official direct channel may clear `referenceOnly`.
      const effectiveOfficialRef =
        officialReference
          ? {
              ...officialReference,
              referenceOnly: !(
                officialReference.sameOfficialChannel
                && status === 'metadata_missing'
                && !extracted.hasBelowMinimumDeclaration
                && !hasChannelLimitEvidence
              ),
            }
          : null
      return makeReport(status, {
        scannedCount: 1,
        matchedEntryCount: 1,
        aliasResolvedId,
        hasConflict: extracted.hasConflict || aliasResolvedId !== null,
        hasBelowMinimumDeclaration: extracted.hasBelowMinimumDeclaration,
        evidences: extracted.evidences,
        declaredMinContextTokens: extracted.declaredMinContextTokens,
        suggestedContextWindowTokens: extracted.suggestedContextWindowTokens,
        suggestedMaxInputTokens: extracted.suggestedMaxInputTokens,
        suggestedMaxOutputTokens: extracted.suggestedMaxOutputTokens,
        truncationRule: extracted.truncationRule,
        officialReference: effectiveOfficialRef,
      })
    }

    // OpenAI-compatible `/models`: strictly scan `data[]` up to `maxItems` with exact case-sensitive `id`.
    if (!Array.isArray(body.json.data)) {
      return makeReport('unsupported')
    }
    const rawList = body.json.data
    const hasMorePagination =
      body.json.has_more === true
      || typeof body.json.next === 'string'
      || typeof body.json.next_page === 'string'
      || typeof body.json.last_id === 'string' && rawList.length >= maxItems
    const truncatedScan = rawList.length > maxItems
    const scanCount = Math.min(rawList.length, maxItems)

    const matchedEntries: Record<string, unknown>[] = []
    for (let i = 0; i < scanCount; i += 1) {
      const item = asPlainObject(rawList[i])
      if (!item) continue
      if (typeof item.id === 'string' && item.id === modelId) {
        matchedEntries.push(item)
      }
    }

    if (matchedEntries.length === 0) {
      return makeReport(hasMorePagination || truncatedScan ? 'partial_catalog' : 'not_listed', {
        scannedCount: scanCount,
        matchedEntryCount: 0,
      })
    }

    const extracted = extractChannelModelMetadata(matchedEntries)
    const hasChannelLimitEvidence = extracted.evidences.some(e => e.semantic !== 'ambiguous_max_tokens')
    const hasUsableSignal =
      !extracted.hasBelowMinimumDeclaration
      && (extracted.suggestedContextWindowTokens !== null
        || extracted.suggestedMaxInputTokens !== null
        || extracted.suggestedMaxOutputTokens !== null)
    const status: ModelDiscoveryStatus = hasUsableSignal ? 'matched' : 'metadata_missing'
    // P1-R2-03 & P1-R3-02: Only an authoritative `metadata_missing` response with ZERO semantic
    // limit declarations on the exact official direct channel may clear `referenceOnly`.
    const effectiveOfficialRef =
      officialReference
        ? {
            ...officialReference,
            referenceOnly: !(
              officialReference.sameOfficialChannel
              && status === 'metadata_missing'
              && !extracted.hasBelowMinimumDeclaration
              && !hasChannelLimitEvidence
            ),
          }
        : null

    return makeReport(status, {
      scannedCount: scanCount,
      matchedEntryCount: matchedEntries.length,
      hasConflict: extracted.hasConflict,
      hasBelowMinimumDeclaration: extracted.hasBelowMinimumDeclaration,
      evidences: extracted.evidences,
      declaredMinContextTokens: extracted.declaredMinContextTokens,
      suggestedContextWindowTokens: extracted.suggestedContextWindowTokens,
      suggestedMaxInputTokens: extracted.suggestedMaxInputTokens,
      suggestedMaxOutputTokens: extracted.suggestedMaxOutputTokens,
      truncationRule: extracted.truncationRule,
      officialReference: effectiveOfficialRef,
    })
  } finally {
    clearTimeout(timer)
  }
}
