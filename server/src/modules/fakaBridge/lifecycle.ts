import { withFakaTask, withFakaTaskInBatch } from '../../lib/runtimeSettings/fakaBridge.js'
import { fakaBridgeConfig, fakaMountedInTx, requireFakaMountedInTx } from '../../lib/runtimeSettings/fakaBridge.js'
import { grantForOrderInTx } from '../trafficReset/benefits.js'
import {
  notifyMediaGiftEligibilityWorker,
  scheduleMediaGiftCheckIfTelegramBoundInTx,
} from '../../lib/mediaGiftEligibilityHook.js'
/**
 * FakaBridge refund + revoke + reconcile hooks.
 * Keep side-effects out of order state machine transactions where possible;
 * revoke is scheduled in-tx, executed async by worker/cron.
 */
import type { FakaBridgeTask, Prisma } from '@prisma/client'
import type { CancellationAssessment } from '../../extension-contracts/fulfillment.js'
import { prisma } from '../../lib/prisma.js'
import { logger } from '../../lib/logger.js'
import {
  callFakaOrderRevoke,
  callFakaOrderStatus,
  fakaRemoteOrderNoMatches,
  isFakaBridgeConfigured,
  type FakaBridgeClientOptions,
} from '../../lib/fakaBridge/client.js'
import { classifyFakaRemoteStatus } from '../../lib/fakaBridge/errors.js'
import { fakaReconcileTotal, fakaRevokeTotal } from '../../lib/metrics.js'
import { deliverExternalResultInTx, refundUndeliveredExternalOrderInTx } from '../fulfillment/apply.js'
import { config } from '../../config/index.js'
import { isLeaseExpiredUtc, readTaskScheduleUtc } from '../../lib/fakaBridge/scheduleUtc.js'
import { parseFakaExpiredAt } from '../../lib/fakaBridge/expiredAt.js'
import { buildFakaDeliveryPayload, subscriptionFromPaidBody } from '../../lib/fakaBridge/subscriptionResult.js'
import type { FakaSubscriptionResult } from '../../lib/fakaBridge/types.js'
import { callPaidTask, invalidatePaidSnapshot, paidEvidenceMatches, paidExpiry, paidProof, paidSubscription, sameTaskIdentity,
  taskIdentity, type TaskIdentity } from './paidTask.js'
import type { PaidResetResult } from '../../lib/fakaBridge/paidResetV2.js'

type Tx = Prisma.TransactionClient

const MAX_REVOKE_ATTEMPTS = 5
/** Cooldown after order_no mismatch / intermediate park (status probes). */
const RECONCILE_COOLDOWN_MS = 5 * 60 * 1000
/** Backoff after failed revoke attempt n (1-based attempt already incremented). */
const REVOKE_BACKOFF_MS = [60_000, 300_000, 900_000, 900_000, 1_800_000]

function revokeBackoffMs(attempts: number): number {
  const idx = Math.min(Math.max(attempts, 1), REVOKE_BACKOFF_MS.length) - 1
  return REVOKE_BACKOFF_MS[idx] ?? REVOKE_BACKOFF_MS[REVOKE_BACKOFF_MS.length - 1]
}

/** Shared with worker tests via __setFakaClientOverridesForTests. */
let testClientOverrides: FakaBridgeClientOptions | undefined

export function __setFakaLifecycleClientOverridesForTests(
  overrides?: FakaBridgeClientOptions
): void {
  testClientOverrides = overrides
}

function clientOverrides(): FakaBridgeClientOptions {
  return testClientOverrides ?? {}
}

function hasClientCredentials(): boolean {
  if (testClientOverrides?.url && testClientOverrides?.secret) return true
  return isFakaBridgeConfigured(clientOverrides())
}

/**
 * Call inside the same transaction that transitions an order to refunded.
 * Caller MUST already hold Order FOR UPDATE (lock order: Order → Task).
 *
 * Hard-cancel is only safe when the task has never been claimed (attempts === 0)
 * and has no active lease — lease alone is NOT proof of "never dispatched"
 * (clearLeaseKeepPending clears lease after intermediate/uncertain HTTP).
 *
 * - pending + attempts===0 + idle lease → hard cancel (never dispatched)
 * - pending + active lease → cancelRequested (HTTP may be in flight)
 * - pending + attempts>0 (lease idle) → needs_reconcile + cancelRequested
 * - needs_reconcile / succeeded / failed-with-trade → cancelRequested (+ revoke if opened)
 */
export async function onFakaOrderRefundedInTx(tx: Tx, orderId: number): Promise<void> {
  const task = await tx.fakaBridgeTask.findUnique({ where: { orderId } })
  if (!task) return
  await requireFakaMountedInTx(tx)

  const leaseExpired = await isLeaseExpiredUtc(tx, task.id)
  const inFlight = task.status === 'pending' && !leaseExpired
  if (task.protocolVersion === 2) {
    if (task.revokeStatus === 'succeeded') return
    await tx.fakaBridgeTask.update({ where: { id: task.id }, data: {
      cancelRequested: true, revokeStatus: 'pending', nextAttemptAt: new Date(),
      ...(!leaseExpired ? {} : { status: 'needs_reconcile', leaseToken: null, leaseUntil: null }),
      reconcileNote: 'paid reset refund: require stable-target revoke tombstone',
    } })
    return
  }
  // attempts is incremented at claim; any prior claim means remote may have been called
  // (even after clearLeaseKeepPending left lease empty).
  const mayHaveDispatched = task.attempts > 0

  if (task.status === 'pending') {
    if (inFlight) {
      await tx.fakaBridgeTask.update({
        where: { id: task.id },
        data: {
          cancelRequested: true,
          lastError: 'ORDER_REFUNDED',
          reconcileNote:
            'cancel_requested: refund while provision lease active; worker will revoke if opened',
        },
      })
      return
    }
    if (mayHaveDispatched) {
      // Intermediate/uncertain path cleared lease but HTTP may already have hit Xboard.
      await tx.fakaBridgeTask.update({
        where: { id: task.id },
        data: {
          status: 'needs_reconcile',
          cancelRequested: true,
          lastError: 'ORDER_REFUNDED',
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt: new Date(),
          reconcileNote:
            'cancel_requested: refund after possible dispatch (attempts>0, lease idle); probe before terminal',
        },
      })
      return
    }
    await tx.fakaBridgeTask.update({
      where: { id: task.id },
      data: {
        status: 'cancelled',
        cancelRequested: true,
        completedAt: new Date(),
        lastError: 'ORDER_REFUNDED',
        leaseToken: null,
        leaseUntil: null,
        reconcileNote: 'cancelled: order refunded before any claim/dispatch',
      },
    })
    return
  }

  if (
    task.status === 'succeeded' ||
    task.status === 'needs_reconcile' ||
    (task.status === 'failed' && task.xboardTradeNo)
  ) {
    if (task.revokeStatus === 'succeeded' || task.revokeStatus === 'skipped') return
    // needs_reconcile may still be intermediate remotely — mark cancel + keep reconciling;
    // revoke only once we know remote opened (or already succeeded).
    if (task.status === 'needs_reconcile' && !task.xboardTradeNo) {
      await tx.fakaBridgeTask.update({
        where: { id: task.id },
        data: {
          cancelRequested: true,
          lastError: 'ORDER_REFUNDED',
          nextAttemptAt: new Date(),
          reconcileNote: 'cancel_requested: refund while needs_reconcile; probe before revoke',
        },
      })
      return
    }
    await tx.fakaBridgeTask.update({
      where: { id: task.id },
      data: {
        revokeStatus: 'pending',
        lastRevokeError: null,
        // `nextAttemptAt` is shared with provision retries. A newly queued revoke
        // must be due now instead of inheriting an old provision backoff.
        nextAttemptAt: new Date(),
        cancelRequested: true,
      },
    })
  }
}

/**
 * Pre-refund cancellation verdict (Order locked by the caller). Claims lock the
 * Order first and re-check `cancelRequested` before dispatch, so attempts = 0
 * here proves nothing reached Xboard. Otherwise the revoke tombstone is the
 * durable cancel: its success refunds a still-pending order (processFakaRevokeTask).
 */
export async function assessFakaCancellationInTx(tx: Tx, orderId: number): Promise<CancellationAssessment | null> {
  const task = await tx.fakaBridgeTask.findUnique({ where: { orderId } })
  if (!task) return null
  if (!await fakaMountedInTx(tx)) return 'unsupported'
  if (task.status === 'succeeded') return 'already_executed'
  if (task.status === 'cancelled' || (task.status === 'failed' && task.revokeStatus === 'succeeded')) return 'safe_to_finalize'
  if (task.status === 'pending' && task.attempts === 0) {
    await tx.fakaBridgeTask.update({
      where: { id: task.id },
      data: {
        status: 'cancelled', cancelRequested: true, completedAt: new Date(), lastError: 'ORDER_CANCELLED',
        leaseToken: null, leaseUntil: null, reconcileNote: 'cancelled: order cancelled before any claim/dispatch',
      },
    })
    return 'safe_to_finalize'
  }
  const leaseExpired = await isLeaseExpiredUtc(tx, task.id)
  const inFlight = task.status === 'pending' && !leaseExpired
  await tx.fakaBridgeTask.update({
    where: { id: task.id },
    data: {
      cancelRequested: true,
      // An in-flight worker sees cancelRequested on its result and queues the revoke itself.
      ...(inFlight ? {} : {
        status: 'needs_reconcile', revokeStatus: 'pending', lastRevokeError: null,
        leaseToken: null, leaseUntil: null, nextAttemptAt: new Date(),
      }),
      reconcileNote: 'cancel_requested: order cancellation after possible dispatch; revoke tombstone before refund',
    },
  })
  return 'reconcile_required'
}

/** Post-commit kick for pending revokes. */
export function scheduleFakaRevokeAttempt(taskId: number): void {
  if (config.nodeEnv === 'test') return
  setImmediate(() => {
    void processFakaRevokeTask(taskId).catch(err => {
      logger.error({ err, taskId, component: 'fakaBridge' }, 'FakaBridge revoke attempt failed')
    })
  })
}

export async function processFakaRevokeTask(taskId: number): Promise<'succeeded' | 'failed' | 'skipped'> {
  return withFakaTask(taskId, () => processBoundFakaRevokeTask(taskId))
}
async function processBoundFakaRevokeTask(taskId: number): Promise<'succeeded' | 'failed' | 'skipped'> {
  if (!hasClientCredentials()) {
    fakaRevokeTotal.inc({ outcome: 'skipped' })
    return 'skipped'
  }

  const now = new Date()
  const claimed = await prisma.$transaction(async tx => {
    const peek = await tx.fakaBridgeTask.findUnique({ where: { id: taskId } })
    if (!peek || peek.revokeStatus !== 'pending') return null
    const peekSched = await readTaskScheduleUtc(tx, taskId)
    // Honour nextAttemptAt backoff (UTC) and lease
    if (!peekSched?.leaseExpired || !peekSched.nextAttemptDue) return null
    // Order → Task lock order (matches refund path)
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${peek.orderId} FOR UPDATE`
    if (!await fakaMountedInTx(tx)) return null
    const task = await tx.fakaBridgeTask.findUnique({ where: { id: taskId } })
    if (!task || task.revokeStatus !== 'pending') return null
    const lockedSched = await readTaskScheduleUtc(tx, taskId)
    if (!lockedSched?.leaseExpired || !lockedSched.nextAttemptDue) return null
    const leaseToken = `revoke-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const attempts = task.revokeAttempts + 1
    await tx.fakaBridgeTask.update({
      where: { id: taskId },
      data: {
        revokeAttempts: attempts,
        leaseToken,
        leaseUntil: new Date(now.getTime() + fakaBridgeConfig().timeoutMs + 20_000),
        // Pre-write backoff so crash mid-HTTP does not tight-loop
        nextAttemptAt: new Date(now.getTime() + revokeBackoffMs(attempts)),
      },
    })
    return {
      id: task.id,
      orderId: task.orderId,
      ...taskIdentity(task),
      resultVersion: task.resultVersion,
      revokeAttempts: attempts,
      leaseToken,
    }
  })

  if (!claimed) {
    fakaRevokeTotal.inc({ outcome: 'skipped' })
    return 'skipped'
  }

  const task = claimed
  const attempts = claimed.revokeAttempts

  if (task.protocolVersion === 2) return processPaidRevokeClaim(claimed)

  const result = await callFakaOrderRevoke(
    task.requestOrderNo,
    `MoNexus order #${task.orderId} cancelled/refunded`,
    clientOverrides()
  )

  if (result.ok && result.body && result.body.success === true) {
    // Must bind revoke response to this task's requestOrderNo — never mark succeeded on mismatch.
    if (!fakaRemoteOrderNoMatches(result.body, task.requestOrderNo)) {
      const exhausted = attempts >= MAX_REVOKE_ATTEMPTS
      await prisma.fakaBridgeTask.updateMany({
        where: { id: taskId, leaseToken: claimed.leaseToken, revokeStatus: 'pending' },
        data: exhausted
          ? {
              revokeStatus: 'failed',
              lastRevokeError: 'FAKA_ORDER_NO_MISMATCH',
              leaseToken: null,
              leaseUntil: null,
              reconcileNote: `revoke order_no mismatch after ${attempts} attempts (expected ${task.requestOrderNo}); admin intervention required`,
            }
          : {
              lastRevokeError: 'FAKA_ORDER_NO_MISMATCH',
              leaseToken: null,
              leaseUntil: null,
              nextAttemptAt: new Date(Date.now() + revokeBackoffMs(attempts)),
              reconcileNote: `revoke order_no mismatch (expected ${task.requestOrderNo}); backoff then retry ${attempts}/${MAX_REVOKE_ATTEMPTS}`,
            },
      })
      fakaRevokeTotal.inc({ outcome: 'failed' })
      logger.warn(
        { taskId, orderId: task.orderId, expected: task.requestOrderNo, attempts, exhausted },
        exhausted
          ? 'FakaBridge revoke order_no mismatch exhausted; marked failed'
          : 'FakaBridge revoke order_no mismatch; backoff scheduled'
      )
      return 'failed'
    }
    const remoteTradeNo = result.body.trade_no != null ? String(result.body.trade_no) : null
    const expiredUser = result.body.expired_user
    const applied = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${task.orderId} FOR UPDATE`
      const current = await tx.fakaBridgeTask.findUnique({ where: { id: taskId } })
      if (!current || current.leaseToken !== claimed.leaseToken || current.revokeStatus !== 'pending') return false
      // A task still unresolved locally becomes terminal: the remote row is revoked.
      const unresolved = current.status === 'pending' || current.status === 'needs_reconcile'
      await tx.fakaBridgeTask.update({
        where: { id: taskId },
        data: {
          revokeStatus: 'succeeded',
          revokedAt: new Date(),
          lastRevokeError: null,
          leaseToken: null,
          leaseUntil: null,
          ...(unresolved
            ? {
                status: remoteTradeNo ? 'succeeded' : 'cancelled',
                xboardTradeNo: remoteTradeNo ?? current.xboardTradeNo,
                completedAt: current.completedAt ?? new Date(),
              }
            : {}),
          reconcileNote: expiredUser
            ? 'revoke: xboard user expired'
            : 'revoke: marked revoked (user not expired or already inactive)',
        },
      })
      const order = await tx.order.findUniqueOrThrow({ where: { id: task.orderId } })
      if (order.status === 'pending') {
        // Points stayed held until this confirmation (see worker queueRevokeBeforeRefund).
        await refundUndeliveredExternalOrderInTx(tx, order, {
          action: 'system.faka_bridge.revoked_refund', publicNote: '订阅开通失败，积分已退回',
          internalNote: current.lastError ?? undefined, releaseReason: `FakaBridge 撤销确认后退款: #${order.id}`,
        })
      }
      return true
    })
    if (!applied) {
      fakaRevokeTotal.inc({ outcome: 'skipped' })
      return 'skipped'
    }
    fakaRevokeTotal.inc({ outcome: 'succeeded' })
    logger.info(
      { taskId, orderId: task.orderId, expiredUser },
      'FakaBridge revoke succeeded'
    )
    return 'succeeded'
  }

  // "订单不存在" comes from a plugin older than 1.8.1, which leaves no tombstone:
  // a late order-paid could still open, so it is never proof of absence.
  const errText =
    result.body && typeof result.body === 'object' && 'error' in result.body
      ? String((result.body as { error?: string }).error ?? '')
      : result.code
  const revokeError = result.httpStatus === 404 || /不存在/.test(errText)
    ? 'FAKA_REVOKE_TOMBSTONE_UNSUPPORTED'
    : result.code

  if (attempts >= MAX_REVOKE_ATTEMPTS) {
    await prisma.fakaBridgeTask.updateMany({
      where: { id: taskId, leaseToken: claimed.leaseToken, revokeStatus: 'pending' },
      data: {
        revokeStatus: 'failed',
        lastRevokeError: revokeError,
        leaseToken: null,
        leaseUntil: null,
        reconcileNote: `revoke failed after ${attempts} attempts: ${revokeError}; held points retained, operator review required`,
      },
    })
    fakaRevokeTotal.inc({ outcome: 'failed' })
    return 'failed'
  }

  await prisma.fakaBridgeTask.updateMany({
    where: { id: taskId, leaseToken: claimed.leaseToken, revokeStatus: 'pending' },
    data: {
      lastRevokeError: revokeError,
      leaseToken: null,
      leaseUntil: null,
      nextAttemptAt: new Date(Date.now() + revokeBackoffMs(attempts)),
    },
  })
  fakaRevokeTotal.inc({ outcome: 'failed' })
  return 'failed'
}

export async function runFakaRevokeBatch(limit = 10): Promise<number> {
  // UTC-safe due selection (nextAttemptAt + lease) — same discipline as provision batch
  const now = new Date()
  const due = await prisma.$queryRaw<Array<{ id: number }>>`
    SELECT "id" FROM "FakaBridgeTask"
    WHERE "revokeStatus" = 'pending'
      AND ("nextAttemptAt" AT TIME ZONE 'UTC') <= ${now}
      AND ("leaseUntil" IS NULL OR ("leaseUntil" AT TIME ZONE 'UTC') <= ${now})
    ORDER BY "nextAttemptAt" ASC
    LIMIT ${limit}
  `
  let n = 0
  for (const row of due) {
    const outcome = await withFakaTaskInBatch(row.id, () => processBoundFakaRevokeTask(row.id), 'skipped')
    if (outcome !== 'skipped') n += 1
  }
  return n
}

async function processPaidRevokeClaim(claimed: TaskIdentity & {
  id: number; orderId: number; leaseToken: string; resultVersion: number; revokeAttempts: number
}): Promise<'succeeded' | 'failed' | 'skipped'> {
  const response = await callPaidTask('paid-reset-revoke', claimed, clientOverrides())
  if (!response.ok) {
    // No 404 shortcut: the original execute could still arrive later.
    const updated = await prisma.fakaBridgeTask.updateMany({ where: { id: claimed.id, leaseToken: claimed.leaseToken,
      revokeStatus: 'pending', resultVersion: claimed.resultVersion, ...taskIdentity(claimed) }, data: {
      revokeStatus: claimed.revokeAttempts >= MAX_REVOKE_ATTEMPTS ? 'failed' : 'pending',
      lastRevokeError: 'PAID_RESET_REVOKE_UNCONFIRMED', leaseToken: null, leaseUntil: null,
      nextAttemptAt: new Date(Date.now() + revokeBackoffMs(claimed.revokeAttempts)),
      reconcileNote: 'paid reset revoke unconfirmed; held points retained, operator retry required after exhaustion',
    } })
    return updated.count === 1 ? 'failed' : 'skipped'
  }
  const op = response.body.operation
  const applied = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${claimed.orderId} FOR UPDATE`
    const current = await tx.fakaBridgeTask.findUnique({ where: { id: claimed.id } })
    if (!current || current.leaseToken !== claimed.leaseToken || current.revokeStatus !== 'pending'
      || current.resultVersion !== claimed.resultVersion || !sameTaskIdentity(current, claimed)) return false
    if (!paidEvidenceMatches(current.paidResetResult, op)) {
      await tx.fakaBridgeTask.update({ where: { id: current.id }, data: {
        revokeStatus: 'failed', lastRevokeError: 'PAID_RESET_EVIDENCE_CONFLICT', leaseToken: null, leaseUntil: null,
        reconcileNote: 'remote revoke conflicts with stored execution evidence; operator review required',
      } })
      return false
    }
    const order = await tx.order.findUniqueOrThrow({ where: { id: claimed.orderId } })
    await tx.fakaBridgeTask.update({ where: { id: claimed.id }, data: {
      ...paidProof(op), status: op.after ? 'succeeded' : 'cancelled', xboardTradeNo: op.trade_no,
      completedAt: current.completedAt ?? new Date(), revokeStatus: 'succeeded', revokedAt: new Date(),
      lastRevokeError: null, cancelRequested: true, leaseToken: null, leaseUntil: null,
      reconcileNote: 'paid reset revoked; original subscription unchanged',
    } })
    if (order.status === 'pending') {
      await refundUndeliveredExternalOrderInTx(tx, order, {
        action: 'system.faka_bridge.paid_reset_cancel_refund', publicNote: '流量重置订单已取消，积分已退回',
        releaseReason: `Xboard 重置撤销退款: #${order.id}`,
      })
    }
    return true
  })
  if (applied) invalidatePaidSnapshot(claimed, op)
  return applied ? 'succeeded' : 'skipped'
}

export type StuckFakaTaskRow = {
  id: number
  orderId: number
  status: string
  leaseToken: string | null
  requestOrderNo: string
  emailSnapshot: string
  xboardTradeNo: string | null
  attempts: number
  maxAttempts: number
}

type Queryable = {
  $queryRaw: typeof prisma.$queryRaw
}

/**
 * UTC-safe candidate selection for pending-order reconcile (same AT TIME ZONE
 * discipline as runFakaBridgeBatch). Accepts prisma or a TransactionClient so
 * tests can SET LOCAL TIME ZONE in the same connection/tx.
 */
export async function selectStuckFakaTasksForReconcile(
  db: Queryable,
  limit = 20,
  now: Date = new Date(),
  createdOlderThanMs = 120_000
): Promise<StuckFakaTaskRow[]> {
  const createdCutoff = new Date(now.getTime() - createdOlderThanMs)
  return db.$queryRaw<StuckFakaTaskRow[]>`
    SELECT
      t."id",
      t."orderId",
      t."status",
      t."leaseToken",
      t."requestOrderNo",
      t."emailSnapshot",
      t."xboardTradeNo",
      t."attempts",
      t."maxAttempts"
    FROM "FakaBridgeTask" t
    INNER JOIN "Order" o ON o."id" = t."orderId"
    WHERE t."status" IN ('pending', 'succeeded', 'needs_reconcile')
      AND o."status" = 'pending'
      -- Queued/exhausted revokes are owned by the revoke worker / operator.
      AND (t."revokeStatus" IS NULL OR t."revokeStatus" NOT IN ('pending', 'failed'))
      AND (t."createdAt" AT TIME ZONE 'UTC') < ${createdCutoff}
      AND (t."nextAttemptAt" AT TIME ZONE 'UTC') <= ${now}
      AND (
        t."leaseUntil" IS NULL
        OR (t."leaseUntil" AT TIME ZONE 'UTC') <= ${now}
      )
    ORDER BY t."nextAttemptAt" ASC
    LIMIT ${limit}
  `
}

/**
 * A reconcile status probe is deliberately outside a DB transaction.  Its
 * response must therefore be treated as a snapshot: before writing it back,
 * lock Order first (the global Faka lock order), re-read Task, and compare all
 * mutable lease/lifecycle fields.  This prevents a stale probe from clearing
 * the lease of a revoke/provision worker that claimed the row while HTTP was
 * in flight.
 */
type ReconcileTaskSnapshot = TaskIdentity & Pick<
  FakaBridgeTask,
  | 'id'
  | 'orderId'
  | 'status'
  | 'cancelRequested'
  | 'attempts'
  | 'maxAttempts'
  | 'nextAttemptAt'
  | 'leaseUntil'
  | 'leaseToken'
  | 'lastError'
  | 'xboardTradeNo'
  | 'completedAt'
  | 'revokeStatus'
  | 'revokeAttempts'
  | 'revokedAt'
  | 'lastRevokeError'
  | 'reconcileNote'
  | 'resultVersion'
>

function snapshotReconcileTask(task: FakaBridgeTask): ReconcileTaskSnapshot {
  return {
    id: task.id,
    orderId: task.orderId,
    status: task.status,
    cancelRequested: task.cancelRequested,
    attempts: task.attempts,
    maxAttempts: task.maxAttempts,
    nextAttemptAt: task.nextAttemptAt,
    leaseUntil: task.leaseUntil,
    leaseToken: task.leaseToken,
    lastError: task.lastError,
    xboardTradeNo: task.xboardTradeNo,
    completedAt: task.completedAt,
    revokeStatus: task.revokeStatus,
    revokeAttempts: task.revokeAttempts,
    revokedAt: task.revokedAt,
    lastRevokeError: task.lastRevokeError,
    reconcileNote: task.reconcileNote,
    ...taskIdentity(task),
    resultVersion: task.resultVersion,
  }
}

function sameNullableDate(a: Date | null, b: Date | null): boolean {
  return a === b || (a != null && b != null && a.getTime() === b.getTime())
}

function sameReconcileTaskSnapshot(
  current: FakaBridgeTask,
  snapshot: ReconcileTaskSnapshot
): boolean {
  return (
    current.id === snapshot.id &&
    current.orderId === snapshot.orderId &&
    sameTaskIdentity(current, snapshot) && current.resultVersion === snapshot.resultVersion &&
    current.status === snapshot.status &&
    current.cancelRequested === snapshot.cancelRequested &&
    current.attempts === snapshot.attempts &&
    current.maxAttempts === snapshot.maxAttempts &&
    sameNullableDate(current.nextAttemptAt, snapshot.nextAttemptAt) &&
    sameNullableDate(current.leaseUntil, snapshot.leaseUntil) &&
    current.leaseToken === snapshot.leaseToken &&
    current.lastError === snapshot.lastError &&
    current.xboardTradeNo === snapshot.xboardTradeNo &&
    sameNullableDate(current.completedAt, snapshot.completedAt) &&
    current.revokeStatus === snapshot.revokeStatus &&
    current.revokeAttempts === snapshot.revokeAttempts &&
    sameNullableDate(current.revokedAt, snapshot.revokedAt) &&
    current.lastRevokeError === snapshot.lastRevokeError &&
    current.reconcileNote === snapshot.reconcileNote
  )
}

function reconcileTaskSnapshotWhere(snapshot: ReconcileTaskSnapshot): Prisma.FakaBridgeTaskWhereInput {
  return {
    ...taskIdentity(snapshot),
    orderId: snapshot.orderId,
    resultVersion: snapshot.resultVersion,
    id: snapshot.id,
    status: snapshot.status,
    cancelRequested: snapshot.cancelRequested,
    attempts: snapshot.attempts,
    maxAttempts: snapshot.maxAttempts,
    nextAttemptAt: snapshot.nextAttemptAt,
    leaseUntil: snapshot.leaseUntil,
    leaseToken: snapshot.leaseToken,
    lastError: snapshot.lastError,
    xboardTradeNo: snapshot.xboardTradeNo,
    completedAt: snapshot.completedAt,
    revokeStatus: snapshot.revokeStatus,
    revokeAttempts: snapshot.revokeAttempts,
    revokedAt: snapshot.revokedAt,
    lastRevokeError: snapshot.lastRevokeError,
    reconcileNote: snapshot.reconcileNote,
  }
}

async function updateReconcileTaskIfCurrent(
  snapshot: ReconcileTaskSnapshot,
  data: Prisma.FakaBridgeTaskUpdateManyMutationInput,
  options: {
    allowedOrderStatuses?: readonly string[]
    requireExpiredLease?: boolean
  } = {}
): Promise<boolean> {
  const { allowedOrderStatuses, requireExpiredLease = true } = options
  return prisma.$transaction(async tx => {
    // The worker, revoke worker, and refund path all use Order → Task.
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${snapshot.orderId} FOR UPDATE`
    if (!await fakaMountedInTx(tx)) return false
    const order = await tx.order.findUnique({
      where: { id: snapshot.orderId },
      select: { status: true },
    })
    if (!order || (allowedOrderStatuses && !allowedOrderStatuses.includes(order.status))) {
      return false
    }

    const current = await tx.fakaBridgeTask.findUnique({ where: { id: snapshot.id } })
    if (!current || !sameReconcileTaskSnapshot(current, snapshot)) return false

    if (requireExpiredLease) {
      const schedule = await readTaskScheduleUtc(tx, snapshot.id)
      if (!schedule?.leaseExpired) return false
    }

    const updated = await tx.fakaBridgeTask.updateMany({
      where: reconcileTaskSnapshotWhere(snapshot),
      data,
    })
    return updated.count === 1
  })
}

async function reconcilePaidTask(full: FakaBridgeTask, snapshot: ReconcileTaskSnapshot): Promise<boolean> {
  if (full.revokeStatus === 'failed' || full.revokeStatus === 'pending') return false
  const queueCancel = () => updateReconcileTaskIfCurrent(snapshot, {
    status: 'needs_reconcile', cancelRequested: true, revokeStatus: 'pending', nextAttemptAt: new Date(),
    leaseToken: null, leaseUntil: null, reconcileNote: 'paid reset uncertain; require revoke tombstone before refund',
  }, { allowedOrderStatuses: ['pending'] })
  if (full.cancelRequested) return queueCancel()
  const response = await callPaidTask('paid-reset-status', full, clientOverrides())
  if (response.ok) {
    const op = response.body.operation
    if (!paidEvidenceMatches(full.paidResetResult, op)) return updateReconcileTaskIfCurrent(snapshot, {
      nextAttemptAt: new Date(Date.now() + RECONCILE_COOLDOWN_MS),
      reconcileNote: 'remote paid reset status conflicts with stored execution evidence; held points retained',
    }, { allowedOrderStatuses: ['pending'] })
    if (op.status === 'completed') {
      let expiry: Date | null
      try { expiry = paidExpiry(op) } catch {
        return updateReconcileTaskIfCurrent(snapshot, {
          nextAttemptAt: new Date(Date.now() + RECONCILE_COOLDOWN_MS),
          reconcileNote: 'unrepresentable paid reset expiry; held points retained',
        }, { allowedOrderStatuses: ['pending'] })
      }
      const delivered = await tryDeliverPendingOrder(snapshot, op.trade_no, full.emailSnapshot, {
        ...paidProof(op), status: 'succeeded', xboardTradeNo: op.trade_no, completedAt: new Date(),
        lastError: null, leaseToken: null, leaseUntil: null,
      }, expiry, paidSubscription(op))
      if (delivered) invalidatePaidSnapshot(full, op)
      // A refund may have won while status was in flight; the refund hook will
      // queue a revoke. Never replace that newer lifecycle from this response.
      return delivered
    }
    if (op.status === 'failed' || op.status === 'revoked') return tryRefundPendingOrder(snapshot, op.status, op)
    // Missing is not a refund proof. Retry the SAME semantic order while within
    // the limit; after exhaustion, enqueue the serialized cancellation worker.
    if (full.attempts < full.maxAttempts) return updateReconcileTaskIfCurrent(snapshot, {
      status: 'pending', nextAttemptAt: new Date(), reconcileNote: 'paid reset not observed; retry same frozen target',
    }, { allowedOrderStatuses: ['pending'] })
  }
  if (full.attempts >= full.maxAttempts) return queueCancel()
  return updateReconcileTaskIfCurrent(snapshot, {
    status: 'needs_reconcile', nextAttemptAt: new Date(Date.now() + RECONCILE_COOLDOWN_MS),
    reconcileNote: 'paid reset status unavailable; keep held points and stable protocol',
  }, { allowedOrderStatuses: ['pending'] })
}

/**
 * Reconcile half-success states via order-status (unified classification):
 * - opened → deliver (order pending) or queue revoke (order refunded)
 * - not_opened → cancel task; if order still pending, refund + inventory
 * - intermediate / unknown → keep needs_reconcile, never hard-cancel
 */
export async function runFakaReconcileBatch(limit = 20): Promise<number> {
  let actions = 0

  // Refunded orders that still have open provision or missing revoke
  const refundedOrders = await prisma.order.findMany({
    where: {
      status: 'refunded',
      fakaBridgeTask: {
        AND: [{ OR: [
          { lastError: null },
          { lastError: { not: 'CONFIG_UNAVAILABLE' } },
          { nextAttemptAt: { lte: new Date() } },
        ] }],
        OR: [
          { status: 'pending' },
          // Exhausted revokes wait for an operator; keep them from filling the batch.
          { status: 'needs_reconcile', OR: [{ revokeStatus: null }, { revokeStatus: { not: 'failed' } }] },
          { status: 'succeeded', revokeStatus: null },
          { status: 'succeeded', revokeStatus: 'pending' },
          { status: 'failed', xboardTradeNo: { not: null }, revokeStatus: null },
          { status: 'failed', xboardTradeNo: { not: null }, revokeStatus: 'pending' },
          { cancelRequested: true, revokeStatus: null },
          { cancelRequested: true, revokeStatus: 'pending' },
        ],
      },
    },
    select: { id: true, fakaBridgeTask: { select: { id: true, status: true, revokeStatus: true } } },
    // In-flight tasks cannot be probed yet. Let claimable tasks progress before
    // cancellation bookkeeping for active leases, including unreadable revisions.
    orderBy: [{ fakaBridgeTask: { leaseUntil: { sort: 'asc', nulls: 'first' } } }, { id: 'asc' }],
    take: limit,
  })

  for (const order of refundedOrders) {
    const task = order.fakaBridgeTask
    if (!task) continue
    const full = await prisma.fakaBridgeTask.findUnique({ where: { id: task.id } })
    if (!full) continue
    await withFakaTaskInBatch(full.id, async () => {
      if (!hasClientCredentials()) return
    const fullSnapshot = snapshotReconcileTask(full)
    const leaseExpired = await isLeaseExpiredUtc(prisma, full.id)
    const inFlight = full.status === 'pending' && !leaseExpired

    if (full.protocolVersion === 2) {
      if (full.revokeStatus !== 'succeeded' && full.revokeStatus !== 'failed' && full.revokeStatus !== 'pending') {
        const queued = await updateReconcileTaskIfCurrent(fullSnapshot,
          { cancelRequested: true, revokeStatus: 'pending', nextAttemptAt: new Date() },
          { allowedOrderStatuses: ['refunded'], requireExpiredLease: false })
        if (queued) actions++
      }
      return
    }

    // Defer status probes until nextAttemptAt (UTC; 5‑minute park after intermediate).
    // Still process in-flight cancel_requested and pure revoke queue without waiting.
    if ((full.status === 'pending' || full.status === 'needs_reconcile') && !inFlight) {
      // A queued/exhausted revoke tombstone owns convergence; probing would race it.
      if (full.revokeStatus === 'pending' || full.revokeStatus === 'failed') return
      const sched = await readTaskScheduleUtc(prisma, full.id)
      if (sched && !sched.nextAttemptDue) return
    }

    if (full.status === 'pending' && inFlight) {
      const marked = await updateReconcileTaskIfCurrent(
        fullSnapshot,
        {
          cancelRequested: true,
          reconcileNote: 'reconcile: cancel_requested while lease active',
        },
        { allowedOrderStatuses: ['refunded'], requireExpiredLease: false }
      )
      if (marked) {
        fakaReconcileTotal.inc({ action: 'cancel_requested_inflight' })
        actions += 1
      }
    } else if (
      (full.status === 'pending' || full.status === 'needs_reconcile') &&
      !inFlight
    ) {
      // Probe Xboard — intermediate remote (e.g. pending) must keep reconciling.
      const statusRes = await callFakaOrderStatus(full.requestOrderNo, clientOverrides())
      const xbBody =
        statusRes.ok && statusRes.body && statusRes.body.success === true
          ? statusRes.body
          : null
      if (xbBody && !fakaRemoteOrderNoMatches(xbBody, full.requestOrderNo)) {
        const parked = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            status: 'needs_reconcile',
            cancelRequested: true,
            lastError: 'FAKA_ORDER_NO_MISMATCH',
            nextAttemptAt: new Date(Date.now() + RECONCILE_COOLDOWN_MS),
            reconcileNote: `reconcile: status order_no mismatch (expected ${full.requestOrderNo}); cooldown ${RECONCILE_COOLDOWN_MS / 1000}s`,
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (parked) {
          fakaReconcileTotal.inc({ action: 'refund_status_order_no_mismatch' })
          actions += 1
        }
        return
      }
      const xbStatus = xbBody ? String(xbBody.status ?? '') : ''
      const xbTrade = xbBody && xbBody.trade_no != null ? String(xbBody.trade_no) : null

      let remoteClass: ReturnType<typeof classifyFakaRemoteStatus> | 'not_opened' | 'unknown' =
        'unknown'
      if (statusRes.httpStatus === 404) {
        remoteClass = 'not_opened'
      } else if (xbBody) {
        remoteClass = classifyFakaRemoteStatus(xbStatus, xbTrade)
      }

      if (remoteClass === 'opened') {
        const queued = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            status: 'succeeded',
            xboardTradeNo: xbTrade ?? full.xboardTradeNo,
            completedAt: full.completedAt ?? new Date(),
            lastError: null,
            leaseToken: null,
            leaseUntil: null,
            cancelRequested: true,
            revokeStatus: full.revokeStatus === 'succeeded' ? 'succeeded' : 'pending',
            lastRevokeError: null,
            nextAttemptAt:
              full.revokeStatus === 'succeeded' ? full.nextAttemptAt : new Date(),
            reconcileNote: `reconcile: refunded but Xboard ${xbStatus}; queued revoke`,
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (queued) {
          fakaReconcileTotal.inc({ action: 'queue_revoke_after_remote_open' })
          actions += 1
        }
      } else if (remoteClass === 'not_opened' && xbStatus === 'revoked') {
        const cancelled = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            status: 'cancelled',
            cancelRequested: true,
            completedAt: new Date(),
            lastError: 'ORDER_REFUNDED',
            leaseToken: null,
            leaseUntil: null,
            revokeStatus: 'succeeded',
            revokedAt: new Date(),
            reconcileNote: 'reconcile: Xboard already revoked after refund',
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (cancelled) {
          fakaReconcileTotal.inc({ action: 'cancel_after_refund' })
          actions += 1
        }
      } else if (remoteClass === 'not_opened') {
        // 404 / failed can still open later; tombstone it before calling it cancelled.
        const queued = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            status: 'needs_reconcile',
            cancelRequested: true,
            revokeStatus: 'pending',
            lastRevokeError: null,
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(),
            reconcileNote: `reconcile: refunded, remote ${statusRes.httpStatus === 404 ? 'not found' : xbStatus}; queued revoke tombstone`,
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (queued) {
          fakaReconcileTotal.inc({ action: 'queue_revoke_tombstone' })
          actions += 1
        }
      } else {
        // intermediate (pending / processing-no-trade) or probe unknown — keep parking
        const parked = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            status: 'needs_reconcile',
            cancelRequested: true,
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000),
            reconcileNote:
              remoteClass === 'intermediate'
                ? `reconcile: refunded, remote intermediate (${xbStatus || 'empty'}); recheck`
                : 'reconcile: refunded, remote status unknown; recheck later',
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (parked) {
          fakaReconcileTotal.inc({
            action:
              remoteClass === 'intermediate' ? 'refund_remote_intermediate' : 'refund_status_unknown',
          })
          actions += 1
        }
      }
    } else if (
      (full.status === 'succeeded' ||
        (full.status === 'failed' && full.xboardTradeNo)) &&
      (full.revokeStatus == null || full.revokeStatus === '' || full.revokeStatus === 'pending')
    ) {
      if (full.revokeStatus !== 'pending') {
        const queued = await updateReconcileTaskIfCurrent(
          fullSnapshot,
          {
            revokeStatus: 'pending',
            nextAttemptAt: new Date(),
            cancelRequested: true,
            reconcileNote: 'reconcile: queue revoke after refund',
          },
          { allowedOrderStatuses: ['refunded'] }
        )
        if (queued) {
          fakaReconcileTotal.inc({ action: 'queue_revoke' })
          actions += 1
        }
      }
    }
    }, undefined)
  }

  // Stuck / needs_reconcile while MN order still pending (points held).
  const stuck = await selectStuckFakaTasksForReconcile(prisma, limit)

  for (const selected of stuck) {
    // Candidate selection and HTTP are intentionally outside a transaction.
    // Re-read the full mutable snapshot before every result path so a task
    // claimed by another instance never receives a stale reconcile write.
    const full = await prisma.fakaBridgeTask.findUnique({ where: { id: selected.id } })
    if (!full || full.status !== selected.status || full.leaseToken !== selected.leaseToken) continue
    await withFakaTaskInBatch(full.id, async () => {
      if (!hasClientCredentials()) return
    const snapshot = snapshotReconcileTask(full)
    const schedule = await readTaskScheduleUtc(prisma, full.id)
    if (!schedule?.leaseExpired || !schedule.nextAttemptDue) return

    if (full.protocolVersion === 2) {
      if (await reconcilePaidTask(full, snapshot)) actions++
      return
    }
    // The revoke worker refunds once the tombstone is confirmed; failed needs an operator.
    if (full.revokeStatus === 'pending' || full.revokeStatus === 'failed') return

    if (full.status === 'succeeded') {
      // Task already succeeded without MN delivery (race). Probe status for
      // expired_at when possible so we don't fall back to validityDays-only.
      let tipExpired: Date | null = null
      const tipStatus = await callFakaOrderStatus(full.requestOrderNo, clientOverrides())
      if (tipStatus.ok && tipStatus.body && tipStatus.body.success === true) {
        tipExpired = parseFakaExpiredAt(tipStatus.body.expired_at)
      }
      const tipSub =
        tipStatus.ok && tipStatus.body && tipStatus.body.success === true
          ? subscriptionFromPaidBody(tipStatus.body)
          : null
      const delivered = await tryDeliverPendingOrder(
        snapshot,
        full.xboardTradeNo,
        full.emailSnapshot,
        { reconcileNote: 'reconcile: delivered MN order after task succeeded' },
        tipExpired,
        tipSub
      )
      if (delivered) {
        fakaReconcileTotal.inc({ action: 'deliver_after_success' })
        actions += 1
        return
      }
      // Already delivered with a local validityDays projection that drifted from
      // Xboard (e.g. buy while remaining time existed): align expiresAt to panel.
      if (tipExpired) {
        const aligned = await tryAlignDeliveredExpiresAt(snapshot.orderId, tipExpired)
        if (aligned) {
          fakaReconcileTotal.inc({ action: 'align_expires_at' })
          actions += 1
        }
      }
      return
    }

    const statusRes = await callFakaOrderStatus(full.requestOrderNo, clientOverrides())
    const xbBody =
      statusRes.ok && statusRes.body && statusRes.body.success === true ? statusRes.body : null
    if (xbBody && !fakaRemoteOrderNoMatches(xbBody, full.requestOrderNo)) {
      // Persist diagnosis + cooldown so this row does not re-enter every 30s tick
      // and starve other reconcile candidates under LIMIT.
      const parked = await updateReconcileTaskIfCurrent(
        snapshot,
        {
          status: 'needs_reconcile',
          lastError: 'FAKA_ORDER_NO_MISMATCH',
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt: new Date(Date.now() + RECONCILE_COOLDOWN_MS),
          reconcileNote: `reconcile: status order_no mismatch (expected ${full.requestOrderNo}); cooldown ${RECONCILE_COOLDOWN_MS / 1000}s`,
        },
        { allowedOrderStatuses: ['pending'] }
      )
      if (parked) {
        fakaReconcileTotal.inc({ action: 'status_order_no_mismatch' })
        actions += 1
      }
      return
    }
    const xbStatus = xbBody ? String(xbBody.status ?? '') : ''
    const tradeNo = xbBody && xbBody.trade_no != null ? String(xbBody.trade_no) : null

    let remoteClass: ReturnType<typeof classifyFakaRemoteStatus> | 'not_opened' | 'unknown' =
      'unknown'
    if (statusRes.httpStatus === 404) {
      // Young pending may not have been attempted; needs_reconcile / exhausted → not_opened
      if (full.status === 'needs_reconcile' || full.attempts >= full.maxAttempts) {
        remoteClass = 'not_opened'
      } else {
        return
      }
    } else if (xbBody) {
      remoteClass = classifyFakaRemoteStatus(xbStatus, tradeNo)
    } else {
      fakaReconcileTotal.inc({ action: 'status_probe_fail' })
      return
    }

    if (remoteClass === 'opened') {
      const delivered = await tryDeliverPendingOrder(
        snapshot,
        tradeNo,
        full.emailSnapshot,
        {
          status: 'succeeded',
          xboardTradeNo: tradeNo,
          completedAt: new Date(),
          lastError: null,
          leaseToken: null,
          leaseUntil: null,
          reconcileNote: `reconcile: Xboard ${xbStatus} → MN delivered`,
        },
        parseFakaExpiredAt(xbBody?.expired_at),
        xbBody ? subscriptionFromPaidBody(xbBody) : null
      )
      if (delivered) {
        fakaReconcileTotal.inc({ action: 'deliver_from_xboard_status' })
        actions += 1
      } else {
        const queued = await updateReconcileTaskIfCurrent(
          snapshot,
          {
            status: 'succeeded',
            xboardTradeNo: tradeNo,
            completedAt: new Date(),
            lastError: null,
            cancelRequested: true,
            revokeStatus: 'pending',
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(),
            reconcileNote: `reconcile: Xboard ${xbStatus} after terminal order; queued revoke`,
          },
          { allowedOrderStatuses: ['refunded', 'closed'] }
        )
        if (queued) {
          fakaReconcileTotal.inc({ action: 'queue_revoke_from_stuck' })
          actions += 1
        }
      }
    } else if (remoteClass === 'not_opened' && xbStatus === 'revoked') {
      // Remote revoked blocks any late order-paid → refund held points.
      const refunded = await tryRefundPendingOrder(snapshot, xbStatus)
      if (refunded) {
        fakaReconcileTotal.inc({ action: 'refund_from_remote_not_opened' })
        actions += 1
      }
    } else if (remoteClass === 'not_opened') {
      // 404 / failed is not proof: a late order-paid may still open. Tombstone first.
      const queued = await updateReconcileTaskIfCurrent(
        snapshot,
        {
          status: 'needs_reconcile',
          cancelRequested: true,
          revokeStatus: 'pending',
          lastRevokeError: null,
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt: new Date(),
          reconcileNote: `reconcile: remote ${statusRes.httpStatus === 404 ? 'not found' : xbStatus}; queued revoke tombstone before refund`,
        },
        { allowedOrderStatuses: ['pending'] }
      )
      if (queued) {
        fakaReconcileTotal.inc({ action: 'queue_revoke_tombstone' })
        actions += 1
      }
    } else {
      // intermediate — park / refresh nextAttemptAt
      const parked = await updateReconcileTaskIfCurrent(
        snapshot,
        {
          status: 'needs_reconcile',
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000),
          reconcileNote: `reconcile: remote intermediate (${xbStatus || 'empty'}); recheck`,
        },
        { allowedOrderStatuses: ['pending'] }
      )
      if (parked) {
        fakaReconcileTotal.inc({ action: 'park_intermediate' })
        actions += 1
      }
    }
    }, undefined)
  }

  return actions
}

/** Refund a still-pending order when remote is definitively not opened. */
async function tryRefundPendingOrder(
  snapshot: ReconcileTaskSnapshot,
  reason: string,
  paidResult?: PaidResetResult
): Promise<boolean> {
  const { id: taskId, orderId } = snapshot
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          userId: true,
          status: true,
          holdingPoints: true,
          fundsHeld: true,
          productId: true,
          offerId: true,
          merchantId: true,
          deliveryModeSnapshot: true,
        },
      })
      if (!order || order.status !== 'pending') return false

      const current = await tx.fakaBridgeTask.findUnique({ where: { id: taskId } })
      if (!current || !sameReconcileTaskSnapshot(current, snapshot)) return false
      const schedule = await readTaskScheduleUtc(tx, taskId)
      if (!schedule?.leaseExpired) return false

      // Compare-and-set is deliberately before the order transition.  A stale
      // status response must roll back without refunding points or clearing a
      // newer worker's lease.
      const taskUpdated = await tx.fakaBridgeTask.updateMany({
        where: reconcileTaskSnapshotWhere(snapshot),
        data: {
          status: 'failed',
          lastError: `REMOTE_${reason}`.slice(0, 64),
          completedAt: new Date(),
          leaseToken: null,
          leaseUntil: null,
          cancelRequested: true,
          reconcileNote: `reconcile: remote ${reason} → refund held points`,
          ...(paidResult ? {
            ...paidProof(paidResult),
            ...(paidResult.status === 'revoked' ? {
              status: paidResult.after ? 'succeeded' : 'cancelled', xboardTradeNo: paidResult.trade_no,
              revokeStatus: 'succeeded', revokedAt: new Date(),
            } : {}),
          } : {}),
        },
      })
      if (taskUpdated.count !== 1) return false

      await refundUndeliveredExternalOrderInTx(tx, order, {
        action: 'system.faka_bridge.reconcile_refund',
        publicNote: '订阅开通失败，积分已退回',
        internalNote: `reconcile remote=${reason}`,
        releaseReason: `FakaBridge 对账开通失败退款: #${order.id} (${reason})`,
      })
      return true
    })
  } catch (err) {
    logger.warn({ err, taskId, orderId }, 'FakaBridge reconcile refund failed')
    return false
  }
}

/**
 * Admin / ops: probe Xboard order-status and write user.expired_at onto the
 * MoNexus DeliveryRecord for a succeeded Faka task (historical drift repair).
 */
export async function syncFakaExpiresAtFromRemote(taskId: number) {
  return withFakaTask(taskId, () => syncBoundFakaExpiresAtFromRemote(taskId))
}
async function syncBoundFakaExpiresAtFromRemote(
  taskId: number
): Promise<{
  aligned: boolean
  orderId: number
  expiresAt: string | null
  previousExpiresAt: string | null
  message: string
}> {
  if (!hasClientCredentials()) {
    throw new Error('FakaBridge not configured')
  }
  const task = await prisma.fakaBridgeTask.findUnique({
    where: { id: taskId },
    include: { order: { select: { status: true, delivery: { select: { expiresAt: true } } } } },
  })
  if (task?.protocolVersion === 2) {
    return { aligned: false, orderId: task.orderId, expiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      previousExpiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      message: 'paid reset expiry is frozen execution evidence; no current-subscription expiry sync' }
  }
  if (!task) throw new Error('FakaBridge task not found')
  if (task.status !== 'succeeded') {
    return {
      aligned: false,
      orderId: task.orderId,
      expiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      previousExpiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      message: 'task is not succeeded; nothing to sync',
    }
  }
  if (task.order.status !== 'delivered') {
    return {
      aligned: false,
      orderId: task.orderId,
      expiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      previousExpiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      message: `order status is ${task.order.status}, expected delivered`,
    }
  }

  const statusRes = await callFakaOrderStatus(task.requestOrderNo, clientOverrides())
  if (!statusRes.ok || !statusRes.body || statusRes.body.success !== true) {
    return {
      aligned: false,
      orderId: task.orderId,
      expiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      previousExpiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      message: `order-status probe failed (${statusRes.code})`,
    }
  }
  const remote = parseFakaExpiredAt(statusRes.body.expired_at)
  if (!remote) {
    return {
      aligned: false,
      orderId: task.orderId,
      expiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      previousExpiresAt: task.order.delivery?.expiresAt?.toISOString() ?? null,
      message:
        'remote expired_at missing — deploy FakaBridge ≥1.4.1 that returns user.expired_at',
    }
  }
  const previous = task.order.delivery?.expiresAt ?? null
  const aligned = await tryAlignDeliveredExpiresAt(task.orderId, remote)
  return {
    aligned,
    orderId: task.orderId,
    expiresAt: remote.toISOString(),
    previousExpiresAt: previous?.toISOString() ?? null,
    message: aligned
      ? 'DeliveryRecord.expiresAt aligned to Xboard'
      : 'already in sync with Xboard expired_at',
  }
}

/**
 * Patch DeliveryRecord.expiresAt for an already-delivered Faka order when
 * Xboard reports a different end time (subscription ground truth).
 * No-op when missing delivery, same timestamp, or order not delivered.
 */
async function tryAlignDeliveredExpiresAt(
  orderId: number,
  remoteExpiredAt: Date
): Promise<boolean> {
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
      if (!await fakaMountedInTx(tx)) return false
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          status: true,
          delivery: { select: { expiresAt: true } },
        },
      })
      if (!order || order.status !== 'delivered' || !order.delivery) return false
      const current = order.delivery.expiresAt
      if (current && Math.abs(current.getTime() - remoteExpiredAt.getTime()) < 1000) {
        return false
      }
      await tx.deliveryRecord.update({
        where: { orderId },
        data: { expiresAt: remoteExpiredAt },
      })
      // New expiry may reopen remind window — clear terminal reminder state.
      await tx.subscriptionReminder.deleteMany({ where: { orderId } })
      logger.info(
        {
          orderId,
          from: current?.toISOString() ?? null,
          to: remoteExpiredAt.toISOString(),
          component: 'fakaBridge',
        },
        'Aligned DeliveryRecord.expiresAt to Xboard expired_at'
      )
      return true
    })
  } catch (err) {
    logger.warn({ err, orderId }, 'FakaBridge expiresAt align failed')
    return false
  }
}

async function tryDeliverPendingOrder(
  snapshot: ReconcileTaskSnapshot,
  tradeNo: string | null | undefined,
  email: string,
  taskData: Prisma.FakaBridgeTaskUpdateManyMutationInput,
  remoteExpiredAt: Date | null = null,
  subscription: FakaSubscriptionResult | null = null
): Promise<boolean> {
  const { id: taskId, orderId } = snapshot
  const delivery = buildFakaDeliveryPayload({
    tradeNo: tradeNo ?? null,
    email,
    panelUrl: fakaBridgeConfig().panelUrl || 'https://v.uuwu.de',
    subscription,
  })
  let scheduledMediaGift = false
  try {
    const committed = await prisma.$transaction(async tx => {
      // Keep the global Order → Task lock order.  This is also the result
      // write's linearization point after an out-of-transaction status probe.
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { id: true, status: true },
      })
      if (!order) return false
      if (order.status === 'delivered') return false
      if (order.status !== 'pending' && order.status !== 'processing') {
        // refunded / closed etc. — do not deliver
        return false
      }

      const current = await tx.fakaBridgeTask.findUnique({ where: { id: taskId } })
      if (!current || !sameReconcileTaskSnapshot(current, snapshot)) return false
      const schedule = await readTaskScheduleUtc(tx, taskId)
      if (!schedule?.leaseExpired) return false

      // Mutate the task before transitioning Order.  If either state write
      // cannot satisfy its CAS, the whole transaction leaves both unchanged.
      const taskUpdated = await tx.fakaBridgeTask.updateMany({
        where: reconcileTaskSnapshotWhere(snapshot),
        data: taskData,
      })
      if (taskUpdated.count !== 1) return false

      const expiryNote = remoteExpiredAt ? `; xboard_expired_at=${remoteExpiredAt.toISOString()}` : ''
      const deliveredOrder = await deliverExternalResultInTx(tx, {
        orderId,
        action: { start: 'system.faka_bridge.reconcile_start', deliver: 'system.faka_bridge.reconcile_deliver' },
        startNote: '正在开通 Xboard 订阅（对账）',
        publicNote: 'Xboard 订阅已开通（对账收敛）',
        internalNote: tradeNo ? `trade_no=${tradeNo}; reconcile${expiryNote}` : `reconcile${expiryNote}`,
        deliveryContent: delivery.content,
        deliveryStructuredContent: delivery.structuredContent,
        ...(remoteExpiredAt || snapshot.protocolVersion === 2 ? { expiresAtOverride: remoteExpiredAt } : {}),
        // The order lock and task CAS keep retries from charging a second time.
        captureReason: `Xboard 对账开通成功扣款: #${orderId}`,
      })
      // The task CAS above must not commit without the delivery it stands for.
      if (!deliveredOrder) throw new Error('FakaBridge reconcile deliver: order no longer deliverable')
      await grantForOrderInTx(tx, deliveredOrder.id)
      if (config.mediaPass.enabled) {
        const scheduled = await scheduleMediaGiftCheckIfTelegramBoundInTx(
          tx,
          deliveredOrder.userId,
          deliveredOrder.id,
        )
        if (scheduled) scheduledMediaGift = true
      }
      return true
    })
    if (committed && scheduledMediaGift) notifyMediaGiftEligibilityWorker()
    return committed
  } catch (err) {
    logger.warn({ err, orderId }, 'FakaBridge reconcile deliver failed')
    return false
  }
}
