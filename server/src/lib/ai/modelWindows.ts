// add-paid-customer-service-v1 (M3b / P1-02 / P1-R2-02 / AI-R13 / design.md §2.7):
// Pure-infrastructure registry of verified model context windows.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Closed approved provider namespaces ONLY (`openai`, `anthropic`, `google`, `deepseek`,
//   `qwen`, `dashscope`); unknown namespaces like `bogus/gpt-4o-mini` return `null`.
// - Exact verified model IDs + strict official date/revision snapshot formats ONLY;
//   arbitrary suffixes like `gpt-4o-unknown-512` or `qwen3-unknown` return `null` (fail-closed!).

export const APPROVED_MODEL_PROVIDER_NAMESPACES = new Set([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'qwen',
  'dashscope',
])

interface ExactModelWindowSpec {
  readonly baseId: string
  readonly contextWindowTokens: number
  /** Optional strict official version/date snapshot suffix regex (NEVER open-ended wildcards). */
  readonly snapshotSuffixRe?: RegExp
}

const ISO_DATE_SUFFIX_RE = /^-\d{4}-\d{2}-\d{2}$/
const COMPACT_DATE_SUFFIX_RE = /^-\d{8}$/
const GEMINI_REV_SUFFIX_RE = /^-(?:00[1-9]|exp|latest)$/
const QWEN_DATE_OR_LATEST_SUFFIX_RE = /^(?:-latest|-\d{4}-\d{2}-\d{2})$/

/**
 * Conservative official context window sizes (tokens) for exact verified production models.
 */
const VERIFIED_MODEL_SPECS: readonly ExactModelWindowSpec[] = [
  // OpenAI GPT-5 / GPT-4.1 / GPT-4o / o-series
  { baseId: 'gpt-5', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-5-mini', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-5-nano', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-4.1', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-4.1-mini', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-4.1-nano', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-4o', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'gpt-4o-mini', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'o4-mini', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'o3-mini', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  { baseId: 'o3', contextWindowTokens: 128_000, snapshotSuffixRe: ISO_DATE_SUFFIX_RE },
  // Anthropic Claude 3.5 / 3.7 / 4.x
  { baseId: 'claude-sonnet-4-0', contextWindowTokens: 200_000 },
  { baseId: 'claude-sonnet-4', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  { baseId: 'claude-opus-4-0', contextWindowTokens: 200_000 },
  { baseId: 'claude-opus-4', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  { baseId: 'claude-haiku-4-5', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  { baseId: 'claude-3-7-sonnet-latest', contextWindowTokens: 200_000 },
  { baseId: 'claude-3-7-sonnet', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  { baseId: 'claude-3-5-sonnet-latest', contextWindowTokens: 200_000 },
  { baseId: 'claude-3-5-sonnet', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  { baseId: 'claude-3-5-haiku-latest', contextWindowTokens: 200_000 },
  { baseId: 'claude-3-5-haiku', contextWindowTokens: 200_000, snapshotSuffixRe: COMPACT_DATE_SUFFIX_RE },
  // Alibaba Qwen exact models
  { baseId: 'qwen-plus', contextWindowTokens: 128_000, snapshotSuffixRe: QWEN_DATE_OR_LATEST_SUFFIX_RE },
  { baseId: 'qwen-turbo', contextWindowTokens: 128_000, snapshotSuffixRe: QWEN_DATE_OR_LATEST_SUFFIX_RE },
  { baseId: 'qwen-max', contextWindowTokens: 32_768, snapshotSuffixRe: QWEN_DATE_OR_LATEST_SUFFIX_RE },
  { baseId: 'qwen3-235b-a22b', contextWindowTokens: 32_768 },
  { baseId: 'qwen3-32b', contextWindowTokens: 32_768 },
  { baseId: 'qwen3-14b', contextWindowTokens: 32_768 },
  { baseId: 'qwen3-8b', contextWindowTokens: 32_768 },
  { baseId: 'qwen2.5-72b-instruct', contextWindowTokens: 32_768 },
  { baseId: 'qwen2.5-32b-instruct', contextWindowTokens: 32_768 },
  { baseId: 'qwen2.5-14b-instruct', contextWindowTokens: 32_768 },
  { baseId: 'qwen2.5-7b-instruct', contextWindowTokens: 32_768 },
  // DeepSeek exact models
  { baseId: 'deepseek-chat', contextWindowTokens: 64_000 },
  { baseId: 'deepseek-reasoner', contextWindowTokens: 64_000 },
  // Google Gemini exact models
  { baseId: 'gemini-2.5-pro', contextWindowTokens: 128_000, snapshotSuffixRe: GEMINI_REV_SUFFIX_RE },
  { baseId: 'gemini-2.5-flash', contextWindowTokens: 128_000, snapshotSuffixRe: GEMINI_REV_SUFFIX_RE },
  { baseId: 'gemini-2.5-flash-lite', contextWindowTokens: 128_000, snapshotSuffixRe: GEMINI_REV_SUFFIX_RE },
  { baseId: 'gemini-2.0-flash', contextWindowTokens: 128_000, snapshotSuffixRe: GEMINI_REV_SUFFIX_RE },
  { baseId: 'gemini-2.0-flash-lite', contextWindowTokens: 128_000, snapshotSuffixRe: GEMINI_REV_SUFFIX_RE },
]

/**
 * Resolve verified model context window strictly from approved provider namespaces +
 * exact model IDs (plus constrained official date/revision suffixes).
 * Unknown namespaces (`bogus/gpt-4o-mini`) or arbitrary suffixes (`gpt-4o-unknown-512`,
 * `qwen3-unknown`) ALWAYS return `null` (AI-R13 fail-closed!).
 */
export function resolveTrustedModelContextWindowTokens(rawModel: string | null | undefined): number | null {
  if (typeof rawModel !== 'string') return null
  const trimmed = rawModel.trim().toLowerCase()
  if (!trimmed) return null

  let normalized = trimmed
  const slashIdx = trimmed.indexOf('/')
  if (slashIdx !== -1) {
    // Reject multiple slashes or unapproved provider namespace!
    if (slashIdx === 0 || slashIdx !== trimmed.lastIndexOf('/')) return null
    const namespace = trimmed.slice(0, slashIdx)
    if (!APPROVED_MODEL_PROVIDER_NAMESPACES.has(namespace)) return null
    normalized = trimmed.slice(slashIdx + 1)
    if (!normalized) return null
  }

  for (const spec of VERIFIED_MODEL_SPECS) {
    if (normalized === spec.baseId) {
      return spec.contextWindowTokens
    }
    if (spec.snapshotSuffixRe && normalized.startsWith(spec.baseId)) {
      const suffix = normalized.slice(spec.baseId.length)
      if (spec.snapshotSuffixRe.test(suffix)) {
        return spec.contextWindowTokens
      }
    }
  }
  return null
}
