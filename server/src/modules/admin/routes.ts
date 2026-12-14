import { httpFulfillmentRoutes } from './httpFulfillmentRoutes.js'
import { paymentSettingsRoutes } from './paymentSettings.js'
import { optionalFulfillmentHandler, optionalFulfillmentStatus, refreshOptionalFulfillment, setOptionalFulfillmentMounted } from '../../bootstrap/optionalFulfillment.js'
import { governanceAdminRoutes } from './governanceRoutes.js'
import { createAnnouncementSchema, updateAnnouncementSchema, listAnnouncementsQuerySchema } from '../announcements/adminSchema.js'
import * as announcementController from '../announcements/adminController.js'
import { Router } from 'express'
import { mailSettingsRoutes } from './mailSettings.js'
import { integrationSettingsRoutes } from './integrationSettings.js'
import { authenticate, requireActiveUser, requireAdmin, requireAdminMfa } from '../../middlewares/auth.js'
import { validate, idParamSchema } from '../../middlewares/validate.js'
import {
  adjustPointsSchema, banUserSchema, createProductSchema, updateProductSchema,
  importInventorySchema, listUsersQuerySchema, listOrdersQuerySchema,
  previewInventorySchema, previewOfferInventorySchema, importOfferInventorySchema, adjustOfferCapacitySchema,
  revokeDeliveryFileSchema,
  listDeliveryFilesQuerySchema, listFileGrantsQuerySchema, offerReportQuerySchema,
  listAdminAuditQuerySchema, listPointLogsQuerySchema,
  listMerchantsQuerySchema, reviewMerchantSchema, updateCommissionSchema, merchantAgentPilotSchema,
  listSettlementsQuerySchema, batchSettleSchema, resolveOrderSchema, fulfillmentReviewSchema,
  previewSettlementsSchema, listSettlementBatchesQuerySchema, listRecoveryCasesQuerySchema, merchantRecoveryActionSchema,
  createAfterSalesSchema, decideAfterSalesSchema, rejectAfterSalesSchema,
  systemConfigKeyParamSchema, updateSystemConfigSchema,
  listAdminProductsQuerySchema, archiveProductSchema, adminOfferPatchSchema,
  mailDeliveryTestSchema,
  abuseOverviewQuerySchema,
  listAbuseReferralsQuerySchema,
  listAbuseRewardsQuerySchema,
  setReferralSuspensionSchema,
  voidAbuseRewardSchema,
} from './schema.js'
import {
  adminReviewsQuerySchema, adminReviewReportsQuerySchema, moderateReviewBodySchema, resolveReviewReportsBodySchema, reviewIdParamsSchema,
} from '../reviews/schema.js'
import { createProductV2Schema, patchProductContentSchema, draftOfferV2WriteSchema } from '../catalog/productV2Schema.js'
import { guestEligibilityActionSchema } from './guestEligibilitySchema.js'
import {
  adminContentSuggestionSchema,
  contentSuggestionAppliedSchema,
  contentSuggestionParamSchema,
} from '../catalog/contentCopilot/schema.js'
import * as controller from './controller.js'
import * as abuseController from './abuseController.js'
import * as storageController from './storageController.js'
import {
  createStorageProviderSchema,
  updateStorageProviderSchema,
} from './storageSchema.js'
import { adminMailTestLimiter } from './mailTestLimiter.js'
import { portableBackupRoutes } from '../portable-backups/routes.js'
import { valuePolicyGovernanceRoutes } from '../valuePolicy/governanceRoutes.js'
// T-CAT-BE-001：分类管理 API。仅挂载子 router——本文件顶部的
// authenticate→requireActiveUser→requireAdmin→requireAdminMfa 链已覆盖其权限边界。
import { categoryAdminRoutes } from '../catalog/adminRoutes.js'
import { categoryApplicationAdminRoutes } from '../catalog/applicationAdminRoutes.js'
import { adminAssuranceRouter } from '../catalog/assurance/routes.js'
import { rechargeAdminRoutes } from '../recharge/adminRoutes.js'
import { getBuildInfo } from './buildInfo.js'
import { aiSettingsRoutes } from './aiSettings.js'
import { createDraftAssistantRouter } from '../catalog/draftAssistant/routes.js'
import { z } from 'zod'
import { platformReport } from '../traffic/controller.js'
import { recommendationReport } from '../recommendationEvents/routes.js'
import { reportQuerySchema } from '../recommendationEvents/schema.js'
import { trafficQuerySchema } from '../traffic/schema.js'
import { supportAdminRoutes } from '../support/routes.js'

const router = Router()

// Sensitive admin network-detail endpoints must emit non-cacheable headers even
// when authentication, MFA, or route-level authorization rejects the request.
router.use(
  [
    '/users/:id/sessions/:sessionId/network',
    '/users/:id/security-events/:eventId/network',
  ],
  (_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
    next()
  },
)

router.use(authenticate, requireActiveUser, requireAdmin, requireAdminMfa)
router.use(governanceAdminRoutes)
router.use('/support-tickets', supportAdminRoutes)

// T-CAT-BE-004（D-CAT-12/13）：新 Offer-first 路径的 URL 参数。
const adminOfferParamSchema = z.object({
  id: z.coerce.number().int().positive('必须是正整数'),
  offerId: z.coerce.number().int().positive('必须是正整数'),
})

router.use(aiSettingsRoutes)
router.use(createDraftAssistantRouter('admin'))
router.use('/portable-backups', portableBackupRoutes)
router.use('/value-policies', valuePolicyGovernanceRoutes)
// T-CAT-BE-001 §7.2：admin product-categories（列表/CRUD/排序/启停/删除）。
router.use('/product-categories', categoryAdminRoutes)
// T-CAT-BE-002 §7.3：管理员分类申请审核（列表/approve/reject，CAS + AdminLog）。
router.use('/category-applications', categoryApplicationAdminRoutes)
router.use(adminAssuranceRouter)
router.use(rechargeAdminRoutes)

router.get('/stats', controller.stats)
router.get('/reports/recommendations', validate({ query: reportQuerySchema }), recommendationReport)
router.get('/reports/traffic', validate({ query: trafficQuerySchema }), platformReport)
router.get('/config', controller.listConfig)
router.get('/system/build-info', getBuildInfo)
router.put('/config/:key', validate({ params: systemConfigKeyParamSchema, body: updateSystemConfigSchema }), controller.updateConfig)
router.get('/audit', validate({ query: listAdminAuditQuerySchema }), controller.audit)
// SPEC-RAP-001: this entire router has already passed authenticate → active
// user → admin role → current MFA session. Keep the abuse surface here rather
// than a separately mounted router so no future route can accidentally omit
// the MFA boundary.
router.get('/abuse/overview', validate({ query: abuseOverviewQuerySchema }), abuseController.overview)
router.get('/abuse/referrals', validate({ query: listAbuseReferralsQuerySchema }), abuseController.referrals)
router.get('/abuse/rewards', validate({ query: listAbuseRewardsQuerySchema }), abuseController.rewards)
router.put(
  '/abuse/users/:id/referral-suspension',
  validate({ params: idParamSchema, body: setReferralSuspensionSchema }),
  abuseController.setReferralSuspension,
)
router.post(
  '/abuse/rewards/:id/void',
  validate({ params: idParamSchema, body: voidAbuseRewardSchema }),
  abuseController.voidReward,
)
// SPEC-OPS-REGMAIL-001：邮件投递运营面。挂在本 router 的
// authenticate→requireActiveUser→requireAdmin→requireAdminMfa 之后即天然受
// MFA 保护；限流器在 body 校验之前，保证畸形请求同样消耗额度（C5）。
router.get('/mail/status', controller.mailStatus)
router.use(mailSettingsRoutes)
router.use('/integrations/http-fulfillment', httpFulfillmentRoutes)
router.use(integrationSettingsRoutes)
router.use(paymentSettingsRoutes)
router.get('/integrations/faka-bridge/plugin', async (_req, res, next) => {
  try {
    await refreshOptionalFulfillment(true)
    res.json(optionalFulfillmentStatus())
  } catch (error) { next(error) }
})
router.put('/integrations/faka-bridge/plugin', validate(z.object({ mounted: z.boolean() }).strict()), async (req, res, next) => {
  try { res.json(await setOptionalFulfillmentMounted(req.body.mounted, req.user!.userId)) }
  catch (error) { next(error) }
})
router.use(optionalFulfillmentHandler('adminRoutes'))
router.post('/mail/test', adminMailTestLimiter, validate(mailDeliveryTestSchema), controller.mailTest)
// SPEC-STORAGE-001：对象存储控制台（MFA 已由本 router 统一要求）
router.get('/storage/status', storageController.storageStatus)
router.get('/storage/providers', storageController.listStorageProviders)
router.post(
  '/storage/providers',
  validate(createStorageProviderSchema),
  storageController.createStorageProvider,
)
router.patch(
  '/storage/providers/:id',
  validate({ params: idParamSchema, body: updateStorageProviderSchema }),
  storageController.updateStorageProvider,
)
router.post(
  '/storage/providers/:id/test',
  validate({ params: idParamSchema }),
  storageController.testStorageProvider,
)
router.post(
  '/storage/providers/:id/activate',
  validate({ params: idParamSchema }),
  storageController.activateStorageProvider,
)
router.post(
  '/storage/providers/:id/rollback',
  validate({ params: idParamSchema }),
  storageController.rollbackStorageProvider,
)
router.post(
  '/storage/providers/:id/disable',
  validate({ params: idParamSchema }),
  storageController.disableStorageProvider,
)
router.get('/users', validate({ query: listUsersQuerySchema }), controller.users)
router.get('/users/:id/point-sources', validate({ params: idParamSchema }), controller.userPointSources)
router.post('/users/:id/adjust', validate({ params: idParamSchema, body: adjustPointsSchema }), controller.adjustPoints)
router.post('/wallet-integrity/expire-checkin', controller.triggerCheckinExpiry)
router.put('/users/:id/ban', validate({ params: idParamSchema, body: banUserSchema }), controller.banUser)
router.put('/users/:id/unban', validate({ params: idParamSchema }), controller.unbanUser)
router.get('/products/fulfillment-providers', controller.listBindableFulfillmentProviders)
router.get('/products', validate({ query: listAdminProductsQuerySchema }), controller.products)
router.post('/products', (req, res, next) => {
  const schema = req.body?.editorVersion === 2 ? createProductV2Schema : createProductSchema
  return validate(schema)(req, res, next)
}, controller.createProduct)
router.put('/products/:id', validate({ params: idParamSchema, body: updateProductSchema }), controller.updateProduct)
router.patch('/products/:id/content', validate({ params: idParamSchema, body: patchProductContentSchema }), controller.patchProductContent)
router.get('/products/:id/editor', validate({ params: idParamSchema }), controller.getProductEditor)
// SPEC-AI-PRODUCT-001 §9 — suggestions only; saving still goes through PATCH /content.
router.post('/products/:id/content-suggestions', validate({ params: idParamSchema, body: adminContentSuggestionSchema }), controller.createContentSuggestion)
router.post('/products/:id/content-suggestions/:generationId/applied', validate({ params: contentSuggestionParamSchema, body: contentSuggestionAppliedSchema }), controller.reportContentSuggestionApplied)
router.get('/products/:id/readiness', validate({ params: idParamSchema }), controller.productReadiness)
// SPEC-CATALOG-VIS-001 §4.6（P1.5-A）：游客公开准入查询与审批。
router.get('/products/:id/guest-eligibility', validate({ params: idParamSchema }), controller.getGuestEligibility)
router.post(
  '/products/:id/guest-eligibility',
  validate({ params: idParamSchema, body: guestEligibilityActionSchema }),
  controller.applyGuestEligibility,
)
router.post('/products/:id/publish', validate({ params: idParamSchema }), controller.publishProduct)
router.post('/products/:id/unpublish', validate({ params: idParamSchema }), controller.unpublishProduct)
router.post('/products/:id/archive', validate({ params: idParamSchema, body: archiveProductSchema }), controller.archiveProduct)
router.post('/products/:id/restore', validate({ params: idParamSchema }), controller.restoreProduct)
router.delete('/products/:id/purge', validate({ params: idParamSchema }), controller.purgeProduct)
router.delete('/products/:id', validate({ params: idParamSchema }), controller.deleteProduct)
router.post('/orders/:id/start-fulfillment', validate({ params: idParamSchema }), controller.startPlatformFulfillment)
router.post('/orders/:id/progress', validate({ params: idParamSchema, body: z.object({ publicNote: z.string().trim().min(1).max(500) }).strict() }), controller.postPlatformProgress)
router.post('/orders/:id/deliver', validate({ params: idParamSchema, body: z.object({
  content: z.string().trim().max(5000).optional(),
  structuredValues: z.record(z.string(), z.string().max(2000)).optional(),
  attachmentFileId: z.number().int().positive().optional(),
  publicNote: z.string().trim().max(1000).optional(),
}).strict() }), controller.deliverPlatformOrder)
router.post('/orders/:id/reject', validate({ params: idParamSchema, body: z.object({ reason: z.string().trim().min(1).max(500) }).strict() }), controller.rejectPlatformOrder)
router.post('/orders/:id/unfulfillable', validate({ params: idParamSchema, body: z.object({ reason: z.string().trim().min(1).max(500) }).strict() }), controller.reportPlatformUnfulfillable)
router.post(
  '/products/:id/offers',
  validate({ params: idParamSchema, body: draftOfferV2WriteSchema }),
  controller.createPlatformOffer,
)
router.patch(
  '/products/:id/offers/:offerId',
  validate({ params: adminOfferParamSchema, body: adminOfferPatchSchema }),
  controller.patchOffer,
)
router.post(
  '/products/:id/offers/:offerId/archive',
  validate({ params: adminOfferParamSchema }),
  controller.archiveOffer,
)
router.post(
  '/products/:id/offers/:offerId/restore',
  validate({ params: adminOfferParamSchema }),
  controller.restoreOffer,
)
router.post(
  '/products/:id/offers/:offerId/make-default',
  validate({ params: adminOfferParamSchema }),
  controller.makeDefaultOffer,
)
router.post('/products/:id/inventory', validate({ params: idParamSchema, body: importInventorySchema }), controller.importInventory)
// T-CAT-BE-004（D-CAT-15）：管理员库存先 preview → confirm，与商家共用领域分析器。
router.post('/products/:id/inventory/preview', validate({ params: idParamSchema, body: previewInventorySchema }), controller.previewInventory)
// T-CAT-BE-004（D-CAT-12/13）：新 Offer-first 路径，offerId 显式在 URL。
router.post('/products/:id/offers/:offerId/inventory/preview', validate({ params: adminOfferParamSchema, body: previewOfferInventorySchema }), controller.previewOfferInventory)
router.post('/products/:id/offers/:offerId/inventory', validate({ params: adminOfferParamSchema, body: importOfferInventorySchema }), controller.importOfferInventory)
router.post('/products/:id/offers/:offerId/capacity/adjust', validate({ params: adminOfferParamSchema, body: adjustOfferCapacitySchema }), controller.adjustOfferCapacity)
router.get('/fulfillment/providers', controller.listFulfillmentProviders)
// P5：吊销交付文件（违法/恶意内容治理）。
router.post('/delivery-files/:id/revoke', validate({ params: idParamSchema, body: revokeDeliveryFileSchema }), controller.revokeDeliveryFile)
// P5.5 T1：文件治理——分页列表 + 单文件签名发放流水（审计）。
router.get('/delivery-files', validate({ query: listDeliveryFilesQuerySchema }), controller.listDeliveryFiles)
router.get('/delivery-files/:id/grants', validate({ params: idParamSchema, query: listFileGrantsQuerySchema }), controller.deliveryFileGrants)
// P5.5 T2：全平台热销规格报表（净成交口径）。
router.get('/reports/offers', validate({ query: offerReportQuerySchema }), controller.offerReport)
router.get('/orders', validate({ query: listOrdersQuerySchema }), controller.orders)
router.get('/orders/:id', validate({ params: idParamSchema }), controller.orderDetail)
router.post('/orders/:id/fulfillment-review', validate({ params: idParamSchema, body: fulfillmentReviewSchema }), controller.reviewOrderFulfillment)
router.post('/orders/:id/resolve', validate({ params: idParamSchema, body: resolveOrderSchema }), controller.resolveOrder)
router.get('/orders/:id/after-sales', validate({ params: idParamSchema }), controller.listOrderAfterSales)
router.post('/orders/:id/after-sales', validate({ params: idParamSchema, body: createAfterSalesSchema }), controller.createOrderAfterSales)
router.post('/after-sales/:id/execute', validate({ params: idParamSchema, body: decideAfterSalesSchema }), controller.executeOrderAfterSales)
router.post('/after-sales/:id/reject', validate({ params: idParamSchema, body: rejectAfterSalesSchema }), controller.rejectOrderAfterSales)
router.get('/point-logs', validate({ query: listPointLogsQuerySchema }), controller.listPointLogs)
/** @deprecated Kept for backwards compatibility; use /point-logs */
router.get('/logs', controller.logs)

// Review moderation
router.get('/reviews', validate({ query: adminReviewsQuerySchema }), controller.listReviews)
router.get('/reviews/:id/reports', validate({ params: reviewIdParamsSchema, query: adminReviewReportsQuerySchema }), controller.listReviewReports)
router.post('/reviews/:id/moderation', validate({ params: reviewIdParamsSchema, body: moderateReviewBodySchema }), controller.moderateReview)
router.post('/reviews/:id/reports/resolve', validate({ params: reviewIdParamsSchema, body: resolveReviewReportsBodySchema }), controller.resolveReviewReports)
router.delete('/reviews/:id', validate({ params: reviewIdParamsSchema }), controller.removeReview)

// Merchant management
router.get('/merchants', validate({ query: listMerchantsQuerySchema }), controller.listMerchants)
router.get('/merchants/:id', validate({ params: idParamSchema }), controller.merchantDetail)
router.put('/merchants/:id/approve', validate({ params: idParamSchema }), controller.approveMerchant)
router.put('/merchants/:id/reject', validate({ params: idParamSchema, body: reviewMerchantSchema }), controller.rejectMerchant)
router.put('/merchants/:id/suspend', validate({ params: idParamSchema }), controller.suspendMerchant)
router.put('/merchants/:id/commission', validate({ params: idParamSchema, body: updateCommissionSchema }), controller.updateCommission)
router.put('/merchants/:id/agent-pilot', validate({ params: idParamSchema, body: merchantAgentPilotSchema }), controller.setMerchantAgentPilot)

// Settlements
router.get('/settlements', validate({ query: listSettlementsQuerySchema }), controller.listSettlements)
router.post('/settlements/batch-settle', validate(batchSettleSchema), controller.batchSettle)
router.post('/settlements/preview', validate(previewSettlementsSchema), controller.previewSettlements)
router.get('/settlement-batches', validate({ query: listSettlementBatchesQuerySchema }), controller.listSettlementBatches)
router.get('/settlement-batches/:id', validate({ params: idParamSchema }), controller.settlementBatchDetail)
router.get('/merchant-recovery-cases', validate({ query: listRecoveryCasesQuerySchema }), controller.listMerchantRecoveryCases)
router.post('/merchant-recovery-cases/:id/actions', validate({ params: idParamSchema, body: merchantRecoveryActionSchema }), controller.actOnMerchantRecovery)

// Announcements
router.get('/announcements', validate({ query: listAnnouncementsQuerySchema }), announcementController.listAnnouncementsRoute)
router.post('/announcements', validate(createAnnouncementSchema), announcementController.createAnnouncementRoute)
router.put('/announcements/:id', validate({ params: idParamSchema, body: updateAnnouncementSchema }), announcementController.updateAnnouncementRoute)
router.delete('/announcements/:id', validate({ params: idParamSchema }), announcementController.deleteAnnouncementRoute)

export { router as adminRoutes }
