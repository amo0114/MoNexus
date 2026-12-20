import { Prisma } from '@prisma/client'
import { lockCsBillingMerchant } from '../../lib/csLocks.js'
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
 * Reconstruct immutable entitlement state right after a committed outage compensation
 * (`P1-09`) WITHOUT advancing lifecycle or leaking post-commit mutations.
 */
async function reconstructEntitlementAtCompensationInTx(
  tx: Prisma.TransactionClient,
  order: { durationDaysSnapshot: number; includedRepliesSnapshot: number },
  entitlement: Parameters<typeof formatEntitlementSummary>[0],
  comp: { id: number; newEndsAt: Date; createdAt: Date },
) {
  const [compsUpTo, ledgersUpTo] = await Promise.all([
    tx.customerServiceOutageCompensation.findMany({
      where: { entitlementId: entitlement.id, id: { lte: comp.id } },
      select: { bonusDays: true, bonusReplies: true },
    }),
    tx.customerServiceQuotaLedger.findMany({
      where: {
        entitlementId: entitlement.id,
        OR: [{ compensationId: comp.id }, { createdAt: { lte: comp.createdAt } }],
      },
      select: { kind: true, delta: true, compensationId: true },
    }),
  ])

  const bonusDaysAtComp = compsUpTo.reduce((acc, c) => acc + c.bonusDays, 0)
  const bonusRepliesAtComp = compsUpTo.reduce((acc, c) => acc + c.bonusReplies, 0)
  let usedRepliesAtComp = 0
  for (const l of ledgersUpTo) {
    if (l.kind === 'ai_reply_consume') usedRepliesAtComp += -l.delta
  }
  const remainingAtComp = Math.max(0, order.includedRepliesSnapshot + bonusRepliesAtComp - usedRepliesAtComp)

  const originalEndsAtAtComp = new Date(comp.newEndsAt.getTime() - bonusDaysAtComp * DAY_MS)
  const startsAtAtComp = new Date(originalEndsAtAtComp.getTime() - order.durationDaysSnapshot * DAY_MS)
  const statusAtComp = startsAtAtComp.getTime() > comp.createdAt.getTime() ? 'scheduled' : 'active'

  const priorShiftCount = await tx.customerServiceOutageCompensation.count({
    where: {
      merchantId: entitlement.merchantId,
      entitlementId: { lt: entitlement.id },
      scheduledPreviousStartsAt: { not: null },
      createdAt: { lte: comp.createdAt },
    },
  })
  const versionAtComp = compsUpTo.length + usedRepliesAtComp + priorShiftCount

  return formatEntitlementSummary({
    ...entitlement,
    status: statusAtComp,
    startsAt: startsAtAtComp,
    originalEndsAt: originalEndsAtAtComp,
    endsAt: comp.newEndsAt,
    endedAt: null,
    endReason: null,
    includedReplies: order.includedRepliesSnapshot,
    bonusReplies: bonusRepliesAtComp,
    usedReplies: usedRepliesAtComp,
    revokedReplies: 0,
    forfeitedReplies: 0,
    remainingReplies: remainingAtComp,
    version: versionAtComp,
    updatedAt: comp.createdAt,
  })
}

/**
 * Reconstruct immutable entitlement state right after a committed one-time refund adjustment
 * (`P1-09`) WITHOUT advancing lifecycle or leaking post-commit mutations.
 */
async function reconstructEntitlementAtRefundDecisionInTx(
  tx: Prisma.TransactionClient,
  order: {
    durationDaysSnapshot: number
    includedRepliesSnapshot: number
    adjustmentDecidedAt: Date | null
    adjustmentRevokedEntitlement: boolean | null
  },
  entitlement: Parameters<typeof formatEntitlementSummary>[0],
) {
  const decidedAt = order.adjustmentDecidedAt ?? entitlement.updatedAt
  const [compsUpTo, ledgersUpTo] = await Promise.all([
    tx.customerServiceOutageCompensation.findMany({
      where: { entitlementId: entitlement.id, createdAt: { lte: decidedAt } },
      orderBy: { id: 'asc' },
      select: { bonusDays: true, bonusReplies: true, newEndsAt: true },
    }),
    tx.customerServiceQuotaLedger.findMany({
      where: { entitlementId: entitlement.id, createdAt: { lte: decidedAt } },
      select: { kind: true, delta: true },
    }),
  ])

  const bonusRepliesAtDec = compsUpTo.reduce((acc, c) => acc + c.bonusReplies, 0)
  const bonusDaysAtDec = compsUpTo.reduce((acc, c) => acc + c.bonusDays, 0)
  let usedRepliesAtDec = 0
  let revokedRepliesAtDec = 0
  let forfeitedRepliesAtDec = 0
  for (const l of ledgersUpTo) {
    if (l.kind === 'ai_reply_consume') usedRepliesAtDec += -l.delta
    else if (l.kind === 'refund_revoke') revokedRepliesAtDec += -l.delta
    else if (l.kind === 'expire_forfeit') forfeitedRepliesAtDec += -l.delta
  }
  const remainingAtDec = Math.max(
    0,
    order.includedRepliesSnapshot + bonusRepliesAtDec - usedRepliesAtDec - revokedRepliesAtDec - forfeitedRepliesAtDec,
  )

  const lastComp = compsUpTo.length > 0 ? compsUpTo[compsUpTo.length - 1] : null
  const endsAtAtDec = lastComp
    ? lastComp.newEndsAt
    : new Date(entitlement.originalEndsAt.getTime() + bonusDaysAtDec * DAY_MS)
  const originalEndsAtAtDec = new Date(endsAtAtDec.getTime() - bonusDaysAtDec * DAY_MS)
  const startsAtAtDec = new Date(originalEndsAtAtDec.getTime() - order.durationDaysSnapshot * DAY_MS)

  let statusAtDec = entitlement.status
  let endedAtAtDec = entitlement.endedAt
  let endReasonAtDec = entitlement.endReason

  if (order.adjustmentRevokedEntitlement && entitlement.endReason === 'admin_revoked') {
    statusAtDec = 'revoked'
    endedAtAtDec = decidedAt
    endReasonAtDec = 'admin_revoked'
  } else if (!entitlement.endedAt || entitlement.endedAt.getTime() > decidedAt.getTime()) {
    statusAtDec = startsAtAtDec.getTime() > decidedAt.getTime() ? 'scheduled' : 'active'
    endedAtAtDec = null
    endReasonAtDec = null
  }

  const priorShiftCount = await tx.customerServiceOutageCompensation.count({
    where: {
      merchantId: entitlement.merchantId,
      entitlementId: { lt: entitlement.id },
      scheduledPreviousStartsAt: { not: null },
      createdAt: { lte: decidedAt },
    },
  })
  const terminalBump = statusAtDec === 'revoked' || statusAtDec === 'expired' || statusAtDec === 'superseded_by_paid' ? 1 : 0
  const versionAtDec = compsUpTo.length + usedRepliesAtDec + priorShiftCount + terminalBump

  return formatEntitlementSummary({
    ...entitlement,
    status: statusAtDec,
    startsAt: startsAtAtDec,
    originalEndsAt: originalEndsAtAtDec,
    endsAt: endsAtAtDec,
    endedAt: endedAtAtDec,
    endReason: endReasonAtDec,
    includedReplies: order.includedRepliesSnapshot,
    bonusReplies: bonusRepliesAtDec,
    usedReplies: usedRepliesAtDec,
    revokedReplies: revokedRepliesAtDec,
    forfeitedReplies: forfeitedRepliesAtDec,
    remainingReplies: remainingAtDec,
    version: versionAtDec,
    updatedAt: decidedAt,
  })
}

/**
 * Admin one-time idempotent refund adjustment (tasks.md §4.3, design.md §3.1 & §3.4).
 *
 * Shared lock order with outage compensation:
 *   Slot 6 EX (`cs-billing:<merchantId>` -> `PurchaseOrder FOR UPDATE`)
 *   -> [Replay check FIRST — zero lifecycle advancement or mutation on replay (`P1-09`)]
 *   -> Slot 7 EX (`advanceMerchantLifecycleInTx` locking PeriodGroup + active/scheduled + target entitlement `id ASC` BEFORE reading `dbNow`, `P1-08`)
 *   -> Slot 7.5 (`wallet.refundInTx`, ONLY when `refundPoints > 0`)
 *   -> [Slot 8 EX (`discardActiveTasksForMerchantInTx`, ONLY when revoking active entitlement)]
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

    // 1. Replay FIRST — BEFORE advancing lifecycle or mutating any other shop entitlement (`P1-09`).
    if (order.adjustmentIdempotencyKey === idempotencyKey) {
      if (order.adjustmentPayloadHash !== payloadHash) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的退款调整参数')
      }
      const entitlement = await tx.customerServiceEntitlement.findUnique({
        where: { purchaseOrderId: order.id },
      })
      if (!entitlement) throw conflict('购买单缺少对应权益记录')
      return {
        replayed: true,
        order: formatAdminPurchaseOrderResult(order),
        entitlement: await reconstructEntitlementAtRefundDecisionInTx(tx, order, entitlement),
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

    const targetEntRef = await tx.customerServiceEntitlement.findUnique({
      where: { purchaseOrderId: order.id },
      select: { id: true },
    })
    if (!targetEntRef) throw conflict('购买单缺少对应权益记录')

    // Acquire ALL Slot 7 locks (PeriodGroup + active/scheduled + target entitlement in id ASC)
    // BEFORE reading authoritative post-lock `dbNow` (`P1-08`).
    const lifecycle = await advanceMerchantLifecycleInTx(tx, order.merchantId, undefined, targetEntRef.id)
    const dbNow = lifecycle.dbNow

    const entitlement = await tx.customerServiceEntitlement.findUnique({
      where: { id: targetEntRef.id },
    })
    if (!entitlement) throw conflict('购买单缺少对应权益记录')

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
      entitlement: formatEntitlementSummary({ ...updatedEntitlement, updatedAt: dbNow }),
    }
  })
}

/**
 * Admin idempotent outage compensation (tasks.md §4.3, design.md §3.1 & §3.4).
 *
 * Shared lock order with refund adjustment:
 *   Slot 6 EX (`cs-billing:<merchantId>` -> `PurchaseOrder FOR UPDATE`)
 *   -> [Replay check FIRST — zero lifecycle advancement or mutation on replay (`P1-09`)]
 *   -> Slot 7 EX (`advanceMerchantLifecycleInTx` locking PeriodGroup + active/scheduled + target entitlement `id ASC` BEFORE reading `dbNow`, `P1-08`)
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

      // 1. Replay FIRST — BEFORE advancing lifecycle or mutating any other entitlement (`P1-09`).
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
        const entitlement = await tx.customerServiceEntitlement.findUnique({
          where: { purchaseOrderId: order.id },
        })
        if (!entitlement) throw conflict('购买单缺少对应权益记录')
        return {
          replayed: true,
          compensation: formatOutageCompensationResult(existingByKey),
          entitlement: await reconstructEntitlementAtCompensationInTx(tx, order, entitlement, existingByKey),
        }
      }

      const targetEntRef = await tx.customerServiceEntitlement.findUnique({
        where: { purchaseOrderId: order.id },
        select: { id: true },
      })
      if (!targetEntRef) throw conflict('购买单缺少对应权益记录')

      // Acquire ALL Slot 7 locks BEFORE reading authoritative post-lock `dbNow` (`P1-08`).
      const lifecycle = await advanceMerchantLifecycleInTx(tx, order.merchantId, undefined, targetEntRef.id)
      const dbNow = lifecycle.dbNow

      const entitlement = await tx.customerServiceEntitlement.findUnique({
        where: { id: targetEntRef.id },
      })
      if (!entitlement) throw conflict('购买单缺少对应权益记录')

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
          createdAt: dbNow,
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
        entitlement: formatEntitlementSummary({ ...updatedEntitlement, updatedAt: dbNow }),
      }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('停服补偿存在并发重复事件或幂等冲突')
    }
    throw err
  }
}
