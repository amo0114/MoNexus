import type { Prisma } from '@prisma/client'
import { csAiTasksTotal } from '../../lib/metrics.js'

export type CsTaskChannel = 'pre_sales' | 'after_sales'
export type CsReceptionStatusForSchedule = 'unclaimed' | 'ai_replied'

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
  maxAttempts?: number
  now: Date
}

type TaskTx = Prisma.TransactionClient

/**
 * Exact schedule formula from design.md §3.2:
 * - First buyer message (`!isFollowUp`, `unclaimed`): `now + max(graceDelaySec, debounceSec)`
 * - Follow-up in `unclaimed`: `max(oldScheduledRunAt, now + debounceSec)`
 * - Follow-up in `ai_replied`: `now + debounceSec`
 */
export function computeScheduledRunAt(input: {
  receptionStatus: CsReceptionStatusForSchedule
  isFollowUp: boolean
  graceDelaySec: number
  debounceSec: number
  previousScheduledRunAt?: Date | null
  now: Date
}): Date {
  const debounceMs = Math.max(0, input.debounceSec) * 1000
  const graceMs = Math.max(0, input.graceDelaySec) * 1000
  const nowMs = input.now.getTime()

  if (!input.isFollowUp && input.receptionStatus === 'unclaimed') {
    return new Date(nowMs + Math.max(graceMs, debounceMs))
  }
  if (input.receptionStatus === 'unclaimed' && input.previousScheduledRunAt) {
    return new Date(Math.max(input.previousScheduledRunAt.getTime(), nowMs + debounceMs))
  }
  return new Date(nowMs + debounceMs)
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
  const scheduledRunAt = computeScheduledRunAt({
    receptionStatus: input.receptionStatus,
    isFollowUp: input.isFollowUp,
    graceDelaySec: input.graceDelaySec,
    debounceSec: input.debounceSec,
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
