import api from './client'
import type {
  BuyerReview,
  ManagedContent,
  ManagedReply,
  ProductReviewSort,
  ProductReviewSummary,
  PublicFollowUp,
  PublicReply,
  Reputation,
  ReviewContentStatus,
  ReviewModerationActionKind,
  ReviewModerationReason,
  ReviewReplyStatus,
  ReviewReportReason,
  ReviewReportStatus,
  ReviewSentiment,
  ReviewTagCode,
  ReviewTarget,
} from '../domain/reviews'

export type { BuyerReview as OwnReview }

export interface ReviewItem {
  id: number
  rating: number
  comment: string | null
  displayName: string
  editedAt: string | null
  createdAt: string
  contentVersion?: number
  isAnonymous?: boolean
  tagCodes?: ReviewTagCode[]
  offerLabel?: string | null
  daysAfterDelivery?: number | null
  refunded?: boolean
  helpfulCount?: number
  helpfulByMe?: boolean
  followUp?: PublicFollowUp | null
  merchantReply?: PublicReply | null
}

export interface ReviewPage {
  items: ReviewItem[]
  total: number
  page: number
  pageSize: number
  summary?: ProductReviewSummary
}

export interface ProductReviewsQuery {
  page?: number
  pageSize?: number
  rating?: number
  sentiment?: ReviewSentiment
  hasComment?: boolean
  hasFollowUp?: boolean
  hasReply?: boolean
  offerId?: number
  sort?: ProductReviewSort
}

export interface ReviewWritePayload {
  rating: number
  comment?: string
  isAnonymous?: boolean
  tagCodes?: ReviewTagCode[]
}

export interface HelpfulVoteResult {
  helpfulByMe: boolean
  helpfulCount: number
}

export interface ReviewReportResult {
  id: number
  status: ReviewReportStatus
  duplicate: boolean
}

export interface MerchantReviewItem {
  id: number
  productId: number
  productName: string
  rating: 1 | 2 | 3 | 4 | 5
  comment: string | null
  displayName: string
  createdAt: string
  editedAt: string | null
  contentVersion: number
  isAnonymous: boolean
  tagCodes: ReviewTagCode[]
  offerLabel: string | null
  daysAfterDelivery: number | null
  refunded: boolean
  helpfulCount: number
  helpfulByMe: boolean
  followUp: PublicFollowUp | null
  merchantReply: ManagedReply | null
  canReply: boolean
}

export interface MerchantReviewPage {
  items: MerchantReviewItem[]
  total: number
  page: number
  pageSize: number
}

export interface MerchantReviewSummary extends Reputation {
  pendingReplyCount: number
  lowRatingCount30d: number
}

export interface MerchantReviewsQuery {
  page?: number
  pageSize?: number
  reviewId?: number
  productId?: number
  rating?: number
  replyStatus?: ReviewReplyStatus
  hasFollowUp?: boolean
  q?: string
}

export interface AdminReviewItem {
  id: number
  orderId: number
  productId: number
  productName: string
  merchantId: number | null
  user: { id: number; email: string }
  rating: number
  comment: string | null
  status: ReviewContentStatus
  createdAt: string
  editedAt: string | null
  isAnonymous: boolean
  tagCodes: ReviewTagCode[]
  contentVersion: number
  version: number
  moderationReasonCode: ReviewModerationReason | null
  moderatedAt: string | null
  refunded: boolean
  helpfulCount: number
  followUp: ManagedContent | null
  merchantReply: ManagedReply | null
  pendingReportCount: number
}

export interface AdminReviewPage {
  items: AdminReviewItem[]
  total: number
  page: number
  pageSize: number
}

export interface AdminReviewsQuery {
  page?: number
  pageSize?: number
  status?: ReviewContentStatus
  rating?: number
  productId?: number
  merchantId?: number
  reportedOnly?: boolean
  replyStatus?: ReviewReplyStatus
  q?: string
}

export interface AdminReviewReportItem {
  id: number
  reviewId: number
  target: ReviewTarget
  targetContentVersion: number
  currentContentVersion: number
  contentChanged: boolean
  reasonCode: ReviewReportReason
  note: string | null
  status: ReviewReportStatus
  createdAt: string
  resolvedByUserId: number | null
  resolvedAt: string | null
  resolutionReasonCode: ReviewModerationReason | null
  moderationActionId: number | null
}

export interface AdminReviewModerationActionItem {
  id: number
  target: ReviewTarget
  targetContentVersion: number
  action: ReviewModerationActionKind
  reasonCode: ReviewModerationReason
  actorUserId: number
  createdAt: string
}

export interface AdminReviewReportsPage {
  items: AdminReviewReportItem[]
  total: number
  page: number
  pageSize: number
  moderationActions?: AdminReviewModerationActionItem[]
}

export interface ModerationResult {
  actionId: number
  target: ReviewTarget
  status: ReviewContentStatus
  contentVersion: number
  version: number
  resolvedIds: number[]
}

export async function getProductReviews(
  productId: number,
  pageOrQuery: number | ProductReviewsQuery = 1,
): Promise<ReviewPage> {
  const query: ProductReviewsQuery = typeof pageOrQuery === 'number' ? { page: pageOrQuery } : pageOrQuery
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
  }
  if (query.pageSize != null) params.pageSize = query.pageSize
  if (query.rating != null) params.rating = query.rating
  else if (query.sentiment) params.sentiment = query.sentiment
  if (query.hasComment !== undefined) params.hasComment = String(query.hasComment)
  if (query.hasFollowUp !== undefined) params.hasFollowUp = String(query.hasFollowUp)
  if (query.hasReply !== undefined) params.hasReply = String(query.hasReply)
  if (query.offerId != null) params.offerId = query.offerId
  if (query.sort && query.sort !== 'newest') params.sort = query.sort
  const { data } = await api.get<ReviewPage>(`/products/${productId}/reviews`, { params })
  return data
}

export async function createOrderReview(orderId: number, body: ReviewWritePayload): Promise<BuyerReview> {
  const { data } = await api.post<BuyerReview>(`/orders/${orderId}/review`, body)
  return data
}

export async function updateOrderReview(orderId: number, body: ReviewWritePayload): Promise<BuyerReview> {
  const { data } = await api.put<BuyerReview>(`/orders/${orderId}/review`, body)
  return data
}

export async function createOrderReviewFollowUp(orderId: number, text: string): Promise<BuyerReview> {
  const { data } = await api.post<BuyerReview>(`/orders/${orderId}/review/follow-up`, { text })
  return data
}

export async function getOwnReviewOrder(reviewId: number): Promise<{ orderId: number }> {
  const { data } = await api.get<{ orderId: number }>(`/reviews/${reviewId}/own-order`)
  return data
}

export async function markReviewHelpful(reviewId: number): Promise<HelpfulVoteResult> {
  const { data } = await api.put<HelpfulVoteResult>(`/reviews/${reviewId}/helpful`, {})
  return data
}

export async function unmarkReviewHelpful(reviewId: number): Promise<HelpfulVoteResult> {
  const { data } = await api.delete<HelpfulVoteResult>(`/reviews/${reviewId}/helpful`)
  return data
}

export async function reportReview(
  reviewId: number,
  body: { target: ReviewTarget; contentVersion: number; reasonCode: ReviewReportReason; note?: string },
): Promise<ReviewReportResult> {
  const res = await api.post<{ id: number; status: ReviewReportStatus }>(`/reviews/${reviewId}/reports`, body)
  return { ...res.data, duplicate: res.status === 200 }
}

export async function getMerchantReviews(query: MerchantReviewsQuery = {}): Promise<MerchantReviewPage> {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 20,
  }
  if (query.reviewId != null) params.reviewId = query.reviewId
  if (query.productId != null) params.productId = query.productId
  if (query.rating != null) params.rating = query.rating
  if (query.replyStatus) params.replyStatus = query.replyStatus
  if (query.hasFollowUp !== undefined) params.hasFollowUp = String(query.hasFollowUp)
  if (query.q?.trim()) params.q = query.q.trim()
  const { data } = await api.get<MerchantReviewPage>('/merchant/reviews', { params })
  return data
}

export async function getMerchantReviewSummary(): Promise<MerchantReviewSummary> {
  const { data } = await api.get<MerchantReviewSummary>('/merchant/reviews/summary')
  return data
}

export async function createMerchantReviewReply(reviewId: number, text: string): Promise<ManagedReply> {
  const { data } = await api.post<ManagedReply>(`/merchant/reviews/${reviewId}/reply`, { text })
  return data
}

export async function updateMerchantReviewReply(reviewId: number, text: string): Promise<ManagedReply> {
  const { data } = await api.put<ManagedReply>(`/merchant/reviews/${reviewId}/reply`, { text })
  return data
}

export async function getAdminReviews(query: AdminReviewsQuery = {}): Promise<AdminReviewPage> {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 20,
  }
  if (query.status) params.status = query.status
  if (query.rating != null) params.rating = query.rating
  if (query.productId != null) params.productId = query.productId
  if (query.merchantId != null) params.merchantId = query.merchantId
  if (query.reportedOnly !== undefined) params.reportedOnly = String(query.reportedOnly)
  if (query.replyStatus) params.replyStatus = query.replyStatus
  if (query.q?.trim()) params.q = query.q.trim()
  const { data } = await api.get<AdminReviewPage>('/admin/reviews', { params })
  return data
}

export async function getAdminReviewReports(
  reviewId: number,
  query: { page?: number; pageSize?: number; status?: ReviewReportStatus; target?: ReviewTarget } = {},
): Promise<AdminReviewReportsPage> {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 20,
  }
  if (query.status) params.status = query.status
  if (query.target) params.target = query.target
  const { data } = await api.get<AdminReviewReportsPage>(`/admin/reviews/${reviewId}/reports`, { params })
  return data
}

export async function moderateAdminReview(
  reviewId: number,
  body: {
    target: ReviewTarget
    action: ReviewModerationActionKind
    reasonCode: ReviewModerationReason
    note?: string
    expectedVersion: number
    reportIds?: number[]
  },
): Promise<ModerationResult> {
  const { data } = await api.post<ModerationResult>(`/admin/reviews/${reviewId}/moderation`, body)
  return data
}

export async function resolveAdminReviewReports(
  reviewId: number,
  body: {
    ids: number[]
    target: ReviewTarget
    targetContentVersion: number
    decision: 'dismissed' | 'actioned'
    reasonCode: ReviewModerationReason
    moderationActionId?: number
  },
): Promise<{ resolvedIds: number[] }> {
  const { data } = await api.post<{ resolvedIds: number[] }>(`/admin/reviews/${reviewId}/reports/resolve`, body)
  return data
}
