import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { forbidden, notFound } from '../../lib/httpError.js'
import { assertPublicProductAccess } from '../../lib/productCatalog/visibility.js'
import { rejectSensitiveReviewText } from '../../lib/reviews/content.js'
import { reviewProductAccessSelect } from '../../lib/reviews/projections.js'
import type { reportBodySchema } from './schema.js'
import { lockReview, stateConflict } from './shared.js'
import { lockContentTarget } from './target.js'

async function lockPublicReview(tx: Prisma.TransactionClient, id: number) {
  await lockReview(tx, id)
  const review = await tx.review.findUniqueOrThrow({
    where: { id },
    include: {
      product: { select: reviewProductAccessSelect },
      order: { select: { userId: true, merchant: { select: { userId: true } } } },
    },
  })
  if (review.status !== 'visible') throw notFound('评价不存在')
  assertPublicProductAccess(review.product, 'member')
  return review
}

export async function setHelpfulVote(reviewId: number, userId: number, helpful: boolean) {
  return prisma.$transaction(async tx => {
    const review = await lockPublicReview(tx, reviewId)
    if (review.order.userId === userId || review.order.merchant?.userId === userId) {
      throw forbidden('不能为自己的评价或本店评价投票')
    }
    const vote = { reviewId, userId }
    const changed = helpful
      ? await tx.reviewHelpfulVote.createMany({ data: vote, skipDuplicates: true })
      : await tx.reviewHelpfulVote.deleteMany({ where: vote })
    const delta = helpful ? changed.count : -changed.count
    if (delta === 0) return { helpfulByMe: helpful, helpfulCount: review.helpfulCount }
    const { helpfulCount } = await tx.review.update({
      where: { id: reviewId },
      data: { helpfulCount: { increment: delta }, updatedAt: review.updatedAt },
      select: { helpfulCount: true },
    })
    return { helpfulByMe: helpful, helpfulCount }
  })
}

export async function submitReviewReport(reviewId: number, reporterUserId: number, input: z.infer<typeof reportBodySchema>) {
  rejectSensitiveReviewText('note', input.note)
  return prisma.$transaction(async tx => {
    await lockPublicReview(tx, reviewId)
    const content = await lockContentTarget(tx, reviewId, input.target)
    if (content?.status !== 'visible') throw notFound('评价内容不存在')
    const key = { reviewId, target: input.target, targetContentVersion: input.contentVersion, reporterUserId }
    const existing = await tx.reviewReport.findUnique({
      where: { reviewId_target_targetContentVersion_reporterUserId: key },
      select: { id: true, status: true },
    })
    if (existing) return { created: false, report: existing }
    if (content.contentVersion !== input.contentVersion) throw stateConflict()

    const report = await tx.reviewReport.create({
      data: { ...key, reasonCode: input.reasonCode, note: input.note },
      select: { id: true, status: true },
    })
    return { created: true, report }
  })
}
