// add-paid-customer-service-v1 (M3b / AI-R03-EX1 / S-0 / P1-04..P1-06):
// V1 linear customer-service AI orchestrator (`LinearCsPipelineOrchestrator`) implementing
// the domain-agnostic `AgentOrchestrator` port with Tool-L0 hard startup assertions.
//
// Pipeline stages (zero DB locks held across LLM HTTPS call):
//   0. Startup assertions: Tool-L0 empty registry, zero rolling summary (incl. ephemeral), zero long-term memory.
//   1. Unlocked read of conversation/ticket, segment boundary (M-02 Option A), unprocessed buyer burst,
//      candidate history, shop/product metadata, and immutable published knowledge snapshot.
//   2. Pure attachment check (after-sales) -> handoff (zero LLM, zero quota).
//   3. Post-debounce conservative suppression (`suppression.ts`) -> apply suppression or `repeat_after_ai_handoff`.
//   4. Trigger message valid disclosure check (`P1-06`) -> handoff if missing/predating effectiveAt.
//   5. Stage 1 physically independent UNTRUNCATED sensitive scan (`outboundGate.ts`) BEFORE trigger length check (`P1-06`).
//   6. Trigger > 2,000 chars check -> handoff (zero LLM, zero quota).
//   7. AI-safe 3-partition context projection + lexical retrieval + exact wire budget pruning (`projectionAiContext.ts`).
//      Hard-cap overflow (`AI-R13`) -> handoff (zero LLM, zero quota).
//   8. Stage 2 final serialized wire JSON re-scan (`outboundGate.ts`).
//   9. Checkpoint ② (`runSystemAiTask`): Slot -1 -> [1]..8 -> 9 permit linearization + single HTTPS call (`maxRetries: 0`).
//      On `merchant_burn_threshold` rejection: runs independent `openMerchantBurnGovernanceTx` then handoff.
//  10. Deterministic post-validation (`validator.ts`): ANY failure unconditionally routes to `handoff` with ZERO quota (Astra #3).
//  11. Checkpoint ③ (`publishCsAiOutcome`): deadlock-free ACID publish + quota + owner alerts + atomic burn breaker.

import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import {
  assertToolL0EmptyRegistry,
  assertV1NoLongTermMemory,
  assertV1NoRollingSummary,
  createToolL0EmptyRegistry,
  type AgentOrchestrator,
  type AgentOrchestratorMetadata,
  type AgentToolRegistry,
  type AgentV1MemoryFeatureFlags,
} from '../../lib/ai/agent/index.js'
import {
  CS_CONTEXT_BUDGET_DEFAULTS,
  CS_MODEL_OUTPUT_SCHEMA,
  CS_VALIDATOR_VERSION,
} from '../../lib/ai/csPolicyCore.js'
import { csAiContextEstimatedTokens, csAiGuardRejectionsTotal } from '../../lib/ai/metrics.js'
import {
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
} from '../../lib/ai/runtimeConfig.js'
import { runSystemAiTask } from '../../lib/ai/systemTask.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantCsConfigShared,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
} from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'
import {
  getCsRolloutMode,
  getSystemConfigValues,
  isRolloutModeCoveringMerchant,
} from '../../lib/systemConfig.js'
import { resolveBurstAnchorInTx, type CsTaskChannel } from '../customerServiceTasks/index.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT,
  isValidCsAiDisclosureVersion,
} from '../legal/documents.js'
import { parsePublishedFaqItemsSnapshot, type PublishedKnowledgeSnapshot } from '../merchantCustomerService/index.js'
import { runOutboundGateStage1, runOutboundGateStage2 } from './outboundGate.js'
import {
  buildRuntimeAiContext,
  CS_RUNTIME_PROMPT_VERSION,
  RUNTIME_SYSTEM_PROMPT,
  type RuntimeHistoryCandidate,
} from './projectionAiContext.js'
import {
  computeBurnObservedSnapshotInTx,
  computeMerchantBurnThreshold,
  openMerchantBurnGovernanceTx,
  publishCsAiOutcome,
  transitionLeasedTaskTerminal,
  validateTaskCheckpointInTx,
  type ExpectedWireFingerprint,
  type FrozenTaskS3Snapshot,
  type PublishTx,
} from './publish.js'
import { applyDeterministicSuppression, evaluateDeterministicSuppression } from './suppression.js'
import { validateRuntimeCsOutput } from './validator.js'

export interface LinearCsPipelineInput {
  taskId: number
  leaseToken: string
  /** Optional clock override for deterministic tests (never used in production). */
  nowOverride?: Date
  /** Optional test-only hook invoked inside Checkpoint ③ before final task CAS. */
  beforePublishCommitHookForTests?: (tx: PublishTx) => Promise<void>
}

export interface LinearCsPipelineOutput {
  taskId: number
  outcome:
    | 'published_reply'
    | 'published_clarify'
    | 'suppressed'
    | 'handoff'
    | 'discarded_stale'
    | 'failed_terminal'
    | 'lease_lost'
    | 'aborted_shutdown'
  reason: string
  messageId?: number
  generationId?: number
  burnOpened?: boolean
  burnClosed?: boolean
}

export interface LinearCsPipelineOptions {
  toolRegistry?: AgentToolRegistry
  memoryFlags?: AgentV1MemoryFeatureFlags
}

async function loadImmutableKnowledgeVersion(
  knowledgeVersionId: number,
  merchantId: number,
): Promise<PublishedKnowledgeSnapshot | null> {
  const ver = await prisma.merchantCsKnowledgeVersion.findUnique({
    where: { id: knowledgeVersionId },
    select: {
      id: true,
      merchantId: true,
      versionNo: true,
      snapshotHash: true,
      serviceOverviewSnapshot: true,
      serviceHoursTextSnapshot: true,
      policyBoundarySnapshot: true,
      handoffRuleSnapshot: true,
      faqItemsSnapshot: true,
      publishedAt: true,
      legalConsentVersion: true,
    },
  })
  if (!ver || ver.merchantId !== merchantId) return null
  return {
    knowledgeVersionId: ver.id,
    merchantId: ver.merchantId,
    versionNo: ver.versionNo,
    snapshotHash: ver.snapshotHash,
    serviceOverview: ver.serviceOverviewSnapshot,
    serviceHoursText: ver.serviceHoursTextSnapshot,
    policyBoundary: ver.policyBoundarySnapshot,
    handoffRule: ver.handoffRuleSnapshot,
    faqItems: parsePublishedFaqItemsSnapshot(ver.faqItemsSnapshot, ver.versionNo),
    publishedAt: ver.publishedAt,
    legalConsentVersion: ver.legalConsentVersion,
  }
}

export class LinearCsPipelineOrchestrator
  implements AgentOrchestrator<LinearCsPipelineInput, LinearCsPipelineOutput>
{
  readonly metadata: AgentOrchestratorMetadata

  constructor(options: LinearCsPipelineOptions = {}) {
    const toolRegistry = options.toolRegistry ?? createToolL0EmptyRegistry()
    // Hard startup assertions (tasks.md §6.2, SPEC-07 / P0-12):
    assertToolL0EmptyRegistry(toolRegistry)
    assertV1NoRollingSummary(options.memoryFlags)
    assertV1NoLongTermMemory(options.memoryFlags)

    this.metadata = Object.freeze({
      orchestratorId: 'customer_service_linear_v1',
      version: '1.0.0',
      toolRegistry,
      memoryFlags: Object.freeze({
        rollingSummaryEnabled: false,
        ephemeralSummaryEnabled: false,
        longTermMemoryReadEnabled: false,
        longTermMemoryWriteEnabled: false,
      }),
    })
  }

  async execute(
    input: LinearCsPipelineInput,
    signal?: AbortSignal,
  ): Promise<LinearCsPipelineOutput> {
    if (isAiOutboundHardDisabled()) {
      return {
        taskId: input.taskId,
        outcome: 'aborted_shutdown',
        reason: 'hard_disabled',
      }
    }
    if (signal?.aborted) {
      return {
        taskId: input.taskId,
        outcome: 'aborted_shutdown',
        reason: 'worker_shutdown',
      }
    }

    // Step 1: Unlocked pre-read of task + domain snapshot (NO locks held across preparation/LLM).
    const task = await prisma.customerServiceAiTask.findUnique({ where: { id: input.taskId } })
    const preNow = input.nowOverride ?? new Date()
    if (
      !task
      || task.status !== 'leased'
      || task.leaseToken !== input.leaseToken
      || task.leaseUntil === null
      || task.leaseUntil.getTime() <= preNow.getTime()
      || task.aiGenerationId !== null
    ) {
      return { taskId: input.taskId, outcome: 'lease_lost', reason: 'precheck_lease_invalid' }
    }

    const channel = task.channel as CsTaskChannel
    if (channel !== 'pre_sales' && channel !== 'after_sales') {
      return { taskId: input.taskId, outcome: 'discarded_stale', reason: 'invalid_channel' }
    }

    const terminate = async (
      targetStatus: 'handoff' | 'discarded_stale' | 'failed_terminal',
      reason: string,
      escalateToWaitingHuman: boolean,
    ): Promise<LinearCsPipelineOutput> => {
      const res = await transitionLeasedTaskTerminal({
        channel,
        conversationId: task.conversationId,
        taskId: task.id,
        leaseToken: input.leaseToken,
        targetStatus,
        outcomeCode: reason,
        escalateToWaitingHuman,
        expectedBuyerMessageEpoch: task.buyerMessageEpoch,
        expectedSourceProductId: task.sourceProductIdSnapshot,
        expectedMerchantId: task.merchantId,
        nowOverride: input.nowOverride,
      })
      if (!res.updated) {
        return { taskId: task.id, outcome: 'lease_lost', reason: `${reason}:lease_lost` }
      }
      return { taskId: task.id, outcome: targetStatus, reason }
    }

    const [merchant, entitlement, knowledge, runtimePre] = await Promise.all([
      prisma.merchant.findUnique({
        where: { id: task.merchantId },
        select: { id: true, userId: true, name: true, status: true, customerServiceAiPilot: true },
      }),
      prisma.customerServiceEntitlement.findUnique({
        where: { id: task.entitlementId },
        select: { id: true, merchantId: true, periodGroupId: true, remainingReplies: true },
      }),
      loadImmutableKnowledgeVersion(task.knowledgeVersionIdSnapshot, task.merchantId),
      getAiRuntimeConfig(),
    ])

    if (!merchant || !entitlement || entitlement.merchantId !== task.merchantId || !knowledge) {
      return terminate('discarded_stale', 's3_precheck_missing_snapshot', false)
    }

    // P1-03: Freeze the authoritative pre-preparation S3 8-tuple + order digest + auth epoch + periodGroupId
    // so Checkpoints ② and ③ both verify exact equality against the locked task & entitlement rows.
    const frozenSnapshot: FrozenTaskS3Snapshot = Object.freeze({
      channel,
      merchantId: task.merchantId,
      conversationId: task.conversationId,
      triggerMessageId: task.triggerMessageId,
      buyerMessageEpoch: task.buyerMessageEpoch,
      entitlementId: task.entitlementId,
      periodGroupId: entitlement.periodGroupId,
      knowledgeVersionIdSnapshot: task.knowledgeVersionIdSnapshot,
      configAuthEpochSnapshot: task.configAuthEpochSnapshot,
      runtimeConfigVersionSnapshot: task.runtimeConfigVersionSnapshot,
      sourceProductIdSnapshot: task.sourceProductIdSnapshot,
      orderId: task.orderId,
      orderStateDigest: task.orderStateDigest,
      orderLatestEventIdSnapshot: task.orderLatestEventIdSnapshot,
    })

    // Load conversation/ticket, segment boundary, unprocessed burst, and candidate history.
    let buyerUserId: number
    let receptionStatus: 'unclaimed' | 'ai_replied'
    let currentProductId: number | null = null
    let currentProductName: string | null = null
    let orderStatus: string | null = null
    let deliveryMode: string | null = null
    let clarifyConsecutive = 0
    let clarifyCountTotal = 0
    let burstMessages: Array<{
      id: number
      body: string
      aiDisclosureVersion: string | null
      createdAt: Date
      hasAttachments: boolean
    }> = []
    let priorSegmentBuyerMessages: Array<{ id: number; body: string; createdAt: Date }> = []
    let latestNonBuyerPublicMessage: {
      id: number
      senderType: string
      citedKnowledgeItemIds: string[]
    } | null = null
    let priorHistoryCandidates: RuntimeHistoryCandidate[] = []

    if (channel === 'pre_sales') {
      const conv = await prisma.preSalesConversation.findUnique({ where: { id: task.conversationId } })
      if (
        !conv
        || conv.merchantId !== task.merchantId
        || conv.status !== 'open'
        || (conv.receptionStatus !== 'unclaimed' && conv.receptionStatus !== 'ai_replied')
        || conv.buyerMessageEpoch !== task.buyerMessageEpoch
        || conv.sourceProductId !== task.sourceProductIdSnapshot
        || conv.latestBuyerMessageId !== task.triggerMessageId
      ) {
        return terminate('discarded_stale', 'precheck_presales_stale', false)
      }
      buyerUserId = conv.buyerUserId
      receptionStatus = conv.receptionStatus
      currentProductId = conv.sourceProductId
      clarifyConsecutive = conv.clarifyConsecutive
      clarifyCountTotal = conv.clarifyCountTotal

      if (currentProductId !== null) {
        const prod = await prisma.product.findUnique({
          where: { id: currentProductId },
          select: { merchantId: true, name: true },
        })
        if (!prod || prod.merchantId !== task.merchantId) {
          return terminate('discarded_stale', 's3_product_ownership_mismatch', false)
        }
        currentProductName = prod.name
      }

      const anchor = await prisma.$transaction((tx) =>
        resolveBurstAnchorInTx(tx, {
          channel: 'pre_sales',
          conversationId: conv.id,
          sourceProductIdSnapshot: conv.sourceProductId,
          now: preNow,
        }),
      )

      const segmentMessages = await prisma.preSalesMessage.findMany({
        where: {
          conversationId: conv.id,
          kind: 'message',
          id: { gt: anchor.contextSegmentStartId, lte: task.triggerMessageId },
          contextProductIdSnapshot: conv.sourceProductId,
        },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          authorRole: true,
          senderType: true,
          body: true,
          aiDisclosureVersion: true,
          citedKnowledgeItemIds: true,
          createdAt: true,
        },
      })

      for (const m of segmentMessages) {
        if (m.authorRole === 'buyer' && m.senderType === 'human' && m.id > anchor.lastProcessedBuyerBoundary) {
          burstMessages.push({
            id: m.id,
            body: m.body,
            aiDisclosureVersion: m.aiDisclosureVersion,
            createdAt: m.createdAt,
            hasAttachments: false,
          })
        } else {
          if (m.authorRole === 'buyer' && m.senderType === 'human') {
            priorSegmentBuyerMessages.push({ id: m.id, body: m.body, createdAt: m.createdAt })
            priorHistoryCandidates.push({
              id: m.id,
              role: 'buyer',
              body: m.body,
              aiDisclosureVersion: m.aiDisclosureVersion,
              createdAt: m.createdAt,
            })
          } else if (m.authorRole === 'merchant') {
            latestNonBuyerPublicMessage = {
              id: m.id,
              senderType: m.senderType,
              citedKnowledgeItemIds: m.citedKnowledgeItemIds,
            }
            priorHistoryCandidates.push({
              id: m.id,
              role: m.senderType === 'ai' ? 'prior_ai_unverified' : 'merchant_human',
              body: m.body,
              aiDisclosureVersion: null,
              createdAt: m.createdAt,
            })
          }
        }
      }
    } else {
      const ticket = await prisma.supportTicket.findUnique({ where: { id: task.conversationId } })
      if (
        !ticket
        || ticket.channel !== 'merchant'
        || ticket.merchantId !== task.merchantId
        || ticket.status !== 'open'
        || ticket.escalatedAt !== null
        || (ticket.receptionStatus !== 'unclaimed' && ticket.receptionStatus !== 'ai_replied')
        || ticket.buyerMessageEpoch !== task.buyerMessageEpoch
        || ticket.latestBuyerMessageId !== task.triggerMessageId
        || ticket.orderId !== task.orderId
      ) {
        return terminate('discarded_stale', 'precheck_aftersales_stale', false)
      }
      buyerUserId = ticket.requesterUserId
      receptionStatus = ticket.receptionStatus
      clarifyConsecutive = ticket.clarifyConsecutive
      clarifyCountTotal = ticket.clarifyCountTotal

      if (ticket.orderId !== null) {
        const order = await prisma.order.findUnique({
          where: { id: ticket.orderId },
          select: {
            id: true,
            merchantId: true,
            userId: true,
            productId: true,
            productNameSnapshot: true,
            status: true,
            deliveryModeSnapshot: true,
          },
        })
        if (!order || order.merchantId !== task.merchantId || order.userId !== ticket.requesterUserId) {
          return terminate('discarded_stale', 's3_order_ownership_mismatch', false)
        }
        currentProductId = order.productId
        currentProductName = order.productNameSnapshot
        orderStatus = order.status
        deliveryMode = order.deliveryModeSnapshot
      }

      const anchor = await prisma.$transaction((tx) =>
        resolveBurstAnchorInTx(tx, {
          channel: 'after_sales',
          conversationId: ticket.id,
          now: preNow,
        }),
      )

      const ticketMessages = await prisma.supportTicketMessage.findMany({
        where: {
          ticketId: ticket.id,
          kind: 'message',
          visibility: 'public',
          id: { lte: task.triggerMessageId },
        },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          authorRole: true,
          senderType: true,
          body: true,
          aiDisclosureVersion: true,
          citedKnowledgeItemIds: true,
          createdAt: true,
          _count: { select: { attachments: true } },
        },
      })

      for (const m of ticketMessages) {
        const hasAttachments = m._count.attachments > 0
        if (m.authorRole === 'user' && m.senderType === 'human' && m.id > anchor.lastProcessedBuyerBoundary) {
          burstMessages.push({
            id: m.id,
            body: m.body,
            aiDisclosureVersion: m.aiDisclosureVersion,
            createdAt: m.createdAt,
            hasAttachments,
          })
        } else {
          if (m.authorRole === 'user' && m.senderType === 'human') {
            priorSegmentBuyerMessages.push({ id: m.id, body: m.body, createdAt: m.createdAt })
            if (!hasAttachments && m.body.trim().length > 0) {
              priorHistoryCandidates.push({
                id: m.id,
                role: 'buyer',
                body: m.body,
                aiDisclosureVersion: m.aiDisclosureVersion,
                createdAt: m.createdAt,
              })
            }
          } else if (m.authorRole === 'merchant' || m.authorRole === 'admin') {
            latestNonBuyerPublicMessage = {
              id: m.id,
              senderType: m.senderType,
              citedKnowledgeItemIds: m.citedKnowledgeItemIds,
            }
            if (!hasAttachments && m.body.trim().length > 0) {
              priorHistoryCandidates.push({
                id: m.id,
                role: m.senderType === 'ai' ? 'prior_ai_unverified' : 'merchant_human',
                body: m.body,
                aiDisclosureVersion: null,
                createdAt: m.createdAt,
              })
            }
          }
        }
      }
    }

    if (burstMessages.length === 0) {
      return terminate('discarded_stale', 'precheck_empty_burst', false)
    }

    // Step 2: Pure attachment or attachment-bearing burst check (after-sales) -> handoff directly.
    if (burstMessages.some((m) => m.hasAttachments)) {
      csAiGuardRejectionsTotal.inc({ channel, reason: 'attachment_present_handoff' })
      return terminate('handoff', 'attachment_present_handoff', true)
    }

    // Step 3: Post-debounce conservative suppression (`SPEC-A2` / `P1-06`).
    const suppressionVerdict = evaluateDeterministicSuppression({
      burstMessages,
      priorSegmentBuyerMessages,
      latestNonBuyerPublicMessage,
      now: preNow,
    })
    if (suppressionVerdict.decision === 'repeat_after_ai_handoff') {
      csAiGuardRejectionsTotal.inc({ channel, reason: 'repeat_after_ai_handoff' })
      return terminate('handoff', 'repeat_after_ai_handoff', true)
    }
    if (suppressionVerdict.decision === 'suppress') {
      const applied = await applyDeterministicSuppression({
        channel,
        conversationId: task.conversationId,
        taskId: task.id,
        leaseToken: input.leaseToken,
        expectedTriggerMessageId: frozenSnapshot.triggerMessageId,
        expectedBuyerMessageEpoch: frozenSnapshot.buyerMessageEpoch,
        sourceProductIdSnapshot: frozenSnapshot.sourceProductIdSnapshot,
        expectedMerchantId: frozenSnapshot.merchantId,
        reason: suppressionVerdict.reason,
        nowOverride: input.nowOverride,
      })
      if (!applied.applied) {
        return { taskId: task.id, outcome: 'lease_lost', reason: 'suppression_lease_or_state_lost' }
      }
      return {
        taskId: task.id,
        outcome: 'suppressed',
        reason: applied.escalatedToHuman ? `${suppressionVerdict.reason}:escalated` : suppressionVerdict.reason,
      }
    }

    // Step 4: Trigger disclosure check (`P1-06`): every message in the merged burst (and specifically triggerMessage)
    // must carry valid disclosure (`privacy` v1.2) and postdate `aiDisclosureEffectiveAt`.
    const triggerBurstMsg = burstMessages[burstMessages.length - 1]
    if (
      !triggerBurstMsg
      || !isValidCsAiDisclosureVersion(triggerBurstMsg.aiDisclosureVersion)
      || triggerBurstMsg.createdAt.getTime() < CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime()
    ) {
      csAiGuardRejectionsTotal.inc({ channel, reason: 'disclosure_missing' })
      return terminate('handoff', 'disclosure_missing', true)
    }

    // Only merge burst messages that themselves carry valid disclosure (never silently leak an undisclosed message).
    const disclosedBurstBodies = burstMessages
      .filter(
        (m) =>
          isValidCsAiDisclosureVersion(m.aiDisclosureVersion)
          && m.createdAt.getTime() >= CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime(),
      )
      .map((m) => m.body)
    const rawTriggerText = disclosedBurstBodies.join('\n')

    // Step 5: Physically independent Stage 1 UNTRUNCATED sensitive scan BEFORE any length/budget truncation (`P1-06` / `P0-R2-01`).
    // Covers EVERY knowledge field that can enter the model prompt, including FAQ `assertions[].subject` and `assertions[].value`!
    const untruncatedTexts: string[] = [
      ...burstMessages.map((m) => m.body),
      ...priorHistoryCandidates.map((m) => m.body),
      merchant.name,
      ...(currentProductName ? [currentProductName] : []),
      knowledge.serviceOverview,
      ...(knowledge.serviceHoursText ? [knowledge.serviceHoursText] : []),
      knowledge.policyBoundary,
      knowledge.handoffRule,
      ...knowledge.faqItems.flatMap((f) => [
        f.question,
        f.approvedAnswer,
        ...f.assertions.flatMap((a) => [a.subject, ...(a.value ? [a.value] : [])]),
      ]),
    ]
    const stage1 = await runOutboundGateStage1({
      channel,
      orderId: task.orderId,
      buyerUserId,
      untruncatedTexts,
    })
    if (!stage1.allowed) {
      const rejectReason = stage1.rejectionKind ?? 'sensitive_pattern'
      csAiGuardRejectionsTotal.inc({ channel, reason: rejectReason })
      return terminate('handoff', rejectReason, true)
    }

    // Step 6: Trigger length check (> 2,000 chars) runs strictly AFTER Stage 1 sensitive scan (`P1-06`).
    const normalizedTriggerPreview = rawTriggerText.normalize('NFC').replace(/\s+/g, ' ').trim()
    if (normalizedTriggerPreview.length === 0) {
      return terminate('handoff', 'empty_trigger', true)
    }
    if (normalizedTriggerPreview.length > CS_CONTEXT_BUDGET_DEFAULTS.maxTriggerChars) {
      csAiGuardRejectionsTotal.inc({ channel, reason: 'trigger_too_long' })
      return terminate('handoff', 'trigger_too_long', true)
    }

    // Step 7: AI-safe 3-partition context projection + lexical retrieval + exact wire budget pruning.
    const wireSettings = {
      outputMode: runtimePre.outputMode,
      reasoningMode: runtimePre.customerServiceAiReasoningMode,
      chatTokenParameter: runtimePre.chatTokenParameter,
      chatSendStoreFalse: runtimePre.chatSendStoreFalse,
    } as const
    const resPre = runtimePre.modelResolution
    const expectedWire: ExpectedWireFingerprint = {
      protocol: runtimePre.protocol,
      model: runtimePre.model,
      outputMode: wireSettings.outputMode,
      reasoningMode: wireSettings.reasoningMode,
      chatTokenParameter: wireSettings.chatTokenParameter,
      chatSendStoreFalse: wireSettings.chatSendStoreFalse,
      channelKey: resPre.channelKey,
      capabilityRevision: resPre.capabilityRevision,
      contextWindowTokens: resPre.contextWindowTokens,
      maxInputTokens: resPre.maxInputTokens,
      maxOutputTokens: resPre.maxOutputTokens,
      catalogVersion: resPre.catalogVersion,
    }

    const modelContextWindowTokens =
      resPre.status === 'trusted' && resPre.replyEligible ? resPre.contextWindowTokens : null
    const modelMaxInputTokens = resPre.status === 'trusted' ? resPre.maxInputTokens : null
    const modelMaxOutputTokens = resPre.status === 'trusted' ? resPre.maxOutputTokens : null
    const clarifyAllowed = clarifyConsecutive < 1 && clarifyCountTotal < 2 && entitlement.remainingReplies >= 1

    const builtContext = buildRuntimeAiContext({
      channel,
      shopName: merchant.name,
      currentProductId,
      currentProductName,
      orderStatus,
      deliveryMode,
      receptionStatus,
      clarifyAllowed,
      knowledge,
      triggerMessage: rawTriggerText,
      priorHistoryCandidates,
      wireTarget: {
        protocol: runtimePre.protocol,
        settings: wireSettings,
        model: runtimePre.model,
        schemaName: 'customer_service_reply',
        maxOutputTokens: CS_CONTEXT_BUDGET_DEFAULTS.maxOutputTokens,
        modelContextWindowTokens,
        modelMaxInputTokens,
        modelMaxOutputTokens,
      },
    })

    csAiContextEstimatedTokens.observe({ channel }, builtContext.budgetReport.estimatedInputTokens)

    if (builtContext.exceedsHardCap) {
      const reason = builtContext.modelWindowUnknown
        ? 'model_context_window_unknown'
        : builtContext.triggerTooLong
          ? 'trigger_too_long'
          : 'context_hard_cap_exceeded'
      csAiGuardRejectionsTotal.inc({ channel, reason })
      return terminate('handoff', reason, true)
    }

    // Step 8: Stage 2 final serialized wire JSON re-scan.
    const stage2 = await runOutboundGateStage2({
      channel,
      orderId: task.orderId,
      buyerUserId,
      serializedWireBody: builtContext.serializedWireBody,
    })
    if (!stage2.allowed) {
      const rejectReason = stage2.rejectionKind ?? 'sensitive_final_payload'
      csAiGuardRejectionsTotal.inc({ channel, reason: rejectReason })
      return terminate('handoff', rejectReason, true)
    }

    const inputHash = createHash('sha256').update(builtContext.serializedWireBody).digest('hex')

    // Step 9: Checkpoint ② outbound-permit linearization + single HTTPS call (`maxRetries: 0`).
    const ownerUserId = merchant.userId
    const periodGroupId = entitlement.periodGroupId

    const callResult = await runSystemAiTask({
      channel,
      conversationId: task.conversationId,
      merchantId: task.merchantId,
      buyerUserId,
      taskId: task.id,
      leaseToken: input.leaseToken,
      promptVersion: CS_RUNTIME_PROMPT_VERSION,
      validatorVersion: CS_VALIDATOR_VERSION,
      inputHash,
      nowOverride: input.nowOverride,
      signal,
      request: {
        schemaName: 'customer_service_reply',
        system: RUNTIME_SYSTEM_PROMPT,
        input: builtContext.safeInput,
        outputSchema: CS_MODEL_OUTPUT_SCHEMA,
        maxOutputTokens: CS_CONTEXT_BUDGET_DEFAULTS.maxOutputTokens,
      },
      acquireDomainLocksInTx: async (tx: Prisma.TransactionClient) => {
        // Strictly monotonic: [1 Order SH] -> 2 SH -> 3 SH -> 4 SH -> 5 SH -> 6 SH -> 7 SH -> 8 EX.
        if (channel === 'after_sales' && task.orderId !== null) {
          await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${task.orderId} FOR SHARE`
        }
        await lockPlatformAiConfigShared(tx)
        await lockAccountGovernanceSharedAsc(tx, [buyerUserId, ownerUserId])
        await lockMerchantRowShared(tx, task.merchantId)
        if (channel === 'pre_sales') {
          await tx.$queryRaw`SELECT "id" FROM "PreSalesConversation" WHERE "id" = ${task.conversationId} FOR SHARE`
        } else {
          await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${task.conversationId} FOR SHARE`
        }
        await lockMerchantCsConfigShared(tx, task.merchantId)
        await tx.$queryRaw`SELECT "id" FROM "CustomerServicePeriodGroup" WHERE "id" = ${periodGroupId} FOR SHARE`
        await tx.$queryRaw`SELECT "id" FROM "CustomerServiceEntitlement" WHERE "id" = ${task.entitlementId} FOR SHARE`
        await tx.$queryRaw`SELECT "id" FROM "CustomerServiceAiTask" WHERE "id" = ${task.id} FOR UPDATE`
      },
      validateInTx: async (tx, { dbNow, runtime, burnCircuitRow }) => {
        const check = await validateTaskCheckpointInTx(tx, {
          checkpoint: 2,
          taskId: task.id,
          leaseToken: input.leaseToken,
          expectedAiGenerationId: null,
          expectedSnapshot: frozenSnapshot,
          lockedOwnerUserId: ownerUserId,
          lockedBuyerUserId: buyerUserId,
          dbNow,
          runtime,
          expectedWire,
        })
        if (!check.ok) {
          return {
            ok: false,
            reason: check.reason,
            details: {
              leaseLost: check.leaseLost,
              escalateToWaitingHuman: check.escalateToWaitingHuman,
              ...check.details,
            },
          }
        }

        // Single consistency-snapshot burn observation (P1-05 / P1-R2-04):
        // Skipped ONLY when THIS task just claimed the single `half_open` probe lease on `merchant_burn`.
        if (burnCircuitRow && burnCircuitRow.state === 'closed') {
          const [burnCfg, preSalesRolloutMode] = await Promise.all([
            getSystemConfigValues(
              [
                'csAiMerchantBurnWindowMin',
                'csAiMerchantBurnMinCount',
                'csAiMerchantBurnPercentOfEntitlement',
              ],
              tx,
            ),
            getCsRolloutMode('csPreSalesMode', tx),
          ])
          const burnSnap = await computeBurnObservedSnapshotInTx(tx, {
            merchantId: task.merchantId,
            entitlementId: check.ctx.entitlement.id,
            periodGroupId: check.ctx.periodGroup.id,
            burnWindowStartedAt: burnCircuitRow.windowStartedAt,
            burnWindowMin: burnCfg.csAiMerchantBurnWindowMin,
            currentAuthEpoch: check.ctx.csConfig.authEpoch,
            currentKnowledgeVersionId: task.knowledgeVersionIdSnapshot,
            currentRuntimeVersion: runtime.version,
            preSalesAiEnabled:
              check.ctx.csConfig.preSalesEnabled
              && check.ctx.csConfig.preSalesAiEnabled
              && isRolloutModeCoveringMerchant(
                preSalesRolloutMode,
                check.ctx.merchant.customerServiceAiPilot,
              ),
            afterSalesAiEnabled: check.ctx.csConfig.afterSalesAiEnabled,
            dbNow,
          })
          const burnThreshold = computeMerchantBurnThreshold(
            check.ctx.entitlement.includedReplies + check.ctx.entitlement.bonusReplies,
            burnCfg.csAiMerchantBurnMinCount,
            burnCfg.csAiMerchantBurnPercentOfEntitlement,
          )
          if (burnSnap.burnObserved >= burnThreshold) {
            return {
              ok: false,
              reason: 'merchant_burn_threshold',
              details: {
                entitlementId: check.ctx.entitlement.id,
                burnVersion: burnCircuitRow.version,
                burnObserved: burnSnap.burnObserved,
                burnThreshold,
              },
            }
          }
        }

        return { ok: true }
      },
    })

    if (callResult.status === 'permit_rejected') {
      const reason = callResult.reason
      if (reason === 'worker_shutdown' || reason === 'hard_disabled') {
        return { taskId: task.id, outcome: 'aborted_shutdown', reason }
      }
      if (reason === 'lease_lost' || callResult.details?.leaseLost === true) {
        return { taskId: task.id, outcome: 'lease_lost', reason }
      }
      if (reason === 'merchant_burn_threshold') {
        // Independent governance tx: 4 SH -> 6 SH -> 7 SH -> 9 EX (P1-05 / SPEC-08).
        const burnRes = await openMerchantBurnGovernanceTx({
          merchantId: task.merchantId,
          entitlementId: Number(callResult.details?.entitlementId ?? task.entitlementId),
          expectedBurnVersion: Number(callResult.details?.burnVersion ?? 0),
          nowOverride: input.nowOverride,
        })
        csAiGuardRejectionsTotal.inc({ channel, reason: 'merchant_burn_threshold' })
        const ended = await terminate('handoff', 'merchant_burn_threshold', true)
        return { ...ended, burnOpened: burnRes.opened }
      }

      const handoffPermitReasons = new Set([
        'buyer_daily_limit_exceeded',
        'platform_upstream_budget_exceeded',
        'merchant_upstream_budget_exceeded',
        'circuit_open',
        'quota_exhausted',
        'entitlement_inactive_or_expired',
        'order_state_changed',
        'disclosure_missing',
        'attachment_present_handoff',
        'runtime_disabled_or_missing_key',
        'model_context_window_unknown',
      ])
      const shouldHandoff =
        handoffPermitReasons.has(reason) || callResult.details?.escalateToWaitingHuman === true
      if (shouldHandoff) {
        csAiGuardRejectionsTotal.inc({ channel, reason })
        return terminate('handoff', reason, true)
      }
      return terminate('discarded_stale', reason, false)
    }

    if (callResult.status === 'call_failed') {
      if (callResult.errorCode === 'CANCELLED') {
        // `aiGenerationId` was ALREADY committed before abort; NEVER retry -> mark failed_terminal(outbound_outcome_unknown).
        const ended = await terminate('failed_terminal', 'outbound_outcome_unknown', true)
        return { ...ended, generationId: callResult.generationId }
      }
      const ended = await terminate('handoff', `provider_${callResult.errorCode}`, true)
      return { ...ended, generationId: callResult.generationId }
    }

    // Step 10: Deterministic post-validation (`validator.ts` — Astra Decision #3:
    // ANY validation failure routes unconditionally to `handoff`, ZERO paid quota deduction).
    const validated = validateRuntimeCsOutput({
      channel,
      rawOutput: callResult.output,
      retainedFaqs: builtContext.retainedFaqs,
      remainingReplies: entitlement.remainingReplies,
      clarifyConsecutive,
      clarifyCountTotal,
    })

    if (validated.decision === 'handoff') {
      const ended = await terminate('handoff', validated.reasonCode, true)
      return { ...ended, generationId: callResult.generationId }
    }

    const action = validated.decision === 'publish_reply' ? 'reply' : 'clarify'

    // Step 11: Checkpoint ③ deadlock-free ACID publish transaction.
    const publishRes = await publishCsAiOutcome({
      channel,
      conversationId: task.conversationId,
      merchantId: task.merchantId,
      buyerUserId,
      ownerUserId,
      orderId: task.orderId,
      entitlementId: task.entitlementId,
      periodGroupId,
      taskId: task.id,
      leaseToken: input.leaseToken,
      aiGenerationId: callResult.generationId,
      expectedSnapshot: frozenSnapshot,
      expectedWire,
      burnProbeVersion: callResult.burnProbeVersion,
      action,
      replyText: validated.output.replyText,
      citedKnowledgeItemIds: action === 'reply' ? validated.output.citedKnowledgeItemIds : [],
      nowOverride: input.nowOverride,
      beforeCommitHookForTests: input.beforePublishCommitHookForTests,
    })

    if (publishRes.status === 'published') {
      return {
        taskId: task.id,
        outcome: action === 'reply' ? 'published_reply' : 'published_clarify',
        reason: 'ok',
        messageId: publishRes.messageId,
        generationId: callResult.generationId,
        burnOpened: publishRes.burnOpened,
        burnClosed: publishRes.burnClosed,
      }
    }

    // Publish rejected cleanly (rolled back all message/quota/alert/burn writes):
    if (publishRes.leaseLost) {
      return {
        taskId: task.id,
        outcome: 'lease_lost',
        reason: publishRes.reason,
        generationId: callResult.generationId,
      }
    }

    const ended = await terminate(
      publishRes.escalateToWaitingHuman ? 'handoff' : 'discarded_stale',
      publishRes.reason,
      publishRes.escalateToWaitingHuman,
    )
    return { ...ended, generationId: callResult.generationId }
  }
}

export const defaultLinearCsPipelineOrchestrator = new LinearCsPipelineOrchestrator()
