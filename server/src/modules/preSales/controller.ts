import type { NextFunction, Request, Response } from 'express'
import { badRequest } from '../../lib/httpError.js'
import { parseRequestKey } from '../governance/common.js'
import type { BuyerPreSalesMessageInput, CreatePreSalesInput } from './schema.js'
import * as service from './service.js'

type Handler = (req: Request, res: Response) => Promise<unknown>
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next)
}

export function requireIdempotencyKey(req: Request): string {
  const raw = req.header('Idempotency-Key')
  if (!raw) throw badRequest('缺少 Idempotency-Key 请求头')
  return parseRequestKey(raw)
}

export const conversationNo = (req: Request) => req.params.conversationNo as string

export const entry = handle(async (req, res) => {
  res.json(await service.getPreSalesEntry(req.user, req.query as never))
})

export const list = handle(async (req, res) => {
  res.json(await service.listBuyerConversations(req.user!.userId, req.query as never))
})

export const create = handle(async (req, res) => {
  const key = requireIdempotencyKey(req)
  res.status(201).json(
    await service.createPreSalesConversation(req.user!.userId, req.body as CreatePreSalesInput, key),
  )
})

export const detail = handle(async (req, res) => {
  const afterMessageId = (req.query as { afterMessageId?: number }).afterMessageId
  res.json(await service.getBuyerConversation(req.user!.userId, conversationNo(req), afterMessageId))
})

export const sendMessage = handle(async (req, res) => {
  const key = requireIdempotencyKey(req)
  res.json(
    await service.sendBuyerMessage(
      req.user!.userId,
      conversationNo(req),
      req.body as BuyerPreSalesMessageInput,
      key,
    ),
  )
})

export const switchContextProduct = handle(async (req, res) => {
  const key = requireIdempotencyKey(req)
  res.json(
    await service.switchContextProduct(
      req.user!.userId,
      conversationNo(req),
      (req.body as { productId: number }).productId,
      key,
    ),
  )
})

export const handoff = handle(async (req, res) => {
  res.json(await service.handoffPreSalesToHuman(req.user!.userId, conversationNo(req)))
})

export const close = handle(async (req, res) => {
  res.json(await service.closePreSalesByBuyer(req.user!.userId, conversationNo(req)))
})

export const markRead = handle(async (req, res) => {
  res.json(
    await service.markBuyerPreSalesRead(
      req.user!.userId,
      conversationNo(req),
      (req.body as { lastReadMessageId: number }).lastReadMessageId,
    ),
  )
})
