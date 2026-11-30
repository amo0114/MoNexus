import { Router } from 'express'
import { authenticate, requireActiveUser, requireVerifiedEmail } from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import { parseAttachments } from './attachments.js'
import * as controller from './controller.js'
import * as adminController from './adminController.js'
import {
  adminAssignSchema,
  adminCloseSchema,
  adminListQuerySchema,
  adminPrioritySchema,
  adminReplySchema,
  adminResolveSchema,
  attachmentParamSchema,
  createTicketSchema,
  listMineQuerySchema,
  messageSchema,
  ticketNoParamSchema,
} from './schema.js'

const router = Router()
const params = { params: ticketNoParamSchema }

// Authorization runs before multer so unauthenticated uploads are never buffered.
router.use(authenticate, requireActiveUser)
router.get('/tickets', validate({ query: listMineQuerySchema }), controller.list)
router.post('/tickets', requireVerifiedEmail, parseAttachments, validate({ body: createTicketSchema }), controller.create)
router.get('/tickets/:ticketNo', validate(params), controller.detail)
router.post('/tickets/:ticketNo/messages', requireVerifiedEmail, validate(params), parseAttachments, validate({ body: messageSchema }), controller.reply)
router.post('/tickets/:ticketNo/confirm', validate(params), controller.confirm)
router.post('/tickets/:ticketNo/withdraw', validate(params), controller.withdraw)
router.get('/tickets/:ticketNo/attachments/:attachmentId', validate({ params: attachmentParamSchema }), controller.attachment)

export { router as supportRoutes }

// Mounted inside the admin router, after authenticate → requireActiveUser → requireAdmin → requireAdminMfa,
// where routesPolicy maps support-tickets reads to support.read and writes to support.handle.
const adminRouter = Router()
adminRouter.get('/', validate({ query: adminListQuerySchema }), adminController.list)
adminRouter.get('/summary', adminController.summary)
adminRouter.get('/assignees', adminController.assignees)
adminRouter.get('/:ticketNo', validate(params), adminController.detail)
adminRouter.get('/:ticketNo/attachments/:attachmentId', validate({ params: attachmentParamSchema }), adminController.attachment)
adminRouter.post('/:ticketNo/messages', validate(params), parseAttachments, validate({ body: adminReplySchema }), adminController.reply)
adminRouter.post('/:ticketNo/assign', validate({ ...params, body: adminAssignSchema }), adminController.assign)
adminRouter.post('/:ticketNo/priority', validate({ ...params, body: adminPrioritySchema }), adminController.priority)
adminRouter.post('/:ticketNo/resolve', validate({ ...params, body: adminResolveSchema }), adminController.resolve)
adminRouter.post('/:ticketNo/close', validate({ ...params, body: adminCloseSchema }), adminController.close)

export { adminRouter as supportAdminRoutes }
