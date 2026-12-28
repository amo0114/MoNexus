import { randomUUID } from 'node:crypto'
import { config } from '../../config/index.js'
import { logger } from '../../lib/logger.js'
import { getMailer } from '../../lib/mailer/index.js'
import { getMailRuntimeConfig } from '../../lib/mailer/runtimeConfig.js'
import { renderMail } from '../../lib/mailer/templates/index.js'
import { SMTP_TOTAL_DEADLINE_MS } from '../../lib/mailer/types.js'
import {
  registrationMailBacklog,
  registrationMailJobsTotal,
  registrationMailWorkerInflight,
} from '../../lib/metrics.js'
import { createPgRowLeaseWorker } from '../../lib/pgRowLeaseWorker.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { recordAbuseEvent } from './abuseEvents.js'
import { generateAuthToken, hashAuthToken } from './credentialPrimitives.js'
import {
  evaluateRegistrationMailReady,
  lockRegistrationEmail,
  REGISTRATION_MAIL_NOTIFY_CHANNEL,
} from './registrationLock.js'

/**
 * Lease duration strictly exceeds `SMTP_TOTAL_DEADLINE_MS` (30s) so an
 * in-flight SMTP socket is forcefully destroyed before another worker can
 * reclaim the same PendingRegistration row.
 */
export const REGISTRATION_MAIL_LEASE_MS = 45_000
export const REGISTRATION_MAIL_MAX_ATTEMPTS = 3
const RETRY_BACKOFF_MS = [15_000, 60_000] as const

if (REGISTRATION_MAIL_LEASE_MS <= SMTP_TOTAL_DEADLINE_MS) {
  throw new Error('REGISTRATION_MAIL_LEASE_MS must exceed SMTP_TOTAL_DEADLINE_MS')
}

export type RegistrationMailFailureCategory =
  | 'EAUTH'
  | 'ETIMEDOUT'
  | 'ENOTFOUND'
  | 'DEADLINE'
  | 'MAILER_UNCONFIGURED'
  | 'UNKNOWN'

export interface ClaimedRegistrationMailJob {
  id: number
  email: string
  inviteCode: string | null
  deliveryAttempts: number
  leaseToken: string
  expiresAt: Date
  createdAt: Date
}

/**
 * Maps arbitrary transport errors into a bounded allow-list so raw provider
 * errors (which may contain recipient addresses, credentials, or URLs) never
 * enter structured logs or DB diagnostic columns.
 */
export function classifyRegistrationMailError(err: unknown): RegistrationMailFailureCategory {
  const code = (err as { code?: unknown } | null)?.code
  if (code === 'EAUTH' || code === 'ETIMEDOUT' || code === 'ENOTFOUND') {
    return code
  }
  const message = err instanceof Error ? err.message : ''
  if (message.includes('exceeded total deadline') || message.includes('timed out')) {
    return 'DEADLINE'
  }
  return 'UNKNOWN'
}

async function refreshRegistrationMailBacklog(now: Date = new Date()): Promise<void> {
  try {
    const count = await prisma.pendingRegistration.count({
      where: {
        consumedAt: null,
        expiresAt: { gt: now },
        deliveryAttempts: { lt: REGISTRATION_MAIL_MAX_ATTEMPTS },
        OR: [
          { deliveryStatus: 'pending', nextAttemptAt: { lte: now } },
          { deliveryStatus: 'leased', leaseUntil: { lte: now } },
        ],
      },
    })
    registrationMailBacklog.set(count)
  } catch {
    // Non-fatal metric update.
  }
}

/**
 * Claims at most one due PendingRegistration row using `FOR UPDATE SKIP LOCKED`
 * inside a short transaction that commits before any external SMTP I/O runs.
 * Also reaps expired rows and crashed final-attempt leases deterministically.
 */
export async function claimNextRegistrationMailJob(options: {
  nowOverride?: Date
  leaseDurationMs?: number
} = {}): Promise<ClaimedRegistrationMailJob | null> {
  const leaseDurationMs = Math.max(1_000, options.leaseDurationMs ?? REGISTRATION_MAIL_LEASE_MS)
  const freshLeaseToken = randomUUID()
  const now = options.nowOverride ?? new Date()

  const claimed = await prisma.$transaction(async tx => {
    const crashedFinal = await tx.pendingRegistration.updateMany({
      where: {
        deliveryStatus: 'leased',
        leaseUntil: { lte: now },
        deliveryAttempts: { gte: REGISTRATION_MAIL_MAX_ATTEMPTS },
      },
      data: {
        deliveryStatus: 'failed',
        active: false,
        leaseToken: null,
        leaseUntil: null,
        lastDeliveryError: 'LEASE_EXPIRED',
      },
    })
    if (crashedFinal.count > 0) {
      registrationMailJobsTotal.inc({ outcome: 'failed' }, crashedFinal.count)
    }

    const expiredPending = await tx.pendingRegistration.updateMany({
      where: {
        consumedAt: null,
        expiresAt: { lte: now },
        OR: [
          { deliveryStatus: 'pending' },
          { deliveryStatus: 'leased', leaseUntil: { lte: now } },
        ],
      },
      data: {
        deliveryStatus: 'suppressed',
        active: false,
        leaseToken: null,
        leaseUntil: null,
        lastDeliveryError: 'EXPIRED',
      },
    })
    if (expiredPending.count > 0) {
      registrationMailJobsTotal.inc({ outcome: 'suppressed' }, expiredPending.count)
    }

    const rows = await tx.$queryRaw<
      Array<{
        id: number
        email: string
        inviteCode: string | null
        deliveryAttempts: number
        expiresAt: Date
        createdAt: Date
      }>
    >`
      SELECT "id", "email", "inviteCode", "deliveryAttempts", "expiresAt", "createdAt"
      FROM "PendingRegistration"
      WHERE "consumedAt" IS NULL
        AND "expiresAt" > ${now}
        AND "deliveryAttempts" < ${REGISTRATION_MAIL_MAX_ATTEMPTS}
        AND (
          ("deliveryStatus" = 'pending' AND "nextAttemptAt" <= ${now})
          OR ("deliveryStatus" = 'leased' AND "leaseUntil" <= ${now})
        )
      ORDER BY "nextAttemptAt" ASC, "id" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `
    const row = rows[0]
    if (!row) return null

    const nextAttempts = row.deliveryAttempts + 1
    const leaseUntil = new Date(now.getTime() + leaseDurationMs)

    await tx.pendingRegistration.update({
      where: { id: row.id },
      data: {
        deliveryStatus: 'leased',
        deliveryAttempts: nextAttempts,
        leaseToken: freshLeaseToken,
        leaseUntil,
      },
    })

    return {
      id: row.id,
      email: row.email,
      inviteCode: row.inviteCode,
      deliveryAttempts: nextAttempts,
      leaseToken: freshLeaseToken,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }
  })

  await refreshRegistrationMailBacklog(now)
  return claimed
}

async function casSuppress(
  claimed: ClaimedRegistrationMailJob,
  reason: string,
): Promise<boolean> {
  const updated = await prisma.pendingRegistration.updateMany({
    where: {
      id: claimed.id,
      leaseToken: claimed.leaseToken,
      deliveryStatus: 'leased',
    },
    data: {
      deliveryStatus: 'suppressed',
      active: false,
      leaseToken: null,
      leaseUntil: null,
      lastDeliveryError: reason,
    },
  })
  if (updated.count === 1) {
    registrationMailJobsTotal.inc({ outcome: 'suppressed' })
    return true
  }
  return false
}

async function casRecordFailure(
  claimed: ClaimedRegistrationMailJob,
  failure: RegistrationMailFailureCategory,
  now: Date = new Date(),
): Promise<void> {
  const backoffIndex = Math.min(Math.max(0, claimed.deliveryAttempts - 1), RETRY_BACKOFF_MS.length - 1)
  const retryAt = new Date(now.getTime() + RETRY_BACKOFF_MS[backoffIndex]!)
  const canRetry = claimed.deliveryAttempts < REGISTRATION_MAIL_MAX_ATTEMPTS
    && retryAt.getTime() < claimed.expiresAt.getTime()

  const updated = await prisma.pendingRegistration.updateMany({
    where: {
      id: claimed.id,
      leaseToken: claimed.leaseToken,
      deliveryStatus: 'leased',
    },
    data: canRetry
      ? {
          deliveryStatus: 'pending',
          nextAttemptAt: retryAt,
          leaseToken: null,
          leaseUntil: null,
          lastDeliveryError: failure,
        }
      : {
          deliveryStatus: 'failed',
          active: false,
          leaseToken: null,
          leaseUntil: null,
          lastDeliveryError: failure,
        },
  })

  if (updated.count === 1) {
    registrationMailJobsTotal.inc({ outcome: canRetry ? 'retry' : 'failed' })
  }
  logger.warn(
    {
      jobId: claimed.id,
      attempt: claimed.deliveryAttempts,
      failure,
      willRetry: canRetry,
    },
    'registration mail delivery attempt failed',
  )
}

/**
 * Processes a claimed PendingRegistration row outside any DB lock.
 * Delivery semantics are explicitly at-least-once: if the process dies after
 * SMTP acceptance and before activation commit, the user can request a fresh
 * link; older delayed deliveries can never invalidate newer active links.
 *
 * All provider/SMTP errors are caught and classified here so raw error objects
 * never escape to `pgRowLeaseWorker`'s generic logger.
 */
export async function processRegistrationMailJob(
  claimed: ClaimedRegistrationMailJob,
  signal?: AbortSignal,
): Promise<void> {
  try {
    if (signal?.aborted) return

    const now = new Date()
    if (claimed.expiresAt.getTime() <= now.getTime()) {
      await casSuppress(claimed, 'EXPIRED')
      return
    }

    if ((await getSystemConfigValue('registrationEnabled')) !== 1) {
      await casSuppress(claimed, 'REGISTRATION_DISABLED')
      return
    }

    let runtime: Awaited<ReturnType<typeof getMailRuntimeConfig>>
    try {
      runtime = await getMailRuntimeConfig()
    } catch {
      await casRecordFailure(claimed, 'MAILER_UNCONFIGURED')
      return
    }

    if (!evaluateRegistrationMailReady(runtime, config.nodeEnv)) {
      await casRecordFailure(claimed, 'MAILER_UNCONFIGURED')
      return
    }

    const mailer = await getMailer(runtime)
    const existing = await prisma.user.findUnique({
      where: { email: claimed.email },
      select: { id: true, email: true },
    })

    if (existing) {
      // Optional abuse telemetry must never crash local/dev runs without ABUSE_HASH_KEY.
      if (config.abuseHashKey) {
        try {
          await recordAbuseEvent({
            type: 'registration_rejected',
            userId: existing.id,
            email: claimed.email,
            detail: { reason: 'email_already_registered' },
          })
        } catch {
          logger.warn({ jobId: claimed.id }, 'registration_rejected abuse event write failed')
        }
      }

      if (await isAccountBanned(existing.id)) {
        await casSuppress(claimed, 'ACCOUNT_BANNED')
        return
      }

      try {
        await mailer.send(
          renderMail('registration_existing_account_notice', {
            to: existing.email,
            loginUrl: `${config.appBaseUrl}/login`,
            forgotPasswordUrl: `${config.appBaseUrl}/forgot-password`,
          }),
        )
      } catch (err) {
        await casRecordFailure(claimed, classifyRegistrationMailError(err))
        return
      }

      const delivered = await prisma.pendingRegistration.updateMany({
        where: {
          id: claimed.id,
          leaseToken: claimed.leaseToken,
          deliveryStatus: 'leased',
        },
        data: {
          deliveryStatus: 'delivered',
          active: false,
          deliveredAt: new Date(),
          leaseToken: null,
          leaseUntil: null,
          lastDeliveryError: null,
        },
      })
      if (delivered.count === 1) {
        registrationMailJobsTotal.inc({ outcome: 'delivered' })
      }
      return
    }

    // Fast pre-check before SMTP: avoid sending an email that is already superseded.
    const newerBeforeSend = await prisma.pendingRegistration.findFirst({
      where: {
        email: claimed.email,
        id: { gt: claimed.id },
        OR: [{ active: true }, { consumedAt: { not: null } }],
      },
      select: { id: true },
    })
    if (newerBeforeSend) {
      await casSuppress(claimed, 'SUPERSEDED')
      return
    }

    const remainingMs = claimed.expiresAt.getTime() - Date.now()
    if (remainingMs <= 0) {
      await casSuppress(claimed, 'EXPIRED')
      return
    }
    const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60_000))

    // Mint raw token in worker memory only; retries generate a fresh token and
    // DB only ever stores the SHA-256 digest after delivery succeeds.
    const rawToken = generateAuthToken()
    const tokenHash = hashAuthToken(rawToken)
    const confirmUrl = `${config.appBaseUrl}/register/complete#token=${rawToken}`

    try {
      await mailer.send(
        renderMail('registration_confirm', {
          to: claimed.email,
          confirmUrl,
          expiresMinutes: remainingMinutes,
        }),
      )
    } catch (err) {
      await casRecordFailure(claimed, classifyRegistrationMailError(err))
      return
    }

    const activationOutcome = await prisma.$transaction(async tx => {
      await lockRegistrationEmail(tx, claimed.email)
      const commitNow = new Date()

      if ((await getSystemConfigValue('registrationEnabled', tx)) !== 1) {
        const res = await tx.pendingRegistration.updateMany({
          where: { id: claimed.id, leaseToken: claimed.leaseToken, deliveryStatus: 'leased' },
          data: {
            deliveryStatus: 'suppressed',
            active: false,
            leaseToken: null,
            leaseUntil: null,
            lastDeliveryError: 'REGISTRATION_DISABLED',
          },
        })
        return res.count === 1 ? ('suppressed' as const) : ('stale' as const)
      }

      const existingAfter = await tx.user.findUnique({
        where: { email: claimed.email },
        select: { id: true },
      })
      if (existingAfter) {
        const res = await tx.pendingRegistration.updateMany({
          where: { id: claimed.id, leaseToken: claimed.leaseToken, deliveryStatus: 'leased' },
          data: {
            deliveryStatus: 'suppressed',
            active: false,
            leaseToken: null,
            leaseUntil: null,
            lastDeliveryError: 'EMAIL_REGISTERED_CONCURRENTLY',
          },
        })
        return res.count === 1 ? ('suppressed' as const) : ('stale' as const)
      }

      // Monotonic newest-wins: a slower older request must never deactivate a
      // newer already-active or already-consumed candidate.
      const newerAfter = await tx.pendingRegistration.findFirst({
        where: {
          email: claimed.email,
          id: { gt: claimed.id },
          OR: [{ active: true }, { consumedAt: { not: null } }],
        },
        select: { id: true },
      })
      if (newerAfter) {
        const res = await tx.pendingRegistration.updateMany({
          where: { id: claimed.id, leaseToken: claimed.leaseToken, deliveryStatus: 'leased' },
          data: {
            deliveryStatus: 'suppressed',
            active: false,
            leaseToken: null,
            leaseUntil: null,
            lastDeliveryError: 'SUPERSEDED',
          },
        })
        return res.count === 1 ? ('suppressed' as const) : ('stale' as const)
      }

      // Activate THIS row first under strict leaseToken + unexpired + unconsumed CAS
      // so a stale worker that lost its lease can never deactivate another candidate.
      const activated = await tx.pendingRegistration.updateMany({
        where: {
          id: claimed.id,
          leaseToken: claimed.leaseToken,
          deliveryStatus: 'leased',
          consumedAt: null,
          expiresAt: { gt: commitNow },
        },
        data: {
          tokenHash,
          active: true,
          deliveryStatus: 'delivered',
          deliveredAt: commitNow,
          leaseToken: null,
          leaseUntil: null,
          lastDeliveryError: null,
        },
      })
      if (activated.count !== 1) {
        const expired = await tx.pendingRegistration.updateMany({
          where: {
            id: claimed.id,
            leaseToken: claimed.leaseToken,
            deliveryStatus: 'leased',
            expiresAt: { lte: commitNow },
          },
          data: {
            deliveryStatus: 'suppressed',
            active: false,
            leaseToken: null,
            leaseUntil: null,
            lastDeliveryError: 'EXPIRED',
          },
        })
        return expired.count === 1 ? ('suppressed' as const) : ('stale' as const)
      }

      await tx.pendingRegistration.updateMany({
        where: {
          email: claimed.email,
          id: { lt: claimed.id },
          active: true,
        },
        data: { active: false },
      })

      return 'delivered' as const
    })

    if (activationOutcome === 'delivered' || activationOutcome === 'suppressed') {
      registrationMailJobsTotal.inc({ outcome: activationOutcome })
    }
  } catch (err) {
    // Final safety net: classify and log bounded metadata only, never leak raw error upstream.
    const failure = classifyRegistrationMailError(err)
    logger.warn(
      { jobId: claimed.id, attempt: claimed.deliveryAttempts, failure },
      'unexpected error in registration mail worker',
    )
    try {
      await casRecordFailure(claimed, failure)
    } catch {
      // Lease expiry will recover the row if the database itself was temporarily unavailable.
    }
  } finally {
    await refreshRegistrationMailBacklog()
  }
}

const registrationMailWorker = createPgRowLeaseWorker<ClaimedRegistrationMailJob>({
  name: 'registration-mail',
  pollIntervalMs: 1_000,
  concurrency: 2,
  shutdownDrainMs: 10_000,
  listenChannel: REGISTRATION_MAIL_NOTIFY_CHANNEL,
  // Vitest never imports main.ts; real servers (including NODE_ENV=test E2E stacks)
  // invoke startRegistrationMailWorker() explicitly and need the worker active.
  skipInTest: false,
  claimNext: () => claimNextRegistrationMailJob(),
  process: (item, signal) => processRegistrationMailJob(item, signal),
  onInflightChange: count => registrationMailWorkerInflight.set(count),
})

export function startRegistrationMailWorker(): void {
  registrationMailWorker.start()
}

export function stopRegistrationMailWorker(): Promise<void> {
  return registrationMailWorker.stop()
}

export function wakeRegistrationMailWorker(): void {
  registrationMailWorker.wake()
}

export function runRegistrationMailWorkerOnce(signal?: AbortSignal): Promise<boolean> {
  return registrationMailWorker.runOnce(signal)
}

/**
 * Deterministic helper for integration tests: drains up to `maxJobs` due
 * PendingRegistration mail jobs sequentially without starting background timers.
 */
export async function drainRegistrationMailWorker(maxJobs = 20): Promise<number> {
  let processed = 0
  for (let i = 0; i < maxJobs; i += 1) {
    const ran = await registrationMailWorker.runOnce()
    if (!ran) break
    processed += 1
  }
  return processed
}
