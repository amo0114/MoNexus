import { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { withActiveFaka } from '../../lib/runtimeSettings/fakaBridge.js'
import { accountStatus, isAccountBanned } from '../accountGovernance/status.js'
import { readSnapshot } from '../xboardAccounts/bridgeQueries.js'
import { requireInstance } from '../xboardAccounts/settings.js'
import { ensureAndLockMediaPassInTx, recalculateAndEnqueuePolicyInTx } from './ledger.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'
import { DAY_MS } from './skuPolicy.js'

export const TG_BIND_GIFT_SKU = 'media_pass_30d'
export const TG_BIND_GIFT_DURATION_DAYS = 30

export type TgBindGiftOutcome =
  | {
      granted: true
      durationDays: number
      quotaBytes: string
      expiresAt: string
      qualifyingSource: 'xboard_live' | 'local_order'
    }
  | {
      granted: false
      reason:
        | 'disabled'
        | 'banned'
        | 'already_claimed'
        | 'already_has_pass'
        | 'not_eligible'
        | 'binding_mismatch'
    }

async function hasExistingPassOrGrants(
  db: typeof prisma | Prisma.TransactionClient,
  userId: number,
): Promise<boolean> {
  const existingPass = await db.mediaPass.findUnique({
    where: { userId },
    select: { id: true, expiresAt: true, lifecycleState: true },
  })
  if (!existingPass) return false
  if (
    existingPass.expiresAt !== null ||
    ['purging', 'purged'].includes(existingPass.lifecycleState)
  ) {
    return true
  }
  const anyGrant = await db.mediaEntitlementGrant.findFirst({
    where: { passId: existingPass.id },
    select: { id: true },
  })
  return anyGrant !== null
}

async function checkActiveSubscriptionEligibility(
  userId: number,
  now: Date,
): Promise<{ eligible: true; source: 'xboard_live' | 'local_order' } | { eligible: false }> {
  let fallbackToAllLocalOrders = false

  try {
    const xboardLive = await withActiveFaka(async () => {
      const { instanceId } = await requireInstance()
      const links = await prisma.xboardAccountLink.findMany({
        where: { userId, instanceId, status: 'active' },
        orderBy: [{ resolvedAt: 'desc' }, { id: 'asc' }],
        take: 20,
        select: { id: true, xboardUserId: true },
      })

      if (links.length === 0) {
        return { kind: 'fallback' as const }
      }

      let hadUnavailable = false
      for (const link of links) {
        try {
          const snap = await readSnapshot(instanceId, link.xboardUserId)
          if (snap.body && !snap.unavailable && snap.body.subscription.status === 'active') {
            return { kind: 'active' as const }
          }
          if (snap.unavailable || !snap.body) {
            hadUnavailable = true
          }
        } catch {
          hadUnavailable = true
        }
      }
      // Trust clean Xboard responses for linked accounts; only fall back to all local orders
      // when Xboard live read was unavailable.
      return { kind: hadUnavailable ? ('fallback' as const) : ('inactive' as const) }
    })

    if (xboardLive.kind === 'active') {
      return { eligible: true, source: 'xboard_live' }
    }
    fallbackToAllLocalOrders = xboardLive.kind === 'fallback'
  } catch {
    fallbackToAllLocalOrders = true
  }

  // Fallback to MoNexus local active faka_bridge orders:
  // - If Xboard was unlinked/unavailable, any active local faka_bridge order qualifies.
  // - If Xboard cleanly reported all linked accounts inactive, only an unlinked newly delivered
  //   active local order (not yet reflected in XboardAccountLink/Evidence) can still qualify.
  const localOrder = await prisma.order.findFirst({
    where: {
      userId,
      status: { in: ['delivered', 'closed'] },
      OR: [
        { externalFulfillmentProvider: 'faka_bridge' },
        { offer: { externalIntegration: 'faka_bridge' } },
      ],
      delivery: { is: { expiresAt: { gt: now } } },
      ...(fallbackToAllLocalOrders
        ? {}
        : {
            xboardAccountSources: { none: {} },
            xboardAccountEvidence: { none: {} },
          }),
    },
    select: { id: true },
  })
  if (localOrder) {
    return { eligible: true, source: 'local_order' }
  }

  return { eligible: false }
}

/**
 * Auto-grant a one-time 30-day (500 GB base quota) welcome media pass to active
 * MoNexus subscribers when they bind Telegram (or on their first bot entitlements
 * check if already bound before launch).
 *
 * Anti-abuse & safety invariants:
 * - Strictly once per MoNexus userId AND once per Telegram platformId (DB UNIQUE enforced).
 * - Skips users who already have (or previously had) a MediaPass grant.
 * - Verifies live Xboard subscription first, falling back to local active subscription orders.
 * - Enqueues durable `provision_and_sync` outbox so media-core creates the Emby user and
 *   500 GB PikPak personal workspace before applying policy.
 */
export async function maybeGrantTgBindWelcomePass(input: {
  userId: number
  telegramId: string
  now?: Date
}): Promise<TgBindGiftOutcome> {
  if (!config.mediaPass.enabled) {
    return { granted: false, reason: 'disabled' }
  }
  const { userId, telegramId } = input
  const now = input.now ?? new Date()

  if (await isAccountBanned(userId)) {
    return { granted: false, reason: 'banned' }
  }

  // Fast pre-checks to avoid external Xboard RPCs on repeat bot interactions.
  const existingClaim = await prisma.mediaTgBindGiftClaim.findFirst({
    where: { OR: [{ userId }, { telegramId }] },
    select: { id: true },
  })
  if (existingClaim) {
    return { granted: false, reason: 'already_claimed' }
  }

  if (await hasExistingPassOrGrants(prisma, userId)) {
    return { granted: false, reason: 'already_has_pass' }
  }

  const eligibility = await checkActiveSubscriptionEligibility(userId, now)
  if (!eligibility.eligible) {
    return { granted: false, reason: 'not_eligible' }
  }

  let outcome: TgBindGiftOutcome
  try {
    outcome = await prisma.$transaction(async tx => {
      await lockUserGovernanceInTx(tx, userId)

      if ((await accountStatus(userId, tx)) === 'banned') {
        return { granted: false, reason: 'banned' }
      }

      const binding = await tx.chatBinding.findUnique({
        where: { platform_platformId: { platform: 'telegram', platformId: telegramId } },
        select: { userId: true },
      })
      if (!binding || binding.userId !== userId) {
        return { granted: false, reason: 'binding_mismatch' }
      }

      const claimed = await tx.mediaTgBindGiftClaim.findFirst({
        where: { OR: [{ userId }, { telegramId }] },
        select: { id: true },
      })
      if (claimed) {
        return { granted: false, reason: 'already_claimed' }
      }

      if (await hasExistingPassOrGrants(tx, userId)) {
        return { granted: false, reason: 'already_has_pass' }
      }

      const pass = await ensureAndLockMediaPassInTx(tx, userId)
      if (
        pass.lastGrantSequence > 0 ||
        pass.expiresAt !== null ||
        ['purging', 'purged'].includes(pass.lifecycleState)
      ) {
        return { granted: false, reason: 'already_has_pass' }
      }

      const operationKey = `tg_bind_gift:u${userId}`
      const seq = pass.lastGrantSequence + 1
      const endsAt = new Date(now.getTime() + TG_BIND_GIFT_DURATION_DAYS * DAY_MS)

      await tx.mediaPass.update({
        where: { id: pass.id },
        data: { lastGrantSequence: seq },
      })

      const grant = await tx.mediaEntitlementGrant.create({
        data: {
          passId: pass.id,
          orderId: null,
          operationKey,
          kind: 'pass_days',
          skuSnapshot: TG_BIND_GIFT_SKU,
          policyVersionSnapshot: 1,
          durationDays: TG_BIND_GIFT_DURATION_DAYS,
          quotaBytes: 0n,
          effectiveAt: now,
          startsAt: now,
          endsAt,
          grantSequence: seq,
          status: 'active',
          source: 'tg_bind_gift',
        },
      })

      await tx.mediaTgBindGiftClaim.create({
        data: {
          userId,
          telegramId,
          passId: pass.id,
          grantId: grant.id,
          operationKey,
          qualifyingSource: eligibility.source,
        },
      })

      const { pass: updated } = await recalculateAndEnqueuePolicyInTx(
        tx,
        { ...pass, lastGrantSequence: seq },
        'tg_bind_gift',
        now,
        null,
        undefined,
        {
          eventType: 'provision_and_sync',
          extraPayload: {
            operationKey,
            sku: TG_BIND_GIFT_SKU,
          },
        },
      )

      return {
        granted: true,
        durationDays: TG_BIND_GIFT_DURATION_DAYS,
        quotaBytes: updated.effectiveQuotaBytes.toString(),
        expiresAt: updated.expiresAt!.toISOString(),
        qualifyingSource: eligibility.source,
      }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { granted: false, reason: 'already_claimed' }
    }
    throw err
  }

  if (outcome.granted) {
    notifyMediaEntitlementWorkers()
    logger.info(
      {
        userId,
        qualifyingSource: outcome.qualifyingSource,
        durationDays: outcome.durationDays,
        expiresAt: outcome.expiresAt,
      },
      'auto-granted TG-bind welcome media pass to active subscriber',
    )
  }

  return outcome
}
