// add-paid-customer-service-v1 (M2b): Canonical NFC contentHash for immutable
// FAQ items and shop drafts (design.md §2.6).
//
// Strictly decoupled from lexical retrieval's NFKC normalization:
// - `contentHash` uses Unicode NFC + canonical sorted JSON so identical
//   published items produce identical fingerprints across versions, while any
//   change to `productId`, `question`, `keywords`, `questionVariants`,
//   `approvedAnswer`, or `assertions` deterministically changes `contentHash`.
// - V1 writes ZERO fake embedding model/version/dimension metadata.

import { createHash } from 'node:crypto'
import type { CsFaqAssertion } from '../../lib/ai/csPolicyCore.js'

export const CS_CONTENT_HASH_VERSION = 'cs-faq-nfc-v1'
export const CS_DRAFT_HASH_VERSION = 'cs-draft-nfc-v1'

export interface NormalizedCsFaqDraftItem {
  itemKey: string
  productId: number | null
  question: string
  keywords: string[]
  questionVariants: string[]
  approvedAnswer: string
  assertions: Array<{
    subject: string
    polarity: 'supported' | 'unsupported' | 'conditional'
    value: string | null
  }>
}

export interface PublishedCsFaqItem extends NormalizedCsFaqDraftItem {
  itemId: string
  contentHash: string
  contentHashVersion: string
}

export interface NormalizedCsDraft {
  serviceOverview: string
  serviceHoursText: string | null
  policyBoundary: string
  handoffRule: string
  faqItems: NormalizedCsFaqDraftItem[]
}

export function normalizeNfcText(raw: string): string {
  return raw.normalize('NFC').trim()
}

export function normalizeOptionalNfcText(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const trimmed = normalizeNfcText(raw)
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Deduplicate and canonically sort string arrays (NFC-trimmed, non-empty).
 * Guarantees reordering identical keywords or variants does not cause spurious
 * hash drift while adding/removing/modifying any entry changes both draftHash & contentHash.
 */
export function normalizeCanonicalStringList(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return []
  const set = new Set<string>()
  for (const item of items) {
    const cleaned = normalizeNfcText(item)
    if (cleaned.length > 0) set.add(cleaned)
  }
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function normalizeCanonicalAssertions(
  items: readonly CsFaqAssertion[] | undefined,
): Array<{ subject: string; polarity: 'supported' | 'unsupported' | 'conditional'; value: string | null }> {
  if (!items || items.length === 0) return []
  const seen = new Map<string, { subject: string; polarity: 'supported' | 'unsupported' | 'conditional'; value: string | null }>()
  for (const item of items) {
    const subject = normalizeNfcText(item.subject)
    if (!subject) continue
    const value = normalizeOptionalNfcText(item.value)
    const entry = { subject, polarity: item.polarity, value }
    const key = `${subject}\0${item.polarity}\0${value ?? ''}`
    if (!seen.has(key)) seen.set(key, entry)
  }
  return [...seen.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v)
}

export function normalizeFaqDraftItem(input: {
  itemKey: string
  productId?: number | null
  question: string
  keywords?: readonly string[]
  questionVariants?: readonly string[]
  approvedAnswer: string
  assertions?: readonly CsFaqAssertion[]
}): NormalizedCsFaqDraftItem {
  return {
    itemKey: normalizeNfcText(input.itemKey),
    productId: input.productId ?? null,
    question: normalizeNfcText(input.question),
    keywords: normalizeCanonicalStringList(input.keywords),
    questionVariants: normalizeCanonicalStringList(input.questionVariants),
    approvedAnswer: normalizeNfcText(input.approvedAnswer),
    assertions: normalizeCanonicalAssertions(input.assertions),
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Deterministic per-FAQ NFC contentHash covering `productId`, `question`,
 * `keywords`, `questionVariants`, `approvedAnswer`, and `assertions`.
 */
export function computeFaqItemContentHash(item: Omit<NormalizedCsFaqDraftItem, 'itemKey'>): string {
  const payload = {
    contentHashVersion: CS_CONTENT_HASH_VERSION,
    productId: item.productId ?? null,
    question: normalizeNfcText(item.question),
    keywords: normalizeCanonicalStringList(item.keywords),
    questionVariants: normalizeCanonicalStringList(item.questionVariants),
    approvedAnswer: normalizeNfcText(item.approvedAnswer),
    assertions: normalizeCanonicalAssertions(item.assertions),
  }
  return createHash('sha256').update(canonicalJson(payload)).digest('hex')
}

export function computeDraftHash(draft: NormalizedCsDraft): string {
  const sortedFaqs = [...draft.faqItems]
    .map(normalizeFaqDraftItem)
    .sort((a, b) => (a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0))

  const payload = {
    draftHashVersion: CS_DRAFT_HASH_VERSION,
    serviceOverview: normalizeNfcText(draft.serviceOverview),
    serviceHoursText: normalizeOptionalNfcText(draft.serviceHoursText),
    policyBoundary: normalizeNfcText(draft.policyBoundary),
    handoffRule: normalizeNfcText(draft.handoffRule),
    faqItems: sortedFaqs,
  }
  return createHash('sha256').update(canonicalJson(payload)).digest('hex')
}

export function freezeFaqItemsForVersion(
  versionNo: number,
  draftItems: readonly NormalizedCsFaqDraftItem[],
): PublishedCsFaqItem[] {
  return [...draftItems]
    .map(normalizeFaqDraftItem)
    .sort((a, b) => (a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0))
    .map((item) => ({
      ...item,
      itemId: `v${versionNo}:${item.itemKey}`,
      contentHash: computeFaqItemContentHash(item),
      contentHashVersion: CS_CONTENT_HASH_VERSION,
    }))
}

export interface KnowledgeFaqDiff {
  added: string[]
  modified: string[]
  unchanged: string[]
  removed: string[]
}

/** Pure diff helper for version-to-version contentHash change verification. */
export function diffPublishedFaqItems(
  previous: readonly PublishedCsFaqItem[],
  next: readonly PublishedCsFaqItem[],
): KnowledgeFaqDiff {
  const prevByKey = new Map(previous.map((item) => [item.itemKey, item]))
  const nextByKey = new Map(next.map((item) => [item.itemKey, item]))

  const added: string[] = []
  const modified: string[] = []
  const unchanged: string[] = []
  const removed: string[] = []

  for (const [key, nextItem] of nextByKey.entries()) {
    const prevItem = prevByKey.get(key)
    if (!prevItem) {
      added.push(key)
    } else if (
      prevItem.contentHash === nextItem.contentHash
      && prevItem.contentHashVersion === nextItem.contentHashVersion
    ) {
      unchanged.push(key)
    } else {
      modified.push(key)
    }
  }
  for (const key of prevByKey.keys()) {
    if (!nextByKey.has(key)) removed.push(key)
  }

  return {
    added: added.sort(),
    modified: modified.sort(),
    unchanged: unchanged.sort(),
    removed: removed.sort(),
  }
}
