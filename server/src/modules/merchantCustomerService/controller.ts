import type { NextFunction, Request, Response } from 'express'
import { listCsCircuitStates, resetCsCircuitState } from '../../lib/ai/csCircuitBreaker.js'
import { AiTaskCancelledError } from '../../lib/ai/task.js'
import { forbidden } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  getMerchantCsConfigDetail,
  getMerchantCsKnowledgeVersion,
  listMerchantCsKnowledgeVersions,
  publishMerchantCsKnowledge,
  rollbackMerchantCsKnowledgeVersion,
  saveMerchantCsDraft,
  setMerchantCsAiPaused,
  updateMerchantCsSwitches,
} from './configService.js'
import { generateMerchantCsDraftSuggestion } from './draftAssist.js'
import { confirmMerchantCsPreviewPass, runMerchantCsPreviewSuite } from './preview.js'
import type {
  ConfirmPreviewInput,
  DraftAssistInput,
  PauseAiInput,
  PublishKnowledgeInput,
  RollbackKnowledgeInput,
  RunPreviewInput,
  SaveMerchantCsDraftInput,
  UpdateSwitchesInput,
} from './schema.js'

async function resolveOwnerMerchant(req: Request, allowSuspended: boolean): Promise<{ merchantId: number; userId: number }> {
  const userId = req.user!.userId
  if (await isAccountBanned(userId)) {
    throw forbidden('账号已被封禁')
  }
  const merchant = await prisma.merchant.findUnique({
    where: { userId },
    select: { id: true, status: true },
  })
  if (!merchant) {
    throw forbidden('仅店铺店主可管理客服配置与知识库')
  }
  if (merchant.status === 'active' || (allowSuspended && merchant.status === 'suspended')) {
    return { merchantId: merchant.id, userId }
  }
  throw forbidden('当前店铺状态不可执行该操作')
}

export async function getConfig(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchant(req, false)
    res.json(await getMerchantCsConfigDetail(merchantId))
  } catch (err) {
    next(err)
  }
}

export async function saveDraft(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.json(await saveMerchantCsDraft(merchantId, userId, req.body as SaveMerchantCsDraftInput))
  } catch (err) {
    next(err)
  }
}

export async function draftAssist(req: Request, res: Response, next: NextFunction) {
  const ac = new AbortController()
  const onResponseClose = () => {
    if (!res.writableFinished) ac.abort()
  }
  const onRequestAborted = () => ac.abort()
  res.on('close', onResponseClose)
  req.on('aborted', onRequestAborted)
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    const result = await generateMerchantCsDraftSuggestion(
      merchantId,
      userId,
      req.body as DraftAssistInput,
      ac.signal,
    )
    if (!ac.signal.aborted) res.json(result)
  } catch (err) {
    if (err instanceof AiTaskCancelledError || ac.signal.aborted) return
    next(err)
  } finally {
    res.off('close', onResponseClose)
    req.off('aborted', onRequestAborted)
  }
}

export async function runPreview(req: Request, res: Response, next: NextFunction) {
  const ac = new AbortController()
  const onResponseClose = () => {
    if (!res.writableFinished) ac.abort()
  }
  const onRequestAborted = () => ac.abort()
  res.on('close', onResponseClose)
  req.on('aborted', onRequestAborted)
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    const result = await runMerchantCsPreviewSuite(
      merchantId,
      userId,
      req.body as RunPreviewInput,
      ac.signal,
    )
    if (!ac.signal.aborted) res.status(201).json(result)
  } catch (err) {
    if (err instanceof AiTaskCancelledError || ac.signal.aborted) return
    next(err)
  } finally {
    res.off('close', onResponseClose)
    req.off('aborted', onRequestAborted)
  }
}

export async function confirmPreview(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.json(await confirmMerchantCsPreviewPass(merchantId, userId, Number(req.params.id), req.body as ConfirmPreviewInput))
  } catch (err) {
    next(err)
  }
}

export async function publishConfig(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.status(201).json(await publishMerchantCsKnowledge(merchantId, userId, req.body as PublishKnowledgeInput))
  } catch (err) {
    next(err)
  }
}

export async function updateSwitches(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.json(await updateMerchantCsSwitches(merchantId, userId, req.body as UpdateSwitchesInput))
  } catch (err) {
    next(err)
  }
}

export async function pauseAi(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.json(await setMerchantCsAiPaused(merchantId, userId, (req.body as PauseAiInput).aiPaused))
  } catch (err) {
    next(err)
  }
}

export async function rollbackVersion(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchant(req, false)
    res.json(await rollbackMerchantCsKnowledgeVersion(merchantId, userId, (req.body as RollbackKnowledgeInput).versionId))
  } catch (err) {
    next(err)
  }
}

export async function listVersions(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchant(req, false)
    res.json(await listMerchantCsKnowledgeVersions(merchantId))
  } catch (err) {
    next(err)
  }
}

export async function getVersion(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchant(req, false)
    res.json(await getMerchantCsKnowledgeVersion(merchantId, Number(req.params.id)))
  } catch (err) {
    next(err)
  }
}

// --- Admin Circuit Breaker Governance Handlers ---

export async function adminListCircuitStates(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ items: await listCsCircuitStates() })
  } catch (err) {
    next(err)
  }
}

export async function adminResetCircuit(req: Request, res: Response, next: NextFunction) {
  try {
    const updated = await resetCsCircuitState(
      req.user!.userId,
      String(req.params.scope),
      String((req.body as { reason: string }).reason),
    )
    res.json(updated)
  } catch (err) {
    next(err)
  }
}
