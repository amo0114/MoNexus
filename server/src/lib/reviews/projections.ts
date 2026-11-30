import type { Prisma, ReviewFollowUp, ReviewMerchantReply } from '@prisma/client'
import { businessDateString, diffCalendarDays } from '../businessTime.js'
import { resolveUserNickname } from '../defaultNickname.js'
import {
  buyerReviewActions, canEditContent, contentStatus, followUpUntil, isRefunded, reviewOrderEligibilityInclude,
} from './eligibility.js'

export const reviewContentInclude = {
  followUp: true,
  merchantReply: true,
} satisfies Prisma.ReviewInclude

export const orderReviewSummarySelect = {
  status: true,
  rating: true,
  createdAt: true,
  editableUntil: true,
  editedAt: true,
  followUp: { select: { status: true } },
  merchantReply: { select: { status: true } },
} satisfies Prisma.ReviewSelect

export const reviewProductAccessSelect = {
  status: true,
  archivedAt: true,
  visibility: true,
  merchantId: true,
  merchant: { select: { status: true } },
  category: { select: { guestVisibility: true } },
  publicContentRevision: true,
  guestEligibility: { select: { decision: true, reviewedRevision: true } },
} satisfies Prisma.ProductSelect

export const publicReviewInclude = {
  ...reviewContentInclude,
  user: { select: { id: true, nickname: true } },
  order: {
    select: {
      status: true,
      offerId: true,
      offerNameSnapshot: true,
      afterSalesCases: reviewOrderEligibilityInclude.afterSalesCases,
      delivery: { select: { deliveredAt: true } },
    },
  },
} satisfies Prisma.ReviewInclude

type BuyerReviewRow = Prisma.ReviewGetPayload<{ include: typeof reviewContentInclude }>
type ReviewSummaryRow = Prisma.ReviewGetPayload<{ select: typeof orderReviewSummarySelect }>
type BuyerOrder = Parameters<typeof buyerReviewActions>[0]
type PublicReviewRow = Prisma.ReviewGetPayload<{ include: typeof publicReviewInclude }>

const iso = (date: Date | null) => date?.toISOString() ?? null

export function managedContent(row: ReviewFollowUp | ReviewMerchantReply, retainRemoved = false) {
  return {
    text: row.status === 'visible' || retainRemoved ? row.text : null,
    status: contentStatus(row.status),
    createdAt: row.createdAt.toISOString(),
    contentVersion: row.contentVersion,
    version: row.version,
    moderationReasonCode: row.moderationReasonCode,
  }
}

export function managedReply(row: ReviewMerchantReply, now: Date, canWrite: boolean, retainRemoved = false) {
  return {
    ...managedContent(row, retainRemoved),
    editedAt: iso(row.editedAt),
    editableUntil: row.editableUntil.toISOString(),
    canEdit: canWrite && canEditContent(row, now),
  }
}

const publicReply = (row: ReviewMerchantReply | null) => row?.status === 'visible' ? {
  text: row.text,
  createdAt: row.createdAt.toISOString(),
  editedAt: iso(row.editedAt),
  contentVersion: row.contentVersion,
} : null

export function buyerReview(order: BuyerOrder, row: BuyerReviewRow, userId: number, now: Date) {
  const visible = row.status === 'visible'
  return {
    id: row.id,
    orderId: row.orderId,
    userId: row.userId,
    productId: row.productId,
    rating: row.rating,
    comment: visible ? row.comment : null,
    status: contentStatus(row.status),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editableUntil: row.editableUntil.toISOString(),
    editedAt: iso(row.editedAt),
    followUpUntil: followUpUntil(row).toISOString(),
    isAnonymous: row.isAnonymous,
    tagCodes: visible ? row.tagCodes : [],
    contentVersion: row.contentVersion,
    ...buyerReviewActions(order, row, userId, now),
    refunded: isRefunded(order),
    followUp: visible && row.followUp ? managedContent(row.followUp) : null,
    merchantReply: visible ? publicReply(row.merchantReply) : null,
    moderationReasonCode: row.moderationReasonCode,
  }
}

export function orderReviewSummary(order: BuyerOrder, row: ReviewSummaryRow, userId: number, now: Date) {
  const visible = row.status === 'visible'
  return {
    rating: row.rating,
    hasFollowUp: visible && row.followUp?.status === 'visible',
    hasMerchantReply: visible && row.merchantReply?.status === 'visible',
    ...buyerReviewActions(order, row, userId, now),
  }
}

export function offerLabel(row: Pick<PublicReviewRow, 'order' | 'isAnonymous'>, offers: ReadonlyMap<number, string>) {
  const { offerId, offerNameSnapshot } = row.order
  if (row.isAnonymous || offerId === null || !offerNameSnapshot?.trim()) return null
  return offers.get(offerId) === offerNameSnapshot ? offerNameSnapshot : null
}

export function publicReview(row: PublicReviewRow, offers: ReadonlyMap<number, string>, helpfulByMe: boolean) {
  const daysAfterDelivery = (createdAt: Date) => {
    const deliveredAt = row.order.delivery?.deliveredAt
    if (row.isAnonymous || !deliveredAt) return null
    const days = diffCalendarDays(businessDateString(createdAt), businessDateString(deliveredAt))
    return days < 0 ? null : days
  }
  const followUp = row.followUp
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    displayName: row.isAnonymous ? '匿名用户' : resolveUserNickname(row.user),
    createdAt: row.createdAt.toISOString(),
    editedAt: iso(row.editedAt),
    contentVersion: row.contentVersion,
    isAnonymous: row.isAnonymous,
    tagCodes: row.tagCodes,
    offerLabel: offerLabel(row, offers),
    daysAfterDelivery: daysAfterDelivery(row.createdAt),
    refunded: isRefunded(row.order),
    helpfulCount: row.helpfulCount,
    helpfulByMe,
    followUp: followUp?.status === 'visible' ? {
      text: followUp.text,
      createdAt: followUp.createdAt.toISOString(),
      contentVersion: followUp.contentVersion,
      daysAfterDelivery: daysAfterDelivery(followUp.createdAt),
    } : null,
    merchantReply: publicReply(row.merchantReply),
  }
}
