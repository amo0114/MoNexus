import type { NextFunction, Request, Response } from 'express'
import { parseRequestKey } from '../governance/common.js'
import { badRequest } from '../../lib/httpError.js'
import { sendAttachment, validateImages } from './attachments.js'
import type { CreateTicketInput } from './schema.js'
import * as tickets from './tickets.js'
import * as banAppeal from './banAppeal.js'
import * as conversations from './conversations.js'
import * as inboxService from './inbox.js'
import * as readState from './readState.js'

type Handler = (req: Request, res: Response) => Promise<unknown>
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next)
}

export function requestKey(req: Request): string {
  const raw = req.header('Idempotency-Key')
  if (!raw) throw badRequest('缺少 Idempotency-Key 请求头')
  return parseRequestKey(raw)
}

/** Validated by ticketNoParamSchema before the handler runs. */
export const ticketNo = (req: Request) => req.params.ticketNo as string

const files = (req: Request) => validateImages(req.files as Express.Multer.File[] | undefined)

export const unreadSummary = handle(async (req, res) => {
  res.json(await readState.getRequesterUnreadSummary(req.user!.userId))
})

export const inbox = handle(async (req, res) => {
  res.json(await inboxService.listUnifiedInbox(req.user!.userId, req.query as never))
})

export const list = handle(async (req, res) => {
  res.json(await tickets.listMyTickets(req.user!.userId, req.query as never))
})

export const create = handle(async (req, res) => {
  const key = requestKey(req)
  res.status(201).json(await tickets.createTicket(req.user!.userId, req.body as CreateTicketInput, files(req), key))
})

export const detail = handle(async (req, res) => {
  const afterMessageId = (req.query as { afterMessageId?: number }).afterMessageId
  res.json(await tickets.getMyTicket(req.user!.userId, ticketNo(req), undefined, afterMessageId))
})

export const reply = handle(async (req, res) => {
  const key = requestKey(req)
  res.json(
    await tickets.replyAsRequester(
      req.user!.userId,
      ticketNo(req),
      req.body.body,
      files(req),
      key,
      req.body.aiDisclosureVersion,
    ),
  )
})

export const handoff = handle(async (req, res) => {
  res.json(await conversations.handoffAsRequester(req.user!.userId, ticketNo(req)))
})

export const markRead = handle(async (req, res) => {
  res.json(await readState.markRequesterTicketRead(req.user!.userId, ticketNo(req), req.body.lastReadMessageId))
})

export const openConversation = handle(async (req, res) => {
  res.json(await conversations.findOpenConversation(req.user!.userId, req.params.orderId as unknown as number))
})

export const createConversation = handle(async (req, res) => {
  const key = requestKey(req)
  res.status(201).json(await conversations.createConversation(req.user!.userId, req.body, files(req), key))
})

export const escalate = handle(async (req, res) => {
  res.json(await conversations.escalateAsRequester(req.user!.userId, ticketNo(req)))
})

export const confirm = handle(async (req, res) => {
  res.json(await tickets.confirmResolved(req.user!.userId, ticketNo(req)))
})

export const withdraw = handle(async (req, res) => {
  res.json(await tickets.withdrawTicket(req.user!.userId, ticketNo(req)))
})

export const attachment = handle(async (req, res) => {
  const found = await tickets.findRequesterAttachment(
    req.user!.userId,
    ticketNo(req),
    req.params.attachmentId as unknown as number,
  )
  await sendAttachment(res, found)
})

// /api/ban-appeal: identity comes only from requireBanAppealToken, and every
// handler is pinned to the appeal of the currently effective ban.
const appealCtx = (res: Response) => res.locals.banAppeal as banAppeal.BanAppealContext

export const appealOverview = handle(async (_req, res) => {
  res.json(await banAppeal.getOverview(appealCtx(res)))
})

export const appealCreate = handle(async (req, res) => {
  const key = requestKey(req)
  res.status(201).json(await banAppeal.createAppeal(appealCtx(res), req.body.body, files(req), key))
})

export const appealReply = handle(async (req, res) => {
  const key = requestKey(req)
  const ctx = appealCtx(res)
  const no = await banAppeal.requireAppealTicketNo(ctx)
  res.json(await tickets.replyAsRequester(ctx.userId, no, req.body.body, files(req), key))
})

export const appealWithdraw = handle(async (_req, res) => {
  const ctx = appealCtx(res)
  res.json(await tickets.withdrawTicket(ctx.userId, await banAppeal.requireAppealTicketNo(ctx)))
})

export const appealAttachment = handle(async (req, res) => {
  const ctx = appealCtx(res)
  const no = await banAppeal.requireAppealTicketNo(ctx)
  await sendAttachment(res, await tickets.findRequesterAttachment(ctx.userId, no, req.params.attachmentId as unknown as number))
})
