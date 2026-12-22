/**
 * SPEC-NOTIFY-001 NotificationDispatcher — central filter, template render, idempotent write.
 * Phase 1: same transaction as order mutation; ON CONFLICT DO NOTHING via createMany skipDuplicates.
 */

import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { notificationCreatedCounter } from '../../lib/metrics.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValues } from '../../lib/systemConfig.js'
import {
  renderCsEntitlementAlertNotification,
  renderNotification,
  renderPreSalesNotification,
  renderReviewNotification,
  renderSupportNotification,
  type CsEntitlementAlertType,
  type NotificationRenderContext,
  type NotificationTemplate,
  type ReviewNotificationType,
} from './templates.js'
import { NOTIFICATION_REALTIME_CHANNEL } from './realtime/constants.js'
import { serializePgPayload, serializeReadPgPayload } from './realtime/protocol.js'
export { emitCsSyncInTx, publishCsSyncBestEffort, type CsSyncScope } from '../../lib/realtimeCsSync.js'

/**
 * PR-5：已读失效提示（best-effort）。与 created 提示不同：它不锚定任何
 * 通知行、不承载任何内容，因此不要求与业务写同事务；失败只损失一次实时
 * 提示，客户端 REST 校准（all.visible / 下一条通知）兜底收敛——绝不让它
 * 影响已读操作本身的成功与否。
 */
export async function publishReadInvalidation(recipientUserId: number): Promise<void> {
  if (!config.notificationRealtime.enabled) return
  try {
    if ((await getSystemConfigValues(['notificationEnabled'])).notificationEnabled !== 1) return
    const payload = serializeReadPgPayload(recipientUserId)
    await prisma.$queryRaw`SELECT pg_notify(${NOTIFICATION_REALTIME_CHANNEL}, ${payload})::text AS result`
  } catch (err) {
    logger.warn({ err, recipientUserId }, 'notification read invalidation hint failed')
  }
}

export type NotificationRecipientRole = 'user' | 'merchant' | 'admin'

export type OrderNotificationSnapshot = {
  id: number
  orderNo?: string | null
  merchantId?: number | null
  deliveryMode: string
  productName: string
  offerName?: string | null
  userId?: number
  points?: number | null
}

export type NotificationEvent = {
  type: string
  recipientUserId: number
  recipientRole: NotificationRecipientRole
  order: OrderNotificationSnapshot
  context?: Pick<NotificationRenderContext, 'deliveryKind' | 'respondBy' | 'remedyNote' | 'resolution'>
  /** Server-owned occurrence, e.g. a remedy's creation time, for repeated cycles. */
  occurrenceKey?: string
}

type FirstReviewNotification = 'review.created_merchant' | 'review.followup_merchant' | 'review.replied_buyer'
type ReviewNotificationEvent = {
  reviewId: number
  recipientUserId: number
} & (
  { type: FirstReviewNotification; actionId?: never }
  | { type: Exclude<ReviewNotificationType, FirstReviewNotification>; actionId: number }
)

type NotificationWriter = Pick<Prisma.TransactionClient, 'notification' | '$queryRaw'> & Partial<Pick<Prisma.TransactionClient, 'order' | 'systemConfig'>>

/** NTF-05: merchant new-order only for human manual attention after auto-task branches. */
export function shouldNotifyMerchantNewOrder(input: {
  merchantId: number | null | undefined
  deliveryMode: string
  status: string
  hasProvisionTask: boolean
  hasFakaBridgeTask: boolean
}): boolean {
  if (input.merchantId == null) return false
  if (input.deliveryMode !== 'manual_service') return false
  if (input.hasProvisionTask || input.hasFakaBridgeTask) return false
  return input.status === 'pending' || input.status === 'processing'
}

/** NTF-06 helper: buyer gets delivered when first reaching delivered result. */
export function shouldNotifyBuyerDelivered(order: {
  status: string
  deliveryMode?: string | null
}): boolean {
  return order.status === 'delivered' || order.status === 'completed'
}

export function buildDedupeKey(eventType: string, orderId: number): string {
  switch (eventType) {
    case 'order.created_merchant':
      return `order:${orderId}:merchant_new`
    case 'order.processing_buyer':
      return `order:${orderId}:processing`
    case 'order.delivered_buyer':
      return `order:${orderId}:delivered`
    case 'order.refunded_buyer':
      return `order:${orderId}:refunded`
    case 'order.refunded_merchant':
      return `order:${orderId}:refunded_m`
    case 'order.disputed_buyer':
      return `order:${orderId}:disputed`
    case 'order.disputed_merchant':
      return `order:${orderId}:disputed_m`
    case 'order.dispute_resolved_buyer':
      return `order:${orderId}:resolved`
    case 'order.dispute_resolved_merchant':
      return `order:${orderId}:resolved_m`
    case 'order.closed_buyer':
      return `order:${orderId}:closed`
    default:
      return `order:${orderId}:${eventType}`
  }
}

/** Project order row into a notification-safe snapshot (no delivery content). */
export function orderNotificationSnapshot(order: {
  id: number
  orderNo?: string | null
  merchantId?: number | null
  deliveryModeSnapshot?: string | null
  deliveryMode?: string | null
  productNameSnapshot?: string | null
  productName?: string | null
  offerNameSnapshot?: string | null
  offerName?: string | null
  userId?: number
  price?: number | null
}): OrderNotificationSnapshot {
  return {
    id: order.id,
    orderNo: order.orderNo,
    merchantId: order.merchantId ?? null,
    deliveryMode: order.deliveryModeSnapshot ?? order.deliveryMode ?? 'manual_service',
    productName: order.productNameSnapshot ?? order.productName ?? '商品',
    offerName: order.offerNameSnapshot ?? order.offerName ?? null,
    userId: order.userId,
    points: order.price ?? null,
  }
}

function expiresAtFromConfig(days: number, now = new Date()): Date {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
}

function toRenderContext(event: NotificationEvent): NotificationRenderContext {
  return {
    orderId: event.order.id,
    orderNo: event.order.orderNo,
    productName: event.order.productName,
    offerName: event.order.offerName,
    deliveryMode: event.order.deliveryMode,
    merchantId: event.order.merchantId,
    points: event.order.points,
    ...event.context,
  }
}

async function prepareNotification(event: NotificationEvent | ReviewNotificationEvent, tx: NotificationWriter) {
  if ('reviewId' in event) {
    const { recipientRole, ...template } = renderReviewNotification(event.type, event.reviewId)
    const dedupeKey = `review:${event.reviewId}:${event.type}`
      + (event.actionId === undefined ? '' : `:${event.actionId}`)
    return { template, recipientRole, dedupeKey, relatedOrderId: null, relatedMerchantId: null }
  }
  const context = toRenderContext(event)
  if (!context.orderNo && tx.order) {
    context.orderNo = (await tx.order.findUnique({
      where: { id: event.order.id }, select: { orderNo: true },
    }))?.orderNo
  }
  return {
    template: renderNotification(event.type, context),
    recipientRole: event.recipientRole,
    dedupeKey: buildDedupeKey(event.type, event.order.id) + (event.occurrenceKey ? `:${event.occurrenceKey}` : ''),
    relatedOrderId: event.order.id,
    relatedMerchantId: event.order.merchantId ?? null,
  }
}

export type SupportNotificationType =
  | 'support.replied_requester'
  | 'support.resolved_requester'
  | 'support.requester_replied_admin'
  | 'support.assigned_admin'
  | 'support.conversation_created_merchant'
  | 'support.requester_replied_merchant'
  | 'support.merchant_replied_requester'
  | 'support.platform_replied_merchant'
  | 'support.assigned_merchant'
  | 'support.escalated_requester'
  | 'support.escalated_merchant'
  | 'support.ai_replied_requester'
  | 'support.ai_handoff_merchant'
  | 'support.buyer_handoff_merchant'
  | 'support.claim_timeout_merchant'

export type SupportNotificationEvent = {
  type: SupportNotificationType
  recipientUserId: number
  recipientRole: NotificationRecipientRole
  ticket: { id: number; ticketNo: string; category: string; orderId: number | null; merchantId: number | null }
  /** The message that caused the notification; repeated replies notify again. */
  messageId: number
}

export type PreSalesNotificationType =
  | 'presales.created_merchant'
  | 'presales.buyer_replied_merchant'
  | 'presales.merchant_replied_buyer'
  | 'presales.ai_replied_buyer'
  | 'presales.ai_handoff_merchant'
  | 'presales.buyer_handoff_merchant'
  | 'presales.claim_timeout_merchant'

export type PreSalesNotificationEvent = {
  type: PreSalesNotificationType
  recipientUserId: number
  recipientRole: 'user' | 'merchant'
  conversation: { id: number; conversationNo: string; merchantId: number }
  /** Message or event id anchoring deduplication for this occurrence. */
  occurrenceId: number | string
}

export type CsEntitlementAlertEvent =
  | {
      type: 'cs.quota_low_merchant'
      merchantId: number
      ownerUserId: number
      entitlementId: number
      lowWatermarkPercent: number
    }
  | {
      type: 'cs.quota_exhausted_merchant'
      merchantId: number
      ownerUserId: number
      entitlementId: number
    }
  | {
      type: 'cs.burn_breaker_opened_merchant'
      merchantId: number
      ownerUserId: number
      openVersion: number
    }

type NotificationRow = {
  recipientUserId: number
  recipientRole: NotificationRecipientRole
  eventType: string
  template: NotificationTemplate
  dedupeKey: string
  relatedOrderId: number | null
  relatedMerchantId: number | null
}

async function notificationsEnabled(tx: NotificationWriter) {
  const settings = await getSystemConfigValues(
    ['notificationEnabled', 'notificationExpiryDays'],
    tx.systemConfig ? { systemConfig: tx.systemConfig } : undefined,
  )
  return settings.notificationEnabled === 1 ? settings.notificationExpiryDays : null
}

async function persistNotification(row: NotificationRow, expiryDays: number, tx: NotificationWriter, logContext: Record<string, unknown>) {
  const { template, dedupeKey } = row
  const result = await tx.notification.createMany({
    data: [{
      recipientUserId: row.recipientUserId,
      recipientRole: row.recipientRole,
      eventType: row.eventType,
      category: template.category,
      title: template.title,
      body: template.body,
      payload: template.payload as Prisma.InputJsonValue,
      deeplink: template.deeplink,
      level: template.level,
      status: 'unread',
      dedupeKey,
      relatedOrderId: row.relatedOrderId,
      relatedMerchantId: row.relatedMerchantId,
      expiresAt: expiresAtFromConfig(expiryDays),
    }],
    skipDuplicates: true,
  })

  if (result.count === 0) {
    logger.warn({
      event: 'notification.duplicate',
      eventType: row.eventType,
      dedupeKey,
      recipientUserId: row.recipientUserId,
    }, 'Duplicate notification skipped')
    return
  }
  // SPEC-NOTIFY-RT-001: resolve the new row's id by composite unique key (D-RT-03).
  const created = await tx.notification.findFirst({
    where: { recipientUserId: row.recipientUserId, eventType: row.eventType, dedupeKey },
    select: { id: true },
  })
  if (!created) {
    logger.warn({
      event: 'notification.missing_id',
      eventType: row.eventType,
      dedupeKey,
      recipientUserId: row.recipientUserId,
    }, 'Could not resolve notification id after insert; skipping realtime hint')
    return
  }

  // D-RT-03 / NRT-003: same transaction, parameterized pg_notify on the static
  // channel. Any SQL failure propagates so business write + Notification + hint
  // roll back together. Never catch/defer/run-after-commit.
  if (config.notificationRealtime.enabled) {
    const payload = serializePgPayload(created.id, row.recipientUserId)
    // Called as a method on tx so Prisma keeps its internal `this` binding.
    // ::text cast avoids Prisma's inability to deserialize a void column.
    await tx.$queryRaw`SELECT pg_notify(${NOTIFICATION_REALTIME_CHANNEL}, ${payload})::text AS result`
  }

  notificationCreatedCounter.inc({
    event_type: row.eventType,
    recipient_role: row.recipientRole,
  })

  logger.info({
    event: 'notification.created',
    eventType: row.eventType,
    recipientUserId: row.recipientUserId,
    notificationId: created.id,
    ...logContext,
    dedupeKey,
  }, 'Notification created')
}

export class NotificationDispatcher {
  /**
   * Phase 1: sync write inside the caller's transaction.
   * Disabled when NOTIFICATION_ENABLED=false (zero side effects).
   * Duplicate (recipient, eventType, dedupeKey) is ignored (NTF-02).
   */
  static async emit(event: NotificationEvent | ReviewNotificationEvent, tx: NotificationWriter): Promise<void> {
    const expiryDays = await notificationsEnabled(tx)
    if (expiryDays === null) return

    if (!Number.isInteger(event.recipientUserId) || event.recipientUserId <= 0) {
      return
    }

    const { template, recipientRole, dedupeKey, relatedOrderId, relatedMerchantId } =
      await prepareNotification(event, tx)

    await persistNotification({
      recipientUserId: event.recipientUserId,
      recipientRole,
      eventType: event.type,
      template,
      dedupeKey,
      relatedOrderId,
      relatedMerchantId,
    }, expiryDays, tx, 'order' in event ? { orderId: event.order.id, orderNo: event.order.orderNo } : { reviewId: event.reviewId })
  }

  /** Support-ticket events share the order path's switch, dedupe, expiry and realtime hint. */
  static async emitSupport(event: SupportNotificationEvent, tx: NotificationWriter): Promise<void> {
    const expiryDays = await notificationsEnabled(tx)
    if (expiryDays === null) return
    if (!Number.isInteger(event.recipientUserId) || event.recipientUserId <= 0) return

    await persistNotification({
      recipientUserId: event.recipientUserId,
      recipientRole: event.recipientRole,
      eventType: event.type,
      template: renderSupportNotification(event.type, event.ticket),
      dedupeKey: `ticket:${event.ticket.id}:${event.type}:${event.messageId}`,
      relatedOrderId: event.ticket.orderId,
      relatedMerchantId: event.ticket.merchantId,
    }, expiryDays, tx, { ticketId: event.ticket.id })
  }

  /** Pre-sales conversation notifications share the support category, expiry and realtime hint. */
  static async emitPreSales(event: PreSalesNotificationEvent, tx: NotificationWriter): Promise<void> {
    const expiryDays = await notificationsEnabled(tx)
    if (expiryDays === null) return
    if (!Number.isInteger(event.recipientUserId) || event.recipientUserId <= 0) return

    await persistNotification({
      recipientUserId: event.recipientUserId,
      recipientRole: event.recipientRole,
      eventType: event.type,
      template: renderPreSalesNotification(event.type, event.conversation),
      dedupeKey: `presales:${event.conversation.id}:${event.type}:${event.occurrenceId}`,
      relatedOrderId: null,
      relatedMerchantId: event.conversation.merchantId,
    }, expiryDays, tx, { preSalesConversationId: event.conversation.id })
  }

  /**
   * Dedicated owner-only CS entitlement / burn-breaker alert entry point (design.md §2.8.4).
   * Never acquires lower-slot locks; deduplicates by `(recipientUserId, eventType, dedupeKey)`;
   * skips cleanly when `notificationEnabled !== 1`; DB/pg_notify errors propagate to roll back tx.
   */
  static async emitCsEntitlementAlert(event: CsEntitlementAlertEvent, tx: NotificationWriter): Promise<void> {
    const expiryDays = await notificationsEnabled(tx)
    if (expiryDays === null) return
    if (!Number.isInteger(event.ownerUserId) || event.ownerUserId <= 0) return

    let dedupeKey: string
    let template: NotificationTemplate
    if (event.type === 'cs.quota_low_merchant') {
      dedupeKey = `cs-quota-low:${event.entitlementId}:p${event.lowWatermarkPercent}`
      template = renderCsEntitlementAlertNotification(event.type, {
        merchantId: event.merchantId,
        entitlementId: event.entitlementId,
        lowWatermarkPercent: event.lowWatermarkPercent,
      })
    } else if (event.type === 'cs.quota_exhausted_merchant') {
      dedupeKey = `cs-quota-exhausted:${event.entitlementId}`
      template = renderCsEntitlementAlertNotification(event.type, {
        merchantId: event.merchantId,
        entitlementId: event.entitlementId,
      })
    } else {
      dedupeKey = `cs-burn:${event.merchantId}:${event.openVersion}`
      template = renderCsEntitlementAlertNotification(event.type, {
        merchantId: event.merchantId,
        openVersion: event.openVersion,
      })
    }

    await persistNotification({
      recipientUserId: event.ownerUserId,
      recipientRole: 'merchant',
      eventType: event.type as CsEntitlementAlertType,
      template,
      dedupeKey,
      relatedOrderId: null,
      relatedMerchantId: event.merchantId,
    }, expiryDays, tx, { merchantId: event.merchantId })
  }
}
