// add-paid-customer-service-v1 (M3b / P1-02 / P1-R2-02 / P1-R3-02 / AI-R13 / design.md §2.7):
// Pure-infrastructure exact registry of vendor-bound verified model & official snapshot context windows.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Closed approved provider namespaces ONLY (`openai`, `anthropic`, `google`, `deepseek`,
//   `qwen`, `dashscope`), strictly bound to each vendor's OWN verified model IDs and official
//   verified snapshot IDs (ZERO open-ended regex suffixes, ZERO cross-vendor mixing!).
// - Any unverified snapshot date (`gpt-4o-mini-9999-99-99`, `claude-sonnet-4-00000000`),
//   cross-vendor combination (`google/gpt-4o-mini`, `openai/claude-sonnet-4-20250514`),
//   bogus namespace (`bogus/gpt-4o-mini`), or unknown model returns `null` (AI-R13 fail-closed!).

export const APPROVED_MODEL_PROVIDER_NAMESPACES: ReadonlySet<string> = new Set([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'qwen',
  'dashscope',
])

interface VendorVerifiedModelSpec {
  /** Closed provider namespace(s) that genuinely own these models (NEVER cross-vendor). */
  readonly namespaces: readonly string[]
  /** Exact verified canonical model IDs & real official snapshot IDs ONLY (ZERO regex wildcards). */
  readonly exactIds: readonly string[]
  /** Conservative official context window size in tokens. */
  readonly contextWindowTokens: number
}

/**
 * Conservative official context window sizes (tokens) strictly enumerated by vendor ownership
 * and verified official snapshot identifiers (`P1-R3-02`).
 */
const VENDOR_VERIFIED_MODEL_CATALOG: readonly VendorVerifiedModelSpec[] = [
  // OpenAI GPT-5 / GPT-4.1 / GPT-4o / o-series
  {
    namespaces: ['openai'],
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
  },
  // Anthropic Claude 3.5 / 3.7 / 4.x
  {
    namespaces: ['anthropic'],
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
  },
  // Alibaba Qwen / DashScope exact models & verified snapshots
  {
    namespaces: ['qwen', 'dashscope'],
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
  },
  {
    namespaces: ['qwen', 'dashscope'],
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
  },
  // DeepSeek exact models
  {
    namespaces: ['deepseek'],
    exactIds: ['deepseek-chat', 'deepseek-reasoner'],
    contextWindowTokens: 64_000,
  },
  // Google Gemini exact models & verified revisions
  {
    namespaces: ['google'],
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
  },
]

function buildVerifiedModelWindowMap(): ReadonlyMap<string, number> {
  const map = new Map<string, number>()
  for (const spec of VENDOR_VERIFIED_MODEL_CATALOG) {
    for (const ns of spec.namespaces) {
      if (!APPROVED_MODEL_PROVIDER_NAMESPACES.has(ns)) {
        throw new Error(`Unapproved namespace "${ns}" in VENDOR_VERIFIED_MODEL_CATALOG`)
      }
    }
    for (const rawId of spec.exactIds) {
      const id = rawId.toLowerCase()
      map.set(id, spec.contextWindowTokens)
      for (const ns of spec.namespaces) {
        map.set(`${ns}/${id}`, spec.contextWindowTokens)
      }
    }
  }
  return map
}

/** Exact prototype-free lookup table of verified bare and vendor-scoped model identifiers. */
export const VERIFIED_MODEL_CONTEXT_WINDOWS: ReadonlyMap<string, number> = buildVerifiedModelWindowMap()

/**
 * Resolve verified model context window strictly from the exact vendor-bound catalog.
 * Unknown models, unverified snapshot dates (`gpt-4o-mini-9999-99-99`), cross-vendor pairs
 * (`google/gpt-4o-mini`, `openai/claude-sonnet-4-00000000`), or unapproved namespaces
 * (`bogus/gpt-4o-mini`) ALWAYS return `null` (AI-R13 fail-closed!).
 */
export function resolveTrustedModelContextWindowTokens(rawModel: string | null | undefined): number | null {
  if (typeof rawModel !== 'string') return null
  const trimmed = rawModel.trim().toLowerCase()
  if (!trimmed) return null
  return VERIFIED_MODEL_CONTEXT_WINDOWS.get(trimmed) ?? null
}
