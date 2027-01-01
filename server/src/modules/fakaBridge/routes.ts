import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { authenticate, requireActiveUser } from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import {
  confirmProvisionCode,
  listBoundEmails,
  provisionEmailStatus,
  sendProvisionCode,
} from './controller.js'
import {
  provisionEmailBodySchema,
  provisionEmailConfirmSchema,
  provisionEmailStatusQuerySchema,
} from './schema.js'
import {
  confirmNewYear2027Reset,
  createNewYear2027ResetIntent,
  getNewYear2027ResetIntentStatus,
  getNewYear2027ResetOperation,
  getNewYear2027ResetStatus,
} from '../trafficReset/webController.js'
import {
  webNewYearConfirmBodySchema,
  webNewYearIntentBodySchema,
  webNewYearIntentParamSchema,
  webNewYearOperationParamSchema,
} from '../trafficReset/webSchema.js'

const router = Router()

const skipInTests = () => process.env.NODE_ENV === 'test'

const mailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})

const confirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '验证过于频繁，请稍后再试',
    },
  },
})

router.post(
  '/provision-email/send-code',
  mailLimiter,
  authenticate,
  requireActiveUser,
  validate(provisionEmailBodySchema),
  sendProvisionCode
)
router.post(
  '/provision-email/confirm',
  confirmLimiter,
  authenticate,
  requireActiveUser,
  validate(provisionEmailConfirmSchema),
  confirmProvisionCode
)
router.get(
  '/provision-email/status',
  authenticate,
  requireActiveUser,
  validate({ query: provisionEmailStatusQuerySchema }),
  provisionEmailStatus
)
router.get(
  '/provision-email/bound',
  authenticate,
  requireActiveUser,
  listBoundEmails
)

const newYearResetReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})

const newYearResetWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})

router.get(
  '/newyear-2027/traffic-reset',
  newYearResetReadLimiter,
  authenticate,
  requireActiveUser,
  getNewYear2027ResetStatus
)
router.post(
  '/newyear-2027/traffic-reset/intents',
  newYearResetWriteLimiter,
  authenticate,
  requireActiveUser,
  validate(webNewYearIntentBodySchema),
  createNewYear2027ResetIntent
)
router.post(
  '/newyear-2027/traffic-reset/confirm',
  newYearResetWriteLimiter,
  authenticate,
  requireActiveUser,
  validate(webNewYearConfirmBodySchema),
  confirmNewYear2027Reset
)
router.get(
  '/newyear-2027/traffic-reset/operations/:operationId',
  newYearResetReadLimiter,
  authenticate,
  requireActiveUser,
  validate({ params: webNewYearOperationParamSchema }),
  getNewYear2027ResetOperation
)
router.get(
  '/newyear-2027/traffic-reset/intents/:intentId',
  newYearResetReadLimiter,
  authenticate,
  requireActiveUser,
  validate({ params: webNewYearIntentParamSchema }),
  getNewYear2027ResetIntentStatus
)

export { router as fakaBridgeRoutes }
