import type { NextFunction, Request, Response } from 'express'
import { sendAttachment, validateImages } from './attachments.js'
import * as admin from './adminTickets.js'
import { requestKey, ticketNo } from './controller.js'
import * as readState from './readState.js'

type Handler = (req: Request, res: Response) => Promise<unknown>
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next)
}

export const list = handle(async (req, res) => {
  res.json(await admin.listTickets(req.user!.userId, req.query as never))
})

export const summary = handle(async (_req, res) => {
  res.json(await admin.queueSummary())
})

export const assignees = handle(async (_req, res) => {
  res.json({ items: await admin.assignableAdmins() })
})

export const detail = handle(async (req, res) => {
  const afterMessageId = (req.query as { afterMessageId?: number }).afterMessageId
  res.json(await admin.getTicket(ticketNo(req), undefined, { afterMessageId, adminId: req.user!.userId }))
})

export const markRead = handle(async (req, res) => {
  res.json(await readState.markAdminTicketRead(req.user!.userId, ticketNo(req), req.body.lastReadMessageId))
})

export const reply = handle(async (req, res) => {
  const key = requestKey(req)
  const images = validateImages(req.files as Express.Multer.File[] | undefined)
  res.json(await admin.reply(req.user!.userId, ticketNo(req), req.body, images, key))
})

export const assign = handle(async (req, res) => {
  res.json(await admin.assign(req.user!.userId, ticketNo(req), req.body.assigneeUserId, requestKey(req)))
})

export const priority = handle(async (req, res) => {
  res.json(await admin.setPriority(req.user!.userId, ticketNo(req), req.body.priority, requestKey(req)))
})

export const resolve = handle(async (req, res) => {
  res.json(await admin.resolve(req.user!.userId, ticketNo(req), req.body, requestKey(req)))
})

export const close = handle(async (req, res) => {
  res.json(await admin.close(req.user!.userId, ticketNo(req), req.body.reason, requestKey(req)))
})

export const attachment = handle(async (req, res) => {
  const found = await admin.findAdminAttachment(ticketNo(req), req.params.attachmentId as unknown as number)
  await sendAttachment(res, found)
})
