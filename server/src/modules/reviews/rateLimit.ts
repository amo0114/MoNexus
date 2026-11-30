import type { ReviewRateLimitScope } from '@prisma/client'
import { HttpError } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'

const quotas = {
  text: { limit: 20, seconds: 600 },
  report: { limit: 10, seconds: 3600 },
  vote: { limit: 60, seconds: 60 },
} satisfies Record<ReviewRateLimitScope, { limit: number; seconds: number }>

export async function consumeReviewQuota(userId: number, scope: ReviewRateLimitScope) {
  const { limit, seconds } = quotas[scope]
  let result: Array<{ allowed: boolean; retryAfter: number }>
  try {
    result = await prisma.$queryRaw`
      WITH tick AS (
        SELECT extract(epoch FROM statement_timestamp()) AS epoch
      ), quota_window AS (
        SELECT to_timestamp(floor(epoch / ${seconds}::integer) * ${seconds}::integer)
          AT TIME ZONE 'UTC' AS start,
          greatest(1, ceil(${seconds}::integer - mod(epoch, ${seconds}::integer)))::int AS retry
        FROM tick
      ), claim AS (
        INSERT INTO "ReviewRateLimitBucket" AS bucket ("userId", scope, "windowStart", used)
        SELECT ${userId}, ${scope}::"ReviewRateLimitScope", start, 1 FROM quota_window
        ON CONFLICT ("userId", scope) DO UPDATE SET
          "windowStart" = excluded."windowStart",
          used = CASE WHEN bucket."windowStart" < excluded."windowStart" THEN 1 ELSE bucket.used + 1 END
        WHERE bucket."windowStart" < excluded."windowStart"
          OR (bucket."windowStart" = excluded."windowStart" AND bucket.used < ${limit})
        RETURNING used
      )
      SELECT EXISTS (SELECT 1 FROM claim) AS allowed, retry AS "retryAfter" FROM quota_window
    `
  } catch {
    throw new HttpError(503, 'ABUSE_PROTECTION_UNAVAILABLE', '评价操作暂不可用，请稍后重试')
  }
  if (!result[0]?.allowed) {
    throw new HttpError(429, 'RATE_LIMITED', '评价操作过于频繁，请稍后重试', undefined, result[0]?.retryAfter ?? 1)
  }
}
