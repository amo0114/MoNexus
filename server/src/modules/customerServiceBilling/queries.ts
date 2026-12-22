import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { readMerchantConsumptionHealth } from './consumptionHealth.js'
import { formatEntitlementSummary, formatMerchantPurchaseOrder } from './purchase.js'
import { readMerchantActiveServicePeriod, readPeriodGroupLogicalStatesBatch } from './readEntitlement.js'

export async function listMerchantOrders(
  merchantId: number,
  query: { page: number; pageSize: number; status?: string },
) {
  const where = {
    merchantId,
    ...(query.status ? { status: query.status } : {}),
  }
  const [total, items] = await Promise.all([
    prisma.customerServicePurchaseOrder.count({ where }),
    prisma.customerServicePurchaseOrder.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: { entitlement: true },
    }),
  ])

  return {
    items: items.map((o) => ({
      ...formatMerchantPurchaseOrder(o),
      entitlement: o.entitlement ? formatEntitlementSummary(o.entitlement) : null,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getMerchantOrderByNo(merchantId: number, orderNo: string) {
  const order = await prisma.customerServicePurchaseOrder.findUnique({
    where: { orderNo },
    include: {
      entitlement: true,
      outageCompensations: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          outageEventId: true,
          bonusDays: true,
          bonusReplies: true,
          previousEndsAt: true,
          newEndsAt: true,
          reason: true,
          createdAt: true,
        },
      },
    },
  })
  // Anti-enumeration: non-existent or cross-shop order ALWAYS returns 404.
  if (!order || order.merchantId !== merchantId) {
    throw notFound('购买单不存在')
  }
  return {
    ...formatMerchantPurchaseOrder(order),
    entitlement: order.entitlement ? formatEntitlementSummary(order.entitlement) : null,
    outageCompensations: order.outageCompensations,
  }
}

export async function listMerchantEntitlements(
  merchantId: number,
  query: { page: number; pageSize: number; status?: string },
) {
  const dbNow = await readDbClockTimestamp(prisma)
  const where = {
    merchantId,
    ...(query.status ? { status: query.status } : {}),
  }
  const [total, items, activePeriod, consumptionHealth] = await Promise.all([
    prisma.customerServiceEntitlement.count({ where }),
    prisma.customerServiceEntitlement.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        purchaseOrder: {
          select: { orderNo: true, planCodeSnapshot: true, status: true },
        },
      },
    }),
    readMerchantActiveServicePeriod(prisma, merchantId, dbNow),
    readMerchantConsumptionHealth(prisma, merchantId, dbNow),
  ])

  const groupStates = await readPeriodGroupLogicalStatesBatch(
    prisma,
    items.map((i) => i.periodGroupId),
    dbNow,
  )

  return {
    items: items.map((e) => ({
      ...formatEntitlementSummary(e),
      orderNo: e.purchaseOrder.orderNo,
      planCode: e.purchaseOrder.planCodeSnapshot,
      orderStatus: e.purchaseOrder.status,
      periodGroupLogicalStatus: groupStates.get(e.periodGroupId)?.logicalStatus ?? null,
    })),
    activePeriod: activePeriod
      ? {
          periodGroupId: activePeriod.periodGroupId,
          logicalStatus: activePeriod.logicalStatus,
          hasEffectiveActiveService: activePeriod.hasEffectiveActiveService,
          activeEntitlementId: activePeriod.activeEntitlement?.id ?? null,
          evaluatedAt: activePeriod.evaluatedAt,
        }
      : null,
    consumptionHealth,
    total,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getMerchantEntitlementById(merchantId: number, entitlementId: number) {
  const dbNow = await readDbClockTimestamp(prisma)
  const entitlement = await prisma.customerServiceEntitlement.findUnique({
    where: { id: entitlementId },
    include: {
      purchaseOrder: {
        select: { orderNo: true, planCodeSnapshot: true, status: true, chargedPoints: true, refundedPoints: true },
      },
      outageCompensations: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          outageEventId: true,
          bonusDays: true,
          bonusReplies: true,
          previousEndsAt: true,
          newEndsAt: true,
          reason: true,
          createdAt: true,
        },
      },
    },
  })
  // Anti-enumeration: non-existent or cross-shop entitlement ALWAYS returns 404.
  if (!entitlement || entitlement.merchantId !== merchantId) {
    throw notFound('服务期权益不存在')
  }

  const groupStates = await readPeriodGroupLogicalStatesBatch(prisma, [entitlement.periodGroupId], dbNow)
  const groupState = groupStates.get(entitlement.periodGroupId) ?? null

  return {
    ...formatEntitlementSummary(entitlement),
    orderNo: entitlement.purchaseOrder.orderNo,
    planCode: entitlement.purchaseOrder.planCodeSnapshot,
    orderStatus: entitlement.purchaseOrder.status,
    chargedPoints: entitlement.purchaseOrder.chargedPoints,
    refundedPoints: entitlement.purchaseOrder.refundedPoints,
    periodGroupLogicalStatus: groupState?.logicalStatus ?? null,
    effectiveServiceEndedAt: groupState?.effectiveServiceEndedAt ?? null,
    effectiveGraceCloseAt: groupState?.effectiveGraceCloseAt ?? null,
    outageCompensations: entitlement.outageCompensations,
  }
}

export async function listMerchantQuotaLedger(
  merchantId: number,
  query: { page: number; pageSize: number; entitlementId?: number; kind?: string },
) {
  if (query.entitlementId !== undefined) {
    const ent = await prisma.customerServiceEntitlement.findUnique({
      where: { id: query.entitlementId },
      select: { merchantId: true },
    })
    if (!ent || ent.merchantId !== merchantId) {
      throw notFound('服务期权益不存在')
    }
  }

  const where = {
    merchantId,
    ...(query.entitlementId !== undefined ? { entitlementId: query.entitlementId } : {}),
    ...(query.kind ? { kind: query.kind } : {}),
  }

  const [total, items] = await Promise.all([
    prisma.customerServiceQuotaLedger.count({ where }),
    prisma.customerServiceQuotaLedger.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ])

  return { items, total, page: query.page, pageSize: query.pageSize }
}

export async function listAdminOrders(query: {
  page: number
  pageSize: number
  merchantId?: number
  status?: string
  planType?: string
}) {
  const where = {
    ...(query.merchantId !== undefined ? { merchantId: query.merchantId } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.planType ? { planTypeSnapshot: query.planType } : {}),
  }
  const [total, items] = await Promise.all([
    prisma.customerServicePurchaseOrder.count({ where }),
    prisma.customerServicePurchaseOrder.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        merchant: { select: { id: true, name: true, status: true } },
        entitlement: true,
      },
    }),
  ])
  return {
    items: items.map((o) => ({
      ...formatMerchantPurchaseOrder(o),
      buyerUserId: o.buyerUserId,
      adjustmentByUserId: o.adjustmentByUserId,
      merchant: o.merchant,
      entitlement: o.entitlement ? formatEntitlementSummary(o.entitlement) : null,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getAdminOrderByNo(orderNo: string) {
  const order = await prisma.customerServicePurchaseOrder.findUnique({
    where: { orderNo },
    include: {
      merchant: { select: { id: true, name: true, status: true, userId: true } },
      entitlement: true,
      outageCompensations: { orderBy: { createdAt: 'desc' } },
    },
  })
  if (!order) throw notFound('购买单不存在')
  return {
    ...formatMerchantPurchaseOrder(order),
    buyerUserId: order.buyerUserId,
    adjustmentByUserId: order.adjustmentByUserId,
    merchant: order.merchant,
    entitlement: order.entitlement ? formatEntitlementSummary(order.entitlement) : null,
    outageCompensations: order.outageCompensations.map((c) => ({
      id: c.id,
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
    })),
  }
}

export async function listAdminEntitlements(query: {
  page: number
  pageSize: number
  merchantId?: number
  status?: string
  planType?: string
}) {
  const dbNow = await readDbClockTimestamp(prisma)
  const where = {
    ...(query.merchantId !== undefined ? { merchantId: query.merchantId } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.planType ? { planType: query.planType } : {}),
  }
  const [total, items] = await Promise.all([
    prisma.customerServiceEntitlement.count({ where }),
    prisma.customerServiceEntitlement.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        merchant: { select: { id: true, name: true, status: true } },
        purchaseOrder: { select: { orderNo: true, planCodeSnapshot: true, status: true } },
      },
    }),
  ])
  const groupStates = await readPeriodGroupLogicalStatesBatch(
    prisma,
    items.map((i) => i.periodGroupId),
    dbNow,
  )
  return {
    items: items.map((e) => ({
      ...formatEntitlementSummary(e),
      merchant: e.merchant,
      orderNo: e.purchaseOrder.orderNo,
      planCode: e.purchaseOrder.planCodeSnapshot,
      orderStatus: e.purchaseOrder.status,
      periodGroupLogicalStatus: groupStates.get(e.periodGroupId)?.logicalStatus ?? null,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getAdminEntitlementById(entitlementId: number) {
  const dbNow = await readDbClockTimestamp(prisma)
  const entitlement = await prisma.customerServiceEntitlement.findUnique({
    where: { id: entitlementId },
    include: {
      merchant: { select: { id: true, name: true, status: true } },
      purchaseOrder: { select: { orderNo: true, planCodeSnapshot: true, status: true, chargedPoints: true, refundedPoints: true } },
      outageCompensations: { orderBy: { createdAt: 'desc' } },
    },
  })
  if (!entitlement) throw notFound('服务期权益不存在')
  const groupStates = await readPeriodGroupLogicalStatesBatch(prisma, [entitlement.periodGroupId], dbNow)
  const groupState = groupStates.get(entitlement.periodGroupId) ?? null
  return {
    ...formatEntitlementSummary(entitlement),
    merchant: entitlement.merchant,
    orderNo: entitlement.purchaseOrder.orderNo,
    planCode: entitlement.purchaseOrder.planCodeSnapshot,
    orderStatus: entitlement.purchaseOrder.status,
    chargedPoints: entitlement.purchaseOrder.chargedPoints,
    refundedPoints: entitlement.purchaseOrder.refundedPoints,
    periodGroupLogicalStatus: groupState?.logicalStatus ?? null,
    effectiveServiceEndedAt: groupState?.effectiveServiceEndedAt ?? null,
    effectiveGraceCloseAt: groupState?.effectiveGraceCloseAt ?? null,
    outageCompensations: entitlement.outageCompensations.map((c) => ({
      id: c.id,
      outageEventId: c.outageEventId,
      bonusDays: c.bonusDays,
      bonusReplies: c.bonusReplies,
      previousEndsAt: c.previousEndsAt,
      newEndsAt: c.newEndsAt,
      reason: c.reason,
      adminUserId: c.adminUserId,
      createdAt: c.createdAt,
    })),
  }
}

export async function listAdminQuotaLedger(query: {
  page: number
  pageSize: number
  merchantId?: number
  entitlementId?: number
  kind?: string
}) {
  const where = {
    ...(query.merchantId !== undefined ? { merchantId: query.merchantId } : {}),
    ...(query.entitlementId !== undefined ? { entitlementId: query.entitlementId } : {}),
    ...(query.kind ? { kind: query.kind } : {}),
  }
  const [total, items] = await Promise.all([
    prisma.customerServiceQuotaLedger.count({ where }),
    prisma.customerServiceQuotaLedger.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ])
  return { items, total, page: query.page, pageSize: query.pageSize }
}

export async function listAdminCsMerchants(query: {
  page: number
  pageSize: number
  pilot?: 'true' | 'false'
  search?: string
}) {
  const dbNow = await readDbClockTimestamp(prisma)
  const where = {
    ...(query.pilot !== undefined ? { customerServiceAiPilot: query.pilot === 'true' } : {}),
    ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
  }
  const [total, merchants] = await Promise.all([
    prisma.merchant.count({ where }),
    prisma.merchant.findMany({
      where,
      orderBy: { id: 'asc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true,
        userId: true,
        name: true,
        status: true,
        customerServiceAiPilot: true,
        csConfig: {
          select: {
            preSalesEnabled: true,
            preSalesAiEnabled: true,
            afterSalesAiEnabled: true,
            aiPaused: true,
            activeKnowledgeVersionId: true,
            authEpoch: true,
          },
        },
      },
    }),
  ])

  const items = await Promise.all(
    merchants.map(async (m) => {
      const activePeriod = await readMerchantActiveServicePeriod(prisma, m.id, dbNow)
      return {
        merchantId: m.id,
        ownerUserId: m.userId,
        shopName: m.name,
        status: m.status,
        customerServiceAiPilot: m.customerServiceAiPilot,
        config: m.csConfig,
        activeService: activePeriod
          ? {
              periodGroupId: activePeriod.periodGroupId,
              logicalStatus: activePeriod.logicalStatus,
              entitlementId: activePeriod.activeEntitlement?.id ?? null,
              planType: activePeriod.activeEntitlement?.planType ?? null,
              endsAt: activePeriod.activeEntitlement?.endsAt ?? null,
              remainingReplies: activePeriod.activeEntitlement?.remainingReplies ?? 0,
            }
          : null,
      }
    }),
  )

  return { items, total, page: query.page, pageSize: query.pageSize }
}

export async function getAdminCsMerchantDetail(merchantId: number) {
  const dbNow = await readDbClockTimestamp(prisma)
  const merchant = await prisma.merchant.findUnique({
    where: { id: merchantId },
    select: {
      id: true,
      userId: true,
      name: true,
      status: true,
      customerServiceAiPilot: true,
      csConfig: {
        select: {
          preSalesEnabled: true,
          preSalesAiEnabled: true,
          afterSalesAiEnabled: true,
          aiPaused: true,
          aiGraceDelaySec: true,
          activeKnowledgeVersionId: true,
          authEpoch: true,
          updatedAt: true,
        },
      },
    },
  })
  if (!merchant) throw notFound('商家不存在')

  const [activePeriod, recentOrders, entitlements] = await Promise.all([
    readMerchantActiveServicePeriod(prisma, merchantId, dbNow),
    prisma.customerServicePurchaseOrder.findMany({
      where: { merchantId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    }),
    prisma.customerServiceEntitlement.findMany({
      where: { merchantId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    }),
  ])

  return {
    merchantId: merchant.id,
    ownerUserId: merchant.userId,
    shopName: merchant.name,
    status: merchant.status,
    customerServiceAiPilot: merchant.customerServiceAiPilot,
    config: merchant.csConfig,
    activeService: activePeriod
      ? {
          periodGroupId: activePeriod.periodGroupId,
          logicalStatus: activePeriod.logicalStatus,
          activeEntitlement: activePeriod.activeEntitlement,
        }
      : null,
    recentOrders: recentOrders.map(formatMerchantPurchaseOrder),
    entitlements: entitlements.map(formatEntitlementSummary),
  }
}
