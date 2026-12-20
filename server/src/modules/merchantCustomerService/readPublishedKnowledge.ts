// add-paid-customer-service-v1 (M2b): Read-only contract for M3b runtime and
// staff summary to load a merchant's immutable published knowledge snapshot.
//
// Backward compatibility: historical snapshots missing `keywords`,
// `questionVariants`, `assertions`, `contentHash`, or `contentHashVersion`
// safely default arrays to `[]` without ever mutating immutable DB rows.

import type { Prisma } from '@prisma/client'
import { conflict } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import {
  computeFaqItemContentHash,
  CS_CONTENT_HASH_VERSION,
  normalizeCanonicalAssertions,
  normalizeCanonicalStringList,
  normalizeNfcText,
  type PublishedCsFaqItem,
} from './contentHash.js'
import { saveMerchantCsDraftSchema } from './schema.js'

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
 * Strict rollback admission parser (`P2-01`):
 * ONLY tolerates spec-permitted missing optional arrays (`keywords`,
 * `questionVariants`, `assertions` -> `[]`). Rejects any malformed entry,
 * invalid `productId` (NEVER coerces bad productId to null), missing required
 * fields, or draft exceeding current Tier 0-1 schema bounds with `409`.
 */
export function parsePublishedDraftForRollback(target: {
  versionNo: number
  serviceOverviewSnapshot: string
  serviceHoursTextSnapshot: string | null
  policyBoundarySnapshot: string
  handoffRuleSnapshot: string
  faqItemsSnapshot: unknown
}) {
  if (!Array.isArray(target.faqItemsSnapshot) || target.faqItemsSnapshot.length === 0) {
    throw conflict('该历史知识版本缺少有效 FAQ 快照，不兼容当前校验器契约，无法回滚')
  }

  const seenItemIds = new Set<string>()
  const normalizedEntries: Array<Record<string, unknown>> = []
  const rawMeta: Array<{ itemId?: unknown; contentHash?: unknown; contentHashVersion?: unknown }> = []

  for (const entry of target.faqItemsSnapshot) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw conflict('该历史知识版本包含损坏的 FAQ 结构，不兼容当前校验器契约，无法回滚')
    }
    const rec = entry as Record<string, unknown>
    // Do NOT silently coerce malformed productId to null.
    const rawProductId = rec.productId
    if (
      rawProductId !== undefined
      && rawProductId !== null
      && (typeof rawProductId !== 'number' || !Number.isSafeInteger(rawProductId) || rawProductId < 1)
    ) {
      throw conflict('该历史知识版本包含不兼容的商品作用域字段，无法回滚')
    }
    normalizedEntries.push({
      itemKey: rec.itemKey,
      productId: rawProductId ?? null,
      question: rec.question,
      keywords: rec.keywords === undefined ? [] : rec.keywords,
      questionVariants: rec.questionVariants === undefined ? [] : rec.questionVariants,
      approvedAnswer: rec.approvedAnswer,
      assertions: rec.assertions === undefined ? [] : rec.assertions,
    })
    rawMeta.push({
      itemId: rec.itemId,
      contentHash: rec.contentHash,
      contentHashVersion: rec.contentHashVersion,
    })
  }

  const parsed = saveMerchantCsDraftSchema.safeParse({
    serviceOverview: target.serviceOverviewSnapshot,
    serviceHoursText: target.serviceHoursTextSnapshot,
    policyBoundary: target.policyBoundarySnapshot,
    handoffRule: target.handoffRuleSnapshot,
    faqItems: normalizedEntries,
  })
  if (!parsed.success) {
    throw conflict('该历史知识版本不兼容当前配置结构或字符上限契约，无法回滚')
  }

  const faqItems = parsed.data.faqItems.map((item, idx) => {
    const normalized = {
      itemKey: normalizeNfcText(item.itemKey),
      productId: item.productId ?? null,
      question: normalizeNfcText(item.question),
      keywords: normalizeCanonicalStringList(item.keywords),
      questionVariants: normalizeCanonicalStringList(item.questionVariants),
      approvedAnswer: normalizeNfcText(item.approvedAnswer),
      assertions: normalizeCanonicalAssertions(item.assertions),
    }

    // P2-R2-04: Verify frozen `itemId` uniqueness + version binding AND verify `contentHash` integrity!
    const expectedItemId = `v${target.versionNo}:${normalized.itemKey}`
    const meta = rawMeta[idx]
    if (meta.itemId !== undefined) {
      if (typeof meta.itemId !== 'string' || meta.itemId.trim() !== expectedItemId) {
        throw conflict('该历史知识版本存在无效或与版本不匹配的冻结条目标识（itemId），无法回滚')
      }
      if (seenItemIds.has(meta.itemId.trim())) {
        throw conflict('该历史知识版本存在重复的冻结条目标识（itemId），无法回滚')
      }
      seenItemIds.add(meta.itemId.trim())
    } else {
      if (seenItemIds.has(expectedItemId)) {
        throw conflict('该历史知识版本存在重复的条目标识，无法回滚')
      }
      seenItemIds.add(expectedItemId)
    }

    if (meta.contentHashVersion !== undefined) {
      if (typeof meta.contentHashVersion !== 'string' || meta.contentHashVersion.trim() !== CS_CONTENT_HASH_VERSION) {
        throw conflict('该历史知识版本的内容指纹版本不兼容当前契约，无法回滚')
      }
    }
    if (meta.contentHash !== undefined) {
      if (typeof meta.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(meta.contentHash)) {
        throw conflict('该历史知识版本的内容指纹格式损坏，无法回滚')
      }
      const expectedHash = computeFaqItemContentHash(normalized)
      if (meta.contentHash !== expectedHash) {
        throw conflict('该历史知识版本的内容指纹校验不一致，无法回滚')
      }
    }

    return normalized
  })

  return {
    serviceOverview: normalizeNfcText(parsed.data.serviceOverview),
    serviceHoursText: parsed.data.serviceHoursText ? normalizeNfcText(parsed.data.serviceHoursText) : null,
    policyBoundary: normalizeNfcText(parsed.data.policyBoundary),
    handoffRule: normalizeNfcText(parsed.data.handoffRule),
    faqItems,
  }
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
