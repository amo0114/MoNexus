import { lockAndFindBlockingRelatedOrder } from '../../../lib/rechargeOrderLocks.js'
import { Prisma } from '@prisma/client'
import { logger } from '../../../lib/logger.js'
import { prisma } from '../../../lib/prisma.js'
import { executeRechargeCredit } from '../../../bootstrap/rechargePayment.js'
import { parseNormalizedPaymentPayload } from '../observations/normalizedPayload.js'
import { consumeLimitReservations } from '../../../bootstrap/rechargePayment.js'
import { paymentTestHooks, tripWriteHook } from './hooks.js'
import { isPaymentDeadlock, newLeaseToken } from '../workers/lease.js'
import { providerEnvironment } from '../environment.js'
import type { ReconciliationMismatchType } from '../../../lib/paymentTypes.js'
import { recordAmountMismatch, recordPaymentObservationMetric, recordReconciliationMismatch } from '../metrics.js'
import { findPaymentAttempt } from './findAttempt.js'
import { matchesStripePaymentIdentity, stripeCheckoutSessionId } from '../providers/stripe/checkoutIdentity.js'
import { isStripeWalletMethod } from '../providers/stripe/config.js'
import { REFUND_BUSINESS_EVENT_KEY } from '../../../lib/paymentOperationKeys.js'
import { MANUAL_PAYMENT_RESOLUTION, manualPaymentResolutionSchema } from './manualResolution.js'
import { resolveHistoricalProvider } from '../providers/registry.js'

const TX = { timeout: 15_000, maxWait: 5_000 } as const
const PAYABLE_ORDER = ['created', 'pending_payment', 'closure_pending'] as const
const TERMINAL_ORDER = ['cancelled', 'expired', 'failed'] as const
const PAID_ORDER = ['paid', 'credited', 'refund_pending', 'refunded'] as const

export type ApplyConfirmedPaymentResult = {
  blockingRelatedOrder?: { id: string; status: string }
  observationId: string
  outcome:
    | 'ignored'
    | 'processed'
    | 'already_processed'
    | 'idempotent_paid'
    | 'credited'
    | 'reconcile_required'
    | 'lease_lost'
    | 'retry'
  rechargeOrderId?: string
}

function verificationPassed(row: {
  source: string
  verificationMethod: string
  signatureVerified: boolean | null
}): boolean {
  if (row.source === 'webhook') {
    return row.verificationMethod === 'webhook_signature' && row.signatureVerified === true
  }
  return row.verificationMethod === 'authenticated_provider_api'
}

async function resolveUnboundStripeSession(observation: {
  provider: string
  source: string
  eventType: string
  verificationMethod: string
  signatureVerified: boolean | null
  providerCredentialRevisionId: string | null
  providerAccountKey: string
  paymentAttemptId: string | null
  providerPaymentId: string | null
  normalizedPayload: Prisma.JsonValue
}) {
  if (
    observation.provider !== 'stripe'
    || observation.source !== 'webhook'
    || observation.eventType !== 'payment_intent.succeeded'
    || !verificationPassed(observation)
    || observation.paymentAttemptId
    || !observation.providerPaymentId?.startsWith('pi_')
    || parseNormalizedPaymentPayload(observation.normalizedPayload).status !== 'succeeded'
  ) return undefined

  // The webhook is already durable and acknowledged. A failed lookup leaves
  // the unbound observation eligible for normal retry and query recovery.
  try {
    const adapter = await resolveHistoricalProvider('stripe', observation.providerCredentialRevisionId)
    const payment = await adapter.queryPayment({
      providerAccountKey: observation.providerAccountKey,
      providerPaymentId: observation.providerPaymentId,
    })
    if (payment.status === 'succeeded' && payment.providerPaymentId === observation.providerPaymentId) {
      return stripeCheckoutSessionId('stripe', payment.providerOrderId)
    }
  } catch {
    return undefined
  }
}

export async function writeOpenReconItem(tx: Prisma.TransactionClient, input: {
  scopePrefix: string
  mismatchType: ReconciliationMismatchType
  orderId?: string | null
  attemptId?: string | null
  eventId?: string | null
  provider: string
  providerAccountKey: string
  providerEntryKey: string
  providerStatus?: string | null
  localStatus?: string | null
  providerAmountMinor?: bigint | null
  localAmountMinor?: bigint | null
  quotedAmountMinor?: bigint | null
  currency?: string | null
}) {
  const environment = providerEnvironment()
  const scopeKey = `${input.scopePrefix}:${input.orderId ?? 'none'}:${input.providerEntryKey}`
  const run = await tx.reconciliationRun.upsert({
    where: {
      provider_providerAccountKey_environment_scopeType_scopeKey: {
        provider: input.provider,
        providerAccountKey: input.providerAccountKey,
        environment,
        scopeType: 'manual',
        scopeKey,
      },
    },
    create: {
      provider: input.provider,
      providerAccountKey: input.providerAccountKey,
      environment,
      scopeType: 'manual',
      scopeKey,
      status: 'completed_with_mismatches',
      itemCount: 1,
      mismatchCount: 1,
      startedAt: new Date(),
      completedAt: new Date(),
    },
    update: { mismatchCount: { increment: 1 }, itemCount: { increment: 1 } },
  })
  await tx.reconciliationItem.upsert({
    where: {
      reconciliationRunId_providerEntryKey_mismatchType: {
        reconciliationRunId: run.id,
        providerEntryKey: input.providerEntryKey,
        mismatchType: input.mismatchType,
      },
    },
    create: {
      reconciliationRunId: run.id,
      providerEntryKey: input.providerEntryKey,
      rechargeOrderId: input.orderId ?? null,
      paymentAttemptId: input.attemptId ?? null,
      paymentEventId: input.eventId,
      mismatchType: input.mismatchType,
      providerStatus: input.providerStatus ?? null,
      localStatus: input.localStatus ?? null,
      providerAmountMinor: input.providerAmountMinor ?? null,
      localAmountMinor: input.localAmountMinor ?? null,
      quotedAmountMinor: input.quotedAmountMinor ?? null,
      currency: input.currency ?? null,
      status: 'open',
    },
    update: {},
  })
  recordReconciliationMismatch(input.provider, input.mismatchType)
  if (input.mismatchType === 'amount_mismatch' || input.mismatchType === 'currency_mismatch') {
    recordAmountMismatch(input.provider, input.currency ?? 'other')
  }
}

/**
 * Unique path that may mark attempt/intent/order paid.
 * All observation sources must call this after recordPaymentObservation.
 */
export async function applyConfirmedPayment(observationId: string): Promise<ApplyConfirmedPaymentResult> {
  let lastError: unknown
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await applyConfirmedPaymentOnce(observationId)
    } catch (error) {
      lastError = error
      if (!isPaymentDeadlock(error) && !(error instanceof Error && error.message.startsWith('TEST_ROLLBACK:'))) {
        throw error
      }
      if (error instanceof Error && error.message.startsWith('TEST_ROLLBACK:')) throw error
    }
  }
  throw lastError
}

async function applyConfirmedPaymentOnce(observationId: string): Promise<ApplyConfirmedPaymentResult> {
  const existing = await prisma.paymentEvent.findUnique({ where: { id: observationId } })
  if (!existing) {
    return { observationId, outcome: 'ignored' }
  }
  if (existing.status === 'processed' || existing.status === 'ignored') {
    return { observationId, outcome: 'already_processed' }
  }
  if (existing.status === 'reconcile_required') {
    return { observationId, outcome: 'reconcile_required' }
  }

  const resolvedSessionId = await resolveUnboundStripeSession(existing)
  const leaseToken = newLeaseToken()
  const applied = await prisma.$transaction(async tx => {
      const claimed = await tx.$queryRaw<Array<{ id: string; leaseToken: string }>>`
        UPDATE "PaymentEvent"
        SET
          "status" = 'processing',
          "attempts" = "attempts" + 1,
          "leaseToken" = ${leaseToken}::uuid,
          "leaseUntil" = NOW() + interval '30 seconds',
          "lastErrorCode" = NULL
        WHERE "id" = ${observationId}::uuid
          AND "status" IN ('received', 'processing', 'failed')
          AND ("leaseUntil" IS NULL OR "leaseUntil" < NOW())
        RETURNING "id", "leaseToken"`
      if (!claimed[0]) {
        return { outcome: 'lease_lost' as const }
      }
      const rows = await tx.$queryRaw<Array<{
        id: string
        provider: string
        providerAccountKey: string
        source: string
        verificationMethod: string
        eventType: string
        paymentAttemptId: string | null
        providerPaymentId: string | null
        providerCaptureId: string | null
        signatureVerified: boolean | null
        status: string
        leaseToken: string | null
        normalizedPayload: Prisma.JsonValue
      }>>`
        SELECT "id", "provider", "providerAccountKey", "source", "verificationMethod", "eventType",
               "paymentAttemptId", "providerPaymentId", "providerCaptureId",
               "signatureVerified", "status", "leaseToken", "normalizedPayload"
        FROM "PaymentEvent"
        WHERE "id" = ${observationId}::uuid
        FOR UPDATE`
      const observation = rows[0]
      if (!observation || observation.leaseToken !== leaseToken) {
        return { outcome: 'lease_lost' as const }
      }
      tripWriteHook('after_lock_observation')

      if (!verificationPassed(observation)) {
        return { outcome: 'ignored' as const, reason: 'verification_failed' }
      }
      const manual = observation.eventType === MANUAL_PAYMENT_RESOLUTION
        ? manualPaymentResolutionSchema.safeParse(observation.normalizedPayload)
        : null
      if (manual && (!manual.success || observation.source !== 'reconciliation' || !observation.paymentAttemptId)) {
        return { outcome: 'ignored' as const, reason: 'manual_resolution_invalid' }
      }
      const resolution = manual?.data

      const payload = parseNormalizedPaymentPayload(observation.normalizedPayload)
      const providerOrderId = resolvedSessionId ?? payload.providerOrderId
      if (payload.status !== 'succeeded') {
        return { outcome: 'ignored' as const, reason: `status_${payload.status || 'unknown'}` }
      }
      // Every reconcile_required exit needs an open item: it is the operator's
      // work queue and keeps raw-payload retention from clearing the evidence.
      const requireReconciliation = async (reason: string, local: {
        mismatchType?: ReconciliationMismatchType
        orderId?: string
        attemptId?: string
        localStatus?: string
        localAmountMinor?: bigint
        quotedAmountMinor?: bigint
      } = {}) => {
        await writeOpenReconItem(tx, {
          scopePrefix: 'unmatched',
          mismatchType: local.mismatchType ?? 'unknown_provider_transaction',
          orderId: local.orderId ?? null,
          attemptId: local.attemptId ?? observation.paymentAttemptId,
          eventId: observation.id,
          provider: observation.provider,
          providerAccountKey: observation.providerAccountKey,
          providerEntryKey: payload.providerPaymentId ?? `event:${observation.id}`,
          providerStatus: payload.status,
          localStatus: local.localStatus ?? null,
          providerAmountMinor: payload.amountMinor ?? null,
          localAmountMinor: local.localAmountMinor ?? null,
          quotedAmountMinor: local.quotedAmountMinor ?? null,
          currency: payload.currency ?? null,
        })
        return { outcome: 'reconcile_required' as const, reason, rechargeOrderId: local.orderId }
      }
      if (!payload.providerPaymentId || payload.amountMinor == null || !payload.currency) {
        return requireReconciliation('payload_incomplete')
      }

      const attemptHint = observation.paymentAttemptId
        ? await tx.paymentAttempt.findUnique({ where: { id: observation.paymentAttemptId } })
        : await findPaymentAttempt(tx, {
          provider: observation.provider,
          providerAccountKey: observation.providerAccountKey,
          providerPaymentId: payload.providerPaymentId,
          stripeSessionId: stripeCheckoutSessionId(observation.provider, providerOrderId),
        })
      if (!attemptHint) {
        return { outcome: 'retry' as const, reason: 'attempt_missing' }
      }
      const intentHint = await tx.paymentIntent.findUnique({ where: { id: attemptHint.paymentIntentId } })
      if (!intentHint) return requireReconciliation('intent_missing', { attemptId: attemptHint.id })

      if (resolution?.action === 'credit') {
        const blockingRelatedOrder = await lockAndFindBlockingRelatedOrder(tx, intentHint.rechargeOrderId)
        if (blockingRelatedOrder) {
          return { outcome: 'ignored' as const, reason: 'manual_resolution_linked_order', blockingRelatedOrder }
        }
      }

      // Lock Order first so Transaction A cannot invert Transaction B / refund.
      const orderRows = await tx.$queryRaw<Array<{
        id: string
        status: string
        amountMinor: bigint
        currency: string
        provider: string
        providerAccountKey: string
        paymentMethod: string
        totalPoints: bigint
        paidAt: Date | null
      }>>`
        SELECT "id", "status", "amountMinor", "currency", "provider", "providerAccountKey", "paymentMethod", "totalPoints", "paidAt"
        FROM "RechargeOrder" WHERE "id" = ${intentHint.rechargeOrderId}::uuid FOR UPDATE`
      const order = orderRows[0]
      if (!order) return requireReconciliation('order_missing', { attemptId: attemptHint.id })
      const intentRows = await tx.$queryRaw<Array<{
        id: string
        rechargeOrderId: string
        status: string
        activeAttemptId: string | null
      }>>`
        SELECT "id", "rechargeOrderId", "status", "activeAttemptId"
        FROM "PaymentIntent" WHERE "id" = ${intentHint.id}::uuid FOR UPDATE`
      const intent = intentRows[0]
      if (!intent) return requireReconciliation('intent_missing', { orderId: order.id, attemptId: attemptHint.id })
      const attemptRows = await tx.$queryRaw<Array<{
        id: string
        paymentIntentId: string
        status: string
        providerPaymentId: string | null
        providerOrderId: string | null
        providerCaptureId: string | null
        expectedProviderAmountMinor: bigint
        completedAt: Date | null
      }>>`
        SELECT "id", "paymentIntentId", "status", "providerPaymentId", "providerOrderId", "providerCaptureId",
               "expectedProviderAmountMinor", "completedAt"
        FROM "PaymentAttempt" WHERE "id" = ${attemptHint.id}::uuid FOR UPDATE`
      const attempt = attemptRows[0]
      if (!attempt) return requireReconciliation('attempt_missing', { orderId: order.id })
      tripWriteHook('after_lock_order')

      if (resolution && (resolution.orderId !== order.id || order.status !== 'reconcile_required')) {
        return { outcome: 'ignored' as const, reason: 'manual_resolution_stale' }
      }
      if (resolution) {
        const previous = await tx.rechargeOrder.findUniqueOrThrow({
          where: { id: order.id },
          select: { credit: { select: { id: true } }, refund: { select: { id: true } }, disputes: { select: { id: true }, take: 1 } },
        })
        if (previous.credit || previous.refund || previous.disputes.length > 0) {
          return { outcome: 'ignored' as const, reason: 'manual_resolution_has_followup' }
        }
      }
      const quotedMismatch = payload.quotedAmountMinor !== undefined
        && payload.quotedAmountMinor !== order.amountMinor
      const quotedOrderMismatch = payload.quotedOrderId !== undefined
        && payload.quotedOrderId !== order.id
      const requiresWalletMethod = order.provider === 'stripe' && isStripeWalletMethod(order.paymentMethod)
      const quotedMethodMismatch = (requiresWalletMethod || payload.quotedPaymentMethod !== undefined)
        && payload.quotedPaymentMethod !== order.paymentMethod
      const providerAmountMismatch = payload.amountMinor !== attempt.expectedProviderAmountMinor
      if (
        order.provider !== observation.provider
        || order.providerAccountKey !== observation.providerAccountKey
        || order.currency !== payload.currency
        || providerAmountMismatch
        || quotedMismatch
        || quotedOrderMismatch
        || quotedMethodMismatch
        || (observation.provider === 'stripe' && !matchesStripePaymentIdentity(attempt, { ...payload, providerOrderId }))
        || (resolution && observation.provider !== 'stripe' && payload.providerPaymentId !== attempt.providerPaymentId)
        || (payload.quotedOrderId !== undefined && payload.providerPaymentId !== attempt.id)
      ) {
        const mismatchType: ReconciliationMismatchType = order.currency !== payload.currency
          ? 'currency_mismatch'
          : providerAmountMismatch || quotedMismatch
            ? 'amount_mismatch'
            : 'unknown_provider_transaction'
        await writeOpenReconItem(tx, {
          scopePrefix: 'mismatch',
          mismatchType,
          orderId: order.id,
          attemptId: attempt.id,
          eventId: observation.id,
          provider: observation.provider,
          providerAccountKey: observation.providerAccountKey,
          providerEntryKey: payload.providerPaymentId,
          providerStatus: payload.status,
          localStatus: order.status,
          providerAmountMinor: payload.amountMinor,
          localAmountMinor: attempt.expectedProviderAmountMinor,
          quotedAmountMinor: order.amountMinor,
          currency: payload.currency,
        })
        logger.error({
          event: 'payment.amount_or_account_mismatch',
          rechargeOrderId: order.id,
          observationId,
          mismatchType,
          providerAmountMinor: payload.amountMinor?.toString(10) ?? null,
          expectedProviderAmountMinor: attempt.expectedProviderAmountMinor.toString(10),
          quotedAmountMinor: order.amountMinor.toString(10),
        }, 'observation does not match local order')
        return { outcome: 'reconcile_required' as const, reason: 'amount_or_account_mismatch', rechargeOrderId: order.id }
      }

      await tx.$queryRaw`
        SELECT "id" FROM "RechargeLimitReservation"
        WHERE "rechargeOrderId" = ${order.id}::uuid
        FOR UPDATE`

      if ((PAID_ORDER as readonly string[]).includes(order.status)) {
        const winnerAttempt = intent.activeAttemptId
          ? await tx.paymentAttempt.findUnique({ where: { id: intent.activeAttemptId } })
          : await tx.paymentAttempt.findFirst({
            where: { paymentIntentId: intent.id, status: 'succeeded' },
            orderBy: { completedAt: 'asc' },
          })
        const samePayment = winnerAttempt?.id === attempt.id
          && winnerAttempt.providerPaymentId === payload.providerPaymentId
        if (!samePayment) {
          await writeOpenReconItem(tx, {
            scopePrefix: 'duplicate',
            mismatchType: 'duplicate_provider_payment',
            orderId: order.id,
            attemptId: attempt.id,
            eventId: observation.id,
            provider: observation.provider,
            providerAccountKey: observation.providerAccountKey,
            providerEntryKey: payload.providerPaymentId,
            providerStatus: 'succeeded',
            localStatus: 'paid',
            providerAmountMinor: payload.amountMinor,
            localAmountMinor: payload.amountMinor,
            currency: payload.currency,
          })
          logger.error({
            event: 'payment.duplicate_success',
            rechargeOrderId: order.id,
            observationId,
          }, 'second provider success requires reconcile')
          return { outcome: 'reconcile_required' as const, reason: 'duplicate_provider_payment', rechargeOrderId: order.id }
        }
        if (order.status === 'paid' || order.status === 'credited' || order.status === 'refund_pending' || order.status === 'refunded') {
          if (order.status === 'paid') {
            await tx.rechargeCreditTask.upsert({
              where: { rechargeOrderId: order.id },
              create: { rechargeOrderId: order.id, status: 'pending' },
              update: {},
            })
          }
          return { outcome: 'idempotent_paid' as const, rechargeOrderId: order.id }
        }
      }

      if (!resolution && ((TERMINAL_ORDER as readonly string[]).includes(order.status) || order.status === 'reconcile_required')) {
        await tx.paymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'succeeded',
            providerPaymentId: payload.providerPaymentId,
            providerCaptureId: payload.providerCaptureId ?? attempt.providerCaptureId,
            completedAt: new Date(),
          },
        })
        await tx.paymentIntent.update({
          where: { id: intent.id },
          data: { status: 'succeeded' },
        })
        if (order.status !== 'reconcile_required') {
          await tx.rechargeOrder.updateMany({
            where: { id: order.id, status: { in: [...TERMINAL_ORDER] } },
            data: { status: 'reconcile_required' },
          })
        }
        await writeOpenReconItem(tx, {
          scopePrefix: 'late',
          mismatchType: 'provider_paid_local_unpaid',
          orderId: order.id,
          attemptId: attempt.id,
          eventId: observation.id,
          provider: observation.provider,
          providerAccountKey: observation.providerAccountKey,
          providerEntryKey: payload.providerPaymentId,
          providerStatus: 'succeeded',
          localStatus: order.status,
          providerAmountMinor: payload.amountMinor,
          localAmountMinor: payload.amountMinor,
          currency: payload.currency,
        })
        logger.error({
          event: 'payment.late_success',
          rechargeOrderId: order.id,
          observationId,
          localStatus: order.status,
        }, 'late provider success requires reconcile')
        recordPaymentObservationMetric(observation.provider, observation.source, 'late_success')
        return { outcome: 'reconcile_required' as const, reason: 'late_success', rechargeOrderId: order.id }
      }

      if (!resolution && !(PAYABLE_ORDER as readonly string[]).includes(order.status)) {
        return requireReconciliation(`order_${order.status}`, {
          mismatchType: 'provider_paid_local_unpaid',
          orderId: order.id,
          attemptId: attempt.id,
          localStatus: order.status,
          localAmountMinor: attempt.expectedProviderAmountMinor,
          quotedAmountMinor: order.amountMinor,
        })
      }

      const now = new Date()
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: {
          status: 'succeeded',
          providerPaymentId: payload.providerPaymentId,
          providerCaptureId: payload.providerCaptureId ?? attempt.providerCaptureId,
          completedAt: (resolution && attempt.completedAt) || now,
        },
      })
      await tx.paymentIntent.update({
        where: { id: intent.id },
        data: { status: 'succeeded', activeAttemptId: attempt.id },
      })
      const paid = await tx.rechargeOrder.updateMany({
        where: { id: order.id, status: resolution ? 'reconcile_required' : { in: [...PAYABLE_ORDER] } },
        data: { status: resolution?.action === 'refund' ? 'refund_pending' : 'paid', paidAt: order.paidAt ?? now },
      })
      if (paid.count !== 1) {
        return requireReconciliation('paid_cas_failed', {
          mismatchType: 'provider_paid_local_unpaid',
          orderId: order.id,
          attemptId: attempt.id,
          localStatus: order.status,
          localAmountMinor: attempt.expectedProviderAmountMinor,
          quotedAmountMinor: order.amountMinor,
        })
      }
      tripWriteHook('after_cas_paid')

      await consumeLimitReservations(tx, order.id)
      tripWriteHook('after_consume_reservation')

      if (resolution?.action === 'refund') {
        await tx.rechargeRefund.create({
          data: {
            rechargeOrderId: order.id,
            paymentAttemptId: attempt.id,
            requestIdempotencyKey: REFUND_BUSINESS_EVENT_KEY(order.id),
            amountMinor: order.amountMinor,
            pointsToReverse: order.totalPoints,
            status: 'requested',
            reasonCode: 'reconcile_refund',
            createdByUserId: resolution.actorUserId,
          },
        })
      } else {
        await tx.rechargeCreditTask.upsert({
          where: { rechargeOrderId: order.id },
          create: { rechargeOrderId: order.id, status: 'pending' },
          update: resolution
            ? { status: 'pending', nextAttemptAt: now, leaseToken: null, leaseUntil: null, lastErrorCode: null }
            : {},
        })
        tripWriteHook('after_credit_task')
      }

      if (resolution) {
        await tx.reconciliationItem.updateMany({
          where: { rechargeOrderId: order.id, status: 'open' },
          data: {
            status: 'resolved',
            resolutionReason: `manual_${resolution.action}`,
            resolvedByUserId: resolution.actorUserId,
            resolvedAt: now,
          },
        })
        // Commit the operator decision and its evidence together. A later
        // credit failure can reopen the order without replaying this decision.
        await tx.paymentEvent.update({
          where: { id: observation.id },
          data: { status: 'processed', processedAt: now, leaseToken: null, leaseUntil: null },
        })
      }

      if (!observation.paymentAttemptId) {
        await tx.paymentEvent.update({
          where: { id: observation.id },
          data: { paymentAttemptId: attempt.id },
        })
      }

      return {
        outcome: 'processed' as const,
        rechargeOrderId: order.id,
        skipCredit: resolution?.action === 'refund',
        observationCommitted: Boolean(resolution),
      }
  })

  if (applied.outcome !== 'lease_lost' && !('observationCommitted' in applied && applied.observationCommitted)) {
    const lastError = 'reason' in applied ? applied.reason ?? null : null
    const marked = applied.outcome === 'retry'
      ? await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "PaymentEvent"
          SET
            "status" = 'failed',
            "processedAt" = NULL,
            "leaseToken" = NULL,
            "leaseUntil" = NULL,
            "lastErrorCode" = ${lastError},
            "nextAttemptAt" = NOW() + (LEAST("attempts", 8) * interval '2 seconds')
          WHERE "id" = ${observationId}::uuid
            AND "leaseToken" = ${leaseToken}::uuid
          RETURNING "id"`
      : await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "PaymentEvent"
          SET
            "status" = ${applied.outcome === 'ignored'
              ? 'ignored'
              : applied.outcome === 'reconcile_required'
                ? 'reconcile_required'
                : 'processed'},
            "processedAt" = NOW(),
            "leaseToken" = NULL,
            "leaseUntil" = NULL,
            "lastErrorCode" = ${lastError}
          WHERE "id" = ${observationId}::uuid
            AND "leaseToken" = ${leaseToken}::uuid
          RETURNING "id"`
    if (marked.length !== 1) {
      return { observationId, outcome: 'lease_lost', rechargeOrderId: applied.rechargeOrderId }
    }
    tripWriteHook('after_mark_processed')
    if (applied.outcome === 'retry') {
      recordPaymentObservationMetric(existing.provider, existing.source, 'failed')
    } else if (applied.outcome === 'ignored') {
      recordPaymentObservationMetric(existing.provider, existing.source, 'ignored')
    } else if (applied.outcome === 'reconcile_required' && (!('reason' in applied) || applied.reason !== 'late_success')) {
      recordPaymentObservationMetric(existing.provider, existing.source, 'reconcile_required')
    } else if (applied.outcome === 'processed' || applied.outcome === 'idempotent_paid') {
      recordPaymentObservationMetric(existing.provider, existing.source, 'processed')
    }
  }

  if ('observationCommitted' in applied && applied.observationCommitted) {
    recordPaymentObservationMetric(existing.provider, existing.source, 'processed')
  }

  if (
    (applied.outcome === 'processed' || applied.outcome === 'idempotent_paid')
    && applied.rechargeOrderId
    && !('skipCredit' in applied && applied.skipCredit)
    && !paymentTestHooks.skipCreditAfterApply
  ) {
    const credited = await executeRechargeCredit({ rechargeOrderId: applied.rechargeOrderId })
    return {
      observationId,
      outcome: credited.kind === 'credited' ? 'credited' : applied.outcome === 'idempotent_paid' ? 'idempotent_paid' : 'processed',
      rechargeOrderId: applied.rechargeOrderId,
    }
  }

  return {
    observationId,
    ...('blockingRelatedOrder' in applied && { blockingRelatedOrder: applied.blockingRelatedOrder }),
    outcome: applied.outcome,
    rechargeOrderId: applied.rechargeOrderId,
  }
}

/** Used when a test needs a lease token without going through the worker scan. */
export function peekLeaseToken() {
  return newLeaseToken()
}
