export type ReviewTagCode =
  | 'fast_delivery'
  | 'stable_use'
  | 'as_described'
  | 'responsive_support'
  | 'good_value'
  | 'unstable_experience'
  | 'not_as_described'
  | 'slow_response'

export type ReviewReportReason =
  | 'secret_or_privacy'
  | 'spam'
  | 'abuse'
  | 'false_or_irrelevant'
  | 'other'

export type ReviewModerationReason =
  | 'secret_or_privacy'
  | 'spam_or_ad'
  | 'abusive_or_harassment'
  | 'false_or_irrelevant'
  | 'policy_violation'
  | 'mistake_or_appeal'
  | 'legacy_unspecified'

export type ReviewTarget = 'review' | 'follow_up' | 'merchant_reply'
export type ReviewContentStatus = 'visible' | 'removed'
export type OrderReviewStatus = 'none' | ReviewContentStatus
export type ReviewReportStatus = 'pending' | 'dismissed' | 'actioned'
export type ReviewModerationActionKind = 'hide' | 'restore'
export type ReviewSentiment = 'positive' | 'neutral' | 'negative'
export type ReviewReplyStatus = 'unreplied' | 'replied' | 'removed'
export type ProductReviewSort = 'newest' | 'rating_desc' | 'rating_asc' | 'helpful'

export interface ReviewTagMeta {
  code: ReviewTagCode
  label: string
  polarity: 'positive' | 'negative'
}

export const REVIEW_TAGS: readonly ReviewTagMeta[] = [
  { code: 'fast_delivery', label: '交付及时', polarity: 'positive' },
  { code: 'stable_use', label: '使用稳定', polarity: 'positive' },
  { code: 'as_described', label: '描述相符', polarity: 'positive' },
  { code: 'responsive_support', label: '响应及时', polarity: 'positive' },
  { code: 'good_value', label: '性价比高', polarity: 'positive' },
  { code: 'unstable_experience', label: '稳定性欠佳', polarity: 'negative' },
  { code: 'not_as_described', label: '描述不符', polarity: 'negative' },
  { code: 'slow_response', label: '响应偏慢', polarity: 'negative' },
] as const

export const REVIEW_TAG_MAP: Readonly<Record<ReviewTagCode, ReviewTagMeta>> = Object.fromEntries(
  REVIEW_TAGS.map((item) => [item.code, item]),
) as Record<ReviewTagCode, ReviewTagMeta>

export const MAX_REVIEW_TAGS = 3
export const MAX_REVIEW_TEXT_LENGTH = 500
export const MAX_REVIEW_NOTE_LENGTH = 200

export function normalizeReviewDraftText(value: string): string {
  return value.includes('\r') ? value.replace(/\r\n?/g, '\n') : value
}

export function countReviewCodePoints(value: string): number {
  return [...normalizeReviewDraftText(value)].length
}

/** Clamps input to at most `maxCodePoints` Unicode code points without splitting surrogate pairs. */
export function clampReviewCodePoints(value: string, maxCodePoints: number): string {
  const normalized = normalizeReviewDraftText(value)
  const chars = [...normalized]
  if (chars.length <= maxCodePoints) return normalized
  return chars.slice(0, maxCodePoints).join('')
}

export const REVIEW_RATING_LABELS: Readonly<Record<number, string>> = {
  1: '很不满意',
  2: '不太满意',
  3: '一般',
  4: '比较满意',
  5: '非常满意',
}

export const REVIEW_TARGET_LABELS: Readonly<Record<ReviewTarget, string>> = {
  review: '主评价',
  follow_up: '买家追评',
  merchant_reply: '商家回复',
}

export const REVIEW_REPORT_REASONS: ReadonlyArray<{ code: ReviewReportReason; label: string; hint: string; urgent?: boolean }> = [
  { code: 'secret_or_privacy', label: '泄露卡密或隐私信息', hint: '包含卡密、密码、订阅链接或个人隐私，将优先处理', urgent: true },
  { code: 'spam', label: '广告或垃圾灌水', hint: '推广链接、重复刷屏或无意义内容' },
  { code: 'abuse', label: '辱骂或人身攻击', hint: '恶意攻击、侮辱或骚扰言论' },
  { code: 'false_or_irrelevant', label: '虚假或与商品无关', hint: '明显不实描述或与当前商品无关' },
  { code: 'other', label: '其他违规内容', hint: '其他违反平台社区规范的情况' },
]

export const REVIEW_REPORT_REASON_LABELS: Readonly<Record<ReviewReportReason, string>> = Object.fromEntries(
  REVIEW_REPORT_REASONS.map((item) => [item.code, item.label]),
) as Record<ReviewReportReason, string>

export const REVIEW_MODERATION_REASON_LABELS: Readonly<Record<ReviewModerationReason, string>> = {
  secret_or_privacy: '泄露卡密或隐私信息',
  spam_or_ad: '广告或垃圾灌水',
  abusive_or_harassment: '辱骂或人身攻击',
  false_or_irrelevant: '虚假或无关内容',
  policy_violation: '违反平台规范',
  mistake_or_appeal: '误判恢复 / 申诉通过',
  legacy_unspecified: '历史未记录',
}

export const HIDE_MODERATION_REASONS: readonly ReviewModerationReason[] = [
  'secret_or_privacy',
  'spam_or_ad',
  'abusive_or_harassment',
  'false_or_irrelevant',
  'policy_violation',
]

export const RESTORE_MODERATION_REASONS: readonly ReviewModerationReason[] = [
  'mistake_or_appeal',
  'policy_violation',
]

export const DISMISS_REPORT_REASONS: readonly ReviewModerationReason[] = [
  'false_or_irrelevant',
  'policy_violation',
  'mistake_or_appeal',
]

export interface Reputation {
  ratingCount: number
  ratingAvg: number
  positiveRate: number | null
}

export interface ProductReviewSummary extends Reputation {
  starCounts: { '1': number; '2': number; '3': number; '4': number; '5': number }
  withCommentCount: number
  withFollowUpCount: number
  withReplyCount: number
}

export interface OrderReviewSummary {
  rating: number
  hasFollowUp: boolean
  hasMerchantReply: boolean
  canEdit: boolean
  canFollowUp: boolean
}

export interface PublicFollowUp {
  text: string
  createdAt: string
  contentVersion: number
  daysAfterDelivery: number | null
}

export interface PublicReply {
  text: string
  createdAt: string
  editedAt: string | null
  contentVersion: number
}

export interface ManagedContent {
  text: string | null
  status: ReviewContentStatus
  createdAt: string
  contentVersion: number
  version: number
  moderationReasonCode: ReviewModerationReason | null
}

export interface ManagedReply extends ManagedContent {
  editedAt: string | null
  editableUntil: string
  canEdit: boolean
}

export interface BuyerReview {
  id?: number
  orderId?: number
  userId?: number
  productId?: number
  rating: number
  comment: string | null
  status: ReviewContentStatus | string
  createdAt: string
  updatedAt?: string
  editableUntil: string
  editedAt: string | null
  followUpUntil?: string
  isAnonymous?: boolean
  tagCodes?: ReviewTagCode[]
  contentVersion?: number
  canEdit?: boolean
  canFollowUp?: boolean
  refunded?: boolean
  followUp?: ManagedContent | null
  merchantReply?: PublicReply | null
  moderationReasonCode?: ReviewModerationReason | null
}

export function formatPositiveRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  return `${Math.round(rate * 100)}%`
}

export function formatDaysAfterDelivery(days: number | null | undefined): string | null {
  if (days == null || !Number.isFinite(days) || days < 0) return null
  if (days === 0) return '交付当日'
  return `交付后 ${days} 天`
}

export function moderationReasonLabel(code: ReviewModerationReason | null | undefined): string {
  if (!code) return '平台治理处理'
  return REVIEW_MODERATION_REASON_LABELS[code] ?? '平台治理处理'
}

export function getReviewErrorMessage(err: unknown, fallback = '操作失败'): string {
  const response = (err as { response?: { data?: { error?: { code?: string; message?: string } } } })?.response
  const code = response?.data?.error?.code
  const message = response?.data?.error?.message
  switch (code) {
    case 'REVIEW_SENSITIVE_CONTENT':
      return '内容疑似包含卡密、密码、密钥或订阅链接等敏感信息，请删除后再提交'
    case 'REVIEW_ANONYMITY_LOCKED':
      return '匿名评价不可取消匿名状态'
    case 'REVIEW_FOLLOW_UP_EXISTS':
      return '该订单已发布过追评'
    case 'REVIEW_FOLLOW_UP_EXPIRED':
      return '追评窗口（首评后 90 天）已结束'
    case 'REVIEW_REPLY_EXISTS':
      return '该评价已有商家回复'
    case 'REVIEW_REPLY_EDIT_UNAVAILABLE':
      return '回复不可再编辑（已修改过、已超过 7 天或已被平台处理）'
    case 'STATE_CONFLICT':
      return message || '内容状态已变化，请刷新页面后重试'
    case 'EMAIL_VERIFICATION_REQUIRED':
      return message || '请先完成邮箱验证后再操作'
    case 'RATE_LIMITED':
      return message || '操作过于频繁，请稍后再试'
    case 'ABUSE_PROTECTION_UNAVAILABLE':
      return '风控校验服务暂不可用，请稍后重试'
    default:
      return message || fallback
  }
}
