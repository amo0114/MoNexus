import type { Prisma } from '@prisma/client'

const linkedOrderSelect = {
  id: true, status: true, provider: true, paymentMethod: true,
  paidAt: true, creditedAt: true, credit: { select: { id: true } },
} as const satisfies Prisma.RechargeOrderSelect

export const rechargeOrderLinks = {
  switchFrom: { select: { source: { select: linkedOrderSelect } } },
  switchTo: { select: { successor: { select: linkedOrderSelect } } },
} as const satisfies Prisma.RechargeOrderSelect

export type RechargeOrderLinks = Prisma.RechargeOrderGetPayload<{ select: typeof rechargeOrderLinks }>
type LinkedOrder = Prisma.RechargeOrderGetPayload<{ select: typeof linkedOrderSelect }>

function serializeLinkedOrder(order: LinkedOrder | undefined) {
  if (!order) return null
  const { credit, paidAt, creditedAt, ...identity } = order
  return { ...identity, paidAt: paidAt?.toISOString() ?? null,
    creditedAt: creditedAt?.toISOString() ?? null, creditId: credit?.id ?? null }
}

export function serializeRechargeOrderLinks(order?: Partial<RechargeOrderLinks> | null) {
  return {
    switchFrom: serializeLinkedOrder(order?.switchFrom?.source),
    switchTo: serializeLinkedOrder(order?.switchTo?.successor),
  }
}
