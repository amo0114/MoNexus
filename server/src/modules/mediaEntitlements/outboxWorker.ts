import { randomUUID } from 'node:crypto'
import type { MediaEntitlementOutbox } from '@prisma/client'
import { config } from '../../config/index.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { createPgRowLeaseWorker, type PgRowLeaseWorkerHandle } from '../../lib/pgRowLeaseWorker.js'
import { publishWorkerWakeup, registerWorkerWakeupHandler } from '../../lib/workerWakeup.js'
import { callMediaCore, MediaCoreTransportError } from './coreClient.js'
import { computeMediaPolicyDigest } from './ledger.js'

const LEASE_MS = 60_000
const RETRY_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000, 900_000]
const MAX_ATTEMPTS = 20

function retryDelayMs(attempts: number): number {
  return RETRY_BACKOFF_MS[Math.min(Math.max(attempts, 1), RETRY_BACKOFF_MS.length) - 1]
}

async function claimNextOutbox(): Promise<MediaEntitlementOutbox | null> {
  if (!config.mediaPass.enabled) return null
  return prisma.$transaction(async tx => {
    const now = new Date()
    const rows = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT o."id" FROM "MediaEntitlementOutbox" o
      WHERE o."status" = 'pending'
        AND o."nextAttemptAt" <= ${now}
        AND (o."leaseUntil" IS NULL OR o."leaseUntil" <= ${now})
        AND NOT (
          o."eventType" = 'policy_sync'
          AND EXISTS (
            SELECT 1 FROM "MediaEntitlementOutbox" p
            WHERE p."passId" = o."passId"
              AND p."eventType" = 'provision_and_sync'
              AND p."status" = 'pending'
              AND p."id" < o."id"
          )
        )
      ORDER BY o."nextAttemptAt" ASC, o."id" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `
    if (rows.length === 0) return null
    const id = rows[0].id
    const leaseToken = randomUUID()
    const current = await tx.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id } })
    const nextAttempts = current.attempts + 1
    return tx.mediaEntitlementOutbox.update({
      where: { id },
      data: {
        attempts: nextAttempts,
        leaseToken,
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        nextAttemptAt: new Date(now.getTime() + retryDelayMs(nextAttempts)),
      },
    })
  })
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

    if (item.eventType === 'provision_and_sync') {
      const operationKey = typeof payload.operationKey === 'string' ? payload.operationKey.trim() : ''
      const sku = typeof payload.sku === 'string' && payload.sku.trim() ? payload.sku.trim() : 'media_pass_30d'
      const userId = Number(payload.userId ?? 0)
      const serviceNamespace = String(payload.serviceNamespace ?? config.mediaPass.namespace)
      if (!operationKey || !Number.isInteger(userId) || userId <= 0) {
        throw new MediaCoreTransportError('INVALID_PAYLOAD', '自动开通事件缺少有效的 operationKey 或 userId')
      }
      const execReply = await callMediaCore<{ kind?: string; code?: string }>('/internal/fulfillment/execute', {
        operationKey,
        orderId: 0,
        subject: {
          issuer: serviceNamespace,
          userId,
        },
        sku,
        policyVersion: 1,
      })
      if (execReply.kind === 'processing') {
        throw new MediaCoreTransportError('FULFILLMENT_PROCESSING', '媒体账号正在开通处理中')
      }
      if (execReply.kind !== 'succeeded') {
        throw new MediaCoreTransportError(
          execReply.code ? `FULFILLMENT_${execReply.code}` : 'FULFILLMENT_FAILED',
          '媒体账号自动开通未成功',
        )
      }

      // If a newer policyVersion already exists (e.g. account was banned before first-time
      // provisioning completed), keep the newly provisioned Emby user safely disabled and let
      // the newer `policy_sync` outbox row apply the authoritative state instead of stale v1.
      const currentPass = await prisma.mediaPass.findUnique({
        where: { id: item.passId },
        select: { policyVersion: true },
      })
      if (currentPass && currentPass.policyVersion > item.policyVersion) {
        const doneAt = new Date()
        await prisma.$transaction([
          prisma.mediaEntitlementOutbox.updateMany({
            where: { id: item.id, leaseToken: item.leaseToken },
            data: {
              status: 'delivered',
              leaseToken: null,
              leaseUntil: null,
              lastError: null,
              deliveredAt: doneAt,
            },
          }),
          prisma.mediaEntitlementOutbox.updateMany({
            where: { passId: item.passId, eventType: 'policy_sync', status: 'pending' },
            data: { nextAttemptAt: doneAt },
          }),
        ])
        notifyMediaEntitlementWorkers()
        return
      }
    }

    const isPolicySync = item.eventType === 'policy_sync' || item.eventType === 'provision_and_sync'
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
      const remoteApplied = Number(reply.appliedPolicyVersion ?? -1)
      const remoteDesired = Number(reply.desiredPolicyVersion ?? remoteApplied)
      const remoteDigest = typeof reply.appliedPolicyDigest === 'string' ? reply.appliedPolicyDigest : ''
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
              'media-core policyVersion ahead of MoNexus (possible backup restore drift); marking outbox failed for reconciliation',
            )
            await prisma.mediaEntitlementOutbox.updateMany({
              where: { id: item.id, leaseToken: item.leaseToken },
              data: {
                status: 'failed',
                leaseToken: null,
                leaseUntil: null,
                lastError: 'POLICY_VERSION_BEHIND_REMOTE',
              },
            })
            return
          }
        } else if (remoteApplied < item.policyVersion) {
          throw new MediaCoreTransportError('POLICY_NOT_APPLIED', '媒体服务跳过未应用的策略版本')
        } else if (remoteApplied === item.policyVersion && expectedDigest && remoteDigest !== expectedDigest) {
          logger.error(
            {
              outboxId: item.id,
              passId: item.passId,
              policyVersion: item.policyVersion,
              expectedDigest,
              remoteDigest,
            },
            'media-core same policyVersion has divergent policy digest (backup restore drift); marking outbox failed',
          )
          await prisma.mediaEntitlementOutbox.updateMany({
            where: { id: item.id, leaseToken: item.leaseToken },
            data: {
              status: 'failed',
              leaseToken: null,
              leaseUntil: null,
              lastError: 'POLICY_DIGEST_MISMATCH_REMOTE',
            },
          })
          return
        }
      } else if (remoteApplied < item.policyVersion) {
        throw new MediaCoreTransportError('POLICY_VERSION_MISMATCH', '媒体服务回执策略版本低于预期')
      }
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
    await prisma.mediaEntitlementOutbox.updateMany({
      where: { id: item.id, leaseToken: item.leaseToken },
      data: {
        status: exhausted ? 'failed' : 'pending',
        leaseToken: null,
        leaseUntil: null,
        lastError: (permanentDrift ? 'POLICY_DIGEST_MISMATCH_REMOTE' : code).slice(0, 64),
      },
    })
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
