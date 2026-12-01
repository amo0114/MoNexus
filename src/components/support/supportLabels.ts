import type { RequesterRole, TicketStatus } from '../../types/support'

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
  open: 'bg-[var(--color-primary-tint)] text-[var(--color-primary)]',
  waiting_requester: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  resolved: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]',
  closed: 'bg-[var(--color-image-placeholder)] text-[var(--color-text-muted)]',
}

export const categoryLabel = (code: string) => CATEGORY_LABELS[code] ?? '其他'

export function formatTime(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
