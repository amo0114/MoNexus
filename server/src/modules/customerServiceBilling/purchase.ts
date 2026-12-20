import { Prisma } from '@prisma/client'
import { aiCustomerServiceEnabled, getAiRuntimeConfig, isAiOutboundHardDisabled } from '../../lib/ai/runtimeConfig.js'
import { businessNumber } from '../../lib/businessNumber.js'
import {
  lockAccountGovernanceSharedAsc,
  lockCsBillingMerchant,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
} from '../../lib/csLocks.js'
import {
  badRequest,
  conflict,
  csAiHardDisabled,
  forbidden,
  HttpError,
  notFound,
} from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getCsRolloutMode, isRolloutModeCoveringMerchant } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { discardActiveTasksForMerchantInTx } from '../customerServiceTasks/index.js'
import { assertSpendingNotRestricted } from '../points/spendingPolicy.js'
import { spendInTx } from '../wallet/index.js'
import { advanceMerchantLifecycleInTx, DAY_MS } from './lifecycle.js'
import {
  canonicalBillingHash,
  type ClaimTrialPlanInput,
  type PurchasePaidPlanInput,
} from './schema.js'

export const CS_PURCHASE_POINT_LOG_REASON = '购买付费客服套餐'
export const CS_REFUND_POINT_LOG_REASON = '付费客服套餐退款调整'

export function walletChargeOperationKey(orderNo: string): string {
  return `cs_billing:${orderNo}:charge`
}

export function walletRefundOperationKey(orderNo: string): string {
  return `cs_billing:${orderNo}:refund`
}

/** Public merchant-facing projection of a purchase order (never echoes raw idempotencyKey). */
export function formatMerchantPurchaseOrder(order: {
  id: number
  orderNo: string
  merchantId: number
  planId: number
  planCodeSnapshot: string
  planTypeSnapshot: string
  planVersionSnapshot: number
  durationDaysSnapshot: number
  includedRepliesSnapshot: number
  pricePointsSnapshot: number
  status: string
  chargedPoints: number
  refundedPoints: number
  chargePointLogId: number | null
  refundPointLogId: number | null
  adjustmentDecidedAt: Date | null
  adjustmentReasonCategory: string | null
  adjustmentReason: string | null
  adjustmentOutageEventId: string | null
  adjustmentRevokedEntitlement: boolean | null
  createdAt: Date
  updatedAt: Date
}) {
  return {
    id: order.id,
    orderNo: order.orderNo,
    merchantId: order.merchantId,
    planId: order.planId,
    planCode: order.planCodeSnapshot,
    planType: order.planTypeSnapshot,
    planVersion: order.planVersionSnapshot,
    durationDays: order.durationDaysSnapshot,
    includedReplies: order.includedRepliesSnapshot,
    pricePoints: order.pricePointsSnapshot,
    status: order.status,
    chargedPoints: order.chargedPoints,
    refundedPoints: order.refundedPoints,
    chargePointLogId: order.chargePointLogId,
    refundPointLogId: order.refundPointLogId,
    adjustmentDecidedAt: order.adjustmentDecidedAt,
    adjustmentReasonCategory: order.adjustmentReasonCategory,
    adjustmentReason: order.adjustmentReason,
    adjustmentOutageEventId: order.adjustmentOutageEventId,
    adjustmentRevokedEntitlement: order.adjustmentRevokedEntitlement,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  }
}

export function formatEntitlementSummary(entitlement: {
  id: number
  merchantId: number
  periodGroupId: number
  purchaseOrderId: number
  planType: string
  status: string
  startsAt: Date
  originalEndsAt: Date
  endsAt: Date
  endedAt: Date | null
  endReason: string | null
  includedReplies: number
  bonusReplies: number
  usedReplies: number
  revokedReplies: number
  forfeitedReplies: number
  remainingReplies: number
  version: number
  createdAt: Date
  updatedAt: Date
}) {
  return {
    id: entitlement.id,
    merchantId: entitlement.merchantId,
    periodGroupId: entitlement.periodGroupId,
    purchaseOrderId: entitlement.purchaseOrderId,
    planType: entitlement.planType,
    status: entitlement.status,
    startsAt: entitlement.startsAt,
    originalEndsAt: entitlement.originalEndsAt,
    endsAt: entitlement.endsAt,
    endedAt: entitlement.endedAt,
    endReason: entitlement.endReason,
    includedReplies: entitlement.includedReplies,
    bonusReplies: entitlement.bonusReplies,
    usedReplies: entitlement.usedReplies,
    revokedReplies: entitlement.revokedReplies,
    forfeitedReplies: entitlement.forfeitedReplies,
    remainingReplies: entitlement.remainingReplies,
    version: entitlement.version,
    createdAt: entitlement.createdAt,
    updatedAt: entitlement.updatedAt,
  }
}

async function reconstructInitialPurchaseReplayInTx(
  tx: Prisma.TransactionClient,
  existingOrder: Parameters<typeof formatMerchantPurchaseOrder>[0] & {
    entitlement: Parameters<typeof formatEntitlementSummary>[0] | null
  },
) {
  const initialOrder = formatMerchantPurchaseOrder({
    ...existingOrder,
    status: 'completed',
    refundedPoints: 0,
    refundPointLogId: null,
    adjustmentDecidedAt: null,
    adjustmentReasonCategory: null,
    adjustmentReason: null,
    adjustmentOutageEventId: null,
    adjustmentRevokedEntitlement: null,
    updatedAt: existingOrder.createdAt,
  })

  if (!existingOrder.entitlement) {
    return { replayed: true, order: initialOrder, entitlement: null }
  }

  const ent = existingOrder.entitlement
  let initialStatus: 'active' | 'scheduled' = 'active'
  let initialStartsAt = ent.startsAt

  if (ent.planType === 'paid') {
    const priorInGroup = await tx.customerServiceEntitlement.findFirst({
      where: {
        periodGroupId: ent.periodGroupId,
        id: { lt: ent.id },
        OR: [{ endReason: null }, { endReason: { not: 'superseded_by_paid' } }],
      },
      orderBy: { id: 'desc' },
      select: { id: true, endsAt: true, endReason: true },
    })
    if (priorInGroup) {
      initialStatus = 'scheduled'
      const firstShift = await tx.customerServiceOutageCompensation.findFirst({
        where: {
          entitlementId: priorInGroup.id,
          scheduledPreviousStartsAt: { not: null },
        },
        orderBy: { id: 'asc' },
        select: { scheduledPreviousStartsAt: true },
      })
      if (firstShift?.scheduledPreviousStartsAt) {
        initialStartsAt = firstShift.scheduledPreviousStartsAt
      } else if (priorInGroup.endReason === 'admin_revoked') {
        initialStartsAt = priorInGroup.endsAt
      }
    }
  }

  const initialEndsAt = new Date(initialStartsAt.getTime() + existingOrder.durationDaysSnapshot * DAY_MS)
  const initialEntitlement = formatEntitlementSummary({
    id: ent.id,
    merchantId: ent.merchantId,
    periodGroupId: ent.periodGroupId,
    purchaseOrderId: ent.purchaseOrderId,
    planType: ent.planType,
    status: initialStatus,
    startsAt: initialStartsAt,
    originalEndsAt: initialEndsAt,
    endsAt: initialEndsAt,
    endedAt: null,
    endReason: null,
    includedReplies: existingOrder.includedRepliesSnapshot,
    bonusReplies: 0,
    usedReplies: 0,
    revokedReplies: 0,
    forfeitedReplies: 0,
    remainingReplies: existingOrder.includedRepliesSnapshot,
    version: 0,
    createdAt: ent.createdAt,
    updatedAt: ent.createdAt,
  })

  return {
    replayed: true,
    order: initialOrder,
    entitlement: initialEntitlement,
  }
}

async function assertActiveOwnerInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  buyerUserId: number,
) {
  const merchant = await tx.merchant.findUnique({
    where: { id: merchantId },
    select: { id: true, userId: true, status: true, customerServiceAiPilot: true },
  })
  if (!merchant || merchant.userId !== buyerUserId) {
    throw notFound('店铺不存在')
  }
  if (await isAccountBanned(buyerUserId, tx)) {
    throw forbidden('账号已被封禁，暂不可购买或领取客服服务')
  }
  if (merchant.status !== 'active') {
    throw forbidden('当前店铺状态不可购买或领取客服服务')
  }
  return merchant
}

/**
 * Paid plan purchase / renewal / trial-override transaction (tasks.md §4.1–4.2, S2).
 *
 * Lock order: Slot 2 SH -> Slot 3 SH -> Slot 4 SH -> Slot 6 EX -> Slot 7 EX -> Slot 7.5 (wallet) -> [Slot 8 EX].
 * Strict S2 sequence:
 *   1. Identity & resource access (active unbanned merchant owner)
 *   2. Replay lookup on `(merchantId, idempotencyKey)` BEFORE hard-disable/price checks
 *   3. `AI_OUTBOUND_HARD_DISABLED` check -> `503 CS_AI_HARD_DISABLED` with 0 wallet calls
 *   4. Delivery eligibility + plan status/price/version (`PRICE_CHANGED` / `CHECKOUT_CHANGED`)
 *   5. `assertSpendingNotRestricted` + `wallet.spendInTx({ buckets: ['general'] })` + order/entitlement/ledger
 */
export async function purchasePaidPlan(
  merchantId: number,
  buyerUserId: number,
  idempotencyKey: string,
  input: PurchasePaidPlanInput,
) {
  const payloadHash = canonicalBillingHash({
    op: 'purchase_paid',
    planId: input.planId,
    expectedPricePoints: input.expectedPricePoints,
    expectedPlanVersion: input.expectedPlanVersion,
    confirmOverrideTrial: Boolean(input.confirmOverrideTrial),
  })
  const candidateOrderNo = businessNumber('MNCS')

  try {
    return await prisma.$transaction(async (tx) => {
      await lockPlatformAiConfigShared(tx) // Slot 2 SH (serializes with AI settings, rollout, plan CRUD)
      await lockAccountGovernanceSharedAsc(tx, [buyerUserId]) // Slot 3 SH
      await lockMerchantRowShared(tx, merchantId) // Slot 4 SH

      // S2 Step 1: Current identity & active unbanned owner check.
      const merchant = await assertActiveOwnerInTx(tx, merchantId, buyerUserId)

      await lockCsBillingMerchant(tx, merchantId) // Slot 6 EX

      // S2 Step 2: Idempotent replay BEFORE hard-disable / current plan price or status checks.
      // Reconstructs immutable initial creation snapshot (never leaks post-commit mutations, `P1-09`).
      const existingOrder = await tx.customerServicePurchaseOrder.findUnique({
        where: { merchantId_idempotencyKey: { merchantId, idempotencyKey } },
        include: { entitlement: true },
      })
      if (existingOrder) {
        if (existingOrder.requestPayloadHash !== payloadHash) {
          throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的购买参数')
        }
        return reconstructInitialPurchaseReplayInTx(tx, existingOrder)
      }

      // S2 Step 3: Process-level hard kill-switch BEFORE any wallet debit or mutation.
      if (isAiOutboundHardDisabled()) {
        throw csAiHardDisabled('AI 客服已由进程级硬熔断暂停，暂不开放新购与续费')
      }

      // S2 Step 4: Delivery eligibility, plan status, price & version checks.
      const [runtime, paidMode, preSalesMode, plan] = await Promise.all([
        getAiRuntimeConfig(tx),
        getCsRolloutMode('csPaidPurchaseMode', tx),
        getCsRolloutMode('csPreSalesMode', tx),
        tx.customerServicePlan.findUnique({ where: { id: input.planId } }),
      ])

      const aiReady = aiCustomerServiceEnabled(runtime)
        && isRolloutModeCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
      const rolloutAllowed =
        isRolloutModeCoveringMerchant(paidMode, merchant.customerServiceAiPilot)
        && isRolloutModeCoveringMerchant(preSalesMode, merchant.customerServiceAiPilot)
      if (!aiReady || !rolloutAllowed) {
        throw conflict('当前店铺暂未开放付费客服购买资格')
      }

      if (!plan) throw notFound('套餐不存在')
      if (plan.planType !== 'paid') throw badRequest('该套餐为试用套餐，请使用免费试用领取接口')
      if (plan.status !== 'active') {
        throw new HttpError(409, 'CHECKOUT_CHANGED', '该套餐已停售，请刷新后重新选择')
      }
      if (plan.pricePoints !== input.expectedPricePoints) {
        throw new HttpError(409, 'PRICE_CHANGED', '套餐价格已变更，请刷新后重新确认')
      }
      if (plan.version !== input.expectedPlanVersion) {
        throw new HttpError(409, 'CHECKOUT_CHANGED', '套餐条款或版本已更新，请刷新后重新确认')
      }

      // Advance existing lifecycle lazily under Slot 6/7 EX; `dbNow` is read AFTER Slot 7 locks (`P1-08`).
      const lifecycle = await advanceMerchantLifecycleInTx(tx, merchantId)
      const dbNow = lifecycle.dbNow

      let periodGroupId: number
      let entitlementStatus: 'active' | 'scheduled'
      let startsAt: Date
      let originalEndsAt: Date
      let supersededTrialId: number | null = null
      let supersededTrialForfeit = 0

      if (!lifecycle.activeEntitlement) {
        entitlementStatus = 'active'
        startsAt = dbNow
        originalEndsAt = new Date(dbNow.getTime() + plan.durationDays * DAY_MS)
        periodGroupId = 0 // create new PeriodGroup after wallet succeeds
      } else if (lifecycle.activeEntitlement.planType === 'trial') {
        if (!input.confirmOverrideTrial) {
          throw conflict('当前处于免费试用期，购买付费套餐将立即结束试用并清零试用剩余额度，请传 confirmOverrideTrial=true 确认')
        }
        periodGroupId = lifecycle.activeGroup!.id
        entitlementStatus = 'active'
        startsAt = dbNow
        originalEndsAt = new Date(dbNow.getTime() + plan.durationDays * DAY_MS)
        supersededTrialId = lifecycle.activeEntitlement.id
        supersededTrialForfeit = lifecycle.activeEntitlement.remainingReplies
      } else {
        if (lifecycle.scheduledEntitlement) {
          throw conflict('当前已有待生效的续费服务期，暂不可重复续费')
        }
        periodGroupId = lifecycle.activeGroup!.id
        entitlementStatus = 'scheduled'
        startsAt = lifecycle.activeEntitlement.endsAt
        originalEndsAt = new Date(startsAt.getTime() + plan.durationDays * DAY_MS)
      }

      // S2 Step 5: Spending restriction + general-bucket-only wallet debit (Slot 7.5).
      await assertSpendingNotRestricted(buyerUserId, tx)
      const charged = await spendInTx(
        tx,
        {
          operationKey: walletChargeOperationKey(candidateOrderNo),
          userId: buyerUserId,
          source: { kind: 'cs_purchase_order', id: candidateOrderNo },
          reasonCode: 'cs_plan_purchase',
          actorUserId: buyerUserId,
          log: {
            type: 'out',
            reason: CS_PURCHASE_POINT_LOG_REASON,
            orderId: null,
          },
        },
        {
          amount: plan.pricePoints,
          buckets: ['general'],
          asOf: dbNow,
        },
      )
      if (!charged?.pointLogId) {
        throw conflict('积分扣款未生成有效流水，请重试')
      }

      if (periodGroupId === 0) {
        const group = await tx.customerServicePeriodGroup.create({
          data: { merchantId, status: 'active' },
          select: { id: true },
        })
        periodGroupId = group.id
      }

      // If overriding an active trial, release the `active` partial-unique slot BEFORE inserting new active entitlement.
      if (supersededTrialId !== null) {
        await tx.customerServiceEntitlement.update({
          where: { id: supersededTrialId },
          data: {
            status: 'superseded_by_paid',
            endedAt: dbNow,
            endReason: 'superseded_by_paid',
            forfeitedReplies: { increment: supersededTrialForfeit },
            remainingReplies: 0,
            version: { increment: 1 },
          },
        })
        if (supersededTrialForfeit > 0) {
          await tx.customerServiceQuotaLedger.create({
            data: {
              merchantId,
              entitlementId: supersededTrialId,
              kind: 'expire_forfeit',
              delta: -supersededTrialForfeit,
              remainingAfter: 0,
              createdAt: dbNow,
            },
          })
        }
      }

      const order = await tx.customerServicePurchaseOrder.create({
        data: {
          orderNo: candidateOrderNo,
          merchantId,
          buyerUserId,
          planId: plan.id,
          planCodeSnapshot: plan.code,
          planTypeSnapshot: 'paid',
          planVersionSnapshot: plan.version,
          durationDaysSnapshot: plan.durationDays,
          includedRepliesSnapshot: plan.includedReplies,
          pricePointsSnapshot: plan.pricePoints,
          status: 'completed',
          idempotencyKey,
          requestPayloadHash: payloadHash,
          chargePointLogId: charged.pointLogId,
          chargedPoints: plan.pricePoints,
          refundedPoints: 0,
        },
      })

      const entitlement = await tx.customerServiceEntitlement.create({
        data: {
          merchantId,
          periodGroupId,
          purchaseOrderId: order.id,
          planType: 'paid',
          status: entitlementStatus,
          startsAt,
          originalEndsAt,
          endsAt: originalEndsAt,
          includedReplies: plan.includedReplies,
          remainingReplies: plan.includedReplies,
        },
      })

      await tx.customerServiceQuotaLedger.create({
        data: {
          merchantId,
          entitlementId: entitlement.id,
          kind: 'grant',
          delta: plan.includedReplies,
          remainingAfter: plan.includedReplies,
          createdAt: dbNow,
        },
      })

      // Slot 8 (after Slot 7.5): invalidate any in-flight tasks tied to the superseded trial entitlement.
      if (supersededTrialId !== null) {
        await discardActiveTasksForMerchantInTx(tx, merchantId, 'entitlement_superseded_by_paid', dbNow)
      }

      return {
        replayed: false,
        order: formatMerchantPurchaseOrder(order),
        entitlement: formatEntitlementSummary(entitlement),
      }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('并发购买冲突，请刷新后重试')
    }
    throw err
  }
}

/**
 * One-time free trial claim per shop (no prior trial and no prior paid order).
 * Zero wallet calls; enforces identical Slot 2 SH -> 3 SH -> 4 SH -> 6 EX -> 7 EX order and S2 sequence.
 */
export async function claimFreeTrial(
  merchantId: number,
  buyerUserId: number,
  idempotencyKey: string,
  input: ClaimTrialPlanInput,
) {
  const payloadHash = canonicalBillingHash({
    op: 'claim_trial',
    planId: input.planId,
    expectedPlanVersion: input.expectedPlanVersion,
  })
  const candidateOrderNo = businessNumber('MNCS')

  try {
    return await prisma.$transaction(async (tx) => {
      await lockPlatformAiConfigShared(tx) // Slot 2 SH
      await lockAccountGovernanceSharedAsc(tx, [buyerUserId]) // Slot 3 SH
      await lockMerchantRowShared(tx, merchantId) // Slot 4 SH

      // S2 Step 1: Identity & active unbanned owner check.
      const merchant = await assertActiveOwnerInTx(tx, merchantId, buyerUserId)

      await lockCsBillingMerchant(tx, merchantId) // Slot 6 EX

      // S2 Step 2: Replay BEFORE hard-disable / plan version checks (`P1-09` immutable snapshot).
      const existingOrder = await tx.customerServicePurchaseOrder.findUnique({
        where: { merchantId_idempotencyKey: { merchantId, idempotencyKey } },
        include: { entitlement: true },
      })
      if (existingOrder) {
        if (existingOrder.requestPayloadHash !== payloadHash) {
          throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同的试用请求参数')
        }
        return reconstructInitialPurchaseReplayInTx(tx, existingOrder)
      }

      // S2 Step 3: Process-level hard kill-switch.
      if (isAiOutboundHardDisabled()) {
        throw csAiHardDisabled('AI 客服已由进程级硬熔断暂停，暂不开放免费试用领取')
      }

      // S2 Step 4: Delivery eligibility + plan validation.
      const [runtime, trialMode, preSalesMode, plan] = await Promise.all([
        getAiRuntimeConfig(tx),
        getCsRolloutMode('csTrialMode', tx),
        getCsRolloutMode('csPreSalesMode', tx),
        tx.customerServicePlan.findUnique({ where: { id: input.planId } }),
      ])

      const aiReady = aiCustomerServiceEnabled(runtime)
        && isRolloutModeCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
      const rolloutAllowed =
        isRolloutModeCoveringMerchant(trialMode, merchant.customerServiceAiPilot)
        && isRolloutModeCoveringMerchant(preSalesMode, merchant.customerServiceAiPilot)
      if (!aiReady || !rolloutAllowed) {
        throw conflict('当前店铺暂未开放免费试用领取资格')
      }

      if (!plan) throw notFound('套餐不存在')
      if (plan.planType !== 'trial' || plan.pricePoints !== 0) {
        throw badRequest('请选择有效的免费试用套餐')
      }
      if (plan.status !== 'active') {
        throw new HttpError(409, 'CHECKOUT_CHANGED', '该试用套餐已停用，请刷新后重试')
      }
      if (plan.version !== input.expectedPlanVersion) {
        throw new HttpError(409, 'CHECKOUT_CHANGED', '试用套餐内容已更新，请刷新后重新确认')
      }

      const lifecycle = await advanceMerchantLifecycleInTx(tx, merchantId)
      const dbNow = lifecycle.dbNow

      // Strictly one-time trial: reject if shop has ANY prior trial OR paid purchase order.
      const priorOrder = await tx.customerServicePurchaseOrder.findFirst({
        where: { merchantId },
        select: { id: true, planTypeSnapshot: true },
      })
      if (priorOrder) {
        throw conflict(
          priorOrder.planTypeSnapshot === 'trial'
            ? '该店铺已领取过免费试用，每店仅限一次'
            : '该店铺已有付费客服购买记录，无法再领取免费试用',
        )
      }

      const group = await tx.customerServicePeriodGroup.create({
        data: { merchantId, status: 'active' },
        select: { id: true },
      })

      const order = await tx.customerServicePurchaseOrder.create({
        data: {
          orderNo: candidateOrderNo,
          merchantId,
          buyerUserId,
          planId: plan.id,
          planCodeSnapshot: plan.code,
          planTypeSnapshot: 'trial',
          planVersionSnapshot: plan.version,
          durationDaysSnapshot: plan.durationDays,
          includedRepliesSnapshot: plan.includedReplies,
          pricePointsSnapshot: 0,
          status: 'completed',
          idempotencyKey,
          requestPayloadHash: payloadHash,
          chargePointLogId: null,
          chargedPoints: 0,
          refundedPoints: 0,
        },
      })

      const endsAt = new Date(dbNow.getTime() + plan.durationDays * DAY_MS)
      const entitlement = await tx.customerServiceEntitlement.create({
        data: {
          merchantId,
          periodGroupId: group.id,
          purchaseOrderId: order.id,
          planType: 'trial',
          status: 'active',
          startsAt: dbNow,
          originalEndsAt: endsAt,
          endsAt,
          includedReplies: plan.includedReplies,
          remainingReplies: plan.includedReplies,
        },
      })

      await tx.customerServiceQuotaLedger.create({
        data: {
          merchantId,
          entitlementId: entitlement.id,
          kind: 'grant',
          delta: plan.includedReplies,
          remainingAfter: plan.includedReplies,
          createdAt: dbNow,
        },
      })

      return {
        replayed: false,
        order: formatMerchantPurchaseOrder(order),
        entitlement: formatEntitlementSummary(entitlement),
      }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('该店铺已领取过免费试用或存在并发冲突')
    }
    throw err
  }
}
