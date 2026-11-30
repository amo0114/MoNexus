import type { Prisma } from '@prisma/client'
import { deliveryFieldsSchema } from '../../lib/deliveryFields.js'

export type ManualDeliveryReviewContext = {
  status?: unknown
  delivery?: unknown
  deliveryFieldsSnapshot?: unknown
  externalFulfillmentProvider?: string | null
  fakaBridgeTask?: unknown
  provisionTask?: unknown
  fulfillmentJob?: { status?: string; providerId?: string; leaseUntil?: Date | null } | null
}

export function canConfirmExternalDelivery(order: ManualDeliveryReviewContext, now = new Date()) {
  const job = order.fulfillmentJob
  return (order.status === 'pending' || order.status === 'processing')
    && !order.delivery && !order.provisionTask && !order.fakaBridgeTask
    && job?.status === 'needs_reconcile' && (!job.leaseUntil || job.leaseUntil <= now)
    && (!order.externalFulfillmentProvider || order.externalFulfillmentProvider === job.providerId)
    && deliveryFieldsSchema.safeParse(order.deliveryFieldsSnapshot ?? []).success
}

/** Core-only releases have no Faka tables. The Order lock precedes any task read during review. */
export async function hasSeparateFulfillmentTask(db: Pick<Prisma.TransactionClient, '$queryRaw'>, orderId: number) {
  const [row] = await db.$queryRaw<Array<{ present: boolean }>>`
    SELECT monexus_has_separate_fulfillment_task(${orderId}::int) AS present`
  return row.present
}
