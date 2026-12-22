import type { NextFunction, Request, Response } from 'express'
import { forbidden } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { applyAdminOutageCompensation, applyAdminRefundAdjustment } from './adjustments.js'
import { getAdminCsObservability } from './observability.js'
import {
  createAdminPlan,
  getAdminPlan,
  listAdminPlans,
  listMerchantPurchasablePlans,
  setAdminPlanStatus,
  updateAdminPlan,
} from './plans.js'
import { claimFreeTrial, purchasePaidPlan } from './purchase.js'
import {
  getAdminCsMerchantDetail,
  getAdminEntitlementById,
  getAdminOrderByNo,
  getMerchantEntitlementById,
  getMerchantOrderByNo,
  listAdminCsMerchants,
  listAdminEntitlements,
  listAdminOrders,
  listAdminQuotaLedger,
  listMerchantEntitlements,
  listMerchantOrders,
  listMerchantQuotaLedger,
} from './queries.js'
import { getAdminRolloutStatus, setAdminMerchantCsPilot, updateAdminRollout } from './rollout.js'
import {
  parseIdempotencyKeyHeader,
  type ClaimTrialPlanInput,
  type CreatePlanInput,
  type OutageCompensationInput,
  type PurchasePaidPlanInput,
  type RefundAdjustmentInput,
  type UpdatePlanInput,
  type UpdateRolloutInput,
} from './schema.js'

/**
 * Resolve the calling owner's merchant record.
 * - `allowSuspended = true`: permits `active` or `suspended` owners (read-only billing reconciliation).
 * - `allowSuspended = false`: permits ONLY `active` owners.
 * - Staff members without their own merchant (or banned owners) ALWAYS receive 403 FORBIDDEN.
 */
async function resolveOwnerMerchantId(req: Request, allowSuspended: boolean): Promise<{ merchantId: number; userId: number }> {
  const userId = req.user!.userId
  if (await isAccountBanned(userId)) {
    throw forbidden('账号已被封禁')
  }
  const merchant = await prisma.merchant.findUnique({
    where: { userId },
    select: { id: true, status: true },
  })
  if (!merchant) {
    throw forbidden('仅店铺店主可访问付费客服账单与购买功能')
  }
  if (merchant.status === 'active') {
    return { merchantId: merchant.id, userId }
  }
  if (allowSuspended && merchant.status === 'suspended') {
    return { merchantId: merchant.id, userId }
  }
  throw forbidden('当前店铺状态不可执行该操作')
}

// --- Merchant Owner Handlers ---

export async function merchantListPlans(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, false)
    res.json(await listMerchantPurchasablePlans(merchantId))
  } catch (err) {
    next(err)
  }
}

export async function merchantPurchasePlan(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchantId(req, false)
    const idempotencyKey = parseIdempotencyKeyHeader(req.header('idempotency-key'))
    const result = await purchasePaidPlan(merchantId, userId, idempotencyKey, req.body as PurchasePaidPlanInput)
    res.status(result.replayed ? 200 : 201).json(result)
  } catch (err) {
    next(err)
  }
}

export async function merchantClaimTrial(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId, userId } = await resolveOwnerMerchantId(req, false)
    const idempotencyKey = parseIdempotencyKeyHeader(req.header('idempotency-key'))
    const result = await claimFreeTrial(merchantId, userId, idempotencyKey, req.body as ClaimTrialPlanInput)
    res.status(result.replayed ? 200 : 201).json(result)
  } catch (err) {
    next(err)
  }
}

export async function merchantListOrders(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, true)
    res.json(await listMerchantOrders(merchantId, req.query as unknown as { page: number; pageSize: number; status?: string }))
  } catch (err) {
    next(err)
  }
}

export async function merchantGetOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, true)
    res.json(await getMerchantOrderByNo(merchantId, String(req.params.orderNo)))
  } catch (err) {
    next(err)
  }
}

export async function merchantListEntitlements(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, true)
    res.json(await listMerchantEntitlements(merchantId, req.query as unknown as { page: number; pageSize: number; status?: string }))
  } catch (err) {
    next(err)
  }
}

export async function merchantGetEntitlement(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, true)
    res.json(await getMerchantEntitlementById(merchantId, Number(req.params.id)))
  } catch (err) {
    next(err)
  }
}

export async function merchantListQuotaLedger(req: Request, res: Response, next: NextFunction) {
  try {
    const { merchantId } = await resolveOwnerMerchantId(req, false)
    res.json(
      await listMerchantQuotaLedger(
        merchantId,
        req.query as unknown as { page: number; pageSize: number; entitlementId?: number; kind?: string },
      ),
    )
  } catch (err) {
    next(err)
  }
}

// --- Admin Handlers ---

export async function adminListPlans(req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ items: await listAdminPlans(req.query as { status?: string; planType?: string }) })
  } catch (err) {
    next(err)
  }
}

export async function adminGetPlan(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getAdminPlan(Number(req.params.id)))
  } catch (err) {
    next(err)
  }
}

export async function adminCreatePlan(req: Request, res: Response, next: NextFunction) {
  try {
    const created = await createAdminPlan(req.user!.userId, req.body as CreatePlanInput)
    res.status(201).json(created)
  } catch (err) {
    next(err)
  }
}

export async function adminUpdatePlan(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await updateAdminPlan(req.user!.userId, Number(req.params.id), req.body as UpdatePlanInput))
  } catch (err) {
    next(err)
  }
}

export async function adminActivatePlan(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await setAdminPlanStatus(req.user!.userId, Number(req.params.id), 'active'))
  } catch (err) {
    next(err)
  }
}

export async function adminDeactivatePlan(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await setAdminPlanStatus(req.user!.userId, Number(req.params.id), 'inactive'))
  } catch (err) {
    next(err)
  }
}

export async function adminGetRollout(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getAdminRolloutStatus())
  } catch (err) {
    next(err)
  }
}

export async function adminUpdateRollout(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await updateAdminRollout(req.user!.userId, req.body as UpdateRolloutInput))
  } catch (err) {
    next(err)
  }
}

export async function adminListOrders(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(
      await listAdminOrders(
        req.query as unknown as {
          page: number
          pageSize: number
          merchantId?: number
          status?: string
          planType?: string
        },
      ),
    )
  } catch (err) {
    next(err)
  }
}

export async function adminGetOrder(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getAdminOrderByNo(String(req.params.orderNo)))
  } catch (err) {
    next(err)
  }
}

export async function adminRefundAdjustment(req: Request, res: Response, next: NextFunction) {
  try {
    const idempotencyKey = parseIdempotencyKeyHeader(req.header('idempotency-key'))
    const result = await applyAdminRefundAdjustment(
      req.user!.userId,
      String(req.params.orderNo),
      idempotencyKey,
      req.body as RefundAdjustmentInput,
    )
    res.status(200).json(result)
  } catch (err) {
    next(err)
  }
}

export async function adminOutageCompensation(req: Request, res: Response, next: NextFunction) {
  try {
    const idempotencyKey = parseIdempotencyKeyHeader(req.header('idempotency-key'))
    const result = await applyAdminOutageCompensation(
      req.user!.userId,
      String(req.params.orderNo),
      idempotencyKey,
      req.body as OutageCompensationInput,
    )
    res.status(result.replayed ? 200 : 201).json(result)
  } catch (err) {
    next(err)
  }
}

export async function adminListEntitlements(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(
      await listAdminEntitlements(
        req.query as unknown as {
          page: number
          pageSize: number
          merchantId?: number
          status?: string
          planType?: string
        },
      ),
    )
  } catch (err) {
    next(err)
  }
}

export async function adminGetEntitlement(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getAdminEntitlementById(Number(req.params.id)))
  } catch (err) {
    next(err)
  }
}

export async function adminListQuotaLedger(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(
      await listAdminQuotaLedger(
        req.query as unknown as {
          page: number
          pageSize: number
          merchantId?: number
          entitlementId?: number
          kind?: string
        },
      ),
    )
  } catch (err) {
    next(err)
  }
}

export async function adminListMerchants(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(
      await listAdminCsMerchants(
        req.query as unknown as {
          page: number
          pageSize: number
          pilot?: 'true' | 'false'
          search?: string
        },
      ),
    )
  } catch (err) {
    next(err)
  }
}

export async function adminGetMerchant(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getAdminCsMerchantDetail(Number(req.params.merchantId)))
  } catch (err) {
    next(err)
  }
}

export async function adminSetMerchantPilot(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await setAdminMerchantCsPilot(req.user!.userId, Number(req.params.merchantId), Boolean(req.body.pilot)))
  } catch (err) {
    next(err)
  }
}

export async function adminGetObservability(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(
      await getAdminCsObservability(
        req.query as unknown as { days: 1 | 7 | 30; includeMaskedEmail?: boolean },
      ),
    )
  } catch (err) {
    next(err)
  }
}
