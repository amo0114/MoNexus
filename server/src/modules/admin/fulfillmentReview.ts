import { prisma } from '../../lib/prisma.js'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { assessAndBlockCancellationInTx, afterOrderCancellationAssessed } from '../orders/cancellation.js'
import { afterOrderDelivered, afterOrderRefunded, onOrderRefundedInTx } from '../fulfillment/coordination.js'
import { deliverExternalResultInTx, refundUndeliveredExternalOrderInTx } from '../fulfillment/apply.js'

import { canonicalDeliveryText, parseStoredDeliveryFields, validateDeliveryValues } from '../../lib/deliveryFields.js'
import { canConfirmExternalDelivery, hasSeparateFulfillmentTask } from '../fulfillment/reviewEligibility.js'
import { commandInTx, requestKey } from '../governance/common.js'
import type { FulfillmentReviewInput } from './schema.js'

async function confirmDelivered(adminUserId: number, orderId: number, key: string, input: Extract<FulfillmentReviewInput, { action: 'confirm_delivered' }>) {
  return prisma.$transaction(tx => commandInTx(
    tx, adminUserId, 'fulfillment:confirm_delivered', key, { orderId, ...input },
    async () => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
      await tx.$queryRaw`SELECT "id" FROM "FulfillmentJob" WHERE "orderId" = ${orderId} FOR UPDATE`
      const order = await tx.order.findUnique({ where: { id: orderId }, include: {
        delivery: { select: { id: true } }, fulfillmentJob: true, provisionTask: { select: { id: true } },
      } })
      if (!order) throw notFound('订单不存在')
      if (!canConfirmExternalDelivery(order) || await hasSeparateFulfillmentTask(tx, orderId)) {
        throw conflict('当前订单或任务无法补录外部交付')
      }
      const fields = parseStoredDeliveryFields(order.deliveryFieldsSnapshot)
      let content = input.deliveryContent
      let structured
      if (fields.length) {
        const raw = input.structuredContent?.values
        if (!raw || content != null || Object.keys(raw).length !== fields.length || fields.some(field => !Object.hasOwn(raw, field.key))) {
          throw badRequest('交付字段必须与订单冻结模板一致')
        }
        const values = validateDeliveryValues(fields, raw)
        content = canonicalDeliveryText(fields, values)
        structured = { fields, values }
      }
      if (content == null || content.length > 5000 || (!fields.length && input.structuredContent)) {
        throw badRequest('交付正文与订单模板不符或超过长度限制')
      }
      const now = new Date()
      const existingEvidence =
        order.fulfillmentJob!.evidence &&
        typeof order.fulfillmentJob!.evidence === 'object' &&
        !Array.isArray(order.fulfillmentJob!.evidence)
          ? (order.fulfillmentJob!.evidence as Record<string, unknown>)
          : {}
      const existingRef =
        typeof existingEvidence.reference === 'string' && existingEvidence.reference.trim()
          ? existingEvidence.reference.trim()
          : `operator:${adminUserId}:${order.fulfillmentJob!.operationKey}`
      const mergedEvidence = {
        ...existingEvidence,
        reference: existingRef,
        operatorConfirmedBy: adminUserId,
        operatorEvidence: input.evidence,
      }
      const changed = await tx.fulfillmentJob.updateMany({
        where: { id: order.fulfillmentJob!.id, status: 'needs_reconcile', OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        data: {
          status: 'succeeded',
          leaseToken: null,
          leaseUntil: null,
          lastError: null,
          completedAt: now,
          note: 'operator confirmed remote delivery',
          evidence: mergedEvidence,
        },
      })
      if (changed.count !== 1) throw conflict('履约任务状态已变化，请重新核对')
      const delivered = await deliverExternalResultInTx(tx, {
        orderId, action: { start: 'admin.fulfillment.confirm_delivered.start', deliver: 'admin.fulfillment.confirm_delivered' },
        startNote: '正在补录交付', publicNote: '平台已核对并补录交付', deliveryContent: content,
        deliveryStructuredContent: structured, captureReason: `平台核对外部交付扣款: #${orderId}`,
      })
      if (!delivered) throw conflict('订单状态已变化，请重新核对')
      await tx.adminLog.create({ data: {
        adminUserId, action: 'fulfillment.confirm_delivered', targetType: 'order', targetId: orderId, detail: input.evidence,
      } })
      return { orderId, outcome: 'delivered' as const }
    }, { sensitive: true },
  ), { timeout: 15_000, maxWait: 5_000 })
}

/** Human reconciliation requires recorded remote evidence, never age/404 alone. */
export async function reviewOrderFulfillment(adminUserId: number, orderId: number,
  input: FulfillmentReviewInput, idempotencyKey?: string) {
  if (input.action === 'confirm_delivered') {
    const key = requestKey.safeParse(idempotencyKey)
    if (!key.success) throw badRequest('需要有效的 Idempotency-Key')
    const out = await confirmDelivered(adminUserId, orderId, key.data, input)
    await afterOrderDelivered(orderId)
    return out
  }
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`
    const order = await tx.order.findUnique({ where: { id: orderId }, include: {
      delivery: { select: { id: true } }, fulfillmentJob: true, provisionTask: true,
    } })
    if (!order) throw notFound('订单不存在')
    if (!['pending', 'processing'].includes(order.status) || order.delivery) throw conflict('仅未交付且未结束的订单可核对取消')
    let refunded = false
    if (input.action === 'retry') {
      const verdict = await assessAndBlockCancellationInTx(tx, orderId)
      if (verdict === 'already_executed') throw conflict('已有开通证据，请核实交付或在远端撤销后处理')
      await tx.order.update({ where: { id: orderId }, data: { cancelRequestedAt: order.cancelRequestedAt ?? new Date() } })
      if (verdict === 'safe_to_finalize') {
        await refundUndeliveredExternalOrderInTx(tx, order, { action: 'admin.fulfillment.safe_cancel',
          publicNote: '平台核对后取消订单，积分已退还', releaseReason: `平台核对取消退款: #${orderId}` })
        refunded = true
      }
    } else {
      if (!order.cancelRequestedAt) throw conflict('请先请求核对取消，再确认远端撤销证据')
      // Providers with a separate task model require their own verified cancellation.
      if (order.externalFulfillmentProvider && order.externalFulfillmentProvider !== order.fulfillmentJob?.providerId) {
        throw conflict('外部订单须通过供应商撤销核验，请重新核对取消或处理撤销任务')
      }
      if (order.provisionTask) {
        const locked = await tx.$queryRaw<Array<{ id: number }>>`SELECT "id" FROM "ProvisionTask" WHERE "id" = ${order.provisionTask.id} FOR UPDATE SKIP LOCKED`
        if (!locked.length) throw conflict('任务正在认领，请稍后重新核对')
      }
      const tasks = [order.fulfillmentJob, order.provisionTask].filter(Boolean)
      if (tasks.some(task => task!.leaseUntil && task!.leaseUntil > new Date())) throw conflict('任务仍在执行，请等待租约结束后核对')
      if (order.fulfillmentJob?.status === 'succeeded' || order.provisionTask?.status === 'succeeded') {
        throw conflict('已有开通成功证据，请先在远端撤销并核对')
      }
      if (!input.evidence || input.evidence.trim().length < 20) throw conflict('请记录远端已撤销或未生效的核对证据，至少 20 字符')
      // The operator has verified remote absence. Retain the evidence in the
      // audit/event, and stop automatic claims without inventing provider RPC results.
      if (order.fulfillmentJob) await tx.fulfillmentJob.update({ where: { id: order.fulfillmentJob.id }, data: {
        status: 'cancelled', cancelRequested: true, leaseToken: null, leaseUntil: null, completedAt: new Date(), note: 'operator confirmed remote cancellation',
      } })
      if (order.provisionTask) await tx.provisionTask.update({ where: { id: order.provisionTask.id }, data: { status: 'cancelled', leaseUntil: null } })
      await refundUndeliveredExternalOrderInTx(tx, order, { action: 'admin.fulfillment.confirm_cancelled',
        publicNote: '平台已核对远端取消，积分已退还', internalNote: input.evidence,
        releaseReason: `平台确认远端撤销退款: #${orderId}` })
      refunded = true
    }
    if (refunded) await onOrderRefundedInTx(tx, orderId)
    await tx.adminLog.create({ data: { adminUserId, action: `fulfillment.${input.action}`, targetType: 'order', targetId: orderId,
      detail: input.action === 'confirm_cancelled' ? input.evidence : '重新核对取消；未知结果保持冻结积分' } })
    return { orderId, outcome: refunded ? 'refunded' : 'cancel_pending' }
  }, { timeout: 15_000, maxWait: 5_000 })
  if (result.outcome === 'refunded') await afterOrderRefunded(orderId)
  else await afterOrderCancellationAssessed(orderId)
  return result
}
