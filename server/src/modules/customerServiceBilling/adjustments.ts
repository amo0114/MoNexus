import { Prisma } from '@prisma/client'
import { lockCsBillingMerchant, readDbClockTimestamp } from '../../lib/csLocks.js'
import { badRequest, conflict, HttpError, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { discardActiveTasksForMerchantInTx } from '../customerServiceTasks/index.js'
import { refundInTx } from '../wallet/index.js'
import { advanceMerchantLifecycleInTx, DAY_MS } from './lifecycle.js'
import {
  CS_REFUND_POINT_LOG_REASON,
  formatEntitlementSummary,
  formatMerchantPurchaseOrder,
  walletChargeOperationKey,
  walletRefundOperationKey,
} from './purchase.js'
import { CS_GRACE_WINDOW_MS } from './readEntitlement.js'
import {
  canonicalBillingHash,
  type OutageCompensationInput,
  type RefundAdjustmentInput,
} from './schema.js'

const FULL_REFUND_ALLOWED_CATEGORIES = new Set(['outage_refund', 'merchant_cancel', 'billing_error'])

function formatAdminPurchaseOrderResult(
  order: Parameters<typeof formatMerchantPurchaseOrder>[0] & {
    buyerUserId: number
    adjustmentByUserId: number | null
  },
) {
  return {
    ...formatMerchantPurchaseOrder(order),
    buyerUserId: order.buyerUserId,
    adjustmentByUserId: order.adjustmentByUserId,
  }
}

function formatOutageCompensationResult(c: {
  id: number
  merchantId: number
  purchaseOrderId: number
  entitlementId: number
  outageEventId: string
  bonusDays: number
  bonusReplies: number
  previousEndsAt: Date
  newEndsAt: Date
  scheduledPreviousStartsAt: Date | null
  scheduledNewStartsAt: Date | null
  reason: string
  adminUserId: number
  createdAt: Date
}) {
  return {
    id: c.id,
    merchantId: c.merchantId,
    purchaseOrderId: c.purchaseOrderId,
    entitlementId: c.entitlementId,
    outageEventId: c.outageEventId,
    bonusDays: c.bonusDays,
    bonusReplies: c.bonusReplies,
    previousEndsAt: c.previousEndsAt,
    newEndsAt: c.newEndsAt,
    scheduledPreviousStartsAt: c.scheduledPreviousStartsAt,
    scheduledNewStartsAt: c.scheduledNewStartsAt,
    reason: c.reason,
    adminUserId: c.adminUserId,
    createdAt: c.createdAt,
  }
}

/**
 * Admin one-time idempotent refund adjustment (tasks.md §4.3, design.md §3.1 & §3.4).
 *
 * Shared lock order with outage compensation:
 *   Slot 6 EX (`cs-billing:<merchantId>` -> `PurchaseOrder FOR UPDATE`)
 *   -> Slot 7 EX (`advanceMerchantLifecycleInTx` + target `Entitlement FOR UPDATE`)
 *   -> Slot 7.5 (`wallet.refundInTx`, ONLY when `refundPoints > 0`)
 *   -> [Slot 8 EX (`discardActiveTasksForMerchantInTx`, ONLY when revoking active entitlement)]
 *
 * Order inside lock: Replay FIRST -> already-decided -> trial/amount/category/revoke validation
 * -> compensation mutual exclusion -> wallet refund -> single-order revocation & scheduled B early activation.
 */
export async function applyAdminRefundAdjustment(
  adminUserId: number,
  orderNo: string,
  idempotencyKey: string,
  input: RefundAdjustmentInput,
) {
  const normalizedReason = input.reason.trim()
  const normalizedOutageEventId = input.outageEventId?.trim() || null
  const payloadHash = canonicalBillingHash({
    op: 'refund_adjustment',
    orderNo,
    refundPoints: input.refundPoints,
    revokeEntitlement: input.revokeEntitlement,
    reasonCategory: input.reasonCategory,
    outageEventId: normalizedOutageEventId,
    reason: normalizedReason,
  })

  // Resolve merchantId before opening lock transaction so we always lock Slot 6 in canonical shop order.
  const orderLookup = await prisma.customerServicePurchaseOrder.findUnique({
    where: { orderNo },
    select: { id: true, merchantId: true },
  })
  if (!orderLookup) throw notFound('购买单不存在')

  return prisma.$transaction(async (tx) => {
    await lockCsBillingMerchant(tx, orderLookup.merchantId) // Slot 6 EX
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServicePurchaseOrder"
      WHERE "orderNo" = ${orderNo}
      FOR UPDATE
    `

    const order = await tx.customerServicePurchaseOrder.findUnique({
      where: { orderNo },
    })
    if (!order || order.merchantId !== orderLookup.merchantId) {
      throw notFound('购买单不存在')
    }

    const dbNow = await readDbClockTimestamp(tx)
    // Advance lifecycle lazily (acquires Slot 7 EX on PeriodGroup + active/scheduled entitlements id ASC).
    await advanceMerchantLifecycleInTx(tx, order.merchantId, dbNow)

    // Lock target entitlement row (already locked if active/scheduled; locks terminal rows cleanly).
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "purchaseOrderId" = ${order.id}
      FOR UPDATE
    `
    const entitlement = await tx.customerServiceEntitlement.findUnique({
      where: { purchaseOrderId: order.id },
    })
    if (!entitlement) throw conflict('购买单缺少对应权益记录')

    // 1. Replay FIRST before any business/mutex checks.
    if (order.adjustmentIdempotencyKey === idempotencyKey) {
      if (order.adjustmentPayloadHash !== payloadHash) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的退款调整参数')
      }
      return {
        replayed: true,
        order: formatAdminPurchaseOrderResult(order),
        entitlement: formatEntitlementSummary(entitlement),
      }
    }

    if (order.adjustmentDecidedAt !== null) {
      throw conflict('该购买单已完成一次性退款调整决定，不可重复调整')
    }

    // 2. Trial & amount/category/revoke validation (does NOT consume one-time chance on 400/409).
    if (order.chargedPoints === 0 || order.planTypeSnapshot === 'trial') {
      throw conflict('免费试用订单不可发起积分退款调整')
    }
    if (!Number.isInteger(input.refundPoints) || input.refundPoints < 0 || input.refundPoints > order.chargedPoints) {
      throw badRequest('退款积分金额超出原实付积分范围')
    }

    if (input.reasonCategory === 'outage_refund' && !normalizedOutageEventId) {
      throw badRequest('停服退款（outage_refund）必须填写停服事件编号 outageEventId')
    }
    if (input.reasonCategory !== 'outage_refund' && normalizedOutageEventId !== null) {
      throw badRequest('仅停服退款（outage_refund）允许填写 outageEventId')
    }

    if (input.refundPoints === 0) {
      if (input.reasonCategory !== 'no_refund' || input.revokeEntitlement) {
        throw badRequest('零金额退款仅允许 reasonCategory=no_refund 且 revokeEntitlement=false')
      }
    } else if (input.refundPoints < order.chargedPoints) {
      if (input.reasonCategory === 'no_refund') {
        throw badRequest('正金额退款不能使用 no_refund 分类')
      }
    } else {
      // Full refund: MUST revoke entitlement and use an eligible category.
      if (!input.revokeEntitlement) {
        throw badRequest('全额退款必须同时吊销本单对应权益（revokeEntitlement=true）')
      }
      if (!FULL_REFUND_ALLOWED_CATEGORIES.has(input.reasonCategory)) {
        throw badRequest('全额退款仅支持 outage_refund / merchant_cancel / billing_error 分类')
      }
    }

    // 3. Mutual exclusion with Outage Compensation (same outageEventId or consumed compensation).
    const compensations = await tx.customerServiceOutageCompensation.findMany({
      where: { purchaseOrderId: order.id },
      orderBy: { id: 'asc' },
    })
    if (input.reasonCategory === 'outage_refund' && normalizedOutageEventId) {
      if (compensations.some((c) => c.outageEventId === normalizedOutageEventId)) {
        throw conflict('该购买单已就同一停服事件发放过停服补偿，禁止重复停服退款')
      }
    }

    const isFullRefund = input.refundPoints === order.chargedPoints
    if (isFullRefund && compensations.length > 0) {
      const usedBonusReplies = Math.max(0, entitlement.usedReplies - entitlement.includedReplies)
      const usedBonusDays =
        entitlement.endsAt.getTime() > entitlement.originalEndsAt.getTime()
        && dbNow.getTime() > entitlement.originalEndsAt.getTime()
      if (usedBonusReplies > 0 || usedBonusDays) {
        throw conflict('该购买单的停服补偿已被消耗（补偿额度或延长天数已使用），禁止全额退款，请改用部分退款')
      }
    }

    // 4. Wallet refund (Slot 7.5): NEVER called when refundPoints === 0.
    //    If wallet throws POINT_BALANCE_HARD_CAP, entire transaction rolls back cleanly.
    let refundPointLogId: number | null = null
    if (input.refundPoints > 0) {
      const refunded = await refundInTx(
        tx,
        {
          operationKey: walletRefundOperationKey(order.orderNo),
          userId: order.buyerUserId,
          source: { kind: 'cs_purchase_order', id: order.orderNo },
          reasonCode: 'cs_plan_refund',
          actorUserId: adminUserId,
          log: {
            type: 'refund',
            reason: CS_REFUND_POINT_LOG_REASON,
            orderId: null,
          },
        },
        {
          originalKey: walletChargeOperationKey(order.orderNo),
          amount: input.refundPoints,
        },
      )
      if (!refunded.pointLogId) {
        throw conflict('积分退款未生成有效流水，请重试')
      }
      refundPointLogId = refunded.pointLogId
    }

    // 5. Single-order entitlement revocation (NEVER cascade-revokes another paid order B!).
    let updatedEntitlement = entitlement
    let promotedScheduledId: number | null = null
    let revokedActive = false

    if (input.revokeEntitlement) {
      if (entitlement.status === 'active') {
        revokedActive = true
        const revokedCount = entitlement.remainingReplies

        // Release `one_active_per_merchant` slot FIRST before promoting any scheduled B.
        updatedEntitlement = await tx.customerServiceEntitlement.update({
          where: { id: entitlement.id },
          data: {
            status: 'revoked',
            endedAt: dbNow,
            endReason: 'admin_revoked',
            revokedReplies: entitlement.revokedReplies + revokedCount,
            remainingReplies: 0,
            version: { increment: 1 },
          },
        })
        if (revokedCount > 0) {
          await tx.customerServiceQuotaLedger.create({
            data: {
              merchantId: order.merchantId,
              entitlementId: entitlement.id,
              kind: 'refund_revoke',
              delta: -revokedCount,
              remainingAfter: 0,
              createdAt: dbNow,
            },
          })
        }

        // Check for independent paid `scheduled` order B in the same PeriodGroup.
        const scheduledB = await tx.customerServiceEntitlement.findFirst({
          where: {
            merchantId: order.merchantId,
            periodGroupId: entitlement.periodGroupId,
            status: 'scheduled',
          },
          orderBy: { id: 'asc' },
          include: {
            purchaseOrder: { select: { durationDaysSnapshot: true } },
          },
        })

        if (scheduledB) {
          // Preserve B's own accumulated compensation duration (`bonusDuration = B.endsAt - B.originalEndsAt`).
          const bonusDurationMs = Math.max(0, scheduledB.endsAt.getTime() - scheduledB.originalEndsAt.getTime())
          const newStartsAt = dbNow
          const newOriginalEndsAt = new Date(
            dbNow.getTime() + scheduledB.purchaseOrder.durationDaysSnapshot * DAY_MS,
          )
          const newEndsAt = new Date(newOriginalEndsAt.getTime() + bonusDurationMs)

          await tx.customerServiceEntitlement.update({
            where: { id: scheduledB.id },
            data: {
              status: 'active',
              startsAt: newStartsAt,
              originalEndsAt: newOriginalEndsAt,
              endsAt: newEndsAt,
              version: { increment: 1 },
            },
          })
          promotedScheduledId = scheduledB.id
        } else {
          // No scheduled B -> enter 7-day grace anchored to revocation time `dbNow`.
          await tx.customerServicePeriodGroup.updateMany({
            where: { id: entitlement.periodGroupId, status: 'active' },
            data: {
              status: 'grace',
              serviceEndedAt: dbNow,
              graceCloseAt: new Date(dbNow.getTime() + CS_GRACE_WINDOW_MS),
            },
          })
        }
      } else if (entitlement.status === 'scheduled') {
        // Revoke ONLY scheduled B; current active A and PeriodGroup stay completely untouched.
        const revokedCount = entitlement.remainingReplies
        updatedEntitlement = await tx.customerServiceEntitlement.update({
          where: { id: entitlement.id },
          data: {
            status: 'revoked',
            endedAt: dbNow,
            endReason: 'admin_revoked',
            revokedReplies: entitlement.revokedReplies + revokedCount,
            remainingReplies: 0,
            version: { increment: 1 },
          },
        })
        if (revokedCount > 0) {
          await tx.customerServiceQuotaLedger.create({
            data: {
              merchantId: order.merchantId,
              entitlementId: entitlement.id,
              kind: 'refund_revoke',
              delta: -revokedCount,
              remainingAfter: 0,
              createdAt: dbNow,
            },
          })
        }
      }
      // If entitlement was already historical (`expired` / `superseded_by_paid` / `revoked`),
      // do NOT touch its ended grace timestamps, newer period groups, or write a zero-delta ledger row.
    }

    // Slot 8 EX (after Slot 7.5): invalidate in-flight AI tasks tied to revoked active entitlement.
    if (revokedActive) {
      await discardActiveTasksForMerchantInTx(tx, order.merchantId, 'entitlement_revoked', dbNow)
    }

    const nextOrderStatus =
      input.refundPoints === 0
        ? 'completed'
        : isFullRefund
          ? 'refunded_full'
          : 'refunded_partial'

    const updatedOrder = await tx.customerServicePurchaseOrder.update({
      where: { id: order.id },
      data: {
        status: nextOrderStatus,
        refundedPoints: input.refundPoints,
        refundPointLogId,
        adjustmentDecidedAt: dbNow,
        adjustmentByUserId: adminUserId,
        adjustmentReasonCategory: input.reasonCategory,
        adjustmentReason: normalizedReason,
        adjustmentOutageEventId: normalizedOutageEventId,
        adjustmentRevokedEntitlement: input.revokeEntitlement,
        adjustmentIdempotencyKey: idempotencyKey,
        adjustmentPayloadHash: payloadHash,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '付费客服订单退款调整',
        targetType: 'customerServicePurchaseOrder',
        targetId: order.id,
        detail: JSON.stringify({
          orderNo: order.orderNo,
          merchantId: order.merchantId,
          refundPoints: input.refundPoints,
          chargedPoints: order.chargedPoints,
          reasonCategory: input.reasonCategory,
          outageEventId: normalizedOutageEventId,
          revokeEntitlement: input.revokeEntitlement,
          promotedScheduledId,
          refundPointLogId,
        }),
      },
    })

    return {
      replayed: false,
      order: formatAdminPurchaseOrderResult(updatedOrder),
      entitlement: formatEntitlementSummary(updatedEntitlement),
    }
  })
}

/**
 * Admin idempotent outage compensation (tasks.md §4.3, design.md §3.1 & §3.4).
 *
 * Shared lock order with refund adjustment:
 *   Slot 6 EX (`cs-billing:<merchantId>` -> `PurchaseOrder FOR UPDATE`)
 *   -> Slot 7 EX (`advanceMerchantLifecycleInTx` + target `Entitlement FOR UPDATE`)
 *
 * Protected by dual unique constraints: `(purchaseOrderId, idempotencyKey)` and
 * `(purchaseOrderId, outageEventId)`. Replay FIRST, then mutex & status checks.
 * - Pure-days compensation (`bonusReplies === 0`) writes ZERO quota ledger rows.
 * - Extending `active` shifts `scheduled` (`startsAt`/`originalEndsAt`/`endsAt += bonusDays`),
 *   preserving `scheduled`'s own `endsAt - originalEndsAt`.
 * - Extending `scheduled` directly extends ONLY `scheduled.endsAt += bonusDays` (`originalEndsAt` unchanged).
 * - Never revives `expired` / `superseded_by_paid` / `revoked` entitlements.
 */
export async function applyAdminOutageCompensation(
  adminUserId: number,
  orderNo: string,
  idempotencyKey: string,
  input: OutageCompensationInput,
) {
  const normalizedReason = input.reason.trim()
  const payloadHash = canonicalBillingHash({
    op: 'outage_compensation',
    orderNo,
    outageEventId: input.outageEventId,
    bonusDays: input.bonusDays,
    bonusReplies: input.bonusReplies,
    reason: normalizedReason,
  })

  const orderLookup = await prisma.customerServicePurchaseOrder.findUnique({
    where: { orderNo },
    select: { id: true, merchantId: true },
  })
  if (!orderLookup) throw notFound('购买单不存在')

  try {
    return await prisma.$transaction(async (tx) => {
      await lockCsBillingMerchant(tx, orderLookup.merchantId) // Slot 6 EX
      await tx.$queryRaw`
        SELECT "id" FROM "CustomerServicePurchaseOrder"
        WHERE "orderNo" = ${orderNo}
        FOR UPDATE
      `

      const order = await tx.customerServicePurchaseOrder.findUnique({
        where: { orderNo },
      })
      if (!order || order.merchantId !== orderLookup.merchantId) {
        throw notFound('购买单不存在')
      }

      const dbNow = await readDbClockTimestamp(tx)
      await advanceMerchantLifecycleInTx(tx, order.merchantId, dbNow)

      await tx.$queryRaw`
        SELECT "id" FROM "CustomerServiceEntitlement"
        WHERE "purchaseOrderId" = ${order.id}
        FOR UPDATE
      `
      const entitlement = await tx.customerServiceEntitlement.findUnique({
        where: { purchaseOrderId: order.id },
      })
      if (!entitlement) throw conflict('购买单缺少对应权益记录')

      // 1. Replay FIRST before outageEventId / status / refund mutex checks.
      const existingByKey = await tx.customerServiceOutageCompensation.findUnique({
        where: {
          purchaseOrderId_idempotencyKey: {
            purchaseOrderId: order.id,
            idempotencyKey,
          },
        },
      })
      if (existingByKey) {
        if (existingByKey.requestPayloadHash !== payloadHash) {
          throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的停服补偿参数')
        }
        return {
          replayed: true,
          compensation: formatOutageCompensationResult(existingByKey),
          entitlement: formatEntitlementSummary(entitlement),
        }
      }

      // 2. Mutual exclusion & eligibility checks.
      const existingByEvent = await tx.customerServiceOutageCompensation.findUnique({
        where: {
          purchaseOrderId_outageEventId: {
            purchaseOrderId: order.id,
            outageEventId: input.outageEventId,
          },
        },
      })
      if (existingByEvent) {
        throw conflict('该购买单已就同一停服事件发放过补偿')
      }

      if (order.status === 'refunded_full') {
        throw conflict('已全额退款的购买单不可发放停服补偿')
      }
      if (
        order.adjustmentReasonCategory === 'outage_refund'
        && order.adjustmentOutageEventId === input.outageEventId
      ) {
        throw conflict('该购买单已就同一停服事件完成退款调整，禁止重复停服补偿')
      }

      if (entitlement.status !== 'active' && entitlement.status !== 'scheduled') {
        throw conflict('仅生效中或待生效的服务期权益可发放停服补偿，已过期或已吊销权益不可复活')
      }

      // 3. Apply bonusDays & bonusReplies cleanly.
      const bonusDurationMs = input.bonusDays * DAY_MS
      const previousEndsAt = entitlement.endsAt
      const newEndsAt = bonusDurationMs > 0 ? new Date(previousEndsAt.getTime() + bonusDurationMs) : previousEndsAt

      let scheduledPreviousStartsAt: Date | null = null
      let scheduledNewStartsAt: Date | null = null

      if (entitlement.status === 'active' && bonusDurationMs > 0) {
        const scheduled = await tx.customerServiceEntitlement.findFirst({
          where: {
            merchantId: order.merchantId,
            periodGroupId: entitlement.periodGroupId,
            status: 'scheduled',
          },
          orderBy: { id: 'asc' },
        })
        if (scheduled) {
          scheduledPreviousStartsAt = scheduled.startsAt
          scheduledNewStartsAt = new Date(scheduled.startsAt.getTime() + bonusDurationMs)
          await tx.customerServiceEntitlement.update({
            where: { id: scheduled.id },
            data: {
              startsAt: scheduledNewStartsAt,
              originalEndsAt: new Date(scheduled.originalEndsAt.getTime() + bonusDurationMs),
              endsAt: new Date(scheduled.endsAt.getTime() + bonusDurationMs),
              version: { increment: 1 },
            },
          })
        }
      }

      // Notice: `originalEndsAt` on the compensated entitlement itself stays unchanged so
      // `endsAt - originalEndsAt` accurately preserves its accumulated compensation duration.
      const updatedEntitlement = await tx.customerServiceEntitlement.update({
        where: { id: entitlement.id },
        data: {
          endsAt: newEndsAt,
          bonusReplies: entitlement.bonusReplies + input.bonusReplies,
          remainingReplies: entitlement.remainingReplies + input.bonusReplies,
          version: { increment: 1 },
        },
      })

      const compensation = await tx.customerServiceOutageCompensation.create({
        data: {
          merchantId: order.merchantId,
          purchaseOrderId: order.id,
          entitlementId: entitlement.id,
          outageEventId: input.outageEventId,
          bonusDays: input.bonusDays,
          bonusReplies: input.bonusReplies,
          previousEndsAt,
          newEndsAt,
          scheduledPreviousStartsAt,
          scheduledNewStartsAt,
          reason: normalizedReason,
          adminUserId,
          idempotencyKey,
          requestPayloadHash: payloadHash,
        },
      })

      // Pure-days compensation (`bonusReplies === 0`) MUST NOT write a zero-delta ledger row.
      if (input.bonusReplies > 0) {
        await tx.customerServiceQuotaLedger.create({
          data: {
            merchantId: order.merchantId,
            entitlementId: entitlement.id,
            kind: 'outage_grant',
            delta: input.bonusReplies,
            remainingAfter: updatedEntitlement.remainingReplies,
            compensationId: compensation.id,
            createdAt: dbNow,
          },
        })
      }

      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '付费客服停服补偿',
          targetType: 'customerServicePurchaseOrder',
          targetId: order.id,
          detail: JSON.stringify({
            orderNo: order.orderNo,
            merchantId: order.merchantId,
            entitlementId: entitlement.id,
            outageEventId: input.outageEventId,
            bonusDays: input.bonusDays,
            bonusReplies: input.bonusReplies,
            compensationId: compensation.id,
          }),
        },
      })

      return {
        replayed: false,
        compensation: formatOutageCompensationResult(compensation),
        entitlement: formatEntitlementSummary(updatedEntitlement),
      }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('停服补偿存在并发重复事件或幂等冲突')
    }
    throw err
  }
}
