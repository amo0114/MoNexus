import type { Prisma } from '@prisma/client'
import { csAiTasksTotal } from '../../lib/metrics.js'
import { computeEffectiveMaxDebounceWaitSec, systemConfigDefaults } from '../../lib/systemConfig.js'

export type CsTaskChannel = 'pre_sales' | 'after_sales'
export type CsReceptionStatusForSchedule = 'unclaimed' | 'ai_replied'

export const CS_SUPPRESSION_OUTCOME_CODES = [
  'suppressed_meaningless',
  'suppressed_duplicate',
] as const

export interface EnqueueCsAiTaskInput {
  channel: CsTaskChannel
  conversationId: number
  merchantId: number
  triggerMessageId: number
  buyerMessageEpoch: number
  entitlementId: number
  knowledgeVersionIdSnapshot: number
  configAuthEpochSnapshot: number
  runtimeConfigVersionSnapshot: number
  sourceProductIdSnapshot?: number | null
  orderId?: number | null
  orderStateDigest?: string | null
  orderLatestEventIdSnapshot?: number | null
  receptionStatus: CsReceptionStatusForSchedule
  isFollowUp: boolean
  graceDelaySec: number
  debounceSec: number
  maxDebounceWaitSec?: number
  maxAttempts?: number
  now: Date
}

type TaskTx = Prisma.TransactionClient

/**
 * Unified monotonic debounce + anti-starvation formula (design.md §3.4.5 & SPEC-A2):
 *   effectiveMaxWait = max(maxDebounceWaitSec, debounceSec)
 *   humanGraceFloor  = receptionStatus === 'unclaimed' ? burstStartedAt + graceDelaySec : burstStartedAt
 *   upper            = max(humanGraceFloor, burstStartedAt + effectiveMaxWait)
 *   scheduledRunAt   = max(humanGraceFloor, min(now + debounceSec, upper))
 *
 * Properties:
 * - For first buyer message (`burstStartedAt = now`, `unclaimed`), simplifies identically to
 *   `now + max(graceDelaySec, debounceSec)`.
 * - Under fixed config, `scheduledRunAt` is monotonically non-decreasing across follow-ups
 *   and strictly bounded within `[humanGraceFloor, upper]`.
 * - Under mid-burst config edits, recalculates against the new config while still respecting
 *   `humanGraceFloor <= scheduledRunAt <= upper`.
 */
export function computeScheduledRunAt(input: {
  receptionStatus: CsReceptionStatusForSchedule
  isFollowUp?: boolean
  graceDelaySec: number
  debounceSec: number
  maxDebounceWaitSec?: number
  burstStartedAt?: Date
  previousScheduledRunAt?: Date | null
  now: Date
}): Date {
  const debounceSec = Math.max(0, input.debounceSec)
  const graceSec = Math.max(0, input.graceDelaySec)
  const effectiveMaxWaitSec = computeEffectiveMaxDebounceWaitSec(
    debounceSec,
    input.maxDebounceWaitSec ?? systemConfigDefaults.csAiMaxDebounceWaitSec,
  )

  const debounceMs = debounceSec * 1000
  const graceMs = graceSec * 1000
  const effectiveMaxWaitMs = effectiveMaxWaitSec * 1000
  const nowMs = input.now.getTime()
  const burstMs = Math.min(nowMs, (input.burstStartedAt ?? input.now).getTime())

  const humanGraceFloorMs = input.receptionStatus === 'unclaimed' ? burstMs + graceMs : burstMs
  const upperMs = Math.max(humanGraceFloorMs, burstMs + effectiveMaxWaitMs)
  const boundedMs = Math.min(nowMs + debounceMs, upperMs)
  return new Date(Math.max(humanGraceFloorMs, boundedMs))
}

export interface BurstAnchorResolution {
  contextSegmentStartId: number
  lastProcessedBuyerBoundary: number
  burstStartedAt: Date
}

/**
 * M-02 Option A (zero new columns, design.md §2.5 & §2.8.3):
 * Resolve current context segment lower bound (`contextSegmentStartId`),
 * processed buyer watermark (`lastProcessedBuyerBoundary`), and earliest valid
 * unprocessed buyer text message timestamp (`burstStartedAt`).
 *
 * - Pre-sales: `contextSegmentStartId` = latest `product_card.id` (or 0);
 *   `product_card` separates segments and NEVER acts as `burstStartedAt`.
 *   `lastProcessedBuyerBoundary = max(contextSegmentStartId, latest merchant public message id,
 *   latest completed legitimate suppression task triggerMessageId in this segment & same product context)`.
 *   Excludes `kind='event'`, `product_card`, ordinary `superseded`, and revocation `discarded_stale`.
 * - After-sales: `contextSegmentStartId = 0`;
 *   `lastProcessedBuyerBoundary = max(0, latest public merchant/admin reply message id,
 *   latest completed legitimate suppression task triggerMessageId)`.
 */
export async function resolveBurstAnchorInTx(
  tx: TaskTx,
  input: {
    channel: CsTaskChannel
    conversationId: number
    sourceProductIdSnapshot?: number | null
    now: Date
  },
): Promise<BurstAnchorResolution> {
  if (input.channel === 'pre_sales') {
    const productSnapshot = input.sourceProductIdSnapshot ?? null
    const [latestCard, latestReply] = await Promise.all([
      tx.preSalesMessage.findFirst({
        where: { conversationId: input.conversationId, kind: 'product_card' },
        orderBy: { id: 'desc' },
        select: { id: true },
      }),
      tx.preSalesMessage.findFirst({
        where: {
          conversationId: input.conversationId,
          kind: 'message',
          authorRole: 'merchant',
        },
        orderBy: { id: 'desc' },
        select: { id: true },
      }),
    ])
    const contextSegmentStartId = latestCard?.id ?? 0
    const latestSuppressed = await tx.customerServiceAiTask.findFirst({
      where: {
        channel: 'pre_sales',
        conversationId: input.conversationId,
        status: 'discarded_stale',
        lastOutcomeCode: { in: [...CS_SUPPRESSION_OUTCOME_CODES] },
        triggerMessageId: { gt: contextSegmentStartId },
        sourceProductIdSnapshot: productSnapshot,
      },
      orderBy: { triggerMessageId: 'desc' },
      select: { triggerMessageId: true },
    })

    const lastProcessedBuyerBoundary = Math.max(
      contextSegmentStartId,
      latestReply?.id ?? 0,
      latestSuppressed?.triggerMessageId ?? 0,
    )

    const earliestBuyerMsg = await tx.preSalesMessage.findFirst({
      where: {
        conversationId: input.conversationId,
        kind: 'message',
        authorRole: 'buyer',
        senderType: 'human',
        id: { gt: lastProcessedBuyerBoundary },
        contextProductIdSnapshot: productSnapshot,
      },
      orderBy: { id: 'asc' },
      select: { createdAt: true },
    })

    const rawBurst = earliestBuyerMsg?.createdAt ?? input.now
    const burstStartedAt = rawBurst.getTime() > input.now.getTime() ? input.now : rawBurst
    return { contextSegmentStartId, lastProcessedBuyerBoundary, burstStartedAt }
  }

  // After-sales (`SupportTicket` channel='merchant'):
  const [latestReply, latestSuppressed] = await Promise.all([
    tx.supportTicketMessage.findFirst({
      where: {
        ticketId: input.conversationId,
        kind: 'message',
        visibility: 'public',
        authorRole: { in: ['merchant', 'admin'] },
      },
      orderBy: { id: 'desc' },
      select: { id: true },
    }),
    tx.customerServiceAiTask.findFirst({
      where: {
        channel: 'after_sales',
        conversationId: input.conversationId,
        status: 'discarded_stale',
        lastOutcomeCode: { in: [...CS_SUPPRESSION_OUTCOME_CODES] },
      },
      orderBy: { triggerMessageId: 'desc' },
      select: { triggerMessageId: true },
    }),
  ])

  const lastProcessedBuyerBoundary = Math.max(
    0,
    latestReply?.id ?? 0,
    latestSuppressed?.triggerMessageId ?? 0,
  )

  const earliestBuyerMsg = await tx.supportTicketMessage.findFirst({
    where: {
      ticketId: input.conversationId,
      kind: 'message',
      visibility: 'public',
      authorRole: 'user',
      senderType: 'human',
      id: { gt: lastProcessedBuyerBoundary },
    },
    orderBy: { id: 'asc' },
    select: { createdAt: true },
  })

  const rawBurst = earliestBuyerMsg?.createdAt ?? input.now
  const burstStartedAt = rawBurst.getTime() > input.now.getTime() ? input.now : rawBurst
  return { contextSegmentStartId: 0, lastProcessedBuyerBoundary, burstStartedAt }
}

/**
 * Lock (slot 8) and mark all active (`pending` | `leased`) AI tasks of one
 * conversation as `superseded`. Safe to call inside any conversation write tx
 * after holding slot 5 (conversation row lock).
 */
export async function supersedeActiveTasksInTx(
  tx: TaskTx,
  channel: CsTaskChannel,
  conversationId: number,
  outcomeCode: string,
  now = new Date(),
): Promise<{ count: number; previousScheduledRunAt: Date | null }> {
  const active = await tx.$queryRaw<Array<{ id: number; scheduledRunAt: Date }>>`
    SELECT "id", "scheduledRunAt"
    FROM "CustomerServiceAiTask"
    WHERE "channel" = ${channel}
      AND "conversationId" = ${conversationId}
      AND "status" IN ('pending', 'leased')
    ORDER BY "id" ASC
    FOR UPDATE
  `
  if (active.length === 0) {
    return { count: 0, previousScheduledRunAt: null }
  }
  const ids = active.map((row) => row.id)
  const previousScheduledRunAt = active.reduce<Date | null>(
    (latest, row) => (!latest || row.scheduledRunAt > latest ? row.scheduledRunAt : latest),
    null,
  )
  await tx.customerServiceAiTask.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'superseded',
      lastOutcomeCode: outcomeCode,
      completedAt: now,
    },
  })
  csAiTasksTotal.inc({ channel, outcome: 'superseded' }, ids.length)
  return { count: ids.length, previousScheduledRunAt }
}

/**
 * Strictly monotonic batch Slot 8 invalidation across BOTH channels (used by `revokeStaff`
 * after pre-locking all affected Slot 5 PreSalesConversations and SupportTickets).
 * Unions all active task IDs from both channels and locks them once in `id ASC` order.
 */
export async function supersedeActiveTasksBatchInTx(
  tx: TaskTx,
  targets: readonly { channel: CsTaskChannel; conversationId: number }[],
  outcomeCode: string,
  now = new Date(),
): Promise<{ count: number }> {
  if (targets.length === 0) return { count: 0 }
  const preSalesIds = [
    ...new Set(targets.filter((t) => t.channel === 'pre_sales').map((t) => t.conversationId)),
  ]
  const afterSalesIds = [
    ...new Set(targets.filter((t) => t.channel === 'after_sales').map((t) => t.conversationId)),
  ]
  if (preSalesIds.length === 0 && afterSalesIds.length === 0) return { count: 0 }

  // Find candidate active task rows across both channels, then lock their union in a single
  // strictly ascending `id ASC` FOR UPDATE query (zero 8 -> 5 lock reversals).
  const orFilters: Prisma.CustomerServiceAiTaskWhereInput[] = []
  if (preSalesIds.length > 0) {
    orFilters.push({ channel: 'pre_sales', conversationId: { in: preSalesIds } })
  }
  if (afterSalesIds.length > 0) {
    orFilters.push({ channel: 'after_sales', conversationId: { in: afterSalesIds } })
  }
  const candidates = await tx.customerServiceAiTask.findMany({
    where: {
      status: { in: ['pending', 'leased'] },
      OR: orFilters,
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  if (candidates.length === 0) return { count: 0 }
  const candidateIds = candidates.map((c) => c.id)

  const locked = await tx.$queryRaw<Array<{ id: number; channel: string }>>`
    SELECT "id", "channel"
    FROM "CustomerServiceAiTask"
    WHERE "id" = ANY(${candidateIds}::int[])
      AND "status" IN ('pending', 'leased')
    ORDER BY "id" ASC
    FOR UPDATE
  `
  if (locked.length === 0) return { count: 0 }
  const ids = locked.map((row) => row.id)

  await tx.customerServiceAiTask.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'superseded',
      lastOutcomeCode: outcomeCode,
      completedAt: now,
    },
  })
  for (const row of locked) {
    if (row.channel === 'pre_sales' || row.channel === 'after_sales') {
      csAiTasksTotal.inc({ channel: row.channel, outcome: 'superseded' })
    }
  }
  return { count: ids.length }
}

/**
 * Lock (slot 8) and mark all active (`pending` | `leased`) AI tasks for a
 * merchant as `discarded_stale` (used on config pause/publish/rollback or
 * authorization revocation).
 */
export async function discardActiveTasksForMerchantInTx(
  tx: TaskTx,
  merchantId: number,
  outcomeCode: string,
  now = new Date(),
): Promise<{ count: number }> {
  const active = await tx.$queryRaw<Array<{ id: number; channel: string }>>`
    SELECT "id", "channel"
    FROM "CustomerServiceAiTask"
    WHERE "merchantId" = ${merchantId}
      AND "status" IN ('pending', 'leased')
    ORDER BY "id" ASC
    FOR UPDATE
  `
  if (active.length === 0) return { count: 0 }
  const ids = active.map((row) => row.id)
  await tx.customerServiceAiTask.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'discarded_stale',
      lastOutcomeCode: outcomeCode,
      completedAt: now,
    },
  })
  for (const row of active) {
    if (row.channel === 'pre_sales' || row.channel === 'after_sales') {
      csAiTasksTotal.inc({ channel: row.channel, outcome: 'discarded_stale' })
    }
  }
  return { count: ids.length }
}

/**
 * Atomically supersede any prior active task for this conversation and enqueue
 * a new `pending` AI reply task within the caller's transaction (slot 8).
 */
export async function enqueueCsAiTaskInTx(tx: TaskTx, input: EnqueueCsAiTaskInput) {
  const superseded = await supersedeActiveTasksInTx(
    tx,
    input.channel,
    input.conversationId,
    'superseded_by_followup',
    input.now,
  )
  const anchor = await resolveBurstAnchorInTx(tx, {
    channel: input.channel,
    conversationId: input.conversationId,
    sourceProductIdSnapshot: input.sourceProductIdSnapshot ?? null,
    now: input.now,
  })
  const scheduledRunAt = computeScheduledRunAt({
    receptionStatus: input.receptionStatus,
    isFollowUp: input.isFollowUp,
    graceDelaySec: input.graceDelaySec,
    debounceSec: input.debounceSec,
    maxDebounceWaitSec: input.maxDebounceWaitSec,
    burstStartedAt: anchor.burstStartedAt,
    previousScheduledRunAt: superseded.previousScheduledRunAt,
    now: input.now,
  })
  const task = await tx.customerServiceAiTask.create({
    data: {
      channel: input.channel,
      conversationId: input.conversationId,
      merchantId: input.merchantId,
      triggerMessageId: input.triggerMessageId,
      buyerMessageEpoch: input.buyerMessageEpoch,
      entitlementId: input.entitlementId,
      knowledgeVersionIdSnapshot: input.knowledgeVersionIdSnapshot,
      configAuthEpochSnapshot: input.configAuthEpochSnapshot,
      runtimeConfigVersionSnapshot: input.runtimeConfigVersionSnapshot,
      sourceProductIdSnapshot: input.sourceProductIdSnapshot ?? null,
      orderId: input.orderId ?? null,
      orderStateDigest: input.orderStateDigest ?? null,
      orderLatestEventIdSnapshot: input.orderLatestEventIdSnapshot ?? null,
      status: 'pending',
      scheduledRunAt,
      maxAttempts: input.maxAttempts ?? 2,
    },
  })
  csAiTasksTotal.inc({ channel: input.channel, outcome: 'enqueued' })
  return task
}

export async function hasActiveCsAiTaskInTx(
  tx: TaskTx,
  channel: CsTaskChannel,
  conversationId: number,
): Promise<boolean> {
  const row = await tx.customerServiceAiTask.findFirst({
    where: { channel, conversationId, status: { in: ['pending', 'leased'] } },
    select: { id: true },
  })
  return Boolean(row)
}
