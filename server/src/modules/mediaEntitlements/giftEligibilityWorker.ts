import { randomUUID } from 'node:crypto'
import type { MediaGiftEligibilityCheck } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { logger } from '../../lib/logger.js'
import { createPgRowLeaseWorker, type PgRowLeaseWorkerHandle } from '../../lib/pgRowLeaseWorker.js'
import { prisma } from '../../lib/prisma.js'
import { registerWorkerWakeupHandler } from '../../lib/workerWakeup.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  commitWelcomePassAwaitingUsername,
  evaluateActiveSubscriptionEligibility,
  hasExistingPassOrGrants,
  hasOutstandingPaidMediaOrder,
} from './tgBindGift.js'

const LEASE_MS = 30_000
const CONFIRMED_INELIGIBLE_COOLDOWN_MS = 5 * 60 * 1000
const PAID_ORDER_COOLDOWN_MS = 60_000
const TRANSIENT_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 300_000]
const MAX_TRANSIENT_ATTEMPTS = 5

function transientDelayMs(attempts: number): number {
  const base = TRANSIENT_BACKOFF_MS[Math.min(Math.max(attempts, 1), TRANSIENT_BACKOFF_MS.length) - 1]
  // Bounded deterministic-friendly jitter (0..10%)
  return base + Math.floor(Math.random() * Math.max(1, Math.floor(base * 0.1)))
}

async function claimNextEligibilityCheck(): Promise<MediaGiftEligibilityCheck | null> {
  if (!config.mediaPass.enabled) return null
  return prisma.$transaction(async tx => {
    const now = new Date()
    // Claim both normal `pending` rows AND due `PAID_ORDER_IN_PROGRESS` cooldown rows so a
    // deferred eligibility check is NEVER stranded if a wakeup or refund hook races.
    const rows = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id" FROM "MediaGiftEligibilityCheck"
      WHERE (
        "status" = 'pending'
        OR ("status" = 'cooldown' AND "lastError" = 'PAID_ORDER_IN_PROGRESS')
      )
        AND "nextAttemptAt" <= ${now}
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= ${now})
      ORDER BY "nextAttemptAt" ASC, "id" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `
    if (rows.length === 0) return null
    const id = rows[0].id
    const leaseToken = randomUUID()
    const current = await tx.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { id } })
    const nextAttempts = current.status === 'cooldown' ? 1 : current.attempts + 1
    return tx.mediaGiftEligibilityCheck.update({
      where: { id },
      data: {
        status: 'pending',
        attempts: nextAttempts,
        leaseToken,
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        nextAttemptAt: new Date(now.getTime() + transientDelayMs(nextAttempts)),
      },
    })
  })
}

async function finalizeFencedCheck(
  item: MediaGiftEligibilityCheck,
  data: {
    status: 'pending' | 'cooldown' | 'skipped_existing_pass' | 'skipped_user_claimed' | 'skipped_tg_claimed'
    nextAttemptAt?: Date
    lastError?: string | null
    checkedAt: Date
  },
): Promise<void> {
  if (!item.leaseToken) return
  await prisma.mediaGiftEligibilityCheck.updateMany({
    where: {
      id: item.id,
      generation: item.generation,
      leaseToken: item.leaseToken,
    },
    data: {
      status: data.status,
      ...(data.nextAttemptAt ? { nextAttemptAt: data.nextAttemptAt } : {}),
      lastError: data.lastError ?? null,
      checkedAt: data.checkedAt,
      leaseToken: null,
      leaseUntil: null,
    },
  })
}

async function processEligibilityCheck(item: MediaGiftEligibilityCheck): Promise<void> {
  const now = new Date()
  const { userId } = item
  if (!item.leaseToken) return

  try {
    if (await isAccountBanned(userId)) {
      await finalizeFencedCheck(item, {
        status: 'cooldown',
        nextAttemptAt: new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS),
        lastError: 'ACCOUNT_BANNED',
        checkedAt: now,
      })
      return
    }

    const binding = await prisma.chatBinding.findUnique({
      where: { platform_userId: { platform: 'telegram', userId } },
      select: { platformId: true },
    })
    if (!binding) {
      await finalizeFencedCheck(item, {
        status: 'cooldown',
        nextAttemptAt: new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS),
        lastError: 'TELEGRAM_NOT_BOUND',
        checkedAt: now,
      })
      return
    }

    const existingClaim = await prisma.mediaTgBindGiftClaim.findFirst({
      where: { OR: [{ userId }, { telegramId: binding.platformId }] },
      select: { userId: true, telegramId: true },
    })
    if (existingClaim) {
      await finalizeFencedCheck(item, {
        status: existingClaim.userId === userId ? 'skipped_user_claimed' : 'skipped_tg_claimed',
        lastError: null,
        checkedAt: now,
      })
      return
    }

    if (await hasExistingPassOrGrants(prisma, userId)) {
      await finalizeFencedCheck(item, {
        status: 'skipped_existing_pass',
        lastError: null,
        checkedAt: now,
      })
      return
    }

    // Serialize outstanding paid-order recheck + cooldown finalization under `lockUserGovernanceInTx`
    // so a concurrent order refund can NEVER race between the check and writing `cooldown`!
    const deferredForPaidOrder = await prisma.$transaction(async tx => {
      await lockUserGovernanceInTx(tx, userId)
      if (!(await hasOutstandingPaidMediaOrder(tx, userId))) {
        return false
      }
      await tx.mediaGiftEligibilityCheck.updateMany({
        where: {
          id: item.id,
          generation: item.generation,
          leaseToken: item.leaseToken,
        },
        data: {
          status: 'cooldown',
          nextAttemptAt: new Date(now.getTime() + PAID_ORDER_COOLDOWN_MS),
          lastError: 'PAID_ORDER_IN_PROGRESS',
          checkedAt: now,
          leaseToken: null,
          leaseUntil: null,
        },
      })
      return true
    })
    if (deferredForPaidOrder) {
      return
    }

    const evaluation = await evaluateActiveSubscriptionEligibility(userId, now, {
      bypassSnapshotCache: item.trigger === 'faka_delivery',
    })

    if (evaluation.status === 'eligible') {
      const granted = await commitWelcomePassAwaitingUsername({
        userId,
        telegramId: binding.platformId,
        qualifyingSource: evaluation.source,
        eligibilityFence: {
          checkId: item.id,
          generation: item.generation,
          leaseToken: item.leaseToken,
        },
        now,
      })
      if (!granted.granted && granted.reason !== 'generation_stale' && granted.reason !== 'paid_order_in_progress') {
        const nextStatus =
          granted.reason === 'already_claimed_user'
            ? 'skipped_user_claimed'
            : granted.reason === 'already_claimed_tg'
              ? 'skipped_tg_claimed'
              : granted.reason === 'already_has_pass'
                ? 'skipped_existing_pass'
                : 'cooldown'
        await finalizeFencedCheck(item, {
          status: nextStatus,
          ...(nextStatus === 'cooldown'
            ? { nextAttemptAt: new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS) }
            : {}),
          lastError: granted.reason.toUpperCase().slice(0, 64),
          checkedAt: now,
        })
      }
      return
    }

    if (evaluation.status === 'transient_unavailable') {
      const exhausted = item.attempts >= MAX_TRANSIENT_ATTEMPTS
      await finalizeFencedCheck(item, {
        status: exhausted ? 'cooldown' : 'pending',
        nextAttemptAt: exhausted
          ? new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS)
          : new Date(now.getTime() + transientDelayMs(item.attempts)),
        lastError: evaluation.errorCode.slice(0, 64),
        checkedAt: now,
      })
      return
    }

    // Confirmed ineligible: apply 5-minute cooldown (immediately superseded by any future
    // `tg_bind` or `faka_delivery` event via generation increment!).
    await finalizeFencedCheck(item, {
      status: 'cooldown',
      nextAttemptAt: new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS),
      lastError: null,
      checkedAt: now,
    })
  } catch (err) {
    logger.warn({ err, checkId: item.id, userId, generation: item.generation }, 'media gift eligibility check failed')
    const exhausted = item.attempts >= MAX_TRANSIENT_ATTEMPTS
    await finalizeFencedCheck(item, {
      status: exhausted ? 'cooldown' : 'pending',
      nextAttemptAt: exhausted
        ? new Date(now.getTime() + CONFIRMED_INELIGIBLE_COOLDOWN_MS)
        : new Date(now.getTime() + transientDelayMs(item.attempts)),
      lastError: 'ELIGIBILITY_CHECK_ERROR',
      checkedAt: now,
    })
  }
}

let workerHandle: PgRowLeaseWorkerHandle | null = null
let unregisterWakeup: (() => void) | null = null

export function startMediaGiftEligibilityWorker(): void {
  if (workerHandle || config.nodeEnv === 'test' || config.processRole === 'api') return
  workerHandle = createPgRowLeaseWorker<MediaGiftEligibilityCheck>({
    name: 'media_gift_eligibility',
    pollIntervalMs: 5_000,
    concurrency: 1,
    claimNext: () => claimNextEligibilityCheck(),
    process: item => processEligibilityCheck(item),
  })
  unregisterWakeup = registerWorkerWakeupHandler('media_gift_eligibility', () => {
    workerHandle?.wake()
  })
  workerHandle.start()
}

export async function stopMediaGiftEligibilityWorker(): Promise<void> {
  unregisterWakeup?.()
  unregisterWakeup = null
  const handle = workerHandle
  workerHandle = null
  if (handle) await handle.stop()
}

/** Deterministic single-step helper for unit/integration tests. */
export async function runMediaGiftEligibilityCheckOnce(): Promise<boolean> {
  const claimed = await claimNextEligibilityCheck()
  if (!claimed) return false
  await processEligibilityCheck(claimed)
  return true
}
