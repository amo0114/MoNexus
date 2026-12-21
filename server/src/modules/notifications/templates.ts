/**
 * SPEC-NOTIFY-001 Phase 1 notification templates.
 * Pure-text title/body + relative deeplink only (NTF-12). No HTML/Markdown/images/attachments.
 */

import { BUSINESS_TIME_ZONE } from '../../lib/businessTime.js'

export type NotificationLevel = 'info' | 'success' | 'warning' | 'critical'

export type NotificationTemplate = {
  title: string
  body: string
  payload: Record<string, unknown>
  deeplink: string
  level: NotificationLevel
  category: string
}

export type NotificationRenderContext = {
  orderId: number
  orderNo?: string | null
  productName?: string | null
  offerName?: string | null
  deliveryMode?: string | null
  merchantId?: number | null
  /** instant | manual | faka | auto — selects delivered copy variant */
  deliveryKind?: 'instant' | 'manual' | 'faka' | 'auto' | string
  /** Points the order cost (refund copy states what comes back). */
  points?: number | null
  /** Deadline the recipient must act by (dispute / remedy windows). */
  respondBy?: Date | null
  /** Seller's public remedy note; plain text, truncated. */
  remedyNote?: string | null
  /** Order status the dispute ended in (dispute_resolved copy). */
  resolution?: string | null
}

const SENSITIVE_PAYLOAD_KEYS = new Set([
  'content',
  'deliveryContent',
  'secret',
  'webhookSecret',
  'password',
  'token',
  'cardCode',
  'card_code',
  'inventoryContent',
  'file',
  'image',
  'imageUrl',
  'attachment',
  'html',
  'markdown',
])

// Offers created without an explicit name carry this placeholder; it adds noise to copy.
const DEFAULT_OFFER_NAME = '默认规格'

const deadlineFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BUSINESS_TIME_ZONE,
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

/** Strip control chars; keep as plain text (HTML angle brackets stay as text). */
function plainText(value: unknown, max: number): string {
  const raw = value == null ? '' : String(value)
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim()
  return truncate(cleaned, max)
}

function productLabel(ctx: NotificationRenderContext): string {
  const name = plainText(ctx.productName, 80) || '商品'
  const offer = plainText(ctx.offerName, 40)
  return offer && offer !== DEFAULT_OFFER_NAME ? `${name}（${offer}）` : name
}

function deadlineText(respondBy: Date | null | undefined): string | null {
  if (!respondBy) return null
  const part = Object.fromEntries(deadlineFormat.formatToParts(respondBy).map(p => [p.type, p.value]))
  return `${part.month}月${part.day}日 ${part.hour}:${part.minute}`
}

function pointsText(points: number | null | undefined): string | null {
  return Number.isSafeInteger(points) && points! > 0 ? `${points} 积分` : null
}

function safePayload(ctx: NotificationRenderContext): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    orderId: ctx.orderId,
  }
  if (ctx.orderNo != null) payload.orderNo = plainText(ctx.orderNo, 50)
  if (ctx.productName != null) payload.productName = plainText(ctx.productName, 100)
  if (ctx.offerName != null) payload.offerName = plainText(ctx.offerName, 80)
  if (ctx.deliveryMode != null) payload.deliveryMode = plainText(ctx.deliveryMode, 40)
  if (ctx.merchantId != null) payload.merchantId = ctx.merchantId
  if (ctx.deliveryKind != null) payload.deliveryKind = plainText(ctx.deliveryKind, 20)
  if (pointsText(ctx.points)) payload.points = ctx.points
  if (ctx.respondBy) payload.respondBy = ctx.respondBy.toISOString()

  for (const key of Object.keys(payload)) {
    if (SENSITIVE_PAYLOAD_KEYS.has(key)) {
      delete payload[key]
    }
  }
  return payload
}

function assertRelativeDeeplink(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`Invalid deeplink (must be relative frontend path): ${path}`)
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) || path.toLowerCase().includes('javascript:')) {
    throw new Error(`Invalid deeplink scheme: ${path}`)
  }
  return path
}

function buyerOrderLink(orderId: number): string {
  return assertRelativeDeeplink(`/orders?focus=${orderId}`)
}

function merchantOrderLink(orderId: number): string {
  return assertRelativeDeeplink(`/merchant/orders/${orderId}`)
}

const RESOLUTION_COPY: Record<string, string> = {
  refunded: '结果：订单已退款',
  processing: '结果：订单继续履约',
  delivered: '结果：维持已交付',
  closed: '结果：订单已结单',
}

/**
 * Render a Phase 1 notification template. Unknown eventType throws.
 * Title/body are always plain text; payload never includes delivery secrets.
 * Bodies lead with the product so a list of notifications reads without opening orders.
 */
export function renderNotification(
  eventType: string,
  context: NotificationRenderContext,
): NotificationTemplate {
  const orderId = context.orderId
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('renderNotification requires a positive orderId')
  }

  const label = `「${productLabel(context)}」`
  const payload = safePayload(context)
  const category = 'order'
  const deadline = deadlineText(context.respondBy)
  const points = pointsText(context.points)

  switch (eventType) {
    case 'order.remedy_proposed_buyer': {
      const note = plainText(context.remedyNote, 60)
      return {
        title: '请确认订单补救方案',
        body: `${label}商家提出补救方案${note ? `：${note}` : ''}。请${deadline ? `在 ${deadline} 前` : '在 48 小时内'}回应，逾期视为接受。`,
        payload, deeplink: buyerOrderLink(orderId), level: 'warning', category,
      }
    }
    case 'order.remedy_lapsed_buyer':
      return {
        title: '补救方案回应期限已过',
        body: `${label}的补救方案已按逾期规则接受，订单继续处理；如有异议请联系平台。`,
        payload, deeplink: buyerOrderLink(orderId), level: 'warning', category,
      }
    case 'order.created_merchant':
      return {
        title: '新的待处理订单',
        body: `买家兑换了${label}${points ? `（${points}）` : ''}，请尽快处理`,
        payload,
        deeplink: merchantOrderLink(orderId),
        level: 'info',
        category,
      }

    case 'order.processing_buyer':
      return {
        title: '订单处理中',
        body: `商家已接单，正在处理${label}`,
        payload,
        deeplink: buyerOrderLink(orderId),
        level: 'info',
        category,
      }

    case 'order.delivered_buyer': {
      const kind = context.deliveryKind ?? (
        context.deliveryMode === 'instant_inventory' || context.deliveryMode === 'instant_fixed'
          ? 'instant'
          : 'manual'
      )
      if (kind === 'instant') {
        return {
          title: '订单已交付',
          body: `${label}已交付，可在订单中查看`,
          payload,
          deeplink: buyerOrderLink(orderId),
          level: 'success',
          category,
        }
      }
      if (kind === 'faka' || kind === 'auto') {
        return {
          title: '订阅已开通',
          body: `${label}已开通成功，可在订单中查看`,
          payload,
          deeplink: buyerOrderLink(orderId),
          level: 'success',
          category,
        }
      }
      return {
        title: '订单已发货',
        body: `${label}已交付，点击查看内容；确认无误后可确认完成`,
        payload,
        deeplink: buyerOrderLink(orderId),
        level: 'success',
        category,
      }
    }

    case 'order.disputed_buyer':
      return {
        title: '争议已提交',
        body: `${label}的争议已提交，商家需${deadline ? `在 ${deadline} 前` : '在规定时间内'}回应，结果会通知你。`,
        payload, deeplink: buyerOrderLink(orderId), level: 'warning', category,
      }
    case 'order.disputed_merchant':
      return {
        title: '买家发起了争议',
        body: `买家对${label}发起争议，请${deadline ? `在 ${deadline} 前` : '尽快'}回应或提出补救方案，逾期将由系统处理。`,
        payload, deeplink: merchantOrderLink(orderId), level: 'warning', category,
      }

    case 'order.refunded_buyer':
      return {
        title: '订单已退款',
        body: `${label}已退款${points ? `，${points}已退回你的账户` : '，积分已退回'}`,
        payload, deeplink: buyerOrderLink(orderId), level: 'info', category,
      }
    case 'order.refunded_merchant':
      return {
        title: '订单已退款',
        body: `${label}已退款${points ? `，${points}已退还买家` : '，积分已退还买家'}`,
        payload, deeplink: merchantOrderLink(orderId), level: 'info', category,
      }

    case 'order.dispute_resolved_buyer':
    case 'order.dispute_resolved_merchant': {
      const outcome = context.resolution ? RESOLUTION_COPY[context.resolution] : undefined
      return {
        title: '争议已处理',
        body: `${label}的争议已处理完毕${outcome ? `，${outcome}` : '，请查看结果'}`,
        payload,
        deeplink: eventType.endsWith('_merchant') ? merchantOrderLink(orderId) : buyerOrderLink(orderId),
        level: 'info',
        category,
      }
    }

    case 'order.closed_buyer':
      return {
        title: '订单已完成',
        body: `${label}订单已完成，感谢你的支持`,
        payload,
        deeplink: buyerOrderLink(orderId),
        level: 'info',
        category,
      }

    case 'order.closed_merchant':
      return {
        title: '订单已确认完成',
        body: `${label}订单已完成${points ? `（${points}）` : ''}，将按结算规则入账`,
        payload, deeplink: merchantOrderLink(orderId), level: 'success', category,
      }

    case 'order.remedy_rejected_merchant':
      return {
        title: '买家拒绝了补救方案',
        body: `买家未接受${label}的补救方案，争议已提交平台裁决。`,
        payload, deeplink: merchantOrderLink(orderId), level: 'warning', category,
      }

    case 'order.dispute_escalated_buyer':
    case 'order.dispute_escalated_merchant':
      return {
        title: '争议已提交平台裁决',
        body: `${label}的争议逾期未处理，已提交平台裁决，请等待结果。`,
        payload,
        deeplink: eventType.endsWith('_merchant') ? merchantOrderLink(orderId) : buyerOrderLink(orderId),
        level: 'warning',
        category,
      }

    case 'order.provision_delayed_buyer':
      return {
        title: '订单开通遇到问题',
        body: `${label}自动开通未成功，已转由商家人工处理，请留意订单进展。`,
        payload, deeplink: buyerOrderLink(orderId), level: 'warning', category,
      }

    default:
      throw new Error(`Unknown notification eventType: ${eventType}`)
  }
}

export function isSensitivePayloadKey(key: string): boolean {
  return SENSITIVE_PAYLOAD_KEYS.has(key)
}

const reviewNotificationCopy = {
  'review.created_merchant': ['merchant', 'info', '收到新评价', '买家发布了一条评价，可前往评价管理查看。'],
  'review.followup_merchant': ['merchant', 'info', '收到新追评', '买家追加了使用体验，可前往评价管理查看。'],
  'review.replied_buyer': ['user', 'info', '商家回复了你的评价', '你可以在订单评价中查看商家回复。'],
  'review.hidden_buyer': ['user', 'warning', '你的评价已被隐藏', '平台已处理这条评价，可在订单中查看原因。'],
  'review.restored_buyer': ['user', 'info', '你的评价已恢复', '这条评价已恢复展示。'],
  'review.followup_hidden_buyer': ['user', 'warning', '你的追评已被隐藏', '平台已处理这条追评，可在订单中查看原因。'],
  'review.followup_restored_buyer': ['user', 'info', '你的追评已恢复', '平台已恢复这条追评，可在订单中查看原因。'],
  'review.reply_hidden_merchant': ['merchant', 'warning', '你的回复已被隐藏', '平台已处理这条回复，可前往评价管理查看。'],
  'review.reply_restored_merchant': ['merchant', 'info', '你的回复已恢复', '平台已恢复这条回复，可前往评价管理查看。'],
} as const

export type ReviewNotificationType = keyof typeof reviewNotificationCopy

export function renderReviewNotification(eventType: ReviewNotificationType, reviewId: number) {
  if (!Number.isSafeInteger(reviewId) || reviewId <= 0) {
    throw new Error('renderReviewNotification requires a positive reviewId')
  }
  const [recipientRole, level, title, body] = reviewNotificationCopy[eventType]
  return {
    recipientRole,
    category: 'order',
    title,
    body,
    level,
    payload: { reviewId },
    deeplink: recipientRole === 'merchant'
      ? `/merchant/reviews?focus=${reviewId}`
      : `/orders?focusReview=${reviewId}`,
  }
}

const SUPPORT_CATEGORY_COPY: Record<string, string> = {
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

/**
 * Ticket notifications carry only the ticket number and category: subjects and
 * message bodies are user-written and may contain account details.
 */
export function renderSupportNotification(
  eventType: string,
  ticket: { ticketNo: string; category: string },
): NotificationTemplate {
  const label = `工单 ${plainText(ticket.ticketNo, 40)}（${SUPPORT_CATEGORY_COPY[ticket.category] ?? '其他'}）`
  const payload = { ticketNo: plainText(ticket.ticketNo, 40), category: plainText(ticket.category, 40) }
  const requesterLink = assertRelativeDeeplink(`/support/${encodeURIComponent(ticket.ticketNo)}`)
  const adminLink = assertRelativeDeeplink(`/admin?tab=support&ticket=${encodeURIComponent(ticket.ticketNo)}`)
  const merchantLink = assertRelativeDeeplink(`/merchant-support?ticket=${encodeURIComponent(ticket.ticketNo)}`)
  const category = 'support'
  switch (eventType) {
    case 'support.replied_requester':
      return { title: '平台客服回复了你的工单', body: `${label}有新的回复，请查看。`, payload, deeplink: requesterLink, level: 'info', category }
    case 'support.resolved_requester':
      return { title: '你的工单已处理', body: `${label}已标记为已解决；如仍有问题可继续回复，3 天内无回复将自动关闭。`, payload, deeplink: requesterLink, level: 'success', category }
    case 'support.requester_replied_admin':
      return { title: '工单有新的用户回复', body: `${label}的发起人追加了回复。`, payload, deeplink: adminLink, level: 'info', category }
    case 'support.assigned_admin':
      return { title: '有工单分派给你', body: `${label}已分派给你处理。`, payload, deeplink: adminLink, level: 'info', category }
    case 'support.conversation_created_merchant':
      return { title: '买家发起了订单会话', body: `${label}等待店铺回复。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'support.requester_replied_merchant':
      return { title: '订单会话有新的买家回复', body: `${label}的买家追加了回复。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'support.merchant_replied_requester':
      return { title: '商家回复了你的订单会话', body: `${label}有新的回复，请查看。`, payload, deeplink: requesterLink, level: 'info', category }
    case 'support.platform_replied_merchant':
      return { title: '平台在订单会话中回复', body: `${label}有平台客服的新回复。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'support.assigned_merchant':
      return { title: '有订单会话分派给你', body: `${label}已分派给你处理。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'support.escalated_requester':
      return { title: '订单会话已申请平台介入', body: `${label}已申请平台介入，平台客服会加入会话。`, payload, deeplink: requesterLink, level: 'info', category }
    case 'support.escalated_merchant':
      return { title: '订单会话已申请平台介入', body: `${label}已申请平台介入，结案改由平台处理。`, payload, deeplink: merchantLink, level: 'warning', category }
    case 'support.ai_replied_requester':
      return { title: '商家 AI 客服回复了你的订单会话', body: `${label}有新的 AI 客服回复，请查看。`, payload, deeplink: requesterLink, level: 'info', category }
    case 'support.ai_handoff_merchant':
      return { title: '订单会话已转人工处理', body: `${label}需要商家人工介入处理。`, payload, deeplink: merchantLink, level: 'warning', category }
    case 'support.buyer_handoff_merchant':
      return { title: '买家在订单会话请求人工客服', body: `${label}的买家请求转人工客服接待。`, payload, deeplink: merchantLink, level: 'warning', category }
    case 'support.claim_timeout_merchant':
      return { title: '订单会话认领超时已释放', body: `${label}因超时未回应已重新回到待人工队列，请及时处理。`, payload, deeplink: merchantLink, level: 'warning', category }
    default:
      throw new Error(`Unknown support notification event: ${eventType}`)
  }
}

/**
 * Pre-sales notifications carry only the conversationNo (never message body or PII).
 */
export function renderPreSalesNotification(
  eventType: string,
  conversation: { conversationNo: string },
): NotificationTemplate {
  const safeNo = plainText(conversation.conversationNo, 40)
  const label = `售前会话 ${safeNo}`
  const payload = { conversationNo: safeNo }
  const buyerLink = assertRelativeDeeplink(`/pre-sales/${encodeURIComponent(conversation.conversationNo)}`)
  const merchantLink = assertRelativeDeeplink(`/merchant-support?channel=pre_sales&conversation=${encodeURIComponent(conversation.conversationNo)}`)
  const category = 'support'
  switch (eventType) {
    case 'presales.created_merchant':
      return { title: '买家发起了售前咨询', body: `${label}等待店铺回复。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'presales.buyer_replied_merchant':
      return { title: '售前咨询有新的买家消息', body: `${label}收到新的买家提问。`, payload, deeplink: merchantLink, level: 'info', category }
    case 'presales.merchant_replied_buyer':
      return { title: '商家回复了你的售前咨询', body: `${label}有新的商家客服回复，请查看。`, payload, deeplink: buyerLink, level: 'info', category }
    case 'presales.ai_replied_buyer':
      return { title: '商家 AI 客服回复了你的售前咨询', body: `${label}有新的 AI 客服回复，请查看。`, payload, deeplink: buyerLink, level: 'info', category }
    case 'presales.ai_handoff_merchant':
      return { title: '售前咨询已转人工处理', body: `${label}需要商家人工接待。`, payload, deeplink: merchantLink, level: 'warning', category }
    case 'presales.buyer_handoff_merchant':
      return { title: '买家在售前咨询请求人工客服', body: `${label}的买家请求转人工客服接待。`, payload, deeplink: merchantLink, level: 'warning', category }
    case 'presales.claim_timeout_merchant':
      return { title: '售前咨询认领超时已释放', body: `${label}因超时未回应已重新回到待人工队列，请及时处理。`, payload, deeplink: merchantLink, level: 'warning', category }
    default:
      throw new Error(`Unknown pre-sales notification event: ${eventType}`)
  }
}

/**
 * Owner-only CS entitlement & burn-breaker alert event types (design.md §2.8.4).
 * REST & SSE MUST live-verify `Merchant.userId === principalUserId` (unbanned) so
 * shop ownership transfer or owner-to-staff demotion never leaks billing/burn alerts.
 */
export const CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES = [
  'cs.quota_low_merchant',
  'cs.quota_exhausted_merchant',
  'cs.burn_breaker_opened_merchant',
] as const

export type CsEntitlementAlertType = (typeof CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES)[number]

export function renderCsEntitlementAlertNotification(
  eventType: CsEntitlementAlertType,
  meta: { merchantId: number; entitlementId?: number; lowWatermarkPercent?: number; openVersion?: number },
): NotificationTemplate {
  const deeplink = assertRelativeDeeplink('/merchant/customer-service')
  const category = 'support'
  switch (eventType) {
    case 'cs.quota_low_merchant':
      return {
        title: '付费客服剩余额度较低',
        body: '店铺当前付费客服有效回复额度已低于预警水位，请及时关注并按需续费。',
        payload: {
          merchantId: meta.merchantId,
          ...(meta.entitlementId != null ? { entitlementId: meta.entitlementId } : {}),
          ...(meta.lowWatermarkPercent != null ? { lowWatermarkPercent: meta.lowWatermarkPercent } : {}),
        },
        deeplink,
        level: 'warning',
        category,
      }
    case 'cs.quota_exhausted_merchant':
      return {
        title: '付费客服额度已耗尽',
        body: '店铺当前付费客服有效回复额度已归零，AI 自动回复已暂停，人工接待不受影响。',
        payload: {
          merchantId: meta.merchantId,
          ...(meta.entitlementId != null ? { entitlementId: meta.entitlementId } : {}),
        },
        deeplink,
        level: 'critical',
        category,
      }
    case 'cs.burn_breaker_opened_merchant':
      return {
        title: '付费客服已触发异常消耗保护',
        body: '店铺短时付费客服额度消耗触发保护性熔断，AI 自动回复已临时暂停，人工接待不受影响。',
        payload: {
          merchantId: meta.merchantId,
          ...(meta.openVersion != null ? { openVersion: meta.openVersion } : {}),
        },
        deeplink,
        level: 'critical',
        category,
      }
  }
}
