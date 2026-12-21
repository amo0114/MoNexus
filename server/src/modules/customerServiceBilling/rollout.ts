import { config } from '../../config/index.js'
import { aiCustomerServiceConfigReady, getAiRuntimeConfig } from '../../lib/ai/runtimeConfig.js'
import { lockPlatformAiConfigExclusive } from '../../lib/csLocks.js'
import { conflict, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import {
  fromCustomerServiceRolloutMode,
  getCsRolloutMode,
  systemConfigDescriptions,
  type CustomerServiceRolloutMode,
  type ProtectedCsRolloutConfigKey,
} from '../../lib/systemConfig.js'
import type { UpdateRolloutInput } from './schema.js'

export async function getAdminRolloutStatus() {
  const [csPreSalesMode, csTrialMode, csPaidPurchaseMode, runtime] = await Promise.all([
    getCsRolloutMode('csPreSalesMode'),
    getCsRolloutMode('csTrialMode'),
    getCsRolloutMode('csPaidPurchaseMode'),
    getAiRuntimeConfig(),
  ])

  return {
    csPreSalesMode,
    csTrialMode,
    csPaidPurchaseMode,
    aiRuntime: {
      version: runtime.version,
      enabled: runtime.enabled,
      apiKeyConfigured: runtime.apiKeyConfigured,
      credentialError: runtime.credentialError,
      customerServiceAiEnabled: runtime.customerServiceAiEnabled,
      customerServiceAiReasoningMode: runtime.customerServiceAiReasoningMode,
      customerServiceAiAudience: runtime.customerServiceAiAudience,
    },
    // Process-local deployment status of this API instance (does not reflect remote worker replicas).
    processRole: config.processRole,
    aiOutboundHardDisabled: config.ai.outboundHardDisabled,
  }
}

/**
 * Dedicated admin write endpoint for protected tri-state rollout switches
 * (`csPreSalesMode`, `csTrialMode`, `csPaidPurchaseMode`).
 * Shares Slot 2 EX (`pg_advisory_xact_lock(20261008, 1)`) with `updateAiSettings`
 * and strictly cross-validates delivery capability before committing.
 */
export async function updateAdminRollout(adminUserId: number, input: UpdateRolloutInput) {
  await prisma.$transaction(async (tx) => {
    await lockPlatformAiConfigExclusive(tx)

    const [currentPreSales, currentTrial, currentPaid, runtime] = await Promise.all([
      getCsRolloutMode('csPreSalesMode', tx),
      getCsRolloutMode('csTrialMode', tx),
      getCsRolloutMode('csPaidPurchaseMode', tx),
      getAiRuntimeConfig(tx),
    ])

    const nextPreSales = input.csPreSalesMode ?? currentPreSales
    const nextTrial = input.csTrialMode ?? currentTrial
    const nextPaid = input.csPaidPurchaseMode ?? currentPaid

    const csAiReady = aiCustomerServiceConfigReady(runtime)

    // Cross-validation matrix (design.md §6 / P1-R4-01): every merchant allowed to pay or claim trial
    // must be guaranteed complete delivery capability (including a verified model context window).
    if (nextTrial === 'all') {
      if (nextPreSales !== 'all' || !csAiReady || runtime.customerServiceAiAudience !== 'all') {
        throw conflict('开启全量免费试用前，必须满足 csPreSalesMode=all、AI 总开关与客服 AI 已启用且 API Key 可用、当前模型已登记受信任上下文窗口、且 customerServiceAiAudience=all')
      }
    }
    if (nextTrial === 'pilot') {
      if (nextPreSales === 'off' || !csAiReady) {
        throw conflict('开启试点免费试用前，必须满足 csPreSalesMode 为 pilot/all 且 AI 总开关、客服 AI、可用 API Key 及受信任模型上下文窗口均已就绪')
      }
    }
    if (nextPaid === 'all') {
      if (nextPreSales !== 'all' || !csAiReady || runtime.customerServiceAiAudience !== 'all') {
        throw conflict('开启全量付费购买前，必须满足 csPreSalesMode=all、AI 总开关与客服 AI 已启用且 API Key 可用、当前模型已登记受信任上下文窗口、且 customerServiceAiAudience=all')
      }
    }
    if (nextPaid === 'pilot') {
      if (nextPreSales === 'off' || !csAiReady) {
        throw conflict('开启试点付费购买前，必须满足 csPreSalesMode 为 pilot/all 且 AI 总开关、客服 AI、可用 API Key 及受信任模型上下文窗口均已就绪')
      }
    }

    const updates: Array<[ProtectedCsRolloutConfigKey, CustomerServiceRolloutMode, CustomerServiceRolloutMode]> = [
      ['csPreSalesMode', currentPreSales, nextPreSales],
      ['csTrialMode', currentTrial, nextTrial],
      ['csPaidPurchaseMode', currentPaid, nextPaid],
    ]

    const changed: Record<string, { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode }> = {}
    for (const [key, prevMode, nextMode] of updates) {
      if (prevMode === nextMode) continue
      const numVal = fromCustomerServiceRolloutMode(nextMode)
      await tx.systemConfig.upsert({
        where: { key },
        create: {
          key,
          value: numVal,
          description: systemConfigDescriptions[key],
          updatedBy: adminUserId,
        },
        update: {
          value: numVal,
          description: systemConfigDescriptions[key],
          updatedBy: adminUserId,
        },
      })
      changed[key] = { from: prevMode, to: nextMode }
    }

    if (Object.keys(changed).length > 0) {
      await tx.adminLog.create({
        data: {
          adminUserId,
          action: '更新客服开放模式',
          targetType: 'systemConfig',
          detail: JSON.stringify(changed),
        },
      })
    }
  })

  return getAdminRolloutStatus()
}

export async function setAdminMerchantCsPilot(adminUserId: number, merchantId: number, pilot: boolean) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Merchant" WHERE "id" = ${merchantId} FOR UPDATE`
    const merchant = await tx.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, name: true, customerServiceAiPilot: true },
    })
    if (!merchant) throw notFound('商家不存在')

    if (merchant.customerServiceAiPilot !== pilot) {
      await tx.merchant.update({
        where: { id: merchantId },
        data: { customerServiceAiPilot: pilot },
      })
      await tx.adminLog.create({
        data: {
          adminUserId,
          action: pilot ? '加入客服 AI 试点白名单' : '移出客服 AI 试点白名单',
          targetType: 'merchant',
          targetId: merchantId,
          detail: JSON.stringify({ previousPilot: merchant.customerServiceAiPilot, pilot }),
        },
      })
    }

    return {
      merchantId: merchant.id,
      shopName: merchant.name,
      customerServiceAiPilot: pilot,
    }
  })
}
