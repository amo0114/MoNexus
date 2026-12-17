import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { publicVisibilityWhere } from '../../lib/productCatalog/visibility.js'

export type RechargeResumeInput = { productId: number; offerId?: number }
type RechargeResume = { productId: number; offerId: number | null; offerUnavailable?: true }
const RESUME_MS = 24 * 60 * 60_000

async function visibleContext(db: Prisma.TransactionClient, input: { productId: number; offerId?: number | null }) {
  return db.product.findFirst({
    where: { id: input.productId, ...publicVisibilityWhere('member') },
    select: {
      id: true,
      offers: { where: { id: input.offerId ?? 0, status: 'active' }, select: { id: true }, take: 1 },
    },
  })
}

/** Attaches only to the transaction's new order, never rebinds an existing idempotent result. */
export async function saveRechargeResume(
  tx: Prisma.TransactionClient,
  orderId: string,
  input: RechargeResumeInput | undefined,
  switchFromOrderId: string | null,
) {
  const now = Date.now()
  // Switch source already passed the same-account guard in the caller.
  const inherited = switchFromOrderId ? await tx.rechargeOrderResume.findUnique({ where: { orderId: switchFromOrderId } }) : null
  if (inherited && inherited.expiresAt.getTime() <= now) return
  const candidate = inherited ?? input
  if (!candidate) return
  const visible = await visibleContext(tx, candidate)
  if (!visible || (!inherited && candidate.offerId && visible.offers.length === 0)) return
  await tx.rechargeOrderResume.create({
    data: {
      orderId, productId: visible.id,
      offerId: inherited?.offerId ?? visible.offers[0]?.id ?? null,
      expiresAt: inherited?.expiresAt ?? new Date(now + RESUME_MS),
    },
  })
}

/** Undefined is a legacy/no-context order. Null is an expired or no longer accessible target. */
export async function readRechargeResume(orderId: string, ownerId: number): Promise<RechargeResume | null | undefined> {
  const resume = await prisma.rechargeOrderResume.findFirst({
    where: { orderId, order: { userId: ownerId } },
    select: { productId: true, offerId: true, expiresAt: true },
  })
  if (!resume) return undefined
  if (resume.expiresAt.getTime() <= Date.now()) return null
  const visible = await visibleContext(prisma, resume)
  if (!visible) return null
  const offerId = visible.offers[0]?.id ?? null
  return { productId: visible.id, offerId, ...(resume.offerId && !offerId ? { offerUnavailable: true as const } : {}) }
}

/** Reuses the payment maintenance lease. Batches are indexed and bound to one statement. */
export async function purgeExpiredRechargeResume(limit = 500): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "RechargeOrderResume" WHERE "orderId" IN (
      SELECT "orderId" FROM "RechargeOrderResume" WHERE "expiresAt" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      ORDER BY "expiresAt", "orderId" LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )`
}
