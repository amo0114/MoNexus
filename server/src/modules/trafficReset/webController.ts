import type { NextFunction, Request, Response } from 'express'
import { config } from '../../config/index.js'
import { unauthenticated } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import {
  confirmWebNewYearReset,
  createWebNewYearResetIntent,
  getWebNewYearResetIntentStatus,
  getWebNewYearResetOperation,
  getWebNewYearResetStatus,
} from './webNewYear.js'
import { processResetOperation } from './worker.js'

function requireUserId(req: Request): number {
  const userId = req.user?.userId
  if (!userId) throw unauthenticated()
  return userId
}

export async function getNewYear2027ResetStatus(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store')
    const data = await getWebNewYearResetStatus(requireUserId(req))
    res.json(data)
  } catch (err) {
    next(err)
  }
}

export async function createNewYear2027ResetIntent(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store')
    const data = await createWebNewYearResetIntent(requireUserId(req), req.body)
    res.json(data)
  } catch (err) {
    next(err)
  }
}

export async function confirmNewYear2027Reset(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store')
    const result = await confirmWebNewYearReset(requireUserId(req), req.body)
    res.status(202).json(result)
    if (config.nodeEnv !== 'test' && result.operationId) {
      void processResetOperation(result.operationId).catch(() => {
        logger.warn('initial web newyear reset attempt deferred to worker')
      })
    }
  } catch (err) {
    next(err)
  }
}

export async function getNewYear2027ResetOperation(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store')
    const data = await getWebNewYearResetOperation(requireUserId(req), String(req.params.operationId))
    res.json(data)
  } catch (err) {
    next(err)
  }
}

export async function getNewYear2027ResetIntentStatus(req: Request, res: Response, next: NextFunction) {
  try {
    res.set('Cache-Control', 'private, no-store')
    const data = await getWebNewYearResetIntentStatus(requireUserId(req), String(req.params.intentId))
    res.json(data)
  } catch (err) {
    next(err)
  }
}
