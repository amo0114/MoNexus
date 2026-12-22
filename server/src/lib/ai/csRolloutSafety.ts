// add-ai-model-channel-registry (PR 1):
// Shared Slot 2 EX (`pg_advisory_xact_lock(20261008, 1)`) commercial rollout safety helper.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - MUST be called ONLY while holding `lockPlatformAiConfigExclusive(tx)`.
// - Atomically downgrades `csPaidPurchaseMode` and `csTrialMode` whenever current AI runtime
//   settings (including channel model capability resolution) can no longer deliver paid/trial
//   CS coverage.
// - NEVER closes `csPreSalesMode` (human pre-sales stays operational) and NEVER auto-upgrades
//   or re-enables commercial rollout switches after a model is registered/restored (R15).

import type { Prisma } from '@prisma/client'
import {
  fromCustomerServiceRolloutMode,
  getCsRolloutMode,
  systemConfigDescriptions,
  type CustomerServiceRolloutMode,
} from '../systemConfig.js'
import { aiCustomerServiceConfigReady, type AiRuntimeSettings } from './runtimeConfig.js'

export interface CommercialRolloutDowngradeResult {
  downgradedCsPaidPurchaseMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null
  downgradedCsTrialMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null
}

export async function downgradeCsCommercialRolloutIfNeededInTx(
  tx: Prisma.TransactionClient,
  adminUserId: number,
  nextRuntime: Pick<
    AiRuntimeSettings,
    'enabled' | 'customerServiceAiEnabled' | 'customerServiceAiAudience' | 'apiKey' | 'credentialError' | 'modelResolution'
  >,
): Promise<CommercialRolloutDowngradeResult> {
  const nextCsAiReady = aiCustomerServiceConfigReady(nextRuntime)
  const [currentPaidMode, currentTrialMode, currentPreSalesMode] = await Promise.all([
    getCsRolloutMode('csPaidPurchaseMode', tx),
    getCsRolloutMode('csTrialMode', tx),
    getCsRolloutMode('csPreSalesMode', tx),
  ])

  const computeDowngradedMode = (current: CustomerServiceRolloutMode): CustomerServiceRolloutMode => {
    if (!nextCsAiReady && current !== 'off') return 'off'
    if (nextCsAiReady && nextRuntime.customerServiceAiAudience === 'pilot' && current === 'all') {
      return currentPreSalesMode === 'off' ? 'off' : 'pilot'
    }
    return current
  }

  let downgradedCsPaidPurchaseMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null = null
  let downgradedCsTrialMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null = null

  const targetPaidMode = computeDowngradedMode(currentPaidMode)
  const targetTrialMode = computeDowngradedMode(currentTrialMode)

  if (targetPaidMode !== currentPaidMode) {
    const nextValue = fromCustomerServiceRolloutMode(targetPaidMode)
    await tx.systemConfig.upsert({
      where: { key: 'csPaidPurchaseMode' },
      create: {
        key: 'csPaidPurchaseMode',
        value: nextValue,
        description: systemConfigDescriptions.csPaidPurchaseMode,
        updatedBy: adminUserId,
      },
      update: {
        value: nextValue,
        description: systemConfigDescriptions.csPaidPurchaseMode,
        updatedBy: adminUserId,
      },
    })
    downgradedCsPaidPurchaseMode = { from: currentPaidMode, to: targetPaidMode }
  }

  if (targetTrialMode !== currentTrialMode) {
    const nextValue = fromCustomerServiceRolloutMode(targetTrialMode)
    await tx.systemConfig.upsert({
      where: { key: 'csTrialMode' },
      create: {
        key: 'csTrialMode',
        value: nextValue,
        description: systemConfigDescriptions.csTrialMode,
        updatedBy: adminUserId,
      },
      update: {
        value: nextValue,
        description: systemConfigDescriptions.csTrialMode,
        updatedBy: adminUserId,
      },
    })
    downgradedCsTrialMode = { from: currentTrialMode, to: targetTrialMode }
  }

  return {
    downgradedCsPaidPurchaseMode,
    downgradedCsTrialMode,
  }
}
