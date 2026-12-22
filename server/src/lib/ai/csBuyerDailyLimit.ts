// add-paid-customer-service-v1 (M3a/M3b): Shared pure-infrastructure per-channel
// cross-shop buyer daily AI generation counter (design.md §2.8.1–2.8.2 & P1-04).
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Counts `AiGeneration` rows with `feature='customer_service_reply'`,
//   `actorRole='system'`, `actorUserId IS NULL`, bounded by `LIMIT limit`.
// - Cross-shop cumulative per channel (`cs_pre_sales` vs `cs_after_sales` isolated);
//   NEVER filters by current `merchantId` and NEVER omits `pending`/failed/unknown rows.

import type { Prisma } from '@prisma/client'
import { businessDayRange } from '../businessTime.js'
import { prisma } from '../prisma.js'
import { getSafeCsBuyerDailyLimits } from '../systemConfig.js'

export type CsBuyerChannel = 'pre_sales' | 'after_sales'

type RawQueryClient = Pick<Prisma.TransactionClient, '$queryRaw'>
type ConfigAndQueryClient = Pick<Prisma.TransactionClient, '$queryRaw' | 'systemConfig'>

export async function countBuyerChannelDailyAiGenerations(
  db: RawQueryClient,
  params: {
    channel: CsBuyerChannel
    buyerUserId: number
    dayStart: Date
    nextDayStart: Date
    limit: number
  },
): Promise<number> {
  const safeLimit = Math.max(1, Math.trunc(params.limit))
  if (params.channel === 'pre_sales') {
    const rows = await db.$queryRaw<Array<{ cnt: number }>>`
      SELECT COUNT(*)::int AS "cnt"
      FROM (
        SELECT g."id"
        FROM "AiGeneration" g
        INNER JOIN "PreSalesConversation" c
          ON c."id" = g."targetId"
         AND c."merchantId" = g."merchantId"
        WHERE g."feature" = 'customer_service_reply'
          AND g."actorRole" = 'system'
          AND g."actorUserId" IS NULL
          AND g."targetType" = 'cs_pre_sales'
          AND g."createdAt" >= ${params.dayStart}
          AND g."createdAt" < ${params.nextDayStart}
          AND c."buyerUserId" = ${params.buyerUserId}
        LIMIT ${safeLimit}
      ) sub
    `
    return rows[0]?.cnt ?? 0
  }

  const rows = await db.$queryRaw<Array<{ cnt: number }>>`
    SELECT COUNT(*)::int AS "cnt"
    FROM (
      SELECT g."id"
      FROM "AiGeneration" g
      INNER JOIN "SupportTicket" t
        ON t."id" = g."targetId"
       AND t."merchantId" = g."merchantId"
      WHERE g."feature" = 'customer_service_reply'
        AND g."actorRole" = 'system'
        AND g."actorUserId" IS NULL
        AND g."targetType" = 'cs_after_sales'
        AND g."createdAt" >= ${params.dayStart}
        AND g."createdAt" < ${params.nextDayStart}
        AND t."channel" = 'merchant'
        AND t."requesterUserId" = ${params.buyerUserId}
      LIMIT ${safeLimit}
    ) sub
  `
  return rows[0]?.cnt ?? 0
}

export async function checkBuyerChannelDailyLimit(
  db: ConfigAndQueryClient = prisma,
  params: {
    channel: CsBuyerChannel
    buyerUserId: number
    dbNow: Date
  },
): Promise<{ allowed: boolean; used: number; limit: number }> {
  const limits = await getSafeCsBuyerDailyLimits(db)
  const limit = params.channel === 'pre_sales' ? limits.preSales : limits.afterSales
  const { gte: dayStart, lt: nextDayStart } = businessDayRange(params.dbNow)
  const used = await countBuyerChannelDailyAiGenerations(db, {
    channel: params.channel,
    buyerUserId: params.buyerUserId,
    dayStart,
    nextDayStart,
    limit,
  })
  return {
    allowed: used < limit,
    used,
    limit,
  }
}
