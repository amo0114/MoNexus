import type { Order, Prisma } from '@prisma/client'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { onOrderStatusChangedInTx } from '../fulfillment/coordination.js'
import { appendOrderEventToConversations } from '../orderConversations/events.js'
import { structuredContentToJson, type StructuredDeliveryContent } from '../../lib/deliveryFields.js'
import {
  NotificationDispatcher,
  orderNotificationSnapshot,
} from '../notifications/dispatcher.js'

import {
  getProductFulfillmentMode, isInstantMode, normalizeOrderStatus, assertFulfillmentOrderStatus,
  assertOrderStatusActorRole, assertLegalStatusTransition,
  type FulfillmentOrderStatus, type OrderStatusActorRole,
} from './statusPolicy.js'

// Compatibility exports for existing callers; new pure-rule consumers use statusPolicy.
export * from './statusPolicy.js'

type OrderStatusEventWriter = Pick<Prisma.TransactionClient, 'orderStatusEvent'>
type OrderStatusTransitionClient = Prisma.TransactionClient

export async function createOrderStatusEvent(
  tx: OrderStatusEventWriter,
  input: {
    orderId: number
    actorUserId?: number | null
    actorRole: OrderStatusActorRole
    fromStatus?: string | null
    toStatus: string
    action: string
    publicNote?: string | null
    internalNote?: string | null
  }
) {
  const fromStatus = input.fromStatus ? normalizeOrderStatus(input.fromStatus) : null
  const toStatus = assertFulfillmentOrderStatus(input.toStatus)

  return tx.orderStatusEvent.create({
    data: {
      orderId: input.orderId,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole,
      fromStatus,
      toStatus,
      action: input.action,
      publicNote: input.publicNote ?? null,
      internalNote: input.internalNote ?? null,
    },
  })
}

/** Seller's window to propose a remedy, and buyer's window to answer it. */
export const DISPUTE_RESPONSE_MS = 48 * 60 * 60 * 1000
const CLEARED_REMEDY = { remedyNote: null, remedyProposedAt: null, remedyRespondBy: null, disputeEscalatedAt: null }

/** Buyer acceptance deadline for a delivery made now (autoCloseDays snapshot). */
export async function acceptanceDeadline(tx: Prisma.TransactionClient, now = new Date()): Promise<Date> {
  const days = await getSystemConfigValue('autoCloseDays', tx)
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
}

export async function transitionOrderStatus(
  input: {
    orderId: number
    toStatus: FulfillmentOrderStatus
    actorRole: OrderStatusActorRole
    actorUserId?: number | null
    action?: string
    publicNote?: string | null
    internalNote?: string | null
    deliveryContent?: string | null
    /** P5：人工交付附件（DeliveryFile id）；随交付写入快照。 */
    deliveryFileId?: number | null
    // P4b：结构化交付快照 { fields, values }；null/缺省 = 纯文本交付。
    deliveryStructuredContent?: StructuredDeliveryContent | null
    /**
     * 覆盖本单订阅到期时刻（如 FakaBridge 回传的 Xboard user.expired_at）。
     * 有值时优先于 validityDays 本地推算；未传则保持 resolveSubscriptionExpiresAt。
     */
    expiresAtOverride?: Date | null
    /** Only the explicit dispute-resume command may move a disputed order back to processing/delivered. */
    resumeDispute?: true
    /** Only the explicit "cannot fulfil" command may refund an accepted, undelivered order. */
    processingRefund?: true
    /** Only the buyer's overdue complaint may dispute an order that was never delivered. */
    overdueComplaint?: true
  },
  client?: OrderStatusTransitionClient
): Promise<Order> {
  if (!client) {
    return prisma.$transaction(tx => transitionOrderStatus(input, tx))
  }

  const actorRole = assertOrderStatusActorRole(input.actorRole)
  const order = await client.order.findUnique({
    where: { id: input.orderId },
    select: { id: true, userId: true, productId: true, status: true, acceptBy: true, cancelRequestedAt: true },
  })
  if (!order) throw notFound('订单不存在')

  const { from, to } = assertLegalStatusTransition(order.status, input.toStatus)
  const manualAccept = from === 'pending' && to === 'processing' && actorRole !== 'system'
  if (manualAccept && order.cancelRequestedAt) {
    throw conflict('订单取消处理中，不能接单')
  }
  // The deadline holds even before the timeout scan runs: once it passes, the
  // order may only be cancelled, never accepted by a person. A late remote
  // result (system) still applies: the work already happened and only the
  // cancellation barrier may decide whether it is delivered or revoked.
  if (manualAccept && order.acceptBy && order.acceptBy <= new Date()) {
    throw conflict('接单期限已过，订单将自动取消并退还积分')
  }
  // A late automatic result or an ordinary delivery must not silently clear a
  // buyer's dispute; the global edges exist only for the resume command.
  if (from === 'disputed' && (to === 'processing' || to === 'delivered') && !input.resumeDispute) {
    throw conflict('订单争议中，不能直接交付或恢复履约')
  }
  if (from === 'processing' && to === 'refunded' && !input.processingRefund) {
    throw conflict('履约中的订单只能由商家或平台声明无法履约后退款')
  }
  if (from === 'processing' && to === 'disputed' && !input.overdueComplaint) {
    throw conflict('履约中的订单只能在超过履约期限后投诉')
  }

  // The state that was read above is part of the write predicate.  Without
  // this compare-and-set, two concurrent close/refund requests could both pass
  // validation and each write an event / settle points.
  // Dispute timers live only while disputed: opening starts the seller's
  // response window, any exit (arbitration, acceptance, remedy) clears them.
  const disputeTimers = to === 'disputed'
    ? { disputeRespondBy: new Date(Date.now() + DISPUTE_RESPONSE_MS), ...CLEARED_REMEDY }
    : from === 'disputed' ? { disputeRespondBy: null, ...CLEARED_REMEDY } : {}
  // Every (re)delivery freezes a fresh acceptance window; later config changes
  // only affect later deliveries.
  const acceptance = to === 'delivered' ? { acceptanceBy: await acceptanceDeadline(client) } : {}
  const transitioned = await client.order.updateMany({
    where: { id: order.id, status: order.status, ...(manualAccept ? { cancelRequestedAt: null } : {}) },
    data: { status: to, ...disputeTimers, ...acceptance },
  })
  if (transitioned.count !== 1) {
    throw badRequest('订单状态已变化，请刷新后重试')
  }

  const updated = await client.order.findUnique({ where: { id: order.id } })
  if (!updated) throw notFound('订单不存在')

  if (to === 'delivered') {
    // P6a：人工/恢复交付按订单快照计算到期时刻（续费单顺延语义见
    // resolveSubscriptionExpiresAt）；争议恢复重交付时已有记录仅在原
    // expiresAt 为空时补算（不因重交付顺延订阅）。
    // FakaBridge：Xboard user.expired_at 为权威到期（expiresAtOverride），
    // 避免「面板已顺延、MoNexus 仍按交付+validityDays 推算」漂移。
    const subscriptionExpiresAt =
      input.expiresAtOverride !== undefined
        ? input.expiresAtOverride
        : await resolveSubscriptionExpiresAt(
            client,
            updated,
            updated.validityDaysSnapshot,
            new Date()
          )
    await client.deliveryRecord.upsert({
      where: { orderId: order.id },
      create: {
        orderId: order.id,
        userId: order.userId,
        productId: order.productId,
        content: input.deliveryContent ?? null,
        structuredContent: input.deliveryStructuredContent
          ? structuredContentToJson(input.deliveryStructuredContent)
          : undefined,
        fileId: input.deliveryFileId ?? null,
        status: 'delivered',
        publicNote: input.publicNote ?? null,
        deliveredAt: new Date(),
        expiresAt: subscriptionExpiresAt,
      },
      update: {
        content: input.deliveryContent ?? undefined,
        // 重新交付携带新附件则覆盖；未携带保持原值（争议恢复等路径）。
        ...(input.deliveryFileId !== undefined ? { fileId: input.deliveryFileId } : {}),
        // 重新交付时携带新快照则覆盖；未携带保持原值（争议恢复等路径）。
        structuredContent: input.deliveryStructuredContent
          ? structuredContentToJson(input.deliveryStructuredContent)
          : undefined,
        status: 'delivered',
        publicNote: input.publicNote ?? undefined,
        deliveredAt: new Date(),
      },
    })
    // 首次交付后 expiresAt 只写不改：重交付不得顺延到期（续费才顺延，T3）。
    // 例外：FakaBridge 权威 override 在首写为空时补齐；若 create 已带值则
    // updateMany(expiresAt:null) 为 no-op。
    await client.deliveryRecord.updateMany({
      where: { orderId: order.id, expiresAt: null },
      data: { expiresAt: subscriptionExpiresAt },
    })
    // Faka 对账/二次成功：若首写用了本地推算、随后拿到 Xboard expired_at，
    // 允许用 override 纠正（仅当显式传入 expiresAtOverride）。
    if (input.expiresAtOverride != null) {
      await client.deliveryRecord.updateMany({
        where: { orderId: order.id },
        data: { expiresAt: input.expiresAtOverride },
      })
    }
    // 复审 P1-2：争议重交付携带**新交付内容**且原订阅已过期时，按新交付
    // 时刻重算——否则争议补救内容落地即被遮蔽/拒下载，买家须付费续费才
    // 看得到补救。仅限"商家主动携带新内容 + 已过期"：resume-instant 不带
    // 内容不重算；未过期的重交付不顺延（防中途重交付白嫖延长）。
    const carriesNewPayload =
      input.deliveryContent != null || input.deliveryStructuredContent != null || input.deliveryFileId != null
    if (carriesNewPayload && subscriptionExpiresAt != null) {
      const extended = await client.deliveryRecord.updateMany({
        where: { orderId: order.id, expiresAt: { lt: new Date() } },
        data: { expiresAt: subscriptionExpiresAt },
      })
      // 复审 P2-1：重算出新周期后必须复位提醒状态——lastStage='expired' 是
      // 终态，留着它新周期的到期前/到期提醒永远不再发。删行即回到
      // "无行 = 待发送"语义，新周期由 cron 照常两段式提醒。
      if (extended.count > 0) {
        await client.subscriptionReminder.deleteMany({ where: { orderId: order.id } })
      }
    }
  }

  await createOrderStatusEvent(client, {
    orderId: order.id,
    actorUserId: input.actorUserId ?? null,
    actorRole,
    fromStatus: from,
    toStatus: to,
    action: input.action ?? `order.status.${from}_to_${to}`,
    publicNote: input.publicNote ?? null,
    internalNote: input.internalNote ?? null,
  })

  // SPEC-NOTIFY-001：状态迁移后同事务写入站内通知（开关关闭时 dispatcher 零副作用）。
  await emitLifecycleNotifications(client, {
    from,
    to,
    action: input.action ?? `order.status.${from}_to_${to}`,
    order: updated,
  })

  await onOrderStatusChangedInTx(client, order.id, to)
  // Same transaction, Order row already locked by the compare-and-set above.
  if (to === 'disputed' || to === 'refunded' || to === 'closed') await appendOrderEventToConversations(client, order.id, to)
  return {
    ...updated,
    status: normalizeOrderStatus(updated.status),
  }
}

function resolveDeliveredKind(action: string, deliveryMode: string): string {
  if (action.includes('faka_bridge')) return 'faka'
  if (action.includes('auto_provision')) return 'auto'
  if (isInstantMode(deliveryMode)) return 'instant'
  return 'manual'
}

async function resolveMerchantOwnerUserId(
  client: Pick<Prisma.TransactionClient, 'merchant'>,
  merchantId: number | null | undefined,
): Promise<number | null> {
  if (merchantId == null) return null
  const merchant = await client.merchant.findUnique({
    where: { id: merchantId },
    select: { userId: true },
  })
  return merchant?.userId ?? null
}

async function emitLifecycleNotifications(
  client: Pick<Prisma.TransactionClient, 'notification' | 'merchant' | '$queryRaw'>,
  input: {
    from: FulfillmentOrderStatus
    to: FulfillmentOrderStatus
    action: string
    order: Order
  },
) {
  const snapshot = orderNotificationSnapshot(input.order)
  const merchantOwnerUserId = await resolveMerchantOwnerUserId(client, input.order.merchantId)

  if (input.to === 'processing' && input.from === 'pending') {
    await NotificationDispatcher.emit({
      type: 'order.processing_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
    }, client)
  }

  if (input.to === 'delivered') {
    await NotificationDispatcher.emit({
      type: 'order.delivered_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
      context: {
        deliveryKind: resolveDeliveredKind(input.action, snapshot.deliveryMode),
      },
    }, client)
  }

  if (input.to === 'disputed') {
    const context = { respondBy: input.order.disputeRespondBy }
    await NotificationDispatcher.emit({
      type: 'order.disputed_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
      context,
    }, client)
    if (merchantOwnerUserId != null) {
      await NotificationDispatcher.emit({
        type: 'order.disputed_merchant',
        recipientUserId: merchantOwnerUserId,
        recipientRole: 'merchant',
        order: snapshot,
        context,
      }, client)
    }
  }

  if (input.to === 'refunded') {
    await NotificationDispatcher.emit({
      type: 'order.refunded_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
    }, client)
    if (merchantOwnerUserId != null) {
      await NotificationDispatcher.emit({
        type: 'order.refunded_merchant',
        recipientUserId: merchantOwnerUserId,
        recipientRole: 'merchant',
        order: snapshot,
      }, client)
    }
  }

  if (input.to === 'closed') {
    await NotificationDispatcher.emit({
      type: 'order.closed_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
    }, client)
    if (merchantOwnerUserId != null) {
      await NotificationDispatcher.emit({
        type: 'order.closed_merchant',
        recipientUserId: merchantOwnerUserId,
        recipientRole: 'merchant',
        order: snapshot,
      }, client)
    }
  }

  // 离开争议：仲裁结果双方通知（与目标态事件并存；各有独立 dedupeKey）。
  if (input.from === 'disputed' && input.to !== 'disputed') {
    await NotificationDispatcher.emit({
      type: 'order.dispute_resolved_buyer',
      recipientUserId: input.order.userId,
      recipientRole: 'user',
      order: snapshot,
      context: { resolution: input.to },
    }, client)
    if (merchantOwnerUserId != null) {
      await NotificationDispatcher.emit({
        type: 'order.dispute_resolved_merchant',
        recipientUserId: merchantOwnerUserId,
        recipientRole: 'merchant',
        order: snapshot,
        context: { resolution: input.to },
      }, client)
    }
  }
}

/**
 * P6a：按订阅时长快照计算到期时刻。null = 永久（返回 null）。
 * 续费顺延（原单未过期时自原到期起算）由续费链路另行处理（T3）。
 */
export function computeSubscriptionExpiresAt(
  validityDays: number | null | undefined,
  deliveredAt: Date
): Date | null {
  if (validityDays == null || validityDays <= 0) return null
  return new Date(deliveredAt.getTime() + validityDays * 24 * 60 * 60 * 1000)
}

/**
 * P6a T3：交付时解析订阅到期时刻的单点实现（即时下单事务与人工交付共用，
 * 两条路径的顺延语义必须一致）：
 * - 非续费单，或原单到期时刻在交付时已过 → 自交付时刻起算（重算）；
 * - 续费单且原单 expiresAt 仍在未来 → 在原到期时刻上顺延 validityDays 天，
 *   买家提前续费不损失剩余时长。
 * 复审 P1-2：顺延前先锁原单行并终检其状态——人工续费单在"待交付"期间
 * 原单被退款的，交付时不得继承已退款原单的剩余有效期（自交付时刻重算）。
 * FOR UPDATE 与退款路径的行更新互斥，避免"读到未退款、写后才退款"的窗口；
 * 也与下单侧续费终检（P1-1）用同一把锁。
 */
export async function resolveSubscriptionExpiresAt(
  client: Pick<Prisma.TransactionClient, 'order' | 'deliveryRecord' | '$queryRaw'>,
  order: { renewalOfOrderId: number | null },
  validityDays: number | null | undefined,
  deliveredAt: Date
): Promise<Date | null> {
  if (validityDays == null || validityDays <= 0) return null
  if (order.renewalOfOrderId != null) {
    await client.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.renewalOfOrderId} FOR UPDATE`
    const original = await client.order.findUnique({
      where: { id: order.renewalOfOrderId },
      select: { status: true, delivery: { select: { expiresAt: true } } },
    })
    if (
      original
      && original.status !== 'refunded'
      && original.delivery?.expiresAt
      && original.delivery.expiresAt.getTime() > deliveredAt.getTime()
    ) {
      return new Date(original.delivery.expiresAt.getTime() + validityDays * 24 * 60 * 60 * 1000)
    }
  }
  return computeSubscriptionExpiresAt(validityDays, deliveredAt)
}
