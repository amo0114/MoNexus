import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { notFound } from '../../lib/httpError.js'
import { assertPublicProductAccess, type ProductAudience } from '../../lib/productCatalog/visibility.js'
import { NEGATIVE_RATING, POSITIVE_RATING } from '../../lib/reviews/eligibility.js'
import { publicReview, publicReviewInclude, reviewProductAccessSelect } from '../../lib/reviews/projections.js'
import { reviewReputation } from '../../lib/reviews/reputation.js'
import type { productReviewsQuerySchema } from './schema.js'
import { recentReviews, visibleFollowUpWhere } from './shared.js'

type PublicQuery = z.infer<typeof productReviewsQuerySchema>
type SummaryRow = {
  rating: number
  count: number
  comments: number
  followUps: number
  replies: number
}

const hasCommentWhere: Prisma.ReviewWhereInput = { comment: { not: null }, NOT: { comment: '' } }
const hasReplyWhere: Prisma.ReviewWhereInput = { merchantReply: { is: { status: 'visible' } } }

async function productReviewSummary(tx: Prisma.TransactionClient, productId: number) {
  const rows = await tx.$queryRaw<SummaryRow[]>`
    SELECT r.rating, count(*)::int AS count,
      count(*) FILTER (WHERE r.comment <> '')::int AS comments,
      count(*) FILTER (WHERE f.status = 'visible')::int AS "followUps",
      count(*) FILTER (WHERE m.status = 'visible')::int AS replies
    FROM "Review" r
    LEFT JOIN "ReviewFollowUp" f ON f."reviewId" = r.id
    LEFT JOIN "ReviewMerchantReply" m ON m."reviewId" = r.id
    WHERE r."productId" = ${productId} AND r.status = 'visible'
    GROUP BY r.rating
  `
  const starCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
  for (const row of rows) starCounts[row.rating as keyof typeof starCounts] = row.count

  return {
    ...reviewReputation(
      rows.reduce((sum, row) => sum + row.count, 0),
      rows.reduce((sum, row) => sum + row.count * row.rating, 0),
      starCounts[4] + starCounts[5],
    ),
    starCounts,
    withCommentCount: rows.reduce((sum, row) => sum + row.comments, 0),
    withFollowUpCount: rows.reduce((sum, row) => sum + row.followUps, 0),
    withReplyCount: rows.reduce((sum, row) => sum + row.replies, 0),
  }
}

export async function currentPublicOffers(tx: Prisma.TransactionClient, productId: number, audience: ProductAudience) {
  const product = await tx.product.findUnique({
    where: { id: productId },
    select: {
      ...reviewProductAccessSelect,
      offers: { where: { status: 'active' }, select: { id: true, name: true } },
    },
  })
  if (!product) throw notFound('商品暂不可用')
  assertPublicProductAccess(product, audience)
  return new Map(product.offers.map(offer => [offer.id, offer.name]))
}

export async function ownHelpfulVotes(tx: Prisma.TransactionClient, ids: number[], viewerId?: number) {
  if (viewerId === undefined || ids.length === 0) return new Set<number>()
  const votes = await tx.reviewHelpfulVote.findMany({
    where: { userId: viewerId, reviewId: { in: ids } },
    select: { reviewId: true },
  })
  return new Set(votes.map(vote => vote.reviewId))
}

const reviewOrder: Record<PublicQuery['sort'], Prisma.ReviewOrderByWithRelationInput[]> = {
  newest: recentReviews,
  rating_asc: [{ rating: 'asc' }, ...recentReviews],
  rating_desc: [{ rating: 'desc' }, ...recentReviews],
  helpful: [{ helpfulCount: 'desc' }, ...recentReviews],
}

export async function listProductReviews(
  productId: number,
  query: PublicQuery,
  audience: ProductAudience,
  viewerId?: number,
) {
  return prisma.$transaction(async tx => {
    const offers = await currentPublicOffers(tx, productId, audience)
    const filters: Prisma.ReviewWhereInput[] = []
    if (query.rating !== undefined) filters.push({ rating: query.rating })
    if (query.sentiment === 'positive') filters.push({ rating: { gte: POSITIVE_RATING } })
    if (query.sentiment === 'neutral') filters.push({ rating: 3 })
    if (query.sentiment === 'negative') filters.push({ rating: { lte: NEGATIVE_RATING } })
    if (query.hasComment !== undefined) {
      filters.push(query.hasComment ? hasCommentWhere : { OR: [{ comment: null }, { comment: '' }] })
    }
    if (query.hasReply !== undefined) {
      filters.push(query.hasReply ? hasReplyWhere : {
        OR: [{ merchantReply: null }, { merchantReply: { is: { status: 'removed' } } }],
      })
    }
    if (query.hasFollowUp !== undefined) filters.push(visibleFollowUpWhere(query.hasFollowUp))
    if (query.offerId !== undefined) {
      const name = offers.get(query.offerId)
      filters.push(name?.trim()
        ? { isAnonymous: false, order: { offerId: query.offerId, offerNameSnapshot: name } }
        : { id: { in: [] } })
    }
    const where = { productId, status: 'visible', AND: filters }
    const total = await tx.review.count({ where })
    const rows = await tx.review.findMany({
      where,
      orderBy: reviewOrder[query.sort],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: publicReviewInclude,
    })
    const votes = await ownHelpfulVotes(tx, rows.map(row => row.id), viewerId)
    const summary = await productReviewSummary(tx, productId)
    return {
      items: rows.map(row => publicReview(row, offers, votes.has(row.id))),
      total, page: query.page, pageSize: query.pageSize, summary,
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}
