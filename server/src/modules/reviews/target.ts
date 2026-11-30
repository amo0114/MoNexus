import type { Prisma, ReviewTarget } from '@prisma/client'

export async function lockMerchantReply(tx: Prisma.TransactionClient, reviewId: number) {
  await tx.$queryRaw`SELECT "reviewId" FROM "ReviewMerchantReply" WHERE "reviewId" = ${reviewId} FOR UPDATE`
  return tx.reviewMerchantReply.findUnique({ where: { reviewId } })
}

export async function lockContentTarget(
  tx: Prisma.TransactionClient,
  reviewId: number,
  target: ReviewTarget,
) {
  if (target === 'review') return tx.review.findUnique({ where: { id: reviewId } })
  if (target === 'follow_up') {
    await tx.$queryRaw`SELECT "reviewId" FROM "ReviewFollowUp" WHERE "reviewId" = ${reviewId} FOR UPDATE`
    return tx.reviewFollowUp.findUnique({ where: { reviewId } })
  }
  return lockMerchantReply(tx, reviewId)
}
