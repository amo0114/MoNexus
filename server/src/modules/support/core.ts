import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient, SupportTicket } from '@prisma/client'
import { checkBuyerChannelDailyLimit } from '../../lib/ai/csBuyerDailyLimit.js'
import {
  checkCsCircuitReadOnly,
  merchantBurnCircuitScope,
  merchantCircuitScope,
  PLATFORM_CIRCUIT_SCOPE,
} from '../../lib/ai/csCircuitBreaker.js'
import {
  aiCustomerServiceEnabled,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
} from '../../lib/ai/runtimeConfig.js'
import { conflict, HttpError, notFound } from '../../lib/httpError.js'
import { emitSupportTicketCsSyncInTx } from '../../lib/supportCsSync.js'
import { getSystemConfigValues } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { readMerchantActiveServicePeriod } from '../customerServiceBilling/index.js'
import { enqueueCsAiTaskInTx, supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT,
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  isValidCsAiDisclosureVersion,
} from '../legal/documents.js'
import { readMerchantCsConfig } from '../merchantCustomerService/index.js'
import { isOperatingMerchant } from '../merchantGovernance/accessPolicy.js'
import { NotificationDispatcher, type SupportNotificationType } from '../notifications/dispatcher.js'
import { AUTO_CLOSE_AFTER_MS, type TicketStatus } from './schema.js'

export { emitSupportTicketCsSyncInTx }

export type Tx = Prisma.TransactionClient

export function contentHash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

export function idempotencyReused() {
  return new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一请求标识已用于不同内容，请刷新后重试')
}

/** Row lock first; every state check happens on the locked row. */
export async function lockTicket(tx: Tx, ticketId: number): Promise<SupportTicket> {
  await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${ticketId} FOR UPDATE`
  const ticket = await tx.supportTicket.findUnique({ where: { id: ticketId } })
  if (!ticket) throw notFound('工单不存在')
  return ticket
}

export function assertStatus(ticket: SupportTicket, allowed: readonly TicketStatus[], message: string) {
  if (ticket.status === 'closed') throw conflict('工单已关闭，如有新问题请新建工单')
  if (!allowed.includes(ticket.status as TicketStatus)) throw conflict(message)
}

export async function appendEvent(
  tx: Tx,
  ticketId: number,
  eventCode: string,
  body: string,
  visibility: 'public' | 'internal' | 'merchant_internal' = 'public',
  now?: Date,
) {
  return tx.supportTicketMessage.create({
    data: {
      ticketId,
      authorRole: 'system',
      senderType: 'system',
      kind: 'event',
      visibility,
      body,
      eventCode,
      ...(now ? { createdAt: now } : {}),
    },
  })
}

/** Internal / triage write: bumps version and lastActivityAt ONLY (never buyer-visible lastVisibleActivityAt). */
export function touchInternalData(now = new Date()) {
  return { version: { increment: 1 }, lastActivityAt: now }
}

/** Buyer-visible public write: bumps version, lastActivityAt, and lastVisibleActivityAt together. */
export function touchVisibleData(now = new Date()) {
  return { version: { increment: 1 }, lastActivityAt: now, lastVisibleActivityAt: now }
}

export async function notifySupport(
  tx: Tx,
  ticket: Pick<SupportTicket, 'id' | 'ticketNo' | 'category' | 'orderId' | 'merchantId'>,
  type: SupportNotificationType,
  recipient: { userId: number; role: 'user' | 'merchant' | 'admin' },
  messageId: number,
) {
  await NotificationDispatcher.emitSupport(
    {
      type,
      recipientUserId: recipient.userId,
      recipientRole: recipient.role,
      ticket: { id: ticket.id, ticketNo: ticket.ticketNo, category: ticket.category, orderId: ticket.orderId, merchantId: ticket.merchantId },
      messageId,
    },
    tx,
  )
}

export function autoCloseAt(resolvedAt: Date | null): Date | null {
  return resolvedAt ? new Date(resolvedAt.getTime() + AUTO_CLOSE_AFTER_MS) : null
}

/**
 * Validate optional `aiDisclosureVersion` for after-sales messages.
 * Omitted -> null (legacy client continues normal human flow; AI disabled for this message).
 */
export function normalizeSupportAiDisclosureVersion(raw: string | undefined): string | null {
  if (raw === undefined) return null
  if (!isValidCsAiDisclosureVersion(raw)) {
    throw new HttpError(
      409,
      'LEGAL_AGREEMENT_STALE',
      `客服 AI 告知版本已更新，请确认隐私政策 v${CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION} 后重试`,
    )
  }
  return CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION
}

/**
 * Compute SHA-256 digest over the 9 Order decision columns + latestOrderStatusEventId
 * directly via Prisma (without importing `orders`, preserving AG-05).
 */
export async function computeOrderStateDigestInTx(
  tx: Tx,
  orderId: number,
): Promise<{ orderStateDigest: string; latestOrderStatusEventId: number | null } | null> {
  const [order, latestEvent] = await Promise.all([
    tx.order.findUnique({
      where: { id: orderId },
      select: {
        status: true,
        cancelRequestedAt: true,
        resolutionReason: true,
        disputeRespondBy: true,
        remedyProposedAt: true,
        remedyRespondBy: true,
        disputeEscalatedAt: true,
        acceptanceBy: true,
        confirmedAt: true,
      },
    }),
    tx.orderStatusEvent.findFirst({
      where: { orderId },
      orderBy: { id: 'desc' },
      select: { id: true },
    }),
  ])
  if (!order) return null
  const latestOrderStatusEventId = latestEvent?.id ?? null
  const orderStateDigest = contentHash({
    status: order.status,
    cancelRequestedAt: order.cancelRequestedAt?.toISOString() ?? null,
    resolutionReason: order.resolutionReason,
    disputeRespondBy: order.disputeRespondBy?.toISOString() ?? null,
    remedyProposedAt: order.remedyProposedAt?.toISOString() ?? null,
    remedyRespondBy: order.remedyRespondBy?.toISOString() ?? null,
    disputeEscalatedAt: order.disputeEscalatedAt?.toISOString() ?? null,
    acceptanceBy: order.acceptanceBy?.toISOString() ?? null,
    confirmedAt: order.confirmedAt?.toISOString() ?? null,
    latestOrderStatusEventId,
  })
  return { orderStateDigest, latestOrderStatusEventId }
}

type DbReadClient = Tx | PrismaClient

export interface AfterSalesAiReadContext {
  aiEnabled: boolean
  aiDisclosureVersion: string | null
  serviceHoursText: string | null
}

function evaluateAfterSalesBaseEligibility(input: {
  runtime: Awaited<ReturnType<typeof getAiRuntimeConfig>>
  merchant: { status: string; customerServiceAiPilot: boolean; user: { role: string } } | null
  ownerBanned: boolean
  csConfig: { afterSalesAiEnabled: boolean; aiPaused: boolean; activeKnowledgeVersionId: number | null }
  remainingReplies: number
}): boolean {
  const audienceCovers = input.runtime.customerServiceAiAudience === 'all'
    || (input.runtime.customerServiceAiAudience === 'pilot' && Boolean(input.merchant?.customerServiceAiPilot))
  return Boolean(
    !isAiOutboundHardDisabled()
    && aiCustomerServiceEnabled(input.runtime)
    && audienceCovers
    && input.merchant
    && isOperatingMerchant(input.merchant.user.role, input.merchant.status)
    && !input.ownerBanned
    && input.csConfig.afterSalesAiEnabled
    && !input.csConfig.aiPaused
    && input.csConfig.activeKnowledgeVersionId != null
    && input.remainingReplies >= 1,
  )
}

/**
 * Read-only after-sales AI availability & published service hours for buyer UI (B1).
 * Reuses the exact same eligibility predicate as `maybeEnqueueAfterSalesAiTaskInTx`
 * and ONLY reads the published `serviceHoursTextSnapshot` (never draft).
 */
export async function readAfterSalesAiReadContext(
  db: DbReadClient,
  merchantId: number,
  now?: Date,
): Promise<AfterSalesAiReadContext> {
  const [runtime, merchant, csConfig, activePeriod] = await Promise.all([
    getAiRuntimeConfig(db),
    db.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, userId: true, status: true, customerServiceAiPilot: true, user: { select: { role: true } } },
    }),
    readMerchantCsConfig(db, merchantId),
    readMerchantActiveServicePeriod(db, merchantId, now),
  ])
  const ownerBanned = merchant ? await isAccountBanned(merchant.userId, db) : true
  const aiEnabled = evaluateAfterSalesBaseEligibility({
    runtime,
    merchant,
    ownerBanned,
    csConfig,
    remainingReplies: activePeriod?.activeEntitlement?.remainingReplies ?? 0,
  })
  return {
    aiEnabled,
    aiDisclosureVersion: aiEnabled ? CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION : null,
    serviceHoursText: csConfig.serviceHoursText,
  }
}

export interface AfterSalesAiEnqueueOutcome {
  enqueued: boolean
  /** Non-null when an attachment-bearing buyer message deterministically transitioned reception to `waiting_human`. */
  attachmentHandoffEventId: number | null
}

/**
 * Enqueue an after-sales AI reply task iff ALL Checkpoint ① (S4) eligibility predicates pass.
 *
 * Lock-order safety: caller holds Slot 5 (`SupportTicket FOR UPDATE`), so this function
 * ONLY performs unlocked reads on Slots 2/3/9 and ONLY acquires Slot 6 SH -> Slot 7 SH -> Slot 8 EX.
 * NEVER acquires Slot 2 or Slot 3 advisory locks after Slot 5.
 *
 * Attachment-bearing messages (`P1-09` / SPEC `customer-service-ai-runtime:53-55`):
 * Pure-attachment messages (or attachment messages while AI is enabled / previously active on the ticket)
 * deterministically transition `receptionStatus -> waiting_human`, supersede active AI tasks, and append
 * a public handoff event WITHOUT altering `firstRespondedAt`, `firstResponseDueAt`, `status`, or `escalatedAt`.
 *
 * After-sales minute rate limit (`csAfterSalesBuyerRateLimitPerMin`) ONLY suppresses AI
 * enqueue/active tasks and NEVER throws HTTP 429 or blocks buyer messages/evidence/escalation.
 */
export async function maybeEnqueueAfterSalesAiTaskInTx(
  tx: Tx,
  input: {
    ticket: Pick<
      SupportTicket,
      'id' | 'channel' | 'merchantId' | 'requesterUserId' | 'orderId' | 'status' | 'escalatedAt' | 'receptionStatus'
    >
    triggerMessageId: number
    buyerMessageEpoch: number
    aiDisclosureVersion: string | null
    hasAttachments: boolean
    hasTextBody?: boolean
    isFollowUp: boolean
    now: Date
  },
): Promise<AfterSalesAiEnqueueOutcome> {
  const { ticket } = input
  if (
    ticket.channel !== 'merchant'
    || !ticket.merchantId
    || ticket.status !== 'open'
    || ticket.escalatedAt != null
    || (ticket.receptionStatus !== 'unclaimed' && ticket.receptionStatus !== 'ai_replied')
  ) {
    return { enqueued: false, attachmentHandoffEventId: null }
  }

  if (input.hasAttachments) {
    // P1-R2-05: Strictly honor canonical `Slot 5 (EX) -> Slot 6 (SH) -> Slot 8 (EX)` lock order!
    // Acquire Slot 6 (`MerchantCsConfig FOR SHARE`) BEFORE Slot 8 (`supersedeActiveTasksInTx`)
    // so concurrent `pauseAi` / `publishKnowledge` (`Slot 6 EX -> Slot 8 EX`) can NEVER deadlock!
    const hasTextBody = input.hasTextBody ?? true
    let shouldHandoff = !hasTextBody || ticket.receptionStatus === 'ai_replied'
    if (!shouldHandoff) {
      const csConfig = await readMerchantCsConfig(tx, ticket.merchantId, { lockShare: true })
      shouldHandoff = csConfig.afterSalesAiEnabled && !csConfig.aiPaused
    }
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_attachment_handoff', input.now)
    if (shouldHandoff) {
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: {
          receptionStatus: 'waiting_human',
          claimedByUserId: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastActivityAt: input.now,
          lastVisibleActivityAt: input.now,
          version: { increment: 1 },
        },
      })
      const ev = await appendEvent(
        tx,
        ticket.id,
        'ai_handoff_attachment',
        '买家发送了图片附件，会话已转交人工客服接待，请稍候。',
        'public',
        input.now,
      )
      return { enqueued: false, attachmentHandoffEventId: ev.id }
    }
    return { enqueued: false, attachmentHandoffEventId: null }
  }

  if (
    isAiOutboundHardDisabled()
    || !isValidCsAiDisclosureVersion(input.aiDisclosureVersion)
    || input.now.getTime() < CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime()
  ) {
    if (input.isFollowUp) {
      await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_ai_ineligible', input.now)
    }
    return { enqueued: false, attachmentHandoffEventId: null }
  }

  const [runtime, merchant, sysCfg] = await Promise.all([
    getAiRuntimeConfig(tx),
    tx.merchant.findUnique({
      where: { id: ticket.merchantId },
      select: { id: true, userId: true, status: true, customerServiceAiPilot: true, user: { select: { role: true } } },
    }),
    getSystemConfigValues(
      ['csAiDebounceSec', 'csAiMaxDebounceWaitSec', 'csAfterSalesBuyerRateLimitPerMin'],
      tx,
    ),
  ])
  // Strict canonical lock order: Slot 6 (MerchantCsConfig FOR SHARE) BEFORE Slot 7 (PeriodGroup/Entitlement FOR SHARE).
  const csConfig = await readMerchantCsConfig(tx, ticket.merchantId, { lockShare: true })
  const activePeriod = await readMerchantActiveServicePeriod(tx, ticket.merchantId, input.now, { lockShare: true })

  const ownerBanned = merchant ? await isAccountBanned(merchant.userId, tx) : true

  const baseEligible = evaluateAfterSalesBaseEligibility({
    runtime,
    merchant,
    ownerBanned,
    csConfig,
    remainingReplies: activePeriod?.activeEntitlement?.remainingReplies ?? 0,
  })

  if (!baseEligible || !csConfig.activeKnowledgeVersionId || !activePeriod?.activeEntitlement) {
    if (input.isFollowUp) {
      await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_ai_ineligible', input.now)
    }
    return { enqueued: false, attachmentHandoffEventId: null }
  }

  // S4 fast pre-checks (unlocked reads):
  // 1) After-sales AI-only per-minute buyer rate limit (NEVER throws 429; stops AI only).
  // 2) Shared 3-scope circuit breaker (`merchant:<id>`, `merchant_burn:<id>`, `platform`).
  // 3) Cross-shop after-sales buyer daily limit.
  const oneMinAgo = new Date(input.now.getTime() - 60_000)
  const [recentAfterSalesMsgs, circuit, dailyLimit] = await Promise.all([
    tx.supportTicketMessage.count({
      where: {
        authorUserId: ticket.requesterUserId,
        authorRole: 'user',
        senderType: 'human',
        kind: 'message',
        visibility: 'public',
        createdAt: { gt: oneMinAgo },
        ticket: { channel: 'merchant' },
      },
    }),
    checkCsCircuitReadOnly(
      [
        merchantCircuitScope(ticket.merchantId),
        merchantBurnCircuitScope(ticket.merchantId),
        PLATFORM_CIRCUIT_SCOPE,
      ],
      tx,
      input.now,
    ),
    checkBuyerChannelDailyLimit(tx, {
      channel: 'after_sales',
      buyerUserId: ticket.requesterUserId,
      dbNow: input.now,
    }),
  ])

  if (
    recentAfterSalesMsgs > sysCfg.csAfterSalesBuyerRateLimitPerMin
    || circuit.open
    || !dailyLimit.allowed
  ) {
    if (input.isFollowUp) {
      await supersedeActiveTasksInTx(
        tx,
        'after_sales',
        ticket.id,
        recentAfterSalesMsgs > sysCfg.csAfterSalesBuyerRateLimitPerMin
          ? 'superseded_after_sales_rate_limited'
          : 'superseded_ai_ineligible',
        input.now,
      )
    }
    return { enqueued: false, attachmentHandoffEventId: null }
  }

  const digest = ticket.orderId ? await computeOrderStateDigestInTx(tx, ticket.orderId) : null
  await enqueueCsAiTaskInTx(tx, {
    channel: 'after_sales',
    conversationId: ticket.id,
    merchantId: ticket.merchantId,
    triggerMessageId: input.triggerMessageId,
    buyerMessageEpoch: input.buyerMessageEpoch,
    entitlementId: activePeriod.activeEntitlement.id,
    knowledgeVersionIdSnapshot: csConfig.activeKnowledgeVersionId,
    configAuthEpochSnapshot: csConfig.authEpoch,
    runtimeConfigVersionSnapshot: runtime.version,
    orderId: ticket.orderId,
    orderStateDigest: digest?.orderStateDigest ?? null,
    orderLatestEventIdSnapshot: digest?.latestOrderStatusEventId ?? null,
    receptionStatus: ticket.receptionStatus,
    isFollowUp: input.isFollowUp,
    graceDelaySec: csConfig.aiGraceDelaySec,
    debounceSec: sysCfg.csAiDebounceSec,
    maxDebounceWaitSec: sysCfg.csAiMaxDebounceWaitSec,
    now: input.now,
  })
  return { enqueued: true, attachmentHandoffEventId: null }
}

export const CATEGORY_LABELS: Record<string, string> = {
  account: '账号与登录',
  recharge: '充值与支付',
  points: '积分',
  order: '订单问题',
  settlement: '结算',
  catalog: '商品与类目',
  fulfillment: '开通与对接',
  merchant_account: '入驻与店铺状态',
  ban_appeal: '封禁申诉',
  delivery: '交付问题',
  usage: '使用问题',
  after_sales: '售后协商',
  other: '其他',
}
