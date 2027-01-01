import { randomUUID } from 'node:crypto'
import type { FulfillmentProvider } from '../../../extension-contracts/fulfillment.js'
import { badRequest, HttpError } from '../../../lib/httpError.js'
import { httpFulfillmentConfigKey } from '../../../lib/httpFulfillment.js'
import { prisma } from '../../../lib/prisma.js'
import { createFulfillmentJobHooks, notifyFulfillmentWorkers } from '../jobProvider.js'
import { httpOfferIsAvailable, loadHttpFulfillmentActive, lockHttpFulfillmentConfig } from './runtime.js'

function checkoutChanged() {
  return new HttpError(409, 'CHECKOUT_CHANGED', 'HTTP 履约条款已变化，请重新确认')
}

type Prepared = { revisionId: string }
type Target = { sku: string; revisionId: string; input: Record<string, string> }

export function createHttpFulfillmentProvider(providerId: string): FulfillmentProvider {
  return {
    id: providerId,
    label: providerId,
    ...createFulfillmentJobHooks(providerId),
    checkout: {
      async preview({ offer, extensionInput, purchaseForm }) {
        if (Object.keys(extensionInput).length) throw badRequest('HTTP 履约规格不接收扩展购买参数')
        const active = await loadHttpFulfillmentActive(prisma, providerId)
        if (!active?.settings || !active.activeRevisionId || !httpOfferIsAvailable(active, offer, purchaseForm)) {
          return { unpurchasableReason: 'HTTP 履约规格暂不可用' }
        }
        return { fields: { httpFulfillment: {
          providerId, label: active.settings.label, revisionId: active.activeRevisionId,
          forwardedFields: purchaseForm.filter(field => offer.externalInputKeys.includes(field.key))
            .map(({ key, label }) => ({ key, label })),
        } } }
      },
      async prepare({ extensionInput, expectedHttpFulfillmentRevisionId, idempotencyKey }): Promise<Prepared> {
        if (Object.keys(extensionInput).length) throw badRequest('HTTP 履约规格不接收扩展购买参数')
        if (!idempotencyKey) throw badRequest('HTTP 履约下单需要 Idempotency-Key')
        if (!expectedHttpFulfillmentRevisionId) throw checkoutChanged()
        return { revisionId: expectedHttpFulfillmentRevisionId }
      },
      async validateInTx(tx, { offer, prepared, purchaseFormAnswers, purchaseForm }): Promise<Target> {
        const { revisionId } = prepared as Prepared
        await lockHttpFulfillmentConfig(tx, httpFulfillmentConfigKey(providerId))
        const active = await loadHttpFulfillmentActive(tx, providerId)
        if (!active || active.activeRevisionId !== revisionId || !offer.externalSku
          || offer.deliveryMode !== 'manual_service' || !httpOfferIsAvailable(active, offer, purchaseForm)) {
          throw checkoutChanged()
        }
        if (Object.values(purchaseFormAnswers ?? {}).some(value => value.includes('\0'))) {
          throw badRequest('购买表单答案不能包含 NUL')
        }
        return {
          sku: offer.externalSku,
          revisionId,
          input: Object.fromEntries(Object.entries(purchaseFormAnswers ?? {}).filter(([key, value]) =>
            offer.externalInputKeys.includes(key) && typeof value === 'string' && value.length > 0,
          )),
        }
      },
      async createTaskInTx(tx, { orderId, offer, target }) {
        const { sku, revisionId, input } = target as Target
        await tx.$queryRaw`SELECT "id" FROM "Offer" WHERE "id" = ${offer.id} FOR NO KEY UPDATE`
        const current = await tx.offer.findUniqueOrThrow({ where: { id: offer.id } })
        if (current.externalIntegration !== providerId || current.externalSku !== sku || current.autoProvision
          || current.externalInputKeys.length !== offer.externalInputKeys.length
          || current.externalInputKeys.some((key, index) => key !== offer.externalInputKeys[index])) throw checkoutChanged()
        await tx.fulfillmentJob.create({ data: {
          orderId, providerId, operationKey: randomUUID(), skuSnapshot: sku, inputSnapshot: input,
          configRevisionId: revisionId, protocolVersion: 1,
        } })
        return notifyFulfillmentWorkers
      },
    },
  }
}
