import type { Prisma } from '@prisma/client'
import { HttpError, conflict, notFound } from '../../lib/httpError.js'

import { hasTerminalPaymentEvidence, UNPAID_TERMINAL_ORDER_STATES } from '../../lib/rechargeOrderLocks.js'

export function stripeMethodForVmqfox(paymentMethod: string) {
  if (paymentMethod === 'wechat') return 'wechat_pay'
  if (paymentMethod === 'alipay') return 'alipay'
  return null
}

export function canSwitchVmqfoxOrder(order: {
  provider: string
  paymentMethod: string
  status: string
  adminSandbox: boolean
  paidAt?: Date | null
  paymentIntent?: { attempts: { provider: string; status: string; providerPaymentId: string | null; terminalEvidence?: Prisma.JsonValue | null }[] } | null
}) {
  const attempts = order.paymentIntent?.attempts ?? []
  return order.provider === 'vmqfox' && !order.adminSandbox && !order.paidAt && UNPAID_TERMINAL_ORDER_STATES.has(order.status)
    && stripeMethodForVmqfox(order.paymentMethod) !== null
    && attempts.length > 0 && attempts.every(hasTerminalPaymentEvidence)
}

export async function validateSwitchSource(
  db: Prisma.TransactionClient,
  sourceId: string,
  userId: number,
  target: { currency: string; amountMinor: bigint; provider: string; paymentMethod: string },
) {
  const source = await db.rechargeOrder.findUnique({
    where: { id: sourceId },
    include: { switchTo: true, paymentIntent: { include: { attempts: true } } },
  })
  if (!source || source.userId !== userId) throw notFound('充值订单不存在')
  if (source.provider !== 'vmqfox' || target.provider !== 'stripe' || source.currency !== target.currency
    || source.amountMinor !== target.amountMinor || stripeMethodForVmqfox(source.paymentMethod) !== target.paymentMethod) {
    throw conflict('切换须使用原金额、币种和支付品牌')
  }
  if (source.switchTo) return source.switchTo.successorOrderId
  if (!canSwitchVmqfoxOrder(source)) throw conflict('原付款尚未确认不可再支付')
  const attempts = source.paymentIntent!.attempts
  const vmqfoxPaymentIds = attempts.map(attempt => attempt.providerPaymentId ?? attempt.id)
  const success = await db.paymentEvent.findFirst({
    where: {
      provider: source.provider,
      providerAccountKey: source.providerAccountKey,
      AND: [
        { OR: [
          { paymentAttemptId: { in: attempts.map(attempt => attempt.id) } },
          { providerPaymentId: { in: vmqfoxPaymentIds } },
        ] },
        { OR: [
          { verificationMethod: 'webhook_signature', signatureVerified: true },
          { verificationMethod: 'authenticated_provider_api' },
        ] },
      ],
      normalizedPayload: { path: ['status'], equals: 'succeeded' },
    },
    select: { id: true },
  })
  if (success) throw conflict('原订单已有付款成功记录，请先确认付款结果')
  return null
}

export function switchAlreadyCreated(orderId: string) {
  return new HttpError(409, 'CONFLICT', '已创建 Stripe 付款，请查看订单', [{ field: 'orderId', message: orderId }])
}
