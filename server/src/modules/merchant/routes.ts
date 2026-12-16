import { requireMerchantRoute } from './lifecycleGuard.js'
import { merchantApplication, submitMerchantApplication } from '../merchantGovernance/lifecycle.js'
import { mountTraceRoutes } from '../catalog/traceRoutes.js'
import { parseRequestKey } from '../governance/common.js'
import { Router } from 'express'
import { workbenchRoutes } from './workbench/routes.js'
import { agentRoutes } from './agent/routes.js'
import { authenticate, requireActiveUser, requireMerchant, requireVerifiedEmail } from '../../middlewares/auth.js'
import { validate, idParamSchema } from '../../middlewares/validate.js'
import {
  applyMerchantSchema, updateMerchantSchema,
  createMerchantProductSchema, updateMerchantProductSchema,
  importMerchantInventorySchema, merchantListQuerySchema,
  importMerchantOfferInventorySchema,
  merchantOrderListQuerySchema, startFulfillmentSchema,
  deliverFulfillmentSchema, respondDisputeSchema, rejectOrderSchema,
  orderProgressSchema,
  merchantProductListQuerySchema, previewMerchantInventorySchema,
  previewMerchantOfferInventorySchema,
  voidMerchantInventorySchema, merchantInventoryLogQuerySchema,
  voidMerchantOfferInventorySchema,
  adjustMerchantProductCapacitySchema,
  adjustMerchantOfferCapacitySchema,
  createMerchantOfferSchema, updateMerchantOfferSchema,
  merchantWebhookConfigSchema,
} from './schema.js'
import * as controller from './controller.js'
import * as reviewController from '../reviews/controller.js'
import { merchantReviewsQuerySchema, reviewIdParamsSchema, reviewTextBodySchema } from '../reviews/schema.js'
import { categoryApplicationRoutes } from '../catalog/applicationRoutes.js'
import { merchantAssuranceRouter } from '../catalog/assurance/routes.js'
import { z } from 'zod'
import { createProductV2Schema, patchProductContentSchema } from '../catalog/productV2Schema.js'
import { createDraftAssistantRouter } from '../catalog/draftAssistant/routes.js'
import {
  contentSuggestionAppliedSchema,
  contentSuggestionParamSchema,
  merchantContentSuggestionSchema,
} from '../catalog/contentCopilot/schema.js'

const offerParamSchema = z.object({
  id: z.coerce.number().int().positive('必须是正整数'),
  offerId: z.coerce.number().int().positive('必须是正整数'),
})

const router = Router()

// Registration: the application command revalidates current merchant eligibility under lock.
router.post('/register', authenticate, requireActiveUser, validate(applyMerchantSchema), requireVerifiedEmail, controller.apply)

router.get('/application', authenticate, requireActiveUser, async(req,res,next)=>{try{res.json(await merchantApplication(req.user!.userId))}catch(e){next(e)}})
router.post('/application/resubmit', authenticate, requireActiveUser, requireVerifiedEmail, async(req,res,next)=>{try{
  const {expectedLifecycleVersion,...data}=z.object({name:z.string().trim().min(1).max(100),description:z.string().max(2000),contactEmail:z.string().email(),contactPhone:z.string().max(50),expectedLifecycleVersion:z.number().int().nonnegative()}).strict().parse(req.body)
  res.json(await submitMerchantApplication(req.user!.userId,data,parseRequestKey(req.header('Idempotency-Key')),expectedLifecycleVersion))
}catch(e){next(e)}})
// Ownership and current capability protect all remaining merchant routes.
router.use(authenticate, requireActiveUser, requireMerchantRoute)
mountTraceRoutes(router,false)
router.use(createDraftAssistantRouter('merchant'))
router.use('/workbench', workbenchRoutes)
router.use('/agent', agentRoutes)

router.get('/me', controller.me)
router.put('/me', validate(updateMerchantSchema), controller.updateMe)

router.get('/reviews/summary', reviewController.merchantSummary)
router.get('/reviews', validate({ query: merchantReviewsQuerySchema }), reviewController.listForMerchant)
const reply = [
  validate({ params: reviewIdParamsSchema, body: reviewTextBodySchema }), requireVerifiedEmail,
  reviewController.limitReviewWrites('text'), reviewController.merchantReply,
]
router.post('/reviews/:id/reply', reply)
router.put('/reviews/:id/reply', reply)

router.get('/products', validate({ query: merchantProductListQuerySchema }), controller.listProducts)
router.post('/products', (req, res, next) => {
  const schema = req.body?.editorVersion === 2 ? createProductV2Schema : createMerchantProductSchema
  return validate(schema)(req, res, next)
}, controller.createProduct)
router.put('/products/:id', validate({ params: idParamSchema, body: updateMerchantProductSchema }), controller.updateProduct)
router.patch('/products/:id/content', validate({ params: idParamSchema, body: patchProductContentSchema }), controller.patchProductContent)
router.get('/products/:id/editor', validate({ params: idParamSchema }), controller.getProductEditor)
// SPEC-AI-PRODUCT-001 §9 — suggestions only; saving still goes through PATCH /content.
router.post('/products/:id/content-suggestions', validate({ params: idParamSchema, body: merchantContentSuggestionSchema }), controller.createContentSuggestion)
router.post('/products/:id/content-suggestions/:generationId/applied', validate({ params: contentSuggestionParamSchema, body: contentSuggestionAppliedSchema }), controller.reportContentSuggestionApplied)
router.get('/products/:id/readiness', validate({ params: idParamSchema }), controller.productReadiness)
router.post('/products/:id/publish', validate({ params: idParamSchema }), controller.publishProduct)
router.post('/products/:id/unpublish', validate({ params: idParamSchema }), controller.unpublishProduct)
router.post('/products/:id/capacity/adjust', validate({ params: idParamSchema, body: adjustMerchantProductCapacitySchema }), controller.adjustProductCapacity)
router.post('/products/:id/inventory/preview', validate({ params: idParamSchema, body: previewMerchantInventorySchema }), controller.previewInventory)
router.post('/products/:id/inventory', validate({ params: idParamSchema, body: importMerchantInventorySchema }), controller.importInventory)
router.post('/products/:id/inventory/void', validate({ params: idParamSchema, body: voidMerchantInventorySchema }), controller.voidInventory)
router.get('/products/:id/inventory/logs', validate({ params: idParamSchema, query: merchantInventoryLogQuerySchema }), controller.listInventoryLogs)

// T-CAT-BE-004（D-CAT-12/13）：新 Offer-first 路径，offerId 显式在 URL；旧路径保留默认 Offer 兼容。
router.post('/products/:id/offers/:offerId/inventory/preview', validate({ params: offerParamSchema, body: previewMerchantOfferInventorySchema }), controller.previewOfferInventory)
router.post('/products/:id/offers/:offerId/inventory', validate({ params: offerParamSchema, body: importMerchantOfferInventorySchema }), controller.importOfferInventory)
router.post('/products/:id/offers/:offerId/inventory/void', validate({ params: offerParamSchema, body: voidMerchantOfferInventorySchema }), controller.voidOfferInventory)
router.post('/products/:id/offers/:offerId/capacity/adjust', validate({ params: offerParamSchema, body: adjustMerchantOfferCapacitySchema }), controller.adjustOfferCapacity)

// P4a：SKU/规格管理
router.get('/products/:id/offers', validate({ params: idParamSchema }), controller.listOffers)
router.post('/products/:id/offers', validate({ params: idParamSchema, body: createMerchantOfferSchema }), controller.createOffer)
router.put('/products/:id/offers/:offerId', validate({ params: offerParamSchema, body: updateMerchantOfferSchema }), controller.updateOffer)
router.delete('/products/:id/offers/:offerId', validate({ params: offerParamSchema }), controller.deleteOffer)

router.get('/orders', validate({ query: merchantOrderListQuerySchema }), controller.listOrders)
router.get('/orders/:id', validate({ params: idParamSchema }), controller.orderDetail)
router.post('/orders/:id/fulfillment/start', validate({ params: idParamSchema, body: startFulfillmentSchema }), controller.startFulfillment)
router.post('/orders/:id/fulfillment/deliver', validate({ params: idParamSchema, body: deliverFulfillmentSchema }), controller.deliverFulfillment)
// P6b：履约进度更新（不改订单状态，仅追加买家可见的时间线事件）
router.post('/orders/:id/progress', validate({ params: idParamSchema, body: orderProgressSchema }), controller.postProgress)
router.post('/orders/:id/fulfillment/respond-dispute', validate({ params: idParamSchema, body: respondDisputeSchema }), controller.respondDispute)
router.post('/orders/:id/fulfillment/reject', validate({ params: idParamSchema, body: rejectOrderSchema }), controller.rejectOrder)
router.post('/orders/:id/fulfillment/unfulfillable', validate({ params: idParamSchema, body: rejectOrderSchema }), controller.reportUnfulfillable)

router.get('/settlements', validate({ query: merchantListQuerySchema }), controller.listSettlements)
router.get('/stats', controller.stats)
router.get('/finance/summary', controller.financeSummary)
router.get('/finance/entries', validate({ query: merchantListQuerySchema }), controller.financeEntries)

// P7b：自动开通 webhook 配置（secret 明文仅在 PUT 响应一次性返回）
router.get('/webhook-config', controller.getWebhookConfig)
router.put('/webhook-config', validate(merchantWebhookConfigSchema), controller.saveWebhookConfig)
router.delete('/webhook-config', controller.revokeWebhookConfig)
router.post('/webhook-config/test', controller.testWebhookConfig)

// T-CAT-BE-002 §7.3：商家分类申请（列表/创建/撤回，强制 ownership）。
router.use('/category-applications', categoryApplicationRoutes)
router.use(merchantAssuranceRouter)

export { router as merchantRoutes }
