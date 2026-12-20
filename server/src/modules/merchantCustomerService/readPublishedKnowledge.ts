// add-paid-customer-service-v1 (M2b): Read-only contract for M3b runtime and
// staff summary to load a merchant's immutable published knowledge snapshot.
//
// Backward compatibility: historical snapshots missing `keywords`,
// `questionVariants`, `assertions`, `contentHash`, or `contentHashVersion`
// safely default arrays to `[]` without ever mutating immutable DB rows.

import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import {
  computeFaqItemContentHash,
  CS_CONTENT_HASH_VERSION,
  normalizeCanonicalAssertions,
  normalizeCanonicalStringList,
  normalizeNfcText,
  type PublishedCsFaqItem,
} from './contentHash.js'

type DbClient = Prisma.TransactionClient | typeof prisma

export interface PublishedKnowledgeSnapshot {
  knowledgeVersionId: number
  merchantId: number
  versionNo: number
  snapshotHash: string
  serviceOverview: string
  serviceHoursText: string | null
  policyBoundary: string
  handoffRule: string
  faqItems: PublishedCsFaqItem[]
  publishedAt: Date
  legalConsentVersion: string
}

/**
 * Normalize immutable `faqItemsSnapshot` JSONB into typed `PublishedCsFaqItem[]`,
 * tolerating legacy snapshots that predate `keywords` / `questionVariants` / `contentHash`.
 */
export function parsePublishedFaqItemsSnapshot(raw: unknown, versionNo: number): PublishedCsFaqItem[] {
  if (!Array.isArray(raw)) return []
  const items: PublishedCsFaqItem[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const itemKey = typeof rec.itemKey === 'string' && rec.itemKey.trim()
      ? normalizeNfcText(rec.itemKey)
      : `legacy-${i + 1}`
    const itemId = typeof rec.itemId === 'string' && rec.itemId.trim()
      ? rec.itemId.trim()
      : `v${versionNo}:${itemKey}`
    const productId =
      typeof rec.productId === 'number' && Number.isSafeInteger(rec.productId) && rec.productId > 0
        ? rec.productId
        : null
    const question = typeof rec.question === 'string' ? normalizeNfcText(rec.question) : ''
    const approvedAnswer = typeof rec.approvedAnswer === 'string' ? normalizeNfcText(rec.approvedAnswer) : ''
    if (!question || !approvedAnswer) continue

    const keywords = Array.isArray(rec.keywords)
      ? normalizeCanonicalStringList(rec.keywords.filter((k): k is string => typeof k === 'string'))
      : []
    const questionVariants = Array.isArray(rec.questionVariants)
      ? normalizeCanonicalStringList(rec.questionVariants.filter((v): v is string => typeof v === 'string'))
      : []
    const assertions = Array.isArray(rec.assertions)
      ? normalizeCanonicalAssertions(
          rec.assertions
            .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object' && !Array.isArray(a)))
            .filter(
              (a) =>
                typeof a.subject === 'string'
                && (a.polarity === 'supported' || a.polarity === 'unsupported' || a.polarity === 'conditional'),
            )
            .map((a) => ({
              subject: a.subject as string,
              polarity: a.polarity as 'supported' | 'unsupported' | 'conditional',
              value: typeof a.value === 'string' ? a.value : null,
            })),
        )
      : []

    const contentHashVersion =
      typeof rec.contentHashVersion === 'string' && rec.contentHashVersion.trim()
        ? rec.contentHashVersion.trim()
        : CS_CONTENT_HASH_VERSION
    const contentHash =
      typeof rec.contentHash === 'string' && /^[a-f0-9]{64}$/.test(rec.contentHash)
        ? rec.contentHash
        : computeFaqItemContentHash({
            productId,
            question,
            keywords,
            questionVariants,
            approvedAnswer,
            assertions,
          })

    items.push({
      itemId,
      itemKey,
      productId,
      question,
      keywords,
      questionVariants,
      approvedAnswer,
      assertions,
      contentHash,
      contentHashVersion,
    })
  }
  return items
}

/**
 * Load a merchant's currently active immutable published knowledge snapshot (or null if unpublished).
 */
export async function readPublishedKnowledgeSnapshot(
  db: DbClient,
  merchantId: number,
): Promise<PublishedKnowledgeSnapshot | null> {
  const cfg = await db.merchantCsConfig.findUnique({
    where: { merchantId },
    select: {
      activeKnowledgeVersion: {
        select: {
          id: true,
          merchantId: true,
          versionNo: true,
          snapshotHash: true,
          serviceOverviewSnapshot: true,
          serviceHoursTextSnapshot: true,
          policyBoundarySnapshot: true,
          handoffRuleSnapshot: true,
          faqItemsSnapshot: true,
          publishedAt: true,
          legalConsentVersion: true,
        },
      },
    },
  })
  const ver = cfg?.activeKnowledgeVersion
  if (!ver || ver.merchantId !== merchantId) return null

  return {
    knowledgeVersionId: ver.id,
    merchantId: ver.merchantId,
    versionNo: ver.versionNo,
    snapshotHash: ver.snapshotHash,
    serviceOverview: ver.serviceOverviewSnapshot,
    serviceHoursText: ver.serviceHoursTextSnapshot,
    policyBoundary: ver.policyBoundarySnapshot,
    handoffRule: ver.handoffRuleSnapshot,
    faqItems: parsePublishedFaqItemsSnapshot(ver.faqItemsSnapshot, ver.versionNo),
    publishedAt: ver.publishedAt,
    legalConsentVersion: ver.legalConsentVersion,
  }
}
