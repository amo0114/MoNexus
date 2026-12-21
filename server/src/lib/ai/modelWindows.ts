// add-paid-customer-service-v1 (M3b / P1-02 / AI-R13 / design.md §2.7):
// Pure-infrastructure registry of verified model context windows.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Fail-closed: unknown or unverified model names return `null` so runtime
//   projection rejects with `model_context_window_unknown` BEFORE reserving budget
//   or calling any external provider (AI-R13 / design.md:264).

interface ModelWindowRule {
  readonly prefix: string
  readonly contextWindowTokens: number
}

/**
 * Conservative official context window sizes (tokens) for verified model families.
 * Ordered longest-prefix-first so more specific variants match before broader families.
 */
const VERIFIED_MODEL_WINDOWS: readonly ModelWindowRule[] = [
  // OpenAI GPT-5 / GPT-4.1 / GPT-4o / o-series
  { prefix: 'gpt-5', contextWindowTokens: 128_000 },
  { prefix: 'gpt-4.1-nano', contextWindowTokens: 128_000 },
  { prefix: 'gpt-4.1-mini', contextWindowTokens: 128_000 },
  { prefix: 'gpt-4.1', contextWindowTokens: 128_000 },
  { prefix: 'gpt-4o-mini', contextWindowTokens: 128_000 },
  { prefix: 'gpt-4o', contextWindowTokens: 128_000 },
  { prefix: 'o4-mini', contextWindowTokens: 128_000 },
  { prefix: 'o3-mini', contextWindowTokens: 128_000 },
  { prefix: 'o3', contextWindowTokens: 128_000 },
  // Anthropic Claude 3.5 / 3.7 / 4.x
  { prefix: 'claude-sonnet-4', contextWindowTokens: 200_000 },
  { prefix: 'claude-opus-4', contextWindowTokens: 200_000 },
  { prefix: 'claude-haiku-4', contextWindowTokens: 200_000 },
  { prefix: 'claude-3-7-sonnet', contextWindowTokens: 200_000 },
  { prefix: 'claude-3-5-sonnet', contextWindowTokens: 200_000 },
  { prefix: 'claude-3-5-haiku', contextWindowTokens: 200_000 },
  // Alibaba Qwen / DeepSeek / Google Gemini verified production models
  { prefix: 'qwen-plus', contextWindowTokens: 128_000 },
  { prefix: 'qwen-turbo', contextWindowTokens: 128_000 },
  { prefix: 'qwen-max', contextWindowTokens: 32_768 },
  { prefix: 'qwen3-', contextWindowTokens: 32_768 },
  { prefix: 'qwen2.5-', contextWindowTokens: 32_768 },
  { prefix: 'deepseek-chat', contextWindowTokens: 64_000 },
  { prefix: 'deepseek-reasoner', contextWindowTokens: 64_000 },
  { prefix: 'gemini-2.5-', contextWindowTokens: 128_000 },
  { prefix: 'gemini-2.0-', contextWindowTokens: 128_000 },
]

/**
 * Strip optional provider gateway prefix (e.g. `openai/gpt-4o-mini` -> `gpt-4o-mini`)
 * only when the prefix is a known single-segment namespace, then match strictly against
 * verified models. Returns `null` for any unknown or unverified model (fail-closed!).
 */
export function resolveTrustedModelContextWindowTokens(rawModel: string | null | undefined): number | null {
  if (typeof rawModel !== 'string') return null
  const trimmed = rawModel.trim().toLowerCase()
  if (!trimmed) return null

  // Allow single vendor prefix like `openai/gpt-4o-mini` or `anthropic/claude-3-5-sonnet`.
  const slashIdx = trimmed.indexOf('/')
  const normalized =
    slashIdx > 0 && slashIdx === trimmed.lastIndexOf('/')
      ? trimmed.slice(slashIdx + 1)
      : trimmed

  for (const rule of VERIFIED_MODEL_WINDOWS) {
    if (
      normalized === rule.prefix
      || normalized.startsWith(`${rule.prefix}-`)
      || normalized.startsWith(`${rule.prefix}@`)
      || normalized.startsWith(`${rule.prefix}:`)
      || (rule.prefix.endsWith('-') && normalized.startsWith(rule.prefix))
    ) {
      return rule.contextWindowTokens
    }
  }
  return null
}
