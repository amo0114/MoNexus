import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { badRequest, forbidden, HttpError, notFound } from '../../lib/httpError.js'
import { isCurrentlyPubliclyVisible } from '../../lib/productCatalog/visibility.js'
import { rejectSensitiveReviewText } from '../../lib/reviews/content.js'
import {
  canEditContent, LOW_RATING_WINDOW_MS, NEGATIVE_RATING, POSITIVE_RATING, REVIEW_EDIT_WINDOW_MS,
} from '../../lib/reviews/eligibility.js'
import {
  managedReply, publicReview, publicReviewInclude, reviewProductAccessSelect,
} from '../../lib/reviews/projections.js'
import { reviewReputation } from '../../lib/reviews/reputation.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import { ownHelpfulVotes } from './public.js'
import type { merchantReviewsQuerySchema } from './schema.js'
import { lockReview, recentReviews, replyStatusWhere, visibleFollowUpWhere } from './shared.js'
import { lockMerchantReply } from './target.js'

type MerchantQuery = z.infer<typeof merchantReviewsQuerySchema>
const ownVisibleReviews = (merchantId: number) => ({ status: 'visible', order: { merchantId } })

async function merchantReader(tx: Prisma.TransactionClient, userId: number) {
  const merchant = await tx.merchant.findUnique({ where: { userId }, select: { id: true, status: true } })
  if (!merchant || !['active', 'suspended'].includes(merchant.status)) throw forbidden('当前商家不可读取评价')
  return merchant
}

export async function listMerchantReviews(userId: number, query: MerchantQuery) {
  return prisma.$transaction(async tx => {
    const now = new Date()
    const merchant = await merchantReader(tx, userId)
    const base = ownVisibleReviews(merchant.id)
    if (query.reviewId !== undefined) {
      const exists = await tx.review.findFirst({ where: { ...base, id: query.reviewId }, select: { id: true } })
      if (!exists) throw notFound('评价不存在')
    }
    const filters: Prisma.ReviewWhereInput[] = []
    if (query.replyStatus !== undefined) filters.push(replyStatusWhere(query.replyStatus))
    if (query.hasFollowUp !== undefined) filters.push(visibleFollowUpWhere(query.hasFollowUp))
    if (query.q) {
      const text = { contains: query.q, mode: 'insensitive' as const }
      filters.push({ OR: [{ product: { name: text } }, { comment: text }] })
    }

    const where = { ...base, id: query.reviewId, rating: query.rating, productId: query.productId, AND: filters }
    const total = await tx.review.count({ where })
    const rows = await tx.review.findMany({
      where,
      orderBy: recentReviews,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        ...publicReviewInclude,
        product: { select: {
          ...reviewProductAccessSelect,
          name: true,
          offers: { where: { status: 'active' }, select: { id: true, name: true } },
        } },
      },
    })
    const votes = await ownHelpfulVotes(tx, rows.map(row => row.id), userId)
    const canWrite = merchant.status === 'active'
    const items = rows.map(row => {
      const offers = isCurrentlyPubliclyVisible(row.product, 'member')
        ? new Map(row.product.offers.map(offer => [offer.id, offer.name] as const))
        : new Map<number, string>()
      return {
        ...publicReview(row, offers, votes.has(row.id)),
        productId: row.productId,
        productName: row.product.name,
        merchantReply: row.merchantReply ? managedReply(row.merchantReply, now, canWrite) : null,
        canReply: canWrite && row.merchantReply === null,
      }
    })
    return { items, total, page: query.page, pageSize: query.pageSize }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

export async function getMerchantReviewSummary(userId: number) {
  return prisma.$transaction(async tx => {
    const now = new Date()
    const merchant = await merchantReader(tx, userId)
    const since = new Date(now.getTime() - LOW_RATING_WINDOW_MS)
    const [totals] = await tx.$queryRaw<Array<{
      count: number; sum: bigint; positive: number; pending: number; low: number
    }>>`
      SELECT count(*)::int AS count, coalesce(sum(r.rating), 0) AS sum,
        count(*) FILTER (WHERE r.rating >= ${POSITIVE_RATING})::int AS positive,
        count(*) FILTER (WHERE m."reviewId" IS NULL)::int AS pending,
        count(*) FILTER (WHERE r.rating <= ${NEGATIVE_RATING} AND r."createdAt" >= ${since})::int AS low
      FROM "Review" r
      JOIN "Order" o ON o.id = r."orderId"
      LEFT JOIN "ReviewMerchantReply" m ON m."reviewId" = r.id
      WHERE o."merchantId" = ${merchant.id} AND r.status = 'visible'
    `
    return {
      ...reviewReputation(totals.count, Number(totals.sum), totals.positive),
      pendingReplyCount: totals.pending,
      lowRatingCount30d: totals.low,
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

export async function writeMerchantReply(userId: number, reviewId: number, text: string, edit: boolean) {
  rejectSensitiveReviewText('text', text)
  return prisma.$transaction(async tx => {
    const found = await tx.review.findUnique({ where: { id: reviewId }, select: { orderId: true } })
    if (!found) throw notFound('评价不存在')
    const [order] = await tx.$queryRaw<Array<{ merchantId: number | null; userId: number }>>`
      SELECT "merchantId", "userId" FROM "Order" WHERE id = ${found.orderId} FOR SHARE
    `
    const [merchant] = order?.merchantId == null ? [] : await tx.$queryRaw<Array<{ id: number; status: string }>>`
      SELECT id, status FROM "Merchant" WHERE id = ${order.merchantId} AND "userId" = ${userId} FOR SHARE
    `
    if (!merchant) throw notFound('评价不存在')
    if (merchant.status !== 'active') throw forbidden('当前商家不可回复评价')

    await lockReview(tx, reviewId)
    const review = await tx.review.findUniqueOrThrow({ where: { id: reviewId }, select: { status: true } })
    if (review.status !== 'visible') throw notFound('评价不存在')

    const target = await lockMerchantReply(tx, reviewId)
    const now = new Date()
    if (edit) {
      if (!target || target.merchantId !== merchant.id) {
        throw notFound('回复不存在')
      }
      if (!canEditContent(target, now)) throw badRequest('当前回复不可编辑', 'REVIEW_REPLY_EDIT_UNAVAILABLE')
      const reply = await tx.reviewMerchantReply.update({
        where: { reviewId },
        data: { text, editedAt: now, contentVersion: { increment: 1 }, version: { increment: 1 } },
      })
      return managedReply(reply, now, true)
    }

    if (target) throw new HttpError(409, 'REVIEW_REPLY_EXISTS', '该评价已有回复')
    const reply = await tx.reviewMerchantReply.create({
      data: { reviewId, merchantId: merchant.id, text, createdAt: now, editableUntil: new Date(now.getTime() + REVIEW_EDIT_WINDOW_MS) },
    })
    await NotificationDispatcher.emit({ type: 'review.replied_buyer', reviewId, recipientUserId: order.userId }, tx)
    return managedReply(reply, now, true)
  })
}
