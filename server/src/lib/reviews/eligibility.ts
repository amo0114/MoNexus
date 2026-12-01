import type { Prisma } from '@prisma/client'

const DAY_MS = 24 * 60 * 60 * 1000
export const REVIEW_EDIT_WINDOW_MS = 7 * DAY_MS
export const FOLLOW_UP_WINDOW_MS = 90 * DAY_MS
export const LOW_RATING_WINDOW_MS = 30 * DAY_MS
export const POSITIVE_RATING = 4
export const NEGATIVE_RATING = 2
const REVIEWABLE_STATUSES = ['delivered', 'completed', 'closed']
const EXECUTED_REFUND = { status: 'executed' } as const

export const reviewOrderEligibilityInclude = {
  merchant: { select: { userId: true } },
  afterSalesCases: { where: EXECUTED_REFUND, take: 1, select: { id: true } },
} satisfies Prisma.OrderInclude

type ReviewOrder = Prisma.OrderGetPayload<{ include: typeof reviewOrderEligibilityInclude }>
type EligibilityOrder = Pick<ReviewOrder, 'userId' | 'status' | 'merchantId' | 'merchant' | 'afterSalesCases'>

export function isRefunded(order: Pick<EligibilityOrder, 'status' | 'afterSalesCases'>) {
  return order.status === 'refunded' || order.afterSalesCases.length > 0
}

export function isSelfPurchase(order: Pick<EligibilityOrder, 'merchantId' | 'merchant' | 'userId'>) {
  return order.merchantId !== null && order.merchant?.userId === order.userId
}

export function pendingReviewWhere(userId: number): Prisma.OrderWhereInput {
  return {
    userId,
    status: { in: REVIEWABLE_STATUSES },
    afterSalesCases: { none: EXECUTED_REFUND },
    OR: [{ merchantId: null }, { merchant: { userId: { not: userId } } }],
    review: { is: null },
  }
}

export function canReview(order: EligibilityOrder & { review: unknown }, userId: number) {
  return order.userId === userId && REVIEWABLE_STATUSES.includes(order.status)
    && !isRefunded(order) && !isSelfPurchase(order) && order.review === null
}

export function canEditContent(content: { status: string; editedAt: Date | null; editableUntil: Date }, now: Date) {
  return content.status === 'visible' && content.editedAt === null && now < content.editableUntil
}

export function followUpUntil(review: { createdAt: Date }) {
  return new Date(review.createdAt.getTime() + FOLLOW_UP_WINDOW_MS)
}

export function buyerReviewActions(
  order: EligibilityOrder,
  review: Parameters<typeof canEditContent>[0] & { createdAt: Date; followUp: unknown },
  userId: number,
  now: Date,
) {
  const author = order.userId === userId && !isSelfPurchase(order)
  return {
    canEdit: author && canEditContent(review, now),
    canFollowUp: author && review.status === 'visible' && review.followUp === null && now < followUpUntil(review),
  }
}

export function contentStatus(status: string): 'visible' | 'removed' {
  return status === 'visible' ? 'visible' : 'removed'
}

export function orderReviewStatus(review: { status: string } | null): 'none' | 'visible' | 'removed' {
  return review ? contentStatus(review.status) : 'none'
}
