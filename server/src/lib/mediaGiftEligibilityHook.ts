import type { Prisma } from '@prisma/client'
import { publishWorkerWakeup } from './workerWakeup.js'

export type MediaGiftEligibilityTrigger = 'tg_bind' | 'faka_delivery' | 'bot_fallback'

/**
 * Atomically upsert a due `MediaGiftEligibilityCheck` row inside a caller's transaction
 * without introducing any cross-module circular dependency (imported by `chatbot`,
 * `fakaBridge`, and `mediaEntitlements`).
 *
 * Generation fencing rules:
 * - User-level terminal states (`granted`, `skipped_existing_pass`, `skipped_user_claimed`)
 *   are never re-opened by subsequent events.
 * - `skipped_tg_claimed` (rejected ONLY because the previously bound Telegram identity was
 *   already claimed by another user) CAN be re-evaluated when a new `tg_bind` event arrives!
 * - `tg_bind` and `faka_delivery` always increment `generation`, reset `status = 'pending'`,
 *   make `nextAttemptAt = NOW()`, and clear any stale lease so an older in-flight negative
 *   check cannot suppress or overwrite a fresher binding or subscription delivery.
 * - `bot_fallback` only schedules when no row exists OR when an expired `cooldown` row is due.
 */
export async function scheduleMediaGiftEligibilityCheckInTx(
  tx: Prisma.TransactionClient,
  input: {
    userId: number
    trigger: MediaGiftEligibilityTrigger
    sourceOrderId?: number | null
  },
): Promise<boolean> {
  const { userId, trigger } = input
  const sourceOrderId = input.sourceOrderId ?? null

  if (trigger === 'bot_fallback') {
    const affected = await tx.$executeRaw`
      INSERT INTO "MediaGiftEligibilityCheck" (
        "userId", "generation", "status", "trigger", "sourceOrderId",
        "attempts", "nextAttemptAt", "createdAt", "updatedAt"
      )
      VALUES (
        ${userId}, 1, 'pending', ${trigger}, ${sourceOrderId},
        0, NOW(), NOW(), NOW()
      )
      ON CONFLICT ("userId") DO UPDATE
      SET
        "generation" = "MediaGiftEligibilityCheck"."generation" + 1,
        "status" = 'pending',
        "trigger" = EXCLUDED."trigger",
        "attempts" = 0,
        "nextAttemptAt" = NOW(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = NOW()
      WHERE "MediaGiftEligibilityCheck"."status" = 'cooldown'
        AND "MediaGiftEligibilityCheck"."nextAttemptAt" <= NOW()
    `
    return Number(affected) > 0
  }

  if (trigger === 'tg_bind') {
    const affected = await tx.$executeRaw`
      INSERT INTO "MediaGiftEligibilityCheck" (
        "userId", "generation", "status", "trigger", "sourceOrderId",
        "attempts", "nextAttemptAt", "createdAt", "updatedAt"
      )
      VALUES (
        ${userId}, 1, 'pending', ${trigger}, ${sourceOrderId},
        0, NOW(), NOW(), NOW()
      )
      ON CONFLICT ("userId") DO UPDATE
      SET
        "generation" = "MediaGiftEligibilityCheck"."generation" + 1,
        "status" = 'pending',
        "trigger" = EXCLUDED."trigger",
        "sourceOrderId" = COALESCE(EXCLUDED."sourceOrderId", "MediaGiftEligibilityCheck"."sourceOrderId"),
        "attempts" = 0,
        "nextAttemptAt" = NOW(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = NOW()
      WHERE "MediaGiftEligibilityCheck"."status" NOT IN ('granted', 'skipped_existing_pass', 'skipped_user_claimed')
    `
    return Number(affected) > 0
  }

  const affected = await tx.$executeRaw`
    INSERT INTO "MediaGiftEligibilityCheck" (
      "userId", "generation", "status", "trigger", "sourceOrderId",
      "attempts", "nextAttemptAt", "createdAt", "updatedAt"
    )
    VALUES (
      ${userId}, 1, 'pending', ${trigger}, ${sourceOrderId},
      0, NOW(), NOW(), NOW()
    )
    ON CONFLICT ("userId") DO UPDATE
    SET
      "generation" = "MediaGiftEligibilityCheck"."generation" + 1,
      "status" = 'pending',
      "trigger" = EXCLUDED."trigger",
      "sourceOrderId" = COALESCE(EXCLUDED."sourceOrderId", "MediaGiftEligibilityCheck"."sourceOrderId"),
      "attempts" = 0,
      "nextAttemptAt" = NOW(),
      "leaseToken" = NULL,
      "leaseUntil" = NULL,
      "lastError" = NULL,
      "updatedAt" = NOW()
    WHERE "MediaGiftEligibilityCheck"."status" NOT IN ('granted', 'skipped_existing_pass', 'skipped_user_claimed', 'skipped_tg_claimed')
  `
  return Number(affected) > 0
}

/**
 * Convenience helper for FakaBridge delivery transactions: schedules an eligibility check
 * only if the user already has a Telegram binding.
 */
export async function scheduleMediaGiftCheckIfTelegramBoundInTx(
  tx: Prisma.TransactionClient,
  userId: number,
  sourceOrderId: number,
): Promise<boolean> {
  const tg = await tx.chatBinding.findUnique({
    where: { platform_userId: { platform: 'telegram', userId } },
    select: { id: true },
  })
  if (!tg) return false
  return scheduleMediaGiftEligibilityCheckInTx(tx, {
    userId,
    trigger: 'faka_delivery',
    sourceOrderId,
  })
}

export function notifyMediaGiftEligibilityWorker(): void {
  publishWorkerWakeup('media_gift_eligibility')
}
