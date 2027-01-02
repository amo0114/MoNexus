import { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { activeFakaSnapshot, withFakaSnapshot } from '../../lib/runtimeSettings/fakaBridge.js'
import { accountStatus, isAccountBanned } from '../accountGovernance/status.js'
import { readSnapshot, requireReadCapabilities } from '../xboardAccounts/bridgeQueries.js'
import { requireInstance } from '../xboardAccounts/settings.js'
import { ensureAndLockMediaPassInTx, recalculateAndEnqueuePolicyInTx } from './ledger.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'
import { DAY_MS } from './skuPolicy.js'

export const TG_BIND_GIFT_SKU = 'media_pass_30d'
export const TG_BIND_GIFT_DURATION_DAYS = 30

const TG_ID_RE = /^[1-9][0-9]{4,19}$/
const XBOARD_PROBE_BUDGET_MS = 3_000
const NOT_ELIGIBLE_CACHE_TTL_MS = 5 * 60 * 1000
const NOT_ELIGIBLE_CACHE_MAX = 2_000

// Short-lived per-process negative cache preventing ineligible users from triggering
// repeated outbound Xboard RPCs on every bot button tap. Never used on `bind_confirm`.
const notEligibleUntilByUser = new Map<number, number>()

export function clearTgBindGiftNegativeCacheForTests(): void {
  notEligibleUntilByUser.clear()
}

function isNegativelyCached(userId: number, nowMs: number): boolean {
  const until = notEligibleUntilByUser.get(userId)
  if (!until) return false
  if (until <= nowMs) {
    notEligibleUntilByUser.delete(userId)
    return false
  }
  return true
}

function recordNotEligible(userId: number, nowMs: number): void {
  if (notEligibleUntilByUser.size >= NOT_ELIGIBLE_CACHE_MAX) {
    const firstKey = notEligibleUntilByUser.keys().next().value
    if (firstKey !== undefined) notEligibleUntilByUser.delete(firstKey)
  }
  notEligibleUntilByUser.set(userId, nowMs + NOT_ELIGIBLE_CACHE_TTL_MS)
}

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
        | 'invalid_telegram_id'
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
  // Track link IDs that Xboard cleanly reported as non-active (expired/no_plan/blocked)
  // or that are blocked/unresolved in MoNexus so local fallback NEVER overrides a clean
  // Xboard negative verdict or grants to ownership-conflicted accounts.
  const excludedLinkIds = new Set<string>()
  const probeDeadline = Date.now() + XBOARD_PROBE_BUDGET_MS

  try {
    const existingFaka = await activeFakaSnapshot(prisma, 'existing')
    const xboardLive = await withFakaSnapshot(existingFaka, async () => {
      const { instanceId } = await requireInstance()
      const links = await prisma.xboardAccountLink.findMany({
        where: { userId, instanceId },
        orderBy: [{ resolvedAt: 'desc' }, { id: 'asc' }],
        take: 20,
        select: { id: true, xboardUserId: true, status: true },
      })

      const activeLinks: Array<{ id: string; xboardUserId: string }> = []
      for (const link of links) {
        if (link.status === 'active') {
          activeLinks.push({ id: link.id, xboardUserId: link.xboardUserId })
        } else {
          excludedLinkIds.add(link.id)
        }
      }

      if (activeLinks.length === 0) {
        return { kind: 'fallback' as const }
      }

      // Check capabilities once before iterating links so a dead/hanging Xboard fails fast
      // instead of waiting timeoutMs * N links.
      try {
        await requireReadCapabilities(instanceId)
      } catch {
        return { kind: 'fallback' as const }
      }

      for (const link of activeLinks) {
        if (Date.now() >= probeDeadline) {
          break
        }
        try {
          const snap = await readSnapshot(instanceId, link.xboardUserId)
          if (snap.body && !snap.unavailable) {
            if (snap.body.subscription.status === 'active') {
              return { kind: 'active' as const }
            }
            excludedLinkIds.add(link.id)
          }
        } catch {
          // Transient error on this specific link: leave it eligible for local fallback
          // while preserving clean negative verdicts recorded for any other links.
        }
      }

      return { kind: 'fallback' as const }
    })

    if (xboardLive.kind === 'active') {
      return { eligible: true, source: 'xboard_live' }
    }
  } catch {
    // Xboard instance not configured or unavailable -> fall through to local orders
  }

  const excludedIds = Array.from(excludedLinkIds)

  // Local active faka_bridge order fallback:
  // - Requires delivered/closed order with delivered DeliveryRecord expiring in the future.
  // - Excludes cancelled/revoked FakaBridgeTask orders.
  // - Always excludes orders linked to blocked/unresolved links OR to links Xboard cleanly
  //   reported as non-active (expired/no_plan/blocked).
  const localOrder = await prisma.order.findFirst({
    where: {
      userId,
      status: { in: ['delivered', 'closed'] },
      OR: [
        { externalFulfillmentProvider: 'faka_bridge' },
        { offer: { externalIntegration: 'faka_bridge' } },
      ],
      delivery: { is: { status: 'delivered', expiresAt: { gt: now } } },
      NOT: {
        fakaBridgeTask: {
          is: {
            OR: [
              { cancelRequested: true },
              { status: 'cancelled' },
              { revokeStatus: { not: null } },
              { revokedAt: { not: null } },
            ],
          },
        },
      },
      xboardAccountSources: {
        none: {
          OR: [
            { status: { not: 'active' } },
            ...(excludedIds.length > 0 ? [{ id: { in: excludedIds } }] : []),
          ],
        },
      },
      xboardAccountEvidence: {
        none: {
          accountLink: {
            OR: [
              { status: { not: 'active' } },
              ...(excludedIds.length > 0 ? [{ id: { in: excludedIds } }] : []),
            ],
          },
        },
      },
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
 * - Verifies live Xboard subscription first (under 'existing' runtime context), falling
 *   back to non-revoked, non-conflicted local active subscription orders.
 * - Enqueues durable `provision_and_sync` outbox so media-core creates the Emby user and
 *   500 GB PikPak personal workspace before applying policy.
 */
export async function maybeGrantTgBindWelcomePass(input: {
  userId: number
  telegramId: string
  trigger?: 'bind_confirm' | 'entitlements'
  now?: Date
}): Promise<TgBindGiftOutcome> {
  if (!config.mediaPass.enabled) {
    return { granted: false, reason: 'disabled' }
  }
  const { userId } = input
  const telegramId = String(input.telegramId ?? '').trim()
  if (!TG_ID_RE.test(telegramId)) {
    return { granted: false, reason: 'invalid_telegram_id' }
  }
  const trigger = input.trigger ?? 'bind_confirm'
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

  if (trigger === 'entitlements' && isNegativelyCached(userId, now.getTime())) {
    return { granted: false, reason: 'not_eligible' }
  }

  const eligibility = await checkActiveSubscriptionEligibility(userId, now)
  if (!eligibility.eligible) {
    if (trigger === 'entitlements') {
      recordNotEligible(userId, now.getTime())
    }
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
    notEligibleUntilByUser.delete(userId)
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
