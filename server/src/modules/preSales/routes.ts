import { Router } from 'express'
import {
  authenticate,
  authenticateIfPresent,
  requireActiveUser,
  requireActiveUserIfPresent,
  requireVerifiedEmail,
  requireVerifiedEmailStrict,
} from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import { requireMerchantMember } from '../support/merchantMembers.js'
import * as controller from './controller.js'
import { rejectPreSalesAttachments } from './core.js'
import * as merchantController from './merchantController.js'
import {
  buyerListQuerySchema,
  buyerMessageSchema,
  contextProductSchema,
  conversationNoParamSchema,
  createConversationSchema,
  detailQuerySchema,
  entryQuerySchema,
  markReadSchema,
  merchantClaimSchema,
  merchantListQuerySchema,
  merchantMarkReadSchema,
  merchantReplySchema,
} from './schema.js'

const params = { params: conversationNoParamSchema }

// Buyer pre-sales routes mounted at `/api/pre-sales`.
const buyerRouter = Router()
// Public/authenticated entry probe MUST precede `/:conversationNo`.
buyerRouter.get(
  '/entry',
  authenticateIfPresent,
  requireActiveUserIfPresent,
  validate({ query: entryQuerySchema }),
  controller.entry,
)

buyerRouter.use(authenticate, requireActiveUser)
buyerRouter.get('/', validate({ query: buyerListQuerySchema }), controller.list)
buyerRouter.post(
  '/',
  requireVerifiedEmailStrict,
  rejectPreSalesAttachments,
  validate({ body: createConversationSchema }),
  controller.create,
)
buyerRouter.get(
  '/:conversationNo',
  validate({ ...params, query: detailQuerySchema }),
  controller.detail,
)
buyerRouter.post(
  '/:conversationNo/messages',
  requireVerifiedEmailStrict,
  validate(params),
  rejectPreSalesAttachments,
  validate({ body: buyerMessageSchema }),
  controller.sendMessage,
)
buyerRouter.post(
  '/:conversationNo/context-product',
  requireVerifiedEmailStrict,
  validate({ ...params, body: contextProductSchema }),
  controller.switchContextProduct,
)
buyerRouter.post(
  '/:conversationNo/handoff',
  requireVerifiedEmailStrict,
  validate(params),
  controller.handoff,
)
buyerRouter.post(
  '/:conversationNo/close',
  validate(params),
  controller.close,
)
buyerRouter.post(
  '/:conversationNo/read',
  validate({ ...params, body: markReadSchema }),
  controller.markRead,
)

export { buyerRouter as preSalesRoutes }

// Merchant pre-sales workbench routes mounted at `/api/merchant-support/pre-sales`.
const merchantRouter = Router()
const read = requireMerchantMember('read')
const write = requireMerchantMember('write')

merchantRouter.use(authenticate, requireActiveUser, requireVerifiedEmail)
merchantRouter.get('/', read, validate({ query: merchantListQuerySchema }), merchantController.list)
merchantRouter.get(
  '/:conversationNo',
  read,
  validate({ ...params, query: detailQuerySchema }),
  merchantController.detail,
)
merchantRouter.post(
  '/:conversationNo/claim',
  write,
  validate({ ...params, body: merchantClaimSchema }),
  merchantController.claim,
)
merchantRouter.post('/:conversationNo/release', write, validate(params), merchantController.release)
merchantRouter.post(
  '/:conversationNo/messages',
  write,
  validate(params),
  rejectPreSalesAttachments,
  validate({ body: merchantReplySchema }),
  merchantController.reply,
)
merchantRouter.post('/:conversationNo/close', write, validate(params), merchantController.close)
merchantRouter.post(
  '/:conversationNo/read',
  read,
  validate({ ...params, body: merchantMarkReadSchema }),
  merchantController.markRead,
)

export { merchantRouter as merchantPreSalesRoutes }
