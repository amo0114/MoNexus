import { randomUUID } from 'node:crypto'
import type { FulfillmentJob, Prisma } from '@prisma/client'
import type {
  ExternalFulfillmentAdapter,
  FulfillmentCommand,
  FulfillmentProvider,
  RemoteObservation,
} from '../../extension-contracts/fulfillment.js'
import { config } from '../../config/index.js'
import { badRequest, HttpError } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { publishWorkerWakeup, registerWorkerWakeupHandler } from '../../lib/workerWakeup.js'
import { HTTP_PROVIDER_PATTERN, isHttpFulfillmentProvider } from '../../lib/httpFulfillment.js'
import { deliveryFieldsSchema } from '../../lib/deliveryFields.js'
import { observeHttpFulfillment } from './http/protocol.js'
import { resolveHttpJobTarget } from './http/runtime.js'
import { getFulfillmentProvider, listFulfillmentProviders } from './registry.js'
import { deliverExternalResultInTx, refundUndeliveredExternalOrderInTx } from './apply.js'
import { recordLifecycle } from '../orders/metrics.js'

type Tx = Prisma.TransactionClient

/**
 * Core fulfillment engine for providers that implement only
 * `ExternalFulfillmentAdapter`. One FulfillmentJob per order, created in the
 * order transaction. Workers claim a row lease (Order → Job lock order), call
 * the adapter outside any transaction, then apply the observation under the
 * Order lock with a lease-token CAS. Work is distributed by row claims, so the
 * tick does not take a CronLease (same as the merchant provision cron).
 */

const LEASE_MS = 60_000
const RETRY_DELAYS_MS = [30_000, 120_000, 600_000]
const RECONCILE_COOLDOWN_MS = 5 * 60_000
export const HTTP_ACCEPTED_PROCESSING_LIMIT_MS = 30 * 60_000
const LOCAL_CONFIG_UNAVAILABLE = Symbol('local fulfillment revision unavailable')
const DEFAULT_MAX_ATTEMPTS = 3
const BATCH_LIMIT = 20
const INTERVAL_MS = 30_000

function retryDelayMs(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1]
}

function commandOf(job: FulfillmentJob): FulfillmentCommand {
  return {
    providerId: job.providerId,
    operationKey: job.operationKey,
    orderId: job.orderId,
    sku: job.skuSnapshot,
    input: (job.inputSnapshot as Record<string, unknown> | null) ?? {},
  }
}

type Claimed = FulfillmentJob & { leaseToken: string; mode: 'execute' | 'query' | 'cancel' }

async function claimJob(jobId: number): Promise<Claimed | null> {
  return prisma.$transaction(async tx => {
    const peek = await tx.fulfillmentJob.findUnique({ where: { id: jobId }, select: { orderId: true } })
    if (!peek) return null
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${peek.orderId} FOR UPDATE`
    await tx.$queryRaw`SELECT "id" FROM "FulfillmentJob" WHERE "id" = ${jobId} FOR UPDATE`
    const job = await tx.fulfillmentJob.findUnique({ where: { id: jobId } })
    const now = new Date()
    if (!job || (job.status !== 'pending' && job.status !== 'needs_reconcile')) return null
    if (job.nextAttemptAt > now || (job.leaseUntil && job.leaseUntil > now)) return null
    const http = isHttpFulfillmentProvider(job.providerId)
    const adapter = http ? undefined : getFulfillmentProvider(job.providerId)?.jobAdapter
    if (!http && !adapter) return null

    const order = await tx.order.findUniqueOrThrow({ where: { id: job.orderId }, select: { status: true } })
    const orderTerminal = order.status === 'refunded' || order.status === 'closed'
    if (job.status === 'pending' && (orderTerminal || job.cancelRequested)) {
      // Never dispatched → nothing remote can exist. Otherwise converge by query/cancel.
      await tx.fulfillmentJob.update({
        where: { id: job.id },
        data: job.attempts === 0
          ? { status: 'cancelled', cancelRequested: true, completedAt: now, note: 'cancelled before first dispatch' }
          : { status: 'needs_reconcile', cancelRequested: true, nextAttemptAt: now },
      })
      if (job.attempts === 0) return null
      job.status = 'needs_reconcile'
      job.cancelRequested = true
    }

    const mayExecute = job.status === 'pending' && job.attempts < job.maxAttempts && !job.remoteAcceptedAt
    const mode = mayExecute ? 'execute' : job.cancelRequested && (http || adapter?.cancel) ? 'cancel' : 'query'
    const attempts = mode === 'execute' ? job.attempts + 1 : job.attempts
    const leaseToken = randomUUID()
    await tx.fulfillmentJob.update({
      where: { id: job.id },
      data: {
        attempts,
        ...(!mayExecute && job.status === 'pending' && !job.remoteAcceptedAt ? { status: 'needs_reconcile' } : {}),
        leaseToken,
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        // Pre-write the backoff so a crash mid-call cannot tight-loop.
        nextAttemptAt: new Date(now.getTime() + (mode === 'execute' ? retryDelayMs(attempts) : RECONCILE_COOLDOWN_MS)),
      },
    })
    return { ...job, attempts, leaseToken, mode }
  })
}

async function observe(claimed: Claimed): Promise<RemoteObservation | typeof LOCAL_CONFIG_UNAVAILABLE> {
  if (isHttpFulfillmentProvider(claimed.providerId)) {
    const [revision, order] = await Promise.all([
      prisma.integrationConfigRevision.findUnique({ where: { id: claimed.configRevisionId! } }),
      prisma.order.findUniqueOrThrow({ where: { id: claimed.orderId }, select: { deliveryFieldsSnapshot: true } }),
    ])
    let target
    try {
      target = resolveHttpJobTarget(claimed.providerId, revision)
    } catch {
      return LOCAL_CONFIG_UNAVAILABLE
    }
    const fields = deliveryFieldsSchema.safeParse(order.deliveryFieldsSnapshot ?? [])
    if (!fields.success) return { kind: 'unknown', code: 'DELIVERY_SNAPSHOT_INVALID' }
    const { operationKey, sku, input } = commandOf(claimed)
    if (claimed.mode === 'execute') {
      return observeHttpFulfillment(target, { op: 'execute', operationKey, sku, input, deliveryKeys: fields.data.map(field => field.key) }, fields.data)
    }
    const op = claimed.mode === 'cancel' && target.settings.supportsCancel ? 'cancel' : 'query'
    return observeHttpFulfillment(target, { op, operationKey }, fields.data)
  }
  const adapter = getFulfillmentProvider(claimed.providerId)?.jobAdapter
  if (!adapter) return { kind: 'unknown', code: 'ADAPTER_UNAVAILABLE' }
  const command = commandOf(claimed)
  try {
    if (claimed.mode === 'execute') return await adapter.execute(command)
    if (claimed.mode === 'cancel') return await adapter.cancel!(command)
    return await adapter.query(command)
  } catch (err) {
    logger.warn({ err, jobId: claimed.id, providerId: claimed.providerId }, 'fulfillment adapter call failed')
    return { kind: 'unknown', code: 'ADAPTER_EXCEPTION' }
  }
}

async function applyObservation(claimed: Claimed, result: Awaited<ReturnType<typeof observe>>): Promise<string> {
  const configurationUnavailable = result === LOCAL_CONFIG_UNAVAILABLE
  const observation: RemoteObservation = configurationUnavailable
    ? { kind: 'unknown', code: 'CONFIG_UNAVAILABLE' }
    : result
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${claimed.orderId} FOR UPDATE`
    await tx.$queryRaw`SELECT "id" FROM "FulfillmentJob" WHERE "id" = ${claimed.id} FOR UPDATE`
    const job = await tx.fulfillmentJob.findUnique({ where: { id: claimed.id } })
    // Stale worker (lease lost / re-claimed): its observation must not write.
    if (!job || job.leaseToken !== claimed.leaseToken) return 'stale'
    const order = await tx.order.findUniqueOrThrow({ where: { id: job.orderId } })
    const release = { leaseToken: null, leaseUntil: null }
    // A cancel request that lost the race to a real remote success still
    // delivers while the order is open; only a refunded/closed order cannot.
    const deliverable = order.status === 'pending' || order.status === 'processing'

    if (observation.kind === 'succeeded') {
      const evidence = (observation.evidence ?? {}) as Prisma.InputJsonValue
      await tx.fulfillmentJob.update({
        where: { id: job.id },
        data: {
          ...release, status: 'succeeded', evidence, completedAt: new Date(), lastError: null,
          ...(deliverable ? {} : { note: `remote succeeded after order ${order.status}; operator must revoke remotely` }),
        },
      })
      if (!deliverable) {
        logger.error({ jobId: job.id, orderId: job.orderId }, 'fulfillment succeeded after refund; manual remote revoke required')
        return 'succeeded_after_refund'
      }
      await deliverExternalResultInTx(tx, {
        orderId: job.orderId,
        action: { start: `system.${job.providerId}.start`, deliver: `system.${job.providerId}.deliver` },
        startNote: '正在开通',
        publicNote: '已开通',
        internalNote: `operation=${job.operationKey}`,
        deliveryContent: observation.delivery.content,
        deliveryStructuredContent: observation.delivery.structuredContent,
        ...(observation.delivery.expiresAt !== undefined ? { expiresAtOverride: observation.delivery.expiresAt } : {}),
        captureReason: `外部开通成功扣款: #${job.orderId}`,
      })
      return 'delivered'
    }

    if (observation.kind === 'failed_without_effect' || observation.kind === 'cancelled_before_effect') {
      const code = observation.kind === 'failed_without_effect' ? observation.code : 'CANCELLED_BEFORE_EFFECT'
      await tx.fulfillmentJob.update({
        where: { id: job.id },
        data: {
          ...release, status: observation.kind === 'failed_without_effect' ? 'failed' : 'cancelled',
          lastError: code.slice(0, 64), completedAt: new Date(),
          ...(observation.evidence ? { evidence: observation.evidence as Prisma.InputJsonObject } : {}),
        },
      })
      if ((order.status === 'pending' || order.status === 'processing')
        && !await tx.deliveryRecord.findUnique({ where: { orderId: order.id }, select: { id: true } })) {
        await refundUndeliveredExternalOrderInTx(tx, order, {
          action: `system.${job.providerId}.failed_refund`,
          publicNote: '开通失败，积分已退回',
          internalNote: code,
          releaseReason: `外部开通失败退款: #${order.id} (${code})`,
        })
        await getFulfillmentProvider(job.providerId)?.onUndeliveredRefundInTx?.(tx, job.orderId)
        return 'refunded'
      }
      await getFulfillmentProvider(job.providerId)?.onUndeliveredRefundInTx?.(tx, job.orderId)
      return order.status === 'refunded' ? 'refunded' : 'failure_recorded'
    }

    // processing / unknown / not_found: points stay held.
    const now = new Date()
    let code = observation.kind === 'unknown' ? observation.code : observation.kind.toUpperCase()
    // Keep the locally actionable queue code reserved for failed local resolution.
    if (code === 'CONFIG_UNAVAILABLE' && !configurationUnavailable) code = 'REMOTE_CONFIG_UNAVAILABLE'
    const attempts = configurationUnavailable && claimed.mode === 'execute' ? job.attempts - 1 : job.attempts
    const http = isHttpFulfillmentProvider(job.providerId)
    const firstProcessing = http && observation.kind === 'processing' && job.remoteAcceptedAt === null
    const newlyAccepted = claimed.mode === 'execute' && firstProcessing
    const acceptedNeedsReview = claimed.mode === 'query' && job.remoteAcceptedAt !== null
      && (observation.kind !== 'processing'
        || now.getTime() - job.remoteAcceptedAt.getTime() >= HTTP_ACCEPTED_PROCESSING_LIMIT_MS)
    const attemptLimitReached = job.remoteAcceptedAt === null && !newlyAccepted && attempts >= job.maxAttempts
    const immediateReconcile = observation.kind === 'unknown' && observation.needsReconcile === true
    const exhausted = job.status === 'needs_reconcile' || job.cancelRequested || attemptLimitReached || acceptedNeedsReview || immediateReconcile
    const cooldown = configurationUnavailable || (exhausted && http)
      ? RECONCILE_COOLDOWN_MS
      : observation.kind === 'processing' ? observation.retryAfterMs : undefined
    await tx.fulfillmentJob.update({
      where: { id: job.id },
      data: {
        ...release,
        attempts,
        lastError: code.slice(0, 64),
        ...(exhausted ? { status: 'needs_reconcile' } : {}),
        ...(firstProcessing ? { remoteAcceptedAt: now } : {}),
        ...(cooldown != null ? { nextAttemptAt: new Date(now.getTime() + cooldown) } : {}),
      },
    })
    return exhausted ? 'reconcile' : 'retry'
  })
}

/** Claim, call the adapter and apply one step. Safe to call from any instance. */
export async function processFulfillmentJob(jobId: number): Promise<string> {
  const claimed = await claimJob(jobId)
  if (!claimed) return 'skipped'
  const result = await observe(claimed)
  const outcome = await applyObservation(claimed, result)
  if (outcome === 'delivered') {
    try {
      await getFulfillmentProvider(claimed.providerId)?.afterOrderDelivered?.(claimed.orderId)
    } catch (err) {
      logger.warn({ err, jobId: claimed.id, orderId: claimed.orderId }, 'afterOrderDelivered hook failed')
    }
  } else if (outcome === 'refunded' || outcome === 'failure_recorded') {
    try {
      await getFulfillmentProvider(claimed.providerId)?.afterOrderRefunded?.(claimed.orderId)
    } catch (err) {
      logger.warn({ err, jobId: claimed.id, orderId: claimed.orderId }, 'afterOrderRefunded hook failed')
    }
  }
  recordLifecycle('fulfillment', result === LOCAL_CONFIG_UNAVAILABLE ? 'config_unavailable' : outcome)
  return outcome
}

export async function runFulfillmentJobBatch(now: Date = new Date(), mayClaim: () => boolean = () => true): Promise<number> {
  const staticIds = listFulfillmentProviders().filter(provider => provider.jobAdapter).map(provider => provider.id)
  const due = await prisma.$queryRaw<Array<{ id: number }>>`
    SELECT "id" FROM "FulfillmentJob"
    WHERE "status" IN ('pending', 'needs_reconcile')
      AND "nextAttemptAt" <= ${now}
      AND ("leaseUntil" IS NULL OR "leaseUntil" <= ${now})
      AND ("providerId" = ANY(${staticIds}::text[]) OR "providerId" COLLATE "C" ~ ${HTTP_PROVIDER_PATTERN.source})
    ORDER BY "nextAttemptAt", "id" LIMIT ${BATCH_LIMIT}`
  const outcomes = await Promise.all(due.map(async ({ id }) => {
    if (!mayClaim()) return false
    try {
      return (await processFulfillmentJob(id)) !== 'skipped'
    } catch {
      recordLifecycle('fulfillment', 'error')
      logger.error({ jobId: id }, 'fulfillment job writeback failed; continuing batch')
      return false
    }
  }))
  return outcomes.filter(Boolean).length
}

let timer: NodeJS.Timeout | null = null
let running: Promise<void> | null = null
let queued = false
let unregisterWakeup: (() => void) | null = null

export function kickFulfillmentJobs(): void {
  if (!timer) return
  if (running) {
    queued = true
    return
  }
  running = runFulfillmentJobBatch(new Date(), () => timer !== null)
    .then(() => undefined)
    .catch(() => { logger.error('fulfillment job batch failed') })
    .finally(() => {
      running = null
      if (queued) {
        queued = false
        kickFulfillmentJobs()
      }
    })
}

/** Post-commit hint safe to call from both `api` and `worker` processes. */
export function notifyFulfillmentWorkers(): void {
  kickFulfillmentJobs()
  publishWorkerWakeup('fulfillment')
}

export function startFulfillmentJobEngine(): void {
  if (timer || config.nodeEnv === 'test' || config.processRole === 'api') return
  unregisterWakeup = registerWorkerWakeupHandler('fulfillment', kickFulfillmentJobs)
  timer = setInterval(kickFulfillmentJobs, INTERVAL_MS)
  timer.unref?.()
  kickFulfillmentJobs()
  logger.info({ intervalMs: INTERVAL_MS }, 'fulfillment job engine started')
}

export async function stopFulfillmentJobEngine(): Promise<void> {
  unregisterWakeup?.()
  unregisterWakeup = null
  if (timer) clearInterval(timer)
  timer = null
  queued = false
  await running
}

/** Wrap an adapter into a registrable provider backed by the core job engine. */
export function createJobFulfillmentProvider(adapter: ExternalFulfillmentAdapter): FulfillmentProvider {
  type Prepared = Record<string, unknown>
  type Target = { sku: string; input: Record<string, unknown> }
  return {
    id: adapter.id,
    label: adapter.label,
    jobAdapter: adapter,
    ...createFulfillmentJobHooks(adapter.id),
    checkout: {
      async preview() {
        return adapter.isConfigured() ? {} : { unpurchasableReason: `${adapter.label} 暂不可用` }
      },
      async prepare({ userId, offer, extensionInput }): Promise<Prepared> {
        if (!adapter.isConfigured()) throw badRequest(`${adapter.label} 暂不可用，请稍后再试`)
        return adapter.prepare ? adapter.prepare({ userId, offer, extensionInput }) : {}
      },
      async validateInTx(_tx, { offer, prepared }): Promise<Target> {
        if (offer.deliveryMode !== 'manual_service') throw badRequest('外部开通商品履约模式配置错误，请联系管理员')
        if (!offer.externalSku) throw badRequest('外部开通商品未配置 externalSku')
        return { sku: offer.externalSku, input: prepared as Prepared }
      },
      async createTaskInTx(tx, { orderId, offer, target }) {
        const { sku, input } = target as Target
        // The SKU is the irreversible contract: lock and re-check the binding.
        const recheck = await tx.$queryRaw<Array<{ externalIntegration: string | null; externalSku: string | null; autoProvision: boolean }>>`
          SELECT "externalIntegration", "externalSku", "autoProvision" FROM "Offer" WHERE "id" = ${offer.id} FOR NO KEY UPDATE`
        if (recheck.length === 0 || recheck[0].externalIntegration !== adapter.id
          || recheck[0].externalSku !== sku || recheck[0].autoProvision) {
          throw new HttpError(409, 'CHECKOUT_CHANGED', '商品信息已变化，请重新确认')
        }
        await tx.fulfillmentJob.create({
          data: {
            orderId,
            providerId: adapter.id,
            operationKey: `MN-${adapter.id}-${orderId}`,
            skuSnapshot: sku,
            inputSnapshot: input as Prisma.InputJsonValue,
            maxAttempts: DEFAULT_MAX_ATTEMPTS,
          },
        })
        return notifyFulfillmentWorkers
      },
    },
  }
}

export function createFulfillmentJobHooks(providerId: string): Pick<FulfillmentProvider,
  'onOrderRefundedInTx' | 'assessCancellationInTx' | 'afterCancellationAssessed' | 'afterOrderRefunded' | 'isProvisionPending'> {
  return {
    async onOrderRefundedInTx(tx: Tx, orderId) {
      const job = await tx.fulfillmentJob.findUnique({ where: { orderId } })
      if (!job || job.providerId !== providerId) return
      if (job.status !== 'pending' && job.status !== 'needs_reconcile') return
      const leaseActive = job.leaseUntil != null && job.leaseUntil > new Date()
      if (job.status === 'pending' && job.attempts === 0 && !leaseActive) {
        await tx.fulfillmentJob.update({
          where: { id: job.id },
          data: { status: 'cancelled', cancelRequested: true, completedAt: new Date(), note: 'order refunded before dispatch' },
        })
        return
      }
      // Possibly dispatched: never assume nothing happened; cancel or query to converge.
      await tx.fulfillmentJob.update({
        where: { id: job.id },
        data: { cancelRequested: true, ...(leaseActive ? {} : { status: 'needs_reconcile', nextAttemptAt: new Date() }) },
      })
    },
    async assessCancellationInTx(tx: Tx, orderId) {
      const job = await tx.fulfillmentJob.findUnique({ where: { orderId } })
      if (!job || job.providerId !== providerId) return null
      if (job.status === 'succeeded') return 'already_executed'
      // failed = adapter proved no effect; cancelled = blocked before any effect.
      if (job.status === 'failed' || job.status === 'cancelled') return 'safe_to_finalize'
      // claimJob locks the Order first, so with the Order held here no claim can
      // be mid-flight; attempts > 0 is the only sign a dispatch may have happened.
      if (job.status === 'pending' && job.attempts === 0) {
        await tx.fulfillmentJob.update({
          where: { id: job.id },
          data: { status: 'cancelled', cancelRequested: true, completedAt: new Date(), note: 'cancelled before dispatch' },
        })
        return 'safe_to_finalize'
      }
      const leaseActive = job.leaseUntil != null && job.leaseUntil > new Date()
      await tx.fulfillmentJob.update({
        where: { id: job.id },
        data: { cancelRequested: true, ...(leaseActive ? {} : { status: 'needs_reconcile', nextAttemptAt: new Date() }) },
      })
      return 'reconcile_required'
    },
    async afterCancellationAssessed(orderId) {
      const job = await prisma.fulfillmentJob.findUnique({ where: { orderId }, select: { id: true, providerId: true, status: true } })
      if (job?.providerId === providerId && job.status === 'needs_reconcile') notifyFulfillmentWorkers()
    },
    async afterOrderRefunded(orderId) {
      const job = await prisma.fulfillmentJob.findUnique({ where: { orderId }, select: { id: true, providerId: true, status: true } })
      if (job?.providerId === providerId && job.status === 'needs_reconcile') notifyFulfillmentWorkers()
    },
    async isProvisionPending(orderId) {
      const job = await prisma.fulfillmentJob.findUnique({ where: { orderId }, select: { providerId: true, status: true } })
      return job?.providerId === providerId && job.status === 'pending'
    },
  }
}
