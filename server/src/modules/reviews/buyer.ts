import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { badRequest, conflict, HttpError, notFound } from '../../lib/httpError.js'
import { rejectSensitiveReviewText } from '../../lib/reviews/content.js'
import {
  buyerReviewActions, canReview, followUpUntil, isSelfPurchase, REVIEW_EDIT_WINDOW_MS, reviewOrderEligibilityInclude,
} from '../../lib/reviews/eligibility.js'
import { buyerReview, reviewContentInclude } from '../../lib/reviews/projections.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import type { reviewBodySchema } from './schema.js'
import { invalidateReviewRating, lockProduct, lockReview, refreshProductRating } from './shared.js'

type ReviewInput = z.infer<typeof reviewBodySchema>

const ownedReviewInclude = {
  ...reviewContentInclude,
  order: { include: reviewOrderEligibilityInclude },
} satisfies Prisma.ReviewInclude

async function findOwnedReview(tx: Prisma.TransactionClient, userId: number, orderId: number) {
  const review = await tx.review.findFirst({
    where: { orderId, order: { userId } },
    select: { id: true, productId: true },
  })
  if (!review) throw notFound('评价不存在')
  return review
}

export async function createOrderReview(userId: number, orderId: number, input: ReviewInput) {
  rejectSensitiveReviewText('comment', input.comment)
  const result = await prisma.$transaction(async tx => {
    const locked = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM "Order" WHERE id = ${orderId} AND "userId" = ${userId} FOR UPDATE
    `
    if (!locked.length) throw notFound('订单不存在')
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { ...reviewOrderEligibilityInclude, review: { select: { id: true } } },
    })
    if (order.review) throw conflict('该订单已评价')
    if (!canReview(order, userId)) throw badRequest('订单当前状态不可评价')

    await lockProduct(tx, order.productId)
    const now = new Date()
    const row = await tx.review.create({
      data: {
        productId: order.productId,
        userId,
        orderId,
        rating: input.rating,
        comment: input.comment || null,
        isAnonymous: input.isAnonymous,
        tagCodes: input.tagCodes,
        createdAt: now,
        updatedAt: now,
        editableUntil: new Date(now.getTime() + REVIEW_EDIT_WINDOW_MS),
      },
      include: reviewContentInclude,
    })
    await refreshProductRating(tx, row.productId)
    if (order.merchant) {
      await NotificationDispatcher.emit({
        type: 'review.created_merchant', reviewId: row.id, recipientUserId: order.merchant.userId,
      }, tx)
    }
    return buyerReview(order, row, userId, now)
  })
  await invalidateReviewRating(result.productId)
  return result
}

export async function updateOrderReview(userId: number, orderId: number, input: ReviewInput) {
  rejectSensitiveReviewText('comment', input.comment)
  const result = await prisma.$transaction(async tx => {
    const found = await findOwnedReview(tx, userId, orderId)
    await lockProduct(tx, found.productId)
    await lockReview(tx, found.id)
    const review = await tx.review.findUniqueOrThrow({ where: { id: found.id }, include: ownedReviewInclude })
    const now = new Date()
    if (!buyerReviewActions(review.order, review, userId, now).canEdit) {
      throw badRequest('评价修改窗口已关闭')
    }
    if (review.isAnonymous && input.isAnonymous === false) {
      throw badRequest('匿名评价不能取消匿名', 'REVIEW_ANONYMITY_LOCKED')
    }

    const row = await tx.review.update({
      where: { id: review.id },
      data: {
        rating: input.rating,
        comment: input.comment || null,
        isAnonymous: input.isAnonymous,
        tagCodes: input.tagCodes,
        editedAt: now,
        contentVersion: { increment: 1 },
        version: { increment: 1 },
      },
      include: reviewContentInclude,
    })
    await refreshProductRating(tx, row.productId)
    return buyerReview(review.order, row, userId, now)
  })
  await invalidateReviewRating(result.productId)
  return result
}

export async function createFollowUp(userId: number, orderId: number, text: string) {
  rejectSensitiveReviewText('text', text)
  return prisma.$transaction(async tx => {
    const found = await findOwnedReview(tx, userId, orderId)
    await lockReview(tx, found.id)
    const review = await tx.review.findUniqueOrThrow({ where: { id: found.id }, include: ownedReviewInclude })
    const now = new Date()
    if (review.status !== 'visible' || isSelfPurchase(review.order)) throw badRequest('当前评价不可追评')
    if (review.followUp) throw new HttpError(409, 'REVIEW_FOLLOW_UP_EXISTS', '该评价已有追评')
    if (now >= followUpUntil(review)) throw badRequest('追评窗口已关闭', 'REVIEW_FOLLOW_UP_EXPIRED')

    const followUp = await tx.reviewFollowUp.create({ data: { reviewId: review.id, text, createdAt: now } })
    if (review.order.merchant) {
      await NotificationDispatcher.emit({
        type: 'review.followup_merchant', reviewId: review.id, recipientUserId: review.order.merchant.userId,
      }, tx)
    }
    return buyerReview(review.order, { ...review, followUp }, userId, now)
  })
}

export async function findOwnOrder(userId: number, reviewId: number) {
  const review = await prisma.review.findFirst({
    where: { id: reviewId, order: { userId } },
    select: { orderId: true },
  })
  if (!review) throw notFound('评价不存在')
  return review
}
