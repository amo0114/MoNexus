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
/** Independent bounded wait ceiling for `/api/metrics` scrape (well below Prometheus scrape timeout). */
export const CS_AI_METRICS_SCRAPE_WAIT_TIMEOUT_MS = 1_500

let lastScrapeRefreshAtMs = 0
let inflightRefresh: Promise<void> | null = null

export interface CsAiQueueMetricsScrapeOptions {
  /** Bounded wait timeout in ms before returning previously cached gauges & stale snapshot timestamp. */
  waitTimeoutMs?: number
  /** Optional refresh function override for deterministic unit testing. */
  refreshFn?: () => Promise<void>
}

/** Reset scrape singleflight/TTL state strictly for isolated unit tests. */
export function resetCsAiQueueMetricsScrapeStateForTests(): void {
  lastScrapeRefreshAtMs = 0
  inflightRefresh = null
}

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
 * Bounded 10-second singleflight scrape refresh invoked from `/api/metrics` (`P2-R3-03`).
 * - Caps scrape wait at `waitTimeoutMs` (default `1500ms`) so a hung DB query NEVER stalls
 *   other Prometheus metrics; timed-out scrapes immediately serve previous cached gauges and
 *   preserve the stale snapshot timestamp.
 * - Preserves singleflight deduplication while an existing refresh is still pending (never
 *   spawns duplicate DB queries on subsequent scrapes).
 * - Non-fatal on DB errors so Prometheus scrape never fails during transient DB blips.
 */
export async function refreshCsAiQueueMetricsForScrape(
  options?: CsAiQueueMetricsScrapeOptions,
): Promise<void> {
  if (Date.now() - lastScrapeRefreshAtMs < SCRAPE_CACHE_TTL_MS) return

  if (!inflightRefresh) {
    const runRefresh = options?.refreshFn ?? refreshCsAiQueueMetricsSnapshot
    const pending = Promise.resolve()
      .then(() => runRefresh())
      .catch(() => {
        // Never break /api/metrics scrape on transient DB failure; snapshot timestamp stays stale.
      })
      .finally(() => {
        if (inflightRefresh === pending) {
          inflightRefresh = null
        }
      })
    inflightRefresh = pending
  }

  const target = inflightRefresh
  const waitTimeoutMs = Math.max(1, options?.waitTimeoutMs ?? CS_AI_METRICS_SCRAPE_WAIT_TIMEOUT_MS)
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      target,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitTimeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}
