// add-paid-customer-service-v1 (M3b / P2-R2-03):
// Pure-infrastructure CS AI queue backlog & worker-expected metrics collector.
//
// Red lines:
// - ZERO imports from `server/src/modules/*`.
// - Shared by BOTH `reaperCron.ts` (`PROCESS_ROLE !== 'api'`) AND `/api/metrics` on API replicas
//   (with a bounded 10s TTL singleflight cache) so Prometheus ALWAYS receives fresh live queue
//   backlog, oldest due age, and `monexus_cs_ai_worker_expected` even when ALL `PROCESS_ROLE=worker`
//   replicas are absent or crashed!

import { aiCustomerServiceEnabled, getAiRuntimeConfig, isAiOutboundHardDisabled } from './ai/runtimeConfig.js'
import { readDbClockTimestamp } from './csLocks.js'
import {
  csAiQueueBacklog,
  csAiQueueOldestDueAgeSeconds,
  csAiQueueSnapshotTimestampSeconds,
  csAiWorkerExpected,
} from './metrics.js'
import { prisma } from './prisma.js'

const SCRAPE_CACHE_TTL_MS = 10_000
let lastScrapeRefreshAtMs = 0
let inflightRefresh: Promise<void> | null = null

/**
 * Uncached DB snapshot refresh used by `reaperCron.ts` and scrape refresh.
 * Updates:
 * - `monexus_cs_ai_queue_backlog{channel, state="pending_due"|"leased_expired"}`
 * - `monexus_cs_ai_queue_oldest_due_age_seconds{channel}`
 * - `monexus_cs_ai_worker_expected` (1 when CS AI enabled & not hard-disabled, else 0)
 * - `monexus_cs_ai_queue_snapshot_timestamp_seconds` (freshness marker for multi-replica PromQL)
 */
export async function refreshCsAiQueueMetricsSnapshot(dbNowOverride?: Date): Promise<void> {
  const dbNow = dbNowOverride ?? (await readDbClockTimestamp(prisma))
  const [pendingRows, expiredLeasedRows, runtime] = await Promise.all([
    prisma.$queryRaw<Array<{ channel: string; count: number; oldestScheduledAt: Date | null }>>`
      SELECT "channel", COUNT(*)::int AS "count", MIN("scheduledRunAt") AS "oldestScheduledAt"
      FROM "CustomerServiceAiTask"
      WHERE "status" = 'pending'
        AND "scheduledRunAt" <= ${dbNow}
      GROUP BY "channel"
    `,
    prisma.$queryRaw<Array<{ channel: string; count: number }>>`
      SELECT "channel", COUNT(*)::int AS "count"
      FROM "CustomerServiceAiTask"
      WHERE "status" = 'leased'
        AND "leaseUntil" <= ${dbNow}
      GROUP BY "channel"
    `,
    getAiRuntimeConfig(),
  ])

  const pendingByChannel = new Map(pendingRows.map((r) => [r.channel, r]))
  const leasedByChannel = new Map(expiredLeasedRows.map((r) => [r.channel, Number(r.count)]))

  for (const ch of ['pre_sales', 'after_sales'] as const) {
    const p = pendingByChannel.get(ch)
    csAiQueueBacklog.set({ channel: ch, state: 'pending_due' }, p ? Number(p.count) : 0)
    csAiQueueBacklog.set({ channel: ch, state: 'leased_expired' }, leasedByChannel.get(ch) ?? 0)
    const oldestAgeSec = p?.oldestScheduledAt
      ? Math.max(0, (dbNow.getTime() - p.oldestScheduledAt.getTime()) / 1000)
      : 0
    csAiQueueOldestDueAgeSeconds.set({ channel: ch }, oldestAgeSec)
  }

  const workerExpected = !isAiOutboundHardDisabled() && aiCustomerServiceEnabled(runtime)
  csAiWorkerExpected.set(workerExpected ? 1 : 0)
  csAiQueueSnapshotTimestampSeconds.set(Math.floor(Date.now() / 1000))
  lastScrapeRefreshAtMs = Date.now()
}

/**
 * Bounded 10-second singleflight scrape refresh invoked from `/api/metrics`.
 * Non-fatal on DB errors so Prometheus scrape never fails during transient DB blips.
 */
export async function refreshCsAiQueueMetricsForScrape(): Promise<void> {
  if (Date.now() - lastScrapeRefreshAtMs < SCRAPE_CACHE_TTL_MS) return
  if (inflightRefresh) {
    await inflightRefresh
    return
  }
  inflightRefresh = refreshCsAiQueueMetricsSnapshot()
    .catch(() => {
      // Never break /api/metrics scrape on transient DB failure; snapshot timestamp stays stale.
    })
    .finally(() => {
      inflightRefresh = null
    })
  await inflightRefresh
}
