import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { acquireCronLeaseWithHeartbeat, type CronLeaseHandle } from '../../lib/cronLease.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { accountStatus } from '../accountGovernance/status.js'
import { callMediaCore } from './coreClient.js'
import {
  computeEntitlementsFromGrants,
  forceReconcileMediaPassInTx,
  recalculateAndEnqueuePolicyInTx,
} from './ledger.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'

const SCAN_INTERVAL_MS = 60_000
const BATCH_LIMIT = 50
const MAX_BATCHES_PER_SWEEP = 20

let timer: NodeJS.Timeout | null = null
let running = false

/**
 * Authoritative lifecycle sweep (SQL-filtered, cursor-paginated so >50 rows never starve):
 * 1. T - 72h: transition active -> expiring_soon & enqueue one-time TG reminder
 * 2. T:       transition active/expiring_soon -> grace_expired & enqueue Emby disable policy_sync
 * 3. Quota:   recalculate when an independent 30d quota pack expires while pass stays active
 * 4. T + 14d: transition grace_expired -> pending_purge & enqueue admin TG review card (NEVER auto-deletes!)
 * 5. Drift:   detect governance ban/unban policy drift and alert on failed outbox items
 */
export async function runMediaLifecycleSweep(now = new Date()): Promise<{
  reminders: number
  expired: number
  quotaDowngraded: number
  pendingPurge: number
  governanceReconciled: number
  failedOutboxCount: number
}> {
  const stats = {
    reminders: 0,
    expired: 0,
    quotaDowngraded: 0,
    pendingPurge: 0,
    governanceReconciled: 0,
    failedOutboxCount: 0,
  }
  if (!config.mediaPass.enabled) return stats

  const reminderCutoff = new Date(now.getTime() + config.mediaPass.reminderHours * 60 * 60 * 1000)
  let enqueuedAny = false

  // 1. Pre-expiry 72h reminder candidates (SQL pushes down lastReminderExpiresAt <> expiresAt AND excludes banned users!)
  let remCursorExp: Date | null = null
  let remCursorId = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch += 1) {
    const reminderCandidates: Array<{ id: number; userId: number; expiresAt: Date }> = remCursorExp
      ? await prisma.$queryRaw<Array<{ id: number; userId: number; expiresAt: Date }>>`
          SELECT mp."id", mp."userId", mp."expiresAt"
          FROM "MediaPass" mp
          JOIN "User" u ON u."id" = mp."userId"
          WHERE mp."lifecycleState" IN ('active', 'expiring_soon')
            AND mp."expiresAt" > ${now}
            AND mp."expiresAt" <= ${reminderCutoff}
            AND (mp."lastReminderExpiresAt" IS NULL OR mp."lastReminderExpiresAt" <> mp."expiresAt")
            AND NOT EXISTS (
              SELECT 1 FROM "AccountBan" b
              WHERE b."userId" = mp."userId"
                AND b."releasedAt" IS NULL
                AND (b."expiresAt" IS NULL OR b."expiresAt" > ${now})
            )
            AND (
              u."status" IN ('active', '正常')
              OR (
                u."status" IN ('banned', '已封禁')
                AND EXISTS (SELECT 1 FROM "AccountBan" b2 WHERE b2."userId" = mp."userId")
              )
            )
            AND (mp."expiresAt" > ${remCursorExp} OR (mp."expiresAt" = ${remCursorExp} AND mp."id" > ${remCursorId}))
          ORDER BY mp."expiresAt" ASC, mp."id" ASC
          LIMIT ${BATCH_LIMIT}
        `
      : await prisma.$queryRaw<Array<{ id: number; userId: number; expiresAt: Date }>>`
          SELECT mp."id", mp."userId", mp."expiresAt"
          FROM "MediaPass" mp
          JOIN "User" u ON u."id" = mp."userId"
          WHERE mp."lifecycleState" IN ('active', 'expiring_soon')
            AND mp."expiresAt" > ${now}
            AND mp."expiresAt" <= ${reminderCutoff}
            AND (mp."lastReminderExpiresAt" IS NULL OR mp."lastReminderExpiresAt" <> mp."expiresAt")
            AND NOT EXISTS (
              SELECT 1 FROM "AccountBan" b
              WHERE b."userId" = mp."userId"
                AND b."releasedAt" IS NULL
                AND (b."expiresAt" IS NULL OR b."expiresAt" > ${now})
            )
            AND (
              u."status" IN ('active', '正常')
              OR (
                u."status" IN ('banned', '已封禁')
                AND EXISTS (SELECT 1 FROM "AccountBan" b2 WHERE b2."userId" = mp."userId")
              )
            )
          ORDER BY mp."expiresAt" ASC, mp."id" ASC
          LIMIT ${BATCH_LIMIT}
        `
    if (reminderCandidates.length === 0) break

    for (const cand of reminderCandidates) {
      remCursorExp = cand.expiresAt
      remCursorId = cand.id
      const sent = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, cand.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${cand.id} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: cand.id } })
        if (!pass || !pass.expiresAt) return false
        if (pass.expiresAt.getTime() <= now.getTime() || pass.expiresAt.getTime() > reminderCutoff.getTime()) {
          return false
        }
        if (pass.lastReminderExpiresAt && pass.lastReminderExpiresAt.getTime() === pass.expiresAt.getTime()) {
          return false
        }
        const gov = await accountStatus(pass.userId, tx)
        if (gov === 'banned') return false

        const tgBinding = await tx.chatBinding.findUnique({
          where: { platform_userId: { platform: 'telegram', userId: pass.userId } },
          select: { platformId: true },
        })

        await tx.mediaPass.update({
          where: { id: pass.id },
          data: {
            lifecycleState: 'expiring_soon',
            lastReminderExpiresAt: pass.expiresAt,
          },
        })

        if (tgBinding) {
          await tx.mediaEntitlementOutbox.create({
            data: {
              eventId: randomUUID(),
              passId: pass.id,
              policyVersion: pass.policyVersion,
              eventType: 'expiry_reminder',
              payload: {
                serviceNamespace: pass.serviceNamespace,
                userId: pass.userId,
                telegramId: tgBinding.platformId,
                expiresAt: pass.expiresAt.toISOString(),
                effectiveQuotaBytes: pass.effectiveQuotaBytes.toString(),
                graceDays: config.mediaPass.graceDays,
              } as Prisma.InputJsonValue,
            },
          })
          return true
        }
        return false
      })
      if (sent) {
        stats.reminders += 1
        enqueuedAny = true
      }
    }
    if (reminderCandidates.length < BATCH_LIMIT) break
  }

  // 2. Exact expiry (active / expiring_soon -> grace_expired), cursor-paginated
  let expCursorTime: Date | null = null
  let expCursorId = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch += 1) {
    const expiredCandidates: Array<{ id: number; userId: number; expiresAt: Date | null }> = await prisma.mediaPass.findMany({
      where: {
        lifecycleState: { in: ['active', 'expiring_soon'] },
        expiresAt: { lte: now },
        ...(expCursorTime
          ? {
              OR: [
                { expiresAt: { gt: expCursorTime } },
                { expiresAt: expCursorTime, id: { gt: expCursorId } },
              ],
            }
          : {}),
      },
      select: { id: true, userId: true, expiresAt: true },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: BATCH_LIMIT,
    })
    if (expiredCandidates.length === 0) break

    for (const cand of expiredCandidates) {
      expCursorTime = cand.expiresAt
      expCursorId = cand.id
      const changed = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, cand.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${cand.id} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: cand.id } })
        if (!pass || !pass.expiresAt || pass.expiresAt.getTime() > now.getTime()) return false
        if (!['active', 'expiring_soon'].includes(pass.lifecycleState)) return false
        await recalculateAndEnqueuePolicyInTx(tx, pass, 'pass_expired', now)
        return true
      })
      if (changed) {
        stats.expired += 1
        enqueuedAny = true
      }
    }
    if (expiredCandidates.length < BATCH_LIMIT) break
  }

  // 3. Independent 30-day quota add-on pack expiry while pass remains active (indexed nextQuotaExpiryAt <= now)
  let quotaCursorTime: Date | null = null
  let quotaCursorId = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch += 1) {
    const quotaDropCandidates: Array<{ id: number; userId: number; nextQuotaExpiryAt: Date | null }> = await prisma.mediaPass.findMany({
      where: {
        lifecycleState: { in: ['active', 'expiring_soon'] },
        nextQuotaExpiryAt: { lte: now },
        ...(quotaCursorTime
          ? {
              OR: [
                { nextQuotaExpiryAt: { gt: quotaCursorTime } },
                { nextQuotaExpiryAt: quotaCursorTime, id: { gt: quotaCursorId } },
              ],
            }
          : {}),
      },
      select: { id: true, userId: true, nextQuotaExpiryAt: true },
      orderBy: [{ nextQuotaExpiryAt: 'asc' }, { id: 'asc' }],
      take: BATCH_LIMIT,
    })
    if (quotaDropCandidates.length === 0) break

    for (const cand of quotaDropCandidates) {
      quotaCursorTime = cand.nextQuotaExpiryAt
      quotaCursorId = cand.id
      const changed = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, cand.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${cand.id} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: cand.id } })
        if (!pass) return false
        const grants = await tx.mediaEntitlementGrant.findMany({ where: { passId: pass.id } })
        const computed = computeEntitlementsFromGrants(
          grants,
          pass.baseQuotaBytes,
          now,
          config.mediaPass.graceDays,
          config.mediaPass.reminderHours,
          pass.manualGraceUntil,
          pass.lifecycleState,
        )
        if (
          computed.effectiveQuotaBytes === pass.effectiveQuotaBytes &&
          (computed.nextQuotaExpiryAt?.getTime() ?? null) === (pass.nextQuotaExpiryAt?.getTime() ?? null)
        ) {
          return false
        }
        await recalculateAndEnqueuePolicyInTx(tx, pass, 'quota_pack_expired', now)
        return true
      })
      if (changed) {
        stats.quotaDowngraded += 1
        enqueuedAny = true
      }
    }
    if (quotaDropCandidates.length < BATCH_LIMIT) break
  }

  // 4. Grace period end (grace_expired -> pending_purge, AND catch already-pending_purge passes after long downtime!)
  let purgeCursorTime: Date | null = null
  let purgeCursorId = 0
  for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch += 1) {
    const purgeCandidates: Array<{ id: number; userId: number; graceUntil: Date }> = purgeCursorTime
      ? await prisma.$queryRaw<Array<{ id: number; userId: number; graceUntil: Date }>>`
          SELECT mp."id", mp."userId", mp."graceUntil"
          FROM "MediaPass" mp
          WHERE mp."lifecycleState" IN ('grace_expired', 'pending_purge')
            AND mp."provisioningState" <> 'awaiting_username'
            AND mp."graceUntil" IS NOT NULL
            AND mp."graceUntil" <= ${now}
            AND NOT EXISTS (
              SELECT 1 FROM "MediaEntitlementOutbox" o
              WHERE o."passId" = mp."id"
                AND o."eventType" = 'purge_pending'
                AND (o."payload"->>'graceUntil') = to_char(mp."graceUntil" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
            AND (mp."graceUntil" > ${purgeCursorTime} OR (mp."graceUntil" = ${purgeCursorTime} AND mp."id" > ${purgeCursorId}))
          ORDER BY mp."graceUntil" ASC, mp."id" ASC
          LIMIT ${BATCH_LIMIT}
        `
      : await prisma.$queryRaw<Array<{ id: number; userId: number; graceUntil: Date }>>`
          SELECT mp."id", mp."userId", mp."graceUntil"
          FROM "MediaPass" mp
          WHERE mp."lifecycleState" IN ('grace_expired', 'pending_purge')
            AND mp."provisioningState" <> 'awaiting_username'
            AND mp."graceUntil" IS NOT NULL
            AND mp."graceUntil" <= ${now}
            AND NOT EXISTS (
              SELECT 1 FROM "MediaEntitlementOutbox" o
              WHERE o."passId" = mp."id"
                AND o."eventType" = 'purge_pending'
                AND (o."payload"->>'graceUntil') = to_char(mp."graceUntil" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
          ORDER BY mp."graceUntil" ASC, mp."id" ASC
          LIMIT ${BATCH_LIMIT}
        `
    if (purgeCandidates.length === 0) break

    for (const cand of purgeCandidates) {
      purgeCursorTime = cand.graceUntil
      purgeCursorId = cand.id
      const changed = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, cand.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${cand.id} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: cand.id } })
        if (!pass || !['grace_expired', 'pending_purge'].includes(pass.lifecycleState)) return false
        if (!pass.graceUntil || pass.graceUntil.getTime() > now.getTime()) return false

        let updated = pass
        if (pass.lifecycleState === 'grace_expired') {
          const rec = await recalculateAndEnqueuePolicyInTx(tx, pass, 'grace_ended_pending_purge', now)
          updated = rec.pass
        }
        if (updated.lifecycleState !== 'pending_purge' || !updated.graceUntil) return false

        const graceIso = updated.graceUntil.toISOString()
        const existingNotifs = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT "id" FROM "MediaEntitlementOutbox"
          WHERE "passId" = ${updated.id}
            AND "eventType" = 'purge_pending'
            AND ("payload"->>'graceUntil') = ${graceIso}
          LIMIT 1
        `
        if (existingNotifs.length > 0) return false

        const openOrders = await tx.order.count({
          where: {
            userId: updated.userId,
            status: { in: ['pending', 'processing'] },
            externalFulfillmentProvider: 'media_pass',
          },
        })
        await tx.mediaEntitlementOutbox.create({
          data: {
            eventId: randomUUID(),
            passId: updated.id,
            policyVersion: updated.policyVersion,
            eventType: 'purge_pending',
            payload: {
              serviceNamespace: updated.serviceNamespace,
              userId: updated.userId,
              policyVersion: updated.policyVersion,
              purgeGeneration: updated.purgeGeneration,
              expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
              graceUntil: graceIso,
              openOrders,
            } as Prisma.InputJsonValue,
          },
        })
        return true
      })
      if (changed) {
        stats.pendingPurge += 1
        enqueuedAny = true
      }
    }
    if (purgeCandidates.length < BATCH_LIMIT) break
  }

  // 5. Governance ban/unban drift reconciliation (exact SQL match to accountStatus())
  const driftRows = await prisma.$queryRaw<Array<{ id: number; userId: number }>>`
    WITH eval AS (
      SELECT
        mp."id",
        mp."userId",
        (
          EXISTS (
            SELECT 1 FROM "AccountBan" b
            WHERE b."userId" = mp."userId"
              AND b."releasedAt" IS NULL
              AND (b."expiresAt" IS NULL OR b."expiresAt" > ${now})
          )
          OR (
            u."status" NOT IN ('active', '正常')
            AND NOT (
              u."status" IN ('banned', '已封禁')
              AND EXISTS (SELECT 1 FROM "AccountBan" b2 WHERE b2."userId" = mp."userId")
            )
          )
        ) AS is_banned,
        COALESCE((latest."payload"->>'accountBanned')::boolean, FALSE) AS synced_banned
      FROM "MediaPass" mp
      JOIN "User" u ON u."id" = mp."userId"
      LEFT JOIN LATERAL (
        SELECT o."payload"
        FROM "MediaEntitlementOutbox" o
        WHERE o."passId" = mp."id" AND o."eventType" IN ('policy_sync', 'provision_and_sync')
        ORDER BY o."policyVersion" DESC, o."id" DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE mp."policyVersion" > 0
        AND mp."provisioningState" <> 'awaiting_username'
    )
    SELECT "id", "userId"
    FROM eval
    WHERE is_banned <> synced_banned
    ORDER BY "id" ASC
    LIMIT ${BATCH_LIMIT}
  `
  for (const cand of driftRows) {
    const reconciled = await prisma.$transaction(tx =>
      forceReconcileMediaPassInTx(tx, cand.userId, 'governance_drift_reconcile', now),
    )
    if (reconciled) {
      stats.governanceReconciled += 1
      enqueuedAny = true
    }
  }

  // 6. Alert if any outbox rows are permanently failed so revocations are never silently stranded
  stats.failedOutboxCount = await prisma.mediaEntitlementOutbox.count({
    where: { status: 'failed' },
  })
  if (stats.failedOutboxCount > 0) {
    logger.error(
      { failedOutboxCount: stats.failedOutboxCount },
      'media entitlement outbox has permanently failed items requiring reconciliation or redrive',
    )
  }

  if (enqueuedAny) notifyMediaEntitlementWorkers()
  return stats
}

/**
 * Operator reconciliation helper:
 * - Optionally redrives permanently `failed` outbox items
 * - Optionally queries `media-core` for remote `appliedPolicyVersion` to align
 *   version monotonic counters after a PostgreSQL backup restore (M7)
 * - Enqueues authoritative `policy_sync` updates and wakes workers immediately
 */
export async function reconcileMediaPasses(options: {
  userId?: number
  redriveFailedOutbox?: boolean
  syncRemoteVersions?: boolean
  now?: Date
}): Promise<{ reconciledUsers: number; redrivenOutbox: number }> {
  const now = options.now ?? new Date()
  let redrivenOutbox = 0
  let reconciledUsers = 0

  if (options.redriveFailedOutbox) {
    const where: Prisma.MediaEntitlementOutboxWhereInput = { status: 'failed' }
    if (options.userId) {
      where.pass = { userId: options.userId }
    }
    const failedRows = await prisma.mediaEntitlementOutbox.findMany({
      where,
      select: { id: true, passId: true, eventType: true, payload: true },
    })
    if (config.mediaPass.enabled) {
      for (const row of failedRows) {
        if (row.eventType !== 'provision_and_sync') continue
        const p = (row.payload ?? {}) as Record<string, unknown>
        const opKey = typeof p.operationKey === 'string' ? p.operationKey.trim() : ''
        if (!opKey) continue
        try {
          await callMediaCore('/internal/fulfillment/recover', { operationKey: opKey })
        } catch (err) {
          logger.warn({ err, outboxId: row.id, opKey }, 'media-core manual operation recovery call failed')
        }
      }
    }
    const failedPassIds = Array.from(new Set(failedRows.map(r => r.passId)))
    const res = await prisma.$transaction(async tx => {
      if (failedPassIds.length > 0) {
        await tx.mediaPass.updateMany({
          where: { id: { in: failedPassIds }, provisioningState: 'needs_manual' },
          data: {
            provisioningState: 'retrying',
            provisioningErrorCode: null,
            adminAlertedAt: null,
          },
        })
      }
      return tx.mediaEntitlementOutbox.updateMany({
        where,
        data: {
          status: 'pending',
          attempts: 0,
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt: now,
          lastError: null,
        },
      })
    })
    redrivenOutbox = res.count
  }

  let cursorId = 0
  while (true) {
    const targetPasses = options.userId
      ? cursorId === 0
        ? await prisma.mediaPass.findMany({
            where: { userId: options.userId },
            select: { id: true, userId: true, serviceNamespace: true },
          })
        : []
      : await prisma.mediaPass.findMany({
          where: { id: { gt: cursorId } },
          select: { id: true, userId: true, serviceNamespace: true },
          orderBy: { id: 'asc' },
          take: 200,
        })
    if (targetPasses.length === 0) break

    for (const p of targetPasses) {
      cursorId = p.id
      let versionFloor: number | undefined
      if (options.syncRemoteVersions && config.mediaPass.enabled) {
        try {
          const remote = await callMediaCore<{
            provisioned?: boolean
            appliedPolicyVersion?: number
            desiredPolicyVersion?: number
          }>('/internal/principal/status', {
            serviceNamespace: p.serviceNamespace,
            userId: p.userId,
          })
          if (remote.provisioned) {
            const remoteMax = Math.max(
              Number(remote.appliedPolicyVersion ?? 0),
              Number(remote.desiredPolicyVersion ?? 0),
            )
            if (Number.isSafeInteger(remoteMax) && remoteMax > 0) {
              versionFloor = remoteMax
            }
          }
        } catch (err) {
          logger.warn({ err, userId: p.userId }, 'reconcile failed to fetch remote media-core policyVersion')
        }
      }

      const updated = await prisma.$transaction(tx =>
        forceReconcileMediaPassInTx(tx, p.userId, 'admin_reconcile', now, versionFloor),
      )
      if (updated) reconciledUsers += 1
    }
    if (options.userId || targetPasses.length < 200) break
  }

  if (reconciledUsers > 0 || redrivenOutbox > 0) {
    notifyMediaEntitlementWorkers()
  }
  return { reconciledUsers, redrivenOutbox }
}

async function tick() {
  if (running) return
  running = true
  let lease: CronLeaseHandle | null = null
  try {
    lease = await acquireCronLeaseWithHeartbeat('mediaEntitlementLifecycle', SCAN_INTERVAL_MS)
    if (!lease) return
    await runMediaLifecycleSweep(new Date())
  } catch (err) {
    lease?.markFailed()
    logger.error({ err }, 'media entitlement lifecycle sweep failed')
  } finally {
    lease?.release()
    running = false
  }
}

export function startMediaLifecycleCron(): void {
  if (timer || config.nodeEnv === 'test' || config.processRole === 'api') return
  void tick()
  timer = setInterval(() => {
    void tick()
  }, SCAN_INTERVAL_MS)
  timer.unref?.()
  logger.info({ intervalMs: SCAN_INTERVAL_MS }, 'media entitlement lifecycle cron started')
}

export function stopMediaLifecycleCron(): void {
  if (!timer) return
  clearInterval(timer)
  timer = null
  logger.info('media entitlement lifecycle cron stopped')
}
