import { Router } from 'express'
import {
  authenticate,
  requireActiveUser,
  requireAdmin,
  requireAdminMfa,
  requireMerchant,
} from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import * as controller from './controller.js'
import {
  adminObservabilityQuerySchema,
  claimTrialPlanSchema,
  createPlanSchema,
  csEntitlementIdParamSchema,
  csMerchantIdParamSchema,
  csOrderNoParamSchema,
  csPlanIdParamSchema,
  listAdminMerchantsQuerySchema,
  listEntitlementsQuerySchema,
  listMerchantEntitlementsQuerySchema,
  listMerchantOrdersQuerySchema,
  listMerchantQuotaLedgerQuerySchema,
  listOrdersQuerySchema,
  listPlansQuerySchema,
  listQuotaLedgerQuerySchema,
  outageCompensationSchema,
  purchasePaidPlanSchema,
  refundAdjustmentSchema,
  updateMerchantPilotSchema,
  updatePlanSchema,
  updateRolloutSchema,
} from './schema.js'

/**
 * Mounted at `/api/merchant/customer-service` AFTER `merchantRoutes` and BEFORE
 * `merchantCsConfigRouter` / `merchantPromotionRouter` so suspended owners can
 * reach their whitelisted read-only `/orders*` and `/entitlements*` routes.
 */
export const merchantCsBillingRouter = Router()
merchantCsBillingRouter.use(authenticate, requireActiveUser)
merchantCsBillingRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

// Suspended-safe read-only reconciliation endpoints (owner active OR suspended; staff -> 403; cross-shop -> 404).
merchantCsBillingRouter.get(
  '/orders',
  validate({ query: listMerchantOrdersQuerySchema }),
  controller.merchantListOrders,
)
merchantCsBillingRouter.get(
  '/orders/:orderNo',
  validate({ params: csOrderNoParamSchema }),
  controller.merchantGetOrder,
)
merchantCsBillingRouter.get(
  '/entitlements',
  validate({ query: listMerchantEntitlementsQuerySchema }),
  controller.merchantListEntitlements,
)
merchantCsBillingRouter.get(
  '/entitlements/:id',
  validate({ params: csEntitlementIdParamSchema }),
  controller.merchantGetEntitlement,
)

// Active-owner-only billing routes.
merchantCsBillingRouter.get('/plans', requireMerchant, controller.merchantListPlans)
merchantCsBillingRouter.get(
  '/quota-ledger',
  requireMerchant,
  validate({ query: listMerchantQuotaLedgerQuerySchema }),
  controller.merchantListQuotaLedger,
)
merchantCsBillingRouter.post(
  '/purchase',
  requireMerchant,
  validate(purchasePaidPlanSchema),
  controller.merchantPurchasePlan,
)
merchantCsBillingRouter.post(
  '/trial',
  requireMerchant,
  validate(claimTrialPlanSchema),
  controller.merchantClaimTrial,
)

/**
 * Mounted at `/api/admin/customer-service` BEFORE `adminRoutes`.
 * Every route is explicitly mapped in `adminAuthorization/routesPolicy.ts`.
 */
export const adminCsBillingRouter = Router()
adminCsBillingRouter.use(authenticate, requireActiveUser, requireAdmin, requireAdminMfa)
adminCsBillingRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

adminCsBillingRouter.get('/plans', validate({ query: listPlansQuerySchema }), controller.adminListPlans)
adminCsBillingRouter.get('/plans/:id', validate({ params: csPlanIdParamSchema }), controller.adminGetPlan)
adminCsBillingRouter.post('/plans', validate(createPlanSchema), controller.adminCreatePlan)
adminCsBillingRouter.put(
  '/plans/:id',
  validate({ params: csPlanIdParamSchema, body: updatePlanSchema }),
  controller.adminUpdatePlan,
)
adminCsBillingRouter.patch(
  '/plans/:id',
  validate({ params: csPlanIdParamSchema, body: updatePlanSchema }),
  controller.adminUpdatePlan,
)
adminCsBillingRouter.post(
  '/plans/:id/activate',
  validate({ params: csPlanIdParamSchema }),
  controller.adminActivatePlan,
)
adminCsBillingRouter.post(
  '/plans/:id/deactivate',
  validate({ params: csPlanIdParamSchema }),
  controller.adminDeactivatePlan,
)

adminCsBillingRouter.get('/rollout', controller.adminGetRollout)
adminCsBillingRouter.put('/rollout', validate(updateRolloutSchema), controller.adminUpdateRollout)

adminCsBillingRouter.get('/orders', validate({ query: listOrdersQuerySchema }), controller.adminListOrders)
adminCsBillingRouter.get('/orders/:orderNo', validate({ params: csOrderNoParamSchema }), controller.adminGetOrder)
adminCsBillingRouter.post(
  '/orders/:orderNo/refund-adjustment',
  validate({ params: csOrderNoParamSchema, body: refundAdjustmentSchema }),
  controller.adminRefundAdjustment,
)
adminCsBillingRouter.post(
  '/orders/:orderNo/outage-compensation',
  validate({ params: csOrderNoParamSchema, body: outageCompensationSchema }),
  controller.adminOutageCompensation,
)

adminCsBillingRouter.get(
  '/entitlements',
  validate({ query: listEntitlementsQuerySchema }),
  controller.adminListEntitlements,
)
adminCsBillingRouter.get(
  '/entitlements/:id',
  validate({ params: csEntitlementIdParamSchema }),
  controller.adminGetEntitlement,
)
adminCsBillingRouter.get(
  '/quota-ledger',
  validate({ query: listQuotaLedgerQuerySchema }),
  controller.adminListQuotaLedger,
)

adminCsBillingRouter.get(
  '/merchants',
  validate({ query: listAdminMerchantsQuerySchema }),
  controller.adminListMerchants,
)
adminCsBillingRouter.get(
  '/merchants/:merchantId',
  validate({ params: csMerchantIdParamSchema }),
  controller.adminGetMerchant,
)
adminCsBillingRouter.put(
  '/merchants/:merchantId/pilot',
  validate({ params: csMerchantIdParamSchema, body: updateMerchantPilotSchema }),
  controller.adminSetMerchantPilot,
)
adminCsBillingRouter.get(
  '/observability',
  validate({ query: adminObservabilityQuerySchema }),
  controller.adminGetObservability,
)
