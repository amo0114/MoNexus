import type { NextFunction, Request, Response } from 'express'
import { memberOf } from '../support/merchantMembers.js'
import { conversationNo, requireIdempotencyKey } from './controller.js'
import * as merchantService from './merchantService.js'

type Handler = (req: Request, res: Response) => Promise<unknown>
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next)
}

export const list = handle(async (req, res) => {
  res.json(await merchantService.listMerchantPreSales(memberOf(res), req.query as never))
})

export const detail = handle(async (req, res) => {
  const afterMessageId = (req.query as { afterMessageId?: number }).afterMessageId
  res.json(await merchantService.getMerchantPreSales(memberOf(res), conversationNo(req), afterMessageId))
})

export const claim = handle(async (req, res) => {
  res.json(
    await merchantService.claimPreSalesConversation(
      memberOf(res),
      conversationNo(req),
      Boolean((req.body as { takeover?: boolean } | undefined)?.takeover),
    ),
  )
})

export const release = handle(async (req, res) => {
  res.json(await merchantService.releasePreSalesConversation(memberOf(res), conversationNo(req)))
})

export const reply = handle(async (req, res) => {
  const key = requireIdempotencyKey(req)
  const payload = req.body as { body: string; takeover?: boolean }
  res.json(
    await merchantService.replyAsMerchantPreSales(
      memberOf(res),
      conversationNo(req),
      payload.body,
      key,
      Boolean(payload.takeover),
    ),
  )
})

export const close = handle(async (req, res) => {
  res.json(await merchantService.closeAsMerchantPreSales(memberOf(res), conversationNo(req)))
})

export const markRead = handle(async (req, res) => {
  const body = req.body as { lastReadMessageId: number; publicReceiptMessageId?: number; publicReceiptEpoch?: string }
  res.json(
    await merchantService.markMerchantPreSalesRead(
      memberOf(res),
      conversationNo(req),
      body.lastReadMessageId,
      body.publicReceiptMessageId,
      body.publicReceiptEpoch,
    ),
  )
})
