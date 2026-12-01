import type { Request, Response, NextFunction, RequestHandler } from 'express'
import type { ReviewRateLimitScope } from '@prisma/client'
import type { z } from 'zod'
import { resolveProductAudience } from '../../lib/productCatalog/visibility.js'
import * as buyer from './buyer.js'
import * as interactions from './interactions.js'
import * as merchant from './merchant.js'
import { listProductReviews } from './public.js'
import { consumeReviewQuota } from './rateLimit.js'
import type { merchantReviewsQuerySchema, productReviewsQuerySchema } from './schema.js'

const idOf = (req: Request) => req.params.id as unknown as number

export function limitReviewWrites(scope: ReviewRateLimitScope): RequestHandler {
  return async (req, _res, next) => {
    try {
      await consumeReviewQuota(req.user!.userId, scope)
      next()
    } catch (err) { next(err) }
  }
}

export async function createForOrder(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await buyer.createOrderReview(req.user!.userId, idOf(req), req.body))
  } catch (err) { next(err) }
}

export async function updateForOrder(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await buyer.updateOrderReview(req.user!.userId, idOf(req), req.body))
  } catch (err) { next(err) }
}

export async function followUp(req: Request, res: Response, next: NextFunction) {
  try {
    res.status(201).json(await buyer.createFollowUp(req.user!.userId, idOf(req), req.body.text))
  } catch (err) { next(err) }
}

export async function ownOrder(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await buyer.findOwnOrder(req.user!.userId, idOf(req)))
  } catch (err) { next(err) }
}

export async function listForProduct(req: Request, res: Response, next: NextFunction) {
  try {
    const query = req.query as unknown as z.infer<typeof productReviewsQuerySchema>
    res.set('Cache-Control', 'private, no-store')
    res.json(await listProductReviews(idOf(req), query, resolveProductAudience(req.user), req.user?.userId))
  } catch (err) { next(err) }
}

export async function helpful(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await interactions.setHelpfulVote(idOf(req), req.user!.userId, req.method === 'PUT'))
  } catch (err) { next(err) }
}

export async function report(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await interactions.submitReviewReport(idOf(req), req.user!.userId, req.body)
    res.status(result.created ? 201 : 200).json(result.report)
  } catch (err) { next(err) }
}

export async function listForMerchant(req: Request, res: Response, next: NextFunction) {
  try {
    const query = req.query as unknown as z.infer<typeof merchantReviewsQuerySchema>
    res.json(await merchant.listMerchantReviews(req.user!.userId, query))
  } catch (err) { next(err) }
}

export async function merchantSummary(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await merchant.getMerchantReviewSummary(req.user!.userId))
  } catch (err) { next(err) }
}

export async function merchantReply(req: Request, res: Response, next: NextFunction) {
  try {
    const edit = req.method === 'PUT'
    const result = await merchant.writeMerchantReply(req.user!.userId, idOf(req), req.body.text, edit)
    res.status(edit ? 200 : 201).json(result)
  } catch (err) { next(err) }
}
