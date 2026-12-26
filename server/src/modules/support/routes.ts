import { Router } from 'express'
import { authenticate, requireActiveUser, requireVerifiedEmail } from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import { parseAttachments } from './attachments.js'
import { requireBanAppealToken } from './banAppeal.js'
import * as controller from './controller.js'
import * as adminController from './adminController.js'
import * as merchantController from './merchantController.js'
import { requireMerchantMember } from './merchantMembers.js'
import {
  adminAssignSchema,
  adminCloseSchema,
  adminListQuerySchema,
  adminPrioritySchema,
  adminReplySchema,
  adminResolveSchema,
  appealAttachmentParamSchema,
  appealMessageSchema,
  attachmentParamSchema,
  createConversationSchema,
  createTicketSchema,
  detailQuerySchema,
  inboxQuerySchema,
  joinStaffSchema,
  markReadSchema,
  merchantAssignSchema,
  merchantClaimSchema,
  merchantDutyStatusSchema,
  merchantListQuerySchema,
  merchantMarkReadSchema,
  merchantPresenceHeartbeatSchema,
  merchantPresenceReleaseSchema,
  merchantReplySchema,
  merchantResolveSchema,
  merchantSharedReadSchema,
  orderIdParamSchema,
  staffInviteParamSchema,
  staffParamSchema,
  listMineQuerySchema,
  messageSchema,
  ticketNoParamSchema,
} from './schema.js'

const router = Router()
const params = { params: ticketNoParamSchema }

// Authorization runs before multer so unauthenticated uploads are never buffered.
router.use(authenticate, requireActiveUser)
router.get('/unread-summary', controller.unreadSummary)
router.get('/inbox', validate({ query: inboxQuerySchema }), controller.inbox)
router.get('/tickets', validate({ query: listMineQuerySchema }), controller.list)
router.post('/tickets', requireVerifiedEmail, parseAttachments, validate({ body: createTicketSchema }), controller.create)
router.get('/tickets/:ticketNo', validate({ ...params, query: detailQuerySchema }), controller.detail)
router.post('/tickets/:ticketNo/messages', requireVerifiedEmail, validate(params), parseAttachments, validate({ body: messageSchema }), controller.reply)
router.post('/tickets/:ticketNo/handoff', validate(params), controller.handoff)
router.post('/tickets/:ticketNo/read', validate({ ...params, body: markReadSchema }), controller.markRead)
router.post('/tickets/:ticketNo/confirm', validate(params), controller.confirm)
router.post('/tickets/:ticketNo/escalate', validate(params), controller.escalate)
router.get('/orders/:orderId/conversation', validate({ params: orderIdParamSchema }), controller.openConversation)
router.post('/conversations', requireVerifiedEmail, parseAttachments, validate({ body: createConversationSchema }), controller.createConversation)
router.post('/tickets/:ticketNo/withdraw', validate(params), controller.withdraw)
router.get('/tickets/:ticketNo/attachments/:attachmentId', validate({ params: attachmentParamSchema }), controller.attachment)

export { router as supportRoutes }

// Banned accounts only: no JWT, the scoped appeal token is checked before multer buffers anything.
const appealRouter = Router()
appealRouter.use(requireBanAppealToken)
appealRouter.get('/', controller.appealOverview)
appealRouter.post('/', parseAttachments, validate({ body: appealMessageSchema }), controller.appealCreate)
appealRouter.post('/messages', parseAttachments, validate({ body: appealMessageSchema }), controller.appealReply)
appealRouter.post('/withdraw', controller.appealWithdraw)
appealRouter.get('/attachments/:attachmentId', validate({ params: appealAttachmentParamSchema }), controller.appealAttachment)

export { appealRouter as banAppealRoutes }

// Owner and staff of one shop. Staff keep role=user, so this is deliberately not
// under /api/merchant (requireMerchant); membership is re-read on every request.
const memberRouter = Router()
const read = requireMerchantMember('read')
const write = requireMerchantMember('write')
const owner = requireMerchantMember('owner')
const ownerRead = requireMerchantMember('owner_read')
memberRouter.use(authenticate, requireActiveUser, requireVerifiedEmail)
memberRouter.post('/join', validate({ body: joinStaffSchema }), merchantController.join)
memberRouter.post('/leave', requireMerchantMember('any'), merchantController.leave)
memberRouter.get('/self', read, merchantController.self)
memberRouter.put('/duty-status', read, validate({ body: merchantDutyStatusSchema }), merchantController.updateDutyStatus)
memberRouter.post('/presence/heartbeat', read, validate({ body: merchantPresenceHeartbeatSchema }), merchantController.presenceHeartbeat)
memberRouter.post('/presence/release', requireMerchantMember('any'), validate({ body: merchantPresenceReleaseSchema }), merchantController.presenceRelease)
memberRouter.get('/presence', read, merchantController.presence)
memberRouter.get('/settings', ownerRead, merchantController.teamSettings)
memberRouter.put('/settings/shared-read', ownerRead, validate({ body: merchantSharedReadSchema }), merchantController.updateSharedRead)
memberRouter.get('/unread-summary', read, merchantController.unreadSummary)
memberRouter.get('/customer-service/summary', read, merchantController.customerServiceSummary)
memberRouter.get('/tickets', read, validate({ query: merchantListQuerySchema }), merchantController.list)
memberRouter.get('/members', read, merchantController.assignable)
memberRouter.get('/tickets/:ticketNo', read, validate({ ...params, query: detailQuerySchema }), merchantController.detail)
memberRouter.get('/tickets/:ticketNo/attachments/:attachmentId', read, validate({ params: attachmentParamSchema }), merchantController.attachment)
memberRouter.post('/tickets/:ticketNo/messages', write, validate(params), parseAttachments, validate({ body: merchantReplySchema }), merchantController.reply)
memberRouter.post('/tickets/:ticketNo/claim', write, validate({ ...params, body: merchantClaimSchema }), merchantController.claim)
memberRouter.post('/tickets/:ticketNo/release', write, validate(params), merchantController.release)
memberRouter.post('/tickets/:ticketNo/read', read, validate({ ...params, body: merchantMarkReadSchema }), merchantController.markRead)
memberRouter.post('/tickets/:ticketNo/assign', write, validate({ ...params, body: merchantAssignSchema }), merchantController.assign)
memberRouter.post('/tickets/:ticketNo/resolve', write, validate({ ...params, body: merchantResolveSchema }), merchantController.resolve)
memberRouter.post('/tickets/:ticketNo/close', write, validate({ ...params, body: adminCloseSchema }), merchantController.close)
memberRouter.post('/tickets/:ticketNo/escalate', write, validate(params), merchantController.escalate)
memberRouter.get('/staff', owner, merchantController.staff)
memberRouter.post('/staff/invites', owner, merchantController.createInvite)
memberRouter.post('/staff/invites/:inviteId/revoke', owner, validate({ params: staffInviteParamSchema }), merchantController.revokeInvite)
memberRouter.post('/staff/:staffId/remove', owner, validate({ params: staffParamSchema }), merchantController.removeStaff)

export { memberRouter as merchantSupportRoutes }

// Mounted inside the admin router, after authenticate → requireActiveUser → requireAdmin → requireAdminMfa,
// where routesPolicy maps support-tickets reads to support.read and writes to support.handle.
const adminRouter = Router()
adminRouter.get('/', validate({ query: adminListQuerySchema }), adminController.list)
adminRouter.get('/summary', adminController.summary)
adminRouter.get('/assignees', adminController.assignees)
adminRouter.get('/:ticketNo', validate({ ...params, query: detailQuerySchema }), adminController.detail)
adminRouter.post('/:ticketNo/read', validate({ ...params, body: markReadSchema }), adminController.markRead)
adminRouter.get('/:ticketNo/attachments/:attachmentId', validate({ params: attachmentParamSchema }), adminController.attachment)
adminRouter.post('/:ticketNo/messages', validate(params), parseAttachments, validate({ body: adminReplySchema }), adminController.reply)
adminRouter.post('/:ticketNo/assign', validate({ ...params, body: adminAssignSchema }), adminController.assign)
adminRouter.post('/:ticketNo/priority', validate({ ...params, body: adminPrioritySchema }), adminController.priority)
adminRouter.post('/:ticketNo/resolve', validate({ ...params, body: adminResolveSchema }), adminController.resolve)
adminRouter.post('/:ticketNo/close', validate({ ...params, body: adminCloseSchema }), adminController.close)

export { adminRouter as supportAdminRoutes }
