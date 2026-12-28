import type { PreSalesStatus, ReceptionStatus, RequesterRole, TicketStatus } from '../../types/support'
import { formatDateTime } from '../../utils/datetime'

export const CATEGORY_LABELS: Record<string, string> = {
  account: '账号与登录',
  recharge: '充值与支付',
  points: '积分',
  order: '订单问题',
  settlement: '结算',
  catalog: '商品与类目',
  fulfillment: '开通与对接',
  merchant_account: '入驻与店铺状态',
  ban_appeal: '封禁申诉',
  delivery: '交付问题',
  usage: '使用问题',
  after_sales: '售后协商',
  other: '其他',
}

/** Mirrors the server's closed vocabulary per requester role. */
export const CATEGORIES_BY_ROLE: Record<RequesterRole, string[]> = {
  user: ['account', 'recharge', 'points', 'order', 'other'],
  merchant: ['settlement', 'catalog', 'fulfillment', 'merchant_account', 'order', 'other'],
}

/** Order conversations with the merchant (channel C). */
export const CONVERSATION_CATEGORIES = ['delivery', 'usage', 'after_sales', 'other']

export const STATUS_LABELS: Record<TicketStatus, string> = {
  open: '等待平台处理',
  waiting_requester: '等待你回复',
  resolved: '已解决',
  closed: '已关闭',
}

/** Admin-facing wording: the same status seen from the platform side. */
export const ADMIN_STATUS_LABELS: Record<TicketStatus, string> = {
  open: '待处理',
  waiting_requester: '等待用户',
  resolved: '已解决',
  closed: '已关闭',
}

export const STATUS_TONE: Record<TicketStatus, string> = {
  open: 'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)]',
  waiting_requester: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  resolved: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]',
  closed: 'bg-[var(--color-image-placeholder)] text-[var(--color-chat-muted)]',
}

export const RECEPTION_STATUS_LABELS: Record<ReceptionStatus, string> = {
  unclaimed: '待接待',
  ai_replied: 'AI 已辅助回复',
  waiting_human: '等待人工客服',
  human_active: '人工客服接待中',
}

export const RECEPTION_STATUS_TONE: Record<ReceptionStatus, string> = {
  unclaimed: 'bg-[var(--color-image-placeholder)] text-[var(--color-chat-muted)]',
  ai_replied: 'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)]',
  waiting_human: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  human_active: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]',
}

export const PRE_SALES_STATUS_LABELS: Record<PreSalesStatus, string> = {
  open: '咨询中',
  grace: '服务收尾期',
  closed: '已关闭',
}

export const PRE_SALES_STATUS_TONE: Record<PreSalesStatus, string> = {
  open: 'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)]',
  grace: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  closed: 'bg-[var(--color-image-placeholder)] text-[var(--color-chat-muted)]',
}

export const categoryLabel = (code: string) => CATEGORY_LABELS[code] ?? '其他'

export function formatTime(iso: string | null | undefined) {
  if (!iso) return ''
  return formatDateTime(iso)
}
