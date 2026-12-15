import { Router, type RequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import { config } from '../../config/index.js'
import { authenticate } from '../../middlewares/auth.js'
import { notFound } from '../../lib/httpError.js'
import { validate } from '../../middlewares/validate.js'
import { context, list, record, remove } from './controller.js'
import { pageSchema, removeSchema, viewSchema } from './schema.js'

export const historyPath = '/api/me/browsing-history'
export const noStoreHistory: RequestHandler = (_req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
  next()
}

// Short-circuit before rate limiting, body parsing, JWT auth, and active-day
// side effects so HISTORY_MODE=off returns a uniform non-cacheable 404 with zero DB work.
export const rejectWhenHistoryOff: RequestHandler = (_req, _res, next) => {
  if (config.browsingHistory.mode === 'off') {
    next(notFound('浏览记录不可用'))
    return
  }
  next()
}

// Independent from Redis so GET and DELETE work while the queue is offline.
// These admission limits are per replica; the enqueue control in Redis is global.
function actorLimit(limit: number) {
  return rateLimit({
    windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: req => 'history:' + req.user!.userId,
    message: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } },
  })
}

// A busy history endpoint must not spend the generic API quota used for
// orders. Cap source IP before JSON and JWT, then apply account/DB budgets.
export const historyIpLimit = rateLimit({
  windowMs: 60_000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } },
})

const reads = actorLimit(30)
const dispatch = actorLimit(30)
const deletes = actorLimit(12)
export const historyRoutes = Router()
historyRoutes.use(authenticate)
historyRoutes.get('/context', reads, context)
historyRoutes.get('/', reads, validate({ query: pageSchema }), list)
historyRoutes.post('/', dispatch, validate(viewSchema), record)
// Use JSON, not an item ID in the path: generic access logs do not retain
// item identifiers or the generation credential for this private feature.
historyRoutes.delete('/', deletes, validate(removeSchema), remove)
historyRoutes.use((_req, _res, next) => next(notFound('浏览记录不可用')))
