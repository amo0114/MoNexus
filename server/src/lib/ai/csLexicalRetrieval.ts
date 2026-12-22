// add-paid-customer-service-v1 (M2b): Zero-extension application-layer lexical
// retrieval core shared by M2b 3-case preview (draftFaqItems + itemKey) and
// M3b runtime (published faqItemsSnapshot + itemId).
//
// Red lines:
// - Pure functions ONLY: ZERO DB queries, ZERO `modules/*` imports, ZERO LLM calls.
// - Retrieval normalization (NFKC + case fold) is strictly decoupled from
//   knowledge `contentHash` normalization (NFC + canonical JSON).
// - Tokenizes `question`, each `questionVariants[i]`, and each `keywords[j]`
//   SEPARATELY — NEVER concatenates fields (zero cross-field fake bigrams).
// - Query duplicate tokens do NOT double-weight; single FAQ takes ONLY its
//   highest-weight field contribution per query token (`question=100%`,
//   `questionVariants=90%`, `keywords=70%`, zero keyword-stuffing inflation).
// - Deterministic tie-breaking: `coverageBps DESC -> product-specific first -> stable itemKey ASC`.
// - `CS_RETRIEVAL_POLICY_VERSION` is embedded into `previewSuiteVersion` so any
//   rule/weight/threshold change automatically invalidates prior preview passes.

export const CS_RETRIEVAL_POLICY_VERSION = 'cs-lexical-v1'

export const CS_LEXICAL_WEIGHTS = {
  cjkUnigram: 1,
  cjkBigram: 3,
  asciiToken: 3,
} as const

export const CS_LEXICAL_FIELD_PCT = {
  question: 100,
  questionVariants: 90,
  keywords: 70,
} as const

/** Minimum coverage in basis points (0..10000) required to keep a candidate. */
export const CS_LEXICAL_MIN_COVERAGE_BPS = 2500

const LOW_SIGNAL_EXACT = new Set([
  '在吗',
  '在么',
  '在不在',
  '你好',
  '您好',
  '嗨',
  '哈喽',
  'hello',
  'hi',
  'hey',
  '请问',
  '谢谢',
  '感谢',
  '好的',
  '好吧',
  '嗯',
  '嗯嗯',
  '哦',
  '哦哦',
  '啊',
  '哈哈',
  '哈哈哈',
  'ok',
  'okay',
  'thanks',
  'thx',
])

const CJK_CHAR_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/
const CJK_RUN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g
const ASCII_TOKEN_RE = /[a-z0-9]+(?:[-_.+/][a-z0-9]+)*/g

/**
 * Retrieval-only normalization (NFKC + lowercase + whitespace collapse).
 * Preserves negations, numbers, regions, and model/version tokens (`GPT-4`, `iOS18`, `不支持`).
 */
export function normalizeTextForLexicalRetrieval(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Extract deduplicated lexical tokens and their integer base weights from one
 * standalone text field. Callers MUST invoke this separately per field to prevent
 * cross-field fake bigrams.
 */
export function extractLexicalTokens(raw: string): Map<string, number> {
  const normalized = normalizeTextForLexicalRetrieval(raw)
  const tokens = new Map<string, number>()
  if (!normalized) return tokens

  // 1. Contiguous CJK runs -> unigrams (weight 1) + adjacent bigrams (weight 3).
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const run = match[0]
    for (let i = 0; i < run.length; i += 1) {
      const uni = `u:${run[i]}`
      if (!tokens.has(uni)) tokens.set(uni, CS_LEXICAL_WEIGHTS.cjkUnigram)
      if (i + 1 < run.length) {
        const bi = `b:${run[i]}${run[i + 1]}`
        if (!tokens.has(bi)) tokens.set(bi, CS_LEXICAL_WEIGHTS.cjkBigram)
      }
    }
  }

  // 2. Contiguous ASCII alphanumeric tokens (preserving model/version separators like `gpt-4`, `ios18`).
  for (const match of normalized.matchAll(ASCII_TOKEN_RE)) {
    const tok = `a:${match[0]}`
    if (!tokens.has(tok)) tokens.set(tok, CS_LEXICAL_WEIGHTS.asciiToken)
  }

  return tokens
}

/**
 * Reject empty queries, pure punctuation, generic greetings/stopwords, and
 * single generic Chinese characters so they never produce false high-confidence hits.
 */
export function isLowSignalLexicalQuery(raw: string): boolean {
  const normalized = normalizeTextForLexicalRetrieval(raw)
  if (!normalized) return true

  // Strip surrounding punctuation/symbols for greeting check.
  const stripped = normalized.replace(/[^\p{L}\p{N}]+/gu, '')
  if (!stripped) return true
  if (LOW_SIGNAL_EXACT.has(stripped)) return true

  // Single CJK character with no digits/ASCII cannot match reliably.
  if (stripped.length === 1 && CJK_CHAR_RE.test(stripped)) return true

  return false
}

export interface LexicalFaqCandidate {
  /** Preview passes `itemKey`; runtime passes immutable `itemId`. */
  refId: string
  /** Stable key used for unified deterministic tie-breaking across preview & runtime. */
  itemKey: string
  productId: number | null
  question: string
  keywords?: readonly string[]
  questionVariants?: readonly string[]
}

export interface RankedLexicalFaq<T extends LexicalFaqCandidate = LexicalFaqCandidate> {
  item: T
  /** Integer basis points in 0..10000. */
  coverageBps: number
  isProductSpecific: boolean
}

export interface LexicalRetrievalOptions {
  currentProductId?: number | null
  minCoverageBps?: number
  limit?: number
}

function collectFieldTokenUnion(values: readonly string[] | undefined): Set<string> {
  const set = new Set<string>()
  if (!values) return set
  for (const v of values) {
    // Strictly tokenize each element separately — NEVER join across items!
    for (const token of extractLexicalTokens(v).keys()) {
      set.add(token)
    }
  }
  return set
}

/**
 * Score and rank already-authorized FAQ candidates against a single buyer query
 * using integer basis-point query coverage (0..10000).
 *
 * Enforces:
 * - Hard product scope filter (`productId === null || productId === currentProductId`).
 * - Zero cross-field fake bigrams.
 * - Zero duplicate-token weighting and zero multi-field accumulation per token.
 * - Minimum relevance threshold (even product-specific entries below threshold are dropped).
 * - Fixed tie-break: `coverageBps DESC -> product-specific first -> itemKey lexicographical ASC`.
 */
export function rankFaqCandidatesLexically<T extends LexicalFaqCandidate>(
  query: string,
  candidates: readonly T[],
  options: LexicalRetrievalOptions = {},
): Array<RankedLexicalFaq<T>> {
  if (isLowSignalLexicalQuery(query)) return []

  const queryTokens = extractLexicalTokens(query)
  if (queryTokens.size === 0) return []

  let totalQueryWeight = 0
  for (const w of queryTokens.values()) totalQueryWeight += w
  if (totalQueryWeight <= 0) return []

  const currentProductId = options.currentProductId ?? null
  const minCoverageBps = options.minCoverageBps ?? CS_LEXICAL_MIN_COVERAGE_BPS
  const results: Array<RankedLexicalFaq<T>> = []

  for (const item of candidates) {
    // Defense-in-depth scope filter: never allow another product's FAQ to leak in.
    if (item.productId !== null && item.productId !== currentProductId) {
      continue
    }

    const questionTokens = new Set(extractLexicalTokens(item.question).keys())
    const variantTokens = collectFieldTokenUnion(item.questionVariants)
    const keywordTokens = collectFieldTokenUnion(item.keywords)

    let weightedPctSum = 0
    for (const [token, weight] of queryTokens.entries()) {
      let bestPct = 0
      if (questionTokens.has(token)) {
        bestPct = CS_LEXICAL_FIELD_PCT.question
      } else if (variantTokens.has(token)) {
        bestPct = CS_LEXICAL_FIELD_PCT.questionVariants
      } else if (keywordTokens.has(token)) {
        bestPct = CS_LEXICAL_FIELD_PCT.keywords
      }
      if (bestPct > 0) {
        weightedPctSum += weight * bestPct
      }
    }

    const coverageBps = Math.floor((weightedPctSum * 100) / totalQueryWeight)
    if (coverageBps < minCoverageBps) continue

    results.push({
      item,
      coverageBps,
      isProductSpecific: item.productId !== null && item.productId === currentProductId,
    })
  }

  results.sort((a, b) => {
    if (b.coverageBps !== a.coverageBps) return b.coverageBps - a.coverageBps
    if (a.isProductSpecific !== b.isProductSpecific) return a.isProductSpecific ? -1 : 1
    if (a.item.itemKey < b.item.itemKey) return -1
    if (a.item.itemKey > b.item.itemKey) return 1
    return 0
  })

  if (options.limit !== undefined && options.limit >= 0) {
    return results.slice(0, options.limit)
  }
  return results
}
