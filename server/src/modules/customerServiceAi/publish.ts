// add-paid-customer-service-v1 (M3b / SPEC-01 / SPEC-08 / SPEC-A1 / P1-04 / P1-05):
// Checkpoint ②/③ shared authoritative validator, burn-breaker governance tx,
// lease-guarded terminal transition, and deadlock-free Checkpoint ③ ACID publish tx.
//
// Global lock orders strictly honored here:
// - Checkpoint ② burn governance tx:
//     4 SH (Merchant) -> 6 SH (MerchantCsConfig) -> 7 SH (PeriodGroup -> Entitlement) -> 9 EX (merchant_burn:<id>)
// - Lease-guarded terminal transition (`handoff` / `discarded_stale` / `failed_terminal`):
//     5 EX (Conversation / Ticket) -> 8 EX (CustomerServiceAiTask)
// - Checkpoint ③ ACID publish tx:
//     [1 Order SH] -> 2 SH (20261008) -> 3 SH (20260727 buyer+owner uid ASC) -> 4 SH (Merchant)
//     -> 5 EX (Conversation / Ticket) -> 6 SH (MerchantCsConfig)
//     -> 7 EX (PeriodGroup -> Entitlement, PRE-LOCKED before 8 & 9 per P1-05)
//     -> 8 EX (CustomerServiceAiTask)
//     -> 9 (fixed 3-scope order: merchant:<id> SH -> merchant_burn:<id> EX -> platform SH)

import type {
  CustomerServiceAiTask,
  CustomerServiceEntitlement,
  CustomerServicePeriodGroup,
  Merchant,
  MerchantCsConfig,
  PreSalesConversation,
  Prisma,
  SupportTicket,
} from '@prisma/client'
import {
  closeMerchantBurnProbeInTx,
  lockCsCircuitScopesInTx,
  merchantBurnCircuitScope,
  merchantCircuitScope,
  openMerchantBurnCircuitInTx,
  PLATFORM_CIRCUIT_SCOPE,
  type CsCircuitScope,
  type LockedCsCircuitRow,
} from '../../lib/ai/csCircuitBreaker.js'
import { csAiBurnBreakerTripsTotal, csAiGuardRejectionsTotal } from '../../lib/ai/metrics.js'
import {
  aiCustomerServiceEnabled,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
  type AiRuntimeSettings,
} from '../../lib/ai/runtimeConfig.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantCsConfigShared,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
  lockPreSalesConversationForUpdate,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { csAiTasksTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import {
  getCsRolloutMode,
  getSystemConfigValues,
  isRolloutModeCoveringMerchant,
} from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { consumePaidReplyQuotaInTx } from '../customerServiceBilling/index.js'
import type { CsTaskChannel } from '../customerServiceTasks/index.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT,
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  isValidCsAiDisclosureVersion,
} from '../legal/documents.js'
import { isOperatingMerchant } from '../merchantGovernance/accessPolicy.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import { publishPreSalesAiMessageInTx } from '../preSales/aiPublish.js'
import {
  appendPreSalesEvent,
  emitPreSalesCsSyncInTx,
  isAiAudienceCoveringMerchant,
  notifyPreSalesMerchantSide,
} from '../preSales/core.js'
import { publishAfterSalesAiMessageInTx } from '../support/aiPublish.js'
import {
  appendEvent,
  computeOrderStateDigestInTx,
  contentHash,
  emitSupportTicketCsSyncInTx,
  lockTicket,
} from '../support/core.js'
import { notifyMerchantSide } from '../support/merchantMembers.js'

export type PublishTx = Prisma.TransactionClient

/** Pure burn threshold helper (`T = includedReplies + bonusReplies`, `Math.ceil`, P1-05). */
export function computeMerchantBurnThreshold(
  totalReplies: number,
  minCount: number,
  percentOfEntitlement: number,
): number {
  const safeTotal = Math.max(0, Math.trunc(totalReplies))
  const safeMin = Math.max(1, Math.trunc(minCount))
  const safePct = Math.max(1, Math.trunc(percentOfEntitlement))
  return Math.max(safeMin, Math.ceil((safeTotal * safePct) / 100))
}

/** Pure low-watermark threshold helper (`T = includedReplies + bonusReplies`, `Math.ceil`, P1-05). */
export function computeLowWatermarkThreshold(
  totalReplies: number,
  lowWatermarkPercent: number,
): number {
  const safeTotal = Math.max(0, Math.trunc(totalReplies))
  const safePct = Math.max(1, Math.min(99, Math.trunc(lowWatermarkPercent)))
  return Math.ceil((safeTotal * safePct) / 100)
}

export interface BurnObservedSnapshot {
  effectiveWindowStart: Date
  windowConsumes: number
  eligibleInFlight: number
  burnObserved: number
}

export interface FrozenTaskS3Snapshot {
  readonly channel: CsTaskChannel
  readonly merchantId: number
  readonly conversationId: number
  readonly triggerMessageId: number
  readonly buyerMessageEpoch: number
  readonly entitlementId: number
  readonly periodGroupId: number
  readonly knowledgeVersionIdSnapshot: number
  readonly configAuthEpochSnapshot: number
  readonly runtimeConfigVersionSnapshot: number
  readonly sourceProductIdSnapshot: number | null
  readonly orderId: number | null
  readonly orderStateDigest: string | null
  readonly orderLatestEventIdSnapshot: number | null
}

/**
 * Single-statement consistency-snapshot burn observation (`P1-05`):
 * Computes `windowConsumes` + `eligibleInFlight` in ONE PostgreSQL SQL statement
 * so both subqueries observe the exact same MVCC snapshot. Pure anomaly signal;
 * NEVER reserves or deducts quota.
 *
 * `eligibleInFlight` strictly excludes tasks that are already consumed, have failed/missing
 * `AiGeneration`, drifted runtime/config/knowledge versions, or point to closed/escalated/
 * non-positive/epoch-advanced/product-switched/order-changed conversations (`design.md:361`).
 */
export async function computeBurnObservedSnapshotInTx(
  tx: PublishTx,
  params: {
    merchantId: number
    entitlementId: number
    periodGroupId: number
    burnWindowStartedAt: Date
    burnWindowMin: number
    currentAuthEpoch: number
    currentKnowledgeVersionId: number
    currentRuntimeVersion: number
    preSalesAiEnabled: boolean
    afterSalesAiEnabled: boolean
    dbNow: Date
  },
): Promise<BurnObservedSnapshot> {
  const slidingStartMs = params.dbNow.getTime() - Math.max(1, params.burnWindowMin) * 60_000
  const effectiveWindowStart = new Date(Math.max(slidingStartMs, params.burnWindowStartedAt.getTime()))

  // P1-05 & P1-R2-04: ONE single PostgreSQL MVCC snapshot fetches both `windowConsumes`
  // and every candidate in-flight task with full Checkpoint ③ parity: active/unbanned buyer,
  // valid disclosure version + effectiveAt, valid trigger message (zero attachments),
  // product ownership, and exact 9-column Order state digest + latestOrderStatusEventId!
  const rows = await tx.$queryRaw<
    Array<{
      windowConsumes: number
      taskId: number | null
      channel: string | null
      orderId: number | null
      orderStateDigest: string | null
      orderLatestEventIdSnapshot: number | null
      orderStatus: string | null
      orderCancelRequestedAt: Date | null
      orderResolutionReason: string | null
      orderDisputeRespondBy: Date | null
      orderRemedyProposedAt: Date | null
      orderRemedyRespondBy: Date | null
      orderDisputeEscalatedAt: Date | null
      orderAcceptanceBy: Date | null
      orderConfirmedAt: Date | null
      currentLatestEventId: number | null
    }>
  >`
    WITH wc AS (
      SELECT COUNT(*)::int AS "windowConsumes"
      FROM "CustomerServiceQuotaLedger" l
      WHERE l."entitlementId" = ${params.entitlementId}
        AND l."kind" = 'ai_reply_consume'
        AND l."createdAt" >= ${effectiveWindowStart}
        AND l."createdAt" <= ${params.dbNow}
    ),
    inflight AS (
      SELECT
        t."id" AS "taskId",
        t."channel" AS "channel",
        t."orderId" AS "orderId",
        t."orderStateDigest" AS "orderStateDigest",
        t."orderLatestEventIdSnapshot" AS "orderLatestEventIdSnapshot",
        o."status" AS "orderStatus",
        o."cancelRequestedAt" AS "orderCancelRequestedAt",
        o."resolutionReason" AS "orderResolutionReason",
        o."disputeRespondBy" AS "orderDisputeRespondBy",
        o."remedyProposedAt" AS "orderRemedyProposedAt",
        o."remedyRespondBy" AS "orderRemedyRespondBy",
        o."disputeEscalatedAt" AS "orderDisputeEscalatedAt",
        o."acceptanceBy" AS "orderAcceptanceBy",
        o."confirmedAt" AS "orderConfirmedAt",
        CASE
          WHEN o."id" IS NULL THEN NULL
          ELSE (SELECT MAX(oe."id") FROM "OrderStatusEvent" oe WHERE oe."orderId" = o."id")
        END AS "currentLatestEventId"
      FROM "CustomerServiceAiTask" t
      LEFT JOIN "Order" o ON o."id" = t."orderId"
      WHERE t."merchantId" = ${params.merchantId}
        AND t."entitlementId" = ${params.entitlementId}
        AND t."status" = 'leased'
        AND t."aiGenerationId" IS NOT NULL
        AND t."leaseUntil" > ${params.dbNow}
        AND t."configAuthEpochSnapshot" = ${params.currentAuthEpoch}
        AND t."knowledgeVersionIdSnapshot" = ${params.currentKnowledgeVersionId}
        AND t."runtimeConfigVersionSnapshot" = ${params.currentRuntimeVersion}
        AND NOT EXISTS (
          SELECT 1
          FROM "CustomerServiceQuotaLedger" ql
          WHERE ql."aiTaskId" = t."id"
            AND ql."kind" = 'ai_reply_consume'
        )
        AND EXISTS (
          SELECT 1
          FROM "AiGeneration" g
          WHERE g."id" = t."aiGenerationId"
            AND g."merchantId" = t."merchantId"
            AND g."status" IN ('pending', 'succeeded')
        )
        AND (
          (
            ${params.preSalesAiEnabled} = true
            AND t."channel" = 'pre_sales'
            AND t."orderId" IS NULL
            AND (
              t."sourceProductIdSnapshot" IS NULL
              OR EXISTS (
                SELECT 1
                FROM "Product" p
                WHERE p."id" = t."sourceProductIdSnapshot"
                  AND p."merchantId" = t."merchantId"
              )
            )
            AND EXISTS (
              SELECT 1
              FROM "PreSalesConversation" c
              WHERE c."id" = t."conversationId"
                AND c."merchantId" = t."merchantId"
                AND c."servicePeriodGroupId" = ${params.periodGroupId}
                AND c."status" = 'open'
                AND c."receptionStatus" IN ('unclaimed', 'ai_replied')
                AND c."buyerMessageEpoch" = t."buyerMessageEpoch"
                AND c."latestBuyerMessageId" = t."triggerMessageId"
                AND c."sourceProductId" IS NOT DISTINCT FROM t."sourceProductIdSnapshot"
                AND EXISTS (
                  SELECT 1
                  FROM "PreSalesMessage" pm
                  WHERE pm."id" = t."triggerMessageId"
                    AND pm."conversationId" = c."id"
                    AND pm."authorRole" = 'buyer'
                    AND pm."senderType" = 'human'
                    AND pm."kind" = 'message'
                    AND pm."contextProductIdSnapshot" IS NOT DISTINCT FROM t."sourceProductIdSnapshot"
                    AND pm."aiDisclosureVersion" = ${CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION}
                    AND pm."createdAt" >= ${CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT}
                )
                AND EXISTS (
                  SELECT 1
                  FROM "User" u
                  WHERE u."id" = c."buyerUserId"
                    AND NOT EXISTS (
                      SELECT 1
                      FROM "AccountBan" ab
                      WHERE ab."userId" = u."id"
                        AND ab."releasedAt" IS NULL
                        AND (ab."expiresAt" IS NULL OR ab."expiresAt" > ${params.dbNow})
                    )
                    AND (
                      u."status" IN ('active', '正常')
                      OR (
                        u."status" IN ('banned', '已封禁')
                        AND EXISTS (SELECT 1 FROM "AccountBan" ab2 WHERE ab2."userId" = u."id")
                      )
                    )
                )
            )
          )
          OR (
            ${params.afterSalesAiEnabled} = true
            AND t."channel" = 'after_sales'
            AND t."sourceProductIdSnapshot" IS NULL
            AND EXISTS (
              SELECT 1
              FROM "SupportTicket" st
              WHERE st."id" = t."conversationId"
                AND st."channel" = 'merchant'
                AND st."merchantId" = t."merchantId"
                AND st."status" = 'open'
                AND st."escalatedAt" IS NULL
                AND st."receptionStatus" IN ('unclaimed', 'ai_replied')
                AND st."buyerMessageEpoch" = t."buyerMessageEpoch"
                AND st."latestBuyerMessageId" = t."triggerMessageId"
                AND st."orderId" IS NOT DISTINCT FROM t."orderId"
                AND EXISTS (
                  SELECT 1
                  FROM "SupportTicketMessage" sm
                  WHERE sm."id" = t."triggerMessageId"
                    AND sm."ticketId" = st."id"
                    AND sm."authorRole" = 'user'
                    AND sm."senderType" = 'human'
                    AND sm."kind" = 'message'
                    AND sm."visibility" = 'public'
                    AND sm."aiDisclosureVersion" = ${CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION}
                    AND sm."createdAt" >= ${CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT}
                    AND NOT EXISTS (
                      SELECT 1
                      FROM "SupportTicketAttachment" sa
                      WHERE sa."messageId" = sm."id"
                    )
                )
                AND EXISTS (
                  SELECT 1
                  FROM "User" u
                  WHERE u."id" = st."requesterUserId"
                    AND NOT EXISTS (
                      SELECT 1
                      FROM "AccountBan" ab
                      WHERE ab."userId" = u."id"
                        AND ab."releasedAt" IS NULL
                        AND (ab."expiresAt" IS NULL OR ab."expiresAt" > ${params.dbNow})
                    )
                    AND (
                      u."status" IN ('active', '正常')
                      OR (
                        u."status" IN ('banned', '已封禁')
                        AND EXISTS (SELECT 1 FROM "AccountBan" ab2 WHERE ab2."userId" = u."id")
                      )
                    )
                )
                AND (
                  t."orderId" IS NULL
                  OR (
                    o."id" IS NOT NULL
                    AND o."merchantId" = t."merchantId"
                    AND o."userId" = st."requesterUserId"
                    AND (
                      SELECT MAX(oe."id")
                      FROM "OrderStatusEvent" oe
                      WHERE oe."orderId" = o."id"
                    ) IS NOT DISTINCT FROM t."orderLatestEventIdSnapshot"
                  )
                )
            )
          )
        )
    )
    SELECT wc."windowConsumes", inflight.*
    FROM wc
    LEFT JOIN inflight ON true
  `
  const windowConsumes = Number(rows[0]?.windowConsumes ?? 0)
  let eligibleInFlight = 0
  for (const row of rows) {
    if (row.taskId === null) continue
    if (row.channel === 'after_sales' && row.orderId !== null) {
      if (row.orderStatus === null) continue
      const currentDigest = contentHash({
        status: row.orderStatus,
        cancelRequestedAt: row.orderCancelRequestedAt?.toISOString() ?? null,
        resolutionReason: row.orderResolutionReason,
        disputeRespondBy: row.orderDisputeRespondBy?.toISOString() ?? null,
        remedyProposedAt: row.orderRemedyProposedAt?.toISOString() ?? null,
        remedyRespondBy: row.orderRemedyRespondBy?.toISOString() ?? null,
        disputeEscalatedAt: row.orderDisputeEscalatedAt?.toISOString() ?? null,
        acceptanceBy: row.orderAcceptanceBy?.toISOString() ?? null,
        confirmedAt: row.orderConfirmedAt?.toISOString() ?? null,
        latestOrderStatusEventId: row.currentLatestEventId ?? null,
      })
      if (currentDigest !== row.orderStateDigest) continue
    }
    eligibleInFlight += 1
  }
  return {
    effectiveWindowStart,
    windowConsumes,
    eligibleInFlight,
    burnObserved: windowConsumes + eligibleInFlight,
  }
}

export interface ValidatedTaskContext {
  task: CustomerServiceAiTask
  merchant: Pick<Merchant, 'id' | 'userId' | 'status' | 'name' | 'customerServiceAiPilot'> & {
    user: { role: string }
  }
  csConfig: MerchantCsConfig
  periodGroup: CustomerServicePeriodGroup
  entitlement: CustomerServiceEntitlement
  preSalesConversation: PreSalesConversation | null
  supportTicket: SupportTicket | null
  buyerUserId: number
}

export type CheckpointValidationResult =
  | { ok: true; ctx: ValidatedTaskContext }
  | {
      ok: false
      reason: string
      /** True when this worker NO LONGER holds a valid lease (Branch 1: zero write!). */
      leaseLost: boolean
      /** True when conversation should transition to `waiting_human` if lease is still held. */
      escalateToWaitingHuman: boolean
      details?: Record<string, unknown>
    }

export interface ExpectedWireFingerprint {
  protocol: string
  model: string
  outputMode: string
  reasoningMode: string
  chatTokenParameter: string
  chatSendStoreFalse: boolean
  channelKey: string
  capabilityRevision: string
  contextWindowTokens: number | null
  maxInputTokens: number | null
  maxOutputTokens: number | null
  catalogVersion: string
}

/**
 * Shared authoritative Checkpoint ② & Checkpoint ③ validator.
 * Caller MUST ALREADY hold monotonic locks up through Slot 8 (and Slot 9).
 */
export async function validateTaskCheckpointInTx(
  tx: PublishTx,
  params: {
    checkpoint: 2 | 3
    taskId: number
    leaseToken: string
    expectedAiGenerationId: number | null
    expectedSnapshot: FrozenTaskS3Snapshot
    lockedOwnerUserId: number
    lockedBuyerUserId: number
    dbNow: Date
    runtime: AiRuntimeSettings
    expectedWire?: ExpectedWireFingerprint
  },
): Promise<CheckpointValidationResult> {
  const fail = (
    reason: string,
    opts: { leaseLost?: boolean; escalateToWaitingHuman?: boolean; details?: Record<string, unknown> } = {},
  ): CheckpointValidationResult => ({
    ok: false,
    reason,
    leaseLost: opts.leaseLost ?? false,
    escalateToWaitingHuman: opts.escalateToWaitingHuman ?? false,
    details: opts.details,
  })

  if (isAiOutboundHardDisabled()) {
    return fail('hard_disabled', { escalateToWaitingHuman: true })
  }

  const task = await tx.customerServiceAiTask.findUnique({ where: { id: params.taskId } })
  if (
    !task
    || task.status !== 'leased'
    || task.leaseToken !== params.leaseToken
    || task.leaseUntil === null
    || task.leaseUntil.getTime() <= params.dbNow.getTime()
  ) {
    return fail('lease_lost', { leaseLost: true })
  }
  if (params.checkpoint === 2 && task.aiGenerationId !== null) {
    return fail('already_bound_generation', { leaseLost: true })
  }
  if (params.checkpoint === 3 && task.aiGenerationId !== params.expectedAiGenerationId) {
    return fail('generation_mismatch', { leaseLost: true })
  }

  // P1-03: Bind the locked task row strictly to the frozen pre-preparation S3 8-tuple,
  // order digest, auth epoch, runtime version, and entitlement snapshot!
  const snap = params.expectedSnapshot
  if (
    task.channel !== snap.channel
    || task.merchantId !== snap.merchantId
    || task.conversationId !== snap.conversationId
    || task.triggerMessageId !== snap.triggerMessageId
    || task.buyerMessageEpoch !== snap.buyerMessageEpoch
    || task.entitlementId !== snap.entitlementId
    || task.knowledgeVersionIdSnapshot !== snap.knowledgeVersionIdSnapshot
    || task.configAuthEpochSnapshot !== snap.configAuthEpochSnapshot
    || task.runtimeConfigVersionSnapshot !== snap.runtimeConfigVersionSnapshot
    || task.sourceProductIdSnapshot !== snap.sourceProductIdSnapshot
    || task.orderId !== snap.orderId
    || task.orderStateDigest !== snap.orderStateDigest
    || task.orderLatestEventIdSnapshot !== snap.orderLatestEventIdSnapshot
  ) {
    return fail('s3_task_snapshot_drifted')
  }

  const channel = task.channel as CsTaskChannel
  if (channel !== 'pre_sales' && channel !== 'after_sales') {
    return fail('s3_invalid_channel')
  }

  // Runtime & wire config freshness + trusted model capability binding (`P1-02` / `P1-R4-01` / `P1-R2-02`).
  if (!aiCustomerServiceEnabled(params.runtime)) {
    const unknownModelOnly =
      !isAiOutboundHardDisabled()
      && !params.runtime.outboundHardDisabled
      && params.runtime.enabled
      && params.runtime.customerServiceAiEnabled
      && Boolean(params.runtime.apiKey)
      && !params.runtime.credentialError
      && (params.runtime.modelResolution.status !== 'trusted' || !params.runtime.modelResolution.replyEligible)
    return fail(
      unknownModelOnly ? 'model_context_window_unknown' : 'runtime_disabled_or_missing_key',
      { escalateToWaitingHuman: true },
    )
  }
  if (params.runtime.version !== task.runtimeConfigVersionSnapshot) {
    return fail('runtime_config_version_changed')
  }
  if (params.expectedWire) {
    const w = params.expectedWire
    const res = params.runtime.modelResolution
    if (
      params.runtime.protocol !== w.protocol
      || params.runtime.model !== w.model
      || params.runtime.outputMode !== w.outputMode
      || params.runtime.customerServiceAiReasoningMode !== w.reasoningMode
      || params.runtime.chatTokenParameter !== w.chatTokenParameter
      || params.runtime.chatSendStoreFalse !== w.chatSendStoreFalse
      || res.channelKey !== w.channelKey
      || res.capabilityRevision !== w.capabilityRevision
      || res.contextWindowTokens !== w.contextWindowTokens
      || res.maxInputTokens !== w.maxInputTokens
      || res.maxOutputTokens !== w.maxOutputTokens
      || res.catalogVersion !== w.catalogVersion
    ) {
      return fail('runtime_wire_config_changed')
    }
  }

  const [merchant, csConfig, entitlement, knowledgeVersion] = await Promise.all([
    tx.merchant.findUnique({
      where: { id: task.merchantId },
      select: {
        id: true,
        userId: true,
        status: true,
        name: true,
        customerServiceAiPilot: true,
        user: { select: { role: true } },
      },
    }),
    tx.merchantCsConfig.findUnique({ where: { merchantId: task.merchantId } }),
    tx.customerServiceEntitlement.findUnique({ where: { id: task.entitlementId } }),
    tx.merchantCsKnowledgeVersion.findUnique({
      where: { id: task.knowledgeVersionIdSnapshot },
      select: { id: true, merchantId: true },
    }),
  ])

  if (!merchant) return fail('s3_merchant_missing')
  if (merchant.userId !== params.lockedOwnerUserId) {
    return fail('merchant_owner_changed')
  }
  if (!isOperatingMerchant(merchant.user.role, merchant.status)) {
    return fail('merchant_not_operating')
  }
  if (!isAiAudienceCoveringMerchant(params.runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)) {
    return fail('runtime_audience_revoked')
  }

  // S3 knowledge ownership + MerchantCsConfig authorization epoch & switches.
  if (!csConfig) return fail('cs_config_missing')
  if (csConfig.authEpoch !== task.configAuthEpochSnapshot) {
    return fail('config_auth_epoch_changed')
  }
  if (csConfig.aiPaused) {
    return fail('merchant_ai_paused')
  }
  if (
    !knowledgeVersion
    || knowledgeVersion.merchantId !== task.merchantId
    || csConfig.activeKnowledgeVersionId !== task.knowledgeVersionIdSnapshot
  ) {
    return fail('s3_knowledge_version_mismatch')
  }

  // S3 entitlement & periodGroup validity (must match frozen periodGroupId locked at Slot 7).
  if (!entitlement || entitlement.merchantId !== task.merchantId) {
    return fail('s3_entitlement_mismatch')
  }
  if (entitlement.periodGroupId !== snap.periodGroupId) {
    return fail('s3_period_group_drifted')
  }
  const periodGroup = await tx.customerServicePeriodGroup.findUnique({
    where: { id: entitlement.periodGroupId },
  })
  if (
    !periodGroup
    || periodGroup.merchantId !== task.merchantId
    || periodGroup.status !== 'active'
    || entitlement.status !== 'active'
    || params.dbNow.getTime() >= entitlement.endsAt.getTime()
  ) {
    return fail('entitlement_inactive_or_expired', { escalateToWaitingHuman: true })
  }
  if (entitlement.remainingReplies < 1) {
    return fail('quota_exhausted', { escalateToWaitingHuman: true })
  }

  if (channel === 'pre_sales') {
    if (task.orderId !== null) {
      return fail('s3_presales_unexpected_order_id')
    }
    const rolloutMode = await getCsRolloutMode('csPreSalesMode', tx)
    if (!isRolloutModeCoveringMerchant(rolloutMode, merchant.customerServiceAiPilot)) {
      return fail('rollout_mode_revoked')
    }
    if (!csConfig.preSalesEnabled || !csConfig.preSalesAiEnabled) {
      return fail('presales_ai_disabled')
    }

    const conv = await tx.preSalesConversation.findUnique({ where: { id: task.conversationId } })
    if (!conv || conv.merchantId !== task.merchantId) {
      return fail('s3_conversation_mismatch')
    }
    if (conv.buyerUserId !== params.lockedBuyerUserId) {
      return fail('s3_buyer_mismatch')
    }
    if (conv.servicePeriodGroupId !== entitlement.periodGroupId) {
      return fail('s3_period_group_mismatch')
    }
    if (conv.status !== 'open') {
      return fail('conversation_not_open')
    }
    if (conv.receptionStatus !== 'unclaimed' && conv.receptionStatus !== 'ai_replied') {
      return fail('reception_not_positive')
    }
    if (conv.buyerMessageEpoch !== task.buyerMessageEpoch) {
      return fail('buyer_epoch_advanced')
    }
    if (conv.latestBuyerMessageId !== task.triggerMessageId) {
      return fail('s3_trigger_message_mismatch')
    }
    if (conv.sourceProductId !== task.sourceProductIdSnapshot) {
      return fail('s3_source_product_mismatch')
    }
    if (task.sourceProductIdSnapshot !== null) {
      const prod = await tx.product.findUnique({
        where: { id: task.sourceProductIdSnapshot },
        select: { id: true, merchantId: true },
      })
      if (!prod || prod.merchantId !== task.merchantId) {
        return fail('s3_product_ownership_mismatch')
      }
    }

    const triggerMsg = await tx.preSalesMessage.findUnique({
      where: { id: task.triggerMessageId },
      select: {
        id: true,
        conversationId: true,
        authorRole: true,
        senderType: true,
        kind: true,
        contextProductIdSnapshot: true,
        aiDisclosureVersion: true,
        createdAt: true,
      },
    })
    if (
      !triggerMsg
      || triggerMsg.conversationId !== conv.id
      || triggerMsg.authorRole !== 'buyer'
      || triggerMsg.senderType !== 'human'
      || triggerMsg.kind !== 'message'
      || triggerMsg.contextProductIdSnapshot !== task.sourceProductIdSnapshot
    ) {
      return fail('s3_trigger_message_invalid')
    }
    if (
      !isValidCsAiDisclosureVersion(triggerMsg.aiDisclosureVersion)
      || triggerMsg.createdAt.getTime() < CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime()
    ) {
      return fail('disclosure_missing', { escalateToWaitingHuman: true })
    }

    const [buyerBanned, ownerBanned] = await Promise.all([
      isAccountBanned(conv.buyerUserId, tx),
      isAccountBanned(merchant.userId, tx),
    ])
    if (buyerBanned || ownerBanned) {
      return fail('account_banned')
    }

    return {
      ok: true,
      ctx: {
        task,
        merchant,
        csConfig,
        periodGroup,
        entitlement,
        preSalesConversation: conv,
        supportTicket: null,
        buyerUserId: conv.buyerUserId,
      },
    }
  }

  // After-sales (`SupportTicket` channel='merchant'):
  if (task.sourceProductIdSnapshot !== null) {
    return fail('s3_aftersales_unexpected_product_id')
  }
  if (!csConfig.afterSalesAiEnabled) {
    return fail('aftersales_ai_disabled')
  }

  const ticket = await tx.supportTicket.findUnique({ where: { id: task.conversationId } })
  if (!ticket || ticket.channel !== 'merchant' || ticket.merchantId !== task.merchantId) {
    return fail('s3_ticket_mismatch')
  }
  if (ticket.requesterUserId !== params.lockedBuyerUserId) {
    return fail('s3_buyer_mismatch')
  }
  if (ticket.status !== 'open' || ticket.escalatedAt !== null) {
    return fail('ticket_not_open_or_escalated')
  }
  if (ticket.receptionStatus !== 'unclaimed' && ticket.receptionStatus !== 'ai_replied') {
    return fail('reception_not_positive')
  }
  if (ticket.buyerMessageEpoch !== task.buyerMessageEpoch) {
    return fail('buyer_epoch_advanced')
  }
  if (ticket.latestBuyerMessageId !== task.triggerMessageId) {
    return fail('s3_trigger_message_mismatch')
  }
  if (ticket.orderId !== task.orderId) {
    return fail('s3_order_id_mismatch')
  }

  const triggerMsg = await tx.supportTicketMessage.findUnique({
    where: { id: task.triggerMessageId },
    select: {
      id: true,
      ticketId: true,
      authorRole: true,
      senderType: true,
      kind: true,
      visibility: true,
      aiDisclosureVersion: true,
      createdAt: true,
      _count: { select: { attachments: true } },
    },
  })
  if (
    !triggerMsg
    || triggerMsg.ticketId !== ticket.id
    || triggerMsg.authorRole !== 'user'
    || triggerMsg.senderType !== 'human'
    || triggerMsg.kind !== 'message'
    || triggerMsg.visibility !== 'public'
  ) {
    return fail('s3_trigger_message_invalid')
  }
  if (triggerMsg._count.attachments > 0) {
    return fail('attachment_present_handoff', { escalateToWaitingHuman: true })
  }
  if (
    !isValidCsAiDisclosureVersion(triggerMsg.aiDisclosureVersion)
    || triggerMsg.createdAt.getTime() < CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime()
  ) {
    return fail('disclosure_missing', { escalateToWaitingHuman: true })
  }

  if (task.orderId !== null) {
    const order = await tx.order.findUnique({
      where: { id: task.orderId },
      select: { id: true, merchantId: true, userId: true },
    })
    if (!order || order.merchantId !== task.merchantId || order.userId !== ticket.requesterUserId) {
      return fail('s3_order_ownership_mismatch')
    }
    const digest = await computeOrderStateDigestInTx(tx, task.orderId)
    if (
      !digest
      || digest.orderStateDigest !== task.orderStateDigest
      || digest.latestOrderStatusEventId !== task.orderLatestEventIdSnapshot
    ) {
      return fail('order_state_changed', { escalateToWaitingHuman: true })
    }
  }

  const [buyerBanned, ownerBanned] = await Promise.all([
    isAccountBanned(ticket.requesterUserId, tx),
    isAccountBanned(merchant.userId, tx),
  ])
  if (buyerBanned || ownerBanned) {
    return fail('account_banned')
  }

  return {
    ok: true,
    ctx: {
      task,
      merchant,
      csConfig,
      periodGroup,
      entitlement,
      preSalesConversation: null,
      supportTicket: ticket,
      buyerUserId: ticket.requesterUserId,
    },
  }
}

/**
 * Independent Checkpoint ② burn-breaker governance transaction (`P1-05` & `SPEC-08`):
 * Strictly acquires `4 SH (Merchant) -> 6 SH (MerchantCsConfig) -> 7 SH (PeriodGroup -> Entitlement) -> 9 EX (merchant_burn:<id>)`,
 * re-verifies active entitlement, window, circuit version, and single-snapshot `burnObserved >= burnThreshold`,
 * then atomically opens `merchant_burn:<id>` and emits ONE owner-only alert (`cs-burn:<merchantId>:<openVersion>`).
 */
export async function openMerchantBurnGovernanceTx(params: {
  merchantId: number
  entitlementId: number
  expectedBurnVersion: number
  nowOverride?: Date
}): Promise<{ opened: boolean; openVersion: number | null }> {
  const entMeta = await prisma.customerServiceEntitlement.findUnique({
    where: { id: params.entitlementId },
    select: { id: true, merchantId: true, periodGroupId: true },
  })
  if (!entMeta || entMeta.merchantId !== params.merchantId) {
    return { opened: false, openVersion: null }
  }

  const burnScope = merchantBurnCircuitScope(params.merchantId)

  const res = await prisma.$transaction(async (tx) => {
    // 4 SH -> 6 SH -> 7 SH (PeriodGroup -> Entitlement) -> 9 EX (merchant_burn:<id>)
    await lockMerchantRowShared(tx, params.merchantId)
    await lockMerchantCsConfigShared(tx, params.merchantId)
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServicePeriodGroup"
      WHERE "id" = ${entMeta.periodGroupId}
      FOR SHARE
    `
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceEntitlement"
      WHERE "id" = ${params.entitlementId}
      FOR SHARE
    `
    await lockCsCircuitScopesInTx(tx, [{ scope: burnScope, mode: 'update' }])

    const dbNow = params.nowOverride ?? (await readDbClockTimestamp(tx))
    const [merchant, csConfig, group, entitlement, burnRow, runtime, preSalesRolloutMode, cfg] = await Promise.all([
      tx.merchant.findUnique({
        where: { id: params.merchantId },
        select: {
          id: true,
          userId: true,
          status: true,
          customerServiceAiPilot: true,
          user: { select: { role: true } },
        },
      }),
      tx.merchantCsConfig.findUnique({ where: { merchantId: params.merchantId } }),
      tx.customerServicePeriodGroup.findUnique({ where: { id: entMeta.periodGroupId } }),
      tx.customerServiceEntitlement.findUnique({ where: { id: params.entitlementId } }),
      tx.customerServiceAiCircuitState.findUnique({ where: { scope: burnScope } }),
      getAiRuntimeConfig(tx),
      getCsRolloutMode('csPreSalesMode', tx),
      getSystemConfigValues(
        [
          'csAiMerchantBurnWindowMin',
          'csAiMerchantBurnMinCount',
          'csAiMerchantBurnPercentOfEntitlement',
          'csAiMerchantBurnCooldownMin',
        ],
        tx,
      ),
    ])

    if (
      !merchant
      || !isOperatingMerchant(merchant.user.role, merchant.status)
      || !aiCustomerServiceEnabled(runtime)
      || !isAiAudienceCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
      || !csConfig
      || csConfig.aiPaused
      || !csConfig.activeKnowledgeVersionId
      || !group
      || group.status !== 'active'
      || !entitlement
      || entitlement.status !== 'active'
      || dbNow.getTime() >= entitlement.endsAt.getTime()
      || !burnRow
      || burnRow.state !== 'closed'
      || burnRow.version !== params.expectedBurnVersion
    ) {
      return { opened: false, openVersion: null }
    }

    if (await isAccountBanned(merchant.userId, tx)) {
      return { opened: false, openVersion: null }
    }

    const snapshot = await computeBurnObservedSnapshotInTx(tx, {
      merchantId: params.merchantId,
      entitlementId: entitlement.id,
      periodGroupId: group.id,
      burnWindowStartedAt: burnRow.windowStartedAt,
      burnWindowMin: cfg.csAiMerchantBurnWindowMin,
      currentAuthEpoch: csConfig.authEpoch,
      currentKnowledgeVersionId: csConfig.activeKnowledgeVersionId,
      currentRuntimeVersion: runtime.version,
      preSalesAiEnabled:
        csConfig.preSalesEnabled
        && csConfig.preSalesAiEnabled
        && isRolloutModeCoveringMerchant(preSalesRolloutMode, merchant.customerServiceAiPilot),
      afterSalesAiEnabled: csConfig.afterSalesAiEnabled,
      dbNow,
    })

    const threshold = computeMerchantBurnThreshold(
      entitlement.includedReplies + entitlement.bonusReplies,
      cfg.csAiMerchantBurnMinCount,
      cfg.csAiMerchantBurnPercentOfEntitlement,
    )
    if (snapshot.burnObserved < threshold) {
      return { opened: false, openVersion: null }
    }

    const openedRes = await openMerchantBurnCircuitInTx(tx, {
      merchantId: params.merchantId,
      dbNow,
      cooldownMin: cfg.csAiMerchantBurnCooldownMin,
      expectedVersion: params.expectedBurnVersion,
    })
    if (!openedRes.opened) {
      return { opened: false, openVersion: null }
    }

    await NotificationDispatcher.emitCsEntitlementAlert(
      {
        type: 'cs.burn_breaker_opened_merchant',
        merchantId: params.merchantId,
        ownerUserId: merchant.userId,
        openVersion: openedRes.version,
      },
      tx,
    )

    return { opened: true, openVersion: openedRes.version }
  })

  // P2-R2-05: Increment Prometheus counter strictly AFTER transaction commits!
  if (res.opened) {
    csAiBurnBreakerTripsTotal.inc()
  }
  return res
}

/**
 * Lease-guarded terminal transition (`handoff` | `discarded_stale` | `failed_terminal`)
 * strictly adhering to `Slot 5 (EX) -> Slot 8 (EX)` and Branch 1 / Branch 2 CAS:
 * - If lease expired / token mismatched / task already terminal (e.g. concurrent `superseded`):
 *   ZERO writes (Branch 1).
 * - Only transitions `receptionStatus -> waiting_human` when `escalateToWaitingHuman === true`
 *   AND the conversation is STILL open, non-escalated, positive (`unclaimed | ai_replied`),
 *   and at the matching `buyerMessageEpoch` (and `sourceProductId` for pre-sales).
 */
export async function transitionLeasedTaskTerminal(params: {
  channel: CsTaskChannel
  conversationId: number
  taskId: number
  leaseToken: string
  targetStatus: 'handoff' | 'discarded_stale' | 'failed_terminal'
  outcomeCode: string
  escalateToWaitingHuman: boolean
  expectedBuyerMessageEpoch: number
  expectedSourceProductId: number | null
  expectedMerchantId?: number
  nowOverride?: Date
}): Promise<{ updated: boolean; escalated: boolean }> {
  const res = await prisma.$transaction(async (tx) => {
    // Slot 5 (EX): lock conversation/ticket BEFORE Slot 8 (EX).
    if (params.channel === 'pre_sales') {
      await lockPreSalesConversationForUpdate(tx, params.conversationId)
    } else {
      await tx.$queryRaw`
        SELECT "id" FROM "SupportTicket"
        WHERE "id" = ${params.conversationId}
        FOR UPDATE
      `
    }

    // Slot 8 (EX): lock task row.
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceAiTask"
      WHERE "id" = ${params.taskId}
      FOR UPDATE
    `

    const dbNow = params.nowOverride ?? (await readDbClockTimestamp(tx))
    const lockedTask = await tx.customerServiceAiTask.findUnique({
      where: { id: params.taskId },
      select: { id: true, channel: true, conversationId: true, merchantId: true },
    })
    if (
      !lockedTask
      || lockedTask.channel !== params.channel
      || lockedTask.conversationId !== params.conversationId
      || (params.expectedMerchantId !== undefined && lockedTask.merchantId !== params.expectedMerchantId)
    ) {
      return { updated: false, escalated: false }
    }

    // Atomic Branch 2 lease-conditioned CAS (strictly `leaseUntil > clock_timestamp()` when no test override — P1-04).
    const affected = params.nowOverride
      ? await tx.$executeRaw`
          UPDATE "CustomerServiceAiTask"
          SET "status" = ${params.targetStatus},
              "lastOutcomeCode" = ${params.outcomeCode},
              "completedAt" = ${dbNow},
              "updatedAt" = ${dbNow}
          WHERE "id" = ${params.taskId}
            AND "status" = 'leased'
            AND "leaseToken" = ${params.leaseToken}
            AND "leaseUntil" > ${dbNow}
        `
      : await tx.$executeRaw`
          UPDATE "CustomerServiceAiTask"
          SET "status" = ${params.targetStatus},
              "lastOutcomeCode" = ${params.outcomeCode},
              "completedAt" = ${dbNow},
              "updatedAt" = ${dbNow}
          WHERE "id" = ${params.taskId}
            AND "status" = 'leased'
            AND "leaseToken" = ${params.leaseToken}
            AND "leaseUntil" > ${dbNow}
            AND "leaseUntil" > clock_timestamp()
        `
    if (Number(affected) !== 1) {
      return { updated: false, escalated: false }
    }

    let escalated = false
    if (params.escalateToWaitingHuman) {
      if (params.channel === 'pre_sales') {
        const conv = await tx.preSalesConversation.findUnique({ where: { id: params.conversationId } })
        if (
          conv
          && conv.merchantId === lockedTask.merchantId
          && conv.status === 'open'
          && (conv.receptionStatus === 'unclaimed' || conv.receptionStatus === 'ai_replied')
          && conv.buyerMessageEpoch === params.expectedBuyerMessageEpoch
          && conv.sourceProductId === params.expectedSourceProductId
        ) {
          await tx.preSalesConversation.update({
            where: { id: conv.id },
            data: {
              receptionStatus: 'waiting_human',
              claimedByUserId: null,
              claimedAt: null,
              claimExpiresAt: null,
              lastActivityAt: dbNow,
              version: { increment: 1 },
            },
          })
          const ev = await appendPreSalesEvent(
            tx,
            conv.id,
            'ai_handoff',
            '会话已转交人工客服接待，请稍候。',
            dbNow,
          )
          await notifyPreSalesMerchantSide(
            tx,
            { ...conv, claimedByUserId: null },
            'presales.ai_handoff_merchant',
            ev.id,
            { everyone: true },
          )
          await emitPreSalesCsSyncInTx(tx, conv, 'presales_ai_handoff')
          escalated = true
        }
      } else {
        const ticket = await tx.supportTicket.findUnique({ where: { id: params.conversationId } })
        if (
          ticket
          && ticket.channel === 'merchant'
          && ticket.merchantId === lockedTask.merchantId
          && ticket.status === 'open'
          && ticket.escalatedAt === null
          && (ticket.receptionStatus === 'unclaimed' || ticket.receptionStatus === 'ai_replied')
          && ticket.buyerMessageEpoch === params.expectedBuyerMessageEpoch
        ) {
          await tx.supportTicket.update({
            where: { id: ticket.id },
            data: {
              receptionStatus: 'waiting_human',
              claimedByUserId: null,
              claimedAt: null,
              claimExpiresAt: null,
              lastActivityAt: dbNow,
              lastVisibleActivityAt: dbNow,
              version: { increment: 1 },
            },
          })
          const ev = await appendEvent(
            tx,
            ticket.id,
            'ai_handoff',
            '会话已转交人工客服接待，请稍候。',
            'public',
            dbNow,
          )
          await notifyMerchantSide(tx, ticket, 'support.ai_handoff_merchant', ev.id, { everyone: true })
          await emitSupportTicketCsSyncInTx(tx, ticket, 'support_ai_handoff')
          escalated = true
        }
      }
    }

    return { updated: true, escalated }
  })

  // P2-R2-05: Increment Prometheus counter strictly AFTER transaction commits!
  if (res.updated) {
    csAiTasksTotal.inc({ channel: params.channel, outcome: params.targetStatus })
  }
  return res
}

export type PublishCsAiOutcomeResult =
  | {
      status: 'published'
      messageId: number
      action: 'reply' | 'clarify'
      quotaConsumed: boolean
      remainingAfter: number | null
      burnOpened: boolean
      burnClosed: boolean
    }
  | {
      status: 'rejected'
      reason: string
      leaseLost: boolean
      escalateToWaitingHuman: boolean
    }

class PublishRejectedError extends Error {
  constructor(
    readonly reason: string,
    readonly leaseLost: boolean,
    readonly escalateToWaitingHuman: boolean,
  ) {
    super(reason)
  }
}

/**
 * Checkpoint ③ deadlock-free ACID publish transaction (`SPEC-01` / `SPEC-08` / `P1-04` / `P1-05`):
 * - Strictly monotonic lock order:
 *   `[1 Order SH] -> 2 SH -> 3 SH -> 4 SH -> 5 EX -> 6 SH -> 7 EX (PeriodGroup -> Entitlement) -> 8 EX -> 9 (merchant:<id> SH -> merchant_burn:<id> EX -> platform SH)`
 * - Single post-lock `dbNow = clock_timestamp()`.
 * - NEVER re-checks buyer daily limit (`used >= limit`) so legal 20th/50th calls publish cleanly.
 * - Atomically writes public AI message (`aiTaskId` UNIQUE), deducts 1 paid reply quota (for `reply`),
 *   emits single-step low-watermark OR exhausted owner alert, checks post-deduction sliding-window
 *   committed consumes to atomically open `merchant_burn:<id>` + emit owner burn alert OR converges
 *   a matching `half_open` probe to `closed(windowStartedAt=dbNow)`, updates task `status='published'`
 *   via strict `leaseUntil > dbNow` CAS (throwing to roll back ENTIRE tx if CAS fails!).
 */
export async function publishCsAiOutcome(params: {
  channel: CsTaskChannel
  conversationId: number
  merchantId: number
  buyerUserId: number
  ownerUserId: number
  orderId: number | null
  entitlementId: number
  periodGroupId: number
  taskId: number
  leaseToken: string
  aiGenerationId: number
  expectedSnapshot: FrozenTaskS3Snapshot
  expectedWire?: ExpectedWireFingerprint
  burnProbeVersion: number | null
  action: 'reply' | 'clarify'
  replyText: string
  citedKnowledgeItemIds: string[]
  nowOverride?: Date
  /** Optional test-only hook invoked inside Checkpoint ③ right before final task CAS (e.g. notification failure or lease expiry rollback test). */
  beforeCommitHookForTests?: (tx: PublishTx) => Promise<void>
}): Promise<PublishCsAiOutcomeResult> {
  if (
    params.channel !== params.expectedSnapshot.channel
    || params.conversationId !== params.expectedSnapshot.conversationId
    || params.merchantId !== params.expectedSnapshot.merchantId
    || params.entitlementId !== params.expectedSnapshot.entitlementId
    || params.periodGroupId !== params.expectedSnapshot.periodGroupId
    || params.orderId !== params.expectedSnapshot.orderId
  ) {
    return {
      status: 'rejected',
      reason: 's3_task_snapshot_drifted',
      leaseLost: false,
      escalateToWaitingHuman: false,
    }
  }

  const merchantScope = merchantCircuitScope(params.merchantId)
  const burnScope = merchantBurnCircuitScope(params.merchantId)
  const allThreeScopes: CsCircuitScope[] = [merchantScope, burnScope, PLATFORM_CIRCUIT_SCOPE]

  try {
    const publishedResult = await prisma.$transaction(async (tx) => {
      // Slot 1 (after-sales with order only): Order FOR SHARE.
      if (params.channel === 'after_sales' && params.orderId !== null) {
        await tx.$queryRaw`
          SELECT "id" FROM "Order"
          WHERE "id" = ${params.orderId}
          FOR SHARE
        `
      }

      // Slot 2: Platform AI & rollout config shared lock (20261008).
      await lockPlatformAiConfigShared(tx)

      // Slot 3: Account governance shared locks (20260727) for [buyer, owner] uid ASC.
      await lockAccountGovernanceSharedAsc(tx, [params.buyerUserId, params.ownerUserId])

      // Slot 4: Merchant FOR SHARE.
      await lockMerchantRowShared(tx, params.merchantId)

      // Slot 5: Conversation / Ticket FOR UPDATE.
      if (params.channel === 'pre_sales') {
        await lockPreSalesConversationForUpdate(tx, params.conversationId)
      } else {
        await lockTicket(tx, params.conversationId)
      }

      // Slot 6: MerchantCsConfig FOR SHARE.
      await lockMerchantCsConfigShared(tx, params.merchantId)

      // Slot 7: PRE-LOCK PeriodGroup -> Entitlement FOR UPDATE BEFORE Slot 8 & Slot 9 (P1-05!).
      await tx.$queryRaw`
        SELECT "id" FROM "CustomerServicePeriodGroup"
        WHERE "id" = ${params.periodGroupId}
        FOR UPDATE
      `
      await tx.$queryRaw`
        SELECT "id" FROM "CustomerServiceEntitlement"
        WHERE "id" = ${params.entitlementId}
        FOR UPDATE
      `

      // Slot 8: CustomerServiceAiTask FOR UPDATE.
      await tx.$queryRaw`
        SELECT "id" FROM "CustomerServiceAiTask"
        WHERE "id" = ${params.taskId}
        FOR UPDATE
      `

      // Slot 9: Fixed 3-scope order `merchant:<id> SH -> merchant_burn:<id> EX -> platform SH`.
      await lockCsCircuitScopesInTx(tx, [
        { scope: merchantScope, mode: 'share' },
        { scope: burnScope, mode: 'update' },
        { scope: PLATFORM_CIRCUIT_SCOPE, mode: 'share' },
      ])

      // Single authoritative post-lock DB clock.
      const dbNow = params.nowOverride ?? (await readDbClockTimestamp(tx))
      const runtime = await getAiRuntimeConfig(tx)

      // Full Checkpoint ③ S3 8-tuple + frozen snapshot + auth + freshness + order digest validation.
      const validation = await validateTaskCheckpointInTx(tx, {
        checkpoint: 3,
        taskId: params.taskId,
        leaseToken: params.leaseToken,
        expectedAiGenerationId: params.aiGenerationId,
        expectedSnapshot: params.expectedSnapshot,
        lockedOwnerUserId: params.ownerUserId,
        lockedBuyerUserId: params.buyerUserId,
        dbNow,
        runtime,
        expectedWire: params.expectedWire,
      })
      if (!validation.ok) {
        throw new PublishRejectedError(
          validation.reason,
          validation.leaseLost,
          validation.escalateToWaitingHuman,
        )
      }

      const { task, merchant, entitlement, preSalesConversation, supportTicket } = validation.ctx

      // Re-verify `clarify` deterministic counters under Slot 5 EX.
      if (params.action === 'clarify') {
        const clarifyConsecutive =
          params.channel === 'pre_sales'
            ? preSalesConversation!.clarifyConsecutive
            : supportTicket!.clarifyConsecutive
        const clarifyCountTotal =
          params.channel === 'pre_sales'
            ? preSalesConversation!.clarifyCountTotal
            : supportTicket!.clarifyCountTotal
        if (clarifyConsecutive >= 1 || clarifyCountTotal >= 2) {
          csAiGuardRejectionsTotal.inc({ channel: params.channel, reason: 'clarify_limit_publish_race' })
          throw new PublishRejectedError('clarify_limit_reached', false, true)
        }
      }

      // Evaluate locked Slot 9 3-scope circuit states (Astra Decision #4.4):
      // - `merchant:<id>` & `platform`: reject if actively `open` (openedUntil > dbNow).
      // - `merchant_burn:<id>`:
      //   - `closed`: allowed.
      //   - `open`: ALWAYS reject (even if expired, non-probe task may not bypass without probe lease!).
      //   - `half_open`: allowed ONLY for the exact probe owner (`burnProbeVersion === row.version && openedUntil > dbNow`)!
      const circuitRows = await tx.customerServiceAiCircuitState.findMany({
        where: { scope: { in: allThreeScopes } },
      })
      const byScope = new Map<CsCircuitScope, LockedCsCircuitRow>(
        circuitRows.map((r) => [r.scope as CsCircuitScope, r]),
      )

      for (const upstreamScope of [merchantScope, PLATFORM_CIRCUIT_SCOPE] as const) {
        const row = byScope.get(upstreamScope)
        if (
          row
          && row.state === 'open'
          && row.openedUntil !== null
          && row.openedUntil.getTime() > dbNow.getTime()
        ) {
          throw new PublishRejectedError('circuit_open', false, true)
        }
      }

      const burnRow = byScope.get(burnScope)
      let isMatchingBurnProbe = false
      if (burnRow) {
        if (burnRow.state === 'open') {
          throw new PublishRejectedError('circuit_open', false, true)
        }
        if (burnRow.state === 'half_open') {
          const probeLeaseValid =
            params.burnProbeVersion !== null
            && burnRow.version === params.burnProbeVersion
            && burnRow.openedUntil !== null
            && burnRow.openedUntil.getTime() > dbNow.getTime()
          if (!probeLeaseValid) {
            throw new PublishRejectedError('circuit_open', false, true)
          }
          isMatchingBurnProbe = true
        }
      }

      // Step A: Publish public AI message (`aiTaskId` UNIQUE enforces single delivery per task).
      let messageId: number
      let conversationRef: string
      if (params.channel === 'pre_sales') {
        const conv = preSalesConversation!
        conversationRef = conv.conversationNo
        const msg = await publishPreSalesAiMessageInTx(tx, {
          conversationId: conv.id,
          conversationNo: conv.conversationNo,
          merchantId: conv.merchantId,
          buyerUserId: conv.buyerUserId,
          sourceProductId: conv.sourceProductId,
          aiTaskId: task.id,
          knowledgeVersionId: task.knowledgeVersionIdSnapshot,
          citedKnowledgeItemIds: params.action === 'reply' ? params.citedKnowledgeItemIds : [],
          aiGenerationId: params.aiGenerationId,
          action: params.action,
          body: params.replyText,
          dbNow,
        })
        messageId = msg.id
      } else {
        const ticket = supportTicket!
        conversationRef = ticket.ticketNo
        const msg = await publishAfterSalesAiMessageInTx(tx, {
          ticket,
          aiTaskId: task.id,
          knowledgeVersionId: task.knowledgeVersionIdSnapshot,
          citedKnowledgeItemIds: params.action === 'reply' ? params.citedKnowledgeItemIds : [],
          aiGenerationId: params.aiGenerationId,
          action: params.action,
          body: params.replyText,
          dbNow,
        })
        messageId = msg.id
      }

      // Step B: Deduct 1 paid reply quota ONLY for `action === 'reply'`, plus owner alerts & atomic burn breaker.
      let quotaConsumed = false
      let remainingAfter: number | null = null
      let burnOpened = false
      let burnClosed = false

      if (params.action === 'reply') {
        const consumed = await consumePaidReplyQuotaInTx(tx, {
          merchantId: params.merchantId,
          entitlementId: entitlement.id,
          aiTaskId: task.id,
          channel: params.channel,
          conversationRef,
          dbNow,
        })
        quotaConsumed = true
        remainingAfter = consumed.afterRemaining

        const alertCfg = await getSystemConfigValues(
          [
            'csAiQuotaLowWatermarkPercent',
            'csAiMerchantBurnWindowMin',
            'csAiMerchantBurnMinCount',
            'csAiMerchantBurnPercentOfEntitlement',
            'csAiMerchantBurnCooldownMin',
          ],
          tx,
        )

        // Owner-only quota alert (single-step drop to 0 emits ONLY `cs.quota_exhausted_merchant`, P1-05).
        const lowThreshold = computeLowWatermarkThreshold(
          consumed.totalReplies,
          alertCfg.csAiQuotaLowWatermarkPercent,
        )
        if (consumed.beforeRemaining > 0 && consumed.afterRemaining === 0) {
          await NotificationDispatcher.emitCsEntitlementAlert(
            {
              type: 'cs.quota_exhausted_merchant',
              merchantId: params.merchantId,
              ownerUserId: merchant.userId,
              entitlementId: entitlement.id,
            },
            tx,
          )
        } else if (
          consumed.beforeRemaining > lowThreshold
          && consumed.afterRemaining <= lowThreshold
          && consumed.afterRemaining > 0
        ) {
          await NotificationDispatcher.emitCsEntitlementAlert(
            {
              type: 'cs.quota_low_merchant',
              merchantId: params.merchantId,
              ownerUserId: merchant.userId,
              entitlementId: entitlement.id,
              lowWatermarkPercent: alertCfg.csAiQuotaLowWatermarkPercent,
            },
            tx,
          )
        }

        // Atomic merchant_burn state transition inside the same ACID publish tx (SPEC-08 / P1-05):
        if (isMatchingBurnProbe && params.burnProbeVersion !== null) {
          burnClosed = await closeMerchantBurnProbeInTx(tx, {
            merchantId: params.merchantId,
            dbNow,
            expectedVersion: params.burnProbeVersion,
          })
        } else if (burnRow && burnRow.state === 'closed') {
          const slidingStartMs = dbNow.getTime() - Math.max(1, alertCfg.csAiMerchantBurnWindowMin) * 60_000
          const effectiveWindowStart = new Date(
            Math.max(slidingStartMs, burnRow.windowStartedAt.getTime()),
          )
          // Includes the CustomerServiceQuotaLedger row just inserted by `consumePaidReplyQuotaInTx`!
          const committedWindowConsumes = await tx.customerServiceQuotaLedger.count({
            where: {
              entitlementId: entitlement.id,
              kind: 'ai_reply_consume',
              createdAt: { gte: effectiveWindowStart, lte: dbNow },
            },
          })
          const burnThreshold = computeMerchantBurnThreshold(
            consumed.totalReplies,
            alertCfg.csAiMerchantBurnMinCount,
            alertCfg.csAiMerchantBurnPercentOfEntitlement,
          )
          if (committedWindowConsumes >= burnThreshold) {
            const openedRes = await openMerchantBurnCircuitInTx(tx, {
              merchantId: params.merchantId,
              dbNow,
              cooldownMin: alertCfg.csAiMerchantBurnCooldownMin,
            })
            if (openedRes.opened) {
              burnOpened = true
              await NotificationDispatcher.emitCsEntitlementAlert(
                {
                  type: 'cs.burn_breaker_opened_merchant',
                  merchantId: params.merchantId,
                  ownerUserId: merchant.userId,
                  openVersion: openedRes.version,
                },
                tx,
              )
            }
          }
        }
      } else if (isMatchingBurnProbe && params.burnProbeVersion !== null) {
        // Successful `clarify` half_open probe also cleanly converges `merchant_burn` to `closed(windowStartedAt=dbNow)`.
        burnClosed = await closeMerchantBurnProbeInTx(tx, {
          merchantId: params.merchantId,
          dbNow,
          expectedVersion: params.burnProbeVersion,
        })
      }

      if (params.beforeCommitHookForTests) {
        await params.beforeCommitHookForTests(tx)
      }

      // Step C: Final lease-conditioned task CAS (`leaseUntil > clock_timestamp()` in production /
      // non-override tests so lease expiry during transaction execution ALWAYS rolls back ENTIRE tx — S1b / P1-04).
      const finalOutcomeCode = params.action === 'reply' ? 'published_reply' : 'published_clarify'
      const updatedTask = params.nowOverride
        ? await tx.$executeRaw`
            UPDATE "CustomerServiceAiTask"
            SET "status" = 'published',
                "lastOutcomeCode" = ${finalOutcomeCode},
                "completedAt" = ${dbNow},
                "updatedAt" = ${dbNow}
            WHERE "id" = ${task.id}
              AND "status" = 'leased'
              AND "leaseToken" = ${params.leaseToken}
              AND "leaseUntil" > ${dbNow}
              AND "aiGenerationId" = ${params.aiGenerationId}
          `
        : await tx.$executeRaw`
            UPDATE "CustomerServiceAiTask"
            SET "status" = 'published',
                "lastOutcomeCode" = ${finalOutcomeCode},
                "completedAt" = ${dbNow},
                "updatedAt" = ${dbNow}
            WHERE "id" = ${task.id}
              AND "status" = 'leased'
              AND "leaseToken" = ${params.leaseToken}
              AND "leaseUntil" > ${dbNow}
              AND "leaseUntil" > clock_timestamp()
              AND "aiGenerationId" = ${params.aiGenerationId}
          `
      if (Number(updatedTask) !== 1) {
        throw new PublishRejectedError('lease_lost_final_cas', true, false)
      }

      return {
        status: 'published' as const,
        messageId,
        action: params.action,
        quotaConsumed,
        remainingAfter,
        burnOpened,
        burnClosed,
      }
    })

    // P2-R2-05: Increment Prometheus counters strictly AFTER transaction commits so rolled-back
    // transactions (notification failure / final CAS failure) NEVER inflate alert counters!
    if (publishedResult.burnOpened) {
      csAiBurnBreakerTripsTotal.inc()
    }
    csAiTasksTotal.inc({ channel: params.channel, outcome: 'published' })
    return publishedResult
  } catch (err) {
    if (err instanceof PublishRejectedError) {
      return {
        status: 'rejected',
        reason: err.reason,
        leaseLost: err.leaseLost,
        escalateToWaitingHuman: err.escalateToWaitingHuman,
      }
    }
    throw err
  }
}
