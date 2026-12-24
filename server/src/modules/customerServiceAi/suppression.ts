// add-paid-customer-service-v1 (M3b / SPEC-A2 / P1-06):
// Post-debounce conservative meaningless & short-window duplicate message detector
// + Slot 5 EX -> Slot 8 EX lease-guarded write-back.
//
// Red lines:
// - Evaluates post-debounce MERGED valid buyer messages since `lastProcessedBuyerBoundary`
//   (so "在吗" followed 1.5s later by "怎么激活" is substantive and NEVER suppressed).
// - Zero LLM calls, zero paid quota deduction, zero persisted fingerprint table (AI-R21).
// - Strictly excludes negative/after-sales terms, post-clarify short answers, error codes/SKUs,
//   and repeat questions immediately following an AI reply (routes directly to human handoff!).
// - System event strictly matches DB CHECK:
//   - Pre-sales: `kind='event', senderType='system', authorRole='system', authorUserId=null, aiTaskId=null`.
//   - After-sales: `kind='event', senderType='system', authorRole='system', visibility='public', authorUserId=null, aiTaskId=null`.

import { csAiSuppressionsTotal } from '../../lib/ai/metrics.js'
import { lockPreSalesConversationForUpdate, readDbClockTimestamp } from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValues } from '../../lib/systemConfig.js'
import { CS_SUPPRESSION_OUTCOME_CODES, type CsTaskChannel } from '../customerServiceTasks/index.js'
import {
  appendPreSalesEvent,
  emitPreSalesCsSyncInTx,
  notifyPreSalesMerchantSide,
} from '../preSales/core.js'
import { appendEvent, emitSupportTicketCsSyncInTx, lockTicket } from '../support/core.js'
import { notifyMerchantSide } from '../support/merchantMembers.js'

const DUPLICATE_SHORT_WINDOW_MS = 120_000

const PURE_MEANINGLESS_SET = new Set([
  '在吗',
  '在么',
  '在不在',
  '有人吗',
  '有人在吗',
  '你好',
  '您好',
  '嗨',
  '哈喽',
  'hello',
  'hi',
  'hey',
  '请问',
  '请问在吗',
  '客服在吗',
  '商家在吗',
  '嗯',
  '嗯嗯',
  '哦',
  '哦哦',
  '啊',
  '哈哈',
  '哈哈哈',
  '呵呵',
  '好的',
  '好吧',
  '行',
  'ok',
  'okay',
  'thanks',
  'thx',
  '谢谢',
  '感谢',
  '收到',
  '6',
  '666',
  '1',
  '？',
  '?',
])

const NEGATIVE_OR_AFTER_SALES_RE =
  /不行|没用|不能用|用不了|报错|失败|失效|退款|退钱|退货|卡住|卡密|异常|扣款|重复扣|投诉|举报|骗|差评|人工|转人工|真人|客服|补发|换货|换一个|封号|登不上|打不开|连不上|坏了|出错|错误|无效|到期|没收到|未到账|没到账/i

const CLARIFY_SHORT_ANSWER_SET = new Set([
  '是',
  '是的',
  '对',
  '对的',
  '否',
  '不是',
  '不对',
  '没有',
  '没',
  '有',
  '有的',
  '要',
  '不要',
  '需要',
  '不需要',
  '可以',
  '不可以',
  '行',
  '不行',
  '已看',
  '未看',
  '看过了',
  '没看',
  '安卓',
  '苹果',
  'ios',
  'android',
  'windows',
  'mac',
  'win',
  'linux',
  'yes',
  'no',
])

const CODE_OR_SKU_OR_MODEL_RE = /(?:[a-z]{2,}\d+|\d+[a-z]{2,}|err(?:or)?[-_:]?\d+|sku[-_:]?[a-z0-9]+|v\d+(?:\.\d+)*|gpt-?\d|ios\d+|win\d+|40\d|50\d)/i

export function normalizeSuppressionText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
    .trim()
}

export type SuppressionClassification =
  | { decision: 'pass' }
  | { decision: 'suppress'; reason: 'suppressed_meaningless' | 'suppressed_duplicate' }
  | { decision: 'repeat_after_ai_handoff' }

export interface SuppressionEvaluationInput {
  /** Post-debounce merged valid buyer text messages in the current unprocessed burst. */
  burstMessages: ReadonlyArray<{ id: number; body: string; createdAt: Date }>
  /** Recent buyer text messages BEFORE this burst (within same context segment) for short-window duplicate detection. */
  priorSegmentBuyerMessages: ReadonlyArray<{ id: number; body: string; createdAt: Date }>
  /** Most recent non-buyer public message in the conversation (if any). */
  latestNonBuyerPublicMessage: {
    id: number
    senderType: string
    citedKnowledgeItemIds: readonly string[]
  } | null
  now: Date
}

/**
 * Pure deterministic suppression classifier (Test-L1 testable).
 */
export function evaluateDeterministicSuppression(
  input: SuppressionEvaluationInput,
): SuppressionClassification {
  if (input.burstMessages.length === 0) return { decision: 'pass' }

  const mergedRaw = input.burstMessages.map((m) => m.body.trim()).filter(Boolean).join('\n')
  const normalizedMerged = normalizeSuppressionText(mergedRaw)

  const latestWasAiReply =
    input.latestNonBuyerPublicMessage?.senderType === 'ai'
    && input.latestNonBuyerPublicMessage.citedKnowledgeItemIds.length > 0
  const latestWasAiClarify =
    input.latestNonBuyerPublicMessage?.senderType === 'ai'
    && input.latestNonBuyerPublicMessage.citedKnowledgeItemIds.length === 0

  // 1. Repeat of a substantive question immediately after a cited AI reply -> handoff directly
  //    (runs BEFORE negative/error-code exemptions so repeating "E404怎么处理", "卡密怎么使用",
  //     or short "能用吗" never loops back into another model call — P1-08!).
  if (latestWasAiReply && normalizedMerged.length >= 2 && !PURE_MEANINGLESS_SET.has(normalizedMerged)) {
    const latestAiId = input.latestNonBuyerPublicMessage!.id
    const priorBeforeAi = input.priorSegmentBuyerMessages
      .filter((m) => m.id < latestAiId)
      .slice(-5)
    for (const prev of priorBeforeAi) {
      const normPrev = normalizeSuppressionText(prev.body)
      const exactRepeat = normPrev.length >= 2 && normPrev === normalizedMerged
      const longContainmentRepeat =
        normPrev.length >= 4
        && normalizedMerged.length >= 4
        && (normPrev.includes(normalizedMerged) || normalizedMerged.includes(normPrev))
      if (exactRepeat || longContainmentRepeat) {
        return { decision: 'repeat_after_ai_handoff' }
      }
    }
  }

  // 2. Negative / after-sales intent is NEVER suppressed with a template.
  if (NEGATIVE_OR_AFTER_SALES_RE.test(mergedRaw)) {
    return { decision: 'pass' }
  }

  // 3. Short answer immediately after an AI `clarify` message (citedKnowledgeItemIds = []) is NEVER suppressed.
  if (latestWasAiClarify && normalizedMerged.length > 0 && CLARIFY_SHORT_ANSWER_SET.has(normalizedMerged)) {
    return { decision: 'pass' }
  }

  // 4. Error codes / SKUs / model numbers are NEVER suppressed with a template.
  if (CODE_OR_SKU_OR_MODEL_RE.test(mergedRaw)) {
    return { decision: 'pass' }
  }

  // 5. Pure meaningless / greeting / empty-punctuation check across the ENTIRE merged burst.
  if (normalizedMerged.length === 0) {
    return { decision: 'suppress', reason: 'suppressed_meaningless' }
  }
  const allPartsMeaningless = input.burstMessages.every((m) => {
    const norm = normalizeSuppressionText(m.body)
    return norm.length === 0 || PURE_MEANINGLESS_SET.has(norm)
  })
  if (allPartsMeaningless || PURE_MEANINGLESS_SET.has(normalizedMerged)) {
    return { decision: 'suppress', reason: 'suppressed_meaningless' }
  }

  // 6. In-memory short-window duplicate spam check (ONLY when not right after AI reply).
  if (!latestWasAiReply) {
    const windowStartMs = input.now.getTime() - DUPLICATE_SHORT_WINDOW_MS
    for (const prev of input.priorSegmentBuyerMessages) {
      if (prev.createdAt.getTime() < windowStartMs) continue
      const normPrev = normalizeSuppressionText(prev.body)
      if (normPrev.length > 0 && normPrev === normalizedMerged) {
        return { decision: 'suppress', reason: 'suppressed_duplicate' }
      }
    }
  }

  return { decision: 'pass' }
}

const SUPPRESSION_GUIDANCE_COPY: Record<'suppressed_meaningless' | 'suppressed_duplicate', string> = {
  suppressed_meaningless: '您好，请直接描述您的具体问题或商品需求，如需人工服务可点击「转人工客服」。',
  suppressed_duplicate: '已收到您的消息，请补充更多具体细节或稍候客服处理，如需人工可直接点击「转人工客服」。',
}

export interface ApplySuppressionResult {
  applied: boolean
  escalatedToHuman: boolean
  eventWritten: boolean
  consecutiveCount: number
}

/**
 * Lease-guarded suppression write-back strictly adhering to `Slot 5 (EX) -> Slot 8 (EX)`.
 * - Verifies `task.status='leased' AND leaseToken=$token AND leaseUntil > dbNow AND aiGenerationId IS NULL`,
 *   latest `buyerMessageEpoch`, and positive reception state (`unclaimed | ai_replied`).
 * - Never overwrites concurrent human takeover, follow-up, or closed/resolved sessions.
 * - Advances task terminal state (`discarded_stale`, `suppressed_meaningless|suppressed_duplicate`)
 *   and `lastProcessedBuyerBoundary` even when within the 60s system-event cooldown.
 * - Escalates to `waiting_human` once consecutive suppressions reach `csAiSuppressionConsecutiveLimit`.
 */
export async function applyDeterministicSuppression(params: {
  channel: CsTaskChannel
  conversationId: number
  taskId: number
  leaseToken: string
  expectedTriggerMessageId: number
  expectedBuyerMessageEpoch: number
  sourceProductIdSnapshot: number | null
  expectedMerchantId?: number
  reason: 'suppressed_meaningless' | 'suppressed_duplicate'
  nowOverride?: Date
}): Promise<ApplySuppressionResult> {
  const result = await prisma.$transaction(async (tx) => {
    // Slot 5 (EX): lock conversation/ticket first.
    if (params.channel === 'pre_sales') {
      await lockPreSalesConversationForUpdate(tx, params.conversationId)
    } else {
      await lockTicket(tx, params.conversationId)
    }

    // Slot 8 (EX): lock task row.
    await tx.$queryRaw`
      SELECT "id" FROM "CustomerServiceAiTask"
      WHERE "id" = ${params.taskId}
      FOR UPDATE
    `

    const dbNow = params.nowOverride ?? (await readDbClockTimestamp(tx))
    const [task, cfg] = await Promise.all([
      tx.customerServiceAiTask.findUnique({ where: { id: params.taskId } }),
      getSystemConfigValues(
        ['csAiSuppressionConsecutiveLimit', 'csAiSuppressionNoticeCooldownSec'],
        tx,
      ),
    ])

    // P1-R2-03: Bind locked task strictly to frozen triggerMessageId, buyerMessageEpoch,
    // sourceProductIdSnapshot, channel, conversationId, and merchantId so drifted tasks
    // NEVER advance `lastProcessedBuyerBoundary`.
    if (
      !task
      || task.channel !== params.channel
      || task.conversationId !== params.conversationId
      || (params.expectedMerchantId !== undefined && task.merchantId !== params.expectedMerchantId)
      || task.triggerMessageId !== params.expectedTriggerMessageId
      || task.buyerMessageEpoch !== params.expectedBuyerMessageEpoch
      || task.sourceProductIdSnapshot !== params.sourceProductIdSnapshot
      || task.status !== 'leased'
      || task.leaseToken !== params.leaseToken
      || task.leaseUntil === null
      || task.leaseUntil.getTime() <= dbNow.getTime()
      || task.aiGenerationId !== null
    ) {
      return { applied: false, escalatedToHuman: false, eventWritten: false, consecutiveCount: 0 }
    }

    const eventCode =
      params.reason === 'suppressed_meaningless' ? 'ai_suppressed_meaningless' : 'ai_suppressed_duplicate'
    const guidanceBody = SUPPRESSION_GUIDANCE_COPY[params.reason]
    const cooldownMs = cfg.csAiSuppressionNoticeCooldownSec * 1000

    if (params.channel === 'pre_sales') {
      const conv = await tx.preSalesConversation.findUnique({ where: { id: params.conversationId } })
      if (
        !conv
        || conv.merchantId !== task.merchantId
        || conv.status !== 'open'
        || (conv.receptionStatus !== 'unclaimed' && conv.receptionStatus !== 'ai_replied')
        || conv.buyerMessageEpoch !== params.expectedBuyerMessageEpoch
        || conv.latestBuyerMessageId !== params.expectedTriggerMessageId
        || conv.sourceProductId !== params.sourceProductIdSnapshot
      ) {
        return { applied: false, escalatedToHuman: false, eventWritten: false, consecutiveCount: 0 }
      }

      // Atomic lease-guarded CAS on task (S1b / P1-04: real-time clock_timestamp() when no test override).
      const updatedTaskCount = params.nowOverride
        ? await tx.$executeRaw`
            UPDATE "CustomerServiceAiTask"
            SET "status" = 'discarded_stale',
                "lastOutcomeCode" = ${params.reason},
                "completedAt" = ${dbNow},
                "updatedAt" = ${dbNow}
            WHERE "id" = ${params.taskId}
              AND "status" = 'leased'
              AND "leaseToken" = ${params.leaseToken}
              AND "leaseUntil" > ${dbNow}
              AND "aiGenerationId" IS NULL
          `
        : await tx.$executeRaw`
            UPDATE "CustomerServiceAiTask"
            SET "status" = 'discarded_stale',
                "lastOutcomeCode" = ${params.reason},
                "completedAt" = ${dbNow},
                "updatedAt" = ${dbNow}
            WHERE "id" = ${params.taskId}
              AND "status" = 'leased'
              AND "leaseToken" = ${params.leaseToken}
              AND "leaseUntil" > ${dbNow}
              AND "leaseUntil" > clock_timestamp()
              AND "aiGenerationId" IS NULL
          `
      if (Number(updatedTaskCount) !== 1) {
        return { applied: false, escalatedToHuman: false, eventWritten: false, consecutiveCount: 0 }
      }

      // Compute consecutive completed suppression rounds since last segment/reply boundary.
      const [latestCard, latestReply, latestNotice] = await Promise.all([
        tx.preSalesMessage.findFirst({
          where: { conversationId: conv.id, kind: 'product_card' },
          orderBy: { id: 'desc' },
          select: { id: true },
        }),
        tx.preSalesMessage.findFirst({
          where: { conversationId: conv.id, kind: 'message', authorRole: 'merchant' },
          orderBy: { id: 'desc' },
          select: { id: true },
        }),
        tx.preSalesMessage.findFirst({
          where: {
            conversationId: conv.id,
            kind: 'event',
            eventCode: { in: ['ai_suppressed_meaningless', 'ai_suppressed_duplicate'] },
          },
          orderBy: { id: 'desc' },
          select: { createdAt: true },
        }),
      ])
      const resetBoundaryId = Math.max(latestCard?.id ?? 0, latestReply?.id ?? 0)
      const consecutiveCount = await tx.customerServiceAiTask.count({
        where: {
          channel: 'pre_sales',
          conversationId: conv.id,
          status: 'discarded_stale',
          lastOutcomeCode: { in: [...CS_SUPPRESSION_OUTCOME_CODES] },
          triggerMessageId: { gt: resetBoundaryId },
          sourceProductIdSnapshot: conv.sourceProductId,
        },
      })

      let eventWritten = false
      const withinCooldown =
        latestNotice !== null && dbNow.getTime() - latestNotice.createdAt.getTime() < cooldownMs
      if (!withinCooldown) {
        await appendPreSalesEvent(tx, conv.id, eventCode, guidanceBody, dbNow)
        eventWritten = true
      }

      const escalatedToHuman = consecutiveCount >= cfg.csAiSuppressionConsecutiveLimit
      if (escalatedToHuman) {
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
        const handoffEvent = await appendPreSalesEvent(
          tx,
          conv.id,
          'ai_handoff_suppression_limit',
          '会话已转交人工客服接待，请稍候。',
          dbNow,
        )
        await notifyPreSalesMerchantSide(
          tx,
          { ...conv, claimedByUserId: null },
          'presales.ai_handoff_merchant',
          handoffEvent.id,
          { everyone: true },
        )
      } else if (eventWritten) {
        await tx.preSalesConversation.update({
          where: { id: conv.id },
          data: {
            lastActivityAt: dbNow,
            version: { increment: 1 },
          },
        })
      }

      await emitPreSalesCsSyncInTx(tx, conv, escalatedToHuman ? 'presales_ai_handoff' : 'presales_ai_suppressed')
      return { applied: true, escalatedToHuman, eventWritten, consecutiveCount }
    }

    // After-sales (`SupportTicket` channel='merchant'):
    const ticket = await tx.supportTicket.findUnique({ where: { id: params.conversationId } })
    if (
      !ticket
      || ticket.channel !== 'merchant'
      || ticket.merchantId !== task.merchantId
      || ticket.status !== 'open'
      || ticket.escalatedAt !== null
      || (ticket.receptionStatus !== 'unclaimed' && ticket.receptionStatus !== 'ai_replied')
      || ticket.buyerMessageEpoch !== params.expectedBuyerMessageEpoch
      || ticket.latestBuyerMessageId !== params.expectedTriggerMessageId
    ) {
      return { applied: false, escalatedToHuman: false, eventWritten: false, consecutiveCount: 0 }
    }

    const updatedTaskCount = params.nowOverride
      ? await tx.$executeRaw`
          UPDATE "CustomerServiceAiTask"
          SET "status" = 'discarded_stale',
              "lastOutcomeCode" = ${params.reason},
              "completedAt" = ${dbNow},
              "updatedAt" = ${dbNow}
          WHERE "id" = ${params.taskId}
            AND "status" = 'leased'
            AND "leaseToken" = ${params.leaseToken}
            AND "leaseUntil" > ${dbNow}
            AND "aiGenerationId" IS NULL
        `
      : await tx.$executeRaw`
          UPDATE "CustomerServiceAiTask"
          SET "status" = 'discarded_stale',
              "lastOutcomeCode" = ${params.reason},
              "completedAt" = ${dbNow},
              "updatedAt" = ${dbNow}
          WHERE "id" = ${params.taskId}
            AND "status" = 'leased'
            AND "leaseToken" = ${params.leaseToken}
            AND "leaseUntil" > ${dbNow}
            AND "leaseUntil" > clock_timestamp()
            AND "aiGenerationId" IS NULL
        `
    if (Number(updatedTaskCount) !== 1) {
      return { applied: false, escalatedToHuman: false, eventWritten: false, consecutiveCount: 0 }
    }

    const [latestReply, latestNotice] = await Promise.all([
      tx.supportTicketMessage.findFirst({
        where: {
          ticketId: ticket.id,
          kind: 'message',
          visibility: 'public',
          authorRole: { in: ['merchant', 'admin'] },
        },
        orderBy: { id: 'desc' },
        select: { id: true },
      }),
      tx.supportTicketMessage.findFirst({
        where: {
          ticketId: ticket.id,
          kind: 'event',
          visibility: 'public',
          eventCode: { in: ['ai_suppressed_meaningless', 'ai_suppressed_duplicate'] },
        },
        orderBy: { id: 'desc' },
        select: { createdAt: true },
      }),
    ])
    const resetBoundaryId = latestReply?.id ?? 0
    const consecutiveCount = await tx.customerServiceAiTask.count({
      where: {
        channel: 'after_sales',
        conversationId: ticket.id,
        status: 'discarded_stale',
        lastOutcomeCode: { in: [...CS_SUPPRESSION_OUTCOME_CODES] },
        triggerMessageId: { gt: resetBoundaryId },
      },
    })

    let eventWritten = false
    const withinCooldown =
      latestNotice !== null && dbNow.getTime() - latestNotice.createdAt.getTime() < cooldownMs
    if (!withinCooldown) {
      // Strictly visibility='public', kind='event', senderType='system', authorRole='system', authorUserId=NULL, aiTaskId=NULL.
      await appendEvent(tx, ticket.id, eventCode, guidanceBody, 'public', dbNow)
      eventWritten = true
    }

    const escalatedToHuman = consecutiveCount >= cfg.csAiSuppressionConsecutiveLimit
    if (escalatedToHuman) {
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
      const handoffEvent = await appendEvent(
        tx,
        ticket.id,
        'ai_handoff_suppression_limit',
        '会话已转交人工客服接待，请稍候。',
        'public',
        dbNow,
      )
      await notifyMerchantSide(tx, ticket, 'support.ai_handoff_merchant', handoffEvent.id, {
        everyone: true,
      })
    } else if (eventWritten) {
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: {
          lastActivityAt: dbNow,
          lastVisibleActivityAt: dbNow,
          version: { increment: 1 },
        },
      })
    }

    await emitSupportTicketCsSyncInTx(tx, ticket, escalatedToHuman ? 'support_ai_handoff' : 'support_ai_suppressed')
    return { applied: true, escalatedToHuman, eventWritten, consecutiveCount }
  })

  // P2-R2-05: Increment Prometheus counter strictly AFTER transaction commits!
  if (result.applied) {
    csAiSuppressionsTotal.inc({ channel: params.channel, reason: params.reason })
  }
  return result
}
