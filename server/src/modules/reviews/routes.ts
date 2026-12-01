import { Router } from 'express'
import {
  authenticate,
  authenticateIfPresent,
  requireActiveUser,
  requireActiveUserIfPresent,
  requireVerifiedEmail,
} from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import * as controller from './controller.js'
import {
  helpfulBodySchema, productReviewsQuerySchema, reportBodySchema, reviewBodySchema, reviewIdParamsSchema, reviewTextBodySchema,
} from './schema.js'

// Order/product routers share these prefixes, so authenticate per route.
const orderReviewRoutes = Router()
orderReviewRoutes.post('/:id/review', authenticate, requireActiveUser, validate({ params: reviewIdParamsSchema, body: reviewBodySchema }), requireVerifiedEmail, controller.limitReviewWrites('text'), controller.createForOrder)
orderReviewRoutes.put('/:id/review', authenticate, requireActiveUser, validate({ params: reviewIdParamsSchema, body: reviewBodySchema }), requireVerifiedEmail, controller.limitReviewWrites('text'), controller.updateForOrder)
orderReviewRoutes.post('/:id/review/follow-up', authenticate, requireActiveUser, validate({ params: reviewIdParamsSchema, body: reviewTextBodySchema }), requireVerifiedEmail, controller.limitReviewWrites('text'), controller.followUp)

const productReviewRoutes = Router()
productReviewRoutes.get('/:id/reviews', authenticateIfPresent, requireActiveUserIfPresent, validate({ params: reviewIdParamsSchema, query: productReviewsQuerySchema }), controller.listForProduct)

const reviewRoutes = Router()
reviewRoutes.use(authenticate, requireActiveUser)
reviewRoutes.get('/:id/own-order', validate({ params: reviewIdParamsSchema }), controller.ownOrder)
const helpful = [validate({ params: reviewIdParamsSchema, body: helpfulBodySchema }), requireVerifiedEmail, controller.limitReviewWrites('vote'), controller.helpful]
reviewRoutes.put('/:id/helpful', helpful)
reviewRoutes.delete('/:id/helpful', helpful)
reviewRoutes.post('/:id/reports', validate({ params: reviewIdParamsSchema, body: reportBodySchema }), requireVerifiedEmail, controller.limitReviewWrites('report'), controller.report)

export { orderReviewRoutes, productReviewRoutes, reviewRoutes }
