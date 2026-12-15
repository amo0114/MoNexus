import type { NextFunction, Request, Response } from 'express'
import { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { HttpError, notFound } from '../../lib/httpError.js'
import { requireActiveUser } from '../../middlewares/auth.js'
import { historyEnqueue } from './metrics.js'
import { getHistoryContext, listHistory, removeHistory } from './persistence.js'
import type { PageQuery } from './schema.js'
import { verifyContext } from './tokens.js'
import { getHistoryQueue } from './worker.js'

type Operation = 'read' | 'record' | 'remove'
const slots: Record<Operation, number> = { read: 2, record: 2, remove: 1 }
const inflight: Record<Operation, number> = { read: 0, record: 0, remove: 0 }
const paused = () => new HttpError(503, 'HISTORY_UNAVAILABLE', '浏览记录暂不可用，请稍后再试')
function transientDb(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false
  return ['P2024', 'P2028'].includes(error.code) ||
    (error.code === 'P2010' && ['55P03', '57014'].includes(String(error.meta?.code)))
}
function assertAvailable(req: Request, operation: Operation) {
  if (config.browsingHistory.mode === 'off' || req.user?.role === 'admin') throw notFound('浏览记录不可用')
  if (operation === 'record' && config.browsingHistory.mode !== 'queued') throw paused()
}

// Only these endpoints consume this bounded budget. Admitting before the
// expensive live-session check protects the shared pool; keep slots until the
// actual DB work finishes, not until the browser disconnects.
export function historyHandler(operation: Operation, run: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    let admitted = false
    try {
      assertAvailable(req, operation)
      if (inflight[operation] >= slots[operation]) throw paused()
      inflight[operation]++
      admitted = true
      if (operation === 'record') {
        const queue = getHistoryQueue()
        try {
          if (!queue) throw paused()
          await queue.verify()
        } catch {
          historyEnqueue.inc({ outcome: 'unavailable' })
          throw paused()
        }
      }
      await new Promise<void>((resolve, reject) => {
        void requireActiveUser(req, res, err => err ? reject(err) : resolve()).catch(reject)
      })
      if (!res.destroyed) await run(req, res)
    } catch (error) {
      if ((error instanceof HttpError && error.status === 503) || transientDb(error)) {
        res.set('Retry-After', '3')
      }
      next(transientDb(error) ? paused() : error)
    } finally {
      if (admitted) inflight[operation]--
    }
  }
}

export const context = historyHandler('read', async (req, res) => {
  res.json({ ...await getHistoryContext(req.user!.userId), writesEnabled: config.browsingHistory.mode === 'queued' })
})
export const list = historyHandler('read', async (req, res) => {
  res.json(await listHistory(req.user!.userId, req.query as unknown as PageQuery))
})
export const record = historyHandler('record', async (req, res) => {
  const userId = req.user!.userId
  const generation = verifyContext(userId, req.body.context)
  const queue = getHistoryQueue()
  if (!queue) throw paused()
  let result
  try {
    result = await queue.enqueue(userId, req.body.productId, generation)
  } catch {
    historyEnqueue.inc({ outcome: 'unavailable' })
    throw paused()
  }
  historyEnqueue.inc({ outcome: result })
  if (result === 'limited') {
    res.set('Retry-After', '60')
    throw new HttpError(429, 'RATE_LIMITED', '请求过于频繁，请稍后再试')
  }
  if (result === 'full') throw paused()
  // Intentionally identical for duplicate, hidden, missing or real product.
  // Only the asynchronous consumer checks product visibility.
  res.status(202).end()
})
export const remove = historyHandler('remove', async (req, res) => {
  const userId = req.user!.userId
  const result = await removeHistory(userId, verifyContext(userId, req.body.context), req.body.productId)
  res.json(result)
})
