// add-paid-customer-service-v1 (M4 / B2): Read-only shop-scoped consumption health
// for active & suspended merchant owners (zero cross-shop data, zero buyer PII).

import type { Prisma } from '@prisma/client'
import { merchantBurnCircuitScope } from '../../lib/ai/csCircuitBreaker.js'
import { isAiOutboundHardDisabled } from '../../lib/ai/runtimeConfig.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValues } from '../../lib/systemConfig.js'
import { readMerchantActiveServicePeriod } from './readEntitlement.js'

type DbClient = Prisma.TransactionClient | typeof prisma

export const CS_TREND_SHORT_WINDOW_MIN = 10

export interface MerchantConsumptionHealth {
  hasActiveEntitlement: boolean
  activeEntitlementId: number | null
  lowWatermarkPercent: number
  lowWatermarkThreshold: number
  totalReplies: number
  usedReplies: number
  remainingReplies: number
  isLowWatermark: boolean
  isExhausted: boolean
  burnCircuit: {
    state: 'closed' | 'open' | 'half_open'
    isOpen: boolean
    openedUntil: Date | null
    updatedAt: Date | null
  }
  trendWindowMin: number
  configuredBurnWindowMin: number
  recentConsumed10m: number
  recentConsumed24h: number
  aiOutboundHardDisabled: boolean
  aiOutboundHardDisabledScope: 'api_instance'
}

/**
 * Pure low-watermark threshold matching M3 `publish.ts` (`Math.ceil(T * pct / 100)`).
 */
export function computeCsLowWatermarkThreshold(totalReplies: number, lowWatermarkPercent: number): number {
  const safeTotal = Math.max(0, Math.trunc(totalReplies))
  const safePct = Math.max(1, Math.min(99, Math.trunc(lowWatermarkPercent)))
  return Math.ceil((safeTotal * safePct) / 100)
}

/**
 * Aggregate shop-scoped consumption health for the owning merchant.
 * - Counts ONLY committed `ai_reply_consume` rows (never pending, clarify, or suppressed).
 * - Never fabricates `openedAt` (CustomerServiceAiCircuitState stores `openedUntil` and `updatedAt`).
 * - Clearly labels fixed 10-min trend window (`trendWindowMin=10`) vs configured burn window.
 * - Clearly scopes `aiOutboundHardDisabled` to the current API process instance.
 */
export async function readMerchantConsumptionHealth(
  db: DbClient,
  merchantId: number,
  dbNowOverride?: Date,
): Promise<MerchantConsumptionHealth> {
  const dbNow = dbNowOverride ?? (await readDbClockTimestamp(db))
  const tenMinAgo = new Date(dbNow.getTime() - CS_TREND_SHORT_WINDOW_MIN * 60_000)
  const dayAgo = new Date(dbNow.getTime() - 24 * 60 * 60_000)

  const [activePeriod, sysCfg, burnRow, recentConsumed10m, recentConsumed24h] = await Promise.all([
    readMerchantActiveServicePeriod(db, merchantId, dbNow),
    getSystemConfigValues(['csAiQuotaLowWatermarkPercent', 'csAiMerchantBurnWindowMin'], db),
    db.customerServiceAiCircuitState.findUnique({
      where: { scope: merchantBurnCircuitScope(merchantId) },
      select: { state: true, openedUntil: true, updatedAt: true },
    }),
    db.customerServiceQuotaLedger.count({
      where: {
        merchantId,
        kind: 'ai_reply_consume',
        createdAt: { gte: tenMinAgo, lte: dbNow },
      },
    }),
    db.customerServiceQuotaLedger.count({
      where: {
        merchantId,
        kind: 'ai_reply_consume',
        createdAt: { gte: dayAgo, lte: dbNow },
      },
    }),
  ])

  const activeEntId = activePeriod?.activeEntitlement?.id ?? null
  const entitlement = activeEntId !== null
    ? await db.customerServiceEntitlement.findUnique({
        where: { id: activeEntId },
        select: { id: true, includedReplies: true, bonusReplies: true, usedReplies: true, remainingReplies: true },
      })
    : null

  const hasActiveEntitlement = entitlement !== null
  const totalReplies = entitlement ? entitlement.includedReplies + entitlement.bonusReplies : 0
  const usedReplies = entitlement ? entitlement.usedReplies : 0
  const remainingReplies = entitlement ? entitlement.remainingReplies : 0
  const lowWatermarkPercent = sysCfg.csAiQuotaLowWatermarkPercent
  const lowWatermarkThreshold = hasActiveEntitlement
    ? computeCsLowWatermarkThreshold(totalReplies, lowWatermarkPercent)
    : 0
  const isExhausted = hasActiveEntitlement && remainingReplies <= 0
  const isLowWatermark = hasActiveEntitlement && remainingReplies > 0 && remainingReplies <= lowWatermarkThreshold

  const rawBurnState = burnRow?.state === 'open' || burnRow?.state === 'half_open' ? burnRow.state : 'closed'
  const burnIsOpen = Boolean(
    burnRow
    && (burnRow.state === 'open' || burnRow.state === 'half_open')
    && burnRow.openedUntil !== null
    && burnRow.openedUntil.getTime() > dbNow.getTime(),
  )

  return {
    hasActiveEntitlement,
    activeEntitlementId: entitlement?.id ?? null,
    lowWatermarkPercent,
    lowWatermarkThreshold,
    totalReplies,
    usedReplies,
    remainingReplies,
    isLowWatermark,
    isExhausted,
    burnCircuit: {
      state: rawBurnState,
      isOpen: burnIsOpen,
      openedUntil: burnRow?.openedUntil ?? null,
      updatedAt: burnRow?.updatedAt ?? null,
    },
    trendWindowMin: CS_TREND_SHORT_WINDOW_MIN,
    configuredBurnWindowMin: sysCfg.csAiMerchantBurnWindowMin,
    recentConsumed10m,
    recentConsumed24h,
    aiOutboundHardDisabled: isAiOutboundHardDisabled(),
    aiOutboundHardDisabledScope: 'api_instance',
  }
}
