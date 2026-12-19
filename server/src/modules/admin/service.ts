import { prisma } from '../../lib/prisma.js'
import { businessDayRange } from '../../lib/businessTime.js'
import { badRequest } from '../../lib/httpError.js'
import { isProtectedCsRolloutConfigKey, listSystemConfigs, updateSystemConfig as saveSystemConfig } from '../../lib/systemConfig.js'


export async function getStats() {
  const todayRange = businessDayRange()

  const [
    userCount,
    orderCount,
    pointSums,
    todayOrders,
    todayCheckins,
    productCount,
    availableInventory,
    subsidyRows,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.order.count(),
    prisma.pointAccount.aggregate({
      _sum: {
        balance: true,
        generalBalance: true,
        checkinBalance: true,
        frozenBalance: true,
        generalFrozen: true,
        checkinFrozen: true,
      },
    }),
    prisma.order.count({ where: { createdAt: todayRange } }),
    prisma.checkinRecord.count({ where: { createdAt: todayRange } }),
    prisma.product.count({ where: { status: 'active' } }),
    prisma.inventoryItem.count({ where: { status: 'available' } }),
    prisma.$queryRaw<
      Array<{
        held: bigint
        consumed: bigint
        refunded: bigint
      }>
    >`
      SELECT
        COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' THEN a."frozenDelta" ELSE 0 END), 0)::bigint AS "held",
        COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' AND wo."kind" IN ('spend', 'capture') THEN a."consumedDelta" ELSE 0 END), 0)::bigint AS "consumed",
        COALESCE(SUM(CASE WHEN l."bucket" = 'checkin' AND wo."kind" = 'refund' THEN -a."consumedDelta" ELSE 0 END), 0)::bigint AS "refunded"
      FROM "WalletAllocation" a
      INNER JOIN "WalletOperation" wo ON wo."id" = a."operationId"
      INNER JOIN "Order" o ON wo."sourceKind" = 'order' AND wo."sourceId" = o."id"::text AND o."checkinPointsUsed" > 0
      INNER JOIN "PointLot" l ON l."id" = a."lotId"`,
  ])

  const subsidy = subsidyRows[0]
  const heldSubsidy = Math.max(0, Number(subsidy?.held ?? 0n))
  const consumedSubsidy = Math.max(0, Number(subsidy?.consumed ?? 0n))
  const refundedSubsidy = Math.max(0, Number(subsidy?.refunded ?? 0n))
  const totalBalance = pointSums._sum.balance ?? 0
  const checkinPoints = pointSums._sum.checkinBalance ?? 0
  const generalPoints = Math.max(0, totalBalance - checkinPoints)

  return {
    users: userCount,
    orders: orderCount,
    totalPoints: totalBalance,
    generalPoints,
    checkinPoints,
    frozenPoints: pointSums._sum.frozenBalance ?? 0,
    checkinSubsidy: {
      held: heldSubsidy,
      consumed: consumedSubsidy,
      refunded: refundedSubsidy,
      net: Math.max(0, consumedSubsidy - refundedSubsidy),
    },
    todayOrders,
    todayCheckins,
    productCount,
    availableInventory,
  }
}

export async function listSystemConfig() {
  return listSystemConfigs()
}

export async function updateSystemConfig(adminUserId: number, key: string, value: number) {
  if (isProtectedCsRolloutConfigKey(key)) {
    throw badRequest('该客服开放模式开关受保护，禁止通过通用系统配置接口修改，请使用客服发布控制专用接口')
  }
  return saveSystemConfig(adminUserId, key, value)
}

export {
  listMerchants,
  getMerchantDetail,
  approveMerchant,
  rejectMerchant,
  suspendMerchant,
  setMerchantAgentPilot,
  updateCommission,
} from './merchantAdmin.js'

export { listAllSettlements, batchSettle } from './settlementAdmin.js'

export { archiveAdminProduct, restoreAdminProduct, purgeAdminProduct } from './productLifecycle.js'

export {
  patchAdminOffer,
  archiveAdminOffer,
  restoreAdminOffer,
  makeDefaultAdminOffer,
} from './offerAdmin.js'

export { revokeDeliveryFile, listDeliveryFiles, listDeliveryFileGrants } from './deliveryFileAdmin.js'

export {
  createProduct,
  getProductReadiness,
  publishProduct,
  unpublishProduct,
  updateProduct,
  listAdminProducts,
  deleteAdminProduct,
} from './productAdmin.js'

export {
  previewInventory,
  previewOfferInventory,
  importInventory,
  importOfferInventory,
} from './inventoryAdmin.js'

export {
  listUsers,
  adjustUserPoints,
  banUser,
  unbanUser,
} from './userAdmin.js'

export {
  listAllOrders,
  getOrderDetail,
  resolveOrder,
} from './orderAdmin.js'

export {
  listPointLogs,
  listLogs,
  listAdminLogs,
  getOfferReport,
} from './auditQueries.js'
