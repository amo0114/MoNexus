import client from 'prom-client'
import { registry } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'

const MAX_ATTEMPTS = 3
const COLLECT_TTL_MS = 15_000

let collectedAt = 0
let pending: Promise<void> | undefined

/**
 * Refreshes DB-backed registration mail queue gauges on `/api/metrics` scrapes
 * (15s TTL, singleflight) so API-only replicas (`PROCESS_ROLE=api`) still report
 * accurate backlog and oldest-due age even when worker replicas are stalled or absent.
 */
export async function refreshRegistrationMailMetrics(force = false): Promise<void> {
  if (pending) return pending
  if (!force && Date.now() - collectedAt < COLLECT_TTL_MS) return

  pending = (async () => {
    const now = new Date()
    const [dueRows, registrationEnabled] = await Promise.all([
      prisma.pendingRegistration.aggregate({
        where: {
          consumedAt: null,
          expiresAt: { gt: now },
          deliveryAttempts: { lt: MAX_ATTEMPTS },
          OR: [
            { deliveryStatus: 'pending', nextAttemptAt: { lte: now } },
            { deliveryStatus: 'leased', leaseUntil: { lte: now } },
          ],
        },
        _count: { id: true },
        _min: { createdAt: true, nextAttemptAt: true },
      }),
      getSystemConfigValue('registrationEnabled'),
    ])

    const count = dueRows._count.id
    const oldestDue = dueRows._min.nextAttemptAt ?? dueRows._min.createdAt
    const oldestAgeSeconds = count > 0 && oldestDue
      ? Math.max(0, (now.getTime() - oldestDue.getTime()) / 1_000)
      : 0

    registrationMailBacklog.set(count)
    registrationMailOldestDueAgeSeconds.set(oldestAgeSeconds)
    registrationMailWorkerExpected.set(registrationEnabled === 1 ? 1 : 0)
    collectedAt = now.getTime()
  })()
    .catch(() => {
      // Non-fatal metric scrape guard; keep previous gauge values.
    })
    .finally(() => {
      pending = undefined
    })

  return pending
}

export const registrationMailBacklog = new client.Gauge({
  name: 'monexus_registration_mail_backlog',
  help: 'Current count of due pending or reclaimable registration mail jobs from shared PostgreSQL',
  registers: [registry],
  async collect() {
    await refreshRegistrationMailMetrics()
  },
})

export const registrationMailOldestDueAgeSeconds = new client.Gauge({
  name: 'monexus_registration_mail_oldest_due_age_seconds',
  help: 'Age in seconds of the oldest due or reclaimable registration mail job (0 when none)',
  registers: [registry],
  async collect() {
    await refreshRegistrationMailMetrics()
  },
})

export const registrationMailWorkerExpected = new client.Gauge({
  name: 'monexus_registration_mail_worker_expected',
  help: '1 when public registration is enabled and a registration mail worker heartbeat is expected, else 0',
  registers: [registry],
  async collect() {
    await refreshRegistrationMailMetrics()
  },
})

export const registrationMailWorkerHeartbeatTimestamp = new client.Gauge({
  name: 'monexus_registration_mail_worker_heartbeat_timestamp_seconds',
  help: 'Unix timestamp (seconds) of the latest registration mail worker poll or claim tick in this worker process',
  registers: [registry],
})

export function recordRegistrationMailWorkerHeartbeat(nowMs: number = Date.now()): void {
  registrationMailWorkerHeartbeatTimestamp.set(nowMs / 1_000)
}
