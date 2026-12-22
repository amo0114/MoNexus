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
  adminResetCircuitSchema,
  circuitScopeParamSchema,
  confirmPreviewSchema,
  draftAssistSchema,
  knowledgeVersionIdParamSchema,
  pauseAiSchema,
  previewPassIdParamSchema,
  publishKnowledgeSchema,
  rollbackKnowledgeSchema,
  runPreviewSchema,
  saveMerchantCsDraftSchema,
  updateSwitchesSchema,
} from './schema.js'

/**
 * Mounted at `/api/merchant/customer-service` AFTER `merchantCsBillingRouter`
 * (so suspended owners still reach billing reconciliation GET routes cleanly).
 * All config routes are owner-only (`requireMerchant`).
 */
export const merchantCsConfigRouter = Router()
merchantCsConfigRouter.use(authenticate, requireActiveUser, requireMerchant)
merchantCsConfigRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

merchantCsConfigRouter.get('/config', controller.getConfig)
merchantCsConfigRouter.put('/config/draft', validate(saveMerchantCsDraftSchema), controller.saveDraft)
merchantCsConfigRouter.post('/config/draft-assist', validate(draftAssistSchema), controller.draftAssist)
merchantCsConfigRouter.post('/config/preview', validate(runPreviewSchema), controller.runPreview)
merchantCsConfigRouter.post(
  '/config/preview/:id/confirm',
  validate({ params: previewPassIdParamSchema, body: confirmPreviewSchema }),
  controller.confirmPreview,
)
merchantCsConfigRouter.post('/config/publish', validate(publishKnowledgeSchema), controller.publishConfig)
merchantCsConfigRouter.put('/config/switches', validate(updateSwitchesSchema), controller.updateSwitches)
merchantCsConfigRouter.post('/config/pause', validate(pauseAiSchema), controller.pauseAi)
merchantCsConfigRouter.post('/config/rollback', validate(rollbackKnowledgeSchema), controller.rollbackVersion)
merchantCsConfigRouter.get('/config/versions', controller.listVersions)
merchantCsConfigRouter.get(
  '/config/versions/:id',
  validate({ params: knowledgeVersionIdParamSchema }),
  controller.getVersion,
)

/**
 * Admin circuit-breaker read/reset routes mounted at `/api/admin/customer-service`
 * BEFORE `adminRoutes`. Covered by `adminAuthorization/routesPolicy.ts:109,117`.
 */
export const adminCsConfigRouter = Router()
adminCsConfigRouter.use(authenticate, requireActiveUser, requireAdmin, requireAdminMfa)
adminCsConfigRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

adminCsConfigRouter.get('/circuit-states', controller.adminListCircuitStates)
adminCsConfigRouter.post(
  '/circuit-states/:scope/reset',
  validate({ params: circuitScopeParamSchema, body: adminResetCircuitSchema }),
  controller.adminResetCircuit,
)
