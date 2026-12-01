import type { Prisma } from '@prisma/client'

export const UNPAID_TERMINAL_ORDER_STATES = new Set(['failed', 'cancelled', 'expired'])

type AttemptEvidence = {
  provider: string
  status: string
  providerPaymentId: string | null
  terminalEvidence?: Prisma.JsonValue | null
}

export function hasTerminalPaymentEvidence(attempt: AttemptEvidence) {
  const evidence = attempt.terminalEvidence
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false
  if (evidence.kind === 'create_rejected') {
    return attempt.status === 'failed' && attempt.providerPaymentId === null
      && (attempt.provider === 'vmqfox'
        ? evidence.reason === 'monitor_offline' || evidence.reason === 'configuration_error'
        : evidence.reason === 'provider_rejected')
  }
  return evidence.kind === 'provider_terminal'
    && (attempt.status === 'failed' || attempt.status === 'cancelled' || attempt.status === 'expired')
    && !!attempt.providerPaymentId && evidence.providerPaymentId === attempt.providerPaymentId
    && typeof evidence.state === 'string' && evidence.state.length > 0
}

export async function lockRechargeOrder(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "RechargeOrder" WHERE "id" = ${orderId}::uuid FOR UPDATE`
}

/** Called before intent/attempt locks in both manual-resolution transactions. */
export async function lockAndFindBlockingRelatedOrder(tx: Prisma.TransactionClient, orderId: string) {
  const sourceOfTarget = await tx.rechargePaymentSwitch.findUnique({ where: { successorOrderId: orderId } })
  const sourceId = sourceOfTarget?.sourceOrderId ?? orderId
  await lockRechargeOrder(tx, sourceId)
  const link = sourceOfTarget ?? await tx.rechargePaymentSwitch.findUnique({ where: { sourceOrderId: sourceId } })
  if (!link) return null
  await lockRechargeOrder(tx, link.successorOrderId)
  const otherId = link.sourceOrderId === orderId ? link.successorOrderId : link.sourceOrderId
  const other = await tx.rechargeOrder.findUniqueOrThrow({
    where: { id: otherId },
    include: { credit: { select: { id: true } }, paymentIntent: { include: { attempts: true } } },
  })
  const attempts = other.paymentIntent?.attempts ?? []
  const verifiedUnpaid = !other.paidAt && !other.credit && UNPAID_TERMINAL_ORDER_STATES.has(other.status)
    && attempts.length > 0 && attempts.every(hasTerminalPaymentEvidence)
  return verifiedUnpaid ? null : { id: other.id, status: other.status }
}
