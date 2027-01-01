import type { Prisma } from '@prisma/client'
import type { CancellationAssessment, CheckoutExtension, FulfillmentProvider } from '../../extension-contracts/fulfillment.js'
import { getFulfillmentProvider, listFulfillmentProviders } from './registry.js'
import { prisma } from '../../lib/prisma.js'
import { conflict } from '../../lib/httpError.js'

type Tx = Prisma.TransactionClient

async function orderProviderIds(db: Pick<Tx, 'order'>, orderId: number) {
  const order = await db.order.findUnique({
    where: { id: orderId }, select: { externalFulfillmentProvider: true, fulfillmentJob: { select: { providerId: true } } },
  })
  return [...new Set([order?.externalFulfillmentProvider, order?.fulfillmentJob?.providerId]
    .filter((id): id is string => !!id))]
}

/** Order is already locked by the caller. */
export async function onOrderRefundedInTx(tx: Tx, orderId: number): Promise<void> {
  for (const id of await orderProviderIds(tx, orderId)) {
    const provider = getFulfillmentProvider(id)
    if (!provider) throw conflict('外部履约方不可用，请重新装载插件后处理退款')
    await provider.onOrderRefundedInTx(tx, orderId)
  }
}

export async function afterOrderRefunded(orderId: number): Promise<void> {
  for (const id of await orderProviderIds(prisma, orderId)) {
    await getFulfillmentProvider(id)?.afterOrderRefunded?.(orderId)
  }
}

export async function afterOrderDelivered(orderId: number): Promise<void> {
  for (const id of await orderProviderIds(prisma, orderId)) {
    await getFulfillmentProvider(id)?.afterOrderDelivered?.(orderId)
  }
}

/** Owners without a verdict are handled conservatively by the caller. */
export async function assessProviderCancellationsInTx(
  tx: Tx,
  orderId: number,
): Promise<{ verdicts: CancellationAssessment[]; assessedProviderIds: string[] }> {
  const verdicts: CancellationAssessment[] = []
  const assessedProviderIds: string[] = []
  for (const id of await orderProviderIds(tx, orderId)) {
    const verdict = await getFulfillmentProvider(id)?.assessCancellationInTx?.(tx, orderId)
    if (verdict == null) continue
    verdicts.push(verdict)
    assessedProviderIds.push(id)
  }
  return { verdicts, assessedProviderIds }
}

export async function afterCancellationAssessed(orderId: number): Promise<void> {
  for (const id of await orderProviderIds(prisma, orderId)) {
    await getFulfillmentProvider(id)?.afterCancellationAssessed?.(orderId)
  }
}

export async function onOrderStatusChangedInTx(tx: Tx, orderId: number, toStatus: string): Promise<void> {
  for (const id of await orderProviderIds(tx, orderId)) {
    await getFulfillmentProvider(id)?.onOrderStatusChangedInTx?.(tx, orderId, toStatus)
  }
  for (const provider of listFulfillmentProviders()) {
    await provider.onAnyOrderStatusChangedInTx?.(tx, orderId, toStatus)
  }
}

/** The provider that sells an Offer bound to `externalIntegration`, if it can. */
export function checkoutProviderFor(
  externalIntegration: string | null | undefined
): (FulfillmentProvider & { checkout: CheckoutExtension }) | null {
  if (!externalIntegration) return null
  const provider = getFulfillmentProvider(externalIntegration)
  return provider?.checkout ? (provider as FulfillmentProvider & { checkout: CheckoutExtension }) : null
}

/** True when the input carries any value (undefined/empty keys do not count). */
export function hasExtensionInput(input: Record<string, unknown>): boolean {
  return Object.values(input).some(value => value !== undefined && value !== null && value !== '')
}

/** Providers an Offer may be bound to, for admin product forms. */
export function listSellableProviders(): Array<{ id: string; label: string }> {
  return listFulfillmentProviders()
    .filter(provider => provider.checkout)
    .map(provider => ({ id: provider.id, label: provider.label }))
}

export async function isProvisionPending(orderId: number): Promise<boolean> {
  for (const id of await orderProviderIds(prisma, orderId)) {
    if (await getFulfillmentProvider(id)?.isProvisionPending?.(orderId)) return true
  }
  return false
}

export function startFulfillmentBackgroundJobs(): void {
  for (const provider of listFulfillmentProviders()) provider.startBackgroundJobs?.()
}

export async function stopFulfillmentBackgroundJobs(): Promise<void> {
  await Promise.all(listFulfillmentProviders().map(provider => provider.stopBackgroundJobs?.()))
}
