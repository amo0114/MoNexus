import { Prisma, type ReviewModerationActionKind, type ReviewModerationReason, type ReviewTarget } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { badRequest, notFound } from '../../lib/httpError.js'
import { rejectSensitiveReviewText } from '../../lib/reviews/content.js'
import { contentStatus, isRefunded, reviewOrderEligibilityInclude } from '../../lib/reviews/eligibility.js'
import { managedContent, managedReply, reviewContentInclude } from '../../lib/reviews/projections.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import type { adminReviewsQuerySchema, adminReviewReportsQuerySchema, moderateReviewBodySchema, resolveReviewReportsBodySchema } from './schema.js'
import { invalidateReviewRating, lockProduct, lockReview, recentReviews, refreshProductRating, replyStatusWhere, stateConflict } from './shared.js'
import { lockContentTarget } from './target.js'

type ReviewFilter = z.infer<typeof adminReviewsQuerySchema>
type ReportFilter = z.infer<typeof adminReviewReportsQuerySchema>
type ModerationInput = z.infer<typeof moderateReviewBodySchema>
type ResolveInput = z.infer<typeof resolveReviewReportsBodySchema>

export async function listReviewsForAdmin(query: ReviewFilter) {
  return prisma.$transaction(async tx => {
    const now = new Date()
    const where: Prisma.ReviewWhereInput = {
      status: query.status,
      rating: query.rating,
      productId: query.productId,
    }
    if (query.merchantId !== undefined) where.order = { merchantId: query.merchantId }
    if (query.reportedOnly) where.reports = { some: { status: 'pending' } }
    if (query.replyStatus) Object.assign(where, replyStatusWhere(query.replyStatus))
    if (query.q) {
      const text = { contains: query.q, mode: 'insensitive' as const }
      const id = /^\d+$/.test(query.q) ? Number(query.q) : 0
      where.OR = [
        { comment: text }, { user: { email: text } }, { product: { name: text } },
        { order: { orderNo: text } },
        ...(id > 0 && id <= 2147483647 ? [{ id }, { orderId: id }] : []),
      ]
    }
    const total = await tx.review.count({ where })
    const rows = await tx.review.findMany({
      where,
      include: {
        ...reviewContentInclude,
        product: { select: { name: true } },
        user: { select: { id: true, email: true } },
        order: { select: { status: true, merchantId: true, afterSalesCases: reviewOrderEligibilityInclude.afterSalesCases } },
      },
      orderBy: recentReviews,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    })
    const groups = await tx.reviewReport.groupBy({
      by: ['reviewId'],
      where: { reviewId: { in: rows.map(row => row.id) }, status: 'pending' },
      _count: { _all: true },
    })
    const pending = new Map(groups.map(row => [row.reviewId, row._count._all]))
    const items = rows.map(row => ({
      id: row.id,
      orderId: row.orderId,
      productId: row.productId,
      productName: row.product.name,
      merchantId: row.order.merchantId,
      user: { id: row.user.id, email: row.user.email },
      rating: row.rating,
      comment: row.comment,
      status: contentStatus(row.status),
      createdAt: row.createdAt.toISOString(),
      editedAt: row.editedAt?.toISOString() ?? null,
      isAnonymous: row.isAnonymous,
      tagCodes: row.tagCodes,
      contentVersion: row.contentVersion,
      version: row.version,
      moderationReasonCode: row.moderationReasonCode,
      moderatedAt: row.moderatedAt?.toISOString() ?? null,
      refunded: isRefunded(row.order),
      helpfulCount: row.helpfulCount,
      followUp: row.followUp ? managedContent(row.followUp, true) : null,
      merchantReply: row.merchantReply ? managedReply(row.merchantReply, now, false, true) : null,
      pendingReportCount: pending.get(row.id) ?? 0,
    }))
    return { items, total, page: query.page, pageSize: query.pageSize }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

export async function listReviewReports(reviewId: number, query: ReportFilter) {
  return prisma.$transaction(async tx => {
    const review = await tx.review.findUnique({
      where: { id: reviewId },
      select: { contentVersion: true, followUp: { select: { contentVersion: true } }, merchantReply: { select: { contentVersion: true } } },
    })
    if (!review) throw notFound('评价不存在')
    const where = { reviewId, status: query.status, target: query.target }
    const total = await tx.reviewReport.count({ where })
    const ids = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM "ReviewReport" WHERE "reviewId" = ${reviewId}
        ${query.status ? Prisma.sql`AND status = ${query.status}::"ReviewReportStatus"` : Prisma.empty}
        ${query.target ? Prisma.sql`AND target = ${query.target}::"ReviewTarget"` : Prisma.empty}
      ORDER BY (status = 'pending') DESC, ("reasonCode" = 'secret_or_privacy') DESC, "createdAt" DESC, id DESC
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
    `
    const rows = await tx.reviewReport.findMany({ where: { id: { in: ids.map(row => row.id) } } })
    const byId = new Map(rows.map(row => [row.id, row]))
    const versions = { review: review.contentVersion, follow_up: review.followUp?.contentVersion, merchant_reply: review.merchantReply?.contentVersion }
    const items = ids.map(({ id }) => {
      const row = byId.get(id)!
      const currentContentVersion = versions[row.target] ?? row.targetContentVersion
      return {
        id: row.id,
        reviewId: row.reviewId,
        target: row.target,
        targetContentVersion: row.targetContentVersion,
        currentContentVersion,
        contentChanged: currentContentVersion !== row.targetContentVersion,
        reasonCode: row.reasonCode,
        note: row.note,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        resolvedByUserId: row.resolvedByUserId,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        resolutionReasonCode: row.resolutionReasonCode,
        moderationActionId: row.moderationActionId,
      }
    })
    const pairMap = new Map<string, { target: ReviewTarget; version: number }>()
    for (const item of items) {
      pairMap.set(`${item.target}:${item.targetContentVersion}`, {
        target: item.target,
        version: item.targetContentVersion,
      })
    }
    const pairs = [...pairMap.values()]
    const actionRows = pairs.length === 0
      ? []
      : await tx.$queryRaw<Array<{
          id: number
          target: ReviewTarget
          targetContentVersion: number
          action: ReviewModerationActionKind
          reasonCode: ReviewModerationReason
          actorUserId: number
          createdAt: Date
        }>>`
          SELECT id, target, "targetContentVersion", action, "reasonCode", "actorUserId", "createdAt"
          FROM (
            SELECT
              id, target, "targetContentVersion", action, "reasonCode", "actorUserId", "createdAt",
              ROW_NUMBER() OVER (PARTITION BY target, "targetContentVersion" ORDER BY "createdAt" DESC, id DESC) AS rn
            FROM "ReviewModerationAction"
            WHERE "reviewId" = ${reviewId}
              AND action = 'hide'::"ReviewModerationActionKind"
              AND (${Prisma.join(
                pairs.map(pair => Prisma.sql`(target = ${pair.target}::"ReviewTarget" AND "targetContentVersion" = ${pair.version})`),
                ' OR ',
              )})
          ) ranked
          WHERE rn <= 20
          ORDER BY "createdAt" DESC, id DESC
        `
    const moderationActions = actionRows.map(row => ({
      id: row.id,
      target: row.target,
      targetContentVersion: row.targetContentVersion,
      action: row.action,
      reasonCode: row.reasonCode,
      actorUserId: row.actorUserId,
      createdAt: row.createdAt.toISOString(),
    }))
    return { items, total, page: query.page, pageSize: query.pageSize, moderationActions }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

async function lockPendingReports(
  tx: Prisma.TransactionClient, ids: number[], reviewId: number, target: ReviewTarget, targetContentVersion: number,
) {
  if (ids.length === 0) return []
  const rows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM "ReviewReport"
    WHERE id IN (${Prisma.join(ids)}) AND "reviewId" = ${reviewId}
      AND target = ${target}::"ReviewTarget" AND "targetContentVersion" = ${targetContentVersion}
      AND status = 'pending'
    ORDER BY id ASC FOR UPDATE
  `
  if (rows.length !== ids.length) throw stateConflict()
  return rows.map(row => row.id)
}

async function resolveReports(
  tx: Prisma.TransactionClient, ids: number[], actorUserId: number, now: Date, status: 'dismissed' | 'actioned',
  reason: ReviewModerationReason, actionId: number | null,
) {
  if (ids.length === 0) return
  await tx.reviewReport.updateMany({
    where: { id: { in: ids } },
    data: {
      status, resolvedAt: now, resolvedByUserId: actorUserId, resolutionReasonCode: reason, moderationActionId: actionId,
    },
  })
}

export async function resolveReviewReports(actorUserId: number, reviewId: number, input: ResolveInput) {
  return prisma.$transaction(async tx => {
    await lockReview(tx, reviewId)
    const content = await lockContentTarget(tx, reviewId, input.target)
    if (!content) throw stateConflict()
    const resolvedIds = await lockPendingReports(tx, input.ids, reviewId, input.target, input.targetContentVersion)
    if ((input.decision === 'actioned') !== (input.moderationActionId !== undefined)) throw stateConflict()
    if (input.moderationActionId !== undefined) {
      const action = await tx.reviewModerationAction.findFirst({
        where: {
          id: input.moderationActionId,
          reviewId,
          target: input.target,
          targetContentVersion: input.targetContentVersion,
          action: 'hide',
        },
        select: { id: true },
      })
      if (!action) throw stateConflict()
    }
    await resolveReports(tx, resolvedIds, actorUserId, new Date(), input.decision, input.reasonCode, input.moderationActionId ?? null)
    await tx.adminLog.create({
      data: {
        adminUserId: actorUserId,
        action: input.decision === 'actioned' ? '关联评价举报处置' : '驳回评价举报',
        targetType: 'review',
        targetId: reviewId,
        detail: JSON.stringify({
          target: input.target, targetContentVersion: input.targetContentVersion,
          reasonCode: input.reasonCode, moderationActionId: input.moderationActionId ?? null, reportIds: resolvedIds,
        }),
      },
    })
    return { resolvedIds }
  })
}

const moderationEvents = {
  review: { hide: 'review.hidden_buyer', restore: 'review.restored_buyer' },
  follow_up: { hide: 'review.followup_hidden_buyer', restore: 'review.followup_restored_buyer' },
  merchant_reply: { hide: 'review.reply_hidden_merchant', restore: 'review.reply_restored_merchant' },
} as const

async function applyModeration(actorUserId: number, reviewId: number, input: Omit<ModerationInput, 'expectedVersion'> & {
  expectedVersion?: number
}, legacy = false) {
  rejectSensitiveReviewText('note', input.note)
  const { target, action, reasonCode } = input
  const result = await prisma.$transaction(async tx => {
    if (target === 'review') {
      const found = await tx.review.findUnique({ where: { id: reviewId }, select: { productId: true } })
      if (!found) throw notFound('评价不存在')
      await lockProduct(tx, found.productId)
    }
    await lockReview(tx, reviewId)
    const review = await tx.review.findUniqueOrThrow({
      where: { id: reviewId },
      select: { productId: true, order: { select: { userId: true, merchant: { select: { userId: true } } } } },
    })
    const content = await lockContentTarget(tx, reviewId, target)
    if (!content) throw notFound('评价内容不存在')
    const status = action === 'hide' ? 'removed' : 'visible'
    if (legacy && content.status === 'removed') throw badRequest('评价已被移除')
    if (content.status === status || (input.expectedVersion !== undefined && content.version !== input.expectedVersion)) {
      throw stateConflict()
    }
    if (action !== 'hide' && (input.reportIds?.length ?? 0) > 0) {
      throw stateConflict()
    }

    const resolvedIds = await lockPendingReports(tx, input.reportIds ?? [], reviewId, target, content.contentVersion)
    const now = new Date()
    const version = content.version + 1
    const data = { status, version, moderationReasonCode: action === 'hide' ? reasonCode : null, moderatedAt: action === 'hide' ? now : null }
    if (target === 'review') {
      await tx.review.update({ where: { id: reviewId }, data })
      await refreshProductRating(tx, review.productId)
    } else if (target === 'follow_up') {
      await tx.reviewFollowUp.update({ where: { reviewId }, data })
    } else {
      await tx.reviewMerchantReply.update({ where: { reviewId }, data })
    }

    const log = await tx.reviewModerationAction.create({
      data: {
        reviewId, target, targetContentVersion: content.contentVersion, fromVersion: content.version, toVersion: version,
        action, reasonCode, note: input.note, actorUserId, createdAt: now,
      },
    })
    await resolveReports(tx, resolvedIds, actorUserId, now, 'actioned', reasonCode, log.id)
    await tx.adminLog.create({
      data: {
        adminUserId: actorUserId,
        action: legacy ? '移除评价' : action === 'hide' ? '隐藏评价内容' : '恢复评价内容',
        targetType: 'review',
        targetId: reviewId,
        detail: JSON.stringify({
          actionId: log.id, target, targetContentVersion: content.contentVersion,
          fromVersion: content.version, toVersion: version, action, reasonCode, reportIds: resolvedIds,
        }),
      },
    })
    const recipientUserId = target === 'merchant_reply' ? review.order.merchant?.userId : review.order.userId
    if (recipientUserId) {
      await NotificationDispatcher.emit({
        type: moderationEvents[target][action], reviewId, recipientUserId, actionId: log.id,
      }, tx)
    }
    return { productId: review.productId, response: {
      actionId: log.id, target, status, contentVersion: content.contentVersion, version, resolvedIds,
    } }
  })
  if (target === 'review') await invalidateReviewRating(result.productId)
  return result.response
}

export function moderateReview(actorUserId: number, reviewId: number, input: ModerationInput) {
  return applyModeration(actorUserId, reviewId, input)
}

export async function removeReviewByAdmin(actorUserId: number, reviewId: number) {
  await applyModeration(actorUserId, reviewId, { target: 'review', action: 'hide', reasonCode: 'legacy_unspecified' }, true)
  return { id: reviewId, status: 'removed' as const }
}
