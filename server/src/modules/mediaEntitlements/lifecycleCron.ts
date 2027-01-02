import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { acquireCronLeaseWithHeartbeat, type CronLeaseHandle } from '../../lib/cronLease.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { publishWorkerWakeup } from '../../lib/workerWakeup.js'
import { accountStatus } from '../accountGovernance/status.js'
import { processFulfillmentJob } from '../fulfillment/jobProvider.js'
import { callMediaCore } from './coreClient.js'
import {
  computeEntitlementsFromGrants,
  forceReconcileMediaPassInTx,
  recalculateAndEnqueuePolicyInTx,
} from './ledger.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'
import { MEDIA_PASS_PROVIDER_ID } from './skuPolicy.js'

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
  recoverPaidFulfillmentJobs?: boolean
  paidJobCursor?: number
  now?: Date
}): Promise<{
  reconciledUsers: number
  redrivenOutbox: number
  recoveredPaidJobs: number
  remainingPaidJobs: number
  nextPaidJobCursor: number | null
}> {
  const now = options.now ?? new Date()
  let redrivenOutbox = 0
  let reconciledUsers = 0
  let recoveredPaidJobs = 0
  let remainingPaidJobs = 0
  let nextPaidJobCursor: number | null = null

  if (options.redriveFailedOutbox) {
    const where: Prisma.MediaEntitlementOutboxWhereInput = { status: 'failed' }
    if (options.userId) {
      where.pass = { userId: options.userId }
    }
    const failedRows = await prisma.mediaEntitlementOutbox.findMany({
      where,
      select: {
        id: true,
        passId: true,
        eventType: true,
        lastError: true,
        payload: true,
        pass: { select: { userId: true } },
      },
      orderBy: { id: 'asc' },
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

    // Lock every failed outbox row under canonical `governance -> MediaPass -> Outbox` order
    // and recheck live row status & provisioningGeneration BEFORE mutating `MediaPass` or
    // redriving, so concurrent redrives can NEVER double-increment `provisioningGeneration`
    // or revive superseded generation rows.
    for (const row of failedRows) {
      await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, row.pass.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${row.passId} FOR UPDATE`
        await tx.$queryRaw`SELECT "id" FROM "MediaEntitlementOutbox" WHERE "id" = ${row.id} FOR UPDATE`
        const liveRow = await tx.mediaEntitlementOutbox.findUnique({
          where: { id: row.id },
          select: { status: true, eventType: true, lastError: true, payload: true },
        })
        if (!liveRow || liveRow.status !== 'failed') return
        const lockedPass = await tx.mediaPass.findUnique({ where: { id: row.passId } })
        if (!lockedPass) return

        const livePayload = (liveRow.payload ?? {}) as Record<string, unknown>
        const payloadProvGen =
          typeof livePayload.provisioningGeneration === 'number'
            ? livePayload.provisioningGeneration
            : null
        const isProvisionRow = liveRow.eventType === 'provision_and_sync'
        const isCollision =
          isProvisionRow && liveRow.lastError === 'RECONCILE_USERNAME_COLLISION'

        if (isProvisionRow && payloadProvGen !== null && payloadProvGen < lockedPass.provisioningGeneration) {
          await tx.mediaEntitlementOutbox.update({
            where: { id: row.id },
            data: {
              status: 'delivered',
              leaseToken: null,
              leaseUntil: null,
              lastError: 'SUPERSEDED_BY_NEWER_PROVISION_GENERATION',
              deliveredAt: now,
            },
          })
          return
        }

        if (isCollision) {
          if (lockedPass.principalPreparedAt !== null) {
            await tx.mediaEntitlementOutbox.update({
              where: { id: row.id },
              data: {
                status: 'delivered',
                leaseToken: null,
                leaseUntil: null,
                lastError: 'PRINCIPAL_ALREADY_PREPARED',
                deliveredAt: now,
              },
            })
            return
          }
          const nextProvGen = lockedPass.provisioningGeneration + 1
          const nextOpKey = `reconcile_provision:u${lockedPass.userId}:g${nextProvGen}`
          await tx.mediaPass.update({
            where: { id: lockedPass.id },
            data: {
              provisioningGeneration: nextProvGen,
              ...(lockedPass.provisioningState === 'needs_manual'
                ? {
                    provisioningState: 'retrying',
                    provisioningErrorCode: null,
                    adminAlertedAt: null,
                    terminalAlertedAt: null,
                  }
                : {}),
            },
          })
          await tx.mediaEntitlementOutbox.update({
            where: { id: row.id },
            data: {
              status: 'pending',
              attempts: 0,
              leaseToken: null,
              leaseUntil: null,
              nextAttemptAt: now,
              lastError: null,
              payload: {
                ...livePayload,
                operationKey: nextOpKey,
                provisioningGeneration: nextProvGen,
                isReconcileRepair: true,
              } as Prisma.InputJsonValue,
            },
          })
          redrivenOutbox += 1
          return
        }

        if (lockedPass.provisioningState === 'needs_manual') {
          await tx.mediaPass.update({
            where: { id: lockedPass.id },
            data: {
              provisioningState: 'retrying',
              provisioningErrorCode: null,
              adminAlertedAt: null,
              terminalAlertedAt: null,
            },
          })
        }
        await tx.mediaEntitlementOutbox.update({
          where: { id: row.id },
          data: {
            status: 'pending',
            attempts: 0,
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: now,
            lastError: null,
          },
        })
        redrivenOutbox += 1
      })
    }
  }

  // P1-6 + R4 P2-2: Cursor-paginated audited recovery for eligible non-cancelled paid FulfillmentJobs
  // stuck in `needs_reconcile`, with accurate total remaining count and continuation cursor.
  if (options.recoverPaidFulfillmentJobs !== false && config.mediaPass.enabled) {
    const PAID_PAGE_SIZE = 100
    const MAX_PAID_PAGES = 20
    let paidCursorId =
      typeof options.paidJobCursor === 'number' && Number.isSafeInteger(options.paidJobCursor) && options.paidJobCursor > 0
        ? options.paidJobCursor
        : 0
    let hitPageCap = false

    for (let page = 0; page < MAX_PAID_PAGES; page += 1) {
      const candidateJobs = await prisma.fulfillmentJob.findMany({
        where: {
          id: { gt: paidCursorId },
          providerId: MEDIA_PASS_PROVIDER_ID,
          status: 'needs_reconcile',
          cancelRequested: false,
          order: {
            status: { in: ['pending', 'processing'] },
            ...(options.userId ? { userId: options.userId } : {}),
          },
        },
        select: { id: true, orderId: true, operationKey: true },
        orderBy: { id: 'asc' },
        take: PAID_PAGE_SIZE,
      })
      if (candidateJobs.length === 0) break

      for (const cand of candidateJobs) {
        paidCursorId = cand.id
        const recoveryLease = randomUUID()
        const claimedForRecovery = await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${cand.orderId} FOR UPDATE`
          await tx.$queryRaw`SELECT "id" FROM "FulfillmentJob" WHERE "id" = ${cand.id} FOR UPDATE`
          const order = await tx.order.findUnique({ where: { id: cand.orderId }, select: { status: true } })
          const job = await tx.fulfillmentJob.findUnique({ where: { id: cand.id } })
          const t = new Date()
          if (
            !order ||
            (order.status !== 'pending' && order.status !== 'processing') ||
            !job ||
            job.status !== 'needs_reconcile' ||
            job.cancelRequested ||
            (job.leaseUntil && job.leaseUntil > t)
          ) {
            return false
          }
          await tx.fulfillmentJob.update({
            where: { id: job.id },
            data: {
              leaseToken: recoveryLease,
              leaseUntil: new Date(t.getTime() + 60_000),
            },
          })
          return true
        })
        if (!claimedForRecovery) continue

        let recoveredRemote = false
        try {
          const recReply = await callMediaCore<{ ok?: boolean; recovered?: boolean }>(
            '/internal/fulfillment/recover',
            {
              operationKey: cand.operationKey,
              driveNow: true,
            },
          )
          recoveredRemote = recReply.recovered === true
        } catch (err) {
          logger.warn({ err, jobId: cand.id, operationKey: cand.operationKey }, 'paid media fulfillment recovery failed')
        } finally {
          await prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${cand.orderId} FOR UPDATE`
            await tx.$queryRaw`SELECT "id" FROM "FulfillmentJob" WHERE "id" = ${cand.id} FOR UPDATE`
            await tx.fulfillmentJob.updateMany({
              where: { id: cand.id, leaseToken: recoveryLease },
              data: {
                leaseToken: null,
                leaseUntil: null,
                nextAttemptAt: new Date(),
              },
            })
          })
        }

        if (recoveredRemote) {
          recoveredPaidJobs += 1
          try {
            await processFulfillmentJob(cand.id)
          } catch (err) {
            logger.warn({ err, jobId: cand.id }, 'immediate follow-up query after paid media recovery failed')
          }
        }
      }
      if (candidateJobs.length < PAID_PAGE_SIZE) break
      if (page === MAX_PAID_PAGES - 1) {
        hitPageCap = true
      }
    }

    const baseRemainingWhere: Prisma.FulfillmentJobWhereInput = {
      providerId: MEDIA_PASS_PROVIDER_ID,
      status: 'needs_reconcile',
      cancelRequested: false,
      order: {
        status: { in: ['pending', 'processing'] },
        ...(options.userId ? { userId: options.userId } : {}),
      },
    }
    // Count ALL remaining eligible jobs (including leased/skipped/unrecovered rows, not just id > cursor).
    remainingPaidJobs = await prisma.fulfillmentJob.count({ where: baseRemainingWhere })
    if (hitPageCap) {
      const moreBeyondCursor = await prisma.fulfillmentJob.findFirst({
        where: { ...baseRemainingWhere, id: { gt: paidCursorId } },
        select: { id: true },
      })
      nextPaidJobCursor = moreBeyondCursor ? paidCursorId : null
    }

    if (recoveredPaidJobs > 0) {
      publishWorkerWakeup('fulfillment')
    }
  }

  let cursorId = 0
  while (true) {
    const targetPasses = options.userId
      ? cursorId === 0
        ? await prisma.mediaPass.findMany({
            where: { userId: options.userId },
            select: {
              id: true,
              userId: true,
              serviceNamespace: true,
              renameGeneration: true,
              pendingRenameUsername: true,
              provisioningGeneration: true,
              provisioningState: true,
              expiresAt: true,
            },
          })
        : []
      : await prisma.mediaPass.findMany({
          where: { id: { gt: cursorId } },
          select: {
            id: true,
            userId: true,
            serviceNamespace: true,
            renameGeneration: true,
            pendingRenameUsername: true,
            provisioningGeneration: true,
            provisioningState: true,
            expiresAt: true,
          },
          orderBy: { id: 'asc' },
          take: 200,
        })
    if (targetPasses.length === 0) break

    for (const p of targetPasses) {
      cursorId = p.id
      let versionFloor: number | undefined
      let remoteStatus: {
        provisioned: boolean
        embyUsername: string | null
      } | null = null
      if (options.syncRemoteVersions && config.mediaPass.enabled) {
        try {
          const remote = await callMediaCore<{
            provisioned?: unknown
            embyUsername?: string | null
            appliedPolicyVersion?: number
            desiredPolicyVersion?: number
          }>('/internal/principal/status', {
            serviceNamespace: p.serviceNamespace,
            userId: p.userId,
          })
          // Require explicit boolean `provisioned` (malformed response is NEVER treated as absent!)
          if (typeof remote.provisioned === 'boolean') {
            remoteStatus = {
              provisioned: remote.provisioned,
              embyUsername:
                typeof remote.embyUsername === 'string' && remote.embyUsername.trim()
                  ? remote.embyUsername.trim()
                  : null,
            }
          }
          if (remote.provisioned === true) {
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

      const updated = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, p.userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${p.id} FOR UPDATE`
        const locked = await tx.mediaPass.findUnique({ where: { id: p.id } })
        if (!locked) return null

        if (remoteStatus?.provisioned === true) {
          const canWriteUsername =
            Boolean(remoteStatus.embyUsername) &&
            !p.pendingRenameUsername &&
            !locked.pendingRenameUsername &&
            locked.renameGeneration === p.renameGeneration &&
            remoteStatus.embyUsername !== locked.embyUsername
          if (locked.principalPreparedAt == null || canWriteUsername) {
            await tx.mediaPass.update({
              where: { id: locked.id },
              data: {
                principalPreparedAt: locked.principalPreparedAt ?? now,
                ...(canWriteUsername ? { embyUsername: remoteStatus.embyUsername } : {}),
              },
            })
          }
        } else if (
          remoteStatus?.provisioned === false &&
          locked.provisioningGeneration === p.provisioningGeneration &&
          locked.provisioningState === p.provisioningState &&
          locked.expiresAt &&
          locked.expiresAt.getTime() > now.getTime() &&
          !['purging', 'purged'].includes(locked.lifecycleState) &&
          (locked.provisioningState === 'ready' ||
            locked.provisioningState === 'provisioning' ||
            locked.provisioningState === 'retrying')
        ) {
          // R4 P1-4: A pending `provision_and_sync` is ONLY executable if `principalPreparedAt IS NULL`
          // AND its `provisioningGeneration` (when present) matches the current pass generation!
          // If `principalPreparedAt` was set despite remote `provisioned: false` (e.g. core restore/loss),
          // invalidate the stale checkpoint, supersede obsolete pending provision rows, and enqueue a fresh generation!
          let hasExecutableProvision = false
          if (locked.provisioningState !== 'ready' && locked.principalPreparedAt === null) {
            const pendingProvisions = await tx.mediaEntitlementOutbox.findMany({
              where: {
                passId: locked.id,
                eventType: 'provision_and_sync',
                status: 'pending',
              },
              select: { id: true, payload: true },
            })
            hasExecutableProvision = pendingProvisions.some(row => {
              const pObj = (row.payload ?? {}) as Record<string, unknown>
              const g = typeof pObj.provisioningGeneration === 'number' ? pObj.provisioningGeneration : null
              return g === null || g === locked.provisioningGeneration
            })
          }

          if (!hasExecutableProvision) {
            // Post-cutover self-heal for falsely-`ready` OR stranded/stale-checkpoint unready passes lacking a core principal.
            // Omit canonical `mn_*` default names so media-core creates the default account cleanly!
            const nextProvGen = locked.provisioningGeneration + 1
            const customDesired =
              locked.embyUsername && !/^mn_/i.test(locked.embyUsername.trim())
                ? locked.embyUsername.trim()
                : undefined
            await tx.mediaEntitlementOutbox.updateMany({
              where: {
                passId: locked.id,
                eventType: 'provision_and_sync',
                status: 'pending',
              },
              data: {
                status: 'delivered',
                leaseToken: null,
                leaseUntil: null,
                lastError: 'SUPERSEDED_BY_RECONCILE_PROVISION',
                deliveredAt: now,
              },
            })
            const healedPass = await tx.mediaPass.update({
              where: { id: locked.id },
              data: {
                provisioningState: 'provisioning',
                provisioningGeneration: nextProvGen,
                principalPreparedAt: null,
                readyAt: null,
                provisioningStartedAt: now,
                provisioningErrorCode: null,
                adminAlertedAt: null,
                terminalAlertedAt: null,
              },
            })
            const { pass: reEnqueued } = await recalculateAndEnqueuePolicyInTx(
              tx,
              healedPass,
              'admin_reconcile_provision',
              now,
              undefined,
              versionFloor,
              {
                eventType: 'provision_and_sync',
                extraPayload: {
                  operationKey: `reconcile_provision:u${locked.userId}:g${nextProvGen}`,
                  sku: 'media_pass_30d',
                  ...(customDesired ? { desiredEmbyUsername: customDesired } : {}),
                  provisioningGeneration: nextProvGen,
                  isReconcileRepair: true,
                },
              },
            )
            return reEnqueued
          }
        }

        return forceReconcileMediaPassInTx(tx, p.userId, 'admin_reconcile', now, versionFloor)
      })
      if (updated) reconciledUsers += 1
    }
    if (options.userId || targetPasses.length < 200) break
  }

  if (reconciledUsers > 0 || redrivenOutbox > 0 || recoveredPaidJobs > 0) {
    notifyMediaEntitlementWorkers()
  }
  return { reconciledUsers, redrivenOutbox, recoveredPaidJobs, remainingPaidJobs, nextPaidJobCursor }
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
