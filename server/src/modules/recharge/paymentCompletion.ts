import { paymentRevisionEnvironment } from '../payment/providers/runtime.js'
import { prisma } from '../../lib/prisma.js'
import { conflict, notFound, paymentAlreadyInProgress, paymentCompletionNotSupported, paymentStateUnknown } from '../../lib/httpError.js'
import { resolveHistoricalProvider } from '../payment/providers/registry.js'
import { matchesStripePaymentIdentity } from '../payment/providers/stripe/checkoutIdentity.js'
import { isStripeWalletMethod } from '../payment/providers/stripe/config.js'
import type { NormalizedPayment } from '../payment/providers/types.js'
import { lockRechargeOrder } from '../../lib/rechargeOrderLocks.js'
import { recordNormalizedPaymentFact } from '../payment/observations/record.js'
import { applyConfirmedPayment } from '../payment/events/applyConfirmedPayment.js'
import { PAYMENT_ATTEMPT_NON_TERMINAL_STATUSES, type RechargeCurrency } from './types.js'
import { providerEnvironment } from './gates.js'
import { releaseLimitReservations } from './limits.js'
import { claimRechargeIdempotency, completeRechargeIdempotencyClaim, computeRechargeRequestDigest, rechargeIdempotencyInFlight, releaseRechargeIdempotencyClaim } from './idempotency.js'
import { loadOwnedOrder, serializeOrder } from './orderQueries.js'
import { asProviderName } from './providerSelection.js'

const TX = { timeout: 15_000, maxWait: 5_000 } as const
const NON_TERMINAL_ATTEMPT = new Set<string>(PAYMENT_ATTEMPT_NON_TERMINAL_STATUSES)
const OPEN_INTENT = ['requires_method', 'processing'] as const

const OPEN_ORDER = ['created', 'pending_payment', 'closure_pending']

export async function applyTerminalPaymentState(input: {
  orderId: string
  attemptId: string
  payment: NormalizedPayment
  orderStatus?: 'cancelled' | 'expired'
}) {
  const { payment } = input
  const status = payment.status
  if (status !== 'failed' && status !== 'cancelled') return false
  return prisma.$transaction(async tx => {
    await lockRechargeOrder(tx, input.orderId)
    const order = await tx.rechargeOrder.findUnique({ where: { id: input.orderId } })
    if (!order || !OPEN_ORDER.includes(order.status)) return false
    const [intent] = await tx.$queryRaw<Array<{ id: string; activeAttemptId: string | null }>>`
      SELECT "id", "activeAttemptId" FROM "PaymentIntent"
      WHERE "rechargeOrderId" = ${order.id}::uuid FOR UPDATE`
    if (!intent || (intent.activeAttemptId && intent.activeAttemptId !== input.attemptId)) return false
    await tx.$queryRaw`SELECT "id" FROM "PaymentAttempt" WHERE "id" = ${input.attemptId}::uuid FOR UPDATE`
    const attempt = await tx.paymentAttempt.findUnique({ where: { id: input.attemptId } })
    if (!attempt || attempt.paymentIntentId !== intent.id
      || (!NON_TERMINAL_ATTEMPT.has(attempt.status) && attempt.status !== status)) return false
    if (!intent.activeAttemptId && await tx.paymentAttempt.count({
      where: { paymentIntentId: intent.id, id: { not: attempt.id }, status: { in: [...NON_TERMINAL_ATTEMPT] } },
    })) return false

    const requiresQuotedMethod = order.provider === 'vmqfox'
      || (order.provider === 'stripe' && isStripeWalletMethod(order.paymentMethod))
    const samePayment = order.provider === 'stripe'
      ? matchesStripePaymentIdentity(attempt, payment)
      : attempt.providerPaymentId === payment.providerPaymentId
    // WeChat v3 can omit amount.total for an unpaid terminal order.
    const wechatOmittedAmount = order.provider === 'wechat_pay' && payment.amountMinor === 0n
      && (payment.rawStatus === 'CLOSED' || payment.rawStatus === 'REVOKED' || payment.rawStatus === 'PAYERROR')
    if (!attempt.providerPaymentId || !samePayment || attempt.provider !== order.provider
      || attempt.providerAccountKey !== order.providerAccountKey || attempt.method !== order.paymentMethod
      || attempt.providerCredentialRevisionId !== order.providerCredentialRevisionId
      || payment.providerAccountKey !== order.providerAccountKey || payment.currency !== order.currency
      || (!wechatOmittedAmount && payment.amountMinor !== attempt.expectedProviderAmountMinor)
      || (payment.quotedOrderId !== undefined && payment.quotedOrderId !== order.id)
      || ((order.provider === 'vmqfox' || payment.quotedAmountMinor !== undefined) && payment.quotedAmountMinor !== order.amountMinor)
      || ((requiresQuotedMethod || payment.quotedPaymentMethod !== undefined) && payment.quotedPaymentMethod !== order.paymentMethod)
      || (order.provider === 'paypal' && payment.rawStatus === 'COMPLETED')
      || !payment.immutableStateVersion) return false

    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        status,
        completedAt: new Date(),
        lastErrorCode: status === 'failed' ? 'PAYMENT_FAILED' : null,
        terminalEvidence: { kind: 'provider_terminal', providerPaymentId: attempt.providerPaymentId, state: payment.immutableStateVersion },
      },
    })
    await tx.paymentIntent.updateMany({
      where: { id: intent.id, status: { in: [...OPEN_INTENT] } },
      data: { status: input.orderStatus ? 'cancelled' : status, activeAttemptId: null },
    })
    await tx.rechargeOrder.update({
      where: { id: order.id },
      data: { status: input.orderStatus ?? status, cancelledAt: new Date() },
    })
    await releaseLimitReservations(tx, order.id)
    return true
  }, TX)
}

export async function completeOrder(userId: number, orderId: string, idempotencyKey: string) {
  const digest = computeRechargeRequestDigest({ orderId })
  const claim = await claimRechargeIdempotency({
    userId,
    scope: 'complete_payment',
    key: idempotencyKey,
    requestDigest: digest,
    resultType: 'RechargeComplete',
  })
  if (claim.kind === 'replay') {
    const existing = await loadOwnedOrder(userId, orderId)
    return serializeOrder(existing, { observationId: claim.resultId, paymentStatus: existing.status })
  }
  if (claim.kind === 'in_flight') throw rechargeIdempotencyInFlight()

  try {
    const order = await loadOwnedOrder(userId, orderId)
    if (order.adminSandbox) {
      throw paymentCompletionNotSupported('管理员沙箱支付必须在管理后台确认')
    }
    if (order.status === 'cancelled' || order.status === 'expired' || order.status === 'failed') {
      throw conflict('订单已关闭，不能完成支付')
    }
    const intent = order.paymentIntent
    if (!intent) throw notFound('支付意图不存在')
    const attempt = intent.attempts.find(item => item.id === intent.activeAttemptId)
      ?? intent.attempts.find(item => NON_TERMINAL_ATTEMPT.has(item.status))
    if (!attempt) throw paymentAlreadyInProgress('没有可完成的支付尝试')
    if (!attempt.providerPaymentId) throw paymentCompletionNotSupported()

    const provider = await resolveHistoricalProvider(asProviderName(order.provider), order.providerCredentialRevisionId)
    const capabilities = await provider.getCapabilities({
      providerAccountKey: order.providerAccountKey,
      environment: await paymentRevisionEnvironment(order.providerCredentialRevisionId),
      currency: order.currency as RechargeCurrency,
      paymentMethod: order.paymentMethod,
    })
    if (!provider.completePayment || !capabilities.supportsBuyerApprovalCapture) {
      throw paymentCompletionNotSupported()
    }

    let normalized = await provider.completePayment({
      orderId: order.id,
      paymentAttemptId: attempt.id,
      providerPaymentId: attempt.providerPaymentId,
      providerAccountKey: order.providerAccountKey,
      requestIdempotencyKey: `recharge:${order.id}:complete:v1`,
      amountMinor: order.amountMinor,
      currency: order.currency as RechargeCurrency,
    })

    let source: 'provider_complete' | 'provider_query' = 'provider_complete'
    if (normalized.status === 'unknown' || normalized.status === 'processing') {
      const queried = await provider.queryPayment({
        providerPaymentId: attempt.providerPaymentId,
        providerAccountKey: order.providerAccountKey,
        providerOrderId: attempt.providerOrderId,
      })
      if (queried.status !== 'unknown') {
        normalized = queried
        source = 'provider_query'
      }
    }

    if (normalized.status === 'unknown') {
      await prisma.paymentAttempt.updateMany({
        where: { id: attempt.id, status: { in: [...PAYMENT_ATTEMPT_NON_TERMINAL_STATUSES] } },
        data: {
          status: normalized.status,
          lastErrorCode: 'PAYMENT_STATE_UNKNOWN',
          providerCaptureId: normalized.providerCaptureId ?? attempt.providerCaptureId,
        },
      })
    }

    const observation = await recordNormalizedPaymentFact({
      source,
      provider: order.provider,
      providerAccountKey: order.providerAccountKey,
      paymentAttemptId: attempt.id,
      payment: {
        status: normalized.status,
        providerPaymentId: normalized.providerPaymentId,
        providerCaptureId: normalized.providerCaptureId,
        amountMinor: normalized.amountMinor,
        currency: normalized.currency,
        immutableStateVersion: normalized.immutableStateVersion,
      },
    })
    if (normalized.status === 'succeeded') {
      await applyConfirmedPayment(observation.id)
    } else if (normalized.status === 'failed' || normalized.status === 'cancelled') {
      const applied = await applyTerminalPaymentState({ orderId: order.id, attemptId: attempt.id, payment: normalized })
      if (!applied) throw paymentStateUnknown('渠道终态尚未核实，请查看原订单')
    }

    await prisma.$transaction(async tx => {
      await completeRechargeIdempotencyClaim(tx, {
        userId,
        scope: 'complete_payment',
        key: idempotencyKey,
        claimToken: claim.claimToken,
        resultId: observation.id,
      })
    }, TX)

    const fresh = await loadOwnedOrder(userId, orderId)
    return serializeOrder(fresh, {
      observationId: observation.id,
      paymentStatus: normalized.status,
    })
  } catch (err) {
    await releaseRechargeIdempotencyClaim({
      userId,
      scope: 'complete_payment',
      key: idempotencyKey,
      claimToken: claim.claimToken,
    })
    throw err
  }
}
