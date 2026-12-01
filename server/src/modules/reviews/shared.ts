import { Prisma } from '@prisma/client'
import { HttpError, notFound } from '../../lib/httpError.js'
import { invalidateProductPublicCache } from '../../lib/productCatalog/publicCache.js'

export const recentReviews: Prisma.ReviewOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }]

export async function lockProduct(tx: Prisma.TransactionClient, productId: number) {
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${productId} FOR UPDATE`
}

export async function lockReview(tx: Prisma.TransactionClient, reviewId: number) {
  const rows = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM "Review" WHERE id = ${reviewId} FOR UPDATE`
  if (!rows.length) throw notFound('评价不存在')
}

export async function refreshProductRating(tx: Prisma.TransactionClient, productId: number) {
  await tx.$executeRaw`
    UPDATE "Product" SET
      "ratingCount" = totals.count,
      "ratingSum" = totals.sum,
      "ratingAvg" = totals.avg,
      "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    FROM (
      SELECT count(*)::int AS count, coalesce(sum(rating), 0) AS sum,
        coalesce(round(avg(rating), 1), 0) AS avg
      FROM "Review" WHERE "productId" = ${productId} AND status = 'visible'
    ) AS totals
    WHERE "Product".id = ${productId}
  `
}

export function invalidateReviewRating(productId: number) {
  return invalidateProductPublicCache(productId, { detail: true, list: true })
}

export function stateConflict() {
  return new HttpError(409, 'STATE_CONFLICT', '评价或举报状态已变化，请刷新后重试')
}

export function visibleFollowUpWhere(hasFollowUp: boolean): Prisma.ReviewWhereInput {
  return hasFollowUp
    ? { followUp: { is: { status: 'visible' } } }
    : { OR: [{ followUp: null }, { followUp: { is: { status: 'removed' } } }] }
}

export function replyStatusWhere(status: 'unreplied' | 'replied' | 'removed'): Prisma.ReviewWhereInput {
  return {
    merchantReply: { is: status === 'unreplied' ? null : { status: status === 'replied' ? 'visible' : 'removed' } },
  }
}
