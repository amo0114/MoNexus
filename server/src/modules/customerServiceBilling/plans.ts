import { Prisma } from '@prisma/client'
import { lockPlatformAiConfigExclusive, readDbClockTimestamp } from '../../lib/csLocks.js'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { aiCustomerServiceEnabled, getAiRuntimeConfig, isAiOutboundHardDisabled } from '../../lib/ai/runtimeConfig.js'
import { getCsRolloutMode, isRolloutModeCoveringMerchant } from '../../lib/systemConfig.js'
import { readMerchantActiveServicePeriod } from './readEntitlement.js'
import type { CreatePlanInput, UpdatePlanInput } from './schema.js'

export async function listAdminPlans(filters: { status?: string; planType?: string }) {
  return prisma.customerServicePlan.findMany({
    where: {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.planType ? { planType: filters.planType } : {}),
    },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  })
}

export async function getAdminPlan(planId: number) {
  const plan = await prisma.customerServicePlan.findUnique({ where: { id: planId } })
  if (!plan) throw notFound('套餐不存在')
  return plan
}

/**
 * Create a CS plan under Slot 2 EX (20261008) so plan catalog mutations
 * serialize cleanly against concurrent merchant purchases (Slot 2 SH).
 */
export async function createAdminPlan(adminUserId: number, input: CreatePlanInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockPlatformAiConfigExclusive(tx)
      const existing = await tx.customerServicePlan.findUnique({
        where: { code: input.code },
        select: { id: true },
      })
      if (existing) throw conflict('套餐编码已存在')

      const created = await tx.customerServicePlan.create({
        data: {
          code: input.code,
          label: input.label,
          planType: input.planType,
          durationDays: input.durationDays,
          includedReplies: input.includedReplies,
          pricePoints: input.pricePoints,
          sortOrder: input.sortOrder,
          status: input.status,
          version: 1,
          createdByUserId: adminUserId,
          updatedByUserId: adminUserId,
        },
      })

      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '创建付费客服套餐',
          targetType: 'customerServicePlan',
          targetId: created.id,
          detail: JSON.stringify({
            code: created.code,
            planType: created.planType,
            durationDays: created.durationDays,
            includedReplies: created.includedReplies,
            pricePoints: created.pricePoints,
            status: created.status,
            version: created.version,
          }),
        },
      })

      return created
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('套餐编码已存在')
    }
    throw err
  }
}

export async function updateAdminPlan(adminUserId: number, planId: number, input: UpdatePlanInput) {
  return prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    await tx.$queryRaw`SELECT "id" FROM "CustomerServicePlan" WHERE "id" = ${planId} FOR UPDATE`

    const existing = await tx.customerServicePlan.findUnique({ where: { id: planId } })
    if (!existing) throw notFound('套餐不存在')

    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw conflict('套餐版本已变更，请刷新后重试')
    }

    const nextPricePoints = input.pricePoints ?? existing.pricePoints
    if (existing.planType === 'trial' && nextPricePoints !== 0) {
      throw badRequest('免费试用套餐积分价格必须为 0')
    }
    if (existing.planType === 'paid' && nextPricePoints <= 0) {
      throw badRequest('付费套餐积分价格必须为正整数')
    }

    const updated = await tx.customerServicePlan.update({
      where: { id: planId },
      data: {
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.durationDays !== undefined ? { durationDays: input.durationDays } : {}),
        ...(input.includedReplies !== undefined ? { includedReplies: input.includedReplies } : {}),
        ...(input.pricePoints !== undefined ? { pricePoints: input.pricePoints } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        version: { increment: 1 },
        updatedByUserId: adminUserId,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '更新付费客服套餐',
        targetType: 'customerServicePlan',
        targetId: updated.id,
        detail: JSON.stringify({
          code: updated.code,
          previousVersion: existing.version,
          version: updated.version,
          durationDays: updated.durationDays,
          includedReplies: updated.includedReplies,
          pricePoints: updated.pricePoints,
          status: updated.status,
        }),
      },
    })

    return updated
  })
}

export async function setAdminPlanStatus(adminUserId: number, planId: number, status: 'active' | 'inactive') {
  return prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)
    await tx.$queryRaw`SELECT "id" FROM "CustomerServicePlan" WHERE "id" = ${planId} FOR UPDATE`

    const existing = await tx.customerServicePlan.findUnique({ where: { id: planId } })
    if (!existing) throw notFound('套餐不存在')
    if (existing.status === status) return existing

    const updated = await tx.customerServicePlan.update({
      where: { id: planId },
      data: {
        status,
        version: { increment: 1 },
        updatedByUserId: adminUserId,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: status === 'active' ? '上架付费客服套餐' : '下架付费客服套餐',
        targetType: 'customerServicePlan',
        targetId: updated.id,
        detail: JSON.stringify({
          code: updated.code,
          previousStatus: existing.status,
          status: updated.status,
          version: updated.version,
        }),
      },
    })

    return updated
  })
}

/**
 * Merchant owner's formal read-only view of purchasable active CS plans
 * (gives clients authoritative `planId`, `version`, `pricePoints` plus current eligibility).
 */
export async function listMerchantPurchasablePlans(merchantId: number) {
  const [merchant, plans, runtime, preSalesMode, trialMode, paidMode, existingOrders, dbNow] = await Promise.all([
    prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, status: true, customerServiceAiPilot: true },
    }),
    prisma.customerServicePlan.findMany({
      where: { status: 'active' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        label: true,
        planType: true,
        durationDays: true,
        includedReplies: true,
        pricePoints: true,
        version: true,
        sortOrder: true,
      },
    }),
    getAiRuntimeConfig(),
    getCsRolloutMode('csPreSalesMode'),
    getCsRolloutMode('csTrialMode'),
    getCsRolloutMode('csPaidPurchaseMode'),
    prisma.customerServicePurchaseOrder.findFirst({
      where: { merchantId },
      select: { id: true },
    }),
    readDbClockTimestamp(prisma),
  ])

  if (!merchant) throw notFound('商家不存在')

  const activePeriod = await readMerchantActiveServicePeriod(prisma, merchantId, dbNow)
  // Exclude any `scheduled` row that is ALREADY logically active (`startsAt <= dbNow < endsAt`,
  // cron not yet run) so merchants can renew immediately once B takes over (`P2-02`).
  const scheduled = activePeriod?.hasEffectiveActiveService
    ? await prisma.customerServiceEntitlement.findFirst({
        where: {
          merchantId,
          periodGroupId: activePeriod.periodGroupId,
          status: 'scheduled',
          ...(activePeriod.activeEntitlement ? { id: { not: activePeriod.activeEntitlement.id } } : {}),
          startsAt: { gt: dbNow },
          endsAt: { gt: dbNow },
        },
        select: { id: true },
      })
    : null

  const hardDisabled = isAiOutboundHardDisabled()
  const aiReady = aiCustomerServiceEnabled(runtime)
    && isRolloutModeCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
  const preSalesCovered = isRolloutModeCoveringMerchant(preSalesMode, merchant.customerServiceAiPilot)
  const trialCovered = isRolloutModeCoveringMerchant(trialMode, merchant.customerServiceAiPilot)
  const paidCovered = isRolloutModeCoveringMerchant(paidMode, merchant.customerServiceAiPilot)

  return {
    plans,
    eligibility: {
      aiOutboundHardDisabled: hardDisabled,
      trialEligible:
        !hardDisabled
        && merchant.status === 'active'
        && aiReady
        && preSalesCovered
        && trialCovered
        && !existingOrders,
      paidPurchaseEligible:
        !hardDisabled
        && merchant.status === 'active'
        && aiReady
        && preSalesCovered
        && paidCovered
        && !scheduled,
      hasActiveService: Boolean(activePeriod?.hasEffectiveActiveService),
      activePlanType: activePeriod?.activeEntitlement?.planType ?? null,
      hasScheduledEntitlement: Boolean(scheduled),
      hasOrderHistory: Boolean(existingOrders),
    },
  }
}
