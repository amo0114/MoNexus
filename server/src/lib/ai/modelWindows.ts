// add-ai-model-channel-registry (PR 1 / P1-03 / R01–R03 / AI-R13):
// Pure-infrastructure exact registry of official direct-endpoint verified models.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Built-in trust strictly requires ALL THREE of:
//     (1) official direct endpoint exact allowlist (`baseUrlNormalized`),
//     (2) approved protocol for that official endpoint,
//     (3) exact case-sensitive canonical model ID (ZERO regex suffixes, ZERO cross-vendor
//         mixing, ZERO case folding, ZERO `vendor/` prefix stripping on direct endpoints).
// - Third-party relays/aggregators (even when using official model IDs like `gpt-4o-mini` or
//   `openai/gpt-4o-mini`) NEVER inherit built-in capabilities — they MUST be registered and
//   verified in `AiModelChannelRegistry`.
// - `lookupBuiltinModelReference` is strictly DISPLAY-ONLY for auto-discovery reference and
//   MUST NEVER be used for runtime trust or auto-prefill.

import type { AiProtocol } from './protocol.js'

export const BUILTIN_CATALOG_VERSION = 'builtin-v2-20261222'

export const APPROVED_MODEL_PROVIDER_NAMESPACES: ReadonlySet<string> = new Set([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'qwen',
  'dashscope',
])

export interface OfficialDirectEndpoint {
  readonly protocol: AiProtocol
  readonly baseUrlNormalized: string
}

export interface BuiltinModelCapabilities {
  readonly vendor: string
  readonly modelId: string
  readonly contextWindowTokens: number
  readonly maxInputTokens: number | null
  readonly maxOutputTokens: number
}

interface VendorOfficialBuiltinSpec {
  readonly vendor: string
  readonly namespaces: readonly string[]
  readonly officialEndpoints: readonly OfficialDirectEndpoint[]
  readonly exactIds: readonly string[]
  readonly contextWindowTokens: number
  readonly maxInputTokens?: number | null
  readonly maxOutputTokens: number
}

const OPENAI_DIRECT_ENDPOINTS: readonly OfficialDirectEndpoint[] = [
  { protocol: 'openai_responses', baseUrlNormalized: 'https://api.openai.com/v1' },
  { protocol: 'openai_chat', baseUrlNormalized: 'https://api.openai.com/v1' },
]

const ANTHROPIC_DIRECT_ENDPOINTS: readonly OfficialDirectEndpoint[] = [
  { protocol: 'anthropic_messages', baseUrlNormalized: 'https://api.anthropic.com/v1' },
]

const DASHSCOPE_DIRECT_ENDPOINTS: readonly OfficialDirectEndpoint[] = [
  { protocol: 'openai_chat', baseUrlNormalized: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { protocol: 'openai_chat', baseUrlNormalized: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  { protocol: 'openai_chat', baseUrlNormalized: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1' },
]

const DEEPSEEK_DIRECT_ENDPOINTS: readonly OfficialDirectEndpoint[] = [
  { protocol: 'openai_chat', baseUrlNormalized: 'https://api.deepseek.com' },
  { protocol: 'openai_chat', baseUrlNormalized: 'https://api.deepseek.com/v1' },
  { protocol: 'anthropic_messages', baseUrlNormalized: 'https://api.deepseek.com/anthropic' },
]

const GOOGLE_DIRECT_ENDPOINTS: readonly OfficialDirectEndpoint[] = [
  { protocol: 'openai_chat', baseUrlNormalized: 'https://generativelanguage.googleapis.com/v1beta/openai' },
]

/**
 * Conservative official direct-channel capabilities (PR 1 preserves existing built-in IDs
 * while enforcing strict official-endpoint + protocol + case-sensitive modelId isolation;
 * full 5-vendor Active catalog refresh is tracked separately in PR 2).
 */
const OFFICIAL_DIRECT_BUILTIN_CATALOG: readonly VendorOfficialBuiltinSpec[] = [
  // OpenAI GPT-5 / GPT-4.1 / GPT-4o / o-series
  {
    vendor: 'openai',
    namespaces: ['openai'],
    officialEndpoints: OPENAI_DIRECT_ENDPOINTS,
    exactIds: [
      'gpt-5',
      'gpt-5-2025-08-07',
      'gpt-5-mini',
      'gpt-5-mini-2025-08-07',
      'gpt-5-nano',
      'gpt-5-nano-2025-08-07',
      'gpt-4.1',
      'gpt-4.1-2025-04-14',
      'gpt-4.1-mini',
      'gpt-4.1-mini-2025-04-14',
      'gpt-4.1-nano',
      'gpt-4.1-nano-2025-04-14',
      'gpt-4o',
      'gpt-4o-2024-11-20',
      'gpt-4o-2024-08-06',
      'gpt-4o-2024-05-13',
      'gpt-4o-mini',
      'gpt-4o-mini-2024-07-18',
      'o4-mini',
      'o4-mini-2025-04-16',
      'o3-mini',
      'o3-mini-2025-01-31',
      'o3',
      'o3-2025-04-16',
    ],
    contextWindowTokens: 128_000,
    maxInputTokens: null,
    maxOutputTokens: 16_384,
  },
  // Anthropic Claude 3.5 / 3.7 / 4.x
  {
    vendor: 'anthropic',
    namespaces: ['anthropic'],
    officialEndpoints: ANTHROPIC_DIRECT_ENDPOINTS,
    exactIds: [
      'claude-sonnet-4-0',
      'claude-sonnet-4-20250514',
      'claude-opus-4-0',
      'claude-opus-4-20250514',
      'claude-haiku-4-5',
      'claude-haiku-4-5-20251001',
      'claude-3-7-sonnet-latest',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-sonnet-latest',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-sonnet-20240620',
      'claude-3-5-haiku-latest',
      'claude-3-5-haiku-20241022',
    ],
    contextWindowTokens: 200_000,
    maxInputTokens: null,
    maxOutputTokens: 8_192,
  },
  // Alibaba Qwen / DashScope exact models & verified snapshots
  {
    vendor: 'qwen',
    namespaces: ['qwen', 'dashscope'],
    officialEndpoints: DASHSCOPE_DIRECT_ENDPOINTS,
    exactIds: [
      'qwen-plus',
      'qwen-plus-latest',
      'qwen-plus-2025-01-25',
      'qwen-plus-2025-04-28',
      'qwen-plus-2025-07-28',
      'qwen-turbo',
      'qwen-turbo-latest',
      'qwen-turbo-2024-11-01',
      'qwen-turbo-2025-04-28',
    ],
    contextWindowTokens: 128_000,
    maxInputTokens: null,
    maxOutputTokens: 8_192,
  },
  {
    vendor: 'qwen',
    namespaces: ['qwen', 'dashscope'],
    officialEndpoints: DASHSCOPE_DIRECT_ENDPOINTS,
    exactIds: [
      'qwen-max',
      'qwen-max-latest',
      'qwen-max-2025-01-25',
      'qwen3-235b-a22b',
      'qwen3-32b',
      'qwen3-14b',
      'qwen3-8b',
      'qwen2.5-72b-instruct',
      'qwen2.5-32b-instruct',
      'qwen2.5-14b-instruct',
      'qwen2.5-7b-instruct',
    ],
    contextWindowTokens: 32_768,
    maxInputTokens: null,
    maxOutputTokens: 8_192,
  },
  // DeepSeek exact direct API models
  {
    vendor: 'deepseek',
    namespaces: ['deepseek'],
    officialEndpoints: DEEPSEEK_DIRECT_ENDPOINTS,
    exactIds: ['deepseek-chat', 'deepseek-reasoner'],
    contextWindowTokens: 64_000,
    maxInputTokens: null,
    maxOutputTokens: 8_192,
  },
  // Google Gemini exact models & verified revisions
  {
    vendor: 'google',
    namespaces: ['google'],
    officialEndpoints: GOOGLE_DIRECT_ENDPOINTS,
    exactIds: [
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-2.0-flash-001',
      'gemini-2.0-flash-lite',
      'gemini-2.0-flash-lite-001',
    ],
    contextWindowTokens: 128_000,
    maxInputTokens: null,
    maxOutputTokens: 8_192,
  },
]

function makeOfficialTripleKey(protocol: AiProtocol, baseUrlNormalized: string, modelId: string): string {
  return JSON.stringify([protocol, baseUrlNormalized, modelId])
}

function buildOfficialMaps(): {
  byTriple: ReadonlyMap<string, BuiltinModelCapabilities>
  referenceByModel: ReadonlyMap<string, BuiltinModelCapabilities>
} {
  const byTriple = new Map<string, BuiltinModelCapabilities>()
  const referenceByModel = new Map<string, BuiltinModelCapabilities>()

  for (const spec of OFFICIAL_DIRECT_BUILTIN_CATALOG) {
    for (const ns of spec.namespaces) {
      if (!APPROVED_MODEL_PROVIDER_NAMESPACES.has(ns)) {
        throw new Error(`Unapproved namespace "${ns}" in OFFICIAL_DIRECT_BUILTIN_CATALOG`)
      }
    }
    for (const exactId of spec.exactIds) {
      const cap: BuiltinModelCapabilities = {
        vendor: spec.vendor,
        modelId: exactId,
        contextWindowTokens: spec.contextWindowTokens,
        maxInputTokens: spec.maxInputTokens ?? null,
        maxOutputTokens: spec.maxOutputTokens,
      }
      for (const ep of spec.officialEndpoints) {
        byTriple.set(makeOfficialTripleKey(ep.protocol, ep.baseUrlNormalized, exactId), cap)
      }
      referenceByModel.set(exactId, cap)
      for (const ns of spec.namespaces) {
        referenceByModel.set(`${ns}/${exactId}`, cap)
      }
    }
  }
  return { byTriple, referenceByModel }
}

const OFFICIAL_MAPS = buildOfficialMaps()

/** Exact prototype-free lookup table keyed by canonical `[protocol, baseUrlNormalized, exactModelId]`. */
export const VERIFIED_OFFICIAL_MODEL_TRIPLES: ReadonlyMap<string, BuiltinModelCapabilities> = OFFICIAL_MAPS.byTriple

/**
 * Exact three-tuple lookup for official direct endpoints ONLY.
 * - Case-sensitive on `modelId` (trimmed only; `GPT-4O-MINI` does NOT match `gpt-4o-mini`).
 * - Strictly bound to exact official `protocol` and `baseUrlNormalized`.
 * - Third-party relays, non-standard paths/ports, and namespaced IDs (`openai/gpt-4o-mini`)
 *   NEVER match built-in trust and ALWAYS return `null` (R01–R03).
 */
export function lookupBuiltinOfficialModel(
  protocol: AiProtocol,
  baseUrlNormalized: string,
  rawModel: string | null | undefined,
): BuiltinModelCapabilities | null {
  if (typeof rawModel !== 'string') return null
  const modelId = rawModel.trim()
  if (!modelId) return null
  return VERIFIED_OFFICIAL_MODEL_TRIPLES.get(makeOfficialTripleKey(protocol, baseUrlNormalized, modelId)) ?? null
}

/**
 * Display-only reference lookup for auto-discovery Level 3 UI hints.
 * NEVER use this function for runtime trust or commercial delivery eligibility!
 */
export function lookupBuiltinModelReference(rawModel: string | null | undefined): BuiltinModelCapabilities | null {
  if (typeof rawModel !== 'string') return null
  const modelId = rawModel.trim()
  if (!modelId) return null
  return OFFICIAL_MAPS.referenceByModel.get(modelId) ?? null
}

/**
 * Convenience exact-triple helper returning the built-in trusted context window in tokens,
 * or `null` whenever the triple is not an official direct verified model.
 */
export function resolveTrustedModelContextWindowTokens(
  protocol: AiProtocol,
  baseUrlNormalized: string,
  rawModel: string | null | undefined,
): number | null {
  return lookupBuiltinOfficialModel(protocol, baseUrlNormalized, rawModel)?.contextWindowTokens ?? null
}
