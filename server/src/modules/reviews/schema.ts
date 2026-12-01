import {
  ReviewModerationActionKind, ReviewModerationReason, ReviewReportReason, ReviewReportStatus, ReviewTagCode,
  ReviewTarget,
} from '@prisma/client'
import { z } from 'zod'
import { hasReviewControlCharacters, normalizeReviewText, replyStatuses, sentiments } from '../../lib/reviews/content.js'

const textField = (max: number, min = 1) => z.string().transform(normalizeReviewText)
  .refine(value => !hasReviewControlCharacters(value), '不能包含控制字符')
  .transform(value => value.trim())
  .refine(value => {
    const length = [...value].length
    return length >= min && length <= max
  }, `文本长度应为 ${min} 至 ${max} 字`)
const bodyId = z.number().int().min(1).max(2147483647)
const queryId = z.coerce.number().int().min(1).max(2147483647)
export const reviewIdParamsSchema = z.object({ id: queryId })
const queryRating = z.coerce.number().int().min(1).max(5)
const flag = z.enum(['true', 'false']).transform(value => value === 'true')
const page = (defaultSize: number, max = 100) => ({
  page: queryId.default(1),
  pageSize: z.coerce.number().int().min(1).max(max).default(defaultSize),
})

export const reviewBodySchema = z.object({
  rating: z.number().int('评分必须是整数').min(1, '评分最低 1 星').max(5, '评分最高 5 星'),
  comment: textField(500, 0).optional(),
  isAnonymous: z.boolean().optional(),
  tagCodes: z.array(z.nativeEnum(ReviewTagCode)).transform(tags => [...new Set(tags)])
    .refine(tags => tags.length <= 3, '最多选择 3 个标签').optional(),
}).strict()

export const reviewTextBodySchema = z.object({ text: textField(500) }).strict()
export const helpfulBodySchema = z.object({}).strict().optional()

export const productReviewsQuerySchema = z.object({
  ...page(10, 50),
  rating: queryRating.optional(),
  sentiment: z.enum(sentiments).optional(),
  hasComment: flag.optional(),
  hasFollowUp: flag.optional(),
  hasReply: flag.optional(),
  offerId: queryId.optional(),
  sort: z.enum(['newest', 'rating_desc', 'rating_asc', 'helpful']).default('newest'),
}).refine(query => query.rating === undefined || query.sentiment === undefined, {
  path: ['sentiment'], message: '星级与评价倾向只能选择一项',
})

export const merchantReviewsQuerySchema = z.object({
  ...page(20),
  reviewId: queryId.optional(),
  productId: queryId.optional(),
  rating: queryRating.optional(),
  replyStatus: z.enum(replyStatuses).optional(),
  hasFollowUp: flag.optional(),
  q: z.string().trim().max(100).optional(),
})

export const adminReviewsQuerySchema = z.object({
  ...page(20),
  status: z.enum(['visible', 'removed']).optional(),
  rating: queryRating.optional(),
  productId: queryId.optional(),
  merchantId: queryId.optional(),
  reportedOnly: flag.optional(),
  replyStatus: z.enum(replyStatuses).optional(),
  q: z.string().trim().max(100).optional(),
})

export const adminReviewReportsQuerySchema = z.object({
  ...page(20),
  status: z.nativeEnum(ReviewReportStatus).optional(),
  target: z.nativeEnum(ReviewTarget).optional(),
})

export const reportBodySchema = z.object({
  target: z.nativeEnum(ReviewTarget),
  contentVersion: bodyId,
  reasonCode: z.nativeEnum(ReviewReportReason),
  note: textField(200).optional(),
}).strict()

export const moderateReviewBodySchema = z.object({
  target: z.nativeEnum(ReviewTarget),
  action: z.nativeEnum(ReviewModerationActionKind),
  reasonCode: z.nativeEnum(ReviewModerationReason),
  note: textField(200).optional(),
  expectedVersion: bodyId,
  reportIds: z.array(bodyId).optional(),
}).strict()

export const resolveReviewReportsBodySchema = z.object({
  ids: z.array(bodyId).nonempty(),
  target: z.nativeEnum(ReviewTarget),
  targetContentVersion: bodyId,
  decision: z.enum(['dismissed', 'actioned']),
  reasonCode: z.nativeEnum(ReviewModerationReason),
  moderationActionId: bodyId.optional(),
}).strict()
