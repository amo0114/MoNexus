// add-paid-customer-service-v1 (M4 / B3): Read-only admin observability endpoint
// (`GET /api/admin/customer-service/observability?days=1|7|30`).
//
// Red lines (design.md §2.8 & Astra M4 run 16):
// - Zero message plaintext, zero cross-table JOIN multiplication.
// - Each metric source (`AiGeneration`, `CustomerServiceQuotaLedger`, `CustomerServiceAiTask`)
//   is aggregated independently over exact Asia/Shanghai calendar day boundaries (`businessTime.ts`).
// - `NULL` token usage is NEVER coerced to zero cost; `knownUsageCalls` & `missingUsageCalls`
//   are reported separately alongside `outboundOutcomeUnknownTasks`, `publishedBillableReplies`,
//   `freeClarifies`, `preOutboundSuppressedTasks`, and `postGenerationInvalidatedOrRejectedTasks`.
// - `topAnomalyBuyers` (admin-only, Top 20) ONLY includes buyers with concrete anomaly signals
//   (`anomalyScore > 0`), with deterministic tie-breaking, and omits email by default unless
//   explicitly requested (`includeMaskedEmail=true`).

import { addCalendarDays, businessDateString, businessDayStartUtc } from '../../lib/businessTime.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { maskEmail } from '../../lib/email.js'
import { prisma } from '../../lib/prisma.js'

const CS_AI_FEATURES = [
  'customer_service_reply',
  'customer_service_draft',
  'customer_service_preview',
] as const

export interface AdminCsObservabilityQuery {
  days: 1 | 7 | 30
  includeMaskedEmail?: boolean
}

export interface CsFeatureUsageBreakdown {
  feature: (typeof CS_AI_FEATURES)[number]
  totalCalls: number
  knownUsageCalls: number
  missingUsageCalls: number
  knownInputTokens: number
  knownOutputTokens: number
}

export interface AdminCsTopAnomalyBuyer {
  buyerUserId: number
  maskedEmail?: string | null
  preSalesTasks: number
  afterSalesTasks: number
  totalTasks: number
  suppressedCount: number
  dailyLimitHits: number
  rateLimitHits: number
  guardRejections: number
  anomalyScore: number
}

export interface AdminCsObservabilityResponse {
  window: {
    days: 1 | 7 | 30
    timeZone: 'Asia/Shanghai'
    startDate: string
    endDate: string
    startsAt: Date
    endsAt: Date
  }
  costAttribution: {
    totalCalls: number
    knownUsageCalls: number
    missingUsageCalls: number
    knownInputTokens: number
    knownOutputTokens: number
    outboundOutcomeUnknownTasks: number
    publishedBillableReplies: number
    freeClarifies: number
    preOutboundSuppressedTasks: number
    postGenerationInvalidatedOrRejectedTasks: number
    byFeature: CsFeatureUsageBreakdown[]
  }
  topAnomalyBuyers: AdminCsTopAnomalyBuyer[]
  anomalyRule: {
    formula: 'suppressedCount * 2 + dailyLimitHits * 3 + rateLimitHits * 2 + guardRejections * 3'
    requiresPositiveAnomalyScore: true
    maxItems: 20
    coverageNote: string
  }
}

export async function getAdminCsObservability(
  query: AdminCsObservabilityQuery,
): Promise<AdminCsObservabilityResponse> {
  const dbNow = await readDbClockTimestamp(prisma)
  const endDate = businessDateString(dbNow)
  const startDate = addCalendarDays(endDate, -(query.days - 1))
  const startsAt = businessDayStartUtc(startDate)
  const endsAt = businessDayStartUtc(addCalendarDays(endDate, 1))

  // 1) Independent aggregation over `AiGeneration` (zero JOINs).
  // 2) Independent aggregation over `CustomerServiceQuotaLedger` (zero JOINs).
  // 3) Independent aggregation over `CustomerServiceAiTask` (zero JOINs).
  // 4) Top 20 anomaly buyers (1:1 PK LEFT JOIN to PreSalesConversation / SupportTicket for buyerUserId ONLY).
  const [generationRows, billableRepliesCount, taskRows, anomalyRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        feature: string
        totalCalls: number
        knownUsageCalls: number
        missingUsageCalls: number
        knownInputTokens: bigint | number | string
        knownOutputTokens: bigint | number | string
      }>
    >`
      SELECT
        g."feature" AS "feature",
        COUNT(*)::int AS "totalCalls",
        COUNT(*) FILTER (WHERE g."inputTokens" IS NOT NULL AND g."outputTokens" IS NOT NULL)::int AS "knownUsageCalls",
        COUNT(*) FILTER (WHERE g."inputTokens" IS NULL OR g."outputTokens" IS NULL)::int AS "missingUsageCalls",
        COALESCE(SUM(g."inputTokens") FILTER (WHERE g."inputTokens" IS NOT NULL AND g."outputTokens" IS NOT NULL), 0)::bigint AS "knownInputTokens",
        COALESCE(SUM(g."outputTokens") FILTER (WHERE g."inputTokens" IS NOT NULL AND g."outputTokens" IS NOT NULL), 0)::bigint AS "knownOutputTokens"
      FROM "AiGeneration" g
      WHERE g."feature" IN ('customer_service_reply', 'customer_service_draft', 'customer_service_preview')
        AND g."createdAt" >= ${startsAt}
        AND g."createdAt" < ${endsAt}
      GROUP BY g."feature"
    `,
    prisma.customerServiceQuotaLedger.count({
      where: {
        kind: 'ai_reply_consume',
        createdAt: { gte: startsAt, lt: endsAt },
      },
    }),
    prisma.$queryRaw<
      Array<{
        outboundOutcomeUnknownTasks: number
        freeClarifies: number
        preOutboundSuppressedTasks: number
        postGenerationInvalidatedOrRejectedTasks: number
      }>
    >`
      SELECT
        COUNT(*) FILTER (
          WHERE t."status" = 'failed_terminal'
            AND t."lastOutcomeCode" = 'outbound_outcome_unknown'
        )::int AS "outboundOutcomeUnknownTasks",
        COUNT(*) FILTER (
          WHERE t."status" = 'published'
            AND t."lastOutcomeCode" = 'published_clarify'
        )::int AS "freeClarifies",
        COUNT(*) FILTER (
          WHERE t."status" = 'discarded_stale'
            AND t."lastOutcomeCode" IN ('suppressed_meaningless', 'suppressed_duplicate')
        )::int AS "preOutboundSuppressedTasks",
        COUNT(*) FILTER (
          WHERE t."aiGenerationId" IS NOT NULL
            AND t."status" NOT IN ('pending', 'leased')
            AND NOT (t."status" = 'published' AND t."lastOutcomeCode" IN ('published_reply', 'published_clarify'))
            AND NOT (t."status" = 'failed_terminal' AND t."lastOutcomeCode" = 'outbound_outcome_unknown')
        )::int AS "postGenerationInvalidatedOrRejectedTasks"
      FROM "CustomerServiceAiTask" t
      WHERE t."createdAt" >= ${startsAt}
        AND t."createdAt" < ${endsAt}
    `,
    prisma.$queryRaw<
      Array<{
        buyerUserId: number
        preSalesTasks: number
        afterSalesTasks: number
        totalTasks: number
        suppressedCount: number
        dailyLimitHits: number
        rateLimitHits: number
        guardRejections: number
        anomalyScore: number
      }>
    >`
      WITH buyer_tasks AS (
        SELECT
          CASE
            WHEN t."channel" = 'pre_sales' THEN pc."buyerUserId"
            WHEN t."channel" = 'after_sales' THEN st."requesterUserId"
            ELSE NULL
          END AS "buyerUserId",
          t."channel",
          t."status",
          t."lastOutcomeCode"
        FROM "CustomerServiceAiTask" t
        LEFT JOIN "PreSalesConversation" pc
          ON t."channel" = 'pre_sales' AND pc."id" = t."conversationId"
        LEFT JOIN "SupportTicket" st
          ON t."channel" = 'after_sales' AND st."id" = t."conversationId"
        WHERE t."createdAt" >= ${startsAt}
          AND t."createdAt" < ${endsAt}
      ),
      aggregated AS (
        SELECT
          "buyerUserId",
          COUNT(*) FILTER (WHERE "channel" = 'pre_sales')::int AS "preSalesTasks",
          COUNT(*) FILTER (WHERE "channel" = 'after_sales')::int AS "afterSalesTasks",
          COUNT(*)::int AS "totalTasks",
          COUNT(*) FILTER (
            WHERE "status" = 'discarded_stale'
              AND "lastOutcomeCode" IN ('suppressed_meaningless', 'suppressed_duplicate')
          )::int AS "suppressedCount",
          COUNT(*) FILTER (
            WHERE "lastOutcomeCode" = 'buyer_daily_limit_exceeded'
          )::int AS "dailyLimitHits",
          COUNT(*) FILTER (
            WHERE "lastOutcomeCode" = 'superseded_after_sales_rate_limited'
          )::int AS "rateLimitHits",
          COUNT(*) FILTER (
            WHERE "lastOutcomeCode" LIKE 'sensitive_%'
               OR "lastOutcomeCode" IN ('trigger_too_long', 'context_hard_cap_exceeded', 'prompt_injection')
          )::int AS "guardRejections"
        FROM buyer_tasks
        WHERE "buyerUserId" IS NOT NULL
        GROUP BY "buyerUserId"
      )
      SELECT
        "buyerUserId",
        "preSalesTasks",
        "afterSalesTasks",
        "totalTasks",
        "suppressedCount",
        "dailyLimitHits",
        "rateLimitHits",
        "guardRejections",
        ("suppressedCount" * 2 + "dailyLimitHits" * 3 + "rateLimitHits" * 2 + "guardRejections" * 3)::int AS "anomalyScore"
      FROM aggregated
      WHERE ("suppressedCount" * 2 + "dailyLimitHits" * 3 + "rateLimitHits" * 2 + "guardRejections" * 3) > 0
      ORDER BY
        ("suppressedCount" * 2 + "dailyLimitHits" * 3 + "rateLimitHits" * 2 + "guardRejections" * 3) DESC,
        "suppressedCount" DESC,
        "dailyLimitHits" DESC,
        "rateLimitHits" DESC,
        "guardRejections" DESC,
        "totalTasks" DESC,
        "buyerUserId" ASC
      LIMIT 20
    `,
  ])

  const byFeatureMap = new Map(generationRows.map((r) => [r.feature, r]))
  const byFeature: CsFeatureUsageBreakdown[] = CS_AI_FEATURES.map((feature) => {
    const row = byFeatureMap.get(feature)
    return {
      feature,
      totalCalls: Number(row?.totalCalls ?? 0),
      knownUsageCalls: Number(row?.knownUsageCalls ?? 0),
      missingUsageCalls: Number(row?.missingUsageCalls ?? 0),
      knownInputTokens: Number(row?.knownInputTokens ?? 0),
      knownOutputTokens: Number(row?.knownOutputTokens ?? 0),
    }
  })

  const totalCalls = byFeature.reduce((sum, f) => sum + f.totalCalls, 0)
  const knownUsageCalls = byFeature.reduce((sum, f) => sum + f.knownUsageCalls, 0)
  const missingUsageCalls = byFeature.reduce((sum, f) => sum + f.missingUsageCalls, 0)
  const knownInputTokens = byFeature.reduce((sum, f) => sum + f.knownInputTokens, 0)
  const knownOutputTokens = byFeature.reduce((sum, f) => sum + f.knownOutputTokens, 0)

  const taskSummary = taskRows[0] ?? {
    outboundOutcomeUnknownTasks: 0,
    freeClarifies: 0,
    preOutboundSuppressedTasks: 0,
    postGenerationInvalidatedOrRejectedTasks: 0,
  }

  let emailByUserId: Map<number, string> | null = null
  if (query.includeMaskedEmail && anomalyRows.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: anomalyRows.map((r) => r.buyerUserId) } },
      select: { id: true, email: true },
    })
    emailByUserId = new Map(users.map((u) => [u.id, maskEmail(u.email)]))
  }

  const topAnomalyBuyers: AdminCsTopAnomalyBuyer[] = anomalyRows.map((r) => ({
    buyerUserId: Number(r.buyerUserId),
    ...(query.includeMaskedEmail ? { maskedEmail: emailByUserId?.get(Number(r.buyerUserId)) ?? null } : {}),
    preSalesTasks: Number(r.preSalesTasks),
    afterSalesTasks: Number(r.afterSalesTasks),
    totalTasks: Number(r.totalTasks),
    suppressedCount: Number(r.suppressedCount),
    dailyLimitHits: Number(r.dailyLimitHits),
    rateLimitHits: Number(r.rateLimitHits),
    guardRejections: Number(r.guardRejections),
    anomalyScore: Number(r.anomalyScore),
  }))

  return {
    window: {
      days: query.days,
      timeZone: 'Asia/Shanghai',
      startDate,
      endDate,
      startsAt,
      endsAt,
    },
    costAttribution: {
      totalCalls,
      knownUsageCalls,
      missingUsageCalls,
      knownInputTokens,
      knownOutputTokens,
      outboundOutcomeUnknownTasks: Number(taskSummary.outboundOutcomeUnknownTasks),
      publishedBillableReplies: billableRepliesCount,
      freeClarifies: Number(taskSummary.freeClarifies),
      preOutboundSuppressedTasks: Number(taskSummary.preOutboundSuppressedTasks),
      postGenerationInvalidatedOrRejectedTasks: Number(taskSummary.postGenerationInvalidatedOrRejectedTasks),
      byFeature,
    },
    topAnomalyBuyers,
    anomalyRule: {
      formula: 'suppressedCount * 2 + dailyLimitHits * 3 + rateLimitHits * 2 + guardRejections * 3',
      requiresPositiveAnomalyScore: true,
      maxItems: 20,
      coverageNote: '仅统计已落库 CustomerServiceAiTask 表的任务终态信号；未入队前的同步快速拒绝不计入本表。',
    },
  }
}
