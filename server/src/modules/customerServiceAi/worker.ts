// add-paid-customer-service-v1 (M3b / P1-03 / Astra Decision #1):
// Paid Customer Service AI background worker built on `lib/pgRowLeaseWorker.ts`.
//
// Red lines:
// - Runs ONLY when `config.processRole === 'worker'` (Astra Decision #1).
// - Honors `AI_OUTBOUND_HARD_DISABLED` (claims zero tasks when hard-disabled).
// - `claimNext()` holds ONLY Slot 8 (`FOR UPDATE SKIP LOCKED`) in a short tx and commits
//   BEFORE any pre-checks or outbound HTTP calls (`P1-03`).
// - Strictly distinguishes first `pending` claim (`scheduledRunAt <= now`) vs Branch 3
//   expired `leased` reclaim (`leaseUntil <= now`), BOTH requiring `aiGenerationId IS NULL`
//   AND `attemptCount < maxAttempts` (never touches Branch 4 `aiGenerationId IS NOT NULL`,
//   Branch 5 `attemptCount >= maxAttempts`, or terminal rows!).

import { randomUUID } from 'node:crypto'
import { config } from '../../config/index.js'
import { isAiOutboundHardDisabled } from '../../lib/ai/runtimeConfig.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import {
  csAiQueueWaitSeconds,
  csAiWorkerHeartbeatTimestampSeconds,
  csAiWorkerInflight,
} from '../../lib/metrics.js'
import { createPgRowLeaseWorker } from '../../lib/pgRowLeaseWorker.js'
import { prisma } from '../../lib/prisma.js'
import { defaultLinearCsPipelineOrchestrator, type LinearCsPipelineOutput } from './linearCsPipeline.js'

export const CS_AI_TASK_LEASE_MS = 90_000
const CS_AI_WORKER_CONCURRENCY = 2
const CS_AI_WORKER_POLL_MS = 1_000
const CS_AI_WORKER_SHUTDOWN_DRAIN_MS = 10_000

export interface ClaimedCsAiTask {
  taskId: number
  channel: 'pre_sales' | 'after_sales'
  leaseToken: string
  attemptCount: number
  reclaimedFromExpiredLease: boolean
}

/**
 * Short-transaction Slot 8 row claim (`FOR UPDATE SKIP LOCKED`, committed before returning).
 * - Branch 0 (first pending): `status='pending' AND scheduledRunAt <= dbNow AND aiGenerationId IS NULL AND attemptCount < maxAttempts`
 * - Branch 3 (expired lease reclaim): `status='leased' AND leaseUntil <= dbNow AND aiGenerationId IS NULL AND attemptCount < maxAttempts`
 * - NEVER touches `aiGenerationId IS NOT NULL` (Branch 4), `attemptCount >= maxAttempts` (Branch 5),
 *   or terminal rows (`published`/`handoff`/`superseded`/`discarded_stale`/`failed_terminal`).
 */
export async function claimNextCsAiTask(options: {
  signal?: AbortSignal
  nowOverride?: Date
  leaseDurationMs?: number
} = {}): Promise<ClaimedCsAiTask | null> {
  if (isAiOutboundHardDisabled() || options.signal?.aborted) {
    return null
  }

  const leaseDurationMs = Math.max(1_000, options.leaseDurationMs ?? CS_AI_TASK_LEASE_MS)
  const freshLeaseToken = randomUUID()

  return prisma.$transaction(async (tx) => {
    const dbNow = options.nowOverride ?? (await readDbClockTimestamp(tx))
    const rows = await tx.$queryRaw<
      Array<{
        id: number
        channel: string
        status: string
        scheduledRunAt: Date
        attemptCount: number
      }>
    >`
      SELECT "id", "channel", "status", "scheduledRunAt", "attemptCount"
      FROM "CustomerServiceAiTask"
      WHERE (
        "status" = 'pending'
        AND "scheduledRunAt" <= ${dbNow}
        AND "aiGenerationId" IS NULL
        AND "attemptCount" < "maxAttempts"
      ) OR (
        "status" = 'leased'
        AND "leaseUntil" <= ${dbNow}
        AND "aiGenerationId" IS NULL
        AND "attemptCount" < "maxAttempts"
      )
      ORDER BY "scheduledRunAt" ASC, "id" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `
    const row = rows[0]
    if (!row) return null

    const nextAttemptCount = row.attemptCount + 1
    const leaseUntil = new Date(dbNow.getTime() + leaseDurationMs)

    await tx.customerServiceAiTask.update({
      where: { id: row.id },
      data: {
        status: 'leased',
        leaseToken: freshLeaseToken,
        leaseUntil,
        attemptCount: nextAttemptCount,
        updatedAt: dbNow,
      },
    })

    const channel = row.channel === 'after_sales' ? 'after_sales' : 'pre_sales'
    const waitSec = Math.max(0, (dbNow.getTime() - row.scheduledRunAt.getTime()) / 1000)
    csAiQueueWaitSeconds.observe({ channel }, waitSec)

    return {
      taskId: row.id,
      channel,
      leaseToken: freshLeaseToken,
      attemptCount: nextAttemptCount,
      reclaimedFromExpiredLease: row.status === 'leased',
    }
  })
}

/**
 * Deterministic single claim + execute step (useful in integration tests).
 */
export async function runCsAiWorkerOnce(options: {
  signal?: AbortSignal
  nowOverride?: Date
  leaseDurationMs?: number
} = {}): Promise<LinearCsPipelineOutput | null> {
  const claimed = await claimNextCsAiTask(options)
  if (!claimed) return null
  return defaultLinearCsPipelineOrchestrator.execute(
    {
      taskId: claimed.taskId,
      leaseToken: claimed.leaseToken,
      nowOverride: options.nowOverride,
    },
    options.signal,
  )
}

const csAiWorker = createPgRowLeaseWorker<ClaimedCsAiTask>({
  name: 'customer-service-ai-worker',
  pollIntervalMs: CS_AI_WORKER_POLL_MS,
  jitterRatio: 0.2,
  concurrency: CS_AI_WORKER_CONCURRENCY,
  shutdownDrainMs: CS_AI_WORKER_SHUTDOWN_DRAIN_MS,
  claimNext: async (signal) => {
    const claimed = await claimNextCsAiTask({ signal })
    if (!isAiOutboundHardDisabled() && !signal.aborted) {
      csAiWorkerHeartbeatTimestampSeconds.set(Math.floor(Date.now() / 1000))
    }
    return claimed
  },
  process: async (item, signal) => {
    await defaultLinearCsPipelineOrchestrator.execute(
      {
        taskId: item.taskId,
        leaseToken: item.leaseToken,
      },
      signal,
    )
  },
  onInflightChange: (inflight) => {
    csAiWorkerInflight.set(inflight)
  },
})

/** Start the CS AI worker strictly under `PROCESS_ROLE=worker` (Astra Decision #1). */
export function startCsAiWorker(): void {
  if (config.processRole !== 'worker') return
  if (!isAiOutboundHardDisabled()) {
    csAiWorkerHeartbeatTimestampSeconds.set(Math.floor(Date.now() / 1000))
  }
  csAiWorker.start()
}

export function stopCsAiWorker(): Promise<void> {
  return csAiWorker.stop()
}

export function wakeCsAiWorker(): void {
  csAiWorker.wake()
}
