import type { Prisma } from '@prisma/client'
import { lockMerchantCsConfigShared } from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'

export interface MerchantCsConfigReadSnapshot {
  exists: boolean
  merchantId: number
  preSalesEnabled: boolean
  preSalesAiEnabled: boolean
  afterSalesAiEnabled: boolean
  aiPaused: boolean
  aiGraceDelaySec: number
  activeKnowledgeVersionId: number | null
  activeKnowledgeVersionNo: number | null
  authEpoch: number
  serviceHoursText: string | null
  staffSharedReadEnabled: boolean
  staffSharedReadUpdatedAt: Date | null
  staffSharedReadUpdatedByUserId: number | null
}

type DbClient = Prisma.TransactionClient | typeof prisma

/**
 * Read-only view of `MerchantCsConfig` + published `serviceHoursTextSnapshot`.
 * When `lockShare` is true inside a transaction, locks the config row at slot 6 (`FOR SHARE`).
 */
export async function readMerchantCsConfig(
  db: DbClient,
  merchantId: number,
  options?: { lockShare?: boolean },
): Promise<MerchantCsConfigReadSnapshot> {
  if (options?.lockShare) {
    await lockMerchantCsConfigShared(db, merchantId)
  }
  const row = await db.merchantCsConfig.findUnique({
    where: { merchantId },
    select: {
      merchantId: true,
      preSalesEnabled: true,
      preSalesAiEnabled: true,
      afterSalesAiEnabled: true,
      aiPaused: true,
      aiGraceDelaySec: true,
      activeKnowledgeVersionId: true,
      authEpoch: true,
      staffSharedReadEnabled: true,
      staffSharedReadUpdatedAt: true,
      staffSharedReadUpdatedByUserId: true,
      activeKnowledgeVersion: {
        select: {
          versionNo: true,
          serviceHoursTextSnapshot: true,
        },
      },
    },
  })
  if (!row) {
    return {
      exists: false,
      merchantId,
      preSalesEnabled: false,
      preSalesAiEnabled: false,
      afterSalesAiEnabled: false,
      aiPaused: false,
      aiGraceDelaySec: 20,
      activeKnowledgeVersionId: null,
      activeKnowledgeVersionNo: null,
      authEpoch: 1,
      serviceHoursText: null,
      staffSharedReadEnabled: false,
      staffSharedReadUpdatedAt: null,
      staffSharedReadUpdatedByUserId: null,
    }
  }
  return {
    exists: true,
    merchantId: row.merchantId,
    preSalesEnabled: row.preSalesEnabled,
    preSalesAiEnabled: row.preSalesAiEnabled,
    afterSalesAiEnabled: row.afterSalesAiEnabled,
    aiPaused: row.aiPaused,
    aiGraceDelaySec: row.aiGraceDelaySec,
    activeKnowledgeVersionId: row.activeKnowledgeVersionId,
    activeKnowledgeVersionNo: row.activeKnowledgeVersion?.versionNo ?? null,
    authEpoch: row.authEpoch,
    // P1-06: public read model MUST ONLY expose the published knowledge snapshot, never unpublished draft `serviceHoursText`.
    serviceHoursText: row.activeKnowledgeVersion?.serviceHoursTextSnapshot ?? null,
    staffSharedReadEnabled: row.staffSharedReadEnabled,
    staffSharedReadUpdatedAt: row.staffSharedReadUpdatedAt,
    staffSharedReadUpdatedByUserId: row.staffSharedReadUpdatedByUserId,
  }
}

/** Batched read-only lookup of serviceHoursText for conversation list views. */
export async function readMerchantCsServiceHoursBatch(
  db: DbClient,
  merchantIds: readonly number[],
): Promise<Map<number, string | null>> {
  const ids = [...new Set(merchantIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const result = new Map<number, string | null>()
  if (ids.length === 0) return result

  const rows = await db.merchantCsConfig.findMany({
    where: { merchantId: { in: ids } },
    select: {
      merchantId: true,
      activeKnowledgeVersion: { select: { serviceHoursTextSnapshot: true } },
    },
  })
  for (const row of rows) {
    // P1-06: strictly published snapshot only; null when unpublished or explicitly cleared.
    result.set(row.merchantId, row.activeKnowledgeVersion?.serviceHoursTextSnapshot ?? null)
  }
  return result
}
