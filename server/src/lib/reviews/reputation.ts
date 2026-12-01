import { Prisma } from '@prisma/client'
import { prisma } from '../prisma.js'
import { guestVisibilitySql, merchantVisibleSql, type ProductAudience } from '../productCatalog/visibility.js'
import { POSITIVE_RATING } from './eligibility.js'

export function reviewReputation(ratingCount: number, ratingSum: number, positiveCount: number) {
  return {
    ratingCount,
    ratingAvg: ratingCount === 0 ? 0 : Math.round(10 * ratingSum / ratingCount) / 10,
    positiveRate: ratingCount === 0 ? null : positiveCount / ratingCount,
  }
}

export async function getPublicReputation(merchantId: number, audience: ProductAudience) {
  const [totals] = await prisma.$queryRaw<Array<{ count: number; sum: bigint; positive: number }>>`
    SELECT count(*)::int AS count, coalesce(sum(r.rating), 0) AS sum,
           count(*) FILTER (WHERE r.rating >= ${POSITIVE_RATING})::int AS positive
    FROM "Review" r
    JOIN "Order" o ON o.id = r."orderId"
    JOIN "Product" p ON p.id = r."productId"
    JOIN "ProductCategory" c ON c.id = p."categoryId"
    WHERE o."merchantId" = ${merchantId} AND p."merchantId" = ${merchantId}
      AND r.status = 'visible' AND p.status = 'active' AND p."archivedAt" IS NULL
      AND ${merchantVisibleSql()}
      ${audience === 'guest' ? Prisma.sql`AND ${guestVisibilitySql()}` : Prisma.empty}
  `
  return reviewReputation(totals.count, Number(totals.sum), totals.positive)
}
