import { randomUUID } from 'node:crypto'
import type { MediaEntitlementOutbox, Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { createPgRowLeaseWorker, type PgRowLeaseWorkerHandle } from '../../lib/pgRowLeaseWorker.js'
import { publishWorkerWakeup, registerWorkerWakeupHandler } from '../../lib/workerWakeup.js'
import { accountStatus } from '../accountGovernance/status.js'
import { callMediaCore, MediaCoreTransportError } from './coreClient.js'
import { computeMediaPolicyDigest } from './ledger.js'
import { rotateAutoUsernameAndOutboxAtomically } from './tgBindGift.js'

const LEASE_MS = 60_000
const RETRY_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 900_000]
const MAX_ATTEMPTS = 20
const ADMIN_WARN_AGE_MS = 60_000
const USER_DELAY_AGE_MS = 120_000

function retryDelayMs(attempts: number): number {
  return RETRY_BACKOFF_MS[Math.min(Math.max(attempts, 1), RETRY_BACKOFF_MS.length) - 1]
}

async function claimNextOutbox(): Promise<MediaEntitlementOutbox | null> {
  if (!config.mediaPass.enabled) return null
  const excludedPassIds: number[] = []
  for (let round = 0; round < 5; round += 1) {
    const attempt = await prisma.$transaction(async tx => {
      const now = new Date()
      // Atomically serialize per-pass leases by locking the MediaPass row FIRST
      // (`FOR UPDATE OF mp SKIP LOCKED`, canonical order MediaPass -> Outbox), then
      // re-verifying active leases under that exclusive pass lock.
      const passRows = excludedPassIds.length > 0
        ? await tx.$queryRaw<Array<{ passId: number }>>`
            SELECT o."passId"
            FROM "MediaEntitlementOutbox" o
            JOIN "MediaPass" mp ON mp."id" = o."passId"
            WHERE o."status" = 'pending'
              AND o."nextAttemptAt" <= ${now}
              AND (o."leaseUntil" IS NULL OR o."leaseUntil" <= ${now})
              AND NOT (o."passId" = ANY(${excludedPassIds}::int[]))
              AND NOT EXISTS (
                SELECT 1 FROM "MediaEntitlementOutbox" active
                WHERE active."passId" = o."passId"
                  AND active."status" = 'pending'
                  AND active."leaseUntil" > ${now}
                  AND active."id" <> o."id"
              )
              AND NOT (
                o."eventType" = 'policy_sync'
                AND mp."principalPreparedAt" IS NULL
                AND EXISTS (
                  SELECT 1 FROM "MediaEntitlementOutbox" p
                  WHERE p."passId" = o."passId"
                    AND p."eventType" = 'provision_and_sync'
                    AND p."status" = 'pending'
                    AND p."id" < o."id"
                )
              )
            ORDER BY
              (COALESCE((o."payload"->>'accountBanned')::boolean, FALSE)) DESC,
              o."nextAttemptAt" ASC,
              o."id" ASC
            LIMIT 1
            FOR UPDATE OF mp SKIP LOCKED
          `
        : await tx.$queryRaw<Array<{ passId: number }>>`
            SELECT o."passId"
            FROM "MediaEntitlementOutbox" o
            JOIN "MediaPass" mp ON mp."id" = o."passId"
            WHERE o."status" = 'pending'
              AND o."nextAttemptAt" <= ${now}
              AND (o."leaseUntil" IS NULL OR o."leaseUntil" <= ${now})
              AND NOT EXISTS (
                SELECT 1 FROM "MediaEntitlementOutbox" active
                WHERE active."passId" = o."passId"
                  AND active."status" = 'pending'
                  AND active."leaseUntil" > ${now}
                  AND active."id" <> o."id"
              )
              AND NOT (
                o."eventType" = 'policy_sync'
                AND mp."principalPreparedAt" IS NULL
                AND EXISTS (
                  SELECT 1 FROM "MediaEntitlementOutbox" p
                  WHERE p."passId" = o."passId"
                    AND p."eventType" = 'provision_and_sync'
                    AND p."status" = 'pending'
                    AND p."id" < o."id"
                )
              )
            ORDER BY
              (COALESCE((o."payload"->>'accountBanned')::boolean, FALSE)) DESC,
              o."nextAttemptAt" ASC,
              o."id" ASC
            LIMIT 1
            FOR UPDATE OF mp SKIP LOCKED
          `
      if (passRows.length === 0) return { kind: 'empty' as const }
      const passId = passRows[0].passId

      const activeLease = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "MediaEntitlementOutbox"
        WHERE "passId" = ${passId}
          AND "status" = 'pending'
          AND "leaseUntil" > ${now}
        LIMIT 1
        FOR UPDATE
      `
      if (activeLease.length > 0) {
        return { kind: 'skip_pass' as const, passId }
      }

      const passRow = await tx.mediaPass.findUnique({
        where: { id: passId },
        select: { principalPreparedAt: true },
      })
      const blockPolicyBehindProvision = passRow?.principalPreparedAt == null

      const rows = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT o."id"
        FROM "MediaEntitlementOutbox" o
        WHERE o."passId" = ${passId}
          AND o."status" = 'pending'
          AND o."nextAttemptAt" <= ${now}
          AND (o."leaseUntil" IS NULL OR o."leaseUntil" <= ${now})
          AND NOT (
            o."eventType" = 'policy_sync'
            AND ${blockPolicyBehindProvision}
            AND EXISTS (
              SELECT 1 FROM "MediaEntitlementOutbox" p
              WHERE p."passId" = o."passId"
                AND p."eventType" = 'provision_and_sync'
                AND p."status" = 'pending'
                AND p."id" < o."id"
            )
          )
        ORDER BY
          (COALESCE((o."payload"->>'accountBanned')::boolean, FALSE)) DESC,
          o."nextAttemptAt" ASC,
          o."id" ASC
        LIMIT 1
        FOR UPDATE
      `
      if (rows.length === 0) {
        return { kind: 'skip_pass' as const, passId }
      }
      const id = rows[0].id
      const leaseToken = randomUUID()
      const current = await tx.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id } })
      const nextAttempts = current.attempts + 1
      const claimed = await tx.mediaEntitlementOutbox.update({
        where: { id },
        data: {
          attempts: nextAttempts,
          leaseToken,
          leaseUntil: new Date(now.getTime() + LEASE_MS),
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(nextAttempts)),
        },
      })
      return { kind: 'claimed' as const, item: claimed }
    })
    if (attempt.kind === 'claimed') return attempt.item
    if (attempt.kind === 'empty') return null
    excludedPassIds.push(attempt.passId)
  }
  return null
}

async function enqueueDeduplicatedNotificationInTx(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string
    passId: number
    policyVersion: number
    eventType: 'welcome_pick_username' | 'provision_ready' | 'provision_delayed' | 'provision_failed'
    payload: Record<string, unknown>
  },
): Promise<boolean> {
  const existing = await tx.mediaEntitlementOutbox.findUnique({
    where: { eventId: input.eventId },
    select: { id: true },
  })
  if (existing) return false
  await tx.mediaEntitlementOutbox.create({
    data: {
      eventId: input.eventId,
      passId: input.passId,
      policyVersion: input.policyVersion,
      eventType: input.eventType,
      payload: input.payload as Prisma.InputJsonValue,
    },
  })
  return true
}

async function handleManualIntervention(
  item: MediaEntitlementOutbox,
  userId: number,
  errorCode: string,
  stage?: string,
): Promise<void> {
  const now = new Date()
  const safeCode = errorCode.slice(0, 64)
  logger.error(
    { outboxId: item.id, passId: item.passId, userId, code: safeCode, stage: stage ?? null },
    'media pass provisioning entered needs_manual; immediate operator intervention required',
  )
  await prisma.$transaction(async tx => {
    // Strict canonical lock order: governance -> MediaPass -> Outbox
    if (userId > 0) {
      await lockUserGovernanceInTx(tx, userId)
    }
    await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${item.passId} FOR UPDATE`
    const pass = await tx.mediaPass.findUnique({
      where: { id: item.passId },
      select: {
        id: true,
        serviceNamespace: true,
        policyVersion: true,
        provisioningState: true,
        adminAlertedAt: true,
        terminalAlertedAt: true,
      },
    })
    const outboxUpd = await tx.mediaEntitlementOutbox.updateMany({
      where: { id: item.id, leaseToken: item.leaseToken },
      data: {
        status: 'failed',
        leaseToken: null,
        leaseUntil: null,
        lastError: safeCode,
      },
    })
    if (outboxUpd.count !== 1 || !pass) return
    if (pass.provisioningState === 'ready') return
    await tx.mediaPass.update({
      where: { id: pass.id },
      data: {
        provisioningState: 'needs_manual',
        provisioningErrorCode: safeCode,
        adminAlertedAt: pass.adminAlertedAt ?? now,
        terminalAlertedAt: pass.terminalAlertedAt ?? now,
      },
    })
    if (!pass.terminalAlertedAt) {
      await enqueueDeduplicatedNotificationInTx(tx, {
        eventId: `media-manual:${pass.id}:${item.policyVersion}:${safeCode}`,
        passId: pass.id,
        policyVersion: pass.policyVersion,
        eventType: 'provision_failed',
        payload: {
          serviceNamespace: pass.serviceNamespace,
          userId,
          code: safeCode,
          stage: stage ?? 'unknown',
          attempts: item.attempts,
          needsManual: true,
        },
      })
    }
  })
  notifyMediaEntitlementWorkers()
}

async function deliverOutboxItem(item: MediaEntitlementOutbox): Promise<void> {
  const payload = (item.payload ?? {}) as Record<string, unknown>

  try {
    if (item.eventType === 'fulfillment_cancel') {
      const operationKey = typeof payload.operationKey === 'string' ? payload.operationKey.trim() : ''
      if (!operationKey) {
        throw new MediaCoreTransportError('INVALID_PAYLOAD', '履约取消事件缺少 operationKey')
      }
      const cancelReply = await callMediaCore<{ kind?: string }>('/internal/fulfillment/cancel', {
        operationKey,
      })
      const validKinds = new Set(['cancelled_before_effect', 'processing', 'succeeded', 'failed_without_effect'])
      if (!cancelReply.kind || !validKinds.has(cancelReply.kind)) {
        throw new MediaCoreTransportError('INVALID_ACK', '媒体服务未确认履约取消意图')
      }
      if (cancelReply.kind === 'succeeded') {
        logger.error(
          { outboxId: item.id, passId: item.passId, operationKey, orderId: payload.orderId },
          'media-core reported fulfillment already succeeded while delivering durable cancel after manual refund; operator audit required',
        )
      }
      await prisma.mediaEntitlementOutbox.updateMany({
        where: { id: item.id, leaseToken: item.leaseToken },
        data: {
          status: 'delivered',
          leaseToken: null,
          leaseUntil: null,
          lastError: null,
          deliveredAt: new Date(),
        },
      })
      return
    }

    const isPolicySync = item.eventType === 'policy_sync' || item.eventType === 'provision_and_sync'
    const payloadProvGen =
      typeof payload.provisioningGeneration === 'number' && Number.isInteger(payload.provisioningGeneration) && payload.provisioningGeneration > 0
        ? payload.provisioningGeneration
        : null
    let observedRenameGeneration = 0
    let observedPendingRename = false
    let alreadyPrepared = false
    let staleProvisionGeneration = false
    if (isPolicySync) {
      const preSnap = await prisma.mediaPass.findUnique({
        where: { id: item.passId },
        select: {
          renameGeneration: true,
          pendingRenameUsername: true,
          principalPreparedAt: true,
          provisioningGeneration: true,
        },
      })
      observedRenameGeneration = preSnap?.renameGeneration ?? 0
      observedPendingRename = Boolean(preSnap?.pendingRenameUsername)
      alreadyPrepared = preSnap?.principalPreparedAt != null
      staleProvisionGeneration = Boolean(
        item.eventType === 'provision_and_sync' &&
          payloadProvGen !== null &&
          preSnap &&
          preSnap.provisioningGeneration > payloadProvGen,
      )
    }

    let provisionedUsername: string | null = null
    let justPreparedPrincipal = false
    if (item.eventType === 'provision_and_sync' && !alreadyPrepared && !staleProvisionGeneration) {
      const operationKey = typeof payload.operationKey === 'string' ? payload.operationKey.trim() : ''
      const sku = typeof payload.sku === 'string' && payload.sku.trim() ? payload.sku.trim() : 'media_pass_30d'
      const userId = Number(payload.userId ?? 0)
      const serviceNamespace = String(payload.serviceNamespace ?? config.mediaPass.namespace)
      const desiredEmbyUsername =
        typeof payload.desiredEmbyUsername === 'string' && payload.desiredEmbyUsername.trim()
          ? payload.desiredEmbyUsername.trim()
          : undefined
      const autoGenerated = Boolean(payload.autoGenerated)

      if (!operationKey || !Number.isInteger(userId) || userId <= 0) {
        throw new MediaCoreTransportError('INVALID_PAYLOAD', '自动开通事件缺少有效的 operationKey 或 userId')
      }

      const execReply = await callMediaCore<{
        kind?: string
        state?: string
        stage?: string
        code?: string
        retryable?: boolean
        embyUsername?: string
      }>('/internal/fulfillment/execute', {
        operationKey,
        orderId: 0,
        subject: {
          issuer: serviceNamespace,
          userId,
        },
        sku,
        policyVersion: 1,
        ...(desiredEmbyUsername ? { desiredEmbyUsername } : {}),
      })

      // Handle username collision cleanly before generic error paths
      if (execReply.kind === 'failed_without_effect' && execReply.code === 'USERNAME_TAKEN') {
        const isReconcileRepair =
          Boolean(payload.isReconcileRepair) || payload.reason === 'admin_reconcile_provision'
        if (isReconcileRepair) {
          // R5 P1-3: Never downgrade a reconcile repair into user repick, which could attach a
          // second Emby user to the same private libraries while leaving an existing custom-named
          // Emby account enabled and orphaned outside policy enforcement!
          await handleManualIntervention(item, userId, 'RECONCILE_USERNAME_COLLISION', 'emby_username')
          return
        }
        if (autoGenerated && item.leaseToken) {
          const rot = await rotateAutoUsernameAndOutboxAtomically({
            outboxId: item.id,
            leaseToken: item.leaseToken,
            passId: item.passId,
            userId,
            basePayload: payload,
          })
          if (rot.rotated) {
            notifyMediaEntitlementWorkers()
            return
          }
          if (rot.reason === 'stale_lease') return
          await handleManualIntervention(item, userId, 'AUTO_USERNAME_EXHAUSTED', 'emby_username')
          return
        }

        // User-chosen username raced with an existing Emby account: return cleanly to `awaiting_username`
        // (strict canonical lock order: governance -> MediaPass -> Outbox)
        const now = new Date()
        await prisma.$transaction(async tx => {
          await lockUserGovernanceInTx(tx, userId)
          await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${item.passId} FOR UPDATE`
          const done = await tx.mediaEntitlementOutbox.updateMany({
            where: { id: item.id, leaseToken: item.leaseToken },
            data: {
              status: 'delivered',
              leaseToken: null,
              leaseUntil: null,
              lastError: 'USERNAME_TAKEN',
              deliveredAt: now,
            },
          })
          if (done.count !== 1) return
          const pass = await tx.mediaPass.update({
            where: { id: item.passId },
            data: {
              provisioningState: 'awaiting_username',
              embyUsername: null,
              provisioningErrorCode: 'USERNAME_TAKEN',
            },
          })
          const tg = await tx.chatBinding.findUnique({
            where: { platform_userId: { platform: 'telegram', userId } },
            select: { platformId: true },
          })
          if (tg) {
            await enqueueDeduplicatedNotificationInTx(tx, {
              eventId: `welcome-repick:${pass.id}:${item.id}`,
              passId: pass.id,
              policyVersion: pass.policyVersion,
              eventType: 'welcome_pick_username',
              payload: {
                serviceNamespace: pass.serviceNamespace,
                userId,
                telegramId: tg.platformId,
                durationDays: 30,
                quotaBytes: pass.effectiveQuotaBytes.toString(),
                expiresAt: pass.expiresAt ? pass.expiresAt.toISOString() : null,
                previousError: 'USERNAME_TAKEN',
              },
            })
          }
        })
        notifyMediaEntitlementWorkers()
        return
      }

      if (execReply.state === 'needs_manual' || execReply.retryable === false) {
        await handleManualIntervention(item, userId, execReply.code ?? 'NEEDS_MANUAL', execReply.stage)
        return
      }

      if (execReply.kind === 'processing') {
        throw new MediaCoreTransportError('FULFILLMENT_PROCESSING', '媒体账号正在开通处理中')
      }
      if (execReply.kind !== 'succeeded') {
        throw new MediaCoreTransportError(
          execReply.code ? `FULFILLMENT_${execReply.code}` : 'FULFILLMENT_FAILED',
          '媒体账号自动开通未成功',
        )
      }

      justPreparedPrincipal = true
      if (typeof execReply.embyUsername === 'string' && execReply.embyUsername.trim()) {
        provisionedUsername = execReply.embyUsername.trim()
      }
    }

    // Authoritative preflight lease-ownership, checkpoint & superseding gate BEFORE calling `/internal/policy/apply`:
    // 1. Verify this worker STILL owns the pending, unexpired outbox lease BEFORE writing
    //    `principalPreparedAt`/`embyUsername` or dispatching `/internal/policy/apply` (R3 P1-3).
    // 2. Durably persist `principalPreparedAt` as soon as `/execute` succeeds so any subsequent
    //    lost `/policy/apply` response can supersede cleanly without blocking newer bans.
    // 3. Never dispatch an obsolete policy (especially `allowed=true` after a ban or newer policy!).
    if (isPolicySync) {
      const payloadUserId = Number(payload.userId ?? 0)
      const preflight = await prisma.$transaction(async tx => {
        if (payloadUserId > 0) {
          await lockUserGovernanceInTx(tx, payloadUserId)
        }
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${item.passId} FOR UPDATE`
        await tx.$queryRaw`SELECT "id" FROM "MediaEntitlementOutbox" WHERE "id" = ${item.id} FOR UPDATE`
        const checkpointAt = new Date()
        const liveOutbox = await tx.mediaEntitlementOutbox.findUnique({
          where: { id: item.id },
          select: { status: true, leaseToken: true, leaseUntil: true },
        })
        if (
          !liveOutbox ||
          liveOutbox.status !== 'pending' ||
          !item.leaseToken ||
          liveOutbox.leaseToken !== item.leaseToken ||
          !liveOutbox.leaseUntil ||
          liveOutbox.leaseUntil.getTime() <= checkpointAt.getTime()
        ) {
          return 'lost_lease' as const
        }

        const currentPass = await tx.mediaPass.findUnique({
          where: { id: item.passId },
          select: {
            id: true,
            userId: true,
            policyVersion: true,
            embyUsername: true,
            pendingRenameUsername: true,
            renameGeneration: true,
            provisioningGeneration: true,
            principalPreparedAt: true,
          },
        })
        if (!currentPass) return 'lost_lease' as const

        // Fence obsolete provisioning events against a newer provisioningGeneration (e.g. reconcile repair).
        if (
          item.eventType === 'provision_and_sync' &&
          payloadProvGen !== null &&
          currentPass.provisioningGeneration > payloadProvGen
        ) {
          await tx.mediaEntitlementOutbox.update({
            where: { id: item.id },
            data: {
              status: 'delivered',
              leaseToken: null,
              leaseUntil: null,
              lastError: 'SUPERSEDED_BY_NEWER_PROVISION_GENERATION',
              deliveredAt: checkpointAt,
            },
          })
          return 'superseded' as const
        }

        const canWriteUsername =
          Boolean(provisionedUsername) &&
          !observedPendingRename &&
          !currentPass.pendingRenameUsername &&
          currentPass.renameGeneration === observedRenameGeneration &&
          provisionedUsername !== currentPass.embyUsername
        if (justPreparedPrincipal && (currentPass.principalPreparedAt == null || canWriteUsername)) {
          await tx.mediaPass.update({
            where: { id: currentPass.id },
            data: {
              principalPreparedAt: currentPass.principalPreparedAt ?? checkpointAt,
              ...(canWriteUsername ? { embyUsername: provisionedUsername } : {}),
            },
          })
        }

        const govBanned = (await accountStatus(currentPass.userId, tx)) === 'banned'
        const isStaleVersion = currentPass.policyVersion > item.policyVersion
        const isStaleAllowOnBan = Boolean(payload.allowed) && govBanned
        if (isStaleVersion || isStaleAllowOnBan) {
          await tx.mediaEntitlementOutbox.update({
            where: { id: item.id },
            data: {
              status: 'delivered',
              leaseToken: null,
              leaseUntil: null,
              lastError: 'SUPERSEDED_BY_NEWER_POLICY',
              deliveredAt: checkpointAt,
            },
          })
          await tx.mediaEntitlementOutbox.updateMany({
            where: { passId: currentPass.id, eventType: 'policy_sync', status: 'pending' },
            data: { nextAttemptAt: checkpointAt },
          })
          return 'superseded' as const
        }

        // Refresh lease window while confirmed owner before starting `/internal/policy/apply`.
        await tx.mediaEntitlementOutbox.update({
          where: { id: item.id },
          data: { leaseUntil: new Date(checkpointAt.getTime() + LEASE_MS) },
        })
        return 'proceed' as const
      })
      if (preflight === 'lost_lease') {
        return
      }
      if (preflight === 'superseded') {
        notifyMediaEntitlementWorkers()
        return
      }
    }

    const targetPath = isPolicySync
      ? '/internal/policy/apply'
      : '/internal/notifications/enqueue'

    const expectedDigest = isPolicySync
      ? typeof payload.policyDigest === 'string' && payload.policyDigest
        ? payload.policyDigest
        : computeMediaPolicyDigest({
            serviceNamespace: String(payload.serviceNamespace ?? config.mediaPass.namespace),
            userId: Number(payload.userId ?? 0),
            allowed: Boolean(payload.allowed),
            accountBanned: Boolean(payload.accountBanned),
            lifecycleState: String(payload.lifecycleState ?? ''),
            expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : null,
            graceUntil: typeof payload.graceUntil === 'string' ? payload.graceUntil : null,
            baseQuotaBytes: String(payload.baseQuotaBytes ?? '0'),
            effectiveQuotaBytes: String(payload.effectiveQuotaBytes ?? '0'),
            purgeGeneration: Number(payload.purgeGeneration ?? 0),
          })
      : undefined

    const reply = await callMediaCore<{
      ok?: boolean
      skipped?: boolean
      appliedPolicyVersion?: number
      desiredPolicyVersion?: number
      appliedPolicyDigest?: string
      observedDisabled?: boolean
      embyUsername?: string
    }>(targetPath, {
      eventId: item.eventId,
      eventType: isPolicySync ? 'policy_sync' : item.eventType,
      policyVersion: item.policyVersion,
      ...payload,
      ...(expectedDigest ? { policyDigest: expectedDigest } : {}),
    })

    if (reply.ok !== true) {
      throw new MediaCoreTransportError('INVALID_ACK', '媒体服务未确认处理成功')
    }

    if (isPolicySync) {
      const payloadUserId = Number(payload.userId ?? 0)
      const remoteApplied = Number(reply.appliedPolicyVersion ?? -1)
      const remoteDesired = Number(reply.desiredPolicyVersion ?? remoteApplied)
      const remoteDigest = typeof reply.appliedPolicyDigest === 'string' ? reply.appliedPolicyDigest.trim() : ''
      if (reply.skipped) {
        if (remoteDesired > item.policyVersion) {
          const currentPass = await prisma.mediaPass.findUnique({
            where: { id: item.passId },
            select: { policyVersion: true },
          })
          if (!currentPass || currentPass.policyVersion < remoteDesired) {
            logger.error(
              {
                outboxId: item.id,
                passId: item.passId,
                localPolicyVersion: item.policyVersion,
                remoteDesiredVersion: remoteDesired,
                remoteAppliedVersion: remoteApplied,
              },
              'media-core policyVersion ahead of MoNexus (possible backup restore drift); routing to manual intervention',
            )
            await handleManualIntervention(item, payloadUserId, 'POLICY_VERSION_BEHIND_REMOTE', 'policy_sync')
            return
          }
        } else if (remoteApplied < item.policyVersion) {
          throw new MediaCoreTransportError('POLICY_NOT_APPLIED', '媒体服务跳过未应用的策略版本')
        } else if (remoteApplied === item.policyVersion && expectedDigest && remoteDigest.length > 0 && remoteDigest !== expectedDigest) {
          logger.error(
            {
              outboxId: item.id,
              passId: item.passId,
              policyVersion: item.policyVersion,
              expectedDigest,
              remoteDigest,
            },
            'media-core same policyVersion has divergent policy digest (backup restore drift); routing to manual intervention',
          )
          await handleManualIntervention(item, payloadUserId, 'POLICY_DIGEST_MISMATCH_REMOTE', 'policy_sync')
          return
        }
      } else {
        if (remoteApplied < item.policyVersion) {
          throw new MediaCoreTransportError('POLICY_VERSION_MISMATCH', '媒体服务回执策略版本低于预期')
        }
        if (remoteApplied === item.policyVersion && expectedDigest && remoteDigest.length > 0 && remoteDigest !== expectedDigest) {
          throw new MediaCoreTransportError('POLICY_DIGEST_MISMATCH_REMOTE', '媒体服务策略摘要与预期不一致')
        }
      }

      // Commit outbox delivery + strict readiness verification + ready notification atomically
      // in strict canonical lock order: governance -> MediaPass -> Outbox!
      const doneAt = new Date()
      let shouldWakeWorkers = false
      await prisma.$transaction(async tx => {
        if (payloadUserId > 0) {
          await lockUserGovernanceInTx(tx, payloadUserId)
        }
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${item.passId} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: item.passId } })
        if (!pass) return

        // Fence every username write against BOTH the pre-call snapshot (`observedPendingRename`,
        // `observedRenameGeneration`) and final state so a same-generation rename completing
        // mid-flight can NEVER be overwritten by a delayed pre-rename reply!
        const canWriteUsername =
          !observedPendingRename &&
          !pass.pendingRenameUsername &&
          pass.renameGeneration === observedRenameGeneration
        const remoteUsername =
          provisionedUsername ??
          (typeof reply.embyUsername === 'string' && reply.embyUsername.trim() ? reply.embyUsername.trim() : null)
        const effectiveUsername = canWriteUsername ? (remoteUsername ?? pass.embyUsername) : pass.embyUsername
        const shouldPersistUsername =
          canWriteUsername && Boolean(remoteUsername) && remoteUsername !== pass.embyUsername

        const nextAppliedVersion = Math.max(pass.lastAppliedPolicyVersion, remoteApplied)
        const govBanned = (await accountStatus(pass.userId, tx)) === 'banned'
        const isSupersededInFlight = pass.policyVersion > item.policyVersion || (Boolean(payload.allowed) && govBanned)

        // Strict readiness contract (P1-2):
        // When delivering the authoritative current allowed policy for an unready pass,
        // require matching policyVersion, non-empty matching digest, AND explicit boolean
        // `observedDisabled === false`. Absent digest (even on skipped:true) retries cleanly!
        const requiresReadiness =
          !isSupersededInFlight &&
          (pass.provisioningState === 'provisioning' || pass.provisioningState === 'retrying') &&
          item.policyVersion === pass.policyVersion &&
          Boolean(payload.allowed)

        const strictReadinessSatisfied =
          item.policyVersion === pass.policyVersion &&
          remoteApplied === pass.policyVersion &&
          Boolean(payload.allowed) &&
          reply.observedDisabled === false &&
          typeof expectedDigest === 'string' &&
          expectedDigest.length > 0 &&
          remoteDigest === expectedDigest

        if (requiresReadiness && !strictReadinessSatisfied) {
          throw new MediaCoreTransportError(
            'INCOMPLETE_READINESS_ACK',
            '媒体服务未返回完整的启用就绪回执（observedDisabled/policyDigest），将自动重试',
          )
        }

        const delivered = await tx.mediaEntitlementOutbox.updateMany({
          where: { id: item.id, leaseToken: item.leaseToken },
          data: {
            status: 'delivered',
            leaseToken: null,
            leaseUntil: null,
            lastError: null,
            deliveredAt: doneAt,
          },
        })
        if (delivered.count !== 1) return

        if (isSupersededInFlight) {
          // A ban or newer policy committed while `/internal/policy/apply` was in flight:
          // NEVER mark ready; expedite the newer pending policy_sync immediately!
          await tx.mediaEntitlementOutbox.updateMany({
            where: { passId: pass.id, eventType: 'policy_sync', status: 'pending' },
            data: { nextAttemptAt: doneAt },
          })
          shouldWakeWorkers = true
          if (shouldPersistUsername || nextAppliedVersion !== pass.lastAppliedPolicyVersion) {
            await tx.mediaPass.update({
              where: { id: pass.id },
              data: {
                lastAppliedPolicyVersion: nextAppliedVersion,
                ...(shouldPersistUsername ? { embyUsername: remoteUsername } : {}),
              },
            })
          }
          return
        }

        if (requiresReadiness && strictReadinessSatisfied) {
          await tx.mediaPass.update({
            where: { id: pass.id },
            data: {
              provisioningState: 'ready',
              principalPreparedAt: pass.principalPreparedAt ?? doneAt,
              readyAt: pass.readyAt ?? doneAt,
              lastAppliedPolicyVersion: nextAppliedVersion,
              provisioningErrorCode: null,
              ...(shouldPersistUsername ? { embyUsername: remoteUsername } : {}),
            },
          })

          const tg = await tx.chatBinding.findUnique({
            where: { platform_userId: { platform: 'telegram', userId: pass.userId } },
            select: { platformId: true },
          })
          if (tg) {
            const baseWeb = config.frontendOrigin.replace(/\/+$/, '')
            // Scope ready notification dedup to `provisioningGeneration` so reprovisioning a
            // genuinely recreated principal emits fresh credentials while ordinary policy retries deduplicate!
            const createdReady = await enqueueDeduplicatedNotificationInTx(tx, {
              eventId: `media-ready:${pass.id}:g${pass.provisioningGeneration}`,
              passId: pass.id,
              policyVersion: pass.policyVersion,
              eventType: 'provision_ready',
              payload: {
                serviceNamespace: pass.serviceNamespace,
                userId: pass.userId,
                telegramId: tg.platformId,
                embyUsername: effectiveUsername ?? `mn_${pass.userId}`,
                expiresAt: pass.expiresAt ? pass.expiresAt.toISOString() : null,
                effectiveQuotaBytes: pass.effectiveQuotaBytes.toString(),
                needsInitialPassword: true,
                webMediaUrl: `${baseWeb}/profile?tab=assets`,
              },
            })
            if (createdReady) shouldWakeWorkers = true
          }
        } else if (nextAppliedVersion !== pass.lastAppliedPolicyVersion || shouldPersistUsername) {
          await tx.mediaPass.update({
            where: { id: pass.id },
            data: {
              lastAppliedPolicyVersion: nextAppliedVersion,
              ...(shouldPersistUsername ? { embyUsername: remoteUsername } : {}),
            },
          })
        }
      })

      if (shouldWakeWorkers) {
        notifyMediaEntitlementWorkers()
      }
      return
    }

    await prisma.mediaEntitlementOutbox.updateMany({
      where: { id: item.id, leaseToken: item.leaseToken },
      data: {
        status: 'delivered',
        leaseToken: null,
        leaseUntil: null,
        lastError: null,
        deliveredAt: new Date(),
      },
    })
  } catch (err) {
    const code = err instanceof MediaCoreTransportError ? err.code : 'UNKNOWN_ERROR'
    const permanentDrift = code === 'POLICY_DIGEST_CONFLICT'
    const exhausted = permanentDrift || item.attempts >= MAX_ATTEMPTS
    const logFn = exhausted ? logger.error.bind(logger) : logger.warn.bind(logger)
    logFn(
      { outboxId: item.id, passId: item.passId, eventType: item.eventType, attempts: item.attempts, code, exhausted },
      exhausted
        ? 'media entitlement outbox delivery permanently failed; manual reconcile/redrive required'
        : 'media entitlement outbox delivery failed',
    )

    const now = new Date()
    const safeError = (permanentDrift ? 'POLICY_DIGEST_MISMATCH_REMOTE' : code).slice(0, 64)
    let enqueuedAlert = false
    const errUserId = Number(payload.userId ?? 0)

    await prisma.$transaction(async tx => {
      // Strict canonical lock order: governance -> MediaPass -> Outbox
      if (errUserId > 0) {
        await lockUserGovernanceInTx(tx, errUserId)
      }
      await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${item.passId} FOR UPDATE`
      const pass = await tx.mediaPass.findUnique({
        where: { id: item.passId },
        select: {
          id: true,
          userId: true,
          serviceNamespace: true,
          policyVersion: true,
          provisioningState: true,
          principalPreparedAt: true,
          provisioningStartedAt: true,
          effectiveQuotaBytes: true,
          expiresAt: true,
          delayNotifiedAt: true,
          adminAlertedAt: true,
          terminalAlertedAt: true,
        },
      })

      // P0-3: Handle supersession in the error transaction as well!
      // When a ban or newer policy committed before a lost `/policy/apply` response, and either
      // this is a `policy_sync` OR `provision_and_sync` already durably prepared the principal,
      // immediately supersede the obsolete event and expedite the newer restrictive policy!
      const isPolicyOrPreparedProvision =
        item.eventType === 'policy_sync' ||
        (item.eventType === 'provision_and_sync' && pass?.principalPreparedAt != null)
      const govBannedInErr = pass ? (await accountStatus(pass.userId, tx)) === 'banned' : false
      const supersededInErr = Boolean(
        pass &&
          isPolicyOrPreparedProvision &&
          (pass.policyVersion > item.policyVersion || (Boolean(payload.allowed) && govBannedInErr)),
      )

      if (supersededInErr && pass) {
        const supUpd = await tx.mediaEntitlementOutbox.updateMany({
          where: { id: item.id, leaseToken: item.leaseToken },
          data: {
            status: 'delivered',
            leaseToken: null,
            leaseUntil: null,
            lastError: 'SUPERSEDED_BY_NEWER_POLICY',
            deliveredAt: now,
          },
        })
        if (supUpd.count !== 1) return
        await tx.mediaEntitlementOutbox.updateMany({
          where: { passId: pass.id, eventType: 'policy_sync', status: 'pending' },
          data: { nextAttemptAt: now },
        })
        enqueuedAlert = true
        return
      }

      const updated = await tx.mediaEntitlementOutbox.updateMany({
        where: { id: item.id, leaseToken: item.leaseToken },
        data: {
          status: exhausted ? 'failed' : 'pending',
          leaseToken: null,
          leaseUntil: null,
          lastError: safeError,
        },
      })
      if (updated.count !== 1) return

      // Only mutate pass provisioning state when this failure belongs to the CURRENT policyVersion
      // of an actively provisioning/retrying pass (obsolete failures can NEVER downgrade `ready`!).
      if (
        (item.eventType === 'provision_and_sync' || item.eventType === 'policy_sync') &&
        pass &&
        (pass.provisioningState === 'provisioning' || pass.provisioningState === 'retrying') &&
        item.policyVersion === pass.policyVersion
      ) {
        const startedMs = pass.provisioningStartedAt?.getTime() ?? item.createdAt.getTime()
        const ageMs = Math.max(0, now.getTime() - startedMs)
        const nextState = exhausted ? 'needs_manual' : 'retrying'
        // P2-2: Deduplicate early warnings (`adminAlertedAt`) separately from terminal
        // manual-intervention escalation (`terminalAlertedAt`) so exhaustion ALWAYS alerts!
        const shouldWarnEarly =
          !exhausted && !pass.adminAlertedAt && (item.attempts >= 3 || ageMs >= ADMIN_WARN_AGE_MS)
        const shouldAlertTerminal = exhausted && !pass.terminalAlertedAt
        const shouldNotifyDelay =
          !pass.delayNotifiedAt && !exhausted && ageMs >= USER_DELAY_AGE_MS

        await tx.mediaPass.update({
          where: { id: pass.id },
          data: {
            provisioningState: nextState,
            provisioningErrorCode: safeError,
            ...(shouldWarnEarly ? { adminAlertedAt: now } : {}),
            ...(shouldAlertTerminal ? { terminalAlertedAt: now, adminAlertedAt: pass.adminAlertedAt ?? now } : {}),
            ...(shouldNotifyDelay ? { delayNotifiedAt: now } : {}),
          },
        })

        if (shouldWarnEarly) {
          logger.error(
            { passId: pass.id, userId: pass.userId, attempts: item.attempts, ageMs, code: safeError, exhausted: false },
            'media pass provisioning delayed or failing; alerting administrator early',
          )
          const created = await enqueueDeduplicatedNotificationInTx(tx, {
            eventId: `media-warn:${pass.id}:${pass.policyVersion}`,
            passId: pass.id,
            policyVersion: pass.policyVersion,
            eventType: 'provision_failed',
            payload: {
              serviceNamespace: pass.serviceNamespace,
              userId: pass.userId,
              code: safeError,
              stage: item.eventType,
              attempts: item.attempts,
              needsManual: false,
            },
          })
          if (created) enqueuedAlert = true
        }

        if (shouldAlertTerminal) {
          logger.error(
            { passId: pass.id, userId: pass.userId, attempts: item.attempts, ageMs, code: safeError, exhausted: true },
            'media pass provisioning exhausted retries; escalating to manual intervention',
          )
          const created = await enqueueDeduplicatedNotificationInTx(tx, {
            eventId: `media-manual:${pass.id}:${pass.policyVersion}:${safeError}`,
            passId: pass.id,
            policyVersion: pass.policyVersion,
            eventType: 'provision_failed',
            payload: {
              serviceNamespace: pass.serviceNamespace,
              userId: pass.userId,
              code: safeError,
              stage: item.eventType,
              attempts: item.attempts,
              needsManual: true,
            },
          })
          if (created) enqueuedAlert = true
        }

        if (shouldNotifyDelay) {
          const tg = await tx.chatBinding.findUnique({
            where: { platform_userId: { platform: 'telegram', userId: pass.userId } },
            select: { platformId: true },
          })
          if (tg) {
            const created = await enqueueDeduplicatedNotificationInTx(tx, {
              eventId: `media-delay:${pass.id}:${pass.policyVersion}`,
              passId: pass.id,
              policyVersion: pass.policyVersion,
              eventType: 'provision_delayed',
              payload: {
                serviceNamespace: pass.serviceNamespace,
                userId: pass.userId,
                telegramId: tg.platformId,
                effectiveQuotaBytes: pass.effectiveQuotaBytes.toString(),
                expiresAt: pass.expiresAt ? pass.expiresAt.toISOString() : null,
              },
            })
            if (created) enqueuedAlert = true
          }
        }
      }
    })

    if (enqueuedAlert) {
      notifyMediaEntitlementWorkers()
    }
  }
}

let workerHandle: PgRowLeaseWorkerHandle | null = null
let unregisterWakeup: (() => void) | null = null

export function notifyMediaEntitlementWorkers(): void {
  workerHandle?.wake()
  publishWorkerWakeup('media_entitlement')
}

export function startMediaEntitlementOutboxWorker(): void {
  if (workerHandle || config.nodeEnv === 'test' || config.processRole === 'api') return
  workerHandle = createPgRowLeaseWorker<MediaEntitlementOutbox>({
    name: 'media_entitlement_outbox',
    pollIntervalMs: 5_000,
    concurrency: 1,
    claimNext: () => claimNextOutbox(),
    process: item => deliverOutboxItem(item),
  })
  unregisterWakeup = registerWorkerWakeupHandler('media_entitlement', () => {
    workerHandle?.wake()
  })
  workerHandle.start()
}

export async function stopMediaEntitlementOutboxWorker(): Promise<void> {
  unregisterWakeup?.()
  unregisterWakeup = null
  const handle = workerHandle
  workerHandle = null
  if (handle) await handle.stop()
}

/** Deterministic single-step helper for unit/integration tests. */
export async function runMediaEntitlementOutboxOnce(): Promise<boolean> {
  const claimed = await claimNextOutbox()
  if (!claimed) return false
  await deliverOutboxItem(claimed)
  return true
}

/** Test-only claim primitive for multi-connection PostgreSQL concurrency verification. */
export async function claimNextMediaOutboxForTest(): Promise<MediaEntitlementOutbox | null> {
  return claimNextOutbox()
}
