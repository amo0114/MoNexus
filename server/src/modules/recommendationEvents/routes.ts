import { Router, type Request, type Response, type NextFunction } from 'express'
import { authenticateIfPresent, requireActiveUserIfPresent } from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import { HttpError } from '../../lib/httpError.js'
import { EVENT_BATCH_TOO_LARGE_MESSAGE, eventBatchSchema, MAX_EVENTS_PER_BATCH, type ReportQuery } from './schema.js'
import { recordRecommendationEvents } from './service.js'
import { getRecommendationReport } from './report.js'

function validateBatchLength(req: Request, _res: Response, next: NextFunction) {
  const events = req.body?.events
  // Zod 3 still parses each element after detecting that an array exceeds its maximum length.
  if (Array.isArray(events) && events.length > MAX_EVENTS_PER_BATCH) {
    next(new HttpError(400, 'VALIDATION_ERROR', '参数校验失败', [
      { field: 'body.events', message: EVENT_BATCH_TOO_LARGE_MESSAGE },
    ]))
    return
  }
  next()
}

export const recommendationEventRoutes = Router()
recommendationEventRoutes.post('/events', authenticateIfPresent, requireActiveUserIfPresent, validateBatchLength, validate(eventBatchSchema),
  async (req, res, next) => {
    try { await recordRecommendationEvents(req.body, req.user?.userId); res.status(204).end() } catch (err) { next(err) }
  })

// Mounted on the existing admin router, after its authentication/admin/MFA guards.
export async function recommendationReport(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store').json(await getRecommendationReport(req.query as ReportQuery))
  } catch (err) { next(err) }
}
